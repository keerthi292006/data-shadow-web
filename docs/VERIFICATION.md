# Verification report

Date: 2026-12-05  
Scope: Full local verification across Prompts 0–11 against [PRD](./PRD.pdf), [TRD](./TRD.pdf), and [DECISIONS](./DECISIONS.md). No production deployment or GitHub Actions run was performed, and nothing was committed or pushed.

**Summary:** Client lint, TypeScript, production build, all **136** Vitest unit tests with **93.60%** overall core line coverage (**>= 90%** across every core module), all **24** server Pytest tests, all **21** Playwright E2E/accessibility tests across Chromium, Firefox, and WebKit (`0` skipped), and the `mitmproxy` canary check (`0` hits) **passed**. Complete short-form flows (`8`-field `UC-1` at `37.5%` / `65.1%` and `8`-field `UC-2` at `37.5%` / `69.1%`) **PASS** `DECISIONS.md` `D-01` (`<= 40%`) and `D-02` (`>= 60%`), which override PRD Section 11's `<= 30%` / `>= 80%` per-request expectations for short single-record forms under [AGENTS.md](../AGENTS.md). Live OWASP ZAP, live TLS deployment, Edge/native Apple Safari, `UC-3`/`UC-4` UI flows, mid-range laptop hardware profiling, and `>= 500 req/s` server throughput remain unverified locally.

Status meanings: **PASS** means the target was directly met in the stated test scope; **FAIL** means a measured target was missed; **NOT VERIFIED** means the check was not executed in this session or does not cover the full requirement.

## Automated suite summary

| Suite / Check | Command | Measured Result | Status |
| --- | --- | --- | --- |
| Client lint & typecheck | `npm run lint --prefix client`, `typecheck` | 0 ESLint errors; `tsc --noEmit` clean | **PASS** |
| Client production build | `npm run build --prefix client` | Passed (`main` 202.89 kB, `sw.js` 18.56 kB, `numeric.wasm` 0.79 kB) | **PASS** |
| Client unit & coverage | `npm test --prefix client -- --coverage` | 16 files / **136 passed**; **93.60%** overall line/stmt coverage | **PASS** (`>= 90%` target) |
| Server unit & API tests | `pytest -v` | **24 passed** (HTTP 422 PII rejection, log scrubber, DB, 429, P-256, TTL) | **PASS** |
| Playwright E2E + mitmproxy | `npx playwright test` | **21 passed, 0 skipped** across Chromium, Firefox, WebKit; `0` canary hits | **PASS** |
| Security static checks | `check-sri.mjs`, `check-deployment-config.mjs` | 3 HTML SHA-384 SRI assets verified; 6 Nginx security directives verified (prior run on identical assets) | **PASS** (static only) |
| Lighthouse audit | `lighthouse` + `check-lighthouse.mjs` | LCP **768 ms**, Perf **0.99**, A11y **0.96**, Best Practices **0.96**, 0 third-party reqs (prior run) | **PASS** (local preview) |

## Core module coverage breakdown (Vitest v8)

| Module | Stmts / Lines | Branch | Funcs | Target (`>= 90%`) |
| --- | --- | --- | --- | --- |
| `All core modules` | **93.60%** | 90.37% | 96.17% | **PASS** |
| `classifier/` (`index.ts` 98.24%, `nerFallback.ts` 100%, `validators.ts` 91.35%) | **92.07%** | 90.64% | 95.45% | **PASS** |
| `engine/` (`decide.ts` 98.74%, `monitor.ts` 93.10%) | **90.04%** | 89.65% | 94.11% | **PASS** |
| `guard/` (`index.ts` 88.72%, `policy.ts` 97.71%) | **91.10%** | 87.60% | 100.00% | **PASS** |
| `reconstruct/` (`index.ts`) | **95.70%** | 90.00% | 100.00% | **PASS** |
| `runtime/` (`functions.ts` 96.96%, `index.ts` 99.16%, `numeric.ts` 97.50%, `worker.ts` 100%) | **97.93%** | 90.39% | 100.00% | **PASS** |
| `transforms/` (`index.ts`) | **96.24%** | 97.84% | 81.81% | **PASS** |

## PRD Section 11 success metrics & `DECISIONS.md` overrides

| Metric | Target | Measured value | Result | Evidence |
| --- | --- | --- | --- | --- |
| Raw sensitive leakage | 0 raw L3 values in captured traffic | **0** proxy canary hits (`canary-hits.jsonl` = 0 bytes across 21 Playwright runs); Pytest PII checks returned HTTP 422 with 0 leaks in logs/DB | **PASS** (synthetic corpus) | [canary.spec.ts](../tests/privacy-leak/canary.spec.ts), [canary_addon.py](../tests/privacy-leak/canary_addon.py), [test_api.py](../server/tests/test_api.py) |
| Payload reduction | PRD: `>= 80%`. `D-02` override for complete short forms (`< 300` B traditional): `>= 60%` | 8-field `UC-1` Health: `175 -> 61` B (**65.1%**). 8-field `UC-2` Loan: `178 -> 55` B (**69.1%**). 6-field partial `UC-1` (optional `phone`/`address` omitted): `116 -> 61` B (**47.4%**) | **PASS** under `D-02` for complete 8-field `UC-1` (`65.1%`) & `UC-2` (`69.1%`); raw PRD `80%` threshold does not apply to `< 300` B single forms per `D-02` | [flows.spec.ts](../tests/parity/flows.spec.ts), `D-02` in [DECISIONS.md](./DECISIONS.md) |
| Field minimization | PRD aggregate: `<= 30%`. `D-01` override for complete small forms: `<= 40%` | 8-field `UC-1`: `3/8` (**37.5%**). 8-field `UC-2`: `3/8` (**37.5%**). 6-field partial `UC-1`: `3/6` (**50.0%**). `UC-5` BMI/Budget: `0` requests. `UC-3`/`UC-4` not in UI | **PASS** under `D-01` for complete 8-field `UC-1` & `UC-2` (`37.5% <= 40%`); full 5-feature aggregate **NOT VERIFIED** | [flows.spec.ts](../tests/parity/flows.spec.ts), `D-01` in [DECISIONS.md](./DECISIONS.md) |
| Functional parity | 100% of demo features match traditional reference | 3/3 implemented flows (`UC-1` -> `PLN-204`, `UC-2` -> `OFF-305`, `UC-5` -> BMI/surplus) match reference across Chromium, Firefox, WebKit; `UC-3`/`UC-4` not in UI | **PASS** for the 3 implemented flows; `UC-3`/`UC-4` **NOT VERIFIED** | [flows.spec.ts](../tests/parity/flows.spec.ts), [AppShell.tsx](../client/src/ui/AppShell.tsx) |
| Offline availability | 100% for local-only features | `UC-5` BMI/Budget completed offline with `0` `/api/v1/` requests in Chromium, Firefox, WebKit and live walkthrough (`LOCAL`) | **PASS** | [local.spec.ts](../tests/offline/local.spec.ts) |
| Classification precision | `>= 95%` | L3 classifier: `40 TP, 0 FP, 0 FN, 42 TN` -> **100.00% precision and 100.00% recall** on 82 synthetic cases. NER fallback: `6/6` (`100%`) per entity group (`name`, `address`, `health`) | **PASS** (synthetic test corpus) | [classifier.test.ts](../client/src/classifier/classifier.test.ts), [nerFallback.test.ts](../client/src/classifier/nerFallback.test.ts) |
| Decision explainability | 100% of execution decisions have a recorded reason | Every branch tested in `engine.test.ts` (`decide.ts` 98.74% line / 91.42% branch coverage) and every audit record includes a non-empty `reason` | **PASS** (tested matrix & live flows) | [engine.test.ts](../client/src/engine/engine.test.ts), [decide.ts](../client/src/engine/decide.ts) |

## PRD Section 8 non-functional requirements

| ID | Target | Measured value | Result | Evidence / limitation |
| --- | --- | --- | --- | --- |
| NFR-1 Privacy | 0 raw L3 values in network, logs, or database | **0** proxy canary hits across 21 Playwright runs; 24 Pytest checks rejected raw/encoded PII with HTTP 422 and confirmed 0 leaks in logs/DB; audit exports & Transparency panel store metadata/derived fields only | **PASS** (synthetic cases & local SQLite/in-memory DB) | [test_api.py](../server/tests/test_api.py), [canary.spec.ts](../tests/privacy-leak/canary.spec.ts), [reconstruct.test.ts](../client/src/reconstruct/reconstruct.test.ts) |
| NFR-2 Security | TLS 1.3, strict CSP, SRI, encrypted storage, no trackers, no high ZAP findings | Static check: 6 Nginx directives (TLS 1.3 only, HSTS, CSP); SRI verified on 3 HTML assets; AES-GCM non-extractable key tests pass (`reconstruct.test.ts`, `transforms.test.ts`, `queue.test.ts`); Lighthouse saw **0** third-party requests among 7 | **NOT VERIFIED** overall: no live TLS deployment, live OWASP ZAP was not executed, and worker/`sw.js` lack HTML SRI | [nginx.conf](../deploy/nginx.conf), [check-deployment-config.mjs](../tests/security/check-deployment-config.mjs), [check-sri.mjs](../tests/security/check-sri.mjs) |
| NFR-3 Performance | Classification `< 50 ms` per form | Unit benchmark: **0.525 ms** single / **1.011 ms** avg over 100. Live production `vite preview` DOM badge flip (`L2 -> L3` via `MutationObserver`): **40.1 ms** (`0.00–0.10 ms` UI compute; `94.5 ms` settled / `236.5 ms` cold worker init in Vite dev mode) | **PASS** on production build (`40.1 ms < 50 ms`) and unit benchmark; Vite dev mode DOM commit exceeded 50 ms | [classifier.test.ts](../client/src/classifier/classifier.test.ts), prior live walkthrough |
| NFR-4 Performance | Local compute `< 500 ms` on a mid-range laptop | **0.999 ms** combined local-compute Vitest run; reference mid-range hardware not benchmarked separately | **PASS** on local test machine; mid-range hardware profile **NOT VERIFIED** | [runtime.test.ts](../client/src/runtime/runtime.test.ts) |
| NFR-5 Availability | Local-only features work offline after first load | `UC-5` passed offline across Chromium, Firefox, WebKit (`local.spec.ts`); encrypted queue single-sync reconnect verified in unit tests (`queue.test.ts`) and prior live walkthrough | **PASS** for tested flows; SW precache offline replay under `vite preview` not separately E2E-tested | [local.spec.ts](../tests/offline/local.spec.ts), [queue.test.ts](../client/src/offline/queue.test.ts) |
| NFR-6 Compatibility | Latest Chrome, Edge, Firefox, Safari smoke tests | Playwright ran **21/21** tests across Chromium, Firefox, and WebKit (`0` skipped) | **NOT VERIFIED** for Edge and native Apple Safari | [playwright.config.ts](../tests/playwright.config.ts) |
| NFR-7 Accessibility | WCAG 2.1 AA | `@axe-core/playwright` reported **0 violations** on picker, health entry, and decision screens in **all 3 browsers** (Chromium, Firefox, WebKit); Lighthouse accessibility score **0.96** | **NOT VERIFIED** for full WCAG conformance (manual keyboard/screen-reader review and result/audit screen states not scanned by axe) | [flows.spec.ts](../tests/accessibility/flows.spec.ts) |
| NFR-8 Explainability | Every execution decision has a readable reason | All decision-matrix tests (`decide.ts` 98.74% line / 91.42% branch coverage) and audit entries record readable `reason` strings | **PASS** | [engine.test.ts](../client/src/engine/engine.test.ts) |
| NFR-9 Maintainability | New feature by manifest entry only, no engine changes | All 5 features (`UC-1`–`UC-5`) declared in [features.json](../server/manifests/features.json); no isolated new-feature addition drill executed | **NOT VERIFIED** | [features.json](../server/manifests/features.json) |

## TRD Sections 13 and 15

| Requirement | Target | Measured value | Result |
| --- | --- | --- | --- |
| Field classification | `< 50 ms` | `0.525 ms` single / `1.011 ms` avg over 100 (Vitest); `40.1 ms` prod DOM badge flip | **PASS** |
| Decision engine | `< 20 ms` | `0.0110 ms` single / `0.0111 ms` avg over 100 | **PASS** |
| Local feature compute | `< 500 ms` | `0.999 ms` combined runtime benchmark | **PASS** (test machine; mid-range laptop uncharacterized) |
| Payload guard | `< 10 ms` | `2.511 ms` avg over 100 | **PASS** |
| First load | `< 3 s` on simulated 4G | Lighthouse LCP **768 ms**; performance **0.99** (prior local preview run) | **PASS** (local preview) |
| Server throughput | `>= 500 req/s` per instance | Not measured | **NOT VERIFIED** |
| Core test coverage | `>= 90%` | **93.60%** overall (`classifier` 92.07%, `engine` 90.04%, `guard` 91.10%, `reconstruct` 95.70%, `runtime` 97.93%, `transforms` 96.24%) | **PASS** |
| Privacy leak | `0` proxy canary hits | `0` hits in `canary-hits.jsonl` across 21 Playwright tests | **PASS** |
| Parity | 100% match on demo cases | `3/3` implemented flows match across Chromium, Firefox, WebKit; `UC-3`/`UC-4` UI absent | **PASS** (`UC-1`, `UC-2`, `UC-5`) |
| Offline queue | Queued jobs sync once after reconnect; expired UI | Single-sync reconnect verified in unit tests (`queue.test.ts`) and prior live walkthrough (`1` request on reconnect) | **PASS** (reconnect sync); expiry E2E **NOT VERIFIED** |
| Schema rejection | HTTP 422 for every PII sample | 24 Pytest tests pass (8 PII payloads + raw field names + scrubber + DB checks) | **PASS** |
| ZAP baseline | No high findings | Not executed locally | **NOT VERIFIED** |
