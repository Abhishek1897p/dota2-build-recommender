# Looker Studio setup (Phase 4)

Builds the public dashboard from the Google Sheet `dota2-data`. About 60–90 minutes.

## 1. Update the Google Sheet tabs (10 min)

The tables changed when the pipeline moved to STRATZ hero stats. Make the tabs match:

| Tab | Cell A1 |
|---|---|
| `build` | `=IMPORTDATA("https://raw.githubusercontent.com/Abhishek1897p/dota2-build-recommender/data/out/build.csv")` |
| `hero_pos` | same pattern, `hero_pos.csv` |
| `item` | `item.csv` |
| `skill` | `skill.csv` |
| `talent` | `talent.csv` |
| `matchup` | `matchup_1..4.csv`, stacked: `=QUERY({IMPORTDATA("https://raw.githubusercontent.com/Abhishek1897p/dota2-build-recommender/data/out/matchup_1.csv");IMPORTDATA("https://raw.githubusercontent.com/Abhishek1897p/dota2-build-recommender/data/out/matchup_2.csv");IMPORTDATA("https://raw.githubusercontent.com/Abhishek1897p/dota2-build-recommender/data/out/matchup_3.csv");IMPORTDATA("https://raw.githubusercontent.com/Abhishek1897p/dota2-build-recommender/data/out/matchup_4.csv")},"select * where Col1 <> 'hero'",1)` |
| `ally` | `ally_1..4.csv`, stacked: `=QUERY({IMPORTDATA("https://raw.githubusercontent.com/Abhishek1897p/dota2-build-recommender/data/out/ally_1.csv");IMPORTDATA("https://raw.githubusercontent.com/Abhishek1897p/dota2-build-recommender/data/out/ally_2.csv");IMPORTDATA("https://raw.githubusercontent.com/Abhishek1897p/dota2-build-recommender/data/out/ally_3.csv");IMPORTDATA("https://raw.githubusercontent.com/Abhishek1897p/dota2-build-recommender/data/out/ally_4.csv")},"select * where Col1 <> 'hero'",1)` |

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
3. **Items** (`item`, table): `category`, `item`, `avg_minute`, `pick_rate`, `win_rate`,
   `lift`, `confidence`. Sort by `avg_minute` ascending. Conditional format on `lift`:
   green > 0, red < 0. Optional: a drop-down control on `category` (Core / Situational / Luxury).
4. **Skill order** (`skill`, table): `priority`, `ability`, `first_level`, `max_level`.
   Sort by `priority`.
5. **Talents** (`talent`, table): `tier`, `talent`, `pick_rate_in_tier`, `win_rate`.
   Sort by `tier`, then `pick_rate_in_tier` descending.
6. **Against the enemy picks** (`matchup`, table): `enemy_hero`, `games`, `win_rate`, `lift`, `confidence`.
7. **With your teammates** (`ally`, table): `ally_hero`, `games`, `win_rate`, `lift`, `confidence`.

## 4b. Draft win chance (20 min)

One number: "your hero's estimated win chance with these teammates against these enemies".

How it works: each matchup row has `log_odds_delta`, how much that enemy (or teammate)
shifts your hero's odds. Odds add up on the log scale, so the dashboard adds the shifts
for the selected heroes to your hero's starting point (`base_log_odds` for that position)
and turns the total back into a percentage.

1. **Starting point:** scorecard on `build`, metric `base_log_odds` with aggregation **Max**.
2. **Enemy effect:** scorecard on `matchup`. Add metric → **Add field**, name `enemy_effect`:
   `CASE WHEN COUNT(enemy_hero) > 5 THEN 0 ELSE SUM(log_odds_delta) END`
   (The CASE makes it 0 until enemies are picked, instead of adding up all 126.)
3. **Teammate effect:** scorecard on `ally`, field `ally_effect`:
   `CASE WHEN COUNT(ally_hero) > 4 THEN 0 ELSE SUM(log_odds_delta) END`
4. Select all three scorecards (Ctrl+click), right-click → **Blend data**.
   Looker makes one blended scorecard; the page controls still filter each part first.
5. In the blended scorecard, Add metric → **Add field**, name `Draft win chance`, type Percent:
   `1 / (1 + POWER(2.718281828, -(MAX(base_log_odds) + enemy_effect + ally_effect)))`
   Then delete the three helper scorecards from the page (the blend keeps working).
6. Add a small text under it: "Estimate. Assumes matchups add up independently, so very
   one-sided drafts look more extreme than they are."

Check: with no enemies or teammates picked, the draft win chance equals the hero's
`win_rate` at that position.

## 5. Footer and publish (10 min)

1. Text box: "Stats Powered by STRATZ · Updated every 6 hours · Not affiliated with Valve".
   (STRATZ asks default-token users for a "Powered by STRATZ" notice.)
2. Data freshness: each data source → **Edit → Data freshness → 1 hour**.
3. **Share → Manage access → Anyone on the internet can view**. Copy the link.
4. Put the link in the repo README under "For developers" ("Players don't need this...").

## Reading the numbers

- `lift` = smoothed win rate minus the hero's average. +0.02 means 2 points better.
- `confidence`: High = the true win rate is within about ±2 points (95% Wilson interval),
  Medium = within ±4, Low = wider. Treat Low rows as hints, not facts.
- `category`: Core = bought in 40%+ of games; Luxury = usually after minute 30;
  Situational = everything else (bought sometimes, before minute 30).
- Items bought late (30+ min) show inflated win rates: long games that reach those
  items are often already won. Use `pick_rate` and `avg_minute` for the build order.

## If a chart ignores a control

The field IDs don't match. Repeat step 2.4 for that chart's data source
(Google's guide: "Use controls across data sources" in the Looker Studio help).
