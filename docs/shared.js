// Helpers shared by the page (index.html), the match review (review.js, review-core.js) and the
// Node tests (tests/review). Loaded first as a classic script, so every function is a global.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pct = (x, d = 1) => (x * 100).toFixed(d) + '%';
const signed = (x) => (x >= 0 ? '+' : '−') + Math.abs(x * 100).toFixed(1) + '%';
function parseCSV(text) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  const head = rows.shift() || [];
  return rows.filter((r) => r.length === head.length).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}
const pick = (s) => `${s.hero} (${s.pos})`;
// Counter items for a draft: role rules for each enemy + 20 x positive counter_score from matches.
// Returns the top 8 as [item, {pts, why: Map(reason -> Set(heroes)), data, conf: [row confidences]}]. Also used by the match review.
function counterScores(hero, pos, allies, enemies, b, T = D) {   // T: tables with rules, vsEnemy, withAlly (the page's D by default)
  const score = new Map();
  const add = (item, pts, why) => { const s = score.get(item) || { pts: 0, why: new Map(), data: 0 }; s.pts += pts; if (why) { const [r, who] = why; (s.why.get(r) || s.why.set(r, new Set()).get(r)).add(who); } score.set(item, s); return s; };
  for (const e of enemies) for (const r of T.rules.get(pick(e)) || []) { const s = add(r.item, +r.rule_weight, null); for (const why of r.reason.split(/, (?=[A-Z])/)) (s.why.get(why) || s.why.set(why, new Set()).get(why)).add(e.hero); }
  if (b) for (const [list, table] of [[enemies, T.vsEnemy], [allies, T.withAlly]]) for (const s of list) {
    for (const r of table.get(`${hero}|${pos}|${pick(s)}`) || table.get(`${hero}|${pos}|${s.hero} (any)`) || []) {
      const v = +r.counter_score;
      if (v > 0) { const it = add(r.item, v * 20, null); it.data += v; (it.conf ||= []).push(r.confidence); }   // conf: confidence of each match-data row behind it
    }
  }
  const top = [...score.entries()].sort((a, b) => b[1].pts - a[1].pts || b[1].data - a[1].data).slice(0, 8);
  return top;
}
function index(rows, keyFn) { const m = new Map(); for (const r of rows) { const k = keyFn(r); (m.get(k) || m.set(k, []).get(k)).push(r); } return m; }
function bothKeys(rows, key) { const m = firstBy(rows, (r) => `${r.hero}|${r[key]}`); for (const r of rows) { const k = `${r.hero}|${r[key].replace(/ \(\d\)$/, '')}`; if (!m.has(k)) m.set(k, r); } return m; }
function firstBy(rows, keyFn) { const m = new Map(); for (const r of rows) { const k = keyFn(r); if (!m.has(k)) m.set(k, r); } return m; }
// Finished boots by name (same rule as extractor/build.py is_boots): any of them fills the build's boots slot
const isBoots = (n) => (/Boots/.test(n) && n !== 'Boots of Speed') || n === 'Power Treads' || n === 'Guardian Greaves';
const mmss = (s) => `${s < 0 ? '-' : ''}${Math.floor(Math.abs(s) / 60)}:${String(Math.abs(s) % 60).padStart(2, '0')}`;

// Items for later in the game: bought after minute 30 by at least 2% of players (the item table's
// "Luxury" rows), not already in the build. Aghanim's Scepter, Shard and Blessing come first, then by
// how often they are bought. rows: item table rows; exclude: Set of names already shown.
const AGHS = ["Aghanim's Scepter", "Aghanim's Shard", "Aghanim's Blessing"];
function lateItems(rows, hero, pos, exclude, n = 5) {
  const mine = rows.filter((r) => r.hero === hero && String(r.pos) === String(pos) && !exclude.has(r.item) && !isBoots(r.item));
  const late = mine.filter((r) => r.category === 'Luxury' || AGHS.includes(r.item));
  const rank = (r) => (AGHS.includes(r.item) ? 0 : 1);
  return late.sort((a, b) => rank(a) - rank(b) || +b.pick_rate - +a.pick_rate).slice(0, n)
    .map((r) => ({ item: r.item, avg: +r.avg_minute, lift: +r.lift, pick: +r.pick_rate }));
}

// Neutral rows for a hero and position: for each tier and kind, the position's own rows when it has any,
// else the hero's all-positions rows (pos "any"). Each tier switches over by itself as data comes in.
function neutralFor(table, hero, pos) {
  const own = table.get(`${hero}|${pos}`) || [], any = table.get(`${hero}|any`) || [];
  const key = (r) => `${r.tier}|${r.kind === 'enchantment' ? 'e' : 'a'}`;
  const ownKeys = new Set(own.map(key));
  return [...own, ...any.filter((r) => !ownKeys.has(key(r)))];
}

if (typeof module !== 'undefined') module.exports = { esc, pct, signed, parseCSV, pick, counterScores, index, bothKeys, firstBy, mmss, isBoots, lateItems, neutralFor };
