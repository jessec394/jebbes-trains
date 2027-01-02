"""SQLite rail graph with an R-tree index; adjacency and viewport edges are loaded on demand"""
from __future__ import annotations
import math, os, sqlite3, threading
from array import array

from . import config
from core.geo import Pt, project_on_path, pad_bbox

SCHEMA = """
CREATE TABLE meta  (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE nodes (id INTEGER PRIMARY KEY, lat REAL NOT NULL, lon REAL NOT NULL);
CREATE TABLE edges (id INTEGER PRIMARY KEY, a INTEGER NOT NULL, b INTEGER NOT NULL,
                    len REAL NOT NULL, cost REAL NOT NULL, kind TEXT, way INTEGER, geom BLOB NOT NULL);
CREATE VIRTUAL TABLE edge_idx USING rtree(id, minlat, maxlat, minlon, maxlon);
CREATE TABLE osm_stops (id INTEGER PRIMARY KEY, kind TEXT, name TEXT, lat REAL NOT NULL, lon REAL NOT NULL);
CREATE INDEX osm_stops_ll ON osm_stops(lat, lon);
"""
INDEXES = "CREATE INDEX edges_a ON edges(a); CREATE INDEX edges_b ON edges(b);"
CELL_DEG = 0.25           # the cells of the map a long search reads its track in, one query each
TILE_DEG = 0.004          # about 450 m: the tiles nearby-track questions are answered from

def pack(pts: list[Pt]) -> bytes:
    arr = array('i')
    for la, lo in pts:
        arr.append(round(la * 1e7)); arr.append(round(lo * 1e7))

    return arr.tobytes()

def unpack(blob: bytes) -> list[Pt]:
    arr = array('i'); arr.frombytes(blob)
    return [(arr[i] / 1e7, arr[i + 1] / 1e7) for i in range(0, len(arr), 2)]

class Edge:
    __slots__ = ('id', 'a', 'b', 'len', 'cost', 'kind', 'way', 'geom')

    def __init__(self, id, a, b, len, cost, kind, way, geom):
        self.id, self.a, self.b, self.len, self.cost = id, a, b, len, len        # cost is simply length
        self.kind, self.way, self.geom = kind, way, geom

def _edge(row) -> Edge:
    return Edge(row[0], row[1], row[2], row[3], row[4], row[5], row[6], unpack(row[7]))

class GraphStore:
    COLS = "e.id, e.a, e.b, e.len, e.cost, e.kind, e.way, e.geom"

    def __init__(self, path: str = config.GRAPH_DB):
        if not os.path.exists(path):
            raise FileNotFoundError(
                f"No rail graph at {path}. Run the 'Tracer: First-time setup' task (python -m devtools setup)")

        self.path = path
        self._local = threading.local()
        self.build_id = self.meta('build_id') or '0'
        self._adjd: dict = {}                 # node -> adjacency, filled lazily or in bulk by preload()
        self._posd: dict = {}
        self._cells: set = set()              # map cells read whole, see load_around
        self._edged: dict = {}                # edge id -> the edge: the graph never changes while it is open, so each is read once
        self._near: dict = {}                 # (lat, lon, radius) -> edges within it, see _near_within
        self._tiles: dict = {}                # small map tile -> the edges crossing it, see _tile

    # connection per thread
    @property
    def db(self) -> sqlite3.Connection:
        c = getattr(self._local, 'c', None)
        if c is None:
            c = sqlite3.connect(f"file:{self.path}?mode=ro&immutable=1", uri=True, check_same_thread=False)          # the graph is only ever replaced whole: without a lock taken and given back for each of its thousands of small reads they are ten times faster
            self._local.c = c

        return c

    def meta(self, key: str) -> str | None:
        r = self.db.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
        return r[0] if r else None

    def node(self, nid: int) -> Pt:
        r = self.db.execute("SELECT lat, lon FROM nodes WHERE id=?", (nid,)).fetchone()
        return (r[0], r[1])

    def edge(self, eid: int) -> Edge:
        e = self._edged.get(eid)
        if e is None:
            if len(self._edged) > 300_000: self._edged.clear()
            e = self._edged[eid] = _edge(self.db.execute(f"SELECT {self.COLS} FROM edges e WHERE e.id=?", (eid,)).fetchone())

        return e

    def edges_in_bbox(self, bbox, limit: int = 20000) -> list[Edge]:
        s, w, n, e = bbox
        rows = self.db.execute(
            f"SELECT {self.COLS} FROM edge_idx i JOIN edges e ON e.id=i.id "
            "WHERE i.maxlat>=? AND i.minlat<=? AND i.maxlon>=? AND i.minlon<=? LIMIT ?",
            (s, n, w, e, limit)).fetchall()
        return [_edge(r) for r in rows]

    def has_stops(self) -> bool:
        """Does this graph carry OSM's named stops? Graphs built by older versions do not."""
        try:
            return bool(self.db.execute("SELECT 1 FROM osm_stops LIMIT 1").fetchone())
        except sqlite3.OperationalError:
            return False

    def osm_stops(self, bbox, limit: int = 4000) -> list[dict]:
        s, w, n, e = bbox
        try:
            rows = self.db.execute("SELECT id, kind, name, lat, lon FROM osm_stops WHERE lat>=? AND lat<=? AND lon>=? AND lon<=? LIMIT ?",
                                   (s, n, w, e, limit)).fetchall()
        except sqlite3.OperationalError:
            return []

        return [{'id': r[0], 'kind': r[1], 'name': r[2] or '', 'lat': r[3], 'lon': r[4]} for r in rows]

    def _adj_uncached(self, node: int) -> tuple:
        rows = self.db.execute(
            "SELECT id, a, b, len, substr(geom, 1, 8), substr(geom, -8) FROM edges WHERE a=? OR b=?", (node, node)).fetchall()
        pos = self._posd
        for _i, a, b, _l, h, t in rows:                  # both ends' positions come with it: a search reads each node once, not twice
            if a not in pos: ha = array('i'); ha.frombytes(h); pos[a] = (ha[0] / 1e7, ha[1] / 1e7)
            if b not in pos: tb = array('i'); tb.frombytes(t); pos[b] = (tb[0] / 1e7, tb[1] / 1e7)

        return tuple((r[0], r[2] if r[1] == node else r[1], r[3]) for r in rows)

    def adjacent(self, node: int):
        """-> ((edge_id, other_node, cost), ...)"""
        v = self._adjd.get(node)
        if v is None:
            if len(self._adjd) > 2_000_000:
                self._adjd.clear(); self._posd.clear(); self._cells.clear()

            v = self._adjd[node] = self._adj_uncached(node)

        return v

    def node_pos(self, nid: int) -> Pt:
        v = self._posd.get(nid)
        if v is None: v = self._posd[nid] = self.node(nid)
        return v

    def preload(self, bbox, limit: int = 300_000) -> int:
        """Loads every edge in a box with one query -> edges loaded (0 if the box is too big)"""
        s, w, n, e = bbox
        rows = self.db.execute(
            "SELECT e.id, e.a, e.b, e.len, e.geom FROM edge_idx i JOIN edges e ON e.id=i.id "
            "WHERE i.maxlat>=? AND i.minlat<=? AND i.maxlon>=? AND i.minlon<=? LIMIT ?", (s, n, w, e, limit)).fetchall()
        if len(rows) >= limit: return 0
        adj: dict = {}; pos: dict = {}
        for eid, a, b, ln, blob in rows:
            h = array('i'); h.frombytes(blob[:8]); t = array('i'); t.frombytes(blob[-8:])
            pos[a] = (h[0] / 1e7, h[1] / 1e7); pos[b] = (t[0] / 1e7, t[1] / 1e7)
            adj.setdefault(a, []).append((eid, b, ln))
            if b != a: adj.setdefault(b, []).append((eid, a, ln))

        for nid, lst in adj.items():
            p = pos[nid]
            if s < p[0] < n and w < p[1] < e:
                self._adjd[nid] = tuple(lst); self._posd[nid] = p

        return len(rows)

    def load_around(self, node: int) -> None:
        """Reads the whole map cell a node lies in, once: a long search reads the track along its way in a few hundred queries instead of one per node"""
        if node in self._adjd: return
        p = self.node_pos(node); c = (math.floor(p[0] / CELL_DEG), math.floor(p[1] / CELL_DEG))
        if c in self._cells: return
        self.preload((c[0] * CELL_DEG, c[1] * CELL_DEG, (c[0] + 1) * CELL_DEG, (c[1] + 1) * CELL_DEG)); self._cells.add(c)

    def future_ids(self) -> frozenset:
        """Ids of edges that are only planned/under construction (OSM railway=construction / proposed)."""
        if not hasattr(self, '_future_ids'):
            q = ','.join('?' * len(config.FUTURE_KINDS))
            self._future_ids = frozenset(r[0] for r in self.db.execute(f"SELECT id FROM edges WHERE kind IN ({q})", tuple(config.FUTURE_KINDS)))

        return self._future_ids

    def _tile(self, ti: int, tj: int) -> list | None:
        """The edges crossing one small tile of the map, each with its box: [(edge, (s, w, n, e))]; None when there are too many to keep"""
        k = (ti, tj); v = self._tiles.get(k)
        if v is None:
            if len(self._tiles) > 6000: self._tiles.clear()
            s, w = ti * TILE_DEG, tj * TILE_DEG
            rows = self.db.execute(
                f"SELECT {self.COLS}, i.minlat, i.minlon, i.maxlat, i.maxlon FROM edge_idx i JOIN edges e ON e.id=i.id "
                "WHERE i.maxlat>=? AND i.minlat<=? AND i.maxlon>=? AND i.minlon<=? LIMIT 2001", (s, s + TILE_DEG, w, w + TILE_DEG)).fetchall()
            v = self._tiles[k] = [(_edge(r), r[8:12]) for r in rows] if len(rows) <= 2000 else False

        return v if v is not False else None

    def _near_within(self, p: Pt, r: float) -> list:
        """Every OSM edge within r metres of p: [(dist_m, edge, seg_idx, t, point)]; remembered, since the graph never changes and rebuilding the edits asks the same points again"""
        key = (p[0], p[1], r)
        v = self._near.get(key)
        if v is None:
            if len(self._near) > 20000: self._near.clear()
            box = pad_bbox((p[0], p[1], p[0], p[1]), r)
            v = self._near[key] = [(d, e, i, t, q) for e in self._edges_near(box) for d, i, t, q in (project_on_path(p, e.geom),) if d <= r]

        return v

    def _edges_near(self, box) -> list[Edge]:
        """The edges whose box meets this (small) box, from the tiles it covers: nearby questions share one read of the graph"""
        s, w, n, e = box; ti0, ti1, tj0, tj1 = math.floor(s / TILE_DEG), math.floor(n / TILE_DEG), math.floor(w / TILE_DEG), math.floor(e / TILE_DEG)
        if (ti1 - ti0 + 1) * (tj1 - tj0 + 1) > 9: return self.edges_in_bbox(box, 2000)          # a wide search: straight from the index
        out, seen = [], set()
        for ti in range(ti0, ti1 + 1):
            for tj in range(tj0, tj1 + 1):
                t = self._tile(ti, tj)
                if t is None: return self.edges_in_bbox(box, 2000)
                for ed, (bs, bw, bn, be) in t:
                    if ed.id not in seen and bn >= s and bs <= n and be >= w and bw <= e: seen.add(ed.id); out.append(ed)

        return out

    def nearest(self, p: Pt, max_m: float = config.MAX_SNAP_M, k: int = 5, skip=None):
        """Closest edges to p: [(dist_m, edge, seg_idx, t, point)] ascending."""
        r = 60.0
        while True:
            r = min(r, max_m)
            found = [x for x in self._near_within(p, r) if not (skip and x[1].id in skip)]
            if found or r >= max_m:
                found.sort(key=lambda x: x[0])
                return found[:k]

            r *= 3

# Writing (ingest only)

def create(path: str) -> sqlite3.Connection:
    if os.path.exists(path): os.remove(path)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    db = sqlite3.connect(path)
    db.execute("PRAGMA journal_mode=OFF"); db.execute("PRAGMA synchronous=OFF")
    db.executescript(SCHEMA)
    return db