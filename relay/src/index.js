// Live relay: the PC helper posts a small game state, the phone reads it by pairing code.
// One Durable Object per pairing code holds only the latest state. The game state is
// erased 6 hours after the last update; the pairing itself (code + hashed key) is
// deleted after 30 days without updates, so a phone stays paired between sessions.
// No accounts, no names, no Steam ids.
//
//   POST /pair             -> { code, key }      new pairing (helper, once)
//   PUT  /state/<code>     body: state JSON      helper update; header "Authorization: Bearer <key>"
//   GET  /state/<code>     -> { v, t, state }    phone read; 404 if unknown or expired
//   POST /gsi/<code>       body: Dota's GSI payload, key in auth.token. For players without the
//                          helper: the site gives them a GSI config file pointing here. The relay
//                          trims the payload like the helper does and stores the same state.
//
// The key is a random secret only the helper holds; the code is what the user types or scans.

import { toState } from './gsi.js';

const ALLOWED_ORIGINS = ['https://itemancer.github.io', 'https://abhishek1897p.github.io'];   // old address kept while it redirects
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // no 0/O, 1/I/L
const CODE_LEN = 8;
const STATE_TTL_MS = 6 * 60 * 60 * 1000;          // game state kept this long after the last update
const PAIR_TTL_MS = 30 * 24 * 60 * 60 * 1000;     // pairing kept this long without updates
const MAX_BODY = 16 * 1024;                                 // a state is ~1-3 KB
const MAX_GSI = 128 * 1024;                                 // a raw GSI payload is ~5-30 KB

function randomCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LEN));
  return [...bytes].map((b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
}
function randomKey() {
  return [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function sha256(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function cors(req) {
  const origin = req.headers.get('Origin');
  return ALLOWED_ORIGINS.includes(origin)
    ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Vary': 'Origin' }
    : {};
}
const json = (body, status, req) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors(req) } });

// Timer: GitHub's own schedules are "best effort" and were skipped or hours late on busy days,
// so Cloudflare's cron starts the data workflows (wrangler.toml [triggers]).
// Needs the secret GH_DISPATCH_TOKEN: a fine-grained token for this repo with Actions read and write.
const REPO = 'itemancer/itemancer.github.io';
export const CRON_WORKFLOWS = { '47 */2 * * *': 'collect.yml', '17 */6 * * *': 'extract.yml' };

export async function startWorkflow(cron, env, fetchFn = fetch) {
  const wf = CRON_WORKFLOWS[cron];
  if (!wf) return 'unknown cron ' + cron;
  if (!env.GH_DISPATCH_TOKEN) return 'GH_DISPATCH_TOKEN is not set';
  const r = await fetchFn(`https://api.github.com/repos/${REPO}/actions/workflows/${wf}/dispatches`, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env.GH_DISPATCH_TOKEN, Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'itemancer-relay-timer', 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref: 'main' }),
  });
  return r.status === 204 ? 'started ' + wf : `GitHub answered ${r.status} for ${wf}`;
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(startWorkflow(event.cron, env).then((m) => console.log(m)));
  },

  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
    if (url.pathname === '/' ) return json({ ok: true, service: 'dota2-live-relay' }, 200, req);

    if (url.pathname === '/pair' && req.method === 'POST') {
      for (let i = 0; i < 5; i++) {
        const code = randomCode(), key = randomKey();
        const stub = env.PAIRS.get(env.PAIRS.idFromName(code));
        const r = await stub.fetch('https://do/init', { method: 'POST', body: JSON.stringify({ keyHash: await sha256(key) }) });
        if (r.status === 201) return json({ code, key }, 201, req);
      }
      return json({ error: 'try again' }, 503, req);
    }

    const g = url.pathname.match(/^\/gsi\/([A-Z2-9]{8})$/);
    if (g && req.method === 'POST') {
      const body = await req.text();
      if (body.length > MAX_GSI) return json({ error: 'too large' }, 413, req);
      let payload;
      try { payload = JSON.parse(body); } catch { return json({ error: 'bad json' }, 400, req); }
      const key = String((payload.auth && payload.auth.token) || '');
      delete payload.auth;
      const stub = env.PAIRS.get(env.PAIRS.idFromName(g[1]));
      const r = await stub.fetch('https://do/gsi', { method: 'POST', body: JSON.stringify({ keyHash: await sha256(key), payload }) });
      if (r.status !== 200) return new Response(null, { status: r.status });
      const { parse } = await r.json();
      // Game over: ask OpenDota to parse the match (what the helper does), once per match
      if (parse && ctx) ctx.waitUntil(fetch(`https://api.opendota.com/api/request/${parse}`, { method: 'POST' }).catch(() => {}));
      return new Response(null, { status: 200 });
    }

    const m = url.pathname.match(/^\/state\/([A-Z2-9]{8})$/);
    if (!m) return json({ error: 'not found' }, 404, req);
    const stub = env.PAIRS.get(env.PAIRS.idFromName(m[1]));
    if (req.method === 'GET') return withCors(await stub.fetch('https://do/state'), req);
    if (req.method === 'PUT') {
      const len = +(req.headers.get('Content-Length') || 0);
      if (len > MAX_BODY) return json({ error: 'too large' }, 413, req);
      const body = await req.text();
      if (body.length > MAX_BODY) return json({ error: 'too large' }, 413, req);
      try { JSON.parse(body); } catch { return json({ error: 'bad json' }, 400, req); }
      const key = (req.headers.get('Authorization') || '').replace(/^Bearer /, '');
      return stub.fetch('https://do/state', { method: 'PUT', body: JSON.stringify({ keyHash: await sha256(key), state: body }) });
    }
    return json({ error: 'method not allowed' }, 405, req);
  },
};

async function withCors(res, req) {
  const h = new Headers(res.headers);
  for (const [k, v] of Object.entries(cors(req))) h.set(k, v);
  return new Response(res.body, { status: res.status, headers: h });
}

// One object per pairing code. Storage: "keyHash", "rec" = { v, t, state } (state as JSON text),
// "parsed" (last match sent to OpenDota). Older pairings may still have v, t and state as separate
// keys; they are read once and rewritten as "rec". Alarm 1 (6 h after the last write) erases the
// state; alarm 2 (30 days after it) deletes the pairing.
//
// Writes are kept low (the free plan allows 100,000 rows written a day): the latest state lives in
// memory and is served from there; it is saved only when something real changes (items, level,
// phase...), or once a minute (SAVE_EVERY_MS) for the clock and gold. Dota sends every 15 s, so most
// updates write nothing. The 6-hour alarm is moved at most once an hour.
const SAVE_EVERY_MS = 60 * 1000;
const ALARM_SLACK_MS = 60 * 60 * 1000;
const signature = (text) => {   // what counts as a real change: everything except the ticking numbers
  try { const { clock, gold, gpm, xpm, lh, dn, ...rest } = JSON.parse(text) || {}; return JSON.stringify(rest); } catch (e) { return text; }
};

export class Pair {
  constructor(ctx) { this.ctx = ctx; this.keyHash = undefined; this.rec = undefined; this.savedAt = 0; this.savedSig = null; this.alarmAt = 0; }

  async load() {
    const s = this.ctx.storage;
    if (this.keyHash === undefined) this.keyHash = (await s.get('keyHash')) || null;
    if (this.rec === undefined) {
      const rec = await s.get('rec');
      this.rec = rec || { v: (await s.get('v')) || 0, t: (await s.get('t')) || 0, state: (await s.get('state')) || null };
      this.savedSig = this.rec.state ? signature(this.rec.state) : null;
      this.savedAt = rec ? Date.now() : 0;   // an old-style record gets rewritten on the next update
    }
  }

  async write(stateText) {
    const s = this.ctx.storage, now = Date.now();
    this.rec = { v: (this.rec.v || 0) + 1, t: now, state: stateText };
    const sig = stateText ? signature(stateText) : null;
    if (sig !== this.savedSig || now - this.savedAt >= SAVE_EVERY_MS) {
      await s.put('rec', this.rec);
      this.savedAt = now; this.savedSig = sig;
    }
    if (now + STATE_TTL_MS - this.alarmAt > ALARM_SLACK_MS) {
      this.alarmAt = now + STATE_TTL_MS;
      await s.setAlarm(this.alarmAt);
    }
    return this.rec.v;
  }

  async fetch(req) {
    const s = this.ctx.storage;
    const url = new URL(req.url);
    await this.load();
    if (url.pathname === '/init') {
      if (this.keyHash) return new Response('taken', { status: 409 });
      const { keyHash } = await req.json();
      this.keyHash = keyHash;
      this.rec = { v: 0, t: Date.now(), state: null };
      await s.put({ keyHash, rec: this.rec });
      this.savedAt = Date.now(); this.savedSig = null;
      this.alarmAt = Date.now() + STATE_TTL_MS;
      await s.setAlarm(this.alarmAt);
      return new Response('ok', { status: 201 });
    }
    if (!this.keyHash) return Response.json({ error: 'unknown or expired code' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    if (req.method === 'GET') {
      const { v, t, state } = this.rec;
      return Response.json({ v, t, state: state ? JSON.parse(state) : null }, { headers: { 'Cache-Control': 'no-store' } });
    }
    const body = await req.json();
    if (body.keyHash !== this.keyHash) return Response.json({ error: 'wrong key' }, { status: 403 });
    if (url.pathname === '/gsi') {   // raw GSI from Dota: trim it here, keeping "bought" times from last time
      const state = toState(body.payload, this.rec.state ? JSON.parse(this.rec.state) : null);
      let parse = null;
      if (state.phase === 'postgame' && state.match_id && (await s.get('parsed')) !== state.match_id) {
        parse = state.match_id;
        await s.put('parsed', parse);
      }
      const v = await this.write(JSON.stringify(state));
      return Response.json({ v, parse });
    }
    const v = await this.write(body.state);
    return Response.json({ v });
  }

  async alarm() {
    const s = this.ctx.storage;
    await this.load();
    const last = this.rec.t || 0;
    if (Date.now() - last >= PAIR_TTL_MS) { this.keyHash = null; this.rec = { v: 0, t: 0, state: null }; return s.deleteAll(); }
    this.rec = { ...this.rec, state: null };                       // game state gone after 6 h
    await s.put('rec', this.rec);
    this.savedSig = null; this.savedAt = Date.now();
    this.alarmAt = last + PAIR_TTL_MS;
    await s.setAlarm(this.alarmAt);                                // pairing gone after 30 days idle
  }
}
