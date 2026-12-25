import { describe, expect, test } from 'vitest';

import {
  createOpaqueToken,
  hashOpaqueToken,
  hashPassword,
  verifyPassword,
} from '../../../apps/api/src/auth/auth-crypto';

describe('auth crypto', () => {
  test('creates unpredictable opaque tokens and deterministic SHA-256 token hashes', () => {
    const first = createOpaqueToken();
    const second = createOpaqueToken();

    expect(first).not.toBe(second);
    expect(hashOpaqueToken(first)).toHaveLength(32);
    expect(hashOpaqueToken(first)).toEqual(hashOpaqueToken(first));
    expect(hashOpaqueToken(first)).not.toEqual(hashOpaqueToken(second));
  });

  test('hashes passwords and rejects wrong passwords or malformed hashes', async () => {
    const hash = await hashPassword('correct horse battery staple');

    await expect(verifyPassword('correct horse battery staple', hash)).resolves.toBe(true);
    await expect(verifyPassword('wrong password', hash)).resolves.toBe(false);
    await expect(verifyPassword('anything', 'invalid')).resolves.toBe(false);
    await expect(verifyPassword('anything', 'scrypt$99999999$8$1$bad$bad')).resolves.toBe(false);
  });
});
