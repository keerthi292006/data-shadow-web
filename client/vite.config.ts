import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import featureSchema from '../server/manifests/features.schema.json';
import { validateFeaturesManifest } from './src/registry/schema';

function validateManifestsPlugin(): Plugin {
  const ajv = new Ajv2020({ allErrors: true });
  const validateJsonSchema = ajv.compile(featureSchema);

  return {
    name: 'datashadow-validate-manifests',
    buildStart() {
      const manifestPath = resolve(__dirname, '../server/manifests/features.json');
      const parsed: unknown = JSON.parse(readFileSync(manifestPath, 'utf-8'));
      if (!validateJsonSchema(parsed)) {
        throw new Error(
          `Invalid feature manifest JSON Schema: ${ajv.errorsText(validateJsonSchema.errors)}`
        );
      }
      validateFeaturesManifest(parsed);
    }
  };
}

function contentRevision(content: string | Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}

function collectPublicAssets(directory: string, prefix = ''): Map<string, string> {
  const assets = new Map<string, string>();
  if (!existsSync(directory)) return assets;

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
    const fullPath = resolve(directory, entry.name);
    if (entry.isDirectory()) {
      for (const [url, revision] of collectPublicAssets(fullPath, relativePath)) {
        assets.set(url, revision);
      }
    } else if (
      /\.(?:html|js|css|wasm|webmanifest|png|svg|json|onnx|tflite|model|bin|safetensors)$/i.test(
        entry.name
      )
    ) {
      assets.set(`/${relativePath}`, contentRevision(readFileSync(fullPath)));
    }
  }
  return assets;
}

function addSubresourceIntegrity(html: string, bundle: Record<string, unknown>): string {
  return html.replace(/<(script|link)\b[^>]*>/gi, (tag, element: string) => {
    const isScript = element.toLowerCase() === 'script';
    const getAttribute = (name: string): string | null => {
      const match = tag.match(new RegExp(`\\b${name}=["']([^"']+)["']`, 'i'));
      return match?.[1] ?? null;
    };
    const resource = isScript
      ? getAttribute('src')
      : /rel=["'](?:stylesheet|modulepreload)["']/i.test(tag)
        ? getAttribute('href')
        : null;
    if (!resource) {
      if (isScript && !/type=["']application\/ld\+json["']/i.test(tag)) {
        throw new Error('Production HTML contains an inline script without SRI.');
      }
      return tag;
    }

    let fileName: string;
    try {
      fileName = decodeURIComponent(
        new URL(resource, 'https://datashadow.invalid').pathname
      ).replace(/^\/+/, '');
    } catch {
      throw new Error('Production HTML contains an invalid script or style URL.');
    }
    const emitted = bundle[fileName] as
      | { readonly type: 'asset'; readonly source: string | Uint8Array }
      | { readonly type: 'chunk'; readonly code: string }
      | undefined;
    if (!emitted) throw new Error(`Missing emitted SRI asset: ${fileName}`);
    const content =
      emitted.type === 'asset'
        ? typeof emitted.source === 'string'
          ? emitted.source
          : Buffer.from(emitted.source)
        : emitted.code;
    const integrity = `sha384-${createHash('sha384').update(content).digest('base64')}`;
    let updated = tag.replace(/\s+integrity=["'][^"']*["']/i, '');
    if (!/\bcrossorigin(?:\s*=|\s|>)/i.test(updated)) {
      updated = updated.replace(/>$/, ' crossorigin="anonymous">');
    }
    return updated.replace(/>$/, ` integrity="${integrity}">`);
  });
}

function workboxPrecachePlugin(): Plugin {
  return {
    name: 'datashadow-workbox-precache',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const html = bundle['index.html'];
      if (!html || html.type !== 'asset') {
        this.error('The production HTML entry point was not emitted.');
      }
      const htmlContent =
        typeof html.source === 'string'
          ? html.source
          : Buffer.from(html.source).toString('utf8');
      html.source = addSubresourceIntegrity(htmlContent, bundle);

      const assets = collectPublicAssets(resolve(__dirname, 'public'));
      for (const item of Object.values(bundle)) {
        if (
          item.fileName === 'sw.js' ||
          !/\.(?:html|js|css|wasm|webmanifest|png|svg|json|onnx|tflite|model|bin|safetensors)$/i.test(
            item.fileName
          )
        ) {
          continue;
        }
        const content = item.type === 'asset' ? item.source : item.code;
        const revision = contentRevision(content);
        assets.set(`/${item.fileName}`, revision);
        if (item.fileName === 'index.html') assets.set('/', revision);
      }

      const serviceWorker = bundle['sw.js'];
      if (!serviceWorker || serviceWorker.type !== 'chunk') {
        this.error('The service worker bundle was not emitted as sw.js.');
      }
      const manifest = [...assets.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([url, revision]) => ({ url, revision }));
      const updatedCode = serviceWorker.code.replace(
        /\b__WB_MANIFEST\b/g,
        JSON.stringify(manifest)
      );
      if (updatedCode === serviceWorker.code) {
        this.error('The Workbox precache manifest placeholder is missing from sw.js.');
      }
      serviceWorker.code = updatedCode;
    }
  };
}

function devCspPlugin(): Plugin {
  return {
    name: 'datashadow-dev-csp',
    apply: 'serve',
    transformIndexHtml(html) {
      return html
        .replace("style-src 'self'", "style-src 'self' 'unsafe-inline'")
        .replace(
          "connect-src 'self'",
          "connect-src 'self' ws://127.0.0.1:* ws://localhost:*"
        );
    }
  };
}

export default defineConfig({
  plugins: [react(), devCspPlugin(), validateManifestsPlugin(), workboxPrecachePlugin()],
  assetsInclude: ['**/*.wasm'],
  build: {
    assetsInlineLimit: 0,
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        sw: resolve(__dirname, 'src/offline/sw.ts')
      },
      output: {
        entryFileNames: (chunk) =>
          chunk.name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js'
      }
    }
  },
  server: {
    port: 5173,
    proxy: {
      '/api': process.env.VITE_API_PROXY_TARGET ?? 'http://127.0.0.1:8000',
      '/health': process.env.VITE_API_PROXY_TARGET ?? 'http://127.0.0.1:8000'
    }
  },
  preview: {
    allowedHosts: ['host.docker.internal'],
    proxy: {
      '/api': process.env.VITE_API_PROXY_TARGET ?? 'http://127.0.0.1:8000',
      '/health': process.env.VITE_API_PROXY_TARGET ?? 'http://127.0.0.1:8000'
    }
  },
  test: {
    environment: 'jsdom',
    globals: false,
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    coverage: {
      provider: 'v8',
      include: [
        'src/classifier/**/*.ts',
        'src/engine/**/*.ts',
        'src/guard/**/*.ts',
        'src/reconstruct/**/*.ts',
        'src/runtime/**/*.ts',
        'src/transforms/**/*.ts'
      ],
      exclude: ['**/*.test.ts', '**/*.test.tsx', '**/testPolicy.ts']
    }
  }
});
