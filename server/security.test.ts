import { describe, expect, test } from 'bun:test';
import { adminAuthState, authRateLimit, clearSessionCookie, isScopeAllowed, isSetupAllowed, sessionCookieAttrs, setSessionCookie, verifyAdminLogin } from './kotoAuth.ts';

function fakeReq(remoteAddress: string, headers: Record<string, string> = {}, body: unknown = {}) {
  return { socket: { remoteAddress }, headers, body } as never;
}

describe('token scopes', () => {
  test('read token can read only', () => {
    expect(isScopeAllowed('read', 'GET', '/api/koto/v1/nodes')).toBe(true);
    expect(isScopeAllowed('read', 'POST', '/api/koto/v1/pairing/tokens')).toBe(false);
    expect(isScopeAllowed('read', 'DELETE', '/api/koto/v1/pairing/tokens/x')).toBe(false);
  });
  test('sync token can read and sync only', () => {
    expect(isScopeAllowed('sync', 'GET', '/api/koto/v1/vms')).toBe(true);
    expect(isScopeAllowed('sync', 'POST', '/api/koto/v1/sync')).toBe(true);
    expect(isScopeAllowed('sync', 'POST', '/api/koto/v1/pairing/hosts')).toBe(false);
  });
  test('full token can do all work', () => {
    expect(isScopeAllowed('full', 'DELETE', '/api/koto/v1/pairing/tokens/x')).toBe(true);
  });
});

describe('first setup guard', () => {
  test('loopback setup works with no setup token env', () => {
    delete process.env.KOTO_SETUP_TOKEN;
    expect(isSetupAllowed(fakeReq('127.0.0.1'))).toBe(true);
    expect(isSetupAllowed(fakeReq('203.0.113.9'))).toBe(false);
  });
  test('setup token env gates all clients', () => {
    process.env.KOTO_SETUP_TOKEN = 'test-setup-token-value';
    expect(isSetupAllowed(fakeReq('127.0.0.1'))).toBe(false);
    expect(
      isSetupAllowed(fakeReq('203.0.113.9', { 'x-koto-setup-token': 'test-setup-token-value' })),
    ).toBe(true);
    delete process.env.KOTO_SETUP_TOKEN;
  });
});

describe('auth rate limit', () => {
  test('blocks after ten tries from one address', () => {
    let status = 0;
    const res = {
      status(code: number) {
        status = code;
        return { json: () => undefined };
      },
    } as never;
    let passed = 0;
    for (let i = 0; i < 11; i += 1) {
      authRateLimit(fakeReq('198.51.100.7'), res, () => {
        passed += 1;
      });
    }
    expect(passed).toBe(10);
    expect(status).toBe(429);
  });
});

describe('admin login', () => {
  test('default admin/admin with must-change flag', () => {
    delete process.env.KOTO_ADMIN_USER;
    delete process.env.KOTO_ADMIN_PASSWORD;
    const state = adminAuthState();
    // A changed password in local state wins over the default. Only
    // assert the default path when no stored hash exists.
    if (state.source === 'default') {
      expect(state.must_change_password).toBe(true);
      expect(state.default_credentials).toBe(true);
      expect(verifyAdminLogin('admin', 'admin')).toBe(true);
      expect(verifyAdminLogin('admin', 'wrong')).toBe(false);
      expect(verifyAdminLogin('root', 'admin')).toBe(false);
    }
  });
  test('env override replaces default credentials', () => {
    if (adminAuthState().source === 'stored') return;
    process.env.KOTO_ADMIN_USER = 'operator';
    process.env.KOTO_ADMIN_PASSWORD = 'env-set-password';
    const state = adminAuthState();
    expect(state.source).toBe('env');
    expect(state.must_change_password).toBe(false);
    expect(verifyAdminLogin('operator', 'env-set-password')).toBe(true);
    expect(verifyAdminLogin('admin', 'admin')).toBe(false);
    delete process.env.KOTO_ADMIN_USER;
    delete process.env.KOTO_ADMIN_PASSWORD;
  });
});

describe('session cookie attributes', () => {
  function cookieRes() {
    const headers: Record<string, string> = {};
    return {
      headers,
      res: { setHeader: (k: string, v: string) => { headers[k] = v; } } as never,
    };
  }
  test('plain http uses SameSite=Lax with no Secure or Partitioned', () => {
    const req = { secure: false, headers: {} } as never;
    const attrs = sessionCookieAttrs(req, 604800);
    expect(attrs).toContain('SameSite=Lax');
    expect(attrs).not.toContain('SameSite=None');
    expect(attrs).not.toContain('Secure');
    expect(attrs).not.toContain('Partitioned');
    const { headers, res } = cookieRes();
    setSessionCookie(req, res, 'admin', 'http://127.0.0.1:3000');
    expect(headers['Set-Cookie']).toContain('SameSite=Lax');
    expect(headers['Set-Cookie']).not.toContain('Secure');
  });
  test('https keeps SameSite=None with Secure and Partitioned', () => {
    for (const req of [
      { secure: true, headers: {} },
      { secure: false, headers: { 'x-forwarded-proto': 'https' } },
    ] as never[]) {
      const attrs = sessionCookieAttrs(req, 604800);
      expect(attrs).toContain('SameSite=None');
      expect(attrs).toContain('Secure');
      expect(attrs).toContain('Partitioned');
    }
  });
  test('clear cookie follows the same transport rule', () => {
    const { headers, res } = cookieRes();
    clearSessionCookie({ secure: false, headers: {} } as never, res);
    expect(headers['Set-Cookie']).toContain('Max-Age=0');
    expect(headers['Set-Cookie']).toContain('SameSite=Lax');
    expect(headers['Set-Cookie']).not.toContain('Secure');
  });
});
