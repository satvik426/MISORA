# MISORA

A desktop assistant that runs on your own PC. Talk to it by typing or by voice, let it
remember past conversations, and ask it to open apps and websites or use the keyboard and
mouse for you. The language model, speech recognition and voice all run locally, so nothing
leaves your machine unless you choose a cloud model.

![MISORA](docs/screenshot.png)

## Features

- Local language model (Qwen3.5 4B through llama.cpp) on your GPU, or any OpenAI-compatible cloud API
- Voice in and out on the CPU: faster-whisper for speech recognition, Kokoro for the voice
- Wake word: say "Misora, ..." and it answers
- Long-term memory you can search, edit and clear
- Optional PC control: open apps, websites and YouTube, type, click and scroll, with approval
  for every terminal command
- Full-screen HUD with clock and CPU, RAM, GPU and VRAM gauges
- Desktop overlay that keeps the orb on top of other windows

## Download

Get `MISORA-windows-x64.zip` from the [latest release](../../releases/latest), unzip it
anywhere and run `MISORA.exe`. On first launch it downloads the local model (about 2.7 GB)
once; the progress shows under the orb. Windows may warn that the app is unrecognised
because it is not code-signed: choose "More info", then "Run anyway".

The release build needs an NVIDIA GPU with 4 GB of VRAM or more and a current driver.

## Run from source

### Requirements

- Windows 10 or 11
- Python 3.11 or newer
- An NVIDIA GPU with 4 GB of VRAM or more for the local model (tested on an RTX 3050 4 GB).
  Without one, use `.\setup.ps1 -Cpu`; replies will be slower.
- About 4 GB of disk space for the models

### Setup

```powershell
git clone https://github.com/satvik426/MISORA.git
cd MISORA
.\setup.ps1
```

`setup.ps1` creates the Python environment, then downloads llama.cpp, the default model
(Qwen3.5 4B, Q4_K_M) and the Kokoro voice into this folder. It also turns on the
pre-commit secret check described under Security.

### Run

```powershell
.\run-misora.ps1
```

This starts the local model, starts MISORA and opens http://127.0.0.1:8765/ in your browser.
Stop the model with `.\llm\stop-llm.ps1`.

Keyboard: `Ctrl+Space` to talk, `H` for the full-screen HUD, `,` for settings, `Esc` to stop
speech.

## Voice

Click the mic (or press `Ctrl+Space`) and speak. MISORA sends your words as soon as you stop
talking. Turn on "Wake word" in settings to start with "Misora, ..." instead.

Speech recognition is faster-whisper `base.en` and the voice is Kokoro-82M, both on the CPU
so the GPU stays free for the model. There are eight British voices to pick from.

## Using a cloud model instead

Any OpenAI-compatible API works.

1. Copy `llm\config.local.example.json` to `llm\config.local.json` and set `base_url` and
   `model`.
2. Copy `.env.example` to `.env` and set `MISORA_API_KEY`.

Both files are git-ignored. Switch between local and cloud under Settings > Assistant >
Brain. "Share my screen" needs a cloud model that accepts images.

## Controlling the PC

Off by default. Settings > Control this PC > "Let MISORA use this PC" lets it open apps,
websites and YouTube, type, press keys, click, scroll and look at the screen.

- Terminal commands are never run without your click on "Run it".
- The Stop button ends a task. Moving the mouse to the top-left corner of the screen also
  stops it.
- Text on web pages or on screen can try to give it instructions. It is told to ignore them,
  but watch what it does and only approve commands you understand.

## Desktop overlay

Settings > Control this PC > "Open on desktop" puts the orb in a small transparent window
that stays on top of other windows, even after you close the browser.

## Building MISORA.exe

```powershell
.\packaging\build.ps1
```

Builds `dist\MISORA\MISORA.exe` with PyInstaller and copies the model, llama.cpp, the voice
models and the web files next to it (about 4.5 GB). `-Release` leaves the model out and
zips the result for a GitHub release. Your `.env`, local config, persona and
chat history are not copied into the build.

## Security

- The server listens on 127.0.0.1 only.
- Each run creates a random session token. Only the page served by MISORA gets it, and every
  API call must carry it, so other websites open in your browser cannot use the API.
  Requests with a foreign `Host` or `Origin` header are refused as well.
- API keys are read from the environment or `.env` only and are never sent to the page.
- `DO_NOT_TRACK=1` is set, and there is no telemetry.
- The pre-commit hook in `.githooks` blocks commits that add `.env`, local config files or
  anything that looks like an API key.

## Your data

Chat history is stored in `data\misora.db`. Your own persona text goes in
`persona.local.md` (overrides `persona.md`). Both stay on your machine. Settings > Memory
lets you search, delete or clear what MISORA remembers.

## Licences

MISORA is released under the MIT License (see `LICENSE`).

Bundled in this repository: three.js (MIT, `static\libs\LICENSE-MIT.txt`) and Instrument
Serif (SIL OFL 1.1, `static\fonts\instrument-serif\OFL.txt`).

The release build also bundles llama.cpp (MIT), the Kokoro-82M voice (Apache 2.0),
faster-whisper (MIT) and the Python packages listed in `requirements.txt`. Some of these are
GPL-3.0: phonemizer and espeak-ng (the voice's text front end) and MouseInfo (used by
PyAutoGUI). They are included unmodified. Every component's licence is listed in
`THIRD-PARTY-NOTICES.txt` next to `MISORA.exe`, with full texts in its `licenses` folder;
`packaging\notices.py` generates both. The local model (Qwen3.5 4B) is downloaded from its
Hugging Face page, where its licence is published.

MISORA is provided as is, without warranty. PC control acts on your computer: only turn it
on if you understand what it can do.
