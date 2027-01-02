"""Writes the map data for the Leaflet frontend: the first map into the page, the others into files of their own"""

from __future__ import annotations

import hashlib
import json
import math
from typing import Any
import numpy as np
from core.kept import data_print, kept
from core.types import StationDict, ProjectsDict

_DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'          # web/data.js LINE_DIGITS must match

def _number(v: int, out: list[str]) -> None:
    """A signed whole number as text, 5 bits a character"""
    v = v * 2 if v >= 0 else -v * 2 - 1
    while v >= 32: out.append(_DIGITS[32 | v & 31]); v >>= 5
    out.append(_DIGITS[v])

def _grid(pl) -> np.ndarray | None:
    """A polyline in whole millionths of a degree, or None when that would move a point"""
    at = np.array(pl, dtype=float); whole = np.rint(at * 1e6)
    return whole.astype(np.int64) if (whole / 1e6 == at).all() else None

def _parting(grids: list[np.ndarray]) -> list[list[int]]:
    """For each line, the places along it where a stretch ends: its last point, and any with other than two points next to it on all the lines (the end of a line counts as one)"""
    if not grids: return []
    flat = np.concatenate(grids); ends = np.cumsum([len(g) for g in grids])
    _, at = np.unique((flat[:, 0] << 32) + flat[:, 1], return_inverse=True); at = at.ravel()
    before, after = np.empty_like(at), np.empty_like(at)
    before[1:], after[:-1] = at[:-1], at[1:]
    before[np.concatenate(([0], ends[:-1]))] = -1; after[ends - 1] = -1          # -1: no point there
    n = int(at.max()) + 2
    pairs = np.unique(np.concatenate((at * n + before + 1, at * n + after + 1)))
    part = np.bincount(pairs // n, minlength=n)[at] != 2; part[ends - 1] = True
    return [[i for i in (np.flatnonzero(part[end - len(g):end])).tolist() if i] for g, end in zip(grids, ends.tolist())]

def pack_lines(polylines: list) -> tuple[str, list, int]:
    """Polylines as (stretches, one entry per polyline, the step their points are counted in, in millionths of a degree). Lines run over the same track again and again, so each stretch between two places where lines part is sent once (DecodeLines in web/data.js puts the lines back together exactly).
    stretches: each point's step from the one before it, a space between stretches; from a stretch's third point on, the longer way (north or east) as it is, the other as how far it strays from straight on. An entry: the numbers of its stretches as text, -1 - n for stretch n run backwards, each as its step from the number that would follow on.
    A polyline with finer coordinates, or a single point, is its own entry, a plain list."""
    grids = [_grid(pl) if len(pl) > 1 else None for pl in polylines]
    step = next(s for s in (5, 2, 1) if all((g % s == 0).all() for g in grids if g is not None))
    if step > 1: grids = [None if g is None else g // step for g in grids]
    parting = iter(_parting([g for g in grids if g is not None]))
    number: dict[tuple, int] = {}
    text: list[str] = []
    entries: list = []
    pen = (0, 0)
    for pl, g in zip(polylines, grids):
        if g is None: entries.append(pl); continue
        out: list[str] = []
        start, follow = 0, 0
        points = list(map(tuple, g.tolist()))
        for i in next(parting):
            run = tuple(points[start:i + 1]); start = i
            n = number.get(run)
            if n is None and (back := number.get(run[::-1])) is not None: n = -1 - back
            if n is None:
                n = number[run] = len(number)
                if text: text.append(' ')
                pa = pb = 0
                for at, p in enumerate(run):
                    a, b = p[0] - pen[0], p[1] - pen[1]; pen = p
                    if at > 1 and (pa or pb):
                        if abs(pa) >= abs(pb): out_a, out_b = a, b - math.floor(a * pb / pa + 0.5)
                        else: out_a, out_b = a - math.floor(b * pa / pb + 0.5), b
                    else: out_a, out_b = a, b
                    _number(out_a, text); _number(out_b, text)
                    pa, pb = a, b

            _number(n - follow, out); follow = n + 1

        entries.append(''.join(out))

    return ''.join(text), entries, step

def _pack_station(key: str, s: dict, regions: dict[tuple, int]) -> dict:
    """A station with its region by number, no label where that is its key's own name, and its platform as steps from its middle in hundred-thousandths of a degree (UnpackStations in web/data.js)"""
    out = dict(s)
    if isinstance(s.get('Region'), (list, tuple)): out['Region'] = regions.setdefault(tuple(s['Region']), len(regions))
    if s.get('Label') == key.split(' [')[0]: del out['Label']
    at, span = s.get('Location'), s.get('Span')
    if at and span and all(p and len(p) == 2 for p in span):
        o = [round(v * 1e5) for v in at]; out['Span'] = [round(v * 1e5) - w for p in span for v, w in zip(p, o)]          # a meter is close enough for the page: only the tracer needs the ends to the centimeter
    return out

_PATHS = ('Coords', 'Runs')          # a line's paths as drawn, and its routes from end to end (builder/line_paths.py)

def _packed(d: dict, name: str) -> dict:
    """A map's data with the paths of its lines packed together, both views' in one, and its stations named by number where lines list them"""
    lines = [e for view in ('Fantasy', 'Present') for e in d[view]]
    paths = [pl for e in lines for part in _PATHS for pl in e['Geometry'].get(part, [])]
    with open(__file__, 'rb') as f: code = f.read()
    stretches, entries, step = kept(f'packed-{name}', data_print([code, np.__version__, paths]), lambda: pack_lines(paths))
    it = iter(entries)
    number = {k: i for i, k in enumerate([*d['Stations'], *(k for k in d['Nodes'] if k not in d['Stations'])])}
    ids = lambda keys: [number.get(k, k) for k in keys]
    def pattern(p): return p | {'Stations': ids(p['Stations'])} | ({'Alt': [ids(g) for g in p['Alt']]} if 'Alt' in p else {})
    def one(e): return e | {'AllLineStations': ids(e['AllLineStations']), 'Patterns': [pattern(p) for p in e['Patterns']],
                            'Geometry': e['Geometry'] | {part: [next(it) for _ in e['Geometry'][part]] for part in _PATHS if part in e['Geometry']}}
    regions: dict[tuple, int] = {}
    stations = {k: _pack_station(k, s, regions) for k, s in d['Stations'].items()}
    return d | {'Stations': stations, 'Regions': [list(r) for r in regions], 'Stretches': stretches, 'Step': step, 'Fantasy': [one(e) for e in d['Fantasy']], 'Present': [one(e) for e in d['Present']]}

def script_json(o: Any) -> str:
    """JSON safe inside a <script> element"""
    return json.dumps(o, separators=(',', ':')).replace('<', '\\u003c')

def _extra_nodes(named: StationDict, all_nodes: StationDict) -> StationDict:
    """What all_nodes has beyond the named stations (the page puts the two back together, so the stations are not sent twice)"""
    return {k: v for k, v in all_nodes.items() if k not in named or named[k] != v}

def split_outlines(splash: dict) -> tuple[dict, dict]:
    """The opening globe's data without the outlines of the states and provinces, and those on their own: only wanted once a country is opened, and a fifth of the page"""
    shapes = {code: [[s['D'], s['DFine']] if s.get('DFine') else [s['D']] for s in c['Subs']] for code, c in splash['Countries'].items()}
    bare = {code: c | {'Subs': [{k: v for k, v in s.items() if k not in ('D', 'DFine')} for s in c['Subs']]} for code, c in splash['Countries'].items()}
    return splash | {'Countries': bare}, shapes

def _asset(name: str, text: str) -> str:
    """Its address: a new one whenever the text changes, so no visitor is left with an old copy"""
    return f'assets/{name}?v=' + hashlib.sha256(text.encode()).hexdigest()[:12]

def _js_string(text: str) -> str: return "'" + text.replace('\\', '\\\\').replace("'", "\\'") + "'"

def page_scripts(datasets: dict[str, dict], info_points: ProjectsDict, outlines: dict, borders: dict, leaflet: str, start: str, globe: str, code: str) -> tuple[str, dict[str, str]]:
    """(the page's script tags, {file name: script} for assets/). Every part is a file of its own, so a visitor who comes back fetches only the ones that changed; the opening globe is drawn while the map's data is still on its way.
    datasets: map name -> Fantasy / Present registries, Stations, Nodes (stations included), Modes, Destinations and that map's extras; the page opens with the first, the others are fetched when asked for."""
    sets = {name: json.dumps(_packed(d | {'Nodes': _extra_nodes(d['Stations'], d['Nodes'])}, name), separators=(',', ':')) for name, d in datasets.items()}
    first, *later = sets
    files = {'leaflet.js': leaflet, 'globe.js': globe, 'app.js': code,
             'map-data.js': f'var MapData = {_js_string(sets[first])};\nvar ProjectData = {script_json(info_points)};'}          # the map as text: read much faster than as a script
    now = list(files)
    files |= {f'{name}-map.js': f'AddDataSet({json.dumps(name)}, {sets[name]});' for name in later}
    urls = {name: _asset(f'{name}-map.js', files[f'{name}-map.js']) for name in later}
    files['regions.js'] = f'AddRegionShapes({script_json(outlines)});'
    files['borders.js'] = f'AddBorders({script_json(borders)});'          # fetched when the blank map is first shown
    build = hashlib.sha256((code + files['map-data.js']).encode()).hexdigest()[:16]
    tag = {name: f'<script src="{_asset(name, files[name])}" onerror="Missing()"></script>' for name in now}
    return f"""{tag['leaflet.js']}
<script>
{start}
var PageBuild = {json.dumps(build)}, BordersFile = {json.dumps(_asset('borders.js', files['borders.js']))}, RegionsFile = {json.dumps(_asset('regions.js', files['regions.js']))};
</script>
{tag['globe.js']}
{tag['app.js']}
{tag['map-data.js']}
<script>StartPage({json.dumps(first)}, {script_json(urls)}, ProjectData);</script>""", files
