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

function ensureColumnExists(
  writerConn: DatabaseSync,
  tableName: string,
  columnName: string,
  columnDefSql: string
): void {
  const cols = writerConn.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{
    name?: string;
  }>;
  if (!cols.some((c) => c.name === columnName)) {
    writerConn.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDefSql}`);
  }
}

function tableExists(writerConn: DatabaseSync, tableName: string): boolean {
  const row = writerConn
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(tableName) as { name?: string } | undefined;
  return Boolean(row?.name);
}

export class ConstructionSchemaExtension {
  public static ensureTablesOnWriter(writerConn: DatabaseSync): void {
    // Upgrade pre-existing v3.2 DBs safely before applying updated 0002 indexes/triggers:
    if (tableExists(writerConn, 'delivery_orders')) {
      ensureColumnExists(writerConn, 'delivery_orders', 'idempotency_key', 'TEXT');
    }
    if (tableExists(writerConn, 'ar_payments')) {
      ensureColumnExists(writerConn, 'ar_payments', 'idempotency_key', 'TEXT');
    }
    if (tableExists(writerConn, 'sales_returns')) {
      ensureColumnExists(writerConn, 'sales_returns', 'idempotency_key', 'TEXT');
    }
    if (tableExists(writerConn, 'variant_price_tiers')) {
      // Deduplicate any legacy NULL uom_pack_id duplicates before creating idx_price_tiers_uniq_norm
      writerConn.exec(
        `DELETE FROM variant_price_tiers
         WHERE rowid NOT IN (
           SELECT MAX(rowid)
           FROM variant_price_tiers
           GROUP BY variant_id, COALESCE(uom_pack_id, ''), price_tier, min_qty_milli
         )`
      );
    }

    const ddl = loadConstructionExtensionDdl();
    writerConn.exec(ddl);
  }
}
