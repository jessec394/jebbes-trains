// Map tools, the last of the page's code to be joined: icons, the tool rail, measuring, sharing a view, the right-click menu, shortcuts, and the names and cues drawn over the map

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

// Where a line runs: the stops its trains turn back at (those with one neighbour), or for a loop its first stop
function LineEnds(Ln) {
    if (Ln._ends && Ln._endsView === CurrentMapMode) return Ln._ends;
    var next = {}, order = [], at = {};          // at: the stops it makes at each station
    (Ln.AllLineStations || []).forEach(function(k) { var b = StationGroupBase(k); (at[b] = at[b] || []).push(k); });
    (Ln.Patterns || []).forEach(function(P) {
        var st = (P.Stations || []).filter(function(k) { return Stations[k] && Stations[k].Location; }).map(StationGroupBase), n = st.length;
        st.forEach(function(a, i) {
            if (!next[a]) { next[a] = new Set(); order.push(a); }
            [i - 1, i + 1].forEach(function(j) { var b = P.Ride ? st[j] : st[(j + n) % n]; if (b && b !== a) next[a].add(b); });
        });
    });
    if (order.length < 2) return '';
    var ends = order.filter(function(k) { return next[k].size === 1; }), name = function(b) { return at[b] ? StopsLabel(at[b]) : StationGroupLabel(b); }, rest = ends.slice(1).map(name);
    Ln._endsView = CurrentMapMode; Ln._stopOrder = order; Ln._endKeys = ends.length ? ends : [order[0]];
    return Ln._ends = ends.length < 2 ? 'Loop from ' + name(ends[0] || order[0]) : name(ends[0]) + ' to ' + (rest.length > 3 ? rest.slice(0, 2).join(', ') + ' and ' + (rest.length - 2) + ' more' : rest.length > 1 ? rest.slice(0, -1).join(', ') + ' and ' + rest[rest.length - 1] : rest[0]);
}

function LineCardHtml(Ln) {
    return LineTag(Ln) + '<div class="LineCardText"><b>' + EscapeHtml(Ln.Name) + '</b><small>' + EscapeHtml(Ln.Operator) + ' · ' + EscapeHtml(Ln.ModeName) + '</small></div>' +
        '<div class="LineCardBtns"><button onclick="FitLine()" title="See the whole line" aria-label="See the whole line">' + Ico('fit', 16) + '</button><button onclick="CopyMapLink()" title="Copy a link to this line" aria-label="Copy a link to this line">' + Ico('link', 16) + '</button><button onclick="Reset()" title="Close (Esc)" aria-label="Close">' + Ico('close', 16) + '</button></div>';
}

function FitLine() {
    var Ly = LineLayers[SelectedId], b = Ly && LineBoundsFor(SelectedId, Ly);
    if (b && b.isValid()) LMap.fitBounds(b, Object.assign(LineFitPadding(), {animate: true}));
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

function Distance(m) {
    var v = m / 1000;
    return v < 0.1 ? Math.round(m) + ' m' : v.toLocaleString(undefined, {maximumFractionDigits: v < 10 ? 2 : v < 100 ? 1 : 0}) + ' km';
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
    var has = function(o, k) { return !!k && Object.prototype.hasOwnProperty.call(o, k); }, styles = {glow: 'Glow', satellite: 'Satellite', light: 'Light'};
    var m = /^(\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)$/.exec(q.map || ''); if (!m) return;
    var tries = 0, wait = function(ok, then) { if (ok()) then(); else if (tries++ < 350) setTimeout(function() { wait(ok, then); }, 200); };
    wait(function() { return document.getElementById('SplashScreen').classList.contains('ready'); }, function() {
        CloseSplash();
        if (Roam) StopRoam();
        var style = q.style ? has(styles, q.style) && styles[q.style] : 'Light'; if (style && style !== BasemapName) SwitchBasemap(style);
        var plan = q.plan === 'simple' ? 'simple' : 'detailed'; if (plan !== LineDetail) ToggleLineDetail();
        wait(function() { return LineDetail === plan; }, function() {
            SwitchMapMode(q.view === 'present' ? 'Present' : 'Fantasy');
            if (q.line && q.line !== SelectedId) SelectLine(q.line);
            else if (has(Stations, q.station)) ShowStationPopup(q.station);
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
    var box = LMap.getContainer().getBoundingClientRect();          // (the map can be a panel)
    menu.style.left = Math.max(8, Math.min(box.left + e.containerPoint.x + 4, window.innerWidth - menu.offsetWidth - 8)) + 'px';
    menu.style.top = Math.max(8, Math.min(box.top + e.containerPoint.y + 4, window.innerHeight - menu.offsetHeight - 8)) + 'px';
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
        else if (Roam && Roam.ask) { RoamAskClose(); stop(); }
        else if (document.getElementById('MapToolbar').classList.contains('open')) { ToggleLayersPanel(null, false); stop(); }
        else if (IsModalOpen('Help')) { ToggleHelp(false); stop(); }
        else if (Measure.on) { ToggleMeasure(false); stop(); }
        else if (SelectedDestination && !document.getElementById('StationPopupOverlay').classList.contains('DestPopupMinimized') && !document.querySelector('.BrowseModal.show:not(.minimized)')) { CloseDestinationPopup(); stop(); }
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

// A list of search results walked with the arrow keys from its search box: down and up mark one, Enter opens it (or the first)
var RESULT_ROWS = {OmniResults: '.OmniItem', StationBrowseList: '.StationListRow', RouteBrowseList: '.RouteCardLines button', DestBrowseGrid: '.DestBrowseCard', ProjectBrowseGrid: '.DestBrowseCard'};
function WalkResults(e, listId) {          // -> whether the key was used
    var list = document.getElementById(listId), on = list && list.querySelector('.Walked'); if (!list || e.isComposing) return false;
    if (e.key === 'Enter') { if (on) { e.preventDefault(); on.click(); } return !!on; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return false;
    var rows = Array.from(list.querySelectorAll(RESULT_ROWS[listId])).filter(function(r) { return r.closest('details:not([open])') === null; }), i = rows.indexOf(on) + (e.key === 'ArrowDown' ? 1 : -1);
    e.preventDefault(); if (on) on.classList.remove('Walked');
    if (i < 0 || !rows.length) return true;          // back up into the box
    var row = rows[Math.min(i, rows.length - 1)]; row.classList.add('Walked'); row.scrollIntoView({block: 'nearest'});
    return true;
}

function InitWalking() {
    [['StationBrowseFilterInput', 'StationBrowseList', RenderStationBrowseModal], ['RouteBrowseFilterInput', 'RouteBrowseList', RenderRouteBrowseModal], ['DestBrowseFilterInput', 'DestBrowseGrid'], ['ProjectBrowseFilterInput', 'ProjectBrowseGrid']].forEach(function(w) {
        var box = document.getElementById(w[0]); if (!box) return;
        box.addEventListener('keydown', function(e) {
            if (WalkResults(e, w[1]) || e.key !== 'Enter' || e.isComposing || !box.value.trim()) return;
            if (w[2]) w[2](box.value);          // typed just now: the list may not have caught up
            var first = document.getElementById(w[1]).querySelector(RESULT_ROWS[w[1]]); if (first) { e.preventDefault(); first.click(); }
        });
    });
}

// On a phone the Back button closes what is open over the map, one step at a time as Escape does, and only then leaves the page
function SomethingOpen() {
    return !!(document.querySelector('.BrowseModal.show, #MapMenu.show, #MapToolbar.open, #ProjectsDrawer.open') || CurrentStationPopup || SelectedId || Measure.on || Roam || RoamPicking || Trip.ride ||
        document.getElementById('InfoPopupOverlay').style.display === 'flex' || (IsPhone() && SheetState !== 'peek'));
}

function InitBackButton() {
    if (!window.matchMedia('(pointer: coarse)').matches) return;
    var held = false, hold = function() { if (held || !document.getElementById('SplashScreen').classList.contains('hidden') || !SomethingOpen()) return; held = true; history.pushState({over: 1}, ''); };
    document.addEventListener('click', function() { setTimeout(hold, 350); }, true);
    document.addEventListener('touchend', function() { setTimeout(hold, 350); }, {capture: true, passive: true});          // the sheet, dragged up
    window.addEventListener('popstate', function() {
        if (!held) return;
        held = false;
        if (!SomethingOpen()) { history.back(); return; }          // all closed by hand meanwhile: this press leaves, as it would have
        var was = [CurrentStationPopup, SelectedId, document.querySelectorAll('.BrowseModal.show').length, Measure.on, Roam, Trip.ride].join('|');
        document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));
        if (IsPhone() && SheetState !== 'peek' && was === [CurrentStationPopup, SelectedId, document.querySelectorAll('.BrowseModal.show').length, Measure.on, Roam, Trip.ride].join('|')) SetSheet('peek');
        hold();
    });
}

// Cues over the map

// The panels lying over the map, as boxes no name or line tag is put under
function PanelBoxes() {
    var out = [];
    ['Sidebar', 'ProjectsCard', 'MapBar', 'LayersPanel', 'TripDock', 'HeaderInfo', 'StationPopupOverlay', 'TripModal', 'GlobeDock', 'PlacesChips'].forEach(function(id) {
        var el = document.getElementById(id), r = el && el.getBoundingClientRect();
        if (r && r.width && r.height && getComputedStyle(el).opacity !== '0') out.push([r.left, r.top, r.right, r.bottom]);
    });
    return out;
}

// Hover cards sit above what they describe, or below it where the top of the map (and the bar there) leaves too little room
var HOVER_TOP_PX = 64, PlaceTooltip = L.Tooltip.prototype._setPosition;
L.Tooltip.prototype._setPosition = function(pos) {
    var o = this.options;
    if (o.pane === 'hoverTooltipPane' && !o.aside) {          // (aside: left or right of it, see ShowPlaceTip)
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
var ShownStops = [], UnnamedStops = new Set(), BadgeBoxes = [], StationNames = null, _namesT = null, NAMES_ZOOM = [11, 12, 13], NAMES_MAX = 70, NAMES_FAR_APART = 90;
var _namesFor = null;          // the line selected when the names were last placed
function ScheduleStationNames() {          // placed once the map is at rest and its stops and tags are drawn, so that they appear where they stay; those of another selection go at once. On a ride the map never rests
    clearTimeout(_namesT); LoadBigFont();
    if (StationNames && _namesFor !== SelectedId) { _namesFor = SelectedId; StationNames.clearLayers(); DropBigBadge(); }
    _namesT = setTimeout(function() { if (!Roam && (MapMoving() || GlowLate || _dotsDue || _badgeT)) ScheduleStationNames(); else RefreshStationNames(); }, 140);
}
var _nameCtx = null, _nameWidths = new Map(); if (document.fonts) document.fonts.addEventListener('loadingdone', function() { _nameWidths.clear(); });          // each name's width, measured once with the page's own letters in
// Five sorts of name, by the highest mode calling and whether the station is a major one: major stations with intercity trains, then those with commuter trains only, then other major ones, then every ordinary intercity, commuter and metro stop, then streetcars and the like
var NAME_LOOKS = [{px: 18.5, wt: 800, h: 24, pad: 7}, {px: 16, wt: 700, h: 21, pad: 7}, {px: 15.5, wt: 700, h: 21, pad: 7}, {px: 14, wt: 600, h: 19, pad: 7}, {px: 12, wt: 500, h: 17, pad: 6}], PLACE_NAME_LOOK = {px: 14.5, wt: 700, h: 22, pad: 9};
var NAME_NEAR = [16.5, 1.3];          // from this zoom in, where the map names its streets, each is this much larger, and bolder and darker, so the stations stand out from them
var NAME_LOOKS_NEAR = NAME_LOOKS.map(function(l) { var k = NAME_NEAR[1]; return {px: Math.round(l.px * k * 2) / 2, wt: Math.min(800, l.wt + 100), h: Math.round(l.h * k), pad: l.pad + 1}; });
function NameLook(id, major) {
    var by = GetLinesByStation(), order = Object.keys(ModesOrder), top = Infinity, at = function(n) { return order.findIndex(function(m) { return ModesOrder[m].Name === n; }); };
    StationGroupMembers(id).forEach(function(k) { if (by[k]) by[k].modes.forEach(function(m) { top = Math.min(top, order.indexOf(String(m))); }); });
    if (top >= at('Peoplemover')) return 4;          // only a peoplemover calls: however big the station, a minor name
    return major ? (top <= at('Intercity Rail') ? 0 : top <= at('Heavy Rail') ? 1 : 2) : top <= at('Light Metro') ? 3 : 4;
}

function NameWidth(text, look) {
    if (!_nameCtx) { _nameCtx = document.createElement('canvas').getContext('2d'); _nameCtx.family = getComputedStyle(document.body).fontFamily; }
    var font = look.wt + ' ' + look.px + 'px ' + (look.font || _nameCtx.family), key = font + text, w = _nameWidths.get(key);
    if (w === undefined) { _nameCtx.font = font; _nameWidths.set(key, w = Math.ceil(_nameCtx.measureText(text).width)); }
    return w + look.pad;
}

// How much of a box on screen has lines under it (0 to 1), from the lines as drawn, by cells of a few pixels
var NAME_CELL = 4, NAME_APART = 34;
function LinesUnder(size) {
    var W = Math.ceil(size.x / NAME_CELL) + 2, H = Math.ceil(size.y / NAME_CELL) + 2, on = new Uint8Array(W * H), put = function(x, y) { if (x > 0 && y > 0 && x < size.x && y < size.y) on[Math.floor(y / NAME_CELL) * W + Math.floor(x / NAME_CELL)] = 1; };
    Object.keys(LineLayers).forEach(function(id) {
        var l = LineLayers[id]; if (!l || !l._parts || !LMap.hasLayer(l) || !(l.options.opacity > 0.3)) return;
        var half = LineWidthAt(l.options.weight, LMap.getZoom(), l._glowId) / 2;          // as wide as it is drawn
        l._parts.forEach(function(r) {
            for (var i = 0; i + 1 < r.length; i++) {
                var a = LMap.layerPointToContainerPoint(r[i]), b = LMap.layerPointToContainerPoint(r[i + 1]), n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / NAME_CELL));
                var len = Math.hypot(b.x - a.x, b.y - a.y) || 1, sx = (a.y - b.y) / len * half, sy = (b.x - a.x) / len * half;
                for (var j = 0; j <= n; j++) for (var e = -1; e <= 1; e++) put(a.x + (b.x - a.x) * j / n + sx * e, a.y + (b.y - a.y) * j / n + sy * e);
            }
        });
    });

    var sum = new Int32Array((W + 1) * (H + 1)), at = function(v, most) { return Math.max(0, Math.min(most, v)); };          // the cells above and left of each, counted once: any box is then four look-ups
    for (var y = 0; y < H; y++) for (var x = 0, row = 0; x < W; x++) { row += on[y * W + x]; sum[(y + 1) * (W + 1) + x + 1] = sum[y * (W + 1) + x + 1] + row; }
    return function(b) {
        var x0 = Math.floor(b[0] / NAME_CELL), y0 = Math.floor(b[1] / NAME_CELL), x1 = Math.floor(b[2] / NAME_CELL) + 1, y1 = Math.floor(b[3] / NAME_CELL) + 1, all = (x1 - x0) * (y1 - y0), w = W + 1, l = at(x0, W), r = at(x1, W), t = at(y0, H) * w, u = at(y1, H) * w;
        return (sum[u + r] - sum[t + r] - sum[u + l] + sum[t + l]) / all;
    };
}

// Where a name goes beside a stop, one way out from it: slid that way from the stop's middle until it is just clear of the marker as drawn (a pill lying across the tracks lets a name in close along its sides)
var NAME_SPOTS = [[1, 0], [-1, 0], [0, -1], [0, 1], [1, -1], [1, 1], [-1, -1], [-1, 1]], NAME_GAP = 6, NAME_OFF = [0, 0, 0.14, 0.14, 0.17, 0.17, 0.17, 0.17], NAME_SLIDE = [30, 0.006];          // NAME_OFF: how much less good each is: level with the stop wherever there is room, above, below or at a corner where that keeps it off the lines. NAME_SLIDE: how far further out a name may go to clear the lines, px, and how much less good each of those is
function NameSpot(s, d, w, h) {
    var pts = [], c = s.r + NAME_GAP, pad = 3;          // pad: the space round the letters in their box
    s.segs.forEach(function(g) { for (var m = Math.max(1, Math.ceil(Math.hypot(g[2] - g[0], g[3] - g[1]) / Math.max(3, s.r / 2))), i = 0; i <= m; i++) pts.push([g[0] + (g[2] - g[0]) * i / m, g[1] + (g[3] - g[1]) * i / m]); });
    var x0 = s.p.x + (d[0] > 0 ? 0 : d[0] < 0 ? -w : -w / 2), y0 = s.p.y + (d[1] > 0 ? 0 : d[1] < 0 ? -h : -h / 2);
    for (var t = 0; t < 400; t++) {
        var x = x0 + d[0] * t, y = y0 + d[1] * t;
        if (!pts.some(function(p) { return Math.hypot(Math.max(x + pad - p[0], 0, p[0] - x - w + pad), Math.max(y + pad - p[1], 0, p[1] - y - h + pad)) < c; })) return [x, y];
    }

    return [x, y];
}

// A station drawn as its platforms has no dot to stand beside: where along them its name may go -> the spots to try, their middle first
var SIGN_STEP = 40, SIGN_TRIES = 9;
function SignSpots(s) {
    var at = function(g, t) { return [g[0] + (g[2] - g[0]) * t, g[1] + (g[3] - g[1]) * t]; }, off = function(q) { return Math.hypot(q[0] - s.p.x, q[1] - s.p.y); }, out = [];
    s.segs.forEach(function(g) { for (var m = Math.max(1, Math.ceil(Math.hypot(g[2] - g[0], g[3] - g[1]) / SIGN_STEP)), i = 0; i <= m; i++) out.push(at(g, i / m)); });
    out.sort(function(a, b) { return off(a) - off(b); });
    return (out.length && off(out[0]) < SIGN_STEP ? [[s.p.x, s.p.y]] : []).concat(out);          // the middle itself, unless the platforms lie round it
}

// The badge of the line selected, once and large, in blank space close beside it: clear of its stops, their names and the panels, and of all such places the one nearest the line and its middle. It stays where it is on the map until somewhere is clearly better
var BIG_BADGE = {share: 0.13, px: [54, 104], sizes: [1, 0.8, 0.62], near: 14, far: 110, pull: 0.3, stay: 40, air: 8, step: 10, grid: 14, font: '"Barlow Semi Condensed"', text: [0.74, 0.6], round: 0.86}, _bigBadge = null, _bigFont = null;          // text: how tall its letters are set, of its height: a letter or two, and a word; round: how much of a circle one letter may reach across, corner to corner
function LoadBigFont() {          // -> are its letters in (or not to be had)?
    if (!_bigFont && document.fonts) { var done = function() { _bigFont = 'in'; _nameWidths.clear(); _letterArea.clear(); if (SelectedId) ScheduleStationNames(); }; _bigFont = document.fonts.load('800 40px ' + BIG_BADGE.font).then(done, done); }
    return !document.fonts || _bigFont === 'in';
}

function DropBigBadge() { if (_bigBadge) { _bigBadge.mk.remove(); _bigBadge = null; } }
// How tall one letter is set in its circle: as large as an A looks at its full size. What counts is the area inside its outline, so a letter filling its corners (R, H) is set smaller than one that leaves them empty; never taller than the A, and a wide one still fits in the circle
var _letterArea = new Map();
function LetterArea(ch) {          // the area inside a string drawn tight around the letter, its em being 1
    if (_letterArea.has(ch)) return _letterArea.get(ch);
    var E = 100, c = document.createElement('canvas'), pts = []; c.width = c.height = 3 * E;
    var x = c.getContext('2d', {willReadFrequently: true}); x.font = '800 ' + E + 'px ' + BIG_BADGE.font; x.textAlign = 'center'; x.fillText(ch, 1.5 * E, 2 * E);
    var d = x.getImageData(0, 0, 3 * E, 3 * E).data;
    for (var row = 0; row < 3 * E; row++) {
        var a = -1, b = -1; for (var i = 0; i < 3 * E; i++) if (d[(row * 3 * E + i) * 4 + 3] > 127) { if (a < 0) a = i; b = i + 1; }
        if (a >= 0) pts.push([a, row], [b, row], [a, row + 1], [b, row + 1]);
    }

    pts.sort(function(p, q) { return p[0] - q[0] || p[1] - q[1]; });
    var side = function(list) { var h = []; list.forEach(function(p) { while (h.length > 1 && (h[h.length - 1][0] - h[h.length - 2][0]) * (p[1] - h[h.length - 2][1]) - (h[h.length - 1][1] - h[h.length - 2][1]) * (p[0] - h[h.length - 2][0]) <= 0) h.pop(); h.push(p); }); return h.slice(0, -1); };
    var hull = side(pts).concat(side(pts.slice().reverse())), area = Math.abs(hull.reduce(function(n, p, i) { var q = hull[(i + 1) % hull.length]; return n + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2 / E / E;
    _letterArea.set(ch, area); return area;
}

function LetterSet(ch, full) {
    var fit = function(c, s) { return s * Math.min(1, BIG_BADGE.round / Math.hypot(NameWidth(c, {px: 100, wt: 800, font: BIG_BADGE.font, pad: 0}) / 100 * s, 0.7 * s)); }, A = fit('A', full), area = LetterArea(ch);
    return area ? fit(ch, A * Math.min(1, Math.sqrt(LetterArea('A') / area))) : fit(ch, full);
}

function PlaceBigBadge(Ln, size, taken) {
    var layer = LineLayers[Ln.Id], t = BadgeOf(Ln), c = GlowMode ? GlowColor(t.color) : t.color, z = LMap.getZoom(), was = _bigBadge && _bigBadge.id === Ln.Id ? _bigBadge : null, spot = null;
    if (!layer || !layer._parts) { DropBigBadge(); return; }
    if (!LoadBigFont()) { DropBigBadge(); return; }          // placed as soon as its letters are in, and measured with them
    var one = OneLetter(t.text), set = BIG_BADGE.text[t.text.length > 2 ? 1 : 0];
    if (one) set = LetterSet(t.text, set);
    var half = LineWidthAt(layer.options.weight, z, layer._glowId) / 2, at = [], mid = [0, 0];          // at: points along the line on screen
    layer._parts.forEach(function(r) {
        for (var i = 0, run = BIG_BADGE.step; i + 1 < r.length; i++) {
            var a = LMap.layerPointToContainerPoint(r[i]), b = LMap.layerPointToContainerPoint(r[i + 1]), d = Math.hypot(b.x - a.x, b.y - a.y); if (!d) continue;
            for (var s = BIG_BADGE.step - run; s < d; s += BIG_BADGE.step) { var x = a.x + (b.x - a.x) * s / d, y = a.y + (b.y - a.y) * s / d; if (x > 0 && y > 0 && x < size.x && y < size.y) { at.push([x, y]); mid[0] += x; mid[1] += y; } }
            run = d - (s - BIG_BADGE.step);
        }
    });
    if (!at.length) { DropBigBadge(); return; }
    mid = [mid[0] / at.length, mid[1] / at.length];
    var full = Math.max(BIG_BADGE.px[0], Math.min(BIG_BADGE.px[1], Math.min(size.x, size.y) * BIG_BADGE.share)), width = function(H) { return one ? H : Math.round(Math.max(H, NameWidth(t.text, {px: H * set, wt: 800, font: BIG_BADGE.font, pad: H * 0.8}))); };
    var rate = function(x, y, W, H) {          // how good a place is, the less the better; Infinity: no place for it
        var b = [x - W / 2 - BIG_BADGE.air, y - H / 2 - BIG_BADGE.air, x + W / 2 + BIG_BADGE.air, y + H / 2 + BIG_BADGE.air], gap = Infinity;
        if (b[0] < 0 || b[1] < 0 || b[2] > size.x || b[3] > size.y || taken.some(function(o) { return b[0] < o[2] && o[0] < b[2] && b[1] < o[3] && o[1] < b[3]; })) return Infinity;
        for (var i = 0; i < at.length; i++) { var dx = Math.max(x - W / 2 - at[i][0], 0, at[i][0] - x - W / 2), dy = Math.max(y - H / 2 - at[i][1], 0, at[i][1] - y - H / 2); gap = Math.min(gap, dx * dx + dy * dy); }
        gap = Math.sqrt(gap) - half;
        return gap < BIG_BADGE.near || gap > BIG_BADGE.far ? Infinity : gap + BIG_BADGE.pull * Math.hypot(x - mid[0], y - mid[1]);
    };
    for (var k = 0; k < BIG_BADGE.sizes.length && !spot; k++) {
        var H = Math.round(full * BIG_BADGE.sizes[k]), W = width(H), best = Infinity;
        for (var gy = H / 2; gy < size.y - H / 2; gy += BIG_BADGE.grid) for (var gx = W / 2; gx < size.x - W / 2; gx += BIG_BADGE.grid) { var bad = rate(gx, gy, W, H); if (bad < best) { best = bad; spot = {x: gx, y: gy, W: W, H: H}; } }
        if (spot && was && was.z === z && was.W === W) { var p = LMap.latLngToContainerPoint(was.ll); if (rate(p.x, p.y, W, H) < best + BIG_BADGE.stay) spot = {x: p.x, y: p.y, W: W, H: H, ll: was.ll}; }
    }

    if (!spot) { DropBigBadge(); return; }
    var ll = spot.ll || LMap.containerPointToLatLng([spot.x, spot.y]), look = [Ln.Id, spot.W, spot.H, c].join();
    if (_bigBadge && _bigBadge.look === look) _bigBadge.mk.setLatLng(ll);
    else {
        DropBigBadge();
        _bigBadge = {mk: L.marker(ll, {pane: 'stationNamePane', interactive: false, keyboard: false, icon: L.divIcon({className: 'BigBadge' + (was ? '' : ' New'), iconSize: [spot.W, spot.H],
            html: '<span role="img" aria-label="' + EscapeHtml(t.title) + '" style="background:' + c + ';color:' + BadgeInk(c) + ';font-size:' + spot.H * set + 'px"><b>' + EscapeHtml(t.text) + '</b></span>'})}).addTo(LMap)};
    }

    Object.assign(_bigBadge, {id: Ln.Id, look: look, ll: ll, z: z, W: spot.W, H: spot.H});
}

// The thin line between a stop and a name further out: [from x, y, to x, y], from its marker's edge to the nearest side of the name
var NAME_LEADS = [14, 26, 40, 56, 74];          // how much further out, px
var LEADS_ZOOM = 13;          // and from how close in; a main station's, or one that would else be on the wrong side of a neighbor, from any
var NAME_SIDE = [150, 100, 4, 1.3], MAIN_LEADS = NAME_LEADS.concat(85, 96, 108, 122);          // a name keeps to the side of a stop this near, px, and of its name, that its own stop is on: how far past it counts in full, how much worse that makes the spot, and how much more one way than the other they have to lie for it. MAIN_LEADS: how far out a main station's may go
var NAME_LOOSE = [9, 1.6];          // a name is tied to its stop by a line when it stands further than this from its marker, px, or when another stop is less than this many times as far from it as its own
function NameLead(s, b) {          // from the nearest part of the stop's marker to the edge of its name: the end of it where that is off to the side, else the top or bottom, so the line never runs up along the letters
    var best = null, near = Infinity, mid = (b[1] + b[3]) / 2, x0 = Math.min(b[0] + 5, (b[0] + b[2]) / 2), x1 = Math.max(b[2] - 5, x0);
    var from = function(x, y) {
        var dx = Math.max(b[0] - x, x - b[2], 0), dy = Math.max(b[1] - y, y - b[3], 0), X = dx > dy ? (b[0] > x ? b[0] + 1 : b[2] - 1) : Math.max(x0, Math.min(x1, x)), Y = dx > dy ? mid : b[1] > y ? b[1] : b[3], d = Math.hypot(x - X, y - Y);
        if (d < near) { near = d; best = [x, y, X, Y]; }
    };
    if (!s.segs.length) from(s.p.x, s.p.y);
    s.segs.forEach(function(g) { for (var k = 0; k <= 8; k++) from(g[0] + (g[2] - g[0]) * k / 8, g[1] + (g[3] - g[1]) * k / 8); });
    var t = Math.min(1, (s.r + 1) / (near || 1)); return [best[0] + (best[2] - best[0]) * t, best[1] + (best[3] - best[1]) * t, best[2], best[3]];
}
function LeadDots(l) { for (var out = [], m = Math.max(1, Math.ceil(Math.hypot(l[2] - l[0], l[3] - l[1]) / 4)), i = 0; i <= m; i++) out.push([l[0] + (l[2] - l[0]) * i / m, l[1] + (l[3] - l[1]) * i / m]); return out; }
function NameReach(a) { var b = a.b, l = a.lead; return a.reach || (a.reach = l ? [Math.min(b[0], l[0]), Math.min(b[1], l[1]), Math.max(b[2], l[0]), Math.max(b[3], l[1])] : b); }          // the box round a name and its line
function NamesClash(a, o) {          // two names, or a name and another's line, or both lines, in each other's way
    var A = a.b, B = o.b, p = NameReach(a), q = NameReach(o); if (p[0] > q[2] + 5 || q[0] > p[2] + 5 || p[1] > q[3] + 5 || q[1] > p[3] + 5) return false;
    if (A[0] < B[2] && B[0] < A[2] && A[1] < B[3] && B[1] < A[3]) return true;
    var inside = function(l, b) { return l && LeadDots(l).some(function(p) { return p[0] > b[0] && p[0] < b[2] && p[1] > b[1] && p[1] < b[3]; }); };
    return inside(a.lead, B) || inside(o.lead, A) || !!(a.lead && o.lead && LeadDots(a.lead).some(function(p) { return LeadDots(o.lead).some(function(q) { return Math.hypot(p[0] - q[0], p[1] - q[1]) < 5; }); }));
}

// Where each name stands on the map, so that one still in place stays there as the map is moved: {z, line: what was selected, at: station -> {ll: its top left corner, from: the spot it was placed from, w, h, i, c, lead}}
var NamesKept = {z: -1, line: null, at: new Map()};
function KeptNameBoxes() {          // on screen: the line tags placed anew keep clear of them
    if (NamesKept.z !== LMap.getZoom() || NamesKept.line !== SelectedId) return [];
    return Array.from(NamesKept.at.values()).map(function(k) { var q = LMap.latLngToContainerPoint(k.ll); return [q.x - 2, q.y - 2, q.x + k.w + 2, q.y + k.h + 2]; });
}

function RefreshStationNames() {
    if (!LMap) return;
    ArrangePlaces();
    if (!StationNames) { var p = LMap.createPane('stationNamePane'); p.style.zIndex = 1040; p.style.pointerEvents = 'none'; StationNames = L.layerGroup().addTo(LMap); }
    StationNames.clearLayers(); _namesFor = SelectedId; PaneShown('stationNamePane', true);
    var z = LMap.getZoom(), kept = NamesKept.z === z && NamesKept.line === SelectedId ? NamesKept.at : new Map(), stay = new Set(); NamesKept = {z: z, line: SelectedId, at: new Map()};
    var focus = SelectedId ? FocusedLine() : null, picked = CurrentStationPopup && CurrentStationPopup !== '__destination__';
    if (!focus || picked || (Modes[focus.ModeId] || {}).Badge === 'Operator') DropBigBadge();          // (an intercity or high-speed line has only its operator's: none)
    if (CurrentStationPopup === '__destination__' || (!focus && !picked && z < NAMES_ZOOM[0])) return;
    var size = LMap.getSize(), seen = {}, stops = [], ends = focus && LineEnds(focus) ? focus._endKeys : [];
    ShownStops.forEach(function(k) {
        var S = Stations[k]; if (!S || !S.Location || UnnamedStops.has(k)) return;
        var M = StationMarkers[k], ll = M ? M.getLatLng() : L.latLng(S.Location), p = LMap.latLngToContainerPoint(ll), plats = !!(M && M._platforms), off = function(x, y) { return x < 0 || y < 0 || x > size.x || y > size.y; };          // where its marker is drawn, on its tracks
        var id = StationGroupBase(k), major = focus && !picked ? StopIsMajor(k) : DotIsMajor(k), sh = M && M._shape || {r: 5, segs: [[0, 0, 0, 0]]}, segs = sh.segs.map(function(g) { return [p.x + g[0], p.y + g[1], p.x + g[2], p.y + g[3]]; }), big = M ? M._dotR : 5;
        if (off(p.x, p.y) && !(plats && SignSpots({p: p, segs: segs}).some(function(q) { return !off(q[0], q[1]); }))) return;
        var keys = (M && M._members || []).filter(function(m) { return StationGroupBase(m) === id; }).concat(k);
        if (seen[id]) { seen[id].keys = seen[id].keys.concat(keys); if (big > seen[id].big) Object.assign(seen[id], {ll: ll, p: p, r: sh.r, segs: segs, big: big, plats: plats}); return; }          // a station in several parts: by its biggest
        var sel = !!picked && StationGroupBase(CurrentStationPopup) === id, look = sel ? 0 : NameLook(id, major); if (look === 4) major = false;
        if (!focus && !picked && !major && z < NAMES_ZOOM[look === 4 ? 2 : 1]) return;
        stops.push(seen[id] = {id: id, keys: keys, sel: sel, look: look, ll: ll, p: p, r: sh.r, segs: segs, big: big, plats: plats, major: major, at: focus ? (focus._stopOrder || []).indexOf(id) : 0, rank: (ends.indexOf(id) !== -1 ? 0 : 40) + look * 5 - (focus ? 0 : Math.min(4, LinesAt(k).size || LinesAt(k).length || 0))});
    });
    if (!focus && !picked && z < NAMES_ZOOM[0] + 1) {          // zoomed out: smaller, and only the main one of stations close together
        stops = stops.filter(function(s) { return !stops.some(function(o) { return o !== s && (o.look < s.look || (o.look === s.look && o.rank < s.rank)) && Math.hypot(o.p.x - s.p.x, o.p.y - s.p.y) < NAMES_FAR_APART; }); });
        var far = true;
    }

    var places = [], labels = [];          // labels: the places' names, drawn with their tiles: the stations' keep clear of them
    ForEachPlace(function(cat, name, l) {
        if (!l.on || !_placesOn.has(l)) return;
        var p = LMap.latLngToContainerPoint(l.spot); if (p.x < 0 || p.y < 0 || p.x > size.x || p.y > size.y) return;
        places.push({p: p, r: l.r}); if (l.label) labels.push([p.x + l.label[0], p.y + l.label[1], p.x + l.label[2], p.y + l.label[3]]);
    });
    stops.sort(function(a, b) { return a.rank - b.rank || (focus ? a.at - b.at : a.id.localeCompare(b.id)); });          // a line's own stops one after the next, so that close together they take turns on its two sides
    var boxes = PanelBoxes().concat(BadgeBoxes), names = [], n = 0, dots = [];          // names: those placed beside their stops, {s, q, b, i, c, lead}
    stops.concat(places).forEach(function(s) {
        if (!s.segs) s.segs = [[s.p.x, s.p.y, s.p.x, s.p.y]];
        s.segs.forEach(function(g) { for (var m = Math.max(1, Math.ceil(Math.hypot(g[2] - g[0], g[3] - g[1]) / (2 * s.r))), i = 0; i <= m; i++) { var x = g[0] + (g[2] - g[0]) * i / m, y = g[1] + (g[3] - g[1]) * i / m; dots.push([x - s.r, y - s.r, x + s.r, y + s.r, s]); } });
    });
    var cells = new Map(), CELL = 48, cell = function(b, f) { for (var X = Math.floor(b[0] / CELL); X <= Math.floor(b[2] / CELL); X++) for (var Y = Math.floor(b[1] / CELL); Y <= Math.floor(b[3] / CELL); Y++) if (f(X * 4096 + Y)) return true; return false; };          // the dots by where they are, so that only those near a name are looked at
    dots.forEach(function(o) { cell(o, function(k) { var l = cells.get(k); if (l) l.push(o); else cells.set(k, [o]); }); });
    var under = LinesUnder(size), meets = function(a, b) { return a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]; };
    var fixed = function(b, s, tags) { var over = function(o) { return o[4] !== s && b[0] < o[2] && o[0] < b[2] && b[1] < o[3] && o[1] < b[3]; }; return boxes.some(tags ? function(o) { return !o.tag && over(o); } : over) || cell(b, function(k) { var l = cells.get(k); return l && l.some(over); }); }, named = function(b) { return names.some(function(o) { return meets(b, o.b); }); }, hits = function(b, s, tags) { return fixed(b, s, tags) || named(b); };
    // A name nearly as close to another stop as to its own could be read as that one's: the closer, the worse the spot
    var apart = function(b, o) { return Math.hypot(Math.max(b[0] - o.p.x, 0, o.p.x - b[2]), Math.max(b[1] - o.p.y, 0, o.p.y - b[3])); };
    var mixed = function(b, s, level) {          // level: which side of its stop it is level with, 1 or -1: then it is only taken for that of another on that side and the same level. Any other spot no nearer to its own stop than to another is none at all
        var worst = 0;
        if (s.look > 1 && stops.some(function(o) { return o !== s && apart(b, o) < (level ? 1 : 1.3) * apart(b, s); })) return Infinity;
        stops.forEach(function(o) { if (o !== s && !(level && (o.p.x - s.p.x) * level < 4)) worst = Math.max(worst, 1 - Math.hypot(Math.max(b[0] - o.p.x, 0, o.p.x - b[2]), (level ? 4 : 1) * Math.max(b[1] - o.p.y, 0, o.p.y - b[3])) / NAME_APART); });
        return worst * 0.4;
    };
    var astray = function(b, s, others) {          // how far a name is on the wrong side of a neighbor: one east of another is not to be read as west of it
        var mid = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2], worst = 0, past = function(o, at) {
            var d = [s.p.x - o.p.x, s.p.y - o.p.y], i = Math.abs(d[0]) > NAME_SIDE[3] * Math.abs(d[1]) ? 0 : Math.abs(d[1]) > NAME_SIDE[3] * Math.abs(d[0]) ? 1 : -1; if (i < 0 || Math.abs(d[i]) < 4 || Math.hypot(d[0], d[1]) > NAME_SIDE[0]) return;
            worst = Math.max(worst, Math.min(1, (at[i] - mid[i]) * Math.sign(d[i]) / NAME_SIDE[1]));
        };
        stops.forEach(function(o) { if (o !== s && o.look <= Math.max(1, s.look)) past(o, [o.p.x, o.p.y]); });
        (others || names).forEach(function(o) { if (o.s !== s && o.s.look <= Math.max(1, s.look)) past(o.s, [(o.b[0] + o.b[2]) / 2, (o.b[1] + o.b[3]) / 2]); });
        return worst * NAME_SIDE[2];
    };
    boxes = boxes.filter(function(o) { if (!o.tag || !labels.some(function(b) { return meets(b, o); })) return true; LineBadges.removeLayer(o.tag); return false; }).concat(labels);
    var measure = function(s) {          // what its name says, and how large
        var text = StopsLabel(s.keys), look = (z >= NAME_NEAR[0] ? NAME_LOOKS_NEAR : NAME_LOOKS)[far ? Math.max(3, s.look) : s.look], air = s.keys.some(function(k) { return IsAirport(Stations[k]); });
        Object.assign(s, {text: text, lk: look, air: air, w: Math.min(NameWidth(text, look), 400) + (air ? Math.round(look.px * 1.35) + 4 : 0), h: look.h});
    };
    var missed = [], options = function(s) {          // everywhere a stop's name may go, clear of all but the other names: beside it, or out to where a line from the stop ties them together
        if (s.opts) return s.opts; s.opts = [];
        var add = function(q, i, c, led) {
            var b = [q[0] - 2, q[1] - 2, q[0] + s.w + 2, q[1] + s.h + 2]; if (b[0] < 0 || b[1] < 0 || b[2] > size.x || b[3] > size.y || fixed(b, s)) return;
            if (!led) { c += mixed(b, s, i === 0 ? 1 : i === 1 ? -1 : 0); if (c === Infinity) return; }
            var on = under([b[0] + 4, b[1] + 4, b[2] - 4, b[3] - 4]), lead = led ? NameLead(s, b) : null; c += on ? 0.25 + on : 0;
            if (lead && LeadDots(lead).some(function(p) { return fixed([p[0] - 1, p[1] - 1, p[0] + 1, p[1] + 1], s); })) return;
            s.opts.push({s: s, q: q, b: b, i: i, c: c, lead: lead});
        };
        NAME_SPOTS.forEach(function(d, i) {
            var q = s.spots[i]; add(q, i, NAME_OFF[i]);
            var leads = s.look > 1 ? NAME_LEADS : MAIN_LEADS; leads.forEach(function(t) { add([q[0] + d[0] * t, q[1] + d[1] * t], i, 0.45 + t * 0.008, true); });
            if (!d[0]) (s.look > 1 ? [-0.35, 0.35] : [-0.35, -0.2, 0.2, 0.35]).forEach(function(k) { leads.forEach(function(t) { add([q[0] + s.w * k, q[1] + d[1] * t], i, 0.47 + t * 0.008, true); }); });
        });
        return s.opts;
    };
    stops.forEach(function(s) {          // the names still in place first: each stays until half of it is off the map or something is in its way
        var k = kept.get(s.id); if (!k || n >= NAMES_MAX) return;
        measure(s); if (k.w !== s.w || k.h !== s.h) return;
        var q = LMap.latLngToContainerPoint(k.ll), b = [q.x - 2, q.y - 2, q.x + s.w + 2, q.y + s.h + 2], x = q.x + s.w / 2, y = q.y + s.h / 2; if (x < 0 || y < 0 || x > size.x || y > size.y || fixed(b, s, true) || named(b)) return;
        var was = [s.ll, s.p]; if (s.plats) { s.ll = k.from; s.p = LMap.latLngToContainerPoint(k.from); }
        var o = {s: s, q: [q.x, q.y], b: b, i: k.i, c: k.c, lead: k.lead ? NameLead(s, b) : null};
        if (names.some(function(v) { return NamesClash(o, v); }) || (o.lead && LeadDots(o.lead).some(function(p) { return fixed([p[0] - 1, p[1] - 1, p[0] + 1, p[1] + 1], s, true); }))) { s.ll = was[0]; s.p = was[1]; return; }
        boxes = boxes.filter(function(t) { if (!t.tag || !meets(b, t)) return true; LineBadges.removeLayer(t.tag); return false; });
        s.spots = NAME_SPOTS.map(function(d) { return NameSpot(s, d, s.w, s.h); }); names.push(o); stay.add(s); n++;
    });
    stops.forEach(function(s) {
        if (n >= NAMES_MAX || stay.has(s)) return;
        measure(s); var w = s.w, h = s.h, x = s.p.x, y = s.p.y;
        if (s.plats) {          // beside its platforms where there is room along them, the nearer their middle the better
            var place = null; SignSpots(s).filter(function(q) { return q[0] > 0 && q[1] > 0 && q[0] < size.x && q[1] < size.y; }).reduce(function(l, q) { if (l.length < SIGN_TRIES && !l.some(function(o) { return Math.hypot(o[0] - q[0], o[1] - q[1]) < SIGN_STEP * 0.7; })) l.push(q); return l; }, []).forEach(function(q, k) {
                var at = {p: L.point(q[0], q[1]), r: s.r, segs: s.segs};
                NAME_SPOTS.forEach(function(d, i) {
                    var c = NAME_OFF[i] + k * 0.03; if (place && c >= place.c) return;
                    var o = NameSpot(at, d, w, h), b = [o[0] - 2, o[1] - 2, o[0] + w + 2, o[1] + h + 2]; if (b[0] < 0 || b[1] < 0 || b[2] > size.x || b[3] > size.y || hits(b, s)) return;
                    var on = under(b); c += on ? 0.25 + on : 0; if (!place || c < place.c) place = {c: c, p: at.p};
                });
            });
            if (place) { s.p = place.p; s.ll = LMap.containerPointToLatLng(s.p); x = s.p.x; y = s.p.y; }
        }
        var spots = NAME_SPOTS.map(function(d) { return NameSpot(s, d, w, h); }); s.spots = spots.slice();
        // Further out, past the edge of the lines the stop is on (they may be much wider than its dot) and clear of the names and dots already there, when that is not far; else clear of the lines alone, else where it was
        var slide = function(q, d) {
            var off = null;
            for (var t = 0; t <= NAME_SLIDE[0]; t += 2) for (var way = d[0] ? 0 : 1; way < (d[1] ? 2 : 1); way++) { var X = q[0] + (way ? 0 : d[0] * t), Y = q[1] + (way ? d[1] * t : 0); if (under([X - 2, Y, X + w + 2, Y + h])) continue; if (!hits([X - 2, Y - 2, X + w + 2, Y + h + 2], s)) return [X, Y, t]; off = off || [X, Y, t]; }
            return off || [q[0], q[1], 0];
        };
        var best = null, order = [0, 1, 2, 3, 4, 5, 6, 7];          // the first place clear of the lines, else the one with least of them under it, in a stronger glow. The selected station's: on its right wherever there is room, even over a little of a line
        for (var j = 0; j < order.length && !(best && !best.c); j++) {
            var i = order[j], q = spots[i] = slide(spots[i], NAME_SPOTS[i]), b = [q[0] - 2, q[1] - 2, q[0] + w + 2, q[1] + h + 2]; if (hits(b, s) || b[0] < 0 || b[2] > size.x) continue;
            var on = under([b[0] + 4, b[1] + 4, b[2] - 4, b[3] - 4]), c = (on ? (s.sel ? 0 : 0.25) + on : 0) + mixed(b, s, i === 0 ? 1 : i === 1 ? -1 : 0) + NAME_OFF[i] + astray(b, s) + q[2] * NAME_SLIDE[1] + (s.sel && NAME_SPOTS[i][0] < 1 ? 2 : 0); if (c < (best ? best.c - 0.02 : Infinity)) best = {c: c, i: i, q: q, b: b};
        }

        if (!best && s.look <= 1) {          // a main station keeps its name even where only a line's tag or lesser stops' dots are in the way: the tag goes, and the name covers as few of the dots as it can
            for (j = 0; j < 8; j++) { q = spots[j]; b = [q[0] - 2, q[1] - 2, q[0] + w + 2, q[1] + h + 2]; if (b[0] < 0 || b[2] > size.x || named(b) || boxes.some(function(o) { return !o.tag && meets(b, o); })) continue; var under0 = dots.filter(function(o) { return o[4] !== s && meets(b, o); }); if (under0.some(function(o) { return !(o[4].look > 1); })) continue; var few = new Set(under0.map(function(o) { return o[4]; })).size + under(b) / 2; if (!best || few < best.c) best = {c: few, i: j, q: q, b: b}; }
            if (best) boxes = boxes.filter(function(o) { if (!o.tag || !meets(best.b, o)) return true; LineBadges.removeLayer(o.tag); return false; });
        }

        if (!best && s.plats) {          // no room beside them: on the platforms, clear of the lines' tags if it can be; else the tags in its way go
            SignSpots(s).some(function(q) {
                var o = [q[0] - w / 2, q[1] - h / 2], b = [o[0] - 2, o[1] - 2, o[0] + w + 2, o[1] + h + 2]; if (b[0] < 0 || b[1] < 0 || b[2] > size.x || b[3] > size.y || hits(b, s, true)) return false;
                var clear = !boxes.some(function(t) { return t.tag && meets(b, t); }); if (clear || !best) best = {c: 0, i: 2, q: o, b: b, on: L.point(q[0], q[1])};
                return clear;
            });
            if (best) { s.p = best.on; s.ll = LMap.containerPointToLatLng(s.p); boxes = boxes.filter(function(o) { if (!o.tag || !meets(best.b, o)) return true; LineBadges.removeLayer(o.tag); return false; }); }
        }

        if (best) { names.push(Object.assign(best, {s: s})); n++; } else missed.push(s);
    });
    names.filter(function(o) { return !stay.has(o.s) && astray(o.b, o.s) > 0.1; }).forEach(function(o) { o.s.had = o; names.splice(names.indexOf(o), 1); n--; o.c = 0; missed.push(o.s); });          // these look for a better place too, and keep their own if there is none
    missed.sort(function(a, b) { return a.rank - b.rank; }).forEach(function(s) {          // no spot left beside it: one further out, tied to its stop by a thin line, or the spot of a name that can go elsewhere, whichever is the better
        if (n >= NAMES_MAX || (z < LEADS_ZOOM && !s.had && s.look > 1)) return;
        var best = null, free = function(a, but) { return !names.some(function(o) { return but.indexOf(o) === -1 && NamesClash(a, o); }); };
        options(s).forEach(function(a) {
            if (best && a.c >= best.c) return;
            var c = a.c + astray(a.b, s); if (best && c >= best.c) return;
            var out = names.filter(function(o) { return NamesClash(a, o); }), moved = []; if (out.length > 2 || out.some(function(o) { return stay.has(o.s) && !(s.look <= 1 && o.s.look > 1); })) return;
            if (out.every(function(o) {
                var to = null; options(o.s).forEach(function(m) { if (m.c < (to ? to.c : Infinity) && astray(m.b, o.s) <= astray(o.b, o.s) && !NamesClash(m, a) && !moved.some(function(v) { return NamesClash(m, v); }) && free(m, out)) to = m; });
                if (to) { moved.push(to); c += 0.15 + Math.max(0, to.c - o.c); } return to;
            }) && (!best || c < best.c)) best = {c: c, a: a, out: out, moved: moved};
        });
        if (best) { names = names.filter(function(o) { return best.out.indexOf(o) === -1; }).concat(best.a, best.moved); n++; } else if (s.had && !names.some(function(o) { return NamesClash(s.had, o); })) { names.push(s.had); n++; }
    });
    // Every name that does not plainly sit at its own stop gets its line. Where another name or stop is in the way of that, the name goes to another place that is plain, or else is left out: better none than one read as the next stop's
    var tie = function(o) {          // false: it needs a line and there is no way for one
        if (o.lead) return true;
        var s = o.s, own = apart(o.b, s), to = NameLead(s, o.b); if (Math.hypot(to[2] - to[0], to[3] - to[1]) <= NAME_LOOSE[0] && !stops.some(function(t) { return t !== s && apart(o.b, t) < NAME_LOOSE[1] * own; })) return true;
        if (LeadDots(to).some(function(p) { var b = [p[0] - 1, p[1] - 1, p[0] + 1, p[1] + 1]; return fixed(b, s) || names.some(function(v) { return v.s !== s && meets(b, v.b); }); })) return false;
        o.lead = to; o.reach = null; return true;
    };
    names.filter(function(o) { return !tie(o); }).forEach(function(o) {
        var others = names.filter(function(v) { return v !== o; }), to = null;
        options(o.s).map(function(a) { return [a.c + astray(a.b, o.s, others), a]; }).sort(function(a, b) { return a[0] - b[0]; }).map(function(a) { return a[1]; }).some(function(a) { if (others.some(function(v) { return NamesClash(a, v); }) || !tie(a) || others.some(function(v) { return NamesClash(a, v); })) return false; to = a; return true; });
        if (to) names = others.concat(to); else if (o.s.look > 1 && !o.s.sel) names = others;
    });
    names.forEach(function(o) {
        var s = o.s, q = o.q, i = o.i, look = s.lk, lead = o.lead;
        NamesKept.at.set(s.id, {ll: LMap.containerPointToLatLng(q), from: s.ll, w: s.w, h: s.h, i: i, c: o.c, lead: !!lead});
        var d = lead && Math.hypot(lead[2] - lead[0], lead[3] - lead[1]) > 5 ? '<i style="left:' + (lead[0] - q[0]).toFixed(1) + 'px;top:' + (lead[1] - q[1]).toFixed(1) + 'px;width:' + Math.hypot(lead[2] - lead[0], lead[3] - lead[1]).toFixed(1) + 'px;transform:rotate(' + Math.atan2(lead[3] - lead[1], lead[2] - lead[0]).toFixed(3) + 'rad)"></i>' : '';
        StationNames.addLayer(L.marker(s.ll, {pane: 'stationNamePane', interactive: false, keyboard: false, icon: L.divIcon({className: 'StationName N' + s.look + (z >= NAME_NEAR[0] ? ' Near' : '') + (under(o.b) > 0.04 ? ' Over' : '') + (i === 1 || i > 5 ? ' Left' : i === 2 || i === 3 ? ' Mid' : ''), html: d + '<span style="font-size:' + look.px + 'px;font-weight:' + look.wt + '">' + EscapeHtml(s.text) + (s.air ? Ico('plane', Math.round(look.px * 1.35)) : '') + '</span>', iconSize: [s.w, s.h], iconAnchor: [s.p.x - q[0], s.p.y - q[1]]})}));
    });
    if (focus && !picked && (Modes[focus.ModeId] || {}).Badge !== 'Operator') PlaceBigBadge(focus, size, boxes.concat(names.map(function(o) { return o.b; }), dots));
}

function InitTools() {
    InitWalking(); InitBackButton();
    L.control.scale({position: 'bottomleft', maxWidth: 110, imperial: false}).addTo(LMap);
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
