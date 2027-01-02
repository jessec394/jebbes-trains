// The sidebar: the list of lines, and a line's own page with its strip of stops

// A mode's picture on a tile of its colour: the same in the Lines list, the colour key and a station's window
var MODE_ICONS = {'High-Speed Rail': 'hsr', 'Intercity Rail': 'intercity', 'Heavy Rail': 'heavyrail', 'Heavy Metro': 'metro', 'Light Metro': 'lightmetro', 'Light Rail': 'lightrail', 'Streetcar': 'streetcar', 'Monorail': 'monorail', 'Peoplemover': 'peoplemover'};
function ModeTile(id, md, size) { return '<span class="ModeTile" style="width:' + (size + 11) + 'px;height:' + (size + 11) + 'px;background:' + md.Color + ';color:' + BadgeInk(md.Color) + '">' + Ico(MODE_ICONS[md.Name || id] || 'heavyrail', size) + '</span>'; }

// The end of a group's row: how many lines, and an eye showing or hiding them (plain concatenation: the build's minifier strips spaces inside nested templates)
function GroupEnd(n, off, flip, name) {
    if (!n) return '';
    return '<span class="GroupCount">' + n + '</span><button class="ModeEye' + (off ? '' : ' active') + '" role="switch" aria-checked="' + !off + '" onclick="event.preventDefault(); event.stopPropagation(); ' + flip + '" title="' + (off ? 'Show ' : 'Hide ') + EscapeHtml(name) + '" aria-label="Show ' + EscapeHtml(name) + '">' + Ico('eye', 17) + Ico('eyeoff', 17) + '</button>';
}

// Under a group's name, who runs it (or, by operator, what it runs), the busiest first
function BuildByMode() {
    var H = '', byOp = LineGrouping === 'operator', G = {}, key = function(L) { return byOp ? L.Operator : L.ModeId; };
    Registry.forEach(L => { (G[key(L)] = G[key(L)] || []).push(L); });
    GroupOperators = Object.keys(G).sort(function(a, b) { return a.localeCompare(b); });
    var groups = byOp ? GroupOperators : Object.keys(ModesOrder);
    groups.forEach((K, gi) => {
        var LIM = G[K] || [], MD = byOp ? null : ModesOrder[K], name = byOp ? K : MD.Name, IsOff = byOp ? DisabledOperators.has(K) : DisabledModes.has(K);
        var dot = byOp ? '' : ModeTile(K, MD, 17), flip = byOp ? `ToggleOperator(${gi})` : `ToggleMode('${K}')`;
        H += `<details class='GroupBox${IsOff ? ' mode-group-off' : ''}${LIM.length ? '' : ' none'}' style='--mode:${byOp ? '#334155' : MD.Color}' ${byOp ? 'data-op-group' : 'data-mode-group'}='${byOp ? gi : K}'><summary class='GroupTitle'>${dot}<span class='GroupText'><span class='GroupTitleLabel'>${EscapeHtml(name)}</span>${LIM.length ? '' : '<small>No lines on this map</small>'}</span>${GroupEnd(LIM.length, IsOff, flip, name)}</summary><div style='padding:0 10px 10px 15px;'>`;
        if (LIM.length === 0) H += `<div style='padding:15px;text-align:center;color:#94a3b8;font-size:12px;'>No services</div>`;
        else {
            var SG = {};          // inside each group: by operator, or by mode
            LIM.forEach(L => { var k = byOp ? L.ModeId : L.Operator; (SG[k] = SG[k] || []).push(L); });
            (byOp ? Object.keys(ModesOrder).filter(m => SG[m]) : Object.keys(SG).sort((a, b) => a.localeCompare(b))).forEach(SK => {
                H += `<details class='OpGroupBox'${Object.keys(SG).length === 1 ? ' open' : ''}><summary class='OpGroupTitle'><span class='Indicator'>${Ico('chevron', 12)}</span>${byOp ? ModeTile(SK, ModesOrder[SK], 13) + EscapeHtml(ModesOrder[SK].Name) : EscapeHtml(SK)}<em>${SG[SK].length}</em></summary><div class='OpLines'>`;
                SG[SK].forEach(L => {
                    var tagged = (Modes[L.ModeId] || {}).Badge !== 'Operator';          // its tag as on the map, and its name where that says more (Said: it does not, so it is only shown once the line is open)
                    var SearchText = (L.Name + ' ' + L.Operator + ' ' + (ModesOrder[L.ModeId] ? ModesOrder[L.ModeId].Name : '')).toLowerCase();
                    H += `<div class='Item' data-lineid='${EscapeHtml(L.Id)}' data-search='${EscapeHtml(SearchText)}' style='--line-color:${L.Color}' onclick="SelectLine(${EscapeHtml(OmniJs(L.Id))})">${tagged ? LineTag(L) : ''}<div class='ItemName${tagged && BadgeText(L) === L.Name.replace(/\s+line$/i, '') ? ' Said' : ''}'>${EscapeHtml(L.Name)}</div></div><div id='Details_${EscapeHtml(L.Id)}'></div>`;
                });

                H += `</div></details>`;
            });
        }

        H += `</div></details>`;
    });

    document.getElementById('ListContainer').innerHTML = H; _DoFilterList();
    document.querySelectorAll('#LineGroupSwitch button').forEach(function(b) { b.classList.toggle('active', b.dataset.g === LineGrouping); });
    var routeBadge = document.getElementById('RouteCountBadge');
    if (routeBadge) routeBadge.textContent = Registry.length.toLocaleString();
    var stationBadge = document.getElementById('StationCountBadge');
    if (stationBadge) stationBadge.textContent = BuildAllStationGroups('').length.toLocaleString();
}

// The Lines list grouped by mode or by operator
function SetLineGrouping(g) { if (g === LineGrouping) return; LineGrouping = g; BuildByMode(); }

function SetLayerStyle(Ly, StyleObj) {
    Ly.setStyle(StyleObj);
    if (Ly.eachLayer) Ly.eachLayer(function(FL) { FL.setStyle(StyleObj); });
}

function Visuals(I) {
    ApplyLineEmphasis(L => L.Id === I, 3);
}

function UpdateHeader(I) {
    var H = document.getElementById('HeaderInfo');
    if (!I) { H.style.display = 'none'; return; }
    var L = Registry.find(X => X.Id === I);
    if (!L) { H.style.display = 'none'; return; }
    H.style.display = 'flex';
    H.style.setProperty('--line', L.Color);
    H.innerHTML = LineCardHtml(L);
}

// Route diagrams: the build sends each pattern's shape (core/route_analyzer.py); the strip of stops is drawn here, only when a line is opened
var DIA_ROW = 35, DIA_TOP = 16, DIA_MAIN = 30, DIA_COL = 16;
function DiaBase(k) { return k.split(' {')[0]; }

// Index pairs of the longest common subsequence of two station lists
function DiaAlign(a, b) {
    var n = a.length, m = b.length, L = [];
    for (var i = 0; i <= n; i++) L.push(new Int32Array(m + 1));
    for (var i2 = n - 1; i2 >= 0; i2--)
        for (var j2 = m - 1; j2 >= 0; j2--) L[i2][j2] = a[i2] === b[j2] ? L[i2 + 1][j2 + 1] + 1 : Math.max(L[i2 + 1][j2], L[i2][j2 + 1]);

    var pairs = [], x = 0, y = 0;
    while (x < n && y < m) {
        if (a[x] === b[y]) { pairs.push([x, y]); x++; y++; }
        else if (L[x + 1][y] >= L[x][y + 1]) x++;
        else y++;
    }

    return pairs;
}

// The stops on a pattern's main rail, top to bottom
function DiaSpine(shape) {
    if (shape.Type !== 'Branched') return shape.Stations.slice();
    var out = [];
    shape.Sections.forEach(function(s) { out.push.apply(out, s[1]); });
    return out;
}

function DiaLayout() {
    var lay = {rows: [], rails: [{col: 0}]};
    lay.rail = function(top, bottom, dashed, col, turn) {
        var r = {top: top, bottom: bottom, dashed: !!dashed, col: col == null ? null : col, turn: turn || null, rows: []};
        lay.rails.push(r); return r;
    };

    lay.row = function(key, rail, at, extra) {
        var r = Object.assign({key: key, rail: rail || lay.rails[0]}, extra || {});
        lay.rows.splice(at == null ? lay.rows.length : at, 0, r);
        if (rail) rail.rows.push(r);
        return r;
    };

    return lay;
}

// A pattern's rows and rails -> {lay, spine: its main-rail rows}
function DiaLayoutOf(shape) {
    var lay = DiaLayout();
    if (shape.Type !== 'Branched') {
        shape.Stations.forEach(function(k) { lay.row(k); });
        if (shape.Type === 'Loop' && lay.rows.length > 2) lay.rail(lay.rows[0], lay.rows[lay.rows.length - 1], false, null, 'bottom');
        return {lay: lay, spine: lay.rows.slice()};
    }

    var pending = [];                                               // forks waiting for the shared stop that closes them
    shape.Sections.forEach(function(sec, si) {
        if (sec[0] === 'Shared') {
            sec[1].forEach(function(k) { var r = lay.row(k); pending.forEach(function(f) { f.bottom = r; }); pending = []; });
        } else if (sec[0] === 'Split') {
            var fork = lay.rail(lay.rows.length ? lay.rows[lay.rows.length - 1] : null, null, true);
            sec[1].forEach(function(k) { lay.row(k, null, null, {note: '↓'}); });
            sec[2].forEach(function(k) { lay.row(k, fork, null, {note: '↑', muted: true, hollow: true}); });
            pending.push(fork);
        } else {
            var first = lay.rows.length;
            sec[1].forEach(function(k) { lay.row(k); });
            if (si === 0) pending.push(lay.rail(lay.rows[first], null, false, null, 'top'));          // a loop at the start comes back into the stop after it
            else if (lay.rows.length) lay.rail(lay.rows[first - 1], lay.rows[lay.rows.length - 1], false, null, 'bottom');     // a loop at the end comes back into the stop before it
        }
    });

    return {lay: lay, spine: lay.rows.filter(function(r) { return r.rail === lay.rails[0]; })};
}

// Another pattern of the line, off the drawn path it shares most with: its other stops branch (out of a stop, into a stop, or around a stretch)
function DiaMerge(lay, paths, shape) {
    var keys = DiaSpine(shape), best = null;
    if (!keys.length) return;
    paths.forEach(function(path) {
        var names = path.map(function(r) { return DiaBase(r.key); });
        [keys, keys.slice().reverse()].forEach(function(ks) {
            var pairs = DiaAlign(names, ks.map(DiaBase));
            if (!best || pairs.length > best.pairs.length) best = {path: path, keys: ks, pairs: pairs};
        });
    });

    var path = best.path, pairs = best.pairs; keys = best.keys;
    if (!pairs.length) {                                            // nothing in common: drawn on its own below
        var r0 = lay.rail(null, null, false, 0);
        paths.push(keys.map(function(k) { return lay.row(k, r0); }));
        return;
    }

    var branch = function(run, top, bottom, at) {
        if (!run.length) return [];
        var r = lay.rail(top, bottom);
        return run.map(function(k, i) { return lay.row(k, r, at + i); });
    };

    var i0 = pairs[0][0], j0 = pairs[0][1], il = pairs[pairs.length - 1][0], jl = pairs[pairs.length - 1][1];
    var mine = branch(keys.slice(0, j0), null, path[i0], lay.rows.indexOf(path[i0]));
    for (var p = 0; p + 1 < pairs.length; p++) {
        var i = pairs[p][0], j = pairs[p][1], i2 = pairs[p + 1][0], j2 = pairs[p + 1][1];
        mine = mine.concat([path[i]], branch(keys.slice(j + 1, j2), path[i], path[i2], lay.rows.indexOf(path[i2])));
    }

    paths.push(mine.concat([path[il]], branch(keys.slice(jl + 1), path[il], null, lay.rows.indexOf(path[il]) + 1)));
}

function DiaStyle(key) {
    var major = !!((AllNodes[key] || {}).Major);
    return {size: major ? 15 : 12, weight: major ? 800 : 600, dot: major ? 9 : 4.5, ink: major ? '#0f172a' : '#475569'};
}

function DiaName(key) {
    var s = AllNodes[key];
    if (!s) return key;
    var label = s.Label != null ? s.Label : key;
    if (String(s.Airport || '').trim().toLowerCase() === 'true' || s.Type === 'Airport') if (!/airport/i.test(label)) label += '<tspan dx="7" class="DiaAirport">AIRPORT</tspan>';
    return label;
}

function DiaRail(d, color, dashed) { return '<path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="3" stroke-linecap="round"' + (dashed ? ' stroke-dasharray="5,4"' : '') + '/>'; }

// Down column x from y0 to y1, bending out of / into the rail at xTop / xBottom; the `turn` end of a loop swings round past its last stop
function DiaSidePath(x, y0, y1, xTop, xBottom, turn) {
    var bend = DIA_ROW * (turn ? 0.8 : 0.45), e = 5, d;
    var arc = function(xa, xb, y) { var r = Math.abs(xb - xa) / 2; return 'A' + r + ',' + r + ' 0 0 1 ' + xb + ',' + y; };
    if (turn === 'top') d = 'M' + xTop + ',' + y0 + ' V' + (y0 - e) + ' ' + arc(xTop, x, y0 - e);
    else if (xTop != null) d = 'M' + xTop + ',' + y0 + ' C' + xTop + ',' + (y0 + bend) + ' ' + x + ',' + (y0 + bend * 0.4) + ' ' + x + ',' + (y0 + bend);
    else d = 'M' + x + ',' + y0;
    if (turn === 'bottom') return d + ' V' + (y1 + e) + ' ' + arc(x, xBottom, y1 + e) + ' V' + y1;
    return d + (xBottom != null ? ' V' + (y1 - bend) + ' C' + x + ',' + (y1 - bend * 0.4) + ' ' + xBottom + ',' + (y1 - bend) + ' ' + xBottom + ',' + y1 : ' V' + y1);
}

function DiaRender(lay, color) {
    if (!lay.rows.length) return '';
    var idx = new Map(lay.rows.map(function(r, i) { return [r, i]; })), ys = lay.rows.map(function(_, i) { return DIA_TOP + i * DIA_ROW; });
    var spans = [], taken = [];
    lay.rails.slice(1).forEach(function(rl) {                      // the rows each side rail covers, then the first column free there
        var ends = [rl.top, rl.bottom].concat(rl.rows).filter(function(r) { return r != null; }).map(function(r) { return idx.get(r); });
        if (ends.length) spans.push([rl, Math.min.apply(null, ends), Math.max.apply(null, ends)]);
    });

    spans.forEach(function(s) {
        var rl = s[0], a = s[1], b = s[2];
        if (rl.col == null) for (var c = 1; c < 99; c++) if (!taken.some(function(t) { return t[0] === c && a < t[2] && t[1] < b; })) { rl.col = c; break; }
        taken.push([rl.col, a, b]);
    });

    var textX = Math.max.apply(null, lay.rails.map(function(rl) { return DIA_MAIN + DIA_COL * rl.col + (rl.turn ? 10 : 0); })) + 18, body = [];
    var main = lay.rows.filter(function(r) { return r.rail === lay.rails[0]; });
    if (main.length > 1) body.push(DiaRail('M' + DIA_MAIN + ',' + ys[idx.get(main[0])] + ' V' + ys[idx.get(main[main.length - 1])], color));
    spans.forEach(function(s) {
        var rl = s[0], x = DIA_MAIN + DIA_COL * rl.col + (rl.turn ? 10 : 0);          // a loop is a little wider, so its turn reads as one
        if (rl.col === 0) { body.push(DiaRail('M' + x + ',' + ys[s[1]] + ' V' + ys[s[2]], color)); return; }
        var atX = function(r) { return r == null ? null : DIA_MAIN + DIA_COL * r.rail.col; };
        body.push(DiaRail(DiaSidePath(x, ys[s[1]], ys[s[2]], atX(rl.top), atX(rl.bottom), rl.turn), color, rl.dashed));
    });

    lay.rows.forEach(function(r) {
        var y = ys[idx.get(r)], x = DIA_MAIN + DIA_COL * r.rail.col, st = DiaStyle(r.key), rad = st.dot - (r.hollow ? 1 : 0), hole = !r.hollow && st.dot > 5 ? 4 : 0;          // hole: a major stop's dot has a small one in the middle
        body.push('<circle class="station-dot' + (hole ? ' major' : '') + '" data-station="' + r.key + '" cx="' + x + '" cy="' + y + '" r="' + (hole ? (rad + hole) / 2 : rad) + '" ' + (hole ? 'fill="#fff" stroke="' + color + '" stroke-width="' + (rad - hole) + '"' : r.hollow ? 'fill="#fff" stroke="' + color + '" stroke-width="2.5"' : 'fill="' + color + '"') + '/>');
        body.push('<text class="station-label' + (st.dot > 5 ? ' major' : '') + '" data-station="' + r.key + '" x="' + textX + '" y="' + (y + 5) + '" font-size="' + st.size + '" fill="' + (r.muted ? '#475569' : st.ink) + '" font-weight="' + st.weight + '">' +
                  DiaName(r.key) + (r.note ? '<tspan dx="6" font-size="13" font-weight="700" fill="#64748b">' + r.note + '</tspan>' : '') + '</text>');
    });

    return '<svg width="100%" height="' + Math.max(60, ys[ys.length - 1] + DIA_ROW) + '" style="display:block">' + body.join('') + '</svg>';
}

// A pattern's shape with its stops' names in place of their indexes in its list of stops (worked out once)
function PatternShape(P) {
    if (!P.Shape) return null;
    if (!P._shape) {
        var k = function(ix) { return ix.map(function(i) { return P.Stations[i]; }); }, s = P.Shape;
        P._shape = s.Type !== 'Branched' ? {Type: s.Type, Stations: k(s.Stations)} : {Type: 'Branched', Sections: s.Sections.map(function(x) { return [x[0]].concat(x.slice(1).map(k)); })};
    }

    return P._shape;
}

function PatternDiagram(shape, color) { return shape ? DiaRender(DiaLayoutOf(shape).lay, color) : ''; }

// Every pattern of a line on one diagram: the one with the most stops is the main rail, the others branch off it
function LineDiagram(shapes, color) {
    shapes = shapes.filter(Boolean);
    if (shapes.length < 2) return '';
    var order = shapes.map(function(_, i) { return i; }).sort(function(a, b) { return DiaSpine(shapes[b]).length - DiaSpine(shapes[a]).length || a - b; });
    var first = DiaLayoutOf(shapes[order[0]]), paths = [first.spine];
    order.slice(1).forEach(function(i) { DiaMerge(first.lay, paths, shapes[i]); });
    return DiaRender(first.lay, color);
}

function RenderDetails(I) {
    var L = Registry.find(X => X.Id === I);
    var T = document.getElementById('Details_' + I);
    if (!T || T.innerHTML !== "") {
        if (T) T.innerHTML = "";
        return;
    }

    // A line with several patterns opens on one diagram of all of them; each pattern's own stays a click away
    var Shapes = L.Patterns.map(PatternShape), All = LineDiagram(Shapes, L.Color);          // drawn now, when the line is opened
    var H = ThroughOfLine(L); H += All ? `<details class='PatternBox' open><summary class='PatternTitle'><span class='Indicator'>${Ico('chevron', 12)}</span>All services</summary><div class='PatternContent'>${All}</div></details>` : "";
    L.Patterns.forEach((P, Idx) => {
        H += `<details class='PatternBox'${All ? '' : ' open'}><summary class='PatternTitle'><span class='Indicator'>${Ico('chevron', 12)}</span>${EscapeHtml(P.Name)}</summary><div class='PatternContent'>${PatternDiagram(Shapes[Idx], L.Color)}</div></details>`;
    });

    T.innerHTML = H;

    document.querySelectorAll('#Details_' + I + ' [data-station]').forEach(El => {
        El.childNodes.forEach(Node => {
            if (Node.nodeType === 3) {
                var Cleaned = CleanStationName(Node.textContent);
                if (Cleaned !== Node.textContent) Node.textContent = Cleaned;
            }
        });
    });

    document.querySelectorAll('#Details_' + I + ' .station-label, #Details_' + I + ' .station-dot').forEach(El => {
        let StationKey = El.getAttribute('data-station');
        if (StationKey) {
            El.addEventListener('mouseover', () => {
                HighlightStationMarker(StationKey, true);
                document.querySelectorAll(`[data-station="${StationKey}"]`).forEach(E => E.classList.add('diagram-hover'));
            });

            El.addEventListener('mouseout', () => {
                HighlightStationMarker(StationKey, false);
                document.querySelectorAll(`[data-station="${StationKey}"]`).forEach(E => E.classList.remove('diagram-hover'));
            });

            El.addEventListener('click', () => ShowStationPopup(StationKey));
        }
    });
}

function HideLayer(Ly) {
    Ly.setStyle({opacity: 0, fillOpacity: 0});
}

function ShowLayer(Ly, Color, Weight) {
    Ly.setStyle({color: Color, weight: Weight, opacity: 1.0, fillOpacity: 0.2});
}

function _DoFilterList() {          // the Lines list filtered by its own box, or else by the main search
    var LF = document.getElementById('LineFilterInput'), Q = ((LF && LF.value.trim()) || document.getElementById('SearchInput').value).toLowerCase().trim();
    document.querySelectorAll('.GroupBox').forEach(G => {
        var GM = false;
        G.querySelectorAll('.OpGroupBox').forEach(OG => {
            var OM = false;
            OG.querySelectorAll('.Item').forEach(El => {
                var M = Q === "" || El.dataset.search.includes(Q);
                El.style.display = M ? '' : 'none';
                if (M) OM = true;
            });

            OG.style.display = OM ? 'block' : 'none';
            if (OM) GM = true;
            if (OM && Q !== "") OG.open = true;
        });

        G.style.display = Q === "" || GM ? 'block' : 'none';
        if (Q !== "" && GM) G.open = true;
    });
}
