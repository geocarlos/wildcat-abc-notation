"""Render the offline sound bank (per-note MP3s in abcjs's soundfont layout) from a General MIDI SoundFont.

The app plays ABC with abcjs, which loads one sample per instrument and pitch from
``<url><instrument>-mp3/<Note>.mp3``. This tool renders those samples with tinysoundfont for the
instruments listed in ``src/wildcat_abc_notation/soundbank.py`` and encodes them with ffmpeg.

tinysoundfont has no wheel for the app's Python, so run it in a throwaway environment:

    uv run --no-project --python 3.12 --with tinysoundfont==0.3.7 --with numpy ^
        python tools/make_soundbank.py --soundfont path\\to\\GeneralUser-GS.sf2

build.ps1 does this when the bank is missing. Output: src/wildcat_abc_notation/assets/soundbank/
(not in git; about 25-35 MB).
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import shutil
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import tinysoundfont

ROOT = Path(__file__).resolve().parent.parent
PKG = ROOT / "src" / "wildcat_abc_notation"
DEFAULT_OUT = PKG / "assets" / "soundbank"

SR = 44100
VELOCITY = 100
HOLD_SUSTAIN = 4.5    # seconds a sustained note is held (abcjs cannot loop a sample: longer notes cut off)
MAX_DECAY = 4.0       # longest tail kept for plucked/struck instruments
TARGET_PEAK = 0.30    # peak of a mid-range note after normalisation (abcjs sums voices without a limiter)
SILENCE = 0.0015      # ~ -56 dBFS: trailing samples below this are trimmed
FADE_S = 0.03
BITRATE = "48k"


def _load_table():
    # Import soundbank.py by path: the package itself needs pywebview, which this env does not have.
    spec = importlib.util.spec_from_file_location("soundbank", PKG / "soundbank.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def render_note(synth, ch: int, key: int, hold: float, total: float) -> np.ndarray:
    synth.notes_off()
    synth.sounds_off()
    synth.noteon(ch, key, VELOCITY)
    on = np.frombuffer(synth.generate(int(hold * SR)), dtype=np.float32)
    synth.noteoff(ch, key)
    rest = int((total - hold) * SR)
    parts = [on]
    if rest > 0:
        parts.append(np.frombuffer(synth.generate(rest), dtype=np.float32))
    stereo = np.concatenate(parts).reshape(-1, 2)
    return stereo.mean(axis=1).astype(np.float32)


def finish(x: np.ndarray, gain: float) -> np.ndarray:
    x = x * gain
    loud = np.nonzero(np.abs(x) > SILENCE)[0]
    end = int(loud[-1]) + 1 if loud.size else int(0.05 * SR)
    x = x[: max(end, int(0.05 * SR))].copy()
    n = min(int(FADE_S * SR), x.size)
    x[-n:] *= np.linspace(1.0, 0.0, n, dtype=np.float32)
    return np.clip(x, -1.0, 1.0)


def encode(ffmpeg: str, x: np.ndarray, out: Path) -> None:
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(".part.mp3")
    subprocess.run(
        [ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", "1",
         "-i", "-", "-c:a", "libmp3lame", "-b:a", BITRATE, str(tmp)],
        input=x.tobytes(), check=True,
    )
    tmp.replace(out)


def render_set(synth, sfid, ffmpeg, pool, out_dir: Path, name: str, keys: range, *, drums: bool,
               program: int, sustain: bool, ref_keys: range) -> int:
    ch = 9 if drums else 0
    synth.program_select(ch, sfid, 128 if drums else 0, 0 if drums else program, is_drums=drums)
    hold = HOLD_SUSTAIN if sustain else 0.25
    total = HOLD_SUSTAIN + 0.05 if sustain else MAX_DECAY
    raw = {k: render_note(synth, ch, k, hold if sustain else total, total) for k in keys}
    peaks = [float(np.abs(raw[k]).max()) for k in ref_keys if k in raw]
    peaks = [p for p in peaks if p > 1e-5] or [max(float(np.abs(v).max()) for v in raw.values()) or 1.0]
    gain = TARGET_PEAK / float(np.median(peaks))
    jobs = []
    for k, x in raw.items():
        jobs.append(pool.submit(encode, ffmpeg, finish(x, gain), out_dir / f"{name}-mp3" / f"{note_name(k)}.mp3"))
    for j in jobs:
        j.result()
    return len(jobs)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--soundfont", required=True, type=Path)
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    ap.add_argument("--only", nargs="*", help="instrument names to (re)render; default all")
    args = ap.parse_args()

    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        sys.exit("ffmpeg not found on PATH")
    if not args.soundfont.is_file():
        sys.exit(f"SoundFont not found: {args.soundfont}")

    table = _load_table()
    global note_name
    note_name = table.note_name

    synth = tinysoundfont.Synth(samplerate=SR)
    sfid = synth.sfload(str(args.soundfont))
    args.out.mkdir(parents=True, exist_ok=True)
    started = time.time()
    manifest = {"soundfont": args.soundfont.name, "instruments": {}}
    with ThreadPoolExecutor(max_workers=8) as pool:
        for v in table.BUNDLED:
            if args.only and v.name not in args.only:
                continue
            mid = (v.low + v.high) // 2
            n = render_set(synth, sfid, ffmpeg, pool, args.out, v.name, range(v.low, v.high + 1),
                           drums=False, program=v.program, sustain=v.sustain,
                           ref_keys=range(max(v.low, mid - 6), min(v.high, mid + 6) + 1))
            manifest["instruments"][v.name] = {"program": v.program, "low": v.low, "high": v.high}
            print(f"{v.name:24s} {n:3d} notes  ({time.time() - started:5.1f}s)", flush=True)
        if not args.only or table.PERCUSSION in args.only:
            n = render_set(synth, sfid, ffmpeg, pool, args.out, table.PERCUSSION,
                           range(table.DRUM_LOW, table.DRUM_HIGH + 1), drums=True, program=0,
                           sustain=False, ref_keys=range(35, 58))
            manifest["instruments"][table.PERCUSSION] = {"low": table.DRUM_LOW, "high": table.DRUM_HIGH}
            print(f"{table.PERCUSSION:24s} {n:3d} notes  ({time.time() - started:5.1f}s)", flush=True)
    if not args.only:
        (args.out / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    size = sum(p.stat().st_size for p in args.out.rglob("*.mp3"))
    print(f"done: {args.out}  {size / 1e6:.1f} MB")
    return 0


note_name = None  # set from soundbank.py in main()

if __name__ == "__main__":
    sys.exit(main())
