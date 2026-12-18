"""Collect licence texts for everything bundled in MISORA.exe.

Writes <app>/THIRD-PARTY-NOTICES.txt (a summary) and <app>/licenses/ (the full texts):
licence files shipped with each installed Python package, plus the texts kept in
packaging/third_party/ for components that do not ship one.

Usage: python packaging/notices.py dist/MISORA
"""
from __future__ import annotations

import shutil
import sys
from importlib import metadata
from pathlib import Path

HERE = Path(__file__).resolve().parent
BUILD_ONLY = {"pip", "setuptools", "wheel", "packaging", "pyinstaller", "pyinstaller-hooks-contrib",
              "altgraph", "pefile", "pywin32-ctypes"}

# Components that are not Python packages, or whose package has no licence file.
EXTRA = [
    ("llama.cpp", "MIT", "https://github.com/ggml-org/llama.cpp", "llama.cpp-LICENSE.txt"),
    ("espeak-ng (speech front end used by the voice)", "GPL-3.0-or-later",
     "https://github.com/espeak-ng/espeak-ng", "espeak-ng-COPYING.txt"),
    ("espeakng-loader", "MIT", "https://github.com/thewh1teagle/espeakng-loader", "espeakng-loader-LICENSE.txt"),
    ("MouseInfo", "GPL-3.0-or-later", "https://github.com/asweigart/mouseinfo", "MouseInfo-LICENSE.txt"),
    ("PyGetWindow", "BSD-3-Clause", "https://github.com/asweigart/PyGetWindow", "PyGetWindow-LICENSE.txt"),
    ("CTranslate2", "MIT", "https://github.com/OpenNMT/CTranslate2", "CTranslate2-LICENSE.txt"),
    ("tokenizers", "Apache-2.0", "https://github.com/huggingface/tokenizers", "tokenizers-LICENSE.txt"),
    ("Kokoro-82M voice model", "Apache-2.0", "https://huggingface.co/hexgrad/Kokoro-82M", None),
    ("faster-whisper base.en model", "MIT", "https://huggingface.co/Systran/faster-whisper-base.en", None),
    ("NVIDIA CUDA runtime libraries (cudart, cuBLAS)", "NVIDIA CUDA Toolkit EULA, redistributable files",
     "https://docs.nvidia.com/cuda/eula/", None),
    ("three.js", "MIT", "https://github.com/mrdoob/three.js", None),
    ("Instrument Serif font", "SIL OFL 1.1", "https://github.com/Instrument/instrument-serif", None),
]


def licence_of(dist: metadata.Distribution) -> str:
    md = dist.metadata
    expr = md.get("License-Expression")
    if expr:
        return expr
    text = (md.get("License") or "").strip()
    if text and "\n" not in text and len(text) < 60:
        return text
    classifiers = [c.split("::")[-1].strip() for c in (md.get_all("Classifier") or []) if c.startswith("License ::")]
    return ", ".join(classifiers) or "see licence file"


def main(app: Path) -> None:
    out = app / "licenses"
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    lines = [
        "MISORA is released under the MIT License (LICENSE).",
        "",
        "MISORA.exe bundles the third-party components below. Each keeps its own licence;",
        "full texts are in the licenses folder. GPL-licensed components (espeak-ng, phonemizer,",
        "MouseInfo) are unmodified, and their source code is available at the links given.",
        "",
    ]
    for name, lic, url, text in EXTRA:
        lines.append(f"{name}\n  Licence: {lic}\n  Source: {url}\n")
        if text:
            shutil.copy(HERE / "third_party" / text, out / text)

    for dist in sorted(metadata.distributions(), key=lambda d: d.metadata["Name"].lower()):
        name = dist.metadata["Name"]
        if name.lower() in BUILD_ONLY:
            continue
        url = dist.metadata.get("Home-page") or next(
            (u.split(",", 1)[-1].strip() for u in (dist.metadata.get_all("Project-URL") or [])), "")
        lines.append(f"{name} {dist.version}\n  Licence: {licence_of(dist)}\n  Source: {url or 'https://pypi.org/project/' + name}\n")
        for f in dist.files or []:
            if any(k in f.name.upper() for k in ("LICEN", "COPYING", "NOTICE")):
                src = Path(dist.locate_file(f))
                if src.is_file():
                    dest = out / name / f.name
                    dest.parent.mkdir(exist_ok=True)
                    shutil.copy(src, dest)

    (app / "THIRD-PARTY-NOTICES.txt").write_text("\n".join(lines), encoding="utf-8")
    print(f"Wrote {app / 'THIRD-PARTY-NOTICES.txt'} and {sum(1 for _ in out.rglob('*') if _.is_file())} licence files")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
