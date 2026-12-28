/**
 * Gateway streaming Ayun.
 *
 * Satu pintu untuk seluruh siklus:
 *   ch  -> tantangan proof-of-work
 *   ses -> verifikasi PoW, terbitkan sesi + metadata film
 *   ls  -> sewa tiket pemutar berumur pendek (10-15 dtk) + kunci AES per permintaan
 *   rd  -> kirim potongan media terenkripsi AES-256-GCM (init atau segmen)
 *
 * tidak ada berkas media yang bisa diakses lewat URL statis.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(MODULE_DIR, '..');

const clampInt = (value, min, max, fallback) => {
  const parsed = Number.parseInt(value ?? '', 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
};

const TOKEN_TTL_MS = clampInt(process.env.TOKEN_TTL_SECONDS, 10, 15, 12) * 1000;
const SESSION_TTL_MS = clampInt(process.env.SESSION_TTL_SECONDS, 60, 3600, 900) * 1000;
const POW_DIFFICULTY = clampInt(process.env.POW_DIFFICULTY, 1, 5, 3);
const CHALLENGE_TTL_MS = clampInt(process.env.CHALLENGE_TTL_SECONDS, 10, 120, 45) * 1000;

// Rahasia pengembangan. Di produksi, isi MEDIA_MASTER_SECRET di dashboard Vercel.
const MASTER_SECRET = process.env.MEDIA_MASTER_SECRET || 'ayun-dev-secret-ganti-di-produksi';
const SEAL_KEY = crypto.createHash('sha256').update(`ayun:seal:v1:${MASTER_SECRET}`).digest();

const MAX_BODY_CHARS = 4096;
const MAX_SEGMENT_BYTES = 8 * 1024 * 1024;

let mediaCache = null;
let tick = 0;
const usedTokens = new Map();
const rateBuckets = new Map();

function findMediaDir() {
  const candidates = [
    process.env.AYUN_MEDIA_DIR,
    path.join(process.cwd(), 'private', 'media'),
    path.join(PROJECT_ROOT, 'private', 'media'),
    path.join(PROJECT_ROOT, '..', 'private', 'media'),
    '/var/task/private/media',
    path.join(process.cwd(), 'api', 'private', 'media'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'meta.json'))) return candidate;
  }
  throw new Error('Direktori media privat tidak ditemukan.');
}

function getMedia() {
  if (mediaCache) return mediaCache;
  const dir = findMediaDir();
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
  if (!Array.isArray(meta.segments) || meta.segments.length === 0) {
    throw new Error('Metadata media tidak lengkap.');
  }
  const read = (file) => {
    const full = path.resolve(dir, file);
    if (!full.startsWith(path.resolve(dir) + path.sep)) throw new Error('Nama berkas media tidak aman.');
    const buffer = fs.readFileSync(full);
    if (buffer.length > MAX_SEGMENT_BYTES) throw new Error('Berkas media terlalu besar.');
    return buffer;
  };
  const init = read(meta.init.file);
  const segments = meta.segments.map((segment) => read(segment.file));
  mediaCache = { meta, init, segments };
  return mediaCache;
}

function prune() {
  tick += 1;
  if (tick % 64 !== 0) return;
  const now = Date.now();
  for (const [key, exp] of usedTokens) if (exp <= now) usedTokens.delete(key);
  for (const [key, bucket] of rateBuckets) if (bucket.reset <= now) rateBuckets.delete(key);
  if (rateBuckets.size > 20000) rateBuckets.clear();
}

function limitRate(bucketKey, limit, windowMs) {
  prune();
  const now = Date.now();
  let bucket = rateBuckets.get(bucketKey);
  if (!bucket || bucket.reset <= now) {
    bucket = { count: 0, reset: now + windowMs };
    rateBuckets.set(bucketKey, bucket);
  }
  bucket.count += 1;
  return bucket.count <= limit;
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function hashCode(value) {
  return sha256Hex(`ayun:fid:${value}`).slice(0, 32);
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

/** Token tertutup: payload dienkripsi AES-256-GCM, bukan sekadar base64. */
function seal(kind, payload, ttlMs) {
  const now = Date.now();
  const body = Buffer.from(JSON.stringify({
    ...payload,
    ty: kind,
    iat: now,
    exp: now + ttlMs,
    jti: crypto.randomBytes(10).toString('base64url'),
  }));
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', SEAL_KEY, iv);
  cipher.setAAD(Buffer.from(`ayun:${kind}`, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(body), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `st.${iv.toString('base64url')}.${encrypted.toString('base64url')}.${tag.toString('base64url')}`;
}

function unseal(token, kind) {
  if (typeof token !== 'string' || token.length < 24 || token.length > 4096) return { ok: false };
  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== 'st') return { ok: false };
  try {
    const iv = Buffer.from(parts[1], 'base64url');
    const encrypted = Buffer.from(parts[2], 'base64url');
    const tag = Buffer.from(parts[3], 'base64url');
    if (iv.length !== 12 || tag.length !== 16) return { ok: false };
    const decipher = crypto.createDecipheriv('aes-256-gcm', SEAL_KEY, iv);
    decipher.setAAD(Buffer.from(`ayun:${kind}`, 'utf8'));
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    const data = JSON.parse(plain.toString('utf8'));
    if (!data || data.ty !== kind || typeof data.exp !== 'number') return { ok: false };
    if (Date.now() >= data.exp) return { ok: false };
    return { ok: true, data };
  } catch {
    return { ok: false };
  }
}

function markUsed(jti, exp) {
  if (!jti || typeof exp !== 'number') return;
  usedTokens.set(jti, exp);
}

function isUsed(jti) {
  prune();
  const exp = usedTokens.get(jti);
  if (exp === undefined) return false;
  if (exp <= Date.now()) {
    usedTokens.delete(jti);
    return false;
  }
  return true;
}

function validFid(fid) {
  return typeof fid === 'string' && /^[a-f0-9]{16,64}$/i.test(fid);
}

function clientIp(headers) {
  const forwarded = headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) return forwarded.split(',')[0].trim().slice(0, 64);
  return String(headers['x-real-ip'] || 'local').slice(0, 64);
}

function sameOrigin(headers) {
  const origin = headers.origin;
  if (!origin) return true;
  const allowed = new Set();
  const addHosts = (value) => {
    for (const part of String(value || '').split(',')) {
      const host = part.trim().toLowerCase();
      if (!host) continue;
      try {
        allowed.add(new URL(host.includes('://') ? host : `https://${host}`).host.toLowerCase());
      } catch {
        // Abaikan entri yang bukan host valid.
      }
    }
  };
  addHosts(headers['x-forwarded-host']);
  addHosts(headers.host);
  addHosts(process.env.AYUN_ALLOWED_ORIGINS);
  try {
    return allowed.has(new URL(origin).host.toLowerCase());
  } catch {
    return false;
  }
}

const baseHeaders = {
  'cache-control': 'no-store, no-cache, must-revalidate, private',
  pragma: 'no-cache',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
  vary: 'Origin',
};

function json(status, payload, extraHeaders = {}) {
  return {
    status,
    headers: { ...baseHeaders, 'content-type': 'application/json; charset=utf-8', ...extraHeaders },
    body: JSON.stringify(payload),
  };
}

function fail(status, code = 'E_GATE', extraHeaders = {}) {
  return json(status, { e: code }, extraHeaders);
}

function parseBody(rawBody) {
  if (rawBody && typeof rawBody === 'object' && !Buffer.isBuffer(rawBody)) return rawBody;
  let text;
  if (Buffer.isBuffer(rawBody)) text = rawBody.toString('utf8');
  else if (typeof rawBody === 'string') text = rawBody;
  else return null;
  if (!text || text.length > MAX_BODY_CHARS) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function publicMeta(meta) {
  return {
    p: meta.segments.length,
    d: meta.duration,
    q: meta.segments.map((segment) => segment.duration),
    m: meta.mime,
    t: TOKEN_TTL_MS,
    g: meta.segmentSeconds,
    w: meta.width,
    h: meta.height,
    c: meta.chapters,
  };
}

async function opChallenge(body, headers, ip) {
  if (!limitRate(`ch:${ip}`, 40, 60_000)) return fail(429, 'E_RATE', { 'retry-after': '30' });
  if (!validFid(body.f)) return fail(400, 'E_REQ');
  const seed = crypto.randomBytes(16).toString('hex');
  const difficulty = POW_DIFFICULTY;
  const challenge = seal('ch', { s: seed, d: difficulty, f: hashCode(body.f) }, CHALLENGE_TTL_MS);
  return json(200, { c: challenge, s: seed, d: difficulty });
}

async function opSession(body, headers, ip) {
  if (!limitRate(`ses:${ip}`, 30, 60_000)) return fail(429, 'E_RATE', { 'retry-after': '30' });
  if (!validFid(body.f) || typeof body.c !== 'string' || body.c.length > 2048) return fail(400, 'E_REQ');
  const nonce = String(body.n ?? '');
  if (!/^\d{1,20}$/.test(nonce)) return fail(400, 'E_REQ');

  const opened = unseal(body.c, 'ch');
  if (!opened.ok) return fail(401, 'E_GATE');
  const challenge = opened.data;
  if (!safeEqual(challenge.f, hashCode(body.f))) return fail(401, 'E_GATE');
  if (isUsed(challenge.jti)) return fail(401, 'E_GATE');

  const difficulty = clampInt(challenge.d, 1, 5, 3);
  const digest = sha256Hex(`${challenge.s}:${nonce}`);
  if (!digest.startsWith('0'.repeat(difficulty))) return fail(401, 'E_GATE');

  markUsed(challenge.jti, challenge.exp);
  const meta = getMedia().meta;
  const sessionId = crypto.randomBytes(16).toString('hex');
  const sessionToken = seal('ses', { sid: sessionId, f: challenge.f }, SESSION_TTL_MS);
  return json(200, {
    t: sessionToken,
    e: Date.now() + SESSION_TTL_MS,
    m: publicMeta(meta),
  });
}

async function opLease(body, headers, ip) {
  if (!limitRate(`ls:${ip}`, 300, 60_000)) return fail(429, 'E_RATE', { 'retry-after': '20' });
  const authorization = typeof headers.authorization === 'string' ? headers.authorization : '';
  const sessionToken = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
  const fid = typeof headers['x-ayun-fp'] === 'string' ? headers['x-ayun-fp'] : '';
  if (!sessionToken || !validFid(fid)) return fail(401, 'E_GATE');

  const opened = unseal(sessionToken, 'ses');
  if (!opened.ok) return fail(401, 'E_GATE');
  const session = opened.data;
  if (!safeEqual(session.f, hashCode(fid))) return fail(401, 'E_GATE');

  const meta = getMedia().meta;
  const part = Number(body.p);
  if (!Number.isInteger(part) || part < 0 || part > meta.segments.length) return fail(400, 'E_REQ');

  const key = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const ticket = seal('tkt', {
    s: session.sid,
    p: part,
    f: session.f,
    k: key.toString('base64url'),
    v: iv.toString('base64url'),
  }, TOKEN_TTL_MS);

  return json(200, {
    t: ticket,
    k: key.toString('base64url'),
    v: iv.toString('base64url'),
    e: Date.now() + TOKEN_TTL_MS,
  });
}

async function opRead(body, headers, ip) {
  if (!limitRate(`rd:${ip}`, 300, 60_000)) return fail(429, 'E_RATE', { 'retry-after': '20' });
  const ticketValue = typeof headers['x-ayun-ticket'] === 'string' ? headers['x-ayun-ticket'] : '';
  const fid = typeof headers['x-ayun-fp'] === 'string' ? headers['x-ayun-fp'] : '';
  if (!ticketValue || !validFid(fid)) return fail(401, 'E_GATE');

  const opened = unseal(ticketValue, 'tkt');
  if (!opened.ok) return fail(401, 'E_GATE');
  const ticket = opened.data;
  if (!safeEqual(ticket.f, hashCode(fid))) return fail(401, 'E_GATE');

  const part = Number(body.p);
  if (!Number.isInteger(part) || part !== ticket.p) return fail(401, 'E_GATE');
  if (isUsed(ticket.jti)) return fail(401, 'E_GATE');
  markUsed(ticket.jti, ticket.exp);

  const media = getMedia();
  const plain = part === 0 ? media.init : media.segments[part - 1];
  if (!plain) return fail(401, 'E_GATE');

  try {
    const key = Buffer.from(ticket.k, 'base64url');
    const iv = Buffer.from(ticket.v, 'base64url');
    if (key.length !== 32 || iv.length !== 12) return fail(401, 'E_GATE');
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(ticketValue, 'utf8'));
    const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    const payload = Buffer.concat([encrypted, tag]);
    return {
      status: 200,
      headers: {
        ...baseHeaders,
        'content-type': 'application/octet-stream',
        'content-length': String(payload.length),
        'content-disposition': 'inline',
      },
      body: payload,
    };
  } catch (error) {
    console.error('ayun:gagal-enkripsi', error?.message || error);
    return fail(500, 'E_TEMP');
  }
}

/**
 * Titik masuk universal untuk Vercel Functions dan middleware Vite.
 * @param {{method?: string, headers?: Record<string,string|string[]|undefined>, body?: unknown}} request
 */
export async function handleGateway(request = {}) {
  const headers = {};
  for (const [key, value] of Object.entries(request.headers || {})) {
    headers[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value ?? '');
  }
  const method = String(request.method || 'GET').toUpperCase();
  if (method !== 'POST') return fail(405, 'E_METHOD', { allow: 'POST' });
  if (!sameOrigin(headers)) return fail(403, 'E_ORIGIN');

  const contentType = String(headers['content-type'] || '').toLowerCase();
  const parsed = parseBody(request.body);
  if (!contentType.includes('application/json') && !(request.body && typeof request.body === 'object' && !Buffer.isBuffer(request.body))) {
    return fail(415, 'E_REQ');
  }
  if (!parsed) return fail(400, 'E_REQ');

  const ip = clientIp(headers);
  const op = parsed.o;
  try {
    if (op === 'ch') return await opChallenge(parsed, headers, ip);
    if (op === 'ses') return await opSession(parsed, headers, ip);
    if (op === 'ls') return await opLease(parsed, headers, ip);
    if (op === 'rd') return await opRead(parsed, headers, ip);
    return fail(400, 'E_REQ');
  } catch (error) {
    console.error('ayun:gateway-error', error?.message || error);
    return fail(500, 'E_TEMP');
  }
}

export const gatewayConfig = {
  tokenTtlSeconds: TOKEN_TTL_MS / 1000,
  sessionTtlSeconds: SESSION_TTL_MS / 1000,
  powDifficulty: POW_DIFFICULTY,
};
