"""Offline tests on a real STRATZ sample (Anti-Mage, Dec 2026). No token needed.

Run from the repo root:  python -m unittest discover -s tests -v
"""

import csv
import json
import math
import os
import sys
import tempfile
import unittest
from unittest import mock

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, "..", "extractor"))

import build  # noqa: E402
import run  # noqa: E402


def fixture(name):
    with open(os.path.join(HERE, "fixtures", name), encoding="utf-8") as f:
        return json.load(f)


CONST_RAW = fixture("constants_sample.json")
STRATZ = fixture("stratz_sample.json")


class BuildTests(unittest.TestCase):
    def setUp(self):
        self.const = build.Constants(CONST_RAW)
        self.hero_pos = build.hero_pos_rows(STRATZ["stats"], self.const)
        self.base = build.skill_base(1, STRATZ["min_1_1"], self.const)

    def test_ability_icons(self):
        icons = self.const.ability_icons["Anti-Mage"]
        self.assertEqual(icons.get("Mana Break"), "antimage_mana_break")
        self.assertNotIn("generic_hidden", icons.values())

    def test_hero_pos(self):
        am1 = next(r for r in self.hero_pos if r["hero_id"] == 1 and r["pos"] == 1)
        self.assertEqual((am1["hero"], am1["games"]), ("Anti-Mage", 58841))
        shares = sum(r["position_share"] for r in self.hero_pos if r["hero_id"] == 1)
        self.assertAlmostEqual(shares, 1.0, places=2)

    def test_skill_base_counts_games_not_skill_points(self):
        # 77,363 games: every game skills Blink and Mana Break once
        self.assertEqual(self.base, (77363, 36540))

    def test_items(self):
        items = {r["item"]: r for r in build.item_rows(1, 1, STRATZ["items_1_1"], *self.base, self.const)}
        bf = items["Battle Fury"]
        self.assertEqual(bf["games"], 75510)               # summed over purchase minutes
        self.assertLessEqual(max(r["pick_rate"] for r in items.values()), 1.0)
        self.assertTrue(14 <= bf["avg_minute"] <= 16)
        self.assertNotIn("Tango", items)                    # consumables excluded

    def boots_const(self):
        raw = json.loads(json.dumps(CONST_RAW))
        raw["item_ids"].update({"63": "power_treads", "50": "phase_boots", "48": "travel_boots",
                                "609": "aghanims_shard", "41": "bottle"})
        raw["items"].update({
            "power_treads": {"dname": "Power Treads", "cost": 1400, "qual": "common", "created": True},
            "phase_boots": {"dname": "Phase Boots", "cost": 1500, "qual": "common", "created": True},
            "travel_boots": {"dname": "Boots of Travel", "cost": 2500, "qual": "common", "created": True},
            "aghanims_shard": {"dname": "Aghanim's Shard", "cost": 1400, "qual": "rare"},
            "bottle": {"dname": "Bottle", "cost": 675, "qual": "common"}})
        return build.Constants(raw)

    def test_boots_come_from_their_own_list(self):
        const = self.boots_const()
        games = self.base[0]
        # STRATZ boots rows: "time" is total seconds over the item's games (real AM Treads: 507 s a game)
        row = lambda item, inst, minute, share, wr: {"itemId": item, "instance": inst, "matchCount": int(games * share),
                                                     "winCount": int(games * share * wr), "time": minute * 60 * int(games * share)}
        boots = [row(63, 0, 9, 0.5, 0.5),
                 row(63, 1, 30, 0.01, 0.5),      # second purchase: ignored
                 row(50, 0, 8, 0.1, 0.5),        # other early boots: dropped from the build
                 row(48, 0, 31, 0.55, 0.55),     # Travel: more bought than Treads, but late, so an upgrade
                 row(145, 0, 15, 9.0, 0.0)]      # also in the full list: not counted twice
        items = build.item_rows(1, 1, STRATZ["items_1_1"], *self.base, const, boots=boots)
        by = {r["item"]: r for r in items}
        self.assertEqual(by["Power Treads"]["games"], int(games * 0.5))
        self.assertAlmostEqual(by["Power Treads"]["avg_minute"], 9.0, places=1)
        self.assertEqual(by["Battle Fury"]["games"], 75510)
        row = build.build_summary_row(self.hero_pos[0], items, [], [])
        self.assertIn("Power Treads (9m)", row["core_items"])
        self.assertNotIn("Phase Boots", row["core_items"] + " ".join(row[f"item_{n}"] for n in range(1, 11)))
        self.assertIn("Boots of Travel (31m)", [row[f"item_{n}"] for n in range(1, 11)])   # late upgrade stays

    def test_shard_and_bottle_count_as_build_items(self):
        const = self.boots_const()
        self.assertIn(609, const.build_item)
        self.assertIn(41, const.build_item)

    def test_hero_query_asks_for_boots_unless_told_not_to(self):
        self.assertIn("b1: itemBootPurchase(heroId: 1, positionIds: [POSITION_1])", run.hero_query(1, [1, 2]))
        self.assertNotIn("itemBootPurchase", run.hero_query(1, [1, 2], boots=False))
        self.assertIn("s2: itemStartingPurchase(heroId: 1, positionIds: [POSITION_2])", run.hero_query(1, [1, 2]))
        self.assertNotIn("itemStartingPurchase", run.hero_query(1, [1, 2], starting=False))

    def test_hero_data_retries_without_boots(self):
        calls = []
        def fake(query):
            calls.append(query)
            if "itemBootPurchase" in query:
                raise RuntimeError("STRATZ error: query too complex")
            return {"heroStats": {"i1": []}}
        with mock.patch.object(run.sources, "stratz", fake):
            self.assertEqual(run.hero_data(7, [1]), {"i1": []})
        self.assertEqual(len(calls), 3)            # with both, without starting items, without boots too
        self.assertIn(7, run.BOOTS_SKIPPED)

    def test_hero_data_drops_only_starting_items_first(self):
        calls = []
        def fake(query):
            calls.append(query)
            if "itemStartingPurchase" in query:
                raise RuntimeError("STRATZ error: Cannot query field itemStartingPurchase")
            return {"heroStats": {"b1": []}}
        with mock.patch.object(run.sources, "stratz", fake):
            run.hero_data(8, [1])
        self.assertEqual(len(calls), 2)
        self.assertIn("itemBootPurchase", calls[1])
        self.assertIn(8, run.STARTING_SKIPPED)
        self.assertNotIn(8, run.BOOTS_SKIPPED)

    def test_rate_limit_is_not_retried_with_fewer_fields(self):
        calls = []
        def fake(query):
            calls.append(query)
            raise RuntimeError("Request failed: HTTP 429: API rate limit exceeded")
        with mock.patch.object(run.sources, "stratz", fake):
            with self.assertRaises(RuntimeError):
                run.hero_data(9, [1])
            with self.assertRaises(RuntimeError):
                run.sources.stratz_or_fallback("{ a }", "{ b }")
        self.assertEqual(len(calls), 2)          # one try each, no fallback
        self.assertNotIn(9, run.BOOTS_SKIPPED)

    def test_starting_items(self):
        raw = json.loads(json.dumps(CONST_RAW))
        raw["item_ids"].update({"44": "tango", "16": "branches", "11": "quelling_blade", "42": "ward_observer"})
        raw["items"].update({"tango": {"dname": "Tango", "cost": 90, "qual": "consumable"},
                             "branches": {"dname": "Iron Branch", "cost": 50},
                             "quelling_blade": {"dname": "Quelling Blade", "cost": 100},
                             "ward_observer": {"dname": "Observer Ward", "cost": 0, "qual": "consumable"}})
        const = build.Constants(raw)
        rows = [{"itemId": 44, "instance": 0, "matchCount": 950, "wasGiven": False},
                {"itemId": 44, "instance": 0, "matchCount": 400, "wasGiven": True},    # given by a teammate: left out
                {"itemId": 16, "instance": 0, "matchCount": 900}, {"itemId": 16, "instance": 1, "matchCount": 700},
                {"itemId": 11, "instance": 0, "matchCount": 600},
                {"itemId": 42, "instance": 0, "matchCount": 100}]                     # 10%: not shown
        self.assertEqual(build.starting_items(rows, 1000, const), "Tango, Iron Branch x2, Quelling Blade")
        self.assertEqual(build.starting_items(rows, 0, const), "")
        row = build.build_summary_row(self.hero_pos[0], [], [], [], starting="Tango")
        self.assertEqual(row["starting_items"], "Tango")

    def neutral_const(self):
        raw = json.loads(json.dumps(CONST_RAW))
        raw["item_ids"].update({"1": "art_a", "2": "art_b", "3": "art_c", "4": "enhancement_vast", "5": "enhancement_quickened"})
        for k in ("art_a", "art_b", "art_c", "enhancement_vast", "enhancement_quickened"):
            raw["items"][k] = {"dname": k.replace("_", " ").title(), "cost": 0}
        return build.Constants(raw)

    def test_neutral_items_compared_within_tier_and_kind(self):
        rows = [{"itemId": 1, "matchCount": 2000, "winCount": 1000, "equippedMatchCount": 1000, "equippedMatchWinCount": 600},
                {"itemId": 2, "matchCount": 1000, "winCount": 450},
                {"itemId": 3, "matchCount": 10, "winCount": 9},          # too few games: hidden, still in the tier average
                {"itemId": 4, "matchCount": 500, "winCount": 250},
                {"itemId": 5, "matchCount": 500, "winCount": 300},
                {"itemId": 999, "matchCount": 500, "winCount": 300}]     # unknown id: skipped
        out = build.neutral_rows(1, 1, rows, self.neutral_const(), {1: 1, 2: 1, 3: 1, 4: 1, 5: 1})
        by = {r["item"]: r for r in out}
        self.assertEqual(set(by), {"Art A", "Art B", "Enhancement Vast", "Enhancement Quickened"})
        self.assertEqual(by["Art A"]["games"], 1000)                     # equipped games when known
        self.assertEqual(by["Enhancement Vast"]["kind"], "enchantment")
        self.assertGreater(by["Art A"]["lift_vs_tier"], 0)
        self.assertLess(by["Art B"]["lift_vs_tier"], 0)
        self.assertAlmostEqual(by["Art A"]["share_in_tier"], 1000 / 2010, places=3)
        self.assertEqual(out[0]["item"], "Art A")                        # best first within tier and kind

    def test_guides_retry_without_the_neutral_field(self):
        sent = []
        def fake(q):
            sent.append(q)
            if "neutral0Id" in q:
                raise RuntimeError("STRATZ error: Cannot query field neutral0Id")
            return {"heroStats": {}}
        with mock.patch.object(run.sources, "stratz", fake):
            self.assertEqual(run.sources.stratz_or_fallback("{ a neutral0Id }", "{ a }"), {"heroStats": {}})
            with self.assertRaises(RuntimeError):
                run.sources.stratz_or_fallback("{ a neutral0Id }", None)
        self.assertEqual(sent[:2], ["{ a neutral0Id }", "{ a }"])

    def test_skills_use_only_the_heros_own_abilities(self):
        skills = build.skill_rows(1, 1, STRATZ["max_1_1"], STRATZ["min_1_1"], self.const)
        names = [r["ability"] for r in skills]
        self.assertEqual(names[:3], ["Blink", "Mana Break", "Counterspell"])
        self.assertEqual(skills[-1]["ability"], "Mana Void")   # no max data -> last
        self.assertIsNone(skills[-1]["max_level"])
        self.assertEqual([r["priority"] for r in skills], [1, 2, 3, 4])

    def test_talents_split_by_tier(self):
        talents = build.talent_rows(1, 1, STRATZ["min_1_1"], self.const)
        for tier in {t["tier"] for t in talents}:
            opts = [t for t in talents if t["tier"] == tier]
            if any(t["pick_rate_in_tier"] is None for t in opts):   # a filled-in option: shares unknown
                self.assertTrue(all(t["pick_rate_in_tier"] is None for t in opts))
                continue
            self.assertAlmostEqual(sum(t["pick_rate_in_tier"] for t in opts), 1.0, places=3)

    def test_missing_talent_option_is_filled_in_without_rates(self):
        # STRATZ reports only one level-15 option (id 11); dotaconstants lists 11 and 12.
        c = build.Constants.__new__(build.Constants)
        c.hero_talent_tier = {(1, 11): 15, (1, 12): 15, (1, 21): 20, (1, 22): 20}
        c.talent_tier, c.talent_heroes = dict((a, t) for (_, a), t in c.hero_talent_tier.items()), {1}
        c.hero_talent_list = {1: {15: [11, 12], 20: [21, 22]}}
        c.hero_name, c.ability_name = {1: "Hero"}, {11: "A", 12: "New talent", 21: "C", 22: "D"}
        rows = build.talent_rows(1, 1, [{"abilityId": 11, "matchCount": 100, "winCount": 55},
                                        {"abilityId": 21, "matchCount": 60, "winCount": 30},
                                        {"abilityId": 22, "matchCount": 40, "winCount": 22}], c)
        l15 = [r for r in rows if r["tier"] == 15]
        self.assertEqual([r["talent"] for r in l15], ["A", "New talent"])
        self.assertEqual(l15[1]["games"], 0)
        self.assertIsNone(l15[1]["win_rate"])
        self.assertIsNone(l15[0]["pick_rate_in_tier"])      # not "100% picked"
        self.assertEqual(l15[0]["win_rate"], 0.55)           # its own win rate is still real
        l20 = [r for r in rows if r["tier"] == 20]
        self.assertEqual([r["pick_rate_in_tier"] for r in l20], [0.6, 0.4])   # complete tiers unchanged

    def test_matchups(self):
        vs, with_ = build.matchup_rows(1, STRATZ["matchup_1"], 0.48, self.const)
        self.assertGreater(len(vs), 100)
        self.assertGreater(len(with_), 100)
        worst = min(vs, key=lambda r: r["lift"])
        self.assertLess(worst["lift"], 0)
        self.assertTrue(all(r["games"] >= build.MIN_MATCHUP_GAMES for r in vs))

    def test_summary_row(self):
        items = build.item_rows(1, 1, STRATZ["items_1_1"], *self.base, self.const)
        skills = build.skill_rows(1, 1, STRATZ["max_1_1"], STRATZ["min_1_1"], self.const)
        talents = build.talent_rows(1, 1, STRATZ["min_1_1"], self.const)
        am1 = next(r for r in self.hero_pos if r["hero_id"] == 1 and r["pos"] == 1)
        row = build.build_summary_row(am1, items, skills, talents, "7.42")
        self.assertEqual(row["patch"], "7.42")
        # item_1..item_10 in buy order: minutes never go down
        minutes = [float(row[f"item_{n}"].rsplit("(", 1)[1].rstrip("m)")) for n in range(1, 11) if row[f"item_{n}"]]
        self.assertEqual(len(minutes), 10)
        self.assertEqual(minutes, sorted(minutes))
        self.assertIn(row["build_confidence"], {"High", "Medium", "Low"})
        self.assertIn("Battle Fury", row["core_items"])
        self.assertTrue(row["skill_priority"].startswith("Blink"))
        self.assertNotEqual(row["best_early_item"], "Aghanim's Blessing")  # late item bias filtered
        self.assertTrue(row["has_item_data"])

    def test_summary_row_without_items_says_so(self):
        am1 = next(r for r in self.hero_pos if r["hero_id"] == 1 and r["pos"] == 1)
        row = build.build_summary_row(am1, [], [], [])
        self.assertEqual(row["core_items"], "Not enough item data for this position")
        self.assertEqual((row["item_1"], row["build_confidence"]), ("", "No data"))
        self.assertFalse(row["has_item_data"])


class StratzTalentTests(unittest.TestCase):
    def test_slots_map_to_tiers_and_names(self):
        const = build.Constants(CONST_RAW)
        added = const.add_stratz_talents([{"id": 1, "talents": [{"abilityId": 5024, "slot": 0}, {"abilityId": 5059, "slot": 1}]}])
        self.assertEqual((added, const.talent_tier[5024], const.talent_tier[5059]), (2, 10, 10))
        const.ability_name.pop(5024, None)
        const.add_stratz_ability_names([{"id": 5024, "language": {"displayName": "+20 Mana Break Damage"}},
                                        {"id": 6607, "language": {"displayName": "+{s:x}% Magic Resistance"}}])
        self.assertEqual(const.ability_name[5024], "+20 Mana Break Damage")
        self.assertNotIn("{", str(const.ability_name.get(6607, "")))


class PickLabelTests(unittest.TestCase):
    def test_rows_repeat_per_position_played(self):
        rows = [{"hero": "Anti-Mage", "enemy_hero_id": 17, "enemy_hero": "Storm Spirit", "games": 90,
                 "win_rate": 0.5, "lift": 0.01, "log_odds_delta": 0.04, "confidence": "Low"}]
        out = build.with_pick_labels(rows, "enemy", {17: [2, 4]})
        self.assertEqual([r["enemy_pick"] for r in out], ["Storm Spirit (2)", "Storm Spirit (4)"])
        self.assertEqual(set(out[0]), {"hero", "enemy_pick", "games", "lift", "log_odds_delta", "confidence"})

    def test_split_rows_keeps_every_row_in_order(self):
        rows = list(range(10))
        parts = build.split_rows(rows, 4)
        self.assertEqual(len(parts), 4)
        self.assertEqual(sum(parts, []), rows)
        self.assertEqual(build.split_rows([], 4), [[], [], [], []])

    def test_positions_need_five_percent(self):
        hero_pos = [{"hero_id": 1, "pos": 1, "position_share": 0.91},
                    {"hero_id": 1, "pos": 2, "position_share": 0.05},
                    {"hero_id": 1, "pos": 3, "position_share": 0.02}]
        self.assertEqual(build.positions_by_hero(hero_pos), {1: [1, 2]})


class AnalyticsTests(unittest.TestCase):
    def setUp(self):
        self.const = build.Constants(CONST_RAW)
        self.base = build.skill_base(1, STRATZ["min_1_1"], self.const)

    def test_wilson_matches_textbook_value(self):
        low, high = build.wilson(50, 100)
        self.assertAlmostEqual(low, 0.4038, places=3)
        self.assertAlmostEqual(high, 0.5962, places=3)

    def test_confidence_levels(self):
        self.assertEqual(build.confidence(5000, 10000), "High")    # +/-1 point
        self.assertEqual(build.confidence(500, 1000), "Medium")    # +/-3 points
        self.assertEqual(build.confidence(50, 100), "Low")         # +/-10 points

    def test_item_categories(self):
        items = {r["item"]: r for r in build.item_rows(1, 1, STRATZ["items_1_1"], *self.base, self.const)}
        self.assertEqual(items["Battle Fury"]["category"], "Core")
        self.assertEqual(items["Orb of Corrosion"]["category"], "Situational")  # 5% of games, ~3 min
        self.assertEqual(items["Black King Bar"]["category"], "Luxury")         # 21% of games, ~36 min
        self.assertEqual({r["category"] for r in items.values()}, {"Core", "Situational", "Luxury"})

    def test_log_odds_agrees_with_lift_and_adds_up(self):
        vs, _ = build.matchup_rows(1, STRATZ["matchup_1"], 0.48, self.const)
        for r in vs:
            self.assertEqual(r["log_odds_delta"] > 0, r["lift"] > 0, r["enemy_hero"])
        # Draft win chance as the dashboard computes it:
        # 1 / (1 + e^-(base_log_odds + sum of deltas))
        base = build.logit(0.48)
        worst = sorted(vs, key=lambda r: r["log_odds_delta"])[:5]
        chance = 1 / (1 + math.exp(-(base + sum(r["log_odds_delta"] for r in worst))))
        self.assertLess(chance, 0.48)          # 5 bad matchups -> below the hero's average
        # The 5 worst counters (Meepo, Elder Titan, Riki...) give about 13%.
        # Adding effects assumes they are independent, so extreme drafts are
        # exaggerated; the dashboard labels this as an estimate.
        self.assertGreater(chance, 0.05)
        no_enemies = 1 / (1 + math.exp(-base))
        self.assertAlmostEqual(no_enemies, 0.48, places=6)


class RunTests(unittest.TestCase):
    """Whole run with STRATZ faked: tables written, failures handled."""

    def fake_stratz(self, fail_heroes=()):
        def answer(query):
            if "groupByPosition" in query:
                return {"heroStats": {"stats": STRATZ["stats"]}}
            if "constants" in query:
                return {"constants": {"heroes": [], "abilities": []}}
            hero = int(query.split("heroId: ")[1].split(",")[0].split(")")[0])
            if hero in fail_heroes:
                raise RuntimeError("STRATZ error: test failure")
            # same Anti-Mage sample for every position asked
            data = {"mu": [STRATZ["matchup_1"]]}
            for pos in range(1, 6):
                data[f"i{pos}"] = STRATZ["items_1_1"]
                data[f"x{pos}"] = STRATZ["max_1_1"]
                data[f"n{pos}"] = STRATZ["min_1_1"]
            return {"heroStats": data}
        return answer

    def run_main(self, tmp, **kw):
        env = {"OUT_DIR": tmp, "STATE_DIR": os.path.join(tmp, "state"), "STRATZ_WAIT": "0", "ONLY_HEROES": "1"}
        env.update(kw.pop("env", {}))
        with mock.patch.dict(os.environ, env), \
             mock.patch.object(run.sources, "load_constants", return_value=CONST_RAW), \
             mock.patch.object(run.sources, "stratz", side_effect=self.fake_stratz(**kw)):
            run.main()
        with open(os.path.join(tmp, "last_run.json"), encoding="utf-8") as f:
            return json.load(f)

    def test_tables_written(self):
        with tempfile.TemporaryDirectory() as tmp:
            report = self.run_main(tmp)
            self.assertEqual(report["heroes_failed"], {})
            for name in ("hero_pos", "item", "skill", "talent", "matchup", "ally", "build"):
                self.assertGreater(report["rows_published"][name], 0, name)
            with open(os.path.join(tmp, "build.csv"), encoding="utf-8") as f:
                rows = list(csv.DictReader(f))
            # pos 1 (91% of games) and pos 2 (5%) pass the 3% cut; pos 3-5 do not
            self.assertEqual({r["pos"] for r in rows}, {"1", "2"})

    def test_a_few_failures_still_publish(self):
        with tempfile.TemporaryDirectory() as tmp:
            report = self.run_main(tmp, fail_heroes={1})
            self.assertIn("1", {str(k) for k in report["heroes_failed"]})
            self.assertEqual(report["stratz_error"], "STRATZ error: test failure")

    def test_too_many_failures_publish_nothing(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(SystemExit):
                self.run_main(tmp, fail_heroes={1}, env={"MAX_FAILED": "0"})
            self.assertFalse(os.path.exists(os.path.join(tmp, "last_run.json")))


class SourcesTests(unittest.TestCase):
    def test_ip_limit_waits_then_succeeds(self):
        import io
        import urllib.error
        import sources
        def ip_error():
            return urllib.error.HTTPError(
                "u", 403, "Forbidden", {},
                io.BytesIO(b"You cannot use more than 2 IP Addresses every 15 minutes"))
        ok = mock.MagicMock()
        ok.__enter__.return_value.read.return_value = b'{"data": {"x": 1}}'
        with mock.patch.dict(os.environ, {"STRATZ_TOKEN": "test-token-123"}), \
             mock.patch.object(sources.urllib.request, "urlopen", side_effect=[ip_error(), ip_error(), ok]), \
             mock.patch.object(sources.time, "sleep") as sleep:
            self.assertEqual(sources.stratz("{ x }", retries=1), {"x": 1})
        self.assertEqual([c.args[0] for c in sleep.call_args_list], [60, 60])


if __name__ == "__main__":
    unittest.main()


class SharedTalentTierTests(unittest.TestCase):
    def test_shared_talent_id_uses_each_heroes_own_tier(self):
        c = build.Constants.__new__(build.Constants)
        c.talent_tier, c.hero_talent_tier, c.talent_heroes = {}, {}, set()
        c.add_stratz_talents([{"id": 1, "talents": [{"abilityId": 99, "slot": 0}]},
                              {"id": 2, "talents": [{"abilityId": 99, "slot": 2}]}])
        self.assertEqual((c.tier_of(1, 99), c.tier_of(2, 99)), (10, 15))
        self.assertIsNone(c.tier_of(1, 12345))


class HeroFilesTests(unittest.TestCase):
    def test_rows_split_by_hero_and_parts_joined(self):
        import tempfile
        import hero_files
        d = tempfile.mkdtemp()
        def w(name, text):
            open(os.path.join(d, name), "w").write(text)
        w("matchup_1.csv", "hero,enemy_pick,lift\nAxe,Lion (4),0.1\n")
        w("matchup_2.csv", "hero,enemy_pick,lift\nLion,Axe (3),-0.1\nAxe,Zeus (2),0.2\n")
        w("rule_counters.csv", "enemy_pick,enemy_hero,item\nAxe (3),Axe,BKB\n")
        w("build_divine_immortal.csv", "hero,pos\nAxe,3\n")
        self.assertEqual(hero_files.write(d, ["DIVINE_IMMORTAL"]), 2)
        axe = json.load(open(os.path.join(d, "hero", "axe.json")))
        self.assertEqual(axe["matchup"].splitlines(), ["hero,enemy_pick,lift", "Axe,Lion (4),0.1", "Axe,Zeus (2),0.2"])
        self.assertIn("BKB", axe["rule_counters"])
        self.assertEqual(json.load(open(os.path.join(d, "hero", "axe_divine_immortal.json"))), {"build": "hero,pos\nAxe,3\n"})
