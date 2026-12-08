// Post-match review: fetch a finished match from OpenDota, let the user pick themselves and
// confirm everyone's position, then compare their build with this site's data for that draft.
// Uses helpers from index.html: $, esc, pct, signed, json, H, slugOf, parseCSV, rebuild, D, counterScores.
(() => {
  const OD = 'https://api.opendota.com/api/';
  const rv = { match: null, me: null, pos: {}, abil: null };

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

  async function load(raw) {
    const id = (String(raw).match(/\d{6,}/) || [])[0];
    if (!D.heroById) return msg('Still loading hero data. Try again in a moment.');
    $('rvPlayers').innerHTML = ''; $('rvResult').innerHTML = '';
    if (!id) return msg('That does not look like a match ID. It is the long number on the match page.');
    msg('Loading match ' + id + ' from OpenDota…');
    const r = await fetch(OD + 'matches/' + id).catch(() => null);
    if (!r || r.status === 429) return msg('OpenDota is busy or limiting requests. Try again in a minute.');
    const m = r.ok ? await r.json() : null;
    if (!m || !m.players || m.players.length !== 10) return msg('OpenDota has no data for that match. Check the ID, or the match may be private or too new.');
    if (!m.duration || m.players.some((p) => !p.hero_id)) return msg('OpenDota has not got the full details of this match yet (very new matches take a few minutes). Try again shortly.');
    rv.match = m; rv.me = null; rv.pos = guessPositions(m.players);
    history.replaceState(null, '', '#m=' + id);
    const parsed = !!m.players[0].purchase_log;
    msg(parsed ? '' : 'This match is not parsed yet, so only final items and totals are known. ');
    if (!parsed) requestParse(id);
    const saved = localStorage.getItem('rvAccount');
    const mine = m.players.find((p) => p.account_id && String(p.account_id) === saved);
    if (mine) rv.me = mine.player_slot;
    renderPlayers();
    if (rv.me !== null) analyse();
  }

  // Ask OpenDota to parse the replay; it takes a few minutes.
  async function requestParse(id) {
    const r = await fetch(OD + 'request/' + id, { method: 'POST' }).catch(() => null);
    $('rvMsg').append(r && r.ok
      ? 'A replay parse was requested. Come back in 5–10 minutes and press Review again for item timings, skills and talents.'
      : 'A replay parse could not be requested right now.');
  }

  // Positions: OpenDota's estimate if parsed; else lane + net worth (mid = 2, richer safe lane = 1, poorer = 5, richer off lane = 3, poorer = 4)
  function guessPositions(players) {
    const pos = {};
    for (const side of [true, false]) {
      const team = players.filter((p) => p.isRadiant === side).sort((a, b) => b.net_worth - a.net_worth);
      const free = new Set([1, 2, 3, 4, 5]);
      for (const p of team) if (p.position_est && free.has(p.position_est)) { pos[p.player_slot] = p.position_est; free.delete(p.position_est); }
      for (const p of team) if (!pos[p.player_slot]) {
        const want = p.lane_role === 2 ? [2] : p.lane_role === 1 ? [1, 5] : p.lane_role === 3 ? [3, 4] : [];
        const take = want.find((x) => free.has(x)) || [...free][0];
        pos[p.player_slot] = take; free.delete(take);
      }
    }
    return pos;
  }

  const heroOf = (p) => D.heroById[p.hero_id] || 'Hero ' + p.hero_id;

  function renderPlayers() {
    const m = rv.match;
    const team = (side) => m.players.filter((p) => p.isRadiant === side).map((p) => `<div class="rvrow">
      <input type="radio" name="rvMe" value="${p.player_slot}" ${rv.me === p.player_slot ? 'checked' : ''} aria-label="This is me: ${esc(heroOf(p))}">
      <img src="${esc(heroImg(heroOf(p)))}" alt="">
      <div class="nm">${esc(heroOf(p))}<small>${esc(p.personaname || 'Anonymous')} · ${p.kills}/${p.deaths}/${p.assists} · ${(p.net_worth || 0).toLocaleString()} NW</small></div>
      <select data-slot="${p.player_slot}" aria-label="Position of ${esc(heroOf(p))}">${[1, 2, 3, 4, 5].map((x) => `<option ${rv.pos[p.player_slot] === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div>`).join('');
    $('rvPlayers').innerHTML = `<div class="card"><h2>Who were you? Check the positions</h2>
      <p class="muted" style="margin:-6px 0 8px;font-size:13px">Pick yourself, and fix any position that looks wrong. Positions are a guess from lanes and net worth.</p>
      <div class="rvteams"><div><b>Radiant${m.radiant_win ? ' · won' : ''}</b>${team(true)}</div><div><b>Dire${m.radiant_win ? '' : ' · won'}</b>${team(false)}</div></div>
      <p style="margin:12px 0 0"><button class="chip" id="rvGo" aria-pressed="true">Review my game</button></p></div>`;
  }

  document.addEventListener('change', (ev) => {
    if (ev.target.name === 'rvMe') rv.me = +ev.target.value;
    if (ev.target.dataset && ev.target.dataset.slot) rv.pos[ev.target.dataset.slot] = +ev.target.value;
  });
  document.addEventListener('click', (ev) => {
    if (ev.target.id !== 'rvGo') return;
    if (rv.me === null) return msg('Pick which player you were first.');
    const me = rv.match.players.find((p) => p.player_slot === rv.me);
    try { if (me.account_id) localStorage.setItem('rvAccount', me.account_id); } catch (e) { /* storage off */ }
    analyse();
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

    cards.push(`<div class="card"><h2>${esc(hero)} · pos ${pos} · ${won ? 'Win' : 'Loss'} in ${mmss(m.duration)}</h2>
      <p style="margin:0">${me.kills}/${me.deaths}/${me.assists} · ${me.gold_per_min} GPM · ${me.xp_per_min} XPM · ${me.last_hits} last hits</p>
      ${m.game_mode === 23 ? '<p class="muted" style="font-size:13px">Turbo match: this site\u2019s data is from normal matchmaking, so timings and farm will look very different.</p>' : ''}
      ${b ? '' : `<p class="muted" style="font-size:13px">No build data for ${esc(hero)} at pos ${pos} this week, so only the benchmarks below apply.</p>`}</div>`);

    // 1. Benchmarks: OpenDota's percentile against other games on this hero
    const bm = me.benchmarks || {};
    const tiles = [['gold_per_min', 'Gold per min'], ['xp_per_min', 'XP per min'], ['last_hits_per_min', 'Last hits per min'], ['hero_damage_per_min', 'Hero damage per min'], ['tower_damage', 'Tower damage']]
      .filter(([k]) => bm[k] && Number.isFinite(bm[k].pct)).map(([k, label]) => `<div><strong>${Math.round(bm[k].pct * 100)}%</strong>${label}<br><span class="muted">${Math.round(bm[k].raw).toLocaleString()} · better than ${Math.round(bm[k].pct * 100)}% of ${esc(hero)} games</span></div>`);
    if (tiles.length) {
      const low = Object.entries(bm).filter(([k, v]) => k !== 'deaths_per_min' && Number.isFinite(v.pct) && v.pct < 0.3).map(([k]) => k.replace(/_/g, ' '));
      cards.push(`<div class="card"><h2>Farm and impact</h2><div class="rvbench">${tiles.join('')}</div>
        <p class="muted" style="font-size:13px;margin:10px 0 0">${low.length ? 'Weakest: ' + esc(low.join(', ')) + '. These are the first things to improve.' : 'No benchmark below the 30th percentile.'} Percentiles come from OpenDota and include every position.</p></div>`);
    }

    // 2. Items: timings against the usual minute, missing core items, draft counters not bought
    if (b) {
      const pts = [];
      const bought = new Map();
      if (me.purchase_log) for (const e of me.purchase_log) { const n = D.itemByKey[e.key]; if (n && !bought.has(n)) bought.set(n, e.time); }
      else for (const k of ['item_0', 'item_1', 'item_2', 'item_3', 'item_4', 'item_5', 'backpack_0', 'backpack_1', 'backpack_2']) { const n = D.itemById[me[k]]; if (n) bought.set(n, null); }
      const core = (b.core_items || '').split(' > ').map((s) => s.replace(/ \(\d+m\)$/, '')).filter((n) => usual.has(n));
      for (const n of core) {
        const u = usual.get(n), t = bought.get(n);
        if (!bought.has(n)) { if (+u.pick_rate >= 0.3 && m.duration / 60 > +u.avg_minute + 5) pts.push(`<b>${esc(n)}</b>: not bought. Usual for pos ${pos} at ${Math.round(u.avg_minute)} min (bought in ${pct(+u.pick_rate, 0)} of games).`); }
        else if (t !== null && t / 60 > +u.avg_minute + 3) pts.push(`<b>${esc(n)}</b>: ${Math.round(t / 60 - u.avg_minute)} min late (yours ${mmss(t)}, usual ${Math.round(u.avg_minute)}:00).`);
        else if (t !== null) pts.push(`<b>${esc(n)}</b>: on time or early (${mmss(t)}, usual ${Math.round(u.avg_minute)}:00). Good.`);
      }
      const odd = [...bought.keys()].filter((n) => usual.has(n) && +usual.get(n).lift < -0.02 && (D.itemCost[n] || 0) >= 2000);
      for (const n of odd) pts.push(`<b>${esc(n)}</b>: wins ${signed(+usual.get(n).lift)} less than usual for ${esc(hero)} pos ${pos}. Check if this game needed it.`);
      const counters = counterScores(hero, pos, allies, enemies, b).slice(0, 3);
      const missed = counters.filter(([it]) => !bought.has(it));
      const hit = counters.filter(([it]) => bought.has(it));
      if (hit.length) pts.push(`Counter items you bought: ${hit.map(([it]) => '<b>' + esc(it) + '</b>').join(', ')}.`);
      for (const [it, s] of missed) {
        const why = [...s.why].map(([r, hs]) => `${r} (${[...hs].join(', ')})`).join('; ');
        pts.push(`<b>${esc(it)}</b>: a counter for this draft you did not buy${why ? ' — ' + esc(why) : ''}.`);
      }
      cards.push(`<div class="card"><h2>Items</h2>${pts.map((p) => `<div class="rvpoint">${p}</div>`).join('') || '<p class="muted">Nothing to flag.</p>'}
        ${me.purchase_log ? '' : '<p class="muted" style="font-size:13px;margin:8px 0 0">Not parsed: timings unknown, only final items are compared.</p>'}</div>`);
    }

    // 3. Skills and talents (parsed matches only)
    if (b && me.ability_upgrades_arr) {
      const ab = await abilities(); const pts = [];
      const ups = me.ability_upgrades_arr.map((id) => ab[id] || { name: 'Ability ' + id, talent: false });
      const order = ups.filter((u) => !u.talent).slice(0, 10).map((u) => u.name);
      const so = D.skillOrder.get(`${hero}|${pos}`);
      if (so) {
        const want = so.order.split(' > ');
        const same = order.filter((n, i) => want[i] === n).length;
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
        else pts.push(`Level ${tier}: you took <b>${esc(mine.talent)}</b> (wins ${pct(+mine.win_rate)}). <b>${esc(best.talent)}</b> wins ${signed(+best.win_rate - +mine.win_rate)} more.`);
      }
      cards.push(`<div class="card"><h2>Skills and talents</h2>${pts.map((p) => `<div class="rvpoint">${p}</div>`).join('')}</div>`);
    }

    cards.push('<p class="muted" style="font-size:12px;margin:0">Comparisons use this site’s current data for all ranks. A different patch or rank can explain some differences.</p>');
    $('rvResult').innerHTML = cards.join('');
  }

  // Deep link: #m=<match id>
  const deep = (location.hash.match(/^#m=(\d+)/) || [])[1];
  if (deep) {
    show('review'); $('rvId').value = deep;
    const wait = () => (D.heroById ? load(deep) : setTimeout(wait, 200));   // hero names come from the page's own load()
    wait();
  }
})();
