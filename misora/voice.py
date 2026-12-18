"""MISORA voice: British text-to-speech (Kokoro) and speech-to-text (faster-whisper), CPU only.

Both models load on first use and run in a worker thread, so the GPU stays free for the LLM.
Model files live in voice/models/ (git-ignored). Settings: "voice" in llm/config.json.
"""
from __future__ import annotations

import io
import os
import re
import threading
import wave
from pathlib import Path

os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("HF_HOME", str(Path(__file__).resolve().parent.parent / ".cache" / "hf"))

BRITISH_VOICES = {
    "bf_alice": "Alice", "bf_emma": "Emma", "bf_isabella": "Isabella", "bf_lily": "Lily",
    "bm_daniel": "Daniel", "bm_fable": "Fable", "bm_george": "George", "bm_lewis": "Lewis",
}
ALL_VOICES = BRITISH_VOICES

_STAGE = re.compile(r"\([^()]{0,80}\)|\*[^*]{0,80}\*")
_MARKDOWN = re.compile(r"[`#>_~]|\[(.*?)\]\(.*?\)")
_EMOJI = re.compile("[\U0001F300-\U0001FAFF☀-➿️]")


def clean_for_speech(text: str) -> str:
    """Drop stage directions like (waves), markdown symbols and emoji before speaking."""
    text = _STAGE.sub(" ", text)
    text = _MARKDOWN.sub(lambda m: m.group(1) or " ", text)
    text = _EMOJI.sub(" ", text)
    return re.sub(r"\s+", " ", text).strip()


class Voice:
    def __init__(self, root: Path, settings: dict):
        self.models = root / "voice" / "models"
        self.settings = settings
        self.threads = int(settings.get("cpu_threads", 4))
        self._tts = None
        self._stt = None
        self._tts_lock = threading.Lock()
        self._stt_lock = threading.Lock()

    # ---------- speaking ----------
    def tts_available(self) -> bool:
        return (self.models / "kokoro-v1.0.int8.onnx").is_file() and (self.models / "voices-v1.0.bin").is_file()

    def _load_tts(self):
        if self._tts is None:
            import onnxruntime as rt
            from kokoro_onnx import Kokoro
            opts = rt.SessionOptions()
            opts.intra_op_num_threads = self.threads
            session = rt.InferenceSession(str(self.models / "kokoro-v1.0.int8.onnx"), sess_options=opts,
                                          providers=["CPUExecutionProvider"])
            self._tts = Kokoro.from_session(session, str(self.models / "voices-v1.0.bin"))
        return self._tts

    def speak(self, text: str, voice: str | None = None, speed: float | None = None) -> bytes:
        """Return a 16-bit mono WAV of `text` in a British voice."""
        text = clean_for_speech(text)
        if not text:
            return b""
        voice = voice if voice in ALL_VOICES else self.settings.get("tts_voice", "bf_emma")
        speed = max(0.5, min(2.0, float(speed or self.settings.get("tts_speed", 1.0))))
        with self._tts_lock:
            tts = self._load_tts()
            samples, rate = tts.create(text, voice=voice, speed=speed, lang="en-gb")
        import numpy as np
        pcm = (np.clip(samples, -1.0, 1.0) * 32767).astype("<i2").tobytes()
        buf = io.BytesIO()
        with wave.open(buf, "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(rate)
            w.writeframes(pcm)
        return buf.getvalue()

    # ---------- listening ----------
    def _load_stt(self):
        if self._stt is None:
            from faster_whisper import WhisperModel
            self._stt = WhisperModel(self.settings.get("stt_model", "base.en"), device="cpu",
                                     compute_type="int8", cpu_threads=self.threads,
                                     download_root=str(self.models / "whisper"))
        return self._stt

    @staticmethod
    def _wav_to_float(audio: bytes):
        """16-bit PCM WAV -> mono float32 at 16 kHz (what Whisper expects). No ffmpeg/PyAV needed."""
        import numpy as np
        with wave.open(io.BytesIO(audio), "rb") as w:
            rate, channels, width = w.getframerate(), w.getnchannels(), w.getsampwidth()
            frames = w.readframes(w.getnframes())
        if width != 2:
            raise ValueError("expected 16-bit PCM WAV")
        x = np.frombuffer(frames, dtype="<i2").astype(np.float32) / 32768.0
        if channels > 1:
            x = x.reshape(-1, channels).mean(axis=1)
        if rate != 16000 and len(x):
            n = int(round(len(x) * 16000 / rate))
            x = np.interp(np.linspace(0, len(x) - 1, n), np.arange(len(x)), x).astype(np.float32)
        return x

    def transcribe(self, audio: bytes, prompt: str | None = None) -> str:
        """Speech to text from a 16-bit PCM WAV clip. `prompt` nudges spelling (e.g. the name MISORA)."""
        if not audio:
            return ""
        import numpy as np
        samples = self._wav_to_float(audio)
        if len(samples) < 1600:  # under 0.1 s
            return ""
        # Quiet microphones: bring the peak up to a normal level before recognition.
        peak = float(np.max(np.abs(samples))) if len(samples) else 0.0
        if 0.002 < peak < 0.5:
            samples = (samples * min(0.9 / peak, 80.0)).astype(np.float32)

        def run(vad: bool) -> str:
            segments, _info = self._load_stt().transcribe(
                samples, language="en", beam_size=1, vad_filter=vad,
                initial_prompt=prompt or "Misora is my assistant.", hotwords="Misora")
            return " ".join(s.text.strip() for s in segments).strip()

        with self._stt_lock:
            text = run(True)
            # The voice-activity filter can drop soft speech entirely: try once without it.
            if not text and peak > 0.003:
                text = run(False)
        # Whisper's usual hallucinations on silence.
        if text.lower().strip(" .!") in {"you", "thank you", "thanks for watching", "bye"} and peak < 0.02:
            text = ""
        print(f"[MISORA stt] peak={peak:.3f} heard={text!r}", flush=True)
        return text
