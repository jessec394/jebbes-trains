"""Builds the splash map of North America (continent and country views) from data/regions, pre-projected and simplified at build time"""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import sys
import unicodedata
from typing import Any

import numpy as np

from core import geo as geo_code, regions as regions_code
from core.geo import VECTOR_MIN
from core.kept import data_print, kept
from core.regions import find_files as _find_files, polygons as _polygons, point_in_ring as _point_in_ring
from core.types import FilePath

# Tunables

# Continent view framing: fit land south of FIT_NORTH_LAT plus FIT_ANCHORS; the rest may spill under the flags
FIT_NORTH_LAT: float = 50.0
FIT_ANCHORS: list[tuple[float, float]] = []      # e.g. (-134.4, 58.3), Juneau, brings the Alaska Panhandle into frame for ~10% zoom

# Country views slide far-flung landmasses toward the main one, like a printed map's insets
COMPACT_GAP_THRESHOLD: float = 0.10
COMPACT_TARGET_GAP:    float = 0.06

# Subdivisions (ADM1 shapeISO) outside the continent, left out of both views
EXCLUDED_SUBDIVISIONS: dict[str, frozenset[str]] = {
    'USA': frozenset({
        'US-HI',   # Hawaii
        'US-GU',   # Guam
        'US-MP',   # Northern Mariana Islands
        'US-AS',   # American Samoa
        'US-UM',   # U.S. Minor Outlying Islands (if present in the data)
    }),
}

# Subdivisions left out of a country's own close-up only
COUNTRY_VIEW_EXCLUDED: dict[str, frozenset[str]] = {}

# Lambert conformal conic: standard parallels 20N / 60N, central meridian 100W
_STD_PARALLEL_1: float = 20.0
_STD_PARALLEL_2: float = 60.0
_CENTRAL_MERIDIAN: float = -100.0

# Output space: a SIZE x SIZE square whose inscribed circle is the disc
SIZE:           int   = 1000
MARGIN:         float = 6.0      # continent view
COUNTRY_MARGIN: float = 60.0     # country view (keeps clear of the back button)

SIMPLIFY_TOLERANCE: float = 0.6    # output units (≈ one screen pixel at most patch sizes)
MIN_RING_AREA:      float = 1.2    # output units²; smaller islands are dropped, except
                                   # each country's / subdivision's largest polygon
SMALL_COUNTRY_SIZE: float = 16.0   # countries smaller than this (bbox, output units) get a hover target
HIT_RADIUS:         float = 11.0
SMALL_SUB_SIZE:     float = 7.0    # same idea for subdivisions in the country view
SUB_HIT_RADIUS:     float = 6.0

# Subdivisions magnified past FINE_OUTLINE_MIN_ZOOM when isolated also get a finer outline (DFine)
ISOLATE_RADIUS:        float = 410.0
ISOLATE_MAX_ZOOM:      float = 80.0
FINE_OUTLINE_MIN_ZOOM: float = 6.0

# Rail lines on the globe; tolerances in output units, finer for country views
LINE_TOLERANCE_CONTINENT: float = 0.5
LINE_TOLERANCE_COUNTRY:   float = 0.2
LINE_WIDTH_PER_WEIGHT:    float = 0.26   # on-screen px per unit of a mode's map Weight...
LINE_WIDTH_RANGE: tuple[float, float] = (0.8, 2.2)   # ...clamped to this

# Projection

class _LambertConformal:
    """Lambert conformal conic projection: true local shapes, area exaggerated far from the standard parallels"""

    def __init__(self, phi1: float, phi2: float, lon0: float) -> None:
        p1, p2 = math.radians(phi1), math.radians(phi2)
        t = lambda p: math.tan(math.pi / 4 + p / 2)
        self.n = math.log(math.cos(p1) / math.cos(p2)) / math.log(t(p2) / t(p1))
        self.F = math.cos(p1) * t(p1) ** self.n / self.n
        self.lon0 = lon0

    def rho(self, lat: float) -> float:
        lat = max(min(lat, 89.9), -89.9)
        return self.F / math.tan(math.pi / 4 + math.radians(lat) / 2) ** self.n

    def convergence(self, lon: float) -> float:
        """How far (degrees, clockwise) north is rotated at this longitude."""
        return math.degrees(self.n * math.radians((lon - self.lon0 + 180.0) % 360.0 - 180.0))

    def __call__(self, lon: float, lat: float) -> tuple[float, float]:
        # Wrap the longitude so Aleutians past the antimeridian stay with Alaska
        d = (lon - self.lon0 + 180.0) % 360.0 - 180.0
        theta = self.n * math.radians(d)
        r = self.rho(lat)
        # Apex of the cone at the origin; y grows downward (SVG convention).
        return r * math.sin(theta), r * math.cos(theta)

# Geometry helpers

def _bbox(ring: list[list[float]]) -> tuple[float, float, float, float]:
    xs = [p[0] for p in ring]
    ys = [p[1] for p in ring]
    return min(xs), min(ys), max(xs), max(ys)

def _ring_area(pts: list[tuple[float, float]]) -> float:
    a = 0.0
    for i in range(len(pts)):
        x1, y1 = pts[i - 1]
        x2, y2 = pts[i]
        a += x1 * y2 - x2 * y1

    return abs(a) / 2

def _simplify(pts: list[tuple[float, float]], tol: float) -> list[tuple[float, float]]:
    """Iterative Ramer–Douglas–Peucker on an open polyline."""
    if len(pts) < 3: return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    tol2 = tol * tol
    P = np.array(pts, dtype=float) if len(pts) > VECTOR_MIN else None
    while stack:
        a, b = stack.pop()
        ax, ay = pts[a]
        bx, by = pts[b]
        dx, dy = bx - ax, by - ay
        seg2 = dx * dx + dy * dy
        best, best_i = -1.0, -1
        among = range(a + 1, b)
        if b - a > VECTOR_MIN:          # numpy finds the few that could be farthest; the loop below decides between them
            ox, oy = P[a + 1:b, 0] - ax, P[a + 1:b, 1] - ay
            t = np.clip((ox * dx + oy * dy) / (seg2 or 1.0), 0.0, 1.0)
            ox -= t * dx; oy -= t * dy; d = ox * ox + oy * oy
            among = (np.nonzero(d >= d.max() * (1 - 1e-9))[0] + a + 1).tolist()

        for i in among:
            px, py = pts[i]
            ox, oy = px - ax, py - ay
            if seg2:
                t = (ox * dx + oy * dy) / seg2
                if t >= 1.0: ox -= dx; oy -= dy
                elif t > 0.0: ox -= t * dx; oy -= t * dy

            d2 = ox * ox + oy * oy
            if d2 > best: best, best_i = d2, i

        if best > tol2:
            keep[best_i] = True
            stack.append((a, best_i))
            stack.append((best_i, b))

    return [p for p, k in zip(pts, keep) if k]

def _thin(pts: list[tuple[float, float]], tol: float) -> list[tuple[float, float]]:
    """Cheap first pass: drop vertices within tol of the last kept one"""
    if len(pts) < 3: return pts
    tol2 = tol * tol
    out = [pts[0]]
    for p in pts[1:-1]:
        q = out[-1]
        if (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 >= tol2: out.append(p)

    out.append(pts[-1])
    return out

def _simplify_ring(pts: list[tuple[float, float]], tol: float) -> list[tuple[float, float]]:
    """RDP for a closed ring, split at the vertex farthest from the first"""
    pts = _thin(pts, tol / 2)
    if pts and pts[0] == pts[-1]: pts = pts[:-1]
    if len(pts) < 4: return pts
    x0, y0 = pts[0]
    far = max(range(len(pts)), key=lambda i: (pts[i][0] - x0) ** 2 + (pts[i][1] - y0) ** 2)
    first = _simplify(pts[:far + 1], tol)
    second = _simplify(pts[far:] + [pts[0]], tol)
    return first[:-1] + second[:-1]

def _path(rings: list[list[tuple[float, float]]], decimals: int = 1) -> str:
    """Compact SVG path: absolute move per ring, then relative deltas"""
    parts: list[str] = []
    f = 10 ** decimals
    for ring in rings:
        q = [(round(x * f), round(y * f)) for x, y in ring]
        deduped = [q[0]]
        for p in q[1:]:
            if p != deduped[-1]: deduped.append(p)

        if len(deduped) < 3: continue
        x, y = deduped[0]
        seg = [f'M{x / f:g} {y / f:g}l']
        deltas = []
        for nx, ny in deduped[1:]:
            deltas.append(f'{(nx - x) / f:g} {(ny - y) / f:g}')
            x, y = nx, ny

        seg.append(' '.join(deltas))
        seg.append('z')
        parts.append(''.join(seg))

    # Negative numbers separate themselves; drop the redundant spaces before them.
    return ''.join(parts).replace(' -', '-')

def _enclosing_circle(points: list[tuple[float, float]]) -> tuple[float, float, float]:
    """Smallest circle containing every point (Welzl on the convex hull)"""
    pts = sorted(set(points))
    if len(pts) == 1: return pts[0][0], pts[0][1], 0.0
    if len(pts) <= 2:
        (x1, y1), (x2, y2) = pts[0], pts[-1]
        return (x1 + x2) / 2, (y1 + y2) / 2, math.dist(pts[0], pts[-1]) / 2

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lower: list[tuple[float, float]] = []
    for p in pts:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0: lower.pop()
        lower.append(p)

    upper: list[tuple[float, float]] = []
    for p in reversed(pts):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0: upper.pop()
        upper.append(p)

    hull = lower[:-1] + upper[:-1]

    def circle2(a, b):
        return ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, math.dist(a, b) / 2)

    def circle3(a, b, c):
        d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]))
        if abs(d) < 1e-12: return max((circle2(a, b), circle2(a, c), circle2(b, c)), key=lambda k: k[2])
        ux = ((a[0] ** 2 + a[1] ** 2) * (b[1] - c[1]) + (b[0] ** 2 + b[1] ** 2) * (c[1] - a[1]) + (c[0] ** 2 + c[1] ** 2) * (a[1] - b[1])) / d
        uy = ((a[0] ** 2 + a[1] ** 2) * (c[0] - b[0]) + (b[0] ** 2 + b[1] ** 2) * (a[0] - c[0]) + (c[0] ** 2 + c[1] ** 2) * (b[0] - a[0])) / d
        return ux, uy, math.dist((ux, uy), a)

    def inside(c, p):
        return math.dist((c[0], c[1]), p) <= c[2] * (1 + 1e-9) + 1e-9

    c = (hull[0][0], hull[0][1], 0.0)
    for i, p in enumerate(hull):
        if inside(c, p): continue
        c = (p[0], p[1], 0.0)
        for j in range(i):
            q = hull[j]
            if inside(c, q): continue
            c = circle2(p, q)
            for k in range(j):
                if not inside(c, hull[k]): c = circle3(p, q, hull[k])

    return c

# Data loading

def _load(path: FilePath) -> dict[str, Any]:
    with open(path, 'r', encoding='utf-8') as f:
        return json.load(f)

def _excluded_bounds(adm1: dict[str, Any] | None, codes: frozenset[str]) -> list[tuple[list[list[float]], tuple[float, float, float, float]]]:
    """Outer rings (with their bboxes) of every excluded subdivision."""
    if not adm1 or not codes: return []
    rings = []
    for feature in adm1.get('features', []):
        props = feature.get('properties') or {}
        if (props.get('shapeISO') or '').upper() not in codes: continue
        for poly in _polygons(feature.get('geometry')):
            if poly and poly[0]: rings.append((poly[0], _bbox(poly[0])))

    return rings

def _in_excluded(poly: list[list[list[float]]], excluded) -> bool:
    if not excluded: return False
    x0, y0, x1, y1 = _bbox(poly[0])
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    for ring, (ex0, ey0, ex1, ey1) in excluded:
        # Bbox containment catches islands drawn differently in ADM0 and ADM1; point-in-ring the rest
        if ex0 - 0.05 <= x0 and x1 <= ex1 + 0.05 and ey0 - 0.05 <= y0 and y1 <= ey1 + 0.05: return True
        if ex0 <= cx <= ex1 and ey0 <= cy <= ey1 and _point_in_ring(cx, cy, ring): return True

    return False

# Pipeline helpers

Ring  = list[tuple[float, float]]
Poly  = list[Ring]

def _outline(polys: list[Poly], transform, tol: float = SIMPLIFY_TOLERANCE,
             keep=None, min_area: float = MIN_RING_AREA, decimals: int = 1) -> tuple[str, tuple[float, float, float, float]] | None:
    """Projected polygons -> (path, bbox), simplified and speck-filtered, or None; keep(bbox) can veto polygons"""
    out: list[tuple[float, list[Ring]]] = []
    for rings in polys:
        out_rings: list[Ring] = []
        for i, ring in enumerate(rings):
            simplified = _simplify_ring([transform(p) for p in ring], tol)
            if len(simplified) >= 3:
                out_rings.append(simplified)
            elif i == 0:
                break   # exterior collapsed; skip the polygon (and its holes)

        if not out_rings: continue
        if keep is not None:
            ext = out_rings[0]
            bb = (min(p[0] for p in ext), min(p[1] for p in ext), max(p[0] for p in ext), max(p[1] for p in ext))
            if not keep(bb): continue

        out.append((_ring_area(out_rings[0]), out_rings))

    if not out: return None

    largest = max(a for a, _ in out)
    kept = [r for a, rs in out if a >= min_area or a == largest for r in rs]
    pts = [p for r in kept for p in r]
    bbox = (min(p[0] for p in pts), min(p[1] for p in pts), max(p[0] for p in pts), max(p[1] for p in pts))
    return _path(kept, decimals), bbox, kept

def _hit(bbox: tuple[float, float, float, float], small: float, radius: float) -> list[float] | None:
    """A round hover target for shapes too small to point at."""
    x0, y0, x1, y1 = bbox
    if max(x1 - x0, y1 - y0) >= small: return None
    return [round((x0 + x1) / 2, 1), round((y0 + y1) / 2, 1), radius]

def _fit(points: list[tuple[float, float]], margin: float):
    """Fits the points' enclosing circle into the disc -> (transform, (cx, cy, scale))"""
    cx, cy, r = _enclosing_circle(points)
    scale = (SIZE / 2 - margin) / max(r, 1e-9)
    return _to_view(cx, cy, scale), (cx, cy, scale)

def _to_view(cx: float, cy: float, scale: float):
    """The transform of a fitted view"""
    half = SIZE / 2

    def transform(p):          # one point, or an array of them
        if isinstance(p, np.ndarray): return half + (p - np.array([cx, cy])) * scale
        return half + (p[0] - cx) * scale, half + (p[1] - cy) * scale

    return transform

# Compacting far-flung landmasses

Cluster = tuple[tuple[float, float, float, float], float, float]   # (bbox, dx, dy)

def _box_gap(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> float:
    dx = max(a[0] - b[2], b[0] - a[2], 0.0)
    dy = max(a[1] - b[3], b[1] - a[3], 0.0)
    return math.hypot(dx, dy)

def _union_box(boxes) -> tuple[float, float, float, float]:
    return (min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes))

def _sample(polys: list[Poly], step: float) -> np.ndarray:
    """Exterior-ring vertices thinned to about step apart"""
    pts = [p for poly in polys for p in _thin(poly[0], step)]
    return np.array(pts, dtype=float)

def _within(a: np.ndarray, obstacles: list[np.ndarray], gap: float) -> float:
    """Distance from a to the nearest obstacle when it is about gap or less, otherwise infinity: only points near each other's boxes are measured"""
    best, pad = math.inf, gap * 1.001
    for b in obstacles:
        p = a[((a >= b.min(axis=0) - pad) & (a <= b.max(axis=0) + pad)).all(axis=1)]
        if not len(p): continue
        q = b[((b >= p.min(axis=0) - pad) & (b <= p.max(axis=0) + pad)).all(axis=1)]
        if not len(q): continue
        for i in range(0, len(p), 1024): best = min(best, float(((p[i:i + 1024, None, :] - q[None, :, :]) ** 2).sum(axis=2).min()))

    return math.sqrt(best)

def _compact(polys: list[Poly]) -> list[Cluster]:
    """Groups a country's polygons into landmass clusters -> (bbox, dx, dy) each; the main one never moves"""
    if not polys: return []
    boxes = [_bbox(poly[0]) for poly in polys]
    whole = _union_box(boxes)
    span = math.hypot(whole[2] - whole[0], whole[3] - whole[1])
    link = COMPACT_GAP_THRESHOLD * span

    # Single-linkage clustering on bbox gaps, swept from the left edge: nothing further right than link can be close
    order = np.array(sorted(range(len(polys)), key=lambda i: boxes[i][0]))
    x0, y0, x1, y1 = np.array(boxes, dtype=float)[order].T
    label = np.arange(len(order))
    for n in range(len(order)):
        end = np.searchsorted(x0, x1[n] + link, side='right')
        if end <= n + 1: continue
        dx = np.maximum(np.maximum(x0[n] - x1[n + 1:end], x0[n + 1:end] - x1[n]), 0.0)
        dy = np.maximum(np.maximum(y0[n] - y1[n + 1:end], y0[n + 1:end] - y1[n]), 0.0)
        near = label[n + 1:end][np.hypot(dx, dy) <= link]
        for other in np.unique(near[near != label[n]]): label[label == other] = label[n]

    cluster = np.empty(len(order), dtype=int); cluster[order] = label
    groups: dict[int, list[int]] = {}
    for i, c in enumerate(cluster.tolist()): groups.setdefault(c, []).append(i)
    members = list(groups.values())
    cluster_boxes = [_union_box([boxes[i] for i in m]) for m in members]
    if len(members) == 1: return [(cluster_boxes[0], 0.0, 0.0)]

    areas = [sum(_ring_area(polys[i][0]) for i in m) for m in members]
    main = max(range(len(members)), key=lambda c: areas[c])
    mb = cluster_boxes[main]
    main_span = math.hypot(mb[2] - mb[0], mb[3] - mb[1])
    gap = COMPACT_TARGET_GAP * main_span
    step = span / 600
    main_center = np.array([(mb[0] + mb[2]) / 2, (mb[1] + mb[3]) / 2])

    offsets: dict[int, tuple[float, float]] = {main: (0.0, 0.0)}
    obstacles = [_sample([polys[i] for i in members[main]], step)]

    # Nearest outliers first, so later ones settle around earlier ones.
    others = sorted((c for c in range(len(members)) if c != main), key=lambda c: _box_gap(cluster_boxes[c], mb))
    for c in others:
        pts = _sample([polys[i] for i in members[c]], step)
        cb = cluster_boxes[c]
        v = main_center - np.array([(cb[0] + cb[2]) / 2, (cb[1] + cb[3]) / 2])
        dist = lambda t: _within(pts + t * v, obstacles, gap)

        if dist(0.0) <= gap:
            t = 0.0
        else:
            # March toward the main landmass until the gap closes, then refine.
            lo, hi, steps = 0.0, None, 64
            for k in range(1, steps + 1):
                if dist(k / steps) < gap:
                    hi = k / steps
                    break

                lo = k / steps

            if hi is None:
                t = lo
            else:
                for _ in range(14):
                    mid = (lo + hi) / 2
                    if dist(mid) < gap: hi = mid
                    else:               lo = mid

                t = lo

        offsets[c] = (float(t * v[0]), float(t * v[1]))
        obstacles.append(pts + t * v)

    return [(cluster_boxes[c], offsets[c][0], offsets[c][1]) for c in range(len(members))]

def _shift(poly: Poly, clusters: list[Cluster]) -> Poly:
    """Moves a polygon with the landmass cluster it belongs to"""
    if not clusters or all(dx == 0 and dy == 0 for _, dx, dy in clusters): return poly
    bb = _bbox(poly[0])
    cx, cy = (bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2
    _, dx, dy = min(clusters, key=lambda c: _box_gap(c[0], (cx, cy, cx, cy)))
    if dx == 0 and dy == 0: return poly
    return [[(x + dx, y + dy) for x, y in ring] for ring in poly]

# Rail lines

Node = tuple[float, float]   # (lat, lon), rounded

def _line_network(registry: list[dict[str, Any]]) -> dict[str, list[list[Node]]]:
    """A registry's line geometry per mode as a minimal set of chained polylines"""
    edges: dict[str, set[tuple[Node, Node]]] = {}
    for entry in registry:
        mode = entry.get('ModeId')
        for coords in (entry.get('Geometry') or {}).get('Coords', []):
            nodes = [(round(c[0], 5), round(c[1], 5)) for c in coords]
            bucket = edges.setdefault(mode, set())
            for a, b in zip(nodes, nodes[1:]):
                if a != b: bucket.add((a, b) if a < b else (b, a))

    return {mode: _chain(e) for mode, e in edges.items()}

def _chain(edges: set[tuple[Node, Node]]) -> list[list[Node]]:
    adj: dict[Node, list[Node]] = {}
    for a, b in edges:
        adj.setdefault(a, []).append(b)
        adj.setdefault(b, []).append(a)

    used: set[tuple[Node, Node]] = set()
    key = lambda a, b: (a, b) if a < b else (b, a)

    def walk(start: Node, nxt: Node) -> list[Node]:
        path, prev, cur = [start, nxt], start, nxt
        used.add(key(start, nxt))
        while len(adj[cur]) == 2:
            step = adj[cur][0] if adj[cur][1] == prev else adj[cur][1]
            if key(cur, step) in used: break
            used.add(key(cur, step))
            path.append(step)
            prev, cur = cur, step

        return path

    paths: list[list[Node]] = []
    for node, nbrs in adj.items():          # ends and junctions first...
        if len(nbrs) != 2:
            for nb in nbrs:
                if key(node, nb) not in used: paths.append(walk(node, nb))

    for a, b in edges:                       # ...then whatever is left is loops
        if (a, b) not in used: paths.append(walk(a, b))

    return paths

def _polyline_path(lines: list[Ring], tol: float) -> str:
    """Open polylines -> compact SVG path, dropping ones that simplify to a point"""
    parts: list[str] = []
    for pts in lines:
        pts = _simplify(_thin(pts, tol / 2), tol)
        q = [(round(x * 10), round(y * 10)) for x, y in pts]
        dedup = [q[0]]
        for p in q[1:]:
            if p != dedup[-1]: dedup.append(p)

        if len(dedup) < 2: continue
        x, y = dedup[0]
        deltas = []
        for nx, ny in dedup[1:]:
            deltas.append(f'{(nx - x) / 10:g} {(ny - y) / 10:g}')
            x, y = nx, ny

        parts.append(f'M{dedup[0][0] / 10:g} {dedup[0][1] / 10:g}l' + ' '.join(deltas))

    return ''.join(parts).replace(' -', '-')

def _touches_disc(pts: np.ndarray, pad: float = 20.0) -> bool:
    half = SIZE / 2
    (x0, y0), (x1, y1) = pts.min(axis=0).tolist(), pts.max(axis=0).tolist()
    nx = min(max(half, x0), x1)
    ny = min(max(half, y0), y1)
    return (nx - half) ** 2 + (ny - half) ** 2 <= (half + pad) ** 2

def _edges(rings: list[Ring]) -> tuple[np.ndarray, ...] | None:
    """A region's border as edge arrays: ax, ay, bx, by"""
    if not rings: return None
    arrays = [np.asarray(ring, dtype=float) for ring in rings]
    a, b = np.concatenate(arrays), np.concatenate([np.roll(ring, -1, axis=0) for ring in arrays])
    return a[:, 0], a[:, 1], b[:, 0], b[:, 1]

def _locate(points: np.ndarray, borders: list[tuple[np.ndarray, ...] | None]) -> np.ndarray:
    """Index of the region containing each point, or -1"""
    found = np.full(len(points), -1, dtype=np.int32)
    if not len(points): return found
    for r, border in enumerate(borders):
        if border is None: continue
        ax, ay, bx, by = border
        x0, x1, y0, y1 = ax.min(), ax.max(), ay.min(), ay.max()
        cand = np.nonzero((found < 0) & (points[:, 0] >= x0) & (points[:, 0] <= x1) &
                          (points[:, 1] >= y0) & (points[:, 1] <= y1))[0]
        if not len(cand): continue
        dy = np.where(by == ay, 1e-12, by - ay)
        cand = cand[np.argsort(points[cand, 1], kind='stable')]
        px, py = points[cand, 0], points[cand, 1]
        lo, hi = np.searchsorted(py, np.minimum(ay, by)), np.searchsorted(py, np.maximum(ay, by))          # each edge meets only the points between its ends' heights
        count, total = hi - lo, np.concatenate([[0], np.cumsum(hi - lo)])
        crossings, start = np.zeros(len(cand), dtype=np.int64), 0
        while start < len(count):          # some millions of (edge, point) pairs at a time
            stop = max(start + 1, int(np.searchsorted(total, total[start] + 4_000_000, side='right')) - 1)
            edge = np.repeat(np.arange(start, stop), count[start:stop])
            pt = np.arange(len(edge)) - np.repeat(total[start:stop] - total[start], count[start:stop]) + lo[edge]
            hit = px[pt] < (bx[edge] - ax[edge]) * (py[pt] - ay[edge]) / dy[edge] + ax[edge]
            crossings += np.bincount(pt[hit], minlength=len(cand))
            start = stop

        found[cand[crossings % 2 == 1]] = r

    return found

# Where to look for a segment's region: midpoint first, then the ends, then quarters
_SEGMENT_SAMPLES = (0.5, 0.0, 1.0, 0.25, 0.75)

def _region_lines(networks: dict[str, dict[str, list[tuple[np.ndarray, tuple]]]], transform, tol: float,
                  regions: list[tuple[str, list[Ring]]], select=None,
                  keep_unassigned: bool = False) -> dict[str, dict[str, dict[str, str]]]:
    """{category: {region: {mode: path}}} for one view; '+key' groups are the border extras of segments crossing into a region"""
    out: dict[str, dict[str, dict[str, str]]] = {}
    borders = [_edges(rings) for _, rings in regions]
    for category, by_mode in networks.items():
        groups: dict[str, dict[str, str]] = {}
        for mode, polylines in by_mode.items():
            lines = []
            for pl, box in polylines:
                if select is not None:
                    pl = select(pl, box)
                    if pl is None: continue

                pts = transform(pl)
                if len(pts) >= 2 and _touches_disc(pts): lines.append(pts)

            if not lines: continue
            starts, ends = np.concatenate([pts[:-1] for pts in lines]), np.concatenate([pts[1:] for pts in lines])
            hits = np.stack([_locate(starts + (ends - starts) * t, borders) for t in _SEGMENT_SAMPLES], axis=1)
            # Owner: first sample (in _SEGMENT_SAMPLES order) that's in a region.
            owner = np.full(len(starts), -1, dtype=np.int32)
            for col in range(hits.shape[1]): owner = np.where(owner < 0, hits[:, col], owner)

            pieces: dict[str, list[Ring]] = {}

            def add_runs(pts: np.ndarray, keys: np.ndarray, name) -> None:
                """Each stretch of segments with the same key -> a piece under name(key); a key below -1 belongs nowhere"""
                cuts = [0, *(np.nonzero(keys[1:] != keys[:-1])[0] + 1).tolist(), len(keys)]
                for a, b in zip(cuts, cuts[1:]):
                    if keys[a] > -2: pieces.setdefault(name(keys[a]), []).append(pts[a:b + 1].tolist())

            i = 0
            for pts in lines:
                n = len(pts) - 1
                seg_owner = owner[i:i + n]
                seg_hits = hits[i:i + n]
                i += n
                add_runs(pts, seg_owner if keep_unassigned else np.where(seg_owner < 0, -2, seg_owner), lambda r: regions[r][0] if r >= 0 else '_')
                # Border extras, one pass per region this polyline touches but doesn't own.
                for r in sorted({int(r) for r in np.unique(seg_hits) if r >= 0}):
                    extra = (seg_hits == r).any(axis=1) & (seg_owner != r)
                    if extra.any(): add_runs(pts, np.where(extra, r, -2), lambda r: '+' + regions[r][0])

            for key, runs in pieces.items():
                d = _polyline_path(runs, tol)
                if d: groups.setdefault(key, {})[mode] = d

        if groups: out[category] = groups

    return out

def _country_line_selector(clusters: list[Cluster], view_polys: list[Poly]):
    """Polylines near this country, moved with relocated islands; the browser clips the rest"""
    boxes = [bb for bb, _, _ in clusters] or [_union_box([_bbox(p[0]) for p in view_polys])]
    whole = _union_box(boxes)
    pad = 0.03 * math.hypot(whole[2] - whole[0], whole[3] - whole[1])
    padded = [(b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad) for b in boxes]
    moved = [c for c in clusters if c[1] or c[2]]

    def select(pl: np.ndarray, box: tuple[float, float, float, float]) -> np.ndarray | None:
        lx, ly, hx, hy = box
        close = [b for b in padded if b[0] <= hx and lx <= b[2] and b[1] <= hy and ly <= b[3]]
        if not close: return None
        x, y = pl[:, 0], pl[:, 1]
        if not any(((b[0] <= x) & (x <= b[2]) & (b[1] <= y) & (y <= b[3])).any() for b in close): return None
        if not moved: return pl
        gaps = np.array([np.hypot(np.maximum(np.maximum(b[0] - x, x - b[2]), 0.0), np.maximum(np.maximum(b[1] - y, y - b[3]), 0.0)) for b, _, _ in clusters])
        return pl + np.array([(dx, dy) for _, dx, dy in clusters])[gaps.argmin(axis=0)]

    return select

# Station Region -> subdivision

def _norm_name(name: str) -> str:
    """Accent and case-insensitive name key; web/globe.js NormalizeRegionName must match"""
    decomposed = unicodedata.normalize('NFKD', name)
    stripped = ''.join(c for c in decomposed if not unicodedata.combining(c))
    return re.sub(r'[^a-z0-9]', '', stripped.lower())

def _in_geo(lon: float, lat: float, geo: list | None) -> bool:
    for poly in geo or []:
        x0, y0, x1, y1 = _bbox(poly[0])
        if not (x0 <= lon <= x1 and y0 <= lat <= y1): continue
        if _point_in_ring(lon, lat, poly[0]) and not any(_point_in_ring(lon, lat, hole) for hole in poly[1:]): return True

    return False

def _match_by_name(name: str, subs: list[tuple[str, list | None]]) -> int | None:
    target = _norm_name(name)
    if not target: return None
    exact = [i for i, (n, _) in enumerate(subs) if _norm_name(n) == target]
    if len(exact) == 1: return exact[0]
    # Catches longer official names, e.g. 'Veracruz de Ignacio de la Llave'
    if len(target) >= 4:
        partial = [i for i, (n, _) in enumerate(subs)
                   if target in _norm_name(n) or (len(_norm_name(n)) >= 4 and _norm_name(n) in target)]
        if len(partial) == 1: return partial[0]

    return None

def _match_by_location(locations: list[tuple[float, float]], subs: list[tuple[str, list | None]]) -> int | None:
    votes: dict[int, int] = {}
    for lat, lon in locations:
        for i, (_, geo) in enumerate(subs):
            if _in_geo(lon, lat, geo):
                votes[i] = votes.get(i, 0) + 1
                break

    return max(votes, key=votes.get) if votes else None

def _region_index(stations: dict[str, Any], sub_geo: dict[str, list[tuple[str, list | None]]]) -> dict[str, dict[str, list]]:
    """(country code, subdivision name) of station Regions -> subdivision, by name, then by station position"""
    groups: dict[tuple[str, str], tuple[str, list[tuple[float, float]]]] = {}
    for data in stations.values():
        region, loc = data.get('Region'), data.get('Location')
        if not region or len(region) < 3 or not region[1] or not region[2]: continue
        key = (str(region[2]).upper(), _norm_name(str(region[1])))
        name, locs = groups.setdefault(key, (str(region[1]), []))
        if loc and len(locs) < 25: locs.append((loc[0], loc[1]))

    index: dict[str, dict[str, list]] = {}
    unresolved: list[str] = []
    relocated: list[str] = []
    for (code, norm), (name, locs) in sorted(groups.items()):
        found: tuple[str, int] | None = None
        subs = sub_geo.get(code)
        if subs is not None:
            if len(subs) == 1 and subs[0][1] is None:      # country without an ADM1 file
                found = (code, 0)
            else:
                i = _match_by_name(name, subs)
                if i is None: i = _match_by_location(locs, subs)
                if i is not None: found = (code, i)

        if found is None:
            for other, other_subs in sub_geo.items():
                if other == code: continue
                i = _match_by_location(locs, other_subs)
                if i is not None:
                    found = (other, i)
                    relocated.append(f"{name} [{code}] -> {other_subs[i][0]} [{other}]")
                    break

        if found is None:
            unresolved.append(f"{name} [{code}]")
            continue

        index.setdefault(code, {})[norm] = [found[0], found[1]]

    if relocated:
        print(f"Note: station Regions resolved to a different country than stated ({len(relocated)}):")
        for line in relocated: print(f"  * {line}")

    if unresolved: print(f"Note: station Regions with no matching subdivision ({len(unresolved)}): {', '.join(unresolved)}")
    return index

# Public entry point

# The borders under the lines of the blank map and on the map of airports: every edge once, however many subdivisions share it, and each subdivision as the lines that go round it, so neighbors always meet
BORDER_TOLERANCE: tuple[float, float] = (0.003, 0.002)          # degrees, for coasts and for borders on land: about 300 m and 200 m
BORDER_FAR_NORTH: tuple[float, float] = (56.0, 0.012)          # coasts north of this latitude, away from every line, are drawn only this closely
BORDER_UNIT:      float = 0.0005         # degrees; coordinates are sent as whole numbers of these
BORDER_MIN_SIZE:  float = 0.05           # degrees; islands smaller than this across are left out (not a subdivision's largest)
BORDER_MEET:      float = 0.015          # degrees; two countries' own versions of the border between them are this far apart at most
BORDER_MEET_RUN:  float = 0.15           # degrees; shorter stretches than this are not told apart from what is either side of them
COAST, INNER, FRONTIER, TWIN = range(4)          # kinds of line: coasts, between subdivisions, between countries, and the second country's version of that (never drawn, only filled to)

def _border_rings(adm1: dict[str, Any], skip: frozenset[str]) -> tuple[list[np.ndarray], list[int]]:
    """A country's outlines, and which feature each belongs to (-1: one that is left out as a subdivision)"""
    rings: list[np.ndarray] = []; owner: list[int] = []
    for n, feature in enumerate(adm1.get('features', [])):
        own = -1 if ((feature.get('properties') or {}).get('shapeISO') or '').upper() in skip else n
        found = [np.array([q[:2] for q in ring], dtype=float) for poly in _polygons(feature.get('geometry')) for ring in poly if len(ring) >= 4]
        sizes = [float((r.max(axis=0) - r.min(axis=0)).max()) for r in found]
        for pts, size in zip(found, sizes):
            if 0 < pts[:, 0].min() < 170 or (size < BORDER_MIN_SIZE and size < max(sizes)): continue          # Guam and the like, and the specks
            pts[pts[:, 0] > 0, 0] -= 360.0          # the Aleutians past the antimeridian stay with Alaska
            rings.append(pts); owner.append(own)

    return rings, owner

def _cells(a: np.ndarray, b: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """The squares of a BORDER_MEET grid that edges a -> b pass through, and the edge each is of"""
    n = np.maximum(1, np.ceil(np.abs(b - a).max(axis=1) / (BORDER_MEET / 2)).astype(int)); which = np.repeat(np.arange(len(a)), n)
    f = (np.arange(len(which)) - np.repeat(np.cumsum(n) - n, n) + 0.5) / n[which]
    c = np.floor((a[which] + (b - a)[which] * f[:, None] + (400.0, 100.0)) / BORDER_MEET).astype(np.int64)
    return c[:, 0] * 1_000_000 + c[:, 1], which

def _borders(countries: dict[str, tuple[list[np.ndarray], list[int]]]) -> tuple[list[list[list[int]]], dict[str, dict[int, list[list[int]]]]]:
    """(lines of each kind, each as [lon, lat, then the step to each next point...]; code -> {feature: its rings, each the lines around it in turn: 4 * number + kind, or -1 less that when run backward})"""
    out: list[list[list[int]]] = [[], [], [], []]; shapes: dict[str, dict[int, list[list[int]]]] = {}
    edges: dict[str, tuple] = {}
    for code, (rings, owner) in countries.items():
        if not rings: continue
        spots = np.concatenate([np.round((r + (400.0, 100.0)) * 1e6).astype(np.int64) for r in rings])
        spot = np.unique(spots[:, 0] * 1_000_000_000 + spots[:, 1], return_inverse=True)[1].ravel()          # a number for every place
        a, b = spot[:-1], spot[1:]
        edge = np.minimum(a, b) * len(spot) + np.maximum(a, b)
        _, which, uses = np.unique(edge, return_inverse=True, return_counts=True)
        which = which.ravel(); ends = np.cumsum([len(r) for r in rings]) - 1; real = np.ones(len(edge), dtype=bool); real[ends[:-1]] = False          # (not from one ring to the next)
        places = np.concatenate(rings); edges[code] = (spot, which, uses[which] > 1, places, _cells(places[:-1], places[1:]), real)

    outer = {code: np.unique(cells[~shared[of] & real[of]]) for code, (_, _, shared, _, (cells, of), real) in edges.items()}
    for code, (spot, which, shared, places, (cells, of), real) in edges.items():
        near = np.zeros(len(cells), dtype=bool); twin = np.zeros(len(cells), dtype=bool)
        for other, theirs in outer.items():
            if other == code: continue
            close = np.isin(cells, np.unique(np.concatenate([theirs + dx * 1_000_000 + dy for dx in (-1, 0, 1) for dy in (-1, 0, 1)])))
            near |= close
            if other < code: twin |= close

        part = lambda hit: np.bincount(of, weights=hit, minlength=len(shared)) / np.bincount(of, minlength=len(shared)) >= 0.5
        kind = np.where(shared, INNER, np.where(part(twin), TWIN, np.where(part(near), FRONTIER, COAST)))
        rings, owner = countries[code]; lengths = np.hypot(*(places[1:] - places[:-1]).T); at = 0
        for ring in rings:          # a stretch too short to be a kind of its own goes with what is before it
            k = kind[at:at + len(ring) - 1]; d = lengths[at:at + len(ring) - 1]; at += len(ring)
            cuts = [0, *(np.nonzero(k[1:] != k[:-1])[0] + 1).tolist(), len(k)]
            for i, j in zip(cuts[1:-1], cuts[2:]):
                if k[i] != INNER and k[i - 1] != INNER and d[i:j].sum() < BORDER_MEET_RUN: k[i:j] = k[i - 1]

        # A line ends wherever the edges around a place are not simply one before and one after it
        u = np.unique(np.stack([np.concatenate([spot[:-1][real], spot[1:][real]]), np.concatenate([which[real], which[real]])]), axis=1)
        forks = np.bincount(u[0], minlength=len(spot)) != 2
        drawn: dict[tuple[int, int], int] = {}; at = 0          # (first edge, last edge) -> its line, for the neighbor that comes by later
        for ring, own in zip(rings, owner):
            n = len(ring); k, w, sp = kind[at:at + n - 1], which[at:at + n - 1], spot[at:at + n]; at += n
            cut = np.nonzero(forks[sp[:-1]] | (k != np.roll(k, 1)))[0]
            if len(cut):          # begins at an end, so no line is split by where the ring happens to start
                r = int(cut[0]); ring = np.concatenate([ring[r:-1], ring[:r + 1]]); k, w = np.roll(k, -r), np.roll(w, -r); cut = cut - r
            around: list[int] = []
            for i, j in zip(cut.tolist() or [0], [*cut.tolist()[1:], n - 1]):
                back = drawn.get((int(w[j - 1]), int(w[i]))) if j - i > 1 or k[i] == INNER else None; same = drawn.get((int(w[i]), int(w[j - 1])))
                if k[i] == INNER and not len(cut): back = next((v for (f, _), v in drawn.items() if f in set(w.tolist())), None)          # a place wholly inside another
                line = back if back is not None else same
                if line is None:
                    path = [tuple(q) for q in ring[i:j + 1].tolist()]; tol = BORDER_TOLERANCE[int(k[i] != COAST)]
                    if k[i] == COAST and ring[i:j + 1, 1].mean() > BORDER_FAR_NORTH[0]: tol = BORDER_FAR_NORTH[1]
                    path = (lambda r: r + r[:1])(_simplify_ring(path, tol)) if path[0] == path[-1] else _simplify(_thin(path, tol / 2), tol)
                    q = np.round(np.array(path) / BORDER_UNIT).astype(int)
                    steps = np.diff(q, axis=0); steps = steps[steps.any(axis=1)]
                    line = 4 * len(out[k[i]]) + int(k[i]) if len(steps) else -1
                    if len(steps): out[k[i]].append([*q[0].tolist(), *steps.ravel().tolist()])
                    drawn[(int(w[i]), int(w[j - 1]))] = line; forward = True
                else: forward = (back is None) if j - i > 1 else None
                if line < 0: continue          # too short to see: its two ends are one place
                if forward is None:          # a single edge: the way it was drawn tells
                    first = out[line % 4][line // 4][:2]; forward = first == np.round(ring[i] / BORDER_UNIT).astype(int).tolist()
                around.append(line if forward else -1 - line)

            if around and own >= 0: shapes.setdefault(code, {}).setdefault(own, []).append(around)

    return out, shapes

def build_splash_regions(
    regions_dir: FilePath,
    stations:    dict[str, Any] | None = None,
    registries:  dict[str, list[dict[str, Any]]] | None = None,   # {'Fantasy': registry, 'Present': registry}
    modes:       dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """The splash payload: Size, Projection, ContinentFit, Countries (outlines, views, subdivisions), Lines, LineModes, RegionIndex"""
    if not regions_dir or not os.path.isdir(regions_dir): return {}
    land_key = _print_of(regions_dir)
    return kept('splash_whole', f'{land_key} {data_print([stations, registries, modes])}', lambda: _with_lines(
        kept('splash_land', land_key, lambda: _land(regions_dir)), stations, registries, modes))

# Kept between builds: the outlines change only with the border files or this code, the lines over them with the traced track too

def _print_of(regions_dir: FilePath) -> str:
    """A fingerprint of the border files and of the code that draws them"""
    h = hashlib.sha1(f'{sys.version} {np.__version__}'.encode())
    for path in [__file__, geo_code.__file__, regions_code.__file__, *(f for _, levels in sorted(_find_files(regions_dir).items()) for _, f in sorted(levels.items()))]:
        with open(path, 'rb') as f: h.update(os.path.basename(path).encode() + b'\0' + hashlib.sha1(f.read()).digest())

    return h.hexdigest()

def _land(regions_dir: FilePath) -> dict[str, Any]:
    """Everything of the splash map that the lines have no part in"""
    project = _LambertConformal(_STD_PARALLEL_1, _STD_PARALLEL_2, _CENTRAL_MERIDIAN)
    files = _find_files(regions_dir)

    # Pass 1: load, filter in lon/lat space, project.
    raw: dict[str, dict[str, Any]] = {}
    continent_fit: list[tuple[float, float]] = []
    border_rings: dict[str, tuple[list[np.ndarray], list[int]]] = {}; features: dict[str, list[str]] = {}

    for code, levels in sorted(files.items()):
        if 0 not in levels: continue
        excluded_codes = EXCLUDED_SUBDIVISIONS.get(code, frozenset())
        adm1 = _load(levels[1]) if 1 in levels else None
        if excluded_codes and adm1 is None:
            print(f"Note: no ADM1 file for {code} in {regions_dir}; can't exclude {', '.join(sorted(excluded_codes))}.")

        whole = adm1 or _load(levels[0]); border_rings[code] = _border_rings(whole, excluded_codes)
        features[code] = [regions_code.subdivision_name(code, (f.get('properties') or {}).get('shapeName') or '') for f in whole.get('features', [])]
        excluded = _excluded_bounds(adm1, excluded_codes)
        view_excluded_codes = COUNTRY_VIEW_EXCLUDED.get(code, frozenset())
        view_excluded = _excluded_bounds(adm1, view_excluded_codes)

        name = code
        polys: list[Poly] = []
        view_polys: list[Poly] = []
        for feature in _load(levels[0]).get('features', []):
            name = (feature.get('properties') or {}).get('shapeName') or name
            for poly in _polygons(feature.get('geometry')):
                if not poly or len(poly[0]) < 4 or _in_excluded(poly, excluded): continue
                projected = [[project(p[0], p[1]) for p in ring] for ring in poly]
                polys.append(projected)
                if not _in_excluded(poly, view_excluded): view_polys.append(projected)
                continent_fit.extend(xy for xy, p in zip(projected[0], poly[0]) if p[1] <= FIT_NORTH_LAT)

        if not polys: continue

        subs: list[tuple[str, list[Poly], list, int]] = []
        for n, feature in enumerate((adm1 or {}).get('features', [])):
            props = feature.get('properties') or {}
            if (props.get('shapeISO') or '').upper() in excluded_codes | view_excluded_codes: continue
            geo = [poly for poly in _polygons(feature.get('geometry')) if poly and len(poly[0]) >= 4]
            sub_polys = [[[project(p[0], p[1]) for p in ring] for ring in poly] for poly in geo]
            if sub_polys: subs.append((regions_code.subdivision_name(code, props.get('shapeName') or ''), sub_polys, geo, n))

        raw[code] = {'Name': name, 'Polys': polys, 'ViewPolys': view_polys or polys, 'Subs': subs}

    if not raw: return {}
    continent_fit.extend(project(lon, lat) for lon, lat in FIT_ANCHORS)
    if not continent_fit:   # nothing south of FIT_NORTH_LAT -- fall back to everything
        continent_fit = [p for v in raw.values() for poly in v['Polys'] for p in poly[0]]

    # Pass 2: continent view.
    to_continent, (c0x, c0y, s0) = _fit(continent_fit, MARGIN)

    order: dict[str, dict[int, int]] = {}                    # code -> feature number -> its place in Subs
    under: dict[str, tuple] = {}                             # code -> what its lines are placed by: (fit, subdivision outlines, clusters, view polygons)
    half = SIZE / 2
    countries: dict[str, dict[str, Any]] = {}
    sub_geo: dict[str, list[tuple[str, list | None]]] = {}   # code -> [(name, lon/lat polygons)] in Subs order
    continent_regions: list[tuple[str, list[Ring]]] = []      # (code, outline rings) in continent coords

    for code, entry in raw.items():
        # Out-of-frame land is kept: it scrolls into view during a zoom
        outline = _outline(entry['Polys'], to_continent)
        if outline is None: continue
        d, bbox, rings = outline
        continent_regions.append((code, rings))
        country: dict[str, Any] = {'Name': entry['Name'], 'D': d}
        hit = _hit(bbox, SMALL_COUNTRY_SIZE, HIT_RADIUS)
        if hit: country['Hit'] = hit

        # Pass 3: the country's own view in the same projection; outlying landmasses are pulled in first
        clusters = _compact(entry['ViewPolys'])
        view_polys = [_shift(poly, clusters) for poly in entry['ViewPolys']]
        to_country, (cix, ciy, si) = _fit([p for poly in view_polys for p in poly[0]], COUNTRY_MARGIN)
        k = si / s0
        country['View'] = [round(k, 5),
                           round(half * (1 - k) + (c0x - cix) * si, 3),
                           round(half * (1 - k) + (c0y - ciy) * si, 3)]
        # Enough for the browser to place any lon/lat in this view
        country['Fit'] = [round(cix, 7), round(ciy, 7), round(si, 4)]
        if any(dx or dy for _, dx, dy in clusters): country['Clusters'] = [[round(v, 7) for v in (*bb, dx, dy)] for bb, dx, dy in clusters]

        subs_out: list[dict[str, Any]] = []
        sub_sources = entry['Subs'] or [(entry['Name'], entry['ViewPolys'], None, 0)]   # no ADM1 file: one region
        for sub_name, sub_polys, geo, number in sub_sources:
            shifted = [_shift(poly, clusters) for poly in sub_polys]
            sub = _outline(shifted, to_country)
            if sub is None: continue
            sd, sbbox, srings = sub
            item: dict[str, Any] = {'Name': sub_name, 'D': sd, '_geo': geo, '_rings': srings, '_n': number}
            # An isolated subdivision is turned north-up by its tilt on the conic map
            if geo:
                lons = [p[0] for poly in geo for p in poly[0]]
                rot = project.convergence((min(lons) + max(lons)) / 2)
                if abs(rot) >= 0.5: item['Rot'] = round(rot, 2)

            zoom = min(max(ISOLATE_RADIUS / max(math.hypot(sbbox[2] - sbbox[0], sbbox[3] - sbbox[1]) / 2, 0.5), 1.0), ISOLATE_MAX_ZOOM)
            if zoom > FINE_OUTLINE_MIN_ZOOM:
                fine = _outline(shifted, to_country, tol=2 * SIMPLIFY_TOLERANCE / zoom,
                                min_area=MIN_RING_AREA / zoom ** 2, decimals=1 + math.ceil(math.log10(zoom)))
                if fine is not None and fine[0] != sd: item['DFine'] = fine[0]

            sub_hit = _hit(sbbox, SMALL_SUB_SIZE, SUB_HIT_RADIUS)
            if sub_hit: item['Hit'] = sub_hit
            subs_out.append(item)

        subs_out.sort(key=lambda s: s['Name'])
        sub_geo[code] = [(item['Name'], item.pop('_geo')) for item in subs_out]
        sub_rings = [item.pop('_rings') for item in subs_out]
        order[code] = {item.pop('_n'): i for i, item in enumerate(subs_out)}
        country['Subs'] = subs_out
        under[code] = ((cix, ciy, si), sub_rings, clusters, entry['ViewPolys'])
        countries[code] = country

    lines, around = _borders(border_rings)
    shapes = {code: [[order.get(code, {}).get(n, features[code][n]), *rings] for n, rings in by.items()] for code, by in around.items()}          # [place in Subs, or the name of one that is not there (Alaska), ring, ring...]

    result: dict[str, Any] = {
        'Size': SIZE,
        'Projection': [round(project.n, 10), round(project.F, 10), project.lon0],
        'ContinentFit': [round(c0x, 7), round(c0y, 7), round(s0, 4)],   # projected -> continent view
        'Countries': countries,
        'Borders':   {'Unit': BORDER_UNIT, 'Lines': lines, 'Shapes': shapes},          # taken out into a file of its own (js_bridge.split_outlines)
    }

    return {'result': result, 'fit': (c0x, c0y, s0), 'regions': continent_regions, 'under': under, 'sub_geo': sub_geo}

def _with_lines(land: dict[str, Any], stations, registries, modes) -> dict[str, Any]:
    if not land: return {}
    project = _LambertConformal(_STD_PARALLEL_1, _STD_PARALLEL_2, _CENTRAL_MERIDIAN)
    result = land['result']
    networks: dict[str, dict[str, list[tuple[np.ndarray, tuple]]]] = {}          # each polyline with its bounds
    for category, registry in (registries or {}).items():
        networks[category] = {
            mode: [(np.array(q), _bbox(q)) for q in ([project(lon, lat) for lat, lon in pl] for pl in polylines)]
            for mode, polylines in _line_network(registry).items()
        }

    for code, (fit, sub_rings, clusters, view_polys) in land['under'].items() if networks else ():
        # Grouped by subdivision index so an isolated subdivision draws alone
        lines = _region_lines(networks, _to_view(*fit), LINE_TOLERANCE_COUNTRY,
                              [(str(i), r) for i, r in enumerate(sub_rings)],
                              select=_country_line_selector(clusters, view_polys))
        if lines: result['Countries'][code]['Lines'] = lines

    if networks:
        # Grouped by country ('_' = at sea) so a focused country draws only its own lines
        result['Lines'] = _region_lines(networks, _to_view(*land['fit']), LINE_TOLERANCE_CONTINENT,
                                        land['regions'], keep_unassigned=True)
        lo, hi = LINE_WIDTH_RANGE
        used_modes = {m for by_mode in networks.values() for m in by_mode}
        result['LineModes'] = {
            m: [
                (modes or {}).get(m, {}).get('Color', '#888888'),
                round(min(hi, max(lo, float((modes or {}).get(m, {}).get('Weight', 3)) * LINE_WIDTH_PER_WEIGHT)), 2),
                (modes or {}).get(m, {}).get('zOrder', 0),
            ]
            for m in sorted(used_modes, key=lambda m: ((modes or {}).get(m, {}).get('zOrder', 0), m))
        }

    if stations: result['RegionIndex'] = _region_index(stations, land['sub_geo'])
    return result