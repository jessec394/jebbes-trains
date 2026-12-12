from __future__ import annotations

import json
import os
import folium

from builder.layer_processor import build_registry
from builder.js_bridge       import JsBridge
from builder.audit           import report_unused
from builder.region_outlines import build_splash_regions
from core                    import paths
from core.datafile           import load_namespace
from core.station_resolver   import normalize_stations
from core.traced             import load_geometry
from core.types import ProjectsDict, Registry, BasemapNames, FilePath

CARTO_API_KEY: str = os.environ.get("CARTO_API_KEY", "")

if not CARTO_API_KEY:
    try:
        from builder.carto_key import CARTO_API_KEY
    except ImportError:
        pass

def _carto_url(style: str) -> str:
    base = f"https://{{s}}.basemaps.cartocdn.com/{style}/{{z}}/{{x}}/{{y}}{{r}}.png"
    return f"{base}?key={CARTO_API_KEY}" if CARTO_API_KEY else base

BASEMAPS: list[tuple[str, str, str]] = [
    (_carto_url("light_all"), "Light",     "&copy; CartoDB"),
    ("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
                                                                        "Satellite", "&copy; Esri"),
]

def _jinja_safe_css(css: str) -> str:
    """Breaks Jinja delimiters ({#, {%, {{) that minified CSS can produce"""
    for token in ('{#', '{%', '{{'): css = css.replace(token, token[0] + ' ' + token[1])
    return css

def _read_web(filename: str) -> str:
    with open(os.path.join(paths.WEB_DIR, filename), 'r', encoding='utf-8') as f:
        content = f.read()

    # Strip comments from shipped JS / CSS; the minifiers never rename identifiers
    if filename.endswith('.js'):
        try:
            import rjsmin
            return rjsmin.jsmin(content)
        except ImportError:
            print("Note: `pip install rjsmin` to strip JS comments from the shipped page.")
    elif filename.endswith('.css'):
        try:
            import rcssmin
            return _jinja_safe_css(rcssmin.cssmin(content))
        except ImportError:
            print("Note: `pip install rcssmin` to strip CSS comments from the shipped page.")

    return content

_IMAGE_EXT_ORDER = ('jpg', 'jpeg', 'png', 'webp', 'gif')     # same order map.js probes in

def _scan_images(images_path: FilePath) -> dict:
    """Every image under data/images with its real extension, so the page requests the right file"""
    dirs: list[str] = []
    files: dict[str, str] = {}
    if not os.path.isdir(images_path): return {'dirs': dirs, 'files': files}
    for root, _subdirs, names in os.walk(images_path):
        rel = os.path.relpath(root, images_path).replace(os.sep, '/')
        if rel == '.': continue
        dirs.append(rel)
        for f in names:
            stem, ext = os.path.splitext(f)
            ext = ext.lstrip('.')                      # keep the on-disk case: GitHub Pages is case-sensitive
            if ext.lower() not in _IMAGE_EXT_ORDER: continue
            key = f"{rel}/{stem}"
            if key not in files or _IMAGE_EXT_ORDER.index(ext.lower()) < _IMAGE_EXT_ORDER.index(files[key].lower()): files[key] = ext

    return {'dirs': sorted(dirs), 'files': files}

def _load_detailed() -> dict | None:
    """The detailed map's own stations / segments / lines / modes and its traced geometry, or None when it has nothing traced yet."""
    path = paths.DETAILED_FILE
    if not os.path.exists(path):
        print(f"[detailed] no detailed view: {path} does not exist"); return None

    try:        # the website must show exactly what the tracer shows: re-trace any route whose stored path is out of date (stops moved, track edited, ...)
        from devtools.tracks import TrackProject      # needs the tracer's rail graph; without it the stored paths are used as they are
        project = TrackProject(); project.station_path = path       # the stops of every pattern come from the detailed map
        project.sync_geometry(log=print)
    except Exception as e:
        print(f"[detailed] could not check that the traced routes are up to date ({type(e).__name__}: {e}); using the stored paths")

    traced = load_geometry()
    if not traced:
        print(f"[detailed] no detailed view: nothing is traced yet in {paths.GEOMETRY_FILE} (in the tracer: build the routes, then 'Refresh affected lines')"); return None

    ns = load_namespace(path)
    return {'lines': ns['Lines'], 'stations': ns['Stations'], 'nodes': ns['Nodes'], 'segments': ns['Segments'], 'modes': ns['Modes'], 'traced': traced}

def _registries(lines, stations, nodes, segments, modes, traced=None, on_map=None) -> dict[str, Registry]:
    """{'Fantasy': registry, 'Present': registry}, each line in the colour set for it on this map (or picked for it). on_map(category) -> the platform filter of that map (detailed map only)."""
    from core import route_colors as RC
    chosen = RC.explicit(lines)
    return {cat: build_registry(lines, stations, nodes, segments, modes, cat, traced, on_map(cat) if on_map else None, lambda op, line: RC.route_color(op, line, chosen))
            for cat in ('Fantasy', 'Present')}

# The maps the page can show, the one it opens with first: each is built from its own data alone and shares nothing with the others
MAPS = ('detailed', 'simple')

class MapBuilder:
    def __init__(
        self,
        projects:           ProjectsDict,
        destinations:       dict,
        simple:             dict | None = None,              # the simplified map's Lines / Stations / Nodes / Segments / Modes, while it is still shown
        regions_path:       FilePath = paths.REGIONS_DIR,
        detailed:           dict | None | str = 'auto',
    ) -> None:
        self.simple:       dict | None    = simple
        self.projects:     ProjectsDict   = projects
        self.destinations: dict           = destinations
        self.regions_path: FilePath       = regions_path
        self.splash_regions: dict         = {}
        self.detailed: dict | None        = _load_detailed() if detailed == 'auto' else detailed          # data/map_detailed.py and its traced routes; 'auto' loads it when it exists
        self._map:      folium.Map | None = None
        self._datasets: dict[str, dict]   = {}          # map name -> everything the page needs to show that map
        self._basemap_names: BasemapNames = {}

    def build(self) -> None:
        from builder import flag_icons
        flag_icons.build()
        self._map = folium.Map(
            location=[39, -101], zoom_start=5,
            tiles=None, zoom_control=False, prefer_canvas=True,
        )

        self._add_tile_layers()
        self._process_layers()
        if not self._datasets: raise SystemExit("no map to build: neither the simplified nor the detailed map has any lines")
        first = self._datasets[next(iter(self._datasets))]          # the splash shows the map the page opens with
        self.splash_regions = build_splash_regions(self.regions_path, first['Stations'], registries={'Fantasy': first['Fantasy'], 'Present': first['Present']}, modes=first['Modes'])
        self._inject_frontend()
        if self.simple: report_unused(self.simple['Lines'], normalize_stations(self.simple['Stations']), normalize_stations(self.simple['Nodes']), self.simple['Segments'])

    def save(self, path: FilePath) -> None:
        self._map.save(path)

    def _add_tile_layers(self) -> None:
        layers: dict[str, folium.TileLayer] = {}
        for url, name, attr in BASEMAPS: layers[name] = folium.TileLayer(tiles=url, name=name, attr=attr, overlay=False, control=False)

        layers["Light"].add_to(self._map)
        layers["Satellite"].add_to(self._map)
        self._basemap_names = {name: layer.get_name() for name, layer in layers.items()}

    def _simple_destinations(self) -> dict:
        """The venues as the simplified map shows them: none of its stations are linked to them"""
        return {cat: {name: {k: x for k, x in v.items() if k != 'FutureStations'} | {'Stations': []} for name, v in d.items()} for cat, d in (self.destinations or {}).items()}

    def _detailed_destinations(self) -> dict:
        """The venues served by the detailed map's stations, each map with its own"""
        out: dict = {}
        for cat, d in (self.destinations or {}).items():
            out[cat] = {}
            for name, v in d.items():
                pres, fut = list(v.get('Stations') or []), list(v.get('FutureStations') or [])
                out[cat][name] = {k: x for k, x in v.items() if k != 'FutureStations'} | {'Stations': list(dict.fromkeys(pres + fut)), 'StationsByMode': {'Present': pres, 'Fantasy': fut}}

        return out

    def _process_layers(self) -> None:
        built = {'simple': self._simple_map, 'detailed': self._detailed_map}
        for name in MAPS:
            data = built[name]()
            if data: self._datasets[name] = data

    def _simple_map(self) -> dict | None:
        s = self.simple
        if not s: return None
        st, nd = normalize_stations(s['Stations']), normalize_stations(s['Nodes'])
        reg = _registries(s['Lines'], st, nd, s['Segments'], s['Modes'])
        return {'Fantasy': reg['Fantasy'], 'Present': reg['Present'], 'Stations': st, 'Nodes': {**st, **nd}, 'Modes': s['Modes'], 'Destinations': self._simple_destinations()}

    def _detailed_map(self) -> dict | None:
        d = self.detailed
        if not d: return None
        from devtools import availability as av
        only = av.load()
        def on_map(cat):        # a platform belongs to a map unless the tracer set it to the other map only (station setting, or its own)
            view = 'future' if cat == 'Fantasy' else 'present'
            def ok(key):
                stn, _, pl = key.partition(' {')
                return av.effective(only, stn, pl.rstrip('}') or None) in ('both', view)

            return ok

        st, nd = normalize_stations(d['stations']), normalize_stations(d['nodes'])
        reg = _registries(d['lines'], st, nd, d['segments'], d['modes'], d['traced'], on_map)
        fant, pres = reg['Fantasy'], reg['Present']
        print(f"[detailed] traced routes found; detailed lines: {len(fant)} Future, {len(pres)} Present")
        if not (fant or pres):
            print("[detailed] no detailed view: none of the traced routes matches a line in data/map_detailed.py (check the operator / line / pattern names)")
            return None

        on_p, on_f = on_map('Present'), on_map('Fantasy')
        one_map = {k: 'Present' if on_p(k) else 'Fantasy' for k, v in st.items() if isinstance(v, dict) and v.get('Span') and on_p(k) != on_f(k)}          # platforms on one map only: the page draws every platform of the map shown, used or not
        return {'Fantasy': fant, 'Present': pres, 'Stations': st, 'Nodes': {**st, **nd}, 'Modes': d['modes'], 'Destinations': self._detailed_destinations(),
                'FutureLabels': av.future_names(), 'PlatformMaps': one_map}

    def _inject_frontend(self) -> None:
        # The splash outlines must exist before map.js runs
        manifest: str = json.dumps(_scan_images(paths.IMAGES_DIR), separators=(',', ':')).replace('</', '<\\/')
        splash_regions_script: str = (f"<script>var SplashRegions = {json.dumps(self.splash_regions)};</script>"
                                      f"<script>var ImageManifest = {manifest};</script>")
        sidebar_html: str = (
            f"<style>\n{_read_web('styles.css')}\n</style>"
            + _read_web('template.html')
            + splash_regions_script
            + f"<script>\n{_read_web('map.js')}\n</script>"
        )

        init_script: str = JsBridge(
            datasets            = self._datasets,
            map_name            = self._map.get_name(),  # type: ignore[union-attr]
            basemap_layer_names = self._basemap_names,
            info_points         = self.projects,
        ).generate()

        self._map.get_root().html.add_child(folium.Element(sidebar_html + init_script))  # type: ignore[union-attr]