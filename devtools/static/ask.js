'use strict';
// Questions asked in a window of the page's own. Enter does what the blue button does, Esc or a click beside the window cancels
function askBox(title, note, fill) {          // fill(form, done): puts the question in the form and returns what gets the focus; done(answer) closes it. -> the answer, null when canceled
  return new Promise(res => {
    const d = document.createElement('dialog'), f = document.createElement('form'), h = document.createElement('h2'); let answer = null;
    d.className = 'ask'; h.textContent = title; h.id = 'askt'; d.setAttribute('aria-labelledby', 'askt'); f.append(h); d.append(f);
    if (note) { const p = document.createElement('p'); p.textContent = note; f.append(p); }
    const first = fill(f, v => { answer = v; d.close(); });
    d.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); d.close(); } else if (e.key === 'Enter' && e.repeat) e.preventDefault(); });          // the map's own keys rest meanwhile, and an Enter still held down from the last question does not answer this one
    d.addEventListener('pointerdown', e => { if (e.target === d) d.close(); });
    d.addEventListener('close', () => { d.remove(); res(answer); });
    if (document.activeElement) document.activeElement.blur();          // or the button that asked would have the focus again afterward, and the same Enter would press it
    document.body.append(d); d.showModal(); first.focus(); if (first.select) first.select();
  });
}
const askButtons = (f, list) => { const row = document.createElement('div'); row.className = 'btns'; const all = list.map(([text, cls, go]) => { const b = document.createElement('button'); b.type = go ? 'button' : 'submit'; b.className = cls; b.textContent = text; if (go) b.onclick = go; row.append(b); return b; }); f.append(row); return all; };

// A name or other short text -> what was typed, trimmed
const askText = (title, value = '', note = '', ok = 'Rename') => askBox(title, note, (f, done) => {
  const i = document.createElement('input'); i.value = value; i.autocomplete = 'off'; i.spellcheck = false; i.setAttribute('aria-labelledby', 'askt'); f.append(i);
  const go = askButtons(f, [['Cancel', '', () => done(null)], [ok, 'primary', null]])[1], check = () => { go.disabled = !i.value.trim(); };
  i.oninput = check; check(); f.onsubmit = e => { e.preventDefault(); if (i.value.trim()) done(i.value.trim()); };
  return i;
});

// One of a few answers: [[answer, text], ...], the last one the blue button
const askChoice = (title, note, choices) => askBox(title, note, (f, done) => askButtons(f, [['Cancel', '', () => done(null)], ...choices.map(([v, text], n) => [text, n === choices.length - 1 ? 'primary' : '', () => done(v)])]).pop());

// A yes or no -> true, or null when canceled. `ok` names what happens; `bad`: it deletes something, so its button is red
const askYes = (title, note, ok, bad = false) => askBox(title, note, (f, done) => askButtons(f, [['Cancel', '', () => done(null)], [ok, bad ? 'danger' : 'primary', () => done(true)]]).pop());
const askDelete = (what, note = '') => askYes(`Delete ${what}?`, note, 'Delete', true);

// Something to read, with nothing to choose
const askTell = (title, note = '') => askBox(title, note, (f, done) => askButtons(f, [['OK', 'primary', () => done(true)]])[0]);

// One from a longer list: [[answer, text], ...]
const askPick = (title, note, options, ok) => askBox(title, note, (f, done) => {
  const s = document.createElement('select'); s.setAttribute('aria-labelledby', 'askt');
  options.forEach(([v, text]) => { const o = document.createElement('option'); o.value = v; o.textContent = text; s.append(o); }); f.append(s);
  askButtons(f, [['Cancel', '', () => done(null)], [ok, 'primary', null]]); f.onsubmit = e => { e.preventDefault(); done(s.value); };
  return s;
});
