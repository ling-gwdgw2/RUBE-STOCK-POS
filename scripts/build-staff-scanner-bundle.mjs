/**
 * RUBE-STOCK-POS v3.1.1 Offline Staff Mobile Scanner SPA Compiler (`scripts/build-staff-scanner-bundle.mjs`)
 *
 * Compiles `packages/ui-presentation/src/staff-app/staff-app-main.ts` (including offline `@zxing/library`)
 * into a self-contained browser IIFE asset at
 * `packages/ui-presentation/src/server/staff-scanner/staff-scanner-client.bundle.js`
 * served offline over LAN by `StaffMobileScannerServer` at `/staff-assets/staff-scanner.js`.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const entryFile = path.join(repoRoot, 'packages/ui-presentation/src/staff-app/staff-app-main.ts');
const outFile = path.join(
  repoRoot,
  'packages/ui-presentation/src/server/staff-scanner/staff-scanner-client.bundle.js'
);
const rustAssetFile = path.join(
  repoRoot,
  'packages/app-server/assets/staff-scanner-client.bundle.js'
);

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.mkdirSync(path.dirname(rustAssetFile), { recursive: true });

await esbuild.build({
  entryPoints: [entryFile],
  outfile: outFile,
  bundle: true,
  format: 'iife',
  target: ['es2020'],
  platform: 'browser',
  minify: true,
  charset: 'utf8',
  logLevel: 'warning',
});

const sizeBytes = fs.statSync(outFile).size;
if (sizeBytes <= 0) {
  throw new Error('Staff scanner bundle build produced empty JS output');
}

// R5-03: Automatically sync compiled Staff Scanner SPA asset into Rust embedded assets
fs.copyFileSync(outFile, rustAssetFile);

console.log(
  `✅ Built & synced offline Staff Scanner SPA asset -> ${path.relative(repoRoot, outFile)} & ${path.relative(repoRoot, rustAssetFile)} (${sizeBytes} bytes)`
);
