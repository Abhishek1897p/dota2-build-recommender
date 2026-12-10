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
  assert.equal(without.core[0].item, 'Arcane Boots');
  assert.notEqual(without.core[0].state, 'done');
  const withPhase = liveAdvice({ ...state, items: ['phase_boots'], bought: { phase_boots: 400 } }, T2, '4');
  assert.deepEqual([withPhase.core[0].item, withPhase.core[0].state, withPhase.core[0].at], ['Phase Boots', 'done', 400]);
});

test('a core item not bought is dropped after its time window (10 -> 15, 20 -> 30, 30 -> 45 min)', () => {
  assert.deepEqual([3, 10, 12, 20, 23, 30, 33].map((m) => vm.runInContext('showUntil', ctx)(m)), [15, 15, 30, 30, 45, 45, 60]);
  const b = T.build.find((r) => r.hero === 'Lion' && r.pos === '4');
  const T2 = { ...T, build: T.build.map((r) => (r === b ? { ...r, core_items: 'Magic Wand (4m) > Glimmer Cape (22m)' } : r)),
    itemRows: [...T.itemRows.filter((r) => !(r.hero === 'Lion' && r.pos === '4' && ['Magic Wand', 'Glimmer Cape'].includes(r.item))),
      { hero: 'Lion', pos: '4', item: 'Magic Wand', avg_minute: '4' }, { hero: 'Lion', pos: '4', item: 'Glimmer Cape', avg_minute: '22' }] };
  const at = (min) => liveAdvice({ ...state, clock: min * 60, items: [], backpack: [], bought: {} }, T2, '4');
  assert.equal(at(14).core[0].state, 'late');                       // Wand (4 min): still shown at 14 min
  assert.equal(at(16).core[0].state, 'dropped');                    // gone after 15 min
  assert.equal(at(16).next.item, 'Glimmer Cape');
  assert.equal(at(46).next, null);                                  // Glimmer (22 min) gone after 45
  assert.equal(nextItemText(at(46)), 'No more core items to suggest at this point of the game.');
  const bought = liveAdvice({ ...state, clock: 50 * 60, items: ['magic_wand'], bought: { magic_wand: 200 } }, T2, '4');
  assert.equal(bought.core[0].state, 'done');                       // bought items always stay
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
