"""Turn raw Steam matches into per-player rows, then into aggregate counts.

No network access here, so everything in this file is unit-tested offline.
"""

from bisect import bisect_right
from collections import defaultdict
from datetime import datetime

RANKED_LOBBY = 7          # lobby_type: ranked matchmaking
ALL_PICK_RANKED = 22      # game_mode: ranked All Pick
MIN_DURATION_SEC = 15 * 60
SKILL_BUILD_LEVELS = 10   # first N ability upgrades define the "skill build"


# ---------- reference data ----------

class Constants:
    """Lookups built from the dotaconstants files."""

    def __init__(self, raw):
        self.hero_name = {int(h["id"]): h["localized_name"] for h in raw["heroes"].values()}

        items = raw["items"]
        self.item_key = {int(k): v for k, v in raw["item_ids"].items() if str(k).isdigit()}
        self.item_name = {}
        self.build_item = set()
        for item_id, key in self.item_key.items():
            info = items.get(key)
            if not info:
                continue
            self.item_name[item_id] = info.get("dname") or key
            # A "build item": assembled items plus expensive standalone ones
            # (Blink Dagger etc). Excludes consumables and cheap components.
            cost = info.get("cost") or 0
            if info.get("qual") != "consumable" and (info.get("created") or cost >= 2000):
                self.build_item.add(item_id)

        abilities = raw["abilities"]
        self.ability_name = {}
        for ability_ids, key in raw["ability_ids"].items():
            label = "Talent" if key.startswith("special_bonus") else (
                abilities.get(key, {}).get("dname") or key)
            # Some keys hold several IDs, e.g. "3060,1617"
            for ability_id in str(ability_ids).split(","):
                if ability_id.strip().isdigit():
                    self.ability_name[int(ability_id)] = label

        patches = sorted(raw["patch"], key=lambda p: p["date"])
        self._patch_times = [_to_epoch(p["date"]) for p in patches]
        self._patch_names = [p["name"] for p in patches]

    def patch_for(self, start_time):
        idx = bisect_right(self._patch_times, start_time) - 1
        return self._patch_names[max(idx, 0)]

    @property
    def current_patch(self):
        return self._patch_names[-1]

    @property
    def previous_patch(self):
        return self._patch_names[-2] if len(self._patch_names) > 1 else self._patch_names[-1]


def _to_epoch(iso):
    return int(datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp())


# ---------- match -> player rows ----------

def is_usable(match):
    """Ranked All Pick, 10 humans, nobody abandoned, longer than 15 minutes."""
    players = match.get("players", [])
    return (
        match.get("lobby_type") == RANKED_LOBBY
        and match.get("game_mode") == ALL_PICK_RANKED
        and match.get("human_players") == 10
        and match.get("duration", 0) >= MIN_DURATION_SEC
        and len(players) == 10
        and all(p.get("hero_id", 0) > 0 for p in players)
        and all(p.get("leaver_status", 0) == 0 for p in players)
    )


def compact_match(match):
    """Keep only the fields we use, so matches waiting for STRATZ stay small."""
    keep = [f"item_{i}" for i in range(6)] + ["player_slot", "hero_id"]
    return {
        "match_id": match["match_id"],
        "start_time": match.get("start_time", 0),
        "radiant_win": match["radiant_win"],
        "players": [
            {**{k: p.get(k, 0) for k in keep},
             "ability_upgrades": [{"ability": u["ability"], "level": u.get("level", 0)}
                                  for u in (p.get("ability_upgrades") or [])]}
            for p in match["players"]
        ],
    }


def valid_positions(match, positions):
    """True when STRATZ gave every hero a position and each team has 1-5 once.

    Valve's data has no position field, so positions come from STRATZ.
    """
    for radiant_side in (True, False):
        team = [p for p in match["players"] if (p["player_slot"] < 128) == radiant_side]
        if sorted(positions.get(p["hero_id"], 0) for p in team) != [1, 2, 3, 4, 5]:
            return False
    return True


def player_rows(match, const, positions):
    """One row per player: hero, position, result, build, allies and enemies.

    positions: {hero_id: 1-5} from STRATZ for this match.
    """
    patch = const.patch_for(match.get("start_time", 0))
    radiant = [p for p in match["players"] if p["player_slot"] < 128]
    dire = [p for p in match["players"] if p["player_slot"] >= 128]
    rows = []
    for team, enemy_team, is_radiant in ((radiant, dire, True), (dire, radiant, False)):
        won = bool(match["radiant_win"]) == is_radiant
        for p in team:
            items = {p.get(f"item_{i}", 0) for i in range(6)} & const.build_item
            upgrades = sorted(p.get("ability_upgrades") or [], key=lambda u: u.get("level", 0))
            skills = [const.ability_name.get(u["ability"], str(u["ability"])) for u in upgrades[:SKILL_BUILD_LEVELS]]
            rows.append({
                "patch": patch,
                "hero_id": p["hero_id"],
                "pos": positions[p["hero_id"]],
                "win": int(won),
                "items": sorted(items),
                "skill_build": " > ".join(skills) if len(skills) == SKILL_BUILD_LEVELS else None,
                "allies": [a["hero_id"] for a in team if a is not p],
                "enemies": [e["hero_id"] for e in enemy_team],
            })
    return rows


# ---------- player rows -> aggregate counts ----------

TABLE_KEYS = {
    "hero_pos": ["patch", "hero_id", "pos"],
    "item": ["patch", "hero_id", "pos", "item_id"],
    "skill": ["patch", "hero_id", "pos", "skill_build"],
    "matchup": ["patch", "hero_id", "pos", "enemy_hero_id"],
    "ally": ["patch", "hero_id", "pos", "ally_hero_id"],
    "item_vs_enemy": ["patch", "hero_id", "pos", "item_id", "enemy_hero_id"],
}


def new_counts():
    return {table: defaultdict(lambda: [0, 0]) for table in TABLE_KEYS}


def add_row(counts, row):
    base = (row["patch"], row["hero_id"], row["pos"])
    w = row["win"]

    def bump(table, key):
        cell = counts[table][key]
        cell[0] += 1
        cell[1] += w

    bump("hero_pos", base)
    for item in row["items"]:
        bump("item", base + (item,))
        for enemy in row["enemies"]:
            bump("item_vs_enemy", base + (item, enemy))
    if row["skill_build"]:
        bump("skill", base + (row["skill_build"],))
    for enemy in row["enemies"]:
        bump("matchup", base + (enemy,))
    for ally in row["allies"]:
        bump("ally", base + (ally,))


def merge(into, other):
    for table, cells in other.items():
        for key, (games, wins) in cells.items():
            cell = into[table][key]
            cell[0] += games
            cell[1] += wins


def prune(counts, keep_patches, top_items=15):
    """Bound the state size: keep two patches, and item-vs-enemy rows only
    for each hero-position's most-built items."""
    for cells in counts.values():
        for key in [k for k in cells if k[0] not in keep_patches]:
            del cells[key]

    by_hero_pos = defaultdict(list)
    for (patch, hero, pos, item), (games, _) in counts["item"].items():
        by_hero_pos[(patch, hero, pos)].append((games, item))
    allowed = set()
    for base, items in by_hero_pos.items():
        for _, item in sorted(items, reverse=True)[:top_items]:
            allowed.add(base + (item,))
    cells = counts["item_vs_enemy"]
    for key in [k for k in cells if k[:4] not in allowed]:
        del cells[key]
