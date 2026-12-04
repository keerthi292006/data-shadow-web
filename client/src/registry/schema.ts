import { z } from 'zod';

export const SensitivityLevelSchema = z.enum(['L0', 'L1', 'L2', 'L3']);

export const FeatureClassSchema = z.enum([
  'LOCAL_ONLY',
  'LOCAL_PREFERRED',
  'SPLIT',
  'REMOTE_REQUIRED'
]);

export const TransformNameSchema = z.enum([
  'derive',
  'generalize',
  'tokenize',
  'dp',
  'encrypt',
  'suppress'
]);

export const FeatureInputTagSchema = z
  .object({
    level: SensitivityLevelSchema,
    category: z.string().min(1),
    required: z.boolean().optional()
  })
  .strict();

export const FeatureManifestSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9-]+$/),
    title: z.string().min(1),
    description: z.string().min(1),
    class: FeatureClassSchema,
    consentCategory: z.string().min(1),
    inputs: z.record(z.string().min(1), FeatureInputTagSchema),
    localFunction: z.string().min(1).nullable(),
    remoteEndpoint: z
      .string()
      .regex(/^\/api\/v1\/[a-z0-9/_-]+$/)
      .nullable(),
    remoteNeeds: z.array(z.string().min(1)),
    transforms: z.array(TransformNameSchema),
    modelSizeMB: z.number().min(0),
    allOutputsLocalCapable: z.boolean(),
    offlineCapable: z.boolean(),
    queueableOffline: z.boolean(),
    tokenizationOnly: z.boolean(),
    hasLocalCompute: z.boolean(),
    supportsWeakDeviceSplit: z.boolean(),
    hasLightweightDeterministicFallback: z.boolean(),
    remoteCostTier: z.enum(['low', 'medium', 'high']),
    estimatedLocalMs: z.number().min(0),
    estimatedServerMs: z.number().min(0)
  })
  .strict()
  .superRefine((feature, ctx) => {
    if (feature.class === 'LOCAL_ONLY') {
      if (feature.remoteEndpoint !== null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['remoteEndpoint'],
          message: 'LOCAL_ONLY features must have remoteEndpoint = null'
        });
      }
      if (feature.remoteNeeds.length > 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['remoteNeeds'],
          message: 'LOCAL_ONLY features must have empty remoteNeeds'
        });
      }
    }

    if (feature.class === 'SPLIT' || feature.class === 'REMOTE_REQUIRED') {
      if (feature.remoteEndpoint === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['remoteEndpoint'],
          message: `${feature.class} features must declare a /api/v1/ remoteEndpoint`
        });
      }
      if (feature.remoteNeeds.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['remoteNeeds'],
          message: `${feature.class} features must declare at least one field in remoteNeeds`
        });
      }
    }
  });

export const FeaturesManifestFileSchema = z
  .object({
    version: z.string().min(1),
    features: z.array(FeatureManifestSchema).min(1)
  })
  .strict()
  .superRefine((doc, ctx) => {
    const seen = new Set<string>();
    doc.features.forEach((f, idx) => {
      if (seen.has(f.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['features', idx, 'id'],
          message: `Duplicate feature id: ${f.id}`
        });
      }
      seen.add(f.id);
    });
  });

export type FeatureClass = z.infer<typeof FeatureClassSchema>;
export type TransformName = z.infer<typeof TransformNameSchema>;
export type FeatureInputTag = z.infer<typeof FeatureInputTagSchema>;
export type FeatureManifest = z.infer<typeof FeatureManifestSchema>;
export type FeaturesManifestFile = z.infer<typeof FeaturesManifestFileSchema>;

export function validateFeaturesManifest(raw: unknown): FeaturesManifestFile {
  return FeaturesManifestFileSchema.parse(raw);
}
