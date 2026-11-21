"""Compose Chrome Web Store screenshots (1280x800) from store/raw/*.png.
   python3 dev/store-images.py"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
RAW, OUT = ROOT / 'store' / 'raw', ROOT / 'store' / 'screenshots'
OUT.mkdir(parents=True, exist_ok=True)
HN = '/System/Library/Fonts/HelveticaNeue.ttc'
bold = lambda s: ImageFont.truetype(HN, s, index=1)
med = lambda s: ImageFont.truetype(HN, s, index=10)
RED = (229, 9, 20)

SHOTS = [
    ('1-home.png', 'YouTube, reimagined', 'A cinematic home with no Shorts and no clutter, ranked for you.'),
    ('2-hover.png', 'Know why before you click', 'Hover for a preview, a match score and the reason it was picked.'),
    ('3-cinema.png', 'A full-screen cinema player', 'Scrub previews, ±10s, up next, and pinch to change speed up to 16×.'),
    ('4-music.png', 'Music, the way you like it', 'Charts for 70 countries, new releases, top artists, moods and genres.'),
    ('5-listen.png', 'Listen, don’t just watch', 'Audio-first listening mode with cover art and your queue.'),
]

def rounded(im, r):
    mask = Image.new('L', im.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, im.size[0] - 1, im.size[1] - 1], r, fill=255)
    out = Image.new('RGBA', im.size)
    out.paste(im, (0, 0), mask)
    return out

for i, (f, title, sub) in enumerate(SHOTS, 1):
    W, H = 1280, 800
    bg = Image.new('RGB', (W, H), (14, 14, 14))
    glow = Image.new('RGB', (W, H), (14, 14, 14))
    ImageDraw.Draw(glow).ellipse([-200, -380, W + 200, 260], fill=(90, 8, 14))
    bg = Image.blend(bg, glow.filter(ImageFilter.GaussianBlur(120)), 0.9)
    d = ImageDraw.Draw(bg)
    d.rectangle([64, 52, 70, 112], fill=RED)  # accent bar
    d.text((88, 48), title, font=bold(42), fill='white')
    d.text((89, 100), sub, font=med(20), fill=(190, 190, 190))
    shot = Image.open(RAW / f).convert('RGB')
    sh = H - 150 - 34  # fit under the caption with a bottom margin
    sw = round(shot.width * sh / shot.height)
    shot = rounded(shot.resize((sw, sh), Image.LANCZOS), 14)
    x, y = (W - sw) // 2, 150
    shadow = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle([x, y + 10, x + sw, y + sh + 10], 16, fill=(0, 0, 0, 200))
    bg = Image.alpha_composite(bg.convert('RGBA'), shadow.filter(ImageFilter.GaussianBlur(22)))
    bg.alpha_composite(shot, (x, y))
    edge = ImageDraw.Draw(bg)
    edge.rounded_rectangle([x, y, x + sw - 1, y + sh - 1], 14, outline=(255, 255, 255, 30), width=1)
    bg.convert('RGB').save(OUT / f'screenshot-{i}.png', optimize=True)
    print('wrote', OUT / f'screenshot-{i}.png')
