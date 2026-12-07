"""One-off check: can STRATZ guides tell us each player's talents/skills?

Writes probe/talents.json with the answer (or error) for a few small
queries. Run from the "Probe STRATZ" workflow; prints no token.
"""
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "extractor"))
import sources  # noqa: E402

TYPES = ["HeroGuideType", "HeroGuideListType", "MatchPlayerType", "PlayerAbilityType"]
GF = ("guides { matchId matchPlayer { abilities { abilityId level isTalent } } match { id startDateTime "
      "players { heroId position isRadiant isVictory item0Id item1Id item2Id item3Id item4Id item5Id } } }")
QUERIES = {
    "introspect": "{ " + " ".join(
        f'{t}: __type(name: "{t}") {{ fields {{ name type {{ name kind ofType {{ name }} }} }} }}' for t in TYPES) + " }",
    # the guide player's own skill order, with today's match fields, 1 position
    "guide_player_1pos": "{ heroStats { g1: guide(heroId: 1, positionId: POSITION_1, take: 10) { " + GF + " } } }",
    # same, 3 positions in one request (what the collector sends today)
    "guide_player_3pos": "{ heroStats { " + " ".join(
        f"g{p}: guide(heroId: 74, positionId: POSITION_{p}, take: 10) {{ {GF} }}" for p in (1, 2, 3)) + " } }",
}


def main():
    out = {}
    for name, q in QUERIES.items():
        try:
            data = sources.stratz(q, retries=1)
            text = json.dumps(data)
            out[name] = {"ok": True, "size": len(text), "sample": data}
        except Exception as err:  # noqa: BLE001 - we want every failure recorded
            out[name] = {"ok": False, "error": sources.scrub(str(err))[:600]}
    # keep the file small: trim long lists
    def trim(o, depth=0):
        if isinstance(o, list):
            return [trim(x, depth + 1) for x in o[:3]] + ([f"... {len(o) - 3} more"] if len(o) > 3 else [])
        if isinstance(o, dict):
            return {k: trim(v, depth + 1) for k, v in o.items()}
        return o
    os.makedirs("probe", exist_ok=True)
    with open("probe/talents.json", "w", encoding="utf-8") as f:
        json.dump({k: ({**v, "sample": trim(v["sample"])} if v.get("ok") else v) for k, v in out.items()}
                  | {"introspect_full": out["introspect"].get("sample") if out["introspect"].get("ok") else None},
                  f, indent=1)
    print(json.dumps({k: v.get("ok") for k, v in out.items()}))


if __name__ == "__main__":
    main()
