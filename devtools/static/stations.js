'use strict';
// ── Stations tool: stations and their platforms, written into the detailed map ──
// A platform is a stretch of one rail ("span": two points on it): pick the two ends on the rail. Every station of the detailed map is
// drawn on the map in every tool and can be searched for; the tool itself edits them. Saved straight to the detailed map.
(function () {
  const plainPl = window.plainPl || (n => String(n == null ? '' : n).replace(/\s*\[[^\]]*\]\s*$/, ''));
  const ST = {sel: null, list: [], osm: {stops: [], ready: true}, draw: null, seq: 0, msg: '', pick: new Map(), ends: new Set(), regs: [], tracks: 1, moved: new Map(), held: new Map()};      // pick: platforms selected to move together
  const gSt = L.layerGroup(), gHand = L.layerGroup(), gOsm = L.layerGroup(), gCand = L.layerGroup(), MIN_Z = 12, R = L.svg({pane: 'draftPane'});
  const box = $('#stpanel'); let active = false, timer = null;
  const km = (a, b) => map.distance(a, b);
  const gmaps = ll => window.open(`https://www.google.com/maps/search/?api=1&query=${(+ll[0]).toFixed(6)},${(+ll[1]).toFixed(6)}`, '_blank', 'noopener');
  const title = st => st.title || st.name;                       // the name people see: a hidden " [2]" tag tells same-named stations apart
  const len = sp => Math.round(sp.length_m != null ? sp.length_m : km(sp.a || sp[0], sp.b || sp[1]));
  const say = t => { ST.msg = t || ''; const m = box.querySelector('.stmsg'); if (m) m.textContent = ST.msg; };

  gSt.addTo(map); gHand.addTo(map);
  map.on('moveend', () => { draw(); if (active && !ST.sel && !ST.draw) render(false); });
  document.addEventListener('toolchange', ev => {
    active = ev.detail === 'stations';
    box.hidden = !active;
    if (active) { [gOsm, gCand].forEach(g => g.addTo(map)); refresh(); render(); }
    else { gNear.clearLayers(); [gOsm, gCand].forEach(g => map.removeLayer(g)); endDraw(); ST.sel = null; ST.pick.clear(); ST.ends.clear(); draw(); }
  });
  document.addEventListener('mapchange', () => { ST.pick.clear(); ST.ends.clear(); draw(); if (active) render(); });
  document.addEventListener('trackedit', ev => {                   // track was drawn / moved / erased: platforms on it may have followed the rail
    const moved = ev.detail || []; if (!moved.length) return;
    clearTimeout(timer); timer = setTimeout(async () => { await refresh(); say(`${moved.length} platform${moved.length > 1 ? 's' : ''} followed the rail`); }, 150);
  });
  map.on('moveend', () => { if (!active) return; clearTimeout(timer); timer = setTimeout(refresh, 200); });
  S.back.push(() => {                                              // Esc, one step at a time: the first point of a platform, the creator, what is ticked, the platform group being edited, the station
    if (!active) return false;
    const d = ST.draw;
    if (d) {
      gCand.clearLayers(); clearTimeout(prevT); prevSeq++;
      if (d.pts.length && !d.busy) { d.pts = []; gCand.clearLayers(); aim(false); say(''); return true; }
      endDraw(); say('');
    } else if (ST.pick.size || ST.ends.size) { ST.pick.clear(); ST.ends.clear(); }
    else if (ST.sel && groupOpen.get(ST.sel)) groupOpen.delete(ST.sel);
    else if (ST.sel) ST.sel = null;
    else return false;
    draw(); render(); return true;
  });

  // ── the rail each platform covers, to draw it along the track (curves and all) ──
  const shapes = new Map(); let shapeTimer = null;
  const skey = sp => `${S.mapName}|${sp[0]}|${sp[1]}`;
  const shapeOf = sp => { const v = sp && shapes.get(skey(sp)); return v && v.length > 1 ? v : null; };
  const drawnAs = sp => { if (sp.pts && sp.pts.length > 1) shapes.set(skey([sp.a, sp.b]), sp.pts); return sp; };          // the server already said which rail a moved platform is on: drawn along it at once
  const midOf = pts => { let L = 0; for (let i = 1; i < pts.length; i++) L += km(pts[i - 1], pts[i]); let h = L / 2; for (let i = 1; i < pts.length; i++) { const d = km(pts[i - 1], pts[i]); if (d >= h && d) return [0, 1].map(j => pts[i - 1][j] + (pts[i][j] - pts[i - 1][j]) * h / d); h -= d; } return pts[0]; };
  let shapeBusy = false, shapeAgain = false;
  async function ensureShapes() {
    if (map.getZoom() < 13 || !ST.list.length) return;
    if (shapeBusy) { shapeAgain = true; return; }                          // one request at a time: the next one starts when this one is done
    const b = map.getBounds().pad(0.3), c = map.getCenter(), want = [];
    for (const st of ST.list) for (const [, p] of platList(st)) {
      const sp = p.span; if (!sp || shapes.has(skey(sp))) continue;
      if (b.contains(sp[0]) || b.contains(sp[1])) want.push(sp);
    }
    if (!want.length) return;
    want.sort((x, y) => km(c, x[0]) - km(c, y[0]));                          // nearest the middle of the view first
    const mapName = S.mapName, batch = want.slice(0, 60);
    shapeBusy = true; let more = want.length > batch.length;
    try {
      const r = await api('/api/platform_shapes', {method: 'POST', timeout: 60000, body: {map: mapName, spans: batch}});
      if (mapName === S.mapName) batch.forEach((sp, i) => { if (r.shapes[i] === false) more = true; else shapes.set(skey(sp), r.shapes[i] || []); });
    } catch (e) { more = false; }
    finally { shapeBusy = false; }
    draw(); if (S.sel) renderRoute();          // its line goes on along the platforms it ends at
    if (more || shapeAgain) { shapeAgain = false; setTimeout(ensureShapes, more ? 200 : 0); }
  }
  const reshape = () => { shapes.clear(); clearTimeout(shapeTimer); shapeTimer = setTimeout(ensureShapes, 150); };
  document.addEventListener('trackedit', reshape);
  document.addEventListener('mapchange', () => { clearTimeout(shapeTimer); shapeTimer = setTimeout(ensureShapes, 150); });
  map.on('moveend', () => { clearTimeout(shapeTimer); shapeTimer = setTimeout(ensureShapes, 250); });

  async function refresh(osmToo = true) {
    const seq = ++ST.seq, saved = [...ST.moved].filter(([, o]) => o.saved);          // moves this list is sure to have
    let list;
    try { list = await stationList(); } catch (e) { if (active) say('Could not load: ' + e.message); return; }
    if (seq !== ST.seq) return;
    ST.list = list; saved.forEach(([k, o]) => { if (ST.moved.get(k) === o) ST.moved.delete(k); }); draw(); renderResults(); ensureShapes(); if (active) render(false);         // the stations are usable now ...
    if (osmToo && active && map.getZoom() >= MIN_Z) {                                                       // ... the OSM stop dots come in when they are ready
      const b = map.getBounds().pad(0.2);
      try { const osm = await api('/api/osm_stops?' + q({bbox: [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()].join(',')})); if (seq === ST.seq) { ST.osm = osm; draw(); } } catch (e) {}
    }
  }

  const tipOf = (st, n) => title(st) + (n ? ` {${plainPl(n)}}` : '') + ` · ${AVTXT[availOf(st, n)]}${offHere(st, n) ? ' (not on this map)' : ''} · ${useText(st, n)}`;
  S.pins.push(p => {          // in every other tab: the platform nearest the mouse, of those drawn
    if (active) return null; let best = null, bd = 1e9;
    for (const d of drawn.values()) { const c = map.latLngToContainerPoint(d.loc), x = Math.hypot(c.x - p.x, c.y - p.y); if (x < bd) { bd = x; best = d; } }
    const st = best && stNow(best.st); if (!st) return null;
    return {d: bd, ll: best.loc, tip: esc(tipOf(st, best.n)), go: () => { setTool('stations'); if (S.tool === 'stations') selectStation(st.name); }};
  });
  S.claims.push(() => active && !!ST.draw);

  // What is on the map: only the platforms in and around the view, each kept as it is until something about it changes, so moving the map or picking a station redraws next to nothing
  const drawn = new Map(), VIEW_PAD = 0.4, LINES_Z = 11, CROWD_Z = 13, CROWD_PX = 3; let osmDrawn = null;          // zoomed out: no platform lines, and of dots that would sit on each other only one
  function draw() {
    gHand.eachLayer(m => { if (!ST.held.has(m.key)) gHand.removeLayer(m); }); ST.regs = ST.regs.filter(r => ST.held.has(r.key)); if (!ST.sel) ST.ends.clear();
    if (osmDrawn !== ST.osm) {
      osmDrawn = ST.osm; gOsm.clearLayers();
      for (const s of ST.osm.stops) L.circleMarker([s.lat, s.lon], {renderer: R, radius: 4, color: '#b45309', weight: 2, fillColor: '#fde68a', fillOpacity: 1}).bindTooltip(esc(s.name || s.kind)).addTo(gOsm).bringToBack();          // under the stations
    }

    const z = map.getZoom(), view = map.getBounds().pad(VIEW_PAD), s0 = view.getSouth(), n0 = view.getNorth(), w0 = view.getWest(), e0 = view.getEast(), keep = new Set(), crowd = new Set(), tags = [];
    for (const st of ST.list) {
      const on = ST.sel === st.name, grp = on && active && !ST.draw ? openGroup(st) : null, inGrp = grp && new Set(membersOf(st.name, grp));          // a platform group being edited: its platforms stand out, the station's others stand back
      for (const [n, p] of platList(st)) {
        let loc = p.location; const k = pk(st, n), picked = ST.pick.has(k);
        if (ST.held.has(k)) { keep.add(k); continue; }                     // in the user's hand: left alone until it is let go and settled
        if (!loc || (!on && !picked && (loc[0] < s0 || loc[0] > n0 || loc[1] < w0 || loc[1] > e0))) continue;
        const sp = p.span, u = useOf(st, n), off = offHere(st, n), mine = !!inGrp && inGrp.has(n), fade = grp ? (mine ? 1 : .4) : off ? .22 : u === 'other' ? .35 : .9;
        if (off && !on) continue;                                          // a platform that is not on this map is not drawn (the selected station still shows it, faint, so it can be fixed)
        if (z < CROWD_Z && !on && !picked) { const c = map.project(loc, z), g = Math.round(c.x / CROWD_PX) + ',' + Math.round(c.y / CROWD_PX) + ',' + u; if (crowd.has(g)) continue; crowd.add(g); }
        const lines = z >= LINES_Z || on || picked, shape = sp && lines ? shapeOf(sp) : null;
        if (shape && on) { const m = midOf(shape); if (km(m, loc) < 3) loc = m; }          // its dot right on its own rail (a saved position is only good to a meter)
        let ref = null;
        if (p.fut && lines) { const o = onFuture() ? p.base : {span: p.fut.Span !== undefined ? p.fut.Span : p.base.span}; if (o.span && JSON.stringify(o.span) !== JSON.stringify(sp)) ref = shapeOf(o.span) || o.span; }          // the other map's version, faint, for reference
        const tip = active ? esc(tipOf(st, n)) : '';
        const sig = [active, loc, sp && lines ? sp : '', shape ? shape.length : 0, ref ? ref.length + ':' + ref[0] : '', on, picked, off, u, tip].join('|');
        let d = drawn.get(k); keep.add(k);
        if (!d || d.sig !== sig || on) {          // the selected station's lines follow its handles while they are dragged: always fresh
          if (d) d.g.forEach(l => gSt.removeLayer(l));
          d = {sig, g: [], line: null, st: st.name, n, loc}; drawn.set(k, d);
          const add = l => { d.g.push(l); return l.addTo(gSt); };
          if (ref) add(L.polyline(ref, {renderer: R, color: '#8b95a5', weight: 4, opacity: .8, dashArray: '2 6', interactive: false}));
          if (sp && lines) d.line = add(L.polyline(shape || sp, {renderer: R, color: picked ? '#22d3ee' : mine ? GROUP_INK : on ? '#ffd23f' : '#ff1f8f', weight: grp ? (z < 18 ? 5 : 9) : picked ? 9 : 7, opacity: fade, lineCap: 'butt', interactive: !!grp, dashArray: grp ? null : off || u === 'none' ? '4 6' : null}));
          const m = L.circleMarker(loc, {renderer: R, interactive: active, radius: active ? (n ? 5 : 7) : 4, color: mine ? GROUP_INK : '#ff1f8f', weight: 3, opacity: fade, fillColor: picked ? '#22d3ee' : mine ? '#fff' : on ? '#ffd23f' : '#fff', fillOpacity: u === 'other' ? .4 : 1, dashArray: u === 'none' ? '3 3' : null}); add(m);
          if (active) {
            const both = grp && d.line ? [m, d.line] : [m], tell = grp ? `${esc(plainPl(n))}: click to ${mine ? 'take it out of' : 'add it to'} ${esc(grp)}` : tip;
            both.forEach(l => l.bindTooltip(tell, {direction: 'top', offset: [0, -6], sticky: l !== m}));
            both.forEach(l => l.on('click', ev => { if (ST.draw) return; L.DomEvent.stopPropagation(ev); if (ev.originalEvent && (ev.originalEvent.shiftKey || ev.originalEvent.ctrlKey)) return togglePick(st, n); if (grp) return toggleInGroup(st.name, grp, n); selectStation(st.name); }));
          }
        }
        if (active && on && !grp) handles(st, n, sp, loc, d.line);
        if (grp) tags.push([n, mine, shape || sp || [loc]]);
      }
    }
    drawTags(tags);
    for (const [k, d] of drawn) if (!keep.has(k)) { d.g.forEach(l => gSt.removeLayer(l)); drawn.delete(k); }
    const items = active && !ST.draw ? pickedItems() : [];                     // several platforms selected: one handle in the middle moves them all
    if (items.length && !ST.held.has('grp')) {
      const c = [items.reduce((a, x) => a + x.p.location[0], 0) / items.length, items.reduce((a, x) => a + x.p.location[1], 0) / items.length];
      dot(c, ll => moveGroup(pickedItems(), [ll.lat - c[0], ll.lng - c[1]]), `Drag to move the ${items.length} selected platform${items.length > 1 ? 's' : ''} together`, 'mid grp', () => ['grp']);
    }
  }

  // ── a platform group being edited, on the station itself ──
  const GROUP_INK = '#15a34a', groupOpen = new Map(), groupSaves = new Map(), gTags = L.layerGroup().addTo(map);          // groupOpen: station -> the group being edited; groupSaves: a group's platforms as clicked, until they are saved
  const gk = (station, g) => station + '\u0001' + g, stNow = name => ST.list.find(s => s.name === name);
  const openGroup = st => { const g = groupOpen.get(st.name); return g && (st.groups || {})[g] ? g : null; };
  const membersOf = (station, g) => { const o = groupSaves.get(gk(station, g)), st = stNow(station); return o ? o.want : ((st && st.groups || {})[g] || {platforms: []}).platforms; };
  function drawTags(list) {          // each platform's number at its northern end, the group's own first, stacked where they would touch
    gTags.clearLayers(); if (map.getZoom() < 15) return;
    const taken = [], items = list.map(([n, mine, pts]) => { const a = pts[0], b = pts[pts.length - 1]; return {text: plainPl(n).replace(/^(track|platform)\s+/i, ''), mine, ll: a[0] >= b[0] ? a : b}; });
    for (const t of items.sort((a, b) => b.mine - a.mine)) {
      const p = map.latLngToContainerPoint(t.ll), w = 10 + 7 * t.text.length, h = 17;
      for (let up = 0; up < 4; up++) {
        const y = p.y - 16 - up * h, b = [p.x - w / 2, y - h / 2, p.x + w / 2, y + h / 2]; if (taken.some(o => o[0] < b[2] && b[0] < o[2] && o[1] < b[3] && b[1] < o[3])) continue;
        taken.push(b); L.marker(t.ll, {interactive: false, keyboard: false, icon: L.divIcon({className: 'pltag' + (t.mine ? ' on' : ''), html: esc(t.text), iconSize: [w, h - 2], iconAnchor: [w / 2, (h - 2) / 2 + 16 + up * h]})}).addTo(gTags); break;
      }
    }
  }
  function toggleInGroup(station, g, n) {          // shown at once, saved behind it: clicks made meanwhile go together in the next save
    const st = stNow(station); if (!st) return;
    const was = membersOf(station, g), on = was.includes(n), want = Object.keys(st.platforms).filter(p => p === n ? !on : was.includes(p)); if (!want.length) return say('A group needs at least one platform: delete the group instead');
    const k = gk(station, g); let o = groupSaves.get(k); if (!o) groupSaves.set(k, o = {}); o.want = want;
    paintGroup(); draw(); if (!o.done) { say('Saving…'); o.done = saveGroup(station, g, k, o); }
  }
  async function saveGroup(station, g, k, o) {
    let sent, r = {}, bad = null;
    try {
      do { sent = o.want; r = await write(() => api('/api/platform_group', {method: 'PUT', body: {station, name: g, platforms: sent}})); if (o.want === sent) ST.list = await stationList(); } while (o.want !== sent);
    } catch (e) { bad = e; }
    groupSaves.delete(k); if (bad) { try { ST.list = await stationList(); } catch (e) {} }
    paintGroup(); draw(); const n = r.waiting || 0; if (n) updateDirty();
    say(bad ? `Not saved: ${bad.message}` : (r.problems || []).length ? 'Saved, but ' + noId(r.problems.join('; ')) : n ? `Saved; ${n} route${n > 1 ? 's use' : ' uses'} ${g}: Refresh affected lines to update ${n > 1 ? 'them' : 'it'}` : 'Saved');
  }
  const groupSettled = async (station, g) => { const o = groupSaves.get(gk(station, g)); if (o) await o.done; };
  let paintGroup = () => {};          // the open group's chips and count, brought up to date in place

  // ── several platform ends at once: Shift+click ends of the selected station's platforms, then drag any selected one ──
  function toggleEnd(k) { ST.ends.has(k) ? ST.ends.delete(k) : ST.ends.add(k); draw(); render(); }
  async function moveEnds(delta) {
    const jobs = [];
    for (const r of ST.regs) {
      const sel = [0, 1].filter(j => ST.ends.has(r.key + '|' + (j ? 'b' : 'a'))); if (!sel.length) continue;
      const sp = spanNow(r.st, r.n) || r.sp, pts = [sp[0], sp[1]].map((p, j) => sel.includes(j) ? [p[0] + delta[0], p[1] + delta[1]] : p);
      try {
        for (const j of sel) { const pt = await snapTo({lat: pts[j][0], lng: pts[j][1]}); if (!pt) { say('No rail within 30 m of where one of the ends would land: nothing moved'); return draw(); } pts[j] = pt; }
        const res = await api('/api/platform_spans_through', {method: 'POST', body: {map: S.mapName, a: pts[0], b: pts[1], ...(sel.length === 1 ? {keep: 1 - sel[0]} : {})}});
        if (!res.span) { say('One of the platforms would end up on two different tracks: nothing moved'); return draw(); }
        jobs.push([r, drawnAs(res.span)]);
      } catch (e) { say(e.message); return draw(); }
    }
    setPls(jobs.map(([r, sp]) => ({station: r.st.name, platform: r.n || null, fields: {Location: sp.mid, Span: [sp.a, sp.b]}}))).then(ok => { if (ok) say(`Moved ${jobs.length} platform${jobs.length > 1 ? 's' : ''} together`); render(); });
  }
  function endsCard() {
    const card = el('div', 'stcard stpick'), n = ST.ends.size;
    card.append(el('div', 'stcap', `${n} platform end${n > 1 ? 's' : ''} selected`), el('div', 'c stnote', 'Drag any selected end: they all move the same distance and snap onto the rail. Shift+click an end to add or remove it.'));
    const acts = el('div', 'stacts'), clr = el('button', '', 'Clear'); clr.onclick = () => { ST.ends.clear(); draw(); render(); }; acts.append(clr); card.append(acts);
    return card;
  }

  // ── several platforms at once: Shift+click them on the map (or tick them in the station card); the blue handle moves them all together ──
  const pk = (st, n) => st.name + '\u0001' + (n || '');
  function togglePick(st, n, on) {
    const k = pk(st, n), has = ST.pick.has(k); if (on === undefined) on = !has;
    if (on) ST.pick.set(k, {station: st.name, platform: n || ''}); else ST.pick.delete(k);
    draw(); render();
  }
  function pickedItems() {
    const out = [];
    for (const v of ST.pick.values()) { const st = ST.list.find(s => s.name === v.station); const e = st && platList(st).find(([n]) => (n || '') === v.platform); if (e && e[1].location) out.push({st, n: v.platform, p: e[1]}); }
    return out;
  }
  async function moveGroup(items, d) {
    const withSpan = items.filter(x => x.p.span), moved = [];
    if (withSpan.length) {
      let r; try { r = await api('/api/platform_move_set', {method: 'POST', body: {map: S.mapName, spans: withSpan.map(x => x.p.span), dlat: d[0], dlng: d[1]}}); } catch (e) { say(e.message); return draw(); }
      if (!r.spans) { say('They do not all fit onto separate tracks there: nothing moved'); return draw(); }
      r.spans.forEach(drawnAs);
      withSpan.forEach((x, i) => moved.push([x, {Location: r.spans[i].mid, Span: [r.spans[i].a, r.spans[i].b]}]));
    }
    items.filter(x => !x.p.span).forEach(x => moved.push([x, {Location: [x.p.location[0] + d[0], x.p.location[1] + d[1]]}]));
    setPls(moved.map(([x, f]) => ({station: x.st.name, platform: x.n || null, fields: f}))).then(ok => { if (ok) say(`Moved ${moved.length} platform${moved.length > 1 ? 's' : ''} together`); render(); });
  }

  // ── the selected station's dots can be dragged: a platform's two ends (they snap onto the rail), or a platform that has no span yet ──
  // What is being dragged, or was just dropped and is still finding its rail, is held (held(): its platforms): nothing redraws it meanwhile. Drops are settled one after another, and saved in the background
  const inTurn = () => { let last = Promise.resolve(); return fn => { const p = last.then(fn); last = p.catch(() => {}); return p; }; };
  const settle = inTurn(), write = inTurn();
  const spanNow = (st, n) => { const s = ST.list.find(x => x.name === st.name), e = s && platList(s).find(([m]) => m === n); return e && e[1].span; };
  const dot = (ll, fn, tip, cls, held) => {
    const mk = L.marker(ll, {draggable: true, icon: L.divIcon({className: 'sthandle' + (cls ? ' ' + cls : ''), iconSize: /mid/.test(cls || '') ? [10, 10] : [14, 14]}), zIndexOffset: 1000, keyboard: false}).addTo(gHand);
    if (tip) mk.bindTooltip(tip, {direction: 'top', offset: [0, -8]});
    let press = null; mk.key = held()[0];                                      // held from the moment it is pressed: a redraw between the press and the first movement would lose the drag
    const free = p => { for (const k of p.keys) { const c = ST.held.get(k) - 1; if (c) ST.held.set(k, c); else { ST.held.delete(k); if (drawn.has(k)) drawn.get(k).sig = null; } } draw(); };
    mk.getElement().addEventListener('pointerdown', () => {
      const p = press = {keys: held(), drag: false}; p.keys.forEach(k => ST.held.set(k, (ST.held.get(k) || 0) + 1));
      const off = () => { removeEventListener('pointerup', off, true); removeEventListener('pointercancel', off, true); setTimeout(() => { if (!p.drag) free(p); }, 50); };          // only clicked
      addEventListener('pointerup', off, true); addEventListener('pointercancel', off, true);
    });
    mk.on('dragstart', () => { map.dragging.disable(); if (press) press.drag = true; });
    mk.on('dragend', async () => {
      map.dragging.enable(); lenHide(); const ll = mk.getLatLng(), p = press;
      try { await settle(() => fn(ll)); } catch (e) { say(e.message); }
      if (p) free(p); else draw();
    });
    return mk;
  };
  // A line square to the track through each end of a platform, as where one is being drawn: it shows where the platform stops, also while an end is dragged
  function ticks(r) {
    const pts = r.line.getLatLngs().map(p => map.latLngToLayerPoint(p)); if (pts.length < 2) return; r.tick = r.tick || [];
    [0, 1].forEach(i => {
      const row = i ? [...pts].reverse() : pts, c = r.mk[i] ? map.latLngToLayerPoint(r.mk[i].getLatLng()) : row[0], o = row.find(p => p.distanceTo(row[0]) > 6) || row[row.length - 1], n = Math.hypot(o.x - row[0].x, o.y - row[0].y) || 1;
      const by = outPx(r.sp[i]), x = (o.y - row[0].y) / n * by, y = -(o.x - row[0].x) / n * by, ll = [[c.x - x, c.y - y], [c.x + x, c.y + y]].map(p => map.layerPointToLatLng(p)), ink = ST.ends.has(r.key + '|' + (i ? 'b' : 'a')) ? '#22d3ee' : '#ffd23f';
      if (r.tick[i]) { r.tick[i].forEach(l => l.setLatLngs(ll)); return; }
      r.tick[i] = [['#000', 4, .55], [ink, 2, 1]].map(([color, weight, opacity]) => { const l = L.polyline(ll, {renderer: R, color, weight, opacity, lineCap: 'butt', interactive: false}); l.key = r.key; return l.addTo(gHand); });
    });
  }
  map.on('zoomend', () => ST.regs.forEach(ticks));
  const snapTo = async ll => (await api('/api/snap?' + q({map: S.mapName, lat: ll.lat, lng: ll.lng, max_m: 30}))).point;
  function handles(st, n, sp, loc, line) {
    if (!active || ST.draw) return;
    const label = title(st) + (n ? ` {${plainPl(n)}}` : '');
    const mine = () => [pk(st, n)];
    if (!sp) { dot(loc, ll => { setPl(st.name, n || null, {Location: [ll.lat, ll.lng]}); }, `Drag ${label}`, '', mine); return; }
    const rec = {st, n, sp, line, key: pk(st, n), mk: []}; ST.regs.push(rec);
    ['a', 'b'].forEach(end => {                                                  // an end slides along the rail it is on (it will not hop to a parallel track)
      const i = end === 'a' ? 0 : 1, ek = rec.key + '|' + end, mk = dot(sp[i], async ll => {
        if (ST.ends.has(ek) && ST.ends.size > 1) return moveEnds([ll.lat - sp[i][0], ll.lng - sp[i][1]]);          // one of several selected ends: they all move
        try {
          const pt = await snapTo(ll); if (!pt) { say('No rail within 30 m of there: the platform end stays where it was'); return draw(); }
          const other = (spanNow(st, n) || sp)[1 - i], r = await api('/api/platform_spans_through', {method: 'POST', body: {map: S.mapName, a: end === 'a' ? pt : other, b: end === 'a' ? other : pt, keep: 1 - i}});
          if (!r.span) { say('That is not the same continuous track as the other end: drag the middle dot to move the whole platform to another track'); return draw(); }
          drawnAs(r.span); setPl(st.name, n || null, {Location: r.span.mid, Span: [r.span.a, r.span.b]});
        } catch (e) { say(e.message); draw(); }
      }, `Drag the end of ${label} along the rail · Shift+click to select several ends, then drag any selected one`, ST.ends.has(ek) ? 'sel' : '', () => ST.ends.has(ek) && ST.ends.size > 1 ? [rec.key, ...ST.regs.filter(r => r !== rec && (ST.ends.has(r.key + '|a') || ST.ends.has(r.key + '|b'))).map(r => r.key)] : mine());
      rec.mk[i] = mk;
      mk.on('click', ev => { if (ev.originalEvent && ev.originalEvent.shiftKey) { L.DomEvent.stopPropagation(ev); toggleEnd(ek); } });
      mk.on('drag', ev => {
        const cur = ev.target.getLatLng(); ev.target.closeTooltip(); lenShow(cur, Math.round(map.distance(cur, ST.ends.has(ek) && ST.ends.has(rec.key + '|' + (i ? 'a' : 'b')) ? [cur.lat + sp[1 - i][0] - sp[i][0], cur.lng + sp[1 - i][1] - sp[i][1]] : sp[1 - i])) + ' m');
        const dl = [cur.lat - sp[i][0], cur.lng - sp[i][1]];
        if (!(ST.ends.has(ek) && ST.ends.size > 1)) { line.setLatLngs(rec.mk.map(m => m.getLatLng())); ticks(rec); return; }
        for (const r of ST.regs) {                                              // the other selected ends follow the one being dragged
          const p = [0, 1].map(j => ST.ends.has(r.key + '|' + (j ? 'b' : 'a')) ? [r.sp[j][0] + dl[0], r.sp[j][1] + dl[1]] : r.sp[j]);
          r.line.setLatLngs(p); [0, 1].forEach(j => { if (r.mk[j] && r.mk[j] !== ev.target && ST.ends.has(r.key + '|' + (j ? 'b' : 'a'))) r.mk[j].setLatLng(p[j]); }); ticks(r);
        }
      });
    });
    ticks(rec);
    dot(loc, async ll => {                                                       // the middle moves the whole platform, onto whichever track it is dropped on
      try {
        const was = spanNow(st, n) || sp, r = await api('/api/platform_slide', {method: 'POST', body: {map: S.mapName, to: [ll.lat, ll.lng], a: was[0], b: was[1]}});
        if (!r.span) { say('The platform does not fit on a rail there'); return draw(); }
        drawnAs(r.span); setPl(st.name, n || null, {Location: r.span.mid, Span: [r.span.a, r.span.b]});
      } catch (e) { say(e.message); draw(); }
    }, `Drag ${label} onto another track`, 'mid', mine);
  }

  // which map(s) a platform serves is derived from the patterns that stop there: 'here' = this map, 'other' = only the other one, 'none' = nothing yet
  const mapKey = () => S.mapName === 'present' ? 'Present' : 'Fantasy';
  const useOf = (st, n) => { const u = (st.used || {})[n || ''] || [], k = mapKey(); return u.includes(k) ? 'here' : u.length ? 'other' : 'none'; };
  const useText = (st, n) => { const u = (st.used || {})[n || ''] || []; return u.length === 2 ? 'Present + Future routes' : u.length ? (u[0] === 'Present' ? 'Present routes only' : 'Future routes only') : 'no routes stop here'; };
  // which map(s) a platform is on: the setting chosen for it ('present' / 'future'; none: both). A new platform is on the map it was made on.
  const availOf = (st, n) => (st.maps || {})[n || ''] || 'both';                  // what the platform is (n '' : the station's own setting)
  // A new station or platform made on the Present map is on both maps; one made on the Future map is Future only (on a Future-only station a Present-made platform stays Present)
  const newOn = st => S.mapName === 'future' ? 'future' : st && availOf(st, '') === 'future' ? 'present' : 'both';
  const offHere = (st, n) => { const v = availOf(st, n); return v !== 'both' && v !== S.mapName; };
  const AVTXT = {present: 'Present only', both: 'Both maps', future: 'Future only'};
  const setMaps = (st, n, value) => put('/api/platform_maps', 'PUT', {station: st.name, platform: n || null, value}, r => `${n || st.name}: ${AVTXT[value].toLowerCase()}` + (r.lost ? ` · ${r.lost} route${r.lost > 1 ? 's' : ''} no longer stop${r.lost > 1 ? '' : 's'} here` : ''));
  function avSeg(st, n, own) {                                                  // Present | Both | Future, for one platform (n) or the whole station (n null)
    const seg = el('div', 'seg avseg'), cur = availOf(st, n);
    for (const v of ['present', 'both', 'future']) {
      const b = el('button', 'av-' + v + (cur === v ? ' on' : ''), v === 'present' ? 'Present' : v === 'future' ? 'Future' : 'Both');
      b.title = v === 'both' ? 'On the Present map and the Future map' : `Only on the ${v === 'present' ? 'Present' : 'Future'} map`;
      b.onclick = () => { if (n === null || cur !== v || own === false) setMaps(st, n, v); };       // the station's own buttons always apply: every platform takes the setting
      seg.append(b);
    }
    return seg;
  }
  const fold = new Map();                                                      // per station: are its platform cards open
  const useTip = 'Which maps\' routes stop at this platform now. Where the platform exists is set by the Present / Both / Future switch above.';
  // a platform may have a Future version (a different span / position on the Future map): the same platform, shown as it is on the map being edited
  const futOf = (st, n) => (st.future || {})[n || ''] || null;
  const onFuture = () => S.mapName === 'future';
  const shown = (b, f) => (f && onFuture()) ? {location: f.Location || b.location, span: f.Span !== undefined ? f.Span : b.span} : b;
  const platList = st => (st.single ? [['', {location: st.location, span: st.span, Type: undefined}]] : Object.entries(st.platforms).map(([n, p]) => [n, {location: p.Location, span: p.Span, Type: p.Type, Label: p.Label}]))
    .map(([n, b]) => {
      let f = futOf(st, n); const o = ST.moved.get(pk(st, n)), g = o && o.fields;          // moved, and not in the saved list yet: where it was put
      if (o && o.fut) f = {...f, ...g}; else if (o) b = {...b, location: g.Location || b.location, span: 'Span' in g ? g.Span : b.span};
  Object.assign(Stns, {shapeOf, platList});          // the route drawn in tracer.js goes on along the platforms it ends at
      const v = shown(b, f); return [n, {...b, base: b, fut: f, location: v.location, span: v.span}];
    });
  let munCache = null;                                                          // the municipalities already used: fetched once, filtered in the browser as you type
  const loadMuns = () => munCache || (munCache = api('/api/municipalities').catch(e => { munCache = null; return []; }));
  const firstName = async st => st.single ? (await askText('Name its existing platform', 'Main', `${title(st)} gets a second platform, so the one it has needs a name too.`, 'Save')) || 'Main' : null;
  const nearStations = ll => ST.list.map(s => ({s, d: km(ll, s.location)})).sort((a, b) => a.d - b.d);
  // ── a station of the detailed map ──
  function selectStation(name) { if (name !== ST.sel) ST.ends.clear(); ST.sel = name; gCand.clearLayers(); draw(); render(); }
  const put = async (url, method, body, ok, done) => { try { const r = await write(() => api(url, {method, body})); if (done) done(true); await refresh(false); say((r.problems || []).length ? 'Saved, but ' + noId(r.problems.join('; ')) : (typeof ok === 'function' ? ok(r) : ok) || (r.reports && r.reports.length ? `Saved; updating ${r.reports.length} route${r.reports.length > 1 ? 's' : ''} that stop here` : 'Saved')); return r; } catch (e) { if (done) done(false); await refresh(false); say(e.message); } };          // edits are sent one at a time, in the order they were made
  // before deleting a platform (n) or a whole station (no n): the routes stopping there, on either map, are named and nothing is deleted
  async function okToDelete(st, n, what) {
    let users = [];
    try { users = await api('/api/platform_users?' + new URLSearchParams({station: st.name, platform: n || ''})); } catch (e) { say(e.message); }
    if (!users.length) return askDelete(what);
    await askTell(`${what} can't be deleted`, `${users.length === 1 ? 'A route stops' : users.length + ' routes stop'} there:\n\n` + users.map(u => `• ${u.map}: ${u.operator} ${u.line} (${u.pattern})`).join('\n') + '\n\nTake it out of their stops first.');
    return false;
  }
  const setSt = (name, fields) => put('/api/station', 'PUT', {name, fields});
  const setPl = async (station, platform, fields) => {
    const st = ST.list.find(x => x.name === station), geo = ['Location', 'Span'].filter(k => k in fields);
    if (onFuture() && st && futOf(st, platform) && geo.length) {                 // editing the Future version of this platform: only Future routes are affected
      const f = {}; geo.forEach(k => f[k] = fields[k]);
      const r = await put('/api/platform_future', 'PUT', {station, platform: platform || null, fields: f}, 'Saved (Future version)', showMoved([{station, platform, fields: f}], true));
      const rest = Object.fromEntries(Object.entries(fields).filter(([k]) => !geo.includes(k)));
      if (Object.keys(rest).length) await put('/api/platform', 'PUT', {station, platform, fields: rest});
      return r;
    }
    return put('/api/platform', 'PUT', {station, platform, fields}, '', geo.length ? showMoved([{station, platform, fields}]) : null);
  };
  // A moved platform is drawn in its new place at once, and stays there until a saved list that has the move is in (or the save fails: back to where it was). Returns what to call when the save is over
  function showMoved(items, fut) {
    const own = items.map(x => { const k = pk({name: x.station}, x.platform), o = {fields: x.fields, fut: !!fut, saved: false}; ST.moved.set(k, o); return [k, o]; });
    draw();
    return ok => { for (const [k, o] of own) if (ok) o.saved = true; else if (ST.moved.get(k) === o) ST.moved.delete(k); if (!ok) draw(); };
  }
  // several platforms moved together: one save
  async function setPls(items) {
    const own = items.filter(x => { const st = ST.list.find(s => s.name === x.station); return onFuture() && st && futOf(st, x.platform); }), rest = items.filter(x => !own.includes(x));
    const all = await Promise.all([...(rest.length ? [put('/api/platform', 'PUT', {items: rest}, '', showMoved(rest))] : []), ...own.map(x => setPl(x.station, x.platform, x.fields))]);
    return all.every(Boolean);
  }
  const rebind = (st, n) => put('/api/platform_future', 'DELETE', {station: st.name, platform: n || null}, `${n || st.name}: shared with Present again`);

  // ── hand-drawn span: click two points on the rail ──
  function startDraw(kind, station, platform) {
    if (kind === 'newstation') ST.sel = null;                       // a new station is started from anywhere: leave the one being edited
    ST.draw = {kind, station, platform, pts: []}; map.getContainer().style.cursor = 'crosshair'; gCand.clearLayers(); draw(); render(); say('');
  }
  const tracksOf = d => d.kind === 'span' ? 1 : ST.tracks;          // how many tracks get a platform: the clicked one and the ones beside it
  const spansTo = async (d, at) => (await api('/api/platform_spans', {method: 'POST', body: {map: S.mapName, between: [d.pts[0], at], count: tracksOf(d)}})).spans;
  const endDot = p => L.circleMarker(p, {renderer: R, radius: 5.5, color: '#fff', weight: 2, fillColor: '#22d3ee', fillOpacity: 1, interactive: false}).addTo(gCand);
  const outPx = p => Math.max(OUT_PX, OUT_M / (156543.03 * Math.cos((p.lat ?? p[0]) * Math.PI / 180) / 2 ** map.getZoom()));
  const OUT_M = 6, OUT_PX = 20;
  const endDots = (pts, way) => {          // one a track, joined by a thin line from the first track across to the last and on past both, several meters or so far as can be seen; a lone one has it square to its track (way: [north, east] along the rail)
    if (pts.length > 1) {
      let a = pts[0], b = pts[1]; for (const p of pts) for (const o of pts) if (km(p, o) > km(a, b)) { a = p; b = o; }
      const row = [...pts].sort((p, o) => km(a, p) - km(a, o)), on = (from, to) => {          // from the end dot straight on
        const f = map.latLngToLayerPoint(from), t = map.latLngToLayerPoint(to), n = Math.hypot(t.x - f.x, t.y - f.y) || 1, by = outPx(to); return map.layerPointToLatLng([t.x + (t.x - f.x) / n * by, t.y + (t.y - f.y) / n * by]);
      };
      L.polyline([on(row[1], row[0]), ...row, on(row[row.length - 2], row[row.length - 1])], {renderer: R, color: '#22d3ee', weight: 2, interactive: false}).addTo(gCand);
    }

    if (pts.length === 1 && way) {
      const c = map.latLngToLayerPoint(pts[0]), n = Math.hypot(way[0], way[1]) || 1, by = outPx(pts[0]), x = way[0] / n * by, y = way[1] / n * by;
      L.polyline([[c.x - x, c.y - y], [c.x + x, c.y + y]].map(p => map.layerPointToLatLng(p)), {renderer: R, color: '#22d3ee', weight: 2, interactive: false}).addTo(gCand);
    }

    pts.forEach(endDot);
  };
  const wayOf = (sp, last) => { const ps = last ? [...sp.pts].reverse() : sp.pts, a = ps[0], b = ps.find(p => km(a, p) > 1) || ps[ps.length - 1]; return [b[0] - a[0], (b[1] - a[1]) * Math.cos(a[0] * Math.PI / 180)]; };          // which way a platform sets off from its start, or its end
  const bothEnds = spans => { endDots(spans.map(s => s.a), wayOf(spans[0])); endDots(spans.map(s => s.b), wayOf(spans[0], true)); };
  const aim = on => map.getContainer().classList.toggle('aiming', !!on);          // the dots or the platform are under the mouse: nothing else there answers to it
  // how long a platform is, beside the pointer while it is drawn out or an end of it is dragged
  let lenTip = null, lenAt = null;
  const lenShow = (ll, text) => { lenAt = ll; if (!text) return lenHide(); if (!lenTip) lenTip = L.tooltip({permanent: true, direction: 'right', offset: [16, 0], className: 'lentip', interactive: false}); lenTip.setContent(text).setLatLng(ll); if (!map.hasLayer(lenTip)) lenTip.addTo(map); };
  const lenHide = () => { if (lenTip) { lenTip.remove(); lenTip = null; } };
  const PICKS = ['span', 'newstation', 'newplatform'];          // drawn with two clicks on a rail
  let overAt = null, overBusy = false;
  async function showStarts(at) {          // blue dots on the rail (and on those beside it that get a platform too) where the platform would start; they keep up with the mouse, one request at a time
    overAt = at; if (overBusy) return; overBusy = true;
    try {
      while (overAt) {
        const d = ST.draw, p = overAt; overAt = null; if (!active || !d || !PICKS.includes(d.kind)) break;
        const r = await api('/api/platform_starts?' + q({map: S.mapName, lat: p[0], lng: p[1], count: tracksOf(d)}));
        if (!active || ST.draw !== d) break;
        if (d.pts.length && d.pts[0] !== p) continue;          // clicked meanwhile: only the dots of the click itself count
        if (d.pts.length) { d.starts = r.points; d.way = r.way; }
        if (!d.pts.length || !d.busy && !d.seen) { gCand.clearLayers(); endDots(r.points, r.way); aim(r.points.length); }
      }
    } catch (_) {} finally { overBusy = false; if (overAt) showStarts(overAt); }
  }
  function endDraw() { ST.draw = null; aim(false); lenHide(); map.getContainer().style.cursor = ''; box.querySelectorAll('button[data-draw].on').forEach(b => b.classList.remove('on')); }
  function drawBtn(b, kind, station = null, platform = null) {          // a button that starts drawing: lit while its drawing goes on, and clicked again it stops
    const mine = () => ST.draw && ST.draw.kind === kind && (ST.draw.station || null) === station && (ST.draw.platform || null) === platform;
    b.dataset.draw = kind; b.classList.toggle('on', !!mine());
    b.onclick = () => { b.blur(); if (!mine()) return startDraw(kind, station, platform); endDraw(); gCand.clearLayers(); say(''); draw(); render(); }; return b;
  }
  map.on('click', async ev => {
    const d = ST.draw; if (!active || !d) return;
    if (d.kind === 'move') { endDraw(); await setPl(d.station, d.platform, {Location: [ev.latlng.lat, ev.latlng.lng], Span: null}); return render(); }
    if (d.busy) return;
    const at = [ev.latlng.lat, ev.latlng.lng]; clearTimeout(prevT); prevSeq++;
    if (!d.pts.length) { d.pts.push(at); d.starts = null; d.seen = false; showStarts(at); return say('Now click the end of the platform on the same rail'); }
    let spans; d.busy = true; try { spans = await spansTo(d, at); } catch (e) { return say(e.message); } finally { d.busy = false; }
    if (ST.draw !== d) return;
    const sp = spans[0], got = spans.filter(Boolean), want = tracksOf(d);
    if (sp && got.length < want) { gCand.clearLayers(); endDots(d.starts || [], d.way); return say(`Only ${got.length} track${got.length > 1 ? 's' : ''} side by side there: choose fewer tracks, or click another end`); }
    if (sp && want > 1) { endDraw(); await saveSet(spans); gCand.clearLayers(); return render(); }
    if (!sp) { gCand.clearLayers(); aim(false); lenHide(); d.pts = []; return say('Those two points are not on the same rail: try again'); }
    const loc = sp.mid, span = [sp.a, sp.b]; endDraw(); gCand.clearLayers();
    if (d.kind === 'newstation') {
      const name = await askText('New station', '', '', 'Create'); if (!name) return say('');
      const near = nearStations(loc).find(x => x.s.region && x.d < 8000);
      let made; try { made = await api('/api/station', {method: 'POST', body: {name, location: loc, span, region: near ? near.s.region : null, maps: newOn(null)}}); } catch (e) { return say(e.message); }
      await refresh(); selectStation(made.name); return say(`Made ${name} with ${count(1)}`);                  // the backend may have given it a hidden tag (same name as another station)
    }
    if (d.kind === 'newplatform') {
      const pn = await askText('New platform', '', '', 'Add'); if (!pn) return say('');
      const stn = ST.list.find(x => x.name === d.station);
      await put('/api/platform', 'POST', {station: d.station, platform: pn, location: loc, span, first: await firstName(stn), maps: newOn(stn)}, `Added ${pn}`);
    } else await setPl(d.station, d.platform, {Location: loc, Span: span});
    render();
  });

  async function saveSet(spans) {                                                // new platforms, one a track: added to the selected station, or a new station
    const sp = s => [s.a, s.b], sel = ST.sel && ST.list.find(s => s.name === ST.sel);
    try {
      if (sel) {                                                                 // adds to the selected station
        const have = new Set(Object.keys(sel.platforms || {}).map(plainPl)), names = []; let k = 1;
        for (let i = 0; i < spans.length; i++) { while (have.has('Track ' + k)) k++; names.push('Track ' + k); have.add('Track ' + k); }
        const first = sel.single ? await firstName(sel) : 'Main';
        await api('/api/platform', {method: 'POST', body: {station: sel.name, items: spans.map((s, i) => ({platform: names[i], location: s.mid, span: sp(s)})), first, maps: newOn(sel)}});
        await refresh(); say(`Added ${names.join(', ')} to ${title(sel)}`); selectStation(sel.name); return;
      }
      const name = await askText('New station', '', spans.length > 1 ? `With these ${spans.length} platforms.` : '', 'Create'); if (!name) return say('');
      const near = nearStations(spans[0].mid).find(x => x.s.region && x.d < 8000);
      const made = await api('/api/station', {method: 'POST', body: {name, location: spans[0].mid, span: sp(spans[0]), region: near ? near.s.region : null, maps: newOn(null),
        more: spans.slice(1).map((s, i) => ({platform: 'Track ' + (i + 2), location: s.mid, span: sp(s)}))}});          // the station and all its platforms in one go
      await refresh(); selectStation(made.name); say(`Made ${name} with ${count(spans.length)}`);
    } catch (e) { say(e.message); await refresh(); }
  }
  let prevT = null, prevSeq = 0, mouseAt = null;
  map.on('mousemove', ev => { mouseAt = [ev.latlng.lat, ev.latlng.lng]; stretch(mouseAt); });
  function setCount(n) {          // what is being drawn follows at once
    ST.tracks = n; render(); const d = ST.draw; if (!d || !PICKS.includes(d.kind) || !mouseAt) return;
    if (d.pts.length) showStarts(d.pts[0]); stretch(mouseAt);
  }
  document.addEventListener('keydown', e => {          // 1-9 while the tab is open: that many tracks for the next station or platforms; =: the + Station button
    if (!active || !/^[1-9=]$/.test(e.key) || e.ctrlKey || e.metaKey || e.altKey || ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
    e.preventDefault(); e.stopPropagation(); if (e.key !== '=') return setCount(+e.key);          // (= is not the map's zoom here)
    const b = document.querySelector('#stpanel button[data-draw=newstation]'); if (e.repeat) return; if (b) b.click(); else startDraw('newstation');
  }, true);
  function stretch(at) {                                                         // the platforms stretch from the first click to the cursor, on every track that gets one
    const d = ST.draw; if (!active || !d || d.busy || !PICKS.includes(d.kind)) return;
    if (!d.pts.length) return void showStarts(at);
    clearTimeout(prevT); const seq = ++prevSeq; lenAt = at; if (lenTip) lenTip.setLatLng(at);
    prevT = setTimeout(async () => {
      try {
        const r = await spansTo(d, at); if (seq !== prevSeq || !active || ST.draw !== d || d.pts.length !== 1) return;
        d.seen = true; aim(r.some(Boolean)); gCand.clearLayers(); r.forEach(s => s && L.polyline(s.pts, {renderer: R, color: '#22d3ee', weight: 7, opacity: .85, lineCap: 'butt', interactive: false}).addTo(gCand));
        const got = r.filter(Boolean); if (got.length) bothEnds(got); else endDots(d.starts || [], d.way);
        lenShow(lenAt, [...new Set(got.map(s => Math.round(s.length_m) + ' m'))].join(' · ')); say(!got.length ? 'Now click the end of the platform on the same rail' : got.length < tracksOf(d) ? `Only ${got.length} track${got.length > 1 ? 's' : ''} side by side here` : `Click the end: ${got.map(s => Math.round(s.length_m) + ' m').join(', ')}`);
      } catch (_) {}
    }, 50);
  }
  // A search box of the other stations, the nearest first: picking one calls go(station)
  function stationBox(hint, from, skip, go) {
    const i = el('input'); i.placeholder = hint; i.spellcheck = false;
    const far = x => km(from, x.location), dist = m => m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(m < 1e4 ? 1 : 0)} km`;
    Combo(i, {load: () => ST.list.filter(x => !skip.has(x.name)).sort((a, b) => far(a) - far(b)), text: title, sub: x => x.region ? x.region[0] || x.region[1] : '', badge: x => dist(far(x)), empty: 'No station with that name', onCommit: x => { if (x && x.name) go(x); }});
    return i;
  }
  const count = n => `${n} platform${n > 1 ? 's' : ''}`;
  async function regroup(platforms, to, msg) {
    say('Moving…'); const r = await put('/api/regroup', 'POST', {platforms, ...to}, msg);
    if (r) { ST.pick.clear(); ST.ends.clear(); ST.sel = r.name; draw(); render(); say(msg); }
  }
  // The selected platforms made a station of their own, or moved to another one
  function splitBox(items) {
    const w = el('div', 'stsplit'), from = [...new Set(items.map(x => x.st))], picks = items.map(x => ({station: x.st.name, platform: x.n || null}));
    const whole = from.length === 1 && items.length >= platList(from[0]).length, name = el('input'), go = el('button', 'primary', 'Split off');
    name.placeholder = 'New station name'; name.disabled = go.disabled = whole;
    go.onclick = () => { const n = name.value.trim(); if (!n) { name.focus(); return say('Give the new station a name first'); } regroup(picks, {name: n}, `${count(items.length)} split off as ${n}`); };
    name.onkeydown = e => { if (e.key !== 'Escape') e.stopPropagation(); if (e.key === 'Enter') go.click(); };
    const r1 = el('div', 'stfield'), r2 = el('div', 'stfield');
    r1.append(name, go);
    r2.append(el('span', 'fl', 'Move to'), stationBox('Another station', items[0].p.location, new Set(from.map(s => s.name)), x => regroup(picks, {into: x.name}, `${count(items.length)} moved to ${title(x)}`)));
    w.append(r1); if (whole) w.append(el('div', 'c stnote', 'That is every platform it has: leave one unselected to split the station')); w.append(r2); return w;
  }

  function pickCard() {
    const card = el('div', 'stcard stpick'), n = ST.pick.size, sel = ST.sel && ST.list.find(s => s.name === ST.sel);
    card.append(el('div', 'stcap', `${n} platform${n > 1 ? 's' : ''} selected`), el('div', 'c stnote', 'Drag the blue handle on the map to move them together. Shift+click a platform to add or remove it.'));
    const acts = el('div', 'stacts');
    if (sel && !sel.single) { const all = el('button', '', 'Select all of this station'); all.onclick = () => { for (const [pn] of platList(sel)) ST.pick.set(pk(sel, pn), {station: sel.name, platform: pn || ''}); draw(); render(); }; acts.append(all); }
    const clr = el('button', '', 'Clear'); clr.onclick = () => { ST.pick.clear(); draw(); render(); }; acts.append(clr); card.append(acts);
    const items = pickedItems(); if (items.length) card.append(splitBox(items));
    return card;
  }

  // ── panel ──
  function row(...kids) { const r = el('div', 'strow'); r.append(...kids); return r; }
  // The panel fits the window: what is at hand (the selection, the station's name) on top, then one thing about the station at a time, which scrolls by itself and stays where it was when redrawn
  const TABS = [['plats', 'Platforms'], ['groups', 'Groups'], ['lines', 'Lines'], ['about', 'Details']]; let bodyOf = null;
  const tabOf = st => { const t = lsGet('tracerStationTab', 'plats'); return TABS.some(x => x[0] === t) && !(st.single && t === 'groups') ? t : 'plats'; };
  function showTab(st, t) { lsSet('tracerStationTab', t); if (t !== 'groups' && groupOpen.delete(st.name)) draw(); render(); }          // a group is edited only while it is in sight

  function render(full = true) {
    if (!active) return;
    const was = box.querySelector('.stbody'), top = was ? was.scrollTop : 0; box.textContent = ''; paintGroup = () => {};
    const bar = row(); bar.classList.add('stbar'); const ns = el('button', 'primary', '＋ Station'); ns.title = 'Click the two ends of its first platform on a rail (=)'; drawBtn(ns, 'newstation');
    const seg = el('span', 'seg'); seg.title = 'How many tracks get a platform, for New station and Add platform: span one, and the rails beside it get the same (keys 1–9 while you draw)';
    for (const n of [1, 2, 3, 4]) { const b = el('button', '', String(n)); b.dataset.n = n; seg.append(b); }
    trackPick(seg, setCount); trackShow(seg, ST.tracks);
    bar.append(ns, el('span', 'grow'), el('span', 'c', 'Tracks'), seg); box.append(bar);
    const bare = ST.list.filter(s => !s.region), held = el('div', 'stheld'); if (bare.length) held.append(bareCard(bare)); if (ST.pick.size) held.append(pickCard()); if (ST.ends.size) held.append(endsCard()); if (held.firstChild) box.append(held);
    gNear.clearLayers(); if (ST.sel) renderStation(); else if (!ST.draw) box.append(nearList());
    box.append(el('div', 'stmsg', ST.msg));
    const body = box.querySelector('.stbody'), of = body && ST.sel + '|' + body.dataset.tab; if (body && of === bodyOf) body.scrollTop = top; bodyOf = of;
  }
  // With no station open: those in view on this map, the nearest to its middle first. Each lights up on the map while pointed at, and opens with a click
  const gNear = L.layerGroup().addTo(map), NEAR_MAX = 60, NEAR_Z = 15; let nearAt = '', nearTop = 0;
  function nearList() {
    const w = el('div', 'stnear'), view = map.getBounds(), mid = map.getCenter(), got = [];
    for (const s of ST.list) {
      let best = null; for (const [n, p] of platList(s)) if (p.location && !offHere(s, n) && view.contains(p.location)) { const d = km(mid, p.location); if (best === null || d < best) best = d; }
      if (best !== null) got.push([best, s]);
    }
    got.sort((a, b) => a[0] - b[0]); w.append(el('div', 'c sthint', got.length ? `${got.length} station${got.length > 1 ? 's' : ''} in view` : 'No stations in view'));
    for (const [, s] of got.slice(0, NEAR_MAX)) {
      const r = stationRow(s); w.append(r);
      r.onclick = () => map.getZoom() >= NEAR_Z ? selectStation(s.name) : goStation(s);
      r.onmouseenter = () => { gNear.clearLayers(); for (const [n, p] of platList(s)) if (p.location && !offHere(s, n)) L.circleMarker(p.location, {renderer: R, radius: 11, color: '#ffd23f', weight: 3, fillOpacity: 0, interactive: false}).addTo(gNear); };
      r.onmouseleave = () => gNear.clearLayers();
    }
    if (got.length > NEAR_MAX) w.append(el('div', 'c sthint', `${got.length - NEAR_MAX} more: zoom in to see them`));
    const at = S.mapName + mid + map.getZoom(); if (at !== nearAt) nearTop = 0; nearAt = at; w.onscroll = () => { nearTop = w.scrollTop; }; setTimeout(() => { if (w.isConnected) w.scrollTop = nearTop; }, 0);
    return w;
  }
  const placeOf = s => (s.region || []).slice(0, 2).filter(Boolean).join(', ');          // its municipality and subdivision
  function stationRow(s) { const r = el('div', 'sres'); r.append(el('b', '', title(s)), el('span', 'c', s.single ? '1 platform' : `${Object.keys(s.platforms).length} platforms`), el('span', 'c in', placeOf(s))); return r; }
  function goStation(s) {
    const pts = platList(s).map(([, p]) => p.location);
    if (pts.length > 1) map.fitBounds(L.latLngBounds(pts).pad(0.5), {maxZoom: 17}); else map.setView(pts[0], Math.max(map.getZoom(), 15));
    setTool('stations'); selectStation(s.name);
  }
  function bareCard(bare) {                                                      // the stations without a municipality, filled in all at once
    const card = el('div', 'stcard stbare'), go = el('button', '', 'Find them');
    go.title = bare.slice(0, 12).map(title).join('\n') + (bare.length > 12 ? `\nand ${bare.length - 12} more` : '');
    go.onclick = async () => { go.disabled = true; const r = await put('/api/station_regions_missing', 'PUT', {}); munCache = null; go.disabled = false; if (!r) return;
      const rural = r.found.filter(x => !x[1][0]).length, left = bare.length - r.found.length;
      say(`${r.found.length} filled in` + (rural ? ` (${rural} outside every town: only the state)` : '') + (left ? `, ${left} with no borders to look in` : '')); render(); };
    card.append(el('span', '', `${bare.length} station${bare.length > 1 ? 's have' : ' has'} no municipality`), go); return card;
  }
  // ── the lines stopping here on the map in view: each opens its route ──
  const serving = {key: null, got: null, seq: 0};          // the last station asked about: what is known stays up while it is asked again
  function linesCard(st, tab) {          // tab: the button that says how many there are
    const key = S.mapName + '|' + st.name, seq = ++serving.seq, card = el('div', 'stcard stlines');
    if (serving.key !== key) Object.assign(serving, {key, got: null});
    const show = note => {
      const ls = serving.got, where = S.mapName === 'future' ? 'Future' : 'Present'; tab.textContent = 'Lines'; if (ls && ls.length) tab.append(el('small', '', String(ls.length))); card.textContent = '';
      if (!ls || !ls.length) return void card.append(el('div', 'c', note || (ls ? `No ${where} lines stop here` : 'Loading…')));
      for (const l of ls) {
        const many = l.runs.length > 1, r = el(many ? 'div' : 'button', 'stline'), dot = el('i'); dot.style.background = l.color;
        r.append(dot, el('b', '', l.line), el('small', '', l.operator)); card.append(r);
        if (!many) { r.title = `Open ${l.line}`; r.onclick = () => openRun(l, l.runs[0]); continue; }
        const ps = el('div', 'stpats'); card.append(ps);
        for (const x of l.runs) { const b = el('button', '', (runEntry(l, x) || {}).name || x.pattern); b.title = `Open ${l.line}, ${b.textContent}`; b.onclick = () => openRun(l, x); ps.append(b); }
      }
    };
    show();
    api('/api/station_lines?' + q({station: st.name, map: S.mapName})).then(ls => { if (seq !== serving.seq) return; const same = JSON.stringify(ls) === JSON.stringify(serving.got); serving.got = ls; if (!same) show(); }, e => { if (seq === serving.seq && !serving.got) show('Could not load: ' + e.message); });
    return card;
  }
  function runEntry(l, x) {          // its route in the list on the left; a line that is part of another line's run is shown there as itself where it can be
    const cat = S.mapName === 'future' ? 'Fantasy' : 'Present', of = S.catalog.filter(c => c.operator === l.operator && c.category === cat);
    return of.find(c => c.line === l.line && (l.line === x.line ? c.pattern === x.pattern : c.via && c.via.line === x.line && c.via.pattern === x.pattern)) || of.find(c => c.line === x.line && c.pattern === x.pattern);
  }
  function openRun(l, x) { const p = runEntry(l, x); if (p) selectPattern(p); else say('That route is no longer there'); }

  function renderStation() {
    const st = ST.list.find(s => s.name === ST.sel); if (!st) return;
    const btn = (text, title, fn, cls) => { const b = el('button', cls || '', text); b.title = title; b.onclick = fn; return b; };
    const field = (name, ...kids) => { const r = el('div', 'stfield'); r.append(el('span', 'fl', name), ...kids); return r; };
    const pls = platList(st), tab = tabOf(st), ICON = {pin: '<path d="M8 15s5-4.6 5-8.5a5 5 0 0 0-10 0C3 10.4 8 15 8 15Z"/><circle cx="8" cy="6.5" r="1.8"/>', pen: '<path d="M10.5 2.5l3 3L6 13H3v-3z"/>', bin: '<path d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4M6.8 6.5v4.5M9.2 6.5v4.5"/>', x: '<path d="m4 4 8 8M12 4l-8 8"/>'};
    const icon = (what, name, hint, fn, cls = '') => { const b = btn('', hint, fn, 'icon ' + cls); b.setAttribute('aria-label', name); b.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true">${ICON[what]}</svg>`; return b; };
    // ── its name, where it is, and what is done to it as a whole ──
    const head = el('div', 'sthero'), names = el('div', 'stnames');
    names.append(el('h2', '', title(st)), el('div', 'c', [(st.region || []).filter(Boolean).join(', '), availOf(st, null) === 'both' && st.futureName ? `${st.futureName} on the Future map` : ''].filter(Boolean).join(' · ')));
    head.append(names, icon('pin', 'Open in Google Maps', 'Open in Google Maps (a new tab)', () => gmaps(st.location)),
      icon('pen', 'Rename station', 'Rename the station; every route, line and destination that uses it follows', async () => {
        const n = await askText('Rename station', title(st)); if (n && n !== title(st)) { const r = await put('/api/rename', 'POST', {station: st.name, name: n}, `Renamed to ${n}`); if (r) { ST.sel = r.name; draw(); render(); } }
      }),
      icon('bin', 'Delete station', 'Delete this station and all its platforms', async () => { if (await okToDelete(st, null, title(st))) { const r = await put('/api/platform', 'DELETE', {station: st.name, platform: null}, 'Deleted'); if (r) { ST.sel = null; draw(); render(); } } }, 'del'),
      icon('x', 'Close station', 'Close this station (Esc)', () => { groupOpen.delete(st.name); ST.pick.clear(); ST.ends.clear(); ST.sel = null; draw(); render(); }));
    const tabs = el('div', 'seg sttabs'), body = el('div', 'stbody'), tabBtn = {}; body.dataset.tab = tab; tabs.setAttribute('role', 'tablist');
    for (const [k, text] of TABS) {
      if (k === 'groups' && st.single) continue;
      const b = tabBtn[k] = el('button', k === tab ? 'on' : '', text), n = k === 'plats' ? pls.length : k === 'groups' ? Object.keys(st.groups || {}).length : 0;
      if (n) b.append(el('small', '', String(n))); b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(k === tab)); b.onclick = () => showTab(st, k); tabs.append(b);
    }
    box.append(head, tabs, body);
    const lines = linesCard(st, tabBtn.lines);
    if (tab === 'lines') body.append(lines); else if (tab === 'groups') groupsCard(st, btn, body); else if (tab === 'about') aboutCard(st, field, btn, body); else platforms(st, pls, field, btn, body);
  }
  // ── what is shared by all of a station's platforms ──
  function aboutCard(st, field, btn, body) {
    const card = el('div', 'stcard');
    const major = el('input'); major.type = 'checkbox'; major.checked = !!st.major; major.onchange = () => setSt(st.name, {Major: major.checked});
    const ml = el('label', 'chk'); ml.append(major, ' Major');
    // the municipality: typed (with suggestions from those already used); the country and state are found from where the station is
    const mun = el('input'); mun.value = (st.region && st.region[0]) || ''; mun.placeholder = st.region ? 'Outside every town' : 'City or town'; mun.title = 'The country and state are found automatically';
    const saveMun = (hit, typed) => { const v = (hit ? hit.municipality : typed || '').trim();
      return put('/api/station_region', 'PUT', hit ? {station: st.name, municipality: hit.municipality, subdivision: hit.subdivision, country: hit.country} : {station: st.name, municipality: v}, v ? 'Municipality saved' : 'No town: only the state is shown').then(r => { munCache = null; return r; }); };
    Combo(mun, {load: loadMuns, text: x => x.__create ? x.text : x.municipality, sub: x => `${x.subdivision}, ${x.country}`, badge: x => x.n > 1 ? `${x.n} stations` : '',
      create: t => ({__create: true, text: t}), createLabel: x => `Use “${x.text}” — country and state found from the station's location`, empty: 'Type a city or town', onCommit: saveMun});
    const again = el('button', '', 'Find'); again.title = 'Fill in the town, state and country from where the station is (looked up in borders kept on this computer)';
    again.onclick = async () => { again.disabled = true; const r = await put('/api/station_region', 'PUT', {station: st.name, find: true}); munCache = null; again.disabled = false; if (r && r.region) say(r.region[0] ? r.region.join(', ') : `Outside every town: ${r.region[1]}`); };
    card.append(field('Type', typeSel(st.type, v => setSt(st.name, {Type: v})), ml), field('Municipality', mun, again));
    if (!st.single) card.append(field('Maps', avSeg(st, null)));
    if (availOf(st, null) === 'both') {
      const fn = el('input'); fn.value = st.futureName || ''; fn.placeholder = title(st); fn.title = 'What the Future map calls this station (blank: the same name on both maps)';
      fn.onkeydown = e => { if (e.key !== 'Escape') e.stopPropagation(); if (e.key === 'Enter') fn.blur(); };
      fn.onchange = async () => { const t = fn.value.trim(), v = t === title(st) ? '' : t; if (v === (st.futureName || '')) return; await put('/api/future_name', 'PUT', {station: st.name, name: v}, v ? `Future name: ${v}` : 'Future name cleared'); render(); };
      card.append(field('Future name', fn));
    }
    body.append(card);
    const others = stationBox('Another station', st.location, new Set([st.name]), async x => {
      if (await askYes(`Merge into ${title(x)}?`, `${title(x)} keeps its name and gets ${title(st)}'s ${count(platList(st).length)}. Every route and destination follows.`, 'Merge')) regroup([{station: st.name}], {into: x.name}, `${title(st)} merged into ${title(x)}`); else render();
    }); others.title = 'This station becomes part of the one you pick';
    card.append(field('Merge into', others));
  }
  // ── its platforms: each one a card of its own; of many, only those opened from their chips, or all of them ──
  function platforms(st, pls, field, btn, body) {
    let fd = fold.get(st.name); if (!fd) fold.set(st.name, fd = {all: pls.length <= 3, open: new Set()});
    if (!st.single) {
      const chips = el('div', 'stchips');
      for (const [n] of pls) {
        const on = fd.all || fd.open.has(n), c = el('button', 'chip ' + useOf(st, n) + ' av-' + availOf(st, n) + (on ? ' on' : ''), plainPl(n)); c.title = AVTXT[availOf(st, n)] + ' · ' + useText(st, n); c.setAttribute('aria-pressed', String(on));
        c.onclick = () => { if (fd.all) { fd.all = false; fd.open = new Set(pls.map(x => x[0])); } fd.open.has(n) ? fd.open.delete(n) : fd.open.add(n); render(); }; chips.append(c);
      }
      const open = fd.all || fd.open.size > 0, all = btn(open ? 'Close all' : 'Open all', open ? 'Fold the platforms away' : 'Show every platform', () => { fd.all = !open; fd.open.clear(); render(); }, 'link'); chips.append(all); body.append(chips);
    }
    for (const [n, q] of pls) {
      if (!st.single && !fd.all && !fd.open.has(n)) continue;
      const pc = el('div', 'stplat'), ph = el('div', 'sthead');
      const cb = el('input'); cb.type = 'checkbox'; cb.checked = ST.pick.has(pk(st, n)); cb.title = 'Select, to move platforms together or split them off as their own station (Shift+click works on the map)'; cb.onchange = () => togglePick(st, n, cb.checked);
      ph.append(cb, el('b', '', n ? plainPl(n) : title(st)), el('span', 'c', q.span ? `${len(q.span)} m` : 'no span'));
      const av = el('div', 'stav'), uses = (st.used || {})[n || ''] || [], want = availOf(st, n);
      av.append(avSeg(st, n || null, !st.single && !(st.own || []).includes(n)));
      const clash = (want === 'present' && uses.includes('Fantasy')) || (want === 'future' && uses.includes('Present'));      // a route of a map the platform is not on stops here
      av.append(el('span', 'c' + (clash ? ' warn' : ''), clash ? `${want === 'present' ? 'Future' : 'Present'} routes still stop here` : st.single || (st.own || []).includes(n) ? useText(st, n) : `follows the station · ${useText(st, n)}`)); av.lastChild.title = useTip;
      if (n) {
        const x = btn('✕', 'Delete this platform', async () => { if (await okToDelete(st, n, `Platform ${plainPl(n)} of ${title(st)}`)) { await put('/api/platform', 'DELETE', {station: st.name, platform: n}, 'Deleted'); ST.sel = st.name; render(); } }, 'icon del');
        x.setAttribute('aria-label', 'Delete this platform'); ph.append(x);
        const gf = fromGroups(st, n);          // what it follows: its group where that sets something, else the station
        const t = typeSel(q.Type, v => setPl(st.name, n, {Type: v}), true, 'Airport' in gf ? plType(gf) : st.type); t.title = 'An airport platform (it follows its group or station until ticked or unticked here)';
        const mj = majorSel(q.Major, v => setPl(st.name, n, {Major: v}), 'Major' in gf ? !!gf.Major : !!st.major); mj.title = 'A major stop here (it follows its group or station until ticked or unticked here)';
        const pl = el('input'); pl.value = q.Label || ''; pl.placeholder = gf.Label ? `${gf.Label} (from its group)` : 'same as station'; pl.title = 'A name shown at this platform instead of the station\'s (blank: the station\'s)'; pl.onchange = () => setPl(st.name, n, {Label: pl.value.trim()});
        pc.append(ph, av, field('Label', pl), field('Type', t, mj));
      } else pc.append(ph, av);
      const lv = el('select'), cur = ((n ? q.Level : st.level) || 'Ground').toLowerCase();          // ground unless set: which platforms are drawn over which where they cross
      [['ground', 'Ground level'], ['elevated', 'Elevated'], ['underground', 'Underground']].forEach(([v, t]) => { const o = el('option', '', t); o.value = v; lv.append(o); });
      lv.value = cur; lv.title = 'Where this platform is: elevated platforms are drawn over ground-level ones, underground ones under them';
      lv.onchange = () => setPl(st.name, n || null, {Level: lv.value});
      pc.append(field('Level', lv));
      const acts = el('div', 'stacts');
      acts.append(drawBtn(btn('Span', 'Click two points on a rail to set the platform'), 'span', st.name, n || null));
      if (!q.span) acts.append(btn('Snap to rail', 'Give this platform a span on the nearest rail (about 80 m: drag its ends to fit)', async () => {
        try { const r = await api('/api/platform_default', {method: 'POST', body: {map: S.mapName, at: q.location}}); if (!r.span) return say('No rail within 40 m of this platform'); await setPl(st.name, n || null, {Location: r.span.mid, Span: [r.span.a, r.span.b]}); render(); } catch (e) { say(e.message); }
      }));
      if (!q.span) acts.append(btn('Move', 'Click the map to place this platform', () => { ST.draw = {kind: 'move', station: st.name, platform: n || null, pts: []}; map.getContainer().style.cursor = 'crosshair'; say('Click where the platform is (Esc cancels)'); }));
      if (n) {
        acts.append(btn('Rename', 'Rename this platform everywhere it is used', async () => {
          const nn = await askText('Rename platform', plainPl(n), 'It may match another platform here when the two are on different maps.');
          if (!nn || nn === plainPl(n)) return;
          const keys = Object.keys(st.platforms), plan = [];                           // renames in the order they were worked out
          const twinOk = (p, k) => ['present', 'future'].includes(availOf(st, p)) && ['present', 'future'].includes(availOf(st, k)) && availOf(st, p) !== availOf(st, k);
          const gone = new Set(), chain = [];                                           // renamed away already / being renamed further up the chain
          const clash = (name, me) => keys.find(k => k !== me && !gone.has(k) && !chain.includes(k) && plainPl(k) === name && !twinOk(me, k));
          const ask = async (me, name) => {                                                   // can `me` take `name`? if another platform is in the way, that one is renamed first
            const o = clash(name, me);
            if (o) {
              chain.push(me);                                                           // `me` is leaving its name, so the other may take it (a swap)
              for (;;) {
                const o2 = await askText(`Rename the other ${name}`, plainPl(me), `${title(st)} already has a platform called ${name}. What should that one be called?`);
                if (!o2) return false;
                if (o2 === name) { await askTell('Choose another name', `${name} is the name you are giving ${plainPl(me)}.`); continue; }
                if (!await ask(o, o2)) return false;
                break;
              }
              chain.pop();
            }
            plan.push([me, name]); gone.add(me); return true;
          };
          if (!await ask(n, nn)) { say('Rename cancelled'); return; }
          say('Renaming…'); await put('/api/rename', 'POST', {station: st.name, platforms: plan}, plan.length > 1 ? `Renamed ${plan.length} platforms` : `Renamed to ${nn}`);          // all at once
          render();
        }),
          btn('Merge', 'This is the same platform as another one of this station', async () => { const into = await askPick(`Merge ${plainPl(n)} into`, 'The platform you pick keeps its name, and the routes stopping at this one stop there.', Object.keys(st.platforms).filter(x => x !== n).map(x => [x, plainPl(x)]), 'Merge'); if (into) { await put('/api/rename', 'POST', {station: st.name, platform: n, into}, `Merged into ${plainPl(into)}`); render(); } }));
      }
      if (q.fut) {                                                                   // a separate Future shape made before platforms had their own Present / Future setting
        const fr = el('div', 'stfut'); fr.append(el('span', 'c warn', 'Has an old separate Future shape'), btn('Remove it', 'Use this platform as drawn on the Present map again', async () => { if (await askYes('Remove the old Future shape?', `${n ? plainPl(n) : title(st)} is then the same on both maps.`, 'Remove', true)) rebind(st, n); }));
        pc.append(fr);
      }
      pc.append(acts); body.append(pc);
    }
    const end = row(drawBtn(btn(ST.tracks > 1 ? `＋ ${ST.tracks} platforms` : '＋ Platform', 'Click two points on a rail'), 'newplatform', st.name)); end.classList.add('stend'); box.append(end);
  }
  const plType = f => 'Airport' in f ? (f.Airport ? 'Airport' : null) : undefined;
  // What a platform's groups set for it (Label, Major, Airport): the smallest group's where several set the same
  const fromGroups = (st, n) => Object.assign({}, ...Object.values(st.groups || {}).filter(x => x.platforms.includes(n)).sort((a, b) => b.platforms.length - a.platforms.length).map(x => x.fields || {}));
  // Platform groups: named sets of this station's platforms. A line's stop can use a group instead of platforms picked one by one, and follows it as platforms are added or taken out
  function groupsCard(st, btn, body) {
    const groups = Object.entries(st.groups || {}), names = Object.keys(st.platforms), save = (name, body, ok) => put('/api/platform_group', 'PUT', {station: st.name, name, ...body}, ok);
    const users = v => v.lines.length ? `${v.lines.length} line${v.lines.length > 1 ? 's' : ''}` : 'not used yet';
    const card = el('div', 'stcard'), picked = names.filter(p => ST.pick.has(pk(st, p)));
    for (const [g, v] of groups) {
      const open = groupOpen.get(st.name) === g, row = el('div', 'stgroup' + (open ? ' open' : '')), head = el('button', 'stghead'); head.type = 'button'; head.setAttribute('aria-expanded', String(open));
      head.append(el('b', '', `${open ? '▾' : '▸'} ${g}`), el('span', 'c', `${count(membersOf(st.name, g).length)} · ${users(v)}`)); head.title = v.lines.length ? 'Used by:\n' + v.lines.join('\n') : 'No line uses this group yet';
      head.onclick = () => { groupOpen.set(st.name, open ? null : g); draw(); render(); }; row.append(head);
      if (open) {
        const chips = el('div', 'stchips'), each = [];
        for (const p of names) {
          const c = el('button', 'chip', plainPl(p)); c.type = 'button'; c.onclick = () => toggleInGroup(st.name, g, p); chips.append(c); each.push([c, p]);
          c.onmouseenter = () => { const d = drawn.get(pk(st, p)); if (d && d.line) d.line.setStyle({weight: 11, opacity: 1}).bringToFront(); };          // which one it is on the map
          c.onmouseleave = () => draw();
        }
        paintGroup = () => {
          const now = new Set(membersOf(st.name, g)); head.lastChild.textContent = `${count(now.size)} · ${users(v)}`;
          for (const [c, p] of each) { const on = now.has(p); c.classList.toggle('on', on); c.setAttribute('aria-pressed', String(on)); c.title = on ? 'In this group: click to take it out' : 'Click to add it to this group'; }
        };
        paintGroup();
        const lb = el('input'), lr = el('div', 'stfield glabel'), own = v.fields || {};
        const setGr = async (fields, ok) => { await groupSettled(st.name, g); await put('/api/platform_group_fields', 'PUT', {station: st.name, name: g, fields}, ok); };
        lb.value = own.Label || ''; lb.placeholder = 'same as station'; lb.setAttribute('aria-label', `Label of the group ${g}`);
        lb.title = 'The name shown at this group\'s platforms instead of the station\'s (blank: the station\'s). A platform with a label of its own keeps it.';
        lb.onkeydown = e => { if (e.key !== 'Escape') e.stopPropagation(); if (e.key === 'Enter') lb.blur(); };
        lb.onchange = () => { const t = lb.value.trim(); setGr({Label: t}, t ? `${g} is shown as ${t}` : `${g} is shown by the station's name`); };
        lr.append(el('span', 'fl', 'Label'), lb);
        const kr = el('div', 'stfield glabel'), ga = typeSel(plType(own), v => setGr({Airport: v}, 'Saved'), true, st.type), gm = majorSel(own.Major, v => setGr({Major: v}, 'Saved'), !!st.major);
        ga.title = 'This group\'s platforms are an airport (they follow the station until ticked or unticked here)'; gm.title = 'This group\'s platforms are a major stop (they follow the station until ticked or unticked here)';
        kr.append(el('span', 'fl', 'Type'), ga, gm);
        const acts = el('div', 'stacts');
        acts.append(btn('Rename', 'Rename this group: lines using it follow', async () => { const n = await askText('Rename group', g); if (!n || n === g) return; await groupSettled(st.name, g); if (await save(g, {rename: n}, `Renamed to ${n}`)) groupOpen.set(st.name, n); render(); }),
          btn('Delete group', 'The platforms stay, and lines using the group keep the platforms they have now', async () => { if (!await askDelete(`the group ${g}`, 'Its platforms stay.' + (v.lines.length ? ` The ${users(v)} using it keep the platforms they have now, but no longer follow it.` : ''))) return; await groupSettled(st.name, g); await save(g, {}, `Deleted the group ${g}`); render(); }, 'del'));
        row.append(el('div', 'c stnote', 'Click tracks here or on the map. This group is green on the map.'), chips, lr, kr, acts);
      }
      card.append(row);
    }
    const name = el('input'), add = el('button', '', picked.length ? `Group ${picked.length} ticked` : 'New group'), r = el('div', 'stfield'); name.placeholder = 'Group name, like Metra South';
    add.title = picked.length ? 'Makes a group of the platforms ticked or selected on the map' : 'Makes a group of the first platform: then click the platforms that belong in it';
    add.onclick = async () => {
      const n = name.value.trim(); if (!n) { name.focus(); return say('Give the group a name first'); }
      if ((st.groups || {})[n]) return say(`There is already a group called ${n} here`);
      if (await save(n, {platforms: picked.length ? picked : names.slice(0, 1)}, picked.length ? `Made ${n} with ${count(picked.length)}` : `Made ${n}: click the platforms that belong in it`)) { groupOpen.set(st.name, n); names.forEach(p => ST.pick.delete(pk(st, p))); draw(); }
      render();
    };
    name.onkeydown = e => { if (e.key !== 'Escape') e.stopPropagation(); if (e.key === 'Enter') add.click(); };
    r.append(name, add); card.append(r); body.append(card);
  }
  function typeSel(cur, on, platform, stType) {     // an Airport checkbox. A platform follows its station until it is ticked / unticked itself
    const cb = el('input'), lab = el('label', 'chk'); cb.type = 'checkbox';
    cb.checked = platform ? (cur === undefined ? stType === 'Airport' : cur === 'Airport') : cur === 'Airport';
    cb.onchange = () => on(platform ? (cb.checked ? 'Airport' : stType === 'Airport' ? null : false) : (cb.checked ? 'Airport' : null));
    lab.append(cb, ' Airport'); return lab;
  }
  function majorSel(cur, on, stMajor) {     // a platform's Major checkbox: it follows its station (cur undefined) until it is ticked (true) or unticked (null: not major, though the station is)
    const cb = el('input'), lab = el('label', 'chk'); cb.type = 'checkbox';
    cb.checked = cur === undefined ? stMajor : !!cur;
    cb.onchange = () => on(cb.checked ? true : stMajor ? null : false);
    lab.append(cb, ' Major'); return lab;
  }
  // ── search: every station of the detailed map, in the top bar and (with more of them) above the stations' own panel ──
  function stationSearch(sIn, sOut, max, away) {
  function hits() {
    const t = foldText(sIn.value.trim()), hit = finder(t); if (!t) return [];
    const rank = s => { const n = foldText(title(s)); return n === t ? 0 : n.startsWith(t) ? 1 : n.split(/[^a-z0-9]+/).some(w => w.startsWith(t)) ? 2 : 3; };          // names that begin with what was typed come first
    return ST.list.filter(s => hit([title(s), ...(s.region || []).slice(0, 2).filter(Boolean), ...Object.keys(s.platforms || {})].join(' '))).map(s => [rank(s), s]).sort((a, b) => a[0] - b[0]).slice(0, max).map(x => x[1]);
  }
  let found = [], at = 0;                                          // the stations listed, and the one Enter opens
  const mark = () => [...sOut.children].forEach((r, i) => { r.classList.toggle('cur', i === at); if (i === at) r.scrollIntoView({block: 'nearest'}); });
  function renderResults() {
    sOut.textContent = ''; sOut.hidden = !sIn.value.trim(); at = 0; found = []; document.body.classList.toggle('finding-station', !$('#stfound').hidden);
    if (sOut.hidden) return;
    const hs = found = hits();
    if (!hs.length) { sOut.append(el('div', 'sres', 'No station found')); return; }
    for (const s of hs) {
      const r = stationRow(s); r.onclick = () => open(s); sOut.append(r);
    }
    mark();
  }
  const open = s => { goStation(s); sIn.value = ''; renderResults(); sIn.blur(); };          // so Esc and the other keys work on the station at once
  sIn.oninput = sIn.onfocus = renderResults;
  sIn.onkeydown = e => {
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && found.length) { e.preventDefault(); at = (at + (e.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length; mark(); }
    else if (e.key === 'Enter' && found[at]) open(found[at]);
    else if (e.key === 'Escape') { sIn.value = ''; renderResults(); }
  };
  if (away) document.addEventListener('pointerdown', e => { if (!sOut.hidden && !e.target.closest(away)) sOut.hidden = true; }, true);          // a click elsewhere puts the list away; what was typed stays
  return renderResults;
  }
  const searches = [stationSearch($('#stsearch'), $('#stresults'), 15, '#searchwrap'), stationSearch($('#stfind'), $('#stfound'), 60)], renderResults = () => searches.forEach(f => f());
  refresh();
})();