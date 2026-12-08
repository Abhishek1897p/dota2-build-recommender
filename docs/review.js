// Post-match review: fetch a finished match from OpenDota, let the user pick themselves and
// confirm everyone's position, then compare their build with this site's data for that draft.
// Display and loading only; the analysis is in review-core.js (tested in tests/review).
// Uses helpers from index.html and shared.js: $, esc, json, H, slugOf, parseCSV, rebuild, rowsOf, D, mmss.
(() => {
  const OD = 'https://api.opendota.com/api/';
  const rv = { match: null, me: null, pos: {}, abil: null, matches: new Map() };   // matches: id -> { m, pos } for every loaded match

  // View switch: "Draft builds" / "Match review"
  // View switch for the header chips: Draft builds / Match review / Live
  function show(view) {
    for (const v of ['build', 'review', 'live']) if ($(v + 'View')) $(v + 'View').hidden = v !== view;
    document.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.view === view));
  }
  window.showView = show;
  document.addEventListener('click', (ev) => { const b = ev.target.closest('[data-view]'); if (b) show(b.dataset.view); });

  const msg = (t) => { $('rvMsg').textContent = t; };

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

  window.loadHeroData = (names) => loadHeroes(names);   // the Live tab uses the same per-hero loading

  // Used by the Live tab when a game ends: open the review with that hero selected.
  window.reviewMatchFor = async (id, hero) => {
    show('review'); $('rvId').value = id;
    await load(id);
    const p = rv.match && rv.match.players.find((x) => heroOf(x) === hero);
    if (p) { rv.me = p.player_slot; renderPlayers(); await analyse(); }
  };

  // guessPositions() is in review-core.js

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
    // Keep 1-5 unique per team: the teammate who had the chosen position takes the old one (a swap)
    const slot = +ev.target.dataset.slot, to = +ev.target.value, from = rv.pos[slot];
    const side = rv.match.players.find((p) => p.player_slot === slot).isRadiant;
    const mate = rv.match.players.find((p) => p.isRadiant === side && p.player_slot !== slot && rv.pos[p.player_slot] === to);
    rv.pos[slot] = to;
    if (mate) { rv.pos[mate.player_slot] = from; const sel = document.querySelector(`select[data-slot="${mate.player_slot}"]`); if (sel) sel.value = String(from); }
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
    rv.abil = abilityNames(ids, ab);
    return rv.abil;
  }

  async function analyse() {
    const m = rv.match;
    $('rvResult').innerHTML = '<p class="muted">Comparing with this week\u2019s data…</p>';
    await loadHeroes(m.players.map(heroOf));
    const me = m.players.find((p) => p.player_slot === rv.me);
    const abil = me.ability_upgrades_arr ? await abilities() : null;
    const T = { ...D, ...reviewTables(rowsOf) };
    $('rvResult').innerHTML = analyseMatch(m, rv.me, rv.pos, T, abil).cards.join('');
  }

  // Deep link: #m=<match id>
  const deep = (location.hash.match(/^#m=([\d,]+)/) || [])[1];
  if (deep) {
    show('review'); $('rvId').value = deep;
    const wait = () => (D.heroById ? load(deep) : setTimeout(wait, 200));   // hero names come from the page's own load()
    wait();
  }
})();
