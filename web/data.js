// Reading the map's data, hovering over lines, and starting the page

function EnsureRegistryLayersCreated(registryArray) {
    registryArray.forEach(function(entry) {
        if (LineLayers[entry.Id]) return;
        var layer = CreateLeafletLayer(entry);
        if (!layer) return;
        LineLayers[entry.Id] = layer;
    });
}

// The maps (simplified, detailed) share no data: each comes whole in its own dataset, and the switch swaps one for the other; the page opens with the first sent, and the choice is deliberately not remembered between visits
var LineDetail = 'simple';
var DataSets = {};
var LaterMaps = {};          // map -> the file it comes in, fetched the first time it is asked for

// The stations as the build packed them (builder/js_bridge.py _pack_station), and the lines' lists of them by number, put back
function UnpackStations(D) {
    if (!D.Regions) return;
    Object.keys(D.Stations).forEach(function(k) {
        var s = D.Stations[k], at = s.Location, sp = s.Span;
        if (typeof s.Region === 'number') s.Region = D.Regions[s.Region];
        if (s.Label === undefined) s.Label = k.split(' [')[0];
        if (sp && typeof sp[0] === 'number') {
            var a = Math.round(at[0] * 1e5), b = Math.round(at[1] * 1e5), out = [];
            for (var i = 0; i < sp.length; i += 2) out.push([(a + sp[i]) / 1e5, (b + sp[i + 1]) / 1e5]);
            s.Span = out;
        }
    });

    var keys = Object.keys(D.Stations); Object.keys(D.Nodes).forEach(function(k) { if (!(k in D.Stations)) keys.push(k); });
    var named = function(list) { return list.map(function(v) { return typeof v === 'number' ? keys[v] : v; }); };
    [D.Fantasy, D.Present].forEach(function(R) { (R || []).forEach(function(e) {
        e.AllLineStations = named(e.AllLineStations);
        e.Patterns.forEach(function(p) { p.Stations = named(p.Stations); if (p.Alt) p.Alt = p.Alt.map(named); });
    }); });
    delete D.Regions;
}

function AddDataSet(name, D) {
    UnpackStations(D);
    D.Nodes = Object.assign({}, D.Stations, D.Nodes);          // the stations are sent once: the other nodes are added to them here
    DataSets[name] = D; delete LaterMaps[name];
}

// Lines sharing track share its points: a map's stretches of track come once, as text, and each line lists the ones it runs over (builder/js_bridge.py pack_lines)
var LINE_DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_', _lineDigit = null;
function LineNumbers(s) {          // whole numbers, 5 bits a character
    if (!_lineDigit) { _lineDigit = new Uint8Array(128); for (var d = 0; d < 64; d++) _lineDigit[LINE_DIGITS.charCodeAt(d)] = d; }
    var i = 0;
    return function() {
        if (i >= s.length) return null;
        var v = 0, shift = 0, c;
        do { c = _lineDigit[s.charCodeAt(i++)]; v |= (c & 31) << shift; shift += 5; } while (c & 32);
        return v & 1 ? -((v + 1) >>> 1) : v >>> 1;
    };
}

function DecodeLines(D) {
    var lat = 0, lng = 0, unit = 1e6 / (D.Step || 1);
    var stretches = D.Stretches.split(' ').map(function(s) {
        var next = LineNumbers(s), out = [], a, b, pa = 0, pb = 0;
        while ((a = next()) !== null) {
            b = next();
            if (out.length > 1 && (pa || pb)) { if (Math.abs(pa) >= Math.abs(pb)) b += Math.floor(a * pb / pa + 0.5); else a += Math.floor(b * pa / pb + 0.5); }          // sent as how far it strays from straight on
            lat += pa = a; lng += pb = b; out.push([lat / unit, lng / unit]);
        }

        return out;
    });
    var path = function(s) {
        if (typeof s !== 'string') return s;
        var next = LineNumbers(s), out = [], n = 0, step;
        while ((step = next()) !== null) {
            n += step;
            var run = stretches[n < 0 ? -1 - n : n], len = run.length;
            for (var k = out.length ? 1 : 0; k < len; k++) out.push(run[n < 0 ? len - 1 - k : k]);          // a stretch starts on the point the last one ended on
            n++;
        }

        return out;
    };
    [D.Fantasy, D.Present].forEach(function(R) { (R || []).forEach(function(e) { if (e.Geometry) e.Geometry.Coords = e.Geometry.Coords.map(path); }); });
    delete D.Stretches;
    return path;
}

// A line's routes from end to end, as its trains run them, unpacked the first time they are asked for: what is drawn (Coords) goes along each track only once (builder/line_paths.py)
function LineRuns(Ln) {
    var g = Ln.Geometry; if (!g) return [];
    if (g.Runs && !g.unpacked) { g.unpacked = true; g.Runs = g.Runs.map(DataSets[LineDetail].unpack); DataSets[LineDetail].toEnds(Ln, g.Runs); }
    return g.Runs || g.Coords;
}

function LoadDataSet(mode) {          // the globals the page reads, pointed at one map's data
    var D = DataSets[mode];
    LineDetail = mode; document.body.classList.toggle('simple-plan', mode === 'simple');          // no trips, exploring or interlining on the simplified plan
    RegistryFantasy = D.Fantasy; RegistryPresent = D.Present;
    NamedStations = D.Stations; AllNodes = D.Nodes; Stations = AllNodes;
    Modes = D.Modes; ModesOrder = Modes; StationSearchIndex = D.Search || (D.Search = BuildSearchIndex(D.Stations, [D.Fantasy, D.Present]));          // each map's search is built when it is first shown
    Destinations = D.Destinations || {};
    if (!D.toPlatformEnds) { D.toPlatformEnds = true; D.unpack = DecodeLines(D); D.toEnds = PlatformEnds(D.Nodes); [D.Fantasy, D.Present].forEach(function(R) { (R || []).forEach(function(Ln) { if (Ln.Geometry) D.toEnds(Ln, Ln.Geometry.Coords, Ln.Geometry.Cut); }); }); }
}

// Each line that ends partway along a platform drawn on to the platform's far end -> what does so for a line's paths; cut: which of their ends (1 the start, 2 the end) are only where a stretch was cut off
function PlatformEnds(nodes) {
    var grid = {}, cell = function(p) { return Math.floor(p[0] * 100) + '|' + Math.floor(p[1] * 100); };
    Object.keys(nodes || {}).forEach(function(k) { var sp = nodes[k].Span; if (sp && sp.length === 2 && sp[0] && sp[1]) (grid[cell(sp[0])] = grid[cell(sp[0])] || []).push([sp, k]); });
    var own = null, reach = function(e, n) {
        var c = Math.cos(e[0] * Math.PI / 180), m = 111320, ux = (e[1] - n[1]) * c, uy = e[0] - n[0], l = Math.hypot(ux, uy), best = 0, w = null, side = Infinity; if (!l) return null;
        for (var i = -1; i <= 1; i++) for (var j = -1; j <= 1; j++) (grid[(Math.floor(e[0] * 100) + i) + '|' + (Math.floor(e[1] * 100) + j)] || []).forEach(function(at) {
            var sp = at[0], ax = (sp[1][1] - sp[0][1]) * c, ay = sp[1][0] - sp[0][0], al = Math.hypot(ax, ay); if (!al || Math.abs((ax * ux + ay * uy) / al / l) < 0.9) return;          // a platform along the line's last stretch
            var px = (e[1] - sp[0][1]) * c, py = e[0] - sp[0][0], along = (px * ax + py * ay) / al, off = Math.abs(px * ay - py * ax) / al;
            if (off * m > (own.has(at[1]) ? 20 : 3) || off * m > side + 1 || along * m < -20 || (along - al) * m > 20) return;          // the line ending on it
            var s = ax * ux + ay * uy > 0 ? 1 / al : -1 / al, wx = ax * s, wy = ay * s, far = Math.max((sp[0][1] - e[1]) * c * wx + (sp[0][0] - e[0]) * wy, (sp[1][1] - e[1]) * c * wx + (sp[1][0] - e[0]) * wy);
            if (off * m < side - 1) { best = 0; w = null; }          // the platform the track is on, not one beside it
            side = Math.min(side, off * m); if (far > best) { best = far; w = [wx, wy]; }
        });
        return best * m > 2 ? [e[0] + w[1] * best, e[1] + w[0] * best / c] : null;          // on along the platform itself, not the way the line's last step slants (a crossover onto it)
    };
    return function(Ln, paths, cut) { own = new Set(Ln.AllLineStations); paths.forEach(function(pl, i) {
        if (pl.length < 2) return;
        for (var k = pl.length - 2; k > 0; k--) {          // a turn-round on a platform (a line traced out and back through its terminus) goes to the platform's far end too
            if ((pl[k][1] - pl[k - 1][1]) * (pl[k + 1][1] - pl[k][1]) >= 0 && (pl[k][0] - pl[k - 1][0]) * (pl[k + 1][0] - pl[k][0]) >= 0) continue;          // carrying on
            var c = Math.cos(pl[k][0] * Math.PI / 180), ux = (pl[k][1] - pl[k - 1][1]) * c, uy = pl[k][0] - pl[k - 1][0], vx = (pl[k + 1][1] - pl[k][1]) * c, vy = pl[k + 1][0] - pl[k][0], d = Math.hypot(ux, uy) * Math.hypot(vx, vy), t = d && (ux * vx + uy * vy) / d < -0.5 && reach(pl[k], pl[k - 1]);
            if (t) pl[k] = t;
        }

        var c = cut ? cut[i] : 0, a = !(c & 1) && reach(pl[0], pl[1]), b = !(c & 2) && reach(pl[pl.length - 1], pl[pl.length - 2]);
        if (a) pl.unshift(a);
        if (b) pl.push(b);
    }); };
}

function SetLineDetail(mode) {
    if (mode === LineDetail || !DataSets[mode]) return;
    var map = LMap;
    if (mode === 'simple') { if (Roam) StopRoam(); if (RoamPicking) StopRoamPick(); if (Trip.ride) StopTripRide(); if (IsModalOpen('Trip')) CloseTripModal(); }
    Reset();
    if (CurrentStationPopup) CloseStationPopup();
    [RegistryFantasy, RegistryPresent].forEach(function(R) {
        (R || []).forEach(function(entry) {
            var layer = LineLayers[entry.Id];
            if (layer) { map.removeLayer(layer); delete LineLayers[entry.Id]; }
        });
    });

    Object.keys(StationMarkers).forEach(function(K) { map.removeLayer(StationMarkers[K]); delete StationMarkers[K]; });
    if (CurrentStationPopup === '__destination__') CloseDestinationPopup();
    LoadDataSet(mode); ColorDataSet(mode);
    DisabledModes = new Set(); DisabledOperators = new Set();
    _StationGroupIndex = null; _linesByStationCache = null; OmniIndex = null; _altGroups = null;
    RenderDestinationMarkers();          // the venues are the same places; each map has its own stations serving them (and its own Present / Future)

    UpdateLineDetailButtons();
    ApplySwitchedRegistry();
    if (mode === 'simple') SetLineStyle('plain'); else InitLineStyle();
    ApplyViewLabels();
    BuildByMode();
    RefreshStationDots();
    RefreshStationListings();      // the sidebar's station list and count belong to this map too, not the one just left
}

function ToggleLineDetail() {
    var to = LineDetail === 'simple' ? 'detailed' : 'simple', btn = document.getElementById('LineDetailToggle');
    if (DataSets[to]) { SetLineDetail(to); return; }
    if (!LaterMaps[to] || btn.disabled) return;
    btn.disabled = true; btn.classList.add('loading');
    var s = document.createElement('script');
    s.src = LaterMaps[to];
    s.onload = function() { btn.disabled = false; btn.classList.remove('loading'); SetLineDetail(to); };
    s.onerror = function() { s.remove(); btn.disabled = false; btn.classList.remove('loading'); Toast('The simplified plan could not be loaded. Try again.'); };
    document.head.appendChild(s);
}

function UpdateLineDetailButtons() {
    var btn = document.getElementById('LineDetailToggle');
    if (!btn) return;
    var simple = LineDetail === 'simple';
    btn.style.display = Object.keys(DataSets).concat(Object.keys(LaterMaps)).length > 1 ? '' : 'none';
    btn.textContent = simple ? 'Show Detailed Map' : 'Show Simplified Plan';
    btn.title = simple ? 'Back to the routes traced along the real track (only routes traced so far)' : 'Station-to-station lines, every route';
    RenderSplitModes();
}

var LINE_SIMPLIFY_PX = 0.3;          // Leaflet drops only points this close to straight: the glow shape is already a point every pixel and a half, and more would cut real curves into chords
function CreateLeafletLayer(entry) {
    if (!entry.Geometry || entry.Geometry.Type !== 'polyline') return null;
    var s = Infinity, w = Infinity, n = -Infinity, e = -Infinity;
    entry.Geometry.Coords.forEach(function(pl) { for (var i = 0; i < pl.length; i++) { var a = pl[i][0], b = pl[i][1]; if (a < s) s = a; if (a > n) n = a; if (b < w) w = b; if (b > e) e = b; } });
    var layer = L.polyline([], {color: entry.Color, weight: entry.Weight, opacity: 1.0, lineJoin: 'round', lineCap: 'round', smoothFactor: LINE_SIMPLIFY_PX, interactive: false});
    layer._bounds = s <= n ? L.latLngBounds([s, w], [n, e]) : L.latLngBounds([]); layer._coords = entry.Geometry.Coords; layer._project = PlainProject;
    layer.addTo(LMap);
    if (layer.setZIndex) layer.setZIndex(entry.ZIndex);
    return layer;
}

// A line as its bare path, shown until its lanes are known. On opening the page the splash covers the map meanwhile, so nothing is drawn: its points as Leaflet wants them are made only once they are
function PlainProject() {
    if (!MapLoadingState.lanesLaid) { this._rings = []; return; }
    if (this._coords) { this._latlngs = this._coords.map(function(pl) { return pl.map(function(p) { return L.latLng(p[0], p[1]); }); }); this._coords = null; }
    L.Polyline.prototype._project.call(this);
}

// Line hover: the line under the cursor is picked by screen distance, weighed by how much its mode matters at this zoom
var HOVER_GRID_PX = 48, HOVER_PAD_PX = 4, HOVER_MIN_PX = 6, HOVER_SETTLE_ZOOMS = 3, HOVER_NEW_MODE_PX = 3, HOVER_STICKY_PX = 6, HOVER_LEAVE_MS = 140, HOVER_LANES_PX = 40;          // HOVER_LANES_PX: how far from its track a line may be drawn, in a lane of its own beside others
var _hoverSegs = null, _hoverSegsRegistry = null, _hoverGrid = null, HoverLine = null, _hoverLayer = null, _hoverTip = null, _hoverRaf = null, _hoverEvent = null, _hoverAsked = null;

// The points of the current view's lines in zoom-0 Web Mercator pixels, built once per registry: line k runs on from point k to the next, on line[k] (-1 where a path ends there)
function HoverSegments() {
    if (_hoverSegsRegistry === Registry && _hoverSegs) return _hoverSegs;
    var n = 0;
    Registry.forEach(function(Ln) { (Ln.Geometry ? Ln.Geometry.Coords : []).forEach(function(pl) { n += pl.length; }); });
    var xy = new Float64Array(n * 2), line = new Int32Array(n), k = 0, runs = [], c = Math.PI / 360;          // runs: [first point, last, its box], a stretch of points at a time, so those nowhere near the view are passed over at once
    Registry.forEach(function(Ln, li) {
        (Ln.Geometry ? Ln.Geometry.Coords : []).forEach(function(pl) {
            for (var i = 0, last = pl.length - 1, run = null; i <= last; i++, k++) {
                var x = (pl[i][1] + 180) / 360 * 256, y = (1 - Math.log(Math.tan(Math.PI / 4 + pl[i][0] * c)) / Math.PI) / 2 * 256;
                xy[2 * k] = x; xy[2 * k + 1] = y; line[k] = i < last ? li : -1;
                if (run) { run[1] = k; run[2] = Math.min(run[2], x); run[3] = Math.min(run[3], y); run[4] = Math.max(run[4], x); run[5] = Math.max(run[5], y); }
                if (i < last && i % 64 === 0) runs.push(run = [k, k, x, y, x, y]);
            }
        });
    });

    _hoverSegs = {xy: xy, line: line, runs: runs}; _hoverSegsRegistry = Registry; _hoverGrid = null;
    return _hoverSegs;
}

// The segments near the view, bucketed by screen cell; rebuilt when the map stops moving
var HOVER_ROW = 1 << 24;          // more cells than any row of them has
function HoverGrid() {
    if (_hoverGrid && _hoverGrid.registry === Registry && _hoverGrid.zoom === LMap.getZoom()) return _hoverGrid;
    var S = HoverSegments(), xy = S.xy, zoom = LMap.getZoom(), scale = Math.pow(2, zoom), cell = HOVER_GRID_PX / scale, b = LMap.getPixelBounds();
    var pad = (b.max.x - b.min.x) * 0.5, x0 = (b.min.x - pad) / scale, y0 = (b.min.y - pad) / scale, x1 = (b.max.x + pad) / scale, y1 = (b.max.y + pad) / scale;
    var cells = new Map();
    S.runs.forEach(function(run) {
        if (run[2] > x1 || run[4] < x0 || run[3] > y1 || run[5] < y0) return;
        for (var k = run[0]; k < run[1]; k++) {
            var ax = xy[2 * k], ay = xy[2 * k + 1], bx = xy[2 * k + 2], by = xy[2 * k + 3];
            var lx = Math.max(Math.min(ax, bx), x0), hx = Math.min(Math.max(ax, bx), x1), ly = Math.max(Math.min(ay, by), y0), hy = Math.min(Math.max(ay, by), y1);
            if (lx > hx || ly > hy) continue;
            for (var i = Math.floor(lx / cell); i <= Math.floor(hx / cell); i++)
                for (var j = Math.floor(ly / cell); j <= Math.floor(hy / cell); j++) {
                    var key = i * HOVER_ROW + j, list = cells.get(key);
                    if (list) list.push(k); else cells.set(key, [k]);
                }
        }
    });

    _hoverGrid = {registry: Registry, zoom: zoom, cell: cell, cells: cells, box: [x0, y0, x1, y1]};
    return _hoverGrid;
}

// How far below its own scale a mode is at this zoom: null = not hoverable yet, else extra pixels it must beat
function ModeHoverPenalty(modeId, zoom) {
    var md = Modes[modeId];
    if (!md || md.MajorZoom == null) return 0;
    var past = zoom - md.MajorZoom;
    if (past < -1) return null;
    return Math.max(0, HOVER_SETTLE_ZOOMS - past) * HOVER_NEW_MODE_PX;
}

// How far a point on screen is from a line as it is drawn, in its own lane where several share a track; null when it is not drawn
function DrawnDistance(Ln, p) {
    var l = LineLayers[Ln.Id]; if (!l || !l._parts || !l._parts.length || !LMap.hasLayer(l)) return null;
    var least = Infinity;
    l._parts.forEach(function(r) {
        for (var i = 0; i + 1 < r.length; i++) {
            var a = r[i], dx = r[i + 1].x - a.x, dy = r[i + 1].y - a.y, L2 = dx * dx + dy * dy, t = L2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2)) : 0, x = p.x - a.x - t * dx, y = p.y - a.y - t * dy;
            least = Math.min(least, x * x + y * y);
        }
    });
    return Math.sqrt(least);
}

// The line a pointer at latlng means, with the other lines running the same way there: {line, others} or null
function PickLine(latlng) {
    if (!LMap || !Registry || !Registry.length) return null;
    var G = HoverGrid(), S = _hoverSegs, zoom = LMap.getZoom(), scale = Math.pow(2, zoom), p = LMap.project(latlng, 0);
    if (p.x < G.box[0] || p.x > G.box[2] || p.y < G.box[1] || p.y > G.box[3]) return null;
    var best = {}, reach = HOVER_LANES_PX / scale, at = LMap.latLngToLayerPoint(latlng);
    for (var i = Math.floor((p.x - reach) / G.cell); i <= Math.floor((p.x + reach) / G.cell); i++)
        for (var j = Math.floor((p.y - reach) / G.cell); j <= Math.floor((p.y + reach) / G.cell); j++) (G.cells.get(i * HOVER_ROW + j) || []).forEach(function(k) {
            var ax = S.xy[2 * k], ay = S.xy[2 * k + 1], dx = S.xy[2 * k + 2] - ax, dy = S.xy[2 * k + 3] - ay, L2 = dx * dx + dy * dy;
            var t = L2 ? Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.y - ay) * dy) / L2)) : 0;
            var d = Math.hypot(p.x - ax - t * dx, p.y - ay - t * dy) * scale, li = S.line[k];
            if (best[li] === undefined || d < best[li]) best[li] = d;
        });

    var cands = [];
    Object.keys(best).forEach(function(li) {
        var Ln = Registry[li];
        if (!Ln || LineOff(Ln) || best[li] > HOVER_LANES_PX) return;
        var drawn = DrawnDistance(Ln, at); if (drawn !== null) best[li] = drawn;
        var pen = ModeHoverPenalty(Ln.ModeId, zoom), w = SelectedId === Ln.Id ? Ln.Weight * 3 : Ln.Weight, held = HoverLine && HoverLine.Id === Ln.Id ? HOVER_STICKY_PX : 0;
        if (pen === null || best[li] > Math.max(HOVER_MIN_PX, w / 2 + HOVER_PAD_PX) + held) return;          // the line already hovered holds on a little further, so its edge does not flicker
        cands.push({line: Ln, d: best[li], score: best[li] + pen - (held ? 1 : 0)});
    });

    if (!cands.length) return null;
    cands.sort(function(a, b) { return a.score - b.score || a.line.ZIndex - b.line.ZIndex; });
    return {line: cands[0].line};
}

// A line's popup, over its tag and over the line itself: its tag, name, operator and mode
function LineTipHtml(Ln) {
    var md = Modes[Ln.ModeId] || {}, mode = md.Name || Ln.ModeName || '', tile = md.Badge === 'Operator' || BadgeText(Ln) === Ln.Name;          // the mode's picture where the tag has no letters, or only says the name again
    return TipHeadHtml(tile ? ModeTile(Ln.ModeId, {Name: md.Name, Color: Ln.Color}, 15) : LineTag(Ln), Ln.Name, Ln.Name === Ln.Operator ? mode : Ln.Operator + ' · ' + mode) + '</div>';
}

function TipHeadHtml(icon, name, sub) { return "<div class='StationTip BadgeTip'><div class='TipHead'>" + icon + '<span><b>' + EscapeHtml(name) + '</b><small>' + EscapeHtml(sub) + '</small></span></div>'; }

// While a line is hovered only its own stations stay on the map (Ln null: every station again)
function ShowHoverStations(Ln) {
    var on = Ln ? new Set(Ln.AllLineStations.map(StationGroupBase)) : null;
    Object.keys(StationMarkers).forEach(function(sn) {
        var m = StationMarkers[sn], el = m && m._icon;
        if (!el) return;
        var mine = !on || (m._members || [sn]).some(function(k) { return on.has(StationGroupBase(k)); });
        el.classList.toggle('hover-off', !mine);
        (m._platforms || []).forEach(function(l) { if (l._path) l._path.style.opacity = mine ? '' : 0; });
    });
}

// An operator's tag stands for several routes, listed in its popup; any other tag has its line's
var BADGE_TIP_ROUTES = 5, _hoverBadge = null;
function BadgeTipHtml(Lines) {
    var Ln = Lines[0], md = Modes[Ln.ModeId] || {};
    if (BadgeOf(Ln).id) return LineTipHtml(Ln);
    var names = Array.from(new Set(Lines.map(function(l) { return l.Name; }))), more = names.length - BADGE_TIP_ROUTES;
    return TipHeadHtml(ModeTile(Ln.ModeId, md, 15), Ln.Operator, md.Name || Ln.ModeName || '') + '<p>' + names.slice(0, more > 1 ? BADGE_TIP_ROUTES : names.length).map(EscapeHtml).join('<br>') + (more > 1 ? '<br>and ' + more + ' more' : '') + '</p></div>';
}

// An operator's tag stands for several routes: clicked, its popup stays and each route in it can be picked (straight to it when there is only one)
var _badgePick = false;
function PickBadgeRoute(el) {
    var ids = new Map(); (el._lines || []).forEach(function(l) { if (!ids.has(l.Name)) ids.set(l.Name, l.Id); });
    if (ids.size === 1) { ClearLineHover(); SelectLine(Array.from(ids.values())[0]); return; }
    _badgePick = false; ShowBadgeHover(el); if (!_hoverTip) return;
    if (!LMap.hasLayer(_hoverTip)) LMap.openTooltip(_hoverTip);          // the map closes it as the click begins
    var box = _hoverTip.getElement(), p = box && box.querySelector('.BadgeTip p'); if (!p) return;
    p.className = 'BadgePick'; p.textContent = '';
    ids.forEach(function(id, name) { var b = document.createElement('button'); b.type = 'button'; b.textContent = name; b.onclick = function(e) { e.stopPropagation(); _badgePick = false; ClearLineHover(); SelectLine(id); }; p.appendChild(b); });
    box.classList.add('picking'); L.DomEvent.disableClickPropagation(box); L.DomEvent.disableScrollPropagation(box); _hoverTip.setContent(p.parentNode); _badgePick = true;
}

function ShowBadgeHover(el) {
    if (_hoverBadge === el) return;
    ClearLineHover(); if (!el._lines || !el._lines.length) return;
    var b = el.getBoundingClientRect(), m = LMap.getContainer().getBoundingClientRect(), x = (b.left + b.right) / 2 - m.left, y = (b.top + b.bottom) / 2 - m.top, side = document.getElementById('Sidebar');
    var left = IsPhone() || !side || document.body.classList.contains('side-collapsed') ? 0 : side.getBoundingClientRect().right + 30, dir = x - 150 < left ? 'right' : x + 150 > m.width ? 'left' : y < 200 ? 'bottom' : 'top';          // above it, or wherever there is room
    if (BadgeOf(el._lines[0]).id) HighlightLine(el._lines[0]);
    _hoverTip = L.tooltip({direction: dir, offset: dir === 'top' ? [0, -14] : dir === 'bottom' ? [0, 14] : [(dir === 'right' ? 1 : -1) * (b.width / 2 + 6), 0], className: 'StationTooltip LineHoverTip', pane: 'hoverTooltipPane'});
    _hoverTip.setContent(BadgeTipHtml(el._lines)).setLatLng(LMap.containerPointToLatLng([x, y])); LMap.openTooltip(_hoverTip); _hoverBadge = el;
}

var _hoverHtml = '', _hoverLeave = null;
function ClearLineHover() {
    _badgePick = false;
    clearTimeout(_hoverLeave); _hoverLeave = null; _hoverHtml = ''; _hoverBadge = null;
    if (HoverLine) ShowHoverStations(null);
    if (_hoverLayer) { LMap.removeLayer(_hoverLayer); _hoverLayer = null; }
    if (_hoverTip) { LMap.closeTooltip(_hoverTip); _hoverTip = null; }
    if (HoverLine && LMap) LMap.getContainer().classList.remove('line-hover');
    HoverLine = null;
}

function HoverProject() {          // along the line just as it is drawn: in its lane, and ending where it ends
    var Ly = LineLayers[this._ofLine]; if (!Ly || !LMap.hasLayer(Ly) || !Ly._rings || !Ly._rings.length || !Ly._rawPxBounds) return L.Polyline.prototype._project.call(this);
    this._rings = Ly._rings; this._rawPxBounds = Ly._rawPxBounds; this._updateBounds();
}

function HighlightLine(Ln) {
    var w = (SelectedId === Ln.Id ? Ln.Weight * 3 : Ln.Weight) + 3;
    var along = function(l) { l._ofLine = Ln.Id; l._project = HoverProject; return l; };
    _hoverLayer = L.layerGroup([
        L.polyline(Ln.Geometry.Coords, {pane: 'lineHoverPane', color: '#fff', weight: w + 5, opacity: 0.9, lineCap: 'round', lineJoin: 'round', interactive: false}),
        L.polyline(Ln.Geometry.Coords, {pane: 'lineHoverPane', color: Ln.Color, weight: w, opacity: 1, lineCap: 'round', lineJoin: 'round', interactive: false}),
    ].map(along)).addTo(LMap);
    HoverLine = Ln; LMap.getContainer().classList.add('line-hover'); ShowHoverStations(Ln);
}

function ShowLineHover(pick, latlng) {
    if (_hoverBadge || !HoverLine || HoverLine.Id !== pick.line.Id) {
        ClearLineHover(); HighlightLine(pick.line);
        _hoverTip = L.tooltip({direction: 'top', offset: [0, -14], className: 'StationTooltip LineHoverTip', pane: 'hoverTooltipPane'});
    }

    clearTimeout(_hoverLeave); _hoverLeave = null;
    var html = LineTipHtml(pick.line);
    if (html !== _hoverHtml) { _hoverTip.setContent(html); _hoverHtml = html; }          // the card is only redrawn when what it says changes
    _hoverTip.setLatLng(latlng); if (!LMap.hasLayer(_hoverTip)) LMap.openTooltip(_hoverTip);
}

// Pointer over a station dot, a pin or a panel: those have their own tooltips
function OverMarker(ev) {
    var t = ev && ev.target;
    return !!(t && t.closest && t.closest('.PlaceMark, .PlaceName, .leaflet-marker-icon, .leaflet-tooltip, .leaflet-popup, .leaflet-control, path.leaflet-interactive'));
}

function OnLineHoverMove(e) {
    _hoverEvent = e;
    if (_hoverRaf) return;
    _hoverRaf = requestAnimationFrame(function() {
        _hoverRaf = null;
        var ev = _hoverEvent; if (_badgePick) return;          // choosing a route: its popup stays until a click elsewhere
        var tag = ev && !Measure.on && ev.originalEvent && ev.originalEvent.target.closest && ev.originalEvent.target.closest('.LineBadge');
        if (tag && tag.isConnected) { if (_hoverBadge !== tag) { ClearLineHover(); _hoverAsked = WhenStill(function() { if (tag.isConnected) ShowBadgeHover(tag); }); } return; }
        NotWanted(_hoverAsked);
        if (!ev || Measure.on || OverMarker(ev.originalEvent)) { ClearLineHover(); return; }
        var pick = SelectedId ? null : PickLine(ev.latlng);          // with a line selected, no line answers to the pointer
        if (pick && !_hoverBadge && HoverLine && HoverLine.Id === pick.line.Id) { ShowLineHover(pick, ev.latlng); return; }          // along the line it is on, its popup goes with it
        if (pick) { ClearLineHover(); _hoverAsked = WhenStill(function() { ShowLineHover(pick, ev.latlng); }); }
        else if (HoverLine && !_hoverLeave) _hoverLeave = setTimeout(ClearLineHover, HOVER_LEAVE_MS);          // a moment's slip off the line does not drop the hover
    });
}

function InitLineHover() {
    LMap.createPane('lineHoverPane');
    LMap.getPane('lineHoverPane').style.zIndex = 610;
    LMap.getPane('lineHoverPane').style.pointerEvents = 'none';
    var box = LMap.getContainer();
    box.addEventListener('pointermove', function(e) { if (e.pointerType !== 'touch' && !e.buttons) PointerMoved(e); }, true);
    ['wheel', 'pointerdown'].forEach(function(n) { box.addEventListener(n, PointerBusy, {capture: true, passive: true}); });
    box.addEventListener('pointerleave', PointerBusy);
    LMap.on('movestart zoomstart', PointerBusy);
    LMap.on('mousemove', OnLineHoverMove);
    LMap.on('click', function() { if (_badgePick) ClearLineHover(); });
    LMap.on('mouseout movestart zoomstart', function(e) { _hoverEvent = null; if (!_badgePick || e.type !== 'mouseout') ClearLineHover(); });
    LMap.on('moveend', function() { _hoverGrid = null; });
}

// The station search: every named station with the lines that serve it (one entry per line and map), built here from what the page already has
function BuildSearchIndex(named, registries) {
    var index = {}, clean = function(k) { var cut = [' [', ' (', ' {'].map(function(s) { return k.indexOf(s); }).filter(function(i) { return i !== -1; }); return cut.length ? k.slice(0, cut[0]) : k; };
    Object.keys(named).forEach(function(key) {
        var d = named[key], e = {Label: d.Label || clean(key), Location: d.Location || [0, 0], Lines: []};
        if (d.Region) e.Region = d.Region.slice();
        if (d.StationLabel) e.StationLabel = d.StationLabel;
        index[key] = e;
    });

    registries.forEach(function(reg) {
        reg.forEach(function(L) {
            var line = {Name: L.Name || '', Operator: L.Operator || '', Color: L.Color || '#888', Id: L.Id || ''};
            (L.AllLineStations || []).forEach(function(sk) {
                var e = index[sk];
                if (e && !e.Lines.some(function(l) { return l.Id === line.Id; })) e.Lines.push(Object.assign({}, line));          // by id: a line on both maps is one entry per map
            });
        });
    });

    return index;
}

// Starts the page on its first map, whose data is in the page; later: the other maps' files
function StartPage(first, later, infoPoints) {
    var started = false, start = function() {
        if (started) return;
        started = true; LaterMaps = later;
        InSteps([function() { AddDataSet(first, JSON.parse(MapData)); MapData = null; }].concat(InitializeMap(infoPoints), function() { var s = document.createElement('script'); s.src = RegionsFile; document.body.appendChild(s); }));          // the states' outlines last: nothing before a country is opened needs them
    };
    requestAnimationFrame(function() { setTimeout(start); });          // once the splash is on screen
    setTimeout(start, 400);          // a tab in the background draws nothing: started all the same
}

// One after another, with a breath between for the page to draw and answer, so a slow computer never looks stuck
function InSteps(steps) { if (steps.length) { steps[0](); setTimeout(InSteps, 0, steps.slice(1)); } }

function InitializeMap(infoPoints) { return [function() {
    LMap = PageMap;          // web/start.js
    LMap.createPane('stationDotPane');
    LMap.getPane('stationDotPane').style.zIndex = 650;
    LMap.createPane('stationGroupPane');
    LMap.getPane('stationGroupPane').style.zIndex = 620;
    LMap.createPane('destMarkerPane');
    LMap.getPane('destMarkerPane').style.zIndex = 700;
    LMap.createPane('placePane');
    LMap.getPane('placePane').style.zIndex = 1060;          // the places and their names: over every line, station, tag and name
    LMap.createPane('hoverTooltipPane');
    LMap.getPane('hoverTooltipPane').style.zIndex = 1090;          // over the line tags and station names
    ['tooltipPane', 'hoverTooltipPane'].forEach(function(n) { L.DomEvent.disableScrollPropagation(LMap.getPane(n)); });          // a scrolling tooltip scrolls, not the map
    InitLineHover();
    var popupContentEl = document.getElementById('PopupContent');
    if (popupContentEl) popupContentEl.addEventListener('wheel', function(e) { e.stopPropagation(); }, {passive: true});
    LoadDataSet(Object.keys(DataSets)[0]); Registry = GetActiveRegistry();
}, function() {
    StartLanes();
}, function() {
    InfoPoints = infoPoints || {};

    MarkMapInitialized();

    UpdateLineDetailButtons();
    ApplySwitchedRegistry();
    ApplyViewLabels();

    Object.assign(BasemapLayers, PageBasemaps);
    BasemapLayers['Glow'] = L.layerGroup([new BorderLines()]);          // nothing under the lines but the borders
    ['Light', 'Satellite'].forEach(function(n) { var b = BasemapLayers[n]; if (!b) return; HealTiles(b); b.options.maxNativeZoom = b.options.maxNativeZoom || b.options.maxZoom; b.options.maxZoom = BASEMAP_MAX_ZOOM; });
    LMap.setMaxZoom(BASEMAP_MAX_ZOOM); LMap.on('zoomend', MapLabels); MapLabels();

    InitLineStyle();
}, function() {
    RenderInfoMarkers();
    UpdateProjectMarkersVisibility();
    SyncStationDotsToggleUI();
    BuildByMode();
}, function() {
    RefreshStationDots();
    LMap.on('click', HandleMapClick);
    LMap.on('moveend zoomend', ScheduleStationDots);

    document.addEventListener('keydown', function(e) {
        var t = e.target, typing = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
        if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {          // / jumps to the search, as on most map sites
            var box = document.getElementById('SearchInput');
            if (box) { e.preventDefault(); if (IsPhone()) SetSheet('full'); else SetSidebarCollapsed(false); box.focus(); box.select(); }
            return;
        }

        if (e.key === 'Escape' && t && t.id === 'SearchInput') { t.blur(); return; }
        if (e.key === 'Escape') {
            if (IsModalOpen('StationBrowse')) {
                CloseStationBrowseModal();
            } else if (IsModalOpen('DestBrowse')) {
                CloseDestBrowseModal();
            } else if (IsModalOpen('ProjectBrowse')) {
                CloseProjectBrowseModal();
            } else if (CurrentStationPopup) {
                CloseStationPopup();
            } else if (SelectedId) {
                Reset();
            } else if (document.getElementById('InfoPopupOverlay').style.display === 'flex') CloseInfoPopup();
        }
    });

}, function() {
    SetSheet('peek');                                                  // phones start with the map, the sheet peeking

    InitTools();
    InitStationBrowseModal();
    InitDestBrowseModal();
    InitProjectBrowseModal();
    SyncDestinationToggleUI();

    RenderDestinationMarkers();
    InitExploreWidgets();

    LMap.on('zoomend', function() { UpdateDestinationMarkersVisibility(); UpdateProjectMarkersVisibility(); RefreshAllMarkerSizes(); });

    window.addEventListener('resize', Debounce(RefreshAllMarkerSizes, 200));

    var tileLoadCheck = setInterval(function() {
        var tiles = document.querySelectorAll('.leaflet-tile');
        var allLoaded = true;

        tiles.forEach(function(tile) {
            if (!tile.complete) allLoaded = false;
        });

        if (allLoaded && tiles.length > 0) { clearInterval(tileLoadCheck); MarkTilesLoaded(); }
    }, 100);

    setTimeout(function() {
        if (!MapLoadingState.tilesLoaded) MarkTilesLoaded();
    }, 3000);

    LMap.on('load', function() {
        setTimeout(function() {
            if (!MapLoadingState.tilesLoaded) MarkTilesLoaded();
        }, 500);
    });

    MarkDataLoaded();
}]; }

function ShowStationPopupFromSearch(StationKey) {
    EnsureGroupMarkersExist(StationGroupMembers(StationKey));

    if (!Stations[StationKey] && !AllNodes[StationKey]) {
        CurrentStationPopup = null;
        ShowStationPopup(StationKey, false);
    } else {
        ShowStationPopup(StationKey, true);
    }

    CenterOnStation(StationKey);
}

// Centres a station picked from a list in the visible part of the map at the current zoom
function CenterOnStation(StationKey) {
    var keys = StationGroupMembers(StationKey);
    var pts = (keys.length ? keys : [StationKey]).map(function(k) {
        var S = Stations[k] || AllNodes[k];
        return S && S.Location;
    }).filter(Boolean);

    if (!pts.length) return;
    var lat = pts.reduce(function(a, p) { return a + p[0]; }, 0) / pts.length;
    var lon = pts.reduce(function(a, p) { return a + p[1]; }, 0) / pts.length;
    FlyToVisibleCenter([lat, lon], LMap.getZoom());
}
