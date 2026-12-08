// Tests for docs/review-core.js on saved real matches (tests/review/matches) and frozen site
// data (tests/review/data). Run: node --test tests/review
// Add a match: run the "Save test matches" workflow, then `python tools/freeze_test_data.py`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Load the page's scripts into one context, the way the browser shares their globals.
const ctx = vm.createContext({ console });
for (const f of ['shared.js', 'review-core.js']) {
  const file = path.join(__dirname, '..', '..', 'docs', f);
  vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
}
const { guessPositions, reviewTables, abilityNames, analyseMatch, parseCSV } = ctx;

const DATA = path.join(__dirname, 'data');
const consts = JSON.parse(fs.readFileSync(path.join(DATA, 'constants.json'), 'utf8'));
const files = fs.readdirSync(DATA).filter((f) => f !== 'constants.json')
  .map((f) => JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8')));
const rowsOf = (table) => files.flatMap((t) => (t[table] ? parseCSV(t[table]) : []));

const T = { ...reviewTables(rowsOf), heroById: {}, heroByNpc: {}, itemByKey: {}, itemById: {}, itemCost: {} };
for (const h of Object.values(consts.heroes)) { T.heroById[h.id] = h.localized_name; T.heroByNpc[h.name] = h.localized_name; }
for (const [key, it] of Object.entries(consts.items)) { T.itemByKey[key] = it.dname; if (it.id) T.itemById[it.id] = it.dname; T.itemCost[it.dname] = +it.cost || 0; }
const abil = abilityNames(Object.fromEntries(Object.entries(consts.abilities).map(([id, a]) => [id, a.key])),
  Object.fromEntries(Object.values(consts.abilities).map((a) => [a.key, { dname: a.dname }])));

const MATCHES = path.join(__dirname, 'matches');
const match = (id) => JSON.parse(fs.readFileSync(path.join(MATCHES, id + '.json'), 'utf8'));
const allMatches = fs.readdirSync(MATCHES).map((f) => match(f.replace('.json', '')));
const heroOf = (p) => T.heroById[p.hero_id];
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
const review = (m, hero) => {
  const P = guessPositions(m.players);
  const me = m.players.find((p) => heroOf(p) === hero);
  return { ...analyseMatch(m, me.player_slot, P, T, abil), P, me };
};
// Every player of every saved match: [match, player, positions, result]
const everyone = () => allMatches.flatMap((m) => {
  const P = guessPositions(m.players);
  return m.players.map((p) => [m, p, P, analyseMatch(m, p.player_slot, P, T, abil)]);
});

test('positions: 9039280243 (OpenDota position_est is wrong here)', () => {
  const m = match('9039280243'), P = guessPositions(m.players);
  const got = Object.fromEntries(m.players.map((p) => [heroOf(p), P[p.player_slot]]));
  assert.deepEqual(got, {
    Pugna: 5, Terrorblade: 1, Rubick: 4, 'Anti-Mage': 2, Tidehunter: 3,
    Viper: 3, Lion: 4, Invoker: 2, 'Ring Master': 5, 'Phantom Lancer': 1,
  });
});

test('positions: each team gets 1-5 exactly once', () => {
  for (const m of allMatches) {
    const P = guessPositions(m.players);
    for (const side of [true, false]) {
      const got = m.players.filter((p) => p.isRadiant === side).map((p) => P[p.player_slot]).sort();
      assert.deepEqual(got, [1, 2, 3, 4, 5], `match ${m.match_id}`);
    }
  }
});

test('Lion (pos 4): gold compared with Rubick (enemy pos 4), never the enemy carry', () => {
  const r = review(match('9039280243'), 'Lion');
  const gold = [...r.good.map((n) => n.text), ...r.bad.map((n) => n.text), ...text(r.cards.join('')).split('.')]
    .filter((x) => /gold than|Gold at 20 min/.test(x));
  assert.ok(gold.length >= 2, 'expected a gold point in the summary and in the laning card');
  for (const g of gold) { assert.match(g, /Rubick \(enemy pos 4\)/); assert.doesNotMatch(g, /Terrorblade/); }
});

test('item timing: "within 1 min of the average or earlier" is true for every item listed', () => {
  for (const [m, p, P, r] of everyone()) {
    const n = r.good.find((x) => /within 1 min of the pos/.test(x.text));
    if (!n) continue;
    const hero = heroOf(p), pos = String(P[p.player_slot]);
    const avg = new Map(T.itemRows.filter((x) => x.hero === hero && x.pos === pos).map((x) => [x.item, +x.avg_minute]));
    const first = new Map();
    for (const e of p.purchase_log || []) { const it = T.itemByKey[e.key]; if (it && !first.has(it)) first.set(it, e.time); }
    for (const it of n.text.split(': ')[1].split(', ').map((x) => x.replace(/&#39;/g, "'"))) {
      assert.ok(first.get(it) / 60 <= avg.get(it) + 1, `${m.match_id} ${hero}: ${it} at ${first.get(it)}s, average ${avg.get(it)} min`);
    }
  }
});

test('gold at 20 min: always against the enemy in the same position', () => {
  for (const [m, p, P, r] of everyone()) {
    for (const n of [...r.good, ...r.bad].filter((x) => /gold than/.test(x.text))) {
      const vs = +n.text.match(/enemy pos (\d)/)[1];
      assert.equal(vs, P[p.player_slot], `${m.match_id} ${heroOf(p)}: ${n.text}`);
    }
  }
});

test('last hits at 10 min: cores only, against the lane opponent (1 v 3, 2 v 2, 3 v 1)', () => {
  const lane = { 1: 3, 2: 2, 3: 1 };
  for (const [m, p, P, r] of everyone()) {
    for (const n of [...r.good, ...r.bad].filter((x) => /last hits than/.test(x.text))) {
      const mine = P[p.player_slot];
      assert.ok(mine <= 3, `${m.match_id} ${heroOf(p)} is pos ${mine}: ${n.text}`);
      assert.equal(+n.text.match(/enemy pos (\d)/)[1], lane[mine], `${m.match_id} ${heroOf(p)}: ${n.text}`);
    }
  }
});

test('supports never get low-farm points', () => {
  for (const [m, p, P, r] of everyone()) {
    if (P[p.player_slot] < 4) continue;
    assert.equal(r.bad.filter((n) => n.cat === 'Farm').length, 0, `${m.match_id} ${heroOf(p)}`);
  }
});

test('every summary point names what it is compared against', () => {
  const ref = {
    Farm: /better than \d+% of .+ games/, Impact: /better than \d+% of .+ games/,
    Laning: /enemy pos \d|lane efficiency|before 10 min/, Timing: /enemy pos \d|pos \d average/,
    Fights: /of your team's kills/, Deaths: /deaths|killed \d+ times/, Vision: /observer wards/,
    Items: /suggested counters|of pos \d games/, Skills: /winning players/, Talents: /than your pick/,
  };
  for (const [m, p, , r] of everyone()) {
    for (const n of [...r.good, ...r.bad]) {
      assert.ok(ref[n.cat], `${m.match_id} ${heroOf(p)}: unknown category ${n.cat}`);
      assert.match(n.text, ref[n.cat], `${m.match_id} ${heroOf(p)}: ${n.cat} — ${n.text}`);
    }
  }
});

test('Turbo match gets the Turbo note', () => {
  const r = review(match('9127441687'), 'Slark');
  assert.match(text(r.cards[0]), /Turbo match/);
});

test('unparsed match: no laning numbers, says it needs a parsed replay', () => {
  const m = match('9127190050');
  assert.equal(m.players[0].purchase_log, undefined);
  for (const p of m.players) {
    const r = analyseMatch(m, p.player_slot, guessPositions(m.players), T, null);
    const page = text(r.cards.join(''));
    assert.doesNotMatch(page, /Last hits \/ denies at 10 min/);
    assert.match(page, /Needs a parsed replay/);
    assert.equal([...r.good, ...r.bad].filter((n) => ['Laning', 'Fights', 'Vision'].includes(n.cat)).length, 0);
  }
});

test('parsed ranked match: header, result and a summary card', () => {
  const r = review(match('9127428140'), 'Dawnbreaker');
  assert.match(text(r.cards[0]), /Dawnbreaker · pos 3 · Win in 29:44/);
  assert.match(text(r.cards[1]), /Summary/);
});

test('talents: no comparison when one option has no STRATZ stats (new talent)', () => {
  const m = match('9039280243');
  const P = guessPositions(m.players), me = m.players.find((p) => heroOf(p) === 'Lion');
  const key = `Lion|${P[me.player_slot]}`;
  const orig = T.talents.get(key);
  // Level 15: keep the option Lion took, replace the other with a talent that has no stats
  const taken = orig.filter((t) => t.tier === '15').find((t) => /Hex Cooldown/.test(t.talent));
  T.talents.set(key, [...orig.filter((t) => t.tier !== '15'), taken,
    { ...taken, talent: 'New talent', talent_id: '1999', games: '0', win_rate: '', pick_rate_in_tier: '' }]);
  try {
    const r = analyseMatch(m, me.player_slot, P, T, abil);
    assert.equal(r.bad.filter((n) => n.cat === 'Talents' && /level 15/.test(n.text)).length, 0);
    assert.match(text(r.cards.join('')), /Level 15: -2\.0s Hex Cooldown — no comparison, STRATZ has no stats yet/);
  } finally { T.talents.set(key, orig); }
});

test('summary shows every point that applies, with counts', () => {
  for (const [m, p, , r] of everyone()) {
    const card = text(r.cards[1]);
    for (const n of [...r.good, ...r.bad]) assert.ok(card.includes(text(n.text)), `${m.match_id} ${heroOf(p)}: missing "${n.text}"`);
    if (r.good.length) assert.match(card, new RegExp(`What went well \\(${r.good.length}\\)`));
    if (r.bad.length) assert.match(card, new RegExp(`What to improve \\(${r.bad.length}\\)`));
  }
});

test('other boots are not called a skipped core item', () => {
  // Find a player who bought some boots, then make a different boots their core item
  for (const [m, p, P] of everyone()) {
    const hero = heroOf(p), pos = String(P[p.player_slot]);
    const mine = (p.purchase_log || []).map((e) => T.itemByKey[e.key]).find((n) => n && vm.runInContext('isBoots', ctx)(n));
    const b = T.build.find((r) => r.hero === hero && r.pos === pos);
    if (!mine || !b) continue;
    const other = mine === 'Arcane Boots' ? 'Phase Boots' : 'Arcane Boots';
    const T2 = { ...T, build: T.build.map((r) => (r === b ? { ...r, core_items: `${other} (8m) > ${r.core_items}` } : r)),
      itemRows: [...T.itemRows, { hero, pos, item: other, pick_rate: '0.7', avg_minute: '8', lift: '0' }] };
    const out = text(analyseMatch(m, p.player_slot, P, T2, abil).cards.join(' '));
    assert.ok(!out.includes(`${other}: not bought`), out);
    assert.ok(out.includes(`${mine} instead of ${other}`));
    return;
  }
  assert.fail('no saved match has a player with boots in the purchase log');
});

test('unparsed match: cheap items (maybe sold) and upgraded items are not called skipped', () => {
  const m = match('9127190050');
  const P = guessPositions(m.players);
  for (const p of m.players) {
    const hero = heroOf(p), pos = String(P[p.player_slot]);
    const b = T.build.find((r) => r.hero === hero && r.pos === pos);
    const finals = ['item_0', 'item_1', 'item_2', 'item_3', 'item_4', 'item_5'].map((k) => T.itemById[p[k]]).filter(Boolean);
    const big = finals.find((n) => (T.itemCost[n] || 0) >= 2000);
    if (!b || !big || finals.includes('Magic Wand') || finals.includes('Maelstrom')) continue;
    // Pretend the usual build has a Wand and a Maelstrom, and that Maelstrom upgrades into an item this player owns
    const T2 = { ...T, itemInto: { Maelstrom: [big] },
      build: T.build.map((r) => (r === b ? { ...r, core_items: 'Magic Wand (3m) > Maelstrom (12m)' } : r)),
      itemRows: [...T.itemRows, { hero, pos, item: 'Magic Wand', pick_rate: '0.8', avg_minute: '3', lift: '0' },
        { hero, pos, item: 'Maelstrom', pick_rate: '0.8', avg_minute: '12', lift: '0' }] };
    const r = analyseMatch(m, p.player_slot, P, T2, abil);
    const bad = r.bad.map((n) => n.text).join(' | ');
    assert.doesNotMatch(bad, /skipped Magic Wand/);
    assert.doesNotMatch(bad, /skipped Maelstrom/);
    assert.match(text(r.cards.join(' ')), new RegExp(`Maelstrom : built into ${big.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    // With nothing owned that it builds into, an expensive item is still flagged
    const T3 = { ...T2, itemInto: {} };
    if (m.duration / 60 > 17) assert.match(analyseMatch(m, p.player_slot, P, T3, abil).bad.map((n) => n.text).join(' | '), /skipped Maelstrom/);
    return;
  }
  assert.fail('no player in the unparsed match fits this test');
});
