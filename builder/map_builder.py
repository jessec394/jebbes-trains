from __future__ import annotations

import os
import re

from builder.line_paths import lighten
from builder.layer_processor import build_registry
from builder.js_bridge       import page_scripts, script_json, split_outlines
from builder.airport_places  import airport_places
from builder.audit           import report_unused
from builder.region_outlines import build_splash_regions
from core                    import paths
from core.datafile           import load_namespace
from core.fileio             import atomic_write
from core.station_resolver   import base_of, normalize_stations
from core.traced             import load_geometry
from core.types import ProjectsDict, Registry, FilePath

CARTO_API_KEY: str = os.environ.get("CARTO_API_KEY", "")

if not CARTO_API_KEY:
    try:
        from builder.carto_key import CARTO_API_KEY
    except ImportError:
        pass

def _carto_url(style: str) -> str:
    base = f"https://{{s}}.basemaps.cartocdn.com/{style}/{{z}}/{{x}}/{{y}}{{r}}.png"
    return f"{base}?key={CARTO_API_KEY}" if CARTO_API_KEY else base

_OSM = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
_CARTO = '&copy; <a href="https://carto.com/attributions">CARTO</a>'
BASEMAPS: dict[str, tuple[str, str]] = {          # name -> (tiles, credit); the page opens on the first
    "Light":     (_carto_url("light_all"), _CARTO),
    "Satellite": ("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", "Esri, Maxar, Earthstar Geographics"),
}

PAGE_CODE = ('map', 'sidebar', 'stations', 'lanes', 'tags', 'places', 'globe',
             'browse', 'data', 'search', 'trips', 'explore', 'alive', 'tools')          # web/*.js, joined in this order into one script (they share their names)

def _site_url() -> str:
    """The address the page is published at, for the tags that need it in full"""
    with open(os.path.join(paths.ROOT, 'CNAME'), encoding='utf-8') as f:
        return 'https://' + f.read().strip()

def _read_web(filename: str, minify: bool = True) -> str:
    with open(os.path.join(paths.WEB_DIR, filename), 'r', encoding='utf-8') as f:
        content = f.read()

    if not minify: return content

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
            return rcssmin.cssmin(content, keep_bang_comments=True)
        except ImportError:
            print("Note: `pip install rcssmin` to strip CSS comments from the shipped page.")

    return content

_IMAGE_EXT_ORDER = ('jpg', 'jpeg', 'png', 'webp', 'gif')     # same order web/browse.js probes in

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
        print(f"[detailed] no detailed view: nothing is traced yet in {paths.GEOMETRY_DIR} (in the tracer: build the routes, then 'Refresh affected lines')"); return None

    ns = load_namespace(path)
    return {'lines': ns['Lines'], 'stations': ns['Stations'], 'nodes': ns['Nodes'], 'segments': ns['Segments'], 'modes': ns['Modes'], 'traced': traced}

def _registries(lines, stations, nodes, segments, modes, traced=None, on_map=None) -> dict[str, Registry]:
    """{'Fantasy': registry, 'Present': registry}, each line in the colour set for it on this map (or picked for it). on_map(category) -> the platform filter of that map (detailed map only)."""
    from core import route_colors as RC
    chosen, short = RC.explicit(lines), RC.short_names(lines)
    return {cat: build_registry(lines, stations, nodes, segments, modes, cat, traced, on_map(cat) if on_map else None, lambda op, line: RC.route_color(op, line, chosen), short)
            for cat in ('Fantasy', 'Present')}

def _served(registry: Registry) -> set[str]:
    """The stations a map's lines stop at"""
    return {base_of(k) for e in registry for k in [*e['AllLineStations'], *(k for p in e['Patterns'] for k in p['Stations'])]}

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
        places = airport_places((destinations or {}).get('Airports') or {})
        self.destinations: dict           = {cat: {name: v | {'Place': places[name]} if cat == 'Airports' and name in places else v for name, v in d.items()} for cat, d in (destinations or {}).items()}
        self.regions_path: FilePath       = regions_path
        self.splash_regions: dict         = {}
        self.detailed: dict | None        = _load_detailed() if detailed == 'auto' else detailed          # data/map_detailed.py and its traced routes; 'auto' loads it when it exists
        self._datasets: dict[str, dict]   = {}          # map name -> everything the page needs to show that map
        self._files:    dict[str, str]    = {}          # files the page fetches later: name in assets/ -> text
        self._html:     str               = ''

    def build(self) -> None:
        from builder import flag_icons
        flag_icons.build()
        self._process_layers()
        if not self._datasets: raise SystemExit("no map to build: neither the simplified nor the detailed map has any lines")
        first = self._datasets[next(iter(self._datasets))]          # the splash shows the map the page opens with
        self.splash_regions = build_splash_regions(self.regions_path, first['Stations'], registries={'Fantasy': first['Fantasy'], 'Present': first['Present']}, modes=first['Modes'])
        self._html = self._page()
        if self.simple: report_unused(self.simple['Lines'], normalize_stations(self.simple['Stations']), normalize_stations(self.simple['Nodes']), self.simple['Segments'])

    def save(self, path: FilePath) -> None:
        """The page, and beside it in assets/ the files it fetches later"""
        folder = os.path.join(os.path.dirname(path), 'assets')
        for to, text in [(os.path.join(folder, name), text) for name, text in self._files.items()] + [(path, self._html)]:
            try: atomic_write(to, text, newline='\n')
            except OSError as e: raise SystemExit(f"{to} could not be written: another program is using it ({e.strerror}). The old one is still there; run main.py again in a moment.")

    def _simple_destinations(self) -> dict:
        """The venues as the simplified map shows them: none of its stations are linked to them"""
        return {cat: {name: {k: x for k, x in v.items() if k != 'FutureStations'} | {'Stations': []} for name, v in d.items()} for cat, d in (self.destinations or {}).items()}

    def _detailed_destinations(self, served: dict[str, set[str]]) -> dict:
        """The venues served by the detailed map's stations, each map with its own, and only those with a line there"""
        out: dict = {}
        for cat, d in (self.destinations or {}).items():
            out[cat] = {}
            for name, v in d.items():
                pres, fut = [s for s in v.get('Stations') or [] if s in served['Present']], [s for s in v.get('FutureStations') or [] if s in served['Fantasy']]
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
        lighten([fant, pres])
        print(f"[detailed] traced routes found; detailed lines: {len(fant)} Future, {len(pres)} Present")
        if not (fant or pres):
            print("[detailed] no detailed view: none of the traced routes matches a line in data/map_detailed.py (check the operator / line / pattern names)")
            return None

        served = {cat: _served(r) for cat, r in reg.items()}          # a station no line stops at is only in the tracer: nothing of it goes on the page
        st = {k: s for k, s in st.items() if base_of(k) in served['Fantasy'] | served['Present']}
        return {'Fantasy': fant, 'Present': pres, 'Stations': st, 'Nodes': {**st, **nd}, 'Modes': d['modes'], 'Destinations': self._detailed_destinations(served),
                'FutureLabels': av.future_names()}

    def _page(self) -> str:
        splash, outlines = split_outlines({k: v for k, v in self.splash_regions.items() if k != 'Borders'})
        scripts, self._files = page_scripts(
            self._datasets, self.projects, outlines, self.splash_regions.get('Borders') or {'Unit': 1, 'Lines': [[], []]},
            leaflet = _read_web('vendor/leaflet.js', minify=False),          # as published, its licence line kept
            start   = f"var BASEMAPS = {script_json(BASEMAPS)}, DATA_CREDIT = {script_json('Rail lines ' + _OSM)};\n" + _read_web('start.js'),
            globe   = f"var SplashRegions = {script_json(splash)}, ImageManifest = {script_json(_scan_images(paths.IMAGES_DIR))};",          # must exist before the page's code runs
            code    = '\n'.join(_read_web(f + '.js') for f in PAGE_CODE),
        )
        parts = {
            'SITE':     _site_url(),
            'STYLES':   '\n'.join(_read_web(f) for f in ('vendor/leaflet.css', 'vendor/reboot.css', 'styles.css')),
            'TEMPLATE': _read_web('template.html'),
            'SCRIPTS':  scripts,
        }
        return re.sub(r'%([A-Z]+)%', lambda m: parts[m[1]], _read_web('page.html'))
