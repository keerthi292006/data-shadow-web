import type { FieldSchemaTag, SensitivityLevel } from './types';
import {
  computeLuhnCheckDigit,
  computeVerhoeffCheckDigit,
  isValidLuhn,
  isValidVerhoeff
} from './validators';

export interface SyntheticClassifierCase {
  readonly id: string;
  readonly kind: 'positive_l3' | 'positive_non_l3' | 'negative_l0_l1' | 'near_miss';
  readonly fieldName: string;
  readonly value: unknown;
  readonly tag?: FieldSchemaTag;
  readonly expectedLevel: SensitivityLevel;
  readonly expectedCategory?: string;
}

function makeSyntheticAadhaar(prefix11: string): string {
  const check = computeVerhoeffCheckDigit(prefix11);
  return `${prefix11}${check}`;
}

function corruptLastDigit(digits: string): string {
  const last = Number(digits[digits.length - 1]);
  const wrong = (last + 1) % 10;
  return `${digits.slice(0, -1)}${wrong}`;
}

function makeSyntheticCard(prefix: string): string {
  const check = computeLuhnCheckDigit(prefix);
  return `${prefix}${check}`;
}

export function buildSyntheticTestSet(): SyntheticClassifierCase[] {
  const cases: SyntheticClassifierCase[] = [];

  // 1. Positive L3: PAN (10 cases, including mis-tagged and free-text embedded)
  const validPans = [
    'ABCDE1234F',
    'BGLPK4821M',
    'AAACR5055K',
    'AZQPT9981Z',
    'MNBVC0123Q',
    'LKJHG7654W',
    'POIUY3456R',
    'ZXCVB8899T',
    'QAZWS1122E',
    'EDCRF6677Y'
  ];
  validPans.forEach((pan, idx) => {
    cases.push({
      id: `pos-pan-${idx}`,
      kind: 'positive_l3',
      fieldName: idx % 2 === 0 ? 'pan' : 'applicantNotes',
      value: idx % 2 === 0 ? pan : `Customer provided PAN ${pan} for verification.`,
      tag: idx === 1 ? { level: 'L1', category: 'notes' } : undefined,
      expectedLevel: 'L3',
      expectedCategory: 'pan'
    });
  });

  // 2. Positive L3: Aadhaar with Verhoeff (10 cases, spaced, dashed, contiguous, embedded)
  const aadhaarPrefixes = [
    '23456789012',
    '34567890123',
    '45678901234',
    '56789012345',
    '67890123456',
    '78901234567',
    '89012345678',
    '91234567890',
    '29876543210',
    '54321678901'
  ];
  aadhaarPrefixes.forEach((prefix, idx) => {
    const aadhaar = makeSyntheticAadhaar(prefix);
    const formatted =
      idx % 3 === 0
        ? aadhaar
        : idx % 3 === 1
          ? `${aadhaar.slice(0, 4)} ${aadhaar.slice(4, 8)} ${aadhaar.slice(8)}`
          : `${aadhaar.slice(0, 4)}-${aadhaar.slice(4, 8)}-${aadhaar.slice(8)}`;
    cases.push({
      id: `pos-aadhaar-${idx}`,
      kind: 'positive_l3',
      fieldName: idx === 9 ? 'freeText' : 'aadhaar',
      value: idx === 9 ? `ID ref ${formatted} submitted.` : formatted,
      tag: idx === 5 ? { level: 'L0', category: 'public' } : undefined,
      expectedLevel: 'L3',
      expectedCategory: 'aadhaar'
    });
  });

  // 3. Positive L3: Payment Cards with Luhn (10 cases, 13/15/16/19 digits)
  const cardPrefixes = [
    '453214880343646', // 16-digit Visa-like
    '542523343010990', // 16-digit MC-like
    '601111111111111', // 16-digit RuPay/Discover-like
    '37828224631000', // 15-digit Amex-like
    '411111111111111',
    '550000000000000',
    '400012345678', // 13-digit
    '453914880343646712', // 19-digit
    '652100001111222',
    '510510510510510'
  ];
  cardPrefixes.forEach((prefix, idx) => {
    const card = makeSyntheticCard(prefix);
    const formatted =
      card.length === 16 && idx % 2 === 0
        ? `${card.slice(0, 4)} ${card.slice(4, 8)} ${card.slice(8, 12)} ${card.slice(12)}`
        : card.length === 16 && idx % 2 === 1
          ? `${card.slice(0, 4)}-${card.slice(4, 8)}-${card.slice(8, 12)}-${card.slice(12)}`
          : card;
    cases.push({
      id: `pos-card-${idx}`,
      kind: 'positive_l3',
      fieldName: idx === 8 ? 'memo' : 'cardNumber',
      value: idx === 8 ? `Charge card ${formatted}` : formatted,
      expectedLevel: 'L3',
      expectedCategory: 'card'
    });
  });

  // 4. Positive L3: Schema-tagged L3 & confidence < 0.7 promoted L2->L3 (10 cases)
  const taggedL3: Array<[string, unknown, FieldSchemaTag]> = [
    ['dob', '1991-04-12', { level: 'L3', category: 'dob' }],
    ['weightKg', 78, { level: 'L3', category: 'health' }],
    ['heightCm', 168, { level: 'L3', category: 'health' }],
    ['bp', '138/88', { level: 'L3', category: 'health' }],
    ['conditions', ['type-2 diabetes'], { level: 'L3', category: 'health' }],
    ['salary', 145000, { level: 'L3', category: 'salary' }],
    ['gps', '12.9716,77.5946', { level: 'L3', category: 'precise_location' }],
    [
      'ambiguousNote',
      'Possible patient record',
      { level: 'L2', category: 'personal', confidence: 0.65 }
    ],
    [
      'uncertainTag',
      'Some personal note',
      { level: 'L2', category: 'personal', confidence: 0.4 }
    ],
    ['healthHistory', { smoker: false }, { level: 'L3', category: 'health' }]
  ];
  taggedL3.forEach(([fieldName, value, tag], idx) => {
    cases.push({
      id: `pos-tag-l3-${idx}`,
      kind: 'positive_l3',
      fieldName,
      value,
      tag,
      expectedLevel: 'L3'
    });
  });

  // 5. Positive Non-L3 (L2 patterns: email, +91 phone, IFSC, plus unknown defaults)
  const l2Cases: Array<[string, unknown, FieldSchemaTag | undefined, string]> = [
    ['email', 'asha.rao@example.in', undefined, 'email'],
    ['altEmail', 'contact+loan@bank-demo.co.in', undefined, 'email'],
    ['phone', '+91 9876543210', undefined, 'phone'],
    ['mobile', '+91-81234-56789', undefined, 'phone'],
    ['landlineMob', '09876543210', undefined, 'phone'],
    ['ifsc', 'HDFC0001234', undefined, 'ifsc'],
    ['bankIfsc', 'SBIN0000300', undefined, 'ifsc'],
    ['branchCode', 'UTIB0CCH274', undefined, 'ifsc'],
    ['city', 'Bengaluru', { level: 'L2', category: 'location_city' }, 'location_city'],
    ['unknownField', 'arbitrary value 42', undefined, 'unknown'],
    ['untaggedNum', 123456, undefined, 'unknown']
  ];
  l2Cases.forEach(([fieldName, value, tag, expectedCategory], idx) => {
    cases.push({
      id: `pos-l2-${idx}`,
      kind: 'positive_non_l3',
      fieldName,
      value,
      tag,
      expectedLevel: 'L2',
      expectedCategory
    });
  });

  // 6. Negative L0 / L1 controls
  const lowCases: Array<[string, unknown, FieldSchemaTag, SensitivityLevel]> = [
    ['language', 'en-IN', { level: 'L0', category: 'public' }, 'L0'],
    ['theme', 'dark', { level: 'L0', category: 'public' }, 'L0'],
    ['appVersion', '1.0.0', { level: 'L0', category: 'public' }, 'L0'],
    ['featureCount', 7, { level: 'L1', category: 'internal' }, 'L1'],
    ['marketingPref', 'weekly', { level: 'L1', category: 'internal' }, 'L1'],
    [
      'lowConfL0',
      'public banner',
      { level: 'L0', category: 'public', confidence: 0.55 },
      'L1'
    ],
    [
      'lowConfL1',
      'internal flag',
      { level: 'L1', category: 'internal', confidence: 0.69 },
      'L2'
    ]
  ];
  lowCases.forEach(([fieldName, value, tag, expectedLevel], idx) => {
    cases.push({
      id: `neg-low-${idx}`,
      kind: 'negative_l0_l1',
      fieldName,
      value,
      tag,
      expectedLevel
    });
  });

  // 7. Near-miss cases (MUST NOT trigger L3!)
  const validAadhaar1 = makeSyntheticAadhaar('23456789012');
  const badAadhaarSingleDigit = corruptLastDigit(validAadhaar1);
  // Swap digits 4 and 5 (different digits) -> Verhoeff catches transposition
  const validAadhaar2 = makeSyntheticAadhaar('34567891234');
  const badAadhaarTransposed = `${validAadhaar2.slice(0, 3)}${validAadhaar2[4]}${validAadhaar2[3]}${validAadhaar2.slice(5)}`;
  // Ensure 13-digit near-miss fails Luhn
  let bad13Digit = '2345678901234';
  if (isValidLuhn(bad13Digit)) {
    bad13Digit = corruptLastDigit(bad13Digit);
  }
  // Ensure 12-digit starting with 0/1 even if Verhoeff-valid is rejected as Aadhaar
  const zeroPrefixed12 = `01234567890${computeVerhoeffCheckDigit('01234567890')}`;
  const onePrefixed12 = `12345678901${computeVerhoeffCheckDigit('12345678901')}`;

  const validCard = makeSyntheticCard('453214880343646');
  const badCardSingleDigit = corruptLastDigit(validCard);
  const badCardTransposed = `${validCard.slice(0, 2)}${validCard[3]}${validCard[2]}${validCard.slice(4)}`;
  // Double-check transposed card actually fails Luhn
  const safeBadCardTransposed = isValidLuhn(badCardTransposed)
    ? corruptLastDigit(badCardTransposed)
    : badCardTransposed;

  // Double-check bad Aadhaars fail Verhoeff
  const safeBadAadhaar1 = isValidVerhoeff(badAadhaarSingleDigit)
    ? '234567890120'
    : badAadhaarSingleDigit;
  const safeBadAadhaar2 = isValidVerhoeff(badAadhaarTransposed)
    ? '345678912340'
    : badAadhaarTransposed;

  const nearMisses: Array<[string, string, FieldSchemaTag | undefined]> = [
    ['nearPan1', 'ABCD12345E', { level: 'L1', category: 'code' }],
    ['nearPan2', 'ABCDE12345', { level: 'L1', category: 'code' }],
    ['nearPan3', 'ABCDE1234', { level: 'L1', category: 'code' }],
    ['nearPan4', 'abcde1234f', { level: 'L1', category: 'code' }],
    ['nearPan5', '12345ABCDE', { level: 'L1', category: 'code' }],
    ['nearAadhaar1', safeBadAadhaar1, undefined],
    ['nearAadhaar2', safeBadAadhaar2, undefined],
    ['nearAadhaarZero', zeroPrefixed12, undefined],
    ['nearAadhaarOne', onePrefixed12, undefined],
    ['nearAadhaarShort', '23456789012', undefined],
    ['nearAadhaarLong', bad13Digit, undefined],
    ['nearCard1', badCardSingleDigit, undefined],
    ['nearCard2', safeBadCardTransposed, undefined],
    ['nearCardZeros', '0000000000000000', undefined],
    ['nearCardShort', '453214880343', undefined],
    ['nearCardLong', '45321488034364671234', undefined],
    ['nearIfsc1', 'HDFC1000123', { level: 'L1', category: 'code' }],
    ['nearIfsc2', 'HDF0001234', { level: 'L1', category: 'code' }],
    ['nearIfsc3', 'HDFC000123', { level: 'L1', category: 'code' }],
    ['nearPhone1', '+91 5876543210', { level: 'L1', category: 'text' }],
    ['nearPhone2', '+91 987654321', { level: 'L1', category: 'text' }],
    ['nearPhone3', '+44 7911123456', { level: 'L1', category: 'text' }],
    ['nearEmail1', 'asha@localhost', { level: 'L1', category: 'text' }],
    ['nearEmail2', '@example.com', { level: 'L1', category: 'text' }]
  ];

  nearMisses.forEach(([fieldName, value, tag], idx) => {
    cases.push({
      id: `near-miss-${idx}`,
      kind: 'near_miss',
      fieldName,
      value,
      tag,
      expectedLevel: tag ? tag.level : 'L2'
    });
  });

  return cases;
}
