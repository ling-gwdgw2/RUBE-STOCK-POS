/**
 * RUBE-STOCK-POS v4.0 PR Gatekeeping & Static Analysis Verifier
 * (`scripts/verify-pr-gatekeeping.mjs`)
 *
 * Enforces the 5 mandatory Pull Request Gatekeeping Rules:
 * 1. Static Analysis for Money, Stock & `i128` / `BigInt` Intermediate Math:
 *    - Zero `f32` / `f64` floating-point declarations across all Rust crates (`packages/` + `src-tauri/src/`).
 *    - Zero `parseFloat(...)` calls across all TypeScript & TSX sources (`packages/`, `apps/web-portal/src/`, `firebase/functions/src/`).
 *    - Uses a proper string/comment-aware scanner (handles line/block comments, quotes, template literals, and Rust raw strings) so strings/comments never mask real code or false-positive.
 *    - Mandatory presence of `i128` (`round_div_i128`) in Rust `core-engine` and `BigInt` (`roundDivBigInt`) in TypeScript.
 * 2. Cross-Language Contract Compatibility Check (`packages/shared-contracts`):
 *    - Verifies parity of `MilliUnit`, `Satang`, `MicroBaht`, `BasisPoints`, `BusinessProfile`,
 *      `TaxMode`, `ComponentRole`, and `ModifierMode` between Rust (`lib.rs`) and TypeScript (`ipc-commands.ts` / `fixed-point.ts`).
 * 3. Schema DDL & 4 Immutable Audit Triggers Checksum Lock (`0001_initial_v3_1_schema.sha256`).
 * 4. SQLCipher Static Encryption Feature Check in Root `Cargo.toml` (`bundled-sqlcipher`).
 * 5. v4.0 Single-Binary IP Hardening & Rust Embedded Asset Parity Check (`packages/app-server/assets/`).
 */

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import * as esbuild from 'esbuild';

const SKIP_DIRS = new Set(['node_modules', 'dist', 'lib', 'target', '.git', 'dist-installer']);

function walkFiles(dir, extensions) {
  const results = [];
  if (!existsSync(dir)) return results;
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...walkFiles(full, extensions));
    } else if (extensions.some((ext) => full.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

/**
 * Strips comments and string literals while preserving `\n` line boundaries
 * so regex scans match ONLY live executable code and report exact 1-based line numbers.
 */
function stripCommentsAndStrings(source, isRust) {
  const out = [];
  const len = source.length;
  let i = 0;

  while (i < len) {
    const ch = source[i];
    const next = i + 1 < len ? source[i + 1] : '';

    // Single-line comment // ...
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') i += 1;
      continue;
    }

    // Block comment /* ... */ (supports Rust nested block comments)
    if (ch === '/' && next === '*') {
      let depth = 1;
      i += 2;
      while (i < len && depth > 0) {
        if (source[i] === '\n') {
          out.push('\n');
          i += 1;
        } else if (isRust && source[i] === '/' && source[i + 1] === '*') {
          depth += 1;
          i += 2;
        } else if (source[i] === '*' && source[i + 1] === '/') {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      out.push(' ');
      continue;
    }

    // Rust raw string literal: r"...", r#"..."#, br#"..."#
    if (isRust && (ch === 'r' || (ch === 'b' && next === 'r'))) {
      const startIdx = ch === 'b' ? i + 2 : i + 1;
      let hashes = 0;
      let j = startIdx;
      while (j < len && source[j] === '#') {
        hashes += 1;
        j += 1;
      }
      if (j < len && source[j] === '"') {
        i = j + 1;
        out.push(' ');
        while (i < len) {
          if (source[i] === '\n') {
            out.push('\n');
            i += 1;
            continue;
          }
          if (source[i] === '"') {
            let matchHashes = 0;
            while (matchHashes < hashes && source[i + 1 + matchHashes] === '#') {
              matchHashes += 1;
            }
            if (matchHashes === hashes) {
              i += 1 + hashes;
              break;
            }
          }
          i += 1;
        }
        continue;
      }
    }

    // Double-quoted string literal
    if (ch === '"') {
      out.push(' ');
      i += 1;
      while (i < len) {
        if (source[i] === '\\') {
          if (source[i + 1] === '\n') out.push('\n');
          i += 2;
          continue;
        }
        if (source[i] === '\n') {
          out.push('\n');
          i += 1;
          continue;
        }
        if (source[i] === '"') {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Single-quoted literal: full string in TS, char literal only in Rust (preserve lifetimes like `'a`)
    if (ch === "'") {
      if (isRust) {
        // Check if char literal: '\x..' or 'c'
        if (next === '\\') {
          out.push(' ');
          i += 2;
          while (i < len && source[i] !== "'" && source[i] !== '\n') i += 1;
          if (i < len && source[i] === "'") i += 1;
          continue;
        }
        if (i + 2 < len && source[i + 2] === "'" && next !== '\n') {
          out.push(' ');
          i += 3;
          continue;
        }
        // Otherwise Rust lifetime token
        out.push(ch);
        i += 1;
        continue;
      } else {
        out.push(' ');
        i += 1;
        while (i < len) {
          if (source[i] === '\\') {
            if (source[i + 1] === '\n') out.push('\n');
            i += 2;
            continue;
          }
          if (source[i] === '\n') {
            out.push('\n');
            i += 1;
            continue;
          }
          if (source[i] === "'") {
            i += 1;
            break;
          }
          i += 1;
        }
        continue;
      }
    }

    // TypeScript template literal `...` (preserve ${...} expressions as code!)
    if (!isRust && ch === '`') {
      out.push(' ');
      i += 1;
      let exprBraceDepth = 0;
      while (i < len) {
        if (exprBraceDepth === 0) {
          if (source[i] === '\\') {
            if (source[i + 1] === '\n') out.push('\n');
            i += 2;
            continue;
          }
          if (source[i] === '\n') {
            out.push('\n');
            i += 1;
            continue;
          }
          if (source[i] === '$' && source[i + 1] === '{') {
            exprBraceDepth = 1;
            out.push(' ');
            i += 2;
            continue;
          }
          if (source[i] === '`') {
            i += 1;
            break;
          }
          i += 1;
        } else {
          // Inside `${ ... }` — emit code characters until matching `}`
          const ec = source[i];
          if (ec === '{') {
            exprBraceDepth += 1;
            out.push(ec);
            i += 1;
          } else if (ec === '}') {
            exprBraceDepth -= 1;
            out.push(exprBraceDepth === 0 ? ' ' : ec);
            i += 1;
          } else if (ec === '"' || ec === "'") {
            const quote = ec;
            out.push(' ');
            i += 1;
            while (i < len && source[i] !== quote) {
              if (source[i] === '\\') {
                i += 2;
                continue;
              }
              if (source[i] === '\n') out.push('\n');
              i += 1;
            }
            if (i < len && source[i] === quote) i += 1;
          } else {
            out.push(ec);
            i += 1;
          }
        }
      }
      continue;
    }

    out.push(ch);
    i += 1;
  }

  return out.join('');
}

const rootDir = resolve(import.meta.dirname, '..');
const packagesDir = join(rootDir, 'packages');

const rustFiles = [
  ...walkFiles(packagesDir, ['.rs']),
  ...walkFiles(join(rootDir, 'src-tauri/src'), ['.rs']),
];
const tsFiles = [
  ...walkFiles(packagesDir, ['.ts', '.tsx']),
  ...walkFiles(join(rootDir, 'apps/web-portal/src'), ['.ts', '.tsx']),
  ...walkFiles(join(rootDir, 'firebase/functions/src'), ['.ts', '.tsx']),
];

// Rule 1A: Zero f32 / f64 in Rust source files
const floatRegexRust = /\b(f32|f64)\b/;
const rustViolations = [];
for (const file of rustFiles) {
  const raw = readFileSync(file, 'utf8');
  const rawLines = raw.split(/\r?\n/);
  const codeLines = stripCommentsAndStrings(raw, true).split('\n');
  codeLines.forEach((codeLine, idx) => {
    if (floatRegexRust.test(codeLine)) {
      rustViolations.push(`${relative(rootDir, file)}:${idx + 1}: ${(rawLines[idx] ?? '').trim()}`);
    }
  });
}

if (rustViolations.length > 0) {
  console.error('❌ PR Gatekeeping Rule 1 FAILED: Floating-point types (f32/f64) detected in Rust:');
  for (const v of rustViolations) console.error(`  - ${v}`);
  process.exit(1);
}

// Rule 1B: Zero parseFloat in TypeScript / TSX source files
const tsViolations = [];
for (const file of tsFiles) {
  const raw = readFileSync(file, 'utf8');
  const rawLines = raw.split(/\r?\n/);
  const codeLines = stripCommentsAndStrings(raw, false).split('\n');
  codeLines.forEach((codeLine, idx) => {
    if (/\bparseFloat\s*\(/.test(codeLine)) {
      tsViolations.push(`${relative(rootDir, file)}:${idx + 1}: ${(rawLines[idx] ?? '').trim()}`);
    }
  });
}

if (tsViolations.length > 0) {
  console.error('❌ PR Gatekeeping Rule 1 FAILED: parseFloat() detected in TypeScript/TSX:');
  for (const v of tsViolations) console.error(`  - ${v}`);
  process.exit(1);
}

// Rule 1C: Mandatory i128 & BigInt intermediate rounding primitives
const mathI128Rust = readFileSync(
  join(packagesDir, 'core-engine/src/domains/math_i128.rs'),
  'utf8'
);
const fixedPointTs = readFileSync(
  join(packagesDir, 'shared-contracts/src/fixed-point.ts'),
  'utf8'
);
if (!mathI128Rust.includes('pub fn round_div_i128(numerator: i128, denominator: i128)')) {
  console.error('❌ PR Gatekeeping Rule 1 FAILED: Missing i128 round_div_i128 in math_i128.rs');
  process.exit(1);
}
if (!fixedPointTs.includes('export function roundDivBigInt(numerator: bigint, denominator: bigint)')) {
  console.error('❌ PR Gatekeeping Rule 1 FAILED: Missing BigInt roundDivBigInt in fixed-point.ts');
  process.exit(1);
}

// Rule 2: Contract Compatibility Check between Rust `lib.rs` and TypeScript `ipc-commands.ts` / `fixed-point.ts`
const sharedRust = readFileSync(join(packagesDir, 'shared-contracts/src/lib.rs'), 'utf8');
const sharedTs =
  fixedPointTs +
  '\n' +
  readFileSync(join(packagesDir, 'shared-contracts/src/ipc-commands.ts'), 'utf8');

const requiredContractSymbols = [
  'MilliUnit',
  'Satang',
  'MicroBaht',
  'BasisPoints',
  'BusinessProfile',
  'TaxMode',
  'ComponentRole',
  'ModifierMode',
];

for (const sym of requiredContractSymbols) {
  if (!sharedRust.includes(sym) || !sharedTs.includes(sym)) {
    console.error(
      `❌ PR Gatekeeping Rule 2 FAILED: Contract symbol '${sym}' out of sync between Rust and TypeScript`
    );
    process.exit(1);
  }
}

// Rule 2B: Generated HTTP API Route Contracts & Typed Frontend Transport Wiring
const generatedApiRoutesPath = join(packagesDir, 'shared-contracts/src/api-routes.generated.ts');
if (!existsSync(generatedApiRoutesPath)) {
  console.error(
    "❌ PR Gatekeeping Rule 2B FAILED: Missing packages/shared-contracts/src/api-routes.generated.ts (run 'npm run sync:contracts')."
  );
  process.exit(1);
}
const generatedApiRoutesTs = readFileSync(generatedApiRoutesPath, 'utf8');
if (!generatedApiRoutesTs.includes('export interface PosApiEndpointMap')) {
  console.error(
    '❌ PR Gatekeeping Rule 2B FAILED: api-routes.generated.ts is missing PosApiEndpointMap.'
  );
  process.exit(1);
}
const posTransportTs = readFileSync(
  join(packagesDir, 'ui-presentation/src/app/api/pos-transport.ts'),
  'utf8'
);
if (
  !posTransportTs.includes('api-routes.generated.ts') ||
  !posTransportTs.includes('PosApiEndpointMap')
) {
  console.error(
    '❌ PR Gatekeeping Rule 2B FAILED: pos-transport.ts must import PosApiEndpointMap from api-routes.generated.ts.'
  );
  process.exit(1);
}

// Rule 3: Schema Checksum Lock across ALL migrations (0001..0004)
const migrationsDir = join(packagesDir, 'core-engine/migrations');
const lockedMigrations = [
  { sql: '0001_initial_v3_1_schema.sql', sha: '0001_initial_v3_1_schema.sha256', tables: 34, triggers: 4 },
  { sql: '0002_construction_materials.sql', sha: '0002_construction_materials.sha256', tables: 19, triggers: 10 },
  { sql: '0003_cloud_outbox_and_staff_scanner.sql', sha: '0003_cloud_outbox_and_staff_scanner.sha256', tables: 4, triggers: 0 },
  { sql: '0004_ar_active_slip_locks.sql', sha: '0004_ar_active_slip_locks.sha256', tables: 2, triggers: 2 },
];
const knownMigrationSqls = new Set(lockedMigrations.map((m) => m.sql));
for (const entry of readdirSync(migrationsDir)) {
  if (entry.endsWith('.sql') && !knownMigrationSqls.has(entry)) {
    console.error(
      `❌ PR Gatekeeping Rule 3 FAILED: Unregistered SQL migration ${entry} missing checksum lock.`
    );
    process.exit(1);
  }
}
let primarySchemaChecksum = '';
for (const mig of lockedMigrations) {
  const sqlText = readFileSync(join(migrationsDir, mig.sql), 'utf8').replace(/\r\n/g, '\n');
  const shaPath = join(migrationsDir, mig.sha);
  if (!existsSync(shaPath)) {
    console.error(
      `❌ PR Gatekeeping Rule 3 FAILED: Missing checksum lock file ${mig.sha} (run 'npm run verify:schema').`
    );
    process.exit(1);
  }
  const expectedChecksum = readFileSync(shaPath, 'utf8').trim().split(/\s+/)[0];
  const actualChecksum = createHash('sha256').update(sqlText).digest('hex');
  if (actualChecksum !== expectedChecksum) {
    console.error(
      `❌ PR Gatekeeping Rule 3 FAILED: Schema checksum mismatch for ${mig.sql} (expected ${expectedChecksum}, got ${actualChecksum})`
    );
    process.exit(1);
  }
  const foundTables = [...sqlText.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z0-9_]+)/gi)].length;
  const foundTriggers = [...sqlText.matchAll(/CREATE\s+TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z0-9_]+)/gi)].length;
  if (foundTables !== mig.tables || foundTriggers !== mig.triggers) {
    console.error(
      `❌ PR Gatekeeping Rule 3 FAILED: ${mig.sql} table/trigger count mismatch (expected ${mig.tables}/${mig.triggers}, got ${foundTables}/${foundTriggers})`
    );
    process.exit(1);
  }
  if (mig.sql === '0001_initial_v3_1_schema.sql') {
    primarySchemaChecksum = actualChecksum;
  }
}

console.log(
  '✅ PR Gatekeeping Rule 1 PASSED: Zero f32/f64/parseFloat & i128/BigInt math verified across',
  rustFiles.length,
  'Rust files and',
  tsFiles.length,
  'TS/TSX files.'
);
console.log(
  '✅ PR Gatekeeping Rule 2 PASSED: Rust <-> TypeScript shared-contracts & generated HTTP API route map (api-routes.generated.ts <-> pos-transport.ts) verified:',
  requiredContractSymbols.join(', ')
);
console.log(
  '✅ PR Gatekeeping Rule 3 PASSED: All 4 SQLite Schema Migrations SHA-256 & Table/Trigger Locks verified (0001:',
  primarySchemaChecksum,
  ')'
);

// Rule 4: SQLCipher Enforcement Check across Root Cargo.toml, all member Cargo.toml files, and Cargo.lock
const rootCargoToml = readFileSync(join(rootDir, 'Cargo.toml'), 'utf8');
const rusqliteLine = rootCargoToml
  .split(/\r?\n/)
  .find((l) => /^\s*rusqlite\s*=/.test(l));
if (!rusqliteLine || !rusqliteLine.includes('bundled-sqlcipher') || /"bundled"/.test(rusqliteLine)) {
  console.error(
    '❌ PR Gatekeeping Rule 4 FAILED: Root Cargo.toml rusqlite dependency MUST enable "bundled-sqlcipher" and NOT plain "bundled".'
  );
  process.exit(1);
}
const memberCargoPaths = [
  ...readdirSync(packagesDir)
    .map((dir) => join(packagesDir, dir, 'Cargo.toml'))
    .filter((p) => existsSync(p)),
  join(rootDir, 'src-tauri/Cargo.toml'),
];
for (const memberCargoPath of memberCargoPaths) {
  const memberToml = readFileSync(memberCargoPath, 'utf8');
  for (const line of memberToml.split(/\r?\n/)) {
    const code = line.split('#')[0] ?? '';
    if (/\brusqlite\b/.test(code) && /"bundled"/.test(code)) {
      console.error(
        `❌ PR Gatekeeping Rule 4 FAILED: ${relative(rootDir, memberCargoPath)} must NOT enable plain rusqlite "bundled": ${code.trim()}`
      );
      process.exit(1);
    }
  }
}
const cargoLockPath = join(rootDir, 'Cargo.lock');
if (!existsSync(cargoLockPath)) {
  console.error('❌ PR Gatekeeping Rule 4 FAILED: Missing Cargo.lock for SQLCipher dependency verification.');
  process.exit(1);
}
const cargoLock = readFileSync(cargoLockPath, 'utf8');
const libsqliteBlockMatch = cargoLock.match(
  /\[\[package\]\]\r?\nname = "libsqlite3-sys"[\s\S]*?(?=\r?\n\[\[package\]\]|\s*$)/
);
if (
  !libsqliteBlockMatch ||
  !libsqliteBlockMatch[0].includes('"aes"') ||
  !libsqliteBlockMatch[0].includes('"hmac"') ||
  !libsqliteBlockMatch[0].includes('"pbkdf2"')
) {
  console.error(
    '❌ PR Gatekeeping Rule 4 FAILED: Cargo.lock libsqlite3-sys package does not resolve SQLCipher crypto crates (aes/hmac/pbkdf2).'
  );
  process.exit(1);
}
console.log(
  '✅ PR Gatekeeping Rule 4 PASSED: SQLCipher static encryption verified in Root Cargo.toml, all member manifests, and Cargo.lock.'
);

// Rule 5A: v4.0 Single-Binary IP Protection & Zero-Node Desktop Shell Guard
const tauriCargo = readFileSync(join(rootDir, 'src-tauri/Cargo.toml'), 'utf8');
const tauriCargoCodeOnly = tauriCargo
  .split(/\r?\n/)
  .map((l) => l.split('#')[0] ?? '')
  .join('\n');
if (/\bdevtools\b/.test(tauriCargoCodeOnly)) {
  console.error(
    '❌ PR Gatekeeping Rule 5 FAILED: src-tauri/Cargo.toml must NOT enable Tauri devtools feature.'
  );
  process.exit(1);
}
if (!tauriCargo.includes('rube-app-server')) {
  console.error(
    '❌ PR Gatekeeping Rule 5 FAILED: src-tauri/Cargo.toml must embed rube-app-server directly.'
  );
  process.exit(1);
}
const tauriMain = readFileSync(join(rootDir, 'src-tauri/src/main.rs'), 'utf8');
if (tauriMain.includes('node.exe') || tauriMain.includes('start-pos-app.ts')) {
  console.error(
    '❌ PR Gatekeeping Rule 5 FAILED: src-tauri/src/main.rs must NOT spawn Node.js or start-pos-app.ts.'
  );
  process.exit(1);
}
if (
  !tauriMain.includes('register_asynchronous_uri_scheme_protocol') ||
  !tauriMain.includes('rubeipc')
) {
  console.error(
    '❌ PR Gatekeeping Rule 5 FAILED: src-tauri/src/main.rs must register in-memory rubeipc custom protocol.'
  );
  process.exit(1);
}
const viteCfg = readFileSync(join(rootDir, 'packages/ui-presentation/vite.config.mjs'), 'utf8');
if (!/sourcemap\s*:\s*false/.test(viteCfg)) {
  console.error(
    '❌ PR Gatekeeping Rule 5 FAILED: vite.config.mjs must enforce sourcemap: false.'
  );
  process.exit(1);
}
const installerScript = readFileSync(join(rootDir, 'scripts/build-desktop-installer.ts'), 'utf8');
if (installerScript.includes("'node.exe'") || installerScript.includes("'start-pos-app.ts'")) {
  console.error(
    '❌ PR Gatekeeping Rule 5 FAILED: build-desktop-installer.ts must NOT stage node.exe or start-pos-app.ts.'
  );
  process.exit(1);
}

// Rule 5B (R5-03): Rust Embedded Guest & Staff Bundle Byte-Parity Guard (direct esbuild verification)
function assertExactAssetParity(label, expectedContent, rustAssetRelPath) {
  const rustAssetPath = join(rootDir, rustAssetRelPath);
  if (!existsSync(rustAssetPath)) {
    console.error(
      `❌ PR Gatekeeping Rule 5B FAILED: Missing Rust embedded asset ${rustAssetRelPath} (run 'npm run build:ui')`
    );
    process.exit(1);
  }
  const actualBuf = readFileSync(rustAssetPath);
  const expectedBuf = Buffer.isBuffer(expectedContent)
    ? expectedContent
    : Buffer.from(expectedContent, 'utf8');
  if (!actualBuf.equals(expectedBuf)) {
    console.error(
      `❌ PR Gatekeeping Rule 5B FAILED: ${label} out of sync with ${rustAssetRelPath} (expected ${expectedBuf.byteLength}B, got ${actualBuf.byteLength}B). Run 'npm run build:ui' to resync.`
    );
    process.exit(1);
  }
}

const guestBuild = await esbuild.build({
  entryPoints: [join(packagesDir, 'ui-presentation/src/guest-app/guest-app-main.ts')],
  bundle: true,
  write: false,
  format: 'iife',
  target: ['es2020'],
  platform: 'browser',
  minify: false,
  charset: 'utf8',
  logLevel: 'silent',
});
const expectedGuestJs = (guestBuild.outputFiles[0]?.text ?? '').replace(/<\/script/gi, '<\\/script');
assertExactAssetParity(
  'Guest Menu Client JS',
  expectedGuestJs,
  'packages/app-server/assets/guest-menu-client.js'
);

const guestCssSourceTs = readFileSync(
  join(packagesDir, 'ui-presentation/src/guest-app/guest-menu-styles.ts'),
  'utf8'
);
const guestCssMatch = guestCssSourceTs.match(
  /export const GUEST_MENU_CSS(?::\s*string)?\s*=\s*("(?:\\.|[^"\\])*");/
);
if (!guestCssMatch || !guestCssMatch[1]) {
  console.error(
    '❌ PR Gatekeeping Rule 5B FAILED: Unable to parse GUEST_MENU_CSS from guest-app/guest-menu-styles.ts'
  );
  process.exit(1);
}
assertExactAssetParity(
  'Guest Menu Styles CSS',
  JSON.parse(guestCssMatch[1]),
  'packages/app-server/assets/guest-menu-styles.css'
);

const staffBuild = await esbuild.build({
  entryPoints: [join(packagesDir, 'ui-presentation/src/staff-app/staff-app-main.ts')],
  bundle: true,
  write: false,
  format: 'iife',
  target: ['es2020'],
  platform: 'browser',
  minify: true,
  charset: 'utf8',
  logLevel: 'silent',
});
assertExactAssetParity(
  'Staff Scanner Client JS',
  Buffer.from(staffBuild.outputFiles[0]?.contents ?? new Uint8Array()),
  'packages/app-server/assets/staff-scanner-client.bundle.js'
);

console.log(
  '✅ PR Gatekeeping Rule 5 PASSED: Single-Binary v4.0 IP Hardening (Zero Node.js, rubeipc, no devtools, no sourcemaps) & Rust Embedded Asset Parity verified.'
);

// Rule 6: Zero Untyped `serde_json::json!` in Axum Routes & Zero Legacy TS Backend Files
const axumRouteFiles = walkFiles(join(packagesDir, 'app-server/src/routes'), ['.rs']);
const untypedJsonViolations = [];
for (const file of axumRouteFiles) {
  const raw = readFileSync(file, 'utf8');
  const rawLines = raw.split(/\r?\n/);
  const codeLines = stripCommentsAndStrings(raw, true).split('\n');
  codeLines.forEach((codeLine, idx) => {
    if (/\bserde_json::json!\s*\(/.test(codeLine)) {
      untypedJsonViolations.push(
        `${relative(rootDir, file)}:${idx + 1}: ${(rawLines[idx] ?? '').trim()}`
      );
    }
  });
}
if (untypedJsonViolations.length > 0) {
  console.error(
    '❌ PR Gatekeeping Rule 6A FAILED: Untyped serde_json::json!(...) detected in Axum routes (use typed structs in packages/app-server/src/api_contracts/):'
  );
  for (const v of untypedJsonViolations) console.error(`  - ${v}`);
  process.exit(1);
}

const legacyTsViolations = [
  ...walkFiles(join(packagesDir, 'core-engine/src/runtime'), ['.ts', '.tsx']),
  ...walkFiles(join(packagesDir, 'ui-presentation/src/server'), ['.ts', '.tsx']),
  ...(existsSync(join(rootDir, 'scripts/start-pos-app.ts'))
    ? [join(rootDir, 'scripts/start-pos-app.ts')]
    : []),
];
if (legacyTsViolations.length > 0) {
  console.error(
    '❌ PR Gatekeeping Rule 6B FAILED: Legacy TypeScript backend files detected (Pure Rust single-stack policy):'
  );
  for (const f of legacyTsViolations) console.error(`  - ${relative(rootDir, f)}`);
  process.exit(1);
}

console.log(
  '✅ PR Gatekeeping Rule 6 PASSED: Zero serde_json::json! across',
  axumRouteFiles.length,
  'Axum route files & Zero legacy TS backend files (Pure Rust Single-Stack verified).'
);
