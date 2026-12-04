import { guardedFetch } from '../guard';
import numericWasmUrl from './wasm/numeric.wasm?url';

type NumericExports = WebAssembly.Exports & {
  bmi_value: (weightKg: number, heightCm: number) => number;
  emi_value: (principal: number, annualRate: number, months: number) => number;
};

let wasmPromise: Promise<NumericExports | null> | undefined;
let selectedBackend: 'wasm' | 'typescript' = 'typescript';

async function loadWasm(): Promise<NumericExports | null> {
  if (typeof WebAssembly === 'undefined') {
    return null;
  }

  try {
    const response = await guardedFetch(numericWasmUrl, { method: 'GET' });
    if (!response.ok) throw new Error('The numeric WASM model could not be loaded.');
    const instantiated = await WebAssembly.instantiate(await response.arrayBuffer());
    const instance =
      instantiated instanceof WebAssembly.Instance ? instantiated : instantiated.instance;
    const exports = instance.exports as NumericExports;
    if (
      typeof exports.bmi_value !== 'function' ||
      typeof exports.emi_value !== 'function'
    ) {
      return null;
    }
    selectedBackend = 'wasm';
    return exports;
  } catch {
    selectedBackend = 'typescript';
    return null;
  }
}

async function getWasm(): Promise<NumericExports | null> {
  wasmPromise ??= loadWasm();
  return wasmPromise;
}

export function getNumericBackend(): 'wasm' | 'typescript' {
  return selectedBackend;
}

export function bmiFallback(weightKg: number, heightCm: number): number {
  return weightKg / (heightCm / 100) ** 2;
}

export function emiFallback(
  principal: number,
  annualRate: number,
  months: number
): number {
  if (principal === 0) {
    return 0;
  }
  const monthlyRate = annualRate / 12;
  if (monthlyRate === 0) {
    return principal / months;
  }
  const factor = (1 + monthlyRate) ** months;
  return (principal * monthlyRate * factor) / (factor - 1);
}

export async function calculateBmiValue(
  weightKg: number,
  heightCm: number
): Promise<number> {
  const wasm = await getWasm();
  const value = wasm
    ? wasm.bmi_value(weightKg, heightCm)
    : bmiFallback(weightKg, heightCm);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error('BMI calculation produced an invalid result.');
  }
  return value;
}

export async function calculateEmiValue(
  principal: number,
  annualRate: number,
  months: number
): Promise<number> {
  const wasm = await getWasm();
  const value = wasm
    ? wasm.emi_value(principal, annualRate, months)
    : emiFallback(principal, annualRate, months);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error('EMI calculation produced an invalid result.');
  }
  return value;
}
