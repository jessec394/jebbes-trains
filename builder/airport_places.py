"""The city and subdivision each airport is in, from the town borders the tracer keeps on this computer (devtools/towns.py)"""
import os
from core.kept import data_print, kept

def airport_places(airports: dict[str, dict]) -> dict[str, str]:
    """Airport -> 'City, Subdivision', or only the subdivision where it is outside every city; {} without the borders, when the page names the subdivision itself"""
    try: from devtools import towns
    except ImportError: return {}
    if not towns.available(): return {}

    def find(at) -> str:
        hit = towns.place(*at)
        if not hit: return ''
        return ', '.join(x for x in (towns.town_at(*at, *hit), hit[0]) if x)

    spots = {name: tuple(a['Location']) for name, a in airports.items() if a.get('Location')}
    st = os.stat(towns.TOWNS_DB)
    with open(towns.__file__, 'rb') as f, open(__file__, 'rb') as g: code = f.read() + g.read()
    return kept('airport_places', data_print([code, st.st_size, st.st_mtime_ns, sorted(spots.items())]), lambda: {name: place for name, at in spots.items() if (place := find(at))})
