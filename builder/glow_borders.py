"""The borders the Glow view draws: country and subdivision outlines from data/regions, simplified into one script next to the page, loaded only when that view is first opened (a script, so it loads even when the page is opened as a file)"""
import glob, json, os
from core import paths
from builder.region_outlines import _simplify_ring
TOLERANCE_DEG = 0.012          # about a kilometre: plenty for borders seen from a region's width or more
MIN_SPAN_DEG = 0.04            # islands and specks smaller than this are left out
FILE_NAME = os.path.join('data', 'glow_borders.js')          # beside the page's other data, as the page loads it
def _rings(path: str):
    with open(path, encoding='utf-8') as f: doc = json.load(f)
    for ft in doc.get('features') or []:
        g = ft.get('geometry') or {}
        polys = [g['coordinates']] if g.get('type') == 'Polygon' else g.get('coordinates') or [] if g.get('type') == 'MultiPolygon' else []
        for poly in polys:
            for ring in poly: yield ring

def _flat(ring) -> list[float] | None:
    """A ring as [lat, lon, lat, lon, ...], simplified; None when too small to see"""
    lons, lats = [p[0] for p in ring], [p[1] for p in ring]
    if max(lons) - min(lons) < MIN_SPAN_DEG and max(lats) - min(lats) < MIN_SPAN_DEG: return None
    pts = _simplify_ring([(float(p[0]), float(p[1])) for p in ring], TOLERANCE_DEG)
    if len(pts) < 3: return None
    pts = pts + [pts[0]]
    return [round(v, 3) for lon, lat in pts for v in (lat, lon)]

def build(out_dir: str) -> str:
    """Writes glow_borders.js (window.GlowBordersData = {countries, subdivisions}: lists of flattened rings) into out_dir unless it is newer than every region file; -> its path"""
    out = os.path.join(out_dir, FILE_NAME)
    for old in ('glow_borders.json', 'glow_borders.js'):          # where it used to be written, next to the page
        if os.path.exists(os.path.join(out_dir, old)): os.remove(os.path.join(out_dir, old))

    src =sorted(glob.glob(os.path.join(paths.REGIONS_DIR if hasattr(paths, 'REGIONS_DIR') else os.path.join(paths.DATA_DIR, 'regions'), 'geoBoundaries-*-ADM[01]*.geojson')))
    if not src: return out
    if os.path.exists(out) and os.path.getmtime(out) >= max(os.path.getmtime(p) for p in src) and os.path.getmtime(out) >= os.path.getmtime(__file__): return out
    doc = {'countries': [], 'subdivisions': []}
    for p in src:
        key = 'countries' if '-ADM0' in os.path.basename(p) else 'subdivisions'
        for ring in _rings(p):
            r = _flat(ring)
            if r: doc[key].append(r)

    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, 'w', encoding='utf-8') as f: f.write('window.GlowBordersData=' + json.dumps(doc, separators=(',', ':')) + ';')
    print(f"[glow] borders: {len(doc['countries'])} country and {len(doc['subdivisions'])} subdivision outlines, {os.path.getsize(out) // 1024} KB")
    return out