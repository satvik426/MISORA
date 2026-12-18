// Settings sheet: look (orb colour, subtitles, HUD), voice, assistant (brain, reply length,
// persona), PC control and memory. Look and voice live in this browser; assistant settings are saved on
// this PC (llm/config.local.json and persona.local.md, both git-ignored).
import { Recorder, micSettings } from '/web/voice.js';
const sheet = document.getElementById('settings');
const scrim = document.getElementById('settings-scrim');
const openBtn = document.getElementById('settings-open');
const closeBtn = document.getElementById('settings-close');
const $ = sel => sheet.querySelector(sel);
let server = null, lastFocus = null, hideTimer = null;

// ---------- small builders ----------
function seg(el, options, current, onPick) {
  el.innerHTML = '';
  el.setAttribute('role', 'radiogroup');
  for (const o of options) {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(o.value === current));
    b.textContent = o.label;
    b.addEventListener('click', () => { if (o.value !== current) onPick(o.value); });
    el.appendChild(b);
  }
}
// Dark dropdown (native <select> popups use the OS colours, e.g. a white list with blue highlight).
function dropdown(el, options, current, onPick, label = '') {
  el.innerHTML = '';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'dd-btn';
  btn.setAttribute('aria-haspopup', 'listbox');
  btn.setAttribute('aria-expanded', 'false');
  if (label) btn.setAttribute('aria-label', label);
  const cur = options.find(o => o.value === current) || options[0];
  btn.innerHTML = '<span></span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  btn.querySelector('span').textContent = cur ? cur.label : '';
  const list = document.createElement('div');
  list.className = 'dd-list';
  list.setAttribute('role', 'listbox');
  for (const o of options) {
    const it = document.createElement('button');
    it.type = 'button';
    it.setAttribute('role', 'option');
    it.setAttribute('aria-selected', String(o.value === current));
    it.innerHTML = '<span></span><small></small>';
    it.querySelector('span').textContent = o.label;
    it.querySelector('small').textContent = o.hint || '';
    it.addEventListener('click', () => { close(); btn.querySelector('span').textContent = o.label; if (o.value !== current) { current = o.value; onPick(o.value); } list.querySelectorAll('[role=option]').forEach(x => x.setAttribute('aria-selected', String(x === it))); btn.focus(); });
    list.appendChild(it);
  }
  const close = () => { el.classList.remove('open'); btn.setAttribute('aria-expanded', 'false'); };
  btn.addEventListener('click', () => {
    const open = !el.classList.contains('open');
    sheet.querySelectorAll('.dd.open').forEach(d => d.classList.remove('open'));
    el.classList.toggle('open', open);
    btn.setAttribute('aria-expanded', String(open));
    if (open) (list.querySelector('[aria-selected="true"]') || list.firstChild)?.focus();
  });
  list.addEventListener('keydown', e => {
    const items = [...list.children], i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); items[Math.min(items.length - 1, i + 1)]?.focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); items[Math.max(0, i - 1)]?.focus(); }
    if (e.key === 'Escape') { e.stopPropagation(); close(); btn.focus(); }
  });
  el.append(btn, list);
}
sheet.addEventListener('pointerdown', e => { if (!e.target.closest('.dd')) sheet.querySelectorAll('.dd.open').forEach(d => d.classList.remove('open')); });

function toggle(name, on) { $(`[data-setting="${name}"]`).setAttribute('aria-checked', String(!!on)); }
function out(name, text) { $(`[data-out="${name}"]`).textContent = text; }
function flash(name, text) {
  const el = $(`[data-out="${name}"]`);
  el.textContent = text;
  el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
}

// ---------- render ----------
function renderLook() {
  seg($('[data-setting="orb-color"]'), [{ value: 'crimson', label: 'Crimson' }, { value: 'cyan', label: 'Cyan' }],
    window.misoraOrb?.palette || 'crimson', c => { window.misoraOrb?.setPalette(c); renderLook(); });
  toggle('hud', document.body.classList.contains('hud'));
  const subs = window.misoraSubs?.get() || { on: false, size: 'm', pos: 'bottom' };
  toggle('subs', subs.on);
  seg($('[data-setting="subs-size"]'), [{ value: 's', label: 'Small' }, { value: 'm', label: 'Medium' }, { value: 'l', label: 'Large' }], subs.size,
    v => { window.misoraSubs.set({ size: v }); renderLook(); });
  seg($('[data-setting="subs-pos"]'), [{ value: 'bottom', label: 'Bottom' }, { value: 'top', label: 'Top' }], subs.pos,
    v => { window.misoraSubs.set({ pos: v }); renderLook(); });
}

function renderVoice() {
  const v = window.misoraVoice;
  $('[data-needs="voice"]').hidden = !v?.settings.available;
  if (!v) return;
  const s = v.settings;
  toggle('speak', s.enabled);
  toggle('wake', s.wake);
  dropdown($('[data-setting="voice"]'), s.voices.map(o => ({ value: o.id, label: o.name, hint: o.kind === 'female' ? 'British, female' : 'British, male' })), s.voice,
    id => { s.voice = id; s.enabled = true; s.save(); v.changed(); v.preview(); toggle('speak', true); }, 'Voice');
  $('[data-setting="speed"]').value = s.speed || 1;
  out('speed', `${(+s.speed || 1).toFixed(2)}x`);
}

function renderServer() {
  if (!server) return;
  const opts = [{ value: 'local', label: 'On this PC' }];
  if (server.providers?.cloud) opts.push({ value: 'cloud', label: 'Cloud API' });
  seg($('[data-setting="provider"]'), opts, server.provider, async p => {
    out('engine', p === 'local' ? 'Switching to the model on this PC...' : 'Switching to the cloud...');
    try { await saveServer({ provider: p }); window.dispatchEvent(new CustomEvent('misora-provider-changed', { detail: server })); }
    catch (err) { out('engine', 'Could not switch: ' + err.message); }
  });
  out('engine', server.provider === 'local'
    ? `Private: runs on your GPU, nothing leaves this PC.${server.local_running === false ? ' Starting it now; the first reply may take a minute.' : ''}`
    : 'Fast, and can see your screen. Your messages and memory go to Google to answer.');
  $('[data-setting="tokens"]').value = server.max_reply_tokens;
  out('tokens', `${server.max_reply_tokens} tokens`);
  const ta = $('[data-setting="persona"]');
  if (document.activeElement !== ta) ta.value = server.persona;
  $('[data-action="save-persona"]').disabled = true;
  $('[data-action="reset-persona"]').hidden = !server.persona_is_custom;
  const n = server.memory_count;
  out('memory', n ? `MISORA remembers ${n} messages from your conversations.` : 'Nothing saved yet.');
  $('[data-action="clear-memory"]').disabled = !n;
}

async function loadServer() {
  try { server = await (await fetch('/api/settings')).json(); renderServer(); } catch (_) {}
}
async function saveServer(patch) {
  const r = await fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || r.statusText);
  server = data; renderServer();
}

// ---------- open / close ----------
function open() {
  clearTimeout(hideTimer);
  lastFocus = document.activeElement;
  renderLook(); renderVoice(); renderMics(); renderProactive(); renderAgent(); loadServer();
  showPage(null);
  sheet.hidden = scrim.hidden = false;
  requestAnimationFrame(() => document.body.classList.add('settings-open'));
  openBtn.setAttribute('aria-expanded', 'true');
  setTimeout(() => closeBtn.focus(), 30);
}
function close() {
  document.body.classList.remove('settings-open');
  openBtn.setAttribute('aria-expanded', 'false');
  hideTimer = setTimeout(() => { sheet.hidden = scrim.hidden = true; }, 420);
  resetClear();
  lastFocus?.focus?.();
}
const isOpen = () => document.body.classList.contains('settings-open');

openBtn.addEventListener('click', () => (isOpen() ? close() : open()));
closeBtn.addEventListener('click', close);
scrim.addEventListener('click', close);
document.addEventListener('keydown', e => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
  if (e.key === 'Escape' && isOpen()) { e.stopPropagation(); close(); }
  else if (e.key === ',' && !typing && !e.ctrlKey && !e.metaKey) { e.preventDefault(); isOpen() ? close() : open(); }
  else if (e.key === 'Tab' && isOpen()) {
    // Keep focus inside the sheet while it is open.
    const f = [...sheet.querySelectorAll('button:not([disabled]):not([hidden]), select, input, textarea')].filter(el => el.offsetParent);
    if (!f.length) return;
    if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f.at(-1).focus(); }
    else if (!e.shiftKey && document.activeElement === f.at(-1)) { e.preventDefault(); f[0].focus(); }
  }
}, true);

// ---------- controls ----------
$('[data-setting="hud"]').addEventListener('click', () => { window.misoraHud?.set(!document.body.classList.contains('hud')); renderLook(); });
$('[data-setting="speak"]').addEventListener('click', () => {
  const v = window.misoraVoice; v.settings.enabled = !v.settings.enabled; v.settings.save(); v.changed(); renderVoice();
});
$('[data-setting="wake"]').addEventListener('click', async () => {
  const v = window.misoraVoice; await v.setWake(!v.settings.wake); renderVoice();
});
$('[data-setting="speed"]').addEventListener('input', e => { out('speed', `${(+e.target.value).toFixed(2)}x`); });
$('[data-setting="speed"]').addEventListener('change', e => {
  const v = window.misoraVoice; v.settings.speed = +e.target.value; v.settings.save(); v.preview();
});
$('[data-action="preview"]').addEventListener('click', () => window.misoraVoice?.preview());

const tokens = $('[data-setting="tokens"]');
tokens.addEventListener('input', () => out('tokens', `${tokens.value} tokens`));
tokens.addEventListener('change', () => saveServer({ max_reply_tokens: +tokens.value }).catch(() => {}));

const persona = $('[data-setting="persona"]');
persona.addEventListener('input', () => { $('[data-action="save-persona"]').disabled = persona.value.trim() === (server?.persona || '').trim(); });
$('[data-action="save-persona"]').addEventListener('click', async () => {
  try { await saveServer({ persona: persona.value }); flash('persona-state', 'Saved'); }
  catch (err) { flash('persona-state', err.message); }
});
$('[data-action="reset-persona"]').addEventListener('click', async () => {
  persona.blur();
  try { await saveServer({ persona: '' }); flash('persona-state', 'Default restored'); } catch (err) { flash('persona-state', err.message); }
});

// Clearing memory takes two clicks: the first asks, the second deletes.
const clearBtn = $('[data-action="clear-memory"]');
let armed = null;
function resetClear() { clearTimeout(armed); armed = null; clearBtn.classList.remove('armed'); clearBtn.textContent = 'Clear memory'; }
clearBtn.addEventListener('click', async () => {
  if (!armed) {
    clearBtn.classList.add('armed');
    clearBtn.textContent = `Delete ${server?.memory_count || 0} messages`;
    armed = setTimeout(resetClear, 5000);
    return;
  }
  resetClear();
  try {
    const r = await fetch('/api/memory', { method: 'DELETE' });
    const { removed } = await r.json();
    window.misoraClearThread?.();
    flash('memory-state', `Deleted ${removed} messages`);
    loadServer();
  } catch (err) { flash('memory-state', 'Could not clear: ' + err.message); }
});


// ---------- subtitles ----------
$('[data-setting="subs"]').addEventListener('click', () => { window.misoraSubs?.set({ on: !window.misoraSubs.get().on }); renderLook(); });

// ---------- proactive chat ----------
function renderProactive() {
  const p = window.misoraProactive?.get() || { enabled: false, minutes: 15 };
  toggle('proactive', p.enabled);
  $('[data-needs="proactive"]').classList.toggle('dim', !p.enabled);
  seg($('[data-setting="proactive-min"]'), [5, 10, 15, 30, 60].map(m => ({ value: m, label: m < 60 ? `${m} min` : '1 hour' })), p.minutes,
    m => { window.misoraProactive.set({ minutes: m }); renderProactive(); });
}
$('[data-setting="proactive"]').addEventListener('click', () => {
  window.misoraProactive?.set({ enabled: !window.misoraProactive.get().enabled }); renderProactive();
});
$('[data-action="proactive-now"]').addEventListener('click', () => { close(); window.misoraProactive?.now(); });

// ---------- memory browser ----------
const memPage = sheet.querySelector('[data-page="memory"]');
const memList = $('[data-out="memory-list"]');
const memQ = $('[data-setting="memory-q"]');
const memMore = $('[data-action="memory-more"]');
let memOldest = null, memTimer = null;
function showPage(name) {
  const on = name === 'memory';
  memPage.hidden = !on;
  $('.sheet-body').hidden = on;
  if (on) { memQ.value = ''; loadMemory(true); setTimeout(() => memQ.focus(), 30); }
}
const when = ts => new Date(ts * 1000).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
async function loadMemory(reset) {
  if (reset) { memList.innerHTML = ''; memOldest = null; }
  const params = new URLSearchParams({ q: memQ.value.trim(), limit: '40' });
  if (memOldest) params.set('before_id', memOldest);
  try {
    const { items, total } = await (await fetch('/api/memory?' + params)).json();
    out('memory-total', memQ.value.trim()
      ? `${total} message${total === 1 ? '' : 's'} match.`
      : `${total} saved message${total === 1 ? '' : 's'}, newest first.`);
    for (const m of items) {
      const li = document.createElement('li');
      li.className = 'mem ' + m.role;
      li.innerHTML = '<div><small></small><p></p></div><button type="button" class="icon-btn" aria-label="Delete this message"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/></svg></button>';
      li.querySelector('small').textContent = `${m.role === 'user' ? 'You' : 'MISORA'}, ${when(m.ts)}`;
      li.querySelector('p').textContent = m.content;
      li.querySelector('button').addEventListener('click', async () => {
        const r = await fetch(`/api/memory/${m.id}`, { method: 'DELETE' });
        if (r.ok) { li.classList.add('gone'); setTimeout(() => li.remove(), 260); loadServer(); }
      });
      memList.appendChild(li);
      memOldest = m.id;
    }
    memMore.hidden = items.length < 40;
  } catch (err) { out('memory-total', 'Could not load memory: ' + err.message); }
}
$('[data-action="browse-memory"]').addEventListener('click', () => showPage('memory'));
$('[data-action="back"]').addEventListener('click', () => { showPage(null); loadServer(); });
memMore.addEventListener('click', () => loadMemory(false));
memQ.addEventListener('input', () => { clearTimeout(memTimer); memTimer = setTimeout(() => loadMemory(true), 220); });

// ---------- microphone choice and test ----------
async function renderMics() {
  const el = $('[data-setting="mic"]');
  let mics = [];
  try { mics = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput' && d.deviceId !== 'communications'); } catch (_) {}
  const named = mics.some(d => d.label);
  const options = [{ value: '', label: 'System default' }, ...mics.filter(d => d.deviceId !== 'default')
    .map((d, i) => ({ value: d.deviceId, label: d.label || `Microphone ${i + 1}` }))];
  dropdown(el, options, micSettings.deviceId, id => { micSettings.save(id); window.misoraVoice?.micChanged?.(); }, 'Microphone');
  $('[data-out="mic-hint"]').hidden = named;
}
navigator.mediaDevices?.addEventListener?.('devicechange', () => { if (isOpen()) renderMics(); });

const micTest = $('[data-action="mic-test"]');
micTest.addEventListener('click', async () => {
  const meter = $('[data-out="mic-level"]');
  let peak = 0;
  const rec = new Recorder({ onLevel: l => { peak = Math.max(peak, l); meter.style.transform = `scaleX(${Math.min(1, l)})`; } });
  micTest.disabled = true;
  try {
    await rec.start();
  } catch (err) {
    out('mic-test', 'Microphone blocked: ' + err.message + '. Allow it in the address bar, then try again.');
    micTest.disabled = false;
    return;
  }
  out('mic-test', 'Listening for 3 seconds...');
  await new Promise(r => setTimeout(r, 3000));
  const wav = await rec.stop();
  meter.style.transform = 'scaleX(0)';
  renderMics();   // device names become visible once the mic has been allowed
  out('mic-test', 'Recognising...');
  try {
    const { text, error } = await (await fetch('/api/stt', { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wav })).json();
    const level = peak < 0.05 ? ' Your mic is very quiet: check the input device and its volume in Windows sound settings.' : '';
    out('mic-test', error ? 'Error: ' + error : text ? `Heard: \u201c${text}\u201d.${level}` : `Heard nothing.${level || ' Try speaking a little louder.'}`);
  } catch (err) { out('mic-test', 'Could not reach speech recognition: ' + err.message); }
  micTest.disabled = false;
});

// ---------- control this PC ----------
function renderAgent() {
  const a = window.misoraAgent?.get() || {};
  toggle('agent', a.enabled);
  toggle('share', a.share);
}
$('[data-setting="agent"]').addEventListener('click', () => { window.misoraAgent.set({ enabled: !window.misoraAgent.get().enabled }); renderAgent(); });
$('[data-setting="share"]').addEventListener('click', () => {
  const on = !window.misoraAgent.get().share;
  window.misoraAgent.set({ share: on });
  renderAgent();
  if (on && server && server.provider !== 'cloud') flash('overlay-state', 'Screen sharing needs a cloud model that can read images (Assistant > Brain).');
});
$('[data-action="overlay-open"]').addEventListener('click', async () => {
  try { const r = await (await fetch('/api/overlay', { method: 'POST' })).json(); flash('overlay-state', r.running ? 'Already open' : 'Opening on your desktop'); }
  catch (err) { flash('overlay-state', 'Could not open: ' + err.message); }
});
$('[data-action="overlay-close"]').addEventListener('click', async () => {
  await fetch('/api/overlay', { method: 'DELETE' }).catch(() => {});
  flash('overlay-state', 'Closed');
});
