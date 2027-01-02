"""A routable network: the base graph plus, for the Future map, the geometric edit overlay"""
from __future__ import annotations
import hashlib
import copy, math, itertools, json, os, pickle, sys

from . import config
from core.fileio import atomic_write, read_text
from core.geo import Pt, haversine, project_on_path, pad_bbox, bbox_of, path_length, offset_polyline
from .store import GraphStore, Edge

ATTACH_ADDED_M = 3.0   # an edit end this close to another added track connects to it
END_SNAP_M = 8.0     # an attach this close to an edge end uses the end node
SAMPLE_M   = 10.0    # sampling step when matching a remove-line to base track

# Path helpers

def _cum(pts: list[Pt]) -> list[float]:
    c = [0.0]
    for i in range(len(pts) - 1): c.append(c[-1] + haversine(pts[i], pts[i + 1]))
    return c

_CUM: dict = {}           # an added track's points -> distances along it (the same from one rebuild to the next, but for the edit that changed)
def _cum_of(pts: tuple) -> list[float]:
    v = _CUM.get(pts)
    if v is None:
        if len(_CUM) > 50000: _CUM.clear()
        v = _CUM[pts] = _cum(pts)

    return v

_CELLS: dict = {}         # (an added track's points, cell size) -> {grid cell: its segments passing there}
def _cells_of(cs: tuple, cell: float) -> dict:
    v = _CELLS.get((cs, cell))
    if v is None:
        if len(_CELLS) > 50000: _CELLS.clear()
        v = {}
        for k in range(len(cs) - 1):          # sampled every 25 m along each segment
            a, b = cs[k], cs[k + 1]; n = max(1, math.ceil(math.hypot((b[0] - a[0]) * 111320.0, (b[1] - a[1]) * 111320.0 * math.cos(math.radians(a[0]))) / 25.0))
            for s in range(n + 1): v.setdefault((int((a[0] + (b[0] - a[0]) * s / n) / cell), int((a[1] + (b[1] - a[1]) * s / n) / cell)), []).append(k)

        v = _CELLS[(cs, cell)] = {c: tuple(sorted(set(ks))) for c, ks in v.items()}

    return v

_READY: dict = {}         # id of an added track's coords -> (those coords, as points, their cells): looked up without reading through every point
def _ready(coords: list, cell: float) -> tuple:
    v = _READY.get(id(coords))
    if v is None or v[0] is not coords:
        if len(_READY) > 50000: _READY.clear()
        cs = tuple(map(tuple, coords)); v = _READY[id(coords)] = (coords, cs, _cells_of(cs, cell))

    return v[1], v[2]

def _plen(g) -> float:
    k = tuple(map(tuple, g)); v = _LEN.get(k)
    if v is None:
        if len(_LEN) > 100000: _LEN.clear()
        v = _LEN[k] = path_length(g)

    return v

def _point_at(pts, cum, s) -> Pt:
    if s <= 0: return pts[0]
    if s >= cum[-1]: return pts[-1]
    for i in range(len(cum) - 1):
        if cum[i + 1] >= s:
            seg = cum[i + 1] - cum[i]
            t = 0 if seg == 0 else (s - cum[i]) / seg
            a, b = pts[i], pts[i + 1]
            return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)

    return pts[-1]

def _sub(pts, cum, s0, s1) -> list[Pt]:
    out = [_point_at(pts, cum, s0)]
    for i, c in enumerate(cum):
        if s0 < c < s1: out.append(pts[i])

    out.append(_point_at(pts, cum, s1))
    d = [out[0]]
    for p in out[1:]:
        if p != d[-1]: d.append(p)

    return d if len(d) > 1 else [d[0], d[0]]

def clip_path_box(pts, cum, box) -> list[tuple[float, float]]:
    """Stretches [s0, s1] (metres along the path) of a polyline that lie inside box = (south, west, north, east)."""
    S_, W_, N_, E_ = box
    out: list[list[float]] = []
    for i in range(len(pts) - 1):
        (la0, lo0), (la1, lo1) = pts[i], pts[i + 1]
        t0, t1 = 0.0, 1.0
        for p, q, lo, hi in ((-(la1 - la0), la0 - S_, 0, 0), ((la1 - la0), N_ - la0, 0, 0), (-(lo1 - lo0), lo0 - W_, 0, 0), ((lo1 - lo0), E_ - lo0, 0, 0)):
            if abs(p) < 1e-15:
                if q < 0: t0, t1 = 1.0, 0.0
                continue

            r = q / p
            if p < 0: t0 = max(t0, r)
            else: t1 = min(t1, r)

        if t0 >= t1: continue
        seg = cum[i + 1] - cum[i]
        a, b = cum[i] + seg * t0, cum[i] + seg * t1
        if out and a - out[-1][1] < 0.05: out[-1][1] = b
        else: out.append([a, b])

    return [(a, b) for a, b in out if b - a > 0.3]

def subtract_spans(spans, cuts):
    """spans minus cuts, both lists of (a, b)."""
    res = []
    for a, b in spans:
        parts = [(a, b)]
        for c0, c1 in cuts:
            nxt = []
            for x, y in parts:
                if c1 <= x or c0 >= y: nxt.append((x, y)); continue
                if c0 > x: nxt.append((x, c0))
                if c1 < y: nxt.append((c1, y))

            parts = nxt

        res += [(x, y) for x, y in parts if y - x > 0.5]

    return res

def cut_positions(geom, cum, others, touch_m: float = 1.5) -> list[float]:
    """Where other track crosses `geom` or ends on it (metres along it): the points that split a track into its little segments."""
    kx = 111320.0 * math.cos(math.radians(geom[0][0])); ky = 111320.0
    XY = lambda p: (p[1] * kx, p[0] * ky)
    G = [XY(p) for p in geom]
    CELL = 25.0
    grid: dict[tuple[int, int], list[int]] = {}
    for i in range(len(G) - 1):
        x0, x1 = sorted((G[i][0], G[i + 1][0])); y0, y1 = sorted((G[i][1], G[i + 1][1]))
        for cx in range(int((x0 - 2) // CELL), int((x1 + 2) // CELL) + 1):
            for cy in range(int((y0 - 2) // CELL), int((y1 + 2) // CELL) + 1): grid.setdefault((cx, cy), []).append(i)

    out: list[float] = []
    for og in others:
        O = [XY(p) for p in og]
        for j in range(len(O) - 1):
            (rx, ry), (tx, ty) = O[j], O[j + 1]
            cand = set()
            for cx in range(int((min(rx, tx) - 1) // CELL), int((max(rx, tx) + 1) // CELL) + 1):
                for cy in range(int((min(ry, ty) - 1) // CELL), int((max(ry, ty) + 1) // CELL) + 1): cand.update(grid.get((cx, cy), ()))

            for i in cand:
                (px, py), (qx, qy) = G[i], G[i + 1]
                dx, dy, ex, ey = qx - px, qy - py, tx - rx, ty - ry
                den = dx * ey - dy * ex
                if abs(den) < 1e-9: continue
                u = ((rx - px) * ey - (ry - py) * ex) / den
                v = ((rx - px) * dy - (ry - py) * dx) / den
                if 0 <= u <= 1 and 0 <= v <= 1: out.append(cum[i] + (cum[i + 1] - cum[i]) * u)

        for end in (og[0], og[-1]):                                  # another track that ends on this one (a switch, a junction)
            d, i, t, q = project_on_path(end, geom)
            if d <= touch_m: out.append(cum[i] + (cum[i + 1] - cum[i]) * t)

    return sorted(out)

def _oriented_geom(e, frm: int) -> list:
    return list(e.geom) if e.a == frm else list(e.geom)[::-1]

def _s_of(pts, cum, i, t) -> float:
    return cum[i] + (cum[i + 1] - cum[i]) * t

_LANES: dict = {}          # an edit (as text) -> its parallel tracks: only the edit that changed is worked out again on a rebuild
def expand_lanes(edits: list[dict]) -> list[dict]:
    """An add_track with `tracks` > 1 is stored once (as its centre line) and becomes that many parallel tracks, `spacing` m apart."""
    out = []
    for op in edits:
        k = int(op.get('tracks') or 1) if op.get('op') == 'add_track' else 1
        if k <= 1:
            out.append(op); continue

        key = _sorted_text(op); hit = _LANES.get(key)
        if hit is None:
            if len(_LANES) > 20000: _LANES.clear()
            hit = _LANES[key] = _lanes_of(op, k)

        out.extend(dict(l) for l in hit)

    return out

def _lanes_of(op: dict, k: int) -> list[dict]:
    """The k parallel tracks of one add_track"""
    out = []
    sp = float(op.get('spacing') or 4.5)
    a = {'left': 0, 'right': k - 1}.get(op.get('anchor'), (k - 1) / 2)       # which lane is the line that was drawn (0 = left-most)
    lo = op.get('lane_offsets') or {}
    ls, le = lo.get('start'), lo.get('end')
    pts = [tuple(c) for c in op['coords']]
    fr = None
    if ls and le and len(ls) == k and len(le) == k:        # a lane that eases from one spacing to another (so it links up with parallel track of a slightly different width)
        cum, kx = [0.0], 111320.0 * math.cos(math.radians(pts[0][0]))
        for p0, p1 in zip(pts, pts[1:]): cum.append(cum[-1] + math.hypot((p1[1] - p0[1]) * kx, (p1[0] - p0[0]) * 111320.0))
        fr = [c / (cum[-1] or 1.0) for c in cum]

    for i in range(k):
        d = [ls[i] + (le[i] - ls[i]) * f for f in fr] if fr else (a - i) * sp
        lane = dict(op); lane['coords'] = [list(p) for p in offset_polyline(pts, d)]
        for key, at in (('start_pts', 0), ('end_pts', -1)):                 # lane ends pinned onto existing track ends
            sp_ = lo.get(key)
            if sp_ and len(sp_) == k and sp_[i]: lane['coords'][at] = list(sp_[i])

        lane['lane'] = i
        out.append(lane)

    return out

_OP_TEXT: dict = {}          # id of an edit's coords -> [its fields, its text in the edits file, its text with sorted keys]: a save writes out only the edits that changed
def _op_text(op: dict) -> list:
    hit = _OP_TEXT.get(id(op.get('coords')))
    if hit and len(hit[0]) == len(op) and all(k == k2 and v is v2 for (k, v), (k2, v2) in zip(op.items(), hit[0])): return hit          # the very same values: an edit's are replaced, never changed in place
    if len(_OP_TEXT) > 50000: _OP_TEXT.clear()
    hit = _OP_TEXT[id(op.get('coords'))] = [tuple(op.items()), None, None]
    return hit

def _sorted_text(op: dict) -> str:
    t = _op_text(op)
    if t[2] is None: t[2] = json.dumps(op, sort_keys=True)
    return t[2]

def edits_hash(edits: list[dict]) -> str:
    return hashlib.sha1(('[' + ', '.join(map(_sorted_text, edits)) + ']').encode()).hexdigest()[:12]

_EDITS: dict = {}          # path -> (mtime, size, the edits): every save rebuilds the networks, which read the edits again

def load_edits(path: str = config.EDITS_FILE) -> list[dict]:
    try: st = os.stat(path)
    except OSError: return []
    k = _EDITS.get(path)
    if not k or k[:2] != (st.st_mtime_ns, st.st_size):
        k = _EDITS[path] = (st.st_mtime_ns, st.st_size, json.loads(read_text(path)).get('edits', []))

    return [dict(e) for e in k[2]]          # the caller's own edits to add to, drop or give new values; the values themselves (coords ...) are shared

def ready_texts() -> None:
    """Works out every edit's text ahead, so the first save need not"""
    for e in load_edits():
        t = _op_text(e)
        if t[1] is None: t[1] = '  ' + json.dumps(e, indent=1, ensure_ascii=False).replace('\n', '\n  ')

def save_edits(edits: list[dict], path: str = config.EDITS_FILE) -> None:
    kept, texts = [], []
    for e in edits:
        t = _op_text(e)
        if t[1] is None:
            text = '  ' + json.dumps(e, indent=1, ensure_ascii=False).replace('\n', '\n  ')
            e = json.loads(text); t = _op_text(e); t[1] = text          # kept as reading the file back would give it

        kept.append(dict(e)); texts.append(t[1])

    atomic_write(path, '{\n "edits": ' + ('[\n' + ',\n'.join(texts) + '\n ]' if texts else '[]') + '\n}\n')
    st = os.stat(path); _EDITS[path] = (st.st_mtime_ns, st.st_size, kept)

_SERIAL = itertools.count(1)
LOCK_TOL_M = 1.5
OWN_TRACK_M = 0.2          # track this near a locked stretch is the stretch itself, not one beside it
_EDGE_CUM: dict = {}      # (graph build, base edge id) -> distances along it
_LEN: dict = {}           # track geometry -> its length (most of it is the same from one rebuild to the next)
_COVER: dict = {}          # (graph build, tolerance, line) -> the base track an erase line covers: it only depends on the graph
_CELL = 0.0004          # grid cell (about 45 m) of the path index

def _seg_dist(p, a, b):
    """(metres from p to segment a-b, position t along it 0..1)"""
    kx = math.cos(math.radians(a[0])); ax, ay, bx, by, px, py = a[1] * kx, a[0], b[1] * kx, b[0], p[1] * kx, p[0]
    dx, dy = bx - ax, by - ay; L2 = dx * dx + dy * dy
    t = 0.0 if L2 == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / L2))
    return math.hypot(px - (ax + dx * t), py - (ay + dy * t)) * 111320.0, t

class _PathIndex:
    """A long path with a grid over its segments for fast distance queries"""
    def __init__(self, pts):
        self.pts, self.cum, self.grid = pts, _cum(pts), {}
        self.seg = []                                    # per segment, for project: (kx, ax, ay, dx, dy, length squared), as in _seg_dist
        pad = 3.0 / 111320.0
        for i in range(len(pts) - 1):
            a, b = pts[i], pts[i + 1]
            kx = math.cos(math.radians(a[0])); dx, dy = b[1] * kx - a[1] * kx, b[0] - a[0]
            self.seg.append((kx, a[1] * kx, a[0], dx, dy, dx * dx + dy * dy))
            for ci in range(int((min(a[0], b[0]) - pad) / _CELL), int((max(a[0], b[0]) + pad) / _CELL) + 1):
                for cj in range(int((min(a[1], b[1]) - pad * 1.5) / _CELL), int((max(a[1], b[1]) + pad * 1.5) / _CELL) + 1):
                    self.grid.setdefault((ci, cj), []).append(i)

    def project(self, p):
        """(distance m, segment, t) of the nearest point of the path, or None when nothing is within a few metres."""
        near = self.grid.get((int(p[0] / _CELL), int(p[1] / _CELL)))
        if near is None: return None
        py, lng, seg, hypot, bd = p[0], p[1], self.seg, math.hypot, math.inf
        bi = bt = None
        for i in near:
            kx, ax, ay, dx, dy, L2 = seg[i]
            px = lng * kx
            t = 0.0 if L2 == 0 else ((px - ax) * dx + (py - ay) * dy) / L2
            if t < 0.0: t = 0.0
            elif t > 1.0: t = 1.0
            d = hypot(px - (ax + dx * t), py - (ay + dy * t))
            if d < bd: bd, bi, bt = d, i, t

        return (bd * 111320.0, bi, bt)

    def s(self, i, t) -> float:
        return _s_of(self.pts, self.cum, i, t)

_LKC: dict = {}
_VLK: dict = {}

def _along_all(edges, idx: '_PathIndex', box) -> list:
    """[(edge, +1/-1, (how far off the path its further end is, from, to: where along the path))] for the edges that run along the indexed path"""
    out = []
    for e in edges:
        g = e.geom
        if e.a == e.b or len(g) < 2: continue          # one lying elsewhere is turned away at its first end
        al = _along(g, idx)
        if al is None: continue
        (d0, *a), (d1, *b) = idx.project(g[0]), idx.project(g[-1]); out.append((e, al, (max(d0, d1), *sorted((idx.s(*a), idx.s(*b))))))

    return out

def _own_track(found: list) -> list:
    """Of the edges found along a stretch, those that are its own track -> [(edge, +1/-1)]. By a switch the track that leaves it lies within a metre or so for a while:
    where another edge lies closer along the same part, that one is the stretch's and this one only runs beside it."""
    def beside(off, lo, hi) -> bool:
        return off > OWN_TRACK_M and any(o < off - 0.1 and min(hi, h) - max(lo, l) > (hi - lo) / 2 for _e, _al, (o, l, h) in found)
    return [(e, al) for e, al, at in found if not beside(*at)]

def _along(g, idx: '_PathIndex') -> int | None:
    """+1 / -1 when edge geometry g runs along the indexed path (with / against it), else None"""
    for p in (g[0], g[-1]):                          # most candidates leave the path at an end: turned away before the whole edge is sampled
        r = idx.project(p)
        if r is None or r[0] > LOCK_TOL_M: return None

    c = _cum(g)
    L = c[-1]
    step = 5.0 if L > 5.0 else max(L / 2, 0.5)
    last = int(L // step) + 1
    pr = []
    for k in range(last + 1):                        # each sample worked out only when the ones before it were on the path
        r = idx.project(g[0] if k == 0 else g[-1] if k == last else _point_at(g, c, k * step))
        if r is None or r[0] > LOCK_TOL_M: return None
        pr.append(idx.s(r[1], r[2]))

    span = pr[-1] - pr[0]
    if abs(span) < 0.5 or abs(abs(span) - L) > max(2.0, 0.15 * L): return None
    sgn = 1 if span > 0 else -1
    for a, b in zip(pr, pr[1:]):                     # must keep moving the same way
        if (b - a) * sgn < -1.5: return None

    return sgn

# What was worked out from the graph and the edits, kept between runs, so the tracer starts with it. It follows from the inputs its keys name, the graph and this code alone: another graph or changed code starts afresh

KEPT_FILE = os.path.join(config.CACHE_DIR, 'networks.pickle')
_kept_n = 0

def _kept_sig(store: GraphStore) -> str:
    from core import geo
    from . import store as st
    h = hashlib.sha1(f'{store.build_id} {store.meta("source")} {sys.version}'.encode())
    for f in (__file__, geo.__file__, st.__file__, config.__file__): h.update(read_text(f).encode())
    return h.hexdigest()

def _kept(store: GraphStore) -> dict:
    if store.path != config.GRAPH_DB: return {}          # a graph opened from elsewhere: nothing is kept of it
    return {'lkc': _LKC, 'vlk': _VLK, 'cover': _COVER, 'cells': _CELLS, 'cum': _CUM, 'len': _LEN, 'lanes': _LANES, 'ecum': _EDGE_CUM, 'near': store._near}

def load_kept(store: GraphStore) -> None:
    global _kept_n
    if not _kept(store): return
    try:
        with open(KEPT_FILE, 'rb') as f:
            if pickle.load(f) != _kept_sig(store): return
            for v, d in zip(pickle.load(f), _kept(store).values()): d.update(v)
    except Exception: pass          # none yet, or not readable: worked out again
    _kept_n = sum(map(len, _kept(store).values()))

def save_kept(store: GraphStore) -> None:
    """Written only once enough is new to be worth it"""
    global _kept_n
    n = sum(map(len, _kept(store).values()))
    if n - _kept_n < 300: return
    out = []
    for k, d in _kept(store).items():
        d = dict(d); out.append({key: [None, *v[1:]] for key, v in d.items()} if k == 'lkc' else d)

    tmp = f'{KEPT_FILE}.{os.getpid()}.tmp'
    try:
        with open(tmp, 'wb') as f: pickle.dump(_kept_sig(store), f, 5); pickle.dump(out, f, 5)
        os.replace(tmp, KEPT_FILE); _kept_n = n
    except OSError:          # no room, or another run is reading it: it is only a head start
        try: os.remove(tmp)
        except OSError: pass

# Network

class Network:
    def __init__(self, store: GraphStore, edits: list[dict] | None = None, name: str = 'present', locks: list[dict] | None = None):
        self.store = store
        self.name = name
        self.edits = edits or []
        self.lanes = expand_lanes(self.edits)       # what is actually routed (parallel tracks expanded)
        self.version = f"{store.build_id}:{edits_hash(self.edits)}"
        self.op_spans: dict[str, dict[int, list[tuple[float, float]]]] = {}     # erase edit id -> {base edge id: stretches it hides}
        self.vorigin: dict[int, tuple[int, float, float]] = {}                 # kept piece id -> (base edge id, from s, to s)
        self.replaced: set[int] = set()          # base edge ids superseded by pieces
        self.vedges: dict[int, Edge] = {}        # virtual edges (kept pieces + added tracks)
        self.vadded: set[int] = set()            # subset of vedges that are user-added
        self.vremoved: list[tuple[list[Pt], int]] = []   # removed pieces (display only)
        self.vadj: dict[int, list[tuple[int, int, float]]] = {}
        self.vpos: dict[int, Pt] = {}
        self.report: list[dict] = []
        self._eid = itertools.count(-1, -1)
        self._nid = itertools.count(-1, -1)
        self._node_cache = store.node_pos
        if name == 'present':                    # planned / under-construction track exists on the Future map only
            self.replaced |= set(store.future_ids())

        self._dg: dict[int, list] = {}
        self._dir: dict[int, tuple] = {}                 # locked track: edge id -> (+1: only a->b | -1: only b->a, a, b, {scope: (lock id, dir)})
        self._only: dict[int, tuple] = {}                # track kept to some operators: edge id -> (their names, lock id, its geometry)
        self._osrc: dict[int, dict] = {}                 # edge id -> {scope: (lock id, names)}, even where a Future record opens it to everyone again
        self._shut: frozenset = frozenset()              # edges this view of the network leaves out (see for_operator)
        self.serial = next(_SERIAL)                      # changes whenever its locks do
        self.locks: list[dict] = []
        self._src: dict[int, dict] = {}                  # edge id -> {scope: (lock id, dir)}: which lock records cover it, even when the result is 'open'
        if self.edits: self._apply_edits()
        if locks: self.set_locks(locks)

    # -- graph interface -----------------------------------------------------
    def pos(self, n: int) -> Pt:
        return self.vpos[n] if n < 0 else self._node_cache(n)

    def adjacent(self, n: int, raw: bool = False):
        """(edge id, other node, cost) for each track leaving n that a train may take (`raw`: every track, whatever its direction lock)."""
        base = self.store.adjacent(n) if n > 0 else ()
        if self.replaced and base: base = tuple(x for x in base if x[0] not in self.replaced)
        extra = self.vadj.get(n)
        out = base + tuple(extra) if extra else base
        if self._dir and not raw: out = tuple(x for x in out if self.allowed_from(x[0], n))
        if self._shut: out = tuple(x for x in out if x[0] not in self._shut)
        return out

    def adjacent_kept(self):
        """`adjacent` for a search: each node's answer is kept with the network, so the next search over the same track (another platform, the way back) is quicker"""
        memo = self.__dict__.setdefault('_adj_memo', {}); ask = self.adjacent          # taken before the locks are read, as in for_operator
        def of(n):
            v = memo.get(n)
            if v is None: v = memo[n] = ask(n)
            return v

        return of

    def for_operator(self, op: str | None) -> 'Network':
        """The network as this operator's trains see it: track kept to other operators is not there at all, so nothing is routed over it and no stop snaps onto it"""
        views = self.__dict__.setdefault('_views', {})               # taken before the locks are read: a view of locks just replaced is never kept
        only = self._only
        if not only or not op: return self
        v = views.get(op)
        if v is None:
            shut = frozenset(eid for eid, (names, _id, _g) in only.items() if op not in names)
            v = next((x for x in list(views.values()) if x._shut == shut), None)          # operators kept off the same track share one view
            if v is None:
                v = self
                if shut:
                    v = copy.copy(self); v._shut = shut; v._skip = self.replaced | shut; v.serial = next(_SERIAL)
                    for k in ('_legs', '_leg_memo', '_views', '_adj_memo', '_leg_busy'): v.__dict__.pop(k, None)

            views[op] = v

        return v

    # -- locked directions ---------------------------------------------------
    def allowed_from(self, eid: int, n: int) -> bool:
        v = self._dir.get(eid)
        if v is None or v[1] == v[2]: return True
        return v[0] == 1 if n == v[1] else v[0] == -1

    def allows(self, e: Edge, toward_a: bool) -> bool:
        """May a train run along edge e toward its a end (toward_a) / its b end?"""
        v = self._dir.get(e.id)
        return True if v is None else (v[0] == -1 if toward_a else v[0] == 1)

    def _lkmatch(self, pts):
        """[(edge, +1/-1)] for the edges lying along a stretch. OSM track matches are kept per stretch for the life of the graph, so an edit only re-matches the custom track near it."""
        key = (self.store.build_id, hash(tuple(pts)))
        hit = _LKC.get(key)
        if hit is None:
            idx = _PathIndex(pts); box = pad_bbox(bbox_of(pts), 3.0)
            boxes, seen, base, k = [], set(), [], 0
            while k < len(pts) - 1:                                  # a stretch can be long: look for edges along it a few kilometres at a time
                j2, run = k, 0.0
                while j2 < len(pts) - 1 and run < 1500.0:
                    run += haversine(pts[j2], pts[j2 + 1]); j2 += 1

                boxes.append(pad_bbox(bbox_of(pts[k:j2 + 1]), 3.0))
                for e in self.store.edges_in_bbox(boxes[-1], 5000):
                    if e.id not in seen: seen.add(e.id); base.append(e)

                k = j2

            hit = _LKC[key] = [idx, box, boxes, _along_all(base, idx, box)]
            if len(_LKC) > 4000: _LKC.clear(); _LKC[key] = hit

        idx, box, boxes, base = hit
        out = [x for x in base if x[0].id not in self.replaced]
        if self.vedges:                                          # custom track and the kept pieces of cut track: matched again for each network
            seen = set()
            for cb in boxes:
                for e in self._vnear(cb):
                    if e.id in seen or not (e.id in self.vorigin or e.id in self.vadded): continue
                    seen.add(e.id); vk = (key, hash(tuple(e.geom)))                 # the same custom track is the same match, whatever id this network gave it
                    if vk not in _VLK:
                        if len(_VLK) > 200000: _VLK.clear()
                        if idx is None: idx = hit[0] = _PathIndex(pts)          # (not kept between runs)
                        m = _along_all([e], idx, box); _VLK[vk] = m[0][1:] if m else None

                    if _VLK[vk] is not None: out.append((e, *_VLK[vk]))

        return _own_track(out)

    def set_locks(self, locks: list[dict]) -> None:
        """Applies direction locks [{id, scope, pts, dir}]; Present locks first, Future ones override on the Future map"""
        self.locks = locks; D, SRC, DG, ONLY, OSRC = {}, {}, {}, {}, {}          # _dg: geometry of locked edges, so showing them needs no database reads
        order = sorted(locks, key=lambda k: 0 if k.get('scope') == 'present' else 1)
        for lk in order:
            if self.name == 'present' and lk.get('scope') != 'present': continue
            pts = [tuple(p) for p in lk.get('pts') or []]
            if len(pts) < 2: continue
            hit = self._lkmatch(pts)                         # which edges lie along it (kept: only a changed lock is searched again)
            if 'only' in lk:                                 # kept to some operators (whatever its direction): a record of its own
                names = tuple(lk['only'] or ())
                for e, _al in hit:
                    OSRC[e.id] = {**OSRC.get(e.id, {}), lk.get('scope'): (lk.get('id'), names)}
                    if names: ONLY[e.id] = (names, lk.get('id'), e.geom)
                    else: ONLY.pop(e.id, None)               # a Future record with no names: open to everyone again

                continue

            for e, al in hit:
                src = dict(SRC.get(e.id, {}))
                src[lk.get('scope')] = (lk.get('id'), lk.get('dir', 0))
                d = 2 if lk.get('dir') == 2 else lk.get('dir', 0) * al            # 2: no-go, closed to trains in both directions
                if d:
                    D[e.id] = (d, e.a, e.b, src); DG[e.id] = e.geom
                else:
                    D.pop(e.id, None); DG.pop(e.id, None)                  # a Future lock with dir 0: open to both directions again

                SRC[e.id] = src

        self._only, self._osrc = ONLY, OSRC; self.serial = next(_SERIAL)
        self._dir, self._src, self._dg = D, SRC, DG                 # swapped in whole: a request reading the locks never sees half of them
        self.__dict__.pop('_legs', None)                             # legs routed before the change may run where trains now may not
        self.__dict__.pop('_leg_memo', None)
        self.__dict__.pop('_adj_memo', None)
        self.__dict__.pop('_views', None)

    def edge(self, eid: int) -> Edge:
        return self.vedges[eid] if eid < 0 else self.store.edge(eid)

    # -- snapping ------------------------------------------------------------
    _VCELL = 0.01                                        # degrees (about 1 km): the grid over the virtual edges

    def _vnear(self, box):
        """Virtual edges whose bounding box touches `box` (s, w, n, e), found through a grid built once, not by scanning every one."""
        sig = (len(self.vedges), next(reversed(self.vedges), None))
        grid = self.__dict__.get('_vgrid')
        if grid is None or grid[0] != sig:
            cells: dict = {}; c = self._VCELL
            for e in self.vedges.values():
                g = e.geom
                a, b, d, f = min(x[0] for x in g), min(x[1] for x in g), max(x[0] for x in g), max(x[1] for x in g)
                bb = (a, b, d, f)
                for i in range(int(a // c), int(d // c) + 1):
                    for j in range(int(b // c), int(f // c) + 1): cells.setdefault((i, j), []).append((e, bb))

            grid = self._vgrid = (sig, cells)

        c = self._VCELL; s, w, n, ee = box; out = {}
        for i in range(int(s // c), int(n // c) + 1):
            for j in range(int(w // c), int(ee // c) + 1):
                for e, bb in grid[1].get((i, j), ()):
                    if e.id not in out and not (bb[2] < s or bb[0] > n or bb[3] < w or bb[1] > ee): out[e.id] = e

        return list(out.values())

    def nearest(self, p: Pt, max_m: float = config.MAX_SNAP_M, k: int = 5):
        """-> [(dist, Edge, seg_idx, t, point)] over base (minus replaced) + virtual edges."""
        out = []
        skip = self._skip if self._shut else self.replaced
        for d, e, i, t, q in self.store.nearest(p, max_m, k, skip or None):
            if e.id not in skip: out.append((d, e, i, t, q))

        if self.vedges:
            box = pad_bbox((p[0], p[1], p[0], p[1]), max_m)
            for e in self._vnear(box):
                if e.id in self._shut: continue
                g = e.geom
                d, i, t, q = project_on_path(p, g)
                if d <= max_m: out.append((d, e, i, t, q))

        out.sort(key=lambda x: x[0])
        return out[:k]

    # -- picking track to erase ---------------------------------------------
    def select(self, box=None, at=None, radius_m: float = 15.0):
        """Base track under a drag box or nearest a point -> [(edge id, from s, to s, geometry)]"""
        out = []

        def take(eid, off, g, cum, spans):
            for a, b in spans: out.append((eid, off + a, off + b, _sub(g, cum, a, b)))

        if box is not None:
            for e in self.store.edges_in_bbox(box, 30000):
                if e.id in self.replaced: continue
                cum = _cum(e.geom); take(e.id, 0.0, e.geom, cum, clip_path_box(e.geom, cum, box))

            for e in self.vedges.values():
                o = self.vorigin.get(e.id)
                if o is None or e.id in self.vadded: continue
                cum = _cum(e.geom); take(o[0], o[1], e.geom, cum, clip_path_box(e.geom, cum, box))
        elif at is not None:
            p = self.little(at, radius_m)
            if p: out.append(p)

        return out

    def _others(self, geom, skip_eid):
        box = pad_bbox(bbox_of(geom), 3.0)
        res = [e.geom for e in self.store.edges_in_bbox(box, 3000) if e.id != skip_eid]
        res += [e.geom for e in self.vedges.values() if e.id in self.vadded]
        return res

    @staticmethod
    def _around(cuts, s, total):
        a = max([c for c in cuts if c <= s - 0.3], default=0.0)
        b = min([c for c in cuts if c >= s + 0.3], default=total)
        return a, b

    def little(self, at, radius_m: float = 15.0):
        """The little segment of track under a point, between the nearest junctions -> (edge id, from s, to s, geometry) or None"""
        for d, e, i, t, q in self.nearest(at, radius_m, 8):
            if e.id in self.vadded: continue
            o = self.vorigin.get(e.id) if e.id < 0 else (e.id, 0.0, e.len)
            if o is None: continue
            cum = _cum(e.geom)
            s = _s_of(e.geom, cum, i, t)
            a, b = self._around(cut_positions(e.geom, cum, self._others(e.geom, o[0])), s, cum[-1])
            return (o[0], o[1] + a, o[1] + b, _sub(e.geom, cum, a, b))

        return None

    def erased_little(self, at, radius_m: float = 15.0):
        """Same for erased track: -> (erase edit id, base edge id, from s, to s, geometry) of the little erased segment nearest to the point."""
        best = None
        for op in self.lanes:
            if op.get('op') != 'remove_track': continue
            for eid, sp in (self.op_spans.get(op.get('id')) or {}).items():
                e = self.store.edge(eid); cum = _cum(e.geom)
                for a, b in sp:
                    sub = _sub(e.geom, cum, a, b)
                    d, i, t, q = project_on_path(at, sub)
                    if d <= radius_m and (best is None or d < best[0]): best = (d, op.get('id'), e, cum, a, b, a + _s_of(sub, _cum(sub), i, t))

        if best is None: return None
        d, oid, e, cum, a, b, s = best
        lo, hi = self._around(cut_positions(e.geom, cum, self._others(e.geom, e.id)), s, cum[-1])
        lo, hi = max(lo, a), min(hi, b)
        return (oid, e.id, lo, hi, _sub(e.geom, cum, lo, hi))

    # -- viewport listing for the UI ----------------------------------------
    def view(self, bbox, limit=15000, include_removed=True):
        """-> list of {id, kind, pts} where kind in base|added|removed."""
        res = []
        for e in self.store.edges_in_bbox(bbox, limit):
            if e.id not in self.replaced: res.append({'id': e.id, 'kind': 'base', 'cls': e.kind, 'pts': e.geom})

        s, w, n, ee = bbox
        for e in (self._vnear(bbox) if self.vedges else ()):
            res.append({'id': e.id, 'kind': 'added' if e.id in self.vadded else 'base', 'cls': e.kind, 'pts': e.geom})

        if include_removed:
            for g, _ in self.vremoved:
                if max(x[0] for x in g) < s or min(x[0] for x in g) > n or max(x[1] for x in g) < w or min(x[1] for x in g) > ee: continue
                res.append({'id': 0, 'kind': 'removed', 'cls': '', 'pts': g})

        return res

    # -- overlay construction -----------------------------------------------
    def _new_vnode(self, p: Pt) -> int:
        n = next(self._nid)
        self.vpos[n] = p
        return n

    def _link(self, e: Edge) -> None:
        self.vedges[e.id] = e
        self.vadj.setdefault(e.a, []).append((e.id, e.b, e.cost))
        if e.b != e.a: self.vadj.setdefault(e.b, []).append((e.id, e.a, e.cost))

    def _apply_edits(self) -> None:
        tol_rm = config.REMOVE_TOLERANCE_M
        spans: dict[int, list[tuple[float, float]]] = {}       # base edge id -> removed [s0,s1]
        edge_cache: dict[int, tuple[Edge, list[float]]] = {}

        def get(eid_or_edge):
            e = eid_or_edge if isinstance(eid_or_edge, Edge) else self.store.edge(eid_or_edge)
            if e.id not in edge_cache:
                ck = (self.store.build_id, e.id); cum = _EDGE_CUM.get(ck)
                if cum is None: cum = _EDGE_CUM[ck] = _cum(e.geom)          # the graph's own edges never change within a build
                edge_cache[e.id] = (e, cum)
            return edge_cache[e.id]

        rep: dict[int, dict] = {}
        # 1) Removals -> erased spans per base edge
        def cover(line, tol):
            ck = (self.store.build_id, tol, tuple(map(tuple, line)))
            if ck in _COVER: return _COVER[ck]
            found = _COVER[ck] = _cover(line, tol)
            if len(_COVER) > 20000: _COVER.clear()
            return found

        def _cover(line, tol):
            found: dict[int, list[tuple[float, float]]] = {}
            box = pad_bbox(bbox_of(line), tol + 5)
            for e in self.store.edges_in_bbox(box, 5000):
                _, cum = get(e)
                cov: list[tuple[float, float]] = []
                run0 = None
                for si in range(len(e.geom) - 1):
                    a, b = e.geom[si], e.geom[si + 1]
                    sb = bbox_of([a, b])
                    if sb[2] < box[0] or sb[0] > box[2] or sb[3] < box[1] or sb[1] > box[3]:
                        if run0 is not None:
                            cov.append((run0, cum[si])); run0 = None

                        continue

                    seglen = cum[si + 1] - cum[si]
                    n = max(1, int(seglen / SAMPLE_M))
                    for k in range(n + 1):
                        tt = k / n
                        q = (a[0] + (b[0] - a[0]) * tt, a[1] + (b[1] - a[1]) * tt)
                        s = cum[si] + seglen * tt
                        near = project_on_path(q, line)[0] <= tol
                        if near and run0 is None:
                            run0 = max(0.0, s - SAMPLE_M / 2)
                        elif not near and run0 is not None:
                            cov.append((run0, min(cum[-1], s))); run0 = None

                if run0 is not None: cov.append((run0, cum[-1]))
                cov = [c for c in cov if c[1] - c[0] > 1.0]
                if cov: found.setdefault(e.id, []).extend(cov)

            return found

        for op in self.lanes:
            if op.get('op') != 'remove_track': continue
            mine: dict[int, list[tuple[float, float]]] = {}
            if op.get('edges') and op.get('build') in (None, self.store.build_id):
                for eid, a, b in op['edges']:
                    try:
                        e, cum = get(int(eid))
                    except Exception:
                        continue

                    a, b = max(0.0, float(a)), min(cum[-1], float(b))
                    if b - a > 0.3: mine.setdefault(e.id, []).append((a, b))

            if not mine:                                    # an erase line, or a segment erase whose edge ids went stale after a re-ingest
                lines = [[tuple(c) for c in pc] for pc in (op.get('pieces') or [])] or [[tuple(c) for c in op['coords']]]
                tol = tol_rm if not op.get('edges') else 3.0
                for line in lines:
                    if len(line) >= 2:
                        for eid, cov in cover(line, tol).items(): mine.setdefault(eid, []).extend(cov)

            total = sum(b - a for v in mine.values() for a, b in v)
            for eid, v in mine.items(): spans.setdefault(eid, []).extend(v)
            self.op_spans[op.get('id')] = mine
            rep[id(op)] = {'id': op.get('id'), 'op': 'remove_track', 'name': op.get('name', ''),
                           'removed_m': round(total), 'ok': total > 0}
            self.report.append(rep[id(op)])

        for eid, sp in spans.items():            # merge overlapping spans
            sp.sort(); merged = [list(sp[0])]
            for a, b in sp[1:]:
                if a <= merged[-1][1] + 1.0: merged[-1][1] = max(merged[-1][1], b)
                else: merged.append([a, b])

            spans[eid] = [tuple(m) for m in merged]

        def in_removed(eid, s):
            return any(a - 0.5 <= s <= b + 0.5 for a, b in spans.get(eid, ()))

        def at_boundary(eid, s):
            return any(abs(s - a) <= 0.5 or abs(s - b) <= 0.5 for a, b in spans.get(eid, ()))

        # 2) additions: decide attach nodes, collecting cuts on base edges
        cuts: dict[int, list[tuple[float, int]]] = {}
        added_nodes: dict[tuple[float, float], int] = {}
        plans = []

        CELL = 0.0005
        adds, grid = [], {}                                          # grid: cell -> [(added track, its segments passing there)]
        for op in self.lanes:
            if op.get('op') != 'add_track' or len(op['coords']) < 2: continue
            cs, cells = _ready(op['coords'], CELL)
            for c, ks in cells.items():
                if c in grid: grid[c].append((len(adds), ks))
                else: grid[c] = [(len(adds), ks)]

            adds.append((op, list(cs)))

        extra: dict[int, list[tuple[Pt, int]]] = {}        # other added tracks passing through a node -> they get split there

        def on_added(p: Pt, me: int, tol: float = ATTACH_ADDED_M):
            ci, cj = int(p[0] / CELL), int(p[1] / CELL)
            cand: dict = {}
            for di in (-1, 0, 1):
                for dj in (-1, 0, 1):
                    for ai, ks in grid.get((ci + di, cj + dj), ()):
                        if ai != me: cand[ai] = cand[ai].union(ks) if ai in cand else frozenset(ks)

            best, cp = None, math.cos(math.radians(p[0])) * 0.999
            for ai in sorted(cand):
                cs, d, q = adds[ai][1], float('inf'), None
                for k in sorted(cand[ai]):                          # only its segments near p: farther ones are beyond any tolerance used here
                    a, b = cs[k], cs[k + 1]
                    gy = max(min(a[0], b[0]) - p[0], p[0] - max(a[0], b[0]), 0.0) * 111000.0
                    gx = max(min(a[1], b[1]) - p[1], p[1] - max(a[1], b[1]), 0.0) * 111000.0 * cp
                    if gx * gx + gy * gy > (tol + 0.01) ** 2: continue          # its box is already beyond tol (a lower bound): it cannot be the match
                    dk, _i, _t, qk = project_on_path(p, cs[k:k + 2])
                    if dk < d: d, q = dk, qk

                if d <= tol and (best is None or d < best[0]): best = (d, ai, q)

            return best

        def find(p: Pt, me: int, tb: float, ta: float, out):
            """Existing track to connect p to, or None; out limits long bridges to track in line with the end"""
            edge_ok = bool(adds[me][0].get('reshape'))                # a reshaped stretch joins exactly where its erase ends: no stub is left
            kx, ky = 111320.0 * math.cos(math.radians(p[0])), 111320.0

            def ok(q) -> bool:
                if out is None: return True
                vx, vy = (q[1] - p[1]) * kx, (q[0] - p[0]) * ky
                d = math.hypot(vx, vy)
                return d < config.EDIT_ATTACH_M or abs(vx * out[0] + vy * out[1]) / d >= 0.5

            hit = on_added(p, me, ta)
            if hit and not ok(hit[2]): hit = None
            for d, e, i, t, q in self.store.nearest(p, tb, 6, self.replaced or None):
                _, cum = get(e)
                s = _s_of(e.geom, cum, i, t)
                at_cut = edge_ok and at_boundary(e.id, s)
                if (in_removed(e.id, s) and not at_cut) or not ok(q): continue
                if hit and hit[0] + 0.3 < d:          # an added track is the closer thing to attach to
                    break

                if not at_cut and min(s, cum[-1] - s) <= END_SNAP_M:           # near an end of the edge: use that end's node (the nearer one, for a short edge)
                    n = e.a if s <= cum[-1] - s else e.b; q = self.pos(n)
                else:
                    lst = cuts.setdefault(e.id, [])
                    n = next((nn for ss, nn in lst if abs(ss - s) < 1.0), None)
                    if n is None:
                        n = self._new_vnode(q); lst.append((s, n))
                    else:
                        q = self.vpos[n]

                return n, q, 'base', d

            if hit:
                pq = p if hit[0] <= config.EDIT_ATTACH_M else hit[2]       # a bridged end is moved onto the other track
                n = self._new_vnode(pq)
                extra.setdefault(hit[1], []).append((pq, n))
                return n, pq, 'track', hit[0]

            return None

        def attach(p: Pt, me: int, out=None):
            key = (round(p[0], 6), round(p[1], 6))
            if key in added_nodes: return added_nodes[key], p, 'added', 0.0
            r = find(p, me, config.EDIT_ATTACH_M, ATTACH_ADDED_M, None)
            if r is None and out is not None:
                r = find(p, me, config.BRIDGE_M, config.BRIDGE_M, out)         # bridge a small gap or overshoot

            if r is None:
                n = self._new_vnode(p); added_nodes[key] = n
                return n, p, 'none', 0.0

            added_nodes[key] = r[0]
            return r

        def outward(coords, j):
            """Unit direction pointing away from the track at its first / last point."""
            if j not in (0, len(coords) - 1): return None
            kx, ky = 111320.0 * math.cos(math.radians(coords[j][0])), 111320.0
            rng = range(1, len(coords)) if j == 0 else range(len(coords) - 2, -1, -1)
            for k in rng:
                vx, vy = (coords[j][1] - coords[k][1]) * kx, (coords[j][0] - coords[k][0]) * ky
                d = math.hypot(vx, vy)
                if d >= 4.0: return (vx / d, vy / d)

            return None

        for ai, (op, coords) in enumerate(adds):
            joins = sorted(set(op.get('joins') or [0, len(coords) - 1]) | {0, len(coords) - 1})
            explicit = 'snap_s' in op or 'snap_e' in op         # newer edits only connect where the cursor snapped onto track (or at a junction node)
            last = len(coords) - 1
            nodes = []
            info = []
            for j in joins:
                if explicit and ((j == 0 and not op.get('snap_s')) or (j == last and not op.get('snap_e'))):
                    # not snapped: still joined when it lies exactly on track (within 0.5 m), as a snapped end would; otherwise left free
                    key = (round(coords[j][0], 6), round(coords[j][1], 6))
                    r0 = (added_nodes[key], coords[j], 'added', 0.0) if key in added_nodes else find(coords[j], ai, 0.5, 0.5, None)
                    if r0:
                        added_nodes[key] = r0[0]; nodes.append((j, r0[0], r0[1])); info.append({'index': j, 'to': r0[2], 'dist_m': round(r0[3], 1)}); continue

                    nodes.append((j, self._new_vnode(coords[j]), coords[j])); info.append({'index': j, 'to': 'free', 'dist_m': 0.0}); continue

                n, q, how, d = attach(coords[j], ai, outward(coords, j))
                nodes.append((j, n, q)); info.append({'index': j, 'to': how, 'dist_m': round(d, 1)})

            r = {'id': op.get('id'), 'op': 'add_track', 'name': op.get('name', ''), 'joins': info,
                 'ok': (not (op.get('snap_s') and info[0]['to'] == 'none') and not (op.get('snap_e') and info[-1]['to'] == 'none')) if explicit
                       else (info[0]['to'] != 'none' and info[-1]['to'] != 'none')}
            self.report.append(r)
            plans.append((ai, op, coords, nodes))

        # 3) rebuild affected base edges as pieces
        for eid in set(spans) | set(cuts):
            e, cum = get(eid)
            L = cum[-1]
            marks: dict[float, int] = {}
            for s, n in cuts.get(eid, []): marks[round(s, 3)] = n
            for a, b in spans.get(eid, []):
                for s in (a, b):
                    if 0.5 < s < L - 0.5 and not any(abs(s - m) < 0.5 for m in marks): marks[round(s, 3)] = self._new_vnode(_point_at(e.geom, cum, s))

            pts_s = [0.0] + sorted(marks) + [L]
            node_at = {0.0: e.a, L: e.b, **marks}
            self.replaced.add(eid)
            ratio = e.cost / e.len if e.len else 1.0
            for s0, s1 in zip(pts_s, pts_s[1:]):
                if s1 - s0 < 0.5: continue
                geom = _sub(e.geom, cum, s0, s1)
                mid = (s0 + s1) / 2
                if any(a - 0.5 <= mid <= b + 0.5 for a, b in spans.get(eid, ())):
                    self.vremoved.append((geom, eid)); continue

                ln = _plen(geom)
                ed = Edge(next(self._eid), node_at[s0], node_at[s1], ln, ln * ratio, e.kind, e.way, geom)
                self.vorigin[ed.id] = (eid, s0, s1)
                self._link(ed)

        # 4) Added tracks, split where other added tracks connect; nearly touching ends merge
        parent: dict[int, int] = {}

        def root(x: int) -> int:
            while x in parent: x = parent[x]
            return x

        def union(a: int, b: int) -> None:
            ra, rb = root(a), root(b)
            if ra == rb: return
            if ra < 0 < rb: parent[ra] = rb          # keep base nodes as the representative
            else: parent[rb] = ra

        for ai, op, coords, nodes in plans:
            cum = _cum_of(tuple(coords))
            pts = [(cum[j], nn, q) for j, nn, q in nodes]
            for p, nn in extra.get(ai, []):
                if any(nn == x[1] for x in pts): continue
                d, i, t, q = project_on_path(p, coords)
                s = _s_of(coords, cum, i, t)
                close = next((x for x in pts if abs(s - x[0]) < 0.5), None)
                if close is not None:
                    union(nn, close[1])               # lands on one of this track's own nodes: they are the same junction
                    continue

                pts.append((s, nn, p))

            pts.sort(key=lambda x: x[0])
            for (s0, n0, q0), (s1, n1, q1) in zip(pts, pts[1:]):
                geom = _sub(coords, cum, s0, s1)
                geom[0] = q0; geom[-1] = q1
                ln = _plen(geom)
                ed = Edge(next(self._eid), n0, n1, ln, ln, 'added', 0, geom)
                self._link(ed); self.vadded.add(ed.id)

        if parent:                                       # apply the merges to every edge
            self.vadj = {}
            for e in self.vedges.values():
                e.a, e.b = root(e.a), root(e.b)
                self.vadj.setdefault(e.a, []).append((e.id, e.b, e.cost))
                if e.b != e.a: self.vadj.setdefault(e.b, []).append((e.id, e.a, e.cost))