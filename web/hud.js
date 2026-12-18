// MISORA HUD: full-screen stage with a clock, live system gauges, session card,
// a voice bar with a live waveform, and subtitles of MISORA's latest reply.
const KEY = 'misora.hud';
const body = document.body;
const toggleBtn = document.getElementById('hud-toggle');
const hud = document.getElementById('hud');
const thread = document.getElementById('thread');
const wave = document.getElementById('hud-wave');
const caption = document.getElementById('hud-caption');
let pollTimer = null, clockTimer = null;

// ---------- gauges ----------
const GAUGES = ['cpu', 'ram', 'gpu', 'vram'];
function setGauge(id, pct, label) {
  const el = hud.querySelector(`[data-gauge="${id}"]`);
  if (!el) return;
  const known = typeof pct === 'number' && isFinite(pct);
  el.style.setProperty('--p', known ? Math.max(0, Math.min(100, pct)) : 0);
  el.querySelector('b').textContent = known ? Math.round(pct) + '%' : '--';
  if (label) el.querySelector('small').textContent = label;
  el.classList.toggle('hot', known && pct >= 85);
}

async function poll() {
  try {
    const s = await (await fetch('/api/system')).json();
    setGauge('cpu', s.cpu);
    setGauge('ram', s.ram_total_gb ? (s.ram_used_gb / s.ram_total_gb) * 100 : null, s.ram_total_gb ? `${s.ram_used_gb} / ${s.ram_total_gb} GB` : 'RAM');
    if (s.gpu) {
      setGauge('gpu', s.gpu.util, `${Math.round(s.gpu.temp_c)}°C`);
      setGauge('vram', (s.gpu.vram_used_mb / s.gpu.vram_total_mb) * 100, `${(s.gpu.vram_used_mb / 1024).toFixed(1)} / ${(s.gpu.vram_total_mb / 1024).toFixed(1)} GB`);
      hud.querySelector('[data-field="gpu-name"]').textContent = s.gpu.name.replace(/NVIDIA GeForce |Laptop GPU/g, '').trim();
    }
  } catch (_) { GAUGES.forEach(g => setGauge(g, null)); }
}

// ---------- clock ----------
function tick() {
  const now = new Date();
  hud.querySelector('[data-field="time"]').textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  hud.querySelector('[data-field="date"]').textContent = now.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
}

// ---------- waveform ----------
const bars = new Array(56).fill(0);
let level = 0, dir = 'out', lastPush = 0;
function drawWave(t) {
  if (!body.classList.contains('hud')) return;
  requestAnimationFrame(drawWave);
  if (t - lastPush > 45) {
    lastPush = t;
    bars.shift();
    bars.push(level);
    level *= 0.6;
  }
  const c = wave, g = c.getContext('2d');
  // Size the drawing buffer from the CSS box only when it changes; the CSS box is fixed by
  // the stylesheet (min-width: 0), so the canvas can't push its own layout wider each frame.
  const cw = Math.round(c.clientWidth * devicePixelRatio), ch = Math.round(c.clientHeight * devicePixelRatio);
  if (c.width !== cw) c.width = cw;
  if (c.height !== ch) c.height = ch;
  const w = c.width, h = c.height;
  g.clearRect(0, 0, w, h);
  const bw = w / bars.length;
  g.fillStyle = dir === 'in' ? 'rgba(245,243,239,.85)' : '#b11226';
  bars.forEach((v, i) => {
    const bh = Math.max(2 * devicePixelRatio, v * h * 0.95);
    g.globalAlpha = 0.35 + 0.65 * (i / bars.length);
    g.fillRect(i * bw + bw * 0.25, (h - bh) / 2, bw * 0.5, bh);
  });
}

// ---------- caption / subtitles: latest reply ----------
// In the HUD the latest reply stays up. With subtitles on outside the HUD, it shows while
// MISORA is writing or speaking and fades a few seconds after she stops.
const SUBS_KEY = 'misora.subs';
const subs = { on: false, size: 'm', pos: 'bottom' };
try { Object.assign(subs, JSON.parse(localStorage.getItem(SUBS_KEY) || '{}')); } catch (_) {}
let capTimer = null;
function applySubs() {
  body.classList.toggle('subs', !!subs.on);
  body.dataset.subsSize = subs.size;
  body.dataset.subsPos = subs.pos;
}
function holdCaption() {
  clearTimeout(capTimer);
  capTimer = setTimeout(function fade() {
    if (window.misoraSpeaker?.playing) { capTimer = setTimeout(fade, 1000); return; }
    caption.classList.add('idle');
  }, 6000);
}
new MutationObserver(() => {
  const last = [...thread.querySelectorAll('.msg.assistant')].pop();
  const text = (last?.textContent || '').trim();
  caption.textContent = text.length > 220 ? '…' + text.slice(-220) : text;
  caption.classList.toggle('show', !!text);
  caption.classList.remove('idle');
  holdCaption();
}).observe(thread, { childList: true, subtree: true, characterData: true });
caption.classList.add('idle');
applySubs();
window.misoraSubs = {
  get: () => ({ ...subs }),
  set(patch) {
    Object.assign(subs, patch);
    applySubs();
    try { localStorage.setItem(SUBS_KEY, JSON.stringify(subs)); } catch (_) {}
  },
};



function setHud(on) {
  body.classList.toggle('hud', on);
  toggleBtn.setAttribute('aria-pressed', String(on));
  toggleBtn.setAttribute('aria-label', on ? 'Leave full-screen HUD' : 'Full-screen HUD');
  clearInterval(pollTimer); clearInterval(clockTimer);
  if (on) {
    poll(); tick();
    pollTimer = setInterval(poll, 1500);
    clockTimer = setInterval(tick, 1000);
    requestAnimationFrame(drawWave);
  }
  // Let the stage renderers pick up the new size.
  setTimeout(() => window.dispatchEvent(new Event('resize')), 50);
  try { localStorage.setItem(KEY, on ? '1' : '0'); } catch (_) {}
}

toggleBtn.addEventListener('click', () => setHud(!body.classList.contains('hud')));
document.addEventListener('keydown', e => {
  const typing = /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName);
  if (e.key === 'Escape' && body.classList.contains('hud') && !window.misoraSpeaker?.playing) setHud(false);
  if (!typing && !body.classList.contains('settings-open') && (e.key === 'h' || e.key === 'H') && !e.ctrlKey && !e.metaKey && !e.altKey) setHud(!body.classList.contains('hud'));
});
document.getElementById('hud-mic').addEventListener('click', () => window.misoraToggleMic?.());

window.misoraHud = { setLevel(v, d) { level = Math.max(level, v); dir = d || dir; }, set: setHud };
try { if (localStorage.getItem(KEY) === '1') setHud(true); } catch (_) {}
