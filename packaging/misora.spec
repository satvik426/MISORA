# PyInstaller spec for MISORA.exe. Build: packaging\build.ps1
# Code is bundled here; the large folders (models, voices, web files) are copied
# next to it by build.ps1, because MISORA reads them from its own folder at run time.
from PyInstaller.utils.hooks import collect_all

datas, binaries, hiddenimports = [], [], []
for pkg in ("kokoro_onnx", "espeakng_loader", "phonemizer", "onnxruntime", "faster_whisper", "ctranslate2",
            "tokenizers", "av", "webview", "clr_loader", "pythonnet", "uvicorn", "pyautogui", "mss"):
    d, b, h = collect_all(pkg)
    datas += d; binaries += b; hiddenimports += h
hiddenimports += ["misora.server", "misora.overlay", "misora.agent", "misora.llm_runner",
                  "clr"]

a = Analysis(["launch.py"], pathex=[".."], binaries=binaries, datas=datas, hiddenimports=hiddenimports,
             excludes=["tkinter", "matplotlib", "IPython", "pytest"], noarchive=False)
pyz = PYZ(a.pure)
exe = EXE(pyz, a.scripts, [], exclude_binaries=True, name="MISORA", icon="misora.ico",
          console=False, upx=False)
coll = COLLECT(exe, a.binaries, a.datas, name="MISORA", upx=False)
