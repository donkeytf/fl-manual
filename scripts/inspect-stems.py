#!/usr/bin/env python3
"""Inspect stem WAVs in data/audio (stdlib only). Usage: inspect-stems.py [audio_dir]

Reports format, length vs. expected bars, peak/RMS dBFS, leading-silence offset
(first sample > -60 dBFS), first-transient offset, tail behaviour, and a
per-bar RMS profile. Mono-mix of channels is used for level/onset analysis.
"""
import array, math, os, re, sys, wave

AUDIO = sys.argv[1] if len(sys.argv) > 1 else "/home/donk/claude/fl-tools/data/audio"
THRESH = 10 ** (-60 / 20)


def db(x):
    return 20 * math.log10(x) if x > 0 else float("-inf")


def fmt(x):
    return "-inf" if x == float("-inf") else f"{x:.2f}"


def load(path):
    with wave.open(path, "rb") as w:
        ch, sw, sr, n = w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getnframes()
        raw = w.readframes(n)
    if sw != 2:
        raise SystemExit(f"{path}: only 16-bit handled, got {sw*8}")
    a = array.array("h")
    a.frombytes(raw)
    if sys.byteorder == "big":
        a.byteswap()
    return ch, sw * 8, sr, n, a


def rms_range(mono, s, e):
    e = min(e, len(mono))
    if e <= s:
        return float("-inf")
    return db(math.sqrt(sum(v * v for v in mono[s:e]) / (e - s)))


def main():
    for name in sorted(os.listdir(AUDIO)):
        if not name.endswith(".wav"):
            continue
        ch, bits, sr, n, a = load(os.path.join(AUDIO, name))
        m = re.search(r"(\d+)bpm", name)
        bpm = int(m.group(1)) if m else None
        mb = re.search(r"(\d+)bars?", name)
        bars_named = int(mb.group(1)) if mb else None
        # mono (|average|) normalised to full scale 1.0
        mono = [sum(a[i:i + ch]) / ch / 32768.0 for i in range(0, len(a), ch)]
        peak = max(abs(v) for v in a) / 32768.0
        rms = math.sqrt(sum(v * v for v in mono) / len(mono))
        lead = next((i for i, v in enumerate(mono) if abs(v) > THRESH), None)
        # first transient: first sample > -30 dBFS
        t30 = next((i for i, v in enumerate(mono) if abs(v) > 10 ** (-30 / 20)), None)
        bar = 4 * 60 / bpm * sr if bpm else None
        print(f"== {name}")
        print(f"  sr={sr} ch={ch} bits={bits} frames={n} dur={n/sr:.4f}s bpm_in_name={bpm}")
        print(f"  peak={fmt(db(peak))} dBFS rms={fmt(db(rms))} dBFS")
        print(f"  lead(-60dB)={lead} first>-30dB={t30}")
        if bar:
            print(f"  bar_len={bar:.3f} samples; frames/bar={n/bar:.4f}")
            if bars_named:
                exp = round(bars_named * bar)
                print(f"  named_bars={bars_named} expected={exp} diff={n-exp} ({(n-exp)/sr*1000:.2f} ms)")
            else:
                print(f"  bars_named=none; floor={int(n//bar)} ceil={math.ceil(n/bar)}")
            nb = int(n // bar)
            prof = [fmt(rms_range(mono, int(i * bar), int((i + 1) * bar))) for i in range(math.ceil(n / bar))]
            print(f"  per-bar RMS dBFS: {prof}")
            last = bars_named or nb
            tail = rms_range(mono, int(last * bar), n)
            print(f"  after bar {last}: {n-int(last*bar)} samples, rms={fmt(tail)} dBFS")
            # last 100 ms and last sample level
            print(f"  last 100ms rms={fmt(rms_range(mono, n-sr//10, n))} dBFS; last-sample abs={abs(mono[-1]):.6f}")
            # tail decay: 50ms windows after last bar boundary
            w = sr // 20
            dec = [fmt(rms_range(mono, int(last * bar) + k * w, int(last * bar) + (k + 1) * w)) for k in range(8)]
            print(f"  50ms-window rms after boundary: {dec}")
            # last sample > -60dB position
            lastloud = next((i for i in range(n - 1, -1, -1) if abs(mono[i]) > THRESH), None)
            print(f"  last sample > -60dB: {lastloud} ({lastloud/sr:.4f}s)")


main()
