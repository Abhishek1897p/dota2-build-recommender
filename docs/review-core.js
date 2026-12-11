// Match review analysis: pure functions, no page or network access, so tests can run them in Node.
// Inputs: a trimmed OpenDota match, the reviewed player's slot, the confirmed positions
// (slot -> 1..5), lookup tables T (see reviewTables) and an ability id -> name map.
// Uses esc, pct, signed, mmss and counterScores from shared.js.

// Positions (OpenDota's position_est is not used: it was wrong for whole teams in testing).
// The 3 richest players are cores, the 2 poorest supports. Cores: mid lane (lane_role 2) is pos 2,
// safe lane (1) pos 1, off lane (3) pos 3. Supports: safe lane pos 5, off lane pos 4.
// Anything left goes to the lowest free slot in its group.
function guessPositions(players) {
  const pos = {};
  for (const side of [true, false]) {
    const team = players.filter((p) => p.isRadiant === side).sort((a, b) => b.net_worth - a.net_worth);
    for (const [group, slots, byLane] of [[team.slice(0, 3), [1, 2, 3], { 2: 2, 1: 1, 3: 3 }], [team.slice(3), [4, 5], { 1: 5, 3: 4 }]]) {
      const free = new Set(slots);
      for (const p of group) { const x = byLane[p.lane_role]; if (x && free.has(x)) { pos[p.player_slot] = x; free.delete(x); } }
      for (const p of group) if (!pos[p.player_slot]) { const x = Math.min(...free); pos[p.player_slot] = x; free.delete(x); }
    }
  }
  return pos;
}

// The tables the review reads, built from per-hero files with rowsOf(table) (the page passes its own
// rowsOf; tests pass one over the frozen files), so both use exactly the same keys.
function reviewTables(rowsOf) {
  return {
    build: rowsOf('build'),
    itemRows: rowsOf('item'),
    finalRows: rowsOf('final'),   // end-of-game inventory: how often each item is still held
    skillOrder: firstBy(rowsOf('skill_order'), (r) => `${r.hero}|${r.pos}`),
    talents: index(rowsOf('talent'), (r) => `${r.hero}|${r.pos}`),
    rules: index(rowsOf('rule_counters'), (r) => r.enemy_pick),
    vsEnemy: index(rowsOf('item_vs_enemy'), (r) => `${r.hero}|${r.pos}|${r.enemy_pick}`),
    withAlly: index(rowsOf('item_with_ally'), (r) => `${r.hero}|${r.pos}|${r.ally_pick}`),
  };
}

// Ability id -> { key, name, talent } from dotaconstants' ability_ids.json and abilities.json.
// Names are the same dname text the extractor writes into the skill and talent tables.
function abilityNames(ids, ab) {
  const out = {};
  for (const [id, key] of Object.entries(ids || {})) out[id] = { key, name: (ab && ab[key] && ab[key].dname) || key, talent: key.startsWith('special_bonus') };
  return out;
}

const SOLD_COST = 1000;   // unparsed matches: items cheaper than this may have been sold, so they are not called skipped

// Returns { hero, pos, cards: [html], good: [{w, cat, text}], bad: [...] }.
// T also carries the name lookups: heroById, heroByNpc, itemByKey, itemById, itemCost, itemInto.
function analyseMatch(m, mySlot, P, T, abil) {
  const me = m.players.find((p) => p.player_slot === mySlot);
  const heroOf = (p) => T.heroById[p.hero_id] || 'Hero ' + p.hero_id;
  const hero = heroOf(me), pos = String(P[mySlot]);
  const slot = (p) => ({ hero: heroOf(p), pos: String(P[p.player_slot]) });
  const allies = m.players.filter((p) => p.isRadiant === me.isRadiant && p !== me).map(slot);
  const enemies = m.players.filter((p) => p.isRadiant !== me.isRadiant).map(slot);
  const b = T.build.find((r) => r.hero === hero && r.pos === pos);
  const usual = new Map(T.itemRows.filter((r) => r.hero === hero && r.pos === pos).map((r) => [r.item, r]));
  const cards = [];
  const won = me.win === 1 || (me.isRadiant === m.radiant_win);
  // Summary notes: each section adds what went well / what to improve, with a weight for ordering
  const good = [], bad = [];
  const note = (list, w, cat, text) => list.push({ w, cat, text });

  cards.push(`<div class="card"><h2>${esc(hero)} · pos ${pos} · ${won ? 'Win' : 'Loss'} in ${mmss(m.duration)}</h2>
    <p style="margin:0">${me.kills}/${me.deaths}/${me.assists} · ${me.gold_per_min} GPM · ${me.xp_per_min} XPM · ${me.last_hits} last hits</p>
    ${m.game_mode === 23 ? '<p class="muted" style="font-size:13px">Turbo match: this site\u2019s data is from normal matchmaking, so timings and farm will look very different.</p>' : ''}
    ${b ? '' : `<p class="muted" style="font-size:13px">No build data for ${esc(hero)} at pos ${pos} this week, so only the benchmarks below apply.</p>`}</div>`);

  // 1. Benchmarks: OpenDota's percentile against other games on this hero
  const bm = me.benchmarks || {};
  const tiles = [['gold_per_min', 'Gold per min'], ['xp_per_min', 'XP per min'], ['last_hits_per_min', 'Last hits per min'], ['hero_damage_per_min', 'Hero damage per min'], ['tower_damage', 'Tower damage']]
    .filter(([k]) => bm[k] && Number.isFinite(bm[k].pct)).map(([k, label]) => `<div><strong>${Math.round(bm[k].pct * 100)}%</strong>${label}<br><span class="muted">${Math.round(bm[k].raw).toLocaleString()} · better than ${Math.round(bm[k].pct * 100)}% of recent ${esc(hero)} games</span></div>`);
  const label = { gold_per_min: 'gold per min', xp_per_min: 'XP per min', last_hits_per_min: 'last hits', hero_damage_per_min: 'hero damage', tower_damage: 'tower damage' };
  for (const [k, l] of Object.entries(label)) {
    const v = bm[k]; if (!v || !Number.isFinite(v.pct)) continue;
    if (v.pct >= 0.7) note(good, v.pct, k === 'hero_damage_per_min' || k === 'tower_damage' ? 'Impact' : 'Farm', `${l}: better than ${Math.round(v.pct * 100)}% of recent ${esc(hero)} games by all players`);
    const farmStat = k !== 'hero_damage_per_min' && k !== 'tower_damage';
    if (v.pct < 0.3 && !(farmStat && +pos >= 4)) note(bad, 1 - v.pct, k === 'hero_damage_per_min' || k === 'tower_damage' ? 'Impact' : 'Farm', `${l}: only better than ${Math.round(v.pct * 100)}% of recent ${esc(hero)} games by all players`);
  }
  if (tiles.length) {
    const low = Object.entries(bm).filter(([k, v]) => k !== 'deaths_per_min' && Number.isFinite(v.pct) && v.pct < 0.3).map(([k]) => k.replace(/_/g, ' '));
    cards.push(`<div class="card"><h2>Farm and impact</h2><div class="rvbench">${tiles.join('')}</div>
      <p class="muted" style="font-size:13px;margin:10px 0 0">${low.length ? 'Weakest: ' + esc(low.join(', ')) + '. These are the first things to improve.' : 'No benchmark below the 30th percentile.'} Percentiles come from OpenDota: this player against recent games of this hero by all players, all ranks and all positions, not against their own past games.</p></div>`);
  }

  const dpm = me.deaths / Math.max(1, m.duration / 600);   // deaths per 10 min
  if (dpm <= 1) note(good, 0.5, 'Deaths', `only ${me.deaths} deaths`);
  if (dpm >= 3) note(bad, 0.7, 'Deaths', `${me.deaths} deaths in ${Math.round(m.duration / 60)} min`);

  // 2. Laning, deaths and map work (parsed matches only)
  if (me.lh_t) {
    const pts = [], at10 = (p, k) => (p[k] && p[k][10] != null ? p[k][10] : null);
    // Compare like with like, using the confirmed positions (not OpenDota's lane guess):
    // laneFoe = the enemy you farm against in lane (1 vs 3, 2 vs 2, 3 vs 1, 4 vs 5, 5 vs 4)
    // sameRole = the enemy playing your position (for gold over the game)
    const enemyAt = (x) => m.players.find((p) => p.isRadiant !== me.isRadiant && P[p.player_slot] === x && p.lh_t);
    const foe = enemyAt({ 1: 3, 2: 2, 3: 1, 4: 5, 5: 4 }[+pos]);
    const sameRole = enemyAt(+pos);
    const tag = (p) => `${esc(heroOf(p))} (enemy pos ${P[p.player_slot]})`;
    if (at10(me, 'lh_t') !== null && foe && +pos <= 3) {
      const d = at10(me, 'lh_t') - at10(foe, 'lh_t');
      if (d >= 8) note(good, 0.8, 'Laning', `${d} more last hits than your lane opponent ${tag(foe)} by 10 min`);
      if (d <= -8) note(bad, 0.8, 'Laning', `${-d} fewer last hits than your lane opponent ${tag(foe)} by 10 min`);
    }
    const nw = (p, t) => (p.gold_t && p.gold_t[t] != null ? p.gold_t[t] : null);
    if (sameRole && m.duration >= 1260 && nw(me, 20) !== null && nw(sameRole, 20) !== null) {
      const d = nw(me, 20) - nw(sameRole, 20), lim = +pos >= 4 ? 1000 : 2000;   // supports have less gold, so a smaller gap matters
      if (d >= lim) note(good, 0.6, 'Timing', `${d.toLocaleString()} more gold than ${tag(sameRole)} at 20 min`);
      if (d <= -lim) note(bad, 0.6, 'Timing', `${(-d).toLocaleString()} less gold than ${tag(sameRole)} at 20 min`);
    }
    if (at10(me, 'lh_t') !== null) pts.push(`Last hits / denies at 10 min: <b>${at10(me, 'lh_t')} / ${at10(me, 'dn_t') ?? 0}</b>${foe ? ` vs your lane opponent ${tag(foe)} ${at10(foe, 'lh_t')} / ${at10(foe, 'dn_t') ?? 0}` : ''}.`);
    if (sameRole && nw(me, 20) !== null && nw(sameRole, 20) !== null && m.duration >= 1260) pts.push(`Gold at 20 min: <b>${nw(me, 20).toLocaleString()}</b> vs ${tag(sameRole)} ${nw(sameRole, 20).toLocaleString()}.`);
    if (me.lane_efficiency_pct != null) pts.push(`Lane efficiency: <b>${me.lane_efficiency_pct}%</b> of the gold a perfect lane gives by 10 min${me.lane_efficiency_pct < 50 && +pos <= 3 ? ' — low for a core' : ''}.`);
    if (me.lane_efficiency_pct != null && +pos <= 3) {
      if (me.lane_efficiency_pct >= 75) note(good, 0.5, 'Laning', `lane efficiency ${me.lane_efficiency_pct}%`);
      if (me.lane_efficiency_pct < 50) note(bad, 0.7, 'Laning', `lane efficiency only ${me.lane_efficiency_pct}% — low for a core`);
    }
    if (me.teamfight_participation != null) {
      if (me.teamfight_participation >= 0.7) note(good, 0.6, 'Fights', `in ${pct(me.teamfight_participation, 0)} of your team's kills`);
      if (me.teamfight_participation < 0.45) note(bad, 0.6, 'Fights', `in only ${pct(me.teamfight_participation, 0)} of your team's kills`);
    }
    if (me.teamfight_participation != null) pts.push(`Fight participation: <b>${pct(me.teamfight_participation, 0)}</b> of your team's kills.`);
    const killers = Object.entries(me.killed_by || {}).sort((a, b) => b[1] - a[1]);
    if (killers.length) {
      const early = (me.deaths_log || []).filter((d) => d.time < 600).length;
      if (early >= 3) note(bad, 0.9, 'Laning', `${early} deaths before 10 min`);
      if (killers[0][1] >= 4) note(bad, 0.5, 'Deaths', `killed ${killers[0][1]} times by ${esc(T.heroByNpc[killers[0][0]] || killers[0][0])} — play around that hero`);
      pts.push(`Deaths: <b>${me.deaths}</b>${early ? ` (${early} before 10 min)` : ''}. Killed most by ${killers.slice(0, 2).map(([k, n]) => `${esc(T.heroByNpc[k] || k.replace('npc_dota_', ''))} ×${n}`).join(', ')}.`);
    }
    const perTen = (me.obs_placed || 0) / Math.max(1, m.duration / 600);
    if (+pos >= 4 && perTen >= 3) note(good, 0.6, 'Vision', `${me.obs_placed} observer wards placed`);
    if (+pos >= 4 && perTen < 1.5) note(bad, 0.7, 'Vision', `only ${me.obs_placed || 0} observer wards in ${Math.round(m.duration / 60)} min`);
    if (+pos >= 4) pts.push(`Wards: <b>${me.obs_placed || 0}</b> observers, <b>${me.sen_placed || 0}</b> sentries · ${me.camps_stacked || 0} camps stacked.`);
    if (me.buyback_count) pts.push(`Buybacks used: ${me.buyback_count}.`);
    cards.push(`<div class="card"><h2>Laning and fights</h2>${pts.map((p) => `<div class="rvpoint">${p}</div>`).join('')}</div>`);
  } else {
    // Unparsed: say why the card is missing instead of leaving it out silently
    cards.push(`<div class="card"><h2>Laning and fights</h2><p class="muted" style="margin:0;font-size:13px">Needs a parsed replay (last hits at 10 min, deaths, wards). OpenDota has not parsed match ${m.match_id} yet; a parse was requested. Parsing usually takes 5–10 minutes, longer at busy times.</p>
      <p style="margin:10px 0 0"><button class="chip" data-recheck="${m.match_id}" aria-pressed="true">Check again</button></p></div>`);
  }

  // 3. Items: timings against the usual minute, missing core items, draft counters not bought
  if (b) {
    const pts = [];
    const bought = new Map();
    if (me.purchase_log) for (const e of me.purchase_log) { const n = T.itemByKey[e.key]; if (n && !bought.has(n)) bought.set(n, e.time); }
    else for (const k of ['item_0', 'item_1', 'item_2', 'item_3', 'item_4', 'item_5', 'backpack_0', 'backpack_1', 'backpack_2']) { const n = T.itemById[me[k]]; if (n) bought.set(n, null); }
    // Bought = in the purchase log, or (unparsed) in the final items. An item later built into a bigger one
    // (Maelstrom -> Mjollnir, Magic Wand -> Holy Locket) counts as bought.
    const into = T.itemInto || {};
    const upgradeOf = (n, seen = new Set()) => {   // the owned item n was built into, or null
      for (const u of into[n] || []) {
        if (seen.has(u)) continue;
        seen.add(u);
        if (bought.has(u)) return u;
        const deeper = upgradeOf(u, seen);
        if (deeper) return deeper;
      }
      return null;
    };
    const has = (n) => bought.has(n) || !!upgradeOf(n);
    // Without a parsed replay only the final items are known, and cheap items (Wand, Bracer, Null) are often sold
    const maybeSold = (n) => !me.purchase_log && (T.itemCost[n] || 0) < SOLD_COST;
    const onTime = [];
    const core = (b.core_items || '').split(' > ').map((s) => s.replace(/ \(\d+m\)$/, '')).filter((n) => usual.has(n));
    for (const n of core) {
      const u = usual.get(n);
      // Other boots fill the boots slot: compare their timing to the usual boots minute instead of calling it skipped
      const alt = isBoots(n) && !bought.has(n) ? [...bought.keys()].find(isBoots) : null;
      if (alt) pts.push(`<b>${esc(alt)}</b> instead of ${esc(n)} (the usual boots for pos ${pos}, ${pct(+u.pick_rate, 0)} of games).`);
      const t = alt ? bought.get(alt) : bought.get(n);
      if (alt) { if (t !== null && t / 60 > +u.avg_minute + 3) pts.push(`<b>${esc(alt)}</b>: at ${mmss(t)}, ${Math.round(t / 60 - u.avg_minute)} min after the usual boots minute (${Math.round(u.avg_minute)} min).`); continue; }
      if (!bought.has(n) && (has(n) || maybeSold(n))) {
        if (upgradeOf(n)) pts.push(`<b>${esc(n)}</b>: built into ${esc(upgradeOf(n))}.`);
        continue;
      }
      if (!bought.has(n)) { if (+u.pick_rate >= 0.3 && m.duration / 60 > +u.avg_minute + 5) note(bad, 0.5, 'Items', `skipped ${esc(n)} (bought in ${pct(+u.pick_rate, 0)} of pos ${pos} games)`); }
      else if (t !== null && t / 60 > +u.avg_minute + 3) note(bad, Math.min(1, (t / 60 - u.avg_minute) / 10) * ((T.itemCost[n] || 0) >= 1500 ? 1 : 0.4), 'Timing', `${esc(n)} at ${mmss(t)}, ${Math.round(t / 60 - u.avg_minute)} min after the pos ${pos} average (${Math.round(u.avg_minute)} min)`);
      else if (t !== null && t / 60 <= +u.avg_minute + 1) onTime.push(n);   // 1-3 min after the average: neither good nor bad
      if (!bought.has(n)) { if (+u.pick_rate >= 0.3 && m.duration / 60 > +u.avg_minute + 5) pts.push(`<b>${esc(n)}</b>: not bought. Usual for pos ${pos} at ${Math.round(u.avg_minute)} min (bought in ${pct(+u.pick_rate, 0)} of games).`); }
      else if (t !== null && t / 60 > +u.avg_minute + 3) pts.push(`<b>${esc(n)}</b>: at ${mmss(t)}, ${Math.round(t / 60 - u.avg_minute)} min after the pos ${pos} average (${Math.round(u.avg_minute)} min).`);
      else if (t !== null && t / 60 > +u.avg_minute + 1) pts.push(`<b>${esc(n)}</b>: at ${mmss(t)}, a little after the pos ${pos} average (${Math.round(u.avg_minute)} min).`);
      else if (t !== null) pts.push(`<b>${esc(n)}</b>: at ${mmss(t)}, at or before the pos ${pos} average (${Math.round(u.avg_minute)} min). Good.`);
    }
    if (onTime.length) note(good, 0.4 + 0.1 * onTime.length, 'Timing', `within 1 min of the pos ${pos} average or earlier: ${onTime.map(esc).join(', ')}`);
    const odd = [...bought.keys()].filter((n) => usual.has(n) && +usual.get(n).lift < -0.02 && (T.itemCost[n] || 0) >= 2000);
    for (const n of odd) pts.push(`<b>${esc(n)}</b>: wins ${signed(+usual.get(n).lift)} less than usual for ${esc(hero)} pos ${pos}. Check if this game needed it.`);
    const counters = counterScores(hero, pos, allies, enemies, b, T).slice(0, 3);
    const missed = counters.filter(([it]) => !has(it));
    const hit = counters.filter(([it]) => has(it));
    if (hit.length) note(good, 0.5, 'Items', `bought suggested counters: ${hit.map(([it]) => esc(it)).join(', ')}`);
    if (missed.length) note(bad, 0.5 + 0.1 * missed.length, 'Items', `skipped suggested counters for this draft: ${missed.map(([it]) => esc(it)).join(', ')}`);
    if (hit.length) pts.push(`Suggested counters you bought: ${hit.map(([it]) => '<b>' + esc(it) + '</b>').join(', ')}.`);
    for (const [it, s] of missed) {
      const why = [...s.why].map(([r, hs]) => `${r} (${[...hs].join(', ')})`).join('; ');
      pts.push(`<b>${esc(it)}</b>: a suggested counter for this draft you did not buy${why ? ' — ' + esc(why) : ''}.`);
    }
    cards.push(`<div class="card"><h2>Items</h2>${pts.map((p) => `<div class="rvpoint">${p}</div>`).join('') || '<p class="muted">Nothing to flag.</p>'}
      ${me.purchase_log ? '' : '<p class="muted" style="font-size:13px;margin:8px 0 0">Not parsed: timings unknown, only final items are compared.</p>'}</div>`);
  }

  // 4. Skills and talents (parsed matches only)
  if (b && me.ability_upgrades_arr) {
    const ab = abil || {}; const pts = [];
    const ups = me.ability_upgrades_arr.map((id) => ab[id] || { name: 'Ability ' + id, talent: false });
    const order = ups.filter((u) => !u.talent).slice(0, 10).map((u) => u.name);
    const so = T.skillOrder.get(`${hero}|${pos}`);
    if (so) {
      const want = so.order.split(' > ');
      const same = order.filter((n, i) => want[i] === n).length;
      if (same >= 8) note(good, 0.3, 'Skills', `skill order ${same}/10 like winning players`);
      if (same <= 4) note(bad, 0.4, 'Skills', `skill order only ${same}/10 like winning players`);
      pts.push(`First 10 levels: ${same}/10 match the most common order in won games.<br><span class="muted">Yours: ${esc(order.join(' › '))}<br>Usual: ${esc(want.join(' › '))}</span>`);
    } else if (b.skill_priority) {
      // No full order for this position: compare which ability was maxed first
      const n = {}, first = order.concat(ups.filter((u) => !u.talent).slice(10).map((u) => u.name)).find((x) => (n[x] = (n[x] || 0) + 1) === 4);
      const usualFirst = b.skill_priority.split(' > ')[0].replace(/ \(max \d+\)$/, '');
      pts.push(first === usualFirst ? `You maxed <b>${esc(first)}</b> first, like most players. Good.` : `You maxed <b>${esc(first || '–')}</b> first. Most players max <b>${esc(usualFirst)}</b> first.<br><span class="muted">Your first 10: ${esc(order.join(' › '))}</span>`);
    }
    const tal = T.talents.get(`${hero}|${pos}`) || [];
    const picked = new Set(ups.filter((u) => u.talent).map((u) => u.name));
    for (const tier of [...new Set(tal.map((t) => t.tier))].sort((x, y) => x - y)) {
      const opts = tal.filter((t) => t.tier === tier);
      const mine = opts.find((o) => picked.has(o.talent));
      const best = opts.reduce((x, y) => (+y.win_rate > +x.win_rate ? y : x));
      const noStats = opts.some((o) => !(+o.games > 0));   // a new talent STRATZ has no stats for: nothing to compare
      if (!mine) pts.push(`Level ${tier}: no talent taken, or it did not match this week’s data.`);
      else if (noStats) pts.push(`Level ${tier}: <b>${esc(mine.talent)}</b> — no comparison, STRATZ has no stats yet for ${opts.length > 1 ? 'one option' : 'the other option'} (new talent this patch).`);
      else if (mine === best || opts.length < 2 || +best.win_rate - +mine.win_rate < 0.01) pts.push(`Level ${tier}: <b>${esc(mine.talent)}</b> — fine, no option wins clearly more.`);
      else { note(bad, Math.min(0.6, (+best.win_rate - +mine.win_rate) * 10), 'Talents', `level ${tier}: ${esc(best.talent)} wins ${signed(+best.win_rate - +mine.win_rate)} more than your pick`); pts.push(`Level ${tier}: you took <b>${esc(mine.talent)}</b> (wins ${pct(+mine.win_rate)}). <b>${esc(best.talent)}</b> wins ${signed(+best.win_rate - +mine.win_rate)} more.`); }
    }
    cards.push(`<div class="card"><h2>Skills and talents</h2>${pts.map((p) => `<div class="rvpoint">${p}</div>`).join('')}</div>`);
  }

  // Every point that applies, most important first (no cap)
  const list = (xs, empty) => xs.sort((x, y) => y.w - x.w).map((x) => `<div class="rvpoint"><b>${x.cat}</b> — ${x.text}</div>`).join('') || `<p class="muted" style="font-size:13px">${empty}</p>`;
  cards.splice(1, 0, `<div class="card"><h2>Summary</h2><div class="rvteams">
    <div><b class="up">What went well${good.length ? ` (${good.length})` : ''}</b>${list(good, 'Nothing stood out.')}</div>
    <div><b class="down">What to improve${bad.length ? ` (${bad.length})` : ''}</b>${list(bad, 'Nothing big to fix.')}</div></div>
    ${me.lh_t ? '' : '<p class="muted" style="font-size:12px;margin:8px 0 0">Laning, fights and timing points need a parsed replay.</p>'}</div>`);
  cards.push('<p class="muted" style="font-size:12px;margin:0">Comparisons use this site’s current data for all ranks. A different patch or rank can explain some differences.</p>');
  return { hero, pos, cards, good, bad };
}

if (typeof module !== 'undefined') module.exports = { guessPositions, reviewTables, abilityNames, analyseMatch };
