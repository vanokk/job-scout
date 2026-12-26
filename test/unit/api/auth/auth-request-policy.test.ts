import { describe, expect, test } from 'vitest';

import {
  AuthRateLimit,
  isAllowedAuthOrigin,
  isLoopbackHttpOrigin,
  matchesLocalInboxKey,
} from '../../../../apps/api/src/auth/auth-request-policy';

describe('auth request policy', () => {
  const localOrigin = 'http://127.0.0.1:3100';
  const httpsOrigin = 'https://jobscout.example.test';

  test('requires an exact origin and only permits loopback HTTP in development', () => {
    expect(isAllowedAuthOrigin(localOrigin, localOrigin, false)).toBe(true);
    expect(isAllowedAuthOrigin(localOrigin, localOrigin, true)).toBe(false);
    expect(isAllowedAuthOrigin(httpsOrigin, httpsOrigin, true)).toBe(true);
    for (const origin of [undefined, 'null', 'http://127.0.0.1:3101', `${localOrigin}/`]) {
      expect(isAllowedAuthOrigin(origin, localOrigin, false)).toBe(false);
    }
    for (const origin of ['file://127.0.0.1', '*', `${httpsOrigin}/path`, 'http://example.test']) {
      expect(isAllowedAuthOrigin(origin, origin, false)).toBe(false);
    }
    expect(isAllowedAuthOrigin(localOrigin, undefined, false)).toBe(false);
    expect(isLoopbackHttpOrigin(httpsOrigin)).toBe(false);
    expect(isLoopbackHttpOrigin('http://127.0.0.1.example.test')).toBe(false);
  });

  test('requires an exact, well-formed local inbox key on both sides', () => {
    const key = 'a1'.repeat(32);
    expect(matchesLocalInboxKey(key, key)).toBe(true);
    expect(matchesLocalInboxKey('b2'.repeat(32), key)).toBe(false);
    expect(matchesLocalInboxKey(key.toUpperCase(), key)).toBe(false);
    for (const invalid of [undefined, '', 'short', 'é'.repeat(64), `${key.slice(1)}\n`, [key]]) {
      expect(matchesLocalInboxKey(invalid, key)).toBe(false);
      expect(matchesLocalInboxKey(key, invalid)).toBe(false);
      expect(matchesLocalInboxKey(invalid, invalid)).toBe(false);
    }
  });

  test('isolates identities, actions and addresses, then resets at the window boundary', () => {
    const limit = new AuthRateLimit();
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect(limit.retryAfter('address-a', 'login', 'account-a', 1000)).toBeUndefined();
    }
    expect(limit.retryAfter('address-a', 'login', 'account-a', 1000)).toBe(60);
    expect(limit.retryAfter('address-a', 'login', 'account-a', 60_999)).toBe(1);
    expect(limit.retryAfter('address-a', 'login', 'account-b', 60_999)).toBeUndefined();
    expect(limit.retryAfter('address-b', 'login', 'account-a', 60_999)).toBeUndefined();
    expect(limit.retryAfter('address-a', 'register', 'account-a', 60_999)).toBeUndefined();
    expect(limit.retryAfter('address-a', 'login', 'account-a', 61_000)).toBeUndefined();
  });

  test('caps rotating identities without charging rejected attempts against the address', () => {
    const limit = new AuthRateLimit();
    for (let attempt = 0; attempt < 120; attempt += 1) {
      const retryAfter = limit.retryAfter('address-a', 'login', 'account-a', 1000);
      expect(retryAfter).toBe(attempt < 10 ? undefined : 60);
    }
    for (let attempt = 0; attempt < 90; attempt += 1) {
      expect(limit.retryAfter('address-a', 'login', `rotating-${attempt}`, 1000)).toBeUndefined();
    }
    expect(limit.retryAfter('address-a', 'login', 'last-account', 1000)).toBe(60);
    expect(limit.retryAfter('address-a', 'login', 'last-account', 61_000)).toBeUndefined();
  });
});
