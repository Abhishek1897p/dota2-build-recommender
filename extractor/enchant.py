"""Neutral enchantments from OpenDota parsed matches.

STRATZ has no field for a player's enchantment (only neutral0Id, the artifact),
so each collector run samples recent parsed matches from OpenDota, where each
player has item_neutral2 (the enchantment held at the end of the game).

OpenDota has no position 1-5, so these rows are per hero for all positions
(pos "any"). The tier is the highest neutral tier unlocked by the game length
(Valve's neutral_items.txt start_time); the enchantment kept at the end is
usually the one crafted at that tier.
"""
import gzip
import json
import os
import re
import time
from collections import defaultdict

import build

OPENDOTA = "https://api.opendota.com/api"
MATCHES_PER_RUN = 60          # 12 runs a day -> about 720 OpenDota calls, well under the free limit
KEEP_DAYS = 14
MIN_ENCHANT_GAMES = 30
STORE = "enchant_matches.json.gz"


def tier_starts(text):
    """Valve's neutral_items.txt -> {tier: start minute}, e.g. {1: 0, 2: 15, 3: 25, ...}."""
    out = {}
    for tier, mm, ss in re.findall(r'"(\d)"\s*\{\s*"start_time"\s*"(\d+):(\d+)"', re.sub(r"//[^\n]*", "", text or "")):
        out[int(tier)] = int(mm) + int(ss) / 60
    return out


def tier_at(minutes, starts):
    reached = [t for t, start in starts.items() if start <= minutes]
    return max(reached) if reached else None


def compact(match):
    """OpenDota match -> {"t": start, "d": duration s, "rw": radiant won, "p": [[hero, radiant, enchant id], ...]}."""
    players = []
    for p in match.get("players") or []:
        hero, enchant = p.get("hero_id"), p.get("item_neutral2") or 0
        if hero and enchant:
            players.append([hero, 1 if (p.get("player_slot") or 0) < 128 else 0, enchant])
    return {"t": match.get("start_time") or 0, "d": match.get("duration") or 0,
            "rw": 1 if match.get("radiant_win") else 0, "p": players}


def collect(store, get_json, wait=1.1, limit=MATCHES_PER_RUN):
    """Add up to `limit` recent parsed matches to store. Returns how many were added."""
    try:
        ids = [m["match_id"] for m in get_json(f"{OPENDOTA}/parsedMatches") or [] if m.get("match_id")]
    except Exception as err:   # OpenDota down: keep what we have
        print(f"  OpenDota parsedMatches failed: {str(err)[:120]}")
        return 0
    added = 0
    for mid in ids:
        if added >= limit:
            break
        if str(mid) in store:
            continue
        time.sleep(wait)
        try:
            m = get_json(f"{OPENDOTA}/matches/{mid}")
        except Exception as err:
            print(f"  OpenDota match {mid} failed: {str(err)[:120]}")
            continue
        if m and m.get("players"):
            store[str(mid)] = compact(m)
            added += 1
    return added


def prune(store, now, patch_start=None):
    oldest = max(now - KEEP_DAYS * 86400, patch_start or 0)
    return {k: v for k, v in store.items() if v.get("t", 0) >= oldest and v.get("p")}


def rows(store, const, starts):
    """Enchantment rows in the neutral table's shape (pos "any", kind "enchantment")."""
    counts = defaultdict(lambda: [0, 0])
    for m in store.values():
        tier = tier_at(m["d"] / 60, starts)
        if tier is None:
            continue
        for hero, radiant, enchant in m["p"]:
            if not const.item_key.get(enchant, "").startswith("enhancement"):
                continue
            c = counts[(hero, tier, enchant)]
            c[0] += 1
            c[1] += 1 if radiant == m["rw"] else 0
    group = defaultdict(lambda: [0, 0])
    for (hero, tier, _), (g, w) in counts.items():
        group[(hero, tier)][0] += g
        group[(hero, tier)][1] += w
    out = []
    for (hero, tier, enchant), (g, w) in counts.items():
        if g < MIN_ENCHANT_GAMES:
            continue
        gg, gw = group[(hero, tier)]
        tier_wr = gw / gg
        out.append({"hero_id": hero, "hero": const.hero_name.get(hero, hero), "pos": "any",
                    "tier": tier, "kind": "enchantment", "item_id": enchant, "item": const.item_name.get(enchant, enchant),
                    "games": g, "win_rate": round(w / g, 4), "share_in_tier": round(g / gg, 4),
                    "lift_vs_tier": round(build.smoothed(w, g, tier_wr) - tier_wr, 4),
                    "confidence": build.confidence(w, g)})
    out.sort(key=lambda r: (r["hero"], str(r["tier"]), -r["lift_vs_tier"]))
    return out


def load(state_dir):
    path = os.path.join(state_dir, STORE)
    if not os.path.exists(path):
        return {}
    with gzip.open(path, "rt", encoding="utf-8") as f:
        return json.load(f)


def save(store, state_dir):
    os.makedirs(state_dir, exist_ok=True)
    with gzip.open(os.path.join(state_dir, STORE), "wt", encoding="utf-8") as f:
        json.dump(store, f, separators=(",", ":"))
