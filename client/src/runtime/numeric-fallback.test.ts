import { afterEach, describe, expect, it, vi } from 'vitest';
import { calculateBmiValue, calculateEmiValue, getNumericBackend } from './numeric';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Numeric TypeScript fallback', () => {
  it('uses the TypeScript implementation when WebAssembly is unavailable', async () => {
    vi.stubGlobal('WebAssembly', undefined);
    await expect(calculateBmiValue(70, 175)).resolves.toBeCloseTo(22.857, 2);
    await expect(calculateEmiValue(500_000, 0.12, 36)).resolves.toBeCloseTo(16_607, 0);
    expect(getNumericBackend()).toBe('typescript');
  });
});
