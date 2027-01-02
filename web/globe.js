// The opening globe and its ring of flags

// The 23 sovereign states of North America, clockwise around the splash ring; codes name the flag files
var NORTH_AMERICA_FLAG_CODES = [
    'ATG', 'BHS', 'BLZ', 'BRB', 'CAN', 'CRI', 'CUB', 'DMA',
    'DOM', 'GRD', 'GTM', 'HND', 'HTI', 'JAM', 'KNA', 'LCA',
    'MEX', 'NIC', 'PAN', 'SLV', 'TTO', 'USA', 'VCT'
];

// Wraps each flag around the ring as rotated vertical strips, each wedge clipped to its own sector
var FlagWedges = {};      // country code -> <div class="FlagWedge">
var FLAG_POP_DISTANCE = 16;   // ring units (720 viewBox) a hovered flag moves outward

// Each wedge is its own layer so popping one out is a cheap GPU transform
function BuildFlagRing() {
    var host = document.getElementById('FlagRing');
    if (!host) return;

    var SIZE = 720;
    var cx = SIZE / 2, cy = SIZE / 2;
    var rOuter = SIZE / 2 - 4;
    var rInner = rOuter * 0.83;
    var rMid = (rOuter + rInner) / 2;
    var count = NORTH_AMERICA_FLAG_CODES.length;
    var wedgeDeg = 360 / count;
    var SLICES = 10;
    var PAD = 34;   // room around a wedge for its glow and outline
    var rad = Math.PI / 180;
    var pct = function(v) { return (v / SIZE * 100).toFixed(4) + '%'; };

    function xy(r, deg) { return [cx + r * Math.sin(deg * rad), cy - r * Math.cos(deg * rad)]; }
    function pt(r, deg) { var p = xy(r, deg); return p[0].toFixed(2) + ' ' + p[1].toFixed(2); }

    var base = ['<svg class="FlagRingBase" viewBox="0 0 ' + SIZE + ' ' + SIZE + '" aria-hidden="true">',
        '<defs><filter id="FlagGlowBlur" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="9"></feGaussianBlur></filter></defs>',
        '<circle class="FlagWedgeArcs" cx="' + cx + '" cy="' + cy + '" r="' + rOuter + '"></circle>',
        '<circle class="FlagWedgeArcs" cx="' + cx + '" cy="' + cy + '" r="' + rInner + '"></circle>'];
    var wedges = [];
    var hits = ['<svg id="FlagRingSvg" class="FlagRingHits" viewBox="0 0 ' + SIZE + ' ' + SIZE + '" aria-hidden="true"><g id="FlagHitLayer">'];

    NORTH_AMERICA_FLAG_CODES.forEach(function(code, k) {
        var a0 = k * wedgeDeg, a1 = a0 + wedgeDeg, aMid = a0 + wedgeDeg / 2;
        var href = FLAG_IMAGE_BASE + '/' + encodeURIComponent(code) + '.webp';
        var large = wedgeDeg > 180 ? 1 : 0;
        var sector =
            'M' + pt(rOuter, a0) + ' A' + rOuter + ' ' + rOuter + ' 0 ' + large + ' 1 ' + pt(rOuter, a1) +
            ' L' + pt(rInner, a1) + ' A' + rInner + ' ' + rInner + ' 0 ' + large + ' 0 ' + pt(rInner, a0) + ' Z';
        var arcs =
            'M' + pt(rOuter, a0) + ' A' + rOuter + ' ' + rOuter + ' 0 ' + large + ' 1 ' + pt(rOuter, a1) +
            ' M' + pt(rInner, a1) + ' A' + rInner + ' ' + rInner + ' 0 ' + large + ' 0 ' + pt(rInner, a0);
        var sides = 'M' + pt(rInner, a0) + ' L' + pt(rOuter, a0) + ' M' + pt(rInner, a1) + ' L' + pt(rOuter, a1);

        base.push('<line class="FlagWedgeDivider" x1="' + pt(rInner, a0).replace(' ', '" y1="') + '" x2="' + pt(rOuter, a0).replace(' ', '" y2="') + '"></line>');
        hits.push('<path class="FlagHit" data-code="' + code + '" d="' + sector + '"></path>');

        // This wedge's bounding box (sampled along both arcs), padded.
        var xs = [], ys = [];
        for (var j = 0; j <= 8; j++) {
            var a = a0 + (a1 - a0) * j / 8;
            [rOuter, rInner].forEach(function(r) { var p = xy(r, a); xs.push(p[0]); ys.push(p[1]); });
        }

        var x0 = Math.min.apply(null, xs) - PAD, y0 = Math.min.apply(null, ys) - PAD;
        var w = Math.max.apply(null, xs) + PAD - x0, h = Math.max.apply(null, ys) + PAD - y0;
        var origin = xy(rMid, aMid);

        var vb = 'viewBox="' + x0.toFixed(2) + ' ' + y0.toFixed(2) + ' ' + w.toFixed(2) + ' ' + h.toFixed(2) + '"';
        // The glow is a separate layer so fading it in doesn't re-render the blurred flag
        var glow = '<svg class="FlagWedgeGlowLayer" ' + vb + '><path class="FlagWedgeGlow" d="' + sector + '" filter="url(#FlagGlowBlur)"></path></svg>';
        var svg = ['<svg class="FlagWedgeFlag" ' + vb + '>',
            '<clipPath id="FlagClip' + k + '"><path d="' + sector + '"></path></clipPath>',
            '<g clip-path="url(#FlagClip' + k + ')">'];
        for (var i = 0; i < SLICES; i++) {
            var s0 = a0 + (i / SLICES) * wedgeDeg;
            var s1 = a0 + ((i + 1) / SLICES) * wedgeDeg;
            var mid = (s0 + s1) / 2;
            // Chord across this slice at mid-ring, padded 12% so neighbouring slices overlap without gaps
            var chord = 2 * rMid * Math.sin(((s1 - s0) * rad) / 2) * 1.12;
            svg.push(
                '<g transform="translate(' + cx + ',' + cy + ') rotate(' + mid.toFixed(3) + ')">' +
                    '<svg x="' + (-chord / 2).toFixed(3) + '" y="' + (-rOuter).toFixed(3) +
                        '" width="' + chord.toFixed(3) + '" height="' + (rOuter - rInner).toFixed(3) +
                        '" viewBox="' + (i * 100 / SLICES).toFixed(3) + ' 0 ' + (100 / SLICES).toFixed(3) + ' 100" preserveAspectRatio="none">' +
                        '<image href="' + href + '" x="0" y="0" width="100" height="100" preserveAspectRatio="none"></image>' +
                    '</svg>' +
                '</g>'
            );
        }

        svg.push('</g>',
            '<path class="FlagWedgeArcs" d="' + arcs + '"></path>',
            '<path class="FlagWedgeSides" d="' + sides + '"></path>',
            '</svg>');

        wedges.push(
            '<div class="FlagWedge" data-code="' + code + '" style="' +
                'left:' + pct(x0) + ';top:' + pct(y0) + ';width:' + pct(w) + ';height:' + pct(h) + ';' +
                '--pop-x:' + (FLAG_POP_DISTANCE * Math.sin(aMid * rad) / SIZE).toFixed(5) + ';' +
                '--pop-y:' + (-FLAG_POP_DISTANCE * Math.cos(aMid * rad) / SIZE).toFixed(5) + ';' +
                'transform-origin:' + ((origin[0] - x0) / w * 100).toFixed(2) + '% ' + ((origin[1] - y0) / h * 100).toFixed(2) + '%">' +
                glow + svg.join('') +
            '</div>'
        );
    });

    base.push('</svg>');
    hits.push('</g></svg>');
    host.innerHTML = base.join('') + wedges.join('') + hits.join('');

    host.querySelectorAll('.FlagWedge').forEach(function(el) {
        FlagWedges[el.getAttribute('data-code')] = el;
    });
}

// Ring sheen: a CSS-animated highlight sweeping round the flag band

function BuildRingEffects() {
    var ring = document.getElementById('FlagRing');
    if (!ring) return;
    var sheen = document.createElement('div');
    sheen.id = 'FlagRingSheen';
    sheen.setAttribute('aria-hidden', 'true');
    ring.insertBefore(sheen, ring.querySelector('.FlagRingHits'));
}

// View title: the pill naming the country or subdivision being viewed, doubling as the back button

function SetViewFlag(img, code) {
    if (!img) return;
    if (code) {
        var src = FLAG_ICON_BASE + '/' + encodeURIComponent(code) + '.webp';
        if (img.getAttribute('src') !== src) img.setAttribute('src', src);
        img.style.display = '';
    } else {
        img.style.display = 'none';
    }
}

function UpdateSplashViewTitle() {
    var code = SplashFocusCode;
    if (!code || !SplashData) return;   // hidden with the country view; keep the last text while it fades
    var country = SplashData.Countries[code];
    var sub = SplashSubZoom && SplashSubZoom.code === code ? country.Subs[SplashSubZoom.index] : null;
    var title = document.getElementById('SplashViewTitleText');
    var subtitle = document.getElementById('SplashViewSubtitleText');
    var back = document.getElementById('SplashBack');
    if (sub) {
        title.textContent = sub.Name;
        SetViewFlag(document.getElementById('SplashViewTitleFlag'), null);
        subtitle.textContent = country.Name;
        SetViewFlag(document.getElementById('SplashViewSubtitleFlag'), code);
        back.classList.add('two-line');
        back.setAttribute('aria-label', 'Back to ' + country.Name);
    } else {
        title.textContent = country.Name;
        SetViewFlag(document.getElementById('SplashViewTitleFlag'), code);
        back.classList.remove('two-line');
        back.setAttribute('aria-label', 'Back to North America');
    }

    back.setAttribute('title', back.getAttribute('aria-label'));
}

// Splash map: countries from data/regions, pre-projected at build time; click a country to zoom into its subdivisions

var SplashData = null;
var SplashContentEl = null;              // #SplashContent: state classes (focused / settled / isolated) live here
var SplashSvg = null, SplashLand = null, SplashSubLayer = null;   // invisible pointer targets
var SplashCountryEls = {};               // code -> [path, optional island hit circle]
var SplashHits = { country: [], sub: [] };   // [{key, x, y}] for nearest-centre resolution
var SplashHoverCode = null;              // hovered country (continent view)
var SplashSubHover = null;               // hovered subdivision index (country view)
var SplashFocusCode = null;              // country currently zoomed into
var SplashFlagHover = null;              // flag under the pointer on the ring
var SplashFlagClicked = null;            // flag just clicked (not re-popped until the pointer leaves it)
var SplashSubZoom = null;                // {code, index, s, fx, fy, isolated} while zoomed onto one subdivision
var SplashStationFocus = false;          // current zoom was driven by the selected station
var SPLASH_SUB_ZOOM_MS = 650;
var SPLASH_SUB_ZOOM_RADIUS = 330;        // station's subdivision (neighbours visible) framed to about this radius (of 500)
var SPLASH_ISOLATE_RADIUS = 410;         // a clicked subdivision, shown on its own, fills a bit more
var SplashZoomToken = 0;                 // invalidates in-flight animations
var SplashZoomFrame = null;
var SPLASH_ZOOM_MS = 900;

// Everything in the disc is drawn on one canvas; an invisible svg on top holds the pointer targets

var Scene = {
    canvas: null, ctx: null, dpr: 1,
    countries: [],                // [{code, path: Path2D}] continent view
    continentLines: null,         // line set, continent coordinates
    subs: [],                     // [{path, fine}] focused country's subdivisions
    countryLines: null,           // line set, focused country's coordinates
    land: [1, 0, 0, 1, 0, 0],     // transform of the continent layer   (canvas-style a b c d e f)
    sub:  [1, 0, 0, 1, 0, 0],     // transform of the subdivision layer (may include rotation)
    focusOutline: null,           // Path2D: focused country, continent coords (masks its lines)
    countryOutline: null,         // Path2D: all its subdivisions, country coords (masks country lines)
    selected: null,               // subdivision index with the heavy outline (station)
    isolated: null,               // subdivision index shown on its own
    dot: null,                    // [x, y] station dot, subdivision coordinates
    anim: {},                     // key -> [current, target]
    style: {},
    frame: null, last: 0
};

var SPLASH_COLORS = { land: '#ffffff', hover: '#0f172a', border: '#8a9bb3', selected: '#0f172a' };

// Eased values. A missing key starts at `initial` (default 0).
function A(key, initial) {
    var a = Scene.anim[key];
    return a ? a[0] : (initial === undefined ? 0 : initial);
}

function AnimTo(key, target, initial) {
    var a = Scene.anim[key];
    if (!a) {
        Scene.anim[key] = [initial === undefined ? target : initial, target];
    } else {
        if (a[1] === target) return;
        a[1] = target;
    }

    RequestSplashDraw();
}

function AnimSnap(key, value) {
    Scene.anim[key] = [value, value];
}

// Hover highlights ease quickly, fades a little slower.
function AnimRate(key) { return key.charAt(1) === ':' && (key.charAt(0) === 'h' || key.charAt(0) === 's') ? 55 : 110; }

function RequestSplashDraw() {
    if (Scene.frame === null && Scene.ctx) Scene.frame = requestAnimationFrame(SceneFrame);
}

function SceneFrame(now) {
    Scene.frame = null;
    if (StepScene(now)) RequestSplashDraw();
    else Scene.last = 0;
}

// Advances the eased values one frame and redraws. True while anything moves.
function StepScene(now) {
    var dt = Scene.last ? Math.min(64, now - Scene.last) : 16;
    Scene.last = now;
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var moving = false;
    Object.keys(Scene.anim).forEach(function(key) {
        var a = Scene.anim[key];
        if (a[0] === a[1]) return;
        a[0] += (a[1] - a[0]) * (reduce ? 1 : 1 - Math.exp(-dt / AnimRate(key)));
        if (Math.abs(a[1] - a[0]) < 0.004) a[0] = a[1];
        else moving = true;
    });

    DrawSplash();
    return moving;
}

function MixColor(a, b, t) {
    if (t <= 0) return a;
    if (t >= 1) return b;
    var pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
    var r = Math.round(((pa >> 16) & 255) * (1 - t) + ((pb >> 16) & 255) * t);
    var g = Math.round(((pa >> 8) & 255) * (1 - t) + ((pb >> 8) & 255) * t);
    var bl = Math.round((pa & 255) * (1 - t) + (pb & 255) * t);
    return 'rgb(' + r + ',' + g + ',' + bl + ')';
}

function MatrixScale(m) { return Math.hypot(m[0], m[1]); }

// Canvas transform for a layer matrix, in canvas pixels.
function ApplyLayer(m, base) {
    Scene.ctx.setTransform(base * m[0], base * m[1], base * m[2], base * m[3], base * m[4], base * m[5]);
}

function DrawSplash() {
    var ctx = Scene.ctx;
    if (!ctx) return;
    var c = Scene.canvas;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    var base = c.width / (SplashData.Size || 1000);
    var px = Scene.dpr;   // one CSS pixel, in canvas pixels
    ctx.lineJoin = 'round';

    // Continent layer
    var cont = A('cont', 1);
    if (cont > 0.003) {
        var m = Scene.land, k = base * MatrixScale(m);
        var countryAlpha = function(code) { return code === '_' ? 1 - A('focused') : A('c:' + code, 1); };
        ApplyLayer(m, base);
        Scene.countries.forEach(function(cn) {
            var a = cont * countryAlpha(cn.code);
            if (a < 0.003) return;
            ctx.globalAlpha = a;
            ctx.fillStyle = MixColor(SPLASH_COLORS.land, SPLASH_COLORS.hover, A('h:' + cn.code));
            ctx.fill(cn.path, 'evenodd');
        });

        // '+CODE' groups are lines crossing into CODE, drawn only while it is focused so lines reach its border
        DrawLineSet(Scene.continentLines, m, cont, function(key) {
            if (key.charAt(0) === '+') return key.slice(1) === SplashFocusCode ? A('c:' + SplashFocusCode, 1) : 0;
            return countryAlpha(key);
        }, base, function(key) {
            var region = key.charAt(0) === '+' ? key.slice(1) : key;
            return region === SplashFocusCode ? Scene.focusOutline : null;
        });

        ApplyLayer(m, base);
        ctx.strokeStyle = SPLASH_COLORS.border;
        ctx.lineWidth = 1.1 * px / k;
        Scene.countries.forEach(function(cn) {
            var a = cont * countryAlpha(cn.code);
            if (a < 0.003) return;
            ctx.globalAlpha = a;
            ctx.stroke(cn.path);
        });

        // Rings around hovered island nations (their round pointer targets).
        DrawHitRings(SplashHits.country, 'h:', cont * (1 - A('focused')), base, IDENTITY);
    }

    // Subdivision layer
    var subA = A('sub');
    if (subA > 0.003 && Scene.subs.length) {
        var n = Scene.sub, ks = base * MatrixScale(n);
        var subAlpha = function(i) { return Scene.isolated === null || Scene.isolated === +i ? 1 : A('iso'); };
        var subPath = function(i) { return (Scene.isolated === i && Scene.subs[i].fine) || Scene.subs[i].path; };
        ApplyLayer(n, base);
        Scene.subs.forEach(function(sb, i) {
            var a = subA * subAlpha(i);
            if (a < 0.003) return;
            ctx.globalAlpha = a;
            ctx.fillStyle = MixColor(SPLASH_COLORS.land, SPLASH_COLORS.hover, A('s:' + i));
            ctx.fill(subPath(i), 'evenodd');
        });

        // '+i' groups are lines crossing into subdivision i, drawn only while it is isolated
        DrawLineSet(Scene.countryLines, n, subA, function(key) {
            if (key.charAt(0) === '+') return Scene.isolated !== null && +key.slice(1) === Scene.isolated ? 1 : 0;
            return subAlpha(key);
        }, base, function(key) {
            var region = key.charAt(0) === '+' ? +key.slice(1) : +key;
            return Scene.isolated !== null && region === Scene.isolated ? subPath(Scene.isolated) : Scene.countryOutline;
        });

        ApplyLayer(n, base);
        ctx.strokeStyle = SPLASH_COLORS.border;
        ctx.lineWidth = 1.1 * px / ks;
        Scene.subs.forEach(function(sb, i) {
            var a = subA * subAlpha(i);
            if (a < 0.003) return;
            ctx.globalAlpha = a;
            ctx.stroke(subPath(i));
        });

        if (Scene.selected !== null && Scene.subs[Scene.selected]) {
            ctx.globalAlpha = subA;
            ctx.strokeStyle = SPLASH_COLORS.selected;
            ctx.lineWidth = 2.6 * px / ks;
            ctx.stroke(subPath(Scene.selected));
        }

        DrawHitRings(SplashHits.sub, 's:', subA * (1 - A('iso')), base, n);

        if (Scene.dot) {
            // Screen-space dot: white ring, dark core.
            var dx = base * (n[0] * Scene.dot[0] + n[2] * Scene.dot[1] + n[4]);
            var dy = base * (n[1] * Scene.dot[0] + n[3] * Scene.dot[1] + n[5]);
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.globalAlpha = subA;
            ctx.beginPath(); ctx.arc(dx, dy, 6.5 * px, 0, Math.PI * 2); ctx.fillStyle = '#ffffff'; ctx.fill();
            ctx.beginPath(); ctx.arc(dx, dy, 4 * px, 0, Math.PI * 2); ctx.fillStyle = SPLASH_COLORS.selected; ctx.fill();
        }
    }

    ctx.globalAlpha = 1;
}

function DrawHitRings(hits, prefix, alpha, base, m) {
    if (alpha < 0.003) return;
    var ctx = Scene.ctx;
    var sc = MatrixScale(m);
    hits.forEach(function(h) {
        var a = A(prefix + h.key);
        if (a < 0.01) return;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = alpha * a * 0.85;
        ctx.strokeStyle = SPLASH_COLORS.selected;
        ctx.lineWidth = 1.6 * Scene.dpr;
        ctx.beginPath();
        ctx.arc(base * (m[0] * h.x + m[2] * h.y + m[4]), base * (m[1] * h.x + m[3] * h.y + m[5]), base * sc * h.r, 0, Math.PI * 2);
        ctx.stroke();
    });
}

// Lines grouped by region, each fading with its region and clipped to clipFor(key) when that gives an outline
function DrawLineSet(set, m, alpha, regionAlpha, base, clipFor) {
    if (!set) return;
    var ctx = Scene.ctx;
    var k = base * MatrixScale(m);
    ['Fantasy', 'Present'].forEach(function(category) {
        var catA = alpha * A(category);
        if (catA < 0.003 || !set[category]) return;
        var batches = [];   // [{clip, keys}]
        Object.keys(set[category]).forEach(function(key) {
            if (catA * regionAlpha(key) < 0.003) return;
            var clip = clipFor ? clipFor(key) : null;
            var batch = batches.filter(function(bt) { return bt.clip === clip; })[0];
            if (!batch) batches.push(batch = { clip: clip, keys: [] });
            batch.keys.push(key);
        });

        batches.forEach(function(batch) {
            ctx.save();
            ApplyLayer(m, base);
            if (batch.clip) ctx.clip(batch.clip, 'nonzero');
            ctx.strokeStyle = Scene.style.lineColor;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            batch.keys.forEach(function(key) {
                ctx.globalAlpha = catA * regionAlpha(key) * Scene.style.lineAlpha;
                set[category][key].forEach(function(group) {
                    // Widths are screen px, whatever the zoom.
                    ctx.lineWidth = group.w * Scene.style.lineScale * 0.8 * Scene.dpr / k;
                    for (var i = 0; i < group.paths.length; i++) ctx.stroke(group.paths[i]);
                });
            });

            ctx.restore();
        });
    });
}

// {Fantasy: {region: [{w, paths}]}, Present: ...} from the build's path strings, one Path2D per stretch
function BuildLineSet(lines) {
    var modes = SplashData.LineModes || {};
    var set = {};
    ['Fantasy', 'Present'].forEach(function(category) {
        var byRegion = lines && lines[category];
        if (!byRegion) return;
        set[category] = {};
        Object.keys(byRegion).forEach(function(key) {
            var byMode = byRegion[key];
            set[category][key] = Object.keys(modes).filter(function(m) { return byMode[m]; }).map(function(m) {
                return { w: modes[m][1], paths: byMode[m].split(/(?=M)/).map(function(d) { return new Path2D(d); }) };
            });
        });
    });

    return set;
}

// Line colour, alpha and width scale come from CSS custom properties so they stay tweakable in styles.css
function RefreshSplashStyle() {
    if (!SplashContentEl) return;
    var cs = getComputedStyle(SplashContentEl);
    Scene.style.lineColor = cs.getPropertyValue('--line-color').trim() || '#475569';
    Scene.style.lineAlpha = parseFloat(cs.getPropertyValue('--line-alpha')) || 0.22;
    Scene.style.lineScale = parseFloat(cs.getPropertyValue('--line-scale')) || 1;
    RequestSplashDraw();
}

function ResizeSplashCanvas() {
    var c = Scene.canvas;
    if (!c) return;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var w = Math.max(1, Math.round(c.clientWidth * dpr));
    if (c.width !== w || c.height !== w) { c.width = w; c.height = w; }
    Scene.dpr = dpr;
    RefreshSplashStyle();
    DrawSplash();
}

// The splash shows the Future Vision; once docked the globe follows the map's view switch
function SetSplashLineMode(mode) {
    AnimTo('Fantasy', mode === 'Fantasy' ? 1 : 0);
    AnimTo('Present', mode === 'Present' ? 1 : 0);
    var f = document.getElementById('GlobeModeFantasy');
    var p = document.getElementById('GlobeModePresent');
    if (f) f.classList.toggle('active', mode === 'Fantasy');
    if (p) p.classList.toggle('active', mode === 'Present');
}

var IDENTITY = [1, 0, 0, 1, 0, 0];

// Moves a layer to matrix m; pointer targets follow except mid-animation
function SetSplashLayer(which, m, moveTargets) {
    Scene[which] = m;
    if (moveTargets !== false) {
        var el = which === 'land' ? SplashLand : SplashSubLayer;
        if (m.join(' ') === '1 0 0 1 0 0') el.removeAttribute('transform');
        else el.setAttribute('transform', 'matrix(' + m.join(' ') + ')');
    }

    RequestSplashDraw();
}

// State classes drive the pointer targets via CSS; drawing follows through eased values
function SetSplashState(name, on) {
    SplashContentEl.classList.toggle(name, on);
    if (name === 'focused') AnimTo('focused', on ? 1 : 0, 0);
}

function BuildSplashMap() {
    var host = document.getElementById('SplashContent');
    SplashData = (typeof SplashRegions !== 'undefined') ? SplashRegions : null;
    if (!host || !SplashData || !SplashData.Countries) return;
    SplashContentEl = host;

    var size = SplashData.Size || 1000;
    var out = [];
    out.push('<canvas id="SplashCanvas" class="SplashLayer" aria-hidden="true"></canvas>');
    out.push('<svg id="SplashMapSvg" class="SplashLayer" viewBox="0 0 ' + size + ' ' + size + '" role="img" aria-label="Map of North America">');
    out.push('<g id="SplashLand">');
    Object.keys(SplashData.Countries).forEach(function(code) {
        out.push('<path class="SplashCountry" data-code="' + code + '" d="' + SplashData.Countries[code].D + '"></path>');
    });

    out.push('</g>');
    // Island nations too small to point at get an invisible round target
    out.push('<g id="SplashIslandHitLayer">');
    Object.keys(SplashData.Countries).forEach(function(code) {
        var hit = SplashData.Countries[code].Hit;
        if (!hit) return;
        SplashHits.country.push({ key: code, x: hit[0], y: hit[1], r: hit[2] });
        out.push('<circle class="SplashHit" data-code="' + code + '" cx="' + hit[0] + '" cy="' + hit[1] + '" r="' + hit[2] + '"></circle>');
    });

    out.push('</g>');
    out.push('<g id="SplashSubLayer"></g>');
    out.push('</svg>');

    host.innerHTML = out.join('');
    SplashSvg = document.getElementById('SplashMapSvg');
    SplashLand = document.getElementById('SplashLand');
    SplashSubLayer = document.getElementById('SplashSubLayer');
    SplashSvg.querySelectorAll('[data-code]').forEach(function(el) {
        var code = el.getAttribute('data-code');
        (SplashCountryEls[code] = SplashCountryEls[code] || []).push(el);
    });

    Scene.canvas = document.getElementById('SplashCanvas');
    Scene.ctx = Scene.canvas.getContext('2d');
    Scene.countries = Object.keys(SplashData.Countries).map(function(code) {
        return { code: code, path: new Path2D(SplashData.Countries[code].D) };
    });

    Scene.continentLines = BuildLineSet(SplashData.Lines);
    AnimSnap('Fantasy', 1);
    AnimSnap('Present', 0);
    if (window.ResizeObserver) new ResizeObserver(ResizeSplashCanvas).observe(Scene.canvas);
    ResizeSplashCanvas();

    // Pointer moves are handled at most once per frame.
    var pending = null;
    function handle(e) {
        PositionSplashLabel(e);
        var t = ResolveSplashTarget(e);
        if (SplashFocusCode) SetSplashSubHover(t && t.kind === 'sub' ? t.key : null);
        else SetSplashHover(t && t.kind === 'country' ? t.key : null);
    }

    SplashSvg.addEventListener('pointermove', function(e) {
        if (!pending) requestAnimationFrame(function() { var ev = pending; pending = null; if (ev) handle(ev); });
        pending = e;
    });

    SplashSvg.addEventListener('pointerdown', handle);   // taps on touch screens: right away
    SplashSvg.addEventListener('pointerleave', function(e) {
        pending = null;
        // A finger "leaves" as soon as it lifts; keep a tapped name showing.
        if (e.pointerType === 'touch') return;
        SetSplashHover(null);
        SetSplashSubHover(null);
    });
}

// The country or subdivision under the pointer; overlapping round targets go to the nearest centre
function ResolveSplashTarget(e) {
    var t = e.target;
    if (!t || !t.getAttribute) return null;
    var kind = t.hasAttribute('data-sub') ? 'sub' : (t.hasAttribute('data-code') ? 'country' : null);
    if (!kind) return null;
    var key = kind === 'sub' ? +t.getAttribute('data-sub') : t.getAttribute('data-code');
    if (!t.classList.contains('SplashHit')) return { kind: kind, key: key };

    // Subdivision targets live in the (possibly zoomed) subdivision layer.
    var ctm = (kind === 'sub' ? SplashSubLayer : SplashSvg).getScreenCTM();
    if (!ctm) return { kind: kind, key: key };
    var p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    var best = key, bestD = Infinity;
    SplashHits[kind].forEach(function(h) {
        var d = (h.x - p.x) * (h.x - p.x) + (h.y - p.y) * (h.y - p.y);
        if (d < bestD) { bestD = d; best = h.key; }
    });

    return { kind: kind, key: best };
}

// Keeps the name tooltip above the pointer, clamped inside the patch
var SplashLabelHalf = 60;
function PositionSplashLabel(e) {
    var label = document.getElementById('SplashLabel');
    var patch = document.getElementById('SplashPatch');
    if (!label || !patch) return;
    var rect = patch.getBoundingClientRect();
    var x = Math.min(Math.max(e.clientX - rect.left, SplashLabelHalf + 8), rect.width - SplashLabelHalf - 8);
    var y = Math.max(e.clientY - rect.top, 44);
    // Undo any FLIP scale on the patch so the label tracks the pointer.
    var scale = rect.width / (patch.offsetWidth || rect.width);
    label.style.transform = 'translate(' + (x / scale) + 'px,' + (y / scale) + 'px) translate(-50%, calc(-100% - 10px))';
}

function SetSplashLabel(text) {
    var label = document.getElementById('SplashLabel');
    if (!label) return;
    if (text && label.textContent !== text) {
        label.textContent = text;
        requestAnimationFrame(function() { SplashLabelHalf = label.offsetWidth / 2 || 60; });
    }

    label.classList.toggle('visible', !!text);
}

// A flag lifts while its country is hovered or zoomed into
function UpdateFlagWedges() {
    Object.keys(FlagWedges).forEach(function(code) {
        // The viewed country's flag stays put, and a just-clicked flag waits for the pointer to leave
        var on = (code === SplashHoverCode || code === SplashFlagHover) &&
                 code !== SplashFocusCode && code !== SplashFlagClicked;
        FlagWedges[code].classList.toggle('active', on);
    });
}

function SplashCountryName(code) {
    var c = code && SplashData && SplashData.Countries[code];
    return c ? c.Name : null;
}

function SetSplashHover(code) {
    if (code === SplashHoverCode) return;
    if (SplashHoverCode) AnimTo('h:' + SplashHoverCode, 0);
    SplashHoverCode = code;
    if (code) AnimTo('h:' + code, 1, 0);
    UpdateFlagWedges();
    if (!SplashFocusCode) SetSplashLabel(SplashCountryName(code));
}

function SetSplashSubHover(index) {
    if (index === SplashSubHover) return;
    if (SplashSubHover !== null) AnimTo('s:' + SplashSubHover, 0);
    SplashSubHover = index;
    if (index !== null) AnimTo('s:' + index, 1, 0);
    if (SplashFocusCode) SetSplashLabel(index !== null ? SplashData.Countries[SplashFocusCode].Subs[index].Name : null);
}

// Matrix zooming a layer by up to k around (fx, fy) and turning it by rot, at progress t (log-scaled)
function FocusMatrix(k, fx, fy, rot, t) {
    var half = (SplashData.Size || 1000) / 2;
    var s = Math.exp(Math.log(k) * t);
    var r = (rot || 0) * t * Math.PI / 180;
    var a = s * Math.cos(r), b = s * Math.sin(r);
    var px = fx + (half - fx) * t, py = fy + (half - fy) * t;
    return [a, b, -b, a, px - (a * fx - b * fy), py - (b * fx + a * fy)];
}

function AnimateFocusZoom(layer, k, fx, fy, from, to, token, duration, done, rot) {
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) duration = 0;
    var start = null;
    var patch = document.getElementById('SplashPatch');

    function frame(now) {
        if (token !== SplashZoomToken) return;
        if (start === null) start = now;
        var u = duration ? Math.min(1, (now - start) / duration) : 1;
        var eased = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;   // ease-in-out cubic
        SetSplashLayer(layer, FocusMatrix(k, fx, fy, rot, from + (to - from) * eased), u >= 1);
        cancelAnimationFrame(Scene.frame);
        Scene.frame = null;
        StepScene(now);
        if (u < 1) SplashZoomFrame = requestAnimationFrame(frame);
        else {
            if (patch) patch.classList.remove('zooming');
            RequestSplashDraw();   // let any fades finish
            if (done) done();
        }
    }

    if (patch) patch.classList.add('zooming');
    cancelAnimationFrame(SplashZoomFrame);
    SplashZoomFrame = requestAnimationFrame(frame);
}

// Continent layer <-> a country's view.
function AnimateSplashZoom(code, from, to, token, done) {
    var view = SplashData.Countries[code].View;   // [k, tx, ty]: p' = k*p + t
    var half = (SplashData.Size || 1000) / 2;
    var k = view[0];
    // The country's centre in continent coordinates (it lands on the disc centre).
    AnimateFocusZoom('land', k, (half - view[1]) / k, (half - view[2]) / k, from, to, token, SPLASH_ZOOM_MS, done);
}

// A [lat, lon] in a country's view, mirroring the build's projection, landmass shift and fit
function ProjectToCountryView(code, latLon) {
    var country = SplashData.Countries[code];
    var proj = SplashData.Projection;
    if (!country || !country.Fit || !proj || !latLon) return null;
    var n = proj[0], F = proj[1], lon0 = proj[2];
    var rad = Math.PI / 180;
    var d = (((latLon[1] - lon0 + 180) % 360) + 360) % 360 - 180;
    var theta = n * d * rad;
    var lat = Math.max(Math.min(latLon[0], 89.9), -89.9);
    var r = F / Math.pow(Math.tan(Math.PI / 4 + lat * rad / 2), n);
    var x = r * Math.sin(theta), y = r * Math.cos(theta);

    if (country.Clusters) {
        var best = null, bestGap = Infinity;
        country.Clusters.forEach(function(cl) {
            var gx = Math.max(cl[0] - x, x - cl[2], 0), gy = Math.max(cl[1] - y, y - cl[3], 0);
            var gap = Math.hypot(gx, gy);
            if (gap < bestGap) { bestGap = gap; best = cl; }
        });

        if (best) { x += best[4]; y += best[5]; }
    }

    var half = (SplashData.Size || 1000) / 2;
    return [half + (x - country.Fit[0]) * country.Fit[2], half + (y - country.Fit[1]) * country.Fit[2]];
}

// The selected station's dot, in the subdivision layer's coordinates.
function DrawSplashStationDot(point) {
    Scene.dot = point || null;
    RequestSplashDraw();
}

// Zooms onto one subdivision: for a station (neighbours stay) or isolated (it fills the disc alone)
function ZoomSplashSub(index, token, done, stationPoint, isolated) {
    var target = SplashSubLayer.querySelector('.SplashSub[data-sub="' + index + '"]');
    if (!target || token !== SplashZoomToken) return;
    var sub = SplashData.Countries[SplashFocusCode].Subs[index];

    if (isolated) {
        // Small subdivisions are magnified a long way: use the finer outline.
        if (sub.DFine) target.setAttribute('d', sub.DFine);
        target.classList.add('iso');
        SetSplashState('isolated', true);
        Scene.isolated = index;
        AnimSnap('iso', 1);
        AnimTo('iso', 0);
    } else {
        Scene.selected = index;
    }

    DrawSplashStationDot(stationPoint);

    var box = target.getBBox();
    var radius = Math.max(Math.hypot(box.width, box.height) / 2, 0.5);
    var scale = isolated
        ? Math.min(Math.max(SPLASH_ISOLATE_RADIUS / radius, 1), 80)
        : Math.min(Math.max(SPLASH_SUB_ZOOM_RADIUS / radius, 1), 14);
    var fx = box.x + box.width / 2, fy = box.y + box.height / 2;
    // An isolated subdivision is also turned north-up
    var rot = isolated ? (sub.Rot || 0) : 0;
    SplashSubZoom = { code: SplashFocusCode, index: index, s: scale, fx: fx, fy: fy, rot: rot, isolated: !!isolated };
    UpdateSplashViewTitle();
    AnimateFocusZoom('sub', scale, fx, fy, 0, 1, token, SPLASH_SUB_ZOOM_MS, done, rot);
}

function UnzoomSplashSub(token, done) {
    var z = SplashSubZoom;
    if (z && z.isolated) {
        var sub = SplashData.Countries[z.code] && SplashData.Countries[z.code].Subs[z.index];
        SplashSubLayer.querySelectorAll('.SplashSub[data-sub="' + z.index + '"]').forEach(function(el) {
            el.classList.remove('iso');
            if (sub && sub.DFine) el.setAttribute('d', sub.D);
        });
    }

    SetSplashState('isolated', false);
    if (Scene.isolated !== null) AnimTo('iso', 1);   // neighbours fade back in...
    var wasIsolated = Scene.isolated;
    Scene.selected = null;
    DrawSplashStationDot(null);
    if (!z) { Scene.isolated = null; if (done) done(); return; }
    AnimateFocusZoom('sub', z.s, z.fx, z.fy, 1, 0, token, SPLASH_SUB_ZOOM_MS * 0.7, function() {
        if (Scene.isolated === wasIsolated) Scene.isolated = null;   // ...then it's an ordinary subdivision again
        SetSplashLayer('sub', IDENTITY);
        SplashSubZoom = null;
        UpdateSplashViewTitle();
        if (done) done();
    });
}

// The outlines of the states and provinces come in a file of their own once the map is set up (assets/regions.js)
var RegionShapesIn = false, _regionShapesWait = null;
function AddRegionShapes(shapes) {
    Object.keys(shapes).forEach(function(code) { shapes[code].forEach(function(s, i) { var sub = SplashRegions.Countries[code].Subs[i]; sub.D = s[0]; if (s[1]) sub.DFine = s[1]; }); });
    RegionShapesIn = true;
    var go = _regionShapesWait; _regionShapesWait = null; if (go) go();
    if (MapLoadingState.dataLoaded) RefreshStationListings();          // each station with its state beside it
}

function EnterSplashCountry(code, onSettled) {
    var country = SplashData && SplashData.Countries[code];
    if (!country || SplashFocusCode) return;
    if (!RegionShapesIn) { _regionShapesWait = function() { EnterSplashCountry(code, onSettled); }; return; }          // asked for before they are here: opened as they arrive
    var token = ++SplashZoomToken;
    SetSplashLayer('sub', IDENTITY);
    SplashSubZoom = null;
    SetSplashState('isolated', false);
    Scene.isolated = Scene.selected = Scene.dot = null;

    SetSplashHover(null);
    SplashFocusCode = code;
    SplashSubHover = null;
    UpdateFlagWedges();

    var targets = [];
    SplashHits.sub = [];
    country._subPaths = country._subPaths || country.Subs.map(function(sub) {
        return { path: new Path2D(sub.D), fine: sub.DFine ? new Path2D(sub.DFine) : null };
    });

    country.Subs.forEach(function(sub, i) {
        targets.push('<path class="SplashSub" data-sub="' + i + '" d="' + sub.D + '"></path>');
        AnimSnap('s:' + i, 0);
    });

    country.Subs.forEach(function(sub, i) {
        if (!sub.Hit) return;
        SplashHits.sub.push({ key: i, x: sub.Hit[0], y: sub.Hit[1], r: sub.Hit[2] });
        targets.push('<circle class="SplashHit" data-sub="' + i + '" cx="' + sub.Hit[0] + '" cy="' + sub.Hit[1] + '" r="' + sub.Hit[2] + '"></circle>');
    });

    SplashSubLayer.innerHTML = targets.join('');

    // The country's own finer lines; neighbours' lines fade with their countries
    country._lineSet = country._lineSet || BuildLineSet(country.Lines);
    if (!country._outlineAll) {
        country._outlineAll = new Path2D();
        country._subPaths.forEach(function(sp) { country._outlineAll.addPath(sp.path); });
    }

    Scene.subs = country._subPaths;
    Scene.countryLines = country._lineSet;
    Scene.countryOutline = country._outlineAll;
    Scene.focusOutline = Scene.countries.filter(function(c) { return c.code === code; })[0].path;
    Object.keys(SplashData.Countries).forEach(function(c) { if (c !== code) AnimTo('c:' + c, 0, 1); });

    SetSplashState('focused', true);
    UpdateSplashViewTitle();
    document.getElementById('SplashPatch').classList.add('country-view');
    SetSplashLabel(null);

    AnimateSplashZoom(code, 0, 1, token, function() {
        // Cross-fade continent -> subdivisions.
        SetSplashState('settled', true);
        AnimTo('cont', 0, 1);
        AnimTo('sub', 1, 0);
        if (onSettled) onSettled();
    });
}

function ExitSplashCountry(onDone) {
    var code = SplashFocusCode;
    if (!code) { if (onDone) onDone(); return; }
    var token = ++SplashZoomToken;

    SetSplashSubHover(null);
    SplashFocusCode = null;
    UpdateFlagWedges();
    SetSplashLabel(null);
    document.getElementById('SplashPatch').classList.remove('country-view');

    // Back out of a subdivision, fade back to the country outline, then zoom out
    UnzoomSplashSub(token, function() {
        if (token !== SplashZoomToken) return;
        SetSplashState('settled', false);
        AnimTo('cont', 1);
        AnimTo('sub', 0);
        setTimeout(function() {
            if (token !== SplashZoomToken) return;
            SetSplashState('focused', false);
            Object.keys(SplashData.Countries).forEach(function(c) { AnimTo('c:' + c, 1); });
            AnimateSplashZoom(code, 1, 0, token, function() {
                SetSplashLayer('land', IDENTITY);
                SplashSubLayer.innerHTML = '';
                SplashHits.sub = [];
                Scene.subs = [];
                Scene.countryLines = Scene.countryOutline = Scene.focusOutline = null;
                Scene.isolated = Scene.selected = Scene.dot = null;
                RequestSplashDraw();
                if (onDone) onDone();
            });
        }, 220);
    });
}

// One level back: subdivision to country, country to continent
function StepBackSplash() {
    SplashStationFocus = false;
    if (SplashSubZoom) {
        SetSplashSubHover(null);
        UnzoomSplashSub(++SplashZoomToken);
    } else {
        ExitSplashCountry();
    }
}

// Clicking a subdivision shows it on its own.
function IsolateSplashSub(index) {
    if (SplashSubZoom && SplashSubZoom.isolated) return;
    SplashStationFocus = false;
    SetSplashSubHover(null);
    var token = ++SplashZoomToken;
    UnzoomSplashSub(token, function() { ZoomSplashSub(index, token, null, null, true); });
}

// Following the selected station: the globe zooms to its subdivision via the build's RegionIndex

function NormalizeRegionName(name) {
    return String(name).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function StationSubdivision(key) {
    var index = SplashData && SplashData.RegionIndex;
    if (!index) return null;
    var keys = [key].concat(SelectedStationGroup || []);
    for (var i = 0; i < keys.length; i++) {
        var entry = StationSearchIndex[keys[i]];
        var region = entry && entry.Region;
        if (!region || region.length < 3) continue;
        var hit = index[region[2]] && index[region[2]][NormalizeRegionName(region[1])];
        if (hit) return { code: hit[0], index: hit[1], key: keys[i], location: entry.Location };
    }

    return null;
}

function FocusSplashOnStation(key) {
    FocusSplashOnTarget(StationSubdivision(key));
}

// The country and subdivision a coordinate falls in, found geometrically; null at sea
function SplashTargetForPoint(latLon) {
    if (!SplashData || !RegionShapesIn || !Scene.ctx || !latLon) return null;
    var c = ProjectToContinent(latLon);
    if (!c) return null;
    var ctx = Scene.ctx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    var target = null, code = null;
    Scene.countries.some(function(cn) { if (ctx.isPointInPath(cn.path, c[0], c[1], 'evenodd')) { code = cn.code; return true; } });
    if (code) {
        var country = SplashData.Countries[code];
        country._subPaths = country._subPaths || country.Subs.map(function(sub) {
            return { path: new Path2D(sub.D), fine: sub.DFine ? new Path2D(sub.DFine) : null };
        });

        var q = ProjectToCountryView(code, latLon);
        if (q) country._subPaths.some(function(sp, i) {
            if (ctx.isPointInPath(sp.path, q[0], q[1], 'nonzero')) { target = { code: code, index: i, location: latLon }; return true; }
        });
    }

    ctx.restore();
    return target;
}

// Zooms the globe to a target's subdivision with a dot, or releases the focus when there is none
function FocusSplashOnTarget(target) {
    if (!SplashData || GlobeDockState === 'none') return;
    if (!target) { ReleaseSplashStationFocus(); return; }
    SplashStationFocus = true;

    var point = ProjectToCountryView(target.code, target.location);
    var zoomIn = function() { ZoomSplashSub(target.index, SplashZoomToken, null, point); };
    if (SplashFocusCode === target.code) {
        if (SplashSubZoom && SplashSubZoom.index === target.index && !SplashSubZoom.isolated) {
            DrawSplashStationDot(point);   // same subdivision: just move the dot
            return;
        }

        var token = ++SplashZoomToken;
        UnzoomSplashSub(token, function() { ZoomSplashSub(target.index, token, null, point); });
    } else if (SplashFocusCode) {
        ExitSplashCountry(function() { EnterSplashCountry(target.code, zoomIn); });
    } else {
        EnterSplashCountry(target.code, zoomIn);
    }
}

// Station deselected: zoom back out if the globe only zoomed in for it
function ReleaseSplashStationFocus() {
    if (!SplashStationFocus) return;
    SplashStationFocus = false;
    ExitSplashCountry();
}

function OnSplashClick(e) {
    var target = ResolveSplashTarget(e);
    if (SplashFocusCode) {
        if (target && target.kind === 'sub') IsolateSplashSub(target.key);
        else StepBackSplash();   // the ocean
        return;
    }

    SplashStationFocus = false;
    if (target && target.kind === 'country') EnterSplashCountry(target.key);
}

// Ring flags mirror their countries: hover lifts and highlights, click zooms in or back out
function OnFlagHover(code, e) {
    if (code !== SplashFlagClicked) SplashFlagClicked = null;
    SplashFlagHover = code;
    if (e) PositionSplashLabel(e);
    if (SplashFocusCode) {
        UpdateFlagWedges();
        SetSplashLabel(code && code !== SplashFocusCode ? SplashCountryName(code) : null);
    } else {
        SetSplashHover(code);
    }
}

function OnFlagClick(code) {
    if (!SplashData || !SplashData.Countries[code]) return;
    SplashFlagClicked = code;
    SplashStationFocus = false;
    if (SplashFocusCode === code) { ExitSplashCountry(); return; }
    if (SplashFocusCode) { ExitSplashCountry(function() { EnterSplashCountry(code); }); return; }
    EnterSplashCountry(code);
}

function InitFlagRingEvents() {
    var layer = document.getElementById('FlagHitLayer');
    if (!layer) return;
    var codeOf = function(e) { return e.target.getAttribute && e.target.getAttribute('data-code'); };
    layer.addEventListener('pointerover', function(e) { OnFlagHover(codeOf(e), e); });
    layer.addEventListener('pointermove', function(e) { PositionSplashLabel(e); });
    layer.addEventListener('pointerdown', function(e) { OnFlagHover(codeOf(e), e); });
    layer.addEventListener('pointerout', function(e) {
        if (e.pointerType === 'touch') return;
        if (e.relatedTarget && layer.contains(e.relatedTarget)) return;   // moving to the next flag
        OnFlagHover(null);
    });

    layer.addEventListener('click', function(e) {
        var code = codeOf(e);
        if (code) OnFlagClick(code);
    });
}

(function InitSplashEntry() {
    var content = document.getElementById('SplashContent');
    if (!content) return;
    content.addEventListener('click', OnSplashClick);
    var back = document.getElementById('SplashBack');
    if (back) back.addEventListener('click', function(e) { e.stopPropagation(); StepBackSplash(); });
    document.addEventListener('keydown', function(e) {
        var splash = document.getElementById('SplashScreen');
        var splashOpen = splash && !splash.classList.contains('hidden');
        var dockOpen = GlobeDockState === 'expanded';
        if (e.key === 'Escape') {
            if ((splashOpen || dockOpen) && SplashFocusCode) StepBackSplash();
            else if (dockOpen) CollapseGlobeDock();
        }

        // Enter from anywhere that isn't itself a control enters the map.
        if (e.key === 'Enter' && splashOpen && (document.activeElement === document.body || !document.activeElement)) CloseSplash();
    });
})();

// Globe dock: after the splash the patch shrinks into a corner widget that expands over the map

var GlobeDockState = 'none';   // 'none' (still in the splash) | 'mini' | 'expanded'
var GLOBE_DOCK_MS = 650;

// Moves the patch where mutate puts it, animating between the boxes (FLIP)
function MovePatchAnimated(mutate) {
    var patch = document.getElementById('SplashPatch');
    var first = patch.getBoundingClientRect();
    mutate();
    var last = patch.getBoundingClientRect();
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce || !last.width || !first.width) return;

    patch.style.transition = 'none';
    patch.style.transformOrigin = '0 0';
    patch.style.transform = 'translate(' + (first.left - last.left) + 'px,' + (first.top - last.top) + 'px) scale(' + (first.width / last.width) + ')';
    void patch.offsetWidth;
    patch.style.transition = 'transform ' + GLOBE_DOCK_MS + 'ms cubic-bezier(0.16, 1, 0.3, 1)';
    patch.style.transform = '';
    clearTimeout(patch._flipTimer);
    patch._flipTimer = setTimeout(function() {
        patch.style.transition = '';
        patch.style.transformOrigin = '';
    }, GLOBE_DOCK_MS + 50);
}

function ClearSplashPointerState() {
    SetSplashSubHover(null);
    OnFlagHover(null);
    SetSplashHover(null);
    SetSplashLabel(null);
}

function SetGlobeDockState(state) {
    var dock = document.getElementById('GlobeDock');
    var backdrop = document.getElementById('GlobeDockBackdrop');
    GlobeDockState = state;
    document.body.classList.toggle('globe-docked', state !== 'none');
    requestAnimationFrame(RefreshSplashStyle);
    dock.classList.toggle('mini', state === 'mini');
    dock.classList.toggle('expanded', state === 'expanded');
    if (backdrop) backdrop.classList.toggle('visible', state === 'expanded');
    // While mini the dock itself is the button; expanded, the controls inside take over
    if (state === 'mini') {
        dock.setAttribute('role', 'button');
        dock.setAttribute('tabindex', '0');
    } else {
        dock.removeAttribute('role');
        dock.removeAttribute('tabindex');
    }
}

function DockSplashPatch() {
    var dock = document.getElementById('GlobeDock');
    var patch = document.getElementById('SplashPatch');
    if (!dock || !patch || patch.parentNode === dock) return;
    ClearSplashPointerState();
    // The corner widget always starts on the whole continent
    SplashStationFocus = false;
    ExitSplashCountry();
    MovePatchAnimated(function() {
        dock.insertBefore(patch, dock.firstChild);
        SetGlobeDockState('mini');
    });

    SetSplashLineMode(CurrentMapMode);
}

function ExpandGlobeDock() {
    if (GlobeDockState !== 'mini') return;
    MovePatchAnimated(function() { SetGlobeDockState('expanded'); });
}

function CollapseGlobeDock() {
    if (GlobeDockState !== 'expanded') return;
    ClearSplashPointerState();
    SplashStationFocus = false;
    ExitSplashCountry();
    MovePatchAnimated(function() { SetGlobeDockState('mini'); });
    var dock = document.getElementById('GlobeDock');
    if (dock) dock.focus({ preventScroll: true });
}

(function InitGlobeDock() {
    var dock = document.getElementById('GlobeDock');
    var backdrop = document.getElementById('GlobeDockBackdrop');
    var collapse = document.getElementById('SplashCollapse');
    if (!dock) return;
    dock.addEventListener('click', function() { if (GlobeDockState === 'mini') ExpandGlobeDock(); });
    dock.addEventListener('keydown', function(e) {
        if (GlobeDockState === 'mini' && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); ExpandGlobeDock(); }
    });

    if (backdrop) backdrop.addEventListener('click', CollapseGlobeDock);
    if (collapse) collapse.addEventListener('click', function(e) { e.stopPropagation(); CollapseGlobeDock(); });
})();

BuildFlagRing();
BuildRingEffects();
BuildSplashMap();
InitFlagRingEvents();
