// Local stand-in for Supabase, for testing the Amlak app without a cloud project.
// Serves the repo as static files and answers the small part of the Supabase
// Auth and REST APIs the app uses, running every query as the signed-in user
// so the real row level security policies apply. Test tool only.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const PORT = Number(process.env.PORT || 8787);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRET = 'local-test-secret';
const pool = new pg.Pool({
  host: '127.0.0.1', user: 'postgres', password: 'postgres', database: 'amlak_test',
});
pg.types.setTypeParser(1700, Number);        // numeric → number, as PostgREST returns it
pg.types.setTypeParser(1082, (v) => v);      // date stays 'YYYY-MM-DD'
pg.types.setTypeParser(20, Number);          // bigint

const b64 = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
function sign(claims) {
  const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(claims)}`;
  return `${body}.${crypto.createHmac('sha256', SECRET).update(body).digest('base64url')}`;
}
function verify(token) {
  const [h, p, s] = String(token || '').split('.');
  if (!s) return null;
  const good = crypto.createHmac('sha256', SECRET).update(`${h}.${p}`).digest('base64url');
  if (good !== s) return null;
  const claims = JSON.parse(Buffer.from(p, 'base64url').toString());
  return claims.exp > Date.now() / 1000 ? claims : null;
}
const userJson = (u) => ({
  id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email,
  app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString(),
});
function session(u) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return {
    access_token: sign({ sub: u.id, email: u.email, role: 'authenticated', aud: 'authenticated', exp }),
    token_type: 'bearer', expires_in: 3600, expires_at: exp,
    refresh_token: sign({ sub: u.id, email: u.email, refresh: true, exp: exp + 86400 }),
    user: userJson(u),
  };
}

function send(res, status, body, headers = {}) {
  const data = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': 'GET,POST,PATCH,DELETE,OPTIONS',
    ...headers,
  });
  res.end(data);
}
const readBody = (req) => new Promise((ok) => {
  let s = '';
  req.on('data', (c) => { s += c; });
  req.on('end', () => ok(s ? JSON.parse(s) : {}));
});
const ident = (s) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw Object.assign(new Error(`bad identifier ${s}`), { status: 400 });
  return `"${s}"`;
};
const claimsOf = (req) => verify((req.headers.authorization || '').replace(/^Bearer /, ''));

async function auth(req, res, url) {
  const route = url.pathname.replace('/auth/v1', '');
  if (route === '/signup' && req.method === 'POST') {
    const { email, password } = await readBody(req);
    try {
      const { rows } = await pool.query(
        'insert into auth.users (email, password) values (lower($1), $2) returning id, email', [email, password]);
      return send(res, 200, session(rows[0]));
    } catch {
      return send(res, 422, { code: 422, error_code: 'user_already_exists', msg: 'User already registered' });
    }
  }
  if (route === '/token' && req.method === 'POST') {
    const body = await readBody(req);
    if (url.searchParams.get('grant_type') === 'refresh_token') {
      const c = verify(body.refresh_token);
      if (!c) return send(res, 400, { code: 400, error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' });
      return send(res, 200, session({ id: c.sub, email: c.email }));
    }
    const { rows } = await pool.query(
      'select id, email from auth.users where email = lower($1) and password = $2', [body.email, body.password]);
    if (!rows[0]) return send(res, 400, { code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
    return send(res, 200, session(rows[0]));
  }
  if (route === '/user') {
    const c = claimsOf(req);
    return c ? send(res, 200, userJson({ id: c.sub, email: c.email })) : send(res, 401, { msg: 'invalid JWT' });
  }
  if (route === '/logout') return send(res, 204);
  return send(res, 404, { msg: 'not found' });
}

// Runs fn inside a transaction as the caller's database role with their JWT claims.
async function asCaller(req, fn) {
  const claims = claimsOf(req);
  const db = await pool.connect();
  try {
    await db.query('begin');
    await db.query(`set local role ${claims ? 'authenticated' : 'anon'}`);
    await db.query("select set_config('request.jwt.claims', $1, true)", [claims ? JSON.stringify(claims) : '']);
    const out = await fn(db);
    await db.query('commit');
    return out;
  } catch (e) {
    await db.query('rollback');
    throw e;
  } finally {
    db.release();
  }
}

function where(url, params) {
  const parts = [];
  for (const [k, v] of url.searchParams) {
    if (['select', 'order', 'limit', 'offset', 'columns'].includes(k)) continue;
    const m = /^(eq|neq|gte|lte|is)\.(.*)$/.exec(v);
    if (!m) throw Object.assign(new Error(`unsupported filter ${k}=${v}`), { status: 400 });
    if (m[1] === 'is') { parts.push(`${ident(k)} is null`); continue; }
    params.push(m[2]);
    parts.push(`${ident(k)} ${{ eq: '=', neq: '<>', gte: '>=', lte: '<=' }[m[1]]} $${params.length}`);
  }
  return parts.length ? ` where ${parts.join(' and ')}` : '';
}

async function rest(req, res, url) {
  const route = url.pathname.replace('/rest/v1/', '');
  const single = (req.headers.accept || '').includes('vnd.pgrst.object');
  const reply = (rows, status = 200) => {
    if (!single) return send(res, status, rows);
    if (rows.length !== 1) return send(res, 406, { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' });
    return send(res, status, rows[0]);
  };

  if (route.startsWith('rpc/')) {
    const fn = ident(route.slice(4));
    const args = await readBody(req);
    const keys = Object.keys(args);
    const sql = `select to_jsonb(f) as r from public.${fn}(${keys.map((k, i) => `${ident(k)} => $${i + 1}`).join(', ')}) f`;
    const { rows } = await asCaller(req, (db) => db.query(sql, keys.map((k) => args[k])));
    return send(res, 200, rows[0]?.r ?? null);
  }

  const table = `public.${ident(route)}`;
  if (req.method === 'GET') {
    const params = [];
    let sql = `select * from ${table}${where(url, params)}`;
    const order = url.searchParams.get('order');
    if (order) {
      sql += ` order by ${order.split(',').map((o) => {
        const [col, dir] = o.split('.');
        return `${ident(col)} ${dir === 'desc' ? 'desc' : 'asc'}`;
      }).join(', ')}`;
    }
    sql += ` limit ${Math.min(Number(url.searchParams.get('limit') || 1000), 1000)}`;
    sql += ` offset ${Number(url.searchParams.get('offset') || 0)}`;
    const { rows } = await asCaller(req, (db) => db.query(sql, params));
    return reply(rows);
  }
  if (req.method === 'POST') {
    const body = await readBody(req);
    const list = Array.isArray(body) ? body : [body];
    const out = await asCaller(req, async (db) => {
      const all = [];
      for (const row of list) {
        const keys = Object.keys(row);
        const { rows } = await db.query(
          `insert into ${table} (${keys.map(ident).join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')}) returning *`,
          keys.map((k) => row[k]));
        all.push(rows[0]);
      }
      return all;
    });
    return reply(out, 201);
  }
  if (req.method === 'PATCH') {
    const body = await readBody(req);
    const keys = Object.keys(body);
    const params = keys.map((k) => body[k]);
    const sql = `update ${table} set ${keys.map((k, i) => `${ident(k)} = $${i + 1}`).join(', ')}${where(url, params)} returning *`;
    const { rows } = await asCaller(req, (db) => db.query(sql, params));
    return reply(rows);
  }
  if (req.method === 'DELETE') {
    const params = [];
    const sql = `delete from ${table}${where(url, params)} returning *`;
    const { rows } = await asCaller(req, (db) => db.query(sql, params));
    return reply(rows);
  }
  return send(res, 405, { message: 'method not allowed' });
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.json': 'application/json' };

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  try {
    if (req.method === 'OPTIONS') return send(res, 204);
    if (url.pathname.startsWith('/auth/v1')) return await auth(req, res, url);
    if (url.pathname.startsWith('/rest/v1/')) return await rest(req, res, url);

    // The deployed config.js points at the real project; locally it points here.
    if (url.pathname === '/amlak/config.js') {
      res.writeHead(200, { 'content-type': MIME['.js'] });
      // API_URL / API_KEY point the page at another backend, e.g. the Docker stack in server/.
      const api = process.env.API_URL || `http://localhost:${PORT}`;
      return res.end(`window.AMLAK_CONFIG = { supabaseUrl: '${api}', supabaseKey: '${process.env.API_KEY || 'local-anon-key'}' };`);
    }
    let file = path.join(ROOT, decodeURIComponent(url.pathname));
    if (!file.startsWith(ROOT)) return send(res, 403, {});
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file)) return send(res, 404, { message: 'not found' });
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    // Same error shape PostgREST returns, so the app's error messages can be tested.
    send(res, e.status || (e.code === '42501' ? 403 : 400), {
      code: e.code || 'ERR', message: e.message, details: e.detail || null, hint: e.hint || null,
    });
  }
}).listen(PORT, () => console.log(`Amlak test stack on http://localhost:${PORT}/amlak/`));
