// Cloudflare Worker: serves site/ as static assets and a small account API under /api/.
//
// Accounts are optional. Sign-in uses Google's ID token: the browser gets a signed
// token from Google and this Worker checks its signature against Google's public
// keys, so no client secret is needed. A signed-in owner's "Last year's protest"
// answers are kept in D1 so they follow them to any device.
//
// Sign-in is off (GET /api/me says so and the page hides it) unless the
// GOOGLE_CLIENT_ID variable is set and the DB binding exists.

const COOKIE = '__Host-txp_sid';
const SESSION_DAYS = 30;
const MAX_RECORDS = 200;
const GOOGLE_CERTS = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];
const CHOICES = ['order', 'agreement', 'no'];
const BY = ['board', 'arbitrator', 'court'];
const COUNTY_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const ACCOUNT_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      return await api(request, env, url);
    } catch (e) {
      if (e instanceof HttpError) return json({error: e.message}, e.status);
      console.error(e);
      return json({error: 'Something went wrong. Please try again.'}, 500);
    }
  },
};

function enabled(env) { return Boolean(env.GOOGLE_CLIENT_ID && env.DB); }

async function api(request, env, url) {
  const path = url.pathname, method = request.method;
  if (path === '/api/me' && method === 'GET') {
    if (!enabled(env)) return json({enabled: false});
    const s = await session(request, env);
    return json({enabled: true, client_id: env.GOOGLE_CLIENT_ID, user: s ? {email: s.email} : null});
  }
  if (!enabled(env)) throw new HttpError(404, 'Accounts are not available.');
  if (method !== 'GET') checkOrigin(request, url);

  if (path === '/api/auth/google' && method === 'POST') return signIn(request, env);
  if (path === '/api/auth/logout' && method === 'POST') return signOut(request, env);

  const s = await session(request, env);
  if (!s) throw new HttpError(401, 'Please sign in.');
  if (path === '/api/me' && method === 'DELETE') return deleteAccount(env, s);
  if (path === '/api/prior' && method === 'GET') {
    const {results} = await env.DB.prepare(
      'SELECT county, account, data, updated_at FROM prior_records WHERE user_id = ? ORDER BY updated_at DESC'
    ).bind(s.user_id).all();
    return json({records: results.map(r => ({county: r.county, account: r.account, data: JSON.parse(r.data), updated_at: r.updated_at}))});
  }
  const m = path.match(/^\/api\/prior\/([^/]+)\/([^/]+)$/);
  if (m) {
    const county = decodeURIComponent(m[1]), account = decodeURIComponent(m[2]);
    if (!COUNTY_RE.test(county) || !ACCOUNT_RE.test(account)) throw new HttpError(400, 'Unknown property.');
    if (method === 'PUT') return putPrior(request, env, s, county, account);
    if (method === 'DELETE') {
      await env.DB.prepare('DELETE FROM prior_records WHERE user_id = ? AND county = ? AND account = ?')
        .bind(s.user_id, county, account).run();
      return json({ok: true});
    }
  }
  throw new HttpError(404, 'Not found.');
}

// Requests that change data must come from this site's own pages.
function checkOrigin(request, url) {
  if (request.headers.get('Origin') !== url.origin) throw new HttpError(403, 'Request refused.');
}

async function readJson(request) {
  if (!(request.headers.get('Content-Type') || '').startsWith('application/json')) throw new HttpError(415, 'Expected JSON.');
  const text = await request.text();
  if (text.length > 8192) throw new HttpError(413, 'Request too large.');
  try { return JSON.parse(text); } catch (e) { throw new HttpError(400, 'Invalid JSON.'); }
}

async function signIn(request, env) {
  const body = await readJson(request);
  if (typeof body.credential !== 'string' || body.credential.length > 4096) throw new HttpError(400, 'Missing sign-in token.');
  const now = Math.floor(Date.now() / 1000);
  const claims = await verifyGoogleToken(body.credential, env.GOOGLE_CLIENT_ID, now);
  const user = await env.DB.prepare(
    `INSERT INTO users (google_sub, email, created_at, last_login) VALUES (?, ?, ?, ?)
     ON CONFLICT(google_sub) DO UPDATE SET email = excluded.email, last_login = excluded.last_login
     RETURNING id, email`
  ).bind(claims.sub, claims.email, now, now).first();
  const token = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const expires = now + SESSION_DAYS * 86400;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND expires_at <= ?').bind(user.id, now),
    env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').bind(await sha256(token), user.id, expires),
  ]);
  return json({user: {email: user.email}}, 200, {'Set-Cookie': cookie(token, SESSION_DAYS * 86400)});
}

async function signOut(request, env) {
  const token = readCookie(request);
  if (token) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(token)).run();
  return json({ok: true}, 200, {'Set-Cookie': cookie('', 0)});
}

async function deleteAccount(env, s) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM prior_records WHERE user_id = ?').bind(s.user_id),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(s.user_id),
    env.DB.prepare('DELETE FROM users WHERE id = ?').bind(s.user_id),
  ]);
  return json({ok: true}, 200, {'Set-Cookie': cookie('', 0)});
}

async function putPrior(request, env, s, county, account) {
  const data = cleanPrior((await readJson(request)).data);
  const now = Math.floor(Date.now() / 1000);
  const exists = await env.DB.prepare('SELECT 1 AS x FROM prior_records WHERE user_id = ? AND county = ? AND account = ?')
    .bind(s.user_id, county, account).first();
  if (!exists) {
    const {n} = await env.DB.prepare('SELECT COUNT(*) AS n FROM prior_records WHERE user_id = ?').bind(s.user_id).first();
    if (n >= MAX_RECORDS) throw new HttpError(409, 'You have saved the most properties allowed. Remove one first.');
  }
  await env.DB.prepare(
    `INSERT INTO prior_records (user_id, county, account, data, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id, county, account) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`
  ).bind(s.user_id, county, account, JSON.stringify(data), now).run();
  return json({ok: true, data, updated_at: now});
}

// The same fields the page keeps in localStorage, checked before they are stored.
export function cleanPrior(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw new HttpError(400, 'Missing record.');
  const out = {
    choice: d.choice,
    year: Number(d.year),
    by: d.by === undefined || d.by === '' ? 'board' : d.by,
    value: d.value === undefined || d.value === null ? '' : String(d.value),
    hearing: d.hearing === undefined || d.hearing === null ? '' : String(d.hearing),
  };
  if (!CHOICES.includes(out.choice)) throw new HttpError(400, 'Invalid answer.');
  if (!Number.isInteger(out.year) || out.year < 2000 || out.year > 2100) throw new HttpError(400, 'Invalid year.');
  if (!BY.includes(out.by)) throw new HttpError(400, 'Invalid "lowered by".');
  if (out.value && !/^\d{1,10}(\.\d{1,2})?$/.test(out.value)) throw new HttpError(400, 'Invalid value.');
  if (out.hearing && !(/^\d{4}-\d{2}-\d{2}$/.test(out.hearing) && !isNaN(Date.parse(out.hearing)))) throw new HttpError(400, 'Invalid hearing date.');
  return out;
}

async function session(request, env) {
  const token = readCookie(request);
  if (!token) return null;
  return env.DB.prepare(
    `SELECT s.user_id, u.email FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`
  ).bind(await sha256(token), Math.floor(Date.now() / 1000)).first();
}

function readCookie(request) {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === COOKIE) {
      const v = part.slice(i + 1).trim();
      return /^[A-Za-z0-9_-]{20,100}$/.test(v) ? v : null;
    }
  }
  return null;
}

function cookie(value, maxAge) {
  return `${COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers},
  });
}

// --- Google ID token -------------------------------------------------------

let keyCache = {keys: null, until: 0};

async function googleKeys(force) {
  const now = Date.now();
  if (!force && keyCache.keys && now < keyCache.until) return keyCache.keys;
  const r = await fetch(GOOGLE_CERTS);
  if (!r.ok) throw new HttpError(502, 'Could not reach Google. Please try again.');
  const m = (r.headers.get('Cache-Control') || '').match(/max-age=(\d+)/);
  keyCache = {keys: (await r.json()).keys || [], until: now + (m ? Number(m[1]) : 3600) * 1000};
  return keyCache.keys;
}

export function resetKeyCache() { keyCache = {keys: null, until: 0}; }

export async function verifyGoogleToken(token, clientId, now) {
  const fail = () => new HttpError(401, 'Google sign-in could not be verified.');
  const parts = token.split('.');
  if (parts.length !== 3) throw fail();
  let header, claims;
  try {
    header = JSON.parse(new TextDecoder().decode(unbase64url(parts[0])));
    claims = JSON.parse(new TextDecoder().decode(unbase64url(parts[1])));
  } catch (e) { throw fail(); }
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw fail();
  let jwk = (await googleKeys(false)).find(k => k.kid === header.kid);
  if (!jwk) jwk = (await googleKeys(true)).find(k => k.kid === header.kid);
  if (!jwk) throw fail();
  const key = await crypto.subtle.importKey('jwk', {kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true},
    {name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256'}, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, unbase64url(parts[2]),
    new TextEncoder().encode(parts[0] + '.' + parts[1]));
  if (!ok) throw fail();
  if (!GOOGLE_ISSUERS.includes(claims.iss) || claims.aud !== clientId) throw fail();
  if (typeof claims.exp !== 'number' || claims.exp <= now) throw fail();
  if (typeof claims.iat === 'number' && claims.iat > now + 300) throw fail();
  if (typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255) throw fail();
  if (claims.email_verified !== true || typeof claims.email !== 'string' || claims.email.length > 320) {
    throw new HttpError(401, 'Your Google account email is not verified.');
  }
  return {sub: claims.sub, email: claims.email};
}

function base64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unbase64url(s) {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}

async function sha256(text) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return Array.from(d, b => b.toString(16).padStart(2, '0')).join('');
}
