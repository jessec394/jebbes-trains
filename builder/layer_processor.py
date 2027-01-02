"""Turns map data into the registry entries the frontend draws, for the simplified map or (with traced geometry) the detailed one"""

from __future__ import annotations

import math
from typing import Any, Callable

import numpy as np

from builder.line_paths import path_array
from core.route_analyzer import analyze_route_structure
from core.route_colors import route_color
from core.station_resolver import build_station_sequence, build_coordinate_sequence, base_of, becomes_at
from core.through import Links
from core.traced import traced_coords
from core.types import (
    LinesDict, StationDict, SegmentDict, ModeDict,
    Registry, RegistryEntry, PatternPayload, StationKey,
)

PLATFORM_TOL_M = 2.5      # a platform whose position is this close to a route's traced path is one the route stops at
SWITCH_TOL_M = 5.0        # a train that changes line does so where its path passes the stop it changes at this close

OnMap   = Callable[[str], bool]     # detailed map: platform key -> is it on the map being built (Present / Future)?

STRETCH = 32          # segments to a box

def _boxes(path) -> np.ndarray:
    """(south, west, north, east) of each STRETCH of a path, in columns"""
    a = path_array(path); at = np.arange(0, max(1, len(a) - 1), STRETCH); nxt = a[np.minimum(at + STRETCH, len(a) - 1)]          # (a stretch ends at the point the next one begins with)
    return np.concatenate([np.minimum(np.minimum.reduceat(a, at), nxt), np.maximum(np.maximum.reduceat(a, at), nxt)], axis=1).T

def _near_paths(p, paths: list, boxes: list[np.ndarray], tol_m: float) -> bool:
    """Is the point within tol_m of any path? A quick flat projection; only the stretches whose box comes that close are measured."""
    lat, lon = p[0], p[1]; kx, ky = 111320.0 * math.cos(math.radians(lat)), 110540.0
    dy, dx = tol_m / ky * 1.01, tol_m / kx * 1.01
    for path, (s, w, n, e) in zip(paths, boxes):
        for k in np.nonzero((s <= lat + dy) & (n >= lat - dy) & (w <= lon + dx) & (e >= lon - dx))[0].tolist():
            if _dist_to(p, path[k * STRETCH:(k + 1) * STRETCH + 1])[0] <= tol_m: return True

    return False

def _by_base(all_stations: StationDict) -> dict[str, list[StationKey]]:
    """Station -> its platforms"""
    out: dict[str, list[StationKey]] = {}
    for k in all_stations:
        if ' {' in k: out.setdefault(base_of(k), []).append(k)

    return out

def _platform_groups(seq: list[StationKey], explicit: list[list[StationKey]], all_stations: StationDict, by_base: dict[str, list[StationKey]],
                     paths: list[Any] | None, on_map: OnMap | None) -> list[list[StationKey]]:
    """The platforms the line really stops at per station: its stops, their alternatives and (detailed map) platforms the traced path runs through"""
    groups: dict[str, list[StationKey]] = {}
    for k in seq:
        if k in all_stations: groups.setdefault(base_of(k), []).append(k)

    for g in explicit:
        for k in g:
            if k in all_stations and k not in groups.setdefault(base_of(k), []): groups[base_of(k)].append(k)

    if paths:
        boxes = None          # made only when there is a platform to look for
        for b, members in list(groups.items()):
            for k in by_base.get(b, []):
                if k in members or not (on_map is None or on_map(k)): continue
                if boxes is None: boxes = [_boxes(pl) for pl in paths]
                if _near_paths(all_stations[k]['Location'], paths, boxes, PLATFORM_TOL_M): members.append(k)

    return [g for g in groups.values() if len(g) > 1]

def _shape_json(structure: dict, seq: list[StationKey]) -> dict:
    """A pattern's shape for the page, each stop given as its place in the pattern's list of stops (much smaller than the names)"""
    at: dict[StationKey, int] = {}
    for i, k in enumerate(seq): at.setdefault(k, i)
    ix = lambda ks: [at[k] for k in ks]
    if structure['Type'] != 'Branched': return {'Type': structure['Type'], 'Stations': ix(structure['Stations'])}
    return {'Type': 'Branched', 'Sections': [[s[0], *[ix(x) for x in s[1:]]] for s in structure['Sections']]}

def _dist_to(p, line) -> tuple[float, int, list[float]]:
    """-> (metres, segment, nearest point) from p to a polyline"""
    kx, ky, best = 111320.0 * math.cos(math.radians(p[0])), 110540.0, (math.inf, 0, list(p))
    for i in range(len(line) - 1):
        u, v = line[i], line[i + 1]
        ax, ay, bx, by = (u[1] - p[1]) * kx, (u[0] - p[0]) * ky, (v[1] - p[1]) * kx, (v[0] - p[0]) * ky
        dx, dy = bx - ax, by - ay; l2 = dx * dx + dy * dy
        t = 0.0 if not l2 else max(0.0, min(1.0, -(ax * dx + ay * dy) / l2)); d = math.hypot(ax + t * dx, ay + t * dy)
        if d < best[0]: best = (d, i, [u[0] + (v[0] - u[0]) * t, u[1] + (v[1] - u[1]) * t])

    return best

def _pass(line, p, start: int, nth: int):
    """-> (segment, point) where a polyline passes p for the nth time from segment `start` on, or None"""
    run = None
    for i in range(start, len(line) - 1):
        d, _, q = _dist_to(p, line[i:i + 2])
        if d <= SWITCH_TOL_M:
            if not run or d < run[0]: run = (d, i, q)
            continue

        if run:
            if nth == 1: return run[1], run[2]
            nth -= 1; run = None

    return (run[1], run[2]) if run and nth == 1 else None

def _through(seq: list[StationKey], becomes: list, owner: str, paths: list, closed: bool, where) -> list[dict]:
    """A train that changes line along its run -> each line's stretch [{line, stops, paths}] in running order; neighbouring stretches share the stop it changes at"""
    sw = becomes_at(seq, becomes)
    if len(sw) < len(becomes): print(f"  ! Becomes: '{becomes[len(sw)][0]}' is not a stop after the one before it")
    if closed and len(seq) > 1 and seq[-1] != seq[0]: seq = seq + [seq[0]]          # round from its last stop to its first
    cuts = [0] + [i for i, _, _ in sw] + [len(seq) - 1]
    parts = [{'line': ln, 'stops': seq[cuts[k]:cuts[k + 1] + 1], 'paths': []} for k, ln in enumerate([owner] + [ln for _, ln, _ in sw])]
    loose = []
    for pl in paths:          # each path cut where it passes the stops the train changes at, in order
        got, at = [], 0
        for k, (i, _, nth) in enumerate(sw):
            p = where(seq[i]); hit = p and _pass(pl, p, at, nth)
            if hit: got.append((k, *hit)); at = hit[0] + 1

        if not got: loose.append(pl); continue
        prev, pt, part = 0, None, got[0][0]
        for k, i, q in got:
            parts[part]['paths'].append(([pt] if pt else []) + [list(x) for x in pl[prev:i + 1]] + [q])
            prev, pt, part = i + 1, q, k + 1

        parts[part]['paths'].append([pt] + [list(x) for x in pl[prev:]])

    for pl in loose:          # a stretch of the way back stored on its own goes with the stretch it lies nearest
        mid = pl[len(pl) // 2]
        min(parts, key=lambda P: min((_dist_to(mid, q)[0] for q in P['paths'] if len(q) > 1), default=math.inf))['paths'].append(pl)

    if closed and len(parts) > 1 and parts[-1]['line'] == parts[0]['line']:          # it runs on round into the stretch it set out on
        last = parts.pop(); parts[0] = {'line': last['line'], 'stops': last['stops'] + parts[0]['stops'][1:], 'paths': last['paths'] + parts[0]['paths']}

    return parts

def _services(lines: LinesDict, category: str, segments: SegmentDict, nodes: StationDict, stations: StationDict,
              all_stations: StationDict, traced: dict[str, Any] | None) -> dict[tuple[str, str], list[dict]]:
    """(operator, line) -> what runs as it: its own patterns, and its stretch of any train that changes line along its run ('Becomes')"""
    out: dict[tuple[str, str], list[dict]] = {}
    where = lambda k: (all_stations.get(k) or {}).get('Location')
    for op, op_lines in lines.items():
        for line, cats in op_lines.items():
            for name, data in (cats.get(category) or {}).items():
                if traced is not None:          # the detailed map draws only what has been traced
                    paths = traced_coords(traced, op, line, category, name)
                    if not paths: continue
                else:
                    paths = [[[a, b] for a, b in build_coordinate_sequence(data, segments, nodes, stations)]]

                seq, svc = build_station_sequence(data, segments), {'name': name, 'data': data, 'mode': data['Mode'], 'ride': None, 'own': True}
                if not data.get('Becomes'):
                    out.setdefault((op, line), []).append({**svc, 'seq': seq, 'paths': paths}); continue

                parts = _through(seq, data['Becomes'], line, paths, traced is not None and not data.get('Shuttle'), where)
                for k, P in enumerate(parts):
                    ride = {'Key': f'{op}|{line}|{name}', 'Part': k, 'Lines': [Q['line'] for Q in parts]}
                    out.setdefault((op, P['line']), []).append({**svc, 'seq': P['stops'], 'paths': P['paths'], 'ride': ride, 'own': P['line'] == line})

    return out

def _patterns_payload(svcs: list[dict], all_stations: StationDict, by_base: dict[str, list[StationKey]], detailed: bool, on_map: OnMap | None) -> tuple[list[StationKey], list[PatternPayload]]:
    all_line_stations: dict[StationKey, None] = {}          # in the order they come, each once
    payload: list[PatternPayload] = []
    for s in svcs:
        seq, data = s['seq'], s['data']
        all_line_stations.update(dict.fromkeys(seq))
        # Alt: other platforms a stop may use; they belong to the line too (hover, search, pop-ups)
        bases = {base_of(k) for k in seq}
        alt = _platform_groups(seq, [[k for k in g if k in all_stations and (not s['ride'] or base_of(k) in bases)] for g in (data.get('Alt') or [])], all_stations, by_base,
                               s['paths'] if detailed else None, on_map)
        for g in alt: all_line_stations.update(dict.fromkeys(g[1:]))
        cyclic = detailed and (bool(s['ride']) or not data.get('Shuttle'))          # detailed routes return to their start, except a shuttle, which runs back over the same stops; a through train's stretch runs round by the other line
        shape = _shape_json(analyze_route_structure(seq, cyclic=cyclic), seq)          # the page draws it (web/sidebar.js)
        payload.append({"Name": data.get('Name') or s['name'], "Stations": seq, "Shape": shape, **({"Alt": alt} if alt else {}), **({"Ride": s['ride']} if s['ride'] else {})})          # the name it shows on this map (a Future extension may have its own)

    return list(all_line_stations), payload

def build_registry(
    lines:    LinesDict,
    stations: StationDict,
    nodes:    StationDict,
    segments: SegmentDict,
    modes:    ModeDict,
    category: str,                            # 'Fantasy' | 'Present'
    traced:   dict[str, Any] | None = None,   # None: the simplified map; the geometry document: the detailed map (traced patterns only)
    on_map:   OnMap | None = None,
    color_of: Callable[[str, str], str] | None = None,     # (operator, line) -> the route's own colour, for the Routes view
    short:    dict[tuple[str, str], str] | None = None,    # (operator, line) -> the short name set for its tags
) -> Registry:
    """Every line with patterns in `category` -> one registry entry, lowest mode zOrder first."""
    prefix = ('Line' if traced is None else 'Detailed') + category
    all_stations: StationDict = {**stations, **nodes}
    by_base = _by_base(all_stations)
    entries: list[tuple[int, RegistryEntry]] = []
    where_is: dict[tuple, tuple[str, int, PatternPayload]] = {}          # (operator, line, pattern) -> its line's Id, its place there, what the page gets of it

    for (operator, line_name), svcs in _services(lines, category, segments, nodes, stations, all_stations, traced).items():
        mode_id = next((x['mode'] for x in svcs if x['own']), svcs[0]['mode'])
        mode_settings = modes.get(mode_id)
        coords = [pl for x in svcs for pl in x['paths'] if len(pl) >= 2]          # one or more polylines per service
        if not coords: continue
        all_line_stations, payload = _patterns_payload(svcs, all_stations, by_base, traced is not None, on_map)
        z = modes[mode_id].get('zOrder', 0) if mode_id in modes else 0
        entries.append((z, {
            'Id':              f"{prefix}_{operator}_{line_name}".replace(" ", "_").replace("'", ""),
            'Color':           mode_settings['Color'],
            'RouteColor':      (color_of or route_color)(operator, line_name),
            'Weight':          mode_settings['Weight'],
            'Name':            line_name,
            **({'Short': short[operator, line_name]} if short and (operator, line_name) in short else {}),
            'Operator':        operator,
            'ModeId':          mode_id,
            'ModeName':        mode_settings['Name'],
            'ZIndex':          z * 100,
            'Patterns':        payload,
            'AllLineStations': all_line_stations,
            'Geometry':        {"Type": "polyline", "Coords": coords},
        }))
        for i, x in enumerate(svcs):
            if not x['ride']: where_is[operator, line_name, x['name']] = (entries[-1][1]['Id'], i, payload[i])

    for r, runs_on in (Links(lines, category, segments, all_stations, traced).all() if traced is not None else {}).items():          # 'Through': [[the index of its last stop, line Id, pattern, the index it goes on from there, 1: every train], ...]
        if r in where_is: where_is[r][2]['Through'] = [[i, *where_is[o][:2], j, int(every)] for i, o, j, every in runs_on if o in where_is]

    return [entry for _, entry in sorted(entries, key=lambda e: e[0])]