"""쇼츠 효과음 — 저작권 걱정 없게 직접 합성한다. sfx 폴더에 같은 이름의 wav(예: pop.wav)를 넣으면 그걸 쓴다."""
import os

import numpy as np

SR = 48000
KINDS = ["pop", "whoosh", "ding", "boing", "impact", "tada", "dun", "record", "huh"]


def _t(sec):
    return np.arange(int(sec * SR)) / SR


def _sweep(f0, f1, sec, curve="exp"):
    t = _t(sec)
    if curve == "exp":
        f = f0 * (f1 / f0) ** (t / sec)
    else:
        f = f0 + (f1 - f0) * t / sec
    return np.sin(2 * np.pi * np.cumsum(f) / SR)


def _smooth(x, k):
    if k <= 1:
        return x
    return np.convolve(x, np.ones(k) / k, mode="same")


def _stereo(m, pan=None):
    m = m.astype(np.float32)
    if pan is None:
        return np.stack([m, m])
    return np.stack([m * np.cos(pan * np.pi / 2), m * np.sin(pan * np.pi / 2)]).astype(np.float32)


def _norm(m, peak):
    p = np.max(np.abs(m)) or 1
    return m / p * peak


def pop():
    t = _t(0.11)
    m = _sweep(950, 320, 0.11) * np.exp(-t * 38)
    m[:60] += np.linspace(0.8, 0, 60)  # 딸깍
    return _stereo(_norm(m, 0.7))


def whoosh():
    sec = 0.5
    t = _t(sec)
    rng = np.random.default_rng(7)
    n = rng.standard_normal(len(t))
    dark, bright = _smooth(n, 48), _smooth(n, 5)
    k = np.sin(np.pi * t / sec) ** 2
    m = dark * (1 - k) * 3 + bright * k
    env = np.sin(np.pi * np.clip(t / sec, 0, 1)) ** 1.5
    pan = 0.15 + 0.7 * t / sec  # 왼쪽 → 오른쪽
    return _stereo(_norm(m * env, 0.55), pan)


def ding():
    t = _t(1.0)
    m = (np.sin(2 * np.pi * 1568 * t) + 0.45 * np.sin(2 * np.pi * 2352 * t) + 0.2 * np.sin(2 * np.pi * 3136 * t)) * np.exp(-t * 4.5)
    m[:200] *= np.linspace(0, 1, 200)
    return _stereo(_norm(m, 0.5))


def boing():
    sec = 0.55
    t = _t(sec)
    f = 170 + 260 * t / sec + 90 * np.sin(2 * np.pi * 14 * t) * np.exp(-t * 3)
    m = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 4.5)
    m[:150] *= np.linspace(0, 1, 150)
    return _stereo(_norm(m, 0.65))


def impact(f0=58):
    sec = 0.75
    t = _t(sec)
    m = _sweep(f0 * 1.6, f0, sec) * np.exp(-t * 5.5) + 0.5 * np.sin(2 * np.pi * f0 * 2 * t) * np.exp(-t * 9)
    rng = np.random.default_rng(3)
    burst = rng.standard_normal(int(0.03 * SR)) * np.linspace(1, 0, int(0.03 * SR))
    m[: len(burst)] += _smooth(burst, 3) * 0.6
    return _stereo(_norm(np.tanh(m * 1.8), 0.85))


def tada():
    notes = [523.25, 659.25, 783.99, 1046.5]
    out = np.zeros(int(1.1 * SR))
    for i, f in enumerate(notes):
        dur = 0.5 if i == len(notes) - 1 else 0.13
        t = _t(dur + 0.25)
        tone = (np.sin(2 * np.pi * f * t) + 0.35 * np.sin(4 * np.pi * f * t) + 0.15 * np.sin(6 * np.pi * f * t)) * np.exp(-t * (2.5 if i == len(notes) - 1 else 9))
        tone[:120] *= np.linspace(0, 1, 120)
        s = int(i * 0.11 * SR)
        out[s:s + len(tone)] += tone[: len(out) - s]
    return _stereo(_norm(out, 0.55))


def dun():
    out = np.zeros(int(1.5 * SR))
    for i, f0 in enumerate([62, 58, 46]):
        h = impact(f0)[0]
        s = int(i * 0.3 * SR)
        out[s:s + len(h)] += h[: len(out) - s] * (0.8 if i < 2 else 1.0)
    return _stereo(_norm(out, 0.85))


def record():
    sec = 0.4
    t = _t(sec)
    f = 520 * np.exp(-t * 9) + 30
    ph = np.cumsum(f) / SR
    saw = 2 * (ph % 1) - 1
    rng = np.random.default_rng(5)
    m = (saw * 0.7 + _smooth(rng.standard_normal(len(t)), 4) * 0.25) * np.exp(-t * 3)
    return _stereo(_norm(m, 0.5))


def huh():
    sec = 0.32
    t = _t(sec)
    m = _sweep(420, 880, sec) * np.sin(np.pi * t / sec) ** 0.6
    m += 0.3 * _sweep(840, 1760, sec) * np.sin(np.pi * t / sec)
    return _stereo(_norm(m, 0.5))


_GEN = {"pop": pop, "whoosh": whoosh, "ding": ding, "boing": boing, "impact": impact, "tada": tada, "dun": dun, "record": record, "huh": huh}


def load(kind, sfxdir=None):
    """효과음 (2, N) float32, 48kHz. 사용자 wav가 있으면 그걸 쓴다."""
    if sfxdir:
        for ext in (".wav", ".mp3", ".ogg", ".m4a"):
            p = os.path.join(sfxdir, kind + ext)
            if os.path.exists(p):
                import av
                c = av.open(p)
                res = av.AudioResampler(format="fltp", layout="stereo", rate=SR)
                chunks = [r.to_ndarray() for f in c.decode(audio=0) for r in res.resample(f)]
                c.close()
                if chunks:
                    return np.concatenate(chunks, axis=1).astype(np.float32)
    gen = _GEN.get(kind)
    return gen() if gen else None
