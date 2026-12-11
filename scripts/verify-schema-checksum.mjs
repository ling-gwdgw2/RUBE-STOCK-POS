import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const MIGRATIONS_DIR = resolve('packages/core-engine/migrations');

const LOCKED_MIGRATIONS = [
  {
    sqlFile: '0001_initial_v3_1_schema.sql',
    checksumFile: '0001_initial_v3_1_schema.sha256',
    expectedTables: 34,
    expectedTriggers: 4,
    immutableLock: true,
  },
  {
    sqlFile: '0002_construction_materials.sql',
    checksumFile: '0002_construction_materials.sha256',
    expectedTables: 19,
    expectedTriggers: 10,
    immutableLock: false,
  },
  {
    sqlFile: '0003_cloud_outbox_and_staff_scanner.sql',
    checksumFile: '0003_cloud_outbox_and_staff_scanner.sha256',
    expectedTables: 4,
    expectedTriggers: 0,
    immutableLock: false,
  },
  {
    sqlFile: '0004_ar_active_slip_locks.sql',
    checksumFile: '0004_ar_active_slip_locks.sha256',
    expectedTables: 2,
    expectedTriggers: 2,
    immutableLock: false,
  },
];

const shouldUpdate = process.argv.includes('--update');

// Reject unregistered *.sql files so new migrations cannot bypass checksum & trigger locks
const registeredSqlSet = new Set(LOCKED_MIGRATIONS.map((m) => m.sqlFile));
const actualSqlFiles = readdirSync(MIGRATIONS_DIR)
  .filter((name) => name.endsWith('.sql'))
  .sort();
for (const sqlName of actualSqlFiles) {
  if (!registeredSqlSet.has(sqlName)) {
    throw new Error(
      `Unregistered SQL migration detected: ${sqlName}. Register it in scripts/verify-schema-checksum.mjs and scripts/verify-pr-gatekeeping.mjs.`
    );
  }
}

for (const spec of LOCKED_MIGRATIONS) {
  const sqlPath = join(MIGRATIONS_DIR, spec.sqlFile);
  const checksumPath = join(MIGRATIONS_DIR, spec.checksumFile);

  // Normalize CRLF -> LF so SHA-256 is deterministic across Windows and Linux/macOS
  const sqlContent = readFileSync(sqlPath, 'utf8').replace(/\r\n/g, '\n');
  const sha256Hex = createHash('sha256').update(sqlContent).digest('hex');

  if (shouldUpdate || (!spec.immutableLock && !existsSync(checksumPath))) {
    writeFileSync(checksumPath, `${sha256Hex}  ${spec.sqlFile}\n`, 'utf8');
  } else {
    if (!existsSync(checksumPath)) {
      throw new Error(`Missing schema checksum lock file: ${checksumPath}`);
    }
    const recordedLine = readFileSync(checksumPath, 'utf8').trim();
    const recordedHash = recordedLine.split(/\s+/)[0];
    if (recordedHash !== sha256Hex) {
      throw new Error(
        `Schema SHA-256 mismatch for ${spec.sqlFile}! Expected ${recordedHash} from ${spec.checksumFile}, but computed ${sha256Hex}`
      );
    }
  }

  const tableMatches = [
    ...sqlContent.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z0-9_]+)/gi),
  ].map((m) => m[1]);
  const triggerMatches = [
    ...sqlContent.matchAll(/CREATE\s+TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z0-9_]+)/gi),
  ].map((m) => m[1]);

  console.log(`[${spec.sqlFile}] Schema Checksum (SHA-256): ${sha256Hex}`);
  console.log(`  Tables Found (${tableMatches.length}): ${tableMatches.join(', ')}`);
  console.log(
    `  Triggers Found (${triggerMatches.length}): ${triggerMatches.length > 0 ? triggerMatches.join(', ') : '(none)'}`
  );

  if (tableMatches.length !== spec.expectedTables) {
    throw new Error(
      `Expected exactly ${spec.expectedTables} CREATE TABLE statements in ${spec.sqlFile}, found ${tableMatches.length}`
    );
  }
  if (triggerMatches.length !== spec.expectedTriggers) {
    throw new Error(
      `Expected exactly ${spec.expectedTriggers} immutable triggers in ${spec.sqlFile}, found ${triggerMatches.length}`
    );
  }
}
