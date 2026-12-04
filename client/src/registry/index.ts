import rawManifest from '../../../server/manifests/features.json';
import {
  type FeatureManifest,
  type FeaturesManifestFile,
  validateFeaturesManifest
} from './schema';

export type {
  FeatureClass,
  FeatureInputTag,
  FeatureManifest,
  FeaturesManifestFile,
  TransformName
} from './schema';
export {
  FeatureClassSchema,
  FeatureManifestSchema,
  FeaturesManifestFileSchema,
  validateFeaturesManifest
} from './schema';

export interface FeatureRegistry {
  readonly version: string;
  readonly list: () => readonly FeatureManifest[];
  readonly get: (id: string) => FeatureManifest | undefined;
  readonly getSchemaTags: (
    id: string
  ) => Record<string, { level: 'L0' | 'L1' | 'L2' | 'L3'; category: string }>;
}

export function createFeatureRegistry(raw: unknown = rawManifest): FeatureRegistry {
  const validated: FeaturesManifestFile = validateFeaturesManifest(raw);
  const byId = new Map<string, FeatureManifest>();
  for (const feature of validated.features) {
    byId.set(feature.id, feature);
  }

  return {
    version: validated.version,
    list: () => validated.features,
    get: (id: string) => byId.get(id),
    getSchemaTags: (id: string) => {
      const feature = byId.get(id);
      if (!feature) {
        return {};
      }
      return feature.inputs;
    }
  };
}

export const defaultRegistry: FeatureRegistry = createFeatureRegistry();
