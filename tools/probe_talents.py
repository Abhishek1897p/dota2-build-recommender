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
QUERIES = {
    # guide entry's own fields (maybe the guide player's abilities sit here)
    "introspect": "{ " + " ".join(
        f'{t}: __type(name: "{t}") {{ fields {{ name type {{ name kind ofType {{ name }} }} }} }}' for t in TYPES) + " }",
    # all 10 players' abilities, 1 match: does complexity allow it?
    "all_players_take1": "{ heroStats { guide(heroId: 1, positionId: POSITION_1, take: 1) { guides { matchId "
                         "match { players { heroId abilities { abilityId level time } } } } } } }",
    # 10 matches, all players' abilities
    "all_players_take10": "{ heroStats { guide(heroId: 1, positionId: POSITION_1, take: 10) { guides { matchId "
                          "match { players { heroId abilities { abilityId level } } } } } } }",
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
