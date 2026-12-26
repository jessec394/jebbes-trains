// Routes of the detailed map: create one (a new line, or another service pattern of a line), delete one
(() => {
  const form = $('#newform'), btn = $('#newroute'), del = $('#delroute'), ren = $('#renroute');
  let modes = [];
  const field = (name, input) => { const r = el('div', 'nf'); r.append(el('span', '', name), input); return r; };
  const list = (id, items) => { const d = el('datalist'); d.id = id; [...new Set(items)].sort().forEach(v => { const o = el('option'); o.value = v; d.append(o); }); return d; };
  const mapName = c => FUT(c) ? 'Future' : 'Present';
  // pre: {operator, line, mode, category, copyFrom: catalog entry} for another pattern of a line; none: the open route's twin on the other map
  async function open(pre) {
    if (!form.hidden && !pre) { form.hidden = true; return; }
    if (!modes.length) try { modes = await api('/api/modes'); } catch (e) {}
    form.innerHTML = '';
    const op = el('input'), line = el('input'), pat = el('input'), cat = el('select'), mode = el('select'), from = el('select'), msg = el('div', 'msg');
    op.setAttribute('list', 'nfops'); line.setAttribute('list', 'nflines'); op.placeholder = 'Operator'; line.placeholder = 'Line'; pat.placeholder = 'Pattern';
    [['Present', 'Present'], ['Fantasy', 'Future'], ['Both', 'Both']].forEach(([v, t]) => { const o = el('option', '', t); o.value = v; cat.append(o); });
    modes.forEach(m => { const o = el('option', '', m); o.value = m; mode.append(o); });
    if (pre) { op.value = pre.operator; line.value = pre.line; mode.value = pre.mode || mode.value; }
    else if (S.sel) { op.value = S.sel.operator; line.value = S.sel.line; pat.value = S.sel.pattern; mode.value = S.sel.mode || mode.value; }
    cat.value = S.mapName === 'future' ? 'Fantasy' : 'Both';          // from the Future view a new route is Future only; from the Present view it runs on both maps
    // Start with: no stops, or the stops of any pattern of this line (either map)
    const fill = () => {
      const keep = from.value; from.innerHTML = '';
      const none = el('option', '', 'No stops'); none.value = ''; from.append(none);
      S.catalog.filter(c => c.operator === op.value.trim() && c.line === line.value.trim()).forEach(c => {
        const o = el('option', '', `Stops of ${pname(c)}` + (c.category !== cat.value ? ` (${mapName(c.category)})` : '')); o.value = key(c); from.append(o);
      });

      from.value = [...from.options].some(o => o.value === keep) ? keep : '';
      from.closest('.nf').hidden = from.options.length < 2;
    };

    const go = el('button', 'primary', 'Create'), no = el('button', '', 'Cancel');
    no.onclick = () => { form.hidden = true; };
    go.onclick = async () => {
      const body = {operator: op.value.trim(), line: line.value.trim(), pattern: pat.value.trim(), mode: mode.value};
      const src = S.catalog.find(c => key(c) === from.value), cats = cat.value === 'Both' ? ['Present', 'Fantasy'] : [cat.value];
      if (src) body.copy_from = {pattern: src.pattern, category: src.category};
      go.disabled = true; msg.textContent = src ? 'Creating and tracing…' : '';
      for (const [i, c] of cats.entries()) {                                     // Both: the Future version is made beside the Present one and shares its stops
        try { await api('/api/route_def', {method: 'POST', body: {...body, category: c}, timeout: 600000}); }
        catch (e) { msg.textContent = (i ? 'The Present version was made, but not the Future one: ' : '') + e.message; go.disabled = false; if (i) await loadCatalog(); return; }
      }

      form.hidden = true; await loadCatalog();
      const mine = S.catalog.filter(c => c.operator === body.operator && c.line === body.line && c.pattern === body.pattern && cats.includes(c.category));
      const p = mine.find(c => c.category === CAT[S.mapName]) || mine[0];
      if (p) { S.openOps.add(S.groupBy === 'mode' ? p.mode || 'Other' : p.operator); renderTree(); selectPattern(p); }
    };

    pat.onkeydown = e => { if (e.key === 'Enter') go.click(); else if (e.key === 'Escape') no.click(); };
    const br = el('div', 'nf'); br.append(go, no);
    form.append(list('nfops', S.catalog.map(c => c.operator)), list('nflines', S.catalog.filter(c => !op.value || c.operator === op.value).map(c => c.line)),
      field('Operator', op), field('Line', line), field('Pattern', pat), field('Map', cat), field('Mode', mode), field('Start with', from), br, msg);
    [op, line, cat].forEach(x => x.addEventListener('change', fill)); fill();
    if (pre && pre.copyFrom) from.value = key(pre.copyFrom);
    form.hidden = false; (pre ? pat : op).focus(); form.scrollIntoView({block: 'nearest'});
  }

  btn.onclick = () => open();
  // Another service pattern of a line: from the line's + in the route list, or the open route's panel
  window.newPattern = (operator, line, from) => {
    const pats = S.catalog.filter(c => c.operator === operator && c.line === line), here = CAT[S.mapName];
    const src = from || pats.find(c => c.category === here) || pats[0];
    open({operator, line, mode: src && src.mode, category: here, copyFrom: src});
  };

  del.onclick = async () => {
    const p = S.sel; if (!p || !confirm(`Delete ${p.operator} — ${p.line} — ${pname(p)} (${FUT(p.category) ? 'Future' : 'Present'}) and its waypoints?`)) return;
    S.dirty = false;
    try { await api('/api/route_def?' + new URLSearchParams({operator: p.operator, line: p.line, pattern: p.pattern, category: p.category}), {method: 'DELETE'}); } catch (e) { alert(e.message); return; }
    deselect(); await loadCatalog();
  };

  // This map's version only, or both: a route on both maps stays one route either way
  const askScope = (here, other) => new Promise(res => {
    const box = $('#routeinfo'), d = el('div', 'warn'), bt = el('div', 'btns'); box.innerHTML = '';
    d.append(`This route is also on the ${other} map. Rename it on the ${here} map only, or on both?`);
    [['map', `${here} only`], ['both', 'Both maps'], [null, 'Cancel']].forEach(([v, t]) => { const b = el('button', v === 'both' ? 'primary' : '', t); b.onclick = () => { box.innerHTML = ''; res(v); }; bt.append(b); });
    d.append(bt); box.append(d);
  });

  // Rename the open pattern: on both maps, or (for a route on both) on this map only, e.g. a Future extension named for its new end
  ren.onclick = async () => {
    const p = S.sel; if (!p) return;
    const tw = twinOf(p), here = FUT(p.category) ? 'Future' : 'Present', other = FUT(p.category) ? 'Present' : 'Future';
    const name = (prompt(`New name for ${p.operator} — ${p.line} — ${pname(p)}`, pname(p)) || '').trim();
    if (!name || name === pname(p)) return;
    await saveNow();
    const scope = tw ? await askScope(here, other) : 'both';
    if (!scope) return;
    const body = {operator: p.operator, line: p.line, pattern: p.pattern, new_name: name, ...(scope === 'map' ? {category: p.category, scope: 'map'} : {})};
    try { await api('/api/route_def', {method: 'PATCH', body}); } catch (e) { alert(e.message); return; }
    S.dirty = false; deselect(); await loadCatalog();
    const n = S.catalog.find(c => c.operator === p.operator && c.line === p.line && c.pattern === (scope === 'map' ? p.pattern : name) && c.category === p.category);
    if (n) selectPattern(n);
  };

  document.addEventListener('routechange', () => { del.hidden = ren.hidden = !S.sel; });
})();

// The + Route form's Operator, Line and Pattern boxes as dropdowns of what the detailed map has, each offering a new name too
(function () {
  const form = document.getElementById('newform'); if (!form || !window.Combo) return;
  const ops = async () => {
    const cat = await api('/api/catalog'), m = new Map();
    for (const r of cat) { const o = m.get(r.operator) || {operator: r.operator, lines: new Set(), n: 0}; o.lines.add(r.line); o.n++; m.set(r.operator, o); }
    return [...m.values()].map(o => ({operator: o.operator, lines: o.lines.size, n: o.n})).sort((a, b) => b.lines - a.lines || a.operator.localeCompare(b.operator));
  };
  const fieldInput = name => {                                    // the input that sits next to the label that says `name`
    for (const e of form.querySelectorAll('label, span, div, b')) {
      if (e.children.length || e.textContent.trim().toLowerCase() !== name) continue;
      const row = e.closest('div, label') || e.parentElement, inp = (e.nextElementSibling && e.nextElementSibling.matches('input') && e.nextElementSibling) || (row && row.querySelector('input'));
      if (inp) return inp;
    }
    const byHint = form.querySelector(`input[placeholder="${name[0].toUpperCase() + name.slice(1)}" i], input[id*="${name}" i], input[name*="${name}" i]`);
    return byHint || null;
  };
  const rows = async () => await api('/api/catalog');
  const same = (a, b) => (a || '').trim() === (b || '').trim();          // capitals count: MetroLink and Metrolink are two operators
  const val = name => { const i = fieldInput(name); return i ? i.value : ''; };
  const lines = async () => {
    const m = new Map();
    for (const r of await rows()) if (same(r.operator, val('operator'))) { const o = m.get(r.line) || {name: r.line, n: 0}; o.n++; m.set(r.line, o); }
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
  };
  const patterns = async () => {
    const m = new Map();
    for (const r of await rows()) if (same(r.operator, val('operator')) && same(r.line, val('line'))) m.set(r.pattern, {name: r.pattern});
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
  };
  let busy = false;
  const field = (name, inp, cfg) => {
    inp.dataset.combo = '1'; inp.removeAttribute('list');
    const fire = () => { inp.dispatchEvent(new Event('input', {bubbles: true})); inp.dispatchEvent(new Event('change', {bubbles: true})); };
    Combo(inp, {...cfg, create: t => ({__create: true, text: t}), text: x => x.__create ? x.text : x[cfg.key], badge: () => '', onCommit: () => fire()});
  };
  const attach = () => {
    if (busy) return; busy = true;
    try {
      let inp = fieldInput('operator');
      if (inp && !inp.dataset.combo) field('operator', inp, {key: 'operator', exact: true, load: ops, sub: x => `${x.lines} line${x.lines === 1 ? '' : 's'}`, createLabel: x => `Use “${x.text}” as a new operator`, empty: 'No operators yet: type a name'});
      inp = fieldInput('line');
      if (inp && !inp.dataset.combo) field('line', inp, {key: 'name', load: lines, sub: x => `${x.n} pattern${x.n === 1 ? '' : 's'}`, createLabel: x => `Use “${x.text}” as a new line`, empty: 'A new line: type its name'});
      inp = fieldInput('pattern');
      if (inp && !inp.dataset.combo) field('pattern', inp, {key: 'name', load: patterns, sub: () => '', createLabel: x => `Use “${x.text}” as a new pattern`, empty: 'A new pattern: type its name'});
    } finally { busy = false; }
  };
  new MutationObserver(attach).observe(form, {childList: true, subtree: true});
  attach();
})();