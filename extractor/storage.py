"""Read/write the running counts (state) and the dashboard tables (out).

state/*.csv.gz  full game/win counts, carried between runs
out/*.csv       small, named, scored tables that the Google Sheet imports
"""

import csv
import gzip
import json
import os

from transform import TABLE_KEYS, new_counts

SMOOTHING_GAMES = 20   # pulls small samples toward the baseline win rate
MIN_GAMES = {"hero_pos": 20, "item": 20, "skill": 10, "matchup": 20, "ally": 20, "item_vs_enemy": 15}
INT_FIELDS = {"hero_id", "pos", "item_id", "enemy_hero_id", "ally_hero_id"}


STATE_VERSION = "2-stratz-positions"   # change to wipe old counts on next run


def state_is_current(state_dir):
    path = os.path.join(state_dir, "version.txt")
    if not os.path.exists(path):
        return False
    with open(path, encoding="utf-8") as f:
        return f.read().strip() == STATE_VERSION


def load_pending(state_dir):
    """Matches pulled from Valve that are still waiting for STRATZ positions."""
    path = os.path.join(state_dir, "pending.json.gz")
    if not state_is_current(state_dir) or not os.path.exists(path):
        return []
    with gzip.open(path, "rt", encoding="utf-8") as f:
        return json.load(f)


def save_pending(pending, state_dir):
    os.makedirs(state_dir, exist_ok=True)
    with gzip.open(os.path.join(state_dir, "pending.json.gz"), "wt", encoding="utf-8") as f:
        json.dump(pending, f, separators=(",", ":"))


def load_last_seq(state_dir):
    """Sequence number just after the last match read from Valve, or 0."""
    path = os.path.join(state_dir, "last_seq.txt")
    if not state_is_current(state_dir) or not os.path.exists(path):
        return 0
    with open(path, encoding="utf-8") as f:
        return int(f.read().strip() or 0)


def save_last_seq(seq, state_dir):
    os.makedirs(state_dir, exist_ok=True)
    with open(os.path.join(state_dir, "last_seq.txt"), "w", encoding="utf-8") as f:
        f.write(str(seq))


def load_state(state_dir):
    counts = new_counts()
    if not state_is_current(state_dir):
        print(f"  state version is not {STATE_VERSION}: starting counts from zero")
        return counts
    for table, key_fields in TABLE_KEYS.items():
        path = os.path.join(state_dir, f"{table}.csv.gz")
        if not os.path.exists(path):
            continue
        with gzip.open(path, "rt", newline="", encoding="utf-8") as f:
            for rec in csv.DictReader(f):
                key = tuple(int(rec[k]) if k in INT_FIELDS else rec[k] for k in key_fields)
                counts[table][key] = [int(rec["games"]), int(rec["wins"])]
    return counts


def save_state(counts, state_dir):
    os.makedirs(state_dir, exist_ok=True)
    with open(os.path.join(state_dir, "version.txt"), "w", encoding="utf-8") as f:
        f.write(STATE_VERSION)
    for table, key_fields in TABLE_KEYS.items():
        path = os.path.join(state_dir, f"{table}.csv.gz")
        with gzip.open(path, "wt", newline="", encoding="utf-8") as f:
            writer = csv.writer(f)
            writer.writerow(key_fields + ["games", "wins"])
            for key, (games, wins) in sorted(counts[table].items(), key=lambda kv: str(kv[0])):
                writer.writerow(list(key) + [games, wins])


def smoothed(wins, games, prior):
    return (wins + SMOOTHING_GAMES * prior) / (games + SMOOTHING_GAMES)


def write_outputs(counts, const, out_dir):
    """Named, scored tables. lift = how much this choice beats the baseline
    (positive = better than the hero's average at that position)."""
    os.makedirs(out_dir, exist_ok=True)
    name = const.hero_name.get
    base_wr = {k: w / g for k, (g, w) in counts["hero_pos"].items() if g}
    sizes = {}

    def write(table, header, rows):
        path = os.path.join(out_dir, f"{table}.csv")
        with open(path, "w", newline="", encoding="utf-8") as f:
            writer = csv.writer(f)
            writer.writerow(header)
            writer.writerows(rows)
        sizes[table] = len(rows)

    common = ["patch", "hero_id", "hero", "pos"]
    tail = ["games", "wins", "win_rate", "smoothed_win_rate", "lift"]

    rows = []
    for (patch, hero, pos), (g, w) in counts["hero_pos"].items():
        if g >= MIN_GAMES["hero_pos"]:
            rows.append([patch, hero, name(hero, hero), pos, g, w, round(w / g, 4)])
    write("hero_pos", common + ["games", "wins", "win_rate"], rows)

    item_wr = {}
    for table, extra_header, label in (
        ("item", ["item_id", "item"], lambda v: [v, const.item_name.get(v, v)]),
        ("skill", ["skill_build"], lambda v: [v]),
        ("matchup", ["enemy_hero_id", "enemy_hero"], lambda v: [v, name(v, v)]),
        ("ally", ["ally_hero_id", "ally_hero"], lambda v: [v, name(v, v)]),
    ):
        rows = []
        for (patch, hero, pos, value), (g, w) in counts[table].items():
            prior = base_wr.get((patch, hero, pos))
            if prior is None:
                continue
            s = smoothed(w, g, prior)
            if table == "item":
                item_wr[(patch, hero, pos, value)] = s
            if g >= MIN_GAMES[table]:
                rows.append([patch, hero, name(hero, hero), pos] + label(value)
                            + [g, w, round(w / g, 4), round(s, 4), round(s - prior, 4)])
        write(table, common + extra_header + tail, rows)

    rows = []
    for (patch, hero, pos, item, enemy), (g, w) in counts["item_vs_enemy"].items():
        prior = item_wr.get((patch, hero, pos, item))
        if prior is None or g < MIN_GAMES["item_vs_enemy"]:
            continue
        s = smoothed(w, g, prior)
        rows.append([patch, hero, name(hero, hero), pos, item, const.item_name.get(item, item),
                     enemy, name(enemy, enemy), g, w, round(w / g, 4), round(s, 4), round(s - prior, 4)])
    write("item_vs_enemy", common + ["item_id", "item", "enemy_hero_id", "enemy_hero"] + tail, rows)
    return sizes
