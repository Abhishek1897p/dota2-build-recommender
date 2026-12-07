"""Diagnostic: what does STRATZ return for our pending matches, and what heroStats offers?

Writes a summary (no token, no player IDs) to probe/result.json.
Run from the repo root with STRATZ_TOKEN set and the data branch in ./data.
"""

import gzip
import json
import os
import sys
import urllib.request

sys.path.insert(0, os.path.dirname(__file__))

import sources  # noqa: E402

FIELDS = "id parsedDateTime statsDateTime isStats players { heroId isRadiant position lane role }"


def ask(ids=None, raw_query=None):
    query = raw_query or ("{ " + " ".join(f"m{i}: match(id: {int(x)}) {{ {FIELDS} }}" for i, x in enumerate(ids)) + " }")
    request = urllib.request.Request(
        sources.STRATZ_URL,
        data=json.dumps({"query": query}).encode(),
        headers={"Authorization": f"Bearer {os.environ['STRATZ_TOKEN'].strip()}",
                 "Content-Type": "application/json", "User-Agent": "STRATZ_API"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return response.status, json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        return err.code, {"http_error_body": sources._scrub(err.read().decode("utf-8", "replace")[:500])}


def summarize(ids):
    status, body = ask(ids)
    data = body.get("data") or {}
    out = {"http_status": status,
           "errors": [sources._scrub(str(e.get("message")))[:300] for e in body.get("errors", [])][:5],
           "http_error_body": body.get("http_error_body"),
           "matches": []}
    for alias in sorted(data, key=lambda a: int(a[1:])):
        m = data[alias]
        if m is None:
            out["matches"].append({"alias": alias, "result": None})
            continue
        players = m.get("players") or []
        out["matches"].append({
            "id": m.get("id"),
            "parsedDateTime": m.get("parsedDateTime"),
            "statsDateTime": m.get("statsDateTime"),
            "isStats": m.get("isStats"),
            "players": [[p.get("heroId"), p.get("isRadiant"), p.get("position"), p.get("lane"), p.get("role")]
                        for p in players],
        })
    return out


def raw(query):
    status, body = ask(raw_query=query)
    return {"http_status": status, "body": json.loads(sources._scrub(json.dumps(body)))}


def main():
    report = {
        "items_am_pos1": raw("{ heroStats { itemFullPurchase(heroId: 1, positionIds: [POSITION_1]) { itemId instance time matchCount winCount week } } }"),
        "skill_max_am_pos1": raw("{ heroStats { abilityMaxLevel(heroId: 1, positionIds: [POSITION_1]) { abilityId level matchCount winCount position } } }"),
        "skill_min_am_pos1": raw("{ heroStats { abilityMinLevel(heroId: 1, positionIds: [POSITION_1]) { abilityId level matchCount winCount position } } }"),
        "matchup_am": raw("{ heroStats { matchUp(heroId: 1, take: 200) { heroId matchCountVs matchCountWith vs { heroId2 matchCount winCount synergy } with { heroId2 matchCount winCount synergy } } } }"),
        "stats_all_by_pos": raw("{ heroStats { stats(groupByPosition: true) { heroId position matchCount winCount week } } }"),
        "alias_batch_test": raw("{ heroStats { p1: itemFullPurchase(heroId: 2, positionIds: [POSITION_3]) { itemId matchCount } p2: abilityMaxLevel(heroId: 2, positionIds: [POSITION_3]) { abilityId level matchCount } } }"),
    }
    os.makedirs("probe", exist_ok=True)
    with open("probe/result.json", "w", encoding="utf-8") as f:
        json.dump(report, f, indent=1)
    print(json.dumps(report, indent=1)[:4000])


if __name__ == "__main__":
    main()
