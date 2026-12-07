"""Rule-based counter items: a fallback while draft data is thin.

Each enemy hero's roles (from dotaconstants, e.g. Nuker, Escape, Disabler)
point to well-known counter items. A role counts fully when the enemy plays
a core position (1-3) and half when it plays support (4-5), except for
spell-based roles (Nuker, Disabler, Initiator), which threaten from any position.

These are expert rules, not learned from data. The dashboard shows them as
"general counters" next to the data-driven counter_score.
"""

from collections import defaultdict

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


def rule_rows(raw_heroes, raw_items):
    """One row per (enemy pick, counter item): weight and the reasons behind it.

    raw_heroes / raw_items are dotaconstants heroes.json / items.json.
    """
    rows = []
    for h in raw_heroes.values():
        name, roles = h["localized_name"], h.get("roles") or []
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
