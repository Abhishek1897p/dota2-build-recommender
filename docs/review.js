// Post-match review: fetch a finished match from OpenDota, let the user pick themselves and
// confirm everyone's position, then compare their build with this site's data for that draft.
// Uses helpers from index.html: $, esc, pct, signed, json, H, slugOf, parseCSV, rebuild, D, counterScores.
(() => {
  const OD = 'https://api.opendota.com/api/';
  const rv = { match: null, me: null, pos: {}, abil: null, matches: new Map() };   // matches: id -> { m, pos } for every loaded match

  // View switch: "Draft builds" / "Match review"
  function show(view) {
    $('buildView').hidden = view !== 'build';
    $('reviewView').hidden = view !== 'review';
    document.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.view === view));
  }
  document.addEventListener('click', (ev) => { const b = ev.target.closest('[data-view]'); if (b) show(b.dataset.view); });

  const msg = (t) => { $('rvMsg').textContent = t; };
  const mmss = (s) => `${s < 0 ? '-' : ''}${Math.floor(Math.abs(s) / 60)}:${String(Math.abs(s) % 60).padStart(2, '0')}`;

  $('rvForm').addEventListener('submit', (ev) => { ev.preventDefault(); load($('rvId').value); });

  // Load up to 10 matches at once (each is one OpenDota request from this browser), then show a match picker.
  async function load(raw) {
    const ids = [...new Set(String(raw).match(/\d{6,}/g) || [])].slice(0, 10);
    $('rvPlayers').innerHTML = ''; $('rvResult').innerHTML = ''; $('rvMatches').innerHTML = '';
    if (!ids.length) return msg('That does not look like a match ID. It is the long number on the match page.');
    if (!D.heroById) return msg('Still loading hero data. Try again in a moment.');
    msg(`Loading ${ids.length} match${ids.length > 1 ? 'es' : ''} from OpenDota…`);
    const notes = [];
    await Promise.all(ids.filter((id) => !rv.matches.has(id) || rv.matches.get(id).unparsed).map(async (id) => {
      const r = await fetch(OD + 'matches/' + id).catch(() => null);
      if (!r || r.status === 429) return notes.push(`${id}: OpenDota is busy, try again in a minute.`);
      const m = r.ok ? await r.json() : null;
      if (!m || !m.players || m.players.length !== 10) return notes.push(`${id}: no data (wrong ID, private or too new).`);
      if (!m.duration || m.players.some((p) => !p.hero_id)) return notes.push(`${id}: OpenDota does not have the full details yet. Try again shortly.`);
      if (!m.players[0].purchase_log) notes.push(`${id}: not parsed yet, so only final items and totals. ` + await requestParse(id));
      rv.matches.set(id, { m, pos: guessPositions(m.players), unparsed: !m.players[0].purchase_log });
    }));
    const ok = ids.filter((id) => rv.matches.has(id));
    history.replaceState(null, '', '#m=' + ok.join(','));
    msg(notes.join(' '));
    if (!ok.length) return;
    renderMatches(ok);
    select(ok[0]);
  }

  // One chip per loaded match: date, result and score, so the user can switch between them.
  function renderMatches(ids) {
    if (ids.length < 2) return;
    $('rvMatches').innerHTML = `<div class="card"><h2>Matches</h2><div class="rvmatch">${ids.map((id) => {
      const m = rv.matches.get(id).m;
      return `<button class="chip" data-match="${id}" aria-pressed="false">${id}<br><span class="muted">${new Date(m.start_time * 1000).toLocaleDateString()} · ${m.radiant_win ? 'Radiant' : 'Dire'} won ${m.radiant_score}–${m.dire_score} · ${mmss(m.duration)}</span></button>`;
    }).join('')}</div></div>`;
  }
  function select(id) {
    const x = rv.matches.get(id);
    rv.match = x.m; rv.pos = x.pos; rv.me = null;     // positions stay per match, so fixes survive switching
    document.querySelectorAll('[data-match]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.match === id));
    $('rvResult').innerHTML = '';
    renderPlayers();
  }
  document.addEventListener('click', (ev) => { const b = ev.target.closest('[data-match]'); if (b) select(b.dataset.match); });
  // "Check again" on an unparsed match: reload every pasted ID (unparsed ones are fetched again), then reopen that match and player
  document.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-recheck]'); if (!b) return;
    const id = b.dataset.recheck, me = rv.me;
    await load($('rvId').value || id);
    if (rv.matches.has(id)) { select(id); if (me !== null) { rv.me = me; renderPlayers(); analyse(); } }
  });

  // Ask OpenDota to parse the replay; it takes a few minutes.
  async function requestParse(id) {
    const r = await fetch(OD + 'request/' + id, { method: 'POST' }).catch(() => null);
    return r && r.ok
      ? 'A replay parse was requested; press Review again in 5–10 minutes for timings, skills and talents.'
      : 'A replay parse could not be requested right now.';
  }

  // Positions (OpenDota's position_est is not used: it was wrong for whole teams in testing).
  // The 3 richest players are cores, the 2 poorest supports. Cores: mid lane (lane_role 2) is pos 2,
  // safe lane (1) pos 1, off lane (3) pos 3. Supports: safe lane pos 5, off lane pos 4.
  // Anything left goes to the free slot in net-worth order (richer = lower number).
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

  const heroOf = (p) => D.heroById[p.hero_id] || 'Hero ' + p.hero_id;

  function renderPlayers() {
    const m = rv.match;
    const team = (side) => m.players.filter((p) => p.isRadiant === side).map((p) => `<div class="rvrow${rv.me === p.player_slot ? ' on' : ''}">
      <button class="chip" data-rv="${p.player_slot}" aria-pressed="${rv.me === p.player_slot}" aria-label="Review ${esc(heroOf(p))}">Review</button>
      <img src="${esc(heroImg(heroOf(p)))}" alt="">
      <div class="nm">${esc(heroOf(p))}<small>${esc(p.personaname || 'Anonymous')} · ${p.kills}/${p.deaths}/${p.assists} · ${(p.net_worth || 0).toLocaleString()} NW</small></div>
      <select data-slot="${p.player_slot}" aria-label="Position of ${esc(heroOf(p))}">${[1, 2, 3, 4, 5].map((x) => `<option ${rv.pos[p.player_slot] === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div>`).join('');
    $('rvPlayers').innerHTML = `<div class="card"><h2>Pick a player to review</h2>
      <p class="muted" style="margin:-6px 0 8px;font-size:13px">Any of the 10 players. Fix any position that looks wrong first; positions are a guess from lanes and net worth.</p>
      <div class="rvteams"><div><b>Radiant${m.radiant_win ? ' · won' : ''}</b>${team(true)}</div><div><b>Dire${m.radiant_win ? '' : ' · won'}</b>${team(false)}</div></div>
      </div>`;
  }

  // A position change re-runs the open review; "Review" on any row reviews that player.
  document.addEventListener('change', (ev) => {
    if (!ev.target.dataset || !ev.target.dataset.slot) return;
    rv.pos[ev.target.dataset.slot] = +ev.target.value;
    if (rv.me !== null) analyse();
  });
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-rv]');
    if (!b) return;
    rv.me = +b.dataset.rv;
    document.querySelectorAll('[data-rv]').forEach((x) => { x.setAttribute('aria-pressed', x === b); x.closest('.rvrow').classList.toggle('on', x === b); });
    analyse().then(() => $('rvResult').scrollIntoView({ behavior: 'smooth', block: 'start' }));
  });

  // Load this site's per-hero files for all 10 heroes (all ranks).
  async function loadHeroes(names) {
    await Promise.all(names.filter((n) => !H.has(n + '|')).map(async (n) => {
      const j = await json(DATA + 'hero/' + slugOf(n) + '.json') || {};
      const t = {}; for (const [k, v] of Object.entries(j)) t[k] = parseCSV(v);
      H.set(n + '|', t);
    }));
    rebuild();
  }

  // Ability id -> name, only fetched when a parsed match needs skills and talents.
  async function abilities() {
    if (rv.abil) return rv.abil;
    const [ids, ab] = await Promise.all([json(CONST + 'ability_ids.json'), json(CONST + 'abilities.json')]);
    rv.abil = {};
    for (const [id, key] of Object.entries(ids || {})) rv.abil[id] = { key, name: (ab && ab[key] && ab[key].dname) || key, talent: key.startsWith('special_bonus') };
    return rv.abil;
  }

  async function analyse() {
    const m = rv.match, me = m.players.find((p) => p.player_slot === rv.me);
    const hero = heroOf(me), pos = String(rv.pos[rv.me]);
    const slot = (p) => ({ hero: heroOf(p), pos: String(rv.pos[p.player_slot]) });
    const allies = m.players.filter((p) => p.isRadiant === me.isRadiant && p !== me).map(slot);
    const enemies = m.players.filter((p) => p.isRadiant !== me.isRadiant).map(slot);
    $('rvResult').innerHTML = '<p class="muted">Comparing with this week’s data…</p>';
    await loadHeroes(m.players.map(heroOf));
    const b = D.build.find((r) => r.hero === hero && r.pos === pos);
    const usual = new Map(rowsOf('item').filter((r) => r.hero === hero && r.pos === pos).map((r) => [r.item, r]));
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
      .filter(([k]) => bm[k] && Number.isFinite(bm[k].pct)).map(([k, label]) => `<div><strong>${Math.round(bm[k].pct * 100)}%</strong>${label}<br><span class="muted">${Math.round(bm[k].raw).toLocaleString()} · better than ${Math.round(bm[k].pct * 100)}% of ${esc(hero)} games</span></div>`);
    const label = { gold_per_min: 'gold per min', xp_per_min: 'XP per min', last_hits_per_min: 'last hits', hero_damage_per_min: 'hero damage', tower_damage: 'tower damage' };
    for (const [k, l] of Object.entries(label)) {
      const v = bm[k]; if (!v || !Number.isFinite(v.pct)) continue;
      if (v.pct >= 0.7) note(good, v.pct, k === 'hero_damage_per_min' || k === 'tower_damage' ? 'Impact' : 'Farm', `${l}: better than ${Math.round(v.pct * 100)}% of ${esc(hero)} games`);
      const farmStat = k !== 'hero_damage_per_min' && k !== 'tower_damage';
      if (v.pct < 0.3 && !(farmStat && +pos >= 4)) note(bad, 1 - v.pct, k === 'hero_damage_per_min' || k === 'tower_damage' ? 'Impact' : 'Farm', `${l}: only better than ${Math.round(v.pct * 100)}% of ${esc(hero)} games`);
    }
    if (tiles.length) {
      const low = Object.entries(bm).filter(([k, v]) => k !== 'deaths_per_min' && Number.isFinite(v.pct) && v.pct < 0.3).map(([k]) => k.replace(/_/g, ' '));
      cards.push(`<div class="card"><h2>Farm and impact</h2><div class="rvbench">${tiles.join('')}</div>
        <p class="muted" style="font-size:13px;margin:10px 0 0">${low.length ? 'Weakest: ' + esc(low.join(', ')) + '. These are the first things to improve.' : 'No benchmark below the 30th percentile.'} Percentiles come from OpenDota and include every position.</p></div>`);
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
      const enemyAt = (x) => m.players.find((p) => p.isRadiant !== me.isRadiant && rv.pos[p.player_slot] === x && p.lh_t);
      const foe = enemyAt({ 1: 3, 2: 2, 3: 1, 4: 5, 5: 4 }[+pos]);
      const sameRole = enemyAt(+pos);
      const tag = (p) => `${esc(heroOf(p))} (enemy pos ${rv.pos[p.player_slot]})`;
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
        if (killers[0][1] >= 4) note(bad, 0.5, 'Deaths', `killed ${killers[0][1]} times by ${esc(D.heroByNpc[killers[0][0]] || killers[0][0])} — play around that hero`);
        pts.push(`Deaths: <b>${me.deaths}</b>${early ? ` (${early} before 10 min)` : ''}. Killed most by ${killers.slice(0, 2).map(([k, n]) => `${esc(D.heroByNpc[k] || k.replace('npc_dota_', ''))} ×${n}`).join(', ')}.`);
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
      if (me.purchase_log) for (const e of me.purchase_log) { const n = D.itemByKey[e.key]; if (n && !bought.has(n)) bought.set(n, e.time); }
      else for (const k of ['item_0', 'item_1', 'item_2', 'item_3', 'item_4', 'item_5', 'backpack_0', 'backpack_1', 'backpack_2']) { const n = D.itemById[me[k]]; if (n) bought.set(n, null); }
      const onTime = [];
      const core = (b.core_items || '').split(' > ').map((s) => s.replace(/ \(\d+m\)$/, '')).filter((n) => usual.has(n));
      for (const n of core) {
        const u = usual.get(n), t = bought.get(n);
        if (!bought.has(n)) { if (+u.pick_rate >= 0.3 && m.duration / 60 > +u.avg_minute + 5) note(bad, 0.5, 'Items', `skipped ${esc(n)} (bought in ${pct(+u.pick_rate, 0)} of pos ${pos} games)`); }
        else if (t !== null && t / 60 > +u.avg_minute + 3) note(bad, Math.min(1, (t / 60 - u.avg_minute) / 10) * ((D.itemCost[n] || 0) >= 1500 ? 1 : 0.4), 'Timing', `${esc(n)} at ${mmss(t)}, ${Math.round(t / 60 - u.avg_minute)} min after the pos ${pos} average (${Math.round(u.avg_minute)} min)`);
        else if (t !== null) onTime.push(n);
        if (!bought.has(n)) { if (+u.pick_rate >= 0.3 && m.duration / 60 > +u.avg_minute + 5) pts.push(`<b>${esc(n)}</b>: not bought. Usual for pos ${pos} at ${Math.round(u.avg_minute)} min (bought in ${pct(+u.pick_rate, 0)} of games).`); }
        else if (t !== null && t / 60 > +u.avg_minute + 3) pts.push(`<b>${esc(n)}</b>: ${Math.round(t / 60 - u.avg_minute)} min late (yours ${mmss(t)}, usual ${Math.round(u.avg_minute)}:00).`);
        else if (t !== null) pts.push(`<b>${esc(n)}</b>: on time or early (${mmss(t)}, usual ${Math.round(u.avg_minute)}:00). Good.`);
      }
      if (onTime.length) note(good, 0.4 + 0.1 * onTime.length, 'Timing', `at or before the pos ${pos} average minute: ${onTime.map(esc).join(', ')}`);
      const odd = [...bought.keys()].filter((n) => usual.has(n) && +usual.get(n).lift < -0.02 && (D.itemCost[n] || 0) >= 2000);
      for (const n of odd) pts.push(`<b>${esc(n)}</b>: wins ${signed(+usual.get(n).lift)} less than usual for ${esc(hero)} pos ${pos}. Check if this game needed it.`);
      const counters = counterScores(hero, pos, allies, enemies, b).slice(0, 3);
      const missed = counters.filter(([it]) => !bought.has(it));
      const hit = counters.filter(([it]) => bought.has(it));
      if (hit.length) note(good, 0.5, 'Items', `bought suggested counters: ${hit.map(([it]) => esc(it)).join(', ')}`);
      if (missed.length) note(bad, 0.5 + 0.1 * missed.length, 'Items', `skipped suggested counters for this draft: ${missed.map(([it]) => esc(it)).join(', ')}`);
      if (hit.length) pts.push(`Counter items you bought: ${hit.map(([it]) => '<b>' + esc(it) + '</b>').join(', ')}.`);
      for (const [it, s] of missed) {
        const why = [...s.why].map(([r, hs]) => `${r} (${[...hs].join(', ')})`).join('; ');
        pts.push(`<b>${esc(it)}</b>: a counter for this draft you did not buy${why ? ' — ' + esc(why) : ''}.`);
      }
      cards.push(`<div class="card"><h2>Items</h2>${pts.map((p) => `<div class="rvpoint">${p}</div>`).join('') || '<p class="muted">Nothing to flag.</p>'}
        ${me.purchase_log ? '' : '<p class="muted" style="font-size:13px;margin:8px 0 0">Not parsed: timings unknown, only final items are compared.</p>'}</div>`);
    }

    // 4. Skills and talents (parsed matches only)
    if (b && me.ability_upgrades_arr) {
      const ab = await abilities(); const pts = [];
      const ups = me.ability_upgrades_arr.map((id) => ab[id] || { name: 'Ability ' + id, talent: false });
      const order = ups.filter((u) => !u.talent).slice(0, 10).map((u) => u.name);
      const so = D.skillOrder.get(`${hero}|${pos}`);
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
      const tal = D.talents.get(`${hero}|${pos}`) || [];
      const picked = new Set(ups.filter((u) => u.talent).map((u) => u.name));
      for (const tier of [...new Set(tal.map((t) => t.tier))].sort((x, y) => x - y)) {
        const opts = tal.filter((t) => t.tier === tier);
        const mine = opts.find((o) => picked.has(o.talent));
        const best = opts.reduce((x, y) => (+y.win_rate > +x.win_rate ? y : x));
        if (!mine) pts.push(`Level ${tier}: no talent taken, or it did not match this week’s data.`);
        else if (mine === best || opts.length < 2 || +best.win_rate - +mine.win_rate < 0.01) pts.push(`Level ${tier}: <b>${esc(mine.talent)}</b> — fine, no option wins clearly more.`);
        else { note(bad, Math.min(0.6, (+best.win_rate - +mine.win_rate) * 10), 'Talents', `level ${tier}: ${esc(best.talent)} wins ${signed(+best.win_rate - +mine.win_rate)} more than your pick`); pts.push(`Level ${tier}: you took <b>${esc(mine.talent)}</b> (wins ${pct(+mine.win_rate)}). <b>${esc(best.talent)}</b> wins ${signed(+best.win_rate - +mine.win_rate)} more.`); }
      }
      cards.push(`<div class="card"><h2>Skills and talents</h2>${pts.map((p) => `<div class="rvpoint">${p}</div>`).join('')}</div>`);
    }

    const list = (xs, empty) => xs.sort((x, y) => y.w - x.w).slice(0, 5).map((x) => `<div class="rvpoint"><b>${x.cat}</b> — ${x.text}</div>`).join('') || `<p class="muted" style="font-size:13px">${empty}</p>`;
    cards.splice(1, 0, `<div class="card"><h2>Summary</h2><div class="rvteams">
      <div><b class="up">What went well</b>${list(good, 'Nothing stood out.')}</div>
      <div><b class="down">What to improve</b>${list(bad, 'Nothing big to fix.')}</div></div>
      ${me.lh_t ? '' : '<p class="muted" style="font-size:12px;margin:8px 0 0">Laning, fights and timing points need a parsed replay.</p>'}</div>`);
    cards.push('<p class="muted" style="font-size:12px;margin:0">Comparisons use this site’s current data for all ranks. A different patch or rank can explain some differences.</p>');
    $('rvResult').innerHTML = cards.join('');
  }

  // Deep link: #m=<match id>
  const deep = (location.hash.match(/^#m=([\d,]+)/) || [])[1];
  if (deep) {
    show('review'); $('rvId').value = deep;
    const wait = () => (D.heroById ? load(deep) : setTimeout(wait, 200));   // hero names come from the page's own load()
    wait();
  }
})();
