import { expect, test } from '@playwright/test';
import {
  traditionalBmiBudgetReference,
  traditionalHealthPartialReference,
  traditionalHealthReference,
  traditionalLoanReference
} from './traditionalReference';

async function readPayloadMetrics(
  page: import('@playwright/test').Page,
  requestBody: string
) {
  const groups = page.locator('.transparency-summary > div');
  const fieldsCollected = Number(await groups.nth(0).locator('strong').innerText());
  const fieldsSent = Number(await groups.nth(1).locator('strong').innerText());
  const bytesSent = Number(
    (await groups.nth(3).locator('strong').innerText()).match(/\d+/)?.[0]
  );
  const bytesTraditional = Number(
    (await groups.nth(3).locator('small').innerText()).match(/\d+/)?.[0]
  );
  const displayedReduction = Number(
    (await page.locator('.bytes-saved strong').innerText()).match(/^[\d.]+/)?.[0]
  );
  const actualBytes = new TextEncoder().encode(requestBody).byteLength;
  const measuredReduction = Number(
    (((bytesTraditional - actualBytes) / bytesTraditional) * 100).toFixed(1)
  );

  expect(bytesSent).toBe(actualBytes);
  expect(displayedReduction).toBe(measuredReduction);
  return {
    fieldsSent,
    fieldsCollected,
    fieldMinimizationPercent: Number(((fieldsSent / fieldsCollected) * 100).toFixed(1)),
    bytesSent,
    bytesTraditional,
    payloadReductionPercent: measuredReduction
  };
}

test('health 8-field TRD profile matches Traditional reference and meets D-01/D-02 targets', async ({
  page
}) => {
  const reference = traditionalHealthReference();
  const expectedPayload = {
    ageBand: reference.ageBand,
    bmiBand: reference.bmiBand,
    riskBucket: reference.riskBucket
  };
  const postedBodies: string[] = [];
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      request.url().includes('/api/v1/plans/recommend')
    ) {
      postedBodies.push(request.postData() ?? '');
    }
  });

  await page.goto('/');
  await page.getByRole('button', { name: /health risk check/i }).click();
  await page.locator('input[name="phone"]').fill(reference.traditionalPayload.phone);
  await page.locator('input[name="address"]').fill(reference.traditionalPayload.address);
  await page.getByRole('checkbox', { name: 'Allow Health insights' }).check();
  await page.getByRole('button', { name: /review privacy decision/i }).click();
  await page.getByRole('button', { name: 'Run this feature' }).click();

  await expect(page.getByText(reference.planId)).toBeVisible();
  await expect(page.getByLabel('Actual request body')).toHaveText(
    JSON.stringify(expectedPayload, null, 2)
  );
  expect(postedBodies).toEqual([JSON.stringify(expectedPayload)]);
  const metrics = await readPayloadMetrics(page, postedBodies[0]);
  console.log('[PRD payload metrics] Health (8-field)', JSON.stringify(metrics));

  expect(metrics.fieldsCollected).toBe(8);
  expect(metrics.fieldsSent).toBe(3);
  expect(metrics.fieldMinimizationPercent).toBe(37.5);
  expect(metrics.fieldMinimizationPercent).toBeLessThanOrEqual(40);
  expect(metrics.bytesTraditional).toBe(
    new TextEncoder().encode(JSON.stringify(reference.traditionalPayload)).byteLength
  );
  expect(metrics.payloadReductionPercent).toBe(65.1);
  expect(metrics.payloadReductionPercent).toBeGreaterThanOrEqual(60);
  expect(postedBodies.join('')).not.toContain('Asha Rao');
  expect(postedBodies.join('')).not.toContain('1991-04-12');
  expect(postedBodies.join('')).not.toContain('9876543210');
});

test('health 6-field partial form omits empty optional fields from Traditional baseline consistently', async ({
  page
}) => {
  const reference = traditionalHealthPartialReference();
  const expectedPayload = {
    ageBand: reference.ageBand,
    bmiBand: reference.bmiBand,
    riskBucket: reference.riskBucket
  };
  const postedBodies: string[] = [];
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      request.url().includes('/api/v1/plans/recommend')
    ) {
      postedBodies.push(request.postData() ?? '');
    }
  });

  await page.goto('/');
  await page.getByRole('button', { name: /health risk check/i }).click();
  await page.getByRole('checkbox', { name: 'Allow Health insights' }).check();
  await page.getByRole('button', { name: /review privacy decision/i }).click();
  await page.getByRole('button', { name: 'Run this feature' }).click();

  await expect(page.getByText(reference.planId)).toBeVisible();
  expect(postedBodies).toEqual([JSON.stringify(expectedPayload)]);
  const metrics = await readPayloadMetrics(page, postedBodies[0]);
  console.log('[PRD payload metrics] Health (6-field partial)', JSON.stringify(metrics));

  expect(metrics.fieldsCollected).toBe(6);
  expect(metrics.fieldsSent).toBe(3);
  expect(metrics.bytesTraditional).toBe(
    new TextEncoder().encode(JSON.stringify(reference.traditionalPayload)).byteLength
  );
  expect(metrics.bytesTraditional).toBe(116);
  expect(metrics.payloadReductionPercent).toBe(47.4);
  expect(metrics.fieldMinimizationPercent).toBe(50);
});

test('loan result matches test-only Traditional reference using minimized fields', async ({
  page
}) => {
  const reference = traditionalLoanReference();
  const expectedPayload = {
    incomeBand: reference.incomeBand,
    dtiBand: reference.dtiBand,
    eligible: reference.eligible
  };
  const postedBodies: string[] = [];
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      request.url().includes('/api/v1/loans/offers')
    ) {
      postedBodies.push(request.postData() ?? '');
    }
  });

  await page.goto('/');
  await page.getByRole('button', { name: /loan pre-eligibility/i }).click();
  await page
    .getByRole('checkbox', { name: 'Allow Financial insights' })
    .check();
  await page.getByRole('button', { name: /review privacy decision/i }).click();
  await page.getByRole('button', { name: 'Run this feature' }).click();

  await expect(page.getByText(reference.offerId)).toBeVisible();
  await expect(page.getByLabel('Actual request body')).toHaveText(
    JSON.stringify(expectedPayload, null, 2)
  );
  expect(postedBodies).toEqual([JSON.stringify(expectedPayload)]);
  const metrics = await readPayloadMetrics(page, postedBodies[0]);
  console.log('[PRD payload metrics] Loan', JSON.stringify(metrics));

  expect(metrics.fieldsCollected).toBe(8);
  expect(metrics.fieldsSent).toBe(3);
  expect(metrics.fieldMinimizationPercent).toBe(37.5);
  expect(metrics.fieldMinimizationPercent).toBeLessThanOrEqual(40);
  expect(metrics.bytesTraditional).toBe(
    new TextEncoder().encode(JSON.stringify(reference.traditionalPayload)).byteLength
  );
  expect(metrics.payloadReductionPercent).toBe(69.1);
  expect(metrics.payloadReductionPercent).toBeGreaterThanOrEqual(60);
  expect(postedBodies.join('')).not.toContain('Ravi Kumar');
  expect(postedBodies.join('')).not.toContain('ABCDE1234F');
});

test('local BMI and budget result matches Traditional reference and sends no API request', async ({
  page
}) => {
  const reference = traditionalBmiBudgetReference();
  const apiRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/v1/')) apiRequests.push(request.url());
  });

  await page.goto('/');
  await page.getByRole('button', { name: /bmi & budget calculator/i }).click();
  await page.getByRole('button', { name: /review privacy decision/i }).click();
  await page.getByRole('button', { name: 'Run this feature' }).click();

  await expect(page.getByText('No request made')).toBeVisible();
  await expect(page.locator('.request-proof')).toContainText('0 requests sent');
  await expect(page.getByText(String(reference.bmi))).toBeVisible();
  expect(apiRequests).toEqual([]);
});
