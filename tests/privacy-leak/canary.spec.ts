import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

test('guard blocks synthetic L3 canaries before they reach the proxy', async ({
  page
}) => {
  const reportPath = process.env.DATASHADOW_CANARY_REPORT;
  if (!reportPath) throw new Error('Canary report path is not configured.');
  writeFileSync(reportPath, '');

  await page.goto('/');
  const outcomes = await page.evaluate(async () => {
    const guard = await import('/src/guard/index.ts');
    const policy = await import('/src/guard/policy.ts');
    const sessionResponse = await guard.guardedFetch('/api/v1/sessions', {
      method: 'POST'
    });
    const session = (await sessionResponse.json()) as { sessionId: string };
    const policyResponse = await guard.guardedFetch('/api/v1/policy', {
      method: 'GET',
      headers: { 'X-Session-ID': session.sessionId }
    });
    const proof = await policy.verifyPolicyEnvelope(await policyResponse.json());
    const attempts: Array<{
      url: string;
      body: string;
    }> = [];
    for (const canary of guard.TEST_CANARY_VALUES) {
      attempts.push(
        {
          url: '/api/v1/plans/recommend',
          body: JSON.stringify({ ageBand: canary })
        },
        {
          url: '/api/v1/plans/recommend',
          body: JSON.stringify({ alias: canary })
        },
        {
          url: `/api/v1/plans/recommend?ageBand=${encodeURIComponent(canary)}`,
          body: ''
        }
      );
    }

    const results: boolean[] = [];
    for (const attempt of attempts) {
      try {
        await guard.guardedFetch(attempt.url, {
          method: attempt.body ? 'POST' : 'GET',
          body: attempt.body || undefined,
          headers: { 'X-Session-ID': session.sessionId },
          featureId: 'health-risk-check',
          consent: true,
          policyProof: proof
        });
        results.push(false);
      } catch (error) {
        results.push(
          error instanceof Error && error.message.startsWith('Payload guard blocked:')
        );
      }
    }
    return results;
  });

  expect(outcomes).toHaveLength(9);
  expect(outcomes.every(Boolean)).toBe(true);
  const report = existsSync(reportPath) ? readFileSync(reportPath, 'utf8') : '';
  expect(report).toBe('');
});
