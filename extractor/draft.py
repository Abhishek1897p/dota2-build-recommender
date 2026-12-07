"""Draft-aware item tables from STRATZ guide matches.

STRATZ "guides" are recent matches with all 10 players' hero, position,
result and final items. A guide query returns at most 10 matches, so the
collector asks once per hero and position each run, keeps every match it
has not seen, and builds up history over the patch.

From that history this module counts, for each hero at a position:
  - an item against each enemy (hero at a position, and hero at any position)
  - an item alongside each ally (same split)

counter_score answers: "does this item do better than usual against
(or with) this hero?" It is the item's lift in that pairing minus the item's
general lift, shrunk toward 0 when there are few games.

No network access here, so everything in this file is unit-tested offline.
"""

import gzip
import json
import os
from collections import defaultdict

import build

# matchPlayer = the guide hero's own player: its skill and talent order.
GUIDE_FIELDS = ("guides { heroId matchPlayer { abilities { abilityId } } "
                "match { id startDateTime players { heroId position isRadiant "
                "isVictory item0Id item1Id item2Id item3Id item4Id item5Id } } }")
MIN_GAMES = 30            # games with the item in that pairing before a row is shown
SHRINK_GAMES = 50         # counter_score is multiplied by games / (games + 50)
KEEP_DAYS = 45            # matches older than this are dropped from the store
POSITIONS_PER_QUERY = 2   # STRATZ caps query complexity (3 positions with skill orders is refused)
MIN_TALENT_GAMES = 15     # games per talent choice in a pairing before a row is shown


def guide_queries(hero, positions):
    """Requests for 10 recent guide matches per position (aliases g1..g5),
    at most POSITIONS_PER_QUERY positions per request."""
    queries = []
    for start in range(0, len(positions), POSITIONS_PER_QUERY):
        parts = [f"g{p}: guide(heroId: {hero}, positionId: POSITION_{p}, take: 10) {{ {GUIDE_FIELDS} }}"
                 for p in positions[start:start + POSITIONS_PER_QUERY]]
        queries.append("{ heroStats { " + " ".join(parts) + " } }")
    return queries


def parse_guides(hero_stats):
    """Matches from one guide_query answer, keyed by match id.

    A match is kept only if all 10 players have a hero and a position."""
    matches = {}
    for guide_lists in hero_stats.values():
        for guide_list in guide_lists or []:
            for g in guide_list.get("guides") or []:
                m = g.get("match") or {}
                players = m.get("players") or []
                if not m.get("id") or len(players) != 10:
                    continue
                if not all(p.get("heroId") and build.POSITIONS.get(p.get("position")) for p in players):
                    continue
                order = [a.get("abilityId") for a in (g.get("matchPlayer") or {}).get("abilities") or []
                         if a.get("abilityId")]
                prev = matches.get(int(m["id"]), {})
                abilities = dict(prev.get("a") or {})
                if order and g.get("heroId"):
                    abilities[str(g["heroId"])] = order
                matches[int(m["id"])] = {
                    "t": m.get("startDateTime") or 0,
                    **({"a": abilities} if abilities else {}),
                    "p": [[p["heroId"], build.POSITIONS[p["position"]], int(bool(p.get("isRadiant"))),
                           int(bool(p.get("isVictory"))),
                           [p.get(f"item{i}Id") for i in range(6) if p.get(f"item{i}Id")]]
                          for p in players],
                }
    return matches


def merge(stored, new):
    """Add new matches; keep skill orders already stored for other heroes."""
    for mid, m in new.items():
        old = stored.get(mid)
        if old and old.get("a"):
            m = {**m, "a": {**old["a"], **(m.get("a") or {})}}
        stored[mid] = m
    return stored


# ---------- storage ----------

def load_matches(state_dir):
    path = os.path.join(state_dir, "guide_matches.json.gz")
    if not os.path.exists(path):
        return {}
    with gzip.open(path, "rt", encoding="utf-8") as f:
        return {int(k): v for k, v in json.load(f).items()}


def save_matches(matches, state_dir):
    os.makedirs(state_dir, exist_ok=True)
    with gzip.open(os.path.join(state_dir, "guide_matches.json.gz"), "wt", encoding="utf-8") as f:
        json.dump(matches, f, separators=(",", ":"))


def prune(matches, now, keep_days=KEEP_DAYS):
    cutoff = now - keep_days * 86400
    return {k: v for k, v in matches.items() if v["t"] >= cutoff}


# ---------- counting ----------

def pick_label(hero_name, pos):
    """'Storm Spirit (2)' for a position, 'Storm Spirit (any)' for all positions.
    The dashboard dropdowns use these labels, so each pick carries its position."""
    return f"{hero_name} ({pos})"


def count(matches, const):
    """Counts per hero@pos: overall, per item, per pairing, per item+pairing.

    Pairings are ("enemy"|"ally", other_hero, other_pos) with other_pos 1-5 or "any".
    """
    base = defaultdict(lambda: [0, 0])          # (h, p)
    item = defaultdict(lambda: [0, 0])          # (h, p, i)
    pair = defaultdict(lambda: [0, 0])          # (h, p, rel, e, q)
    item_pair = defaultdict(lambda: [0, 0])     # (h, p, i, rel, e, q)

    def bump(table, key, win):
        cell = table[key]
        cell[0] += 1
        cell[1] += win

    for m in matches.values():
        players = m["p"]
        for h, p, side, win, items in players:
            build_items = {i for i in items if i in const.build_item}
            bump(base, (h, p), win)
            for i in build_items:
                bump(item, (h, p, i), win)
            for e, q, other_side, _, _ in players:
                if e == h:
                    continue
                rel = "ally" if other_side == side else "enemy"
                for qq in (q, "any"):
                    bump(pair, (h, p, rel, e, qq), win)
                    for i in build_items:
                        bump(item_pair, (h, p, i, rel, e, qq), win)
    return base, item, pair, item_pair


def draft_rows(matches, const):
    """Rows for item_vs_enemy.csv and item_with_ally.csv."""
    base, item, pair, item_pair = count(matches, const)
    out = {"enemy": [], "ally": []}
    for (h, p, i, rel, e, q), (g, w) in item_pair.items():
        if g < MIN_GAMES:
            continue
        bg, bw = base[(h, p)]
        ig, iw = item[(h, p, i)]
        pg, pw = pair[(h, p, rel, e, q)]
        # (item's lift in this pairing) - (item's lift in general), shrunk once
        pair_lift = w / g - pw / pg
        general_lift = iw / ig - bw / bg
        score = (pair_lift - general_lift) * g / (g + SHRINK_GAMES)
        other = const.hero_name.get(e, e)
        out[rel].append({
            "hero_id": h, "hero": const.hero_name.get(h, h), "pos": p,
            "item_id": i, "item": const.item_name.get(i, i),
            f"{rel}_pick": pick_label(other, q), f"{rel}_hero": other, f"{rel}_pos": q,
            "games": g, "win_rate": round(w / g, 4),
            "counter_score": round(score, 4),
            "confidence": build.confidence(w, g),
        })
    return out["enemy"], out["ally"]


def pick_list(matches, const):
    """Every 'Hero (pos)' and 'Hero (any)' label seen, for the dashboard dropdowns."""
    seen = set()
    for m in matches.values():
        for h, p, *_ in m["p"]:
            name = const.hero_name.get(h, h)
            seen.add((name, str(p)))
            seen.add((name, "any"))
    return [{"pick": pick_label(n, q), "hero": n, "pos": q} for n, q in sorted(seen)]


# ---------- skills and talents by draft ----------

def max_first(order, skills):
    """The first of the hero's own skills to get its 4th point (None if none did)."""
    points = defaultdict(int)
    for a in order:
        if a in skills:
            points[a] += 1
            if points[a] == 4:
                return a
    return None


def choice_rows(matches, const):
    """Rows for talent_vs_draft.csv, skill_vs_draft.csv and skill_order.csv.

    For each hero@pos and each enemy/ally pick: win rate with this choice
    minus win rate with the other choices of the same kind, in matches with
    that pick, shrunk by games / (games + SHRINK_GAMES).
    kind is "talent 10".."talent 25" for talents and "max first" for skills.
    """
    counts = defaultdict(lambda: [0, 0])      # (h, p, kind, choice, rel, e, q) -> games, wins
    orders = defaultdict(lambda: [0, 0])      # (h, p, first-10 order) -> games, wins
    for m in matches.values():
        for hero_id, order in (m.get("a") or {}).items():
            h = int(hero_id)
            me = next((x for x in m["p"] if x[0] == h), None)
            if not me:
                continue
            _, p, side, win, _ = me
            skills = const.hero_skills.get(h, set())
            choices = [(f"talent {const.talent_tier[a]}", a) for a in order if a in const.talent_tier]
            mf = max_first(order, skills)
            if mf:
                choices.append(("max first", mf))
            first10 = [a for a in order if a in skills or a in const.talent_tier][:10]
            if len(first10) == 10:
                cell = orders[(h, p, tuple(first10))]
                cell[0] += 1
                cell[1] += win
            for e, q, other_side, _, _ in m["p"]:
                if e == h:
                    continue
                rel = "ally" if other_side == side else "enemy"
                for qq in (q, "any"):
                    for kind, choice in choices:
                        cell = counts[(h, p, kind, choice, rel, e, qq)]
                        cell[0] += 1
                        cell[1] += win
    totals = defaultdict(lambda: [0, 0])      # same key without the choice
    for (h, p, kind, c, rel, e, q), (g, w) in counts.items():
        t = totals[(h, p, kind, rel, e, q)]
        t[0] += g
        t[1] += w
    talent, skill = [], []
    for (h, p, kind, c, rel, e, q), (g, w) in counts.items():
        tg, tw = totals[(h, p, kind, rel, e, q)]
        og, ow = tg - g, tw - w
        if g < MIN_TALENT_GAMES or og < MIN_TALENT_GAMES:
            continue
        lift = (w / g - ow / og) * min(g, og) / (min(g, og) + SHRINK_GAMES)
        other = const.hero_name.get(e, e)
        row = {"hero": const.hero_name.get(h, h), "pos": p, "kind": kind,
               "choice": const.ability_name.get(c, c), "rel": rel,
               "pick": pick_label(other, q), "games": g, "win_rate": round(w / g, 4),
               "lift_vs_other": round(lift, 4), "confidence": build.confidence(w, g)}
        (skill if kind == "max first" else talent).append(row)
    best = {}
    for (h, p, order), (g, w) in orders.items():
        if g >= 5 and g > best.get((h, p), (0,))[0]:
            best[(h, p)] = (g, w, order)
    order_rows = [{"hero": const.hero_name.get(h, h), "pos": p, "games": g, "win_rate": round(w / g, 4),
                   "order": " > ".join(str(const.ability_name.get(a, a)) for a in order)}
                  for (h, p), (g, w, order) in sorted(best.items())]
    return talent, skill, order_rows
