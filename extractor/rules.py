"""Rule-based counter items: a fallback while draft data is thin.

Each enemy hero's roles (from dotaconstants, e.g. Nuker, Escape, Disabler)
point to well-known counter items. A role counts fully when the enemy plays
a core position (1-3) and half when it plays support (4-5), except for
spell-based roles (Nuker, Disabler, Initiator), which threaten from any position.

These are expert rules, not learned from data. The dashboard shows them as
"general counters" next to the data-driven counter_score.
"""

import json
import os
from collections import defaultdict

OVERRIDES_FILE = os.path.join(os.path.dirname(__file__), "role_overrides.json")


def load_overrides(path=OVERRIDES_FILE):
    if not os.path.exists(path):
        return {}
    with open(path, encoding="utf-8") as f:
        return {k: v for k, v in json.load(f).items() if not k.startswith("_")}


def hero_roles(hero, overrides):
    fix = overrides.get(hero["localized_name"], {})
    roles = [r for r in hero.get("roles") or [] if r not in fix.get("remove", [])]
    return roles + [r for r in fix.get("add", []) if r not in roles]

# role -> (reason shown on the dashboard, counter item keys from dotaconstants)
ROLE_COUNTERS = {
    "Nuker": ("Magic burst", ["black_king_bar", "pipe", "glimmer_cape", "eternal_shroud"]),
    "Disabler": ("Stuns and disables", ["black_king_bar", "sphere", "lotus_orb", "manta"]),
    "Initiator": ("Jumps on you", ["black_king_bar", "force_staff", "lotus_orb", "blade_mail"]),
    "Escape": ("Hard to catch", ["orchid", "bloodthorn", "sheepstick", "abyssal_blade", "rod_of_atos", "gungir"]),
    "Carry": ("Physical damage", ["ghost", "heavens_halberd", "shivas_guard", "assault", "solar_crest"]),
    "Durable": ("Tanky, heals or regenerates", ["spirit_vessel", "silver_edge", "nullifier"]),
}
SPELL_ROLES = {"Nuker", "Disabler", "Initiator"}
SUPPORT_WEIGHT = 0.5


def role_weight(role, pos):
    if pos in (4, 5) and role not in SPELL_ROLES:
        return SUPPORT_WEIGHT
    return 1.0


def skip_role(hero, role):
    """Intelligence carries (Storm Spirit, Zeus mid...) deal magic damage, so
    the Carry role must not suggest physical-damage counters for them."""
    return role == "Carry" and hero.get("primary_attr") == "int"


def rule_rows(raw_heroes, raw_items, overrides=None):
    """One row per (enemy pick, counter item): weight and the reasons behind it.

    raw_heroes / raw_items are dotaconstants heroes.json / items.json.
    """
    rows = []
    for h in raw_heroes.values():
        name, roles = h["localized_name"], hero_roles(h, load_overrides() if overrides is None else overrides)
        for pos in (1, 2, 3, 4, 5, "any"):
            weights, reasons = defaultdict(float), defaultdict(list)
            for role in roles:
                if role not in ROLE_COUNTERS or skip_role(h, role):
                    continue
                reason, items = ROLE_COUNTERS[role]
                w = 1.0 if pos == "any" else role_weight(role, pos)
                for key in items:
                    if key in raw_items:
                        weights[key] = max(weights[key], w)
                        reasons[key].append(reason)
            for key, w in weights.items():
                rows.append({
                    "enemy_pick": f"{name} ({pos})", "enemy_hero": name, "enemy_pos": pos,
                    "item": raw_items[key].get("dname") or key,
                    "rule_weight": w, "reason": ", ".join(sorted(set(reasons[key]))),
                })
    return rows
