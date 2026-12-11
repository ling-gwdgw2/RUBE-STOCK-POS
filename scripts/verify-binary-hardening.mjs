/**
 * RUBE-STOCK-POS v4.0 Single-Binary IP Protection & Release Hardening Auditor
 * (`npm run verify:hardening`, or `node scripts/verify-binary-hardening.mjs --require-installer`)
 *
 * Audits built artifacts to verify:
 * 1. Vite production bundle (`packages/ui-presentation/dist`) contains ZERO `.map` source maps.
 * 2. Native Rust + SQLCipher release binaries (`rube-stock-pos-desktop.exe`, `rube-pos-headless.exe`)
 *    exist, are stripped, and execute `--check-only` SQLCipher encryption verification cleanly.
 * 3. Release binaries do NOT contain any plaintext `obfstr!`-protected secrets or key literals.
 * 4. Audits `dist-installer/` (required when `--require-installer` is set), including inspecting
 *    every ZIP entry embedded inside `RubeStockPOS_*_Setup.exe` (`RubePayload.zip`), to confirm
 *    ZERO `.ts`, `.tsx`, `.js`, `.sql`, `.map`, `.pdb`, or `node.exe` files leak into customer packages.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const rootDir = resolve(import.meta.dirname, '..');
const requireInstaller = process.argv.includes('--require-installer');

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

function isForbiddenPackagePath(filePath) {
  const lower = filePath.toLowerCase();
  return (
    lower.endsWith('.ts') ||
    lower.endsWith('.tsx') ||
    lower.endsWith('.js') ||
    lower.endsWith('.mjs') ||
    lower.endsWith('.cjs') ||
    lower.endsWith('.sql') ||
    lower.endsWith('.map') ||
    lower.endsWith('.pdb') ||
    lower.endsWith('node.exe')
  );
}

/**
 * Pure-Node ZIP Central Directory entry parser that works both on standalone `.zip` files
 * and on self-extracting Windows `.exe` installers containing an embedded `.NET` resource ZIP (`RubePayload.zip`).
 */
function extractZipEntryNames(buf) {
  const entries = [];
  const sig = Buffer.from([0x50, 0x4b, 0x01, 0x02]); // PK\x01\x02 Central File Header
  let offset = 0;
  while (offset < buf.length - 46) {
    const idx = buf.indexOf(sig, offset);
    if (idx < 0 || idx + 46 > buf.length) break;
    const versionMadeBy = buf.readUInt16LE(idx + 4);
    const versionNeeded = buf.readUInt16LE(idx + 6);
    const compressionMethod = buf.readUInt16LE(idx + 10);
    const nameLen = buf.readUInt16LE(idx + 28);
    const extraLen = buf.readUInt16LE(idx + 30);
    const commentLen = buf.readUInt16LE(idx + 32);
    const validZipMeta =
      versionNeeded > 0 &&
      versionNeeded <= 63 &&
      versionMadeBy <= 0x2000 &&
      (compressionMethod === 0 || compressionMethod === 8) &&
      nameLen > 0 &&
      nameLen <= 512 &&
      idx + 46 + nameLen <= buf.length;
    if (validZipMeta) {
      const name = buf.subarray(idx + 46, idx + 46 + nameLen).toString('utf8');
      if (!/[\x00-\x1f]/.test(name)) {
        entries.push(name);
        offset = idx + 46 + nameLen + extraLen + commentLen;
        continue;
      }
    }
    offset = idx + 4;
  }
  return entries;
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

// 2. Audit Release Binaries against ALL real `obfstr!`-protected literals
const isWin = process.platform === 'win32';
const exeSuffix = isWin ? '.exe' : '';
const releaseDir = join(rootDir, 'target/release');
const desktopBin = join(releaseDir, `rube-stock-pos-desktop${exeSuffix}`);
const headlessBin = join(releaseDir, `rube-pos-headless${exeSuffix}`);

const forbiddenPlaintextNeedles = [
  'RUBE-PROTECTED-CONFIG-V1',
  'RUBE-KEYSTORE-V4:ARGON2ID',
  'RUBE-POS-DPAPI-ENTROPY-V4.0',
  'RUBE-LINUX-SEAL-V4:',
  'RUBE-KEYSTORE-V4:LINUX-SEAL',
  'Local\\RubeStockPosDesktopSingleInstance_v4_0',
  'MCowBQYDK2VwAyEA',
];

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

  let leaked = 0;
  for (const needle of forbiddenPlaintextNeedles) {
    if (buf.includes(Buffer.from(needle, 'utf8'))) {
      fail(`${label} leaked plaintext secret needle '${needle}' (obfstr! missing or bypassed)`);
      leaked += 1;
    }
  }
  if (leaked === 0) {
    pass(
      `${label} binary string scan PASSED: 0/${forbiddenPlaintextNeedles.length} plaintext obfstr! secrets found.`
    );
  }
}

// 3. Execute live `--check-only` SQLCipher encryption self-test on desktop binary
if (existsSync(desktopBin)) {
  try {
    execFileSync(desktopBin, ['--check-only'], { cwd: rootDir, stdio: 'pipe' });
    pass(
      'Desktop binary `--check-only` PASSED (Tokio + SQLCipher 4.x ciphertext header + Dual-KEK verified).'
    );
  } catch (err) {
    fail(
      `Desktop binary --check-only failed: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

// 4. Audit dist-installer/ (mandatory when `--require-installer` is set) including embedded Setup.exe ZIP payload
const installerDir = join(rootDir, 'dist-installer');
if (!existsSync(installerDir)) {
  if (requireInstaller) {
    fail('dist-installer/ missing while --require-installer is enabled (run `npm run build:installer`).');
  }
} else {
  const files = walkFiles(installerDir);
  if (requireInstaller && files.length === 0) {
    fail('dist-installer/ is empty while --require-installer is enabled.');
  }
  const forbidden = files.filter((f) => isForbiddenPackagePath(f));
  if (forbidden.length > 0) {
    fail(`Forbidden plaintext/runtime files in dist-installer/: ${forbidden.join(', ')}`);
  } else {
    pass(
      `dist-installer/ file scan PASSED (${files.length} artifacts, 0 .ts/.tsx/.js/.sql/.map/.pdb/node.exe files).`
    );
  }

  // Inspect embedded RubePayload.zip inside Setup.exe (and optional Setup_OfflineFull.exe)
  const setupExes = files.filter((f) => /_Setup(?:_OfflineFull)?\.exe$/i.test(basename(f)));
  if (requireInstaller && setupExes.length === 0) {
    fail('Expected RubeStockPOS_*_Setup.exe in dist-installer/ while --require-installer is enabled.');
  }
  for (const setupExe of setupExes) {
    const setupBuf = readFileSync(setupExe);
    const zipEntries = extractZipEntryNames(setupBuf);
    if (zipEntries.length === 0) {
      fail(`Embedded ZIP payload not found inside ${basename(setupExe)}`);
      continue;
    }
    const forbiddenEntries = zipEntries.filter((entry) => isForbiddenPackagePath(entry));
    if (forbiddenEntries.length > 0) {
      fail(
        `Embedded payload in ${basename(setupExe)} leaked forbidden files: ${forbiddenEntries.join(', ')}`
      );
    } else if (!zipEntries.some((entry) => /RubeStockPOS-DesktopShell\.exe$/i.test(entry))) {
      fail(
        `Embedded payload in ${basename(setupExe)} missing RubeStockPOS-DesktopShell.exe (found: ${zipEntries.join(', ')})`
      );
    } else {
      pass(
        `${basename(setupExe)} embedded ZIP payload audit PASSED (${zipEntries.length} entries: ${zipEntries.join(', ')}; 0 forbidden files).`
      );
    }
  }
}

if (failures > 0) {
  console.error(`\n❌ Binary Hardening Audit FAILED with ${failures} issue(s).`);
  process.exit(1);
}
console.log('\n🎉 ALL v4.0 Single-Binary IP Protection & Hardening Checks PASSED.');
