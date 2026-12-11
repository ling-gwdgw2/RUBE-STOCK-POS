/**
 * RUBE-STOCK-POS v4.0 Offline Staff Mobile Scanner SPA Compiler (`scripts/build-staff-scanner-bundle.mjs`)
 *
 * Compiles `packages/ui-presentation/src/staff-app/staff-app-main.ts` (including offline `@zxing/library`)
 * directly into the Rust embedded asset at `packages/app-server/assets/staff-scanner-client.bundle.js`.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const entryFile = path.join(repoRoot, 'packages/ui-presentation/src/staff-app/staff-app-main.ts');
const rustAssetFile = path.join(
  repoRoot,
  'packages/app-server/assets/staff-scanner-client.bundle.js'
);

fs.mkdirSync(path.dirname(rustAssetFile), { recursive: true });

await esbuild.build({
  entryPoints: [entryFile],
  outfile: rustAssetFile,
  bundle: true,
  format: 'iife',
  target: ['es2020'],
  platform: 'browser',
  minify: true,
  charset: 'utf8',
  logLevel: 'warning',
});

const sizeBytes = fs.statSync(rustAssetFile).size;
if (sizeBytes <= 0) {
  throw new Error('Staff scanner bundle build produced empty JS output');
}

console.log(
  `✅ Built offline Staff Scanner SPA Rust asset -> ${path.relative(repoRoot, rustAssetFile)} (${sizeBytes} bytes)`
);
