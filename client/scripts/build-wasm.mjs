import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const source = resolve(scriptDirectory, '../src/runtime/wasm/numeric.rs');
const output = resolve(scriptDirectory, '../src/runtime/wasm/numeric.wasm');
const compiler = spawnSync('rustc', ['--version'], { encoding: 'utf8' });

if (compiler.error) {
  if (!existsSync(output)) {
    throw new Error(
      'Rust is unavailable and the prebuilt numeric WASM module is missing.'
    );
  }
  process.stderr.write(
    'Rust compiler unavailable; using the checked-in numeric WASM module.\n'
  );
  process.exit(0);
}

mkdirSync(dirname(output), { recursive: true });
const build = spawnSync(
  'rustc',
  [
    '--edition=2021',
    '--target=wasm32-unknown-unknown',
    '--crate-type=cdylib',
    '-C',
    'opt-level=s',
    '-C',
    'panic=abort',
    source,
    '-o',
    output
  ],
  { stdio: 'inherit' }
);
if (build.error) throw build.error;
if (build.status !== 0) {
  throw new Error(`Rust WASM compilation exited with code ${build.status}.`);
}
