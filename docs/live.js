// Live tab: pairs with the PC helper by code (or makes a GSI config file so Dota sends to the
// relay itself), polls the relay for the latest game state, shows hero, items and the next core
// item, and can speak tips. Logic is in live-core.js (tested).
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

  // Poll once a minute, never while the page is hidden.
  function schedule(ms) { clearTimeout(lv.timer); if (!document.hidden && lv.code) lv.timer = setTimeout(poll, ms); }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && lv.code && !$('liveView').hidden) poll(); else clearTimeout(lv.timer); });

  async function poll() {
    if (!lv.code || $('liveView').hidden) return;
    const r = await fetch(`${RELAY}/state/${lv.code}`, { cache: 'no-store' }).catch(() => null);
    if (!r) { msg('Cannot reach the relay. Check your connection.'); return schedule(60000); }
    if (r.status === 404) { msg('This code is unknown or expired (unused for 30 days). Get a new config file in step 1, or use the code the PC helper shows now.'); return; }
    if (!r.ok) { msg('The relay is busy or over its daily free limit; it resets at 7 PM Toronto time.'); return schedule(60000); }
    const data = await r.json();
    lv.last = data;
    msg(data.state ? `Connected · updated ${Math.max(0, Math.round((Date.now() - data.t) / 1000))} s ago` : 'Connected. Waiting for a game: start Dota (with the helper running, or with the config file in place).');
    await render();
    schedule(60000);   // once a minute (the helper also sends at most once a minute)
  }

  const PHASE = { picking: 'Picking heroes', strategy: 'Strategy time', loading: 'Loading', pregame: 'Before the horn', playing: 'In game', postgame: 'Game over', none: 'Not in a game' };

  async function render() {
    const s = lv.last && lv.last.state;
    if (!s) { $('lvGame').innerHTML = ''; return; }
    const hero = D.heroByNpc[s.hero] || '';
    if (hero && hero !== lv.loadedHero) { await loadHeroData([hero]); lv.loadedHero = hero; }
    const T = { ...D, ...reviewTables(rowsOf) };
    const a = liveAdvice(s, T, lv.pos[hero]);
    if (hero) speakTips(s, a);
    const item = (k) => { const n = D.itemByKey[k] || k; return `<div class="it"><img src="${esc(itemImg(n))}" alt="">${esc(n)}${s.bought && s.bought[k] != null ? `<br>${mmss(s.bought[k])}` : ''}</div>`; };
    const posChips = [1, 2, 3, 4, 5].map((x) => `<button class="chip" data-lvpos="${x}" aria-pressed="${String(x) === a.pos}">${x}</button>`).join('');
    const core = a.core.filter((c) => c.state !== 'dropped').map((c) => `<div class="rvpoint ${c.state}"><b>${esc(c.item)}</b> — ${c.state === 'done'
      ? `bought${c.at != null ? ' at ' + mmss(c.at) : ''}${c.avg != null && c.at != null ? ` (pos ${a.pos} average ${Math.round(c.avg)} min)` : ''}`
      : c.avg != null ? `pos ${a.pos} average ${Math.round(c.avg)} min${c.state === 'late' ? ' · past that' : c.state === 'due' ? ' · about now' : ''}` : 'no timing data'}</div>`).join('');
    $('lvGame').innerHTML = `<div class="card">
      <h2>${hero ? `<img src="${esc(heroImg(hero))}" alt="" style="width:56px;height:32px;border-radius:5px;vertical-align:middle;margin-right:8px">${esc(hero)}` : 'Waiting for your hero'}</h2>
      <p style="margin:0">${esc(PHASE[s.phase] || s.phase)}${s.phase === 'playing' || s.phase === 'postgame' ? ` · ${mmss(s.clock)}` : ''}${s.level ? ` · level ${s.level}` : ''} · ${s.kda.join('/')} · ${s.lh}/${s.dn} last hits · ${s.gpm} GPM</p>
      ${hero ? `<p class="muted" style="font-size:13px;margin:10px 0 4px">Your position (from the draft): ${posChips}</p>` : ''}
      <div class="lvitems">${(s.items || []).filter(Boolean).map(item).join('')}${(s.backpack || []).filter(Boolean).map(item).join('')}</div>
      </div>
      ${hero ? `<div class="card lvcore"><h2>${esc(nextItemText(a))}</h2>${core}
        <p style="margin:12px 0 0"><button class="chip" id="lvDraft" aria-pressed="true">Open ${esc(hero)} in Draft builds</button></p></div>` : ''}
      ${s.phase === 'postgame' && s.match_id ? `<div class="card"><h2>Game over</h2><p class="muted" style="font-size:13px">The helper asked OpenDota to parse this match; full timings usually appear in 5–10 minutes.</p>
        <button class="chip" id="lvReview" aria-pressed="true">Review match ${esc(s.match_id)}</button></div>` : ''}`;
  }

  document.addEventListener('click', async (ev) => {
    const p = ev.target.closest('[data-lvpos]');
    const s = lv.last && lv.last.state, hero = s && D.heroByNpc[s.hero];
    if (p && hero) { lv.pos[hero] = p.dataset.lvpos; save(); render(); }
    if (ev.target.id === 'lvDraft' && hero) {
      state.you = { hero, pos: lv.pos[hero] || liveAdvice(s, { ...D, ...reviewTables(rowsOf) }).pos };
      writeHash(); showView('build'); await refresh();
    }
    if (ev.target.id === 'lvReview' && s) reviewMatchFor(s.match_id, hero);
    if (ev.target.closest('[data-view="live"]')) { if (lv.code) { $('lvCode').value = lv.code; poll(); } }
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
  } else if (lv.code) { $('lvCode').value = lv.code; showQr(lv.code); }
})();
