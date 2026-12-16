"""꾀꼬리 쇼츠 — 영상 처리 (PyAV). SOOP 다시보기 HLS 주소를 직접 읽는다(전체 다운로드 없음).

명령 (결과는 마지막 줄에 JSON, 진행률은 'progress 0.42' 줄로 stdout에 출력):
  sample   --url U --start S --end E --frames N --width W --out DIR [--audio]   AI용 프레임·오디오 추출
  loudness --url AUDIO_U --out FILE                                             초당 소리 크기(dB) 계산
  render   --spec FILE                                                          9:16 쇼츠 렌더링
  cutout   --in IMG --out PNG                                                   로고·사진 배경 자동 제거(누끼)
  scan     --url U --times T1,T2.. --ids I1,I2.. --out DIR                     긴 영상을 듬성듬성 한 장씩(주제로 찾기)
  concat   --spec FILE                                                          모음 쇼츠(완성 조각 여러 개 → 하나)
  sheet    --dir DIR --ids I1,I2.. --out JPG                                    훑어본 장면을 번호 붙인 격자 한 장으로
"""
import argparse
import json
import math
import os
import sys
import time
import wave
from fractions import Fraction

import av
import numpy as np

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
OPEN_OPTS = {"user_agent": UA, "reconnect": "1", "reconnect_streamed": "1", "reconnect_delay_max": "5"}


def emit(obj):
    print(json.dumps(obj, ensure_ascii=False), flush=True)


def progress(p):
    print(f"progress {max(0.0, min(1.0, p)):.3f}", flush=True)


def open_src(url):
    last = None
    for attempt in range(3):
        try:
            return av.open(url, options=OPEN_OPTS, timeout=30)
        except Exception as e:  # 일시적인 네트워크 오류는 다시 시도
            last = e
            time.sleep(1 + attempt)
    raise last


def seek(c, t):
    c.seek(int(max(0.0, t) * 1_000_000), any_frame=False)


# ---------------------------------------------------------------- sample
def cmd_sample(a):
    os.makedirs(a.out, exist_ok=True)
    start, end = a.start, a.end
    want = [] if a.frames <= 0 else [start + (end - start) * (i + 0.5) / a.frames for i in range(a.frames)]
    c = open_src(a.url)
    vs = c.streams.video[0] if c.streams.video else None
    aus = c.streams.audio[0] if c.streams.audio else None
    streams = [s for s in (vs if want else None, aus if a.audio else None) if s is not None]
    seek(c, start - 0.5)
    frames, pcm = [], []
    res = av.AudioResampler(format="s16", layout="mono", rate=16000) if a.audio and aus else None
    wi = 0
    for packet in c.demux(*streams):
        for f in packet.decode():
            t = f.time
            if t is None:
                continue
            if isinstance(f, av.VideoFrame):
                while wi < len(want) and t >= want[wi]:
                    img = f.to_image()
                    h = round(img.height * a.width / img.width / 2) * 2
                    img = img.resize((a.width, h))
                    p = os.path.join(a.out, f"f{wi:02d}.jpg")
                    img.save(p, quality=82)
                    frames.append({"path": p, "t": round(t, 2)})
                    wi += 1
            elif res is not None and start <= t < end:
                for r in res.resample(f):
                    pcm.append(r.to_ndarray().reshape(-1))
        done_v = not want or wi >= len(want)
        last_t = packet.pts * packet.time_base if packet.pts is not None and packet.time_base else 0
        if done_v and (res is None or (packet.stream.type == "audio" and last_t >= end)):
            break
    c.close()
    out = {"frames": frames}
    if res is not None and pcm:
        data = np.concatenate(pcm).astype(np.int16)
        p = os.path.join(a.out, "audio.wav")
        with wave.open(p, "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(16000)
            w.writeframes(data.tobytes())
        out["audio"] = p
        out["audio_seconds"] = round(len(data) / 16000, 2)
        out["silences"] = silences(data)
    emit(out)


def silences(pcm16, min_len=0.45):
    """말소리가 없는 구간 [[시작, 끝], ...] (오디오 시작 기준 초). 컷 편집 후보."""
    x = pcm16.astype(np.float32) / 32768
    win = 320  # 20ms
    n = len(x) // win
    if n < 10:
        return []
    db = 10 * np.log10((x[: n * win].reshape(n, win) ** 2).mean(axis=1) + 1e-10)
    thr = max(-55.0, float(np.percentile(db, 90)) - 24)
    quiet = db < thr
    out, i = [], 0
    while i < n:
        if quiet[i]:
            j = i
            while j < n and quiet[j]:
                j += 1
            if (j - i) * 0.02 >= min_len:
                out.append([round(i * 0.02, 2), round(j * 0.02, 2)])
            i = j
        else:
            i += 1
    return out


# ---------------------------------------------------------------- loudness
def cmd_loudness(a):
    c = open_src(a.url)
    s = c.streams.audio[0]
    dur = (c.duration or 0) / 1_000_000
    res = av.AudioResampler(format="flt", layout="mono", rate=8000)
    sums, counts = {}, {}
    last = 0.0
    for f in c.decode(s):
        if f.time is None:
            continue
        for r in res.resample(f):
            x = r.to_ndarray().reshape(-1).astype(np.float64)
            sec = int(f.time)
            sums[sec] = sums.get(sec, 0.0) + float(np.dot(x, x))
            counts[sec] = counts.get(sec, 0) + len(x)
        if dur and f.time - last > 30:
            last = f.time
            progress(f.time / dur)
    c.close()
    n = max(sums) + 1 if sums else 0
    db = [round(10 * math.log10(sums[i] / counts[i] + 1e-12), 1) if counts.get(i) else -120.0 for i in range(n)]
    with open(a.out, "w", encoding="utf-8") as fp:
        json.dump(db, fp)
    emit({"seconds": n, "out": a.out})


# ---------------------------------------------------------------- render
def pick_encoder(prefer):
    for name in prefer:
        try:
            cc = av.CodecContext.create(name, "w")
            cc.width, cc.height, cc.pix_fmt = 256, 256, "yuv420p"
            cc.time_base = Fraction(1, 30)
            cc.open()
            return name
        except Exception:
            continue
    return "libx264"


def even(x):
    return max(2, int(round(x / 2)) * 2)


def clampf(x, a, b):
    return max(a, min(b, x))


def zoom_region(r, z):
    """영역 r을 z배 확대: 크기를 1/z로 줄이고 초점(x,y)이 확대 화면의 60% 높이에 오게 둔다.
    AI가 주는 y는 얼굴보다 몸 중심 쪽인 경우가 많아, 위쪽 여유를 줘야 머리가 안 잘린다. 영역 밖으로는 안 나간다."""
    if not z or z.get("scale", 1) <= 1.01:
        return r
    s = z["scale"]
    w, h = r["w"] / s, r["h"] / s
    cx = clampf(z.get("x", r["x"] + r["w"] / 2), r["x"] + w / 2, r["x"] + r["w"] - w / 2)
    fy = z.get("y", r["y"] + r["h"] / 2)
    cy = clampf(fy - 0.10 * h, r["y"] + h / 2, r["y"] + r["h"] - h / 2)
    return {"x": cx - w / 2, "y": cy - h / 2, "w": w, "h": h}


def inside(r, x, y):
    return r["x"] <= x <= r["x"] + r["w"] and r["y"] <= y <= r["y"] + r["h"]


def panels(spec, sw, sh, zoom):
    """출력 화면을 이루는 패널들: (원본 영역 0~1, 출력 너비, 출력 높이). fit은 따로 처리."""
    W, H = spec.get("width", 1080), spec.get("height", 1920)
    layout = spec.get("layout", "crop")
    if layout == "split":
        top_h = even(spec.get("split_ratio", 0.4) * H)
        cam = spec["cam"]
        game = spec.get("game") or {"x": 0, "y": 0, "w": 1, "h": 1}
        if zoom and zoom.get("scale", 1) > 1.01:
            # 초점이 캠 안이면 캠을, 아니면 게임 화면을 확대
            if inside(cam, zoom.get("x", -1), zoom.get("y", -1)):
                cam = zoom_region(cam, zoom)
            else:
                game = zoom_region(game, zoom)
        return [(cam, W, top_h), (game, W, H - top_h)]
    cw = min(1.0, (sh * W / H) / sw)
    cx = spec.get("crop_x", 0.5)
    r = {"x": clampf(cx - cw / 2, 0, 1 - cw), "y": 0.0, "w": cw, "h": 1.0}
    return [(zoom_region(r, zoom), W, H)]


def crop_args(r, out_w, out_h, sw, sh):
    """영역을 출력 비율에 맞게(가운데 기준) 줄여 crop 인자로."""
    rx, ry, rw, rh = r["x"] * sw, r["y"] * sh, r["w"] * sw, r["h"] * sh
    target = out_w / out_h
    if rw / rh > target:
        nw = rh * target
        rx += (rw - nw) / 2
        rw = nw
    else:
        nh = rw / target
        ry += (rh - nh) / 2
        rh = nh
    rw, rh = even(min(rw, sw)), even(min(rh, sh))
    rx, ry = int(clampf(rx, 0, sw - rw)), int(clampf(ry, 0, sh - rh))
    return f"{rw}:{rh}:{rx}:{ry}"


def band_area(spec):
    """위/아래 꾸미기 공간: (공간 높이, 영상 영역 시작 y, 영상 영역 높이). 4의 배수로 맞춘다(색 정보 줄 맞춤)."""
    H = spec.get("height", 1920)
    b = spec.get("band")
    if not b:
        return 0, 0, H
    bh = int(round(b.get("h", 0) / 4)) * 4
    bh = max(0, min(bh, int(H * 0.4) // 4 * 4))
    return bh, (bh if b.get("pos") == "top" else 0), H - bh


def build_graph(spec, vs, zoom=None):
    """레이아웃·줌에 맞는 필터 그래프: 입력 프레임 → 1080x1920 (꾸미기 공간 자리는 비워 둔다)."""
    full_h = spec.get("height", 1920)
    bh, vy0, vh = band_area(spec)
    if bh:
        spec = dict(spec, height=vh)
    W, H = spec.get("width", 1080), spec.get("height", 1920)
    sw, sh = vs.codec_context.width, vs.codec_context.height
    g = av.filter.Graph()
    src = g.add_buffer(template=vs)

    def chain(first, *filters):
        cur = first
        for name, args in filters:
            nxt = g.add(name, args)
            cur.link_to(nxt)
            cur = nxt
        return cur

    if spec.get("layout") == "fit":
        split = g.add("split", "2")
        src.link_to(split)
        bg_scale = g.add("scale", f"{W}:{H}:force_original_aspect_ratio=increase")
        split.link_to(bg_scale, 0, 0)
        bg = chain(bg_scale, ("crop", f"{W}:{H}"), ("gblur", "sigma=28"), ("eq", "brightness=-0.12"))
        fg_h = even(W * sh / sw)
        fr = zoom_region({"x": 0, "y": 0, "w": 1, "h": 1}, zoom)
        fg_crop = g.add("crop", crop_args(fr, W, fg_h, sw, sh))
        split.link_to(fg_crop, 1, 0)
        fg = chain(fg_crop, ("scale", f"{W}:{fg_h}:flags=lanczos"))
        ov = g.add("overlay", f"x=0:y={int(spec.get('fit_y', 0.5) * (H - fg_h))}")
        bg.link_to(ov, 0, 0)
        fg.link_to(ov, 0, 1)
        last = chain(ov, ("setsar", "1"))
    else:
        ps = panels(spec, sw, sh, zoom)
        if len(ps) == 1:
            r, ow, oh = ps[0]
            last = chain(src, ("crop", crop_args(r, ow, oh, sw, sh)), ("scale", f"{ow}:{oh}:flags=lanczos"), ("setsar", "1"))
        else:
            split = g.add("split", str(len(ps)))
            src.link_to(split)
            stack = g.add("vstack", f"inputs={len(ps)}")
            for i, (r, ow, oh) in enumerate(ps):
                crop = g.add("crop", crop_args(r, ow, oh, sw, sh))
                split.link_to(crop, i, 0)
                chain(crop, ("scale", f"{ow}:{oh}:flags=lanczos"), ("setsar", "1")).link_to(stack, 0, i)
            last = stack

    if bh:
        last = chain(last, ("pad", f"{W}:{full_h}:0:{vy0}:black"))
    last = chain(last, ("format", "yuv420p"))
    sink = g.add("buffersink")
    last.link_to(sink)
    g.configure()
    return g


def hex_rgb(v, default=(0, 0, 0)):
    try:
        v = str(v).lstrip("#")
        return tuple(int(v[i:i + 2], 16) for i in (0, 2, 4)) if len(v) == 6 else default
    except Exception:
        return default


def band_planes(spec):
    """꾸미기 공간 그림(배경색·그라데이션·로고)을 yuv420p 배열로 미리 만든다. 글자는 ass 자막이 얹는다."""
    from PIL import Image
    b = spec.get("band")
    bh, _, _ = band_area(spec)
    if not bh:
        return None
    W = spec.get("width", 1080)
    c1 = np.array(hex_rgb(b.get("bg"), (17, 17, 17)), dtype=np.float32)
    c2 = np.array(hex_rgb(b.get("bg2"), tuple(int(x) for x in c1)), dtype=np.float32) if b.get("bg2") else c1
    k = np.linspace(0, 1, bh, dtype=np.float32)[:, None, None]
    arr = (c1 * (1 - k) + c2 * k) * np.ones((1, W, 1), dtype=np.float32)
    img = Image.fromarray(arr.clip(0, 255).astype(np.uint8), "RGB")
    if b.get("logo") and os.path.exists(b["logo"]):
        logo = Image.open(b["logo"]).convert("RGBA")
        lh = max(8, int(bh * float(b.get("logo_size", 0.8))))
        lw = max(8, int(logo.width * lh / logo.height))
        if lw > W * 0.6:
            lw = int(W * 0.6)
            lh = max(8, int(logo.height * lw / logo.width))
        logo = logo.resize((lw, lh), Image.LANCZOS)
        pos = b.get("logo_pos", "left")
        x = 40 if pos == "left" else W - lw - 40 if pos == "right" else (W - lw) // 2
        img.paste(logo, (x, (bh - lh) // 2), logo)
    return av.VideoFrame.from_image(img).reformat(format="yuv420p").to_ndarray()


def put_band(nf, band, spec):
    """yuv420p 프레임의 꾸미기 공간 줄을 미리 만든 그림으로 바꾼다."""
    H = spec.get("height", 1920)
    bh, vy0, _ = band_area(spec)
    y0 = 0 if vy0 else H - bh  # 공간이 위면 0부터, 아래면 영상 밑부터
    a = nf.to_ndarray()
    a[y0:y0 + bh] = band[:bh]
    q, bq = H // 4, bh // 4
    a[H + y0 // 4:H + y0 // 4 + bq] = band[bh:bh + bq]
    a[H + q + y0 // 4:H + q + y0 // 4 + bq] = band[bh + bq:bh + 2 * bq]
    out = av.VideoFrame.from_ndarray(a, format="yuv420p")
    return out


def build_sub_graph(spec, fps):
    """완성 화면(효과까지 입힌 뒤) 위에 ass 자막을 얹는 그래프. 프레임 시각 = 출력 시간."""
    if not spec.get("ass"):
        return None
    W, H = spec.get("width", 1080), spec.get("height", 1920)
    g = av.filter.Graph()
    src = g.add_buffer(width=W, height=H, format="yuv420p", time_base=Fraction(1, fps))
    # 경로의 ':'·'\'는 필터 인자에서 특수문자라 작업 폴더 기준 상대경로로 넘긴다
    args = f"filename={os.path.basename(spec['ass'])}"
    if spec.get("fontsdir"):
        args += ":fontsdir=" + spec["fontsdir"].replace(os.sep, "/").replace(":", "\\:")
    ass = g.add("ass", args)
    fmt = g.add("format", "yuv420p")
    sink = g.add("buffersink")
    src.link_to(ass)
    ass.link_to(fmt)
    fmt.link_to(sink)
    g.configure()
    return g


def effect_regions(spec, sw, sh):
    """화면 효과를 입힐 출력 영역(세로 줄 범위): 전체·캠·게임. 꾸미기 공간에는 입히지 않는다."""
    W = spec.get("width", 1080)
    _, v0, H = band_area(spec)
    layout = spec.get("layout", "crop")
    if layout == "split" and spec.get("cam"):
        top = even(spec.get("split_ratio", 0.4) * H)
        return {"all": (v0, v0 + H), "cam": (v0, v0 + top), "game": (v0 + top, v0 + H)}
    if layout == "fit":
        fg_h = even(W * sh / sw)
        y0 = int(spec.get("fit_y", 0.5) * (H - fg_h))
        return {"all": (v0, v0 + H), "cam": (v0 + y0, v0 + y0 + fg_h), "game": (v0 + y0, v0 + y0 + fg_h)}
    return {"all": (v0, v0 + H), "cam": (v0, v0 + H), "game": (v0, v0 + H)}


SR = 48000


def decode_audio(path):
    """음악 파일 → (2, N) float32, 48kHz."""
    c = av.open(path)
    res = av.AudioResampler(format="fltp", layout="stereo", rate=SR)
    chunks = [r.to_ndarray() for f in c.decode(audio=0) for r in res.resample(f)]
    c.close()
    return np.concatenate(chunks, axis=1).astype(np.float32) if chunks else None


def mix_bgm(buf, spec):
    """배경 음악: 반복해서 깔고, 말소리가 있으면 자동으로 줄인다(더킹). 앞뒤는 부드럽게."""
    try:
        music = decode_audio(spec["bgm"])
    except Exception as e:
        print(f"배경 음악을 읽지 못했어요: {e}", file=sys.stderr)
        return
    if music is None or music.shape[1] < SR // 2:
        return
    n = buf.shape[1]
    reps = -(-n // music.shape[1])
    m = np.tile(music, (1, reps))[:, :n].copy()
    # 음악 자체 크기를 -30 dBFS RMS 정도로 (말소리 -16보다 한참 작게)
    rms = float(np.sqrt((m ** 2).mean() + 1e-12))
    m *= clampf(10 ** (spec.get("bgm_db", -30) / 20) / rms, 0.02, 4.0)
    # 더킹: 50ms 창 말소리 크기 → 말할 때 음악을 -9dB 더 줄이고 천천히 돌아온다
    win = int(0.05 * SR)
    k = n // win
    if k:
        env = np.sqrt((buf.mean(axis=0)[: k * win].reshape(k, win) ** 2).mean(axis=1) + 1e-12)
        loud = env > 10 ** (-32 / 20)
        g = np.where(loud, 10 ** (-9 / 20), 1.0).astype(np.float32)
        # 줄일 때는 빠르게, 돌아올 때는 천천히
        sm = np.empty_like(g)
        cur = 1.0
        for i, x in enumerate(g):
            cur = x if x < cur else cur + (x - cur) * 0.12
            sm[i] = cur
        gain = np.repeat(sm, win)
        gain = np.concatenate([gain, np.full(n - len(gain), gain[-1] if len(gain) else 1.0, dtype=np.float32)])
        m *= gain
    fade_in, fade_out = min(n, int(0.6 * SR)), min(n, int(1.5 * SR))
    m[:, :fade_in] *= np.linspace(0, 1, fade_in, dtype=np.float32)
    m[:, n - fade_out:] *= np.linspace(1, 0, fade_out, dtype=np.float32)
    buf += m


def finish_audio(buf, bounds, spec):
    """컷 경계 클릭 방지 페이드 → 음량 맞추기 → 효과음 → 리미터."""
    fade = int(0.012 * SR)
    ramp = np.linspace(0, 1, fade, dtype=np.float32)
    for b in bounds:
        if fade <= b <= buf.shape[1] - fade:
            buf[:, b - fade:b] *= ramp[::-1]
            buf[:, b:b + fade] *= ramp
    if spec.get("normalize", True) and buf.shape[1] > SR // 2:
        # 400ms 창의 RMS 중 위쪽(말하는 부분) 기준으로 목표 음량(약 -16 dBFS RMS)에 맞춘다
        mono = buf.mean(axis=0)
        win = int(0.4 * SR)
        n = len(mono) // win
        if n:
            rms = np.sqrt((mono[: n * win].reshape(n, win) ** 2).mean(axis=1) + 1e-12)
            loud = rms[rms > np.percentile(rms, 50)] if n > 3 else rms
            level = float(np.sqrt((loud ** 2).mean())) if len(loud) else 0.0
            if level > 1e-4:
                gain = clampf(10 ** (-16 / 20) / level, 0.4, 6.0)
                buf *= gain
    if spec.get("bgm"):
        mix_bgm(buf, spec)
    if spec.get("sfx"):
        import sfx as fx
        cache = {}
        for e in spec["sfx"]:
            kind = e.get("kind")
            if kind not in cache:
                cache[kind] = fx.load(kind, spec.get("sfxdir"))
            s = cache[kind]
            if s is None:
                continue
            at = int(e["t"] * SR)
            if at >= buf.shape[1] or at < 0:
                continue
            n = min(s.shape[1], buf.shape[1] - at)
            buf[:, at:at + n] += s[:, :n] * float(e.get("gain", 1.0)) * 0.9
    # 소프트 리미터 (0.82 넘는 부분만 부드럽게 눌러 AAC 인코딩 뒤에도 0dB를 넘지 않게)
    a = np.abs(buf)
    over = a > 0.82
    buf[over] = np.sign(buf[over]) * (0.82 + 0.12 * np.tanh((a[over] - 0.82) / 0.12))
    return buf


def cmd_render(a):
    with open(a.spec, encoding="utf-8") as fp:
        spec = json.load(fp)
    if spec.get("ass"):
        os.chdir(os.path.dirname(os.path.abspath(spec["ass"])))
    shots = spec.get("shots") or [{"start": spec["start"], "end": spec["end"]}]
    shots = [s for s in shots if s["end"] - s["start"] > 0.05]
    total = sum(s["end"] - s["start"] for s in shots)
    fps = spec.get("fps", 30)
    c = open_src(spec["url"])
    vs = c.streams.video[0]
    aus = c.streams.audio[0] if c.streams.audio else None
    vs.codec_context.thread_type = "AUTO"

    out = av.open(spec["out"] + ".part", "w", format="mp4", options={"movflags": "+faststart"})
    enc = pick_encoder(spec.get("encoders", ["h264_nvenc", "libx264"]))
    ov = out.add_stream(enc, rate=fps)
    occ = ov.codec_context
    occ.width, occ.height, occ.pix_fmt = spec.get("width", 1080), spec.get("height", 1920), "yuv420p"
    occ.time_base = Fraction(1, fps)
    if enc == "libx264":
        occ.options = {"preset": "veryfast", "crf": "20"}
    elif enc == "h264_nvenc":
        occ.options = {"preset": "p5", "rc": "vbr", "cq": "21", "b": "0"}
    else:
        occ.bit_rate = 10_000_000
    oa = out.add_stream("aac", rate=SR) if aus is not None else None
    if oa is not None:
        oa.codec_context.layout = "stereo"
        oa.codec_context.bit_rate = 192_000

    total_samples = int(round(total * SR))
    abuf = np.zeros((2, total_samples), dtype=np.float32)
    bounds = []
    vpackets = []
    res = av.AudioResampler(format="fltp", layout="stereo", rate=SR) if aus is not None else None
    next_out = 0
    out_off = 0.0
    last_of = None
    last_p = 0.0

    sub_graph = build_sub_graph(spec, fps)
    effects = spec.get("effects") or []
    regions = effect_regions(spec, vs.codec_context.width, vs.codec_context.height)
    if effects:
        import effects as fxv
    band = band_planes(spec)

    def finish_frame(of, n):
        """화면 효과 → 자막 → 인코딩 (출력 프레임 번호 n)."""
        t = n / fps
        active = [e for e in effects if e["start"] <= t < e["end"]]
        if active:
            img = of.to_ndarray(format="rgb24")
            for e in active:
                y0, y1 = regions.get(e.get("target", "all"), regions["all"])
                img[y0:y1] = fxv.apply(img[y0:y1], e["kind"], t - e["start"], e["end"] - e["start"], n)
            nf = av.VideoFrame.from_ndarray(img, format="rgb24").reformat(format="yuv420p")
        else:
            nf = of.reformat(format="yuv420p")
        if band is not None:
            nf = put_band(nf, band, spec)
        nf.pts = n
        nf.time_base = Fraction(1, fps)
        if sub_graph is None:
            vpackets.extend(ov.encode(nf))
            return
        sub_graph.push(nf)
        while True:
            try:
                sf = sub_graph.pull()
            except (av.error.BlockingIOError, av.error.EOFError):
                break
            sf.pts = n
            sf.time_base = Fraction(1, fps)
            vpackets.extend(ov.encode(sf))

    def emit_frames(of, upto):
        """출력 시각 upto(초)까지 고정 fps로 프레임을 채운다."""
        nonlocal next_out
        while next_out / fps <= upto + 0.5 / fps and next_out / fps < out_end - 0.25 / fps:
            finish_frame(of, next_out)
            next_out += 1

    for si, shot in enumerate(shots):
        start, end = float(shot["start"]), float(shot["end"])
        dur = end - start
        out_end = out_off + dur
        if si:
            bounds.append(int(round(out_off * SR)))
        graph = build_graph(spec, vs, shot.get("zoom"))
        res = av.AudioResampler(format="fltp", layout="stereo", rate=SR) if aus is not None else None
        seek(c, start - 1.0)
        v_done = False
        a_done = aus is None
        for packet in c.demux(*([vs] + ([aus] if aus is not None else []))):
            for f in packet.decode():
                t = f.time
                if t is None:
                    continue
                if isinstance(f, av.VideoFrame):
                    if v_done or t < start - 0.5 / fps:
                        continue
                    if t >= end:
                        v_done = True
                        continue
                    rel = max(0.0, t - start)
                    # ass 자막이 출력 시간 기준으로 나오도록 프레임 시각을 출력 타임라인으로 바꿔 넣는다
                    f.pts = int(round((out_off + rel) / vs.time_base))
                    graph.push(f)
                    while True:
                        try:
                            of = graph.pull()
                        except (av.error.BlockingIOError, av.error.EOFError):
                            break
                        last_of = of
                        emit_frames(of, float(of.pts * of.time_base))
                    if out_off + rel - last_p > 1.0:
                        last_p = out_off + rel
                        progress(0.95 * last_p / total)
                else:
                    if a_done:
                        continue
                    if t >= end:
                        a_done = True
                        continue
                    for r in res.resample(f):
                        arr = r.to_ndarray()
                        n = arr.shape[1]
                        ft = t  # 이 조각의 원본 시각
                        s0 = int(round((ft - start) * SR))  # 샷 시작 기준 샘플 위치
                        lo, hi = max(0, -s0), min(n, int(round(dur * SR)) - s0)
                        if hi > lo:
                            dst = int(round(out_off * SR)) + s0 + lo
                            k = min(hi - lo, total_samples - dst)
                            if k > 0:
                                abuf[:, dst:dst + k] = arr[:, lo:lo + k]
                        t += n / SR
            if v_done and a_done:
                break
        # 샷 끝까지 프레임이 모자라면 마지막 프레임으로 채운다
        if last_of is not None:
            emit_frames(last_of, out_end)
        out_off = out_end
    c.close()
    vpackets.extend(ov.encode())

    apackets = []
    if oa is not None:
        abuf = finish_audio(abuf, bounds, spec)
        for i in range(0, total_samples, 1024):
            chunk = np.ascontiguousarray(abuf[:, i:i + 1024])
            nf = av.AudioFrame.from_ndarray(chunk, format="fltp", layout="stereo")
            nf.sample_rate = SR
            nf.pts = i
            nf.time_base = Fraction(1, SR)
            apackets.extend(oa.encode(nf))
        apackets.extend(oa.encode())

    # 영상·소리 패킷을 시간순으로 섞어 기록
    def ptime(p):
        ts = p.dts if p.dts is not None else (p.pts or 0)
        return float(ts * p.time_base) if p.time_base else 0.0
    for p in sorted(vpackets + apackets, key=ptime):
        out.mux(p)
    out.close()
    os.replace(spec["out"] + ".part", spec["out"])
    progress(1)
    emit({"out": spec["out"], "frames": next_out, "seconds": round(next_out / fps, 2), "encoder": enc, "shots": len(shots)})


def cmd_cutout(a):
    """로고·사진 배경 자동 제거(누끼). 단색 배경이면 테두리 색을 지우고, 아니면 GrabCut으로 사람·물체를 남긴다."""
    from PIL import Image
    im = Image.open(a.input)
    im.load()
    rgba = im.convert("RGBA")
    full = os.path.splitext(a.out)[0] + "_full.png"
    rgba.save(full)
    arr = np.asarray(rgba)
    alpha0 = arr[..., 3]
    method = "keep"
    if (alpha0 < 250).mean() > 0.02:
        mask = alpha0.astype(np.float32) / 255  # 이미 투명 배경
    else:
        import cv2
        rgb = arr[..., :3]
        h, w = rgb.shape[:2]
        s = min(1.0, 900 / max(h, w))
        small = cv2.resize(rgb, (max(1, int(w * s)), max(1, int(h * s))), interpolation=cv2.INTER_AREA) if s < 1 else rgb.copy()
        sh_, sw_ = small.shape[:2]
        b = max(2, int(min(sh_, sw_) * 0.02))
        border = np.concatenate([small[:b].reshape(-1, 3), small[-b:].reshape(-1, 3), small[:, :b].reshape(-1, 3), small[:, -b:].reshape(-1, 3)]).astype(np.float32)
        bg = np.median(border, axis=0)
        near = np.linalg.norm(border - bg, axis=1) < 38
        if near.mean() > 0.85:
            # 단색(비슷한 색) 배경: 테두리에 이어진 배경색 영역만 지운다 (로고 안쪽의 같은 색은 남긴다)
            method = "solid"
            d = np.linalg.norm(small.astype(np.float32) - bg, axis=2)
            cand = (d < 42).astype(np.uint8)
            n, lab = cv2.connectedComponents(cand, connectivity=4)
            edge = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))) - {0}
            bgm = np.isin(lab, list(edge)) & (cand > 0)
            m = (~bgm).astype(np.float32)
            # 경계 부드럽게: 배경색과의 거리로 반투명 가장자리
            soft = np.clip((d - 20) / 30, 0, 1)
            edge_zone = cv2.dilate(bgm.astype(np.uint8), np.ones((3, 3), np.uint8)) & (~bgm).astype(np.uint8)
            m = np.where(edge_zone > 0, np.maximum(m * 0.0, soft), m)
        else:
            # 복잡한 배경: 가장자리를 배경으로 보고 GrabCut
            method = "grabcut"
            bgr = cv2.cvtColor(small, cv2.COLOR_RGB2BGR)
            bgd, fgd = np.zeros((1, 65), np.float64), np.zeros((1, 65), np.float64)
            mx, my = max(2, int(sw_ * 0.03)), max(2, int(sh_ * 0.03))
            # 사람 사진이면 얼굴을 찾아 "얼굴 + 그 아래 몸통"을 사람으로 잡고 시작한다 (배경과 옷 색이 비슷해도 덜 틀린다)
            faces = []
            try:
                # OpenCV는 한글 경로 파일을 못 열어서 내용을 읽어 메모리에서 불러온다
                with open(os.path.join(cv2.data.haarcascades, "haarcascade_frontalface_default.xml"), encoding="utf-8") as fp:
                    fs = cv2.FileStorage(fp.read(), cv2.FILE_STORAGE_READ | cv2.FILE_STORAGE_MEMORY)
                casc = cv2.CascadeClassifier()
                casc.read(fs.getFirstTopLevelNode())
                gray = cv2.equalizeHist(cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY))
                faces = casc.detectMultiScale(gray, 1.1, 5, minSize=(max(20, sw_ // 20),) * 2)
            except Exception:
                faces = []
            if len(faces):
                method = "person"
                gm = np.full((sh_, sw_), cv2.GC_PR_BGD, np.uint8)
                gm[:my], gm[-my:], gm[:, :mx], gm[:, -mx:] = cv2.GC_BGD, cv2.GC_BGD, cv2.GC_BGD, cv2.GC_BGD
                for (fx, fy, fw, fh) in faces:
                    cx = fx + fw // 2
                    # 머리(얼굴 위로 조금)~어깨~몸통: 얼굴 폭의 약 3배, 화면 아래까지
                    x0, x1 = max(mx, int(cx - fw * 2.2)), min(sw_ - mx, int(cx + fw * 2.2))
                    gm[max(my, int(fy - fh * 0.45)):sh_ - my, x0:x1] = cv2.GC_PR_FGD
                    bx0, bx1 = max(mx, int(cx - fw * 0.9)), min(sw_ - mx, int(cx + fw * 0.9))
                    gm[min(sh_ - my, int(fy + fh * 1.6)):sh_ - my, bx0:bx1] = cv2.GC_FGD  # 몸통 가운데
                    gm[fy + fh // 6:fy + fh * 5 // 6, fx + fw // 6:fx + fw * 5 // 6] = cv2.GC_FGD  # 얼굴 가운데
                cv2.grabCut(bgr, gm, None, bgd, fgd, 6, cv2.GC_INIT_WITH_MASK)
            else:
                gm = np.zeros((sh_, sw_), np.uint8)
                rect = (mx, my, sw_ - 2 * mx, sh_ - 2 * my)
                cv2.grabCut(bgr, gm, rect, bgd, fgd, 6, cv2.GC_INIT_WITH_RECT)
            fg = ((gm == cv2.GC_FGD) | (gm == cv2.GC_PR_FGD)).astype(np.uint8)
            fg = cv2.morphologyEx(fg, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
            n, lab, stats, _ = cv2.connectedComponentsWithStats(fg, connectivity=8)
            if n > 1:
                big = stats[1:, cv2.CC_STAT_AREA].max()
                keep = [i for i in range(1, n) if stats[i, cv2.CC_STAT_AREA] >= big * 0.08]
                fg = np.isin(lab, keep).astype(np.uint8)
            m = cv2.GaussianBlur(fg.astype(np.float32), (5, 5), 0)
        if s < 1:
            m = cv2.resize(m, (w, h), interpolation=cv2.INTER_LINEAR)
        mask = np.clip(m, 0, 1)
    out = arr.copy()
    out[..., 3] = (mask * alpha0.astype(np.float32)).clip(0, 255).astype(np.uint8) if method != "keep" else alpha0
    ys, xs = np.where(out[..., 3] > 12)
    if len(xs) < 20:
        out = arr.copy()  # 지울 게 없거나 전부 지워졌으면 원본 그대로
        method = "none"
        ys, xs = np.where(np.ones(arr.shape[:2], bool))
    crop = out[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    Image.fromarray(crop, "RGBA").save(a.out)
    emit({"out": a.out, "full": full, "method": method, "width": int(crop.shape[1]), "height": int(crop.shape[0]), "full_width": int(arr.shape[1]), "full_height": int(arr.shape[0])})


# ---------------------------------------------------------------- scan / sheet (주제로 찾기: 긴 영상을 듬성듬성 훑어보기)
def cmd_scan(a):
    """--times 의 각 시각(파트 안 초)으로 건너뛰어 한 장씩 저장. 이미 있는 장면은 건너뛴다."""
    os.makedirs(a.out, exist_ok=True)
    times = [float(x) for x in a.times.split(",") if x]
    ids = [int(x) for x in a.ids.split(",") if x]
    todo = [(i, t) for i, t in zip(ids, times) if not os.path.exists(os.path.join(a.out, f"s{i:05d}.jpg"))]
    done, failed = len(ids) - len(todo), 0
    if not todo:
        progress(1)
        emit({"done": done, "failed": 0})
        return
    c = open_src(a.url)
    vs = c.streams.video[0]
    for k, (i, t) in enumerate(todo):
        try:
            seek(c, t)
            got = None
            for packet in c.demux(vs):
                for f in packet.decode():
                    got = f
                    break
                if got is not None:
                    break
            if got is None:
                failed += 1
                continue
            img = got.to_image()
            h = round(img.height * a.width / img.width / 2) * 2
            img.resize((a.width, h)).save(os.path.join(a.out, f"s{i:05d}.jpg"), quality=78)
            done += 1
        except Exception:
            failed += 1
            try:  # 연결이 끊겼으면 다시 연다
                c.close()
            except Exception:
                pass
            c = open_src(a.url)
            vs = c.streams.video[0]
        progress((k + 1) / len(todo))
    c.close()
    emit({"done": done, "failed": failed})


def cmd_sheet(a):
    """훑어본 장면 여러 장을 번호를 붙여 한 장(격자)으로 모은다."""
    from PIL import Image, ImageDraw, ImageFont
    ids = [int(x) for x in a.ids.split(",") if x]
    cols, cw = a.cols, a.cell
    ch = cw * 9 // 16
    rows = max(1, math.ceil(len(ids) / cols))
    sheet = Image.new("RGB", (cols * cw, rows * ch), (20, 20, 20))
    try:
        font = ImageFont.truetype("arialbd.ttf", 30)
    except Exception:
        font = ImageFont.load_default()
    d = ImageDraw.Draw(sheet)
    for k, i in enumerate(ids):
        x, y = (k % cols) * cw, (k // cols) * ch
        p = os.path.join(a.dir, f"s{i:05d}.jpg")
        if os.path.exists(p):
            im = Image.open(p).convert("RGB")
            im.thumbnail((cw, ch))
            sheet.paste(im, (x + (cw - im.width) // 2, y + (ch - im.height) // 2))
        d.rectangle([x, y, x + cw - 1, y + ch - 1], outline=(0, 0, 0), width=2)
        label = str(i)
        tw = d.textlength(label, font=font)
        d.rectangle([x + 2, y + 2, x + 14 + tw, y + 40], fill=(255, 225, 0))
        d.text((x + 8, y + 4), label, fill=(0, 0, 0), font=font)
    sheet.save(a.out, quality=80)
    emit({"out": a.out, "count": len(ids)})


def video_frames(p, fps=30):
    c = av.open(p)
    s = c.streams.video[0]
    n = s.frames or (int(round(float(s.duration * s.time_base) * fps)) if s.duration else 0)
    if not n:
        n = sum(1 for _ in c.decode(video=0))
    c.close()
    return n


def cmd_probe(a):
    """완성 조각들의 길이(초) 합계."""
    counts = [video_frames(p) for p in a.input]
    emit({"seconds": round(sum(counts) / 30, 3), "each": [round(n / 30, 3) for n in counts]})


# ---------------------------------------------------------------- concat (모음 쇼츠: 완성된 조각 여러 개를 하나로)
def cmd_concat(a):
    """spec: {inputs:[mp4], out, fps, ass, fontsdir, transition: cut|flash|fade|whoosh, sfxdir, encoders}"""
    with open(a.spec, encoding="utf-8") as fp:
        spec = json.load(fp)
    if spec.get("ass"):
        os.chdir(os.path.dirname(os.path.abspath(spec["ass"])))
    fps = spec.get("fps", 30)
    W, H = spec.get("width", 1080), spec.get("height", 1920)
    trans = spec.get("transition", "flash")
    inputs = spec["inputs"]
    # 조각마다 길이(프레임 수)를 먼저 잰다
    counts = [video_frames(p, fps) for p in inputs]
    total = sum(counts)
    starts = [sum(counts[:i]) for i in range(len(counts))]

    out = av.open(spec["out"] + ".part", "w", format="mp4", options={"movflags": "+faststart"})
    enc = pick_encoder(spec.get("encoders", ["h264_nvenc", "libx264"]))
    ov = out.add_stream(enc, rate=fps)
    occ = ov.codec_context
    occ.width, occ.height, occ.pix_fmt = W, H, "yuv420p"
    occ.time_base = Fraction(1, fps)
    if enc == "libx264":
        occ.options = {"preset": "veryfast", "crf": "20"}
    elif enc == "h264_nvenc":
        occ.options = {"preset": "p5", "rc": "vbr", "cq": "21", "b": "0"}
    else:
        occ.bit_rate = 10_000_000
    oa = out.add_stream("aac", rate=SR)
    oa.codec_context.layout = "stereo"
    oa.codec_context.bit_rate = 192_000
    sub_graph = build_sub_graph(spec, fps)
    vpackets, n_out = [], 0
    TR = 6  # 전환 프레임 수

    def transition_gain(i, k, cnt):
        """조각 i의 k번째 프레임에 줄 (흰색 섞기, 어둡게) 비율."""
        if trans == "flash" and i > 0 and k < TR:
            return 0.85 * (1 - k / TR), 0
        if trans == "fade":
            if i > 0 and k < TR:
                return 0, 1 - k / TR
            if i < len(inputs) - 1 and k >= cnt - TR:
                return 0, (k - (cnt - TR) + 1) / TR
        return 0, 0

    for i, p in enumerate(inputs):
        c = av.open(p)
        c.streams.video[0].codec_context.thread_type = "AUTO"
        k = 0
        for f in c.decode(video=0):
            if k >= counts[i]:
                break
            white, dark = transition_gain(i, k, counts[i])
            if white or dark:
                img = f.to_ndarray(format="rgb24").astype(np.float32)
                if white:
                    img = img * (1 - white) + 255 * white
                if dark:
                    img = img * (1 - dark)
                nf = av.VideoFrame.from_ndarray(img.clip(0, 255).astype(np.uint8), format="rgb24").reformat(format="yuv420p")
            else:
                nf = f.reformat(width=W, height=H, format="yuv420p")
            nf.pts = n_out
            nf.time_base = Fraction(1, fps)
            frames = [nf]
            if sub_graph is not None:
                sub_graph.push(nf)
                frames = []
                while True:
                    try:
                        sf = sub_graph.pull()
                    except (av.error.BlockingIOError, av.error.EOFError):
                        break
                    sf.pts = n_out
                    sf.time_base = Fraction(1, fps)
                    frames.append(sf)
            for x in frames:
                vpackets.extend(ov.encode(x))
            n_out += 1
            k += 1
            if n_out % 30 == 0:
                progress(0.9 * n_out / max(1, total))
        c.close()
    vpackets.extend(ov.encode())

    # 소리: 조각마다 영상 길이에 맞춰 자르거나 채운 뒤 이어 붙인다
    parts = []
    for i, p in enumerate(inputs):
        want = int(round(counts[i] / fps * SR))
        buf = None
        try:
            buf = decode_audio(p)
        except Exception:
            buf = None
        if buf is None:
            buf = np.zeros((2, want), dtype=np.float32)
        buf = buf[:, :want]
        if buf.shape[1] < want:
            buf = np.pad(buf, ((0, 0), (0, want - buf.shape[1])))
        parts.append(buf)
    abuf = np.concatenate(parts, axis=1) if parts else np.zeros((2, 0), dtype=np.float32)
    bounds = [int(round(s / fps * SR)) for s in starts[1:]]
    sfx = []
    if trans in ("whoosh", "flash"):
        sfx = [{"t": max(0.0, s / fps - 0.2), "kind": "whoosh", "gain": 0.8} for s in starts[1:]]
    abuf = finish_audio(abuf, bounds, {"normalize": False, "sfx": sfx, "sfxdir": spec.get("sfxdir")})
    apackets = []
    for i in range(0, abuf.shape[1], 1024):
        chunk = np.ascontiguousarray(abuf[:, i:i + 1024])
        nf = av.AudioFrame.from_ndarray(chunk, format="fltp", layout="stereo")
        nf.sample_rate = SR
        nf.pts = i
        nf.time_base = Fraction(1, SR)
        apackets.extend(oa.encode(nf))
    apackets.extend(oa.encode())

    def ptime(p):
        ts = p.dts if p.dts is not None else (p.pts or 0)
        return float(ts * p.time_base) if p.time_base else 0.0
    for p in sorted(vpackets + apackets, key=ptime):
        out.mux(p)
    out.close()
    os.replace(spec["out"] + ".part", spec["out"])
    progress(1)
    emit({"out": spec["out"], "frames": n_out, "seconds": round(n_out / fps, 2), "encoder": enc, "pieces": len(inputs),
          "starts": [round(s / fps, 3) for s in starts]})


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("cutout")
    s.add_argument("--in", dest="input", required=True)
    s.add_argument("--out", required=True)
    s = sub.add_parser("sample")
    s.add_argument("--url", required=True)
    s.add_argument("--start", type=float, required=True)
    s.add_argument("--end", type=float, required=True)
    s.add_argument("--frames", type=int, default=8)
    s.add_argument("--width", type=int, default=480)
    s.add_argument("--out", required=True)
    s.add_argument("--audio", action="store_true")
    s = sub.add_parser("scan")
    s.add_argument("--url", required=True)
    s.add_argument("--times", required=True)
    s.add_argument("--ids", required=True)
    s.add_argument("--width", type=int, default=320)
    s.add_argument("--out", required=True)
    s = sub.add_parser("sheet")
    s.add_argument("--dir", required=True)
    s.add_argument("--ids", required=True)
    s.add_argument("--out", required=True)
    s.add_argument("--cols", type=int, default=4)
    s.add_argument("--cell", type=int, default=320)
    s = sub.add_parser("probe")
    s.add_argument("--in", dest="input", nargs="+", required=True)
    s = sub.add_parser("concat")
    s.add_argument("--spec", required=True)
    l = sub.add_parser("loudness")
    l.add_argument("--url", required=True)
    l.add_argument("--out", required=True)
    r = sub.add_parser("render")
    r.add_argument("--spec", required=True)
    a = ap.parse_args()
    try:
        {"sample": cmd_sample, "loudness": cmd_loudness, "render": cmd_render, "cutout": cmd_cutout, "scan": cmd_scan, "sheet": cmd_sheet, "concat": cmd_concat, "probe": cmd_probe}[a.cmd](a)
    except Exception as e:
        import traceback
        traceback.print_exc()
        emit({"error": f"{type(e).__name__}: {e}"})
        sys.exit(1)


if __name__ == "__main__":
    main()
