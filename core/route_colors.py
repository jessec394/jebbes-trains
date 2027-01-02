"""A route's own colour, for the map's Routes view: the one set in the tracer, a shade of the colour its name says (Blue Line), or a steady pick from a palette"""
from __future__ import annotations
import colorsys, random, re, zlib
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
# How far (degrees of hue, down and up) a shade of a named colour may drift and still be called that; the rest: HUE_DRIFT
HUE = {'red': (5, 5), 'blue': (4, 18), 'green': (18, 8), 'orange': (6, 6), 'yellow': (3, 4), 'purple': (6, 12), 'pink': (10, 8), 'brown': (5, 6), 'gold': (4, 4), 'navy': (6, 8), 'teal': (6, 6), 'lime': (8, 8)}
HUE_DRIFT = (5, 5)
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

def named(line: str) -> str | None:
    """The colour word in a route's name (blue for the Blue Line), or None"""
    return next((w.lower() for w in _WORD.findall(line) if w.lower() in NAMED), None)

def _hls(c: str) -> tuple[float, float, float]:
    return colorsys.rgb_to_hls(*(int(c[i:i + 2], 16) / 255 for i in (1, 3, 5)))

def _hex(h: float, l: float, s: float) -> str:
    return '#' + ''.join(f'{round(v * 255):02X}' for v in colorsys.hls_to_rgb(h % 1, min(1.0, max(0.0, l)), min(1.0, max(0.0, s))))

def shade(word: str, rng: random.Random) -> str:
    """A shade of a named colour: a little lighter or darker, stronger or paler, but still plainly that colour"""
    h, l, s = _hls(NAMED[word]); down, up = HUE.get(word, HUE_DRIFT)
    if s < 0.15: return _hex(h, l * rng.uniform(0.85, 1.12), s * rng.uniform(0.5, 1.5))          # greys, silver, black
    return _hex(h + rng.uniform(-down, up) / 360, l * rng.uniform(0.86, 1.14), s * rng.uniform(0.82, 1.08))

def auto(op: str, line: str) -> str:
    """A route's colour when none is set: a shade of its name's, or one from the palette; picked by its operator and name, so it is the same on every map and every build"""
    n, word = zlib.crc32(f'{op}\n{line}'.encode()), named(line)
    return shade(word, random.Random(n)) if word else PALETTE[n % len(PALETTE)]

def another(op: str, line: str, now: str, taken=()) -> str:
    """A different automatic colour than the one it has (now), at random: another shade of its name's, or another from the palette, one no other line of its operator has (taken) while there are any"""
    rng, word = random.Random(), named(line)
    if word:
        far = lambda c: sum(abs(int(c[i:i + 2], 16) - int(now[i:i + 2], 16)) for i in (1, 3, 5))
        return max((shade(word, rng) for _ in range(4)), key=far)          # (shades are close together: the one of a few that differs most)
    used = {c.upper() for c in taken} | {now.upper()}
    return rng.choice([c for c in PALETTE if c not in used] or [c for c in PALETTE if c != now.upper()])

def route_color(op: str, line: str, set_colors: dict | None = None) -> str:
    return (set_colors or {}).get((op, line)) or auto(op, line)