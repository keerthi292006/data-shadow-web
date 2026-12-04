# DataShadow Web: Project Rules

Source of truth: docs/PRD.pdf, docs/TRD.pdf, then docs/DECISIONS.md
(DECISIONS.md overrides the PDFs where they conflict).

## Non-negotiable privacy rules
- Raw L3 data (DOB, health data, salary, PAN, Aadhaar, card, precise location)
  never appears in network traffic, server logs or the database.
- All outgoing requests go through the payload guard. No direct fetch elsewhere.
- Fail closed: when unsure, treat data as more sensitive and block.
- Only fields listed in a feature's remoteNeeds may be sent.
- Client storage of raw data is AES-GCM encrypted with non-extractable keys.
- No third-party trackers, analytics or CDN scripts. No inline scripts.
- Synthetic data only.

## Stack
- client/: React 18, TypeScript (strict), Vite, Tailwind, Workbox, Dexie, Zod
- server/: Python, FastAPI, Pydantic (extra="forbid"), PostgreSQL
- Tests: Vitest, Pytest, Playwright; mitmproxy and OWASP ZAP for security
- Follow the folder structure in TRD section 17.

## Working style
- Plan first. Implement only the current step.
- Write tests with the code and run them before reporting done.
- Never weaken or skip a test to make it pass.
- Report anything stubbed, mocked or unverified.
- Adding a feature must need only a manifest entry plus its own local function,
  with no engine code changes.


  