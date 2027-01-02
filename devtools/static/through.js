// ── Through-running: at each end of the selected route, the other lines its trains run on as (core/through.py) ──
(() => {
  const box = $('#thrubox'); let cur = null, got = null, seq = 0, timer = null, msg = '';
  const plain = s => noId(s);
  const same = me => S.sel && key(S.sel) === key(me);

  async function load() {
    const my = ++seq; clearTimeout(timer);
    if (!S.sel) { cur = got = null; box.hidden = true; return; }
    if (!cur || !same(cur)) { cur = ids(S.sel); got = null; msg = ''; render(); }          // there at once, filled in when the answer comes
    try {
      const ans = await api('/api/through?' + new URLSearchParams(cur)); if (my !== seq) return;
      if (ans.why === 'waiting') { timer = setTimeout(load, 1200); if (!got) { got = ans; render(); } return; }          // its path is still being worked out
      got = ans;
    } catch (e) { if (my !== seq) return; got = {ends: [], why: 'failed'}; }
    render();
  }

  let last = Promise.resolve();          // changes are saved one after another, in the order they were made
  function send(body) {
    const me = cur, my = ++seq, end = got.ends.find(e => e.at === body.at), l = body.to && end.lines.find(l => l.operator === body.to[0] && l.line === body.to[1]);
    if (l) l.state = body.state === 'on' ? 'some' : body.state; else if ('all' in body) { end.all = body.all; for (const x of end.lines) if (x.match && !x.own) x.state = body.all ? 'some' : 'off'; }          // shown at once; the answer says how it really is
    clearTimeout(timer); msg = 'Saving…'; render();
    last = last.then(async () => {
      let bad = '';
      try { const ans = await api('/api/through', {method: 'POST', body: {...me, ...body}}); if (my === seq && same(me)) got = ans; } catch (e) { bad = e.message; }
      if (my !== seq || !same(me)) return;
      msg = bad || 'Saved'; if (bad) load(); else render();
    });
  }

  function row(end, l) {
    const r = el('div', 'thrurow' + (l.state === 'off' ? ' off' : '') + (l.own ? ' own' : '')), lab = el('label'), c = el('input'), dot = el('i'), to = [l.operator, l.line];
    c.type = 'checkbox'; c.checked = l.state !== 'off'; c.onchange = () => send({at: end.at, to, state: c.checked ? 'on' : 'off'});
    dot.style.background = l.color; lab.append(c, dot, el('span', '', l.own ? l.own.length > 1 ? `${l.own.length} other patterns` : l.own[0] : l.line), el('small', '', l.own ? '' : l.operator)); lab.title = l.own ? `Trains of ${l.line} run on here as its other patterns, unless this is unticked: ${l.own.join(', ')}` : `${l.operator} ${l.line}` + (l.match ? '' : ': picked by hand') + (l.by === 'there' ? ' (set on that line)' : ''); r.append(lab);
    if (l.state !== 'off') {
      const seg = el('span', 'seg');
      for (const [v, t, tip] of [['some', 'Some', 'Some trains run on as it'], ['every', 'Every', 'Every train runs on as it']]) { const b = el('button', l.state === v ? 'on' : '', t); b.title = tip; b.setAttribute('aria-pressed', l.state === v); b.onclick = () => send({at: end.at, to, state: v}); seg.append(b); }
      r.append(seg);
    }
    return r;
  }

  const WHY = {becomes: 'Its trains already run on as another line, set in its stops.', waiting: 'Working out its path…', untraced: 'Ready once the route has a path: it needs at least two stops on track.', failed: 'Could not be loaded.'};
  function render() {
    const ends = got ? got.ends : [];          // every end, also where nothing matches yet: what is set there counts for lines added later
    const at = (box.querySelector('.thrubody') || {}).scrollTop || 0;
    box.innerHTML = ''; box.hidden = !cur; if (!cur) return;
    const open = el('details'), top = el('summary'), on = ends.reduce((n, e) => n + e.lines.filter(l => l.state !== 'off').length, 0);
    open.open = lsGet('thruOpen', true); open.ontoggle = () => { try { localStorage.setItem('thruOpen', JSON.stringify(open.open)); } catch (e) {} };
    const h = el('h3', '', 'Through-running '); if (on) h.append(el('span', 'tag', String(on))); top.append(h); open.append(top); const body = el('div', 'thrubody'); open.append(body);          // as high whatever it holds: it scrolls
    if (got && !ends.length) body.append(el('div', 'muted thrunone', WHY[got.why] || 'This route has no end where its trains could run on.'));
    for (const end of ends) {
      const d = el('div', 'thruend'), head = el('div', 'thruhead'), all = el('label', 'thruall'), c = el('input'), b = el('b', '', plain(end.at)); b.title = plain(end.at);
      c.type = 'checkbox'; c.checked = end.all; c.onchange = () => send({at: end.at, all: c.checked});
      all.append(c, 'Every match'); all.title = 'Lines of the same mode that end here too, share a platform, and leave by its other end. Ones added later are included.'; head.append(b, all); d.append(head);
      const list = el('div', 'thrulist'); end.lines.forEach(l => list.append(row(end, l))); if (end.lines.length) d.append(list);
      if (end.more.length) {
        const pick = el('select'); pick.append(el('option', '', 'Add another line…')); pick.setAttribute('aria-label', 'Add another line at ' + plain(end.at));
        end.more.forEach((l, i) => { const o = el('option', '', `${l.operator} ${l.line}`); o.value = i; pick.append(o); });
        pick.onchange = () => { const l = end.more[+pick.value]; if (l) send({at: end.at, to: [l.operator, l.line], state: 'on'}); };
        d.append(pick);
      }
      body.append(d);
    }
    if (msg) h.append(el('span', 'thrumsg', msg));
    box.append(open); body.scrollTop = at;
  }

  document.addEventListener('routechange', load);
  document.addEventListener('stopssaved', () => { msg = ''; load(); });
  load();
})();
