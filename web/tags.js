// The lines' tags on the map

// Line badges: each line's short name on a tag of its colour, set along it every so often as transit maps label their lines; lines running side by side share one row of tags, in their lane order
var BADGE_ROW_PX = 330, BADGE_NEAR_PX = 14;          // a row of tags no longer than this; lines with no more than NEAR between them run side by side: a row names all of them or is not set there
var BADGE_MIN_ZOOM = 10, BADGE_SAME_PX = 480, BADGE_STEP_PX = 40, BADGE_FILL_PX = 10, BADGE_THIN_PX = 8, BADGE_END_PX = [34, 50, 70, 90, 115, 140], BADGE_EDGE_PX = 30, BADGE_BESIDE_PX = [2, 7, 13], BADGE_END_GAP = [420, 0.5], BADGE_HUB_PX = 50, BADGE_ON_MAX_W = 10, BADGE_HUB_LINES = 5, BADGE_MIN_SPAN_PX = 80, BADGE_SAME_VIEW = 0.7, BADGE_MAX = 80, BADGE_GROUP_MAX = 3, BADGE_ALL_ZOOM = 14, BADGE_BUSY_SKIP_PX = 75, LineBadges = null, _badgeT = null;          // one tag at least SAME apart from itself; tried every STEP along a line, and first these far in from its ends; set this far BESIDE its lines, the nearest that is clear
function BadgeText(Ln) {          // a number if it has one (509 Harbourfront Streetcar), the name without "Line", or the initials of a long one
    if (Ln.Short) return Ln.Short;          // chosen in the tracer
    var n = String(Ln.Name || '').trim(), num = /^(\d+[A-Za-z]?)\b/.exec(n);
    if (num) return num[1];
    n = n.replace(/\s+line$/i, '');
    if (n.length <= 14) return n;
    return n.split(/[\s\-\/]+/).filter(function(w) { return /^[A-Za-z]/.test(w) && !/^(of|the|and|de|del|la|le)$/i.test(w); }).map(function(w) { return w[0].toUpperCase(); }).join('');
}

// What a line's tag says: its own short name, or for a mode badged by operator (Badge: 'Operator', as intercity and high-speed rail are) the operator, one tag for all its routes
function BadgeOf(Ln) {
    var md = Modes[Ln.ModeId] || {};
    if (md.Badge === 'Operator' && !SplitRoute(Ln)) return {key: 'op|' + Ln.Operator, text: Ln.Operator, color: Ln.Color, title: Ln.Operator + ' · ' + (md.Name || Ln.ModeName || ''), id: null};
    return {key: 'ln|' + BadgeText(Ln) + '|' + Ln.Color, text: BadgeText(Ln), color: Ln.Color, title: Ln.Operator + ' · ' + Ln.Name, id: Ln.Id};
}

function OneLetter(text) { return Array.from(String(text).trim()).length === 1; }          // its badge is a circle, whatever the letter

function BadgeInk() { return '#fff;paint-order:stroke;-webkit-text-stroke:2.2px rgba(15,23,42,.7)'; }          // the same on every color: white letters with a dark edge round them, so they stand out on a pale yellow as on a dark blue

function MapMoving() { return !!LMap && (LMap._animatingZoom || (LMap._panAnim && LMap._panAnim._inProgress) || (LMap.dragging && LMap.dragging.moving())); }
function ScheduleLineBadges() { clearTimeout(_badgeT); _badgeT = setTimeout(function() { _badgeT = null; if (MapMoving() || GlowLate || _dotsDue) ScheduleLineBadges(); else RefreshLineBadges(); }, 120); }          // once the map is at rest: until then the tags go along with it
// Zoomed out, the names and tags of the view before would crowd together until the new ones are placed, and zoomed in they would drift off their lines: they fade at once, and come back in their new places
var _labelsZoom = -1;
function PaneShown(name, on) { var p = LMap.getPane(name); if (p) p.classList.toggle('Away', !on); if (on) _labelsZoom = LMap.getZoom(); }
var TagsKept = {look: null, at: []};          // the tags on the map, by where they stand on it
function RefreshLineBadges() {
    if (!LMap) return;
    if (!LineBadges) {
        LMap.createPane('lineBadgePane').style.zIndex = 1050;
        LMap.on('zoomanim zoom', function(e) { if (Math.abs((e.zoom !== undefined ? e.zoom : LMap.getZoom()) - _labelsZoom) > 0.01) ['lineBadgePane', 'stationNamePane'].forEach(function(p) { PaneShown(p, false); }); });
        LineBadges = L.layerGroup().addTo(LMap);
        LMap.on('moveend zoomend', function() { if (CurrentStationPopup === '__destination__') ScheduleLineBadges(); });          // otherwise once the stops are drawn (RefreshStationDots)
    }

    if (_hoverBadge) ClearLineHover();
    TagsKept.at.forEach(function(k) { k.gone = !LineBadges.hasLayer(k.mk); });          // one that gave way to a name
    LineBadges.clearLayers(); BadgeBoxes = []; PaneShown('lineBadgePane', true); ScheduleStationNames();
    if (SelectedId || LMap.getZoom() < BADGE_MIN_ZOOM) return;          // (a line selected has one large badge instead: PlaceBigBadge in tools.js)
    var o = LMap.containerPointToLayerPoint([0, 0]), size = LMap.getSize(), CELL = 24, grid = new Map(), lines = [];
    var inView = function(x, y, m) { return x >= -m && y >= -m && x <= size.x + m && y <= size.y + m; };
    var collect = function(me, Ly) {          // a line's stretches on or near the screen, filled in to a point every few pixels
        var keep = function(pts) { if (pts.length < 2) return; pts.forEach(function(q, i) { if (!inView(q.x, q.y, 40)) return; var k = Math.floor(q.x / CELL) * 100003 + Math.floor(q.y / CELL); (grid.get(k) || grid.set(k, []).get(k)).push({line: me, pts: pts, i: i}); }); me.rings.push(pts); };
        Ly._rings.forEach(function(r) {          // only its stretches on or near the screen, filled in to a point every few pixels (a stretch running off screen ends there, and is no line end)
            var pts = [];
            for (var i = 0; i < r.length; i++) {
                var x = r[i].x - o.x, y = r[i].y - o.y, prev = pts[pts.length - 1], nxt = r[i + 1];
                if (!inView(x, y, 60) && !(prev && inView(prev.x, prev.y, 60)) && !(nxt && inView(nxt.x - o.x, nxt.y - o.y, 60))) { keep(pts); pts = []; continue; }
                if (prev && i + 1 < r.length && Math.abs(x - prev.x) + Math.abs(y - prev.y) < BADGE_THIN_PX) continue;          // (a line is drawn with far more points than its tags need)
                if (prev) for (var d = Math.hypot(x - prev.x, y - prev.y), n = Math.ceil(d / BADGE_FILL_PX), j = 1; j < n; j++) pts.push({x: prev.x + (x - prev.x) * j / n, y: prev.y + (y - prev.y) * j / n});
                pts.push({x: x, y: y});
            }

            keep(pts);
        });
    };
    ForEachVisibleLine(function(Ln, Ly) {          // every line drawn in full, as points on screen a few pixels apart
        if (!LMap.hasLayer(Ly) || !(Ly.options.opacity >= 1) || !Ly._rings) return;
        var pb = Ly._pxBounds; if (pb && (pb.max.x - o.x < -60 || pb.min.x - o.x > size.x + 60 || pb.max.y - o.y < -60 || pb.min.y - o.y > size.y + 60)) return;          // wholly off screen
        if (pb && Math.hypot(pb.max.x - pb.min.x, pb.max.y - pb.min.y) < BADGE_MIN_SPAN_PX) return;          // too small on screen at this zoom to be worth a tag (an airport people mover, zoomed out)
        var me = {Ln: Ln, tag: BadgeOf(Ln), w: Ly.options.weight || 3, rings: [], span: pb ? Math.hypot(pb.max.x - pb.min.x, pb.max.y - pb.min.y) : Infinity};
        collect(me, Ly);
        if (me.rings.length) lines.push(me);
    });
    [Trip.layer, Roam && Roam.layer].forEach(function(T) { if (T) T.eachLayer(function(Ly) { if (Ly._rings) collect({tag: {key: '__trip'}, w: Ly.options.weight || 3, rings: []}, Ly); }); });          // the trip's own route: no tag over it

    var dir = function(pts, i) { var a = pts[Math.max(0, i - 3)], b = pts[Math.min(pts.length - 1, i + 3)], l = Math.hypot(b.x - a.x, b.y - a.y) || 1; return {x: (b.x - a.x) / l, y: (b.y - a.y) / l}; };
    var dots = new Map();          // the stops on screen (each with how far its dot reaches), by cell
    Object.keys(StationMarkers).forEach(function(k) { var m = StationMarkers[k]; if (m && m.getLatLng) { var p = LMap.latLngToContainerPoint(m.getLatLng()), ic = m.options.icon && m.options.icon.options.iconSize; p.r = m._dotR != null ? m._dotR : ic ? Math.max(ic[0], ic[1]) / 2 : 0; if (inView(p.x, p.y, 10 + p.r)) { var c = Math.floor(p.x / CELL) * 100003 + Math.floor(p.y / CELL); (dots.get(c) || dots.set(c, []).get(c)).push(p); } } });
    ForEachPlace(function(cat, name, l) {          // and the places
        if (!l.on || !_placesOn.has(l)) return;
        var p = LMap.latLngToContainerPoint(l.spot); p.r = l.r;
        if (inView(p.x, p.y, 20)) { var c = Math.floor(p.x / CELL) * 100003 + Math.floor(p.y / CELL); (dots.get(c) || dots.set(c, []).get(c)).push(p); }
    });
    var dotIn = function(b, m) {
        for (var gx = Math.floor((b[0] - m) / CELL) - 2; gx <= Math.floor((b[2] + m) / CELL) + 2; gx++) for (var gy = Math.floor((b[1] - m) / CELL) - 2; gy <= Math.floor((b[3] + m) / CELL) + 2; gy++) if ((dots.get(gx * 100003 + gy) || []).some(function(p) { var e = m + p.r; return p.x > b[0] - e && p.x < b[2] + e && p.y > b[1] - e && p.y < b[3] + e; })) return true;
        return false;
    };
    var same = Math.max(BADGE_SAME_PX, BADGE_SAME_VIEW * Math.hypot(size.x, size.y));          // one tag this far from itself at least: more of the screen on a bigger one
    var gap = function(A, t, end) { return end ? Math.max(BADGE_END_GAP[0], same * BADGE_END_GAP[1]) : same * (t.id ? 1 : 2); };          // an operator's tag twice as far; at a line's end, telling where it goes, half as far, so a line with several branches is not named over and over
    var z = LMap.getZoom(), cap = z >= BADGE_ALL_ZOOM ? Infinity : BADGE_GROUP_MAX + 2 * Math.max(0, Math.floor(z) - 12);          // zoomed in there is room to name every line on a shared track
    var look = [z, GlowMode, LineDetail, CurrentMapMode, InterlineMode, LaneKey(), size.x, size.y].join('|');          // what has to be as it was for the tags to stay
    var boxes = PanelBoxes(), count = 0, placed = {};          // each tag's spots so far, so one tag (an operator's, say) is not repeated close by
    lines.sort(function(a, b) { return b.w - a.w || (b.Ln.ZIndex || 0) - (a.Ln.ZIndex || 0); });          // the widest lines are labelled first
    var ends = [], along = [];          // where a tag may go: first a little way in from each end of a line in view (where it is told apart from the rest), then anywhere along it
    lines.forEach(function(A) {
        var tipped = [];
        A.rings.forEach(function(pts) {
            var n = pts.length, tips = [[0, 1], [n - 1, -1]];
            for (var i = 4; i < n - 4; i++) { var u = dir(pts, i - 3), v = dir(pts, i + 3); if (u.x * v.x + u.y * v.y < -0.6) { tips.push([i, 1], [i, -1]); i += 8; } }          // a route drawn out and back turns round at its far end
            tips.forEach(function(t) {
                var T = pts[t[0]], others = new Set(), last = null; if (!inView(T.x, T.y, -BADGE_EDGE_PX)) return;
                for (var cx = Math.floor((T.x - BADGE_HUB_PX) / CELL); cx <= Math.floor((T.x + BADGE_HUB_PX) / CELL) && others.size < BADGE_HUB_LINES; cx++) for (var cy = Math.floor((T.y - BADGE_HUB_PX) / CELL); cy <= Math.floor((T.y + BADGE_HUB_PX) / CELL); cy++) (grid.get(cx * 100003 + cy) || []).forEach(function(h) { if (h.line !== last && (last = h.line) !== A && h.line.tag.key !== A.tag.key) others.add(h.line.tag.key); });
                if (others.size >= BADGE_HUB_LINES) return;          // an end at a hub, where many lines meet, tells little: the line's other end is named instead
                var tip = {quiet: others.size, at: []}; tipped.push(tip);
                for (var i = t[0], run = 0, k = 0; i + t[1] >= 0 && i + t[1] < n && k < BADGE_END_PX.length; i += t[1]) {
                    run += Math.hypot(pts[i + t[1]].x - pts[i].x, pts[i + t[1]].y - pts[i].y);
                    if (run >= BADGE_END_PX[k]) { tip.at.push({A: A, pts: pts, i: i + t[1], end: true}); k++; }
                }
            });
            for (var i = 1, run = 0; i < n; i++) { run += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y); if (run >= BADGE_STEP_PX) { along.push({A: A, pts: pts, i: i}); run = 0; } }
        });
        tipped.sort(function(a, b) { return a.quiet - b.quiet; });          // where there is room for one end only, the one off on its own rather than one other lines are near
        tipped.forEach(function(t) { ends = ends.concat(t.at); });
    });

    var put = function(box, P, W, H, tags, on) {          // on: the lines its tags name
        boxes.push(box); count++; BadgeBoxes.push(box);
        tags.forEach(function(t) { (placed[t.key] || (placed[t.key] = [])).push({x: P.x, y: P.y}); });
        var html = tags.map(function(t) { var c = GlowMode ? GlowColor(t.color) : t.color; return '<span class="LineBadge' + (t.id ? '' : ' LineBadgeOp') + (OneLetter(t.text) ? ' One' : '') + '"' + (t.id ? ' data-id="' + t.id + '"' : '') + ' aria-label="' + EscapeHtml(t.title) + '" style="background:' + c + ';color:' + BadgeInk(c) + '">' + EscapeHtml(t.text) + '</span>'; }).join('');
        var mk = L.marker(LMap.containerPointToLatLng([P.x, P.y]), {pane: 'lineBadgePane', keyboard: false, icon: L.divIcon({className: 'LineBadgeWrap', html: html, iconSize: [W, H]})});
        mk.on('click', function(ev) { var t = ev.originalEvent && ev.originalEvent.target.closest('.LineBadge[data-id]'); if (t) { L.DomEvent.stopPropagation(ev); ClearLineHover(); SelectLine(t.getAttribute('data-id')); return; } t = ev.originalEvent && ev.originalEvent.target.closest('.LineBadge'); if (t) { L.DomEvent.stopPropagation(ev); PickBadgeRoute(t); } });
        LineBadges.addLayer(mk); box.tag = mk;
        mk._icon.querySelectorAll('.LineBadge').forEach(function(el, i) { el._lines = on.filter(function(l) { return l.tag.key === tags[i].key; }).map(function(l) { return l.Ln; }); });          // what its popup is about
        TagsKept.at.push({ll: LMap.containerPointToLatLng([P.x, P.y]), W: W, H: H, tags: tags, on: on.map(function(l) { return l.Ln.Id; }), mk: mk});
    };
    // Those still in place stay there as the map is moved, until their middle is off it or something is in their way; the rest go round them
    var old = TagsKept.look === look ? TagsKept.at : []; TagsKept = {look: look, at: []};
    old.forEach(function(k) {
        if (k.gone) return; var P = LMap.latLngToContainerPoint(k.ll), on = k.on.map(function(id) { return lines.find(function(l) { return l.Ln.Id === id; }); }), box = [P.x - k.W / 2 - 6, P.y - k.H / 2 - 6, P.x + k.W / 2 + 6, P.y + k.H / 2 + 6];
        if (!inView(P.x, P.y, 0) || !on.every(Boolean) || dotIn(box, -4) || boxes.some(function(b) { return b[0] < box[2] && box[0] < b[2] && b[1] < box[3] && box[1] < b[3]; })) return;
        put(box, P, k.W, k.H, k.tags, on);
    });
    boxes = boxes.concat(KeptNameBoxes());
    var later = [], over = false, tryAt = function(cand) {          // over: on the lines themselves, for a tag with no room beside them anywhere in view
        if (count >= BADGE_MAX || (over && placed[cand.A.tag.key])) return;
        var A = cand.A, pts = cand.pts, P = pts[cand.i]; if (!inView(P.x, P.y, -BADGE_EDGE_PX)) return;
        if (A.busy && A.busy.pts === pts && Math.abs(cand.i - A.busy.i) * BADGE_FILL_PX < BADGE_BUSY_SKIP_PX) return;          // just found busy a little way back: still busy
        var far = gap(A, A.tag, cand.end);          // its own tag already close by: nothing more to work out here
        if ((placed[A.tag.key] || []).some(function(q) { return Math.hypot(q.x - P.x, q.y - P.y) < far; }) || boxes.some(function(b) { return P.x > b[0] && P.x < b[2] && P.y > b[1] && P.y < b[3]; })) return;          // or under a tag already placed
        var d = dir(pts, cand.i), near = cand.near || new Map();
        if (!cand.near) near.set(A, {line: A, x: P.x, y: P.y});
        var beside = function(F) { var B = F.line, P = F;
        for (var cx = Math.floor(P.x / CELL) - 1; cx <= Math.floor(P.x / CELL) + 1; cx++) for (var cy = Math.floor(P.y / CELL) - 1; cy <= Math.floor(P.y / CELL) + 1; cy++) (grid.get(cx * 100003 + cy) || []).forEach(function(h) {          // the other lines alongside here, running the same way
            if (h.line === A || h.line === B || !h.line.Ln) return;
            var D = Math.hypot(h.pts[h.i].x - P.x, h.pts[h.i].y - P.y); if (D > (B.w + h.line.w) / 2 + BADGE_NEAR_PX) return;
            var e = dir(h.pts, h.i); if (Math.abs(e.x * d.x + e.y * d.y) < 0.85) return;
            var c = near.get(h.line); if (!c || D < c.D) near.set(h.line, {line: h.line, x: h.pts[h.i].x, y: h.pts[h.i].y, D: D});
        });
        };
        if (!cand.near) for (var asked = new Set(), more = true, names = new Set(); more;) {          // and the ones alongside those, out to the far side of the trunk, so a tag names every line it sits among
            more = false;
            for (var g of Array.from(near.values())) {
                if (asked.has(g.line)) continue;
                asked.add(g.line); names.add(g.line.tag.key); if (names.size > cap || names.size * 20 > BADGE_ROW_PX) { A.busy = {pts: pts, i: cand.i}; return; }          // more than a row holds already
                if (Array.from(asked).some(function(l) { return l !== g.line && Math.hypot(near.get(l).x - g.x, near.get(l).y - g.y) < 1.5; })) continue;          // drawn right on one already asked: the same neighbours
                beside(g); more = true;
            }
        }
        cand.near = near;
        var group = Array.from(near.values());          // the tags side by side in a row, in the order their lines run across or down the screen
        group.sort(function(a, b) { return Math.abs(d.y) > Math.abs(d.x) ? a.x - b.x : a.y - b.y; });
        var first = {}; group.forEach(function(g, i) { var m = g.line.Ln.ModeId; if (!(m in first)) first[m] = i; g.o = i; });
        group.sort(function(a, b) { return first[a.line.Ln.ModeId] - first[b.line.Ln.ModeId] || a.o - b.o; });          // lines of one mode kept together, the modes in the order they first come
        var seen = {}, tags = group.map(function(g) { return g.line.tag; }).filter(function(t) { if (seen[t.key]) return false; seen[t.key] = 1; return true; });          // lines with the same tag on one track (an operator's routes) show it once
        if (tags.length > cap) { A.busy = {pts: pts, i: cand.i}; return; }          // a busy corridor is left unlabelled: each of its lines is labelled where it runs with fewer others
        if (!cand.again && tags.some(function(t) { return t.key !== A.tag.key && (placed[t.key] || []).some(function(q) { return Math.hypot(q.x - P.x, q.y - P.y) < gap(A, t, cand.end); }); })) { cand.again = true; cand.names = tags.length; later.push(cand); return; }          // others here already named close by: rather somewhere none is; failing that, all of them again, as a tag naming only some would read as if the rest did not run here
        var sz = tags.map(function(t) { return {w: Math.max(18, 12 + 6.4 * t.text.length), h: 18}; });
        var W = sz.reduce(function(s, z) { return s + z.w + 2; }, -2), H = 18;
        if (W > BADGE_ROW_PX) { A.busy = {pts: pts, i: cand.i}; return; }          // too many to name in one row: each is named where it runs with fewer others
        var fits = function(Q, onLine) {          // on its lines: no stop under it, and no other line (a junction or a crossing), so it reads as the line it sits on; beside them: no line or stop under it at all
            var box = [Q.x - W / 2 - 6, Q.y - H / 2 - 6, Q.x + W / 2 + 6, Q.y + H / 2 + 6], m = onLine ? 4 : 5, dm = onLine ? 2 : -4;          // the padding keeps tags apart; lines and stops are checked against the tag itself (and a little round it on its line), a line beside it by its whole stroke and a stop by its whole dot
            if (boxes.some(function(b) { return b[0] < box[2] && box[0] < b[2] && b[1] < box[3] && box[1] < b[3]; }) || dotIn(box, dm)) return null;
            for (var gx = Math.floor(box[0] / CELL); gx <= Math.floor(box[2] / CELL); gx++) for (var gy = Math.floor(box[1] / CELL); gy <= Math.floor(box[3] / CELL); gy++) {
                if ((grid.get(gx * 100003 + gy) || []).some(function(h) { var q = h.pts[h.i]; var e = onLine ? m : m - h.line.w / 2; return (!onLine || !near.has(h.line)) && q.x > box[0] + e && q.x < box[2] - e && q.y > box[1] + e && q.y < box[3] - e; })) return null;
            }

            return box;
        };
        var nx = -d.y, ny = d.x, half = Math.abs(nx) * W / 2 + Math.abs(ny) * H / 2, reach = [0, 0];          // reach: how far the lines named here come out on either side
        group.forEach(function(g) { var s = (g.x - P.x) * nx + (g.y - P.y) * ny; reach[0] = Math.max(reach[0], s + g.line.w / 2); reach[1] = Math.max(reach[1], g.line.w / 2 - s); });
        var spots = [], box = null;
        if (!over) BADGE_BESIDE_PX.forEach(function(g) { [1, -1].forEach(function(way, k) { var off = reach[k] + half + g; spots.push([{x: P.x + way * nx * off, y: P.y + way * ny * off}, false]); }); });
        else if (A.w <= BADGE_ON_MAX_W) spots.push([P, true]);          // a line drawn wide is never covered
        for (var si = 0; si < spots.length && !box; si++) if (inView(spots[si][0].x, spots[si][0].y, -BADGE_EDGE_PX) && (box = fits(spots[si][0], spots[si][1]))) P = spots[si][0];
        if (!box) return;
        put(box, P, W, H, tags, group.map(function(g) { return g.line; }));
    };
    [false, true].forEach(function(on) {
        over = on; later = [];
        [ends.concat(along), later].forEach(function(l) {
            if (l === later) l.sort(function(a, b) { return a.names - b.names; });          // first where the fewest other lines run alongside: a name there is plainly this line's
            lines.forEach(function(A) { A.busy = null; }); l.forEach(tryAt);
        });
    });
}
