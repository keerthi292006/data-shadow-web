
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const source = resolve(scriptDirectory, '../src/runtime/wasm/numeric.rs');
const output = resolve(scriptDirectory, '../src/runtime/wasm/numeric.wasm');

if (!existsSync(output)) {
  throw new Error('Prebuilt numeric.wasm is missing.');
}

const compiler = spawnSync('rustc', ['--version'], {
  encoding: 'utf8'
});

if (compiler.error || compiler.status !== 0) {
  console.warn('Rust unavailable; using prebuilt numeric.wasm.');
  process.exit(0);
}

mkdirSync(dirname(output), { recursive: true });

const build = spawnSync(
  'rustc',
  [
    '--edition=2021',
    '--target=wasm32-unknown-unknown',
    '--crate-type=cdylib',
    '-C', 'opt-level=s',
    '-C', 'panic=abort',
    source,
    '-o',
    output
  ],
  { stdio: 'inherit' }
);

if (build.error || build.status !== 0) {
  console.warn('Rust WASM compilation failed; retaining prebuilt numeric.wasm.');
  process.exit(0);
}

console.log('Numeric WASM compiled successfully.');

