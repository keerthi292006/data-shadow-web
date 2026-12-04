export type SensitivityLevel = 'L0' | 'L1' | 'L2' | 'L3';

export type DetectorKind = 'tag' | 'pattern' | 'ner' | 'default';

export interface FieldClassification {
  readonly level: SensitivityLevel;
  readonly category: string;
  readonly detector: DetectorKind;
  readonly confidence: number;
}

export type SensitivityMap = Record<string, FieldClassification>;

export interface FieldSchemaTag {
  readonly level: SensitivityLevel;
  readonly category: string;
  readonly confidence?: number;
}

export type FormSchema = Record<string, FieldSchemaTag>;

export type FieldValues = Record<string, unknown>;

export interface PatternDetection {
  readonly level: SensitivityLevel;
  readonly category: string;
  readonly confidence: number;
}

export interface NerCandidate {
  readonly level: SensitivityLevel;
  readonly category: string;
  readonly confidence: number;
}

export type NerDetector = (fieldName: string, text: string) => NerCandidate | null;
