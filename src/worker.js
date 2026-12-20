// Restroom Check — Chili's #605
// One Cloudflare Worker: JSON API + page routing + a 5-minute cron that sends phone alerts (Web Push).

const ITEMS_DEFAULT = [
  'Toilets and urinals flushed and clean',
  'Sinks, counters and mirrors wiped dry',
  'Soap, paper towels and toilet paper stocked',
  'Floors dry and clear, no paper on the ground',
  'Trash emptied once it\u2019s half full',
  'Smells fresh, lights and locks working',
];
const HOURS_DEFAULT = Object.fromEntries(
  [0, 1, 2, 3, 4, 5, 6].map((d) => [d, { open: '11:00', close: '00:00', closed: false }]),
);
const DEFAULTS = {
  hours: JSON.stringify(HOURS_DEFAULT),
  items: JSON.stringify(ITEMS_DEFAULT),
  interval: '30',      // minutes between checks
  watch_after: '30',   // minutes since last check before a restroom shows Watch
  miss_after: '45',    // minutes since last check before it shows Miss and alerts fire
  repeat_after: '5',   // minutes between repeat manager alerts (until someone taps On it / Snooze)
  low_pct: '90',       // alert managers when a restroom's on-time % for the day drops below this
  remind_before: '5',  // heads-up to the team this many minutes before a restroom is due (0 = off)
  shift_split: '16:00',// lunch vs dinner split for reports
  alerts_on: '1',
  ntfy_url: '',
};
const TEAM_ISSUES = ['Clog or plumbing', 'Out of supplies in back', 'Something broken', 'Big mess, need help', 'Other'];
const GUEST_ISSUES = ['Needs cleaning', 'Out of soap or paper', 'Toilet or sink problem', 'Something else'];
const SESSION_MS = 14 * 3600e3;      // a login lasts one long shift
const DAY_CUTOFF_MIN = 5 * 60;       // business day rolls over at 5:00 AM
const MAX_PHOTO_CHARS = 1_400_000;   // ~1 MB JPEG as a data URL
const MIN = 60_000;
const TEAM_ACTIVE_MS = 4 * 3600e3;   // team reminders go to people who signed in or logged a check in the last 4 hours
const SNOOZE_MS = 15 * MIN;
const ACKED_FOR_GOOD = 8.64e15;      // "On it": quiet until the problem clears

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export default {
  async fetch(req, env, ctx) {
    try {
      return await route(req, env, ctx);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e && e.stack || e);
      return json({ error: 'Something went wrong. Try again.' }, 500);
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runCron(env, Date.now()));
  },
};

// ---------------------------------------------------------------- routing

const TOKEN = '([A-Za-z0-9_-]{10,64})';

async function route(req, env, ctx) {
  const url = new URL(req.url);
  const p = url.pathname;
  const method = req.method;
  let m;

  if (method === 'GET' && /^\/r\/[A-Za-z0-9_-]{10,64}\/?$/.test(p)) return serveAsset(env, req, '/scan');
  if (method === 'GET' && /^\/g\/[A-Za-z0-9_-]{10,64}\/?$/.test(p)) return serveAsset(env, req, '/guest');
  if (!p.startsWith('/api/')) return env.ASSETS.fetch(req);

  // Every write needs this header. Browsers can't add it cross-site, so it blocks forged posts.
  if (method !== 'GET' && req.headers.get('x-rc') !== '1') throw new HttpError(403, 'Bad request');

  const s = await getSettings(env);
  const tz = env.TIMEZONE || 'America/Detroit';

  // --- auth
  if (p === '/api/setup-status' && method === 'GET') return json({ needsSetup: await needsSetup(env) });
  if (p === '/api/setup' && method === 'POST') return setup(req, env);
  if (p === '/api/login' && method === 'POST') return login(req, env);
  if (p === '/api/logout' && method === 'POST') {
    return json({ ok: true }, 200, { 'set-cookie': sessionCookie('', 0) });
  }
  if (p === '/api/me' && method === 'GET') {
    const me = await readSession(req, env);
    return json({ me, store: env.STORE_NAME || "Chili's" });
  }

  // --- phone alerts (no login needed: the key is public, acks carry a signed token)
  if (p === '/api/push/key' && method === 'GET') {
    if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_JWK) throw new HttpError(503, 'Phone alerts aren\u2019t set up on the server yet.');
    return json({ key: env.VAPID_PUBLIC_KEY });
  }
  if (p === '/api/push/ack' && method === 'POST') return pushAck(req, env);
  if (p === '/api/push/unsubscribe' && method === 'POST') {
    const b = await readJson(req, 4000);
    await env.DB.prepare('DELETE FROM push_subs WHERE endpoint=?').bind(String(b.endpoint || '')).run();
    return json({ ok: true });
  }

  // --- team QR
  if ((m = p.match(new RegExp(`^/api/scan/${TOKEN}$`))) && method === 'GET') return scanInfo(req, env, s, m[1]);
  if ((m = p.match(new RegExp(`^/api/scan/${TOKEN}/check$`))) && method === 'POST') return scanCheck(req, env, s, m[1]);
  if ((m = p.match(new RegExp(`^/api/scan/${TOKEN}/issue$`))) && method === 'POST') return scanIssue(req, env, ctx, s, m[1]);

  // --- guest QR
  if ((m = p.match(new RegExp(`^/api/guest/${TOKEN}$`)))) {
    if (method === 'GET') return guestInfo(env, m[1]);
    if (method === 'POST') return guestReport(req, env, ctx, s, m[1]);
  }

  // --- everything below needs a login
  const me = await readSession(req, env);
  if (!me) throw new HttpError(401, 'Please sign in');

  if (p === '/api/board' && method === 'GET') return json(await board(env, s, tz, me, Date.now()));
  if (p === '/api/push/subscribe' && method === 'POST') return pushSubscribe(req, env, me);
  if (p === '/api/push/test' && method === 'POST') {
    const r = await pushTo(env, { member: me.id }, () => ({
      title: 'Test alert', body: 'Phone alerts are working on this phone.', tag: 'test', url: me.role === 'manager' ? '/board' : '/', ts: Date.now(),
    }));
    if (!r.total) throw new HttpError(400, 'Turn on phone alerts on this phone first.');
    if (!r.sent) throw new HttpError(502, 'The phone\u2019s alert service didn\u2019t take it. Turn alerts off and on again.');
    return json({ ok: true, sent: r.sent });
  }
  if ((m = p.match(/^\/api\/photo\/(\d+)$/)) && method === 'GET') return photo(env, me, +m[1]);

  // --- managers only
  if (me.role !== 'manager') throw new HttpError(403, 'Managers only');

  if ((m = p.match(/^\/api\/issues\/(\d+)\/resolve$/)) && method === 'POST') {
    await env.DB.batch([
      env.DB.prepare('UPDATE issues SET resolved_at=?, resolved_by=? WHERE id=? AND resolved_at IS NULL').bind(Date.now(), me.id, +m[1]),
      env.DB.prepare('DELETE FROM alert_state WHERE key=?').bind(`issue:${+m[1]}`),
    ]);
    return json({ ok: true });
  }
  if (p === '/api/report' && method === 'GET') {
    const r = reportRange(url, s, tz);
    return json(await buildReport(env, s, tz, r.from, r.to, Date.now()));
  }
  if (p === '/api/export.csv' && method === 'GET') {
    const r = reportRange(url, s, tz);
    return exportCsv(env, tz, r.from, r.to);
  }
  if (p === '/api/admin' && method === 'GET') return adminData(env, s);
  if (p === '/api/admin/members' && method === 'POST') return addMember(req, env);
  if (p === '/api/admin/members/bulk' && method === 'POST') return addMembersBulk(req, env);
  if ((m = p.match(/^\/api\/admin\/members\/(\d+)$/)) && method === 'POST') return editMember(req, env, me, +m[1]);
  if (p === '/api/admin/restrooms' && method === 'POST') return addRestroom(req, env);
  if ((m = p.match(/^\/api\/admin\/restrooms\/(\d+)$/)) && method === 'POST') return editRestroom(req, env, +m[1]);
  if (p === '/api/admin/settings' && method === 'POST') return saveSettings(req, env);
  if (p === '/api/admin/test-alert' && method === 'POST') {
    const fresh = await getSettings(env);
    if (!fresh.ntfy_url) throw new HttpError(400, 'Add an ntfy link first, then save.');
    const ok = await notify(env, fresh, 'Test alert', `Restroom Check alerts are working for ${env.STORE_NAME || 'the store'}.`, {
      priority: 'default', tags: 'white_check_mark', force: true,
    });
    if (!ok) throw new HttpError(502, 'The alert service did not accept the message. Check the link.');
    return json({ ok: true });
  }

  throw new HttpError(404, 'Not found');
}

function serveAsset(env, req, path) {
  return env.ASSETS.fetch(new Request(new URL(path, req.url).toString(), { headers: req.headers }));
}

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
  });
}

async function readJson(req, maxChars = 20_000) {
  const text = await req.text();
  if (text.length > maxChars) throw new HttpError(413, 'That was too big to send.');
  try { return JSON.parse(text || '{}'); } catch { throw new HttpError(400, 'Bad request'); }
}

const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
const ip = (req) => req.headers.get('cf-connecting-ip') || 'local';

// ---------------------------------------------------------------- crypto + sessions

const enc = new TextEncoder();
let keyCache = null;
async function hmacKey(env) {
  if (!env.APP_SECRET || env.APP_SECRET.length < 16) throw new HttpError(500, 'APP_SECRET is not set up yet.');
  if (!keyCache || keyCache.secret !== env.APP_SECRET) {
    const key = await crypto.subtle.importKey('raw', enc.encode(env.APP_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
    keyCache = { secret: env.APP_SECRET, key };
  }
  return keyCache.key;
}
function b64u(buf) {
  let s = '';
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64u(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}
async function sign(env, data) {
  return b64u(await crypto.subtle.sign('HMAC', await hmacKey(env), enc.encode(data)));
}
const pinHash = (env, pin) => sign(env, 'pin:' + pin);
const randomToken = () => b64u(crypto.getRandomValues(new Uint8Array(12)));

async function makeSession(env, member) {
  const payload = b64u(enc.encode(JSON.stringify({ m: member.id, e: Date.now() + SESSION_MS })));
  return payload + '.' + (await sign(env, payload));
}
function sessionCookie(value, maxAgeSec) {
  return `rc_s=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSec}`;
}
async function readSession(req, env) {
  const c = req.headers.get('cookie') || '';
  const mt = c.match(/(?:^|;\s*)rc_s=([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)/);
  if (!mt) return null;
  let ok = false;
  try { ok = await crypto.subtle.verify('HMAC', await hmacKey(env), unb64u(mt[2]), enc.encode(mt[1])); } catch { return null; }
  if (!ok) return null;
  let data;
  try { data = JSON.parse(new TextDecoder().decode(unb64u(mt[1]))); } catch { return null; }
  if (!data || !data.e || data.e < Date.now()) return null;
  return (await env.DB.prepare('SELECT id, name, role FROM members WHERE id=? AND active=1').bind(data.m).first()) || null;
}

// Simple sliding-window counter in D1 (login attempts, guest reports)
async function countRecent(env, k, windowMs) {
  const r = await env.DB.prepare('SELECT COUNT(*) AS c FROM throttle WHERE k=? AND ts>?').bind(k, Date.now() - windowMs).first();
  return r ? r.c : 0;
}
const bump = (env, k) => env.DB.prepare('INSERT INTO throttle (k, ts) VALUES (?, ?)').bind(k, Date.now()).run();

function validPin(pin, role) {
  return role === 'manager' ? /^\d{6}$/.test(pin) : /^\d{4}$/.test(pin);
}
async function uniquePin(env, role) {
  const len = role === 'manager' ? 6 : 4;
  for (let i = 0; i < 40; i++) {
    const n = crypto.getRandomValues(new Uint32Array(1))[0] % 10 ** len;
    const pin = String(n).padStart(len, '0');
    if (/^(\d)\1+$/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin)) continue;
    const taken = await env.DB.prepare('SELECT id FROM members WHERE pin_hash=?').bind(await pinHash(env, pin)).first();
    if (!taken) return pin;
  }
  throw new HttpError(500, 'Could not make a PIN. Try again.');
}

async function needsSetup(env) {
  const r = await env.DB.prepare("SELECT COUNT(*) AS c FROM members WHERE role='manager' AND active=1").first();
  return !r || r.c === 0;
}

async function setup(req, env) {
  if (!(await needsSetup(env))) throw new HttpError(409, 'Setup is already done. Sign in instead.');
  const key = 'setup:' + ip(req);
  if ((await countRecent(env, key, 15 * MIN)) >= 8) throw new HttpError(429, 'Too many tries. Wait 15 minutes.');
  const b = await readJson(req);
  if (!env.SETUP_CODE || clean(b.code, 200) !== env.SETUP_CODE) {
    await bump(env, key);
    throw new HttpError(403, 'That setup code is not right.');
  }
  const name = clean(b.name, 40);
  const pin = clean(b.pin, 10);
  if (!name) throw new HttpError(400, 'Enter your name.');
  if (!validPin(pin, 'manager')) throw new HttpError(400, 'Manager PINs are 6 digits.');
  const now = Date.now();
  const res = await env.DB.prepare("INSERT INTO members (name, role, pin_hash, active, created_at) VALUES (?, 'manager', ?, 1, ?)")
    .bind(name, await pinHash(env, pin), now).run();
  const rooms = await env.DB.prepare('SELECT COUNT(*) AS c FROM restrooms').first();
  if (!rooms || rooms.c === 0) {
    const ins = env.DB.prepare('INSERT INTO restrooms (name, team_token, guest_token, sort, active, created_at) VALUES (?, ?, ?, ?, 1, ?)');
    await env.DB.batch([
      ins.bind('Men\u2019s', randomToken(), randomToken(), 1, now),
      ins.bind('Women\u2019s', randomToken(), randomToken(), 2, now),
    ]);
  }
  const member = { id: res.meta.last_row_id, name, role: 'manager' };
  return json({ me: member }, 200, { 'set-cookie': sessionCookie(await makeSession(env, member), SESSION_MS / 1000) });
}

async function login(req, env) {
  const key = 'login:' + ip(req);
  // Store Wi-Fi shares one address, so the limit is roomy; 6-digit manager PINs carry the real weight.
  if ((await countRecent(env, key, 15 * MIN)) >= 20) throw new HttpError(429, 'Too many wrong PINs. Wait 15 minutes.');
  const b = await readJson(req);
  const pin = clean(b.pin, 10);
  const bad = async () => { await bump(env, key); throw new HttpError(401, 'That PIN didn\u2019t work.'); };
  let member = null;
  if (/^\d{6}$/.test(pin)) {
    // Managers each have their own 6-digit PIN
    member = await env.DB.prepare('SELECT id, name, role FROM members WHERE pin_hash=? AND active=1')
      .bind(await pinHash(env, pin)).first();
    if (!member) return bad();
  } else if (/^\d{4}$/.test(pin)) {
    // Hosts, bussers and runners share one team PIN, then tap their name
    const s = await getSettings(env);
    if (!s.team_pin || pin !== s.team_pin) return bad();
    const memberId = Number(b.member);
    if (!memberId) {
      const { results } = await env.DB.prepare("SELECT id, name FROM members WHERE role='team' AND active=1 ORDER BY name COLLATE NOCASE").all();
      return json({ pick: results });
    }
    member = await env.DB.prepare("SELECT id, name, role FROM members WHERE id=? AND role='team' AND active=1").bind(memberId).first();
    if (!member) throw new HttpError(404, 'Pick your name from the list.');
  } else {
    return bad();
  }
  await env.DB.prepare('UPDATE members SET last_seen=? WHERE id=?').bind(Date.now(), member.id).run();
  return json({ me: member }, 200, { 'set-cookie': sessionCookie(await makeSession(env, member), SESSION_MS / 1000) });
}

// Team members don't have their own PIN; this fills the unique column with something no PIN can match.
const noPin = () => 'none:' + randomToken();

// ---------------------------------------------------------------- settings

async function getSettings(env) {
  const { results } = await env.DB.prepare('SELECT key, value FROM settings').all();
  const raw = { ...DEFAULTS };
  for (const r of results) raw[r.key] = r.value;
  let hours, items;
  try { hours = JSON.parse(raw.hours); } catch { hours = HOURS_DEFAULT; }
  try { items = JSON.parse(raw.items); } catch { items = ITEMS_DEFAULT; }
  if (!Array.isArray(items) || !items.length) items = ITEMS_DEFAULT;
  return {
    hours, items,
    interval: +raw.interval || 30,
    watch_after: +raw.watch_after || 30,
    miss_after: +raw.miss_after || 45,
    repeat_after: +raw.repeat_after || 5,
    low_pct: +raw.low_pct || 90,
    remind_before: Number.isFinite(+raw.remind_before) ? +raw.remind_before : 5,
    shift_split: raw.shift_split || '16:00',
    alerts_on: raw.alerts_on === '1',
    ntfy_url: raw.ntfy_url || '',
    team_pin: raw.team_pin || '',
  };
}

const HM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const hm = (t) => { const m = HM.exec(t); return m ? +m[1] * 60 + +m[2] : null; };

async function saveSettings(req, env) {
  const b = await readJson(req);
  const out = {};
  if (b.hours) {
    const hours = {};
    for (const d of [0, 1, 2, 3, 4, 5, 6]) {
      const h = b.hours[d] || {};
      const closed = !!h.closed;
      if (!closed && (hm(h.open) === null || hm(h.close) === null)) throw new HttpError(400, 'Use times like 11:00 and 00:00 for open and close.');
      if (!closed && hm(h.open) === hm(h.close)) throw new HttpError(400, 'Open and close can\u2019t be the same time.');
      hours[d] = { open: h.open || '11:00', close: h.close || '00:00', closed };
    }
    out.hours = JSON.stringify(hours);
  }
  const num = (k, lo, hi, label, unit = 'minutes') => {
    if (b[k] === undefined) return;
    const v = Math.round(+b[k]);
    if (!(v >= lo && v <= hi)) throw new HttpError(400, `${label} needs to be between ${lo} and ${hi}${unit === '%' ? '%' : ' ' + unit}.`);
    out[k] = String(v);
  };
  num('interval', 10, 120, 'Check every');
  num('watch_after', 5, 180, 'Watch after');
  num('miss_after', 10, 240, 'Miss after');
  num('repeat_after', 5, 240, 'Repeat manager alerts');
  num('low_pct', 50, 100, 'The on-time alert', '%');
  num('remind_before', 0, 20, 'The team heads-up');
  const watch = +(out.watch_after ?? b.watch_after ?? 30), miss = +(out.miss_after ?? b.miss_after ?? 45);
  if (out.watch_after || out.miss_after) {
    if (miss <= watch) throw new HttpError(400, 'Miss has to come after Watch.');
  }
  if (b.shift_split !== undefined) {
    if (hm(b.shift_split) === null) throw new HttpError(400, 'Use a time like 16:00 for the lunch/dinner split.');
    out.shift_split = b.shift_split;
  }
  if (b.items !== undefined) {
    const items = (Array.isArray(b.items) ? b.items : []).map((x) => clean(x, 80)).filter(Boolean);
    if (items.length < 1 || items.length > 12) throw new HttpError(400, 'The checklist needs 1 to 12 items.');
    out.items = JSON.stringify(items);
  }
  if (b.alerts_on !== undefined) out.alerts_on = b.alerts_on ? '1' : '0';
  if (b.team_pin !== undefined) {
    const tp = clean(b.team_pin, 10);
    if (!/^\d{4}$/.test(tp)) throw new HttpError(400, 'The team PIN needs to be exactly 4 numbers.');
    out.team_pin = tp;
  }
  if (b.ntfy_url !== undefined) {
    const u = clean(b.ntfy_url, 300);
    if (u && !/^https:\/\/[^\s]+$/.test(u)) throw new HttpError(400, 'The alert link has to start with https://');
    out.ntfy_url = u;
  }
  const stmt = env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  const ops = Object.entries(out).map(([k, v]) => stmt.bind(k, v));
  if (ops.length) await env.DB.batch(ops);
  return json({ ok: true, settings: publicSettings(await getSettings(env)) });
}

const publicSettings = (s) => ({ ...s });

// ---------------------------------------------------------------- time helpers

const fmtCache = new Map();
function dtf(tz, opts) {
  const k = tz + JSON.stringify(opts);
  if (!fmtCache.has(k)) fmtCache.set(k, new Intl.DateTimeFormat('en-US', { timeZone: tz, ...opts }));
  return fmtCache.get(k);
}
function tzParts(ts, tz) {
  const o = {};
  for (const p of dtf(tz, { hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ts))) o[p.type] = p.value;
  return { y: +o.year, mo: +o.month, d: +o.day, h: +o.hour % 24, mi: +o.minute, s: +o.second };
}
function tzOffset(ts, tz) {
  const p = tzParts(ts, tz);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(ts / 1000) * 1000;
}
// Local wall-clock (date + minutes after midnight, may run past 24h) -> epoch ms
function localToUtc(y, mo, d, minutes, tz) {
  const guess = Date.UTC(y, mo - 1, d, 0, minutes);
  let ts = guess - tzOffset(guess, tz);
  ts = guess - tzOffset(ts, tz);
  return ts;
}
const pad = (n) => String(n).padStart(2, '0');
function bizDate(ts, tz) {
  const p = tzParts(ts - DAY_CUTOFF_MIN * MIN, tz);
  return `${p.y}-${pad(p.mo)}-${pad(p.d)}`;
}
function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}
function dayStart(date, tz) {
  const [y, m, d] = date.split('-').map(Number);
  return localToUtc(y, m, d, DAY_CUTOFF_MIN, tz);
}
function windowFor(date, s, tz) {
  const [y, mo, d] = date.split('-').map(Number);
  const wd = new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
  const h = s.hours[wd] || s.hours[String(wd)];
  if (!h || h.closed) return null;
  const o = hm(h.open), c0 = hm(h.close);
  if (o === null || c0 === null) return null;
  const c = c0 <= o ? c0 + 1440 : c0;
  return { date, wd, openMin: o, closeMin: c, start: localToUtc(y, mo, d, o, tz), end: localToUtc(y, mo, d, c, tz) };
}
function fmtTime(ts, tz) {
  return dtf(tz, { hour: 'numeric', minute: '2-digit' }).format(new Date(ts));
}
function fmtDay(date) {
  const [y, m, d] = date.split('-').map(Number);
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${wd} ${m}/${d}`;
}
const firstName = (n) => String(n || '').split(/\s+/)[0] || 'Someone';

// ---------------------------------------------------------------- team QR

async function roomByTeamToken(env, token) {
  const rr = await env.DB.prepare('SELECT id, name FROM restrooms WHERE team_token=? AND active=1').bind(token).first();
  if (!rr) throw new HttpError(404, 'This QR code isn\u2019t active anymore. Ask a manager for the new one.');
  return rr;
}

async function scanInfo(req, env, s, token) {
  const rr = await roomByTeamToken(env, token);
  const me = await readSession(req, env);
  let last = null;
  if (me) {
    const r = await env.DB.prepare('SELECT c.ts, m.name FROM checks c LEFT JOIN members m ON m.id=c.member_id WHERE c.restroom_id=? ORDER BY c.ts DESC LIMIT 1')
      .bind(rr.id).first();
    if (r) last = { ts: r.ts, by: firstName(r.name) };
  }
  return json({ restroom: rr.name, items: s.items, issues: TEAM_ISSUES, interval: s.interval, last, me: me ? { name: me.name, role: me.role } : null });
}

function pickItems(s, raw) {
  const idx = [...new Set((Array.isArray(raw) ? raw : []).map(Number))].filter((i) => Number.isInteger(i) && i >= 0 && i < s.items.length);
  const done = idx.sort((a, b) => a - b).map((i) => s.items[i]);
  const missed = s.items.filter((_, i) => !idx.includes(i));
  return { done, missed, complete: missed.length === 0 ? 1 : 0 };
}

async function insertCheck(env, roomId, memberId, pick, now) {
  // Ignore a double tap from the same person within a minute
  const dup = await env.DB.prepare('SELECT id, ts FROM checks WHERE restroom_id=? AND member_id=? AND ts>? ORDER BY ts DESC LIMIT 1')
    .bind(roomId, memberId, now - MIN).first();
  if (dup) return dup.ts;
  await env.DB.batch([
    env.DB.prepare('INSERT INTO checks (restroom_id, member_id, ts, items, missed, complete) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(roomId, memberId, now, JSON.stringify(pick.done), JSON.stringify(pick.missed), pick.complete),
    env.DB.prepare('UPDATE members SET last_seen=? WHERE id=?').bind(now, memberId),
    // A fresh check ends any "due" or "overdue" alert for this restroom
    env.DB.prepare('DELETE FROM alert_state WHERE key IN (?, ?)').bind(`due:${roomId}`, `overdue:${roomId}`),
  ]);
  return now;
}

async function scanCheck(req, env, s, token) {
  const rr = await roomByTeamToken(env, token);
  const me = await readSession(req, env);
  if (!me) throw new HttpError(401, 'Please sign in');
  const b = await readJson(req);
  const pick = pickItems(s, b.items);
  if (!pick.complete) throw new HttpError(400, 'Tap every item first, or use \u201cSomething\u2019s wrong\u201d.');
  const ts = await insertCheck(env, rr.id, me.id, pick, Date.now());
  return json({ ok: true, ts, nextDue: ts + s.interval * MIN });
}

async function scanIssue(req, env, ctx, s, token) {
  const rr = await roomByTeamToken(env, token);
  const me = await readSession(req, env);
  if (!me) throw new HttpError(401, 'Please sign in');
  const b = await readJson(req, MAX_PHOTO_CHARS + 20_000);
  const category = clean(b.category, 60);
  if (!TEAM_ISSUES.includes(category)) throw new HttpError(400, 'Pick what\u2019s wrong.');
  const note = clean(b.note, 300);
  let photo = null;
  if (b.photo) {
    if (typeof b.photo !== 'string' || !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(b.photo) || b.photo.length > MAX_PHOTO_CHARS) {
      throw new HttpError(400, 'That photo didn\u2019t work. Try again without it.');
    }
    photo = b.photo;
  }
  const now = Date.now();
  const ins = await env.DB.prepare('INSERT INTO issues (restroom_id, source, member_id, category, note, photo, created_at) VALUES (?, \'team\', ?, ?, ?, ?, ?)')
    .bind(rr.id, me.id, category, note || null, photo, now).run();
  await env.DB.prepare('UPDATE members SET last_seen=? WHERE id=?').bind(now, me.id).run();
  const pick = pickItems(s, b.items);
  let ts = null;
  if (pick.done.length) ts = await insertCheck(env, rr.id, me.id, pick, now);
  ctx.waitUntil(alertNow(env, s, `issue:${ins.meta.last_row_id}`, String(ins.meta.last_row_id),
    `${plain(rr.name)} restroom: ${category}`, [note, `Flagged by ${firstName(me.name)}`].filter(Boolean).join(' - ')));
  return json({ ok: true, loggedCheck: !!ts, ts });
}

// ---------------------------------------------------------------- guest QR

async function guestInfo(env, token) {
  const rr = await env.DB.prepare('SELECT name FROM restrooms WHERE guest_token=? AND active=1').bind(token).first();
  if (!rr) throw new HttpError(404, 'This code isn\u2019t active. Please let any team member know.');
  return json({ restroom: rr.name, options: GUEST_ISSUES });
}

async function guestReport(req, env, ctx, s, token) {
  const rr = await env.DB.prepare('SELECT id, name FROM restrooms WHERE guest_token=? AND active=1').bind(token).first();
  if (!rr) throw new HttpError(404, 'This code isn\u2019t active. Please let any team member know.');
  const b = await readJson(req, 4000);
  const category = clean(b.category, 60);
  if (!GUEST_ISSUES.includes(category)) throw new HttpError(400, 'Pick one of the options.');
  const note = clean(b.note, 200);
  const key = 'guest:' + ip(req);
  if ((await countRecent(env, key, 60 * MIN)) >= 4) {
    return json({ ok: true }); // quietly absorb spam
  }
  await bump(env, key);
  const now = Date.now();
  // Same complaint for the same restroom in the last 10 minutes: don't pile on
  const recent = await env.DB.prepare("SELECT id FROM issues WHERE restroom_id=? AND source='guest' AND category=? AND resolved_at IS NULL AND created_at>?")
    .bind(rr.id, category, now - 10 * MIN).first();
  if (recent) return json({ ok: true });
  const ins = await env.DB.prepare("INSERT INTO issues (restroom_id, source, category, note, created_at) VALUES (?, 'guest', ?, ?, ?)")
    .bind(rr.id, category, note || null, now).run();
  ctx.waitUntil(alertNow(env, s, `issue:${ins.meta.last_row_id}`, String(ins.meta.last_row_id),
    `Guest report: ${plain(rr.name)} restroom`, [category, note].filter(Boolean).join(' - ')));
  return json({ ok: true });
}

// ---------------------------------------------------------------- board

function coverage(win, s, sortedTs, now) {
  const step = s.interval * MIN;
  const n = Math.max(0, Math.floor((win.end - win.start) / step));
  const split = hm(s.shift_split) ?? 960;
  const out = { due: 0, hit: 0, lunch: { due: 0, hit: 0 }, dinner: { due: 0, hit: 0 }, longestGap: 0 };
  let i = 0;
  for (let k = 0; k < n; k++) {
    const a = win.start + k * step, b = a + step;
    while (i < sortedTs.length && sortedTs[i] < a) i++;
    const covered = i < sortedTs.length && sortedTs[i] < b;
    if (!covered && b > now) continue; // slot still open, not missed yet
    const part = win.openMin + k * s.interval < split ? out.lunch : out.dinner;
    out.due++; part.due++;
    if (covered) { out.hit++; part.hit++; }
  }
  const end = Math.min(win.end, now);
  if (end > win.start) {
    let prev = win.start;
    for (const t of sortedTs) {
      if (t < win.start || t > end) continue;
      out.longestGap = Math.max(out.longestGap, t - prev);
      prev = t;
    }
    out.longestGap = Math.max(out.longestGap, end - prev);
  }
  return out;
}
const pct = (o) => (o.due ? Math.round((o.hit / o.due) * 100) : null);

function nextOpening(s, tz, now) {
  let date = bizDate(now, tz);
  for (let i = 0; i < 8; i++) {
    const w = windowFor(date, s, tz);
    if (w && w.start > now) return w.start;
    date = addDays(date, 1);
  }
  return null;
}

function roomStatus(win, s, lastTs, now) {
  if (!win || now < win.start || now >= win.end) return { status: 'closed', since: null, dueAt: null };
  const base = Math.max(lastTs || 0, win.start);
  const since = now - base;
  const status = since <= s.watch_after * MIN ? 'good' : since <= s.miss_after * MIN ? 'watch' : 'miss';
  return { status, since, dueAt: base + s.interval * MIN };
}

async function board(env, s, tz, me, now) {
  const date = bizDate(now, tz);
  const win = windowFor(date, s, tz);
  const isOpen = !!win && now >= win.start && now < win.end;
  const from = dayStart(date, tz);

  const [rooms, todays, lasts, issues, acks] = await Promise.all([
    env.DB.prepare('SELECT id, name FROM restrooms WHERE active=1 ORDER BY sort, id').all(),
    env.DB.prepare('SELECT c.id, c.restroom_id, c.ts, c.complete, c.missed, m.name FROM checks c LEFT JOIN members m ON m.id=c.member_id WHERE c.ts>=? ORDER BY c.ts DESC LIMIT 300').bind(from).all(),
    // Per-restroom MAX uses the (restroom_id, ts) index, so it reads one row each, not the whole history
    env.DB.prepare('SELECT r.id AS restroom_id, (SELECT MAX(ts) FROM checks c WHERE c.restroom_id=r.id) AS ts FROM restrooms r WHERE r.active=1').all(),
    env.DB.prepare('SELECT i.id, i.restroom_id, i.source, i.category, i.note, i.created_at, (i.photo IS NOT NULL) AS has_photo, m.name FROM issues i LEFT JOIN members m ON m.id=i.member_id WHERE i.resolved_at IS NULL ORDER BY i.created_at DESC LIMIT 50').all(),
    env.DB.prepare('SELECT a.key, a.acked_until, m.name FROM alert_state a JOIN members m ON m.id=a.acked_by WHERE a.acked_until>?').bind(now).all(),
  ]);
  // Who tapped "On it" or "Snooze" on an alert
  const ackBy = new Map(acks.results.map((a) => [a.key, { who: firstName(a.name), until: a.acked_until >= ACKED_FOR_GOOD ? null : a.acked_until }]));
  const lastBy = new Map(lasts.results.map((r) => [r.restroom_id, r.ts]));
  const nameBy = new Map(rooms.results.map((r) => [r.id, r.name]));
  const lastWho = new Map();
  for (const c of todays.results) if (!lastWho.has(c.restroom_id)) lastWho.set(c.restroom_id, firstName(c.name));

  const restrooms = rooms.results.map((r) => {
    const st = roomStatus(win, s, lastBy.get(r.id), now);
    const ts = todays.results.filter((c) => c.restroom_id === r.id).map((c) => c.ts).sort((a, b) => a - b);
    const cov = win && now > win.start ? coverage(win, s, ts, now) : null;
    return {
      id: r.id, name: r.name, ...st,
      last: lastBy.get(r.id) || null, lastBy: lastWho.get(r.id) || null,
      checksToday: ts.length, onTimeToday: cov ? pct(cov) : null,
      openIssues: issues.results.filter((i) => i.restroom_id === r.id).length,
      onIt: ackBy.get(`overdue:${r.id}`) || ackBy.get(`low:${r.id}`) || null,
    };
  });

  return {
    now, me: { name: me.name, role: me.role },
    open: isOpen,
    window: win ? { start: win.start, end: win.end } : null,
    nextOpen: isOpen ? null : nextOpening(s, tz, now),
    thresholds: { interval: s.interval, watch: s.watch_after, miss: s.miss_after },
    restrooms,
    issues: issues.results.map((i) => ({
      id: i.id, restroom: nameBy.get(i.restroom_id) || 'Restroom', source: i.source, category: i.category,
      note: i.note, at: i.created_at, hasPhoto: !!i.has_photo, by: i.source === 'team' ? firstName(i.name) : null,
      onIt: ackBy.get(`issue:${i.id}`) || null,
    })),
    log: todays.results.slice(0, 120).map((c) => ({
      id: c.id, restroom: nameBy.get(c.restroom_id) || 'Restroom', ts: c.ts, by: firstName(c.name),
      complete: !!c.complete, missed: safeParse(c.missed),
    })),
  };
}

function safeParse(t) { try { return JSON.parse(t); } catch { return []; } }

async function photo(env, me, id) {
  const r = await env.DB.prepare('SELECT photo FROM issues WHERE id=?').bind(id).first();
  if (!r || !r.photo) throw new HttpError(404, 'No photo');
  const b64 = r.photo.slice(r.photo.indexOf(',') + 1);
  return new Response(unb64(b64), { headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=3600' } });
}
function unb64(s) { return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); }

// ---------------------------------------------------------------- reports

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function reportRange(url, s, tz) {
  const today = bizDate(Date.now(), tz);
  let to = url.searchParams.get('to');
  let from = url.searchParams.get('from');
  if (!DATE_RE.test(to || '')) to = today;
  if (!DATE_RE.test(from || '')) from = addDays(to, -6);
  if (from > to) [from, to] = [to, from];
  let days = 0;
  for (let d = from; d < to; d = addDays(d, 1)) if (++days > 92) throw new HttpError(400, 'Pick 3 months or less.');
  return { from, to };
}

async function buildReport(env, s, tz, from, to, now) {
  const qFrom = dayStart(from, tz), qTo = dayStart(addDays(to, 1), tz);
  const [rooms, checks, issues] = await Promise.all([
    env.DB.prepare('SELECT id, name FROM restrooms WHERE active=1 ORDER BY sort, id').all(),
    env.DB.prepare('SELECT c.restroom_id, c.member_id, c.ts, c.complete, m.name FROM checks c LEFT JOIN members m ON m.id=c.member_id WHERE c.ts>=? AND c.ts<? ORDER BY c.ts').bind(qFrom, qTo).all(),
    env.DB.prepare('SELECT source, member_id, created_at, resolved_at FROM issues WHERE created_at>=? AND created_at<?').bind(qFrom, qTo).all(),
  ]);
  const total = { due: 0, hit: 0, lunch: { due: 0, hit: 0 }, dinner: { due: 0, hit: 0 } };
  const add = (acc, c) => {
    acc.due += c.due; acc.hit += c.hit;
    acc.lunch.due += c.lunch.due; acc.lunch.hit += c.lunch.hit;
    acc.dinner.due += c.dinner.due; acc.dinner.hit += c.dinner.hit;
  };
  const byRoom = new Map(rooms.results.map((r) => [r.id, { name: r.name, due: 0, hit: 0, lunch: { due: 0, hit: 0 }, dinner: { due: 0, hit: 0 } }]));
  const days = [];
  // Sorted check times per restroom, so each day is a quick slice instead of a full scan
  const tsByRoom = new Map(rooms.results.map((r) => [r.id, []]));
  for (const c of checks.results) if (tsByRoom.has(c.restroom_id)) tsByRoom.get(c.restroom_id).push(c.ts);
  const lowerBound = (arr, v) => { let lo = 0, hi = arr.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid] < v) lo = mid + 1; else hi = mid; } return lo; };
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const win = windowFor(d, s, tz);
    const row = { date: d, label: fmtDay(d), closed: !win, restrooms: [] };
    if (win && win.start < now) {
      const dayAcc = { due: 0, hit: 0, lunch: { due: 0, hit: 0 }, dinner: { due: 0, hit: 0 } };
      for (const r of rooms.results) {
        const all = tsByRoom.get(r.id);
        const ts = all.slice(lowerBound(all, win.start - 5 * MIN), lowerBound(all, win.end + 5 * MIN));
        const cov = coverage(win, s, ts, now);
        add(dayAcc, cov); add(total, cov); add(byRoom.get(r.id), cov);
        row.restrooms.push({
          name: r.name, onTime: pct(cov), lunch: pct(cov.lunch), dinner: pct(cov.dinner),
          longestGapMin: Math.round(cov.longestGap / MIN), checks: ts.length,
        });
      }
      row.onTime = pct(dayAcc);
    }
    days.push(row);
  }
  const people = new Map();
  const person = (id, name) => {
    if (!people.has(id)) people.set(id, { name: name || 'Former team member', checks: 0, partial: 0, issues: 0 });
    return people.get(id);
  };
  for (const c of checks.results) {
    const p = person(c.member_id, c.name);
    p.checks++;
    if (!c.complete) p.partial++;
  }
  if (issues.results.some((i) => i.source === 'team')) {
    const ids = [...new Set(issues.results.filter((i) => i.source === 'team').map((i) => i.member_id))];
    const names = new Map();
    for (const id of ids) {
      const m = await env.DB.prepare('SELECT name FROM members WHERE id=?').bind(id).first();
      names.set(id, m ? m.name : null);
    }
    for (const i of issues.results) if (i.source === 'team') person(i.member_id, names.get(i.member_id)).issues++;
  }
  const resolved = issues.results.filter((i) => i.resolved_at);
  const avgFix = resolved.length ? Math.round(resolved.reduce((a, i) => a + (i.resolved_at - i.created_at), 0) / resolved.length / MIN) : null;
  return {
    from, to, label: `${fmtDay(from)} \u2013 ${fmtDay(to)}`,
    summary: {
      onTime: pct(total), lunch: pct(total.lunch), dinner: pct(total.dinner),
      checks: checks.results.length, partial: checks.results.filter((c) => !c.complete).length,
      guestReports: issues.results.filter((i) => i.source === 'guest').length,
      teamIssues: issues.results.filter((i) => i.source === 'team').length,
      avgFixMin: avgFix,
    },
    restrooms: [...byRoom.values()].map((r) => ({ name: r.name, onTime: pct(r), lunch: pct(r.lunch), dinner: pct(r.dinner) })),
    days: days.reverse(),
    people: [...people.values()].sort((a, b) => b.checks - a.checks || a.name.localeCompare(b.name)),
  };
}

async function exportCsv(env, tz, from, to) {
  const { results } = await env.DB.prepare(
    'SELECT c.ts, c.complete, c.missed, r.name AS room, m.name AS who FROM checks c LEFT JOIN restrooms r ON r.id=c.restroom_id LEFT JOIN members m ON m.id=c.member_id WHERE c.ts>=? AND c.ts<? ORDER BY c.ts',
  ).bind(dayStart(from, tz), dayStart(addDays(to, 1), tz)).all();
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['Business day', 'Time', 'Restroom', 'Team member', 'Full reset', 'Missed items'].map(q).join(',')];
  for (const c of results) {
    lines.push([bizDate(c.ts, tz), fmtTime(c.ts, tz), c.room, c.who, c.complete ? 'Yes' : 'No', safeParse(c.missed).join('; ')].map(q).join(','));
  }
  // Leading BOM so Excel reads the apostrophes in "Women's" correctly
  return new Response('\uFEFF' + lines.join('\r\n') + '\r\n', {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="restroom-checks-${from}-to-${to}.csv"`,
      'cache-control': 'no-store',
    },
  });
}

// ---------------------------------------------------------------- admin

async function adminData(env, s) {
  const [members, rooms, phones] = await Promise.all([
    env.DB.prepare('SELECT id, name, role, active FROM members ORDER BY active DESC, role DESC, name').all(),
    env.DB.prepare('SELECT id, name, team_token, guest_token, sort, active FROM restrooms ORDER BY active DESC, sort, id').all(),
    env.DB.prepare('SELECT m.role, COUNT(*) AS n FROM push_subs s JOIN members m ON m.id=s.member_id WHERE m.active=1 GROUP BY m.role').all(),
  ]);
  const phoneCount = { manager: 0, team: 0 };
  for (const r of phones.results) phoneCount[r.role] = r.n;
  return json({ members: members.results, restrooms: rooms.results, settings: publicSettings(s), phones: phoneCount });
}

async function addMember(req, env) {
  const b = await readJson(req);
  const name = clean(b.name, 40);
  const role = b.role === 'manager' ? 'manager' : 'team';
  if (!name) throw new HttpError(400, 'Enter a name.');
  if (role === 'team') {
    // Team members sign in with the shared team PIN, then tap their name
    await env.DB.prepare("INSERT INTO members (name, role, pin_hash, active, created_at) VALUES (?, 'team', ?, 1, ?)")
      .bind(name, noPin(), Date.now()).run();
    return json({ ok: true, name, pin: null });
  }
  let pin = clean(b.pin, 10);
  if (pin) {
    if (!validPin(pin, role)) throw new HttpError(400, 'Manager PINs are 6 digits.');
  } else {
    pin = await uniquePin(env, role);
  }
  try {
    await env.DB.prepare("INSERT INTO members (name, role, pin_hash, active, created_at) VALUES (?, 'manager', ?, 1, ?)")
      .bind(name, await pinHash(env, pin), Date.now()).run();
  } catch (e) {
    if (String(e).includes('UNIQUE')) throw new HttpError(409, 'Another manager already has that PIN. Leave it blank to get a new one.');
    throw e;
  }
  return json({ ok: true, name, pin });
}

// Paste a list of names (one per line); adds team members, skipping names already on the list.
async function addMembersBulk(req, env) {
  const b = await readJson(req, 20_000);
  const names = [...new Set((Array.isArray(b.names) ? b.names : []).map((n) => clean(n, 40)).filter(Boolean))];
  if (!names.length) throw new HttpError(400, 'Paste at least one name.');
  if (names.length > 150) throw new HttpError(400, 'Add 150 names or fewer at a time.');
  const { results } = await env.DB.prepare('SELECT name FROM members').all();
  const have = new Set(results.map((r) => r.name.toLowerCase()));
  const now = Date.now();
  const stmt = env.DB.prepare("INSERT INTO members (name, role, pin_hash, active, created_at) VALUES (?, 'team', ?, 1, ?)");
  const fresh = names.filter((n) => !have.has(n.toLowerCase()));
  if (fresh.length) await env.DB.batch(fresh.map((n) => stmt.bind(n, noPin(), now)));
  return json({ ok: true, added: fresh.length, skipped: names.length - fresh.length });
}

async function editMember(req, env, me, id) {
  const b = await readJson(req);
  const target = await env.DB.prepare('SELECT id, name, role, active FROM members WHERE id=?').bind(id).first();
  if (!target) throw new HttpError(404, 'Not found');
  const otherManagers = async () => (await env.DB.prepare("SELECT COUNT(*) AS c FROM members WHERE role='manager' AND active=1 AND id<>?").bind(id).first()).c;

  if (b.action === 'reset') {
    if (target.role !== 'manager') throw new HttpError(400, 'Team members use the shared team PIN.');
    const pin = await uniquePin(env, target.role);
    await env.DB.prepare('UPDATE members SET pin_hash=? WHERE id=?').bind(await pinHash(env, pin), id).run();
    return json({ ok: true, name: target.name, pin });
  }
  if (b.action === 'deactivate') {
    if (id === me.id) throw new HttpError(400, 'You can\u2019t turn off your own login.');
    await env.DB.prepare('UPDATE members SET active=0 WHERE id=?').bind(id).run();
    return json({ ok: true });
  }
  if (b.action === 'activate') {
    await env.DB.prepare('UPDATE members SET active=1 WHERE id=?').bind(id).run();
    return json({ ok: true });
  }
  if (b.action === 'role') {
    const role = b.role === 'manager' ? 'manager' : 'team';
    if (role === target.role) return json({ ok: true });
    if (target.role === 'manager' && (await otherManagers()) === 0) throw new HttpError(400, 'Keep at least one manager.');
    if (role === 'team') {
      // Back to the shared team PIN
      await env.DB.prepare("UPDATE members SET role='team', pin_hash=? WHERE id=?").bind(noPin(), id).run();
      return json({ ok: true });
    }
    // New manager: give them their own 6-digit PIN
    const pin = await uniquePin(env, 'manager');
    await env.DB.prepare("UPDATE members SET role='manager', pin_hash=? WHERE id=?").bind(await pinHash(env, pin), id).run();
    return json({ ok: true, name: target.name, pin });
  }
  if (b.action === 'rename') {
    const name = clean(b.name, 40);
    if (!name) throw new HttpError(400, 'Enter a name.');
    await env.DB.prepare('UPDATE members SET name=? WHERE id=?').bind(name, id).run();
    return json({ ok: true });
  }
  throw new HttpError(400, 'Bad request');
}

async function addRestroom(req, env) {
  const b = await readJson(req);
  const name = clean(b.name, 40);
  if (!name) throw new HttpError(400, 'Enter a name.');
  const r = await env.DB.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM restrooms').first();
  await env.DB.prepare('INSERT INTO restrooms (name, team_token, guest_token, sort, active, created_at) VALUES (?, ?, ?, ?, 1, ?)')
    .bind(name, randomToken(), randomToken(), r.n, Date.now()).run();
  return json({ ok: true });
}

async function editRestroom(req, env, id) {
  const b = await readJson(req);
  if (b.action === 'rename') {
    const name = clean(b.name, 40);
    if (!name) throw new HttpError(400, 'Enter a name.');
    await env.DB.prepare('UPDATE restrooms SET name=? WHERE id=?').bind(name, id).run();
  } else if (b.action === 'rotate-team') {
    await env.DB.prepare('UPDATE restrooms SET team_token=? WHERE id=?').bind(randomToken(), id).run();
  } else if (b.action === 'rotate-guest') {
    await env.DB.prepare('UPDATE restrooms SET guest_token=? WHERE id=?').bind(randomToken(), id).run();
  } else if (b.action === 'deactivate' || b.action === 'activate') {
    await env.DB.prepare('UPDATE restrooms SET active=? WHERE id=?').bind(b.action === 'activate' ? 1 : 0, id).run();
  } else {
    throw new HttpError(400, 'Bad request');
  }
  return json({ ok: true });
}

// ---------------------------------------------------------------- alerts + cron

const plain = (t) => String(t).replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[^\x20-\x7e]/g, '');

async function notify(env, s, title, message, { priority = 'high', tags = '', force = false } = {}) {
  if (!s.ntfy_url || (!s.alerts_on && !force)) return false;
  try {
    const headers = { Title: plain(title), Priority: priority };
    if (tags) headers.Tags = tags;
    if (env.SITE_URL) headers.Click = env.SITE_URL + '/board';
    const r = await fetch(s.ntfy_url, { method: 'POST', body: message || title, headers });
    return r.ok;
  } catch (e) {
    console.error('notify failed', e);
    return false;
  }
}

// ---------------------------------------------------------------- phone alerts (Web Push)
//
// Encrypted pushes straight to the phone's own push service (Google, Apple, Mozilla, Microsoft),
// signed with this app's VAPID key. Payload encryption follows RFC 8291 (aes128gcm).

const PUSH_HOSTS = /^https:\/\/([a-z0-9-]+\.)*(fcm\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)\//i;

function validEndpoint(env, url) {
  if (typeof url !== 'string' || url.length > 1000) return false;
  if (PUSH_HOSTS.test(url)) return true;
  return env.ALLOW_TEST_PUSH === '1' && /^http:\/\/127\.0\.0\.1:\d+\//.test(url); // local testing only
}

async function pushSubscribe(req, env, me) {
  const b = await readJson(req, 4000);
  const endpoint = b.endpoint;
  const p256dh = String((b.keys && b.keys.p256dh) || '');
  const auth = String((b.keys && b.keys.auth) || '');
  if (!validEndpoint(env, endpoint)) throw new HttpError(400, 'This browser\u2019s alert service isn\u2019t supported. Try Chrome or Safari.');
  if (!/^[A-Za-z0-9_-]{80,100}$/.test(p256dh) || !/^[A-Za-z0-9_-]{16,32}$/.test(auth)) throw new HttpError(400, 'Bad request');
  await env.DB.prepare(
    `INSERT INTO push_subs (member_id, endpoint, p256dh, auth, created_at, fails) VALUES (?, ?, ?, ?, ?, 0)
     ON CONFLICT(endpoint) DO UPDATE SET member_id=excluded.member_id, p256dh=excluded.p256dh, auth=excluded.auth, fails=0`,
  ).bind(me.id, endpoint, p256dh, auth, Date.now()).run();
  await env.DB.prepare('UPDATE members SET last_seen=? WHERE id=?').bind(Date.now(), me.id).run();
  return json({ ok: true });
}

const concatBytes = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
async function hmacBytes(key, data) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}

async function encryptPayload(sub, plaintext) {
  const uaPublic = unb64u(sub.p256dh);
  const authSecret = unb64u(sub.auth);
  const local = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, local.privateKey, 256));
  const prkKey = await hmacBytes(authSecret, shared);
  const ikm = await hmacBytes(prkKey, concatBytes(enc.encode('WebPush: info\0'), uaPublic, asPublic, Uint8Array.of(1)));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmacBytes(salt, ikm);
  const cek = (await hmacBytes(prk, concatBytes(enc.encode('Content-Encoding: aes128gcm\0'), Uint8Array.of(1)))).slice(0, 16);
  const nonce = (await hmacBytes(prk, concatBytes(enc.encode('Content-Encoding: nonce\0'), Uint8Array.of(1)))).slice(0, 12);
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, concatBytes(plaintext, Uint8Array.of(2))));
  const header = new Uint8Array(21 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = asPublic.length;
  header.set(asPublic, 21);
  return concatBytes(header, sealed);
}

let vapidKey = null;
const vapidCache = new Map();
async function vapidJwt(env, audience) {
  const hit = vapidCache.get(audience);
  const nowSec = Math.floor(Date.now() / 1000);
  if (hit && hit.exp - 600 > nowSec) return hit.jwt;
  if (!vapidKey) {
    vapidKey = await crypto.subtle.importKey('jwk', JSON.parse(env.VAPID_PRIVATE_JWK), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  }
  const exp = nowSec + 12 * 3600;
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(enc.encode(JSON.stringify({ aud: audience, exp, sub: env.SITE_URL || 'mailto:alerts@example.com' })));
  const sig = b64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, vapidKey, enc.encode(`${head}.${claims}`)));
  const jwt = `${head}.${claims}.${sig}`;
  vapidCache.set(audience, { jwt, exp });
  return jwt;
}

async function webPush(env, sub, payload) {
  const body = await encryptPayload(sub, enc.encode(JSON.stringify(payload)));
  const u = new URL(sub.endpoint);
  const r = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: `vapid t=${await vapidJwt(env, `${u.protocol}//${u.host}`)}, k=${env.VAPID_PUBLIC_KEY}`,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: '900',
      Urgency: 'high',
    },
    body,
  });
  return r.status;
}

// audience: 'managers' | 'team' (signed in or checked in the last 4 hours) | { member: id }
async function pushTo(env, audience, build) {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_JWK) return { total: 0, sent: 0, failed: 0 };
  const base = 'SELECT s.id, s.member_id, s.endpoint, s.p256dh, s.auth, s.fails FROM push_subs s JOIN members m ON m.id=s.member_id WHERE m.active=1';
  let stmt;
  if (audience === 'managers') stmt = env.DB.prepare(`${base} AND m.role='manager'`);
  else if (audience === 'team') stmt = env.DB.prepare(`${base} AND m.role='team' AND m.last_seen>?`).bind(Date.now() - TEAM_ACTIVE_MS);
  else stmt = env.DB.prepare(`${base} AND s.member_id=?`).bind(audience.member);
  const { results } = await stmt.all();
  let sent = 0, failed = 0;
  await Promise.all(results.map(async (sub) => {
    let status = 0;
    try { status = await webPush(env, sub, await build(sub)); } catch (e) { console.error('push failed', e && e.message); }
    if (status >= 200 && status < 300) {
      sent++;
      await env.DB.prepare('UPDATE push_subs SET last_ok_at=?, fails=0 WHERE id=?').bind(Date.now(), sub.id).run();
    } else {
      failed++;
      // 404/410: the phone turned alerts off or reinstalled. Drop it. Other errors: drop after 10 in a row.
      if (status === 404 || status === 410 || sub.fails >= 9) await env.DB.prepare('DELETE FROM push_subs WHERE id=?').bind(sub.id).run();
      else await env.DB.prepare('UPDATE push_subs SET fails=fails+1 WHERE id=?').bind(sub.id).run();
    }
  }));
  return { total: results.length, sent, failed };
}

// "On it" / "Snooze" buttons on a manager alert carry this signed token, so they work without a login.
async function ackToken(env, key, episode, memberId) {
  const p = b64u(enc.encode(JSON.stringify({ k: key, e: episode, m: memberId, x: Date.now() + 12 * 3600e3 })));
  return `${p}.${await sign(env, 'ack:' + p)}`;
}

async function pushAck(req, env) {
  const b = await readJson(req, 3000);
  const [p, sig] = String(b.token || '').split('.');
  if (!p || !sig || sig !== (await sign(env, 'ack:' + p))) throw new HttpError(400, 'Bad request');
  let d;
  try { d = JSON.parse(new TextDecoder().decode(unb64u(p))); } catch { throw new HttpError(400, 'Bad request'); }
  if (!d || d.x < Date.now()) throw new HttpError(410, 'That alert is too old.');
  const row = await env.DB.prepare('SELECT episode FROM alert_state WHERE key=?').bind(d.k).first();
  if (!row || row.episode !== d.e) return json({ ok: true, stale: true });
  const now = Date.now();
  const until = b.action === 'snooze' ? now + SNOOZE_MS : ACKED_FOR_GOOD;
  await env.DB.prepare('UPDATE alert_state SET acked_until=?, acked_by=?, updated_at=? WHERE key=?').bind(until, d.m || null, now, d.k).run();
  return json({ ok: true });
}

function alertPayload(a) {
  return { title: a.title, body: a.body, tag: a.key, url: a.url || '/board', ts: Date.now(), sticky: a.audience === 'managers' };
}

async function sendAlert(env, s, a) {
  const res = await pushTo(env, a.audience, async (sub) => {
    const payload = alertPayload(a);
    if (a.audience === 'managers') payload.ack = await ackToken(env, a.key, a.episode, sub.member_id);
    return payload;
  });
  // Optional ntfy copy, first alert only (ntfy can keep ringing on its own)
  if (a.audience === 'managers' && a.first) await notify(env, s, a.title, a.body, { priority: 'urgent' });
  return res;
}

// Right away, for a brand-new issue; the 5-minute timer handles repeats.
async function alertNow(env, s, key, episode, title, body) {
  if (!s.alerts_on) return;
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO alert_state (key, episode, last_sent, count, acked_until, updated_at) VALUES (?, ?, ?, 1, 0, ?)
     ON CONFLICT(key) DO UPDATE SET episode=excluded.episode, last_sent=excluded.last_sent, count=1, acked_until=0, acked_by=NULL, updated_at=excluded.updated_at`,
  ).bind(key, episode, now, now).run();
  await sendAlert(env, s, { key, episode, audience: 'managers', title, body, first: true });
}

// What should be alerting right now. Each entry: key, episode (changes when it's a new problem), audience, text.
async function wantedAlerts(env, s, tz, now) {
  const want = new Map();
  const date = bizDate(now, tz);
  const win = windowFor(date, s, tz);
  const open = !!win && now >= win.start && now < win.end;
  if (open) {
    const [rooms, todays] = await Promise.all([
      env.DB.prepare('SELECT r.id, r.name, r.team_token, (SELECT MAX(ts) FROM checks c WHERE c.restroom_id=r.id) AS last FROM restrooms r WHERE r.active=1').all(),
      env.DB.prepare('SELECT restroom_id, ts FROM checks WHERE ts>=? ORDER BY ts').bind(dayStart(date, tz)).all(),
    ]);
    for (const r of rooms.results) {
      const name = plain(r.name);
      const st = roomStatus(win, s, r.last, now);
      const base = Math.max(r.last || 0, win.start);
      const mins = Math.round(st.since / MIN);
      const lastToday = r.last && r.last >= win.start;
      if (s.remind_before > 0 && st.status !== 'miss' && st.since >= (s.interval - s.remind_before) * MIN) {
        want.set(`due:${r.id}`, {
          key: `due:${r.id}`, episode: String(base), audience: 'team', once: true, url: `/r/${r.team_token}`,
          title: `${name} restroom is due`,
          body: `Check and reset it by ${fmtTime(base + s.interval * MIN, tz)}.${lastToday ? ` Last check ${fmtTime(r.last, tz)}.` : ''}`,
        });
      }
      if (st.status === 'miss') {
        want.set(`overdue:${r.id}`, {
          key: `overdue:${r.id}`, episode: String(base), audience: 'managers',
          title: `${name} restroom is overdue`,
          body: lastToday ? `No check in ${mins} min (last at ${fmtTime(r.last, tz)}).` : `No check yet since opening (${mins} min).`,
        });
      }
      const ts = todays.results.filter((c) => c.restroom_id === r.id).map((c) => c.ts);
      const cov = coverage(win, s, ts, now);
      const p = pct(cov);
      if (p !== null && p < s.low_pct) {
        want.set(`low:${r.id}`, {
          key: `low:${r.id}`, episode: date, audience: 'managers',
          title: `${name} is at ${p}% on time`,
          body: `${cov.hit} of ${cov.due} check windows made today. Goal is ${s.low_pct}%.`,
        });
      }
    }
    const { results: issues } = await env.DB.prepare(
      'SELECT i.id, i.source, i.category, r.name FROM issues i JOIN restrooms r ON r.id=i.restroom_id WHERE i.resolved_at IS NULL',
    ).all();
    for (const i of issues) {
      want.set(`issue:${i.id}`, {
        key: `issue:${i.id}`, episode: String(i.id), audience: 'managers',
        title: `${i.source === 'guest' ? 'Guest report: ' : ''}${plain(i.name)} restroom`,
        body: `${i.category}. Still open.`,
      });
    }
  }
  return { want, open };
}

async function runCron(env, now) {
  const s = await getSettings(env);
  const tz = env.TIMEZONE || 'America/Detroit';
  const sent = [];
  if (s.alerts_on) {
    const { want, open } = await wantedAlerts(env, s, tz, now);
    const { results } = await env.DB.prepare('SELECT * FROM alert_state').all();
    const states = new Map(results.map((r) => [r.key, r]));
    const ops = [];
    for (const a of want.values()) {
      let st = states.get(a.key);
      if (!st || st.episode !== a.episode) st = { key: a.key, episode: a.episode, last_sent: 0, count: 0, acked_until: 0, acked_by: null };
      const due = a.once
        ? st.count === 0
        : now >= st.acked_until && now - st.last_sent >= s.repeat_after * MIN - 30_000; // 30s slack for timer jitter
      if (due) {
        const r = await sendAlert(env, s, { ...a, first: st.count === 0 });
        st.last_sent = now;
        st.count += 1;
        sent.push(`${a.key} -> ${r.sent}/${r.total}`);
      }
      ops.push(env.DB.prepare(
        `INSERT INTO alert_state (key, episode, last_sent, count, acked_until, acked_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET episode=excluded.episode, last_sent=excluded.last_sent, count=excluded.count,
           acked_until=excluded.acked_until, acked_by=excluded.acked_by, updated_at=excluded.updated_at`,
      ).bind(st.key, st.episode, st.last_sent, st.count, st.acked_until, st.acked_by, now));
    }
    // Problems that cleared up stop alerting. Open issues keep their state overnight so "On it" sticks.
    for (const key of states.keys()) {
      if (want.has(key)) continue;
      if (key.startsWith('issue:') && !open) continue;
      ops.push(env.DB.prepare('DELETE FROM alert_state WHERE key=?').bind(key));
    }
    if (ops.length) await env.DB.batch(ops);
  }
  // housekeeping, once a day around 5 AM
  const lp = tzParts(now, tz);
  if (lp.h === 5 && lp.mi < 5) await env.DB.batch([
    env.DB.prepare('DELETE FROM throttle WHERE ts<?').bind(now - 24 * 3600e3),
    env.DB.prepare('UPDATE issues SET photo=NULL WHERE photo IS NOT NULL AND created_at<?').bind(now - 30 * 24 * 3600e3),
  ]);
  return sent;
}
