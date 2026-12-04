import { z } from 'zod';
import { detectNerCandidate } from '../classifier/nerFallback';
import type { NerCandidate } from '../classifier/types';
import { calculateBmiValue, calculateEmiValue } from './numeric';

const conditionSchema = z.enum([
  'type-2 diabetes',
  'hypertension',
  'asthma',
  'heart-disease',
  'high-cholesterol'
]);

export type AgeBand = '18-29' | '30-39' | '40-49' | '50-59' | '60+';
export type BmiBand = '<18.5' | '18.5-24.9' | '25-29.9' | '30+';
export type RiskBucket = 'LOW' | 'MEDIUM' | 'HIGH';
export type IncomeBand = '<25K' | '25K-50K' | '50K-1L' | '1L-2L' | '2L+';
export type DtiBand = 'LOW' | 'MODERATE' | 'ELEVATED' | 'HIGH';

const sensitiveTextInputSchema = z
  .object({
    fieldName: z.string().max(128),
    text: z.string().max(10_000)
  })
  .strict();

export async function detectSensitiveText(
  rawInput: unknown
): Promise<{ readonly candidate: NerCandidate | null }> {
  const input = sensitiveTextInputSchema.parse(rawInput);
  return { candidate: detectNerCandidate(input.fieldName, input.text) };
}

export interface HealthRiskInput {
  readonly dob: string;
  readonly weightKg: number;
  readonly heightCm: number;
  readonly bp: string;
  readonly conditions?: readonly string[];
  readonly today?: string;
  readonly name?: string;
  readonly phone?: string;
  readonly address?: string;
}

export interface HealthRiskResult {
  readonly age: number;
  readonly ageBand: AgeBand;
  readonly bmi: number;
  readonly bmiBand: BmiBand;
  readonly riskScore: number;
  readonly riskBucket: RiskBucket;
}

export interface LoanEligibilityInput {
  readonly dob: string;
  readonly pan: string;
  readonly monthlyIncome: number;
  readonly existingEmis: number;
  readonly requestedLoanAmount: number;
  readonly tenureMonths: number;
  readonly bankStatementSummary?: number;
  readonly today?: string;
  readonly name?: string;
  readonly phone?: string;
  readonly email?: string;
}

export interface LoanEligibilityResult {
  readonly age: number;
  readonly panValid: boolean;
  readonly incomeBand: IncomeBand;
  readonly dti: number;
  readonly dtiBand: DtiBand;
  readonly indicativeEmi: number;
  readonly maxAffordableEmi: number;
  readonly eligible: boolean;
}

export interface BmiBudgetInput {
  readonly weightKg: number;
  readonly heightCm: number;
  readonly monthlyIncome?: number;
  readonly monthlyExpenses?: number;
}

export interface BmiBudgetResult {
  readonly bmi: number;
  readonly bmiBand: BmiBand;
  readonly budgetRatio: number | null;
  readonly monthlySurplus: number | null;
}

const datePattern = /^\d{4}-\d{2}-\d{2}$/;

function parseIsoDate(value: string, field: string): Date {
  if (!datePattern.test(value)) {
    throw new Error(`${field} must use YYYY-MM-DD format.`);
  }
  const [yearText, monthText, dayText] = value.split('-');
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    throw new Error(`${field} is not a valid calendar date.`);
  }
  return parsed;
}

export function fullYears(dob: string, today: string): number {
  const birthDate = parseIsoDate(dob, 'dob');
  const currentDate = parseIsoDate(today, 'today');
  if (birthDate.getTime() > currentDate.getTime()) {
    throw new Error('dob cannot be in the future.');
  }
  let age = currentDate.getUTCFullYear() - birthDate.getUTCFullYear();
  const birthdayHasPassed =
    currentDate.getUTCMonth() > birthDate.getUTCMonth() ||
    (currentDate.getUTCMonth() === birthDate.getUTCMonth() &&
      currentDate.getUTCDate() >= birthDate.getUTCDate());
  if (!birthdayHasPassed) {
    age -= 1;
  }
  return age;
}

export function ageBandFor(age: number): AgeBand {
  if (!Number.isInteger(age) || age < 0) {
    throw new Error('age must be a non-negative whole number.');
  }
  if (age < 30) return '18-29';
  if (age < 40) return '30-39';
  if (age < 50) return '40-49';
  if (age < 60) return '50-59';
  return '60+';
}

export function bmiBandFor(bmi: number): BmiBand {
  if (!Number.isFinite(bmi) || bmi <= 0) {
    throw new Error('BMI must be a positive finite number.');
  }
  if (bmi < 18.5) return '<18.5';
  if (bmi < 25) return '18.5-24.9';
  if (bmi < 30) return '25-29.9';
  return '30+';
}

export function riskBucketFor(riskScore: number): RiskBucket {
  if (!Number.isFinite(riskScore) || riskScore < 0 || riskScore > 1) {
    throw new Error('Risk score must be a finite value in the range [0, 1].');
  }
  return riskScore < 0.35 ? 'LOW' : riskScore < 0.7 ? 'MEDIUM' : 'HIGH';
}

export function incomeBandFor(monthlyIncome: number): IncomeBand {
  if (!Number.isFinite(monthlyIncome) || monthlyIncome < 0) {
    throw new Error('Monthly income must be a non-negative finite number.');
  }
  if (monthlyIncome < 25_000) return '<25K';
  if (monthlyIncome < 50_000) return '25K-50K';
  if (monthlyIncome < 100_000) return '50K-1L';
  if (monthlyIncome < 200_000) return '1L-2L';
  return '2L+';
}

export function dtiBandFor(dti: number): DtiBand {
  if (!Number.isFinite(dti) || dti < 0) {
    throw new Error('DTI must be a non-negative finite number.');
  }
  if (dti < 0.2) return 'LOW';
  if (dti < 0.35) return 'MODERATE';
  if (dti < 0.5) return 'ELEVATED';
  return 'HIGH';
}

function ageRiskWeight(ageBand: AgeBand): number {
  switch (ageBand) {
    case '18-29':
      return 0.05;
    case '30-39':
      return 0.1;
    case '40-49':
      return 0.18;
    case '50-59':
      return 0.25;
    case '60+':
      return 0.3;
  }
}

function bmiRiskWeight(bmiBand: BmiBand): number {
  switch (bmiBand) {
    case '<18.5':
      return 0.08;
    case '18.5-24.9':
      return 0;
    case '25-29.9':
      return 0.15;
    case '30+':
      return 0.25;
  }
}

function bloodPressureWeight(bp: string): number {
  const match = /^(\d{1,3})\/(\d{1,3})$/.exec(bp);
  if (!match) {
    throw new Error('bp must use systolic/diastolic format.');
  }
  const systolic = Number(match[1]);
  const diastolic = Number(match[2]);
  if (systolic <= 0 || diastolic <= 0) {
    throw new Error('Blood pressure values must be positive.');
  }
  if (systolic >= 140 || diastolic >= 90) return 0.28;
  if ((systolic >= 130 && systolic <= 139) || (diastolic >= 80 && diastolic <= 89)) {
    return 0.17;
  }
  if (systolic >= 120 && systolic <= 129 && diastolic < 80) return 0.08;
  return 0;
}

function conditionRiskWeight(conditions: readonly string[]): number {
  if (conditions.includes('heart-disease') || conditions.length >= 2) return 0.3;
  return conditions.length === 1 ? 0.2 : 0;
}

const healthRiskInputSchema = z
  .object({
    dob: z.string().max(10),
    weightKg: z.number().positive().finite(),
    heightCm: z.number().positive().finite(),
    bp: z.string().max(7),
    conditions: z.array(conditionSchema).max(5).optional(),
    today: z.string().max(10).optional(),
    name: z.string().max(256).optional(),
    phone: z.string().max(32).optional(),
    address: z.string().max(512).optional()
  })
  .strict()
  .superRefine((input, ctx) => {
    if (input.conditions && new Set(input.conditions).size !== input.conditions.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['conditions'],
        message: 'conditions must not contain duplicates.'
      });
    }
  });

export async function computeHealthRisk(rawInput: unknown): Promise<HealthRiskResult> {
  const input = healthRiskInputSchema.parse(rawInput);
  const age = fullYears(input.dob, input.today ?? new Date().toISOString().slice(0, 10));
  if (age < 18) {
    throw new Error('Health plans are available only to adults aged 18 or older.');
  }
  const bmi =
    Math.round((await calculateBmiValue(input.weightKg, input.heightCm)) * 10) / 10;
  const ageBand = ageBandFor(age);
  const bmiBand = bmiBandFor(bmi);
  const conditions = input.conditions ?? [];
  const riskScore = Number(
    Math.min(
      1,
      ageRiskWeight(ageBand) +
        bmiRiskWeight(bmiBand) +
        bloodPressureWeight(input.bp) +
        conditionRiskWeight(conditions)
    ).toFixed(2)
  );
  const riskBucket = riskBucketFor(riskScore);

  return { age, ageBand, bmi, bmiBand, riskScore, riskBucket };
}

const loanInputSchema = z
  .object({
    dob: z.string().max(10),
    pan: z.string().max(10),
    monthlyIncome: z.number().finite().min(0),
    existingEmis: z.number().finite().min(0),
    requestedLoanAmount: z.number().finite().min(0),
    tenureMonths: z.number().int().min(1).max(600),
    bankStatementSummary: z.number().finite().min(0).optional(),
    today: z.string().max(10).optional(),
    name: z.string().max(256).optional(),
    phone: z.string().max(32).optional(),
    email: z.string().max(320).optional()
  })
  .strict();

export async function computeLoanEligibility(
  rawInput: unknown
): Promise<LoanEligibilityResult> {
  const input = loanInputSchema.parse(rawInput);
  const age = fullYears(input.dob, input.today ?? new Date().toISOString().slice(0, 10));
  const panValid = /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(input.pan);
  const dti = input.monthlyIncome > 0 ? input.existingEmis / input.monthlyIncome : 1;
  const indicativeEmi = await calculateEmiValue(
    input.requestedLoanAmount,
    0.12,
    input.tenureMonths
  );
  const maxAffordableEmi = Math.max(0, 0.55 * input.monthlyIncome - input.existingEmis);
  const eligible =
    panValid &&
    age >= 21 &&
    age <= 65 &&
    input.monthlyIncome >= 25_000 &&
    dti < 0.5 &&
    input.existingEmis + indicativeEmi <= 0.55 * input.monthlyIncome &&
    (input.bankStatementSummary === undefined ||
      input.bankStatementSummary >= indicativeEmi);

  return {
    age,
    panValid,
    incomeBand: incomeBandFor(input.monthlyIncome),
    dti,
    dtiBand: dtiBandFor(dti),
    indicativeEmi,
    maxAffordableEmi,
    eligible
  };
}

const bmiBudgetInputSchema = z
  .object({
    weightKg: z.number().positive().finite(),
    heightCm: z.number().positive().finite(),
    monthlyIncome: z.number().finite().min(0).optional(),
    monthlyExpenses: z.number().finite().min(0).optional()
  })
  .strict();

export async function computeBmiBudget(rawInput: unknown): Promise<BmiBudgetResult> {
  const input = bmiBudgetInputSchema.parse(rawInput);
  const bmi =
    Math.round((await calculateBmiValue(input.weightKg, input.heightCm)) * 10) / 10;
  const { monthlyIncome, monthlyExpenses } = input;
  return {
    bmi,
    bmiBand: bmiBandFor(bmi),
    budgetRatio:
      monthlyIncome !== undefined && monthlyExpenses !== undefined && monthlyIncome > 0
        ? monthlyExpenses / monthlyIncome
        : null,
    monthlySurplus:
      monthlyIncome !== undefined && monthlyExpenses !== undefined
        ? monthlyIncome - monthlyExpenses
        : null
  };
}

export type LocalFunctionId =
  | 'computeHealthRisk'
  | 'computeLoanEligibility'
  | 'computeBmiBudget'
  | 'detectSensitiveText';

export function isLocalFunctionId(functionId: string): functionId is LocalFunctionId {
  return (
    functionId === 'computeHealthRisk' ||
    functionId === 'computeLoanEligibility' ||
    functionId === 'computeBmiBudget' ||
    functionId === 'detectSensitiveText'
  );
}

type LocalFunctionResult =
  | HealthRiskResult
  | LoanEligibilityResult
  | BmiBudgetResult
  | { readonly candidate: NerCandidate | null };

export async function dispatchLocalFunction(
  functionId: string,
  input: unknown
): Promise<Record<string, unknown>> {
  let result: LocalFunctionResult;
  switch (functionId) {
    case 'computeHealthRisk':
      result = await computeHealthRisk(input);
      break;
    case 'computeLoanEligibility':
      result = await computeLoanEligibility(input);
      break;
    case 'computeBmiBudget':
      result = await computeBmiBudget(input);
      break;
    case 'detectSensitiveText':
      result = await detectSensitiveText(input);
      break;
    default:
      throw new Error(`Unknown local function: ${functionId}`);
  }
  return Object.fromEntries(Object.entries(result));
}
