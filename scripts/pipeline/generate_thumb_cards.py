#!/usr/bin/env python3
"""Render unique 640x360 episode thumbnail cards for episodes without a usable still."""
import json
import os
import re
from PIL import Image, ImageDraw, ImageFont, ImageFilter, ImageOps, ImageEnhance

MANIFEST = '/tmp/card-jobs.json'
W, H = 640, 360
FONT_BOLD = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'
FONT_REG = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'
if not os.path.exists(FONT_BOLD):
    FONT_BOLD = '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf'
if not os.path.exists(FONT_REG):
    FONT_REG = '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf'

PALETTES = [
    ((15, 23, 42), (88, 28, 135), (236, 72, 153)),
    ((12, 10, 9), (120, 53, 15), (245, 158, 11)),
    ((3, 7, 18), (30, 58, 138), (56, 189, 248)),
    ((5, 12, 10), (6, 78, 59), (52, 211, 153)),
    ((15, 5, 5), (127, 29, 29), (248, 113, 113)),
    ((10, 10, 18), (49, 46, 129), (129, 140, 248)),
    ((12, 12, 12), (63, 63, 70), (212, 212, 216)),
    ((20, 8, 16), (131, 24, 67), (244, 114, 182)),
]


def font(path, size):
    try:
        return ImageFont.truetype(path, size)
    except Exception:
        return ImageFont.load_default()


def wrap_text(draw, text, fnt, max_width):
    words = str(text).split()
    lines, cur = [], ''
    for word in words:
        test = (cur + ' ' + word).strip()
        if draw.textlength(test, font=fnt) <= max_width:
            cur = test
        else:
            if cur:
                lines.append(cur)
            cur = word
    if cur:
        lines.append(cur)
    return lines


def make_card(job):
    seed = int(job.get('seed', 0))
    palette = PALETTES[seed % len(PALETTES)]
    c0, c1, accent = palette
    out_path = job['out']
    os.makedirs(os.path.dirname(out_path), exist_ok=True)

    # base vertical gradient
    img = Image.new('RGB', (W, H), c0)
    overlay = Image.new('RGB', (W, H))
    od = overlay.load()
    for y in range(H):
        t = y / max(1, H - 1)
        r = int(c0[0] + (c1[0] - c0[0]) * t)
        g = int(c0[1] + (c1[1] - c0[1]) * t)
        b = int(c0[2] + (c1[2] - c0[2]) * t)
        for x in range(W):
            od[x, y] = (r, g, b)
    img = overlay

    poster = job.get('poster')
    if poster and os.path.exists(poster):
        try:
            p = Image.open(poster).convert('RGB')
            bg = ImageOps.fit(p, (W, H), method=Image.Resampling.LANCZOS, centering=(0.5, 0.25))
            bg = bg.filter(ImageFilter.GaussianBlur(radius=7))
            bg = ImageEnhance.Brightness(bg).enhance(0.46)
            bg = ImageEnhance.Color(bg).enhance(1.25)
            tint = Image.new('RGB', (W, H), c1)
            bg = Image.blend(bg, tint, 0.20)
            img = bg
        except Exception:
            pass

    # diagonal accent hatch pattern seeded by id so cards are visually distinct
    pat = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    pd = ImageDraw.Draw(pat)
    spacing = 28 + (seed % 5) * 4
    offset = seed % spacing
    for x in range(-H, W + H, spacing):
        pd.line([(x + offset, H), (x + offset + H, 0)], fill=(*accent, 18), width=2)
    img = Image.alpha_composite(img.convert('RGBA'), pat).convert('RGB')

    # bottom dark gradient for legibility
    shade = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    sp = shade.load()
    for y in range(H):
        a = int(210 * (y / (H - 1)) ** 1.5)
        for x in range(W):
            sp[x, y] = (0, 0, 0, max(0, min(255, a)))
    img = Image.alpha_composite(img.convert('RGBA'), shade).convert('RGB')
    draw = ImageDraw.Draw(img)

    # episode badge top right
    ep_text = f"EP {job.get('episode', 1)}"
    badge_font = font(FONT_BOLD, 30)
    bw = int(draw.textlength(ep_text, font=badge_font)) + 30
    bx, by = W - bw - 22, 20
    draw.rounded_rectangle([bx, by, bx + bw, by + 52], radius=14, fill=(0, 0, 0, 150), outline=accent, width=2)
    draw.text((bx + 15, by + 8), ep_text, font=badge_font, fill=(255, 255, 255))

    # title bottom-left
    title = re.sub(r'\s+', ' ', str(job.get('title') or 'Anime')).strip()
    title_font = font(FONT_BOLD, 30)
    lines = wrap_text(draw, title, title_font, W - 56)[:2]
    y = H - 34 - len(lines) * 38
    for line in lines:
        draw.text((28, y), line, font=title_font, fill=(255, 255, 255), stroke_width=2, stroke_fill=(0, 0, 0))
        y += 38

    # small accent bar bottom
    draw.rectangle([28, H - 24, 128, H - 18], fill=accent)
    small_font = font(FONT_REG, 16)
    draw.text((140, H - 27), 'Sigma Stream', font=small_font, fill=(230, 230, 230))

    img.save(out_path, format='JPEG', quality=84, optimize=True, progressive=True)


def main():
    if not os.path.exists(MANIFEST):
        print('no manifest', MANIFEST)
        return
    jobs = json.load(open(MANIFEST, encoding='utf8'))
    for job in jobs:
        make_card(job)
    print(f'generated {len(jobs)} cards')


if __name__ == '__main__':
    main()
