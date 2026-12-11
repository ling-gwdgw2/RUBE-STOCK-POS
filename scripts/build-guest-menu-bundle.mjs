/**
 * RUBE-STOCK-POS v4.0 Offline Guest Mobile SPA Compiler (`scripts/build-guest-menu-bundle.mjs`)
 *
 * Compiles `packages/ui-presentation/src/guest-app/guest-app-main.ts` and syncs
 * `packages/ui-presentation/src/guest-app/guest-menu-styles.ts` directly into
 * Rust embedded assets (`packages/app-server/assets/`).
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const entryFile = path.join(repoRoot, 'packages/ui-presentation/src/guest-app/guest-app-main.ts');
const cssTsSourceFile = path.join(
  repoRoot,
  'packages/ui-presentation/src/guest-app/guest-menu-styles.ts'
);
const rustAssetJsFile = path.join(repoRoot, 'packages/app-server/assets/guest-menu-client.js');
const rustAssetCssFile = path.join(repoRoot, 'packages/app-server/assets/guest-menu-styles.css');

const result = await esbuild.build({
  entryPoints: [entryFile],
  bundle: true,
  write: false,
  format: 'iife',
  target: ['es2020'],
  platform: 'browser',
  minify: false,
  charset: 'utf8',
  logLevel: 'silent',
});

const rawJs = result.outputFiles[0]?.text ?? '';
if (!rawJs.trim()) {
  throw new Error('Guest menu bundle build produced empty JS output');
}

// Defensive guard: ensure `</script` never appears unescaped inside inline <script>
const safeJs = rawJs.replace(/<\/script/gi, '<\\/script');

fs.mkdirSync(path.dirname(rustAssetJsFile), { recursive: true });
fs.writeFileSync(rustAssetJsFile, safeJs, 'utf8');

if (!fs.existsSync(cssTsSourceFile)) {
  throw new Error(`Missing Guest Menu CSS source file: ${cssTsSourceFile}`);
}
const cssTsRaw = fs.readFileSync(cssTsSourceFile, 'utf8');
const m = cssTsRaw.match(/export const GUEST_MENU_CSS(?::\s*string)?\s*=\s*("(?:\\.|[^"\\])*");/);
if (!m || !m[1]) {
  throw new Error(`Unable to extract GUEST_MENU_CSS from ${cssTsSourceFile}`);
}
const parsedCss = JSON.parse(m[1]);
fs.writeFileSync(rustAssetCssFile, parsedCss, 'utf8');

console.log(
  `✅ Built offline Guest Menu SPA Rust assets -> ${path.relative(repoRoot, rustAssetJsFile)} (${Buffer.byteLength(safeJs, 'utf8')} bytes) + ${path.relative(repoRoot, rustAssetCssFile)} (${Buffer.byteLength(parsedCss, 'utf8')} bytes)`
);
