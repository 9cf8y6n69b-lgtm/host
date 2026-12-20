"""
Noir Shine at Stars - image engine.

* compose_avatar_banner(): يركّب الافتار (دائرة) على البنر (إطار) بنفس تصميم الصورة.
* compose_card():           يركّب الافتار داخل الكارد الجاهز (صورة العرض عند التنزيل).

كل الدوال تحافظ على الحركة: لو الافتار أو البنر GIF/APNG/WebP متحرك،
الناتج يطلع GIF متحرك. لو الاثنين ثابتين الناتج PNG.
كل شيء هنا متزامن (blocking)، فيُستدعى من asyncio.to_thread.
"""
from __future__ import annotations

import io
import math
from bisect import bisect_right
from dataclasses import dataclass, field
from itertools import accumulate
from pathlib import Path

from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageOps

Image.MAX_IMAGE_PIXELS = 60_000_000

LANCZOS = Image.Resampling.LANCZOS
BICUBIC = Image.Resampling.BICUBIC

FLATTEN_BG = (18, 18, 22)        # خلفية الصور الشفافة
RING_COLOR = (143, 178, 205)     # إطار فضي أزرق
MAX_SRC_FRAMES = 200             # أقصى عدد فريمات نقرأها من المصدر
MAX_SRC_SIDE = 1600              # نصغّر أي مصدر أكبر من كذا
MAX_OUT_FRAMES = 80              # أقصى فريمات في الـ GIF الناتج
MAX_LOOP_MS = 20_000             # أقصى طول للحركة
MIN_FRAME_MS = 20

BASE_W, BASE_H = 1200, 740       # مقاس الناتج الأساسي (نسبة تصميمك)

# هندسة الكارد (900x600)
CARD_CENTER = (170, 320)
CARD_RADIUS = 121
BADGE_CENTER = (256, 406)
BADGE_RADIUS = 27


class ImageError(Exception):
    """ملف غير صالح أو الناتج كبير أكثر من الحد."""


# --------------------------------------------------------------------------- #
# تحميل المصادر
# --------------------------------------------------------------------------- #
@dataclass
class Source:
    frames: list
    durations: list
    cum: list = field(init=False)

    def __post_init__(self) -> None:
        self.cum = list(accumulate(self.durations))

    @property
    def animated(self) -> bool:
        return len(self.frames) > 1

    @property
    def total(self) -> int:
        return self.cum[-1] if self.cum else 0


def probe(data: bytes) -> tuple[int, int, bool]:
    """يرجع (العرض، الطول، متحرك؟) بدون فك تشفير كامل."""
    try:
        with Image.open(io.BytesIO(data)) as im:
            return im.size[0], im.size[1], getattr(im, "n_frames", 1) > 1
    except Exception as exc:  # noqa: BLE001
        raise ImageError("invalid image") from exc


def _flatten(frame: Image.Image) -> Image.Image:
    frame = frame.convert("RGBA")
    alpha = frame.getchannel("A")
    if alpha.getextrema()[0] < 255:
        base = Image.new("RGB", frame.size, FLATTEN_BG)
        base.paste(frame, (0, 0), alpha)
        return base
    return frame.convert("RGB")


def load_source(data: bytes) -> Source:
    try:
        im = Image.open(io.BytesIO(data))
        n = getattr(im, "n_frames", 1)
        step = max(1, math.ceil(n / MAX_SRC_FRAMES))
        kept: list[list] = []
        for i in range(n):
            im.seek(i)
            dur = im.info.get("duration") or 100
            if dur < MIN_FRAME_MS:
                dur = 100
            if i % step == 0:
                src = ImageOps.exif_transpose(im) if n == 1 else im
                frame = _flatten(src)
                if max(frame.size) > MAX_SRC_SIDE:
                    frame.thumbnail((MAX_SRC_SIDE, MAX_SRC_SIDE), LANCZOS)
                kept.append([frame, dur])
            else:
                kept[-1][1] += dur
        if not kept:
            raise ImageError("empty image")
        return Source([k[0] for k in kept], [k[1] for k in kept])
    except ImageError:
        raise
    except Exception as exc:  # noqa: BLE001
        raise ImageError("invalid image") from exc


def pick_avatar_index(dim1: tuple[int, int], dim2: tuple[int, int]) -> int:
    """
    يحدد أي صورة هي الافتار: 0 للأولى و 1 للثانية.
    البنر عريض والافتار أقرب للمربع. لو النسبتين متقاربة: الأولى افتار.
    """
    r1 = dim1[0] / max(dim1[1], 1)
    r2 = dim2[0] / max(dim2[1], 1)
    if abs(math.log(r1 / r2)) < 0.12:
        return 0
    return 0 if r1 < r2 else 1


# --------------------------------------------------------------------------- #
# الخط الزمني للحركة
# --------------------------------------------------------------------------- #
def _index_at(src: Source, t: int) -> int:
    if not src.animated:
        return 0
    pos = t % src.total
    return min(bisect_right(src.cum, pos), len(src.frames) - 1)


def _timeline(a: Source, b: Source) -> list[tuple[int, int, int]]:
    """قائمة (فريم_الافتار، فريم_البنر، المدة_ms)."""
    if not (a.animated or b.animated):
        return [(0, 0, 0)]
    total = max(a.total if a.animated else 0, b.total if b.animated else 0)
    total = max(min(total, MAX_LOOP_MS), MIN_FRAME_MS * 2)

    bounds = {0}
    for s in (a, b):
        if not s.animated:
            continue
        off = 0
        while off < total:
            bounds.add(off)
            for c in s.cum[:-1]:
                if off + c < total:
                    bounds.add(off + c)
            off += s.total
    ordered = sorted(bounds)
    merged = [ordered[0]]
    for t in ordered[1:]:
        if t - merged[-1] >= MIN_FRAME_MS:
            merged.append(t)
    if len(merged) > MAX_OUT_FRAMES:
        step = max(MIN_FRAME_MS, math.ceil(total / MAX_OUT_FRAMES / 10) * 10)
        merged = list(range(0, total, step))

    out = []
    for i, t in enumerate(merged):
        end = merged[i + 1] if i + 1 < len(merged) else total
        out.append((_index_at(a, t), _index_at(b, t), max(end - t, MIN_FRAME_MS)))
    return out


def _thin(steps: list[tuple[int, int, int]], k: int) -> list[tuple[int, int, int]]:
    if k <= 1:
        return steps
    out = []
    for i in range(0, len(steps), k):
        group = steps[i:i + k]
        out.append((group[0][0], group[0][1], sum(g[2] for g in group)))
    return out


# --------------------------------------------------------------------------- #
# أدوات الرسم
# --------------------------------------------------------------------------- #
def _mask(size: tuple[int, int], painter, ss: int = 4) -> Image.Image:
    big = Image.new("L", (size[0] * ss, size[1] * ss), 0)
    painter(ImageDraw.Draw(big), ss)
    return big.resize(size, LANCZOS)


class _Layout:
    """تصميم الافتار + البنر (مأخوذ من صورة المثال)."""

    def __init__(self, scale: float) -> None:
        s = scale
        self.W, self.H = round(BASE_W * s), round(BASE_H * s)
        x0, y0, x1, y1 = (round(v * s) for v in (58, 89, 1144, 466))
        self.box = (x0, y0, x1, y1)
        self.rw, self.rh = x1 - x0, y1 - y0
        radius = round(44 * s)
        bw = max(3, round(7 * s))
        self.cr = round(186 * s)
        self.cc = (round(301 * s), round(462 * s))
        cx, cy, cr = self.cc[0], self.cc[1], self.cr
        W, H = self.W, self.H

        self.rect_mask = _mask(
            (self.rw, self.rh),
            lambda d, ss: d.rounded_rectangle(
                (0, 0, self.rw * ss - 1, self.rh * ss - 1), radius=radius * ss, fill=255),
        )

        def frame_ring(d, ss):
            d.rounded_rectangle((x0 * ss, y0 * ss, x1 * ss - 1, y1 * ss - 1),
                                radius=radius * ss, fill=255)
            d.rounded_rectangle(((x0 + bw) * ss, (y0 + bw) * ss, (x1 - bw) * ss - 1, (y1 - bw) * ss - 1),
                                radius=max(1, radius - bw) * ss, fill=0)

        def circle_ring(d, ss):
            d.ellipse(((cx - cr) * ss, (cy - cr) * ss, (cx + cr) * ss - 1, (cy + cr) * ss - 1), fill=255)
            ir = cr - bw
            d.ellipse(((cx - ir) * ss, (cy - ir) * ss, (cx + ir) * ss - 1, (cy + ir) * ss - 1), fill=0)

        self.frame_ring = _mask((W, H), frame_ring)
        self.circle_ring = _mask((W, H), circle_ring)
        self.circle_mask = _mask(
            (2 * cr, 2 * cr),
            lambda d, ss: d.ellipse((0, 0, 2 * cr * ss - 1, 2 * cr * ss - 1), fill=255),
        )
        self.ring_img = Image.new("RGB", (W, H), RING_COLOR)


def _prep_banner(L: _Layout, img: Image.Image):
    small = ImageOps.fit(img, (max(16, L.W // 4), max(16, L.H // 4)), method=BICUBIC)
    small = small.filter(ImageFilter.GaussianBlur(2.2))
    bg = small.resize((L.W, L.H), BICUBIC)
    bg = ImageEnhance.Brightness(bg).enhance(0.55)
    rect = ImageOps.fit(img, (L.rw, L.rh), method=LANCZOS)
    return bg, rect


def _prep_avatar(L: _Layout, img: Image.Image) -> Image.Image:
    return ImageOps.fit(img, (2 * L.cr, 2 * L.cr), method=LANCZOS, centering=(0.5, 0.4))


def _frame(L: _Layout, bg: Image.Image, rect: Image.Image, av: Image.Image) -> Image.Image:
    canvas = bg.copy()
    canvas.paste(rect, L.box[:2], L.rect_mask)
    canvas.paste(L.ring_img, (0, 0), L.frame_ring)
    canvas.paste(av, (L.cc[0] - L.cr, L.cc[1] - L.cr), L.circle_mask)
    canvas.paste(L.ring_img, (0, 0), L.circle_ring)
    return canvas


def _cached(cache: dict, src: Source, idx: int, fn, L):
    if not src.animated:
        if 0 not in cache:
            cache[0] = fn(L, src.frames[0])
        return cache[0]
    return fn(L, src.frames[idx])


def _png(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, "PNG", optimize=True)
    return buf.getvalue()


def _jpeg(img: Image.Image, quality: int) -> bytes:
    buf = io.BytesIO()
    img.convert("RGB").save(buf, "JPEG", quality=quality, optimize=True)
    return buf.getvalue()


def _to_palette(img: Image.Image, dither: bool) -> Image.Image:
    pal = img.quantize(colors=256, method=Image.Quantize.FASTOCTREE)
    if dither:
        return img.quantize(palette=pal, dither=Image.Dither.FLOYDSTEINBERG)
    return pal


def _gif(frames: list[Image.Image], durations: list[int]) -> bytes:
    buf = io.BytesIO()
    frames[0].save(buf, format="GIF", save_all=True, append_images=frames[1:],
                   duration=durations, loop=0, optimize=False, disposal=1)
    return buf.getvalue()


# --------------------------------------------------------------------------- #
# الواجهات العامة
# --------------------------------------------------------------------------- #
def compose_avatar_banner(avatar_data: bytes, banner_data: bytes,
                          max_bytes: int = 8_000_000) -> tuple[bytes, str]:
    """يرجع (bytes, امتداد) - png للثابت و gif للمتحرك."""
    av = load_source(avatar_data)
    bn = load_source(banner_data)
    steps = _timeline(av, bn)

    # ---- ثابت ----
    if len(steps) == 1 and not (av.animated or bn.animated):
        for scale in (1.0, 0.8, 0.6, 0.45):
            L = _Layout(scale)
            bg, rect = _prep_banner(L, bn.frames[0])
            img = _frame(L, bg, rect, _prep_avatar(L, av.frames[0]))
            data = _png(img)
            if len(data) <= max_bytes:
                return data, "png"
            data = _jpeg(img, 90)
            if len(data) <= max_bytes:
                return data, "jpg"
        raise ImageError("result too large")

    # ---- متحرك ----
    attempts = [(0.8, 1, True), (0.65, 1, False), (0.5, 2, False), (0.4, 2, False), (0.3, 3, False)]
    for scale, thin, dither in attempts:
        L = _Layout(scale)
        use = _thin(steps, thin)
        ca: dict = {}
        cb: dict = {}
        frames, durs = [], []
        for ia, ib, dur in use:
            bg, rect = _cached(cb, bn, ib, _prep_banner, L)
            a_img = _cached(ca, av, ia, _prep_avatar, L)
            frames.append(_to_palette(_frame(L, bg, rect, a_img), dither))
            durs.append(dur)
        data = _gif(frames, durs)
        if len(data) <= max_bytes:
            return data, "gif"
    raise ImageError("result too large")


def compose_card(template_path: Path | str, avatar_data: bytes,
                 max_bytes: int = 8_000_000) -> tuple[bytes, str]:
    """يركّب الافتار داخل الكارد، ويحافظ على حركة الافتار."""
    tpl = Image.open(template_path).convert("RGB")
    av = load_source(avatar_data)
    cx, cy = CARD_CENTER
    r = CARD_RADIUS
    br = BADGE_RADIUS
    bx, by = BADGE_CENTER

    circle_mask = _mask((2 * r, 2 * r),
                        lambda d, ss: d.ellipse((0, 0, 2 * r * ss - 1, 2 * r * ss - 1), fill=255))
    badge_mask = _mask((2 * br, 2 * br),
                       lambda d, ss: d.ellipse((0, 0, 2 * br * ss - 1, 2 * br * ss - 1), fill=255))
    badge_patch = tpl.crop((bx - br, by - br, bx + br, by + br))

    def build(frame: Image.Image) -> Image.Image:
        base = tpl.copy()
        a = ImageOps.fit(frame, (2 * r, 2 * r), method=LANCZOS, centering=(0.5, 0.4))
        base.paste(a, (cx - r, cy - r), circle_mask)
        base.paste(badge_patch, (bx - br, by - br), badge_mask)  # علامة الحالة فوق الافتار
        return base

    if not av.animated:
        data = _png(build(av.frames[0]))
        if len(data) <= max_bytes:
            return data, "png"
        return _jpeg(build(av.frames[0]), 88), "jpg"

    idx = list(range(len(av.frames)))
    durs = list(av.durations)
    k = max(1, math.ceil(len(idx) / MAX_OUT_FRAMES))
    for attempt in range(3):
        step = k + attempt
        frames, d_out = [], []
        for i in range(0, len(idx), step):
            frames.append(_to_palette(build(av.frames[idx[i]]), attempt == 0))
            d_out.append(sum(durs[i:i + step]))
        data = _gif(frames, d_out)
        if len(data) <= max_bytes:
            return data, "gif"
    raise ImageError("result too large")
