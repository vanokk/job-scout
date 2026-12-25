import { expect, test } from '@playwright/test';

test('shows the status of the local API', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toContainText('Доступен');
});
