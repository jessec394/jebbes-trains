"""Create and delete the detailed map's routes (a route is a pattern: operator / line / pattern / category 'Present' | 'Fantasy').

A new route has an empty stop list of its own ("Segments": {"operator / line / pattern": {"F": []}}). A Future route made beside a
Present route of the same name shares that stop list, so the stops are written once; editing them for one map only (the Stops
panel) gives that route a private copy of the changes (see stops.py).
"""
from __future__ import annotations
from . import mapdata as M
from core import through as TH

def segment_name(op: str, line: str, pat: str) -> str:
    return f"{op} / {line} / {pat}"

def create_route(path: str, op: str, line: str, pat: str, cat: str, mode: str) -> dict:
    op, line, pat = (x.strip() for x in (op, line, pat))
    def go(segs, lns, ns):
        if cat not in ('Present', 'Fantasy'): raise ValueError("a route is Present or Future")
        if not (op and line and pat): raise ValueError("a route needs an operator, a line and a pattern name")
        if any('"' in x for x in (op, line, pat)): raise ValueError("names cannot contain double quotes")
        if mode not in ns.get('Modes', {}): raise ValueError(f"unknown mode '{mode}'")
        if pat in lns.get(op, {}).get(line, {}).get(cat, {}): raise ValueError(f"'{op} — {line} — {pat}' already exists")
        seg = segment_name(op, line, pat)
        segs.setdefault(seg, {'F': []})                     # a Future route beside the Present one shares its stops
        lns.setdefault(op, {}).setdefault(line, {}).setdefault(cat, {})[pat] = {'Mode': mode, 'Stations': seg}

    return M.edit_wiring(path, go)

def set_mode(path: str, op: str, line: str, pat: str | None, mode: str, cat: str | None = None) -> list[str]:
    """The mode of a pattern (pat None: every pattern of the line) on both maps (cat: only that one) -> the patterns changed"""
    done: list[str] = []
    def go(segs, lns, ns):
        if mode not in ns.get('Modes', {}): raise ValueError(f"unknown mode '{mode}'")
        cats = lns.get(op, {}).get(line)
        if not cats: raise ValueError("no such line")
        for c, ps in cats.items():
            if cat and c != cat: continue
            for pn, pd in ps.items():
                if pat is None or pn == pat:
                    pd['Mode'] = mode
                    if pn not in done: done.append(pn)

        if not done: raise ValueError("no such pattern")

    M.edit_wiring(path, go)
    return done

def set_color(path: str, op: str, line: str, color: str | None) -> None:
    """A line's own colour on the map's Routes view, on every pattern of it on both maps (None: picked for it again, from its name or the palette)"""
    import re
    if color is not None and not re.fullmatch(r'#[0-9A-Fa-f]{6}', color): raise ValueError("a colour is written #RRGGBB")
    def go(segs, lns, ns):
        cats = lns.get(op, {}).get(line)
        if not cats: raise ValueError("no such line")
        for ps in cats.values():
            for pd in ps.values():
                if color: pd['Color'] = color.upper()
                else: pd.pop('Color', None)

    M.edit_wiring(path, go)

SHORT_MAX = 14

def set_short(path: str, op: str, line: str, short: str | None) -> None:
    """A line's own short name for its tag on the map ('Rd'), on every pattern of it on both maps (blank: made from its name again)"""
    short = ' '.join((short or '').split())
    if len(short) > SHORT_MAX: raise ValueError(f"a short name has at most {SHORT_MAX} characters")
    def go(segs, lns, ns):
        cats = lns.get(op, {}).get(line)
        if not cats: raise ValueError("no such line")
        for ps in cats.values():
            for pd in ps.values():
                if short: pd['Short'] = short
                else: pd.pop('Short', None)

    M.edit_wiring(path, go)

def delete_route(path: str, op: str, line: str, pat: str, cat: str) -> dict:
    """The route goes; so do its private stop changes and, when nothing else uses it, its stop list."""
    def go(segs, lns, ns):
        try: pd = lns[op][line][cat].pop(pat)
        except KeyError: raise ValueError("no such route")
        for c in [c for c in lns[op][line] if not lns[op][line][c]]: del lns[op][line][c]
        if not lns[op][line]:
            del lns[op][line]
            TH.rename(lns, lambda l: None if l == (op, line) else l)          # no route runs on as it any more

        if not lns[op]: del lns[op]
        W = f"~ {op} / {line} / {pat} / {cat}"
        base = pd['Stations']
        if base == W and W in segs: base = (segs[W].get('F') or [W])[0]          # (a route without stops has an empty list)
        for k in [k for k in segs if k == W or k.startswith(W + ' +')]: del segs[k]
        used = {p['Stations'] for ls in lns.values() for cs in ls.values() for ps in cs.values() for p in ps.values()}
        if base == segment_name(op, line, pat) and base not in used: segs.pop(base, None)

    return M.edit_wiring(path, go)