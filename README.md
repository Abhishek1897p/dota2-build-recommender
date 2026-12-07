# Dota 2 Build Recommender

A free public dashboard that recommends item and skill builds for a Dota 2 hero,
based on its position, its teammates and the enemy heroes.

Stats and positions Powered by [STRATZ](https://stratz.com),
names from [OpenDota's dotaconstants](https://github.com/odota/dotaconstants).
Not affiliated with or endorsed by Valve.

## How it works

1. **Extract** (`extractor/`): every 6 hours a GitHub Action asks STRATZ for its
   latest weekly hero stats, split by position (1-5): win rates, first-purchase items
   with purchase minute, the level each skill is first taken and maxed, talent picks,
   and how each hero does against and with every other hero.
   Valve's own match data has no position field, which is why the stats come from STRATZ.
   Each run also collects STRATZ "guide" matches (recent matches with all 10 players'
   hero, position, result and items; at most 10 per hero and position per run) and keeps
   45 days of them in `data/state/`, to learn which items do better against or with
   specific heroes at specific positions.
2. **Publish**: the tables are rebuilt from scratch each run and force-pushed to the
   `data` branch (one commit, so history never grows and there is no stored state to lose).
3. **Sheet**: a Google Sheet imports the CSVs with `=IMPORTDATA()`.
4. **Dashboard**: Looker Studio reads the Sheet. Setup steps: [docs/looker-studio-setup.md](docs/looker-studio-setup.md).

## Published tables (`data` branch, `out/` folder)

| File | One row per | Use |
|---|---|---|
| `build.csv` | hero + position | the recommended build in one row: `patch`, `item_1`..`item_10` (most-bought items in buy order, with minute), skill priority, talents, `build_confidence` (weakest confidence among those items) |
| `hero_pos.csv` | hero + position | games, win rate, and how often the hero plays that position |
| `item.csv` | hero + position + item | pick rate, average purchase minute, win rate, lift |
| `skill.csv` | hero + position + skill | first-taken level, usual max level, priority (1 = max first) |
| `talent.csv` | hero + position + talent | pick rate within its tier (10/15/20/25), win rate |
| `matchup_1..4.csv` | hero + `enemy_pick` ("Hero (pos)") | how the hero does against that enemy (numbers are all positions combined, repeated per position the enemy plays). Split in 4 files so Google Sheets' IMPORTDATA accepts them |
| `ally_1..4.csv` | hero + `ally_pick` | same, with that teammate |
| `item_vs_enemy.csv` | hero + position + item + `enemy_pick` | `counter_score`: does this item do better than usual against that enemy? |
| `item_with_ally.csv` | hero + position + item + `ally_pick` | same, with that teammate |
| `picks.csv` | "Hero (pos)" label | the values for the dashboard's pick dropdowns |
| `rule_counters.csv` | `enemy_pick` + counter item | fallback: well-known counters from the enemy's roles (Nuker, Escape...), with the reason |
| `last_run.json` | each run | data-quality check |

`lift` = smoothed win rate minus the baseline. Positive means the choice beats the
hero's average. Small samples are pulled toward the baseline (50-game smoothing).

Extra analytics columns:
- `confidence` (High/Medium/Low): width of the 95% Wilson interval for the win rate.
- `category` (items): Core (bought in 40%+ of games), Luxury (after minute 30), Situational.
- `log_odds_delta` (matchup/ally) and `base_log_odds` (build/hero_pos): the dashboard adds
  these to estimate a draft win chance. This assumes matchups add up independently, so very
  one-sided drafts look more extreme than they are.

Raw link pattern:
`https://raw.githubusercontent.com/Abhishek1897p/dota2-build-recommender/data/out/build.csv`

## Known limits

- **Late items look better than they are.** Games that last long enough to buy a 35-minute
  item are often already being won, so their win rates run high. `build.csv` picks core
  items by how often they are bought, not by win rate, and `best_early_item` only
  considers items bought by about minute 25.
- **Matchups are not split by position** in `matchup_*.csv`/`ally_*.csv` (STRATZ only offers
  hero-vs-hero overall). The draft tables are split by position, using `enemy_pick` /
  `ally_pick` labels like "Storm Spirit (2)", plus "Storm Spirit (any)" for all positions.
- **Draft tables start thin.** Guide matches build up at a few thousand a day, so
  position-specific rows appear over the first weeks; "(any)" rows fill in first.
  `counter_score` is shrunk toward 0 when there are few games. Until then,
  `rule_counters.csv` gives expert-rule counters (not learned from data) based on the
  enemy's roles in dotaconstants; non-spell roles count half for supports (pos 4-5).
- **Some talents may be missing** when STRATZ and dotaconstants use different talent IDs.
- **Weekly window.** STRATZ stats cover its latest week of ranked matches, so a new patch
  takes a few days to show fully.
- STRATZ allows one token on at most 2 IP addresses per 15 minutes; the workflow never
  runs twice at once.
- GitHub pauses scheduled workflows after 60 days with no repository activity. It emails a
  warning first; push any commit to `main` to reset the timer.

## For developers: run the pipeline locally

Players don't need this. Use the dashboard link (coming in Phase 5).

```bash
python -m unittest discover -s tests -v                    # offline tests, no token needed
STRATZ_TOKEN=token ONLY_HEROES=1,2 python extractor/run.py  # small live run (2 heroes)
```

No packages to install (Python 3.10+ standard library only).
The only secret is `STRATZ_TOKEN` (repo Settings > Secrets > Actions).
