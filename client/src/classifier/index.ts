import type {
  DetectorKind,
  FieldClassification,
  FieldSchemaTag,
  FieldValues,
  FormSchema,
  NerDetector,
  SensitivityLevel,
  SensitivityMap
} from './types';
import { detectNerCandidate } from './nerFallback';
import { detectPatternsInText } from './validators';

export type {
  DetectorKind,
  FieldClassification,
  FieldSchemaTag,
  FieldValues,
  FormSchema,
  NerCandidate,
  NerDetector,
  PatternDetection,
  SensitivityLevel,
  SensitivityMap
} from './types';
export {
  computeLuhnCheckDigit,
  computeVerhoeffCheckDigit,
  detectPatternsInText,
  isValidLuhn,
  isValidVerhoeff
} from './validators';
export { detectNerCandidate } from './nerFallback';

export const LEVEL_RANK: Record<SensitivityLevel, number> = {
  L0: 0,
  L1: 1,
  L2: 2,
  L3: 3
};

const DETECTOR_PRIORITY: Record<DetectorKind, number> = {
  pattern: 3,
  ner: 2,
  tag: 1,
  default: 0
};

export const CONFIDENCE_PROMOTION_THRESHOLD = 0.7;

export interface ClassifyOptions {
  readonly nerDetector?: NerDetector;
}

export function promoteLevel(level: SensitivityLevel): SensitivityLevel {
  switch (level) {
    case 'L0':
      return 'L1';
    case 'L1':
      return 'L2';
    case 'L2':
    case 'L3':
      return 'L3';
  }
}

export function maxSensitivityLevel(
  levels: readonly SensitivityLevel[]
): SensitivityLevel {
  let best: SensitivityLevel = 'L0';
  for (const level of levels) {
    if (LEVEL_RANK[level] > LEVEL_RANK[best]) {
      best = level;
    }
  }
  return best;
}

function collectStrings(value: unknown, out: string[]): void {
  if (value === null || value === undefined) {
    return;
  }
  if (typeof value === 'string') {
    if (value.length > 0) {
      out.push(value);
    }
    return;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    out.push(String(value));
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectStrings(item, out);
    }
    return;
  }
  if (typeof value === 'object') {
    for (const nested of Object.values(value as Record<string, unknown>)) {
      collectStrings(nested, out);
    }
  }
}

function resolveCandidate(raw: FieldClassification): FieldClassification {
  if (raw.detector !== 'default' && raw.confidence < CONFIDENCE_PROMOTION_THRESHOLD) {
    return {
      ...raw,
      level: promoteLevel(raw.level)
    };
  }
  return raw;
}

function pickHigherClassification(
  current: FieldClassification | null,
  candidate: FieldClassification
): FieldClassification {
  if (!current) {
    return candidate;
  }
  const rankDiff = LEVEL_RANK[candidate.level] - LEVEL_RANK[current.level];
  if (rankDiff > 0) {
    return candidate;
  }
  if (rankDiff < 0) {
    return current;
  }
  if (candidate.confidence > current.confidence) {
    return candidate;
  }
  if (candidate.confidence < current.confidence) {
    return current;
  }
  return DETECTOR_PRIORITY[candidate.detector] > DETECTOR_PRIORITY[current.detector]
    ? candidate
    : current;
}

/**
 * Classifies a single field combining schema tags, compiled Layer 2 pattern/checksum rules,
 * optional Layer 3 NER detector, fail-closed confidence promotion (< 0.7), and L2 default.
 */
export function classifyField(
  fieldName: string,
  value: unknown,
  tag?: FieldSchemaTag,
  options?: ClassifyOptions
): FieldClassification {
  let winner: FieldClassification | null = null;

  if (tag) {
    winner = pickHigherClassification(
      winner,
      resolveCandidate({
        level: tag.level,
        category: tag.category,
        detector: 'tag',
        confidence: tag.confidence ?? 1.0
      })
    );
  }

  const textChunks: string[] = [];
  collectStrings(value, textChunks);

  for (const chunk of textChunks) {
    const patternHits = detectPatternsInText(chunk);
    for (const hit of patternHits) {
      winner = pickHigherClassification(
        winner,
        resolveCandidate({
          level: hit.level,
          category: hit.category,
          detector: 'pattern',
          confidence: hit.confidence
        })
      );
    }

    const nerHit = (options?.nerDetector ?? detectNerCandidate)(fieldName, chunk);
    if (nerHit) {
      winner = pickHigherClassification(
        winner,
        resolveCandidate({
          level: nerHit.level,
          category: nerHit.category,
          detector: 'ner',
          confidence: nerHit.confidence
        })
      );
    }
  }

  if (winner) {
    return winner;
  }

  // Unknown fields default to L2 (Personal) per TRD 5.1 & FR-1.4
  return {
    level: 'L2',
    category: 'unknown',
    detector: 'default',
    confidence: 1.0
  };
}

/**
 * Classifies every field across a form schema and runtime values into a SensitivityMap.
 */
export function classifyForm(
  schema: FormSchema,
  values: FieldValues,
  options?: ClassifyOptions
): SensitivityMap {
  const result: SensitivityMap = {};
  const fieldNames = new Set<string>([...Object.keys(schema), ...Object.keys(values)]);

  for (const fieldName of fieldNames) {
    result[fieldName] = classifyField(
      fieldName,
      values[fieldName],
      schema[fieldName],
      options
    );
  }

  return result;
}
