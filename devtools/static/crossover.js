// Crossover tool: hover a track beside a parallel one to preview a crossover between them, click to add it as a blueprint (Build makes it real)
// F flips which way it leans, S adds the opposite diagonal too (a scissors crossover), [ and ] shorten or lengthen it
(() => {
  S.xo = {len: 60, flip: false, scissors: false};
  const layer = L.layerGroup().addTo(map), GAP = [1.5, 15];
  const tool = () => S.tool === 'crossover';
  const tracks = () => [...(S.graphItems || []).map(i => i.p), ...(S.editsView || []).filter(e => e.op === 'add_track').flatMap(e => e._lanes), ...S.blueprints.filter(b => b.op === 'add_track').flatMap(b => b._lanes)];
  const tangent = (pts, cum, s, lat0) => { const a = toXY(pointAtS(pts, cum, s - 2), lat0), b = toXY(pointAtS(pts, cum, s + 2), lat0); return unit([b[0] - a[0], b[1] - a[1]]); };
  const ll = p => L.latLng(p[0], p[1]);

  // the parallel track nearest the point p on track A (running the same way, a few metres off), or null
  function partner(A, p, u, lat0) {
    const q = toXY(p, lat0); let best = null, bd = GAP[1];
    for (const pts of tracks()) {
      if (pts === A) continue;
      for (let i = 0; i < pts.length - 1; i++) {
        const P = toXY(pts[i], lat0), Q = toXY(pts[i + 1], lat0), dx = Q[0] - P[0], dy = Q[1] - P[1], L2 = dx * dx + dy * dy; if (!L2) continue;
        if (Math.abs(dx * u[0] + dy * u[1]) / Math.sqrt(L2) < 0.96) continue;
        const t = Math.max(0, Math.min(1, ((q[0] - P[0]) * dx + (q[1] - P[1]) * dy) / L2)), d = Math.hypot(P[0] + dx * t - q[0], P[1] + dy * t - q[1]);
        if (d > GAP[0] && d < bd) { bd = d; best = pts; }
      }
    }

    return best;
  }

  // one diagonal: from track X at sx to the point on track Y level with sx + len (the way it leans), curving off and onto both tracks
  function diagonal(X, cx, sx, Y, cy, way, lat0) {
    const o = S.xo.len / 2, a = pointAtS(X, cx, sx - way * o), far = pointAtS(X, cx, sx + way * o), b = pointAtS(Y, cy, projectS(Y, cy, ll(far)));
    const A = toXY(a, lat0), B = toXY(b, lat0), along = [B[0] - A[0], B[1] - A[1]];
    const tan = {start: orient(tangent(X, cx, sx - way * o, lat0), along), end: orient(tangent(Y, cy, projectS(Y, cy, ll(b)), lat0), along)};
    return {op: 'add_track', scope: S.mapName, ctrl: [a, b], segs: [1], tan, tracks: 1, spacing: 4.5, anchor: 'center', name: 'crossover', fitS: true, fitE: true};
  }

  // the crossover(s) the cursor would add, or null
  function plan(at) {
    const A = hitTrack(at); if (!A) return null;
    const lat0 = at.lat, ca = pathCum(A), sa = projectS(A, ca, at), p = pointAtS(A, ca, sa), u = tangent(A, ca, sa, lat0), B = partner(A, p, u, lat0); if (!B) return null;
    const cb = pathCum(B), sb = projectS(B, cb, ll(p)), way = S.xo.flip ? -1 : 1, out = [diagonal(A, ca, sa, B, cb, way, lat0)];
    if (S.xo.scissors) out.push(diagonal(B, cb, sb, A, ca, way, lat0));
    return out;
  }

  let last = null;
  function preview(at) {
    layer.clearLayers(); last = at;
    const xs = at && plan(at);
    $('#xohint').textContent = xs ? 'Click to add · F flips its lean · S scissors · [ ] length' : 'Hover a track that has a parallel track beside it';
    (xs || []).forEach(x => L.polyline(buildCoords(x.ctrl, x.segs, x.tan, 2).coords, {renderer: draftRenderer, color: '#43c37a', weight: 4, opacity: .9, dashArray: '8 6', interactive: false}).addTo(layer));
  }

  function sync() {
    $('#xolen').value = S.xo.len; $('#xoflip').textContent = S.xo.flip ? '⤡ Lean' : '⤢ Lean'; $('#xoscissors').classList.toggle('on', S.xo.scissors);
    if (last) preview(last);
  }

  const setLen = v => { S.xo.len = Math.max(15, Math.min(400, Math.round(+v || 60))); sync(); };
  map.on('mousemove', e => { if (tool()) preview(e.latlng); });
  map.on('mouseout', () => { if (tool()) { layer.clearLayers(); last = null; } });
  map.on('click', e => {
    if (!tool()) return;
    const xs = plan(e.latlng);
    if (!xs) { $('#routeinfo').innerHTML = '<div class="warn">No parallel track beside that one to cross over to.</div>'; return; }
    xs.forEach(addBlueprint);
    $('#routeinfo').innerHTML = `<div class="good">Added ${xs.length === 2 ? 'a scissors crossover' : 'a crossover'} as a blueprint. Press Build to make it real.</div>`;
  });

  document.addEventListener('keydown', e => {
    if (!tool() || e.ctrlKey || e.metaKey || /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
    if (e.key === 'f' || e.key === 'F') { S.xo.flip = !S.xo.flip; sync(); }
    else if (e.key === 's' || e.key === 'S') { S.xo.scissors = !S.xo.scissors; sync(); }
    else if (e.key === '[' || e.key === ']') setLen(S.xo.len + (e.key === ']' ? 10 : -10));
  });

  document.addEventListener('toolchange', e => { $('#xohud').hidden = e.detail !== 'crossover'; layer.clearLayers(); last = null; if (e.detail === 'crossover') sync(); });
  $('#xolen').onchange = e => setLen(e.target.value);
  $('#xoflip').onclick = () => { S.xo.flip = !S.xo.flip; sync(); };
  $('#xoscissors').onclick = () => { S.xo.scissors = !S.xo.scissors; sync(); };
})();