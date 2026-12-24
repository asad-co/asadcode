"""Regenerates every AsadCode brand asset under overlay/src/stable. Needs Pillow."""
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent / "overlay" / "src" / "stable"
RES = ROOT / "resources"
BROWSER = ROOT / "src" / "vs" / "workbench" / "browser"
S = 1024
TOP, BOTTOM = (45, 212, 191), (15, 76, 117)
WHITE = (255, 255, 255, 255)

# An "A" with a text cursor as its crossbar, on a 1024 grid.
LEGS = [(262, 772), (512, 252), (762, 772)]
BAR = [(350, 640), (674, 640)]
STROKE = 100


def logo(size):
    grad = Image.new("RGB", (1, S))
    for y in range(S):
        t = y / (S - 1)
        grad.putpixel((0, y), tuple(round(a + (b - a) * t) for a, b in zip(TOP, BOTTOM)))
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle((32, 32, S - 33, S - 33), 220, fill=255)
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    img.paste(grad.resize((S, S)), (0, 0), mask)
    d = ImageDraw.Draw(img)
    d.line(LEGS, fill=WHITE, width=STROKE, joint="curve")
    d.line(BAR, fill=WHITE, width=76)
    for x, y in LEGS:
        r = STROKE // 2
        d.ellipse((x - r, y - r, x + r, y + r), fill=WHITE)
    return img.resize((size, size), Image.LANCZOS)


def svg(body, size=1024):
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 1024 1024">{body}</svg>\n'


def glyph(color, opacity=1):
    return (
        f'<g fill="none" stroke="{color}" stroke-opacity="{opacity}" stroke-linejoin="round">'
        f'<path stroke-linecap="round" stroke-width="{STROKE}" d="M262 772 512 252 762 772"/>'
        '<path stroke-width="76" d="M350 640H674"/></g>'
    )


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(data, encoding="utf-8", newline="\n")


def save(img, path, **kw):
    path.parent.mkdir(parents=True, exist_ok=True)
    img.save(path, **kw)


def bmp(w, h, scale, path):
    """Installer artwork: logo centred on the installer's white page."""
    img = Image.new("RGB", (w, h), "white")
    side = round(min(w, h) * scale)
    mark = logo(side)
    img.paste(mark, ((w - side) // 2, (h - side) // 2), mark)
    save(img, path)


full = svg(
    '<defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="#2dd4bf"/>'
    '<stop offset="1" stop-color="#0f4c75"/></linearGradient></defs>'
    '<rect x="32" y="32" width="960" height="960" rx="220" fill="url(#g)"/>' + glyph("#fff")
)
write(RES / "linux/code.svg", full)
write(BROWSER / "media/code-icon.svg", full)
for name, color, opacity in [("dark", "#fff", 0.08), ("light", "#000", 0.08), ("hcDark", "#fff", 0.2), ("hcLight", "#000", 0.2)]:
    write(BROWSER / f"parts/editor/media/letterpress-{name}.svg", svg(glyph(color, opacity), 260))

save(logo(512), RES / "linux/code.png")
save(logo(192), RES / "server/code-192.png")
save(logo(512), RES / "server/code-512.png")
sizes = [(n, n) for n in (16, 24, 32, 48, 64, 128, 256)]
for ico in ("win32/code.ico", "server/favicon.ico"):
    save(logo(256), RES / ico, sizes=sizes)
for n in (70, 150):
    save(logo(n), RES / f"win32/code_{n}x{n}.png")

# Same pixel sizes as upstream's installer bitmaps.
UP = {
    "big": {100: (164, 314), 125: (192, 386), 150: (246, 459), 175: (273, 556), 200: (328, 604), 225: (355, 700), 250: (410, 797)},
    "small": {100: (55, 55), 125: (64, 68), 150: (83, 80), 175: (92, 97), 200: (110, 106), 225: (119, 123), 250: (138, 140)},
}
for kind, table in UP.items():
    for pct, (w, h) in table.items():
        bmp(w, h, 0.6 if kind == "big" else 0.85, RES / f"win32/inno-{kind}-{pct}.bmp")
