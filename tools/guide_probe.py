"""One-off probe: how much match-level data do STRATZ guides give a free token?

Writes a token-free summary to probe/result.json (pushed to the probe branch).
"""

import json
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "extractor"))

import sources  # noqa: E402

PLAYERS = ("players { heroId position isRadiant isVictory item0Id item1Id item2Id item3Id "
           "item4Id item5Id }")
SKILLS = "players { heroId abilities { abilityId level } }"


def guides(hero, position, take, skip=0):
    q = (f"{{ heroStats {{ guide(heroId: {hero}, positionId: {position}, take: {take}, skip: {skip}) "
         f"{{ heroId matchCount guides {{ matchId match {{ id didRadiantWin startDateTime {PLAYERS} }} }} }} }} }}")
    return sources.stratz(q)["heroStats"]["guide"]


def summarize(lists):
    out = []
    for g in lists or []:
        rows = g.get("guides") or []
        full = 0
        positions_ok = 0
        items_ok = 0
        ability_counts = []
        for r in rows:
            m = r.get("match") or {}
            players = m.get("players") or []
            if len(players) == 10:
                full += 1
            if players and all(p.get("position") for p in players):
                positions_ok += 1
            if players and all(p.get("item0Id") is not None for p in players):
                items_ok += 1
            ability_counts.append(sum(len(p.get("abilities") or []) for p in players))
        out.append({"heroId": g.get("heroId"), "matchCount": g.get("matchCount"), "guides_returned": len(rows),
                    "with_10_players": full, "all_positions": positions_ok, "all_items": items_ok,
                    "avg_ability_rows_per_match": round(sum(ability_counts) / len(ability_counts), 1) if ability_counts else 0,
                    "start_times": sorted({(r.get("match") or {}).get("startDateTime") for r in rows if r.get("match")})[:1]
                    + sorted({(r.get("match") or {}).get("startDateTime") for r in rows if r.get("match")})[-1:]})
    return out


def attempt(report, name, fn):
    try:
        report[name] = fn()
    except Exception as err:  # report each query separately
        report[name] = {"error": sources.scrub(str(err))[:300]}
    time.sleep(2)


def main():
    report = {}
    t = time.time()
    attempt(report, "am_pos1_take10", lambda: summarize(guides(1, "POSITION_1", 10)))
    attempt(report, "am_pos1_take50", lambda: summarize(guides(1, "POSITION_1", 50)))
    attempt(report, "am_pos1_take100", lambda: summarize(guides(1, "POSITION_1", 100)))
    attempt(report, "am_pos1_skip50", lambda: summarize(guides(1, "POSITION_1", 50, 50)))
    attempt(report, "cm_pos5_take50", lambda: summarize(guides(5, "POSITION_5", 50)))
    attempt(report, "no_position_take50", lambda: summarize(sources.stratz(
        f"{{ heroStats {{ guide(heroId: 1, take: 50) {{ heroId matchCount guides {{ matchId match {{ id {PLAYERS} }} }} }} }} }}"
    )["heroStats"]["guide"]))
    # skill order for the guide player only (lighter than all 10 players)
    attempt(report, "skills_take10", lambda: [len(((g.get("matchPlayer") or {}).get("abilities") or []))
        for gl in sources.stratz("{ heroStats { guide(heroId: 1, positionId: POSITION_1, take: 10) "
                                  "{ guides { matchPlayer { abilities { abilityId level } } } } } }")["heroStats"]["guide"]
        for g in gl.get("guides") or []])
    sample = []
    attempt(report, "sample_match_players", lambda: [
        {k: p.get(k) for k in ("heroId", "position", "isRadiant", "isVictory", "item0Id", "item1Id")}
        for p in ((guides(1, "POSITION_1", 1)[0]["guides"] or [{}])[0].get("match") or {}).get("players") or []])
    report["seconds"] = round(time.time() - t, 1)
    os.makedirs("probe", exist_ok=True)
    with open("probe/result.json", "w", encoding="utf-8") as f:
        json.dump(report, f, indent=1)
    print(json.dumps(report, indent=1)[:3000])


if __name__ == "__main__":
    main()
