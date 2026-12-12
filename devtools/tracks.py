"""Waypoints in, geometry out: traces data/tracks/waypoints.json into geometry.json"""
from __future__ import annotations
import copy, hashlib, json, math, os, re, time
from typing import Any

from . import config
from core.geo import haversine
from core.fileio import file_sig, read_json, write_json, write_json_soon
from core.station_resolver import base_of
from core.traced import CATS, as_polylines, pack_polylines, get_entry, iter_routes, drop_entry

# Project (dev tool side)

def resolve_ref(op: str, line: str, ref) -> tuple[str, str, str]:
    """A Future pattern's same_as_present: a pattern name on the same line or an {operator, line, pattern} ref"""
    if isinstance(ref, dict): return ref.get('operator', op), ref.get('line', line), ref['pattern']
    return op, line, ref

def make_ref(op: str, line: str, sop: str, sline: str, spat: str):
    return spat if (sop, sline) == (op, line) else {'operator': sop, 'line': sline, 'pattern': spat}

# Lines affected by changed track: changed cells (~200 m) near a line's path or its waypoint corridors
CELL_DEG = 0.002
NEAR_CELLS, CORRIDOR_CELLS = 1, 5

def _cell(p) -> tuple[int, int]:
    return (int(p[0] // CELL_DEG), int(p[1] // CELL_DEG))

def _dense(pts, step_deg: float = 0.001):
    pts = [tuple(p[:2]) for p in pts]
    if len(pts) == 1: yield pts[0]
    for a, b in zip(pts, pts[1:]):
        n = max(1, int(max(abs(b[0] - a[0]), abs(b[1] - a[1])) / step_deg) + 1)
        for k in range(n): yield (a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n)

    if pts: yield pts[-1]

def _dilate(cells: set, r: int) -> set:
    out = set()
    for i, j in cells:
        for di in range(-r, r + 1):
            for dj in range(-r, r + 1): out.add((i + di, j + dj))

    return out

def _near(p, line) -> tuple:
    """-> (metres, point) of the nearest spot on a polyline to p"""
    import math
    kx, ky, best = 111320.0 * math.cos(math.radians(p[0])), 110540.0, (math.inf, None)
    for a, b in zip(line, line[1:]):
        ax, ay, bx, by = (a[1] - p[1]) * kx, (a[0] - p[0]) * ky, (b[1] - p[1]) * kx, (b[0] - p[0]) * ky
        dx, dy = bx - ax, by - ay; L2 = dx * dx + dy * dy
        t = 0.0 if L2 == 0 else max(0.0, min(1.0, -(ax * dx + ay * dy) / L2))
        d = math.hypot(ax + t * dx, ay + t * dy)
        if d < best[0]: best = (d, (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))

    return best

def _join_to(run, out, back, start: bool = True, on_m: float = 0.3, max_m: float = 150.0) -> list:
    """Joins a diverging stretch of the way back onto the way out at both ends (or only its far end): it follows the way back on until it is on the way out's very track, so it merges there rather than stopping a metre or two short"""
    def carry(end, seq):
        i = min(range(len(seq) - 1), key=lambda k: _near(end, seq[k:k + 2])[0])
        add, walked, prev = [], 0.0, end
        for q in seq[i + 1:]:
            walked += haversine(prev, q); prev = q; add.append(q)
            if _near(q, out)[0] <= on_m or walked > max_m: break

        d, at = _near(add[-1] if add else end, out)
        return add + [at] if d <= RETRACE_M * 1.5 else add

    head = carry(run[0], back[::-1])[::-1] if start and len(back) > 1 else []
    tail = carry(run[-1], back) if len(back) > 1 else []
    return head + list(run) + tail

def is_stop(w) -> bool:
    """A waypoint is [lat, lon], or {"stop": "Station {platform}"}: pinned to that stopping place of the detailed map."""
    return isinstance(w, dict) and bool(w.get('stop'))

def merge_stops(stored, keys) -> list:
    """The route's points: every stop in order, with stored waypoints after the stop they followed"""
    keys = list(keys or [])
    if len(keys) > 1 and keys[0] == keys[-1]: keys.pop()
    head, buckets, cur, pos = [], [[] for _ in keys], None, 0
    for w in stored or []:
        if is_stop(w):
            k = w['stop']
            idx = next((i for i in range(pos, len(keys)) if keys[i] == k), None)
            if idx is None: idx = next((i for i in range(pos, len(keys)) if base_of(keys[i]) == base_of(k)), None)
            if idx is not None: cur, pos = idx, idx + 1
        else:
            (head if cur is None else buckets[cur]).append(w)

    out = list(head)
    for k, b in zip(keys, buckets):
        out.append({'stop': k}); out += b

    return out

def compress_wps(wps) -> list:
    """What is worth storing of a route: its plain waypoints anchored to the stops they follow"""
    wps = list(wps or [])
    if not any(not is_stop(w) for w in wps): return []
    first = next((i for i, w in enumerate(wps) if is_stop(w)), None)
    return [w for i, w in enumerate(wps) if not is_stop(w) or i == first or (i + 1 < len(wps) and not is_stop(wps[i + 1]))]

COMPILE_VERSION = 4          # raise it when the way paths are compiled changes: every route is then re-traced on the next map build
RETRACE_M = 2.0              # the way back is left out only where it runs on the very track of the way out; a track beside it (a few metres off) is drawn, as the tracer shows it

class TrackProject:
    station_path = None          # the detailed map file to read stopping places from (None = data/map_detailed.py)

    def resolve_wps(self, wps, expand: bool = False, future: bool = False) -> tuple[list, list, list]:
        """Waypoint items -> (points, stop keys, unknown stops); with expand a platform span becomes both its ends"""
        from .mapdata import station_locations, station_spans
        has = any(is_stop(w) for w in wps)
        locs = station_locations(self.station_path) if has else {}
        spans = station_spans(self.station_path) if has and expand else {}
        ov = {}
        if has and future:                                   # on the Future map a platform may have its own Future version (see availability.py)
            from . import availability as AV
            ov = AV.platform_versions()

        pts, stops, missing = [], [], []
        for i, w in enumerate(wps):
            if not is_stop(w):
                pts.append([w[0], w[1]]); stops.append(None); continue

            o = ov.get(w['stop']) or {}
            loc = o.get('Location') or locs.get(w['stop'])
            if loc is None:
                missing.append(w['stop']); continue

            sp = o['Span'] if 'Span' in o else spans.get(w['stop'])
            if sp:
                a, b = [list(sp[0][:2]), list(sp[1][:2])]
                ref = pts[-1] if pts else next((list(locs[x['stop']]) if is_stop(x) and x['stop'] in locs else list(x[:2]) for x in wps[i + 1:] if is_stop(x) or isinstance(x, (list, tuple))), None)
                if ref is not None and haversine(tuple(ref), tuple(a)) > haversine(tuple(ref), tuple(b)): a, b = b, a
                pts += [a, b]; stops += [w['stop'], w['stop']]
            else:
                pts.append([loc[0], loc[1]]); stops.append(w['stop'])

        return pts, stops, missing

    # -- the stops of a pattern are its route: waypoints are only the extra points between them --
    def stop_keys(self, op, line, pat, cat):
        """The stopping places of a pattern of the detailed map, in order (None when there is no detailed map to ask)."""
        f = self.station_path
        if not f: return None
        try: sig = os.stat(f).st_mtime_ns
        except OSError: return None

        c = self.__dict__.setdefault('_sk', {})
        if c.get('sig') != sig: c.clear(); c['sig'] = sig
        k = (op, line, pat, cat)
        if k not in c:
            try:
                from .stops import pattern_stops
                c[k] = [s['key'] for s in pattern_stops(f, op, line, cat, pat)['stops']]
            except Exception:
                c[k] = None

        return c[k]

    def effective_wps(self, op, line, pat, cat, stored) -> list:
        """Stored waypoints + the pattern's stops = the points the route is traced through. An old list of only plain points is left as it was."""
        stored = stored or []
        keys = self.stop_keys(op, line, pat, cat)
        if keys is None or (stored and not any(is_stop(w) for w in stored)): return stored
        return merge_stops(stored, keys)

    def pattern_seqs(self) -> dict:
        """(operator, line, pattern, category) -> station names its pattern stops at (one read of the detailed map, cached until it changes)."""
        f = self.station_path
        if not f: return {}
        try: sig = os.stat(f).st_mtime_ns
        except OSError: return {}

        hit = self.__dict__.get('_ps')
        if hit and hit[0] == sig: return hit[1]
        from .mapdata import load_namespace
        from core.station_resolver import build_station_sequence
        ns = load_namespace(f); out = {}
        for op, lines in (ns.get('Lines') or {}).items():
            for line, cats in lines.items():
                for cat in CATS:
                    for pat, pd in (cats.get(cat) or {}).items():
                        try: seq = build_station_sequence(pd, ns['Segments'])
                        except Exception: seq = []

                        out[(op, line, pat, cat)] = [base_of(x[4:] if x.startswith(('[R] ', '[X] ')) else x) for x in seq if not x.startswith('[X] ')]

        self._ps = (sig, out)
        return out

    def routes_all(self, wdoc=None):
        """Every route there is to trace: those with stored waypoints, and every pattern of the detailed map with at least two stops."""
        wdoc = self.waypoints_doc() if wdoc is None else wdoc
        seen = set()
        for t in iter_routes(wdoc):
            seen.add(t[:4]); yield t

        for k, seq in self.pattern_seqs().items():
            if k not in seen and len(seq) >= 2: yield (*k, {})

    def routes_with_stops(self, keys) -> list[tuple]:
        keys = set(keys); bases = {base_of(k) for k in keys}
        out = [(o, l, p, c) for o, l, p, c, e in iter_routes(self.waypoints_doc())
               if any(is_stop(w) and w['stop'] in keys for w in (e.get('waypoints') or []))]
        out += [k for k, seq in self.pattern_seqs().items() if k not in out and bases & set(seq)]
        return out

    def rename_stops(self, mapping: dict) -> list[tuple]:
        """Stops pinned in waypoints.json follow a renamed / merged station or platform; returns the routes that changed."""
        doc, hit = self.waypoints_doc(), []
        for o, l, p, c, e in iter_routes(doc):
            ch = False
            for w in e.get('waypoints') or []:
                if is_stop(w) and w['stop'] in mapping: w['stop'] = mapping[w['stop']]; ch = True

            if ch: hit.append((o, l, p, c))

        if hit: self.save_waypoints_doc(doc)
        return hit

    def recompile_stop_users(self, keys) -> list[dict]:
        """After a station / platform moved: recompile the routes that stop there."""
        return [self.compile_one(o, l, p, c) for o, l, p, c in self.routes_with_stops(keys)]

    def __init__(self, store=None):
        from .store import GraphStore
        from .network import Network, load_edits
        self.store = store or GraphStore()
        self._Network, self._load_edits = Network, load_edits
        self.reload_future()
        self.drop_inheritance()

    def drop_inheritance(self) -> int:
        """Routes no longer inherit anything: a Future route that used to follow a Present route keeps a copy of those waypoints as its own."""
        wdoc, n = self.waypoints_doc(), 0
        for o, lines in wdoc.items():
            for l, pats in lines.items():
                for p, cats in pats.items():
                    ent = cats.get('Fantasy') or {}
                    ref = ent.pop('same_as_present', None)
                    if ref:
                        src = get_entry(wdoc, *resolve_ref(o, l, ref), 'Present') or {}
                        ent['waypoints'] = copy.deepcopy(src.get('waypoints') or [])
                        n += 1

        if n:
            for o in list(wdoc):                                          # an entry with nothing in it is not kept
                for l in list(wdoc[o]):
                    for p in list(wdoc[o][l]):
                        for c in list(wdoc[o][l][p]):
                            if not wdoc[o][l][p][c].get('waypoints'): drop_entry(wdoc, o, l, p, c)

            self.save_waypoints_doc(wdoc)

        return n

    # edits / networks ------------------------------------------------------
    def reload_future(self):
        # edits drawn on the Present map (scope 'present') apply to both maps; the rest only to the Future map
        edits = self._load_edits()
        pres = [e for e in edits if e.get('scope') == 'present']
        sig = json.dumps(pres, sort_keys=True)
        if getattr(self, '_present_sig', None) != sig or getattr(self, 'present', None) is None:       # Future-only edits leave the Present network as it was
            self.present = self._Network(self.store, pres, 'present'); self._present_sig = sig

        fresh_present = getattr(self, '_locked_present', None) is not self.present
        self.future = self._Network(self.store, edits, 'future')
        self.apply_locks(present=fresh_present)
        return self.future

    def locks_doc(self) -> list:
        return read_json(config.DIRECTIONS_FILE, {}, shared=True).get('locks', [])      # read only: the networks never change it

    def apply_locks(self, present: bool = True) -> None:
        """(Re)read the locked track directions into both networks (see directions.py)."""
        L = self.locks_doc()
        for n in ((self.present, self.future) if present else (self.future,)):          # an unchanged Present network keeps its locks
            if hasattr(n, 'set_locks'): n.set_locks(L)

        self._locked_present = self.present

    def net(self, which: str):
        return self.future if which in ('future', 'Fantasy') else self.present

    # documents -------------------------------------------------------------
    def waypoints_doc(self) -> dict:
        return read_json(config.WAYPOINTS_FILE, {}).get('routes', {})

    def save_waypoints_doc(self, routes: dict) -> None:
        write_json(config.WAYPOINTS_FILE, {'routes': routes})

    def geometry_doc(self, shared: bool = False) -> dict:
        return read_json(config.GEOMETRY_FILE, {}, shared).get('routes', {})

    def save_geometry_doc(self, routes: dict) -> None:
        """Written in the background a moment later (reads see it at once): the routes passed in must not be changed in place afterwards"""
        write_json_soon(config.GEOMETRY_FILE, {'built': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'graph': self.store.meta('source'), 'routes': routes})

    # compile ---------------------------------------------------------------
    def stop_alts(self, op, line, pat, cat) -> dict:
        """{stop key: [the other platforms that stop may use]} of a pattern ('Alt' in the detailed map); {} when there are none."""
        f = self.station_path
        if not f: return {}
        try: sig = os.stat(f).st_mtime_ns
        except OSError: return {}

        c = self.__dict__.setdefault('_sa', {})
        if c.get('sig') != sig: c.clear(); c['sig'] = sig
        k = (op, line, pat, cat)
        if k not in c:
            try:
                from .stops import pattern_stops
                ps = pattern_stops(f, op, line, cat, pat)
                c[k] = ({s['key']: s['alt'] for s in ps['stops'] if s.get('alt')}, ps.get('shuttle', False))
            except Exception:
                c[k] = ({}, False)

        return c[k][0]

    def is_shuttle(self, op, line, pat, cat) -> bool:
        """A pattern whose trains shuttle back and forth on each of its tracks ('Shuttle' in the detailed map)"""
        self.stop_alts(op, line, pat, cat)
        return bool(self.__dict__.get('_sa', {}).get((op, line, pat, cat), ({}, False))[1])

    def platform_alts(self, op, line, pat, cat, entry, base, missing) -> list:
        """The route's other platform choices, for the tracer to draw beside the one it edits: per choice, [nth stop, its key, the other platform's point] for each stop it changes"""
        out, fut = [], cat == 'Fantasy'
        for vw in self._variants(op, line, pat, cat, entry):
            subs, n = [], 0
            for a, b in zip(base, vw):
                if not is_stop(a) or a['stop'] in missing: continue
                if b['stop'] != a['stop']:
                    pt = self.resolve_wps([b], future=fut)[0]
                    if pt: subs.append([n, a['stop'], pt[0]])

                n += 1

            if subs: out.append(subs)

        return out

    def _variants(self, op, line, pat, cat, entry) -> list:
        """The waypoint lists a route is traced through: one, or one per platform choice ('Alt')."""
        base_wps = self.effective_wps(op, line, pat, cat, entry.get('waypoints'))
        groups = {k: [k] + list(v) for k, v in self.stop_alts(op, line, pat, cat).items()}
        if groups and self.is_shuttle(op, line, pat, cat): groups = self._by_side(base_wps, self._own_tracks([w['stop'] for w in base_wps if is_stop(w)], groups, cat))
        variants, seen = [], set()
        for v in range(max([1] + [len(g) for g in groups.values()])):
            pick = lambda k: groups[k][v % len(groups[k])] if k in groups else k
            w = [({**x, 'stop': pick(x['stop'])} if is_stop(x) else x) for x in base_wps]
            sig = tuple(x['stop'] for x in w if is_stop(x))
            if sig not in seen: seen.add(sig); variants.append(w)

        return variants

    def _own_tracks(self, keys, groups, cat) -> dict:
        """A shuttle's own platforms, not other lines' at the same stations: the most platform pairs between neighbouring stops whose routes run on separate track, each about as short as the best"""
        from itertools import combinations
        from .mapdata import station_locations
        from .router import route_robust, snap
        locs, net = station_locations(self.station_path), self.net(cat)
        at = lambda k: locs.get(k) or locs.get(base_of(k))
        memo = self.__dict__.setdefault('_own', {})
        if len(memo) > 4000: memo.clear()
        o = next((at(k) for k in keys if at(k)), (0.0, 0.0)); kx = 111320 * math.cos(math.radians(o[0]))          # one grid of metres for every route, so their paths can be compared
        def leg(x, y):                                   # (cost, path in metres) from platform x to platform y; a gap in the track it had to bridge counts 20 times its length, so it keeps to its own track
            mk = (id(net), kx, x, y)
            if mk not in memo:
                a, b = at(x), at(y); sa, sb = (snap(net, tuple(a[:2])), snap(net, tuple(b[:2]))) if a and b else (None, None)
                r = route_robust(net, sa, sb) if sa and sb else None
                if not (r and r.ok and len(r.geom) > 1): memo[mk] = None
                else:
                    gap = re.search(r'bridged a (\d+(?:\.\d+)?) m', r.note or '')
                    memo[mk] = (r.length_m + 20 * (float(gap.group(1)) if gap else 0.0), [((q[1] - o[1]) * kx, (q[0] - o[0]) * 110540) for q in r.geom])
            return memo[mk]

        def shared(p, q):                                # metres of route p that run on route q's track (within 1.5 m of it)
            def near(pt):
                for (ax, ay), (bx, by) in zip(q, q[1:]):
                    dx, dy = bx - ax, by - ay; L2 = dx * dx + dy * dy
                    s = max(0.0, min(1.0, ((pt[0] - ax) * dx + (pt[1] - ay) * dy) / L2)) if L2 else 0.0
                    if math.hypot(ax + s * dx - pt[0], ay + s * dy - pt[1]) < 1.5: return True
                return False

            m = 0.0
            for (ax, ay), (bx, by) in zip(p, p[1:]):
                L = math.hypot(bx - ax, by - ay); n = max(1, int(L // 5))
                m += sum(L / n for s in range(n) if near((ax + (bx - ax) * (s + .5) / n, ay + (by - ay) * (s + .5) / n)))
            return m

        def pairing(A, B):                               # the largest set of separate-track pairs (x in A, y in B), shortest in total
            mk = ('pair', id(net), tuple(A), tuple(B))
            if mk not in memo: memo[mk] = find_pairing(A, B)
            return memo[mk]

        def find_pairing(A, B):
            cand = [(x, y, leg(x, y)) for x in A for y in B]; cand = [c for c in cand if c[2]]
            if not cand: return None
            best = min(c[2][0] for c in cand); cand = [c for c in cand if c[2][0] <= best * 1.3 + 150]
            apart = {}
            for k in range(min(len(A), len(B)), 0, -1):
                sets = []
                for s in combinations(range(len(cand)), k):
                    cs = [cand[i] for i in s]
                    if len({c[0] for c in cs}) < k or len({c[1] for c in cs}) < k: continue
                    ok = True
                    for i, j in combinations(s, 2):
                        if (i, j) not in apart: apart[i, j] = shared(cand[i][2][1], cand[j][2][1]) < 40 and shared(cand[j][2][1], cand[i][2][1]) < 40
                        if not apart[i, j]: ok = False; break
                    if ok: sets.append(cs)
                if sets: return min(sets, key=lambda cs: sum(c[2][0] for c in cs))
            return None

        out = {}
        for i, k in enumerate(keys):
            g = groups.get(k)
            if not g or k in out: continue
            nb = keys[i + 1] if i + 1 < len(keys) else keys[i - 1] if i else None
            if nb is None or len(g) < 2: out[k] = g; continue
            T = groups.get(nb) or [nb]
            pr = pairing(g, T) if i + 1 < len(keys) else pairing(T, g)
            mine = {c[0] if i + 1 < len(keys) else c[1] for c in pr} if pr else set()
            out[k] = [x for x in g if x in mine] or g

        return out

    def shuttle_platforms(self, op, line, pat, cat) -> dict:
        """{stop key: the platforms of its station a shuttle runs from} for a pattern's stops: what turning Shuttle on lists for each stop"""
        from .mapdata import station_locations
        from .stops import pattern_stops
        locs = station_locations(self.station_path)
        keys = [s['key'] for s in pattern_stops(self.station_path, op, line, cat, pat)['stops']]
        groups = {k: [x for x in locs if '{' in x and base_of(x) == base_of(k)] or [k] for k in keys}
        return self._own_tracks(keys, groups, cat)

    def _by_side(self, wps, groups) -> dict:
        """A shuttle's platform choices sorted from the left of the line to its right at each stop, so choice 1 is one track all the way and choice 2 the other"""
        from .mapdata import station_locations
        locs = station_locations(self.station_path); keys = [w['stop'] for w in wps if is_stop(w)]
        at = lambda k: locs.get(k) or locs.get(base_of(k))
        out = {}
        for i, k in enumerate(keys):
            g = groups.get(k)
            if not g or k in out: continue
            a, b = at(keys[max(0, i - 1)]), at(keys[min(len(keys) - 1, i + 1)])          # the way the line runs here (from the stop before to the stop after)
            g = [x for x in g if '{' in x] or g                     # the platforms themselves, not the station as a whole
            if not (a and b) or a == b: out[k] = g; continue
            kx = math.cos(math.radians(a[0])); dx, dy = (b[1] - a[1]) * kx, b[0] - a[0]
            pts = [at(x) for x in g]; cx = sum(p[1] for p in pts if p) / max(1, sum(1 for p in pts if p)); cy = sum(p[0] for p in pts if p) / max(1, sum(1 for p in pts if p))
            side = lambda x: (lambda p: dx * (p[0] - cy) - dy * (p[1] - cx) * kx if p else 0)(at(x))          # > 0: left of the way the line runs
            out[k] = sorted(g, key=side, reverse=True)

        return out

    # A route's stored path is current while the fingerprint of everything it depends on matches
    SIG_FILE = os.path.join(config.TRACK_DIR, 'geometry_sig.json')

    SIG_VERSION = 'v2:'          # fingerprints that count only the edits and locks near their route

    def _net_sig(self, cat) -> tuple[str, list]:
        """-> (fingerprint of what every route depends on, [(cells near, cells within a corridor, text)] for each edit and lock of this map)"""
        k = (cat, *(file_sig(p) if os.path.exists(p) else None for p in (config.EDITS_FILE, config.DIRECTIONS_FILE)), self.store.meta('source'))
        memo = self.__dict__.setdefault('_nsig', {})                  # the same edits and locks give the same fingerprint: worked out once per change
        if k not in memo:
            if len(memo) > 8: memo.clear()
            memo[k] = self._net_sig_of(cat)

        return memo[k]

    def _net_sig_of(self, cat) -> tuple[str, list]:
        mine = lambda x: cat == 'Fantasy' or x.get('scope') == 'present'
        items = []
        for x in [e for e in self._load_edits() if mine(e)] + [l for l in self.locks_doc() if mine(l)]:
            pts = [p for pc in x.get('pieces') or [] for p in pc] + list(x.get('coords') or x.get('pts') or [])
            cells = {_cell(p) for p in _dense(pts, 0.0015)} if pts else set()
            items.append((_dilate(cells, NEAR_CELLS), _dilate(cells, CORRIDOR_CELLS), json.dumps(x, sort_keys=True, default=str)))

        return hashlib.sha1(json.dumps([COMPILE_VERSION, self.store.meta('source'), config.OUTPUT_SIMPLIFY_M, config.OUTPUT_DECIMALS]).encode()).hexdigest(), items

    def route_sig(self, op, line, pat, cat, entry) -> str:
        """Fingerprint of a route's waypoints and the edits and locks along its stored path or between its waypoints (as Refresh affected lines finds them): an edit elsewhere leaves it current"""
        pts = [self.resolve_wps(w, future=cat == 'Fantasy')[:2] for w in self._variants(op, line, pat, cat, entry)]
        base, items = self._net_sig(cat)
        g = get_entry(self.geometry_doc(True), op, line, pat, cat)
        on = {_cell(p) for pl in as_polylines(g) for p in _dense(pl, 0.0015)} if g else set()
        between = {_cell(p) for wps, _ in pts for p in _dense(wps, 0.0015)} if any(len(w) >= 2 for w, _ in pts) else set()
        near = [t for n, c, t in items if not n.isdisjoint(on) or not c.isdisjoint(between)]
        return self.SIG_VERSION + hashlib.sha1(json.dumps([pts, base, near], sort_keys=True, default=str).encode()).hexdigest()

    def _record_sigs(self, new: dict, drop=()) -> None:
        d = read_json(self.SIG_FILE, {}).get('sigs', {})
        d.update({'|'.join(k): v for k, v in new.items()})
        for k in drop: d.pop('|'.join(k), None)
        write_json_soon(self.SIG_FILE, {'sigs': dict(sorted(d.items()))}, 0.9)          # after the paths it vouches for

    def sync_geometry(self, log=print) -> list[dict]:
        """Recompile every route whose stored path is out of date, so the website shows exactly what the tracer shows. Quick when nothing changed."""
        if not self.station_path or not os.path.exists(self.station_path):
            log("[detailed] the detailed map file is not set: not checking the traced routes"); return []

        wdoc, sigs, gdoc = self.waypoints_doc(), read_json(self.SIG_FILE, {}).get('sigs', {}), self.geometry_doc()
        stale, adopt, pending = set(), {}, None
        for op, line, pat, cat, entry in self.routes_all(wdoc):
            k, old = (op, line, pat, cat), sigs.get('|'.join((op, line, pat, cat)))
            sig = self.route_sig(op, line, pat, cat, entry)
            if sig == old and get_entry(gdoc, *k): continue
            if old and not old.startswith(self.SIG_VERSION) and get_entry(gdoc, *k):          # fingerprinted the old way (every edit anywhere): current unless the tracer has changes near it waiting for Refresh affected lines
                pending = pending or self._affected_fn()
                if not pending(*k): adopt[k] = sig; continue

            stale.add(k)

        if adopt: self._record_sigs(adopt); log(f"[detailed] {len(adopt)} route fingerprint(s) moved to the new kind (only nearby edits count); their paths are kept")
        log(f"[detailed] traced routes: {len(stale)} out of date, {sum(1 for r in self.routes_all(wdoc)) - len(stale)} up to date")
        if not stale: return []
        log(f"[detailed] {len(stale)} traced route(s) were out of date with the tracer: re-tracing them")
        reps, done = [], {}
        for i, (op, line, pat, cat) in enumerate(sorted(stale), 1):             # a path is only ever replaced by a better one: a route that cannot be traced keeps what it had
            entry = get_entry(wdoc, op, line, pat, cat) or {}
            if i % 10 == 1: log(f"  re-tracing {i}/{len(stale)}: {op} / {line} / {pat} [{cat}]")
            coords, rep = self.compile_entry(wdoc, op, line, pat, cat); reps.append(rep)
            if coords and not rep['ok']:
                log(f"  ! {op} / {line} / {pat} [{cat}]: traced, but with problems (the path may jump): {'; '.join(rep['warnings'])}")

            if not coords:
                log(f"  ! {op} / {line} / {pat} [{cat}]: not re-traced ({'; '.join(rep['warnings']) or 'no path'}); the stored path is kept"); continue

            get_entry(gdoc, op, line, pat, cat, create=True); gdoc[op][line][pat][cat] = coords
            done[(op, line, pat, cat)] = entry

        if done:
            self.save_geometry_doc(gdoc); self._record_sigs({k: self.route_sig(*k, e) for k, e in done.items()})          # after the new paths are saved: a fingerprint counts the edits along its path

        return reps

    def compile_entry(self, wdoc: dict, op: str, line: str, pat: str, cat: str):
        """-> (packed geometry | None, report); stops with Alt platforms are traced once per platform choice"""
        from .router import route
        from core.geo import simplify, haversine, novel_runs
        entry = get_entry(wdoc, op, line, pat, cat) or {}
        rep: dict[str, Any] = {'operator': op, 'line': line, 'pattern': pat, 'category': cat,
                               'ok': True, 'warnings': []}
        net, loop = self.net(cat), True                                  # every route returns to its start
        shuttle = self.is_shuttle(op, line, pat, cat)                    # a shuttle comes back the way it went, on the same track
        variants = self._variants(op, line, pat, cat, entry)

        polys, total_m = [], 0.0
        for vi, vw in enumerate(variants):
            wps, _stops, missing = self.resolve_wps(vw, future=cat == 'Fantasy')          # exactly the points the tracer routes between, leg by leg, so the website draws what the tracer shows
            if vi == 0:
                for k in missing: rep['warnings'].append(f"stop '{k}' is not a station of the detailed map; skipped")

            tag = '' if len(variants) == 1 else f" (platform choice {vi + 1})"
            if len(wps) < 2:
                if vi == 0: return None, {**rep, 'ok': False, 'warnings': rep['warnings'] + ['fewer than 2 waypoints']}
                continue

            pts = [tuple(w[:2]) for w in wps]
            r = route(net, pts)
            for k, leg in enumerate(r.legs):
                if not leg.ok:
                    rep['ok'] = False
                    rep['warnings'].append(f'leg {k + 1}->{k + 2}: {leg.error}{tag}')
                elif getattr(leg, 'note', ''):
                    rep['warnings'].append(f'leg {k + 1}->{k + 2}: {leg.note}{tag}')

            out = r.geometry()
            mine = [out]
            total_m += r.length_m
            # every route returns to its origin; the part of the way back that just retraces the way out is not stored twice
            if shuttle: total_m += r.length_m
            elif loop and haversine(pts[0], pts[-1]) > 30:
                back = route(net, [pts[-1], pts[0]])
                if back.ok:
                    total_m += back.length_m
                    bg = back.geometry(); runs = novel_runs(bg, out, tol_m=RETRACE_M)
                    if len(runs) == 1 and haversine(runs[0][0], out[-1]) < 20:
                        mine = [out + _join_to(runs[0], out, bg, start=False)[1:]]          # it goes on from the way out's end, and its far end joins the way out where it meets it again
                    else:
                        mine = [out] + [_join_to(r, out, bg) for r in runs]
                else:
                    rep['ok'] = False
                    rep['warnings'].append(f'return to start: {back.legs[0].error}{tag}')

            polys.extend(mine)                                   # each platform choice is a whole route of its own; they overlap and are shown as one

        d = config.OUTPUT_DECIMALS
        packed = [[[round(p[0], d), round(p[1], d)] for p in simplify(pl, config.OUTPUT_SIMPLIFY_M)] for pl in polys]
        rep['length_km'] = round(total_m / 1000, 2)
        rep['loop'] = bool(loop)
        rep['variants'] = len(variants)
        return pack_polylines(packed), rep

    def compile_one(self, op, line, pat, cat, keep: bool = False) -> dict:
        """keep: a route that cannot be traced keeps its stored path (a refresh must never lose a line)."""
        wdoc = self.waypoints_doc()
        coords, rep = self.compile_entry(wdoc, op, line, pat, cat)
        if keep and not coords: return rep
        gdoc = dict(self.geometry_doc(True))     # copied along the way to this route only: the document being written in the background is never changed
        lv = [gdoc]
        for k in (op, line, pat): lv.append(dict(lv[-1].get(k) or {})); lv[-2][k] = lv[-1]
        if coords: lv[-1][cat] = coords
        else:
            lv[-1].pop(cat, None)
            for i, k in ((3, pat), (2, line), (1, op)):
                if not lv[i]: lv[i - 1].pop(k, None)

        self.save_geometry_doc(gdoc)
        self._record_sigs({(op, line, pat, cat): self.route_sig(op, line, pat, cat, get_entry(self.waypoints_doc(), op, line, pat, cat) or {})} if coords else {}, [] if coords else [(op, line, pat, cat)])
        return rep

    def compile_all(self, only=None, log=print, progress=None, keep: bool = False) -> list[dict]:
        """progress(done, total, name) after each route; keep: a route that cannot be traced keeps its stored path"""
        wdoc, reports, new = self.waypoints_doc(), [], {}
        old = self.geometry_doc()
        picked = None
        if only: picked = {(o, l, p, c) for o, l, p, c, _ in self.routes_all(wdoc) if only(o, l, p, c)}
        total = len(picked) if only else sum(1 for _ in self.routes_all(wdoc))
        for op, line, pat, cat, _ in self.routes_all(wdoc):
            if only and (op, line, pat, cat) not in picked:
                c = get_entry(old, op, line, pat, cat)
                if c:
                    get_entry(new, op, line, pat, cat, True); new[op][line][pat][cat] = c

                continue

            if progress: progress(len(reports), total, f'{op} — {line} — {pat}' + (' [Future]' if cat == 'Fantasy' else ''))
            coords, rep = self.compile_entry(wdoc, op, line, pat, cat)
            oc = get_entry(old, op, line, pat, cat)
            if keep and not rep['ok'] and oc: coords = oc
            if coords:
                get_entry(new, op, line, pat, cat, True); new[op][line][pat][cat] = coords

            rep['changed'] = bool(oc) and oc != coords
            reports.append(rep)
            if not rep['ok']: log(f"  ! {op} / {line} / {pat} [{cat}]: {'; '.join(rep['warnings'])}")

        self.save_geometry_doc(new)
        self._record_sigs({(op, line, pat, cat): self.route_sig(op, line, pat, cat, ent) for op, line, pat, cat, ent in self.routes_all(wdoc)
                           if (not only or (op, line, pat, cat) in picked) and get_entry(new, op, line, pat, cat)})
        if progress: progress(total, total, '')
        return reports

    # -- changed-track memory (a Present-map edit affects Present and Future routes, a Future-map edit only Future routes) --
    def _dirty_file(self) -> str:
        return os.path.join(config.CACHE_DIR, 'dirty_regions.json')

    def dirty_cells(self) -> dict[str, set]:
        if not hasattr(self, '_dirty'):
            d = read_json(self._dirty_file(), {})
            self._dirty = {s: {tuple(c) for c in d.get(s, [])} for s in ('present', 'future')}

        return self._dirty

    def mark_dirty(self, coords, scope: str = 'future') -> None:
        cells = {_cell(p) for p in _dense(coords)}
        self.dirty_cells()[scope if scope in ('present', 'future') else 'future'].update(cells)
        os.makedirs(config.CACHE_DIR, exist_ok=True)
        write_json(self._dirty_file(), {s: sorted(c) for s, c in self.dirty_cells().items()})

    def clear_dirty(self) -> None:
        self._dirty = {'present': set(), 'future': set()}
        write_json(self._dirty_file(), {'present': [], 'future': []})

    def _affected_fn(self, d=None):
        d = d or self.dirty_cells()
        gdoc, wdoc = self.geometry_doc(True), self.waypoints_doc()          # the geometry is only read here: no copy of it
        sets = {}
        for cat, cells in (('Present', d['present']), ('Fantasy', d['present'] | d['future'])):
            sets[cat] = (_dilate(cells, NEAR_CELLS), _dilate(cells, CORRIDOR_CELLS)) if cells else None

        def waypoints(op, line, pat, cat):
            e = get_entry(wdoc, op, line, pat, cat) or {}
            stored = e.get('waypoints')
            if get_entry(gdoc, op, line, pat, cat): return self.resolve_wps(stored or [], future=cat == 'Fantasy')[0]      # already compiled: its stored waypoints are enough to see which way it runs
            return self.resolve_wps(self.effective_wps(op, line, pat, cat, stored), future=cat == 'Fantasy')[0]       # not compiled yet: the stops are its route

        cc = self.__dict__.setdefault('_gcells', {})          # each stored path's cells, worked out once for as long as that path is kept
        if len(cc) > 5000: cc.clear()
        def cells_of(g):
            c = cc.get(id(g))
            if not c or c[0] is not g: c = cc[id(g)] = (g, {_cell(p) for pl in as_polylines(g) for p in _dense(pl, 0.0015)})
            return c[1]

        def hit(op, line, pat, cat) -> bool:
            s = sets.get(cat)
            if not s: return False
            near, corridor = s
            g = get_entry(gdoc, op, line, pat, cat)
            if g and not cells_of(g).isdisjoint(near): return True

            w = waypoints(op, line, pat, cat)
            return any(_cell(p) in corridor for p in _dense(w, 0.0015)) if len(w) >= 2 else False

        return hit

    def affected_routes(self, d=None) -> list[tuple]:
        hit = self._affected_fn(d)
        return [(o, l, p, c) for o, l, p, c, _ in self.routes_all() if hit(o, l, p, c)]

    def refresh_affected(self, log=lambda *_: None) -> list[dict]:
        """Recompiles every line affected by track changed since the last refresh, then forgets the changes"""
        hit = self._affected_fn()
        reports = self.compile_all(only=hit, log=log)
        self.clear_dirty()
        return reports

    def compile_affected(self, bbox, scope='future') -> list[dict]:
        """Recompiles routes near an edit: Present edits affect every route, Future edits only Future routes"""
        from core.geo import bbox_of
        gdoc, wdoc = self.geometry_doc(), self.waypoints_doc()

        def hit(op, line, pat, cat):
            if scope != 'present' and cat != 'Fantasy': return False
            g = get_entry(gdoc, op, line, pat, cat)
            pts = [p for pl in as_polylines(g) for p in pl] if g else self.resolve_wps(self.effective_wps(op, line, pat, cat, (get_entry(wdoc, op, line, pat, cat) or {}).get('waypoints')), future=cat == 'Fantasy')[0]
            if not pts: return False
            b = bbox_of([tuple(p[:2]) for p in pts])
            return not (b[2] < bbox[0] or b[0] > bbox[2] or b[3] < bbox[1] or b[1] > bbox[3])

        return self.compile_all(only=hit, log=lambda *_: None)