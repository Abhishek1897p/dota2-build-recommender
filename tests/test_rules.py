"""Offline tests for the rule-based counter fallback."""

import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "extractor"))

import rules  # noqa: E402

HEROES = {
    "17": {"localized_name": "Storm Spirit", "roles": ["Carry", "Escape", "Nuker", "Initiator", "Disabler"]},
    "5": {"localized_name": "Crystal Maiden", "roles": ["Support", "Disabler", "Nuker"]},
}
ITEMS = {key: {"dname": key.replace("_", " ").title()}
         for _, keys in rules.ROLE_COUNTERS.values() for key in keys}


class RulesTests(unittest.TestCase):
    def setUp(self):
        self.rows = rules.rule_rows(HEROES, ITEMS)

    def row(self, pick, item):
        return next((r for r in self.rows if r["enemy_pick"] == pick and r["item"] == item), None)

    def test_escape_core_gets_full_weight_support_half(self):
        self.assertEqual(self.row("Storm Spirit (2)", "Orchid")["rule_weight"], 1.0)
        self.assertEqual(self.row("Storm Spirit (5)", "Orchid")["rule_weight"], 0.5)

    def test_spell_roles_count_fully_from_support(self):
        self.assertEqual(self.row("Crystal Maiden (5)", "Black King Bar")["rule_weight"], 1.0)

    def test_reasons_are_combined(self):
        bkb = self.row("Storm Spirit (2)", "Black King Bar")
        self.assertEqual(bkb["reason"], "Jumps on you, Magic burst, Stuns and disables")

    def test_support_role_adds_nothing(self):
        cm_items = {r["item"] for r in self.rows if r["enemy_pick"] == "Crystal Maiden (any)"}
        self.assertNotIn("Ghost", cm_items)       # CM isn't a Carry

    def test_every_pick_has_any_position(self):
        self.assertIsNotNone(self.row("Storm Spirit (any)", "Orchid"))

    def test_missing_item_keys_are_skipped(self):
        rows = rules.rule_rows(HEROES, {"orchid": {"dname": "Orchid Malevolence"}})
        self.assertEqual({r["item"] for r in rows}, {"Orchid Malevolence"})


if __name__ == "__main__":
    unittest.main()

    def test_intelligence_carry_gets_no_physical_counters(self):
        heroes = {"17": {"localized_name": "Storm Spirit", "primary_attr": "int", "roles": ["Carry", "Nuker"]}}
        items = {"ghost": {"dname": "Ghost Scepter"}, "pipe": {"dname": "Pipe of Insight"}}
        got = {r["item"] for r in rules.rule_rows(heroes, items)}
        self.assertNotIn("Ghost Scepter", got)

    def test_overrides_remove_and_add_roles(self):
        heroes = {"94": {"localized_name": "Medusa", "primary_attr": "agi", "roles": ["Carry", "Disabler"]}}
        items = {"black_king_bar": {"dname": "Black King Bar"}, "ghost": {"dname": "Ghost Scepter"}}
        got = {r["item"] for r in rules.rule_rows(heroes, items, {"Medusa": {"remove": ["Disabler"]}})}
        self.assertEqual(got, {"Ghost Scepter"})
        self.assertEqual(rules.hero_roles({"localized_name": "X", "roles": ["Carry"]}, {"X": {"add": ["Nuker"]}}), ["Carry", "Nuker"])
