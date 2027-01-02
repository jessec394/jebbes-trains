"""Edits one pattern's stops: each route's stops are its own, an edit never reaches another route"""
from __future__ import annotations
import copy, difflib, os
from . import mapdata as M
from core import station_resolver as R
from core import through as TH
from core.station_resolver import base_of
from core.datafile import load_namespace_cached

def natkey(k: str):
    """Natural order of platform names (Track 2 before Track 10): the one order every platform set is kept in, so no platform of a stop is 'the' main one."""
    import re
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r'(\d+)', k.rstrip('}'))]

def wrapper_name(op, line, pat, cat): return f"~ {op} / {line} / {pat} / {cat}"

def stops_of(pd: dict, segs: dict, flat: dict) -> list[str]:
    """The stations / platforms a pattern stops at, in order (pass-through points and nodes excluded)."""
    return [k for k in R.build_station_sequence(pd, segs) if k in flat]

_FLAT: dict[str, tuple] = {}

def _flat_stations(path: str, ns: dict) -> dict:
    """Every stopping place of a map file, worked out once and kept until the file changes. READ ONLY."""
    hit = _FLAT.get(path)
    if not hit or hit[0] is not ns: hit = _FLAT[path] = (ns, _flat(ns))
    return hit[1]

def pattern_stops(path: str, op: str, line: str, cat: str, pat: str) -> dict:
    ns = load_namespace_cached(path); flat = _flat_stations(path, ns)          # read only
    pd = ns['Lines'][op][line][cat][pat]
    out = []; alts = {g[0]: list(g[1:]) for g in pd.get('Alt') or [] if len(g) > 1}      # a stop's other usable platforms
    links = _links(pd)
    for k in stops_of(pd, ns['Segments'], flat):
        base = base_of(k); raw = ns['Stations'].get(base, {})
        out.append({'key': k, 'alt': alts.get(k, []), 'set': sorted([k] + alts.get(k, []), key=natkey), 'name': base, 'platform': k[len(base) + 2:-1] if '{' in k else None, 'label': flat[k].get('Label', k), 'location': list(flat[k]['Location']),
                    'group': links.get(k) if links.get(k) in _groups(raw) else None,          # the platform group it uses, if it was given one
                    'platforms': sorted(raw.get('Platforms') or {}, key=natkey)})

    from core import route_colors as RC
    mine = RC.explicit(ns['Lines']); color = lambda ln: mine.get((op, ln)) or RC.auto(op, ln)
    keys = [s['key'] for s in out]
    becomes = [{'i': i, 'line': ln, 'color': color(ln)} for i, ln, _ in R.becomes_at(keys, pd.get('Becomes'))]          # where the train runs on as another line
    return {'stops': out, 'shuttle': bool(pd.get('Shuttle')), 'line': line, 'color': color(line), 'becomes': becomes, 'lines': sorted(ns['Lines'].get(op) or {})}

# A stop may use a platform group of its station ('Groups' of a pattern: [[the stop's key, the group's name]]): its platforms are then the group's, whatever they are at the time
ALL = '*'          # as a group's name: every platform of the station a train gets to from the station before without reversing on the way (TrackProject.reachable), now and later

def _groups(st: dict | None) -> dict:
    """A station's platform groups by name, ALL among them. READ ONLY."""
    st = st or {}; pl = list(st.get('Platforms') or {})
    return {**({ALL: pl} if pl else {}), **(st.get('Groups') or {})}

def _links(pd: dict) -> dict: return {k: g for k, g in pd.get('Groups') or []}

def _set_links(pd: dict, links: dict) -> None:
    if links: pd['Groups'] = [[k, g] for k, g in links.items()]
    else: pd.pop('Groups', None)

def _members(ns: dict, station: str, group: str, cat: str | None = None, without: str | None = None) -> list[str]:
    """The keys of a group's platforms, in the order every platform set is kept in (cat: only those on that map; without: a platform about to be deleted)"""
    ok = on_map(cat) if cat else lambda k: True
    keys = [f"{station} {{{p}}}" for p in _groups(ns['Stations'].get(station)).get(group) or [] if p != without]
    return sorted((k for k in keys if ok(k)), key=natkey)

def _uses(pd: dict, k: str) -> set: return {k} | {x for g in pd.get('Alt') or [] if g[0] == k for x in g[1:]}

def _tidy_links(pd: dict, segs: dict, ns: dict, cat: str, given: bool = False) -> None:
    """Links left behind by an edit go: the stop is no longer there, or was given platforms other than its group's (given: the edit was about a stop's platforms; otherwise they may well be only those of the group the route gets to)"""
    links = _links(pd)
    if not links: return
    keys = set(stops_of(pd, segs, _flat(ns)))
    same = lambda k, g: _uses(pd, k) in (set(_members(ns, base_of(k), g, cat)), set(_members(ns, base_of(k), g))) or not given and _uses(pd, k) <= set(_members(ns, base_of(k), g))
    _set_links(pd, {k: g for k, g in links.items() if k in keys and same(k, g)})

class _Nothing(Exception): pass

def held_by(path: str, station: str, platform: str) -> list[dict]:
    """The routes that keep a platform from being deleted: those stopping there, but for the ones that use all of the station's platforms and have another left on their map"""
    ns = load_namespace_cached(path); key, free = f"{station} {{{platform}}}", set()
    for op, line, cat, pat, pd in R.iter_patterns(ns['Lines']):
        links = {k: g for k, g in _links(pd).items() if base_of(k) == station}
        if ALL not in links.values() or not _members(ns, station, ALL, cat, platform): continue
        if all(links.get(k) == ALL for k in stops_of(pd, ns['Segments'], _flat_stations(path, ns)) if key in _uses(pd, k)): free.add((op, line, pat, 'Future' if cat == 'Fantasy' else 'Present'))

    return [r for r in M.routes_using(path, station, platform) if (r['operator'], r['line'], r['pattern'], r['map']) not in free]

def sync_groups(path: str, station: str, renamed: dict | None = None, without: str | None = None, fit=None, only=None) -> tuple[list[tuple], list[str]]:
    """Every stop using a platform group of this station gets the group's platforms as they are now -> (the routes whose platforms changed, what could not be done). renamed: {a group's old name: its new one}; without: a platform about to be deleted, left out of 'all platforms'; fit(op, line, pat, cat, stop, platforms): those of them the route gets to; only: just this route"""
    def members(ns, r, k, g):
        op, line, cat, pat = r; S = _members(ns, station, g, cat, without if g == ALL else None)
        return fit(op, line, pat, cat, k, S) if fit and len(S) > 1 else S

    ns = load_namespace_cached(path); routes, bad = [], []
    have, todo = _groups(ns['Stations'].get(station)), False          # looked over first: most edits leave every line as it is, and nothing is to be written
    for op, line, cat, pat, pd in R.iter_patterns(ns['Lines']):
        for k, g in _links(pd).items():
            if base_of(k) != station or only and only != (op, line, pat, cat): continue
            now = (renamed or {}).get(g, g); S = members(ns, (op, line, cat, pat), k, now) if now in have else None
            todo = todo or now != g or not S or set(S) != _uses(pd, k)

    if not todo: return routes, bad
    def go(segs, lns, ns):
        groups, touched = _groups(ns['Stations'].get(station)), False
        for op, line, cat, pat, _ in list(R.iter_patterns(lns)):
            pd = lambda: lns[op][line][cat][pat]
            for k, g in list(_links(pd()).items()):
                if base_of(k) != station or only and only != (op, line, pat, cat): continue
                now = (renamed or {}).get(g, g); links = _links(pd())
                if now not in groups: del links[k]; _set_links(pd(), links); touched = True; continue          # the group is gone: the stop keeps the platforms it had
                if now != g: links[k] = now; _set_links(pd(), links); touched = True
                S = members(ns, (op, line, cat, pat), k, now)
                if not S: bad.append(f"{op} / {line} / {pat}: none of {station if now == ALL else now}'s platforms is on its map, so it keeps the ones it had"); continue
                if set(S) == _uses(pd(), k): continue
                try:
                    if S[0] != k:
                        for _ in range(stops_of(pd(), segs, _flat(ns)).count(k)): _try_change(segs, lns, ns, op, line, cat, pat, {'swap': {'from': k, 'to': S[0]}})
                    _try_change(segs, lns, ns, op, line, cat, pat, {'alt': {'key': S[0], 'platforms': S[1:]}})
                    links = _links(pd()); links.pop(k, None); links[S[0]] = now; _set_links(pd(), links)
                except ValueError as e: bad.append(f"{op} / {line} / {pat}: {e}"); continue
                touched = True
                if (op, line, pat, cat) not in routes: routes.append((op, line, pat, cat))

        if not touched: raise _Nothing

    try: M.edit_wiring(path, go)
    except _Nothing: pass
    return routes, bad

def group_routes(path: str, station: str, group: str) -> list[tuple]:
    """[(operator, line, pattern, category)] of every route with a stop using this platform group"""
    return [(op, line, pat, cat) for op, line, cat, pat, pd in R.iter_patterns(load_namespace_cached(path)['Lines']) if any(g == group and base_of(k) == station for k, g in _links(pd).items())]

def group_stops(path: str) -> list[tuple]:
    """[(operator, line, pattern, category, station)] of every stop that uses a platform group of its station, or all of its platforms"""
    return [(op, line, pat, cat, base_of(k)) for op, line, cat, pat, pd in R.iter_patterns(load_namespace_cached(path)['Lines']) for k in _links(pd)]

def lines_at(path: str, station: str, cat: str) -> list[dict]:
    """Every line whose trains stop at a station on one of the maps, at any of its platforms, with the patterns that do. A train that changes line on its way counts as the line it is there"""
    ns = load_namespace_cached(path); flat = _flat_stations(path, ns); out: dict[tuple, list[str]] = {}          # read only
    for op, line, c, pat, pd in R.iter_patterns(ns['Lines']):
        if c != cat: continue
        keys = stops_of(pd, ns['Segments'], flat); hits = [i for i, k in enumerate(keys) if base_of(k) == station]
        if not hits: continue
        turns = [(0, line), *((i, ln) for i, ln, _ in R.becomes_at(keys, pd.get('Becomes') or []))]          # from which stop on it is which line
        for n, (a, ln) in enumerate(turns):
            b = turns[n + 1][0] if n + 1 < len(turns) else len(keys) - 1
            if any(a <= i <= b for i in hits) and (to := (line, pat)) not in (had := out.setdefault((op, ln), [])): had.append(to)

    return [{'operator': op, 'line': ln, 'runs': [{'line': l, 'pattern': p} for l, p in runs]} for (op, ln), runs in sorted(out.items(), key=lambda x: (x[0][0].lower(), natkey(x[0][1])))]

def reach_ahead(path: str, r: tuple, station: str, fit) -> None:
    """Works out which platforms of their groups a route's stops here use, so that sync_groups finds it ready"""
    ns = load_namespace_cached(path); op, line, pat, cat = r
    for k, g in _links(ns['Lines'][op][line][cat][pat]).items():
        if base_of(k) == station and len(S := _members(ns, station, g, cat)) > 1: fit(op, line, pat, cat, k, S)

def group_users(ns: dict) -> dict[tuple, list[str]]:
    """(station, group) -> the routes using it, on either map"""
    out: dict[tuple, list[str]] = {}
    for op, line, cat, pat, pd in R.iter_patterns(ns['Lines']):
        for k, g in _links(pd).items():
            to = out.setdefault((base_of(k), g), []); name = f"{op} — {line} — {pat}" + (' [Future]' if cat == 'Fantasy' else '')
            if name not in to: to.append(name)

    return out

_FLAT_OF = (None, None)
def _flat(ns) -> dict:
    """Every stopping place of the map being read: worked out once for it, however many changes an edit makes"""
    global _FLAT_OF
    of, flat = _FLAT_OF
    if of is not ns['Stations']: flat = R.normalize_stations(ns['Stations']); _FLAT_OF = (ns['Stations'], flat)
    return flat

def _change_stops(segs, lns, ns, op: str, line: str, cat: str, pat: str, change: dict) -> None:
    """change: {'swap': {'from', 'to'}} | {'alt': {'key', 'platforms': [other platforms the stop may use]}} | {'skip': key} | {'add': {'key', 'near', 'side': 'before'|'after'}}"""
    flat = _flat(ns); coords = {**{k: v['Location'] for k, v in ns['Nodes'].items() if isinstance(v, dict) and 'Location' in v},
                                                       **{k: v['Location'] for k, v in flat.items()}}
    pd = lns[op][line][cat][pat]; W = wrapper_name(op, line, pat, cat)
    was = stops_of(pd, segs, flat); want = list(was)
    A = [list(g) for g in pd.get('Alt') or []]                  # groups of platforms one stop may use: [the stop's own key, the others...]
    if 'shuttle' in change:                                     # trains shuttle back and forth on each track: every platform of each stop is used, one route per track
        if not change['shuttle']: pd.pop('Shuttle', None); return
        pd['Shuttle'] = True
        own = change.get('platforms') or {}                       # the platforms on the shuttle's own tracks, when the caller worked them out
        for k in dict.fromkeys(was):
            base = base_of(k); plats = [x for x in (own.get(k) or flat) if '{' in x and x.split(' {')[0] == base and x != k and x in flat]
            if plats: A = [g for g in A if g[0] != k] + [[k] + sorted(plats, key=natkey)]

        _set_alt(pd, A); return

    if 'alt' in change:
        k = change['alt']['key']; more = [x for x in change['alt'].get('platforms') or [] if x != k]
        if k not in was: raise ValueError(f"this route does not stop at '{k}'")
        base = base_of(k)
        for x in more:
            if x not in flat or x.split(' {')[0] != base: raise ValueError(f"'{x}' is not a platform of {base}")

        A = [g for g in A if g[0] != k]
        if more: A.append([k] + list(dict.fromkeys(more)))
        _set_alt(pd, A); return

    if 'swap' in change:                                        # the stop is now another platform: its group follows
        a, b = change['swap']['from'], change['swap']['to']
        A = [[b] + [x for x in g[1:] if x != b] if g[0] == a else g for g in A]; _set_alt(pd, A)
        links = _links(pd)
        if a in links: links[b] = links[a]; _set_links(pd, links)
    elif 'skip' in change:
        A = [g for g in A if g[0] != change['skip']]; _set_alt(pd, A)

    if 'order' in change:                                        # the exact list of stops (a route that stops at one platform more than once)
        new = list(change['order'])
        if any(k not in flat for k in new): raise ValueError("unknown stop in that order")
        _drop(segs, W); segs[W] = {'F': new}; pd['Stations'] = W
        _verify(R, pd, segs, flat, ns, coords, change, new); return

    if pd['Stations'] != W and (not was or _owned(segs, lns, pd['Stations'], (op, line, cat, pat))):
        want = _direct(segs, pd['Stations'], change, flat, want)        # the stop list is only this route's: edit it itself
        _verify(R, pd, segs, flat, ns, coords, change, want); return

    def own_list(new):                                          # a stop that repeats cannot be told apart by name: the route gets the exact list
        _drop(segs, W); segs[W] = {'F': list(new)}; pd['Stations'] = W
        _verify(R, pd, segs, flat, ns, coords, change, new)

    n = int(change.get('nth') or (change.get('add') or {}).get('nth') or 0)
    if 'swap' in change and was.count(change['swap']['from']) > 1:
        a, b = change['swap']['from'], change['swap']['to']
        if b not in flat: raise ValueError(f"unknown stop '{b}'")
        new = list(was); new[_nth(new, a, n)] = b; return own_list(new)

    if 'skip' in change and was.count(change['skip']) > 1:
        new = list(was); del new[_nth(new, change['skip'], n)]; return own_list(new)

    if 'add' in change and change['add'].get('near') and was.count(change['add']['near']) > 1 and change['add']['key'] in flat:
        k, near, side = change['add']['key'], change['add']['near'], change['add'].get('side', 'after')
        new = list(was); i = _nth(new, near, n); at = i + 1 if side == 'after' else i; _no_repeat(new, at, k); new.insert(at, k); return own_list(new)

    if pd['Stations'] != W:
        segs[W] = {'F': [pd['Stations']]}; pd['Stations'] = W

    w = segs[W]; swaps = [tuple(x) for x in w.get('Swap', [])]
    def origin(k): return next((o for o, n in swaps if n == k and n not in segs), k)
    if 'swap' in change:
        a, b = change['swap']['from'], change['swap']['to']
        if b not in flat: raise ValueError(f"unknown stop '{b}'")
        o = origin(a); swaps = [x for x in swaps if x[0] != o or x[1] in segs]
        if b != o: swaps.append((o, b))
        want[want.index(a)] = b
    elif 'skip' in change:
        k = change['skip']; o = origin(k)
        mini = next((m for anchor, m in swaps if m in segs and m.startswith(W + ' +') and o in segs[m]['F'] and o != anchor), None)
        if mini:                                                # a stop added here: take the addition away
            if any(x[0] == o for x in swaps if x[1] != mini and x[1] in segs): raise ValueError("remove the stops added after this one first")
            F = segs[mini]['F']; anchor = next(a for a, m in swaps if m == mini); anchor_k = next((n for oo, n in swaps if oo == anchor and n not in segs), anchor)
            swaps = [x for x in swaps if x[1] != mini and not (x[0] == o and x[1] not in segs)]; _drop_one(segs, mini)
            after = F[0] == anchor
            hit = [i for i, x in enumerate(want) if x == k and ((after and i > 0 and want[i - 1] == anchor_k) or (not after and i + 1 < len(want) and want[i + 1] == anchor_k))]
            del want[hit[0] if hit else want.index(k)]; k = None             # the added visit goes; any other visit of the same stop stays
        else:
            swaps = [x for x in swaps if not (x[1] == k and x[1] not in segs)]
            w['Skip'] = sorted(set(w.get('Skip', [])) | {o}); want[:] = [x for x in want if x != k]
    elif 'add' in change:
        k, near, side = change['add']['key'], change['add'].get('near'), change['add'].get('side', 'after')
        if k not in flat: raise ValueError(f"unknown stop '{k}'")
        if k in w.get('Skip', []):                              # taking a skipped stop back: it returns where it was
            w['Skip'] = [x for x in w['Skip'] if x != k]; want = None
        elif near is None: raise ValueError("choose the stop to add it next to")
        else:
            o = origin(near); n = 1
            while f'{W} +{n}' in segs: n += 1
            m = f'{W} +{n}'; segs[m] = {'F': [o, k] if side == 'after' else [k, o]}; swaps.append((o, m))
            i = _nth(want, near, change['add'].get('nth')); at = i + 1 if side == 'after' else i
            _no_repeat(want, at, k); want.insert(at, k)

    w['Swap'] = swaps
    if not w['Swap']: del w['Swap']
    if not w.get('Skip'): w.pop('Skip', None)
    if set(w) == {'F'}: pd['Stations'] = w['F'][0]; _drop(segs, W)
    _verify(R, pd, segs, flat, ns, coords, change, want)

def _edit_pattern_stops(path: str, op: str, line: str, cat: str, pat: str, change: dict) -> dict:
    return M.edit_wiring(path, lambda segs, lns, ns: _change_stops(segs, lns, ns, op, line, cat, pat, change))

def _try_change(segs, lns, ns, op, line, cat, pat, change) -> None:
    """One change, or when it cannot be written the tidy way, the exact list of stops it should give; nothing is changed when both fail"""
    W, pats = wrapper_name(op, line, pat, cat), lns[op][line][cat]
    mine = lambda: {k for k in segs if k == W or k.startswith(W + ' +') or k == pats[pat].get('Stations')}
    kept, pd = {k: copy.deepcopy(segs[k]) for k in mine() if k in segs}, copy.deepcopy(pats[pat])
    def back():
        for k in mine() | set(kept):
            if k in kept: segs[k] = copy.deepcopy(kept[k])
            else: segs.pop(k, None)

        pats[pat] = copy.deepcopy(pd)

    try: return _change_stops(segs, lns, ns, op, line, cat, pat, change)
    except ValueError as first:
        back(); want = _wanted(stops_of(pats[pat], segs, _flat(ns)), change)          # a real mistake raises here, with its own message
        if want is None: raise
        try: return _change_stops(segs, lns, ns, op, line, cat, pat, {'order': want})
        except ValueError: back(); raise first

def plan_stops(path: str, op: str, line: str, cat: str, pat: str, plan: list[dict]) -> dict:
    """The whole list of stops as it should be, [{'key', 'set': [the platforms it uses] | None}], written in one go: the stops that went, then the new ones, then the platforms"""
    plan = [x for i, x in enumerate(plan) if not i or plan[i - 1]['key'] != x['key']]          # two in a row are one stop
    want = [x['key'] for x in plan]
    def go(segs, lns, ns):
        flat = _flat(ns); pd = lambda: lns[op][line][cat][pat]
        do = lambda change: _try_change(segs, lns, ns, op, line, cat, pat, change)
        now = lambda: stops_of(pd(), segs, flat)
        for k in want:
            if k not in flat: raise ValueError(f"unknown stop '{k}'")

        was = now()
        if was != want and want and was:
            try:
                steps = difflib.SequenceMatcher(None, was, want, autojunk=False).get_opcodes()
                for tag, i1, i2, j1, j2 in reversed(steps):          # from the end, so the places before stay right
                    for i in range(i2 - 1, i1 - 1, -1) if tag in ('delete', 'replace') else (): do({'skip': was[i], 'nth': was[:i].count(was[i])})
                    if tag not in ('insert', 'replace'): continue
                    head = was[:i1]
                    for j in range(j1, j2):
                        do({'add': {'key': want[j], 'near': head[-1], 'side': 'after', 'nth': head[:-1].count(head[-1])} if head else {'key': want[j], 'near': now()[0], 'side': 'before', 'nth': 0}})
                        head = head + [want[j]]
            except (ValueError, IndexError): pass          # the exact order below says it

        if now() != want: do({'order': want})
        for i, x in enumerate(plan):
            s = sorted(dict.fromkeys(x.get('set') or []), key=natkey)
            if x.get('group'):
                s = _members(ns, base_of(x['key']), x['group'], cat)
                if not s: raise ValueError(f"'{base_of(x['key']) if x['group'] == ALL else x['group']}' has no platform on this map")

            if not s: continue
            k, n = x['key'], want[:i].count(x['key'])
            if s[0] != k: do({'swap': {'from': k, 'to': s[0]}, 'nth': n}); want[i] = s[0]
            do({'alt': {'key': s[0], 'platforms': s[1:]}})
            links = _links(pd()); links.pop(s[0], None)
            if x.get('group'): links[s[0]] = x['group']
            _set_links(pd(), links)

        _tidy_links(pd(), segs, ns, cat)

    return M.edit_wiring(path, go)

def _wanted(keys: list, change: dict):
    """The exact list of stops a change should give (None: not a change of the list)."""
    new = list(keys)
    if 'add' in change:
        k, near, side, n = change['add']['key'], change['add'].get('near'), change['add'].get('side', 'after'), change['add'].get('nth')
        if near is None or near not in new: at = len(new)
        else: i = _nth(new, near, n); at = i + 1 if side == 'after' else i

        _no_repeat(new, at, k); new.insert(at, k)
    elif 'skip' in change:
        del new[_nth(new, change['skip'], change.get('nth'))]
    elif 'swap' in change:
        a, b = change['swap']['from'], change['swap']['to']; new[_nth(new, a, change.get('nth'))] = b
    else: return None

    return [x for i, x in enumerate(new) if not i or new[i - 1] != x]

def edit_pattern_stops(path: str, op: str, line: str, cat: str, pat: str, change: dict) -> dict:
    """Applies one stop-list change to this route only"""
    if 'becomes' in change:                                  # {'becomes': {'key', 'nth', 'line'}}: the train leaves that visit of the stop as that line (None: as whatever it ran as before)
        def go(segs, lns, ns):
            pd = lns[op][line][cat][pat]; keys = stops_of(pd, segs, _flat(ns)); b = change['becomes']
            hits = [i for i, k in enumerate(keys) if k == b['key']]
            if not hits: raise ValueError(f"this route does not stop at '{b['key']}'")
            at = {i: ln for i, ln, _ in R.becomes_at(keys, pd.get('Becomes'))}; i = hits[min(int(b.get('nth') or 0), len(hits) - 1)]
            if b.get('line'): at[i] = b['line']
            else: at.pop(i, None)
            new = R.becomes_list(keys, line, at)
            if new: pd['Becomes'] = new
            else: pd.pop('Becomes', None)

        return M.edit_wiring(path, go)

    if 'set' in change:                                      # {'set': {'key', 'platforms': [every platform this stop uses]}}: all equal; kept in natural order
        k = change['set']['key']; S = sorted(dict.fromkeys(change['set'].get('platforms') or []), key=natkey)
        if not S: raise ValueError("a stop needs at least one platform")
        def go(segs, lns, ns):
            if S[0] != k: _try_change(segs, lns, ns, op, line, cat, pat, {'swap': {'from': k, 'to': S[0]}, 'nth': change.get('nth')})
            _try_change(segs, lns, ns, op, line, cat, pat, {'alt': {'key': S[0], 'platforms': S[1:]}})
            _tidy_links(lns[op][line][cat][pat], segs, ns, cat, True)

        return M.edit_wiring(path, go)

    def go(segs, lns, ns):
        _try_change(segs, lns, ns, op, line, cat, pat, change); _tidy_links(lns[op][line][cat][pat], segs, ns, cat, 'alt' in change or 'swap' in change)

    return M.edit_wiring(path, go)

def _nth(lst: list, k, n: int = 0) -> int:
    """Index of the n-th occurrence of k in lst (a route may stop at one platform several times)."""
    hits = [i for i, x in enumerate(lst) if x == k]
    if not hits: raise ValueError(f"no stop '{k}' here")
    return hits[min(max(int(n or 0), 0), len(hits) - 1)]

def _no_repeat(want: list, i: int, k: str):
    """A stop cannot directly follow itself: two in a row are one stop."""
    if (i > 0 and want[i - 1] == k) or (i < len(want) and want[i] == k):
        raise ValueError("a stop cannot come straight after itself: put another stop between them")

def _set_alt(pd: dict, groups: list):
    groups = [g for g in groups if len(g) > 1]
    if groups: pd['Alt'] = groups
    else: pd.pop('Alt', None)

def _drop(segs: dict, W: str):
    for k in [k for k in segs if k == W or k.startswith(W + ' +')]: del segs[k]

def _drop_one(segs: dict, k: str): segs.pop(k, None)

def _owned(segs: dict, lns: dict, seg: str, me: tuple) -> bool:
    """True when no other route and no other segment uses this stop list."""
    for op, ls in lns.items():
        for ln, cs in ls.items():
            for c, ps in cs.items():
                for pn, p in ps.items():
                    if (op, ln, c, pn) != me and p.get('Stations') in (seg, wrapper_name(op, ln, pn, c)) and (p['Stations'] == seg or (segs.get(p['Stations'], {}).get('F') or [None])[0] == seg): return False

    return not any(seg in (x[4:] if x[:4] in ('[R] ', '[X] ') else x) for k, d in segs.items() if k != seg for key in ('F', 'L', 'R') for x in d.get(key, []))

def _direct(segs: dict, seg: str, change: dict, flat: dict, want: list):          # -> the stops to expect (None: just check the added one is there)
    """Edit the segment's own F list: the stop is found as an item there (a stop that comes from a nested segment is edited in that segment)."""
    F = segs[seg].setdefault('F', [])
    def at(k, n=0):
        hits = [i for i, x in enumerate(F) if x == k or x == '[X] ' + k]
        if not hits: raise ValueError(f"'{k}' comes from a segment inside this one; nothing written")
        return hits[min(max(int(n or 0), 0), len(hits) - 1)]

    if 'swap' in change:
        a, b = change['swap']['from'], change['swap']['to']
        if b not in flat: raise ValueError(f"unknown stop '{b}'")
        n = int(change.get('nth') or 0); F[at(a, n)] = b; want[_nth(want, a, n)] = b
    elif 'skip' in change:
        k = change['skip']; n = int(change.get('nth') or 0); i = at(k, n); del F[i]; del want[_nth(want, k, n)]
        if 0 < i < len(F) and F[i - 1] == F[i]: del F[i]                       # the two neighbours were the same stop: now they are one
    elif 'add' in change:
        k, near, side = change['add']['key'], change['add'].get('near'), change['add'].get('side', 'after')
        if k not in flat: raise ValueError(f"unknown stop '{k}'")
        n = int(change['add'].get('nth') or 0)
        if '[X] ' + k in F and k not in want: F[F.index('[X] ' + k)] = k; return None            # a point the route passes becomes a stop
        elif near is None: _no_repeat(want, len(want), k); F.append(k); want.append(k)
        else:
            j = _nth(want, near, n); jj = j + 1 if side == 'after' else j; _no_repeat(want, jj, k)
            i = at(near, n); F.insert(i + 1 if side == 'after' else i, k)
            want.insert(jj, k)

    return want

def _verify(R, pd, segs, flat, ns, coords, change, want):
    got = stops_of(pd, segs, flat)
    if want is None:
        if change['add']['key'] not in got: raise ValueError("that stop is not on this pattern's path; nothing written")
    elif got != [x for i, x in enumerate(want) if not i or want[i - 1] != x]: raise ValueError("that would not give the intended stops here (a Keep list in a shared segment filters it); nothing written")

    if 'add' in change or 'swap' in change:
        seq = R.build_coordinate_sequence(pd, segs, ns['Nodes'], flat)
        need = coords[change['add']['key'] if 'add' in change else change['swap']['to']]
        if tuple(need) not in [tuple(c) for c in seq]: raise ValueError("that stop is not on this pattern's path; nothing written")

def on_map(cat: str):
    """key -> is that station / platform on the map of category `cat` (the tracer's Present / Future setting)"""
    from . import availability as AV
    only, view = AV.current(), 'future' if cat == 'Fantasy' else 'present'
    def ok(key):
        stn, _, pl = key.partition(' {')
        return AV.effective(only, stn, pl[:-1] if pl.endswith('}') else pl or None) in ('both', view)

    return ok

def leave_map(path: str, station: str) -> tuple[dict, list[str]]:
    """Routes stopping at platforms of this station that are not on their own map: each such stop keeps those of its platforms that are, or goes; all in one write -> ({route: {old stop: new stop | None}}, what could not be done)"""
    ok, out, bad = {c: on_map(c) for c in ('Present', 'Fantasy')}, {}, []
    def first_off(pd, segs, ns, cat):
        keys = stops_of(pd, segs, _flat(ns))
        return keys, next((i for i, k in enumerate(keys) if base_of(k) == station and not all(ok[cat](x) for x in _uses(pd, k))), None)

    ns = load_namespace_cached(path)
    off = [(op, line, pat, cat) for op, line, cat, pat, pd in R.iter_patterns(ns['Lines']) if cat in ok and first_off(pd, ns['Segments'], ns, cat)[1] is not None]
    if not off: return out, bad
    def go(segs, lns, ns):
        for op, line, pat, cat in off:
            change = lambda c: _try_change(segs, lns, ns, op, line, cat, pat, c)
            try:
                for _ in range(100):
                    pd = lns[op][line][cat][pat]; keys, i = first_off(pd, segs, ns, cat)
                    if i is None: break
                    k, done = keys[i], out.setdefault((op, line, pat, cat), {}); nth, keep = keys[:i].count(k), sorted((x for x in _uses(pd, k) if ok[cat](x)), key=natkey)
                    if not keep: change({'skip': k, 'nth': nth}); done[k] = None
                    else:
                        if keep[0] != k: change({'swap': {'from': k, 'to': keep[0]}, 'nth': nth}); done[k] = keep[0]
                        change({'alt': {'key': keep[0], 'platforms': keep[1:]}})

                    _tidy_links(lns[op][line][cat][pat], segs, ns, cat, bool(keep))
            except ValueError as e: bad.append(f"{op} / {line} / {pat}: {e}")

        if not out: raise _Nothing

    try: M.edit_wiring(path, go)
    except _Nothing: pass
    return out, bad

def fit_to_map(path: str, op: str, line: str, pat: str, cat: str) -> dict:
    """A copied route keeps only the platforms on its own map: a stop off it moves to one of its other platforms that is on it, or goes -> {old key: new key | None}"""
    ok, done = on_map(cat), {}
    for _ in range(500):
        st = pattern_stops(path, op, line, cat, pat)['stops']
        bad = next((i for i, s in enumerate(st) if not ok(s['key']) or not all(ok(x) for x in s['alt'])), None)
        if bad is None: return done
        s = st[bad]; k = s['key']; nth = sum(1 for x in st[:bad] if x['key'] == k)
        keep = [x for x in s['set'] if ok(x)]
        if not keep:
            edit_pattern_stops(path, op, line, cat, pat, {'skip': k, 'nth': nth}); done[k] = None
        else:
            edit_pattern_stops(path, op, line, cat, pat, {'set': {'key': k, 'platforms': keep}, 'nth': nth})
            if keep[0] != k: done[k] = keep[0]

    return done

def copy_route(path: str, op: str, line: str, pat: str, src: str, dst: str) -> dict:
    """The pattern of category `dst` becomes the same service as the one of category `src` (its stops and platform choices): a route put on both maps starts identical."""
    import copy
    def go(segs, lns, ns):
        cats = lns[op][line]
        if pat not in (cats.get(src) or {}) or pat not in (cats.get(dst) or {}): raise ValueError("both versions of the route must exist")
        s_pd, d_pd = cats[src][pat], cats[dst][pat]
        Ws, Wd = wrapper_name(op, line, pat, src), wrapper_name(op, line, pat, dst)
        for k in [k for k in segs if k == Wd or k.startswith(Wd + ' +')]: del segs[k]
        ren = {k: Wd + k[len(Ws):] for k in segs if k == Ws or k.startswith(Ws + ' +')}
        for k, nk in ren.items(): segs[nk] = M._rewrite(copy.deepcopy(segs[k]), ren)
        for k, v in s_pd.items():
            if k not in ('Mode', 'Name'): d_pd[k] = M._rewrite(copy.deepcopy(v), ren)          # each version keeps its own mode and its own name

        for k in [k for k in d_pd if k not in s_pd and k not in ('Mode', 'Name')]: del d_pd[k]

    return M.edit_wiring(path, go)

def copy_pattern(path: str, op: str, line: str, src_pat: str, src_cat: str, dst_pat: str, dst_cat: str) -> dict:
    """Pattern dst_pat (dst_cat) of a line becomes the same service as src_pat (src_cat): its stops and platform choices; a stop list they share stays shared"""
    import copy
    from .routes import segment_name
    def go(segs, lns, ns):
        cats = lns[op][line]
        if src_pat not in (cats.get(src_cat) or {}) or dst_pat not in (cats.get(dst_cat) or {}): raise ValueError("both patterns must exist")
        s_pd, d_pd = cats[src_cat][src_pat], cats[dst_cat][dst_pat]
        Ws, Wd = wrapper_name(op, line, src_pat, src_cat), wrapper_name(op, line, dst_pat, dst_cat)
        for k in [k for k in segs if k == Wd or k.startswith(Wd + ' +')]: del segs[k]
        ren = {k: Wd + k[len(Ws):] for k in segs if k == Ws or k.startswith(Ws + ' +')}
        for k, nk in ren.items(): segs[nk] = M._rewrite(copy.deepcopy(segs[k]), ren)
        own = d_pd.get('Stations')
        for k, v in s_pd.items():
            if k not in ('Mode', 'Name'): d_pd[k] = M._rewrite(copy.deepcopy(v), ren)          # each pattern keeps its own mode and its own name

        for k in [k for k in d_pd if k not in s_pd and k not in ('Mode', 'Name')]: del d_pd[k]
        used = {p['Stations'] for ls in lns.values() for cs in ls.values() for ps in cs.values() for p in ps.values()}
        if own == segment_name(op, line, dst_pat) and own not in used and segs.get(own) == {'F': []}: del segs[own]          # its own empty stop list is not needed

    return M.edit_wiring(path, go)

def rename_operator(path: str, old: str, new: str) -> list[tuple]:
    """Operator `old` is called `new`: its lines on both maps, and the stop lists named after its routes; -> (line, pattern, map) of every route it runs"""
    new, done = (new or '').strip(), []
    def go(segs, lns, ns):
        if old not in lns: raise ValueError("no such operator")
        if not new or '"' in new or ' / ' in new: raise ValueError("an operator needs a name, without double quotes or ' / '")
        if new == old: return
        if new in lns: raise ValueError(f"there is already an operator called '{new}'")
        pre, wpre = old + ' / ', '~ ' + old + ' / '                        # stop lists named after its routes: 'op / line / pattern' and '~ op / line / pattern / map'
        ren = {k: new + ' / ' + k[len(pre):] if k.startswith(pre) else '~ ' + new + ' / ' + k[len(wpre):] for k in segs if k.startswith(pre) or k.startswith(wpre)}
        items = list(segs.items()); segs.clear()
        for k, v in items: segs[ren.get(k, k)] = M._rewrite(v, ren)

        items = list(lns.items()); lns.clear()                                 # same place in the list, new name
        for o, ls in items: lns[new if o == old else o] = ls

        TH.rename(lns, lambda l: (new, l[1]) if l[0] == old else l)

        for ls in lns.values():
            for cs in ls.values():
                for ps in cs.values():
                    for pn in ps: ps[pn] = M._rewrite(ps[pn], ren)

        done.extend((ln, pn, c) for ln, cs in lns[new].items() for c, ps in cs.items() for pn in ps)

    M.edit_wiring(path, go)
    return done

def rename_line(path: str, op: str, old: str, new: str) -> list[tuple]:
    """Line `old` of an operator is called `new`: on both maps, with the stop lists named after its routes; -> (pattern, map) of every route on it"""
    new, done = (new or '').strip(), []
    def go(segs, lns, ns):
        ls = lns.get(op, {})
        if old not in ls: raise ValueError("no such line")
        if not new or '"' in new or ' / ' in new: raise ValueError("a line needs a name, without double quotes or ' / '")
        if new == old: return
        if new in ls: raise ValueError(f"{op} already runs a line called '{new}'")
        pre, wpre = f"{op} / {old} / ", f"~ {op} / {old} / "                   # stop lists named after its routes: 'op / line / pattern' and '~ op / line / pattern / map'
        ren = {k: f"{op} / {new} / " + k[len(pre):] if k.startswith(pre) else f"~ {op} / {new} / " + k[len(wpre):] for k in segs if k.startswith(pre) or k.startswith(wpre)}
        items = list(segs.items()); segs.clear()
        for k, v in items: segs[ren.get(k, k)] = M._rewrite(v, ren)

        items = list(ls.items()); ls.clear()                                   # same place in the list, new name
        for ln, cs in items: ls[new if ln == old else ln] = cs

        TH.rename(lns, lambda l: (op, new) if l == (op, old) else l)
        for cs in ls.values():          # and where a train runs on as it
            for ps in cs.values():
                for pd in ps.values():
                    if pd.get('Becomes'): pd['Becomes'] = [(b[0], new if b[1] == old else b[1], *b[2:]) for b in pd['Becomes']]

        for o in lns.values():
            for cs in o.values():
                for ps in cs.values():
                    for pn in ps: ps[pn] = M._rewrite(ps[pn], ren)

        done.extend((pn, c) for c, ps in ls[new].items() for pn in ps)

    M.edit_wiring(path, go)
    return done

def rename_pattern(path: str, op: str, line: str, old: str, new: str) -> list[str]:
    """Pattern `old` of a line is called `new` on both maps: its entries, its private stop changes and (when only it uses it) its stop list; -> the maps renamed"""
    from .routes import segment_name
    new, done = new.strip(), []
    def go(segs, lns, ns):
        cats = lns.get(op, {}).get(line, {})
        mine = [c for c in cats if old in cats[c]]
        if not mine: raise ValueError("no such pattern")
        if not new or '"' in new: raise ValueError("a pattern needs a name, without double quotes")
        if new == old:                                                          # its shared name again on both maps
            for c in mine: cats[c][old].pop('Name', None)
            done.extend(mine); return

        if any(new in ps or any(pd.get('Name') == new for pn, pd in ps.items() if pn != old) for ps in cats.values()): raise ValueError(f"'{op} — {line} — {new}' already exists")
        ren = {}
        for c in mine:
            W, Wn = wrapper_name(op, line, old, c), wrapper_name(op, line, new, c)
            ren.update({k: Wn + k[len(W):] for k in segs if k == W or k.startswith(W + ' +')})

        S, Sn = segment_name(op, line, old), segment_name(op, line, new)
        others = [p for o, ls in lns.items() for ln, cs in ls.items() for c, ps in cs.items() for pn, p in ps.items() if (o, ln, pn) != (op, line, old) or c not in mine]
        shared = any(p.get('Stations') == S for p in others) or any((x[4:] if x[:4] in ('[R] ', '[X] ') else x) == S for k, d in segs.items() if k != S and k not in ren for key in ('F', 'L', 'R') for x in d.get(key, []))
        if S in segs and Sn not in segs and not shared: ren[S] = Sn             # its own stop list takes the new name too
        items = list(segs.items()); segs.clear()
        for k, v in items: segs[ren.get(k, k)] = M._rewrite(v, ren)

        for c, ps in cats.items():                                              # same place in the list, new name
            items = list(ps.items()); ps.clear()
            for pn, pd in items: ps[new if pn == old else pn] = pd

        for c in mine: cats[c][new].pop('Name', None)                          # renamed on both maps: neither keeps a name of its own

        for ls in lns.values():
            for cs in ls.values():
                for ps in cs.values():
                    for pn in ps: ps[pn] = M._rewrite(ps[pn], ren)

        done.extend(mine)

    M.edit_wiring(path, go)
    return done

def link_patterns(path: str, op: str, line: str, pat: str, cat: str, other_pat: str) -> str:
    """Pattern other_pat, on the other map only, becomes the other map's version of `pat` (on `cat` only): one route on both maps, each version keeping its own name, stops and path; -> the other map"""
    other = 'Present' if cat == 'Fantasy' else 'Fantasy'
    def go(segs, lns, ns):
        cats = lns.get(op, {}).get(line, {})
        if pat not in (cats.get(cat) or {}) or pat in (cats.get(other) or {}): raise ValueError("this route is already on both maps")
        if other_pat not in (cats.get(other) or {}) or other_pat in (cats.get(cat) or {}): raise ValueError(f"'{other_pat}' is not a route on the {'Future' if other == 'Fantasy' else 'Present'} map only")
        W, Wn = wrapper_name(op, line, other_pat, other), wrapper_name(op, line, pat, other)
        ren = {k: Wn + k[len(W):] for k in segs if k == W or k.startswith(W + ' +')}          # its own edited stop list follows it
        items = list(segs.items()); segs.clear()
        for k, v in items: segs[ren.get(k, k)] = M._rewrite(v, ren)
        ps = cats[other]; items = list(ps.items()); ps.clear()
        for pn, pd in items: ps[pat if pn == other_pat else pn] = pd                           # same place in the list
        pd = ps[pat]; name = pd.get('Name') or other_pat
        if name != pat: pd['Name'] = name
        else: pd.pop('Name', None)

        for ls in lns.values():
            for cs in ls.values():
                for p2 in cs.values():
                    for pn in p2: p2[pn] = M._rewrite(p2[pn], ren)

    M.edit_wiring(path, go)
    return other

def name_pattern_on_map(path: str, op: str, line: str, pat: str, cat: str, name: str) -> str:
    """The name pattern `pat` shows on one map only ('Name'); its Present and Future versions stay one route. A blank name, or its own, shows its own name again; -> the name shown"""
    name = (name or '').strip()
    def go(segs, lns, ns):
        ps = lns.get(op, {}).get(line, {}).get(cat) or {}
        if pat not in ps: raise ValueError("no such pattern")
        if '"' in name: raise ValueError("a pattern name cannot contain double quotes")
        if name and any(name in (pn, pd.get('Name')) for pn, pd in ps.items() if pn != pat): raise ValueError(f"'{op} — {line} — {name}' already exists on this map")
        if not name or name == pat: ps[pat].pop('Name', None)
        else: ps[pat]['Name'] = name

    M.edit_wiring(path, go)
    return name or pat

def move_stop(path: str, op: str, line: str, cat: str, pat: str, key: str, near: str, side: str, nth: int = 0, near_nth: int = 0) -> None:
    """Moves a stop to another place in the pattern's stop list: a skip and an add, written together or not at all"""
    keys = [s['key'] for s in pattern_stops(path, op, line, cat, pat)['stops']]
    if key not in keys or near not in keys: raise ValueError('the stop list changed: reload the route')
    i = _nth(keys, key, nth); jo = _nth(keys, near, near_nth)
    if i == jo: raise ValueError('that is where it already is')
    want = keys[:i] + keys[i + 1:]; j = jo - (1 if i < jo else 0)
    want.insert(j + 1 if side == 'after' else j, key)
    if any(a == b for a, b in zip(want, want[1:])): raise ValueError('that would put a stop straight after itself')
    if len(set(keys)) < len(keys): return edit_pattern_stops(path, op, line, cat, pat, {'order': want})          # a route that stops at one platform several times: only the exact order says which visit goes where
    with open(path, 'rb') as f: original = f.read()
    try:
        _edit_pattern_stops(path, op, line, cat, pat, {'skip': key})
        _edit_pattern_stops(path, op, line, cat, pat, {'add': {'key': key, 'near': near, 'side': side}})
        if [s['key'] for s in pattern_stops(path, op, line, cat, pat)['stops']] == want: return
    except Exception: pass
    with open(path + '.tmp', 'wb') as f: f.write(original)
    os.replace(path + '.tmp', path)          # the tidy way would not give this order here: the route gets exactly the order asked for
    _edit_pattern_stops(path, op, line, cat, pat, {'order': want})