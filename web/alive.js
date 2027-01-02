// What makes exploring feel real: the light, from midday to midnight, and the sounds

// ── The light: from midday to midnight, as the slider is set ──
var Sky = {at: 0, dark: 0, night: false};          // at: the slider, 0 midday to 1 midnight; dark: how dark the map is for it
function SkySet(at) {
    if (at !== undefined) Sky.at = at;
    var f = Travelling() && !Travel.free ? Sky.at : 0, dark = Math.round(f * f * (3 - 2 * f) * 50) / 50, night = dark > 0.5;
    document.getElementById('SkyBar').style.setProperty('--at', Sky.at);
    if (dark !== Sky.dark) { Sky.dark = dark; document.body.style.setProperty('--dark', dark); document.body.classList.toggle('dusk', dark > 0); }
    if (night !== Sky.night) { Sky.night = night; document.body.classList.toggle('night', night); TrueMoved(); }
}

// ── The sounds: all made on the spot, and silent until turned on ──
var Sound = {on: false, ctx: null};
function SoundSwitch() {
    if (!Sound.on && !Sound.ctx) { var C = window.AudioContext || window.webkitAudioContext; if (!C) return; SoundMake(new C()); }
    Sound.on = !Sound.on; if (Sound.on) Sound.ctx.resume();
    Sound.out.gain.setTargetAtTime(Sound.on ? 0.9 : 0, Sound.ctx.currentTime, 0.08); SoundMark(); if (Sound.on) SoundChime();
    clearInterval(Sound.tick); Sound.tick = Sound.on ? setInterval(SoundTick, 250) : null; if (!Sound.on) setTimeout(function() { if (!Sound.on) Sound.ctx.suspend(); }, 500);
}
function SoundMark() { var b = document.getElementById('SoundBtn'), s = Sound.on ? 'Turn sound off' : 'Turn sound on: the train, and the cabin of a plane'; b.innerHTML = Ico(Sound.on ? 'sound' : 'mute', 17); b.title = s; b.setAttribute('aria-label', s); b.setAttribute('aria-pressed', Sound.on); b.classList.toggle('active', Sound.on); }
function SoundMake(c) {
    var n = c.sampleRate * 3, buf = c.createBuffer(1, n, c.sampleRate), d = buf.getChannelData(0), b = 0; for (var i = 0; i < n; i++) { b = (b + 0.02 * (Math.random() * 2 - 1)) / 1.02; d[i] = b * 3.5; }
    for (i = 0; i < 2000; i++) d[i] = d[i] * i / 2000 + d[n - 2000 + i] * (1 - i / 2000); var end = (n - 2000) / c.sampleRate;          // its end runs on into its beginning
    var out = c.createGain(); out.gain.value = 0; out.connect(c.destination);
    var layer = function(type, hz, q) { var s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain(); s.buffer = buf; s.loop = true; s.loopEnd = end; f.type = type; f.frequency.value = hz; f.Q.value = q; g.gain.value = 0; s.connect(f); f.connect(g); g.connect(out); s.start(0, Math.random() * 2); return {f: f, g: g, s: s}; };
    Object.assign(Sound, {ctx: c, out: out, buf: buf, roll: layer('lowpass', 300, 0.5), air: layer('bandpass', 420, 0.35)});
}
function SoundTick() {          // aboard: the train rolling, quiet and steady, hardly changing as it stops and starts; the cabin of a plane
    var on = Travelling() && !document.hidden, fly = on && !!TravelFlight(), aboard = on && !fly && (Trip.ride ? !!Trip.ride.train && Feel.how !== 'walk' : !!(Roam && Roam.line)), go = aboard && (Trip.ride ? Feel.how === 'ride' : Roam.moving), now = Sound.ctx.currentTime;
    Sound.roll.g.gain.setTargetAtTime(aboard ? go ? 0.2 : 0.16 : 0, now, 1.5); Sound.roll.f.frequency.setTargetAtTime(go ? 330 : 270, now, 2); Sound.air.g.gain.setTargetAtTime(fly ? 0.3 : 0, now, 0.8);
}
function SoundChime(down) { var c = Sound.ctx; (down ? [783.99, 622.25] : [622.25, 783.99]).forEach(function(hz, i) { var o = c.createOscillator(), g = c.createGain(), t = c.currentTime + 0.03 + i * 0.24; o.frequency.value = hz; g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.13, t + 0.012); g.gain.exponentialRampToValueAtTime(0.0008, t + 0.75); o.connect(g); g.connect(Sound.out); o.start(t); o.stop(t + 0.8); }); }
