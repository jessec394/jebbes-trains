'use strict';
// Page frame: which panels show for the tool in use, the side panels' show / hide buttons, and the OSM report pop-over
(() => {
  const body = document.body, GROUP = {trace: 'trace', stations: 'stations', dests: 'dests'};
  document.addEventListener('toolchange', e => { body.dataset.tool = GROUP[e.detail] || 'draw'; });
  document.addEventListener('routechange', () => { const k = S.sel ? key(S.sel) : ''; body.classList.toggle('has-route', !!k); if (!k || S.shown !== k) showRoutes(false); S.shown = k; });          // (a route shown already while it was loading: the list may have been brought up again since)
  // Tracing, the side panel is the list of routes until one is picked, then that route; back at the list (show-routes), it stays open on the map
  window.showRoutes = on => { if (!on) { S.finding = false; if ($('#filter').value) { $('#filter').value = ''; renderTree(); } } const was = body.classList.contains('show-routes'); body.classList.toggle('show-routes', on); if (on && !was) document.querySelector('#tree .pat.sel')?.scrollIntoView({block: 'center'}); };
  $('#toroutes').onclick = () => showRoutes(true);
  // The side panels: hidden ones stay hidden next time
  const side = (id, btn) => {
    const k = 'tracerHide_right', set = hide => {
      body.classList.toggle('hide-' + id, hide); $(btn).setAttribute('aria-expanded', String(!hide));
      lsSet(k, hide); $('#foldside').title = (hide ? 'Show' : 'Hide') + ' the side panel'; $('#foldside').setAttribute('aria-label', $('#foldside').title);
    };

    set(!!lsGet(k, false)); return set;
  };

  const hideSide = side('side', '#foldside'), sizer = $('#sizer'), hidden = () => body.classList.contains('hide-side');
  // The side panel's width: dragged by its edge and kept for next time; dragged nearly shut it folds away, and dragged back out it returns
  const WIDE = 356, LEAST = 280, root = document.documentElement, most = () => Math.max(LEAST, Math.round(innerWidth * .6));
  let width = +lsGet('tracerWidth_right', WIDE) || WIDE;
  const size = (w, keep) => { width = Math.max(LEAST, Math.min(most(), Math.round(w))); root.style.setProperty('--side', `min(${width}px, 60vw)`); sizer.setAttribute('aria-valuenow', width); if (keep) lsSet('tracerWidth_right', width); };
  size(width);
  $('#foldside').onclick = () => hideSide(!hidden());
  sizer.addEventListener('pointerdown', e => {
    if (e.button || e.target.closest('button')) return;
    e.preventDefault(); sizer.setPointerCapture(e.pointerId); const x0 = e.clientX, w0 = hidden() ? 0 : $('#side').getBoundingClientRect().width + 10; let moved = false;
    const move = ev => {
      if (!moved && Math.abs(ev.clientX - x0) < 4) return; if (!moved) { moved = true; body.classList.add('sizing'); }
      const w = w0 + ev.clientX - x0, shut = w < LEAST * .6; if (shut !== hidden()) hideSide(shut); if (!shut) size(w);
    };
    const end = () => { sizer.removeEventListener('pointermove', move); sizer.removeEventListener('pointerup', end); sizer.removeEventListener('pointercancel', end); body.classList.remove('sizing'); if (moved) size(width, true); };
    sizer.addEventListener('pointermove', move); sizer.addEventListener('pointerup', end); sizer.addEventListener('pointercancel', end);
  });
  sizer.addEventListener('dblclick', e => { if (!e.target.closest('button')) { hideSide(false); size(WIDE, true); } });
  sizer.addEventListener('keydown', e => {
    if (e.target !== sizer || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault(); e.stopPropagation(); if (hidden()) { if (e.key === 'ArrowRight') hideSide(false); return; } size(width + (e.key === 'ArrowRight' ? 20 : -20), true);
  });
  new ResizeObserver(() => map.invalidateSize({pan: false})).observe(map.getContainer());          // the map fills whatever room the panels leave
  // The OSM report: opens under its button, closes on a click elsewhere or Esc
  const pop = $('#maint'), pb = $('#maintbtn');
  const show = on => { pop.hidden = !on; pb.classList.toggle('on', on); pb.setAttribute('aria-expanded', String(on)); };
  pb.onclick = e => { e.stopPropagation(); show(pop.hidden); };
  document.addEventListener('click', e => { if (!pop.hidden && !e.target.closest('#maintwrap')) show(false); });
  S.back.unshift(() => { if (pop.hidden) return false; show(false); return true; },
    () => { const m = document.querySelectorAll('.menu:not([hidden])'); m.forEach(x => { x.hidden = true; }); return m.length > 0; });
  // Menus: a [data-menu] button opens the menu after it; picking an item or clicking anywhere else closes it
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-menu]'), m = b && b.nextElementSibling;
    document.querySelectorAll('.menu:not([hidden])').forEach(x => { if (x !== m) x.hidden = true; });
    if (m) m.hidden = !m.hidden;
  });

  // Folded sections remember whether they were open
  document.querySelectorAll('#side details[id]').forEach(d => {
    d.open = !!lsGet('tracerOpen_' + d.id, false);
    d.addEventListener('toggle', () => lsSet('tracerOpen_' + d.id, d.open));
  });

  // The station search's results drop down under it; a click elsewhere closes them
  document.addEventListener('click', e => { if (!e.target.closest('#searchwrap')) $('#stresults').hidden = true; });
  $('#stsearch').addEventListener('focus', () => { if ($('#stsearch').value.trim()) $('#stsearch').dispatchEvent(new Event('input')); });
})();