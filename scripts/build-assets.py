#!/usr/bin/env python3
"""
Builds RainMaker (Value Val) production assets using:
  - Main character (default): Option C — Value-Based Valentina (The Product Queenpin)
  - Companion persona:        Option A — Value-Based Valentino (The Deal-Closer Shark)

Supports 3 positive, outcome-oriented tagline presets (--tagline 1|2|3, default 1):
  1: VERIFIED: VALUABLE  ·  FOCUSED  ·  MEASURED
  2: VERIFIED: FOCUSED  ·  HIGH-IMPACT  ·  MEASURED
  3: VERIFIED: USER-FIRST  ·  FOCUSED  ·  PROVEN
"""

import argparse
import base64
import io
import math
import os
import shutil
import subprocess
from pathlib import Path
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont, ImageOps

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
ICONS_DIR = ASSETS / "icons"

TAGLINE_PRESETS = {
    1: {
        "name": "Option 1 (Recommended — Direct 3-Gate Triad): VALUABLE · FOCUSED · MEASURED",
        "badge_segments": [
            ("VALUABLE", (34, 197, 94, 255)),
            ("  ·  ", (120, 138, 128, 255)),
            ("FOCUSED", (56, 189, 248, 255)),
            ("  ·  ", (120, 138, 128, 255)),
            ("MEASURED", (245, 158, 11, 255)),
        ],
        "svg_title": "RainMaker Verified — Valuable · Focused · Measured",
        "svg_aria": "RainMaker Verified: Valuable, Focused, Measured",
        "seal_header": "SCOPED & VERIFIED WITH RAINMAKER",
        "seal_headline": "OUTCOME-FOCUSED · VALUE VERIFIED",
        "seal_checks": [
            "Real User Value: solves acute pain, 0 vanity features",
            "Focused Scope: 100% effort on the core outcome",
            "Priority Triage: trust & data risks resolved first",
            "Measured Impact: engineering spend tied to live proof",
        ],
        "seal_pill": "VERIFIED: VALUABLE   ·   FOCUSED   ·   MEASURED",
        "seal_footer": "· Focused on outcomes that move the needle before shipping",
    },
    2: {
        "name": "Option 2 (Product Momentum & Leverage): FOCUSED · HIGH-IMPACT · MEASURED",
        "badge_segments": [
            ("FOCUSED SCOPE", (34, 197, 94, 255)),
            ("  ·  ", (120, 138, 128, 255)),
            ("HIGH IMPACT", (56, 189, 248, 255)),
            ("  ·  ", (120, 138, 128, 255)),
            ("MEASURED ROI", (245, 158, 11, 255)),
        ],
        "svg_title": "RainMaker Verified — Focused Scope · High Impact · Measured ROI",
        "svg_aria": "RainMaker Verified: Focused Scope, High Impact, Measured ROI",
        "seal_header": "BUILT & VERIFIED WITH RAINMAKER",
        "seal_headline": "HIGH-LEVERAGE PRODUCT VERIFIED",
        "seal_checks": [
            "High-Impact Wedge: targets real user & market leverage",
            "Focused Execution: zero distractions or scope drift",
            "Safety First: trust-boundary & data risks prioritized",
            "Measured Delivery: verified by code, UX, and chaos proof",
        ],
        "seal_pill": "VERIFIED: FOCUSED   ·   HIGH-IMPACT   ·   MEASURED",
        "seal_footer": "· Built for real user outcomes, not engineering theater",
    },
    3: {
        "name": "Option 3 (Customer-Obsessed & Universal): USER-FIRST · FOCUSED · PROVEN",
        "badge_segments": [
            ("USER-FIRST", (34, 197, 94, 255)),
            ("  ·  ", (120, 138, 128, 255)),
            ("FOCUSED", (56, 189, 248, 255)),
            ("  ·  ", (120, 138, 128, 255)),
            ("PROVEN ROI", (245, 158, 11, 255)),
        ],
        "svg_title": "RainMaker Verified — User-First · Focused · Proven ROI",
        "svg_aria": "RainMaker Verified: User-First, Focused, Proven ROI",
        "seal_header": "BUILT & VERIFIED WITH RAINMAKER",
        "seal_headline": "PRODUCT & OUTCOME VERIFIED",
        "seal_checks": [
            "User-First Value: clear problem, fast time-to-value",
            "Focused Roadmap: ships what matters, skips the noise",
            "Resilient by Default: P0 trust & data checks enforced",
            "Proven Outcome: every token dollar tied to live proof",
        ],
        "seal_pill": "VERIFIED: USER-FIRST   ·   FOCUSED   ·   PROVEN",
        "seal_footer": "· Every feature and token dollar tied to proven user value",
    },
}


def load_mono_font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont:
    candidates = [
        "/System/Library/Fonts/SFNSMono.ttf",
        "/System/Library/Fonts/Menlo.ttc",
        "/System/Library/Fonts/Monaco.ttf",
        "/Library/Fonts/Courier New Bold.ttf" if bold else "/Library/Fonts/Courier New.ttf",
        "/System/Library/Fonts/Supplemental/Courier New Bold.ttf" if bold else "/System/Library/Fonts/Supplemental/Courier New.ttf",
    ]
    for c in candidates:
        if os.path.exists(c):
            try:
                idx = 1 if (bold and c.endswith(".ttc")) else 0
                return ImageFont.truetype(c, size=size, index=idx)
            except Exception:
                try:
                    return ImageFont.truetype(c, size=size)
                except Exception:
                    continue
    return ImageFont.load_default()


def draw_star(draw: ImageDraw.ImageDraw, cx: float, cy: float, r_outer: float, r_inner: float, fill: tuple):
    pts = []
    for i in range(10):
        ang = -math.pi / 2 + i * math.pi / 5
        r = r_outer if i % 2 == 0 else r_inner
        pts.append((cx + r * math.cos(ang), cy + r * math.sin(ang)))
    draw.polygon(pts, fill=fill)


def draw_check(draw: ImageDraw.ImageDraw, x: float, y: float, size: float, color: tuple, width: int = 2):
    p1 = (x, y + size * 0.55)
    p2 = (x + size * 0.38, y + size * 0.88)
    p3 = (x + size * 0.95, y + size * 0.15)
    draw.line([p1, p2, p3], fill=color, width=width, joint="curve")


def extract_ink_and_sticker(src_path: Path, sticker_radius: int = 14) -> tuple[Image.Image, Image.Image, Image.Image]:
    raw = Image.open(src_path).convert("L")
    lut = []
    for i in range(256):
        if i > 225:
            lut.append(255)
        elif i < 55:
            lut.append(0)
        else:
            val = int((i - 55) * 255 / (225 - 55))
            lut.append(max(0, min(255, val)))
    gray = raw.point(lut)
    inv = ImageOps.invert(gray)

    bbox = inv.point(lambda p: 255 if p > 25 else 0).getbbox()
    if bbox:
        pad = int(max(raw.size) * 0.04)
        x0 = max(0, bbox[0] - pad)
        y0 = max(0, bbox[1] - pad)
        x1 = min(raw.width, bbox[2] + pad)
        y1 = min(raw.height, bbox[3] + pad)
        gray = gray.crop((x0, y0, x1, y1))
        inv = inv.crop((x0, y0, x1, y1))

    w, h = gray.size
    side = int(max(w, h) * 1.12)
    sq_gray = Image.new("L", (side, side), 255)
    ox = (side - w) // 2
    oy = (side - h) // 2
    sq_gray.paste(gray, (ox, oy))
    sq_inv = ImageOps.invert(sq_gray)

    clean_white = Image.merge("RGBA", (sq_gray, sq_gray, sq_gray, Image.new("L", (side, side), 255)))
    zero = Image.new("L", (side, side), 0)
    transparent_ink = Image.merge("RGBA", (zero, zero, zero, sq_inv))

    binary_ink = sq_inv.point(lambda p: 255 if p > 32 else 0)
    closed = binary_ink.filter(ImageFilter.GaussianBlur(radius=6)).point(lambda p: 255 if p > 35 else 0)
    flood = closed.copy()
    ImageDraw.floodfill(flood, (0, 0), 128)
    ImageDraw.floodfill(flood, (side - 1, 0), 128)
    ImageDraw.floodfill(flood, (0, side - 1), 128)
    ImageDraw.floodfill(flood, (side - 1, side - 1), 128)
    interior = flood.point(lambda p: 0 if p == 128 else 255)
    base_mask = ImageChops.lighter(binary_ink, interior)

    rad_blur = base_mask.filter(ImageFilter.GaussianBlur(radius=sticker_radius * 0.65))
    hard_halo = rad_blur.point(lambda p: 255 if p > 18 else 0)
    sticker_mask = hard_halo.filter(ImageFilter.GaussianBlur(radius=1.2)).point(
        lambda p: 255 if p > 110 else int(p * 2.3) if p > 15 else 0
    )

    white_layer = Image.new("RGBA", (side, side), (242, 246, 243, 0))
    white_layer.putalpha(sticker_mask)
    sticker_dark = Image.alpha_composite(white_layer, transparent_ink)

    return clean_white, transparent_ink, sticker_dark


def png_to_data_uri(img: Image.Image) -> str:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def wrap_svg_with_png(png_img: Image.Image, width: int, height: int, title: str, aria: str) -> str:
    uri = png_to_data_uri(png_img)
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" '
        f'viewBox="0 0 {width} {height}" role="img" aria-label="{aria}">\n'
        f'  <title>{title}</title>\n'
        f'  <image href="{uri}" x="0" y="0" width="{width}" height="{height}"/>\n'
        f'</svg>\n'
    )


def build_badge_png(sticker_img: Image.Image, preset_id: int = 1) -> Image.Image:
    preset = TAGLINE_PRESETS[preset_id]
    W, H = 912, 56
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    bg_left = (11, 17, 14, 255)
    bg_right = (17, 27, 22, 255)
    border_col = (110, 231, 155, 220)
    divider_x = 244
    title = "RAINMAKER"
    dot_col = (239, 68, 68, 255)
    segments = preset["badge_segments"]

    draw.rounded_rectangle([1, 1, W - 2, H - 2], radius=12, fill=bg_right, outline=border_col, width=2)
    left_mask = Image.new("L", (W, H), 0)
    lm_draw = ImageDraw.Draw(left_mask)
    lm_draw.rounded_rectangle([2, 2, W - 3, H - 3], radius=11, fill=255)
    lm_draw.rectangle([divider_x, 0, W, H], fill=0)
    left_layer = Image.new("RGBA", (W, H), bg_left)
    img.paste(left_layer, (0, 0), left_mask)
    draw.line([(divider_x, 2), (divider_x, H - 3)], fill=border_col, width=2)

    head_h = 46
    head = sticker_img.resize((head_h, head_h), Image.Resampling.LANCZOS)
    img.alpha_composite(head, (12, (H - head_h) // 2))
    draw.ellipse([48, 37, 58, 47], fill=dot_col)

    font_title = load_mono_font(22, bold=True)
    font_seg = load_mono_font(20, bold=True)
    draw.text((70, 16), title, fill=(240, 246, 242, 255), font=font_title)

    cx = divider_x + 22
    draw_check(draw, cx, 19, 16, (34, 197, 94, 255), width=3)
    cx += 26
    for text, col in segments:
        draw.text((cx, 17), text, fill=col, font=font_seg)
        bbox = draw.textbbox((cx, 17), text, font=font_seg)
        cx = bbox[2]

    return img


def build_seal_png(sticker_img: Image.Image, preset_id: int = 1) -> Image.Image:
    preset = TAGLINE_PRESETS[preset_id]
    W, H = 660, 316
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    outer_border = (34, 197, 94, 255)
    inner_border = (245, 158, 11, 140)
    header_bg = (19, 34, 26, 255)
    header_col = (34, 197, 94, 255)
    header_text = preset["seal_header"]
    dot_col = (239, 68, 68, 255)
    headline = preset["seal_headline"]
    checks = preset["seal_checks"]
    pill_text = preset["seal_pill"]
    pill_col = (245, 158, 11, 255)
    footer_left = "openasocket/RainMaker"
    footer_right = preset["seal_footer"]

    draw.rounded_rectangle([2, 2, W - 3, H - 3], radius=24, fill=(10, 15, 12, 255), outline=outer_border, width=3)
    draw.rounded_rectangle([8, 8, W - 9, H - 9], radius=20, fill=(13, 19, 16, 255), outline=inner_border, width=1)
    draw.rounded_rectangle([14, 14, W - 15, 56], radius=14, fill=header_bg)

    f_header = load_mono_font(17, bold=True)
    f_head = load_mono_font(20, bold=True)
    f_check = load_mono_font(12, bold=False)
    f_pill = load_mono_font(13, bold=True)
    f_foot_b = load_mono_font(13, bold=True)
    f_foot = load_mono_font(12, bold=False)

    draw_star(draw, 35, 35, 7, 3.2, header_col)
    draw.text((54, 25), header_text, fill=header_col, font=f_header)
    hb = draw.textbbox((54, 25), header_text, font=f_header)
    draw_star(draw, hb[2] + 18, 35, 7, 3.2, header_col)
    draw.ellipse([W - 48, 25, W - 28, 45], fill=dot_col)

    char_size = 166
    char_resized = sticker_img.resize((char_size, char_size), Image.Resampling.LANCZOS)
    img.alpha_composite(char_resized, (16, 72))

    rx = 188
    draw.text((rx, 72), headline, fill=(240, 246, 242, 255), font=f_head)

    cy = 106
    for line in checks:
        draw_check(draw, rx, cy + 2, 11, outer_border, width=2)
        draw.text((rx + 18, cy), line, fill=(196, 212, 202, 255), font=f_check)
        cy += 25

    pill_box = [rx, 212, W - 24, 250]
    draw.rounded_rectangle(pill_box, radius=10, fill=(22, 24, 15, 255), outline=pill_col, width=2)
    draw.text((rx + 14, 224), pill_text, fill=pill_col, font=f_pill)

    draw.line([(24, 270), (W - 24, 270)], fill=(34, 197, 94, 90), width=1)
    draw.text((24, 283), footer_left, fill=(56, 189, 248, 255), font=f_foot_b)
    fb = draw.textbbox((24, 283), footer_left, font=f_foot_b)
    draw.text((fb[2] + 8, 284), footer_right, fill=(138, 154, 144, 255), font=f_foot)

    return img


def build_tagline_comparison_sheet(c_sticker: Image.Image) -> Image.Image:
    W, H = 1420, 1080
    sheet = Image.new("RGBA", (W, H), (11, 16, 13, 255))
    draw = ImageDraw.Draw(sheet)
    f_title = load_mono_font(22, bold=True)
    f_lbl = load_mono_font(16, bold=True)

    draw.text((28, 20), "RAINMAKER (VALUE VAL) — FOCUSED TAGLINE & FRAMING OPTIONS", fill=(34, 197, 94, 255), font=f_title)

    y = 66
    for pid in (1, 2, 3):
        preset = TAGLINE_PRESETS[pid]
        draw.rounded_rectangle([24, y, W - 24, y + 318], radius=16, fill=(16, 23, 19, 255), outline=(34, 197, 94, 150), width=1)
        draw.text((42, y + 14), preset["name"], fill=(245, 158, 11, 255), font=f_lbl)

        b_img = build_badge_png(c_sticker, preset_id=pid).resize((684, 42), Image.Resampling.LANCZOS)
        sheet.alpha_composite(b_img, (42, y + 54))
        draw.text((42, y + 114), f"Pill Badge:  ✓ {' · '.join(s[0] for s in preset['badge_segments'] if '·' not in s[0])}", fill=(196, 212, 202, 255), font=load_mono_font(14))
        draw.text((42, y + 144), f"Seal Header: {preset['seal_header']}", fill=(196, 212, 202, 255), font=load_mono_font(14))
        draw.text((42, y + 174), f"Seal Title:  {preset['seal_headline']}", fill=(196, 212, 202, 255), font=load_mono_font(14))
        draw.text((42, y + 204), f"Seal Pill:   {preset['seal_pill']}", fill=(245, 158, 11, 255), font=load_mono_font(14, bold=True))
        draw.text((42, y + 234), f"Footer:      openasocket/RainMaker {preset['seal_footer']}", fill=(142, 158, 148, 255), font=load_mono_font(13))

        s_img = build_seal_png(c_sticker, preset_id=pid).resize((570, 273), Image.Resampling.LANCZOS)
        sheet.alpha_composite(s_img, (804, y + 28))
        y += 334

    return sheet


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--tagline", type=int, choices=[1, 2, 3], default=2, help="Tagline preset (1, 2, or 3)")
    parser.add_argument("--preview-sheet", action="store_true", help="Also generate assets/tagline-options-preview.png")
    args = parser.parse_args()

    c_white = Image.open(ASSETS / "valentina.png").convert("RGBA")
    c_sticker = Image.open(ASSETS / "valentina-dark.png").convert("RGBA")
    a_sticker = Image.open(ASSETS / "valentino-dark.png").convert("RGBA")

    preset = TAGLINE_PRESETS[args.tagline]

    badge_c = build_badge_png(c_sticker, preset_id=args.tagline)
    badge_c.save(ASSETS / "badge.png")
    (ASSETS / "badge.svg").write_text(
        wrap_svg_with_png(badge_c, 456, 28, preset["svg_title"], preset["svg_aria"]),
        encoding="utf-8",
    )

    badge_a = build_badge_png(a_sticker, preset_id=args.tagline)
    badge_a.save(ASSETS / "badge-valentino.png")
    (ASSETS / "badge-valentino.svg").write_text(
        wrap_svg_with_png(badge_a, 456, 28, preset["svg_title"], preset["svg_aria"]),
        encoding="utf-8",
    )

    seal_c = build_seal_png(c_sticker, preset_id=args.tagline)
    seal_c.save(ASSETS / "seal.png")
    (ASSETS / "seal.svg").write_text(
        wrap_svg_with_png(seal_c, 380, 182, preset["svg_title"], preset["svg_aria"]),
        encoding="utf-8",
    )

    seal_a = build_seal_png(a_sticker, preset_id=args.tagline)
    seal_a.save(ASSETS / "seal-valentino.png")
    (ASSETS / "seal-valentino.svg").write_text(
        wrap_svg_with_png(seal_a, 380, 182, preset["svg_title"], preset["svg_aria"]),
        encoding="utf-8",
    )

    if args.preview_sheet:
        sheet = build_tagline_comparison_sheet(c_sticker)
        sheet.save(ASSETS / "tagline-options-preview.png")

    print(f"Updated badges and seals with Tagline Preset {args.tagline}: {preset['seal_pill']}")


if __name__ == "__main__":
    main()
