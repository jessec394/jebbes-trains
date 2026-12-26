// Map tools, joined onto map.js by the build: icons, the tool rail, measuring, sharing a view, the right-click menu, shortcuts, and the names and cues drawn over the map

// An icon by name, from the set at the top of template.html
function Ico(name, size) { return '<svg class="Ico" width="' + size + '" height="' + size + '" aria-hidden="true"><use href="#i-' + name + '"/></svg>'; }

// A short message at the bottom of the map, with one thing to do about it if there is one
var _toastT = null;
function Toast(text, label, fn) {
    var el = document.getElementById('Toast');
    el.textContent = text;
    if (label) { var b = document.createElement('button'); b.textContent = label; b.onclick = function() { el.classList.remove('show'); fn(); }; el.appendChild(b); }
    el.classList.add('show');
    clearTimeout(_toastT); _toastT = setTimeout(function() { el.classList.remove('show'); }, label ? 8000 : 3500);
}

function ToolPane() { if (!LMap.getPane('toolPane')) { var p = LMap.createPane('toolPane'); p.style.zIndex = 1120; p.style.pointerEvents = 'none'; } return 'toolPane'; }

// Selected line card

function StationCount(Ln) { return new Set(Ln.AllLineStations.map(StationGroupBase)).size; }

// Where a line runs: the stops its trains turn back at (those with one neighbour), or for a loop its first stop
function LineEnds(Ln) {
    if (Ln._ends && Ln._endsView === CurrentMapMode) return Ln._ends;
    var next = {}, order = [];
    (Ln.Patterns || []).forEach(function(P) {
        var st = (P.Stations || []).filter(function(k) { return Stations[k] && Stations[k].Location; }).map(StationGroupBase), n = st.length;
        st.forEach(function(a, i) {
            if (!next[a]) { next[a] = new Set(); order.push(a); }
            [i - 1, i + 1].forEach(function(j) { var b = P.Ride ? st[j] : st[(j + n) % n]; if (b && b !== a) next[a].add(b); });
        });
    });
    if (order.length < 2) return '';
    var ends = order.filter(function(k) { return next[k].size === 1; }), name = StationGroupLabel, rest = ends.slice(1).map(name);
    Ln._endsView = CurrentMapMode; Ln._endKeys = ends.length ? ends : [order[0]];
    return Ln._ends = ends.length < 2 ? 'Loop from ' + name(ends[0] || order[0]) : name(ends[0]) + ' to ' + (rest.length > 3 ? rest.slice(0, 2).join(', ') + ' and ' + (rest.length - 2) + ' more' : rest.length > 1 ? rest.slice(0, -1).join(', ') + ' and ' + rest[rest.length - 1] : rest[0]);
}

function LineCardHtml(Ln) {
    var n = StationCount(Ln), links = LinesServing(Ln.AllLineStations, true).length - 1;
    return '<i class="LineCardBar"></i><div class="LineCardText"><small>' + EscapeHtml(Ln.Operator) + ' · ' + EscapeHtml(Ln.ModeName) + '</small><b>' + EscapeHtml(Ln.Name) + '</b><span>' + EscapeHtml(LineEnds(Ln)) + '</span></div>' +
        '<div class="LineCardStat"><b>' + n + '</b><small>' + (n === 1 ? 'station' : 'stations') + '</small></div><div class="LineCardStat"><b>' + links + '</b><small>' + (links === 1 ? 'connection' : 'connections') + '</small></div>' +
        '<div class="LineCardBtns"><button onclick="FitLine()" title="See the whole line" aria-label="See the whole line">' + Ico('fit', 16) + '</button><button onclick="CopyMapLink()" title="Copy a link to this line" aria-label="Copy a link to this line">' + Ico('link', 16) + '</button><button onclick="Reset()" title="Close (Esc)" aria-label="Close">' + Ico('close', 16) + '</button></div>';
}

function FitLine() {
    var Ly = LineLayers[SelectedId], b = Ly && LineBoundsFor(SelectedId, Ly);
    if (b && b.isValid()) LMap.fitBounds(b, Object.assign(LineFitPadding(), {animate: true}));
}

// The tools, in a menu under the bar at the top right (standing in for the map style panel while it is open)
function ToggleToolsPanel(e, open) {
    if (e) e.stopPropagation();
    var bar = document.getElementById('MapToolbar'), on = open === undefined ? !bar.classList.contains('tools') : open;
    if (on) { CloseExploreOverlays(); if (CurrentStationPopup) CloseStationPopup(); }
    bar.classList.toggle('tools', on);
    document.getElementById('ToolsToggle').setAttribute('aria-expanded', String(on));
}

// Every line shown, in view at once
function ShowNetwork() {
    var b = L.latLngBounds([]);
    ForEachVisibleLine(function(Ln, Ly) { if (Ly && Ly.getBounds) { var lb = Ly.getBounds(); if (lb.isValid()) b.extend(lb); } });
    if (b.isValid()) LMap.fitBounds(b, Object.assign(LineFitPadding(), {animate: true}));
}

// Where the visitor is: asked of the browser only when the button is pressed, and kept on this page
var MeLayer = null;
function LocateMe() {
    if (!navigator.geolocation) return Toast('This browser cannot share its location.');
    var btn = document.getElementById('RailLocate'); Toast('Finding you…');
    navigator.geolocation.getCurrentPosition(function(pos) {
        btn.classList.add('active');
        var ll = [pos.coords.latitude, pos.coords.longitude], pane = ToolPane();
        if (MeLayer) MeLayer.remove();
        MeLayer = L.layerGroup([
            L.circle(ll, {pane: pane, radius: pos.coords.accuracy, color: '#2563eb', weight: 1, opacity: 0.4, fillColor: '#2563eb', fillOpacity: 0.1, interactive: false}),
            L.marker(ll, {pane: pane, interactive: false, keyboard: false, icon: L.divIcon({className: 'MeDot', html: '<i></i>', iconSize: [18, 18]})}),
        ]).addTo(LMap);
        FlyToVisibleCenter(ll, 13);
        var n = NearestStation(ll, 100000);
        if (n) Toast('Nearest station: ' + n.name + ', ' + Distance(n.d), 'Show it', function() { ShowStationPopupFromSearch(n.key); });
        else Toast('No station on this map within 100 km of you.');
    }, function(err) {
        Toast(err.code === 1 ? 'Location is switched off for this page. Allow it in your browser to use this.' : 'Your location could not be found.');
    }, {enableHighAccuracy: true, timeout: 12000, maximumAge: 60000});
}

function NearestStation(ll, max) {
    var best = null, bd = max;
    ComputeVisibleStationKeys().forEach(function(k) { var S = Stations[k]; if (!S || !S.Location) return; var d = TripDist(ll, S.Location); if (d < bd) { bd = d; best = k; } });
    return best && {key: best, d: bd, name: StationGroupLabel(StationGroupBase(best))};
}

// Miles first where they are used, kilometres first elsewhere
var MILES_FIRST = /^en-(US|GB|LR)$|-US$/.test(navigator.language || 'en-US');
function Distance(m) {
    var f = function(v, small, unit, per) { return v < 0.1 ? Math.round(m * per) + ' ' + small : v.toLocaleString(undefined, {maximumFractionDigits: v < 10 ? 2 : v < 100 ? 1 : 0}) + ' ' + unit; };
    var mi = f(m / 1609.344, 'ft', 'mi', 3.28084), km = f(m / 1000, 'm', 'km', 1);
    return MILES_FIRST ? mi + ' (' + km + ')' : km + ' (' + mi + ')';
}

// Measuring: each click adds a point (a station close by is snapped to), the length so far running along with the pointer
var Measure = {on: false, pts: [], layer: null, tail: null};
var MEASURE_SNAP_PX = 14;

function ToggleMeasure(on) {
    on = on === undefined ? !Measure.on : on;
    if (on === Measure.on) return;
    if (on && (Roam || Trip.ride)) return;
    Measure.on = on; Measure.pts = []; Measure.tail = null;
    document.body.classList.toggle('measuring', on);
    document.getElementById('RailMeasure').classList.toggle('active', on);
    LMap[on ? 'on' : 'off']('mousemove', MeasureMove);
    LMap.doubleClickZoom[on ? 'disable' : 'enable']();
    if (on) { CloseTripModal(); ClearLineHover(); }
    MeasureDraw();
}

function MeasureSnap(ll) {
    var p = LMap.latLngToContainerPoint(ll), best = null, bd = MEASURE_SNAP_PX;
    ShownStops.forEach(function(k) { var S = Stations[k]; if (!S || !S.Location) return; var d = LMap.latLngToContainerPoint(S.Location).distanceTo(p); if (d < bd) { bd = d; best = S.Location; } });
    return best || [ll.lat, ll.lng];
}

function MeasureAdd(ll) {
    var p = MeasureSnap(ll), last = Measure.pts[Measure.pts.length - 1];
    if (last && TripDist(last, p) < 0.5) return;          // a second click of a double click
    Measure.pts.push(p); Measure.tail = null; MeasureDraw();
}

function MeasureUndo() { Measure.pts.pop(); Measure.tail = null; MeasureDraw(); }
function MeasureClear() { Measure.pts = []; Measure.tail = null; MeasureDraw(); }
function MeasureMove(e) { if (!Measure.pts.length) return; Measure.tail = MeasureSnap(e.latlng); MeasureDraw(); }

function MeasureDraw() {
    if (Measure.layer) { Measure.layer.remove(); Measure.layer = null; }
    if (!Measure.on) return;
    var o = {pane: ToolPane(), interactive: false}, g = Measure.layer = L.layerGroup().addTo(LMap), pts = Measure.pts, sum = 0;
    if (pts.length > 1) { L.polyline(pts, Object.assign({color: '#fff', weight: 7, opacity: 0.9}, o)).addTo(g); L.polyline(pts, Object.assign({color: '#2563eb', weight: 3}, o)).addTo(g); }
    if (Measure.tail) L.polyline([pts[pts.length - 1], Measure.tail], Object.assign({color: '#2563eb', weight: 2.5, dashArray: '6 7'}, o)).addTo(g);
    pts.concat(Measure.tail ? [Measure.tail] : []).forEach(function(p, i, all) {
        if (i) sum += TripDist(all[i - 1], p);
        if (i < pts.length) L.circleMarker(p, Object.assign({radius: 5, color: '#2563eb', weight: 2.5, fillColor: '#fff', fillOpacity: 1}, o)).addTo(g);
    });
    document.getElementById('MeasureText').textContent = pts.length ? (sum ? Distance(sum) : 'Click the next point') : 'Click the map to start measuring';
    document.querySelectorAll('#MeasureBar button:not(.Primary)').forEach(function(b) { b.disabled = !pts.length; });
}

// A link to the map as it stands: where it is, which network, how it is drawn, and the line or station open
function MapLink() {
    var c = LMap.getCenter(), z = LMap.getZoom(), q = ['map=' + (Math.round(z * 10) / 10) + '/' + c.lat.toFixed(4) + '/' + c.lng.toFixed(4)];
    if (CurrentMapMode === 'Present') q.push('view=present');
    if (LineDetail === 'simple') q.push('plan=simple');
    if (BasemapName !== 'Light') q.push('style=' + BasemapName.toLowerCase());
    if (SelectedId) q.push('line=' + encodeURIComponent(SelectedId));
    else if (CurrentStationPopup && Stations[CurrentStationPopup]) q.push('station=' + encodeURIComponent(CurrentStationPopup));
    return location.href.split('#')[0] + '#' + q.join('&');
}

function CopyText(text, said) {
    var old = function() {          // where the clipboard is out of reach
        var t = document.createElement('textarea'), ok = false; t.value = text; t.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(t); t.select();
        try { ok = document.execCommand('copy'); } catch (e) {}
        t.remove(); Toast(ok ? said : 'It could not be copied.');
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(function() { Toast(said); }, old); else old();
}

function CopyMapLink() {
    if (IsPhone() && navigator.share) navigator.share({title: document.title, url: MapLink()}).catch(function() {});
    else CopyText(MapLink(), 'Link copied. It opens this exact view.');
}

// A shared link opened: straight onto the map. Everything in it is only ever looked up, never run or shown
function OpenMapLink() {
    var q = {}; location.hash.slice(1).split('&').forEach(function(s) { var i = s.indexOf('='); if (i > 0) try { q[s.slice(0, i)] = decodeURIComponent(s.slice(i + 1)); } catch (e) {} });
    var m = /^(\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)$/.exec(q.map || ''); if (!m) return;
    var tries = 0, wait = function(ok, then) { if (ok()) then(); else if (tries++ < 150) setTimeout(function() { wait(ok, then); }, 200); };
    wait(function() { return document.getElementById('SplashScreen').classList.contains('ready'); }, function() {
        CloseSplash();
        if (Roam) StopRoam();
        var style = {glow: 'Glow', satellite: 'Satellite', light: 'Light'}[q.style || 'light']; if (style && style !== BasemapName) SwitchBasemap(style);
        var plan = q.plan === 'simple' ? 'simple' : 'detailed'; if (plan !== LineDetail) ToggleLineDetail();
        wait(function() { return LineDetail === plan; }, function() {
            SwitchMapMode(q.view === 'present' ? 'Present' : 'Fantasy');
            if (q.line && q.line !== SelectedId) SelectLine(q.line);
            else if (q.station && Stations[q.station]) ShowStationPopup(q.station);
            LMap.stop().setView([Math.max(-85, Math.min(85, +m[2])), +m[3]], Math.max(LMap.getMinZoom(), Math.min(LMap.getMaxZoom(), +m[1])), {animate: false});
        });
    });
}

function ToggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(function() { Toast('Full screen is not available here.'); });
}

// The menu a right-click (or a long press) opens on the map
function CloseMapMenu() { document.getElementById('MapMenu').classList.remove('show'); }
function OpenMapMenu(e) {
    if (Measure.on || Roam || RoamPicking || Trip.ride) return;
    var ll = [e.latlng.lat, e.latlng.lng], menu = document.getElementById('MapMenu'), n = NearestStation(ll, 50000), detailed = LineDetail === 'detailed';
    var snap = n && LMap.latLngToContainerPoint(Stations[n.key].Location).distanceTo(e.containerPoint) < 16, at = snap ? Stations[n.key].Location : ll;
    var end = function() { return snap ? {label: n.name, ll: at, stations: [StationGroupBase(n.key)]} : TripSpot(at); };
    var items = [];
    if (n) items.push(['station', snap ? 'Open ' + n.name : 'Nearest: ' + n.name, function() { ShowStationPopupFromSearch(n.key); }, snap ? '' : Distance(n.d)]);
    if (detailed) items.push(['start', 'Plan a trip from here', function() { var x = end(); OpenTripModal(); SetTripEnd(0, x); }], ['flag', 'Plan a trip to here', function() { var x = end(); OpenTripModal(); SetTripEnd(1, x); }], ['compass', 'Explore from here', function() { StartRoam(null, at); }]);
    items.push(['ruler', 'Measure from here', function() { ToggleMeasure(true); MeasureAdd(L.latLng(at)); }], ['copy', 'Copy coordinates', function() { CopyText(at[0].toFixed(5) + ', ' + at[1].toFixed(5), 'Coordinates copied.'); }, at[0].toFixed(4) + ', ' + at[1].toFixed(4)]);
    menu.innerHTML = items.map(function(i) { return '<button role="menuitem">' + Ico(i[0], 16) + '<span>' + EscapeHtml(i[1]) + (i[3] ? '<small>' + EscapeHtml(i[3]) + '</small>' : '') + '</span></button>'; }).join('');
    menu.querySelectorAll('button').forEach(function(b, i) { b.onclick = function() { CloseMapMenu(); items[i][2](); }; });
    menu.classList.add('show');
    menu.style.left = Math.max(8, Math.min(e.containerPoint.x + 4, window.innerWidth - menu.offsetWidth - 8)) + 'px';
    menu.style.top = Math.max(8, Math.min(e.containerPoint.y + 4, window.innerHeight - menu.offsetHeight - 8)) + 'px';
}

// Shortcuts: [keys, what it does, function]
var SHORTCUTS = [
    ['Map', [['+', 'Zoom in', function() { LMap.zoomIn(); }], ['-', 'Zoom out', function() { LMap.zoomOut(); }], ['H', 'Whole network', ShowNetwork], ['L', 'Find me', LocateMe], ['F', 'Full screen', ToggleFullscreen], ['B', 'Next map style', function() { var o = ['Light', 'Satellite', 'Glow']; SwitchBasemap(o[(o.indexOf(BasemapName) + 1) % 3]); }], ['V', 'Future or Present', function() { SwitchMapMode(CurrentMapMode === 'Fantasy' ? 'Present' : 'Fantasy'); }]]],
    ['Tools', [['/', 'Search', null], ['T', 'Plan a trip', function() { OpenTripModal(); }], ['E', 'Explore', StartRoamHere], ['M', 'Measure distance', function() { ToggleMeasure(); }], ['C', 'Copy a link to this view', CopyMapLink], ['S', 'Show or hide the side panel', ToggleSidebar], ['?', 'These shortcuts', function() { ToggleHelp(); }], ['Esc', 'Close or go back', null]]],
    ['On the map', [['Click', 'Open a line or station', null], ['Right-click', 'Plan, explore or measure from that spot', null]]],
];

function ToggleHelp(on) {
    on = on === undefined ? !IsModalOpen('Help') : on;
    if (on) document.getElementById('HelpList').innerHTML = SHORTCUTS.map(function(g) { return '<section><h3>' + g[0] + '</h3>' + g[1].map(function(s) { return '<div><span>' + s[1] + '</span><kbd>' + s[0] + '</kbd></div>'; }).join('') + '</section>'; }).join('');
    SetModalOpen('Help', on);
}

function OnToolKey(e) {
    var stop = function() { e.stopImmediatePropagation(); e.preventDefault(); };
    if (e.key === 'Escape') {          // these close first, before anything under them
        if (document.getElementById('MapMenu').classList.contains('show')) { CloseMapMenu(); stop(); }
        else if (document.getElementById('MapToolbar').classList.contains('tools')) { ToggleToolsPanel(null, false); stop(); }
        else if (IsModalOpen('Help')) { ToggleHelp(false); stop(); }
        else if (Measure.on) { ToggleMeasure(false); stop(); }
        return;
    }

    var t = e.target;
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat && !/[+=-]/.test(e.key) || (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)))) return;
    if (!document.getElementById('SplashScreen').classList.contains('hidden') || GlobeDockState === 'expanded' || Roam || RoamPicking || Trip.ride) return;          // exploring, the letters walk
    if (document.querySelector('.BrowseModal.show:not(.minimized):not(#TripModal):not(#HelpModal)')) return;
    var k = e.key === '=' ? '+' : e.key.toUpperCase(), hit = null;
    SHORTCUTS.forEach(function(g) { g[1].forEach(function(s) { if (s[2] && s[0] === k) hit = s; }); });
    if (hit) { stop(); hit[2](); }
}

// Cues over the map

// The panels lying over the map, as boxes no name or line tag is put under
function PanelBoxes() {
    var out = [];
    ['Sidebar', 'ProjectsCard', 'MapBar', 'LayersPanel', 'TripDock', 'HeaderInfo', 'StationPopupOverlay', 'TripModal', 'GlobeDock', 'PlacesChips', 'ToolsPanel'].forEach(function(id) {
        var el = document.getElementById(id), r = el && el.getBoundingClientRect();
        if (r && r.width && r.height && getComputedStyle(el).opacity !== '0') out.push([r.left, r.top, r.right, r.bottom]);
    });
    return out;
}

// Hover cards sit above what they describe, or below it where the top of the map (and the bar there) leaves too little room
var HOVER_TOP_PX = 64, PlaceTooltip = L.Tooltip.prototype._setPosition;
L.Tooltip.prototype._setPosition = function(pos) {
    var o = this.options;
    if (o.pane === 'hoverTooltipPane' && !o.aside) {          // (aside: left or right of it, see PlaceTipSide)
        if (!o.above) o.above = L.point(o.offset);
        var y = this._map.layerPointToContainerPoint(pos).y, room = y - HOVER_TOP_PX, below = room < this._container.offsetHeight + 12 && this._map.getSize().y - y > room;
        o.direction = below ? 'bottom' : 'top'; o.offset = below ? L.point(o.above.x, -o.above.y) : o.above;
    }

    PlaceTooltip.call(this, pos);
};

// A ring spreading from the station selected
var _pulse = null;
function PulseAt(ll, color) {
    if (_pulse) { _pulse.remove(); _pulse = null; }
    if (ll && LMap) _pulse = L.marker(ll, {pane: 'stationGroupPane', interactive: false, keyboard: false, icon: L.divIcon({className: 'StationPulse', html: '<i style="border-color:' + color + '"></i><i style="border-color:' + color + '"></i>', iconSize: [0, 0]})}).addTo(LMap);
}

// Station names beside their dots, as many as fit clear of each other, the dots and the line tags: every stop of a line selected, else the main ones, else all of them close in
var ShownStops = [], BadgeBoxes = [], StationNames = null, _namesT = null, NAMES_ZOOM = [11, 13, 14], NAMES_MAX = 70;
function ScheduleStationNames() { clearTimeout(_namesT); _namesT = setTimeout(RefreshStationNames, 140); }
var _nameCtx = null;
// Four sorts of name, by the highest mode calling and whether the station is a major one: major rail stations on a plate, then other major and intercity stops, then metro and commuter stops, then streetcars and the like
var NAME_LOOKS = [{px: 14.5, wt: 700, h: 20, pad: 6}, {px: 13, wt: 700, h: 18, pad: 6}, {px: 12, wt: 600, h: 17, pad: 6}, {px: 11.5, wt: 500, h: 16, pad: 6}], PLACE_NAME_LOOK = {px: 12.5, wt: 700, h: 20, pad: 6};
function NameLook(id, major) {
    var by = GetLinesByStation(), order = Object.keys(ModesOrder), top = Infinity, at = function(n) { return order.findIndex(function(m) { return ModesOrder[m].Name === n; }); };
    StationGroupMembers(id).forEach(function(k) { if (by[k]) by[k].modes.forEach(function(m) { top = Math.min(top, order.indexOf(String(m))); }); });
    return major && top <= at('Heavy Rail') ? 0 : major || top <= at('Intercity Rail') ? 1 : top <= at('Light Metro') ? 2 : 3;
}

function NameWidth(text, look) {
    if (!_nameCtx) { _nameCtx = document.createElement('canvas').getContext('2d'); _nameCtx.family = getComputedStyle(document.body).fontFamily; }
    _nameCtx.font = look.wt + ' ' + look.px + 'px ' + _nameCtx.family;
    return Math.ceil(_nameCtx.measureText(text).width) + look.pad;
}

// How much of a box on screen has lines under it (0 to 1), from the lines as drawn, by cells of a few pixels
var NAME_CELL = 6, NAME_APART = 34;
function LinesUnder(size) {
    var on = new Set(), W = Math.ceil(size.x / NAME_CELL) + 2, put = function(x, y) { if (x > 0 && y > 0 && x < size.x && y < size.y) on.add(Math.floor(y / NAME_CELL) * W + Math.floor(x / NAME_CELL)); };
    Object.keys(LineLayers).forEach(function(id) {
        var l = LineLayers[id]; if (!l || !l._parts || !LMap.hasLayer(l) || !(l.options.opacity > 0.3)) return;
        l._parts.forEach(function(r) {
            for (var i = 0; i + 1 < r.length; i++) {
                var a = LMap.layerPointToContainerPoint(r[i]), b = LMap.layerPointToContainerPoint(r[i + 1]), n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / NAME_CELL));
                for (var j = 0; j <= n; j++) put(a.x + (b.x - a.x) * j / n, a.y + (b.y - a.y) * j / n);
            }
        });
    });

    return function(b) {
        var n = 0, all = 0;
        for (var y = Math.floor(b[1] / NAME_CELL); y <= Math.floor(b[3] / NAME_CELL); y++) for (var x = Math.floor(b[0] / NAME_CELL); x <= Math.floor(b[2] / NAME_CELL); x++) { all++; if (on.has(y * W + x)) n++; }
        return n / all;
    };
}

function RefreshStationNames() {
    if (!LMap) return;
    ArrangePlaces();
    if (!StationNames) { var p = LMap.createPane('stationNamePane'); p.style.zIndex = 1040; p.style.pointerEvents = 'none'; StationNames = L.layerGroup().addTo(LMap); }
    StationNames.clearLayers();
    var z = LMap.getZoom(), focus = SelectedId ? FocusedLine() : null, picked = CurrentStationPopup && CurrentStationPopup !== '__destination__';
    if (CurrentStationPopup === '__destination__' || (!focus && !picked && z < NAMES_ZOOM[0])) return;
    var size = LMap.getSize(), seen = {}, stops = [], ends = focus && LineEnds(focus) ? focus._endKeys : [];
    ShownStops.forEach(function(k) {
        var S = Stations[k]; if (!S || !S.Location) return;
        var p = LMap.latLngToContainerPoint(S.Location); if (p.x < 0 || p.y < 0 || p.x > size.x || p.y > size.y) return;
        var id = StationGroupBase(k), major = StopIsMajor(k), M = StationMarkers[k], ic = M && M.options.icon && M.options.icon.options.iconSize, r = ic ? ic[0] / 2 : 5;
        if (seen[id]) { seen[id].r = Math.max(seen[id].r, r); return; }
        var look = picked && StationGroupBase(CurrentStationPopup) === id ? 0 : NameLook(id, major);
        if (!focus && !picked && !major && z < NAMES_ZOOM[look === 3 ? 2 : 1]) return;
        stops.push(seen[id] = {id: id, look: look, ll: S.Location, p: p, r: r, major: major, rank: (ends.indexOf(id) !== -1 ? 0 : 40) + look * 5 - Math.min(4, LinesAt(k).size || LinesAt(k).length || 0)});
    });
    var places = [];
    ForEachDestinationMarker(function(cat, name, l) {
        if (!l.on || !LMap.hasLayer(l.marker)) return;
        var p = LMap.latLngToContainerPoint(l.marker.getLatLng()); p = L.point(p.x + l.shift, p.y - l.shift); if (p.x < 0 || p.y < 0 || p.x > size.x || p.y > size.y) return;
        places.push({ll: l.marker.getLatLng(), p: p, off: l.shift, r: l.r, text: l.group || z < PLACE_NAME_ZOOM ? '' : name, kind: GetDestCategoryConfig(cat)});
    });
    stops.sort(function(a, b) { return a.rank - b.rank || a.id.localeCompare(b.id); });
    var boxes = PanelBoxes().concat(BadgeBoxes), n = 0, dots = stops.concat(places).map(function(s) { return [s.p.x - s.r, s.p.y - s.r, s.p.x + s.r, s.p.y + s.r, s]; });
    var under = LinesUnder(size);
    var hits = function(b, s) { var over = function(o) { return o[4] !== s && b[0] < o[2] && o[0] < b[2] && b[1] < o[3] && o[1] < b[3]; }; return boxes.some(over) || dots.some(over); };
    // A name nearly as close to another stop as to its own could be read as that one's: the closer, the worse the spot
    var mixed = function(b, s) {
        var worst = 0;
        stops.forEach(function(o) { if (o !== s) worst = Math.max(worst, 1 - Math.hypot(Math.max(b[0] - o.p.x, 0, o.p.x - b[2]), Math.max(b[1] - o.p.y, 0, o.p.y - b[3])) / NAME_APART); });
        return worst * 0.4;
    };
    stops.concat(places.filter(function(s) { return s.text; })).forEach(function(s) {
        if (n >= NAMES_MAX) return;
        var text = s.text || StationGroupLabel(s.id), look = s.text ? PLACE_NAME_LOOK : NAME_LOOKS[s.look], w = Math.min(NameWidth(text, look), s.text ? 215 : 400), h = look.h, g = s.r + 5, x = s.p.x, y = s.p.y;
        var spots = [[x + g, y - h / 2], [x - g - w, y - h / 2], [x - w / 2, y - g - h], [x - w / 2, y + g], [x + g, y - g - h / 2], [x + g, y + g - h / 2], [x - g - w, y - g - h / 2], [x - g - w, y + g - h / 2]];
        var best = null, order = [0, 1, 2, 3, 4, 5, 6, 7];          // the first place clear of the lines, else the one with least of them under it, in a stronger glow
        for (var j = 0; j < order.length && !(best && !best.c); j++) {
            var i = order[j], q = spots[i], b = [q[0] - 2, q[1] - 2, q[0] + w + 2, q[1] + h + 2]; if (hits(b, s) || b[0] < 0 || b[2] > size.x) continue;
            var c = under(b) + mixed(b, s); if (!best || c < best.c - 0.02) best = {c: c, i: i, q: q, b: b};
        }

        if (best) {
            i = best.i; q = best.q; boxes.push(best.b); n++;
            StationNames.addLayer(L.marker(s.ll, {pane: 'stationNamePane', interactive: false, keyboard: false, icon: L.divIcon({className: (s.text ? 'StationName PlaceName' : 'StationName N' + s.look) + (under(best.b) > 0.04 ? ' Over' : '') + (i === 1 || i > 5 ? ' Left' : i === 2 || i === 3 ? ' Mid' : ''), html: '<span style="font-size:' + look.px + 'px;font-weight:' + look.wt + (s.text ? ';--c:' + s.kind.border : '') + '">' + EscapeHtml(text) + '</span>', iconSize: [w, h], iconAnchor: [x - (s.off || 0) - q[0], y + (s.off || 0) - q[1]]})}));          // off: how far a place's icon stands aside from its spot
        }
    });
}

function InitTools() {
    L.control.scale({position: 'bottomleft', maxWidth: 110}).addTo(LMap);
    SwitchBasemapMark(); document.body.dataset.map = BasemapName;
    document.addEventListener('keydown', OnToolKey, true);
    LMap.on('contextmenu', function(e) { L.DomEvent.preventDefault(e.originalEvent); OpenMapMenu(e); });
    LMap.on('movestart zoomstart mousedown', CloseMapMenu);
    document.addEventListener('pointerdown', function(e) { if (!e.target.closest('#MapMenu')) CloseMapMenu(); });
    var full = document.getElementById('RailFull'); if (!document.documentElement.requestFullscreen) full.hidden = true;
    document.addEventListener('fullscreenchange', function() { full.querySelector('use').setAttribute('href', document.fullscreenElement ? '#i-shrink' : '#i-full'); full.querySelector('span').textContent = document.fullscreenElement ? 'Leave full screen' : 'Full screen'; });
    var zoomEnds = function() { var z = LMap.getZoom(); document.getElementById('RailIn').disabled = z >= LMap.getMaxZoom(); document.getElementById('RailOut').disabled = z <= LMap.getMinZoom(); };
    LMap.on('zoomend', zoomEnds); zoomEnds();
    window.addEventListener('hashchange', OpenMapLink);
    OpenMapLink();
}
