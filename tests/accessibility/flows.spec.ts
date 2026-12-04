import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test('feature flow screens have no axe WCAG 2.1 AA violations', async ({
  page
}) => {
  await page.goto('/');
  const scan = async () =>
    new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();

  expect((await scan()).violations).toEqual([]);
  await page.getByRole('button', { name: /health risk check/i }).click();
  expect((await scan()).violations).toEqual([]);
  await page.getByRole('button', { name: /review privacy decision/i }).click();
  expect((await scan()).violations).toEqual([]);
});
