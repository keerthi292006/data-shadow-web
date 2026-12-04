import { expect, test } from '@playwright/test';

test('local BMI and budget calculation remains available offline', async ({ page }) => {
  const apiRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/v1/')) apiRequests.push(request.url());
  });

  await page.goto('/');
  await page.getByRole('button', { name: /bmi & budget calculator/i }).click();
  await page.getByRole('button', { name: /review privacy decision/i }).click();
  await page.context().setOffline(true);
  await page.getByRole('button', { name: 'Run this feature' }).click();

  await expect(page.getByText('No request made')).toBeVisible();
  await expect(page.locator('.request-proof')).toContainText('0 requests sent');
  expect(apiRequests).toEqual([]);
});
