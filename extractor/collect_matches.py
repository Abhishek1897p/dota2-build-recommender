"""Collect recent full matches (STRATZ guides) between the big 6-hourly runs.

STRATZ returns only the latest 10 matches per hero and position per request,
so asking more often is the only way to collect faster. This script only
adds matches to data/state and rewrites the draft tables built from them
(item_vs_enemy, item_with_ally, picks); every other published file is left
as it is.
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))

import build  # noqa: E402
import draft  # noqa: E402
import enchant  # noqa: E402
import hero_files  # noqa: E402
import run  # noqa: E402
import sources  # noqa: E402


def main():
    env = os.environ.get
    out_dir = env("OUT_DIR", os.path.join("data", "out"))
    state_dir = env("STATE_DIR", os.path.join("data", "state"))
    wait = float(env("STRATZ_WAIT", 1.5))

    const = build.Constants(sources.load_constants())
    hero_pos = build.hero_pos_rows(sources.stratz(run.stats_query())["heroStats"]["stats"], const)
    matches = draft.load_matches(state_dir)
    before, failed = len(matches), 0
    for hero in sorted({r["hero_id"] for r in hero_pos}):
        positions = [r["pos"] for r in hero_pos if r["hero_id"] == hero
                     and r["games"] >= run.MIN_POSITION_GAMES and r["position_share"] >= run.MIN_POSITION_SHARE]
        queries = zip(draft.guide_queries(hero, positions), draft.guide_queries(hero, positions, neutral=False)) if positions else []
        for query, plain in queries:
            time.sleep(wait)
            try:
                draft.merge(matches, draft.parse_guides(sources.stratz_or_fallback(query, plain)["heroStats"]))
            except RuntimeError as err:
                failed += 1
                print(f"  guides for hero {hero} failed: {str(err)[:120]}")

    matches = draft.prune(matches, int(time.time()), const.current_patch_start)
    draft.save_matches(matches, state_dir)
    os.makedirs(out_dir, exist_ok=True)
    vs_enemy, with_ally = draft.draft_rows(matches, const)
    run.write_csv(os.path.join(out_dir, "item_vs_enemy.csv"), vs_enemy)
    run.write_csv(os.path.join(out_dir, "item_with_ally.csv"), with_ally)
    run.write_csv(os.path.join(out_dir, "picks.csv"), draft.pick_list(matches, const))
    run.write_csv(os.path.join(out_dir, "final.csv"), draft.final_rows(matches, const))
    # Enchantments: sample recent parsed matches from OpenDota (STRATZ has no enchantment field)
    enchants = enchant.load(state_dir)
    enchant_new = enchant.collect(enchants, sources.get_json)
    enchants = enchant.prune(enchants, int(time.time()), const.current_patch_start)
    enchant.save(enchants, state_dir)
    neutral_text = sources.get_text(sources.NEUTRAL_ITEMS_URL)
    tiers = draft.neutral_tiers(neutral_text)
    if tiers:   # keep the last published neutral.csv if Valve's file cannot be read
        run.write_csv(os.path.join(out_dir, "neutral.csv"), draft.neutral_rows(matches, const, tiers)
                      + enchant.rows(enchants, const, enchant.tier_starts(neutral_text)))
    for name, rows in zip(("talent_vs_draft", "skill_vs_draft", "skill_order"), draft.choice_rows(matches, const)):
        run.write_csv(os.path.join(out_dir, f"{name}.csv"), rows)
    hero_files.write(out_dir, run.BRACKETS)

    report_path = os.path.join(out_dir, "last_run.json")
    report = json.load(open(report_path, encoding="utf-8")) if os.path.exists(report_path) else {}
    report.update({"enchant_matches_stored": len(enchants), "enchant_matches_new": enchant_new,
                   "guide_matches_stored": len(matches), "guide_matches_new": max(len(matches) - before, 0),
                   "guide_heroes_failed": failed, "matches_collected_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())})
    with open(report_path, "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2)
    print(json.dumps({k: report[k] for k in ("guide_matches_stored", "guide_matches_new", "guide_heroes_failed")}))


if __name__ == "__main__":
    main()
