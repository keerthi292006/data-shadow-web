import type { PatternDetection } from './types';

// Verhoeff dihedral D5 multiplication table
const VERHOEFF_D: readonly (readonly number[])[] = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
  [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
  [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]
];

// Verhoeff permutation table
const VERHOEFF_P: readonly (readonly number[])[] = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8]
];

export function isValidVerhoeff(digits: string): boolean {
  if (!/^\d+$/.test(digits)) {
    return false;
  }
  let c = 0;
  const len = digits.length;
  for (let i = 0; i < len; i += 1) {
    const ch = digits.charCodeAt(len - 1 - i) - 48;
    const pRow = VERHOEFF_P[i % 8];
    const dRow = VERHOEFF_D[c];
    if (!pRow || !dRow) {
      return false;
    }
    const perm = pRow[ch];
    if (perm === undefined) {
      return false;
    }
    const next = dRow[perm];
    if (next === undefined) {
      return false;
    }
    c = next;
  }
  return c === 0;
}

/** Computes a valid Verhoeff check digit for a numeric string prefix. */
export function computeVerhoeffCheckDigit(prefix: string): number {
  const VERHOEFF_INV = [0, 4, 3, 2, 1, 5, 6, 7, 8, 9] as const;
  let c = 0;
  const len = prefix.length;
  for (let i = 0; i < len; i += 1) {
    const ch = prefix.charCodeAt(len - 1 - i) - 48;
    const pRow = VERHOEFF_P[(i + 1) % 8];
    const dRow = VERHOEFF_D[c];
    if (!pRow || !dRow) {
      throw new Error('Verhoeff table lookup failed');
    }
    const perm = pRow[ch];
    if (perm === undefined) {
      throw new Error('Invalid digit in Verhoeff prefix');
    }
    const next = dRow[perm];
    if (next === undefined) {
      throw new Error('Verhoeff state lookup failed');
    }
    c = next;
  }
  const inv = VERHOEFF_INV[c];
  if (inv === undefined) {
    throw new Error('Verhoeff inverse lookup failed');
  }
  return inv;
}

export function isValidLuhn(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19 || !/^\d+$/.test(digits)) {
    return false;
  }
  // Reject trivial repeated-digit strings such as 0000...0000
  if (/^(\d)\1+$/.test(digits)) {
    return false;
  }
  let sum = 0;
  let doubleNext = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = digits.charCodeAt(i) - 48;
    if (doubleNext) {
      d *= 2;
      if (d > 9) {
        d -= 9;
      }
    }
    sum += d;
    doubleNext = !doubleNext;
  }
  return sum % 10 === 0;
}

/** Computes the Luhn check digit for a numeric prefix. */
export function computeLuhnCheckDigit(prefix: string): number {
  let sum = 0;
  let doubleNext = true;
  for (let i = prefix.length - 1; i >= 0; i -= 1) {
    let d = prefix.charCodeAt(i) - 48;
    if (doubleNext) {
      d *= 2;
      if (d > 9) {
        d -= 9;
      }
    }
    sum += d;
    doubleNext = !doubleNext;
  }
  return (10 - (sum % 10)) % 10;
}

// Compiled Layer 2 patterns per TRD 5.1
const PAN_REGEX = /\b[A-Z]{5}[0-9]{4}[A-Z]\b/g;
const AADHAAR_CANDIDATE_REGEX =
  /(?<!\d[\s-]?)([2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4})(?![\s-]?\d)/g;
const CARD_CANDIDATE_REGEX = /(?<!\d[\s-]?)(?:\d(?:[\s-]?\d){12,18})(?![\s-]?\d)/g;
const EMAIL_REGEX = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const INDIAN_PHONE_REGEX =
  /(?<![\dA-Za-z])(?:\+91[\s-]?|91[\s-]|0(?=[6-9]\d{9}\b))([6-9]\d{4}[\s-]?\d{5})(?!\d)/g;
const IFSC_REGEX = /\b[A-Z]{4}0[A-Z0-9]{6}\b/g;

export function detectPatternsInText(text: string): PatternDetection[] {
  if (!text) {
    return [];
  }
  const detections: PatternDetection[] = [];

  PAN_REGEX.lastIndex = 0;
  if (PAN_REGEX.test(text)) {
    detections.push({ level: 'L3', category: 'pan', confidence: 0.98 });
  }

  AADHAAR_CANDIDATE_REGEX.lastIndex = 0;
  let aadhaarMatch: RegExpExecArray | null;
  while ((aadhaarMatch = AADHAAR_CANDIDATE_REGEX.exec(text)) !== null) {
    const raw = aadhaarMatch[1] ?? '';
    const digits = raw.replace(/[\s-]/g, '');
    if (digits.length === 12 && isValidVerhoeff(digits)) {
      detections.push({ level: 'L3', category: 'aadhaar', confidence: 0.97 });
      break;
    }
  }

  CARD_CANDIDATE_REGEX.lastIndex = 0;
  let cardMatch: RegExpExecArray | null;
  while ((cardMatch = CARD_CANDIDATE_REGEX.exec(text)) !== null) {
    const digits = cardMatch[0].replace(/[\s-]/g, '');
    if (isValidLuhn(digits)) {
      detections.push({ level: 'L3', category: 'card', confidence: 0.96 });
      break;
    }
  }

  EMAIL_REGEX.lastIndex = 0;
  if (EMAIL_REGEX.test(text)) {
    detections.push({ level: 'L2', category: 'email', confidence: 0.95 });
  }

  INDIAN_PHONE_REGEX.lastIndex = 0;
  if (INDIAN_PHONE_REGEX.test(text)) {
    detections.push({ level: 'L2', category: 'phone', confidence: 0.95 });
  }

  IFSC_REGEX.lastIndex = 0;
  if (IFSC_REGEX.test(text)) {
    detections.push({ level: 'L2', category: 'ifsc', confidence: 0.95 });
  }

  return detections;
}
