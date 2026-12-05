import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent
} from 'react';
import {
  classifyForm,
  detectNerCandidate,
  type NerCandidate,
  type SensitivityLevel,
  type SensitivityMap
} from '../classifier';
import { executeLocalFunction, LocalRuntimeError } from '../runtime';
import { decide, type ExecutionDecision, type PolicyContext } from '../engine';
import { guardedFetch } from '../guard';
import {
  cacheVerifiedPolicyProof,
  readCachedPolicyProof,
  verifyPolicyEnvelope,
  verifyPolicyProof,
  type VerifiedPolicyProof
} from '../guard/policy';
import { defaultRegistry, type FeatureManifest } from '../registry';
import { collectNetworkContext, subscribeNetworkContext } from '../engine/monitor';
import {
  enqueueGuardedRequest,
  getOfflineQueueJobs,
  OFFLINE_QUEUE_CHANGED_EVENT,
  processOfflineQueue,
  type OfflineQueueJob
} from '../offline';
import { applyTransforms, type TransformResult } from '../transforms';
import {
  appendAuditRecord,
  buildTraditionalPayload,
  createPayloadComparison
} from '../reconstruct';
import { AuditLogPanel } from './AuditLogPanel';
import { getStoredProfileMetadata, saveEncryptedProfile } from './profileStore';

type Screen = 'picker' | 'entry' | 'decision' | 'result' | 'audit';
type InputValues = Record<string, string>;
type JsonRecord = Record<string, unknown>;

interface FlowResult {
  readonly localData: Readonly<Record<string, unknown>> | null;
  readonly remoteData: JsonRecord | null;
  readonly requestBody: string | null;
  readonly traditionalPayload: Readonly<Record<string, unknown>>;
  readonly transforms: readonly string[];
  readonly queueJobId: string | null;
  readonly queued: boolean;
  readonly backgroundSyncRegistered: boolean;
  readonly sentFields: readonly string[];
  readonly collectedFields: readonly string[];
  readonly bytesSent: number;
  readonly profileSavedAt: number;
}

interface FeatureCardCopy {
  readonly eyebrow: string;
  readonly title: string;
  readonly description: string;
  readonly duration: string;
  readonly icon: string;
}

const FEATURE_COPY: Record<string, FeatureCardCopy> = {
  'health-risk-check': {
    eyebrow: 'HEALTH · SPLIT',
    title: 'Health Risk Check',
    description: 'Get a tailored wellness plan without sending medical details.',
    duration: 'About 30 seconds',
    icon: '01'
  },
  'loan-pre-eligibility': {
    eyebrow: 'FINANCIAL · SPLIT',
    title: 'Loan Pre-Eligibility',
    description: 'Check indicative eligibility while your identity stays on-device.',
    duration: 'About 30 seconds',
    icon: '02'
  },
  'bmi-budget-calculator': {
    eyebrow: 'WELLBEING · LOCAL ONLY',
    title: 'BMI & Budget Calculator',
    description: 'A private calculator that never makes a network request.',
    duration: 'Results stay on this device',
    icon: '03'
  }
};

const CONSENT_CATEGORIES = [
  { id: 'health', label: 'Health insights', detail: 'Derived health bands only' },
  { id: 'financial', label: 'Financial insights', detail: 'Eligibility bands only' }
] as const;

const LEVEL_DETAILS: Record<SensitivityLevel, string> = {
  L0: 'Public information. Safe to share.',
  L1: 'Internal information. Low sensitivity.',
  L2: 'Personal information. Minimize and protect.',
  L3: 'Highly sensitive information. Stays encrypted on your device.'
};

const FIELD_LABELS: Record<string, { label: string; hint: string }> = {
  name: { label: 'Name', hint: 'Synthetic name, stored only on this device.' },
  dob: { label: 'Date of birth', hint: 'Used locally to calculate an age band.' },
  weightKg: { label: 'Weight', hint: 'Used locally to calculate a BMI band.' },
  heightCm: { label: 'Height', hint: 'Used locally to calculate a BMI band.' },
  bp: { label: 'Blood pressure', hint: 'Used locally for the risk calculation.' },
  conditions: {
    label: 'Health conditions',
    hint: 'Choose synthetic conditions for the local calculation.'
  },
  phone: { label: 'Phone', hint: 'Optional; never included in a request.' },
  address: { label: 'Address', hint: 'Optional; never included in a request.' },
  pan: { label: 'PAN', hint: 'Synthetic test value; validated only on this device.' },
  monthlyIncome: {
    label: 'Monthly income (INR)',
    hint: 'Used locally to derive an income band.'
  },
  existingEmis: {
    label: 'Existing EMIs (INR/month)',
    hint: 'Used locally to derive a debt-to-income band.'
  },
  requestedLoanAmount: {
    label: 'Requested loan amount (INR)',
    hint: 'Used locally for the indicative EMI calculation.'
  },
  tenureMonths: {
    label: 'Loan tenure (months)',
    hint: 'Used locally for the indicative EMI calculation.'
  },
  bankStatementSummary: {
    label: 'Monthly bank balance summary (INR)',
    hint: 'Optional synthetic summary, evaluated locally.'
  },
  email: { label: 'Email', hint: 'Optional; never included in a request.' },
  monthlyExpenses: {
    label: 'Monthly expenses (INR)',
    hint: 'Used locally for the budget ratio.'
  }
};

const INITIAL_VALUES: Record<string, InputValues> = {
  'health-risk-check': {
    name: 'Asha Rao',
    dob: '1991-04-12',
    weightKg: '70',
    heightCm: '159.3',
    bp: '138/88',
    conditions: 'type-2 diabetes',
    phone: '',
    address: ''
  },
  'loan-pre-eligibility': {
    name: 'Ravi Kumar',
    dob: '1990-06-15',
    pan: 'ABCDE1234F',
    monthlyIncome: '75000',
    existingEmis: '12000',
    requestedLoanAmount: '500000',
    tenureMonths: '60',
    bankStatementSummary: '25000',
    phone: '',
    email: ''
  },
  'bmi-budget-calculator': {
    weightKg: '70',
    heightCm: '175',
    monthlyIncome: '75000',
    monthlyExpenses: '50000'
  }
};

const CONDITION_OPTIONS = [
  'type-2 diabetes',
  'hypertension',
  'asthma',
  'heart-disease',
  'high-cholesterol'
] as const;

function parseNerCandidate(value: unknown): NerCandidate | null {
  if (value === null) return null;
  if (!value || typeof value !== 'object') {
    throw new Error('The local sensitivity worker returned an invalid result.');
  }
  const record = value as Record<string, unknown>;
  if (
    (record.level !== 'L0' &&
      record.level !== 'L1' &&
      record.level !== 'L2' &&
      record.level !== 'L3') ||
    typeof record.category !== 'string' ||
    typeof record.confidence !== 'number' ||
    !Number.isFinite(record.confidence) ||
    record.confidence < 0 ||
    record.confidence > 1
  ) {
    throw new Error('The local sensitivity worker returned an invalid result.');
  }
  return {
    level: record.level,
    category: record.category,
    confidence: record.confidence
  };
}

function isFeatureAvailable(feature: FeatureManifest): boolean {
  return Object.prototype.hasOwnProperty.call(FEATURE_COPY, feature.id);
}

function numberValue(values: InputValues, field: string): number {
  const raw = values[field] ?? '';
  const parsed = Number(raw);
  if (raw.trim() === '' || !Number.isFinite(parsed)) {
    throw new Error(`${FIELD_LABELS[field]?.label ?? field} must be a valid number.`);
  }
  return parsed;
}

function prepareFeatureValues(featureId: string, values: InputValues): JsonRecord {
  const today = new Date().toISOString().slice(0, 10);
  if (featureId === 'health-risk-check') {
    return {
      name: values.name ?? '',
      dob: values.dob ?? '',
      weightKg: numberValue(values, 'weightKg'),
      heightCm: numberValue(values, 'heightCm'),
      bp: values.bp ?? '',
      conditions: (values.conditions ?? '')
        .split(',')
        .map((condition) => condition.trim())
        .filter(Boolean),
      phone: values.phone ?? '',
      address: values.address ?? '',
      today
    };
  }
  if (featureId === 'loan-pre-eligibility') {
    const bankSummary = values.bankStatementSummary?.trim();
    return {
      name: values.name ?? '',
      dob: values.dob ?? '',
      pan: values.pan ?? '',
      monthlyIncome: numberValue(values, 'monthlyIncome'),
      existingEmis: numberValue(values, 'existingEmis'),
      requestedLoanAmount: numberValue(values, 'requestedLoanAmount'),
      tenureMonths: numberValue(values, 'tenureMonths'),
      ...(bankSummary
        ? { bankStatementSummary: numberValue(values, 'bankStatementSummary') }
        : {}),
      phone: values.phone ?? '',
      email: values.email ?? '',
      today
    };
  }
  if (featureId === 'bmi-budget-calculator') {
    return {
      weightKg: numberValue(values, 'weightKg'),
      heightCm: numberValue(values, 'heightCm'),
      ...(values.monthlyIncome?.trim()
        ? { monthlyIncome: numberValue(values, 'monthlyIncome') }
        : {}),
      ...(values.monthlyExpenses?.trim()
        ? { monthlyExpenses: numberValue(values, 'monthlyExpenses') }
        : {})
    };
  }
  throw new Error('This feature is not available in the demo.');
}

function classifyFeatureValues(
  feature: FeatureManifest,
  values: JsonRecord
): { readonly sensitivity: SensitivityMap; readonly elapsedMs: number } {
  const startedAt = performance.now();
  const sensitivity = classifyForm(feature.inputs, values, {
    nerDetector: detectNerCandidate
  });
  return { sensitivity, elapsedMs: performance.now() - startedAt };
}

function consentMap(consent: Record<string, boolean>): PolicyContext['consent'] {
  return {
    ...consent,
    none: true
  };
}

function formatNumber(value: unknown, digits = 1): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return value.toLocaleString(undefined, {
    maximumFractionDigits: digits,
    minimumFractionDigits: 0
  });
}

function getFieldInputType(featureId: string, field: string): string {
  if (field === 'dob') return 'date';
  if (field === 'weightKg' || field === 'heightCm') return 'number';
  if (featureId === 'loan-pre-eligibility' && field === 'tenureMonths') return 'number';
  if (
    [
      'monthlyIncome',
      'existingEmis',
      'requestedLoanAmount',
      'bankStatementSummary',
      'monthlyExpenses'
    ].includes(field)
  ) {
    return 'number';
  }
  return 'text';
}

function getFieldValue(values: InputValues, field: string): string {
  return values[field] ?? '';
}

function getCollectedFields(
  feature: FeatureManifest,
  prepared: Readonly<Record<string, unknown>>
): readonly string[] {
  return Object.keys(feature.inputs).filter((field) => {
    const value = prepared[field];
    if (typeof value === 'string') return value.trim().length > 0;
    if (Array.isArray(value)) return value.length > 0;
    return value !== undefined && value !== null;
  });
}

export function AppShell() {
  const features = useMemo(() => defaultRegistry.list().filter(isFeatureAvailable), []);
  const [screen, setScreen] = useState<Screen>('picker');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [inputValues, setInputValues] =
    useState<Record<string, InputValues>>(INITIAL_VALUES);
  const [consent, setConsent] = useState<Record<string, boolean>>({
    health: false,
    financial: false
  });
  const [sensitivity, setSensitivity] = useState<SensitivityMap>({});
  const [workerNerResults, setWorkerNerResults] = useState<
    Readonly<Record<string, NerCandidate | null>>
  >({});
  const [classificationMs, setClassificationMs] = useState(0);
  const [decision, setDecision] = useState<ExecutionDecision | null>(null);
  const [result, setResult] = useState<FlowResult | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const sessionRequestRef = useRef<Promise<string> | null>(null);
  const [policyProof, setPolicyProof] = useState<VerifiedPolicyProof | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [currentNetwork, setCurrentNetwork] = useState(collectNetworkContext);
  const [offlineQueueJobs, setOfflineQueueJobs] = useState<readonly OfflineQueueJob[]>(
    []
  );
  const [offlineQueueError, setOfflineQueueError] = useState<string | null>(null);

  const selectedFeature = features.find((feature) => feature.id === selectedId) ?? null;
  const currentValues = selectedId ? (inputValues[selectedId] ?? {}) : {};
  const copy = selectedId ? FEATURE_COPY[selectedId] : null;
  const queuedJob = result?.queueJobId
    ? offlineQueueJobs.find((job) => job.id === result.queueJobId)
    : undefined;
  const remoteResultData =
    queuedJob?.state === 'completed' ? queuedJob.response : result?.remoteData;
  const comparison = useMemo(
    () =>
      result
        ? createPayloadComparison(result.traditionalPayload, result.requestBody)
        : null,
    [result]
  );
  const liveClassification = useMemo(() => {
    if (!selectedFeature) return { sensitivity: {}, elapsedMs: 0 };
    const startedAt = performance.now();
    const classifiedValues: JsonRecord = Object.fromEntries(
      Object.entries(currentValues).map(([field, value]) => [
        field,
        field === 'conditions'
          ? value
              .split(',')
              .map((condition) => condition.trim())
              .filter(Boolean)
          : value
      ])
    );
    return {
      sensitivity: classifyForm(selectedFeature.inputs, classifiedValues, {
        nerDetector: (fieldName) => workerNerResults[fieldName] ?? null
      }),
      elapsedMs: performance.now() - startedAt
    };
  }, [selectedFeature, currentValues, workerNerResults]);

  useEffect(() => {
    let active = true;
    if (!selectedFeature) {
      setWorkerNerResults((previous) =>
        Object.keys(previous).length === 0 ? previous : {}
      );
      return () => {
        active = false;
      };
    }
    setWorkerNerResults({});

    const textEntries = Object.entries(currentValues).filter(
      ([, value]) => value.trim().length > 0
    );
    void Promise.all(
      textEntries.map(async ([fieldName, text]) => {
        try {
          const output = await executeLocalFunction('detectSensitiveText', {
            fieldName,
            text
          });
          return [fieldName, parseNerCandidate(output.candidate)] as const;
        } catch (error) {
          if (error instanceof LocalRuntimeError) {
            return [fieldName, detectNerCandidate(fieldName, text)] as const;
          }
          throw error;
        }
      })
    )
      .then((entries) => {
        if (active) setWorkerNerResults(Object.fromEntries(entries));
      })
      .catch(() => {
        if (active) setErrorMessage('Local sensitivity detection failed.');
      });

    return () => {
      active = false;
    };
  }, [selectedFeature, currentValues]);

  useEffect(() => subscribeNetworkContext(setCurrentNetwork), []);

  useEffect(() => {
    let active = true;
    let syncing = false;
    let retryTimer: number | null = null;

    const refreshQueue = async (): Promise<void> => {
      try {
        const jobs = await getOfflineQueueJobs();
        if (!active) return;
        setOfflineQueueJobs(jobs);
        setOfflineQueueError(null);
        if (retryTimer !== null) window.clearTimeout(retryTimer);
        const pending = jobs.filter((job) => job.state === 'pending');
        if (pending.length > 0) {
          const wakeAt = Math.min(
            ...pending.map((job) =>
              navigator.onLine
                ? Math.min(job.nextAttemptAt, job.expiresAt)
                : job.expiresAt
            )
          );
          retryTimer = window.setTimeout(
            () => void syncQueue(),
            Math.max(250, wakeAt - Date.now())
          );
        }
      } catch {
        if (active) {
          setOfflineQueueError(
            'Encrypted offline storage is unavailable. The request was not queued.'
          );
        }
      }
    };

    const syncQueue = async (): Promise<void> => {
      if (!active || syncing) return;
      syncing = true;
      try {
        if (navigator.onLine) await processOfflineQueue();
        await refreshQueue();
      } catch {
        if (active) {
          setOfflineQueueError(
            'The encrypted offline queue could not be updated. No request was sent.'
          );
        }
      } finally {
        syncing = false;
      }
    };

    const onConnectivityChange = (): void => {
      setCurrentNetwork(collectNetworkContext());
      void syncQueue();
    };
    const onQueueChange = (): void => void refreshQueue();
    const onWorkerMessage = (event: MessageEvent): void => {
      if (event.data === OFFLINE_QUEUE_CHANGED_EVENT) void refreshQueue();
    };

    window.addEventListener('online', onConnectivityChange);
    window.addEventListener('offline', onConnectivityChange);
    window.addEventListener(OFFLINE_QUEUE_CHANGED_EVENT, onQueueChange);
    navigator.serviceWorker?.addEventListener('message', onWorkerMessage);
    void syncQueue();

    return () => {
      active = false;
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      window.removeEventListener('online', onConnectivityChange);
      window.removeEventListener('offline', onConnectivityChange);
      window.removeEventListener(OFFLINE_QUEUE_CHANGED_EVENT, onQueueChange);
      navigator.serviceWorker?.removeEventListener('message', onWorkerMessage);
    };
  }, []);

  function chooseFeature(featureId: string): void {
    setSelectedId(featureId);
    setDecision(null);
    setResult(null);
    setPolicyProof(null);
    setErrorMessage(null);
    setScreen('entry');
  }

  function updateInput(field: string, value: string): void {
    if (!selectedId) return;
    setInputValues((previous) => ({
      ...previous,
      [selectedId]: {
        ...(previous[selectedId] ?? {}),
        [field]: value
      }
    }));
    setErrorMessage(null);
  }

  function updateConsent(event: ChangeEvent<HTMLInputElement>): void {
    const { checked, value } = event.currentTarget;
    setConsent((previous) => ({ ...previous, [value]: checked }));
    setDecision(null);
    setErrorMessage(null);
  }

  async function reviewDecision(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!selectedFeature) return;
    setBusy(true);
    try {
      let verifiedProof: VerifiedPolicyProof | null = null;
      if (selectedFeature.remoteEndpoint) {
        if (navigator.onLine) {
          const hadCachedSession = sessionId !== null;
          let activeSession = await createSession();
          let response = await guardedFetch('/api/v1/policy', {
            method: 'GET',
            headers: { 'X-Session-ID': activeSession }
          });
          if (response.status === 400 && hadCachedSession) {
            setSessionId(null);
            activeSession = await createSession(true);
            response = await guardedFetch('/api/v1/policy', {
              method: 'GET',
              headers: { 'X-Session-ID': activeSession }
            });
          }
          if (!response.ok) {
            throw new Error(`Could not load signed policy (${response.status}).`);
          }
          verifiedProof = await verifyPolicyEnvelope(await response.json());
          cacheVerifiedPolicyProof(verifiedProof);
        } else {
          const cachedProof = readCachedPolicyProof();
          if (!cachedProof) {
            throw new Error(
              'No verified policy is cached; remote requests are disabled offline.'
            );
          }
          verifiedProof = await verifyPolicyProof(cachedProof);
        }
      }
      const prepared = prepareFeatureValues(selectedFeature.id, currentValues);
      const classification = classifyFeatureValues(selectedFeature, prepared);
      const nextDecision = decide(
        selectedFeature,
        classification.sensitivity,
        {
          cores: navigator.hardwareConcurrency || null,
          deviceMemoryGB: null,
          wasmSupported: typeof WebAssembly !== 'undefined',
          batteryLevel: null,
          charging: null
        },
        collectNetworkContext(),
        {
          verified: !selectedFeature.remoteEndpoint || verifiedProof !== null,
          consent: consentMap(consent)
        }
      );
      setPolicyProof(verifiedProof);
      setSensitivity(classification.sensitivity);
      setClassificationMs(classification.elapsedMs);
      setDecision(nextDecision);
      setErrorMessage(null);
      setScreen('decision');
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : 'Please review the form values.'
      );
    } finally {
      setBusy(false);
    }
  }

  async function createSession(forceNew = false): Promise<string> {
    if (!forceNew && sessionId) return sessionId;
    if (!forceNew && sessionRequestRef.current) return sessionRequestRef.current;

    const request = (async () => {
      let response: Response;
      try {
        response = await guardedFetch('/api/v1/sessions', { method: 'POST' });
      } catch (error) {
        if (
          error instanceof Error &&
          error.message.startsWith('Payload guard blocked:')
        ) {
          throw error;
        }
        throw new Error(
          'Could not reach the anonymous session service. Verify that the API is running and routed at /api/v1.'
        );
      }
      if (!response.ok) {
        throw new Error(`Could not create an anonymous session (${response.status}).`);
      }
      let body: { readonly sessionId?: string };
      try {
        body = (await response.json()) as { readonly sessionId?: string };
      } catch {
        throw new Error('The anonymous session endpoint returned an invalid response.');
      }
      if (!body.sessionId) throw new Error('The anonymous session response was invalid.');
      setSessionId(body.sessionId);
      return body.sessionId;
    })();

    sessionRequestRef.current = request;
    try {
      return await request;
    } finally {
      if (sessionRequestRef.current === request) {
        sessionRequestRef.current = null;
      }
    }
  }

  async function runFeature(): Promise<void> {
    if (!selectedFeature || !decision) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      if (decision.route === 'BLOCKED') throw new Error(decision.reason);

      const prepared = prepareFeatureValues(selectedFeature.id, currentValues);
      const profileSavedAt = Date.now();
      await saveEncryptedProfile(selectedFeature.id, prepared);
      const savedMetadata = await getStoredProfileMetadata(selectedFeature.id);
      if (!savedMetadata || savedMetadata.algorithm !== 'AES-GCM') {
        throw new Error('Encrypted profile storage could not be verified.');
      }
      const transformFeature = {
        ...selectedFeature,
        transforms: selectedFeature.transforms.filter(
          (transform) => transform !== 'generalize'
        )
      };
      const transformed: TransformResult = await applyTransforms(
        transformFeature,
        prepared
      );
      const traditionalPayload = buildTraditionalPayload(selectedFeature, prepared);
      const collectedFields = getCollectedFields(selectedFeature, prepared);
      const bytesTraditional = createPayloadComparison(
        traditionalPayload,
        null
      ).bytesTraditional;
      const auditContext = {
        reason: decision.reason,
        fieldsCollected: collectedFields,
        transforms: transformed.log.map((entry) => entry.transform),
        bytesTraditional
      };

      let remoteData: JsonRecord | null = null;
      let requestBody: string | null = null;
      let queueJobId: string | null = null;
      let backgroundSyncRegistered = false;
      if (decision.route === 'QUEUE') {
        if (
          !selectedFeature.remoteEndpoint ||
          !selectedFeature.remoteNeeds.length ||
          !policyProof
        ) {
          throw new Error('This feature has no approved remote endpoint.');
        }
        requestBody = JSON.stringify(transformed.payload);
        const queued = await enqueueGuardedRequest({
          url: selectedFeature.remoteEndpoint,
          body: requestBody,
          featureId: selectedFeature.id,
          consent: consent[selectedFeature.consentCategory] === true,
          policyProof,
          audit: { ...auditContext, route: 'QUEUE' }
        });
        queueJobId = queued.jobId;
        backgroundSyncRegistered = queued.backgroundSyncRegistered;
        if (navigator.onLine) await processOfflineQueue();
      } else if (decision.route !== 'LOCAL') {
        if (
          !selectedFeature.remoteEndpoint ||
          !selectedFeature.remoteNeeds.length ||
          !policyProof
        ) {
          throw new Error('This feature has no approved remote endpoint.');
        }
        if (!navigator.onLine) {
          throw new Error('You are offline. No request was sent.');
        }
        const activeSession = await createSession();
        requestBody = JSON.stringify(transformed.payload);
        const response = await guardedFetch(selectedFeature.remoteEndpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Session-ID': activeSession
          },
          body: requestBody,
          featureId: selectedFeature.id,
          consent: consent[selectedFeature.consentCategory] === true,
          policyProof,
          audit: {
            ...auditContext,
            route: decision.route === 'REMOTE' ? 'REMOTE' : 'SPLIT'
          }
        });
        if (!response.ok) {
          if (response.status === 400) setSessionId(null);
          throw new Error(`Request was rejected with status ${response.status}.`);
        }
        remoteData = (await response.json()) as JsonRecord;
      } else {
        await appendAuditRecord({
          feature: selectedFeature.id,
          route: 'LOCAL',
          reason: decision.reason,
          fieldsCollected: collectedFields,
          fieldsSent: [],
          transforms: transformed.log.map((entry) => entry.transform),
          bytesTraditional,
          bytesSent: 0,
          timestamp: Date.now()
        });
      }

      setResult({
        localData: transformed.localData,
        remoteData,
        requestBody,
        traditionalPayload,
        transforms: transformed.log.map((entry) => entry.transform),
        queueJobId,
        queued: decision.route === 'QUEUE',
        backgroundSyncRegistered,
        sentFields: Object.keys(transformed.payload),
        collectedFields,
        bytesSent:
          requestBody && decision.route !== 'QUEUE'
            ? new TextEncoder().encode(requestBody).length
            : 0,
        profileSavedAt
      });
      setScreen('result');
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : 'The feature could not be completed. No raw fields were sent.'
      );
    } finally {
      setBusy(false);
    }
  }

  function backToPicker(): void {
    setScreen('picker');
    setSelectedId(null);
    setPolicyProof(null);
    setDecision(null);
    setResult(null);
    setErrorMessage(null);
  }

  function goBackToEntry(): void {
    setScreen('entry');
    setDecision(null);
    setErrorMessage(null);
  }

  const flowCanSend =
    selectedFeature !== null &&
    selectedFeature.class !== 'LOCAL_ONLY' &&
    selectedFeature.consentCategory !== 'none';

  return (
    <main className="app-shell">
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>
      <header className="topbar">
        <button className="brand-lockup" type="button" onClick={backToPicker}>
          <span className="brand-mark" aria-hidden="true">
            DS
          </span>
          <span className="brand-name">
            data<span>shadow</span>
          </span>
        </button>
        <div className="topbar-right">
          <button
            className="text-button audit-nav-button"
            type="button"
            onClick={() => setScreen('audit')}
          >
            Audit log
          </button>
          <span
            className={`connection-pill ${currentNetwork.online ? 'is-online' : 'is-offline'}`}
          >
            <span className="status-dot" aria-hidden="true" />
            {currentNetwork.online ? 'Protected connection' : 'Offline'}
          </span>
          <span className="privacy-pill">
            <span aria-hidden="true">◈</span> Private by design
          </span>
        </div>
      </header>

      {offlineQueueError && (
        <div className="offline-alert" role="alert">
          {offlineQueueError}
        </div>
      )}
      {!currentNetwork.online && (
        <div className="offline-banner" role="status" aria-live="polite">
          <strong>You&apos;re offline.</strong> On-device features remain available.
          Guarded remote requests are encrypted and will retry when you reconnect.
        </div>
      )}
      {offlineQueueJobs
        .filter((job) => job.state === 'expired' || job.state === 'failed')
        .map((job) => (
          <div className="offline-alert" role="status" key={job.id}>
            <strong>
              {FEATURE_COPY[job.featureId]?.title ?? 'A feature request'}{' '}
              {job.state === 'expired' ? 'expired' : 'could not be synced'}.
            </strong>{' '}
            {job.state === 'expired'
              ? 'It was not sent. Reconnect and run the feature again.'
              : 'It was not sent after five attempts. Reconnect and run the feature again.'}
          </div>
        ))}
      {currentNetwork.online &&
        offlineQueueJobs.some((job) => job.state === 'pending') && (
          <div className="queue-banner" role="status" aria-live="polite">
            Syncing encrypted requests saved while offline.
          </div>
        )}

      <div className="page-grid">
        <aside className="side-rail" aria-label="Privacy overview">
          <div className="rail-card privacy-score">
            <span className="rail-kicker">YOUR PRIVACY</span>
            <div className="score-row">
              <strong>100</strong>
              <span>/ 100</span>
            </div>
            <p>Raw details stay on your device.</p>
            <div
              className="score-meter"
              role="meter"
              aria-label="Privacy score"
              aria-valuenow={100}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <span />
            </div>
            <span className="score-caption">ZERO RAW FIELDS SHARED</span>
          </div>
          <div className="rail-card protection-card">
            <span className="protection-icon" aria-hidden="true">
              ✓
            </span>
            <div>
              <strong>Protected locally</strong>
              <p>Personal fields are encrypted before they are saved.</p>
            </div>
          </div>
          <div className="rail-note">
            <span aria-hidden="true">ⓘ</span>
            <p>Demo mode uses synthetic data. Never enter real personal information.</p>
          </div>
          <div className="rail-footer">
            <span className="tiny-lock" aria-hidden="true">
              ▣
            </span>
            <span>No trackers · No analytics</span>
          </div>
        </aside>

        <section className="main-column" id="main-content" aria-live="polite">
          <div className="page-heading">
            <div>
              <span className="eyebrow">YOUR DATA, YOUR CHOICE</span>
              <h1>
                {screen === 'picker' && (
                  <>
                    A little more <em>private.</em>
                  </>
                )}
                {screen === 'entry' && (
                  <>
                    Let&apos;s keep it <em>personal.</em>
                  </>
                )}
                {screen === 'decision' && (
                  <>
                    Here&apos;s the <em>plan.</em>
                  </>
                )}
                {screen === 'result' && (
                  <>
                    Your results, <em>reimagined.</em>
                  </>
                )}
                {screen === 'audit' && (
                  <>
                    Your activity, <em>transparent.</em>
                  </>
                )}
              </h1>
              <p className="page-subtitle">
                {screen === 'picker' &&
                  'Choose a tool. Your raw information stays with you.'}
                {screen === 'entry' &&
                  'Your details are analyzed on this device before anything is shared.'}
                {screen === 'decision' &&
                  'Review exactly what happens before you continue.'}
                {screen === 'result' && 'Your original details never left this device.'}
                {screen === 'audit' &&
                  'Review metadata for guarded requests stored encrypted on this device.'}
              </p>
            </div>
            {screen !== 'picker' && (
              <button className="text-button" type="button" onClick={backToPicker}>
                <span aria-hidden="true">←</span> All tools
              </button>
            )}
          </div>

          {screen !== 'audit' && (
            <nav className="step-nav" aria-label="Feature steps">
              {[
                ['picker', 'Choose'],
                ['entry', 'Your details'],
                ['decision', 'Privacy check'],
                ['result', 'Results']
              ].map(([step, label], index) => {
                const active = screen === step;
                const complete =
                  ['picker', 'entry', 'decision', 'result'].indexOf(screen) > index;
                return (
                  <span
                    className={`step-item ${active ? 'active' : ''} ${complete ? 'complete' : ''}`}
                    key={step}
                  >
                    <span className="step-number">
                      {complete ? '✓' : `0${index + 1}`}
                    </span>
                    {label}
                  </span>
                );
              })}
            </nav>
          )}

          {screen === 'picker' && (
            <section aria-labelledby="features-title">
              <div className="section-title-row">
                <div>
                  <span className="section-kicker">THREE PRIVATE TOOLS</span>
                  <h2 id="features-title">What would you like to do?</h2>
                </div>
                <span className="feature-count">03 FEATURES</span>
              </div>
              <div className="feature-grid">
                {features.map((feature) => {
                  const card = FEATURE_COPY[feature.id];
                  if (!card) return null;
                  const isLocal = feature.class === 'LOCAL_ONLY';
                  return (
                    <button
                      className={`feature-card ${isLocal ? 'local-feature' : ''}`}
                      type="button"
                      key={feature.id}
                      onClick={() => chooseFeature(feature.id)}
                    >
                      <span className="feature-card-top">
                        <span className="feature-icon">{card.icon}</span>
                        <span className={`feature-route ${isLocal ? 'local' : ''}`}>
                          {isLocal ? 'LOCAL ONLY' : 'SPLIT COMPUTE'}
                        </span>
                      </span>
                      <span className="feature-card-copy">
                        <span className="feature-eyebrow">{card.eyebrow}</span>
                        <strong>{card.title}</strong>
                        <span>{card.description}</span>
                      </span>
                      <span className="feature-card-bottom">
                        <span>{card.duration}</span>
                        <span className="arrow" aria-hidden="true">
                          ↗
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
              <div className="promise-banner">
                <span className="promise-symbol" aria-hidden="true">
                  ✳
                </span>
                <p>
                  <strong>Nothing personal is sent.</strong> Only the minimum derived
                  bands needed for a result can leave your device, and only with your
                  permission.
                </p>
              </div>
            </section>
          )}

          {screen === 'entry' && selectedFeature && copy && (
            <section className="flow-panel" aria-labelledby="form-title">
              <div className="flow-title-row">
                <div className="flow-icon">{copy.icon}</div>
                <div>
                  <span className="section-kicker">{copy.eyebrow}</span>
                  <h2 id="form-title">{copy.title}</h2>
                  <p>{copy.description}</p>
                </div>
              </div>
              <div className="privacy-inline-note">
                <span aria-hidden="true">⌑</span>
                <span>
                  Enter synthetic values only. Raw details are classified here and
                  encrypted on this device.
                </span>
              </div>

              <form className="data-form" onSubmit={reviewDecision}>
                <div className="form-grid">
                  {Object.entries(selectedFeature.inputs).map(([field, tag]) => {
                    const metadata = FIELD_LABELS[field] ?? {
                      label: field,
                      hint: 'Classified on this device.'
                    };
                    const value = getFieldValue(currentValues, field);
                    const level =
                      liveClassification.sensitivity[field]?.level ?? tag.level;
                    if (field === 'conditions') {
                      const selectedConditions = value
                        .split(',')
                        .map((item) => item.trim())
                        .filter(Boolean);
                      return (
                        <fieldset
                          className="form-field full-width condition-field"
                          key={field}
                        >
                          <legend>
                            {metadata.label}
                            <span className="required-mark"> · choose any</span>
                          </legend>
                          <p className="field-hint">{metadata.hint}</p>
                          <div className="condition-options">
                            {CONDITION_OPTIONS.map((condition) => (
                              <label className="condition-option" key={condition}>
                                <input
                                  type="checkbox"
                                  checked={selectedConditions.includes(condition)}
                                  onChange={(event) => {
                                    const next = event.currentTarget.checked
                                      ? [...selectedConditions, condition]
                                      : selectedConditions.filter(
                                          (item) => item !== condition
                                        );
                                    updateInput(field, next.join(', '));
                                  }}
                                />
                                <span>{condition}</span>
                              </label>
                            ))}
                          </div>
                          <SensitivityBadge level={level} />
                        </fieldset>
                      );
                    }
                    return (
                      <label
                        className={`form-field ${['address', 'email'].includes(field) ? 'full-width' : ''}`}
                        key={field}
                      >
                        <span className="field-label">
                          {metadata.label}
                          {tag.required && (
                            <span className="required-mark"> · required</span>
                          )}
                        </span>
                        <span className="field-hint">{metadata.hint}</span>
                        <input
                          autoComplete="off"
                          className="data-input"
                          inputMode={
                            getFieldInputType(selectedFeature.id, field) === 'number'
                              ? 'decimal'
                              : undefined
                          }
                          max={field === 'tenureMonths' ? '600' : undefined}
                          min={
                            getFieldInputType(selectedFeature.id, field) === 'number'
                              ? '0'
                              : undefined
                          }
                          name={field}
                          onChange={(event) =>
                            updateInput(field, event.currentTarget.value)
                          }
                          placeholder={
                            field === 'phone' || field === 'email' || field === 'address'
                              ? 'Optional'
                              : undefined
                          }
                          required={tag.required && !['conditions'].includes(field)}
                          step={
                            getFieldInputType(selectedFeature.id, field) === 'number'
                              ? 'any'
                              : undefined
                          }
                          type={getFieldInputType(selectedFeature.id, field)}
                          value={value}
                        />
                        <SensitivityBadge level={level} />
                      </label>
                    );
                  })}
                </div>

                <div className="classification-bar">
                  <span className="live-dot" aria-hidden="true" />
                  <span>Live classification</span>
                  <strong>{liveClassification.elapsedMs.toFixed(2)} ms</strong>
                  <span className="classification-help">
                    Badges update as you type. Hover or focus a badge to learn what it
                    means.
                  </span>
                </div>

                <section className="consent-panel" aria-labelledby="consent-heading">
                  <div className="consent-heading-row">
                    <div>
                      <span className="section-kicker">YOUR PERMISSION</span>
                      <h3 id="consent-heading">Sharing is always your choice</h3>
                    </div>
                    <span className="consent-lock" aria-hidden="true">
                      ⌑
                    </span>
                  </div>
                  <p className="consent-description">
                    Turn on only the category for this feature. Turning it off blocks any
                    remote request.
                  </p>
                  <div className="consent-list">
                    {CONSENT_CATEGORIES.map((category) => (
                      <label className="consent-row" key={category.id}>
                        <span className="consent-copy">
                          <strong>{category.label}</strong>
                          <small>{category.detail}</small>
                        </span>
                        <input
                          checked={consent[category.id] === true}
                          className="consent-switch"
                          onChange={updateConsent}
                          type="checkbox"
                          value={category.id}
                          aria-label={`Allow ${category.label}`}
                        />
                      </label>
                    ))}
                  </div>
                  {selectedFeature.class === 'LOCAL_ONLY' && (
                    <p className="local-consent-note">
                      This calculator never sends a request, regardless of consent
                      settings.
                    </p>
                  )}
                  {flowCanSend && consent[selectedFeature.consentCategory] !== true && (
                    <p className="consent-required">
                      Consent is off. You can review the decision, but no remote request
                      will be sent.
                    </p>
                  )}
                </section>

                <div className="form-actions">
                  <button className="primary-button" disabled={busy} type="submit">
                    Review privacy decision <span aria-hidden="true">→</span>
                  </button>
                  <span className="form-footnote">No data leaves this screen.</span>
                </div>
                {errorMessage && (
                  <p className="error-message" role="alert">
                    {errorMessage}
                  </p>
                )}
              </form>
            </section>
          )}

          {screen === 'decision' && selectedFeature && decision && copy && (
            <section
              className="flow-panel decision-panel"
              aria-labelledby="decision-title"
            >
              <div className="flow-title-row">
                <div className="flow-icon">{copy.icon}</div>
                <div>
                  <span className="section-kicker">PRIVACY CHECK · {copy.eyebrow}</span>
                  <h2 id="decision-title">Your data stays in control.</h2>
                  <p>Here&apos;s how this feature will run before you approve it.</p>
                </div>
              </div>
              <div className="route-card">
                <div className="route-card-top">
                  <span className={`route-chip route-${decision.route.toLowerCase()}`}>
                    {decision.route}
                  </span>
                  <span className="feature-route">
                    {selectedFeature.class.replaceAll('_', ' ')}
                  </span>
                </div>
                <p className="route-reason">{decision.reason}</p>
                <div className="decision-facts">
                  <div>
                    <span>Raw fields collected</span>
                    <strong>{Object.keys(selectedFeature.inputs).length}</strong>
                  </div>
                  <div>
                    <span>Raw fields sent</span>
                    <strong className="zero-value">0</strong>
                  </div>
                  <div>
                    <span>Derived fields allowed</span>
                    <strong>{selectedFeature.remoteNeeds.length}</strong>
                  </div>
                  <div>
                    <span>Connection</span>
                    <strong>{currentNetwork.online ? 'Online' : 'Offline'}</strong>
                  </div>
                </div>
              </div>

              <div className="field-levels-card">
                <div className="card-title-row">
                  <div>
                    <span className="section-kicker">ON-DEVICE CLASSIFICATION</span>
                    <h3>What stays private</h3>
                  </div>
                  <span className="latency-tag">
                    Measured {classificationMs.toFixed(2)} ms
                  </span>
                </div>
                <div className="classification-list">
                  {Object.entries(selectedFeature.inputs).map(([field, tag]) => {
                    const level = sensitivity[field]?.level ?? tag.level;
                    return (
                      <div className="classified-field" key={field}>
                        <span>{FIELD_LABELS[field]?.label ?? field}</span>
                        <SensitivityBadge level={level} />
                        <span className="classification-description">
                          {LEVEL_DETAILS[level]}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="derived-preview">
                <span className="section-kicker">ONLY THESE BANDS MAY LEAVE</span>
                {selectedFeature.remoteNeeds.length > 0 ? (
                  <div className="derived-tags">
                    {selectedFeature.remoteNeeds.map((field) => (
                      <span className="derived-tag" key={field}>
                        {field}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p>No network fields. This feature runs entirely on-device.</p>
                )}
              </div>

              <p className="policy-footnote">
                Execution rules come from the build-validated feature manifest. Your
                category consent is checked again by the request guard.
              </p>
              {errorMessage && (
                <p className="error-message" role="alert">
                  {errorMessage}
                </p>
              )}
              <div className="form-actions decision-actions">
                <button
                  className="secondary-button"
                  type="button"
                  onClick={goBackToEntry}
                >
                  ← Change details or consent
                </button>
                <button
                  className="primary-button"
                  disabled={busy || decision.route === 'BLOCKED'}
                  onClick={() => void runFeature()}
                  type="button"
                >
                  {busy
                    ? 'Computing privately…'
                    : decision.route === 'BLOCKED'
                      ? 'Blocked by privacy rules'
                      : 'Run this feature'}
                  {!busy && decision.route !== 'BLOCKED' && (
                    <span aria-hidden="true">→</span>
                  )}
                </button>
              </div>
            </section>
          )}

          {screen === 'result' && selectedFeature && result && copy && (
            <section className="flow-panel result-panel" aria-labelledby="result-title">
              <div className="success-banner">
                <span className="success-check" aria-hidden="true">
                  ✓
                </span>
                <div>
                  <span className="section-kicker">
                    {result.queued && queuedJob?.state !== 'completed'
                      ? 'PRIVATE COMPUTATION READY · QUEUED'
                      : 'PRIVATE COMPUTATION COMPLETE'}
                  </span>
                  <h2 id="result-title">{copy.title}</h2>
                </div>
                <span className="result-route-chip">
                  {remoteResultData
                    ? 'SPLIT'
                    : result.queued && queuedJob?.state !== 'completed'
                      ? 'QUEUED'
                      : 'LOCAL'}
                </span>
              </div>
              <div className="device-marker">
                <span className="device-marker-icon" aria-hidden="true">
                  ⌂
                </span>
                <div>
                  <strong>Computed on your device</strong>
                  <p>
                    Your raw information was processed locally and encrypted before
                    saving.
                  </p>
                </div>
                <span className="encrypted-label">AES-GCM</span>
              </div>

              {result.queued && (
                <div
                  className={`queue-result queue-${queuedJob?.state ?? 'pending'}`}
                  role="status"
                  aria-live="polite"
                >
                  {queuedJob?.state === 'completed' ? (
                    <>
                      <strong>Synced once after reconnect.</strong> The server response
                      was saved encrypted and joined with your on-device result.
                    </>
                  ) : queuedJob?.state === 'expired' ? (
                    <>
                      <strong>This queued request expired.</strong> Nothing was sent;
                      reconnect and run the feature again.
                    </>
                  ) : queuedJob?.state === 'failed' ? (
                    <>
                      <strong>This queued request could not be synced.</strong> It was not
                      sent after five attempts; reconnect and run it again.
                    </>
                  ) : (
                    <>
                      <strong>Guarded request encrypted and queued.</strong>{' '}
                      {result.backgroundSyncRegistered
                        ? 'It will retry automatically when the connection returns.'
                        : 'Background Sync is unavailable; keep the app open or return online to sync.'}
                    </>
                  )}
                </div>
              )}

              {selectedFeature.id === 'health-risk-check' && (
                <div className="result-grid">
                  <ResultMetric
                    label="Age band"
                    value={String(result.localData?.ageBand ?? '—')}
                    helper="Calculated locally"
                  />
                  <ResultMetric
                    label="BMI"
                    value={formatNumber(result.localData?.bmi)}
                    helper={String(result.localData?.bmiBand ?? '')}
                  />
                  <ResultMetric
                    label="Risk level"
                    value={String(result.localData?.riskBucket ?? '—')}
                    helper={`Local score ${formatNumber(result.localData?.riskScore, 2)}`}
                  />
                  <div className="recommendation-card">
                    <span className="section-kicker">SYNTHETIC PLAN MATCH</span>
                    <strong>{String(remoteResultData?.planId ?? '—')}</strong>
                    <p>
                      {Array.isArray(remoteResultData?.content)
                        ? remoteResultData.content.join(' · ')
                        : 'No remote plan returned.'}
                    </p>
                    <span className="result-source">
                      Catalog match · derived bands only
                    </span>
                  </div>
                </div>
              )}

              {selectedFeature.id === 'loan-pre-eligibility' && (
                <div className="result-grid">
                  <ResultMetric
                    label="Eligibility"
                    value={result.localData?.eligible ? 'Eligible' : 'Not eligible'}
                    helper="Calculated locally"
                  />
                  <ResultMetric
                    label="Income band"
                    value={String(result.localData?.incomeBand ?? '—')}
                    helper="Derived locally"
                  />
                  <ResultMetric
                    label="Debt-to-income"
                    value={String(result.localData?.dtiBand ?? '—')}
                    helper={`Local ratio ${formatNumber(result.localData?.dti, 2)}`}
                  />
                  <div className="recommendation-card">
                    <span className="section-kicker">SYNTHETIC OFFERS</span>
                    <strong>
                      {Array.isArray(remoteResultData?.offerIds) &&
                      remoteResultData.offerIds.length > 0
                        ? remoteResultData.offerIds.join(', ')
                        : 'No matching offers'}
                    </strong>
                    <p>
                      {Array.isArray(remoteResultData?.terms) &&
                      remoteResultData.terms.length > 0
                        ? `${String((remoteResultData.terms[0] as JsonRecord).apr)}% indicative APR · synthetic catalog`
                        : 'Eligibility is assessed locally; no offers were returned.'}
                    </p>
                    <span className="result-source">
                      PAN and exact income stayed on-device
                    </span>
                  </div>
                </div>
              )}

              {selectedFeature.id === 'bmi-budget-calculator' && (
                <div className="result-grid">
                  <ResultMetric
                    label="Body mass index"
                    value={formatNumber(result.localData?.bmi)}
                    helper={String(result.localData?.bmiBand ?? '')}
                  />
                  <ResultMetric
                    label="Monthly surplus"
                    value={
                      result.localData?.monthlySurplus === null
                        ? '—'
                        : `₹${formatNumber(result.localData?.monthlySurplus)}`
                    }
                    helper="Calculated locally"
                  />
                  <ResultMetric
                    label="Expense ratio"
                    value={
                      result.localData?.budgetRatio === null
                        ? '—'
                        : `${formatNumber(Number(result.localData?.budgetRatio) * 100, 1)}%`
                    }
                    helper="Calculated locally"
                  />
                  <div className="recommendation-card local-result-card">
                    <span className="section-kicker">LOCAL-ONLY GUARANTEE</span>
                    <strong>No request made</strong>
                    <p>
                      This calculator has no remote endpoint. Your data never left this
                      device.
                    </p>
                    <span className="result-source">
                      Offline capable · private by design
                    </span>
                  </div>
                </div>
              )}

              <details className="request-proof" open>
                <summary>
                  Network proof{' '}
                  <span>
                    {result.requestBody
                      ? result.queued && queuedJob?.state !== 'completed'
                        ? 'encrypted · waiting for connection'
                        : `${result.queued ? new TextEncoder().encode(result.requestBody).length : result.bytesSent} bytes sent`
                      : '0 requests sent'}
                  </span>
                </summary>
                {result.requestBody ? (
                  <>
                    <p className="proof-caption">
                      {result.queued && queuedJob?.state !== 'completed'
                        ? 'Guarded JSON request queued for '
                        : 'Exact JSON request body sent to '}
                      <code>{selectedFeature.remoteEndpoint}</code>
                    </p>
                    <pre
                      aria-label={
                        result.queued && queuedJob?.state !== 'completed'
                          ? 'Queued request body'
                          : 'Actual request body'
                      }
                    >
                      {JSON.stringify(JSON.parse(result.requestBody), null, 2)}
                    </pre>
                    <div className="proof-fields">
                      <span>
                        Fields collected locally:{' '}
                        <strong>{result.collectedFields.length}</strong>
                      </span>
                      <span>
                        {result.queued && queuedJob?.state !== 'completed'
                          ? 'Fields queued: '
                          : 'Fields sent: '}
                        <strong>{result.sentFields.join(', ')}</strong>
                      </span>
                    </div>
                  </>
                ) : (
                  <p className="proof-caption">
                    No network call was made for this local-only feature.
                  </p>
                )}
              </details>

              <div className="profile-confirmation" role="status">
                <span aria-hidden="true">✓</span>
                Encrypted profile saved on this device ·{' '}
                {new Date(result.profileSavedAt).toLocaleTimeString()}
              </div>
              {comparison && (
                <section
                  className="transparency-panel"
                  aria-labelledby="transparency-title"
                >
                  <div className="card-title-row">
                    <div>
                      <span className="section-kicker">REQUEST TRANSPARENCY</span>
                      <h3 id="transparency-title">Collected vs sent</h3>
                    </div>
                    <span className="latency-tag">
                      {selectedFeature.class === 'LOCAL_ONLY'
                        ? 'Local-only computation'
                        : result.queued && queuedJob?.state !== 'completed'
                          ? 'Encrypted queue'
                          : 'Guarded request'}
                    </span>
                  </div>
                  <div className="transparency-summary">
                    <div>
                      <span>Fields collected</span>
                      <strong>{result.collectedFields.length}</strong>
                      <small>{result.collectedFields.join(', ')}</small>
                    </div>
                    <div>
                      <span>Fields sent</span>
                      <strong>{result.sentFields.length}</strong>
                      <small>{result.sentFields.join(', ') || 'None'}</small>
                    </div>
                    <div>
                      <span>Transforms</span>
                      <strong>{result.transforms.length}</strong>
                      <small>{result.transforms.join(', ') || 'None'}</small>
                    </div>
                    <div>
                      <span>Body bytes</span>
                      <strong>
                        {result.queued && queuedJob?.state !== 'completed'
                          ? '0 sent'
                          : `${comparison.bytesSent} sent`}
                      </strong>
                      <small>
                        {result.queued && queuedJob?.state !== 'completed'
                          ? `${comparison.bytesSent} queued`
                          : `${comparison.bytesTraditional} traditional`}
                      </small>
                    </div>
                  </div>
                  <p className="bytes-saved">
                    {result.queued && queuedJob?.state !== 'completed'
                      ? 'Estimated payload reduction'
                      : 'Payload reduction'}
                    :{' '}
                    <strong>
                      {comparison.percentReduction}% · {comparison.bytesSaved} bytes
                    </strong>{' '}
                    compared with the local Traditional JSON baseline.
                  </p>
                  <details className="comparison-view">
                    <summary>Compare Traditional JSON with DataShadow JSON</summary>
                    <p className="proof-caption">
                      Traditional JSON is reconstructed from local fields for display only
                      and is never sent or persisted.
                    </p>
                    <div className="comparison-columns">
                      <div>
                        <h4>Traditional JSON · {comparison.bytesTraditional} bytes</h4>
                        <pre>{JSON.stringify(result.traditionalPayload, null, 2)}</pre>
                      </div>
                      <div>
                        <h4>
                          DataShadow JSON · {comparison.bytesSent} bytes
                          {result.queued && queuedJob?.state !== 'completed'
                            ? ' · queued'
                            : ''}
                        </h4>
                        <pre>
                          {comparison.dataShadowJson
                            ? JSON.stringify(
                                JSON.parse(comparison.dataShadowJson),
                                null,
                                2
                              )
                            : 'No request; computed locally.'}
                        </pre>
                      </div>
                    </div>
                  </details>
                </section>
              )}
              <div className="form-actions">
                <button className="secondary-button" type="button" onClick={backToPicker}>
                  ← Choose another tool
                </button>
                <button className="primary-button" type="button" onClick={goBackToEntry}>
                  Run again <span aria-hidden="true">↻</span>
                </button>
              </div>
            </section>
          )}

          {screen === 'audit' && <AuditLogPanel />}

          <footer className="page-footer">
            <span>DATASHADOW WEB</span>
            <span>Built for privacy, not surveillance.</span>
            <span>v1.0 · Synthetic demo</span>
          </footer>
        </section>
      </div>
    </main>
  );
}

function SensitivityBadge({ level }: { readonly level: SensitivityLevel }) {
  return (
    <span
      aria-label={`${level}: ${LEVEL_DETAILS[level]}`}
      className={`sensitivity-badge sensitivity-${level.toLowerCase()}`}
      title={LEVEL_DETAILS[level]}
      tabIndex={0}
    >
      {level}
    </span>
  );
}

function ResultMetric({
  label,
  value,
  helper
}: {
  readonly label: string;
  readonly value: string;
  readonly helper: string;
}) {
  return (
    <div className="result-metric">
      <span>{label}</span>
      <strong>{value}</strong>
      <small>
        <span aria-hidden="true">⌂</span> {helper}
      </small>
    </div>
  );
}
