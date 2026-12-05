# Deployment Guide

> **Confirmation required before provisioning:** No cloud infrastructure has been created. Review the commands below and explicitly confirm before creating any Cloud Storage bucket, Cloud CDN load balancer, Cloud SQL instance, Secret Manager secret, Artifact Registry repository, or Cloud Run service.

DataShadow Web deploys across two trust zones matching [TRD Section 16](./TRD.pdf):

- **Trusted Zone (Static PWA on CDN):** Built from [`client/`](../client) with pinned `VITE_POLICY_SIGNING_PUBLIC_KEY`, SHA-384 Subresource Integrity (`<script>` and `<link rel="stylesheet">`), strict CSP (no inline scripts or third-party analytics), and Workbox precaching.
- **Untrusted Zone (Stateless API on Cloud Run + Managed PostgreSQL + Secret Manager):** Built from [`server/Dockerfile`](../server/Dockerfile); accepts only minimized/derived JSON schemas, rejects raw PII (`HTTP 422`), scrubs logs via `PIIScrubbingFilter`, and stores only derived records (`feature_requests` with 30-day TTL).

---

## 1. Local & Containerized Verification (Docker Compose)

1. Build and run the API + PostgreSQL stack locally with [`docker-compose.yml`](../docker-compose.yml):
   ```bash
   cp .env.example .env
   # Set DATASHADOW_POLICY_SIGNING_PRIVATE_KEY and DATASHADOW_POLICY_SIGNING_PUBLIC_KEY (ECDSA P-256) in .env
   docker compose up --build
   ```
2. Build the client container standalone or extract `dist/` for CDN upload:
   ```bash
   docker build \
     --build-arg VITE_API_BASE_URL=/api/v1 \
     --build-arg VITE_POLICY_SIGNING_PUBLIC_KEY="<BASE64_UNCOMPRESSED_P256_PUBLIC_KEY>" \
     -t datashadow-client ./client
   ```
3. Verify the Nginx reverse-proxy security configuration ([`deploy/nginx.conf`](../deploy/nginx.conf)) before shipping:
   ```bash
   node tests/security/check-deployment-config.mjs
   node tests/security/check-sri.mjs
   ```

---

## 2. Managed Secrets (Secret Manager — 90-Day Rotation)

Per TRD `SEC-8`, production secrets (`DATASHADOW_OPRF_VAULT_SECRET`, `DATASHADOW_POLICY_SIGNING_PRIVATE_KEY`, `DATASHADOW_POLICY_SIGNING_PUBLIC_KEY`, and database credentials) must live in a managed vault and rotate every 90 days. Never bake private keys into Docker images or client bundles.

```bash
# Set project & region (replace placeholders)
export PROJECT_ID="<gcp-project-id>"
export REGION="asia-south1"

# Generate an ECDSA P-256 key pair locally (synthetic/ops setup — do not commit keys)
openssl ecparam -name prime256v1 -genkey -noout -out policy-private.pem
openssl ec -in policy-private.pem -pubout -out policy-public.pem

# Derive the 65-byte uncompressed X9.62 base64 key expected by VITE_POLICY_SIGNING_PUBLIC_KEY
node -e "
const { createPublicKey } = require('node:crypto');
const fs = require('node:fs');
const der = createPublicKey(fs.readFileSync('policy-public.pem')).export({ format: 'der', type: 'spki' });
console.log(Buffer.from(der).subarray(-65).toString('base64'));
"

# Store secrets in Google Cloud Secret Manager (enable 90-day rotation schedule)
gcloud secrets create datashadow-policy-private-key --replication-policy="automatic"
gcloud secrets versions add datashadow-policy-private-key --data-file=policy-private.pem

gcloud secrets create datashadow-policy-public-key --replication-policy="automatic"
gcloud secrets versions add datashadow-policy-public-key --data-file=policy-public.pem

openssl rand -base64 32 | tr -d '\n' | gcloud secrets create datashadow-oprf-vault-secret --data-file=-
rm -f policy-private.pem policy-public.pem
```

---

## 3. Managed PostgreSQL (Cloud SQL — Private Network, Encryption at Rest)

The database stores only anonymous `sessions`, TTL-bounded derived `feature_requests`, irreversible `identity_tokens`, `encrypted_blobs` (client-held keys), and `rate_limit_hits`.

```bash
gcloud sql instances create datashadow-pg \
  --database-version=POSTGRES_16 \
  --tier=db-custom-1-3840 \
  --region="$REGION" \
  --network="default" \
  --no-assign-ip \
  --require-ssl

gcloud sql databases create datashadow --instance=datashadow-pg
gcloud sql users create datashadow_api --instance=datashadow-pg --password="<GENERATED_STRONG_PASSWORD>"

# Store full SQLAlchemy psycopg connection URI in Secret Manager
printf 'postgresql+psycopg://datashadow_api:%s@<CLOUD_SQL_PRIVATE_IP>:5432/datashadow?sslmode=require' "<GENERATED_STRONG_PASSWORD>" | \
  gcloud secrets create datashadow-database-url --data-file=-
```

> **Note:** On startup, `initialize_database()` in [`server/app/db.py`](../server/app/db.py) ensures the schema exists, and `cleanup_expired_records()` enforces the 30-day TTL on `feature_requests`.

---

## 4. API Deployment (Cloud Run — Stateless, Autoscaling)

[`server/Dockerfile`](../server/Dockerfile) runs FastAPI/Uvicorn as non-root `appuser` and listens on `${PORT:-8000}` (compatible with both Docker Compose and Cloud Run).

```bash
# Build and push API image to Artifact Registry
gcloud artifacts repositories create datashadow \
  --repository-format=docker --location="$REGION"

gcloud builds submit ./server \
  --tag="$REGION-docker.pkg.dev/$PROJECT_ID/datashadow/api:v1"

# Deploy stateless Cloud Run service connected to Private VPC + Secret Manager
gcloud run deploy datashadow-api \
  --image="$REGION-docker.pkg.dev/$PROJECT_ID/datashadow/api:v1" \
  --region="$REGION" \
  --port=8000 \
  --allow-unauthenticated \
  --min-instances=1 \
  --max-instances=20 \
  --concurrency=80 \
  --vpc-connector="<vpc-connector-name>" \
  --vpc-egress=private-ranges-only \
  --set-env-vars="APP_ENV=production,LOG_LEVEL=INFO,ALLOWED_ORIGINS=https://<pwa-domain>" \
  --set-secrets="DATABASE_URL=datashadow-database-url:latest,DATASHADOW_OPRF_VAULT_SECRET=datashadow-oprf-vault-secret:latest,DATASHADOW_POLICY_SIGNING_PRIVATE_KEY=datashadow-policy-private-key:latest,DATASHADOW_POLICY_SIGNING_PUBLIC_KEY=datashadow-policy-public-key:latest"
```

Verify health without exposing sensitive data:

```bash
curl -fsS https://<cloud-run-service-url>/health
# Expected: {"status":"ok"}
```

---

## 5. Static PWA Deployment (CDN + HTTPS Load Balancer)

Build the PWA with the pinned base64 uncompressed P-256 public key so [`client/src/guard/policy.ts`](../client/src/guard/policy.ts) verifies policy signatures fail-closed in the browser:

```bash
VITE_API_BASE_URL="/api/v1" \
VITE_POLICY_SIGNING_PUBLIC_KEY="<BASE64_UNCOMPRESSED_P256_PUBLIC_KEY>" \
npm run build --prefix client

node tests/security/check-sri.mjs
```

Upload `client/dist/` to Cloud Storage + Cloud CDN behind the same HTTPS Load Balancer domain that proxies `/api/*` to the `datashadow-api` Cloud Run Serverless NEG:

```bash
gsutil mb -l "$REGION" -b on "gs://<pwa-bucket-name>"

# Immutable long-lived cache for content-hashed JS/CSS/WASM bundles
gsutil -m -h "Cache-Control:public, max-age=31536000, immutable" \
  cp -r client/dist/assets "gs://<pwa-bucket-name>/assets"

# Short/revalidated cache for app shell, service worker, manifest, and icons
gsutil -m -h "Cache-Control:no-cache, must-revalidate" \
  cp client/dist/index.html client/dist/sw.js client/dist/manifest.webmanifest "gs://<pwa-bucket-name>/"
gsutil -m -h "Cache-Control:public, max-age=86400" \
  cp -r client/dist/icons "gs://<pwa-bucket-name>/icons"
```

Configure the HTTPS Load Balancer / CDN security policy to match [`deploy/nginx.conf`](../deploy/nginx.conf):
- **TLS policy:** Minimum TLS 1.3 (`TLSv1.3`), HTTP-to-HTTPS `308`/`301` redirect.
- **Response headers (parity with [`tests/security/check-deployment-config.mjs`](../tests/security/check-deployment-config.mjs)):**
  - `Strict-Transport-Security: max-age=31536000; includeSubDomains`
  - `Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests`
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: no-referrer`
  - `Permissions-Policy: camera=(), microphone=(), geolocation=()`
  - `X-Frame-Options: DENY`
- **Path routing on the HTTPS Load Balancer:** Route `/api/*` to the Cloud Run Serverless NEG (`datashadow-api`), and route `/*` to the Cloud CDN backend bucket (`gs://<pwa-bucket-name>`) with default `index.html`.

---

## 6. Vercel Full-Stack Deployment (`vercel.json` + `api/index.py`)

When deploying DataShadow Web on Vercel, keep the Vercel **Root Directory** at the repository root (`.`) so both the Vite PWA (`client/`) and FastAPI ASGI serverless entrypoint ([`api/index.py`](../api/index.py)) deploy on the same origin (required by Payload Guard and CSP `connect-src 'self'`):

- [`vercel.json`](../vercel.json): Builds `client/dist`, bundles `server/**` into `api/index.py`, rewrites `/api/(.*)` / `/health` / `/healthz` to `/api/index.py`, and applies security & PWA cache headers.
- [`requirements.txt`](../requirements.txt): Supplies the runtime Python dependencies for Vercel's Python builder (`opentelemetry-api<1.46.0` pinned for FastAPI compatibility).

Configure these **Vercel Project Environment Variables** before deploying (do not hardcode them):

| Variable | Scope | Value / Notes |
| --- | --- | --- |
| `DATABASE_URL` | Production / Preview | Managed PostgreSQL URI (`postgresql+psycopg://...`) so sessions persist across serverless instances |
| `APP_ENV` | Production / Preview | `production` |
| `DATASHADOW_OPRF_VAULT_SECRET` | Production / Preview | Random 32+ byte secret from Secret Manager / Vault |
| `DATASHADOW_POLICY_SIGNING_PRIVATE_KEY` | Production / Preview | ECDSA P-256 private key PEM |
| `DATASHADOW_POLICY_SIGNING_PUBLIC_KEY` | Production / Preview | Matching ECDSA P-256 public key PEM |
| `VITE_POLICY_SIGNING_PUBLIC_KEY` | Build + Client | Base64 uncompressed 65-byte P-256 public key pinned into `client/dist` at build time |

