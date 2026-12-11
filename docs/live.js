// Live tab: pairs with the PC helper by code (or makes a GSI config file so Dota sends to the
// relay itself) and polls the relay once a minute for the latest game state. The Live tab shows only
// the game status; the next item for the whole game and spoken tips show on Draft builds (#liveCard).
// Logic is in live-core.js (tested).
// Uses from the page: $, esc, D, rowsOf, itemImg, heroImg, mmss, reviewTables, state,
// writeHash, refresh, showView, loadHeroData, reviewMatchFor.
(() => {
  const RELAY = 'https://dota2-live-relay.dota2-live.workers.dev';
  const lv = { code: null, timer: null, last: null, pos: {}, loadedHero: '', speak: false, prevAdvice: null, said: new Set(), saidMatch: null, wake: null };
  try {
    lv.code = localStorage.getItem('liveCode'); lv.pos = JSON.parse(localStorage.getItem('livePos') || '{}');
    lv.speak = localStorage.getItem('liveSpeak') === '1';
  } catch (e) { /* storage off */ }

  const msg = (t) => { $('lvMsg').textContent = t; };
  const save = () => { try { localStorage.setItem('liveCode', lv.code || ''); localStorage.setItem('livePos', JSON.stringify(lv.pos)); } catch (e) { /* storage off */ } };

  function connect(code) {
    code = String(code || '').toUpperCase().replace(/[^A-Z2-9]/g, '');
    if (code.length !== 8) return msg('A code has 8 letters and numbers: from step 1 (or the PC helper).');
    lv.code = code; save();
    $('lvCode').value = code;
    showQr(code);
    poll();
  }

  // QR for the phone: opens this site on the Live tab with the code filled in.
  // The library loads only when a code exists. Not shown inside the phone app itself.
  let qrLib = null;
  function showQr(code) {
    if (/[?&]src=app/.test(location.search)) return;
    qrLib = qrLib || new Promise((ok, fail) => document.head.appendChild(Object.assign(document.createElement('script'),
      { src: 'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js', onload: ok, onerror: fail })));
    qrLib.then(() => {
      $('lvQr').innerHTML = '';
      new QRCode($('lvQr'), { text: `${location.origin}/?src=app#live=${code}`, width: 160, height: 160 });
      $('lvQrBox').hidden = false;
    }).catch(() => { qrLib = null; });
  }
  $('lvForm').addEventListener('submit', (ev) => { ev.preventDefault(); connect($('lvCode').value); });

  // No helper: make a pairing here and download a GSI config file that points Dota at the relay
  $('lvCfgBtn').addEventListener('click', async () => {
    const r = await fetch(`${RELAY}/pair`, { method: 'POST' }).catch(() => null);
    if (!r || !r.ok) return msg('Could not make a pairing code right now. Try again in a minute.');
    const { code, key } = await r.json();
    const url = URL.createObjectURL(new Blob([gsiConfigText(RELAY, code, key)], { type: 'text/plain' }));
    Object.assign(document.createElement('a'), { href: url, download: 'gamestate_integration_itemancer.cfg' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    $('lvCfgCode').textContent = code;
    $('lvCfgCodeLine').hidden = false;
    connect(code);
  });

  // Spoken tips (the browser's own voice). Turning it on is a tap, which phones need before they speak.
  const say = (text) => { if (window.speechSynthesis) speechSynthesis.speak(Object.assign(new SpeechSynthesisUtterance(text), { rate: 1 })); };
  $('lvSpeak').checked = lv.speak;
  $('lvSpeak').addEventListener('change', () => {
    lv.speak = $('lvSpeak').checked;
    try { localStorage.setItem('liveSpeak', lv.speak ? '1' : '0'); } catch (e) { /* storage off */ }
    if (!window.speechSynthesis) { msg('This browser cannot speak; spoken tips are off.'); $('lvSpeak').checked = lv.speak = false; return; }
    if (lv.speak) say('Spoken tips on.'); else { speechSynthesis.cancel(); keepAwake(false); }
  });
  // Keep the screen on while tips are on and a game is running (not every browser allows it)
  async function keepAwake(on) {
    try {
      if (on && !lv.wake && navigator.wakeLock) { lv.wake = await navigator.wakeLock.request('screen'); lv.wake.addEventListener('release', () => { lv.wake = null; }); }
      if (!on && lv.wake) { await lv.wake.release(); lv.wake = null; }
    } catch (e) { /* not allowed now */ }
  }
  function speakTips(s, a) {
    if (s.match_id !== lv.saidMatch) { lv.saidMatch = s.match_id; lv.said = new Set(); lv.prevAdvice = null; }
    if (lv.speak) { for (const line of spokenTips(lv.prevAdvice, a, lv.said)) say(line); }
    else spokenTips(lv.prevAdvice, a, lv.said);   // still mark them said, so turning tips on mid-game does not read out old news
    lv.prevAdvice = a;
    keepAwake(lv.speak && (s.phase === 'playing' || s.phase === 'pregame'));
  }

  const FAST_MS = 15 * 1000, SLOW_MS = 2 * 60 * 1000;
  // Poll while connected, on any tab (next items show on Draft builds), never while the page is hidden.
  function schedule(ms) { clearTimeout(lv.timer); if (!document.hidden && lv.code) lv.timer = setTimeout(poll, ms); }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && lv.code) poll(); else clearTimeout(lv.timer); });

  async function poll() {
    if (!lv.code) return;
    const r = await fetch(`${RELAY}/state/${lv.code}`, { cache: 'no-store' }).catch(() => null);
    if (!r) { msg('Cannot reach the relay. Check your connection.'); return schedule(SLOW_MS); }
    if (r.status === 404) { msg('This code is unknown or expired (unused for 30 days). Get a new config file in step 1, or use the code the PC helper shows now.'); return; }
    if (!r.ok) { msg('The relay is busy or over its daily free limit; it resets at 7 PM Toronto time.'); return schedule(SLOW_MS); }
    const data = await r.json();
    lv.last = data;
    const age = data.state ? Date.now() - data.t : null;
    msg(!data.state ? 'Connected. Waiting for a game: start Dota (with the helper running, or with the config file in place).'
      : isStale(data) ? `Connected. Waiting for your next game (last update ${ago(age)} ago).`
      : `Connected · updated ${Math.max(0, Math.round(age / 1000))} s ago`);
    await render();
    // Every 15 s while a game is running, every 2 min otherwise (waiting for a game, or the last one is over)
    const live = data.state && !isStale(data) && ['picking', 'strategy', 'loading', 'pregame', 'playing'].includes(data.state.phase);
    schedule(live ? FAST_MS : SLOW_MS);
  }

  const PHASE = { picking: 'Picking heroes', strategy: 'Strategy time', loading: 'Loading', pregame: 'Before the horn', playing: 'In game', postgame: 'Game over', none: 'Not in a game' };

  // The game is live if the relay heard from Dota in the last 2 hours.
  // Dota sends at least once a minute during a game. No update for 5 minutes means the game ended
  // without a "game over" (left, or Dota closed) or a long pause: treat it as over. Game over stays 30 min.
  const STALE_MS = 5 * 60 * 1000, POSTGAME_MS = 30 * 60 * 1000;
  function isStale(d) { const s = d && d.state; return !s || Date.now() - d.t > (s.phase === 'postgame' ? POSTGAME_MS : STALE_MS); }
  const ago = (ms) => (ms < 90 * 1000 ? Math.round(ms / 1000) + ' s' : ms < 90 * 60 * 1000 ? Math.round(ms / 60000) + ' min' : Math.round(ms / 3600000) + ' h');
  const liveState = () => { const d = lv.last, s = d && d.state; return s && s.hero && !isStale(d) ? s : null; };
  const liveHeroName = (s) => (s && D.heroByNpc && D.heroByNpc[s.hero]) || '';
  // Position for advice: the Draft builds position when you look at the same hero, else the one picked on the Live tab
  const livePos = (hero) => (state.you.hero === hero && state.you.pos ? state.you.pos : lv.pos[hero]);

  async function render() {
    const s = lv.last && lv.last.state;
    if (!s) { $('lvGame').innerHTML = ''; renderBuildLive(); return; }
    const hero = liveHeroName(s);
    if (hero && hero !== lv.loadedHero) { await loadHeroData([hero]); lv.loadedHero = hero; }
    const T = { ...D, ...reviewTables(rowsOf) };
    const a = liveAdvice(s, T, livePos(hero));
    const stale = isStale(lv.last);
    if (hero && !stale) speakTips(s, a); else keepAwake(false);
    const item = (k) => { const n = D.itemByKey[k] || k; return `<div class="it"><img src="${esc(itemImg(n))}" alt="">${esc(n)}${s.bought && s.bought[k] != null ? `<br>${mmss(s.bought[k])}` : ''}</div>`; };
    // Live tab: only the game status, and the way to Draft builds (next items and spoken tips live there)
    $('lvGame').innerHTML = `<div class="card"${stale ? ' style="opacity:.6"' : ''}>
      <h2>${stale ? '<span class="muted" style="font-size:13px;font-weight:400">Last game · </span>' : ''}${hero ? `<img src="${esc(heroImg(hero))}" alt="" style="width:56px;height:32px;border-radius:5px;vertical-align:middle;margin-right:8px">${esc(hero)}` : 'Waiting for your hero'}</h2>
      ${stale ? `<p class="muted" style="margin:0 0 6px;font-size:13px">No update for ${ago(Date.now() - lv.last.t)}: the game ended or Dota was closed. This clears when your next game starts.</p>` : ''}
      <p style="margin:0">${esc(stale && s.phase === 'playing' ? 'Last seen in game' : PHASE[s.phase] || s.phase)}${s.phase === 'playing' || s.phase === 'postgame' ? ` · ${mmss(s.clock)}` : ''}${s.level ? ` · level ${s.level}` : ''} · ${s.kda.join('/')} · ${s.lh}/${s.dn} last hits · ${s.gpm} GPM</p>
      <div class="lvitems">${(s.items || []).filter(Boolean).map(item).join('')}${(s.backpack || []).filter(Boolean).map(item).join('')}</div>
      ${s.neutral || s.enchant ? `<p class="muted" style="margin:4px 0 0;font-size:13px">Neutral: ${esc(D.itemByKey[s.neutral] || s.neutral || 'none')}${s.enchant ? ' · enchantment: ' + esc(D.itemByKey[s.enchant] || s.enchant) : ' · enchantment: not reported by Dota'}</p>` : ''}
      ${hero && !stale ? `<p style="margin:12px 0 0"><button class="chip" id="lvDraft" aria-pressed="true">Open ${esc(hero)} in Draft builds</button> <span class="muted" style="font-size:13px">next items and spoken tips are there</span></p>` : ''}
      </div>
      ${s.phase === 'postgame' && s.match_id ? `<div class="card"><h2>Game over</h2><p class="muted" style="font-size:13px">OpenDota was asked to parse this match; full timings usually appear in 5–10 minutes.</p>
        <button class="chip" id="lvReview" aria-pressed="true">Review match ${esc(s.match_id)}</button></div>` : ''}`;
    renderBuildLive(a);
  }

  // Draft builds: the live card (next item for the whole game, items done, spoken tips)
  function renderBuildLive(a) {
    const s = liveState(), hero = liveHeroName(s);
    $('liveCard').hidden = !(s && hero);
    if (!s || !hero) { decorateBuild(null, ''); return; }
    if (!a) a = liveAdvice(s, { ...D, ...reviewTables(rowsOf) }, livePos(hero));
    $('lcTitle').innerHTML = `Live game · <img src="${esc(heroImg(hero))}" alt="" style="width:42px;height:24px;border-radius:4px;vertical-align:middle;margin:0 4px">${esc(hero)} · pos ${esc(a.pos)}`;
    $('lcLine').textContent = `${PHASE[s.phase] || s.phase}${s.phase === 'playing' || s.phase === 'postgame' ? ' · ' + mmss(s.clock) : ''} · updated ${Math.max(0, Math.round((Date.now() - lv.last.t) / 1000))} s ago`;
    $('lcNext').textContent = nextItemText(a);
    const t = a.talent, nt = a.neutral, extra = [];
    if (t) extra.push(`<b>Level ${t.tier} talent:</b> take ${esc(t.talent)}`);
    if (nt && (nt.artifact || nt.enchant)) extra.push(`<b>Tier ${nt.tier} neutral, when you craft:</b> ${[nt.artifact && esc(nt.artifact) + (nt.second ? ', then ' + esc(nt.second) : ''), nt.enchant && 'enchant ' + esc(nt.enchant)].filter(Boolean).join(' + ')}` +
      (nt.have ? ` <span class="muted">· you have ${esc(nt.have)}${nt.haveEnch ? ' + ' + esc(nt.haveEnch) : ''}${nt.rank === 'best' ? ' (best)' : ''}</span>` : ''));
    $('lcExtra').innerHTML = extra.map((x) => `<div class="rvpoint" style="border:0;padding:3px 0">${x}</div>`).join('');
    decorateBuild(a, hero);
    const same = state.you.hero === hero;
    if (same && state.you.pos && lv.pos[hero] !== state.you.pos) { lv.pos[hero] = state.you.pos; save(); }
    $('lcSwitch').hidden = same;
    $('lcSwitch').innerHTML = same ? '' : `<button class="chip" id="lcShow" aria-pressed="true">Show the ${esc(hero)} build</button> <span class="muted" style="font-size:13px">you are looking at ${esc(state.you.hero || 'no hero')}</span>`;
  }
  // Live progress on the recommended build: ✓ and time on bought items, gold border on the next one,
  // faded items whose time has passed. Only when the build shown is the live hero.
  function decorateBuild(a, hero) {
    for (const el of document.querySelectorAll('#phases [data-item]')) {
      el.classList.remove('lv-done', 'lv-next', 'lv-late', 'lv-due', 'lv-dropped');
      el.querySelector('.lvb')?.remove();
    }
    if (!a || state.you.hero !== hero) return;
    for (const c of a.core) {
      const label = c.state === 'done' ? `✓ ${c.into ? 'in ' + c.into : c.at != null ? mmss(c.at) : 'bought'}`
        : c === a.next ? (c.state === 'late' ? 'Next · late' : 'Next') : c.state === 'late' ? 'Late' : '';
      const cls = c.state === 'done' ? 'done' : c === a.next ? 'next' : c.state === 'late' ? 'late' : '';
      for (const el of document.querySelectorAll(`#phases [data-item="${CSS.escape(c.item)}"]`)) {
        el.classList.add(c.state === 'done' ? 'lv-done' : c === a.next ? 'lv-next' : 'lv-' + c.state);
        if (label) el.insertAdjacentHTML(el.classList.contains('mini') ? 'beforeend' : 'beforeend', `<span class="lvb ${cls}">${esc(label)}</span>`);
      }
    }
  }
  // Re-draw the live card when the Draft builds page re-draws (hero or position changed)
  if (typeof renderAll === 'function') { const base = renderAll; renderAll = function () { base(); try { renderBuildLive(); } catch (e) { /* data not ready */ } }; }

  document.addEventListener('click', async (ev) => {
    const s = lv.last && lv.last.state, hero = s && D.heroByNpc[s.hero];
    if ((ev.target.id === 'lvDraft' || ev.target.id === 'lcShow') && hero) {
      state.you = { hero, pos: lv.pos[hero] || defaultPos(hero, D) };
      writeHash(); showView('build'); await refresh();
    }
    if (ev.target.id === 'lvReview' && s) reviewMatchFor(s.match_id, hero);
    if (ev.target.closest('[data-view="live"]')) { if (lv.code) $('lvCode').value = lv.code; }
  });

  // For the photo reader: your hero from the helper, if it reported a game in the last 2 hours.
  window.liveHero = () => {
    const d = lv.last, s = d && d.state;
    return s && s.hero && Date.now() - d.t < 2 * 3600 * 1000 ? D.heroByNpc[s.hero] || null : null;
  };

  // Deep link from the helper's QR code: #live=<code>
  const deep = (location.hash.match(/^#live=([A-Za-z2-9]{8})/) || [])[1];
  if (deep) {
    showView('live');
    const wait = () => (D.heroByNpc ? connect(deep) : setTimeout(wait, 200));
    wait();
  } else if (lv.code) {
    $('lvCode').value = lv.code; showQr(lv.code);
    const wait = () => (D.heroByNpc ? poll() : setTimeout(wait, 300));   // keep the Draft builds live card fed from the start
    wait();
  }
})();
