"""Speaks every line of a script file with Kokoro-82M (Apache-2.0), one WAV per line. Run it only inside a GPU-queue turn.

  python speak.py <model.onnx> <voices dir with raw .bin files> <out dir> <slots: test|dev> <scripts.json>
"""
import json, sys
from pathlib import Path
import numpy as np, soundfile as sf
from kokoro_onnx import Kokoro

SLOTS = {"test": dict(m1="am_michael", m2="am_fenrir", m3="am_onyx", f1="af_heart", f2="af_bella", f3="af_sarah"),
         "dev": dict(m1="am_echo", m2="am_eric", m3="bm_george", f1="af_nova", f2="af_kore", f3="bf_emma")}
model, voices, out, slots, scripts = sys.argv[1:6]
slot = SLOTS[slots]
out = Path(out); out.mkdir(parents=True, exist_ok=True)
npz = out / f"voices-{slots}.npz"
np.savez(npz, **{v: np.fromfile(f"{voices}/{v}.bin", np.float32).reshape(-1, 1, 256) for v in slot.values()})
k = Kokoro(model, str(npz))
n = 0
for call in json.loads(Path(scripts).read_text()):
    for i, line in enumerate(call["lines"]):
        voice = slot[call[line["who"]]]
        # scammers talk a little faster than frightened people
        a, sr = k.create(line["text"], voice=voice, speed=1.1 if line["who"] == "caller" else 1.0, lang="en-gb" if voice[0] == "b" else "en-us")
        sf.write(out / f"{call['id']}-{i:02d}.wav", a, sr, subtype="PCM_16"); n += 1
demo = Path(scripts).with_name("demo-lines.json")  # the page demo and the film are spoken in the same turn as the development calls
if slots == "dev" and demo.exists():
    lines = json.loads(demo.read_text())
    extra = out.parent / "demo"; extra.mkdir(exist_ok=True)
    np.savez(extra / "voices-demo.npz", **{v: np.fromfile(f"{voices}/{v}.bin", np.float32).reshape(-1, 1, 256) for v in {l["voice"] for l in lines}})
    d = Kokoro(model, str(extra / "voices-demo.npz"))
    for l in lines:
        a, sr = d.create(l["text"], voice=l["voice"], speed=1.05, lang="en-us")
        sf.write(extra / f"{l['id']}.wav", a, sr, subtype="PCM_16"); n += 1
print(f"{slots}: {n} lines")
