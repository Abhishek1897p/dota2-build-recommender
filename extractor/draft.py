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
import re
from collections import defaultdict

import build

# matchPlayer = the guide hero's own player: its skill and talent order.
GUIDE_FIELDS = ("guides { heroId matchPlayer { abilities { abilityId } } "
                "match { id startDateTime players { heroId position isRadiant "
                "isVictory item0Id item1Id item2Id item3Id item4Id item5Id neutral0Id } } }")
GUIDE_FIELDS_NO_NEUTRAL = GUIDE_FIELDS.replace(" neutral0Id", "")   # fallback if STRATZ refuses the field
MIN_GAMES = 30            # games with the item in that pairing before a row is shown
SHRINK_GAMES = 50         # counter_score is multiplied by games / (games + 50)
KEEP_DAYS = 45            # fallback window when the patch date is unknown
KEEP_MIN_DAYS = 14        # always keep at least this much, even right after a new patch
KEEP_MAX_DAYS = 120       # never keep more, so the store and every recount stay small
POSITIONS_PER_QUERY = 2   # STRATZ caps query complexity (3 positions with skill orders is refused)
MIN_TALENT_GAMES = 15     # games per talent choice in a pairing before a row is shown


def guide_queries(hero, positions, neutral=True):
    """Requests for 10 recent guide matches per position (aliases g1..g5),
    at most POSITIONS_PER_QUERY positions per request.
    neutral=False leaves out each player's neutral item."""
    fields = GUIDE_FIELDS if neutral else GUIDE_FIELDS_NO_NEUTRAL
    queries = []
    for start in range(0, len(positions), POSITIONS_PER_QUERY):
        parts = [f"g{p}: guide(heroId: {hero}, positionId: POSITION_{p}, take: 10) {{ {fields} }}"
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
                guides = sorted(set(prev.get("g") or []) | ({g["heroId"]} if g.get("heroId") else set()))
                matches[int(m["id"])] = {
                    "t": m.get("startDateTime") or 0,
                    "g": guides,
                    **({"a": abilities} if abilities else {}),
                    "p": [[p["heroId"], build.POSITIONS[p["position"]], int(bool(p.get("isRadiant"))),
                           int(bool(p.get("isVictory"))),
                           [p.get(f"item{i}Id") for i in range(6) if p.get(f"item{i}Id")],
                           p.get("neutral0Id") or 0]   # 6th field: neutral item (0 = none or not asked)
                          for p in players],
                }
    return matches


def merge(stored, new):
    """Add new matches; keep skill orders already stored for other heroes."""
    for mid, m in new.items():
        old = stored.get(mid)
        if old and old.get("a"):
            m = {**m, "a": {**old["a"], **(m.get("a") or {})}}
        if old and old.get("g"):
            m = {**m, "g": sorted(set(old["g"]) | set(m.get("g") or []))}
        stored[mid] = m
    return stored


# ---------- neutral items ----------

def neutral_tiers(text):
    """Valve's scripts/npc/neutral_items.txt -> {dotaconstants item key: tier}.
    Only the items (artifacts) are mapped; enchantments repeat across tiers."""
    tokens = re.findall(r'"((?:[^"\\]|\\.)*)"|([{}])', re.sub(r"//[^\n]*", "", text or ""))
    stack, cur, key = [], {}, None
    for word, brace in tokens:
        if brace == "{":
            new = {}
            cur[key] = new
            stack.append(cur)
            cur, key = new, None
        elif brace == "}":
            cur = stack.pop() if stack else cur
        elif key is None:
            key = word
        else:
            cur[key], key = word, None
    out = {}
    tiers = ((cur.get("neutral_items") or {}).get("neutral_tiers") or {})
    for tier, body in tiers.items():
        if not str(tier).isdigit() or not isinstance(body, dict):
            continue
        for pool in (body.get("item_pools") or {}).values():
            for item in ((pool or {}).get("items") or {}):
                out[item[5:] if item.startswith("item_") else item] = int(tier)
    return out


def neutral_rows(matches, const, tiers):
    """Neutral item rows per hero and position from stored guide matches.

    tiers: {item key: tier} from neutral_tiers. The guide heroes themselves
    are skipped (their games are always wins), like in the draft tables."""
    by_id = {i: tiers[k] for i, k in const.item_key.items() if k in tiers}
    counts = defaultdict(lambda: [0, 0])
    for m in matches.values():
        guides = guide_heroes(m)
        if guides is None:
            continue
        for h, p, _side, win, _items, *rest in m["p"]:
            neutral = rest[0] if rest else 0
            if h in guides or neutral not in by_id:
                continue
            counts[(h, p, neutral)][0] += 1
            counts[(h, p, neutral)][1] += win
    per_pos = defaultdict(list)
    pooled = defaultdict(lambda: [0, 0])
    for (h, p, item), (g, w) in counts.items():
        per_pos[(h, p)].append({"itemId": item, "matchCount": g, "winCount": w})
        pooled[(h, item)][0] += g
        pooled[(h, item)][1] += w
    rows = []
    for (h, p), items in sorted(per_pos.items()):
        rows += build.neutral_rows(h, p, items, const, by_id)
    # All positions together (pos "any"): the page uses these for a tier until the hero's own
    # position has rows for it. Games that end holding a tier-1 or tier-4 artifact are few.
    per_hero = defaultdict(list)
    for (h, item), (g, w) in pooled.items():
        per_hero[h].append({"itemId": item, "matchCount": g, "winCount": w})
    for h, items in sorted(per_hero.items()):
        rows += build.neutral_rows(h, "any", items, const, by_id)
    return rows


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


def prune(matches, now, patch_start=None):
    """Keep matches from the current patch (at least the last 14 days, at most 120).

    Balance changes with each patch, so older matches would mix old and new
    counters; a fixed window would also drop matches from a long patch.
    Without a patch date the old 45-day window is used."""
    if patch_start:
        cutoff = min(patch_start, now - KEEP_MIN_DAYS * 86400)
    else:
        cutoff = now - KEEP_DAYS * 86400
    cutoff = max(cutoff, now - KEEP_MAX_DAYS * 86400)
    return {k: v for k, v in matches.items() if v["t"] >= cutoff}


# ---------- counting ----------

def guide_heroes(m):
    """Heroes this match was collected for. STRATZ guides are WON games, so
    these players always win: their own results say nothing and are skipped.
    Matches stored before we kept this are skipped too (None)."""
    g = set(m.get("g") or []) | {int(h) for h in (m.get("a") or {})}
    return g or None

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
        players, guides = m["p"], guide_heroes(m)
        if guides is None:
            continue
        for h, p, side, win, items, *_ in players:
            if h in guides:
                continue
            build_items = {i for i in items if i in const.build_item}
            bump(base, (h, p), win)
            for i in build_items:
                bump(item, (h, p, i), win)
            for e, q, other_side, *_ in players:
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


MIN_FINAL_GAMES = 30
MIN_FINAL_SHARE = 0.05


def final_rows(matches, const):
    """End-of-game inventory per hero and position (stored items are the final item0-5).

    held_share: the item itself is in the 6 main slots at the end.
    kept_share: the item, or anything built from it (Buckler -> Assault Cuirass), is there.
    upgrade: the item it most often ends up inside, when that beats keeping it as is.
    The page divides kept_share by how often the item is bought, so items most games never
    reach (BKB at 34 min) are not called sold. Every player counts, guide heroes too:
    this is about inventory shape, not win rate."""
    into = getattr(const, "item_into", {})
    games = defaultdict(int)
    held, kept, inside = defaultdict(int), defaultdict(int), defaultdict(int)
    for m in matches.values():
        for h, p, _side, _win, items, *_ in m["p"]:
            games[(h, p)] += 1
            final = set(items)
            for i in final & const.build_item:
                held[(h, p, i)] += 1
            for i in const.build_item:
                ups = into.get(i, ())
                found = final & ups if ups else set()
                if i in final or found:
                    kept[(h, p, i)] += 1
                for u in found:
                    inside[(h, p, i, u)] += 1
    best_up = {}
    for (h, p, i, u), n in inside.items():
        if n > best_up.get((h, p, i), (None, 0))[1]:
            best_up[(h, p, i)] = (u, n)
    rows = []
    for (h, p, i), k in kept.items():
        g = games[(h, p)]
        if g < MIN_FINAL_GAMES or k / g < MIN_FINAL_SHARE:
            continue
        n = held.get((h, p, i), 0)
        up, un = best_up.get((h, p, i), (None, 0))
        rows.append({"hero_id": h, "hero": const.hero_name.get(h, h), "pos": p,
                     "item_id": i, "item": const.item_name.get(i, i), "games": g,
                     "held_share": round(n / g, 4), "kept_share": round(k / g, 4),
                     "upgrade": const.item_name.get(up, up) if up and un > n else ""})
    rows.sort(key=lambda r: (r["hero"], r["pos"], -r["held_share"]))
    return rows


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

    Skill and talent orders exist only for the collected (guide) player, and
    STRATZ guides are won games. So these rows cannot hold win rates. They
    say how much MORE OFTEN winners pick a choice when a given enemy/ally is in
    the game than winners of that hero and position do in general:
    lift_vs_usual = share with that pick - usual share, shrunk by
    games / (games + SHRINK_GAMES). kind is "talent 10".."talent 25" or "max first".
    """
    pair = defaultdict(int)       # (h, p, kind, choice, rel, e, q) -> times picked
    pair_n = defaultdict(int)     # (h, p, kind, rel, e, q) -> games with a choice of that kind
    usual = defaultdict(int)      # (h, p, kind, choice)
    usual_n = defaultdict(int)    # (h, p, kind)
    orders = defaultdict(int)     # (h, p, first-10 order) -> games
    for m in matches.values():
        for hero_id, order in (m.get("a") or {}).items():
            h = int(hero_id)
            me = next((x for x in m["p"] if x[0] == h), None)
            if not me:
                continue
            _, p, side, *_ = me
            skills = const.hero_skills.get(h, set())
            choices = {(f"talent {const.tier_of(h, a)}", a) for a in order if const.tier_of(h, a)}
            mf = max_first(order, skills)
            if mf:
                choices.add(("max first", mf))
            first10 = [a for a in order if a in skills or const.tier_of(h, a)][:10]
            if len(first10) == 10:
                orders[(h, p, tuple(first10))] += 1
            for kind, c in choices:
                usual[(h, p, kind, c)] += 1
                usual_n[(h, p, kind)] += 1
            for e, q, other_side, *_ in m["p"]:
                if e == h:
                    continue
                rel = "ally" if other_side == side else "enemy"
                for qq in (q, "any"):
                    for kind, c in choices:
                        pair[(h, p, kind, c, rel, e, qq)] += 1
                        pair_n[(h, p, kind, rel, e, qq)] += 1
    talent, skill = [], []
    for (h, p, kind, c, rel, e, q), k in pair.items():
        n = pair_n[(h, p, kind, rel, e, q)]
        if n < MIN_TALENT_GAMES:
            continue
        share, base = k / n, usual[(h, p, kind, c)] / usual_n[(h, p, kind)]
        other = const.hero_name.get(e, e)
        row = {"hero": const.hero_name.get(h, h), "pos": p, "kind": kind,
               "choice": const.ability_name.get(c, c), "rel": rel, "pick": pick_label(other, q),
               "games": n, "picked": k, "share": round(share, 4), "usual_share": round(base, 4),
               "lift_vs_usual": round((share - base) * n / (n + SHRINK_GAMES), 4)}
        (skill if kind == "max first" else talent).append(row)
    best = {}
    for (h, p, order), g in orders.items():
        if g >= 5 and g > best.get((h, p), (0,))[0]:
            best[(h, p)] = (g, order)
    order_rows = [{"hero": const.hero_name.get(h, h), "pos": p, "games": g,
                   "order": " > ".join(str(const.ability_name.get(a, a)) for a in order)}
                  for (h, p), (g, order) in sorted(best.items())]
    return talent, skill, order_rows
