// The stations on the map: their dots and platforms, hover popups, and which lines and modes are switched on

function HighlightStationMarker(SN, A) {
    var M = StationMarkers[SN];
    if (M) A ? M.showTip() : M.closeTooltip();
}

// Station keys bucketed by a 0.01 degree grid, rebuilt when the station set changes
var NEAR_CELL_DEG = 0.01, _nearGrid = null, _nearKeys = null, _nearStations = null;
function NearbyGrid() {
    if (_nearStations !== Stations) {
        _nearGrid = {}; _nearStations = Stations; _nearKeys = Object.keys(Stations);
        _nearKeys.forEach(function(k, i) {
            var S = Stations[k];
            if (!S || !S.Location) return;
            var c = Math.floor(S.Location[0] / NEAR_CELL_DEG) + ',' + Math.floor(S.Location[1] / NEAR_CELL_DEG);
            (_nearGrid[c] || (_nearGrid[c] = [])).push(i);
        });
    }

    return _nearGrid;
}

function FindNearbyStationKeys(S, ExcludeKeys) {
    var Nearby = [];
    if (!S || !S.Location) return Nearby;
    var lat = S.Location[0], lon = S.Location[1], grid = NearbyGrid(), hits = [];
    var LatSpan = STATION_POPUP_RADIUS_KM / 111;
    var LonSpan = LatSpan / Math.max(0.01, Math.cos(lat * Math.PI / 180));
    for (var i = Math.floor((lat - LatSpan) / NEAR_CELL_DEG); i <= Math.floor((lat + LatSpan) / NEAR_CELL_DEG); i++)
        for (var j = Math.floor((lon - LonSpan) / NEAR_CELL_DEG); j <= Math.floor((lon + LonSpan) / NEAR_CELL_DEG); j++) hits.push.apply(hits, grid[i + ',' + j] || []);
    hits.sort(function(a, b) { return a - b; }).forEach(function(n) {
        var Key = _nearKeys[n], Other = Stations[Key];
        if (ExcludeKeys.includes(Key)) return;
        if (Math.abs(Other.Location[0] - lat) > LatSpan || Math.abs(Other.Location[1] - lon) > LonSpan) return;
        if (CalculateDistance(lat, lon, Other.Location[0], Other.Location[1]) <= STATION_POPUP_RADIUS_KM) Nearby.push(Key);
    });

    return Nearby;
}

var TIP_ROOM = 62;          // an agency's lines in a station's popup go by their tags; more letters than this (two or three rows): bars of their colors only
function BuildStationTooltip(SN, SL) {
    var S = Stations[SN];
    var GroupKeys = StationGroupMembers(SN);
    var NearbyStations = GroupKeys.concat(FindNearbyStationKeys(S, GroupKeys));

    var LH = LinesServing(NearbyStations, true);

    var PM = S && IsAirport(S) ? PLANE_ICON_HTML : '', R = S && S.Region, place = R ? [R[0], R[1]].filter(Boolean).join(', ') : '';
    var shape = SubThumbHtml(S);          // its state, with a dot where it is
    var H = `<div class='StationTip'><div class='TipHead'>${shape.indexOf('<svg') === -1 ? '' : shape}<span><b>${NameWithPlane(CleanStationName(SL || SN), PM)}</b>${place ? `<small>${EscapeHtml(place)}</small>` : ''}</span></div>`;
    return H + LineRows(LH) + `</div>`;
}

// A row for each agency, mode by mode, all laid out alike: its name and the mode, then the lines themselves by their tags, as on the map (left out where they would not fit). Intercity trains go by their railroad only. (pick: in a place's card, which has room for every tag: each opens its line)
function LineRows(LH, pick) {
    var H = '';
    Object.keys(Modes).forEach(ModeId => {
        var on = LH.filter(L => String(L.ModeId) === ModeId), md = Modes[ModeId], ops = new Map(); if (!on.length) return;
        on.forEach(L => { var o = L.Operator || md.Name; ops.has(o) ? ops.get(o).push(L) : ops.set(o, [L]); });
        ops.forEach((Ls, op) => {
            var tags = md.Badge === 'Operator' ? [] : Array.from(new Map(Ls.map(L => [BadgeOf(L).key, L])).values());
            var named = tags.reduce((n, L) => n + BadgeText(L).length + 4, 0) <= TIP_ROOM || pick;
            var tag = L => pick ? `<button class='TagPick' title='${EscapeHtml(L.Name)}' onclick="event.stopPropagation(); SelectLine(${EscapeHtml(OmniJs(L.Id))})">${LineTag(L)}</button>` : LineTag(L);
            H += `<div class='TipRow'>${ModeTile(ModeId, md, 11)}<div><p><b>${EscapeHtml(op)}</b><small>${EscapeHtml(md.Name)}</small></p>` +
                (tags.length && named ? `<div class='TipLines'>${tags.map(tag).join('')}</div>` : '') + '</div></div>';
        });
    });

    return H;
}

function ClearStationMarkers() {
    Object.values(StationMarkers).forEach(M => LMap.removeLayer(M));
    StationMarkers = {};
}

// Nothing on the map answers to a pointer on its way somewhere else: a popup comes once it has come to rest on something, and none while the map is scrolled, dragged or zoomed (after which the pointer has to move again)
var STILL_MS = 130, STILL_PX = 5, Still = {x: 0, y: 0, on: false, timer: null, want: null};
function PointerMoved(e) {
    if ((Still.on || Still.timer) && Math.hypot(e.clientX - Still.x, e.clientY - Still.y) <= STILL_PX) return;          // a hand is never quite still
    clearTimeout(Still.timer); Still.x = e.clientX; Still.y = e.clientY; Still.on = false;
    Still.timer = setTimeout(function() { var show = Still.want; Still.timer = Still.want = null; Still.on = true; if (show) show(); }, STILL_MS);
}

function PointerBusy() { clearTimeout(Still.timer); Still.timer = Still.want = null; Still.on = false; }
function WhenStill(show) { if (Still.on) show(); else Still.want = show; return show; }          // the last thing asked for only
function NotWanted(show) { if (show && Still.want === show) Still.want = null; }

// A stop's popup, and the stop itself drawn larger. It stays open briefly after the pointer leaves so it can be reached; must wrap openTooltip and closeTooltip before bindTooltip
var TIP_LEAVE_MS = 250, _openTip = null;
function BindHoverTooltip(marker, content, options, onHover) {
    var closing = null, asked = null, lit = false, shut = marker.closeTooltip.bind(marker), open = marker.openTooltip.bind(marker);
    var light = function(on) { if (onHover && lit !== on) { lit = on; onHover(on); } };
    marker.closeTooltip = function() {
        NotWanted(asked); clearTimeout(closing); light(false);
        closing = setTimeout(function() { shut(); if (_openTip === marker) _openTip = null; }, TIP_LEAVE_MS);
        return marker;
    };

    marker.openTooltip = function(latlng) {
        clearTimeout(closing);
        if (marker._icon && marker._icon === document.activeElement) marker.showTip(latlng);          // reached with the keyboard
        else asked = WhenStill(function() { marker.showTip(latlng); });
        return marker;
    };

    marker.showTip = function(latlng) {          // at once
        if (!marker._map) return;
        clearTimeout(closing);
        if (_openTip && _openTip !== marker) _openTip.shutTip();          // one at a time
        _openTip = marker; light(true); open(latlng);
    };

    marker.shutTip = function() { clearTimeout(closing); light(false); shut(); };
    marker.bindTooltip(content, Object.assign({interactive: true}, options));
    marker.on('mouseout', function() { NotWanted(asked); light(false); });
    marker.on('tooltipopen', function(e) {
        var el = e.tooltip && e.tooltip.getElement();
        if (!el || el._hoverBound) return;
        el._hoverBound = true;
        el.addEventListener('mouseenter', function() { clearTimeout(closing); });
        el.addEventListener('mouseleave', function() { marker.closeTooltip(); });
    });
}

function MakeStationMarker(key, location, radius, color, label) {
    var M = L.circleMarker(location, {
        radius: radius, fillColor: '#fff', color: color, weight: STROKE_WEIGHT, opacity: 1, fillOpacity: 1
    }).addTo(LMap);

    BindHoverTooltip(M, BuildStationTooltip(key, label), {className: 'StationTooltip', direction: 'top', offset: [0, -10], pane: 'hoverTooltipPane'}, function(on) { SetMarkerEnlarged(M, Stations[key], on); });
    M.on('click', (e) => { L.DomEvent.stopPropagation(e); ShowStationPopup(key, 'dot'); });
    StationMarkers[key] = M;
    return M;
}

function EnsureGroupMarkersExist(GroupKeys) {
    GroupKeys.forEach(function(Key) {
        if (StationMarkers[Key]) return;
        var S = Stations[Key] || AllNodes[Key];
        if (!S || !S.Location) return;
        var ServingLine = LinesAt(Key)[0];
        var Color = ServingLine ? ServingLine.Color : '#94a3b8';
        var Radius = BaseDotRadius(S);
        MakeStationMarker(Key, S.Location, Radius, Color, S.Label);
    });
}

function FocusedLine() {
    var id = SelectedId;
    return id ? Registry.find(L => L.Id === id) : null;
}

// Visibility and size come from a station's most important mode (lowest reveal zoom)
const LINE_COUNT_FOR_MAX_SIZE = 8;

// Major stations grow from their mode's min to max size with the number of lines serving them
function ScaleMajorSize(minPx, maxPx, lineCount) {
    var t = Math.min(Math.max((lineCount - 1) / (LINE_COUNT_FOR_MAX_SIZE - 1), 0), 1);
    return minPx + t * (maxPx - minPx);
}

// Dots stay small and quiet, growing a little as the map is zoomed in: DOT_GROW: [zoom, share of the mode's size there] far out and close in. A major station is at least MAJOR_RATIO times a minor stop, a shared one a pill SHARED_LONG times as long as it is wide
const MAJOR_RATIO = 1.6, SHARED_LONG = 1.9, DOT_GROW = [[4, 0.52], [15, 0.85]], DOT_LEAST_PX = 4.5, MAJOR_LEAST_PX = 13, MAJOR_ALONE_PX = 10;          // MAJOR_LEAST_PX: a major station is no smaller than this, however far out; MAJOR_ALONE_PX: what all are while the map is too far out for any other stop
function DotPx(px, isMajor) {
    var a = DOT_GROW[0], b = DOT_GROW[1], t = Math.max(0, Math.min(1, (LMap.getZoom() - a[0]) / (b[0] - a[0])));
    return Math.max(isMajor ? MAJOR_LEAST_PX : DOT_LEAST_PX, Math.round(px * (a[1] + (b[1] - a[1]) * t) * 2) / 2);
}

function FocusDotPx(modeId, isMajor) {
    var md = Modes[modeId];
    if (!md) return DOT_SIZE;
    return isMajor ? Math.max(md.MajorPxMin, md.MinorPx * MAJOR_RATIO) : md.MinorPx;
}

var STOPS_FROM_ZOOM = {'Heavy Rail': 10};          // a mode's everyday stops shown no further out than this, whatever its MinorZoom: commuter stops come a level after the intercity ones
function GetStationVisual(modesSet, isMajor, lineCount) {
    var revealZoom = Infinity, px = DOT_SIZE;
    modesSet.forEach(function(m) {
        var md = Modes[m];
        if (!md) return;
        var rz = isMajor ? md.MajorZoom : Math.max(md.MinorZoom, STOPS_FROM_ZOOM[m] || 0);
        if (rz < revealZoom) { revealZoom = rz; px = isMajor ? Math.max(ScaleMajorSize(md.MajorPxMin, md.MajorPxMax, lineCount), md.MinorPx * MAJOR_RATIO) : md.MinorPx; }
    });

    return {revealZoom: revealZoom, px: DotPx(px, isMajor)};
}

// The zoom the first ordinary stop shows from, on the map as it is now
function MinorsFrom() {
    var by = GetLinesByStation();
    if (MinorsFrom.of !== by) {
        var from = Infinity;
        Object.keys(by).forEach(function(sn) { if ((Stations[sn] || {}).Location && !StopIsMajor(sn)) from = Math.min(from, GetStationVisual(by[sn].modes, false, 1).revealZoom); });
        MinorsFrom.of = by; MinorsFrom.zoom = from;
    }
    return MinorsFrom.zoom;
}

// A major station is a solid dot with a small white middle, as on the line diagrams; an ordinary stop a thin ring
function DotRim(size, isMajor, shared) { return isMajor ? Math.round(size * 0.22 * 2) / 2 : shared ? 1.5 : 1.25; }

// Whether two or more lines (as labelled) call at a station: it is drawn as a pill across the tracks rather than a dot, so every stop along a shared trunk looks the same
var ROADS_ZOOM = 11, STOP_SPREAD_PX = 150;
var _lineById = null, _lineByIdReg = null;
function SharedStation(sn, keys) {
    if (_lineByIdReg !== Registry) { _lineByIdReg = Registry; _lineById = {}; Registry.forEach(function(Ln) { _lineById[Ln.Id] = Ln; }); }
    var by = GetLinesByStation(), roads = new Set(), apart = LMap.getZoom() >= STATION_PARTS_ZOOM;          // where a station's halls are drawn apart, each counts only who stops in it
    (apart ? keys : keys.concat(sn)).forEach(function(k) { (apart ? StopLines(k) : by[k] ? Array.from(by[k].lines) : []).forEach(function(id) { roads.add(BadgeOf(_lineById[id]).key); }); });          // counted as the map labels them: an operator's routes under one tag (Amtrak's) are one line
    return roads.size > 1;
}

// A station whose tracks run more than one way (a subway under a terminal): its platforms by the way they run -> a bar across each set of tracks, [{x, y: its middle from ll (px), w: its length, a: its angle}], or null when they all run alike
var BARS_ZOOM = 15, BARS_REACH_M = 200;
function PlatformDir(k) {
    var sp = (Stations[k] || {}).Span; if (!sp || sp.length < 2) return null;
    var a = sp[0], b = sp[sp.length - 1], x = (b[1] - a[1]) * Math.cos(a[0] * Math.PI / 180), y = b[0] - a[0], l = Math.hypot(x, y); return l ? [x / l, y / l] : null;
}

function StationBars(keys, ll, size) {
    if (LMap.getZoom() < BARS_ZOOM || keys.length < 2) return null;
    var sets = [];
    keys.forEach(function(k) {
        var d = PlatformDir(k), s = d && sets.find(function(s) { return Math.abs(s.d[0] * d[0] + s.d[1] * d[1]) > 0.9; });
        if (s) s.keys.push(k); else if (d) sets.push({d: d, keys: [k]});
    });
    if (sets.length < 2) return null;
    var o = LMap.latLngToContainerPoint(ll);
    return sets.map(function(s) {
        var at = MeanLocation(s.keys.map(function(k) { return Stations[k].Location; })), far = Math.max.apply(null, s.keys.map(function(k) { return TripDist(at, Stations[k].Location); }));
        var on = StopOnLines(s.keys, at, Math.min(BARS_REACH_M, Math.max(STOP_REACH_M, far + 20)), s.d), p = LMap.latLngToContainerPoint(on ? on.ll : at);
        return {x: Math.round(p.x - o.x), y: Math.round(p.y - o.y), w: Math.round(Math.max(on ? StopSpread(s.keys, on) : 0, size * 0.6)), a: Math.round(on ? on.angle : Math.atan2(-s.d[0], -s.d[1]) * 180 / Math.PI)};
    }).sort(function(a, b) { return b.w - a.w; });
}

// The bars as one shape: every outline first, then every fill, so they read as a single station
function BarsHtml(bars, size, color, line) {
    var R = 0, seg = bars.map(function(b) { var r = b.a * Math.PI / 180, x = Math.cos(r) * b.w / 2, y = Math.sin(r) * b.w / 2; R = Math.max(R, Math.hypot(b.x, b.y) + b.w / 2 + size); return [b.x - x, b.y - y, b.x + x, b.y + y]; });
    var draw = function(list, w, c) { return list.map(function(s) { return '<line x1="' + s[0].toFixed(1) + '" y1="' + s[1].toFixed(1) + '" x2="' + s[2].toFixed(1) + '" y2="' + s[3].toFixed(1) + '" stroke="' + c + '" stroke-width="' + w + '"/>'; }).join(''); };
    R = Math.ceil(R);
    return {r: R, html: '<svg class="station-bars" width="' + 2 * R + '" height="' + 2 * R + '" viewBox="' + [-R, -R, 2 * R, 2 * R].join(' ') + '" stroke-linecap="round">' + draw(seg, size, color) + draw(seg, size - 2 * line, '#fff') + '</svg>'};
}

// Zoomed in this far a station is its platforms, drawn under the lines, rather than an icon over them: from the first zoom where its tracks are drawn apart (a big station's yard), from the second everywhere
var PLATS_ZOOM = [16, 17], PLATS_PAD_PX = 6, PLATS_RIM_PX = 1.25, PLATS_SAME_M = 0.3, PLATS_LONG = 1.3;          // PLATS_PAD_PX: how far a platform shows past its line on each side
function StationPlatforms(keys) {          // -> [{pts: [[x, y] projected metres], w: how wide (px)}], along each platform's lines as they are drawn now; null where the station stays an icon
    var z = LMap.getZoom(), base = StationGroupBase(keys[0]); if (z < PLATS_ZOOM[0] || !GlowLayoutFits()) return null;
    if (z < PLATS_ZOOM[1] && !(InterlineMode && PlatformYards().some(function(y) { return y.base === base && YardOpen(y, z); }))) return null;
    var out = [], cut = false, whole = InterlineMode && PlatformYards(true).some(function(y) { return y.base === base && !YardOpen(y, z); });          // whole: its lines each have one lane through it, its platforms stay where they are
    keys.forEach(function(k) {
        var S = Stations[k], sp = S && S.Span; if (!sp || sp.length < 2 || !sp[0] || !sp[sp.length - 1]) return;
        var A = L.CRS.EPSG3857.project(L.latLng(sp[0])), B = L.CRS.EPSG3857.project(L.latLng(sp[sp.length - 1])), C = L.CRS.EPSG3857.project(L.latLng(S.Location)), len = Math.hypot(B.x - A.x, B.y - A.y), tol = PLATFORM_TRACK_M / Math.cos(S.Location[0] * Math.PI / 180);
        var had = false; StopLines(k).forEach(function(id) {
            var Ly = LineLayers[id], parts = GlowLayout.lines.get(id); if ((whole && had) || !parts || !Ly || !LMap.hasLayer(Ly)) return;
            var at = PlacerNow(z, Ly.options.weight, Ly._glowId), ends = TrackEnds(id, z), best = null;
            parts.forEach(function(p) {
                if (!p) return;
                var near = [[], []], seen = new Set(), look = function(i) {          // where the platform's two ends are on this track
                    if (i < 0 || i + 1 >= p.n || seen.has(i)) return; seen.add(i);
                    var vx = p.x[i + 1] - p.x[i], vy = p.y[i + 1] - p.y[i], l2 = vx * vx + vy * vy; if (!l2) return;
                    [A, B].forEach(function(q, n) { var f = Math.max(0, Math.min(1, ((q.x - p.x[i]) * vx + (q.y - p.y[i]) * vy) / l2)), d = Math.hypot(p.x[i] + vx * f - q.x, p.y[i] + vy * f - q.y); if (d < tol) near[n].push({i: i, f: f, d: d, s: p.s[i] + (p.s[i + 1] - p.s[i]) * f}); });
                };
                PointsAround(p, C, function(i) { look(i - 1); look(i); });
                near[0].forEach(function(a) { near[1].forEach(function(b) { var far = Math.abs(a.s - b.s), off = a.d + b.d; if (far <= len * PLATS_LONG + 2 && (!best || off < best.off)) best = {p: p, a: a.s < b.s ? a : b, b: a.s < b.s ? b : a, off: off}; }); });
            });
            if (!best) return;
            var p = best.p, a = best.a, b = best.b, e = ends && ends.get(p); if (e && e.some(function(v) { return v[0] < b.s - 1 && v[1] > a.s + 1; })) { cut = true; return; }
            var spot = function(h) { if (whole) return [p.x[h.i] + (p.x[h.i + 1] - p.x[h.i]) * h.f, p.y[h.i] + (p.y[h.i + 1] - p.y[h.i]) * h.f]; var q = at(p, h.i), r = at(p, h.i + 1); return [q[0] + (r[0] - q[0]) * h.f, q[1] + (r[1] - q[1]) * h.f]; }, pts = [spot(a)];
            for (var i = a.i + 1; i <= b.i; i++) { var q = whole ? [p.x[i], p.y[i]] : at(p, i); pts.push([q[0], q[1]]); }
            pts.push(spot(b)); pts = pts.filter(function(q, i) { return !i || i === pts.length - 1 || (Math.hypot(q[0] - pts[0][0], q[1] - pts[0][1]) > tol && Math.hypot(q[0] - pts[pts.length - 1][0], q[1] - pts[pts.length - 1][1]) > tol); }); had = true;
            if (!out.some(function(o) { return o.pts.length === pts.length && o.pts.every(function(q, i) { return Math.hypot(q[0] - pts[i][0], q[1] - pts[i][1]) < PLATS_SAME_M; }); })) out.push({pts: pts, w: LineWidthAt(Ly.options.weight, z, Ly._glowId) + 2 * PLATS_PAD_PX});
        });
    });
    return cut || !out.length ? null : out;          // cut: its lines still stop at its icon at this zoom
}

function PlatformsAt(keys, ll) {          // the same as latlngs, and in px from ll, with their middle; kept as long as the stops found on the lines are (StopsOn)
    var id = 'platforms|' + keys.join('~') + '|' + keys.map(function(k) { return StopLines(k).filter(function(id) { var l = LineLayers[id]; return l && LMap.hasLayer(l); }).map(function(id) { return LineLayers[id].options.weight; }).join(); }).join(';'), got = StopsOn.got.get(id);
    if (got === undefined) {
        var P = StationPlatforms(keys), z = LMap.getZoom(), x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        if (P) { P.forEach(function(o) { o.pts.forEach(function(q) { x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); }); }); }
        var mid = P && L.CRS.EPSG3857.unproject(L.point((x0 + x1) / 2, (y0 + y1) / 2)), k = 256 * Math.pow(2, z) / (2 * Math.PI * 6378137);
        got = P && {ll: [mid.lat, mid.lng], list: P.map(function(o) { return {w: o.w, ll: o.pts.map(function(q) { return L.CRS.EPSG3857.unproject(L.point(q[0], q[1])); }), rim: [[0, 1], [o.pts.length - 1, o.pts.length - 2]].map(function(e) { var a = o.pts[e[0]], b = o.pts[e[1]], d = Math.hypot(a[0] - b[0], a[1] - b[1]) || 1; return L.CRS.EPSG3857.unproject(L.point(a[0] + (a[0] - b[0]) / d * PLATS_RIM_PX / k, a[1] + (a[1] - b[1]) / d * PLATS_RIM_PX / k)); }), px: o.pts.map(function(q) { return [Math.round((q[0] - (x0 + x1) / 2) * k), Math.round(((y0 + y1) / 2 - q[1]) * k)]; })}; })};
        if (got) got.look = GlowMode + ';' + z + ';' + got.list.map(function(o) { return o.w.toFixed(1) + ',' + o.px.join(); }).join(';');
        StopsOn.got.set(id, got);
    }
    return got;
}

function DrawPlatforms(list) {          // every outline goes under every fill, so platforms side by side read as one station
    if (!LMap.getPane('platformPane')) { var pane = LMap.createPane('platformPane'); pane.style.zIndex = 390; pane.style.pointerEvents = 'none'; LMap._platforms = L.svg({pane: 'platformPane', padding: 0.5}); }
    var draw = function(o, pts, more, color) { return L.polyline(pts, {pane: 'platformPane', renderer: LMap._platforms, interactive: false, smoothFactor: 0, lineCap: 'butt', lineJoin: 'round', opacity: 1, weight: o.w + more, color: color}).addTo(LMap); };
    var edges = list.map(function(o) { return draw(o, [o.rim[0]].concat(o.ll.slice(1, -1), [o.rim[1]]), 2 * PLATS_RIM_PX, GlowMode ? '#94a3b8' : '#64748b'); }); edges.forEach(function(l) { l.bringToBack(); });
    return edges.concat(list.map(function(o) { return draw(o, o.ll, 0, GlowMode ? '#334155' : '#d3dbe5'); }));
}

function DotLook(size, color, major, spread, angle, along, shared, bars, plats) { return plats ? 'platforms|' + plats.look : [size, color, !!major, spread || 0, angle || 0, along || 0, !!shared, bars ? JSON.stringify(bars) : ''].join('|'); }

function MakeDotMarker(sn, location, color, size, isMajor, zPriority, spread, angle, along, shared, bars, plats) {          // spread: how far the dot stretches across the lanes it stops on (px), angle: which way across they run, along: how far it reaches along them (a terminal's track ends)
    var hitPadding = isMajor ? Math.max(DOT_HIT_PADDING, size * 0.35) : DOT_HIT_PADDING;
    var w = size + (spread || 0), h = size + (along || 0);
    if (shared) { w = Math.max(w, Math.round(size * SHARED_LONG)); h = size; }
    var box = Math.max(w, h) + hitPadding * 2;
    var dotHtml = '<span class="station-dot' + (isMajor ? ' big' : '') + '" style="width:' + w + 'px;height:' + h + 'px;border-radius:' + size / 2 + 'px;' +
                  'border-width:' + DotRim(size, isMajor, shared) + 'px;border-color:' + color + ';color:' + color + '"></span>';
    var B = bars ? BarsHtml(bars, size, color, isMajor ? Math.max(1.5, Math.min(2.25, size / 5)) : 1.5) : null;
    if (B) { dotHtml = B.html; box = 2 * B.r; w = h = Math.max(size * 2, bars[0].w + size); }
    else if (plats) {          // nothing of its own to see: only where the platforms answer to the pointer
        var R = 0; plats.list.forEach(function(o) { o.px.forEach(function(q) { R = Math.max(R, Math.abs(q[0]) + o.w, Math.abs(q[1]) + o.w); }); });
        dotHtml = '<svg class="station-bars" width="' + 2 * R + '" height="' + 2 * R + '" viewBox="' + [-R, -R, 2 * R, 2 * R].join(' ') + '">' + plats.list.map(function(o) { return '<polyline points="' + o.px.join(' ') + '" stroke-width="' + o.w + '"/>'; }).join('') + '</svg>';
        box = 2 * R; w = h = 2 * R;
    }
    else if (spread || along || (shared && angle)) dotHtml = '<span style="display:flex;transform:rotate(' + angle + 'deg)">' + dotHtml + '</span>';
    var icon = L.divIcon({
        className: 'station-dot-wrap' + (B ? ' bars' + (isMajor ? ' big' : '') : plats ? ' bars plats' : ''),
        html: dotHtml,
        iconSize: [box, box],
    });

    var m = L.marker(location, {icon: icon, pane: 'stationDotPane', zIndexOffset: zPriority || 0}).addTo(LMap);
    m._dotLook = DotLook(size, color, isMajor, spread, angle, along, shared, bars, plats);
    if (plats) { m._platforms = DrawPlatforms(plats.list); m.on('remove', function() { m._platforms.forEach(function(l) { l.remove(); }); }); }
    var turn = (angle || 0) * Math.PI / 180, ax = Math.cos(turn), ay = Math.sin(turn), long = Math.max(0, w - size) / 2, deep = Math.max(0, h - size) / 2;
    m._shape = {r: size / 2, segs: B ? bars.map(function(b) { var t = b.a * Math.PI / 180, x = Math.cos(t) * b.w / 2, y = Math.sin(t) * b.w / 2; return [b.x - x, b.y - y, b.x + x, b.y + y]; }) : (deep ? [-deep, deep] : [0]).map(function(d) { return [-ax * long - ay * d, -ay * long + ax * d, ax * long - ay * d, ay * long + ax * d]; })};          // the middle lines it is drawn round, that thick
    if (plats) m._shape = {r: Math.max.apply(null, plats.list.map(function(o) { return o.w; })) / 2, segs: [].concat.apply([], plats.list.map(function(o) { return o.px.slice(1).map(function(q, i) { return o.px[i].concat(q); }); }))};
    m._dotR = Math.max(w, h) / 2;          // the dot as drawn, without its hit padding
    BindHoverTooltip(m, '', {sticky: !!plats, className: 'StationTooltip', direction: 'top', offset: [0, -10], pane: 'hoverTooltipPane'}, function(on) {
        if (on && !m._tooltipBuilt) { m.setTooltipContent(BuildStationTooltip(sn, DotLabel(sn))); m._tooltipBuilt = true; }
        SetMarkerEnlarged(m, Stations[sn], on);
    });

    m.on('click', function(e) { L.DomEvent.stopPropagation(e); ShowStationPopup(sn, 'dot'); });
    StationMarkers[sn] = m;
}

var STOP_STRETCH_ZOOM = [12, 14], STOP_ROOM_PX = 30;          // from the second zoom on every dot stretches across its lanes; from the first, only those with no other stop this near; further out, where stations crowd, they stay round
var BIG_STOP_PX = 28;                // a dot stretches across all its lanes up to this far; past that no wider than its platforms really are, so a station of a few platforms and very many lines stays a marker on them rather than a slab
function StopSpread(keys, on) {
    if (on.spread <= BIG_STOP_PX || on.own) return on.spread;
    var r = on.angle * Math.PI / 180, lo = Infinity, hi = -Infinity;
    keys.forEach(function(k) { var S = Stations[k]; if (!S || !S.Location) return; var p = LMap.latLngToContainerPoint(S.Location), a = p.x * Math.cos(r) + p.y * Math.sin(r); lo = Math.min(lo, a); hi = Math.max(hi, a); });
    return Math.min(on.spread, Math.max(BIG_STOP_PX, hi - lo || 0));
}

var STOP_REACH_M = 80;               // a stop's dot sits on (and stretches across) the tracks of the lines stopping there that pass this near it
var PLATFORM_TRACK_M = 3;            // a track this near a platform's is the platform's
var TERMINAL_REACH_M = 500;          // and reaches along over the ends of those that end this near it without passing (a terminal with concourses apart)

// The lines that stop at each platform or stop as listed (alternatives not merged): station key -> line ids
var _stopLines = null, _stopLinesReg = null;
function StopLines(k) {
    if (_stopLinesReg !== Registry) { _stopLines = {}; _stopLinesReg = Registry; (Registry || []).forEach(function(Ln) { (Ln.AllLineStations || []).forEach(function(sn) { (_stopLines[sn] || (_stopLines[sn] = [])).push(Ln.Id); }); }); }
    return _stopLines[k] || [];
}

// A stop placed on its lines as they are drawn now: the lines stopping at its platforms (keys) near ll (within reach metres; every track of each counts) give the middle of the drawn tracks, how far their lanes spread (px) and which way across they run; null when none is laid out there or they run different ways (a crossing)
var STOP_CELL_M = 400, STOP_STEP_M = 15, STOP_SNAP = [14, 15];          // how far (px, metres) a dot may move onto its line as drawn
var StopsOn = {at: null, got: new Map()}, LinesDrawnVer = 0;          // where stops were found on the lines, kept until the lines are drawn anew (LinesDrawnVer) or others are shown
function StopOnLines(keys, ll, reach, way) {
    if (!LMap || !GlowLayoutFits()) return null;
    var at = [LinesDrawnVer, LMap.getZoom(), InterlineMode, GlowMode].join('|'); if (StopsOn.at !== at || StopsOn.layout !== GlowLayout) StopsOn = {at: at, layout: GlowLayout, got: new Map()};
    var key = [keys.join('~'), ll, reach, way || '', keys.map(function(k) { return Array.from(StopLines(k), function(id) { var l = LineLayers[id]; return l && LMap.hasLayer(l) ? l.options.weight : '-'; }).join(); }).join(';')].join('|'), was = StopsOn.got.get(key);
    if (was === undefined) StopsOn.got.set(key, was = FindStopOnLines(keys, ll, reach, way));
    return was && Object.assign({}, was);
}

var STOP_ROW = 1 << 20;          // more cells than any row of them has
function CellsOf(p) {          // the points of a layout part cell by cell, kept as runs [from, to, ...], worked out once
    if (p._cells) return p._cells;
    p._cells = new Map();
    for (var k = 0, was = NaN; k < p.n; k++) {
        var key = Math.floor(p.x[k] / STOP_CELL_M) * STOP_ROW + Math.floor(p.y[k] / STOP_CELL_M);
        if (key !== was) { var runs = p._cells.get(key); if (!runs) p._cells.set(key, runs = []); runs.push(k, k); was = key; }
        else runs[runs.length - 1] = k;
    }

    return p._cells;
}

function LongestStep(p) {
    if (p._step === undefined) { p._step = 0; for (var i = 1; i < p.n; i++) if (!p.brk[i - 1]) p._step = Math.max(p._step, Math.hypot(p.x[i] - p.x[i - 1], p.y[i] - p.y[i - 1])); }
    return p._step;
}

// Whether a layout part goes within BOTH_M of a spot, heading the same way (or straight back). Asked for spot after spot along a line, so it looks where it last found one first
function PassesBy(P, x, y, dx, dy) {
    var X = P.x, Y = P.y, on = function(i) {
        if (i < 0 || i + 1 >= P.n || P.brk[i]) return false;
        var ox = x - X[i], oy = y - Y[i], vx = X[i + 1] - X[i], vy = Y[i + 1] - Y[i];
        if (Math.abs(ox) > Math.abs(vx) + BOTH_M || Math.abs(oy) > Math.abs(vy) + BOTH_M) return false;          // nowhere near
        var l = Math.hypot(vx, vy); if (!l || Math.abs(vx * dx + vy * dy) < 0.9 * l) return false;
        var f = Math.max(0, Math.min(1, (ox * vx + oy * vy) / (l * l)));
        return Math.hypot(vx * f - ox, vy * f - oy) < BOTH_M;
    };
    var h = P._by; if (h !== undefined) for (var t = -1; t <= 1; t++) if (on(h + t)) { P._by = h + t; return true; }
    var cells = CellsOf(P), out = Math.min(STOP_CELL_M, LongestStep(P) + BOTH_M);          // no step of it starts or ends further off than this and still comes by
    for (var i = Math.floor((x - out) / STOP_CELL_M), i1 = Math.floor((x + out) / STOP_CELL_M), j0 = Math.floor((y - out) / STOP_CELL_M), j1 = Math.floor((y + out) / STOP_CELL_M); i <= i1; i++) for (var j = j0; j <= j1; j++) {
        var list = cells.get(i * STOP_ROW + j); if (!list) continue;
        for (var r = 0; r < list.length; r += 2) for (var q = list[r] - 1; q <= list[r + 1]; q++) if (on(q)) { P._by = q; return true; }
    }

    return false;
}

function PointsAround(p, c, fn) {          // fn(each point of a layout part in the cells round c)
    var cx = Math.floor(c.x / STOP_CELL_M), cy = Math.floor(c.y / STOP_CELL_M);
    var cells = CellsOf(p);
    for (var i = -1; i <= 1; i++) for (var j = -1; j <= 1; j++) {
        var list = cells.get((cx + i) * STOP_ROW + cy + j); if (!list) continue;
        for (var r = 0; r < list.length; r += 2) for (var q = list[r]; q <= list[r + 1]; q++) fn(q);
    }
}

var RING_RUN = 32;
function RingBoxes(r) {          // the box round every RING_RUN steps of a line as drawn, so those nowhere near are passed over at once
    if (r._boxes) return r._boxes;
    var B = r._boxes = new Float64Array(4 * Math.ceil(r.length / RING_RUN));
    for (var h = 0; h < B.length; h += 4) {
        var i = h / 4 * RING_RUN, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (var j = i; j <= Math.min(r.length - 1, i + RING_RUN); j++) { var q = r[j]; if (q.x < x0) x0 = q.x; if (q.y < y0) y0 = q.y; if (q.x > x1) x1 = q.x; if (q.y > y1) y1 = q.y; }
        B[h] = x0; B[h + 1] = y0; B[h + 2] = x1; B[h + 3] = y1;
    }
    return B;
}

function FindStopOnLines(keys, ll, reach, way) {          // way: only the tracks running this way, [east, north]
    var ids = new Set(); keys.forEach(function(k) { StopLines(k).forEach(function(id) { ids.add(id); }); });
    var c = L.CRS.EPSG3857.project(L.latLng(ll)), R = reach / Math.cos(ll[0] * Math.PI / 180), z = LMap.getZoom(), hits = [], ends = [];
    ids.forEach(function(id) {
        var parts = GlowLayout.lines.get(id), Ly = LineLayers[id]; if (!parts || !Ly || !LMap.hasLayer(Ly)) return;
        var at = null;
        parts.forEach(function(p) {
            if (!p) return;
            var bk = -1, bf = 0, bd = R;          // the nearest spot on the track itself, bf of the way from point bk to the next: the points can be far apart
            var near = function(k) {
                var vx = p.x[k + 1] - p.x[k], vy = p.y[k + 1] - p.y[k], l2 = vx * vx + vy * vy, f = l2 ? Math.max(0, Math.min(1, ((c.x - p.x[k]) * vx + (c.y - p.y[k]) * vy) / l2)) : 0, d = Math.hypot(p.x[k] + vx * f - c.x, p.y[k] + vy * f - c.y);
                if (d < bd) { bd = d; bk = k; bf = f; }
            };
            PointsAround(p, c, function(k) { if (k) near(k - 1); if (k + 1 < p.n) near(k); });
            if (bk < 0) return;
            at = at || PlacerNow(z, Ly.options.weight, Ly._glowId);
            var vx = p.x[bk + 1] - p.x[bk], vy = p.y[bk + 1] - p.y[bk], l = Math.hypot(vx, vy), own1 = l > STOP_STEP_M && bf > 0 && bf < 1, k = bf < 0.5 ? bk : bk + 1;
            hits.push({p: p, k: k, k0: bk, f: bf, dx: own1 ? vx / l : p.dx[k], dy: own1 ? vy / l : p.dy[k], d: bd, at: at, ly: Ly, id: id});
        });

        if (!at) parts.forEach(function(p) {          // a line that ends near the stop without passing it (a terminal's tracks end at its concourses): the dot reaches over where it ends
            if (p) [0, p.n - 1].forEach(function(k) { var d = Math.hypot(p.x[k] - c.x, p.y[k] - c.y); if (d < TERMINAL_REACH_M / Math.cos(ll[0] * Math.PI / 180)) ends.push({p: p, k: k, k0: k, f: 0, dx: p.dx[k], dy: p.dy[k], d: d, at: PlacerNow(z, Ly.options.weight, Ly._glowId)}); });
        });
    });

    hits = hits.concat(ends);
    if (way) hits = hits.filter(function(h) { return Math.abs(h.dx * way[0] + h.dy * way[1]) > 0.93; });
    if (!hits.length) return null;
    var dx = hits[0].dx, dy = hits[0].dy, lo = Infinity, hi = -Infinity, alo = 0, ahi = 0;
    for (var i = 0; i < hits.length; i++) if (Math.abs(hits[i].dx * dx + hits[i].dy * dy) < (ends.length ? 0.7 : 0.9)) return null;
    hits.forEach(function(h) {
        var q = h.at.on(h.p, h.k0, h.f);
        var a = -(q[0] - c.x) * dy + (q[1] - c.y) * dx; lo = Math.min(lo, a); hi = Math.max(hi, a);
        if (ends.length) { var b = (q[0] - c.x) * dx + (q[1] - c.y) * dy; alo = Math.min(alo, b); ahi = Math.max(ahi, b); }
    });
    var mpp = 2 * Math.PI * 6378137 / (256 * Math.pow(2, z)), own = false, turn = null;
    if (!ends.length && (hi - lo) / mpp > BIG_STOP_PX) {          // a big station: from the first to the last of its own platforms' tracks as drawn, not the tracks that only pass by
        var sides = []; keys.forEach(function(k) { var s = Stations[k]; if (s && s.Location) { var e = L.CRS.EPSG3857.project(L.latLng(s.Location)); sides.push(-(e.x - c.x) * dy + (e.y - c.y) * dx); } });
        var nlo = Infinity, nhi = -Infinity, tol = PLATFORM_TRACK_M / Math.cos(ll[0] * Math.PI / 180);
        hits.forEach(function(h) {          // one path can run through on several of its tracks: at each, where it is nearest
            var by = sides.map(function() { return [R, -1]; });
            PointsAround(h.p, c, function(k) {
                var ex = h.p.x[k] - c.x, ey = h.p.y[k] - c.y, b = -ex * dy + ey * dx, d = Math.abs(ex * dx + ey * dy);
                sides.forEach(function(s, n) { if (Math.abs(s - b) < tol && d < by[n][0]) by[n] = [d, k]; });
            });
            by.forEach(function(v) { if (v[1] < 0) return; var q = h.at(h.p, v[1]), a = -(q[0] - c.x) * dy + (q[1] - c.y) * dx; nlo = Math.min(nlo, a); nhi = Math.max(nhi, a); });
        });
        if (nhi >= nlo) { lo = nlo; hi = nhi; own = true; }
    }

    if (!ends.length && !own) {          // the layout's points can be far apart, and corners are rounded as they are drawn: onto the strokes themselves, where they cross the stop
        var o = LMap.getPixelOrigin(), P0 = [(c.x / mpp + 128 * Math.pow(2, z)) - o.x, (128 * Math.pow(2, z) - c.y / mpp) - o.y], nx = -dy, ny = -dx, win = Math.max(STOP_SNAP[0], STOP_SNAP[1] / mpp), at = [[lo / mpp, win, null, 0], [hi / mpp, win, null, 0]], far = Math.max(Math.abs(lo), Math.abs(hi)) / mpp + win + 1;          // no crossing further off counts
        hits.forEach(function(h) {
            var Ly = h.ly; if (!Ly._rings || Ly._ringsAt !== z + '|' + InterlineMode + '|' + GlowLayout.routes) return;
            Ly._rings.forEach(function(r) {
                for (var i = 0, B = RingBoxes(r); i + 1 < r.length; i++) {
                    if (i % RING_RUN === 0) { var b4 = i / RING_RUN * 4; if (B[b4] > P0[0] + far || B[b4 + 1] > P0[1] + far || B[b4 + 2] < P0[0] - far || B[b4 + 3] < P0[1] - far) { i += RING_RUN - 1; continue; } }
                    var ax = r[i].x - P0[0], ay = r[i].y - P0[1], bx = r[i + 1].x - P0[0], by = r[i + 1].y - P0[1], u = ax * ny - ay * nx, v = bx * ny - by * nx; if (u * v > 0 || u === v) continue;
                    var t = u / (u - v), s = (ax + (bx - ax) * t) * nx + (ay + (by - ay) * t) * ny;
                    at.forEach(function(e) { var d = Math.abs(s - e[0]); if (d < e[1]) { e[1] = d; e[2] = s; e[3] = Math.atan2(by - ay, bx - ax); } });
                }
            });
        });
        if (at[0][2] !== null && at[1][2] !== null) { lo = at[0][2] * mpp; hi = at[1][2] * mpp; if (hi - lo < 3 * mpp) { var e = [Math.cos(at[0][3]), -Math.sin(at[0][3])]; if (e[0] * dx + e[1] * dy < 0) e = [-e[0], -e[1]]; turn = Math.atan2(-e[0], -e[1]) * 180 / Math.PI; } }
    }

    var m = (lo + hi) / 2, f = (alo + ahi) / 2, q = L.CRS.EPSG3857.unproject(L.point(c.x - dy * m + dx * f, c.y + dx * m + dy * f));
    return {ll: [q.lat, q.lng], spread: (hi - lo) / mpp, own: own, along: (ahi - alo) / mpp, angle: turn === null ? Math.atan2(-dx, -dy) * 180 / Math.PI : turn};          // along: how far it reaches along the tracks over a terminal's track ends; angle: the way across the lanes on screen
}

// Platforms one stop may use (a pattern's Alt list): station key -> every platform of its group
var _altGroups = null, _altGroupsRegistry = null;
function AltGroupMembers(sn) {
    if (_altGroups === null || _altGroupsRegistry !== Registry) {
        _altGroups = {}; _altGroupsRegistry = Registry; var byBase = {};
        (Registry || []).forEach(function(Ln) {
            (Ln.Patterns || []).forEach(function(P) {
                (P.Alt || []).forEach(function(g) {
                    var all = new Set(g);
                    g.forEach(function(k) { (_altGroups[k] || []).forEach(function(m) { all.add(m); }); });
                    var arr = Array.from(all);
                    arr.forEach(function(k) { _altGroups[k] = arr; });
                });
            });

            // Detailed map: all platforms a line stops at are one group, merged when zoomed out
            if (LineDetail === 'detailed') {
                (Ln.AllLineStations || []).forEach(function(k) {
                    if (k.indexOf(' {') === -1) return;
                    var b = StationGroupBase(k), grp = byBase[b] || (byBase[b] = []);
                    if (grp.indexOf(k) === -1) grp.push(k);
                });
            }
        });

        Object.keys(byBase).forEach(function(b) {
            var grp = byBase[b]; if (grp.length < 2) return;
            var all = new Set(grp);
            grp.forEach(function(k) { (_altGroups[k] || []).forEach(function(m) { all.add(m); }); });
            var arr = Array.from(all);
            arr.forEach(function(k) { _altGroups[k] = arr; });
        });
    }

    return _altGroups[sn] || null;
}

// With a line selected, a stop's alternative platforms still merge into one dot where they would overlap
function MergeAltDots(wanted) {
    var done = {};
    Object.keys(wanted).forEach(function(sn) {
        var grp = AltGroupMembers(sn);
        if (!grp || done[grp[0]]) return;
        done[grp[0]] = true;
        var mem = grp.filter(function(k) { return wanted[k]; });
        if (mem.length < 2) return;
        var anchor = mem.reduce(function(best, k) { return (wanted[k].size || 0) > (wanted[best].size || 0) ? k : best; }, mem[0]), w = wanted[anchor];
        mem.forEach(function(k) { delete wanted[k]; });
        wanted[anchor] = {location: MeanLocation(mem.map(function(k) { return Stations[k].Location; })), color: w.color, size: w.size, major: w.major, zPriority: w.zPriority, mergedWith: mem};
    });
}

// A multi-platform station's dot sits in their middle, snapped onto the nearest platform when the middle is off the track (side-by-side tracks keep the middle)
var PLATFORM_SNAP_M = 20;
function SnapToPlatforms(p, keys) {
    var best = null, kx = Math.cos(p[0] * Math.PI / 180);
    keys.forEach(function(k) {
        var S = Stations[k], sp = S && S.Span;
        if (!sp) return;
        for (var i = 0; i + 1 < sp.length; i++) {
            var a = sp[i], b = sp[i + 1], ax = (a[1] - p[1]) * kx, ay = a[0] - p[0], dx = (b[1] - a[1]) * kx, dy = b[0] - a[0], L2 = dx * dx + dy * dy;
            var t = L2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2)) : 0, d = Math.hypot(ax + t * dx, ay + t * dy);
            if (!best || d < best.d) best = {d: d, p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]};
        }
    });

    return best && best.d * 111320 > PLATFORM_SNAP_M ? best.p : p;
}

// An airport is a station with 'Airport': 'True' in the map data (the older 'Type': 'Airport' still counts).
function AirportMark(keys) { return keys.some(function(k) { return IsAirport(Stations[k]); }) ? '&nbsp;' + Ico('plane', 23) : ''; }          // after a station's name on a place's card
function NameWithPlane(name, plane) { return plane ? EscapeHtml(name).replace(/\S+$/, function(w) { return '<span class="NoWrap">' + w + plane + '</span>'; }) : EscapeHtml(name); }          // the plane never on a line of its own
var PLANE_ICON_HTML = ' <span class="PlaneIcon">' + Ico('plane', 13) + '</span>';
function IsAirport(S) { return !!S && (String(S.Airport).toLowerCase() === 'true' || S.Airport === true || S.Type === 'Airport'); }

function MeanLocation(locs) {
    return [locs.reduce(function(a, l) { return a + l[0]; }, 0) / locs.length, locs.reduce(function(a, l) { return a + l[1]; }, 0) / locs.length];
}

var STATION_PARTS_ZOOM = 15, STATION_PART_M = 120;
function CollapseStationGroups(candidates) {
    var byBase = {};
    candidates.forEach(function(c) { (byBase[StationGroupBase(c.sn)] || (byBase[StationGroupBase(c.sn)] = [])).push(c); });
    if (LineDetail === 'detailed' && LMap.getZoom() >= STATION_PARTS_ZOOM) Object.keys(byBase).forEach(function(base) {          // zoomed in, a station's halls well apart each keep a marker
        var parts = [];
        byBase[base].forEach(function(c) { var P = parts.find(function(p) { return p.some(function(o) { return TripDist(o.location, c.location) < STATION_PART_M; }); }); if (P) P.push(c); else parts.push([c]); });
        if (parts.length > 1) { delete byBase[base]; parts.forEach(function(p, i) { byBase[base + '|' + i] = p; }); }
    });

    return CollapseByBase(byBase);
}

// Zoomed out, a main station's name stands for that of the local stop beside it too, where the two share it: the stop keeps its dot (Salt Lake Rio Grande Depot and the light rail's Rio Grande)
var SUBSUME_M = 400, SUBSUME_PX = 45;
function SharesName(big, small) {          // a part of the small one's name, two words or more, stands within the big one's
    var words = function(s) { return ' ' + s.toLowerCase().replace(/[^a-z0-9\u00c0-\u024f]+/g, ' ').trim() + ' '; }, b = words(big);
    return words(big).length > words(small.split('/')[0]).length && small.split('/').some(function(s) { var w = words(s); return w.trim().indexOf(' ') !== -1 && b.indexOf(w) !== -1; });
}

function SubsumeStations(cands) {
    var name = function(c) { return StationGroupLabel(StationGroupBase(c.sn)); }, bigs = cands.filter(function(c) { return c.major && NameLook(StationGroupBase(c.sn), true) === 0; });
    if (!bigs.length) return cands;
    var at = new Map(bigs.map(function(b) { return [b, LMap.latLngToContainerPoint(b.location)]; }));
    cands.forEach(function(c) {
        c.unnamed = bigs.some(function(b) {
            if (b === c || Math.abs(b.location[0] - c.location[0]) > 0.004 || StationGroupBase(b.sn) === StationGroupBase(c.sn) || TripDist(b.location, c.location) > SUBSUME_M) return false;
            return at.get(b).distanceTo(LMap.latLngToContainerPoint(c.location)) < SUBSUME_PX && SharesName(name(b), name(c));
        });
    });
    return cands;
}

// Several candidate dots as one: the busiest member speaks for them, placed by place(anchor)
function MergedCandidate(ms, place) {
    var anchor = ms.reduce(function(best, m) { return m.importance > best.importance ? m : best; }, ms[0]);
    return {
        sn: anchor.sn, location: place(anchor), color: anchor.color,
        size: Math.max.apply(null, ms.map(function(m) { return m.size; })),
        major: ms.some(function(m) { return m.major; }),
        importance: Math.max.apply(null, ms.map(function(m) { return m.importance; })),
        zPriority: Math.max.apply(null, ms.map(function(m) { return m.zPriority || 0; })),
        mergedWith: ms.map(function(m) { return m.sn; }),
    };
}

function CollapseByBase(byBase) {
    return Object.keys(byBase).map(function(base) {
        var ms = byBase[base];
        if (ms.length === 1) return ms[0];
        return MergedCandidate(ms, function(anchor) {          // the platforms of one detailed station: one dot, in the middle of them
            return AltGroupMembers(anchor.sn) ? SnapToPlatforms(MeanLocation(ms.map(function(m) { return m.location; })), ms.map(function(m) { return m.sn; })) : anchor.location;
        });
    });
}

// Dots that would overlap on screen become one; biggest first, each joining the earliest cluster it overlaps (found through a screen grid)
function MergeOverlappingCandidates(candidates) {
    if (candidates.length < 2) return candidates;
    var order = candidates.map(function(_, i) { return i; }).sort(function(a, b) { return candidates[b].size - candidates[a].size; });
    var cell = Math.max(1, candidates[order[0]].size * MERGE_OVERLAP_RATIO), clusters = [], grid = {};
    order.forEach(function(i) {
        var c = candidates[i], p = LMap.latLngToContainerPoint(c.location), r = c.size / 2;
        var gx = Math.floor(p.x / cell), gy = Math.floor(p.y / cell), target = -1;
        for (var dx = -1; dx <= 1; dx++)
            for (var dy = -1; dy <= 1; dy++) (grid[(gx + dx) + ',' + (gy + dy)] || []).forEach(function(k) {
                var cl = clusters[k];
                if ((target === -1 || k < target) && Math.hypot(p.x - cl.point.x, p.y - cl.point.y) <= (cl.radius + r) * MERGE_OVERLAP_RATIO) target = k;
            });

        if (target !== -1) { clusters[target].members.push(c); return; }
        (grid[gx + ',' + gy] || (grid[gx + ',' + gy] = [])).push(clusters.length);
        clusters.push({point: p, radius: r, members: [c]});
    });

    return clusters.map(function(cl) {
        if (cl.members.length === 1) return cl.members[0];
        return MergedCandidate(cl.members, function(anchor) {          // all one stop's platforms: one dot, in the middle of them
            var g0 = AltGroupMembers(anchor.sn);
            return g0 && cl.members.every(function(m) { return g0.indexOf(m.sn) !== -1; }) ? MeanLocation(cl.members.map(function(m) { return m.location; })) : anchor.location;
        });
    });
}

var _dotsDue = false, DotsSoon = Debounce(RefreshStationDots, 120);          // due: the line tags wait for the stops, so they are placed once
function ScheduleStationDots() { _dotsDue = true; DotsSoon(); }

var _linesByStationCache = null;
var _linesByStationCacheRegistry = null;
var _linesByStationCacheModesKey = null;

function GetLinesByStation() {
    var modesKey = LinesOffKey() + '|' + LineDetail + '|' + TravelHide;
    if (_linesByStationCache && _linesByStationCacheRegistry === Registry && _linesByStationCacheModesKey === modesKey) return _linesByStationCache;
    var linesByStation = {};
    Registry.forEach(function(Ln) {
        if (TravelHide || LineSwitchedOff(Ln)) return;
        Ln.AllLineStations.forEach(function(sn) {
            var entry = linesByStation[sn] || (linesByStation[sn] = {lines: new Set(), modes: new Set()});
            entry.lines.add(Ln.Id);
            entry.modes.add(Ln.ModeId);
        });
    });

    Object.keys(linesByStation).forEach(function(sn) {            // a stop's alternative platforms look the same: each counts the lines / modes of them all
        var grp = AltGroupMembers(sn); if (!grp) return;
        var lines = new Set(), modes = new Set();
        grp.forEach(function(k) { var e = linesByStation[k]; if (e) { e.lines.forEach(function(x) { lines.add(x); }); e.modes.forEach(function(x) { modes.add(x); }); } });
        linesByStation[sn] = {lines: lines, modes: modes};
    });

    _linesByStationCache = linesByStation;
    _linesByStationCacheRegistry = Registry;
    _linesByStationCacheModesKey = modesKey;
    return linesByStation;
}

// Alternative platforms of a stop look alike: major if any of them is. Not those of a station where only some platforms are: each counts for itself
function StopIsMajor(sn) {
    var grp = AltGroupMembers(sn);
    return !!(Stations[sn] || {}).Major || (!!grp && !grp.some(function(k) { return (Stations[k] || {}).StationMajor !== undefined; }) && grp.some(function(k) { return !!(Stations[k] || {}).Major; }));
}

// Whether its dot is a major one among the whole network's: as the station is as a whole, or, where its halls are drawn apart, as this one's platforms are. (With a line picked, its own platforms decide: StopIsMajor)
function DotIsMajor(sn) {
    var s = Stations[sn] || {}, base = StationGroupBase(sn); if (s.StationMajor === undefined && !StationGroupMembers(base).some(function(k) { return (Stations[k] || {}).StationMajor !== undefined; })) return StopIsMajor(sn);
    if (LineDetail === 'detailed' && LMap.getZoom() >= STATION_PARTS_ZOOM && s.Location && !StationGroupMembers(base).some(function(k) { var o = Stations[k]; return o && o.Location && !o.Major !== !s.Major && TripDist(o.Location, s.Location) < STATION_PART_M; })) return StopIsMajor(sn);
    return s.StationMajor !== undefined ? s.StationMajor : !!s.Major;
}

function RefreshStationDots() {
    if (!GlowLate) _dotsDue = false;
    MapLabels();
    if (!LMap || CurrentStationPopup === '__destination__') return;
    if (GlowLate) { GlowLate.dots = true; return; }          // they go on the lines, once those are

    var Focus = FocusedLine();
    var wanted = {};

    if (CurrentStationPopup) {
        var GroupKeys = SelectedStationGroup.length ? SelectedStationGroup : [CurrentStationPopup];
        var picked = [], by = GetLinesByStation();
        GroupKeys.forEach(function(sn) {
            var s = Stations[sn] || AllNodes[sn], e = by[sn], major = !!s && DotIsMajor(sn);
            if (s && s.Location) picked.push({sn: sn, location: s.Location, color: NEUTRAL_DOT_COLOR, size: e ? GetStationVisual(e.modes, major, e.lines.size).px : DotPx(DOT_SIZE), major: major, importance: e ? e.lines.size : 0, zPriority: major ? 1000 : 0});
        });
        MergeOverlappingCandidates(CollapseStationGroups(picked)).forEach(function(c) { wanted[c.sn] = c; });
    } else if (Focus) {
        Focus.AllLineStations.forEach(function(sn) {
            var s = Stations[sn];
            var majF = StopIsMajor(sn);
            if (s) wanted[sn] = {
                location: s.Location,
                color: Focus.Color,
                size: DotPx(FocusDotPx(Focus.ModeId, majF) * FOCUS_SCALE, majF),
                major: majF,
                zPriority: majF ? 1000 : 0,
            };
        });

        MergeAltDots(wanted);
    } else if (!StationDotsHidden) {
        var zoom = LMap.getZoom(), bounds = LMap.getBounds().pad(zoom >= PLATS_ZOOM[0] ? 1 : 0.25);          // platforms reach far from their station's middle on screen
        var linesByStation = GetLinesByStation(), alone = zoom < MinorsFrom();

        var candidates = [];
        Object.keys(linesByStation).forEach(function(sn) {
            var s = Stations[sn];
            if (!s || !s.Location || !bounds.contains(s.Location)) return;
            var entry = linesByStation[sn];
            var isMajorA = DotIsMajor(sn);
            var visual = GetStationVisual(entry.modes, isMajorA, entry.lines.size);
            if (zoom < visual.revealZoom) return;
            if (alone) visual.px = MAJOR_ALONE_PX;
            // z-priority is driven directly by rendered size, so the biggest dots always win hover/click over smaller ones near them
            var importance = (isMajorA ? 1000000 : 0) + visual.px * 1000 + entry.lines.size;
            candidates.push({sn: sn, location: s.Location, color: NEUTRAL_DOT_COLOR, size: visual.px, importance: importance, major: isMajorA, zPriority: visual.px * 1000 + importance});
        });

        if (candidates.length > MAX_IDLE_STATION_MARKERS) {
            candidates.sort(function(a, b) { return b.importance - a.importance || a.sn.localeCompare(b.sn); });
            candidates = candidates.slice(0, MAX_IDLE_STATION_MARKERS);
        }

        candidates = MergeOverlappingCandidates(SubsumeStations(CollapseStationGroups(candidates)));
        candidates.forEach(function(c) {
            wanted[c.sn] = {location: c.location, color: c.color, size: c.size, major: c.major, zPriority: c.zPriority, mergedWith: c.mergedWith, unnamed: c.unnamed};
        });
    }

    ShownStops = Object.keys(wanted); UnnamedStops = new Set(ShownStops.filter(function(sn) { return wanted[sn].unnamed; })); ScheduleStationNames();          // web/tools.js names them

    var zNow = LMap.getZoom(), spots = zNow >= STOP_STRETCH_ZOOM[0] && zNow < STOP_STRETCH_ZOOM[1] ? Object.keys(wanted).map(function(sn) { var p = LMap.latLngToContainerPoint(wanted[sn].location); p.sn = sn; return p; }) : null, packed = new Set();
    if (spots) spots.sort(function(a, b) { return a.x - b.x; }).forEach(function(p, i) { for (var j = i + 1; j < spots.length && spots[j].x - p.x < STOP_ROOM_PX; j++) if (p.distanceTo(spots[j]) < STOP_ROOM_PX) { packed.add(p.sn); packed.add(spots[j].sn); } });
    Object.keys(wanted).forEach(function(sn) {          // each dot on the lines stopping there as drawn now, stretched across their lanes and tracks
        var w = wanted[sn], on = StopOnLines(w.mergedWith || [sn], w.location, STOP_REACH_M);
        if (on) { w.location = on.ll; w.spread = zNow >= STOP_STRETCH_ZOOM[0] && !packed.has(sn) ? Math.round(StopSpread(w.mergedWith || [sn], on)) : 0; w.along = Math.round(Math.min(on.along, w.size * 1.5)); w.angle = Math.round(on.angle); }          // a terminal still reaches over its track ends
        w.spread = on && on.own ? w.spread : Math.min(w.spread || 0, LMap.getZoom() >= BARS_ZOOM ? 2 * STOP_SPREAD_PX : STOP_SPREAD_PX);          // a big station's reaches over all of its own tracks
        w.plats = PlatformsAt(w.mergedWith || [sn], w.location); if (w.plats) w.location = w.plats.ll;
        w.bars = on || w.plats ? null : StationBars(w.mergedWith || [sn], w.location, w.size);
        w.shared = !Focus && LMap.getZoom() >= ROADS_ZOOM && SharedStation(sn, LMap.getZoom() < STATION_PARTS_ZOOM ? StationGroupMembers(sn) : (w.mergedWith || [sn]).filter(function(k) { return StationGroupBase(k) === StationGroupBase(sn); }));
    });

    Object.keys(StationMarkers).forEach(function(sn) {
        if (!wanted[sn]) { LMap.removeLayer(StationMarkers[sn]); delete StationMarkers[sn]; }
    });

    Object.keys(wanted).forEach(function(sn) {
        var w = wanted[sn], ex = StationMarkers[sn];
        if (ex && ex._dotLook !== DotLook(w.size, w.color, w.major, w.spread, w.angle, w.along, w.shared, w.bars, w.plats)) { LMap.removeLayer(ex); delete StationMarkers[sn]; }          // a dot drawn for another view (size, colour, stretch) is drawn again

        if (!StationMarkers[sn]) MakeDotMarker(sn, w.location, w.color, w.size, w.major, w.zPriority, w.spread, w.angle, w.along, w.shared, w.bars, w.plats);
        else {
            if (StationMarkers[sn].setZIndexOffset) StationMarkers[sn].setZIndexOffset(wanted[sn].zPriority);
            var cur = StationMarkers[sn].getLatLng && StationMarkers[sn].getLatLng(), wl = wanted[sn].location;
            if (cur && (Math.abs(cur.lat - wl[0]) > 1e-9 || Math.abs(cur.lng - wl[1]) > 1e-9)) StationMarkers[sn].setLatLng(wl);       // a merged dot sits between its platforms
        }
    });

    Object.keys(wanted).forEach(function(sn) { if (StationMarkers[sn]) StationMarkers[sn]._members = wanted[sn].mergedWith || [sn]; });
    if (HoverLine) ShowHoverStations(HoverLine);
    ScheduleLineBadges();          // the line tags keep clear of the stops as now drawn
}

var ListOpened = false;          // picking a line opened its groups in the sidebar: they close again when it is let go
function SelectLine(I) {
    if (Measure.on || (Roam && !Travel.free)) return;
    var LineEntry = Registry.find(X => X.Id === I);
    if (!LineEntry) return;
    if (LineOff(LineEntry)) return;
    if (SelectedId === I) {
        SelectedId = null;
        Reset();
        return;
    }

    SelectedId = I; ListOpened = true; ClearLineHover();
    var hold = _laneHold = {due: false}, drawn;
    try {
        if (CurrentStationPopup) CloseStationPopup();
        Visuals(I);
    } finally { _laneHold = null; drawn = LinesDrawnVer; }

    UpdateHeader(I);
    document.querySelectorAll('[id^="Details_"]').forEach(D => D.innerHTML = "");
    RenderDetails(I);

    // Selecting a line from the map opens the sidebar so its diagram is visible
    var sidebar = document.getElementById('Sidebar');
    if (IsPhone()) SetSheet('half');                                  // phones: the map above, the line's stops below
    else if (sidebar && sidebar.classList.contains('collapsed')) SetSidebarCollapsed(false);

    var detailsEl = document.getElementById('Details_' + I);
    if (detailsEl) {
        // Open the line's operator and mode groups so scrollIntoView can reach its diagram
        var opGroup = detailsEl.closest('.OpGroupBox');
        if (opGroup) opGroup.open = true;
        var modeGroup = detailsEl.closest('.GroupBox');
        if (modeGroup) modeGroup.open = true;
        detailsEl.scrollIntoView({behavior: 'smooth', block: 'nearest'});
    }

    var Ly = LineLayers[I];
    if (Ly) {
        var LyBounds = LineBoundsFor(I, Ly);
        if (LyBounds.isValid()) LMap.fitBounds(LyBounds, Object.assign(LineFitPadding(), {animate: true, duration: 1.2}));
    }

    if (hold.due && LinesDrawnVer === drawn) RedrawGlowLines();          // the map glides there, or was there already: not drawn yet
    RefreshStationDots();
}

function ToggleMode(ModeId) {
    if (DisabledModes.has(ModeId)) {
        DisabledModes.delete(ModeId);
    } else {
        var VisibleModeIds = Object.keys(Modes).filter(M => !DisabledModes.has(M));
        if (VisibleModeIds.length <= 1) return;
        DisabledModes.add(ModeId);
    }

    if (SelectedId) {
        var SelLine = Registry.find(L => L.Id === SelectedId);
        if (SelLine && LineSwitchedOff(SelLine)) SelectedId = null;
    }

    SyncGroupSwitches();
    Reset();
    RefreshStationListings();
    SyncLinesMasterSwitch();
}

// The sidebar's Lines switch: every mode off, or every mode back on if all are off
function ToggleAllLines() {
    var anyOn = Registry.some(function(L) { return !LineSwitchedOff(L); });
    DisabledOperators.clear(); Object.keys(Modes).forEach(function(m) { if (anyOn) DisabledModes.add(m); else DisabledModes.delete(m); });
    if (SelectedId && anyOn) SelectedId = null;
    SyncGroupSwitches();
    Reset();
    RefreshStationListings();
    SyncLinesMasterSwitch();
}

// An operator's switch in the Lines list grouped by operator: all its lines off, or back on
function ToggleOperator(i) {
    var op = GroupOperators[i]; if (op === undefined) return;
    if (DisabledOperators.has(op)) DisabledOperators.delete(op);
    else { if (!Registry.some(function(L) { return L.Operator !== op && !LineSwitchedOff(L); })) return; DisabledOperators.add(op); }
    if (SelectedId) { var SelLine = Registry.find(L => L.Id === SelectedId); if (SelLine && LineSwitchedOff(SelLine)) SelectedId = null; }
    SyncGroupSwitches();
    Reset();
    RefreshStationListings();
    SyncLinesMasterSwitch();
}

// Each group's switch in the Lines list as its mode or operator now is
function SyncGroupSwitches() {
    document.querySelectorAll('.GroupBox[data-mode-group], .GroupBox[data-op-group]').forEach(function(box) {
        var m = box.getAttribute('data-mode-group'), o = box.getAttribute('data-op-group'), off = m !== null ? DisabledModes.has(m) : DisabledOperators.has(GroupOperators[o]), name = m !== null ? Modes[m].Name : GroupOperators[o];
        box.classList.toggle('mode-group-off', off);
        var sw = box.querySelector('.ModeEye');
        if (sw) { sw.classList.toggle('active', !off); sw.title = (off ? 'Show ' : 'Hide ') + name; sw.setAttribute('aria-checked', String(!off)); }
    });
}

function SyncLinesMasterSwitch() {
    var btn = document.getElementById('LinesToggleButton');
    if (!btn) return;
    var anyOn = Registry.some(function(L) { return !LineSwitchedOff(L); });
    btn.classList.toggle('active', anyOn);
    btn.title = anyOn ? 'Hide all lines' : 'Show all lines';
}

// Everything that counts or lists stations follows the mode switches.
function RefreshStationListings() {
    var stationBadge = document.getElementById('StationCountBadge');
    if (stationBadge) stationBadge.textContent = BuildAllStationGroups('').length.toLocaleString();
    RenderStationsPreview();
    var filterInput = document.getElementById('StationBrowseFilterInput');
    if (IsModalOpen('StationBrowse')) RenderStationBrowseModal(filterInput ? filterInput.value : '');
    var omni = document.getElementById('SearchInput');
    if (omni && omni.value.trim()) RenderOmniResults();
    var routeInput = document.getElementById('RouteBrowseFilterInput');
    if (IsModalOpen('RouteBrowse')) RenderRouteBrowseModal(routeInput ? routeInput.value : '');
}

function Reset() {
    SelectedId = null;
    SelectedStationKey = null;
    SelectedStationGroup = [];
    UpdateHeader(null);
    ClearStationMarkers();
    document.querySelectorAll('[id^="Details_"]').forEach(D => D.innerHTML = "");
    if (ListOpened) {
        ListOpened = false;
        if (!(document.getElementById('LineFilterInput') || {}).value) document.querySelectorAll('#ListContainer details[open]').forEach(function(d) { d.open = false; });
    }

    ForEachVisibleLine(function(L, Ly) {
        SetLayerStyle(Ly, {color: L.Color, weight: L.Weight, opacity: 1.0});
        if (Ly.setZIndex) Ly.setZIndex(L.ZIndex);
    });

    HideOtherViewLines();
    SetLaneModes(null);
    RefreshStationDots();
}
