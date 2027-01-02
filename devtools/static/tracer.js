'use strict';
const $ = s => document.querySelector(s);
// every station key carries a hidden ID (' [k7q2xm]'): never shown
const noId = s => String(s == null ? '' : s).replace(/ \[[a-hj-km-np-z2-9]{6}\]/g, '');
const stopName = k => noId(k).replace(/\s*\{([^}]*)\}/, ' — $1');
const apiOnce = async (url, opt) => {
  if (opt && opt.method && opt.method !== 'GET' && !opt.cut && url.startsWith('/api/edits')) while (cutRun) await cutRun;          // deletions still being saved go first
  const ctl = (opt && opt.ctl) || new AbortController(), timer = setTimeout(() => { ctl.abort(); if (opt && opt.op) askStop(opt.op); }, (opt && opt.timeout) || 300000);      // never wait forever on the server
  try {
    const r = await fetch(url, {...(opt ? {method: opt.method, headers: {'Content-Type': 'application/json', ...(opt.op ? {'X-Op': opt.op} : {})}, body: JSON.stringify(opt.body)} : {}), signal: ctl.signal});
    if (!r.ok) { let m = '', b = {}; try { b = await r.json(); m = noId(b.error); } catch (e) {} const er = new Error(m || url + ' -> ' + r.status); er.retry = r.status === 503; er.stopped = !!b.stopped; throw er; }
    const out = await r.json(); if (opt && opt.method && opt.method !== 'GET') { S_TRACE.clear(); if (url.startsWith('/api/edits')) document.dispatchEvent(new CustomEvent('trackedit', {detail: out && out.platforms})); }
    return out;
  } catch (e) { if (e instanceof TypeError) e.retry = true; if (e.name !== 'AbortError') throw e; throw opt && opt.ctl && opt.ctl.stopped ? Object.assign(new Error('Stopped'), {stopped: true}) : new Error(url + ' timed out'); }       // TypeError: the connection was dropped
  finally { clearTimeout(timer); }
};

// Work that can be stopped: {done: its answer, stop(): calls it off on the server -> true when nothing of it was saved, false when it was too late, null when the server does not answer}
async function askStop(op) {
  try { return (await (await fetch('/api/stop', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({op}), signal: AbortSignal.timeout(4000)})).json()).stopped; } catch (e) { return null; }
}
function stoppable(url, opt) {
  const op = Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join(''), ctl = new AbortController(); let asked = null;
  return {done: api(url, {...opt, op, ctl}), stop: letGo => { if (letGo) { ctl.stopped = true; ctl.abort(); } return asked = asked || askStop(op); }};          // letGo: free the page at once, without waiting for the request to end
}

// A read that is already on its way is shared rather than asked again; one the server dropped or called busy is tried once more.
const inflight = new Map();
const api = (url, opt) => {
  if (opt && opt.method && opt.method !== 'GET') return apiOnce(url, opt);
  if (inflight.has(url)) return inflight.get(url);
  const p = (async () => { try { return await apiOnce(url, opt); } catch (e) { if (!e.retry) throw e; await new Promise(r => setTimeout(r, 600)); return await apiOnce(url, opt); } finally { inflight.delete(url); } })();
  inflight.set(url, p); return p;
};

const q = o => new URLSearchParams(o).toString();
// Every station of the detailed map, kept here: asking again brings only the ones that changed since
const Stns = {list: [], v: '', busy: null};
// A station's platforms counted up, 1 2 3 ... 10, wherever they are listed
function inOrder(s) {
  if (s.platforms && !Array.isArray(s.platforms)) s.platforms = Object.fromEntries(Object.entries(s.platforms).sort((a, b) => byName(a[0], b[0])));
  for (const g of Object.values(s.groups || {})) if (Array.isArray(g.platforms)) g.platforms.sort(byName);
}

async function stationList() {
  if (Stns.busy) await Stns.busy.catch(() => {});          // one at a time, and never an answer from before the last edit
  const go = Stns.busy = (async () => {
    const r = await api('/api/station_list?since=' + Stns.v); if (r.v === Stns.v) return Stns.list;
    (r.all || r.changed.map(x => x[1])).forEach(inOrder);
    if (r.all) Stns.list = r.all;
    else {
      const gone = new Set(r.gone), at = new Map(); let l = Stns.list.filter(s => !gone.has(s.name)); l.forEach((s, i) => at.set(s.name, i));
      const add = []; for (const [i, s] of r.changed) at.has(s.name) ? l[at.get(s.name)] = s : add.push([i, s]);
      add.forEach(([i, s]) => l.splice(i, 0, s)); Stns.list = l;
    }
    Stns.v = r.v; return Stns.list;
  })();
  try { return await go; } finally { if (Stns.busy === go) Stns.busy = null; }
}
const S_TRACE = new Map();
const esc = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');          // text from OpenStreetMap or the map data, safe inside HTML
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
const FUT = c => c === 'Fantasy';
const key = p => [p.operator, p.line, p.pattern, p.category].join('|');
const ids = p => ({operator: p.operator, line: p.line, pattern: p.pattern, category: p.category});
const pname = p => p.name || p.pattern;          // the name a pattern shows on its map (its Present and Future versions may differ; p.pattern is the name they share)

const ROUTE = '#ff1f8f';        // route colour: magenta, contrasts with the blue/purple track and green edits
const GRAPH_MIN_ZOOM = 9;

let S_SAT = false;      // satellite basemap: track is drawn brighter so it stays visible on imagery
const lsGet = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch (e) { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
const PLACE = lsGet('tracerPlace', {});                    // where the tracer was left: {at: [lat, lng, zoom], map, tool, route}
const map = L.map('map', {preferCanvas: true, doubleClickZoom: false}).setView(PLACE.at ? PLACE.at.slice(0, 2) : [39.5, -98.5], PLACE.at ? PLACE.at[2] : 5);
// A flight to a place that is cut short (the map grabbed, another flight begun) would leave the map between two zooms, with the tracks and dots off the map under them: it lands on a whole one
{ const stop = map._stop, fly = map.flyTo;
  map._stop = function () { const r = stop.call(this), z = this._loaded ? this._zoom : 0; if (z !== Math.round(z)) { this._move(this.getCenter(), Math.round(z)); this._moveEnd(true); } return r; };
  map.flyTo = function (at, z, how) { return fly.call(this, at, z === undefined ? z : Math.round(z), how); }; }
map.createPane('graphPane').style.zIndex = 350;
map.createPane('routePane').style.zIndex = 450;
map.createPane('stationPane').style.zIndex = 470;      // above the route so a station can always be grabbed
// Tiles come from this server under its other host name, so they never use up the six connections the API calls need
const TILE_HOST = location.protocol + '//' + (location.hostname === 'localhost' ? '127.0.0.1' : 'localhost') + (location.port ? ':' + location.port : '');
const TILES = {updateWhenIdle: true, updateWhenZooming: false, keepBuffer: 3, updateInterval: 250};       // fewer, calmer tile requests while panning and zooming
// Tiles the server reports as failed (X-Tile-Failed) are asked for again with growing pauses while still on screen; one no longer wanted is called off, and the server does not download it
class RetryTiles extends L.TileLayer {
  createTile(coords, done) {
    const img = document.createElement('img'); img.alt = ''; img.setAttribute('role', 'presentation'); const url = this.getTileUrl(coords), off = new AbortController();
    img.callOff = () => off.abort();
    const again = (n, ms) => { if (n < 4) setTimeout(() => { if (!off.signal.aborted) go(n + 1); }, ms * (n + 1) + Math.random() * 400); };
    const go = n => fetch(url, {signal: off.signal}).then(async r => {
      const failed = r.headers.get('X-Tile-Failed') || !r.ok, blob = await r.blob();
      if (failed && n < 4) return again(n, 1500);
      img.onload = () => { URL.revokeObjectURL(img.src); done(null, img); }; img.src = URL.createObjectURL(blob);
    }).catch(() => { if (off.signal.aborted) return; if (n < 4) again(n, 1500); else done(null, img); });

    go(0); return img;
  }
}

const tileLayer = (u, o) => new RetryTiles(u, o).on('tileunload', e => e.tile.callOff());
const base = tileLayer(TILE_HOST + '/tiles/osm/{z}/{x}/{y}', {...TILES, maxZoom: 21, maxNativeZoom: 19, className: 'osmbase', attribution: '© OSM'});
const sat = tileLayer(TILE_HOST + '/tiles/sat/{z}/{x}/{y}', {...TILES, maxZoom: 21, maxNativeZoom: 19, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics'});
const satLabels = tileLayer(TILE_HOST + '/tiles/labels/{z}/{x}/{y}', {...TILES, maxZoom: 21, maxNativeZoom: 19, opacity: .9});
base.addTo(map);          // the tracer always opens on the map, whatever was chosen last time
// OSM platform outlines from the local copy (rebuilt by refresh_osm.py), a picture only, redrawn as the view moves
const osmPlat = L.layerGroup(); let platReq = 0;
const platStatus = L.control({position: 'bottomleft'});
platStatus.onAdd = () => { const d = L.DomUtil.create('div', 'osmstatus'); d.hidden = true; return d; };
platStatus.addTo(map);
const setPlatStatus = (txt, bad) => { const d = platStatus.getContainer(); d.hidden = !txt; d.textContent = txt || ''; d.classList.toggle('bad', !!bad); };
async function loadOsmPlatforms() {
  if (!map.hasLayer(osmPlat)) { setPlatStatus(''); return; }
  const my = ++platReq; osmPlat.clearLayers();
  if (map.getZoom() < 14) { setPlatStatus('OSM platforms: zoom in to 14 or more'); return; }
  const b = map.getBounds(); let r;
  try { r = await (await fetch(`/api/osm_platforms?bbox=${b.getSouth()},${b.getWest()},${b.getNorth()},${b.getEast()}`)).json(); }
  catch (e) { setPlatStatus('OSM platforms: the tracer server did not answer', true); return; }
  if (my !== platReq || !map.hasLayer(osmPlat)) return;
  if (!r.ready) { setPlatStatus('OSM platforms are not on this computer yet: run refresh_osm.py', true); return; }
  setPlatStatus(r.items.length ? '' : 'No OSM platforms in view');
  for (const it of r.items) {
    const st = {color: '#c026d3', weight: it.e ? 2 : 1.5, opacity: .9, dashArray: it.e ? '4 3' : null, fillColor: '#e879f9', fillOpacity: .3, interactive: false};
    const l = it.a ? L.polygon(it.p, st) : L.polyline(it.p, st); if (it.n) l.bindTooltip(esc(it.n)); osmPlat.addLayer(l);
  }
}

osmPlat.on('add', loadOsmPlatforms); osmPlat.on('remove', () => { setPlatStatus(''); osmPlat.clearLayers(); }); map.on('moveend', loadOsmPlatforms);
// The background switch and the platforms tick box, always on screen in the map's corner; the satellite pictures come with their place names
function setSatellite(on) {
  if (on === S_SAT) return;
  S_SAT = on;
  for (const l of [sat, satLabels]) on ? l.addTo(map) : map.removeLayer(l);
  on ? map.removeLayer(base) : base.addTo(map);
  refreshGraph(true);
}

const basePick = L.control({position: 'topright'});
basePick.onAdd = () => {
  const d = L.DomUtil.create('div', 'basepick leaflet-bar'); L.DomEvent.disableClickPropagation(d); L.DomEvent.disableScrollPropagation(d);
  d.innerHTML = '<div class="seg"><button type="button" class="on" aria-pressed="true">Map</button><button type="button" aria-pressed="false">Satellite</button></div><label title="Platforms as OpenStreetMap has them: a picture only"><input type="checkbox">Platforms</label>';
  const bs = [...d.querySelectorAll('button')];
  bs.forEach((b, i) => { b.onclick = () => { setSatellite(i === 1); bs.forEach((x, j) => { x.classList.toggle('on', i === j); x.setAttribute('aria-pressed', i === j); }); b.blur(); }; });
  d.querySelector('input').onchange = e => { e.target.checked ? osmPlat.addTo(map) : map.removeLayer(osmPlat); e.target.blur(); };
  return d;
};
basePick.addTo(map);

const graphRenderer = L.canvas({pane: 'graphPane', padding: 0.5});
const routeRenderer = L.svg({pane: 'routePane'});

// loop: every route returns to its start
const S = {
  catalog: [], sel: null, wps: [], stops: [], hist: [], mapName: 'present', tool: 'trace', loop: true, readonly: false, reuse: null, stationMoves: {},
  graph: L.layerGroup().addTo(map), routeLayer: L.layerGroup().addTo(map), wpLayer: L.layerGroup().addTo(map),
  ghostLayer: L.layerGroup().addTo(map), stationLayer: L.layerGroup().addTo(map), draft: [], draftLayer: L.layerGroup().addTo(map), dirty: false, markers: [],
};

S.autoTraced = new Set();
// Catalog tree
// What a search compares: no capitals, no accents; several words may come in any order
const foldText = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const finder = text => { const w = foldText(text).split(/\s+/).filter(Boolean); return s => { const t = foldText(s); return w.every(x => t.includes(x)); }; };
async function loadCatalog() { S.catalog = await api('/api/catalog'); renderTree(); }
function dotClass(p) { return p.compiled ? 'ok' : p.waypoints ? 'has' : ''; }
const CAT = {present: 'Present', future: 'Fantasy'};                       // what a map is called in the route data
// The same operator and line on the other map, linked as one line even where the patterns differ
const lineTwins = p => S.catalog.filter(c => c.operator === p.operator && c.line === p.line && c.category !== p.category);
const twinOf = p => S.catalog.find(c => c.operator === p.operator && c.line === p.line && c.pattern === p.pattern && c.category !== p.category);
// Re-routes one route from its stops on its own map and saves it; a route that cannot be traced keeps what it had
async function refreshRoute(p, btn) {
  const open = S.sel && key(S.sel) === key(p);
  if (open) await saveNow();
  const was = btn && btn.textContent; if (btn) { btn.disabled = true; btn.textContent = '…'; }
  let ok = true, msg = '';
  try {
    const r = (await api('/api/refresh_route', {method: 'POST', body: ids(p), timeout: 600000})).report;
    ok = r.ok; msg = (r.warnings || []).join('; ');
    if (open) $('#routeinfo').innerHTML = ok ? `<div class="good">Refreshed: ${r.length_km} km</div>` + (msg ? `<div class="warn">${esc(msg)}</div>` : '') : `<div class="bad">${esc(msg || 'Could not be traced')}</div>`;
  } catch (e) { ok = false; msg = e.message; }

  clearLegCache(); S_TRACE.delete(key(p)); await loadCatalog();
  if (open && S.sel) { S.dirty = false; reloadSelection(); }
  const b2 = [...document.querySelectorAll('#tree .pat')].find(r => r._p && key(r._p) === key(p));
  const nb = b2 && b2.querySelector('.rfr'); if (nb) { nb.textContent = ok ? '✓' : '!'; nb.title = msg || 'Refreshed'; setTimeout(() => { nb.textContent = '↻'; nb.title = 'Refresh this route: re-route it from its stops and save it'; }, 2500); }
}

// Route list: collapsible groups (remembered), hover prefetch, keyboard (arrows, Enter, / to search)
S.openOps = new Set();                                 // every group starts collapsed
// A route row: its name (or, for a line with one pattern, the line's name over the pattern's), which maps it is on, refresh on hover
function patRow(p, title, sub) {
  const d = el('div', 'pat' + (sub ? ' two' : '') + (S.sel && key(S.sel) === key(p) ? ' sel' : ''));
  const tw = twinOf(p), other = FUT(p.category) ? 'Present' : 'Future', here = FUT(p.category) ? 'Future' : 'Present';
  const rb = el('button', 'rfr', '↻'); rb.title = 'Refresh this route: re-route it from its stops and save it'; rb.onclick = e => { e.stopPropagation(); refreshRoute(p, rb); }; rb.onmousedown = e => e.stopPropagation();
  const nm = el('span', 'pn'); nm.append(el('span', 'pt', title || pname(p))); if (sub) nm.append(el('span', 'ps', sub)); nm.title = pname(p);
  d.append(el('span', 'dot ' + dotClass(p)), nm, rb);          // (the badge last and the refresh beside it: neither moves when the row's other tools appear)
  if (tw) { const b = el('span', 'mapb both', 'P·F'); b.title = `This route is on both maps (${here} and ${other}), each with its own stops and path`; d.append(b); }
  else if (lineTwins(p).length) { const b = el('span', 'mapb line', FUT(p.category) ? '+P' : '+F'); b.title = `The line also runs on the ${other} map, as a different pattern`; d.append(b); }
  let hv = null;
  d.onmouseenter = () => { hv = setTimeout(() => getTrace(p).catch(() => {}), 40); }; d.onmouseleave = () => clearTimeout(hv); d.onmousedown = () => getTrace(p).catch(() => {});
  d.onclick = () => S.sel && key(S.sel) === key(p) ? showRoutes(false) : selectPattern(p);          // (the open one: back to it)
  d._p = p; return d;
}

// Route list: grouped by operator or by mode (remembered), lines in name order, a line with one pattern on a single row
S.groupBy = lsGet('tracerGroupBy', 'operator');
const byName = (a, b) => a.localeCompare(b, undefined, {numeric: true, sensitivity: 'base'});
// An operator's new name reaches every line it runs, on the Present and Future maps, with their waypoints and traced paths
async function renameOperator(op) {
  const n = await askText('Rename operator', op, 'Every line it runs gets the new name, on both maps.');
  if (!n || n === op) return;
  await saveNow();
  let r;
  try { r = await api('/api/operator', {method: 'PATCH', body: {operator: op, new_name: n}}); }
  catch (e) { $('#routeinfo').innerHTML = `<div class="bad">${esc(e.message)}</div>`; return; }
  const sel = S.sel; S.dirty = false;
  if (S.openOps.delete(op)) S.openOps.add(n);
  await loadCatalog();
  const mine = sel && sel.operator === op && S.catalog.find(c => c.operator === n && c.line === sel.line && c.pattern === sel.pattern && c.category === sel.category);
  if (mine) await selectPattern(mine);
  $('#routeinfo').innerHTML = `<div class="good">${esc(op)} is now ${esc(n)}: ${r.routes} route${r.routes === 1 ? '' : 's'}</div>`;
}

// A line's new name reaches every pattern on it, on the Present and Future maps, with their waypoints and traced paths
async function renameLine(op, ln) {
  const n = await askText('Rename line', ln, `${op}. Every pattern on it gets the new name, on both maps.`);
  if (!n || n === ln) return;
  await saveNow();
  let r;
  try { r = await api('/api/line', {method: 'PATCH', body: {operator: op, line: ln, new_name: n}}); }
  catch (e) { $('#routeinfo').innerHTML = `<div class="bad">${esc(e.message)}</div>`; return; }
  const sel = S.sel; S.dirty = false;
  await loadCatalog();
  const mine = sel && sel.operator === op && sel.line === ln && S.catalog.find(c => c.operator === op && c.line === n && c.pattern === sel.pattern && c.category === sel.category);
  if (mine) await selectPattern(mine);
  $('#routeinfo').innerHTML = `<div class="good">${esc(ln)} is now ${esc(n)}: ${r.routes} route${r.routes === 1 ? '' : 's'}</div>`;
}

function renderTree() {
  const f = $('#filter').value.trim(), hit = finder(f), t = $('#tree'), frag = document.createDocumentFragment(), mode = S.groupBy === 'mode';
  const groups = new Map(); let total = 0;
  for (const p of S.catalog) {
    if (p.category !== CAT[S.mapName]) continue;                       // each map lists its own routes: a Future-only route is not in the Present list
    if (f && !hit(p.operator + ' ' + p.line + ' ' + pname(p) + ' ' + p.pattern + ' ' + (p.mode || ''))) continue;
    const g = mode ? p.mode || 'Other' : p.operator, lk = p.operator + '|' + p.line;
    if (!groups.has(g)) groups.set(g, new Map());
    const lines = groups.get(g); if (!lines.has(lk)) lines.set(lk, []);
    lines.get(lk).push(p); total++;
  }

  const names = [...groups.keys()].sort(byName), anyOpen = !f && names.some(g => S.openOps.has(g));
  const bar = el('div', 'ttools'), gb = el('span', 'seg tiny');
  for (const [v, label] of [['operator', 'Operator'], ['mode', 'Mode']]) {
    const b = el('button', S.groupBy === v ? 'on' : '', label); b.title = `Group the routes by ${label.toLowerCase()}`;
    b.onclick = () => { S.groupBy = v; lsSet('tracerGroupBy', v); renderTree(); }; gb.append(b);
  }

  const tg = el('button', 'link', anyOpen ? 'Collapse all' : 'Expand all'); tg.title = anyOpen ? 'Close every group' : 'Open every group';
  tg.onclick = () => { anyOpen ? names.forEach(g => S.openOps.delete(g)) : names.forEach(g => S.openOps.add(g)); renderTree(); };
  bar.append(gb, el('span', 'tcount', `${total} route${total === 1 ? '' : 's'}`), tg); frag.append(bar);
  if (!total) frag.append(el('div', 'tempty', f ? 'No route matches the filter.' : 'No routes on this map yet. Use “+ Route” to start one.'));
  for (const g of names) {
    const lines = groups.get(g), n = [...lines.values()].reduce((a, l) => a + l.length, 0);
    const open = !!f || S.openOps.has(g);
    const h = el('div', 'op opx' + (open ? ' open' : '')); h.tabIndex = 0;
    h.append(el('span', 'opn', g));
    if (!mode) { const rn = el('button', 'lnadd opren', '✎'); rn.title = `Rename ${g} (every line it runs, on both maps)`; rn.setAttribute('aria-label', rn.title); rn.onclick = e => { e.stopPropagation(); renameOperator(g); }; h.append(rn); }
    h.append(el('span', 'opc', String(n)));
    h.onclick = () => { S.openOps.has(g) ? S.openOps.delete(g) : S.openOps.add(g); renderTree(); };
    frag.append(h);
    if (!open) continue;
    const keys = [...lines.keys()].sort((a, b) => byName(a.split('|')[1], b.split('|')[1]) || byName(a, b));
    for (const lk of keys) {
      const pats = lines.get(lk), [op, ln] = lk.split('|'), add = el('button', 'lnadd', '+'), ren = el('button', 'lnadd lnren', '✎');
      add.title = `Add a service pattern to ${ln}`; add.onclick = e => { e.stopPropagation(); newPattern(op, ln); };
      ren.title = `Rename ${ln} (every pattern on it, on both maps)`; ren.setAttribute('aria-label', ren.title); ren.onclick = e => { e.stopPropagation(); renameLine(op, ln); };
      const blk = el('div', 'lblk');
      if (pats.length === 1) { const r = patRow(pats[0], ln, (mode ? op + ' · ' : '') + pname(pats[0])); r.querySelector('.rfr').before(ren, add); blk.append(r); }
      else {
        const lh = el('div', 'ln'), nm = el('span', 'lnn', ln);
        lh.append(nm, ren); if (mode) lh.append(el('span', 'lno', op)); lh.append(el('span', 'lnc', String(pats.length)), add);
        blk.append(lh); pats.forEach(p => blk.append(patRow(p)));
      }

      frag.append(blk);
    }
  }

  t.textContent = ''; t.append(frag); S.treeCursor = -1;
}

let filterT = null;
$('#filter').oninput = () => {          // over an open route it brings up the list, and goes back to the route once it is emptied
  clearTimeout(filterT); const any = !!$('#filter').value.trim();
  if (S.sel && !any && S.finding) { showRoutes(false); return; }
  if (S.sel && any && !document.body.classList.contains('show-routes')) { S.finding = true; showRoutes(true); renderTree(); $('#tree').scrollTop = 0; return; }
  filterT = setTimeout(() => { renderTree(); $('#tree').scrollTop = 0; }, 120);
};
$('#filter').addEventListener('keydown', e => {
  const rows = [...document.querySelectorAll('#tree .pat')]; if (!rows.length) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault(); S.treeCursor = Math.max(0, Math.min(rows.length - 1, (S.treeCursor ?? -1) + (e.key === 'ArrowDown' ? 1 : -1)));
    rows.forEach((r, i) => r.classList.toggle('cur', i === S.treeCursor)); rows[S.treeCursor].scrollIntoView({block: 'nearest'});
  } else if (e.key === 'Enter') { const r = rows[Math.max(0, S.treeCursor ?? 0)]; if (r && r._p) { e.target.blur(); if (S.sel && key(S.sel) === key(r._p)) showRoutes(false); else selectPattern(r._p); } }
  else if (e.key === 'Escape') { if (S.finding) showRoutes(false); e.target.blur(); }
});

document.addEventListener('keydown', e => { if (e.key === '/' && !['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName) && !e.ctrlKey && !e.metaKey) { e.preventDefault(); const st = S.tool === 'stations'; if (!st && S.tool !== 'trace') setTool('trace'); if (document.body.classList.contains('hide-side')) $('#foldside').click(); const f = $(st ? '#stfind' : '#filter'); f.focus(); f.select(); } });

// Deselect: map clicks no longer touch any route's waypoints
function deselect() {
  if (!S.sel) return true;
  saveNow();                                         // its last edits are saved on the way out
  S.sel = null; S.dirty = false; S.hist = []; S.stationMoves = {}; S.wps = []; S.stops = []; S.readonly = false;
  S.preview = null; S.alts = []; S.stationLayer.clearLayers(); clearLegCache();
  $('#routetitle').textContent = 'No route selected'; $('#routeop').textContent = $('#routemeta').textContent = $('#routeinfo').textContent = '';
  $('#deselect').hidden = $('#showroute').hidden = $('#rmenuwrap').hidden = true; $('#undo').hidden = false;
  renderRouteMaps(); markSel(); drawWps(); scheduleRoute(0);
  document.dispatchEvent(new CustomEvent('routechange'));
  return true;
}

$('#deselect').onclick = deselect;
function showRoute() {          // fits the map to the open route: opening one leaves the map where it is
  if (!S.sel) return;
  const b = L.latLngBounds([]), add = l => l.forEach(p => typeof p[0] === 'number' ? b.extend([p[0], p[1]]) : add(p));
  if (S.preview) add(S.preview);
  S.wps.forEach(w => b.extend([w[0], w[1]]));
  if (b.isValid()) map.fitBounds(b.pad(.06), {maxZoom: 16});
}
$('#showroute').onclick = showRoute;
function getTrace(p) {                              // traces are fetched ahead of the click (on hover) and kept briefly, so opening a route is instant
  const k = key(p);
  if (!S_TRACE.has(k)) {
    const pr = api('/api/trace?' + q(ids(p))); S_TRACE.set(k, pr);
    pr.catch(() => S_TRACE.delete(k)); setTimeout(() => S_TRACE.delete(k), 20000);
  }

  return S_TRACE.get(k);
}

function markSel() {            // highlight the open route in the list without rebuilding the whole tree
  const rows = document.querySelectorAll('#tree .pat'); let found = false;
  rows.forEach(r => { const on = !!(S.sel && r._p && key(r._p) === key(S.sel)); r.classList.toggle('sel', on); found = found || on; });
  return found;
}

async function selectPattern(p) {          // opens a route; the map stays where it is
  const held = Object.keys(S.stationMoves).length > 0, saved = saveNow();
  if (held || S.savingFor.has(p.operator)) await saved;          // only a save that may change this very route is waited for
  if (S.tool !== 'trace') setTool('trace');            // picking a route always means tracing it
  S.sel = p; S.dirty = false; S.hist = []; S.stationMoves = {}; S.saveNote = ''; S.saveFailed = false;
  S.preview = null; markSel();
  const got = getTrace(p);
  if (await Promise.race([got.then(() => 0, () => 0), new Promise(r => setTimeout(r, 120, 1))]) && S.sel === p) {          // not here at once: the route before is taken away, and this one's name says what is coming
    S.opening = true; S.wps = []; S.stops = []; S.alts = []; drawWps(); S.stationLayer.clearLayers(); renderRoute();
    $('#routeop').textContent = [p.operator, p.mode].filter(Boolean).join(' · '); $('#routetitle').textContent = p.line;
    document.body.classList.add('has-route'); showRoutes(false); S.shown = key(p);
  }
  let t; try { t = await got; } finally { if (S.sel === p) S.opening = false; }
  if (S.sel !== p) return;                              // another route was picked while this one loaded
  S.preview = t.geometry && t.geometry.length ? t.geometry : null;          // the compiled line is on screen at once, while the legs are re-routed
  S.planned = false; S.ownWps = t.waypoints.map(x => x.slice()); S.alts = t.alts || [];
  S.readonly = false;
  S.wps = t.waypoints.map(x => x.slice());
  S.stops = S.wps.map((_, i) => t.stops?.[i] || null);        // a stop is pinned to a station / platform of the detailed map
  setMap(FUT(p.category) ? 'future' : 'present', true);     // a route is always shown and routed on its own map
  document.dispatchEvent(new CustomEvent('routechange'));
  $('#routeop').textContent = [p.operator, p.mode].filter(Boolean).join(' · '); $('#routetitle').textContent = p.line;
  const rm = $('#routemeta'); rm.textContent = ''; rm.append(el('span', 'pn', pname(p)), el('span', 'mapchip ' + (FUT(p.category) ? 'future' : 'present'), FUT(p.category) ? 'Future' : 'Present'));
  if (p.via) { const v = el('span', 'muted via'); v.textContent = `One train with ${p.via.line}: they share these stops`; rm.append(v); }
  renderRouteMaps(); $('#deselect').hidden = $('#showroute').hidden = $('#rmenuwrap').hidden = false;
  $('#undo').hidden = S.readonly;
  if (!markSel()) { S.openOps.add(S.groupBy === 'mode' ? p.mode || 'Other' : p.operator); renderTree(); }          // the row is not in the list (collapsed group, opened from a list of changes): open its group once, it can be closed again
  drawWps(); scheduleRoute(0); loadStations(p);
  if (p.waypoints && !p.compiled && !S.autoTraced.has(key(p))) { S.autoTraced.add(key(p)); refreshRoute(p, null); }          // a route with stops but no path yet is traced when it is opened (once a session if it cannot be)
}

// Stations of the selected line: draggable, saved back into the detailed map
async function loadStations(p) {
  S.stationLayer.clearLayers();
  let list = [];
  try { list = await api('/api/stations?' + q({operator: p.operator, line: p.line, category: p.category})); } catch (e) { return; }
  if (S.sel !== p) return;
  for (const st of list) {
    const m = L.marker([st.lat, st.lon], {pane: 'stationPane', draggable: true, icon: L.divIcon({className: 'stn', iconSize: [14, 14]}), title: ''});
    m.bindTooltip(esc(st.label), {direction: 'top', offset: [0, -8]});
    m.on('dragend', e => {
      const ll = e.target.getLatLng();
      S.stationMoves[st.key] = [ll.lat, ll.lng]; S.dirty = true;
      S.stops.forEach((k, i) => { if (k === st.key) S.wps[i] = [ll.lat, ll.lng]; });          // the route's stop follows the station it is pinned to
      m.getElement()?.classList.add('moved'); changed(0);
    });

    m.on('click', () => stationPopup(m, st));
    S.stationLayer.addLayer(m);
  }
}

// click a station of the open route: pin the route to it ("stop"), or snap the station onto the track
function stationPopup(m, st) {
  const box = el('div', 'wppop'), at = S.stops.indexOf(st.key);
  box.append(el('div', '', st.label + (st.key.includes('{') ? ' — ' + st.key.replace(/^.*\{|\}$/g, '') : '')));
  const ll = m.getLatLng(), sn = snapInfo(ll);
  if (sn) { const b = el('button', '', 'Snap station onto track'); b.title = 'Move this station to the nearest point on the track (saved with the route)'; b.onclick = () => { m.setLatLng(sn.ll); m.fire('dragend', {target: m}); map.closePopup(); }; box.append(b); }
  if (editable()) {
    if (at >= 0) { const b = el('button', '', 'Unpin from this route'); b.onclick = () => { push(); S.stops[at] = null; map.closePopup(); changed(); }; box.append(b); }
    else {
      const b = el('button', '', 'Use as a stop on this route'); b.title = 'The route passes exactly through this station / platform, and follows it when it moves';
      b.onclick = () => pinStop(st, m.getLatLng()); box.append(b);
    }
  }

  m.bindPopup(box).openPopup();
}

function pinStop(st, ll) {              // replace a plain waypoint standing at the station, or add the stop on the nearest leg
  const p = [ll.lat, ll.lng]; push(); map.closePopup();
  let near = -1, nd = 150; S.wps.forEach((w, i) => { if (!S.stops[i] && dist(w, p) < nd) { nd = dist(w, p); near = i; } });
  if (near >= 0) { S.wps[near] = p; S.stops[near] = st.key; return changed(0); }
  let at = S.wps.length, bd = Infinity;
  pairs().forEach(pr => { const leg = legCache.get(legKey(pr.a, pr.b)), pts = leg && leg.ok ? leg.pts : [pr.a, pr.b];
    const d = dist(nearestOn(pts, ll), p); if (d < bd) { bd = d; at = pr.closing ? S.wps.length : pr.k + 1; } });
  S.wps.splice(at, 0, p); S.stops.splice(at, 0, st.key); changed(0);
}

// Waypoints
function push() { S.hist.push(JSON.stringify({w: S.wps, s: S.stops})); if (S.hist.length > 100) S.hist.shift(); S.dirty = true; }
const editable = () => S.tool === 'trace' && S.sel && !S.readonly;
function changed(delay) { drawWps(); scheduleRoute(delay ?? 0); }
function removeWp(i) { if (S.stops[i]) return; push(); S.wps.splice(i, 1); S.stops.splice(i, 1); map.closePopup(); changed(); }
function insertWp(i, ll) { push(); S.wps.splice(i, 0, [ll[0], ll[1]]); S.stops.splice(i, 0, null); map.closePopup(); changed(); }

// Each point's number: a stop's is its place in the stop list, a waypoint's the stop before it with a letter (28, 28a, 28b, 29)
function wpLabels(stops = S.stops, n = S.wps.length) {
  let at = 0, k = 0; const out = [];
  for (let i = 0; i < n; i++) { if (stops[i]) { at++; k = 0; out.push(String(at)); } else { out.push((at || '') + (k < 26 ? String.fromCharCode(97 + k) : '·' + (k + 1))); k++; } }
  return out;
}

function drawWps() {
  S.wpLayer.clearLayers(); S.markers = []; const names = wpLabels();
  S.wps.forEach((w, i) => {
    const stop = S.stops[i];
    const m = L.marker(w, {draggable: editable() && !stop, icon: L.divIcon({className: 'wp' + (i === 0 ? ' start' : '') + (stop ? ' stop' : ' way'), html: names[i], iconSize: [20, 20]})});
    if (stop) m.bindTooltip(esc(stopName(stop)), {direction: 'top', offset: [0, -10]});
    m.on('dragstart', () => push());
    m.on('drag', e => { S.wps[i] = [e.latlng.lat, e.latlng.lng]; scheduleRoute(60); });
    m.on('dragend', () => scheduleRoute(0));
    m.on('contextmenu', () => { if (editable() && !stop) removeWp(i); });
    m.on('dblclick', e => { L.DomEvent.stop(e); if (editable() && !stop) removeWp(i); });
    m.on('click', e => {
      if (S.readonly) return;
      if (e.originalEvent.altKey) return removeWp(i);
      const box = el('div', 'wppop'); box.append(el('div', '', stop ? 'Stop: ' + stop.replace(/\s*\{([^}]*)\}/, ' — $1') : `Waypoint ${names[i]}`));
      if (!stop) { const del = el('button', '', 'Delete'); del.onclick = () => removeWp(i); box.append(del); }
      else box.append(el('div', 'muted', 'Change stops in the Stops list'));
      if (i < S.wps.length - 1 || (S.loop && S.wps.length > 1)) {
        const ins = el('button', '', 'Add one after'); ins.onclick = () => insertWp(i + 1, midpointAfter(i)); box.append(ins);
      }

      m.bindPopup(box).openPopup();
    });

    S.wpLayer.addLayer(m); S.markers.push(m);
  });

}

// midpoint (along the traced leg if known) between waypoint i and the next one (or back to the start)
function midpointAfter(i) {
  const a = S.wps[i], b = S.wps[(i + 1) % S.wps.length];
  const leg = legCache.get(legKey(a, b));
  if (leg && leg.ok && leg.pts.length > 2) return leg.pts[Math.floor(leg.pts.length / 2)];
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

// Routing: per-leg cache, only changed legs are re-routed
const legCache = new Map();
const f6 = v => v.toFixed(6);
const legKey = (a, b) => `${S.mapName}|${S.sel ? [S.sel.operator, S.sel.line, S.sel.pattern].join('|') : ''}|${f6(a[0])},${f6(a[1])}|${f6(b[0])},${f6(b[1])}`;
const dist = (a, b) => { const dy = (a[0] - b[0]) * 111320, dx = (a[1] - b[1]) * 111320 * Math.cos(a[0] * Math.PI / 180); return Math.hypot(dx, dy); };
function pairs(w = S.wps) {
  const out = [];
  for (let k = 0; k < w.length - 1; k++) out.push({a: w[k], b: w[k + 1], k, closing: false});
  if (S.loop && w.length > 1 && dist(w[0], w[w.length - 1]) > 30)
    out.push({a: w[w.length - 1], b: w[0], k: w.length - 1, closing: true});
  return out;
}

// The route's other platform choices, each as good as the one edited: its waypoints with each stop that has another platform on it ([nth stop, key, point] from the server)
function altWps() {
  return (S.alts || []).map(subs => { let n = -1; return S.wps.map((p, i) => { if (!S.stops[i]) return p; n++; const s = subs.find(x => x[0] === n && x[1] === S.stops[i]); return s ? s[2] : p; }); });
}

// The legs only the other platform choices take
function altPairs() {
  const seen = new Set(pairs().map(p => legKey(p.a, p.b)));
  return altWps().flatMap(w => pairs(w)).filter(p => { const k = legKey(p.a, p.b); return !seen.has(k) && seen.add(k); });
}

let routeTimer = null, routeVer = 0; const legsAsked = new Set();
function scheduleRoute(delay) { if (S.dirty) { S.saveNote = ''; } clearTimeout(routeTimer); routeTimer = setTimeout(runRoute, delay); autosave(); renderRoute(); }
const LEGS_AT_ONCE = 40, legTries = new Map();          // legTries: how often a leg that ran out of time was asked for again by itself
async function runRoute() {          // every leg not known yet, in one request; legs asked for already are not asked for twice, and a stop added or taken out meanwhile only asks for its own
  const ver = routeVer, mapName = S.mapName, operator = S.sel ? S.sel.operator : null, on = S.sel ? ids(S.sel) : null, route = S.sel && !S.dirty && !S.saving && !S.planned ? ids(S.sel) : null, seen = new Set(), miss = [], back = [];          // back: the way back to the start, asked for after the rest, as it is the longest and changes with every stop added
  for (const p of [...pairs(), ...altPairs()]) { const k = legKey(p.a, p.b); if (!legCache.has(k) && !legsAsked.has(k) && !seen.has(k)) { seen.add(k); (p.closing ? back : miss).push([k, p.a, p.b]); } }
  if (!miss.length && !back.length) return renderRoute();
  [...miss, ...back].forEach(m => legsAsked.add(m[0]));
  const ask = async part => {
    let legs;
    try { legs = (await api('/api/legs', {method: 'POST', timeout: 120000, body: {map: mapName, operator, route, on, pairs: part.map(m => [m[1], m[2]])}})).legs; }
    catch (e) { legs = part.map(m => ({ok: false, error: 'routing failed: ' + e.message, note: '', km: 0, pts: [m[1], m[2]], retry: true})); }
    if (ver !== routeVer) return;          // the track changed meanwhile: asked again with the new one
    let again = false;
    part.forEach((m, i) => {
      legsAsked.delete(m[0]); const n = legTries.get(m[0]) || 0;
      if (!legs[i].ok && /too long/.test(legs[i].error || '') && n < 2) { legTries.set(m[0], n + 1); again = true; } else legCache.set(m[0], legs[i]);
    });

    renderRoute(); if (again) setTimeout(() => { if (ver === routeVer) runRoute(); }, 1500);
  };
  const parts = []; for (let i = 0; i < miss.length; i += LEGS_AT_ONCE) parts.push(miss.slice(i, i + LEGS_AT_ONCE));
  await Promise.all(parts.map(ask));
  if (ver === routeVer) await Promise.all(back.map(m => ask([m])));
}

function clearLegCache() { legCache.clear(); legTries.clear(); legsAsked.clear(); routeVer++; }
document.addEventListener('click', e => { if (e.target && e.target.id === 'retryroute') { clearLegCache(); scheduleRoute(0); } });

// A leg's colour: magenta, or on a train that runs on as other lines, the colour of the line it leaves the stop before as (S.becomes, from the stop list)
function legColor(p) {
  const B = S.becomes; if (!B || !B.list.length) return ROUTE;
  let n = -1; for (let i = 0; i <= p.k && i < S.stops.length; i++) if (S.stops[i]) n++;
  const b = B.list.filter(x => x.i <= n).pop(); return b ? b.color : B.color;
}

// What is wrong with the route as it stands, one line for each problem whichever platform choices it is on: [css class, text]
function routeIssues() {
  const names = wpLabels(), found = new Map();
  const at = k => names[k] + (S.stops[k] ? ' ' + noId(S.stops[k]).replace(/\s*\{[^}]*\}/, '') : '');
  const add = (cls, text, main) => { const f = found.get(text) || {cls, main: false}; f.main = f.main || main; found.set(text, f); };
  [S.wps, ...altWps()].forEach((w, v) => pairs(w).forEach(p => {
    const leg = legCache.get(legKey(p.a, p.b)); if (!leg) return;
    const j = p.closing ? 0 : p.k + 1, off = k => add('bad', `${at(k)} is not near any track`, !v);
    if (!leg.ok && /not near any track/.test(leg.error)) { if (!/end is/.test(leg.error)) off(p.k); if (!/start is/.test(leg.error)) off(j); }
    else if (!leg.ok) add(p.closing ? 'muted' : 'bad', p.closing ? `No way back from ${at(p.k)} to the start yet: ${leg.error}` : `${at(p.k)} → ${at(j)}: ${leg.error}`, !v);
    else if (leg.note) add('warn', `${at(p.k)} → ${p.closing ? 'back to the start' : at(j)}: ${leg.note}`, !v);
  }));

  return [...found].map(([text, f]) => [f.cls, text + (f.main ? '' : ' (another platform choice)')]);
}

// Where the route turns back or ends at a platform its legs stop at the platform's middle: the rest of it, from there to its far end, is only drawn -> [{pts, p: the leg it goes on from}]
function platformTails() {
  if (!Stns.platList) return [];
  const out = [], seen = new Set(), at = new Map(Stns.list.map(s => [s.name, s]));
  for (const w of [S.wps, ...altWps()]) {
    const ps = pairs(w);
    S.stops.forEach((key, i) => {
      const st = key && at.get(key.replace(/ \{[^}]*\}$/, '')), loc = w[i]; if (!st || !loc || seen.has(loc.join())) return;
      const pl = Stns.platList(st).map(([, p]) => p).find(p => p.span && dist(p.location, loc) < 3); if (!pl) return;
      const [a, b] = pl.span, kx = Math.cos(loc[0] * Math.PI / 180), along = q => (q[0] - loc[0]) * (b[0] - a[0]) + (q[1] - loc[1]) * (b[1] - a[1]) * kx * kx, sides = new Map();
      for (const p of ps) {
        if (p.a !== loc && p.b !== loc) continue;
        const leg = legCache.get(legKey(p.a, p.b)); if (!leg || !leg.ok || leg.pts.length < 2) return;          // not known yet which way it goes
        const pts = p.a === loc ? leg.pts : leg.pts.slice().reverse(); sides.set(along(pts.find(q => dist(q, loc) > 15) || pts[pts.length - 1]) > 0, p);
      }
      if (sides.size !== 1) return;          // it runs through
      const [[toB, p]] = sides, end = toB ? a : b, rail = Stns.shapeOf(pl.span) || [a, b], far = rail.filter(q => toB ? along(q) < 0 : along(q) > 0).sort((x, y) => Math.abs(along(x)) - Math.abs(along(y)));
      seen.add(loc.join()); out.push({pts: [loc, ...far.filter(q => dist(q, end) > 1), end], p});
    });
  }
  return out;
}

function renderRoute() {
  S.routeLayer.clearLayers();
  const ps = pairs();
  const stored = S.preview && !S.dirty && ps.some(p => !legCache.has(legKey(p.a, p.b))) ? S.preview : null, hits = [];          // the saved path stands for the legs still on their way
  if (stored) for (const [color, weight] of [['#fff', 9], [ROUTE, 5]]) stored.forEach(pl => L.polyline(pl, {color, weight, opacity: weight === 9 ? .95 : 1, interactive: false, renderer: routeRenderer}).addTo(S.routeLayer));
  platformTails().forEach(({pts, p}) => [['#fff', 9], [legColor(p), 5]].forEach(([color, weight]) => L.polyline(pts, {color, weight, interactive: false, renderer: routeRenderer}).addTo(S.routeLayer)));
  altPairs().forEach(p => {          // drawn as the route itself, under its legs (only those can be grabbed)
    const leg = legCache.get(legKey(p.a, p.b)), dash = p.closing ? '12 9' : null; if (!leg || !leg.ok) return;
    L.polyline(leg.pts, {color: '#fff', weight: 9, opacity: .95, interactive: false, renderer: routeRenderer, dashArray: dash}).addTo(S.routeLayer);
    L.polyline(leg.pts, {color: legColor(p), weight: 5, interactive: false, renderer: routeRenderer, dashArray: dash}).addTo(S.routeLayer);
  });

  ps.forEach(p => {
    const leg = legCache.get(legKey(p.a, p.b));
    if (!leg) {      // provisional straight line while the real leg is being routed
      if (!stored) L.polyline([p.a, p.b], {color: '#9aa4b2', weight: 3, dashArray: '3 7', interactive: false, renderer: routeRenderer}).addTo(S.routeLayer); return;
    }

    const style = leg.ok ? {color: legColor(p), weight: 5, opacity: 1} : {color: '#ff5d5d', weight: 4, dashArray: '6 6'};
    if (leg.ok) L.polyline(leg.pts, {color: '#fff', weight: 9, opacity: .95, interactive: false, renderer: routeRenderer, dashArray: p.closing ? '12 9' : null}).addTo(S.routeLayer);
    const line = L.polyline(leg.pts, {...style, dashArray: p.closing && leg.ok ? '12 9' : style.dashArray, renderer: routeRenderer, bubblingMouseEvents: !editable()}).addTo(S.routeLayer);
    if (leg.ok && editable()) {         // every leg, including the way back to 1, can be grabbed to add a waypoint
      const hit = L.polyline(leg.pts, {weight: 22, opacity: 0, renderer: routeRenderer, className: 'route-hit', bubblingMouseEvents: false});
      hit.on('add', () => L.DomEvent.on(hit.getElement(), 'mousedown', ev => beginInsert(ev, p)));
      hit.on('mousemove', e => showRing(e.latlng, leg.pts));
      hit.on('mouseout', hideRing);
      hits.push([p.closing, hit]);
    }
  });

  // grab zones go on top of the drawn route; the way back goes first so that where it retraces the way out, the outbound leg wins
  hits.sort((a, b) => b[0] - a[0]).forEach(([, h]) => h.addTo(S.routeLayer));
  const info = $('#routeinfo');          // only what needs attention: a route in order says nothing here
  if (S.copied && (S.copied !== (S.sel ? key(S.sel) : '') || S.dirty || S.planned)) { S.copied = ''; $('#rmdone').hidden = true; }          // changed since: the other version no longer matches
  if (!S.sel) { if (!segTool()) info.textContent = ''; return; }          // the Erase / Reshape tools keep their selection bar and results there
  if (S.opening) { info.textContent = 'Opening…'; return; }
  if (S.wps.length < 2) { info.textContent = S.wps.length ? 'Add another stop to draw the route.' : 'Add stops to draw the route.'; return; }
  const lines = routeIssues();
  info.innerHTML = lines.map(([c, t]) => `<div class="${c}">${t}</div>`).join('') + (lines.some(([, t]) => /routing failed|too long/.test(t)) ? '<div><button id="retryroute">Retry routing</button></div>' : '') + (S.saveNote || '');
}

// Grabbing a leg inserts a waypoint that follows the mouse; the click after the drag is swallowed
function nearestOn(pts, ll) {
  const p = map.latLngToLayerPoint(ll); let best = null, bd = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const c = L.LineUtil.closestPointOnSegment(p, map.latLngToLayerPoint(pts[i]), map.latLngToLayerPoint(pts[i + 1]));
    const d = c.distanceTo(p); if (d < bd) { bd = d; best = c; }
  }

  const r = map.layerPointToLatLng(best); return [r.lat, r.lng];
}

const ringRenderer = L.svg({pane: 'stationPane'});
let ring = null;
function showRing(ll, pts) {
  const pos = nearestOn(pts, ll);
  if (!ring) ring = L.circleMarker(pos, {radius: 8, color: ROUTE, weight: 3, fillColor: '#fff', fillOpacity: 1, interactive: false, renderer: ringRenderer}).addTo(S.ghostLayer);
  else ring.setLatLng(pos);
}

function hideRing() { S.ghostLayer.clearLayers(); ring = null; }
const swallowClicks = (ms = 450) => { S.noClickUntil = Date.now() + ms; };

function beginInsert(ev, leg) {
  if (ev.button !== 0 || !editable()) return;
  L.DomEvent.stop(ev);                                   // the map must not start panning
  const idx = leg.closing ? S.wps.length : leg.k + 1;    // between its two waypoints; the way back to 1 appends
  const start = map.mouseEventToLatLng(ev);
  hideRing(); push(); S.wps.splice(idx, 0, [start.lat, start.lng]); S.stops.splice(idx, 0, null);
  const tmp = L.marker(start, {icon: L.divIcon({className: 'wp way', html: wpLabels()[idx], iconSize: [20, 20]}), interactive: false, zIndexOffset: 900}).addTo(S.ghostLayer);
  const move = e => { const q = map.mouseEventToLatLng(e); S.wps[idx] = [q.lat, q.lng]; tmp.setLatLng(q); scheduleRoute(40); };
  const up = () => {
    document.removeEventListener('mousemove', move, true); document.removeEventListener('mouseup', up, true);
    S.ghostLayer.clearLayers(); ring = null; swallowClicks(); drawWps(); scheduleRoute(0);
  };

  document.addEventListener('mousemove', move, true); document.addEventListener('mouseup', up, true);
}

// ── stations and destinations under the mouse, whatever tab is open ──
// Their dots take no mouse events of their own outside their tab, so nothing under them (a route being dragged, track being drawn) is ever in their way: the one nearest the mouse is looked up instead
S.pins = [];          // each: (point on screen) -> {d: pixels away, ll, tip, go: opens it} or null; a tab whose dots answer the mouse themselves gives null
S.claims = [];          // each: is the next click on the map meant for something else?
const PIN_PX = 9, pinTip = L.tooltip({direction: 'top', offset: [0, -6]});
const pinAt = p => S.pins.reduce((best, f) => { const x = f(p); return x && x.d <= PIN_PX && (!best || x.d < best.d) ? x : best; }, null);
const pinClicks = () => !showsNodes() && !S.picking && !S.claims.some(f => f());          // the track tools' own clicks draw, erase and lock: there a dot only says its name
function pinOver(e) {
  const t = e && e.target, own = !t || !t.closest || t.closest('.leaflet-marker-icon, .leaflet-popup, .leaflet-control, .leaflet-draft-pane .leaflet-interactive, .leaflet-pick-pane .leaflet-interactive') || !t.closest('.leaflet-pane, .leaflet-container');
  const quiet = own || e.buttons || S.picking || S.draft.length || ['direction', 'nogo', 'only', 'crossover', 'trail'].includes(S.tool) || map.getContainer().classList.contains('aiming');
  const x = quiet ? null : pinAt(map.mouseEventToContainerPoint(e));
  map.getContainer().classList.toggle('overpin', !!x && pinClicks() && !t.closest('.route-hit'));          // on the open route itself the mouse still grabs the route
  if (!x) return void pinTip.remove();
  pinTip.setLatLng(x.ll).setContent(x.tip); if (!map.hasLayer(pinTip)) pinTip.addTo(map);
}
map.getContainer().addEventListener('mousemove', pinOver);
map.getContainer().addEventListener('mouseleave', () => pinOver(null));
map.on('movestart zoomstart', () => pinOver(null)); document.addEventListener('toolchange', () => pinOver(null));
map.on('click', e => {          // before every other click on the map
  if (Date.now() < (S.noClickUntil || 0) || !pinClicks()) return;
  const x = pinAt(e.containerPoint); if (x) { swallowClicks(50); pinOver(null); x.go(); }
});

map.on('click', e => {
  if (Date.now() < (S.noClickUntil || 0)) return;        // the click that ends a drag
  if (S.tool === 'trace') return;                       // a click never adds a waypoint: they come from dragging the route (beginInsert)
  if (S.tool === 'edit') {
    if (S.ed) { S.ed = null; renderEditor(); drawEditHits(); }
  }
  else if (S.tool === 'erase' || S.tool === 'restore' || S.tool === 'adopt' || S.tool === 'stations' || S.tool === 'dests' || S.tool === 'direction' || S.tool === 'nogo' || S.tool === 'only' || S.tool === 'crossover') return;
  else if (S.tool === 'trail') trailClick(e.latlng);
  else if (S.tool === 'parallel') {
    if (e.originalEvent.shiftKey && removeParallelAt(e.latlng)) return;       // Shift+click on a parallel segment you are building removes it
    const h = hitTrack(e.latlng); if (h) parSelect(h, e.originalEvent.shiftKey);
  }
  else addDraft(e.latlng, S.shift);
});

$('#undo').onclick = () => { const h = S.hist.pop(); if (h) { const o = JSON.parse(h); S.wps = o.w; S.stops = o.s; S.dirty = true; changed(); } };
// Edits save themselves: a moment after the last change the route is saved and its path compiled
let saveTimer = null, saveChain = Promise.resolve();
S.saving = 0; S.savingFor = new Map();          // savingFor: the operators whose routes are being saved
function autosave(delay = 800) { clearTimeout(saveTimer); if (S.sel && S.dirty) saveTimer = setTimeout(saveNow, delay); }
function saveNow() {          // the route as it is now; saves run one after another
  clearTimeout(saveTimer);
  if (!S.sel || !S.dirty) return saveChain;
  const p = S.sel; S.savingFor.set(p.operator, (S.savingFor.get(p.operator) || 0) + 1);
  const moves = S.stationMoves, body = {...ids(p), waypoints: S.wps.map(w => w.slice()), stops: S.stops.slice()};
  S.dirty = false; S.stationMoves = {}; S.saving++;
  saveChain = saveChain.then(async () => {
    const notes = [];
    try {
      await flushStops();
      if (Object.keys(moves).length) { await api('/api/stations', {method: 'PUT', body: {moves}}); if (S.sel === p) loadStations(p); }
      const r = await api('/api/trace', {method: 'PUT', body});
      r.reports.forEach(x => x.warnings.forEach(w => notes.push(`<div class="warn">${w}</div>`)));          // legs are reported by the page as it routes them (routeIssues)
      S.saveFailed = false;
    } catch (e) {
      notes.push(`<div class="bad">Save failed: ${e.message}</div>`); S.saveFailed = true;
      if (S.sel === p) { S.dirty = true; Object.assign(S.stationMoves, moves); }          // tried again with the next change
    }

    S.saving--; S_TRACE.clear(); const n = S.savingFor.get(p.operator) - 1; if (n) S.savingFor.set(p.operator, n); else S.savingFor.delete(p.operator);
    if (S.sel === p) S.saveNote = notes.join('');
    catalogSoon(); renderRoute();
  });

  renderRoute(); return saveChain;
}

// Which map(s) a route is on; adding the other map copies its stops, then nothing stays linked
// The mode of the open pattern or of its whole line, on both maps alike or (when asked) on this map only
let MODES = null, modeScope = null, modeMaps = null;
async function renderRouteMode(p) {
  const sel = $('#rtmode'), here = FUT(p.category) ? 'Future' : 'Present';
  const all = S.catalog.filter(c => c.operator === p.operator && c.line === p.line), pats = new Set(all.map(c => c.pattern));
  const differ = list => new Set(list.map(c => c.mode)).size > 1;
  if (!MODES) MODES = await api('/api/modes').catch(() => []);
  if (S.sel !== p) return;
  sel.textContent = ''; [...new Set([...MODES, p.mode].filter(Boolean))].forEach(m => { const o = el('option', '', m); o.value = m; sel.append(o); });
  sel.value = p.mode || '';
  const scope = pats.size < 2 ? 'line' : modeScope || (['Present', 'Fantasy'].some(c => differ(all.filter(x => x.category === c))) ? 'pattern' : 'line');
  const mineOf = s => s === 'line' ? all : all.filter(c => c.pattern === p.pattern), twoOf = s => new Set(mineOf(s).map(c => c.category)).size > 1;
  const mine = mineOf(scope), twoMaps = twoOf(scope);
  const split = mine.some(a => mine.some(b => a.pattern === b.pattern && a.category !== b.category && a.mode !== b.mode));          // its versions already differ: keep them apart
  const maps = !twoMaps ? 'both' : modeMaps || (split ? 'this' : 'both');
  // one picker says which versions a new mode goes to: every pattern or this one, on both maps or this one
  const opts = [];
  for (const s of pats.size < 2 ? ['line'] : ['line', 'pattern']) for (const m of twoOf(s) ? ['both', 'this'] : ['both'])
    opts.push({v: s + ':' + m, t: (pats.size < 2 ? 'This line' : s === 'line' ? 'All patterns' : 'This pattern') + (twoOf(s) ? ` · ${m === 'both' ? 'both' : here}` : '')});
  const pf = $('#rtmodefor'); $('#modeScopes').hidden = opts.length < 2; pf.textContent = '';
  opts.forEach(o => { const x = el('option', '', o.t); x.value = o.v; pf.append(x); });
  pf.value = scope + ':' + maps; pf.onchange = () => { [modeScope, modeMaps] = pf.value.split(':'); renderRouteMode(p); };
  sel.title = `The mode of ${scope === 'line' ? `every pattern of ${p.line}` : p.pattern}, ${maps === 'this' ? `on the ${here} map only` : 'on both maps'}`;
  sel.onchange = () => setRouteMode(sel.value, scope, maps);
}

async function setRouteMode(mode, scope, maps) {
  const p = S.sel; if (!p || mode === p.mode) return;
  await saveNow();
  try { await api('/api/route_mode', {method: 'PUT', body: {operator: p.operator, line: p.line, pattern: scope === 'line' ? null : p.pattern, mode, category: maps === 'this' ? p.category : null}}); }
  catch (e) { $('#routeinfo').innerHTML = `<div class="bad">${esc(e.message)}</div>`; renderRouteMode(p); return; }
  S.dirty = false; await loadCatalog();
  const mine = S.catalog.find(c => key(c) === key(p));
  if (mine) await selectPattern(mine);
}

// The line's own colour on the map's Routes view: set here, or else picked from its name (Blue Line) or a palette
async function renderRouteColor(p) {
  const inp = $('#rtcolor'), again = $('#rtcolorauto');
  let c; try { c = await api('/api/route_color?' + q({operator: p.operator, line: p.line})); } catch (e) { return; }
  if (S.sel !== p) return;
  const hex = $('#rtcolorhex'); inp.value = c.color.toLowerCase(); hex.value = c.color.toUpperCase(); hex.classList.remove('bad');
  again.disabled = false; again.title = c.named ? `Another automatic color: a different shade of ${c.named}, from the line's name` : 'Another automatic color, picked at random'; inp.title = `This line's own color on the map (both maps)${c.set ? '' : c.named ? ': taken from its name' : ': picked automatically'}`;
  inp.oninput = () => { hex.value = inp.value.toUpperCase(); }; inp.onchange = () => setRouteColor(p, inp.value); again.onclick = () => { again.disabled = true; setRouteColor(p, null); };
  // a hex code typed or pasted: with or without the #, three or six digits; applied on Enter, on leaving the box, or at once when pasted
  const parse = v => { const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v.trim()); return m ? '#' + (m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1]).toUpperCase() : null; };
  const apply = () => { const v = parse(hex.value); hex.classList.toggle('bad', !v); if (v && v !== c.color.toUpperCase()) setRouteColor(p, v); };
  hex.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); apply(); } else if (e.key === 'Escape') { hex.value = c.color.toUpperCase(); hex.classList.remove('bad'); hex.blur(); } };
  hex.onblur = apply; hex.onpaste = () => setTimeout(apply, 0);
}

// The short name on the line's tag on the map: made from its name unless one is typed here. Intercity and high-speed lines are tagged by operator, so they have none
function autoShort(name) {          // as BadgeText in web/tags.js
  let n = String(name || '').trim(); const num = /^(\d+[A-Za-z]?)\b/.exec(n); if (num) return num[1];
  n = n.replace(/\s+line$/i, ''); if (n.length <= 14) return n;
  return n.split(/[\s\-\/]+/).filter(w => /^[A-Za-z]/.test(w) && !/^(of|the|and|de|del|la|le)$/i.test(w)).map(w => w[0].toUpperCase()).join('');
}
async function renderRouteShort(p) {
  const inp = $('#rtshort'), none = /^(intercity|high-speed) rail$/i.test(p.mode || ''); $('#rtshortrow').hidden = none; if (none) return;
  inp.value = ''; inp.placeholder = autoShort(p.line);
  let c; try { c = await api('/api/route_short?' + q({operator: p.operator, line: p.line})); } catch (e) { return; }
  if (S.sel !== p) return;
  inp.value = c.short; inp.title = `What the line's tag says on the map (both maps). ${c.short ? 'Blank' : 'Now'}: ${autoShort(p.line)}, made from its name`;
  inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } else if (e.key === 'Escape') { inp.value = c.short; inp.blur(); } };
  inp.onchange = async () => {
    const v = inp.value.trim(); if (v === c.short) return;
    try { await api('/api/route_short', {method: 'PUT', body: {operator: p.operator, line: p.line, short: v === autoShort(p.line) ? '' : v}}); } catch (e) { $('#routeinfo').innerHTML = `<div class="bad">${esc(e.message)}</div>`; }
    if (S.sel === p) renderRouteShort(p);
  };
}

async function setRouteColor(p, color) {          // null: another automatic one
  try { await api('/api/route_color', {method: 'PUT', body: {operator: p.operator, line: p.line, color}}); } catch (e) { $('#routeinfo').innerHTML = `<div class="bad">${esc(e.message)}</div>`; }
  if (S.sel === p) await renderRouteColor(p);
}

// A route being copied to its other map: neither version can be opened from here or copied again until it is done
S.copying = new Set();
const pairKey = p => [p.operator, p.line, p.pattern].join('|');
function markCopying() {
  const on = !!S.sel && S.copying.has(pairKey(S.sel)), cp = $('#rmcopy'), op = $('#mapsNote .rtopen');
  cp.disabled = on; if (op) op.disabled = on;
}

function renderRouteMaps() {
  const p = S.sel, row = $('#mapsRow'); row.hidden = !p; if (!p) return;
  renderRouteMode(p); renderRouteColor(p); renderRouteShort(p);
  const tw = twinOf(p), has = {[p.category]: true, ...(tw ? {[tw.category]: true} : {})};
  const cur = has.Present && has.Fantasy ? 'both' : has.Present ? 'present' : 'future';
  document.querySelectorAll('#rtmaps button').forEach(b => { b.className = 'av-' + b.dataset.v + (b.dataset.v === cur ? ' on' : ''); b.onclick = () => b.dataset.v !== cur && setRouteMaps(b.dataset.v); });
  // Under the switch: where else this line runs, one click away
  const note = $('#mapsNote'), mapOf = c => FUT(c.category) ? 'Future' : 'Present'; note.textContent = '';
  if (tw) { const b = el('button', 'link rtopen', `Open ${mapOf(tw)} version`); b.onclick = () => selectPattern(tw); note.append(b); }
  const others = tw ? [] : lineTwins(p);
  if (others.length) {
    note.append(el('span', 'muted', `Also on ${mapOf(others[0])}: `));
    others.forEach((c, i) => {
      const b = el('button', 'link', pname(c)); b.onclick = () => selectPattern(c); note.append(...(i ? [', ', b] : [b]));
      if (twinOf(c)) return;
      const lk = el('button', 'link', '⇄ same route'); lk.title = `Make “${pname(c)}” the ${mapOf(c)} version of this route: one route on both maps, each keeping its own name, stops and path`;
      lk.onclick = () => linkRoutes(p, c); note.append(' ', lk);
    });
  }

  markCopying();

  // The route's toolbar: another pattern, and this version's stops sent to the other map
  $('#rmnewpat').title = `New pattern: another service pattern of ${p.line} (an express, a short turn, a branch), starting from this one's stops`; $('#rmnewpat').onclick = () => newPattern(p.operator, p.line, p);
  const cp = $('#rmcopy'); cp.hidden = !tw || !!p.via; $('#rmdone').hidden = S.copied !== key(p);          // a line that is part of another's run is copied with that one
  if (tw) {
    const other = mapOf(tw); cp.textContent = `Copy to ${other}`;
    cp.title = `Give the ${other} version this version's stops, platforms and waypoints. Its path is traced again over the ${other} map's own track.`;
    cp.onclick = async () => {
      if (!await askYes(`Copy to ${other}?`, `The ${other} version gets this version's stops and waypoints in place of its own. Its path is traced again on the ${other} map.`, 'Copy')) return;
      S.copied = ''; $('#rmdone').hidden = true; S.copying.add(pairKey(p)); markCopying();
      let bad = '';
      try { await saveNow(); await api('/api/route_inherit', {method: 'POST', body: {...ids(tw)}, timeout: 600000});
        S_TRACE.delete(key(tw)); await loadCatalog(); } catch (e) { bad = e.message; }
      S.copying.delete(pairKey(p)); markCopying();          // the links come back and the check appears in one go
      if (!S.sel || key(S.sel) !== key(p)) return;
      if (bad) $('#routeinfo').innerHTML = `<div class="bad">${esc(bad)}</div>`; else { S.copied = key(p); $('#rmdone').hidden = false; renderRoute(); }
    };
  }
}

// Two routes of a line, one on each map, made one route: the other keeps its name, stops and path, as this route's version on its map
async function linkRoutes(p, c) {
  const other = FUT(c.category) ? 'Future' : 'Present';
  await saveNow();
  if (!await askYes('Make them one route?', `“${pname(c)}” becomes the ${other} version of “${pname(p)}”: one route on both maps. Each keeps its own name, stops and path.`, 'Make one route')) return;
  try { await api('/api/route_link', {method: 'POST', body: {...ids(p), other_pattern: c.pattern}}); } catch (e) { $('#routeinfo').innerHTML = `<div class="bad">${esc(e.message)}</div>`; return; }
  await reloadSelection(`One route now: “${pname(p)}” here, “${pname(c)}” on the ${other} map`);
}

async function setRouteMaps(value) {
  const p = S.sel; if (!p) return;
  await saveNow();
  const tw = twinOf(p), gone = (value === 'present' ? ['Fantasy'] : value === 'future' ? ['Present'] : []).map(c => [p, tw].find(x => x && x.category === c)).filter(Boolean);
  if (gone.some(x => x.waypoints && !x.via) && !await askYes(`Remove the ${gone.map(x => FUT(x.category) ? 'Future' : 'Present').join(' and ')} version?`, `The stops and path of “${pname(p)}” there are deleted.`, 'Remove', true)) return;
  try { await api('/api/route_maps', {method: 'POST', body: {...ids(p), value}}); } catch (e) { $('#routeinfo').innerHTML = `<div class="bad">${esc(e.message)}</div>`; return; }
  S.dirty = false; await loadCatalog();
  const mine = S.catalog.find(c => key(c) === key(p));
  if (mine) { await selectPattern(mine); const t2 = twinOf(mine); if (t2 && !t2.waypoints) $('#routeinfo').innerHTML = `<div class="good">The ${FUT(t2.category) ? 'Future' : 'Present'} version starts with no stops: open it and add its stops there.</div>`; }
  else { const other = S.catalog.find(c => c.operator === p.operator && c.line === p.line && c.pattern === p.pattern); if (other) await selectPattern(other); else deselect(); }
}

// The open route drawn through a list of stops [{k, ll}] before it is saved: waypoints between two stops that are still one after the other stay, and only the legs not known yet are routed, all at once
function previewStops(list, wait = 40) {
  if (!S.sel) return;
  const between = new Map(); let last = null, mid = [];
  S.wps.forEach((w, i) => { if (!S.stops[i]) return void mid.push(w); if (last !== null && mid.length) between.set(last + '\n' + S.stops[i], mid); last = S.stops[i]; mid = []; });
  const tail = mid, wps = [], stops = [];
  list.forEach((s, i) => { if (i) for (const w of between.get(list[i - 1].k + '\n' + s.k) || []) { wps.push(w); stops.push(null); } wps.push(s.ll.slice()); stops.push(s.k); });
  if (list.length && list[list.length - 1].k === last) for (const w of tail) { wps.push(w); stops.push(null); }
  S.planned = true; S.preview = null; S.alts = []; S.hist = []; S.wps = wps; S.stops = stops; drawWps(); scheduleRoute(wait);
}

// The route's waypoints as the server has them
function applyTrace(t) {
  S.planned = false;          // (stops changed but not saved yet: previewStops)
  S.preview = null; S.hist = []; S.ownWps = t.waypoints.map(x => x.slice()); S.wps = t.waypoints.map(x => x.slice()); S.alts = t.alts || [];
  S.stops = S.wps.map((_, i) => t.stops?.[i] || null); drawWps(); scheduleRoute(0);
}

let catalogT = null;
const catalogSoon = () => { clearTimeout(catalogT); catalogT = setTimeout(() => loadCatalog().catch(() => {}), 1200); };          // the list on the left, once a run of edits is over
document.addEventListener('stopssaved', async e => {
  const p = S.sel; catalogSoon(); if (!p || key(p) !== e.detail.route || S.dirty || S.saving) return;
  const t = e.detail.trace || await api('/api/trace?' + q(ids(p))).catch(() => null);
  if (t && S.sel === p && !S.dirty && !S.saving) applyTrace(t);
});

async function reloadSelection(msg) {
  const p = S.sel; S.dirty = false;
  await loadCatalog();
  await selectPattern(S.catalog.find(c => key(c) === key(p)) || p);
  if (msg) $('#routeinfo').innerHTML = `<div class="good">${msg}</div>`;
}

// Map / tool switching
function switchMap(m) {                              // the Present / Future switch: the open route follows to its other-map version, or is closed if it has none
  const cat = CAT[m];
  if (S.sel && S.sel.category !== cat) {
    const tw = twinOf(S.sel);
    if (tw) { selectPattern(tw); return; }
    if (!deselect()) return;
  }

  setMap(m);
}

function setMap(m, quiet) {
  const was = S.mapName;
  if (m !== S.mapName) clearLegCache();
  S.mapName = m;
  document.querySelectorAll('#mapsw button').forEach(b => b.classList.toggle('on', b.dataset.m === m));
  if (S.tool !== 'trace') { S.editsView = []; S.ed = null; renderEditor(); refreshEdits(); }
  refreshGraph(m !== was); if (!quiet) scheduleRoute(0);
  if (m !== was) { document.dispatchEvent(new CustomEvent('mapchange', {detail: m})); renderTree(); }
}

// tools that show custom-track nodes to drag, select and simplify (Reshape does it alongside picking OSM track)
function nodeTool(t = S.tool) { return t === 'edit' || t === 'adopt'; }
// every tool of the Draw tab shows custom-track nodes; Draw lets them be dragged too, the node tools also select them
const showsNodes = (t = S.tool) => !['trace', 'stations', 'dests'].includes(t);
// tools where nodes can be selected (Shift+click, Shift+drag a box) and moved, nudged, turned or deleted as a group
const selTool = (t = S.tool) => nodeTool(t) || t === 'draw';

function setTool(t) {
  setTimeout(() => drawBpHandles(), 0);
  if (t !== 'trace' && S.sel && !deselect()) return;  // drawing never edits a route's waypoints: leave the route first
  if (t !== 'trace' && t !== 'stations' && t !== 'dests') S.lastDraw = t;
  if (S.par && t !== 'parallel') parAdd();          // a pending parallel selection becomes blueprints rather than vanishing
  stopDraft(); showGuide(null);
  S.tool = t; if (t !== 'parallel') S.par = null; S.parHover = null; S.parLayer.clearLayers(); $('#parhud').hidden = t !== 'parallel'; if (t === 'parallel') renderPar(); $('#trailhud').hidden = t !== 'trail'; trailBox = null; S.trails = new Map(); S.trailLayer.clearLayers(); trailHover(null); if (t === 'trail') loadTrails(); S.draft = []; S.draftSegs = []; S.draftSn = []; S.tan = {start: null, end: null}; S.draftLayer.clearLayers(); hideRing();
  if (!nodeTool(t)) S.ed = null;
  nselClear();
  const boxy = t === 'erase' || t === 'restore' || t === 'adopt';
  if (t === 'edit') { map.dragging.disable(); map.boxZoom.disable(); } else { map.dragging.enable(); if (t === 'adopt' || t === 'draw') map.boxZoom.disable(); else map.boxZoom.enable(); }          // Reshape: Shift+drag selects nodes
  map.getContainer().classList.toggle('boxtool', boxy); eraseReset(); syncErased();
  document.querySelectorAll('#toolsw button').forEach(b => b.classList.toggle('on', b.dataset.t === (t === 'trace' ? 'trace' : t === 'stations' ? 'stations' : t === 'dests' ? 'dests' : 'draw')));
  document.querySelectorAll('#modebar button[data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === t)); $('#modebar').hidden = ['trace', 'stations', 'dests'].includes(t);
  $('#hud').hidden = t !== 'draw'; syncHud();
  renderEditor(); drawWps(); drawEditHits(); if (t !== 'trace' && t !== 'stations' && t !== 'dests') refreshEdits(); else { S.editsView = []; }
  document.dispatchEvent(new CustomEvent('toolchange', {detail: t}));
}

document.querySelectorAll('#mapsw button').forEach(b => b.onclick = () => switchMap(b.dataset.m));
document.querySelectorAll('#toolsw button').forEach(b => b.onclick = () => setTool(b.dataset.t === 'draw' ? (S.tool !== 'trace' && S.tool !== 'stations' && S.tool !== 'dests' ? S.tool : S.lastDraw || 'draw') : b.dataset.t));
document.querySelectorAll('#modebar button').forEach(b => b.onclick = () => setTool(b.dataset.tool));
L.DomEvent.disableClickPropagation($('#modebar')); L.DomEvent.disableClickPropagation($('#bpbar'));
const DRAWMODE = {straight: 0, curve: 1};
document.querySelectorAll('#drawmode button').forEach(b => b.onclick = () => setDrawMode(DRAWMODE[b.dataset.d]));
function setDrawMode(v) { S.drawMode = v; syncDrawMode(); renderDraft(); }
function syncDrawMode() { document.querySelectorAll('#drawmode button').forEach(b => b.classList.toggle('on', DRAWMODE[b.dataset.d] === S.drawMode)); }
S.drawMode = 1; syncDrawMode();                // drawing is always Curve; hold Left Ctrl for a straight run
// On-map build bar (draw tool): segment type, parallel tracks, which one you draw, spacing
S.tracks = 1; S.spacing = 4.5; S.anchor = 'left';
// How many tracks: 1 to 4 at a click, any other number up to MAX_TRACKS typed in the box after them
const MAX_TRACKS = 32;
function trackPick(seg, go) {
  seg.querySelectorAll('button').forEach(b => b.onclick = () => { b.blur(); go(+b.dataset.n); });
  const i = el('input', 'tnum'); i.type = 'number'; i.min = 1; i.max = MAX_TRACKS; i.placeholder = '#'; i.title = `Another number of tracks, up to ${MAX_TRACKS}`; i.setAttribute('aria-label', 'Number of tracks');
  i.onchange = () => { const n = Math.round(+i.value); if (n >= 1) go(Math.min(MAX_TRACKS, n)); else trackShow(seg, seg.now); };
  i.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter' || e.key === 'Escape') { if (e.key === 'Escape') i.value = seg.now > 4 ? seg.now : ''; i.blur(); } };
  seg.append(i);
}
function trackShow(seg, n) {
  seg.now = n; seg.querySelectorAll('button').forEach(b => b.classList.toggle('on', +b.dataset.n === n));
  const i = seg.querySelector('.tnum'); i.value = n > 4 ? n : ''; i.classList.toggle('on', n > 4);
}

const setTracks = n => { S.tracks = n; syncHud(); renderDraft(); };
function syncHud() {
  trackShow($('#hudtracks'), S.tracks);
  $('#hud .multi').hidden = S.tracks < 2; $('#hudside').textContent = S.anchor === 'right' ? '⇆ extra tracks left' : '⇄ extra tracks right'; $('#hudspace').value = S.spacing; syncDrawMode();
}

// the extra tracks go on one side of the line you draw: F (or the button) puts them on the other
const flipSide = a => a === 'right' ? 'left' : 'right';
trackPick($('#hudtracks'), setTracks);
$('#hudside').onclick = () => { S.anchor = flipSide(S.anchor); syncHud(); renderDraft(); };
$('#hudspace').onchange = e => { S.spacing = Math.max(2, Math.min(60, +e.target.value || 4.5)); syncHud(); renderDraft(); };
L.DomEvent.disableClickPropagation($('#hud')); L.DomEvent.disableScrollPropagation($('#hud'));
map.on('contextmenu', e => { if (S.tool === 'draw' || S.tool === 'erase') { stopDraft(); } });

// Geometry for custom tracks: straight and curved segments, parallel tracks, snapping
const M_LAT = 111320, SNAP_PX = 14;
const toXY = (p, lat0) => [p[1] * M_LAT * Math.cos(lat0 * Math.PI / 180), p[0] * M_LAT];          // [east, north] metres
const fromXY = (x, y, lat0) => [y / M_LAT, x / (M_LAT * Math.cos(lat0 * Math.PI / 180))];
const unit = v => { const l = Math.hypot(v[0], v[1]) || 1; return [v[0] / l, v[1] / l]; };
const dot2 = (a, b) => a[0] * b[0] + a[1] * b[1];
const orient = (d, ref) => dot2(d, ref) >= 0 ? d : [-d[0], -d[1]];
const r6 = p => [Math.round(p[0] * 1e6) / 1e6, Math.round(p[1] * 1e6) / 1e6];
// Segment types: 0 straight, 1 curve (2: a curve that runs out straight, only in tracks drawn before the spline model, read to convert them)
const segFlags = (segs, n) => Array.from({length: Math.max(0, n - 1)}, (_, i) => segs && segs[i] ? (segs[i] === 2 ? 2 : 1) : 0);     // 0 straight · 1 curve · 2 curve that runs out straight

// Lays out a chain of straight and curved (circular arc / biarc) segments -> {coords, idx of each node, rad of each segment}
function arcFrom(A, T, B, stepM) {          // circular arc from A (leaving along unit T) to B -> {pts (after A, up to B), tEnd, R}; null if the turn is >290°
  const v = [B[0] - A[0], B[1] - A[1]], nrm = [-T[1], T[0]], vv = dot2(v, v), den = 2 * dot2(v, nrm);
  if (Math.abs(den) < 1e-7 * (Math.sqrt(vv) + 1)) return {pts: [B], tEnd: unit(v), R: Infinity};
  const R = vv / den, C = [A[0] + nrm[0] * R, A[1] + nrm[1] * R], a0 = [A[0] - C[0], A[1] - C[1]], b0 = [B[0] - C[0], B[1] - C[1]];
  let th = Math.atan2(a0[0] * b0[1] - a0[1] * b0[0], dot2(a0, b0));
  if (R > 0 && th < 0) th += 2 * Math.PI; if (R < 0 && th > 0) th -= 2 * Math.PI;
  if (Math.abs(th) > 1.6 * Math.PI) return null;
  if (Math.abs(R * th) < 2.0) return {pts: [B], tEnd: unit(v), R: Math.abs(R)};          // a bend this short is just a point: sampling it would only add jitter
  const steps = Math.max(2, Math.ceil(Math.abs(R * th) / stepM)), pts = [];
  for (let k = 1; k < steps; k++) { const f = th * k / steps, c = Math.cos(f), s = Math.sin(f); pts.push([C[0] + a0[0] * c - a0[1] * s, C[1] + a0[0] * s + a0[1] * c]); }
  pts.push(B);
  const rl = Math.hypot(b0[0], b0[1]) || 1, tEnd = R > 0 ? [-b0[1] / rl, b0[0] / rl] : [b0[1] / rl, -b0[0] / rl];
  return {pts, tEnd, R: Math.abs(R)};
}

function biarc(P0, T0, P1, T1, stepM) {    // two arcs from P0 (leaving along T0) to P1 (arriving along T1) -> {pts, R} or null
  const v = [P1[0] - P0[0], P1[1] - P0[1]], vv = dot2(v, v), c = 1 - dot2(T0, T1);
  let d;
  if (c < 1e-9) { const vt = dot2(v, T1); if (Math.abs(vt) < 1e-9) return null; d = vv / (4 * vt); }
  else { const t = [T0[0] + T1[0], T0[1] + T1[1]], vtt = dot2(v, t); d = (-vtt + Math.sqrt(vtt * vtt + 2 * c * vv)) / (2 * c); }
  if (!(d > 0) || !isFinite(d)) return null;
  const J = [(P0[0] + P1[0] + d * (T0[0] - T1[0])) / 2, (P0[1] + P1[1] + d * (T0[1] - T1[1])) / 2];
  const a1 = arcFrom(P0, T0, J, stepM), a2 = arcFrom(P1, [-T1[0], -T1[1]], J, stepM);      // the second arc is traced backwards from P1
  if (!a1 || !a2) return null;
  return {pts: [...a1.pts, ...a2.pts.slice(0, -1).reverse(), P1], R: Math.min(a1.R, a2.R)};
}

// A curve that finishes straight: an arc off the previous direction, then a straight run to the node
function filletFrom(A, t0, P, t1, stepM) {
  const cr = t0[0] * t1[1] - t0[1] * t1[0], cphi = dot2(t0, t1);
  if (Math.abs(cr) < 1e-4 && cphi > 0) return {pts: [P], R: Infinity};
  const sgn = cr > 0 ? 1 : -1, om = 1 - cphi;
  if (om < 1e-9) return null;
  const R = -sgn * ((A[0] - P[0]) * t1[1] - (A[1] - P[1]) * t1[0]) / om;
  if (!(R > 0) || !isFinite(R)) return null;
  const phi = Math.atan2(Math.abs(cr), cphi), n0 = [-t0[1], t0[0]], sp = Math.sin(phi), cp = 1 - Math.cos(phi);
  const Q = [A[0] + R * (sp * t0[0] + sgn * cp * n0[0]), A[1] + R * (sp * t0[1] + sgn * cp * n0[1])];
  if ((P[0] - Q[0]) * t1[0] + (P[1] - Q[1]) * t1[1] < -0.5) return null;
  const a = arcFrom(A, t0, Q, stepM);
  return a ? {pts: [...a.pts, P], R: a.R} : null;
}

function buildCoords(ctrl, segs, tan, stepM = 5, tans = null) {
  const n = ctrl.length, cv = segFlags(segs, n).map(x => x === 2 ? 3 : x ? 2 : 0);
  const lat0 = ctrl[0][0], P = ctrl.map(p => toXY(p, lat0)), dirOf = (a, b) => unit([P[b][0] - P[a][0], P[b][1] - P[a][1]]);
  if (!cv.some(Boolean)) return {coords: ctrl.map(r6), idx: ctrl.map((_, i) => i), rad: cv.map(() => Infinity), tEnd: tans && tans[n - 1] ? unit(tans[n - 1]) : n > 1 ? dirOf(n - 2, n - 1) : null};
  // "follow" segments pass through every node: the tangent at a node bisects the two directions around it (ends extrapolate the bend)
  const bis = j => {
    if (j === 0) { if (tan && tan.start) return unit(tan.start); if (n < 3) return dirOf(0, 1); const a = dirOf(0, 1), b = dirOf(1, 2); return unit([1.5 * a[0] - 0.5 * b[0], 1.5 * a[1] - 0.5 * b[1]]); }
    if (j === n - 1) { if (tan && tan.end) return unit(tan.end); if (n < 3) return dirOf(n - 2, n - 1); const a = dirOf(n - 2, n - 1), b = dirOf(n - 3, n - 2); return unit([1.5 * a[0] - 0.5 * b[0], 1.5 * a[1] - 0.5 * b[1]]); }
    const a = dirOf(j - 1, j), b = dirOf(j, j + 1), m = [a[0] + b[0], a[1] + b[1]];
    return Math.hypot(...m) < 1e-6 ? b : unit(m);
  };

  const out = [ctrl[0]], idx = [0], rad = [];
  let carry = tan && tan.start ? unit(tan.start) : null;               // direction of travel leaving the current node
  for (let i = 0; i < n - 1; i++) {
    let R = Infinity;
    const mode = cv[i];
    if (mode) {
      let pts = null, tEnd = null;
      {
        // a node placed while drawing carries the direction it was left with (`tans`), so what comes after it never re-bends what is before
        const T = j => tans && tans[j] ? unit(tans[j]) : null;
        const t0 = T(i) || (i === 0 ? bis(0) : cv[i - 1] === 1 ? carry : cv[i - 1] === 0 ? dirOf(i - 1, i) : bis(i));
        const t1 = T(i + 1) || (i < n - 2 && cv[i + 1] === 0 ? dirOf(i + 1, i + 2) : bis(i + 1));
        let r = null;
        if (mode === 3 && T(i) && T(i + 1)) r = filletFrom(P[i], t0, P[i + 1], t1, stepM);
        if (!r && T(i) && T(i + 1)) { const a = arcFrom(P[i], t0, P[i + 1], stepM); if (a && dot2(a.tEnd, t1) > 0.9995) r = {pts: a.pts, R: a.R}; }      // a single circular arc
        if (!r && tan && tan.free && i === n - 2 && !T(i + 1)) { const a = arcFrom(P[i], t0, P[i + 1], stepM); if (a) r = {pts: a.pts, R: a.R, tEnd: a.tEnd}; }      // a loose end: one even curve from where it leaves to the end
        if (!r) r = biarc(P[i], t0, P[i + 1], t1, stepM);
        if (r) { pts = r.pts; tEnd = r.tEnd || t1; R = r.R; }
      }

      if (!pts) { pts = [P[i + 1]]; tEnd = dirOf(i, i + 1); R = Infinity; }                 // turn too tight to draw: straight
      { let last = P[i], end = P[i + 1];          // no sample within 2 m of the previous point or of the node: points that close only add jitter (and zigzag the parallel lanes)
        pts.slice(0, -1).forEach(q => { if (Math.hypot(q[0] - last[0], q[1] - last[1]) >= 2 && Math.hypot(q[0] - end[0], q[1] - end[1]) >= 2) { out.push(fromXY(q[0], q[1], lat0)); last = q; } }); }
      carry = tEnd;
    } else carry = dirOf(i, i + 1);

    rad.push(R);
    out.push(ctrl[i + 1]); idx.push(out.length - 1);
  }

  return {coords: out.map(r6), idx, rad, tEnd: tans && tans[n - 1] ? unit(tans[n - 1]) : carry};
}

// parallel copy, d metres to the left of travel (same maths as the server, so previews match what gets routed)
function offsetLine(pts, d) {          // d: metres (number) or one per vertex (array)
  if (!Array.isArray(d) && !d || pts.length < 2) return pts;
  const lat0 = pts[0][0], xy = pts.map(p => toXY(p, lat0)), nm = [];
  for (let i = 0; i < xy.length - 1; i++) { const u = unit([xy[i + 1][0] - xy[i][0], xy[i + 1][1] - xy[i][1]]); nm.push([-u[1], u[0]]); }
  return xy.map((p, i) => {
    let n = nm[Math.min(i, nm.length - 1)], m = 1;
    if (i > 0 && i < xy.length - 1) { const a = nm[i - 1], b = nm[i], s = [a[0] + b[0], a[1] + b[1]], l = Math.hypot(...s); if (l > 1e-6) { n = [s[0] / l, s[1] / l]; m = Math.min(2, 1 / Math.max(.5, dot2(n, a))); } else n = a; }
    const dd = Array.isArray(d) ? d[i] : d;
    return fromXY(p[0] + n[0] * dd * m, p[1] + n[1] * dd * m, lat0);
  });
}

// parallel tracks: lane 0 is the left-most; `anchor` says which lane is the line that was actually drawn
const anchorIdx = (k, anchor) => anchor === 'left' ? 0 : anchor === 'right' ? k - 1 : (k - 1) / 2;
const lanesOf = (coords, tracks, spacing, anchor, lo) => {
  if ((tracks || 1) <= 1) return [coords];
  let fr = null;                                    // lane_offsets {start, end}: lane distances that ease from one end's spacing to the other's
  if (lo && lo.start && lo.end && lo.start.length === tracks && lo.end.length === tracks) {
    const lat0 = coords[0][0], cum = [0]; for (let i = 1; i < coords.length; i++) { const a = toXY(coords[i - 1], lat0), b = toXY(coords[i], lat0); cum.push(cum[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1])); }
    fr = cum.map(c => c / (cum[cum.length - 1] || 1));
  }

  return Array.from({length: tracks}, (_, j) => {
    const ln = offsetLine(coords, fr ? fr.map(f => lo.start[j] + (lo.end[j] - lo.start[j]) * f) : (anchorIdx(tracks, anchor) - j) * (spacing || 4.5)).map(p => p.slice());
    if (lo && lo.start_pts && lo.start_pts[j]) ln[0] = lo.start_pts[j].slice();
    if (lo && lo.end_pts && lo.end_pts[j]) ln[ln.length - 1] = lo.end_pts[j].slice();
    return ln;
  });
};

// Lanes ending on existing parallel track take their distance from that track so they link up exactly
function nearestParallel(q, lat0, dir, tol, excl) {
  let best = null, bd = tol;
  const scan = pts => {
    for (let i = 0; i < pts.length - 1; i++) {
      const A = toXY(pts[i], lat0), B = toXY(pts[i + 1], lat0), dx = B[0] - A[0], dy = B[1] - A[1], L2 = dx * dx + dy * dy;
      if (!L2 || Math.abs(dot2(unit([dx, dy]), dir)) < 0.9) continue;
      const t = Math.max(0, Math.min(1, ((q[0] - A[0]) * dx + (q[1] - A[1]) * dy) / L2)), px = A[0] + dx * t, py = A[1] + dy * t, d = Math.hypot(q[0] - px, q[1] - py);
      if (d < bd) { bd = d; best = [px, py]; }
    }
  };

  for (const it of S.graphItems || []) scan(it.p);
  for (const e of S.editsView || []) if (e.op === 'add_track' && !(excl && excl.id && e.id === excl.id)) for (const ln of e._lanes) scan(ln);
  for (const b of S.blueprints || []) if (b !== excl && b.op === 'add_track') for (const ln of b._lanes) scan(ln);
  return best;
}

function nearestEndNode(q, lat0, dir, radius, excl) {       // an existing track END within radius of q that runs the same way
  let best = null, bd = radius;
  const scan = pts => {
    if (pts.length < 2) return;
    [[pts[0], pts[1]], [pts[pts.length - 1], pts[pts.length - 2]]].forEach(([e, nb]) => {
      const A = toXY(e, lat0), B = toXY(nb, lat0), d = Math.hypot(A[0] - q[0], A[1] - q[1]);
      if (d < bd && Math.abs(dot2(unit([B[0] - A[0], B[1] - A[1]]), dir)) > 0.9) { bd = d; best = A; }
    });
  };

  for (const it of S.graphItems || []) scan(it.p);
  for (const e of S.editsView || []) if (e.op === 'add_track' && !(excl && excl.id && e.id === excl.id)) for (const ln of e._lanes) scan(ln);
  for (const b of S.blueprints || []) if (b !== excl && b.op === 'add_track') for (const ln of b._lanes) scan(ln);
  return best;
}

function fitEnd(P, dir, k, sp, anchor, excl) {
  const lat0 = P[0], p = toXY(P, lat0), n = [-dir[1], dir[0]], a = anchorIdx(k, anchor), tol = Math.max(1.2, 0.5 * sp);
  const off = [], pts = [];
  for (let j = 0; j < k; j++) {
    const t = (a - j) * sp;
    if (!t) { off.push(0); pts.push(null); continue; }
    const q = [p[0] + n[0] * t, p[1] + n[1] * t];
    const nd = nearestEndNode(q, lat0, dir, Math.max(3, 0.7 * sp), excl);          // the lane lands exactly on the existing track's end
    if (nd) { off.push(Math.round(dot2([nd[0] - p[0], nd[1] - p[1]], n) * 100) / 100); pts.push(r6(fromXY(nd[0], nd[1], lat0))); continue; }
    const f = nearestParallel(q, lat0, dir, tol, excl);
    off.push(f ? Math.round(dot2([f[0] - p[0], f[1] - p[1]], n) * 100) / 100 : t); pts.push(null);
  }

  return {off, pts};
}

function fitLo(coords, k, sp, anchor, fitS, fitE, excl) {
  if (k <= 1 || coords.length < 2 || (!fitS && !fitE)) return null;
  const n = coords.length, lat0 = coords[0][0];
  const dirAt = (i, j) => { const a = toXY(coords[i], lat0), b = toXY(coords[j], lat0); return unit([b[0] - a[0], b[1] - a[1]]); };
  const ideal = Array.from({length: k}, (_, j) => (anchorIdx(k, anchor) - j) * sp);
  const start = fitS ? fitEnd(coords[0], dirAt(0, Math.min(n - 1, 2)), k, sp, anchor, excl) : null;
  const end = fitE ? fitEnd(coords[n - 1], dirAt(Math.max(0, n - 3), n - 1), k, sp, anchor, excl) : null;
  const lo = {start: (start || end).off, end: (end || start).off};
  if (start && start.pts.some(Boolean)) lo.start_pts = start.pts;
  if (end && end.pts.some(Boolean)) lo.end_pts = end.pts;
  const flat = lo.start.every((x, j) => Math.abs(x - ideal[j]) < 0.01) && lo.end.every((x, j) => Math.abs(x - ideal[j]) < 0.01);
  return flat && !lo.start_pts && !lo.end_pts ? null : lo;
}

// Nearest existing track within SNAP_PX (track ends win) -> {ll, dir, node} or null; Shift disables snapping
function snapInfo(ll, excludeId) {
  if (S.shift) return null;
  const lat0 = ll.lat, mpp = 156543.03392 * Math.cos(lat0 * Math.PI / 180) / Math.pow(2, map.getZoom());
  const rad = SNAP_PX * mpp, dLat = rad / M_LAT, dLon = dLat / Math.cos(lat0 * Math.PI / 180);
  const q = toXY([ll.lat, ll.lng], lat0);
  let best = null, bd = rad, nodeBest = null, nd = rad;
  const scan = pts => {
    const far = fromStart => { const a = fromStart ? pts[0] : pts[pts.length - 1]; let i = fromStart ? 1 : pts.length - 2;       // a vertex >= 12 m along, so one kinked end segment does not decide the direction
      while (i > 0 && i < pts.length - 1 && map.distance(a, pts[i]) < 12) i += fromStart ? 1 : -1; return pts[i]; };
    const ends = [[pts[0], far(true)], [pts[pts.length - 1], far(false)]];
    ends.forEach(([e, nb], k) => {
      const d = Math.hypot(...[toXY(e, lat0)[0] - q[0], toXY(e, lat0)[1] - q[1]]);
      if (d < nd) { nd = d; const A = toXY(e, lat0), B = toXY(nb, lat0); nodeBest = {ll: L.latLng(e[0], e[1]), dir: unit(k === 0 ? [B[0] - A[0], B[1] - A[1]] : [A[0] - B[0], A[1] - B[1]]), node: true}; }
    });

    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      if (Math.max(a[0], b[0]) < ll.lat - dLat || Math.min(a[0], b[0]) > ll.lat + dLat || Math.max(a[1], b[1]) < ll.lng - dLon || Math.min(a[1], b[1]) > ll.lng + dLon) continue;
      const A = toXY(a, lat0), B = toXY(b, lat0), dx = B[0] - A[0], dy = B[1] - A[1], L2 = dx * dx + dy * dy;
      const t = L2 ? Math.max(0, Math.min(1, ((q[0] - A[0]) * dx + (q[1] - A[1]) * dy) / L2)) : 0;
      const d = Math.hypot(q[0] - (A[0] + dx * t), q[1] - (A[1] + dy * t));
      if (d < bd) { bd = d; const c = fromXY(A[0] + dx * t, A[1] + dy * t, lat0); best = {ll: L.latLng(c[0], c[1]), dir: unit([dx, dy]), node: false}; }
    }
  };

  for (const it of S.graphItems || []) scan(it.p);
  for (const e of S.editsView || []) if (e.id !== excludeId && e.op === 'add_track') for (const ln of e._lanes) scan(ln);
  for (const bp of S.blueprints || []) if (bp.op === 'add_track') for (const ln of bp._lanes) scan(ln);
  return nodeBest || best;
}

// Lining-up guides: where no track is near enough to snap to, a node being drawn or dragged settles straight on from its track, on the
// line another track's loose end points along, or level with that end or any other node of a track laid here (square across from it); dashed lines show what it lines up with
const GUIDE_PX = 9, GUIDE_M = 150, GUIDE_TURN = 0.9;          // within this many pixels of the line, for ends this close by, level only with tracks running about the same way (the cosine between them)
S.guideLayer = L.layerGroup().addTo(map);
const endKey = p => p[0].toFixed(5) + ',' + p[1].toFixed(5);
function endDir(pts, last) {          // the way a track points out of its end, from a point at least 12 m back
  const n = pts.length, at = k => last ? pts[n - 1 - k] : pts[k]; let i = 1; while (i < n - 1 && map.distance(at(0), at(i)) < 12) i++;
  const a = toXY(at(i), at(0)[0]), b = toXY(at(0), at(0)[0]); return unit([b[0] - a[0], b[1] - a[1]]);
}

let graphEnds = {of: null, list: []};
function looseEnds(skip) {          // the track ends nothing goes on from -> [{p, dir}]; skip: a blueprint, or ids of built tracks, being moved
  if (graphEnds.of !== S.graphItems) {
    const n = new Map(), items = S.graphItems || []; items.forEach(({p}) => [p[0], p[p.length - 1]].forEach(e => n.set(endKey(e), (n.get(endKey(e)) || 0) + 1)));
    graphEnds = {of: S.graphItems, list: items.flatMap(({p}) => [false, true].filter(last => p.length > 1 && n.get(endKey(last ? p[p.length - 1] : p[0])) === 1).map(last => ({p: last ? p[p.length - 1] : p[0], dir: endDir(p, last)})))};
  }

  const drawn = [], add = (lanes, s, e) => lanes.forEach(ln => { if (ln.length > 1) drawn.push({p: ln[0], dir: endDir(ln, false), on: s}, {p: ln[ln.length - 1], dir: endDir(ln, true), on: e}); });
  for (const e of S.editsView || []) if (e.op === 'add_track' && !(skip instanceof Set && skip.has(e.id))) add(e._lanes, e.snap_s, e.snap_e);
  for (const bp of S.blueprints || []) if (bp.op === 'add_track' && bp !== skip) add(bp._lanes, bp.fitS, bp.fitE);
  const n = new Map(); drawn.forEach(e => n.set(endKey(e.p), (n.get(endKey(e.p)) || 0) + 1));
  const taken = new Set(graphEnds.list.map(e => endKey(e.p)));
  return [...graphEnds.list.filter(e => !n.has(endKey(e.p))), ...drawn.filter(e => !e.on && n.get(endKey(e.p)) === 1 && !taken.has(endKey(e.p)))];
}

// The nodes along the tracks laid or being laid here, near a spot q (in meters about lat0) -> [{p, t: which way the track runs there}]
function trackNodes(q, lat0, skip) {
  const out = [], add = (ctrl, lanes) => {
    for (const c of ctrl || []) {
      const p = toXY(c, lat0); if (Math.hypot(p[0] - q[0], p[1] - q[1]) > GUIDE_M) continue;
      let bd = Infinity, t = null;
      for (const ln of lanes) for (let i = 1; i < ln.length; i++) {
        const a = toXY(ln[i - 1], lat0), b = toXY(ln[i], lat0), v = [b[0] - a[0], b[1] - a[1]], l2 = v[0] * v[0] + v[1] * v[1]; if (!l2) continue;
        const s = Math.max(0, Math.min(1, ((p[0] - a[0]) * v[0] + (p[1] - a[1]) * v[1]) / l2)), d = Math.hypot(a[0] + v[0] * s - p[0], a[1] + v[1] * s - p[1]); if (d < bd) { bd = d; t = v; }
      }

      if (t) out.push({p, t: unit(t)});
    }
  };
  for (const e of S.editsView || []) if (e.op === 'add_track' && !(skip instanceof Set && skip.has(e.id))) add(e.ctrl, e._lanes);
  for (const bp of S.blueprints || []) if (bp.op === 'add_track' && bp !== skip) add(bp.ctrl, bp._lanes);
  return out;
}

// o: {ray: {a, t, both}, the line straight on from the track (both: either way along it); from: the node before it; skip} -> {ll, straight, level, lines} or null
function guideAt(ll, o) {
  if (!S.guides || map.getZoom() < GRAPH_MIN_ZOOM) return null;          // only while left Shift is held
  const lat0 = ll.lat, tol = GUIDE_PX * 156543.03392 * Math.cos(lat0 * Math.PI / 180) / Math.pow(2, map.getZoom()), q = toXY([ll.lat, ll.lng], lat0), view = map.getBounds();
  const from = o.from && toXY(o.from, lat0), sub = (a, b) => [a[0] - b[0], a[1] - b[1]], len = v => Math.hypot(v[0], v[1]);
  const ends = looseEnds(o.skip).filter(e => view.contains(e.p)).map(e => ({p: toXY(e.p, lat0), t: e.dir})).filter(e => len(sub(e.p, q)) < GUIDE_M && !(from && len(sub(e.p, from)) < 1));
  const head = o.ray ? o.ray.t : from && len(sub(q, from)) > tol ? unit(sub(q, from)) : null;
  const off = g => { const v = sub(q, g.p), s = dot2(v, g.t); return !g.both && s < tol ? Infinity : Math.abs(v[0] * g.t[1] - v[1] * g.t[0]); };
  const best = list => list.reduce((b, g) => { const d = off(g), by = d + tol * .5 * len(sub(q, g.p)) / GUIDE_M; return d < tol && (!b || by < b.by) ? {...g, d, by} : b; }, null);
  const own = o.ray && best([{p: toXY(o.ray.a, lat0), t: o.ray.t, both: o.ray.both, own: true}]);
  const along = own || best([...ends, ...(from && !o.ray ? ends.map(e => ({p: from, t: e.t, both: true})) : [])]);
  const level = best([...ends, ...trackNodes(q, lat0, o.skip).filter(e => !(from && len(sub(e.p, from)) < 1))].filter(e => !head || Math.abs(dot2(e.t, head)) > GUIDE_TURN).map(e => ({p: e.p, t: [-e.t[1], e.t[0]], both: true})).filter(g => len(sub(q, g.p)) > tol));
  const foot = g => { const s = dot2(sub(q, g.p), g.t); return [g.p[0] + g.t[0] * s, g.p[1] + g.t[1] * s]; };
  let use = [along, level].filter(Boolean), at = use.length ? foot(use[0]) : null; if (!at) return null;
  if (use.length === 2) {          // both: where the two lines cross, when that is right here
    const c = along.t[0] * level.t[1] - along.t[1] * level.t[0], v = sub(level.p, along.p), s = (v[0] * level.t[1] - v[1] * level.t[0]) / c, x = [along.p[0] + along.t[0] * s, along.p[1] + along.t[1] * s];
    if (Math.abs(c) > 0.3 && len(sub(x, q)) < tol * 2) at = x; else use = [use[0]];
  }

  const geo = p => fromXY(p[0], p[1], lat0), g = geo(at);
  return {ll: L.latLng(g[0], g[1]), straight: !!own, level: use.includes(level), lines: use.map(u => [geo(u.p), g])};
}

function showGuide(g) {
  S.guideLayer.clearLayers(); if (!g) return;
  g.lines.forEach(ln => L.polyline(ln, {renderer: draftRenderer, color: '#7c3aed', weight: 2, opacity: .85, dashArray: '5 5', interactive: false}).addTo(S.guideLayer));
  L.circleMarker(g.ll, {renderer: ringRenderer, radius: 5, color: '#7c3aed', weight: 2, fillOpacity: 0, interactive: false}).addTo(S.guideLayer);
}

// The guide for the next node of the track being drawn
function draftGuide(ll) {
  const n = S.draft.length, so = n ? straightOut(ll, true) : null;
  return guideAt(ll, {ray: so && so.d > 0 ? {a: S.draft[n - 1], t: so.t} : null, from: n ? S.draft[n - 1] : null});
}

// The guide for node i of a track while it is dragged: an end straight on from the rest of its track, any other node on the line between its neighbors
function nodeGuide(ll, i, {ctrl, segs, tan, off = [0, 0], skip}) {
  const n = ctrl.length, end = i === 0 || i === n - 1, lat0 = ctrl[0][0], put = p => [p[0] + off[0], p[1] + off[1]], neg = t => t ? [-t[0], -t[1]] : null;
  if (end && snapInfoExcl(ll, skip instanceof Set ? [...skip] : [], skip instanceof Set ? null : skip)) return null;          // it will snap onto track
  if (!end) { const a = toXY(ctrl[i - 1], lat0), b = toXY(ctrl[i + 1], lat0); return guideAt(ll, {ray: {a: put(ctrl[i - 1]), t: unit([b[0] - a[0], b[1] - a[1]]), both: true}, skip}); }
  const rest = i ? ctrl.slice(0, -1) : ctrl.slice(1).reverse(), kinds = i ? (segs || []).slice(0, -1) : (segs || []).slice(1).reverse(), start = i ? tan && tan.start : neg(tan && tan.end);
  const t = rest.length > 1 ? buildCoords(rest, kinds, {start, end: null, free: true}, 5).tEnd : start ? unit(start) : null, a = put(rest[rest.length - 1]);
  return guideAt(ll, {ray: t ? {a, t} : null, from: a, skip});
}

// Left Shift lines nodes up (the purple guides), right Shift keeps them from snapping onto track, Ctrl runs straight on
S.guides = false;
const modsOf = e => { S.lock = !!e.ctrlKey; if (e.code === 'ShiftLeft') S.guides = e.type === 'keydown'; else if (!e.shiftKey) S.guides = false; S.shift = !!e.shiftKey && !S.guides; };
const modKeys = e => {
  const was = S.guides; modsOf(e); if (typing(e)) S.guides = false;
  if (was !== S.guides && S.lastMouse && S.tool === 'draw' && !S.lastMouse.buttons) { const ll = map.mouseEventToLatLng(S.lastMouse); if (S.draft.length) previewDraft(ll); else showGuide(snapInfo(ll) ? null : draftGuide(ll)); }          // on or off at once, without moving the mouse
  else if (S.draft.length && draftCursor) renderDraft();
};
document.addEventListener('keydown', modKeys); document.addEventListener('keyup', modKeys);
window.addEventListener('blur', () => { S.lock = S.shift = S.guides = false; });
const dragDown = L.Draggable.prototype._onDown;          // Leaflet drags nothing while Shift is held: a node it may
L.Draggable.prototype._onDown = function (e) {
  if (!e.shiftKey || !this._element.classList.contains('leaflet-marker-icon')) return dragDown.call(this, e);
  Object.defineProperty(e, 'shiftKey', {value: false, configurable: true}); try { dragDown.call(this, e); } finally { delete e.shiftKey; }
};
map.on('mousemove', e => {
  if (e.originalEvent) modsOf(e.originalEvent);
  if (S.draft.length && S.tool === 'draw') previewDraft(e.latlng);
  if (S.tool === 'draw' && !S.draft.length && !e.originalEvent?.buttons) showGuide(snapInfo(e.latlng) ? null : draftGuide(e.latlng));
  if (S.tool === 'draw') { if (S.shift || (S.lock && S.draft.length)) { if (snapRing) { snapRing.remove(); snapRing = null; } } else showSnap(e.latlng); }
});

let snapRing = null;
function showSnap(ll) {          // a ring where the next click would attach
  const s = S.tool === 'erase' ? null : snapInfo(ll);
  if (!s) { if (snapRing) { snapRing.remove(); snapRing = null; } return; }
  if (!snapRing) snapRing = L.circleMarker(s.ll, {radius: s.node ? 9 : 6, color: '#7c3aed', weight: 3, fillOpacity: 0, interactive: false, renderer: ringRenderer}).addTo(map);
  else snapRing.setLatLng(s.ll).setRadius(s.node ? 9 : 6);
}

// Drawing new track (like NIMBY Rails): every click is a node and the track is one smooth spline through all of them, the cursor its next node
// Every node stays a handle while you draw: drag it, right-click deletes it, drag the dot in a segment's middle to add one. Left Ctrl: the next segment runs straight on.
S.draftSegs = []; S.draftSn = []; S.tan = {start: null, end: null};
const segType = straight => straight || S.drawMode === 0 ? 0 : 1;
// Left Ctrl: the next segment runs straight on along the track's heading; the cursor only sets the length
function straightOut(ll, free) {          // free: the plain foot of the cursor on that line; otherwise the length settles level with another track's end near it
  if (!S.draft.length || S.tool !== 'draw') return null;
  const pts = S.draft, lat0 = pts[0][0];
  let t = pts.length === 1 ? (S.tan.start ? unit(S.tan.start) : null) : buildCoords(pts, S.draftSegs, draftTan(pts), 5).tEnd;
  if (!t) return null;
  const a = toXY(pts[pts.length - 1], lat0), q = toXY([ll.lat, ll.lng], lat0);
  let d = dot2([q[0] - a[0], q[1] - a[1]], t);
  if (pts.length === 1 && d < 0) { t = [-t[0], -t[1]]; d = -d; }          // a start snapped onto a track can leave either way along it
  d = Math.max(d, 0); let level = null;
  if (!free) { const f = fromXY(a[0] + t[0] * d, a[1] + t[1] * d, lat0), g = d > 0 && guideAt(L.latLng(f[0], f[1]), {ray: {a: pts[pts.length - 1], t}, from: pts[pts.length - 1]}); if (g && g.level) { const p = toXY([g.ll.lat, g.ll.lng], lat0); d = dot2([p[0] - a[0], p[1] - a[1]], t); level = g; } }
  return {level, pt: fromXY(a[0] + t[0] * d, a[1] + t[1] * d, lat0), t, from: a, d, lat0};
}

function popDraft() {
  S.draft.pop(); S.draftSegs.length = Math.max(0, S.draft.length - 1); S.draftSn.pop();
  if (!S.draft.length) { S.tan.start = null; S.snapStart = false; }
}

function addDraft(ll, noSnap) {
  let straight = false;
  if (S.lock && S.draft.length) { const so = straightOut(ll); if (so) { ll = L.latLng(so.pt[0], so.pt[1]); straight = true; } }
  const sn = !straight && !noSnap && S.tool === 'draw' ? snapInfo(ll) : null;          // a node near track snaps onto it (the ring shows where); a snapped end connects
  if (sn) ll = sn.ll;
  else if (!straight && !noSnap && S.tool === 'draw') { const g = draftGuide(ll); if (g) { ll = g.ll; straight = g.straight; } }
  showGuide(null);
  if (!S.draft.length) {
    if (nselCount() || bpSelCount()) { nselClear(); drawEditHits(); }          // starting a new track lets go of the selected nodes
    S.tan.start = sn ? sn.dir : null; S.snapStart = !!sn; S.draftSn = [sn]; S.draftSegs = [];
    S.draft.push([ll.lat, ll.lng]); renderDraft(); return;
  }

  const last = S.draft[S.draft.length - 1];
  if (map.latLngToContainerPoint(last).distanceTo(map.latLngToContainerPoint(ll)) < 4) return;     // double-click's second click
  S.draftSegs.push(segType(straight)); S.draftSn.push(sn); S.draft.push([ll.lat, ll.lng]); renderDraft();
}

let draftCursor = null;
function previewDraft(ll) {
  S.curSnap = false; S.curSnapInfo = null; S.curGuide = null;
  if (S.tool === 'draw' && !S.shift && !S.lock) { const sn = snapInfo(ll); if (sn) { ll = sn.ll; S.curSnap = true; S.curSnapInfo = sn; } else if ((S.curGuide = draftGuide(ll))) ll = S.curGuide.ll; }
  draftCursor = [ll.lat, ll.lng]; renderDraft();
}

// end directions, along the way the new track runs: where an end snapped onto track it leaves along that track
function draftTan(pts, endDir) {
  const t = {start: null, end: null, free: !endDir}, n = pts.length;          // free: the end is on no track, so the last stretch is one even curve to it
  if (n < 2) return t;
  const lat0 = pts[0][0], along = (i, j) => { const a = toXY(pts[i], lat0), b = toXY(pts[j], lat0); return [b[0] - a[0], b[1] - a[1]]; };
  if (S.tan.start) t.start = orient(S.tan.start, along(0, 1));
  if (endDir) t.end = orient(endDir, along(n - 2, n - 1));
  return t;
}

const fmtLen = m => m >= 1000 ? (m / 1000).toFixed(2) + ' km' : Math.round(m) + ' m';
let _hd = false;
function renderDraft() {
  S.draftLayer.clearLayers(); $('#hudread').textContent = '';
  if (_hd !== !!S.draft.length) { _hd = !!S.draft.length; drawBpHandles(); }
  if (S._dnCount !== S.draft.length) drawDraftNodes();
  if (!S.draft.length) { showGuide(null); return; }
  const c = '#43c37a';
  let cur = draftCursor, straight = false, ray = null, noDir = false;
  if (cur && S.lock && S.tool === 'draw') { const so = straightOut(L.latLng(cur[0], cur[1])); if (so) { cur = so.pt; straight = true; ray = so; } else noDir = true; }
  const guide = !cur ? null : ray ? ray.level : S.shift ? null : S.curGuide; if (guide && guide.straight) straight = true;
  showGuide(guide);
  const pts = cur ? [...S.draft, cur] : S.draft, segs = cur ? [...S.draftSegs, segType(straight)] : S.draftSegs;
  const endSnap = cur ? (!straight && S.curSnap ? S.curSnapInfo : null) : S.draftSn[S.draftSn.length - 1];
  if (pts.length > 1) {
    const {coords, idx, rad} = buildCoords(pts, segs, draftTan(pts, endSnap && endSnap.dir), 5), k = S.tracks, lastStart = cur ? idx[pts.length - 2] : coords.length - 1;
    lanesOf(coords, k, S.spacing, S.anchor, fitLo(coords, k, S.spacing, S.anchor, S.snapStart, !!endSnap)).forEach(ln => {
      L.polyline(ln.slice(0, lastStart + 1), {renderer: draftRenderer, color: c, weight: k > 1 ? 3 : 4, interactive: false}).addTo(S.draftLayer);
      if (cur) L.polyline(ln.slice(lastStart), {renderer: draftRenderer, color: c, weight: k > 1 ? 3 : 4, opacity: .65, dashArray: '2 7', interactive: false}).addTo(S.draftLayer);
    });

    const lenOf = (a, b) => { let m = 0; for (let i = a; i < b; i++) m += map.distance(coords[i], coords[i + 1]); return m; };
    const seg = cur ? lenOf(lastStart, coords.length - 1) : 0, r = rad[rad.length - 1];
    $('#hudread').textContent = `${cur ? 'segment ' + fmtLen(seg) + (isFinite(r) ? ' · radius ' + fmtLen(r) : '') + (straight ? ' · straight' : '') + (guide && guide.level ? ' · level' : '') + ' · ' : ''}${pts.length - (cur ? 1 : 0)} nodes · total ${fmtLen(lenOf(0, coords.length - 1))}`;
  }

  if (ray) { const e = fromXY(ray.from[0] + ray.t[0] * (ray.d + 400), ray.from[1] + ray.t[1] * (ray.d + 400), ray.lat0); L.polyline([ray.pt, e], {renderer: draftRenderer, color: '#7c3aed', weight: 2, opacity: .7, dashArray: '2 6', interactive: false}).addTo(S.draftLayer); }
  if (noDir) $('#hudread').textContent = 'Ctrl: nothing to run straight out from yet (start on a track, or place a first segment)';
}

// the nodes of the track being drawn: drag to move (it snaps onto track), right-click to delete, drag a middle dot to add a node there
S.draftNodes = L.layerGroup().addTo(map);
function drawDraftNodes() {
  S.draftNodes.clearLayers(); S._dnCount = S.draft.length;
  if (S.tool !== 'draw' || !S.draft.length) return;
  const n = S.draft.length, {coords, idx} = n > 1 ? buildCoords(S.draft, S.draftSegs, draftTan(S.draft, null), 5) : {coords: S.draft, idx: [0]};
  const moved = () => { renderDraft(); };
  S.draft.forEach((p, k) => {
    const m = L.marker(p, {icon: bpHandleIcon('node add'), draggable: true, keyboard: false, zIndexOffset: 950, title: 'Drag to move · right-click to delete'}).addTo(S.draftNodes);
    m.on('drag', ev => {
      let ll = ev.target.getLatLng();
      const sn = S.shift ? null : snapInfo(ll), g = sn ? null : nodeGuide(ll, k, {ctrl: S.draft, segs: S.draftSegs, tan: S.tan}); if (sn || g) ll = (sn || g).ll;
      S.draft[k] = [ll.lat, ll.lng]; S.draftSn[k] = sn || null;
      if (k === 0) { S.tan.start = sn ? sn.dir : null; S.snapStart = !!sn; }
      moved(); showGuide(g);
    });

    m.on('dragend', () => { showGuide(null); drawDraftNodes(); });
    m.on('contextmenu', ev => {
      L.DomEvent.stop(ev);
      S.draft.splice(k, 1); S.draftSn.splice(k, 1); S.draftSegs.splice(Math.min(k, S.draftSegs.length - 1), 1);
      if (k === 0) { const s = S.draftSn[0]; S.tan.start = s ? s.dir : null; S.snapStart = !!s; }
      drawDraftNodes(); renderDraft();
    });
  });

  for (let k = 0; k + 1 < n; k++) {                   // a dot in the middle of each segment: drag it to add a node there
    const mid = coords[(idx[k] + idx[k + 1]) >> 1];
    const m = L.marker(mid, {icon: bpHandleIcon('mid t' + (S.draftSegs[k] || 0)), draggable: true, keyboard: false, zIndexOffset: 940, title: 'Drag to add a node here'}).addTo(S.draftNodes);
    m.on('dragstart', () => { S.draft.splice(k + 1, 0, mid.slice()); S.draftSn.splice(k + 1, 0, null); S.draftSegs.splice(k, 0, S.draftSegs[k]); S._dnCount = S.draft.length; });
    m.on('drag', ev => { const ll = ev.target.getLatLng(); S.draft[k + 1] = [ll.lat, ll.lng]; moved(); });
    m.on('dragend', () => drawDraftNodes());
  }
}

// Blueprints (like NIMBY Rails): what you draw stays a ghost until you press Build. Esc / right-click / double-click just stop drawing.
S.blueprints = [];
function stopDraft() {
  draftCursor = null;
  if (S.draft.length >= 2 && S.tool === 'draw') {
    const n = S.draft.length, end = S.draftSn[n - 1], tan = draftTan(S.draft, end && end.dir);
    S.endSnap = !!end;
    if (!end) tan.end = buildCoords(S.draft, S.draftSegs.slice(0, n - 1), tan, 5).tEnd;          // a loose end keeps the direction its curve arrives in, so the track rebuilds as drawn
    addBlueprint({op: 'add_track', scope: S.mapName, ctrl: S.draft.slice(), segs: S.draftSegs.slice(0, n - 1), tan,
                  tracks: S.tracks, spacing: S.spacing, anchor: S.anchor, name: '', fitS: !!S.snapStart, fitE: !!end});
    S.freshBp = S.blueprints[S.blueprints.length - 1];
  }

  S.draft = []; S.draftSegs = []; S.draftSn = []; S.tan = {start: null, end: null}; S.snapStart = false; renderDraft();
}

S.bpHist = [];
const bpSnap = () => JSON.stringify(S.blueprints.map(b => ({op: b.op, scope: b.scope, ctrl: b.ctrl, segs: b.segs, tan: b.tan, tracks: b.tracks, spacing: b.spacing, anchor: b.anchor, name: b.name, fitS: b.fitS, fitE: b.fitE, lo: b.lo})));
function bpPush(keepFresh) { if (keepFresh !== true) S.freshBp = null; S.bpHist.push(bpSnap()); if (S.bpHist.length > 200) S.bpHist.shift(); }
function bpUndo() {                                 // Ctrl+Z on blueprints: undoes adding, moving, inserting, deleting nodes and segment-type changes
  const f = S.freshBp;                              // a line you just finished drawing comes apart one segment at a time
  if (f && S.blueprints.includes(f) && f.ctrl.length > 2) {
    f.ctrl.pop(); f.segs.pop(); if (f.tan) f.tan.end = null; f.fitE = false; bpRebuild(f); renderBlueprints(); return true;
  }

  S.bpSel.clear(); const now = bpSnap(); let h; do { h = S.bpHist.pop(); } while (h === now);          // one that changed nothing (a node picked up and put back) is passed over
  if (!h) return false;
  S.blueprints = JSON.parse(h); S.blueprints.forEach(bpShape); renderBlueprints(); return true;
}

function addBlueprint(bp) {
  bpPush(true); S.freshBp = null; S.lastEditAct = 'bp';
  const {coords} = buildCoords(bp.ctrl, bp.segs, bp.tan, 5);
  bp.coords = coords; bp.lo = bp.op === 'add_track' ? fitLo(coords, bp.tracks, bp.spacing, bp.anchor, bp.fitS, bp.fitE, bp) : null;
  bp._lanes = bp.op === 'add_track' ? lanesOf(coords, bp.tracks, bp.spacing, bp.anchor, bp.lo) : [coords];
  S.blueprints.push(bp); renderBlueprints();
}

S.bpLayer = L.layerGroup().addTo(map);
function renderBlueprints() {
  S.bpLayer.clearLayers();
  for (const bp of S.blueprints) {
    const c = bp.op === 'remove_track' ? '#ff5d5d' : '#43c37a';
    bp._line = bp._lanes.map(ln => L.polyline(ln, {renderer: draftRenderer, color: c, weight: bp._lanes.length > 1 ? 3 : 4, opacity: .75, dashArray: '8 6', interactive: false}).addTo(S.bpLayer));
    [bp.ctrl[0], bp.ctrl[bp.ctrl.length - 1]].forEach(p => L.circleMarker(p, {renderer: draftRenderer, radius: 3.5, color: c, fillColor: '#fff', fillOpacity: 1, weight: 2, interactive: false}).addTo(S.bpLayer));
  }

  drawBpHandles();
  const n = S.blueprints.length;
  $('#bpbar').hidden = !n;
  $('#bpcount').textContent = `${n} blueprint${n === 1 ? '' : 's'}`;
}

// Editing blueprints: click nodes to highlight them (Shift adds, a dragged box takes all inside), drag them, drag segment midpoints to insert, Shift+click a midpoint to change its type.
// Delete or right-click takes the highlighted nodes out with the segments that meet there, as on built track; Alt+click takes out only the node
const bpSelCount = () => { let n = 0; S.bpSel.forEach((v, bp) => { if (S.blueprints.includes(bp)) n += v.size; else S.bpSel.delete(bp); }); return n; };
function bpDelete(sel) {          // sel: blueprint -> its nodes to go
  bpPush(); S.lastEditAct = 'bp';
  S.blueprints = S.blueprints.flatMap(bp => {
    const set = sel.get(bp); if (!set || !set.size) return [bp];
    return piecesAfterDelete({ctrl: bp.ctrl, segs: bp.segs, tan: bp.tan, tans: null, junctions: new Set(), snap_s: !!bp.fitS, snap_e: !!bp.fitE}, set)
      .map(x => { const b = {...bp, ctrl: x.ctrl, segs: x.segs, tan: x.tan || {start: null, end: null}, fitS: x.snap_s, fitE: x.snap_e}; bpRebuild(b); return b; });
  });
  S.bpSel.clear(); renderBlueprints(); drawSelHighlight();
}

S.bpHandles = L.layerGroup().addTo(map); S.bpSel = new Map();
function bpShape(bp) {                              // a blueprint put back by undo: drawn with the lane offsets it had, as fitting it again would need its neighbors, not all back yet
  bp.coords = buildCoords(bp.ctrl, bp.segs, bp.tan, 5).coords;
  bp._lanes = bp.op === 'add_track' ? lanesOf(bp.coords, bp.tracks, bp.spacing, bp.anchor, bp.lo) : [bp.coords];
}

function bpRebuild(bp) {
  const {coords} = buildCoords(bp.ctrl, bp.segs, bp.tan, 5);
  bp.coords = coords; bp.lo = bp.op === 'add_track' ? fitLo(coords, bp.tracks, bp.spacing, bp.anchor, bp.fitS, bp.fitE, bp) : null;
  bp._lanes = bp.op === 'add_track' ? lanesOf(coords, bp.tracks, bp.spacing, bp.anchor, bp.lo) : [coords];
}

function bpTan(bp, i, snap) {                       // end tangents follow the track an end snaps onto
  const n = bp.ctrl.length, key = i === 0 ? 'start' : 'end';
  bp.tan = bp.tan || {start: null, end: null};
  if (snap && snap.dir) { const a = i === 0 ? 0 : n - 2, b = i === 0 ? 1 : n - 1, A = toXY(bp.ctrl[a], bp.ctrl[0][0]), B = toXY(bp.ctrl[b], bp.ctrl[0][0]); bp.tan[key] = orient(snap.dir, [B[0] - A[0], B[1] - A[1]]); }
  else bp.tan[key] = null;
}

function bpHandleIcon(cls) { return L.divIcon({className: 'bph ' + cls, iconSize: [14, 14], iconAnchor: [7, 7]}); }
function drawBpHandles() {
  S.bpHandles.clearLayers();
  if (S.tool === 'trace' || S.tool === 'parallel' || S.draft.length || S.par) return;
  for (const bp of S.blueprints) {
    const col = bp.op === 'remove_track' ? 'rm' : 'add';
    bp.ctrl.forEach((p, i) => {
      const m = L.marker(p, {icon: bpHandleIcon('node ' + col + (S.bpSel.get(bp)?.has(i) ? ' selx' : '')), draggable: true, keyboard: false, zIndexOffset: 900, title: 'Drag to move · click to select · right-click to delete'}).addTo(S.bpHandles);
      m.on('dragstart', bpPush);
      m.on('drag', e => {
        const ll = e.target.getLatLng(), sn = !S.shift && bp.op === 'add_track' && (i === 0 || i === bp.ctrl.length - 1) ? snapInfoExcl(ll, [], bp) : null;
        const g = sn || bp.op !== 'add_track' ? null : nodeGuide(ll, i, {...bp, skip: bp}), to = sn || g ? (sn || g).ll : ll; showGuide(g);
        bp.ctrl[i] = [to.lat, to.lng];
        bpRebuild(bp); renderBlueprintLines(bp);
      });

      m.on('dragend', e => {
        const ll = e.target.getLatLng(), end = i === 0 || i === bp.ctrl.length - 1, sn = !S.shift && end && bp.op === 'add_track' ? snapInfoExcl(ll, [], bp) : null;
        showGuide(null); if (sn) bp.ctrl[i] = [sn.ll.lat, sn.ll.lng];          // (a guide has already put it in line)
        if (end) { bpTan(bp, i, sn); if (bp.op === 'add_track') { if (i === 0) bp.fitS = !!sn; else bp.fitE = !!sn; } }
        bpRebuild(bp); renderBlueprints();
      });

      m.on('click', e => {
        L.DomEvent.stop(e); S.edHitAt = Date.now(); const o = e.originalEvent;
        if (o.altKey) {          // only the node: its two segments become one
          if (bp.ctrl.length <= 2) return; bpPush(); S.bpSel.clear();
          bp.ctrl.splice(i, 1); bp.segs.splice(Math.min(i, bp.segs.length - 1), 1);
          if (i === 0 && bp.tan) bp.tan.start = null; if (i === bp.ctrl.length && bp.tan) bp.tan.end = null;
          bpRebuild(bp); renderBlueprints(); return;
        }

        if (!o.shiftKey && nselCount()) { nselClear(); drawEditHits(); } if (!o.shiftKey) S.bpSel.clear();
        const set = S.bpSel.get(bp) || new Set(); set.has(i) ? set.delete(i) : set.add(i); S.bpSel.set(bp, set); drawBpHandles(); drawSelHighlight();
      });

      m.on('contextmenu', e => { L.DomEvent.stop(e); if (S.bpSel.get(bp)?.has(i) && bpSelCount() > 1) deleteSelectedNodes(); else bpDelete(new Map([[bp, new Set([i])]])); });
    });

    bp.ctrl.slice(1).forEach((p, k) => {
      const a = bp.ctrl[k], mid = [(a[0] + p[0]) / 2, (a[1] + p[1]) / 2], type = bp.segs[k] || 0;
      if (bp.op !== 'add_track' && false) return;
      const m = L.marker(mid, {icon: bpHandleIcon('mid t' + type), draggable: true, keyboard: false, zIndexOffset: 800, title: 'Drag to add a node here · Shift+click: ' + (type ? 'make this segment straight' : 'make this segment part of the curve')}).addTo(S.bpHandles);
      m.on('click', e => {
        if (!(e.originalEvent && e.originalEvent.shiftKey)) return;
        bpPush(); bp.segs[k] = type ? 0 : 1; if (bp.op !== 'add_track') bp.segs[k] = 0; bpRebuild(bp); renderBlueprints();
      });

      m.on('dragstart', () => { bpPush(); S.bpSel.clear(); bp.ctrl.splice(k + 1, 0, mid); bp.segs.splice(k, 0, bp.segs[k] || 0); });
      m.on('drag', e => { const ll = e.target.getLatLng(); bp.ctrl[k + 1] = [ll.lat, ll.lng]; bpRebuild(bp); renderBlueprintLines(bp); });
      m.on('dragend', () => { bpRebuild(bp); renderBlueprints(); });
    });
  }
}

function renderBlueprintLines(bp) {                 // cheap redraw while dragging: just this blueprint's ghost line
  if (bp._line) bp._line.forEach(l => S.bpLayer.removeLayer(l));
  const c = bp.op === 'remove_track' ? '#ff5d5d' : '#43c37a';
  bp._line = bp._lanes.map(ln => L.polyline(ln, {renderer: draftRenderer, color: c, weight: 4, opacity: .75, dashArray: '8 6', interactive: false}).addTo(S.bpLayer));
}

async function buildBlueprints() {
  if (S.par) parAdd();
  if (S.draft.length) stopDraft();
  if (!S.blueprints.length) return;
  const edits = S.blueprints.map(bp => {
    const curved = bp.segs.some(Boolean), b = {op: bp.op, scope: bp.scope, name: bp.name, coords: bp.coords, ctrl: bp.ctrl, segs: bp.segs, curve: curved};          // every node is kept, to edit later
    if (curved && bp.tan && (bp.tan.start || bp.tan.end)) b.tan = bp.tan;
    if (bp.op === 'add_track') { b.snap_s = !!bp.fitS; b.snap_e = !!bp.fitE; }              // only an end the cursor snapped onto track connects
    if (bp.op === 'add_track' && bp.tracks > 1) { b.tracks = bp.tracks; b.spacing = bp.spacing; b.anchor = bp.anchor; if (bp.lo) b.lane_offsets = bp.lo; }
    return b;
  });

  $('#bpbuild').disabled = true;
  try {
    const r = await api('/api/edits/batch', {method: 'POST', body: {edits}});
    S.blueprints = []; S.bpHist = []; renderBlueprints();
    const bad = r.health.filter(h => !h.ok);
    $('#routeinfo').innerHTML = `<div class="good">Built ${edits.length} segment${edits.length === 1 ? '' : 's'}.</div>` +
      (bad.length ? `<div class="warn">${bad.length} ${bad.length === 1 ? 'has' : 'have'} a free end (not connected to any track yet, or nothing to remove there).</div>` : '');
  } catch (e) { $('#routeinfo').innerHTML = `<div class="bad">Build failed: ${esc(e.message)}</div>`; }

  $('#bpbuild').disabled = false;
  afterEditChange();
}

function clearBlueprints() { S.par = null; if (S.tool === 'parallel') renderPar(); S.draft = []; S.draftSegs = []; S.draftSn = []; S.tan = {start: null, end: null}; draftCursor = null; S.draftLayer.clearLayers(); S.blueprints = []; S.bpHist = []; renderDraft(); renderBlueprints(); }
$('#bpbuild').onclick = buildBlueprints; $('#bpclear').onclick = clearBlueprints;
L.DomEvent.disableClickPropagation($('#bpbar'));
window.addEventListener('beforeunload', e => { if (S.blueprints.length) { e.preventDefault(); e.returnValue = ''; } });

// Parallel track beside an existing track: pick it, set distance / side / count, add as a blueprint
S.par = null; S.parOpt = {d: 4.5, n: 1, side: 1};
S.parLayer = L.layerGroup().addTo(map);
const pathCum = pts => { const c = [0]; for (let i = 0; i < pts.length - 1; i++) c.push(c[i] + map.distance(pts[i], pts[i + 1])); return c; };
function pointAtS(pts, cum, s) {
  if (s <= 0) return pts[0]; if (s >= cum[cum.length - 1]) return pts[pts.length - 1];
  let i = 0; while (cum[i + 1] < s) i++;
  const t = (s - cum[i]) / ((cum[i + 1] - cum[i]) || 1);
  return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t];
}

function subPath(pts, cum, s0, s1) { const out = [pointAtS(pts, cum, s0)]; pts.forEach((p, i) => { if (cum[i] > s0 && cum[i] < s1) out.push(p); }); out.push(pointAtS(pts, cum, s1)); return out; }
function projectS(pts, cum, ll) {              // arc-length position of the point on the path nearest to ll
  const lat0 = ll.lat, q = toXY([ll.lat, ll.lng], lat0); let best = [Infinity, 0];
  for (let i = 0; i < pts.length - 1; i++) {
    const A = toXY(pts[i], lat0), B = toXY(pts[i + 1], lat0), dx = B[0] - A[0], dy = B[1] - A[1], L2 = dx * dx + dy * dy;
    const t = L2 ? Math.max(0, Math.min(1, ((q[0] - A[0]) * dx + (q[1] - A[1]) * dy) / L2)) : 0;
    const d = Math.hypot(q[0] - A[0] - dx * t, q[1] - A[1] - dy * t);
    if (d < best[0]) best = [d, cum[i] + (cum[i + 1] - cum[i]) * t];
  }

  return best[1];
}

function densifyPath(pts, step) {
  const out = [pts[0]];
  for (let i = 0; i < pts.length - 1; i++) { const n = Math.max(1, Math.ceil(map.distance(pts[i], pts[i + 1]) / step)); for (let k = 1; k <= n; k++) out.push([pts[i][0] + (pts[i + 1][0] - pts[i][0]) * k / n, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * k / n]); }
  return out;
}

function simplifyXY(pts, tol) {                // Douglas-Peucker in metres
  if (pts.length < 3) return pts;
  const lat0 = pts[0][0], xy = pts.map(p => toXY(p, lat0)), keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); let dm = 0, im = -1;
    const dx = xy[b][0] - xy[a][0], dy = xy[b][1] - xy[a][1], L = Math.hypot(dx, dy) || 1;
    for (let i = a + 1; i < b; i++) { const d = Math.abs((xy[i][0] - xy[a][0]) * dy - (xy[i][1] - xy[a][1]) * dx) / L; if (d > dm) { dm = d; im = i; } }
    if (dm > tol && im > 0) { keep[im] = 1; stack.push([a, im], [im, b]); }
  }

  return pts.filter((_, i) => keep[i]);
}

// the new track(s): floating parallel lines at distance k·d (k = 1..n) on the chosen side; they are not connected to anything
function parallelLines(par, o) {
  const cum = par.cum, sub = subPath(par.pts, cum, par.s0, par.s1), dense = densifyPath(sub, 5);
  const lines = [];
  for (let k = 1; k <= o.n; k++) lines.push(simplifyXY(offsetLine(dense, o.side * k * o.d), 0.08));
  return lines;
}

function removeParallelAt(ll) {                  // the pending parallel preview or a parallel blueprint under the click
  const lat0 = ll.lat, mpp = 156543.03392 * Math.cos(lat0 * Math.PI / 180) / Math.pow(2, map.getZoom()), rad = SNAP_PX * mpp, q = toXY([ll.lat, ll.lng], lat0);
  const near = pts => { for (let i = 0; i < pts.length - 1; i++) {
    const A = toXY(pts[i], lat0), B = toXY(pts[i + 1], lat0), dx = B[0] - A[0], dy = B[1] - A[1], L2 = dx * dx + dy * dy;
    const t = L2 ? Math.max(0, Math.min(1, ((q[0] - A[0]) * dx + (q[1] - A[1]) * dy) / L2)) : 0;
    if (Math.hypot(q[0] - A[0] - dx * t, q[1] - A[1] - dy * t) < rad) return true; } return false; };
  if (S.par && parallelLines(S.par, S.parOpt).some(near)) { S.par = null; renderPar(); return true; }
  const bp = S.blueprints.find(b => b.op === 'add_track' && b._lanes.some(near));
  if (bp) { bpPush(); S.blueprints.splice(S.blueprints.indexOf(bp), 1); renderBlueprints(); return true; }
  return false;
}

function hitTrack(ll) {                         // the whole track (edge / custom track / blueprint) under the cursor, or null
  const lat0 = ll.lat, mpp = 156543.03392 * Math.cos(lat0 * Math.PI / 180) / Math.pow(2, map.getZoom()), rad = SNAP_PX * 1.3 * mpp, q = toXY([ll.lat, ll.lng], lat0);
  let best = null, bd = rad;
  const scan = pts => {
    for (let i = 0; i < pts.length - 1; i++) {
      const A = toXY(pts[i], lat0), B = toXY(pts[i + 1], lat0), dx = B[0] - A[0], dy = B[1] - A[1], L2 = dx * dx + dy * dy;
      const t = L2 ? Math.max(0, Math.min(1, ((q[0] - A[0]) * dx + (q[1] - A[1]) * dy) / L2)) : 0;
      const d = Math.hypot(q[0] - A[0] - dx * t, q[1] - A[1] - dy * t);
      if (d < bd) { bd = d; best = pts; }
    }
  };

  for (const it of S.graphItems || []) scan(it.p);
  for (const e of S.editsView || []) if (e.op === 'add_track') e._lanes.forEach(scan);
  for (const bp of S.blueprints) if (bp.op === 'add_track') bp._lanes.forEach(scan);
  return best;
}

function parSelect(pts, extend) {
  if (S.par && !extend) parAdd();                   // selecting another track keeps the previous parallel(s) as blueprints
  pts = pts.map(p => p.slice());
  if (extend && S.par) {                         // join an adjoining track onto the selection
    const cur = S.par.pts, near = (a, b) => map.distance(a, b) < 3, e0 = cur[0], e1 = cur[cur.length - 1], f0 = pts[0], f1 = pts[pts.length - 1];
    let joined = null;
    if (near(e1, f0)) joined = [...cur, ...pts.slice(1)];
    else if (near(e1, f1)) joined = [...cur, ...pts.slice(0, -1).reverse()];
    else if (near(e0, f1)) joined = [...pts, ...cur.slice(1)];
    else if (near(e0, f0)) joined = [...pts.slice().reverse(), ...cur.slice(1)];
    if (!joined) { $('#parhint').textContent = 'That track is not connected to the selection end.'; return; }
    pts = joined;
  }

  const cum = pathCum(pts); S.par = {pts, cum, s0: 0, s1: cum[cum.length - 1]}; renderPar();
}

function renderPar() {
  S.parLayer.clearLayers();
  const hasSel = !!S.par; $('#paradd').disabled = !hasSel;
  $('#parhint').textContent = hasSel ? `${fmtLen(S.par.s1 - S.par.s0)} selected · drag the end handles to trim · Shift+click an adjoining track to extend, or a parallel line to remove it · F flips side · it is kept as a blueprint when you press Enter/Esc, pick another track or switch tool` : 'Click a track to select it';
  if (!hasSel) return;
  const p = S.par, o = S.parOpt, sel = subPath(p.pts, p.cum, p.s0, p.s1);
  L.polyline(sel, {renderer: draftRenderer, color: '#ffd23f', weight: 9, opacity: .8, interactive: false}).addTo(S.parLayer);
  parallelLines(p, o).forEach(ln => L.polyline(ln, {renderer: draftRenderer, color: '#43c37a', weight: 4, opacity: .85, dashArray: '8 6', interactive: false}).addTo(S.parLayer));
  [['s0', 0], ['s1', 1]].forEach(([k]) => {
    const m = L.marker(pointAtS(p.pts, p.cum, p[k]), {draggable: true, zIndexOffset: 900, icon: L.divIcon({className: 'vx end', iconSize: [16, 16]})}).addTo(S.parLayer);
    m.on('drag', ev => {
      const s = projectS(p.pts, p.cum, ev.latlng);
      p[k] = k === 's0' ? Math.min(s, p.s1 - 10) : Math.max(s, p.s0 + 10);
      const at = pointAtS(p.pts, p.cum, p[k]); m.setLatLng(at);
      S.parLayer.eachLayer(l => { if (!(l instanceof L.Marker)) S.parLayer.removeLayer(l); });
      const sel2 = subPath(p.pts, p.cum, p.s0, p.s1);
      L.polyline(sel2, {renderer: draftRenderer, color: '#ffd23f', weight: 9, opacity: .8, interactive: false}).addTo(S.parLayer);
      parallelLines(p, o).forEach(ln => L.polyline(ln, {renderer: draftRenderer, color: '#43c37a', weight: 4, opacity: .85, dashArray: '8 6', interactive: false}).addTo(S.parLayer));
    });

    m.on('dragend', renderPar);
  });
}

function parAdd() {
  if (!S.par) return;
  const lines = parallelLines(S.par, S.parOpt);
  lines.forEach(ln => addBlueprint({op: 'add_track', scope: S.mapName, ctrl: ln, segs: ln.slice(1).map(() => 0), tan: null, tracks: 1, spacing: 4.5, anchor: 'center', name: 'parallel'}));
  S.par = null; renderPar();
  $('#routeinfo').innerHTML = `<div class="good">Added ${lines.length} floating parallel blueprint${lines.length === 1 ? '' : 's'} (not connected to the original). Press Build, then connect the ends with Draw or Connect.</div>`;
}

function syncPar() {
  const o = S.parOpt; $('#pardist').value = o.d;
  trackShow($('#partracks'), o.n);
  $('#parflip').textContent = o.side > 0 ? '⇄ Left' : '⇄ Right';
}

$('#pardist').onchange = e => { S.parOpt.d = Math.max(2, Math.min(60, +e.target.value || 4.5)); syncPar(); renderPar(); };
trackPick($('#partracks'), n => { S.parOpt.n = n; syncPar(); renderPar(); });
const parFlip = () => { S.parOpt.side *= -1; syncPar(); renderPar(); };
$('#parflip').onclick = parFlip; $('#paradd').onclick = parAdd;
L.DomEvent.disableClickPropagation($('#parhud')); L.DomEvent.disableClickPropagation($('#trailhud')); L.DomEvent.disableScrollPropagation($('#parhud'));
syncPar();
map.on('mousemove', e => {
  if (S.tool !== 'parallel') return;
  const h = hitTrack(e.latlng);
  S.parHover && S.parLayer.removeLayer(S.parHover); S.parHover = null;
  if (h) S.parHover = L.polyline(h, {renderer: draftRenderer, color: '#ffd23f', weight: 7, opacity: .45, interactive: false}).addTo(S.parLayer);
});

map.on('dblclick', () => { if (S.tool === 'draw' || S.tool === 'erase') { popDraft(); stopDraft(); } });
async function afterEditChange() {
  S.editVer = (S.editVer ?? 0) + 1; clearLegCache(); refreshGraph(true); refreshEdits(); scheduleRoute(0);       // the map updates first; the bookkeeping follows in the background
  updateDirty(); loadEdits();
}

// Editing custom tracks
S.editsView = []; S.ed = null; S.graphItems = [];
map.createPane('editPane').style.zIndex = 440;
map.createPane('draftPane').style.zIndex = 480;
const draftRenderer = L.svg({pane: 'draftPane'});
const editRenderer = L.svg({pane: 'editPane'});
S.edLayer = L.layerGroup().addTo(map); S.edLines = L.layerGroup().addTo(map); S.edHandles = L.layerGroup().addTo(map);
const EDCOL = {add_track: '#12a150', remove_track: '#e5484d'};
let edViewSeq = 0;
async function refreshEdits() {
  if (S.tool === 'trace') { S.editsView = []; drawEditHits(); return; }
  if (map.getZoom() < GRAPH_MIN_ZOOM) { S.editsView = []; drawEditHits(); return; }
  const b = map.getBounds().pad(0.3), seq = ++edViewSeq;
  const list = await api('/api/edits/view?' + q({map: S.mapName, bbox: [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()].join(',')}));
  if (seq !== edViewSeq) return;
  for (const e of list) e._lanes = lanesOf(e.coords, e.tracks, e.spacing, e.anchor, e.lane_offsets);
  S.editsView = withCuts(list); drawEditHits();
}

const NODE_MIN_ZOOM = 14, NODE_CAP = 2000;
function drawEditHits() {
  S.edLayer.clearLayers();
  if (!showsNodes()) { drawSelLayer.clearLayers(); return; }
  const pick = nodeTool(), drag = pick || S.tool === 'draw', view = map.getBounds().pad(0.2); let shown = 0;
  for (const e of S.editsView) {
    if (e.op === 'remove_track' || (S.ed && S.ed.id === e.id)) continue;          // erased segments are restored with the Restore tool, not edited
    const multi = (e.tracks || 1) > 1 && e.op === 'add_track';
    if (pick) {
      const hover = L.polyline(e.coords, {color: '#ffd23f', weight: 7 + 4 * multi, opacity: 0, renderer: editRenderer, interactive: false}).addTo(S.edLayer);
      (multi ? e._lanes : [e.coords]).forEach((ln, j) => {
        const hit = L.polyline(ln, {weight: multi ? 10 : 18, opacity: 0, renderer: editRenderer, bubblingMouseEvents: true, className: 'edit-hit'}).addTo(S.edLayer);
        hit.on('mouseover', () => hover.setStyle({opacity: .85})); hit.on('mouseout', () => hover.setStyle({opacity: 0}));
        hit.on('click', ev => { L.DomEvent.stopPropagation(ev); S.edHitAt = Date.now(); if (!ev.originalEvent.shiftKey) nselClear(); if (multi) S.laneSel = {id: e.id, j}; selectEdit(e); });
      });
    }

    if (map.getZoom() < NODE_MIN_ZOOM) continue;
    recSpots(e).forEach((ps, i) => {          // every placed node in view (up to NODE_CAP); parallel tracks show one per track, tied together
      if (shown >= NODE_CAP || !ps.some(p => view.contains(p))) return;
      shown += ps.length;
      if (ps.length > 1) L.polyline(ps, {color: '#12a150', weight: 1.5, opacity: .8, dashArray: '2 3', renderer: editRenderer, interactive: false}).addTo(S.edLayer);
      ps.forEach(p => {
        const m = L.marker(p, {icon: L.divIcon({className: 'vx simple' + (nselHas(e.id, i) ? ' selx' : ''), iconSize: [12, 12]}), zIndexOffset: 500, keyboard: false, draggable: drag, interactive: drag, bubblingMouseEvents: !pick});
        if (pick) m.on('click', ev => { L.DomEvent.stopPropagation(ev); nodeClick(e.id, i, ev.originalEvent.shiftKey); });
        else if (drag) m.on('click', ev => { if (!ev.originalEvent.shiftKey || S.draft.length) return; L.DomEvent.stopPropagation(ev); nodeClick(e.id, i, true); });
        if (drag) bindGroupDrag(m, e.id, i);                   // drag any node: the selection (or this node) moves, joined tracks follow
        S.edLayer.addLayer(m);
      });
    });
  }

  drawSelHighlight();
}

// Moving nodes as a group: the selected nodes (or the one dragged) plus the nodes of other tracks lying on them, so joins hold
const JOIN_M = 0.6;
S.pendLayer = L.layerGroup().addTo(map);
// a track drawn before the spline model (directions carried from node to node) is edited as the spline of the same shape, through all its nodes (worked out once)
function specOf(r) {
  if (!r || !r.tans || !r.tans.some(Boolean)) return r;
  if (!r._sp) {
    const ctrl = (r.ctrl || r.coords).map(p => p.slice()), m = {ctrl, segs: segFlags(r.segs || (r.curve ? ctrl.slice(1).map(() => 1) : null), ctrl.length), tan: r.tan ? {start: r.tan.start || null, end: r.tan.end || null} : null, tans: r.tans.map(x => x && x.slice()), junctions: new Set(r.junctions || [])};
    toSpline(m); r._sp = {ctrl: m.ctrl, segs: m.segs, tan: m.tan, tans: null, junctions: [...m.junctions]};
  }

  return {...r, ...r._sp};
}

const ctrlOf = r => specOf(r).ctrl || r.coords;
// where each node of a track sits: its own point, or with parallel tracks one point per track (tied: they move together)
function spotsOf(m, lo) {
  if ((m.tracks || 1) <= 1) return m.ctrl.map(p => [p]);
  const g = buildCoords(m.ctrl, m.segs, m.tan, 5, m.tans), lanes = lanesOf(g.coords, m.tracks, m.spacing, m.anchor, lo);
  return m.ctrl.map((_, i) => lanes.map(ln => ln[g.idx[i]]));
}

const recSpots = r => r._spots || (r._spots = r.op === 'add_track' && (r.tracks || 1) > 1 ? spotsOf(modelOf(r), r.lane_offsets) : ctrlOf(r).map(p => [p]));
const spotsFor = id => { if (S.ed && S.ed.id === id) return spotsOf(S.ed, S.ed.lane_offsets); const r = S.editsView.find(x => x.id === id); return r ? recSpots(r) : null; };
const setSpots = set => { const pts = []; set.forEach((v, k) => { const sp = spotsFor(k); if (sp) v.forEach(j => sp[j] && pts.push(...sp[j])); }); return pts; };
function joinedNodes(pts, set) {                       // nodes of other custom tracks lying on any of pts -> added to set (id -> Set)
  for (const r of S.editsView) {
    if (r.op !== 'add_track') continue;
    spotsFor(r.id).forEach((ps, j) => {
      if (set.get(r.id)?.has(j) || !ps.some(p => pts.some(q => dist(p, q) < JOIN_M))) return;
      if (!set.has(r.id)) set.set(r.id, new Set()); set.get(r.id).add(j);
    });
  }

  return set;
}

function hasJoined(id, i) { const sp = spotsFor(id); return !!(sp && sp[i]) && [...joinedNodes(sp[i], new Map()).keys()].some(k => k !== id); }
function moveSetFor(id, i) {
  const set = new Map();
  if (nselHas(id, i) && nselCount() > 1) S.nsel.forEach((v, k) => set.set(k, new Set(v)));
  else set.set(id, new Set([i]));
  return joinedNodes(setSpots(set), set);
}

// The models a move works on: the open track is edited in place, the others as copies of what the server has
function groupModels(set) {
  const out = [];
  set.forEach((v, id) => {
    const rec = S.editsView.find(x => x.id === id), m = S.ed && S.ed.id === id ? S.ed : rec ? modelOf(rec) : null;
    if (m && rec) out.push({id, idx: [...v], m, rec, base: m.ctrl.map(p => p.slice()), tan: m.tan ? {start: m.tan.start && m.tan.start.slice(), end: m.tan.end && m.tan.end.slice()} : null});
  });

  return out;
}

let ghostRaf = 0, ghostLines = [];
function drawGhosts(models, now) {          // the moved tracks in yellow, reusing their lines; while dragging, once per frame
  if (!now) { if (!ghostRaf) ghostRaf = requestAnimationFrame(() => { ghostRaf = 0; drawGhosts(models, true); }); return; }
  const lanes = [];
  for (const g of models) { const {coords} = buildCoords(g.m.ctrl, g.m.segs, g.m.tan, 5, g.m.tans); lanes.push(...lanesOf(coords, g.m.tracks, g.m.spacing, g.m.anchor, null)); }
  if (ghostLines.length !== lanes.length || ghostLines.some(l => !S.pendLayer.hasLayer(l))) { S.pendLayer.clearLayers(); ghostLines = lanes.map(() => L.polyline([], {color: '#ffd23f', weight: 4, opacity: .95, interactive: false, renderer: editRenderer}).addTo(S.pendLayer)); }
  lanes.forEach((ln, j) => ghostLines[j].setLatLngs(ln));
}

// Moves every model's chosen nodes by f([lat, lng]) -> [lat, lng]; rot rotates the end directions of whole-track moves too
function applyMove(models, f, rot) {
  for (const g of models) {
    g.idx.forEach(j => { g.m.ctrl[j] = f(g.base[j]); });
    if (rot && g.tan) g.m.tan = {start: g.tan.start && g.idx.includes(0) ? rot(g.tan.start) : g.tan.start, end: g.tan.end && g.idx.includes(g.base.length - 1) ? rot(g.tan.end) : g.tan.end};
   
  }
}

// Saves a finished move in one request; the map shows the new shapes at once and the server's version follows
async function commitGroup(models) {
  const update = [], restore = [];
  for (const g of models) {
    const body = editBody(g.m); body.op = g.m.op; body.scope = g.m.scope;
    update.push({id: g.id, ...body}); restore.push({id: g.id, body: JSON.parse(JSON.stringify(recBody(g.rec)))});
    Object.assign(g.rec, {ctrl: g.m.ctrl.map(p => p.slice()), coords: body.coords, tan: body.tan || null, tans: null, segs: body.segs, lane_offsets: body.lane_offsets}); delete g.rec._sp; delete g.rec._spots;
    g.rec._lanes = lanesOf(body.coords, g.rec.tracks, g.rec.spacing, g.rec.anchor, body.lane_offsets);
  }

  S.pendClear = true; drawEditHits(); if (S.ed) renderEditor();
  const op = {restore, created: []}; S.edOps.push(op); S.lastEditAct = 'ops';          // undoable at once: an undo waits for this save to land
  const req = api('/api/edits/batch', {method: 'PUT', body: {update}}); S.pendingSave = req.catch(() => {});
  try {
    const r = await req;
    const bad = (r.health || []).some(h => !h.ok); $('#edstatus').innerHTML = bad ? '<span class="warn">moved — an end is not attached to track</span>' : '<span class="good">moved</span>';
    const mine = S.ed && r.edits.find(x => x.id === S.ed.id); if (mine) { mine._lanes = lanesOf(mine.coords, mine.tracks, mine.spacing, mine.anchor, mine.lane_offsets); selectEdit(mine); }
  } catch (err) { S.edOps = S.edOps.filter(x => x !== op); $('#routeinfo').innerHTML = `<div class="bad">move failed: ${esc(err.message)}</div>`; }

  afterEditChange();
}

function bindGroupDrag(mk, id, i) {
  let models = null, from = null, single = false;
  mk.on('dragstart', async () => {
    S.edHitAt = Date.now(); if (S.ed && edTimer) { clearTimeout(edTimer); edTimer = null; await saveEditor(); }
    const set = moveSetFor(id, i); single = !(nselHas(id, i) && nselCount() > 1);
    models = groupModels(set); from = mk.getLatLng();
  });

  const guide = ll => {          // one node (and the tracks joined to it) lines up like any other
    const own = single && models.find(g => g.id === id); if (!own || own.m.op !== 'add_track' || own.base.length < 2) return null;
    return nodeGuide(ll, i, {ctrl: own.base, segs: own.m.segs, tan: own.m.tan, off: [from.lat - own.base[i][0], from.lng - own.base[i][1]], skip: new Set(models.map(g => g.id))});
  };

  mk.on('drag', ev => {
    if (!models) return;
    const g = guide(ev.latlng), to = g ? g.ll : ev.latlng, d = [to.lat - from.lat, to.lng - from.lng]; showGuide(g);
    applyMove(models, p => [p[0] + d[0], p[1] + d[1]]); drawGhosts(models);
  });

  mk.on('dragend', ev => {
    if (!models) return;
    const own = models.find(g => g.id === id);
    if (single && own) {                                 // one node (and the tracks joined to it): it snaps like any end or junction
      const ll = ev.target.getLatLng(), end = i === 0 || i === own.base.length - 1, ex = models.map(g => g.id), s = end || own.m.junctions.has(i) ? snapInfoExcl(ll, ex) : null;
      showGuide(null);
      if (s) { const d = [s.ll.lat - from.lat, s.ll.lng - from.lng]; applyMove(models, p => [p[0] + d[0], p[1] + d[1]]); }
      if (end && own.m.op === 'add_track') { own.m[i === 0 ? 'snap_s' : 'snap_e'] = !!s || models.length > 1; own.m.tan = own.m.tan || {start: null, end: null}; own.m.tan[i === 0 ? 'start' : 'end'] = s ? orientEnd(own.m, i, s.dir) : null; }
    }

    if (ghostRaf) { cancelAnimationFrame(ghostRaf); ghostRaf = 0; }
    drawGhosts(models, true); commitGroup(models); models = null;
  });
}

// Snapping that ignores every track taking part in the move
function snapInfoExcl(ll, ids, bp) {
  const keep = S.editsView, bps = S.blueprints; S.editsView = keep.filter(e => !ids.includes(e.id)); if (bp) S.blueprints = bps.filter(b => b !== bp);
  try { return snapInfo(ll); } finally { S.editsView = keep; S.blueprints = bps; }
}

// Keyboard: arrows nudge the selection (Shift = 10 m), [ and ] turn it about its middle (Shift = 15°); saved when the keys stop
let keyMove = null;
function selectionForKeys() {
  const set = new Map();
  if (nselCount()) S.nsel.forEach((v, k) => set.set(k, new Set(v)));
  else if (S.ed) set.set(S.ed.id, new Set(S.ed.ctrl.map((_, j) => j)));
  if (!set.size) return null;
  return joinedNodes(setSpots(set), set);
}

function keyTransform(kind, amount) {
  if (!keyMove) {
    const set = selectionForKeys(); if (!set) return false;
    const models = groupModels(set); if (!models.length) return false;
    const pts = models.flatMap(g => g.idx.map(j => g.base[j])), c = [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length];
    keyMove = {models, c, dx: 0, dy: 0, ang: 0, timer: null};
  }

  const k = keyMove, lat0 = k.c[0];
  if (kind === 'move') { k.dx += amount[0]; k.dy += amount[1]; } else k.ang += amount;
  const cs = Math.cos(k.ang * Math.PI / 180), sn = Math.sin(k.ang * Math.PI / 180), C = toXY(k.c, lat0);
  const f = p => { const P = toXY(p, lat0), x = P[0] - C[0], y = P[1] - C[1]; return r6(fromXY(C[0] + x * cs - y * sn + k.dx, C[1] + x * sn + y * cs + k.dy, lat0)); };
  applyMove(k.models, f, k.ang ? t => [t[0] * cs - t[1] * sn, t[0] * sn + t[1] * cs] : null); drawGhosts(k.models);
  clearTimeout(k.timer); k.timer = setTimeout(() => { const m = keyMove.models; keyMove = null; commitGroup(m); }, 450);
  $('#edstatus').textContent = `moving ${Math.hypot(k.dx, k.dy).toFixed(1)} m` + (k.ang ? `, turned ${k.ang}°` : '');
  return true;
}

document.addEventListener('keydown', e => {
  if (!selTool() || typing(e) || e.altKey) return;
  const step = e.shiftKey ? 10 : 1, ARROWS = {ArrowUp: [0, step], ArrowDown: [0, -step], ArrowLeft: [-step, 0], ArrowRight: [step, 0]};
  if (ARROWS[e.key] && !e.ctrlKey && !e.metaKey) { if (keyTransform('move', ARROWS[e.key])) e.preventDefault(); return; }
  if ((e.key === '[' || e.key === ']' || e.key === '{' || e.key === '}') && !e.ctrlKey && !e.metaKey) { if (keyTransform('turn', (e.key === '[' || e.key === '{' ? 1 : -1) * (e.shiftKey ? 15 : 1))) e.preventDefault(); return; }
  if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A')) { e.preventDefault(); selectWholeTracks(); }
});

// Ctrl+A: every node of the open track (and of any track with a node selected); with nothing open, every custom track in view
function selectWholeTracks() {
  const ids = new Set([...S.nsel.keys(), ...(S.ed ? [S.ed.id] : [])]);
  if (!ids.size) S.editsView.forEach(r => { if (r.op === 'add_track') ids.add(r.id); });
  ids.forEach(id => { const r = S.editsView.find(x => x.id === id); if (r) ctrlOf(r).forEach((_, j) => nselAdd(id, j)); });
  if (S.ed) renderEditor(); drawEditHits();
  $('#edstatus').textContent = `${nselCount()} nodes selected: drag one, or use the arrow keys and [ ]`;
}

function selectEdit(e) {
  e = specOf(e); const ctrl = (e.ctrl || e.coords).map(p => p.slice());
  S.ed = {id: e.id, op: e.op, scope: e.scope || 'future', maps: e.op === 'add_track' ? mapsOf(e) : null, name: e.name || '', ctrl, segs: segFlags(e.segs || (e.curve ? ctrl.slice(1).map(() => 1) : null), ctrl.length),
          tan: e.tan || null, tans: e.tans ? e.tans.map(t => t && t.slice()) : null, snap_s: e.snap_s, snap_e: e.snap_e, tracks: e.tracks || 1, spacing: e.spacing || 4.5, anchor: e.anchor || 'center', lane_offsets: e.lane_offsets || null, junctions: new Set(e.junctions || []), hist: [], seg: null};
  renderEditor(); drawEditHits();
}

// Simplify: a stretch of a custom track (or all of it) becomes the fewest spline nodes whose curve stays within tol metres of its shape; tol 0 = a node every 10 m
const SIMPLIFY_M = 1.5, EVERY_M = 10;
function distXY(p, line) {
  let best = Infinity;
  for (let k = 0; k + 1 < line.length; k++) {
    const a = line[k], b = line[k + 1], dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy, t = L2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2)) : 0;
    best = Math.min(best, Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1]));
  }

  return line.length === 1 ? Math.hypot(line[0][0] - p[0], line[0][1] - p[1]) : best;
}

// orig: the shape's points; evalFn(keep) -> {B: the curve through orig[keep], idx: where each kept node is in B} -> the indexes of orig to keep
function curveFit(orig, tol, keep0, evalFn) {
  const n = orig.length, lat0 = orig[0][0], XY = orig.map(p => toXY(p, lat0));
  const keep = [...new Set([0, n - 1, ...(keep0 || [])])].sort((a, b) => a - b);
  if (tol <= 0) {                                              // every point: a node about every EVERY_M metres
    let acc = 0;
    for (let i = 1; i < n - 1; i++) { acc += Math.hypot(XY[i][0] - XY[i - 1][0], XY[i][1] - XY[i - 1][1]); if (acc >= EVERY_M) { keep.push(i); acc = 0; } }
    return [...new Set(keep)].sort((a, b) => a - b);
  }

  for (let it = 0; it < 400 && n > 2; it++) {
    const r = evalFn(keep), B = r.B.map(p => toXY(p, lat0)), idx = r.idx; let worst = null;
    for (let s = 0; s + 1 < keep.length; s++) {
      const i0 = keep[s], i1 = keep[s + 1]; if (i1 - i0 < 2) continue;
      const seg = B.slice(idx[s], idx[s + 1] + 1), ori = XY.slice(i0, i1 + 1);
      for (let i = i0 + 1; i < i1; i++) { const d = distXY(XY[i], seg); if (!worst || d > worst.d) worst = {d, i}; }
      for (const q of seg) {                                     // the curve bulging away between the shape's points
        const d = distXY(q, ori); if (d <= tol || (worst && d <= worst.d)) continue;
        let bi = i0 + 1; for (let i = i0 + 2; i < i1; i++) if (Math.hypot(XY[i][0] - q[0], XY[i][1] - q[1]) < Math.hypot(XY[bi][0] - q[0], XY[bi][1] - q[1])) bi = i;
        worst = {d, i: bi};
      }
    }

    if (!worst || worst.d <= tol) break;
    keep.push(worst.i); keep.sort((a, b) => a - b);
  }

  return keep;
}

const modelState = m => JSON.parse(JSON.stringify({ctrl: m.ctrl, segs: m.segs, tan: m.tan, tans: m.tans, junctions: [...m.junctions]}));
const setState = (m, s) => Object.assign(m, JSON.parse(JSON.stringify(s)), {junctions: new Set(s.junctions)});
const shapeKey = m => JSON.stringify([m.ctrl.map(p => p.map(v => +(+v).toFixed(6))), m.segs]);
// a track drawn node by node (directions carried along, `tans`) becomes a plain spline of the same shape, every node kept -> old node index -> new one
function toSpline(m) {
  const n = m.ctrl.length, same = m.ctrl.map((_, i) => i);
  if (!m.tans || n < 2) return same;
  const {coords, idx} = buildCoords(m.ctrl, m.segs, m.tan, 2, m.tans);
  const tan = {start: m.tans[0] || (m.tan && m.tan.start) || null, end: m.tans[n - 1] || (m.tan && m.tan.end) || null};
  const keep = curveFit(coords, 0.3, idx, k => { const r = buildCoords(k.map(i => coords[i]), k.slice(1).map(() => 1), tan, 2); return {B: r.coords, idx: r.idx}; });
  m.ctrl = keep.map(i => coords[i].slice()); m.segs = segFlags(keep.slice(1).map(() => 1), keep.length); m.tans = null; m.tan = tan;
  const map = idx.map(x => keep.indexOf(x)); m.junctions = new Set([...m.junctions].map(j => map[j]).filter(j => j >= 0));
  return map;
}

// nodes a..b of m become the simplified spline of that stretch (fitted inside the whole track, so it joins the nodes either side smoothly) -> its new last node
function simplifyRange(m, a, b, tol) {
  const lat0 = m.ctrl[0][0], {coords, idx} = buildCoords(m.ctrl, m.segs, m.tan, 2, null), off = idx[a], sub = coords.slice(off, idx[b] + 1);
  const away = (i, step) => { let j = i; while (j + step >= 0 && j + step < coords.length && dist(coords[j], coords[i]) < 8) j += step; const p = toXY(coords[i], lat0), q = toXY(coords[j], lat0); return unit([(q[0] - p[0]) * step, (q[1] - p[1]) * step]); };
  m.tan = m.tan || {start: null, end: null};
  if (a === 0 && !m.tan.start) m.tan.start = away(0, 1);          // a free end keeps leaving the way it did
  if (b === m.ctrl.length - 1 && !m.tan.end) m.tan.end = away(coords.length - 1, -1);
  const pre = m.ctrl.slice(0, a), post = m.ctrl.slice(b + 1), preS = m.segs.slice(0, a), postS = m.segs.slice(b);
  const inner = [...m.junctions].filter(j => j > a && j < b).map(j => idx[j] - off);
  const build = k => ({ctrl: pre.concat(k.map(i => sub[i]), post), segs: preS.concat(k.slice(1).map(() => 1), postS)});
  const keep = curveFit(sub, tol, inner, k => {
    const c = build(k), r = buildCoords(c.ctrl, c.segs, m.tan, 2);
    return {B: r.coords.slice(r.idx[a], r.idx[a + k.length - 1] + 1), idx: r.idx.slice(a, a + k.length).map(x => x - r.idx[a])};
  });

  const c = build(keep), d = keep.length - (b - a + 1);
  m.ctrl = c.ctrl.map(p => p.slice()); m.segs = segFlags(c.segs, m.ctrl.length);
  m.junctions = new Set([...m.junctions].map(j => j < a ? j : j > b ? j + d : a + keep.indexOf(idx[j] - off)).filter(j => j >= 0));
  return a + keep.length - 1;
}

// the Simplify slider / Reshape: from the shape before the first move of the slider, so sliding back brings the detail back
S.simpOrig = {};                                     // edit id -> {before, a, b (nodes before), after, na, nb (nodes now)}
function simplifyModel(m, tol, range) {
  const n = m.ctrl.length; let [a, b] = range || [0, n - 1];
  let o = m._simp || S.simpOrig[m.id];
  if (!(o && o.after === shapeKey(m) && o.na === a && o.nb === b)) o = {before: modelState(m), a, b};
  else setState(m, o.before);
  const map = toSpline(m); a = map[o.a]; b = map[o.b];
  const nb = simplifyRange(m, a, b, tol);
  Object.assign(o, {after: shapeKey(m), na: a, nb, tol}); m._simp = o; S.simpOrig[m.id] = o;
  return [a, nb];
}

// the stretch of the open track the slider works on: its highlighted nodes (first to last), or all of it
function simpRange(e) {
  const s = S.nsel.get(e.id);
  if (!s || s.size < 2) return null;
  const v = [...s].filter(i => i < e.ctrl.length); return v.length > 1 ? [Math.min(...v), Math.max(...v)] : null;
}

const edSnapshot = () => JSON.stringify({ctrl: S.ed.ctrl, segs: S.ed.segs, tan: S.ed.tan, tans: S.ed.tans, snap_s: S.ed.snap_s, snap_e: S.ed.snap_e, tracks: S.ed.tracks, spacing: S.ed.spacing, anchor: S.ed.anchor, junctions: [...S.ed.junctions]});
function edPush() { S.lastEditAct = 'ed'; S.ed.hist.push(edSnapshot()); if (S.ed.hist.length > 100) S.ed.hist.shift(); }
function edUndo() {
  if (!S.ed || !S.ed.hist.length) return;
  const h = JSON.parse(S.ed.hist.pop()); Object.assign(S.ed, h, {junctions: new Set(h.junctions), seg: null});
  renderEditor(); edSave();
}

let edTimer = null;
function edSave(delay = 250) { clearTimeout(edTimer); edTimer = setTimeout(saveEditor, delay); $('#edstatus').textContent = 'saving…'; }
function editBody(e) {
  const {coords, idx} = buildCoords(e.ctrl, e.segs, e.tan, 5, e.tans), curved = e.segs.some(Boolean);
  const body = {name: e.name, coords, ctrl: e.ctrl, segs: e.segs, curve: curved, tracks: e.op === 'add_track' ? e.tracks : 1, spacing: e.spacing, anchor: e.anchor};
  if (e.maps) body.maps = e.maps;
  if (curved && e.tan) body.tan = e.tan;
  body.tans = curved && e.tans ? e.tans : null;
  if (e.op === 'add_track') { if (e.snap_s != null) body.snap_s = !!e.snap_s; if (e.snap_e != null) body.snap_e = !!e.snap_e; }
  body.lane_offsets = e.op === 'add_track' && e.tracks > 1 ? fitLo(coords, e.tracks, e.spacing, e.anchor, e.snap_s !== false, e.snap_e !== false, e) : null;
  if (e.junctions.size) { body.junctions = [...e.junctions].sort((a, b) => a - b); body.joins = [...new Set([0, coords.length - 1, ...body.junctions.map(i => idx[i])])].sort((a, b) => a - b); }
  return body;
}

// Edit mode selection: click / Shift+click / box-drag nodes; Delete removes them, cutting stretches out of their track
S.nsel = new Map();                                  // edit id -> Set of selected node indices
S.edOps = []; S.lastEditAct = 'ed';
const nselCount = () => { let n = 0; S.nsel.forEach(v => n += v.size); return n; };
const nselHas = (id, i) => !!(S.nsel.get(id) && S.nsel.get(id).has(i));
function nselClear() { S.nsel.clear(); S.laneSel = null; if (S.bpSel.size) { S.bpSel.clear(); drawBpHandles(); } }
function nselAdd(id, i) { if (!S.nsel.has(id)) S.nsel.set(id, new Set()); S.nsel.get(id).add(i); }
function nselToggle(id, i) { if (nselHas(id, i)) { S.nsel.get(id).delete(i); if (!S.nsel.get(id).size) S.nsel.delete(id); } else nselAdd(id, i); }
function nodeClick(id, i, shift) {
  S.edHitAt = Date.now();
  if (shift) nselToggle(id, i); else { nselClear(); nselAdd(id, i); }
  if (!shift && !(S.ed && S.ed.id === id)) { const rec = S.editsView.find(x => x.id === id); if (rec) { selectEdit(rec); return; } }
  if (S.ed) renderEditor(); drawEditHits();
}

const modelOf = e => {
  e = specOf(e); const ctrl = (e.ctrl || e.coords).map(p => p.slice());
  return {id: e.id, op: e.op, scope: e.scope || 'future', maps: e.op === 'add_track' ? mapsOf(e) : null, name: e.name || '', ctrl, segs: segFlags(e.segs || (e.curve ? ctrl.slice(1).map(() => 1) : null), ctrl.length),
          tan: e.tan ? {start: e.tan.start || null, end: e.tan.end || null} : null, tans: e.tans ? e.tans.map(t => t && t.slice()) : null, snap_s: e.snap_s, snap_e: e.snap_e, tracks: e.tracks || 1, spacing: e.spacing || 4.5, anchor: e.anchor || 'center', junctions: new Set(e.junctions || [])};
};

const modelFor = id => S.ed && S.ed.id === id ? S.ed : (S.editsView.find(x => x.id === id) ? modelOf(S.editsView.find(x => x.id === id)) : null);
const runsOf = set => { const a = [...set].sort((x, y) => x - y), runs = []; a.forEach(i => { const r = runs[runs.length - 1]; if (r && r[1] === i - 1) r[1] = i; else runs.push([i, i]); }); return runs; };
const drawSelLayer = L.layerGroup().addTo(map);
// Which maps the highlighted custom tracks are on: Present, Future or both, changed for all of them at once
const mapsOf = r => r.present_only ? 'present' : r.scope === 'present' ? 'both' : 'future';
const MAPS_SAY = {present: 'on the Present map only', both: 'on both maps', future: 'on the Future map only'};
function pickedTracks() {
  const ids = new Set(S.nsel.keys()); if (S.ed) ids.add(S.ed.id); if (S.laneSel) ids.add(S.laneSel.id);
  return showsNodes() ? S.editsView.filter(r => ids.has(r.id) && r.op === 'add_track') : [];
}

function renderTrackMaps() {
  const recs = pickedTracks(), kinds = new Set(recs.map(mapsOf)), box = $('#edmaps'); box.hidden = !recs.length;
  $('#edmapsn').textContent = recs.length > 1 ? `${recs.length} tracks` : 'Track is on';
  document.querySelectorAll('#edmapsv button').forEach(b => { b.classList.toggle('on', kinds.size === 1 && kinds.has(b.dataset.v)); b.onclick = () => setTrackMaps(b.dataset.v); });
}

async function setTrackMaps(v) {
  if (S.ed && edTimer) { clearTimeout(edTimer); edTimer = null; await saveEditor(); }          // a change still waiting to be saved goes first
  if (S.pendingSave) await S.pendingSave;
  const recs = pickedTracks().filter(r => mapsOf(r) !== v); if (!recs.length) return;
  const op = {restore: recs.map(r => ({id: r.id, body: {maps: mapsOf(r)}})), created: []};
  const req = api('/api/edits/batch', {method: 'PUT', body: {update: recs.map(r => ({id: r.id, maps: v}))}}); S.pendingSave = req.catch(() => {});
  S.edOps.push(op); S.lastEditAct = 'ops';          // undoable at once: an undo waits for this save to land
  recs.forEach(r => { r.scope = v === 'future' ? 'future' : 'present'; r.present_only = v === 'present'; }); if (S.ed && recs.some(r => r.id === S.ed.id)) S.ed.maps = v;
  renderTrackMaps();
  try { await req; } catch (err) { S.edOps = S.edOps.filter(x => x !== op); $('#routeinfo').innerHTML = `<div class="bad">not changed: ${esc(err.message)}</div>`; nselClear(); S.ed = null; renderEditor(); refreshEdits(); return; }

  $('#routeinfo').innerHTML = `<div class="good">${recs.length > 1 ? recs.length + ' tracks are' : 'The track is'} now ${MAPS_SAY[v]}</div>`;
  if (v !== 'both' && v !== S.mapName) { nselClear(); S.ed = null; }          // no longer on the map being looked at
  renderEditor(); afterEditChange();
}

function drawSelHighlight() {                         // yellow along each stretch of two or more consecutive selected nodes
  drawSelLayer.clearLayers(); renderTrackMaps();
  S.nsel.forEach((set, id) => {
    const m = modelFor(id); if (!m) return;
    const {coords, idx} = buildCoords(m.ctrl, m.segs, m.tan, 5, m.tans);
    runsOf(set).forEach(([a, b]) => { if (b > a && idx[b] != null) L.polyline(coords.slice(idx[a], idx[b] + 1), {color: '#ffd23f', weight: 11, opacity: .8, renderer: editRenderer, interactive: false}).addTo(drawSelLayer); });
  });

  if (S.laneSel) {                                    // the single track (lane) chosen within a multi-track edit
    const rec = S.editsView.find(x => x.id === S.laneSel.id);
    if (rec && rec.tracks > 1) {
      const m = modelFor(rec.id), g = buildCoords(m.ctrl, m.segs, m.tan, 5, m.tans), ln = lanesOf(g.coords, rec.tracks, rec.spacing, rec.anchor, rec.lane_offsets)[S.laneSel.j];
      const set = S.nsel.get(rec.id);
      const runs = set && set.size ? runsOf(set).filter(r => r[1] > r[0]) : [[0, g.idx.length - 1]];
      runs.forEach(([a, b]) => ln && L.polyline(ln.slice(g.idx[a], g.idx[b] + 1), {color: '#ff9f1c', weight: 8, opacity: .85, renderer: editRenderer, interactive: false}).addTo(drawSelLayer));
    }
  }

  S.bpSel.forEach((set, bp) => {
    const {coords, idx} = buildCoords(bp.ctrl, bp.segs, bp.tan, 5);
    runsOf(set).forEach(([a, b]) => { if (b > a && idx[b] != null) L.polyline(coords.slice(idx[a], idx[b] + 1), {color: '#ffd23f', weight: 9, opacity: .7, renderer: editRenderer, interactive: false}).addTo(drawSelLayer); });
  });

  $('#eddelete').textContent = nselCount() || S.laneSel ? 'Delete selection' : 'Delete track';
  const own = nselCount(), k = own + bpSelCount(), hs = $('#hudsel'); hs.hidden = !(k && S.tool === 'draw');
  if (!hs.hidden) hs.innerHTML = `<b>${k} node${k > 1 ? 's' : ''} selected</b>${own ? ' · drag one to move them · arrows nudge, [ ] turn' : ''} · <button id="hudseldel">Delete</button> <button id="hudselclr" class="quiet" title="Esc">Clear</button>`;
  if (!hs.hidden) { $('#hudseldel').onclick = deleteSelectedNodes; $('#hudselclr').onclick = () => { nselClear(); drawEditHits(); }; }
}

// cut a model into the pieces that remain after deleting the selected nodes -> [{ctrl, segs, tan, junctions}]: a node on its own goes with the segments either side of it, a stretch of them with the segments between them
function piecesAfterDelete(m, set) {
  const ctrl = m.ctrl.map(p => p.slice()), segs = m.segs.slice(), tans = m.tans ? m.tans.slice() : null, junc = new Set(m.junctions), tan = m.tan ? {...m.tan} : {start: null, end: null};
  const n = ctrl.length, dead = new Set();
  runsOf(set).forEach(([a, b]) => { if (a === b) { dead.add(a - 1); dead.add(a); } else for (let k = a; k < b; k++) dead.add(k); });
  const pieces = []; let start = null;
  for (let k = 0; k <= n - 1; k++) {
    const live = k < n - 1 && !dead.has(k);
    if (live && start == null) start = k;
    if (!live && start != null) { pieces.push([start, k]); start = null; }
  }

  return pieces.map(([a, b]) => ({ctrl: ctrl.slice(a, b + 1), segs: segs.slice(a, b), tans: tans ? tans.slice(a, b + 1) : null,
    snap_s: a === 0 ? m.snap_s : false, snap_e: b === n - 1 ? m.snap_e : false, junctions: new Set([...junc].filter(j => j >= a && j <= b).map(j => j - a)),
    tan: (a === 0 && tan.start) || (b === n - 1 && tan.end) ? {start: a === 0 ? tan.start : null, end: b === n - 1 ? tan.end : null} : null}));
}

const recBody = r => ({scope: r.scope, ...(r.op === 'add_track' ? {maps: mapsOf(r)} : {}), name: r.name, coords: r.coords, ctrl: r.ctrl, segs: r.segs, curve: r.curve, tan: r.tan, tans: r.tans || null, snap_s: r.snap_s, snap_e: r.snap_e, edges: r.edges, pieces: r.pieces, build: r.build, tracks: r.tracks, spacing: r.spacing, anchor: r.anchor,
                       junctions: r.junctions, joins: r.joins, lane_offsets: r.lane_offsets || null, op: r.op, reshape: r.reshape || undefined});
// a multi-track edit stored as one line + spacing becomes one single-track model per lane, so that single tracks can be cut or removed
function laneModels(rec) {
  const m = modelOf(rec), g = buildCoords(m.ctrl, m.segs, m.tan, 5, m.tans), lanes = lanesOf(g.coords, m.tracks, m.spacing, m.anchor, rec.lane_offsets);
  return lanes.map(ln => ({...m, tracks: 1, spacing: 4.5, anchor: 'center', ctrl: g.idx.map(k => ln[k].slice()), segs: m.segs.slice(), tans: m.tans ? m.tans.slice() : null, tan: m.tan ? {...m.tan} : null, junctions: new Set(m.junctions)}));
}

// Separate: tied parallel tracks become independent single tracks, each a spline through its own nodes (more where it needs them to keep its exact shape)
function separateLanes(m, lo) {
  const g = buildCoords(m.ctrl, m.segs, m.tan, 2, m.tans), lanes = lanesOf(g.coords, m.tracks, m.spacing, m.anchor, lo);
  return lanes.map(ln => {
    const segAt = k => m.segs[Math.min(m.segs.length - 1, g.idx.findIndex(x => x > k) - 1)] ?? 1;
    const build = k => buildCoords(k.map(i => ln[i]), k.slice(1).map(i => segAt(i - 1)), m.tan, 2);
    const keep = curveFit(ln, 0.2, g.idx, k => { const r = build(k); return {B: r.coords, idx: r.idx}; });
    const map = g.idx.map(x => keep.indexOf(x));
    return {...m, tracks: 1, spacing: 4.5, anchor: 'center', ctrl: keep.map(i => r6(ln[i])), segs: segFlags(keep.slice(1).map(i => segAt(i - 1)), keep.length), tans: null, tan: m.tan ? {...m.tan} : null, junctions: new Set([...m.junctions].map(j => map[j]).filter(j => j >= 0))};
  });
}

async function separateOpen() {
  const e = S.ed; if (!e || e.tracks < 2) return;
  clearTimeout(edTimer); edTimer = null;
  const now = editBody(e), parts = separateLanes(e, now.lane_offsets);
  const op = {restore: [{id: e.id, body: {...JSON.parse(JSON.stringify(now)), op: e.op, scope: e.scope}}], created: []};
  const body = x => ({...editBody(x), op: e.op, scope: e.scope, name: e.name});
  nselClear(); S.ed = null; renderEditor();
  try {
    const req = api('/api/edits/batch', {method: 'PUT', body: {update: [{id: e.id, ...body(parts[0])}], create: parts.slice(1).map(body)}}); S.pendingSave = req.catch(() => {});
    const r = await req; op.created = r.created.map(x => x.id); S.edOps.push(op); S.lastEditAct = 'ops';
    $('#routeinfo').innerHTML = `<div class="good">Separated into ${parts.length} single tracks (Ctrl+Z undoes)</div>`;
  } catch (err) { $('#routeinfo').innerHTML = `<div class="bad">separate failed: ${esc(err.message)}</div>`; }

  afterEditChange();
}

// Deleted track is gone from the map at once; the server is told in the background, whatever was deleted meanwhile in one go. Until it has caught up, what it still has is hidden and what is left of a cut track is drawn here
S.cutLayer = L.layerGroup().addTo(map);
const cutOver = new Map(), cutShown = new Map();          // edit id -> what it is now (null: gone); the lines drawn for it
let cutHide = [], cutBusy = 0, cutDone = false, cutQueue = null, cutRun = null;
const withCuts = list => { if (!cutOver.size) return list; const out = list.filter(e => !cutOver.has(e.id)); cutOver.forEach(r => { if (r) out.push(r); }); return out; };
function hideTrack(lines) {
  for (const pts of lines) if (pts && pts.length > 1) { const b = L.latLngBounds(pts).pad(0.02); cutHide.push({pts, s: b.getSouth() - 2e-5, n: b.getNorth() + 2e-5, w: b.getWest() - 2e-5, e: b.getEast() + 2e-5}); }
}

// the track on screen without the hidden stretches: an item is cut where a hidden line begins, ends or leaves it
const HIDE_M = 0.8;
function trimItems(items) {
  if (!cutHide.length) return items;
  const near = (p, line, tol) => {          // meters from a line, and where on it; null when farther than tol
    const ky = 111320, kx = ky * Math.cos(p[0] * Math.PI / 180); let best = null;
    for (let i = 0; i + 1 < line.length; i++) {
      const ax = (line[i][1] - p[1]) * kx, ay = (line[i][0] - p[0]) * ky, dx = (line[i + 1][1] - line[i][1]) * kx, dy = (line[i + 1][0] - line[i][0]) * ky, l2 = dx * dx + dy * dy;
      const u = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0, d = Math.hypot(ax + dx * u, ay + dy * u); if (d <= tol && (!best || d < best.d)) best = {d, i, u};
    }

    return best;
  };

  return items.flatMap(it => {
    if (it.k === 'removed') return [it];
    let s = 90, n = -90, w = 180, e = -180; for (const p of it.p) { if (p[0] < s) s = p[0]; if (p[0] > n) n = p[0]; if (p[1] < w) w = p[1]; if (p[1] > e) e = p[1]; }
    const hide = cutHide.filter(h => h.s <= n && h.n >= s && h.w <= e && h.e >= w); if (!hide.length) return [it];
    const marks = []; for (const h of hide) for (const end of [h.pts[0], h.pts[h.pts.length - 1]]) { const at = near(end, it.p, HIDE_M); if (at && at.u > 0 && at.u < 1) marks.push([at.i, at.u]); }
    marks.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const pts = []; it.p.forEach((p, i) => { pts.push(p); const q = it.p[i + 1]; for (const [k, u] of marks) if (k === i) pts.push([p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u]); });
    const out = []; let run = null, any = false;
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], b = pts[i + 1], at = f => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
      if (hide.some(h => [.1, .5, .9].every(f => near(at(f), h.pts, HIDE_M)))) { any = true; run = null; } else if (run) run.push(b); else out.push(run = [a, b]);
    }

    return any ? out.map(p => ({...it, p})) : [it];
  });
}

function cutChanged() { if (S.graphAll) drawGraph(S.graphAll); S.editsView = withCuts(S.editsView); drawEditHits(); }
function cutBegin() { cutBusy++; cutDone = false; }
function cutEnd() { if (--cutBusy) return; cutOver.clear(); cutDone = true; afterEditChange(); }          // the hidden stretches stay hidden until the new track is drawn
function cutSettled() { if (!cutDone || cutBusy) return; cutDone = false; cutHide = []; cutShown.clear(); S.cutLayer.clearLayers(); }
window.addEventListener('beforeunload', e => { if (cutBusy) { e.preventDefault(); e.returnValue = ''; } });

// parts: [{rec, results: the models left of it}]. The first keeps the edit's id, the rest get their own
function commitCut(parts) {
  const op = {restore: [], created: []}, body = {update: new Map(), gone: new Set()};
  for (const {rec, op: kind, scope, results} of parts) {
    op.restore.push({id: rec.id, body: JSON.parse(JSON.stringify(recBody(rec)))}); hideTrack(rec._lanes || [rec.coords]);
    const old = cutShown.get(rec.id); if (old) { old.forEach(l => S.cutLayer.removeLayer(l)); cutShown.delete(rec.id); }
    if (!results.length) { body.gone.add(rec.id); cutOver.set(rec.id, null); continue; }
    results.forEach((x, k) => {
      const b = {...editBody(x), op: kind, scope}, id = k ? 'e' + [...crypto.getRandomValues(new Uint8Array(4))].map(v => v.toString(16).padStart(2, '0')).join('') : rec.id; if (k) op.created.push(id);
      body.update.set(id, {id, ...b});
      const now = JSON.parse(JSON.stringify({...b, id})); now.scope = b.maps ? (b.maps === 'future' ? 'future' : 'present') : scope; if (b.maps === 'present') now.present_only = true;
      now._lanes = lanesOf(now.coords, now.tracks, now.spacing, now.anchor, now.lane_offsets); cutOver.set(id, now);
      cutShown.set(id, now._lanes.map(ln => L.polyline(ln, {color: S_SAT ? '#4ade80' : '#12a150', weight: S_SAT ? 4.5 : 3.5, interactive: false, renderer: graphRenderer}).addTo(S.cutLayer)));
    });
  }

  S.edOps.push(op); S.lastEditAct = 'ops'; cutChanged();          // undoable at once: an undo waits for the saves
  cutBegin(); const q = cutQueue = cutQueue || {update: new Map(), gone: new Set(), ops: []}; q.ops.push(op);
  body.gone.forEach(id => { q.update.delete(id); q.gone.add(id); }); body.update.forEach((u, id) => { q.gone.delete(id); q.update.set(id, u); });
  const before = S.pendingSave;
  if (!cutRun) cutRun = (async () => {
    await before;
    while (cutQueue) {
      const b = cutQueue; cutQueue = null;
      try { await api('/api/edits/batch', {method: 'PUT', cut: true, body: {update: [...b.update.values()], delete: [...b.gone]}}); }
      catch (err) { S.edOps = S.edOps.filter(x => !b.ops.includes(x)); say(`<div class="bad">Delete failed, the track is back: ${esc(err.message)}</div>`); }
      b.ops.forEach(cutEnd);
    }

    cutRun = null;
  })();
  S.pendingSave = cutRun;
}

async function deleteSelectedNodes() {
  const ls = S.laneSel, bps = bpSelCount() ? new Map(S.bpSel) : null;
  if (!nselCount() && !ls && !bps) return;
  if (S.ed && edTimer) { clearTimeout(edTimer); edTimer = null; await saveEditor(); }            // a change still waiting to be saved goes first
  const sel = new Map([...S.nsel].map(([id, v]) => [id, new Set(v)])); if (ls && !sel.has(ls.id)) sel.set(ls.id, new Set());
  if (!ls) [...sel].forEach(([id, v]) => {          // a node where tracks meet end to end is one node: the segment on its other side goes too
    const sp = spotsFor(id); if (!sp) return;
    runsOf(v).filter(r => r[0] === r[1] && (r[0] === 0 || r[0] === sp.length - 1)).forEach(([i]) => joinedNodes(sp[i], new Map()).forEach((js, other) => {
      if (other === id) return; const last = spotsFor(other).length - 1;
      js.forEach(j => { if (j === 0 || j === last) { if (!sel.has(other)) sel.set(other, new Set()); sel.get(other).add(j); } });
    }));
  });
  const parts = [];
  sel.forEach((set, id) => {
    const rec = S.editsView.find(x => x.id === id); if (!rec) return;
    const m = modelFor(id);
    let results;                                                     // the models that replace this edit
    if (ls && ls.id === id && rec.tracks > 1) {                    // only the chosen single track (lane) is cut / removed
      results = [];
      laneModels(rec).forEach((x, i) => { if (i !== ls.j) results.push(x); else if (set.size) piecesAfterDelete(x, set).forEach(p => results.push({...x, ...p})); });
    } else if (!set.size) return;
    else results = piecesAfterDelete(m, set).map(p => ({...m, ...p}));
    parts.push({rec, op: m.op, scope: m.scope, results});
  });

  nselClear(); S.ed = null; renderEditor();
  if (bps) bpDelete(bps);
  if (parts.length) commitCut(parts);
}

async function undoEditOp() {
  while (cutBusy) await new Promise(r => setTimeout(r, 40)); if (S.pendingSave) await S.pendingSave;          // what is to be undone is saved first
  const op = S.edOps.pop(); if (!op) return false;
  try {
    await api('/api/edits/batch', {method: 'PUT', body: {delete: op.created, update: op.restore.map(r => ({...r.body, id: r.id}))}});
  } catch (err) { $('#routeinfo').innerHTML = `<div class="bad">undo failed: ${esc(err.message)}</div>`; }

  nselClear(); S.ed = null; renderEditor(); afterEditChange(); return true;
}

map.getContainer().addEventListener('dragstart', e => { if (e.target.tagName === 'IMG') e.preventDefault(); });          // a drag that starts on the basemap is never the browser picking up its picture

// drag a box on the map to select the nodes inside: a plain drag in Draw (while not drawing a track, when it pans) and Edit, Shift+drag in Select
map.on('mousedown', e => {
  const takes = (S.tool === 'draw' && !S.draft.length) || (S.tool === 'adopt' && e.originalEvent.shiftKey);
  if (!(S.tool === 'edit' || takes) || e.originalEvent.button !== 0) return;
  if (e.originalEvent.target.closest && e.originalEvent.target.closest('.leaflet-marker-icon')) return;          // dragging a node, not a box
  if (takes) map.dragging.disable();
  const start = e.latlng, x0 = e.originalEvent.clientX, y0 = e.originalEvent.clientY; let moved = false, rect = null;
  const mv = m => {
    if (!moved && Math.hypot(m.clientX - x0, m.clientY - y0) < 5) return;
    moved = true; const b = L.latLngBounds(start, map.mouseEventToLatLng(m));
    if (!rect) rect = L.rectangle(b, {color: '#ffd23f', weight: 1.5, fillOpacity: .12, interactive: false, renderer: editRenderer}).addTo(map); else rect.setBounds(b);
  };

  const up = m => {
    document.removeEventListener('mousemove', mv, true); document.removeEventListener('mouseup', up, true);
    if (rect) { rect.remove(); rect = null; }
    if (takes) map.dragging.enable();
    if (moved) {
      S.edBoxAt = Date.now();
      const b = L.latLngBounds(start, map.mouseEventToLatLng(m));
      if (!m.shiftKey) nselClear();
      for (const r of S.editsView) if (r.op === 'add_track') recSpots(r).forEach((ps, i) => { if (ps.some(p => b.contains(p))) nselAdd(r.id, i); });
      for (const bp of S.blueprints) bp.ctrl.forEach((p, i) => { if (b.contains(p)) { if (!S.bpSel.has(bp)) S.bpSel.set(bp, new Set()); S.bpSel.get(bp).add(i); } }); if (S.bpSel.size) drawBpHandles();
      const ids = [...S.nsel.keys()], rec = ids.length === 1 && !(S.ed && S.ed.id === ids[0]) && S.editsView.find(x => x.id === ids[0]);
      S.noClickUntil = Date.now() + 300;
      if (rec && nodeTool()) selectEdit(rec);           // the nodes of one track: it opens, ready to drag them or simplify them
      if (S.ed) renderEditor(); drawEditHits();
      if (nselCount() > 1 && S.ed) $('#edstatus').textContent = `${nselCount()} nodes selected: drag one to move them, Delete removes them, the Simplify slider turns them into a smoother spline`;
    } else if (!m.shiftKey && !takes) setTimeout(() => {         // after the click event, so a click on a node / track is not swallowed by the redraw
      if (Date.now() - (S.edHitAt || 0) < 150) return;
      nselClear(); if (S.ed) { S.ed = null; renderEditor(); } drawEditHits();
    }, 40);
  };

  document.addEventListener('mousemove', mv, true); document.addEventListener('mouseup', up, true);
});

async function saveEditor() {
  edTimer = null;
  const e = S.ed; if (!e) return;
  const body = editBody(e);
  e.lane_offsets = body.lane_offsets;
  try {
    const r = await api('/api/edits/' + e.id, {method: 'PUT', body});
    const bad = r.health.some(h => !h.ok);
    $('#edstatus').innerHTML = bad ? '<span class="warn">saved — an end is not attached to track</span>' : '<span class="good">saved</span>';
  } catch (err) { $('#edstatus').innerHTML = `<span class="bad">save failed: ${esc(err.message)}</span>`; }

  S.editVer = (S.editVer ?? 0) + 1; clearLegCache(); updateDirty(); refreshGraph(true); refreshEdits(); scheduleRoute(0);
}

// the segments the Straight / Curved switch works on: the highlighted stretch, the clicked segment, or the whole track
function edSegRange(e) {
  const r = simpRange(e);
  return r ? [r[0], r[1] - 1] : e.seg != null ? [e.seg, e.seg] : [0, e.segs.length - 1];
}

function setEdSegs(v) { const e = S.ed, [a, b] = edSegRange(e); edPush(); for (let k = a; k <= b; k++) e.segs[k] = v; renderEditor(); edSave(); }
function renderEditor() {
  S.edHandles.clearLayers(); S.edLines.clearLayers(); renderTrackMaps();
  const box = $('#edpanel'); box.hidden = !S.ed;
  if (!S.ed) return;
  const e = S.ed, col = EDCOL[e.op], n = e.ctrl.length, add = e.op === 'add_track';
  $('#edname').placeholder = add ? 'Custom track' : 'Erase line';
  $('#edname').value = e.name; $('#edtracksrow').hidden = !add; $('#edspace').value = e.spacing;
  trackShow($('#edtracks'), e.tracks);
  $('#edtracksrow .multi').hidden = e.tracks < 2;
  $('#edsegrow').hidden = !add; $('#edsimprow').hidden = !add;
  { const o = e._simp || S.simpOrig[e.id], on = o && o.after === shapeKey(e), r = simpRange(e); if (on) $('#edsimp').value = o.tol;
    $('#edsimpv').textContent = (r ? `${r[1] - r[0] + 1} of ${n} nodes` : `${n} nodes`) + (on ? ` · ${o.tol ? `within ${o.tol} m` : `every ${EVERY_M} m`}` : ''); $('#edsimprow').classList.toggle('sec', !!r); }
  if (e.seg != null && e.seg >= n - 1) e.seg = null;
  { const [a, b] = edSegRange(e), kinds = new Set(e.segs.slice(a, b + 1).map(s => Math.min(1, s)));
    $('#edsegn').textContent = simpRange(e) ? 'Stretch' : e.seg != null ? `Segment ${e.seg + 1}` : 'Whole track';
    document.querySelectorAll('#edsegmode button').forEach(b => b.classList.toggle('on', kinds.size === 1 && kinds.has(+b.dataset.s))); }
  const drawLines = () => {
    S.edLines.clearLayers();
    const {coords, idx} = buildCoords(e.ctrl, e.segs, e.tan, 5, e.tans);
    const multi = add && e.tracks > 1;
    if (multi) lanesOf(coords, e.tracks, e.spacing, e.anchor, e.lane_offsets).forEach((ln, j) => {
      L.polyline(ln, {color: col, weight: 2, opacity: .7, renderer: editRenderer, interactive: false}).addTo(S.edLines);
      for (let i = 0; i < n - 1; i++) {                 // each lane is its own clickable track
        const h = L.polyline(ln.slice(idx[i], idx[i + 1] + 1), {weight: 10, opacity: 0, renderer: editRenderer, bubblingMouseEvents: true, className: 'edit-seg'}).addTo(S.edLines);
        h.on('click', ev => { L.DomEvent.stopPropagation(ev); S.edHitAt = Date.now(); e.seg = i; if (!ev.originalEvent.shiftKey) nselClear(); S.laneSel = {id: e.id, j}; nselAdd(e.id, i); nselAdd(e.id, i + 1); renderEditor(); drawEditHits(); });
        h.on('contextmenu', ev => { L.DomEvent.stop(ev); nselClear(); S.laneSel = {id: e.id, j}; nselAdd(e.id, i); nselAdd(e.id, i + 1); deleteSelectedNodes(); });
      }
    });

    for (let i = 0; i < n - 1; i++) {
      const pts = coords.slice(idx[i], idx[i + 1] + 1);
      const ln = L.polyline(pts, {color: col, weight: 5, opacity: .95, dashArray: e.segs[i] ? null : '10 5', renderer: editRenderer, bubblingMouseEvents: true, className: 'edit-seg', interactive: !multi}).addTo(S.edLines);
      ln.on('click', ev => {
        L.DomEvent.stopPropagation(ev); S.edHitAt = Date.now(); e.seg = i;
        if (!ev.originalEvent.shiftKey) nselClear(); nselAdd(e.id, i); nselAdd(e.id, i + 1); renderEditor(); drawEditHits();
      });

      if (add) {
        ln.on('contextmenu', ev => { L.DomEvent.stop(ev); nselClear(); nselAdd(e.id, i); nselAdd(e.id, i + 1); deleteSelectedNodes(); });
        ln.bindTooltip('click: select this segment (Shift+click adds) · Delete removes it', {sticky: true, direction: 'top', offset: [0, -6]});
      }
    }

    return {coords, idx};
  };

  const {coords, idx} = drawLines();
  let raf = 0, fast = null;
  const dragLines = () => {          // while a node is dragged: one plain line per lane, redrawn once per frame (the full redraw waits for the drop)
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0; const {coords: c} = buildCoords(e.ctrl, e.segs, e.tan, 5, e.tans), lanes = add && e.tracks > 1 ? lanesOf(c, e.tracks, e.spacing, e.anchor, null) : [c];
      if (!fast || fast.length !== lanes.length) { S.edLines.clearLayers(); fast = lanes.map(() => L.polyline([], {color: col, weight: 4, opacity: .95, renderer: editRenderer, interactive: false}).addTo(S.edLines)); }
      lanes.forEach((ln, j) => fast[j].setLatLngs(ln));
    });
  };

  const spots = add ? spotsOf(e, e.lane_offsets) : e.ctrl.map(p => [p]);
  e.ctrl.forEach((p0, i) => spots[i].forEach(p => {          // parallel tracks: a handle on each track, tied to the one node
    const end = i === 0 || i === n - 1, jn = e.junctions.has(i), off = [p[0] - p0[0], p[1] - p0[1]], at = ll => [ll.lat - off[0], ll.lng - off[1]];
    if (spots[i].length > 1 && p === spots[i][0]) L.polyline(spots[i], {color: col, weight: 1.5, opacity: .8, dashArray: '2 3', renderer: editRenderer, interactive: false}).addTo(S.edHandles);
    const m = L.marker(p, {draggable: true, zIndexOffset: 800, icon: L.divIcon({className: 'vx' + (end ? ' end' : '') + (jn ? ' jn' : '') + (nselHas(e.id, i) ? ' selx' : ''), iconSize: [16, 16]})});
    const grouped = (nselHas(e.id, i) && nselCount() > 1) || hasJoined(e.id, i);          // a selection, or tracks joined here: they all move together
    if (grouped) bindGroupDrag(m, e.id, i);
    m.on('dragstart', () => { if (!grouped) edPush(); });
    const was = e.ctrl.map(q => q.slice()), guide = ll => e.op === 'add_track' ? nodeGuide(ll, i, {ctrl: was, segs: e.segs, tan: e.tan, off, skip: new Set([e.id])}) : null;
    m.on('drag', ev => { if (grouped) return; const g = guide(ev.latlng); showGuide(g); e.ctrl[i] = at(g ? g.ll : ev.latlng); dragLines(); });
    m.on('dragend', ev => {
      if (grouped) return;
      showGuide(null);
      if (end && e.op === 'add_track') e[i === 0 ? 'snap_s' : 'snap_e'] = !!snapInfo(ev.target.getLatLng(), e.id);
      if (end || e.junctions.has(i)) {                     // ends + junctions snap to track and leave it tangentially
        const s = snapInfo(ev.target.getLatLng(), e.id);
        if (s) { e.ctrl[i] = at(s.ll); if (end) { e.tan = e.tan || {start: null, end: null}; e.tan[i === 0 ? 'start' : 'end'] = n > 1 ? orientEnd(e, i, s.dir) : null; } }
        else if (end && e.tan) e.tan[i === 0 ? 'start' : 'end'] = null;
      }

      renderEditor(); edSave(0);
    });

    const del = () => {
      if (n <= 2) return; edPush(); e.ctrl.splice(i, 1); if (e.tans) e.tans.splice(i, 1);
      e.segs.splice(i === 0 ? 0 : i === n - 1 ? n - 2 : i, 1);                      // the neighbouring segments merge, keeping the earlier one's type
      if (e.tan && (i === 0 || i === n - 1)) e.tan[i === 0 ? 'start' : 'end'] = null;
      e.segs = segFlags(e.segs, e.ctrl.length);
      e.junctions = new Set([...e.junctions].filter(j => j !== i).map(j => j > i ? j - 1 : j)); e.seg = null; renderEditor(); edSave();
    };

    const out = ev => { L.DomEvent.stop(ev); if (!(nselHas(e.id, i) && nselCount() > 1)) { nselClear(); nselAdd(e.id, i); } deleteSelectedNodes(); };          // with the segments that meet at it; Alt+click takes out only the node
    m.on('contextmenu', out); m.on('dblclick', out);
    m.on('click', ev => {
      if (ev.originalEvent.altKey) return del();
      if (ev.originalEvent.ctrlKey || ev.originalEvent.metaKey) { edPush(); e.junctions.has(i) ? e.junctions.delete(i) : e.junctions.add(i); renderEditor(); edSave(); return; }   // Ctrl+click: junction
      nodeClick(e.id, i, ev.originalEvent.shiftKey); return;
    });

    m.bindTooltip(jn ? 'junction' : end ? 'end' : '', {direction: 'top', offset: [0, -8], permanent: false});
    S.edHandles.addLayer(m);
  }));

  const insertAt = (i, at) => {      // new node in segment i (same type as the segment it splits)
    e.ctrl.splice(i + 1, 0, at); e.segs.splice(i, 0, e.segs[i]); if (e.tans) e.tans.splice(i + 1, 0, null); e.seg = null;
    e.junctions = new Set([...e.junctions].map(j => j > i ? j + 1 : j));
  };

  for (let i = 0; i < n - 1; i++) {      // midpoint dots: drag (or click) to add a node there
    const mid = coords[(idx[i] + idx[i + 1]) >> 1];
    const m = L.marker(mid, {draggable: true, zIndexOffset: 700, icon: L.divIcon({className: 'mx', iconSize: [12, 12]})});
    let added = false;
    m.on('dragstart', () => { edPush(); insertAt(i, [...mid]); added = true; });
    m.on('drag', ev => { e.ctrl[i + 1] = [ev.latlng.lat, ev.latlng.lng]; dragLines(); });
    m.on('dragend', () => { renderEditor(); edSave(0); });
    m.on('click', () => { if (added) { added = false; return; } edPush(); insertAt(i, [...mid]); renderEditor(); edSave(0); });
    S.edHandles.addLayer(m);
  }

  $('#edstatus').textContent = '';
  drawSelHighlight();
}

function orientEnd(e, i, dir) {      // direction of travel at an end of the edit, given the direction of the track it snapped to
  const lat0 = e.ctrl[0][0], n = e.ctrl.length;
  const a = toXY(e.ctrl[i === 0 ? 0 : n - 2], lat0), b = toXY(e.ctrl[i === 0 ? 1 : n - 1], lat0);
  return orient(dir, [b[0] - a[0], b[1] - a[1]]);
}

$('#edname').oninput = e => { if (S.ed) { S.ed.name = e.target.value; edSave(500); } };
trackPick($('#edtracks'), n => { if (S.ed) { edPush(); S.ed.tracks = n; renderEditor(); edSave(); } });
$('#edside').onclick = () => { if (S.ed) { edPush(); S.ed.anchor = flipSide(S.ed.anchor); S.ed.lane_offsets = null; renderEditor(); edSave(); } };
$('#edsep').onclick = separateOpen;
$('#edspace').onchange = e => { if (S.ed) { edPush(); S.ed.spacing = Math.max(2, Math.min(60, +e.target.value || 4.5)); renderEditor(); edSave(); } };
// the Simplify slider: drag for fewer (or more) curve points, live; saved when it is let go
let simpPushed = null;                               // the track this slider drag has already saved an undo step for
$('#edsimp').oninput = ev => {
  const e = S.ed; if (!e) return; if (simpPushed !== e) { edPush(); simpPushed = e; }
  const r = simpRange(e), out = simplifyModel(e, +ev.target.value, r);
  if (r) { nselClear(); for (let i = out[0]; i <= out[1]; i++) nselAdd(e.id, i); }          // the stretch stays highlighted, on its new nodes
  e.seg = null; renderEditor(); drawEditHits();
};
$('#edsimp').onchange = () => { if (S.ed && simpPushed === S.ed) edSave(0); simpPushed = null; };
document.querySelectorAll('#edsegmode button').forEach(b => b.onclick = () => S.ed && setEdSegs(+b.dataset.s));
$('#eddone').onclick = () => { S.ed = null; nselClear(); renderEditor(); drawEditHits(); };
$('#eddelete').onclick = async () => {
  if (nselCount() || S.laneSel) return deleteSelectedNodes();          // a highlighted stretch (or one of its tracks) goes; otherwise the whole track
  const rec = S.ed && S.editsView.find(x => x.id === S.ed.id); if (!rec) return;
  clearTimeout(edTimer); edTimer = null; const e = S.ed; nselClear(); S.ed = null; renderEditor(); commitCut([{rec, op: e.op, scope: e.scope, results: []}]);
  say('<div class="good">Track deleted. Ctrl+Z brings it back.</div>');
};

document.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA') return;
  if ((e.key === 'p' || e.key === 'P') && (S.tool === 'draw' || S.tool === 'parallel') && !e.ctrlKey && !e.metaKey) setTool(S.tool === 'draw' ? 'parallel' : 'draw');
  if (S.tool === 'parallel' && !e.ctrlKey && !e.metaKey) { if (e.key === 'f' || e.key === 'F') parFlip(); if (e.key === 'Enter') parAdd(); }
  if ((e.key === 'Delete' || e.key === 'Backspace') && !S.draft.length && ((selTool() && (nselCount() || S.laneSel)) || bpSelCount())) { e.preventDefault(); deleteSelectedNodes(); }
  if (e.key === 'Enter' && (S.tool === 'draw' || S.tool === 'erase')) stopDraft();
  if ((e.key === 'b' || e.key === 'B') && !e.ctrlKey && !e.metaKey && S.blueprints.length) buildBlueprints();
  if (S.tool === 'draw' && /^[1-4]$/.test(e.key) && !e.ctrlKey && !e.metaKey) setTracks(+e.key);
  if (S.tool === 'draw' && (e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey && S.tracks > 1) $('#hudside').click();
  if (S.tool === 'draw' && !nselCount() && (e.key === '[' || e.key === ']')) { S.spacing = Math.max(2, Math.min(60, S.spacing + (e.key === ']' ? 0.5 : -0.5))); syncHud(); renderDraft(); }
  if (e.key === 'Backspace' && S.draft.length) { e.preventDefault(); popDraft(); if (!S.draft.length) S.tan.start = null; renderDraft(); }
  if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); if (S.tool === 'erase' || S.tool === 'restore' || (S.tool === 'adopt' && !S.ed) || S.tool === 'trail') { undoEditOp(); } else if ((S.tool === 'draw' || S.tool === 'erase') && S.draft.length) { popDraft(); if (!S.draft.length) S.tan.start = null; renderDraft(); } else if (S.tool === 'draw' && S.lastEditAct === 'ops' && S.edOps.length) undoEditOp(); else if (S.tool !== 'trace' && S.tool !== 'edit' && bpUndo()) { } else if (nodeTool()) { if (S.edOps.length && (S.lastEditAct === 'ops' || !(S.ed && S.ed.hist.length))) undoEditOp(); else if (S.ed) edUndo(); } else $('#undo').click(); }
  if ((e.ctrlKey || e.metaKey) && e.key === 's' && S.tool === 'trace') { e.preventDefault(); saveNow(); }
});

// Esc goes one step back, whatever is open: each part of the tracer puts its own steps in S.back (a function that undoes its innermost step, and says whether there was one), and only one is taken
S.back = [
  () => { const p = map._popup; if (!p || !p.isOpen()) return false; map.closePopup(); return true; },
  () => { if (!S.segSel.length) return false; S.segSel = []; renderSegSel(); return true; },
  () => { if (!S.draft.length) return false; stopDraft(); S.draftLayer.clearLayers(); return true; },          // what was drawn stays, as a blueprint
  () => { if (S.tool !== 'parallel' || !S.par) return false; parAdd(); return true; },
  () => { if (!nselCount() && !S.laneSel && !bpSelCount()) return false; nselClear(); renderEditor(); drawEditHits(); return true; },
  () => { if (!S.ed) return false; S.ed = null; renderEditor(); drawEditHits(); return true; },
  () => { if (S.tool !== 'trace' || !S.sel) return false; deselect(); return true; },
];
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || e.defaultPrevented) return;
  const f = e.target.closest && e.target.closest('textarea, select, input:not([type=checkbox]):not([type=radio]):not([type=range])'), form = f && f.closest('.dnew');
  if (f && !(form && [...form.querySelectorAll('input, textarea')].every(x => !x.value))) return f.blur();          // out of the box being typed in first (a form with nothing in it yet is closed at once)
  if (S.back.some(step => step())) return;
  if (S.tool !== 'trace') setTool('trace');          // nothing left to step out of here: out of the tool
});

// Erase / Restore: hides or brings back OSM track; Show erased draws erased track dashed red
S.showErased = false;
function syncErased() { const b = $('#showErased'); if (b) b.classList.toggle('on', S.showErased || S.tool === 'restore'); refreshGraph(false); }
$('#showErased').onclick = () => { S.showErased = !S.showErased; syncErased(); refreshGraph(true); };
function say(html) { $('#routeinfo').innerHTML = html; }
async function segmentOp(kind, body) {
  try {
    const r = await api('/api/edits/' + kind, {method: 'POST', body: {scope: S.mapName, ...body}});
    if (kind === 'adopt') {
      if (!r.created.length) { say(`<div class="warn">${esc(r.error || 'No track there.')}</div>`); return; }
      S.edOps.push({restore: [], created: r.created.map(x => x.id)}); S.lastEditAct = 'ops';
      const models = (r.edits || [r.edit]).filter(Boolean).map(modelOf), update = [];
      models.forEach(m => { simplifyModel(m, SIMPLIFY_M); const body = editBody(m); update.push({id: m.id, op: m.op, scope: m.scope, ...body}); });          // a few smooth curve points instead of a node every few metres
      let first = r.edit;
      try { const r2 = await api('/api/edits/batch', {method: 'PUT', body: {update}}); first = (r2.edits || []).find(x => x.id === models[0].id) || first; } catch (err) { say(`<div class="bad">Simplifying the curves failed: ${esc(err.message)}</div>`); }
      afterEditChange(); selectEdit(first);                  // still in Reshape: the new track is open, its nodes ready to drag
      say(`<div class="good">${models.length > 1 ? `${models.length} tracks are` : 'That track is'} now editable as smooth curves: drag the points to reshape${models.length > 1 ? ' (click another to edit it)' : ''}; the Simplify slider sets how many points there are. Ctrl+Z undoes it.</div>`);
      return;
    }

    if (kind === 'erase') {
      if (!r.edit) { say(`<div class="warn">${esc(r.error || 'No track there to erase.')}</div>`); return; }
      S.edOps.push({restore: [], created: [r.edit.id]}); say(`<div class="good">Erased ${fmtLen(r.removed_m)} of track. Ctrl+Z undoes it.</div>`);
    } else {
      if (!r.undo.length) { say(`<div class="warn">${esc(r.error || 'No erased track on this map between those points.')}</div>`); return; }
      S.edOps.push({restore: r.undo, created: []}); say(`<div class="good">Restored ${fmtLen(r.restored_m)} of track.</div>`);
    }

    S.lastEditAct = 'ops'; if (kind !== 'erase') afterEditChange();
  } catch (err) { say(`<div class="bad">${kind} failed: ${esc(err.message)}</div>`); }
}

// Erase / Restore / Reshape: click track to select it junction to junction (Shift+click adds or drops a stretch), drag the round ends along the track to shorten or lengthen it, then act on the whole selection
S.pickLayer = L.layerGroup().addTo(map); S.segLayer = L.layerGroup().addTo(map); S.segSel = []; let pickT = null, pickSeq = 0, hoverRun = null, segDragAt = 0;
const pickRadius = ll => 12 * 156543.03392 * Math.cos(ll.lat * Math.PI / 180) / Math.pow(2, map.getZoom());
function clearPick() { clearTimeout(pickT); pickSeq++; S.pickLayer.clearLayers(); hoverRun = null; }
function eraseReset() { clearPick(); if (!segTool() && S.segSel && S.segSel.length) { S.segSel = []; renderSegSel(); } }
function segTool() { return S.tool === 'erase' || S.tool === 'restore' || S.tool === 'adopt'; }
const SEGCOL = {erase: '#ff5d5d', restore: '#38bdf8', adopt: '#f59e0b'}, SEGNAME = {erase: 'Erase', restore: 'Restore', adopt: 'Reshape'};
const runLen = pts => pts.reduce((a, p, i) => i ? a + map.distance(pts[i - 1], p) : 0, 0);
// where a point falls on a path: segment k, the point on it and how far away it is in pixels
function projectOn(pts, ll) {
  const P = map.latLngToLayerPoint(ll); let best = null;
  for (let k = 0; k + 1 < pts.length; k++) {
    const a = map.latLngToLayerPoint(pts[k]), b = map.latLngToLayerPoint(pts[k + 1]), dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy;
    const t = L2 ? Math.max(0, Math.min(1, ((P.x - a.x) * dx + (P.y - a.y) * dy) / L2)) : 0, d = Math.hypot(a.x + t * dx - P.x, a.y + t * dy - P.y);
    if (!best || d < best.d) best = {k, t, d, pt: [pts[k][0] + (pts[k + 1][0] - pts[k][0]) * t, pts[k][1] + (pts[k + 1][1] - pts[k][1]) * t]};
  }

  return best;
}

async function stretchAt(ll) {
  try { const r = await api('/api/edits/stretch?' + q({lat: ll.lat, lng: ll.lng, radius_m: pickRadius(ll)})); return r.pts; } catch (_) { return null; }
}

function renderSegSel() {
  S.segLayer.clearLayers();
  S.segSel.forEach(run => {
    const casing = L.polyline(run.pts, {color: '#111827', weight: 11, opacity: .55, interactive: false, renderer: editRenderer}).addTo(S.segLayer);
    const line = L.polyline(run.pts, {color: '#ffd23f', weight: 7, opacity: .95, interactive: false, renderer: editRenderer}).addTo(S.segLayer);
    [0, 1].forEach(end => {
      const at = () => run.pts[end ? run.pts.length - 1 : 0];
      const mk = L.marker(at(), {draggable: true, zIndexOffset: 900, keyboard: false, icon: L.divIcon({className: 'seghandle', iconSize: [14, 14]})}).addTo(S.segLayer);
      mk.bindTooltip('Drag along the track to shorten or lengthen', {direction: 'top', offset: [0, -8]});
      let preview = null, seq = 0, timer = null;
      const show = pts => { preview = pts; casing.setLatLngs(pts); line.setLatLngs(pts); };
      mk.on('dragstart', () => { segDragAt = Date.now(); clearPick(); });
      mk.on('drag', ev => {
        segDragAt = Date.now();
        const ll = ev.latlng, pr = projectOn(run.pts, ll), my = ++seq;
        if (pr && pr.d < 14) {                                                   // back along the selection: shorter
          const pts = end ? run.pts.slice(0, pr.k + 1).concat([pr.pt]) : [pr.pt].concat(run.pts.slice(pr.k + 1));
          if (runLen(pts) >= 3) show(pts);
          return;
        }

        clearTimeout(timer); timer = setTimeout(async () => {                    // past its end: on along the track to the cursor
          const e0 = at();
          try {
            const r = await api('/api/edits/pick_path?' + q({lat: ll.lat, lng: ll.lng, radius_m: pickRadius(ll), alat: e0[0], alng: e0[1]}));
            if (my !== seq || !r.pts || r.pts.length < 2) return;
            show(end ? run.pts.concat(r.pts.slice(1)) : r.pts.slice().reverse().concat(run.pts.slice(1)));
          } catch (_) {}
        }, 40);
      });

      mk.on('dragend', () => { segDragAt = Date.now(); clearTimeout(timer); seq++; if (preview) run.pts = preview; renderSegSel(); });
    });
  });

  segBar();
}

function segBar() {
  if (!segTool()) return;
  if (!S.segSel.length) { say(`<div class="muted">Click track to select it from junction to junction; Shift+click adds more. Then drag the round ends along the track to shorten or lengthen it.</div>` + (S.tool === 'adopt' ? `<div class="muted">Custom track: drag its nodes, or Shift+drag a box round several to move, delete (Delete) or simplify them (the Simplify slider).</div>` : '')); return; }
  const m = S.segSel.reduce((a, r) => a + runLen(r.pts), 0), n = S.segSel.length;
  say(`<div class="segbar"><b>${n} stretch${n > 1 ? 'es' : ''} · ${fmtLen(m)}</b><span class="btns">` +
      ['erase', 'adopt', 'restore'].map(k => `<button data-a="${k}" class="${k === S.tool ? 'primary' : ''}" title="${{erase: 'Erase the selected track (Delete)', adopt: 'Turn the selected track into smooth custom track to drag into a new shape (R)', restore: 'Bring back erased track within the selection'}[k]}">${SEGNAME[k]}</button>`).join('') +
      `<button data-a="clear" title="Clear the selection (Esc)">Clear</button></span></div><div class="muted">Shift+click adds or drops a stretch · drag the round ends to trim or extend</div>`);
  document.querySelectorAll('#routeinfo .segbar button').forEach(b => b.onclick = () => segAct(b.dataset.a));
}

function segAct(kind) {
  if (kind === 'clear') { S.segSel = []; renderSegSel(); return; }
  if (!S.segSel.length) return;
  const runs = S.segSel.map(r => r.pts); S.segSel = []; renderSegSel();
  if (kind !== 'erase') { segmentOp(kind, {runs}); return; }
  cutBegin(); hideTrack(runs); cutChanged(); segmentOp(kind, {runs}).finally(cutEnd);          // off the map at once; back again should it fail
}

map.on('mousemove', e => {
  if (!segTool() || Date.now() - segDragAt < 300) return;
  clearTimeout(pickT); const seq = ++pickSeq, col = SEGCOL[S.tool];
  pickT = setTimeout(async () => {
    const pts = await stretchAt(e.latlng);
    if (seq !== pickSeq) return;
    S.pickLayer.clearLayers(); hoverRun = pts ? {pts, at: e.latlng} : null;
    if (pts) L.polyline(pts, {color: col, weight: 6, opacity: .55, interactive: false, renderer: editRenderer}).addTo(S.pickLayer);
  }, 70);
});

map.on('mouseout', clearPick);
map.on('click', async e => {
  if (!segTool() || Date.now() - segDragAt < 300 || Date.now() - (S.edBoxAt || 0) < 300 || Date.now() - (S.edHitAt || 0) < 300) return;
  const shift = e.originalEvent.shiftKey || e.originalEvent.ctrlKey || e.originalEvent.metaKey;
  const hit = S.segSel.findIndex(r => { const p = projectOn(r.pts, e.latlng); return p && p.d < 10; });
  if (shift && hit >= 0) { S.segSel.splice(hit, 1); renderSegSel(); return; }          // Shift+click a selected stretch: drop it
  const pts = hoverRun && map.distance(hoverRun.at, e.latlng) < pickRadius(e.latlng) / 3 ? hoverRun.pts : await stretchAt(e.latlng);
  if (!pts) { if (!shift) { S.segSel = []; renderSegSel(); if (nodeTool() && (S.ed || nselCount())) { nselClear(); S.ed = null; renderEditor(); drawEditHits(); } } return; }
  S.segSel = shift ? S.segSel.concat([{pts}]) : [{pts}]; renderSegSel();
});

window.addEventListener('keydown', e => {
  if (!segTool() || (e.target.closest && e.target.closest('input, select, textarea')) || e.ctrlKey || e.metaKey || e.altKey) return;
  if ((e.key === 'Delete' || e.key === 'Backspace') && S.segSel.length && !(nodeTool() && (nselCount() || S.laneSel)) && !bpSelCount()) { e.preventDefault(); segAct('erase'); }
  else if ((e.key === 'r' || e.key === 'R') && S.segSel.length) { e.preventDefault(); segAct('adopt'); }
});
// "Undo last edit" (the most recent draw / erase, on either map)
async function loadEdits() {
  const r = await api('/api/edits');
  $('#undoEdit').disabled = !r.count;
}

$('#undoEdit').onclick = async () => {
  await api('/api/edits/last', {method: 'DELETE'}); S.editVer = (S.editVer ?? 0) + 1;
  clearLegCache(); await loadEdits(); refreshGraph(true); refreshEdits(); loadCatalog(); scheduleRoute(0);
};

// Trail: OSM trails, paths and old railways (not track) from Overpass; hover one to see where it runs, click to lay custom track exactly over it, joined to track where its ends meet track
S.trails = new Map(); S.trailLayer = L.layerGroup().addTo(map); S.trailHoverLayer = L.layerGroup().addTo(map); S.trailHover = null;
const TRAIL_MIN_ZOOM = 14, TRAIL_JOIN_M = 8;
let trailSeq = 0, trailBox = null, trailRenderer = null, trailRetry = null;
const trailHint = t => { $('#trailhint').textContent = t; };
const samePt = (p, r) => p[0] === r[0] && p[1] === r[1];
async function loadTrails() {
  clearTimeout(trailRetry);
  if (S.tool !== 'trail') return;
  if (map.getZoom() < TRAIL_MIN_ZOOM) { trailSeq++; S.trails = new Map(); trailBox = null; S.trailLayer.clearLayers(); trailHover(null); trailHint(`Zoom in to ${TRAIL_MIN_ZOOM} or more to see trails, paths and old railways`); return; }
  const b = map.getBounds(); if (trailBox && trailBox.contains(b)) return;
  const pb = b.pad(0.3), my = ++trailSeq; trailHint('Loading trails, paths and old railways from OpenStreetMap…');
  let r;
  try { r = await api('/api/osm_trails?' + q({bbox: [pb.getSouth(), pb.getWest(), pb.getNorth(), pb.getEast()].map(x => x.toFixed(6)).join(',')}), {timeout: 240000}); }
  catch (e) { if (my === trailSeq) trailHint('OpenStreetMap (Overpass) did not answer: ' + e.message + ' · move the map to try again'); return; }
  if (my !== trailSeq || S.tool !== 'trail') return;
  if (r.error === 'zoom in') { trailHint('Zoom in further to load trails'); return; }
  S.trails = new Map(r.items.map(w => { let a = 90, b2 = -90, c = 180, d = -180; for (const p of w.p) { a = Math.min(a, p[0]); b2 = Math.max(b2, p[0]); c = Math.min(c, p[1]); d = Math.max(d, p[1]); } w.bb = [a, b2, c, d]; return [w.id, w]; }));
  const was = S.trailHover && S.trailHover.id; trailBox = r.pending ? null : pb; drawTrails(); if (was && S.trails.has(was)) trailHover(S.trails.get(was));
  if (r.pending) trailRetry = setTimeout(loadTrails, r.error ? 8000 : 2500);          // the server is still asking OpenStreetMap: look again shortly
  trailHint(r.error ? r.error + ': trying again…' : r.pending ? `Loading trails from OpenStreetMap (Overpass)… ${r.items.length ? r.items.length + ' ways so far' : 'this can take a minute'}` : r.items.length ? 'Hover a trail, path or old railway; click to lay track over it (Ctrl+Z undoes)' : 'No trails, paths or old railways here');
}

const trailCol = w => /railway$/.test(w.k) ? '#a855f7' : '#0891b2';
function drawTrails() {
  trailRenderer = trailRenderer || L.canvas({pane: 'draftPane', padding: 0.3});
  S.trailLayer.clearLayers(); trailHover(null);
  for (const w of S.trails.values()) L.polyline(w.p, {renderer: trailRenderer, color: trailCol(w), weight: 2.5, opacity: .75, dashArray: '3 4', interactive: false}).addTo(S.trailLayer);
}

// the trail way under the cursor, or null
function trailAt(ll) {
  const lat0 = ll.lat, mpp = 156543.03392 * Math.cos(lat0 * Math.PI / 180) / Math.pow(2, map.getZoom()), rad = SNAP_PX * mpp, qq = toXY([ll.lat, ll.lng], lat0), dLat = rad / M_LAT, dLon = dLat / Math.cos(lat0 * Math.PI / 180);
  let best = null, bd = rad;
  for (const w of S.trails.values()) {
    if (w.bb[1] < ll.lat - dLat || w.bb[0] > ll.lat + dLat || w.bb[3] < ll.lng - dLon || w.bb[2] > ll.lng + dLon) continue;
    for (let i = 0; i < w.p.length - 1; i++) {
      const A = toXY(w.p[i], lat0), B = toXY(w.p[i + 1], lat0), dx = B[0] - A[0], dy = B[1] - A[1], L2 = dx * dx + dy * dy;
      const t = L2 ? Math.max(0, Math.min(1, ((qq[0] - A[0]) * dx + (qq[1] - A[1]) * dy) / L2)) : 0, d = Math.hypot(qq[0] - A[0] - dx * t, qq[1] - A[1] - dy * t);
      if (d < bd) { bd = d; best = w; }
    }
  }

  return best;
}

// nearest point on track (OSM or custom) within maxM metres of p, or null
function nearTrackPt(p, maxM) {
  const lat0 = p[0], qq = toXY(p, lat0), dLat = maxM / M_LAT, dLon = dLat / Math.cos(lat0 * Math.PI / 180); let best = null, bd = maxM;
  const scan = pts => {
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      if (Math.max(a[0], b[0]) < p[0] - dLat || Math.min(a[0], b[0]) > p[0] + dLat || Math.max(a[1], b[1]) < p[1] - dLon || Math.min(a[1], b[1]) > p[1] + dLon) continue;
      const A = toXY(a, lat0), B = toXY(b, lat0), dx = B[0] - A[0], dy = B[1] - A[1], L2 = dx * dx + dy * dy;
      const t = L2 ? Math.max(0, Math.min(1, ((qq[0] - A[0]) * dx + (qq[1] - A[1]) * dy) / L2)) : 0, d = Math.hypot(qq[0] - A[0] - dx * t, qq[1] - A[1] - dy * t);
      if (d < bd) { bd = d; best = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; }
    }
  };

  for (const it of S.graphItems || []) scan(it.p);
  for (const e of S.editsView || []) if (e.op === 'add_track') (e._lanes || []).forEach(scan);
  return best;
}

// the hovered way and the ways it carries on into, end to end, up to a fork, a crossing way, track or the end of what is loaded
function trailChain(w0) {
  const pts = w0.p.slice(), seen = new Set([w0.id]), names = new Set([w0.n].filter(Boolean));
  const grow = (end, atStart) => {
    let cur = w0, e = end;
    for (;;) {
      const at = e === 'a' ? cur.p[0] : cur.p[cur.p.length - 1], ids = cur[e];
      if (cur['x' + e] || !ids.length || nearTrackPt(at, 1.5)) break;
      let cands = ids.map(id => S.trails.get(id)).filter(Boolean);
      if (cands.length < ids.length) break;
      if (cands.length > 1) cands = cands.filter(x => x.k === w0.k && x.n === w0.n);
      if (cands.length !== 1 || seen.has(cands[0].id)) break;
      const nx = cands[0], fwd = samePt(nx.p[0], at), seg = fwd ? nx.p : nx.p.slice().reverse(); seen.add(nx.id); if (nx.n) names.add(nx.n);
      if (atStart) pts.unshift(...seg.slice(1).reverse()); else pts.push(...seg.slice(1));
      cur = nx; e = fwd ? 'b' : 'a';
    }
  };

  grow('b', false); grow('a', true);
  const j0 = nearTrackPt(pts[0], TRAIL_JOIN_M), j1 = nearTrackPt(pts[pts.length - 1], TRAIL_JOIN_M);
  if (j0) { if (map.distance(j0, pts[0]) > 0.5) pts.unshift(j0); else pts[0] = j0; }
  if (j1) { if (map.distance(j1, pts[pts.length - 1]) > 0.5) pts.push(j1); else pts[pts.length - 1] = j1; }
  return {pts, ids: seen, name: [...names].join(' / '), kind: w0.k, s: !!j0, e: !!j1};
}

function trailHover(w) {
  if (S.trailHover && w && S.trailHover.id === w.id) return;
  S.trailHoverLayer.clearLayers(); S.trailHover = null;
  if (!w) return;
  const c = trailChain(w); S.trailHover = {id: w.id, c};
  L.polyline(c.pts, {renderer: draftRenderer, color: '#ffd23f', weight: 9, opacity: .55, interactive: false}).addTo(S.trailHoverLayer);
  L.polyline(c.pts, {renderer: draftRenderer, color: '#43c37a', weight: 4, opacity: .9, dashArray: '8 6', interactive: false}).addTo(S.trailHoverLayer);
  [[c.pts[0], c.s], [c.pts[c.pts.length - 1], c.e]].forEach(([p, j]) => L.circleMarker(p, {renderer: draftRenderer, radius: 6, color: j ? '#12a150' : '#f59e0b', weight: 2, fillColor: '#fff', fillOpacity: 1, interactive: false}).addTo(S.trailHoverLayer));
  trailHint(`${c.name ? `${c.name} (${c.kind})` : c.kind} · ${fmtLen(runLen(c.pts))} · ${c.s && c.e ? 'joins track at both ends' : c.s || c.e ? 'joins track at one end' : 'does not reach track'} · click to lay track over it`);
}

async function trailClick(ll) {
  const w = trailAt(ll); if (!w) return;
  const c0 = S.trailHover && S.trailHover.id === w.id ? S.trailHover.c : trailChain(w), c = {...c0, pts: c0.pts.slice()};
  trailHint('Laying track…');
  for (const end of ['s', 'e']) {          // an end beyond the track loaded on screen: the server knows whether it meets track
    if (c[end]) continue;
    const k = end === 's' ? 0 : c.pts.length - 1;
    try { const r = await api('/api/snap?' + q({map: S.mapName, lat: c.pts[k][0], lng: c.pts[k][1], max_m: TRAIL_JOIN_M})); if (r.point) { const j = [r.point[0], r.point[1]]; if (map.distance(j, c.pts[k]) > 0.5) end === 's' ? c.pts.unshift(j) : c.pts.push(j); else c.pts[k] = j; c[end] = true; } } catch (_) {}
  }

  const ctrl = simplifyXY(c.pts.filter((p, i) => !i || !samePt(p, c.pts[i - 1])), 0.3);          // the trail's own shape: a node at each bend, no smoothing (the Simplify slider can do that later)
  if (ctrl.length < 2) return;
  const edit = {op: 'add_track', scope: S.mapName, name: c.name, coords: ctrl, ctrl, segs: ctrl.slice(1).map(() => 0), curve: false, snap_s: c.s, snap_e: c.e, tracks: 1, spacing: 4.5, anchor: 'center'};
  try {
    const r = await api('/api/edits/batch', {method: 'POST', body: {edits: [edit]}});
    S.edOps.push({restore: [], created: r.edits.map(x => x.id)}); S.lastEditAct = 'ops';
    const bad = (r.health || []).filter(h => !h.ok);
    const msg = `Laid ${fmtLen(runLen(c.pts))} of track over ${c.name || 'the ' + c.kind} on the ${S.mapName === 'present' ? 'Present' : 'Future'} map, ${c.s && c.e ? 'joined to track at both ends' : c.s || c.e ? 'joined to track at one end' : 'not joined to any track'}. Ctrl+Z undoes it; Select it to smooth or reshape.`;
    say(`<div class="good">${msg}</div>` + (bad.length ? `<div class="warn">It has a free end (not joined to any track).</div>` : '')); trailHover(null); trailHint(msg);
  } catch (err) { say(`<div class="bad">Laying track failed: ${esc(err.message)}</div>`); }

  afterEditChange();
}

map.on('mousemove', e => { if (S.tool === 'trail' && map.getZoom() >= TRAIL_MIN_ZOOM) trailHover(trailAt(e.latlng)); });
map.on('moveend', loadTrails);

// Track overlay: canvas-drawn fixed tiles, swapped in without clearing
const gTiles = new Map();
// Zoomed out outside the drawing tools nothing snaps to the track, so tiles drop points under a third of a pixel apart
const DRAW_TOOLS = ['draw', 'parallel', 'trail', 'edit', 'erase', 'restore', 'adopt', 'direction', 'nogo', 'only'];
const tileLod = z => z <= 12 && !DRAW_TOOLS.includes(S.tool) ? 1 : 0;
async function loadTiles(pb, z, er, ver, seq) {
  z = Math.min(z, 13);
  const lod = tileLod(z), sz = 0.02 * 2 ** Math.max(0, 13 - z), i0 = Math.floor(pb.getSouth() / sz), i1 = Math.floor(pb.getNorth() / sz), j0 = Math.floor(pb.getWest() / sz), j1 = Math.floor(pb.getEast() / sz);
  const jobs = [], todo = [], cy = (pb.getSouth() + pb.getNorth()) / 2, cx = (pb.getWest() + pb.getEast()) / 2;
  for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
    const k = `${S.mapName}:${ver}:${er}:${z}:${lod}:${i}:${j}`;
    if (!gTiles.has(k)) todo.push({k, i, j, d: Math.hypot((i + .5) * sz - cy, (j + .5) * sz - cx)});
    jobs.push(k);
  }

  todo.sort((a, b) => a.d - b.d);
  let next = 0;                                                            // a few at a time, nearest the middle first, so the rest of the page is not starved
  const fetchTile = t => { const pr = api('/api/edge_tile?' + q({map: S.mapName, erased: er, z, lod, i: t.i, j: t.j})).catch(() => { if (gTiles.get(t.k) === pr) gTiles.delete(t.k); return null; }); gTiles.set(t.k, pr); return pr; };
  const worker = async () => { while (next < todo.length && seq === gSeq) await fetchTile(todo[next++]); };          // a newer view stops the rest
  await Promise.all([worker(), worker(), worker()]);
  if (seq !== gSeq) return null;
  const parts = await Promise.all(jobs.map(k => gTiles.get(k) || null)), keep = new Set(jobs);          // a tile that failed (the server busy) is null: the rest still draw, and it is asked for again
  if (gTiles.size > 400) {                       // only now, and never the tiles on screen: tiles of older edits go first, then the oldest
    for (const k of [...gTiles.keys()]) if (gTiles.size > 250 && !keep.has(k) && k.split(':')[1] !== String(ver)) gTiles.delete(k);
    for (const k of [...gTiles.keys()]) if (gTiles.size > 250 && !keep.has(k)) gTiles.delete(k);
  }

  const seen = new Set(), out = [], s = pb.getSouth(), n = pb.getNorth(), w = pb.getWest(), e = pb.getEast();
  out.missing = parts.some(x => !x);
  for (const part of parts) if (part) for (const it of part) {           // an edge crossing a tile edge comes with both tiles: keep it once, and only what is near the view
    const id = it.k + ':' + (it.id || it.p[0]);
    if (seen.has(id)) continue; seen.add(id);
    let a = 90, b = -90, c = 180, d = -180; for (const p of it.p) { if (p[0] < a) a = p[0]; if (p[0] > b) b = p[0]; if (p[1] < c) c = p[1]; if (p[1] > d) d = p[1]; }
    if (b >= s && a <= n && d >= w && c <= e) out.push(it);
  }

  return out;
}

const TRACK_SET = 24;
let gTimer, gRetry, gSeq = 0, gBox = null, gKey = '';
function refreshGraph(force) {
  clearTimeout(gTimer);
  gTimer = setTimeout(async () => {
    if (map.getZoom() % 1) return refreshGraph(force);          // flying somewhere: once it is there
    const low = map.getZoom() < GRAPH_MIN_ZOOM;
    $('#zoomhint').style.display = low ? 'block' : 'none';
    if (low) { if (S.graph.getLayers().length) S.graph.clearLayers(); gBox = null; return; }
    const b = map.getBounds(), er = S.showErased || S.tool === 'restore' ? 1 : 0, zt = Math.min(map.getZoom(), 13), k = [S.mapName, S.editVer ?? 0, er, zt, tileLod(zt)].join(':');
    if (!force && gBox && k === gKey && gBox.contains(b)) return;       // current data still covers the view
    const pb = b.pad(map.getZoom() <= 11 ? 0.2 : 0.5), seq = ++gSeq;          // zoomed out, a smaller margin: those tiles are big
    let items; try { items = await loadTiles(pb, map.getZoom(), er, S.editVer ?? 0, seq); } catch (e) { return; }
    if (seq !== gSeq || !items) return;
    cutSettled(); S.graphAll = items; drawGraph(items);
    if (S.pendClear && !keyMove) { S.pendClear = false; S.pendLayer.clearLayers(); }
    if (items.missing) { gBox = null; gKey = ''; clearTimeout(gRetry); gRetry = setTimeout(() => refreshGraph(true), 2000); return; }          // some track could not be fetched: try again shortly
    gBox = pb; gKey = k;
  }, 120);
}

function drawGraph(items) {
  items = trimItems(items); S.graphItems = items.filter(i => i.k === 'base');
  const next = L.layerGroup(), sets = new Map(), done = [];          // neighbouring track of one look is one shape, TRACK_SET pieces at most: quicker to add than a layer apiece, and what is off screen is still skipped
  for (const i of items) {
    const lr = ['subway', 'light_rail', 'tram'].includes(i.c);
    const st = S_SAT
      ? (i.k === 'added' ? {color: '#4ade80', weight: 4.5} : i.k === 'removed' ? {color: '#f87171', weight: 4, dashArray: '4 5'} : {color: lr ? '#e879f9' : '#38bdf8', weight: 3})
      : (i.k === 'added' ? {color: '#12a150', weight: 3.5} : i.k === 'removed' ? {color: '#e5484d', weight: 3.5, dashArray: '4 5'} : {color: lr ? '#9333ea' : '#2563eb', weight: 2.2});
    if (i.k === 'base' && (i.c === 'construction' || i.c === 'proposed')) { st.color = S_SAT ? '#fbbf24' : '#d97706'; st.dashArray = i.c === 'proposed' ? '3 6' : '8 5'; st.weight = S_SAT ? 3.2 : 2.6; }     // OSM / OpenRailwayMap track not built yet (Future map only)
    const k = i.k + JSON.stringify(st); if (!sets.has(k)) sets.set(k, {st, k: i.k, p: []}); const x = sets.get(k); x.p.push(i.p); if (x.p.length >= TRACK_SET) { done.push(x); sets.delete(k); }
  }
  for (const x of [...done, ...sets.values()].sort((a, b) => (a.k !== 'base') - (b.k !== 'base'))) L.polyline(x.p, {...x.st, opacity: 1, interactive: false, smoothFactor: 1, renderer: graphRenderer}).addTo(next);          // your own track on top

  next.addTo(map);                       // new layer is on screen before the old one goes
  const old = S.graph; S.graph = next; map.removeLayer(old);
}

let moveT = null;
map.on('moveend', () => { refreshGraph(false); clearTimeout(moveT); moveT = setTimeout(() => { if (S.tool !== 'trace' && S.tool !== 'stations' && S.tool !== 'dests') refreshEdits(); }, S.keys && S.keys.size ? 250 : 0); });

// WASD pans the camera (Shift = faster)
S.keys = new Set();
const PANKEYS = {w: [0, -1], a: [-1, 0], s: [0, 1], d: [1, 0]};
let panRaf = null, panLast = 0;
function panLoop(t) {
  const dt = Math.min(50, t - panLast) / 1000; panLast = t;
  let dx = 0, dy = 0; S.keys.forEach(k => { dx += PANKEYS[k][0]; dy += PANKEYS[k][1]; });
  if (dx || dy) {
    const sp = (S.shift || S.guides ? 4500 : 2000) * dt, len = Math.hypot(dx, dy);
    map.panBy([dx / len * sp, dy / len * sp], {animate: false});
    if (draftCursor && S.lastMouse) previewDraft(map.mouseEventToLatLng(S.lastMouse));          // keep the preview under the unmoved mouse
    panRaf = requestAnimationFrame(panLoop);
  } else panRaf = null;
}

const typing = e => ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName);
document.addEventListener('keydown', e => {
  const k = e.key.toLowerCase();
  if (typing(e) || e.ctrlKey || e.metaKey || e.altKey || !PANKEYS[k]) return;
  if (S.tool === 'trace' && k === 's' && false) return;
  S.keys.add(k); if (!panRaf) { panLast = performance.now(); panRaf = requestAnimationFrame(panLoop); }
  e.preventDefault();
});

document.addEventListener('keydown', e => {                    // Q zoom out · E zoom in
  if (typing(e) || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
  const k = e.key.toLowerCase();
  if (k === 'q') map.zoomOut(1); else if (k === 'e') map.zoomIn(1); else if (k === 'z') showRoute();
});

document.addEventListener('keyup', e => { S.keys.delete(e.key.toLowerCase()); });
window.addEventListener('blur', () => S.keys.clear());
map.getContainer().addEventListener('mousemove', e => { S.lastMouse = e; });

// Report / status
async function loadStatus() {
  const s = await api('/api/status');
  const gi = $('#graphinfo'), full = `Graph: ${s.graph} · ${Number(s.edges).toLocaleString()} edges` + (s.has_kinds ? ` · ${Number(s.future_track).toLocaleString()} planned / under construction` : ' · re-run setup/update to include planned and under-construction track');
  gi.textContent = ''; gi.hidden = true; $('#maintbtn').title = 'OSM update report · ' + full; $('#maintbtn').setAttribute('aria-label', 'OSM update report');
  const r = s.report;
  $('#report').innerHTML = `<div class="rgraph">${full}</div>` + (!r || !r.when ? 'No OSM update recorded yet.' :
    `Last update ${r.when.slice(0, 10)} from ${r.source}<br>` +
    `${(r.edits || []).filter(e => e.status !== 'ok').length} edit(s) need attention · ${(r.routes_changed || []).length} route(s) changed · ${(r.routes_failed || []).length} failed`);
}

// Re-routes every line on both maps: the server works through them in the background, and the page shows how far it has got
const clock = s => s < 60 ? `${Math.round(s)}s` : `${Math.floor(s / 60)}m ${String(Math.round(s % 60)).padStart(2, '0')}s`;
function showRefreshAll(j) {
  const box = $('#refreshprog'), left = j.done > 2 && j.running ? j.elapsed / j.done * (j.total - j.done) : null;
  box.hidden = S.refreshHidden && j.running; box.classList.toggle('done', !j.running && !j.error && !j.stopped); const st = $('#refreshstop'); st.hidden = !j.running; if (!j.running) { st.disabled = false; st.textContent = 'Stop'; } st.onclick = async () => { st.disabled = true; st.textContent = 'Stopping…'; if (await askStop(j.op) === null) { st.disabled = false; st.textContent = 'Stop'; } }; box.classList.toggle('failed', !!j.error);
  box.querySelector('b').textContent = j.running ? 'Refreshing every line' : j.stopped ? 'Refresh stopped' : j.error ? 'Refresh failed' : 'Every line refreshed';
  box.querySelector('i').style.width = (j.total ? j.done / j.total * 100 : 0) + '%';
  box.querySelector('.txt').textContent = !j.total ? 'Starting…' : `${j.done} of ${j.total} lines · ${clock(j.elapsed)}` + (left != null ? ` · about ${clock(left)} left` : '');
  box.querySelector('.name').textContent = j.error || (j.stopped ? 'Every line is as it was' : j.result ? `${j.result.changed} changed · ${j.result.bad.length} with problems` : j.name);
}

async function watchRefreshAll() {
  if (S.refreshingAll) return;
  S.refreshingAll = true; S.refreshHidden = false; document.querySelectorAll('.refreshAll').forEach(b => { b.disabled = true; b.textContent = 'Refreshing every line…'; });
  $('#refreshAffected').disabled = true;
  let j = {};
  for (let fails = 0; ;) {          // a dropped request or two is not the end of the run
    try { j = await api('/api/compile'); fails = 0; showRefreshAll(j); if (!j.running) break; } catch (e) { if (++fails > 30) { j = {error: e.message}; showRefreshAll(j); break; } }
    await new Promise(r => setTimeout(r, 1000));
  }

  S.refreshingAll = false; document.querySelectorAll('.refreshAll').forEach(b => { b.disabled = false; b.textContent = 'Refresh every line'; });
  if (j.result) afterRefresh(j.result, 'Refreshed every line'); else updateDirty();
}

async function refreshAll() {
  if (S.refreshingAll || !await askYes('Refresh every line?', 'Every line on both maps is routed again from its stops and waypoints.\n\nThis can take a while. Track edits wait until it is done, and closing this page does not stop it.', 'Refresh') || S.refreshingAll) return;
  await saveNow();
  try { await api('/api/compile', {method: 'POST', body: {}}); } catch (e) {}          // one already running: this shows it
  watchRefreshAll();
}

document.querySelectorAll('.refreshAll').forEach(b => b.onclick = refreshAll);
$('#refreshprog button').onclick = () => { S.refreshHidden = S.refreshingAll; $('#refreshprog').hidden = true; };
api('/api/compile').then(j => { if (j.running) watchRefreshAll(); }).catch(() => {});          // a run started before the page was opened

window.addEventListener('beforeunload', e => { saveNow(); if (S.saving || S.refreshingAll) { e.preventDefault(); e.returnValue = ''; } });         // closing mid-save or mid-refresh asks first

// Refresh every line the track changed this session may affect
async function updateDirty() {
  try {
    const d = await api('/api/dirty'), b = $('#refreshAffected'); if (S.affected) return;
    b.disabled = !d.changed || !!S.refreshingAll; b.textContent = d.changed ? `Refresh affected lines (${d.lines})` : 'Refresh affected lines';
    b.title = d.changed ? `Track or platform groups changed since the last refresh. Lines that pass near that track, could now route through it, or use those groups will be re-routed from their waypoints:\n` + d.names.join('\n') + (d.lines > d.names.length ? '\n…' : '') : 'Nothing changed since the last refresh.';
  } catch (e) {}
}

function showChanged(list) {              // the lines whose route changed, to open one by one and check (opened ones dim)
  const box = $('#changedlist'); box.textContent = ''; box.hidden = !list.length; if (!list.length) return;
  box.append(el('div', 'op', `Changed lines (${list.length})`));
  for (const x of list) {
    const p = S.catalog.find(c => key(c) === key(x)); if (!p) continue;
    const d = el('div', 'pat'); d.append(el('span', 'dot ' + dotClass(p)), el('span', '', `${x.operator} — ${x.line} — ${x.pattern}`), el('span', 'cat', FUT(p.category) ? 'Future' : 'Present'));
    d.onclick = () => { d.classList.add('seen'); selectPattern(p); };
    box.append(d);
  }
}

$('#refreshAffected').onclick = async () => {
  const b = $('#refreshAffected');
  if (S.affected) { b.disabled = true; b.textContent = 'Stopping…'; if (await S.affected.stop() === null && S.affected) { b.disabled = false; b.textContent = 'Stop refreshing'; } return; }
  b.disabled = true; await saveNow(); if (S.affected) return;
  const job = S.affected = stoppable('/api/refresh_affected', {method: 'POST', body: {}, timeout: 1800000});
  b.disabled = false; b.textContent = 'Stop refreshing'; b.title = 'Stops it: every line stays as it was';
  try { const r = await job.done; S.affected = null; b.disabled = true; await afterRefresh(r); }
  catch (e) { S.affected = null; $('#routeinfo').innerHTML = e.stopped ? '<div class="muted">Refresh stopped: every line is as it was.</div>' : `<div class="bad">Refresh failed: ${esc(e.message)}</div>`; updateDirty(); }
};

async function afterRefresh(r, what = 'Refreshed') {          // a refresh's results shown, and the lines it changed listed to check
  $('#routeinfo').innerHTML = `<div class="good">${what}: ${r.count} line${r.count === 1 ? '' : 's'}, ${r.changed} changed.</div>` +
    r.bad.map(x => `<div class="bad">${x.pattern} [${x.category}]: ${x.warnings.join('; ')}</div>`).join('') + r.notes.map(x => `<div class="warn">${x.pattern} [${x.category}]: ${x.warnings.join('; ')}</div>`).join('');
  S.lastChanged = r.changed_lines;
  clearLegCache(); await loadCatalog(); updateDirty(); showChanged(S.lastChanged);
  if (S.sel && !S.dirty) reloadSelection();
}

// Rebuilds the points of curves saved by older versions (jittery sample points), same nodes and shape
async function smoothBuilt() {
  if (lsGet('tracerSmoothed', false)) return;          // once is enough: it reads every edit there is
  try {
    const list = await api('/api/edits/view?' + q({map: 'future', bbox: '-90,-180,90,180', limit: 100000})); let n = 0;
    for (const e of list) {
      if (e.op !== 'add_track' || !e.ctrl || !e.segs || !e.segs.some(Boolean) || (e.tans && e.tans.some(Boolean))) continue;          // older drawn tracks become splines only when edited
      const m = modelOf(e), {coords, idx} = buildCoords(m.ctrl, m.segs, m.tan, 5, m.tans);
      const same = coords.length === e.coords.length && coords.every((p, i) => Math.abs(p[0] - e.coords[i][0]) < 5e-6 && Math.abs(p[1] - e.coords[i][1]) < 5e-6);
      if (same) continue;
      const body = recBody(e); body.coords = coords; body.op = e.op; body.scope = e.scope;
      if (e.junctions && e.junctions.length) body.joins = [...new Set([0, coords.length - 1, ...e.junctions.map(i => idx[i])])].sort((a, b) => a - b);
      await api('/api/edits/' + e.id + '?quiet=1', {method: 'PUT', body}); n++;
    }

    if (n) { refreshGraph(true); refreshEdits(); }
    lsSet('tracerSmoothed', true);
  } catch (_) {}
}

// The next visit opens where this one ends: the same view, map, tab and route
const keepPlace = () => { const c = map.getCenter(); lsSet('tracerPlace', {at: [+c.lat.toFixed(6), +c.lng.toFixed(6), map.getZoom()], map: S.mapName, tool: showsNodes() ? 'draw' : S.tool, route: S.sel && key(S.sel)}); };
window.addEventListener('pagehide', keepPlace);
setMap(PLACE.map === 'future' ? 'future' : 'present', true); setTool('trace');
const allLoaded = document.readyState === 'complete' ? Promise.resolve() : new Promise(r => window.addEventListener('load', r, {once: true}));
const listed = loadCatalog();
Promise.all([listed, allLoaded]).then(() => {
  if (S.sel || S.tool !== 'trace') return;                      // something was opened meanwhile
  if (['draw', 'stations', 'dests'].includes(PLACE.tool)) return setTool(PLACE.tool);
  const p = PLACE.route && S.catalog.find(c => key(c) === PLACE.route); if (p) selectPattern(p);
}).catch(() => {});
Promise.all([listed, loadStatus(), loadEdits()]).finally(() => {          // the list and map first; background checks once the page is idle
  const idle = window.requestIdleCallback || (f => setTimeout(f, 1500));
  idle(() => updateDirty(), {timeout: 3000}); idle(() => smoothBuilt(), {timeout: 10000});
});
// accessibility: toggle buttons say whether they are on; icon-only buttons are named by their tooltip
const syncPressed = b => { if (b.closest('.seg, .tabs, .mapsw, .toggles')) b.setAttribute('aria-pressed', b.classList.contains('on') ? 'true' : 'false'); };
document.querySelectorAll('button').forEach(syncPressed);
new MutationObserver(ms => { for (const m of ms) if (m.target.tagName === 'BUTTON') syncPressed(m.target); }).observe(document.body, {subtree: true, attributes: true, attributeFilter: ['class']});
document.querySelectorAll('button.icon[title]:not([aria-label])').forEach(b => b.setAttribute('aria-label', b.title));