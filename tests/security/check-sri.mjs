import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const dist = resolve(process.cwd(), 'client', 'dist');
const html = readFileSync(resolve(dist, 'index.html'), 'utf8');
const tags = html.match(/<(?:script|link)\b[^>]*>/gi) ?? [];
const protectedTags = tags.filter((tag) => {
  if (/^<script\b/i.test(tag)) return true;
  return /rel=["'](?:stylesheet|modulepreload)["']/i.test(tag);
});

if (protectedTags.length === 0) {
  throw new Error('Production HTML has no script/style entry assets.');
}

for (const tag of protectedTags) {
  const resource = tag.match(/(?:src|href)=["']([^"']+)["']/i)?.[1];
  const integrity = tag.match(/\bintegrity=["']([^"']+)["']/i)?.[1];
  if (!resource || !integrity || !integrity.startsWith('sha384-')) {
    throw new Error('A production script or style asset is missing SHA-384 SRI.');
  }
  if (/^https?:/i.test(resource)) {
    throw new Error('Production HTML references a third-party script or style.');
  }
  const file = resolve(dist, resource.replace(/^\/+/, ''));
  const expected = `sha384-${createHash('sha384').update(readFileSync(file)).digest('base64')}`;
  if (integrity !== expected) {
    throw new Error(`SRI does not match emitted asset bytes: ${resource}`);
  }
}

console.log(`Verified SHA-384 SRI for ${protectedTags.length} production assets.`);
