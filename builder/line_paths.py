"""Makes the traced lines light enough for a phone: every route runs over the same few thousand kilometers of track again and again (out and back, and once for each pattern), so the track is simplified once for all of them and each line is drawn along it once"""

from __future__ import annotations

import hashlib
import math
from itertools import chain
import numpy as np
from core import geo
from core.geo import simplify
from core.kept import data_print, kept

WEB_STEP = 5              # points are kept to this many millionths of a degree (under 40 cm off)
WEB_SIMPLIFY_M = 1.0      # how far the track shown may be from the track traced: under a pixel until zoomed right in
CLEAR_M = 1200.0          # and further, until it is this far from any place its line turns round or parts from itself, where a loose end would show
CLEAR_MOST_M = 12000.0    # but no further than this
OVERLAP_M = 2500.0        # a stretch drawn on its own runs this far on along the track its line already has, so the lanes at its ends match

JOIN_M = 1.0              # tracks traced separately this close to each other are one: they share their points, so a crossover meets the track it joins exactly
LINK_M = (2.5, 25.0, 160.0)          # a crossover joins two tracks of one line this far apart (least, most), and is no longer than this
LEAVE_M = 25.0
THROAT_M = 300.0

Spot = tuple[int, int]
Path = list[Spot]

_ARRAYS: dict[int, tuple[list, np.ndarray]] = {}
def path_array(pl: list) -> np.ndarray:
    """A path as an array, made once for the whole build (several steps need it). The path must not be changed afterwards"""
    got = _ARRAYS.get(id(pl))
    if not got: got = _ARRAYS[id(pl)] = pl, np.fromiter(chain.from_iterable(pl), dtype=float, count=2 * len(pl)).reshape(-1, 2)          # (with the path itself, so that its id stays its own)
    return got[1]

def _grid(pl) -> Path:
    at = np.rint(path_array(pl) * 1e6 / WEB_STEP).astype(np.int64)
    new = np.ones(len(at), dtype=bool); new[1:] = (at[1:] != at[:-1]).any(1)
    out: Path = list(map(tuple, at[new].tolist()))
    return out if len(out) > 1 else out * 2

def _degrees(pl: Path) -> list[list[float]]: return [[a * WEB_STEP / 1e6, b * WEB_STEP / 1e6] for a, b in pl]

def _forks(all_paths: list[Path]) -> set[Spot]:
    """The points every route must keep: where routes part, start, end or turn round"""
    beside: dict[Spot, tuple] = {}
    forks: set[Spot] = {p for pl in all_paths for p in (pl[0], pl[-1])}
    through: set[tuple[Spot, Spot, Spot]] = set()          # the same track again and again: each step of it is looked at once
    for pl in all_paths: through.update(zip(pl, pl[1:], pl[2:]))
    for a, p, b in through:
        if a == b: forks.add(p); continue
        near = (a, b) if a < b else (b, a)
        if beside.setdefault(p, near) != near: forks.add(p)

    return forks

def _simplified(all_paths: list[Path], tol_m: float) -> list[Path]:
    """Each stretch between two forks simplified once, so routes sharing track still share every point of it"""
    forks, done = _forks(all_paths), {}
    out = []
    for pl in all_paths:
        new, at = [pl[0]], 0
        for i in range(1, len(pl)):
            if pl[i] not in forks: continue
            run = tuple(pl[at:i + 1]); at = i
            back = run[::-1] < run; key = run[::-1] if back else run
            if key not in done:
                keep = simplify([(a * WEB_STEP / 1e6, b * WEB_STEP / 1e6) for a, b in key], tol_m)
                done[key] = _grid(keep)

            new += (done[key][::-1] if back else done[key])[1:]

        out.append(new)

    return out

def _pairs_near(points: np.ndarray, spots: np.ndarray, cell: float) -> tuple[np.ndarray, np.ndarray]:
    """(which point, which spot) for every spot in a point's cell of the ground or one beside it"""
    key = lambda c: c[:, 0] * (1 << 31) + c[:, 1]
    at = np.floor(spots / cell).astype(np.int64)
    keys = key(at); order = np.argsort(keys, kind='stable'); keys = keys[order]
    own = np.floor(points / cell).astype(np.int64)
    a, b = [], []
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            k = key(own + (dx, dy))
            lo, hi = np.searchsorted(keys, k, 'left'), np.searchsorted(keys, k, 'right')
            n = hi - lo
            a.append(np.repeat(np.arange(len(points)), n))
            b.append(order[np.repeat(hi - np.cumsum(n), n) + np.arange(n.sum())])

    return np.concatenate(a), np.concatenate(b)

def _joined(paths: list[Path]) -> list[Path]:
    """The same paths, each running through the points of any other that lies on it (within JOIN_M)"""
    sizes = np.array([len(pl) for pl in paths])
    flat = np.fromiter(chain.from_iterable(chain.from_iterable(paths)), dtype=np.int64).reshape(-1, 2)
    codes, at = np.unique(flat[:, 0] * (1 << 32) + flat[:, 1], return_inverse=True)          # every point once, and which of them each path runs through
    lng = (codes + (1 << 31)) % (1 << 32) - (1 << 31)
    grid = np.column_stack(((codes - lng) >> 32, lng)).astype(float)
    k = WEB_STEP / 1e6 * 111320.0
    band = np.round(grid[:, 0] * WEB_STEP / 1e6)          # the width of a degree taken per whole degree of latitude: as good as exact over a meter
    ground = lambda i, b: np.column_stack((grid[i, 0] * k, grid[i, 1] * k * np.cos(np.radians(b))))
    xy = ground(slice(None), band)

    a, b = _pairs_near(xy, xy, 2.0)
    keep = (a > b) & (np.hypot(*(xy[a] - xy[b]).T) <= JOIN_M)
    same = np.arange(len(codes))
    for a, b in sorted(zip(a[keep].tolist(), b[keep].tolist())):
        if same[a] == a and same[b] == b: same[a] = b
    at = same[at.ravel()]
    live = np.flatnonzero(same == np.arange(len(codes)))

    a, b = at[:-1], at[1:]
    edges, edge_at = np.unique(np.minimum(a, b) * len(codes) + np.maximum(a, b), return_inverse=True)
    lo, hi = edges // len(codes), edges % len(codes)
    A, B = xy[lo], ground(hi, band[lo])
    long = np.hypot(*(B - A).T)
    ok = (lo != hi) & (long < 100_000.0)          # (also from the end of one path to the start of the next: no harm, nothing is put in there)
    n = np.where(ok, np.maximum(1, np.ceil(long / 20.0)), 0).astype(int)
    which = np.repeat(np.arange(len(edges)), n)
    t = (np.arange(len(which)) - np.repeat(np.cumsum(n) - n, n) + 0.5) / n[which]
    p, e = _pairs_near(xy[live], A[which] + (B - A)[which] * t[:, None], 25.0)
    p, e = live[p], which[e]
    d = B[e] - A[e]; q = ground(p, band[lo[e]]) - A[e]
    along = (q * d).sum(1) / long[e]; off = np.abs(q[:, 0] * d[:, 1] - q[:, 1] * d[:, 0]) / long[e]
    hit = np.flatnonzero((off <= JOIN_M) & (along > JOIN_M) & (along < long[e] - JOIN_M))
    more: dict[int, list[int]] = {}
    for i in hit[np.lexsort((along[hit], e[hit]))]:
        got = more.setdefault(int(e[i]), [])
        if not got or got[-1] != p[i]: got.append(int(p[i]))

    spots = [(int(x), int(y)) for x, y in grid]
    fuller = np.zeros(len(edges), dtype=bool); fuller[list(more)] = True
    out, start = [], 0
    for size in sizes.tolist():
        own = at[start:start + size]; new: list[int] = []; done = 0
        for i in np.flatnonzero(fuller[edge_at[start:start + size - 1]]).tolist():          # the steps with a point to put in
            new += own[done:i + 1].tolist(); done = i + 1
            put = more[int(edge_at[start + i])]
            new += put if own[i] < own[i + 1] else put[::-1]
        new += own[done:].tolist(); start += size
        pl = [spots[i] for i, last in zip(new, [None] + new) if i != last]
        out.append(pl if len(pl) > 1 else pl * 2)

    return out

def _crossovers(paths: list[Path]) -> list[tuple[Spot, Spot, float]]:
    """The crossovers between a line's own tracks -> [(from, to, how far apart the tracks are in meters)]"""
    beside: dict[Spot, set[Spot]] = {}
    steps: dict[tuple[Spot, Spot], None] = {}          # each once, in the order they come
    for pl in paths: steps.update(dict.fromkeys(zip(pl, pl[1:])))
    for a, b in steps:
        if a != b: beside.setdefault(a, set()).add(b); beside.setdefault(b, set()).add(a)

    def way(a: Spot, b: Spot) -> tuple[float, float]:
        x, y = (b[1] - a[1]) * math.cos(math.radians(a[0] * WEB_STEP / 1e6)), b[0] - a[0]
        l = math.hypot(x, y) or 1.0
        return x / l, y / l

    def off(p: Spot, q: Spot) -> tuple[float, float]:          # which way the track leaves p by its neighbor q, over its first LEAVE_M: a crossover starts out almost along the track
        last, at, gone = p, q, _meters(p, q)
        while gone < LEAVE_M and len(beside[at]) == 2:
            last, at = at, next(n for n in beside[at] if n != last); gone += _meters(last, at)
        return way(p, at)

    def track(p: Spot, but: Spot) -> tuple[float, float] | None:          # which way the track runs straight on through p; None if the straightest way through takes the neighbor but
        ways = [(off(p, q), q) for q in beside[p]]
        turn, u, a, b = min((u[0] * v[0] + u[1] * v[1], u, a, b) for i, (u, a) in enumerate(ways) for v, b in ways[:i])
        return u if turn < -0.9 and but not in (a, b) else None

    out = []
    for a in (p for p, q in beside.items() if len(q) > 2):
        for b in beside[a]:
            last, at, gone = a, b, _meters(a, b)
            while len(beside[at]) == 2 and gone <= LINK_M[2]:
                step = next(q for q in beside[at] if q != last)
                last, at = at, step; gone += _meters(last, at)
            if gone > LINK_M[2] or len(beside[at]) < 3 or at <= a: continue          # (each once, from its lesser end)
            u, v = track(a, b), track(at, last)
            if not u or not v or abs(u[0] * v[0] + u[1] * v[1]) < 0.94: continue
            d, w = _meters(a, at), way(a, at)
            apart = d * abs(w[0] * u[1] - w[1] * u[0])
            if LINK_M[0] <= apart <= LINK_M[1] and gone > 2 * apart: out.append((a, at, round(apart, 1)))

    return out

def _meters(a: Spot, b: Spot) -> float:
    k = WEB_STEP / 1e6 * 111320.0
    return math.hypot((a[0] - b[0]) * k, (a[1] - b[1]) * k * math.cos(math.radians(a[0] * WEB_STEP / 1e6)))

def _onward(pl: Path, i: int, way: int, turns: set[int], busy: set[Spot], overlap_m: float) -> int:
    """Where a stretch that ends at point i is cut: on along the track its line already has, to a plain bit of it; or where the line ends or turns round, if that comes first"""
    last, gone, clear = (0 if way < 0 else len(pl) - 1), 0.0, 0.0
    while i != last and i not in turns and gone < CLEAR_MOST_M and (gone < overlap_m or clear < 2 * CLEAR_M):
        step = _meters(pl[i], pl[i + way]); i += way
        gone += step; clear = 0.0 if pl[i] in busy else clear + step

    if i == last or i in turns or gone >= CLEAR_MOST_M: return i
    back = 0.0          # halfway along the clear stretch
    while back < CLEAR_M: back += _meters(pl[i], pl[i - way]); i -= way
    return i

def _once(paths: list[Path], overlap_m: float) -> list[tuple[Path, int]]:
    """A line's paths with the track already drawn left out -> [(stretch, 1 if its start is a cut + 2 if its end is)]"""
    seen: set[tuple[Spot, Spot]] = set()
    busy = _forks(paths)
    out: list[tuple[Path, int]] = []
    for pl in sorted(paths, key=len, reverse=True):          # the fullest run first, whole
        last = len(pl) - 1
        fresh = []
        for a, b in zip(pl, pl[1:]):
            e = (a, b) if a < b else (b, a)
            fresh.append(e not in seen); seen.add(e)

        turns = {i for i, (a, b) in enumerate(zip(pl, pl[2:]), 1) if a == b}          # the line turns round here: a true end
        spans: list[list[int]] = []
        i = 0
        while i < last:
            if not fresh[i]: i += 1; continue
            j = i
            while j < last and fresh[j]: j += 1
            a, b = _onward(pl, i, -1, turns, busy, overlap_m), _onward(pl, j, 1, turns, busy, overlap_m)
            if spans and a <= spans[-1][1]: spans[-1][1] = max(b, spans[-1][1])
            else: spans.append([a, b])
            i = j

        out += [(pl[a:b + 1], (a > 0 and a not in turns) + 2 * (b < last and b not in turns)) for a, b in spans]

    return out          # the fullest first: a line's lanes are worked out from its first path, and the others join it

def lighten(registries: list[list[dict]]) -> None:
    """Every line's Geometry in place, as _lightened makes it: worked out again only when a traced route (or this code) has changed"""
    lines = [e['Geometry'] for reg in registries for e in reg]
    code = [open(f, 'rb').read() for f in (__file__, geo.__file__)]
    def make(): _lightened([{'Geometry': g} for g in lines]); return lines
    looks = [[hashlib.sha1(path_array(pl)).hexdigest() for pl in g['Coords']] for g in lines]
    for g, new in zip(lines, kept('lines', data_print([code, np.__version__, looks]), make)):
        if new is not g: g.clear(); g.update(new)

def _lightened(lines: list[dict]) -> None:
    """Every line's Geometry in place: Coords, its track once over; Cut, which ends of each are only cuts; Runs, its routes from end to end (for trips), where those differ; Links, its crossovers"""
    whole: dict[tuple[Spot, ...], int] = {}          # many routes are the same path (on both maps, or there and back): each is worked out once
    use: list[tuple[int, bool]] = []
    known: dict[int, tuple[int, bool]] = {}          # (a path both maps have is often the very same list)
    for e in lines:
        for pl in e['Geometry']['Coords']:
            if id(pl) not in known:
                run = tuple(_grid(pl)); back = run[-1] < run[0] or run[-1] == run[0] and run[-2] < run[1]
                known[id(pl)] = whole.setdefault(run[::-1] if back else run, len(whole)), back
            use.append(known[id(pl)])

    paths = _simplified(_joined(list(whole)), WEB_SIMPLIFY_M)
    it = iter(use)
    links, done = [], {}
    for e in lines:
        own = [next(it) for _ in e['Geometry']['Coords']]
        runs = [paths[i][::-1] if back else paths[i] for i, back in own]
        first: dict[int, int] = {}
        for at, (i, _) in enumerate(own): first.setdefault(i, at)          # a path run again, or back over itself, adds nothing
        key = tuple(own[at] for at in first.values())
        if key not in done:
            once = [runs[at] for at in first.values()]
            done[key] = _once(once, OVERLAP_M), _crossovers(once)
        parts, crossing = done[key]
        links.append((e, crossing))
        e['Geometry']['Coords'] = [_degrees(pl) for pl, _ in parts]
        if [pl for pl, _ in parts] != runs: e['Geometry'] |= {'Cut': [cut for _, cut in parts], 'Runs': [_degrees(pl) for pl in runs]}

    every = sorted({(a, b) for _, ks in links for a, b, _ in ks})          # any with more than two others by it, whichever lines', is in a big station's throat, whose tracks are made of them: those stay
    lone = {(a, b) for a, b in every if sum(_meters(a, o) < THROAT_M for o, _ in every) <= 3}
    for e, ks in links:
        if ks := [[*_degrees([a, b]), apart] for a, b, apart in ks if (a, b) in lone]: e['Geometry']['Links'] = ks
