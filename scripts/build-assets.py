#!/usr/bin/env python3
"""
Builds RainMaker (Value Val) production assets in After-Hours Boardroom Dark
with distinct non-green / non-gold executive palettes so RainMaker stands apart
from NeckBeard (emerald/gold), PropellerHead (blueprint cyan/amber), and Hipster.

Palettes (--palette 1|2|3, default 1):
  1: Sovereign Violet & Red-Pen Crimson (Deep Midnight #0B0E1A, Royal Violet #8B5CF6, Red-Pen Crimson #F43F5E, Platinum Ice #38BDF8)
  2: Executive Red-Pen Crimson & Platinum Steel (Gunmetal #0D1017, Crimson #E11D48, Platinum #E2E8F0, Royal Indigo #818CF8)
  3: Electric Cobalt & Amethyst Slate (Obsidian Navy #0A101F, Cobalt #3B82F6, Amethyst #A855F7, Rose #FB7185)
"""

from __future__ import annotations

import argparse
import base64
import io
import math
import os
import shutil
import subprocess
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import TYPE_CHECKING
from xml.sax.saxutils import escape as xml_escape

if TYPE_CHECKING:
    from PIL import Image, ImageDraw, ImageFont

try:
    from PIL import Image, ImageDraw, ImageFont
except ImportError as exc:
    Image = None  # type: ignore[assignment]
    ImageDraw = None  # type: ignore[assignment]
    ImageFont = None  # type: ignore[assignment]
    _PIL_IMPORT_ERROR = exc
else:
    _PIL_IMPORT_ERROR = None

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
ICONS_DIR = ASSETS / "icons"

PALETTES = {
    1: {
        "name": "Palette 1 (Active Default): Sovereign Violet · Red-Pen Crimson · Platinum Ice",
        "bg_left": (11, 14, 26, 255),        # Deep midnight indigo
        "bg_right": (17, 21, 38, 255),       # After-hours boardroom slate
        "card_bg": (11, 14, 26, 255),
        "inner_bg": (16, 20, 36, 255),
        "header_bg": (23, 27, 52, 255),
        "outer_border": (139, 92, 246, 255), # Royal Violet (#8B5CF6)
        "inner_border": (244, 63, 94, 155),  # Red-Pen Crimson (#F43F5E)
        "header_col": (196, 181, 253, 255),  # Soft Lavender-Platinum (#C4B5FD)
        "dot_col": (244, 63, 94, 255),       # Red-Pen Crimson dot (#F43F5E)
        "check_col": (167, 139, 250, 255),   # Violet checkmark (#A78BFA)
        "seg1_col": (167, 139, 250, 255),    # FOCUSED SCOPE: Violet (#A78BFA)
        "seg2_col": (251, 113, 133, 255),    # HIGH IMPACT: Rose-Crimson (#FB7185)
        "seg3_col": (125, 211, 252, 255),    # MEASURED ROI: Platinum Ice (#7DD3FC)
        "pill_bg": (26, 18, 42, 255),
        "pill_col": (251, 113, 133, 255),    # Red-Pen Rose-Crimson pill
        "foot_link": (167, 139, 250, 255),
    },
    2: {
        "name": "Palette 2: Red-Pen Executive Crimson · Platinum Silver · Royal Indigo",
        "bg_left": (13, 15, 22, 255),
        "bg_right": (20, 23, 34, 255),
        "card_bg": (13, 15, 22, 255),
        "inner_bg": (18, 21, 31, 255),
        "header_bg": (32, 18, 28, 255),
        "outer_border": (225, 29, 72, 255),  # Executive Crimson (#E11D48)
        "inner_border": (148, 163, 184, 150),# Platinum Steel (#94A3B8)
        "header_col": (251, 113, 133, 255),  # Rose-Crimson (#FB7185)
        "dot_col": (225, 29, 72, 255),
        "check_col": (244, 63, 94, 255),
        "seg1_col": (251, 113, 133, 255),    # FOCUSED SCOPE: Crimson-Rose
        "seg2_col": (226, 232, 240, 255),    # HIGH IMPACT: Platinum Silver (#E2E8F0)
        "seg3_col": (129, 140, 248, 255),    # MEASURED ROI: Royal Indigo (#818CF8)
        "pill_bg": (28, 17, 26, 255),
        "pill_col": (226, 232, 240, 255),
        "foot_link": (251, 113, 133, 255),
    },
    3: {
        "name": "Palette 3: Brushed Gunmetal · Electric Cobalt · Amethyst Violet",
        "bg_left": (10, 15, 28, 255),
        "bg_right": (16, 24, 42, 255),
        "card_bg": (10, 15, 28, 255),
        "inner_bg": (15, 22, 38, 255),
        "header_bg": (20, 32, 56, 255),
        "outer_border": (59, 130, 246, 255), # Electric Cobalt (#3B82F6)
        "inner_border": (168, 85, 247, 155), # Amethyst (#A855F7)
        "header_col": (147, 197, 253, 255),
        "dot_col": (168, 85, 247, 255),
        "check_col": (96, 165, 250, 255),
        "seg1_col": (96, 165, 250, 255),     # FOCUSED SCOPE: Cobalt
        "seg2_col": (192, 132, 252, 255),    # HIGH IMPACT: Amethyst (#C084FC)
        "seg3_col": (244, 114, 182, 255),    # MEASURED ROI: Magenta-Rose (#F472B6)
        "pill_bg": (18, 25, 46, 255),
        "pill_col": (192, 132, 252, 255),
        "foot_link": (96, 165, 250, 255),
    },
}


def _require_pillow() -> None:
    """Raise a clear RuntimeError when Pillow is missing."""
    if Image is None or ImageDraw is None or ImageFont is None:
        raise RuntimeError(
            "Pillow (PIL) is required to build RainMaker image assets. "
            "Install it with: python3 -m pip install pillow"
        ) from _PIL_IMPORT_ERROR


def escape_xml_text(value: str) -> str:
    """Escape XML text node characters (&, <, >)."""
    return xml_escape(str(value))


def escape_xml_attr(value: str) -> str:
    """Escape XML attribute characters (&, <, >, ", ')."""
    return xml_escape(str(value), {'"': "&quot;", "'": "&apos;"})


def format_xml_comment(text: str) -> str:
    """Format an XML comment after rejecting illegal '--' and trailing '-'."""
    text_str = str(text)
    if "--" in text_str or text_str.endswith("-"):
        raise ValueError("XML comments must not contain '--' or end with '-'")
    return f"<!-- {text_str} -->"


def get_mono_font_candidates(bold: bool = False) -> list[str]:
    """Return cross-platform monospace font file candidates (macOS, Linux, Windows)."""
    macos = [
        "/System/Library/Fonts/SFNSMono.ttf",
        "/System/Library/Fonts/Menlo.ttc",
        "/System/Library/Fonts/Monaco.ttf",
        "/Library/Fonts/Courier New Bold.ttf" if bold else "/Library/Fonts/Courier New.ttf",
        (
            "/System/Library/Fonts/Supplemental/Courier New Bold.ttf"
            if bold
            else "/System/Library/Fonts/Supplemental/Courier New.ttf"
        ),
    ]
    linux = (
        [
            "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationMono-Bold.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf",
            "/usr/share/fonts/TTF/DejaVuSansMono.ttf",
        ]
        if bold
        else [
            "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf",
            "/usr/share/fonts/TTF/DejaVuSansMono.ttf",
        ]
    )
    windows = (
        [
            "C:\\Windows\\Fonts\\consolab.ttf",
            "C:\\Windows\\Fonts\\consola.ttf",
            "C:\\Windows\\Fonts\\courbd.ttf",
            "C:\\Windows\\Fonts\\cour.ttf",
        ]
        if bold
        else [
            "C:\\Windows\\Fonts\\consola.ttf",
            "C:\\Windows\\Fonts\\cour.ttf",
        ]
    )
    return macos + linux + windows


def load_mono_font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont:
    _require_pillow()
    for c in get_mono_font_candidates(bold=bold):
        if os.path.exists(c):
            try:
                idx = 1 if (bold and c.endswith(".ttc")) else 0
                return ImageFont.truetype(c, size=size, index=idx)
            except OSError as exc:
                if bold and c.endswith(".ttc"):
                    try:
                        return ImageFont.truetype(c, size=size)
                    except OSError as fallback_exc:
                        print(f"Warning: failed to load font '{c}': {fallback_exc}", file=sys.stderr)
                else:
                    print(f"Warning: failed to load font '{c}': {exc}", file=sys.stderr)
            except Exception as exc:
                print(f"Warning: unexpected error loading font '{c}': {exc}", file=sys.stderr)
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
    uri = escape_xml_attr(png_to_data_uri(png_img))
    safe_title = escape_xml_text(title)
    safe_aria = escape_xml_attr(aria)
    safe_width = escape_xml_attr(width)
    safe_height = escape_xml_attr(height)
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{safe_width}" height="{safe_height}" '
        f'viewBox="0 0 {safe_width} {safe_height}" role="img" aria-label="{safe_aria}">\n'
        f'  <title>{safe_title}</title>\n'
        f'  <image href="{uri}" x="0" y="0" width="{safe_width}" height="{safe_height}"/>\n'
        f'</svg>\n'
    )
    ET.fromstring(svg)
    return svg


def build_badge_png(sticker_img: Image.Image, palette_id: int = 1) -> Image.Image:
    _require_pillow()
    pal = PALETTES[palette_id]
    W, H = 912, 56
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    divider_x = 244
    title = "RAINMAKER"

    segments = [
        ("FOCUSED SCOPE", pal["seg1_col"]),
        ("  ·  ", (148, 163, 184, 255)),
        ("HIGH IMPACT", pal["seg2_col"]),
        ("  ·  ", (148, 163, 184, 255)),
        ("MEASURED ROI", pal["seg3_col"]),
    ]

    draw.rounded_rectangle([1, 1, W - 2, H - 2], radius=12, fill=pal["bg_right"], outline=pal["outer_border"], width=2)
    left_mask = Image.new("L", (W, H), 0)
    lm_draw = ImageDraw.Draw(left_mask)
    lm_draw.rounded_rectangle([2, 2, W - 3, H - 3], radius=11, fill=255)
    lm_draw.rectangle([divider_x, 0, W, H], fill=0)
    left_layer = Image.new("RGBA", (W, H), pal["bg_left"])
    img.paste(left_layer, (0, 0), left_mask)
    draw.line([(divider_x, 2), (divider_x, H - 3)], fill=pal["outer_border"], width=2)

    head_h = 46
    head = sticker_img.resize((head_h, head_h), Image.Resampling.LANCZOS)
    img.alpha_composite(head, (12, (H - head_h) // 2))
    draw.ellipse([48, 37, 58, 47], fill=pal["dot_col"])

    font_title = load_mono_font(22, bold=True)
    font_seg = load_mono_font(20, bold=True)
    draw.text((70, 16), title, fill=(248, 250, 252, 255), font=font_title)

    cx = divider_x + 22
    draw_check(draw, cx, 19, 16, pal["check_col"], width=3)
    cx += 26
    for text, col in segments:
        draw.text((cx, 17), text, fill=col, font=font_seg)
        bbox = draw.textbbox((cx, 17), text, font=font_seg)
        cx = bbox[2]

    return img


def build_seal_png(sticker_img: Image.Image, palette_id: int = 1) -> Image.Image:
    _require_pillow()
    pal = PALETTES[palette_id]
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

    draw.rounded_rectangle([2, 2, W - 3, H - 3], radius=24, fill=pal["card_bg"], outline=pal["outer_border"], width=3)
    draw.rounded_rectangle([8, 8, W - 9, H - 9], radius=20, fill=pal["inner_bg"], outline=pal["inner_border"], width=1)
    draw.rounded_rectangle([14, 14, W - 15, 56], radius=14, fill=pal["header_bg"])

    f_header = load_mono_font(17, bold=True)
    f_head = load_mono_font(20, bold=True)
    f_check = load_mono_font(12, bold=False)
    f_pill = load_mono_font(13, bold=True)
    f_foot_b = load_mono_font(13, bold=True)
    f_foot = load_mono_font(12, bold=False)

    draw_star(draw, 35, 35, 7, 3.2, pal["header_col"])
    draw.text((54, 25), header_text, fill=pal["header_col"], font=f_header)
    hb = draw.textbbox((54, 25), header_text, font=f_header)
    draw_star(draw, hb[2] + 18, 35, 7, 3.2, pal["header_col"])
    draw.ellipse([W - 48, 25, W - 28, 45], fill=pal["dot_col"])

    char_size = 166
    char_resized = sticker_img.resize((char_size, char_size), Image.Resampling.LANCZOS)
    img.alpha_composite(char_resized, (16, 72))

    rx = 192
    draw.text((rx, 72), headline, fill=(248, 250, 252, 255), font=f_head)

    cy = 106
    for line in checks:
        draw_check(draw, rx, cy + 2, 11, pal["check_col"], width=2)
        draw.text((rx + 18, cy), line, fill=(203, 213, 225, 255), font=f_check)
        cy += 25

    pill_box = [rx, 212, W - 24, 250]
    draw.rounded_rectangle(pill_box, radius=10, fill=pal["pill_bg"], outline=pal["pill_col"], width=2)
    draw.text((rx + 14, 224), pill_text, fill=pal["pill_col"], font=f_pill)

    draw.line([(24, 270), (W - 24, 270)], fill=(139, 92, 246, 85), width=1)
    draw.text((24, 283), footer_left, fill=pal["foot_link"], font=f_foot_b)
    fb = draw.textbbox((24, 283), footer_left, font=f_foot_b)
    draw.text((fb[2] + 8, 284), footer_right, fill=(148, 163, 184, 255), font=f_foot)

    return img


def build_app_icon(sticker_dark: Image.Image, palette_id: int = 1, size: int = 1024) -> Image.Image:
    _require_pillow()
    pal = PALETTES[palette_id]
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    pad = int(size * 0.04)
    rad = int(size * 0.22)
    bw = max(4, int(size * 0.028))

    draw.rounded_rectangle([pad, pad, size - pad, size - pad], radius=rad, fill=pal["card_bg"], outline=pal["outer_border"], width=bw)
    inner_pad = int(size * 0.08)
    char_sz = size - inner_pad * 2
    ch = sticker_dark.resize((char_sz, char_sz), Image.Resampling.LANCZOS)
    img.alpha_composite(ch, (inner_pad, inner_pad))

    dot_r = int(size * 0.075)
    cx, cy = int(size * 0.80), int(size * 0.80)
    draw.ellipse([cx - dot_r, cy - dot_r, cx + dot_r, cy + dot_r], fill=pal["dot_col"], outline=pal["card_bg"], width=max(2, bw // 2))
    return img


def run_iconutil(iconset_dir: Path, icns_path: Path) -> bool:
    """Invoke macOS iconutil when available, logging a warning on failure."""
    if sys.platform != "darwin":
        return False
    iconutil_bin = "/usr/bin/iconutil" if os.path.exists("/usr/bin/iconutil") else shutil.which("iconutil")
    if not iconutil_bin:
        return False
    try:
        subprocess.run(
            [iconutil_bin, "-c", "icns", str(iconset_dir), "-o", str(icns_path)],
            check=True,
            capture_output=True,
        )
        return True
    except (subprocess.CalledProcessError, OSError) as exc:
        print(f"Warning: iconutil failed to build rainmaker.icns: {exc}", file=sys.stderr)
        return False


def export_icon_suite(master_icon: Image.Image, out_dir: Path, root_favicon_path: Path):
    _require_pillow()
    out_dir.mkdir(parents=True, exist_ok=True)
    sizes = [16, 32, 48, 64, 128, 180, 192, 256, 512, 1024]
    resized = {s: master_icon.resize((s, s), Image.Resampling.LANCZOS) for s in sizes}

    resized[16].save(out_dir / "favicon-16x16.png")
    resized[32].save(out_dir / "favicon-32x32.png")
    resized[48].save(out_dir / "favicon-48x48.png")
    resized[180].save(out_dir / "apple-touch-icon.png")
    resized[192].save(out_dir / "icon-192.png")
    resized[512].save(out_dir / "icon-512.png")
    resized[1024].save(out_dir / "icon-1024.png")

    master_icon.save(root_favicon_path, format="ICO", sizes=[(16, 16), (32, 32), (48, 48), (64, 64)])
    master_icon.save(ASSETS / "favicon.ico", format="ICO", sizes=[(16, 16), (32, 32), (48, 48), (64, 64)])

    iconset_dir = out_dir / "rainmaker.iconset"
    iconset_dir.mkdir(parents=True, exist_ok=True)
    icns_map = {
        "icon_16x16.png": 16,
        "icon_16x16@2x.png": 32,
        "icon_32x32.png": 32,
        "icon_32x32@2x.png": 64,
        "icon_128x128.png": 128,
        "icon_128x128@2x.png": 256,
        "icon_256x256.png": 256,
        "icon_256x256@2x.png": 512,
        "icon_512x512.png": 512,
        "icon_512x512@2x.png": 1024,
    }
    for fname, sz in icns_map.items():
        resized[sz].save(iconset_dir / fname)
    run_iconutil(iconset_dir, out_dir / "rainmaker.icns")
    shutil.rmtree(iconset_dir, ignore_errors=True)


def build_palette_preview_sheet(c_sticker: Image.Image) -> Image.Image:
    _require_pillow()
    W, H = 1420, 1040
    sheet = Image.new("RGBA", (W, H), (9, 11, 18, 255))
    draw = ImageDraw.Draw(sheet)
    f_title = load_mono_font(22, bold=True)
    f_lbl = load_mono_font(16, bold=True)

    draw.text((28, 20), "RAINMAKER — NON-GREEN / NON-GOLD EXECUTIVE BOARDROOM PALETTES", fill=(196, 181, 253, 255), font=f_title)
    y = 64
    for pid in (1, 2, 3):
        pal = PALETTES[pid]
        draw.rounded_rectangle([24, y, W - 24, y + 305], radius=16, fill=(14, 17, 28, 255), outline=pal["outer_border"], width=1)
        draw.text((42, y + 14), pal["name"], fill=pal["header_col"], font=f_lbl)

        b_img = build_badge_png(c_sticker, palette_id=pid).resize((684, 42), Image.Resampling.LANCZOS)
        sheet.alpha_composite(b_img, (42, y + 52))

        ic_img = build_app_icon(c_sticker, palette_id=pid, size=256).resize((150, 150), Image.Resampling.LANCZOS)
        sheet.alpha_composite(ic_img, (42, y + 124))
        draw.text((214, y + 164), "App Icon / favicon.ico\nZero green · Zero gold\nDistinct in 5-Character Crew", fill=(203, 213, 225, 255), font=load_mono_font(15))

        s_img = build_seal_png(c_sticker, palette_id=pid).resize((560, 268), Image.Resampling.LANCZOS)
        sheet.alpha_composite(s_img, (814, y + 22))
        y += 320
    return sheet


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--palette", type=int, choices=[1, 2, 3], default=1)
    parser.add_argument("--preview-sheet", action="store_true")
    args = parser.parse_args()

    _require_pillow()
    # Sync default hero/logo assets to Value Valentino (primary persona)
    shutil.copy2(ASSETS / "valentino.png", ASSETS / "logo.png")
    shutil.copy2(ASSETS / "valentino.png", ASSETS / "hero.png")
    shutil.copy2(ASSETS / "valentino-dark.png", ASSETS / "logo-dark.png")
    shutil.copy2(ASSETS / "valentino-dark.png", ASSETS / "hero-dark.png")

    valentino_sticker = Image.open(ASSETS / "valentino-dark.png").convert("RGBA")
    valentina_sticker = Image.open(ASSETS / "valentina-dark.png").convert("RGBA")

    svg_title = "RainMaker Verified — Focused Scope · High Impact · Measured ROI"
    svg_aria = "RainMaker Verified: Focused Scope, High Impact, Measured ROI"

    # Valentino Badges (Default + Explicit)
    badge_valentino = build_badge_png(valentino_sticker, palette_id=args.palette)
    for badge_name in ("badge", "badge-dark", "badge-valentino", "badge-valentino-dark"):
        badge_valentino.save(ASSETS / f"{badge_name}.png")
        (ASSETS / f"{badge_name}.svg").write_text(
            wrap_svg_with_png(badge_valentino, 456, 28, svg_title, svg_aria),
            encoding="utf-8",
        )

    # Valentina Badges (Alter-Ego)
    badge_valentina = build_badge_png(valentina_sticker, palette_id=args.palette)
    for badge_name in ("badge-valentina", "badge-valentina-dark"):
        badge_valentina.save(ASSETS / f"{badge_name}.png")
        (ASSETS / f"{badge_name}.svg").write_text(
            wrap_svg_with_png(badge_valentina, 456, 28, svg_title, svg_aria),
            encoding="utf-8",
        )

    # Valentino Seals (Default + Explicit)
    seal_valentino = build_seal_png(valentino_sticker, palette_id=args.palette)
    for seal_name in ("seal", "seal-dark", "seal-valentino", "seal-valentino-dark"):
        seal_valentino.save(ASSETS / f"{seal_name}.png")
        (ASSETS / f"{seal_name}.svg").write_text(
            wrap_svg_with_png(seal_valentino, 380, 182, svg_title, svg_aria),
            encoding="utf-8",
        )

    # Valentina Seals (Alter-Ego)
    seal_valentina = build_seal_png(valentina_sticker, palette_id=args.palette)
    for seal_name in ("seal-valentina", "seal-valentina-dark"):
        seal_valentina.save(ASSETS / f"{seal_name}.png")
        (ASSETS / f"{seal_name}.svg").write_text(
            wrap_svg_with_png(seal_valentina, 380, 182, svg_title, svg_aria),
            encoding="utf-8",
        )

    # App Icons & Favicons in the same palette (Valentino default, Valentina alter-ego)
    master_valentino = build_app_icon(valentino_sticker, palette_id=args.palette, size=1024)
    export_icon_suite(master_valentino, ICONS_DIR, ROOT / "favicon.ico")
    master_valentino.resize((512, 512), Image.Resampling.LANCZOS).save(ICONS_DIR / "valentino-icon-512.png")
    master_valentino.save(ICONS_DIR / "valentino-favicon.ico", format="ICO", sizes=[(16, 16), (32, 32), (48, 48), (64, 64)])

    master_valentina = build_app_icon(valentina_sticker, palette_id=args.palette, size=1024)
    master_valentina.resize((512, 512), Image.Resampling.LANCZOS).save(ICONS_DIR / "valentina-icon-512.png")
    master_valentina.save(ICONS_DIR / "valentina-favicon.ico", format="ICO", sizes=[(16, 16), (32, 32), (48, 48), (64, 64)])

    if args.preview_sheet:
        sheet = build_palette_preview_sheet(valentino_sticker)
        sheet.save(ASSETS / "palette-options-preview.png")

    print(f"Built RainMaker assets with Palette {args.palette}: {PALETTES[args.palette]['name']}")


if __name__ == "__main__":
    main()
