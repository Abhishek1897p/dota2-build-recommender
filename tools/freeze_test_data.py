"""Freeze the site data the review tests need: tests/review/data/.

For every hero in tests/review/matches/*.json, copy its all-ranks hero file
from the data branch, plus the hero, item and ability name lists from
dotaconstants (trimmed to what review-core.js uses). Run again on purpose
after a big data change, then check the expected answers in the tests.
"""
import json
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MATCHES = ROOT / "tests" / "review" / "matches"
OUT = ROOT / "tests" / "review" / "data"
DATA = "https://raw.githubusercontent.com/Abhishek1897p/dota2-build-recommender/data/out/hero/"
CONST = "https://raw.githubusercontent.com/odota/dotaconstants/master/build/"


def get(url):
    return json.load(urllib.request.urlopen(url, timeout=60))


def slug(name):   # same rule as the page's slugOf
    import re
    return re.sub(r"^_+|_+$", "", re.sub(r"[^a-z0-9]+", "_", name.lower()))


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    heroes = get(CONST + "heroes.json")
    items = get(CONST + "items.json")
    ability_ids = get(CONST + "ability_ids.json")
    abilities = get(CONST + "abilities.json")
    matches = [json.loads(p.read_text(encoding="utf-8")) for p in sorted(MATCHES.glob("*.json"))]
    hero_ids = {pl["hero_id"] for m in matches for pl in m["players"]}
    upgrade_ids = {str(a) for m in matches for pl in m["players"] for a in pl.get("ability_upgrades_arr") or []}

    consts = {
        "heroes": {str(h["id"]): {"id": h["id"], "name": h["name"], "localized_name": h["localized_name"]}
                   for h in heroes.values()},
        "items": {k: {"id": v.get("id"), "dname": v.get("dname"), "cost": v.get("cost")}
                  for k, v in items.items() if v.get("dname")},
        "abilities": {i: {"key": ability_ids[i], "dname": (abilities.get(ability_ids[i]) or {}).get("dname")}
                      for i in sorted(upgrade_ids) if i in ability_ids},
    }
    (OUT / "constants.json").write_text(json.dumps(consts, separators=(",", ":"), sort_keys=True), encoding="utf-8")
    names = {str(h["id"]): h["localized_name"] for h in heroes.values()}
    for hid in sorted(hero_ids):
        name = names[str(hid)]
        (OUT / f"{slug(name)}.json").write_bytes(urllib.request.urlopen(DATA + slug(name) + ".json", timeout=60).read())
    print(f"froze {len(hero_ids)} hero files and constants into {OUT}")


if __name__ == "__main__":
    main()
