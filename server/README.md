# DataShadow API

The FastAPI application exposes anonymous sessions and the phase-one derived-data
endpoints:

- `POST /api/v1/sessions` creates a UUID-only session.
- `POST /api/v1/plans/recommend` accepts only `ageBand`, `bmiBand`, and
  `riskBucket` enum values.
- `POST /api/v1/loans/offers` accepts only `incomeBand`, `dtiBand`, and
  `eligible`.
- `GET /api/v1/policy` returns the policy JSON and an ECDSA P-256/SHA-256
  signature over canonical JSON bytes.

All endpoints other than session creation require `X-Session-ID`. The server
rejects raw PII and invalid schemas with a value-free 422 response, malformed
JSON with 400, unknown sessions with 400, rate-limit excess with 429, and
unavailable dependencies/signing with 503. Requests are limited to 60 per
session per rolling minute. Optional `Idempotency-Key` values make repeated
derived requests replay-safe; reusing a key with a different payload returns
400.

`DATABASE_URL` selects the SQLAlchemy database. Local tests default to an
in-memory SQLite database; deployments should configure PostgreSQL. Only
validated derived bands, opaque session IDs, and operational timestamps are
persisted. Derived feature requests expire after 30 days and are removed by a
startup/hourly cleanup task and opportunistically during writes. The schema
also defines identity-token HMACs and ciphertext-only blob storage; no raw
identity fields or encryption keys are stored.

For production, provide `APP_ENV=production`,
`DATASHADOW_POLICY_SIGNING_PRIVATE_KEY`, and the corresponding
`DATASHADOW_POLICY_SIGNING_PUBLIC_KEY` as PEM values from a managed secret
store. The service fails closed if either key is missing, malformed, not
P-256, or mismatched. The returned public key is informational; clients must
pin the configured public key and compare it before verifying a signature.
Development uses a process-ephemeral signing key and is not suitable for
persisted policy trust.

Run server tests and checks from this directory:

```powershell
.\.venv\Scripts\python.exe -m pytest
.\.venv\Scripts\ruff.exe check app tests
```
