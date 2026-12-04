import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const eslint = new ESLint();

async function lintTextAtPath(code: string, filePath: string) {
  const [result] = await eslint.lintText(code, { filePath });
  return result?.messages ?? [];
}

describe('ESLint privacy guardrails', () => {
  it('rejects direct fetch() calls outside src/guard/', async () => {
    const messages = await lintTextAtPath(
      'export function leak() { return fetch("/api/v1/test"); }\n',
      'src/ui/leak.ts'
    );
    expect(messages.some((m) => m.ruleId === 'no-restricted-globals')).toBe(true);
  }, 15_000);

  it('rejects globalThis.fetch() and navigator.sendBeacon()', async () => {
    const m1 = await lintTextAtPath(
      'export function leak() { return globalThis.fetch("/api/v1/test"); }\n',
      'src/ui/leak.ts'
    );
    const m2 = await lintTextAtPath(
      'export function leak() { return navigator.sendBeacon("/x", "y"); }\n',
      'src/ui/leak.ts'
    );
    expect(m1.some((m) => m.ruleId === 'no-restricted-syntax')).toBe(true);
    expect(m2.some((m) => m.ruleId === 'no-restricted-syntax')).toBe(true);
  });

  it('rejects external CDN/tracker URLs in client source', async () => {
    const messages = await lintTextAtPath(
      'export const cdn = "https://cdn.example.com/tracker.js";\n',
      'src/ui/leak.ts'
    );
    expect(messages.some((m) => m.ruleId === 'no-restricted-syntax')).toBe(true);
  });

  it('permits globalThis.fetch() inside src/guard/', async () => {
    const messages = await lintTextAtPath(
      'export function ok() { return globalThis.fetch("/api/v1/test"); }\n',
      'src/guard/allowed.ts'
    );
    expect(messages.filter((m) => m.severity === 2)).toHaveLength(0);
  });
});
