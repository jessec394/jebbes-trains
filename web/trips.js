// Planning a trip and riding it

// Trip planner: from a station, place, address or coordinates to another, on the lines shown, walking between nearby stations and flying if allowed
var TRIP_KMH = {'High-Speed Rail': 220, 'Intercity Rail': 110, 'Heavy Rail': 75, 'Heavy Metro': 45, 'Light Metro': 45, 'Light Rail': 30, 'Streetcar': 18, 'Monorail': 35, 'Peoplemover': 25}, TRIP_WAIT = {'High-Speed Rail': 20, 'Intercity Rail': 25, 'Heavy Rail': 10};          // how fast each mode runs (km/h, start to stop) and the wait to board it (minutes, else TRIP_WAIT_MIN)
var TRIP_WAIT_MIN = 4, TRIP_WALK_KMH = 4.5, TRIP_WALK_M = [800, 2500, 10000], TRIP_FLY = [150000, 750, 100], TRIP_WALK_COST = 3;          // walking: between stations up to [0] m, to or from the trip's ends up to [1] (or to the nearest station within [2]); flights no shorter than [0] m, at [1] km/h, plus [2] minutes at the airports; a minute walked weighs as much as [TRIP_WALK_COST] ridden
var TRIP_RIDE_S = [0.5, 4, 30, 3], TRIP_FAST = 12;          // seconds per minute of the trip, never under [1] or over [2] a leg, and [3] for a train to come in; fast-forwarded, TRIP_FAST times as quick
var Trip = {ends: [null, null], plan: null, layer: null, ride: null, graph: null};
var TripSidebarWas = null;          // whether the sidebar was hidden before the trip window took its place

function TripDist(a, b) { var k = Math.cos((a[0] + b[0]) * Math.PI / 360); return Math.hypot((b[0] - a[0]) * 111320, (b[1] - a[1]) * 111320 * k); }
function TripWalkMin(m) { return m * 1.25 / (TRIP_WALK_KMH * 1000 / 60); }
function TripWalkCost(m) { return TripWalkMin(m) * TRIP_WALK_COST; }

// Through-running between lines: what a pattern's trains run on as where they end, at its stop i or at any of them -> [{i, ln, P, pi, j: the stop they go on from, every: all of its trains}], lines switched off left out
function ThroughFrom(P, i) {
    return (P.Through || []).filter(function(t) { return i === undefined || t[0] === i; }).map(function(t) { var Ln = StationLine(t[1]); return Ln && Ln.Patterns[t[2]] && !LineSwitchedOff(Ln) ? {i: t[0], ln: Ln, P: Ln.Patterns[t[2]], pi: t[2], j: t[3], every: !!t[4]} : null; }).filter(Boolean);
}

// The run a train goes on with as another line: its stops after the one they share, and the pattern's own number for the last
function ThroughRun(t) {
    var st = t.P.Stations, n = st.length, base = function(j) { return StationGroupBase(st[(j + n) % n]); }, seq = [], end = t.j;
    for (var j = t.j + 1; seq.length < n && base(j) !== base(j - 1); j++) { seq.push(st[end = j % n]); if (!(j % n) || base(j - 1) === base(j + 1)) break; }
    return {seq: seq, end: end};
}

// Every station group (a station's platforms together) with the lines leaving it, rebuilt when the lines shown change
function TripGraph() {
    var key = LinesOffKey() + '|' + LineDetail + '|' + CurrentMapMode;
    if (Trip.graph && Trip.graph.reg === Registry && Trip.graph.key === key) return Trip.graph;
    var G = {reg: Registry, key: key, groups: {}, runs: {}, cells: {}}, grp = function(k) {
        var S = Stations[k], b = StationGroupBase(k); if (!S || !S.Location) return null;
        return G.groups[b] || (G.groups[b] = {id: b, ll: S.Location, lines: {}, walk: []});
    };

    Registry.forEach(function(Ln) {
        if (LineSwitchedOff(Ln)) return;
        var kmh = TRIP_KMH[Ln.ModeId] || 40;
        (Ln.Patterns || []).forEach(function(P, pi) {
            var st = P.Stations || [], lk = P.Ride ? 'ride:' + P.Ride.Key : Ln.Id + '#' + pi, n = st.length;          // a train that changes line is one ride whichever line it runs as
            for (var i = 0; i < n - (P.Ride ? 1 : 0); i++) {          // a pattern is a round trip: from its last stop it runs back to its first (a train's stretch as one line runs on as the next instead)
                var nx = st[(i + 1) % n], a = grp(st[i]), b = grp(nx); if (!a || !b || a === b) continue;
                a.lines[lk] = Ln;
                (G.runs[a.id + '|' + lk] = G.runs[a.id + '|' + lk] || []).push({i: i, to: b.id, from: st[i], at: nx, ln: Ln, pi: pi, on: P.Through ? ThroughFrom(P, (i + 1) % n) : null, min: TripDist(a.ll, b.ll) * 1.2 / (kmh * 1000 / 60) + 0.5});
            }
        });
    });

    var cell = function(ll) { return Math.floor(ll[0] / 0.01) + ',' + Math.floor(ll[1] / 0.014); };          // about a kilometre square, to find stations near a point quickly
    Object.keys(G.groups).forEach(function(id) { var c = cell(G.groups[id].ll); (G.cells[c] = G.cells[c] || []).push(id); });
    G.near = function(ll, m) {
        var out = [], r = Math.ceil(m / 1000), y = Math.floor(ll[0] / 0.01), x = Math.floor(ll[1] / 0.014);
        for (var dy = -r; dy <= r; dy++) for (var dx = -r; dx <= r; dx++) (G.cells[(y + dy) + ',' + (x + dx)] || []).forEach(function(id) { var d = TripDist(ll, G.groups[id].ll); if (d <= m) out.push({id: id, d: d}); });
        return out;
    };

    Object.keys(G.groups).forEach(function(id) { var g = G.groups[id]; G.near(g.ll, TRIP_WALK_M[0]).forEach(function(n) { if (n.id !== id) g.walk.push(n); }); });
    Trip.graph = G;
    return G;
}

// The airports of this map, each with the stations that serve it
function TripAirports() {
    var A = (Destinations && Destinations.Airports) || {};
    return Object.keys(A).filter(function(n) { return DestExists(A[n], CurrentMapMode) && A[n].Location; }).map(function(n) {
        var by = A[n].StationsByMode, st = (by && by[CurrentMapMode]) || A[n].Stations || [];
        return {name: n, ll: A[n].Location, stations: st.map(StationGroupBase)};
    });
}

// A quickest way from one end to the other (Dijkstra over stations on foot, aboard each pattern of each line, and airports) -> legs, or null
function PlanTrip(from, to, flights) {
    var G = TripGraph(), air = flights ? TripAirports() : [], best = {}, prev = {}, heap = [];
    air.forEach(function(a) {          // the stations reached on foot from an airport: those serving it, and any peoplemover by it (which may be the way to them); any near, if none is said to serve it
        var own = a.stations.filter(function(b) { return G.groups[b]; });
        a.access = own.concat(G.near(a.ll, TRIP_WALK_M[0] * 2).map(function(n) { return n.id; }).filter(function(b) { return own.indexOf(b) === -1 && (!own.length || Object.values(G.groups[b].lines).some(function(Ln) { return Ln.ModeId === 'Peoplemover'; })); }));
    });

    // A trip runs through at most once where only some trains do: the states after it are in capitals (R|, G|, A|)
    var push = function(s, c, p, how) {
        if (best[s] !== undefined && best[s] <= c) return;
        if (s[0] < 'a') { var u = s[0].toLowerCase() + s.slice(1); if (best[u] !== undefined && best[u] <= c) return; }
        best[s] = c; prev[s] = {p: p, how: how}; heap.push([c, s]);
        for (var i = heap.length - 1; i > 0;) { var j = (i - 1) >> 1; if (heap[j][0] <= heap[i][0]) break; var t = heap[i]; heap[i] = heap[j]; heap[j] = t; i = j; }
    };

    var pop = function() {
        var top = heap[0], last = heap.pop();
        if (heap.length) {
            heap[0] = last;
            for (var i = 0;;) { var l = 2 * i + 1, r = l + 1, m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; var t = heap[i]; heap[i] = heap[m]; heap[m] = t; i = m; }
        }

        return top;
    };

    var reach = function(end) {          // the stations (and airports) an end can walk to: its own first, then any near, else the nearest
        var own = (end.stations || []).filter(function(b) { return G.groups[b]; }).map(function(b) { return {id: b, d: TripDist(end.ll, G.groups[b].ll)}; });
        var near = G.near(end.ll, TRIP_WALK_M[1]);
        if (!near.length && !own.length) near = G.near(end.ll, TRIP_WALK_M[2]).sort(function(a, b) { return a.d - b.d; }).slice(0, 1);
        return own.concat(near);
    };

    var startAir = air.filter(function(a) { return TripDist(a.ll, from.ll) <= TRIP_WALK_M[1]; }), endAir = air.filter(function(a) { return TripDist(a.ll, to.ll) <= TRIP_WALK_M[1]; });
    push('o', 0, null, null);
    var ends = {};
    reach(to).forEach(function(n) { ends['g|' + n.id] = Math.min(ends['g|' + n.id] === undefined ? Infinity : ends['g|' + n.id], TripWalkCost(n.d)); });
    endAir.forEach(function(a) { ends['a|' + a.name] = TripWalkCost(TripDist(a.ll, to.ll)); });
    var direct = TripDist(from.ll, to.ll);
    if (direct <= TRIP_WALK_M[1]) ends.o = TripWalkCost(direct);
    while (heap.length) {
        var top = pop(), c = top[0], s = top[1]; if (c > best[s]) continue;
        if (s === 'd') break;
        var used = s[0] < 'a', now = used ? s[0].toLowerCase() + s.slice(1) : s, go = function(t, c, how) { push(used ? t[0].toUpperCase() + t.slice(1) : t, c, s, how); };
        if (ends[now] !== undefined) push('d', c + ends[now], s, {t: 'walk'});
        if (s === 'o') {
            reach(from).forEach(function(n) { push('g|' + n.id, TripWalkCost(n.d), 'o', {t: 'walk'}); });
            startAir.forEach(function(a) { push('a|' + a.name, TripWalkCost(TripDist(a.ll, from.ll)), 'o', {t: 'walk'}); });
            continue;
        }

        var parts = now.split('|');
        if (parts[0] === 'g') {
            var g = G.groups[parts[1]];
            Object.keys(g.lines).forEach(function(lk) { var Ln = g.lines[lk]; go('r|' + g.id + '|' + lk, c + (TRIP_WAIT[Ln.ModeId] || TRIP_WAIT_MIN), {t: 'board'}); });
            g.walk.forEach(function(n) { go('g|' + n.id, c + TripWalkCost(n.d) + 1, {t: 'walk'}); });
            air.forEach(function(a) { if (a.access.indexOf(g.id) !== -1) go('a|' + a.name, c + TripWalkCost(TripDist(a.ll, g.ll)), {t: 'walk'}); });
        } else if (parts[0] === 'r') {
            var lk = parts.slice(2).join('|');
            go('g|' + parts[1], c + 1, {t: 'alight'});
            (G.runs[parts[1] + '|' + lk] || []).forEach(function(r) { go('r|' + r.to + '|' + lk, c + r.min, {t: 'run', r: r}); });
            var by = prev[s].how; if (by.t === 'run') (by.r.on || []).forEach(function(t) {          // arrived on a train that may run on from here as another line
                if (used && !t.every) return;
                var lk2 = t.ln.Id + '#' + t.pi, r = (G.runs[parts[1] + '|' + lk2] || []).find(function(r) { return r.i === t.j; });
                if (r) (t.every ? go : function(x, c, how) { push('R' + x.slice(1), c, s, how); })('r|' + r.to + '|' + lk2, c + r.min + (t.every ? 0 : 1), {t: 'run', r: r, thru: t.every ? 'every' : 'some'});
            });
        } else if (parts[0] === 'a') {
            var A = air.find(function(a) { return a.name === parts[1]; });
            air.forEach(function(B) { var d = TripDist(A.ll, B.ll); if (B !== A && d >= TRIP_FLY[0]) go('a|' + B.name, c + TRIP_FLY[2] + d / 1000 / TRIP_FLY[1] * 60, {t: 'fly'}); });
            A.access.forEach(function(b) { go('g|' + b, c + TripWalkCost(TripDist(A.ll, G.groups[b].ll)), {t: 'walk'}); });
        }
    }

    if (best.d === undefined) return null;
    var steps = [];
    for (var s = 'd'; prev[s] && prev[s].p !== null; s = prev[s].p) steps.unshift({s: s, from: prev[s].p, how: prev[s].how});
    return TripLegs(steps, from, to, G, air);
}

// The search's steps folded into legs: a walk, a ride on one line (every stop), or a flight
function TripLegs(steps, from, to, G, air) {
    var legs = [], where = function(s) {
        if (s === 'o') return {ll: from.ll, label: from.label};
        if (s === 'd') return {ll: to.ll, label: to.label};
        var p = s.split('|');
        if (p[0] === 'a' || p[0] === 'A') { var A = air.find(function(a) { return a.name === p[1]; }); return {ll: A.ll, label: A.name, air: true}; }
        return {ll: G.groups[p[1]].ll, label: StationGroupLabel(p[1]), group: p[1]};
    };

    steps.forEach(function(st) {
        var last = legs[legs.length - 1], h = st.how;
        if (h.t === 'run') {
            var lk = st.s.split('|').slice(2).join('|'), Ln = h.r.ln, same = last && last.t === 'ride' && last.lk === lk && !h.thru;
            if (same && last.line === Ln) { last.stops.push(h.r.at); last.to = where(st.s); }
            else legs.push({t: 'ride', lk: lk, pi: h.r.pi, line: Ln, stops: [h.r.from, h.r.at], from: where(st.from), to: where(st.s), stay: !!same || !!h.thru, some: h.thru === 'some'});          // stay: the same train, running on as another line
        } else if (h.t === 'walk') {
            var a = where(st.from), b = where(st.s), own = function(end, g) { return !!g && (end.stations || []).indexOf(g) !== -1; };
            if ((st.from === 'o' && own(from, b.group)) || (st.s === 'd' && own(to, a.group))) return legs.push({t: 'walk', near: true, from: a, to: b, pts: [a.ll, b.ll]});          // a station serving a place stands for it
            if ((a.air || b.air ? st.from === 'o' || st.s === 'd' : true) && (TripDist(a.ll, b.ll) < 30 || (a.label === b.label && TripDist(a.ll, b.ll) < 400))) return;          // a station's own platforms, or an end at its station
            if (last && last.t === 'walk' && !last.near) { last.to = b; last.pts.push(b.ll); }
            else legs.push({t: 'walk', from: a, to: b, pts: [a.ll, b.ll]});
        } else if (h.t === 'fly') legs.push({t: 'fly', from: where(st.from), to: where(st.s)});
    });

    legs.forEach(function(l) {          // each leg's minutes and the path it is drawn along
        if (l.t === 'walk') { l.m = l.pts.reduce(function(t, p, i) { return i ? t + TripDist(l.pts[i - 1], p) : 0; }, 0); l.min = TripWalkMin(l.m); l.path = l.pts; }
        else if (l.t === 'fly') { l.m = TripDist(l.from.ll, l.to.ll); l.min = TRIP_FLY[2] + l.m / 1000 / TRIP_FLY[1] * 60; l.path = TripArc(l.from.ll, l.to.ll); }
        else { l.path = TripRidePath(l.line, l.stops); l.min = 0; for (var i = 1; i < l.stops.length; i++) l.min += TripDist(Stations[l.stops[i - 1]].Location, Stations[l.stops[i]].Location) * 1.2 / ((TRIP_KMH[l.line.ModeId] || 40) * 1000 / 60) + 0.5; }
    });

    var kept = legs.filter(function(l) { return !l.near; });
    if (kept.length) legs = kept;          // unless the trip is nothing else
    if (to.dest && legs.length > 1 && legs[legs.length - 1].t === 'walk' && legs[legs.length - 2].t === 'ride') legs.pop();          // a trip to a place is over where the train is left, not at the place's point on the map
    return {legs: legs};
}

// A flight drawn as a gentle arc
function TripArc(a, b) {
    var out = [], mx = (a[0] + b[0]) / 2 + (b[1] - a[1]) * 0.12, my = (a[1] + b[1]) / 2 - (b[0] - a[0]) * 0.12;
    for (var i = 0; i <= 160; i++) { var t = i / 160, u = 1 - t; out.push([u * u * a[0] + 2 * u * t * mx + t * t * b[0], u * u * a[1] + 2 * u * t * my + t * t * b[1]]); }
    return out;
}

// A train that changes line along its run (each line has its stretch as a pattern, sharing one Ride key): its stops round the whole run, each with the line it leaves as
var _rides = null, _ridesRegistry = null;
function RideCycle(key) {
    if (_ridesRegistry !== Registry) {
        var parts = {}; _rides = {}; _ridesRegistry = Registry;
        Registry.forEach(function(Ln) { (Ln.Patterns || []).forEach(function(P) { if (P.Ride) (parts[P.Ride.Key] = parts[P.Ride.Key] || [])[P.Ride.Part] = {Ln: Ln, P: P}; }); });
        Object.keys(parts).forEach(function(k) {
            var all = parts[k].filter(Boolean), st = [], ln = [], add = function(s, M) { if (Stations[s] && Stations[s].Location) { st.push(s); ln.push(M); } };
            all.forEach(function(x) { x.P.Stations.slice(0, -1).forEach(function(s) { add(s, x.Ln); }); });          // each stretch ends where the next begins
            var z = all[all.length - 1], end = z.P.Stations[z.P.Stations.length - 1]; if (end !== all[0].P.Stations[0]) add(end, z.Ln);          // a run that does not come round to its start
            _rides[k] = {st: st, ln: ln, first: all[0].P};
        });
    }

    return _rides[key];
}

// A run stop to stop in pieces [{path, line, stops}]: aboard a train that changes line (lines: the line it leaves each stop as), each stretch along its own line's track
function TripRunParts(Ln, seq, lines) {
    var out = [];
    for (var a = 0, b; a < seq.length - 1; a = b) {
        var M = lines ? lines[a] : Ln; for (b = a + 1; b < seq.length - 1 && (lines ? lines[b] : Ln) === M; b++);
        out.push({path: TripRidePath(M, seq.slice(a, b + 1)), line: M, stops: seq.slice(a, b + 1)});
    }

    return out;
}

function TripRunPath(Ln, seq, lines) { return [].concat.apply([], TripRunParts(Ln, seq, lines).map(function(p) { return p.path; })); }
function RoamLineNow() { var R = Roam; return R.lines ? R.lines[Math.max(0, Math.min(R.moving ? R.k - 1 : R.k, R.lines.length - 1))] : R.line; }          // the line the train runs as now

// A ride along its line's own track, stop to stop: each hop the shortest stretch of any of the line's paths that passes both stops
var TRIP_OFF_DEG = 0.0007;          // a path this far (78 m) from a stop does not reach it: one that does is taken first, even backwards
// The track's data may run on past a stop to its platform's end and double back: a train leaves straight for where it is going. (Turned round, the same for one arriving)
var TRIP_BACK_M = [500, 25, 60];          // a sharp turn back this soon, that comes by the stop again this close; where not on the same track, joined this much further on
function TripForward(seg) {
    for (var gone = 0, i = 1, last = 0; i + 1 < seg.length && gone < TRIP_BACK_M[0]; i++) {
        var q = seg[i], o = seg[last], p = seg[i + 1], step = TripDist(o, q); if (step < 1) continue;
        gone += step; last = i; for (var n = i + 1; n < seg.length - 1 && TripDist(q, seg[n]) < 1; n++); p = seg[n];
        var k = Math.cos(q[0] * Math.PI / 180), ax = (q[1] - o[1]) * k, ay = q[0] - o[0], bx = (p[1] - q[1]) * k, by = p[0] - q[0]; if (ax * bx + ay * by > -0.5 * Math.hypot(ax, ay) * Math.hypot(bx, by)) continue;
        var best = null, far = 0;
        for (var j = i; j + 1 < seg.length && far < gone + TRIP_BACK_M[2]; j++) { var c = TripOnPath([seg[j], seg[j + 1]], seg[0]), d = TripDist(c, seg[0]); if (!best || d < best.d) best = {d: d, j: j, p: c}; far += TripDist(seg[j], seg[j + 1]); }
        if (!best || best.d > TRIP_BACK_M[1]) continue;
        var rest = seg.slice(best.j + 1); if (best.d > 3) { far = TripDist(best.p, rest[0]); while (rest.length > 1 && far < TRIP_BACK_M[2]) { far += TripDist(rest[0], rest[1]); rest.shift(); } }
        return TripForward([seg[0]].concat(rest));
    }
    return seg;
}
var TRIP_SHORT_M = [8, 12];          // a hop ending further than this from its stop looks for more of the line's track to go on along, this close by
function TripRidePath(Ln, stops) {
    var polys = LineRuns(Ln), out = [], pick = null;
    var spots = function(pl, q) {          // every place a path passes q (a path out and back passes twice) -> [distance, segment, fraction, along]
        var k = Math.cos(q[0] * Math.PI / 180), got = [], run = null, S0 = q[0] - 0.003, N0 = q[0] + 0.003, W0 = q[1] - 0.003 / k, E0 = q[1] + 0.003 / k;
        for (var i = 0; i + 1 < pl.length; i++) {
            var u = pl[i], w = pl[i + 1]; if (u[0] < S0 && w[0] < S0 || u[0] > N0 && w[0] > N0 || u[1] < W0 && w[1] < W0 || u[1] > E0 && w[1] > E0) { run = null; continue; }          // nowhere near
            var ax = pl[i][1] * k, ay = pl[i][0], ex = pl[i + 1][1] * k - ax, ey = pl[i + 1][0] - ay, l = ex * ex + ey * ey, t = l ? Math.max(0, Math.min(1, ((q[1] * k - ax) * ex + (q[0] - ay) * ey) / l)) : 0, d = Math.hypot(ax + ex * t - q[1] * k, ay + ey * t - q[0]);
            if (d > 0.003) { run = null; continue; }
            if (!run || d < run[0]) { if (!run) got.push(run = []); run.length = 0; run.push(d, i, t, i + t); }
        }

        return got;
    };

    for (var h = 1; h < stops.length; h++) {
        var A = Stations[stops[h - 1]].Location, B = Stations[stops[h]].Location, last = pick, pick = null;
        polys.forEach(function(pl) { var sa = spots(pl, A), sb = spots(pl, B); sa.forEach(function(a) { sb.forEach(function(b) {          // backwards along a path, or off the track the last hop ended on, only when nothing else fits
            var c = Math.abs(a[3] - b[3]) * 1e-4 + a[0] + b[0] + (a[0] > TRIP_OFF_DEG ? 3 : 0) + (b[0] > TRIP_OFF_DEG ? 3 : 0) + (a[3] > b[3] ? 1 : 0) + (last && (last.pl !== pl || Math.abs(last.b[3] - a[3]) > 2) ? 1 : 0);
            if (!pick || c < pick.c) pick = {pl: pl, a: a, b: b, c: c};
        }); }); });
        if (!pick) { out.push(A, B); continue; }          // no path near these stops: straight between them
        var pl = pick.pl, a = pick.a, b = pick.b, at = function(p) { var q = pl[p[1]], r = pl[Math.min(p[1] + 1, pl.length - 1)]; return [q[0] + (r[0] - q[0]) * p[2], q[1] + (r[1] - q[1]) * p[2]]; }, seg = [at(a)];
        if (a[3] <= b[3]) for (var i = a[1] + 1; i <= b[1]; i++) seg.push(pl[i]);
        else for (var i = a[1]; i > b[1]; i--) seg.push(pl[i]);
        seg.push(at(b));
        // A path that ends short of the stop where it meets the line's track again (a loop's end, a branch): on along that to the platform
        var on = function(q, off, B, pq) {          // pq: the place on the path just before its end
            var best = null; if (off * 111320 < TRIP_SHORT_M[0]) return [];
            polys.forEach(function(pl) {
                var c = null; spots(pl, q).forEach(function(s) { if (s[0] * 111320 > TRIP_SHORT_M[1]) return; spots(pl, B).forEach(function(t) {
                    if (t[0] > off / 2) return; if (!c) { c = [0]; for (var i = 1; i < pl.length; i++) c.push(c[i - 1] + TripDist(pl[i - 1], pl[i])); }
                    var m = function(x) { var j = Math.min(x[1], pl.length - 2); return c[j] + (c[j + 1] - c[j]) * x[2]; }, d = Math.abs(m(t) - m(s)); if (d < off * 111320 * 3 + 50 && (!best || d + t[0] * 111320 < best.d)) best = {d: d + t[0] * 111320, pl: pl, s: s, t: t};
                }); });
            });
            if (!best) {          // the track itself stops short: straight on, if the stop is ahead
                var end = pl.some(function(e, i) { return (!i || i === pl.length - 1) && TripDist(e, q) < 1; }), K = Math.cos(q[0] * Math.PI / 180), ux = pq ? (q[1] - pq[1]) * K : 0, uy = pq ? q[0] - pq[0] : 0, vx = (B[1] - q[1]) * K, vy = B[0] - q[0];
                return end && off < TRIP_OFF_DEG * 1.3 && ux * vx + uy * vy > 0.7 * Math.hypot(ux, uy) * Math.hypot(vx, vy) ? [B] : [];
            }
            var p = best.pl, s = best.s, t = best.t, i, go = [], n = p[t[1]], r = p[Math.min(t[1] + 1, p.length - 1)];
            if (s[3] <= t[3]) for (i = s[1] + 1; i <= t[1]; i++) go.push(p[i]); else for (i = s[1]; i > t[1]; i--) go.push(p[i]);
            return go.concat([[n[0] + (r[0] - n[0]) * t[2], n[1] + (r[1] - n[1]) * t[2]]]);
        };
        var far = function(list) { var e = list[0]; return list.find(function(p) { return TripDist(p, e) > 3; }); };
        seg = on(seg[0], a[0], A, far(seg)).reverse().concat(seg, on(seg[seg.length - 1], b[0], B, far(seg.slice().reverse())));
        out.push.apply(out, TripForward(TripForward(seg).reverse()).reverse());
    }

    return out;
}

// The window: two ends, each found by search, then the trip drawn on the map
function OpenTripModal(fromKey) {
    if (LineDetail !== 'detailed') return;
    if (!IsPhone() && !IsModalOpen('Trip')) { TripSidebarWas = document.getElementById('Sidebar').classList.contains('collapsed'); SetSidebarCollapsed(true); }          // the window takes the sidebar's place
    SetModalOpen('Trip', true); RoamHide();
    var k = fromKey && (Stations[fromKey] ? fromKey : StationGroupMembers(fromKey)[0]);          // a station's panel gives its group, or one platform
    if (k && Stations[k] && Stations[k].Location) { CloseStationPopup(); SetTripEnd(0, {label: StationGroupLabel(StationGroupBase(k)), ll: Stations[k].Location, stations: [StationGroupBase(k)]}); }
    var input = document.getElementById(Trip.ends[0] ? 'TripToInput' : 'TripFromInput');
    if (input) setTimeout(function() { input.focus(); }, 50);
}

function CloseTripModal() {
    if (!IsPhone() && TripSidebarWas === false) SetSidebarCollapsed(false);
    SetModalOpen('Trip', false); TripSidebarWas = null;
    ClearTripMap();
    if (Roam && !Trip.ride) RoamAt(Roam.ll);
}

function SwapTripEnds() {
    Trip.ends.reverse();
    ['TripFromInput', 'TripToInput'].forEach(function(id, i) { document.getElementById(id).value = Trip.ends[i] ? Trip.ends[i].label : ''; });
    RunTrip();
}

// Suggestions for what is typed: coordinates, stations, places, then a street address looked up online
var TripSuggestions = [[], []];
function OnTripInput(i) {
    var input = document.getElementById(i ? 'TripToInput' : 'TripFromInput'), q = OmniNorm(input.value.trim()), out = [];
    Trip.ends[i] = null;
    var m = input.value.match(/^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/);
    if (m && Math.abs(+m[1]) <= 90 && Math.abs(+m[2]) <= 180) out.push({kind: 'Coordinates', label: (+m[1]).toFixed(5) + ', ' + (+m[2]).toFixed(5), ll: [+m[1], +m[2]]});
    if (q.length >= 2) {
        OmniIndex = OmniIndex || BuildOmniIndex();
        var shown = ComputeVisibleStationKeys();
        OmniOnePerStation(OmniMatch(OmniIndex.stations, q, function(st) { return shown.has(st.key) && LinesInView(st.entry).length > 0; })).slice(0, 6).forEach(function(st) {
            out.push({kind: 'Station', label: StopLabel(st.key), sub: (st.entry.Region || []).slice(0, 2).join(', '), ll: st.entry.Location, stations: [StationGroupBase(st.key)]});
        });

        OmniMatch(OmniIndex.places, q, function(p) { var d = Destinations[p.cat][p.name]; return d && d.Location && DestExists(d, CurrentMapMode); }).slice(0, 5).forEach(function(p) {
            out.push(TripPlace(p.cat, p.name));
        });

        if (q.length >= 4 && !m) out.push({kind: 'Address', label: 'Look up “' + input.value.trim() + '”', lookup: input.value.trim()});
    }

    ShowTripSuggestions(i, out);
}

// A place as a trip end: its stations stand for it
function TripPlace(cat, name) { var d = Destinations[cat][name], by = d.StationsByMode; return {kind: OmniPlaceCategory(cat).label, label: name, ll: d.Location, stations: ((by && by[CurrentMapMode]) || d.Stations || []).map(StationGroupBase), dest: name}; }

// The places of a kind in the big window, with their pictures: the one picked there fills the field in use, else the first empty
var TripBrowseFor = null;
function TripBrowse(cat) {
    var i = Trip.focus != null ? Trip.focus : Trip.ends[0] ? 1 : 0;
    HideTripSuggestions(0); HideTripSuggestions(1);
    OpenDestBrowseModal(cat);
    TripBrowseFor = i;
    document.getElementById('DestBrowseModal').classList.add('for-trip');
}

function ShowTripSuggestions(i, out) {
    TripSuggestions[i] = out;
    var box = document.getElementById(i ? 'TripToSuggest' : 'TripFromSuggest');
    box.innerHTML = out.map(function(s, k) { return '<button class="TripSuggestRow" onmousedown="event.preventDefault(); PickTripSuggestion(' + i + ', ' + k + ')"><span class="TripSuggestKind">' + EscapeHtml(s.kind) + '</span><span class="TripSuggestLabel">' + EscapeHtml(s.label) + '</span>' + (s.sub ? '<span class="TripSuggestSub">' + EscapeHtml(s.sub) + '</span>' : '') + '</button>'; }).join('');
    box.classList.toggle('show', out.length > 0);
}

function OnTripKey(e, i) {
    if (e.key === 'Enter' && TripSuggestions[i].length) { e.preventDefault(); PickTripSuggestion(i, 0); }
    if (e.key === 'Escape') { e.stopPropagation(); HideTripSuggestions(i); }
}

function HideTripSuggestions(i) { var box = document.getElementById(i ? 'TripToSuggest' : 'TripFromSuggest'); if (box) box.classList.remove('show'); }

// A street address or place name found with OpenStreetMap's search, then offered like any other suggestion
function PickTripSuggestion(i, k) {
    var s = TripSuggestions[i][k]; if (!s) return;
    if (!s.lookup) { SetTripEnd(i, s); return; }
    var box = document.getElementById(i ? 'TripToSuggest' : 'TripFromSuggest');
    box.innerHTML = '<div class="TripSuggestNote">Looking up…</div>';
    fetch('https://nominatim.openstreetmap.org/search?format=json&limit=5&countrycodes=us,ca,mx,cu,do,ht,jm,bs,pr,pa,cr,ni,hn,sv,gt,bz&q=' + encodeURIComponent(s.lookup))
        .then(function(r) { return r.json(); })
        .then(function(res) {
            TripSuggestions[i] = res.map(function(r) { var n = r.display_name.split(', '), k = /^\d/.test(n[0]) ? 0 : /^\d/.test(n[1] || '') ? 1 : -1, label = k < 0 ? n.slice(0, 2).join(', ') : n.slice(0, k).concat(n[k] + ' ' + (n[k + 1] || '')).join(', '); return {kind: 'Address', label: label.trim(), sub: n.slice(k < 0 ? 2 : k + 2, (k < 0 ? 2 : k + 2) + 2).join(', '), ll: [+r.lat, +r.lon]}; });          // a house number goes with its street
            box.innerHTML = TripSuggestions[i].length ? TripSuggestions[i].map(function(r, j) { return '<button class="TripSuggestRow" onmousedown="event.preventDefault(); PickTripSuggestion(' + i + ', ' + j + ')"><span class="TripSuggestKind">Address</span><span class="TripSuggestLabel">' + EscapeHtml(r.label) + '</span><span class="TripSuggestSub">' + EscapeHtml(r.sub) + '</span></button>'; }).join('') : '<div class="TripSuggestNote">Nothing found</div>';
        })
        .catch(function() { box.innerHTML = '<div class="TripSuggestNote">The address search is unavailable</div>'; });
}

// The planner open (and not being ridden): the map picks its ends
function TripPicking() { return IsModalOpen('Trip') && !Trip.ride; }

// A station (SN) or spot clicked on the map made the end being filled in: the field last in use, else the first empty
function TripPickMap(ll, SN) {
    var i = Trip.focus != null ? Trip.focus : Trip.ends[0] ? 1 : 0, g = SN && StationGroupBase(SN);
    SetTripEnd(i, g ? {label: StationGroupLabel(g), ll: ll, stations: [g]} : TripSpot(ll));
}

function TripSpot(ll) { var n = TripGraph().near(ll, 1000).sort(function(a, b) { return a.d - b.d; })[0]; return {label: n ? 'Near ' + StationGroupLabel(n.id) : 'Point on the map', ll: ll}; }

function SetTripEnd(i, end) {
    Trip.ends[i] = end;
    document.getElementById(i ? 'TripToInput' : 'TripFromInput').value = end.label;
    HideTripSuggestions(i);
    if (!i && !Trip.ends[1]) document.getElementById('TripToInput').focus();
    RunTrip();
}

// The trip worked out and listed, and drawn on the map with the lines it takes picked out
function RunTrip() {
    var res = document.getElementById('TripResult');
    ClearTripMap();
    if (!Trip.ends[0] || !Trip.ends[1]) { res.innerHTML = ''; return; }
    var plan = PlanTrip(Trip.ends[0], Trip.ends[1], document.getElementById('TripFlights').checked);
    Trip.plan = plan;
    if (!plan) { res.innerHTML = '<div class="TripNone">No way there on the lines shown' + (document.getElementById('TripFlights').checked ? '' : ' (try allowing flights)') + '.</div>'; return; }
    var html = '<ol class="TripLegs">';
    plan.legs.forEach(function(l) {
        if (l.t === 'walk') html += '<li class="TripLeg walk"><span class="TripLegIcon"></span><div><b>Walk</b> to ' + EscapeHtml(l.to.label) + '</div></li>';
        else if (l.t === 'fly') html += '<li class="TripLeg fly"><span class="TripLegIcon">' + Ico('plane', 17) + '</span><div><b>Fly</b> to ' + EscapeHtml(l.to.label) + '<small>' + TripLength(l.m) + '</small></div></li>';
        else html += '<li class="TripLeg ride" style="--line:' + l.line.Color + '"><span class="TripLegIcon"></span><div>' + (l.stay ? '<em class="TripStay">Stay aboard as</em> ' : '') + TripLineTag(l.line) + (BadgeOf(l.line).text === l.line.Operator ? '' : ' ' + EscapeHtml(l.line.Operator)) + '<br>' + EscapeHtml(l.from.label) + ' to ' + EscapeHtml(l.to.label) + '<small>' + (l.stops.length - 1) + (l.stops.length === 2 ? ' stop' : ' stops') + '</small>' + (l.some ? '<small class="TripSome">On some trains. Otherwise, change at ' + EscapeHtml(l.from.label) + '.</small>' : '') + '</div></li>';
    });

    res.innerHTML = html + '</ol><button class="TripGo" onclick="StartTripRide()">Start trip</button>';
    DrawTrip(plan, null);
    var b = L.latLngBounds(plan.legs.reduce(function(a, l) { return a.concat(l.path); }, []));
    if (b.isValid()) LMap.fitBounds(b, {paddingTopLeft: [440, 60], paddingBottomRight: [60, 60], maxZoom: 16});
}

function TripLength(m) { return m < 1000 ? Math.round(m / 10) * 10 + ' m' : (m / 1000).toFixed(m < 10000 ? 1 : 0) + ' km'; }

function TripPanes() { [['tripPane', 615], ['tripStopPane', 1000], ['tripVehiclePane', 1100]].forEach(function(p) { if (!LMap.getPane(p[0])) { var el = LMap.createPane(p[0]); el.style.zIndex = p[1]; el.style.pointerEvents = 'none'; } }); }          // the route under the platforms, the stops ridden over it, the traveller over everything

// The trip on the map: its rides in their lines' colours, walks dashed, flights as arcs; `only` draws just that leg (on the ride)
function DrawTrip(plan, only) {
    TripPanes();
    if (Trip.layer) Trip.layer.remove();
    var g = Trip.layer = L.layerGroup().addTo(LMap), o = {pane: 'tripPane', interactive: false, lineCap: 'round', lineJoin: 'round'};
    if (!only) [plan.legs[0].path[0], plan.legs[plan.legs.length - 1].path.slice(-1)[0]].forEach(function(p, i) { L.circleMarker(p, Object.assign({}, o, {radius: 7, color: '#fff', weight: 3, fillColor: i ? '#0f172a' : '#2563eb', fillOpacity: 1})).addTo(g); });          // where it starts and ends
    (only ? only.t === 'fly' ? [only] : [] : plan.legs).forEach(function(l) {          // on the way, the tracks themselves are the map (TrueDraw); walks are not drawn
        if (l.t === 'walk') return;
        if (l.t === 'ride') { var full = TripPlatformEnds(l.path, l.stops); L.polyline(full, Object.assign({color: '#fff', weight: 10}, o)).addTo(g); L.polyline(full, Object.assign({color: l.line.Color, weight: 6}, o)).addTo(g); }
        else L.polyline(l.path, Object.assign({color: FlightColor(), flight: true, weight: 2.5, dashArray: '7 8'}, o)).addTo(g);
    });

    (only ? only.t === 'fly' ? [only] : [] : plan.legs).forEach(function(l) { if (l.t === 'ride' || l.t === 'fly') [l.from, l.to].forEach(function(p) { L.circleMarker(p.ll, Object.assign({radius: 5, color: '#0f172a', weight: 2.5, fillColor: '#fff', fillOpacity: 1}, o)).addTo(g); }); });
    ScheduleLineBadges();
}

function ClearTripMap() {
    if (Trip.ride) StopTripRide();
    if (Trip.layer) { Trip.layer.remove(); Trip.layer = null; }
    Trip.plan = null;
}

// Go: a dot riding the trip leg by leg, zoomed in, every other line hidden
function StartTripRide() {
    var plan = Trip.plan; if (!plan) return;
    SetModalOpen('Trip', false); RoamCore(plan.legs[0].path[0]); RoamHide(); FeelStart();
    var dot = L.circleMarker(plan.legs[0].path[0], {pane: 'tripVehiclePane', radius: 8, color: '#fff', weight: 3, fillColor: '#2563eb', fillOpacity: 1, interactive: false}).addTo(LMap);
    Trip.ride = {plan: plan, dot: dot, leg: -1, t0: 0, paused: 0, raf: 0};
    document.getElementById('TripRideHud').classList.add('show');
    if (Travel.free) TravelLook(false);          // set off from the whole map: back to travelling
    NextTripLeg();
    TravelRoute(plan.legs.filter(function(l) { return l.t !== 'walk'; }).map(function(l) { return [l.path, l.t === 'ride' ? l.line.Color : '#334155', l.t !== 'ride']; }));
}

function NextTripLeg() {
    var R = Trip.ride; if (!R) return;
    R.leg++; R.fast = false; TripFastMark();
    var l = R.plan.legs[R.leg], hud = document.getElementById('TripRideText');
    [R.plane, R.train].forEach(function(m) { if (m) m.remove(); }); R.plane = R.train = null;
    if (!l) { hud.innerHTML = '<b>Arrived</b> at ' + EscapeHtml((Trip.ends[1] || {}).dest || R.plan.legs[R.plan.legs.length - 1].to.label) + ' <small>' + FeelSum() + '</small>'; document.getElementById('TripRidePause').hidden = true; R.dot.setStyle({opacity: 1, fillOpacity: 1}); TravelSync(); if (!Travel.free) TravelView(); setTimeout(function() { if (Trip.ride === R) EndTripRide(); }, 2500); return; }
    DrawTrip(R.plan, l);
    var c = R.dot.getLatLng(), from = l.t === 'ride' && !l.stay ? [c.lat, c.lng] : l.path[0], next = R.plan.legs[R.leg + 1], appr = l.t === 'ride' ? TripApproach(l, from) : null, mover = function(cls, svg, w, h) { return L.marker(appr ? appr[0] : l.path[0], {pane: 'tripVehiclePane', interactive: false, icon: L.divIcon({className: cls, html: svg, iconSize: [w, h], iconAnchor: [w / 2, h / 2]})}).addTo(LMap); };
    if (l.t === 'fly') R.plane = mover('TripPlane', TripPlaneSvg(), 30, 30);
    if (l.t === 'ride') { R.train = TrainOn(l.line, (appr || []).concat(TripPlatformEnds(l.path, l.stops))); R.train.at((appr || l.path)[0]); }
    TurnAlong(R.plane, l.path);
    R.dot.setLatLng(from); R.dot.setStyle({opacity: R.plane ? 0 : 1, fillOpacity: R.plane ? 0 : 1}); R.dot.bringToFront();
    var secs = Math.max(TRIP_RIDE_S[1], Math.min(TRIP_RIDE_S[2], l.min * TRIP_RIDE_S[0])) * (l.t === 'fly' ? 0.75 : 1), calm = function(f) { return f * f * (3 - 2 * f); };          // a train pulls out and pulls up
    var px = l.t === 'ride' ? LMap.project(from, TravelMaxZoom()).distanceTo(LMap.project(l.path[0], TravelMaxZoom())) : 0;          // from where they wait to the train
    R.phases = (appr ? [{path: appr, secs: TRIP_RIDE_S[3], ease: function(f) { return 1 - (1 - f) * (1 - f); }}] : []).concat(px > 4 ? [{path: [from, l.path[0]], secs: Math.max(0.3, Math.min(4, px / ROAM_WALK_PX)), walk: true}] : [], l.t === 'ride' ? TripHops(l, secs, calm) : [{path: l.t === 'walk' && next && next.t === 'ride' && !next.stay ? PathShort(l.path, TRIP_WAIT_M) : l.path, secs: secs, ease: null, aboard: true}]);
    hud.innerHTML = l.t === 'walk' ? '<b>Walking</b> to ' + EscapeHtml(l.to.label) : l.t === 'fly' ? '<b>Flying</b> to ' + EscapeHtml(l.to.label) : (l.stay ? 'Running on as ' : '') + TripLineTag(l.line) + ' to ' + EscapeHtml(l.to.label);
    Travel.zoom = l.t === 'fly' ? 4 : 11; TravelSync();
    if (!Travel.free) TravelView();          // zoomed in all the way but in the air
    if (l.t === 'ride') TravelAhead(l.path);
    TripPhase(0);
}

// A path stopping m metres before its end (half way along a shorter one): a walk to a train ends beside the platform, and goes on into the train once that is in
var TRIP_WAIT_M = 30;
function PathShort(path, m) {
    var cum = [0]; for (var i = 1; i < path.length; i++) cum.push(cum[i - 1] + TripDist(path[i - 1], path[i]));
    var all = cum[cum.length - 1], s = Math.max(all - m, all / 2); return all ? path.filter(function(p, i) { return cum[i] < s; }).concat([PathAt(path, cum, s).p]) : path;
}

// The stretch of line a train runs before calling at a leg's first stop, or null where it starts out or turns back
function TripApproach(l, from) {
    if (l.stay) return null;          // already aboard
    var st = (l.line.Patterns[l.pi] || {}).Stations || [], n = st.length, i = 0;
    while (i < n && !(st[i] === l.stops[0] && st[(i + 1) % n] === l.stops[1])) i++;
    return i < n ? TrainEntry(st, i, function() { return l.line; }, false, from) : null;
}

// The way a train comes in to the i-th stop of its service, seen by a traveller at from: along its own track from just off the screen, or from its terminus where that is in sight. null: it starts here. as(j): the line it runs as from stop j; round: a run without an end
function TrainEntry(st, i, as, round, from) {
    var n = st.length, base = function(j) { return StationGroupBase(st[(j + n) % n]); }, Ln = as(i), half = (TrainCars(Ln) * TRAIN_CAR_PX[1]) / 2 + 12, size = LMap.getSize(), z = TravelMaxZoom(), mid = null, path = [];
    var off = function(p) { var q = LMap.project(p, z); return Math.abs(q.x - mid.x) > size.x / 2 + half || Math.abs(q.y - mid.y) > size.y / 2 + half; };
    for (var j = i, k = 0; k < n && (round || j % n) && base(j - 1) !== base(j + 1) && base(j - 1) !== base(j); j--, k++) {
        var hop = TripRidePath(as(j - 1), [st[(j - 1 + n) % n], st[(j + n) % n]]); 
        if (!mid) { var end = LMap.project(hop[hop.length - 1], z); mid = from && LMap.project(from, z); if (!mid || Math.abs(end.x - mid.x) > size.x / 2 || Math.abs(end.y - mid.y) > size.y / 2) mid = end; }
        for (var h = hop.length - 1; h >= 0; h--) {
            var p = hop[h], q = path[0] || p; if (!off(p)) { path.unshift(p); continue; }
            for (var s = 0, lo = 0, hi = 1; s < 12; s++) { var t = (lo + hi) / 2; if (off([q[0] + (p[0] - q[0]) * t, q[1] + (p[1] - q[1]) * t])) hi = t; else lo = t; }          // just past the edge
            path.unshift([q[0] + (p[0] - q[0]) * hi, q[1] + (p[1] - q[1]) * hi]); return path;
        }
    }

    return path.length > 1 ? path : null;
}

// A ride in pieces, stop by stop: the train pulls up at each one
function TripHops(l, secs, ease) {
    var path = l.path, cum = [0], at = [0], out = [], k = Math.cos(path[0][0] * Math.PI / 180); for (var i = 1; i < path.length; i++) cum.push(cum[i - 1] + TripDist(path[i - 1], path[i]));
    var all = cum[cum.length - 1], n = l.stops.length - 1, whole = [{path: path, secs: secs, ease: ease, aboard: true, to: l.stops[n]}]; if (n < 2 || !all) return whole;
    for (var h = 1; h < n; h++) {          // how far along each stop is, the first place the path comes by it after the last
        var q = Stations[l.stops[h]].Location, best = null;
        for (i = 1; i < path.length; i++) {
            if (cum[i] <= at[h - 1]) continue;
            var a = path[i - 1], b = path[i], dx = (b[1] - a[1]) * k, dy = b[0] - a[0], L2 = dx * dx + dy * dy, t = L2 ? Math.max(0, Math.min(1, ((q[1] - a[1]) * k * dx + (q[0] - a[0]) * dy) / L2)) : 0, d = Math.hypot((q[1] - a[1]) * k - dx * t, q[0] - a[0] - dy * t) * 111320, s = cum[i - 1] + (cum[i] - cum[i - 1]) * t;
            if (s > at[h - 1] && (!best || d < best.d - 0.5)) best = {d: d, s: s}; else if (best && best.d < 100 && d > 400) break;
        }
        if (!best || best.d > 400) return whole;
        at.push(best.s);
    }
    at.push(all);
    for (h = 1; h <= n; h++) {
        var p = [PathAt(path, cum, at[h - 1]).p]; for (i = 0; i < path.length; i++) if (cum[i] > at[h - 1] && cum[i] < at[h]) p.push(path[i]);
        p.push(PathAt(path, cum, at[h]).p); out.push({path: p, secs: Math.max(0.9, secs * (at[h] - at[h - 1]) / all), ease: ease, aboard: true, to: l.stops[h]});
    }
    return out;
}

// One part of a leg: the train coming in, the ride to the next stop, or the leg itself
function TripPhase(i) {
    var R = Trip.ride, path = R.phases[i].path, cum = [0];
    for (var k = 1; k < path.length; k++) cum.push(cum[k - 1] + TripDist(path[k - 1], path[k]));
    R.ph = i; R.cum = cum; R.el = 0; R.last = performance.now(); R.paused = 0; document.getElementById('TripRidePause').textContent = 'Pause';
    if (R.train && R.phases[i].aboard) R.dot.setStyle({opacity: 0, fillOpacity: 0});          // aboard: the train is you
    cancelAnimationFrame(R.raf); R.raf = requestAnimationFrame(TripRideFrame);
}

function TripRideFrame(now) {
    var R = Trip.ride; if (!R || R.paused) return;
    R.el += (now - R.last) / 1000 * (R.fast ? TRIP_FAST : 1); R.last = now;          // fast-forwarded, the time runs faster
    var l = R.plan.legs[R.leg], phases = R.phases, ph = phases[R.ph], f = Math.min(1, R.el / ph.secs), at = PathAt(ph.path, R.cum, (ph.ease ? ph.ease(f) : f) * R.cum[R.cum.length - 1]), p = at.p, mover = R.plane;
    if (ph.walk) { R.dot.setLatLng(p); TravelAt(p); if (!Travel.free) TravelPan(p); FeelMove(p, 'walk'); }
    if (mover) TurnMarker(PlaceFine(mover, p), at); if (R.train && !ph.walk) R.train.at(p, R.fast ? 20000 : 0);
    if (ph.aboard) FeelMove(p, l.t, l.line);
    if (ph.aboard) { R.dot.setLatLng(p); TravelAt(p); if (l.t !== 'fly' && !Travel.free) TravelPan(p); }
    if (f >= 1 && ph.aboard) { if (l.t === 'ride') Feel.last = p; else FeelStill(p); }
    if (f >= 1) { setTimeout(function() { if (Trip.ride === R && R.phases === phases) R.ph + 1 < phases.length ? TripPhase(R.ph + 1) : NextTripLeg(); }, (ph.aboard && R.ph + 1 < phases.length ? 450 : 700) / (R.fast ? TRIP_FAST : 1)); return; }
    R.raf = requestAnimationFrame(TripRideFrame);
}

// The segment under way fast-forwarded
function TripFastForward() { var R = Trip.ride; if (R && R.plan.legs[R.leg]) { R.fast = true; TripFastMark(); } }
function TripFastMark() { var b = document.getElementById('TripRideFast'), R = Trip.ride; if (b) { b.disabled = !!(R && R.fast); b.innerHTML = R && R.fast ? 'Fast-forwarding' : 'Fast-forward' + Ico('forward', 14); } }

function ToggleTripPause() {
    var R = Trip.ride; if (!R) return;
    if (R.paused) { R.last = performance.now(); R.paused = 0; R.raf = requestAnimationFrame(TripRideFrame); }
    else { R.paused = performance.now(); cancelAnimationFrame(R.raf); }
    document.getElementById('TripRidePause').textContent = R.paused ? 'Resume' : 'Pause';
}

function StopTripRide() {
    var R = Trip.ride; if (!R) return;
    cancelAnimationFrame(R.raf); [R.dot, R.plane, R.train].forEach(function(m) { if (m) m.remove(); }); Trip.ride = null;
    document.getElementById('TripRideHud').classList.remove('show');
    document.getElementById('TripRidePause').hidden = false; document.getElementById('TripRidePause').textContent = 'Pause';
    TravelSync();
}

// Leaving the ride: back to the trip window, the trip drawn again
// A stop of a ride on its route, beside its platform (or the platform itself, where the route falls short of it)
function TripStopAt(k, path) { var S = Stations[k].Location, p = path && path.length ? TripOnPath(path, S) : S; return TripDist(p, S) <= 100 ? p : S; }

// ── The map while travelling, close enough in for the truth: every track exactly where it is, lines sharing one taking turns along it in dashes, and the platforms, in place of the map's own lines and station icons ──
var TRUE_ZOOM = 15.5, TRUE_PAD = 0.55, TRUE_DASH_PX = 16, TRUE_STEP_M = 4, TRUE_PLAT_PX = 5, TRUE_NEAR_M = 1.6, TRUE_JOIN_M = 24, TRUE_TAGS = 210, TRUE_SET_M = 45, TRUE_SLIM = [4, 2.3];          // drawn this far past the screen on each side; a platform reaches TRUE_PLAT_PX either side of its track; a station's tags take up to TRUE_TAGS px; a track is drawn no wider than TRUE_SLIM[1] metres, so those side by side and crossing stay apart, but at least [0] px
var True = {sets: null, hot: -1, halo: null, el: null, box: null, labels: null, reg: null, lines: null, plats: null};
function TrueOn() { return Travelling() && !Travel.free && !TravelFlight(); }
function TrueXY(ll) { var s = Math.sin(ll[0] * Math.PI / 180); return [6378137 * ll[1] * Math.PI / 180, 6378137 * Math.log((1 + s) / (1 - s)) / 2]; }

function TrueData() {          // each line's tracks and each station's platforms, on the flat map
    if (True.reg === Registry) return;
    True.reg = Registry; True.plats = {}; True.lines = [];
    Registry.forEach(function(Ln) { ((Ln.Geometry && Ln.Geometry.Coords) || []).forEach(function(c) {
        if (c.length < 2) return; var a = Infinity, b = Infinity, d = -Infinity, e = -Infinity;
        c.forEach(function(p) { a = Math.min(a, p[1]); d = Math.max(d, p[1]); b = Math.min(b, p[0]); e = Math.max(e, p[0]); });
        var lo = TrueXY([b, a]), hi = TrueXY([e, d]); True.lines.push({Ln: Ln, c: c, box: [lo[0], lo[1], hi[0], hi[1]], xy: null});
    }); });
    Object.keys(Stations).forEach(function(k) { var s = Stations[k]; if (!s || !s.Location || !StopLines(k).length) return; var b = StationGroupBase(k); (True.plats[b] = True.plats[b] || {id: b, ks: [], ll: s.Location}).ks.push(k); });
    True.plats = Object.values(True.plats);
}

function TrueLineShown(id) { var Ln = StationLine(id); return !!Ln && !LineSwitchedOff(Ln); }
function StationLine(id) { if (_lineByIdReg !== Registry) { _lineByIdReg = Registry; _lineById = {}; Registry.forEach(function(Ln) { _lineById[Ln.Id] = Ln; }); } return _lineById[id]; }

// A platform along its own track, curve and all: its two ends joined by whichever line stopping there runs between them
function TruePlatform(k) {
    var S = Stations[k]; if (S._true) return S._true;
    var sp = S.Span, a = sp && sp.length > 1 && sp[0], b = a && sp[sp.length - 1]; if (!a || !b) return S._true = [TrueXY(S.Location)];
    var A = TrueXY(a), B = TrueXY(b), len = Math.hypot(B[0] - A[0], B[1] - A[1]), best = null;
    StopLines(k).forEach(function(id) { True.lines.forEach(function(l) {
        if (l.Ln.Id !== id || best) return;
        TrueLineXY(l); var hit = function(q) { var h = null; for (var i = 0; i + 1 < l.xy.length; i++) { var p = l.xy[i], n = l.xy[i + 1], dx = n[0] - p[0], dy = n[1] - p[1], L2 = dx * dx + dy * dy || 1, t = Math.max(0, Math.min(1, ((q[0] - p[0]) * dx + (q[1] - p[1]) * dy) / L2)), d = Math.hypot(p[0] + dx * t - q[0], p[1] + dy * t - q[1]); if (!h || d < h.d) h = {d: d, i: i, s: p[2] + (n[2] - p[2]) * t}; } return h; };
        var h = hit(A), g = hit(B); if (h.d > 4 || g.d > 4 || Math.abs(h.s - g.s) > len * 1.3 + 2) return;
        best = h.s <= g.s ? [A].concat(l.xy.slice(h.i + 1, g.i + 1), [B]) : [A].concat(l.xy.slice(g.i + 1, h.i + 1).reverse(), [B]);
    }); });
    return S._true = best || [A, B];
}

// A line's tracks as drawn: eased through each bend between traced points as rails are, never further than TRUE_BEND[0] metres off the trace -> [[x, y, along]]
var TRUE_BEND = [1, 45, 0.02, 6];          // the curve reaches at most [1] metres either side of a point; bends under [2] radians are left alone; points to a curve
function TrueLineXY(l) {
    if (l.xy) return l.xy;
    var c = l.c.map(TrueXY).filter(function(q, i, a) { return !i || q[0] !== a[i - 1][0] || q[1] !== a[i - 1][1]; }), sc = 1 / Math.cos(l.c[0][0] * Math.PI / 180), out = [], s = 0, add = function(x, y) { var w = out[out.length - 1]; if (w) s += Math.hypot(x - w[0], y - w[1]); out.push([x, y, s]); };
    c.forEach(function(q, i) {
        var a = c[i - 1], b = c[i + 1]; if (!a || !b) return add(q[0], q[1]);
        var ux = q[0] - a[0], uy = q[1] - a[1], vx = b[0] - q[0], vy = b[1] - q[1], la = Math.hypot(ux, uy), lb = Math.hypot(vx, vy), bend = Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)); if (bend < TRUE_BEND[2] || bend > 2) return add(q[0], q[1]);          // (one that turns back on itself stays as it is)
        var r = Math.min(la / 2, lb / 2, TRUE_BEND[1] * sc, 2 * TRUE_BEND[0] * sc / Math.sin(bend / 2)); ux *= r / la; uy *= r / la; vx *= r / lb; vy *= r / lb;
        for (var n = 0; n <= TRUE_BEND[3]; n++) { var f = n / TRUE_BEND[3], g = (1 - f) * (1 - f), h = f * f; add(q[0] - ux * g + vx * h, q[1] - uy * g + vy * h); }
    });
    return l.xy = out;
}

function SegGap(q, a, b) { var dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(a[0] + dx * t - q[0], a[1] + dy * t - q[1]); }

function TrueClear() { TrueHover(-1); True.sets = null; if (True.el) { True.el.remove(); True.el = null; } if (True.labels) True.labels.clearLayers(); True.box = null; }
function TrueMoved() {          // drawn again only once the view leaves what is drawn
    if (!TrueOn() || LMap.getZoom() < TRUE_ZOOM) { if (True.el) TrueClear(); return; }
    var v = LMap.getPixelBounds(), b = True.box, z = LMap.getZoom() + '|' + GlowMode + '|' + Sky.night + '|' + LinesOffKey();
    if (!b || b.z !== z || v.min.x < b.x || v.min.y < b.y || v.max.x > b.x + b.w || v.max.y > b.y + b.h) TrueDraw(z);
}

function TrueDraw(key) {
    TrueData(); TrackPanes();
    var v = LMap.getPixelBounds(), z = LMap.getZoom(), sz = LMap.getSize(), px = Math.round(sz.x * TRUE_PAD), py = Math.round(sz.y * TRUE_PAD), B = True.box = {x: v.min.x - px, y: v.min.y - py, w: sz.x + 2 * px, h: sz.y + 2 * py, z: key};
    var world = 256 * Math.pow(2, z), k1 = world / (2 * Math.PI * 6378137), X = function(q) { return q[0] * k1 + world / 2 - B.x; }, Y = function(q) { return world / 2 - q[1] * k1 - B.y; };
    var box = [(B.x - world / 2) / k1, (world / 2 - B.y - B.h) / k1, (B.x + B.w - world / 2) / k1, (world / 2 - B.y) / k1], sc = 1 / Math.cos(LMap.getCenter().lat * Math.PI / 180), step = TRUE_STEP_M * sc;
    var el = True.el; if (!el) { el = True.el = document.createElement('canvas'); el.className = 'TrueTracks'; LMap.getPane('trackPane').appendChild(el); }
    var r = Math.min(2, window.devicePixelRatio || 1); el.width = B.w * r; el.height = B.h * r; el.style.width = B.w + 'px'; el.style.height = B.h + 'px';
    L.DomUtil.setPosition(el, L.point(B.x, B.y).subtract(LMap.getPixelOrigin()));
    var ctx = el.getContext('2d'); ctx.scale(r, r); ctx.lineJoin = 'round';

    var ways = [];
    True.lines.forEach(function(l) {
        if (l.box[0] > box[2] || l.box[2] < box[0] || l.box[1] > box[3] || l.box[3] < box[1] || LineSwitchedOff(l.Ln)) return;
        var xy = TrueLineXY(l), way = null;
        for (var i = 0; i + 1 < xy.length; i++) {
            var a = xy[i], b = xy[i + 1]; if ((a[0] < box[0] && b[0] < box[0]) || (a[0] > box[2] && b[0] > box[2]) || (a[1] < box[1] && b[1] < box[1]) || (a[1] > box[3] && b[1] > box[3])) { way = null; continue; }
            var d = b[2] - a[2]; if (!d) continue;
            var t0 = 0, t1 = 1; [[a[0], b[0] - a[0], box[0], box[2]], [a[1], b[1] - a[1], box[1], box[3]]].forEach(function(e) { if (Math.abs(e[1]) < 1e-9) return; var p = (e[2] - e[0]) / e[1], q = (e[3] - e[0]) / e[1]; t0 = Math.max(t0, Math.min(p, q)); t1 = Math.min(t1, Math.max(p, q)); });          // a long straight only as far as it is in view
            if (t0 >= t1) { way = null; continue; }
            if (t0 > 0) way = null;
            if (!way) ways.push(way = {id: l.Ln.Id, pts: []});
            for (var n = Math.max(1, Math.ceil(d * (t1 - t0) / step)), j = way.pts.length ? 1 : 0; j <= n; j++) { var f = t0 + (t1 - t0) * j / n; way.pts.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, (b[0] - a[0]) / d, (b[1] - a[1]) / d, a[2] + d * f]); }
            if (t1 < 1) way = null;
        }
    });

    var runs = SharedRuns(ways, Registry.map(function(e) { return e.Id; }), TRUE_NEAR_M * sc, step, TRUE_JOIN_M * sc), D = TRUE_DASH_PX / k1, jobs = [];
    runs.forEach(function(run) {
        var seen = {}, on = run.ids.map(function(id) { return LineLayers[id] ? {c: LineLayers[id].options.color, w: LineWidthAt(StationLine(id).Weight, z, id)} : null; }).filter(function(o) { if (!o || seen[o.c]) return false; return seen[o.c] = true; }); if (!on.length) return;          // lines of one color take one turn
        var w = Math.min(Math.max.apply(null, on.map(function(o) { return o.w; })), Math.max(TRUE_SLIM[0], TRUE_SLIM[1] * sc * k1)), whole = new Path2D(), paths = on.map(function() { return new Path2D(); }), n = on.length;
        run.pts.forEach(function(q, i) { whole[i ? 'lineTo' : 'moveTo'](X(q), Y(q)); });
        if (n === 1) paths[0] = whole;
        else {          // the turns go by how far along the line it is, so they stay put as the view moves
            var last = -1;
            for (var i = 0; i + 1 < run.pts.length; i++) {
                var a = run.pts[i], b = run.pts[i + 1], s0 = a[4] / D, s1 = b[4] / D, at = [0]; for (var m = Math.floor(Math.min(s0, s1)) + 1; m < Math.max(s0, s1); m++) at.push((m - s0) / (s1 - s0));
                at.sort(function(p, q) { return p - q; }); at.push(1);
                for (var j = 0; j + 1 < at.length; j++) {
                    var turn = Math.floor(s0 + (s1 - s0) * (at[j] + at[j + 1]) / 2) % n, P = paths[turn], u = function(f) { return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]; }, s = u(at[j]), e = u(at[j + 1]);
                    if (turn !== last || j) P.moveTo(X(s), Y(s)); P.lineTo(X(e), Y(e)); last = turn;
                }
            }
        }
        jobs.push({on: on, w: w, whole: whole, paths: paths, tail: run.tail});
    });

    var pad = 60 / k1, inBox = function(q) { return q[0] > box[0] - pad && q[0] < box[2] + pad && q[1] > box[1] - pad && q[1] < box[3] + pad; }, here = [], shapes = [];
    True.plats.forEach(function(g) {
        var c = TrueXY(g.ll); if (c[0] < box[0] - 3000 || c[0] > box[2] + 3000 || c[1] < box[1] - 3000 || c[1] > box[3] + 3000) return;
        var ks = g.ks.filter(function(k) { return StopLines(k).some(TrueLineShown); }); if (!ks.length) return;
        var on = ks.map(function(k) { return {k: k, p: TruePlatform(k), w: Math.max.apply(null, StopLines(k).map(function(id) { var Ln = StationLine(id); return Ln ? LineWidthAt(Ln.Weight, z, id) : 3; }))}; }).filter(function(o) { return o.p.some(inBox); }); if (!on.length) return;
        on.forEach(function(o) { var P = new Path2D(); (o.p.length > 1 ? o.p : [o.p[0], o.p[0]]).forEach(function(q, i) { P[i ? 'lineTo' : 'moveTo'](X(q), Y(q)); }); shapes.push([P, o.w + 2 * TRUE_PLAT_PX, o.p.length < 2]); });
        var sets = []; on.forEach(function(o) {          // platforms well apart (a rail terminal and a tram stop beside it) are named each on their own
            var by = sets.filter(function(s) { return s.some(function(u) { return u.p.some(function(p, i) { return i && Math.min.apply(null, o.p.map(function(q) { return SegGap(q, u.p[i - 1], p); })) < TRUE_SET_M * sc; }) || o.p.some(function(p, i) { return i && Math.min.apply(null, u.p.map(function(q) { return SegGap(q, o.p[i - 1], p); })) < TRUE_SET_M * sc; }) || Math.hypot(u.p[0][0] - o.p[0][0], u.p[0][1] - o.p[0][1]) < TRUE_SET_M * sc; }); });
            sets = sets.filter(function(s) { return by.indexOf(s) === -1; }).concat([[].concat.apply([o], by)]);
        });
        sets.forEach(function(s) { here.push({id: g.id, on: s}); });
    });
    // the platforms under the tracks: all their edges first, so those side by side read as one station
    var lit = Sky.night && !GlowMode; if (lit) { ctx.shadowColor = 'rgba(255, 205, 120, 0.55)'; ctx.shadowBlur = 20 * r; }          // after dark the stations are lit
    [[3, GlowMode ? '#94a3b8' : lit ? '#8a7340' : '#64748b'], [0, GlowMode ? '#334155' : lit ? '#e9d8ae' : '#dbe2ea']].forEach(function(y) { if (!y[0]) ctx.shadowColor = 'transparent'; ctx.strokeStyle = y[1]; shapes.forEach(function(s) { ctx.lineCap = s[2] ? 'round' : 'butt'; ctx.lineWidth = s[1] + y[0]; ctx.stroke(s[0]); }); });
    ctx.lineCap = 'round'; ctx.strokeStyle = GlowMode ? GLOW_BG : lit ? '#0b1224' : '#fff'; jobs.forEach(function(j) { ctx.lineWidth = j.w + 2; ctx.stroke(j.whole); });
    jobs.sort(function(a, b) { return (b.tail ? 1 : 0) - (a.tail ? 1 : 0); }).forEach(function(j) {          // the ends easing into another track under it
        ctx.lineCap = j.on.length > 1 ? 'butt' : 'round'; j.on.forEach(function(o, i) {
        var edge = !GlowMode && LineEdgeColor(o.c); if (edge) { ctx.lineWidth = j.w; ctx.strokeStyle = edge; ctx.stroke(j.paths[i]); }
        ctx.lineWidth = edge ? j.w - 2 : j.w; ctx.strokeStyle = GlowMode ? GlowColor(o.c) : o.c; ctx.stroke(j.paths[i]);
    }); });
    TrueNames(here, X, Y, B);
}

// The lines at a station as their tags, an operator's routes under one
function StationTags(gid, room, keys, on) {          // (keys: only at these platforms of it; on: the line being ridden, whose railroad needs no mention)
    var lines = []; (keys || StationGroupMembers(gid)).forEach(function(k) { StopLines(k).forEach(function(id) { var Ln = StationLine(id); if (Ln && !LineSwitchedOff(Ln) && !(on && SameRailroad(Ln, on))) lines.push(Ln); }); });
    return TagRow(lines, room);
}

function BadgeTag(t) { return '<i class="LineTag" title="' + EscapeHtml(t.title) + '" style="background:' + t.color + ';color:' + BadgeInk(t.color) + '">' + EscapeHtml(t.text) + '</i>'; }

// Lines as their tags, each once: operators first, then by name. Where they would be wider than room (px), the modes with the most to say are each folded into one pill, the mode's icon and how many, until the rest fit: the few lines of other modes keep their names.
// open: what a click on a pill does, where it can be unfolded
var TAG_LOOK = {px: 10.5, wt: 800, pad: 13}, TAG_MIN = 19, TAG_FOLD = 42, TAG_GAP = 3;
function TagRow(lines, room, open) {
    var seen = {}, tags = [], by = {}; lines.forEach(function(Ln) { var t = BadgeOf(Ln); if (!seen[t.key]) { seen[t.key] = 1; t.mode = Ln.ModeId; t.w = Math.max(TAG_MIN, NameWidth(t.text, TAG_LOOK)) + TAG_GAP; tags.push(t); } });
    tags.sort(function(a, b) { return (a.id ? 1 : 0) - (b.id ? 1 : 0) || a.text.localeCompare(b.text, undefined, {numeric: true}); });
    var wide = function(a) { return a.reduce(function(w, t) { return w + t.w; }, 0); }, all = wide(tags), folds = [];
    if (all > room) {
        tags.forEach(function(t) { (by[t.mode] = by[t.mode] || []).push(t); });
        var groups = Object.keys(by).map(function(m) { return {mode: m, tags: by[m], w: wide(by[m])}; }).sort(function(a, b) { return b.w - a.w; });
        groups.forEach(function(g) { if (all > room && g.tags.length > 1 && g.w > TAG_FOLD) { all += TAG_FOLD - g.w; folds.push(g); } });
        folds.sort(function(a, b) { return b.tags.length - a.tags.length; });
    }

    return tags.filter(function(t) { return !folds.some(function(g) { return g.mode === String(t.mode); }); }).map(BadgeTag).join('') + folds.map(function(g) {
        var md = Modes[g.mode] || {}, name = (md.Name || '') + ': ' + g.tags.map(function(t) { return t.text; }).join(', ');
        return '<i class="LineTag TagFold" style="background:' + (md.Color || '#334155') + '" title="' + EscapeHtml(name) + '"' + (open ? ' role="button" tabindex="0" aria-label="' + EscapeHtml(name) + '" onclick="event.stopPropagation(); ' + EscapeHtml(open) + '"' : '') + '>' + Ico(MODE_ICONS[md.Name] || 'heavyrail', 13) + g.tags.length + '</i>';
    }).join('');
}

// Each station's name beside its platforms, its lines under it; clicked, the trains from there
function TrueNames(here, X, Y, B) {
    TrueHover(-1); True.labels.clearLayers(); True.sets = here;
    here.forEach(function(s, i) {
        var px = s.on.map(function(o) { return o.p.map(function(q) { return [X(q), Y(q)]; }); }), len = px.map(function(p) { var a = p[0], b = p[p.length - 1]; return Math.hypot(b[0] - a[0], b[1] - a[1]); }), l = len.indexOf(Math.max.apply(null, len)), A = px[l][0], Z = px[l][px[l].length - 1];
        var nx = len[l] ? -(Z[1] - A[1]) / len[l] : 1, ny = len[l] ? (Z[0] - A[0]) / len[l] : 0; if (nx < 0 || (Math.abs(nx) < 0.1 && ny > 0)) { nx = -nx; ny = -ny; }          // to the right of its platforms, or above
        var cx = (A[0] + Z[0]) / 2, cy = (A[1] + Z[1]) / 2, out = 0; px.forEach(function(p) { p.forEach(function(q) { out = Math.max(out, (q[0] - cx) * nx + (q[1] - cy) * ny); }); }); out += TRUE_PLAT_PX + 14;
        var p = LMap.layerPointToLatLng(L.point(cx + nx * out + B.x, cy + ny * out + B.y).subtract(LMap.getPixelOrigin()));
        var m = L.marker(p, {pane: 'trackLabelPane', keyboard: false, icon: L.divIcon({className: 'TrueName', iconSize: [0, 0], html: '<div style="transform:translate(' + Math.round((nx - 1) * 50) + '%,' + Math.round((ny - 1) * 50) + '%)"><b>' + EscapeHtml(StationGroupLabel(s.id)) + '</b><span>' + StationTags(s.id, TRUE_TAGS, s.on.map(function(o) { return o.k; })) + '</span></div>'})});
        m.on('click', function(e) { L.DomEvent.stopPropagation(e); if (RoamOnFoot()) RoamMenu(false, s.id); });
        s.px = px; s.name = m; True.labels.addLayer(m); m.getElement().dataset.i = i;
    });
}

// The station whose platforms (within slack pixels) or name are at a point of the screen: its place in True.sets, or -1
function TrueAt(e, slack) {
    if (!True.el || !True.sets || !e) return -1;
    var t = e.originalEvent && e.originalEvent.target, tag = t && t.closest && t.closest('.TrueName'); if (tag) return +tag.dataset.i;
    var o = LMap.getPixelBounds().min, q = [e.containerPoint.x + o.x - True.box.x, e.containerPoint.y + o.y - True.box.y], best = -1, bd = Infinity;
    True.sets.forEach(function(s, i) { s.px.forEach(function(p, k) { var r = s.on[k].w / 2 + TRUE_PLAT_PX + slack; for (var j = 0; j < Math.max(1, p.length - 1); j++) { var d = SegGap(q, p[j], p[j + 1] || p[j]) - r; if (d <= 0 && d < bd) { bd = d; best = i; } } }); });
    return best;
}

// Under the pointer, a station's platforms glow and its name says what a click there does
function TrueHover(i) {
    if (i === True.hot) return;
    var was = (True.sets || [])[True.hot], s = (True.sets || [])[i], el; True.hot = i;
    if (was && (el = was.name.getElement())) { el.classList.remove('hot'); was.name.setZIndexOffset(0); }
    if (True.halo) { True.halo.remove(); True.halo = null; }
    LMap.getContainer().classList.toggle('station-hot', !!s); if (!s) return;
    s.name.getElement().classList.add('hot'); s.name.setZIndexOffset(5000);
    var h = True.halo = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); h.setAttribute('class', 'TrueHalo'); h.setAttribute('width', True.box.w); h.setAttribute('height', True.box.h);
    h.innerHTML = s.px.map(function(p, k) { var q = p.length > 1 ? p : [p[0], [p[0][0] + 0.1, p[0][1]]]; return '<path d="M' + q.map(function(c) { return c[0].toFixed(1) + ' ' + c[1].toFixed(1); }).join('L') + '" stroke-width="' + (s.on[k].w + 2 * TRUE_PLAT_PX + 13) + '"/>'; }).join('');
    True.el.parentNode.insertBefore(h, True.el); L.DomUtil.setPosition(h, L.DomUtil.getPosition(True.el));
}

function TrackPanes() {
    if (True.labels) return;
    var a = LMap.createPane('trackPane'), b = LMap.createPane('trackLabelPane'); a.style.zIndex = 450; a.style.pointerEvents = 'none'; b.style.zIndex = 1040;
    True.labels = L.layerGroup().addTo(LMap); LMap.on('move moveend resize', TrueMoved);
    if (window.matchMedia('(hover: hover)').matches) { LMap.on('mousemove', function(e) { TrueHover(RoamOnFoot() ? TrueAt(e, 5) : -1); }); LMap.on('mouseout', function() { TrueHover(-1); }); }
}

// ── Arrows round the edge of the screen, to the nearest stations out of sight ──
var EDGE_NEAR_M = 1000, EDGE_MAX = 7, EDGE_TAGS = [130, 90], _edgeAt = 0;
function EdgeArrows(now) {
    var box = document.getElementById('TravelEdges'), on = TrueOn() && LMap.getZoom() >= TRUE_ZOOM; if (!on) { if (box.firstChild) box.textContent = ''; return; }
    var t = performance.now(); if (!now && t - _edgeAt < 120) return; _edgeAt = t;
    var p = TravelPos(), G = TripGraph(), W = LMap.getSize(), c = LMap.latLngToContainerPoint(p), small = IsPhone(), taken = [], got = {}, count = 0;
    ['RoamCard', 'RoamBanner', 'RoamFlyBtn', 'TravelMini', 'TravelSub', 'TravelStyles', 'SkyBar', 'SoundBtn', 'TripRideHud', 'TravelPass'].forEach(function(id) { var el = document.getElementById(id), r = el && el.getBoundingClientRect(); if (r && r.width) taken.push([r.left - 8, r.top - 8, r.right + 8, r.bottom + 8]); });
    var going = Roam && EdgeArrows.tok === Roam.tok ? EdgeArrows.to : null;          // the one being walked to keeps its place
    G.near(p, EDGE_NEAR_M).sort(function(a, b) { return (b.id === going) - (a.id === going) || a.d - b.d; }).forEach(function(n) {
        if (count >= (small ? 4 : EDGE_MAX)) return;
        var q = LMap.latLngToContainerPoint(G.groups[n.id].ll); if (q.x > 0 && q.y > 0 && q.x < W.x && q.y < W.y) return;
        var el = document.getElementById('Edge_' + n.id) || EdgeArrow(n.id, small), w = el._w, h = el._h, dx = q.x - c.x, dy = q.y - c.y, m = 12;
        var f = Math.min(dx > 0 ? (W.x - m - w / 2 - c.x) / dx : dx < 0 ? (m + w / 2 - c.x) / dx : Infinity, dy > 0 ? (W.y - m - 14 - h / 2 - c.y) / dy : dy < 0 ? (m + h / 2 - c.y) / dy : Infinity), len = Math.hypot(dx, dy) * f, x, y, ok = false;
        for (var back = 0; back <= 220 && len - back > 130 && !ok; back += 10) { x = c.x + dx / Math.hypot(dx, dy) * (len - back); y = c.y + dy / Math.hypot(dx, dy) * (len - back); ok = !taken.some(function(b) { return x - w / 2 < b[2] && x + w / 2 > b[0] && y - h / 2 < b[3] && y + h / 2 > b[1]; }); }          // clear of the panels and of nearer stations' arrows, in a little from the edge where it has to be
        if (!ok) return;
        taken.push([x - w / 2 - 6, y - h / 2 - 6, x + w / 2 + 6, y + h / 2 + 6]); got[el.id] = 1; count++;
        if (!el.parentNode) box.appendChild(el);
        el.style.translate = (x - w / 2).toFixed(1) + 'px ' + (y - h / 2).toFixed(1) + 'px'; el.disabled = !RoamOnFoot(); el.classList.toggle('going', n.id === going);
        var a = Math.atan2(dy, dx), svg = el.firstChild.firstChild; svg.style.transform = 'rotate(' + a + 'rad)'; svg.style.setProperty('--dx', Math.cos(a).toFixed(2)); svg.style.setProperty('--dy', Math.sin(a).toFixed(2));
    });
    Array.from(box.children).forEach(function(e) { if (!got[e.id]) e.remove(); });
}

function EdgeArrow(gid, small) {
    var kept = EdgeArrow.kept || (EdgeArrow.kept = {}), key = gid + '|' + small + '|' + LinesOffKey(); if (kept[key]) return kept[key];
    var el = document.createElement('button'), box = document.getElementById('TravelEdges'); el.id = 'Edge_' + gid; el.className = 'EdgeArrow'; el.title = 'Walk to ' + StationGroupLabel(gid);
    el.innerHTML = '<i><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 5l17 7-17 7 4-7z"/></svg></i><div><b>' + EscapeHtml(StationGroupLabel(gid)) + '</b><span>' + StationTags(gid, EDGE_TAGS[+small]) + '</span></div>';
    el.onclick = function() { if (!RoamOnFoot()) return; RoamWalkTo(TripGraph().groups[gid].ll, function() { EdgeArrows.to = null; }); EdgeArrows.to = gid; EdgeArrows.tok = Roam.tok; EdgeArrows(true); };
    box.appendChild(el); el._w = el.offsetWidth; el._h = el.offsetHeight; el.remove();
    return kept[key] = el;
}

// Where a ride's traveller gets off: beside its last stop
function TripAlightAt(l) { return TripStopAt(l.stops[l.stops.length - 1], l.path); }

function EndTripRide() {
    var R = Trip.ride; if (!R) return;
    var aim = Trip.ends[1] && Trip.ends[1].dest, legs = R.plan.legs, last = legs[legs.length - 1], done = R.leg >= legs.length, c = R.dot.getLatLng(), g = done && last.to.group;
    StopTripRide(); ClearTripMap(); TripSidebarWas = null;
    RoamAt(done && last.t === 'ride' ? TripAlightAt(last) : g ? TripGraph().groups[g].ll : done ? last.to.ll : [c.lat, c.lng]);          // off a train, where it stopped
    if (done && aim) RoamWelcome(aim);
}

document.addEventListener('keydown', function(e) {
    if (e.key !== 'Escape') return;
    if (document.body.classList.contains('welcoming')) CloseRoamWelcome();
    else if (IsModalOpen('Roam')) CloseRoamMenu();          // backing out one step at a time: a window, looking around, then exploring altogether
    else if (Trip.ride) EndTripRide();
    else if (IsModalOpen('Trip')) CloseTripModal();
    else if (RoamPicking) StopRoamPick();
    else if (Roam && Travel.free) TravelLook(false);
    else if (Roam) StopRoam();
});

// ── The train itself: its cars one behind another round the curves, as many as its kind of line runs ──
var TRAIN_CARS = {'High-Speed Rail': 8, 'Intercity Rail': 7, 'Heavy Rail': 6, 'Heavy Metro': 6, 'Light Metro': 4, 'Light Rail': 3, 'Streetcar': 1, 'Monorail': 4, 'Peoplemover': 2}, TRAIN_CAR_PX = [38, 41, 16];          // a car's length, and from one to the next, zoomed in; below zoom [2] only one is drawn
function TrainCarSvg(color, nose) { return '<svg viewBox="0 0 14 40"><rect x="1" y="1" width="12" height="38" rx="3.5" fill="' + color + '"/><rect class="roof" x="4" y="7" width="6" height="26" rx="2"/>' + (nose ? '<path class="glass" d="M3.4 4.6Q7 2.4 10.6 4.6L10 7.4H4z"/>' : '') + '' + (nose === 1 ? '<linearGradient id="Beam" x1="0" y1="1" x2="0" y2="0"><stop stop-color="#fff0be" stop-opacity=".55"/><stop offset="1" stop-color="#fff0be" stop-opacity="0"/></linearGradient><path class="lit beam" d="M3 2L-19-92H33L11 2z"/>' : '') + '<path class="lit" d="M1.8 9h1.7v5H1.800zM10.500 9h1.700v5h-1.700zM1.800 16h1.700v5H1.800zM10.500 16h1.700v5h-1.700zM1.800 23h1.700v5H1.800zM10.500 23h1.700v5h-1.700z"/></svg>'; }          // lit: in the dark only

// path: everything the train will run along, in order. A place where it turns back splits it, as the train does not fold up there
function TrainCars(Ln) { return TRAIN_CARS[(Modes[Ln.ModeId] || {}).Name] || 4; }
function TrainOn(Ln, path) {
    var n = TrainCars(Ln), runs = [], run = null, T = {n: n, r: 0, s: 0, cars: []};
    path.forEach(function(p, i) {
        var q = run && run.p[run.p.length - 1], o = run && run.p[run.p.length - 2]; if (q && TripDist(q, p) < 0.5) return;
        if (o) { var k = Math.cos(q[0] * Math.PI / 180), ax = (q[1] - o[1]) * k, ay = q[0] - o[0], bx = (p[1] - q[1]) * k, by = p[0] - q[0]; if (ax * bx + ay * by < -0.5 * Math.hypot(ax, ay) * Math.hypot(bx, by)) { runs.push(run); run = {p: [q], c: [0]}; } }
        if (!run) run = {p: [], c: []};
        run.c.push(run.p.length ? run.c[run.c.length - 1] + TripDist(run.p[run.p.length - 1], p) : 0); run.p.push(p);
    });
    if (run && run.p.length > 1) runs.push(run);
    var icon = function(i) { return L.divIcon({className: 'TripTrain', html: TrainCarSvg(T.color, i === 0 ? 1 : i === n - 1 ? 2 : 0).replace('<svg', i === n - 1 && n > 1 ? '<svg class="tail"' : '<svg'), iconSize: [14, 40], iconAnchor: [7, 20]}); };
    T.color = Ln.Color;
    for (var i = 0; i < n; i++) T.cars.push(L.marker(path[0], {pane: 'tripVehiclePane', interactive: false, keyboard: false, icon: icon(i)}).addTo(LMap));
    var spot = function(R, s) {          // s metres along a run, or straight on past either end
        var c = R.c, m = c.length - 1, lo = 0, hi = m - 1; while (lo < hi) { var h = (lo + hi + 1) >> 1; if (c[h] <= s) lo = h; else hi = h - 1; }
        var a = R.p[lo], b = R.p[lo + 1], t = (s - c[lo]) / (c[lo + 1] - c[lo] || 1); return {p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], a: a, b: b, span: 1};
    };
    T.at = function(p, ahead) {          // its middle at p: the first place it comes to from where it last was
        if (!runs.length) { T.cars.forEach(function(m) { m.setLatLng(p); }); return; }
        var best = null, k = Math.cos(p[0] * Math.PI / 180), gone = 0, look = function(ahead, whole) {
        for (var r = whole ? 0 : T.r; r < runs.length && !(best && best.d < 3) && gone < ahead; r++) {
            var R = runs[r], i = 0; if (r === T.r && !whole) while (i < R.c.length - 2 && R.c[i + 1] < T.s) i++;
            for (; i + 1 < R.p.length && gone < ahead; i++) {
                var a = R.p[i], b = R.p[i + 1], dx = (b[1] - a[1]) * k, dy = b[0] - a[0], l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, ((p[1] - a[1]) * k * dx + (p[0] - a[0]) * dy) / l)) : 0, d = Math.hypot((p[1] - a[1]) * k - dx * t, p[0] - a[0] - dy * t) * 111320;
                if (!best || d < best.d - 0.5) best = {d: d, r: r, s: R.c[i] + (R.c[i + 1] - R.c[i]) * t}; else if (best.d < 3 && d > best.d + 20) break;
                gone += R.c[i + 1] - R.c[i];
            }
        }
        };
        look(ahead || 3000); if (!best || best.d > 50) { gone = 0; best = null; look(Infinity); }          // further on than that (the browser held up on a fast stretch): anywhere ahead, else anywhere at all
        if (!best || best.d > 50) { gone = 0; look(Infinity, true); }
        if (best) { T.r = best.r; T.s = best.s; }
        var z = LMap.getZoom(), one = z < TRAIN_CAR_PX[2], step = TRAIN_CAR_PX[1] * 40075016 * k / (256 * Math.pow(2, z)), mid = n >> 1;
        T.cars.forEach(function(m, i) {
            var el = m.getElement(); if (el) el.style.visibility = one && i !== mid ? 'hidden' : '';
            var q = spot(runs[T.r], T.s + (one ? 0 : ((n - 1) / 2 - i) * step)); TurnMarker(m.setLatLng(q.p), q);
        });
    };
    T.paint = function(c) { if (c === T.color) return; T.color = c; T.cars.forEach(function(m) { m.getElement().querySelector('rect').setAttribute('fill', c); }); };
    T.remove = function() { T.cars.forEach(function(m) { m.remove(); }); };
    return T;
}

// ── What travelling feels like: the dashboard, the cities come into, the places passed, and how far it all went ──
var Feel = {km: 0, lines: {}, cities: [], last: null, city: null, seen: {}, t: 0};
var FEEL_CITY_M = 4000, FEEL_PASS_M = [450, 1500];          // a city is that of the nearest station this near; a place this near is passed ([1] for an airport)

function FeelStart() { Feel.km = 0; Feel.from = null; Feel.lines = {}; Feel.cities = []; Feel.last = null; Feel.seen = {}; }

// Every step of the way: at p
function FeelMove(p, how, Ln) {
    if (how === 'fly') { if (!Feel.from) Feel.from = {p: Feel.last || p, km: Feel.km}; Feel.km = Feel.from.km + TripDist(Feel.from.p, p) / 1000; } else { Feel.from = null; if (Feel.last) Feel.km += TripDist(Feel.last, p) / 1000; }          // a flight by the straight line covered, not the arc it is drawn along
    Feel.last = p; if (Ln) Feel.lines[Ln.Id] = 1;
    Feel.how = how;
    var t = performance.now(); if (t - Feel.t < 200) return; Feel.t = t;
    if (how !== 'fly') { FeelCity(p); FeelPass(p); }
}

function FeelStill(p) { Feel.last = p; Feel.how = null; FeelCity(p); }

// The cities passed through, counted for the journey's sum
function FeelCity(p) {
    var n = TripGraph().near(p, FEEL_CITY_M).sort(function(a, b) { return a.d - b.d; })[0], S = n && Stations[StationGroupMembers(n.id)[0]], R = S && S.Region, name = R && R[0] && R[0] + '|' + (R[1] || '');
    if (name && Feel.cities.indexOf(name) === -1) Feel.cities.push(name);
}

// A campus, venue or airport coming up beside the way, named once
function FeelPass(p) {
    var best = null;
    Object.keys(Destinations || {}).forEach(function(cat) { Object.keys(Destinations[cat]).forEach(function(name) {
        var D = Destinations[cat][name], q = D && D.Location; if (!q || Feel.seen[name] || Math.abs(q[0] - p[0]) > 0.015) return;
        var d = TripDist(p, q); if (d <= (cat === 'Airports' ? FEEL_PASS_M[1] : FEEL_PASS_M[0]) && (!best || d < best.d)) best = {d: d, name: name, cat: cat};
    }); });
    if (!best) return;
    Feel.seen[best.name] = 1; var el = document.getElementById('TravelPass'), C = GetDestCategoryConfig(best.cat);
    el.innerHTML = '<i style="background:' + C.bg + '"><svg viewBox="0 0 24 24" width="15" height="15">' + C.icon + '</svg></i><span><small>' + (Feel.how === 'ride' ? 'Passing' : 'Nearby') + '</small>' + EscapeHtml(best.name) + '</span>'; el.classList.add('show');
    clearTimeout(Feel.pass); Feel.pass = setTimeout(function() { el.classList.remove('show'); }, 5000);
}

function FeelSum() { var n = Object.keys(Feel.lines).length, c = Feel.cities.length; return [Feel.km >= 0.05 ? TripLength(Feel.km * 1000) : '', n ? n + (n === 1 ? ' line' : ' lines') : '', c > 1 ? c + ' cities' : ''].filter(Boolean).join(' · '); }

function FeelStop() { Feel.how = null; document.getElementById('TravelPass').classList.remove('show'); }

// A point s metres along a path, with the stretch it is on
function PathAt(path, cum, s) {
    var i = 1; while (i < cum.length - 1 && cum[i] < s) i++;
    var a = path[i - 1], b = path[Math.min(i, path.length - 1)], span = cum[i] - cum[i - 1], t = span ? (s - cum[i - 1]) / span : 1;
    return {p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], a: a, b: b, span: span};
}

function TurnAlong(m, path) { if (m && path && path.length > 1) TurnMarker(m, PathAt(path, [0, TripDist(path[0], path[1])], 0)); }          // nose along a path, before it moves
function PlaceFine(m, ll) { m.setLatLng(ll); L.DomUtil.setPosition(m.getElement(), LMap.project(ll).subtract(LMap.getPixelOrigin())); return m; }          // between whole pixels too, which Leaflet keeps to: a slow plane would move in little jumps
function TurnMarker(m, at) { if (at.span) m.getElement().firstChild.style.transform = 'rotate(' + Math.atan2((at.b[1] - at.a[1]) * Math.cos(at.p[0] * Math.PI / 180), at.b[0] - at.a[0]) * 180 / Math.PI + 'deg)'; }          // nose along the way
function TripPlaneSvg() { return '<svg viewBox="0 0 24 24"><path d="M12 2l1.5 7 7.5 4v2l-7.5-2.5-.5 5.5 2.5 2v1.5l-3.5-1-3.5 1V20l2.5-2-.5-5.5L3 15v-2l7.5-4z"/></svg>'; }
function TripLineTag(Ln) { var t = BadgeOf(Ln).text, n = Ln.Name; return '<span class="TripLine">' + BadgeTag(BadgeOf(Ln)) + (t === n || t === n.replace(/\s+line$/i, '') ? '' : EscapeHtml(n)) + '</span>'; }          // a line's tag as on the map, then its name unless the tag says it

// Travelling (exploring, or riding a trip): the map follows the traveller zoomed in, other lines hidden aboard a train, and a minimap in the corner opens the whole map
var Travel = {free: false, mini: null, dot: null, route: null, zoom: 11, locked: null, snaps: false};
function Travelling() { return !!(Trip.ride || Roam); }
function TravelSync() {
    var on = Travelling(); if (!on) Travel.free = false;
    var look = on && Travel.free, looks = look !== document.body.classList.contains('looking'); if (looks) TravelBackdrop(look);          // (while the exploration is still drawn)
    var hide = TrueOn();
    if (hide !== TravelHide) { TravelHide = hide; Reset(); RefreshStationDots(); }
    else if (on !== !!Travel.was) RefreshStationDots();
    Travel.was = on;
    document.body.classList.toggle('travelling', on && !Travel.free);
    document.body.classList.toggle('flying', on && !!TravelFlight());
    if (Travel.here) { Travel.here.remove(); Travel.here = null; }
    if (look) Travel.here = L.marker(TravelPos(), {pane: 'tripVehiclePane', interactive: false, keyboard: false, zIndexOffset: 1000, icon: L.divIcon({className: 'YouAreHere', html: '<span>You are here</span>', iconSize: [0, 0]})}).addTo(LMap);
    document.body.classList.toggle('looking', look); if (looks) LMap.invalidateSize({pan: false, animate: false});
    document.body.classList.toggle('look-pick', RoamAsking());
    TravelLock(on && !Travel.free); TravelUnder(); document.getElementById('TravelExit').hidden = !Roam; TrackPanes(); SkySet(); TrueMoved(); EdgeArrows(true);
    if (!on) return;
    SwitchBasemapMark();
    if (!Travel.mini) {
        SoundMark();
        var b = BasemapLayers.Light;
        Travel.mini = L.map('TravelMini', {zoomControl: false, attributionControl: false, dragging: false, scrollWheelZoom: false, doubleClickZoom: false, boxZoom: false, keyboard: false, touchZoom: false, center: LMap.getCenter(), zoom: Travel.zoom});
        if (window.ResizeObserver) new ResizeObserver(function() { if (Travelling()) { Travel.mini.invalidateSize({pan: false}); Travel.mini.setView(TravelPos(), Travel.zoom, {animate: false}); EdgeArrows(true); } }).observe(document.getElementById('TravelMini'));          // it grows under the pointer
        if (b && b._url) L.tileLayer(b._url, {subdomains: b.options.subdomains}).addTo(Travel.mini);
        var cv = L.canvas(); Registry.forEach(function(Ln) { if (Ln.Geometry && !LineSwitchedOff(Ln)) L.polyline(Ln.Geometry.Coords, {renderer: cv, color: Ln.Color, weight: 2.5, opacity: 0.9, interactive: false}).addTo(Travel.mini); });          // every line shown, even aboard
        Travel.route = L.layerGroup().addTo(Travel.mini);
        Travel.dot = L.circleMarker(LMap.getCenter(), {pane: 'markerPane', radius: 6, color: '#fff', weight: 2.5, fillColor: '#2563eb', fillOpacity: 1, interactive: false}).addTo(Travel.mini);
    }

    setTimeout(function() { if (Travelling()) { Travel.mini.invalidateSize(); TravelAt(TravelPos()); } }, 0);
}

function TravelPos() { if (!Trip.ride) return Roam.ll; var c = Trip.ride.dot.getLatLng(); return [c.lat, c.lng]; }
function TravelSub(p) {          // over the minimap's corner: the state or province the traveller is in, with a dot where they are
    var t = performance.now(); if (Travel.subAt && t - Travel.subAt < 250 && TripDist(p, Travel.subLL) < 3000) return; Travel.subAt = t; Travel.subLL = [+p[0], +p[1]];
    var html = SubThumbHtml({Location: Travel.subLL.map(function(v) { return +v.toFixed(3); })}), el = document.getElementById('TravelSub'); if (!/^<svg/.test(html)) html = '';
    if (html !== Travel.sub) el.innerHTML = Travel.sub = html;
}
function TravelAt(p) { if (Travel.here) Travel.here.setLatLng(p); if (TravelFlight()) return; if (Travel.mini && Travelling()) { TravelSub(p); Travel.dot.setLatLng(p); Travel.mini.setView(p, Travel.zoom, {animate: false}); TravelTick(); EdgeArrows(); } }
function TravelTick() { var t = performance.now(); if (t - (Travel.tick || 0) > 300) { Travel.tick = t; if (!TravelHide) { RefreshStationDots(); RefreshLineBadges(); } } }          // the map's own refresh waits for it to stop moving
function TravelRoute(paths) { if (Travel.route) { Travel.route.clearLayers(); paths.forEach(function(r) { L.polyline(r[0], {color: r[1], weight: 3, dashArray: r[2] ? '2 5' : null, interactive: false}).addTo(Travel.route); }); } }
function TravelFlight() { var R = Trip.ride, l = R && R.plan.legs[R.leg]; return l ? (l.t === 'fly' ? l.path : null) : Roam && Roam.fly; }
function TravelView() {          // zoomed in all the way on the traveller, or a flight seen whole
    var f = TravelFlight();
    if (f) LMap.fitBounds(L.latLngBounds(f), {padding: [80, 80], animate: false});
    else LMap.setView(TravelPos(), TravelZoom(), {animate: false});
}

function TravelMaxZoom() { return Math.min(LMap.getMaxZoom(), BasemapLayers.Light.options.maxNativeZoom || 18); }          // as far in as the map's own tiles go, where they are sharp

// Aboard, the train outruns the tiles at full zoom: coarser ones enlarged lie under them, each covering many times the ground, so there is always a map beneath
var TRAVEL_UNDER = [11, 14];
function TravelUnder() {
    var b = Travelling() && !Travel.free && BasemapLayers[BasemapName], url = b && b._url;
    if (Travel.underUrl === (url || null)) return;
    (Travel.under || []).forEach(function(t) { t.remove(); });
    Travel.underUrl = url || null;
    Travel.under = url ? TRAVEL_UNDER.map(function(z, i) { return L.tileLayer(url, {subdomains: b.options.subdomains, maxNativeZoom: z, maxZoom: BASEMAP_MAX_ZOOM, zIndex: i - 5, keepBuffer: 4, className: 'TravelUnder'}).addTo(LMap); }) : [];
}

// The map moved to stay on the traveller. Leaflet's own panTo drops every tile it holds when a step is longer than the screen, as fast-forwarded they are
function TravelPan(p) {
    var by = LMap.latLngToContainerPoint(p).subtract(LMap.getSize().divideBy(2)).round();
    if (by.x || by.y) { LMap._rawPanBy(by); LMap.fire('move').fire('moveend'); }
}

// The coarsest of them fetched for the whole ride as it sets off, so even fast-forwarded it does not run off the map
function TravelAhead(path) {
    var t = Travel.under && Travel.under[0], seen = {}; if (!t || !t._map || t._tileZoom !== TRAVEL_UNDER[0]) return;
    Travel.ahead = [];
    path.forEach(function(p) {
        var q = LMap.project(p, TRAVEL_UNDER[0]).divideBy(256).floor(), k = q.x + ',' + q.y; if (seen[k] || Travel.ahead.length >= 120) return;
        seen[k] = 1; var im = new Image(); im.src = t.getTileUrl({x: q.x, y: q.y, z: TRAVEL_UNDER[0]}); Travel.ahead.push(im);
    });
}

// Travelling, the zoom is held: always all the way in, on foot or aboard a train, but for a flight, seen whole
function TravelZoom() { var f = TravelFlight(), m = TravelMaxZoom(); return f ? LMap.getBoundsZoom(L.latLngBounds(f), false, L.point(160, 160)) : m; }

function TravelLock(on) {
    if (!!Travel.locked === on) return;
    if (on) { Travel.locked = ['scrollWheelZoom', 'doubleClickZoom', 'touchZoom', 'boxZoom', 'keyboard'].filter(function(h) { return LMap[h] && LMap[h].enabled(); }); Travel.locked.forEach(function(h) { LMap[h].disable(); }); }
    else { Travel.locked.forEach(function(h) { LMap[h].enable(); }); Travel.locked = null; }
    if (!Travel.snaps) { Travel.snaps = true; LMap.on('zoomend', function() { if (Travel.locked && Math.abs(LMap.getZoom() - TravelZoom()) > 0.01) TravelView(); }); }          // the zoom buttons too
}

// The whole map opens as a panel over the exploration, left in sight round it as a still picture: the one map shows both, so what it showed is copied behind it first
function TravelBackdrop(on) {
    var back = document.getElementById('TravelBehind'); back.textContent = ''; if (!on) return;
    var from = LMap.getContainer(), to = from.cloneNode(true), cs = to.querySelectorAll('canvas');
    from.querySelectorAll('canvas').forEach(function(c, i) { if (c.width && c.height) cs[i].getContext('2d').drawImage(c, 0, 0); });
    to.querySelectorAll('.leaflet-control-container').forEach(function(e) { e.remove(); });
    [to].concat(Array.from(to.querySelectorAll('[id]'))).forEach(function(e) { e.removeAttribute('id'); });
    to.removeAttribute('tabindex'); to.inert = true; back.appendChild(to);
}

function TravelLook(on) {          // the whole map, to look around or plan a trip, and back
    if (!Travelling()) return;
    Travel.free = on; TravelSync(); RoamAskClose();
    if (on) LMap.setView(TravelPos(), 12, {animate: false});
    else TravelView();
}
