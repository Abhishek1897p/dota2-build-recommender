"""Make every app icon from brand/icon.svg (web page + Android app).

    pip install cairosvg
    python tools/make_icons.py

Writes docs/icon-*.png, docs/apple-touch-icon.png and the Android
mipmap/ files. Change the icon = edit brand/icon.svg, run this, commit.
"""
import io
import os

import cairosvg
from PIL import Image, ImageDraw

ROOT = os.path.join(os.path.dirname(__file__), "..")
SVG = os.path.join(ROOT, "brand", "icon.svg")
DOCS = os.path.join(ROOT, "docs")
RES = os.path.join(ROOT, "android", "app", "src", "main", "res")
BACKGROUND = "#0e1217"


def render(size):
    png = cairosvg.svg2png(url=SVG, output_width=size, output_height=size)
    return Image.open(io.BytesIO(png)).convert("RGBA")


def rounded(img, radius=0.22):
    mask = Image.new("L", img.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, img.width - 1, img.height - 1],
                                           radius=int(img.width * radius), fill=255)
    out = Image.new("RGBA", img.size, (0, 0, 0, 0))
    out.paste(img, (0, 0), mask)
    return out


def save(img, *parts):
    path = os.path.join(*parts)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    img.save(path)
    print("wrote", os.path.relpath(path, ROOT))


def main():
    # Web page / installable web app
    save(rounded(render(192)), DOCS, "icon-192.png")
    save(rounded(render(512)), DOCS, "icon-512.png")
    save(render(512), DOCS, "icon-maskable-512.png")          # full bleed; the phone masks it
    save(render(180).convert("RGB"), DOCS, "apple-touch-icon.png")

    # Android: legacy square icons + adaptive icon foreground (108dp canvas)
    for folder, legacy, fg in (("mdpi", 48, 108), ("hdpi", 72, 162), ("xhdpi", 96, 216),
                               ("xxhdpi", 144, 324), ("xxxhdpi", 192, 432)):
        save(rounded(render(legacy)), RES, f"mipmap-{folder}", "ic_launcher.png")
        save(render(fg), RES, f"mipmap-{folder}", "ic_launcher_foreground.png")
    os.makedirs(os.path.join(RES, "mipmap-anydpi-v26"), exist_ok=True)
    with open(os.path.join(RES, "mipmap-anydpi-v26", "ic_launcher.xml"), "w") as f:
        f.write('<?xml version="1.0" encoding="utf-8"?>\n'
                '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
                '    <background android:drawable="@color/background_color" />\n'
                '    <foreground android:drawable="@mipmap/ic_launcher_foreground" />\n'
                '</adaptive-icon>\n')
    print("wrote android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml")


if __name__ == "__main__":
    main()
