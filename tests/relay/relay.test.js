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
  await o.ctx.storage.put('t', Date.now() - 31 * 24 * 3600 * 1000);
  await o.alarm();                                                  // 30 days idle
  assert.equal((await call('GET', '/state/' + code)).status, 404);
});

test('CORS: only the site may read from a browser', async () => {
  const { call } = await load();
  const { code } = await (await call('POST', '/pair')).json();
  const ok = await call('GET', '/state/' + code, { origin: 'https://abhishek1897p.github.io' });
  assert.equal(ok.headers.get('Access-Control-Allow-Origin'), 'https://abhishek1897p.github.io');
  const other = await call('GET', '/state/' + code, { origin: 'https://evil.example' });
  assert.equal(other.headers.get('Access-Control-Allow-Origin'), null);
});
