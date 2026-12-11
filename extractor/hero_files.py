"""One small file per hero, so the page loads only the heroes in the draft.

Reads the published CSVs in out/ and writes out/hero/<slug>.json (all ranks)
and out/hero/<slug>_<bracket>.json (one rank group). Each file maps a table
name to CSV text with only that hero's rows, so the page parses it the same way.
"""
import csv
import io
import json
import os
import re

# table -> column holding the hero the row belongs to
BASE = {"build": "hero", "talent": "hero", "item": "hero", "item_vs_enemy": "hero",
        "item_with_ally": "hero", "talent_vs_draft": "hero", "skill_vs_draft": "hero",
        "skill_order": "hero", "neutral": "hero", "final": "hero", "matchup": "hero", "ally": "hero", "rule_counters": "enemy_hero"}
BRACKET = {"build": "hero", "talent": "hero", "matchup": "hero", "ally": "hero"}


def slug(name):
    return re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_")


def _read(path):
    with open(path, encoding="utf-8", newline="") as f:
        text = f.read()
    rows = list(csv.reader(io.StringIO(text)))
    return (rows[0], rows[1:]) if rows else (None, [])


def _tables(out_dir, names):
    """name -> (header, rows); split tables (matchup_1..4) are joined."""
    found = {}
    for file in sorted(os.listdir(out_dir)):
        stem = file[:-4] if file.endswith(".csv") else None
        if not stem:
            continue
        base = re.sub(r"_\d+$", "", stem)
        if base in names:
            header, rows = _read(os.path.join(out_dir, file))
            if header:
                h, r = found.setdefault(base, (header, []))
                if h == header:          # parts must share one layout
                    r.extend(rows)
    return found


def _group(tables, key_cols):
    per_hero = {}
    for name, (header, rows) in tables.items():
        col = header.index(key_cols[name]) if key_cols[name] in header else None
        if col is None:
            continue
        for row in rows:
            per_hero.setdefault(row[col], {}).setdefault(name, [header]).append(row)
    return per_hero


def _dump(path, tables):
    out = {}
    for name, rows in tables.items():
        buf = io.StringIO()
        csv.writer(buf, lineterminator="\n").writerows(rows)
        out[name] = buf.getvalue()
    with open(path, "w", encoding="utf-8") as f:
        json.dump(out, f, separators=(",", ":"))


def write(out_dir, brackets=()):
    hero_dir = os.path.join(out_dir, "hero")
    os.makedirs(hero_dir, exist_ok=True)
    for old in os.listdir(hero_dir):
        os.remove(os.path.join(hero_dir, old))
    count = 0
    for hero, tables in _group(_tables(out_dir, BASE), BASE).items():
        _dump(os.path.join(hero_dir, f"{slug(hero)}.json"), tables)
        count += 1
    for b in brackets:
        b = b.lower()
        names = {f"{t}_{b}": col for t, col in BRACKET.items()}
        found = _tables(out_dir, names)
        for hero, tables in _group(found, names).items():
            _dump(os.path.join(hero_dir, f"{slug(hero)}_{b}.json"),
                  {k[: -len(b) - 1]: v for k, v in tables.items()})
    return count
