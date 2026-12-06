// Tests for worker/index.js: Google token checks, sessions, saved records, and
// request guards. D1 is stood in for by Node's built-in SQLite with the real
// migration applied; Google's key endpoint is replaced by a local test key.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import worker, {resetKeyCache, cleanPrior} from '../../worker/index.js';

const ORIGIN = 'https://txprotest.example';
const CLIENT_ID = 'test-client.apps.googleusercontent.com';

function d1() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../../worker/migrations/0001_accounts.sql', import.meta.url), 'utf8'));
  const stmt = (sql, args = []) => ({
    sql, args,
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({results: db.prepare(sql).all(...args)}),
    run: async () => ({meta: {changes: db.prepare(sql).run(...args).changes}}),
  });
  return {
    raw: db,
    prepare: sql => stmt(sql),
    batch: async list => {
      db.exec('BEGIN');
      try { for (const s of list) db.prepare(s.sql).run(...s.args); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
      return [];
    },
  };
}

const b64 = buf => Buffer.from(buf).toString('base64url');
const keys = await crypto.subtle.generateKey(
  {name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256'}, true, ['sign', 'verify']);
const other = await crypto.subtle.generateKey(
  {name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256'}, true, ['sign', 'verify']);
const jwk = {...await crypto.subtle.exportKey('jwk', keys.publicKey), kid: 'k1', use: 'sig', alg: 'RS256'};

let certFetches = 0;
globalThis.fetch = async url => {
  assert.equal(url, 'https://www.googleapis.com/oauth2/v3/certs');
  certFetches++;
  return new Response(JSON.stringify({keys: [jwk]}), {headers: {'Cache-Control': 'public, max-age=600'}});
};

async function token(claims = {}, {key = keys.privateKey, kid = 'k1', alg = 'RS256'} = {}) {
  const now = Math.floor(Date.now() / 1000);
  const body = {iss: 'https://accounts.google.com', aud: CLIENT_ID, sub: '1234567890', email: 'owner@example.com',
    email_verified: true, iat: now, exp: now + 3600, ...claims};
  const head = b64(JSON.stringify({alg, kid, typ: 'JWT'})) + '.' + b64(JSON.stringify(body));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(head));
  return head + '.' + b64(sig);
}

function makeEnv(extra = {}) {
  return {DB: d1(), GOOGLE_CLIENT_ID: CLIENT_ID, ASSETS: {fetch: async () => new Response('asset')}, ...extra};
}

async function call(env, method, path, {body, cookie, origin = ORIGIN, type = 'application/json'} = {}) {
  const headers = {};
  if (origin) headers.Origin = origin;
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers['Content-Type'] = type;
  const r = await worker.fetch(new Request(ORIGIN + path, {method, headers, body: body === undefined ? undefined : JSON.stringify(body)}), env);
  const text = await r.text();
  let data = text;
  try { data = JSON.parse(text); } catch (e) { /* asset */ }
  return {status: r.status, data, setCookie: r.headers.get('Set-Cookie'), cache: r.headers.get('Cache-Control')};
}

async function signIn(env, claims) {
  const r = await call(env, 'POST', '/api/auth/google', {body: {credential: await token(claims)}});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.setCookie.split(';')[0];
}

const tests = {
  async 'non-API paths are served from the static assets'() {
    const r = await call(makeEnv(), 'GET', '/faq.html');
    assert.equal(r.data, 'asset');
  },

  async 'sign-in is reported off without a client ID or database'() {
    assert.deepEqual((await call(makeEnv({GOOGLE_CLIENT_ID: ''}), 'GET', '/api/me')).data, {enabled: false});
    assert.deepEqual((await call(makeEnv({DB: undefined}), 'GET', '/api/me')).data, {enabled: false});
    assert.equal((await call(makeEnv({GOOGLE_CLIENT_ID: ''}), 'GET', '/api/prior')).status, 404);
  },

  async 'a valid Google token signs in and sets a secure session cookie'() {
    const env = makeEnv();
    const me0 = await call(env, 'GET', '/api/me');
    assert.deepEqual(me0.data, {enabled: true, client_id: CLIENT_ID, user: null});
    assert.equal(me0.cache, 'no-store');
    const r = await call(env, 'POST', '/api/auth/google', {body: {credential: await token()}});
    assert.equal(r.status, 200);
    assert.deepEqual(r.data, {user: {email: 'owner@example.com'}});
    assert.match(r.setCookie, /^__Host-txp_sid=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax$/);
    const me = await call(env, 'GET', '/api/me', {cookie: r.setCookie.split(';')[0]});
    assert.deepEqual(me.data.user, {email: 'owner@example.com'});
    // Only a hash of the token is stored.
    const raw = r.setCookie.split(';')[0].split('=')[1];
    const row = env.DB.raw.prepare('SELECT token_hash FROM sessions').get();
    assert.notEqual(row.token_hash, raw);
    assert.equal(row.token_hash.length, 64);
  },

  async 'signing in again keeps one user and updates the email'() {
    const env = makeEnv();
    await signIn(env);
    await signIn(env, {email: 'new@example.com'});
    const users = env.DB.raw.prepare('SELECT google_sub, email FROM users').all();
    assert.equal(users.length, 1);
    assert.equal(users[0].email, 'new@example.com');
  },

  async 'tokens that are forged, expired, for another app or unverified are refused'() {
    const env = makeEnv();
    const now = Math.floor(Date.now() / 1000);
    const bad = [
      await token({}, {key: other.privateKey}),
      await token({aud: 'someone-else.apps.googleusercontent.com'}),
      await token({iss: 'https://evil.example'}),
      await token({exp: now - 10}),
      await token({iat: now + 3600}),
      await token({email_verified: false}),
      await token({}, {kid: 'unknown'}),
      await token({}, {alg: 'none'}),
      'not.a.jwt',
      'garbage',
    ];
    for (const credential of bad) {
      const r = await call(env, 'POST', '/api/auth/google', {body: {credential}});
      assert.equal(r.status, 401, credential.slice(0, 40));
      assert.equal(r.setCookie, null);
    }
    // A tampered payload with the original signature fails too.
    const [h, , s] = (await token()).split('.');
    const forged = h + '.' + b64(JSON.stringify({iss: 'accounts.google.com', aud: CLIENT_ID, sub: 'x', email: 'a@b.c', email_verified: true, exp: now + 60})) + '.' + s;
    assert.equal((await call(env, 'POST', '/api/auth/google', {body: {credential: forged}})).status, 401);
    assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM users').get().n, 0);
  },

  async 'Google keys are cached between sign-ins'() {
    resetKeyCache();
    certFetches = 0;
    const env = makeEnv();
    await signIn(env);
    await signIn(env);
    assert.equal(certFetches, 1);
  },

  async 'changes are refused from other sites or without JSON'() {
    const env = makeEnv();
    const cookie = await signIn(env);
    const rec = {data: {choice: 'order', year: 2026, by: 'board', value: '804000', hearing: ''}};
    assert.equal((await call(env, 'PUT', '/api/prior/dallas/A1', {body: rec, cookie, origin: 'https://evil.example'})).status, 403);
    assert.equal((await call(env, 'PUT', '/api/prior/dallas/A1', {body: rec, cookie, origin: null})).status, 403);
    assert.equal((await call(env, 'PUT', '/api/prior/dallas/A1', {body: rec, cookie, type: 'text/plain'})).status, 415);
    assert.equal((await call(env, 'POST', '/api/auth/google', {body: {credential: await token()}, origin: 'https://evil.example'})).status, 403);
  },

  async 'saved records need a session and belong to their owner'() {
    const env = makeEnv();
    assert.equal((await call(env, 'GET', '/api/prior')).status, 401);
    assert.equal((await call(env, 'GET', '/api/prior', {cookie: '__Host-txp_sid=' + 'x'.repeat(43)})).status, 401);
    const a = await signIn(env, {sub: 'a', email: 'a@example.com'});
    const b = await signIn(env, {sub: 'b', email: 'b@example.com'});
    const rec = {choice: 'order', year: 2026, by: 'board', value: '804000', hearing: '2027-06-10'};
    const put = await call(env, 'PUT', '/api/prior/dallas/' + encodeURIComponent('3254 A 02'), {body: {data: rec}, cookie: a});
    assert.equal(put.status, 200);
    const list = await call(env, 'GET', '/api/prior', {cookie: a});
    assert.equal(list.data.records.length, 1);
    assert.deepEqual(list.data.records[0].data, rec);
    assert.equal(list.data.records[0].account, '3254 A 02');
    assert.deepEqual((await call(env, 'GET', '/api/prior', {cookie: b})).data.records, []);
    // Updating replaces the record instead of adding one.
    await call(env, 'PUT', '/api/prior/dallas/' + encodeURIComponent('3254 A 02'), {body: {data: {...rec, value: ''}}, cookie: a});
    const again = (await call(env, 'GET', '/api/prior', {cookie: a})).data.records;
    assert.equal(again.length, 1);
    assert.equal(again[0].data.value, '');
    // B deleting A's property changes nothing.
    await call(env, 'DELETE', '/api/prior/dallas/' + encodeURIComponent('3254 A 02'), {cookie: b});
    assert.equal((await call(env, 'GET', '/api/prior', {cookie: a})).data.records.length, 1);
    await call(env, 'DELETE', '/api/prior/dallas/' + encodeURIComponent('3254 A 02'), {cookie: a});
    assert.equal((await call(env, 'GET', '/api/prior', {cookie: a})).data.records.length, 0);
  },

  async 'bad records and property IDs are refused'() {
    const env = makeEnv();
    const cookie = await signIn(env);
    const ok = {choice: 'order', year: 2026, by: 'board', value: '', hearing: ''};
    const bad = [{...ok, choice: 'maybe'}, {...ok, year: 1900}, {...ok, year: '2026x'}, {...ok, by: 'mayor'},
      {...ok, value: '12,000'}, {...ok, value: '<b>'}, {...ok, hearing: '2027-13-45'}, {...ok, hearing: 'soon'}, null, [1]];
    for (const data of bad) {
      assert.equal((await call(env, 'PUT', '/api/prior/dallas/A1', {body: {data}, cookie})).status, 400, JSON.stringify(data));
    }
    assert.equal((await call(env, 'PUT', '/api/prior/Dallas!/A1', {body: {data: ok}, cookie})).status, 400);
    assert.equal((await call(env, 'PUT', '/api/prior/dallas/' + encodeURIComponent('<script>'), {body: {data: ok}, cookie})).status, 400);
    assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM prior_records').get().n, 0);
    // Extra fields are dropped; numbers are normalized.
    assert.deepEqual(cleanPrior({choice: 'no', year: '2026', extra: 'x'}), {choice: 'no', year: 2026, by: 'board', value: '', hearing: ''});
  },

  async 'a user can save at most 200 properties'() {
    const env = makeEnv();
    const cookie = await signIn(env);
    const uid = env.DB.raw.prepare('SELECT id FROM users').get().id;
    const ins = env.DB.raw.prepare('INSERT INTO prior_records VALUES (?, ?, ?, ?, ?)');
    for (let i = 0; i < 200; i++) ins.run(uid, 'dallas', 'A' + i, '{}', 1);
    const data = {choice: 'no', year: 2026};
    assert.equal((await call(env, 'PUT', '/api/prior/dallas/NEW', {body: {data}, cookie})).status, 409);
    assert.equal((await call(env, 'PUT', '/api/prior/dallas/A5', {body: {data}, cookie})).status, 200);
  },

  async 'signing out ends the session'() {
    const env = makeEnv();
    const cookie = await signIn(env);
    const r = await call(env, 'POST', '/api/auth/logout', {cookie});
    assert.match(r.setCookie, /Max-Age=0/);
    assert.equal((await call(env, 'GET', '/api/me', {cookie})).data.user, null);
  },

  async 'expired sessions are not accepted'() {
    const env = makeEnv();
    const cookie = await signIn(env);
    env.DB.raw.exec('UPDATE sessions SET expires_at = 1');
    assert.equal((await call(env, 'GET', '/api/prior', {cookie})).status, 401);
  },

  async 'deleting the account removes the user, sessions and records'() {
    const env = makeEnv();
    const cookie = await signIn(env);
    const keep = await signIn(env, {sub: 'other', email: 'other@example.com'});
    await call(env, 'PUT', '/api/prior/dallas/A1', {body: {data: {choice: 'no', year: 2026}}, cookie});
    await call(env, 'PUT', '/api/prior/dallas/A1', {body: {data: {choice: 'no', year: 2026}}, cookie: keep});
    const r = await call(env, 'DELETE', '/api/me', {cookie});
    assert.equal(r.status, 200);
    assert.match(r.setCookie, /Max-Age=0/);
    const n = t => env.DB.raw.prepare('SELECT COUNT(*) AS n FROM ' + t).get().n;
    assert.equal(n('users'), 1);
    assert.equal(n('sessions'), 1);
    assert.equal(n('prior_records'), 1);
    assert.equal((await call(env, 'GET', '/api/me', {cookie})).data.user, null);
  },
};

let failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n' + e.stack); }
}
process.exit(failed ? 1 : 0);
