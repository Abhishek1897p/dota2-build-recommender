// Relay tests with an in-memory stand-in for Durable Object storage.
// Run: node --test "tests/relay/*.test.js"
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

class FakeStorage {
  constructor() { this.m = new Map(); this.alarm = null; }
  async get(k) { return this.m.get(k); }
  async put(k, v) { if (typeof k === 'object') for (const [a, b] of Object.entries(k)) this.m.set(a, b); else this.m.set(k, v); }
  async setAlarm(t) { this.alarm = t; }
  async deleteAll() { this.m.clear(); }
}
async function load() {
  const mod = await import(path.join(__dirname, '..', '..', 'relay', 'src', 'index.js'));
  const objects = new Map();
  const env = { PAIRS: {
    idFromName: (n) => n,
    get: (id) => { if (!objects.has(id)) objects.set(id, new mod.Pair({ storage: new FakeStorage() })); const o = objects.get(id); return { fetch: (u, init) => o.fetch(new Request(u, init)) }; },
  } };
  const call = (method, p, { body, key, origin } = {}) => mod.default.fetch(new Request('https://relay.test' + p, {
    method, body, headers: { ...(key ? { Authorization: 'Bearer ' + key } : {}), ...(origin ? { Origin: origin } : {}) },
  }), env);
  return { mod, objects, call };
}

test('pair, write with the key, read by code', async () => {
  const { call } = await load();
  const r = await call('POST', '/pair');
  assert.equal(r.status, 201);
  const { code, key } = await r.json();
  assert.match(code, /^[A-Z2-9]{8}$/);
  assert.equal(key.length, 64);
  assert.equal((await call('PUT', '/state/' + code, { key, body: JSON.stringify({ hero: 'Lion' }) })).status, 200);
  const got = await (await call('GET', '/state/' + code)).json();
  assert.deepEqual(got.state, { hero: 'Lion' });
  assert.equal(got.v, 1);
});

test('a wrong key cannot write', async () => {
  const { call } = await load();
  const { code } = await (await call('POST', '/pair')).json();
  assert.equal((await call('PUT', '/state/' + code, { key: 'nope', body: '{"hero":"Pudge"}' })).status, 403);
  assert.equal((await (await call('GET', '/state/' + code)).json()).state, null);
});

test('unknown code is 404; bad codes and bodies are refused', async () => {
  const { call } = await load();
  assert.equal((await call('GET', '/state/ABCDEFGH')).status, 404);
  assert.equal((await call('GET', '/state/abc')).status, 404);
  const { code, key } = await (await call('POST', '/pair')).json();
  assert.equal((await call('PUT', '/state/' + code, { key, body: 'not json' })).status, 400);
  assert.equal((await call('PUT', '/state/' + code, { key, body: JSON.stringify({ x: 'y'.repeat(20000) }) })).status, 413);
});

test('expiry: state erased after 6 h, pairing deleted after 30 idle days', async () => {
  const { call, objects } = await load();
  const { code, key } = await (await call('POST', '/pair')).json();
  await call('PUT', '/state/' + code, { key, body: '{"hero":"Lion"}' });
  const o = objects.get(code);
  await o.alarm();                                                  // the 6-hour alarm
  const after6h = await (await call('GET', '/state/' + code)).json();
  assert.equal(after6h.state, null);                               // game state gone
  assert.equal((await call('PUT', '/state/' + code, { key, body: '{}' })).status, 200);   // still paired
  o.rec = { ...o.rec, t: Date.now() - 31 * 24 * 3600 * 1000 };   // last update 31 days ago
  await o.alarm();                                                  // 30 days idle
  assert.equal((await call('GET', '/state/' + code)).status, 404);
});

test('writes: unchanged updates are kept in memory; real changes and once a minute are saved', async () => {
  const { call, objects } = await load();
  const { code, key } = await (await call('POST', '/pair')).json();
  const o = objects.get(code);
  let puts = 0; const put = o.ctx.storage.put.bind(o.ctx.storage); o.ctx.storage.put = async (...a) => { puts++; return put(...a); };
  const send = (clock, items) => call('PUT', '/state/' + code, { key, body: JSON.stringify({ phase: 'playing', clock, gold: clock, items }) });
  await send(60, ['blink']);                      // first real state: saved
  await send(75, ['blink']); await send(90, ['blink']);   // only the clock moved: memory only
  assert.equal(puts, 1);
  const now = await (await call('GET', '/state/' + code)).json();
  assert.equal(now.state.clock, 90);               // readers still get the latest
  await send(105, ['blink', 'bkb']);              // an item: saved
  assert.equal(puts, 2);
  o.savedAt -= 61 * 1000;                          // a minute later the clock is saved too
  await send(120, ['blink', 'bkb']);
  assert.equal(puts, 3);
  const fresh = new (o.constructor)({ storage: o.ctx.storage });   // object restarted: reads what was saved
  assert.equal((await fresh.fetch(new Request('https://do/state'))).status, 200);
});

test('CORS: only the site may read from a browser', async () => {
  const { call } = await load();
  const { code } = await (await call('POST', '/pair')).json();
  const ok = await call('GET', '/state/' + code, { origin: 'https://itemancer.github.io' });
  assert.equal(ok.headers.get('Access-Control-Allow-Origin'), 'https://itemancer.github.io');
  const other = await call('GET', '/state/' + code, { origin: 'https://evil.example' });
  assert.equal(other.headers.get('Access-Control-Allow-Origin'), null);
});

test('timer starts the right workflow with the token, and says what is missing', async () => {
  const { mod } = await load();
  const sent = [];
  const fake = async (url, init) => { sent.push({ url, init }); return { status: 204 }; };
  assert.equal(await mod.startWorkflow('47 */2 * * *', { GH_DISPATCH_TOKEN: 't0k' }, fake), 'started collect.yml');
  assert.equal(await mod.startWorkflow('17 */6 * * *', { GH_DISPATCH_TOKEN: 't0k' }, fake), 'started extract.yml');
  assert.match(sent[0].url, /\/actions\/workflows\/collect\.yml\/dispatches$/);
  assert.equal(sent[0].init.headers.Authorization, 'Bearer t0k');
  assert.deepEqual(JSON.parse(sent[0].init.body), { ref: 'main' });
  assert.equal(await mod.startWorkflow('47 */2 * * *', {}, fake), 'GH_DISPATCH_TOKEN is not set');
  assert.equal(await mod.startWorkflow('1 2 3 4 5', { GH_DISPATCH_TOKEN: 't' }, fake), 'unknown cron 1 2 3 4 5');
  assert.equal(sent.length, 2);
  // wrangler.toml lists the same crons
  const toml = require('node:fs').readFileSync(path.join(__dirname, '..', '..', 'relay', 'wrangler.toml'), 'utf8');
  for (const c of Object.keys(mod.CRON_WORKFLOWS)) assert.ok(toml.includes(`"${c}"`), c);
});

test('GSI straight from Dota: trimmed like the helper, bought times kept, parse asked once', async () => {
  const { call, objects } = await load();
  const { code, key } = await (await call('POST', '/pair')).json();
  const gsi = (clock, state, items, token = key, heroExtra = {}) => call('POST', '/gsi/' + code, { body: JSON.stringify({
    auth: { token }, provider: { name: 'Dota 2' },
    map: { matchid: '7777', clock_time: clock, game_state: state },
    player: { team_name: 'radiant', kills: 1, deaths: 0, assists: 2, last_hits: 30, denies: 4, gold: 600, gpm: 400, xpm: 450, steamid: '7656119', name: 'Someone' },
    hero: { name: 'npc_dota_hero_lion', level: 6, talent_1: true, ...heroExtra },
    abilities: { ability0: { name: 'lion_impale', level: 2 }, ability1: { name: 'special_bonus_unique_lion', level: 0 } },
    items: { slot0: { name: 'item_magic_wand' }, slot1: { name: items }, slot6: { name: 'item_branches' }, neutral0: { name: 'item_imp_claw' }, neutral1: { name: 'item_enhancement_brawny' } },
  }) });
  assert.equal((await gsi(300, 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS', 'empty', 'wrong')).status, 403);
  assert.equal((await gsi(300, 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS', 'empty')).status, 200);
  assert.equal((await gsi(600, 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS', 'item_blink')).status, 200);
  // Aghanim's Shard is used up on purchase: it shows only as hero.aghanims_shard
  assert.equal((await gsi(700, 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS', 'item_blink', key, { aghanims_shard: true })).status, 200);
  const { state } = await (await call('GET', '/state/' + code)).json();
  assert.equal(state.hero, 'npc_dota_hero_lion');
  assert.deepEqual(state.items, ['magic_wand', 'blink', '', '', '', '']);
  assert.deepEqual(state.backpack, ['branches', '', '']);
  assert.deepEqual([state.neutral, state.enchant], ['imp_claw', 'enhancement_brawny']);
  assert.deepEqual(state.bought, { magic_wand: 300, branches: 300, blink: 600, aghanims_shard: 700 });
  assert.deepEqual(state.abilities, { lion_impale: 2 });
  assert.deepEqual(state.kda, [1, 0, 2]);
  assert.deepEqual(state.talents, [1]);
  assert.ok(!JSON.stringify(state).includes('7656119') && !JSON.stringify(state).includes('Someone'), 'no Steam id or name stored');
  // Game over: the Durable Object says to request a parse, once
  const obj = [...objects.values()][0];
  const end = async () => (await obj.fetch(new Request('https://do/gsi', { method: 'POST', body: JSON.stringify({ keyHash: await sha(key), payload: { map: { matchid: '7777', game_state: 'DOTA_GAMERULES_STATE_POST_GAME', clock_time: 1900 } } }) }))).json();
  assert.equal((await end()).parse, '7777');
  assert.equal((await end()).parse, null);
});

async function sha(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
