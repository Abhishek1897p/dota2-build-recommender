"""Offline tests: fake Valve matches in, checked tables out. No API key needed.

Run from the repo root:  python -m unittest discover -s tests -v
"""

import csv
import json
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "extractor"))

import run  # noqa: E402
import storage  # noqa: E402
import transform  # noqa: E402

RAW_CONSTANTS = {
    "heroes": {str(i): {"id": i, "localized_name": f"Hero{i}"} for i in range(1, 13)},
    "item_ids": {"1": "blink", "116": "black_king_bar", "44": "tango", "48": "travel_boots"},
    "items": {
        "blink": {"dname": "Blink Dagger", "cost": 2250, "qual": "component", "created": False},
        "black_king_bar": {"dname": "Black King Bar", "cost": 4050, "qual": "epic", "created": True},
        "tango": {"dname": "Tango", "cost": 90, "qual": "consumable", "created": False},
        "travel_boots": {"dname": "Boots of Travel", "cost": 2500, "qual": "common", "created": True},
    },
    "ability_ids": {"5001": "hero_q", "5002": "hero_w", "6000": "special_bonus_hp_200"},
    "abilities": {"hero_q": {"dname": "Strike"}, "hero_w": {"dname": "Shield"}},
    "patch": [
        {"name": "7.41", "date": "2026-03-24T00:00:00Z"},
        {"name": "7.42", "date": "2026-11-18T00:00:00Z"},
    ],
}
NOV_25 = 1764028800 + 365 * 86400  # a start_time inside 7.42 (late Nov 2026)


def stratz_pos(match):
    """What STRATZ would return: radiant heroes 1-5 in slot order, dire too.
    Deliberately NOT ordered by GPM, to prove GPM is ignored."""
    order = [3, 1, 2, 5, 4]
    return {p["hero_id"]: order[i % 5] for i, p in enumerate(match["players"])}


def fake_match(seq, radiant_heroes=(1, 2, 3, 4, 5), dire_heroes=(6, 7, 8, 9, 10),
               radiant_win=True, **overrides):
    players = []
    for slot, hero in enumerate(radiant_heroes + dire_heroes):
        rank = slot % 5
        players.append({
            "player_slot": slot if slot < 5 else 128 + slot - 5,
            "hero_id": hero,
            "gold_per_min": 700 - rank * 100,   # slot 0 farms most -> pos 1
            "net_worth": 20000 - rank * 3000,
            "leaver_status": 0,
            "item_0": 116, "item_1": 44, "item_2": 1 if rank == 0 else 0,
            "item_3": 0, "item_4": 0, "item_5": 0,
            "ability_upgrades": [{"ability": 5001 if lvl % 2 else 5002, "level": lvl} for lvl in range(1, 11)],
        })
    match = {"match_id": 9000 + seq, "match_seq_num": seq, "lobby_type": 7, "game_mode": 22, "human_players": 10,
             "duration": 2400, "start_time": NOV_25, "radiant_win": radiant_win, "players": players}
    match.update(overrides)
    return match


class TransformTests(unittest.TestCase):
    def setUp(self):
        self.const = transform.Constants(RAW_CONSTANTS)

    def test_build_items_exclude_consumables(self):
        self.assertIn(116, self.const.build_item)        # BKB (assembled)
        self.assertIn(1, self.const.build_item)          # Blink (expensive)
        self.assertNotIn(44, self.const.build_item)      # Tango (consumable)

    def test_patch_lookup(self):
        self.assertEqual(self.const.patch_for(NOV_25), "7.42")
        self.assertEqual(self.const.current_patch, "7.42")
        self.assertEqual(self.const.previous_patch, "7.41")

    def test_filters(self):
        self.assertTrue(transform.is_usable(fake_match(1)))
        self.assertFalse(transform.is_usable(fake_match(1, lobby_type=0)))       # unranked
        self.assertFalse(transform.is_usable(fake_match(1, duration=600)))       # too short
        abandoned = fake_match(1)
        abandoned["players"][3]["leaver_status"] = 2
        self.assertFalse(transform.is_usable(abandoned))

    def test_player_rows(self):
        rows = transform.player_rows(fake_match(1), self.const, stratz_pos(fake_match(1)))
        self.assertEqual(len(rows), 10)
        # hero 1 has the highest GPM but STRATZ says position 3: STRATZ wins
        hero1 = next(r for r in rows if r["hero_id"] == 1)
        self.assertEqual(hero1["pos"], 3)
        carry = hero1
        self.assertEqual(carry["win"], 1)
        self.assertEqual(carry["items"], [1, 116])
        self.assertEqual(carry["enemies"], [6, 7, 8, 9, 10])
        self.assertEqual(carry["allies"], [2, 3, 4, 5])
        self.assertTrue(carry["skill_build"].startswith("Strike > Shield"))
        hard_support = next(r for r in rows if r["hero_id"] == 10)
        self.assertEqual((hard_support["pos"], hard_support["win"]), (4, 0))

    def test_valid_positions(self):
        m = fake_match(1)
        self.assertTrue(transform.valid_positions(m, stratz_pos(m)))
        missing = dict(stratz_pos(m)); missing[2] = 0          # STRATZ hasn't processed
        self.assertFalse(transform.valid_positions(m, missing))
        clash = dict(stratz_pos(m)); clash[2] = clash[1]       # two position 3s
        self.assertFalse(transform.valid_positions(m, clash))

    def test_counts_and_prune(self):
        counts = transform.new_counts()
        for r in transform.player_rows(fake_match(1), self.const, stratz_pos(fake_match(1))):
            transform.add_row(counts, r)
        self.assertEqual(counts["hero_pos"][("7.42", 1, 3)], [1, 1])
        self.assertEqual(counts["item_vs_enemy"][("7.42", 1, 3, 116, 6)], [1, 1])
        counts["hero_pos"][("7.30", 1, 3)] = [5, 2]
        transform.prune(counts, {"7.42", "7.41"})
        self.assertNotIn(("7.30", 1, 3), counts["hero_pos"])


class StorageTests(unittest.TestCase):
    def test_state_round_trip_and_outputs(self):
        const = transform.Constants(RAW_CONSTANTS)
        counts = transform.new_counts()
        for i in range(30):
            m = fake_match(i, radiant_win=i % 3 != 0)
            for r in transform.player_rows(m, const, stratz_pos(m)):
                transform.add_row(counts, r)
        with tempfile.TemporaryDirectory() as tmp:
            storage.save_state(counts, tmp)
            loaded = storage.load_state(tmp)
            self.assertEqual(dict(loaded["item"]), dict(counts["item"]))

            sizes = storage.write_outputs(loaded, const, tmp)
            self.assertGreater(sizes["item"], 0)
            with open(os.path.join(tmp, "item.csv"), encoding="utf-8") as f:
                rows = list(csv.DictReader(f))
            bkb = next(r for r in rows if r["hero"] == "Hero1" and r["item"] == "Black King Bar")
            self.assertEqual(bkb["games"], "30")
            self.assertEqual(bkb["win_rate"], "0.6667")
            # BKB is in every game, so it can't beat the hero's own baseline
            self.assertEqual(float(bkb["lift"]), 0.0)


class EndToEndTest(unittest.TestCase):
    """Three fake runs: collect, then resolve positions over two later runs."""

    def run_once(self, tmp, steam_pages, stratz):
        env = {"DATA_DIR": tmp, "MAX_CALLS": "2", "CALL_WAIT": "0", "STRATZ_WAIT": "0"}
        with mock.patch.dict(os.environ, env), \
             mock.patch.object(run.sources, "load_constants", return_value=RAW_CONSTANTS), \
             mock.patch.object(run.sources, "latest_match_seq_num", return_value=400), \
             mock.patch.object(run.sources, "matches_from_seq", side_effect=steam_pages + [[]] * 3), \
             mock.patch.object(run.sources, "stratz_positions", side_effect=stratz):
            run.main()
        with open(os.path.join(tmp, "out", "last_run.json"), encoding="utf-8") as f:
            return json.load(f)

    def test_three_runs(self):
        first = [fake_match(100 + i) for i in range(5)]
        second = [fake_match(200 + i, radiant_win=False) for i in range(5)]
        by_id = {m["match_id"]: m for m in first + second}

        def stratz_knows(ids_known):
            def answer(ids):
                return {i: stratz_pos(by_id[i]) for i in ids if i in ids_known}
            return answer

        with tempfile.TemporaryDirectory() as tmp:
            # Run 1: nothing pending yet; 10 matches collected for later
            r1 = self.run_once(tmp, [first, second], stratz_knows(set()))
            self.assertEqual((r1["matches_saved_for_next_run"], r1["matches_counted_this_run"]), (10, 0))

            # Run 2: STRATZ has processed only the first 5
            r2 = self.run_once(tmp, [], stratz_knows({m["match_id"] for m in first}))
            self.assertEqual((r2["matches_counted_this_run"], r2["matches_pending"]), (5, 5))

            # Run 3: STRATZ errors out -> run still succeeds, nothing lost
            def broken(ids):
                raise RuntimeError("STRATZ error: test")
            r3 = self.run_once(tmp, [], broken)
            self.assertEqual((r3["matches_pending"], r3["stratz_error"]), (5, "STRATZ error: test"))

            # Run 4: STRATZ has the rest -> all 10 matches counted in total
            r4 = self.run_once(tmp, [], stratz_knows(set(by_id)))
            self.assertEqual((r4["matches_pending"], r4["total_matches_current_patch"]), (0, 10))

    def test_old_gpm_data_is_wiped(self):
        with tempfile.TemporaryDirectory() as tmp:
            state = os.path.join(tmp, "state")
            counts = transform.new_counts()
            counts["hero_pos"][("7.42", 1, 1)] = [999, 500]
            storage.save_state(counts, state)
            with open(os.path.join(state, "version.txt"), "w") as f:
                f.write("1-gpm-positions")
            self.assertEqual(len(storage.load_state(state)["hero_pos"]), 0)

    def test_match_dropped_after_max_tries(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.run_once(tmp, [[fake_match(1)]], lambda ids: {})
            for _ in range(3):   # asked 3 times (about 6 hours), then dropped
                report = self.run_once(tmp, [], lambda ids: {})
            self.assertEqual((report["matches_pending"], report["matches_dropped_no_positions"]), (0, 1))

    def test_steam_failure_keeps_matches_read_so_far(self):
        with tempfile.TemporaryDirectory() as tmp:
            pages = [[fake_match(100 + i) for i in range(3)], RuntimeError("Request failed (HTTP 503)")]
            report = self.run_once(tmp, pages, lambda ids: {})
            self.assertEqual(report["matches_saved_for_next_run"], 3)
            self.assertIn("HTTP 503", report["steam_error"])

    def test_next_run_starts_where_last_one_stopped(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.run_once(tmp, [[fake_match(250 + i) for i in range(3)]], lambda ids: {})
            self.assertEqual(storage.load_last_seq(os.path.join(tmp, "state")), 253)
            env = {"DATA_DIR": tmp, "MAX_CALLS": "2", "CALL_WAIT": "0", "STRATZ_WAIT": "0"}
            with mock.patch.dict(os.environ, env),                  mock.patch.object(run.sources, "load_constants", return_value=RAW_CONSTANTS),                  mock.patch.object(run.sources, "latest_match_seq_num", return_value=400),                  mock.patch.object(run.sources, "matches_from_seq", return_value=[]) as steam,                  mock.patch.object(run.sources, "stratz_positions", return_value={}):
                run.main()
            # window would start at 200, but 250-252 were already read
            steam.assert_called_once_with(253)


class QueueTests(unittest.TestCase):
    def test_drop_stale(self):
        now = 1_000_000
        pending = [{"match_id": 1, "collected_at": now - 13 * 3600},
                   {"match_id": 2, "collected_at": now - 3600},
                   {"match_id": 3}]   # saved before collected_at existed: clock starts now
        kept, dropped = run.drop_stale(pending, now, 12)
        self.assertEqual(([m["match_id"] for m in kept], dropped), ([2, 3], 1))
        self.assertEqual(kept[1]["collected_at"], now)


class StratzParsingTests(unittest.TestCase):
    def fake_response(self, payload):
        response = mock.MagicMock()
        response.__enter__.return_value.read.return_value = json.dumps(payload).encode()
        return response

    def call(self, payload, ids=(1, 2)):
        with mock.patch.dict(os.environ, {"STRATZ_TOKEN": "t"}),              mock.patch.object(run.sources.urllib.request, "urlopen",
                               return_value=self.fake_response(payload)) as urlopen:
            result = run.sources.stratz_positions(list(ids))
        sent = json.loads(urlopen.call_args.args[0].data)
        return result, sent

    def test_query_uses_one_alias_per_match(self):
        _, sent = self.call({"data": {"m0": None, "m1": None}}, ids=(111, "222"))
        self.assertEqual(sent, {"query": "{ m0: match(id: 111) { id players { heroId position } } "
                                         "m1: match(id: 222) { id players { heroId position } } }"})
        self.assertNotIn("matches(", sent["query"])

    def test_reads_every_alias(self):
        payload = {"data": {
            "m0": {"id": 1, "players": [{"heroId": 5, "position": "POSITION_2"}]},
            "m1": {"id": 2, "players": [{"heroId": 7, "position": "POSITION_4"},
                                        {"heroId": 8, "position": None}]}}}
        self.assertEqual(self.call(payload)[0], {1: {5: 2}, 2: {7: 4, 8: 0}})

    def test_partial_result_is_kept(self):
        payload = {"errors": [{"message": "match 2 not found", "path": ["m1"]}],
                   "data": {"m0": {"id": 1, "players": [{"heroId": 5, "position": "POSITION_2"}]},
                            "m1": None}}
        self.assertEqual(self.call(payload)[0], {1: {5: 2}})

    def test_error_without_data_raises(self):
        with self.assertRaises(RuntimeError):
            self.call({"errors": [{"message": "User is not an admin."}], "data": None})


if __name__ == "__main__":
    unittest.main()
