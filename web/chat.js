// MISORA chat: streaming replies, saved history, empty state, the stage status chip and voice.
import { Speaker, Recorder, voiceSettings, unlockAudio } from '/web/voice.js';
import { WakeListener, chime } from '/web/wake.js';
const log = document.getElementById('log');
const thread = document.getElementById('thread');
const input = document.getElementById('t');
const send = document.getElementById('send');
const form = document.getElementById('f');
const status = document.getElementById('status');

const SEND_ICON = send.innerHTML;
const BUSY_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 3a9 9 0 1 0 9 9"/></svg>';
const IDEAS = ['What can you do?', 'Help me plan my day', 'Explain something I am studying'];
let busy = false;

// Spoken replies drive the orb and the HUD meter with the real audio level.
const speaker = new Speaker({
  onLevel: level => { window.misoraOrb?.setLevel(level); window.misoraHud?.setLevel(level, 'out'); },
  onState: state => { if (!busy) setStatus(state === 'speaking' ? 'Speaking' : ''); },
  onBlocked: () => flashStatus('Click anywhere once so MISORA can speak', 6000),
});

// A short-lived message in the status chip.
let flashTimer = null;
function flashStatus(text, ms = 3500) {
  setStatus(text);
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { if (!busy && !speaker.playing) setStatus(''); }, ms);
}
window.misoraSpeaker = speaker;

function setStatus(text) {
  status.querySelector('span').textContent = text || '';
  status.classList.toggle('show', !!text);
}

function scrollToEnd() { log.scrollTop = log.scrollHeight; }

function addMessage(role, text, animate = true) {
  document.querySelector('.empty')?.remove();
  const el = document.createElement('div');
  el.className = 'msg ' + role + (animate ? ' enter' : '');
  el.textContent = text;
  thread.appendChild(el);
  scrollToEnd();
  return el;
}

function showEmpty() {
  const box = document.createElement('div');
  box.className = 'empty';
  box.innerHTML = '<h1>Hi, I’m MISORA.</h1><p>Ask me anything, or just talk. I remember our conversations on this computer.</p><div class="ideas"></div>';
  const ideas = box.querySelector('.ideas');
  for (const idea of IDEAS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = idea;
    b.addEventListener('click', () => { input.value = idea; resize(); submit(); });
    ideas.appendChild(b);
  }
  thread.appendChild(box);
}

function resize() {
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight, 160) + 'px';
  send.disabled = busy ? !agentRunning : !input.value.trim();
}

function setBusy(on) {
  busy = on;
  send.classList.toggle('busy', on);
  send.innerHTML = on ? BUSY_ICON : SEND_ICON;
  send.setAttribute('aria-label', on ? 'MISORA is replying' : 'Send');
  resize();
}

// ---------- agent mode and screen sharing (settings in localStorage) ----------
const AGENT_KEY = 'misora.agent';
const agentCfg = { enabled: false, share: false };
try { Object.assign(agentCfg, JSON.parse(localStorage.getItem(AGENT_KEY) || '{}')); } catch (_) {}
const shareBtn = document.getElementById('share');
function syncShare() {
  shareBtn.classList.toggle('on', !!agentCfg.share);
  shareBtn.setAttribute('aria-pressed', String(!!agentCfg.share));
  shareBtn.title = agentCfg.share ? 'Screen shared with MISORA (click to stop)' : 'Share your screen with MISORA';
  document.body.classList.toggle('sharing', !!agentCfg.share);
}
window.misoraAgent = {
  get: () => ({ ...agentCfg }),
  set(patch) {
    Object.assign(agentCfg, patch);
    try { localStorage.setItem(AGENT_KEY, JSON.stringify(agentCfg)); } catch (_) {}
    syncShare();
  },
};
shareBtn.addEventListener('click', () => {
  window.misoraAgent.set({ share: !agentCfg.share });
  flashStatus(agentCfg.share ? 'MISORA will see your screen with each message' : 'Screen sharing off', 3000);
});
syncShare();

async function submit() {
  const text = input.value.trim();
  if (busy) { if (agentRunning) fetch('/api/agent/stop', { method: 'POST' }); return; }
  if (!text) return;
  input.value = '';
  if (agentCfg.enabled || agentCfg.share) await runAgentTurn(text);
  else await runTurn('/api/chat', { message: text }, text);
}

// What each tool looks like in the thread.
const TOOL_LABEL = {
  open_website: a => `Opening ${a.url}`,
  search_web: a => `Searching the web for \u201c${a.query}\u201d`,
  play_youtube: a => `Playing \u201c${a.query}\u201d on YouTube`,
  open_app: a => `Opening ${a.name}`,
  look_at_screen: () => 'Looking at your screen',
  mouse_click: a => `Clicking at ${a.x}, ${a.y}`,
  mouse_move: () => 'Moving the mouse',
  scroll: a => `Scrolling ${a.amount < 0 ? 'down' : 'up'}`,
  type_text: a => `Typing \u201c${String(a.text || '').slice(0, 60)}\u201d`,
  press_keys: a => `Pressing ${a.keys}`,
  run_command: () => 'Asking to run a command',
};

let agentRunning = false;
function approvalCard(ev) {
  const card = document.createElement('div');
  card.className = 'msg approval enter';
  card.innerHTML = '<p>MISORA wants to run this command:</p><code></code><small></small><div class="row"><button type="button" class="pill danger-solid">Run it</button><button type="button" class="pill">Don\u2019t run</button></div>';
  card.querySelector('code').textContent = ev.command;
  card.querySelector('small').textContent = ev.reason || '';
  const [yes, no] = card.querySelectorAll('button');
  const answer = ok => {
    yes.disabled = no.disabled = true;
    card.classList.add(ok ? 'yes' : 'no');
    card.querySelector('p').textContent = ok ? 'You approved this command:' : 'You declined this command:';
    fetch('/api/agent/approve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: ev.id, ok }) });
  };
  yes.addEventListener('click', () => answer(true));
  no.addEventListener('click', () => answer(false));
  card.dataset.id = ev.id;
  return card;
}

/** A turn where MISORA can use tools on this PC and/or see the screen. */
async function runAgentTurn(userText) {
  speaker.stop();
  setBusy(true);
  agentRunning = true;
  send.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor"/></svg>';
  send.setAttribute('aria-label', 'Stop');
  send.title = 'Stop';
  send.classList.add('stop');
  resize();
  markActive();
  addMessage('user', userText);
  const thinking = addMessage('assistant', '');
  thinking.innerHTML = '<span class="typing" aria-label="MISORA is thinking"><span></span><span></span><span></span></span>';
  setStatus(agentCfg.share ? 'Looking' : 'Thinking');
  window.misoraOrb?.setThinking(true);
  const actions = new Map();
  let finalText = '', failed = '';
  try {
    const r = await fetch('/api/agent', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: userText, share_screen: !!agentCfg.share, tools: !!agentCfg.enabled }),
    });
    if (!r.ok || !r.body) throw new Error('server answered ' + r.status);
    const reader = r.body.getReader(), dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const ev = JSON.parse(line);
        if (ev.type === 'tool') {
          const key = ev.name + JSON.stringify(ev.args);
          let el = actions.get(key);
          if (!el) {
            el = document.createElement('div');
            el.className = 'msg action enter';
            el.textContent = (TOOL_LABEL[ev.name] || (() => ev.name))(ev.args || {});
            thread.insertBefore(el, thinking);
            actions.set(key, el);
            window.misoraOrb?.pulse(0.4);
            scrollToEnd();
          }
          if (ev.state === 'done') { el.classList.add('done'); if (/^Failed|Couldn't|did not approve/.test(ev.result || '')) { el.classList.add('fail'); el.title = ev.result; } }
        } else if (ev.type === 'approve') {
          thread.insertBefore(approvalCard(ev), thinking);
          setStatus('Waiting for you');
          scrollToEnd();
        } else if (ev.type === 'approved') {
          const card = thread.querySelector(`.approval[data-id="${ev.id}"]`);
          if (card && !card.classList.contains('yes') && !card.classList.contains('no')) {
            card.classList.add(ev.ok ? 'yes' : 'no');
            card.querySelectorAll('button').forEach(b => { b.disabled = true; });
          }
          setStatus('Working');
        } else if (ev.type === 'text') {
          finalText = ev.text;
        } else if (ev.type === 'error') {
          failed = ev.text;
        }
      }
    }
    if (failed) throw new Error(failed);
    thinking.textContent = finalText || 'Done.';
    window.misoraOrb?.setThinking(false);
    speaker.feed(thinking.textContent); speaker.finish();
  } catch (err) {
    thinking.remove();
    speaker.stop();
    addMessage('error', 'MISORA could not finish that: ' + err.message);
  } finally {
    agentRunning = false;
    send.title = '';
    send.classList.remove('stop');
    window.misoraOrb?.setThinking(false);
    setBusy(false);
    setStatus(speaker.playing ? 'Speaking' : '');
    markActive();
    scrollToEnd();
  }
}

/** Stream one reply into the thread. userText is null for a proactive turn (she speaks first). */
async function runTurn(url, payload, userText) {
  speaker.stop();
  setBusy(true);
  markActive();
  if (userText) addMessage('user', userText);

  const out = addMessage('assistant', '');
  out.innerHTML = '<span class="typing" aria-label="MISORA is thinking"><span></span><span></span><span></span></span>';
  setStatus('Thinking');
  window.misoraOrb?.setThinking(true);

  let acc = '';
  let firstAt = 0;
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!r.ok || !r.body) throw new Error('server answered ' + r.status);
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const piece = dec.decode(value, { stream: true });
      if (!piece) continue;
      if (!acc) {
        firstAt = performance.now();
        out.classList.add('streaming');
        setStatus('Speaking');
        window.misoraOrb?.setThinking(false);
      }
      acc += piece;
      speaker.feed(piece);
      out.textContent = acc;
      window.misoraOrb?.pulse(Math.min(0.5, 0.08 + piece.length / 80));
      scrollToEnd();
    }
    if (!acc) throw new Error('the model sent an empty reply');
    speaker.finish();
    window.dispatchEvent(new CustomEvent('misora-reply-stats', { detail: { chars: acc.length, ms: performance.now() - firstAt } }));
    if (acc.includes('\n[error:')) out.classList.add('error');
  } catch (err) {
    out.remove();
    speaker.stop();
    addMessage('error', 'MISORA could not reply: ' + err.message + '. Check that the model is running (run-misora.ps1), then try again.');
  } finally {
    out.classList.remove('streaming');
    window.misoraOrb?.setThinking(false);
    setBusy(false);
    setStatus(speaker.playing ? 'Speaking' : '');
    markActive();
    if (userText) input.focus();
  }
}

// ---------- proactive chat: MISORA speaks first after a quiet spell ----------
const PROACTIVE_KEY = 'misora.proactive';
const proactive = { enabled: false, minutes: 15 };
try { Object.assign(proactive, JSON.parse(localStorage.getItem(PROACTIVE_KEY) || '{}')); } catch (_) {}
let lastActive = Date.now();
let proactiveSpoke = false; // at most one check-in per quiet spell
function markActive() { lastActive = Date.now(); proactiveSpoke = false; }
['pointerdown', 'keydown'].forEach(ev => document.addEventListener(ev, markActive, { passive: true }));
setInterval(() => {
  if (!proactive.enabled || proactiveSpoke || busy || speaker.playing || recorder?.active) return;
  if (document.hidden || document.body.dataset.wake === 'listening' || document.body.dataset.wake === 'thinking') return;
  const idle = (Date.now() - lastActive) / 60000;
  if (idle < proactive.minutes) return;
  proactiveSpoke = true;
  const spokeAt = Date.now();
  runTurn('/api/proactive', { idle_minutes: Math.round(idle) }, null).then(() => { lastActive = spokeAt; proactiveSpoke = true; });
}, 20000);
window.misoraProactive = {
  get: () => ({ ...proactive }),
  set(patch) {
    Object.assign(proactive, patch);
    try { localStorage.setItem(PROACTIVE_KEY, JSON.stringify(proactive)); } catch (_) {}
    markActive();
  },
  now: () => (busy ? Promise.resolve() : runTurn('/api/proactive', { idle_minutes: Math.max(1, Math.round((Date.now() - lastActive) / 60000)) }, null)),
};

form.addEventListener('submit', e => { e.preventDefault(); submit(); });
input.addEventListener('input', resize);
input.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
});



fetch('/api/history').then(r => r.json()).then(rows => {
  if (!rows.length) return showEmpty();
  rows.forEach(m => addMessage(m.role, m.content, false));
  log.style.scrollBehavior = 'auto';
  scrollToEnd();
  log.style.scrollBehavior = '';
}).catch(showEmpty);

resize();

// ---------- voice controls ----------
const micBtn = document.getElementById('mic');
const voiceRoot = document.getElementById('voice-menu');
const voiceBtn = voiceRoot.querySelector('.trigger');
const voiceList = voiceRoot.querySelector('[role="menu"]');
let recorder = null;
let micBusy = false;

async function toggleMic() {
  if (recorder?.active) {
    if (micBusy) return;
    micBusy = true;
    micBtn.classList.remove('rec');
    micBtn.setAttribute('aria-label', 'Talk to MISORA');
    setStatus('Listening');
    const peak = recorder.peak;
    const wav = await recorder.stop();
    recorder = null;
    micBusy = false;
    try {
      const r = await fetch('/api/stt', { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wav });
      const data = await r.json();
      setStatus('');
      if (data.text) { input.value = data.text; resize(); submit(); }
      else if (data.error) addMessage('error', data.error);
      else if (peak < 0.01) flashStatus('Your microphone is sending almost no sound. Pick another one in Settings > Voice', 8000);
      else flashStatus("Didn't catch that. Try again a little closer to the mic", 5000);
    } catch (err) {
      setStatus('');
      addMessage('error', 'Could not reach speech recognition: ' + err.message);
    }
    return;
  }
  speaker.stop();
  recorder = new Recorder({
    onLevel: l => { window.misoraOrb?.setLevel(l * 0.7); window.misoraHud?.setLevel(l, 'in'); },
    onEnd: () => { if (recorder?.active) toggleMic(); },   // you stopped talking: send it
  });
  try {
    await recorder.start();
    micBtn.classList.add('rec');
    micBtn.setAttribute('aria-label', 'Stop and send');
    setStatus('Listening');
  } catch (err) {
    recorder = null;
    addMessage('error', 'Microphone unavailable: ' + err.message + '. Allow microphone access for this page, then try again.');
  }
}
micBtn.addEventListener('click', toggleMic);
document.addEventListener('keydown', e => {
  if (e.ctrlKey && e.code === 'Space') { e.preventDefault(); toggleMic(); }
  if (e.key === 'Escape' && speaker.playing) speaker.stop();
});
window.misoraToggleMic = toggleMic;
window.misoraSend = text => { input.value = text; resize(); submit(); };

// ---------- wake word: say "MISORA" ----------
const wake = new WakeListener({
  isBusy: () => busy || speaker.playing || !!recorder?.active,
  onWake: () => {
    unlockAudio();
    speaker.stop();
    chime();
    window.misoraOrb?.pulse(0.9);
  },
  onState: state => {
    document.body.dataset.wake = state;
    if (state === 'listening') setStatus('Listening');
    else if (state === 'thinking') setStatus('Thinking');
    else if (!busy && !speaker.playing) setStatus('');
  },
  onLevel: l => { window.misoraOrb?.setLevel(l * 0.7); window.misoraHud?.setLevel(l, 'in'); },
  onCommand: text => window.misoraSend(text),
  onMissed: () => flashStatus("Didn't catch that. Say \u201cMISORA\u201d and try again", 4000),
});
async function setWake(on) {
  try {
    if (on) await wake.start(); else wake.stop();
    voiceSettings.wake = on;
  } catch (err) {
    voiceSettings.wake = false;
    addMessage('error', 'Wake word needs the microphone: ' + err.message + '. Allow microphone access for this page, then turn it on again.');
  }
  voiceSettings.save();
}

function renderVoiceMenu() {
  voiceList.innerHTML = '';
  const row = document.createElement('button');
  row.type = 'button';
  row.className = 'toggle-row';
  row.setAttribute('role', 'menuitemcheckbox');
  row.setAttribute('aria-checked', String(voiceSettings.enabled));
  row.innerHTML = '<span>Speak replies</span><i class="sw" aria-hidden="true"></i>';
  row.addEventListener('click', () => {
    voiceSettings.enabled = !voiceSettings.enabled;
    if (!voiceSettings.enabled) speaker.stop();
    voiceSettings.save(); renderVoiceMenu(); syncVoiceButton();
  });
  voiceList.appendChild(row);
  const wakeRow = document.createElement('button');
  wakeRow.type = 'button';
  wakeRow.className = 'toggle-row';
  wakeRow.setAttribute('role', 'menuitemcheckbox');
  wakeRow.setAttribute('aria-checked', String(voiceSettings.wake));
  wakeRow.innerHTML = '<span>Wake word: say \u201cMISORA\u201d</span><i class="sw" aria-hidden="true"></i>';
  wakeRow.addEventListener('click', async () => { await setWake(!voiceSettings.wake); renderVoiceMenu(); });
  voiceList.appendChild(wakeRow);
  for (const v of voiceSettings.voices) {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'menuitemradio');
    b.setAttribute('aria-checked', String(v.id === voiceSettings.voice));
    b.innerHTML = '<span></span><small></small>';
    b.querySelector('span').textContent = v.name;
    b.querySelector('small').textContent = v.kind === 'female' ? 'British, female' : 'British, male';
    b.addEventListener('click', () => {
      voiceSettings.voice = v.id; voiceSettings.enabled = true; voiceSettings.save();
      renderVoiceMenu(); syncVoiceButton();
      speaker.stop(); speaker.feed('Hello, I am MISORA. '); speaker.finish();
    });
    voiceList.appendChild(b);
  }
}
function syncVoiceButton() {
  voiceBtn.classList.toggle('off', !voiceSettings.enabled);
  voiceBtn.setAttribute('aria-label', voiceSettings.enabled ? 'Voice settings (speaking on)' : 'Voice settings (speaking off)');
}
voiceBtn.addEventListener('click', () => {
  const open = !voiceRoot.classList.contains('open');
  if (open) renderVoiceMenu();
  voiceRoot.classList.toggle('open', open);
  voiceBtn.setAttribute('aria-expanded', String(open));
});
document.addEventListener('pointerdown', e => {
  if (!voiceRoot.contains(e.target)) { voiceRoot.classList.remove('open'); voiceBtn.setAttribute('aria-expanded', 'false'); }
});

// Used by the settings panel.
window.misoraVoice = {
  settings: voiceSettings,
  setWake,
  micChanged() { if (voiceSettings.wake) { wake.stop(); setWake(true); } },
  preview() { speaker.stop(); speaker.feed('Hello, I am MISORA. How can I help?'); speaker.finish(); },
  stop() { speaker.stop(); },
  changed() { syncVoiceButton(); if (!voiceSettings.enabled) speaker.stop(); },
};
window.misoraClearThread = () => { thread.innerHTML = ''; showEmpty(); };

fetch('/api/voice').then(r => r.json()).then(info => {
  voiceSettings.voices = info.voices || [];
  voiceSettings.available = !!info.tts;
  voiceSettings.enabled = info.speak_replies;
  voiceSettings.voice = info.voice;
  voiceSettings.load();
  voiceRoot.hidden = !info.tts;
  syncVoiceButton();
  if (voiceSettings.wake) setWake(true);
}).catch(() => { voiceRoot.hidden = true; });

// First run of the desktop app: show the model download in the status chip.
async function watchLocalModel() {
  try {
    const { local } = await (await fetch('/api/health')).json();
    if (local?.state === 'downloading') {
      const gb = n => (n / 1e9).toFixed(1);
      setStatus(local.total ? `Downloading the local model: ${gb(local.done)} of ${gb(local.total)} GB` : 'Downloading the local model');
    } else if (local?.state === 'starting') setStatus('Starting the local model');
    else if (local?.state === 'error') { setStatus(''); addMessage('error', local.error); return; }
    else { if (!busy && !speaker.playing) setStatus(''); if (local?.state === 'ready' || local?.state === 'idle') return; }
  } catch (_) {}
  setTimeout(watchLocalModel, 1500);
}
watchLocalModel();

