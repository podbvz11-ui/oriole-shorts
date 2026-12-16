"""꾀꼬리 쇼츠 — 화면 효과. 완성 화면(RGB numpy, 세로 1080x1920)의 한 영역(전체·캠·게임)에 입힌다.

apply(img, kind, lt, dur, n): img는 (h, w, 3) uint8 영역, lt는 효과 시작 뒤 지난 초, dur는 효과 길이, n은 프레임 번호.
"""
import numpy as np
from PIL import Image, ImageDraw

_cache = {}


def _env(lt, dur, attack=0.08, release=0.15):
    """효과 세기: 짧게 켜지고 끝날 때 짧게 꺼진다 (0~1)."""
    a = min(1.0, lt / attack) if attack > 0 else 1.0
    r = min(1.0, max(0.0, (dur - lt) / release)) if release > 0 else 1.0
    return max(0.0, min(a, r))


def _vignette(h, w, power=2.2):
    key = ("vig", h, w, power)
    if key not in _cache:
        y, x = np.ogrid[-1:1:complex(0, h), -1:1:complex(0, w)]
        d = np.sqrt((x * 0.95) ** 2 + (y * 0.75) ** 2)
        _cache[key] = np.clip(d / 1.25, 0, 1) ** power  # 가운데 0, 가장자리 1
    return _cache[key]


def _lines(h, w, variant):
    """만화 집중선 (가장자리에서 가운데로 모이는 흰 선, 가운데는 비운다) — 알파 (h, w) float."""
    key = ("lines", h, w, variant)
    if key not in _cache:
        rng = np.random.default_rng(1000 + variant)
        im = Image.new("L", (w, h), 0)
        d = ImageDraw.Draw(im)
        cx, cy = w / 2, h / 2
        R = (w * w + h * h) ** 0.5
        inner = min(w, h) * 0.36
        n = 70
        for i in range(n):
            ang = (i + rng.uniform(-0.4, 0.4)) / n * 2 * np.pi
            half = rng.uniform(0.004, 0.012)
            r0 = inner * rng.uniform(0.95, 1.5)
            pts = [
                (cx + np.cos(ang - half) * R, cy + np.sin(ang - half) * R),
                (cx + np.cos(ang + half) * R, cy + np.sin(ang + half) * R),
                (cx + np.cos(ang) * r0, cy + np.sin(ang) * r0),
            ]
            d.polygon(pts, fill=int(rng.uniform(170, 235)))
        _cache[key] = np.asarray(im, dtype=np.float32) / 255.0
    return _cache[key]


def _rng(n, salt=0):
    return np.random.default_rng((n * 7919 + salt) & 0xFFFFFFFF)


def apply(img, kind, lt, dur, n):
    h, w = img.shape[:2]
    if kind == "shake":
        # 1.08배 확대 후 매 프레임 다른 위치로 잘라 흔들리게 (가장자리 검은 틈 없이)
        k = _env(lt, dur, 0.02, 0.2)
        s = 1.08
        big = np.asarray(Image.fromarray(img).resize((int(w * s), int(h * s)), Image.BILINEAR))
        r = _rng(n, 1)
        amp = 0.035 * k
        px, py = (big.shape[1] - w) / 2, (big.shape[0] - h) / 2
        ox = int(round(px + r.uniform(-1, 1) * min(px, amp * w)))
        oy = int(round(py + r.uniform(-1, 1) * min(py, amp * h)))
        return big[oy:oy + h, ox:ox + w].copy()
    f = img.astype(np.float32)
    if kind == "flash":
        # 하얗게 번쩍 → 빠르게 사라짐 (길면 0.5초마다 한 번 더)
        ph = lt % 0.5 if dur > 0.9 else lt
        a = 0.9 * max(0.0, 1 - ph / 0.32)
        f += (255 - f) * a
    elif kind == "gray":
        k = _env(lt, dur, 0.12, 0.2)
        g = (f[..., 0] * 0.299 + f[..., 1] * 0.587 + f[..., 2] * 0.114)
        g = np.clip((g - 128) * 1.15 + 128, 0, 255)[..., None]
        f = f * (1 - k) + g * k
    elif kind == "red":
        k = _env(lt, dur, 0.06, 0.2) * (0.85 + 0.15 * np.sin(lt * 18))
        v = _vignette(h, w, 1.6)[..., None]
        tinted = f * np.array([1.0, 0.45, 0.45], dtype=np.float32) + np.array([70, 0, 0], dtype=np.float32)
        tinted *= 1 - 0.55 * v
        f = f * (1 - k) + tinted * k
    elif kind == "blur":
        k = _env(lt, dur, 0.15, 0.2)
        small = Image.fromarray(img).resize((max(1, w // 14), max(1, h // 14)), Image.BILINEAR)
        b = np.asarray(small.resize((w, h), Image.BILINEAR), dtype=np.float32)
        f = f * (1 - k) + b * k
    elif kind == "lines":
        k = _env(lt, dur, 0.05, 0.15)
        a = _lines(h, w, (n // 2) % 3)[..., None] * k
        f = f * (1 - a) + 255 * a
    elif kind == "glitch":
        k = _env(lt, dur, 0.02, 0.1)
        r = _rng(n, 2)
        dx = int(r.integers(6, 18) * k)
        out = f.copy()
        out[:, :, 0] = np.roll(f[:, :, 0], dx, axis=1)
        out[:, :, 2] = np.roll(f[:, :, 2], -dx, axis=1)
        for _ in range(int(r.integers(2, 6))):
            y0 = int(r.integers(0, max(1, h - 20)))
            bh = int(r.integers(8, max(9, h // 12)))
            out[y0:y0 + bh] = np.roll(out[y0:y0 + bh], int(r.integers(-60, 60) * k), axis=1)
        f = out
    elif kind == "dark":
        k = _env(lt, dur, 0.2, 0.25)
        v = _vignette(h, w, 1.8)[..., None]
        f = f * (1 - 0.82 * v * k)
    else:
        return img
    return np.clip(f, 0, 255).astype(np.uint8)
