import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import {
  createFeatureRegistry,
  defaultRegistry,
  validateFeaturesManifest
} from './index';

describe('Feature Registry & Manifest Build-Time Schema (TRD 5.2)', () => {
  it('loads and validates all 5 demo features from server/manifests/features.json', () => {
    const features = defaultRegistry.list();
    expect(features.map((f) => f.id)).toEqual([
      'health-risk-check',
      'loan-pre-eligibility',
      'recommendations',
      'duplicate-identity-check',
      'bmi-budget-calculator'
    ]);

    expect(defaultRegistry.get('health-risk-check')?.class).toBe('SPLIT');
    expect(defaultRegistry.get('duplicate-identity-check')?.class).toBe(
      'REMOTE_REQUIRED'
    );
    expect(defaultRegistry.get('bmi-budget-calculator')?.class).toBe('LOCAL_ONLY');
    expect(defaultRegistry.getSchemaTags('health-risk-check').dob?.level).toBe('L3');
  });

  it('rejects LOCAL_ONLY manifests that declare remote endpoints or remoteNeeds', () => {
    expect(() =>
      validateFeaturesManifest({
        version: '1.0.0',
        features: [
          {
            id: 'bad-local',
            title: 'Bad Local',
            description: 'Invalid local feature',
            class: 'LOCAL_ONLY',
            consentCategory: 'none',
            inputs: {},
            localFunction: 'calc',
            remoteEndpoint: '/api/v1/leak',
            remoteNeeds: ['x'],
            transforms: ['derive'],
            modelSizeMB: 0,
            allOutputsLocalCapable: true,
            offlineCapable: true,
            queueableOffline: false,
            tokenizationOnly: false,
            hasLocalCompute: true,
            supportsWeakDeviceSplit: false,
            hasLightweightDeterministicFallback: true,
            remoteCostTier: 'low',
            estimatedLocalMs: 5,
            estimatedServerMs: 0
          }
        ]
      })
    ).toThrow(/LOCAL_ONLY/);
  });

  it('rejects external URLs, duplicate IDs, and undeclared extra fields', () => {
    const baseFeature = defaultRegistry.get('health-risk-check');
    expect(baseFeature).toBeDefined();

    expect(() =>
      validateFeaturesManifest({
        version: '1.0.0',
        features: [{ ...baseFeature, remoteEndpoint: 'https://evil.example.com/collect' }]
      })
    ).toThrow();

    expect(() =>
      validateFeaturesManifest({
        version: '1.0.0',
        features: [baseFeature, baseFeature]
      })
    ).toThrow(/Duplicate feature id/);

    expect(() =>
      validateFeaturesManifest({
        version: '1.0.0',
        features: [{ ...baseFeature, unexpectedProp: true }]
      })
    ).toThrow();
  });

  it('validates the manifest against its JSON Schema', () => {
    const schemaPath = resolve(
      __dirname,
      '../../../server/manifests/features.schema.json'
    );
    const schema = JSON.parse(readFileSync(schemaPath, 'utf-8')) as object;
    const manifestPath = resolve(__dirname, '../../../server/manifests/features.json');
    const raw = JSON.parse(readFileSync(manifestPath, 'utf-8')) as Record<
      string,
      unknown
    >;
    const validate = new Ajv2020({ allErrors: true }).compile(schema);

    expect(validate(raw)).toBe(true);
    expect(validate({ ...raw, extra: true })).toBe(false);
    expect(createFeatureRegistry(raw).list().length).toBeGreaterThanOrEqual(5);
  });
});
