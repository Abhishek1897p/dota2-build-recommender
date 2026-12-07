# Looker Studio setup (Phase 4)

Builds the public dashboard from the Google Sheet `dota2-data`. About 60–90 minutes.

## 1. Update the Google Sheet tabs (10 min)

The tables changed when the pipeline moved to STRATZ hero stats. Make the tabs match:

| Tab | Cell A1 |
|---|---|
| `build` (new) | `=IMPORTDATA("https://raw.githubusercontent.com/Abhishek1897p/dota2-build-recommender/data/out/build.csv")` |
| `hero_pos` | same pattern, `hero_pos.csv` |
| `item` | `item.csv` |
| `skill` | `skill.csv` |
| `talent` (new) | `talent.csv` |
| `matchup` | `matchup.csv` |
| `ally` | `ally.csv` |

Delete the `item_vs_enemy` tab (that table no longer exists).

## 2. Add the data sources (10 min)

1. lookerstudio.google.com → **Create → Report** → **Google Sheets** → `dota2-data`.
2. Add one data source per tab: `build`, `item`, `skill`, `talent`, `matchup`, `ally`
   (Resource → Manage added data sources → Add).
3. In each source, check that `games`, `win_rate`, `lift`, `pick_rate`, `avg_minute`,
   `pos` are **Number**, and set `win_rate`, `lift`, `pick_rate` to **Percent**.

4. **Make the shared fields filter together.** A control filters other data sources
   only when the field has the same internal *field ID*, not just the same name.
   Go to **Resource → Manage field names and IDs**, and for every data source set:
   - `hero` → New ID `hero`
   - `pos` → New ID `pos` (skip `matchup` and `ally`, which have no `pos`)

   `enemy_hero` only exists in `matchup` and `ally_hero` only in `ally`, so those
   dropdowns can't filter the wrong table.

## 3. Controls (top of the page, 10 min)

| Control | Type | Data source / field | Settings |
|---|---|---|---|
| Your hero | Drop-down list | `build` / `hero` | single select, **search box on**, default: Anti-Mage |
| Your position | Drop-down list | `build` / `pos` | single select, default: 1 |
| Enemy heroes | Drop-down list | `matchup` / `enemy_hero` | multi-select, search on |
| Teammates | Drop-down list | `ally` / `ally_hero` | multi-select, search on |

Matchups are not split by position (STRATZ only offers hero-vs-hero overall), so enemy
and teammate positions don't change the numbers; the hero picks do.

## 4. Charts (30–45 min)

1. **Scorecards** (`build`): `games`, `win_rate`, `position_share`.
2. **Recommended build** (`build`, table, 1 row): `core_items`, `skill_priority`,
   `talents`, `best_early_item`. Turn on text wrapping.
3. **Items** (`item`, table): `item`, `avg_minute`, `pick_rate`, `win_rate`, `lift`.
   Sort by `avg_minute` ascending. Conditional format on `lift`: green > 0, red < 0.
4. **Skill order** (`skill`, table): `priority`, `ability`, `first_level`, `max_level`.
   Sort by `priority`.
5. **Talents** (`talent`, table): `tier`, `talent`, `pick_rate_in_tier`, `win_rate`.
   Sort by `tier`, then `pick_rate_in_tier` descending.
6. **Against the enemy picks** (`matchup`, table): `enemy_hero`, `games`, `win_rate`, `lift`.
   Add a scorecard `SUM(lift)` titled "Draft advantage vs enemies".
7. **With your teammates** (`ally`, table): `ally_hero`, `games`, `win_rate`, `lift`,
   plus a `SUM(lift)` scorecard.

## 5. Footer and publish (10 min)

1. Text box: "Stats Powered by STRATZ · Updated every 6 hours · Not affiliated with Valve".
   (STRATZ asks default-token users for a "Powered by STRATZ" notice.)
2. Data freshness: each data source → **Edit → Data freshness → 1 hour**.
3. **Share → Manage access → Anyone on the internet can view**. Copy the link.
4. Put the link in the repo README under "For developers" ("Players don't need this...").

## Reading the numbers

- `lift` = smoothed win rate minus the hero's average. +0.02 means 2 points better.
- Items bought late (30+ min) show inflated win rates: long games that reach those
  items are often already won. Use `pick_rate` and `avg_minute` for the build order.

## If a chart ignores a control

The field IDs don't match. Repeat step 2.4 for that chart's data source
(Google's guide: "Use controls across data sources" in the Looker Studio help).
