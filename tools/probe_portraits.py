"""One-off check: where can alternate (arcana/persona) hero portraits be downloaded?"""
import json
import urllib.request

def head(url):
    try:
        req = urllib.request.Request(url, method="GET", headers={"User-Agent": "dota2-build-recommender (github.com/Abhishek1897p)"})
        with urllib.request.urlopen(req, timeout=20) as r:
            body = r.read(400000)
            return r.status, len(body), body
    except Exception as e:
        return str(e)[:60], 0, b""

CDN = "https://cdn.cloudflare.steamstatic.com/apps/dota2/images/dota_react/heroes/"
for name in ["spectre_alt1", "spectre_alt", "spectre_arcana", "dragon_knight_persona1", "npc_dota_hero_dragon_knight_persona1",
             "pudge_persona1", "phantom_assassin_persona1", "crystal_maiden_persona1", "mirana_persona1", "anti_mage_persona1",
             "antimage_persona1", "invoker_persona1", "spectre", "crops/spectre", "renders/spectre"]:
    for ext in (".png", ".webp"):
        s, n, _ = head(CDN + name + ext)
        print("CDN", name + ext, s, n)

for api in ["https://dota2.fandom.com/api.php?action=query&list=search&srsearch=arcana%20icon&srnamespace=6&srlimit=50&format=json",
            "https://dota2.fandom.com/api.php?action=query&list=categorymembers&cmtitle=Category:Hero_icons&cmlimit=50&format=json",
            "https://liquipedia.net/dota2/api.php?action=query&list=search&srsearch=persona%20icon%20dota2%20gameasset&srnamespace=6&srlimit=50&format=json",
            "https://liquipedia.net/commons/api.php?action=query&list=search&srsearch=arcana%20icon%20dota2%20gameasset&srnamespace=6&srlimit=50&format=json"]:
    s, n, b = head(api)
    print("API", api[:60], s, n)
    try:
        d = json.loads(b)
        items = d.get("query", {}).get("search") or d.get("query", {}).get("categorymembers") or []
        for it in items[:50]:
            print("   ", it.get("title"))
    except Exception as e:
        print("   parse fail", str(e)[:50], b[:200])
