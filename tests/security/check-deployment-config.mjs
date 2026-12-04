import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const config = readFileSync(resolve(process.cwd(), 'deploy', 'nginx.conf'), 'utf8');
const requirements = [
  [/ssl_protocols\s+TLSv1\.3\s*;/, 'TLS 1.3 only'],
  [/Strict-Transport-Security[^;]*max-age=31536000/, 'HSTS'],
  [/Content-Security-Policy[^\n]*script-src 'self'/, 'same-origin script CSP'],
  [/Content-Security-Policy[^\n]*style-src 'self'/, 'same-origin style CSP'],
  [/frame-ancestors 'none'/, 'frame embedding disabled'],
  [/return 308 https:\/\/\$host\$request_uri;/, 'HTTP to HTTPS redirect']
];

for (const [pattern, description] of requirements) {
  if (!pattern.test(config)) {
    throw new Error(`Deployment security configuration is missing ${description}.`);
  }
}
if (/TLSv1\.[012]/.test(config)) {
  throw new Error('Deployment configuration enables TLS earlier than 1.3.');
}

console.log(`Verified ${requirements.length} deployment security directives.`);
