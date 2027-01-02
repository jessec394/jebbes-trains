"""The detailed map's traced routes: operator -> line -> pattern -> category -> path.

Kept in data/tracks/geometry/, one file per route, so no file outgrows what GitHub takes (100 MB) however many routes there are, and a change writes one route.
A route's platform choices run on the same track nearly all the way: its paths are cut into pieces at the same points of the map, and each different piece is written once."""
from __future__ import annotations
import atexit, hashlib, json, os, re, threading
from itertools import accumulate

from core import paths
from core.fileio import _retry, atomic_write, read_text

CATS = ('Present', 'Fantasy')

# One route <-> its file

SCALE = 1_000_000          # positions are whole millionths of a degree, each point after a piece's first as the step from the one before

def _cut_here(a: int, b: int) -> bool: return (a * 73856093 ^ b * 19349663) & 63 == 0          # by the point itself, so the same track is cut at the same places in every path

def encode_route(key, path) -> str:
    """A route's file; the path comes back from decode_route exactly as it was"""
    seen, pieces, runs = {}, [], []
    for line in as_polylines(path):
        run, cur = [], []
        def close():
            k = tuple(cur); n = seen.get(k)
            if n is None:
                n = seen[k] = len(pieces); flat = [cur[0], cur[1]]
                for i in range(2, len(cur)): flat.append(cur[i] - cur[i - 2])
                pieces.append(flat)

            run.append(n); cur.clear()

        for p in line:
            a, b = round(p[0] * SCALE), round(p[1] * SCALE)
            if len(p) != 2 or a / SCALE != p[0] or b / SCALE != p[1]: raise ValueError(f'{key}: a point with more than 6 decimals: {p}')
            if cur and _cut_here(a, b): close()
            cur += (a, b)

        if cur: close()
        runs.append(run)

    one = bool(path) and isinstance(path[0][0], (int, float))
    return ('{\n "route": ' + json.dumps(list(key), ensure_ascii=False) + ',\n "single": ' + json.dumps(one) + ',\n "paths": [\n  ' + ',\n  '.join(json.dumps(r, separators=(',', ':')) for r in runs)
            + '\n ],\n "pieces": [\n  ' + ',\n  '.join(json.dumps(p, separators=(',', ':')) for p in pieces) + '\n ]\n}\n')

def decode_route(text: str):
    """-> (key, path)"""
    d = json.loads(text)
    pieces = [[[a / SCALE, b / SCALE] for a, b in zip(accumulate(p[::2]), accumulate(p[1::2]))] for p in d['pieces']]
    lines = [[q for n in run for q in pieces[n]] for run in d['paths']]
    return tuple(d['route']), lines[0] if d['single'] else lines

def route_file(key) -> str:
    name = re.sub(r'[^A-Za-z0-9]+', '-', ' '.join(key)).strip('-')[:90]
    return f"{name}.{hashlib.sha1('|'.join(key).encode()).hexdigest()[:8]}.json"          # told apart by the end where the names look alike

# The whole of it, kept in memory for as long as the files stay as they are

_LOCK, _WRITING, _TAKING = threading.Lock(), threading.Lock(), threading.Lock()
_KEPT: dict = {}          # folder -> (its files as they were, routes, {file: path})
_SOON: dict = {}          # folder -> (routes waiting to be written, the timer that will)

def _files(folder: str) -> dict:
    """{file: (time, size)}"""
    try:
        with os.scandir(folder) as it: return {e.name: (e.stat().st_mtime_ns, e.stat().st_size) for e in it if e.name.endswith('.json')}
    except FileNotFoundError: return {}

def load_geometry(folder: str = paths.GEOMETRY_DIR) -> dict:
    """READ ONLY: the routes themselves, not a copy"""
    with _LOCK: wait = _SOON.get(folder)
    if wait: return wait[0]          # routes waiting to be written are the current ones
    _take_over(folder)
    with _LOCK:
        if folder in _SOON: return _SOON[folder][0]
        now = _files(folder); was = _KEPT.get(folder)
        if was and was[0] == now: return was[1]
        routes, by_file = {}, {}
        for name, sig in now.items():
            path = was[2].get(name) if was and was[0].get(name) == sig else None
            try: key, path = (tuple(path[0]), path[1]) if path else decode_route(read_text(os.path.join(folder, name)))
            except (OSError, ValueError, KeyError, IndexError, TypeError) as e:          # traced again by the next build
                print(f'[detailed] {name} cannot be read ({e}): that route will be traced again'); continue

            by_file[name] = (key, path); get_entry(routes, *key, create=True); routes[key[0]][key[1]][key[2]][key[3]] = path

        _KEPT[folder] = (now, routes, by_file)
        return routes

def one_path(key: tuple, folder: str = paths.GEOMETRY_DIR):
    """READ ONLY: one route's path (or None), by itself: until the rest have been read, only its own file is"""
    wait, kept = _SOON.get(folder), _KEPT.get(folder)
    if wait or kept: return get_entry(load_geometry(folder), *key)
    try: own, path = decode_route(read_text(os.path.join(folder, route_file(key))))
    except FileNotFoundError: return None
    except (OSError, ValueError, KeyError, IndexError, TypeError): return get_entry(load_geometry(folder), *key)
    return path if tuple(own) == tuple(key) else get_entry(load_geometry(folder), *key)

def traced_already(folder: str = paths.GEOMETRY_DIR):
    """-> has(operator, line, pattern, category): whether a route has a path, told from the names of the files, without waiting for the paths themselves to be read"""
    wait = _SOON.get(folder); names = None if wait else _files(folder)
    if names: return lambda *key: route_file(key) in names
    routes = wait[0] if wait else load_geometry(folder)
    return lambda *key: bool(get_entry(routes, *key))

def save_geometry(routes: dict, folder: str = paths.GEOMETRY_DIR) -> None:
    """Writes the routes that changed, and takes away the files of those that are gone. routes must not be changed in place afterwards"""
    with _WRITING:
        os.makedirs(folder, exist_ok=True)
        with _LOCK: was = _KEPT.get(folder)
        now, by_file = _files(folder), {}
        for *key, path in iter_routes(routes):
            if not path: continue
            key = tuple(key); name = route_file(key); by_file[name] = (key, path); old = was and was[2].get(name)
            if old and old[1] is path and now.get(name) == was[0].get(name): continue          # as it was written
            atomic_write(os.path.join(folder, name), encode_route(key, path), newline='\n')

        for name in now:
            if name not in by_file: _retry(lambda: os.remove(os.path.join(folder, name)))

        with _LOCK: _KEPT[folder] = (_files(folder), routes, by_file)

def save_geometry_soon(routes: dict, folder: str = paths.GEOMETRY_DIR, delay: float = 0.6) -> None:
    """save_geometry, a moment later and off the caller's time; reads see the routes at once"""
    with _LOCK:
        if folder in _SOON: _SOON[folder][1].cancel()
        t = threading.Timer(delay, flush_geometry, (folder,)); t.daemon = True
        _SOON[folder] = (routes, t); t.start()

def flush_geometry(folder: str | None = None) -> None:
    """Writes the waiting routes (folder: only that one) now"""
    for f in ([folder] if folder else list(_SOON)):
        with _LOCK: wait = _SOON.get(f)
        if not wait: continue
        save_geometry(wait[0], f)
        with _LOCK:
            if _SOON.get(f) is wait: del _SOON[f]

atexit.register(flush_geometry)

def _take_over(folder: str) -> None:
    """The one big file every route used to be in is split up, checked, and set aside in devtools/cache (which is not published). A tracer started before this change may still write it: then it is the latest, and taken over again"""
    old = os.path.join(os.path.dirname(folder), os.path.basename(paths.GEOMETRY_OLD))
    if not os.path.exists(old): return
    with _TAKING:
        while os.path.exists(old): _split(old, folder)

def _split(old: str, folder: str) -> None:
    sig = os.stat(old).st_mtime_ns; routes = json.loads(read_text(old)).get('routes', {})
    print('[detailed] geometry.json is being split into one file per route (data/tracks/geometry)')
    save_geometry(routes, folder)
    for *key, path in iter_routes(routes):
        if path and decode_route(read_text(os.path.join(folder, route_file(key)))) != (tuple(key), path): raise RuntimeError(f'{key} did not come back as it was: geometry.json is kept')

    if os.stat(old).st_mtime_ns != sig: return          # written again meanwhile: that one next
    kept = os.path.join(paths.CACHE_DIR, 'geometry.before-split.json'); os.makedirs(paths.CACHE_DIR, exist_ok=True)
    _retry(lambda: os.replace(old, kept))

def as_polylines(v) -> list:
    """A stored geometry is one polyline [[lat,lon],...] or a list of polylines."""
    if not v: return []
    return [v] if isinstance(v[0][0], (int, float)) else v

def pack_polylines(polys: list):
    return polys[0] if len(polys) == 1 else polys

def traced_coords(geometry: dict, operator: str, line: str, category: str, pattern: str):
    """-> [[[lat, lon], ...], ...] (one or more polylines) or None if this pattern has no traced geometry."""
    try:
        v = geometry[operator][line][pattern][category]
    except (KeyError, TypeError):
        return None

    polys = [p for p in as_polylines(v) if len(p) >= 2]
    return polys or None

# Tree helpers

def copy_tree(doc: dict) -> dict:
    """The tree of dicts copied, what hangs from it shared"""
    return {k: copy_tree(v) if isinstance(v, dict) else v for k, v in doc.items()}

def get_entry(doc: dict, op, line, pat, cat, create=False):
    node = doc
    for k in (op, line, pat):
        if k not in node:
            if not create: return None
            node[k] = {}

        node = node[k]

    if cat not in node and create: node[cat] = {}
    return node.get(cat)

def iter_routes(doc: dict):
    for op, lines in doc.items():
        for line, pats in lines.items():
            for pat, cats in pats.items():
                for cat, entry in cats.items(): yield op, line, pat, cat, entry

def drop_entry(doc: dict, op, line, pat, cat):
    try:
        del doc[op][line][pat][cat]
    except KeyError:
        return

    if not doc[op][line][pat]: del doc[op][line][pat]
    if not doc[op][line]: del doc[op][line]
    if not doc[op]: del doc[op]