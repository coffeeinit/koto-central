import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { v1Store } from './kotoV1Store.ts';

const RUNTIME_SESSION_KEY = crypto.randomBytes(32);
const SESSION_COOKIE_NAME = 'koto_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface SessionInfo {
  user: string;
  url: string;
  exp: number;
}

function getSigningKey(): Buffer {
  const envKey = process.env.KOTO_SESSION_SECRET?.trim();
  if (envKey) return crypto.createHash('sha256').update(envKey).digest();
  return RUNTIME_SESSION_KEY;
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  const hashA = crypto.createHash('sha256').update(bufA).digest();
  const hashB = crypto.createHash('sha256').update(bufB).digest();
  return bufA.length === bufB.length && crypto.timingSafeEqual(hashA, hashB);
}

export function hashSecret(secret: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(secret, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifySecretHash(secret: string, storedHash: string): boolean {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, expectedHex] = storedHash.split(':');
  if (!salt || !expectedHex) return false;
  try {
    const derived = crypto.scryptSync(secret, salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function isAuthConfigured(): boolean {
  return Boolean(
    process.env.KOTO_AUTH_SECRET?.trim() ||
      process.env.KOTO_CLI_TOKEN?.trim() ||
      v1Store.state.auth_secret_hash,
  );
}

export function isSetupAvailable(): boolean {
  return !process.env.KOTO_AUTH_SECRET?.trim() && !v1Store.state.auth_secret_hash;
}

export function verifyKotoSecret(presented: string): { valid: boolean; identity: string } {
  const secret = presented.trim();
  if (!secret) return { valid: false, identity: '' };

  const envAuthSecret = process.env.KOTO_AUTH_SECRET?.trim();
  if (envAuthSecret && timingSafeStringEqual(secret, envAuthSecret)) {
    return { valid: true, identity: 'koto-operator' };
  }

  const envCliToken = process.env.KOTO_CLI_TOKEN?.trim();
  if (envCliToken && timingSafeStringEqual(secret, envCliToken)) {
    return { valid: true, identity: 'koto-cli' };
  }

  if (v1Store.state.auth_secret_hash && verifySecretHash(secret, v1Store.state.auth_secret_hash)) {
    return { valid: true, identity: 'koto-operator' };
  }

  for (const tok of v1Store.state.central_tokens) {
    if (timingSafeStringEqual(secret, tok.token)) {
      tok.last_used_at = new Date().toISOString().replace('T', ' ').slice(0, 19);
      v1Store.save();
      return { valid: true, identity: `cli:${tok.label}` };
    }
  }

  for (const host of v1Store.state.linked_hosts) {
    if (host.token && timingSafeStringEqual(secret, host.token)) {
      return { valid: true, identity: `host:${host.name}` };
    }
  }

  return { valid: false, identity: '' };
}

export function isSafeHttpUrl(raw: string): { valid: boolean; reason?: string; normalized?: string; parsed?: URL } {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { valid: false, reason: 'URL must start with http:// or https://' };
    }
    const host = parsed.hostname.toLowerCase();
    if (host === '169.254.169.254' || host === 'metadata.google.internal') {
      return { valid: false, reason: 'Metadata endpoints are blocked.' };
    }
    const normalized = `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
    return { valid: true, normalized, parsed };
  } catch {
    return { valid: false, reason: 'Enter a valid Koto URL (e.g. https://... or http://127.0.0.1:8080).' };
  }
}

export function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie || '';
  const out: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    try {
      out[decodeURIComponent(part.slice(0, idx).trim())] = decodeURIComponent(
        part.slice(idx + 1).trim(),
      );
    } catch {
      // ignore malformed cookie parts
    }
  }
  return out;
}

function signSession(info: SessionInfo): string {
  const payload = Buffer.from(JSON.stringify(info), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSigningKey()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySessionToken(token: string): SessionInfo | null {
  const dot = token.indexOf('.');
  if (dot <= 0) return null;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!sig) return null;

  const expected = crypto.createHmac('sha256', getSigningKey()).update(payload).digest('base64url');
  if (!timingSafeStringEqual(sig, expected)) return null;

  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as SessionInfo;
    if (!decoded || !decoded.user || typeof decoded.exp !== 'number' || decoded.exp < Date.now()) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export function getSessionFromRequest(req: Request): SessionInfo | null {
  const cookies = parseCookies(req);
  const token = cookies[SESSION_COOKIE_NAME];
  if (!token) return null;
  return verifySessionToken(token);
}

export function setSessionCookie(req: Request, res: Response, user: string, url: string): void {
  const token = signSession({
    user,
    url,
    exp: Date.now() + SESSION_TTL_MS,
  });
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const attrs = ['Path=/', 'HttpOnly', 'Max-Age=604800'];
  if (isHttps) {
    attrs.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    attrs.push('SameSite=None', 'Partitioned');
  }
  res.setHeader('Set-Cookie', `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; ${attrs.join('; ')}`);
}

export function clearSessionCookie(req: Request, res: Response): void {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const attrs = ['Path=/', 'HttpOnly', 'Max-Age=0'];
  if (isHttps) {
    attrs.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    attrs.push('SameSite=None', 'Partitioned');
  }
  res.setHeader('Set-Cookie', `${SESSION_COOKIE_NAME}=; ${attrs.join('; ')}`);
}

export function getBearerSecret(req: Request): string {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) return '';
  return auth.slice(7).trim();
}

export function getAuthorizedIdentity(req: Request): string | null {
  const bearer = getBearerSecret(req);
  if (bearer) {
    const check = verifyKotoSecret(bearer);
    return check.valid ? check.identity : null;
  }
  const session = getSessionFromRequest(req);
  return session ? session.user : null;
}

export function isSameOriginMutationAllowed(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  if (getBearerSecret(req)) return true;

  const expectedHost = String(req.headers['x-forwarded-host'] || req.get('host') || '').toLowerCase();
  const origin = req.headers.origin;
  if (origin) {
    try {
      const originHost = new URL(String(origin)).host.toLowerCase();
      return Boolean(expectedHost && originHost === expectedHost);
    } catch {
      return false;
    }
  }
  return Boolean(req.headers['x-requested-with']);
}

export function requireCookieOriginProtection(req: Request, res: Response, next: NextFunction): void {
  if (!isSameOriginMutationAllowed(req)) {
    res.status(403).json({ error: 'Cross-origin mutation blocked.' });
    return;
  }
  next();
}
