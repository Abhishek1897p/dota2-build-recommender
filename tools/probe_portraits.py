"""One-off check: list the Dota 2 wiki's custom (arcana/persona) hero icons."""
import json
import urllib.request

UA = {"User-Agent": "dota2-build-recommender (github.com/Abhishek1897p)"}
API = "https://dota2.fandom.com/api.php"

def get(params):
    q = "&".join(f"{k}={urllib.parse.quote(str(v))}" for k, v in params.items())
    with urllib.request.urlopen(urllib.request.Request(f"{API}?{q}&format=json", headers=UA), timeout=30) as r:
        return json.load(r)

import urllib.parse
for cat in ["Category:Custom hero icons", "Category:Labeled hero icons"]:
    d = get({"action": "query", "generator": "categorymembers", "gcmtitle": cat, "gcmlimit": 500,
             "prop": "imageinfo", "iiprop": "url|size"})
    pages = d.get("query", {}).get("pages", {})
    print(cat, len(pages), "continue" in d)
    for p in sorted(pages.values(), key=lambda p: p["title"])[:400]:
        ii = (p.get("imageinfo") or [{}])[0]
        print("   ", p["title"], ii.get("width"), ii.get("height"), ii.get("url", "")[:110])
