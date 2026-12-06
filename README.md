# Dota 2 Build Recommender

A free public dashboard that recommends item and skill builds for a Dota 2 hero,
based on its position, its teammates and the enemy heroes.

Data from Valve's Steam Web API, positions Powered by [STRATZ](https://stratz.com),
names from [OpenDota's dotaconstants](https://github.com/odota/dotaconstants).
Not affiliated with or endorsed by Valve.

## How it works

1. **Extract** (`extractor/`): every 2 hours a GitHub Action reads about 12,000 recent
   public matches from Valve and saves the ranked All Pick games as *pending*.
   Valve's data has no position field, so on the next run (once STRATZ has processed
   them) it asks STRATZ for each player's position (1-5) and adds the match to the counts.
   A match STRATZ still can't place after 3 runs (about 6 hours) is dropped.
2. **Publish**: small CSV tables are force-pushed to the `data` branch (one commit, so history never grows).
3. **Sheet**: a Google Sheet imports the CSVs with `=IMPORTDATA()`.
4. **Dashboard**: Looker Studio reads the Sheet.

## Published tables (`data` branch, `out/` folder)

| File | One row per | Use |
|---|---|---|
| `hero_pos.csv` | hero + position | baseline win rate |
| `item.csv` | hero + position + item | recommended items |
| `skill.csv` | hero + position + first-10-levels skill order | recommended skill build |
| `matchup.csv` | hero + position + enemy hero | how bad an enemy pick is |
| `ally.csv` | hero + position + teammate hero | synergy |
| `item_vs_enemy.csv` | hero + position + item + enemy hero | items that counter a specific enemy |
| `last_run.json` | each run | data-quality check |

`lift` = smoothed win rate minus the baseline. Positive means the choice beats the
hero's average at that position (for `item_vs_enemy`, it beats that item's average).
Small samples are pulled toward the baseline (20-game smoothing), so a lucky 5-game
item can't top the list.

Raw link pattern:
`https://raw.githubusercontent.com/Abhishek1897p/dota2-build-recommender/data/out/item.csv`

## Known limits

- **Positions come from STRATZ**, so a match only counts once STRATZ has processed it
  (usually within 2 hours).
- **Final inventory only** (no purchase timings), and the item list excludes consumables.
- Only the current and previous patch are kept.
- GitHub pauses scheduled workflows after 60 days with no repository activity. It emails a
  warning first; push any commit to `main` to reset the timer.
  
## For developers: run the pipeline locally

```bash
python -m unittest discover -s tests -v          # offline tests, no key needed
STEAM_API_KEY=key STRATZ_TOKEN=token MAX_CALLS=5 python extractor/run.py   # small live run
```

No packages to install (Python 3.10+ standard library only).
Secrets live in repo Settings > Secrets > Actions: `STEAM_API_KEY` and `STRATZ_TOKEN`.
