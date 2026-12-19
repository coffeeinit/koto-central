import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { v1Store } from './kotoV1Store.ts';
import { tokenMatchesHash } from './agent.ts';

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
  return true; // Admin login always exists. See adminAuthState.
}

export function isSetupAvailable(): boolean {
  return false; // First setup is gone. Default admin login replaces it.
}

// Simple admin login. No RBAC: one admin account has full access.
// Credential order: a changed password hash in state wins, then the
// KOTO_ADMIN_USER / KOTO_ADMIN_PASSWORD env pair, then the built-in
// default admin/admin. The default sets must_change_password, and the
// UI shows a warning banner until the password changes. The admin
// password is a login credential only; it is not a bearer token.
export interface AdminAuthState {
  username: string;
  source: 'stored' | 'env' | 'default';
  must_change_password: boolean;
  default_credentials: boolean;
}

export function adminAuthState(): AdminAuthState {
  const username = process.env.KOTO_ADMIN_USER?.trim() || 'admin';
  if (v1Store.state.auth_secret_hash) {
    return { username, source: 'stored', must_change_password: false, default_credentials: false };
  }
  if (process.env.KOTO_ADMIN_PASSWORD?.trim()) {
    return { username, source: 'env', must_change_password: false, default_credentials: false };
  }
  return { username: 'admin', source: 'default', must_change_password: true, default_credentials: true };
}

export function verifyAdminLogin(username: string, password: string): boolean {
  const state = adminAuthState();
  if (!username || !password) return false;
  if (!timingSafeStringEqual(username.trim(), state.username)) return false;
  if (state.source === 'stored') {
    return verifySecretHash(password, v1Store.state.auth_secret_hash);
  }
  if (state.source === 'env') {
    return timingSafeStringEqual(password, process.env.KOTO_ADMIN_PASSWORD!.trim());
  }
  return timingSafeStringEqual(password, 'admin');
}

export type TokenScope = 'read' | 'sync' | 'full';

export function verifyKotoSecret(presented: string): { valid: boolean; identity: string; scope: TokenScope } {
  const secret = presented.trim();
  if (!secret) return { valid: false, identity: '', scope: 'read' };

  const envAuthSecret = process.env.KOTO_AUTH_SECRET?.trim();
  if (envAuthSecret && timingSafeStringEqual(secret, envAuthSecret)) {
    return { valid: true, identity: 'koto-operator', scope: 'full' };
  }

  const envCliToken = process.env.KOTO_CLI_TOKEN?.trim();
  if (envCliToken && timingSafeStringEqual(secret, envCliToken)) {
    return { valid: true, identity: 'koto-cli', scope: 'sync' };
  }

  if (v1Store.state.auth_secret_hash && verifySecretHash(secret, v1Store.state.auth_secret_hash)) {
    return { valid: true, identity: 'koto-operator', scope: 'full' };
  }

  for (const tok of v1Store.state.central_tokens) {
    if (timingSafeStringEqual(secret, tok.token)) {
      tok.last_used_at = new Date().toISOString().replace('T', ' ').slice(0, 19);
      v1Store.save();
      return { valid: true, identity: `cli:${tok.label}`, scope: tok.scope };
    }
  }

  for (const host of v1Store.state.linked_hosts) {
    // Direct nodes match on the stored daemon token. Agent nodes match
    // on the node token hash; Central holds no agent plaintext.
    if (
      (host.token && timingSafeStringEqual(secret, host.token)) ||
      tokenMatchesHash(secret, host.token_hash)
    ) {
      return { valid: true, identity: `host:${host.name}`, scope: 'sync' };
    }
  }

  return { valid: false, identity: '', scope: 'read' };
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

// Cookie attributes follow the transport. Browsers reject SameSite=None
// and Partitioned without Secure, so plain http (loopback dev, LAN) uses
// SameSite=Lax with no Secure flag. Https keeps the cross-site form.
// CSRF stays covered by requireCookieOriginProtection on v1 routes.
export function sessionCookieAttrs(req: Request, maxAge: number): string[] {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const attrs = ['Path=/', 'HttpOnly', `Max-Age=${maxAge}`];
  if (isHttps) {
    attrs.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  return attrs;
}

export function setSessionCookie(req: Request, res: Response, user: string, url: string): void {
  const token = signSession({
    user,
    url,
    exp: Date.now() + SESSION_TTL_MS,
  });
  const attrs = sessionCookieAttrs(req, 604800);
  res.setHeader('Set-Cookie', `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; ${attrs.join('; ')}`);
}

export function clearSessionCookie(req: Request, res: Response): void {
  const attrs = sessionCookieAttrs(req, 0);
  res.setHeader('Set-Cookie', `${SESSION_COOKIE_NAME}=; ${attrs.join('; ')}`);
}

export function getBearerSecret(req: Request): string {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) return '';
  return auth.slice(7).trim();
}

export function getAuthorizedScope(req: Request): TokenScope | null {
  const bearer = getBearerSecret(req);
  if (bearer) {
    const check = verifyKotoSecret(bearer);
    return check.valid ? check.scope : null;
  }
  // A signed-in operator session has full scope.
  return getSessionFromRequest(req) ? 'full' : null;
}

// Scope gate for /api/koto/v1 routes. Read tokens can only read. Sync
// tokens can read and push VM state to the sync route. Full tokens and
// operator sessions can do all work, including token management.
export function isScopeAllowed(scope: TokenScope, method: string, path: string): boolean {
  if (scope === 'full') return true;
  const verb = method.toUpperCase();
  if (verb === 'GET' || verb === 'HEAD') return true;
  // Express strips the mount prefix from req.path inside app.use handlers.
  const normalized = path.startsWith('/api/koto/v1/')
    ? path.slice('/api/koto/v1'.length)
    : path;
  if (scope === 'sync' && verb === 'POST' && normalized === '/sync') return true;
  // Node daemons send heartbeat and VM sync data with the node token.
  if (
    scope === 'sync' &&
    verb === 'POST' &&
    /^\/nodes\/[^/]+\/(heartbeat|vms|logs)$/.test(normalized)
  ) {
    return true;
  }
  // Agent nodes long-poll the command queue and post command results
  // with the node token. The route handlers also check that the token
  // belongs to the node that owns the command.
  if (scope === 'sync' && verb === 'GET' && normalized === '/agent/commands') return true;
  if (scope === 'sync' && verb === 'POST' && /^\/vms\/[^/]+\/stats$/.test(normalized)) return true;
  if (
    scope === 'sync' &&
    verb === 'POST' &&
    /^\/agent\/commands\/[^/]+\/result$/.test(normalized)
  ) {
    return true;
  }
  return false;
}

export function isLoopbackRequest(req: Request): boolean {
  const addr = req.socket?.remoteAddress || '';
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

// First setup needs the KOTO_SETUP_TOKEN env value, or a loopback client.
// A public first caller must not claim the instance.
export function isSetupAllowed(req: Request): boolean {
  const setupToken = process.env.KOTO_SETUP_TOKEN?.trim();
  if (setupToken) {
    const presented = String(req.headers['x-koto-setup-token'] || req.body?.setup_token || '');
    return timingSafeStringEqual(presented, setupToken);
  }
  return isLoopbackRequest(req);
}

// Small in-memory rate limit for login and setup. Ten tries per IP per
// fifteen minutes. The map clears old entries on each call.
const authAttempts = new Map<string, number[]>();
export function authRateLimit(req: Request, res: Response, next: NextFunction): void {
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  const key = req.socket?.remoteAddress || 'unknown';
  const recent = (authAttempts.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= 10) {
    res.status(429).json({ error: 'Too many attempts. Try again later.' });
    return;
  }
  recent.push(now);
  authAttempts.set(key, recent);
  next();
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
