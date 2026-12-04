import { generateKeyPairSync } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

const testsRoot = dirname(fileURLToPath(import.meta.url));
const serverRoot = resolve(testsRoot, '..', 'server');
const windowsPython = resolve(serverRoot, '.venv', 'Scripts', 'python.exe');
const windowsMitmdump = resolve(serverRoot, '.venv', 'Scripts', 'mitmdump.exe');
const pythonCommand =
  process.env.PYTHON ??
  (process.platform === 'win32' && existsSync(windowsPython) ? windowsPython : 'python');
const mitmdumpCommand =
  process.env.MITMDUMP ??
  (process.platform === 'win32' && existsSync(windowsMitmdump)
    ? windowsMitmdump
    : 'mitmdump');
const policyKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const publicKeyPem = policyKeys.publicKey.export({
  format: 'pem',
  type: 'spki'
}) as string;
const publicKeyDer = policyKeys.publicKey.export({
  format: 'der',
  type: 'spki'
});
const publicKeyBytes = Buffer.from(publicKeyDer).subarray(-65);
const policySigningPublicKey = publicKeyBytes.toString('base64');
const privateKeyPem = policyKeys.privateKey.export({
  format: 'pem',
  type: 'pkcs8'
}) as string;
const canaryReport = resolve(testsRoot, 'test-results', 'canary-hits.jsonl');
const serverEnv = {
  APP_ENV: 'production',
  DATABASE_URL: 'sqlite+pysqlite:///:memory:',
  DATASHADOW_POLICY_SIGNING_PRIVATE_KEY: privateKeyPem,
  DATASHADOW_POLICY_SIGNING_PUBLIC_KEY: publicKeyPem
};

process.env.DATASHADOW_CANARY_REPORT = canaryReport;

export default defineConfig({
  testDir: '.',
  testMatch: [
    'parity/**/*.spec.ts',
    'offline/**/*.spec.ts',
    'privacy-leak/**/*.spec.ts',
    'accessibility/**/*.spec.ts'
  ],
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  outputDir: 'test-results',
  use: {
    baseURL: 'http://127.0.0.1:14173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure'
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } }
  ],
  webServer: [
    {
      command: `"${pythonCommand}" -m uvicorn app.main:app --host 127.0.0.1 --port 18000`,
      cwd: serverRoot,
      url: 'http://127.0.0.1:18000/health',
      reuseExistingServer: false,
      env: serverEnv,
      timeout: 60_000
    },
    {
      command: `"${mitmdumpCommand}" --quiet --mode reverse:http://127.0.0.1:18000 --listen-host 127.0.0.1 --listen-port 18080 -s privacy-leak/canary_addon.py`,
      cwd: testsRoot,
      url: 'http://127.0.0.1:18080/health',
      reuseExistingServer: false,
      timeout: 60_000
    },
    {
      command: 'npm run dev -- --host 127.0.0.1 --port 14173 --strictPort',
      cwd: resolve(testsRoot, '..', 'client'),
      url: 'http://127.0.0.1:14173/',
      reuseExistingServer: false,
      env: {
        VITE_API_PROXY_TARGET: 'http://127.0.0.1:18080',
        VITE_POLICY_SIGNING_PUBLIC_KEY: policySigningPublicKey
      },
      timeout: 60_000
    }
  ]
});
