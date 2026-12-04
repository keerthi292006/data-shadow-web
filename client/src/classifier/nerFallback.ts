import type { NerCandidate } from './types';

const GIVEN_NAMES = new Set([
  'aarav',
  'aditi',
  'asha',
  'arjun',
  'dev',
  'isha',
  'keerti',
  'kiran',
  'meera',
  'nisha',
  'priya',
  'rahul',
  'ravi',
  'sana',
  'vikram'
]);

const FAMILY_NAMES = new Set([
  'iyer',
  'kumar',
  'patel',
  'rao',
  'reddy',
  'shah',
  'sharma',
  'singh'
]);

const MEDICAL_TERMS = [
  'asthma',
  'arthritis',
  'cancer',
  'chronic kidney disease',
  'copd',
  'diabetes',
  'heart disease',
  'high cholesterol',
  'hypertension',
  'hypothyroidism',
  'kidney disease',
  'migraine',
  'metformin',
  'insulin',
  'chemotherapy',
  'diagnosed with',
  'type 2 diabetes',
  'type-2 diabetes'
];

const ADDRESS_TERMS = [
  'apartment',
  'apt',
  'flat',
  'nagar',
  'pincode',
  'pin code',
  'sector'
];

const CITIES = [
  'bengaluru',
  'chennai',
  'delhi',
  'hyderabad',
  'kolkata',
  'mumbai',
  'pune'
];

const PERSON_FIELD =
  /(?:^|[._-])(?:full[_-]?)?(?:name|patient|person|customer)(?:$|[._-])/i;
const ADDRESS_FIELD = /address|addr|location/i;
const PERSON_CUE =
  /\b(?:[Nn]ame\s*(?:[Ii]s|:|=)|[Pp]atient\s*(?:[Ii]s|:|=)|[Mm]r\.?|[Mm]rs\.?|[Mm]s\.?|[Mm]iss|[Dd]r\.?)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})\b/;
const KNOWN_NAME_PAIR = /\b([A-Z][a-z]+)\s+([A-Z][a-z]+)\b/g;
const ADDRESS_NUMBER =
  /\b(?:flat|apt|apartment|house|plot|street|road|lane)\s*(?:no\.?\s*)?\d+[A-Za-z]?\b/i;
const ADDRESS_STREET_SUFFIX =
  /\b\d+[A-Za-z]?(?:\s+[A-Za-z][\w'-]*){0,3}\s+(?:road|street|lane)\b/i;
const ADDRESS_POSTCODE = /\b(?:pin(?:code)?|postal\s+code)\s*:?\s*[1-9]\d{5}\b/i;
const CITY_CUE = /\b(?:in|near|at|based\s+in)\s+/i;

function normalizedText(text: string): string {
  return ` ${text
    .toLocaleLowerCase('en')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()} `;
}

function containsTerm(text: string, terms: readonly string[]): boolean {
  const normalized = normalizedText(text);
  return terms.some((term) => normalized.includes(` ${normalizedText(term).trim()} `));
}

function isKnownNamePair(text: string): boolean {
  KNOWN_NAME_PAIR.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = KNOWN_NAME_PAIR.exec(text)) !== null) {
    const given = match[1]?.toLocaleLowerCase('en');
    const family = match[2]?.toLocaleLowerCase('en');
    if (given && family && GIVEN_NAMES.has(given) && FAMILY_NAMES.has(family)) {
      return true;
    }
  }
  return false;
}

function candidate(category: string): NerCandidate {
  return { level: 'L3', category, confidence: 0.9 };
}

export function detectNerCandidate(fieldName: string, text: string): NerCandidate | null {
  if (!text.trim()) return null;

  if (PERSON_FIELD.test(fieldName) || PERSON_CUE.test(text) || isKnownNamePair(text)) {
    return candidate('name');
  }
  if (
    ADDRESS_FIELD.test(fieldName) ||
    ADDRESS_NUMBER.test(text) ||
    ADDRESS_STREET_SUFFIX.test(text) ||
    ADDRESS_POSTCODE.test(text) ||
    containsTerm(text, ADDRESS_TERMS) ||
    (CITY_CUE.test(text) && containsTerm(text, CITIES))
  ) {
    return candidate('address');
  }
  if (containsTerm(text, MEDICAL_TERMS)) {
    return candidate('health');
  }
  return null;
}
