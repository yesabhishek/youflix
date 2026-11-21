"""Render icons/icon{16,32,48,128}.png from the same geometry and colours as
src/brand/mark.svg (PIL only, 8x supersampled).   python3 dev/render-icons.py"""
import math
from pathlib import Path
from PIL import Image, ImageDraw, ImageChops

ROOT = Path(__file__).resolve().parent.parent
Y = [(0, 0), (20, 0), (26, 31), (32, 0), (52, 0), (35, 57), (35, 100), (17, 100), (17, 57)]
FOLD = [(32, 0), (52, 0), (35, 57), (26, 31)]
FACE = [(0, '#ff5a63'), (.14, '#f5222d'), (.6, '#dc0a15'), (1, '#a3060e')]
FOLDC = [(0, '#b80a13'), (1, '#6a0207')]
TILE = [(0, '#2b2b2b'), (.55, '#161616'), (1, '#0a0a0a')]

def rgb(h): return tuple(int(h[i:i + 2], 16) for i in (1, 3, 5))

def at(stops, t):
    t = max(0, min(1, t))
    for (a, ca), (b, cb) in zip(stops, stops[1:]):
        if t <= b:
            k = 0 if b == a else (t - a) / (b - a)
            A, B = rgb(ca), rgb(cb)
            return tuple(round(A[i] + (B[i] - A[i]) * k) for i in range(3))
    return rgb(stops[-1][1])

def vgrad(w, h, stops, y0, y1):
    col = Image.new('RGB', (1, h))
    for y in range(h):
        col.putpixel((0, y), at(stops, (y - y0) / max(1, y1 - y0)))
    return col.resize((w, h))

def radial(n, cx, cy, r, stops):
    small = Image.new('RGB', (n, n))
    for y in range(n):
        for x in range(n):
            d = math.hypot(x / n - cx, y / n - cy) / r
            small.putpixel((x, y), at(stops, d))
    return small

def render(size, scale):
    SS = 8
    S = size * SS
    u = S / 128.0
    out = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    radius = (28 if size >= 48 else 24) * u

    tile_mask = Image.new('L', (S, S), 0)
    ImageDraw.Draw(tile_mask).rounded_rectangle([0, 0, S - 1, S - 1], radius=radius, fill=255)
    out.paste(radial(128, .3, .18, 1, TILE).resize((S, S), Image.BICUBIC), (0, 0), tile_mask)

    if size >= 32:  # soft red glow under the letter
        glow_a = Image.new('L', (128, 128), 0)
        for y in range(128):
            for x in range(128):
                d = math.hypot((x - 64) / 46, (y - 112) / 20)
                glow_a.putpixel((x, y), int(max(0, 1 - d) * 255 * .45))
        glow_a = ImageChops.multiply(glow_a.resize((S, S), Image.BICUBIC), tile_mask)
        out.paste(Image.new('RGB', (S, S), rgb('#e50914')), (0, 0), glow_a)
        border = Image.new('L', (S, S), 0)
        ImageDraw.Draw(border).rounded_rectangle([.75 * u, .75 * u, S - .75 * u, S - .75 * u], radius=radius - .75 * u, outline=int(255 * .09), width=max(1, round(1.5 * u)))
        out.paste(Image.new('RGB', (S, S), (255, 255, 255)), (0, 0), border)

    def tx(pts):
        return [((64 + scale * (x - 26)) * u, (64 + scale * (y - 50)) * u) for x, y in pts]
    top = (64 - scale * 50) * u
    bot = (64 + scale * 50) * u

    ymask = Image.new('L', (S, S), 0)
    ImageDraw.Draw(ymask).polygon(tx(Y), fill=255)
    out.paste(vgrad(S, S, FACE, top, bot), (0, 0), ymask)

    fmask = Image.new('L', (S, S), 0)
    ImageDraw.Draw(fmask).polygon(tx(FOLD), fill=255)
    out.paste(vgrad(S, S, FOLDC, top, top + 57 * scale * u), (0, 0), fmask)

    shine = Image.new('L', (1, S), 0)
    for y in range(S):
        t = (y - top) / (bot - top)
        a = .42 + (.08 - .42) * (t / .07) if t < .07 else (.08 * (1 - (t - .07) / .09) if t < .16 else 0)
        shine.putpixel((0, y), int(max(0, a) * 255))
    shine = ImageChops.multiply(shine.resize((S, S)), ymask)
    out.paste(Image.new('RGB', (S, S), (255, 255, 255)), (0, 0), shine)

    return out.resize((size, size), Image.LANCZOS)

for size, scale in ((16, .94), (32, .88), (48, .84), (128, .8)):
    render(size, scale).save(ROOT / 'icons' / f'icon{size}.png')
    print('icon', size)
