import { describe, expect, it } from 'vitest';
import { detectNerCandidate } from './nerFallback';

const CASES = [
  { field: 'name', text: 'Asha Rao', expected: 'name' },
  { field: 'notes', text: 'Patient is Priya Kumar.', expected: 'name' },
  { field: 'notes', text: 'Ravi Singh called this morning.', expected: 'name' },
  { field: 'notes', text: 'Dr. Ananya Shah reviewed the form.', expected: 'name' },
  { field: 'fullName', text: 'Samira Iyer', expected: 'name' },
  { field: 'notes', text: 'Name: Vikram Patel', expected: 'name' },
  { field: 'address', text: '12 Park Road, Pune', expected: 'address' },
  { field: 'notes', text: 'Lives at Flat 4, 12 Park Street.', expected: 'address' },
  { field: 'notes', text: 'Pincode 560001', expected: 'address' },
  { field: 'notes', text: 'The household is in Bengaluru.', expected: 'address' },
  { field: 'homeLocation', text: 'Chennai', expected: 'address' },
  { field: 'notes', text: 'House 21, Lake Road', expected: 'address' },
  { field: 'notes', text: 'History includes type 2 diabetes.', expected: 'health' },
  { field: 'conditions', text: 'hypertension', expected: 'health' },
  { field: 'notes', text: 'The patient uses metformin.', expected: 'health' },
  { field: 'notes', text: 'Asthma was diagnosed recently.', expected: 'health' },
  { field: 'notes', text: 'Chronic kidney disease is noted.', expected: 'health' },
  { field: 'medicalHistory', text: 'Heart disease', expected: 'health' },
  { field: 'notes', text: 'The name is red.', expected: null },
  { field: 'notes', text: 'Ravi was reading quietly.', expected: null },
  { field: 'notes', text: 'The postal service opens at nine.', expected: null },
  { field: 'notes', text: 'A road map is on the table.', expected: null },
  { field: 'notes', text: 'The household budget is balanced.', expected: null },
  { field: 'notes', text: 'The medical form is ready.', expected: null },
  { field: 'notes', text: 'The patient reviewed the calendar.', expected: null },
  { field: 'notes', text: 'A condition was discussed.', expected: null },
  { field: 'notes', text: 'Room 420 is available.', expected: null },
  { field: 'notes', text: 'This example contains ordinary text.', expected: null }
] as const;

describe('on-device NER fallback', () => {
  it('detects names, addresses, and medical terms and reports synthetic-set metrics', () => {
    const categories = ['name', 'address', 'health'] as const;
    const metrics = Object.fromEntries(
      categories.map((category) => [category, { tp: 0, fp: 0, fn: 0 }])
    ) as Record<(typeof categories)[number], { tp: number; fp: number; fn: number }>;

    for (const testCase of CASES) {
      const actual = detectNerCandidate(testCase.field, testCase.text)?.category ?? null;
      for (const category of categories) {
        const expectedCategory = testCase.expected === category;
        const actualCategory = actual === category;
        if (expectedCategory && actualCategory) metrics[category].tp += 1;
        else if (expectedCategory) metrics[category].fn += 1;
        else if (actualCategory) metrics[category].fp += 1;
      }
      expect(actual, `${testCase.field}: ${testCase.text}`).toBe(testCase.expected);
    }

    for (const category of categories) {
      const { tp, fp, fn } = metrics[category];
      const precision = tp / (tp + fp);
      const recall = tp / (tp + fn);
      console.info(
        `[NER fallback ${category}] TP=${tp} FP=${fp} FN=${fn} precision=${(precision * 100).toFixed(2)}% recall=${(recall * 100).toFixed(2)}%`
      );
      expect(precision).toBeGreaterThanOrEqual(0.95);
      expect(recall).toBeGreaterThanOrEqual(0.95);
    }
  });
});
