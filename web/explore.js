// Exploring on foot, by train and by plane, and the airport screen

// Exploring: the traveller walks anywhere (arrow keys, WASD or a click), boards any line either way at a station and gets off where they like
var Roam = null, RoamPicking = false, RoamHeld = {};
var ROAM_HOP_S = [1.5, 6], ROAM_DWELL_MS = 900, ROAM_NEAR_M = [60, 300, 1000, 1500], ROAM_WALK_PX = 230;          // seconds between two stops, at least [0] and at most [1]; the wait at each stop; at a station within [0] m, near an airport's station within [1] m or the airport within [2] m, a station in sight named up to [3] m off; walking pace on screen (pixels a second)
var ROAM_KEYS = {ArrowUp: [0, -1], w: [0, -1], ArrowDown: [0, 1], s: [0, 1], ArrowLeft: [-1, 0], a: [-1, 0], ArrowRight: [1, 0], d: [1, 0]};
function RoamCore(ll) {
    if (Roam) return Roam;
    TripPanes(); FeelStart();
    Roam = {tok: 0, at: null, ll: ll, layer: L.layerGroup().addTo(LMap), dot: L.circleMarker(ll, {pane: 'tripVehiclePane', radius: 8, color: '#fff', weight: 3, fillColor: '#2563eb', fillOpacity: 1, interactive: false}).addTo(LMap)};
    if (!IsPhone()) SetSidebarCollapsed(true);
    if (!RoamCore.hooked) { RoamCore.hooked = true; LMap.on('click', function(e) {          // on a platform: the trains from there, as from its name
        if (!RoamOnFoot()) return; var i = TrueAt(e, IsPhone() ? 12 : 5); if (i !== -1) RoamMenu(false, True.sets[i].id); else RoamWalkTo([e.latlng.lat, e.latlng.lng]);
    }); }
    return Roam;
}

function StartRoam(key, ll) {          // at a station (any platform of it) or a spot on the map
    if (LineDetail !== 'detailed') return;
    var G = TripGraph(), g = key && StationGroupBase(key);
    ll = g && G.groups[g] ? G.groups[g].ll : ll || (key && Stations[key] || {}).Location;
    if (!ll) return;
    var drop = RoamPicking; StopRoamPick();
    if (Trip.ride) StopTripRide();
    if (IsModalOpen('Trip')) CloseTripModal();
    CloseStationPopup();
    RoamCore(ll); RoamAt(ll);
    if (drop) { var m = L.marker(Roam.ll, {pane: 'tripVehiclePane', interactive: false, keyboard: false, zIndexOffset: 2000, icon: L.divIcon({className: 'PersonDrop', html: PERSON, iconSize: [0, 0]})}).addTo(LMap); setTimeout(function() { m.remove(); }, 1300); }
}

// The little person carried by the mouse until they are set down
var PERSON = '<svg class="Person" width="44" height="66" viewBox="0 0 32 48" aria-hidden="true"><g fill="#2563eb" stroke="#fff" stroke-width="2.4" stroke-linejoin="round"><path d="M10.5 17h11a4 4 0 0 1 4 4v9.5a2.3 2.3 0 0 1-4.3 1.1V44a2.5 2.5 0 0 1-4.7.9L16 37l-.5 7.9a2.5 2.5 0 0 1-4.7-.9V31.600a2.300 2.300 0 0 1-4.300-1.100V21a4 4 0 0 1 4-4z"/><circle cx="16" cy="8.500" r="6.500"/></g></svg>', Carry = null;
function CarryMove(e) {
    var C = Carry; if (!C || e.pointerType === 'touch') return;
    var over = e.target.closest && e.target.closest('.leaflet-container'); C.el.classList.toggle('show', !!over); if (!over) return;
    var dx = C.x === undefined ? 0 : e.clientX - C.x; C.x = e.clientX; C.y = e.clientY; C.lean = Math.max(-24, Math.min(24, C.lean * 0.7 + dx * 0.9));
    C.el.style.transform = 'translate(' + C.x + 'px,' + C.y + 'px)'; C.el.style.setProperty('--lean', C.lean.toFixed(1) + 'deg');
    clearTimeout(C.rest); C.rest = setTimeout(function() { C.lean = 0; C.el.style.setProperty('--lean', '0deg'); }, 70);          // hanging straight again once the mouse is still
}
function CarryPerson(on) {
    document.removeEventListener('pointermove', CarryMove, true); if (Carry) { clearTimeout(Carry.rest); Carry.el.remove(); Carry = null; } if (!on) return;
    var el = document.createElement('div'); el.id = 'CarriedPerson'; el.innerHTML = '<i></i>' + PERSON; document.body.appendChild(el);
    Carry = {el: el, lean: 0}; document.addEventListener('pointermove', CarryMove, true);
}

function StartRoamHere() {          // the traveller set down wherever the map is clicked next
    if (LineDetail !== 'detailed') return;
    if (Roam) StopRoam();
    RoamPicking = true; document.body.classList.add('roam-picking');
    var bn = document.getElementById('RoamBanner'); bn.className = 'show pick'; CarryPerson(true); bn.innerHTML = PERSON + '<span class="RoamHint"><b>' + (window.matchMedia('(hover: none)').matches ? 'Tap' : 'Click') + ' anywhere to drop in</b><small>A station or any spot on the map</small></span><button class="RoamStop" onclick="StopRoamPick()" title="Cancel" aria-label="Cancel">' + Ico('close', 14) + '</button>';
    LMap.once('click', function(e) { if (RoamPicking) StartRoam(null, [e.latlng.lat, e.latlng.lng]); });
}

function StopRoamPick() { if (!RoamPicking) return; RoamPicking = false; CarryPerson(false); document.body.classList.remove('roam-picking'); document.getElementById('RoamBanner').className = ''; }
function StopRoam() {
    CloseRoamWelcome();
    var R = Roam; if (!R) return;
    if (Trip.ride) StopTripRide();
    R.tok++; [R.dot, R.train, R.plane, R.layer].forEach(function(m) { if (m) m.remove(); });
    Roam = null; RoamHide(); FeelStop();
    if (!IsPhone()) SetSidebarCollapsed(false);
    TravelSync(); ScheduleLineBadges();
}

function RoamHide() {          // the explorer set aside (a trip planned or ridden), where they stand
    ['RoamCard', 'RoamBanner'].forEach(function(id) { document.getElementById(id).className = ''; });
    var R = Roam; if (!R) return;
    CloseRoamMenu();
    R.tok++; R.line = R.lines = R.fly = R.nearKey = null; R.layer.clearLayers(); R.dot.setStyle({opacity: 0, fillOpacity: 0});
    [R.train, R.plane].forEach(function(m) { if (m) m.remove(); }); R.train = R.plane = null;
}

function RoamCard(html) { var c = document.getElementById('RoamCard'); c.innerHTML = html; c.className = 'show'; }
function RoamOnFoot() { return !!Roam && !Roam.line && !Roam.fly && !Trip.ride && !Travel.free && !IsModalOpen('Trip'); }

// On foot at a spot (a station, or anywhere)
function RoamAt(ll) {
    var R = Roam; RoamHide(); R.fast = false;
    R.ll = ll; R.dot.setLatLng(ll).setStyle({opacity: 1, fillOpacity: 1});
    TravelRoute([]); TravelSync();
    if (!Travel.free) TravelView();
    CloseRoamMenu(); RoamNear(); ScheduleLineBadges(); FeelStill(ll);
}

// The nearest station in sight named up top, a click away from its trains (and the flights, near an airport)
function RoamNear() {
    var R = Roam; if (!R || R.line || R.fly || Trip.ride) return;
    var G = TripGraph(), view = LMap.getBounds(), n = G.near(R.ll, ROAM_NEAR_M[3]).filter(function(c) { return view.contains(G.groups[c.id].ll); }).sort(function(a, b) { return a.d - b.d; })[0], at = n && n.d <= ROAM_NEAR_M[0] ? n.id : null, airs = TripAirports();
    var air = airs.filter(function(a) { return TripDist(a.ll, R.ll) <= ROAM_NEAR_M[2] || a.stations.some(function(g) { return G.groups[g] && TripDist(G.groups[g].ll, R.ll) <= ROAM_NEAR_M[1]; }); })[0] || null, key = (n ? n.id : '') + '|' + !!at + '|' + (air ? air.name : '');
    R.at = at;
    if (key === R.nearKey) return;
    R.nearKey = key; R.air = air; R.airs = air ? airs.filter(function(b) { return b.name !== air.name; }).sort(function(a, b) { return a.name.localeCompare(b.name); }) : [];
    CloseRoamMenu();
    var bn = document.getElementById('RoamBanner'), code = air && /^\(([^)]+)\)/.exec(air.name), tail = '<button class="RoamChip" onclick="RoamPlan()">' + Ico('route', 16) + 'Plan a trip</button>' + (air ? '<button id="RoamFlyBtn" onclick="RoamMenu(true)" title="Fly from ' + EscapeHtml(air.name) + '"><i>' + Ico('plane', 20) + '</i>Fly from ' + (code ? '<b>' + EscapeHtml(code[1]) + '</b>' : 'here') + '</button>' : '');          // the flights: a button of its own, under the box
    bn.className = 'show';
    if (n) bn.innerHTML = '<button class="RoamPlace RoamSight" onclick="RoamMenu(false, ' + EscapeHtml(OmniJs(n.id)) + ')" title="See the trains from here"><i class="RoamMark' + (at ? ' at' : '') + '">' + Ico('station', 22) + '</i><span class="RoamWhere"><b>' + EscapeHtml(StationGroupLabel(n.id)) + '</b><span class="RoamTags"><small>' + (at ? 'You are here' : 'Nearest station') + '</small>' + StationTags(n.id, 190) + '</span></span></button><button class="RoamChip RoamTrains" onclick="RoamMenu(false, ' + EscapeHtml(OmniJs(n.id)) + ')">' + Ico('intercity', 16) + 'Train departures</button>' + tail;
    else bn.innerHTML = '<span class="RoamHint">' + (air ? 'Near ' + EscapeHtml(air.name) : IsPhone() ? 'Tap the map to walk there' : 'Walk with the arrow keys or WASD, or click the map') + '</span>' + tail;
}

// The lines and directions to board at a station (gid, or the one the traveller stands at), or (fly) the flights from the airport nearby, in a searchable window
function RoamMenu(fly, gid) {
    var R = Roam; if (!R || !RoamOnFoot()) return;
    RoamNear(); gid = gid || R.at; if (fly ? !R.air : !gid) return;
    if (!fly) R.dirs = RoamDirections(gid);
    var row = function(fn, main, sub, go) { return '<button class="RoamDir" onclick="' + fn + '"><span class="RoamDirTo"><b>' + main + '</b>' + (sub ? '<small>' + sub + '</small>' : '') + '</span><span class="RoamDirGo">' + go + '</span></button>'; }, html, n, sub;
    if (fly) {
        n = R.airs.length; sub = '';
        html = '<div class="RoamLineGrp" style="--line:#334155">' + R.airs.map(function(b, i) { return '<button class="RoamDir RoamAir" onclick="RoamAirport(' + i + ')">' + AirMap(b.name) + AirName(b.name, AirTown(b.name)) + AirFlag(b.name) + '</button>'; }).join('') + '</div>';
    } else {
        var S = Stations[StationGroupMembers(gid)[0]] || {}, lines = [], by = {};
        R.dirs.forEach(function(d, i) { var g = by[d.line.Id]; if (!g) { g = by[d.line.Id] = {line: d.line, rows: []}; lines.push(g); } g.rows.push({d: d, i: i}); });
        n = R.dirs.length; sub = [(S.Region || []).slice(0, 2).join(', '), lines.length + ' line' + (lines.length === 1 ? '' : 's')].filter(Boolean).join(' · ');
        var ops = [], byOp = {};          // the lines by operator, each operator a section that folds away
        lines.forEach(function(g) { var o = g.line.Operator || 'Other'; if (!byOp[o]) ops.push(byOp[o] = {name: o, lines: []}); byOp[o].lines.push(g); });
        html = ops.length ? ops.map(function(o) {
            return '<div class="RoamOp"><button class="RoamOpHead" onclick="RoamOpToggle(this)"><b>' + EscapeHtml(o.name) + '</b><small>' + o.lines.length + ' line' + (o.lines.length === 1 ? '' : 's') + '</small><i class="RoamOpArrow">' + Ico('down', 13) + '</i></button><div class="RoamOpBody">' + o.lines.map(function(g) {
                return '<div class="RoamLineGrp" data-mode="' + g.line.ModeId + '" data-op="' + EscapeHtml(o.name) + '" style="--line:' + g.line.Color + '"><div class="RoamLineHead">' + TripLineTag(g.line) + '</div>' + g.rows.map(function(r) {
                    var d = r.d, next = d.seq[1] && StopLabel(d.seq[1]);
                    var as = d.lines ? d.lines.filter(function(M, j) { return M !== d.lines[j - 1] && j; }).map(function(M) { return EscapeHtml(M.Name); }) : [];          // the lines it runs on as
                    return row('RoamBoard(' + r.i + ')', StationGroupBase(d.seq[d.seq.length - 1]) === gid ? 'Round trip' : 'to ' + EscapeHtml(d.to) + (IsAirport(Stations[d.seq[d.seq.length - 1]]) ? PLANE_ICON_HTML : ''), [next ? 'Next stop: ' + EscapeHtml(next) : '', as.length ? 'becomes ' + as.join(', then ') : '', d.on.length ? 'some trains continue ' + ThroughNames(d.on, g.line) : ''].filter(Boolean).join(' · '), 'Board');
                }).join('') + '</div>';
            }).join('') + '</div></div>';
        }).join('') : '<div class="TripNone">No trains here on the lines shown.</div>';
    }
    document.getElementById('RoamModalTitle').innerHTML = fly ? AirHere(R.air.name) : EscapeHtml(StationGroupLabel(gid)); document.getElementById('RoamModal').classList.toggle('fly', !!fly);
    document.getElementById('RoamModalSub').textContent = sub; document.getElementById('RoamModalSub').hidden = !sub;
    document.getElementById('RoamMenuList').innerHTML = html + '<div class="TripNone RoamNoHit" hidden>Nothing matches.</div>';
    var q = document.getElementById('RoamSearch'); q.value = ''; q.placeholder = fly ? 'Search airports' : 'Search lines and directions'; q.hidden = n <= 6; RoamPicks(fly ? [] : lines); RoamFilter();
    document.getElementById('AirViews').hidden = !fly; SetModalOpen('Roam', true); SetAirView(AirView); AirportPics(fly ? R.airs : []); if (!IsPhone() && !q.hidden) setTimeout(function() { q.focus(); }, 50);
}

// Over the list, what to narrow it to: the modes here and the operators, where there is more than one of them. Those picked of a kind are all shown
function RoamPicks(lines) {
    var box = document.getElementById('RoamPicks'), rows = [['mode', function(l) { return String(l.ModeId); }], ['op', function(l) { return l.Operator || 'Other'; }]].map(function(k) {
        var n = {}; lines.forEach(function(g) { var v = k[1](g.line); n[v] = (n[v] || 0) + 1; }); var all = Object.keys(n); if (all.length < 2) return '';
        var name = function(v) { return k[0] === 'mode' ? (Modes[v] || {}).Name || 'Other' : v; };
        return '<div role="group" aria-label="' + (k[0] === 'mode' ? 'Modes' : 'Operators') + '">' + all.sort(function(a, b) { return n[b] - n[a] || name(a).localeCompare(name(b)); }).map(function(v) { return '<button data-kind="' + k[0] + '" data-v="' + EscapeHtml(v) + '" aria-pressed="false" onclick="RoamPick(this)">' + (k[0] === 'mode' ? Ico(MODE_ICONS[name(v)] || 'heavyrail', 15) : '') + EscapeHtml(name(v)) + '<small>' + n[v] + '</small></button>'; }).join('') + '</div>';
    });
    box.innerHTML = rows.join(''); box.hidden = !box.firstChild;
}
function RoamPick(b) { b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') !== 'true'); RoamFilter(); document.getElementById('RoamMenuList').scrollTop = 0; }

function RoamOpToggle(b) { b.parentNode.classList.toggle('shut'); }
function CloseRoamMenu() { SetModalOpen('Roam', false); AtlasClose(); AirportPics([]); }

// Behind the list of airports: pictures of them in all sizes, drifting by in columns either side of it, each column its own way and pace. One that has left the screen comes back as the next airport, so all of them get their turn. The one under the pointer grows, the others making room; a click opens its window. Only where there is room beside the list
var AIR_COL_W = 290, AIR_GAP = 26, AIR_SPEED = [8, 14], AIR_TALL = 0.62, AIR_CAP = 46, AIR_BIG_W = 600, AirSky = null;          // a column's width about, px between pictures, px a second, a picture's height for its width, its caption's, and how wide it grows
function AirportPics(airs, again) {          // again: laid out afresh for a new window size
    var box = document.getElementById('RoamBackdrop'), W = window.innerWidth, H = window.innerHeight, edge = document.getElementById('RoamModal').offsetWidth / 2 + 16, side = W / 2 - edge - 14;
    if (AirSky) cancelAnimationFrame(AirSky.raf); AirSky = null; box.textContent = ''; box.classList.toggle('sky', !!airs.length); document.body.classList.toggle('air-picking', !!airs.length); if (!airs.length) return;
    if (again !== true) document.querySelectorAll('.AirHere b').forEach(FlipCode);
    var pool = airs.map(function(b, i) { var D = Destinations.Airports && Destinations.Airports[b.name], p = D && SmallPhoto(DestImageFile(D) || '', 640); return p && {i: i, name: b.name, src: p.src, full: p.full}; }).filter(Boolean);
    if (side < 190) pool = [];
    var sky = AirSky = {airs: airs, px: 0, py: 0, mx: 0, my: 0, pool: pool, queue: [], cards: [], cols: [], hot: null, run: 1, last: performance.now(), W: W, H: H, raf: 0, still: window.matchMedia('(prefers-reduced-motion: reduce)').matches}, n = Math.max(1, Math.round(side / AIR_COL_W));
    AirClouds(box);
    if (pool.length) [14, W / 2 + edge].forEach(function(x0) {          // columns of uneven widths, filling each side
        var share = []; for (var k = 0; k < n; k++) share.push(0.75 + Math.random() * 0.5);
        var all = share.reduce(function(a, b) { return a + b; }, 0), x = x0; share.forEach(function(s) { var w = (side - AIR_GAP * (n - 1)) * s / all; sky.cols.push({x: x, w: w, x0: x0, x1: x0 + side, way: sky.cols.length % 2 ? 1 : -1, v: AIR_SPEED[0] + Math.random() * (AIR_SPEED[1] - AIR_SPEED[0])}); x += w + AIR_GAP; });
    });
    sky.cols.forEach(function(c) { for (var y = 0; y < H + 750;) { var d = AirCard(sky, c); AirPark(sky, d); d.go = 0; y += d.h + AirSpace(); } });
    sky.cards.forEach(function(d) { box.appendChild(d.el); });
    sky.raf = requestAnimationFrame(AirFrame);
}

// An airport's code as a tag and its name beside it; and its state or province with a dot where it is (a plane where there is no outline of it)
function AirHere(name) {          // the airport stood at: its code, name and place one under the other, on one edge however long the name
    var m = /^\(([^)]+)\)\s*(.+)$/.exec(name), town = AirTown(name);
    return AirMap(name) + '<div class="AirHere"><span>' + (m ? '<b>' + EscapeHtml(m[1]) + '</b>' : '') + '<i></i>You are here</span><em>' + EscapeHtml(m ? m[2] : name) + '</em>' + (town ? '<small>' + AirFlag(name) + EscapeHtml(town) + '</small>' : '') + '</div>';
}
function AirName(name, place) { var m = /^\(([^)]+)\)\s*(.+)$/.exec(name); return '<span class="AirName">' + (m ? '<b>' + EscapeHtml(m[1]) + '</b> ' : '') + '<em>' + EscapeHtml(m ? m[2] : name) + (place ? '<small>' + EscapeHtml(place) + '</small>' : '') + '</em></span>'; }
// Its country's (or territory's) flag
function AirFlag(name) {
    var D = (Destinations.Airports || {})[name], hit = D && SubAt(D.Location), own = hit && TERRITORIES[hit[0]], img = '';
    if (hit && !own) img = '<img src="' + FLAG_ICON_BASE + '/' + hit[0] + '.webp" alt="' + EscapeHtml(SplashCountryName(hit[0])) + '" title="' + EscapeHtml(SplashCountryName(hit[0])) + '">';
    else if (own) img = '<svg viewBox="0 0 27 18" role="img" aria-label="' + own.Name + '"><title>' + own.Name + '</title>' + own.Flag + '</svg>';
    return '<span class="RoamAirFlag">' + img + '</span>';
}
function AirTown(name) {          // its city and subdivision (builder/airport_places.py), else only its subdivision
    var D = (Destinations.Airports || {})[name], hit = D && !D.Place && SubAt(D.Location), sub = hit && (TERRITORIES[hit[0]] || SplashData.Countries[hit[0]].Subs[hit[1]]);
    return D && D.Place || sub && sub.Name || '';
}
function AirMap(name) { var D = (Destinations.Airports || {})[name], s = D && SubThumbHtml({Location: D.Location}); return s && /^<svg/.test(s) ? s : '<span class="SubThumb AirPlane">' + Ico('plane', 18) + '</span>'; }

// A code clattering round to its letters, as on an old departures board
function FlipCode(b) {
    if (!b || b._flip || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    var text = b.textContent, n = 0; b.style.width = b.offsetWidth + 'px'; b.classList.add('flip');
    b._flip = setInterval(function() {
        n++; if (n > 5 + text.length * 3) { clearInterval(b._flip); b._flip = 0; b.textContent = text; b.style.width = ''; b.classList.remove('flip'); return; }
        b.textContent = text.split('').map(function(c, i) { return n > 5 + i * 3 ? c : String.fromCharCode(65 + Math.floor(Math.random() * 26)); }).join('');
    }, 55);
}

// The sky behind the pictures: clouds blown across it
function AirClouds(box) {
    for (var i = 0; i < 5; i++) { var c = document.createElement('i'); c.className = 'AirCloud'; c.style.cssText = 'top:' + (i * 20 - 4) + '%;width:' + (420 + 130 * (i % 3)) + 'px;animation-duration:' + (170 + 40 * i) + 's;animation-delay:-' + 55 * i + 's'; box.appendChild(c); }
}

// A picture waits out of sight until it is loaded, and only then takes its place, next to the others of its column: one slow to load, or that never does, leaves no gap. A column with room on screen is filled there, else it goes in at the end the column comes from
function AirPark(sky, d) { d.parked = true; d.y = -1e5 * (1 + sky.cards.indexOf(d)); }
function AirPlace(sky, d) {
    var mine = sky.cards.filter(function(o) { return o.c === d.c && !o.parked; }), top = Math.min.apply(null, mine.map(function(o) { return o.y; })), low = Math.max.apply(null, mine.map(function(o) { return o.y + o.h; }));
    d.parked = false; d.ox = d.oy = d.ow = d.oh = 0;
    d.y = !mine.length ? -Math.random() * 160 : low < sky.H || (top <= 0 && d.c.way < 0) ? low + AirSpace() : top - AirSpace() - d.h;
    d.go = sky.still || d.y > sky.H || d.y + d.h < 0 ? 1 : 0; d.wait = Math.random() * 0.4;
}

function AirSpace() { return AIR_GAP + Math.random() * 60; }

function AirCard(sky, c) {
    var d = {c: c, el: document.createElement('button'), img: new Image(), cap: document.createElement('span'), a: null, ox: 0, oy: 0, ow: 0, oh: 0, turn: Math.random() * 6.28};
    d.el.className = 'AirPic'; d.el.tabIndex = -1; d.img.alt = ''; d.img.referrerPolicy = 'no-referrer'; d.img.decoding = 'async'; d.el.append(d.img, d.cap);
    d.img.onload = function() { var a = d.a, show = function() { if (d.a !== a) return; d.el.classList.add('in'); }; d.img.decode().then(show, show); }; d.img.onerror = function() { if (d.a && d.a.full) { d.img.src = d.a.full; d.a.full = ''; } else { if (d.a) sky.pool.splice(sky.pool.indexOf(d.a), 1); AirNext(sky, d); } };          // one that will not load makes way for another, for good
    d.el.onclick = function(e) { e.stopPropagation(); if (d.a) RoamAirport(d.a.i); };
    sky.cards.push(d); AirNext(sky, d); return d;
}

function AirNext(sky, d) {          // the next airport due that is not on screen already, at a size of its own
    var out = sky.cards.map(function(o) { return o !== d && o.a; }); d.a = null; d.el.classList.remove('in');
    if (!sky.queue.length) { sky.queue = sky.pool.slice(); for (var j = sky.queue.length - 1; j > 0; j--) { var r = Math.floor(Math.random() * (j + 1)), s = sky.queue[j]; sky.queue[j] = sky.queue[r]; sky.queue[r] = s; } }
    var at = sky.queue.findIndex(function(a) { return out.indexOf(a) === -1 && sky.pool.indexOf(a) !== -1; }); if (at !== -1) d.a = sky.queue.splice(at, 1)[0]; else sky.queue = [];
    if (!d.w) { d.w = Math.max(150, d.c.w * (0.6 + Math.random() * 0.4)); d.h = d.w * AIR_TALL + AIR_CAP; d.x = d.c.x + Math.random() * Math.max(0, d.c.w - d.w); }
    if (!d.a) return;
    d.cap.innerHTML = AirName(d.a.name) + AirMap(d.a.name); d.img.src = d.a.src;
}

function AirFrame(now) {
    var sky = AirSky; if (!sky) return;
    var dt = Math.min(0.05, (now - sky.last) / 1000), hot = sky.hot, calm = 1 - Math.exp(-dt * 9); sky.last = now; sky.t = (sky.t || 0) + dt * sky.run;
    sky.run += ((hot || sky.still || document.body.classList.contains('welcoming') ? 0 : 1) - sky.run) * Math.min(1, dt * 6);          // all stand still around the one looked at
    if (!hot) sky.cards.forEach(function(d) { if (d.parked && d.a && d.el.classList.contains('in')) AirPlace(sky, d); });
    sky.cards.forEach(function(d) { if (!d.parked) d.y += d.c.way * d.c.v * dt * sky.run; });
    sky.px += (sky.mx - sky.px) * Math.min(1, dt * 3); sky.py += (sky.my - sky.py) * Math.min(1, dt * 3);          // nearer (larger) pictures give way more to the pointer
    if (!hot) sky.cards.forEach(function(d) {          // gone off one end: in again at the other, as another airport
        if (d.parked || (d.c.way < 0 ? d.y + d.h > -30 : d.y < sky.H + 30)) return;
        d.w = 0; AirNext(sky, d); AirPark(sky, d);
    });
    var to = hot ? AirRoom(sky, hot) : null;
    sky.cards.forEach(function(d, i) {
        var t = to ? to[i] : d; d.ox += (t.x - d.x - d.ox) * calm; d.oy += (t.y - d.y - d.oy) * calm; d.ow += (t.w - d.w - d.ow) * calm; d.oh += (t.h - d.h - d.oh) * calm;
        var w = Math.round(d.w + d.ow), h = Math.round(d.h + d.oh), key = w + ',' + h; if (d.key !== key) { d.key = key; d.el.style.width = w + 'px'; d.el.style.height = h + 'px'; }
        if (d.go < 1 && d.el.classList.contains('in')) { if (d.wait > 0) d.wait -= dt; else d.go = Math.min(1, d.go + dt / 1.2); }          // fades in, easing the last few pixels to its place
        var out = 1 - Math.pow(1 - d.go, 3), far = sky.still ? 0 : (2 + 6 * Math.min(1, (d.w - 150) / 180)) * sky.run, rest = d === hot ? 0 : sky.run;
        var x = d.x + d.ox + 2 * Math.sin(sky.t * 0.35 + d.turn) * rest - sky.px * far, y = d.y + d.oy - sky.py * far, tilt = sky.still ? 0 : 0.5 * Math.sin(sky.t * 0.3 + d.turn * 2) * rest;
        if (out !== 1) y += 18 * (1 - out);
        if (d.seen !== out) { d.seen = out; d.el.style.opacity = out === 1 ? '' : out; }
        d.el.style.transform = 'translate(' + x.toFixed(2) + 'px,' + y.toFixed(2) + 'px) rotate(' + tilt.toFixed(2) + 'deg)' + (out !== 1 ? ' scale(' + (0.97 + 0.03 * out).toFixed(3) + ')' : '');
    });
    sky.raf = requestAnimationFrame(AirFrame);
}

// Where everything goes while one picture is large: that one within its side of the screen, the others pushed clear of it and of each other
function AirRoom(sky, hot) {
    var w = Math.min(AIR_BIG_W, hot.c.x1 - hot.c.x0, (sky.H - 28 - AIR_CAP - 14) / AIR_TALL), h = w * AIR_TALL + AIR_CAP + 14, clamp = function(v, a, b) { return Math.max(a, Math.min(b, v)); };
    var big = {x: clamp(hot.x + hot.w / 2 - w / 2, hot.c.x0, hot.c.x1 - w), y: clamp(hot.y + hot.h / 2 - h / 2, 14, sky.H - 14 - h), w: w, h: h};
    var all = sky.cards.map(function(d) { return d === hot ? big : {x: d.x, y: d.y, w: d.w, h: d.h}; });
    for (var k = 0, moved = true; k < 40 && moved; k++) {
        moved = false;
        for (var i = 0; i < all.length; i++) for (var j = i + 1; j < all.length; j++) {
            var a = all[i], b = all[j], px = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) + 16, py = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) + 16; if (px <= 0.5 || py <= 0.5) continue;
            var sx = px < py, d = sx ? px : py, s = sx ? (a.x + a.w / 2 < b.x + b.w / 2 ? 1 : -1) : (a.y + a.h / 2 < b.y + b.h / 2 ? 1 : -1), ka = a === big ? 0 : b === big ? 1 : 0.5;
            a[sx ? 'x' : 'y'] -= s * d * ka; b[sx ? 'x' : 'y'] += s * d * (1 - ka); moved = true;
        }
    }

    return all;
}

(function() {
    var box = document.getElementById('RoamBackdrop'), at = null;
    var look = function(el) { var sky = AirSky, d = sky && el && sky.cards.find(function(o) { return o.el === el; }) || null; if (!sky || d === sky.hot) return; if (sky.hot) sky.hot.el.classList.remove('hot'); sky.hot = d; if (d) d.el.classList.add('hot'); };
    document.addEventListener('mousemove', function(e) { if (AirSky) { AirSky.mx = e.clientX / window.innerWidth * 2 - 1; AirSky.my = e.clientY / window.innerHeight * 2 - 1; } });
    document.addEventListener('mousemove', function(e) {          // only where the pointer itself moves: one drifting or pushed under it does not start growing
        if (!AirSky || (at && at[0] === e.clientX && at[1] === e.clientY)) return; at = [e.clientX, e.clientY]; look(box.contains(e.target) ? e.target.closest('.AirPic') : null);
    });
    document.documentElement.addEventListener('mouseleave', function() { look(null); });
    window.addEventListener('resize', Debounce(function() { if (AirSky) AirportPics(AirSky.airs, true); }, 200));
})();

// The airports on a map instead of in a list: every country and subdivision from the globe's outlines, each airport a dot with its code where there is room. Dragged and zoomed like any map; a subdivision clicked is zoomed to, and airports too close together to tell apart are one dot with their number until zoomed in on
var AirView = 'list', Atlas = null, ATLAS_JOIN = 20, ATLAS_TAG = 22, ATLAS_MAX = 90;          // what the window shows; px between two dots that are still two; a code's height; the closest it zooms
function AtlasShapes() {          // [{path, fine, box, k, tx, ty, name}]: k, tx, ty place an outline on the whole continent, where a country's far parts moved closer for its own view go back to
    if (AtlasShapes.all) return AtlasShapes.all;
    var half = (SplashData.Size || 1000) / 2, F = SplashData.ContinentFit, out = [];
    var add = function(id, name, d, fine, k, tx, ty) {
        var b = [Infinity, Infinity, -Infinity, -Infinity]; PathPoints(d).forEach(function(p) { b = [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])]; });
        if (typeof tx === 'function') { var t = tx((b[0] + b[2]) / 2, (b[1] + b[3]) / 2); tx = t[0]; ty = t[1]; }
        out.push({id: id, name: name, path: new Path2D(d), d: fine, fine: null, k: k, tx: tx, ty: ty, own: true, box: [b[0] * k + tx, b[1] * k + ty, b[2] * k + tx, b[3] * k + ty]});
    };
    if (AtlasShapes.exact) { out = AtlasShapes.exact; out.exact = true; } else Object.keys(SplashData.Countries).forEach(function(code) {
        var C = SplashData.Countries[code], f = C.Fit, k = f && F[2] / f[2]; if (!f) return;
        (C.Subs || []).forEach(function(s, i) {
            if (!s.D) return;
            add(code + '/' + i, s.Name, s.D, s.DFine, k, function(cx, cy) {
                var x = (cx - half) / f[2] + f[0], y = (cy - half) / f[2] + f[1], off = [0, 0], gap = Infinity;
                (C.Clusters || []).forEach(function(c) { var g = Math.hypot(Math.max(c[0] + c[4] - x, x - c[2] - c[4], 0), Math.max(c[1] + c[5] - y, y - c[3] - c[5], 0)); if (g < gap) { gap = g; off = [c[4], c[5]]; } });
                return [half + (f[0] - off[0] - F[0]) * F[2] - half * k, half + (f[1] - off[1] - F[1]) * F[2] - half * k];
            });
        });
    });
    Object.keys(TERRITORIES).forEach(function(code) {
        var c = TERRITORIES[code].Coast, d = ''; for (var i = 0; i < c.length; i += 2) { var p = ProjectToContinent([c[i + 1], c[i]]); d += (i ? 'L' : 'M') + p[0].toFixed(3) + ' ' + p[1].toFixed(3); }
        add(code + '/0', TERRITORIES[code].Name, d + 'z', null, 1, 0, 0);
    });
    return AtlasShapes.all = out;
}

// The same shapes from the lines they share (assets/borders.js), once those are here: neighbors meet exactly, a border is drawn once, and coasts are finer
var ATLAS_LINES = [['#8796ad', 0.9], ['#a3afc2', 0.9], ['#475569', 1.4]];          // coasts, between subdivisions, between countries
function AtlasBorders(d) {
    if (!SplashData || !d.Shapes) return;
    var U = d.Unit, NEAR = 0.45, lines = d.Lines.map(function(kind) {
        return kind.map(function(q) {
            var all = [], few = [], x = 0, y = 0, last = null;
            for (var i = 0; i < q.length; i += 2) {
                for (var n = i ? Math.max(1, Math.ceil(Math.abs(q[i]) * U / 0.4)) : 1, j = 1; j <= n; j++) {          // a long straight border follows its parallel round, not the chord across it
                    var p = ProjectToContinent([(y + q[i + 1] * j / n) * U, (x + q[i] * j / n) * U]); all.push(p);
                    if (!last || (i === q.length - 2 && j === n) || Math.hypot(p[0] - last[0], p[1] - last[1]) > NEAR) few.push(last = p);
                }

                x += q[i]; y += q[i + 1];
            }

            return [few, all];          // for afar, and for close up: the ends are in both, so shapes still meet
        });
    });
    var trace = function(path, p, back, on) { for (var n = p.length, i = on ? 1 : 0; i < n; i++) { var q = p[back ? n - 1 - i : i]; if (i || on) path.lineTo(q[0], q[1]); else path.moveTo(q[0], q[1]); } };
    var out = [];
    Object.keys(d.Shapes).forEach(function(code) {
        d.Shapes[code].forEach(function(s) {
            var b = [Infinity, Infinity, -Infinity, -Infinity], paths = [0, 1].map(function(fine) {
                var path = new Path2D();
                s.slice(1).forEach(function(ring) {
                    ring.forEach(function(n, i) { var back = n < 0; if (back) n = -1 - n; var p = lines[n % 4][n >> 2][fine]; trace(path, p, back, i > 0); if (fine) p.forEach(function(q) { b = [Math.min(b[0], q[0]), Math.min(b[1], q[1]), Math.max(b[2], q[0]), Math.max(b[3], q[1])]; }); });
                    path.closePath();
                });
                return path;
            }), sub = typeof s[0] === 'number' && SplashData.Countries[code] && SplashData.Countries[code].Subs[s[0]];
            out.push({id: code + '/' + s[0], name: sub ? sub.Name : String(s[0]), path: paths[0], fine: paths[1], k: 1, tx: 0, ty: 0, box: b});
        });
    });
    var GRID = 60; out.lines = [];          // the lines in squares of the map, so only those in view are drawn
    ATLAS_LINES.forEach(function(style, kind) {
        var at = {}; lines[kind].forEach(function(l) {
            var k = Math.floor(l[1][0][0] / GRID) + ',' + Math.floor(l[1][0][1] / GRID), c = at[k] = at[k] || {kind: kind, paths: [new Path2D(), new Path2D()], box: [Infinity, Infinity, -Infinity, -Infinity]};
            l.forEach(function(p, fine) { trace(c.paths[fine], p, false, false); }); l[1].forEach(function(q) { c.box = [Math.min(c.box[0], q[0]), Math.min(c.box[1], q[1]), Math.max(c.box[2], q[0]), Math.max(c.box[3], q[1])]; });
        });
        Object.keys(at).forEach(function(k) { out.lines.push(at[k]); });
    });
    AtlasShapes.exact = out; AtlasShapes.all = AtlasShapes.world = null;
    if (Atlas) { Atlas.sub = null; AtlasLabel(null); Atlas.job = Atlas.worldJob = null; Atlas.host.querySelectorAll('.AtlasLand').forEach(function(c) { if (Atlas.lands.indexOf(c) < 0) c.remove(); }); AtlasDraw(); }          // the map is open already: drawn over as it is
}

function SetAirView(v) {
    AirView = v; var on = v === 'map' && document.getElementById('RoamModal').classList.contains('fly');
    document.getElementById('RoamModal').classList.toggle('atlas', on);
    document.querySelectorAll('#AirViews button').forEach(function(b) { var is = b.dataset.view === v; b.classList.toggle('active', is); b.setAttribute('aria-pressed', is); });
    if (on) AtlasOpen(); else AtlasClose();
}
function ShowAirports(v) { if (v === AirView) return; SetAirView(v); RoamFilter(); if (AirSky) AirportPics(AirSky.airs, true); }          // (the pictures have room only beside the list)
function AtlasClose() { if (!Atlas) return; cancelAnimationFrame(Atlas.raf); Atlas = null; document.getElementById('AirAtlas').textContent = ''; }
function AtlasOpen() {
    AtlasClose(); var R = Roam; if (!R || !R.air || !SplashData) return; AskBorders();
    var host = document.getElementById('AirAtlas'), cv = document.createElement('canvas'), pins = document.createElement('div'), tip = document.createElement('div'), zoom = document.createElement('div');
    pins.className = 'AtlasPins'; tip.className = 'AtlasTip'; zoom.className = 'AtlasZoom';
    zoom.innerHTML = '<button onclick="AtlasZoom(1.8)" title="Zoom in" aria-label="Zoom in">' + Ico('plus', 16) + '</button><button onclick="AtlasZoom(1 / 1.8)" title="Zoom out" aria-label="Zoom out">' + Ico('minus', 16) + '</button><button onclick="AtlasFit()" title="See every airport" aria-label="See every airport">' + Ico('fit', 16) + '</button>';
    var lands = [0, 1].map(function() { var c = document.createElement('canvas'); c.className = 'AtlasLand'; return c; }); host.append(lands[0], lands[1], cv, pins, tip, zoom);
    var A = Atlas = {host: host, cv: cv, g: cv.getContext('2d'), lands: lands, land0: null, job: null, dots: pins, tip: tip, x: 0, y: 0, z: 1, raf: 0, pins: [], hot: null, sub: null, has: {}, still: window.matchMedia('(prefers-reduced-motion: reduce)').matches};
    var pin = function(name, ll, i) {
        var m = /^\(([^)]+)\)/.exec(name), el = document.createElement('button'), sub = SubAt(ll), D = (Destinations.Airports || {})[name] || {}, p = {name: name, ll: ll, i: i, code: m ? m[1] : AirTown(name).split(',')[0] || name, p: ProjectToContinent(ll), el: el, rank: i === -1 ? 1e6 : (D.Stations || []).length, on: true};
        el.className = 'AtlasPin' + (i === -1 ? ' here' : ''); el.innerHTML = '<i></i><b>' + (i === -1 ? 'You are here' : EscapeHtml(p.code)) + '</b>'; el.setAttribute('aria-label', name);
        el.onclick = function() { if (A.moved) return; if (p.with && p.with.length > 1) AtlasFit(p.with); else if (i !== -1) RoamAirport(i); };
        el.onpointerenter = el.onpointermove = el.onfocus = function(e) { if (e.pointerType !== 'touch' && !A.to && !A.moved) AtlasHot(p); }; el.onpointerleave = function() { clearTimeout(A.rest); A.rest = setTimeout(function() { if (Atlas === A && A.hot === p && !el.matches(':hover')) AtlasHot(null); }, 140); };          // a moment's grace, so crossing the gap between a dot and its code changes nothing
        el.onblur = function() { if (Atlas === A && A.hot === p && !el.matches(':hover')) AtlasHot(null); };
        if (sub) A.has[sub.join('/')] = true; pins.appendChild(el); A.pins.push(p); return p;
    };
    R.airs.forEach(function(b, i) { pin(b.name, b.ll, i); }); A.here = pin(R.air.name, R.air.ll || R.ll, -1);
    A.pins.sort(function(a, b) { return b.rank - a.rank; });
    A.pins.forEach(function(q) { q.w = q.el.lastChild.offsetWidth; });
    AtlasDrag(A); AtlasSize(); AtlasFit(null, true);
}

function AtlasSize() {
    var A = Atlas; if (!A) return; var r = A.host.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
    A.W = Math.round(r.width); A.H = Math.round(r.height); A.dpr = dpr; A.cv.width = A.W * dpr; A.cv.height = A.H * dpr; A.inked = false;
    A.mx = Math.round(A.W * 0.25); A.my = Math.round(A.H * 0.25); var w = A.W + 2 * A.mx, h = A.H + 2 * A.my, d = Math.min(dpr, Math.sqrt(1e7 / (w * h)));          // the land is drawn this much past each side
    A.lands.forEach(function(c) { c.width = Math.round(w * d); c.height = Math.round(h * d); c.style.width = w + 'px'; c.style.height = h + 'px'; c.style.visibility = 'hidden'; }); A.land0 = A.job = null;
}
// Brings some of the airports (all when none are given) or a box of the map into view
function AtlasFit(pins, now, box) {
    var A = Atlas; if (!A) return; var all = !pins && !box, b = box || [Infinity, Infinity, -Infinity, -Infinity];
    if (!box) (pins || A.pins).forEach(function(q) { b = [Math.min(b[0], q.p[0]), Math.min(b[1], q.p[1]), Math.max(b[2], q.p[0]), Math.max(b[3], q.p[1])]; });
    var pad = Math.min(90, A.W * 0.14), z = Math.min((A.W - 2 * pad) / Math.max(0.01, b[2] - b[0]), (A.H - 2 * Math.min(pad, 60)) / Math.max(0.01, b[3] - b[1])), c = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
    if (all) { A.min = z * 0.8; A.land = b; if (A.W < A.H) { z *= 1.9; c = A.here.p; } }          // a tall screen starts closer, about where they are
    z = Math.max(A.min, Math.min(box ? 40 : 16, z)); AtlasGo(A.W / 2 - c[0] * z, A.H / 2 - c[1] * z, z, now);
}
function AtlasZoom(f, x, y, now, pace) {
    var A = Atlas; if (!A) return; var to = A.to || A, z = Math.max(A.min, Math.min(ATLAS_MAX, to.z * f)), k = z / to.z; if (x === undefined) { x = A.W / 2; y = A.H / 2; }
    AtlasGo(x - (x - to.x) * k, y - (y - to.y) * k, z, now, pace);
}
function AtlasGo(x, y, z, now, pace) {          // there at once, or gliding; a new place to go while it glides only changes where it is heading, so the wheel never makes it start over
    var A = Atlas, l = A.land;
    x = Math.max(A.W / 2 - l[2] * z, Math.min(A.W / 2 - l[0] * z, x)); y = Math.max(A.H / 2 - l[3] * z, Math.min(A.H / 2 - l[1] * z, y));          // never off the airports altogether
    if (now || A.still) { A.to = null; A.x = x; A.y = y; A.z = z; AtlasDraw(); return; }
    if (!A.to) A.t = performance.now() - 16; A.to = {x: x, y: y, z: z}; A.pace = pace || 110; AtlasWake();
}
function AtlasWake() { var A = Atlas; if (A && !A.raf) A.raf = requestAnimationFrame(function() { A.raf = 0; if (Atlas === A) AtlasStep(); }); }
function AtlasStep() {          // one frame: closer to where it is going, and some more of the land drawn
    var A = Atlas, o = A.to, t = performance.now();
    if (o) {
        var a = 1 - Math.exp(-Math.min(100, t - A.t) / A.pace), z0 = A.z, same = Math.abs(o.z / z0 - 1) < 1e-6, z = z0 * Math.pow(o.z / z0, a), u = same ? a : (z - z0) / (o.z - z0); A.t = t;          // (straight to its place on screen, as the zoom goes)
        A.x += (o.x - A.x) * u; A.y += (o.y - A.y) * u; A.z = z;
        if (Math.abs(Math.log(o.z / z)) < 0.002 && Math.hypot(o.x - A.x, o.y - A.y) < 0.5) { A.x = o.x; A.y = o.y; A.z = o.z; A.to = null; }
        AtlasDraw();
    }
    if (A.job) AtlasPaint(A.to ? 5 : 10); else if (!A.to && !AtlasShapes.world) AtlasPaint(5, true);
    if (A.to || A.job || !AtlasShapes.world) AtlasWake();
}

// Which airports are a dot of their own, which share one, and where there is room for a code: right of the dot, left, above or below it
function AtlasPlace() {
    var A = Atlas, taken = [], heads = [], hit = function(r) { return taken.some(function(t) { return r[0] < t[2] && r[2] > t[0] && r[1] < t[3] && r[3] > t[1]; }); };
    A.pins.forEach(function(q) {
        q.s = [q.p[0] * A.z, q.p[1] * A.z]; q.head = null; q.with = null; if (!q.on) return;
        var h = q === A.here ? null : heads.find(function(o) { return o !== A.here && Math.hypot(o.s[0] - q.s[0], o.s[1] - q.s[1]) < ATLAS_JOIN; });
        if (h) { q.head = h; h.with.push(q); } else { q.with = [q]; heads.push(q); }
    });
    heads.forEach(function(q) { var n = q.with.length > 1 ? 13 : 8; taken.push(q.box = [q.s[0] - n, q.s[1] - n, q.s[0] + n, q.s[1] + n]); });
    heads.forEach(function(q) {
        var n = q.with.length, w = q.w, h = ATLAS_TAG, x = q.s[0], y = q.s[1], d = 9, at = '';
        if (n === 1) [['r', x + d, y - h / 2], ['l', x - d - w, y - h / 2], ['t', x - w / 2, y - d - h], ['b', x - w / 2, y + d]].some(function(o) {
            var r = [o[1], o[2], o[1] + w, o[2] + h]; taken.splice(taken.indexOf(q.box), 1); var bad = hit(r); taken.push(q.box); if (bad && q !== A.here) return false; at = o[0]; taken.push(r); return true;
        });
        var cls = 'AtlasPin' + (q === A.here ? ' here' : '') + (n > 1 ? ' many' : '') + (at ? ' at-' + at : ' bare'); if (q.cls !== cls) q.el.className = q.cls = cls;
        var t = n > 1 ? String(n) : ''; if (q.num !== t) { q.num = t; q.el.firstChild.textContent = t; }
        q.el.setAttribute('aria-label', n > 1 ? n + ' airports: ' + q.with.map(function(o) { return o.code; }).join(', ') : q.name);
    });
    A.placed = A.z; A.pz = 0;
}

function AtlasLand(code) { var C = SplashData.Countries[code]; return C._atlas || (C._atlas = new Path2D(C.D)); }
// The land is a picture that is moved and scaled with the map, which costs next to nothing; a sharp one for where the map is, or is going, is drawn a few outlines a frame and takes its place when it is done. Where neither reaches yet, a small one of the whole continent shows
function AtlasJobFor(x, y, z, coarse, W, H, cv, d) {
    var g = cv.getContext('2d', {willReadFrequently: true}), A = Atlas, seen = [-x / z, -y / z, (W - x) / z, (H - y) / z], jobs = [], codes = Object.keys(SplashData.Countries);          // (drawn by the processor: how long a part took is known, and the graphics card is left to the moving)
    var flat = function() { g.setTransform(z * d, 0, 0, z * d, x * d, y * d); };
    var all = AtlasShapes(), inView = function(s) { return s.box[0] < seen[2] && s.box[2] > seen[0] && s.box[1] < seen[3] && s.box[3] > seen[1]; }, ink = function(s) { return A.has[s.id] ? '#f1f5f9' : '#cfd8e5'; };
    if (all.exact) {          // the seams between countries first, whose own versions of a border differ a little; then the land, then each line once
        all.lines.filter(function(l) { return l.kind === 2 && inView(l); }).forEach(function(l) { jobs.push(function() { flat(); g.strokeStyle = '#f1f5f9'; g.lineWidth = Math.max(0.35, 1 / z); g.stroke(l.paths[coarse ? 0 : 1]); }); });
        all.filter(inView).forEach(function(s) { jobs.push(function() { flat(); var p = AtlasPath(s, coarse); g.fillStyle = g.strokeStyle = ink(s); g.lineWidth = 0.7 / z; g.fill(p, 'evenodd'); g.stroke(p); if (s.k === 1 && !s.own) return; g.strokeStyle = ATLAS_LINES[0][0]; g.lineWidth = ATLAS_LINES[0][1] / z; g.stroke(p); }); });
        [1, 0, 2].forEach(function(kind) { all.lines.filter(function(l) { return l.kind === kind && inView(l); }).forEach(function(l) { jobs.push(function() { flat(); g.strokeStyle = ATLAS_LINES[kind][0]; g.lineWidth = ATLAS_LINES[kind][1] / z; g.stroke(l.paths[coarse ? 0 : 1]); }); }); });
        codes = []; all = [];
    }
    if (!coarse) codes.forEach(function(c) { jobs.push(function() { flat(); g.fillStyle = '#dde4ee'; g.fill(AtlasLand(c)); }); });          // under the finer outlines, which do not quite meet
    all.forEach(function(s) {
        if (!inView(s)) return;
        jobs.push(function() { var p = AtlasPath(s, coarse); g.setTransform(z * s.k * d, 0, 0, z * s.k * d, (x + s.tx * z) * d, (y + s.ty * z) * d); g.fillStyle = ink(s); g.fill(p, 'evenodd'); g.strokeStyle = '#8796ad'; g.lineWidth = 0.9 / (z * s.k); g.stroke(p); });
    });
    if (coarse) codes.forEach(function(c) { jobs.push(function() { flat(); g.strokeStyle = '#334155'; g.lineWidth = 1.3 / z; g.stroke(AtlasLand(c)); }); });
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, cv.width, cv.height); g.lineJoin = 'round';
    return {exact: !!AtlasShapes().exact, cv: cv, g: g, x: x, y: y, z: z, jobs: jobs, i: 0};
}
function AtlasPath(s, coarse) { if (!coarse && s.d && !s.fine) s.fine = new Path2D(s.d); return !coarse && s.fine || s.path; }
function AtlasPaint(ms, world) {          // goes on with the picture being drawn, for so many ms
    var A = Atlas, J = A.job, t = performance.now();
    if (world) {
        J = A.worldJob; if (!J) {
            var b = [Infinity, Infinity, -Infinity, -Infinity]; AtlasShapes().forEach(function(s) { b = [Math.min(b[0], s.box[0]), Math.min(b[1], s.box[1]), Math.max(b[2], s.box[2]), Math.max(b[3], s.box[3])]; });
            var z = 2000 / Math.max(b[2] - b[0], b[3] - b[1]), cv = document.createElement('canvas'), w = cv.width = Math.ceil((b[2] - b[0]) * z) + 4, h = cv.height = Math.ceil((b[3] - b[1]) * z) + 4;
            cv.className = 'AtlasLand'; J = A.worldJob = AtlasJobFor(2 - b[0] * z, 2 - b[1] * z, z, true, w, h, cv, 1);
        }
    }
    while (J.i < J.jobs.length) { J.jobs[J.i++](); if (ms < Infinity) { J.g.getImageData(0, 0, 1, 1); if (performance.now() - t > ms) break; } }          // (reading a dot back makes it draw now, so the time is true)
    if (J.i < J.jobs.length) return;
    J.jobs = []; if (world) { A.worldJob = null; AtlasShapes.world = J; A.host.prepend(J.cv); AtlasMove(); return; }
    var was = A.land0; A.land0 = J; A.job = null; AtlasMove(); J.cv.style.visibility = ''; if (was) was.cv.style.visibility = 'hidden';
}
function AtlasOver(J, x, y, z, pad) { var s = z / J.z, l = x - J.x * s, t = y - J.y * s, px = Atlas.W * pad, py = Atlas.H * pad; return l <= -px && t <= -py && l + (Atlas.W + 2 * Atlas.mx) * s >= Atlas.W + px && t + (Atlas.H + 2 * Atlas.my) * s >= Atlas.H + py; }          // does a picture reach past every side
function AtlasMove() {          // the pictures where the map is now, and a new one begun when this one is not sharp or will not reach
    var A = Atlas, put = function(J) { var s = A.z / J.z, x = A.x - J.x * s, y = A.y - J.y * s; if (s === 1) { x = Math.round(x * A.dpr) / A.dpr; y = Math.round(y * A.dpr) / A.dpr; } J.cv.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + s + ')'; }, W = AtlasShapes.world;
    var o = A.to || A, begin = function() { A.job = AtlasJobFor(o.x + A.mx, o.y + A.my, o.z, o.z < A.min * 3.2, A.W + 2 * A.mx, A.H + 2 * A.my, A.lands[A.land0 && A.land0.cv === A.lands[0] ? 1 : 0], A.lands[0].width / (A.W + 2 * A.mx)); };
    if (!A.land0) { begin(); AtlasPaint(Infinity); return; }
    put(A.land0); if (W) { if (W.cv.parentNode !== A.host) A.host.prepend(W.cv); put(W); W.cv.style.visibility = AtlasOver(A.land0, A.x, A.y, A.z, 0) ? 'hidden' : ''; }
    var J = A.job, off = J && Math.abs(Math.log(J.z / o.z));
    if (J ? off > 0.8 || (!off && !AtlasOver(J, o.x, o.y, o.z, 0)) : A.land0.z !== o.z || A.land0.exact !== !!AtlasShapes().exact || !AtlasOver(A.land0, o.x, o.y, o.z, 0.08)) begin();
    if (A.job) AtlasWake();
}
function AtlasDraw() {
    var A = Atlas; if (!A) return; var g = A.g, z = A.z, d = A.dpr;
    if (!A.placed || (!A.to ? A.placed !== z : Math.abs(Math.log(A.placed / z)) > 0.25)) AtlasPlace();
    AtlasMove();
    if (A.pz !== z || Math.abs(A.x - A.px) > A.W * 0.5 || Math.abs(A.y - A.py) > A.H * 0.5) {          // the dots move together while it is dragged; only those on the map or near it are there at all
        A.pz = z; A.px = A.x; A.py = A.y;
        A.pins.forEach(function(q) {
            var x = q.p[0] * z + A.x, y = q.p[1] * z + A.y, no = !q.on || !!q.head || x < -A.W * 0.6 || y < -A.H * 0.6 || x > A.W * 1.6 || y > A.H * 1.6;
            if (q.el.hidden !== no) q.el.hidden = no; if (!no) q.el.style.transform = 'translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px)';
        });
    }
    A.dots.style.transform = 'translate(' + (A.x - A.px) + 'px,' + (A.y - A.py) + 'px)';
    var fly = A.hot && A.hot !== A.here && A.hot.with && A.hot.with.length === 1;
    if (A.inked) { g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, A.cv.width, A.cv.height); } A.inked = !!(A.sub || fly); g.lineJoin = 'round';
    if (A.sub) { var s = A.sub, q = AtlasPath(s, z < A.min * 3.2); g.setTransform(z * s.k * d, 0, 0, z * s.k * d, (A.x + s.tx * z) * d, (A.y + s.ty * z) * d); g.fillStyle = '#bfdbfe'; g.fill(q, 'evenodd'); g.strokeStyle = '#2563eb'; g.lineWidth = 2 / (z * s.k); g.stroke(q); }
    if (fly) {          // the flight there
        g.setTransform(d, 0, 0, d, A.x * d, A.y * d); g.beginPath(); (A.hot.arc = A.hot.arc || TripArc(A.here.ll, A.hot.ll).map(ProjectToContinent)).forEach(function(p, i) { g[i ? 'lineTo' : 'moveTo'](p[0] * z, p[1] * z); });
        g.strokeStyle = '#fff'; g.lineWidth = 6; g.stroke(); g.strokeStyle = '#2563eb'; g.lineWidth = 3; g.stroke();
    }
    if (A.hot) AtlasTip();
}

function AtlasHot(q) {
    var A = Atlas; if (!A || A.hot === q) return; if (A.hot) A.hot.el.classList.remove('hot'); A.hot = q; A.tip.classList.remove('show'); if (q && A.sub) { A.sub = null; AtlasLabel(null); }
    if (q) {
        q.el.classList.add('hot'); WithPhoto(AtlasPhoto(q), function(photo) { if (Atlas === A && A.hot === q) AtlasCard(q, photo); });
    }
    if (!A.to) AtlasDraw();
}
var ATLAS_WARM_PX = 90;
function AtlasPhoto(q) { var D = !(q.with && q.with.length > 1) && (Destinations.Airports || {})[q.name]; return D ? SmallPhoto(DestImageFile(D) || '', 640) : null; }
function AtlasCard(q, photo) {          // once its picture is ready to paint
    var A = Atlas, many = q.with && q.with.length > 1;
    A.tip.innerHTML = many ? '<div class="AtlasMany">' + q.with.slice(0, 8).map(function(o) { return AirName(o.name); }).join('') + (q.with.length > 8 ? '<small>and ' + (q.with.length - 8) + ' more</small>' : '') + '</div>' : (photo ? '<img src="' + EscapeHtml(photo) + '" decoding="sync" referrerpolicy="no-referrer" alt="">' : '') + '<div>' + AirMap(q.name) + AirName(q.name, AirTown(q.name)) + AirFlag(q.name) + '</div>';
    AtlasTip(); A.tip.classList.add('show');
}
function AtlasTip() {          // above the dot, or below it near the top, always on the map
    var A = Atlas, t = A.tip, q = A.hot, x = A.x + q.p[0] * A.z, y = A.y + q.p[1] * A.z, w = t.offsetWidth, h = t.offsetHeight, up = y - h - 24 > 6, free = y + 24 + h < A.H - 6;
    if (!up && !free) { x += x > A.W / 2 ? -w / 2 - 64 : w / 2 + 64; y = Math.max(6, Math.min(A.H - h - 6, y - h / 2)); } else y = up ? y - h - 24 : y + 24;
    t.style.transform = 'translate(' + Math.round(Math.max(6, Math.min(A.W - w - 6, x - w / 2))) + 'px,' + Math.round(y) + 'px)';
}

function AtlasSubAt(x, y) {
    var A = Atlas, px = (x - A.x) / A.z, py = (y - A.y) / A.z;
    return AtlasShapes().find(function(s) { return px >= s.box[0] && px <= s.box[2] && py >= s.box[1] && py <= s.box[3] && A.g.isPointInPath && (A.g.setTransform(1, 0, 0, 1, 0, 0), A.g.isPointInPath(s.fine || s.path, (px - s.tx) / s.k, (py - s.ty) / s.k, 'evenodd')); }) || null;
}
function AtlasDrag(A) {          // one finger or the mouse moves it, two fingers or the wheel zoom it
    var at = {}, was = null, h = A.host, loc = function(e) { var r = h.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    var mid = function() { var k = Object.keys(at), a = at[k[0]], b = at[k[1]]; return b ? {x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, d: Math.hypot(a[0] - b[0], a[1] - b[1])} : {x: a[0], y: a[1], d: 0}; };
    h.onpointerdown = function(e) { if (e.target.closest('.AtlasZoom') || e.button) return; at[e.pointerId] = loc(e); was = mid(); if (Object.keys(at).length === 1) A.moved = false; };
    h.onpointermove = function(e) {
        if (!at[e.pointerId]) {
            if (e.pointerType === 'touch' || A.to) return; var p = loc(e), close = null, cd = ATLAS_WARM_PX; A.pins.forEach(function(q) { if (!q.with || q.with.length > 1 || q === A.here) return; var d = Math.hypot(A.x + q.p[0] * A.z - p[0], A.y + q.p[1] * A.z - p[1]); if (d < cd) { cd = d; close = q; } });
            if (close && close !== A.warm) { A.warm = close; var ph = AtlasPhoto(close); if (ph) PhotoOf(ph); }          // the picture of the one the pointer is coming up to
            if (A.hot) return; var          // (an airport has it until it is let go)
                s = e.target === A.cv ? AtlasSubAt(p[0], p[1]) : null; if (s === A.sub) return;
            A.sub = s; h.title = ''; A.cv.style.cursor = s ? 'pointer' : ''; AtlasLabel(s); AtlasDraw(); return;
        }
        at[e.pointerId] = loc(e); var m = mid(); if (!A.moved && !m.d && Math.hypot(m.x - was.x, m.y - was.y) < 5) return;
        if (!A.moved) { A.moved = true; AtlasHot(null); A.sub = null; AtlasLabel(null); try { h.setPointerCapture(e.pointerId); } catch (x) {} h.classList.add('dragging'); }
        var k = m.d && was.d ? Math.max(A.min, Math.min(ATLAS_MAX, A.z * m.d / was.d)) / A.z : 1; AtlasGo(m.x - (was.x - A.x) * k, m.y - (was.y - A.y) * k, A.z * k, true); was = m;
    };
    h.onpointerup = h.onpointercancel = function(e) {
        if (!at[e.pointerId]) return; var p = at[e.pointerId]; delete at[e.pointerId]; h.classList.remove('dragging'); if (Object.keys(at).length) { was = mid(); return; }
        if (!A.moved && e.type === 'pointerup' && e.target === A.cv) { var s = AtlasSubAt(p[0], p[1]); if (s) AtlasFit(null, false, s.box); }
        setTimeout(function() { A.moved = false; }, 0);
    };
    h.onpointerleave = function() { if (Atlas === A && A.sub) { A.sub = null; AtlasLabel(null); AtlasDraw(); } };
    h.onwheel = function(e) { e.preventDefault(); if (e.target.closest('.AtlasZoom')) return; var p = loc(e); if (A.hot) AtlasHot(null); if (A.sub) { A.sub = null; AtlasLabel(null); }          // nothing pops up while it moves
        AtlasZoom(Math.exp(-Math.max(-120, Math.min(120, e.deltaY * (e.deltaMode ? 30 : 1))) * (e.ctrlKey ? 0.012 : 0.004)), p[0], p[1], false, 65);
    };
}
function AtlasLabel(s) { var A = Atlas; if (!A) return; var el = A.name || (A.name = A.host.appendChild(Object.assign(document.createElement('div'), {className: 'AtlasName'}))); el.textContent = s ? s.name : ''; }
// The search: only what it names stays on the map, brought into view
function AtlasFilter(q) {
    var A = Atlas; if (!A || A.q === q) return; var first = A.q === undefined; A.q = q; A.placed = 0; A.sub = null; AtlasLabel(null);
    A.pins.forEach(function(p) { p.on = p === A.here || !q || (p.name + ' ' + AirTown(p.name)).toLowerCase().indexOf(q) !== -1; });
    var on = A.pins.filter(function(p) { return p.on && p !== A.here; }); AtlasHot(null); AtlasDraw(); clearTimeout(A.find);
    if (!first || q) A.find = setTimeout(function() { if (Atlas !== A) return; if (!q) AtlasFit(); else if (on.length) AtlasFit(on); }, 250);
}
window.addEventListener('resize', Debounce(function() { if (Atlas) { AtlasSize(); AtlasFit(null, true); } }, 200));

// An airport picked from the list: its picture, and the button that flies there
function RoamAirport(i) { var B = Roam && Roam.airs[i]; if (B) RoamWelcome(B.name, i); }

// The window's list narrowed to what the search names: a line by its name, or a direction by where it goes
function RoamFilter() {
    var q = document.getElementById('RoamSearch').value.trim().toLowerCase();
    var all = 0, picks = {mode: [], op: []}; document.querySelectorAll('#RoamPicks [aria-pressed="true"]').forEach(function(b) { picks[b.dataset.kind].push(b.dataset.v); });
    var picked = function(g) { return ['mode', 'op'].every(function(k) { return !picks[k].length || picks[k].indexOf(g.dataset[k]) !== -1; }); };
    document.querySelectorAll('#RoamMenuList .RoamLineGrp').forEach(function(g) {
        var hit = 0, head = g.querySelector('.RoamLineHead'), op = g.closest('.RoamOp'), ht = (head ? head.textContent + ' ' : '') + (op ? op.querySelector('.RoamOpHead b').textContent + ' ' : '');
        g.querySelectorAll('.RoamDir').forEach(function(b) { var on = !q || (ht + b.textContent).toLowerCase().indexOf(q) !== -1; b.hidden = !on; hit += on; });
        if (!picked(g)) hit = 0; g.hidden = !hit; all += hit;
    });
    document.querySelectorAll('#RoamMenuList .RoamOp').forEach(function(o) { var n = o.querySelectorAll('.RoamLineGrp:not([hidden])').length; o.hidden = !n; o.querySelector('.RoamOpHead small').textContent = n + ' line' + (n === 1 ? '' : 's'); });
    document.getElementById('RoamMenuList').classList.toggle('Searching', !!q);
    var none = document.querySelector('#RoamMenuList .RoamNoHit'); if (none) none.hidden = !!all || !(q || picks.mode.length || picks.op.length);
    AtlasFilter(q);
}

// A flight from the airport the traveller is at to another, the whole of it in view
function RoamFly(i) {
    var R = Roam, B = R && R.airs[i]; if (!B) return;
    RoamHide();
    var path = TripArc(R.ll, B.ll), d = TripDist(R.ll, B.ll), min = TRIP_FLY[2] + d / 1000 / TRIP_FLY[1] * 60;
    R.fly = path; R.flyTo = B.name; R.plane = L.marker(path[0], {pane: 'tripVehiclePane', interactive: false, icon: L.divIcon({className: 'TripPlane', html: TripPlaneSvg(), iconSize: [30, 30], iconAnchor: [15, 15]})}).addTo(LMap);
    R.layer.addLayer(L.polyline(path, {pane: 'tripPane', interactive: false, color: FlightColor(), flight: true, weight: 2.5, dashArray: '7 8'}));
    TurnAlong(R.plane, path);
    var bn = document.getElementById('RoamBanner'); bn.className = 'show'; bn.innerHTML = '<span class="RoamPlace"><small>Flying to</small><b>' + EscapeHtml(B.name) + '</b></span><button class="RoamChip RoamSkip" onclick="RoamSkip()">Fast-forward' + Ico('forward', 14) + '</button>';
    Travel.zoom = 4; TravelSync(); TravelView(); TravelRoute([[path, '#334155', true]]);
    RoamMove(path, Math.max(TRIP_RIDE_S[1], Math.min(TRIP_RIDE_S[2], min * TRIP_RIDE_S[0])) * 0.75, null, 'plane', function() { Travel.zoom = 11; RoamAt(B.ll); RoamWelcome(B.name); });
}

// Walking: held keys move the traveller across the screen; a click walks them there
document.addEventListener('keydown', function(e) {
    var k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (!ROAM_KEYS[k] || !RoamOnFoot() || e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) return;
    e.preventDefault(); RoamHeld[k] = 1;
    if (!Roam.stepping) { Roam.tok++; Roam.stepping = true; RoamStep(Roam, Roam.tok, performance.now()); }
});
document.addEventListener('keyup', function(e) { delete RoamHeld[e.key.length === 1 ? e.key.toLowerCase() : e.key]; });
window.addEventListener('blur', function() { RoamHeld = {}; });
function RoamStep(R, tok, last) {
    requestAnimationFrame(function(now) {
        var dx = 0, dy = 0; Object.keys(RoamHeld).forEach(function(k) { dx += ROAM_KEYS[k][0]; dy += ROAM_KEYS[k][1]; });
        if (Roam !== R || R.tok !== tok || !RoamOnFoot() || !Object.keys(RoamHeld).length) { R.stepping = false; if (Roam === R && R.tok === tok) FeelStill(R.ll); return; }
        var l = Math.hypot(dx, dy), step = l ? ROAM_WALK_PX * Math.min(0.1, (now - last) / 1000) / l : 0, c = LMap.containerPointToLatLng(LMap.latLngToContainerPoint(R.ll).add([dx * step, dy * step]));
        R.ll = [c.lat, c.lng]; R.dot.setLatLng(R.ll); LMap.panTo(R.ll, {animate: false}); TravelAt(R.ll); RoamNear(); FeelMove(R.ll, 'walk');
        RoamStep(R, tok, now);
    });
}

function RoamWalkTo(to, then) {
    var R = Roam, px = LMap.latLngToContainerPoint(R.ll).distanceTo(LMap.latLngToContainerPoint(to));
    R.tok++; CloseRoamMenu();
    RoamMove([R.ll, to], Math.max(0.3, px / ROAM_WALK_PX), null, 'dot', then || function() {});
}

// Every way to leave a station by train: each line, each way, as far as it runs (back to its first stop, or where it turns back)
function RoamDirections(gid) {
    var out = [], seen = {};
    Registry.forEach(function(Ln) {
        if (LineSwitchedOff(Ln)) return;
        (Ln.Patterns || []).forEach(function(P) {
            var C = P.Ride && RideCycle(P.Ride.Key); if (C && C.first !== P) return;          // a train that changes line: once, round its whole run
            var raw = [], st = C ? C.st : (P.Stations || []).filter(function(k, i) { return Stations[k] && Stations[k].Location && raw.push(i); }), n = st.length, base = function(j) { return StationGroupBase(st[(j + n) % n]); }, as = function(j) { return C ? C.ln[(j + n) % n] : Ln; };
            for (var i = 0; i < n && n > 1; i++) {
                if (base(i) !== gid || LineSwitchedOff(as(i))) continue;
                var seq = [st[i]], lines = [as(i)];
                for (var j = i + 1; seq.length <= n; j++) {          // a terminus whose trains change platforms ends the run there, as does a line switched off
                    if (base(j) === base(j - 1)) break;
                    seq.push(st[j % n]); lines.push(as(j));
                    if ((!C && !(j % n)) || base(j - 1) === base(j + 1) || LineSwitchedOff(as(j))) break;
                }

                if (seq.length < 2) continue;
                var on = [], more = C ? null : lines.slice(0, -1);          // where along it the train may run on as another line
                if (P.Through && !C) for (var k = 1; k < seq.length; k++) ThroughFrom(P, raw[(i + k) % n]).forEach(function(t) { on.push({k: k, t: t}); });
                var all = on.filter(function(o) { return o.t.every && o.k === seq.length - 1; }), used = [Ln], runs = [P];          // runs: the services it has been
                while (on.length === 1 && all.length === 1 && runs.indexOf(all[0].t.P) === -1) {          // every train does: one run
                    var t = all[0].t, z = ThroughRun(t), at = seq.length - 1; used.push(t.ln); runs.push(t.P);
                    seq = seq.concat(z.seq); z.seq.forEach(function() { more.push(t.ln); });
                    on = ThroughFrom(t.P).map(function(u) { for (var k = at + 1; k < seq.length; k++) if (t.P.Stations[u.i] === seq[k] && (k < seq.length - 1 || u.i === z.end)) return {k: k, t: u}; }).filter(Boolean);
                    all = on.filter(function(o) { return o.t.every && o.k === seq.length - 1; });
                }
                var M = as(i), to = StopLabel(seq[seq.length - 1]), key = M.Id + '|' + to;
                if (seen[key]) continue;
                seen[key] = 1;
                out.push({line: M, seq: seq, lines: C ? lines.slice(0, -1) : used.length > 1 ? more : null, on: on, to: to, enter: TrainEntry.bind(null, st, i, as, !!C)});
            }
        });
    });

    return out.sort(function(a, b) { return String(a.line.Name).localeCompare(String(b.line.Name)) || a.to.localeCompare(b.to); });
}

// The traveller (the dot), the train or both moving along a path
function RoamMove(path, secs, ease, who, done) {
    var R = Roam, tok = R.tok, cum = [0], last = performance.now(), el = 0;
    for (var k = 1; k < path.length; k++) cum.push(cum[k - 1] + TripDist(path[k - 1], path[k]));
    var frame = function(now) {
        if (Roam !== R || R.tok !== tok) return;
        el += (now - last) / 1000 * (R.fast ? TRIP_FAST : 1); last = now;          // fast-forwarded, the time runs faster
        var f = Math.min(1, el / secs), at = PathAt(path, cum, (ease ? ease(f) : f) * cum[cum.length - 1]);
        if (who === 'plane' && R.plane) TurnMarker(PlaceFine(R.plane, at.p), at);
        if ((who === 'train' || who === 'both') && R.train) R.train.at(at.p, R.fast ? 20000 : 0);
        if (who !== 'train') { var how = who === 'both' ? 'ride' : who === 'plane' ? 'fly' : 'walk', Ln = who === 'both' ? RoamLineNow() : null; FeelMove(at.p, how, Ln); }
        if (who !== 'train') { R.ll = at.p; TravelAt(at.p); }
        if (who === 'dot' || who === 'both') { R.dot.setLatLng(at.p); if (!Travel.free) TravelPan(at.p); RoamNear(); }
        if (f < 1) requestAnimationFrame(frame); else { if (who === 'both') Feel.last = at.p; else if (who !== 'train') FeelStill(at.p); done(); }
    };
    requestAnimationFrame(frame);
}

// Aboard: the train comes in while the traveller waits where they are, they walk into it, then it runs stop by stop to the end of the line, or until the traveller gets off
function RoamBoard(i) {
    var R = Roam, d = R && R.dirs[i]; if (!d) return;
    CloseRoamMenu(); RoamBoardAt(d);
}

function RoamBoardAt(d) {
    var R = Roam;
    var parts = TripRunParts(d.line, d.seq, d.lines), run = [].concat.apply([], parts.map(function(p) { return p.path; }));
    RoamHide(); R.dock = TripStopAt(d.seq[0], run); R.dot.setLatLng(R.ll).setStyle({opacity: 1, fillOpacity: 1});
    var tok = R.tok, appr = d.enter(R.ll);
    R.on = d.on || []; R.appr = appr; R.at = null; R.line = d.line; R.lines = d.lines; R.seq = d.seq; R.k = 0; R.off = d.seq.length - 1; R.moving = false;
    TripPanes();
    R.train = TrainOn(d.line, (appr || []).concat(TripPlatformEnds(run, d.seq))); R.train.at(appr ? appr[0] : R.dock);
    TravelSync(); TravelView(); TravelAhead(run); TravelRoute(parts.map(function(p) { return [p.path, p.line.Color]; })); RoamShowLine(); ScheduleLineBadges();
    var go = function() { setTimeout(function() { if (Roam === R && R.tok === tok) RoamHop(); }, ROAM_DWELL_MS / (R.fast ? TRIP_FAST : 1)); };
    var walk = function() {
        var px = LMap.project(R.ll, TravelMaxZoom()).distanceTo(LMap.project(R.dock, TravelMaxZoom())); if (px <= 4) return go();
        RoamMove([R.ll, R.dock], Math.max(0.3, Math.min(4, px / ROAM_WALK_PX)), null, 'dot', go);
    };
    if (appr) RoamMove(appr, TRIP_RIDE_S[3], function(f) { return 1 - (1 - f) * (1 - f); }, 'train', walk);
    else walk();
}

function RoamHop() {
    var R = Roam; if (R.k >= R.off) return RoamAlight();
    if (R.fast) return RoamRush();
    var tok = R.tok, a = R.seq[R.k], b = R.seq[R.k + 1], M = R.lines ? R.lines[R.k] : R.line, min = TripDist(Stations[a].Location, Stations[b].Location) * 1.2 / ((TRIP_KMH[R.line.ModeId] || 40) * 1000 / 60) + 0.5;
    R.dot.setStyle({opacity: 0, fillOpacity: 0});          // aboard, the train is the traveller
    R.k++; R.moving = true; RoamShowLine();
    RoamMove(TripRidePath(M, [a, b]), Math.max(ROAM_HOP_S[0], Math.min(ROAM_HOP_S[1], min * TRIP_RIDE_S[0])), function(f) { return f * f * (3 - 2 * f); }, 'both', function() {
        R.moving = false;
        if (R.k >= R.off) return RoamAlight();
        RoamShowLine();
        setTimeout(function() { if (Roam === R && R.tok === tok) RoamHop(); }, ROAM_DWELL_MS / (R.fast ? TRIP_FAST : 1));
    });
}

// The lines a run may go on as, by name, or how many
function ThroughNames(on, Ln) {          // on the same line: where to
    var each = function(x, i, a) { return a.indexOf(x) === i; }, own = on.filter(function(o) { return o.t.ln === Ln; }).map(ThroughTo).filter(each), a = on.filter(function(o) { return o.t.ln !== Ln; }).map(function(o) { return EscapeHtml(o.t.ln.Name); }).filter(each);
    return [own.length && 'to ' + (own.length > 2 ? own.length + ' other ends' : own.join(' or ')), a.length && 'as ' + (a.length > 2 ? a.length + ' other lines' : a.join(' or '))].filter(Boolean).join(', or ');
}

function ThroughTo(o) { var s = ThroughRun(o.t).seq; return s.length ? EscapeHtml(StopLabel(s[s.length - 1])) : ''; }

// Staying aboard where some trains run on as another line: the ride goes on along it, to its end
function RoamStay(i) {
    var R = Roam, o = R && R.line && R.on[i]; if (!o || R.fast || o.k < R.k) return;
    var z = ThroughRun(o.t); if (!z.seq.length) return;
    R.lines = (R.lines || R.seq.slice(0, -1).map(function() { return R.line; })).slice(0, o.k).concat(z.seq.map(function() { return o.t.ln; }));
    R.seq = R.seq.slice(0, o.k + 1).concat(z.seq); R.off = R.seq.length - 1; R.on = [];
    var parts = TripRunParts(R.line, R.seq, R.lines), run = [].concat.apply([], parts.map(function(p) { return p.path; }));
    if (R.train) R.train.remove();
    R.train = TrainOn(R.line, (R.appr || []).concat(TripPlatformEnds(run, R.seq))); R.train.at(R.k || R.moving ? R.ll : R.dock, 1e9);
    TravelAhead(run); TravelRoute(parts.map(function(p) { return [p.path, p.line.Color]; })); RoamShowLine(); ScheduleLineBadges();
}

// The flight, or the ride to the stop being got off at, fast-forwarded
function RoamSkip() {
    var R = Roam; if (!R || !(R.fly || R.line) || R.fast) return;
    R.fast = true;
    var b = document.querySelector('#RoamBanner .RoamSkip'); if (b) { b.disabled = true; b.textContent = 'Fast-forwarding'; }
    if (R.line && R.moving) RoamRush();
}

// Fast-forwarded aboard: straight on from wherever the train is to the stop being got off at, calling nowhere between
function RoamRush() {
    var R = Roam, tok = ++R.tok, was = R.moving, from = was ? R.k - 1 : R.k, seq = R.seq.slice(from, R.off + 1), path = TripRunPath(R.line, seq, R.lines && R.lines.slice(from, R.off)), min = 0, j = 0;
    for (var k = 1; k < seq.length; k++) min += TripDist(Stations[seq[k - 1]].Location, Stations[seq[k]].Location) * 1.2 / ((TRIP_KMH[R.line.ModeId] || 40) * 1000 / 60) + 0.5;
    if (was) { path.forEach(function(p, k) { if (TripDist(p, R.ll) < TripDist(path[j], R.ll)) j = k; }); path = [R.ll].concat(path.slice(j + 1)); }          // on from mid-hop
    R.dot.setStyle({opacity: 0, fillOpacity: 0}); R.k = R.off; R.moving = true; RoamShowLine();
    RoamMove(path, Math.max(ROAM_HOP_S[0], Math.min(TRIP_RIDE_S[2], min * TRIP_RIDE_S[0])), was ? function(f) { return 1 - (1 - f) * (1 - f); } : function(f) { return f * f * (3 - 2 * f); }, 'both', function() { if (Roam === R && R.tok === tok) { R.moving = false; RoamAlight(); } });
}

// Off where the train stopped
function RoamAlight() { var R = Roam, hop = R.k && TripRidePath(R.lines ? R.lines[R.k - 1] : R.line, [R.seq[R.k - 1], R.seq[R.k]]); RoamAt(hop && hop.length ? TripAlightAt({path: hop, stops: [R.seq[R.k]]}) : R.ll); }

// Arriving at a destination (an airport landed at, or a place the station got off at serves): a welcome with its picture, the picture opening where it comes from
// The same window shows an airport to fly to (fly: its place in the list)
// The welcome for a place the traveller set out for (a trip's destination or a flight's airport), never one merely passed by
function RoamWelcome(name, fly) {
    var cat = Roam && Object.keys(Destinations || {}).find(function(c) { return Destinations[c][name]; }), go = fly !== undefined; if (!cat) { if (go) RoamFly(fly); return; }
    var best = {cat: cat, name: name, d: Destinations[cat][name]};
    var d = best.d, file = DestImageFile(d), link = DestImageLink(d) || (/^https?:/.test(DestImageSource(d) || '') ? DestImageSource(d) : null), credit = DestImageSource(d), img = '';
    if (file) { var a = ImageAttrs(DEST_IMAGE_BASE, file); img = '<img src="' + a.src + '" ' + a.extra + ' alt="' + EscapeHtml(best.name) + '">'; if (link) img = '<a href="' + EscapeHtml(link) + '" target="_blank" rel="noopener" title="Open where this picture comes from">' + img + '</a>'; }
    var under = best.cat === 'Airports' ? '' : EscapeHtml(GetDestCategoryConfig(best.cat).label || ''), from = credit && !/^https?:/.test(credit) ? '<span class="RoamCredit">Image: ' + EscapeHtml(credit) + '</span>' : '';          // (an airport's name says what it is)
    var el = document.getElementById('RoamWelcome'), place = best.cat === 'Airports' ? AirTown(name) : '';
    el.innerHTML = '<div class="RoamWelcomeCard">' + (img ? '<div class="RoamWelcomeImg">' + img + '</div>' : '') + (go ? '<button class="RoamFlyHere' + (img ? '' : ' flat') + '" onclick="CloseRoamWelcome(); RoamFly(' + fly + ')">' + Ico('plane', 24) + 'Fly Here</button>' : '') + '<button class="RoamWelcomeX" onclick="CloseRoamWelcome()" title="Close" aria-label="Close">' + Ico('close', 20) + '</button><div class="RoamWelcomeText">' + (best.cat === 'Airports' ? AirMap(name) : '') + '<div>' + (go ? '' : '<small>Welcome to</small>') + '<b>' + EscapeHtml(best.name) + '</b>' + (place ? '<em>' + AirFlag(name) + EscapeHtml(place) + '</em>' : '') + (under ? '<span>' + under + '</span>' : '') + '</div>' + from + (go ? '' : '<button class="PopupAction Primary" onclick="CloseRoamWelcome()">Keep exploring</button>') + '</div></div>';
    document.body.classList.add('welcoming'); if (go) el.querySelector('.RoamFlyHere').focus({preventScroll: true});
}

function CloseRoamWelcome() { document.body.classList.remove('welcoming'); }

// A ride's route drawn on through its first and last platforms to their far ends
function TripPlatformEnds(path, stops) {
    if (!path || path.length < 2) return path;
    var out = path.slice(), reach = function(at, from, k) {
        var sp = Stations[k] && Stations[k].Span, c = Math.cos(at[0] * Math.PI / 180), ux = (at[1] - from[1]) * c, uy = at[0] - from[0], l = Math.hypot(ux, uy); if (!sp || !l) return null;
        var t = Math.max.apply(null, sp.map(function(e) { return ((e[1] - at[1]) * c * ux + (e[0] - at[0]) * uy) / l; }));
        return t * 111320 > 2 ? [at[0] + uy / l * t, at[1] + ux / l * t / c] : null;
    };
    var a = reach(path[0], path[1], stops[0]), b = reach(path[path.length - 1], path[path.length - 2], stops[stops.length - 1]);
    if (a) out.unshift(a);
    if (b) out.push(b);
    return out;
}

// The point of a path nearest to a place
function TripOnPath(path, q) {
    var k = Math.cos(q[0] * Math.PI / 180), best = path[path.length - 1], bd = Infinity;
    for (var i = 1; i < path.length; i++) {
        var a = path[i - 1], b = path[i], dx = (b[1] - a[1]) * k, dy = b[0] - a[0], l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, ((q[1] - a[1]) * k * dx + (q[0] - a[0]) * dy) / l)) : 0;
        var p = [a[0] + dy * t, a[1] + (b[1] - a[1]) * t], d = Math.pow((p[1] - q[1]) * k, 2) + Math.pow(p[0] - q[0], 2);
        if (d < bd) { bd = d; best = p; }
    }
    return best;
}

// A stop's folded lines all named, in the list
var ROAM_TAGS = 175, ROAM_ROW = 236;          // px its transfers take before modes are folded, and what they and the stop's name have between them
function RoamUnfold(i) { var R = Roam; if (R && R.line) { R.unfold = R.seq[i]; RoamShowLine(); } }

// Up top the stop the train is at or heading for (the next one shown only once it leaves), and the line's stops in the card: any stop ahead can be picked to get off at
function RoamShowLine() {
    var R = Roam, name = function(k) { return EscapeHtml(StopLabel(k)); }, here = !R.moving, Ln = RoamLineNow(), as = function(i) { return R.lines ? R.lines[Math.min(i, R.lines.length - 1)] : R.line; };
    if (R.train) R.train.paint(Ln.Color);          // the train runs on as another line: in that line's color

    var bn = document.getElementById('RoamBanner');
    bn.className = 'show ride'; bn.style.setProperty('--line', Ln.Color);
    bn.innerHTML = '<span class="RoamPlace"><small>' + BadgeTag(BadgeOf(Ln)) + '<em>' + (here ? (R.k ? 'Now at' : 'Boarding at') : 'Next stop') + '</em></small><b>' + name(R.seq[R.k]) + '</b><span class="RoamTags">' + StationTags(StationGroupBase(R.seq[R.k]), 230, null, Ln) + '</span></span>' +
        (R.off > R.k ? '<button class="RoamOff" onclick="RoamGetOff(' + R.k + ')">' + (here ? 'Get off here' : 'Get off at next stop') + '</button>' : '<span class="RoamOffing">Getting off</span>') + '<button class="RoamChip RoamSkip" onclick="RoamSkip()" title="Ride on fast to where you get off"' + (R.fast ? ' disabled>Fast-forwarding' : '>Fast-forward' + Ico('forward', 14)) + '</button>';
    RoamCard('<div class="RoamHead"><div><small>Aboard, to ' + name(R.seq[R.seq.length - 1]) + '</small><b>' + TripLineTag(Ln) + '</b></div><button class="DestBrowseClose" onclick="StopRoam()" title="Stop exploring" aria-label="Stop exploring">' + Ico('close', 14) + '</button></div>' + RoamOnward() + '<div class="RoamPickHint">Click any stop below to get off there</div><ol class="RoamStops" style="--line:' + Ln.Color + '">' + R.seq.map(function(k, i) {
        var x = RoamTransfers(k, as(i)).filter(function(M) { return (!R.lines || R.lines.indexOf(M) === -1) && (Modes[M.ModeId] || {}).Name !== 'Peoplemover'; }), turn = R.lines && i && i < R.lines.length && as(i) !== as(i - 1);          // turn: the train runs on from here as another line
        return '<li class="' + (i < R.k ? 'past' : i === R.k ? (here ? 'now' : 'next') : '') + (i === R.off ? ' off' : '') + (x.length ? ' xfer' : '') + '" style="--line:' + as(i).Color + '"' + (i >= R.k ? ' onclick="RoamGetOff(' + i + ')" title="Get off here"' : '') + '>' + name(k) + (turn ? '<span class="RoamBecomes">becomes ' + TripLineTag(as(i)) + '</span>' : '') + (x.length ? '<span class="RoamXfer">' + TagRow(x, R.unfold === k ? Infinity : Math.max(60, Math.min(ROAM_TAGS, ROAM_ROW - NameWidth(StopLabel(k), {px: 13.5, wt: 600, pad: 0}))), 'RoamUnfold(' + i + ')') + '</span>' : '') + '</li>';
    }).join('') + '</ol>');
}

// In the card: the lines this train may run on as ahead, each to stay aboard for
function RoamOnward() {
    var R = Roam, by = {}; if (R.fast) return '';
    R.on.forEach(function(o, i) { if (o.k >= R.k) (by[o.k] = by[o.k] || []).push('<button onclick="RoamStay(' + i + ')" title="' + (o.t.ln === R.line ? 'Stay aboard to ' + ThroughTo(o) : 'Stay aboard as the ' + EscapeHtml(o.t.ln.Name)) + '">' + TripLineTag(o.t.ln) + (o.t.ln === R.line ? ' to ' + ThroughTo(o) : '') + '</button>'); });
    return Object.keys(by).map(function(k) { return '<div class="RoamOnward"><small>At ' + EscapeHtml(StopLabel(R.seq[k])) + ', some trains continue as</small>' + by[k].join('') + '</div>'; }).join('');
}

// The other lines at a stop, or at a station just by it (its platforms a short walk from this one's), to change to
var ROAM_XFER_M = 150;
function SameRailroad(a, b) { return !IsLocalRail(a.Id) && !IsLocalRail(b.Id) && BadgeOf(a).text === BadgeOf(b).text; }          // two services that go by their operator's name alone, and the same one
function RoamTransfers(k, Ln) {
    var G = TripGraph(), g = G.groups[StationGroupBase(k)], seen = {}, out = []; if (!g) return out;
    var plats = function(id) { return StationGroupMembers(id).map(function(m) { var S = Stations[m] || {}; return S.Span && S.Span.length === 2 ? S.Span : [S.Location, S.Location]; }).filter(function(s) { return s[0]; }); }, mine = plats(g.id);
    var near = function(s, t) { return s.concat(t).some(function(p, i) { var o = i < 2 ? t : s; return TripDist(p, TripOnPath(o, p)) <= ROAM_XFER_M; }); };
    var close = function(n) { return plats(n.id).some(function(t) { return mine.some(function(s) { return near(s, t); }); }); };          // a platform of one within reach of a platform of the other
    [g].concat(G.near(g.ll, ROAM_XFER_M * 4).filter(close).map(function(n) { return G.groups[n.id]; })).forEach(function(h) {
        Object.keys(h ? h.lines : {}).forEach(function(lk) { var M = h.lines[lk]; if (M && M.Id !== Ln.Id && !seen[M.Id] && !LineSwitchedOff(M) && !SameRailroad(M, Ln)) { seen[M.Id] = 1; out.push(M); } });
    });
    return out;
}

function RoamGetOff(i) {
    var R = Roam; if (!R || !R.line || i < R.k) return;
    if (!R.moving && i === R.k) return RoamAlight();          // stopped there: off at once
    R.off = i; RoamShowLine();
}

// Exploring, a trip planned from where the traveller is to a station (SN, or its group) looked at on the map
function RoamGo(SN) {
    var k = Stations[SN] ? SN : StationGroupMembers(SN)[0], g = k && StationGroupBase(k); if (!Roam || !g) return;
    CloseStationPopup(); RoamPlan(); SetTripEnd(1, {label: StationGroupLabel(g), ll: Stations[k].Location, stations: [g]});
}

// Looking round the whole map on foot: a place clicked asks whether to plan the way there
function RoamAsking() { return !!Roam && !!Travel.free && !Roam.line && !Roam.fly && !Trip.ride && !IsModalOpen('Trip'); }
function RoamAskClose() { var a = Roam && Roam.ask; if (a) { Roam.ask = null; a.pop.remove(); Roam.askShut = 0; } }
function RoamAsk(ll) {
    var R = Roam, end = TripSpot(ll); if (performance.now() - (R.askShut || 0) < 60) return; RoamAskClose();          // (a click elsewhere only closes the one open, which the map has just done)
    R.ask = {end: end, pop: L.popup({className: 'RoamAskPop', closeButton: false, offset: [0, -4]}).setLatLng(ll).setContent('<div class="RoamAsk"><b>Navigate here?</b><small>' + EscapeHtml(end.label) + '</small><div class="RoamAskBtns"><button class="PopupAction Primary" onclick="RoamAskGo()">Navigate</button><button class="PopupAction" onclick="RoamAskClose()">Cancel</button></div></div>').on('remove', function() { R.ask = null; R.askShut = performance.now(); }).openOn(LMap)};
}

function RoamAskGo() { var a = Roam && Roam.ask; if (!a) return; RoamAskClose(); RoamPlan(); SetTripEnd(1, a.end); }

function RoamPlan() { var R = Roam; OpenTripModal(R.at || undefined); if (!R.at) SetTripEnd(0, {label: 'Where you are', ll: R.ll}); }
