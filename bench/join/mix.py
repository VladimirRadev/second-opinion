"""Puts the two voices of each call into ONE mono telephone sound, the way a merged call reaches the line, and writes the true times.

  python mix.py <scripts.json> <lines dir> <out dir>

Each person gets a different loudness (up to 9 dB apart, the stranger is usually the quieter one: their voice went through
two phone networks), light line noise, the telephone band 300-3400 Hz, and the 8 kHz mu-law coding Twilio delivers.
"""
import json, sys, zlib
from pathlib import Path
import numpy as np, soundfile as sf
from scipy.signal import butter, resample_poly, sosfilt

scripts, lines, out = map(Path, sys.argv[1:4])
out.mkdir(parents=True, exist_ok=True)
SR = 8000
band = butter(4, [300, 3400], "bandpass", fs=SR, output="sos")
for call in json.loads(scripts.read_text()):
    rng = np.random.default_rng(zlib.crc32(call["id"].encode()))
    gain = {"target": 0.0, "caller": -float(rng.uniform(0, 9))}
    t, placed, truth = 0.8, [], []
    for i, line in enumerate(call["lines"]):
        a, sr = sf.read(lines / f"{call['id']}-{i:02d}.wav")
        live = np.flatnonzero(np.abs(a) > 0.01)          # gaps are measured between sounds, not between files
        a = resample_poly(a[live[0]:live[-1] + 1], 1, sr // SR)
        a = a / (np.sqrt(np.mean(a**2)) + 1e-9) * 0.09 * 10 ** (gain[line["who"]] / 20)
        t = max(0.0, t + line["gap"])
        placed.append((int(t * SR), a))
        truth.append({**line, "start": round(t, 2), "end": round(t + len(a) / SR, 2)})
        t += len(a) / SR
    x = np.zeros(int((max(l["end"] for l in truth) + 2.5) * SR))
    for at, a in placed:
        x[at:at + len(a)] += a
    x = np.clip(sosfilt(band, x + rng.normal(0, 0.0015, len(x))), -0.99, 0.99)
    sf.write(out / f"{call['id']}.wav", x, SR, subtype="ULAW")
    both = sum(max(0, min(p["end"], q["end"]) - max(p["start"], q["start"])) for n, p in enumerate(truth) for q in truth[n + 1:] if p["who"] != q["who"])
    (out / f"{call['id']}.json").write_text(json.dumps({"id": call["id"], "kind": call["kind"], "title": call["title"], "seconds": round(len(x) / SR, 2), "bothTalkSeconds": round(both, 2), "strangerDb": round(gain["caller"], 1), "lines": truth}, indent=1))
print("mixed", len(list(out.glob("*.wav"))))
