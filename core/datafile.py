"""Reading and writing the map data files (data/map_simplified.py, data/map_detailed.py)"""
from __future__ import annotations
import json, re
from typing import Any

from core.fileio import FileCache, read_text

NAMES = ('Modes', 'Nodes', 'Stations', 'Segments', 'Lines', 'Destinations', 'Projects')
CATEGORIES = ('Fantasy', 'Present')          # the order the Lines block lists them in

# Loading

_CODE: dict = {}
_BLOCK = re.compile(r'^([A-Za-z_]\w*) = \{', re.M)
_ENTRY = re.compile(r'^    "', re.M)
_ENTRIES: dict = {}          # block name -> {entry text: its code}, of the block as last run
_WHOLE: set = set()          # the blocks compiled whole once already

def _compiled(src: str, path: str):
    code = _CODE.pop(src, None) or compile(src, path, 'exec')
    _CODE[src] = code                                   # the latest used are kept
    while len(_CODE) > 24: _CODE.pop(next(iter(_CODE)))
    return code

def _by_entry(name: str, src: str, path: str) -> list | None:
    """A block's entries, each compiled on its own and kept, so an edit compiles only the entries it changed (None: not laid out that way)"""
    at = [m.start() for m in _ENTRY.finditer(src)]; end = src.find('\n}', at[-1] if at else 0) + 1
    if len(at) < 200 or src[:at[0]] != f'{name} = {{\n' or not end or not src[end + 1:].isspace(): return None
    old, new, out = _ENTRIES.get(name, {}), {}, []
    try:
        for a, b in zip(at, at[1:] + [end]):
            s = src[a:b]; code = old.get(s) or new.get(s) or compile('{' + s + '}', path, 'eval')
            new[s] = code; out.append(code)
    except SyntaxError: return None

    _ENTRIES[name] = new
    return out

def exec_source(src: str, path: str = '<map data>') -> dict:
    """Run a map data file's text -> its namespace (Modes, Stations, ...). Compiled block by block, a big block that has been edited entry by entry, and kept per text, so an edit compiles only what it changed; each run still builds fresh objects."""
    heads = list(_BLOCK.finditer(src)); at = [m.start() for m in heads]
    parts = [(m[1] if m else None, src[a:b]) for m, a, b in zip([None] + heads[1:], [0] + at[1:], at[1:] + [len(src)])] if at else [(None, src)]
    ns: dict = {'__name__': 'map_data', '__file__': path}
    try:
        run = []
        for name, p in parts:
            codes = _by_entry(name, p, path) if name in _WHOLE and p not in _CODE else None
            run.append((name, codes) if codes else (None, _compiled(p, path)))
            if name: _WHOLE.add(name)
    except SyntaxError: run = [(None, compile(src, path, 'exec'))]          # not laid out in blocks, or really broken: the whole file says where

    for name, code in run:
        if name is None: exec(code, ns); continue
        d = ns[name] = {}
        for c in code: d.update(eval(c, ns))

    return ns

def load_namespace(path: str) -> dict:
    """Run the file fresh: always current, and immune to a stale .pyc after a write-back."""
    return exec_source(read_text(path), path)

_NS = FileCache(load_namespace)

def load_namespace_cached(path: str) -> dict:
    """load_namespace, kept until the file changes. READ ONLY: callers must not change what it returns."""
    return _NS.get(path)

def keep_namespace(path: str, ns: dict) -> None:
    """ns is what the file as just written runs to: kept, so the next read need not run it again. READ ONLY from here on."""
    _NS.put(path, ns)

def forget_namespace(path: str) -> None:
    _NS.forget(path)

def norm(o) -> str:
    """A canonical text of a data structure, to compare two of them."""
    return json.dumps(o, sort_keys=True, default=lambda x: sorted(x) if isinstance(x, (set, frozenset)) else str(x))

# Formatting (the layout every write-back keeps)

def fmt_coord(c) -> str:
    return f"({float(c[0]):.5f}, {float(c[1]):.5f})"

def fmt_end(c) -> str:
    """An end of a platform: five decimals, or up to seven where it has them"""
    def f(v):
        s = f"{float(v):.7f}"
        return s[:-2] + s[-2:].rstrip('0')
    return f"({f(c[0])}, {f(c[1])})"

def _items(d: dict) -> str:
    parts = []
    if 'Location' in d: parts.append(f"'Location': {fmt_coord(d['Location'])}")
    for k in sorted(v for v in d if v not in ('Location', 'Platforms')):
        parts.append(f"'Span': [{', '.join(fmt_end(x) for x in d[k])}]" if k == 'Span' else f"{k!r}: {d[k]!r}")

    return ", ".join(parts)

def fmt_station(key: str, d: dict) -> str:
    """One line, or for a station with platforms a block with one line per platform (a platform is always a dict with its Location)."""
    if not d.get('Platforms'): return f'    "{key}": {{{_items(d)}}},\n'
    head = _items(d)
    out = f'    "{key}": {{\n' + (f'        {head},\n' if head else '') + "        'Platforms': {\n"
    for name in sorted(d['Platforms']):
        p = d['Platforms'][name]
        p = p if isinstance(p, dict) else {'Location': p}
        out += f"            {name!r}: {{{_items(p)}}},\n"

    return out + "        },\n    },\n"

def fmt_stations(stations: dict) -> str:
    return "Stations = {\n" + "".join(fmt_station(k, stations[k]) for k in sorted(stations)) + "}\n"

def fmt_segment(key: str, content: dict) -> str:
    return f'    "{key}": {{\n' + ''.join(f'        "{k}": {content[k]!r},\n' for k in sorted(content)) + '    },\n'

def fmt_lines(lines: dict) -> str:
    out = "Lines = {\n"
    for op in sorted(lines):
        out += f'    "{op}": {{\n'
        for ln in sorted(lines[op]):
            out += f'        "{ln}": {{\n'
            for cat in CATEGORIES:
                if cat not in lines[op][ln]: continue
                out += f'            "{cat}": {{\n'
                for pn in sorted(lines[op][ln][cat]): out += f'                "{pn}": {lines[op][ln][cat][pn]!r},\n'
                out += "            },\n"

            out += "        },\n"

        out += "    },\n"

    return out + "}\n"

def fmt_modes(modes: dict) -> str:
    return "Modes = {\n" + ''.join(f'    "{k}": {{{", ".join(f"{a!r}: {b!r}" for a, b in v.items())}}},\n' for k, v in modes.items()) + "}\n"

def _fmt_nodes(nodes: dict) -> str:
    out = "Nodes = {\n"
    for key in sorted(nodes):
        v = nodes[key]
        out += (f"    \"{key}\": {{'Location': {fmt_coord(v['Location'])}}},\n" if isinstance(v, dict) and 'Location' in v
                else f'    "{key}": {v!r},\n')

    return out + "}\n"

def _fmt_projects(projects: dict) -> str:
    out = "Projects = {\n"
    for key in sorted(projects):
        v = projects[key]
        inner = f'"Type": {v["Type"]!r}, "Location": {fmt_coord(v["Location"])}, "Radius": {v["Radius"]!r}'
        for k in sorted(k for k in v if k not in ('Type', 'Location', 'Radius')): inner += f', {k!r}: {v[k]!r}'
        out += f'    "{key}": {{{inner}}},\n'

    return out + "}"

def format_simplified_map(ns: dict[str, Any]) -> str:
    """The whole simplified map file (data/map_simplified.py) in its canonical layout."""
    stations = "Stations = {\n" + "".join(
        fmt_station(k, v) if isinstance(v, dict) and ('Location' in v or v.get('Platforms')) else f'    "{k}": {v!r},\n'
        for k, v in sorted(ns['Stations'].items())) + "}\n"
    segments = "Segments = {\n" + "".join(
        fmt_segment(k, v) if isinstance(v, dict) else f'    "{k}": {{\n    }},\n' for k, v in sorted(ns['Segments'].items())) + "}\n"
    return "\n".join((fmt_modes(ns['Modes']), _fmt_nodes(ns['Nodes']), stations, segments, fmt_lines(ns['Lines']), *([_fmt_projects(ns['Projects'])] if ns.get('Projects') else []))).rstrip('\n')