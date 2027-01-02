"""Local tracing UI. Binds to 127.0.0.1 only; never part of the published site."""
from __future__ import annotations
import atexit, base64, collections, contextlib, gc, gzip, importlib, ipaddress, json, logging, math, os, select, socket, threading, time, urllib.parse, uuid

from flask import Flask, Response, jsonify, request, send_from_directory, abort

from . import config, availability as AV, directions as D, mapdata as M, platforms as PL, routes as RT, stops as ST, towns as TW
from .legs import LegStore, leg_key
from .mapdata import ensure_detailed_map, move_stations, forget_stations, edit_wiring, station_usage, set_platform
from .network import _cum, _s_of, _sub, clip_path_box, load_edits, ready_texts, save_edits, subtract_spans
from .platforms import MAX_TRACKS, default_span, follow, move_set, shape, slide, snap_point, span_through, spans_beside, starts_beside, way_at
from .router import Stopped, halt, route
from .stops import _flat_stations, group_users, held_by
from .tracks import TrackProject, compress_wps
from .updater import load_report
from core.traced import CATS, traced_already, as_polylines, get_entry as _get, drop_entry as _drop
from core.datafile import load_namespace, load_namespace_cached
from core.fileio import read_json
from core.station_resolver import normalize_stations, is_airport, plain_name
from core.geo import bbox_of, pad_bbox

DEFAULT_MODULE = 'data.map_detailed'

def _pl_type(spec):
    """A platform's own airport setting, in the form the panel reads: Type 'Airport' / None (explicitly not) / absent (follows its station)."""
    if 'Airport' in spec:
        v = spec.pop('Airport'); spec['Type'] = 'Airport' if str(v).lower() == 'true' else None

    return spec

def map_data_file(module: str, path: str | None = None) -> str | None:
    """The detailed map file on disk (None when `module` is an in-memory stand-in, as in the tests)."""
    if path: return path
    if module == DEFAULT_MODULE:
        return ensure_detailed_map()

    import importlib.util
    try:
        spec = importlib.util.find_spec(module)
    except (ImportError, ValueError):
        return None

    return spec.origin if spec and spec.origin and os.path.isfile(spec.origin) else None

def _load_project_data(module: str, path: str | None = None):
    f = map_data_file(module, path)
    ns = load_namespace(f) if f else vars(importlib.import_module(module))      # a file is run fresh each time: always current after a write-back
    return (ns['Lines'], ns['Segments'], normalize_stations(ns['Nodes']),
            normalize_stations(ns['Stations']), ns.get('Modes', {}))

def create_app(map_data_module: str = DEFAULT_MODULE, project: TrackProject | None = None,
               map_data_path: str | None = None) -> Flask:
    app = Flask(__name__, static_folder=None)
    logging.getLogger('werkzeug').setLevel(logging.ERROR)       # nothing printed per request: only errors
    lock = threading.RLock()                    # one writer at a time: edits, saves, recompiles
    nolock = contextlib.nullcontext()           # read-only requests do not wait for a writer (or for each other)
    P = project or TrackProject()

    # Only the tracer's own page may use it: another website open in the browser can neither call it nor pass itself off as this computer under a name of its own
    @app.before_request
    def _own_page_only():
        try: host = urllib.parse.urlsplit('//' + request.host).hostname or ''
        except ValueError: abort(403)
        if host != 'localhost' and not host.endswith('.localhost'):
            try: ipaddress.ip_address(host)
            except ValueError: abort(403)

        if request.path.startswith('/tiles/'): return          # asked for from this server's other name (localhost / 127.0.0.1)
        origin = request.headers.get('Origin')
        if origin is not None and urllib.parse.urlsplit(origin).netloc != request.host: abort(403)
        if request.path.startswith('/api/') and request.headers.get('Sec-Fetch-Site') == 'cross-site': abort(403)

    @app.after_request
    def _after(r):
        if r.mimetype == 'text/html':          # scripts only from here and Leaflet's own address: a name from OpenStreetMap or anywhere else can never run as one
            r.headers['Content-Security-Policy'] = "default-src 'self'; script-src 'self' https://unpkg.com/leaflet@1.9.4/; style-src 'self' 'unsafe-inline' https://unpkg.com/leaflet@1.9.4/; img-src * data: blob:; connect-src 'self' http://localhost:* http://127.0.0.1:*; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"

        r.headers['X-Content-Type-Options'] = 'nosniff'
        try:                                        # big JSON answers (the track overlay) travel compressed
            if r.status_code == 200 and r.mimetype == 'application/json' and not r.direct_passthrough and 'Content-Encoding' not in r.headers and 'gzip' in request.headers.get('Accept-Encoding', ''):
                body = r.get_data()
                if len(body) > 1400:
                    r.set_data(gzip.compress(body, 3)); r.headers['Content-Encoding'] = 'gzip'; r.headers['Vary'] = 'Accept-Encoding'
        except Exception:
            pass

        if request.method == 'GET' and r.status_code == 200 and not r.direct_passthrough and 'Cache-Control' not in r.headers:          # an answer the page already has is not sent again
            r.headers['Cache-Control'] = 'no-cache'; r.add_etag(); r.make_conditional(request)

        return r

    # A station or platform edit answers at once: the routes that stop there are recompiled in the background, one after another, each once however many edits came in
    stl_run = uuid.uuid4().hex[:6]
    wake = threading.Event(); P.later = wake.set
    hurry = set()          # edits waiting for the writers' lock: a recompile in the background makes way for them
    def make_way():
        if hurry: raise Stopped('An edit goes first')

    @contextlib.contextmanager
    def first():
        me = object(); hurry.add(me)
        try:
            with lock:
                hurry.discard(me); yield
        finally: hurry.discard(me)

    def recompiler():
        while True:
            wake.wait(); time.sleep(0.4); wake.clear()          # a run of edits is done first
            while P.waiting:
                if hurry: time.sleep(0.02); continue
                try: P._net_sig(next(iter(P.waiting))[3]); P.geometry_doc(True)          # slow the first time after a start: read before the lock is taken
                except (StopIteration, RuntimeError): continue
                with lock:
                    k = next(iter(P.waiting), None)
                    if k is None: break
                    halt.check = make_way
                    try: was = P.waiting[k]; P.settle_one(*k)
                    except Stopped: P.waiting[k] = was          # an edit came in: it goes first, then this route from the start (the legs found so far are kept)
                    except Exception: app.logger.exception('recompile'); P.waiting.pop(k, None)
                    finally: halt.check = None

                time.sleep(0.02)          # whoever waits for the lock goes first

    leg_store = LegStore(P)

    # Work the page can stop: it names a request (X-Op), and /api/stop calls that one off as long as nothing of it is saved yet
    stopped, saving, op_lock = set(), set(), threading.Lock()
    def check(op):
        if op and op in stopped: raise Stopped('Stopped')

    def commit(op):          # from here on it can no longer be stopped: what it does is about to be saved
        with op_lock:
            check(op)
            if op: saving.add(op)

    @contextlib.contextmanager
    def held(op):          # the writers' lock, waited for only as long as the request is wanted
        me = object(); hurry.add(me)
        try:
            while not lock.acquire(timeout=0.1): check(op)
        finally: hurry.discard(me)
        try:
            halt.check = lambda: check(op); check(op)
            yield
        finally:
            halt.check = None; lock.release()

    @app.errorhandler(Stopped)
    def _stopped(e): return jsonify(error='Stopped', stopped=True), 409

    @app.post('/api/stop')
    def stop_op():
        """{op}: calls off the request of that name -> {stopped: false} when it is too late, its change being saved already. Takes no lock: it answers however busy the server is"""
        op = str(request.get_json().get('op') or '')[:40]
        with op_lock:
            if op and op not in saving: stopped.add(op)

        return jsonify(stopped=op in stopped)

    def settle(op=None):
        with held(op):
            for k in list(P.waiting):
                was = P.waiting[k]
                try: P.settle_one(*k)
                except Stopped:
                    P.waiting[k] = was; wake.set(); raise          # still to be done, in the background

    threading.Thread(target=recompiler, daemon=True).start()
    atexit.register(settle)
    ALONGSIDE = ('/api/stop', '/api/station', '/api/platform', '/api/rename', '/api/regroup', '/api/pattern_stops', '/api/through', '/api/trace', '/api/legs', '/api/route_color', '/api/route_short')          # edits that go together with a recompile still waiting; any other first lets it finish
    @app.before_request
    def _before():
        if P.waiting and request.method != 'GET' and not request.path.startswith(ALONGSIDE): settle(request.headers.get('X-Op'))

    P.station_path = map_data_file(map_data_module, map_data_path)

    def map_file() -> str | None: return map_data_file(map_data_module, map_data_path)
    def need_map() -> str: return map_file() or abort(400)          # for what only makes sense with a map on disk

    def data():
        return _load_project_data(map_data_module, map_data_path)

    def pat_args(src):
        return run_of(src['operator'], src['line'], src['pattern'], src['category'])

    shared = {'of': None, 'runs': {}}
    def run_of(op, line, pat, cat):
        """The route whose stops and path these are: a line without any stops of its own that another line's train runs on as ('Becomes') is shown, and edited, as that train's whole run"""
        f = map_file(); lines = load_namespace_cached(f)['Lines'] if f else {}
        if shared['of'] is not lines:          # worked out once for each version of the map
            seqs, runs = P.pattern_seqs(), {}
            for o, ls in lines.items():
                for l, cats in ls.items():
                    for c, ps in cats.items():
                        for p, pd in ps.items():
                            for to in dict.fromkeys(b[1] for b in pd.get('Becomes') or ()):
                                own = (ls.get(to) or {}).get(c)
                                if to != l and own and not any(seqs.get((o, to, q, c)) for q in own): runs.setdefault((o, to, next(iter(own)), c), (o, l, p, c))          # (its first pattern only: one added beside it is a route of its own)

            shared.update(of=lines, runs=runs)
        return shared['runs'].get((op, line, pat, cat), (op, line, pat, cat))

    # Static
    @app.get('/')
    def index():
        return send_from_directory(config.STATIC_DIR, 'index.html')

    @app.get('/favicon.ico')
    def favicon():
        return ('', 204)

    @app.get('/static/<path:name>')
    def static_files(name):
        if name not in os.listdir(config.STATIC_DIR): abort(404)          # only what is really there: on Windows a name like NUL or CON opens a device, and waits for ever
        return send_from_directory(config.STATIC_DIR, name)

    # Status / catalog
    @app.get('/api/status')
    def status():
        return jsonify(graph=P.store.meta('source'), edges=P.store.meta('edges'),
                       build=P.store.build_id, edits=len(P.future.edits), report=load_report(),
                       future_track=len(P.store.future_ids()), has_kinds=P.store.meta('kinds') is not None)

    @app.get('/api/catalog')
    def catalog():
        Lines, *_ = data()
        wdoc, traced, seqs = P.waypoints_doc(), traced_already(config.GEOMETRY_DIR), P.pattern_seqs()
        out = []
        for op, lines in Lines.items():
            for line, cats in lines.items():
                for cat in CATS:
                    for pat, pd in (cats.get(cat) or {}).items():
                        o, l, p, c = run = run_of(op, line, pat, cat); w = _get(wdoc, *run) or {}
                        out.append(dict(
                            operator=op, line=line, pattern=pat, name=pd.get('Name') or pat, category=cat, mode=pd.get('Mode'),
                            waypoints=max(len(w.get('waypoints') or []), len(seqs.get(run) or [])),      # a pattern's stops are its route
                            compiled=traced(*run) or run in P.waiting, **({'via': {'line': l, 'pattern': p}} if run != (op, line, pat, cat) else {})))

        return jsonify(out)

    @app.get('/api/modes')
    def modes_list():
        return jsonify(list(data()[4]))

    @app.post('/api/route_def')
    def route_create():
        f = need_map()
        j = request.get_json(); src = j.get('copy_from')                 # {pattern, category}: start as a copy of another pattern of the line
        try:
            with first():
                RT.create_route(f, j['operator'], j['line'], j['pattern'], j['category'], j['mode'])
                if src:
                    op, line, pat, cat = j['operator'].strip(), j['line'].strip(), j['pattern'].strip(), j['category']
                    ST.copy_pattern(f, op, line, src['pattern'], src['category'], pat, cat)
                    wdoc = P.waypoints_doc(); old = _get(wdoc, op, line, src['pattern'], src['category'])
                    if old and old.get('waypoints'):                       # the path's extra waypoints come along, so it is traced the same way
                        _get(wdoc, op, line, pat, cat, create=True).update({'waypoints': json.loads(json.dumps(old['waypoints']))}); P.save_waypoints_doc(wdoc)

                    if src['category'] != cat: fit_copy(f, op, line, pat, cat)
                    try: P.compile_one(op, line, pat, cat, keep=True)
                    except Exception: pass                                 # it can be refreshed from the route's own button

        except (ValueError, KeyError) as e:
            return jsonify(error=str(e)), 409

        return jsonify(ok=True)

    def remove_route(f, op, line, pat, cat):
        RT.delete_route(f, op, line, pat, cat)
        wdoc = P.waypoints_doc(); _drop(wdoc, op, line, pat, cat); P.save_waypoints_doc(wdoc)
        g = P.geometry_doc(); _drop(g, op, line, pat, cat); P.save_geometry_doc(g)
        P._record_sigs({}, drop=[(op, line, pat, cat)])                    # its path fingerprint goes too

    @app.put('/api/route_mode')
    def route_mode():
        """{operator, line, pattern | null, mode, category | null}: the mode of that pattern, or (pattern null) of every pattern of the line, on both maps or (category) only that one"""
        f = need_map()
        j = request.get_json()
        try:
            with first(): done = RT.set_mode(f, j['operator'], j['line'], j.get('pattern') or None, j['mode'], j.get('category') or None)
        except (ValueError, KeyError) as e:
            return jsonify(error=str(e)), 409

        return jsonify(ok=True, patterns=done)

    @app.get('/api/route_color')
    def route_color_get():
        """?operator&line: the line's colour on the map's Routes view, whether it was set here, the one it gets when it is not, and the colour word in its name"""
        from core import route_colors as RC
        f = need_map()
        op, line = request.args['operator'], request.args['line']
        mine = RC.explicit(M.load_namespace(f)['Lines']).get((op, line))
        return jsonify(color=mine or RC.auto(op, line), set=bool(mine), auto=RC.auto(op, line), named=RC.named(line))

    @app.put('/api/route_color')
    def route_color_put():
        """{operator, line, color | null}: the line's own colour on the Routes view, on both maps (null: another automatic one, at random)"""
        from core import route_colors as RC
        f = need_map()
        j = request.get_json()
        try:
            with first():
                op, line, color = j['operator'], j['line'], j.get('color') or None
                if not color:
                    lines = M.load_namespace(f)['Lines']; mine = RC.explicit(lines)
                    color = RC.another(op, line, RC.route_color(op, line, mine), [RC.route_color(op, l, mine) for l in lines.get(op, {}) if l != line])
                RT.set_color(f, op, line, color)
        except (ValueError, KeyError) as e:
            return jsonify(error=str(e)), 409

        return jsonify(ok=True, color=color)

    @app.get('/api/route_short')
    def route_short_get():
        """?operator&line: the short name set for the line's tag on the map ('' when it is made from its name)"""
        from core import route_colors as RC
        f = need_map()
        return jsonify(short=RC.short_names(M.load_namespace_cached(f)['Lines']).get((request.args['operator'], request.args['line']), ''))

    @app.put('/api/route_short')
    def route_short_put():
        """{operator, line, short}: the short name on the line's tag, on both maps (blank: made from its name)"""
        f = need_map()
        j = request.get_json()
        try:
            with first(): RT.set_short(f, j['operator'], j['line'], j.get('short'))
        except (ValueError, KeyError) as e:
            return jsonify(error=str(e)), 409

        return jsonify(ok=True)

    @app.patch('/api/route_def')
    def route_rename():
        f = need_map()
        j = request.get_json(); op, line, old, new = j['operator'], j['line'], j['pattern'], j['new_name'].strip()
        try:
            if j.get('scope') == 'map':                                        # a name on one map only: the two versions stay one route, under their shared name
                with first(): shown = ST.name_pattern_on_map(f, op, line, old, j['category'], new)
                return jsonify(ok=True, categories=[j['category']], name=shown)

            with first():
                cats = ST.rename_pattern(f, op, line, old, new)
                if new == old: return jsonify(ok=True, categories=cats)          # only its per-map names were cleared: nothing stored under it moves
                docs = [(P.waypoints_doc(), P.save_waypoints_doc), (P.geometry_doc(), P.save_geometry_doc)]
                for doc, save in docs:                                          # its waypoints and traced path keep with it
                    moved = [(c, _get(doc, op, line, old, c)) for c in cats]
                    for c, e in moved:
                        if e is not None: _drop(doc, op, line, old, c); _get(doc, op, line, new, c, create=True); doc[op][line][new][c] = e

                    if any(e is not None for _c, e in moved): save(doc)

                sigs = read_json(P.SIG_FILE, {}).get('sigs', {})                  # so is its path fingerprint: the path itself has not changed
                P._record_sigs({(op, line, new, c): sigs['|'.join((op, line, old, c))] for c in cats if '|'.join((op, line, old, c)) in sigs}, drop=[(op, line, old, c) for c in cats])

        except (ValueError, KeyError) as e:
            return jsonify(error=str(e)), 409

        return jsonify(ok=True, categories=cats)

    @app.post('/api/route_link')
    def route_link():
        """{operator, line, pattern, category, other_pattern}: a route on the other map only becomes this route's version there (one route on both maps, each version keeping its own name); its waypoints, path and path fingerprint keep with it"""
        f = need_map()
        j = request.get_json(); op, line, pat, cat, old = j['operator'], j['line'], j['pattern'], j['category'], j['other_pattern']
        try:
            with first():
                other = ST.link_patterns(f, op, line, pat, cat, old)
                for doc, save in ((P.waypoints_doc(), P.save_waypoints_doc), (P.geometry_doc(), P.save_geometry_doc)):
                    e = _get(doc, op, line, old, other)
                    if e is not None: _drop(doc, op, line, old, other); _get(doc, op, line, pat, other, create=True); doc[op][line][pat][other] = e; save(doc)

                sigs = read_json(P.SIG_FILE, {}).get('sigs', {}); k = '|'.join((op, line, old, other))
                P._record_sigs({(op, line, pat, other): sigs[k]} if k in sigs else {}, drop=[(op, line, old, other)])
        except (ValueError, KeyError) as e:
            return jsonify(error=str(e)), 409

        return jsonify(ok=True, category=other)

    @app.patch('/api/operator')
    def operator_rename():
        """{operator, new_name}: the operator's new name on both maps, for every line it runs; their waypoints, paths and path fingerprints keep with them"""
        f = need_map()
        j = request.get_json(); old, new = j['operator'], (j.get('new_name') or '').strip()
        try:
            with first():
                routes = ST.rename_operator(f, old, new)
                if new == old: return jsonify(ok=True, routes=0)
                for doc, save in ((P.waypoints_doc(), P.save_waypoints_doc), (P.geometry_doc(), P.save_geometry_doc)):
                    if old in doc: doc[new] = doc.pop(old); save(doc)

                locks = D.load()
                if any(old in (k.get('only') or ()) for k in locks):          # track kept to it stays its own
                    D.save([{**k, 'only': sorted({new if x == old else x for x in k['only']})} if old in (k.get('only') or ()) else k for k in locks]); P.apply_locks()

                sigs = read_json(P.SIG_FILE, {}).get('sigs', {})                  # the paths themselves have not changed
                keys = [(l, p, c) for l, p, c in routes if '|'.join((old, l, p, c)) in sigs]
                P._record_sigs({(new, l, p, c): sigs['|'.join((old, l, p, c))] for l, p, c in keys}, drop=[(old, l, p, c) for l, p, c in keys])
        except (ValueError, KeyError) as e:
            return jsonify(error=str(e)), 409

        return jsonify(ok=True, operator=new, routes=len(routes))

    @app.patch('/api/line')
    def line_rename():
        """{operator, line, new_name}: the line's new name on both maps, for every pattern on it; their waypoints, paths and path fingerprints keep with them"""
        f = need_map()
        j = request.get_json(); op, old, new = j['operator'], j['line'], (j.get('new_name') or '').strip()
        try:
            with first():
                routes = ST.rename_line(f, op, old, new)
                if new == old: return jsonify(ok=True, routes=0)
                for doc, save in ((P.waypoints_doc(), P.save_waypoints_doc), (P.geometry_doc(), P.save_geometry_doc)):
                    if old in doc.get(op, {}): doc[op][new] = doc[op].pop(old); save(doc)

                sigs = read_json(P.SIG_FILE, {}).get('sigs', {})                  # the paths themselves have not changed
                keys = [(p, c) for p, c in routes if '|'.join((op, old, p, c)) in sigs]
                P._record_sigs({(op, new, p, c): sigs['|'.join((op, old, p, c))] for p, c in keys}, drop=[(op, old, p, c) for p, c in keys])
        except (ValueError, KeyError) as e:
            return jsonify(error=str(e)), 409

        return jsonify(ok=True, line=new, routes=len(routes))

    @app.delete('/api/route_def')
    def route_delete():
        f = need_map()
        op, line, pat, cat = pat_args(request.args)
        try:
            with first(): remove_route(f, op, line, pat, cat)
        except ValueError as e:
            return jsonify(error=str(e)), 409

        return jsonify(ok=True)

    def fit_copy(f, op, line, pat, cat):
        """A route copied from the other map drops the platforms its own map does not have; waypoints pinned to them follow"""
        repin({(op, line, pat, cat): ST.fit_to_map(f, op, line, pat, cat)})

    def repin(moved: dict) -> None:
        """{route: {old stop: new stop | None}}: waypoints pinned to these stops follow, or go"""
        wdoc, any_ = P.waypoints_doc(), False
        for (op, line, pat, cat), done in moved.items():
            e = _get(wdoc, op, line, pat, cat)
            if not done or not e or not e.get('waypoints'): continue
            out = []
            for w in e['waypoints']:
                k = w.get('stop') if isinstance(w, dict) else None
                if k in done and done[k] is None: continue
                out.append(dict(w, stop=done[k]) if k in done else w)

            e['waypoints'] = out; any_ = True

        if any_: P.save_waypoints_doc(wdoc)

    def inherit(f, op, line, pat, src, dst):
        """The dst version of a pattern takes the stops and waypoints of its src version and is traced again on its own map"""
        ST.copy_route(f, op, line, pat, src, dst)
        wdoc = P.waypoints_doc(); have = (_get(wdoc, op, line, pat, src) or {}).get('waypoints')
        if have: _get(wdoc, op, line, pat, dst, create=True)['waypoints'] = json.loads(json.dumps(have))          # the path between the stops bends the same way
        else: _drop(wdoc, op, line, pat, dst)

        P.save_waypoints_doc(wdoc); fit_copy(f, op, line, pat, dst)
        try: P.compile_one(op, line, pat, dst, keep=True)
        except Exception: pass                                                           # it can be refreshed from the route's own button

    @app.post('/api/route_inherit')
    def route_inherit():
        """{operator, line, pattern, category}: that version takes the stops and platforms of the same pattern on the other map (its path is traced again on its own map)."""
        f = need_map()
        j = request.get_json(); op, line, pat, dst = j['operator'], j['line'], j['pattern'], j['category']
        src = 'Present' if dst == 'Fantasy' else 'Fantasy'
        try:
            with first():
                cats = data()[0][op][line]
                if pat not in (cats.get(src) or {}) or pat not in (cats.get(dst) or {}): return jsonify(error=f"this route has no {'Present' if src == 'Present' else 'Future'} version to copy from"), 409
                inherit(f, op, line, pat, src, dst)
        except (ValueError, KeyError) as e:
            return jsonify(error=str(e)), 409

        return jsonify(ok=True)

    @app.post('/api/route_maps')
    def route_maps():
        """Which map(s) a pattern is on; one added starts with the other's stops and is traced on its own map"""
        f = need_map()
        j = request.get_json(); op, line, pat = j['operator'], j['line'], j['pattern']
        want = {'present': {'Present'}, 'future': {'Fantasy'}, 'both': {'Present', 'Fantasy'}}.get(j['value'])
        if want is None: abort(400)
        try:
            with first():
                cats = data()[0][op][line]
                have = {c for c in ('Present', 'Fantasy') if pat in (cats.get(c) or {})}
                if not have: return jsonify(error='no such route'), 404
                mode = next((cats[c][pat].get('Mode') for c in ('Present', 'Fantasy') if c in have), None)
                for c in sorted(want - have):                                                    # add first: if that fails nothing has been removed
                    RT.create_route(f, op, line, pat, c, mode)
                    if len(have) == 1: inherit(f, op, line, pat, next(iter(have)), c)          # the new version starts identical to the one it joins

                for c in sorted(have - want): remove_route(f, op, line, pat, c)
        except (ValueError, KeyError) as e:
            return jsonify(error=str(e)), 409

        return jsonify(ok=True)

    @app.get('/api/seed')
    def seed():
        """Stations/nodes along the pattern, in order: a starting set of waypoints."""
        from core.station_resolver import build_coordinate_sequence
        Lines, Segments, Nodes, Stations, _ = data()
        op, line, pat, cat = pat_args(request.args)
        pd = Lines[op][line][cat][pat]
        return jsonify([[round(a, 6), round(b, 6)] for a, b in
                        build_coordinate_sequence(pd, Segments, Nodes, Stations)])

    @app.get('/api/stations')
    def line_stations():
        """Stations served by any pattern of this line (same category), with their coordinates."""
        from core.station_resolver import build_station_sequence
        Lines, Segments, Nodes, Stations, _ = data()
        op, line, cat = request.args['operator'], request.args['line'], request.args['category']
        out = {}
        shown = {l: ps for l, ps in ((run_of(op, line, p, cat)[1:3]) for p in (Lines.get(op, {}).get(line, {}).get(cat) or {}))}; mine = Lines.get(op, {}).get(line, {}).get(cat) or {}
        for pd in [*mine.values(), *(Lines[op][l][cat][p] for l, p in shown.items() if l != line)]:
            for sk in build_station_sequence(pd, Segments):
                st = Stations.get(sk)
                if st and st.get('Location') and sk not in out:
                    out[sk] = {'key': sk, 'label': st.get('Label') or plain_name(sk), 'lat': st['Location'][0], 'lon': st['Location'][1]}

        return jsonify(list(out.values()))

    @app.put('/api/stations')
    def move_stations_api():
        f = need_map()
        moves = request.get_json().get('moves') or {}
        try:
            with first():
                out = move_stations(f, moves); forget_stations(f)
                reps = P.recompile_stop_users(moves.keys())        # routes that stop at a moved station / platform follow it
                return jsonify({**out, 'reports': reps})
        except (ValueError, StopIteration) as e:
            return jsonify(error=str(e)), 409

    # Stations and platforms (the detailed map)
    def _bbox_arg():
        s, w, n, e = map(float, request.args['bbox'].split(','))
        return s, w, n, e

    @app.get('/api/osm_stops')
    def osm_stops():
        """Named stops of OpenStreetMap (points) in a box: a hint for naming a station."""
        return jsonify(ready=P.store.has_stops(), stops=P.store.osm_stops(_bbox_arg(), 3000))

    @app.get('/api/station_lines')
    def station_lines():
        """The lines stopping at a station on one map, with their colors"""
        from core import route_colors as RC
        f = need_map()
        mine = RC.explicit(load_namespace_cached(f)['Lines'])
        return jsonify([{**l, 'color': mine.get((l['operator'], l['line'])) or RC.auto(l['operator'], l['line'])} for l in ST.lines_at(f, request.args['station'], 'Fantasy' if request.args.get('map') == 'future' else 'Present')])

    @app.get('/api/pattern_stops')
    def pattern_stops_get():
        f = need_map()
        a = request.args
        try: op, line, pat, cat = pat_args(a); return jsonify(ST.pattern_stops(f, op, line, cat, pat))
        except KeyError: abort(404)

    def through_links(f, cat):
        from core.through import Links
        ns = load_namespace_cached(f)
        return Links(ns['Lines'], cat, ns['Segments'], _flat_stations(f, ns), P.geometry_doc(True))

    def through_ends(f, j):
        """The ends of a route, and the lines its trains run on as there, for the page"""
        from core import route_colors as RC
        ns = load_namespace_cached(f); r = (j['operator'], j['line'], j['pattern']); pd = ns['Lines'][r[0]][r[1]][j['category']][r[2]]
        if pd.get('Becomes'): return {'ends': [], 'why': 'becomes'}          # its whole run is drawn as one route already
        if (*r, j['category']) in P.waiting: return {'ends': [], 'why': 'waiting'}
        L = through_links(f, j['category']); mine = RC.explicit(ns['Lines'])
        if r not in set(L.routes()): return {'ends': [], 'why': 'untraced'}
        named = lambda l: {'operator': l[0], 'line': l[1], 'color': mine.get(l) or RC.auto(*l)}
        return {'ends': [{'at': e['at'], 'all': e['all'], 'more': [named(l) for l in e['more']], 'lines': [{**named(l['line']), 'match': bool(l['match']), 'state': l['state'], 'by': l['by'], 'own': l.get('own')} for l in e['lines']]} for e in L.ends(r)]}

    @app.get('/api/through')
    def through_get():
        f = need_map()
        try: return jsonify(through_ends(f, request.args))
        except KeyError: abort(404)

    @app.post('/api/through')
    def through_set():
        """{operator, line, pattern, category, at, all: bool} or {..., at, to: [operator, line], state: 'off' | 'on' | 'some' | 'every'}"""
        from core import through as TH
        f = need_map()
        j = request.get_json(); r = (j['operator'], j['line'], j['pattern'])
        def go(segs, lns, ns):
            L = TH.Links(lns, j['category'], segs, through_links(f, j['category']).stations, P.geometry_doc(True))
            if r not in L.calling(j['at']) or not L.at(r, j['at'])['end']: raise ValueError('This route does not end there')
            if 'all' in j: TH.set_all(L, r, j['at'], bool(j['all']))
            else: TH.set_line(L, r, j['at'], tuple(j['to']), j['state'])

        try:
            with first(): edit_wiring(f, go); return jsonify(through_ends(f, j))
        except (ValueError, KeyError) as e:
            return jsonify(error=str(e)), 409

    @app.post('/api/pattern_stops')
    def pattern_stops_edit():
        f = need_map()
        j = request.get_json(); j['operator'], j['line'], j['pattern'], j['category'] = pat_args(j)
        try:
            with first():
                ch = j.get('change') or {}
                if 'plan' in j: ST.plan_stops(f, j['operator'], j['line'], j['category'], j['pattern'], j['plan'])          # every stop as it should be, in one write
                elif 'move' in ch:
                    mv = ch['move']; ST.move_stop(f, j['operator'], j['line'], j['category'], j['pattern'], mv['key'], mv['near'], mv.get('side', 'after'), int(mv.get('nth') or 0), int(mv.get('near_nth') or 0))
                else:
                    if ch.get('shuttle'): j['change'] = {**ch, 'platforms': P.shuttle_platforms(j['operator'], j['line'], j['pattern'], j['category'])}          # only the platforms on its own tracks, not those of other lines at its stations
                    ST.edit_pattern_stops(f, j['operator'], j['line'], j['category'], j['pattern'], j['change'])

                fit_all({(j['operator'], j['line'], j['pattern'], j['category'])})
                out = ST.pattern_stops(f, j['operator'], j['line'], j['category'], j['pattern'])
                reports = [] if 'becomes' in ch else P.recompile_later([(j['operator'], j['line'], j['pattern'], j['category'])])          # the stops are the route: a new stop list is a new path (a line change leaves the path as it is), worked out in the background

                return jsonify({**out, 'reports': reports, 'trace': trace_of(j['operator'], j['line'], j['pattern'], j['category'])})
        except (ValueError, KeyError) as e:
            return jsonify(error=str(e)), 409

    stl, stl_seen = {'sig': None, 'list': None, 'ver': None, 'hash': {}}, collections.OrderedDict()          # stl_seen: version -> each station as it was then, for the versions a page may still hold

    def stations_all(f):
        """Every station of the detailed map, as the tracer shows it. Built once and kept until a map file changes (it scans every route for usage)."""
        sig = stations_sig(f)
        if stl['sig'] != sig or stl['list'] is None: stl.update(sig=sig, list=station_rows(f), ver=None)
        return stl['list']

    def stations_sig(f):
        import glob
        return tuple(os.path.getmtime(x) for x in sorted(glob.glob(os.path.join(os.path.dirname(f), '*.py'))) + list(AV.FILES) if os.path.exists(x))

    def station_rows(f, only_one=None):
        users = group_users(load_namespace_cached(f)); use = station_usage(f); fut = AV.platform_versions(); only = AV.load(); fnames = AV.future_names(); out = []
        for name, d in load_namespace_cached(f)['Stations'].items():
            if only_one is not None and name != only_one: continue
            plats = d.get('Platforms') or {}
            pts = [d['Location']] if d.get('Location') else [(v['Location'] if isinstance(v, dict) else v) for v in plats.values()]
            lo = d.get('Location') or (sum(q[0] for q in pts) / len(pts), sum(q[1] for q in pts) / len(pts))
            eff = {p: AV.effective(only, name, p or None) for p in [''] + list(plats)}
            out.append({'name': name, 'title': plain_name(name), 'location': list(lo), 'single': 'Location' in d,
                        'used': {'': use.get(name, [])} | {p: use.get(f"{name} {{{p}}}", []) for p in plats}, 'span': d.get('Span'), 'label': d.get('Label'), 'major': d.get('Major'), 'type': 'Airport' if is_airport(d) else None,
                        'region': d.get('Region'), 'futureName': fnames.get(name), 'level': d.get('Level'),
                        'maps': {p: v for p, v in eff.items() if v != 'both'},                     # what each platform is: 'present' / 'future' (absent: both). '' is the station's own setting
                        'own': [p for p in plats if AV.key_of(name, p) in only],                  # platforms with a setting of their own (the rest follow the station)
                        'future': {p: fut[AV.key_of(name, p)] for p in [''] + list(plats) if AV.key_of(name, p) in fut},      # a Future shape made earlier (no longer created)
                        'groups': {g: {'platforms': ps, 'fields': (d.get('GroupFields') or {}).get(g) or {}, 'lines': users.get((name, g), [])} for g, ps in (d.get('Groups') or {}).items()},          # its named platform groups, and the lines using each
                        'pts': pts,
                        'platforms': {p: _pl_type(dict(v) if isinstance(v, dict) else {'Location': v}) for p, v in plats.items()}})

        return out

    @app.get('/api/station_list')
    def station_list():
        """Stations of the detailed map (in a box, or all of them), as written there (platforms, spans)."""
        f = map_file()
        if not f: return jsonify([])
        out = stations_all(f)
        if 'since' in request.args:          # {v, all} or, for a page holding an earlier version, {v, changed: [[place in the list, station], ...], gone: [names]}
            if stl['ver'] is None or stl['list'] is not out:
                kept, now = stl['hash'], {}
                for x in out:          # a station that is as it was keeps its number
                    k = kept.get(x['name']); now[x['name']] = k[1] if k and k[0] == x else hash(json.dumps(x, sort_keys=True, default=str))

                stl['hash'] = {x['name']: (x, now[x['name']]) for x in out}
                ver = f"{stl_run}-{hash(tuple(now.items())) & 0xffffffffffff:x}"; stl['ver'] = ver; stl_seen[ver] = now; stl_seen.move_to_end(ver)
                while len(stl_seen) > 40: stl_seen.popitem(last=False)

            ver = stl['ver']; now, was = stl_seen[ver], stl_seen.get(request.args['since']); bare = lambda x: {k: v for k, v in x.items() if k != 'pts'}
            if was is None: return jsonify(v=ver, all=[bare(x) for x in out])
            return jsonify(v=ver, changed=[[i, bare(x)] for i, x in enumerate(out) if was.get(x['name']) != now[x['name']]], gone=[k for k in was if k not in now])

        if 'bbox' in request.args:
            box = _bbox_arg()
            out = [x for x in out if any(box[0] <= q[0] <= box[2] and box[1] <= q[1] <= box[3] for q in x['pts'])]

        return jsonify([{k: v for k, v in x.items() if k != 'pts'} for x in out[:5000]])

    @app.post('/api/platform_spans')
    def platform_spans_api():
        """{map, between: [a, b], count?}: the platform between two points clicked on one rail, and with count the same on the tracks beside it: {spans: [{a, b, mid, length_m, pts, ...} | null, ...]} (empty when the two are not on the same rail)."""
        j = request.get_json(); net = P.net(j.get('map', 'present'))
        with nolock:   # read-only: networks are replaced whole when edited, never changed in place
            return jsonify(spans=spans_beside(net, tuple(j['between'][0]), tuple(j['between'][1]), max(1, min(MAX_TRACKS, int(j.get('count', 1))))))

    @app.get('/api/platform_starts')
    def platform_starts_api():
        """Where platforms would start if (lat, lng) were clicked, on that rail and count - 1 beside it, and which way the rail runs there: {points, way}."""
        net, p = P.net(request.args.get('map', 'present')), (float(request.args['lat']), float(request.args['lng']))          # read-only: networks are replaced whole when edited, never changed in place
        with nolock: return jsonify(points=starts_beside(net, p, max(1, min(MAX_TRACKS, int(request.args.get('count', 1))))), way=way_at(net, p))

    @app.get('/api/snap')
    def snap_api():
        """The nearest rail point to (lat, lng) on the given map: {point, dist_m, edge} or {point: null}."""
        with nolock:   # read-only: networks are replaced whole when edited, never changed in place
            r = snap_point(P.net(request.args.get('map', 'present')), (float(request.args['lat']), float(request.args['lng'])), float(request.args.get('max_m', 30)))

        return jsonify(r or {'point': None})

    @app.post('/api/platform_default')
    def platform_default_api():
        """A platform of ~80 m centred on the rail nearest a point (for a station dot that has no span yet)."""
        j = request.get_json()
        with nolock:   # read-only: networks are replaced whole when edited, never changed in place
            sp = default_span(P.net(j.get('map', 'present')), tuple(j['at']), float(j.get('length_m', 80)))

        return jsonify(span=sp)

    # Locked track directions
    @app.get('/api/directions')
    def directions_view():
        """The locked stretches in a box, as the map `map` sees them: [{p: path oriented the way trains may run}]."""
        return jsonify(D.arrows(P.net(request.args.get('map', 'present')), _bbox_arg()))          # no lock: the locks are swapped in whole, so this never waits for a click

    @app.get('/api/directions/probe')
    def directions_probe():
        """Hover: the stretch of track under a point and which way it is locked, so the tool can light it up before a click."""
        if not lock.acquire(timeout=1.5):                                   # another request is busy: say so quickly rather than queue behind it
            return jsonify(error='busy'), 503

        try:
            try: out = D.probe(P.net(request.args.get('map', 'present')), (float(request.args['lat']), float(request.args['lon'])))
            except ValueError as e: return jsonify(error=str(e)), 404
        finally: lock.release()

        return jsonify(out)

    @app.post('/api/directions/cycle')
    def directions_cycle():
        """Click on track: free -> one way -> the other way -> free (kind nogo: closed, only: kept to `operators`), for the whole stretch up to the next junctions."""
        j = request.get_json(); which = j.get('map', 'present'); scope = 'present' if which == 'present' else 'future'; op = request.headers.get('X-Op')
        with held(op):
            try:
                if j.get('kind') == 'only': out = D.keep_to(P.net(which), scope, j['at'], D.load(), [str(x)[:120] for x in j.get('operators') or []][:40])
                else: out = D.cycle(P.net(which), scope, j['at'], D.load(), j.get('kind') or 'dir')
            except ValueError as e: return jsonify(error=str(e)), 400

            commit(op); D.save(out['locks']); P.apply_locks()
            P.mark_dirty([tuple(p) for p in out['pts']], scope)               # routes along it need re-tracing: shown by Refresh affected lines

        return jsonify(dir=out.get('dir', 0), only=out.get('only'), pts=out['pts'], stretch_edges=len(out['edges']))

    @app.put('/api/platform_maps')
    def platform_maps():
        """{station, platform: name | null, value: 'present' | 'future' | 'both'}. platform null: the whole station (every platform, their own settings cleared). Routes of a map it is no longer on lose it: they stop at another platform they use there that is on their map, or not at all"""
        j = request.get_json()
        with first():
            AV.choose(j['station'], j.get('platform') or None, j['value'])
            f = map_file()
            if not f: return jsonify({'reports': []})
            routes, _ = _fit_lines(f, [j['station']])          # a group's platforms on each map may differ now
            moved, bad = ST.leave_map(f, j['station']); repin(moved)
            return jsonify({'reports': P.recompile_later(list(dict.fromkeys([*routes, *moved]))), 'problems': bad, 'lost': sum(1 for d in moved.values() if None in d.values())})

    @app.put('/api/future_name')
    def future_name_set():
        """{station, name}: what the Future map calls this station (blank: its usual name)."""
        j = request.get_json()
        with first():
            AV.set_future_name(j['station'], j.get('name'))
            return jsonify({'name': (j.get('name') or '').strip()})

    @app.put('/api/platform_future')
    def platform_future_set():
        """{station, platform|null, fields: {Location, Span}}: give a platform its own Future version (or change it). A new Future version starts as a copy of the platform."""
        j = request.get_json(); key = AV.key_of(j['station'], j.get('platform'))
        with first():
            return jsonify({'future': AV.set_platform_version(key, j['fields']), 'reports': P.recompile_stop_users([key], 'Fantasy')})

    @app.delete('/api/platform_future')
    def platform_future_drop():
        """{station, platform|null}: the Future map uses the shared platform again."""
        j = request.get_json(); key = AV.key_of(j['station'], j.get('platform'))
        with first():
            AV.drop_platform_version(key)
            return jsonify({'reports': P.recompile_stop_users([key], 'Fantasy')})

    @app.post('/api/platform_spans_through')
    def platform_through_api():
        """The platform between two points that are already on rails (an end was dragged): {span} (null when they are not one continuous track)."""
        j = request.get_json()
        with nolock:   # read-only: networks are replaced whole when edited, never changed in place
            return jsonify(span=span_through(P.net(j.get('map', 'present')), tuple(j['a']), tuple(j['b']), j.get('keep')))

    @app.post('/api/platform_slide')
    def platform_slide_api():
        """The same platform moved onto the rail nearest `to` (dragged by its middle): {span} or null."""
        j = request.get_json()
        with nolock:   # read-only: networks are replaced whole when edited, never changed in place
            return jsonify(span=slide(P.net(j.get('map', 'present')), tuple(j['to']), tuple(j['a']), tuple(j['b'])))

    @app.post('/api/platform_move_set')
    def platform_move_set_api():
        """{map, spans: [[a, b], ...], dlat, dlng}: those platforms moved together: {spans: [...]} or {spans: null} when one does not fit on a rail there."""
        j = request.get_json()
        with nolock:
            return jsonify(spans=move_set(P.net(j.get('map', 'present')), j['spans'], float(j['dlat']), float(j['dlng'])))

    @app.post('/api/platform_shapes')
    def platform_shapes_api():
        """The rail each given span [a, b] covers, to draw it along the track: {shapes: [[[lat, lon], ...] | null, ...]}."""
        j = request.get_json(); net = P.net(j.get('map', 'present'))
        cache = net.__dict__.setdefault('_shapes', collections.OrderedDict())       # per network: an edit makes a new network, so stale shapes go with the old one
        t_end = time.time() + 2.5; out = []
        for sp in j['spans'][:400]:
            k = tuple(round(v, 7) for p in sp[:2] for v in p[:2])
            if k in cache: out.append(cache[k])
            elif time.time() > t_end: out.append(False)                           # out of time: false = "not worked out yet, ask again"
            else: out.append(cache.setdefault(k, shape(net, sp)))

        while len(cache) > 20000: cache.popitem(last=False)
        return jsonify(shapes=out)

    @app.post('/api/station')
    def station_create():
        f = need_map()
        j = request.get_json()
        try:
            with first():
                try: home = home_of(f, j['location'])
                except Exception: app.logger.exception('no municipality found'); home = None          # the station is made all the same
                was = stations_all(f)
                out = M.create_station(f, j['name'], j['location'], home or j.get('region'), j.get('span'), more=j.get('more'), Label=j.get('label'), Major=j.get('major'), Type=j.get('type'))
                if j.get('maps') in ('present', 'future'):          # a new station is on the map it was made on
                    AV.choose(out['name'], None, j['maps'])

                i = next((i for i, k in enumerate(load_namespace_cached(f)['Stations']) if k == out['name']), None)
                if i is not None: stl.update(sig=stations_sig(f), list=was[:i] + station_rows(f, out['name']) + was[i:], ver=None)          # one station more: the others are as they were
                return jsonify(out)
        except ValueError as e:
            return jsonify(error=str(e)), 409

    @app.get('/api/municipalities')
    def municipalities():
        """Municipalities already used by stations (with their subdivision and country), most used first: suggestions while typing."""
        f = need_map()
        q = (request.args.get('q') or '').strip().lower()           # optional: the tracer asks for all of them once and filters as you type
        seen: dict = {}
        for st in stations_all(f):
            r = st.get('region')
            if r and len(r) >= 3 and r[0]:
                k = (r[0], r[1], r[2]); seen[k] = seen.get(k, 0) + 1

        out = [{'municipality': m, 'subdivision': sub, 'country': c, 'text': f"{m}, {sub}, {c}", 'n': n} for (m, sub, c), n in seen.items()
               if not q or q in m.lower() or q in f"{m}, {sub}, {c}".lower()]
        out.sort(key=lambda x: (not x['municipality'].lower().startswith(q), -x['n'], x['municipality'].lower()))
        return jsonify(out[:500])

    def with_accents(f, name, hit):
        """The name as another station in the same state and country has it with its accents (San Jose, California is not San José, Costa Rica), else as it is"""
        if not name.isascii(): return name
        return next((r[0] for st in stations_all(f) if (r := st.get('region')) and tuple(r[1:3]) == tuple(hit) and not r[0].isascii() and TW.plain(r[0]) == TW.plain(name)), name)

    def home_of(f, at):
        """The [municipality, subdivision, country] a place is in, from the borders kept on this computer; outside every town the municipality is ''. None where there are no borders to tell from"""
        if not at or not TW.available() or not (hit := TW.place(*at)) or not TW.covered(hit[1]): return None
        town = TW.town_at(*at, *hit)
        return [with_accents(f, town, hit) if town else '', *hit]

    NO_TOWNS = "The town borders are not on this computer yet: run 'python -m devtools towns' once"

    @app.put('/api/station_regions_missing')
    def station_regions_missing():
        """Fills in the municipality of every station without one; the others are left as they are"""
        f = need_map()
        if not TW.available(): return jsonify(error=NO_TOWNS), 409
        try:
            with first():
                found = {st['name']: h for st in stations_all(f) if not st.get('region') and (h := home_of(f, st.get('location')))}
                def go(raw, ns):
                    for name, region in found.items():
                        if name in raw and not raw[name].get('Region'): raw[name]['Region'] = region

                out = M.edit_stations(f, go) if found else {}
                return jsonify({**out, 'found': list(found.items())})
        except ValueError as e:
            return jsonify(error=str(e)), 409

    @app.put('/api/station_region')
    def station_region():
        """Sets a station's municipality; subdivision and country come from its position unless picked. find: the municipality does too. An empty one is a place outside every town: only the subdivision is shown"""
        from core import regions as RG
        f = need_map()
        j = request.get_json(); name = j['station']; mun = (j.get('municipality') or '').strip()
        if j.get('find'):
            if not TW.available(): return jsonify(error=NO_TOWNS), 409
            at = next((st.get('location') for st in stations_all(f) if st['name'] == name), None)
            if not (home := home_of(f, at)): return jsonify(error='The town borders of this country are not on this computer: type the town in'), 409
            with first(): return jsonify({**M.set_station(f, name, {'Region': home}), 'region': home})

        try:
            with first():
                # where the station is decides the state and country: a picked suggestion only names the town (Pontiac, Illinois is not Pontiac, Michigan)
                sub, code = (j.get('subdivision') or '').strip(), (j.get('country') or '').strip()
                d = M.load_namespace(f)['Stations'].get(name)
                if d is None: raise ValueError(f"unknown station '{name}'")
                pts = [d['Location']] if d.get('Location') else [(v['Location'] if isinstance(v, dict) else v) for v in (d.get('Platforms') or {}).values()]
                hit = TW.place(sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)) if pts and RG.available() else None
                if hit: sub, code = hit
                elif not (sub and code):
                    if not pts: raise ValueError(f"'{name}' has no location")
                    if not RG.available(): raise ValueError("no outlines in data/regions to find the country and state from")
                    raise ValueError(f"'{name}' is not inside any country outline in data/regions")

                if mun and mun.isascii() and pts:          # typed without its accents: Montreal is saved as Montréal
                    home = home_of(f, [sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)])
                    if home and not home[0].isascii() and TW.plain(home[0]) == TW.plain(mun): mun = home[0]
                    else: mun = with_accents(f, mun, (sub, code))

                out = M.set_station(f, name, {'Region': [mun, sub, code]})
                return jsonify({**out, 'region': [mun, sub, code]})
        except ValueError as e:
            return jsonify(error=str(e)), 409

    @app.put('/api/station')
    def station_set():
        f = need_map()
        j = request.get_json()
        try:
            with first():
                out = M.set_station(f, j['name'], j['fields'])
                return jsonify({**out, 'reports': P.recompile_stop_users([j['name']])})
        except ValueError as e:
            return jsonify(error=str(e)), 409

    def _twin_ok(station_raw, station, name, maps, me=None):
        """May this platform share its name with one the station already has? Only when they are on different maps (Present only / Future only)."""
        pl = (station_raw or {}).get('Platforms') or {}
        if not name or name not in pl or name == me: return False
        d = AV.load(); mine = maps if me is None else AV.effective(d, station, me)
        theirs = AV.effective(d, station, name)
        if mine in ('present', 'future') and theirs in ('present', 'future') and mine != theirs: return True
        raise ValueError(f"'{station}' already has a platform '{name}' on {'both maps' if theirs == 'both' else theirs + ' only'}. Two platforms can share a name only "
                         "when one is Present only and the other Future only: change that setting first.")

    @app.post('/api/platform')
    def platform_add():
        f = need_map()
        j = request.get_json()
        try:
            with first():
                was = load_namespace_cached(f)['Stations'].get(j['station']) or {}
                items = [{'platform': x.get('platform'), 'location': x['location'], 'span': x.get('span'), 'Major': x.get('major', False), 'Type': x.get('type', False),
                          'twin': _twin_ok(was, j['station'], (x.get('platform') or '').strip(), j.get('maps'))} for x in j.get('items') or [j]]          # one platform, or several added together
                out = M.add_platforms(f, j['station'], items, first=j.get('first') or 'Main')
                if 'Location' in was:                               # a one-platform station gained a second: a Future shape made earlier moves to the platform that was its own
                    AV.rename({j['station']: f"{j['station']} {{{j.get('first') or 'Main'}}}"}, only=('overrides',))

                for n in out['platforms'] if j.get('maps') in ('present', 'future') else []:
                    if n: AV.choose(j['station'], n, j['maps'])             # the map it was made on (kept only where that differs from its station)

                return jsonify({**out, **_sync_groups(f, [j['station']])})          # lines using all of the station's platforms take the new ones too
        except ValueError as e:
            return jsonify(error=str(e)), 409

    def _sync_groups(f, stations, renamed=None, without=None) -> dict:
        """Lines using a platform group of these stations take on its platforms as they are now, and are traced again"""
        routes, bad = _fit_lines(f, stations, renamed, without)
        return {'reports': P.recompile_later(routes), 'problems': bad}

    def fit_all(only=None) -> list[tuple]:
        """Stops that use a platform group, or all of their station's platforms: those of them the route gets to without reversing, as the track and its stops are now -> the routes changed. only: these routes. Called with the lock held"""
        f = map_file(); routes = []
        for op, line, pat, cat, station in ST.group_stops(f) if f else ():
            if only is None or (op, line, pat, cat) in only: routes += ST.sync_groups(f, station, fit=P.reachable, only=(op, line, pat, cat))[0]

        return list(dict.fromkeys(routes))

    def fit_once():
        """Stops given a platform group before that meant those of it within reach: gone over once, after a start"""
        done, f = os.path.join(config.CACHE_DIR, 'groups_whole_runs'), map_file()
        if not f or os.path.exists(done): return
        for r in dict.fromkeys(x[:4] for x in ST.group_stops(f)):
            for *q, station in ST.group_stops(f):
                if tuple(q) == r: ST.reach_ahead(f, r, station, P.reachable)          # worked out before the lock is taken

            with first(): P.recompile_later(fit_all({r}))

        with open(done, 'w') as h: h.write('1')

    def _fit_lines(f, stations, renamed=None, without=None) -> tuple[list, list]:
        routes, bad = [], []
        for s in dict.fromkeys(stations): r, b = ST.sync_groups(f, s, renamed, without, P.reachable); routes += r; bad += b
        return list(dict.fromkeys(routes)), bad

    @app.put('/api/platform_group')
    def platform_group():
        """{station, name, platforms: [...]}: makes a group or changes what is in it; {station, name, rename}; {station, name}: removes it (its lines keep the platforms they had)"""
        f = need_map()
        j = request.get_json(); new = (j.get('rename') or '').strip()
        try:
            with first():
                out = M.set_group(f, j['station'], j['name'], j.get('platforms'), j.get('rename'))
                if j.get('platforms') is not None:          # other platforms: its lines take them on, and wait for Refresh affected lines
                    bad = _fit_lines(f, [j['station']])[1]; n = P.mark_routes(ST.group_routes(f, j['station'], j['name']))
                    return jsonify({**out, 'reports': [], 'problems': bad, 'waiting': n})

                return jsonify({**out, **_sync_groups(f, [j['station']], {j['name']: new} if new else None)})
        except ValueError as e:
            return jsonify(error=str(e)), 409

    @app.put('/api/platform_group_fields')
    def platform_group_fields():
        """{station, name, fields: {Label, Major, Airport}}: what a group's platforms have instead of the station's (see mapdata.set_group_fields)"""
        f = need_map()
        j = request.get_json()
        try:
            with first(): return jsonify(M.set_group_fields(f, j['station'], j['name'], j['fields']))
        except ValueError as e:
            return jsonify(error=str(e)), 409

    @app.put('/api/platform')
    def platform_set():
        f = need_map()
        j = request.get_json()
        try:
            with first():
                items = [(x['station'], x.get('platform'), x['fields']) for x in j.get('items') or [j]]          # one platform, or several moved together
                out = M.set_platforms(f, items)
                keys = [s if p is None else f"{s} {{{p}}}" for s, p, _ in items]
                return jsonify({**out, 'reports': P.recompile_stop_users(keys)})     # routes that stop here follow it
        except ValueError as e:
            return jsonify(error=str(e)), 409

    def _renamed(out, mapping, was):
        """After renaming / merging in the detailed map: pinned stops follow, and the routes that stop there are recompiled where that moved them (was: P.points_now before)"""
        P.rename_stops(mapping)
        AV.rename(mapping)
        routes, bad = _fit_lines(map_file(), [k.split(' {')[0] for k in mapping.values()])
        return {**out, 'reports': P.recompile_renamed(set(mapping.values()), was, routes), 'problems': bad}

    # Destinations: the venues and the stations serving each, all kept in the detailed map
    def _destinations(M, f):
        return M.load_namespace_cached(f).get('Destinations') or {}

    def _dest_item(M, cat, name, v):
        loc = v.get('Location'); im = v.get('Image')
        return {'cat': cat, 'name': name, 'location': list(loc) if loc else None, 'setting': M.exists_setting(v),
                'image': (im[0] if isinstance(im, (list, tuple)) and im else im) or '',
                'stations': list(v.get('Stations') or []), 'futureStations': list(v.get('FutureStations') or [])}

    @app.get('/api/destinations')
    def destinations_api():
        f = map_file()
        if not f: return jsonify({'items': [], 'found': False})
        dest = _destinations(M, f)
        return jsonify({'items': [_dest_item(M, cat, name, v) for cat, d in dest.items() for name, v in d.items() if isinstance(v, dict)], 'found': bool(dest)})

    @app.post('/api/destination_def')
    def destination_def():
        """Creates, updates or deletes a venue"""
        f = need_map()
        j = request.get_json(); act, cat, name = j.get('action'), j.get('cat'), j.get('name')
        try:
            with first():
                if act == 'create':
                    out = M.create_destination(f, cat, name, j['location'], M.EXISTS_OF.get(j.get('setting') or 'both', M.EXISTS_OF['both'])); new_name, new_cat = (name or '').strip(), cat
                elif act == 'update':
                    new_name, new_cat = (j.get('new_name') or name).strip(), j.get('new_cat') or cat
                    out = M.update_destination(f, cat, name, j.get('new_name'), j.get('new_cat'), j.get('location'), (j.get('image') or '').strip() or None)
                elif act == 'delete':
                    out = M.delete_destination(f, cat, name); new_name = new_cat = None
                else: return jsonify(error='unknown action'), 400
        except (ValueError, KeyError) as ex:
            return jsonify(error=str(ex)), 400

        return jsonify({**out, 'cat': new_cat, 'name': new_name})

    @app.get('/api/projects')
    def projects_list():
        """The projects (kept in the detailed map), with where each is"""
        sf = need_map()
        return jsonify(items=M.list_projects(sf), types=M.project_types(sf))

    @app.post('/api/project_def')
    def project_def():
        """{action: 'create', name, location, type, radius, description, link?, image?} | {action: 'update', name, ...fields to change} | {action: 'delete', name}"""
        sf = need_map()
        j = request.get_json(); act = j.get('action')
        try:
            with first():
                if act == 'create': out = M.create_project(sf, j.get('name'), j['location'], j.get('type'), j.get('radius'), j.get('description'), j.get('link') or '', j.get('image') or '')
                elif act == 'update': out = M.update_project(sf, j.get('name'), j.get('location'), (j.get('image') or '').strip() or None, j.get('type'), j.get('radius'), j.get('description'), j.get('new_name'))
                elif act == 'delete': out = M.delete_project(sf, j.get('name'))
                else: return jsonify(error='unknown action'), 400
        except (ValueError, KeyError, TypeError) as ex:
            return jsonify(error=str(ex)), 400

        return jsonify({**out, 'name': (j.get('new_name') or j.get('name') or '').strip()})

    @app.post('/api/destination')
    def destination_api():
        """{cat, name, stations?: [Present map stations], futureStations?: [Future map stations], setting?: 'present'|'future'|'both'}: which maps one venue is on and the stations serving it"""
        f = need_map()
        j = request.get_json(); cat, name = j['cat'], j['name']
        if name not in (_destinations(M, f).get(cat) or {}): return jsonify(error=f"no destination '{name}' in {cat}"), 400
        try:
            with first():
                def go(dest, ns):
                    have = set(ns['Stations'])
                    e = dest[cat][name]
                    for jk, lk in (('stations', 'Stations'), ('futureStations', 'FutureStations')):        # the stations serving it on the Present map / on the Future map
                        if jk not in j: continue
                        bad = [x for x in j[jk] if x not in have]
                        if bad: raise ValueError(f"no such station: {bad[0]}")
                        if j[jk]: e[lk] = list(dict.fromkeys(j[jk]))
                        else: e.pop(lk, None)

                    if j.get('setting'):
                        if j['setting'] not in M.EXISTS_OF: raise ValueError("setting must be present, future or both")
                        e['Exists'] = list(M.EXISTS_OF[j['setting']])

                out = M.edit_destinations(f, go)
                item = _dest_item(M, cat, name, _destinations(M, f)[cat][name])
        except ValueError as ex:
            return jsonify(error=str(ex)), 400

        return jsonify({**out, 'item': item})

    @app.post('/api/rename')
    def rename_api():
        """{station, name}, {station, platform, name} or {station, platforms: [[platform, name], ...]} (all at once: two may trade names); {station, platform, into} merges platforms."""
        f = need_map()
        j = request.get_json(); st = j['station']
        try:
            with first():
                raw = M.load_namespace_cached(f)['Stations'].get(st) or {}
                keys = ([st] if 'Location' in raw else []) + [f"{st} {{{p}}}" for p in (raw.get('Platforms') or {})]
                names = j.get('platforms') or ([[j['platform'], j['name']]] if j.get('platform') and 'into' not in j else [])
                was = P.points_now([f"{st} {{{p}}}" for p, _ in names] or [f"{st} {{{j['platform']}}}", f"{st} {{{j['into']}}}"] if 'into' in j or names else [st, *keys])
                if 'into' in j and 'platform' in j:
                    out = M.merge_platform(f, st, j['platform'], j['into']); m = {f"{st} {{{j['platform']}}}": f"{st} {{{j['into']}}}"}
                elif names:
                    out = M.rename_platforms(f, st, names, twin=lambda me, other: _twin_ok(raw, st, other, None, me=me))
                    m = {f"{st} {{{a}}}": f"{st} {{{b}}}" for a, b in out['renamed'].items()}
                else:
                    out = M.rename_station(f, st, j['name']); n = out['name']            # the same name as another station gets a hidden tag
                    m = {st: n, **{k: (n if k == st else f"{n} {{{k[len(st) + 2:-1]}}}") for k in keys}}            # the station itself too: its own map setting follows

                return jsonify(_renamed(out, m, was))
        except ValueError as e:
            return jsonify(error=str(e)), 409

    @app.post('/api/regroup')
    def regroup_api():
        """{platforms: [{station, platform (none: all of it)}], into: station | name: a new station's}: platforms split off into a station of their own, moved to another, or a whole station merged into one"""
        f = need_map()
        j = request.get_json()
        try:
            with first():
                was = P.points_now({x['station'] for x in j['platforms']} | ({j['into']} if j.get('into') else set()))
                out = M.regroup(f, [(x['station'], x.get('platform') or None) for x in j['platforms']], j.get('into'), j.get('name'))
                AV.regroup(out['moved'], out['gone'], out['name'], not j.get('into')); P.rename_stops(out['moved'])
                routes, bad = _fit_lines(f, [k.split(' {')[0] for kv in out['moved'].items() for k in kv])
                return jsonify({**out, 'reports': P.recompile_renamed(set(out['moved'].values()), was, routes), 'problems': bad})
        except (ValueError, KeyError) as e:
            return jsonify(error=str(e)), 409

    @app.get('/api/platform_users')
    def platform_users():
        """{station, platform?}: the routes stopping there on either map, to warn before deleting it"""
        f = need_map()
        st, p = request.args['station'], request.args.get('platform') or None
        return jsonify(held_by(f, st, p) if p else M.routes_using(f, st))

    @app.delete('/api/platform')
    def platform_delete():
        f = need_map()
        j = request.get_json()
        try:
            with first():
                st, p = j['station'], j.get('platform')
                if p and (held := held_by(f, st, p)): raise ValueError('still used by: ' + '; '.join(f"{r['operator']} {r['line']} ({r['pattern']})" for r in held[:5]))
                both = _sync_groups(f, [st], without=p) if p else {}          # lines using all of the station's platforms let go of it first
                out = {**M.delete_platform(f, st, p), **both}
                AV.drop_station(j['station'], j.get('platform'))
                return jsonify(out)
        except ValueError as e:
            return jsonify(error=str(e)), 409

    # Map layers
    @app.get('/api/edges')
    def edges():
        s, w, n, e = map(float, request.args['bbox'].split(','))
        net = P.net(request.args.get('map', 'present'))
        with nolock:   # read-only: networks are replaced whole when edited, never changed in place
            items = net.view((s, w, n, e), limit=int(request.args.get('limit', 12000)), include_removed=request.args.get('erased') == '1')

        return jsonify([{'id': i['id'], 'k': i['kind'], 'c': i['cls'],
                         'p': [[round(a, 6), round(b, 6)] for a, b in i['pts']]} for i in items])

    # Background map tiles, cached on disk; a failure returns an empty tile
    TILE_SRC = {'osm': (['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], 'image/png'),
                'sat': (['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
                         'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], 'image/jpeg'),
                'labels': (['https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
                            'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}'], 'image/png')}
    BLANK = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==')       # 1 px, fully transparent
    tile_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'cache', 'tiles')
    tile_gate, tile_failed, tile_rr = threading.Semaphore(4), {}, [0]          # few at a time: a dozen at once leaves no room on the wifi for anything else
    tile_busy, tile_lock = set(), threading.Lock()
    TILE_PAUSE_S = 0.15          # a tile is only downloaded if it is still wanted after this: zooming and panning past a place fetches nothing for it
    conn_pool, conn_lock = {}, threading.Lock()

    def http_get(url, timeout=8.0, headers=None):
        """GET through connections kept open and shared by every request thread: a tile costs one request, not a new TLS handshake each"""
        import http.client, urllib.parse
        u = urllib.parse.urlsplit(url)
        for fresh in (False, True):
            c = None
            if not fresh:
                with conn_lock:
                    idle = conn_pool.get(u.netloc)
                    c = idle.pop() if idle else None

            if c is None: c = http.client.HTTPSConnection(u.netloc, timeout=timeout)
            try:
                c.request('GET', u.path + (f'?{u.query}' if u.query else ''), headers={'User-Agent': 'rail-map-tracer/1.0 (local dev tool)', 'Accept': '*/*', **(headers or {})})
                r = c.getresponse(); body = r.read()
                if r.status in (200, 403, 404):
                    if not r.will_close:
                        with conn_lock: conn_pool.setdefault(u.netloc, []).append(c)

                    return body if r.status == 200 else b''          # b'': there is no such thing there, so no use asking again

                if r.status in (429, 502, 503, 504): time.sleep(0.4)
                raise OSError(f'HTTP {r.status}')
            except Exception:
                try: c.close()
                except Exception: pass

        return None

    def left(sock):
        """Whether the page has hung up: it no longer wants the tile it asked for"""
        try: return sock is not None and bool(select.select([sock], [], [], 0)[0]) and not sock.recv(1, socket.MSG_PEEK)
        except (OSError, ValueError): return True

    @app.get('/tiles/<layer>/<int:z>/<int:x>/<int:y>')
    def tile(layer, z, x, y):
        if layer not in TILE_SRC: abort(404)
        urls, mime = TILE_SRC[layer]; path = os.path.join(tile_dir, layer, str(z), str(x), f'{y}.bin')
        def out(body, ok=True):
            r = Response(body, mimetype=mime if ok else 'image/png')
            r.headers['Cache-Control'] = 'public, max-age=86400' if ok else 'no-store'
            r.headers['Access-Control-Allow-Origin'] = '*'; r.headers['Access-Control-Expose-Headers'] = 'X-Tile-Failed'      # tiles are asked for from the other name of this server (127.0.0.1 / localhost)
            if not ok: r.headers['X-Tile-Failed'] = '1'                          # the page asks again (with a pause) instead of leaving a hole
            return r

        def kept():
            try:
                with open(path, 'rb') as fh: return fh.read()
            except OSError: return None

        body = kept()
        if body: return out(body)
        if time.time() - tile_failed.get((layer, z, x, y), 0) < 2: return out(BLANK, False)        # just failed: a moment's rest before the page asks again
        sock, me = request.environ.get('werkzeug.socket'), (layer, z, x, y)
        time.sleep(TILE_PAUSE_S)
        while True:          # wait for a turn, and for anyone already fetching this same tile
            if left(sock): return out(BLANK, False)
            with tile_lock: mine = me not in tile_busy and tile_gate.acquire(blocking=False)
            if mine: break
            time.sleep(0.05)

        with tile_lock: tile_busy.add(me)
        try:
            body = kept()          # fetched by the other one meanwhile
            if body: return out(body)
            tile_rr[0] += 1
            for attempt in range(len(urls)):
                body = http_get(urls[(tile_rr[0] + attempt) % len(urls)].format(z=z, x=x, y=y))
                if body is not None: break
        finally:
            with tile_lock: tile_busy.discard(me)
            tile_gate.release()

        if body == b'': return out(BLANK)

        if not body:
            tile_failed[(layer, z, x, y)] = time.time()
            if len(tile_failed) > 5000: tile_failed.clear()
            return out(BLANK, False)

        try:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path + '.tmp', 'wb') as fh: fh.write(body)
            os.replace(path + '.tmp', path)
        except OSError:
            pass

        return out(body)

    # OSM platform outlines from the local copy (rebuilt by refresh_osm.py)
    @app.get('/api/osm_platforms')
    def osm_platforms():
        s, w, n, e = map(float, request.args['bbox'].split(','))
        if not PL.osm_ready(): return jsonify(ready=False, items=[])
        return jsonify(ready=True, items=PL.osm_query(s, w, n, e))

    # Trails, paths and old railways for the Trail tool: the rail graph only holds working track, so these come from Overpass for the area in view, cached on disk per 0.02° tile
    TRAIL_Q = ('[out:json][timeout:90];(way["railway"~"^(abandoned|razed|disused|dismantled)$"]({b});way["abandoned:railway"]({b});way["razed:railway"]({b});way["disused:railway"]({b});'
               'way["highway"~"^(path|cycleway|bridleway|track)$"]({b});way["highway"="footway"]["footway"!~"^(sidewalk|crossing)$"]({b}););out body geom;')
    TRAIL_URLS = ('https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter')
    TRAIL_T = 0.02
    trail_dir, trail_mem, trail_busy, trail_lock = os.path.join(config.CACHE_DIR, 'trails'), collections.OrderedDict(), set(), threading.Lock()
    trail_fail = [0.0, '']

    def trail_kind(t):
        for k in ('railway', 'abandoned:railway', 'razed:railway', 'disused:railway'):
            v = t.get(k)
            if v and (k != 'railway' or v in ('abandoned', 'razed', 'disused', 'dismantled')): return (v if k == 'railway' else k.split(':')[0]) + ' railway'

        return t.get('highway', 'way')

    def trail_cached(i, j):
        """One tile's trail ways from memory or the disk, or None when it has not been fetched yet"""
        key = (i, j)
        with trail_lock:
            if key in trail_mem: trail_mem.move_to_end(key); return trail_mem[key]

        path = os.path.join(trail_dir, f'{i}_{j}.json')
        if not os.path.exists(path) or time.time() - os.path.getmtime(path) > 60 * 86400: return None
        try:
            with open(path, encoding='utf-8') as fh: ways = json.load(fh)
        except (OSError, ValueError): return None

        with trail_lock:
            trail_mem[key] = ways
            while len(trail_mem) > 300: trail_mem.popitem(last=False)

        return ways

    def trail_fetch(tiles):
        """One Overpass query for a block of tiles, split back into the tiles each way touches and saved per tile"""
        import urllib.parse
        i0, i1, j0, j1 = min(t[0] for t in tiles), max(t[0] for t in tiles), min(t[1] for t in tiles), max(t[1] for t in tiles)
        b = f'{i0 * TRAIL_T:.4f},{j0 * TRAIL_T:.4f},{(i1 + 1) * TRAIL_T:.4f},{(j1 + 1) * TRAIL_T:.4f}'
        try:
            body = None
            for u in TRAIL_URLS:
                body = http_get(u + '?data=' + urllib.parse.quote(TRAIL_Q.format(b=b)), timeout=100.0)
                if body and body.lstrip().startswith(b'{'): break
                body = None

            if not body: trail_fail[:] = [time.time(), 'OpenStreetMap (Overpass) did not answer']; return
            els = json.loads(body).get('elements', [])
            out = {t: [] for t in tiles}
            for el in els:
                g = el.get('geometry') or []
                if el.get('type') != 'way' or len(g) < 2: continue
                w = {'id': el['id'], 'k': trail_kind(el.get('tags', {})), 'n': el.get('tags', {}).get('name', ''), 'nd': el['nodes'], 'p': [[round(q['lat'], 6), round(q['lon'], 6)] for q in g]}
                la, lo = [q['lat'] for q in g], [q['lon'] for q in g]
                for i in range(math.floor(min(la) / TRAIL_T), math.floor(max(la) / TRAIL_T) + 1):
                    for j in range(math.floor(min(lo) / TRAIL_T), math.floor(max(lo) / TRAIL_T) + 1):
                        if (i, j) in out: out[(i, j)].append(w)

            os.makedirs(trail_dir, exist_ok=True)
            for (i, j), ways in out.items():
                path = os.path.join(trail_dir, f'{i}_{j}.json')
                with open(path + '.tmp', 'w', encoding='utf-8') as fh: json.dump(ways, fh, separators=(',', ':'))
                os.replace(path + '.tmp', path)

            trail_fail[:] = [0.0, '']
        except Exception as e:
            trail_fail[:] = [time.time(), f'Loading trails failed: {e}']
        finally:
            with trail_lock: trail_busy.difference_update(tiles)

    @app.get('/api/osm_trails')
    def osm_trails():
        """Trail ways in a box: {items: [{id, k: kind, n: name, p: points, a/b: ways joined end to end at each end, xa/xb: another way passes through that end}], pending: tiles still loading}; missing tiles load in the background"""
        s, w, n, e = map(float, request.args['bbox'].split(','))
        tiles = [(i, j) for i in range(math.floor(s / TRAIL_T), math.floor(n / TRAIL_T) + 1) for j in range(math.floor(w / TRAIL_T), math.floor(e / TRAIL_T) + 1)]
        if len(tiles) > 36: return jsonify(items=[], pending=0, error='zoom in')
        parts = {t: trail_cached(*t) for t in tiles}
        todo = [t for t, v in parts.items() if v is None]
        with trail_lock:
            new = [t for t in todo if t not in trail_busy]
            if new and time.time() - trail_fail[0] > 5: trail_busy.update(new); threading.Thread(target=trail_fetch, args=(new,), daemon=True).start()

        ways = {}
        for part in parts.values():
            for wy in part or []: ways[wy['id']] = wy

        at = collections.defaultdict(list)                 # node -> [(way id, is an end of that way)]
        for wy in ways.values():
            last = len(wy['nd']) - 1
            for k, nd in enumerate(wy['nd']): at[nd].append((wy['id'], k in (0, last)))

        items = []
        for wy in ways.values():
            o = {'id': wy['id'], 'k': wy['k'], 'n': wy['n'], 'p': wy['p']}
            for tag, nd in (('a', wy['nd'][0]), ('b', wy['nd'][-1])):
                others = [x for x in at[nd] if x[0] != wy['id']]
                o[tag] = sorted({x[0] for x in others if x[1]}); o['x' + tag] = any(not x[1] for x in others)

            items.append(o)

        return jsonify(items=items, pending=len(todo), error=trail_fail[1] if todo and time.time() - trail_fail[0] < 30 else '')

    def reload(touched):
        """Rebuilds the networks after an edit; cached tiles and platform shapes away from the touched points carry over"""
        old = (P.present, P.future)
        P.reload_future()
        if not touched: return
        box = pad_bbox(bbox_of(touched), 300.0)
        areas = {'_tiles': lambda k: (k[2] * tile_size(k[1]), k[3] * tile_size(k[1]), (k[2] + 1) * tile_size(k[1]), (k[3] + 1) * tile_size(k[1])),
                 '_shapes': lambda k: pad_bbox(bbox_of([(k[0], k[1]), (k[2], k[3])]), 500.0)}
        for o, n in zip(old, (P.present, P.future)):
            if n is o: continue
            for name, area in areas.items():
                src = o.__dict__.get(name)
                if not src: continue
                dst = n.__dict__.setdefault(name, collections.OrderedDict())
                for k, v in list(src.items()):
                    if name == '_tiles' and v[1]: continue            # custom track's edges are numbered afresh with every rebuild: its tiles are never reused
                    b = area(k)
                    if b[2] < box[0] or b[0] > box[2] or b[3] < box[1] or b[1] > box[3]: dst.setdefault(k, v)

    def thin_pts(pts, tol):
        """Drops points closer than tol metres to the last kept one; both ends stay"""
        if len(pts) < 3: return pts
        kx, ky = 111320.0 * math.cos(math.radians(pts[0][0])), 110540.0
        out = [pts[0]]
        for p in pts[1:-1]:
            q = out[-1]
            if math.hypot((p[1] - q[1]) * kx, (p[0] - q[0]) * ky) >= tol: out.append(p)

        out.append(pts[-1])
        return out

    def tile_size(z):                                   # degrees: about 2 km at street zoom, doubling for each zoom level out
        return 0.02 * 2 ** max(0, 13 - min(z, 13))

    @app.get('/api/edge_tile')
    def edge_tile():
        """The track overlay in fixed tiles, built once per network and kept compressed"""
        z, i, j = min(int(request.args['z']), 13), int(request.args['i']), int(request.args['j'])      # tiles are the same from zoom 13 on
        er = request.args.get('erased') == '1'
        lod = request.args.get('lod') == '1' and z <= 12                  # zoomed out, nothing to snap to: points under a third of a pixel apart are dropped
        net = P.net(request.args.get('map', 'present'))
        cache = net.__dict__.setdefault('_tiles', collections.OrderedDict())
        key = (er, z, i, j, lod); hit = cache.get(key); body = hit[0] if hit else None
        if body is None:
            sz = tile_size(z)
            items = net.view((i * sz, j * sz, (i + 1) * sz, (j + 1) * sz), limit=20000, include_removed=er)
            tol = 0.33 * 156543.03 * math.cos(math.radians((i + 0.5) * sz)) / 2 ** z if lod else 0.0
            body = gzip.compress(json.dumps([{'id': t['id'], 'k': t['kind'], 'c': t['cls'], 'p': [[round(a, 6), round(b, 6)] for a, b in (thin_pts(t['pts'], tol) if tol else t['pts'])]} for t in items],
                                            separators=(',', ':')).encode(), 3)
            cache[key] = (body, any(t['id'] < 0 for t in items))          # with custom track in it (whose ids change with every rebuild) or not
            while len(cache) > 800: cache.popitem(last=False)

        resp = Response(body, mimetype='application/json'); resp.headers['Content-Encoding'] = 'gzip'
        return resp

    @app.post('/api/legs')
    def legs():
        """Route each [from, to] pair independently (the UI caches legs and asks only for new ones)."""
        j = request.get_json()
        whole = P.net(j.get('map', 'present')); net = whole.for_operator(j.get('operator'))
        clean = P.clean_points(*pat_args(j['on'])) if j.get('on') else set()          # on: the route the legs are for, saved or not
        route_ = pat_args(j['route']) if j.get('route') else None; kept = leg_store.get(route_) if route_ else {}; new = {}          # route: a saved route's own legs, kept on disk
        cache = net.__dict__.setdefault('_legs', collections.OrderedDict())       # per network: an edit makes a new network, so its legs are routed afresh
        out = []
        with nolock:   # read-only: networks are replaced whole when edited, never changed in place
            for a, b in j['pairs']:
                k = (round(a[0], 6), round(a[1], 6), round(b[0], 6), round(b[1], 6), tuple(a[:2]) in clean or tuple(b[:2]) in clean)
                v = cache.get(k) or kept.get(leg_key(a, b))
                if v is None:
                    l = route(net, [tuple(a[:2]), tuple(b[:2])], clean).legs[0]
                    v = {'ok': l.ok, 'error': l.error, 'note': l.note, 'km': round(l.length_m / 1000, 2), 'pts': [[round(x, 6), round(y, 6)] for x, y in l.geom]}
                    if l.ok or 'too long' not in (l.error or ''): cache[k] = v               # a search that ran out of time is tried again next time
                    while len(cache) > 5000: cache.popitem(last=False)

                out.append(v)
                if route_ and v['ok'] and leg_key(a, b) not in kept: new[leg_key(a, b)] = v

        if new: leg_store.add(route_, j.get('map', 'present'), whole, new)
        return jsonify(legs=out)

    @app.post('/api/route')
    def route_preview():
        j = request.get_json()
        wps = [tuple(p[:2]) for p in j['waypoints']]
        if len(wps) < 2: return jsonify(legs=[], length_km=0)
        with nolock:   # read-only: networks are replaced whole when edited, never changed in place
            r = route(P.net(j.get('map', 'present')).for_operator(j.get('operator')), wps)

        return jsonify(length_km=round(r.length_m / 1000, 2), ok=r.ok,
                       legs=[{'ok': l.ok, 'error': l.error, 'note': l.note, 'km': round(l.length_m / 1000, 2),
                              'pts': [[round(a, 6), round(b, 6)] for a, b in l.geom]} for l in r.legs])

    # Traces
    @app.get('/api/trace')
    def get_trace():
        k = pat_args(request.args)
        return jsonify(trace_of(*k, k not in P.waiting))          # its stored path is out of date while it waits to be recompiled: the page routes it itself

    def trace_of(op, line, pat, cat, geometry=False):
        w = _get(P.waypoints_doc(), op, line, pat, cat) or {}
        g = as_polylines(P.path_of(op, line, pat, cat)) if geometry else []
        base = P.effective_wps(op, line, pat, cat, w.get('waypoints'))
        own, ostops, missing = P.resolve_wps(base, future=cat == 'Fantasy')
        return dict(waypoints=own, stops=ostops, missing_stops=missing, geometry=g, alts=P.platform_alts(op, line, pat, cat, w, base, missing))

    @app.put('/api/trace')
    def put_trace():
        j = request.get_json()
        op, line, pat, cat = pat_args(j)
        with first():
            wdoc = P.waypoints_doc()
            entry = _get(wdoc, op, line, pat, cat, create=True)
            if 'waypoints' in j:
                stops = j.get('stops') or []
                pts = [{'stop': stops[i]} if i < len(stops) and stops[i] else [round(p[0], 6), round(p[1], 6)] for i, p in enumerate(j['waypoints'])]
                entry['waypoints'] = compress_wps(pts) if P.stop_keys(op, line, pat, cat) is not None else pts      # the pattern's stops are the route: only the waypoints between them are stored

            for o2, ls in list(wdoc.items()):                                  # drop empty entries
                for l2, ps in list(ls.items()):
                    for p, cats in list(ps.items()):
                        for c, ent in list(cats.items()):
                            if not ent.get('waypoints'): _drop(wdoc, o2, l2, p, c)

            P.save_waypoints_doc(wdoc)
            reports = P.recompile_later([(op, line, pat, cat)]); missing = P.resolve_wps(P.effective_wps(op, line, pat, cat, (_get(wdoc, op, line, pat, cat) or {}).get('waypoints')), future=cat == 'Fantasy')[2]
            for k in missing: reports[0]['warnings'].append(f"stop '{k}' is not a station of the detailed map; skipped")

        return jsonify(reports=reports)

    @app.delete('/api/trace')
    def delete_trace():
        op, line, pat, cat = pat_args(request.args)
        with first():
            wdoc = P.waypoints_doc(); _drop(wdoc, op, line, pat, cat); P.save_waypoints_doc(wdoc)
            g = P.geometry_doc(); _drop(g, op, line, pat, cat); P.save_geometry_doc(g)

        return jsonify(ok=True)

    # Platforms follow their rails
    def follow_platforms(touched, scope=None, recompile=True):
        """Moves platforms left off the rail near touched points back onto it (recompile False: their routes are left to Refresh affected lines, as the touched track is marked changed)"""
        f = map_file()
        if not f or not touched: return []
        cells = {(round(p[0] / 0.003), round(p[1] / 0.003)) for p in touched}
        cells |= {(a + da, b + db) for a, b in list(cells) for da in (-1, 0, 1) for db in (-1, 0, 1)}
        raw = load_namespace(f)['Stations']; use = station_usage(f); moved = []
        for name, d in raw.items():
            items = ([(None, d['Span'])] if d.get('Span') else []) + [(pn, v['Span']) for pn, v in (d.get('Platforms') or {}).items() if isinstance(v, dict) and v.get('Span')]
            for pn, span in items:
                if not any((round(q[0] / 0.003), round(q[1] / 0.003)) in cells for q in span): continue
                key = name if pn is None else f"{name} {{{pn}}}"; u = use.get(key, [])
                which = 'present' if 'Present' in u else 'future' if u else (scope or 'present')
                sp = follow(P.net(which), span)
                if not sp: continue
                try: set_platform(f, name, pn, {'Location': sp['mid'], 'Span': [sp['a'], sp['b']]})
                except ValueError: continue

                moved.append(key)

        for key, ov in AV.platform_versions().items():                       # a Future version lives on the Future map's rails
            span = ov.get('Span')
            if not span or not any((round(q[0] / 0.003), round(q[1] / 0.003)) in cells for q in span): continue
            sp = follow(P.net('future'), span)
            if sp:
                AV.set_platform_version(key, {'Location': sp['mid'], 'Span': [sp['a'], sp['b']]}); moved.append(key)

        if moved and recompile:
            try: P.recompile_stop_users(moved)
            except Exception: pass

        return moved

    # Future-map edits
    @app.get('/api/edits')
    def list_edits():
        # just a count: with thousands of edits a per-edit health check here would be slow (it runs in `update`/`check`)
        return jsonify(count=len(P.future.edits))

    def _clean_edit(j: dict) -> dict:
        """Whitelists and rounds a Future-map edit's fields (ctrl, curve, coords, joins)"""
        out: dict = {}
        if j.get('scope') in ('present', 'future'): out['scope'] = j['scope']
        if j.get('maps') in ('present', 'both', 'future'):               # which maps the track is on; kept as scope 'present' for both, with present_only where it is gone by the Future
            out['scope'] = 'future' if j['maps'] == 'future' else 'present'
            if j['maps'] == 'present': out['present_only'] = True

        if 'name' in j: out['name'] = str(j['name'])[:120]
        for k in ('coords', 'ctrl'):
            if k in j: out[k] = [[round(float(a), 6), round(float(b), 6)] for a, b in j[k]]

        if 'curve' in j: out['curve'] = bool(j['curve'])
        if isinstance(j.get('tan'), dict):
            out['tan'] = {k: [round(float(x), 5) for x in j['tan'][k]] if j['tan'].get(k) else None for k in ('start', 'end')}

        if isinstance(j.get('tans'), list):              # the direction the track leaves each node, fixed when the node was placed
            out['tans'] = [[round(float(t[0]), 5), round(float(t[1]), 5)] if t else None for t in j['tans']]

        for k in ('snap_s', 'snap_e'):
            if k in j and j[k] is not None: out[k] = bool(j[k])         # did the cursor snap onto track at this end

        if isinstance(j.get('edges'), list):               # segment erase: [base edge id, from m, to m]
            out['edges'] = [[int(a), round(float(b), 1), round(float(c), 1)] for a, b, c in j['edges']]

        if isinstance(j.get('pieces'), list): out['pieces'] = [[[round(float(a), 6), round(float(b), 6)] for a, b in pc] for pc in j['pieces']]
        if 'build' in j: out['build'] = str(j['build'])
        if j.get('reshape'): out['reshape'] = True                 # made by Reshape: joins exactly where its erase ends
        if 'segs' in j: out['segs'] = [2 if x == 2 else 1 if x else 0 for x in j['segs']]             # per segment: 0 straight · 1 curved
        if j.get('anchor') in ('left', 'center', 'right'): out['anchor'] = j['anchor']
        if 'tracks' in j: out['tracks'] = max(1, min(MAX_TRACKS, int(j['tracks'])))      # parallel tracks
        if 'lane_offsets' in j:
            lo = j['lane_offsets']
            if lo and isinstance(lo.get('start'), list) and isinstance(lo.get('end'), list):
                out['lane_offsets'] = {k2: [round(max(-400.0, min(400.0, float(x))), 2) for x in lo[k2]][:8] for k2 in ('start', 'end')}
                for k2 in ('start_pts', 'end_pts'):             # exact positions for lane ends that must land on existing track ends
                    if isinstance(lo.get(k2), list):
                        out['lane_offsets'][k2] = [[round(float(p[0]), 6), round(float(p[1]), 6)] if p else None for p in lo[k2]][:8]
            else:
                out['lane_offsets'] = None

        if 'spacing' in j: out['spacing'] = max(2.0, min(60.0, round(float(j['spacing']), 2)))
        for k in ('joins', 'junctions'):
            if k in j: out[k] = sorted({int(i) for i in j[k]})

        return out

    def _change_edit(cur: dict, j: dict) -> None:
        """Puts the fields sent onto an edit; which maps it is on changes only when `maps` is sent"""
        fields = _clean_edit(j)
        if 'coords' in fields and len(fields['coords']) < 2: abort(400)
        if 'maps' in j: cur.pop('present_only', None)
        else: fields.pop('scope', None)
        if 'coords' in fields:                       # a new shape replaces the old shape's metadata too
            for k in ('ctrl', 'curve', 'segs', 'tan', 'tans', 'junctions', 'joins', 'lane_offsets'): cur.pop(k, None)

        cur.update(fields)

    @app.post('/api/edits')
    def add_edit():
        j = request.get_json()
        if j.get('op') not in ('add_track', 'remove_track') or len(j.get('coords') or []) < 2: abort(400)
        op = {'id': 'e' + uuid.uuid4().hex[:8], 'op': j['op'], **_clean_edit({'name': '', **j})}
        with first():
            save_edits(load_edits() + [op])
            reload([tuple(c) for c in op['coords']])
            P.mark_dirty(op['coords'], op.get('scope', 'future'))
            health = [r for r in P.future.report if r.get('id') == op['id']]
            moved = follow_platforms(op['coords'], op.get('scope', 'future'))

        return jsonify(edit=op, health=health, recompiled=0, platforms=moved)

    @app.post('/api/edits/batch')
    def add_edits_batch():
        """Build several blueprints at once: one reload and one recompile instead of one per edit."""
        items = (request.get_json() or {}).get('edits') or []
        ops = []
        for j in items:
            if j.get('op') not in ('add_track', 'remove_track') or len(j.get('coords') or []) < 2: abort(400)
            ops.append({'id': 'e' + uuid.uuid4().hex[:8], 'op': j['op'], **_clean_edit({'name': '', **j})})

        if not ops: return jsonify(edits=[], health=[], recompiled=0)
        with first():
            save_edits(load_edits() + ops)
            reload([tuple(c) for o in ops for c in o['coords']])
            n = 0
            for o in ops: P.mark_dirty(o['coords'], o.get('scope', 'future'))
            ids = {o['id'] for o in ops}
            health = [r for r in P.future.report if r.get('id') in ids]
            moved = follow_platforms([tuple(c) for o in ops for c in o['coords']])

        return jsonify(edits=ops, health=health, recompiled=n, platforms=moved)

    @app.put('/api/edits/<eid>')
    def update_edit(eid):
        j = request.get_json()
        with first():
            edits = load_edits()
            cur = next((e for e in edits if e['id'] == eid), None)
            if cur is None: abort(404)
            old_pts = [tuple(c) for c in cur['coords']]
            _change_edit(cur, j)
            save_edits(edits)
            reload(old_pts + [tuple(c) for c in cur['coords']])
            if not request.args.get('quiet'): P.mark_dirty(old_pts + [tuple(c) for c in cur['coords']], cur.get('scope', 'future'))
            recompiled = []
            health = [r for r in P.future.report if r.get('id') == eid]
            moved = follow_platforms(old_pts + [tuple(c) for c in cur['coords']], cur.get('scope', 'future'))

        return jsonify(edit=cur, health=health, recompiled=len(recompiled), platforms=moved)

    @app.put('/api/edits/batch')
    def update_edits_batch():
        """Changes, adds and deletes several edits at once (a selection moved across tracks): one rebuild for all"""
        j = request.get_json() or {}
        with first():
            edits = load_edits(); byid = {e['id']: e for e in edits}
            touched, dirty, changed = [], [], []
            for u in j.get('update') or []:
                cur = byid.get(u.get('id'))
                if cur is None and u.get('op') in ('add_track', 'remove_track') and len(u.get('coords') or []) >= 2:          # undo of a delete: back under its own id
                    cur = {'id': str(u['id'])[:20], 'op': u['op'], **_clean_edit({'name': '', **u})}; edits.append(cur); byid[cur['id']] = cur
                    changed.append(cur); pts = [tuple(c) for c in cur['coords']]; touched += pts; dirty.append((pts, cur.get('scope', 'future'))); continue

                if cur is None: abort(404)
                old_pts = [tuple(c) for c in cur['coords']]; was = cur.get('scope', 'future')
                _change_edit(cur, u); changed.append(cur)
                pts = old_pts + [tuple(c) for c in cur['coords']]; touched += pts; dirty.append((pts, 'present' if 'present' in (was, cur.get('scope')) else 'future'))          # taken off the Present map: its routes there are affected too

            created = []
            for c in j.get('create') or []:
                if c.get('op') not in ('add_track', 'remove_track') or len(c.get('coords') or []) < 2: abort(400)
                op = {'id': 'e' + uuid.uuid4().hex[:8], 'op': c['op'], **_clean_edit({'name': '', **c})}; created.append(op)
                pts = [tuple(x) for x in op['coords']]; touched += pts; dirty.append((pts, op.get('scope', 'future')))

            gone = set(j.get('delete') or [])
            for e in edits:
                if e['id'] in gone: pts = [tuple(x) for x in e['coords']]; touched += pts; dirty.append((pts, e.get('scope', 'future')))

            save_edits([e for e in edits if e['id'] not in gone] + created)
            reload(touched)
            for pts, scope in dirty: P.mark_dirty(pts, scope)
            ids = {e['id'] for e in changed + created}
            health = [r for r in P.future.report if r.get('id') in ids]
            moved = follow_platforms(touched)

        return jsonify(edits=changed, created=created, health=health, platforms=moved)

    @app.post('/api/edits/adopt')
    def adopt_track():
        """Makes OSM track editable (`runs`: paths along the rail, or two clicked points a, b): it is erased and each stretch redrawn as a custom track with the same shape"""
        from core.geo import simplify
        j = request.get_json() or {}
        scope = 'present' if j.get('scope') == 'present' else 'future'
        rad = float(j.get('radius_m') or 15)
        with first():
            runs, spans, err = picked(j, rad)
            if err: return jsonify(error=err, created=[])
            sel = sel_of(spans)
            if not sel: return jsonify(error='No track between those points.', created=[])
            erase = {'id': 'e' + uuid.uuid4().hex[:8], 'op': 'remove_track', **_clean_edit(_erase_body(scope, sel))}
            adds = []
            for pts in runs:
                ctrl = [list(p) for p in simplify(list(pts), 1.0)]
                if len(ctrl) < 2: continue
                adds.append({'id': 'e' + uuid.uuid4().hex[:8], 'op': 'add_track', **_clean_edit({'scope': scope, 'name': str(j.get('name') or ''), 'coords': ctrl, 'ctrl': ctrl,
                             'segs': [0] * (len(ctrl) - 1), 'curve': False, 'snap_s': True, 'snap_e': True, 'tracks': 1, 'spacing': 4.5, 'anchor': 'center', 'reshape': True})})

            save_edits(load_edits() + [erase, *adds])
            touched = [tuple(p) for pts in runs for p in pts]
            reload(touched); P.mark_dirty(touched, scope)
            ids = {a['id'] for a in adds}; health = [r for r in P.future.report if r.get('id') in ids]
            moved = follow_platforms(touched, scope, recompile=False)          # routing round erased track can take minutes: Refresh affected lines does it

        return jsonify(created=[erase, *adds], edit=adds[0] if adds else None, edits=adds, health=health, platforms=moved)

    def _thin(g, step=30.0):
        """Keep a point about every `step` metres (and both ends): enough to find the same track again, small enough to keep in git."""
        from core.geo import haversine
        out, acc = [g[0]], 0.0
        for a, b in zip(g, g[1:]):
            acc += haversine(a, b)
            if acc >= step: out.append(b); acc = 0.0

        if out[-1] != g[-1]: out.append(g[-1])
        return out if len(out) > 1 else [g[0], g[-1]]

    def _erase_body(scope, sel):
        pieces = [_thin(list(g)) for _, _, _, g in sel]
        main = max(pieces, key=len)
        return {'op': 'remove_track', 'scope': scope, 'name': '', 'coords': [list(p) for p in main],
                'pieces': [[list(p) for p in pc] for pc in pieces],
                'edges': [[eid, a, b] for eid, a, b, _ in sel], 'build': P.store.build_id}

    # Erase / Restore by two clicked points: the track between them along the rail
    _base = {}

    def base_net():
        if 'n' not in _base:
            _base['n'] = P._Network(P.store, [], 'present')              # the untouched rail graph: erased track is still there to walk along

        return _base['n']

    def _spans_along(B, pts):
        out, prev = {}, None
        for p in pts:
            cs = PL._cands(B, p, 3.0, 4)
            if not cs: continue
            c = next((c for c in cs if prev is not None and c[1].id == prev), cs[0]); e = c[1]; prev = e.id
            s = _s_of(e.geom, _cum(e.geom), c[2], c[3])
            r = out.setdefault(e.id, [s, s]); r[0] = min(r[0], s); r[1] = max(r[1], s)

        return {eid: (lo, hi) for eid, (lo, hi) in out.items() if hi - lo > 0.3}

    def _path_spans(B, pts):
        """A path drawn along the rail -> {base edge id: [[from m, to m], ...]}: it keeps to the rail it is on and, at a switch, takes the one running its way"""
        from core.geo import densify
        dense = densify([tuple(p) for p in pts], 1.5)
        out, prev, last = {}, None, None
        def add(c):
            e = c[1]; s = _s_of(e.geom, _cum(e.geom), c[2], c[3]); r = out.setdefault(e.id, [s, s]); r[0] = min(r[0], s); r[1] = max(r[1], s)

        for k, p in enumerate(dense):
            cs = PL._cands(B, p, 3.0, 6)
            if not cs: continue
            q = dense[k + 1] if k + 1 < len(dense) else dense[k - 1] if k else p
            d = (q[0] - p[0], (q[1] - p[1]) * math.cos(math.radians(p[0])))
            near = [c for c in cs if c[0] <= cs[0][0] + 0.15]
            c = next((c for c in near if c[1].id == prev), None) or max(near, key=lambda c: abs(sum(a * b for a, b in zip(PL._tangent(c, d), d))) / (math.hypot(*d) or 1))
            if prev is not None and c[1].id != prev and last is not None:          # onto the next piece of rail: it starts where the last one ended
                back = next((x for x in PL._cands(B, last, 0.6, 6) if x[1].id == c[1].id), None)
                if back: add(back)

            add(c); prev, last = c[1].id, p

        return {eid: [(lo, hi)] for eid, (lo, hi) in out.items() if hi - lo > 0.3}

    def runs_spans(runs):
        """Several paths -> ({base edge id: [(from m, to m), ...] merged}, the walked points of each)"""
        B = base_net(); out = {}
        for pts in runs:
            for eid, sp in _path_spans(B, pts).items(): out.setdefault(eid, []).extend(sp)

        for eid, sp in out.items():
            sp.sort(); m = [list(sp[0])]
            for a, b in sp[1:]:
                if a <= m[-1][1] + 0.3: m[-1][1] = max(m[-1][1], b)
                else: m.append([a, b])

            out[eid] = [tuple(x) for x in m]

        return out

    def picked(j, rad):
        """The track an erase / reshape / restore acts on: `runs` (paths along the rail) or two points a, b -> (paths, {edge: [spans]}, error)"""
        if j.get('runs'):
            runs = [[(float(p[0]), float(p[1])) for p in r] for r in j['runs'] if len(r) > 1]
            sp = runs_spans(runs)
            return runs, sp, None if sp else 'No track there.'

        pts, sp, err = two_points(j['a'], j['b'], rad)
        return ([pts] if pts else []), ({k: [v] for k, v in sp.items()} if sp else sp), err

    def sel_of(spans):
        out = []
        for eid, sp in spans.items():
            e = P.store.edge(eid); cum = _cum(e.geom)
            out += [(eid, lo, hi, _sub(e.geom, cum, lo, hi)) for lo, hi in sp if hi - lo >= 0.3]

        return out

    @app.get('/api/edits/stretch')
    def stretch_at():
        """The track under a point, junction to junction (on the untouched rail graph, so erased track can be picked too): {pts} or {pts: null}"""
        rad = max(float(request.args.get('radius_m', 15)), 6.0)
        with nolock:
            B = base_net(); cs = PL._cands(B, (float(request.args['lat']), float(request.args['lng'])), rad, 1)
            if not cs: return jsonify(pts=None)
            pts, _ids = D.stretch(B, cs[0][1].id)

        return jsonify(pts=pts)

    def two_points(a, b, rad):
        """-> (walked points, {base edge id: (from m, to m)}, error text)"""
        B = base_net(); rad = max(rad, 10.0)
        sa, sb = PL.snap_point(B, (float(a[0]), float(a[1])), rad), PL.snap_point(B, (float(b[0]), float(b[1])), rad)
        if not sa or not sb: return None, None, 'Click on track.'
        pts = PL.walk(B, tuple(sa['point']), tuple(sb['point']), 6000.0)
        if not pts: return None, None, 'Those two points are not on one continuous track (or are over 6 km apart): pick them closer, on the same track.'
        sp = _spans_along(B, pts)
        return pts, sp, None if sp else 'No track between those points.'

    @app.get('/api/edits/pick_path')
    def pick_path():
        """Preview: the point a click would snap to (lat, lng) and, with a start (alat, alng), the track between the two."""
        rad = float(request.args.get('radius_m', 15))
        with nolock:
            B = base_net(); here = (float(request.args['lat']), float(request.args['lng']))
            sn = PL.snap_point(B, here, max(rad, 10.0))
            pts = None
            if request.args.get('alat') and sn: pts, _sp, _err = two_points((float(request.args['alat']), float(request.args['alng'])), here, rad)

        return jsonify(snap=sn['point'] if sn else None, pts=[[round(p[0], 6), round(p[1], 6)] for p in pts] if pts else None)

    @app.get('/api/edits/pick')
    def pick_segment():
        """The little segment under the cursor (to highlight before a click): kind = erase | restore."""
        scope = 'present' if request.args.get('scope') == 'present' else 'future'
        at = (float(request.args['lat']), float(request.args['lng'])); rad = float(request.args.get('radius_m', 15))
        with nolock:   # read-only: networks are replaced whole when edited, never changed in place
            net = P.present if scope == 'present' else P.future
            if request.args.get('kind') == 'restore':
                p = net.erased_little(at, rad); g = p[4] if p else None
            else:
                p = net.little(at, rad); g = p[3] if p else None

        return jsonify(pts=[[round(a, 6), round(b, 6)] for a, b in g] if g else None)

    @app.post('/api/edits/erase')
    def erase_segments():
        """Erase track by segment: everything inside a drag box (`box` = south,west,north,east), or the one track under `at` (+ radius_m)."""
        j = request.get_json() or {}
        scope = 'present' if j.get('scope') == 'present' else 'future'
        with first():
            net = P.present if scope == 'present' else P.future
            rad = float(j.get('radius_m') or 15)
            if j.get('runs') or (j.get('a') and j.get('b')):            # paths along the rail, or two points: the track between them
                _runs, spans, err = picked(j, rad)
                if err: return jsonify(edit=None, removed_m=0, error=err)
                sel = sel_of(spans)
            elif j.get('path'):                                            # a sweep: every little segment the dragged line passes over
                sel, got = [], []
                for pt in j['path']:
                    p = net.little((float(pt[0]), float(pt[1])), rad)
                    if p and not any(p[0] == g[0] and abs(p[1] - g[1]) < 1 and abs(p[2] - g[2]) < 1 for g in got):
                        got.append(p); sel.append(p)
            else:
                sel = net.select(box=tuple(map(float, j['box'])) if j.get('box') else None,
                                 at=tuple(map(float, j['at'])) if j.get('at') else None, radius_m=rad)

            if not sel: return jsonify(edit=None, removed_m=0)
            op = {'id': 'e' + uuid.uuid4().hex[:8], 'op': 'remove_track', **_clean_edit(_erase_body(scope, sel))}
            save_edits(load_edits() + [op])
            reload([tuple(p) for pc in op['pieces'] for p in pc])
            P.mark_dirty([tuple(p) for pc in op['pieces'] for p in pc], scope)
            moved = follow_platforms([tuple(p) for pc in op['pieces'] for p in pc], scope, recompile=False)

        return jsonify(edit=op, removed_m=round(sum(b - a for _, a, b, _ in sel)), platforms=moved)

    @app.post('/api/edits/restore')
    def restore_segments():
        """Bring erased track back: whatever erased track lies inside the drag box (`box`) returns, on the given map's own erases."""
        j = request.get_json() or {}
        scope = 'present' if j.get('scope') == 'present' else 'future'
        box = tuple(map(float, j['box'])) if j.get('box') else None
        undo, restored = [], 0.0
        with first():
            net = P.present if scope == 'present' else P.future
            picks: dict[tuple, list] = {}                                  # (erase id, base edge) -> little segments to bring back
            along = None
            if j.get('runs') or (j.get('a') and j.get('b')):
                _runs, along, err = picked(j, float(j.get('radius_m') or 15))
                if err: return jsonify(restored_m=0, undo=[], error=err)

            for pt in ([j['at']] if j.get('at') else j.get('path') or []):
                p = net.erased_little((float(pt[0]), float(pt[1])), float(j.get('radius_m') or 15))
                if p: picks.setdefault((p[0], p[1]), []).append((p[2], p[3]))

            edits = load_edits(); out = []; touched = []
            for op in edits:
                if op.get('op') != 'remove_track' or op.get('scope', 'future') != scope:
                    out.append(op); continue

                spans = net.op_spans.get(op['id']) or {}
                new, hit = [], False
                for eid, sp in spans.items():
                    e = P.store.edge(eid); cum = _cum(e.geom)
                    cuts = list(along.get(eid, [])) if along is not None else clip_path_box(e.geom, cum, box) if box else picks.get((op['id'], eid), [])
                    left = subtract_spans(sp, cuts) if cuts else list(sp)
                    if cuts and sum(b - a for a, b in left) < sum(b - a for a, b in sp) - 0.5:
                        hit = True; restored += sum(b - a for a, b in sp) - sum(b - a for a, b in left)

                    new += [(eid, a, b, _sub(e.geom, cum, a, b)) for a, b in left]

                if not hit:
                    out.append(op); continue

                undo.append({'id': op['id'], 'body': {k: v for k, v in op.items() if k != 'id'}})
                touched += [tuple(p) for pc in (op.get('pieces') or [op['coords']]) for p in pc]
                if new: out.append({'id': op['id'], 'op': 'remove_track', **_clean_edit(_erase_body(scope, new))})

            if undo:
                save_edits(out); reload(touched); P.mark_dirty(touched, scope)

            moved = follow_platforms(touched, scope) if undo else []

        return jsonify(restored_m=round(restored), undo=undo, platforms=moved)

    @app.get('/api/edits/view')
    def edits_in_view():
        """Edits (with their control points) that touch the viewport: for selecting and editing them on the map."""
        s_, w_, n_, e_ = map(float, request.args['bbox'].split(','))
        out = []
        with nolock:   # read-only: networks are replaced whole when edited, never changed in place
            for e in (P.present.edits if request.args.get('map') == 'present' else P.future.edits):
                cs = e['coords']
                la = [c[0] for c in cs]; lo = [c[1] for c in cs]
                if max(la) < s_ or min(la) > n_ or max(lo) < w_ or min(lo) > e_: continue
                if e.get('op') == 'remove_track':
                    continue                                 # erased segments are managed with Erase / Restore, never edited as lines

                out.append({k: v for k, v in e.items() if k != 'pieces'})
                if len(out) >= int(request.args.get('limit', 3000)): break

        return jsonify(out)

    @app.delete('/api/edits/<eid>')
    def del_edit(eid):
        with first():
            edits = load_edits()
            if eid == 'last' and edits: eid = edits[-1]['id']
            gone = [e for e in edits if e['id'] == eid]
            save_edits([e for e in edits if e['id'] != eid])
            reload([tuple(c) for g in gone for c in g['coords']])
            n = 0
            if gone:
                P.mark_dirty([tuple(c) for c in gone[0]['coords']], gone[0].get('scope', 'future'))
                moved = follow_platforms([tuple(c) for c in gone[0]['coords']], gone[0].get('scope', 'future'))
            else: moved = []

        return jsonify(ok=True, recompiled=n, platforms=moved)

    @app.get('/api/dirty')
    def dirty_status():
        """How many lines the track and platform groups changed since the last refresh may have affected; answers at once, also while lines are still being recompiled"""
        d = {k: v.copy() for k, v in P.dirty_cells().items()}          # a snapshot, taken without the lock (copying a set is one step), so neither edits nor recompiling hold it up
        own = P.dirty_routes().copy(); lines = P.affected_routes(d, own) if d['present'] or d['future'] or own else []

        return jsonify(changed=len(d['present']) + len(d['future']) + sum(1 for r in lines if r in own), lines=len(lines),
                       names=[f'{o} — {l} — {p}' + (' [Future]' if c == 'Fantasy' else '') for o, l, p, c in lines[:60]])

    def refresh_summary(reports) -> dict:
        return dict(count=len(reports), changed=sum(1 for r in reports if r.get('changed')),
                    changed_lines=[{k: r.get(k) for k in ('operator', 'line', 'pattern', 'category')} for r in reports if r.get('changed')],
                    bad=[{'pattern': r.get('pattern'), 'category': r.get('category'), 'warnings': r['warnings']} for r in reports if not r['ok']],
                    notes=[{'pattern': r.get('pattern'), 'category': r.get('category'), 'warnings': r['warnings']} for r in reports if r['ok'] and r['warnings']])

    @app.post('/api/refresh_affected')
    def refresh_affected():
        op = request.headers.get('X-Op')
        def step(done, total, name):
            if done < total: check(op)          # (done: all saved)

        with held(op):
            hit = P._affected_fn(); fit_all({r[:4] for r in P.routes_all() if hit(*r[:4])}); reports = P.refresh_affected(progress=step)

        return jsonify(reports=reports, **refresh_summary(reports))

    @app.post('/api/refresh_route')
    def refresh_route():
        """{operator, line, pattern, category}: re-route one route from its stops / waypoints and save + compile it. A route that cannot be traced keeps its stored path."""
        op, line, pat, cat = pat_args(request.get_json())
        with first():
            fit_all({(op, line, pat, cat)}); rep = P.compile_one(op, line, pat, cat, keep=True)
            if rep['ok']: P.unmark_route((op, line, pat, cat))

        return jsonify(report=rep)

    job = {'running': False, 'done': 0, 'total': 0, 'name': '', 'started': 0.0, 'took': 0.0, 'result': None, 'error': None, 'stopped': False, 'op': ''}          # the refresh of every line, run in the background so the page can show how far it has got; op: its name for /api/stop

    def refresh_all_run():
        op = job['op']
        def step(done, total, name):
            if done < total: check(op)
            job.update(done=done, total=total, name=name)

        try:
            with held(op):
                fit_all(); reports = P.compile_all(log=lambda *_: None, progress=step, keep=True)          # a line that cannot be traced keeps its stored path
                P.clear_dirty()

            job['result'] = refresh_summary(reports)
        except Stopped: job['stopped'] = True          # nothing is saved before the last line is done: all as it was
        except Exception as e:
            app.logger.exception('refresh every line'); job['error'] = str(e)
        finally:
            job.update(running=False, took=time.time() - job['started'])

    @app.post('/api/compile')
    def compile_all():
        """Starts re-routing every line on both maps (one run at a time); GET /api/compile shows how far it has got"""
        if job['running']: return jsonify({**job, 'ok': False, 'busy': True}), 409
        job.update(running=True, done=0, total=0, name='', started=time.time(), took=0.0, result=None, error=None, stopped=False, op=uuid.uuid4().hex)
        threading.Thread(target=refresh_all_run, daemon=True).start()
        return jsonify({**job, 'ok': True})

    @app.get('/api/compile')
    def compile_progress():
        return jsonify({**job, 'elapsed': time.time() - job['started'] if job['running'] else job['took']})

    def migrate_erases():
        """Erase lines drawn with the old tool become plain erased segments: the line itself is forgotten, only the track it hid is kept."""
        with first():
            edits = load_edits()
            old = [e for e in edits if e.get('op') == 'remove_track' and not e.get('edges')]
            if not old: return 0
            net = P.future
            out = []
            for e in edits:
                if e not in old:
                    out.append(e); continue

                sel = []
                for eid, sp in (net.op_spans.get(e['id']) or {}).items():
                    ed = P.store.edge(eid); cum = _cum(ed.geom)
                    sel += [(eid, a, b, _sub(ed.geom, cum, a, b)) for a, b in sp]

                if sel: out.append({'id': e['id'], 'op': 'remove_track', **_clean_edit(_erase_body(e.get('scope', 'future'), sel))})

            save_edits(out); reload(None)
            return len(old)

    migrate_erases()

    def retag_stations():
        """Every station's key carries a hidden random ID ('Name [k7q2xm]'): stations without one (older ones, ones typed into the file) get one; nothing shown changes"""
        f = map_file()
        if not f or all(M.tag_of(k) for k in M.load_namespace(f)['Stations']): return          # the usual case: nothing to do
        try:
            with first():
                sigs = read_json(P.SIG_FILE, {}).get('sigs', {})
                fresh = [(o, l, p, c) for o, l, p, c, e in P.routes_all(P.waypoints_doc()) if P.route_sig(o, l, p, c, e) == sigs.get('|'.join((o, l, p, c)))]
                mapping = M.tag_all(f)
                if not mapping: return
                P.rename_stops(mapping); AV.rename(mapping)
                ent = {(o, l, p, c): e for o, l, p, c, e in P.routes_all(P.waypoints_doc())}
                P._record_sigs({k: P.route_sig(*k, ent[k]) for k in fresh if k in ent})          # only names changed: the paths stay up to date
        except Exception: pass          # tried again at the next start

    threading.Thread(target=retag_stations, daemon=True).start()          # at every start: a station added by hand gets its ID too

    def warm():
        """Reads and works out what the first edit and the first refresh would otherwise wait for, once the page has had time to open"""
        time.sleep(4)
        try:
            ready_texts()
            TW.place(0, 0)          # reads every country's outline, for the first new station
            for cat in ('Present', 'Fantasy'): P._net_sig(cat)
            g = P.geometry_doc(True)
            for op, line, pat, cat, _ in list(P.routes_all()):
                path = _get(g, op, line, pat, cat)
                if path: P._cells_of(path); time.sleep(0.004)          # a request in between goes first

            fit_once()
        except Exception: pass          # worked out when it is needed

        gc.freeze()

    gc.freeze(); gc.set_threshold(20_000, 20, 20)          # the rail graph and the edits stay for good: the garbage collector need not look through them again and again
    if project is None: threading.Thread(target=warm, daemon=True).start()
    return app