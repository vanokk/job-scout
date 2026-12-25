import { expect, test } from 'vitest';

import { HealthResponseSchema } from '../../../packages/shared/src/index';

test('validates the existing API health response', () => {
  expect(HealthResponseSchema.parse({ status: 'ok' })).toEqual({ status: 'ok' });
  expect(HealthResponseSchema.safeParse({ status: 'unavailable' }).success).toBe(false);
});
