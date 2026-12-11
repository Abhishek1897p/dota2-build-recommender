"""Turn STRATZ hero stats into the dashboard tables.

No network access here, so everything in this file is unit-tested offline.
Positions come from STRATZ (Valve's data has no position field).
"""

import math
from datetime import datetime
from collections import defaultdict

POSITIONS = {f"POSITION_{n}": n for n in range(1, 6)}
SMOOTHING_GAMES = 50      # pulls small samples toward the baseline win rate
MIN_ITEM_GAMES = 30
MIN_ITEM_PICK_RATE = 0.02  # item bought in at least 2% of the hero's games at that position
MIN_MATCHUP_GAMES = 50
CORE_ITEMS = 6
CORE_BOOTS_MIN_PICK = 0.25   # main boots bought in 25%+ of games always takes a core slot
EARLY_BOOTS_MINUTE = 20   # boots bought by then count as the first boots
BOOTS_UPGRADE_GAP = 10    # a second boots item (e.g. Travel) stays in the build only if bought 10+ min after the main one
# Bought as finished items but too cheap or not "assembled" to pass the build-item rule below
EXTRA_BUILD_ITEMS = {"aghanims_shard", "bottle", "moon_shard", "gem"}
BUILD_ITEM_COLUMNS = 10   # item_1 .. item_10 in build.csv, in buy order
CONFIDENCE_RANK = {"Low": 0, "Medium": 1, "High": 2}


class Constants:
    """Name lookups built from the dotaconstants files."""

    def __init__(self, raw):
        self.hero_name = {int(h["id"]): h["localized_name"] for h in raw["heroes"].values()}

        self.item_name, self.item_key, self.build_item = {}, {}, set()
        for item_id, key in raw["item_ids"].items():
            info = raw["items"].get(key)
            if not str(item_id).isdigit() or not info:
                continue
            item_id = int(item_id)
            self.item_name[item_id] = info.get("dname") or key
            self.item_key[item_id] = key
            # Build items: assembled items plus expensive standalone ones
            # (Blink Dagger etc). Excludes consumables and cheap components.
            cost = info.get("cost") or 0
            if key in EXTRA_BUILD_ITEMS or (info.get("qual") != "consumable" and (info.get("created") or cost >= 2000)):
                self.build_item.add(item_id)

        # Recipes: item id -> ids of every item built from it, at any depth
        # (Buckler -> Assault Cuirass; Phase Boots -> Sabatons of Mordiggian)
        id_of = {k: i for i, k in self.item_key.items()}
        into = defaultdict(set)
        for key, info in raw["items"].items():
            for comp in (info or {}).get("components") or []:
                if comp in id_of and key in id_of:
                    into[id_of[comp]].add(id_of[key])
        self.item_into = {}
        for i in into:
            seen, todo = set(), list(into[i])
            while todo:
                j = todo.pop()
                if j not in seen:
                    seen.add(j)
                    todo.extend(into.get(j, ()))
            self.item_into[i] = seen

        self.ability_name, ids_for_key = {}, defaultdict(list)
        for ability_ids, key in raw["ability_ids"].items():
            label = raw["abilities"].get(key, {}).get("dname") or key
            for ability_id in str(ability_ids).split(","):  # some keys hold "3060,1617"
                if ability_id.strip().isdigit():
                    self.ability_name[int(ability_id)] = label
                    ids_for_key[key].append(int(ability_id))

        patches = sorted(raw.get("patch") or [], key=lambda p: p["date"])
        self.current_patch = patches[-1]["name"] if patches else ""
        # Unix time the current patch came out (None if unknown), for keeping matches by patch
        try:
            self.current_patch_start = int(datetime.fromisoformat(patches[-1]["date"].replace("Z", "+00:00")).timestamp())
        except (IndexError, KeyError, ValueError, AttributeError):
            self.current_patch_start = None

        # Each hero's own skills, and its talents with their tier (10/15/20/25)
        # talent_tier is any hero's tier for an id; hero_talent_tier is per hero,
        # because shared ids (e.g. "+200 Health") sit at different tiers per hero.
        # Ability icons for the page: hero name -> {ability display name: dotaconstants key};
        # the icon is CDN /apps/dota2/images/dota_react/abilities/<key>.png
        self.ability_icons = {}
        for h in raw["heroes"].values():
            keys = raw["hero_abilities"].get(h.get("name"), {}).get("abilities", [])
            icons = {raw["abilities"].get(k, {}).get("dname"): k for k in keys if k != "generic_hidden"}
            icons.pop(None, None)
            if icons:
                self.ability_icons[h["localized_name"]] = icons

        self.hero_skills, self.talent_tier, self.hero_talent_tier = {}, {}, {}
        self.talent_heroes = set()
        self.hero_talent_list = {}   # hero -> {tier: [ability ids]} from dotaconstants (the current talents)
        for h in raw["heroes"].values():
            info = raw["hero_abilities"].get(h.get("name"), {})
            self.hero_skills[int(h["id"])] = {
                a for key in info.get("abilities", []) if key != "generic_hidden" for a in ids_for_key[key]}
            for t in info.get("talents", []):
                tier = {1: 10, 2: 15, 3: 20, 4: 25}.get(t.get("level"))
                if tier and ids_for_key[t["name"]]:
                    self.hero_talent_list.setdefault(int(h["id"]), {}).setdefault(tier, []).append(ids_for_key[t["name"]][0])
                for a in ids_for_key[t["name"]]:
                    self.talent_tier[a] = tier
                    self.hero_talent_tier[(int(h["id"]), a)] = tier
                    self.talent_heroes.add(int(h["id"]))

    def add_stratz_talents(self, heroes):
        """Use STRATZ's own talent list where its ability ids differ from
        dotaconstants (e.g. Anti-Mage's level-10 talents). heroes is
        constants.heroes from STRATZ: [{talents: [{abilityId, slot}]}].
        Slots 0-1 are level 10, 2-3 level 15, 4-5 level 20, 6-7 level 25."""
        added = 0
        for h in heroes or []:
            for t in h.get("talents") or []:
                a, slot = t.get("abilityId"), t.get("slot")
                if a is None or slot is None or not 0 <= slot <= 7:
                    continue
                if a not in self.talent_tier:
                    added += 1
                tier = (10, 15, 20, 25)[slot // 2]
                self.talent_tier[a] = tier
                if h.get("id") is not None:
                    self.hero_talent_tier[(int(h["id"]), a)] = tier
                    self.talent_heroes.add(int(h["id"]))
        return added

    def tier_of(self, hero, a):
        """Talent tier of ability a for this hero (None if not its talent).
        Falls back to the shared table only for heroes with no own list."""
        t = self.hero_talent_tier.get((hero, a))
        if t or hero in self.talent_heroes:
            return t
        return self.talent_tier.get(a)

    def add_stratz_ability_names(self, abilities):
        """Talent names from STRATZ for ids dotaconstants names differently."""
        for ab in abilities or []:
            name = (ab.get("language") or {}).get("displayName")
            # Only fill gaps: STRATZ names can hold templates like "{s:bonus}".
            if ab.get("id") in self.talent_tier and name and "{" not in name \
                    and str(self.ability_name.get(ab["id"], ab["id"])) == str(ab["id"]):
                self.ability_name[ab["id"]] = name


CORE_PICK_RATE = 0.40     # bought in 40%+ of games -> "Core"
LUXURY_MINUTE = 30        # usually bought after minute 30 -> "Luxury"


def smoothed(wins, games, prior):
    return (wins + SMOOTHING_GAMES * prior) / (games + SMOOTHING_GAMES)


def wilson(wins, games, z=1.96):
    """95% confidence interval for a win rate (Wilson score interval).

    Returns (low, high). Works well even for small samples, unlike +/- 2 SE.
    """
    if not games:
        return 0.0, 1.0
    p = wins / games
    denom = 1 + z * z / games
    centre = (p + z * z / (2 * games)) / denom
    half = z * math.sqrt(p * (1 - p) / games + z * z / (4 * games * games)) / denom
    return centre - half, centre + half


def confidence(wins, games):
    """Plain-language reliability from the width of the 95% interval:
    High = within +/-2 points, Medium = within +/-4, else Low."""
    low, high = wilson(wins, games)
    margin = (high - low) / 2
    return "High" if margin <= 0.02 else "Medium" if margin <= 0.04 else "Low"


def logit(p):
    p = min(max(p, 1e-6), 1 - 1e-6)
    return math.log(p / (1 - p))


def item_category(pick_rate, avg_minute):
    if pick_rate >= CORE_PICK_RATE:
        return "Core"
    return "Luxury" if avg_minute > LUXURY_MINUTE else "Situational"


def _mode(level_counts):
    """Most common level, and its share of all games, from {level: games}."""
    total = sum(level_counts.values())
    level, games = max(level_counts.items(), key=lambda kv: (kv[1], -kv[0]))
    return level, games / total if total else 0.0


# ---------- per-table builders ----------

def hero_pos_rows(stats, const):
    """stats: rows of heroStats.stats(groupByPosition: true)."""
    per_hero = defaultdict(int)
    for r in stats:
        if r.get("position") in POSITIONS:
            per_hero[r["heroId"]] += r["matchCount"] or 0
    rows = []
    for r in stats:
        pos, games = POSITIONS.get(r.get("position")), r.get("matchCount") or 0
        if not pos or not games:
            continue
        hero = r["heroId"]
        rows.append({"hero_id": hero, "hero": const.hero_name.get(hero, hero), "pos": pos,
                     "games": games, "wins": r["winCount"], "win_rate": round(r["winCount"] / games, 4),
                     "position_share": round(games / per_hero[hero], 4),
                     "confidence": confidence(r["winCount"], games),
                     # starting point for the draft win chance (log-odds)
                     "base_log_odds": round(logit(r["winCount"] / games), 4)})
    return rows


MIN_NEUTRAL_GAMES = 30


def neutral_rows(hero, pos, rows, const, tiers=None):
    """rows: heroStats.itemNeutral for one hero and position.
    tiers: item id -> neutral tier (1-4), from STRATZ constants; may be empty.

    Each item is compared with all neutral items of its tier and kind
    (artifact or enchantment) for this hero and position, so the answer is
    "which one to take when it is offered", not "late items win more".
    Games are those where the item was equipped, when STRATZ has that.
    """
    tiers = tiers or {}
    picked = []
    for r in rows:
        item = r.get("itemId")
        name = const.item_name.get(item)
        g = r.get("equippedMatchCount") or r.get("matchCount") or 0
        w = r.get("equippedMatchWinCount") if r.get("equippedMatchCount") else r.get("winCount")
        if not name or not g:
            continue
        kind = "enchantment" if const.item_key.get(item, "").startswith("enhancement") else "artifact"
        picked.append((tiers.get(item, ""), kind, item, name, g, w or 0))
    group = defaultdict(lambda: [0, 0])
    for tier, kind, _, _, g, w in picked:
        group[(tier, kind)][0] += g
        group[(tier, kind)][1] += w
    out = []
    for tier, kind, item, name, g, w in picked:
        gg, gw = group[(tier, kind)]
        if g < MIN_NEUTRAL_GAMES:
            continue
        tier_wr = gw / gg
        out.append({"hero_id": hero, "hero": const.hero_name.get(hero, hero), "pos": pos,
                    "tier": tier, "kind": kind, "item_id": item, "item": name,
                    "games": g, "win_rate": round(w / g, 4), "share_in_tier": round(g / gg, 4),
                    "lift_vs_tier": round(smoothed(w, g, tier_wr) - tier_wr, 4),
                    "confidence": confidence(w, g)})
    out.sort(key=lambda r: (str(r["tier"]), r["kind"], -r["lift_vs_tier"]))
    return out


def is_boots(name):
    """Finished boots by name: Phase Boots, Power Treads, Guardian Greaves, ...
    (plain Boots of Speed is a component, not a boots choice)."""
    return ("Boots" in name and name != "Boots of Speed") or name in ("Power Treads", "Guardian Greaves")


def item_rows(hero, pos, purchases, base_games, base_wins, const, boots=()):
    """purchases: rows of heroStats.itemFullPurchase for one hero and position.
    boots: rows of heroStats.itemBootPurchase (STRATZ leaves boots out of
    itemFullPurchase); an item in both lists is counted from purchases only.

    Only the first purchase of an item counts (instance 0). STRATZ splits each
    item by purchase minute, so games are summed and the minute is averaged.
    """
    in_full = {r["itemId"] for r in purchases}
    # itemBootPurchase "time" is total seconds over all its games, not a minute: turn it into the average minute
    boots = [{**r, "time": (r.get("time") or 0) / r["matchCount"] / 60} for r in boots
             if r["itemId"] not in in_full and r.get("matchCount")]
    games, wins, minute_sum = defaultdict(int), defaultdict(int), defaultdict(float)
    for r in list(purchases) + boots:
        item = r["itemId"]
        if r.get("instance", 0) != 0 or item not in const.build_item:
            continue
        g = r.get("matchCount") or 0
        games[item] += g
        wins[item] += r.get("winCount") or 0
        minute_sum[item] += g * (r.get("time") or 0)
    base_wr = base_wins / base_games
    rows = []
    for item, g in games.items():
        pick_rate = g / base_games
        if g < MIN_ITEM_GAMES or pick_rate < MIN_ITEM_PICK_RATE:
            continue
        s = smoothed(wins[item], g, base_wr)
        rows.append({"hero_id": hero, "hero": const.hero_name.get(hero, hero), "pos": pos,
                     "item_id": item, "item": const.item_name.get(item, item),
                     "games": g, "wins": wins[item], "pick_rate": round(pick_rate, 4),
                     "avg_minute": round(minute_sum[item] / g, 1),
                     "win_rate": round(wins[item] / g, 4), "smoothed_win_rate": round(s, 4),
                     "lift": round(s - base_wr, 4),
                     "category": item_category(pick_rate, minute_sum[item] / g),
                     "confidence": confidence(wins[item], g)})
    return rows


def skill_base(hero, min_levels, const):
    """(games, wins) behind STRATZ's item and skill stats for one hero/position.

    Every game skills each basic ability, so the ability with the most
    first-skill records gives the game count. This is the right denominator
    for items too: STRATZ's item and skill stats cover more games than its
    win-rate table (about 1.3x in testing).
    """
    games, wins = defaultdict(int), defaultdict(int)
    for r in min_levels:
        a = r.get("abilityId")
        if a in const.hero_skills.get(hero, ()):
            games[a] += r.get("matchCount") or 0
            wins[a] += r.get("winCount") or 0
    if not games:
        return None
    best = max(games, key=games.get)
    return games[best], wins[best]


def skill_rows(hero, pos, max_levels, min_levels, const):
    """When each of the hero's skills is first taken and when it is maxed.

    priority 1 = maxed first; skills STRATZ has no max data for (often the
    ultimate) come last with an empty max_level. Talents are separate.
    """
    own = const.hero_skills.get(hero, set())
    maxed, first = defaultdict(dict), defaultdict(dict)
    for source, target in ((max_levels, maxed), (min_levels, first)):
        for r in source:
            a = r.get("abilityId")
            if a in own:
                target[a][r["level"]] = target[a].get(r["level"], 0) + (r.get("matchCount") or 0)
    rows = []
    for a in set(maxed) | set(first):
        max_level, share = _mode(maxed[a]) if maxed.get(a) else (None, None)
        rows.append({"hero_id": hero, "hero": const.hero_name.get(hero, hero), "pos": pos,
                     "ability_id": a, "ability": const.ability_name.get(a, a),
                     "first_level": _mode(first[a])[0] if first.get(a) else None,
                     "max_level": max_level,
                     "max_level_share": round(share, 4) if share is not None else None,
                     "games_maxed": sum(maxed[a].values()) if maxed.get(a) else 0})
    rows.sort(key=lambda r: (r["max_level"] is None, r["max_level"] or 0, r["first_level"] or 99))
    for rank, row in enumerate(rows, start=1):
        row["priority"] = rank
    return rows


def talent_rows(hero, pos, min_levels, const):
    """Talent picks per tier (10/15/20/25, tiers from dotaconstants).

    STRATZ has no stats yet for talents added in recent patches (ids around
    1500-1950). A tier with only one option in the data gets the missing
    option from dotaconstants with games 0 and no rates, and the known
    option's pick share is left blank: "100% picked" would be wrong."""
    picks = defaultdict(lambda: [0, 0])
    for r in min_levels:
        a = r.get("abilityId")
        if const.tier_of(hero, a):
            picks[a][0] += r.get("matchCount") or 0
            picks[a][1] += r.get("winCount") or 0
    tiered = [(const.tier_of(hero, a), a, g, w) for a, (g, w) in picks.items() if g]
    tier_games = defaultdict(int)
    for tier, _, g, _ in tiered:
        tier_games[tier] += g
    name = const.hero_name.get(hero, hero)
    rows = [{"hero_id": hero, "hero": name, "pos": pos, "tier": tier,
             "talent_id": a, "talent": const.ability_name.get(a, a), "games": g,
             "pick_rate_in_tier": round(g / tier_games[tier], 4) if tier_games[tier] else 0,
             "win_rate": round(w / g, 4) if g else 0, "confidence": confidence(w, g)}
            for tier, a, g, w in sorted(tiered)]
    for tier, ids in sorted(getattr(const, "hero_talent_list", {}).get(hero, {}).items()):
        have = [r for r in rows if r["tier"] == tier]
        if len(have) >= 2:
            continue
        names = {r["talent"] for r in have}
        for a in ids:
            label = const.ability_name.get(a, a)
            if len(have) >= 2 or label in names or any(r["talent_id"] == a for r in have):
                continue
            for r in have:   # the share among options STRATZ reports is not the real pick share
                r["pick_rate_in_tier"] = None
            row = {"hero_id": hero, "hero": name, "pos": pos, "tier": tier, "talent_id": a, "talent": label,
                   "games": 0, "pick_rate_in_tier": None, "win_rate": None, "confidence": "no data"}
            rows.append(row)
            have.append(row)
    return sorted(rows, key=lambda r: (r["tier"], -r["games"]))


def matchup_rows(hero, matchup, hero_win_rate, const):
    """vs/with rows from heroStats.matchUp. Not split by position (STRATZ
    doesn't offer that). lift = win rate in this pairing minus the hero's
    overall win rate; positive is good for the hero."""
    out = {"vs": [], "with": []}
    # Distinct column names (enemy_hero / ally_hero) so a Looker Studio
    # dropdown on one doesn't also filter the other table.
    for side, key in (("vs", "enemy"), ("with", "ally")):
        for r in matchup.get(side) or []:
            g, w, other = r.get("matchCount") or 0, r.get("winCount") or 0, r.get("heroId2")
            if g < MIN_MATCHUP_GAMES or other is None:
                continue
            s = smoothed(w, g, hero_win_rate)
            # Kept lean: these two tables are the biggest, and Google Sheets'
            # IMPORTDATA refuses files that are too large.
            out[side].append({"hero_id": hero, "hero": const.hero_name.get(hero, hero),
                              f"{key}_hero_id": other, f"{key}_hero": const.hero_name.get(other, other),
                              "games": g, "win_rate": round(w / g, 4),
                              "lift": round(s - hero_win_rate, 4),
                              # draft win chance adds these up (log-odds)
                              "log_odds_delta": round(logit(s) - logit(hero_win_rate), 4),
                              "confidence": confidence(w, g)})
    return out["vs"], out["with"]


PICK_POSITION_SHARE = 0.05   # label a matchup row "Hero (pos)" only for positions the hero really plays


def positions_by_hero(hero_pos):
    """{hero_id: [positions played in at least 5% of its games]} from hero_pos rows."""
    out = {}
    for r in hero_pos:
        if r["position_share"] >= PICK_POSITION_SHARE:
            out.setdefault(r["hero_id"], []).append(r["pos"])
    return out


def with_pick_labels(rows, key, positions):
    """Lean copy of each matchup/ally row once per position the other hero
    plays, labelled "{key}_pick" like "Storm Spirit (2)".

    STRATZ matchups aren't split by position, so the numbers repeat; the label
    lets one "Hero (pos)" dropdown filter these tables and the draft tables.
    Only the columns the dashboard uses are kept: Google Sheets' IMPORTDATA
    refuses big files, and these are the biggest tables.
    """
    out = []
    for r in rows:
        for pos in positions.get(r[f"{key}_hero_id"], []):
            out.append({"hero": r["hero"], f"{key}_pick": f"{r[f'{key}_hero']} ({pos})",
                        "games": r["games"], "lift": r["lift"],
                        "log_odds_delta": r["log_odds_delta"], "confidence": r["confidence"]})
    return out


def split_rows(rows, parts):
    """Split rows into `parts` nearly equal chunks (kept in order)."""
    size = -(-len(rows) // parts) if rows else 0
    return [rows[i * size:(i + 1) * size] for i in range(parts)]


STARTING_MIN_SHARE = 0.3   # a starting item is shown if 30%+ of games start with it


def starting_items(rows, base_games, const):
    """'Tango, Iron Branch x2, Quelling Blade' from heroStats.itemStartingPurchase.

    One row per copy (instance 0 = first copy). Items given by a teammate are
    left out. The count shown is the average number of copies, rounded."""
    if not base_games:
        return ""
    copies, first = defaultdict(float), defaultdict(float)
    for r in rows:
        item, g = r.get("itemId"), r.get("matchCount") or 0
        if r.get("wasGiven") or item not in const.item_name or not g:
            continue
        copies[item] += g / base_games
        if r.get("instance", 0) == 0:
            first[item] += g / base_games
    shown = sorted((i for i in first if first[i] >= STARTING_MIN_SHARE), key=lambda i: -first[i])
    return ", ".join(const.item_name[i] + (f" x{round(copies[i])}" if round(copies[i]) > 1 else "") for i in shown)


def main_boots_row(items):
    """The most-bought early boots (Travel at 26 min is an upgrade, not the first boots); None if no boots."""
    boots = sorted((r for r in items if is_boots(r["item"])), key=lambda r: -r["pick_rate"])
    early = [r for r in boots if r["avg_minute"] <= EARLY_BOOTS_MINUTE]
    return early[0] if early else (boots[0] if boots else None)


def one_boots(items):
    """Keep only the most-bought boots (plus a later upgrade such as Travel),
    so two alternative boots never both take a build slot."""
    main = main_boots_row(items)
    if not main:
        return items
    boots = [r for r in items if is_boots(r["item"]) and r is not main]
    drop = {id(r) for r in boots if r["avg_minute"] < main["avg_minute"] + BOOTS_UPGRADE_GAP}
    return [r for r in items if id(r) not in drop]


def build_summary_row(base, items, skills, talents, patch="", starting=""):
    """One readable row per hero and position: the recommended build.

    item_1 .. item_10: the 10 most-bought items, in the order they are
    usually bought (average purchase minute).
    build_confidence: the weakest confidence among those items.
    """
    items = one_boots(items)
    top = sorted(items, key=lambda r: -r["pick_rate"])[:BUILD_ITEM_COLUMNS]
    top.sort(key=lambda r: r["avg_minute"])
    core = sorted(items, key=lambda r: -r["pick_rate"])[:CORE_ITEMS]
    main_boots = main_boots_row(items)
    # Boots always get a core slot when a real share of games buys them (they replace the least-bought core item)
    if main_boots and main_boots["pick_rate"] >= CORE_BOOTS_MIN_PICK and main_boots not in core:
        core = core[:CORE_ITEMS - 1] + [main_boots]
    core.sort(key=lambda r: r["avg_minute"])
    item_columns = {f"item_{n}": (f"{r['item']} ({r['avg_minute']:.0f}m)" if r else "")
                    for n, r in enumerate(top + [None] * (BUILD_ITEM_COLUMNS - len(top)), start=1)}
    build_confidence = (min((r["confidence"] for r in top), key=CONFIDENCE_RANK.get)
                        if top else "No data")
    situational = sorted((r for r in items if r["category"] == "Situational" and r["lift"] > 0),
                         key=lambda r: -r["lift"])[:3]
    best_talent = {}
    for t in talents:
        if t["tier"] not in best_talent or t["games"] > best_talent[t["tier"]]["games"]:   # most picked (games, not share: shares can be blank)
            best_talent[t["tier"]] = t
    return {
        "patch": patch,
        "hero_id": base["hero_id"], "hero": base["hero"], "pos": base["pos"],
        "games": base["games"], "win_rate": base["win_rate"], "position_share": base["position_share"],
        # STRATZ publishes no item stats for rare hero/position pairs
        "core_items": " > ".join(f"{r['item']} ({r['avg_minute']:.0f}m)" for r in core)
                      or "Not enough item data for this position",
        "has_item_data": bool(items),
        "starting_items": starting,
        "situational_items": ", ".join(r["item"] for r in situational),
        **item_columns,
        "base_log_odds": base["base_log_odds"],
        "confidence": base["confidence"],
        "build_confidence": build_confidence,
        # Late items look better than they are (games that last long enough
        # to buy them are often already won), so only items bought by ~25 min.
        "best_early_item": max((r for r in items if r["avg_minute"] <= 25), key=lambda r: r["lift"],
                               default={"item": ""})["item"],
        "skill_priority": " > ".join(f"{r['ability']} (max {r['max_level']})" for r in skills if r["max_level"]),
        "talents": " | ".join(f"{tier}: {best_talent[tier]['talent']}" for tier in sorted(best_talent)),
    }
