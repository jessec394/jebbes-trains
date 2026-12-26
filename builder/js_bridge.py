"""Writes the map data for the Leaflet frontend: the first map into the page, the others into files of their own"""

from __future__ import annotations

import hashlib
import json
from typing import Any
from core.types import StationDict, ProjectsDict

_DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'          # map.js LINE_DIGITS must match

def _number(v: int, out: list[str]) -> None:
    """A signed whole number as text, 5 bits a character"""
    v = v * 2 if v >= 0 else -v * 2 - 1
    while v >= 32: out.append(_DIGITS[32 | v & 31]); v >>= 5
    out.append(_DIGITS[v])

def _grid(pl) -> list[tuple[int, int]] | None:
    """A polyline in whole millionths of a degree, or None when that would move a point"""
    pts = [(round(a * 1e6), round(b * 1e6)) for a, b in pl]
    return pts if all(p[0] / 1e6 == a and p[1] / 1e6 == b for p, (a, b) in zip(pts, pl)) else None

def pack_lines(polylines: list) -> tuple[str, list]:
    """Polylines as (stretches, one entry per polyline). Lines run over the same track again and again, so each stretch between two places where lines part is sent once (DecodeLines in map.js puts the lines back together exactly).
    stretches: each point's step from the one before it, a space between stretches. An entry: the numbers of its stretches as text, -1 - n for stretch n run backwards, each as its step from the number that would follow on.
    A polyline with finer coordinates, or a single point, is its own entry, a plain list."""
    grids = [_grid(pl) if len(pl) > 1 else None for pl in polylines]
    beside: dict[tuple, set] = {}          # a point -> the points next to it on any line; None where a line ends
    for g in grids:
        if not g: continue
        for i, p in enumerate(g):
            near = beside.setdefault(p, set())
            near.add(g[i - 1] if i else None)
            near.add(g[i + 1] if i + 1 < len(g) else None)

    number: dict[tuple, int] = {}
    text: list[str] = []
    entries: list = []
    pen = (0, 0)
    for pl, g in zip(polylines, grids):
        if not g: entries.append(pl); continue
        out: list[str] = []
        start, follow = 0, 0
        for i in range(1, len(g)):
            if i + 1 < len(g) and len(beside[g[i]]) == 2: continue
            run = tuple(g[start:i + 1]); start = i
            n = number.get(run)
            if n is None and (back := number.get(run[::-1])) is not None: n = -1 - back
            if n is None:
                n = number[run] = len(number)
                if text: text.append(' ')
                for p in run:
                    _number(p[0] - pen[0], text); _number(p[1] - pen[1], text)
                    pen = p

            _number(n - follow, out); follow = n + 1

        entries.append(''.join(out))

    return ''.join(text), entries

def _packed(d: dict) -> dict:
    """A map's data with the paths of its lines packed together, both views' in one"""
    lines = [e for view in ('Fantasy', 'Present') for e in d[view]]
    stretches, entries = pack_lines([pl for e in lines for pl in e['Geometry']['Coords']])
    it = iter(entries)
    def one(e): return e | {'Geometry': e['Geometry'] | {'Coords': [next(it) for _ in e['Geometry']['Coords']]}}
    return d | {'Stretches': stretches, 'Fantasy': [one(e) for e in d['Fantasy']], 'Present': [one(e) for e in d['Present']]}

def script_json(o: Any) -> str:
    """JSON safe inside a <script> element"""
    return json.dumps(o, separators=(',', ':')).replace('<', '\\u003c')

def _extra_nodes(named: StationDict, all_nodes: StationDict) -> StationDict:
    """What all_nodes has beyond the named stations (the page puts the two back together, so the stations are not sent twice)"""
    return {k: v for k, v in all_nodes.items() if k not in named or named[k] != v}

def page_data(datasets: dict[str, dict], info_points: ProjectsDict) -> tuple[str, dict[str, str]]:
    """(the script blocks that start the page, {file name: script} for the maps fetched only when asked for).
    datasets: map name -> Fantasy / Present registries, Stations, Nodes (stations included), Modes, Destinations and that map's extras; the page opens with the first."""
    sets = {name: script_json(_packed(d | {'Nodes': _extra_nodes(d['Stations'], d['Nodes'])})) for name, d in datasets.items()}
    first, *later = sets
    files = {f'{name}-map.js': f'AddDataSet({json.dumps(name)}, {sets[name]});' for name in later}
    urls = {name: f'assets/{name}-map.js?v=' + hashlib.sha256(files[f'{name}-map.js'].encode()).hexdigest()[:12] for name in later}          # a new address whenever the data changes, so no visitor is left with an old copy
    return f"""<script type="application/json" id="MapData">{sets[first]}</script>
<script>
StartPage({json.dumps(first)}, {script_json(urls)}, {script_json(info_points)});
</script>""", files
