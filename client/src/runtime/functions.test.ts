import { describe, expect, it } from 'vitest';
import {
  ageBandFor,
  bmiBandFor,
  computeHealthRisk,
  computeLoanEligibility,
  dtiBandFor,
  fullYears,
  incomeBandFor,
  riskBucketFor
} from './functions';

describe('TRD 5.4 local function boundaries', () => {
  it.each([
    [18, '18-29'],
    [29, '18-29'],
    [30, '30-39'],
    [39, '30-39'],
    [40, '40-49'],
    [49, '40-49'],
    [50, '50-59'],
    [59, '50-59'],
    [60, '60+']
  ] as const)('classifies age %i in the %s band', (age, band) => {
    expect(ageBandFor(age)).toBe(band);
  });

  it('uses full years and validates actual calendar dates', () => {
    expect(fullYears('2000-12-04', '2026-12-03')).toBe(25);
    expect(fullYears('2000-12-04', '2026-12-04')).toBe(26);
    expect(() => fullYears('2001-02-29', '2026-03-01')).toThrow(/calendar date/);
    expect(() => fullYears('2027-01-01', '2026-12-03')).toThrow(/future/);
  });

  it.each([
    [18.49, '<18.5'],
    [18.5, '18.5-24.9'],
    [24.9, '18.5-24.9'],
    [25, '25-29.9'],
    [29.9, '25-29.9'],
    [30, '30+']
  ] as const)('classifies BMI %s in the %s band', (bmi, band) => {
    expect(bmiBandFor(bmi)).toBe(band);
  });

  it.each([
    [24_999, '<25K'],
    [25_000, '25K-50K'],
    [49_999, '25K-50K'],
    [50_000, '50K-1L'],
    [99_999, '50K-1L'],
    [100_000, '1L-2L'],
    [199_999, '1L-2L'],
    [200_000, '2L+']
  ] as const)('classifies monthly income %i in the %s band', (income, band) => {
    expect(incomeBandFor(income)).toBe(band);
  });

  it.each([
    [0.1999, 'LOW'],
    [0.2, 'MODERATE'],
    [0.3499, 'MODERATE'],
    [0.35, 'ELEVATED'],
    [0.4999, 'ELEVATED'],
    [0.5, 'HIGH']
  ] as const)('classifies DTI %s in the %s band', (dti, band) => {
    expect(dtiBandFor(dti)).toBe(band);
  });

  it.each([
    [0.3499, 'LOW'],
    [0.35, 'MEDIUM'],
    [0.6999, 'MEDIUM'],
    [0.7, 'HIGH']
  ] as const)('classifies risk score %s in the %s bucket', (score, bucket) => {
    expect(riskBucketFor(score)).toBe(bucket);
  });

  it('rejects health-plan applicants under 18', async () => {
    await expect(
      computeHealthRisk({
        dob: '2010-01-01',
        weightKg: 60,
        heightCm: 160,
        bp: '120/80',
        today: '2026-01-01'
      })
    ).rejects.toThrow(/adults/);
  });

  it('rejects malformed health and loan inputs before calculating', async () => {
    await expect(
      computeHealthRisk({
        dob: '1991-02-29',
        weightKg: 60,
        heightCm: 160,
        bp: '120/80',
        today: '2026-01-01'
      })
    ).rejects.toThrow(/calendar date/);
    await expect(
      computeLoanEligibility({
        dob: '2000-01-01',
        pan: 'not-a-pan',
        monthlyIncome: -1,
        existingEmis: 0,
        requestedLoanAmount: 100_000,
        tenureMonths: 12,
        today: '2026-01-01'
      })
    ).rejects.toThrow();
  });

  it('applies age and income eligibility at the exact inclusive boundaries', async () => {
    const input = {
      pan: 'ABCDE1234F',
      monthlyIncome: 25_000,
      existingEmis: 0,
      requestedLoanAmount: 0,
      tenureMonths: 12,
      bankStatementSummary: 0,
      today: '2026-12-03'
    };
    await expect(
      computeLoanEligibility({ ...input, dob: '2005-12-03' })
    ).resolves.toMatchObject({ age: 21, eligible: true });
    await expect(
      computeLoanEligibility({ ...input, dob: '1961-12-03' })
    ).resolves.toMatchObject({ age: 65, eligible: true });
    await expect(
      computeLoanEligibility({ ...input, dob: '2006-12-03' })
    ).resolves.toMatchObject({ age: 20, eligible: false });
    await expect(
      computeLoanEligibility({ ...input, dob: '1960-12-03' })
    ).resolves.toMatchObject({ age: 66, eligible: false });
  });

  it('rejects DTI at 0.50 and EMI or bank-balance shortfalls', async () => {
    const input = {
      dob: '2000-01-01',
      pan: 'ABCDE1234F',
      monthlyIncome: 100_000,
      existingEmis: 50_000,
      requestedLoanAmount: 0,
      tenureMonths: 12,
      today: '2026-01-01'
    };
    await expect(computeLoanEligibility(input)).resolves.toMatchObject({
      dti: 0.5,
      dtiBand: 'HIGH',
      eligible: false
    });
    await expect(
      computeLoanEligibility({
        ...input,
        existingEmis: 0,
        requestedLoanAmount: 2_000_000
      })
    ).resolves.toMatchObject({ eligible: false });
    await expect(
      computeLoanEligibility({
        ...input,
        existingEmis: 0,
        requestedLoanAmount: 500_000,
        bankStatementSummary: 0
      })
    ).resolves.toMatchObject({ eligible: false });
  });
});
