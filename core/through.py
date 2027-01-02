"""Through-running: where trains of one route run on as another at the station it ends at.

A pattern of the detailed map may hold 'Through': [(station, setting), ...], a setting for each end of the route:
    'All'    True: every route that matches there, now and later
    'With'   the lines [(operator, line), ...] picked by hand
    'Not'    the lines it never runs on as
    'Every', 'Some'  the lines that every train, or only some, runs on as, whatever would be taken for granted: every train only where each route has nothing but the other to run on as, on all of its platforms
A link counts whichever of its two routes it is set on, and 'Not' on either undoes it.
The service patterns of one line that match run on as one another without anything being set; 'Not' holding their own line undoes it for a pattern.

Two routes match at a station when both end there, they are of one mode, they share a platform, and they leave it by opposite ends.
"""
from __future__ import annotations
import math
from typing import Iterator

import numpy as np

from core.station_resolver import base_of, build_station_sequence
from core.traced import get_entry, traced_coords

Route = tuple[str, str, str]          # operator, line, pattern

ON_TRACK_M, STATION_M, PAST_M, TAIL_M = 40, 200, 60, 1500          # a path this near a platform's middle runs through it; the way a route leaves is told this far past the platform's end, or, when its trains run on to turn round, this far away
APART = -0.3          # how far two ways out of a platform must point apart (the cosine between them)

_WAYS: dict = {}          # the ways routes leave their stations, kept while their paths and platforms stay as they are (reading a whole path takes a while)

def setting(data: dict, station: str) -> dict:
    """What is set for a pattern's end at a station. READ ONLY"""
    return next((s for at, s in data.get('Through') or [] if at == station), {})

def _named(s: dict, field: str) -> set: return {tuple(x) for x in s.get(field) or []}

class Links:
    """The through-running of one map (category)"""

    def __init__(self, lines: dict, category: str, segments: dict, stations: dict, traced: dict):
        """stations: every stopping place, platforms as 'Station {platform}'"""
        self.lines, self.cat, self.segments, self.stations, self.traced = lines, category, segments, stations, traced
        self._stops: dict = {}; self._calls: dict | None = None; self._at: dict = {}; self._paths: dict = {}

    def data(self, r: Route) -> dict: return self.lines[r[0]][r[1]][self.cat][r[2]]

    def routes(self) -> Iterator[Route]:
        """Every route with a path; a train that changes line on its way ('Becomes') is drawn whole already and has no part in this"""
        for op, ls in self.lines.items():
            for ln, cats in ls.items():
                for pn, pd in (cats.get(self.cat) or {}).items():
                    if not pd.get('Becomes') and traced_coords(self.traced, op, ln, self.cat, pn): yield op, ln, pn

    def stops(self, r: Route) -> list[str]:
        if r not in self._stops: self._stops[r] = build_station_sequence(self.data(r), self.segments)
        return self._stops[r]

    def calling(self, station: str) -> list[Route]:
        """The routes that call at a station"""
        if self._calls is None:
            self._calls = {}
            for r in self.routes():
                for b in dict.fromkeys(base_of(k) for k in self.stops(r)): self._calls.setdefault(b, []).append(r)

        return self._calls.get(station, [])

    def at(self, r: Route, station: str) -> dict:
        """How a route uses a station: {visits: [(index it arrives at, index it leaves from)], ways: [the ways it leaves, as unit vectors], end}"""
        if (r, station) not in self._at: self._at[r, station] = self._use(r, station)
        return self._at[r, station]

    def platforms(self, r: Route, station: str) -> set[str]:
        """Every platform of a station a route's trains use"""
        keys = {k for k in self.stops(r) if base_of(k) == station}
        return keys | {k for g in self.data(r).get('Alt') or [] if keys & set(g) for k in g}

    def _use(self, r: Route, station: str) -> dict:
        seq = self.stops(r); n = len(seq); base = [base_of(k) for k in seq]; hits = [i for i in range(n) if base[i] == station]
        keys = {seq[i] for i in hits}
        visits: list = []
        for i in hits:
            if visits and visits[-1][1] == i - 1: visits[-1][1] = i
            else: visits.append([i, i])

        if len(visits) > 1 and visits[0][0] == 0 and visits[-1][1] == n - 1: visits[0][0] = visits.pop()[0]          # round from its last stop to its first
        back = any(base[i - 1] == base[(j + 1) % n] for i, j in visits)          # it goes back to the stop it came from
        ways = self._ways(r, keys, 0) if (back or 0 in hits or len(visits) == 1) and len(set(base)) > 1 else []
        if back and len(ways) > 1:          # its trains may run on past the platform to turn round
            far = self._ways(r, keys, TAIL_M)
            if len(far) == 1: ways = far

        return {'visits': [tuple(v) for v in visits], 'ways': ways, 'end': len(ways) == 1}

    def _path(self, r: Route) -> list:
        if r not in self._paths: self._paths[r] = [np.array([q[:2] for q in pl], dtype=float) for pl in traced_coords(self.traced, r[0], r[1], self.cat, r[2]) or []]
        return self._paths[r]

    def _ways(self, r: Route, keys: set, beyond: float) -> list:
        """The ways a route's path leaves its platforms, along the platform where its ends are known"""
        path = get_entry(self.traced, *r, self.cat); spots = [(k, (self.stations.get(k) or {}).get('Location'), (self.stations.get(k) or {}).get('Span')) for k in sorted(keys)]
        which = (r, self.cat, tuple(sorted(keys)), beyond); hit = _WAYS.get(which)
        if not hit or hit[0] is not path or hit[1] != spots: hit = _WAYS[which] = (path, spots, self._leaving(r, spots, beyond))
        return hit[2]

    def _leaving(self, r: Route, spots: list, beyond: float) -> list:
        out: list = []
        for _, at, span in spots:
            if not at: continue
            kx, ky = 111320 * math.cos(math.radians(at[0])), 111320; axis = None; half = 0.0
            if span and span[0] and span[1]:
                ax, ay = (span[1][1] - span[0][1]) * kx, (span[1][0] - span[0][0]) * ky; l = math.hypot(ax, ay)
                if l > 1: axis, half = (ax / l, ay / l), l / 2

            for x, y in self._exits(self._path(r), at, kx, ky, beyond or half + PAST_M):
                l = math.hypot(x, y); v = (x / l, y / l)
                if axis: s = 1 if v[0] * axis[0] + v[1] * axis[1] > 0 else -1; v = (axis[0] * s, axis[1] * s)
                if not any(v[0] * w[0] + v[1] * w[1] > 0.5 for w in out): out.append(v)

        return out

    def _exits(self, paths: list, at, kx: float, ky: float, far: float) -> Iterator[tuple[float, float]]:
        """Where paths that run through a place first get `far` meters from it, each way (meters east and north of it)"""
        for ways in self._passes(paths, at, kx, ky, ON_TRACK_M, far): yield from (w for w in ways if w)

    @staticmethod
    def _passes(paths: list, at, kx: float, ky: float, close: float, far: float) -> Iterator[tuple]:
        """Each time paths come within `close` of a place, in order: (where they were `far` meters from it before, and after), None where they start or end"""
        for p in paths:
            x, y = (p[:, 1] - at[1]) * kx, (p[:, 0] - at[0]) * ky
            dx, dy = np.diff(x), np.diff(y); l2 = dx * dx + dy * dy
            t = np.clip(-(x[:-1] * dx + y[:-1] * dy) / np.where(l2 == 0, 1, l2), 0, 1); near = np.hypot(x[:-1] + t * dx, y[:-1] + t * dy)
            here = np.flatnonzero(near < close); away = np.flatnonzero(np.hypot(x, y) >= far)
            if not len(here) or not len(away): continue
            for run in np.split(here, np.flatnonzero(np.diff(here) > 1) + 1):
                i = np.searchsorted(away, run[0], side='right') - 1; j = np.searchsorted(away, run[-1] + 1)
                yield (float(x[away[i]]), float(y[away[i]])) if i >= 0 else None, (float(x[away[j]]), float(y[away[j]])) if j < len(away) else None

    def matches(self, a: Route, b: Route, station: str) -> bool:
        """Do trains of a run on as b here by the rule?"""
        if a == b or self.data(a)['Mode'] != self.data(b)['Mode'] or not self.platforms(a, station) & self.platforms(b, station): return False
        A, B = self.at(a, station), self.at(b, station)
        return bool(A['end'] and B['end'] and A['ways'][0][0] * B['ways'][0][0] + A['ways'][0][1] * B['ways'][0][1] < APART)

    def link(self, a: Route, b: Route, station: str) -> str | None:
        """'some' or 'every' (of its trains) when a runs on as b here, else None"""
        if not self.linked(a, b, station): return None
        said = lambda field: b[:2] in _named(setting(self.data(a), station), field) or a[:2] in _named(setting(self.data(b), station), field)
        return 'some' if said('Some') else 'every' if said('Every') or self.obvious(a, b, station) else 'some'

    def obvious(self, a: Route, b: Route, station: str) -> bool:
        """Is it plain that every train runs through: each has only the other to run on as, and neither a platform the other does not use?"""
        A, B = self.at(a, station), self.at(b, station)
        only = lambda r: len({o if o[:2] == r[:2] else o[:2] for o in self.calling(station) if self.linked(r, o, station)}) == 1          # (patterns of its own line count one by one)
        return A['end'] and B['end'] and self.platforms(a, station) == self.platforms(b, station) and only(a) and only(b)

    def linked(self, a: Route, b: Route, station: str) -> bool:
        if a == b or not (self.at(a, station)['end'] or self.at(b, station)['end']): return False
        sides = [(setting(self.data(a), station), b[:2]), (setting(self.data(b), station), a[:2])]
        if any(other in _named(s, 'Not') for s, other in sides): return False
        return any(other in _named(s, 'With') for s, other in sides) or bool((a[:2] == b[:2] or any(s.get('All') for s, _ in sides)) and self.matches(a, b, station))

    def _toward(self, r: Route, i: int, station: str) -> tuple[float, float] | None:
        """The way from a station to a route's stop i, as the crow flies"""
        seq = self.stops(r); to = (self.stations.get(seq[i % len(seq)]) or {}).get('Location'); at = next(((self.stations.get(k) or {}).get('Location') for k in seq if base_of(k) == station), None)
        if not to or not at: return None
        x, y = (to[1] - at[1]) * math.cos(math.radians(at[0])), to[0] - at[0]; l = math.hypot(x, y)
        return (x / l, y / l) if l else None

    def _visit(self, r: Route, station: str, other: Route, leaving: bool) -> tuple[int, int]:
        """The visit of a route by which it goes on from another that ends there (leaving), or comes in to go on as it: the one on the far side from where that one runs"""
        use, seq = self.at(r, station), self.stops(r); visits = use['visits']; them = self.at(other, station); here = (self.stations.get(seq[visits[0][0]]) or {}).get('Location')
        if use['end'] or len(visits) == 1 or not here or not them['end']: return visits[0]
        kx = 111320 * math.cos(math.radians(here[0])); each = (list(self._passes([p], here, kx, 111320, STATION_M, STATION_M + PAST_M)) for p in self._path(r))          # one path for each choice of platforms
        ways = next(([w[leaving] for w in p] for p in each if len(p) == len(visits)), []); away = them['ways'][0]
        if ways and all(ways):          # told at the platforms: a train may come in by the end that points away from where it was
            c = [(x * away[0] + y * away[1]) / math.hypot(x, y) for x, y in ways]
            if max(c) - min(c) > 0.5: return visits[c.index(min(c))]

        far = self._toward(other, them['visits'][0][1] + 1, station); to = [self._toward(r, v[1] + 1 if leaving else v[0] - 1, station) for v in visits]          # it turns back there, by one end only: told by where the two head
        c = [w[0] * far[0] + w[1] * far[1] if w and far else 1 for w in to]
        return visits[c.index(min(c))]

    def all(self) -> dict[Route, list[tuple]]:
        """{route: [(the index of its last stop, the route it runs on as, the index it goes on from there, does every train), ...]}"""
        out: dict = {}; done = set(); kin: dict = {}
        for r in self.routes(): kin.setdefault(r[:2], []).append(r)
        for r in [r for rs in kin.values() for r in rs]:
            said = dict.fromkeys(at for at, _ in self.data(r).get('Through') or []); own = [o for o in kin[r[:2]] if o != r]
            for station in dict.fromkeys([*said, *(base_of(k) for k in self.stops(r) if own)]):
                here = self.calling(station)
                if r not in here: continue
                if station not in said: here = [o for o in own if o in here and self.platforms(r, station) & self.platforms(o, station)]          # nothing set: only its own line's patterns can go on from it
                for o in here:
                    if (station, *sorted((r, o))) in done or o == r: continue
                    done.add((station, *sorted((r, o)))); how = self.link(r, o, station)
                    if not how: continue
                    for a, b in ((r, o), (o, r)):
                        out.setdefault(a, []).append((self._visit(a, station, b, False)[0], b, self._visit(b, station, a, True)[1], how == 'every'))

        return out

    def ends(self, r: Route) -> list[dict]:
        """A route's ends as the tracer shows them: [{at, all, lines: [{line: (operator, line), match, state, by, own: for the route's own line, its patterns that match}], more: the other lines that call there}]; by: whether the link is set here ('here') or only on the other route ('there')"""
        out = []
        for station in dict.fromkeys(base_of(k) for k in self.stops(r)):
            if not self.at(r, station)['end']: continue
            s = setting(self.data(r), station); found: dict = {}; more = set()
            for o in self.calling(station):
                if o == r: continue
                match, how = self.matches(r, o, station), self.link(r, o, station)
                if not match and not how and (o[:2] == r[:2] or o[:2] not in _named(s, 'With')):
                    if o[:2] != r[:2]: more.add(o[:2])
                    continue

                f = found.setdefault(o[:2], {'line': o[:2], 'match': False, 'state': 'off', 'by': None}); f['match'] |= match
                if o[:2] == r[:2]: f.setdefault('own', []).append(o[2])
                if how and f['state'] != 'every': f['state'] = how
                if how: f['by'] = 'here' if o[:2] in _named(s, 'With') or ((s.get('All') or o[:2] == r[:2]) and match) else f['by'] or 'there'

            out.append({'at': station, 'all': bool(s.get('All')), 'lines': [found[k] for k in sorted(found)], 'more': sorted(more - set(found))})

        return out

# Changing it (on a copy of the map's Lines)

def _put(data: dict, station: str, s: dict) -> None:
    s = {k: v for k, v in s.items() if v}
    rest = [(at, x) for at, x in data.get('Through') or [] if at != station] + ([(station, s)] if s else [])
    if rest: data['Through'] = sorted(rest, key=lambda e: e[0])
    else: data.pop('Through', None)

def _change(data: dict, station: str, line: tuple, **on: bool) -> None:
    """Lines taken in (True) or left out (False) of a setting's lists: Not=True, With=False ..."""
    s = dict(setting(data, station))
    for field, want in on.items(): s[field] = sorted((_named(s, field) | {line}) if want else (_named(s, field) - {line}))
    _put(data, station, s)

def set_all(L: Links, r: Route, station: str, on: bool) -> None:
    """Every matching route, or only those picked by hand"""
    s = dict(setting(L.data(r), station)); s['All'] = bool(on); own = {r[:2]}; s['Not'] = sorted(_named(s, 'Not') & own)          # its own line's patterns are a setting of their own
    if not on:
        for f in ('Every', 'Some'): s[f] = sorted(_named(s, f) & (_named(s, 'With') | own))

    _put(L.data(r), station, s)

def set_line(L: Links, r: Route, station: str, line: tuple, state: str) -> None:
    """state: 'off', 'on' (every train or some, whichever is plain), 'some' or 'every'. The routes of the other line are changed too where their own setting says otherwise"""
    others = [o for o in L.calling(station) if o[:2] == line and o != r]
    if state not in ('off', 'on', 'some', 'every') or not others: raise ValueError('That line does not call here')
    for o in others: _change(L.data(o), station, r[:2], Not=False, Every=False, Some=False, **({'With': False} if state == 'off' else {}))
    _change(L.data(r), station, line, Not=False, Every=state == 'every', Some=state == 'some', **({'With': False} if state == 'off' else {}))
    linked = [o for o in others if L.linked(r, o, station)]
    if state == 'off':
        if linked: _change(L.data(r), station, line, Not=True)          # it would still be there by the rule
    elif not linked: _change(L.data(r), station, line, With=True)

def rename(lines: dict, to) -> None:
    """Every line named in a setting goes through to((operator, line)) -> its new name, or None when it is gone"""
    for ls in lines.values():
        for cats in ls.values():
            for ps in cats.values():
                for pd in ps.values():
                    for at, s in list(pd.get('Through') or []):
                        new = {k: sorted({to(tuple(x)) for x in v} - {None}) if isinstance(v, list) else v for k, v in s.items()}
                        if new != s: _put(pd, at, new)
