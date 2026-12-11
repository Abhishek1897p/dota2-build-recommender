// Tests for docs/live-core.js with a helper state (same shape as helper/state.go State)
// and the frozen site data from tests/review/data. Run: node --test "tests/live/*.test.js"
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ctx = vm.createContext({ console });
for (const f of ['shared.js', 'review-core.js', 'live-core.js']) {
  const file = path.join(__dirname, '..', '..', 'docs', f);
  vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
}
const { reviewTables, liveAdvice, nextItemText, defaultPos, parseCSV } = ctx;
const DATA = path.join(__dirname, '..', 'review', 'data');
const consts = JSON.parse(fs.readFileSync(path.join(DATA, 'constants.json'), 'utf8'));
const files = fs.readdirSync(DATA).filter((f) => f !== 'constants.json').map((f) => JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8')));
const rowsOf = (t) => files.flatMap((x) => (x[t] ? parseCSV(x[t]) : []));
const T = { ...reviewTables(rowsOf), heroByNpc: {}, itemByKey: {}, posShare: { Lion: { 4: 0.3, 5: 0.6 } } };
for (const h of Object.values(consts.heroes)) T.heroByNpc[h.name] = h.localized_name;
for (const [k, it] of Object.entries(consts.items)) T.itemByKey[k] = it.dname;
const state = JSON.parse(fs.readFileSync(path.join(__dirname, 'state_lion.json'), 'utf8'));

test('default position is the hero\'s most played one', () => {
  assert.equal(defaultPos('Lion', T), '5');
  assert.equal(defaultPos('Nobody', T), '1');
});

test('core items: bought ones are done with their time, the next one is the first not bought', () => {
  const a = liveAdvice(state, T, '4');
  assert.equal(a.hero, 'Lion');
  assert.ok(a.coreKnown);
  const blink = a.core.find((c) => c.item === 'Blink Dagger');
  assert.equal(blink.state, 'done');
  assert.equal(blink.at, 725);
  assert.ok(a.next && a.next.state !== 'done');
  assert.equal(a.core.findIndex((c) => c.state !== 'done'), a.core.indexOf(a.next));
});

test('late, due and later follow the clock against the position average', () => {
  const a = liveAdvice(state, T, '4');
  for (const c of a.core.filter((x) => x.state !== 'done' && x.avg !== null)) {
    const m = state.clock / 60;
    const want = m > c.avg + 3 ? 'late' : m >= c.avg - 3 ? 'due' : 'later';
    assert.equal(c.state, want, `${c.item}: avg ${c.avg}, clock ${m}`);
  }
});

test('the next-item line names the position and its average', () => {
  const a = liveAdvice(state, T, '4');
  assert.match(nextItemText(a), /^Next core item: .+ pos 4 players finish it around \d+ min/);
  assert.equal(nextItemText(liveAdvice({ ...state, hero: '' }, T, '4')), 'Waiting for your hero…');
});

test('any boots fill a boots core item', () => {
  const b = T.build.find((r) => r.hero === 'Lion' && r.pos === '4');
  const T2 = { ...T, build: T.build.map((r) => (r === b ? { ...r, core_items: 'Arcane Boots (9m) > ' + r.core_items } : r)) };
  const without = liveAdvice({ ...state, items: [], backpack: [], bought: {} }, T2, '4');
  const arcane = without.core.find((c) => c.item === 'Arcane Boots');
  assert.ok(arcane);
  assert.notEqual(arcane.state, 'done');
  const withPhase = liveAdvice({ ...state, items: ['phase_boots'], bought: { phase_boots: 400 } }, T2, '4');
  const slot = withPhase.core.find((c) => c.item === 'Phase Boots');
  assert.deepEqual([slot.state, slot.at], ['done', 400]);
  assert.ok(!withPhase.core.some((c) => c.item === 'Arcane Boots'));
});

test('a core item not bought is dropped after its time window (10 -> 15, 20 -> 30, 30 -> 45 min)', () => {
  assert.deepEqual([3, 10, 12, 20, 23, 30, 33].map((m) => vm.runInContext('showUntil', ctx)(m)), [15, 15, 30, 30, 45, 45, 60]);
  const b = T.build.find((r) => r.hero === 'Lion' && r.pos === '4');
  const noBuild = Object.fromEntries(Array.from({ length: 10 }, (_, i) => ['item_' + (i + 1), '']));
  const T2 = { ...T, build: T.build.map((r) => (r === b ? { ...r, ...noBuild, core_items: 'Magic Wand (4m) > Glimmer Cape (22m)' } : r)),
    itemRows: [...T.itemRows.filter((r) => !(r.hero === 'Lion' && r.pos === '4')),
      { hero: 'Lion', pos: '4', item: 'Magic Wand', avg_minute: '4' }, { hero: 'Lion', pos: '4', item: 'Glimmer Cape', avg_minute: '22' }] };
  const at = (min) => liveAdvice({ ...state, clock: min * 60, items: [], backpack: [], bought: {} }, T2, '4');
  assert.equal(at(14).core[0].state, 'late');                       // Wand (4 min): still shown at 14 min
  assert.equal(at(16).core[0].state, 'dropped');                    // gone after 15 min
  assert.equal(at(16).next.item, 'Glimmer Cape');
  assert.equal(at(46).next, null);                                  // Glimmer (22 min) gone after 45
  assert.equal(nextItemText(at(46)), 'No more items to suggest at this point of the game.');
  const bought = liveAdvice({ ...state, clock: 50 * 60, items: ['magic_wand'], bought: { magic_wand: 200 } }, T2, '4');
  assert.equal(bought.core[0].state, 'done');                       // bought items always stay
});

test('after the core: the rest of the build and late items (Aghanim\'s first) keep coming', () => {
  const b = T.build.find((r) => r.hero === 'Lion' && r.pos === '4');
  const T2 = { ...T, build: T.build.map((r) => (r === b ? { ...r, ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => ['item_' + (i + 1), ''])), core_items: 'Blink Dagger (12m)', item_1: 'Blink Dagger (12m)', item_2: 'Glimmer Cape (22m)' } : r)),
    itemRows: [...T.itemRows.filter((r) => !(r.hero === 'Lion' && r.pos === '4')),
      { hero: 'Lion', pos: '4', item: 'Blink Dagger', avg_minute: '12', category: 'Core', pick_rate: '0.8' },
      { hero: 'Lion', pos: '4', item: 'Glimmer Cape', avg_minute: '22', category: 'Situational', pick_rate: '0.3' },
      { hero: 'Lion', pos: '4', item: 'Refresher Orb', avg_minute: '45', category: 'Luxury', pick_rate: '0.05' },
      { hero: 'Lion', pos: '4', item: "Aghanim's Scepter", avg_minute: '38', category: 'Luxury', pick_rate: '0.03' }] };
  const a = liveAdvice({ ...state, clock: 25 * 60, items: ['blink', 'glimmer_cape'], bought: { blink: 700, glimmer_cape: 1300 } }, T2, '4');
  assert.deepEqual(JSON.parse(JSON.stringify(a.core.map((c) => [c.item, c.kind]))), [['Blink Dagger', 'core'], ['Glimmer Cape', 'build'], ["Aghanim's Scepter", 'late'], ['Refresher Orb', 'late']]);
  assert.equal(a.next.item, "Aghanim's Scepter");
  assert.match(nextItemText(a), /^Next late item: Aghanim's Scepter/);
});

test('an item built into a bigger one you own counts as done', () => {
  const T2 = { ...T, itemInto: { Perseverance: ['Battle Fury'], 'Void Stone': ['Perseverance'] } };
  const b = T.build.find((r) => r.hero === 'Lion' && r.pos === '4');
  const T3 = { ...T2, build: T.build.map((r) => (r === b ? { ...r, core_items: 'Void Stone (8m) > Perseverance (12m)' } : r)) };
  const a = liveAdvice({ ...state, clock: 20 * 60, items: ['bfury'], bought: { bfury: 900 } }, T3, '4');
  for (const n of ['Void Stone', 'Perseverance']) {
    const c = a.core.find((x) => x.item === n);
    assert.deepEqual([c.state, c.into, c.at], ['done', 'Battle Fury', 900]);
  }
});

test('slots full: sell or backpack the cheapest held item; Shard and upgrades need no slot and go first', () => {
  const T2 = { ...T, itemCost: { 'Magic Wand': 450, 'Tranquil Boots': 925, 'Blink Dagger': 2250, 'Glimmer Cape': 1950, 'Force Staff': 2200, 'Ghost Scepter': 1500 },
    itemInto: { 'Force Staff': ['Hurricane Pike'], 'Dragon Lance': ['Hurricane Pike'] },
    finalRows: [{ hero: 'Lion', pos: '4', item: 'Blink Dagger', held_share: '0.9' }, { hero: 'Lion', pos: '4', item: 'Magic Wand', held_share: '0.2' }] };
  const full = { ...state, items: ['blink', 'magic_wand', 'tranquil_boots', 'glimmer_cape', 'force_staff', 'ghost'] };
  const room = vm.runInContext('makeRoom', ctx);
  assert.equal(room(full, T2, 'Lion', '4', 'Aether Lens').item, 'Magic Wand');      // cheapest first
  assert.equal(room(state, T2, 'Lion', '4', 'Aether Lens'), null);                  // a slot is free
  assert.equal(room(full, T2, 'Lion', '4', "Aghanim's Shard"), null);               // the Shard has its own slot
  assert.equal(room(full, T2, 'Lion', '4', 'Hurricane Pike'), null);                // built from the held Force Staff
  // Next item with full slots: the Shard / an upgrade of something held comes before an item needing a slot
  const b = T.build.find((r) => r.hero === 'Lion' && r.pos === '4');
  const noBuild = Object.fromEntries(Array.from({ length: 10 }, (_, i) => ['item_' + (i + 1), '']));
  const T3 = { ...T2, build: T.build.map((r) => (r === b ? { ...r, ...noBuild, core_items: 'Aether Lens (25m) > Hurricane Pike (30m)' } : r)),
    itemRows: [...T.itemRows.filter((r) => !(r.hero === 'Lion' && r.pos === '4')), { hero: 'Lion', pos: '4', item: 'Aether Lens', avg_minute: '25' }, { hero: 'Lion', pos: '4', item: 'Hurricane Pike', avg_minute: '30' }] };
  const a = liveAdvice({ ...full, clock: 24 * 60 }, T3, '4');
  assert.equal(a.next.item, 'Hurricane Pike');
  assert.equal(a.room, null);
  assert.equal(vm.runInContext('needsSlot', ctx)(full, T3, 'Aether Lens'), true);
});

test('talent: said one level early, best win rate, skipped once picked', () => {
  const rows = [{ hero: 'Lion', pos: '4', tier: '10', talent: 'A', games: '100', win_rate: '0.52' }, { hero: 'Lion', pos: '4', tier: '10', talent: 'B', games: '100', win_rate: '0.55' },
    { hero: 'Lion', pos: '4', tier: '15', talent: 'C', games: '0', win_rate: '' }, { hero: 'Lion', pos: '4', tier: '15', talent: 'D', games: '50', win_rate: '0.5' }];
  const T2 = { ...T, talents: new Map([['Lion|4', rows]]) };
  const tip = vm.runInContext('talentTip', ctx);
  assert.equal(tip({ level: 8 }, T2, 'Lion', '4'), null);
  assert.equal(tip({ level: 9 }, T2, 'Lion', '4').talent, 'B');
  assert.equal(tip({ level: 14, talents: [2] }, T2, 'Lion', '4').talent, 'D');   // 10 done; 15 only D has stats
  assert.equal(tip({ level: 12, talents: [1] }, T2, 'Lion', '4'), null);         // 10 done, 15 not close yet
  const said = new Set();
  const a = { phase: 'playing', core: [], next: null, talent: { tier: 10, talent: 'B' }, neutral: null };
  assert.deepEqual([...vm.runInContext('spokenTips', ctx)(null, a, said)], ['Level 10 talent coming up: take B.']);
  assert.equal(vm.runInContext('spokenTips', ctx)(null, a, said).length, 0);     // once
});

test('neutral: best per tier by clock, and how the held one compares', () => {
  const rows = [{ hero: 'Lion', pos: '4', tier: '2', kind: 'artifact', item: 'Imp Claw', lift_vs_tier: '0.04' }, { hero: 'Lion', pos: '4', tier: '2', kind: 'artifact', item: 'Safety Bubble', lift_vs_tier: '-0.02' },
    { hero: 'Lion', pos: 'any', tier: '2', kind: 'enchantment', item: 'Nimble', lift_vs_tier: '0.02' }];
  const T2 = { ...T, neutral: new Map([['Lion|4', rows.slice(0, 2)], ['Lion|any', rows.slice(2)]]), itemByKey: { ...T.itemByKey, safety_bubble: 'Safety Bubble', enhancement_nimble: 'Nimble' } };
  const nt = vm.runInContext('neutralTip', ctx)({ clock: 16 * 60, neutral: 'safety_bubble', enchant: 'enhancement_nimble' }, T2, 'Lion', '4');
  assert.equal(nt.tier, 2); assert.equal(nt.artifact, 'Imp Claw'); assert.equal(nt.enchant, 'Nimble');
  assert.equal(nt.have, 'Safety Bubble'); assert.ok(Math.abs(nt.rank - 0.06) < 1e-9);
  const lines = [...vm.runInContext('spokenTips', ctx)(null, { phase: 'playing', core: [], next: null, talent: null, neutral: nt }, new Set())];
  assert.deepEqual(lines, ['Tier 2 neutrals are open. When you craft, look for Imp Claw, and enchant with Nimble.']);   // once, before the pick; nothing after
});

test('GSI config file points Dota at the relay once a minute with the key', () => {
  const t = vm.runInContext('gsiConfigText', ctx)('https://relay.example', 'ABCD2345', 'k3y');
  assert.match(t, /"uri"\s+"https:\/\/relay\.example\/gsi\/ABCD2345"/);
  assert.match(t, /"throttle"\s+"60\.0"/);
  assert.match(t, /"heartbeat"\s+"60\.0"/);
  assert.match(t, /"token"\s+"k3y"/);
  for (const k of ['map', 'player', 'hero', 'abilities', 'items']) assert.match(t, new RegExp(`"${k}"\\s+"1"`));
});

test('spoken tips: next item once, due once, done with timing, nothing outside a game', () => {
  const inner = vm.runInContext('spokenTips', ctx), spokenTips = (...x) => [...inner(...x)];   // copy: arrays from the sandbox are another realm
  const core = (states) => states.map(([item, state, avg, at]) => ({ item, state, avg, at: at ?? null }));
  const adv = (phase, c) => ({ phase, core: c, next: c.find((x) => x.state !== 'done' && x.state !== 'dropped') || null });
  const said = new Set();
  const a1 = adv('playing', core([['Magic Wand', 'due', 4], ['Glimmer Cape', 'later', 18]]));
  assert.deepEqual(spokenTips(null, a1, said), ['Next item: Magic Wand, usually at 4 minutes.', 'Magic Wand is due about now.']);
  assert.deepEqual(spokenTips(a1, a1, said), []);                        // nothing new: silent
  const a2 = adv('playing', core([['Magic Wand', 'done', 4, 360], ['Glimmer Cape', 'later', 18]]));
  assert.deepEqual(spokenTips(a1, a2, said), ['Magic Wand done, 2 minutes behind usual.', 'Next item: Glimmer Cape, usually at 18 minutes.']);
  const a3 = adv('playing', core([['Magic Wand', 'done', 4, 360], ['Glimmer Cape', 'late', 18]]));
  assert.deepEqual(spokenTips(a2, a3, said), ['Glimmer Cape is getting late.']);
  assert.deepEqual(spokenTips(null, adv('strategy', a1.core), new Set()), []);   // not in a game
});
