"""Download every hero portrait once and keep small copies in docs/heroes/.

The page uses them to recognise heroes in a screenshot. They are served from
the same site, so the browser may read their pixels (Steam's CDN does not allow that).
Run by .github/workflows/portraits.yml; only new or changed heroes are written.
Arcana/persona portraits come from the Dota 2 wiki's "Custom hero icons" category.
"""
import io
import json
import os
import urllib.parse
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


WIKI_API = "https://dota2.fandom.com/api.php"
SKIN_CATEGORY = "Category:Custom hero icons"   # arcana / persona top-bar portraits


def skin_portraits(index):
    """Arcana and persona portraits from the Dota 2 wiki: [(hero name, skin title, image)]."""
    url = (f"{WIKI_API}?action=query&generator=categorymembers&gcmtitle={urllib.parse.quote(SKIN_CATEGORY)}"
           "&gcmlimit=500&prop=imageinfo&iiprop=url&format=json")
    pages = json.loads(get(url)).get("query", {}).get("pages", {}).values()
    names = sorted((h["name"] for h in index), key=len, reverse=True)   # "Queen of Pain" before "Pain"
    out = []
    for p in sorted(pages, key=lambda p: p["title"]):
        title = p["title"].removeprefix("File:").rsplit(".", 1)[0]
        hero = next((n for n in names if n.lower() in title.lower()), None)
        link = (p.get("imageinfo") or [{}])[0].get("url")
        if not hero or not link:
            print(f"  skipped skin {title}")
            continue
        try:
            img = Image.open(io.BytesIO(get(link))).convert("RGB").resize(SIZE, Image.LANCZOS)
        except Exception as err:
            print(f"  skin {title} failed: {err}")
            continue
        out.append((hero, title, img))
    return out


def write_sprite(index, skins=()):
    """All portraits on one sheet, row by row: every hero in index order, then the skins."""
    w, h = SPRITE_TILE
    images = [Image.open(os.path.join(OUT, f"{hero['id']}.png")).convert("RGB") for hero in index]
    images += [img for _, _, img in skins]
    sheet = Image.new("RGB", (w * SPRITE_COLS, h * -(-len(images) // SPRITE_COLS)))
    for n, img in enumerate(images):
        sheet.paste(img.resize(SPRITE_TILE, Image.LANCZOS), ((n % SPRITE_COLS) * w, (n // SPRITE_COLS) * h))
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
    try:
        skins = skin_portraits(index)
    except Exception as err:   # wiki down: keep the default portraits only
        print(f"  skins unavailable: {err}")
        skins = []
    write_sprite(index, skins)
    ability_sheet = write_ability_sprite(heroes, index)
    with open(os.path.join(OUT, "index.json"), "w", encoding="utf-8") as f:
        json.dump({"tile": SPRITE_TILE, "cols": SPRITE_COLS, "abilities": ability_sheet, "heroes": index,
                   "skins": [{"name": hero, "skin": title} for hero, title, _ in skins]},
                  f, separators=(",", ":"))
    print(f"{len(skins)} skin portraits")
    print(f"{len(index)} heroes")


if __name__ == "__main__":
    main()
