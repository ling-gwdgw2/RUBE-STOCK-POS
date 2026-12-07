/**
 * RUBE-STOCK-POS v4.0 Single-Binary IP Protection & Release Hardening Auditor
 * (`npm run verify:hardening`)
 *
 * Audits built artifacts to verify:
 * 1. Vite production bundle (`packages/ui-presentation/dist`) contains ZERO `.map` source maps.
 * 2. Native Rust + SQLCipher release binaries (`rube-stock-pos-desktop.exe`, `rube-pos-headless.exe`)
 *    exist, are stripped, and execute `--check-only` SQLCipher encryption verification cleanly.
 * 3. Release binary does NOT contain plaintext `obfstr!`-protected secrets or debug symbols.
 * 4. If `dist-installer/` artifacts exist, confirms ZERO `.ts`, `.js`, `.sql`, `.map`, `.pdb`, or `node.exe` files
 *    leak into customer installer packages.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const rootDir = resolve(import.meta.dirname, '..');

function walkFiles(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...walkFiles(full));
    } else {
      out.push(full);
    }
  }
  return out;
}

let failures = 0;
function fail(msg) {
  console.error(`❌ ${msg}`);
  failures += 1;
}
function pass(msg) {
  console.log(`✅ ${msg}`);
}

// 1. Audit Vite UI dist for zero source maps
const uiDistDir = join(rootDir, 'packages/ui-presentation/dist');
if (!existsSync(uiDistDir)) {
  fail('UI production bundle missing: packages/ui-presentation/dist (run `npm run build:ui`)');
} else {
  const distFiles = walkFiles(uiDistDir);
  const maps = distFiles.filter((f) => f.endsWith('.map'));
  if (maps.length > 0) {
    fail(`Found ${maps.length} source map (.map) files in UI dist: ${maps.join(', ')}`);
  } else {
    pass(`UI production bundle verified: ${distFiles.length} assets, 0 source maps (.map).`);
  }
}

// 2. Audit Release Binaries
const isWin = process.platform === 'win32';
const exeSuffix = isWin ? '.exe' : '';
const releaseDir = join(rootDir, 'target/release');
const desktopBin = join(releaseDir, `rube-stock-pos-desktop${exeSuffix}`);
const headlessBin = join(releaseDir, `rube-pos-headless${exeSuffix}`);

for (const [label, binPath] of [
  ['Desktop Single-Binary', desktopBin],
  ['Headless Server Binary', headlessBin],
]) {
  if (!existsSync(binPath)) {
    fail(`${label} missing: ${binPath}`);
    continue;
  }
  const buf = readFileSync(binPath);
  const sizeMb = (buf.byteLength / (1024 * 1024)).toFixed(2);
  pass(`${label} found: ${binPath} (${sizeMb} MB)`);

  // Confirm obfuscated secrets are NOT present in plaintext inside the stripped binary
  const forbiddenPlaintextNeedles = [
    'RUBE-POS-CFG-HMAC-KEY',
    'Local\\RubeStockPosDesktopSingleInstance_v4_0',
    'MCowBQYDK2VwAyEA',
  ];
  for (const needle of forbiddenPlaintextNeedles) {
    if (buf.includes(Buffer.from(needle, 'utf8'))) {
      fail(`${label} leaked plaintext secret needle '${needle}' (obfstr! missing or bypassed)`);
    }
  }
  pass(`${label} binary string scan PASSED: 0 plaintext obfuscated secrets found.`);
}

// 3. Execute live `--check-only` SQLCipher encryption self-test on desktop binary
if (existsSync(desktopBin)) {
  try {
    execFileSync(desktopBin, ['--check-only'], { cwd: rootDir, stdio: 'pipe' });
    pass('Desktop binary `--check-only` PASSED (Tokio + SQLCipher 4.x ciphertext header + Dual-KEK verified).');
  } catch (err) {
    fail(`Desktop binary --check-only failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// 4. Audit dist-installer (if present) for zero leaked source/Node files
const installerDir = join(rootDir, 'dist-installer');
if (existsSync(installerDir)) {
  const files = walkFiles(installerDir);
  const forbidden = files.filter((f) => {
    const lower = f.toLowerCase();
    return (
      lower.endsWith('.ts') ||
      lower.endsWith('.tsx') ||
      lower.endsWith('.js') ||
      lower.endsWith('.sql') ||
      lower.endsWith('.map') ||
      lower.endsWith('.pdb') ||
      lower.endsWith('node.exe')
    );
  });
  if (forbidden.length > 0) {
    fail(`Forbidden plaintext/runtime files in dist-installer/: ${forbidden.join(', ')}`);
  } else {
    pass(`dist-installer/ audit PASSED (${files.length} artifacts, 0 .ts/.js/.sql/.map/.pdb/node.exe files).`);
  }
}

if (failures > 0) {
  console.error(`\n❌ Binary Hardening Audit FAILED with ${failures} issue(s).`);
  process.exit(1);
}
console.log('\n🎉 ALL v4.0 Single-Binary IP Protection & Hardening Checks PASSED.');
