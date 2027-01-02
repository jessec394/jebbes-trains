// Places and projects on the map: their tiles, names and popups

var DEST_CATEGORY_CONFIG = {
    Projects: {label: 'Projects', icon: '<path d="M6 2v20h2v-7.1l8.5-2.15c.97-.25.97-1.62 0-1.87L8 8.73V2z" fill="white"/>', bg: '#2563eb', border: '#1d4ed8'},
    "Airports": {
        icon: '<path transform="rotate(45 12 12)" d="M21.5 15v-1.5l-8-5V4a1.5 1.5 0 0 0-3 0v4.5l-8 5V15l8-2.5V18l-2 1.5V21l3.5-1 3.5 1v-1.5L13.5 18v-5.5z" fill="white"/>',
        bg: "#0369a1", border: "#0c4a6e", label: "Airport"
    },
    "Campuses": {
        icon: '<path d="M12 4 1.5 9 12 14l8.5-4.05V16H22V9z" fill="white"/><path d="M6 12.2v3.3c0 1.7 2.7 3 6 3s6-1.3 6-3v-3.3l-6 2.9z" fill="white"/>',
        bg: "#7c3aed", border: "#4c1d95", label: "Campus"
    },
    "Venues": {
        icon: '<ellipse cx="12" cy="8.6" rx="8.2" ry="3.1" fill="none" stroke="white" stroke-width="1.8"/><path d="M3.8 8.8v5.6c0 1.9 3.7 3.4 8.2 3.4s8.2-1.5 8.2-3.4V8.8c0 1.9-3.7 3.4-8.2 3.4s-8.2-1.5-8.2-3.4z" fill="white"/>',
        bg: "#b45309", border: "#78350f", label: "Venue"
    }
};

var DEST_CATEGORY_FALLBACK = {icon: '<circle cx="12" cy="12" r="3" fill="white"/>', bg: "#374151", border: "#111827"};
var DEST_CATEGORY_KEYWORDS = [
    [/airport/i, "Airports"],
    [/univer|college|campus|institute/i, "Campuses"],
    [/venue|stadium|arena|park\b/i, "Venues"]
];

function GetDestCategoryConfig(cat) {
    if (DEST_CATEGORY_CONFIG[cat]) return DEST_CATEGORY_CONFIG[cat];
    var match = DEST_CATEGORY_KEYWORDS.find(function(k) { return k[0].test(cat); });
    var base = match ? DEST_CATEGORY_CONFIG[match[1]] : DEST_CATEGORY_FALLBACK;
    return Object.assign({label: cat}, base);
}

var DestinationsHidden = true;
var ProjectsHidden = true;
var StationDotsHidden = false;

var MARKER_SIZE_PERCENT = 9;
var MARKER_SIZE_MIN_PX = 28;
var MARKER_SIZE_MIN_ZOOM = 9;
var MARKER_SIZE_MAX_ZOOM = 14;
var MARKER_SELECTED_SCALE = 1.25;
var MARKER_BADGE_RATIO = 0.16;
var MARKER_LABEL_MIN_SIZE = 70;
var MARKER_BADGE_MIN_SIZE = 46;
var MARKER_IMAGE_MIN_SIZE = 64;

function GetMarkerMaxSize() {
    var size = LMap ? LMap.getSize() : {x: window.innerWidth, y: window.innerHeight};          // (the map's own record of it: asking the page would have it laid out anew for every marker)
    return Math.round(Math.max(size.x, size.y, 1) * MARKER_SIZE_PERCENT / 100);
}

function GetMarkerBaseSize() {
    var maxSize = GetMarkerMaxSize();
    var zoom = LMap ? LMap.getZoom() : MARKER_SIZE_MAX_ZOOM;
    var t = (zoom - MARKER_SIZE_MIN_ZOOM) / (MARKER_SIZE_MAX_ZOOM - MARKER_SIZE_MIN_ZOOM);
    t = Math.max(0, Math.min(1, t));
    return Math.round(MARKER_SIZE_MIN_PX + t * (maxSize - MARKER_SIZE_MIN_PX));
}

// Every kind of place that stands as a tile: the destinations, and the projects too small for their circle at this zoom
var ProjectPlaces = [], PROJECT_KIND = 'Projects';
function ForEachPlace(fn) { ForEachDestinationMarker(fn); ProjectPlaces.forEach(function(l) { fn(l.cat, l.name, l); }); }

function ForEachDestinationMarker(fn) {
    Object.keys(DestinationMarkers).forEach(function(cat) {
        Object.keys(DestinationMarkers[cat]).forEach(function(name) { fn(cat, name, DestinationMarkers[cat][name]); });
    });
}

// Sets a marker's icon unless it would look the same as the one it has
function SetMarkerIcon(layers, key, make) {
    if (layers.iconKey === key) return;
    layers.iconKey = key;
    layers.marker.setIcon(make());
}

function RefreshAllMarkerSizes() {
    Object.keys(InfoMarkers).forEach(function(key) {
        var layers = InfoMarkers[key], info = InfoPoints[key];
        SetMarkerIcon(layers, GetProjectIconSize(info) + (layers.selected ? 'S' : ''), function() { return MakeProjectMarkerIcon(key, info, layers.selected); });
    });

    ArrangePlaces();
}

function EscapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');          // safe between tags and inside a quoted attribute
}

// Places: small tiles sitting on their spots; those that would overlap stand as one tile holding an icon for each kind (numbered when there are several of that kind), opened by zooming in on them. Names come with the stations' (web/tools.js)
var PLACE_PX = 26, PLACE_PX_PICKED = 36, PLACE_APART_ZOOM = 16, PLACE_NAME_ZOOM = 12;
var PLACE_FAR = [[6, 15, 74, 27], [8, 16, 80, 34], [9, 17, 84, 44], [10, 18, 72, 44], [11, 19, 58, 42], [12, 21, 42, 36]];          // zoomed out: [up to this zoom, tile size, how near on screen places join into one, the same with a single kind of place showing], so few stand on the map at once
var _placeKinds = {ver: -1, n: 0};
function PlaceKindsOn() { if (_placeKinds.ver !== _placesVer) _placeKinds = {ver: _placesVer, n: CountPlaceKinds()}; return _placeKinds.n; }
function CountPlaceKinds() { return Object.keys(DestinationMarkers).filter(function(c) { return Object.keys(DestinationMarkers[c]).some(function(n) { return DestinationMarkers[c][n].on; }); }).length + (ProjectPlaces.some(function(l) { return l.on; }) ? 1 : 0); }
function PlaceLook() { var z = LMap.getZoom(), f = PLACE_FAR.find(function(r) { return z <= r[0]; }); if (f) return {px: f[1], join: PlaceKindsOn() > 1 ? f[2] : f[3]};
    return {px: PLACE_PX, join: PLACE_PX + 4}; }

// A photo at the size it is shown (Wikimedia's originals run to many megabytes: its small version is asked for instead), or null
function SmallPhoto(url, px) {
    var m = /^(https:\/\/upload\.wikimedia\.org\/wikipedia\/[a-z]+)\/(\w\/\w\w)\/([^\/?#]+\.(?:jpe?g|png|webp))(?:[?#]|$)/i.exec(url);
    return /^(https?:|data:)/.test(url) ? {src: m ? m[1] + '/thumb/' + m[2] + '/' + m[3] + '/' + px + 'px-' + m[3] : url, full: m ? url : ''} : null;
}

// A card opens with its picture already in it: show(src) is called once that is ready to paint (at once, if it was had before), or show('') where there is none, or it is this slow in coming
var PHOTO_WAIT_MS = 1500, PHOTOS_KEPT = 60, _photos = new Map();
function PhotoOf(ph) {          // asked for once; kept a while, so that it is there when asked for again
    var p = _photos.get(ph.src); if (p) { _photos.delete(ph.src); _photos.set(ph.src, p); return p; }
    p = {src: '', done: false, want: [], im: new Image()}; _photos.set(ph.src, p); if (_photos.size > PHOTOS_KEPT) _photos.delete(_photos.keys().next().value);
    var end = function(src) { if (p.done) return; p.src = src; p.done = true; if (!src) _photos.delete(ph.src); p.want.splice(0).forEach(function(f) { f(src); }); };
    var load = function(src, next) { p.im.onerror = next; p.im.onload = function() { var ok = function() { end(src); }; p.im.decode().then(ok, ok); }; p.im.src = src; };
    p.im.referrerPolicy = 'no-referrer'; load(ph.src, function() { if (ph.full) load(ph.full, function() { end(''); }); else end(''); });
    return p;
}

function WithPhoto(ph, show) {
    if (!ph) { show(''); return; }
    var p = PhotoOf(ph), said = false, once = function(src) { if (!said) { said = true; show(src); } };
    if (p.done) once(p.src); else { p.want.push(once); setTimeout(once, PHOTO_WAIT_MS, ''); }
}

var _placeIcons = null, PLACE_ICON_PX = 72;
function PlaceIconClass(c) {          // a kind's icon as a picture in the style sheet, made once: a hundred tiles of it are quicker to put up than as many drawings
    if (!_placeIcons) { _placeIcons = new Map(); _placeIcons.sheet = document.head.appendChild(document.createElement('style')).sheet; }
    var name = _placeIcons.get(c.icon);
    if (!name) {
        _placeIcons.set(c.icon, name = 'PlaceIcon' + _placeIcons.size);
        var url = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="' + PLACE_ICON_PX + '" height="' + PLACE_ICON_PX + '" viewBox="0 0 24 24">' + c.icon + '</svg>'), sheet = _placeIcons.sheet, img = new Image();
        var rule = sheet.cssRules[sheet.insertRule('.PlaceMark .' + name + ' { background-image: url("' + url + '"); }')];
        img.onload = function() {          // then as plain pixels: a drawing is drawn anew on every tile at every step of a zoom
            var cv = document.createElement('canvas'); cv.width = cv.height = PLACE_ICON_PX; cv.getContext('2d').drawImage(img, 0, 0, PLACE_ICON_PX, PLACE_ICON_PX);
            try { rule.style.backgroundImage = 'url("' + cv.toDataURL() + '")'; } catch (e) {}          // (not allowed to: the drawing stays)
        };
        img.src = url;
    }

    return name;
}

var PLACE_KINDS = 3;          // icons on one tile at most: any further kinds are a plain "+ how many"
function PlaceTile(kinds) {          // kinds: [[category, how many], ...], the commonest first -> its width and what is on it
    var S = PlaceLook().px, W = 0, wide = function(t) { return 4 + 7 * t.length; }, html = kinds.slice(0, PLACE_KINDS).map(function(k) {
        var c = GetDestCategoryConfig(k[0]); W += S + (k[1] > 1 ? wide(String(k[1])) : 0);
        return '<i style="--c:' + c.bg + '"><u class="' + PlaceIconClass(c) + '"></u>' + (k[1] > 1 ? '<b>' + k[1] + '</b>' : '') + '</i>';
    }).join(''), rest = kinds.slice(PLACE_KINDS).reduce(function(a, k) { return a + k[1]; }, 0);
    if (rest) { W += wide('+' + rest) + 4; html += '<i class="rest"><b>+' + rest + '</b></i>'; }
    return {w: W, html: html};
}

function PlaceHtml(l, kinds, x, y) {          // one tile, its middle at x, y in the box they all stand in
    var t = PlaceTile(kinds), S = l.selected ? PLACE_PX_PICKED : PlaceLook().px, W = l.selected ? S : t.w;
    return '<div class="PlaceMark' + (l.selected ? ' selected' : '') + '" role="button" tabindex="0" aria-label="' + EscapeHtml(l.group ? l.group.length + ' places' : l.name) + '" style="--c:' + GetDestCategoryConfig(kinds[0][0]).bg +
        ';left:' + Math.round(x - W / 2) + 'px;top:' + Math.round(y - S / 2) + 'px;width:' + W + 'px;height:' + S + 'px">' + t.html + '</div>';
}

// A place's name is part of its tile: always just right of it, whatever moves. One is left out only where it would run into another place's tile or name (never the picked one's)
var PLACE_LABEL_GAP = 3;
function PlaceLabels(groups, z, base) {          // -> [html, ...] (.of: whose each is); sets each place's label: [left, top, right, bottom] from its spot, or null
    var boxes = groups.map(function(g) { var l = g.all[0], x = g.mid.x - base.x, y = g.mid.y - base.y; return [x - l.r, y - PLACE_PX / 2, x + l.r, y + PLACE_PX / 2, l]; }), out = [];
    groups.forEach(function(g) { g.all[0].label = null; }); PlaceLabels.of = [];
    if (z < PLACE_NAME_ZOOM) return out;
    boxes.slice().sort(function(a, b) { return b[4].selected - a[4].selected; }).forEach(function(t) {
        var l = t[4], h = PLACE_NAME_LOOK.h; if (l.group) return;
        var x = t[2] + PLACE_LABEL_GAP, y = (t[1] + t[3] - h) / 2, b = [x, y, x + NameWidth(l.name, PLACE_NAME_LOOK), y + h, l];
        if (!l.selected && boxes.some(function(o) { return o[4] !== l && b[0] < o[2] && o[0] < b[2] && b[1] < o[3] && o[1] < b[3]; })) return;
        boxes.push(b); var r = l.r + PLACE_LABEL_GAP; l.label = [r, -h / 2, r + b[2] - b[0], h / 2];
        PlaceLabels.of.push(l); out.push('<div class="StationName PlaceName Over" style="left:' + Math.round(x) + 'px;top:' + Math.round(y) + 'px;height:' + h + 'px;font-size:' + PLACE_NAME_LOOK.px + 'px;font-weight:' + PLACE_NAME_LOOK.wt + ';--c:' + GetDestCategoryConfig(l.cat).border + '"><span>' + EscapeHtml(l.name) + '</span></div>');
    });
    return out;
}

function BuildDestinationMarker(cat, name, dest) {
    return {cat: cat, name: name, dest: dest, ll: [dest.Location[0], dest.Location[1]], selected: false, on: false, group: null, r: 12};
}

// All the places' tiles stand in one box, written in one go and moved with the map as one (a marker each, every one a layer of its own to the browser, held up the map)
var _placeBox = null, _placeTip = null, _placeWant = null;
function PlaceBox() {
    if (_placeBox) return _placeBox;
    var el = L.DomUtil.create('div', 'PlaceBox leaflet-zoom-animated', LMap.getPane('placePane')), box = _placeBox = {el: el, html: '', leads: [], named: [], z: null, base: null, ll: null}, over = null, asked = null;
    var cool = function() { NotWanted(asked); HidePlaceTip(); Array.prototype.forEach.call(el.querySelectorAll('.PlaceMark.hot'), function(m) { m.classList.remove('hot'); }); };
    var hit = function(e) { var m = e.target.closest('.PlaceMark, .PlaceName'); return m ? box.leads.concat(box.named)[Array.prototype.indexOf.call(el.children, m)] : null; };          // the tile or its name, all the same
    var open = function(e) {
        var l = hit(e); if (!l) return;
        L.DomEvent.stopPropagation(e); if (e.type === 'click' && LMap.dragging && LMap.dragging.moved()) return;          // the end of a drag that began on it
        HidePlaceTip(); over = null;
        if (l.group) LMap.flyToBounds(L.latLngBounds(l.group.map(function(m) { return m.ll; })), Object.assign(LineFitPadding(), {maxZoom: PLACE_APART_ZOOM, duration: 0.6}));
        else if (l.cat === PROJECT_KIND) ShowInfoPopup(l.name);
        else ShowDestinationPopup(l.cat, l.name);
    };
    el.addEventListener('click', open);
    el.addEventListener('keydown', function(e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(e); } });
    el.addEventListener('mouseover', function(e) {
        var l = hit(e); if (l === over) return;
        over = l; cool();
        if (l) asked = WhenStill(function() { var i = box.leads.indexOf(l); if (i === -1) return; ShowPlaceTip(l); el.children[i].classList.add('hot'); });
    });
    el.addEventListener('mouseleave', function() { over = null; cool(); });
    LMap.on('zoom viewreset', function() { FitPlaceBox(LMap.getZoom(), LMap.getCenter()); });
    LMap.on('zoomanim', function(e) { HidePlaceTip(); FitPlaceBox(e.zoom, e.center); });
    return box;
}

function FitPlaceBox(z, center) {          // the box where the map is, or is going: between zooms it grows and shrinks with the lines
    if (_placeBox && _placeBox.ll) L.DomUtil.setTransform(_placeBox.el, LMap._latLngToNewLayerPoint(_placeBox.ll, z, center).round(), LMap.getZoomScale(z, _placeBox.z));
}

function HidePlaceTip() { _placeWant = null; if (_placeTip) { LMap.removeLayer(_placeTip); _placeTip = null; } }

function PlaceTipHtml(l, photo) {
    if (!l.group) return PlaceCard(l.cat, l.name, l.dest, photo);
    var all = l.group.slice().sort(function(a, b) { return a.cat.localeCompare(b.cat) || a.name.localeCompare(b.name); }), n = all.length > 7 ? 6 : all.length;          // kind by kind
    return '<div class="PlaceGroup">' + all.slice(0, n).map(function(m) { var c = GetDestCategoryConfig(m.cat); return '<div><i style="background:' + c.bg + '"><svg viewBox="0 0 24 24" aria-hidden="true">' + c.icon + '</svg></i><b>' + EscapeHtml(m.name) + '</b></div>'; }).join('') + (all.length > n ? '<small>and ' + (all.length - n) + ' more</small>' : '') + '</div>';
}

function PlacePhoto(cat, dest) { var file = DestImageFile(dest) || ''; return SmallPhoto(file, 500) || (cat === PROJECT_KIND && file ? {src: ImageAttrs(PROJECT_IMAGE_BASE, file).src, full: ''} : null); }
function PlaceCard(cat, name, dest, photo) {          // what hovering a place shows: its picture (ready to paint: WithPhoto), name and kind
    return '<div class="PlaceCard' + (photo ? '' : ' plain') + '">' + (photo ? '<img src="' + EscapeHtml(photo) + '" alt="" decoding="sync" referrerpolicy="no-referrer">' : '') + '<b>' + EscapeHtml(name) + '</b><small>' + EscapeHtml(cat === PROJECT_KIND ? dest.Type || 'Proposal' : GetDestCategoryConfig(cat).label) + '</small></div>';
}

// The small version could not be had: the original; not that either: the card goes without
function PlacePhotoFailed(img) { var full = img.dataset.full; if (full) { img.dataset.full = ''; img.src = full; } else { img.parentNode.classList.add('plain'); img.remove(); } }

function ShowPlaceTip(l) { _placeWant = l; WithPhoto(l.group ? null : PlacePhoto(l.cat, l.dest), function(photo) { if (_placeWant === l && !_placeTip) OpenPlaceTip(l, photo); }); }
function OpenPlaceTip(l, photo) { ClearLineHover();          // nothing under it answers to the pointer too. Above the place (or below, where there is more room), or beside it near the sidebar or the edge
    var p = LMap.latLngToContainerPoint(l.spot), W = LMap.getSize().x, side = document.getElementById('Sidebar'), left = IsPhone() || !side || document.body.classList.contains('side-collapsed') ? 0 : side.getBoundingClientRect().right;
    var x = p.x, r = PLACE_PX / 2 + 6, card = !l.group, dir = card && x - 155 < left ? 'right' : card && x + 155 > W ? 'left' : 'top';
    var offset = L.point(dir === 'right' ? r : dir === 'left' ? -r : 0, dir === 'top' ? -r : 0);
    _placeTip = L.tooltip({direction: dir, aside: dir !== 'top', className: 'PlaceTip', offset: offset, above: offset, pane: 'hoverTooltipPane'}).setContent(PlaceTipHtml(l, photo)).setLatLng(l.spot).addTo(LMap);
}

// Which places stand alone and which as a group. Each stands exactly where it is, over any line or station there: only other places make it move (into one tile with them)
// Grouped once per zoom and set of places shown; only those in and around the view are on the map
var PLACE_VIEW_PAD = 0.35, _placeGroups = null, _placesOn = new Set(), _placesVer = 0;
function ArrangePlaces() {
    if (!LMap) return;
    var z = LMap.getZoom(), look = PlaceLook(), at = function(ll) { return LMap.project(ll, z); }, key = [z, look.join, _placesVer].join('|');
    if (!_placeGroups || _placeGroups.key !== key) { _placeGroups = GroupPlaces(z, look.join, at); _placeGroups.key = key; }
    var o = LMap.getPixelBounds(), size = LMap.getSize(), px = size.x * PLACE_VIEW_PAD, py = size.y * PLACE_VIEW_PAD, now = new Set();
    var near = _placeGroups.filter(function(g) { return g.all[0].selected || (g.mid.x > o.min.x - px && g.mid.x < o.max.x + px && g.mid.y > o.min.y - py && g.mid.y < o.max.y + py); });
    near.forEach(function(g) {
        var lead = g.all[0], many = g.all.length > 1, kinds = g.kinds;
        lead.r = lead.selected ? PLACE_PX_PICKED / 2 : many ? Math.max(17, PlaceTile(kinds).w / 2) : PLACE_PX / 2;          // r: how far it reaches, kept clear by names and line tags
        lead.spot = g.ll;
        now.add(lead);
    });

    _placesOn = now; DrawPlaces(near, z);
}

function DrawPlaces(groups, z) {
    if (!groups.length && !_placeBox) return;
    var box = PlaceBox();
    if (box.z !== z || !box.ll) { box.z = z; box.ll = LMap.getCenter(); box.base = LMap.project(box.ll, z); }          // the same spot for as long as the zoom is, so moving the map about changes no tile
    var html = groups.map(function(g) { return PlaceHtml(g.all[0], g.kinds, g.mid.x - box.base.x, g.mid.y - box.base.y); }).concat(PlaceLabels(groups, z, box.base)).join('');          // (the tiles first: their order is that of box.leads)
    box.leads = groups.map(function(g) { return g.all[0]; }); box.named = PlaceLabels.of;
    FitPlaceBox(z, LMap.getCenter());
    if (html !== box.html) { HidePlaceTip(); box.el.innerHTML = box.html = html; }
}

function GroupPlaces(z, cell, at) {
    var groups = [], grid = {};
    ForEachPlace(function(cat, name, l) {
        l.group = null;
        if (!l.on) return;
        var p = at(l.ll), gx = Math.floor(p.x / cell), gy = Math.floor(p.y / cell), hit = null;
        if (!l.selected && z < PLACE_APART_ZOOM) for (var i = -1; i <= 1 && !hit; i++) for (var j = -1; j <= 1 && !hit; j++) hit = (grid[(gx + i) + ',' + (gy + j)] || []).find(function(g) { return Math.hypot(g.p.x - p.x, g.p.y - p.y) < cell; }) || null;
        if (hit) { hit.all.push(l); return; }
        var g = {p: p, all: [l]}; groups.push(g);
        if (!l.selected) (grid[gx + ',' + gy] = grid[gx + ',' + gy] || []).push(g);
    });

    groups.forEach(function(g) {
        var n = {}, lead = g.all[0], many = g.all.length > 1; g.all.forEach(function(l) { n[l.cat] = (n[l.cat] || 0) + 1; });
        g.kinds = Object.keys(n).sort(function(a, b) { return n[b] - n[a] || a.localeCompare(b); }).map(function(c) { return [c, n[c]]; });
        g.ll = many ? MeanLocation(g.all.map(function(l) { return l.ll; })) : lead.ll; g.mid = at(g.ll);
        lead.group = many ? g.all : null;
    });
    return groups;
}

// Shared final assembly step for project marker icons (still the photo-circle style)
function WrapMarkerIcon(size, photoHtml, badgeHtml, labelHtml, minWidth, labelExtra, className) {
    var w = Math.max(size, minWidth);
    var totalHeight = labelHtml ? size + labelExtra : size;
    var html =
        '<div style="position:relative;width:' + size + 'px;height:' + size + 'px;cursor:pointer;margin:0 auto;">' + photoHtml + badgeHtml + '</div>' +
        (labelHtml ? '<div style="display:flex;justify-content:center;margin-top:6px;">' + labelHtml + '</div>' : '');
    return L.divIcon({html: html, className: className, iconSize: [w, totalHeight], iconAnchor: [w / 2, size / 2]});
}

// Real ground radius (km) of a project's circle per size code
var PROJECT_RADIUS_KM = {S: 0.2, M: 1.0, L: 5.0, X: 10.0};

// Project icon scale per size code
var PROJECT_ICON_SCALE_BY_RADIUS = {S: 0.8, M: 1.0, L: 1.25, X: 1.5};

// Zoom at which each project size code appears; projects are not pushed aside by the collision sim
var PROJECT_MIN_ZOOM_BY_RADIUS = {X: 4, L: 7, M: 9, S: 12};

function GetProjectIconSize(info) {
    return GetMarkerBaseSize() * (PROJECT_ICON_SCALE_BY_RADIUS[info.Radius] || 1.0);
}

function AddMarkerLayers(layers) {
    if (layers.circle) layers.circle.addTo(LMap);
    layers.dot.addTo(LMap);
    layers.marker.addTo(LMap);
}

function RemoveMarkerLayers(layers) {
    if (LMap.hasLayer(layers.marker)) LMap.removeLayer(layers.marker);
    if (LMap.hasLayer(layers.dot)) LMap.removeLayer(layers.dot);
    if (layers.circle && LMap.hasLayer(layers.circle)) LMap.removeLayer(layers.circle);
}

function SetDestinationSelected(cat, name, selected) {
    var layers = DestinationMarkers[cat] && DestinationMarkers[cat][name];
    if (!layers) return;
    layers.selected = selected; _placesVer++; ArrangePlaces(); ScheduleStationNames();
}

function RenderDestinationMarkers() {
    ClearDestinationMarkers();
    Object.keys(Destinations).forEach(function(cat) {
        Object.keys(Destinations[cat]).forEach(function(name) {
            var dest = Destinations[cat][name];
            var layers = BuildDestinationMarker(cat, name, dest);
            if (!DestinationMarkers[cat]) DestinationMarkers[cat] = {};
            DestinationMarkers[cat][name] = layers;
        });
    });

    UpdateDestinationMarkersVisibility();
}

function ClearDestinationMarkers() {
    _placesOn = new Set(); _placesVer++;
    if (_placeBox) DrawPlaces([], LMap.getZoom());

    DestinationMarkers = {};
}

// The stations serving a destination on the map being shown (the detailed map keeps one list per map; the simplified map has just one).
function DestStationList(dest) {
    if (dest.StationsByMode) return dest.StationsByMode[CurrentMapMode] || [];
    return dest.Stations || [];
}

function DestExists(dest, mode) {
    if (Array.isArray(dest.Exists)) return dest.Exists.includes(mode);
    return !!dest[mode];
}

var IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif'];
var DEST_IMAGE_BASE = 'data/images/destinations';
var PROJECT_IMAGE_BASE = 'data/images/projects';
var FLAG_IMAGE_BASE = 'data/images/flags';
var FLAG_ICON_BASE = FLAG_IMAGE_BASE + '/small';          // small, sharp copies for lists and panels (builder/flag_icons.py)
