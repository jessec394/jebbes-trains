"""Plain geometry on (lat, lon) points, in metres. Shared by the website build and the tracer; numpy only makes it faster."""
from __future__ import annotations
import math

try: import numpy as np
except ImportError: np = None

VECTOR_MIN = 100          # stretches shorter than this are quicker without numpy

R = 6371008.8
Pt = tuple[float, float]  # (lat, lon)

_rad, _sin, _cos, _asin, _sqrt = math.radians, math.sin, math.cos, math.asin, math.sqrt          # looked up once: this runs millions of times

def haversine(a: Pt, b: Pt) -> float:
    la1, la2 = _rad(a[0]), _rad(b[0])
    h = _sin((la2 - la1) / 2) ** 2 + _cos(la1) * _cos(la2) * _sin((_rad(b[1]) - _rad(a[1])) / 2) ** 2
    return 2 * R * _asin(min(1.0, _sqrt(h)))

def path_length(pts: list[Pt]) -> float:
    return sum(haversine(pts[i], pts[i + 1]) for i in range(len(pts) - 1))

def _xy(p: Pt, lat0: float) -> tuple[float, float]:
    return (math.radians(p[1]) * R * math.cos(math.radians(lat0)), math.radians(p[0]) * R)

def project_on_segment(p: Pt, a: Pt, b: Pt) -> tuple[float, float, Pt]:
    """-> (distance_m, t in [0,1], nearest point) using a local flat projection."""
    lat0 = p[0]
    px, py = _xy(p, lat0); ax, ay = _xy(a, lat0); bx, by = _xy(b, lat0)
    dx, dy = bx - ax, by - ay
    L2 = dx * dx + dy * dy
    t = 0.0 if L2 == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / L2))
    q = (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
    return math.hypot(px - (ax + dx * t), py - (ay + dy * t)), t, q

def project_on_path(p: Pt, pts: list[Pt]) -> tuple[float, int, float, Pt]:
    """-> (distance_m, segment index, t within segment, nearest point); same results as project_on_segment over every segment"""
    c = math.cos(math.radians(p[0]))
    px, py = math.radians(p[1]) * R * c, math.radians(p[0]) * R
    xy = [(math.radians(a[1]) * R * c, math.radians(a[0]) * R) for a in pts]
    best, bd = (float('inf'), 0, 0.0, pts[0]), float('inf')
    for i in range(len(pts) - 1):
        (ax, ay), (bx, by) = xy[i], xy[i + 1]
        gx = max(min(ax, bx) - px, px - max(ax, bx), 0.0)        # distance to the segment's box: a lower bound, so far segments are skipped
        gy = max(min(ay, by) - py, py - max(ay, by), 0.0)
        if gx > bd + 1e-6 or gy > bd + 1e-6 or math.hypot(gx, gy) > bd + 1e-6: continue
        dx, dy = bx - ax, by - ay
        L2 = dx * dx + dy * dy
        t = 0.0 if L2 == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / L2))
        d = math.hypot(px - (ax + dx * t), py - (ay + dy * t))
        if d < bd:
            a, b = pts[i], pts[i + 1]
            bd, best = d, (d, i, t, (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))

    return best

def bbox_of(pts: list[Pt]) -> tuple[float, float, float, float]:
    lats = [p[0] for p in pts]; lons = [p[1] for p in pts]
    return min(lats), min(lons), max(lats), max(lons)

def pad_bbox(b, meters: float):
    dlat = meters / 111320.0
    dlon = meters / (111320.0 * max(0.05, math.cos(math.radians((b[0] + b[2]) / 2))))
    return b[0] - dlat, b[1] - dlon, b[2] + dlat, b[3] + dlon

def simplify(pts: list[Pt], tol_m: float, memo: dict | None = None) -> list[Pt]:
    """Iterative Douglas-Peucker. memo: kept from one path to the next when they are the same for most of their way"""
    n = len(pts)
    if n < 3 or tol_m <= 0: return list(pts)
    keep = [False] * n
    keep[0] = keep[-1] = True
    X = [math.radians(p[1]) * R for p in pts]; Y = [math.radians(p[0]) * R for p in pts]; C = [math.cos(math.radians(p[0])) for p in pts]          # project_on_segment's own flat projection, worked out once per point
    hypot = math.hypot
    big = np is not None and n > VECTOR_MIN
    if big: aX, aY, aC = np.array(X), np.array(Y), np.array(C)
    if memo is not None:
        S = [0]
        for p in pts: S.append(S[-1] + hash((p[0], p[1])))

    stack = [(0, n - 1)]
    while stack:
        s, e = stack.pop()
        if e <= s + 1: continue
        if memo is not None and e - s > 20:          # the same stretch as in a path before: the same answer
            hit = memo.get((S[e + 1] - S[s], e - s, pts[s], pts[e]))
            if hit:
                if hit[0] > tol_m: idx = s + hit[1]; keep[idx] = True; stack += [(s, idx), (idx, e)]
                continue

        dmax, idx = -1.0, -1
        xs, ys, xe, ye = X[s], Y[s], X[e], Y[e]
        among = range(s + 1, e)
        if big and e - s > VECTOR_MIN:          # numpy finds the few that could be farthest; the loop below decides between them
            c = aC[s + 1:e]; ax = xs * c; ox, oy = aX[s + 1:e] * c - ax, aY[s + 1:e] - ys
            dx, dy = xe * c - ax, ye - ys; L2 = dx * dx + dy * dy
            t = np.clip((ox * dx + oy * dy) / np.where(L2 == 0, 1.0, L2), 0.0, 1.0)
            d = np.hypot(ox - dx * t, oy - dy * t)
            among = (np.nonzero(d >= d.max() - 1e-6)[0] + s + 1).tolist()

        dy = ye - ys; dy2 = dy * dy
        for i in among:
            c = C[i]; px, py, ax = X[i] * c, Y[i], xs * c
            dx = xe * c - ax; L2 = dx * dx + dy2
            t = ((px - ax) * dx + (py - ys) * dy) / L2 if L2 else 0.0
            if t < 0.0: t = 0.0
            elif t > 1.0: t = 1.0
            d = hypot(px - (ax + dx * t), py - (ys + dy * t))
            if d > dmax: dmax, idx = d, i

        if memo is not None and e - s > 20: memo[(S[e + 1] - S[s], e - s, pts[s], pts[e])] = (dmax, idx - s)
        if dmax > tol_m:
            keep[idx] = True
            stack += [(s, idx), (idx, e)]

    return [p for p, k in zip(pts, keep) if k]

def densify(pts: list[Pt], step_m: float) -> list[Pt]:
    out = [pts[0]]
    for a, b in zip(pts, pts[1:]):
        n = max(1, math.ceil(haversine(a, b) / step_m))
        out += [(a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n) for k in range(1, n + 1)]

    return out

def novel_runs(path: list[Pt], reference: list[Pt], tol_m: float = 7.0, min_run_m: float = 25.0, memo: dict | None = None) -> list[list[Pt]]:
    """Parts of path not lying on reference, each joined to its neighbouring covered point. memo: kept from one pair of paths to the next when they are the same for most of their way"""
    dense = densify(path, 10.0)
    if memo is not None and np is not None and len(path) > 1 and len(reference) > 1: return _runs(dense, _covered_again(dense, reference, tol_m, memo), min_run_m)
    if np is not None and len(path) > 1 and len(reference) > 1: return _runs(dense, _covered(dense, reference, tol_m), min_run_m)
    ref = densify(reference, tol_m * 0.7)
    min_cos = max(0.05, math.cos(math.radians(max(abs(p[0]) for p in ref))))
    dlat = tol_m / 111320.0
    dlon = dlat / min_cos
    grid: dict[tuple[int, int], list] = {}
    for p in ref:
        la = math.radians(p[0]); grid.setdefault((int(p[0] // dlat), int(p[1] // dlon)), []).append((la, math.radians(p[1]), math.cos(la)))          # haversine's terms, worked out once per point

    def covered(p: Pt) -> bool:
        ci, cj = int(p[0] // dlat), int(p[1] // dlon)
        la1, lo1 = math.radians(p[0]), math.radians(p[1]); c1 = math.cos(la1)
        for i in (ci - 1, ci, ci + 1):
            for j in (cj - 1, cj, cj + 1):
                for la2, lo2, c2 in grid.get((i, j), ()):
                    h = math.sin((la2 - la1) / 2) ** 2 + c1 * c2 * math.sin((lo2 - lo1) / 2) ** 2
                    if 2 * R * math.asin(min(1.0, math.sqrt(h))) <= tol_m: return True

        return False

    return _runs(dense, [covered(p) for p in dense], min_run_m)

def _covered_again(dense: list[Pt], reference: list[Pt], tol_m: float, memo: dict) -> list:
    """_covered, worked out only where the reference differs from the one before, or for points not asked about then"""
    segs = list(zip(reference, reference[1:])); now = set(segs); was = memo.get('segs')
    if was is None: flags = _covered(dense, reference, tol_m)
    else:
        C = 0.01; pad = tol_m / 111320.0 * 20          # cells of about 1 km; pad: well over tol_m, also far north
        def cells(a, b):
            for i in range(math.floor((min(a[0], b[0]) - pad) / C), math.floor((max(a[0], b[0]) + pad) / C) + 1):
                for j in range(math.floor((min(a[1], b[1]) - pad) / C), math.floor((max(a[1], b[1]) + pad) / C) + 1): yield i, j

        new = {c for s in now ^ was for c in cells(*s)}; old = memo['flags']; at = lambda p: (math.floor(p[0] / C), math.floor(p[1] / C))
        flags = [None if at(p) in new else old.get(p) for p in dense]; todo = [i for i, f in enumerate(flags) if f is None]
        for i in todo: flags[i] = False
        if todo:
            pts = [dense[i] for i in todo]; near = set(map(at, pts)); run: list[Pt] = []
            for a, b in [*segs, (None, None)]:          # the stretches of the reference close to them
                if a is not None and any(c in near for c in cells(a, b)): run = run or [a]; run.append(b)
                elif run:
                    for i, f in zip(todo, _covered(pts, run, tol_m)): flags[i] = flags[i] or f
                    run = []

    memo.update(segs=now, flags=dict(zip(dense, flags)))
    return flags

def _covered(dense: list[Pt], reference: list[Pt], tol_m: float):
    """Which points of dense lie within tol_m of reference (put points every 0.7 tol_m along it): the same test as in novel_runs, all points at once"""
    a = np.asarray([(p[0], p[1]) for p in reference], float); la, lo = np.radians(a[:, 0]), np.radians(a[:, 1]); c = np.cos(la)
    h = np.sin(np.diff(la) / 2) ** 2 + c[:-1] * c[1:] * np.sin(np.diff(lo) / 2) ** 2
    n = np.maximum(1, np.ceil(2 * R * np.arcsin(np.minimum(1.0, np.sqrt(h))) / (tol_m * 0.7))).astype(np.int64)
    seg = np.repeat(np.arange(len(n)), n); k = np.arange(len(seg)) - np.repeat(np.cumsum(n) - n, n) + 1
    ref = np.vstack([a[:1], a[seg] + (a[seg + 1] - a[seg]) * (k / n[seg])[:, None]])
    dlat = tol_m / 111320.0; dlon = dlat / max(0.05, math.cos(math.radians(float(np.abs(ref[:, 0]).max()))))
    cell = lambda q: (np.floor_divide(q[:, 0], dlat).astype(np.int64), np.floor_divide(q[:, 1], dlon).astype(np.int64))
    ri, rj = cell(ref); W = 1 << 31; code = ri * W + rj; order = np.argsort(code, kind='stable'); code = code[order]
    d = np.asarray([(p[0], p[1]) for p in dense], float); di, dj = cell(d); on = np.zeros(len(d), bool)
    rla, rlo = np.radians(ref[order, 0]), np.radians(ref[order, 1]); rc = np.cos(rla); dla, dlo = np.radians(d[:, 0]), np.radians(d[:, 1]); dc = np.cos(dla)
    for i in (-1, 0, 1):                                 # the three cells of a row lie next to each other in the sorted codes
        s = np.searchsorted(code, (di + i) * W + dj - 1, 'left'); e = np.searchsorted(code, (di + i) * W + dj + 1, 'right')
        m = e - s; at = np.repeat(np.arange(len(d)), m)
        if not len(at): continue
        r = np.arange(len(at)) - np.repeat(np.cumsum(m) - m, m) + s[at]
        h = np.sin((rla[r] - dla[at]) / 2) ** 2 + dc[at] * rc[r] * np.sin((rlo[r] - dlo[at]) / 2) ** 2
        on[at[2 * R * np.arcsin(np.minimum(1.0, np.sqrt(h))) <= tol_m]] = True

    return on.tolist()

def _runs(dense: list[Pt], flags: list, min_run_m: float) -> list[list[Pt]]:
    runs, cur = [], None
    for i, (p, c) in enumerate(zip(dense, flags)):
        if not c:
            if cur is None: cur = [dense[i - 1]] if i > 0 else []
            cur.append(p)
        elif cur is not None:
            cur.append(p); runs.append(cur); cur = None

    if cur: runs.append(cur)
    return [r for r in runs if len(r) >= 2 and path_length(r) >= min_run_m]

def offset_polyline(pts: list[Pt], d_m: float) -> list[Pt]:
    """Parallel copy of a polyline d_m metres left of travel (negative = right), same vertex count"""
    per_vertex = isinstance(d_m, (list, tuple))           # d_m may also be one distance per vertex (a lane that narrows or widens)
    if len(pts) < 2 or (not per_vertex and abs(d_m) < 1e-9): return [tuple(p) for p in pts]
    lat0 = pts[0][0]
    kx = 111320.0 * math.cos(math.radians(lat0)); ky = 111320.0
    xy = [(p[1] * kx, p[0] * ky) for p in pts]
    norms = []
    for (x0, y0), (x1, y1) in zip(xy, xy[1:]):
        dx, dy = x1 - x0, y1 - y0; L = math.hypot(dx, dy) or 1.0
        norms.append((-dy / L, dx / L))

    out = []
    for i, (x, y) in enumerate(xy):
        if i == 0: nx, ny = norms[0]; m = 1.0
        elif i == len(xy) - 1: nx, ny = norms[-1]; m = 1.0
        else:
            ax, ay = norms[i - 1]; bx, by = norms[i]
            nx, ny = ax + bx, ay + by; L = math.hypot(nx, ny)
            if L < 1e-6: nx, ny, m = ax, ay, 1.0
            else:
                nx, ny = nx / L, ny / L
                m = min(2.0, 1.0 / max(0.5, nx * ax + ny * ay))

        dd = d_m[i] if per_vertex else d_m
        out.append(((y + ny * dd * m) / ky, (x + nx * dd * m) / kx))

    return out
