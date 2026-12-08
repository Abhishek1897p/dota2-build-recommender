"""Save OpenDota matches as small test fixtures: tests/review/matches/<id>.json.

Keeps only the fields docs/review-core.js reads, and drops player names and
account ids. Usage: python tools/save_fixture.py 9039280243 9127428140
"""
import json
import sys
import urllib.request
from pathlib import Path

MATCH_KEYS = ["match_id", "duration", "game_mode", "lobby_type", "radiant_win", "start_time",
              "radiant_score", "dire_score", "patch"]
PLAYER_KEYS = ["player_slot", "isRadiant", "hero_id", "net_worth", "lane_role", "lane", "kills", "deaths",
               "assists", "gold_per_min", "xp_per_min", "last_hits", "win", "benchmarks", "lh_t", "dn_t",
               "gold_t", "purchase_log", "ability_upgrades_arr", "lane_efficiency_pct",
               "teamfight_participation", "killed_by", "deaths_log", "obs_placed", "sen_placed",
               "camps_stacked", "buyback_count", "item_0", "item_1", "item_2", "item_3", "item_4", "item_5",
               "backpack_0", "backpack_1", "backpack_2", "position_est"]
OUT = Path(__file__).resolve().parent.parent / "tests" / "review" / "matches"


def trim(match):
    out = {k: match.get(k) for k in MATCH_KEYS}
    out["players"] = []
    for p in match["players"]:
        q = {k: p[k] for k in PLAYER_KEYS if k in p}
        if q.get("purchase_log"):
            q["purchase_log"] = [{"key": e["key"], "time": e["time"]} for e in q["purchase_log"]]
        if q.get("deaths_log"):
            q["deaths_log"] = [{"time": e["time"]} for e in q["deaths_log"]]
        for k in ("lh_t", "dn_t", "gold_t"):      # the review reads minutes 10 and 20 only
            if q.get(k):
                q[k] = q[k][:31]
        out["players"].append(q)
    return out


def main(ids):
    OUT.mkdir(parents=True, exist_ok=True)
    for match_id in ids:
        req = urllib.request.Request(f"https://api.opendota.com/api/matches/{match_id}",
                                     headers={"User-Agent": "dota2-build-recommender-tests"})
        match = json.load(urllib.request.urlopen(req, timeout=60))
        if len(match.get("players") or []) != 10:
            sys.exit(f"{match_id}: OpenDota returned no players")
        path = OUT / f"{match_id}.json"
        path.write_text(json.dumps(trim(match), separators=(",", ":")), encoding="utf-8")
        print(f"saved {path.name} ({path.stat().st_size // 1024} KB, parsed={bool(match['players'][0].get('purchase_log'))})")


if __name__ == "__main__":
    main(sys.argv[1:])
