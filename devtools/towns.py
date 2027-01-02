"""Which town a place is in, looked up in borders kept on this computer: downloaded once (`python -m devtools towns`), and nothing is asked of any website after that.

United States: the Census Bureau's incorporated cities, towns and villages (not the places it only names: Paradise, Nevada), and its townships where those are the towns (New England, New Jersey). Canada, Mexico and Guatemala: geoBoundaries' municipalities. The rest of Central America and the Caribbean: OpenStreetMap's, out of the extract its track comes from (`python -m devtools add`)."""
from __future__ import annotations
import contextlib, json, math, os, re, shutil, sqlite3, struct, unicodedata, urllib.error, urllib.request, zipfile
import numpy as np

from . import config
from .fetch import _curl, _is_ssl_error

TOWNS_DB = os.path.join(config.CACHE_DIR, 'towns.sqlite')
CENSUS = 'https://www2.census.gov/geo/tiger/GENZ2024/shp/'
PLACES, TOWNSHIPS = 'cb_2024_us_place_500k.zip', 'cb_2024_us_cousub_500k.zip'
GEOB = 'https://www.geoboundaries.org/api/current/gbOpen/'
TOWN_STATES = {'Connecticut', 'Maine', 'Massachusetts', 'New Hampshire', 'Rhode Island', 'Vermont', 'New Jersey'}          # here every place is in a town or township, which is what it goes by
MARGIN_M = 100          # a place this close to a town counts as in it: the borders are drawn no finer than that
UNIT = 1e6
LAND = '*'          # in place of the state: the outline of a whole territory
NAMED_ONLY = {'57', '62'}          # census-designated places: named, but not incorporated

# What a few places are called, where the official name is another
SAID = {('Boise City', 'Idaho'): 'Boise', ('Industry', 'California'): 'City of Industry', ('Macon-Bibb County', 'Georgia'): 'Macon', ('Distrito Central', 'Francisco Morazán'): 'Tegucigalpa'}

def _name(r: dict) -> str:
    name, state = r['NAME'], r['STATE_NAME']
    if (name, state) in SAID: return SAID[name, state]
    if '(balance)' in name: return re.split(r'[-/]| city\b', name)[0]          # a city run together with its county: Nashville-Davidson metropolitan government (balance)
    if state == 'Massachusetts': name = name.removesuffix(' Town')          # a town run as a city: Braintree Town
    m = re.search(r'\((.+)\)$', name)
    return m[1] if m else name          # San Buenaventura (Ventura)

# OpenStreetMap: the admin_level of the municipalities. Where there are none (Jamaica's parishes, the Bahamas' districts) a place goes by its subdivision alone
LEVELS = {'CRI': '6', 'CUB': '6', 'DOM': '6', 'HND': '6', 'NIC': '6', 'PAN': '6', 'PRI': '6', 'SLV': '6', 'HTI': '8', 'GLP': '8', 'MTQ': '8'}
BELIZE = {'Belize City', 'Belmopan', 'Benque Viejo del Carmen', 'Corozal Town', 'Dangriga Town', 'Orange Walk Town', 'Punta Gorda Town', 'San Ignacio & Santa Elena', 'San Pedro Town'}          # its cities and towns: the other borders there are villages
NO_TOWNS = {'ATG', 'BHS', 'BRB', 'DMA', 'GRD', 'JAM', 'KNA', 'LCA', 'TTO', 'VCT'}
TERRITORIES = {'Anguilla': 'AIA', 'Aruba': 'ABW', 'Bonaire': 'BES', 'British Virgin Islands': 'VGB', 'Cayman Islands': 'CYM', 'Curaçao': 'CUW', 'Guadeloupe': 'GLP', 'Martinique': 'MTQ', 'Montserrat': 'MSR',
               'Saba': 'BES', 'Saint-Barthélemy': 'BLM', 'Saint-Martin': 'MAF', 'Sint Eustatius': 'BES', 'Sint Maarten': 'SXM', 'Turks and Caicos Islands': 'TCA', 'Puerto Rico': 'USA', 'United States Virgin Islands': 'USA'}          # they have no outline in data/regions
_OSM_KIND = re.compile(r"^(?:(?:Commune|Municipio|Distrito) (?:de |des |du |d['’])|Commune )")

# Making the file

_TABLE = '''CREATE TABLE towns (id INTEGER PRIMARY KEY, src TEXT, name TEXT, state TEXT, country TEXT, cuts BLOB, points BLOB); CREATE VIRTUAL TABLE box USING rtree(id, x0, x1, y0, y1);
CREATE TABLE covered (country TEXT PRIMARY KEY, src TEXT);'''

def _write(src: str, rows, covered, log) -> None:
    """Puts the towns of one source in the file, in place of those it had from it; the other source's stay"""
    tmp = TOWNS_DB + '.building'
    if os.path.exists(tmp): os.remove(tmp)
    if os.path.exists(TOWNS_DB): shutil.copyfile(TOWNS_DB, tmp)
    with contextlib.closing(sqlite3.connect(tmp)) as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name='covered'").fetchone(): db.executescript('DROP TABLE IF EXISTS towns; DROP TABLE IF EXISTS box;' + _TABLE)
        db.execute('DELETE FROM box WHERE id IN (SELECT id FROM towns WHERE src = ?)', (src,)); db.execute('DELETE FROM towns WHERE src = ?', (src,)); db.execute('DELETE FROM covered WHERE src = ?', (src,))
        n = first = db.execute('SELECT coalesce(max(id), 0) FROM towns').fetchone()[0]
        for name, state, country, rings in rows:
            n += 1; pts = np.concatenate(rings)
            db.execute('INSERT INTO towns VALUES (?,?,?,?,?,?,?)', (n, src, name, state, country, np.cumsum([len(r) for r in rings]).astype('<i4').tobytes(), np.rint(pts * UNIT).astype('<i4').tobytes()))
            db.execute('INSERT INTO box VALUES (?,?,?,?,?)', (n, *(float(v) for i in (0, 1) for v in (pts[:, i].min(), pts[:, i].max()))))

        db.executemany('INSERT OR REPLACE INTO covered VALUES (?,?)', [(c, src) for c in covered])
        db.commit(); db.execute('VACUUM')

    os.replace(tmp, TOWNS_DB)
    log(f'{n - first:,} towns kept in {TOWNS_DB} ({os.path.getsize(TOWNS_DB) / 1e6:.0f} MB)')

def _get(url: str, dest: str, log) -> str:
    if os.path.exists(dest): return dest
    log(f'downloading {url}'); part = dest + '.part'
    if os.path.exists(part): os.remove(part)
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'rail-map-tracer/1.0 (local dev tool)'}), timeout=60) as r, open(part, 'wb') as f: shutil.copyfileobj(r, f)
    except urllib.error.URLError as e:
        if not _is_ssl_error(e) or not _curl(url, part, log): raise SystemExit(f'{url} could not be downloaded: {e}')
    os.replace(part, dest)
    return dest

def _shapes(path: str):
    """(record, rings) of every polygon in a zipped shapefile"""
    with zipfile.ZipFile(path) as z:
        shp, dbf = (z.read(next(n for n in z.namelist() if n.endswith(e))) for e in ('.shp', '.dbf'))
    count, head, size = struct.unpack('<IHH', dbf[4:12]); fields, at = [], 32
    while dbf[at] != 13: fields.append((dbf[at:at + 11].split(b'\0')[0].decode(), dbf[at + 16])); at += 32
    o = 100
    for i in range(count):
        p, rec = head + i * size + 1, {}
        for name, n in fields: rec[name] = dbf[p:p + n].decode('utf-8', 'replace').strip(); p += n
        n = struct.unpack('>I', shp[o + 4:o + 8])[0] * 2; body = shp[o + 8:o + 8 + n]; o += 8 + n
        if struct.unpack('<I', body[:4])[0] != 5: continue
        parts, points = struct.unpack('<II', body[36:44])
        cuts = [*struct.unpack(f'<{parts}I', body[44:44 + 4 * parts]), points]
        xy = np.frombuffer(body, '<f8', points * 2, 44 + 4 * parts).reshape(-1, 2)
        yield rec, [xy[a:b] for a, b in zip(cuts, cuts[1:])]

def _outlines(path: str):
    from core.regions import polygons
    with open(path, encoding='utf-8') as f: doc = json.load(f)
    for ft in doc['features']:
        rings = [np.array([p[:2] for p in r], dtype=float) for poly in polygons(ft.get('geometry')) for r in poly]
        name = ft['properties'].get('shapeName') or ''
        for wrong in ('latin-1', 'cp1252'):          # accents saved wrongly in some of these files (MontrÃ©al)
            try: name = name.encode(wrong).decode('utf-8'); break
            except UnicodeError: pass

        if rings: yield name.strip(), rings

def build(log=print) -> str:
    folder = os.path.join(config.CACHE_DIR, 'towns'); os.makedirs(folder, exist_ok=True)
    def rows():
        for r, rings in _shapes(_get(CENSUS + PLACES, os.path.join(folder, PLACES), log)):
            if r['LSAD'] not in NAMED_ONLY and r['STATE_NAME'] != 'Puerto Rico': yield _name(r), r['STATE_NAME'], 'USA', rings
        for r, rings in _shapes(_get(CENSUS + TOWNSHIPS, os.path.join(folder, TOWNSHIPS), log)):
            if r['STATE_NAME'] in TOWN_STATES and r['LSAD'] in ('43', '44'):          # a town, a township
                yield _name(r) + (' Township' if r['LSAD'] == '44' else ''), r['STATE_NAME'], 'USA', rings
        for code, level in (('CAN', 'ADM3'), ('MEX', 'ADM2'), ('GTM', 'ADM2')):
            about = os.path.join(folder, f'{code}.json')
            with open(_get(f'{GEOB}{code}/{level}/', about, log), encoding='utf-8') as f: url = json.load(f)['simplifiedGeometryGeoJSON']
            for name, rings in _outlines(_get(url, os.path.join(folder, f'{code}-{level}.geojson'), log)):
                name = name.split(' / ')[0]          # named in two languages: Greater Sudbury / Grand Sudbury
                if name == 'Langley' and np.ptp(rings[0][:, 0]) > 0.1: name = 'Langley Township'          # around the city of the same name
                if name.endswith('*') or name == 'Null' or 'Unorganized' in name: continue          # a district with no town of its own (and a name cut short)
                if name and not re.search(r' (\d+\w?|[A-Z])$', name): yield name, '', code, rings          # (not the numbered reserves and lettered districts in between)

    _write('files', rows(), ['USA', 'CAN', 'MEX', 'GTM'], log); shutil.rmtree(folder, ignore_errors=True)
    return TOWNS_DB

def _inside(rings, x: float, y: float) -> bool:
    n = 0
    for p in rings:
        a, b = p[:-1], p[1:]; k = (a[:, 1] > y) != (b[:, 1] > y); a, b = a[k], b[k]
        n += np.count_nonzero(a[:, 0] + (y - a[:, 1]) * (b[:, 0] - a[:, 0]) / (b[:, 1] - a[:, 1]) > x)

    return n % 2 == 1

def _middle(rings, up: float = 0.5):
    """(lon, lat) of a place well inside an outline: the middle of its widest stretch, this far up"""
    ys = np.concatenate([r[:, 1] for r in rings]); y = ys.min() + (ys.max() - ys.min()) * up + 1e-8; xs = []
    for p in rings:
        a, b = p[:-1], p[1:]; k = (a[:, 1] > y) != (b[:, 1] > y); a, b = a[k], b[k]
        xs += (a[:, 0] + (y - a[:, 1]) * (b[:, 0] - a[:, 0]) / (b[:, 1] - a[:, 1])).tolist()

    xs.sort()
    return max(((b - a, (a + b) / 2, y) for a, b in zip(xs[::2], xs[1::2])), default=(0, 0, 0))[1:]

def add_borders(pbf: str, log=print) -> None:
    """The municipalities and territories of Central America and the Caribbean, out of OpenStreetMap's extract"""
    import osmium
    from core import regions as RG
    log('reading the town borders'); found, need = [], set()
    for r in osmium.FileProcessor(pbf, osmium.osm.RELATION).with_filter(osmium.filter.TagFilter(('boundary', 'administrative'))):
        name, level = r.tags.get('name', ''), r.tags.get('admin_level', '')
        if not name or level not in ('2', '3', '4', '6', '7', '8') or level in ('2', '3', '4') and name not in TERRITORIES: continue
        ways = [m.ref for m in r.members if m.type == 'w' and m.role in ('outer', 'inner', '')]
        found.append((name, level, ways)); need.update(ways)

    lines = {w.id: [n.ref for n in w.nodes] for w in osmium.FileProcessor(pbf, osmium.osm.WAY).with_filter(osmium.filter.IdFilter(need))}
    at = {n.id: (n.lon, n.lat) for n in osmium.FileProcessor(pbf, osmium.osm.NODE).with_filter(osmium.filter.IdFilter({n for w in lines.values() for n in w}))}
    lands, towns = [], []
    for name, level, ways in found:
        ends = [e for w in ways if w in lines for e in (lines[w][0], lines[w][-1])]
        if not ways or any(w not in lines for w in ways) or any(ends.count(e) % 2 for e in ends): continue          # cut off at the edge of the extract
        rings = [np.array([at[n] for n in lines[w]]) for w in ways]
        if name in TERRITORIES and level in ('2', '3', '4') or name in ('Bonaire', 'Saba', 'Sint Eustatius') and level == '8': lands.append((name, TERRITORIES[name], rings))
        if level in ('6', '7', '8'): towns.append((name, level, rings))

    def rows():
        seen = set()
        for name, code, rings in lands:
            if name not in seen: seen.add(name); yield name, LAND, code, rings

        for name, level, rings in towns:
            if level == '7' and name not in BELIZE: continue
            for up in (0.5, 0.35, 0.65, 0.2, 0.8):          # the middle of a town of islands, or on a lake, may be on the water
                x, y = _middle(rings, up); land = next(((n, c) for n, c, r in lands if _inside(r, x, y)), None)
                if hit := land or RG.locate(y, x): break
            else: continue

            state, code = hit
            if LEVELS.get('PRI' if state == 'Puerto Rico' else code) != level and not (code == 'BLZ' and name in BELIZE): continue
            name = _OSM_KIND.sub('', name).strip()
            if code == 'BLZ': name = name.removesuffix(' Town')
            yield SAID.get((name, state), name), state if land else '', code, rings

    _write('osm', rows(), {*LEVELS, 'BLZ', *NO_TOWNS, *TERRITORIES.values()} - {'PRI', 'USA'}, log)

# Looking a place up

def available() -> bool: return os.path.exists(TOWNS_DB)

def _near(lat: float, lon: float, km: float):
    """[(meters to its border, 0 inside; name; state; country)] of the towns within km"""
    kx, ky = 111320.0 * math.cos(math.radians(lat)), 111320.0; dx, dy = km * 1000 / kx, km * 1000 / ky; out = []
    with contextlib.closing(sqlite3.connect(TOWNS_DB)) as db:          # closed again at once: the file can be replaced while the tracer runs
        found = db.execute('SELECT name, state, country, cuts, points FROM box JOIN towns USING (id) WHERE x0 <= ? AND x1 >= ? AND y0 <= ? AND y1 >= ?', (lon + dx, lon - dx, lat + dy, lat - dy)).fetchall()

    for name, state, country, cuts, points in found:
        p = np.frombuffer(points, '<i4').reshape(-1, 2) / UNIT; x, y = (p[:, 0] - lon) * kx, (p[:, 1] - lat) * ky
        real = np.ones(len(p) - 1, dtype=bool); real[np.frombuffer(cuts, '<i4')[:-1] - 1] = False          # not from the end of one ring to the start of the next
        ax, ay, bx, by = x[:-1][real], y[:-1][real], x[1:][real], y[1:][real]
        up = (ay > 0) != (by > 0)
        inside = np.count_nonzero(ax[up] - ay[up] * (bx[up] - ax[up]) / (by[up] - ay[up]) > 0) % 2 == 1
        if inside: out.append((0.0, name, state, country)); continue
        ux, uy = bx - ax, by - ay; l2 = ux * ux + uy * uy
        t = np.clip(-(ax * ux + ay * uy) / np.where(l2 == 0, 1, l2), 0, 1)
        out.append((float(np.hypot(ax + t * ux, ay + t * uy).min()), name, state, country))

    return out

def plain(name: str) -> str:
    """A town's name with its spelling evened out: St. Paul, St Paul and Saint Paul are one"""
    s = unicodedata.normalize('NFKD', name).encode('ascii', 'ignore').decode().lower()
    return re.sub(r'[^a-z0-9]', '', re.sub(r'\b(saint|fort|mount)\b', lambda m: {'saint': 'st', 'fort': 'ft', 'mount': 'mt'}[m[1]], s))

def town_at(lat: float, lon: float, state: str, country: str):
    """The town a place is in, or None when it is outside every incorporated one"""
    got = [t for t in _near(lat, lon, MARGIN_M / 1000) if t[0] <= MARGIN_M and t[3] == country and (not t[2] or t[2] == state)]
    return min(got)[1] if got else None

def covered(country: str) -> bool:
    """Are this country's towns known here?"""
    with contextlib.closing(sqlite3.connect(TOWNS_DB)) as db:
        try: return db.execute('SELECT 1 FROM covered WHERE country = ?', (country,)).fetchone() is not None
        except sqlite3.OperationalError: return country in ('USA', 'CAN', 'MEX')          # a file from before the others were added

SHORE_KM = (0.4, 1, 2, 3)          # the outlines cut corners along the coast: a place just off one belongs to the nearest land

def place(lat: float, lon: float):
    """(subdivision, country code) of a place, as core.regions.locate, and of the territories without an outline there"""
    from core import regions as RG
    hit = RG.locate(lat, lon)
    if hit and hit[0] in (RG.names_in(hit[1]) or {hit[0]}): return hit          # (else only the country is known: just off its subdivisions' outlines)
    if available() and (land := [t for t in _near(lat, lon, 0.5) if t[2] == LAND]): return min(land)[1], min(land)[3]
    for km in SHORE_KM:
        for k in range(12):
            a = k * math.pi / 6
            near = RG.locate(lat + km / 111.32 * math.sin(a), lon + km / (111.32 * math.cos(math.radians(lat))) * math.cos(a))
            if near and near[0] in (RG.names_in(near[1]) or {near[0]}) and near[1] == (hit or near)[1]: return near

    return hit
