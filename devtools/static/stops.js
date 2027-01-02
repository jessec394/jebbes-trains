// ── Stops of the selected route: the stations / platforms its pattern stops at, written into the detailed map ──
// The stops ARE the route: it is traced from stop to stop (and back to the first). Waypoints only bend the way between two stops.
// An edit changes this route's stops only (see devtools/stops.py).
(() => {
  const plainPl = window.plainPl || (n => String(n == null ? '' : n).replace(/\s*\[[^\]]*\]\s*$/, ''));
  const box = $('#stopbox');
  let opened = true;          // is the list unfolded? stays so from route to route until folded again
  let cur = null, data = null, msg = '', ins = null, pick = null, pickTimer = null;
  map.createPane('pickPane').style.zIndex = 640;          // above the route's numbered stops, so a platform a return trip still needs can always be clicked
  const gPick = L.layerGroup(), R = L.svg({pane: 'pickPane'});
  const pat = () => S.sel && {operator: S.sel.operator, line: S.sel.line, pattern: S.sel.pattern, category: S.sel.category};
  const okHere = (s, p) => { const v = (s.maps || {})[p || ''] || 'both'; return v === 'both' || v === (S.sel && S.sel.category === 'Fantasy' ? 'future' : 'present'); };       // a route only stops where its map has the platform
  const keyOf = (s, p) => p ? `${s.name} {${p}}` : s.name;

  let loadSeq = 0, lastAdded = null, editVer = 0;                       // lastAdded: where the next picked stop goes (right after the one just added, always)
  async function load() {
    const my = ++loadSeq, ver = editVer;
    const keep = pick && cur && S.sel && key(S.sel) === key(cur);        // the same route re-selected after a stop was added: stay in "pick platforms" mode
    if (plan && cur && (!S.sel || key(S.sel) !== key(cur))) { flush(); plan = anchor = null; }          // the route is left: its plan is saved on the way out
    const wait = sending, to = pat(), again = data && cur && to && key(to) === key(cur); cur = to; msg = '';
    if (!again) { data = null; box.inert = true; }          // another route's list is still on screen until this one's is read: a click on it would be lost
    if (!keep) { ins = null; stopPick(); }
    if (!cur) { box.hidden = true; box.inert = false; S.becomes = null; return; }
    let got = null, err = '';
    if (wait) await wait;
    try { got = await api('/api/pattern_stops?' + new URLSearchParams(cur)); } catch (e) { err = e.message; }
    if (my !== loadSeq) return;                                         // a newer load is under way: this answer is out of date and must not overwrite it
    if (ver !== editVer && known && known._k === key(cur)) got = {...(got || {}), ...known};          // a stop was added while this was read: the edit's answer is newer
    data = got || (again ? data : null); box.inert = false; if (err) msg = err;
    if (!S.sel || key(S.sel) !== key(cur)) { if (pick) stopPick(); return; }
    if (pick && lastAdded && data && (data.stops.filter(x => x.key === lastAdded.near).length > (lastAdded.nth || 0))) { ins = pick.at = lastAdded; }
    render(); shareBecomes(); if (pick) { const l = data && data.stops.length ? data.stops.length - 1 : -1; if (!(ins && ins.near != null && data && data.stops.some(x => x.key === ins.near))) ins = pick.at = l >= 0 ? {near: data.stops[l].key, side: 'after', nth: nthAt(l)} : {near: null, side: 'after'}; drawPick(); }
  }
  let known = null;                                                     // the stop list as the server last answered an edit: never emptied by a reload
  // one change of the route's stops -> did it go through; the answer brings the new list and the new waypoints, so nothing is asked for again
  async function post(me, body) {
    const got = await api('/api/pattern_stops', {method: 'POST', body: {...me, ...body}});
    if (!cur || key(cur) !== key(me)) return null;                      // another route was opened meanwhile: this answer is not about it
    got._k = key(me); known = got; editVer++; return got;
  }
  function take(got) {
    data = got; const bad = (got.reports || []).flatMap(r => r.ok ? [] : r.warnings.filter(w => !/^(leg \d|return to start)/.test(w)).slice(0, 1));          // a leg that cannot be routed is told under the route's length
    msg = bad.length ? 'Saved; ' + bad[0] : 'Saved'; render(); shareBecomes();
    document.dispatchEvent(new CustomEvent('stopssaved', {detail: {route: got._k, trace: got.trace}}));
  }
  async function edit(change) {
    await flush();
    try { const got = await post(cur, {change}); if (got) take(got); return true; }
    catch (e) { failed('Not saved: ' + e.message); return false; }
  }
  const live = () => data || (known && cur && known._k === key(cur) ? known : null);
  const stopKeys = () => (live() ? live().stops.map(s => s.key) : []);
  const idxOf = (list, k, n) => { const h = list.map((x, i) => x === k ? i : -1).filter(i => i >= 0); return h.length ? h[Math.min(n || 0, h.length - 1)] : -1; };
  const nthAt = i => data && data.stops[i] ? data.stops.slice(0, i).filter(x => x.key === data.stops[i].key).length : 0;
  const where = () => ins || (data && data.stops.length ? {near: data.stops[data.stops.length - 1].key, side: 'after', nth: nthAt(data.stops.length - 1)} : {near: null, side: 'after'});

  // ── stops are changed in a plan: every pick, removal, move or platform choice shows at once and the whole line is traced from the plan; a moment after the last change the list is saved in one write ──
  let plan = null, planVer = 0, anchor = null, saveT = null, sending = null;          // plan: [{k, set: its platforms, saved, changed}]; anchor: the stop the next pick goes after; st, sw: how the list showed it, and the line its train changes to there
  const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
  const label = k => plainPl(noId(k)).replace(/\s*\{[^}]*\}/, '');
  function startPlan() {
    if (plan) return;
    if (S.dirty) saveNow();                                              // waypoints moved just before are saved with the stops as they were
    const w = where(), keys = stopKeys(); const bec = live().becomes || [];
    plan = live().stops.map((s, i) => ({k: s.key, set: s.set || [s.key], group: s.group || null, saved: true, st: s, sw: bec.find(b => b.i === i) || null}));
    const j = w.near == null ? -1 : idxOf(keys, w.near, w.nth);
    anchor = j < 0 ? plan[plan.length - 1] || null : w.side === 'before' ? plan[j - 1] || null : plan[j];
  }

  function changed(wait = 900) {
    planVer++; render(); if (pick) drawDots(); trace();
    clearTimeout(saveT); saveT = setTimeout(flush, wait);
  }

  // where a stop is on this route's map: a platform may have its own place on the Future map
  function placeOf(k) {
    const st = live() && live().stops.find(s => s.key === k), i = k.indexOf(' {'), name = i < 0 ? k : k.slice(0, i), p = i < 0 ? '' : k.slice(i + 2, -1), s = Stns.list.find(x => x.name === name);
    const f = s && S.sel && S.sel.category === 'Fantasy' && (s.future || {})[p], b = s && (p ? (s.platforms[p] || {}).Location : s.location);
    return (f && f.Location) || b || (st && st.location) || null;
  }

  function trace() {
    const at = plan.filter((e, i) => !i || plan[i - 1].k !== e.k).map(e => ({k: e.k, ll: placeOf(e.k)}));
    if (at.every(x => x.ll)) previewStops(at, pick ? 450 : 40);          // stops picked one after another are traced together, once the clicks pause
  }

  const planItem = e => e.changed ? {key: e.k, set: e.set, group: e.group || null} : {key: e.k};
  // Saves the plan as it is now, and again if it changed meanwhile
  function flush() {
    clearTimeout(saveT); saveT = null;
    if (!plan) return sending || Promise.resolve();
    if (sending) return sending.then(flush);
    const me = cur, ver = planVer, body = {plan: plan.map(planItem)};
    say('Saving…');
    const done = async () => {
      let got = null;
      try { got = await post(me, body); }
      catch (e) {
        if (!cur || key(cur) !== key(me)) return;
        if (e.retry) { say('Not saved: ' + e.message + '. Trying again…'); clearTimeout(saveT); saveT = setTimeout(flush, 3000); return; }          // the server could not be reached: the plan is kept
        plan = anchor = null; failed('Not saved: ' + e.message); if (pick) drawDots(); document.dispatchEvent(new CustomEvent('stopssaved', {detail: {route: key(me), trace: null}})); return;
      }
      if (!got || !plan) return;
      if (planVer !== ver) { data = got; clearTimeout(saveT); saveT = setTimeout(flush, 500); return; }          // changed while it was saved: the rest follows
      const i = anchor ? plan.filter((e, j) => !j || plan[j - 1].k !== e.k).indexOf(anchor) : -1, st = got.stops[i];
      plan = anchor = null; data = got; lastAdded = st ? {near: st.key, side: 'after', nth: nthAt(i)} : null;
      if (pick && lastAdded) { pick = {...pick, at: lastAdded}; ins = lastAdded; }
      take(got); if (pick) { drawDots(); say(`Saved. Click the next stop (Esc to finish)`); }
    };
    const mine = sending = done().finally(() => { if (sending === mine) sending = null; });
    return mine;
  }
  window.flushStops = () => plan ? flush() : sending || Promise.resolve();          // waypoints saved while stops are still a plan wait for them
  addEventListener('pagehide', () => { if (plan && cur) fetch('/api/pattern_stops', {method: 'POST', keepalive: true, headers: {'Content-Type': 'application/json'}, body: JSON.stringify({...cur, plan: plan.map(planItem)})}); });

  function pickStop(k) {
    if (!live()) return;
    startPlan();
    if (anchor && anchor.k === k) return say('The route already stops here at this point');
    const e = {k, set: [k], saved: false};
    plan.splice(anchor ? plan.indexOf(anchor) + 1 : 0, 0, e); anchor = e;
    changed(); say(`Added ${label(k)}. Click the next stop (Esc to finish)`);
  }

  function planRemove(e) {
    const i = plan.indexOf(e); if (i < 0) return;
    if (anchor === e) anchor = plan[i - 1] || null;
    plan.splice(i, 1); changed();
  }

  function planMove(from, target, side) {
    const e = plan[from], t = plan[target]; if (e === t) return;
    plan.splice(from, 1); plan.splice(plan.indexOf(t) + (side === 'after' ? 1 : 0), 0, e); changed();
  }

  async function drawPick() {
    if (!pick) return;
    try { await stationList(); } catch (e) { return say(e.message); }
    drawDots(); if (!plan) say(map.getZoom() < 10 ? 'Zoom in to see stations' : 'Click platforms on the map to add them as stops (Esc to finish)');
  }

  function drawDots() {
    gPick.clearLayers(); if (!pick || map.getZoom() < 10) return;
    const b = map.getBounds().pad(0.2), have = new Set(plan ? plan.map(x => x.k) : stopKeys()), dots = [];
    for (const s of Stns.list) for (const p of s.single ? [''] : Object.keys(s.platforms)) { const ll = p ? s.platforms[p].Location : s.location; if (ll && b.contains(ll) && okHere(s, p)) dots.push([ll, keyOf(s, p)]); }
    dots.sort((x, y) => have.has(y[1]) - have.has(x[1]));          // platforms already stopped at first, so the unused ones are drawn on top
    for (const [ll, k] of dots) {
      const on = have.has(k), col = on ? '#3fb950' : '#ffd23f';
      L.circleMarker(ll, {renderer: R, radius: 8, color: col, weight: 3, fillColor: on ? '#3fb950' : '#fff', fillOpacity: on ? .9 : .85}).bindTooltip(esc(k.replace(/\s*\[[^\]]*\]/g, '').replace(/\s*\{([^}]*)\}/, ' — $1')) + (on ? ' (already a stop: click to stop here again)' : ''), {direction: 'top'})
        .on('click', ev => { L.DomEvent.stopPropagation(ev); pickStop(k); }).addTo(gPick);
    }
  }

  // a change that could not be saved: said in red, and brought into view, as the list goes back to what is saved
  function failed(t) {
    msg = t; render(); const m = box.querySelector('.stmsg'); if (m) { m.classList.add('bad'); m.scrollIntoView({block: 'nearest'}); }
  }

  const say = t => { msg = t; const m = box.querySelector('.stmsg'); if (m) { m.textContent = t; m.classList.remove('bad'); } };
  // the + of a stop while the list is still being saved: the next stops picked go after it, in the same plan
  function pickAfter(e, k, nth) {
    if (!plan || !plan.includes(e)) return startPick({near: k, side: 'after', nth});          // saved just now: it is in the list itself
    anchor = e; if (!pick) pickOn(null); else drawDots();
    render(); say(`Click a platform on the map to add it after ${label(k)} (Esc to finish)`);
  }
  function startPick(at) { stopPick(); lastAdded = null; ins = at; pickOn(at); render(); }
  function pickOn(at) { pick = {at}; S.picking = true; document.body.classList.add('picking'); gPick.addTo(map); map.getContainer().style.cursor = 'crosshair'; drawPick(); }
  function stopPick() { lastAdded = null; S.picking = false; document.body.classList.remove('picking'); if (!pick) return; pick = null; ins = null; gPick.clearLayers(); map.removeLayer(gPick); map.getContainer().style.cursor = ''; if (plan) flush(); render(); }
  map.on('moveend', () => { if (!pick) return; clearTimeout(pickTimer); pickTimer = setTimeout(drawDots, 60); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && pick) { e.stopPropagation(); stopPick(); } }, true);

  // ── reordering: drag a row by its handle; a bar shows where it will land; the panel scrolls when you reach its edge; Esc cancels ──
  function startDrag(e, from, row, rows, onDrop) {
    if (e.button !== 0) return; e.preventDefault();
    const list = [...rows.querySelectorAll('.stopr')], scroller = box;
    let target = null, side = 'after', raf = 0, y = e.clientY;
    row.classList.add('dragging'); document.body.classList.add('dragging-stop');
    const clear = () => list.forEach(x => x.classList.remove('over', 'overb'));
    const update = () => {
      raf = 0; clear(); target = null;
      const sr = scroller.getBoundingClientRect();
      if (y < sr.top + 36) scroller.scrollTop -= 14; else if (y > sr.bottom - 36) scroller.scrollTop += 14;
      for (const x of list) { const r = x.getBoundingClientRect(); if (y >= r.top && y <= r.bottom) { target = +x.dataset.i; side = y > (r.top + r.bottom) / 2 ? 'after' : 'before'; break; } }
      if (target === null) { const f = list[0].getBoundingClientRect(), l = list[list.length - 1].getBoundingClientRect(); if (y < f.top) { target = 0; side = 'before'; } else if (y > l.bottom) { target = list.length - 1; side = 'after'; } }
      if (target !== null && !(target === from || (side === 'after' && target === from - 1) || (side === 'before' && target === from + 1))) list[target].classList.add(side === 'after' ? 'overb' : 'over');
      else target = null;
      if (y < sr.top + 36 || y > sr.bottom - 36) raf = requestAnimationFrame(update);
    };
    const move = ev => { y = ev.clientY; if (!raf) raf = requestAnimationFrame(update); };
    const end = async (ev, cancel) => {
      removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('keydown', key, true); cancelAnimationFrame(raf);
      row.classList.remove('dragging'); document.body.classList.remove('dragging-stop'); clear();
      if (!cancel && target !== null) onDrop(from, target, side);
    };
    const up = ev => end(ev, false), key = ev => { if (ev.key === 'Escape') { ev.stopPropagation(); end(ev, true); } };
    addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('keydown', key, true);
  }

  // The line the train leaves stop i as: the route's own, or the one it last changed to
  const runsAs = i => { const b = (data.becomes || []).filter(x => x.i <= i).pop(); return b ? {line: b.line, color: b.color} : {line: data.line, color: data.color}; };
  function shareBecomes() { S.becomes = data && cur ? {line: data.line, color: data.color, list: data.becomes || []} : null; if (typeof renderRoute === 'function') renderRoute(); }          // the traced route is coloured by the line it runs as

  // The line a stop's train runs on as: picked from the operator's lines, or a new one typed in
  function becomesMenu(row, st, i, nth, sw) {
    const old = box.querySelector('.becsel'); if (old) old.remove();
    const before = runsAs(i - 1).line, sel = el('select', 'becsel'), opt = (v, t) => { const o = el('option', '', t); o.value = v; sel.append(o); };
    opt('', sw ? `No change: runs on as ${before}` : 'Pick the line it runs on as…');
    (data.lines || []).filter(l => l !== before).forEach(l => opt(l, l));
    opt('+', 'A new line…');
    if (sw) sel.value = sw.line;
    sel.onchange = async () => {
      let v = sel.value; sel.remove();
      if (v === '+' && !(v = await askText('Runs on as a new line', '', 'The line the train becomes from here on, of the same operator.', 'Add'))) return;
      if ((v || null) === (sw ? sw.line : null)) return;
      await edit({becomes: {key: st.key, nth, line: v || null}});
    };
    sel.onblur = () => setTimeout(() => sel.remove(), 150);
    row.after(sel); sel.focus();
  }

  // The list is drawn anew, but only what differs changes on screen: rows already there stay where they are, under the mouse
  function render() {
    const again = cur && key(cur) === shown, to = el('div'); shown = cur && key(cur); draw(to); box.hidden = to.hidden;
    if (again) patchInside(box, to); else { box.replaceChildren(...to.childNodes); box.scrollTop = 0; }
  }

  // `was`, on screen, made the same as `now`; what a button does goes over with it
  function patch(was, now) {
    if (was.nodeType === 3) { if (was.data !== now.data) was.data = now.data; return; }
    for (const a of [...was.attributes]) if (!now.hasAttribute(a.name)) was.removeAttribute(a.name);
    for (const a of now.attributes) if (was.getAttribute(a.name) !== a.value) was.setAttribute(a.name, a.value);
    for (const h of ['onclick', 'onchange', 'onpointerdown']) was[h] = now[h];
    if (was.tagName === 'INPUT') was.checked = now.checked;
    patchInside(was, now);
  }

  function patchInside(was, now) {
    const like = (a, b) => a.nodeName === b.nodeName && (a.nodeType === 3 || (a.dataset.k || '') === (b.dataset.k || '')), old = [...was.childNodes], to = [...now.childNodes];
    let a = 0, b = 0;          // alike from the top, and from the bottom; between them what was added, taken out or moved
    while (a < old.length && a < to.length && like(old[a], to[a])) a++;
    while (b < old.length - a && b < to.length - a && like(old[old.length - 1 - b], to[to.length - 1 - b])) b++;
    const mid = old.slice(a, old.length - b), end = old[old.length - b] || null, kept = to.slice(a, to.length - b).map(n => { const i = mid.findIndex(o => like(o, n)); return i < 0 ? n : mid.splice(i, 1)[0]; });
    mid.forEach(o => o.remove());
    let at = a ? old[a - 1].nextSibling : was.firstChild;
    kept.forEach((k, i) => { const n = to[a + i]; if (k === at) at = at.nextSibling; else was.insertBefore(k, at || end); if (k !== n) patch(k, n); });
    for (let i = 0; i < a; i++) patch(old[i], to[i]);
    for (let i = 1; i <= b; i++) patch(old[old.length - i], to[to.length - i]);
  }

  let shown = null;
  function draw(box) {
    if (!cur || !data) { box.hidden = !msg; if (msg) { box.append(el('h3', '', 'Stops'), el('div', 'stmsg', msg)); } return; }
    box.hidden = false;
    const h = el('h3', '', 'Stops '), fold = el('details'), top = el('summary', 'stfoldh'); h.append(el('span', 'tag', `${plan ? plan.length : data.stops.length}`)); top.append(h); fold.append(top); box.append(fold);
    fold.open = opened || !!pick || !!plan || !data.stops.length; top.onclick = ev => { opened = !ev.currentTarget.parentNode.open; };          // open until folded away; adding stops opens it
    const bar = el('div', 'strow stbar');
    const pb = el('button', pick ? 'primary' : '', pick ? 'Done' : '+ Add Stops'); pb.title = 'Click platforms on the map to add them as stops, one after another (a platform may be a stop more than once)';
    pb.onclick = () => pick ? stopPick() : startPick(where());
    bar.append(pb);
    const count = plan ? plan.length : data.stops.length, picking = pick && plan;          // these stay put while an edit is being saved; only picking stops hides them
    const bar1 = (b, off) => { if (off) { b.disabled = true; b.classList.add('gone'); } bar.append(b); };          // its place is kept, so the stops below do not move
    if (count > 1) {
      const rv = el('button', 'sm', '⇅ Reverse'); rv.title = 'Run the route the other way round: it still starts at the first stop, which it also runs back to at the end'; rv.onclick = () => { ins = null; startPlan(); plan = [plan[0], ...plan.slice(1).reverse()]; changed(0); }; bar1(rv, picking);
    }
    if ((data.shuttle || data.stops.some(s => (s.platforms || []).length > 1))) {          // a short line whose trains go back and forth on each of its tracks
      const sh = el('button', 'sm' + (data.shuttle ? ' on' : ''), '⇆ Shuttle'); sh.setAttribute('aria-pressed', data.shuttle ? 'true' : 'false');
      sh.title = data.shuttle ? 'Shuttle: traced once along each track (every platform of each stop is used). Click to trace it as a normal line again' : 'Trains shuttle back and forth on each track instead of switching over at the ends: the line is traced along every track, still as one pattern';
      sh.onclick = () => edit({shuttle: !data.shuttle}); bar1(sh, picking);          // (stops still being saved go first: edit)
    }
    if (count) {
      const cl = el('button', 'del sm quiet', 'Clear all'); cl.title = 'Remove every stop of this route';
      cl.onclick = async () => { if (await askYes(`Remove all ${count} stops?`, 'The route itself stays.', 'Remove', true)) { ins = null; startPlan(); plan = []; anchor = null; changed(0); } }; bar1(cl, picking);
    }
    fold.append(bar);

    const vis = plan, items = vis ? [] : data.stops.map((st, i) => ({st, i})), rows = el('div', 'stops'), total = vis ? vis.length : items.length;
    const named = (r, k) => { r.dataset.k = k; return r; }, cap = (c, t) => named(el('div', 'seqcap ' + c, t), c), runsOn = sw => { const d = cap('becomes'); d.style.setProperty('--runs', sw.color); d.append('⇢ runs on as ', el('b', '', sw.line)); return d; };
    if (total) rows.append(cap('start', '▶ START — the route begins here'));
    // a stop's platforms: tick the ones the route uses (at least one)
    const chipsOf = (name, plats, on, set) => {
      const chips = el('span', 'pchips'); chips.title = 'Platforms this stop uses: one service, all of them are shown when the line is hovered';
      const sx = Stns.list.find(x => x.name === name), all = plats.filter(k => on.includes(k) || !sx || okHere(sx, k.slice(name.length + 2, -1)));
      for (const k of all) {
        const lb = el('label', 'chk pchip' + (on.includes(k) ? ' on' : '')), cb = el('input'); cb.type = 'checkbox'; cb.checked = on.includes(k);
        cb.onchange = ev => { const c = ev.currentTarget, next = all.filter(q => q === k ? c.checked : on.includes(q)); if (next.length) set(next); else c.checked = true; };
        lb.append(cb, ' ' + plainPl(k.slice(name.length + 2, -1))); chips.append(lb);
      }
      return chips;
    };
    const useSet = (e, next, group = null) => { for (const x of plan.filter(x => x === e || x.k === e.k)) { x.set = next; x.group = group; x.changed = true; } changed(1200); };
    const dragRow = (ev, i, drop) => startDrag(ev, i, ev.currentTarget.closest('.stopr'), ev.currentTarget.closest('.stops'), drop);
    const ALL = '*';          // every platform of the station: the name the server knows it by
    // a stop's platforms, or all of its station's, or one of its platform groups: the line then uses whatever platforms are in the group, now and later
    const choiceOf = (name, plats, on, group, use) => {
      const sx = Stns.list.find(x => x.name === name), every = sx && !sx.single ? Object.keys(sx.platforms) : [], groups = [...(every.filter(p => okHere(sx, p)).length > 1 || group === ALL ? [[ALL, {platforms: every}]] : []), ...Object.entries((sx && sx.groups) || {})], chips = chipsOf(name, plats, on, next => use(next, null));
      if (!groups.length) return chips;
      const w = el('span', 'pchips pgroups');
      for (const [g, v] of groups) {
        const keys = v.platforms.filter(p => okHere(sx, p)).map(p => `${name} {${p}}`), sel = g === group, all = g === ALL;
        const b = el('button', 'gchip' + (sel ? ' on' : ''), all ? 'Available' : g); b.type = 'button'; b.append(el('i', '', String(sel ? on.length : keys.length))); b.setAttribute('aria-pressed', String(sel)); b.disabled = !keys.length && !sel;
        b.title = all ? (sel ? 'Uses every platform here that the route reaches without reversing, and follows the station as platforms are added or taken out. Click to choose platforms one by one instead' : 'Use every platform here that the route reaches without reversing. The line follows the station as platforms are added or taken out') : sel ? `Uses the platforms of ${g} that the route reaches without reversing: ${on.map(k => plainPl(k.slice(name.length + 2, -1))).join(', ')}. Click to choose platforms one by one instead` : keys.length ? `Use the platforms of ${g} that the route reaches without reversing, out of ${v.platforms.map(plainPl).join(', ')}. The line follows the group when it changes` : `${g} has no platform on this map`;
        b.onclick = () => sel ? use(on, null) : use(keys, g); w.append(b);
      }
      if (group) return w;
      const both = document.createDocumentFragment(); both.append(w, chips); return both;
    };

    // while stops are being changed: every stop of the plan, saved or not, can be dragged, removed or given other platforms
    const planRow = (e, n) => {
      const st = e.st || {}, m = /^(.*?) \{([^}]*)\}$/.exec(e.k), sx = m && Stns.list.find(x => x.name === m[1]), r = named(el('div', 'strow stopr' + (e.saved ? '' : ' pendr') + (n === 1 ? ' first' : '') + (n === total ? ' last' : '')), m ? m[1] : e.k); r.dataset.i = n - 1;
      const grip = el('span', 'grip', '⠿'); grip.title = 'Drag this handle to reorder'; grip.onpointerdown = ev => dragRow(ev, n - 1, planMove);
      r.append(grip, el('span', 'n', String(n)), el('span', 'lab', st.label || plainPl(m ? m[1] : e.k)));
      if (e.st ? st.platforms.length : m) r.append(choiceOf(m ? m[1] : st.name, e.st ? st.platforms.map(p => `${st.name} {${p}}`) : sx ? Object.keys(sx.platforms).map(p => `${m[1]} {${p}}`) : e.set, e.set, e.group, (next, g) => useSet(e, next, g)));
      const nth = plan.slice(0, n - 1).filter(y => y.k === e.k).length, plus = el('button', 'ra', '+'); plus.title = 'Add stops after this one: click their platforms on the map'; plus.setAttribute('aria-label', 'Add stops after ' + label(e.k)); plus.onclick = () => pickAfter(e, e.k, nth);
      const x = el('button', 'ra', '✕'); x.title = 'Remove this stop'; x.setAttribute('aria-label', x.title); x.onclick = () => planRemove(e);
      const bc = el('button', 'ra' + (e.sw ? ' on' : ''), '⇢'); bc.title = 'Line changes can be set once the stops are saved'; bc.disabled = true;
      const on = plan.slice(0, n).filter(y => y.sw).pop(); if (plan.some(y => y.sw)) r.style.setProperty('--runs', on ? on.sw.color : data.color);
      r.append(plus, bc, x); if (pick && e === anchor) r.classList.add('here'); return r;
    };

    const realRow = (st, i, num) => {
      const nth = nthAt(i);                                                 // taken now: the list may be reloading by the time a button is pressed
      const r = named(el('div', 'strow stopr' + (num === 1 ? ' first' : '') + (num === total ? ' last' : '')), st.name || st.key); r.dataset.i = i;
      const grip = el('span', 'grip', '⠿'); grip.title = 'Drag this handle to reorder'; grip.setAttribute('aria-label', 'Drag to reorder');
      const lab = el('span', 'lab', st.label); lab.title = typeof stopName === 'function' ? stopName(st.key) : st.label; r.append(grip, el('span', 'n', String(num)), lab);
      if (st.platforms.length) r.append(choiceOf(st.name, st.platforms.map(p => `${st.name} {${p}}`), st.set || [st.key], st.group, (next, g) => { startPlan(); useSet(plan[i], next, g); }));
      const plus = el('button', 'ra', '+'); plus.title = 'Add stops after this one: click their platforms on the map'; plus.setAttribute('aria-label', 'Add stops after ' + st.label); plus.onclick = () => startPick({near: st.key, side: 'after', nth});
      const x = el('button', 'ra', '✕'); x.title = nth || data.stops.some((y, j) => j > i && y.key === st.key) ? 'Remove this visit (the route stops here again at another point)' : 'This route no longer stops here'; x.setAttribute('aria-label', 'Remove ' + st.label); x.onclick = () => { startPlan(); planRemove(plan[i]); };
      const sw = (data.becomes || []).find(b => b.i === i), bc = el('button', 'ra' + (sw ? ' on' : ''), '⇢');
      bc.title = sw ? `The train leaves here as ${sw.line}: click to change` : 'The train runs on from here as another line (through-running)'; bc.setAttribute('aria-label', 'Line change at ' + st.label);
      bc.onclick = ev => becomesMenu(ev.currentTarget.closest('.stopr'), st, i, nth, sw);
      if ((data.becomes || []).length) r.style.setProperty('--runs', runsAs(i).color);          // a train that changes line: each stop edged in the line it leaves as
      r.append(plus, bc, x);
      grip.onpointerdown = e => dragRow(e, i, (...a) => { startPlan(); planMove(...a); });              // only the handle drags: the platform list and buttons on the row keep working
      if (pick && ins && ins.near === st.key && (ins.nth || 0) === nth) r.classList.add('here');
      return r;
    };

    if (vis) vis.forEach((e, n) => { rows.append(planRow(e, n + 1)); if (e.sw) rows.append(runsOn(e.sw)); });
    else items.forEach((x, n) => {
      rows.append(realRow(x.st, x.i, n + 1));
      const sw = (data.becomes || []).find(b => b.i === x.i);          // from here the train runs on as another line
      if (sw) rows.append(runsOn(sw));
    });
    if (total > 1) rows.append(cap('end', `■ LAST STOP — then it runs back to ${vis ? label(vis[0].k) : items[0].st.label}`));
    fold.append(rows);
    fold.append(el('div', 'stmsg', msg));
  }
  document.addEventListener('routechange', load);
})();