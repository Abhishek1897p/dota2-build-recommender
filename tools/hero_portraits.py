"""Download every hero portrait once and keep small copies in docs/heroes/.

The page uses them to recognise heroes in a screenshot. They are served from
the same site, so the browser may read their pixels (Steam's CDN does not allow that).
Run by .github/workflows/portraits.yml; only new or changed heroes are written.
"""
import io
import json
import os
import urllib.request

from PIL import Image

CONST = "https://raw.githubusercontent.com/odota/dotaconstants/master/build/heroes.json"
CDN = "https://cdn.cloudflare.steamstatic.com"
OUT = os.path.join(os.path.dirname(__file__), "..", "docs", "heroes")
SIZE = (128, 72)   # 16:9, same shape as the in-game portraits


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "dota2-build-recommender"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read()


SPRITE_TILE = (64, 36)   # one small sheet the page downloads for photo matching
SPRITE_COLS = 16


def write_sprite(index):
    """All portraits on one sheet, in index order, row by row."""
    w, h = SPRITE_TILE
    rows = -(-len(index) // SPRITE_COLS)
    sheet = Image.new("RGB", (w * SPRITE_COLS, h * rows))
    for n, hero in enumerate(index):
        img = Image.open(os.path.join(OUT, f"{hero['id']}.png")).convert("RGB").resize(SPRITE_TILE, Image.LANCZOS)
        sheet.paste(img, ((n % SPRITE_COLS) * w, (n // SPRITE_COLS) * h))
    sheet.save(os.path.join(OUT, "sprite.jpg"), "JPEG", quality=90)


ABILITY_TILE = 32         # ability icons: tell your own hero from the HUD


def write_ability_sprite(heroes, index):
    """Each hero's ability icons on one sheet; index[n]['abilities'] = tile numbers."""
    base = CONST.rsplit("/", 1)[0]
    hero_abilities = json.loads(get(base + "/hero_abilities.json"))
    abilities = json.loads(get(base + "/abilities.json"))
    tiles = []
    for entry in index:
        h = heroes[str(entry["id"])]
        entry["abilities"] = []
        for key in hero_abilities.get(h["name"], {}).get("abilities", []):
            img = (abilities.get(key) or {}).get("img")
            if key == "generic_hidden" or not img:
                continue
            try:
                icon = Image.open(io.BytesIO(get(CDN + img.split("?")[0]))).convert("RGB")
            except Exception as err:   # a missing icon only weakens matching
                print(f"  no icon for {key}: {err}")
                continue
            entry["abilities"].append(len(tiles))
            tiles.append(icon.resize((ABILITY_TILE, ABILITY_TILE), Image.LANCZOS))
    cols = 32
    sheet = Image.new("RGB", (ABILITY_TILE * cols, ABILITY_TILE * -(-len(tiles) // cols)))
    for n, t in enumerate(tiles):
        sheet.paste(t, ((n % cols) * ABILITY_TILE, (n // cols) * ABILITY_TILE))
    sheet.save(os.path.join(OUT, "abilities.jpg"), "JPEG", quality=90)
    return {"tile": ABILITY_TILE, "cols": cols}


def main():
    os.makedirs(OUT, exist_ok=True)
    heroes = json.loads(get(CONST))
    index = []
    for h in sorted(heroes.values(), key=lambda h: h["id"]):
        img = Image.open(io.BytesIO(get(CDN + h["img"].split("?")[0]))).convert("RGB")
        img = img.resize(SIZE, Image.LANCZOS)
        buf = io.BytesIO()
        img.save(buf, "PNG", optimize=True)
        path = os.path.join(OUT, f"{h['id']}.png")
        if not os.path.exists(path) or open(path, "rb").read() != buf.getvalue():
            open(path, "wb").write(buf.getvalue())
        index.append({"id": h["id"], "name": h["localized_name"]})
    write_sprite(index)
    ability_sheet = write_ability_sprite(heroes, index)
    with open(os.path.join(OUT, "index.json"), "w", encoding="utf-8") as f:
        json.dump({"tile": SPRITE_TILE, "cols": SPRITE_COLS, "abilities": ability_sheet, "heroes": index},
                  f, separators=(",", ":"))
    print(f"{len(index)} heroes")


if __name__ == "__main__":
    main()
