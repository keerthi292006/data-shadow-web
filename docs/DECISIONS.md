# DataShadow Web — Architectural Decisions & Resolutions (`DECISIONS.md`)

**Status:** Approved  
**Precedence:** Per [AGENTS.md](../AGENTS.md), source-of-truth order is `docs/PRD.pdf`, `docs/TRD.pdf`, then `docs/DECISIONS.md` (`DECISIONS.md` overrides the PDFs where they conflict or leave specifications undefined).

---

## Part A — Resolutions for Prompt Issues (1–8)

### D-01: Field Minimization Target (`<= 30%`) vs. TRD Section 9 (`3/8 = 37.5%`)
- **Conflict:** PRD Section 11 defines `Field minimization = Fields sent / fields collected` with target `<= 30%`. TRD Section 9 (Health Risk Check, UC-1) collects 8 raw fields (`name`, `dob`, `weightKg`, `heightCm`, `bp`, `conditions`, `phone`, `address`) and sends 3 derived fields (`ageBand`, `bmiBand`, `riskBucket`), which is `3 / 8 = 37.5%`. Meanwhile, PRD US-2 and TRD Section 10 explicitly require `/api/v1/plans/recommend` to receive `{ ageBand, bmiBand, riskBucket }`.
- **Options Considered:**
  1. Reduce UC-1 remote payload to 2 fields (e.g., drop `bmiBand` or merge into `riskBucket`) -> breaks US-2 acceptance criteria (`Network log shows only ageBand, bmiBand, riskBucket`) and TRD Section 10 API schema.
  2. Add extra synthetic form inputs to UC-1 just to raise the denominator to 10+ -> artificial inflation if unused, though clinical inputs like `smokingStatus` and `activityLevel` exist in real forms.
  3. Clarify the metric scope in PRD Section 11 without changing US-2 or padding the form.
- **Proposed Decision:**
  - Keep the UC-1 remote payload as `{ ageBand, bmiBand, riskBucket }` (3 fields) to preserve US-2 and TRD Section 10 parity.
  - Clarify PRD Section 11 `Field minimization <= 30%` as the **aggregate suite target across all 5 demo use cases (`UC-1` through `UC-5`)**, while enforcing a **hard per-request raw L3 exposure = 0%** and a **per-request field ratio ceiling `<= 40%`** for small (<10-field) single forms:
    - `UC-1` Health Risk Check: `3 / 8 = 37.5%`
    - `UC-2` Loan Pre-Eligibility: `3 / 10 = 30.0%` (collecting realistic core applicant & financial fields: `name`, `dob`, `pan`, `phone`, `email`, `monthlyIncome`, `existingEmis`, `bankStatementSummary`, `requestedLoanAmount`, `tenureMonths` -> sends `{ incomeBand, dtiBand, eligible }`)
    - `UC-3` Recommendations: `2 / 8 = 25.0%` (or lower depending on history items)
    - `UC-4` Duplicate Identity Check: `1 / 3 = 33.3%` (single blinded/tokenized field from `{ email, phone, aadhaar }` -> sends `{ token }`)
    - `UC-5` BMI / Budget Calculator: `0 / N = 0.0%` (local-only)
    - **Aggregate suite ratio (5 features, 1 request each):** `(3 + 3 + 2 + 1 + 0) / (8 + 10 + 8 + 3 + 4) = 9 / 33 = 27.3% <= 30%`.
  - Transparency panel continues to display exact `fieldsSent / fieldsCollected` per request truthfully.
  - **Baseline consistency rule:** Both `fieldsCollected` and the local Traditional baseline JSON MUST include only non-empty collected fields (never serialize empty `""` optional fields as collected bytes). The `<= 40%` small-form ceiling applies to complete multi-field feature submissions (e.g., 8-field `UC-1` at `3/8 = 37.5%`, 8-field `UC-2` at `3/8 = 37.5%`). When optional fields are left blank (e.g., 6-field partial `UC-1` omitting `phone` and `address`), `3/6 = 50.0%` is reported honestly without padding. Per [AGENTS.md](../AGENTS.md), `D-01` overrides PRD Section 11's `<= 30%` per-request figure for small single-record forms.

---

### D-02: Payload Reduction Target (`>= 80%`) vs. TRD Section 9 Byte Measurements
- **Conflict:** PRD Section 11 targets `Payload reduction = (Traditional bytes - DataShadow bytes) / Traditional bytes >= 80%`. Measuring TRD Section 9's exact compact JSON payloads (UTF-8, no whitespace):
  - **Traditional payload (TRD 9 literal with `"address":"..."`):**
    `{"name":"Asha Rao","dob":"1991-04-12","weightKg":78,"heightCm":168,"bp":"138/88","conditions":["type-2 diabetes"],"phone":"+91 98xxxxxx10","address":"..."}` = **155 bytes**.
  - **Traditional payload (8-field synthetic profile with `"12 MG Road, Bengaluru"`):** = **175 bytes** (or **193 bytes** with `"12 MG Road, Indiranagar, Bengaluru 560038"`).
  - **Traditional payload (6-field partial UC-1 omitting optional `phone` and `address`, no empty `""` ghost keys):** = **116 bytes**.
  - **DataShadow payload (TRD 9 literal):**
    `{"ageBand":"30-39","bmiBand":"25-29.9","riskBucket":"MEDIUM"}` = **61 bytes**.
  - **Actual reduction:**
    - Against 116 bytes (6-field partial): `(116 - 61) / 116 = 47.4%`.
    - Against 155 bytes (8-field literal): `(155 - 61) / 155 = 60.6%` (< 80%).
    - Against 175 bytes (8-field synthetic): `(175 - 61) / 175 = 65.1%` (< 80%).
    - Against 193 bytes (8-field full address): `(193 - 61) / 193 = 68.4%` (< 80%).
    - Against 178 bytes (8-field UC-2 Loan Pre-Eligibility omitting `phone` and `email`, `55` bytes DataShadow): `(178 - 55) / 178 = 69.1%` (< 80%).
    - Reaching `>= 80%` with a 61-byte DataShadow payload requires a Traditional payload `>= 305 bytes`.
- **Proposed Decision:**
  - **Never pad or inflate data** to hit a percentage target, and never include uncollected empty `""` keys in `buildTraditionalPayload`.
  - Keep TRD Section 9's exact 61-byte schema (`{ ageBand, bmiBand, riskBucket }`) and report the true measured byte reduction per request in the Transparency Panel and Comparison View (~60.6%–68.4% on the complete 8-field UC-1 demo; `69.1%` on 8-field UC-2).
  - Clarify PRD Section 11's `>= 80%` target as applying to **aggregate/multi-record payloads and data-rich features** (`UC-2` with bank-statement summary/transaction entries, `UC-3` with browsing history + location trace, and `UC-5` at `100%` reduction since 0 bytes are sent), where traditional payloads exceed ~350–2,000+ bytes and DataShadow payloads remain ~60–150 bytes.
  - For complete single-record short forms (`>= 8` populated fields, `< 300` bytes traditional JSON), set the minimum per-request reduction expectation to `>= 60%` alongside `0` raw L3 bytes transmitted (overriding PRD Section 11's `>= 80%` figure per [AGENTS.md](../AGENTS.md)). Partial submissions omitting optional fields (such as 6-field UC-1 at `47.4%`) report exact unpadded reductions truthfully.

---

### D-03: UC-4 Tokenization (`HMAC` Tenant Key vs. `SEC-8` Server Vault) -> 2HashDH-OPRF Design
- **Conflict:** UC-4 (`Duplicate Identity Check`) requires deterministic keyed tokenization of `{ email, phone, aadhaar }` so the server can check duplicates without learning the raw identifier (`PRD 6.1`, `TRD 8`). However, `TRD 12 (SEC-8)` mandates that the tenant key stays in a server-side managed vault. Giving the browser the HMAC tenant key violates `SEC-8` and enables offline brute-force of low-entropy identifiers (e.g., 10-digit phone numbers); conversely, sending raw identifiers to the server to compute HMAC violates `NFR-1`, `P1`, and `AGENTS.md`.
- **Proposed Decision:** Replace client-side HMAC-with-tenant-key with **2HashDH-OPRF (RFC 9497, NIST P-256 or Ristretto255)**, keeping the tenant secret `k_tenant` strictly inside the server vault:
  1. **Vault Key (`SEC-8`):** Server holds an OPRF scalar secret `k_tenant` in the vault (rotated via versioned `keyId` when needed). It never leaves the server.
  2. **Client Normalization & Blinding (Browser Local Runtime):**
     - Canonicalize input with domain separation: `msg = "uc4:v1:" + type + ":" + canonical(value)` (lowercase trimmed email, E.164 phone, 12-digit Aadhaar).
     - Hash to curve point `P = HashToGroup(msg)`.
     - Sample fresh ephemeral scalar `r <- Z_q^*` (kept only in Worker memory for the single request).
     - Compute blinded point `B = r * P` (33-byte compressed P-256 or 32-byte Ristretto255, base64url-encoded).
     - Send `{ "blindedElement": b64(B), "keyVersion": "v1" }` to `POST /api/v1/identity/blind-eval`. Note: `B` is statistically indistinguishable from a random group element and reveals zero information about `msg`.
  3. **Server Blind Evaluation:**
     - FastAPI validates point encoding (rejects identity/invalid points with HTTP 400/422) and computes `Z = k_tenant * B`.
     - Server returns `{ "evaluatedElement": b64(Z), "keyVersion": "v1" }` without logging or persisting `B` or `Z`.
  4. **Client Unblinding & Finalization:**
     - Browser computes `N = r^{-1} * Z = k_tenant * P`.
     - Browser derives the 64-char hex token: `token = SHA-256("OPRF-FINAL-v1" || msg || N)` (256-bit / `char(64)`).
  5. **Match Check (`POST /api/v1/identity/match`):**
     - Browser sends `{ "token": token }` (accepted under `hmac` alias or `token` in `identity_tokens` `char(64)` column; see schema note below) to `POST /api/v1/identity/match`.
     - Server checks `identity_tokens` in PostgreSQL and returns `{ "match": boolean }` (and optionally registers in demo seed/check mode).
  - **Security & Offline Controls:**
    - **Online brute-force protection:** `POST /api/v1/identity/blind-eval` enforces a stricter per-session rate limit (e.g., `10 req/min` per session) in addition to the global `60 req/min` cap.
    - **Offline behavior:** Because OPRF evaluation and duplicate lookup both require the server's vault key and database, UC-4 cannot produce a minimized token offline. Under offline mode, Decision Engine returns `BLOCKED` (with reason `"Offline: OPRF duplicate identity check requires live server vault evaluation; raw identifiers are never queued"`) rather than storing raw L3 in the offline queue.
    - **Schema alignment:** Rename/alias the PostgreSQL column `identity_tokens.hmac` -> `identity_tokens.token` (`char(64)`) and request field `token` (while supporting `hmac` only if strictly needed for backward-compatible test fixtures, failing `extra="forbid"` on anything undeclared).

---

### D-04: Decision Engine Pseudocode Routing `L3` and `REMOTE_REQUIRED` Unconditionally to `SPLIT`
- **Conflict:** TRD 7.2 pseudocode writes:
  ```
  if feature.class == REMOTE_REQUIRED or maxLvl == L3:
      route = SPLIT
  ```
  This causes three bugs:
  1. `UC-4` (`REMOTE_REQUIRED` + `L3`) is forced to `SPLIT`, contradicting PRD 6.1 (`Remote (tokenized)`).
  2. An `L0`/`L1` `REMOTE_REQUIRED` feature (e.g., TRD 7.1 `Public content search`) is forced to `SPLIT` even though it needs no local computation (`TRD 7.1` specifies `REMOTE`).
  3. A `LOCAL_PREFERRED` feature with `L3` inputs (e.g., a client-capable scoring tool that only needs remote fallback on weak devices) can never choose `LOCAL`, violating `P2 (Local first)` and `TRD 7.1` (`all needed outputs computable locally -> LOCAL`).
- **Proposed Decision:**
  - Retain the canonical `Route` enum `{ LOCAL, REMOTE, SPLIT, QUEUE, BLOCKED }` (with UI sub-label `"Remote (tokenized)"` when `route == REMOTE` and `TOKENIZE_OPRF` is in `transforms`).
  - Route deterministically by feature class and capabilities:
    1. **Consent gate:** If `!policy.consentAllows(feature)` -> resolve via `LOCAL_OR_BLOCK('consent')` (`D-06`).
    2. **`LOCAL_ONLY`:** Always `LOCAL` (never transmits).
    3. **`REMOTE_REQUIRED`:**
       - If `maxLvl <= L1` and `!feature.hasLocalCompute`: `route = REMOTE` (raw L0/L1 or aggregate allowed per Section 6).
       - If `maxLvl >= L2` and `feature.tokenizationOnly` (e.g., `UC-4` using OPRF tokenization with no separate local scoring function): `route = REMOTE` (labeled `"Remote (tokenized)"`) with mandatory `['TOKENIZE_OPRF', 'SUPPRESS']` transforms (and if offline, `BLOCKED` per `D-03`).
       - If `feature.hasLocalCompute` (needs local derivation + remote call): `route = SPLIT`.
    4. **`SPLIT`:** `route = SPLIT` (local derivation + transforms + remote API + local reconstruction).
    5. **`LOCAL_PREFERRED`:**
       - If `device.canRun(feature.modelSizeMB)` and `feature.allOutputsLocalCapable`: `route = LOCAL` (even if `maxLvl == L3`, per `P2`).
       - Else if `!device.canRun(feature.modelSizeMB)`:
         - If `feature.supportsWeakDeviceSplit` and (`maxLvl < L3` or `feature.hasLightweightDeterministicFallback`): `route = SPLIT` with `STRONG` transforms (`D-05`).
         - Else if `maxLvl == L3`: fail closed -> `route = BLOCKED`.
       - Else (needs optional remote enhancement, `maxLvl <= L2`): compute weighted score `s` (`D-06`) -> `LOCAL` if `s >= 0.5` else `REMOTE` (with mandatory `L2` generalization transforms if `REMOTE`).
    6. **Offline check:** If `route in { REMOTE, SPLIT }` and `!net.online`:
       - If `feature.offlineCapable`: `route = LOCAL`.
       - Else if `feature.queueableOffline` (i.e., minimized payload can be produced locally without server OPRF vault): `route = QUEUE`.
       - Else (e.g., `UC-4` OPRF): `route = BLOCKED`.

---

### D-05: Weak-Device `STRONG` Transforms Skipped for `L3` Data (`elif` Bug)
- **Conflict:** In TRD 7.2, `elif not device.canRun(feature.modelSizeMB): route = SPLIT; transforms += STRONG` is placed in an `elif` branch *after* `if ... or maxLvl == L3`. Consequently, weak devices handling `L3` data never receive `STRONG` transforms. Moreover, if a weak device cannot run a heavy local model (`modelSizeMB`) needed to convert raw `L3` into derived features, `SPLIT` must never fall back to sending raw `L3`.
- **Proposed Decision:**
  - Decouple `device.canRun(feature.modelSizeMB)` from `if/elif` branching and evaluate it **orthogonally** whenever `route in { SPLIT, REMOTE }`:
    - If `maxLvl == L3` and `!device.canRun(feature.modelSizeMB)`:
      - Check `feature.hasLightweightDeterministicFallback` (e.g., arithmetic/regex/bucketing in JS Worker without loading an ML model):
        - If `true`: allow `route = SPLIT` and **mandate `STRONG` transforms** (`coarser buckets`, `strictest remoteNeeds subset`, `stronger DP noise ε = 0.5` where DP applies).
        - If `false`: **fail closed** -> `route = BLOCKED` (`reason: "Device lacks capability to derive L3 data locally; raw L3 transmission blocked"`).
    - If `maxLvl < L3` and `!device.canRun(feature.modelSizeMB)`: set `route = SPLIT` (or `REMOTE` if `L0/L1`) and append `STRONG` transforms.
  - Define `STRONG` transform modifier concretely:
    - Generalization uses top-level coarse buckets (e.g. 20-year age brackets `"18-39"`, `"40-59"`, `"60+"` where supported or suppresses optional quasi-identifiers),
    - Optional fields in `remoteNeeds` are suppressed (`SUPPRESS`),
    - DP noise tightens from `ε = 1.0` to `ε = 0.5` (`2x` noise scale).

---

### D-06: Undefined Decision Engine Symbols (`sensitivity()`, `latencyGain`, `costGain`, `battery`, `LOCAL_OR_BLOCK`)
- **Gap:** TRD 7.2 uses `LOCAL_OR_BLOCK('consent')` and `s = 0.5*sensitivity(maxLvl) + 0.2*latencyGain + 0.2*costGain + 0.1*battery` (`LOCAL if s >= 0.5 else REMOTE`) without defining types, ranges, or formulas.
- **Proposed Decision:**
  1. **`LOCAL_OR_BLOCK(reasonKey)`:**
     - Add `BLOCKED` to the `Route` type (`LOCAL | REMOTE | SPLIT | QUEUE | BLOCKED`).
     - If `feature.class == LOCAL_ONLY` or `feature.allOutputsLocalCapable`: return `Decision(route='LOCAL', reason='Consent disabled for remote sharing; executed 100% locally')`.
     - Otherwise: return `Decision(route='BLOCKED', reason='User consent disabled for category: <disabledCategories>')`.
     - Ensures disabled categories are **never** transmitted, even in derived form (`US-7`, `FR-5.3`).
  2. **Normalized Scoring Components (all in `[0.0, 1.0]`):**
     - `sensitivity(maxLvl)`: `L0 -> 0.00`, `L1 -> 0.33`, `L2 -> 0.67`, `L3 -> 1.00`.
     - `latencyGain`: `clamp((estimatedRemoteMs - feature.estimatedLocalMs) / max(estimatedRemoteMs, 1), 0.0, 1.0)` where `estimatedRemoteMs = net.rttMs + feature.estimatedServerMs`. If `net.rttMs` is unknown (e.g., Safari/Firefox missing Network Information API), default `net.rttMs = 120 ms` (neutral mobile/broadband baseline).
     - `costGain`: mapped from manifest field `feature.remoteCostTier`: `'low' -> 0.25`, `'medium' -> 0.50`, `'high' -> 1.00` (default `0.50`).
     - `battery`: from `DeviceContext` (`navigator.getBattery()` when available): if `charging == true`, `1.0`; else `clamp(batteryLevel, 0.0, 1.0)`. If Battery API is unsupported (Firefox/Safari), default `0.70` (fail toward local privacy rather than offloading to server).
  3. **Post-scoring Guard for `L2`:** If `s < 0.5` selects `REMOTE` and `maxLvl == L2`, the Transform Pipeline still mandates `GENERALIZE` + `SUPPRESS` so raw `L2` never leaves the device unbucketed (`TRD 6`).

---

### D-07: Undefined Domain Logic (Health Risk Scoring, Loan/Income/DTI Bands, Eligibility)
- **Gap:** Neither PRD nor TRD specifies the exact scoring formulas, thresholds, enumerated band lists, or server plan/offer matching rules for `UC-1` (Health Risk Check) and `UC-2` (Loan Pre-Eligibility).
- **Proposed Decision:** Standardize deterministic, pure rules shared across client local runtime and server offer/plan catalogs (and mirrored in the local Traditional-parity simulator):

  1. **UC-1 Health Risk Check:**
     - **Inputs:** `name`, `dob` (YYYY-MM-DD), `weightKg`, `heightCm`, `bp` (`systolic/diastolic`), `conditions` (selected from `["type-2 diabetes", "hypertension", "asthma", "heart-disease", "high-cholesterol"]`), `phone`, `address`.
     - **Age & `ageBand`:** `age = fullYears(dob, today)`. Enum: `["18-29", "30-39", "40-49", "50-59", "60+"]` (ages `< 18` blocked/validation-rejected for adult demo or mapped only if allowed; reject `< 18` at input validation for adult plans).
     - **BMI & `bmiBand`:** `bmi = round(weightKg / ((heightCm / 100) ** 2), 1)`. Enum (matching TRD 9):
       - `"<18.5"` (`bmi < 18.5`)
       - `"18.5-24.9"` (`18.5 <= bmi < 25.0`)
       - `"25-29.9"` (`25.0 <= bmi < 30.0`)
       - `"30+"` (`bmi >= 30.0`)
     - **Normalized Risk Score (`0.00` to `1.00`, sum clamped to `1.00`):**
       - *Age weight:* `18-29: 0.05`, `30-39: 0.10`, `40-49: 0.18`, `50-59: 0.25`, `60+: 0.30`
       - *BMI weight:* `18.5-24.9: 0.00`, `<18.5: 0.08`, `25-29.9: 0.15`, `30+: 0.25`
       - *BP weight:* Normal (`sys < 120 && dia < 80`): `0.00`; Elevated (`120-129 && dia < 80`): `0.08`; Stage 1 (`130-139 || 80-89`): `0.17`; Stage 2 (`sys >= 140 || dia >= 90`): `0.28`
       - *Conditions weight:* `0` conditions: `0.00`; `1` condition (non-cardiac): `0.20`; `2+` conditions or `"heart-disease"`: `0.30`
       - *Check against TRD 9 worked example (Asha Rao: age 35, BMI 27.6, BP 138/88, `["type-2 diabetes"]`):* `0.10 + 0.15 + 0.17 + 0.20 = 0.62` (exact match!).
     - **`riskBucket` Enum:**
       - `"LOW"`: `riskScore < 0.35`
       - `"MEDIUM"`: `0.35 <= riskScore < 0.70` (`0.62 -> "MEDIUM"`, exact match!)
       - `"HIGH"`: `riskScore >= 0.70`
     - **Server Plan Mapping (`POST /api/v1/plans/recommend`):** Deterministic lookup over `(ageBand, bmiBand, riskBucket)` -> `{ planId, content[] }`, where `("30-39", "25-29.9", "MEDIUM")` returns `{ "planId": "PLN-204", "content": ["diet-medium", "walk-30"] }`.

  2. **UC-2 Loan Pre-Eligibility:**
     - **Inputs:** `name`, `dob`, `pan`, `phone`, `email`, `monthlyIncome` (INR), `existingEmis` (INR/month), `bankStatementSummary` (avg monthly balance / net monthly surplus, INR), `requestedLoanAmount` (INR), `tenureMonths` (integer).
     - **`incomeBand` Enum (monthly net income, INR):**
       - `"<25K"` (`< 25,000`)
       - `"25K-50K"` (`25,000 – 49,999`)
       - `"50K-1L"` (`50,000 – 99,999`)
       - `"1L-2L"` (`100,000 – 199,999`)
       - `"2L+"` (`>= 200,000`)
     - **DTI & `dtiBand` Enum (`dti = existingEmis / monthlyIncome`, or `1.0` if `monthlyIncome <= 0`):**
       - `"LOW"` (`dti < 0.20`)
       - `"MODERATE"` (`0.20 <= dti < 0.35`)
       - `"ELEVATED"` (`0.35 <= dti < 0.50`)
       - `"HIGH"` (`dti >= 0.50`)
     - **Local Eligibility Rule (`eligible: boolean`):**
       - `panValid == true` (format `[A-Z]{5}[0-9]{4}[A-Z]` verified locally; PAN never sent)
       - `age >= 21 && age <= 65` (derived locally from `dob`)
       - `monthlyIncome >= 25000`
       - `dti < 0.50`
       - Indicative EMI affordability (at baseline 12% p.a. over `tenureMonths`): `(existingEmis + indicativeEmi) <= 0.55 * monthlyIncome` and `bankStatementSummary >= indicativeEmi` (if bank summary provided).
     - **Server Offer Matching (`POST /api/v1/loans/offers`):** Accepts `{ incomeBand, dtiBand, eligible }`. If `eligible == false`, returns `{ offerIds: [], terms: [] }`. Otherwise returns matching deterministic offers from the server catalog based on `incomeBand` and `dtiBand` (e.g., tier-based APR and max multiplier), which the client combines with exact local `dti` and `maxAffordableEmi`.

---

### D-08: `k >= 10` per Bucket Population Check (MVP Approach)
- **Gap:** TRD Section 8 specifies `Bucketing, k >= 10 per bucket`, but the browser only sees one user's data and MVP uses synthetic data only (no production user table).
- **Proposed Decision:** Enforce `k >= 10` via **two complementary MVP mechanisms**:
  1. **Build/Policy-Time Verification over Seeded Synthetic Reference Population (`N = 1,000`):**
     - Maintain a deterministic seeded synthetic dataset (`N = 1,000` profiles) covering realistic distributions for UC-1 (`ageBand`, `bmiBand`, `riskBucket`), UC-2 (`incomeBand`, `dtiBand`, `eligible`), and UC-3 (`region`).
     - A CI/unit test verifies that every declared single-attribute bucket and allowed multi-attribute combination in `policy.json` has `count >= 10` in the reference population (and any sparse cell is marked in `policy.json`'s `sparseBuckets` / coarsening map).
  2. **Runtime Policy-Driven Coarsening Fallback (Offline-Safe):**
     - `policy.json` (signed ECDSA P-256, cached locally) ships the pre-computed `bucketHierarchy` and `minK = 10` metadata (never individual records).
     - If a derived combination maps to a bucket flagged `< 10` (e.g., rare outlier combination), the Transform Pipeline automatically **coarsens** the quasi-identifier to its parent tier (e.g., `ageBand` `"60+"` + `"<18.5"` -> coarsen `ageBand` to `"50+"` or suppress `ageBand`) before Payload Guard inspection.
  - Dynamic live-population k-anonymity recomputation on `feature_requests` aggregate counts is deferred to Phase 2/3.

---

## Part B — Additional Conflicts, Gaps & Ambiguities Resolved

### D-09: Cross-Stack Schema Parity & Tech Stack Disambiguation
- **Gap:** TRD Section 4 lists `Python FastAPI or Node.js Fastify` and `Zod (client) / JSON Schema or Pydantic (server)`. `AGENTS.md` fixes `FastAPI` + `Pydantic (extra="forbid")` + `Zod`. Without a shared validation check, client TypeScript types, `manifest.json`, and Python Pydantic models can drift.
- **Proposed Decision:**
  - Use **Python FastAPI + Pydantic v2 (`extra="forbid"`)** on the server and **TypeScript (strict) + Zod** on the client.
  - Maintain canonical enum/schema definitions (`manifests/features.json` + shared JSON Schema specs) and add an automated contract test in CI verifying Pydantic's `model_json_schema()` matches Zod's accepted enums and `manifest.json` `remoteNeeds` keys identically.

### D-10: On-Device ML / NER & WASM Strategy (PRD Open Question Q2)
- **Gap:** PRD 14.3 Q2 asks whether an on-device LLM is required or rule + small ML models suffice; TRD 4 mentions both TensorFlow.js and ONNX Runtime Web plus Rust WASM; TRD 13 requires `< 3 s` first load on 4G and `< 50 ms` classification.
- **Proposed Decision:**
  - **No on-device LLM.** Use Layer 1 (schema tags) + Layer 2 (compiled regex + Verhoeff/Luhn checksums) in TypeScript/Web Worker for `< 10 ms` baseline classification (`FR-1.1`, `FR-1.2`).
  - **Model evaluation outcome:** No candidate evaluated meets all required constraints. The TinyBERT English NER ONNX candidate's smallest listed quantization is 14.5 MB and its model metadata does not declare a license; the medical NER ONNX candidate's smallest listed quantization is 222.8 MB and its model metadata does not declare a license. The MIT-licensed English BERT NER quantization is 108.9 MB and does not cover medical entities. The reviewed Hugging Face model metadata exposes commit/file hashes but no publisher signature. Therefore no model or ONNX Runtime package is shipped.
  - **MVP fallback:** Use bundled, deterministic rules and small dictionaries for names, address indicators, and common medical terms, dispatched through the existing local Web Worker and available synchronously to the payload guard. The fallback runs offline and has no remotely loaded dictionary/model to verify. It is not a statistical NER model; measured synthetic-set precision and recall are reported with the tests and must not be interpreted as real-world accuracy. Unknown text remains at least `L2`; schema tags, Layer 2 patterns, and the outbound guard continue to fail closed.
  - Run numeric/DP/local scoring in Web Workers (with a small WASM module where beneficial, e.g., Rust/WASM or compiled TS Worker, ensuring `< 500 ms` local compute and 0 main-thread frames `> 100 ms`).

### D-11: Non-Extractable WebCrypto Key Persistence Across Reloads (`SEC-4`)
- **Gap:** `AGENTS.md` and `SEC-4` require raw local data to be AES-GCM encrypted with **non-extractable** keys, yet TRD 4 mentions `PBKDF2` while PRD 3.3 states the demo uses anonymous sessions with no login/passphrase.
- **Proposed Decision:**
  - On first launch, generate an `AES-GCM` 256-bit `CryptoKey` with `extractable: false` via `window.crypto.subtle.generateKey(...)` and persist the opaque `CryptoKey` handle inside a dedicated `keystore` object store in IndexedDB using structured cloning (supported across Chrome, Edge, Firefox, Safari).
  - Encrypt every record in Dexie (`profile`, and sensitive context references) with a fresh 96-bit random IV per write. Key bytes can never be exported (`exportKey` throws `InvalidAccessError`).
  - Provide a "Clear Local Vault" control in the Audit/Settings UI that deletes the IndexedDB stores and regenerates the key.

### D-12: Cross-Browser Offline Queue Sync (`FR-6.2`, `NFR-6`) & Deferred Reconstruction
- **Gap:** TRD 5.7 relies on the Web Background Sync API (`SyncManager`), which is unsupported in Firefox and Safari (`NFR-6`). Additionally, TRD does not specify how queued jobs reconstruct results upon later sync.
- **Proposed Decision:**
  - Store minimized queued payloads in encrypted IndexedDB (`queue` store) with `{ jobId, idempotencyKey, featureId, endpoint, minimizedPayload, localContextRef, attempts, nextRetryAt, expiresAt (24h), status }`.
  - Use **dual sync triggers**:
    1. Workbox `BackgroundSyncPlugin` (`sync` event) in Chromium browsers.
    2. App-level `window.addEventListener('online', ...)` + visibility-change + exponential-backoff timer (`max 5 tries, 24 h TTL`) for Firefox/Safari and active tabs.
  - When a queued job succeeds later, merge the server response with `localContextRef` via the Reconstruction engine (`FR-7.1`), mark the job `synced`, and update its `AuditRecord` entry.

### D-13: Signed Policy & Manifest Verification (`SEC-3`, `TRD 5.2`) & Offline Startup
- **Gap:** TRD 5.2 mentions `manifest.json (signed)` and TRD 12 `SEC-3` requires `ECDSA P-256` signature verification for policy and model files before use, without specifying key distribution or offline startup behavior.
- **Implemented MVP behavior:**
  - Pin the `ECDSA P-256` public point in the client build through `VITE_POLICY_SIGNING_PUBLIC_KEY`; production server signing keys must be configured and matched.
  - Fetch `GET /api/v1/policy` online, verify its P-256 signature in WebCrypto, and verify that the signed policy contains the SHA-256 digest of the local feature manifest before caching or enabling remote requests.
  - Cache only the verified policy proof for up to 24 hours. Offline remote requests require a previously verified cached proof; if none exists, remote requests fail closed. Local-only features remain available.
  - The Service Worker re-verifies the proof before forwarding queued POST requests. The browser E2E suite runs against Vite development mode, where Service Worker registration is disabled, so this Service Worker verification path is not yet browser-verified.
- **Deferred / not implemented:**
  - `features.json` is digest-bound by the signed policy, not independently signed. There is no build-time signed policy bundle or model endpoint, and no model files are shipped; model signature verification is therefore not exercised.
  - A first offline visit has no cached proof and cannot use remote features. Offline local-only features still work.
  - `FR-7.5` (`Could`): Admin UI to edit and re-sign policies remains out of MVP scope.

### D-14: Differential Privacy Epsilon & Privacy Budget + Compliance Priority (PRD Q1 & Q3)
- **Gap:** PRD 14.3 leaves Q1 (which regulation first) and Q3 (acceptable DP epsilon) open, while TRD 8 sets `ε = 1.0` Laplace noise without specifying a per-session privacy budget cap.
- **Proposed Decision:**
  - **Q1 (Regulations):** Map MVP audit/compliance metadata primarily to **DPDP Act 2023 (India)** (aligned with Indian L3 identifiers: PAN, Aadhaar, +91 phone, IFSC) and **GDPR** (data minimization / purpose limitation). Defer HIPAA report templates to Phase 3.
  - **Q3 (DP Parameters for UC-3):** Use bounded Laplace mechanism with **`ε = 1.0`** (tightened to `ε = 0.5` under `STRONG` transforms per `D-05`) over an L1-normalized `[0, 1]` interest vector (sensitivity `Δf <= 2` or per-coordinate `[0,1]` bounded `Δf = 1` with vector size `d` clearly accounted; specifically scale Laplace noise `b = Δf / ε` per coordinate with post-noise clamping to `[0, 1]`).
  - **Privacy Budget Cap:** Track cumulative `ε` spent per session (`ε_max = 5.0` per session); if exceeded, reuse the cached noisy vector or require resetting/local-only re-ranking to prevent averaging attacks.

### D-15: Three-Layer Payload Guard Enforcement & Local-Only Comparison View (`FR-5.2`, `FR-7.3`)
- **Gap:** Calling a "traditional" API endpoint for `FR-7.3` (Traditional vs DataShadow Comparison View) would violate `AGENTS.md` ("Raw L3 data never appears in network traffic"). Also, wrapping only a custom `fetch` helper leaves accidental direct `fetch()`/`XHR`/`sendBeacon` calls unguarded.
- **Proposed Decision:**
  - **Three-Layer Client Guard:**
    1. **Static lint rule:** ESLint `no-restricted-globals` / `no-restricted-syntax` blocking `fetch`, `XMLHttpRequest`, `navigator.sendBeacon`, and `WebSocket` outside `client/src/guard/`.
    2. **Main-thread guard:** `guardedFetch()` in `src/guard/` plus runtime `globalThis.fetch` interception failing closed on any undeclared URL/field or L3 pattern match.
    3. **Service Worker guard:** Service Worker `fetch` event handler runs the exact same shared Payload Guard check (allow-list + classifier re-scan) on every outgoing POST/PUT/PATCH body before network dispatch.
  - **Local-Only Traditional Simulation (`FR-7.3`):** Construct the "Traditional payload JSON" and compute the "Traditional baseline result" strictly in-memory inside the browser/Web Worker for Comparison View rendering and Playwright parity assertions. It is **never** sent over the network.

  - **Documented residual bypass boundaries:** Browser DevTools, already-installed
    extensions, compromised third-party browser processes, and OS-level packet
    capture cannot be controlled by application code. DataShadow mitigates
    application-level bypasses with static ESLint restrictions, the main-thread
    runtime interception, and the Service Worker guard. Raw L3 payloads are never
    sent by application code; a compromised browser or executable outside this
    repository is outside the trust boundary.

### D-16: Anonymous Session Lifecycle, Rate Limiting, Log Scrubbing & 30-Day TTL
- **Gap:** TRD 10.1 specifies `60 req/min per session`, TRD 11.1 specifies `sessions (uuid)` and `feature_requests` `TTL 30 days`, and `SEC-5` requires server log scrubbing.
- **Proposed Decision:**
  - Client obtains an anonymous `session_id` (UUIDv4) from `POST /api/v1/sessions` on first online action (or sends a client-generated UUIDv4 validated/registered idempotently, stored in encrypted IndexedDB — zero PII).
  - FastAPI middleware enforces `60 req/min per session_id` (returning `429`), plus `10 req/min` on `/api/v1/identity/blind-eval`.
  - FastAPI `app/scrubber/` installs a custom Python `logging.Filter` + formatter stripping/redacting any L3 regex/checksum match on all log records, and disables INFO-level request body logging (`SEC-5`).
  - `feature_requests` stores `expires_at = created_at + INTERVAL '30 days'` with an index and periodic cleanup task/endpoint helper.

### D-17: MVP Scope Alignment & Directory Root (`client/`, `server/`, `tests/`)
- **Conflict/Ambiguity:** PRD Section 12 lists `UC-3` and `UC-4` in Phase 2 and `Comparison View` in Phase 1 (even though `FR-7.3` is `Should`). TRD Section 17 diagrams a nested `datashadow/` wrapper directory, whereas `AGENTS.md` specifies `client/`, `server/`, `tests/` at the repository root.
- **Proposed Decision:**
  - Place `client/`, `server/`, and `tests/` directly under the repository root (`c:\Users\keert\Desktop\data shadow\`), following all internal subdirectories of TRD Section 17 (`src/classifier/`, `src/registry/`, `src/engine/`, `src/runtime/`, `src/transforms/`, `src/guard/`, `src/offline/`, `src/reconstruct/`, `src/ui/`, and `server/app/...`).
  - Include all **Must** and **Should** requirements (`FR-1.1` through `FR-7.4`) and all 5 demo use cases (`UC-1` through `UC-5`) in the implementation plan (`docs/PLAN.md`), implementing core engine + `UC-1`/`UC-2`/`UC-5` first and adding `UC-3` (DP) + `UC-4` (OPRF) purely via manifest entries + local feature functions (zero engine changes, proving `NFR-9` / `US-5`). Keep `FR-7.5` (`Could`: admin policy editor UI) out of MVP scope.
