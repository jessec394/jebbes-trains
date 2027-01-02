'use strict';
// ── Destinations tool: the airports, venues and campuses, kept in the detailed map with the stations serving each ──
// Per venue: its place and picture, whether it is on the Present map, the Future map or both, and the stations serving it on each (the simplified map shows the venues without stations)
(function () {
  const box = $('#dstpanel');
  const D = {items: [], found: true, stations: [], sel: null, q: '', onlyOpen: false, pick: null, msg: '', make: null, mode: 'dests'};
  const P = {items: [], types: [], sel: null, q: '', make: null, loaded: false};          // the projects
  const RADIUS = {S: 'Small', M: 'Medium', L: 'Large', X: 'Extra large'};
  const gDest = L.layerGroup(), gSel = L.layerGroup(), R = L.svg({pane: 'draftPane'});
  const MAPS = {present: {field: 'stations', label: 'Present', color: '#ffd23f'}, future: {field: 'futureStations', label: 'Future', color: '#22d3ee'}};
  let active = false;
  const key = d => d.cat + '\u0001' + d.name;
  const cur = () => D.items.find(d => key(d) === D.sel);
  const km = (a, b) => map.distance(a, b);
  const SET = {present: 'Present', both: 'Both', future: 'Future'};
  const NEAR_M = 1000;          // stations this close are suggested; any other is added by clicking it on the map
  const on = (d, m) => d.setting === 'both' || d.setting === m;                           // is the venue on that map?
  const maps = d => Object.keys(MAPS).filter(m => on(d, m));
  const missing = d => maps(d).some(m => !d[MAPS[m].field].length);
  const stTitle = n => { const s = D.stations.find(x => x.name === n); return (s && (s.title || s.name)) || n; };
  // a station can serve a venue on a map only if it is on that map (its own setting, or that of one of its platforms)
  const stationOn = (s, m) => {
    const mp = s.maps || {}, own = mp[''] || 'both', pl = Object.keys(s.platforms || {});
    const vals = pl.length ? pl.map(p => mp[p] || own) : [own];
    return vals.some(v => v === 'both' || v === m);
  };
  // every station on that map is offered, whether or not a route stops there yet
  const suggest = (s, m) => stationOn(s, m);
  const say = t => { D.msg = t || ''; const m = box.querySelector('.dmsg'); if (m) m.textContent = D.msg; };

  document.addEventListener('toolchange', ev => {
    active = ev.detail === 'dests'; box.hidden = !active; $('#modebar').hidden = $('#modebar').hidden || active;
    if (active) { gSel.addTo(map); load(); }
    else { map.removeLayer(gSel); stopPick(); D.sel = P.sel = null; D.msg = ''; draw(); }
  });
  gDest.addTo(map); load();          // the destinations stay on the map in every tool
  S.back.push(() => {                                              // Esc, one step at a time: what is being added or picked, then what is open
    if (!active) return false;
    const pr = D.mode === 'projects';
    if (started(pr ? P : D)) { (pr ? P : D).make = null; map.getContainer().style.cursor = ''; }
    else if (!pr && D.pick) stopPick();
    else if (pr ? P.sel : D.sel) { (pr ? P : D).sel = null; draw(); }
    else return false;
    render(); return true;
  });

  // The form for a new one is open whenever none is selected, so the panel is never empty. What was filled in waits while one is looked at
  const BLANK = new Map([[D, () => ({name: '', cat: cats()[0] || '', setting: 'both', at: ''})], [P, () => ({name: '', type: 'Proposal', radius: 'S', description: '', link: '', image: '', at: ''})]]);
  const chosen = X => X === P ? pcur() : cur();
  const started = X => !!X.make && !chosen(X) && JSON.stringify(X.make) !== JSON.stringify(BLANK.get(X)());
  const newBtn = (X, what) => { const b = el('button', '', '＋ New'); b.title = what; b.onclick = () => { X.sel = null; D.msg = ''; stopPick(); draw(); render(); const f = box.querySelector('.dnew input'); if (f) f.focus(); }; return b; };
  const formFor = (X, form) => { if (!X.make || !started(X)) X.make = BLANK.get(X)(); box.append(form()); };

  async function load() {
    try {
      const [r, st] = await Promise.all([api('/api/destinations'), stationList()]);
      D.items = r.items; D.found = r.found; D.stations = st;
    } catch (e) { say('Could not load: ' + e.message); }
    draw(); render();
  }
  async function save(d, body) {
    try {
      const r = await api('/api/destination', {method: 'POST', body: {cat: d.cat, name: d.name, ...body}});      // the server answers with the venue as saved: nothing else needs loading
      const i = D.items.findIndex(x => key(x) === key(d)); if (i >= 0) D.items[i] = r.item;
      draw(); render(); say(D.pick ? pickHint() : '');
    }
    catch (e) { say(e.message); }
  }

  // adding, renaming, moving and deleting the venues themselves
  async function define(body) {
    try {
      const r = await api('/api/destination_def', {method: 'POST', body});
      await load(); if (r.name) { const d = D.items.find(x => x.name === r.name && x.cat === r.cat); D.sel = d ? key(d) : null; } else D.sel = null;
      draw(); render(); say(D.pick ? pickHint() : ''); return true;
    } catch (e) { say(e.message); return false; }
  }
  const cats = () => [...new Set(D.items.map(d => d.cat))].sort();
  // Coordinates as people paste them: 36.10281, -115.17819 · (36.10281 -115.17819) · 35°27'49.5"N 97°30'58.5"W
  function parseCoords(s) {
    s = String(s || '').trim(); if (!s) return null;
    const dms = [...s.matchAll(/(\d+(?:\.\d+)?)\s*°\s*(?:(\d+(?:\.\d+)?)\s*['′]\s*)?(?:(\d+(?:\.\d+)?)\s*(?:"|″|''))?\s*([NSEW])/gi)];
    let lat, lng;
    if (dms.length === 2) {
      const val = m => (+m[1] + (+m[2] || 0) / 60 + (+m[3] || 0) / 3600) * (/[SW]/i.test(m[4]) ? -1 : 1);
      if (/[NS]/i.test(dms[0][4])) { lat = val(dms[0]); lng = val(dms[1]); } else { lat = val(dms[1]); lng = val(dms[0]); }
    } else {
      const n = s.match(/-?\d+(?:\.\d+)?/g); if (!n || n.length !== 2) return null;
      lat = +n[0]; lng = +n[1];
    }

    return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? [lat, lng] : null;
  }

  const fmtCoords = p => p ? `${(+p[0]).toFixed(5)}, ${(+p[1]).toFixed(5)}` : '';
  function coordRow(value, label, onGo) {
    const r = el('div', 'dadd dcoord'), inp = el('input'), b = el('button', '', label);
    inp.placeholder = 'Coordinates, e.g. 36.10281, -115.17819'; inp.value = value || ''; inp.setAttribute('aria-label', 'Coordinates');
    inp.title = 'Decimal degrees (latitude, longitude) or degrees, minutes and seconds as Google Maps shows them';
    const go = () => { const p = parseCoords(inp.value); if (!p) return say('Those are not coordinates: try 36.10281, -115.17819'); onGo(p); };
    b.onclick = go; inp.onkeydown = e => { if (e.key === 'Enter') go(); };
    r.append(inp, b); return r;
  }

  const goTo = (p, z) => { if (map.getZoom() < z || !map.getBounds().pad(-.1).contains(p)) map.setView(p, Math.max(Math.round(map.getZoom()), z), {animate: false, reset: true}); };          // straight there, with everything drawn afresh (and not at all when it is in view): a flight could leave the tracks beside their place on the map
  // an image address with its picture shown under it as it is typed; onSet adds a Set button, onInput hears every change
  function imageRow(value, onSet, onInput) {
    const c = el('div'), r = el('div', 'dadd'), inp = el('input'), pv = el('img', 'dprev'), note = el('div', 'muted');
    inp.placeholder = 'Image URL (the picture itself, not its page)'; inp.value = value || ''; inp.setAttribute('aria-label', 'Image URL');
    pv.referrerPolicy = 'no-referrer'; pv.alt = 'Preview';          // shown the way the map shows it
    pv.onload = () => { pv.style.display = ''; note.textContent = ''; };
    pv.onerror = () => { pv.style.display = 'none'; note.textContent = 'That address does not load as a picture'; };
    let t = 0;
    const show = () => { const u = inp.value.trim(); if (!u) { pv.style.display = 'none'; pv.removeAttribute('src'); note.textContent = ''; } else if (pv.getAttribute('src') !== u) pv.src = u; };
    inp.oninput = () => { clearTimeout(t); t = setTimeout(show, 300); if (onInput) onInput(inp.value); };
    r.append(inp);
    if (onSet) {
      const sv = el('button', '', 'Set image'); sv.title = 'The picture shown in its popup: the address of the image itself, shown straight from there and credited to its site';
      sv.onclick = () => inp.value.trim() && onSet(inp.value.trim()); inp.onkeydown = e => { if (e.key === 'Enter') sv.onclick(); }; r.append(sv);
    }

    pv.style.display = 'none'; c.append(r, pv, note); show();
    return c;
  }

  function pin(d, sel) {
    const ok = Object.values(MAPS).some(x => d[x.field].length);          // green once any station serves it, on either map
    return L.circleMarker(d.location, {renderer: R, radius: sel ? 9 : active ? 6 : 5, color: sel ? '#ffd23f' : ok ? '#22c55e' : '#ef4444', weight: sel ? 3 : 2, fillColor: ok ? '#16a34a' : '#b91c1c', fillOpacity: .85, interactive: active});
  }
  // hovering a station's chip lights up its dot, telling same-named stations apart
  const gHi = L.layerGroup().addTo(map);
  function lightUp(b, s, color) {
    if (!s || !s.location) return;
    b.onmouseenter = () => { gHi.clearLayers(); L.circleMarker(s.location, {renderer: R, radius: 13, color, weight: 3, fillColor: color, fillOpacity: .35, interactive: false}).addTo(gHi); L.circleMarker(s.location, {renderer: R, radius: 4, color: '#fff', weight: 2, fillColor: color, fillOpacity: 1, interactive: false}).addTo(gHi); };
    b.onmouseleave = () => gHi.clearLayers();
  }

  S.pins.push(p => {          // in every other tab: the destination nearest the mouse
    if (active) return null; let best = null, bd = 1e9;
    for (const x of pins.values()) { const c = map.latLngToContainerPoint(x.d.location), r = Math.hypot(c.x - p.x, c.y - p.y); if (r < bd) { bd = r; best = x.d; } }
    return best && {d: bd, ll: best.location, tip: esc(`${best.name} · ${best.cat}`), go: () => { D.mode = 'dests'; setTool('dests'); if (S.tool === 'dests') choose(best, false); }};
  });
  S.claims.push(() => active && !!(D.pick || started(D.mode === 'projects' ? P : D)));

  const pins = new Map(); map.on('moveend', () => { if (!(active && D.mode === 'projects')) draw(); });
  function draw() {
    gSel.clearLayers(); gHi.clearLayers();
    if (active && D.mode === 'projects') { gDest.clearLayers(); pins.clear(); return drawProjects(); }
    if (!pins.size) gDest.clearLayers();
    const view = map.getBounds().pad(0.4), keep = new Set();
    for (const d of D.items) {          // only the pins in and around the view, each kept until it changes
      const sel = active && key(d) === D.sel; if (!d.location || !(sel || view.contains(d.location))) continue;
      const k = key(d), sig = [active, sel, d.location, Object.values(MAPS).some(x => d[x.field].length)].join('|'), had = pins.get(k); keep.add(k);
      if (had) had.d = d; if (had && had.sig === sig) continue;
      if (had) gDest.removeLayer(had.m);
      const m = pin(d, sel).addTo(gDest); pins.set(k, {sig, m, d});
      if (active) m.bindTooltip(esc(`${d.name} · ${d.cat}`)).on('click', ev => { L.DomEvent.stopPropagation(ev); choose(d, false); });          // in the other tabs: S.pins
    }
    for (const [k, p] of pins) if (!keep.has(k)) { gDest.removeLayer(p.m); pins.delete(k); }

    if (!active) return;
    const d = cur(); if (!d || !d.location) return;
    const mk = L.marker(d.location, {draggable: true, zIndexOffset: 1000, icon: L.divIcon({className: 'dpin', html: '<span></span>', iconSize: [22, 22], iconAnchor: [11, 11]})}).bindTooltip('Drag to move this destination').addTo(gSel);
    mk.on('dragend', () => { const p = mk.getLatLng(); define({action: 'update', cat: d.cat, name: d.name, location: [p.lat, p.lng]}); });
    for (const m of maps(d)) for (const n of d[MAPS[m].field]) {                  // a line from the venue to each station that serves it: yellow Present, cyan Future
      const s = D.stations.find(x => x.name === n); if (!s) continue;
      L.polyline([d.location, s.location], {renderer: R, color: MAPS[m].color, weight: 2, dashArray: m === 'future' ? '2 6' : '5 5', interactive: false}).addTo(gSel);
      L.circleMarker(s.location, {renderer: R, radius: m === 'future' ? 10 : 8, color: MAPS[m].color, weight: 3, fillOpacity: 0, interactive: false}).bindTooltip(esc(`${stTitle(n)} (${MAPS[m].label})`), {permanent: map.getZoom() >= 13, direction: m === 'future' ? 'bottom' : 'top'}).addTo(gSel);
    }
  }
  function choose(d, fly) {
    D.sel = key(d); D.msg = ''; stopPick(); draw(); render();
    if (fly && d.location) goTo(d.location, 14);
    const row = box.querySelector('.drow.on'); if (row) row.scrollIntoView({block: 'nearest'});
  }

  // ── picking serving stations on the map: the click goes to the nearest station within a few pixels ──
  const pickHint = () => `Click stations on the map for the ${MAPS[D.pick].label} map (Esc to finish)`;
  function startPick(m) { D.pick = m; map.getContainer().style.cursor = 'crosshair'; say(pickHint()); render(); }
  function stopPick() { if (D.pick) say(''); D.pick = null; map.getContainer().style.cursor = ''; }
  map.on('click', ev => {
    if (!active || !D.pick) return; const d = cur(); if (!d) return;
    const p = map.latLngToContainerPoint(ev.latlng); let best = null, bd = 1e9;
    for (const s of D.stations) { if (!stationOn(s, D.pick)) continue; const q = map.latLngToContainerPoint(s.location), dd = Math.hypot(p.x - q.x, p.y - q.y); if (dd < bd) { bd = dd; best = s; } }
    if (!best || bd > 28) return say('No station there');
    toggle(d, D.pick, best.name);
  });
  const toggle = (d, m, n) => {
    const f = MAPS[m].field, has = d[f].includes(n);
    return save(d, {[f]: has ? d[f].filter(x => x !== n) : [...d[f], n]});
  };

  const SCROLL = {dests: 0, projects: 0};          // where each list was scrolled to, kept through redraws and tool changes
  let shownCard = null;
  function render() {
    const old = box.querySelector('.dcard'), now = D.mode + '|' + (D.mode === 'projects' ? P.sel : D.sel), at = old && shownCard === now ? old.scrollTop : 0; shownCard = now;
    gHi.clearLayers(); renderBox(); const card = box.querySelector('.dcard'); if (card) card.scrollTop = at;          // the card scrolls by itself and stays where it was
    const l = box.querySelector('.dlist'), m = D.mode; if (!l) return;
    l.scrollTop = SCROLL[m]; l.onscroll = () => { SCROLL[m] = l.scrollTop; };
  }

  function renderBox() {
    box.innerHTML = '';
    const tabs = el('div', 'hg dmode'), sg = el('span', 'seg');
    for (const [k, label] of [['dests', 'Destinations'], ['projects', 'Projects']]) {
      const b = el('button', D.mode === k ? 'on' : '', label);
      b.onclick = () => { if (D.mode === k) return; D.mode = k; D.msg = ''; stopPick(); if (k === 'projects' && !P.loaded) loadProjects(); draw(); render(); };
      sg.append(b);
    }

    tabs.append(sg); box.append(tabs);
    if (D.mode === 'projects') { renderProjects(); box.append(el('div', 'dmsg stmsg', D.msg)); return; }
    if (!D.found) { box.append(el('div', 'muted', 'No destinations found: data/map_detailed.py has none (or is not there).')); return; }
    const top = el('div', 'drow2');
    top.append(finder(D, 'Search destinations…', (q, lst, again) => {
      const lb = el('label', 'chk'), cb = el('input'); cb.type = 'checkbox'; cb.checked = D.onlyOpen; cb.onchange = () => { D.onlyOpen = cb.checked; again(); };
      lb.append(cb, ' Only without stations'); lst.append(lb);
      const rows = D.items.filter(d => (d.name + ' ' + d.cat).toLowerCase().includes(q) && (!D.onlyOpen || missing(d))).sort((a, b) => a.cat.localeCompare(b.cat) || a.name.localeCompare(b.name));
      let lastCat = null;
      for (const d of rows.slice(0, 300)) {
        if (d.cat !== lastCat) { lst.append(el('div', 'dcat', d.cat)); lastCat = d.cat; }
        const r = el('div', 'drow' + (key(d) === D.sel ? ' on' : ''));
        r.append(el('span', 'dn', d.name), el('span', 'dset ' + d.setting, SET[d.setting] || '—'));
        for (const m of maps(d)) { const n = d[MAPS[m].field].length; r.append(el('span', 'dcount ' + m + (n ? '' : ' none'), `${MAPS[m].label[0]} ${n}`)); }
        r.title = maps(d).map(m => `${MAPS[m].label}: ${d[MAPS[m].field].map(stTitle).join(', ') || 'no station yet'}`).join('\n');
        r.onclick = () => { D.q = ''; choose(d, true); }; lst.append(r);
      }
      if (rows.length > 300) lst.append(el('div', 'muted', `${rows.length - 300} more: search to narrow`));
    })); if (cur()) top.append(newBtn(D, 'Add a destination')); box.append(top);
    const d = cur(); if (d) box.append(detail(d)); else if (D.items.length) formFor(D, makeForm);
    box.append(el('div', 'dmsg stmsg', D.msg));
  }

  // A search box whose matches drop down under it while something is typed; fill(what is typed, the list, fill it again)
  function finder(at, hint, fill) {
    const w = el('div', 'dfind'), f = el('input'), lst = el('div', 'dlist'); let cur = 0;
    f.placeholder = hint; f.value = at.q; f.setAttribute('aria-label', hint.replace('…', '')); lst.hidden = true; w.append(f, lst);
    const rows = () => [...lst.querySelectorAll('.drow')], mark = () => rows().forEach((r, i) => { r.classList.toggle('cur', i === cur); if (i === cur && i) r.scrollIntoView({block: 'nearest'}); });
    const list = () => {
      const q = at.q.trim().toLowerCase(); lst.textContent = ''; lst.scrollTop = 0; cur = 0; lst.hidden = !q; if (!q) return;
      w.style.setProperty('--dfind', w.parentNode.clientWidth + 'px'); fill(q, lst, list);
      if (!rows().length) lst.append(el('div', 'muted', 'Nothing matches')); mark();
    };
    f.oninput = () => { at.q = f.value; list(); }; f.onfocus = () => { if (lst.hidden) list(); };
    f.onkeydown = e => {
      const n = rows().length;
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && n) { e.preventDefault(); cur = (cur + (e.key === 'ArrowDown' ? 1 : -1) + n) % n; mark(); }
      else if (e.key === 'Enter' && !lst.hidden && n) rows()[cur].click();
      else if (e.key === 'Escape' && f.value) { e.stopPropagation(); f.value = at.q = ''; list(); }
    };
    return w;
  }
  document.addEventListener('pointerdown', e => { if (!e.target.closest('.dfind')) box.querySelectorAll('.dfind .dlist').forEach(l => { l.hidden = true; }); }, true);          // a click elsewhere puts the matches away; what was typed stays

  function needBoth(m, cr) {          // something new needs both its name and its coordinates before it can be added -> call it when the name changes
    const at = cr.querySelector('input'), add = cr.querySelector('button'), ready = () => { add.disabled = !m.name.trim() || !m.at.trim(); };
    add.className = 'primary'; at.oninput = () => { m.at = at.value; ready(); }; ready();
    return ready;
  }

  async function add(X, card, save, then) {          // once only, however often it is clicked; if it cannot be added, what was filled in stays
    if (X.adding) return; X.adding = true; const b = card.querySelector('.dcoord button'); b.disabled = true; say('Adding…');
    const ok = await save(); X.adding = false; b.disabled = false; if (ok) { X.make = null; then(); }
  }

  function makeForm() {
    const m = D.make, c = el('div', 'dcard dnew'), nm = el('input'); nm.placeholder = 'Name of the destination'; nm.value = m.name; nm.oninput = () => { m.name = nm.value; ready(); };
    const sel = el('select'); for (const k of cats()) { const o = el('option', '', k); o.value = k; sel.append(o); } sel.value = m.cat; sel.onchange = () => m.cat = sel.value;
    const seg = el('div', 'hg'); seg.append(el('span', '', 'Exists on')); const sg = el('span', 'seg');
    for (const k of ['present', 'both', 'future']) { const b = el('button', m.setting === k ? 'on' : '', SET[k]); b.onclick = () => { m.setting = k; render(); }; sg.append(b); }
    seg.append(sg);
    const cr = coordRow(m.at, 'Add here', p => {
      if (!m.name.trim()) return say('Give it a name first');
      add(D, c, () => define({action: 'create', cat: m.cat, name: m.name, location: p, setting: m.setting}), () => goTo(p, 14));
    });
    const ready = needBoth(m, cr);
    c.append(el('h4', '', 'New destination'), nm, sel, seg, el('div', 'hg', 'Where it is'), cr);
    return c;
  }

  // ── Projects (the simplified map's Projects): find one, see it on the map, move it by dragging or by coordinates, add new ones ──
  // asks for a new name and hands it on if it changed
  const renamer = (name, go) => async () => { const n = await askText('Rename', name); if (n && n !== name) go(n); };
  const renameDest = d => renamer(d.name, n => define({action: 'update', cat: d.cat, name: d.name, new_name: n}));
  // a card's title, with a pencil (or a double-click) to rename it
  const heading = (name, ren) => { const h = el('h4', 'dname', name), b = el('button', 'dren', '✎'); b.title = 'Rename'; b.setAttribute('aria-label', 'Rename'); b.onclick = ren; h.ondblclick = ren; h.title = 'Double-click to rename'; h.append(b); return h; };
  const pcur = () => P.items.find(p => p.name === P.sel);
  async function loadProjects() {
    try { const r = await api('/api/projects'); P.items = r.items; P.types = r.types || []; P.loaded = true; } catch (e) { say('Could not load the projects: ' + e.message); }
    draw(); render();
  }

  async function defineProject(body) {
    try { const r = await api('/api/project_def', {method: 'POST', body}); P.sel = r.name || P.sel; await loadProjects(); say(D.pick ? pickHint() : ''); return true; }
    catch (e) { say(e.message); return false; }
  }

  const projectBody = (m, loc) => ({action: 'create', name: m.name, location: loc, type: m.type, radius: m.radius, description: m.description, link: m.link, image: m.image});
  function drawProjects() {
    for (const p of P.items) {
      if (!p.location) continue;
      const sel = p.name === P.sel, m = L.circleMarker(p.location, {renderer: R, radius: sel ? 9 : 6, color: sel ? '#ffd23f' : '#60a5fa', weight: sel ? 3 : 2, fillColor: '#2563eb', fillOpacity: .85}).bindTooltip(esc(p.name)).addTo(gDest);
      m.on('click', ev => { L.DomEvent.stopPropagation(ev); chooseProject(p, false); });
    }

    const p = pcur(); if (!p || !p.location) return;
    const mk = L.marker(p.location, {draggable: true, zIndexOffset: 1000, icon: L.divIcon({className: 'dpin', html: '<span></span>', iconSize: [22, 22], iconAnchor: [11, 11]})}).bindTooltip('Drag to move this project').addTo(gSel);
    mk.on('dragend', () => { const q = mk.getLatLng(); defineProject({action: 'update', name: p.name, location: [q.lat, q.lng]}); });
  }

  function chooseProject(p, fly) { P.sel = p.name; D.msg = ''; draw(); render(); if (fly && p.location) goTo(p.location, 12); }
  function renderProjects() {
    const top = el('div', 'drow2');
    top.append(finder(P, 'Search projects…', (q, lst) => {
      for (const p of P.items.filter(p => (p.name + ' ' + p.type).toLowerCase().includes(q))) {
        const r = el('div', 'drow' + (p.name === P.sel ? ' on' : '')); r.title = p.type;
        r.append(el('span', 'dn', p.name), el('span', 'dset both', p.radius || '—'));
        r.onclick = () => { P.q = ''; chooseProject(p, true); }; lst.append(r);
      }
    })); if (pcur()) top.append(newBtn(P, 'Add a project')); box.append(top);
    const p = pcur(); if (!p) { if (P.loaded) formFor(P, projectForm); return; }
    const c = el('div', 'dcard');
    const ren = renamer(p.name, n => defineProject({action: 'update', name: p.name, new_name: n}));
    c.append(heading(p.name, ren), el('div', 'muted', `${p.type} · ${RADIUS[p.radius] || p.radius}`));
    const dt = el('textarea', 'pdesc'); dt.value = p.description || ''; dt.rows = 4; dt.placeholder = 'What the project is'; dt.setAttribute('aria-label', 'Description');
    const db = el('button', '', 'Save description'); db.title = 'Ctrl+Enter saves too';
    db.onclick = () => dt.value.trim() !== (p.description || '') && defineProject({action: 'update', name: p.name, description: dt.value});
    dt.onkeydown = e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) db.onclick(); };
    c.append(el('h5', '', 'Description'), dt, db);
    const ty = typeSelect(p.type, t => t !== p.type && defineProject({action: 'update', name: p.name, type: t}));
    const sz = el('span', 'seg');
    for (const k of Object.keys(RADIUS)) { const b = el('button', p.radius === k ? 'on' : '', RADIUS[k]); b.onclick = () => p.radius !== k && defineProject({action: 'update', name: p.name, radius: k}); sz.append(b); }
    c.append(el('h5', '', 'Type'), ty, el('h5', '', 'Size'), sz);
    c.append(el('h5', '', 'Where it is'), coordRow(fmtCoords(p.location), 'Move', q => defineProject({action: 'update', name: p.name, location: q}).then(ok => ok && goTo(q, 12))));
    c.append(el('div', 'muted', 'Or drag its pin on the map. Everything about it is kept in data/map_detailed.py.'));
    c.append(el('h5', '', 'Picture'), imageRow(p.image, u => defineProject({action: 'update', name: p.name, image: u})));
    const rn = el('button', '', 'Rename'); rn.onclick = ren;
    const del = el('button', 'danger', 'Delete project'); del.onclick = async () => { if (await askDelete(`“${p.name}”`, 'It goes from the map.')) defineProject({action: 'delete', name: p.name}).then(ok => { if (ok) { P.sel = null; draw(); render(); } }); };
    const row = el('div', 'dactions'); row.append(rn, del); c.append(row);
    box.append(c);
  }

  // the project types as a dropdown, the last choice adding a new one
  function typeSelect(value, onPick) {
    const s = el('select'), ADD = 'add'; s.setAttribute('aria-label', 'Type'); s.title = 'Type';
    for (const t of [...new Set([...(P.types || []), value].filter(Boolean))]) { const o = el('option', '', t); o.value = t; s.append(o); }
    const a = el('option', '', '＋ Add a type…'); a.value = ADD; s.append(a); s.value = value;
    s.onchange = async () => {
      if (s.value !== ADD) return onPick(s.value);
      const t = await askText('New project type', '', '', 'Add');
      if (!t) { s.value = value; return; }
      if (!P.types.includes(t)) P.types.push(t);
      const o = el('option', '', t); o.value = t; s.insertBefore(o, a); s.value = value = t; onPick(t);
    };

    return s;
  }

  function projectForm() {
    const m = P.make, c = el('div', 'dcard dnew');
    const field = (k, ph) => { const i = el('input'); i.placeholder = ph; i.value = m[k]; i.oninput = () => { m[k] = i.value; if (k === 'name') ready(); }; return i; };
    const nm = field('name', 'Name of the project'), src = typeSelect(m.type, t => { m.type = t; }), ln = field('link', 'Link (optional)'), im = imageRow(m.image, null, v => { m.image = v; });
    const ds = el('textarea'); ds.placeholder = 'Description'; ds.rows = 3; ds.value = m.description; ds.oninput = () => { m.description = ds.value; };
    const seg = el('div', 'hg'), sg = el('span', 'seg'); seg.append(el('span', '', 'Size'));
    for (const k of Object.keys(RADIUS)) { const b = el('button', m.radius === k ? 'on' : '', k); b.title = RADIUS[k]; b.onclick = () => { m.radius = k; render(); }; sg.append(b); }
    seg.append(sg);
    const cr = coordRow(m.at, 'Add here', q => {
      if (!m.name.trim()) return say('Give it a name first');
      add(P, c, () => defineProject(projectBody(m, q)), () => goTo(q, 12));
    });

    const ready = needBoth(m, cr);
    c.append(el('h4', '', 'New project'), nm, src, ds, ln, im, seg, el('div', 'hg', 'Where it is'), cr);
    return c;
  }

  function editBlock(d) {
    const c = el('div', 'dedit'), row = el('div', 'dactions');
    const rn = el('button', '', 'Rename'); rn.onclick = renameDest(d);
    const cs = el('select'); cs.title = 'Category'; for (const k of cats()) { const o = el('option', '', k); o.value = k; cs.append(o); } cs.value = d.cat;
    cs.onchange = () => define({action: 'update', cat: d.cat, name: d.name, new_cat: cs.value});
    const del = el('button', 'danger', 'Delete'); del.onclick = async () => { if (await askDelete(`“${d.name}”`, 'It goes from both maps.')) define({action: 'delete', cat: d.cat, name: d.name}); };
    row.append(rn, cs, del); c.append(row);
    c.append(imageRow(d.image, u => define({action: 'update', cat: d.cat, name: d.name, image: u})));
    c.append(coordRow(fmtCoords(d.location), 'Move', p => define({action: 'update', cat: d.cat, name: d.name, location: p}).then(() => goTo(p, 14))));
    return c;
  }

  function section(d, m) {
    const c = el('div', 'dsec ' + m), f = MAPS[m].field, mine = d[f];
    c.append(el('h5', '', `Serves it on the ${MAPS[m].label} map`));
    const chips = el('div', 'dchips');
    for (const n of mine) {
      const ch = el('span', 'dchip ' + m), x = el('button', '', '✕'); x.title = 'This station no longer serves it'; x.onclick = () => toggle(d, m, n);
      const nm = el('span', '', stTitle(n)); nm.onclick = () => { const s = D.stations.find(z => z.name === n); if (s) map.flyTo(s.location, Math.max(map.getZoom(), 15), {duration: .5}); };
      lightUp(ch, D.stations.find(z => z.name === n), MAPS[m].color); ch.append(nm, x); chips.append(ch);
    }
    if (!mine.length) chips.append(el('span', 'muted', 'No station yet'));
    c.append(chips);
    const avail = D.stations.filter(s => suggest(s, m) && !mine.includes(s.name));
    const add = el('div', 'dadd'), inp = el('input'); inp.placeholder = 'Add a station…'; add.append(inp);
    if (window.Combo) Combo(inp, {load: async () => avail.slice().sort((a, b) => km(d.location, a.location) - km(d.location, b.location)),
      text: s => s.title || s.name, sub: s => d.location ? (km(d.location, s.location) / 1000).toFixed(1) + ' km' : '', onCommit: s => { if (s) { inp.value = ''; toggle(d, m, s.name); } }, empty: `No ${MAPS[m].label} map station by that name that a route stops at`});
    const on_ = D.pick === m, pb = el('button', on_ ? 'primary' : '', on_ ? 'Done' : '＋ Pick on map'); pb.title = 'Click stations on the map to add or remove them'; pb.onclick = () => { on_ ? stopPick() : startPick(m); render(); };
    add.append(pb); c.append(add);
    const near = d.location ? avail.map(s => ({s, m: km(d.location, s.location)})).filter(x => x.m < NEAR_M).sort((a, b) => a.m - b.m).slice(0, 5) : [];
    if (near.length) {
      const nb = el('div', 'dchips');
      for (const {s, m: dist} of near) { const b = el('button', 'dchip add', `＋ ${s.title || s.name} · ${dist < 1000 ? Math.round(dist) + ' m' : (dist / 1000).toFixed(1) + ' km'}`); b.onclick = () => toggle(d, m, s.name); lightUp(b, s, '#ff1f8f'); nb.append(b); }
      c.append(nb);
    }
    return c;
  }

  function detail(d) {
    const c = el('div', 'dcard');
    c.append(heading(d.name, renameDest(d)), el('div', 'muted', d.cat));
    const seg = el('div', 'hg'); seg.append(el('span', '', 'Exists on'));
    const sg = el('span', 'seg'); sg.title = 'Which map this destination is on';
    for (const k of ['present', 'both', 'future']) { const b = el('button', d.setting === k ? 'on' : '', SET[k]); b.onclick = () => d.setting !== k && save(d, {setting: k}); sg.append(b); }
    seg.append(sg); c.append(seg);
    if (d.setting === 'none') c.append(el('div', 'muted', 'It is on neither map: choose Present, Both or Future.'));
    for (const m of maps(d)) c.append(section(d, m));
    c.append(editBlock(d));
    return c;
  }
})();