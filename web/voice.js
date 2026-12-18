// MISORA voice in the browser: speaks replies sentence by sentence while they stream
// (Kokoro voice from /api/tts), drives the orb and HUD meter from the
// real audio level, and records the mic as 16 kHz WAV for /api/stt.

const SETTINGS_KEY = 'misora.voice';
let ctx = null;

function audioCtx() {
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

/** Browsers only allow sound after the user has interacted with the page once. */
export function unlockAudio() { try { audioCtx(); } catch (_) {} }
['pointerdown', 'keydown', 'touchstart'].forEach(ev => document.addEventListener(ev, unlockAudio, { passive: true }));
const sleep = ms => new Promise(r => setTimeout(r, ms));

function rms(analyser, buf) {
  analyser.getFloatTimeDomainData(buf);
  let s = 0;
  for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
  return Math.sqrt(s / buf.length);
}

export const voiceSettings = {
  enabled: true, voice: null, voices: [], available: false, wake: false, speed: 1.0,
  load() { try { Object.assign(this, JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')); } catch (_) {} },
  save() { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify({ enabled: this.enabled, voice: this.voice, wake: this.wake, speed: this.speed })); } catch (_) {} },
};

/** Speaks text as it streams in. feed() chunks, finish() at the end, stop() to cut it off. */
export class Speaker {
  constructor({ onLevel, onState, onBlocked } = {}) {
    this.onLevel = onLevel || (() => {});
    this.onState = onState || (() => {});
    this.onBlocked = onBlocked || (() => {});
    this.pending = '';
    this.queue = [];       // Promise<AudioBuffer|null> in order
    this.playing = false;
    this.generation = 0;
    this.source = null;
  }

  feed(chunk) {
    if (!voiceSettings.enabled || !voiceSettings.available) return;
    this.pending += chunk;
    // Cut at sentence ends once there is enough to sound natural.
    const re = /([^.!?\n]{12,}?[.!?]+["')\]]?)(\s+|$)|([^\n]{12,}?)\n+/g;
    let m, last = 0;
    while ((m = re.exec(this.pending))) {
      if (m.index + m[0].length === this.pending.length && !/\s$/.test(m[0])) break; // may still be growing
      this._enqueue((m[1] || m[3]).trim());
      last = m.index + m[0].length;
    }
    if (last) this.pending = this.pending.slice(last);
  }

  finish() {
    if (this.pending.trim()) this._enqueue(this.pending.trim());
    this.pending = '';
  }

  stop() {
    this.generation++;
    this.queue = [];
    this.pending = '';
    try { this.source?.stop(); } catch (_) {}
    this._end();
  }

  _enqueue(text) {
    if (!/[a-z0-9]/i.test(text.replace(/\([^)]*\)|\*[^*]*\*/g, ''))) return;
    const gen = this.generation;
    const job = fetch('/api/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, voice: voiceSettings.voice, speed: voiceSettings.speed }),
    }).then(r => (r.ok ? r.arrayBuffer() : null))
      .then(buf => (buf && buf.byteLength > 44 && gen === this.generation ? audioCtx().decodeAudioData(buf) : null))
      .catch(() => null);
    this.queue.push(job);
    if (!this.playing) this._next(gen);
  }

  async _next(gen) {
    if (gen !== this.generation) return;
    const job = this.queue.shift();
    if (!job) return this._end();
    this.playing = true;
    this.onState('speaking');
    const buffer = await job;
    if (gen !== this.generation) return;
    if (!buffer) return this._next(gen);
    const ac = audioCtx();
    if (ac.state !== 'running') {
      await Promise.race([ac.resume().catch(() => {}), sleep(500)]);
      if (gen !== this.generation) return;
      // Still blocked (no click on the page yet): don't hang in "speaking" forever.
      if (ac.state !== 'running') { this.onBlocked(); this.stop(); return; }
    }
    const src = ac.createBufferSource();
    const analyser = ac.createAnalyser();
    analyser.fftSize = 1024;
    src.buffer = buffer;
    src.connect(analyser).connect(ac.destination);
    this.source = src;
    this.analyser = analyser;
    const data = new Float32Array(analyser.fftSize);
    const tick = () => {
      if (this.source !== src) return;
      this.onLevel(Math.min(1, rms(analyser, data) * 5));
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    let done = false;
    const next = () => { if (done) return; done = true; clearTimeout(guard); if (this.source === src) { this.source = null; this._next(gen); } };
    // Watchdog: if 'ended' never fires (device change, sleep), move on anyway.
    const guard = setTimeout(next, buffer.duration * 1000 + 1500);
    src.onended = next;
    src.start();
  }

  _end() {
    this.playing = false;
    this.source = null;
    this.onLevel(0);
    this.onState('idle');
  }
}

/** Which microphone to use (saved in this browser). Empty = the system default. */
export const micSettings = {
  deviceId: '',
  load() { try { this.deviceId = localStorage.getItem('misora.mic') || ''; } catch (_) {} return this; },
  save(id) { this.deviceId = id || ''; try { localStorage.setItem('misora.mic', this.deviceId); } catch (_) {} },
}.load();

export function micConstraints() {
  const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 };
  if (micSettings.deviceId) audio.deviceId = { exact: micSettings.deviceId };
  return { audio };
}

/** Open the chosen mic; if it has been unplugged, fall back to the default one. */
export async function openMic() {
  try { return await navigator.mediaDevices.getUserMedia(micConstraints()); }
  catch (err) {
    if (!micSettings.deviceId || err.name !== 'OverconstrainedError') throw err;
    micSettings.save('');
    return navigator.mediaDevices.getUserMedia(micConstraints());
  }
}

const WORKLET = `
class Tap extends AudioWorkletProcessor {
  process(inputs) { const ch = inputs[0][0]; if (ch) this.port.postMessage(ch.slice(0)); return true; }
}
registerProcessor('misora-tap', Tap);`;

/**
 * Records the microphone as 16 kHz mono PCM and reports the live level for meters.
 * onEnd fires once you stop talking (about 1 s of quiet after speech), or after 8 s
 * with no speech, or at 30 s, so a voice command goes through without a second click.
 */
export class Recorder {
  constructor({ onLevel, onEnd } = {}) {
    this.onLevel = onLevel || (() => {});
    this.onEnd = onEnd || null;
    this.active = false;
  }

  // Frames are 128 samples, 8 ms each at 16 kHz.
  _endpoint(level) {
    if (!this.onEnd || this.ended) return;
    const f = ++this.frames;
    if (f <= 25) { this.floor = Math.max(this.floor, level); return; }   // first 0.2 s: room noise
    const threshold = Math.max(0.004, this.floor * 2.5);
    if (level > threshold) { this.loud++; this.quiet = 0; if (this.loud >= 6) this.heard = true; }
    else { this.quiet++; if (!this.heard) this.loud = 0; }
    const done = (this.heard && this.quiet >= 125) || (!this.heard && f >= 1000) || f >= 3750;
    if (done) { this.ended = true; this.onEnd(this.heard); }
  }

  async start() {
    this.stream = await openMic();
    this.ac = new AudioContext({ sampleRate: 16000 });
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
    await this.ac.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);
    const src = this.ac.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ac, 'misora-tap');
    this.chunks = [];
    this.frames = this.loud = this.quiet = this.floor = this.peak = 0;
    this.heard = this.ended = false;
    this.node.port.onmessage = e => {
      if (!this.active) return;
      const c = e.data;
      this.chunks.push(c);
      let s = 0;
      for (let i = 0; i < c.length; i++) { s += c[i] * c[i]; const a = Math.abs(c[i]); if (a > this.peak) this.peak = a; }
      const level = Math.sqrt(s / c.length);
      this.onLevel(Math.min(1, level * 8));
      this._endpoint(level);
    };
    src.connect(this.node);
    this.active = true;
  }

  /** Stop and return a 16-bit WAV Blob. */
  async stop() {
    this.active = false;
    this.onLevel(0);
    this.stream?.getTracks().forEach(t => t.stop());
    await this.ac?.close();
    const n = this.chunks.reduce((a, c) => a + c.length, 0);
    const pcm = new Int16Array(n);
    let o = 0;
    for (const c of this.chunks) for (let i = 0; i < c.length; i++) pcm[o++] = Math.max(-1, Math.min(1, c[i])) * 32767;
    return wavBlob(pcm, 16000);
  }
}

function wavBlob(pcm, rate) {
  const b = new DataView(new ArrayBuffer(44));
  const w = (off, s) => [...s].forEach((ch, i) => b.setUint8(off + i, ch.charCodeAt(0)));
  w(0, 'RIFF'); b.setUint32(4, 36 + pcm.byteLength, true); w(8, 'WAVE');
  w(12, 'fmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
  b.setUint32(24, rate, true); b.setUint32(28, rate * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true);
  w(36, 'data'); b.setUint32(40, pcm.byteLength, true);
  return new Blob([b, pcm.buffer], { type: 'audio/wav' });
}
