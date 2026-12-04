import type { TransformName } from '../registry';

export type ExecutionRoute = 'LOCAL' | 'REMOTE' | 'SPLIT' | 'QUEUE' | 'BLOCKED';

export type DecisionTransform = TransformName | 'STRONG';

export interface DeviceContext {
  readonly cores: number | null;
  readonly deviceMemoryGB: number | null;
  readonly wasmSupported: boolean;
  readonly batteryLevel: number | null;
  readonly charging: boolean | null;
}

export interface NetworkContext {
  readonly online: boolean;
  readonly effectiveType: string | null;
  readonly rttMs: number | null;
  readonly saveData: boolean;
}

export interface PolicyContext {
  readonly verified: boolean;
  readonly consent: Record<string, boolean>;
  readonly uncertain?: boolean;
}

export interface ExecutionDecision {
  readonly route: ExecutionRoute;
  readonly reason: string;
  readonly transforms: readonly DecisionTransform[];
  readonly subLabel?: string;
  readonly score?: number;
}
