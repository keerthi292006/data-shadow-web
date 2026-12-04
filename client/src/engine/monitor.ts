import type { DeviceContext, NetworkContext } from './types';

interface BatteryManagerLike {
  readonly level: number;
  readonly charging: boolean;
}

interface NavigatorConnectionLike {
  readonly effectiveType?: string;
  readonly rtt?: number;
  readonly saveData?: boolean;
}

interface ExtendedNavigator extends Navigator {
  readonly deviceMemory?: number;
  readonly connection?: NavigatorConnectionLike;
  getBattery?: () => Promise<BatteryManagerLike>;
}

export function isWasmSupported(): boolean {
  return (
    typeof WebAssembly === 'object' &&
    typeof WebAssembly.instantiate === 'function' &&
    typeof WebAssembly.compile === 'function'
  );
}

/**
 * Collects device hardware/battery/WASM capabilities safely across Chromium, Firefox, Safari, and test environments.
 */
export async function collectDeviceContext(): Promise<DeviceContext> {
  const nav =
    typeof navigator !== 'undefined' ? (navigator as ExtendedNavigator) : undefined;

  const cores =
    nav && typeof nav.hardwareConcurrency === 'number' && nav.hardwareConcurrency > 0
      ? nav.hardwareConcurrency
      : null;

  const deviceMemoryGB =
    nav && typeof nav.deviceMemory === 'number' && nav.deviceMemory > 0
      ? nav.deviceMemory
      : null;

  let batteryLevel: number | null = null;
  let charging: boolean | null = null;

  if (nav && typeof nav.getBattery === 'function') {
    try {
      const battery = await nav.getBattery();
      if (typeof battery.level === 'number' && Number.isFinite(battery.level)) {
        batteryLevel = Math.min(1, Math.max(0, battery.level));
      }
      if (typeof battery.charging === 'boolean') {
        charging = battery.charging;
      }
    } catch {
      batteryLevel = null;
      charging = null;
    }
  }

  return {
    cores,
    deviceMemoryGB,
    wasmSupported: isWasmSupported(),
    batteryLevel,
    charging
  };
}

/**
 * Collects current online and network timing context.
 */
export function collectNetworkContext(): NetworkContext {
  const nav =
    typeof navigator !== 'undefined' ? (navigator as ExtendedNavigator) : undefined;
  const conn = nav?.connection;

  return {
    online: nav && typeof nav.onLine === 'boolean' ? nav.onLine : false,
    effectiveType:
      conn && typeof conn.effectiveType === 'string' ? conn.effectiveType : null,
    rttMs: conn && typeof conn.rtt === 'number' && conn.rtt >= 0 ? conn.rtt : null,
    saveData: conn && typeof conn.saveData === 'boolean' ? conn.saveData : false
  };
}

/**
 * Subscribes to browser online/offline transitions and returns an unsubscribe cleanup function.
 */
export function subscribeNetworkContext(
  onChange: (ctx: NetworkContext) => void
): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }
  const handler = () => {
    onChange(collectNetworkContext());
  };
  window.addEventListener('online', handler);
  window.addEventListener('offline', handler);
  return () => {
    window.removeEventListener('online', handler);
    window.removeEventListener('offline', handler);
  };
}

/**
 * Pure capability check: determines whether the device can run a local model of size `modelSizeMB`.
 */
export function canDeviceRunModel(device: DeviceContext, modelSizeMB: number): boolean {
  if (modelSizeMB <= 0) {
    // Lightweight JS arithmetic/rules need at least 1 core (unknown cores defaults conservative true unless explicitly 0)
    return device.cores === null || device.cores >= 1;
  }
  if (!device.wasmSupported) {
    return false;
  }
  if (device.cores !== null && device.cores < 2) {
    return false;
  }
  if (device.deviceMemoryGB !== null) {
    if (device.deviceMemoryGB < 2) {
      return false;
    }
    return modelSizeMB <= device.deviceMemoryGB * 128;
  }
  // When deviceMemory is omitted (Firefox/Safari), allow compact cached models <= 5 MB if WASM + >=2 cores hold
  return device.cores !== null && device.cores >= 2 && modelSizeMB <= 5;
}
