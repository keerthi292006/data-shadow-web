import { LEVEL_RANK, type SensitivityLevel, type SensitivityMap } from '../classifier';
import type { FeatureManifest } from '../registry';
import { canDeviceRunModel } from './monitor';
import type {
  DecisionTransform,
  DeviceContext,
  ExecutionDecision,
  NetworkContext,
  PolicyContext
} from './types';

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

export function sensitivityScore(level: SensitivityLevel): number {
  switch (level) {
    case 'L0':
      return 0.0;
    case 'L1':
      return 0.33;
    case 'L2':
      return 0.67;
    case 'L3':
      return 1.0;
  }
}

export function computeLatencyGain(
  feature: FeatureManifest,
  network: NetworkContext
): number {
  const rtt = network.rttMs ?? 120;
  const estimatedRemoteMs = rtt + feature.estimatedServerMs;
  if (estimatedRemoteMs <= 0) {
    return 0;
  }
  return clamp01((estimatedRemoteMs - feature.estimatedLocalMs) / estimatedRemoteMs);
}

export function computeCostGain(feature: FeatureManifest): number {
  switch (feature.remoteCostTier) {
    case 'low':
      return 0.25;
    case 'medium':
      return 0.5;
    case 'high':
      return 1.0;
  }
}

export function computeBatteryScore(device: DeviceContext): number {
  if (device.charging === true) {
    return 1.0;
  }
  if (device.batteryLevel !== null) {
    return clamp01(device.batteryLevel);
  }
  return 0.7;
}

function dedupeTransforms(
  items: readonly DecisionTransform[]
): readonly DecisionTransform[] {
  const seen = new Set<DecisionTransform>();
  const out: DecisionTransform[] = [];
  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

function resolveMaxInputSensitivity(
  feature: FeatureManifest,
  sensitivityMap: SensitivityMap
): { maxLvl: SensitivityLevel; uncertain: boolean } {
  const inputKeys = Object.keys(feature.inputs);
  if (inputKeys.length === 0) {
    return { maxLvl: 'L0', uncertain: false };
  }

  let maxLvl: SensitivityLevel = 'L0';
  let uncertain = false;

  for (const key of inputKeys) {
    const entry = sensitivityMap[key];
    if (!entry) {
      // Fail closed: missing classification defaults to L3 uncertainty
      maxLvl = 'L3';
      uncertain = true;
      continue;
    }
    if (LEVEL_RANK[entry.level] > LEVEL_RANK[maxLvl]) {
      maxLvl = entry.level;
    }
    if (entry.confidence < 0.7) {
      uncertain = true;
    }
  }

  return { maxLvl, uncertain };
}

function localOrBlock(feature: FeatureManifest, reasonPrefix: string): ExecutionDecision {
  if (feature.class === 'LOCAL_ONLY' || feature.allOutputsLocalCapable) {
    return {
      route: 'LOCAL',
      reason: `${reasonPrefix}; running 100% locally with zero network transmission.`,
      transforms: ['derive']
    };
  }
  return {
    route: 'BLOCKED',
    reason: `${reasonPrefix}; feature blocked to prevent unauthorized transmission.`,
    transforms: []
  };
}

function applyOfflineRule(
  feature: FeatureManifest,
  current: ExecutionDecision
): ExecutionDecision {
  if (feature.offlineCapable || feature.allOutputsLocalCapable) {
    return {
      route: 'LOCAL',
      reason: 'Offline mode: falling back to 100% local execution.',
      transforms: ['derive']
    };
  }
  if (feature.queueableOffline) {
    return {
      route: 'QUEUE',
      reason:
        'Offline mode: minimized payload will be queued in encrypted storage and synced when online.',
      transforms: current.transforms
    };
  }
  return {
    route: 'BLOCKED',
    reason:
      'Offline mode: feature requires live server vault evaluation and cannot safely queue raw identifiers.',
    transforms: []
  };
}

/**
 * Pure execution decision engine (< 20 ms, zero I/O) per TRD 5.3, 7 and DECISIONS.md D-03..D-06.
 */
export function decide(
  feature: FeatureManifest | null | undefined,
  sensitivityMap: SensitivityMap | null | undefined,
  device: DeviceContext | null | undefined,
  network: NetworkContext | null | undefined,
  policy: PolicyContext | null | undefined
): ExecutionDecision {
  if (!feature || !sensitivityMap || !device || !network || !policy) {
    return {
      route: 'BLOCKED',
      reason: 'Fail closed: missing feature manifest, classification, or context.',
      transforms: []
    };
  }

  if (!policy.verified || policy.uncertain) {
    return localOrBlock(feature, 'Fail closed: unverified or uncertain policy');
  }

  // Consent gate (D-06, FR-5.3) - fail closed when consent is false or missing
  if (
    feature.consentCategory !== 'none' &&
    policy.consent[feature.consentCategory] !== true
  ) {
    return localOrBlock(
      feature,
      `User consent is off for category "${feature.consentCategory}"`
    );
  }

  // Deterministic rule: LOCAL_ONLY always runs locally
  if (feature.class === 'LOCAL_ONLY') {
    return {
      route: 'LOCAL',
      reason: 'Local-only feature: all computation runs on device with zero data sent.',
      transforms: ['derive']
    };
  }

  const { maxLvl, uncertain } = resolveMaxInputSensitivity(feature, sensitivityMap);
  const deviceCanRun = canDeviceRunModel(device, feature.modelSizeMB);
  const baseTransforms: DecisionTransform[] = [...feature.transforms];
  if (!baseTransforms.includes('suppress')) {
    baseTransforms.push('suppress');
  }

  let decision: ExecutionDecision;

  if (feature.class === 'SPLIT') {
    if (!deviceCanRun) {
      if (
        feature.supportsWeakDeviceSplit &&
        (maxLvl !== 'L3' || feature.hasLightweightDeterministicFallback)
      ) {
        decision = {
          route: 'SPLIT',
          reason:
            'Weak device cannot run full local model; routing to split execution with STRONG privacy transforms.',
          transforms: dedupeTransforms([...baseTransforms, 'STRONG'])
        };
      } else {
        return {
          route: 'BLOCKED',
          reason:
            'Blocked: weak device cannot derive sensitive L3 inputs locally; raw L3 transmission prevented.',
          transforms: []
        };
      }
    } else {
      decision = {
        route: 'SPLIT',
        reason: uncertain
          ? 'Split execution (fail-closed on uncertain field): inputs derived locally and only minimized fields sent.'
          : 'Split execution: sensitive inputs are derived locally and only minimized fields are sent for server matching.',
        transforms: dedupeTransforms(
          uncertain ? [...baseTransforms, 'STRONG'] : baseTransforms
        )
      };
    }
  } else if (feature.class === 'REMOTE_REQUIRED') {
    if (LEVEL_RANK[maxLvl] <= LEVEL_RANK.L1 && !feature.hasLocalCompute && !uncertain) {
      decision = {
        route: 'REMOTE',
        reason:
          'Remote execution: only non-sensitive L0/L1 inputs are required by the server.',
        transforms: dedupeTransforms(
          deviceCanRun ? baseTransforms : [...baseTransforms, 'STRONG']
        )
      };
    } else if (feature.tokenizationOnly) {
      decision = {
        route: 'REMOTE',
        subLabel: 'Remote (tokenized)',
        reason:
          'Remote (tokenized): raw identifiers stay on device and only a blinded OPRF token is sent.',
        transforms: dedupeTransforms([
          'tokenize',
          'suppress',
          ...(uncertain ? (['STRONG'] as const) : [])
        ])
      };
    } else if (
      !deviceCanRun &&
      maxLvl === 'L3' &&
      !feature.hasLightweightDeterministicFallback
    ) {
      return {
        route: 'BLOCKED',
        reason:
          'Blocked: device cannot run required local derivation for L3 inputs before remote call.',
        transforms: []
      };
    } else {
      decision = {
        route: 'SPLIT',
        reason: !deviceCanRun
          ? 'Split execution with STRONG transforms: weak device uses lightweight local fallback before required remote call.'
          : 'Split execution: sensitive inputs are derived locally before calling required remote service.',
        transforms: dedupeTransforms(
          !deviceCanRun || uncertain ? [...baseTransforms, 'STRONG'] : baseTransforms
        )
      };
    }
  } else {
    // LOCAL_PREFERRED
    if (deviceCanRun && feature.allOutputsLocalCapable) {
      return {
        route: 'LOCAL',
        reason: uncertain
          ? 'Local-preferred feature (fail-closed on uncertain inputs): all outputs computed locally with zero transmission.'
          : 'Local-preferred feature: all outputs computed on device with zero network transfer.',
        transforms: ['derive']
      };
    }

    if (!deviceCanRun) {
      if (
        feature.supportsWeakDeviceSplit &&
        (maxLvl !== 'L3' || feature.hasLightweightDeterministicFallback)
      ) {
        decision = {
          route: 'SPLIT',
          reason:
            'Weak device cannot run local model; falling back to split execution with STRONG transforms.',
          transforms: dedupeTransforms([...baseTransforms, 'STRONG'])
        };
      } else if (maxLvl === 'L3' || uncertain) {
        return {
          route: 'BLOCKED',
          reason:
            'Blocked: weak device cannot safely run local-preferred feature on sensitive L3/uncertain inputs.',
          transforms: []
        };
      } else {
        decision = {
          route: 'REMOTE',
          reason:
            'Weak device fallback to remote execution with STRONG generalization transforms.',
          transforms: dedupeTransforms(['generalize', 'suppress', 'STRONG'])
        };
      }
    } else if (maxLvl === 'L3' || uncertain) {
      decision = {
        route: 'SPLIT',
        reason: uncertain
          ? 'Split execution (fail-closed on uncertain inputs): sensitive derivation runs locally.'
          : 'Split execution: local-preferred feature with L3 data requiring server catalog runs derivation locally.',
        transforms: dedupeTransforms(
          uncertain ? [...baseTransforms, 'STRONG'] : baseTransforms
        )
      };
    } else {
      const s =
        0.5 * sensitivityScore(maxLvl) +
        0.2 * computeLatencyGain(feature, network) +
        0.2 * computeCostGain(feature) +
        0.1 * computeBatteryScore(device);

      if (s >= 0.5) {
        return {
          route: 'LOCAL',
          score: Number(s.toFixed(4)),
          reason: `Weighted score (${s.toFixed(2)} >= 0.50) favors local execution on device.`,
          transforms: ['derive']
        };
      }

      const remoteTransforms: DecisionTransform[] =
        maxLvl === 'L2' ? ['generalize', 'suppress'] : ['suppress'];
      decision = {
        route: 'REMOTE',
        score: Number(s.toFixed(4)),
        reason: `Weighted score (${s.toFixed(2)} < 0.50) favors remote execution on minimized ${maxLvl} inputs.`,
        transforms: dedupeTransforms(remoteTransforms)
      };
    }
  }

  if ((decision.route === 'SPLIT' || decision.route === 'REMOTE') && !network.online) {
    return applyOfflineRule(feature, decision);
  }

  return decision;
}
