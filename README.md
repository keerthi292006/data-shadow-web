# DataShadow Web

Zero-trust, browser-first personal data architecture. Sensitive computation executes inside the user's browser (Trusted Zone), while the backend API (Untrusted Zone) receives only derived, allow-listed representations enforced by an outgoing Payload Guard and server-side strict Pydantic validation.

---

## Architecture Highlights

- **Two Trust Zones:**
  - **Trusted Zone (Browser PWA):** React 18 + TypeScript, live `L0–L3` classification (schema tags, checksummed regex rules for PAN/Aadhaar/card/email/phone/IFSC, on-device NER fallback), declarative Feature Registry, pure Execution Decision Engine (`LOCAL` / `SPLIT` / `REMOTE` / `QUEUE`), Web Worker + Rust WASM runtime, Transform Pipeline, fail-closed Payload Guard wrapping `fetch`, AES-GCM encrypted IndexedDB storage with non-extractable WebCrypto keys, and Workbox Background Sync.
  - **Untrusted Zone (FastAPI + PostgreSQL):** Derived-only endpoints (`/api/v1/sessions`, `/api/v1/plans/recommend`, `/api/v1/loans/offers`, `/api/v1/policy`), `extra="forbid"` Pydantic validation returning `HTTP 422` on raw/encoded PII, ECDSA P-256 signed privacy policy, PII-scrubbing log filter, and 30-day TTL cleanup.
- **Implemented Demo Flows (Synthetic Data Only):**
  - **UC-1 Health Risk Check (`SPLIT`):** Collects 8 synthetic inputs locally, transmits `{ ageBand, bmiBand, riskBucket }` (`61` B vs `175` B traditional baseline — `65.1%` payload reduction, `37.5%` fields sent), and reconstructs exact local BMI alongside server plan `PLN-204`.
  - **UC-2 Loan Pre-Eligibility (`SPLIT`):** Validates PAN/income locally, transmits `{ incomeBand, dtiBand, eligible }` (`55` B vs `178` B traditional baseline — `69.1%` payload reduction, `37.5%` fields sent), and shows matching synthetic offer `OFF-305`.
  - **UC-5 BMI & Budget Calculator (`LOCAL_ONLY`):** Runs 100% in the browser offline and online with `0` network calls.
  - *(Feature manifests for `UC-3` Recommendations and `UC-4` Duplicate Identity Check are validated in [`server/manifests/features.json`](server/manifests/features.json); UI screens cover `UC-1`, `UC-2`, and `UC-5`.)*

---

## Quick Start (Local Development)

### Prerequisites
- Node.js `>= 22`, npm
- Python `>= 3.12` (virtualenv at `server/.venv`)
- Docker & Docker Compose *(optional, for containerized API + PostgreSQL)*

### 1. Backend API (`http://127.0.0.1:8000`)

```bash
cd server
python -m venv .venv
# Linux/macOS: source .venv/bin/activate
# Windows PowerShell: .\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn app.main:app --host 127.0.0.1 --port 8000
```

In production (`APP_ENV=production`), set `DATABASE_URL`, `DATASHADOW_POLICY_SIGNING_PRIVATE_KEY`, `DATASHADOW_POLICY_SIGNING_PUBLIC_KEY`, and `DATASHADOW_OPRF_VAULT_SECRET` from a secret manager (see [Deployment Guide](docs/DEPLOYMENT.md)).

### 2. Frontend Client (`http://127.0.0.1:5173`)

```bash
npm ci --prefix client
npm run dev --prefix client -- --host 127.0.0.1 --port 5173
```

### 3. Docker Compose (PostgreSQL + API)

```bash
cp .env.example .env
docker compose up --build
```

---

## Verification & Testing

```bash
# Client lint, format, typecheck, build, and Vitest unit coverage (>= 90% target)
npm run lint --prefix client
npm run format:check --prefix client
npm run typecheck --prefix client
npm run build --prefix client
npm run test:coverage --prefix client

# Server lint, format, and Pytest API/privacy suite
cd server
ruff check .
ruff format --check .
pytest -v

# E2E, WCAG 2.1 AA, offline queue, and mitmproxy L3 canary barrier (Chromium, Firefox, WebKit)
npm --prefix tests run test:e2e

# Built asset SRI & deployment TLS/CSP verification
node tests/security/check-sri.mjs
node tests/security/check-deployment-config.mjs
```

See [Verification Report](docs/VERIFICATION.md) for measured metrics across Vitest (`136` tests, `93.60%` core coverage), Pytest (`24` tests), and Playwright (`21` tests, `0` canary hits).

---

## Project Structure

```text
client/
  Dockerfile                 # Multi-stage Vite/WASM build + Nginx static runtime
  src/
    classifier/              # Schema tags, checksummed regex rules, NER fallback
    registry/                # Signed feature manifest loader & validator
    engine/                  # Pure LOCAL/SPLIT/REMOTE/QUEUE decision engine
    runtime/                 # Web Worker pool & Rust WASM numeric helpers
    transforms/              # derive, generalize, tokenize, DP noise, AES-GCM, suppress
    guard/                   # Outgoing fetch wrapper & ECDSA P-256 policy verification
    offline/                 # Encrypted IndexedDB queue & Workbox service worker
    reconstruct/             # Traditional baseline diff, client merge, JSON/CSV audit export
    ui/                      # React 18 interface (AppShell, AuditLogPanel, profileStore)
server/
  Dockerfile                 # Non-root Python 3.12 FastAPI container ($PORT aware)
  app/
    routes/                  # Derived-only FastAPI endpoints + PrivacySafeRoute
    validators/              # extra="forbid" Pydantic schemas + L3 PII detector
    services/                # Synthetic catalogs, P-256 signing, DB store + TTL cleanup
    scrubber/                # Logging PII redaction filter
  manifests/                 # features.json + JSON Schema
  policy/                    # policy.json defaults
tests/                       # Playwright parity, offline, mitmproxy canary, axe-core, security scripts
deploy/                      # Production TLS 1.3 + HSTS + CSP Nginx reverse-proxy config
```

---

## Documentation

- [Product Requirements Document](docs/PRD.pdf)
- [Technical Requirements Document](docs/TRD.pdf)
- [Architectural Decisions](docs/DECISIONS.md)
- [PRD Section 15 Traceability Matrix](docs/TRACEABILITY.md)
- [Deployment Guide (CDN, Cloud Run, Managed PostgreSQL, Secret Manager)](docs/DEPLOYMENT.md)
- [Verification Report](docs/VERIFICATION.md)
- [Project Rules](AGENTS.md)
