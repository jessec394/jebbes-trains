// The maps underneath, and the lines over them, side by side where they share track

var BasemapName = 'Light';
function FlightColor() { return BasemapName === 'Light' ? '#334155' : '#ffffff'; }          // a flight's dashes: light ones on the dark maps
function SwitchBasemapMark() { LMap.eachLayer(function(l) { if (l.options.flight) l.setStyle({color: FlightColor()}); }); document.querySelectorAll('#TravelStyles button[data-map], #MapThumbs button').forEach(function(b) { var on = b.dataset.map === BasemapName; b.classList.toggle('active', on); b.setAttribute('aria-pressed', on); }); }

function SwitchBasemap(Name) {
    if (!BasemapLayers[Name]) return;
    BasemapName = Name;          // the Glow view is called Blank on its button: no map underneath
    document.body.dataset.map = Name;
    SwitchBasemapMark(); TravelUnder();
    Object.keys(BasemapLayers).forEach(function(N) {
        if (N === Name) BasemapLayers[N].addTo(LMap);
        else LMap.removeLayer(BasemapLayers[N]);
    });
    MapLabels();
    var lock = !!(window.Travel && Travel.locked); if (lock) TravelLock(false);          // the travelling zoom lock kept through the Glow view's own zooming
    SetGlowMode(Name === 'Glow'); if (True.el) TrueMoved();
    if (lock) { TravelLock(true); TravelView(); }
}

// Satellite pictures have no names of their own: zoomed out, those of cities are drawn on them, under the lines and stations as on the light map
var CITY_NAMES_ZOOM = 10, _cityNames = null;          // closer than this our own station names take over
function CityNames() {
    var base = BasemapLayers.Light; if (!LMap || !base || !base._url) return;
    if (BasemapName !== 'Satellite' || SelectedId) { if (_cityNames) LMap.removeLayer(_cityNames); return; }
    if (!_cityNames) {
        var p = LMap.createPane('cityNamePane'); p.style.zIndex = 250; p.style.pointerEvents = 'none';
        _cityNames = L.tileLayer(base._url.replace('light_all', 'dark_only_labels'), {pane: 'cityNamePane', subdomains: base.options.subdomains, maxZoom: CITY_NAMES_ZOOM, attribution: base.options.attribution}); HealTiles(_cityNames);
    }

    _cityNames.addTo(LMap);
}

// While a line is selected the map's own names go, so only those of its stations are left to read; so do they at the zooms where street names would crowd the stations' (the pictures have all names or none). The same map without them is laid over it, and each leaves once the other is there
var STREET_NAMES = [13, 17];          // from the first of these zooms the map names streets; from the second they are shown
var _plainMap = null;
function MapLabels() {
    var base = BasemapLayers.Light, z = LMap ? Math.round(LMap.getZoom()) : 0, plain = BasemapName === 'Light' && !Travelling() && (!!SelectedId || z >= STREET_NAMES[0] && z < STREET_NAMES[1]); if (!LMap || !base || !base._url) return;
    CityNames();
    if (!_plainMap) {
        if (!plain) return;
        var o = base.options; _plainMap = L.tileLayer(base._url.replace('light_all', 'light_nolabels'), {subdomains: o.subdomains, maxZoom: o.maxZoom, maxNativeZoom: o.maxNativeZoom, attribution: o.attribution, zIndex: 2}); HealTiles(_plainMap);
        _plainMap.on('load', MapLabels); base.on('load', MapLabels);
    }

    if (BasemapName !== 'Light') { LMap.removeLayer(_plainMap); return; }
    var on = plain ? _plainMap : base, off = plain ? base : _plainMap;
    if (!LMap.hasLayer(on)) on.addTo(LMap);
    if (!on.isLoading() && LMap.hasLayer(off)) LMap.removeLayer(off);
}

// A map tile that failed to load (a busy tile server, or a request cut short while the map follows a train) is asked for again a few times, rather than left blank until the zoom changes
var TILE_RETRIES = 5, BASEMAP_MAX_ZOOM = 20;          // past their own last level the tiles are enlarged, so close-set tracks (crossovers, platforms) can be told apart
function HealTiles(layer) {
    layer.on('tileerror', function(e) {
        var t = e.tile, n = (t._tries || 0) + 1; if (n > TILE_RETRIES) return;
        t._tries = n;
        setTimeout(function() { if (t.parentNode) { var u = layer.getTileUrl(e.coords); t.src = u + (u.indexOf('?') < 0 ? '?' : '&') + 'retry=' + n; } }, 500 * n);
    });
}

// Under the blank map's lines: coasts, and the borders of countries, states and provinces, on a canvas of their own drawn afresh only once the map has moved
var BORDER_COLORS = ['#4a515c', '#363c45'], BORDER_FADE = [[9.5, 11.5], [11.5, 13.5]];          // coasts and countries, then states and provinces; the shapes are too rough for close up, so each fades out between these zooms
var Borders = null, _bordersAsked = false;          // [coasts, between subdivisions, between countries][line] = {p: [x, y, ...] on a world one unit wide, and its bounds}
function AskBorders() {          // assets/borders.js, fetched the first time the blank map or the map of airports is shown
    if (_bordersAsked) return; _bordersAsked = true;
    var s = document.createElement('script'); s.src = BordersFile;
    s.onerror = function() { s.remove(); _bordersAsked = false; };          // asked for again the next time
    document.head.appendChild(s);
}
function AddBorders(d) {
    AtlasBorders(d);
    Borders = d.Lines.slice(0, 3).map(function(lines) {
        return lines.map(function(q) {
            var p = new Float64Array(q.length), x = 0, y = 0, b = [Infinity, Infinity, -Infinity, -Infinity];
            for (var i = 0; i < q.length; i += 2) {
                x += q[i]; y += q[i + 1];
                var X = x * d.Unit / 360 + 0.5, s = Math.sin(y * d.Unit * Math.PI / 180), Y = 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
                p[i] = X; p[i + 1] = Y; b[0] = Math.min(b[0], X); b[1] = Math.min(b[1], Y); b[2] = Math.max(b[2], X); b[3] = Math.max(b[3], Y);
            }

            return {p: p, b: b};
        });
    });
    if (BasemapName === 'Glow') BasemapLayers.Glow.eachLayer(function(l) { if (l._map) l._update(); });
}

var BorderLines = L.Renderer.extend({
    options: {pane: 'tilePane', padding: 0.3, attribution: 'Borders <a href="https://www.geoboundaries.org">geoBoundaries</a>'},
    _initContainer: function() {
        this._container = document.createElement('canvas');
        AskBorders();
    },
    _destroyContainer: function() { L.DomUtil.remove(this._container); delete this._container; },          // Leaflet calls it as the blank map is left
    _updatePaths: function() {},
    _update: function() {
        if (this._map._animatingZoom && this._bounds) return;
        L.Renderer.prototype._update.call(this);
        var c = this._container, min = this._bounds.min, size = this._bounds.getSize(), dpr = window.devicePixelRatio > 1 ? 2 : 1, z = this._map.getZoom();
        L.DomUtil.setPosition(c, min);
        c.width = dpr * size.x; c.height = dpr * size.y; c.style.width = size.x + 'px'; c.style.height = size.y + 'px';
        if (!Borders || z >= BORDER_FADE[1][1]) return;
        var ctx = c.getContext('2d'), k = 256 * Math.pow(2, z), o = this._map.getPixelOrigin().add(min), x0 = o.x / k, y0 = o.y / k, x1 = x0 + size.x / k, y1 = y0 + size.y / k, near = 0.8 / k;
        ctx.scale(dpr, dpr); ctx.lineJoin = 'round'; ctx.lineWidth = 1;
        [1, 2, 0].forEach(function(kind) {          // coasts last, over the ends of the borders that meet them
            var f = BORDER_FADE[kind % 2]; ctx.globalAlpha = Math.max(0, Math.min(1, (f[1] - z) / (f[1] - f[0]))); if (!ctx.globalAlpha) return;
            ctx.beginPath();
            Borders[kind].forEach(function(l) {
                var b = l.b, p = l.p; if (b[0] > x1 || b[2] < x0 || b[1] > y1 || b[3] < y0 || Math.max(b[2] - b[0], b[3] - b[1]) < 2 * near) return;
                var lx = p[0], ly = p[1]; ctx.moveTo((lx - x0) * k, (ly - y0) * k);
                for (var i = 2, n = p.length; i < n; i += 2) {
                    if (i < n - 2 && Math.abs(p[i] - lx) < near && Math.abs(p[i + 1] - ly) < near) continue;          // less than a pixel on
                    lx = p[i]; ly = p[i + 1]; ctx.lineTo((lx - x0) * k, (ly - y0) * k);
                }
            });
            ctx.strokeStyle = BORDER_COLORS[kind % 2]; ctx.stroke();
        });
    }
});

// The Glow view, called Blank on its button: no map underneath, dark grey, and zoom without fixed levels
var GlowMode = false, GLOW_BG = '#17191d';
function SetGlowMode(on) {
    if (on === GlowMode || !LMap) return;
    GlowMode = on;
    LMap.getContainer().classList.toggle('GlowMap', on);
    LMap.options.zoomSnap = on ? 0 : 1;          // smooth zoom here; back to whole levels for the map tiles
    LMap.options.zoomDelta = on ? 0.5 : 1;
    LMap.options.wheelPxPerZoomLevel = on ? 110 : 60;
    if (on) { LMap.scrollWheelZoom.disable(); LMap.getContainer().addEventListener('wheel', OnGlowWheel, {passive: false}); }
    else { LMap.getContainer().removeEventListener('wheel', OnGlowWheel); LMap.scrollWheelZoom.enable(); }
    if (!on && LMap.getZoom() % 1) LMap.setZoom(Math.round(LMap.getZoom()), {animate: false});
    RedrawCanvasPaths(); ScheduleLineBadges();          // the badges take the colours lifted for the dark too
}

// Lines either as they are or interlined (modes sharing a corridor laid side by side, any of them broken out route by route): on any map style, each visit starting from the same view
var InterlineMode = false, SplitModes = new Set(), SplitNext = null;          // SplitNext: the modes to be broken out once the lanes for it are worked out; until then the map stays as it is
function SetLineStyle(style) {
    if (!LMap) return;
    var on = style === 'interlined' || style === 'routes';
    InterlineMode = on;
    if (!SetLineStyle.hooked) { SetLineStyle.hooked = true; LMap.on('zoomend moveend', ScheduleGlowGeometry); LMap.on('zoomanim', function(e) { if (!GlowLayoutFits() || !LanesShown().length) return; var a = LMap.project(e.center, e.zoom).subtract(LMap.getSize().divideBy(2)); LaneJobs = []; LanesAhead(e.zoom, L.bounds(a, a.add(LMap.getSize())), function() {}); }); }          // lines drawn since take their shape too
    RelayLines(SplitModes.size > 0);
    RenderSplitModes();
}

// Lines laid out again for the view now chosen: in their colours (recoloured when routes are broken out or put back), along the layout for it once worked out
function RelayLines(recolor) {
    if (recolor) ApplyLineColors();
    if (GlowLayoutFits()) { ApplyGlowGeometry(); RedrawGlowLines(); ScheduleStationDots(); }          // the lines keep their clean shape; only the lanes come and go (and the stops on them follow)
    else setTimeout(ApplyGlowGeometry, 30);
}

function StartLanes() {          // the lanes of the first view asked for as soon as its lines are known, so they are worked out while the rest of the page is set up. Interlined, every local mode broken out route by route and intercity kept by mode
    SplitModes = new Set(Object.keys(ModesOrder || {}).filter(function(m) { return (Modes[m] || {}).Badge !== 'Operator'; }).map(String));
    InterlineMode = true;
    setTimeout(MarkLanesLaid, LANES_WAIT_MS);
    RequestGlowLayout();
}

function InitLineStyle() {
    SetLineStyle('interlined');
}

// Interlined, a mode broken out shows each of its routes in its own lane and colour; the others stay one lane in the mode's colour
function SplitRoute(e) { return InterlineMode && SplitModes.has(String(e.ModeId)); }
function LaneKey() { return InterlineMode && 'split|' + Array.from(SplitModes).sort().join('|'); }          // which lanes a layout keeps: by mode, or by route for the modes broken out
function SetModeSplit(modes, on) {          // modes broken out route by route (on) or drawn as one lane each, all at once
    var next = new Set(SplitNext || SplitModes); modes = modes.map(String).filter(function(m) { return on !== next.has(m); });
    if (!modes.length) return;
    modes.forEach(function(m) { if (on) next.add(m); else next.delete(m); });
    if (!InterlineMode || !LMap || !GlowLayoutFits()) { SplitModes = next; SplitNext = null; RenderSplitModes(); if (InterlineMode && LMap) RelayLines(true); return; }
    var was = SplitModes, key = LaneKey(); SplitModes = next; SplitNext = null;
    if (LaneKey() === key) { SplitModes = was; GlowPending = null; }          // back to what is on the map
    else if (!GlowLayoutsKept.some(function(l) { return l.reg === Registry && l.detail === LineDetail && l.routes === LaneKey(); })) { RequestGlowLayout(); SplitModes = was; SplitNext = next; }          // asked for as it is to be, shown by TakeSplit
    else { ApplyLineColors(); RequestGlowLayout(); }          // laid out before: both at once
    RenderSplitModes();
}

function TakeSplit() {          // the modes asked for are broken out now: their colours
    if (!SplitNext) return;
    SplitModes = SplitNext; SplitNext = null; ApplyLineColors(); RenderSplitModes();
}

function RenderSplitModes() {          // a switch for each mode: on, its routes each have a lane and color of their own; off, they share the mode's
    var box = document.getElementById('SplitModes');
    if (!box) return;
    document.getElementById('LineColors').hidden = !InterlineMode;
    if (!InterlineMode) return;
    var on = SplitNext || SplitModes, shown = Object.keys(ModesOrder || {}).filter(function(m) { return Registry.some(function(L) { return String(L.ModeId) === m; }); });
    document.getElementById('LineColorsNow').textContent = SplitNext ? '0%' : '';          // how far along the lanes are, where a switch was just flipped
    box.innerHTML = shown.map(function(m) {
        var md = Modes[m] || {}, name = EscapeHtml(md.Name || m), split = on.has(m), due = split !== SplitModes.has(m);
        return '<div class="ColorRow' + (due ? ' Due' : '') + '"' + (due ? ' aria-busy="true"' : '') + '>' + ModeTile(m, md, 13) + '<span>' + name + '</span><button class="ColorSwitch" role="switch" data-for="' + EscapeHtml(m) + '" aria-checked="' + split + '" aria-label="' + name + '"></button></div>';
    }).join('');
    box.onclick = function(e) {
        var row = e.target.closest('.ColorRow'), b = row && row.querySelector('.ColorSwitch'); if (!b) return;
        var id = b.dataset.for, top = box.parentNode.scrollTop;
        SetModeSplit([id], b.getAttribute('aria-checked') !== 'true');
        box.parentNode.scrollTop = top;
        var nb = box.querySelector('[data-for="' + CSS.escape(id) + '"]'); if (nb) nb.focus({preventScroll: true});          // drawn again: the same button keeps the focus
    };
}

// A line's colour as shown: its route's own where its mode is broken out, its mode's otherwise
function ColorRegistry(R, modes) { (R || []).forEach(function(e) { if (e.ModeColor == null) e.ModeColor = e.Color; e.Color = modes ? (modes[e.ModeId] || {}).Color || e.ModeColor : SplitRoute(e) && e.RouteColor ? e.RouteColor : e.ModeColor; }); }          // modes: the simplified plan, a rough sketch, every line in its mode's colour
function ColorDataSet(k) { var D = DataSets[k], m = k === 'simple' && D.Modes; ColorRegistry(D.Fantasy, m); ColorRegistry(D.Present, m); }
function ApplyLineColors() {
    Object.keys(DataSets).forEach(ColorDataSet);
    if (!Registry || !Registry.length) return;
    ForEachVisibleLine(function(Ln, Ly) { if (Ly.options.opacity >= 1) SetLayerStyle(Ly, {color: Ln.Color}); });          // faded lines stay grey
    BuildByMode(); RefreshStationDots();
    ScheduleLineBadges();
}

// Smooth zoom in the Glow view: the map eases toward where the wheel or trackpad is taking it, every frame, keeping the spot under the cursor still; what is drawn is only rescaled meanwhile, and laid out again once it settles
var GlowWheel = {on: false, goal: 0, raf: 0, timer: 0, moved: false, mouse: null, anchor: null};
function OnGlowWheel(e) {
    if (!GlowMode || !LMap || Travel.locked) return;
    L.DomEvent.preventDefault(e); L.DomEvent.stopPropagation(e);
    var W = GlowWheel;
    if (!W.on) { LMap._stop(); W.on = true; W.moved = false; W.goal = LMap.getZoom(); W.anchor = LMap.mouseEventToLatLng(e); W.raf = requestAnimationFrame(GlowWheelStep); }
    W.mouse = LMap.mouseEventToContainerPoint(e);
    W.goal = Math.max(LMap.getMinZoom(), Math.min(LMap.getMaxZoom(), W.goal + L.DomEvent.getWheelDelta(e) * 0.006));          // a mouse notch is about half a level; a trackpad glides
    clearTimeout(W.timer); W.timer = setTimeout(GlowWheelEnd, 160);
}

function GlowWheelStep() {
    var W = GlowWheel; if (!W.on) return;
    var z = LMap.getZoom(), nz = z + (W.goal - z) * 0.28, now = performance.now();
    if (W.drawn && W.drawn === W.last) W.cost = now - W.last;          // how long the frame after the last drawing took
    W.last = now;
    if (Math.abs(W.goal - nz) < 0.002) nz = W.goal;
    if (nz !== z) {
        var center = LMap.unproject(LMap.project(W.anchor, nz).subtract(W.mouse.subtract(LMap.getSize().divideBy(2))), nz);
        if (!W.moved) { LMap._moveStart(true, false); W.moved = true; }
        LMap._move(center, nz);
        if (now - (W.drawn || 0) > Math.max(80, 3 * (W.cost || 0))) {          // the lines drawn afresh every few frames, so they stay sharp while zooming; their lanes are laid out again, and the borders drawn, at the end
            W.drawn = now;
            ScaleGlowLines();
        }
    }

    W.raf = requestAnimationFrame(GlowWheelStep);
}

function GlowWheelEnd() {
    var W = GlowWheel;
    if (Math.abs(LMap.getZoom() - W.goal) > 0.002) { W.timer = setTimeout(GlowWheelEnd, 50); return; }          // still easing in
    W.on = false; cancelAnimationFrame(W.raf);
    if (W.moved) LMap._moveEnd(true);
}

function RedrawCanvasPaths() {          // the canvases draw again, in the colours for the map now under them
    LMap.eachLayer(function(l) { if (l instanceof L.Path && l._renderer instanceof L.Canvas) l.redraw(); });
}

// A line colour on the Blank map: very dark colours are lifted so they show on the dark grey
var _glowColors = {};
function GlowColor(c) {
    if (_glowColors[c]) return _glowColors[c];
    var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(c || '').trim()), out = c;
    if (m) {          // lifted in lightness only, so a deep colour (a navy, say) stays itself rather than turning grey
        var h = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1], r = parseInt(h.substr(0, 2), 16) / 255, g = parseInt(h.substr(2, 2), 16) / 255, b = parseInt(h.substr(4, 2), 16) / 255;
        var mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn, s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
        var hue = !d ? 0 : mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
        if (l < 0.38) {
            l = 0.46 + l * 0.2; var c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(hue % 2 - 1)), o = l - c / 2;
            var rgb = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][Math.floor(hue) % 6];
            out = '#' + rgb.map(function(v) { return ('0' + Math.round((v + o) * 255).toString(16)).slice(-2); }).join('');
        }
    }

    return (_glowColors[c] = out);
}

var LINE_ZOOM_SCALE = [11, 1.35, 0.5, 2.5];          // interlined, every line drawn thinner alike below this zoom, by this much each zoom out, down to this share of its width but never under this many pixels
var LOCAL_FAR = [10, 0.96, 2.6, 5];          // zoomed out past [0], local lines (all but the modes badged by operator: intercity and high-speed rail) get a little thinner still, to [1] of it with each zoom, but never under [2] pixels, and are drawn over the lines between cities (which are thinner: BETWEEN_THIN), so a big city's network stands out; one with less than [3] pixels to show is left out until nearer
var _localRail = null;
function IsLocalRail(m) {          // m: a mode, or a line's id
    if (!_localRail || _localRail.of !== Registry || _localRail.n !== Registry.length) { _localRail = {of: Registry, n: Registry.length, ids: new Map()}; Registry.forEach(function(e) { _localRail.ids.set(String(e.Id), e.ModeId); }); }
    var id = _localRail.ids.get(String(m)), md = Modes[id === undefined ? m : id]; return !!md && md.Badge !== 'Operator';
}

var LANE_YIELD = 0.75;          // one mode's thin lane makes way: beside lines it is no more than this share as wide as, it takes the lane next to them while they stay as they are, so a line between cities crossing a city's trunk never shoves it aside
function YieldsLane(m) {          // m: a mode, or a line's id: intercity rail, drawn as one lane
    if (IsLocalRail(m) || IsFastRail(m)) return false;
    var id = _localRail.ids.get(String(m)); return !SplitModes.has(String(id === undefined ? m : id));
}

var GUIDEWAY_Z = 14;          // zoomed out past this, peoplemovers and monorails and the lines beside them make no room for each other: a loop round an airport is no bigger on screen than the trunk there is wide, and moving over for it would tie the loop in a knot
function OnGuideway(m) {          // m: a mode, or a line's id: runs on a guideway of its own
    IsLocalRail(m); var id = _localRail.ids.get(String(m)); return !!LANE_TOGETHER[id === undefined ? m : id];
}

var FAST_FAR = [[6, 1.45], [9, 1]];          // and wider again further out than a city: [zoom, times as wide]
var FAST_WIDER = [[9, 1.7], [11, 1.4]];          // high-speed rail is drawn wider than its weight, so it stands out among the lines between cities: [zoom, times as wide] far out and close in
function IsFastRail(m) {          // m: a mode, or a line's id
    IsLocalRail(m); var id = _localRail.ids.get(String(m)), md = Modes[id === undefined ? m : id]; return !!md && md.Name === 'High-Speed Rail';
}

var BETWEEN_THIN = [[6, 0.5], [11, 1], [13, 1.4]];          // intercity rail steps back the further out the map is: [zoom, share of its width] far out, over a region and within a city (where it runs beside much wider lines and still has to be seen), so high-speed rail and the cities' own networks stand out from it

var BETWEEN_SPLIT_PX = 2.5;
function ModeOfLine(m) { IsLocalRail(m); var id = _localRail.ids.get(String(m)); return String(id === undefined ? m : id); }

var GlowStretch = null;          // while the lanes are drawn stretched, mid-zoom: {z: the zoom they were laid out at, k: how much larger they are now}
function LineWidthAt(w, z, m) {          // m: the line or its mode, where known
    if (GlowStretch) { var G = GlowStretch; GlowStretch = null; try { return G.k * LineWidthAt(w, G.z, m); } finally { GlowStretch = G; } }
    if (m != null && IsFastRail(m)) { var f = FAST_WIDER, t = Math.max(0, Math.min(1, (z - f[0][0]) / (f[1][0] - f[0][0]))); w *= f[0][1] + (f[1][1] - f[0][1]) * t; }
    if (!InterlineMode) return w;
    var v = Math.max(Math.min(w, LINE_ZOOM_SCALE[3]), w * Math.max(LINE_ZOOM_SCALE[2], Math.min(1, Math.pow(LINE_ZOOM_SCALE[1], z - LINE_ZOOM_SCALE[0]))));
    if (m == null) return v;
    if (IsFastRail(m)) { var o = FAST_FAR; return v * (o[0][1] + (o[1][1] - o[0][1]) * Math.max(0, Math.min(1, (z - o[0][0]) / (o[1][0] - o[0][0])))); }
    if (IsLocalRail(m)) return z < LOCAL_FAR[0] ? Math.max(LOCAL_FAR[2], v * Math.pow(LOCAL_FAR[1], LOCAL_FAR[0] - z)) : v;
    if (m != null && SplitModes.has(ModeOfLine(m))) return Math.max(v, Math.min(w, BETWEEN_SPLIT_PX));          // each of its lines in a color of its own: wide enough to tell them apart
    var b = BETWEEN_THIN, i = z > b[1][0] ? 1 : 0; return v * (b[i][1] + (b[i + 1][1] - b[i][1]) * Math.max(0, Math.min(1, (z - b[i][0]) / (b[i + 1][0] - b[i][0]))));
}

function HexRgb(c) {          // a #rrggbb or #rgb colour as [r, g, b] from 0 to 1, or null
    var m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(c || '').trim()); if (!m) return null;
    var h = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1];
    return [0, 2, 4].map(function(i) { return parseInt(h.substr(i, 2), 16) / 255; });
}

function Luminance(v) { return v.reduce(function(t, x, i) { return t + [0.2126, 0.7152, 0.0722][i] * (x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)); }, 0); }
var LIGHT_LINE = [0.3, 0.3, 0.6, 0.6];          // a line gets a darker edge on the light maps when lighter than [0] and greyer than [1] (its brightest and dullest channels this close), or lighter than [2] whatever its colour; the edge its colour times [3]
var _lineEdges = {};
function LineEdgeColor(c) {          // the darker edge a pale or very light line is drawn with, so it shows on the light map; null for any other
    if (c in _lineEdges) return _lineEdges[c];
    var v = HexRgb(c), l = v && Luminance(v), dull = v && Math.max.apply(null, v) - Math.min.apply(null, v) < LIGHT_LINE[1];
    return (_lineEdges[c] = v && ((l > LIGHT_LINE[0] && dull) || l > LIGHT_LINE[2]) ? '#' + v.map(function(x) { return ('0' + Math.round(x * LIGHT_LINE[3] * 255).toString(16)).slice(-2); }).join('') : null);
}

function DrawCasing(ctx, layer, px) {          // the edge drawn under a line: white on the light maps when interlined, so lanes read as separate strips and a crossing line passes over the other; dark on the Blank map
    var o = layer.options; if (!o.stroke || !(o.opacity > 0) || !o.weight) return;
    var w = px ? 2 * px : GlowMode ? 2 : InterlineMode && layer._glowId ? 2 * INTERLINE_CASING_PX : 0, same = ctx._lastColor === o.color; ctx._lastColor = o.color; if (!w) return;
    if (GlowMode && (same || GlowWheel.on)) return;          // dark on dark: under a line of its own color it cannot be seen, and while zooming it is left out (it only parts crossing lines, and takes longer than the lines themselves)
    ctx.save(); ctx.globalAlpha = o.opacity; ctx.lineWidth = o.weight + w; ctx.strokeStyle = GlowMode ? GLOW_BG : '#fff'; ctx.lineCap = o.lineCap; ctx.lineJoin = o.lineJoin; ctx.shadowBlur = 0;
    if (same) ctx.globalCompositeOperation = 'destination-over';          // lines of one colour drawn one after another (a lane's lines a pixel apart) go under each other's edge rather than cutting it hollow
    ctx.stroke(); ctx.restore();
}

var PassRun = null;          // the passes drawn so far of the lines of one color drawn one after another, which share their tracks: each is drawn once. {look, all: the passes, keys, spots: the ends done}
var EdgePass = null;          // 'edges': only the edges under the lines are being drawn; 'done': they have been, now the lines themselves (see _drawLines)
(function() {
    var fillStroke = L.Canvas.prototype._fillStroke;
    L.Canvas.prototype._fillStroke = function(ctx, layer) {
        var o = layer.options, w0 = o.weight; if (layer._glowId && this._map) o.weight = LineWidthAt(w0, this._map.getZoom(), layer._glowId);
        try { fillLine.call(this, ctx, layer); } finally { o.weight = w0; }
    };
    var fillLine = function(ctx, layer) {
        var o = layer.options, me = this, ch = !GlowMode && o.stroke && layer._glowId && !layer._passing && this._map && (GlowStretch ? GlowStretch.z : this._map.getZoom()) >= OWN_CASING_Z && LinePasses(layer._parts);          // (stretched, mid-zoom: only if they were laid out with their tracks apart)
        if (!layer._passing && layer._glowId) {
            var look = [o.color, o.weight, o.opacity, EdgePass].join('|'); if (!PassRun || PassRun.look !== look) PassRun = {look: look, all: [], keys: new Set(), spots: new Set()};
            if (ch) ch = ch.filter(function(c) { var k = c.map(function(r) { return r.map(function(p) { return Math.round(p.x) + ',' + Math.round(p.y); }).join(' '); }).join('|'); return !PassRun.keys.has(k) && PassRun.keys.add(k); });
        }

        if (ch) {          // its passes one at a time, each in its own white edge, so where one crosses another it passes over it rather than merging into it
            layer._passing = true;
            var path = function(rs) { ctx.beginPath(); rs.forEach(function(r) { r.forEach(function(p, i) { ctx[i ? 'lineTo' : 'moveTo'](p.x, p.y); }); }); }, R = o.weight + 2 * OWN_CASING_PX;
            try {
                ch.forEach(function(c) { path(c); ctx._lastColor = null; DrawCasing(ctx, layer, OWN_CASING_PX); fillLine.call(me, ctx, layer); });
                var all = PassRun.all; ch.forEach(function(c) { all.push({c: c, boxes: c.map(function(r) { var b = L.bounds(r); return [b.min.x - 2 * R, b.min.y - 2 * R, b.max.x + 2 * R, b.max.y + 2 * R]; })}); }); var seen = PassRun.spots, view = this._bounds;
                ch.forEach(function(c) {          // where one pass hands over to another, its edge would cut the other: those that meet there are drawn again, so the line runs on unbroken, and tracks merely close by keep their edges. Only the bit of each that shows there, and each spot once: a big station has hundreds
                    var l = c[c.length - 1]; [c[0][0], l[l.length - 1]].forEach(function(p) {
                        var spot = Math.round(p.x * 4) + '|' + Math.round(p.y * 4); if (seen.has(spot) || (view && (p.x < view.min.x - R || p.x > view.max.x + R || p.y < view.min.y - R || p.y > view.max.y + R))) return; seen.add(spot);
                        ctx.save(); ctx.beginPath(); ctx.arc(p.x, p.y, R, 0, 2 * Math.PI); ctx.clip();
                        var met = []; all.forEach(function(a) {
                            var by = []; a.c.forEach(function(r, ri) {
                                var b = a.boxes[ri]; if (p.x < b[0] || p.x > b[2] || p.y < b[1] || p.y > b[3]) return;
                                var d = Infinity, bits = [], bit = null; for (var i = 1; i < r.length; i++) { var e = L.LineUtil.pointToSegmentDistance(p, r[i - 1], r[i]); d = Math.min(d, e); if (e < 2 * R) { if (!bit) bits.push(bit = [r[i - 1]]); bit.push(r[i]); } else bit = null; }
                                var to = d < PASS_MEET_PX ? met : by; bits.forEach(function(q) { to.push(q); });
                            });
                            if (by.length) { path(by); ctx._lastColor = null; DrawCasing(ctx, layer, OWN_CASING_PX); fillLine.call(me, ctx, layer); }
                        });
                        if (met.length) { path(met); fillLine.call(me, ctx, layer); }
                        ctx.restore();
                    });
                });
            } finally { layer._passing = false; }
            return;
        }

        if (EdgePass !== 'done' && !layer._passing) DrawCasing(ctx, layer);          // (a pass has its edge already)
        if (EdgePass === 'edges') return;
        var edge = !GlowMode && o.stroke && layer._glowId && LineEdgeColor(o.color);
        if (edge) {          // a pale line drawn inside a darker edge of its own width, so it neither fades into the map nor crowds its neighbours
            var w0 = o.weight, e = Math.max(0.6, Math.min(1, w0 * 0.18));
            ctx.save(); ctx.globalAlpha = o.opacity; ctx.lineWidth = w0; ctx.strokeStyle = edge; ctx.lineCap = o.lineCap; ctx.lineJoin = o.lineJoin; ctx.stroke(); ctx.restore();
            o.weight = Math.max(0.5, w0 - 2 * e);
            try { return fillStroke.call(this, ctx, layer); } finally { o.weight = w0; }
        }

        if (!GlowMode || !o.stroke) return fillStroke.call(this, ctx, layer);
        var own = o.color; o.color = GlowColor(own);
        try { fillStroke.call(this, ctx, layer); } finally { o.color = own; }
    };
})();

// Line geometry on every map: each line curved and cleaned (its own tracks drawn as one while they would overlap), and when interlined, different modes sharing a corridor laid side by side (lines of one mode stay together)
var GLOW_REACH_M = 900;          // another mode this near and running the same way shares the corridor
var GLOW_APART_M = 4;            // further apart than this, the side each is on is simply where it is
var GLOW_GAP_PX = [2, 1];        // between the lanes of a bundle on screen, in the Glow view (each line's casing, so the strokes sit edge to edge like one striped ribbon) and on the other maps
var OWN_CASING_PX = 1.5, PASS_MEET_PX = 1, OWN_CASING_Z = 16;          // a line's passes drawn apart (crossovers, other platforms) each get a white edge this wide from this zoom in, as in the tracer

// A line's drawn pieces joined end to end into passes -> the passes, or null for a single one
function LinePasses(parts) {
    if (!parts || parts.length < 2) return null;
    var near = function(a, b) { return Math.abs(a.x - b.x) + Math.abs(a.y - b.y) < 1.5; }, ch = [];
    parts.forEach(function(r) { var c = ch.find(function(c) { var l = c[c.length - 1]; return near(l[l.length - 1], r[0]); }); if (c) c.push(r); else ch.push([r]); });
    return ch.length > 1 ? ch : null;
}

var INTERLINE_CASING_PX = 1;     // the white edge of each interlined line on the light maps: the gap between lanes shows as a white hairline
var LANE_SIDE = [0.45, 0.55];          // of the distance two strokes would touch at
var GLOW_PULL = [1, 1.25];         // modes this near on screen (times the distance their strokes would touch at) are drawn as one even ribbon round their middle; this far apart, each on its own track
var GLOW_BEND_COS = 0.94, GLOW_BEND_M = [25, 15, 25];          // a track bends sharply where it turns 20° or more at a point; one this near to a straight track counts, the points for it no closer together than this, and this far before and after it
var GLOW_WAY_M = 20, GLOW_WAY_COS = 0.87, GLOW_LEG_M = 200;          // a track's own direction is read over this far either way, and used where it is 30° or more off the way it goes over a longer stretch
var GLOW_EASE_M = 80;            // lanes ease in and out over about this far along the track, so lanes change sharply at junctions however far in
var GLOW_CROSS_M = 15;           // another mode this far to one side, then this far to the other, has crossed: each side of the crossing decides its own lane
var SPREAD_M = [2500, 120, 20, 400];            // a line's two tracks that spread apart for no longer than the first, no further than the second (and at least the third), are still its pair; over less than the last they are a station's tracks fanning out
var GLOW_FAR_M = 150;            // a side decided further along the track than this gives way to where the two really are
var GLOW_LOOP_M = 10000, GLOW_LOOP_TURN = Math.PI * 1.25;         // where two modes part, the stretch they shared is still a loop (the outside rule) only when it turns this far round (radians) in no more than this
var GLOW_PART_M = 400;           // where two modes part, how far along the other's track is looked for which side it heads off to
var LANE_TOGETHER = {Peoplemover: 1, Monorail: 1};          // lines of these kinds run on guideways of their own: no line of another kind is drawn between two of one operator's
var GLOW_FLIP_M = 3000;         // a lane side held for less than this along the track, between stretches on the other side, is taken for the side around it
var GlowLayout = null, _glowApplyT = null, GlowLayoutsKept = [], GLOW_LAYOUTS_KEPT = 4;          // the last few layouts, by set of lines and view

function GlowStops(e) { return (e.AllLineStations || []).map(function(k) { return Stations[k] && Stations[k].Location; }).filter(Boolean); }          // where a line stops

// Once per set of lines: each path filled in along its traced track, and at every point the lane it takes among the other modes there
var LANE_WORK = [760, 310, 1480, 510, 1330, 1630, 1690, 250, 750];          // how much of the work each pass over the lines is, for the progress shown while it goes on
function BuildGlowLayout(reg, plat, tell) {          // tell: given how much is done, from 0 to 1, as it goes
    var pass = 0, doneWork = 0, allWork = LANE_WORK.reduce(function(t, w) { return t + w; }, 0), told = 0;
    var passed = function(part) { var f = (doneWork + part * LANE_WORK[pass]) / allWork; if (tell && f - told >= 0.01) tell(told = f); if (part >= 1) doneWork += LANE_WORK[pass++]; };
    var eachPath = function(fn) { var all = own.reduce(function(t, p) { return t + p.n; }, 0), at = 0; own.forEach(function(p) { fn(p); at += p.n; if (at < all) passed(at / all); }); passed(1); };          // every path in turn, by its number of points
    var dist = function(a, b) { return Math.sqrt(a * a + b * b); };          // Math.hypot is several times slower, and this is asked millions of times
    var kin = {}, thin = {}; reg.forEach(function(e) { if (e.Kin) kin[e.ModeId] = e.Kin; if (e.Thin) thin[e.ModeId] = 1; });
    var crs = L.CRS.EPSG3857, parts = [], bySig = new Map(), rank = {}, modeW = {}, stops = new Map(), STOP_CELL = 300;
    reg.forEach(function(e) { modeW[e.ModeId] = Math.max(modeW[e.ModeId] || 0, e.Weight || 3); });          // a mode's lane is as wide as its widest line
    reg.forEach(function(e) {          // every mode's stops, by cell
        var g = stops.get(e.ModeId) || stops.set(e.ModeId, new Map()).get(e.ModeId);
        (e.Stops || GlowStops(e)).forEach(function(q) { var P = crs.project(L.latLng(q[0], q[1])), c = Math.floor(P.x / STOP_CELL) + ',' + Math.floor(P.y / STOP_CELL); (g.get(c) || g.set(c, []).get(c)).push([P.x, P.y]); });
    });

    var stopsNear = function(m, x, y, r) {
        var g = stops.get(m), out = [], cx = Math.floor(x / STOP_CELL), cy = Math.floor(y / STOP_CELL); if (!g) return out;
        for (var i = -1; i <= 1; i++) for (var j = -1; j <= 1; j++) (g.get((cx + i) + ',' + (cy + j)) || []).forEach(function(q) { if (dist(q[0] - x, q[1] - y) <= r) out.push(q); });
        return out;
    };
    Object.keys(ModesOrder || {}).forEach(function(m, i) { rank[m] = i; });
    var BEND_CELL = 150, bends = new Map(), bendKey = function(x, y) { return (Math.floor(x / BEND_CELL) + 150000) * 1000000 + Math.floor(y / BEND_CELL) + 150000; };          // where any track bends sharply: a straight track right beside another line's bend gets a point there and just before and after it, so where the two part is seen however far apart its own vertices are
    if (LineDetail === 'detailed') reg.forEach(function(e) {
        (e.Paths || []).forEach(function(pl) {
            for (var i = 2; i + 3 < pl.length; i += 2) {
                var c = Math.cos(pl[i] * Math.PI / 180), ux = (pl[i + 1] - pl[i - 1]) * c, uy = pl[i] - pl[i - 2], vx = (pl[i + 3] - pl[i + 1]) * c, vy = pl[i + 2] - pl[i], d = dist(ux, uy) * dist(vx, vy); if (!d || (ux * vx + uy * vy) / d > GLOW_BEND_COS) continue;
                var q = crs.project(L.latLng(pl[i], pl[i + 1])), key = bendKey(q.x, q.y), l = bends.get(key); if (!l) bends.set(key, l = []);
                var had = l.find(function(b) { return Math.abs(b[0] - q.x) + Math.abs(b[1] - q.y) < 1; }); if (!had) l.push([q.x, q.y, e.ModeId]); else if (had[2] !== e.ModeId) had[2] = null;          // [x, y, the one mode that bends there]
            }
        });
    });
    var bendsBy = new Map(); bends.forEach(function(l) { l.forEach(function(q) { for (var i = -1; i <= 1; i++) for (var j = -1; j <= 1; j++) { var c = bendKey(q[0] + i * BEND_CELL, q[1] + j * BEND_CELL); (bendsBy.get(c) || bendsBy.set(c, []).get(c)).push(q); } }); });          // each bend in its own cell and the eight around it, so one look finds all of them near a spot
    var bendsBeside = function(ax, ay, bx, by, mode, close) {          // how far along from a to b, no nearer than GLOW_BEND_M[1] to either end or each other
        var len = dist(bx - ax, by - ay), out = []; if (len < 2 * GLOW_BEND_M[1]) return out;
        close.forEach(function(q) {
            if (q[2] === mode) return;
            var t = ((q[0] - ax) * (bx - ax) + (q[1] - ay) * (by - ay)) / len, off = Math.abs((q[0] - ax) * (by - ay) - (q[1] - ay) * (bx - ax)) / len;
            if (off < GLOW_BEND_M[0]) [t - GLOW_BEND_M[2], t, t + GLOW_BEND_M[2]].forEach(function(t) { if (t >= GLOW_BEND_M[1] && t <= len - GLOW_BEND_M[1]) out.push(t / len); });
        });
        out.sort(function(a, b) { return a - b; }); return out.filter(function(t) { if (this.at !== undefined && (t - this.at) * len < GLOW_BEND_M[1]) return false; this.at = t; return true; }, {});
    };
    reg.forEach(function(e) {
        (e.Paths || []).forEach(function(pl, pi) {
            var np = pl.length / 2; if (np < 2) return;
            var sum = 0; for (var i = 0; i < pl.length; i++) sum = (sum * 31 + pl[i] * 1e6) % 1e12;
            var sig = e.ModeId + '|' + np + '|' + sum, had = (bySig.get(sig) || []).find(function(t) { for (var i = 0; i < pl.length; i++) if (t.pl[i] !== pl[i]) return false; return true; });          // a pattern drawn twice (point for point) is laid out once
            if (had) { parts.push({id: e.Id, pi: pi, same: had.p}); return; }
            var PX = new Float64Array(np), PY = new Float64Array(np), len = 0;
            for (var i = 0; i < np; i++) { var q = crs.project(L.latLng(pl[2 * i], pl[2 * i + 1])); PX[i] = q.x; PY[i] = q.y; if (i) len += dist(PX[i] - PX[i - 1], PY[i] - PY[i - 1]); }
            // the traced track itself, every vertex kept (it goes through stations and platforms exactly as traced; curves are rounded only on screen, see GlowSmooth), long gaps between vertices filled in
            var step = LineDetail === 'detailed' ? Math.max(40, Math.min(120, len / 80)) : Math.max(120, Math.min(1500, len / 80));          // traced track: close enough that lines on neighbouring tracks find each other all along
            var xs = [PX[0]], ys = [PY[0]], ss = [0], x1 = PX[0], y1 = PY[0], at = 0;
            for (var j = 1; j < np; j++) {
                var x2 = PX[j], y2 = PY[j], seg = dist(x2 - x1, y2 - y1); if (seg < 0.5) continue;
                var cuts = Math.max(1, Math.ceil(seg / step)), back = x2 < x1 || (x2 === x1 && y2 < y1);          // filled in from the same end whichever way it is run, so every train on it has the very same points (see gsame)
                var ax = back ? x2 : x1, ay = back ? y2 : y1, bx = back ? x1 : x2, by = back ? y1 : y2, fs = [];
                for (var m = 0; m < cuts; m++) {
                    if (m) fs.push(m / cuts);
                    if (!bendsBy.size) continue;
                    var x3 = ax + (bx - ax) * m / cuts, y3 = ay + (by - ay) * m / cuts, x4 = ax + (bx - ax) * (m + 1) / cuts, y4 = ay + (by - ay) * (m + 1) / cuts, close = bendsBy.get(bendKey((x3 + x4) / 2, (y3 + y4) / 2));
                    if (close) bendsBeside(x3, y3, x4, y4, e.ModeId, close).forEach(function(t) { fs.push((m + t) / cuts); });
                }

                if (back) fs.reverse();
                for (var q = 0; q < fs.length; q++) { var f = fs[q]; xs.push(ax + (bx - ax) * f); ys.push(ay + (by - ay) * f); ss.push(at + seg * (back ? 1 - f : f)); }
                xs.push(x2); ys.push(y2); ss.push(at += seg); x1 = x2; y1 = y2;
            }

            var p = {id: e.Id, pi: pi, meet: e.Meet || null, mode: e.ModeId, rank: e.Rank != null ? e.Rank : rank[e.ModeId] || 0, step: step, x: Float64Array.from(xs), y: Float64Array.from(ys), s: Float64Array.from(ss), n: xs.length};
            (bySig.get(sig) || bySig.set(sig, []).get(sig)).push({pl: pl, p: p}); parts.push(p);
        });
    });

    passed(1); var own = parts.filter(function(p) { return !p.same; }); own.forEach(function(p, i) { p.ix = i; p.all = own; });
    eachPath(function(p) {
        // a line runs out and back along its path: where it turns round (or any hairpin) is treated as an end, so nothing reaches across it
        var n = p.n, brk = new Uint8Array(n); brk[0] = brk[n - 1] = 1;
        for (var k = 1; k < n - 1; k++) {
            var ux = p.x[k] - p.x[k - 1], uy = p.y[k] - p.y[k - 1], vx = p.x[k + 1] - p.x[k], vy = p.y[k + 1] - p.y[k], d = dist(ux, uy) * dist(vx, vy);
            if (d && (ux * vx + uy * vy) / d < -0.5) brk[k] = 1;
        }

        p.brk = brk; p.lo = new Int32Array(n); p.hi = new Int32Array(n);
        for (var k = 0, at = 0; k < n; k++) { if (brk[k]) at = k; p.lo[k] = at; }
        for (var k = n - 1, at = n - 1; k >= 0; k--) { if (brk[k]) at = k; p.hi[k] = at; }

        p.dx = new Float32Array(n); p.dy = new Float32Array(n); p.ox = new Float32Array(n); p.oy = new Float32Array(n);          // direction along the path at each point
        var span = Math.min(p.step, 80), near = Math.min(span, GLOW_WAY_M);
        for (var k = 0, a = 0, b = 0; k < p.n; k++) {          // over a short way either way (a tight loop or corner still has a true direction), however dense the vertices are, but not past a turn-round
            while (a < k && p.s[k] - p.s[a + 1] >= span) a++;
            while (b < p.n - 1 && p.s[b] - p.s[k] < span) b++;
            a = Math.max(a, p.lo[k] === k && k > 0 ? p.lo[k - 1] : p.lo[k]); b = Math.min(b, p.hi[k] === k && k < n - 1 ? p.hi[k + 1] : p.hi[k]);
            if (a === b) { a = Math.max(0, k - 1); b = Math.min(n - 1, k + 1); }
            var dx = p.x[b] - p.x[a], dy = p.y[b] - p.y[a]; if (brk[k] && k > a && dist(dx, dy) < 0.2 * (p.s[b] - p.s[a])) { dx = p.x[k] - p.x[a]; dy = p.y[k] - p.y[a]; }          // turning round on the spot: the way it came
            var l = dist(dx, dy) || 1; dx /= l; dy /= l;
            var a1 = k, b1 = k; while (a1 > a && p.s[k] - p.s[a1] < near) a1--; while (b1 < b && p.s[b1] - p.s[k] < near) b1++;
            var ex = p.x[b1] - p.x[a1], ey = p.y[b1] - p.y[a1], el = dist(ex, ey), dot = el ? (ex * dx + ey * dy) / el : 1;          // on a short leg between two bends that way is a mix of all three: where the track itself points well off it, its own way (ox, oy) is the way that leg is drawn, and tells how far a line beside it stays there
            var own1 = !brk[k] && dot > 0 && dot < GLOW_WAY_COS; p.dx[k] = dx; p.dy[k] = dy; p.ox[k] = own1 ? ex / el : dx; p.oy[k] = own1 ? ey / el : dy;
        }
    });

    // one representative point per mode per spot: lines of one mode on one track count once, and every point knows the representative it shares
    var NEAR9 = [[0, 0], [-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
    var R = GLOW_REACH_M, SAME_M = 150, OWN_M = [40, 400], key = function(cx, cy) { return (cx + 50000) * 100000 + cy + 50000; }, grid = new Map();          // numeric cell keys: this runs for every point
    // a finer grid, one for each mode, for finding a point's own mode close by: numbers into the arrays below, every point of every path in turn
    var fines = {}, total = 0; own.forEach(function(p) { p.g0 = total; total += p.n; });
    var gx = new Float64Array(total), gy = new Float64Array(total), gdx = new Float32Array(total), gdy = new Float32Array(total), gs = new Float64Array(total), gself = new Uint8Array(total), grep = new Array(total);
    var gsame = new Int32Array(total).fill(-1);          // the first point on the very same spot, running the same way or the other: what is worked out for one of them holds for all
    own.forEach(function(p) { gx.set(p.x, p.g0); gy.set(p.y, p.g0); gdx.set(p.dx, p.g0); gdy.set(p.dy, p.g0); gs.set(p.s, p.g0); });
    var turnedOff = function(p, k, o) {          // whether the line's other track, which passes the spot o, has turned off before it gets to point k (the corner of a loop): then it is not beside this one, and what runs along it is not either
        var P = o.part, px = p.x[k], py = p.y[k], most = dist(px - o.x, py - o.y), bd = Infinity, bx = 0, by = 0; if (most < 20 || (P === p && Math.abs(p.s[k] - P.s[o.k]) < 1.5 * most)) return false;          // (too near to tell, or only further back along this very track)
        for (var d = -1; d <= 1; d += 2) for (var q = o.k; q + d >= 0 && q + d < P.n && !(P.brk[q] && q !== o.k) && Math.abs(P.s[q] - P.s[o.k]) < 2 * most; q += d) {
            if (P === p && Math.abs(P.s[q + d] - p.s[k]) < 1) break;
            var ex = P.x[q + d] - P.x[q], ey = P.y[q + d] - P.y[q], l2 = ex * ex + ey * ey, t = l2 ? Math.max(0, Math.min(1, ((px - P.x[q]) * ex + (py - P.y[q]) * ey) / l2)) : 0, c = dist(P.x[q] + t * ex - px, P.y[q] + t * ey - py); if (c < bd) { bd = c; bx = P.x[q] + t * ex - px; by = P.y[q] + t * ey - py; }
        }
        var along = Math.abs(bx * p.dx[k] + by * p.dy[k]), aside = Math.abs(by * p.dx[k] - bx * p.dy[k]); return bd < Infinity && along > 8 && along > 1.5 * aside;
    };
    eachPath(function(p) {
        p.rep = new Array(p.n); p.rsg = new Int8Array(p.n);
        var fine = fines[p.mode] || (fines[p.mode] = new Map()), g0 = p.g0, wasF = NaN, here = null, by9 = new Array(9), got9 = false, parted = -Infinity;          // by9: the cells round the one the path is in, kept while it stays there (no other cell gets its first point meanwhile)
        for (var k = 0; k < p.n; k++) {
            var best = null, known = false, bd = SAME_M, x = p.x[k], y = p.y[k], pdx = p.dx[k], pdy = p.dy[k], fx = Math.floor(x / SAME_M), fy = Math.floor(y / SAME_M);
            var f = key(fx, fy); if (f !== wasF) { wasF = f; got9 = false; here = fine.get(f); if (!here) fine.set(f, here = []); }
            for (var q = 0; q < here.length; q++) {          // right here already
                var o = here[q]; if (gx[o] !== x || gy[o] !== y) continue;
                var ux = gdx[o], uy = gdy[o];
                if (!best && Math.abs(ux * pdx + uy * pdy) >= 0.9 && (o < g0 || gself[o] || Math.abs(p.s[k] - gs[o]) >= 1)) best = grep[o];
                if (ux === pdx && uy === pdy || ux === -pdx && uy === -pdy) { if (gsame[g0 + k] < 0) gsame[g0 + k] = gsame[o] < 0 ? o : gsame[o]; if (o < g0) known = true; }
            }

            if (!best && !got9) { got9 = true; for (var c9 = 0; c9 < 9; c9++) by9[c9] = fine.get(key(fx + NEAR9[c9][0], fy + NEAR9[c9][1])); }
            if (!best) for (var c9 = 0; c9 < 9; c9++) {          // its own cell first: what is found there rules out most of the rest
                var i = NEAR9[c9][0], j = NEAR9[c9][1];
                if ((i < 0 ? x - fx * SAME_M : i ? (fx + 1) * SAME_M - x : 0) > bd || (j < 0 ? y - fy * SAME_M : j ? (fy + 1) * SAME_M - y : 0) > bd) continue;
                var list = by9[c9]; if (!list) continue;
                for (var q = 0; q < list.length; q++) {          // on the same track: little to either side of it (a street over is another track), however far along
                    var o = list[q], ox = gx[o] - x, oy = gy[o] - y; if (ox >= bd || -ox >= bd || oy >= bd || -oy >= bd) continue;
                    var ux = gdx[o], uy = gdy[o]; if (Math.abs(ux * pdx + uy * pdy) < 0.9) continue;
                    var d = Math.sqrt(ox * ox + oy * oy); if (!(d < bd)) continue;
                    if (o >= g0 && !gself[o] && Math.abs(p.s[k] - gs[o]) < 2 * d + 1) continue;          // any point of another track (or its own way back) leads to its representative; along its own way only representatives count
                    var side = Math.abs(uy * ox - ux * oy);
                    if (side <= 20 + 0.2 * Math.sqrt(Math.max(0, d * d - side * side))) { bd = d; best = grep[o]; }
                }
            }

            if (best && best.part.id === p.id) {
                if (turnedOff(p, k, best)) { best = null; known = false; parted = p.s[k]; }
                else if (best.part === p && p.s[k] - parted < OWN_M[1] && Math.abs(p.s[k] - best.s) < SAME_M * 1.5 && dist(best.x - x, best.y - y) > OWN_M[0]) { best = null; known = false; }          // for a while after the two part, its own spots close together: one from before the corner would take it round the wrong way
            }
            if (!best) {
                best = {mode: p.mode, rank: p.rank, x: x, y: y, dx: p.dx[k], dy: p.dy[k], part: p, k: k, s: p.s[k]}; gself[g0 + k] = 1;
                var c = key(Math.floor(x / R), Math.floor(y / R)); (grid.get(c) || grid.set(c, []).get(c)).push(best);
            }

            grep[g0 + k] = best;          // every point, so a way back finds its way out however far apart the representatives are
            if (!known) here.push(g0 + k);          // (another line's point on the very same spot is found before this one every time)
            p.rep[k] = best; p.rsg[k] = best.dx * p.dx[k] + best.dy * p.dy[k] < 0 ? -1 : 1;
        }
    });

    var easing = {}, smooth = function(p, v, tau, o) {          // smoothed forward and back by distance along the track, however dense the points, starting afresh at each turn-round; v: the path's values from point o on (all of it when o is left out)
        o = o || 0; var n = v.length, out = new Float32Array(n), brk = p.brk, f = 0, g = 0, fround = Math.fround;
        if (easing.p !== p) easing = {p: p};
        var w = easing[tau]; if (!w) { w = easing[tau] = new Float64Array(p.n); for (var k = 1; k < p.n; k++) w[k] = 1 - Math.exp(-(p.s[k] - p.s[k - 1]) / tau); }          // how much of each step it takes on: the same for everything eased along this path
        for (var k = 0; k < n; k++) out[k] = f = fround(k > 0 && !(k > 1 && brk[o + k - 1]) ? f + (v[k] - f) * w[o + k] : v[k]);
        for (var k = n - 1; k >= 0; k--) { g = fround(k < n - 1 && !(k < n - 2 && brk[o + k + 1]) ? g + (v[k] - g) * w[o + k + 1] : v[k]); out[k] = (out[k] + g) / 2; }
        return out;
    };

    // where a line runs along a platform it is held to its own track, so it goes down the platform's middle (the platform is drawn where it really is), easing in and out either side
    var PC = 300, pgrid = new Map();
    (plat || []).forEach(function(q) {
        var a = crs.project(L.latLng(q[0], q[1])), b = crs.project(L.latLng(q[2], q[3])), len = Math.hypot(b.x - a.x, b.y - a.y); if (!len) return;
        var P = {ax: a.x, ay: a.y, ux: (b.x - a.x) / len, uy: (b.y - a.y) / len, len: len}, seen = {};
        [[a.x, a.y], [b.x, b.y], [(a.x + b.x) / 2, (a.y + b.y) / 2]].forEach(function(c) { for (var i = -1; i <= 1; i++) for (var j = -1; j <= 1; j++) { var kk = key(Math.floor(c[0] / PC) + i, Math.floor(c[1] / PC) + j); if (!seen[kk]) { seen[kk] = 1; (pgrid.get(kk) || pgrid.set(kk, []).get(kk)).push(P); } } });
    });
    eachPath(function(p) {
        var pin = new Float32Array(p.n), any = false;
        if (pgrid.size) for (var k = 0; k + 1 < p.n; k++) {
            var cx = Math.floor((p.x[k] + p.x[k + 1]) / 2 / PC), cy = Math.floor((p.y[k] + p.y[k + 1]) / 2 / PC);
            var by = pgrid.get(key(cx, cy)); if (by) by.forEach(function(P) {
                if (Math.abs(P.ux * p.dx[k] + P.uy * p.dy[k]) < 0.9) return;
                var t0 = (p.x[k] - P.ax) * P.ux + (p.y[k] - P.ay) * P.uy, t1 = (p.x[k + 1] - P.ax) * P.ux + (p.y[k + 1] - P.ay) * P.uy;
                var d0 = Math.abs((p.y[k] - P.ay) * P.ux - (p.x[k] - P.ax) * P.uy), d1 = Math.abs((p.y[k + 1] - P.ay) * P.ux - (p.x[k + 1] - P.ax) * P.uy);
                if (d0 > 3 || d1 > 3 || Math.max(t0, t1) < 0 || Math.min(t0, t1) > P.len) return;          // on the platform's own track, along it
                pin[k] = pin[k + 1] = 1; any = true;
            });
        }

        if (any) { var e = smooth(p, pin, 40); for (var k = 0; k < p.n; k++) pin[k] = Math.max(pin[k], Math.min(1, e[k] * 1.6)); }
        p.pin = pin;
    });

    // lines of one mode on one track are drawn on one track: each point records the way to its representative's line, and is drawn there while their strokes would overlap on screen (see GlowRings)
    var gsx = new Float32Array(total).fill(NaN), gsy = new Float32Array(total);
    eachPath(function(p) {
        p.sx = new Float32Array(p.n); p.sy = new Float32Array(p.n); p.tw = new Int32Array(p.n).fill(-1); p.twp = new Int32Array(p.n).fill(-1); p.ro = new Float32Array(p.n);          // ro: how far to the side the other line's track is that what runs alongside is measured from; tw, twp: the point (and its path) of the track it is drawn on, where that is another's or its own way out
        for (var k = 0; k < p.n; k++) {
            var o = p.rep[k], P = o.part; if (P === p && Math.abs(p.s[k] - p.s[o.k]) < 2 * dist(p.x[k] - o.x, p.y[k] - o.y) + 1) continue;          // its own spot; a line that went away and came back (its other track) still joins its first pass
            p.tw[k] = o.k; p.twp[k] = P.ix;
            var was = gsame[p.g0 + k]; if (was >= 0 && grep[was] === o && gsx[was] === gsx[was]) { p.sx[k] = gsx[p.g0 + k] = gsx[was]; p.sy[k] = gsy[p.g0 + k] = gsy[was]; if (P.id !== p.id) p.ro[k] = p.sy[k] * p.dx[k] - p.sx[k] * p.dy[k]; continue; }
            var bx = o.x, by = o.y, bd = Infinity;
            var q0 = o.k, q1 = o.k, X = P.x, Y = P.y, PS = P.s, px = p.x[k], py = p.y[k], most = dist(px - o.x, py - o.y) + 0.01;          // the representative's track within reach along it, however dense its points; it comes at least as near as the representative itself
            if (o.q1 != null) { q0 = o.q0; q1 = o.q1; }
            else {
                while (q0 > 0 && (q0 === o.k || !P.brk[q0]) && PS[o.k] - PS[q0] < 2 * SAME_M) q0--;          // up to where it turns round: past there is its way back, which may be the very stretch being asked about
                while (q1 < P.n - 1 && (q1 === 0 || !P.brk[q1]) && PS[q1] - PS[o.k] < 2 * SAME_M) q1++;
                o.q0 = q0; o.q1 = q1;
            }

            for (var q = q0; q < q1; q++) {          // (skip: too far off to come that near before then)
                var ax = X[q], ay = Y[q], wx = ax - px, wy = ay - py, skip = PS[q] + Math.sqrt(wx * wx + wy * wy) - most; if (PS[q + 1] < skip) { while (q + 2 < q1 && PS[q + 2] < skip) q++; continue; }
                var dx = P.x[q + 1] - ax, dy = P.y[q + 1] - ay, L2 = dx * dx + dy * dy, t = L2 ? Math.max(0, Math.min(1, ((p.x[k] - ax) * dx + (p.y[k] - ay) * dy) / L2)) : 0;
                var cx = ax + t * dx, cy = ay + t * dy, d = dist(cx - p.x[k], cy - p.y[k]);
                if (d < bd) { bd = d; bx = cx; by = cy; }
            }

            p.sx[k] = gsx[p.g0 + k] = bx - p.x[k]; p.sy[k] = gsy[p.g0 + k] = by - p.y[k];
            if (P.id !== p.id) p.ro[k] = p.sy[k] * p.dx[k] - p.sx[k] * p.dy[k];
        }

        for (var k0 = 1; k0 < p.n - 1; k0++) {          // a stretch where the line's two tracks spread apart, round a yard or a platform, and come together again is still one double track: paired all the way through, so it is drawn as one until there is room for two
            if (p.tw[k0] >= 0 || p.tw[k0 - 1] < 0 || p.all[p.twp[k0 - 1]].id !== p.id) continue;
            var k1 = k0; while (k1 < p.n - 1 && p.tw[k1] < 0 && !p.brk[k1]) k1++;
            var P = p.all[p.twp[k0 - 1]], a = p.tw[k0 - 1], b = p.tw[k1], sc = 1 / Math.cos(Math.atan(Math.sinh(p.y[k0] / 6378137))), len = p.s[k1] - p.s[k0 - 1], way = b > a ? 1 : -1, far = 0, got = [];
            var closer = function(q, k) { for (var d = -1; d <= 1; d += 2) while (q + d >= 0 && q + d < P.n && !P.brk[q] && dist(P.x[q + d] - p.x[k], P.y[q + d] - p.y[k]) < dist(P.x[q] - p.x[k], P.y[q] - p.y[k])) q += d; return q; };          // (the point noted for it can be some way along)
            if (b >= 0 && p.twp[k1] === p.twp[k0 - 1]) { a = closer(a, k0 - 1); b = closer(b, k1); way = b > a ? 1 : -1; }
            if (b < 0 || p.brk[k1] || p.twp[k1] !== p.twp[k0 - 1] || len > SPREAD_M[0] * sc || len < SPREAD_M[3] * sc || Math.abs(Math.abs(P.s[b] - P.s[a]) - len) > 50 * sc + 0.15 * len || (P === p && Math.max(a, b) >= k0 && Math.min(a, b) <= k1)) { k0 = k1; continue; }
            var turned = false; for (var q = Math.min(a, b) + 1; q < Math.max(a, b); q++) if (P.brk[q]) turned = true; if (turned) { k0 = k1; continue; }
            for (var k = k0, q0 = a; k < k1 && far < SPREAD_M[1] * sc; k++) {
                var best = Infinity, at = q0, bx = 0, by = 0;
                for (var q = q0; q !== b; q += way) { var ex = P.x[q + way] - P.x[q], ey = P.y[q + way] - P.y[q], l2 = ex * ex + ey * ey || 1, t = Math.max(0, Math.min(1, ((p.x[k] - P.x[q]) * ex + (p.y[k] - P.y[q]) * ey) / l2)), d = dist(P.x[q] + t * ex - p.x[k], P.y[q] + t * ey - p.y[k]); if (d < best) { best = d; at = t > 0.5 ? q + way : q; bx = P.x[q] + t * ex; by = P.y[q] + t * ey; var seg = q; } }
                if (best === Infinity) { best = dist(P.x[b] - p.x[k], P.y[b] - p.y[k]); bx = P.x[b]; by = P.y[b]; at = b; seg = b; }
                far = Math.max(far, best); q0 = seg; got.push([at, bx - p.x[k], by - p.y[k]]);
            }
            if (far > SPREAD_M[2] * sc && far < SPREAD_M[1] * sc) got.forEach(function(g, i) { p.tw[k0 + i] = g[0]; p.twp[k0 + i] = P.ix; p.sx[k0 + i] = g[1]; p.sy[k0 + i] = g[2]; });
            k0 = k1;
        }

        var sg = new Float32Array(p.n);          // each stretch beside its mode's track, its average distance from it (metres): the whole stretch joins that track once it is that near on screen, so a double track never half merges (see GlowRings)
        for (var k0 = 0; k0 < p.n;) {
            if (!p.sx[k0] && !p.sy[k0]) { k0++; continue; }
            var k1 = k0, tot = 0, ln = 0;
            while (k1 < p.n && (p.sx[k1] || p.sy[k1])) { var w = (p.s[Math.min(p.n - 1, k1 + 1)] - p.s[Math.max(0, k1 - 1)]) || 1; tot += dist(p.sx[k1], p.sy[k1]) * w; ln += w; k1++; }
            sg.fill(tot / ln, k0, k1);
            k0 = k1;
        }

        var last = -1;          // between stretches, the nearest stretch's distance, so the choice between one stroke and two changes smoothly along the track, never in a jump
        for (var k = 0; k < p.n; k++) { if (p.sx[k] || p.sy[k]) last = sg[k]; else if (last >= 0) sg[k] = last; }
        last = -1;
        for (var k = p.n - 1; k >= 0; k--) { if (p.sx[k] || p.sy[k]) last = sg[k]; else if (last >= 0 && !sg[k]) sg[k] = last; }
        p.sg = smooth(p, sg, 40); p.sx = smooth(p, p.sx, 40); p.sy = smooth(p, p.sy, 40); p.ro = smooth(p, p.ro, 40);
    });

    // beside each path: every other mode alongside, its signed distance at each point (NaN where it is not)
    var modeIx = {}, modeList = [];
    own.forEach(function(p) { if (!(p.mode in modeIx)) { modeIx[p.mode] = modeList.length; modeList.push(p.mode); } });
    grid.forEach(function(l) { l.forEach(function(o) { o.mi = modeIx[o.mode]; }); });
    var bd = new Float64Array(modeList.length).fill(R), bs = new Float64Array(modeList.length), ba = new Float64Array(modeList.length), bo = new Array(modeList.length).fill(null), seen = [];          // nearest of each mode at the point being looked at (only the modes found there are reset after)
    var facing = function(a, b, x, y) { return a.some(function(u) { return b.some(function(v) { return u[0] === v[0] && u[1] === v[1] && u[2] !== v[2] && dist(x - u[0], y - u[1]) < 2000; }); }); };          // two lines that end at a station here from opposite ways: not side by side, whichever is a little past the other
    var ffrom = new Int32Array(total), fto = new Int32Array(total), fmode = [], fs = [], fal = [], fo = [], gmeet = new Uint8Array(total);          // what was found beside each spot: entries ffrom .. fto
    var cell = NaN, lists = [], NEAR_GAP_M = 1500;          // (more than any gap looked across later on)
    eachPath(function(p) {
        cell = NaN; var per = new Map(), lastOf = new Array(modeList.length), S = p.s, found = function(o, mi, s, al, k) {          // per: mode -> the stretches of this path it is beside, each {b: the point it begins at, s, al, at: from there on}; lastOf: the last of them, by the mode's number
            var a = lastOf[mi];
            if (!a || S[k] - S[a.ks[a.ks.length - 1]] > NEAR_GAP_M) (per.get(o.mode) || per.set(o.mode, []).get(o.mode)).push(a = lastOf[mi] = {b: k, ks: [], vs: [], as: [], os: [], rank: o.rank, mode: o.mode});
            a.ks.push(k); a.vs.push(s); a.as.push(al); a.os.push(o);
        };
        for (var k = 0; k < p.n; k++) {
            var px = p.x[k], py = p.y[k], pdx = p.dx[k], pdy = p.dy[k], cx = Math.floor(px / R), cy = Math.floor(py / R), g = p.g0 + k, was = gsame[g];
            if (p.meet && p.meet.some(function(u) { return dist(px - u[0], py - u[1]) < 2000; })) gmeet[g] = 1;          // where lines end opposite each other, each line has its own answer
            if (was >= 0 && !gmeet[g] && !gmeet[was]) {
                var turn = gdx[was] * pdx + gdy[was] * pdy < 0 ? -1 : 1;
                for (var q = ffrom[was]; q < fto[was]; q++) found(fo[q], fmode[q], turn * fs[q], fal[q], k);
                continue;
            }

            ffrom[g] = fo.length;
            seen.length = 0;
            if (cell !== key(cx, cy)) { cell = key(cx, cy); lists = []; for (var i = -1; i <= 1; i++) for (var j = -1; j <= 1; j++) { var list = grid.get(key(cx + i, cy + j)); if (list) for (var q = 0; q < list.length; q++) if (list[q].mode !== p.mode) lists.push(list[q]); } }          // the other modes' spots round here
            for (var q = 0; q < lists.length; q++) {
                var o = lists[q]; if (Math.abs(o.dx * pdx + o.dy * pdy) < 0.75 || (p.meet && o.part.meet && facing(p.meet, o.part.meet, px, py))) continue;
                var d = dist(o.x - px, o.y - py); if (!(d < R)) continue;
                var mi = o.mi; if (d < bd[mi]) { if (!bo[mi]) seen.push(mi); bd[mi] = d; bs[mi] = pdx * (o.y - py) - pdy * (o.x - px); ba[mi] = Math.abs(o.dx * pdx + o.dy * pdy); bo[mi] = o; }
            }

            seen.sort(function(a, b) { return a - b; });
            for (var si = 0; si < seen.length; si++) {
                var mi = seen[si], o = bo[mi]; bo[mi] = null;
                var bx = o.x, by = o.y, best = Infinity, at = function(o) {          // measured to that line's track itself near its representative (the representative can be well along a bend), where it runs this way too (not a street it crosses)
                    var P = o.part, q0 = o.k, q1 = o.k, nearer = false;
                    while (q0 > 0 && P.s[o.k] - P.s[q0] < SAME_M) q0--;
                    while (q1 < P.n - 1 && P.s[q1] - P.s[o.k] < SAME_M) q1++;
                    for (var q = q0; q < q1; q++) {
                        var ax = P.x[q], ay = P.y[q], ex = P.x[q + 1] - ax, ey = P.y[q + 1] - ay, L2 = ex * ex + ey * ey; if (Math.abs(ex * pdx + ey * pdy) < 0.75 * Math.sqrt(L2)) continue;
                        var t = Math.max(0, Math.min(1, ((px - ax) * ex + (py - ay) * ey) / L2)), d = dist(ax + t * ex - px, ay + t * ey - py);
                        var c = Math.abs(ex * pdx + ey * pdy) / Math.sqrt(L2); if (d < best - 1 || (d < best + 1 && c > ba[mi])) { best = d; bx = ax + t * ex; by = ay + t * ey; ba[mi] = c; nearer = true; }          // (at a corner point both legs are as near: the one running more this way)
                    }
                    return nearer;
                };
                at(o);
                if (best > 2 * GLOW_CROSS_M) {          // that spot's track led off down another street (a loop, just past where its two ways meet): any other spot close by may be on the track that is really beside this one
                    var spots = [], X = Math.floor(px / R), Y = Math.floor(py / R);
                    for (var i = -1; i <= 1; i++) for (var j = -1; j <= 1; j++) (grid.get(key(X + i, Y + j)) || []).forEach(function(z) { if (z.mode === o.mode && z !== o && Math.abs(z.x - px) < SAME_M && Math.abs(z.y - py) < SAME_M) spots.push(z); });
                    spots.forEach(function(z) { if (at(z)) o = z; });
                }

                if (best === Infinity || Math.abs(pdx * (bx - px) + pdy * (by - py)) > 2 * GLOW_CROSS_M) { bd[mi] = R; continue; }          // its track only further along this way (it carries on past a junction) is not beside this one
                bd[mi] = best; bs[mi] = pdx * (by - py) - pdy * (bx - px);
                var f = Math.min(1, Math.max(0, (ba[mi] - 0.9) / 0.08, (25 - bd[mi]) / 15 * Math.min(1, Math.max(0, (ba[mi] - 0.75) / 0.15))));          // how alongside: a line crossing, or parting at an angle, hardly counts (on the same track it always does, unless that is a junction it turns at)
                fo.push(o); fmode.push(mi); fs.push(bs[mi]); fal.push(f * f * (3 - 2 * f)); found(o, mi, bs[mi], f * f * (3 - 2 * f), k); bd[mi] = R;
            }

            fto[g] = fo.length;
        }

        per.forEach(function(l) { l.forEach(function(a) {          // short gaps closed
            var b = a.b, n = a.ks[a.ks.length - 1] - b + 1, s = a.s = new Float32Array(n).fill(NaN), al = a.al = new Float32Array(n), at = a.at = new Array(n); a.n = n;
            for (var i = 0; i < a.ks.length; i++) { var k = a.ks[i] - b; s[k] = a.vs[i]; al[k] = a.as[i]; at[k] = a.os[i]; }
            a.ks = a.vs = a.as = a.os = null;
            for (var k = 0, last = -1; k < n; k++) if (!isNaN(s[k])) { if (last >= 0 && k - last > 1 && p.s[b + k] - p.s[b + last] <= 2 * p.step) for (var q = last + 1; q < k; q++) { s[q] = s[last]; al[q] = al[last]; } last = k; }
            for (var k = 1; k < n; k++) {          // round a sharp corner the two face apart for a moment: where both follow one track in and out of it, over the same length, they were together all the way round
                var k0 = k - 1; if (!(al[k0] > 0.9) || al[k] > 0.9 || Math.abs(s[k0]) > GLOW_APART_M || p.brk[b + k0]) continue;
                var k1 = k; while (k1 < n - 1 && !(al[k1] > 0.9 && !isNaN(s[k1])) && !p.brk[b + k1] && p.s[b + k1] - p.s[b + k0] < GLOW_PART_M) k1++;
                var u = at[k0], v = at[k1]; if (!(al[k1] > 0.9) || Math.abs(s[k1]) > GLOW_APART_M || !u || !v || u.part !== v.part) continue;
                var P = u.part, on = function(o, k) { return P.s[o.k] + ((p.x[b + k] - o.x) * o.dx + (p.y[b + k] - o.y) * o.dy); }, went = Math.abs(on(v, k1) - on(u, k0)), len = p.s[b + k1] - p.s[b + k0];
                if (Math.abs(went - len) > 20 + 0.1 * len) continue;
                for (var q = k; q < k1; q++) { s[q] = s[k0] + (s[k1] - s[k0]) * (p.s[b + q] - p.s[b + k0]) / len; al[q] = 1; if (!at[q]) at[q] = p.s[b + q] - p.s[b + k0] < len / 2 ? u : v; }
            }
        }); });

        p.per = per;
    });

    // Which side two modes take is decided once, by the higher-ranked of the two, and the other follows that decision, so they can never both move the same way
    var decides = function(p, a) { return p.rank < a.rank || (p.rank === a.rank && String(p.mode) < String(a.mode)); };
    var stopSide = function(p, a, k0, k1) {          // two modes on one track, beside a third mode off to one side: whichever stops at more of that mode's stops along the stretch takes the lane next to it (so a stop's lines lie together); +1 the other mode left, -1 right, 0 no telling
        var score = 0;
        p.per.forEach(function(l, m) {
            if (m === a.mode) return;
            var seen = new Set();
            l.forEach(function(c) { for (var k = Math.max(k0, c.b), e = Math.min(k1, c.b + c.n - 1); k <= e; k++) {
                var cs = c.s[k - c.b]; if (isNaN(cs) || c.al[k - c.b] < 0.5 || Math.abs(cs) < GLOW_APART_M) continue;          // where it runs alongside on a track of its own
                var sg = cs > 0 ? 1 : -1;
                stopsNear(m, p.x[k], p.y[k], 100).forEach(function(q) {
                    if (seen.has(q)) return; seen.add(q);
                    score += sg * ((stopsNear(p.mode, q[0], q[1], 150).length ? 1 : 0) - (stopsNear(a.mode, q[0], q[1], 150).length ? 1 : 0));
                });
            } });
        });

        return score > 0 ? -1 : score < 0 ? 1 : 0;
    };
    var onward = function(P, k, dir, far) {          // the point this far along a path from point k, or -1 where it ends or turns round before then
        var q = k; while (q + dir >= 0 && q + dir < P.n && !(P.brk[q] && q !== k) && Math.abs(P.s[q] - P.s[k]) < far) q += dir;
        return Math.abs(P.s[q] - P.s[k]) >= 0.9 * far ? q : -1;
    };
    var parted = function(p, a, k, way) {          // where the other mode leaves this path at point k (way +1 onward, -1 back), the side its own track heads off to, seen along the path: +1 left, -1 right, 0 it does not part there
        var o = a.at[k - a.b]; if (!o || onward(p, k, way, GLOW_PART_M) < 0) return 0;
        var ways = new Map(), cx = Math.floor(o.x / R), cy = Math.floor(o.y / R); ways.set(o.part, o);          // every track of that mode here, as the nearest may be one that ends at the junction
        for (var i = -1; i <= 1; i++) for (var j = -1; j <= 1; j++) (grid.get(key(cx + i, cy + j)) || []).forEach(function(z) { if (z.mode !== o.mode || Math.abs(z.dx * o.dx + z.dy * o.dy) < 0.9) return; var d = dist(z.x - o.x, z.y - o.y), w = ways.get(z.part); if (d < SAME_M && Math.abs(o.dx * (z.y - o.y) - o.dy * (z.x - o.x)) < 2 * GLOW_CROSS_M && (!w || d < dist(w.x - o.x, w.y - o.y))) ways.set(z.part, z); });
        var side = 0, mixed = false;
        ways.forEach(function(z, P) {
            var dir = (P.dx[z.k] * p.dx[k] + P.dy[z.k] * p.dy[k] > 0 ? 1 : -1) * way, sides = [1, 2].map(function(f) {
                var q = onward(P, z.k, dir, f * GLOW_PART_M); if (q < 0) return null;
                var best = Infinity, c = 0; for (var h = k; h + way >= 0 && h + way < p.n && Math.abs(p.s[h] - p.s[k]) < 1.5 * f * GLOW_PART_M; h += way) {          // how far it is from this path by then, and to which side
                    var e = Math.min(h, h + way), ex = p.x[e + 1] - p.x[e], ey = p.y[e + 1] - p.y[e], l2 = ex * ex + ey * ey || 1, t = Math.max(0, Math.min(1, ((P.x[q] - p.x[e]) * ex + (P.y[q] - p.y[e]) * ey) / l2)), wx = P.x[q] - p.x[e] - t * ex, wy = P.y[q] - p.y[e] - t * ey, d = dist(wx, wy);
                    if (d < best) { best = d; c = ex * wy - ey * wx; }
                    if (p.brk[h] && h !== k) break;
                }
                return best > 2 * GLOW_CROSS_M ? (c > 0 ? 1 : -1) : 0;
            });
            var v = sides[0]; if (v === null) return;
            if (v && sides[1] === 0) v = 0;          // only apart a little way, then together again: no parting
            if (!v) mixed = true; else if (side && side !== v) mixed = true; else side = v;
        });
        return mixed ? 0 : side;
    };
    var decide = function(p, a) {          // per point: +1 the other mode is on this path's left, -1 its right, 0 not alongside; one side for each whole stretch (one way along the line), so the lanes never weave; with each stretch's length
        var s = a.s, b = a.b, n = b + a.n, out = new Int8Array(a.n), lens = new Float32Array(a.n), runs = [];
        var end = function(k, way) { return Math.abs(p.s[way > 0 ? p.n - 1 : 0] - p.s[k]) < GLOW_PART_M || p.brk[way > 0 ? k : k - 1]; };          // the path ends or turns round just past point k
        for (var k0 = b; k0 < n;) {
            if (isNaN(s[k0 - b])) { k0++; continue; }
            var k1 = k0, clear = Math.abs(s[k0 - b]) > GLOW_CROSS_M ? (s[k0 - b] > 0 ? 1 : -1) : 0;
            while (k1 + 1 < n && !isNaN(s[k1 + 1 - b]) && !(p.brk[k1] && k1 > k0)) {          // a stretch ends where the other mode clearly crosses to this path's other side
                var v = s[k1 + 1 - b], sg = Math.abs(v) > GLOW_CROSS_M ? (v > 0 ? 1 : -1) : 0;
                if (sg && clear && sg !== clear) break;
                if (sg) clear = sg;
                k1++;
            }

            var len = p.s[k1] - p.s[k0]; lens.fill(len, k0 - b, k1 + 1 - b);
            if (len >= Math.min(2 * p.step, 300)) {
                var tot = 0, wt = 0, ax = 0, ay = 0, turn = 0, near = 0;
                for (var k = k0; k <= k1; k++) {          // where the tracks really are, counting most where they part at either end; how far the path turns in all; and how much of it the two share one street
                    var u = Math.abs((p.s[k] - p.s[k0]) / len - 0.5) * 2, g = (1 + 3 * u * u) * ((p.s[Math.min(k1, k + 1)] - p.s[Math.max(k0, k - 1)]) || 1);
                    tot += s[k - b] * g; wt += g; ax += p.dx[k]; ay += p.dy[k]; if (Math.abs(s[k - b]) < 15) near++;
                    if (k > k0) turn += Math.atan2(p.dx[k - 1] * p.dy[k] - p.dy[k - 1] * p.dx[k], p.dx[k - 1] * p.dx[k] + p.dy[k - 1] * p.dy[k]);
                }

                var pa0 = parted(p, a, k0, -1), pa1 = parted(p, a, k1, 1), ps = (pa0 || end(k0, -1)) && (pa1 || end(k1, 1)) && pa0 + pa1, mean = tot / wt, loop = near * 2 >= k1 - k0 + 1 && (ps ? Math.abs(turn) >= GLOW_LOOP_TURN && len < GLOW_LOOP_M : Math.abs(turn) >= Math.PI / 4);          // where they part, only one right round
                var sd = loop ? ((turn > 0) === decides(p, a) ? -1 : 1)          // along one street that turns one way overall (a loop, a long curve): the lower-ranked mode on the outside all the way
                    : ps && Math.abs(mean) < (mean * ps < 0 && len > GLOW_LOOP_M ? 1 : 2) * GLOW_CROSS_M ? (ps > 0 ? 1 : -1)          // on one track or a pair of tracks, the side the other mode leaves to where they part, so they never cross there (but a long way plainly on the other side, they cross only where they really do)
                    : Math.abs(mean) > 2 * GLOW_APART_M ? (mean > 0 ? 1 : -1) : stopSide(p, a, k0, k1) || ((ax + 0.3 * ay) >= 0 ? 1 : -1);          // else where they really are; on one shared track, the one stopping with a mode alongside goes next to it, or else by which way the stretch runs
                out.fill(sd, k0 - b, k1 + 1 - b); runs.push({p: p, a: a, k0: k0, k1: k1, sd: sd, len: len, free: !ps && Math.abs(mean) <= 2 * GLOW_APART_M});          // free: on one track, neither leaving the other: either side would do
            }

            k0 = k1 + 1;
        }

        return {sd: out, len: lens, runs: runs};
    };

    // each spot of a mode keeps the decision of the line that runs alongside the other mode the longest there, so one line's decision holds along a whole shared stretch
    var keep = function(o, m, v, len) { var b = o.dec || (o.dec = {}), c = b[m]; if (!c || len > c.len) b[m] = {v: v, len: len}; };
    var runs = [];
    own.forEach(function(p) { p.per.forEach(function(l) { l.forEach(function(a) { if (decides(p, a)) runs = runs.concat(decide(p, a).runs); }); }); });
    runs.sort(function(a, b) { return b.len - a.len; });
    runs.forEach(function(r) {
        var p = r.p, m = String(r.a.mode), sd = r.sd;
        if (r.free) {          // part of it on a stretch already decided by a longer one (a wye: in to a station and out the other way): the same order all along, or the two would have to cross in the curve where they part from it
            var v = 0; for (var k = r.k0; k <= r.k1; k++) { var c = p.rep[k].dec && p.rep[k].dec[m]; if (c) v += c.v * p.rsg[k] * (p.s[Math.min(p.n - 1, k + 1)] - p.s[Math.max(0, k - 1)]) / 2; }
            if (Math.abs(v) > GLOW_CROSS_M * 4) sd = v > 0 ? 1 : -1;
        }

        for (var k = r.k0; k <= r.k1; k++) keep(p.rep[k], m, sd * p.rsg[k], r.len);
    });

    // a pair's decided side at (x, y), seen along direction (dx, dy): +1 when mode Y is to the left of mode X, -1 right, 0 not known here
    var rankOf = {}, widthOf = {};
    own.forEach(function(p) { rankOf[p.mode] = p.rank; widthOf[p.mode] = modeW[p.mode] || 3; });
    var repsNear = function(x, y, dx, dy) {          // mode -> the representatives with decisions on this track near (x, y), nearest first
        var out = new Map(), cx = Math.floor(x / R), cy = Math.floor(y / R);
        for (var i = -1; i <= 1; i++) for (var j = -1; j <= 1; j++) {
            var list = grid.get(key(cx + i, cy + j)); if (!list) continue;
            for (var q = 0; q < list.length; q++) {
                var o = list[q]; if (!o.dec || Math.abs(o.dx * dx + o.dy * dy) < 0.75 || Math.abs(o.dx * (y - o.y) - o.dy * (x - o.x)) > 40) continue;          // on this track, not the next street over
                var d = dist(o.x - x, o.y - y); if (d >= R) continue;
                (out.get(o.mode) || out.set(o.mode, []).get(o.mode)).push([d, o]);
            }
        }

        out.forEach(function(l) { l.sort(function(a, b) { return a[0] - b[0]; }); });
        return out;
    };
    var relAt = function(X, Y, x, y, dx, dy, near, off) {          // near: repsNear(x, y, dx, dy), when already gathered; off: how far to the left of X Y really is, where known: a decision from further along, past where the two cross, does not count against it
        var X1 = rankOf[X] < rankOf[Y] || (rankOf[X] === rankOf[Y] && String(X) < String(Y)), D = X1 ? X : Y, O = X1 ? Y : X, best = null;
        var l = (near || repsNear(x, y, dx, dy)).get(D) || [];
        for (var i = 0; i < l.length && !best; i++) if (l[i][1].dec[O]) { best = l[i][1]; var far = l[i][0]; }
        if (!best) return 0;
        var v = best.dec[O].v * (best.dx * dx + best.dy * dy < 0 ? -1 : 1);          // the other mode to the decider's left, seen along (dx, dy)
        v = X1 ? v : -v; return off && far > GLOW_FAR_M && Math.abs(off) > GLOW_CROSS_M && off * v < 0 ? 0 : v;
    };

    // every spot of a mode reads each other mode alongside from that pair's one decision there, so the two always agree on who is where; where none was made, the higher-ranked keeps left along a fixed way
    eachPath(function(p) {
        p.per.forEach(function(l, m) { l.forEach(function(a) {
            for (var i = 0; i < a.n; i++) {
                if (isNaN(a.s[i])) continue;
                var k = a.b + i;
                var o = p.rep[k], b = o.rel || (o.rel = {}), c = b[m], g = p.rsg[k];
                if (!c) {
                    var v = -relAt(o.mode, m, o.x, o.y, o.dx, o.dy, o.near || (o.near = repsNear(o.x, o.y, o.dx, o.dy))), gs = a.s[i] * g;          // no decision in reach (the other mode's track is further off than its spots are looked for): the side it really runs on
                    c = b[m] = {v: v || (Math.abs(gs) > GLOW_APART_M ? (gs > 0 ? -1 : 1) : (rankOf[o.mode] < rankOf[m] || (rankOf[o.mode] === rankOf[m] && String(o.mode) < String(m)) ? 1 : -1) * (o.dx > 1e-6 || (o.dx > -1e-6 && o.dy > 0) ? 1 : -1)), d: Infinity};
                }

                var d = dist(p.x[k] - o.x, p.y[k] - o.y); if (d < c.d) { c.d = d; c.s = a.s[i] * g; c.al = a.al[i]; }          // read where the spot itself is
            }
        }); });
    });

    // the pairs' sides at one spot can go round in a circle (C left of E, E left of D, D left of C on one double track), and two lines would then share a lane: each spot puts its modes in one order, by how many of the others are left of each, and every pair there follows it
    var seenRep = new Set();          // each spot's modes in one order left to right, so every mode there reads the same sides; where the decisions leave it open, the order just before it along the track holds (a fixed way would flip on a curve)
    eachPath(function(p) {
        var prev = null;
        p.rep.forEach(function(o) {
            if (!o.rel) return;
            if (seenRep.has(o)) { if (o.pos) prev = o; return; } seenRep.add(o);
            var ms = [String(o.mode)].concat(Object.keys(o.rel)), n = ms.length, sc = new Array(n).fill(0); if (n < 3) return;
            var off = function(m) { return m === ms[0] ? 0 : o.rel[m].s; };          // where each mode really runs, across this spot's track
            for (var i = 0; i < n; i++) for (var j = i + 1; j < n; j++) { var d = off(ms[j]) - off(ms[i]), v = relAt(ms[i], ms[j], o.x, o.y, o.dx, o.dy, o.near, d) || (Math.abs(d) > GLOW_APART_M ? (d > 0 ? 1 : -1) : 0); sc[i] += v; sc[j] -= v; }          // v +1: the second left of the first; a pair with no decision in reach goes by where the two really are, never into the middle of the others
            var way = o.dx > 1e-6 || (o.dx > -1e-6 && o.dy > 0) ? 1 : -1, back = prev && prev.dx * o.dx + prev.dy * o.dy < 0 ? -1 : 1;
            var was = function(m) { return prev && prev.pos[m] != null ? back * (prev.pos[m] - prev.mid) : null; };
            var ix = ms.map(function(m, i) { return i; }).sort(function(a, b) { var pa = was(ms[a]), pb = was(ms[b]); return sc[a] - sc[b] || (pa !== null && pb !== null && pa - pb) || way * ((rankOf[ms[a]] - rankOf[ms[b]]) || (ms[a] < ms[b] ? -1 : 1)); });          // left to right; ties as just before, else as the fixed fallback has them
            for (var g = 0; g < n; g++) {          // people movers of one airport side by side, never either side of the railway they run beside: on the side of it they are really on
                var K = kin[ms[ix[g]]]; if (!K) continue;
                var h = n - 1; while (kin[ms[ix[h]]] !== K) h--;
                var mine = ix.slice(g, h + 1).filter(function(i) { return kin[ms[i]] === K; }), rest = ix.slice(g, h + 1).filter(function(i) { return kin[ms[i]] !== K; }); if (!rest.length) { g = h; continue; }
                var avg = function(l) { return l.reduce(function(t, i) { return t + off(ms[i]); }, 0) / l.length; };
                ix = ix.slice(0, g).concat(avg(mine) > avg(rest) ? rest.concat(mine) : mine.concat(rest), ix.slice(h + 1)); break;
            }

            var t = ix.findIndex(function(i) { return thin[ms[i]]; });          // a thin line between cities runs down the edge of a bundle, the side it is nearer, never between two of its lines
            if (t > 0 && t < n - 1) { var T = ix.splice(t, 1); if (t < (n - 1) / 2 || (t === (n - 1) / 2 && was(ms[T[0]]) !== null && was(ms[T[0]]) < 0)) ix = T.concat(ix); else ix = ix.concat(T); }

            o.pos = {}; o.mid = (n - 1) / 2; ix.forEach(function(i, at) { o.pos[ms[i]] = at; }); prev = o;
        });
    });
    seenRep.forEach(function(o) {          // and every pair there takes the order settled by the highest-ranked mode there that knows them both (right there: further along, the order can be another), so the two always agree, whatever else either of them runs near
        var me = String(o.mode), left = Object.keys(o.rel), near = o.near || (o.near = repsNear(o.x, o.y, o.dx, o.dy));
        var tell = function(L) {
            if (!L.pos || L.pos[me] == null) return;
            var f = L.dx * o.dx + L.dy * o.dy < 0 ? -1 : 1;
            left = left.filter(function(m) { if (L.pos[m] == null) return true; o.rel[m].v = f * (L.pos[m] - L.pos[me]) > 0 ? 1 : -1; return false; });          // +1: that mode is to this one's right
        };
        Array.from(near.keys()).filter(function(m) { return String(m) === me || near.get(m)[0][0] < 2 * SAME_M; }).sort(function(a, b) { return rankOf[a] - rankOf[b] || (String(a) < String(b) ? -1 : 1); }).forEach(function(m) { if (left.length) tell(String(m) === me ? o : near.get(m)[0][1]); });
        if (left.length) tell(o);
    });

    var ends = {}, END_M = 400, END_RUN_M = 2000, END_IN_M = 200;          // where each mode's lines end: on the last stretch in to a terminal, the lanes keep the order they came in with instead of weaving into the order of its platforms
    own.forEach(function(p) { (ends[p.mode] = ends[p.mode] || []).push([p.x[0], p.y[0]], [p.x[p.n - 1], p.y[p.n - 1]]); });
    var endsNear = function(p, m, k) { return Math.min(p.s[k] - p.s[0], p.s[p.n - 1] - p.s[k]) < END_M || ends[m].some(function(e) { return dist(e[0] - p.x[k], e[1] - p.y[k]) < END_M; }); };
    var onTrackOf = function(m, p, k) {          // how far to one side mode m's track is, where it is this very track running this way; null where it is not
        var px = p.x[k], py = p.y[k], ux = p.ox[k], uy = p.oy[k], cx = Math.floor(px / R), cy = Math.floor(py / R), best = 2.5, side = null, done = new Set();
        for (var i = -1; i <= 1; i++) for (var j = -1; j <= 1; j++) (grid.get(key(cx + i, cy + j)) || []).forEach(function(z) {
            if (String(z.mode) !== String(m) || Math.abs(z.x - px) > SAME_M || Math.abs(z.y - py) > SAME_M) return;
            var P = z.part; for (var q = Math.max(0, z.k - 1); q <= Math.min(P.n - 2, z.k); q++) {
                var id = P.ix + ':' + q; if (done.has(id)) continue; done.add(id);
                var ex = P.x[q + 1] - P.x[q], ey = P.y[q + 1] - P.y[q], l = dist(ex, ey); if (!l || Math.abs(ex * ux + ey * uy) < 0.95 * l) continue;
                var t = Math.max(0, Math.min(1, ((px - P.x[q]) * ex + (py - P.y[q]) * ey) / (l * l))), bx = P.x[q] + t * ex - px, by = P.y[q] + t * ey - py, d = dist(bx, by); if (d < best) { best = d; side = ux * by - uy * bx; }
            }
        });
        return side;
    };
    var Lanes = function(p, m, o, n) {          // one other mode beside path p, over its points o .. o + n - 1: which side, how far, how alongside, eased along the track
        var a = {s: new Float32Array(n).fill(NaN), r: new Float32Array(n), al: new Float32Array(n)};
        for (var i = 0; i < n; i++) { var x = p.rep[o + i], c = x.rel && x.rel[m], g = p.rsg[o + i]; if (c) { a.r[i] = c.v * g; a.s[i] = c.s * g; a.al[i] = c.al; } }
        var turns = function(a, b) { for (var q = Math.max(0, a); q <= Math.min(n - 1, b); q++) if (p.brk[o + q]) return true; return false; };          // a turn-round in between: the sides really do swap there
        var held = function(k, way) { var q = k; while (q + way >= 0 && q + way < n && a.r[q + way] && (a.r[q + way] > 0) === (a.r[k] > 0)) q += way; return Math.abs(p.s[o + q] - p.s[o + k]); };          // how far the side at k is held from there on
        for (var k0 = 0; k0 < n;) {          // a side held for only a short way, with the other side either way of it, is a stray reading: it takes the side around it, so the lanes never cross and cross back
            if (!a.r[k0]) { k0++; continue; }
            var k1 = k0; while (k1 + 1 < n && a.r[k1 + 1] && (a.r[k1 + 1] > 0) === (a.r[k0] > 0)) k1++;
            var before = k0 > 0 ? a.r[k0 - 1] : 0, after = k1 + 1 < n ? a.r[k1 + 1] : 0;
            if (before && after && (before > 0) === (after > 0) && (before > 0) !== (a.r[k0] > 0) && p.s[o + Math.min(n - 1, k1 + 1)] - p.s[o + Math.max(0, k0 - 1)] < GLOW_FLIP_M && !turns(k0 - 1, k1 + 1)) for (var q = k0; q <= k1; q++) a.r[q] = before;
            else if (!before !== !after && (before || after) * a.r[k0] < 0 && p.s[o + k1] - p.s[o + k0] < END_RUN_M && !(before ? turns(k0 - 1, k1 - 1) : turns(k0 + 1, k1 + 1)) && held(before ? k0 - 1 : k1 + 1, before ? -1 : 1) >= Math.min(END_IN_M, p.s[o + k1] - p.s[o + k0]) && endsNear(p, m, o + (before ? k1 : k0))) for (var q = k0; q <= k1; q++) a.r[q] = before || after;
            k0 = k1 + 1;
        }

        var al0 = a.al.slice(), D = 2 * GLOW_EASE_M;          // a short dip where the mode is alongside, on the same side, either way of it (a curve traced point by point, its points facing apart) is still alongside
        for (var k = 0; k < n; k++) if (al0[k] < 1) {
            var b = 0, f = 0, rb = 0, rf = 0;
            for (var q = k - 1; q >= 0 && p.s[o + k] - p.s[o + q] <= D; q--) if (al0[q] > b) { b = al0[q]; rb = a.r[q]; }
            for (var q = k + 1; q < n && p.s[o + q] - p.s[o + k] <= D; q++) if (al0[q] > f) { f = al0[q]; rf = a.r[q]; }
            if (rb && rf && (rb > 0) === (rf > 0) && Math.min(b, f) > al0[k] && !turns(k - 1, k + 1)) { a.al[k] = Math.min(b, f); a.r[k] = rb; }
        }

        for (var way = -1; way <= 1; way += 2) for (var k = way < 0 ? n - 1 : 0; k >= 0 && k < n; k += way) {          // round a bend side by side and parting soon after, the two keep their lanes to the very end of the leg they share, as far as they are on the same track, though the bends either side make them look to part before it
            var was = k - way; if (was < 0 || was >= n || a.al[k] > 0.9 || !(a.al[was] > 0.9) || !a.r[was] || p.brk[o + k] || p.brk[o + was]) continue;
            for (var e = was, bent = false; !bent && e >= 0 && e < n && a.al[e] > 0.9 && !p.brk[o + e] && Math.abs(p.s[o + e] - p.s[o + k]) < GLOW_LEG_M; e -= way) bent = p.ox[o + e] * p.ox[o + k] + p.oy[o + e] * p.oy[o + k] < 0.7;
            var d = bent ? onTrackOf(m, p, o + k) : null; if (d === null) continue;
            a.al[k] = 1; a.s[k] = d; a.r[k] = a.r[was];
        }

        var s = a.s, last = NaN;          // where the mode is not alongside (or only crosses), its distance held from the nearest point where it is; each stretch where it is eased on its own, so a far reading never bleeds across a gap into a near one
        for (var k = 0; k < n; k++) if (a.al[k] < 0.3) s[k] = NaN;
        var s0 = s.slice(); if (s.every(function(v) { return isNaN(v); })) return null;          // never properly alongside: not beside this line at all (with no distance to go by, the whole line would be lost)
        for (var k0 = 0; k0 < n;) { if (isNaN(s[k0])) { k0++; continue; } var k1 = k0; while (k1 + 1 < n && !isNaN(s[k1 + 1])) k1++; s.set(smooth(p, s.subarray(k0, k1 + 1), GLOW_EASE_M, o + k0), k0); k0 = k1 + 1; }
        for (var k = 0; k < n; k++) if (a.al[k] > 0.9 && Math.abs(s0[k]) < 2.5) s[k] = s0[k];          // on the very same track it is right beside it, even just past where the two come together
        for (var k = 0; k < n; k++) { if (isNaN(s[k])) s[k] = last; else last = s[k]; }
        last = NaN;
        for (var k = n - 1; k >= 0; k--) { if (isNaN(s[k])) s[k] = last; else last = s[k]; }
        return {m: m, w: widthOf[m], k0: o, s: s, r: smooth(p, a.r, GLOW_EASE_M, o), al: smooth(p, a.al, GLOW_EASE_M * 0.3, o)};          // the distance and the side ease over a longer way (so a ribbon's spacing stays even where the tracks wander), and a crossing lets go at once
    };

    // every line of a mode at one spot reads its neighbours from that spot's representative, so lines of one mode stay on top of each other; each neighbour eased in and out along the track, kept only over the stretches where it runs alongside (from point k0 of the path)
    var NB_MARGIN_M = 6 * GLOW_EASE_M;          // this far either side of where a neighbour is alongside, its easing has died away; further apart, two such stretches are kept apart
    eachPath(function(p) {
        var live = new Map();          // other mode -> the points where it runs alongside
        for (var k = 0; k < p.n; k++) {
            var o = p.rep[k]; if (!o.rel) continue;
            var ms = o.live || (o.live = Object.keys(o.rel).filter(function(m) { return o.rel[m].al > 0.01; }));          // the same for every point that shares the spot
            for (var q = 0; q < ms.length; q++) (live.get(ms[q]) || live.set(ms[q], []).get(ms[q])).push(k);
        }

        p.nb = [];
        live.forEach(function(ks, m) {
            for (var i = 0; i < ks.length;) {
                var j = i; while (j + 1 < ks.length && (ks[j + 1] - ks[j] <= 4 || p.s[ks[j + 1]] - p.s[ks[j]] < 2 * NB_MARGIN_M)) j++;          // a few points apart (where they are sparse) counts as near too
                var k0 = Math.max(0, ks[i] - 1), k1 = Math.min(p.n - 1, ks[j] + 1);          // at least a point either side, so the lane eases off to nothing
                while (k0 > 0 && p.s[ks[i]] - p.s[k0 - 1] < NB_MARGIN_M) k0--;
                while (k1 < p.n - 1 && p.s[k1 + 1] - p.s[ks[j]] < NB_MARGIN_M) k1++;
                var near = Lanes(p, m, k0, k1 - k0 + 1); if (near) p.nb.push(near);
                i = j + 1;
            }
        });
    });

    var byLine = new Map();
    own.forEach(function(p) {          // on a short leg between two bends, drawn the way the leg itself goes
        var leg = [], own1 = function(k) { return p.ox[k] !== p.dx[k] || p.oy[k] !== p.dy[k]; };
        for (var k = 0; k < p.n; k++) {
            if (!own1(k)) continue;
            var both = 0; for (var way = -1; way <= 1; way += 2) for (var q = k + way; q >= 0 && q < p.n && !p.brk[q] && Math.abs(p.s[q] - p.s[k]) < GLOW_LEG_M; q += way) if (p.ox[q] * p.ox[k] + p.oy[q] * p.oy[k] < 0.7) { both++; break; }
            if (both === 2) leg.push(k);
        }

        leg.forEach(function(k) {          // and through the bends at either end of it
            for (var way = -1; way <= 1; way += 2) for (var q = k; q >= 0 && q < p.n && Math.abs(p.s[q] - p.s[k]) < GLOW_LEG_M; q += way) if (own1(q)) { p.dx[q] = p.ox[q]; p.dy[q] = p.oy[q]; }
        });
    });
    parts.forEach(function(p) { if (!byLine.has(p.id)) byLine.set(p.id, []); byLine.get(p.id)[p.pi] = p.same || p; });
    return {reg: reg, detail: LineDetail, lines: byLine};
}

// A line's points in screen pixels at the map's zoom, straight from its layout: its own track, drawn on its mode's shared track while their strokes would overlap, and when interlined pushed into its lane and pulled into the bundle while the modes are close on screen
var GLOW_SAME_PX = [1.5, 2.5];        // the least a line's tracks are merged under and apart over (on screen); wider lines merge while their strokes would overlap
var GLOW_OWN_M = 2;              // on the detailed map a line's own tracks further apart than this are each drawn where they are, as the tracer shows them
var BUNDLE_PX = [10, 1.45], BUNDLE_M = [480, 100, 3], BUNDLE_ONE_M = [60, 120], BUNDLE_TWO_M = [25, 40], BUNDLE_ROOM = [1.5, 2];          // interlined: a corridor’s lanes together no wider than BUNDLE_PX[0] at zoom 9, growing BUNDLE_PX[1] times each zoom in, nor, three lines or more within BUNDLE_M[1] of each other on the ground, than BUNDLE_M[0] there (so a downtown loop keeps its shape zoomed out) though never narrower than BUNDLE_M[2] lanes of its widest line, so three lines side by side keep their full spacing, as two do, and nothing springs apart where one of them leaves; past that the lanes close up and overlap, every line keeping its own width
// (where lines run together each is one stripe of the bundle, never red, purple, red, purple: its own tracks up to this far apart are drawn as one, easing apart again by the second; BUNDLE_ONE_M for three lines or more, BUNDLE_TWO_M for two, or until they are BUNDLE_ROOM times as far apart as the bundle is wide; zoomed in to where its tracks stand clearly apart on screen, BUNDLE_TWIN_PX, only while the other line runs on both of them, BUNDLE_BOTH_M)
var LANE_STRIPE = [2.8, 0.94, 13.5];          // lanes closed up to fit, zoomed out: each still gets this many pixels in a trunk of three lines or more; where they are closer than [1] of their full distance, up to zoom [2], each is drawn over the overlapping strokes as a stripe just as wide as its lane, so every line's color shows evenly
var BUNDLE_SPLIT = 4;          // where lines between cities are shown each in its own color, a corridor of them is given room for this many lanes side by side however far out the map is; more close up to fit
var BUNDLE_VIA_M = [22, 38];          // a line reached only through the ones in between is in the bundle up to this far off on the ground (the same railway): the far side of a downtown loop is not
var BUNDLE_TWIN_PX = [12, 16], BUNDLE_BOTH_M = [3, 8], BUNDLE_RUN = [100, 40];          // BUNDLE_RUN: how far either side a line must keep alongside (metres, or this many pixels)
// Whether line a, off to the side of point k, has a track right here as well, and this line one over there: the two share both tracks, whichever of them each was measured from. Worked out once a point
var BOTH_M = 4, BOTH_PAST_M = 250;          // BOTH_PAST_M: and this far on past where one of them ends, while its lane fades out
function SharesBoth(p, k, a) {
    if (!a.both) a.both = new Int8Array(a.r.length);
    var j = k - a.k0; if (a.both[j]) return a.both[j] > 0;
    if (!a.here) a.here = new Int8Array(a.r.length);
    var runs = function(id, x, y) {          // does the line go through there, the same way
        return (GlowLayout.lines.get(id) || []).some(function(P) { return !!P && PassesBy(P, x, y, p.dx[k], p.dy[k]); });
    }, here = function(i) {
        if (!a.here[i]) { k = a.k0 + i; var s = a.s[i]; a.here[i] = runs(a.m, p.x[k], p.y[k]) && runs(p.id, p.x[k] - p.dy[k] * s, p.y[k] + p.dx[k] * s) ? 1 : -1; } return a.here[i] > 0;
    }, k0 = k, ok = here(j);
    for (var d = -1; d <= 1 && !ok; d += 2) for (var i = j + d; i >= 0 && i < a.r.length && a.r[i] && !ok && Math.abs(p.s[a.k0 + i] - p.s[k0]) < BOTH_PAST_M && Math.abs(a.s[i] - a.s[j]) < BOTH_M; i += d) ok = here(i);
    a.both[j] = ok ? 1 : -1; return ok;
}

// Where a line goes round a small area (a downtown loop): how wide that is, in projected metres, and the lanes together take no more than LOOP_SHARE of it on each side, though at least LOOP_LANE_PX each; otherwise, zoomed out, they would fill it in
var LOOP_SHARE = 0.27, LOOP_LANE_PX = 1.9, LOOP_Z = [10, 15.5], LOOP_M = [300, 1600], LOOP_CELL_M = 80;          // loops no wider than LOOP_M[1], looked for on a grid of LOOP_CELL_M
function LoopRoom(id, x, y) {          // -> the width of the loop line id makes here, or Infinity
    var G = GlowLayout, all = G.loops = G.loops || new Map(), at = all.get(id), C = LOOP_CELL_M, key = function(i, j) { return i * 1048576 + j; };
    if (at === undefined) {
        var on = new Set(), pts = [], marks = new Map(), loops = [];
        (IsLocalRail(id) ? G.lines.get(id) || [] : []).forEach(function(p) { if (p) for (var k = 0; k + 1 < p.n; k++) { if (p.brk[k]) continue; var vx = p.x[k + 1] - p.x[k], vy = p.y[k + 1] - p.y[k], d = Math.hypot(vx, vy), n = Math.max(1, Math.ceil(d / 40)); for (var i = 0; i < n; i++) { var q = [p.x[k] + vx * i / n, p.y[k] + vy * i / n, vx / (d || 1), vy / (d || 1)], c = key(Math.round(q[0] / C), Math.round(q[1] / C)); if (!on.has(c)) { on.add(c); pts.push(q); } } } });
        var hit = function(px, py, ux, uy, from) { for (var s = from; s <= LOOP_M[1]; s += C / 2) if (on.has(key(Math.round((px + ux * s) / C), Math.round((py + uy * s) / C)))) return s; return 0; };
        pts.forEach(function(q, n) { if (n % 2 === 0) [1, -1].forEach(function(w) {          // across to its other side, and from the middle of that to both ends
            var nx = -q[3] * w, ny = q[2] * w, a = hit(q[0], q[1], nx, ny, LOOP_M[0]); if (!a) return; var cx = q[0] + nx * a / 2, cy = q[1] + ny * a / 2, b = hit(cx, cy, q[2], q[3], C), c = b && hit(cx, cy, -q[2], -q[3], C); if (!c || b + c > LOOP_M[1] || b + c < LOOP_M[0]) return;
            var L = loops.find(function(l) { return Math.hypot(l.x - cx, l.y - cy) < l.long * 0.6; }), m = Math.min(a, b + c), long = Math.max(a, b + c); if (L) { L.wide.push(m); L.long = Math.max(L.long, long); } else loops.push({x: cx, y: cy, wide: [m], long: long});
        }); });
        loops.forEach(function(l) { if (l.wide.length < 3) return; l.wide.sort(function(a, b) { return a - b; }); var m = l.wide[l.wide.length >> 1]; pts.forEach(function(q) { if (Math.hypot(q[0] - l.x, q[1] - l.y) > l.long * 0.85) return; var c = key(Math.round(q[0] / C), Math.round(q[1] / C)); marks.set(c, Math.min(m, marks.get(c) || Infinity)); }); });
        all.set(id, at = marks.size ? marks : null);
    }
    if (!at) return Infinity;
    var i = Math.round(x / C), j = Math.round(y / C), best = Infinity; for (var u = -1; u <= 1; u++) for (var v = -1; v <= 1; v++) best = Math.min(best, at.get(key(i + u, j + v)) || Infinity); return best;
}

function GlowPlacer(z, inter, w, id) {          // where a layout point is drawn at zoom z (projected metres), for lines and for the platforms and stops on them alike; -> [x, y, how far it was moved sideways into its lane, how far it is drawn on its line's other track]
    w = LineWidthAt(w || 3, z, id);          // lanes as wide as the lines are drawn at this zoom
    var sameLo = Math.max(GLOW_SAME_PX[0], w - 0.5), sameHi = Math.max(GLOW_SAME_PX[1], w + 0.5);          // a line's tracks are drawn as one while their strokes would overlap, and as a double track once they part
    var mpp = 2 * Math.PI * 6378137 / (256 * Math.pow(2, z));
    var ease = function(v, a, b) { var f = v <= a ? 1 : v >= b ? 0 : 1 - (v - a) / (b - a); return f * f * (3 - 2 * f); };
    var shut = inter && z < TRACK_TRACED_ZOOM ? PlatformYards().filter(function(y) { return !YardOpen(y, z); }) : [], yards = inter ? PlatformYards().filter(function(y) { return YardOpen(y, z); }) : [], eases = new Map(yards.map(function(y) { return [y, YardEase(y, z)]; })), byLine = new Map(), yardsOf = function(p) { var v = byLine.get(p.id); if (!v) byLine.set(p.id, v = yards.filter(function(y) { return y.ids.has(String(p.id)); })); return v; };
    var gap = GLOW_GAP_PX[GlowMode ? 0 : 1], cap = BUNDLE_PX[0] * Math.pow(BUNDLE_PX[1], z - 9), fs = [], close = 0, wide = 0;
    var widths = new Map(), widthOf = function(a) { var v = widths.get(a.m); if (v === undefined) widths.set(a.m, v = LineWidthAt(a.w, z, a.m)); return v; };          // each weight's width and each mode's place in the lanes, worked out once
    var guided = new Map(), guide = function(m) { var v = guided.get(m); if (v === undefined) guided.set(m, v = OnGuideway(m)); return v; }, apartAll = inter && z < GUIDEWAY_Z;
    var yields = id != null && inter && YieldsLane(id), gives = new Map(), give = function(a) { var v = gives.get(a.m); if (v === undefined) { var aw = widthOf(a); gives.set(a.m, v = yields ? (w <= LANE_YIELD * aw ? 1 : 0) : YieldsLane(a.m) && aw <= LANE_YIELD * w ? -1 : 0); } return v; };          // 1: this line makes way for it, -1: it makes way for this one
    var laned = new Map(), lanes = function(m) { var v = laned.get(m); if (v === undefined) laned.set(m, v = !LaneModes || LaneModes.has(String(m))); return v; };
    var shift = 0, side = function(x, t, r, far) { r = r < 0 ? -1 : 1; var f = 1 - (1 - ease(Math.abs(x), t * LANE_SIDE[0], t * LANE_SIDE[1])) * (1 - ease(far, 1, 6)); return f === 1 ? r : f * r - (1 - f) * (x < 0 ? -1 : 1); };          // shift: how far this spot is drawn over on its other track; side: which side of a line alongside its lane is on: the bundle's order, and once the two stand visibly apart, the side it is really on
    var beside = function(p, k, a) {          // how far to the side line a is at point k: the layout measures it from the first of a line's two tracks, so on the other one it is whichever is nearer, as measured or from where this track really is
        var s = a.s[k - a.k0]; if (p.ro[k]) return s + p.ro[k] - shift * (p.sy[k] * p.dx[k] - p.sx[k] * p.dy[k]);          // measured from another line's track: from where this one is drawn instead
        if (p.twp[k] < 0 || p.all[p.twp[k]].id !== p.id || !(p.sx[k] || p.sy[k])) return s;
        var t = s - p.sx[k] * p.dy[k] + p.sy[k] * p.dx[k]; return Math.abs(t) < Math.abs(s) / 2 ? 0 : Math.abs(t) < Math.abs(s) ? t : s;          // (round a curve that is out by a few metres: nearly on it is on it)
    };
    var onTracks = null, inYard = function(p, x, y) { var out = [0, null]; if (inter && yards.length) yardsOf(p).forEach(function(Y) { var f = YardAt(Y, x, y, eases.get(Y)); if (f > out[0]) out = [f, Y]; }); return out; };
    var pair = function(m, px) { return Math.max(ease(m, BUNDLE_TWO_M[0], BUNDLE_TWO_M[1]), ease(m / mpp, px * BUNDLE_ROOM[0], px * BUNDLE_ROOM[1])); };          // lines that share both their tracks, m metres apart: drawn as one bundle px wide, until there is room for two with a clear space between
    var spread = function(p, k) {          // the other modes alongside at point k (into fs) -> how wide the bundle is there
        var tot = w, made = 0; fs.length = 0; close = 0; wide = w;
        var Y = onTracks && onTracks.tracks;          // at a big station's platforms its lines lie on their own tracks, over one another
        if (inter) for (var i = 0, by = [], apart = false; i < p.nb.length; i++) {          // interlined, each other mode alongside counts while it is near on screen: it takes a lane beside this one and pulls the two together (through stations too: the platforms follow the lanes)
            var a = p.nb[i], j = k - a.k0; if (j < 0 || j >= a.r.length) continue;          // only near its own stretch of this path
            var r = a.r[j]; if (!r || !lanes(a.m) || (apartAll && guide(a.m) !== guide(p.id)) || (Y && Y.lanes.has(String(a.m)))) continue;
            var aw = widthOf(a), t = (w + aw) / 2 + gap, x = beside(p, k, a) / mpp, f = ease(Math.abs(x), t * GLOW_PULL[0], t * GLOW_PULL[1]);
            if (f < 1 && z < TRACK_TRACED_ZOOM && LineDetail === 'detailed' && Math.abs(x) < TRACK_PULL_PX[1] && Math.abs(a.s[j]) > GLOW_OWN_M && SharesBoth(p, k, a)) f = Math.max(f, ease(Math.abs(x), TRACK_PULL_PX[0], TRACK_PULL_PX[1]) * pair(Math.abs(x) * mpp, w + aw + 2 * gap));          // each line's two tracks are drawn as one here: all of them round the same middle, or they would cross over one another
            if (f < 1) apart = true;
            by.push({i: i, x: x, w: aw, f: f, c: Math.min(1, Math.abs(r) * LANE_SWAP) * a.al[j]});
        }

        if (apart && !onTracks && by.length > 1) {          // (not among a big station's own tracks) further off, but with others in between each near the next, or beside a bundle wide enough to reach it: all one bundle, so every line in it counts the same lanes
            var me = {x: 0, w: w, f: 1, c: 1}, all = [me].concat(by), touch = function(a, b, t) { return ease(Math.abs(a.x - b.x), t * GLOW_PULL[0], t * GLOW_PULL[1]); };
            all.forEach(function(a) { a.W = 0; all.forEach(function(b) { a.W += (b.w + gap) * b.c * touch(a, b, (a.w + b.w) / 2 + gap); }); });          // how wide the bundle on its own track is
            for (var left = by.slice(), last = me; left.length; left = left.filter(function(a) { return a !== last; })) {          // from this line outward, the surest first
                left.forEach(function(a) { a.f = Math.max(a.f, last.f * last.c * touch(a, last, Math.max((a.w + last.w) / 2 + gap, (a.W + last.W) / 2)) * ease(Math.abs(a.x) * mpp, BUNDLE_VIA_M[0], BUNDLE_VIA_M[1])); });
                last = left.reduce(function(a, b) { return b.f * b.c > a.f * a.c ? b : a; }); if (!last.f) break;
            }
        }

        if (inter) for (var i = 0; i < by.length; i++) {
            var a = by[i], f = a.f * a.c; if (!a.f) continue;
            fs.push(a.i, f); var g1 = give(p.nb[a.i]); if (g1 < 0) continue; if (g1) made = Math.max(made, f); tot += f * (a.w + gap); wide = Math.max(wide, a.w); if (Math.abs(a.x) * mpp < BUNDLE_M[1]) close++;          // (a line that makes way is no part of how crowded it is)
        }

        if (made) { tot -= made * w; close = Math.max(0, close - 1); }
        return tot;
    };
    var shared = function(p, k, a) {          // how surely line a runs along this line's two tracks here, so they are drawn as one stripe beside it
        var run = 0, j0 = k - a.k0, reach = Math.max(BUNDLE_RUN[0], BUNDLE_RUN[1] * mpp);          // the furthest it gets from this track a little way either side: a line only crossing here does not count
        for (var d = -1; d <= 1; d += 2) for (var j = j0; j >= 0 && j < a.r.length && a.r[j]; j += d) { run = Math.max(run, Math.abs(beside(p, a.k0 + j, a))); if (Math.abs(p.s[a.k0 + j] - p.s[k]) > reach) break; }
        var by = ease(p.sg[k] / mpp, BUNDLE_TWIN_PX[0], BUNDLE_TWIN_PX[1]) * ease(run / mpp, BUNDLE_TWIN_PX[0], BUNDLE_TWIN_PX[1]); if (by === 1) return 1;
        var P = p.all[p.twp[k]], t = p.tw[k], far = Infinity;
        for (var i = 0; t >= 0 && i < P.nb.length; i++) { var b = P.nb[i], j = t - b.k0; if (b.m === a.m && j >= 0 && j < b.r.length && b.r[j]) far = Math.min(far, Math.abs(b.s[j])); }
        return Math.max(by, ease(Math.max(far, run), BUNDLE_BOTH_M[0], BUNDLE_BOTH_M[1]));
    };
    var T = w + TRACK_GAP_PX, apart = function(p, u) {          // a line's two tracks, u apart on screen: along the whole line either one stroke or two with a clear gap between, never two half over each other, which would look like one stroke getting thicker and thinner
        if (GlowUsual(p) / mpp < TRACK_TWO * T) return ease(u, T, T * TRACK_WIDE);          // one, but for where they are well apart
        return TracksOut(u, T);
    };
    var shutAt = function(p, k) { var f = 0; shut.forEach(function(y) { if (y.ids.has(String(p.id))) f = Math.max(f, YardAt(y, p.x[k], p.y[k], YARD_EASE_M[0])); }); return f; };
    var split = new Map(), isSplit = function(m) { var v = split.get(m); if (v === undefined) split.set(m, v = !IsLocalRail(m) && !IsFastRail(m) && SplitModes.has(ModeOfLine(m))); return v; };
    var roomy = function(p) { if (isSplit(p.id)) return true; for (var j = 0; j < fs.length; j += 2) if (isSplit(p.nb[fs[j]].m)) return true; return false; };
    var place = function(p, k) {
        var sd = Math.hypot(p.sx[k], p.sy[k]), own = sd > GLOW_OWN_M && sd > TRACK_ONE_PX * mpp && LineDetail === 'detailed' && p.twp[k] >= 0 && p.all[p.twp[k]].id === p.id, g = own ? apart(p, sd / mpp) : sd ? ease(p.sg[k] / mpp, sameLo, sameHi) * ease(sd / mpp, sameHi, sameHi * 2.5) * (1 - p.pin[k] * (1 - ease(sd / mpp, sameLo, sameHi))) : 1, lane = 0, mid = 0, wt = 1, many = 0;          // decided by the stretch's own distance (so a stretch is all one stroke or all two), letting go only where the tracks clearly part, and each track kept on its own platform once the two are apart on screen
        shift = g; var tot = spread(p, k), most = roomy(p) ? Math.max(cap, BUNDLE_SPLIT * (wide + gap)) : cap, lim = close >= 2 ? Math.min(most, Math.max(BUNDLE_M[0] / mpp, (most > cap ? BUNDLE_SPLIT : BUNDLE_M[2]) * (wide + gap), LANE_STRIPE[0] * tot / (w + gap))) : most; if (close >= 2 && tot > w && z > LOOP_Z[0] && z < LOOP_Z[1]) { var loop = LoopRoom(p.id, p.x[k], p.y[k]); for (var j = 0; j < fs.length; j += 2) if (fs[j + 1] > 0.5) loop = Math.min(loop, LoopRoom(p.nb[fs[j]].m, p.x[k], p.y[k])); if (loop < Infinity) lim = Math.min(lim, Math.max(LOOP_SHARE * loop / mpp, LOOP_LANE_PX * tot / (w + gap))); }
        var q = tot > lim ? lim / tot : 1, thin = 1, shutTo = q; if (onTracks && onTracks.thin) { thin = Math.min(1, onTracks.thin / (tot * q)); q *= thin; }          // a crowded corridor closes its lanes up to fit
        for (var j = 0, way = 0, out = 0, next = 0; j < fs.length; j += 2) { var a = p.nb[fs[j]], f = fs[j + 1], g1 = give(a); if (g1 < 0) continue; var far0 = beside(p, k, a); if (g1) next = Math.max(next, widthOf(a)); var to = side(far0 / mpp, (w + widthOf(a)) / 2 + gap, a.r[k - a.k0], Math.abs(p.ro[k])); lane += to * f * (widthOf(a) + gap) * q / 2; mid += far0 * f; wt += f; if (g1) { way = Math.max(way, f); out += to * f; } }
        if (way) { wt -= way; lane += Math.max(-1, Math.min(1, out)) * (w + gap + next * (1 - q)) / 2; }          // the others stay round their own middle, and this one goes all the way out beside them, clear of the outermost however closed up they are
        if (sd && sd <= TRACK_ONE_PX * mpp && p.twp[k] >= 0 && p.all[p.twp[k]].id === p.id) g = 1;          // less than a pixel apart: one stroke
        var far = sd / mpp > TRACK_PULL_PX[0] && fs.length ? shutAt(p, k) : 0;          // a big station not yet opened out: all of a line's tracks through it are one lane, however wide it is
        if (sd && g < 0.9999 && z < TRACK_TRACED_ZOOM && (far || sd / mpp < TRACK_PULL_PX[1]) && fs.length && p.twp[k] >= 0 && p.all[p.twp[k]].id === p.id) for (var j = 0; j < fs.length; j += 2) many += fs[j + 1] * shared(p, k, p.nb[fs[j]]);
        if (many) g = Math.max(g, Math.max(far, ease(sd / mpp, TRACK_PULL_PX[0], TRACK_PULL_PX[1])) * Math.max(Math.min(1, many) * pair(sd, tot + gap), Math.min(1, Math.max(0, many - 1)) * ease(sd, BUNDLE_ONE_M[0], BUNDLE_ONE_M[1])));          // never far on screen, and from TRACK_TRACED_ZOOM each track where it was traced: decided by zoom, as one switching by distance alone would flicker along a line
        var o = mid / wt + lane * mpp, c = 0;
        for (var j = k - 1; j <= k + 1; j += 2) if (j >= 0 && j < p.n) { var ex = p.x[j] - p.x[k], ey = p.y[j] - p.y[k], el = Math.hypot(ex, ey); if (el) c = Math.max(c, Math.abs(ex * p.dx[k] + ey * p.dy[k]) / el); }
        var mo = o / Math.max(0.5, c || 1);          // at a corner point (its direction the diagonal between the tracks either side) the lane goes out to the mitre, so each lane keeps its width round the corner instead of pinching in
        return [p.x[k] + p.sx[k] * g - p.dy[k] * mo, p.y[k] + p.sy[k] * g + p.dx[k] * mo, o, g, thin, shutTo];
    };
    var placedAt = new Map(), placed = function(p, k) {          // lines sharing a track ask for the same spots over and over
        if (onTracks) return place(p, k); var m = placedAt.get(p); if (!m) placedAt.set(p, m = new Map());
        var q = m.get(k); if (!q) m.set(k, q = place(p, k)); return q;
    };
    var copies = z >= OWN_CASING_Z && LineDetail === 'detailed';          // from here in each pass has an edge of its own, so two over one track would show as two
    var put = function(p, k) {          // a track drawn as one with another (its own way out, or another line of its mode) is moved just as that one is, lane and all, from the nearest spot on it (its representative point can be well along the track, and a curve would be cut short)
        var t = p.tw ? p.tw[k] : -1, P = t < 0 ? null : p.all[p.twp[k]], C = copies && P ? GlowCopies(p) : null, c = C ? C.at[k] : -1;
        if (c >= 0) {          // the same track over again: left to that pass
            P = C.on[k]; var i = Math.floor(c), f = c - i, a = placed(P, i), b = f ? placed(P, i + 1) : a, w = P.dx[i] * p.dx[k] + P.dy[i] * p.dy[k] < 0 ? -1 : 1, m = function(j) { return a[j] + (b[j] - a[j]) * f; }, o = [m(0), m(1), m(2) * w, 1, m(4), m(5)];
            o.copy = true; o.g = placed(p, k)[3]; return o;          // g: what its neighbors ease from, as if it were drawn itself
        }

        var q = placed(p, k); if (!P || !q[3]) return q;
        if (q[3] < 0) return q;          // eased out from its other track, not in to it
        var r = placed(P, t).slice(), g = q[3], s = P.dx[t] * p.dx[k] + P.dy[t] * p.dy[k] < 0 ? -1 : 1; r[2] *= s;
        var x = p.x[k] + p.sx[k] + r[0] - P.x[t], y = p.y[k] + p.sy[k] + r[1] - P.y[t];
        return [q[0] + (x - q[0]) * g, q[1] + (y - q[1]) * g, q[2] + (r[2] - q[2]) * g, g, q[4], q[5]];
    };
    var mix = function(a, b, f) {
        var o = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, a[3] + (b[3] - a[3]) * f, a[4] + (b[4] - a[4]) * f, a[5] + (b[5] - a[5]) * f];
        if (a.g !== undefined || b.g !== undefined) { var g0 = a.g === undefined ? a[3] : a.g, g1 = b.g === undefined ? b[3] : b.g; o.g = g0 + (g1 - g0) * f; if (a.copy && b.copy) o.copy = true; }          // between two spots left to another pass it is left to it as well
        return o;
    };
    var three = function(p, k, Y) { var a = put(p, k); onTracks = {thin: w + Y.span / mpp}; var b = put(p, k); onTracks = {tracks: Y}; var c = put(p, k); onTracks = null; return [a, b, c]; };          // in its lane, in its lane with them all closed up, on its own track
    var blend = function(q, f) { return f < YARD_MEET ? mix(q[0], q[1], f / YARD_MEET) : mix(q[1], q[2], (f - YARD_MEET) / (1 - YARD_MEET)); };
    // one lane a line through a big station not yet opened out (YardHalls)
    var loopYards = new Map(), inLoop = function(y) {          // a station on a small loop whose lanes are closed up there keeps them as they are all the way round
        var v = loopYards.get(y); if (v !== undefined) return v; v = false;
        if (z > LOOP_Z[0] && z < LOOP_Z[1] && y.lanes.size > 2) { var r = Infinity; y.ids.forEach(function(id) { y.segs.forEach(function(s) { r = Math.min(r, LoopRoom(GlowLayout.lines.has(id) ? id : +id, (s[0] + s[2]) / 2, (s[1] + s[3]) / 2)); }); }); v = LOOP_SHARE * r / mpp < y.lanes.size * (w + gap); }
        loopYards.set(y, v); return v;
    };
    var hallsOf = new Map(), closed = function(p) { var v = hallsOf.get(p); if (v === undefined) { v = null; if (inter && z >= HALL_MIN_Z && LineDetail === 'detailed') PlatformYards(true).forEach(function(y) { if (y.ids.has(String(p.id)) && !YardOpen(y, z) && !inLoop(y)) (v = v || []).push({y: y, h: null}); }); hallsOf.set(p, v); } return v; };
    var midAt = function(l, t) { var f = Math.max(0, Math.min(l.n - 1, (t - l.a) / HALL_STEP_M)), i = Math.min(l.n - 2, Math.floor(f)); return l.mid[i] + (l.mid[i + 1] - l.mid[i]) * (f - i); };
    var laneW = function(u) { if (u.w && u.wAt === z) return u.w; var e = GlowLayout.reg.find(function(e) { return String(e.Id) === u.lines[0].id; }); u.wAt = z; return (u.w = LineWidthAt(e ? e.Weight : 3, z, u.lines[0].id)); };
    var hallOrder = function(h, H) {          // its lines from side to side: by the tracks they use, those sharing any by how they lie in the trunk outside
        var us = h.units.filter(function(u) { return u.hall === H && lanes(u.lane); }), puts = new Map(), putOf = function(u) { var v = puts.get(u); if (!v) { var e = GlowLayout.reg.find(function(e) { return String(e.Id) === u.lines[0].id; }); puts.set(u, v = e ? PlacerNow(z, e.Weight, e.Id).put : put); } return v; };          // each line's own lane, as it is drawn: every line must come to the same order, whatever its own width
        var across = function(u, t) {          // where it lies in the trunk there
            var r = null, p = null; u.lines.some(function(l) { return l.runs.some(function(q) { return q.t0 <= t && t <= q.t1 && (r = q); }); }); if (!r) return 0;
            h.runs.forEach(function(rs, P) { if (rs.indexOf(r) !== -1) p = P; });
            for (var i = 0; i + 2 < r.pts.length && (r.pts[i + 1][0] - t) * r.way < 0; i++); var f = (t - r.pts[i][0]) / (r.pts[i + 1][0] - r.pts[i][0] || 1), own = putOf(u), q = mix(own(p, r.from + i), own(p, r.from + i + 1), Math.max(0, Math.min(1, f))); return h.V(q[0], q[1]);
        };
        var first = function(a, b) {          // out where both still run and the tracks have come together, on the side they go on together further
            var A = a.lines[0], B = b.lines[0], lo = Math.max(A.t0, B.t0), hi = Math.min(A.t1, B.t1), edge = Math.min(50, (hi - lo) / 5), l = Math.max(lo + edge, H.met[0] - HALL_EASE_PX[1]), r = Math.min(hi - edge, H.met[1] + HALL_EASE_PX[1]), sum = 0;
            if (Math.max(H.met[0] - l, r - H.met[1]) > 50) { if (H.met[0] - l > r - H.met[1]) r = H.met[0]; else l = H.met[1]; }
            for (var i = 0; i <= 6; i++) sum += across(a, l + (r - l) * i / 6) - across(b, l + (r - l) * i / 6);
            return sum;
        };
        var set = []; us.sort(function(a, b) { return a.lo - b.lo; }).forEach(function(u) { var s = set[set.length - 1]; if (s && u.lo < s.hi + 1) { s.us.push(u); s.hi = Math.max(s.hi, u.hi); } else set.push({hi: u.hi, us: [u]}); });
        return [].concat.apply([], set.map(function(s) { return s.us.sort(first); }));
    };
    var orders = new Map(), solved = new Map();
    var hallAt = function(h, H, i) {          // where each lane is there (metres across), each as near the middle of its own tracks as the ones beside it let it be
        var key = h.halls.indexOf(H), S = solved.get(h) || solved.set(h, []).get(h); S = S[key] || (S[key] = new Map()); var got = S.get(i); if (got) return got;
        var O = orders.get(H); if (!O) orders.set(H, O = hallOrder(h, H));
        var off = 0, t = i * HALL_STEP_M, blocks = [], turn = O.reduce(function(s, u) { return s + (midAt(u.lines[0], t + HALL_EVEN_M / 2) - midAt(u.lines[0], t - HALL_EVEN_M / 2)) / HALL_EVEN_M; }, 0) / (O.length || 1), sc = mpp * scOf(h) * Math.min(1 / HALL_TURN, Math.sqrt(1 + turn * turn));          // as far apart across the lanes themselves, where they slant off the axis
        var here = O.map(function(u) { var out = Math.max.apply(null, u.lines.map(function(l) { return l.off[0] && t < l.t0 ? l.t0 - t : l.off[1] && t > l.t1 ? t - l.t1 : 0; }).map(function(v) { return -v; })); return ease(-out * h.sc / mpp, 0, HALL_JOIN_PX); });          // one that has turned off takes no room
        var free = O.map(function(u) { return YieldsLane(u.lane); }), full = 0, most = 0, many = 0; O.forEach(function(u, n) { if (free[n]) return; full += (laneW(u) + gap) * here[n]; most = Math.max(most, laneW(u)); many += here[n]; });
        var lim = many > 2 ? Math.min(cap, Math.max(BUNDLE_M[0] / mpp, BUNDLE_M[2] * (most + gap), LANE_STRIPE[0] * many)) : Infinity, shutTo = full > lim ? lim / full : 1;          // a crowded station's lanes close up to fit as those of the corridors leading to it do (see place); a line that makes way keeps its full room, or it would be lost under them
        O.forEach(function(u, n) {
            if (n) off += ((laneW(O[n - 1]) + gap) * here[n - 1] + (laneW(u) + gap) * here[n]) / 2 * sc * (free[n] || free[n - 1] ? 1 : shutTo); var want = u.lines.reduce(function(s, l) { return s + midAt(l, t); }, 0) / u.lines.length - off; var much = Math.max(1e-6, here[n]); blocks.push({s: want * much, n: much, us: [[u, off]]});
            while (blocks.length > 1 && blocks[blocks.length - 2].s / blocks[blocks.length - 2].n > blocks[blocks.length - 1].s / blocks[blocks.length - 1].n) { var b = blocks.pop(), a = blocks[blocks.length - 1]; a.s += b.s; a.n += b.n; a.us = a.us.concat(b.us); }
        });
        var pos = blocks.map(function(b) { return b.s / b.n; }), once = O.every(function(u, n) { return O.every(function(v, m) { return m === n || v.lane !== u.lane; }); }), in0 = 0, all = 0, cut = [0];          // the space left between lanes further apart than they need be is closed up, as the platforms under them are not drawn yet; only where it is so wide that they are plainly two halls is some of it kept
        for (var n = 1; once && n < blocks.length; n++) {
            var A = blocks[n - 1].us, B = blocks[n].us, a1 = A[A.length - 1], b1 = B[0], open = (pos[n] + b1[1] - pos[n - 1] - a1[1]) / sc - ((laneW(a1[0]) + laneW(b1[0])) / 2 + gap), shut = Math.max(0, Math.min(open, 2 * HALL_SHUT_PX - open)) * Math.min(here[O.indexOf(a1[0])], here[O.indexOf(b1[0])]);
            cut.push(cut[n - 1] + shut * sc);
        }
        if (cut.length === blocks.length) { blocks.forEach(function(b, n) { in0 += cut[n] * b.us.length; all += b.us.length; }); pos = pos.map(function(v, n) { return v - cut[n] + in0 / all; }); }          // (round their common middle)
        got = new Map(); got.shutTo = shutTo; blocks.forEach(function(b, n) { b.us.forEach(function(e) { got.set(e[0], pos[n] + e[1]); }); }); S.set(i, got); return got;
    }, scOf = function(h) { return 1 / h.sc; };
    var hallLane = function(p, k, f, q) {          // -> [how surely, x, y] so far on from point k, or null
        var cs = closed(p); if (!cs) return null;
        for (var c = 0; c < cs.length; c++) {
            var y = cs[c].y, X = p.x[k], Y = p.y[k], X1 = p.x[k + 1] === undefined ? X : p.x[k + 1], Y1 = p.y[k + 1] === undefined ? Y : p.y[k + 1]; if (Math.max(X, X1) < y.box[0] || Math.max(Y, Y1) < y.box[1] || Math.min(X, X1) > y.box[2] || Math.min(Y, Y1) > y.box[3]) continue;
            var h = cs[c].h || (cs[c].h = YardHalls(y, z)), rs = h.runs.get(p), r = null; if (!rs) continue; for (var i = 0; i < rs.length && !r; i++) if (k >= rs[i].from && k + f <= rs[i].to) r = rs[i];
            var leg = !!r && !!r.leg, side = leg && r.side; if (!r) continue; if (leg) r = r.leg;
            h.sc = y.sc; var l = r.line || (r.line = h.lines.find(function(l) { return l.runs.indexOf(r) !== -1; })), H = l.hall, u = l.unit || (l.unit = h.units.find(function(u) { return u.lines.indexOf(l) !== -1; })); if (!lanes(u.lane)) continue;
            var x0 = p.x[k] + (f ? (p.x[k + 1] - p.x[k]) * f : 0), y0 = p.y[k] + (f ? (p.y[k + 1] - p.y[k]) * f : 0), t = h.T(q[0], q[1]), E = Math.min(HALL_EASE_PX[1], HALL_EASE_PX[0] * mpp / y.sc), way = t < H.met[0] ? -1 : t > H.met[1] ? 1 : 0, g = 1;
            var turned = r.turn[t < (H.a + H.b) / 2 ? 0 : 1] && (t < (H.a + H.b) / 2 ? r.t0 > H.met[0] - E : r.t1 < H.met[1] + E);
            if (leg) { if (!turned) continue; }
            else if (turned) g = 1;          // it turns off before the lanes let go: in its lane right to the corner
            else if (way) { var end = way < 0 ? Math.max(l.t0, H.met[0] - E) : Math.min(l.t1, H.met[1] + E), room = Math.abs(end - (way < 0 ? H.a : H.b)), e = Math.min(E, room); g = Math.max(0, Math.min(1, (end - t) * way / (e || 1))); }
            else if (t < H.a && l.t0 > H.met[0] - E) g = Math.max(0, Math.min(1, (t - l.t0) / Math.min(E, H.a - l.t0 || 1)));
            else if (t > H.b && l.t1 < H.met[1] + E) g = Math.max(0, Math.min(1, (l.t1 - t) / Math.min(E, l.t1 - H.b || 1)));
            if (!leg && !turned && (t < H.a && H.a - l.t0 < 1 || t > H.b && l.t1 - H.b < 1)) g = 1;          // the track ends with the platforms: in its lane to the very end
            if (!g) continue;
            var j = t / HALL_STEP_M, i = Math.floor(j), a = hallAt(h, H, i).get(u), b = hallAt(h, H, i + 1).get(u), v = a + (b - a) * (j - i), own = midAt(l, t) - u.lines.reduce(function(s, l) { return s + midAt(l, t); }, 0) / u.lines.length, off = Math.abs(own) * y.sc / mpp;
            v += own * (1 - ease(off, 4, 10));          // one of them going its own way further on
            if (leg) { var at0 = h.V(q[0], q[1]); if ((at0 - v) * side >= 0) return null; }          // round the corner: as far as its lane, and no further
            var P = p.twp[k] >= 0 && p.tw[k] >= 0 ? p.all[p.twp[k]] : null, twin = P && P.id === p.id && (h.runs.get(P) || []).some(function(q) { return p.tw[k] >= q.from && p.tw[k] <= q.to && l.runs.indexOf(q.leg || q) !== -1; });          // its line's other pass is in this very lane: left to that one
            return [g * g * (3 - 2 * g), h.ox + (t * y.ux - v * y.uy) * y.sc, h.oy + (t * y.uy + v * y.ux) * y.sc, twin ? 1 : 0, hallAt(h, H, i).shutTo];
        }
        return null;
    };
    var over = function(p, k, q, x, y) { return q[2] - (x - q[0]) * p.dy[k] + (y - q[1]) * p.dx[k]; };          // how far to the side of its track a spot is once moved from q to x, y
    var intoHall = function(q, h, p, k) { if (!h) return q; var f = h[0], x = q[0] + (h[1] - q[0]) * f, y = q[1] + (h[2] - q[1]) * f, o = [x, y, over(p, k, q, x, y), q[3] + (h[3] - q[3]) * f, q[4] + (1 - q[4]) * f, q[5] + ((h[4] || 1) - q[5]) * f]; if (q.copy) { o.copy = true; o.g = q.g; } o.hall = f; return o; };
    var thinYards = inter ? PlatformYards(true).filter(function(y) { return YardThins(y, z); }) : [], thinOf = new Map(), thinned = function(p) { var v = thinOf.get(p); if (v === undefined) { v = thinYards.filter(function(y) { return y.ids.has(String(p.id)) && YardTracks(y, z).has(p); }); thinOf.set(p, v = v.length ? v : null); } return v; };
    var intoThin = function(p, s, x, y, q) {          // near a big station of its own: on its very track, or on the one it cannot be told from
        var ys = thinned(p), h = null, at = null; if (!ys) return q; ys.forEach(function(Y) { var g = YardThinAt(Y, z, p, s, x, y); if (g && (!h || g[0] > h[0])) { h = g; at = Y; } }); if (!h) return q;
        var own = 1 - ease(h[3], THIN_ALONE[0], THIN_ALONE[1]); if (own && p.nb.some(function(a) { var d = s - p.s[a.k0]; return !at.lanes.has(String(a.m)) && d >= 0 && a.k0 + a.al.length <= p.n && s <= p.s[a.k0 + a.al.length - 1]; })) own = 0;          // clear of the station's other colors: its own track, whatever lane it had beside them
        var f = h[0] * Math.max(own, ease(Math.abs(q[2]) / mpp, 0.3, 2)), o; if (!f) return q;          // (in a lane beside other lines: left there)
        o = [q[0] + (h[1] - q[0]) * f, q[1] + (h[2] - q[1]) * f, q[2] * (1 - f), q[3] * (1 - f), q[4] + (1 - q[4]) * f, q[5] + (1 - q[5]) * f]; o.hall = f; return o;
    };
    var at = function(p, k) { var v = inYard(p, p.x[k], p.y[k]); return v[0] ? blend(three(p, k, v[1]), v[0]) : intoThin(p, p.s[k], p.x[k], p.y[k], hallAtPoint(p, k)); };
    var hallAtPoint = function(p, k) { var q = put(p, k); return closed(p) ? intoHall(q, hallLane(p, k, 0, q), p, k) : q; };
    var hallOn = function(p, k, j, f, q) {          // the same so far on from point k to point j: the places between have to go by the same lanes as the points, or a line near two big stations jumps to and fro between them
        if (!closed(p)) return q; var s = p.s[k] + (p.s[j] - p.s[k]) * f, a = k; while (a + 1 < j && p.s[a + 1] <= s) a++;
        var g = (s - p.s[a]) / (p.s[a + 1] - p.s[a] || 1); return intoHall(q, hallLane(p, a, g, q), p, g < 0.5 ? a : a + 1);
    };
    at.put = put;
    at.on = function(p, k, f) {          // so far on from point k
        if (!f) return at(p, k); if (f >= 1) return at(p, k + 1);
        if (thinned(p)) return intoThin(p, p.s[k] + (p.s[k + 1] - p.s[k]) * f, p.x[k] + (p.x[k + 1] - p.x[k]) * f, p.y[k] + (p.y[k + 1] - p.y[k]) * f, hallOn(p, k, k + 1, f, mix(put(p, k), put(p, k + 1), f)));
        if (!closed(p)) return mix(at(p, k), at(p, k + 1), f);
        var q = mix(put(p, k), put(p, k + 1), f); return intoHall(q, hallLane(p, k, f, q), p, f < 0.5 ? k : k + 1);
    };
    at.between = function(p, k, j) {          // from point k to point j where a station's lanes narrow onto its tracks: the places between, every few pixels, [how far along, the place], so a wide trunk closes up evenly however far apart the points are; null elsewhere
        if (thinned(p)) {
            var c = Math.min(400, Math.ceil((p.s[j] - p.s[k]) / mpp / THIN_FILL_PX)), p0 = put(p, k), p1 = put(p, j), did = false, all = []; if (c < 2) return null;
            for (var i = 1; i < c; i++) { var q0 = hallOn(p, k, j, i / c, mix(p0, p1, i / c)), q1 = intoThin(p, p.s[k] + (p.s[j] - p.s[k]) * i / c, p.x[k] + (p.x[j] - p.x[k]) * i / c, p.y[k] + (p.y[j] - p.y[k]) * i / c, q0); did = did || q1 !== q0; all.push([i / c, q1]); }
            if (did) return all;
        }
        if (j === k + 1 && closed(p)) {
            var m = Math.min(300, Math.ceil(Math.hypot(p.x[j] - p.x[k], p.y[j] - p.y[k]) / mpp / YARD_TAPER_PX)), some = false, got = []; if (m < 2) return null;
            var qa = put(p, k), qb = put(p, j); for (var i = 1; i < m; i++) { var L1 = hallLane(p, k, i / m, mix(qa, qb, i / m)); some = some || !!L1; got.push(L1); }
            if (some) { return got.map(function(h, i) { return [(i + 1) / m, intoHall(mix(qa, qb, (i + 1) / m), h, p, (i + 1) / m < 0.5 ? k : j)]; }); }
        }

        var ys = inter && yards.length ? yardsOf(p) : []; if (!ys.length) return null;
        var ax = p.x[k], ay = p.y[k], bx = p.x[j], by = p.y[j], n = Math.min(200, Math.ceil(Math.hypot(bx - ax, by - ay) / mpp / YARD_TAPER_PX)); if (n < 2) return null;
        var fs = [], Y = null, part = false; for (var i = 0; i <= n; i++) { var v = inYard(p, ax + (bx - ax) * i / n, ay + (by - ay) * i / n); fs.push(v[0]); Y = Y || v[1]; if (v[0] > 0 && v[0] < 1) part = true; }
        if (!part) return null;
        var a = three(p, k, Y), b = three(p, j, Y), out = [];
        for (var i = 1; i < n; i++) out.push([i / n, mix(blend(a, fs[i]), blend(b, fs[i]), i / n)]);
        return out;
    };
    return at;
}

var LANE_SWAP = 5;          // lines changing places keep their full lanes right up to the crossing: the side is eased over GLOW_EASE_M, and only the last fifth of that closes the lanes up
var LANE_JOIN_PX = 0.7, LANE_EASE_PX = 8;          // lanes part and join over about this far on screen
var TRACK_EASE_PX = 30, TRACK_ONE_PX = 0.6, TRACK_PULL_PX = [22, 32], TRACK_TRACED_ZOOM = 17.5, TRACK_LOOSE_M = 400, GLOW_SCRAP_PX = [12, 40];           // a line's other pass shows on its own no shorter than this on screen (the second: zoomed out past TRACK_TRACED_ZOOM)
var TRACK_GAP_PX = 1.2, TRACK_TWO = 0.8, TRACK_WIDE = 1.7, TRACK_NEAR = 0.4;          // a double track is drawn as two from where its usual spacing comes to TRACK_TWO of a stroke and this gap; below that as one, but for where it is TRACK_WIDE times as far apart
function TracksOut(u, T) {          // two tracks a little closer here than they are drawn: eased out to that gap, and in to one where they really meet
    if (u >= T) return 0; var v = Math.min(1, u / (T * TRACK_NEAR)), r = v * v * (3 - 2 * v); return u ? 1 - T * r / u : 1;
}
function GlowUsual(p) {          // how far apart (projected metres) a line's two tracks usually are along this part: the median, so a few streets where they split up do not count for the rest; worked out once
    if (p._usual != null) return p._usual;
    var d = [], last = -Infinity; for (var k = 0; k < p.n; k++) if (p.s[k] - last > 30 && p.twp[k] >= 0 && p.all[p.twp[k]].id === p.id) { var sd = Math.hypot(p.sx[k], p.sy[k]); if (sd > GLOW_OWN_M) { d.push(sd); last = p.s[k]; } }
    d.sort(function(a, b) { return a - b; }); return (p._usual = d.length ? d[d.length >> 1] : 0);
}

var TRACK_COPY_M = [2, 3.5];          // a line's other pass this near (projected metres) runs on the very same track, however its points fall; the second: still that track where it strays this far for a moment, between stretches of the first
function GlowCopies(p) {          // for each point, where an earlier pass of the line runs over this very spot: at: how far along that pass's points (12.4: 0.4 of the way from point 12 to 13), or -1; on: which pass; worked out once
    if (p._copy) return p._copy;
    var c = new Float64Array(p.n).fill(-1), D = new Float64Array(p.n).fill(Infinity), on = new Array(p.n).fill(null);
    var look = function(k, P, t) {
        var x = p.x[k], y = p.y[k], most = 2 * Math.hypot(P.x[t] - x, P.y[t] - y) + 30, bd = Math.min(D[k], TRACK_COPY_M[1]);
        for (var d = -1; d <= 1; d += 2) for (var q = t; q >= 0 && q < P.n && q + d >= 0 && q + d < P.n && Math.abs(P.s[q] - P.s[t]) <= most; q += d) {
            if (P === p && Math.abs(P.s[q] - p.s[k]) < most) break;          // round to the point itself
            var vx = P.x[q + d] - P.x[q], vy = P.y[q + d] - P.y[q], l2 = vx * vx + vy * vy, f = l2 ? Math.max(0, Math.min(1, ((x - P.x[q]) * vx + (y - P.y[q]) * vy) / l2)) : 0, e = Math.hypot(P.x[q] + vx * f - x, P.y[q] + vy * f - y);
            if (e < bd && Math.abs(vx * p.dx[k] + vy * p.dy[k]) >= 0.8 * Math.sqrt(l2)) { bd = D[k] = e; c[k] = q + d * f; on[k] = P; }
        }
    };
    for (var k = 0; k < p.n; k++) if (p.twp[k] >= 0 && p.all[p.twp[k]].id === p.id) look(k, p.all[p.twp[k]], p.tw[k]);
    for (var d = 1; d >= -1; d -= 2) for (var k = d > 0 ? 1 : p.n - 2; k >= 0 && k < p.n; k += d) if (c[k] < 0 && c[k - d] >= 0 && p.twp[k] >= 0 && p.all[p.twp[k]].id !== p.id) look(k, on[k - d], Math.floor(c[k - d]));          // a point matched to another line there: still on the pass its neighbor runs over

    for (var a = 0, b; a < p.n; a = b) {          // a stretch beyond the first distance: kept as a copy only where short, and between copies
        for (b = a; b < p.n && D[b] >= TRACK_COPY_M[0]; b++); if (b === a) { b++; continue; }
        var stays = a > 0 && b < p.n && p.s[b] - p.s[a - 1] < TRACK_LOOSE_M; for (var k = a; k < b && stays; k++) stays = c[k] >= 0;
        if (!stays) c.fill(-1, a, b);
    }

    return (p._copy = {at: c, on: on});
}

var GLOW_ROUND = 0.5, GLOW_CHUNK = 32;
function GlowChunks(p) {          // the box of every GLOW_CHUNK points of a part, and whether it turns round in them: worked out once
    if (p._ch) return p._ch;
    var C = GLOW_CHUNK, m = Math.ceil(p.n / C), out = p._ch = new Float64Array(m * 5);
    for (var i = 0; i < m; i++) {
        var a = Infinity, b = -Infinity, c = Infinity, d = -Infinity, e = 0;
        for (var k = i * C, end = Math.min(p.n, k + C); k < end; k++) { var x = p.x[k], y = p.y[k]; if (x < a) a = x; if (x > b) b = x; if (y < c) c = y; if (y > d) d = y; if (p.brk[k]) e = 1; }
        out.set([a, b, c, d, e], i * 5);
    }
    return out;
}

function GlowWhole(p) {          // a part's whole box, and the furthest it gets from its line's other pass (Infinity where it has none): worked out once
    if (p._whole) return p._whole;
    var c = GlowChunks(p), b = [Infinity, -Infinity, Infinity, -Infinity], back = 0;
    for (var i = 0; i < c.length; i += 5) { b[0] = Math.min(b[0], c[i]); b[1] = Math.max(b[1], c[i + 1]); b[2] = Math.min(b[2], c[i + 2]); b[3] = Math.max(b[3], c[i + 3]); }
    for (var k = 0; k < p.n && back < Infinity; k++) back = p.twp[k] >= 0 && p.all[p.twp[k]].id === p.id ? Math.max(back, p.sg[k], Math.hypot(p.sx[k], p.sy[k])) : Infinity;
    return (p._whole = {box: b, back: back});
}

// Big stations, three tracks or more side by side with lines sharing them: zoomed in until the tracks stand apart, the lanes give way and each line runs on the tracks it really uses, those sharing one taking turns along it in dashes
var YARD_FULL_M = 120, YARD_EASE_M = [120, 900], YARD_EASE_PX = [22, 120, 190], YARD_MEET = 0.9, YARD_TAPER_PX = 6, YARD_STEP_M = 4, YARD_SAME_M = 1.6, YARD_DASH_PX = 11, YARD_OPEN_PX = 5.5, YARD_SLIM = 0.72, YARD_SOLO_PX = 3.5;          // how far past the platforms that goes; the lanes come back over YARD_EASE_PX[0] on screen for each of them (within the other two, and within YARD_EASE_M on the ground), so a wide trunk narrows gently at any zoom; each lane gets thinner on the way, all of them together down to about the width of two tracks at YARD_MEET, where the dashes start
function PlatformYards(all) {          // all: those whose tracks no two lines share among them (solo)
    var G = GlowLayout; if (!G) return [];
    if (G.yards) return all ? G.yardsAll : G.yards;
    var byBase = {}, out = [];
    Object.keys(Stations).forEach(function(k) { var s = Stations[k], sp = s && s.Span; if (sp && sp.length > 1 && sp[0] && sp[sp.length - 1] && StopLines(k).length) (byBase[StationGroupBase(k)] || (byBase[StationGroupBase(k)] = [])).push(k); });
    var keyOf = {}; G.reg.forEach(function(e) { keyOf[e.Id] = String(SplitRoute(e) ? e.Id : e.ModeId); });
    Object.keys(byBase).forEach(function(b) {
        var ks = byBase[b]; if (ks.length < 3) return; var solo = !ks.some(function(k) { return new Set(StopLines(k).map(function(id) { return keyOf[id]; })).size > 1; });
        var pr = function(q) { var e = L.CRS.EPSG3857.project(L.latLng(q)); return [e.x, e.y]; }, sc = 1 / Math.cos(Stations[ks[0]].Location[0] * Math.PI / 180);
        var segs = ks.map(function(k) { var sp = Stations[k].Span; return pr(sp[0]).concat(pr(sp[sp.length - 1])); }), s0 = segs.reduce(function(a, s) { return Math.hypot(s[2] - s[0], s[3] - s[1]) > Math.hypot(a[2] - a[0], a[3] - a[1]) ? s : a; });
        var len = Math.hypot(s0[2] - s0[0], s0[3] - s0[1]) || 1, ux = (s0[2] - s0[0]) / len, uy = (s0[3] - s0[1]) / len, side = [];
        var same = segs.map(function(s) { var l = Math.hypot(s[2] - s[0], s[3] - s[1]) || 1; return Math.abs((s[2] - s[0]) * ux + (s[3] - s[1]) * uy) / l > 0.94; });          // the platforms running the same way as the longest: a subway crossing under them keeps its lanes
        segs = segs.filter(function(_, i) { return same[i]; });
        var cross = new Set(); ks.forEach(function(k, i) { if (!same[i]) StopLines(k).forEach(function(id) { cross.add(id); }); }); ks = ks.filter(function(_, i) { return same[i]; });
        segs.forEach(function(s) { side.push(((s[0] + s[2]) * -uy + (s[1] + s[3]) * ux) / 2); });
        side.sort(function(p, q) { return p - q; });
        var gaps = []; for (var i = 1; i < side.length; i++) if (side[i] - side[i - 1] > 2 * sc) gaps.push(side[i] - side[i - 1]);
        if (gaps.length < 2) return;
        gaps.sort(function(p, q) { return p - q; });
        var ids = new Set(), lanes = new Set(), box = [Infinity, Infinity, -Infinity, -Infinity], R = (YARD_FULL_M + YARD_EASE_M[1]) * sc;
        ks.forEach(function(k) { StopLines(k).forEach(function(id) { if (cross.has(id)) return; ids.add(String(id)); lanes.add(keyOf[id]); }); });
        segs.forEach(function(s) { box = [Math.min(box[0], s[0], s[2]), Math.min(box[1], s[1], s[3]), Math.max(box[2], s[0], s[2]), Math.max(box[3], s[1], s[3])]; });
        var sides = ks.map(function(k, i) { var s = segs[i]; return {v: ((s[0] + s[2]) * -uy + (s[1] + s[3]) * ux) / 2, k: keyOf[StopLines(k)[0]]}; }).sort(function(p, q) { return p.v - q.v; }), apart = Infinity; sides.forEach(function(s, i) { if (i && s.k !== sides[i - 1].k) apart = Math.min(apart, s.v - sides[i - 1].v); });
        var reach = {}, first = {}; sides.forEach(function(s) { if (first[s.k] === undefined) first[s.k] = s.v; reach[s.k] = s.v - first[s.k]; });
        out.push({base: b, solo: solo, apart: apart, reach: reach, segs: segs, ids: ids, lanes: lanes, sc: sc, ux: ux, uy: uy, gap: gaps[gaps.length >> 1], span: side[side.length - 1] - side[0], box: [box[0] - R, box[1] - R, box[2] + R, box[3] + R], keyOf: keyOf, runs: {}});
    });

    G.yardsAll = out; G.yards = out.filter(function(y) { return !y.solo; });
    return all ? out : G.yards;
}

// Zoomed out from there each line has one lane through the station: into the middle of the tracks it may use, lines using the same ones side by side in the trunk's order, rather than spread over a track or two each.
// How a station's lines run over its tracks, along its own axis (t along it, v across it): {runs: part -> [{from, to: its points, t0, t1}], units: lines drawn as one that use the same tracks, [{ids, lane, hall, at(t): the middle of its tracks}]}
var HALL_BARE_M = 60;          // a line's tracks this near some platform are at the station
var HALL_STEP_M = 10, HALL_FAR_M = 1000, HALL_WIDE_M = 180, HALL_EVEN_M = 60, HALL_MET_M = 14, HALL_EASE_PX = [70, 200], HALL_SAME_M = 6, HALL_GAP_M = [18, 60], HALL_GAP_PX = 14, HALL_TURN = 0.5, HALL_LEG_M = [90, 25, 40], HALL_JOIN_PX = 60, HALL_MIN_Z = 12, HALL_SHUT_PX = 45;          // looked at this far along and across; its middle evened over HALL_EVEN_M; the tracks have come together where they are within HALL_MET_M, and from there the lane eases back into the trunk over HALL_EASE_PX[0] on screen (no more than [1] metres); a line's tracks further apart than HALL_GAP_PX on screen (within HALL_GAP_M) are lanes of their own; followed until it has turned this far (a cosine) off the station's axis; one that turns off is looked at HALL_LEG_M[0] round the corner, if it goes [1] to the side there and ran straight [2] before it (a wide curve is followed as it is), and the others close up over HALL_JOIN_PX past it
function YardHalls(y, z) {
    var apart = Math.round(Math.max(HALL_GAP_M[0], Math.min(HALL_GAP_M[1], HALL_GAP_PX * 2 * Math.PI * 6378137 / (256 * Math.pow(2, z)) / y.sc))); if (y.halls && y.halls.get(apart)) return y.halls.get(apart);
    var ux = y.ux, uy = y.uy, sc = y.sc, ox = (y.segs[0][0] + y.segs[0][2]) / 2, oy = (y.segs[0][1] + y.segs[0][3]) / 2, T = function(x, y) { return ((x - ox) * ux + (y - oy) * uy) / sc; }, V = function(x, y) { return ((y - oy) * ux - (x - ox) * uy) / sc; };
    var plats = y.segs.map(function(s) { var a = T(s[0], s[1]), b = T(s[2], s[3]); return {a: Math.min(a, b), b: Math.max(a, b), v: (V(s[0], s[1]) + V(s[2], s[3])) / 2, s: s}; }), vs = plats.map(function(p) { return p.v; }), v0 = Math.min.apply(null, vs) - HALL_WIDE_M, v1 = Math.max.apply(null, vs) + HALL_WIDE_M;
    var halls = []; plats.slice().sort(function(a, b) { return a.a - b.a; }).forEach(function(p) { var h = halls[halls.length - 1]; if (h && p.a < h.b - 20) { h.b = Math.max(h.b, p.b); h.plats.push(p); } else halls.push({a: p.a, b: p.b, plats: [p]}); });          // platforms one after another along the tracks are halls of their own
    var runs = new Map(), lines = [];
    y.ids.forEach(function(id) {
        var parts = GlowLayout.lines.get(id) || GlowLayout.lines.get(+id) || [];
        halls.forEach(function(H) {
            var mine = [], bare = [], lo = H.a - HALL_FAR_M, hi = H.b + HALL_FAR_M;
            parts.forEach(function(p) {
                if (!p) return;
                var run = null, end = function() { if (run && run.to > run.from) { var by = H.plats.filter(function(q) { var m = (Math.max(q.a, run.t0) + Math.min(q.b, run.t1)) / 2; return Math.min(q.b, run.t1) - Math.max(q.a, run.t0) > (q.b - q.a) / 2 && Math.abs(RunAt(run, m) - q.v) < PLATFORM_TRACK_M; }); if (by.length) { run.by = by.map(function(q) { return H.plats.indexOf(q); }); mine.push(run); if (!runs.has(p)) runs.set(p, []); runs.get(p).push(run); } else if (run.t0 < H.a && run.t1 > H.b) bare.push([p, run]); } run = null; };
                for (var k = 0; k + 1 < p.n; k++) {
                    var t0 = T(p.x[k], p.y[k]), t1 = T(p.x[k + 1], p.y[k + 1]), a = V(p.x[k], p.y[k]), b = V(p.x[k + 1], p.y[k + 1]), way = Math.sign(t1 - t0), ok = Math.max(t0, t1) > lo && Math.min(t0, t1) < hi && Math.max(a, b) > v0 && Math.min(a, b) < v1 && Math.abs(t1 - t0) > HALL_TURN * Math.hypot(t1 - t0, b - a);
                    if (run && (!ok || way !== run.way || p.brk[k])) end();
                    if (!ok) continue;
                    if (!run) run = {from: k, to: k, way: way, pts: [[t0, a]], t0: Math.min(t0, t1), t1: Math.max(t0, t1)};
                    run.to = k + 1; run.pts.push([t1, b]); run.t0 = Math.min(run.t0, t1); run.t1 = Math.max(run.t1, t1);
                }
                end();
            });
            if (!mine.length) bare.forEach(function(e) {          // it stops here, but none of its platforms is traced beside its tracks: by its tracks themselves, so the lines that do have some are not laid over it
                var r = e[1], v = RunAt(r, (H.a + H.b) / 2), d = H.plats.map(function(q) { return Math.abs(q.v - v); }), n = d.indexOf(Math.min.apply(null, d)); if (d[n] > HALL_BARE_M) return;
                r.by = [n]; r.v = v; mine.push(r); if (!runs.has(e[0])) runs.set(e[0], []); runs.get(e[0]).push(r);
            });
            var v = function(r) { return r.v === undefined ? H.plats[r.by[0]].v : r.v; }, sets = []; mine.sort(function(a, b) { return v(a) - v(b); }).forEach(function(r) { var s = sets[sets.length - 1]; if (s && v(r) - v(s[s.length - 1]) < apart) s.push(r); else sets.push([r]); });
            sets.forEach(function(mine) { var on = new Set(); mine.forEach(function(r) { r.by.forEach(function(i) { on.add(i); }); }); if (mine[0].v !== undefined) { var at = mine.map(v), c = at.reduce(function(s, a) { return s + a; }, 0) / at.length; lines.push({id: id, lane: y.keyOf[id], hall: H, runs: mine, use: 'bare' + Math.round(c), v: c, lo: Math.min.apply(null, at), hi: Math.max.apply(null, at)}); return; } lines.push({id: id, lane: y.keyOf[id], hall: H, runs: mine, use: Array.from(on).sort().join(), v: Array.from(on).reduce(function(s, i) { return s + H.plats[i].v; }, 0) / on.size, lo: Math.min.apply(null, Array.from(on, function(i) { return H.plats[i].v; })), hi: Math.max.apply(null, Array.from(on, function(i) { return H.plats[i].v; }))}); });
        });
    });

    runs.forEach(function(rs, p) { rs.slice().forEach(function(r) {          // where it turns off the station's axis: the leg round the corner, and which side that lies on
        r.turn = [null, null];
        [[r.from, -1], [r.to, 1]].forEach(function(e) {
            var k = e[0], d = e[1], at = Math.abs(T(p.x[k], p.y[k]) - r.t0) < Math.abs(T(p.x[k], p.y[k]) - r.t1) ? 0 : 1, v = V(p.x[k], p.y[k]), j = k; if (k <= 0 || k >= p.n - 1 || p.brk[k]) return;
            while (j + d >= 0 && j + d < p.n && !p.brk[j] && Math.abs(p.s[j] - p.s[k]) < HALL_LEG_M[0] * sc) j += d;
            if (j === k) j += d; var u = j - d, over = Math.min(1, Math.max(0, HALL_LEG_M[0] * sc - Math.abs(p.s[u] - p.s[k])) / (Math.abs(p.s[j] - p.s[u]) || 1)), w = V(p.x[u] + (p.x[j] - p.x[u]) * over, p.y[u] + (p.y[j] - p.y[u]) * over) - v;          // (at that very distance, however far apart its points are) if (Math.abs(w) < HALL_LEG_M[1]) return;
            var i = k; while (i - d > r.from && i - d < r.to && Math.abs(p.s[i] - p.s[k]) < HALL_LEG_M[2] * sc) i -= d; if (i - d < 0 || i - d >= p.n || Math.abs(T(p.x[i], p.y[i]) - T(p.x[i - d], p.y[i - d])) < 0.94 * Math.hypot(p.x[i] - p.x[i - d], p.y[i] - p.y[i - d]) / sc) return;
            r.turn[at] = Math.sign(w); rs.push({leg: r, side: Math.sign(w), from: Math.min(k, j), to: Math.max(k, j)});
        });
    }); });
    lines.forEach(function(l) { l.off = [0, 1].map(function(i) { return l.runs.every(function(r) { return r.turn[i]; }); }); });
    lines.forEach(function(l) {          // its tracks' middle every few metres along, and how far apart they are there; past the end of a track that stops at its platforms, as if it went straight on
        var H = l.hall, a = Math.min.apply(null, l.runs.map(function(r) { return r.t0; })), b = Math.max.apply(null, l.runs.map(function(r) { return r.t1; })), n = Math.ceil((Math.max(b, H.b) - Math.min(a, H.a)) / HALL_STEP_M) + 1, mid = new Float64Array(n), wide = new Float64Array(n), here = new Int32Array(n);
        l.a = Math.min(a, H.a); l.b = Math.max(b, H.b); l.t0 = a; l.t1 = b;
        for (var i = 0; i < n; i++) { var t = l.a + i * HALL_STEP_M, lo = Infinity, hi = -Infinity, s = 0, c = 0; l.runs.forEach(function(r) { if ((t < r.t0 && r.t0 < H.a - 30) || (t > r.t1 && r.t1 > H.b + 30)) return; var v = RunAt(r, t); lo = Math.min(lo, v); hi = Math.max(hi, v); s += v; c++; }); mid[i] = c ? s / c : NaN; wide[i] = c ? hi - lo : 0; here[i] = l.runs.filter(function(r) { return t >= r.t0 && t <= r.t1; }).length; }
        for (var i = 1; i < n; i++) if (isNaN(mid[i])) mid[i] = mid[i - 1];
        for (var i = n - 2; i >= 0; i--) if (isNaN(mid[i])) mid[i] = mid[i + 1];
        var w = Math.round(HALL_EVEN_M / HALL_STEP_M / 2), sum = [0]; for (var i = 0; i < n; i++) sum.push(sum[i] + mid[i]);
        l.mid = mid.map(function(_, i) { var r = Math.min(w, i, n - 1 - i); return (sum[i + r + 1] - sum[i - r]) / (2 * r + 1); }); l.n = n;
        var met = function(d) { var i0 = Math.round(((d < 0 ? H.a : H.b) - l.a) / HALL_STEP_M), i = i0, least = Infinity, all = here[i0 - 3 * d] || 0; for (var j = i0; j >= 0 && j < n && here[j] >= all * 0.9; j += d) least = Math.min(least, wide[j]); while (i > 0 && i < n - 1 && wide[i] > Math.max(HALL_MET_M, least * 1.2)) i += d; return l.a + i * HALL_STEP_M; };          // (or as near as they get while they all go on: some never do)
        l.met = [met(-1), met(1)];
    });
    var units = []; lines.forEach(function(l) { var u = units.find(function(u) { return u.lane === l.lane && u.hall === l.hall && (u.use === l.use || Math.abs(u.v - l.v) < HALL_SAME_M); }); if (u) { u.lines.push(l); u.lo = Math.min(u.lo, l.lo); u.hi = Math.max(u.hi, l.hi); } else units.push({lane: l.lane, hall: l.hall, use: l.use, v: l.v, lo: l.lo, hi: l.hi, lines: [l]}); });
    halls.forEach(function(H) { var mine = lines.filter(function(l) { return l.hall === H; }); H.met = mine.length && [Math.min.apply(null, mine.map(function(l) { return l.met[0]; })), Math.max.apply(null, mine.map(function(l) { return l.met[1]; }))]; });
    var out = {ox: ox, oy: oy, T: T, V: V, halls: halls, runs: runs, lines: lines, units: units}; (y.halls = y.halls || new Map()).set(apart, out); return out;
}

function RunAt(r, t) {          // where a run is across the station's axis, so far along it
    var P = r.pts, w = r.way, n = P.length; if ((t - P[0][0]) * w <= 0) return P[0][1]; if ((t - P[n - 1][0]) * w >= 0) return P[n - 1][1];
    var a = 0, b = n - 1; while (b - a > 1) { var m = (a + b) >> 1; if ((P[m][0] - t) * w <= 0) a = m; else b = m; }
    return P[a][1] + (P[b][1] - P[a][1]) * (t - P[a][0]) / (P[b][0] - P[a][0] || 1);
}

function YardOpen(y, z) {          // its tracks stand well apart on screen, a gap between them as wide as a line: closer than that the lanes simply carry on through, so the station looks the same from one zoom to the next. With lines of one color only, already YARD_SOLO_PX apart
    if (YardThins(y, z)) return true;
    return y.gap * 256 * Math.pow(2, z) / (2 * Math.PI * 6378137) >= (y.solo && y.lanes.size < 2 ? YARD_SOLO_PX : YARD_OPEN_PX);
}
// Big stations whose tracks no two colors share: every track stays where it was traced, and only tracks too near each other on screen to be told apart are drawn as one, parting and joining as the real ones do; so zooming out, tracks merge one by one as they close up
var THIN_Z = 12, THIN_FULL_M = 900, THIN_EASE_M = 300, THIN_STEP_PX = 2, THIN_EASE_PX = 8, THIN_HIDE = 0.85, THIN_FILL_PX = 3, THIN_KEYS_PX = 6, THIN_REACH = 1.5, THIN_ISLE_PX = 30, THIN_KEEP = 0.35, THIN_ALONE = [0.7, 1], THIN_SHOW = [0.8, 0.5];          // THIN_REACH: some line's platforms reach over this many of its strokes, or there is nothing to tell apart. THIN_SHOW: tracks this far apart (times a stroke and its gap) are told apart; the second: where each has a white edge of its own; never with more than a pixel of a wide stroke left to see. From this zoom (to TRACK_TRACED_ZOOM); how far past the platforms, and back to the usual lanes over this much more; looked at this far apart; a track moves onto another over about this much; one drawn apart joins again this much (times the distance tracks show apart at) from the other; lines of two colors at least this far apart across the platforms
function YardThins(y, z) {
    if (!y.solo || z < THIN_Z || z >= TRACK_TRACED_ZOOM || !InterlineMode || LineDetail !== 'detailed') return false;
    var px = 256 * Math.pow(2, z) / (2 * Math.PI * 6378137); if (y.lanes.size > 1 && y.apart * px < THIN_KEYS_PX) return false;
    var wide = {}; GlowLayout.reg.forEach(function(e) { var k = y.keyOf[e.Id]; if (y.ids.has(String(e.Id))) wide[k] = Math.max(wide[k] || 0, LineWidthAt(e.Weight, z, e.Id)); });
    return Object.keys(wide).some(function(k) { return y.reach[k] * px >= THIN_REACH * wide[k]; });
}
function YardTracks(y, z) {          // -> part -> [{S: how far along it, X, Y: where it is drawn there}]
    var all = y.thin || (y.thin = new Map()), got = all.get(z); if (got) return got; if (all.size > 6) all.clear();
    var px = 256 * Math.pow(2, z) / (2 * Math.PI * 6378137), step = THIN_STEP_PX / px, R = (THIN_FULL_M + THIN_EASE_M - YARD_FULL_M - YARD_EASE_M[1]) * y.sc, box = [y.box[0] - R, y.box[1] - R, y.box[2] + R, y.box[3] + R], out = new Map(), by = new Map(), wide = new Map(); all.set(z, out);
    y.ids.forEach(function(id) {
        var key = y.keyOf[id], e = GlowLayout.reg.find(function(e) { return String(e.Id) === id; }); wide.set(key, Math.max(wide.get(key) || 0, LineWidthAt(e ? e.Weight : 3, z, e ? e.Id : id)));
        (GlowLayout.lines.get(id) || GlowLayout.lines.get(+id) || []).forEach(function(p) {
            if (!p) return;
            var T = LineWidthAt(e ? e.Weight : 3, z, e ? e.Id : id) + TRACK_GAP_PX, two = GlowUsual(p) * px >= TRACK_TWO * T, run = null, end = function() { if (run && run.S.length > 1) { (by.get(key) || by.set(key, []).get(key)).push(run); (out.get(p) || out.set(p, []).get(p)).push(run); } run = null; };
            for (var k = 0; k + 1 < p.n; k++) {
                var x0 = p.x[k], y0 = p.y[k], x1 = p.x[k + 1], y1 = p.y[k + 1];
                if (Math.max(x0, x1) < box[0] || Math.min(x0, x1) > box[2] || Math.max(y0, y1) < box[1] || Math.min(y0, y1) > box[3]) { end(); continue; }
                if (p.brk[k]) end();
                if (!run) run = {S: [p.s[k]], X: [x0], Y: [y0]};
                var l = p.s[k + 1] - p.s[k], n = Math.max(1, Math.ceil(l / step)); if (p.s[k + 1] - run.S[run.S.length - 1] < step / 2 && k + 2 < p.n && !p.brk[k + 1]) continue;
                for (var i = 1; i <= n; i++) {
                    var t = i / n, sx = p.sx[k] + (p.sx[k + 1] - p.sx[k]) * t, sy = p.sy[k] + (p.sy[k + 1] - p.sy[k]) * t, u = two && p.twp[k] >= 0 && p.all[p.twp[k]].id === p.id && p.twp[k] === p.twp[k + 1] ? Math.hypot(sx, sy) : 0, g = u > GLOW_OWN_M ? TracksOut(u * px, T) : 0; if (g > 0) g = 0;          // a double track drawn as two all along the line: as far apart here too
                    run.S.push(p.s[k] + l * t); run.X.push(x0 + (x1 - x0) * t + sx * g); run.Y.push(y0 + (y1 - y0) * t + sy * g);
                }
            }
            end();
        });
    });
    by.forEach(function(runs, key) {
        var show = Math.max(THIN_SHOW[z >= OWN_CASING_Z ? 1 : 0] * (wide.get(key) + TRACK_GAP_PX), wide.get(key) - 1) / px, C = show + 2 * step, grid = new Map(), ids = 0, cell = function(x, y) { return Math.floor(x / C) * 4194304 + Math.floor(y / C); };
        runs.sort(function(a, b) { return b.S[b.S.length - 1] - b.S[0] - a.S[a.S.length - 1] + a.S[0]; });          // the longest first: the through tracks stay, and the others part from them
        var done = new Map(); runs.forEach(function(r) {
            var n = r.S.length, U = [], V = [], near = [], i, j, h = n >> 1, same = [n, r.X[0], r.Y[0], r.X[h], r.Y[h], r.X[n - 1], r.Y[n - 1]].map(Math.round).join(), twin = done.get(same); if (twin) { r.X = twin.X; r.Y = twin.Y; return; } done.set(same, r);          // the very track of another of its lines: drawn where that one is
            for (i = 0; i < n; i++) { var a = Math.max(0, i - 2), b = Math.min(n - 1, i + 2), dx = r.X[b] - r.X[a], dy = r.Y[b] - r.Y[a], l = Math.hypot(dx, dy) || 1; U.push(dx / l); V.push(dy / l); }
            for (i = 0; i < n; i++) {          // the tracks drawn already beside it, and the nearest spot on each
                var x = r.X[i], Y = r.Y[i], on = new Map(), cx = Math.floor(x / C), cy = Math.floor(Y / C);
                for (var gx = -1; gx <= 1; gx++) for (var gy = -1; gy <= 1; gy++) (grid.get((cx + gx) * 4194304 + cy + gy) || []).forEach(function(q) {
                    if (Math.abs(q.u * U[i] + q.v * V[i]) < 0.85) return; var t = (x - q.x) * q.u + (Y - q.y) * q.v; if (Math.abs(t) > 1.2 * step) return;
                    var fx = q.x + q.u * t - x, fy = q.y + q.v * t - Y, d = Math.hypot(fx, fy), w = on.get(q.id); if (d < show && (!w || d < w.d)) on.set(q.id, {d: d, x: fx, y: fy, id: q.id});
                });
                near.push(on);
            }
            var best = near.map(function(on) { var m = null; on.forEach(function(c) { if (!m || c.d < m.d) m = c; }); return m; }), free = best.map(function(c) { return !c || c.d > show * THIN_HIDE; });
            for (i = 0; i < n; i = j) { for (j = i; j < n && free[j]; j++); if (j === i) { j++; continue; } if (!best.slice(i, j).some(function(c) { return !c; })) for (var k = i; k < j; k++) free[k] = false; }          // never far enough off to show as a track of its own
            var D = [[], []], last = -1;
            var over = new Uint8Array(n); for (i = 0; i < n; i = j) { for (j = i; j < n && free[j] === free[i]; j++); if (free[i] && i && j < n && (r.S[j] - r.S[i]) * px < THIN_ISLE_PX) over.fill(1, i, j); }          // only crossing from one track to the next: on its way between the two, and no track others could be drawn onto
            for (i = 0; i < n; i++) { var c = free[i] ? null : near[i].get(last), b = best[i]; if (!free[i] && (!c || c.d > b.d + show * THIN_KEEP)) c = b; if (!over[i]) last = c ? c.id : -1; D[0].push(c ? c.x : 0); D[1].push(c ? c.y : 0); }
            for (i = 0; i < n; i = j) { for (j = i; j < n && over[j] === over[i]; j++); if (over[i]) for (var k = i; k < j; k++) { var t = (r.S[k] - r.S[i - 1]) / (r.S[j] - r.S[i - 1] || 1); D.forEach(function(o) { o[k] = o[i - 1] + (o[j] - o[i - 1]) * t; }); } }
            D = D.map(function(o) { var fw = o.slice(), bw = o.slice(), tau = THIN_EASE_PX / px; for (var i = 1; i < n; i++) fw[i] += (fw[i - 1] - o[i]) * Math.exp(-(r.S[i] - r.S[i - 1]) / tau); for (i = n - 2; i >= 0; i--) bw[i] += (bw[i + 1] - o[i]) * Math.exp(-(r.S[i + 1] - r.S[i]) / tau); return fw.map(function(v, i) { return (v + bw[i]) / 2; }); });
            for (i = 0; i < n; i++) { r.X[i] += D[0][i]; r.Y[i] += D[1][i]; if (free[i] && !over[i]) { if (!i || !free[i - 1]) ids++; var g = cell(r.X[i], r.Y[i]); (grid.get(g) || grid.set(g, []).get(g)).push({x: r.X[i], y: r.Y[i], u: U[i], v: V[i], id: ids}); } }
        });
    });
    var apart = new Map(); by.forEach(function(runs, key) {          // how far each track is from those of the other colors, on screen and in widths of a line with its gap: 1 and more, it stands on its own
        by.forEach(function(others, k2) {
            if (k2 === key) return; var T = ((wide.get(key) + wide.get(k2)) / 2 + TRACK_GAP_PX) / px, grid = new Map(), cell = function(x, y) { return Math.floor(x / T) * 4194304 + Math.floor(y / T); };
            others.forEach(function(r) { for (var i = 0; i < r.S.length; i++) { var g = cell(r.X[i], r.Y[i]); (grid.get(g) || grid.set(g, []).get(g)).push(r.X[i], r.Y[i]); } });
            runs.forEach(function(r) { var A = r.own || (r.own = new Float64Array(r.S.length).fill(1)); for (var i = 0; i < A.length; i++) { var m = A[i] * T, cx = Math.floor(r.X[i] / T), cy = Math.floor(r.Y[i] / T); for (var gx = -1; gx <= 1; gx++) for (var gy = -1; gy <= 1; gy++) { var l = grid.get((cx + gx) * 4194304 + cy + gy); if (l) for (var q = 0; q < l.length; q += 2) m = Math.min(m, Math.hypot(l[q] - r.X[i], l[q + 1] - r.Y[i])); } A[i] = m / T; } });
        });
    });
    return out;
}
function YardThinAt(y, z, p, s, px, py) {          // -> [how surely, x, y] so far along a part, near the spot px, py; or null
    var rs = YardTracks(y, z).get(p), r = rs && rs.find(function(r) { return s >= r.S[0] - 1e-6 && s <= r.S[r.S.length - 1] + 1e-6; }); if (!r) return null;
    var d2 = Infinity; y.segs.forEach(function(g) { var vx = g[2] - g[0], vy = g[3] - g[1], l2 = vx * vx + vy * vy || 1, t = Math.max(0, Math.min(1, ((px - g[0]) * vx + (py - g[1]) * vy) / l2)), ex = g[0] + vx * t - px, ey = g[1] + vy * t - py; d2 = Math.min(d2, ex * ex + ey * ey); });
    var f = 1 - Math.max(0, Math.min(1, (Math.sqrt(d2) / y.sc - THIN_FULL_M) / THIN_EASE_M)); if (!f) return null;
    var a = 0, b = r.S.length - 1; while (b - a > 1) { var m = (a + b) >> 1; if (r.S[m] <= s) a = m; else b = m; }
    var t = Math.max(0, Math.min(1, (s - r.S[a]) / (r.S[b] - r.S[a] || 1))); return [f * f * (3 - 2 * f), r.X[a] + (r.X[b] - r.X[a]) * t, r.Y[a] + (r.Y[b] - r.Y[a]) * t, r.own ? r.own[a] + (r.own[b] - r.own[a]) * t : 0];          // (and how far from the other colors' tracks)
}
function YardEase(y, z) { var m = 2 * Math.PI * 6378137 / (256 * Math.pow(2, z)) / y.sc; return Math.max(YARD_EASE_M[0], Math.min(YARD_EASE_M[1], m * Math.max(YARD_EASE_PX[1], Math.min(YARD_EASE_PX[2], YARD_EASE_PX[0] * y.lanes.size)))); }          // metres
function YardAt(y, px, py, ease) {          // how far a spot is within a station's platforms: 1 along them and a little past, down to 0 where the lanes are back
    if (px < y.box[0] || py < y.box[1] || px > y.box[2] || py > y.box[3]) return 0;
    var d2 = Infinity;
    for (var i = 0; i < y.segs.length; i++) { var s = y.segs[i], vx = s[2] - s[0], vy = s[3] - s[1], l2 = vx * vx + vy * vy || 1, t = Math.max(0, Math.min(1, ((px - s[0]) * vx + (py - s[1]) * vy) / l2)), ex = s[0] + vx * t - px, ey = s[1] + vy * t - py; d2 = Math.min(d2, ex * ex + ey * ey); }
    var d = Math.sqrt(d2) / y.sc, f = d <= YARD_FULL_M ? 1 : d >= YARD_FULL_M + ease ? 0 : 1 - (d - YARD_FULL_M) / ease;
    return f * f * (3 - 2 * f);
}

// Tracks run on by several ways, each once: stretches with the lines on them, in the order given. ways: [{id, pts: [[x, y, the way it runs (x, y), how far along]]}], points no further apart than step; same: tracks this near are one
// join (metres on the flat map): a track meeting one already taken eases into it over this far (its own stretch, marked tail, to be drawn under the others), and one crossing it at a slant carries on over it
var RUN_CROSS = 5, RUN_ISLAND = [1, 1.3];          // a crossing is told by coming out on the other side within so many joins; a stretch leaving a track by no more than [1] times as far as counts as on it, and back within [0] joins, never left
function SharedRuns(ways, order, same, step, join) {
    var cell = 2 * same, grid = new Map(), done = new Map(), out = [], reach = Math.hypot(same, step / 2), wide = join ? reach * RUN_ISLAND[1] : reach, span = Math.ceil(wide / cell), rank = new Map(order.map(function(id, i) { return [id, i]; }));
    var key = function(cx, cy) { return cx * 33554432 + cy; }, put = function(g, q, id) { var k = key(Math.floor(q[0] / cell), Math.floor(q[1] / cell)), l = g.get(k); if (!l) g.set(k, l = []); l.push(q, id); };
    var near = function(g, q, r, f) { var cx = Math.floor(q[0] / cell), cy = Math.floor(q[1] / cell), n = r > cell ? span : 1; for (var i = -n; i <= n; i++) for (var j = -n; j <= n; j++) { var l = g.get(key(cx + i, cy + j)); if (l) for (var m = 0; m < l.length; m += 2) { var o = l[m], dx = o[0] - q[0], dy = o[1] - q[1], d = dx * dx + dy * dy; if (d < r * r && Math.abs(o[2] * q[2] + o[3] * q[3]) > 0.9) f(l[m + 1], o, d); } } };          // a line only crossing here is not on this track
    ways.forEach(function(w) { w.pts.forEach(function(q) { put(grid, q, w.id); }); });
    ways.forEach(function(w) {
        var P = w.pts, N = P.length, by = P.map(function(q) { var best = null, bd = Infinity; near(done, q, wide, function(_, o, d) { if (d < bd) { bd = d; best = o; } }); return best && {o: best, d: Math.sqrt(bd)}; }), taken = by.map(function(b) { return !!b && b.d < reach; }), over = [], mine = [], run = null, i, j;
        var foot = function(i) { var o = by[i].o, t = (P[i][0] - o[0]) * o[2] + (P[i][1] - o[1]) * o[3]; return [o[0] + o[2] * t, o[1] + o[3] * t]; }, side = function(i) { var f = foot(i); return Math.sign(P[i][2] * (f[1] - P[i][1]) - P[i][3] * (f[0] - P[i][0])); }, len = function(a, b) { return Math.abs(P[b][4] - P[a][4]); };
        if (join) {
            for (i = 0; i < N; i = j) {          // off it and straight back, hardly apart: on it all along
                for (j = i; j < N && taken[j] === taken[i]; j++);
                if (!taken[i] && i && j < N && len(i, j - 1) < RUN_ISLAND[0] * join && by.slice(i, j).every(Boolean)) for (var k = i; k < j; k++) taken[k] = true;
            }
            for (i = 0; i < N; i = j) {          // in on one side and out on the other: across it
                for (j = i; j < N && taken[j] === taken[i]; j++);
                if (taken[i] && i && j < N && len(i, j - 1) < RUN_CROSS * join && side(i) * side(j - 1) < 0) for (k = i; k < j; k++) over[k] = true;
            }
        }

        P.forEach(function(q, n) {
            if (taken[n] && !over[n]) { if (run) { run.pts.push(q); run = null; } return; }          // a track already taken: up to it, so no gap is left
            mine.push(q); if (over[n] && run) { run.pts.push(q); return; }
            var ids = []; near(grid, q, reach, function(id) { if (ids.indexOf(id) === -1) ids.push(id); });
            if (ids.length > 1) ids.sort(function(a, b) { return rank.get(a) - rank.get(b); });
            var k = ids.join('|'), fresh = n && (taken[n - 1] && !over[n - 1]);
            if (run && run.key !== k) { run.pts.push(q); run = null; }
            if (!run) out.push(run = {key: k, ids: ids, pts: fresh || (n && mine.length === 1) ? [P[n - 1]] : []});
            run.pts.push(q);
        });
        if (join) for (i = 1; i < N; i++) {          // where it meets a track taken, on into it
            var on = taken[i] && !over[i], was = taken[i - 1] && !over[i - 1]; if (on === was) continue;
            var d = on ? 1 : -1, at = on ? i : i - 1, ids = []; near(grid, P[at - d], reach, function(id) { if (ids.indexOf(id) === -1) ids.push(id); }); ids.sort(function(a, b) { return rank.get(a) - rank.get(b); });
            var pts = [P[at - d]], f = 0;
            for (j = at; j >= 0 && j < N && taken[j] && !over[j] && f < 1; j += d) { f = Math.min(1, len(at, j) / join); var e = f * f * (3 - 2 * f), g = foot(j); pts.push([P[j][0] + (g[0] - P[j][0]) * e, P[j][1] + (g[1] - P[j][1]) * e, P[j][2], P[j][3], P[j][4]]); }
            out.push({key: ids.join('|'), ids: ids, pts: pts, tail: true});
        }
        mine.forEach(function(q) { put(done, q, 1); });
    });
    return out.filter(function(r) { return r.pts.length > 1; });
}

// A station's tracks, each once: stretches of points with the lines running on them, in the order they are listed; worked out the first time the station is seen at a zoom
function YardRuns(y, z) {
    var ease = YardEase(y, z), kept = Math.round(ease); if (y.runs[kept]) return y.runs[kept];
    var step = YARD_STEP_M * y.sc, same = YARD_SAME_M * y.sc, ways = [];
    y.ids.forEach(function(id) {
        (GlowLayout.lines.get(id) || GlowLayout.lines.get(+id) || []).forEach(function(p) {
            if (!p) return;
            var way = null;
            for (var k = 0; k + 1 < p.n; k++) {
                if (p.brk[k] && way) way = null;
                var ax = p.x[k], ay = p.y[k], bx = p.x[k + 1], by = p.y[k + 1]; if (Math.max(ax, bx) < y.box[0] || Math.min(ax, bx) > y.box[2] || Math.max(ay, by) < y.box[1] || Math.min(ay, by) > y.box[3]) { way = null; continue; }
                for (var n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / step)), i = way ? 1 : 0; i <= n; i++) {
                    var qx = ax + (bx - ax) * i / n, qy = ay + (by - ay) * i / n;
                    if (YardAt(y, qx, qy, ease) < YARD_MEET) { way = null; continue; }
                    if (!way) ways.push(way = {id: id, pts: []});
                    var dl = Math.hypot(bx - ax, by - ay) || 1; way.pts.push([qx, qy, (bx - ax) / dl, (by - ay) / dl]);
                }
            }
        });
    });

    return (y.runs[kept] = SharedRuns(ways, GlowLayout.reg.map(function(e) { return String(e.Id); }), same, step));
}

// The dashes of a station's shared tracks, over its lines as drawn; the turns go by how far along the station a spot is, so they line up from track to track
function PaintYard(ctx, y, map) {
    var z = map.getZoom(), scale = 256 * Math.pow(2, z), k1 = 0.5 / (Math.PI * 6378137), o = map.getPixelOrigin(), D = YARD_DASH_PX / (scale * k1), b = map.getPixelBounds();
    var X = function(q) { return scale * (k1 * q[0] + 0.5) - o.x; }, Y = function(q) { return scale * (-k1 * q[1] + 0.5) - o.y; };
    var room = y.gap * scale * k1 - 1.2, over = [];          // the space each track has on screen: drawn as wide as its line, or slimmer where that would fill it (YARD_SLIM of it at most), so the tracks stay apart
    var bright = new Set(), dim = false, solo; y.ids.forEach(function(id) { var l = LineLayers[id]; if (l && map.hasLayer(l)) { if (l.options.opacity < 1) dim = true; else bright.add(l.options.color); } });
    solo = dim && bright.size < 2;          // one line picked out: drawn whole over the faded ones, with nothing to take turns with
    ctx.save(); ctx.lineCap = solo ? 'round' : 'butt'; ctx.lineJoin = 'round'; ctx.shadowBlur = 0; ctx.globalAlpha = 1;
    y.ids.forEach(function(id) {          // each lane of the trunk as thin as it is there, over the full strokes (a line picked out whole, over the faded ones)
        var l = LineLayers[id]; if (!l || !l._thin || !map.hasLayer(l) || l.options.opacity < 1) return;
        var lw = LineWidthAt(l.options.weight, z, l._glowId), edge = GLOW_GAP_PX[GlowMode ? 0 : 1]; ctx.strokeStyle = GlowMode ? GlowColor(l.options.color) : l.options.color;
        l._thin.forEach(function(t) { if (t.pts.length < 2) return; ctx.lineWidth = solo ? lw : (lw + edge * (1 - t.f)) * t.f; ctx.globalAlpha = solo ? 1 : Math.min(1, (1 - t.f) * 2.5); ctx.beginPath(); t.pts.forEach(function(q, i) { ctx[i ? 'lineTo' : 'moveTo'](q.x, q.y); }); ctx.stroke(); });
    });

    ctx.globalAlpha = 1;
    YardRuns(y, z).forEach(function(r) {
        var shown = [], seen = new Set(); r.ids.forEach(function(id) { var l = LineLayers[id]; if (!l || !map.hasLayer(l) || l.options.opacity < 1 || seen.has(l.options.color)) return; seen.add(l.options.color); shown.push(l); });          // lines of one colour take one turn
        var n = shown.length; if (!n) return;
        var p0 = r.pts[0], p1 = r.pts[r.pts.length - 1], x0 = X(p0) + o.x, y0 = Y(p0) + o.y, x1 = X(p1) + o.x, y1 = Y(p1) + o.y; if (Math.max(x0, x1) < b.min.x - 200 || Math.min(x0, x1) > b.max.x + 200 || Math.max(y0, y1) < b.min.y - 200 || Math.min(y0, y1) > b.max.y + 200) return;
        var full = Math.max.apply(null, shown.map(function(l) { return LineWidthAt(l.options.weight, z, l._glowId); })), w = solo ? full : Math.min(full, Math.max(2, room * YARD_SLIM)); if (n < 2 && w >= full && !solo) return;
        if (!solo) { ctx.beginPath(); r.pts.forEach(function(q, i) { ctx[i ? 'lineTo' : 'moveTo'](X(q), Y(q)); }); ctx.lineWidth = full + 2; ctx.strokeStyle = GlowMode ? GLOW_BG : '#fff'; ctx.stroke(); }
        var paths = shown.map(function() { return new Path2D(); }), T = function(q) { return (q[0] * y.ux + q[1] * y.uy) / D; };
        for (var i = 0; i + 1 < r.pts.length; i++) {
            var a = r.pts[i], c = r.pts[i + 1], ta = T(a), tc = T(c), at = [0, 1];
            for (var m = Math.floor(Math.min(ta, tc)) + 1; m < Math.max(ta, tc); m++) at.push((m - ta) / (tc - ta));
            at.sort(function(p, q) { return p - q; });
            for (var j = 0; j + 1 < at.length; j++) {
                var mid = (at[j] + at[j + 1]) / 2, turn = Math.floor(ta + (tc - ta) * mid) % n, P = paths[(turn + n) % n], u = function(f) { return [a[0] + (c[0] - a[0]) * f, a[1] + (c[1] - a[1]) * f]; }, s = u(at[j]), e = u(at[j + 1]);
                P.moveTo(X(s), Y(s)); P.lineTo(X(e), Y(e));
            }
        }
        over.push(function() { shown.forEach(function(l, i) {
            var edge = !GlowMode && LineEdgeColor(l.options.color); if (edge) { ctx.lineWidth = w; ctx.strokeStyle = edge; ctx.stroke(paths[i]); }
            ctx.lineWidth = edge ? w - 2 * Math.max(0.6, Math.min(1, w * 0.18)) : w; ctx.strokeStyle = GlowMode ? GlowColor(l.options.color) : l.options.color; ctx.stroke(paths[i]);
        }); });
    });
    over.forEach(function(f) { f(); });          // over the edges of every track
    ctx.restore();
}

// Lanes closed up to fit: each line's own stripe, over the strokes that overlap there
function PaintStripes(ctx, layers, z, over) {          // over: only the stripes, on top of what is there
    var gap = GLOW_GAP_PX[GlowMode ? 0 : 1], runs = [], covers = [];
    layers.forEach(function(l) {
        var lane = LineWidthAt(l.options.weight, z, l._glowId) + gap, c = GlowMode ? GlowColor(l.options.color) : l.options.color;
        var under = new Path2D(), end = null, edge = !GlowMode && LineEdgeColor(l.options.color); covers.push([under, lane + 0.5]);
        l._stripes.forEach(function(t) {
            if (t.pts.length < 2) return;
            var P = new Path2D(); t.pts.forEach(function(q, i) { P[i ? 'lineTo' : 'moveTo'](q.x, q.y); if (i || q !== end) under[i ? 'lineTo' : 'moveTo'](q.x, q.y); }); end = t.pts[t.pts.length - 1];          // the pieces of one stretch covered in one go
            var w = lane * t.f; w = w > 2 ? w - Math.min(gap, (w - 2) * 0.4) : w + 0.2; runs.push([P, w, c, w > 2.4 && edge]);          // the white line between two lanes fades out as they get thin
        });
    });
    ctx.save(); ctx.lineCap = 'butt'; ctx.lineJoin = 'round'; ctx.shadowBlur = 0; ctx.globalAlpha = 1;
    ctx.strokeStyle = GlowMode ? GLOW_BG : '#fff'; if (!over) covers.forEach(function(r) { ctx.lineWidth = r[1]; ctx.stroke(r[0]); });          // the full strokes covered first, so the outer lines are no wider than the rest
    ctx.lineCap = 'round';          // each piece runs a little into the next, so no seam shows across the lane where its width changes
    runs.forEach(function(r) { if (r[3]) { ctx.lineWidth = r[1]; ctx.strokeStyle = r[3]; ctx.stroke(r[0]); } });          // a pale line keeps its darker edge
    runs.forEach(function(r) { ctx.lineWidth = r[3] ? r[1] - 2 * Math.max(0.6, Math.min(1, r[1] * 0.18)) : r[1]; ctx.strokeStyle = r[2]; ctx.stroke(r[0]); });
    ctx.restore();
}

var _drawLines = function() {          // as Leaflet's own, with each open station's dashes drawn as soon as the last of its lines is, so whatever crosses above it still does
    var b = this._redrawBounds, ctx = this._ctx, map = this._map, last = new Map();
    ctx.save();
    if (b) { var s = b.getSize(); ctx.beginPath(); ctx.rect(b.min.x, b.min.y, s.x, s.y); ctx.clip(); }
    this._drawing = true;
    var order = [], faded = function(l) { return l._glowId !== undefined && l === LineLayers[l._glowId] && l.options.opacity < 1; }; for (var o = this._drawFirst; o; o = o.next) order.push(o.layer);
    var between = null;
    if (map && InterlineMode && map.getZoom() < LOCAL_FAR[0]) {          // zoomed out: a city's own lines over the intercity ones they share track with
        between = function(l) { return l._glowId !== undefined && !IsLocalRail(l._glowId) && !IsFastRail(l._glowId); };
        var rank = function(l) { return l._glowId === undefined ? 3 : between(l) ? 0 : IsFastRail(l._glowId) ? 1 : 2; };
        order = order.map(function(l) { return [rank(l), l]; }).sort(function(p, q) { return p[0] - q[0]; }).map(function(p) { return p[1]; });
    }
    if (order.some(faded)) order = order.filter(faded).concat(order.filter(function(l) { return !faded(l); }));          // a line picked out goes over the faded ones
    if (map && InterlineMode && GlowLayoutFits()) {
        var z = map.getZoom(), v = map.getPixelBounds(), k = 256 * Math.pow(2, z), k1 = 0.5 / (Math.PI * 6378137);
        PlatformYards().forEach(function(y) {
            if (!YardOpen(y, z) || k * (k1 * y.box[2] + 0.5) < v.min.x || k * (k1 * y.box[0] + 0.5) > v.max.x || k * (0.5 - k1 * y.box[1]) < v.min.y || k * (0.5 - k1 * y.box[3]) > v.max.y) return;
            for (var i = order.length - 1; i >= 0; i--) { var l = order[i]; if (l._glowId !== undefined && y.ids.has(String(l._glowId))) { (last.get(l) || last.set(l, []).get(l)).push(y); break; } }
        }, this);
    }
    var striped = order.filter(function(l) { return l._stripes && l._stripes.length && l._glowId !== undefined && !(between && between(l)) && l === LineLayers[l._glowId] && !faded(l) && (!b || (l._pxBounds && l._pxBounds.intersects(b))); }), top = striped[striped.length - 1];
    var shows = function(l) { return !b || (l._pxBounds && l._pxBounds.intersects(b)); }, own = between && !order.some(faded) ? order.filter(function(l) { return rank(l) === 2 && shows(l); }) : [];          // zoomed out: a city's lines lie over one another near its hub, so their edges go under all of them, or each would cut into the next
    for (var i = 0; i < order.length; i++) {
        var l = order[i];
        if (l === own[0] && !GlowWheel.on) { EdgePass = 'edges'; try { own.forEach(function(o) { o._updatePath(); }); } finally { EdgePass = 'done'; } }
        if (shows(l)) try { l._updatePath(); } finally { if (l === own[own.length - 1]) EdgePass = null; }
        if (l === top && map && InterlineMode) PaintStripes(ctx, striped, map.getZoom());
        if (last.has(l)) last.get(l).forEach(function(y) { PaintYard(ctx, y, map); });
    }
    EdgePass = PassRun = null;
    if (between && striped.length) PaintStripes(ctx, striped, map.getZoom(), true);          // high-speed rail sharing a city's trunk shows in its own lane of it
    this._drawing = false;
    ctx.restore();
};
L.Canvas.include({_draw: function() { var was = GlowStretch; PassRun = null; GlowStretch = this._late || was; try { _drawLines.call(this); } finally { GlowStretch = was; } }});

// Where a line ends (or turns round) at a station it is drawn as far as the station's dot, in the middle of the platforms; once its platforms can be told apart on screen, to their far end as traced
var END_MORE_M = 250, HALLS_M = 40;          // tracks at one terminal end no further apart along the line than the first; platforms further apart across than the second are separate halls, not neighbors
var END_STOP_M = 500, END_SAME_M = 30, END_PAST_PX = 0.75;          // the furthest from the end of the track its last stop can be; another way of the same line this near goes on past it, so it is no end
function TrackEnds(id, z) {          // -> part -> [[from, to] along it in metres, not drawn at this zoom], or null
    var G = GlowLayout, kept = G.trackEnds || (G.trackEnds = new Map()), all = kept.get(id); if (!all) kept.set(id, all = FindTrackEnds(id));
    var px = 256 * Math.pow(2, z) / (2 * Math.PI * 6378137), zoomed = z >= STATION_PARTS_ZOOM ? 1 : 0, out = null;
    var line = G.reg.find(function(e) { return e.Id === id; }), open = LINK_OPEN[0] * LineWidthAt(line ? line.Weight : 3, z, id) + LINK_OPEN[1];
    all.links.forEach(function(e) { if (e.gap * px < open) { out = out || new Map(); (out.get(e.p) || out.set(e.p, []).get(e.p)).push([e.from, e.to]); } });
    if (z >= PLATS_ZOOM[1]) return out;          // its platforms are drawn: it runs along them
    all.forEach(function(e) {
        if (e.gap * px >= YARD_OPEN_PX || e.cut[zoomed] === null) return;
        var c = e.cut[zoomed] + e.way * END_PAST_PX / px; if ((e.at - c) * e.way <= 0) return;
        out = out || new Map(); var v = out.get(e.p) || out.set(e.p, []).get(e.p), was = e.way < 0 && v.find(function(u) { return u[1] === e.at; });
        if (was) was[1] = c; else v.push(e.way > 0 ? [c, e.at] : [e.at, c]);          // in to a turn-round and out again: one stretch
    });
    return out;
}

// A crossover between two tracks of a line is drawn only where they are this many strokes and pixels apart: any closer it just fills the gap between them
var LINK_OPEN = [2, 1];
function FindLinks(id, parts) {          // -> [{p, from, to: how far along its part, gap: between the two tracks, in projected metres}]
    var line = Registry.find(function(e) { return e.Id === id; }), out = [];
    ((line && line.Geometry && line.Geometry.Links) || []).forEach(function(k) {
        var a = L.CRS.EPSG3857.project(L.latLng(k[0])), b = L.CRS.EPSG3857.project(L.latLng(k[1])), sc = 1 / Math.cos(k[0][0] * Math.PI / 180), R = Math.min(3, k[2] * 0.45) * sc, long = a.distanceTo(b);
        var passes = function(p, c) {          // each time the part goes by the spot c: how far along it is there
            var ch = GlowChunks(p), C = GLOW_CHUNK, hits = [];
            for (var h = 0; h * C < p.n; h++) {
                var o = h * 5; if (c.x < ch[o] - long || c.x > ch[o + 1] + long || c.y < ch[o + 2] - long || c.y > ch[o + 3] + long) continue;
                for (var i = Math.max(1, h * C), to = Math.min(p.n, h * C + C); i < to; i++) {
                    if (p.brk[i]) continue;
                    var vx = p.x[i] - p.x[i - 1], vy = p.y[i] - p.y[i - 1], t = Math.max(0, Math.min(1, ((c.x - p.x[i - 1]) * vx + (c.y - p.y[i - 1]) * vy) / (vx * vx + vy * vy || 1))), d = Math.hypot(p.x[i - 1] + vx * t - c.x, p.y[i - 1] + vy * t - c.y), s = p.s[i - 1] + (p.s[i] - p.s[i - 1]) * t, was = hits[hits.length - 1];
                    if (d > R) continue;
                    if (was && s - was.s < long / 2) { if (d < was.d) hits[hits.length - 1] = {s: s, d: d}; } else hits.push({s: s, d: d});
                }
            }
            return hits;
        };
        parts.forEach(function(p) {
            var A = passes(p, a); if (!A.length) return;
            var B = passes(p, b);
            A.forEach(function(u) { B.forEach(function(v) { var d = Math.abs(u.s - v.s); if (d > long * 0.9 && d < long * 1.25) out.push({p: p, from: Math.min(u.s, v.s), to: Math.max(u.s, v.s), gap: k[2] * sc}); }); });
        });
    });
    return out;
}

function FindTrackEnds(id) {          // each end of a line: {p, at: how far along its part, way: 1 or -1 towards it, cut: how far along the dot is, [stations whole, halls apart], gap: between the station's platforms}
    var parts = (GlowLayout.lines.get(id) || []).filter(Boolean), line = Registry.find(function(e) { return e.Id === id; }), stops = new Map(), out = [];
    out.links = FindLinks(id, parts);
    if (!line) return out;
    (line.AllLineStations || []).forEach(function(k) { var s = Stations[k]; if (s && s.Location) { var b = StationGroupBase(k), e = L.CRS.EPSG3857.project(L.latLng(s.Location)); (stops.get(b) || stops.set(b, []).get(b)).push({k: k, x: e.x, y: e.y, sc: 1 / Math.cos(s.Location[0] * Math.PI / 180)}); } });
    var isEnd = function(p, k) { return k === 0 || k === p.n - 1 || p.brk[k]; };
    parts.forEach(function(p) {
        for (var k = 0; k < p.n; k++) if (isEnd(p, k)) [1, -1].forEach(function(way) {          // way: towards the end along the part
            if (k - way < 0 || k - way >= p.n) return;
            var best = null;
            stops.forEach(function(ks, b) {
                if (!ks.some(function(s) { return Math.hypot(s.x - p.x[k], s.y - p.y[k]) < END_STOP_M * s.sc; })) return;
                var cut = StationMiddles(b, ks, p.x[k], p.y[k]).map(function(c) { return AlongTo(p, k, way, c, ks[0].sc); }), d = cut[0] === null ? cut[1] : cut[0]; if (d === null) return;
                if (!best || Math.abs(p.s[k] - d) < Math.abs(p.s[k] - best.d)) best = {d: d, cut: cut, b: b, sc: ks[0].sc};
            });
            if (best && !GoesOn(parts, p, k, way, best.d, best.sc, [].concat.apply([], Array.from(stops.keys()).filter(function(b) { return b !== best.b; }).map(function(b) { return stops.get(b); })))) out.push({p: p, at: p.s[k], way: way, cut: best.cut, gap: PlatformGap(best.b)});
        });
    });
    return out;
}

function AlongTo(p, k, way, c, sc) {          // how far along a part the spot c is, on the last stretch in to its end at k; null where it does not pass it
    var best = null, d = STOP_REACH_M * sc;
    for (var i = k; i - way >= 0 && i - way < p.n && Math.abs(p.s[i] - p.s[k]) < END_STOP_M; i -= way) {
        var j = i - way, vx = p.x[j] - p.x[i], vy = p.y[j] - p.y[i], t = Math.max(0, Math.min(1, ((c.x - p.x[i]) * vx + (c.y - p.y[i]) * vy) / (vx * vx + vy * vy || 1))), e = Math.hypot(p.x[i] + vx * t - c.x, p.y[i] + vy * t - c.y);
        if (e < d) { d = e; best = p.s[i] + (p.s[j] - p.s[i]) * t; }
        if (p.brk[j]) break;
    }
    return best;
}

function GoesOn(parts, p, k, way, cut, sc, others) {          // whether the line runs on past the end of one of its tracks some other way: followed from there, it gets well further from the station than that, or to another of its stops (others)
    var i = k; while (i - way >= 0 && i - way < p.n && (p.s[i] - cut) * way > 0) i -= way;
    var j = Math.min(p.n - 1, Math.max(0, i + way)), t = (cut - p.s[i]) / (p.s[j] - p.s[i] || 1), x = p.x[k], y = p.y[k], dx = p.x[i] + (p.x[j] - p.x[i]) * t, dy = p.y[i] + (p.y[j] - p.y[i]) * t, l = Math.hypot(x - dx, y - dy); if (l < sc) return false;          // (dx, dy): where the dot is
    var ux = (x - dx) / l, uy = (y - dy) / l, R = END_SAME_M * sc, C = GLOW_CHUNK;
    return parts.some(function(q) {
        var ch = GlowChunks(q);
        for (var c = 0; c * C < q.n; c++) {
            var o = c * 5; if (x < ch[o] - R || x > ch[o + 1] + R || y < ch[o + 2] - R || y > ch[o + 3] + R) continue;
            for (var m = c * C, to = Math.min(q.n, m + C); m < to; m++) {
                if (Math.hypot(q.x[m] - x, q.y[m] - y) > R) continue;
                for (var d = -1; d <= 1; d += 2) for (var v = m; v >= 0 && v < q.n && Math.abs(q.s[v] - q.s[m]) < 2 * END_STOP_M; v += d) {
                    var ax = q.x[v] - dx, ay = q.y[v] - dy; if (ax * ux + ay * uy < 0) break;          // back at the station
                    var far = Math.hypot(ax, ay); if (far > l + END_MORE_M * sc || (far > l && others.some(function(o) { return Math.hypot(q.x[v] - o.x, q.y[v] - o.y) < END_SAME_M * sc; }))) return true;
                }
            }
        }
        return false;
    });
}

function StationMiddles(b, own, x, y) {          // where a station's dot goes, as CollapseStationGroups places it: whole, and with its halls well apart each on their own (of those the line itself stops in, own, the one nearest x, y)
    var by = GetLinesByStation(), ks = StationGroupMembers(b).filter(function(k) { return by[k] && Stations[k].Location; }); if (!ks.length) ks = own.map(function(s) { return s.k; });
    var parts = []; ks.forEach(function(k) { var l = Stations[k].Location, P = parts.find(function(q) { return q.some(function(o) { return TripDist(Stations[o].Location, l) < STATION_PART_M; }); }); if (P) P.push(k); else parts.push([k]); });
    var mid = function(q) { var c = MeanLocation(q.map(function(k) { return Stations[k].Location; })), e = L.CRS.EPSG3857.project(L.latLng(q.length > 1 ? SnapToPlatforms(c, q) : c)); return e; };
    var mine = parts.filter(function(q) { return own.some(function(s) { return q.indexOf(s.k) !== -1; }); }), halls = (mine.length ? mine : parts).map(mid); return [mid(ks), halls.reduce(function(a, c) { return Math.hypot(c.x - x, c.y - y) < Math.hypot(a.x - x, a.y - y) ? c : a; })];
}

function PlatformGap(b) {          // how far apart (projected metres) a station's platforms are, side by side; 0 where it has only one
    var y = PlatformYards().find(function(y) { return y.base === b; }); if (y) return y.gap;
    var segs = StationGroupMembers(b).filter(function(k) { var sp = Stations[k].Span; return sp && sp.length > 1 && StopLines(k).length; }).map(function(k) { var sp = Stations[k].Span; return [sp[0], sp[sp.length - 1]].map(function(q) { return L.CRS.EPSG3857.project(L.latLng(q)); }); }); if (segs.length < 2) return 0;
    var a = segs[0], l = a[0].distanceTo(a[1]) || 1, ux = (a[1].x - a[0].x) / l, uy = (a[1].y - a[0].y) / l;
    var side = segs.map(function(s) { return ((s[0].y + s[1].y) * ux - (s[0].x + s[1].x) * uy) / 2; }).sort(function(p, q) { return p - q; }), gaps = [];
    for (var i = 1; i < side.length; i++) if (side[i] - side[i - 1] > 2 && side[i] - side[i - 1] < HALLS_M) gaps.push(side[i] - side[i - 1]);
    return gaps.sort(function(p, q) { return p - q; })[gaps.length >> 1] || 0;
}

function GlowRings(parts, z, origin, inter, w, id, pb, at) {          // pb: the view it is for (pixels at z), at: its GlowPlacer
    var ends = TrackEnds(id, z), hidden = function(p, s) { var e = ends && ends.get(p); return e ? e.find(function(v) { return s >= v[0] && s <= v[1]; }) : null; };
    var scale = 256 * Math.pow(2, z), k1 = 0.5 / (Math.PI * 6378137), mpp = 1 / (scale * k1), gap = 1.5 * mpp, rings = [], thin = [], stripes = [], bounds = L.bounds([]);
    var W = GLOW_ROUND * Math.max(pb.max.x - pb.min.x, pb.max.y - pb.min.y), near = [pb.min.x - origin.x - W, pb.min.y - origin.y - W, pb.max.x - origin.x + W, pb.max.y - origin.y + W], farGap = GLOW_FAR_PX * mpp, view = near;          // within half a screen of the view every point in its lane; further off a rough outline, worked out again when the map is moved there (see ApplyGlowGeometry)
    var nearM = [near[0] + origin.x, near[1] + origin.y, near[2] + origin.x, near[3] + origin.y].map(function(v, i) { return i % 2 ? (0.5 - v / scale) / k1 : (v / scale - 0.5) / k1; }), same = TRACK_ONE_PX * mpp;
    parts.forEach(function(p) {
        if (!p) return;
        var all = GlowWhole(p);
        if (all.box[0] > nearM[2] || all.box[1] < nearM[0] || all.box[2] > nearM[1] || all.box[3] < nearM[3]) {          // nowhere near the view: not worked out until the map is moved there
            [[all.box[0], all.box[2]], [all.box[1], all.box[3]]].forEach(function(q) { bounds.extend(L.point(scale * (k1 * q[0] + 0.5) - origin.x, scale * (-k1 * q[1] + 0.5) - origin.y)); }); return;
        }
        if (all.back <= same && !ends) return;          // at this zoom all of it lies on its line's other pass, which draws it
        var ring = [], late = [], sep = [], two = [], hard = [], hd = [], us = [], ss = [], os = [], dp = [], cut = [], ks = [], qs = [], n = p.n, last = -Infinity;
        var ch = GlowChunks(p), C = GLOW_CHUNK, near4 = [near[0] + origin.x, near[1] + origin.y, near[2] + origin.x, near[3] + origin.y].map(function(v, i) { return i % 2 ? (0.5 - v / scale) / k1 : (v / scale - 0.5) / k1; });          // the same box in the layout's metres (y upwards)
        for (var k = 0, out = false, FG = farGap, X = p.x, Y = p.y, PS = p.s, B = p.brk, least = Math.min(gap, farGap); k < n; k++) {
            if (k % C === 0) {          // a stretch wholly off (or wholly on) screen with no point due in it is passed over at once
                var c = k / C * 5; var away = Math.max(ch[c] - near4[2], near4[0] - ch[c + 1], ch[c + 2] - near4[1], near4[3] - ch[c + 3]); out = away > 0; FG = farGap * Math.max(1, away / (4 * W * mpp));          // the further off screen, the rougher
                if (k && k + C < n && !ch[c + 4] && PS[k + C - 1] - last < (out ? FG : gap) - 1e-6 && (out || gap <= farGap)) { k += C - 1; continue; }
            }
            var must = k === 0 || k === n - 1 || B[k], step = PS[k] - last; if (!must && step < (out ? FG : least)) continue;          // no point due yet, wherever this one is
            var rx = scale * (k1 * X[k] + 0.5) - origin.x, ry = scale * (-k1 * Y[k] + 0.5) - origin.y, far = out || rx < near[0] || rx > near[2] || ry < near[1] || ry > near[3];
            if (!must && step < (far ? FG : gap)) continue;          // about one point per pixel and a half, and every turn-round
            hard.push(!!must || far);          // line ends and turn-rounds are not rounded off
            last = p.s[k]; ks.push(k); qs.push(far ? [p.x[k], p.y[k], 0, 0] : at(p, k)); if (far) qs[qs.length - 1].off = true;
        }

        var dup = function(q, i) { if (q.copy) { var C = GlowCopies(p), P = C.on[ks[i]]; return !(ends && hidden(P, P.s[Math.floor(C.at[ks[i]])]) && !hidden(p, p.s[ks[i]])); } var t = p.twp[ks[i]]; return q[3] > 0.98 && t >= 0 && p.all[t].id === p.id && !(ends && hidden(p.all[t], p.all[t].s[p.tw[ks[i]]]) && !hidden(p, p.s[ks[i]])); };          // drawn on its own line's other pass, which draws it already (on another line's, it is still its own line's only way there)
        if (qs.every(dup)) return;
        var S = ks.map(function(k) { return p.s[k]; });
        for (var i = ks.length - 2; i >= 0; i--) {          // narrowing onto a big station's tracks: filled in, so it is even
            if (qs[i].off || qs[i + 1].off || B[ks[i + 1]]) continue;
            var fill = at.between(p, ks[i], ks[i + 1]); if (!fill) continue;
            var i4 = [i + 1, 0], s0 = S[i], s1 = S[i + 1], ka = ks[i], kb = ks[i + 1];
            ks.splice.apply(ks, i4.concat(fill.map(function(v) { return v[0] < 0.5 ? ka : kb; }))); hard.splice.apply(hard, i4.concat(fill.map(function() { return false; })));
            S.splice.apply(S, i4.concat(fill.map(function(v) { return s0 + (s1 - s0) * v[0]; }))); qs.splice.apply(qs, i4.concat(fill.map(function(v) { return v[1]; })));
        }

        if (inter) GlowHold(p, ks, qs, hard, S, mpp);
        var o = qs.map(function(q) { return q[2]; }), fw = o.slice(), bw = o.slice(), tau = LANE_EASE_PX * mpp;          // the lane offsets eased along the line over a few pixels on screen, so lanes part and join in smooth curves at any zoom
        for (var i = 1; i < o.length; i++) if (!hard[i - 1]) fw[i] += (fw[i - 1] - o[i]) * Math.exp(-(S[i] - S[i - 1]) / tau);
        for (var i = o.length - 2; i >= 0; i--) if (!hard[i + 1]) bw[i] += (bw[i + 1] - o[i]) * Math.exp(-(S[i + 1] - S[i]) / tau);
        var on = qs.map(function(q) { return q.g === undefined ? q[3] : q.g; }), gf = on.slice(), gb = gf.slice(), tg = TRACK_EASE_PX * mpp;          // and likewise from its line's one stroke to two
        for (var i = 1; i < gf.length; i++) if (!hard[i - 1]) gf[i] += (gf[i - 1] - gf[i]) * Math.exp(-(S[i] - S[i - 1]) / tg);
        for (var i = gb.length - 2; i >= 0; i--) if (!hard[i + 1]) gb[i] += (gb[i + 1] - gb[i]) * Math.exp(-(S[i + 1] - S[i]) / tg);
        var own2 = function(k) { var t = p.twp[k]; return t >= 0 && p.all[t].id === p.id ? Math.hypot(p.sx[k], p.sy[k]) : Infinity; };          // how far from its line's other track
        var thins = [], shuts = [], gone = [];
        qs.forEach(function(q, i) {
            var k = ks[i], d = hard[i] ? 0 : ((fw[i] + bw[i]) / 2 - o[i]) * (1 - (q.hall || 0)), dg = hard[i] || q.off || q.copy || !(p.sx[k] || p.sy[k]) ? 0 : ((gf[i] + gb[i]) / 2 - on[i]) * (1 - (q.hall || 0)), x = q[0] - p.dy[k] * d + p.sx[k] * dg, y = q[1] + p.dx[k] * d + p.sy[k] * dg, pt = L.point(scale * (k1 * x + 0.5) - origin.x, scale * (-k1 * y + 0.5) - origin.y), prev = ring[ring.length - 1];
            if (prev && !hard[i] && (pt.x - prev.x) * p.dx[k] - (pt.y - prev.y) * p.dy[k] < 0) { cut[ring.length - 1].push(L.point(pt.x + p.dy[k] * (fw[i] + bw[i]) / 2 / mpp, pt.y + p.dx[k] * (fw[i] + bw[i]) / 2 / mpp)); return; }          // a lane pushed further in than a tight curve is round runs backwards there: those points go, so it turns the corner rather than looping round
            ring.push(pt); gone.push(hidden(p, S[i]) || null); if (q[4] < 1) thins.push([pt.x, pt.y, q[4]]); if (inter && z <= LANE_STRIPE[2] && q[5] < LANE_STRIPE[1]) shuts.push([pt.x, pt.y, q[5]]); bounds.extend(pt); hd.push(hard[i]); us.push([p.dx[k], -p.dy[k]]); ss.push(S[i]); os.push((fw[i] + bw[i]) / 2 / mpp); late.push(Math.max(Math.abs(d), Math.abs(dg) * Math.hypot(p.sx[k], p.sy[k])) / mpp); dp.push(dup(q, i)); cut.push([]); sep.push(own2(k) / mpp); two.push(q[3] < 0.5 ? sep[sep.length - 1] : Infinity);
        });

        if (inter) for (var i = 1; i < dp.length; i++) {          // a track that comes loose from its line's other one for a moment, no further from it than where they were drawn as one, and soon joins it again: left to that one, rather than drawn as a loop beside it
            if (dp[i] || !dp[i - 1]) continue;
            for (var j = i; j < dp.length && !dp[j] && sep[j] > 1 && sep[j] <= sep[i - 1] && ss[j] - ss[i - 1] < TRACK_LOOSE_M && !hd[j]; j++);
            if (j < dp.length && (dp[j] || sep[j] <= 1)) while (i < j) dp[i++] = true;
        }

        var skip = function(i) { return dp[i] || gone[i]; }, tip = function(i, j) { var v = gone[j], s = ss[j] > ss[i] ? v[0] : v[1], t = Math.max(0, Math.min(1, (s - ss[i]) / (ss[j] - ss[i] || 1))); return L.point(ring[i].x + (ring[j].x - ring[i].x) * t, ring[i].y + (ring[j].y - ring[i].y) * t); };          // tip: where the line stops, at the station's dot, between the last point drawn and the first one not
        for (var a = 0, b; a < ring.length; a = b) {          // stretches on its own other pass are left to that pass: drawn twice, their corners rounded from opposite ends, the two would part
            while (a < ring.length && skip(a)) a++;
            for (b = a; b < ring.length && !skip(b); b++); if (b === a) break;
            var i0 = Math.max(0, a - 1), i1 = Math.min(ring.length, b + 1); while (i0 > 0 && !gone[i0] && !hd[i0] && late[i0] > LANE_JOIN_PX) i0--; while (i1 < ring.length && !gone[i1 - 1] && !hd[i1 - 1] && late[i1 - 1] > LANE_JOIN_PX) i1++;          // on until it has moved over onto the other pass, so it joins it rather than stopping beside it
            var h = hd.slice(i0, i1), seg = ring.slice(i0, i1); if (seg.length < 2) continue;
            if (gone[i0]) seg[0] = tip(i0 + 1, i0); if (gone[i1 - 1]) seg[seg.length - 1] = tip(i1 - 2, i1 - 1);
            if (i0 < a && i1 > b && !gone[a - 1] && !gone[b] && seg.reduce(function(t, q, j) { return j ? t + q.distanceTo(seg[j - 1]) : 0; }, 0) < GLOW_SCRAP_PX[z < TRACK_TRACED_ZOOM ? 1 : 0]) continue;          // a scrap of its own other pass, between stretches drawn there, where this pass's rounded corner has already cut across it (not one that runs up to a station's dot: that is the line's only way there)
            h[0] = h[0] || i0 < a; h[h.length - 1] = h[h.length - 1] || i1 > b;
            var drawn = GlowSmooth(LaneFillets(inter ? GlowCorners(seg, h, us.slice(i0, i1), ss.slice(i0, i1), os.slice(i0, i1), mpp, cut.slice(i0, i1), two.slice(i0, i1)) : seg, h), h, view); rings.push(drawn);
            if (thins.length) ThinLanes(drawn, thins, view, thin);
            if (shuts.length) ThinLanes(drawn, shuts, view, stripes);
        }
    });

    return {rings: rings, bounds: bounds, thin: thin, stripes: stripes};
}

// A line's shorter pieces that lie on a longer one (its tracks into a big station, where they have come together) are left out, or cut back to where they join it: a pixel off, they would only smudge the gaps between the lanes
var COPY_PX = 1.7, COPY_LONG_PX = 800, COPY_SHORT = [120, 0.75];          // this near is on it; pieces no longer than this are looked at; one no longer than COPY_SHORT[0] that nowhere gets [1] of a stroke off it is no track of its own
var MEND_M = 90, MEND_COS = 0.95;          // two pieces this near end to end, and this straight on from one to the other, are one
function MendBreaks(rings, v, most) {          // a pass broken off where a crossover too small to show is left out, when it goes straight on past it (its tracks drawn as one lane there): joined up again
    var inV = function(q) { return q.x > v[0] && q.x < v[2] && q.y > v[1] && q.y < v[3]; }, out = rings.slice(), ends = [];
    var way = function(r, head) { var n = r.length, q = r[head ? 0 : n - 1], i = head ? 1 : n - 2; while (i > 0 && i < n - 1 && r[i].distanceTo(q) < 10) i += head ? 1 : -1; var l = r[i].distanceTo(q) || 1; return [(q.x - r[i].x) / l, (q.y - r[i].y) / l]; };          // outward
    rings.forEach(function(r, i) { if (r.length > 1) [true, false].forEach(function(h) { var q = r[h ? 0 : r.length - 1]; if (inV(q)) ends.push({i: i, h: h, q: q, u: way(r, h)}); }); });
    var pairs = []; ends.forEach(function(a, m) { for (var n = m + 1; n < ends.length; n++) { var b = ends[n], dx = b.q.x - a.q.x, dy = b.q.y - a.q.y, d = Math.hypot(dx, dy); if (a.i === b.i || d > most) continue; if (d < 0.5 ? a.u[0] * b.u[0] + a.u[1] * b.u[1] < -MEND_COS : (a.u[0] * dx + a.u[1] * dy) / d > MEND_COS && -(b.u[0] * dx + b.u[1] * dy) / d > MEND_COS) pairs.push({a: a, b: b, d: d}); } });
    var long = rings.map(function(r) { for (var l = 0, i = 1; i < r.length && l < 400; i++) l += r[i].distanceTo(r[i - 1]); return Math.round(Math.min(l, 400)); }), least = function(p) { return Math.min(long[p.a.i], long[p.b.i]); }; pairs.sort(function(a, b) { return least(b) - least(a) || a.d - b.d; });          // the long pieces first, rather than either to some scrap between them
    var used = new Set(), home = rings.map(function(r, i) { return i; }), find = function(i) { while (home[i] !== i) i = home[i]; return i; };
    pairs.forEach(function(p) {
        if (used.has(p.a) || used.has(p.b)) return; var i = find(p.a.i), j = find(p.b.i); if (i === j) return; used.add(p.a); used.add(p.b);
        var A = out[i], B = out[j]; if (A[0] === p.a.q) A = A.slice().reverse(); if (B[0] !== p.b.q) B = B.slice().reverse();
        out[i] = A.concat(B); out[j] = null; home[j] = i;
    });
    return out.filter(Boolean);
}
function DropCopies(rings, v, w) {          // w: how wide the line is drawn
    if (rings.length < 2) return rings;
    var all = rings.map(function(r, i) { var b = [Infinity, Infinity, -Infinity, -Infinity], l = 0; r.forEach(function(q, j) { b = [Math.min(b[0], q.x), Math.min(b[1], q.y), Math.max(b[2], q.x), Math.max(b[3], q.y)]; if (j) l += q.distanceTo(r[j - 1]); }); return {r: r, i: i, b: b, l: l}; }).filter(function(a) { return a.b[0] < v[2] && a.b[2] > v[0] && a.b[1] < v[3] && a.b[3] > v[1]; }).sort(function(a, b) { return b.l - a.l || a.i - b.i; });
    var out = rings.slice(), LU = L.LineUtil, C = 16, cells = new Map(), last = 0, key = function(x, y) { return x * 100003 + y; }; all.forEach(function(a, n) { if (a.l <= COPY_LONG_PX) last = n; });
    var lay = function(r) {          // the pieces kept so far, by the squares of the screen they cross
        for (var k = 1; k < r.length; k++) {
            var A = r[k - 1], B = r[k]; if (Math.max(A.x, B.x) < v[0] || Math.min(A.x, B.x) > v[2] || Math.max(A.y, B.y) < v[1] || Math.min(A.y, B.y) > v[3]) continue;
            var c = LU.clipSegment(A, B, L.bounds([v[0], v[1]], [v[2], v[3]])); if (!c) continue;
            for (var i = 0, n = Math.ceil(c[0].distanceTo(c[1]) / C * 2) || 1, was = null; i <= n; i++) { var h = key(Math.floor((c[0].x + (c[1].x - c[0].x) * i / n) / C), Math.floor((c[0].y + (c[1].y - c[0].y) * i / n) / C)); if (h === was) continue; was = h; var l = cells.get(h); if (!l) cells.set(h, l = []); l.push(A, B); }
        }
    };
    all.forEach(function(a, n) {
        if (n > last) return; if (n && a.l <= COPY_LONG_PX) clear(a); if (a.r && n < last) lay(a.r);
    });
    function clear(a) {
        var on = function(q, far) {          // the nearest spot of a longer piece, if it is on one
            var d = far || COPY_PX, s = null, X = Math.floor(q.x / C), Y = Math.floor(q.y / C);
            for (var i = X - 1; i <= X + 1; i++) for (var j = Y - 1; j <= Y + 1; j++) { var l = cells.get(key(i, j)); if (l) for (var k = 0; k < l.length; k += 2) { var c = LU.closestPointOnSegment(q, l[k], l[k + 1]), e = c.distanceTo(q); if (e < d) { d = e; s = c; } } }
            return s;
        };
        if (a.l <= COPY_SHORT[0] && a.r.every(function(q) { return on(q, COPY_SHORT[1] * w); })) { out[a.i] = a.r = null; return; }
        var r = a.r, N = r.length, go = function(i, way) {          // from one end, how far it goes on along them -> [the last point still on, the spot there]
            var last = null; for (; i >= 0 && i < N; i += way) { var c = on(r[i]), q = r[i - way]; if (!c || (last && !on(L.point((r[i].x + q.x) / 2, (r[i].y + q.y) / 2)))) break; last = [i, c]; }
            return last;
        };
        var A = go(0, 1); if (A && A[0] === N - 1) { out[a.i] = a.r = null; return; }
        var B = go(N - 1, -1), i0 = A ? A[0] : 0, i1 = B ? B[0] : N - 1; if (!i0 && i1 === N - 1) return;
        var t = r.slice(i0, i1 + 1); if (t.length < 2) return; if (i0) t[0] = A[1]; if (i1 < N - 1) t[t.length - 1] = B[1]; out[a.i] = a.r = t;
    }
    return out.filter(Boolean);
}

// Where a wide trunk narrows into a big station: the stretches of a drawn line that are thinner than usual there, [{f: how thin, pts}], in small steps
function ThinLanes(ring, at, v, out) {
    var run = null, C = 10, cells = new Map(); at.forEach(function(a) { for (var i = -1; i <= 1; i++) for (var j = -1; j <= 1; j++) { var key = (Math.floor(a[0] / C) + i) * 100003 + Math.floor(a[1] / C) + j; (cells.get(key) || cells.set(key, []).get(key)).push(a); } });
    ring.forEach(function(q) {
        var best = C * C, f = 1, by = q.x >= v[0] && q.x <= v[2] && q.y >= v[1] && q.y <= v[3] ? cells.get(Math.floor(q.x / C) * 100003 + Math.floor(q.y / C)) : null; if (by) by.forEach(function(a) { var d = (a[0] - q.x) * (a[0] - q.x) + (a[1] - q.y) * (a[1] - q.y); if (d < best) { best = d; f = a[2]; } });
        f = Math.round(f * 25) / 25; if (run) { run.pts.push(q); if (run.f === f) return; }
        run = f < 1 ? {f: f, pts: [q]} : null; if (run) out.push(run);
    });
}

// Where the layout's points are far apart on screen, a lane that moves over between two of them holds its place and moves only over the last few pixels, at the point where its neighbours change (or midway, when it cannot tell), rather than drifting across the whole gap
var LANE_HOLD_PX = 16;
function GlowHold(p, ks, qs, hard, S, mpp) {
    var E = LANE_HOLD_PX * mpp, K = [], Q = [], H = [], T = [], o = qs.map(function(q) { return q[2]; });
    var base = function(q, k) { return [q[0] + p.dy[k] * q[2], q[1] - p.dx[k] * q[2]]; };
    var nears = function(i, j) {          // its track itself closes in on (or parts from) a line alongside by about as much as the lane moves over: the two go together, or it would be on that line halfway
        return p.nb.some(function(a) { var u = ks[i] - a.k0, v = ks[j] - a.k0; if (u < 0 || v < 0 || u >= a.r.length || v >= a.r.length || Math.min(a.r[u] * a.r[v], a.al[u], a.al[v]) < 0.25) return false; var d = (a.s[v] - a.s[u]) / mpp, m = (o[j] - o[i]) / mpp; return d * m > 0 && Math.abs(d) > Math.abs(m) / 2 && Math.abs(d) < 3 * Math.abs(m); });
    };
    for (var i = 0; i < qs.length; i++) {
        K.push(ks[i]); Q.push(qs[i]); H.push(hard[i]); T.push(S[i]);
        var j = i + 1, len = S[j] - S[i]; if (j >= qs.length || hard[i] || hard[j] || len < 2 * E || Math.abs(o[j] - o[i]) < mpp || nears(i, j)) continue;
        var sa = i > 0 && Math.abs(o[i] - o[i - 1]) < mpp, sb = j + 1 < qs.length && Math.abs(o[j + 1] - o[j]) < mpp;          // which end keeps its place on its far side
        var ts = sa && !sb ? [[1 - E / len, o[i]]] : sb && !sa ? [[E / len, o[j]]] : [[0.5 - E / 2 / len, o[i]], [0.5 + E / 2 / len, o[j]]];
        var A = base(qs[i], ks[i]), B = base(qs[j], ks[j]);
        ts.forEach(function(t) {
            var k = t[0] < 0.5 ? ks[i] : ks[j], x = A[0] + (B[0] - A[0]) * t[0], y = A[1] + (B[1] - A[1]) * t[0];
            var q = [x - p.dy[k] * t[1], y + p.dx[k] * t[1], t[1], qs[i][3]]; if (qs[i].g !== undefined) q.g = qs[i].g; K.push(k); Q.push(q); H.push(false); T.push(S[i] + len * t[0]);
        });
    }

    [[ks, K], [qs, Q], [hard, H], [S, T]].forEach(function(a) { a[0].length = 0; a[0].push.apply(a[0], a[1]); });
}

// A lane round a sharp corner: straight on, round an arc and straight off, every lane of a corridor round the same centre (outer lanes wider, inner ones tighter), rather than mitred or cutting across the bundle's middle; a curve already rounder is left as it is, unless the lane changes sides there
var LANE_CORNER_PX = [32, 10, 2, 0.25], LANE_CORNER_M = [300, 1200], LANE_ROUND_M = 40;          // a turn this tight on screen (or on the ground: a traced curve) counts as a corner; the corridor's middle rounded this wide on screen (or on the ground); a lane moving over this much is rounded, and none tighter than that; any lane this far out of the middle (one of a bundle: all its lanes round the corner together, so none cuts across another); never longer than LANE_CORNER_M[1] on the ground (zoomed out, a bend kilometres long is the track's shape, not a corner)
var LANE_JOG_PX = 8, LANE_FACET = 0.5, LANE_CORNER_TURN = Math.PI * 5 / 18, LANE_CORNER_OFF_PX = 10, LANE_CORNER_TWIN = [0.5, 0.25], LANE_CORNER_LEG_PX = 3, LANE_CORNER_OWN = 0.03;
function GlowCorners(P, H, U, S, O, mpp, cut, sep) {          // cut: the corridor's middle under the points trimmed after each one; sep: how far (px) the line's other track is, where the two are drawn apart
    var D = Math.min(Math.max(LANE_CORNER_PX[0] * mpp, LANE_CORNER_M[0]), LANE_CORNER_M[1]), cmin = Math.cos(LANE_CORNER_TURN), R0 = Math.max(LANE_CORNER_PX[1], LANE_ROUND_M / mpp), out = [], oh = [];
    var M = P.map(function(q, k) { return L.point(q.x - U[k][1] * O[k], q.y + U[k][0] * O[k]); });          // the corridor's middle under each point, the same for every lane of it, so all its lanes decide alike
    var turn = function(a, b) { return Math.acos(Math.max(-1, Math.min(1, U[a][0] * U[b][0] + U[a][1] * U[b][1]))); };
    var reach = function(i) {          // the last point a corner starting at i can take in
        var j = i; while (j + 1 < P.length && S[j + 1] - S[i] <= D && !H[j + 1]) j++;
        if (j + 1 < P.length && turn(i, j) < LANE_CORNER_TURN && turn(i, j + 1) >= LANE_CORNER_TURN && (H[j + 1] ? S[j + 1] - S[i] <= D : S[j] - S[Math.min(i + 1, j)] <= D / 2 && S[j + 1] - S[i] <= 2 * D)) j++;          // on to the join it ends at, or along a long straight leg with no point on it
        return j;
    };

    for (var i = 0; i < P.length; i++) {
        out.push(P[i]); oh.push(H[i]);
        var j = reach(i);
        if (!H[i] && i + 1 < P.length && !H[i + 1] && turn(i, j) >= LANE_CORNER_TURN) { var wait = false; for (var q = i + 1; q < j && !wait && turn(i, q) < 0.26; q++) { var jn = reach(q); wait = jn > j && turn(q, jn) > turn(i, j) + 0.05; } if (wait) continue; }          // begun this early it would end inside the turn
        if (j < i + 2 && i + 2 < P.length && S[i + 1] - S[i] > LANE_CORNER_PX[0] * mpp / 2 && !H[i + 1] && !H[i + 2]) j = i + 2;          // where the points are sparse on screen (simplified lines), a corner is one point: the points either side of it
        var sw = Math.abs(O[j] - O[i]) >= LANE_CORNER_PX[2];
        if (sw) {          // only where it moves over in the turn itself: moving over well before or after it is no part of the corner
            var e0 = j, e1 = i, like = function(a, b) { return U[a][0] * U[b][0] + U[a][1] * U[b][1] > 0.966; }; while (e0 > i && !like(e0, i)) e0--; while (e1 < j && !like(e1, j)) e1++;
            sw = Math.abs(O[e1] - O[e0]) >= 0.25 * Math.abs(O[j] - O[i]);
        }

        if (H[i] || j < i + 2 || U[i][0] * U[j][0] + U[i][1] * U[j][1] > cmin || (!sw && Math.max(Math.abs(O[i]), Math.abs(O[j])) < LANE_CORNER_PX[3])) continue;
        var jog = false, back = function(v) { return v < 0.35 || v > 2.4; };          // a small sidestep, turning one way and straight back, or the track doubling back on itself: no corner, or each half of it would be rounded out as one
        for (var q = j + 1; q < P.length && !jog && S[q] - S[j] < LANE_JOG_PX * mpp; q++) jog = back(turn(i, q));
        for (var q = i - 1; q >= 0 && !jog && S[i] - S[q] < LANE_JOG_PX * mpp; q--) jog = back(turn(q, j));
        if (jog) continue;
        var a = M[i], b = M[j], ux = U[i][0], uy = U[i][1], vx = U[j][0], vy = U[j][1], cr = ux * vy - uy * vx; if (Math.abs(cr) < 0.3) continue;
        var t = ((b.x - a.x) * vy - (b.y - a.y) * vx) / cr, X = L.point(a.x + ux * t, a.y + uy * t), t2 = (b.x - X.x) * vx + (b.y - X.y) * vy;
        var ab = 1.5 * Math.hypot(b.x - a.x, b.y - a.y); if (t < 0 || t2 < 0 || t > ab || t2 > ab) continue;          // the two legs meet ahead, between the two
        var th = Math.acos(Math.max(-1, Math.min(1, ux * vx + uy * vy))), tn = Math.tan(th / 2), sg = cr > 0 ? 1 : -1, oi = sg * O[i], oj = sg * O[j];          // how far the lane is out from the corridor's middle, toward the outside of the turn, at either end
        var d = Math.min(R0 * tn, t, t2), r = d / tn, dm = Infinity;
        for (var q = i + 1, late = false; q + 1 < j && !late && !H[q] && turn(i, q) < 0.26 && (X.x - M[q].x) * ux + (X.y - M[q].y) * uy > d; q++) late = (turn(i, q) > LANE_CORNER_OWN || Math.abs(O[q] - O[i]) > 0.5) && turn(q, j) >= LANE_CORNER_TURN && Math.max(Math.abs(O[i]), Math.abs(O[q])) >= LANE_CORNER_PX[3];
        if (late) continue;          // still coming out of the bend before, or moving over into its lane, at a point short of the arc: begun further on, on the leg between the two, or the arc would be set out from the way that bend was going
        for (var k = i; k <= j; k++) { dm = Math.min(dm, Math.hypot(M[k].x - X.x, M[k].y - X.y)); if (k < j) cut[k].forEach(function(q) { dm = Math.min(dm, Math.hypot(q.x - X.x, q.y - X.y)); }); }
        var far = dm * Math.cos(th / 2) + LANE_CORNER_LEG_PX, off = function(q) { var x = q.x - X.x, y = q.y - X.y, da = Math.abs(ux * y - uy * x), db = Math.abs(vx * y - vy * x); return Math.min(ux * x + uy * y <= 0 ? da : Infinity, vx * x + vy * y >= 0 ? db : Infinity, Math.hypot(x, y)) > far; }, two = false;
        for (var k = i; k <= j && !two; k++) two = off(M[k]) || (k < j && cut[k].some(off));
        if (two) continue;          // the track does not keep to the two legs (two bends, a block apart): not one corner
        var room = LANE_CORNER_OFF_PX; for (var k = i; k <= j; k++) if (sep[k] > 1) room = Math.min(room, Math.max(LANE_CORNER_TWIN[0], sep[k] * LANE_CORNER_TWIN[1]));          // with its other track close by, only a corner that stays clear of it
        if (sw && dm - r * (1 / Math.cos(th / 2) - 1) > room) continue;          // a wide curve on screen, not a corner: its own shape stays, and the lane moves over along it
        var bow = 1 / Math.cos(th / 2) - 1, flat = false; for (var k = i; k < j && !flat; k++) flat = turn(k, k + 1) > LANE_FACET;
        if (!sw && flat && dm >= r * bow) { d = Math.min(dm / bow * tn, t, t2); r = d / tn; }          // rounder, but laid out as a flat piece or two: each lane would only be that piece moved over, so as round as the middle is
        else if (!sw && dm >= r * bow) continue;          // the corridor's middle already rounder than this: every lane left as it is
        if (sw) {          // moving to another lane as it turns: straight on in its lane to where the two lanes meet, and round there, never back to the middle first
            var e = P[j].x - P[i].x, f = P[j].y - P[i].y, s1 = (e * vy - f * vx) / cr, s2;
            s2 = (P[j].x - (P[i].x + ux * s1)) * vx + (P[j].y - (P[i].y + uy * s1)) * vy;
            if (s1 > 0 && s2 > 0) {
                X = L.point(P[i].x + ux * s1, P[i].y + uy * s1); d = Math.min(Math.max(LANE_CORNER_PX[2] * 2, R0 + (oi + oj) / 2) * tn, s1, s2); r = d / tn; oi = oj = 0;
            }
        }

        var n = cr > 0 ? [-uy, ux] : [uy, -ux], A = L.point(X.x - ux * d, X.y - uy * d), C = L.point(A.x + n[0] * r, A.y + n[1] * r), a0 = Math.atan2(A.y - C.y, A.x - C.x), m = Math.max(6, Math.ceil((r + Math.max(oi, oj, 0)) * th / 2));
        for (var k = 0; k <= m; k++) { var ang = a0 + sg * th * k / m, rr = Math.max(LANE_CORNER_PX[2], r + oi + (oj - oi) * k / m); out.push(L.point(C.x + rr * Math.cos(ang), C.y + rr * Math.sin(ang))); oh.push(false); }          // every lane round the same centre, outer lanes wider
        i = j - 1;
    }

    H.length = 0; H.push.apply(H, oh);
    return out;
}

// A drawn line rounded on screen, so its curves stay smooth at any zoom: where it is in view, filled in to a point every couple of pixels, then each point eased toward its neighbours a few pixels either way, never further than GLOW_SMOOTH_MAX_PX from where it was (line ends and turn-rounds stay put)
// A bend made of a few straight pieces is rounded at each of its points, so the outer lanes of a bundle do not show them as edges
var LANE_FILLET = [0.17, 1.4, 9];          // turns between these (radians), cut this far back at most (px)
function LaneFillets(P, H) {
    var out = [], oh = [];
    P.forEach(function(q, i) {
        var a = P[i - 1], b = P[i + 1]; if (!a || !b || H[i]) { out.push(q); oh.push(H[i]); return; }
        var ax = q.x - a.x, ay = q.y - a.y, bx = b.x - q.x, by = b.y - q.y, la = Math.hypot(ax, ay), lb = Math.hypot(bx, by), th = Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by)), d = Math.min(LANE_FILLET[2], la * 0.48, lb * 0.48);
        if (th < LANE_FILLET[0] || th > LANE_FILLET[1] || d < 1.5) { out.push(q); oh.push(false); return; }
        for (var k = 0; k <= 6; k++) { var t = k / 6, u = (1 - t) * (1 - t) * d, v = t * t * d; out.push(L.point(q.x - ax / la * u + bx / lb * v, q.y - ay / la * u + by / lb * v)); oh.push(false); }
    });

    H.length = 0; H.push.apply(H, oh);
    return out;
}

var GLOW_SMOOTH_MAX_PX = 0.6, GLOW_FAR_PX = 200, GlowDetail = null;          // far off screen a line keeps a point about every GLOW_FAR_PX; GlowDetail: the area last drawn in full (pixels, at its zoom)
function GlowSmooth(pts, hard, v) {
    var inV = function(q) { return q.x >= v[0] && q.x <= v[2] && q.y >= v[1] && q.y <= v[3]; }, P = [], H = [];
    for (var i = 0; i < pts.length; i++) {
        P.push(pts[i]); H.push(hard[i]);
        if (i + 1 < pts.length && (inV(pts[i]) || inV(pts[i + 1]))) {
            var a = pts[i], b = pts[i + 1], m = Math.min(600, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 2.5));
            for (var j = 1; j < m; j++) { var q = L.point(a.x + (b.x - a.x) * j / m, a.y + (b.y - a.y) * j / m); P.push(q); H.push(false); }
        }
    }

    var O = P;
    for (var pass = 0; pass < 2; pass++) {
        var Q = P.slice();
        for (var i = 0; i < P.length; i++) {
            if (H[i] || !inV(P[i])) continue;
            var w = 0;          // as far either way as both sides allow, never past a line end or a turn-round
            while (w < 5 && i - w - 1 >= 0 && i + w + 1 < P.length && !H[i - w - 1] && !H[i + w + 1]) w++;
            if (!w) continue;
            var sx = 0, sy = 0;
            for (var j = -w; j <= w; j++) { sx += P[i + j].x; sy += P[i + j].y; }
            var mx = sx / (2 * w + 1) - O[i].x, my = sy / (2 * w + 1) - O[i].y, md = Math.hypot(mx, my), c = md > GLOW_SMOOTH_MAX_PX ? GLOW_SMOOTH_MAX_PX / md : 1;          // never more than GLOW_SMOOTH_MAX_PX off the traced line, so only the faceting goes and real corners, loops and junctions keep their shape
            Q[i] = L.point(O[i].x + mx * c, O[i].y + my * c);
        }

        P = Q;
    }

    return P;
}

// Installed as every line's projection: Leaflet then draws the line's clean shape (interlined or not) at every zoom it draws, mid-zoom included, and the line keeps its own coordinates
var _placers = null;
function PlacerNow(z, w, id) {          // GlowPlacer for the lines as they are now, one per width (thinner far out for a local line, id), kept only until this piece of work is done
    if (GlowDetail && GlowDetail.z === z && LaneViewFits(GlowDetail)) return PlacerIn(GlowDetail.placers, z, w, id);          // the lines' own, which has most of it worked out
    if (!_placers) { _placers = {}; setTimeout(function() { _placers = null; }); }
    return PlacerIn(_placers, z, w, id);
}

function PlacerIn(kept, z, w, id) { var key = z + '|' + InterlineMode + '|' + w + '|' + (z < LOCAL_FAR[0] && IsLocalRail(id)) + '|' + IsFastRail(id) + '|' + YieldsLane(id); return kept[key] || (kept[key] = GlowPlacer(z, InterlineMode, w, id)); }

// The lanes worked out for a zoom and an area are kept (the last LANE_VIEWS of them), as working them out for a whole city takes most of a second. Those the map is about to need are worked out ahead a few milliseconds at a time: for where a zoom is going while it glides there, and once the map is at rest for one zoom in and one out. Not ready when a zoom lands, the lines show stretched for a moment (as they do mid-zoom) rather than holding up the page
var LANE_VIEWS = 6, LANE_SLICE_MS = [20, 8], LANE_LAND_MS = 20, LANE_REST_MS = 350, LANE_OFF = 0.2;          // a slice's length when waited for, and at rest; how long a landing may take over the last of them; at rest this long; moved this share of the screen from where they were worked out
var LaneViews = [], LaneJobs = [], _laneTimer = false, _laneRest = null, GlowLate = null;          // GlowLate: the lines are drawn stretched until their lanes are ready; dots: the stops wait for them
function LaneViewKey() { return InterlineMode + '|' + GlowMode + '|' + LineDetail; }
function LaneViewFits(v) { return v.layout === GlowLayout && v.modes === LaneModes && v.key === LaneViewKey(); }
function LaneView(z, pb, fresh) {          // the one covering this view (pixels at zoom z), or a new one round it
    var v = !fresh && LaneViews.find(function(v) { return v.z === z && LaneViewFits(v) && pb.min.x >= v.min.x - 2 && pb.min.y >= v.min.y - 2 && pb.max.x <= v.max.x + 2 && pb.max.y <= v.max.y + 2; });
    if (!v) { var W = GLOW_ROUND * Math.max(pb.max.x - pb.min.x, pb.max.y - pb.min.y); v = {z: z, key: LaneViewKey(), layout: GlowLayout, modes: LaneModes, pb: pb, o: pb.min.round(), min: L.point(pb.min.x - W, pb.min.y - W), max: L.point(pb.max.x + W, pb.max.y + W), lines: new Map(), placers: {}}; }
    if (LaneViews[0] !== v) LaneViews = [v].concat(LaneViews.filter(function(u) { return u !== v && LaneViewFits(u); })).slice(0, LANE_VIEWS);
    return v;
}

function LaneLine(v, id, w, until) {          // a line's shapes in a view: worked out part by part until then, null while there is more to do
    var key = id + '|' + w, e = v.lines.get(key), parts = GlowLayout.lines.get(id) || []; if (!e) v.lines.set(key, e = {at: 0, rings: [], thin: [], stripes: [], bounds: L.bounds([])});
    while (e.at < parts.length) {
        if (until && performance.now() > until) return null;
        var r = GlowRings([parts[e.at++]], v.z, v.o, InterlineMode, w, id, v.pb, PlacerIn(v.placers, v.z, w, id));
        r.rings.forEach(function(q) { e.rings.push(q); }); r.thin.forEach(function(q) { e.thin.push(q); }); r.stripes.forEach(function(q) { e.stripes.push(q); }); if (r.bounds.isValid()) e.bounds.extend(r.bounds.min).extend(r.bounds.max);
    }
    if (InterlineMode && !e.whole && SplitModes.has(ModeOfLine(id))) {          // a route squeezed into a lane of its own; a mode drawn as one keeps its tracks as they fan out
        e.whole = true; var area = [v.min.x - v.o.x, v.min.y - v.o.y, v.max.x - v.o.x, v.max.y - v.o.y], wide = LineWidthAt(w, v.z, id), was = DropCopies(e.rings, area, wide), now = MendBreaks(was, area, MEND_M * 256 * Math.pow(2, v.z) / (2 * Math.PI * 6378137)); e.rings = now.length < was.length ? DropCopies(now, area, wide) : now;
    }
    return e;
}

function LaneShapes(e, dx, dy) {          // a copy to draw from, moved to the map's own origin; a line's lists share their points
    var both = e.thin.length || e.stripes.length, seen = both && new Map();
    var at = function(q) { if (!both) return L.point(q.x + dx, q.y + dy); var c = seen.get(q); if (!c) seen.set(q, c = L.point(q.x + dx, q.y + dy)); return c; }, runs = function(t) { return {f: t.f, pts: t.pts.map(at)}; };
    return {rings: e.rings.map(function(r) { return r.map(at); }), thin: e.thin.map(runs), stripes: e.stripes.map(runs), bounds: e.bounds.isValid() ? L.bounds([e.bounds.min.x + dx, e.bounds.min.y + dy], [e.bounds.max.x + dx, e.bounds.max.y + dy]) : L.bounds([])};
}

function LanesShown(cv) {          // the lines drawn along their lanes, on one canvas or on all of them
    var out = []; (cv ? [cv] : Object.values(LMap._layers).filter(function(l) { return l instanceof L.Canvas; })).forEach(function(c) { for (var id in c._layers) if (c._layers[id]._project === GlowProject) out.push(c._layers[id]); });
    return out;
}

function LanesAhead(z, pb, then, fresh) {          // then: waited for, and done once they are ready
    LaneJobs.push({view: LaneView(z, pb, fresh), lines: LanesShown().map(function(l) { return [l._glowId, l.options.weight]; }), i: 0, then: then}); LaneNext();
}

function LaneNext() {
    if (_laneTimer || !LaneJobs.length) return;
    _laneTimer = true; if (LaneJobs[0].then || !window.requestIdleCallback) setTimeout(LaneWork, LaneJobs[0].then ? 0 : 30); else requestIdleCallback(LaneWork);
}

function LaneWork(rest) {
    _laneTimer = false; var J = LaneJobs[0]; if (!J) return;
    if (!J.then && MapMoving()) { _laneTimer = true; setTimeout(function() { _laneTimer = false; LaneNext(); }, 200); return; }
    var until = performance.now() + (J.then ? LANE_SLICE_MS[0] : Math.min(LANE_SLICE_MS[1], rest && rest.timeRemaining ? rest.timeRemaining() : LANE_SLICE_MS[1])), gone = !LaneViewFits(J.view);
    while (!gone && J.i < J.lines.length && performance.now() < until && LaneLine(J.view, J.lines[J.i][0], J.lines[J.i][1], until)) J.i++;
    if (gone || J.i >= J.lines.length) { LaneJobs = LaneJobs.filter(function(j) { return j !== J; }); if (J.then) J.then(); }
    LaneNext();
}

function LanesLand() {          // ready: drawn as they are to be
    if (!GlowLate || LMap._animatingZoom) return;          // (on its way somewhere else already: they land there)
    var dots = GlowLate.dots; RedrawGlowLines(); if (dots) RefreshStationDots();
}

function LanesRest() {          // at rest: what the next move is likely to need
    clearTimeout(_laneRest); _laneRest = setTimeout(function() {
        if (!GlowLayoutFits() || document.hidden || GlowMode || (Travel && Travel.locked)) return;          // (no fixed levels to be ready for in the Glow view, and aboard a train the view hardly zooms)
        if (GlowLate || LaneJobs.length || MapMoving()) { LanesRest(); return; }
        var z = LMap.getZoom(), pb = LMap.getPixelBounds(), s = pb.getSize(), v = LaneView(z, pb), c = LMap.getCenter();
        var round = function(z) { var a = LMap.project(c, z).subtract(s.divideBy(2)); return L.bounds(a, a.add(s)); };
        if (Math.abs(pb.min.x - v.pb.min.x) > LANE_OFF * s.x || Math.abs(pb.min.y - v.pb.min.y) > LANE_OFF * s.y) LanesAhead(z, pb, null, true);
        if (z < LMap.getMaxZoom()) LanesAhead(z + 1, round(z + 1)); if (z > LMap.getMinZoom()) LanesAhead(z - 1, round(z - 1));
    }, LANE_REST_MS);
}

var _canvasZoomEnd = L.Canvas.prototype._onZoomEnd;
L.Canvas.include({_onZoomEnd: function() {
    var shown = GlowLayoutFits() ? LanesShown(this) : [], me = this; this._late = null;
    if (shown.length && !_jumpShapes && shown.every(function(l) { return l._shapeAt; })) {
        var v = LaneView(LMap.getZoom(), LMap.getPixelBounds()), until = performance.now() + LANE_LAND_MS;
        if (!shown.every(function(l) { return LaneLine(v, l._glowId, l.options.weight, until); })) {
            ScaleLanes(this); GlowLate = GlowLate || {};
            LaneJobs = []; LanesAhead(v.z, LMap.getPixelBounds(), LanesLand); return;
        }
    }
    _canvasZoomEnd.call(me);
    if (GlowLate && !LaneJobs.some(function(j) { return j.then === LanesLand; })) LanesAhead(LMap.getZoom(), LMap.getPixelBounds(), LanesLand);          // an earlier zoom was still waiting to land: it does now, and its stops with it
}});

// Jumping to a view, Leaflet asks each line for its shape twice (as the zoom ends, then for the reset): the second time nothing has changed, and it keeps the first
var _jumpShapes = null, _resetView = L.Map.prototype._resetView;
L.Map.include({_resetView: function() { _jumpShapes = new Map(); try { return _resetView.apply(this, arguments); } finally { _jumpShapes = null; } }});

function GlowProject() {
    var parts = GlowLayout && GlowLayout.lines.get(this._glowId);
    if (_jumpShapes && parts) {
        var now = [this._map.getZoom(), this._map.getPixelOrigin(), this._map.getPixelBounds().min, InterlineMode, GlowMode, this.options.weight].join('|'), was = _jumpShapes.get(this); _jumpShapes.set(this, {now: now, layout: GlowLayout, lanes: LaneModes});
        if (was && was.now === now && was.layout === GlowLayout && was.lanes === LaneModes) return;
    }

    LinesDrawnVer++;
    if (!parts) return PlainProject.call(this);
    var z = this._map.getZoom(), o = this._map.getPixelOrigin(), v = LaneView(z, this._map.getPixelBounds()), r = LaneShapes(LaneLine(v, this._glowId, this.options.weight), v.o.x - o.x, v.o.y - o.y);
    this._shapeAt = {z: z, o: o, laid: z}; GlowDetail = v;
    this._rings = r.rings; this._thin = r.thin; this._stripes = r.stripes; this._ringsAt = this._map.getZoom() + '|' + InterlineMode + '|' + GlowLayout.routes;
    if (InterlineMode && z < LOCAL_FAR[0] && IsLocalRail(this._glowId)) {          // zoomed out: one width from end to end, over the lines beside it where a hub closes their lanes up (thinned there, a line would look thick at one end and thin at the other)
        this._thin = this._stripes = []; if (r.bounds.isValid() && r.bounds.min.distanceTo(r.bounds.max) < LOCAL_FAR[3]) this._rings = [];
    }
    if (this._bounds.isValid() && r.bounds.isValid()) { this._rawPxBounds = r.bounds; this._updateBounds(); }
}

// Lines that end at one station from opposite ways dead-end into each other there: each is drawn as far as the station's middle (where its marker is), not on along the platform beside those coming the other way.
// Only for drawing: the lines' own paths stay as traced. -> line id -> {coords, meet: [[x, y, side]]}, for the lines that change
var MEET_PAST_M = 60, MEET_SIDE_M = 12;
function LinesMeeting(reg) {
    var boxed = new Map(), boxes = function(pl) {          // the box (south, north, west, east) round every 64 steps of a path, so the ones nowhere near a station are passed over at once
        var B = boxed.get(pl); if (B) return B;
        B = new Float64Array(4 * Math.ceil((pl.length - 1) / 64)); boxed.set(pl, B);
        for (var h = 0; h < B.length; h += 4) { var i = h * 16, s = Infinity, n = -Infinity, w = Infinity, e = -Infinity; for (var j = i; j <= Math.min(pl.length - 1, i + 64); j++) { var q = pl[j]; if (q[0] < s) s = q[0]; if (q[0] > n) n = q[0]; if (q[1] < w) w = q[1]; if (q[1] > e) e = q[1]; } B[h] = s; B[h + 1] = n; B[h + 2] = w; B[h + 3] = e; }
        return B;
    };
    var byBase = {}, byId = {}, out = {}, m = 111320; reg.forEach(function(e) { byId[e.Id] = e; });
    Object.keys(Stations || {}).forEach(function(k) { var s = Stations[k], sp = s && s.Span; if (sp && sp.length > 1 && sp[0] && sp[sp.length - 1] && s.Location && StopLines(k).length) (byBase[StationGroupBase(k)] || (byBase[StationGroupBase(k)] = [])).push(k); });
    Object.keys(byBase).forEach(function(b) {
        var ks = byBase[b], o = Stations[ks[0]].Location, c = Math.cos(o[0] * Math.PI / 180), xy = function(q) { return [(q[1] - o[1]) * c * m, (q[0] - o[0]) * m]; };
        var seg = function(k) { var sp = Stations[k].Span, a = xy(sp[0]), z = xy(sp[sp.length - 1]), l = Math.hypot(z[0] - a[0], z[1] - a[1]); return {a: a, z: z, l: l, ux: (z[0] - a[0]) / (l || 1), uy: (z[1] - a[1]) / (l || 1)}; }, segs = ks.map(seg), top = segs.reduce(function(p, q) { return q.l > p.l ? q : p; });
        if (!top.l) return;
        var ux = top.ux, uy = top.uy, ids = new Set(), mid = 0, n = 0, lo = Infinity, hi = -Infinity, far = 0;
        segs.forEach(function(s, i) {          // the platforms running one way: those crossing over or under them are another matter
            if (Math.abs(s.ux * ux + s.uy * uy) < 0.94) return;
            StopLines(ks[i]).forEach(function(id) { ids.add(id); }); var q = xy(Stations[ks[i]].Location); mid += q[0] * ux + q[1] * uy; n++;
            [s.a, s.z].forEach(function(q) { var v = q[1] * ux - q[0] * uy; lo = Math.min(lo, v); hi = Math.max(hi, v); });
        });
        if (ids.size < 2) return;
        mid /= n; segs.forEach(function(s) { if (Math.abs(s.ux * ux + s.uy * uy) >= 0.94) [s.a, s.z].forEach(function(q) { far = Math.max(far, Math.abs(q[0] * ux + q[1] * uy - mid)); }); });
        far += MEET_PAST_M; lo -= MEET_SIDE_M; hi += MEET_SIDE_M;
        var at = function(q) { var p = xy(q); return {t: p[0] * ux + p[1] * uy - mid, v: p[1] * ux - p[0] * uy}; }, inside = function(p) { return Math.abs(p.t) <= far && p.v >= lo && p.v <= hi; };
        var R = Math.hypot(far + Math.abs(mid), Math.max(Math.abs(lo), Math.abs(hi))) / m, S0 = o[0] - R, N0 = o[0] + R, W0 = o[1] - R / c, E0 = o[1] + R / c;          // roughly round the station: most of a line is nowhere near it
        var by = function(a, b) { return !(a[0] < S0 && b[0] < S0 || a[0] > N0 && b[0] > N0 || a[1] < W0 && b[1] < W0 || a[1] > E0 && b[1] > E0); };
        var from = {};          // the lines that leave it one way only: 1 or -1
        ids.forEach(function(id) {
            var e = byId[id], cs = e && e.Geometry && e.Geometry.Coords; if (!cs || !cs.length || !Array.isArray(cs[0][0])) return;
            var ways = new Set(); cs = (out[id] || {coords: cs}).coords;
            cs.forEach(function(pl) {
                for (var i = 1, B = boxes(pl); i < pl.length; i++) {
                    if (i % 64 === 1) { var h = (i >> 6) * 4; if (B[h + 1] < S0 || B[h] > N0 || B[h + 3] < W0 || B[h + 2] > E0) { i += 63; continue; } }
                    if (!by(pl[i - 1], pl[i])) continue;
                    var p = at(pl[i - 1]), q = at(pl[i]), a = inside(p), b = inside(q);
                    if (a !== b) ways.add((a ? q : p).t > 0 ? 1 : -1);
                    else if (!a && p.t * q.t < 0 && Math.max(p.v, q.v) > lo && Math.min(p.v, q.v) < hi) { var f = p.t / (p.t - q.t), v = p.v + (q.v - p.v) * f; if (v >= lo && v <= hi) { ways.add(1); ways.add(-1); } }
                }
            });
            if (ways.size === 1) from[id] = Array.from(ways)[0];
        });
        var ends = Object.keys(from); if (!ends.some(function(id) { return from[id] > 0; }) || !ends.some(function(id) { return from[id] < 0; })) return;
        var P = L.CRS.EPSG3857.project(L.latLng(o[0] + (mid * uy) / m, o[1] + (mid * ux) / m / c));
        ends.forEach(function(id) {
            var way = from[id], was = out[id] || {coords: byId[id].Geometry.Coords, meet: []}, now = [];
            was.coords.forEach(function(pl) {
                for (var h = 0, B = boxes(pl); h < B.length && (B[h + 1] < S0 || B[h] > N0 || B[h + 3] < W0 || B[h + 2] > E0); h += 4);
                if (h >= B.length) { now.push(pl); return; }
                var part = [], last = null, off = false, put = function() { if (part.length > 1) now.push(part); };
                pl.forEach(function(q, i) {
                    if (!off && !(i && by(pl[i - 1], q)) && !(i + 1 < pl.length && by(q, pl[i + 1]))) { part.push(q); last = null; return; }
                    var p = at(q), gone = inside(p) && p.t * way < 0;
                    if (last && gone !== off) {          // where it passes the middle
                        var f = last.p.t / (last.p.t - p.t); f = f >= 0 && f <= 1 ? f : gone ? 0 : 1; var x = [last.q[0] + (q[0] - last.q[0]) * f, last.q[1] + (q[1] - last.q[1]) * f];
                        if (gone) part.push(x);
                        else { var e = part[part.length - 1]; if (!e || Math.hypot(e[0] - x[0], (e[1] - x[1]) * c) * m > 2) { put(); part = [x]; } }          // back out on the same track: it turns round here; on another, a stretch of its own
                    }

                    if (!gone) part.push(q);
                    off = gone; last = {p: p, q: q};
                });
                put();
            });
            if (now.length) out[id] = {coords: now, meet: was.meet.concat([[P.x, P.y, way]])};
        });
    });

    return out;
}

// The layout is worked out on a background thread, so the page never freezes: the lines show as they are meanwhile and take their clean shape when it is ready
var GlowWorker = null, GlowPending = null;
function GlowWorkerSource() {
    return ['var GLOW_REACH_M = ' + GLOW_REACH_M + ', GLOW_APART_M = ' + GLOW_APART_M + ', GLOW_EASE_M = ' + GLOW_EASE_M + ', GLOW_CROSS_M = ' + GLOW_CROSS_M + ', GLOW_FLIP_M = ' + GLOW_FLIP_M + ', GLOW_PART_M = ' + GLOW_PART_M + ', GLOW_LOOP_M = ' + GLOW_LOOP_M + ', GLOW_LOOP_TURN = ' + GLOW_LOOP_TURN + ', GLOW_FAR_M = ' + GLOW_FAR_M + ', SPREAD_M = ' + JSON.stringify(SPREAD_M) + ', GLOW_WAY_M = ' + GLOW_WAY_M + ', GLOW_WAY_COS = ' + GLOW_WAY_COS + ', GLOW_LEG_M = ' + GLOW_LEG_M + ', GLOW_BEND_COS = ' + GLOW_BEND_COS + ', GLOW_BEND_M = ' + JSON.stringify(GLOW_BEND_M) + ', ModesOrder = {}, LineDetail = "";',
        'function P(x, y) { return {x: x, y: y}; }',
        'var L = {latLng: function(a, b) { return {lat: a, lng: b}; }, CRS: {EPSG3857: {project: function(ll) { var d = Math.PI / 180, lat = Math.max(Math.min(85.0511287798, ll.lat), -85.0511287798), s = Math.sin(lat * d); return P(6378137 * ll.lng * d, 6378137 * Math.log((1 + s) / (1 - s)) / 2); }}}};',          // Web Mercator, as Leaflet projects it
        'var LANE_WORK = ' + JSON.stringify(LANE_WORK) + ';', BuildGlowLayout.toString(),
        'onmessage = function(e) { ModesOrder = e.data.modes; LineDetail = e.data.detail; var out = BuildGlowLayout(e.data.reg, e.data.plat, function(f) { postMessage({job: e.data.job, part: f}); }), parts = [], ix = new Map(), lines = [], bufs = [];',
        '  out.lines.forEach(function(ps, id) { lines.push([id, ps.map(function(p) { if (!p) return -1; if (!ix.has(p)) { ix.set(p, parts.length); var nb = new Float32Array(3 * p.nb.reduce(function(t, a) { return t + a.s.length; }, 0)), at = 0, q = {n: p.n, x: p.x, y: p.y, s: p.s, brk: p.brk, dx: p.dx, dy: p.dy, sx: p.sx, sy: p.sy, sg: p.sg, ro: p.ro, pin: p.pin, tw: p.tw, twp: p.twp, ix: p.ix, id: p.id, nbAll: nb, nb: p.nb.map(function(a) { var o = at; [a.s, a.r, a.al].forEach(function(v) { nb.set(v, at); at += v.length; }); return {m: a.m, w: a.w, k0: a.k0, o: o, n: a.s.length}; })}; parts.push(q); [q.x, q.y, q.s, q.brk, q.dx, q.dy, q.sx, q.sy, q.sg, q.ro, q.pin, q.tw, q.twp, nb].forEach(function(a) { bufs.push(a.buffer); }); } return ix.get(p); })]); });',
        '  postMessage({job: e.data.job, parts: parts, lines: lines}, bufs); };'].join('\n');
}

function GlowLayoutFits() { return !!GlowLayout && GlowLayout.reg === Registry && GlowLayout.detail === LineDetail && GlowLayout.routes === LaneKey(); }
function FlatPaths(c) {          // a line's paths as plain runs of numbers (lat, lng, lat, lng ...), quick to hand over to the background thread
    if (!c || !c.length) return [];
    return (Array.isArray(c[0][0]) ? c : [c]).map(function(pl) { var f = new Float64Array(2 * pl.length); for (var i = 0; i < pl.length; i++) { f[2 * i] = pl[i][0]; f[2 * i + 1] = pl[i][1]; } return f; });
}

function JoinLanes(parts, lines) {          // a layout's parts as sent between threads (or kept), put back together: line id -> its parts
    var all = []; parts.forEach(function(q) { all[q.ix] = q; q.all = all; q.nb.forEach(function(a) { var v = function(i) { return q.nbAll.subarray(a.o + i * a.n, a.o + (i + 1) * a.n); }; a.s = v(0); a.r = v(1); a.al = v(2); }); });          // each line's neighbours come packed in one buffer: views onto it
    return new Map(lines.map(function(l) { return [l[0], l[1].map(function(i) { return i < 0 ? null : parts[i]; })]; }));
}

// The opening lanes kept in the browser between visits (its own database, packed), found again by the build they were worked out in (PageBuild, a print of the whole page) and the view, so a new build never gets old lanes. Whatever goes wrong here, they are worked out afresh
var LANES_KEEP_MS = 6000, LANES_FIND_MS = 2500, LANES_ROOM = 5e8;          // kept so long after they are drawn; given up on after this wait; only with this much room free (bytes)
var LANE_FIELDS = {x: Float64Array, y: Float64Array, s: Float64Array, brk: Uint8Array, dx: Float32Array, dy: Float32Array, sx: Float32Array, sy: Float32Array, sg: Float32Array, ro: Float32Array, pin: Float32Array, tw: Int32Array, twp: Int32Array, nbAll: Float32Array};
var LANE_RAW = {x: 1, y: 1, s: 1};          // kept as they are: packing hardly shrinks them, and unpacking them is most of the wait
function LanesKeepable() { return typeof indexedDB !== 'undefined' && typeof CompressionStream !== 'undefined' && typeof Worker !== 'undefined' && !!Blob.prototype.stream; }
function LanesStore(mode, fn) {          // one step on the database: fn is given its only table, and returns the request whose answer is wanted
    return new Promise(function(yes, no) {
        var open = indexedDB.open('lanes', 1);
        open.onupgradeneeded = function() { open.result.createObjectStore('lanes'); };
        open.onerror = open.onblocked = function() { no(open.error); };
        open.onsuccess = function() {
            var db = open.result, tx = db.transaction('lanes', mode), req = fn(tx.objectStore('lanes'));
            tx.oncomplete = function() { db.close(); yes(req && req.result); }; tx.onerror = tx.onabort = function() { db.close(); no(tx.error); };
        };
    });
}

function KeptLanes(key) {          // -> the lanes kept under this print, or null
    var late = new Promise(function(yes) { setTimeout(yes, LANES_FIND_MS, null); });
    var find = LanesStore('readonly', function(st) { return st.get(key); }).then(function(rec) {
        if (!rec) return null;
        var names = Object.keys(LANE_FIELDS), left = names.length;
        return Promise.all(names.map(function(f) { return (LANE_RAW[f] ? rec.data[f].arrayBuffer() : new Response(rec.data[f].stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer()).then(function(buf) { ShowLanesProgress(1 - --left / names.length); return new LANE_FIELDS[f](buf); }); })).then(function(got) {
            var at = names.map(function() { return 0; });
            var parts = rec.parts.map(function(p) { var q = {n: p.n, ix: p.ix, id: p.id, nb: p.nb}; names.forEach(function(f, i) { var len = p.has[i]; q[f] = len < 0 ? null : got[i].subarray(at[i], at[i] += len); }); return q; });
            if (got.some(function(v, i) { return at[i] !== v.length; })) return null;          // not all there
            return JoinLanes(parts, rec.lines);
        });
    }).catch(function() { return null; });
    var hit = LanesStore('readonly', function(st) { return st.getKey(key); }).catch(function() { return null; });
    return Promise.race([hit, late]).then(function(there) { return there ? find : null; });
}

function WhenIdle() { return new Promise(function(yes) { if (window.requestIdleCallback) requestIdleCallback(function() { yes(); }, {timeout: 4000}); else setTimeout(yes, 200); }); }
function KeepLanes(key, lines) {          // packed a field at a time off the main thread, and put in place of whatever was kept before
    var parts = [], ix = new Map(), names = Object.keys(LANE_FIELDS), data = {}, meta;
    var list = Array.from(lines, function(l) { return [l[0], l[1].map(function(p) { if (!p) return -1; if (!ix.has(p)) { ix.set(p, parts.length); parts.push(p); } return ix.get(p); })]; });
    var room = navigator.storage && navigator.storage.estimate ? navigator.storage.estimate().then(function(e) { return !(e.quota - e.usage < LANES_ROOM); }) : Promise.resolve(true);
    return room.then(function(ok) {
        if (!ok) return;
        meta = parts.map(function(p) { return {n: p.n, ix: p.ix, id: p.id, nb: p.nb.map(function(a) { return {m: a.m, w: a.w, k0: a.k0, o: a.o, n: a.n}; }), has: names.map(function(f) { return p[f] ? p[f].length : -1; })}; });
        return names.reduce(function(before, f) {
            return before.then(WhenIdle).then(function() { var all = new Blob(parts.map(function(p) { return p[f]; }).filter(Boolean)); return LANE_RAW[f] ? all : new Response(all.stream().pipeThrough(new CompressionStream('deflate-raw'))).blob(); }).then(function(blob) { data[f] = blob; });
        }, Promise.resolve()).then(function() { return LanesStore('readwrite', function(st) { st.clear(); return st.put({parts: meta, lines: list, data: data}, key); }); });
    }).catch(function() {});          // no room, or not allowed: nothing kept
}

function RequestGlowLayout() {
    TakeSplit();          // the lines themselves changed while new lanes were on their way: laid out again, for both at once
    var reg = Registry, detail = LineDetail, routes = LaneKey();
    if (GlowPending && GlowPending.reg === reg && GlowPending.detail === detail && GlowPending.routes === routes) return;
    var kept = GlowLayoutsKept.find(function(l) { return l.reg === reg && l.detail === detail && l.routes === routes; });          // laid out before (switching back and forth between views): used again at once
    if (kept) { GlowPending = null; GlowLayout = kept; ApplyGlowGeometry(); ScheduleStationDots(); return; }
    var order = {}; Object.keys(ModesOrder || {}).forEach(function(m, i) { order[m] = i; });
    var meeting = detail === 'detailed' ? LinesMeeting(reg) : {};
    var lanes = reg.map(function(e, i) { var split = SplitRoute(e), M = meeting[e.Id]; return {Meet: M && M.meet, Id: e.Id, Kin: LANE_TOGETHER[e.ModeId] ? e.ModeId + '|' + e.Operator : null, Thin: YieldsLane(e.Id), ModeId: split ? e.Id : e.ModeId, Rank: routes ? (order[e.ModeId] || 0) * 100000 + (split ? i + 1 : 0) : null, Weight: e.Weight, Paths: FlatPaths(M ? M.coords : e.Geometry && e.Geometry.Coords), Stops: GlowStops(e)}; });          // the lanes are kept by mode, or by line for a mode broken out (ranked by mode, then as listed)
    var job = {reg: reg, detail: detail, routes: routes, id: (GlowPending ? GlowPending.id : 0) + 1}, done = function(layout) {
        if (!MapLoadingState.dataLoaded) { setTimeout(done, 30, layout); return; }          // the page is still being set up
        if (GlowPending !== job) return;          // a newer set of lines was asked for meanwhile
        GlowPending = null; TakeSplit(); GlowLayout = layout; layout.reg = reg; layout.routes = routes;
        GlowLayoutsKept = [layout].concat(GlowLayoutsKept.filter(function(l) { return l.reg !== reg || l.detail !== detail || l.routes !== routes; })).slice(0, GLOW_LAYOUTS_KEPT);
        ApplyGlowGeometry(); ScheduleStationDots();          // stops and platforms move onto the lines as now drawn
        setTimeout(MarkLanesLaid, 200);          // (once those are drawn too)
    };

    GlowPending = job;
    var plat = [];          // every platform's track, as [lat, lng, lat, lng]
    Object.keys(Stations || {}).forEach(function(k) { var sp = Stations[k] && Stations[k].Span; if (sp && sp.length === 2 && sp[0] && sp[1]) plat.push([sp[0][0], sp[0][1], sp[1][0], sp[1][1]]); });
    if (MapLoadingState.lanesLaid || !LanesKeepable()) { LayLanes(job, lanes, plat, done); return; }
    var key = [PageBuild, detail, CurrentMapMode, routes].join('/');          // the lanes the page opens with are kept in the browser: a second visit has them at once
    KeptLanes(key).then(function(got) {
        if (GlowPending !== job) return;
        if (got) { done({reg: reg, detail: detail, lines: got}); return; }
        LayLanes(job, lanes, plat, function(layout) { done(layout); if (GlowLayout === layout) setTimeout(function() { KeepLanes(key, layout.lines); }, LANES_KEEP_MS); });
    });
}

function LayLanes(job, lanes, plat, done) {          // worked out in the background; done is given the layout
    var reg = job.reg, detail = job.detail;
    if (GlowWorker) { GlowWorker.terminate(); GlowWorker = null; }          // still on lanes no longer wanted
    try { if (GlowWorker !== false) { var code = URL.createObjectURL(new Blob([GlowWorkerSource()], {type: 'text/javascript'})); GlowWorker = new Worker(code); setTimeout(function() { URL.revokeObjectURL(code); }, 10000); } }
    catch (e) { GlowWorker = false; }
    if (!GlowWorker) { setTimeout(function() { done(BuildGlowLayout(lanes, plat)); }, 0); return; }          // no background threads here: worked out on the page instead
    GlowWorker.onmessage = function(e) {
        if (e.data.job !== job.id) return;
        if (e.data.part) { ShowLanesProgress(e.data.part); return; }
        GlowWorker.terminate(); GlowWorker = null;          // and with it all the memory it worked in, which a phone cannot spare
        done({reg: reg, detail: detail, lines: JoinLanes(e.data.parts, e.data.lines)});
    };

    GlowWorker.onerror = function(ev) { ev.preventDefault(); GlowWorker = false; done(BuildGlowLayout(lanes, plat)); };
    GlowWorker.postMessage({job: job.id, detail: detail, plat: plat, modes: Object.keys(ModesOrder || {}).reduce(function(o, m) { o[m] = 1; return o; }, {}),
        reg: lanes});
}

function ApplyGlowGeometry() {
    if (!LMap) return;
    if (!GlowLayoutFits()) { RequestGlowLayout(); return; }
    var fresh = ApplyGlowGeometry.drawn !== GlowLayout;          // a new layout reshapes the lines already drawn too, as it moves their stops
    var pb = LMap.getPixelBounds(), D = GlowDetail;
    if (!GlowLate && D && D.z === LMap.getZoom() && (pb.min.x < D.min.x || pb.min.y < D.min.y || pb.max.x > D.max.x || pb.max.y > D.max.y) && !LaneJobs.some(function(j) { return j.then; })) LanesAhead(LMap.getZoom(), pb, function() { if (!GlowLate && !LMap._animatingZoom) RedrawGlowLines(); });          // moved beyond the area drawn in full
    GlowLayout.lines.forEach(function(parts, id) { var Ly = LineLayers[id]; if (Ly && Ly._project !== GlowProject) { Ly._glowId = id; Ly._project = GlowProject; fresh = true; } });
    ApplyGlowGeometry.drawn = GlowLayout;
    if (fresh) RedrawGlowLines();
    LanesRest();
}

function ScheduleGlowGeometry() { clearTimeout(_glowApplyT); _glowApplyT = setTimeout(ApplyGlowGeometry, 30); }

// Mid-zoom: every line as last laid out, only moved and scaled to where the map is now. Laying the lanes out again takes a fifth of a second for the whole network, far too long to do over and over while scrolling
var _scaleRun = 0, LATE_GROW = 3;
function ScaleGlowLines() { Object.values(LMap._layers).forEach(function(l) { if (!(l instanceof L.Canvas)) return; ScaleLanes(l); l._update(); l._updateTransform(l._center, l._zoom); }); }
function ScaleLanes(l) {
        var z = LMap.getZoom(), o = LMap.getPixelOrigin(), laid = null;
        for (var id in l._layers) {
            var Ly = l._layers[id], at = Ly._shapeAt; if (!at || Ly._project !== GlowProject) { Ly._project(); continue; }
            var k = Math.pow(2, z - at.z), dx = at.o.x * k - o.x, dy = at.o.y * k - o.y, run = ++_scaleRun;
            var move = function(q) { if (q._run === run) return; q._run = run; q.x = q.x * k + dx; q.y = q.y * k + dy; };          // in place, once each: a line's lists share their points
            Ly._rings.forEach(function(r) { r.forEach(move); });
            [Ly._thin, Ly._stripes].forEach(function(ts) { (ts || []).forEach(function(t) { t.pts.forEach(move); }); });
            Ly._shapeAt = {z: z, o: o, laid: laid = at.laid}; Ly._ringsAt = null;
            var b = Ly._rawPxBounds; if (b && b.isValid()) { Ly._rawPxBounds = L.bounds([b.min.x * k + dx, b.min.y * k + dy], [b.max.x * k + dx, b.max.y * k + dy]); Ly._updateBounds(); }
        }

        l._late = InterlineMode && laid !== null ? {z: laid, k: Math.min(LATE_GROW, Math.pow(2, z - laid))} : null;          // the strokes grow with the lanes, so a bundle keeps its shape, up to so many times: thrown in by several levels at once, they would fill the screen
}

function RedrawGlowLines() {          // every line canvas projects its lines at this zoom first, then draws them; a plain reset would draw the last zoom's shapes
    GlowLate = null;
    Object.values(LMap._layers).forEach(function(l) {
        if (!(l instanceof L.Canvas)) return; l._late = null;
        for (var id in l._layers) l._layers[id]._project();
        l._update(); l._updateTransform(l._center, l._zoom);
    });

    ScheduleLineBadges();
}
