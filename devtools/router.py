"""A* routing between waypoints that are snapped onto a Network."""
from __future__ import annotations
import heapq, math, threading, time
from dataclasses import dataclass, field

from . import config
from core.geo import Pt, haversine, pad_bbox, bbox_of, project_on_path
from .network import Network, _cum, _s_of

@dataclass
class Snap:
    edge: object
    i: int
    t: float
    q: Pt
    dist: float

@dataclass
class Leg:
    ok: bool
    geom: list[Pt]
    length_m: float
    error: str = ''
    note: str = ''            # e.g. a small gap in the track that the route bridged

@dataclass
class Route:
    legs: list[Leg] = field(default_factory=list)

    @property
    def ok(self): return bool(self.legs) and all(l.ok for l in self.legs)

    @property
    def length_m(self): return sum(l.length_m for l in self.legs)

    def geometry(self) -> list[Pt]:
        out: list[Pt] = []
        for l in self.legs:
            for p in l.geom:
                if not out or out[-1] != p: out.append(p)

        return out

def snap(net: Network, p: Pt) -> Snap | None:
    r = net.nearest(p, config.MAX_SNAP_M, 1)
    if not r: return None
    d, e, i, t, q = r[0]
    return Snap(e, i, t, q, d)

def _partial(sn: Snap, to_a: bool) -> tuple[list[Pt], float]:
    g = sn.edge.geom
    pts = [sn.q] + (g[sn.i::-1] if to_a else g[sn.i + 1:])
    ln = sum(haversine(pts[k], pts[k + 1]) for k in range(len(pts) - 1))
    ratio = sn.edge.cost / sn.edge.len if sn.edge.len else 1.0
    return pts, ln * ratio

def _oriented(e, frm: int) -> list[Pt]:
    return e.geom if e.a == frm else e.geom[::-1]

LEG_SECONDS = 6.0       # the working time one leg may spend (searching, then looking for a break to jump); a failure never takes longer
clock = time.thread_time          # only this search's own work counts, not the time it waits while other routes are worked out beside it
EASY = 4_000            # nodes: a search longer than this reads the track a map cell at a time

def route_leg(net: Network, A: Snap, B: Snap, max_expand: int = 1_000_000, seconds: float = LEG_SECONDS, deadline: float | None = None) -> Leg:
    deadline = deadline or clock() + seconds
    ea, eb = A.edge, B.edge
    # same edge: go straight along it
    if ea.id == eb.id:
        cum = _cum(ea.geom)
        sa, sb = _s_of(ea.geom, cum, A.i, A.t), _s_of(ea.geom, cum, B.i, B.t)
        lo, hi = (A, B) if sa <= sb else (B, A)
        ok = net.allows(ea, toward_a=sa > sb)
        if ea.a == ea.b and sa != sb and net.allows(ea, toward_a=sa < sb) and (not ok or cum[-1] - abs(sb - sa) < abs(sb - sa)):          # a closed loop: the other way round, through its ends, is shorter (or the only way allowed)
            pts = [A.q] + (ea.geom[A.i::-1] + ea.geom[-2:B.i:-1] if sa < sb else ea.geom[A.i + 1:] + ea.geom[1:B.i + 1]) + [B.q]
            return Leg(True, _dedupe(pts), cum[-1] - abs(sb - sa))

        if not ok:          # a locked direction forbids going straight along it: the way round (if any) is searched below
            return _leg_round(net, A, B, max_expand, deadline)

        pts = [lo.q] + ea.geom[lo.i + 1:hi.i + 1] + [hi.q]
        if sa > sb: pts.reverse()
        ln = abs(sb - sa)
        return Leg(True, _dedupe(pts), ln)

    return _leg_round(net, A, B, max_expand, deadline)

def _leg_round(net: Network, A: Snap, B: Snap, max_expand: int, deadline: float) -> Leg:
    ea, eb = A.edge, B.edge
    starts = {}
    for to_a in (True, False):
        if not net.allows(ea, to_a):                    # leaving A toward the end a runs against a locked direction
            continue

        pts, c = _partial(A, to_a)
        n = ea.a if to_a else ea.b
        if n not in starts or c < starts[n][0]: starts[n] = (c, pts)

    goals = {}
    for to_a in (True, False):
        if not net.allows(eb, not to_a):                # arriving at B from the end a runs a -> b
            continue

        pts, c = _partial(B, to_a)
        n = eb.a if to_a else eb.b
        if n not in goals or c < goals[n][0]: goals[n] = (c, pts)

    straight = haversine(A.q, B.q)
    hint = ' (track kept to other operators may be in the way)' if net._shut else ' (a one-way or no-go track may be in the way)' if net._dir else ''
    if not starts or not goals: return Leg(False, [A.q, B.q], straight, 'a locked track direction leaves no way on or off this track' + hint)
    for k, margin in enumerate((max(1_500, straight * 0.5), max(8_000, straight * 1.5), max(60_000, straight * 3), None)):
        box = None if margin is None else pad_bbox(bbox_of([A.q, B.q]), margin)
        if k == 0:
            res = _astar(net, starts, goals, B.q, box, EASY, deadline)         # an easy leg is found almost at once, reading only what it needs
            if res: break
            continue

        if clock() > deadline: return Leg(False, [A.q, B.q], straight, 'routing took too long (track may be disconnected)' + hint)
        cut = [False]
        res = _astar(net, starts, goals, B.q, box, max_expand, deadline, cut)
        if not res and clock() > deadline:
            return Leg(False, [A.q, B.q], straight, 'routing took too long (track may be disconnected)' + hint)

        if res or not cut[0]: break          # found, or no track left out for being too far away: a wider search would find the same

    if not res:
        return Leg(False, [A.q, B.q], straight, 'no connected track between these waypoints (a break of more than 40 m, or no track there)' + hint)

    total, node_path, edge_path, first_n, last_n = res
    geom = starts[first_n][1][:]
    for eid, frm in edge_path: geom += _oriented(net.edge(eid), frm)[1:]
    geom += list(reversed(goals[last_n][1]))[1:]
    return Leg(True, _dedupe(geom), total)

GAP_M = 40.0        # the largest break in the track that a route will jump (the jump is reported)

CELL = 0.0006        # grid cell (about 50-65 m) for the closest-approach search; larger than GAP_M so 3x3 cells always cover it

def _explore(net: Network, starts: dict, target: Pt, budget: int, deadline: float):
    """Greedy walk outward from a snap, always continuing from the node closest to `target`: the (nodes, edge ids in the order reached) on this side."""
    heap = [(haversine(net.pos(n), target), n) for n in starts]
    heapq.heapify(heap)
    seen, edges, eseen = set(starts), [], set()
    while heap and len(seen) < budget and clock() < deadline:
        _, n = heapq.heappop(heap)
        if len(seen) > EASY // 2 and n > 0: net.store.load_around(n)
        for eid, other, _c in net.adjacent(n):
            if eid not in eseen:
                eseen.add(eid); edges.append(eid)

            if other not in seen:
                seen.add(other)
                heapq.heappush(heap, (haversine(net.pos(other), target), other))

    return seen, edges

def _cloud(net: Network, edges, cap: int = 4_000, step: float = 15.0) -> list:
    """Points along the first `cap` explored edges (every ~15 m): [(point, edge id)]. Those are the edges nearest the other side."""
    pts = []
    for k, eid in enumerate(edges):
        if k >= cap: break
        g = net.edge(eid).geom
        pts.append((g[0], eid))
        for a, b in zip(g, g[1:]):
            d = haversine(a, b)
            for s in range(1, int(d // step) + 1):
                t = s * step / d
                pts.append(((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t), eid))

            pts.append((b, eid))

    return pts

def find_gap(net: Network, A: Snap, B: Snap, deadline: float):
    """Closest approach between track reachable from A and from B -> (gap_m, snap A, snap B) or None"""
    sa, sb = {}, {}
    for to_a in (True, False):
        for sn, d in ((A, sa), (B, sb)):
            n = sn.edge.a if to_a else sn.edge.b
            d[n] = 0.0

    na, ea = _explore(net, sa, B.q, 8_000, deadline)
    nb, eb = _explore(net, sb, A.q, 8_000, deadline)
    if set(ea) & set(eb):
        return None                                  # they touch after all: the failure is not a break

    pa, pb = _cloud(net, [A.edge.id] + ea), _cloud(net, [B.edge.id] + eb)
    small, big, swap = (pa, pb, False) if len(pa) <= len(pb) else (pb, pa, True)
    grid: dict = {}
    for q, qe in big: grid.setdefault((int(q[0] / CELL), int(q[1] / CELL)), []).append((q, qe))
    kx = math.cos(math.radians(A.q[0])) * 111320.0
    best = None
    for n, (p, pe) in enumerate(small):
        if n % 2000 == 0 and clock() > deadline: break
        ci, cj = int(p[0] / CELL), int(p[1] / CELL)
        for di in (-1, 0, 1):
            for dj in (-1, 0, 1):
                for q, qe in grid.get((ci + di, cj + dj), ()):
                    d = math.hypot((p[0] - q[0]) * 111320.0, (p[1] - q[1]) * kx)
                    if d <= GAP_M and (best is None or d < best[0]): best = (d, p, pe, q, qe)

    if best is None: return None
    d, p, pe, q, qe = best
    if swap: p, pe, q, qe = q, qe, p, pe

    def snap_on(pt, eid):
        e = net.edge(eid); dd, i, t, qq = project_on_path(pt, e.geom)
        return Snap(e, i, t, qq, dd)

    return d, snap_on(p, pe), snap_on(q, qe)

class Stopped(Exception):
    """The user stopped the work this was part of"""

halt = threading.local()          # .check: raises Stopped once this thread's work is no longer wanted; asked before every leg

def route_robust(net: Network, A: Snap, B: Snap, depth: int = 2, deadline: float | None = None) -> Leg:
    """route_leg, but a break in the track of up to GAP_M is jumped with a straight link instead of failing."""
    if getattr(halt, 'check', None): halt.check()
    top = deadline is None; allow = LEG_SECONDS + haversine(A.q, B.q) / 300_000          # a cross-country leg has more track to read
    deadline = deadline or clock() + allow
    leg = route_leg(net, A, B, deadline=deadline if not top else clock() + allow * 0.55)
    if leg.ok or depth <= 0 or clock() > deadline: return leg
    gap = find_gap(net, A, B, deadline)
    if gap is None: return leg
    d, sa, sb = gap
    l1 = route_robust(net, A, sa, depth - 1, deadline)
    l2 = route_robust(net, sb, B, depth - 1, deadline) if l1.ok else l1
    if not (l1.ok and l2.ok): return leg
    geom = _dedupe(l1.geom + l2.geom)
    note = '; '.join(x for x in (l1.note, f'bridged a {d:.0f} m break in the track', l2.note) if x)
    return Leg(True, geom, l1.length_m + d + l2.length_m, '', note)

def _dedupe(pts):
    out = []
    for p in pts:
        if not out or out[-1] != p: out.append(p)

    return out

def _astar(net, starts, goals, target: Pt, box, max_expand, deadline=None, cut=None):
    """cut: [True] once track outside the box was left out"""
    pos, adjacent, ahead, inf = net.pos, net.adjacent_kept(), {}, float('inf')          # ahead: node -> how far it is from the target, -1 outside the box
    s, w, n_, e = box or (-90.0, -inf, 90.0, inf)

    def h(n):
        v = ahead.get(n)
        if v is None:
            p = pos(n); v = ahead[n] = haversine(p, target) if s <= p[0] <= n_ and w <= p[1] <= e else -1.0
        return v

    g = {}
    prev = {}
    heap = []
    for n, (c, _) in starts.items():
        g[n] = c; prev[n] = None
        heapq.heappush(heap, (c + haversine(pos(n), target), c, n))

    best, best_goal = float('inf'), None
    expanded = 0
    done = set()
    while heap:
        f, gc, n = heapq.heappop(heap)
        if f >= best: break
        if n in done or gc > g.get(n, float('inf')): continue
        done.add(n)
        if n in goals and gc + goals[n][0] < best: best, best_goal = gc + goals[n][0], n
        expanded += 1
        if expanded > max_expand or (deadline and expanded % 1024 == 0 and clock() > deadline): return None
        if expanded > EASY and n > 0: net.store.load_around(n)
        for eid, other, cost in adjacent(n):
            ng = gc + cost
            if ng < g.get(other, inf):
                hv = ahead.get(other)
                if hv is None: hv = h(other)
                if hv < 0:
                    if cut is not None: cut[0] = True
                    continue

                g[other] = ng
                prev[other] = (n, eid)
                heapq.heappush(heap, (ng + hv, ng, other))

    if best_goal is None: return None
    path = []
    n = best_goal
    while prev[n] is not None:
        p, eid = prev[n]
        path.append((eid, p))
        n = p

    path.reverse()
    return best, None, path, n, best_goal

LEGS_KEPT = 20_000

def cached_leg(net: Network, p: Pt, q: Pt, a: Snap, b: Snap) -> Leg:
    """The leg from p to q, kept with its network (an edit to the track makes a new network): a stop added to a route, or a platform moved, routes only the legs it changed"""
    memo = net.__dict__.setdefault('_leg_memo', {}); k = (p, q); leg = memo.get(k)
    if leg is None:
        busy = net.__dict__.setdefault('_leg_busy', {}); mine = busy.setdefault(k, threading.Lock())
        with mine:                                                       # the page and the save ask for the same leg at once: it is searched for once
            leg = memo.get(k)
            if leg is None:
                leg = route_robust(net, a, b)
                if leg.ok or 'too long' not in (leg.error or ''):              # a search that ran out of time is tried again next time
                    if len(memo) >= LEGS_KEPT: memo.clear()
                    memo[k] = leg

        busy.pop(k, None)

    return leg

def route(net: Network, waypoints: list[Pt], clean: set = frozenset()) -> Route:
    """clean: the points whose legs are to do without reversals where they can (TrackProject.clean_points)"""
    r = Route()
    snaps = []
    for w in waypoints:
        s = snap(net, tuple(w))
        snaps.append(s)

    for k in range(len(snaps) - 1):
        a, b = snaps[k], snaps[k + 1]
        if a is None or b is None:
            r.legs.append(Leg(False, [tuple(waypoints[k]), tuple(waypoints[k + 1])],
                              haversine(tuple(waypoints[k]), tuple(waypoints[k + 1])),
                              f"{'both ends are' if a is b else 'its start is' if a is None else 'its end is'} not near any track"))
        else:
            p, q = tuple(waypoints[k]), tuple(waypoints[k + 1]); r.legs.append((clean_leg if p in clean or q in clean else cached_leg)(net, p, q, a, b))

    return r

# Ways in without reversing
DETOUR_M = 2_000.0          # a way with fewer reversals may be this much longer; past that it runs round a loop and in from the far end

def heading(a: Pt, b: Pt) -> tuple[float, float]: return (b[1] - a[1]) * math.cos(math.radians(a[0])), b[0] - a[0]          # (east, north)

def against(u, v) -> bool: return u[0] * v[0] + u[1] * v[1] < 0

def reversals(geom: list[Pt]) -> int:
    """How many times a train along this path stops and backs up"""
    way = [heading(a, b) for a, b in zip(geom, geom[1:])]
    return sum(against(u, v) for u, v in zip(way, way[1:]))

def _way(g: list[Pt], metres: float = 8.0) -> tuple[float, float]:
    """The way a path sets out, over its first metres"""
    return heading(g[0], next((p for p in g[1:] if haversine(g[0], p) >= metres), g[-1]))

def _island(net: Network, s: Snap, most: int = 8_000):
    """The ends of all the track that joins the track s is on, when that is no more than `most` (a metro that never meets the railway beside it); else None"""
    memo = net.__dict__.setdefault('_islands', {}); n = s.edge.a
    if n not in memo:
        adjacent, seen, todo = net.adjacent_kept(), {s.edge.a, s.edge.b}, [s.edge.a, s.edge.b]
        while todo and len(seen) <= most:
            for _e, other, _c in adjacent(todo.pop()):
                if other not in seen: seen.add(other); todo.append(other)

        memo[n] = None if todo else seen

    return memo[n]

def _apart(net: Network, a: Snap, b: Snap) -> bool:
    return any((near := _island(net, s)) is not None and o.edge.a not in near and o.edge.b not in near for s, o in ((a, b), (b, a)))

def clean_leg(net: Network, p: Pt, q: Pt, a: Snap, b: Snap, whole: bool = False) -> Leg:
    """cached_leg, or a way with fewer reversals where there is one no more than DETOUR_M longer. A reversal there is no such way round stays: some trains do back in or out. whole: no break in the track is jumped (looking for one takes seconds)"""
    if getattr(halt, 'check', None): halt.check()
    if whole and _apart(net, a, b): return Leg(False, [p, q], haversine(p, q), 'no connected track')
    leg = net.__dict__.get('_leg_memo', {}).get((p, q)) or (route_leg(net, a, b) if whole else cached_leg(net, p, q, a, b)); memo = net.__dict__.setdefault('_clean_memo', {})
    if not leg.ok or leg.note or not (n := reversals(leg.geom)): return leg
    if (p, q) not in memo:
        if len(memo) >= LEGS_KEPT: memo.clear()
        memo[p, q] = _fewer_reversals(net, a, b, leg, n) or leg

    return memo[p, q]

def _fewer_reversals(net: Network, A: Snap, B: Snap, leg: Leg, n: int, most: int = 60_000) -> Leg | None:
    limit, turns = leg.length_m + DETOUR_M, min(n - 1, 2)
    adjacent, ahead, ways = net.adjacent_kept(), {}, net.__dict__.setdefault('_ways', {})
    def left(node):
        if node not in ahead: ahead[node] = haversine(net.pos(node), B.q)
        return ahead[node]

    def way(e, at_a):          # the way edge e sets out from its end a / b
        if (e.id, at_a) not in ways: ways[e.id, at_a] = _way(e.geom if at_a else e.geom[::-1])
        return ways[e.id, at_a]

    heap, prev, k, found = [], {}, 0, {}          # a state: (edge, toward its end a, reversals so far); found: by reversals, (metres, the state it came by, the last stretch)
    def push(d, e, to_a, t, came, pts):
        nonlocal k
        f = d + left(e.a if to_a else e.b)
        if f <= limit: k += 1; heapq.heappush(heap, (f, k, d, (e.id, to_a, t), came, pts))

    for to_a in (True, False):
        if net.allows(A.edge, to_a): pts, d = _partial(A, to_a); push(d, A.edge, to_a, 0, None, pts)

    ends = {}
    for to_a in (True, False):          # into B's edge from its end a (to_a), or its end b
        if net.allows(B.edge, not to_a): pts, d = _partial(B, to_a); ends[to_a] = d, pts[::-1]

    while heap and most:
        _f, _k, d, state, came, pts = heapq.heappop(heap); eid, to_a, t = state
        if any((eid, to_a, x) in prev for x in range(t + 1)) or any(x in found for x in range(t + 1)): continue
        prev[state] = came, pts; most -= 1; e = net.edge(eid); node = e.a if to_a else e.b; w = way(e, to_a)          # back the way it came
        for eid2, _other, cost in adjacent(node):
            e2 = net.edge(eid2)
            for at_a in (True, False):
                if (e2.a if at_a else e2.b) != node or eid2 == eid and at_a == to_a or not net.allows(e2, not at_a): continue
                v = way(e2, at_a); t2 = t + (v[0] * w[0] + v[1] * w[1] > 0)
                if t2 > turns: continue
                if eid2 == B.edge.id and at_a in ends:
                    dd = d + ends[at_a][0]
                    if dd <= limit and dd < found.get(t2, (math.inf,))[0]: found[t2] = dd, state, ends[at_a][1]

                if (eid2, not at_a, t2) not in prev: push(d + cost, e2, not at_a, t2, state, None)

    for t in sorted(found):
        d, state, last = found[t]; parts = [last]
        while state: (eid, to_a), (state, pts) = state[:2], prev[state]; parts.append(pts or (net.edge(eid).geom[::-1] if to_a else net.edge(eid).geom))
        geom = _dedupe([q for pts in reversed(parts) for q in pts])
        if reversals(geom) < n: return Leg(True, geom, d)

    return None
