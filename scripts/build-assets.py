#!/usr/bin/env python3
"""
Builds RainMaker (Value Val) production assets in Dual Executive Themes:
  - Executive Daylight (Light Mode): Crisp editorial ivory (#FAF8F2), boardroom navy (#0F1E36),
    venture emerald (#059669), and executive gold (#D97706).
  - After-Hours Boardroom Dark (Dark Mode): Deep midnight navy (#0B1324 / #121F36),
    emerald (#10B981), and warm venture gold (#F59E0B).

Personas:
  - Main character (default): Option C — Value-Based Valentina (The Product Queenpin)
  - Companion persona:        Option A — Value-Based Valentino (The Deal-Closer Shark)
"""

import argparse
import base64
import io
import math
import os
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"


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


def build_badge_png(sticker_img: Image.Image, dark: bool = False) -> Image.Image:
    """
    Renders the 912x56 (456x28 2x Retina) RainMaker Pill Badge in either:
      - Executive Daylight (dark=False): Boardroom navy left cap + editorial ivory right pill, gold/emerald border
      - After-Hours Boardroom Dark (dark=True): Deep midnight navy left cap + navy-slate right pill, gold/emerald border
    """
    W, H = 912, 56
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    divider_x = 244
    title = "RAINMAKER"

    if dark:
        bg_left = (11, 19, 36, 255)      # Midnight boardroom navy
        bg_right = (18, 31, 54, 255)     # After-hours slate navy
        border_col = (217, 119, 6, 235)  # Executive gold
        dot_col = (245, 158, 11, 255)    # Venture gold dot
        check_col = (16, 185, 129, 255)
        segments = [
            ("FOCUSED SCOPE", (16, 185, 129, 255)),
            ("  ·  ", (148, 163, 184, 255)),
            ("HIGH IMPACT", (245, 158, 11, 255)),
            ("  ·  ", (148, 163, 184, 255)),
            ("MEASURED ROI", (96, 165, 250, 255)),
        ]
    else:
        bg_left = (15, 30, 54, 255)      # Deep executive navy cap
        bg_right = (250, 248, 242, 255)  # Crisp editorial ivory
        border_col = (180, 83, 9, 235)   # Rich executive gold border
        dot_col = (217, 119, 6, 255)     # Executive gold dot
        check_col = (4, 120, 87, 255)    # Deep venture emerald
        segments = [
            ("FOCUSED SCOPE", (4, 120, 87, 255)),
            ("  ·  ", (100, 116, 139, 255)),
            ("HIGH IMPACT", (180, 83, 9, 255)),
            ("  ·  ", (100, 116, 139, 255)),
            ("MEASURED ROI", (15, 30, 54, 255)),
        ]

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
    draw.text((70, 16), title, fill=(250, 248, 242, 255), font=font_title)

    cx = divider_x + 22
    draw_check(draw, cx, 19, 16, check_col, width=3)
    cx += 26
    for text, col in segments:
        draw.text((cx, 17), text, fill=col, font=font_seg)
        bbox = draw.textbbox((cx, 17), text, font=font_seg)
        cx = bbox[2]

    return img


def build_seal_png(clean_white: Image.Image, sticker_img: Image.Image, dark: bool = False) -> Image.Image:
    """
    Renders the 660x316 (380x182 SVG) Verification Seal Card in either:
      - Executive Daylight (dark=False): Editorial ivory card (#FAF8F2), boardroom navy banner (#0F1E36),
        emerald (#047857) & gold (#B45309) accents.
      - After-Hours Boardroom Dark (dark=True): Deep midnight navy card (#0B1324), slate-navy banner (#15233D),
        emerald (#10B981) & warm gold (#F59E0B) accents.
    """
    W, H = 660, 316
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    header_text = "BUILT & VERIFIED WITH RAINMAKER"
    headline = "HIGH-LEVERAGE PRODUCT VERIFIED"
    checks = [
        "High-Impact Wedge: targets real user & market leverage",
        "Focused Execution: zero distractions or scope drift",
        "Safety First: trust-boundary & data risks prioritized",
        "Measured Delivery: verified by code, UX, and chaos proof",
    ]
    pill_text = "VERIFIED: FOCUSED   ·   HIGH-IMPACT   ·   MEASURED"
    footer_left = "openasocket/RainMaker"
    footer_right = "· Built for real user outcomes, not engineering theater"

    if dark:
        card_bg = (11, 19, 36, 255)
        inner_bg = (15, 25, 46, 255)
        outer_border = (217, 119, 6, 255)
        inner_border = (16, 185, 129, 150)
        header_bg = (21, 35, 61, 255)
        header_col = (245, 158, 11, 255)
        dot_col = (16, 185, 129, 255)
        headline_col = (248, 250, 252, 255)
        check_icon_col = (16, 185, 129, 255)
        check_text_col = (203, 213, 225, 255)
        pill_bg = (23, 32, 48, 255)
        pill_col = (245, 158, 11, 255)
        divider_col = (217, 119, 6, 90)
        foot_left_col = (96, 165, 250, 255)
        foot_right_col = (148, 163, 184, 255)
        portrait_src = sticker_img
    else:
        card_bg = (250, 248, 242, 255)     # Crisp editorial ivory
        inner_bg = (255, 253, 249, 255)    # Warm ivory paper
        outer_border = (15, 30, 54, 255)   # Deep boardroom navy
        inner_border = (180, 83, 9, 170)   # Executive gold inner trim
        header_bg = (15, 30, 54, 255)      # Deep boardroom navy banner
        header_col = (251, 191, 36, 255)   # Gold banner lettering
        dot_col = (16, 185, 129, 255)      # Emerald active indicator
        headline_col = (15, 30, 54, 255)   # Deep boardroom navy headline
        check_icon_col = (4, 120, 87, 255) # Venture emerald checkmarks
        check_text_col = (30, 41, 59, 255) # Editorial slate-ink text
        pill_bg = (254, 243, 199, 255)     # Soft gold-ivory pill fill
        pill_col = (146, 64, 14, 255)      # Deep burnished gold text & border
        divider_col = (15, 30, 54, 55)
        foot_left_col = (4, 120, 87, 255)
        foot_right_col = (71, 85, 105, 255)
        portrait_src = clean_white

    draw.rounded_rectangle([2, 2, W - 3, H - 3], radius=24, fill=card_bg, outline=outer_border, width=3)
    draw.rounded_rectangle([8, 8, W - 9, H - 9], radius=20, fill=inner_bg, outline=inner_border, width=1)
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
    if not dark:
        # Frame the clean light-mode ink portrait in a subtle ivory/gold circular medallion
        med_mask = Image.new("L", (char_size, char_size), 0)
        ImageDraw.Draw(med_mask).rounded_rectangle([4, 4, char_size - 4, char_size - 4], radius=22, fill=255)
        char_resized = portrait_src.resize((char_size, char_size), Image.Resampling.LANCZOS)
        img.paste(char_resized, (16, 72), med_mask)
        draw.rounded_rectangle([20, 76, 16 + char_size - 4, 72 + char_size - 4], radius=22, outline=(180, 83, 9, 120), width=2)
    else:
        char_resized = portrait_src.resize((char_size, char_size), Image.Resampling.LANCZOS)
        img.alpha_composite(char_resized, (16, 72))

    rx = 192
    draw.text((rx, 72), headline, fill=headline_col, font=f_head)

    cy = 106
    for line in checks:
        draw_check(draw, rx, cy + 2, 11, check_icon_col, width=2)
        draw.text((rx + 18, cy), line, fill=check_text_col, font=f_check)
        cy += 25

    pill_box = [rx, 212, W - 24, 250]
    draw.rounded_rectangle(pill_box, radius=10, fill=pill_bg, outline=pill_col, width=2)
    draw.text((rx + 14, 224), pill_text, fill=pill_col, font=f_pill)

    draw.line([(24, 270), (W - 24, 270)], fill=divider_col, width=1)
    draw.text((24, 283), footer_left, fill=foot_left_col, font=f_foot_b)
    fb = draw.textbbox((24, 283), footer_left, font=f_foot_b)
    draw.text((fb[2] + 8, 284), footer_right, fill=foot_right_col, font=f_foot)

    return img


def main():
    c_white = Image.open(ASSETS / "valentina.png").convert("RGBA")
    c_sticker = Image.open(ASSETS / "valentina-dark.png").convert("RGBA")
    a_white = Image.open(ASSETS / "valentino.png").convert("RGBA")
    a_sticker = Image.open(ASSETS / "valentino-dark.png").convert("RGBA")

    svg_title = "RainMaker Verified — Focused Scope · High Impact · Measured ROI"
    svg_aria = "RainMaker Verified: Focused Scope, High Impact, Measured ROI"

    # Hero light & dark adaptive portraits
    c_white.save(ASSETS / "hero.png")
    c_sticker.save(ASSETS / "hero-dark.png")

    # Valentina Badges (Daylight & After-Hours Dark)
    badge_c_light = build_badge_png(c_sticker, dark=False)
    badge_c_light.save(ASSETS / "badge.png")
    (ASSETS / "badge.svg").write_text(wrap_svg_with_png(badge_c_light, 456, 28, svg_title, svg_aria), encoding="utf-8")

    badge_c_dark = build_badge_png(c_sticker, dark=True)
    badge_c_dark.save(ASSETS / "badge-dark.png")
    (ASSETS / "badge-dark.svg").write_text(wrap_svg_with_png(badge_c_dark, 456, 28, svg_title, svg_aria), encoding="utf-8")

    # Valentino Badges (Daylight & After-Hours Dark)
    badge_a_light = build_badge_png(a_sticker, dark=False)
    badge_a_light.save(ASSETS / "badge-valentino.png")
    (ASSETS / "badge-valentino.svg").write_text(wrap_svg_with_png(badge_a_light, 456, 28, svg_title, svg_aria), encoding="utf-8")

    badge_a_dark = build_badge_png(a_sticker, dark=True)
    badge_a_dark.save(ASSETS / "badge-valentino-dark.png")
    (ASSETS / "badge-valentino-dark.svg").write_text(wrap_svg_with_png(badge_a_dark, 456, 28, svg_title, svg_aria), encoding="utf-8")

    # Valentina Seals (Daylight & After-Hours Dark)
    seal_c_light = build_seal_png(c_white, c_sticker, dark=False)
    seal_c_light.save(ASSETS / "seal.png")
    (ASSETS / "seal.svg").write_text(wrap_svg_with_png(seal_c_light, 380, 182, svg_title, svg_aria), encoding="utf-8")

    seal_c_dark = build_seal_png(c_white, c_sticker, dark=True)
    seal_c_dark.save(ASSETS / "seal-dark.png")
    (ASSETS / "seal-dark.svg").write_text(wrap_svg_with_png(seal_c_dark, 380, 182, svg_title, svg_aria), encoding="utf-8")

    # Valentino Seals (Daylight & After-Hours Dark)
    seal_a_light = build_seal_png(a_white, a_sticker, dark=False)
    seal_a_light.save(ASSETS / "seal-valentino.png")
    (ASSETS / "seal-valentino.svg").write_text(wrap_svg_with_png(seal_a_light, 380, 182, svg_title, svg_aria), encoding="utf-8")

    seal_a_dark = build_seal_png(a_white, a_sticker, dark=True)
    seal_a_dark.save(ASSETS / "seal-valentino-dark.png")
    (ASSETS / "seal-valentino-dark.svg").write_text(wrap_svg_with_png(seal_a_dark, 380, 182, svg_title, svg_aria), encoding="utf-8")

    print("Built Executive Daylight + After-Hours Boardroom Dark adaptive badges, seals, and hero assets.")


if __name__ == "__main__":
    main()
