import { expect, test } from 'vitest';

import { validateAuthField } from '../../../../apps/web/src/features/auth/auth-forms';

test('validates email, code and password before submitting an auth form', () => {
  expect(validateAuthField('email', 'name@example.test')).toBeUndefined();
  expect(validateAuthField('email', 'invalid')).toBeTruthy();
  expect(validateAuthField('token', 'a'.repeat(43))).toBeUndefined();
  expect(validateAuthField('token', 'a'.repeat(42))).toBeTruthy();
  expect(validateAuthField('password', '12345678')).toBeUndefined();
  expect(validateAuthField('password', '1234567')).toBeTruthy();
  expect(validateAuthField('password', 'x'.repeat(129))).toBeTruthy();
});
