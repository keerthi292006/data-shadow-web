import { afterEach, describe, expect, it, vi } from 'vitest';
import { classifyForm, type SensitivityMap } from '../classifier';
import { defaultRegistry, type FeatureManifest } from '../registry';
import {
  canDeviceRunModel,
  collectDeviceContext,
  collectNetworkContext,
  computeBatteryScore,
  computeCostGain,
  computeLatencyGain,
  decide,
  sensitivityScore,
  subscribeNetworkContext,
  type DeviceContext,
  type ExecutionDecision,
  type NetworkContext,
  type PolicyContext
} from './index';

const CAPABLE_DEVICE: DeviceContext = {
  cores: 8,
  deviceMemoryGB: 8,
  wasmSupported: true,
  batteryLevel: 0.9,
  charging: false
};

const WEAK_DEVICE_NO_WASM: DeviceContext = {
  cores: 1,
  deviceMemoryGB: 1,
  wasmSupported: false,
  batteryLevel: 0.2,
  charging: false
};

const ONLINE_NET: NetworkContext = {
  online: true,
  effectiveType: '4g',
  rttMs: 40,
  saveData: false
};

const OFFLINE_NET: NetworkContext = {
  online: false,
  effectiveType: null,
  rttMs: null,
  saveData: false
};

const ALL_CONSENT_POLICY: PolicyContext = {
  verified: true,
  consent: {
    health: true,
    financial: true,
    behavior: true,
    identity: true,
    public: true
  }
};

function assertReadableReason(decision: ExecutionDecision): void {
  expect(typeof decision.reason).toBe('string');
  expect(decision.reason.trim().length).toBeGreaterThan(10);
}

describe('TRD 7.1 Decision Matrix & DECISIONS.md D-03..D-06 coverage', () => {
  it('Row 1a: Class LOCAL_ONLY (UC-5) -> LOCAL', () => {
    const feat = defaultRegistry.get('bmi-budget-calculator')!;
    const sens = classifyForm(feat.inputs, { weightKg: 70, heightCm: 175 });
    const d = decide(feat, sens, CAPABLE_DEVICE, ONLINE_NET, ALL_CONSENT_POLICY);

    expect(d.route).toBe('LOCAL');
    expect(d.transforms).toEqual(['derive']);
    assertReadableReason(d);
  });

  it('Row 1b: All needed outputs computable locally (LOCAL_PREFERRED + allOutputsLocalCapable) -> LOCAL even on L3', () => {
    const feat: FeatureManifest = {
      ...defaultRegistry.get('bmi-budget-calculator')!,
      id: 'local-pref-capable',
      class: 'LOCAL_PREFERRED',
      allOutputsLocalCapable: true
    };
    const sens = classifyForm(feat.inputs, { weightKg: 70, heightCm: 175 });
    const d = decide(feat, sens, CAPABLE_DEVICE, ONLINE_NET, ALL_CONSENT_POLICY);

    expect(d.route).toBe('LOCAL');
    assertReadableReason(d);
  });

  it('Row 2: L3 inputs + server needs shared data (UC-1, UC-2) -> SPLIT', () => {
    const uc1 = defaultRegistry.get('health-risk-check')!;
    const sens1 = classifyForm(uc1.inputs, {
      name: 'Asha Rao',
      dob: '1991-04-12',
      weightKg: 78,
      heightCm: 168,
      bp: '138/88'
    });
    const d1 = decide(uc1, sens1, CAPABLE_DEVICE, ONLINE_NET, ALL_CONSENT_POLICY);
    expect(d1.route).toBe('SPLIT');
    expect(d1.transforms).toContain('derive');
    expect(d1.transforms).toContain('suppress');
    assertReadableReason(d1);

    const uc2 = defaultRegistry.get('loan-pre-eligibility')!;
    const sens2 = classifyForm(uc2.inputs, {
      name: 'Asha Rao',
      dob: '1991-04-12',
      pan: 'ABCDE1234F',
      monthlyIncome: 90000,
      existingEmis: 15000,
      bankStatementSummary: 50000,
      requestedLoanAmount: 500000,
      tenureMonths: 36
    });
    const d2 = decide(uc2, sens2, CAPABLE_DEVICE, ONLINE_NET, ALL_CONSENT_POLICY);
    expect(d2.route).toBe('SPLIT');
    assertReadableReason(d2);
  });

  it('Row 3a: Only L0/L1 inputs and heavy compute (REMOTE_REQUIRED) -> REMOTE (D-04)', () => {
    const publicSearch: FeatureManifest = {
      id: 'public-content-search',
      title: 'Public Content Search',
      description: 'Search public catalog with L0 query',
      class: 'REMOTE_REQUIRED',
      consentCategory: 'none',
      inputs: {
        query: { level: 'L0', category: 'public', required: true },
        locale: { level: 'L0', category: 'public', required: false }
      },
      localFunction: null,
      remoteEndpoint: '/api/v1/plans/recommend',
      remoteNeeds: ['query'],
      transforms: ['suppress'],
      modelSizeMB: 0,
      allOutputsLocalCapable: false,
      offlineCapable: false,
      queueableOffline: true,
      tokenizationOnly: false,
      hasLocalCompute: false,
      supportsWeakDeviceSplit: false,
      hasLightweightDeterministicFallback: true,
      remoteCostTier: 'low',
      estimatedLocalMs: 500,
      estimatedServerMs: 30
    };
    const sens = classifyForm(publicSearch.inputs, {
      query: 'wellness',
      locale: 'en-IN'
    });
    const d = decide(publicSearch, sens, CAPABLE_DEVICE, ONLINE_NET, ALL_CONSENT_POLICY);

    expect(d.route).toBe('REMOTE');
    assertReadableReason(d);
  });

  it('Row 3b: LOCAL_PREFERRED weighted scoring routes L0 low-score to REMOTE and L2 high-score to LOCAL (D-06)', () => {
    const prefFeature: FeatureManifest = {
      id: 'pref-scored',
      title: 'Scored Preference Feature',
      description: 'Weighted decision test',
      class: 'LOCAL_PREFERRED',
      consentCategory: 'public',
      inputs: { q: { level: 'L0', category: 'public', required: true } },
      localFunction: 'fn',
      remoteEndpoint: '/api/v1/recs',
      remoteNeeds: ['q'],
      transforms: ['suppress'],
      modelSizeMB: 0,
      allOutputsLocalCapable: false,
      offlineCapable: false,
      queueableOffline: true,
      tokenizationOnly: false,
      hasLocalCompute: true,
      supportsWeakDeviceSplit: true,
      hasLightweightDeterministicFallback: true,
      remoteCostTier: 'low',
      estimatedLocalMs: 25,
      estimatedServerMs: 40
    };

    const sensL0: SensitivityMap = {
      q: { level: 'L0', category: 'public', detector: 'tag', confidence: 1 }
    };
    const lowBatteryDevice: DeviceContext = {
      ...CAPABLE_DEVICE,
      batteryLevel: 0.1,
      charging: false
    };
    const fastNet: NetworkContext = { ...ONLINE_NET, rttMs: 20 };
    const dRemote = decide(
      prefFeature,
      sensL0,
      lowBatteryDevice,
      fastNet,
      ALL_CONSENT_POLICY
    );
    expect(dRemote.route).toBe('REMOTE');
    expect(dRemote.score).toBeLessThan(0.5);
    assertReadableReason(dRemote);

    const sensL2: SensitivityMap = {
      q: { level: 'L2', category: 'personal', detector: 'tag', confidence: 1 }
    };
    const dLocal = decide(
      prefFeature,
      sensL2,
      CAPABLE_DEVICE,
      ONLINE_NET,
      ALL_CONSENT_POLICY
    );
    expect(dLocal.route).toBe('LOCAL');
    expect(dLocal.score).toBeGreaterThanOrEqual(0.5);
    assertReadableReason(dLocal);
  });

  it('D-04: UC-4 Duplicate Identity Check (REMOTE_REQUIRED + tokenizationOnly) -> REMOTE ("Remote (tokenized)")', () => {
    const uc4 = defaultRegistry.get('duplicate-identity-check')!;
    const sens = classifyForm(uc4.inputs, {
      email: 'asha.rao@example.in',
      aadhaar: '234567890128'
    });
    const d = decide(uc4, sens, CAPABLE_DEVICE, ONLINE_NET, ALL_CONSENT_POLICY);

    expect(d.route).toBe('REMOTE');
    expect(d.subLabel).toBe('Remote (tokenized)');
    expect(d.transforms).toContain('tokenize');
    expect(d.transforms).toContain('suppress');
    assertReadableReason(d);
  });

  it('Row 4a & D-05: Weak device (low memory / no WASM) with L3 data gets SPLIT + STRONG transforms', () => {
    const uc3 = defaultRegistry.get('recommendations')!;
    const sens = classifyForm(uc3.inputs, {
      browsingHistory: ['diabetes-care'],
      gps: '12.9716,77.5946'
    });
    const d = decide(uc3, sens, WEAK_DEVICE_NO_WASM, ONLINE_NET, ALL_CONSENT_POLICY);

    expect(d.route).toBe('SPLIT');
    expect(d.transforms).toContain('STRONG');
    assertReadableReason(d);
  });

  it('Row 4b & D-05: Weak device without deterministic fallback on L3 fails closed to BLOCKED', () => {
    const heavyOnlyFeature: FeatureManifest = {
      ...defaultRegistry.get('recommendations')!,
      id: 'heavy-ml-only',
      hasLightweightDeterministicFallback: false
    };
    const sens = classifyForm(heavyOnlyFeature.inputs, {
      browsingHistory: ['item'],
      gps: '12.97,77.59'
    });
    const d = decide(
      heavyOnlyFeature,
      sens,
      WEAK_DEVICE_NO_WASM,
      ONLINE_NET,
      ALL_CONSENT_POLICY
    );

    expect(d.route).toBe('BLOCKED');
    expect(d.transforms).toEqual([]);
    assertReadableReason(d);
  });

  it('Row 5: Offline handling -> QUEUE for minimized split, LOCAL for offlineCapable, BLOCKED for UC-4 OPRF', () => {
    const uc1 = defaultRegistry.get('health-risk-check')!;
    const sens1 = classifyForm(uc1.inputs, { dob: '1991-04-12' });
    const dQueue = decide(uc1, sens1, CAPABLE_DEVICE, OFFLINE_NET, ALL_CONSENT_POLICY);
    expect(dQueue.route).toBe('QUEUE');
    assertReadableReason(dQueue);

    const offlineCapableSplit: FeatureManifest = {
      ...uc1,
      id: 'offline-capable-feature',
      offlineCapable: true
    };
    const dLocalFallback = decide(
      offlineCapableSplit,
      sens1,
      CAPABLE_DEVICE,
      OFFLINE_NET,
      ALL_CONSENT_POLICY
    );
    expect(dLocalFallback.route).toBe('LOCAL');
    assertReadableReason(dLocalFallback);

    const uc4 = defaultRegistry.get('duplicate-identity-check')!;
    const sens4 = classifyForm(uc4.inputs, { email: 'asha@example.in' });
    const dUc4Offline = decide(
      uc4,
      sens4,
      CAPABLE_DEVICE,
      OFFLINE_NET,
      ALL_CONSENT_POLICY
    );
    expect(dUc4Offline.route).toBe('BLOCKED');
    assertReadableReason(dUc4Offline);
  });

  it('Row 6: Consent off -> BLOCKED for remote/split, LOCAL for LOCAL_ONLY (D-06)', () => {
    const consentOffPolicy: PolicyContext = {
      verified: true,
      consent: {
        health: false,
        financial: true,
        behavior: true,
        identity: true
      }
    };

    const uc1 = defaultRegistry.get('health-risk-check')!;
    const sens1 = classifyForm(uc1.inputs, { dob: '1991-04-12' });
    const dBlocked = decide(uc1, sens1, CAPABLE_DEVICE, ONLINE_NET, consentOffPolicy);
    expect(dBlocked.route).toBe('BLOCKED');
    assertReadableReason(dBlocked);

    const uc5 = defaultRegistry.get('bmi-budget-calculator')!;
    const sens5 = classifyForm(uc5.inputs, { weightKg: 70, heightCm: 175 });
    const dLocal = decide(uc5, sens5, CAPABLE_DEVICE, ONLINE_NET, consentOffPolicy);
    expect(dLocal.route).toBe('LOCAL');
    assertReadableReason(dLocal);
  });

  it('FR-3.3 Fail closed on uncertain cases (unverified policy, missing consent key, missing sensitivity, null context)', () => {
    const uc1 = defaultRegistry.get('health-risk-check')!;
    const sens1 = classifyForm(uc1.inputs, { dob: '1991-04-12' });

    const unverified = decide(uc1, sens1, CAPABLE_DEVICE, ONLINE_NET, {
      verified: false,
      consent: ALL_CONSENT_POLICY.consent
    });
    expect(unverified.route).toBe('BLOCKED');
    assertReadableReason(unverified);

    const uncertainPolicy = decide(uc1, sens1, CAPABLE_DEVICE, ONLINE_NET, {
      verified: true,
      uncertain: true,
      consent: ALL_CONSENT_POLICY.consent
    });
    expect(uncertainPolicy.route).toBe('BLOCKED');
    assertReadableReason(uncertainPolicy);

    const missingConsent = decide(uc1, sens1, CAPABLE_DEVICE, ONLINE_NET, {
      verified: true,
      consent: {}
    });
    expect(missingConsent.route).toBe('BLOCKED');
    assertReadableReason(missingConsent);

    const emptySens = decide(uc1, {}, CAPABLE_DEVICE, ONLINE_NET, ALL_CONSENT_POLICY);
    expect(emptySens.route).toBe('SPLIT');
    expect(emptySens.transforms).toContain('STRONG');
    assertReadableReason(emptySens);

    const uncertainSensitivity: SensitivityMap = {
      q: { level: 'L0', category: 'public', detector: 'tag', confidence: 0.5 }
    };
    const uncertainFeature: FeatureManifest = {
      ...defaultRegistry.get('recommendations')!,
      id: 'uncertain-input',
      class: 'LOCAL_PREFERRED',
      inputs: { q: { level: 'L0', category: 'public', required: true } }
    };
    const uncertainDecision = decide(
      uncertainFeature,
      uncertainSensitivity,
      CAPABLE_DEVICE,
      ONLINE_NET,
      ALL_CONSENT_POLICY
    );
    expect(uncertainDecision.route).toBe('SPLIT');
    expect(uncertainDecision.transforms).toContain('STRONG');
    assertReadableReason(uncertainDecision);

    const nullArgs = decide(null, null, null, null, null);
    expect(nullArgs.route).toBe('BLOCKED');
    assertReadableReason(nullArgs);
  });

  it('FR-3.1 completes decisions in < 20 ms', () => {
    const uc1 = defaultRegistry.get('health-risk-check')!;
    const sens1 = classifyForm(uc1.inputs, {
      dob: '1991-04-12',
      weightKg: 78,
      heightCm: 168,
      bp: '138/88'
    });

    decide(uc1, sens1, CAPABLE_DEVICE, ONLINE_NET, ALL_CONSENT_POLICY);
    const start = performance.now();
    for (let i = 0; i < 100; i += 1) {
      decide(uc1, sens1, CAPABLE_DEVICE, ONLINE_NET, ALL_CONSENT_POLICY);
    }
    const avgMs = (performance.now() - start) / 100;

    const singleStart = performance.now();
    decide(uc1, sens1, CAPABLE_DEVICE, ONLINE_NET, ALL_CONSENT_POLICY);
    const singleMs = performance.now() - singleStart;

    console.info(
      `[Decision Engine Latency] single=${singleMs.toFixed(4)}ms avg100=${avgMs.toFixed(4)}ms (budget < 20ms)`
    );
    expect(singleMs).toBeLessThan(20);
    expect(avgMs).toBeLessThan(20);
  });
});

describe('Device and Network Monitor', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('collects cores, memory, WASM, battery (when available), and online status', async () => {
    vi.stubGlobal('navigator', {
      hardwareConcurrency: 4,
      deviceMemory: 8,
      onLine: true,
      connection: { effectiveType: '4g', rtt: 50, saveData: false },
      getBattery: async () => ({ level: 0.75, charging: true })
    });

    const device = await collectDeviceContext();
    const net = collectNetworkContext();

    expect(device.cores).toBe(4);
    expect(device.deviceMemoryGB).toBe(8);
    expect(device.wasmSupported).toBe(true);
    expect(device.batteryLevel).toBe(0.75);
    expect(device.charging).toBe(true);
    expect(net).toEqual({
      online: true,
      effectiveType: '4g',
      rttMs: 50,
      saveData: false
    });
  });

  it('handles missing battery/memory/connection APIs gracefully (Firefox/Safari)', async () => {
    vi.stubGlobal('navigator', {
      hardwareConcurrency: 2,
      onLine: false
    });

    const device = await collectDeviceContext();
    const net = collectNetworkContext();

    expect(device.cores).toBe(2);
    expect(device.deviceMemoryGB).toBeNull();
    expect(device.batteryLevel).toBeNull();
    expect(device.charging).toBeNull();
    expect(net.online).toBe(false);
    expect(net.rttMs).toBeNull();
  });

  it('treats an unknown online state as offline', () => {
    vi.stubGlobal('navigator', {});
    expect(collectNetworkContext().online).toBe(false);
  });

  it('subscribes and unsubscribes to window online/offline events', () => {
    const callback = vi.fn();
    const unsub = subscribeNetworkContext(callback);
    window.dispatchEvent(new Event('offline'));
    expect(callback).toHaveBeenCalledTimes(1);
    unsub();
    window.dispatchEvent(new Event('online'));
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('covers scoring helpers, canDeviceRunModel edge cases, and weak-device/offline fallbacks', () => {
    expect(sensitivityScore('L1')).toBe(0.33);
    expect(computeCostGain({ ...defaultRegistry.get('recommendations')! })).toBe(1.0);
    expect(computeCostGain({ ...defaultRegistry.get('health-risk-check')! })).toBe(0.5);
    expect(
      computeBatteryScore({ ...CAPABLE_DEVICE, charging: true, batteryLevel: 0.1 })
    ).toBe(1.0);
    expect(
      computeBatteryScore({ ...CAPABLE_DEVICE, charging: null, batteryLevel: null })
    ).toBe(0.7);
    expect(
      computeLatencyGain(
        { ...defaultRegistry.get('bmi-budget-calculator')!, estimatedServerMs: 0 },
        { ...ONLINE_NET, rttMs: 0 }
      )
    ).toBe(0);
    expect(
      computeLatencyGain(
        {
          ...defaultRegistry.get('bmi-budget-calculator')!,
          estimatedLocalMs: Number.NaN
        },
        ONLINE_NET
      )
    ).toBe(0);

    expect(canDeviceRunModel({ ...CAPABLE_DEVICE, cores: 0 }, 0)).toBe(false);
    expect(canDeviceRunModel({ ...CAPABLE_DEVICE, cores: 1 }, 2.5)).toBe(false);
    expect(canDeviceRunModel({ ...CAPABLE_DEVICE, deviceMemoryGB: 1 }, 2.5)).toBe(false);
    expect(canDeviceRunModel({ ...CAPABLE_DEVICE, deviceMemoryGB: null }, 6)).toBe(false);
    expect(canDeviceRunModel({ ...CAPABLE_DEVICE, deviceMemoryGB: null }, 3)).toBe(true);

    // LOCAL_PREFERRED with uncertain inputs & allOutputsLocalCapable still runs LOCAL
    const localPrefCapable: FeatureManifest = {
      ...defaultRegistry.get('bmi-budget-calculator')!,
      id: 'local-pref-uncertain',
      class: 'LOCAL_PREFERRED',
      allOutputsLocalCapable: true
    };
    expect(
      decide(localPrefCapable, {}, CAPABLE_DEVICE, ONLINE_NET, ALL_CONSENT_POLICY).route
    ).toBe('LOCAL');

    // LOCAL_PREFERRED weak device -> SPLIT + STRONG, BLOCKED on L3 without fallback, REMOTE on L2 without split
    const localPrefWeakSplit: FeatureManifest = {
      ...defaultRegistry.get('recommendations')!,
      id: 'local-pref-weak-split',
      class: 'LOCAL_PREFERRED',
      allOutputsLocalCapable: false
    };
    const weakSplit = decide(
      localPrefWeakSplit,
      classifyForm(localPrefWeakSplit.inputs, {
        browsingHistory: ['a'],
        gps: '12.9,77.5'
      }),
      WEAK_DEVICE_NO_WASM,
      ONLINE_NET,
      ALL_CONSENT_POLICY
    );
    expect(weakSplit.route).toBe('SPLIT');
    expect(weakSplit.transforms).toContain('STRONG');

    const localPrefWeakBlock: FeatureManifest = {
      ...localPrefWeakSplit,
      supportsWeakDeviceSplit: false
    };
    expect(
      decide(
        localPrefWeakBlock,
        classifyForm(localPrefWeakBlock.inputs, {
          browsingHistory: ['a'],
          gps: '12.9,77.5'
        }),
        WEAK_DEVICE_NO_WASM,
        ONLINE_NET,
        ALL_CONSENT_POLICY
      ).route
    ).toBe('BLOCKED');

    const localPrefWeakRemoteL2: FeatureManifest = {
      ...localPrefWeakBlock,
      inputs: { city: { level: 'L2', category: 'personal', required: true } }
    };
    const weakRemote = decide(
      localPrefWeakRemoteL2,
      { city: { level: 'L2', category: 'personal', detector: 'tag', confidence: 1 } },
      WEAK_DEVICE_NO_WASM,
      ONLINE_NET,
      ALL_CONSENT_POLICY
    );
    expect(weakRemote.route).toBe('REMOTE');
    expect(weakRemote.transforms).toContain('STRONG');

    // LOCAL_PREFERRED on capable device requiring server catalog for L3 -> SPLIT
    const capL3Split = decide(
      localPrefWeakSplit,
      classifyForm(localPrefWeakSplit.inputs, {
        browsingHistory: ['a'],
        gps: '12.9,77.5'
      }),
      CAPABLE_DEVICE,
      ONLINE_NET,
      ALL_CONSENT_POLICY
    );
    expect(capL3Split.route).toBe('SPLIT');

    // REMOTE_REQUIRED with hasLocalCompute on weak device (allowed & blocked)
    const remoteReqLocalCompute: FeatureManifest = {
      ...defaultRegistry.get('recommendations')!,
      id: 'remote-req-local-compute',
      class: 'REMOTE_REQUIRED',
      tokenizationOnly: false,
      hasLocalCompute: true
    };
    const rrWeakSplit = decide(
      remoteReqLocalCompute,
      classifyForm(remoteReqLocalCompute.inputs, {
        browsingHistory: ['a'],
        gps: '12.9,77.5'
      }),
      WEAK_DEVICE_NO_WASM,
      ONLINE_NET,
      ALL_CONSENT_POLICY
    );
    expect(rrWeakSplit.route).toBe('SPLIT');
    expect(rrWeakSplit.transforms).toContain('STRONG');

    expect(
      decide(
        { ...remoteReqLocalCompute, hasLightweightDeterministicFallback: false },
        classifyForm(remoteReqLocalCompute.inputs, {
          browsingHistory: ['a'],
          gps: '12.9,77.5'
        }),
        WEAK_DEVICE_NO_WASM,
        ONLINE_NET,
        ALL_CONSENT_POLICY
      ).route
    ).toBe('BLOCKED');
  });
});
