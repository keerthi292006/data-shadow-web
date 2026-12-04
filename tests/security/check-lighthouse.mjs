import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const report = JSON.parse(
  readFileSync(resolve(process.cwd(), 'tests', 'test-results', 'lighthouse.json'), 'utf8')
);
const lcp = report.audits?.['largest-contentful-paint']?.numericValue;
if (typeof lcp !== 'number' || !Number.isFinite(lcp)) {
  throw new Error('Lighthouse report is missing the LCP measurement.');
}
console.log(`Lighthouse LCP: ${Math.round(lcp)} ms (target < 3000 ms).`);
if (lcp >= 3000) throw new Error('Lighthouse LCP exceeded the 3-second target.');
