# DataShadow Web — Implementation Plan (`PLAN.md`)

**Status:** Approved — Step 0 complete; ready for Step 1  
**Scope:** Covers every **Must** and **Should** functional requirement (`FR-1.1` through `FR-7.4`), all non-functional and security requirements (`NFR-1`..`NFR-9`, `SEC-1`..`SEC-8`), all user stories (`US-1`..`US-7`), and all 5 demo use cases (`UC-1`..`UC-5`).  
**Exclusions:** `FR-7.5` (*Could* — Admin-editable signed policy UI) and Phase 3 items (federated/split learning, native mobile, reusable external SDK) are out of MVP scope per `D-17`.

---

## 1. Implementation Steps

### Step 0 — Project Scaffolding, Tooling & Privacy Guardrails `[DONE]`
- Initialized repository structure directly at root (`client/`, `server/`, `tests/`) matching `AGENTS.md` and TRD Section 17 (`src/classifier`, `src/registry`, `src/engine`, `src/runtime`, `src/transforms`, `src/guard`, `src/offline`, `src/reconstruct`, `src/ui`; `server/app/{routes,validators,services,scrubber}`, `server/policy/policy.json`, `server/manifests/features.json`; `tests/{unit,privacy-leak,offline,parity,security}`).
- Configured `client/`: React 18, TypeScript (`strict: true`), Vite (with `/api` and `/health` dev proxy), Tailwind CSS v4, Zod, Dexie, Workbox packages, Vitest, Prettier, and ESLint rules banning raw `fetch`, `XMLHttpRequest`, `navigator.sendBeacon`, `WebSocket`, `EventSource`, `eval`, `new Function`, `dangerouslySetInnerHTML`, and external CDN/tracker URLs outside `src/guard/` (`SEC-6`).
- Configured `server/`: Python, FastAPI, Pydantic v2, SQLAlchemy/psycopg, `cryptography`, Ruff, Pytest, `server/Dockerfile`, and `GET /health` (`/healthz` alias).
- Added monorepo [package.json](file:///c:/Users/keert/Desktop/data%20shadow/package.json) scripts (`lint`, `format`, `format:check`, `typecheck`, `build`, `test`), `docker-compose.yml` (FastAPI + `postgres:16-alpine`), `.env.example`, and `.github/workflows/ci.yml`.
- **Verified locally:** `npm run lint`, `npm run format:check`, `npm run typecheck`, `vite build`, `vitest run` (6 passed), `pytest` (2 passed), and live startup probe (`uvicorn` `:8000/health -> 200`, `vite` `:5173/ -> 200`, `:5173/health` proxy `-> 200`).
- **Remaining / deferred to later steps:** `docker compose up` (no local Docker CLI), `tests/` Playwright `npm install` + `mitmproxy` + OWASP ZAP + Lighthouse tooling (Steps 7 & 9), `onnxruntime-web` / WASM runtime packages (Steps 2 & 4), and Cloud Run / Azure / CDN deploy config (Step 9).

### Step 1 — Feature Manifests, Signed Policy, Synthetic Population & Schema Contracts
- Define `manifests/features.json` schema and build-time JSON Schema / Zod validator (`FR-2.1`) declaring all 5 demo features (`UC-1`..`UC-5`) with `class`, `inputs`, `localFunction`, `remoteEndpoint`, `remoteNeeds`, `modelSizeMB`, `offlineCapable`, `queueableOffline`, `supportsWeakDeviceSplit`, `remoteCostTier`.
- Implement `ECDSA P-256` signing script (dev/build tool) and WebCrypto verification utility (`SEC-3`, `D-13`) for `policy.json`, `features.json`, and model manifests, failing closed on invalid signatures.
- Generate seeded synthetic test set and `N = 1,000` synthetic reference population (`D-08`) plus static `k >= 10` bucket verification script/test (`D-08`) and bucket coarsening hierarchy in `policy.json`.
- Add cross-stack contract test ensuring client Zod schemas, `features.json` `remoteNeeds`, and server Pydantic models (`extra="forbid"`) stay 100% synchronized (`D-09`).
- **Verification:** Vitest + Pytest confirm build-time manifest validation rejects malformed manifests, ECDSA verification rejects tampered policy JSON, and all `policy.json` buckets satisfy `k >= 10` on the `N = 1,000` synthetic population.

### Step 2 — Encrypted Local Storage & Sensitive-Data Classifier
- Implement non-extractable `AES-GCM-256` WebCrypto keystore persisted via IndexedDB structured cloning and Dexie encrypted stores (`profile`, `queue`, `audit`, `models`) with fresh 96-bit IV per write (`SEC-4`, `D-11`).
- Implement Sensitive-Data Classifier (`src/classifier/`) in TypeScript + Web Worker (`FR-1.1`..`FR-1.4`, `NFR-3`):
  - Layer 1: Developer schema tags (`FR-1.1`).
  - Layer 2: Compiled regex + checksums: PAN `[A-Z]{5}[0-9]{4}[A-Z]`, Aadhaar (12 digits + Verhoeff), Payment Card (Luhn), Email, Phone (`+91`), IFSC (`FR-1.2`).
  - Layer 3: On-device name/address/medical-term rules and dictionaries; model loading is deferred because evaluated ONNX candidates exceed `< 5 MB`, lack a declared license, or lack a publisher signature (`FR-1.3`, `D-10`).
  - Combination & fail-closed rule: highest level wins, unknown defaults to `L2`, `confidence < 0.7` promoted one level (`FR-1.4`).
- **Verification:** Unit & benchmark tests in Vitest verify `>= 95%` precision on synthetic L3 test suite, Verhoeff/Luhn edge cases, NER flagging on free-text notes (names/addresses/medical terms), and classification latency `< 50 ms` per form (`NFR-3`).

### Step 3 — Execution Decision Engine & Per-Category Consent Policy
- Implement pure Execution Decision Engine (`src/engine/`, `< 20 ms`, zero I/O) implementing `D-04`, `D-05`, `D-06`:
  - `Route`: `LOCAL | REMOTE | SPLIT | QUEUE | BLOCKED`.
  - Per-category user consent gate (`FR-5.3`, `US-7`) resolving via `LOCAL_OR_BLOCK` (`D-06`).
  - `LOCAL_ONLY`, `REMOTE_REQUIRED` (handling `UC-4` `"Remote (tokenized)"` and `L0/L1` `REMOTE`), `SPLIT`, and `LOCAL_PREFERRED` routing.
  - Orthogonal weak-device check (`!device.canRun(modelSizeMB)`) adding `STRONG` transforms or failing closed to `BLOCKED` for un-derivable `L3` (`D-05`).
  - Normalized weighted scoring (`sensitivity`, `latencyGain`, `costGain`, `battery`) (`D-06`) and offline fallback/queue check.
  - Mandatory human-readable `reason` on every `Decision` (`FR-3.2`, `NFR-8`).
- **Verification:** Comprehensive Vitest suite covering every branch of the Decision Matrix, uncertain/fail-closed inputs (`FR-3.3`), weak-device + L3 combinations (`D-05`), consent toggles (`FR-5.3`), and `< 20 ms` execution timing (`FR-3.1`).

### Step 4 — Local Compute Runtime, Transform Pipeline & Demo Feature Functions
- Implement Web Worker pool (`navigator.hardwareConcurrency - 1`, 2s timeout + engine re-plan on failure) and local runtime dispatcher (`src/runtime/`, `FR-4.1`, `NFR-4`).
- Implement ordered Transform Pipeline (`src/transforms/`, `FR-5.1`):
  1. `derive` (feature-declared pure local functions)
  2. `generalize` (bucket lookup + `k >= 10` coarsening + `STRONG` modifier per `D-05`, `D-08`)
  3. `tokenize` (2HashDH-OPRF RFC 9497 client blind/unblind per `D-03`)
  4. `dp` (Laplace noise `ε = 1.0`, `ε = 0.5` on `STRONG`, per-session privacy budget cap `D-14`)
  5. `encrypt` (client AES-GCM field encryption for user-held notes blobs)
  6. `suppress` (allow-list filtering strictly to `manifest.remoteNeeds`)
- Implement pure local functions for all 5 demo use cases (`UC-1` Health Risk Check per `D-07`, `UC-2` Loan Pre-Eligibility per `D-07`, `UC-3` Interest Vector + DP, `UC-4` Canonicalizer + OPRF input prep, `UC-5` BMI/Budget Calculator) registered purely via `features.json` (`NFR-9`).
- **Verification:** Vitest unit tests verify every transform, `STRONG` coarsening, `k >= 10` fallback, DP noise bounds & budget cap, OPRF blind/unblind round-trip, `remoteNeeds` strict allow-list stripping, Asha Rao `UC-1` exact numbers (`age=35, bmi=27.6, risk=0.62 -> MEDIUM`, `D-07`), `UC-2` eligibility logic, and `< 500 ms` compute time (`NFR-4`).

### Step 5 — Payload Guard, Client Reconstruction, Comparison Simulator & Audit Log
- Implement `src/guard/` (`FR-5.2`, `D-15`): `guardedFetch` + `globalThis.fetch` interception re-running the Sensitive-Data Classifier on serialized bodies and checking `manifest.remoteNeeds` + allowed endpoints; blocks raw L3 or undeclared fields and records guard-block audit events.
- Implement `src/reconstruct/` (`FR-7.1`..`FR-7.4`):
  - Result merger joining server opaque IDs/bands with local encrypted raw values (`FR-7.1`).
  - `AuditRecord` persistence in encrypted Dexie `audit` store + JSON/CSV exporter (`FR-7.4`, `US-6`).
  - Transparency calculator (`fieldsCollected`, `fieldsSent`, `transforms`, `bytesTraditional`, `bytesSent`, `% reduction`) (`FR-7.2`, `US-3`).
  - Local-only Traditional baseline simulator (`D-15`) producing Traditional JSON and Traditional result strictly in-memory for Comparison View (`FR-7.3`) without any network call.
- **Verification:** Vitest tests inject canary L3 strings (PAN, Aadhaar, DOB, salary, phone) and undeclared keys into outgoing payloads and verify Payload Guard blocks 100% in `< 10 ms` (TRD 13); verify audit JSON/CSV export completeness and Traditional vs DataShadow parity in memory.

### Step 6 — FastAPI Backend, PostgreSQL Data Model, OPRF Vault & Log Scrubber
- Implement PostgreSQL schema (`sessions`, `feature_requests` with 30-day `expires_at`, `identity_tokens` `char(64)`, `encrypted_blobs`) and seed synthetic catalog data for plans (`PLN-204`, etc.), loan offers, and recommendation items (`D-07`).
- Implement `app/scrubber/` log filter/formatter redacting any L3 regex/checksum match and suppressing INFO request-body logs (`SEC-5`, `D-16`).
- Implement `app/validators/` with Pydantic `extra="forbid"`, strict enumerated band/range validation (`SEC-7`), and server-side L3 PII detector returning `HTTP 422` (`FR-4.2`).
- Implement `app/routes/` + `app/services/`:
  - `POST /api/v1/sessions` (anonymous session creation, `60 req/min` rate limiter -> `429`)
  - `POST /api/v1/plans/recommend` (`UC-1`)
  - `POST /api/v1/loans/offers` (`UC-2`)
  - `POST /api/v1/recs` (`UC-3`)
  - `POST /api/v1/identity/blind-eval` (vault OPRF key `k_tenant` evaluation, `10 req/min` strict rate limit, `SEC-8`, `D-03`) & `POST /api/v1/identity/match` (`UC-4`)
  - `GET /api/v1/policy` (signed `policy.json`, `SEC-3`) & `GET /api/v1/models/{id}` (signed cached model)
  - `Idempotency-Key` deduplication for queued replays (`TRD 10.1`) and TTL cleanup task (`D-16`).
- **Verification:** Pytest suite tests every endpoint, HTTP `422` rejection on raw PII & undeclared fields, HTTP `429` rate limit, OPRF end-to-end vector match/no-match without raw PII, `Idempotency-Key` replay safety, and log scrubber assertions (0 raw L3 in captured server logs).

### Step 7 — Installable PWA, Service Worker Guard & Offline Sync
- Configure Workbox Service Worker (`src/offline/`) caching app shell and signed `policy.json` / `features.json` in Cache Storage (`FR-6.1`, `NFR-5`). The NER fallback is bundled with the app and runs offline; no model is downloaded.
- Bundle shared Payload Guard verification inside the Service Worker `fetch` event handler as third-layer network defense (`FR-5.2`, `D-15`).
- Implement encrypted IndexedDB Offline Queue with exponential backoff (`max 5 tries, 24 h TTL`), `Idempotency-Key`, Chromium `BackgroundSyncPlugin`, and Firefox/Safari `online`/visibility sync fallback (`FR-6.2`, `D-12`), triggering client reconstruction & audit record update upon sync.
- Implement reactive connectivity monitor firing offline/degraded-mode state within `< 2 s` (`FR-6.3`).
- **Verification:** Install `tests/` Playwright dependencies (`npm --prefix tests install`) and verify via Vitest + Playwright offline tests that local-only (`UC-5`) and local-capable features work in airplane mode, remote minimized jobs queue and auto-complete on reconnect with no duplicates, `UC-4` fails closed offline (`D-03`), and degraded-mode banner appears `< 2 s` after going offline.

### Step 8 — React UI Screens, Security Headers (CSP/SRI) & Accessibility
- Implement all 7 screens from PRD Section 10 in `client/src/ui/`:
  1. Home / Feature Picker (5 feature cards, connectivity indicator, privacy score)
  2. Data Entry Form (live L0–L3 badges `< 50 ms`, tooltips explaining levels, per-category consent toggles `FR-5.3`, `US-1`, `US-7`)
  3. Decision Panel (`LOCAL / SPLIT / REMOTE / QUEUE / BLOCKED` chip, `"Remote (tokenized)"` badge, reason text, device/network context `FR-2.2`, `FR-3.2`)
  4. Result Screen (reconstructed personalized output with `"Computed on your device"` markers `FR-7.1`)
  5. Transparency Panel (collected vs sent table, transforms, exact bytes saved `FR-7.2`, `US-3`)
  6. Comparison View (Traditional JSON vs DataShadow JSON, `%` reduction, parity badge `FR-7.3`)
  7. Audit Log (filterable list, JSON/CSV export `FR-7.4`, clear vault data)
  - Plus Connectivity / Degraded-mode Banner (`FR-6.3`).
- Enforce strict CSP (`script-src 'self' 'wasm-unsafe-eval'`, no inline scripts, no external origins), SRI on scripts/models (`SEC-2`), TLS 1.3 / HSTS headers in server/reverse-proxy config (`SEC-1`), and WCAG 2.1 AA keyboard navigation, contrast, and ARIA labels (`NFR-7`).
- Add a new test/sample feature via manifest + local function only (or verify `UC-5` / `UC-3` addition) to prove `NFR-9` / `US-5` (zero engine code changes).
- **Verification:** Component tests (Vitest + Testing Library), CSP header validation, axe-core accessibility check (`NFR-7`), and manifest-only feature addition check (`NFR-9`).

### Step 9 — Full End-to-End Verification, Privacy-Leak Proxy Gate, Deployment & Security Audit
- Install/verify `mitmproxy`, OWASP ZAP, and Lighthouse tooling; add deployment targets (Cloud Run / Azure App Service / static CDN headers config per TRD Section 16).
- Execute complete verification matrix from TRD Section 15:
  - **Unit coverage:** Vitest & Pytest `>= 90%` coverage on `classifier`, `engine`, `transforms`, `guard`, `validators`, `scrubber`.
  - **Privacy leak (`tests/privacy-leak`):** Run Playwright flows through `mitmproxy` using seeded canary L3 values across `UC-1`..`UC-5`; assert **0 canary hits** in all HTTP traffic and server logs/DB (`NFR-1`).
  - **Parity (`tests/parity`):** Playwright E2E verifies 100% functional parity between Traditional baseline and DataShadow reconstructed output across `UC-1`..`UC-5` (`FR-7.1`).
  - **Offline (`tests/offline`):** Playwright offline mode verifies local execution, `< 2 s` banner, queued minimized sync on reconnect (`FR-6.1`..`FR-6.3`).
  - **Cross-browser (`NFR-6`):** Playwright smoke tests across Chromium, Firefox, WebKit (Safari engine) + responsive mobile viewport.
  - **Security & Performance:** OWASP ZAP baseline scan (`0` high findings, `NFR-2`), Lighthouse PWA & performance audit (`< 3 s` 4G first load, `0` frames `> 100 ms` during local compute, `FR-4.1`, `TRD 13`).

---

## 2. Requirement-to-Step Traceability Matrix

### Functional Requirements (Every Must & Should)

| ID | Priority | Summary | Step(s) |
| --- | --- | --- | --- |
| `FR-1.1` | Must | Detect sensitive fields via developer schema tags | Step 2 |
| `FR-1.2` | Must | Detect sensitive values via regex + checksums (`>= 95%` precision) | Step 2 |
| `FR-1.3` | Should | Detect PII in free text via on-device rules and dictionaries; model deferred per D-10 | Step 2 |
| `FR-1.4` | Must | Assign L0–L3; highest wins; unknown -> L2; `< 0.7` conf promoted | Step 2 |
| `FR-2.1` | Must | Feature manifest validated at build time | Step 1 |
| `FR-2.2` | Must | Classify features (`LOCAL_ONLY`, `LOCAL_PREFERRED`, `SPLIT`, `REMOTE_REQUIRED`); visible in UI | Step 1, Step 3, Step 8 |
| `FR-3.1` | Must | Automatic decision (`LOCAL`/`REMOTE`/`SPLIT`/`QUEUE`/`BLOCKED`) in `< 20 ms` | Step 3 |
| `FR-3.2` | Must | Human-readable reason in UI and audit log | Step 3, Step 5, Step 8 |
| `FR-3.3` | Must | Fail closed on uncertainty (unit-tested) | Step 3 |
| `FR-4.1` | Must | Run local compute in Web Workers / WASM (`no frame > 100 ms`) | Step 4, Step 9 |
| `FR-4.2` | Must | Remote APIs accept only minimized schemas; raw PII -> HTTP 422 | Step 6 |
| `FR-5.1` | Must | Ordered transforms (`derive`, `generalize`, `tokenize`, `dp`, `encrypt`, `suppress`) logged in audit | Step 4, Step 5 |
| `FR-5.2` | Must | Payload Guard re-scans outgoing requests; blocks raw L3 / undeclared keys (canary tested) | Step 0, Step 5, Step 7, Step 9 |
| `FR-5.3` | Should | Per-category user consent controls (disabled categories never sent) | Step 3, Step 8 |
| `FR-6.1` | Must | Installable PWA; app shell & models cached for offline use | Step 7, Step 9 |
| `FR-6.2` | Must | Queue minimized remote jobs and sync when online | Step 7, Step 9 |
| `FR-6.3` | Should | Connectivity state & degraded-mode banner within `2 s` | Step 7, Step 8, Step 9 |
| `FR-7.1` | Must | Reconstruct personalized output locally matching traditional flow | Step 5, Step 7, Step 8, Step 9 |
| `FR-7.2` | Must | Transparency panel (collected vs sent, transforms, bytes saved) | Step 5, Step 8 |
| `FR-7.3` | Should | Traditional vs DataShadow payload comparison view (`%` reduction) | Step 5, Step 8 |
| `FR-7.4` | Should | Local audit log with JSON/CSV export | Step 5, Step 8 |
| `FR-7.5` | Could | Admin-editable signed policy UI | *Excluded (Could)* |

### Non-Functional, Security, User Stories & Use Cases

| ID / Group | Description | Step(s) |
| --- | --- | --- |
| `NFR-1` | 0 raw L3 in traffic, server logs, or DB | Step 5, Step 6, Step 7, Step 9 |
| `NFR-2`, `SEC-1..SEC-8` | TLS 1.3/HSTS, CSP/SRI, ECDSA P-256 verify, non-extractable WebCrypto, log scrubber, no trackers, range/enum checks, vault secret (OPRF), ZAP 0 high | Step 0, Step 1, Step 2, Step 6, Step 8, Step 9 |
| `NFR-3`, `NFR-4` | Classification `< 50 ms`, local compute `< 500 ms` | Step 2, Step 4, Step 9 |
| `NFR-5` | Local-only features 100% offline | Step 7, Step 9 |
| `NFR-6` | Chrome, Edge, Firefox, Safari; responsive | Step 7, Step 8, Step 9 |
| `NFR-7` | WCAG 2.1 AA accessibility | Step 8 |
| `NFR-8` | 100% decisions have recorded reason | Step 3, Step 5, Step 8 |
| `NFR-9`, `US-5` | Add new feature via manifest + local function only (no engine change) | Step 1, Step 4, Step 8 |
| `US-1`..`US-7` | Live badges, private health check, transparency, offline queue, manifest DX, audit export, consent toggles | Step 2–Step 8 |
| `UC-1`..`UC-5` | Health Risk Check, Loan Pre-Eligibility, Recommendations (DP), Duplicate Identity (OPRF), BMI/Budget (Local) | Step 1, Step 4, Step 6, Step 8, Step 9 |
