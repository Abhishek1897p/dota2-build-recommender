"""Offline tests for draft-aware tables (STRATZ guide matches). No token needed."""

import json
import os
import random
import sys
import tempfile
import unittest

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, "..", "extractor"))

import build  # noqa: E402
import draft  # noqa: E402

with open(os.path.join(HERE, "fixtures", "constants_sample.json"), encoding="utf-8") as f:
    CONST = build.Constants(json.load(f))

BKB, BLINK = 116, 145        # build items in the fixture (BLINK stands in for Battle Fury)
AM, AXE = 1, 2


def guide_answer(match_id, am_items, enemy_hero, am_wins, t=1_800_000_000):
    """A STRATZ guide answer: Anti-Mage pos 1 (radiant) vs enemy_hero pos 2."""
    radiant = [(AM, 1, am_items)] + [(h, pos, []) for h, pos in ((10, 2), (11, 3), (12, 4), (13, 5))]
    dire = [(enemy_hero, 2, [])] + [(h, pos, []) for h, pos in ((20, 1), (21, 3), (22, 4), (23, 5))]
    players = []
    for side, team in ((True, radiant), (False, dire)):
        for hero, pos, items in team:
            p = {"heroId": hero, "position": f"POSITION_{pos}", "isRadiant": side,
                 "isVictory": am_wins == side}
            for i, item in enumerate(items):
                p[f"item{i}Id"] = item
            players.append(p)
    return {"g1": [{"guides": [{"matchId": match_id, "match": {"id": match_id, "startDateTime": t,
                                                                "players": players}}]}]}


def fake_matches(n=400, seed=7):
    """BKB wins 70% against Axe but only 50% against anyone else. Blink is neutral."""
    rng = random.Random(seed)
    matches = {}
    for k in range(n):
        enemy = AXE if k % 2 else 30
        items = [BKB] if rng.random() < 0.5 else [BLINK]
        p_win = 0.7 if (BKB in items and enemy == AXE) else 0.5
        matches.update(draft.parse_guides(guide_answer(k + 1, items, enemy, rng.random() < p_win)))
    return matches


class DraftTests(unittest.TestCase):
    def test_parse_keeps_positions_and_items(self):
        m = draft.parse_guides(guide_answer(99, [BKB, BLINK], AXE, True))[99]
        am = next(p for p in m["p"] if p[0] == AM)
        self.assertEqual(am, [AM, 1, 1, 1, [BKB, BLINK]])
        axe = next(p for p in m["p"] if p[0] == AXE)
        self.assertEqual(axe[:4], [AXE, 2, 0, 0])

    def test_parse_skips_incomplete_matches(self):
        answer = guide_answer(5, [BKB], AXE, True)
        answer["g1"][0]["guides"][0]["match"]["players"][3]["position"] = None
        self.assertEqual(draft.parse_guides(answer), {})

    def test_counter_score_finds_the_real_counter(self):
        enemy_rows, ally_rows = draft.draft_rows(fake_matches(3000), CONST)
        def score(item, pick):
            return next(r["counter_score"] for r in enemy_rows
                        if r["hero_id"] == AM and r["item_id"] == item and r["enemy_pick"] == pick)
        axe_any = f"{CONST.hero_name[AXE]} (any)"
        axe_pos2 = f"{CONST.hero_name[AXE]} (2)"
        # True effect: +10 points vs Axe, half of which shows up in BKB's general lift,
        # so the interaction is about +0.05 before shrinking.
        self.assertGreater(score(BKB, axe_any), 0.02)      # BKB is the counter to Axe
        self.assertGreater(score(BKB, axe_pos2), 0.02)     # and the position-2 split agrees
        self.assertLess(score(BLINK, axe_any), 0)          # the other item looks worse vs Axe
        self.assertGreater(score(BKB, axe_any), score(BLINK, axe_any) + 0.04)
        self.assertTrue(ally_rows)                          # allies are counted too
        self.assertTrue(all(r["games"] >= draft.MIN_GAMES for r in enemy_rows))

    def test_small_samples_are_shrunk(self):
        few = dict(list(fake_matches().items())[:70])
        rows, _ = draft.draft_rows(few, CONST)
        for r in rows:
            self.assertLessEqual(abs(r["counter_score"]), 0.25)

    def test_store_round_trip_and_prune(self):
        matches = fake_matches(20)
        old = draft.parse_guides(guide_answer(10_000, [BKB], AXE, True, t=1_000))
        matches.update(old)
        with tempfile.TemporaryDirectory() as tmp:
            draft.save_matches(matches, tmp)
            loaded = draft.load_matches(tmp)
        self.assertEqual(loaded, matches)
        kept = draft.prune(loaded, now=1_800_000_000)
        self.assertNotIn(10_000, kept)
        self.assertEqual(len(kept), 20)

    def test_pick_labels(self):
        picks = {r["pick"] for r in draft.pick_list(fake_matches(4), CONST)}
        self.assertIn(f"{CONST.hero_name[AM]} (1)", picks)
        self.assertIn(f"{CONST.hero_name[AM]} (any)", picks)

    def test_queries_have_one_alias_per_position_and_max_three(self):
        qs = draft.guide_queries(1, [1, 2, 3, 4, 5])
        self.assertEqual(len(qs), 2)                    # 3 + 2 positions
        self.assertIn("g1: guide(heroId: 1, positionId: POSITION_1, take: 10)", qs[0])
        self.assertIn("g5: guide(heroId: 1, positionId: POSITION_5, take: 10)", qs[1])
        self.assertEqual(sum(q.count("guide(") for q in qs), 5)


if __name__ == "__main__":
    unittest.main()
