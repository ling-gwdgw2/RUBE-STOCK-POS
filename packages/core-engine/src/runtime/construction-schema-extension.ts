/**
 * RUBE-STOCK-POS v3.2 Construction Materials Additive Schema Loader (`construction-schema-extension.ts`)
 *
 * Security & Schema Guardrails:
 * 1. NEVER modifies `0001_initial_v3_1_schema.sql` or `schema_migrations` (preserves PR Gatekeeping Rule 3
 *    and `Phase 10A` / `Phase 4` migration assertions).
 * 2. Loads `migrations/0002_construction_materials.sql` idempotently via `CREATE TABLE IF NOT EXISTS`
 *    and `CREATE TRIGGER IF NOT EXISTS` on the single writer connection during pool bootstrap.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

let cachedExtensionDdl: string | null = null;

function loadConstructionExtensionDdl(): string {
  if (cachedExtensionDdl !== null) {
    return cachedExtensionDdl;
  }
  const sqlPath = resolve(
    import.meta.dirname ?? resolve('packages/core-engine/src/runtime'),
    '../../migrations/0002_construction_materials.sql'
  );
  cachedExtensionDdl = readFileSync(sqlPath, 'utf8').replace(/\r\n/g, '\n');
  return cachedExtensionDdl;
}

export class ConstructionSchemaExtension {
  public static ensureTablesOnWriter(writerConn: DatabaseSync): void {
    const ddl = loadConstructionExtensionDdl();
    writerConn.exec(ddl);
  }
}
