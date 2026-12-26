"""A route's own colour, for the map's Routes view: the one set in the tracer, the colour its name says (Blue Line), or a steady pick from a palette"""
from __future__ import annotations
import re, zlib
# Colour words a route's name may carry, as transit maps usually draw them
NAMED = {
    'red': '#D7262E', 'blue': '#0079C1', 'green': '#00964B', 'orange': '#F47B20', 'yellow': '#F2C500', 'purple': '#6A2C91', 'pink': '#E36FA5', 'brown': '#7B4A2A',
    'silver': '#9AA3AB', 'gold': '#C99A2E', 'grey': '#7A7F85', 'gray': '#7A7F85', 'black': '#2B2B2B', 'teal': '#00897B', 'aqua': '#00AEC7', 'cyan': '#00AEEF',
    'turquoise': '#2BB5B0', 'navy': '#1F3A6E', 'indigo': '#3F3D99', 'violet': '#8A4FBF', 'lavender': '#9C86C6', 'magenta': '#C2187F', 'crimson': '#B0122E',
    'scarlet': '#E0242C', 'ruby': '#A0122C', 'maroon': '#7D1E2C', 'burgundy': '#7A1F35', 'rose': '#E2638B', 'coral': '#F26C5B', 'amber': '#F5A800',
    'lime': '#7DBA3A', 'olive': '#7A8A2A', 'emerald': '#009A62', 'jade': '#00A36C', 'copper': '#B5652F', 'bronze': '#A87132', 'tan': '#C4A27C',
}
# Routes with no colour of their own: distinct, saturated colours that read on the light and dark maps alike
PALETTE = ['#E6194B', '#3CB44B', '#4363D8', '#F58231', '#911EB4', '#42B4D6', '#E040A0', '#7FB800', '#D4A017', '#008080', '#9A6324', '#800000',
           '#2E8B57', '#000075', '#C71585', '#FF6F00', '#5E35B1', '#00897B', '#C62828', '#1565C0', '#6D4C41', '#AD1457', '#558B2F', '#EF6C00']
_WORD = re.compile(r'[A-Za-z]+')

def short_names(lines: dict) -> dict[tuple[str, str], str]:
    """(operator, line) -> the short name set for its tag on the map (on any of its patterns, either map); lines without one get theirs from their name"""
    out = {}
    for op, ls in lines.items():
        for line, cats in ls.items():
            s = next((p['Short'] for ps in cats.values() for p in ps.values() if isinstance(p, dict) and p.get('Short')), None)
            if s: out[op, line] = s

    return out

def explicit(lines: dict) -> dict[tuple[str, str], str]:
    """(operator, line) -> the colour set for it (on any of its patterns, either map)"""
    out = {}
    for op, ls in lines.items():
        for line, cats in ls.items():
            c = next((p['Color'] for ps in cats.values() for p in ps.values() if isinstance(p, dict) and p.get('Color')), None)
            if c: out[op, line] = c

    return out

def from_name(line: str) -> str | None:
    """The colour a route's name says (the Blue Line, Pink, Silver Line), or None"""
    return next((NAMED[w.lower()] for w in _WORD.findall(line) if w.lower() in NAMED), None)

def auto(op: str, line: str) -> str:
    """A route's colour when none is set: its name's, or one picked steadily from the palette by its name (the same on every map and every build)"""
    return from_name(line) or PALETTE[zlib.crc32(f'{op}\n{line}'.encode()) % len(PALETTE)]

def route_color(op: str, line: str, set_colors: dict | None = None) -> str:
    return (set_colors or {}).get((op, line)) or auto(op, line)