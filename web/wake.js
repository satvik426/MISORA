// MISORA wake word: say "MISORA" to wake her. Everything stays on this PC:
// the browser listens for short bursts of speech (simple energy detection), each burst is
// transcribed by the local Whisper model, and a match on her name wakes her up.
// "Misora, what's the time?" in one go is answered straight away; a bare "Misora"
// plays a chime and listens for the request.
import { openMic } from '/web/voice.js';

const WAKE = /\b(mi|me|my|mee)[\s-]?(s|z|ss)?(o|oh|au|aw)r+(a|ah|er|uh)\b|\bmisora\b|\bmisaura\b|\bmissora\b|\bmizora\b|\bmysora\b/i;
const WORKLET = `
class Tap extends AudioWorkletProcessor {
  process(inputs) { const ch = inputs[0][0]; if (ch) this.port.postMessage(ch.slice(0)); return true; }
}
registerProcessor('misora-wake-tap', Tap);`;

function wav16k(chunks) {
  const n = chunks.reduce((a, c) => a + c.length, 0);
  const pcm = new Int16Array(n);
  let o = 0;
  for (const c of chunks) for (let i = 0; i < c.length; i++) pcm[o++] = Math.max(-1, Math.min(1, c[i])) * 32767;
  const b = new DataView(new ArrayBuffer(44));
  const w = (off, s) => [...s].forEach((ch, i) => b.setUint8(off + i, ch.charCodeAt(0)));
  w(0, 'RIFF'); b.setUint32(4, 36 + pcm.byteLength, true); w(8, 'WAVE'); w(12, 'fmt ');
  b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
  b.setUint32(24, 16000, true); b.setUint32(28, 32000, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true);
  w(36, 'data'); b.setUint32(40, pcm.byteLength, true);
  return new Blob([b, pcm.buffer], { type: 'audio/wav' });
}

/** Removes the name (and a leading "hey") so only the request is left. */
export function stripWakeWord(text) {
  return text
    .replace(new RegExp(WAKE.source, 'gi'), ' ')
    .replace(/^\s*(hey|hi|ok|okay|hello)\b[\s,.!?]*/i, '')
    .replace(/^[\s,.!?-]+|[\s,]+$/g, '')
    .trim();
}
export const isWakeWord = text => WAKE.test(text);

export class WakeListener {
  /**
   * @param {object} hooks
   *   isBusy(): true while MISORA is replying or speaking (listening pauses)
   *   onWake(): she heard her name (chime, glow)
   *   onCommand(text): a request to send
   *   onState(state): 'idle' | 'heard' | 'listening' | 'thinking' | 'off'
   *   onLevel(level): live mic level for meters
   */
  constructor(hooks) {
    this.h = hooks;
    this.on = false;
    this.mode = 'wake';       // 'wake' = waiting for the name, 'command' = recording the request
  }

  async start() {
    if (this.on) return;
    this.stream = await openMic();
    this.ac = new AudioContext({ sampleRate: 16000 });
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
    await this.ac.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);
    const node = new AudioWorkletNode(this.ac, 'misora-wake-tap');
    this.ac.createMediaStreamSource(this.stream).connect(node);
    node.port.onmessage = e => this._frame(e.data);
    this.on = true;
    this.floor = 0.004;
    this._reset();
    this.h.onState?.('idle');
  }

  stop() {
    this.on = false;
    this.stream?.getTracks().forEach(t => t.stop());
    this.ac?.close().catch(() => {});
    this.stream = this.ac = null;
    clearTimeout(this.commandTimer);
    this.h.onState?.('off');
  }

  _reset() {
    this.speaking = false;
    this.loud = 0;
    this.quiet = 0;
    this.chunks = [];
    this.pre = [];          // a little audio from just before speech started
  }

  // Each frame is 128 samples (8 ms at 16 kHz).
  _frame(c) {
    if (!this.on || this.sending) return;
    if (this.h.isBusy?.()) { if (this.speaking) this._reset(); return; }
    let s = 0;
    for (let i = 0; i < c.length; i++) s += c[i] * c[i];
    const rms = Math.sqrt(s / c.length);
    if (this.mode === 'command') this.h.onLevel?.(Math.min(1, rms * 8));
    if (!this.speaking) this.floor = this.floor * 0.995 + Math.min(rms, 0.05) * 0.005;
    const threshold = Math.max(0.007, this.floor * 3.0);

    if (!this.speaking) {
      this.pre.push(c);
      if (this.pre.length > 30) this.pre.shift();           // ~240 ms
      this.loud = rms > threshold ? this.loud + 1 : 0;
      if (this.loud >= 4) { this.speaking = true; this.chunks = this.pre.slice(); this.pre = []; this.quiet = 0; clearTimeout(this.commandTimer); }
      return;
    }
    this.chunks.push(c);
    this.quiet = rms > threshold * 0.7 ? 0 : this.quiet + 1;
    const frames = this.chunks.length;
    const endSilence = this.mode === 'command' ? 110 : 75;  // ~0.9 s / 0.6 s
    const maxFrames = this.mode === 'command' ? 1900 : 500;  // ~15 s / 4 s
    if (this.quiet >= endSilence || frames >= maxFrames) {
      const chunks = this.chunks;
      this._reset();
      if (frames >= 45) this._send(chunks);                  // ignore clicks under ~0.35 s
    }
  }

  async _send(chunks) {
    this.sending = true;
    const mode = this.mode;
    if (mode === 'command') this.h.onState?.('thinking');
    let text = '';
    try {
      const r = await fetch('/api/stt', { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wav16k(chunks) });
      text = (await r.json()).text || '';
    } catch (_) {}
    this.sending = false;
    if (!this.on) return;

    if (mode === 'wake') {
      if (!isWakeWord(text)) return;
      const request = stripWakeWord(text);
      this.h.onWake?.();
      if (request.split(/\s+/).filter(Boolean).length >= 2) return this._done(request);
      this.mode = 'command';
      this.h.onState?.('listening');
      // Nothing said within 7 s: go back to waiting for the name.
      this.commandTimer = setTimeout(() => { if (this.mode === 'command' && !this.speaking) this._backToWake(); }, 7000);
      return;
    }
    const request = stripWakeWord(text);
    if (request) this._done(request); else { this.h.onMissed?.(); this._backToWake(); }
  }

  _done(request) {
    this.mode = 'wake';
    this.h.onLevel?.(0);
    this.h.onState?.('idle');
    this.h.onCommand?.(request);
  }

  _backToWake() {
    this.mode = 'wake';
    this.h.onLevel?.(0);
    this.h.onState?.('idle');
  }
}

/** Short two-note chime so you know she is listening (generated, no audio file). */
export function chime() {
  try {
    const ac = new AudioContext();
    const t = ac.currentTime;
    [[880, 0], [1318.5, 0.11]].forEach(([f, d]) => {
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0, t + d);
      g.gain.linearRampToValueAtTime(0.16, t + d + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t + d + 0.32);
      o.connect(g).connect(ac.destination);
      o.start(t + d); o.stop(t + d + 0.35);
    });
    setTimeout(() => ac.close(), 800);
  } catch (_) {}
}
