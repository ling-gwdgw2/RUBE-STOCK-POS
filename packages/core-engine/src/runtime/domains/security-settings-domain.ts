/**
 * RUBE-STOCK-POS v3.1 SQLite Domain Repository: SecuritySettingsDomain
 * Extracted from sqlite-engine.ts (Stage R3).
 */

import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type BasisPoints, type TaxMode } from '../../../../shared-contracts/src/fixed-point.ts';
import {
  type CashRoundingStepMajor,
  type CountryCode,
  type CurrencyCode,
  type FiscalConfigDto,
  type FxRatesConfigDto,
  type LaoQrVerificationPolicy,
  type LocaleCode,
  getCurrencyDecimals,
  getCurrencySymbol,
  getDefaultFiscalConfigForCountry,
  normalizeCashRoundingStepMajor,
  normalizeCountryCode,
  normalizeCurrencyCode,
  normalizeFxRatesConfig,
  normalizeLaoQrVerificationPolicy,
  normalizeLocaleCode,
  normalizeScalePriceEmbeddedMultiplier,
} from '../../../../shared-contracts/src/currency.ts';
import {
  type BusinessProfile,
  type PosShiftDto,
  type UserRole,
} from '../../../../shared-contracts/src/ipc-commands.ts';
import {
  SEED_BOM_EDGES,
  SEED_MODIFIERS,
  SEED_VARIANTS,
} from '../../../../shared-contracts/src/mocks/mock-ipc-bridge.ts';
import type { SqliteReadWritePoolEngine } from '../sqlite-engine.ts';
import {
  type FirstRunOnboardingInput,
  type SchemaUpgradeInput,
  type SchemaUpgradeResult,
  type SecurityAuditLogEntryDto,
  type StaffUserDto,
  type StoreIdentitySettingsDto,
} from './engine-types.ts';

export class SecuritySettingsDomain {
  private readonly host: SqliteReadWritePoolEngine;

  constructor(host: SqliteReadWritePoolEngine) {
    this.host = host;
  }

  public async triggerEmergencyUpsWalCheckpoint(
    terminalId = 'POS-TERM-01'
  ): Promise<{ walCheckpointed: true; auditLogId: number }> {
    return this.host.enqueueWriterTask(() => {
      this.host.writerConn.exec('BEGIN IMMEDIATE TRANSACTION;');
      let auditLogId: number;
      try {
        const res = this.host.writerConn
          .prepare(
            `INSERT INTO security_audit_logs (
               event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
             ) VALUES ('UPS_EMERGENCY_WAL_CHECKPOINT', 'USR-OWNER-01', ?, 'WAL_JOURNAL', 'AC_ONLINE', 'ON_BATTERY_TRUNCATED')`
          )
          .run(terminalId);
        auditLogId = Number(res.lastInsertRowid);
        this.host.writerConn.exec('COMMIT;');
      } catch (err) {
        try {
          this.host.writerConn.exec('ROLLBACK;');
        } catch {
          // ignore rollback error
        }
        throw err;
      }

      // Run checkpoint after COMMIT inside the same serialized writerQueue task
      this.host.writerConn.exec('PRAGMA wal_checkpoint(TRUNCATE);');

      return {
        walCheckpointed: true,
        auditLogId,
      };
    });
  }

  public async exportEncryptedUsbBackupWithRingBuffer(
    usbBackupDir: string,
    shiftNumber: string
  ): Promise<{
    writtenBackupPath: string;
    evictedOldestBackupPath: string | null;
    retainedBackupsCount: number;
    cleanedOrphanedPartFilesCount: number;
  }> {
    return this.host.enqueueWriterTask(() => {
      mkdirSync(usbBackupDir, { recursive: true });

      // Clean up any orphaned `.part` files left behind if a USB drive was yanked during a prior backup
      const orphanedParts = readdirSync(usbBackupDir).filter((name) => name.endsWith('.part'));
      let cleanedOrphanedPartFilesCount = 0;
      for (const partName of orphanedParts) {
        unlinkSync(join(usbBackupDir, partName));
        cleanedOrphanedPartFilesCount++;
      }

      const finalFilename = `rube_backup_${shiftNumber}.db.enc`;
      const finalPath = join(usbBackupDir, finalFilename);
      const partPath = join(usbBackupDir, `${finalFilename}.part`);

      let dbBytes: Buffer;
      if (this.host.dbPath === ':memory:') {
        dbBytes = Buffer.from(`SQLCIPHER_ENC_SNAPSHOT:${shiftNumber}:${Date.now()}`, 'utf8');
      } else {
        const rawSnapPath = join(usbBackupDir, `.tmp_vacuum_${randomUUID()}.part`);
        try {
          this.host.writerConn.exec(`VACUUM INTO '${rawSnapPath.replace(/'/g, "''")}';`);
          dbBytes = readFileSync(rawSnapPath);
        } finally {
          try {
            unlinkSync(rawSnapPath);
          } catch {
            // ignore if temp snapshot was not created
          }
        }
      }
      const encryptedPayload = this.host.encryptUsbBackupPayload(
        dbBytes,
        this.host.rawHexKey64
      );

      const fd = openSync(partPath, 'w');
      try {
        writeSync(fd, encryptedPayload);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }

      renameSync(partPath, finalPath);

      const completedFiles = readdirSync(usbBackupDir)
        .filter((name) => name.startsWith('rube_backup_') && name.endsWith('.db.enc'))
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));

      let evictedOldestBackupPath: string | null = null;
      const maxRingBufferShifts = 14;
      if (completedFiles.length > maxRingBufferShifts) {
        const toRemove = completedFiles.slice(0, completedFiles.length - maxRingBufferShifts);
        for (const oldName of toRemove) {
          const oldFullPath = join(usbBackupDir, oldName);
          unlinkSync(oldFullPath);
          evictedOldestBackupPath = oldFullPath;
        }
      }

      const retainedBackupsCount = readdirSync(usbBackupDir).filter(
        (name) => name.startsWith('rube_backup_') && name.endsWith('.db.enc')
      ).length;

      return {
        writtenBackupPath: finalPath,
        evictedOldestBackupPath,
        retainedBackupsCount,
        cleanedOrphanedPartFilesCount,
      };
    });
  }

  public computeProtectedConfigHmacHex(key: string, value: string): string {
    return createHmac('sha256', Buffer.from(this.host.rawHexKey64, 'utf8'))
      .update(`RUBE-PROTECTED-CONFIG-V1:${key}:${value}`, 'utf8')
      .digest('hex');
  }

  public upsertProtectedStoreConfigOnDb(
    db: DatabaseSync,
    input: {
      key: string;
      value: string;
      hmacSignatureHex: string;
      updatedByUserId: string;
      terminalId?: string;
    }
  ): { key: string; value: string; hmacSignatureHex: string; auditLogId: number } {
    const existing = db
      .prepare(`SELECT value FROM store_config WHERE key = ?`)
      .get(input.key) as { value?: string } | undefined;

    db.prepare(
      `INSERT INTO store_config (key, value, is_protected, hmac_signature_hex, updated_by, updated_at)
       VALUES (?, ?, 1, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         is_protected = 1,
         hmac_signature_hex = excluded.hmac_signature_hex,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`
    ).run(input.key, input.value, input.hmacSignatureHex, input.updatedByUserId);

    const auditRes = db
      .prepare(
        `INSERT INTO security_audit_logs (
           event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
         ) VALUES ('PROTECTED_STORE_CONFIG_UPDATED', ?, ?, ?, ?, ?)`
      )
      .run(
        input.updatedByUserId,
        input.terminalId ?? 'POS-TERM-01',
        input.key,
        existing?.value ?? 'NULL',
        input.value
      );

    return {
      key: input.key,
      value: input.value,
      hmacSignatureHex: input.hmacSignatureHex,
      auditLogId: Number(auditRes.lastInsertRowid),
    };
  }

  public async setProtectedStoreConfig(input: {
    key: string;
    value: string;
    updatedByUserId: string;
    terminalId?: string;
  }): Promise<{ key: string; value: string; hmacSignatureHex: string; auditLogId: number }> {
    const hmacSignatureHex = this.computeProtectedConfigHmacHex(input.key, input.value);

    return this.host.executeWriteImmediate((db) =>
      this.upsertProtectedStoreConfigOnDb(db, {
        ...input,
        hmacSignatureHex,
      })
    );
  }

  public getVerifiedProtectedStoreConfig(key: string): string | null {
    return this.host.executeRead((db) => {
      const row = db
        .prepare(
          `SELECT value, is_protected, hmac_signature_hex
           FROM store_config
           WHERE key = ?`
        )
        .get(key) as
        | { value: string; is_protected: number; hmac_signature_hex: string | null }
        | undefined;

      if (!row) {
        return null;
      }

      if (Number(row.is_protected) === 1) {
        if (!row.hmac_signature_hex) {
          throw new Error(
            `Security Tamper Alert: Missing HMAC-SHA256 signature on protected store_config key '${key}'`
          );
        }
        const expectedHmacHex = this.computeProtectedConfigHmacHex(key, row.value);
        const actualBuf = Buffer.from(row.hmac_signature_hex, 'hex');
        const expectedBuf = Buffer.from(expectedHmacHex, 'hex');
        if (
          actualBuf.length !== expectedBuf.length ||
          !timingSafeEqual(actualBuf, expectedBuf)
        ) {
          throw new Error(
            `Security Tamper Alert: HMAC signature mismatch on store_config key '${key}'`
          );
        }
      }

      return row.value;
    });
  }

  public async setBusinessProfileMode(
    profile: BusinessProfile,
    updatedByUserId = 'USR-OWNER-01'
  ): Promise<{ profile: BusinessProfile; hmacSignatureHex: string; auditLogId: number }> {
    if (
      profile !== 'RETAIL' &&
      profile !== 'HOSPITALITY' &&
      profile !== 'HYBRID' &&
      profile !== 'CONSTRUCTION'
    ) {
      throw new Error(`Invalid BusinessProfile mode: ${String(profile)}`);
    }
    const res = await this.setProtectedStoreConfig({
      key: 'business_profile',
      value: profile,
      updatedByUserId,
    });
    const fiscal = this.getFiscalConfig();
    await this.host.executeWriteImmediate((db) => {
      this.ensureBaselineCategoriesForProfileOnDb(db, profile, fiscal.countryCode);
    });
    return {
      profile,
      hmacSignatureHex: res.hmacSignatureHex,
      auditLogId: res.auditLogId,
    };
  }

  public getVerifiedBusinessProfileMode(): BusinessProfile {
    const val = this.getVerifiedProtectedStoreConfig('business_profile') ?? 'HYBRID';
    if (
      val !== 'RETAIL' &&
      val !== 'HOSPITALITY' &&
      val !== 'HYBRID' &&
      val !== 'CONSTRUCTION'
    ) {
      throw new Error(`Invalid stored business_profile value: ${val}`);
    }
    return val;
  }

  public async executeFiveStepSchemaUpgrade(
    input: SchemaUpgradeInput
  ): Promise<SchemaUpgradeResult> {
    const normalizedSql = input.sqlDdl.replace(/\r\n/g, '\n');
    const checksum = createHash('sha256').update(normalizedSql).digest('hex');
    const transactionalDdl = normalizedSql
      .replace(/^\s*PRAGMA\s+[^;]+;\s*$/gim, '')
      .replace(
        /^\s*BEGIN(?:\s+(?:DEFERRED|IMMEDIATE|EXCLUSIVE))?(?:\s+TRANSACTION)?\s*;\s*$/gim,
        ''
      )
      .replace(/^\s*COMMIT(?:\s+TRANSACTION)?\s*;\s*$/gim, '');
    const startMs = Date.now();

    return this.host.enqueueWriterTask((): SchemaUpgradeResult => {
      // Step 1: Quiesce & Cold Snapshot (`PRAGMA wal_checkpoint(TRUNCATE);`)
      const ckptRow = this.host.writerConn.prepare('PRAGMA wal_checkpoint(TRUNCATE);').get() as
        | { busy?: number; log?: number; checkpointed?: number }
        | undefined;

      let snapshotPath: string | null = null;
      if (input.snapshotDir) {
        mkdirSync(input.snapshotDir, { recursive: true });
        snapshotPath = join(
          input.snapshotDir,
          `rube_pre_migration_v${input.version}.db.bak`
        );
        const partPath = `${snapshotPath}.part`;
        try {
          unlinkSync(partPath);
        } catch {
          // ignore if no stale .part exists
        }
        if (this.host.dbPath === ':memory:') {
          const dbBytes = Buffer.from(`PRE_MIGRATION_V${input.version}:${Date.now()}`, 'utf8');
          const fd = openSync(partPath, 'w');
          try {
            writeSync(fd, dbBytes);
            fsyncSync(fd);
          } finally {
            closeSync(fd);
          }
        } else if (
          Number(ckptRow?.busy ?? 1) === 0 &&
          Number(ckptRow?.log ?? -1) >= 0 &&
          Number(ckptRow?.log ?? -1) === Number(ckptRow?.checkpointed ?? -2)
        ) {
          const dbBytes = readFileSync(this.host.dbPath);
          const fd = openSync(partPath, 'w');
          try {
            writeSync(fd, dbBytes);
            fsyncSync(fd);
          } finally {
            closeSync(fd);
          }
        } else {
          // Active readers prevented full WAL truncation: VACUUM INTO includes 100% of WAL frames atomically
          try {
            this.host.writerConn.exec(`VACUUM INTO '${partPath.replace(/'/g, "''")}';`);
          } catch (err) {
            try {
              unlinkSync(partPath);
            } catch {
              // ignore cleanup failure
            }
            throw err;
          }
        }
        renameSync(partPath, snapshotPath);
      }

      // Step 2: Disable Foreign Keys OUTSIDE transaction
      this.host.writerConn.exec('PRAGMA foreign_keys = OFF;');

      let applied = false;
      let autoRolledBack = false;
      let errorMessage: string | undefined;

      try {
        // Step 3: Execute Transactional DDL & Foreign Key Check
        this.host.writerConn.exec('BEGIN EXCLUSIVE TRANSACTION;');
        this.host.writerConn.exec(transactionalDdl);

        const fkViolations = this.host.writerConn.prepare('PRAGMA foreign_key_check;').all();
        if (fkViolations.length > 0) {
          throw new Error(
            `Foreign key check failed during schema upgrade v${input.version}: ${JSON.stringify(fkViolations)}`
          );
        }

        const elapsedMs = Date.now() - startMs;
        this.host.writerConn
          .prepare(
            `INSERT INTO schema_migrations (version, name, checksum, execution_ms)
             VALUES (?, ?, ?, ?)`
          )
          .run(input.version, input.name, checksum, elapsedMs);

        this.host.writerConn
          .prepare(
            `INSERT INTO security_audit_logs (
               event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
             ) VALUES ('SCHEMA_MIGRATION_APPLIED', 'USR-OWNER-01', 'POS-TERM-01', ?, 'PREV_SCHEMA', ?)`
          )
          .run(input.name, `v${input.version}:${checksum.slice(0, 16)}`);

        this.host.writerConn.exec('COMMIT;');
        applied = true;
      } catch (err) {
        try {
          this.host.writerConn.exec('ROLLBACK;');
        } catch {
          // ignore if already rolled back
        }
        autoRolledBack = true;
        errorMessage = err instanceof Error ? err.message : String(err);
      } finally {
        // Step 4: Re-enable Foreign Keys unconditionally
        this.host.writerConn.exec('PRAGMA foreign_keys = ON;');
      }

      const fkStatusRow = this.host.writerConn.prepare('PRAGMA foreign_keys;').get() as
        | { foreign_keys?: number }
        | undefined;
      const foreignKeysEnabledAfter = Number(fkStatusRow?.foreign_keys ?? 0) === 1;

      return {
        applied,
        autoRolledBack,
        version: input.version,
        name: input.name,
        checksum,
        snapshotPath,
        foreignKeysEnabledAfter,
        ...(errorMessage ? { errorMessage } : {}),
      };
    });
  }

  public hashStaffPin(rawPin: string): string {
    const clean = rawPin.trim();
    if (!/^\d{4,8}$/.test(clean)) {
      throw new Error('Staff PIN must be 4 to 8 numeric digits');
    }
    const saltHex = randomBytes(16).toString('hex');
    const derivedHex = scryptSync(
      `RUBE-STAFF-PIN-V3.1:${clean}`,
      Buffer.from(saltHex, 'hex'),
      32,
      { N: 16384, r: 8, p: 1 }
    ).toString('hex');
    return `scrypt:pin:${saltHex}:${derivedHex}`;
  }

  private cachedDemoPinHashes: { owner: string; cashier: string; wh: string } | null = null;

  private getDemoSeedPinHashes(): { owner: string; cashier: string; wh: string } {
    if (!this.cachedDemoPinHashes) {
      this.cachedDemoPinHashes = {
        owner: this.hashStaffPin('999999'),
        cashier: this.hashStaffPin('111111'),
        wh: this.hashStaffPin('222222'),
      };
    }
    return this.cachedDemoPinHashes;
  }

  private matchesPinHash(rawPin: string, storedHash: string): boolean {
    const clean = rawPin.trim();
    if (!/^\d{4,8}$/.test(clean)) return false;

    if (storedHash.startsWith('scrypt:pin:')) {
      const parts = storedHash.split(':');
      if (parts.length !== 4 || !parts[2] || !parts[3]) return false;
      const saltHex = parts[2];
      const expectedHex = parts[3];
      const derived = scryptSync(
        `RUBE-STAFF-PIN-V3.1:${clean}`,
        Buffer.from(saltHex, 'hex'),
        32,
        { N: 16384, r: 8, p: 1 }
      );
      const expected = Buffer.from(expectedHex, 'hex');
      return derived.length === expected.length && timingSafeEqual(derived, expected);
    }

    const legacyDigest = createHash('sha256')
      .update(`RUBE-STAFF-PIN-V3.1:${clean}`, 'utf8')
      .digest('hex');
    const computedLegacy = `sha256:pin:${legacyDigest}`;
    const a = Buffer.from(computedLegacy, 'utf8');
    const b = Buffer.from(storedHash, 'utf8');
    return a.length === b.length && timingSafeEqual(a, b);
  }

  public listStaffUsers(): StaffUserDto[] {
    return this.host.executeRead((db) => {
      const rows = db
        .prepare(
          `SELECT id, username, display_name AS displayName, role, active, created_at AS createdAt
           FROM users
           ORDER BY CASE role
             WHEN 'OWNER' THEN 1
             WHEN 'MANAGER' THEN 2
             WHEN 'CASHIER' THEN 3
             WHEN 'WAREHOUSE' THEN 4
             ELSE 5
           END, id ASC`
        )
        .all() as Array<Record<string, unknown>>;

      return rows.map((r) => ({
        id: String(r.id),
        username: String(r.username),
        displayName: String(r.displayName),
        role: String(r.role) as UserRole,
        active: Number(r.active) === 1,
        createdAt: String(r.createdAt),
      }));
    });
  }

  public async authenticateStaffByPin(input: {
    pin: string;
    userId?: string | undefined;
    terminalId?: string | undefined;
  }): Promise<StaffUserDto> {
    const terminalId = input.terminalId ?? 'POS-TERM-01';
    const rows = this.host.executeRead((db) => {
      return input.userId
        ? (db
          .prepare(
            `SELECT id, username, display_name AS displayName, role, pin_hash AS pinHash, active, created_at AS createdAt
               FROM users WHERE id = ? AND active = 1`
          )
          .all(input.userId) as Array<Record<string, unknown>>)
        : (db
          .prepare(
            `SELECT id, username, display_name AS displayName, role, pin_hash AS pinHash, active, created_at AS createdAt
               FROM users WHERE active = 1`
          )
          .all() as Array<Record<string, unknown>>);
    });

    // Run CPU-intensive scryptSync outside writerQueue so concurrent PIN checks never block checkouts/warehouse writes
    const matched = rows.find((r) => this.matchesPinHash(input.pin, String(r.pinHash)));
    if (!matched) {
      await this.host.executeWriteImmediate((db) => {
        db.prepare(
          `INSERT INTO security_audit_logs (
             event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
           ) VALUES ('AUTH_PIN_FAILED', ?, ?, 'STAFF_SESSION', NULL, 'INVALID_PIN')`
        ).run(input.userId ?? null, terminalId);
      });
      throw new Error('HTTP 401 Invalid Staff PIN or inactive user');
    }

    const user: StaffUserDto = {
      id: String(matched.id),
      username: String(matched.username),
      displayName: String(matched.displayName),
      role: String(matched.role) as UserRole,
      active: Number(matched.active) === 1,
      createdAt: String(matched.createdAt),
    };

    await this.host.executeWriteImmediate((db) => {
      db.prepare(
        `INSERT INTO security_audit_logs (
           event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
         ) VALUES ('AUTH_PIN_SUCCESS', ?, ?, 'STAFF_SESSION', NULL, ?)`
      ).run(user.id, terminalId, `ROLE:${user.role}`);
    });

    return user;
  }

  public async upsertStaffUser(input: {
    id?: string | undefined;
    username: string;
    displayName: string;
    role: UserRole;
    pin?: string | undefined;
    active?: boolean | undefined;
    actorUserId?: string | undefined;
  }): Promise<StaffUserDto> {
    const id = input.id?.trim() || `USR-${randomUUID().slice(0, 8).toUpperCase()}`;
    const activeInt = input.active === false ? 0 : 1;
    const username = input.username.trim();
    const displayName = input.displayName.trim();
    if (!username || !displayName) {
      throw new Error('username and displayName are required');
    }

    await this.host.executeWriteImmediate((db) => {
      const existing = db
        .prepare(`SELECT id, pin_hash AS pinHash FROM users WHERE id = ?`)
        .get(id) as { id: string; pinHash: string } | undefined;

      const trimmedPin = input.pin?.trim() ?? '';
      if (!existing && !trimmedPin) {
        throw new Error(
          'HTTP 400 Bad Request: Staff PIN (4-8 digits) is required when creating a new staff user'
        );
      }
      const pinHash = trimmedPin
        ? this.hashStaffPin(trimmedPin)
        : existing!.pinHash;

      if (existing) {
        db.prepare(
          `UPDATE users SET username = ?, display_name = ?, role = ?, pin_hash = ?, active = ? WHERE id = ?`
        ).run(username, displayName, input.role, pinHash, activeInt, id);
      } else {
        db.prepare(
          `INSERT INTO users (id, username, display_name, role, pin_hash, active)
           VALUES (?, ?, ?, ?, ?, ?)`
        ).run(id, username, displayName, input.role, pinHash, activeInt);
      }

      db.prepare(
        `INSERT INTO security_audit_logs (
           event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
         ) VALUES ('STAFF_USER_UPSERTED', ?, 'POS-TERM-01', ?, NULL, ?)`
      ).run(input.actorUserId ?? 'USR-OWNER-01', id, `${username}:${input.role}:active=${activeInt}`);
    });

    const found = this.listStaffUsers().find((u) => u.id === id);
    if (!found) {
      throw new Error(`Failed to reload upserted staff user ${id}`);
    }
    return found;
  }

  public readRawStoreConfigOnDb(db: DatabaseSync, key: string): string | null {
    const row = db
      .prepare(`SELECT value, is_protected, hmac_signature_hex FROM store_config WHERE key = ?`)
      .get(key) as
      | { value: string; is_protected: number; hmac_signature_hex: string | null }
      | undefined;
    if (!row) return null;
    if (Number(row.is_protected) === 1) {
      // NEW-06: NEVER silently downgrade tampered protected store_config keys (e.g. country_code, vat_rate_bps, fx_rates_json)
      if (!row.hmac_signature_hex) {
        throw new Error(`Security Tamper Alert: Missing HMAC-SHA256 signature on protected store_config key '${key}'`);
      }
      const expected = this.computeProtectedConfigHmacHex(key, row.value);
      const a = Buffer.from(row.hmac_signature_hex, 'utf8');
      const b = Buffer.from(expected, 'utf8');
      if (a.length !== b.length || !timingSafeEqual(a, b)) {
        throw new Error(
          `Security Tamper Alert: HMAC-SHA256 signature verification failed for protected store_config key '${key}'`
        );
      }
    }
    return row.value;
  }

  public getFiscalConfigOnDb(db: DatabaseSync): FiscalConfigDto {
    const countryCode = normalizeCountryCode(this.readRawStoreConfigOnDb(db, 'country_code'));
    const defaults = getDefaultFiscalConfigForCountry(countryCode);
    const currencyCode = normalizeCurrencyCode(
      this.readRawStoreConfigOnDb(db, 'currency_code'),
      countryCode
    );
    const uiLocale = normalizeLocaleCode(
      this.readRawStoreConfigOnDb(db, 'ui_locale'),
      defaults.uiLocale
    );
    const receiptLocale = normalizeLocaleCode(
      this.readRawStoreConfigOnDb(db, 'receipt_locale'),
      defaults.receiptLocale
    );
    const rawVat = this.readRawStoreConfigOnDb(db, 'vat_rate_bps');
    const parsedVat = rawVat !== null && rawVat !== '' ? Number(rawVat) : defaults.vatRateBps;
    const vatRateBps =
      Number.isSafeInteger(parsedVat) && parsedVat >= 0 && parsedVat <= 5000
        ? parsedVat
        : defaults.vatRateBps;
    const rawTaxMode = this.readRawStoreConfigOnDb(db, 'default_tax_mode');
    const defaultTaxMode: TaxMode =
      rawTaxMode === 'NONE' || rawTaxMode === 'INCLUSIVE' || rawTaxMode === 'EXCLUSIVE'
        ? rawTaxMode
        : defaults.defaultTaxMode;
    const cashRoundingStepMajor = normalizeCashRoundingStepMajor(
      this.readRawStoreConfigOnDb(db, 'cash_rounding_step_major')
    );
    const scalePriceEmbeddedMultiplier = normalizeScalePriceEmbeddedMultiplier(
      this.readRawStoreConfigOnDb(db, 'scale_price_embedded_multiplier'),
      countryCode
    );
    const storeAddress = this.readRawStoreConfigOnDb(db, 'store_address') ?? '';
    const laoQrStaticTemplate = this.readRawStoreConfigOnDb(db, 'lao_qr_static_template') ?? '';
    const laoQrVerificationPolicy = normalizeLaoQrVerificationPolicy(
      this.readRawStoreConfigOnDb(db, 'lao_qr_verification_policy')
    );
    let parsedFxRaw: unknown = null;
    const rawFxJson = this.readRawStoreConfigOnDb(db, 'fx_rates_json');
    if (rawFxJson) {
      try {
        parsedFxRaw = JSON.parse(rawFxJson);
      } catch {
        parsedFxRaw = null;
      }
    }
    const fxRates = normalizeFxRatesConfig(parsedFxRaw, countryCode);

    return {
      countryCode,
      currencyCode,
      currencySymbol: getCurrencySymbol(currencyCode),
      currencyDecimals: getCurrencyDecimals(currencyCode),
      uiLocale,
      receiptLocale,
      vatRateBps,
      defaultTaxMode,
      cashRoundingStepMajor: currencyCode === 'LAK' ? cashRoundingStepMajor : 0,
      scalePriceEmbeddedMultiplier,
      storeAddress,
      laoQrStaticTemplate,
      laoQrVerificationPolicy,
      fxRates,
    };
  }

  public getFiscalConfig(): FiscalConfigDto {
    return this.host.executeRead((db) => this.getFiscalConfigOnDb(db));
  }

  private assertValidLaoQrStaticTemplateIfNonEmpty(rawTemplate: string): string {
    const trimmed = rawTemplate.trim();
    if (!trimmed) return '';
    if (!trimmed.startsWith('000201') || trimmed.length < 24) {
      throw new Error('HTTP 422 Invalid LAOQR static template: missing EMVCo header 000201');
    }
    const crcHeaderIdx = trimmed.length - 8;
    if (trimmed.slice(crcHeaderIdx, crcHeaderIdx + 4) !== '6304') {
      throw new Error('HTTP 422 Invalid LAOQR static template: missing CRC16 tag 6304');
    }
    const bodyForCrc = trimmed.slice(0, trimmed.length - 4);
    let crc = 0xffff;
    for (let i = 0; i < bodyForCrc.length; i++) {
      crc ^= bodyForCrc.charCodeAt(i) << 8;
      for (let bit = 0; bit < 8; bit++) {
        crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
      }
    }
    const expectedHex = crc.toString(16).toUpperCase().padStart(4, '0');
    const actualHex = trimmed.slice(trimmed.length - 4).toUpperCase();
    if (expectedHex !== actualHex) {
      throw new Error(
        `HTTP 422 Invalid LAOQR static template CRC16 (expected ${expectedHex}, got ${actualHex})`
      );
    }
    if (!trimmed.includes('5802LA')) {
      throw new Error('HTTP 422 Invalid LAOQR static template: country tag 58 must be LA');
    }
    return trimmed;
  }

  public async updateUiLocale(input: {
    uiLocale: LocaleCode;
    receiptLocale?: LocaleCode | undefined;
    updatedByUserId?: string | undefined;
  }): Promise<FiscalConfigDto> {
    const actor = input.updatedByUserId ?? 'USR-OWNER-01';
    const cleanUi = normalizeLocaleCode(input.uiLocale, 'th');
    const cleanReceipt = input.receiptLocale
      ? normalizeLocaleCode(input.receiptLocale, cleanUi)
      : undefined;

    await this.host.executeWriteImmediate((db) => {
      db.prepare(
        `INSERT INTO store_config (key, value, is_protected, updated_by, updated_at)
         VALUES ('ui_locale', ?, 0, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         ON CONFLICT(key) DO UPDATE SET
           value = excluded.value,
           updated_by = excluded.updated_by,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
      ).run(cleanUi, actor);
      if (cleanReceipt) {
        db.prepare(
          `INSERT INTO store_config (key, value, is_protected, updated_by, updated_at)
           VALUES ('receipt_locale', ?, 0, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
           ON CONFLICT(key) DO UPDATE SET
             value = excluded.value,
             updated_by = excluded.updated_by,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
        ).run(cleanReceipt, actor);
      }
    });
    return this.getFiscalConfig();
  }

  public async updateFiscalConfig(input: {
    countryCode?: CountryCode | undefined;
    currencyCode?: CurrencyCode | undefined;
    uiLocale?: LocaleCode | undefined;
    receiptLocale?: LocaleCode | undefined;
    vatRateBps?: BasisPoints | undefined;
    defaultTaxMode?: TaxMode | undefined;
    cashRoundingStepMajor?: CashRoundingStepMajor | undefined;
    scalePriceEmbeddedMultiplier?: number | undefined;
    storeAddress?: string | undefined;
    laoQrStaticTemplate?: string | undefined;
    laoQrVerificationPolicy?: LaoQrVerificationPolicy | undefined;
    fxRates?: Partial<FxRatesConfigDto> | undefined;
    updatedByUserId?: string | undefined;
  }): Promise<FiscalConfigDto> {
    const actor = input.updatedByUserId ?? 'USR-OWNER-01';
    const current = this.getFiscalConfig();
    const countryCode = input.countryCode
      ? normalizeCountryCode(input.countryCode)
      : current.countryCode;
    const countryChanged = countryCode !== current.countryCode;
    const defaultsForCountry = getDefaultFiscalConfigForCountry(countryCode);
    const currencyCode = input.currencyCode
      ? normalizeCurrencyCode(input.currencyCode, countryCode)
      : countryChanged
        ? defaultsForCountry.currencyCode
        : current.currencyCode;
    const uiLocale = input.uiLocale
      ? normalizeLocaleCode(input.uiLocale, defaultsForCountry.uiLocale)
      : countryChanged
        ? defaultsForCountry.uiLocale
        : current.uiLocale;
    const receiptLocale = input.receiptLocale
      ? normalizeLocaleCode(input.receiptLocale, defaultsForCountry.receiptLocale)
      : countryChanged
        ? defaultsForCountry.receiptLocale
        : current.receiptLocale;
    const vatRateBps =
      input.vatRateBps !== undefined
        ? Math.max(0, Math.min(5000, Math.round(Number(input.vatRateBps))))
        : countryChanged
          ? defaultsForCountry.vatRateBps
          : current.vatRateBps;
    const defaultTaxMode: TaxMode =
      input.defaultTaxMode === 'NONE' ||
        input.defaultTaxMode === 'INCLUSIVE' ||
        input.defaultTaxMode === 'EXCLUSIVE'
        ? input.defaultTaxMode
        : current.defaultTaxMode;
    const cashRoundingStepMajor =
      currencyCode === 'LAK'
        ? input.cashRoundingStepMajor !== undefined
          ? normalizeCashRoundingStepMajor(input.cashRoundingStepMajor)
          : current.cashRoundingStepMajor
        : 0;
    const scalePriceEmbeddedMultiplier =
      input.scalePriceEmbeddedMultiplier !== undefined
        ? normalizeScalePriceEmbeddedMultiplier(input.scalePriceEmbeddedMultiplier, countryCode)
        : countryChanged
          ? defaultsForCountry.scalePriceEmbeddedMultiplier
          : current.scalePriceEmbeddedMultiplier;
    const storeAddress =
      input.storeAddress !== undefined ? input.storeAddress.trim() : current.storeAddress;
    const laoQrStaticTemplate =
      input.laoQrStaticTemplate !== undefined
        ? this.assertValidLaoQrStaticTemplateIfNonEmpty(input.laoQrStaticTemplate)
        : current.laoQrStaticTemplate;
    const laoQrVerificationPolicy =
      input.laoQrVerificationPolicy !== undefined
        ? normalizeLaoQrVerificationPolicy(input.laoQrVerificationPolicy)
        : current.laoQrVerificationPolicy;
    const fxRates = normalizeFxRatesConfig(
      input.fxRates ? { ...current.fxRates, ...input.fxRates } : current.fxRates,
      countryCode
    );

    const protectedPairs: Array<[string, string]> = [
      ['country_code', countryCode],
      ['currency_code', currencyCode],
      ['vat_rate_bps', String(vatRateBps)],
      ['default_tax_mode', defaultTaxMode],
      ['cash_rounding_step_major', String(cashRoundingStepMajor)],
      ['scale_price_embedded_multiplier', String(scalePriceEmbeddedMultiplier)],
      ['lao_qr_static_template', laoQrStaticTemplate],
      ['lao_qr_verification_policy', laoQrVerificationPolicy],
      ['fx_rates_json', JSON.stringify(fxRates)],
    ];
    const signedPairs = protectedPairs.map(([key, value]) => ({
      key,
      value,
      hmac: this.computeProtectedConfigHmacHex(key, value),
    }));

    await this.host.executeWriteImmediate((db) => {
      for (const pair of signedPairs) {
        this.upsertProtectedStoreConfigOnDb(db, {
          key: pair.key,
          value: pair.value,
          hmacSignatureHex: pair.hmac,
          updatedByUserId: actor,
        });
      }
      const upsertPlain = db.prepare(
        `INSERT INTO store_config (key, value, is_protected, updated_by, updated_at)
         VALUES (?, ?, 0, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         ON CONFLICT(key) DO UPDATE SET
           value = excluded.value,
           updated_by = excluded.updated_by,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
      );
      upsertPlain.run('ui_locale', uiLocale, actor);
      upsertPlain.run('receipt_locale', receiptLocale, actor);
      upsertPlain.run('store_address', storeAddress, actor);

      db.prepare(
        `INSERT INTO security_audit_logs (
           event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
         ) VALUES ('FISCAL_CONFIG_UPDATED', ?, 'POS-TERM-01', 'country_fiscal_config', ?, ?)`
      ).run(
        actor,
        `${current.countryCode}/${current.currencyCode}/VAT:${current.vatRateBps}/ROUND:${current.cashRoundingStepMajor}`,
        `${countryCode}/${currencyCode}/VAT:${vatRateBps}/ROUND:${cashRoundingStepMajor}`
      );
    });

    return this.getFiscalConfig();
  }

  public getStoreIdentitySettings(outletId = 'OUTLET-HQ'): StoreIdentitySettingsDto {
    const outletRow = this.host.executeRead((db) => {
      return db
        .prepare(
          `SELECT id, code, name, tax_id AS taxId, branch_code AS branchCode, rd_pos_reg_no AS rdPosRegNo
           FROM outlets WHERE id = ?`
        )
        .get(outletId) as Record<string, unknown> | undefined;
    });

    const fiscal = this.getFiscalConfig();
    let promptPayId = fiscal.countryCode === 'LA' ? '' : '0105566001234';
    try {
      const configuredPromptPay = this.getVerifiedProtectedStoreConfig('promptpay_merchant_id');
      if (configuredPromptPay) {
        promptPayId = configuredPromptPay;
      } else if (fiscal.countryCode === 'TH' && outletRow?.taxId) {
        promptPayId = String(outletRow.taxId);
      }
    } catch {
      // Fallback if tampered or unset
    }

    return {
      outletId,
      outletCode: String(outletRow?.code ?? 'HQ-01'),
      storeName: String(outletRow?.name ?? 'RUBE Flagship Store & Warehouse'),
      storeAddress: fiscal.storeAddress,
      taxId: String(outletRow?.taxId ?? (fiscal.countryCode === 'LA' ? '' : '0105566001234')),
      branchCode: String(outletRow?.branchCode ?? '00000'),
      rdPosRegNo: String(outletRow?.rdPosRegNo ?? (fiscal.countryCode === 'LA' ? 'LA-POS-0001' : 'RD-POS-2026-001')),
      promptPayId,
      businessProfile: this.getVerifiedBusinessProfileMode(),
      fiscalConfig: fiscal,
    };
  }

  public async updateStoreIdentitySettings(input: {
    outletId?: string | undefined;
    storeName: string;
    storeAddress?: string | undefined;
    taxId: string;
    branchCode: string;
    rdPosRegNo: string;
    promptPayId: string;
    countryCode?: CountryCode | undefined;
    uiLocale?: LocaleCode | undefined;
    receiptLocale?: LocaleCode | undefined;
    vatRateBps?: BasisPoints | undefined;
    defaultTaxMode?: TaxMode | undefined;
    cashRoundingStepMajor?: CashRoundingStepMajor | undefined;
    scalePriceEmbeddedMultiplier?: number | undefined;
    laoQrStaticTemplate?: string | undefined;
    laoQrVerificationPolicy?: LaoQrVerificationPolicy | undefined;
    fxRates?: Partial<FxRatesConfigDto> | undefined;
    updatedByUserId?: string | undefined;
  }): Promise<StoreIdentitySettingsDto> {
    const outletId = input.outletId ?? 'OUTLET-HQ';
    const actor = input.updatedByUserId ?? 'USR-OWNER-01';
    const currentFiscal = this.getFiscalConfig();
    const targetCountry = input.countryCode
      ? normalizeCountryCode(input.countryCode)
      : currentFiscal.countryCode;

    const cleanPromptPay = (input.promptPayId ?? '').replace(/\D/g, '');
    if (
      targetCountry === 'TH' &&
      cleanPromptPay.length !== 10 &&
      cleanPromptPay.length !== 13 &&
      cleanPromptPay.length !== 15
    ) {
      throw new Error(
        'PromptPay ID must be 10 digits (Mobile), 13 digits (Tax/Citizen ID), or 15 digits (e-Wallet)'
      );
    }

    if (
      input.countryCode !== undefined ||
      input.uiLocale !== undefined ||
      input.receiptLocale !== undefined ||
      input.vatRateBps !== undefined ||
      input.defaultTaxMode !== undefined ||
      input.cashRoundingStepMajor !== undefined ||
      input.scalePriceEmbeddedMultiplier !== undefined ||
      input.storeAddress !== undefined ||
      input.laoQrStaticTemplate !== undefined ||
      input.laoQrVerificationPolicy !== undefined ||
      input.fxRates !== undefined
    ) {
      await this.updateFiscalConfig({
        ...(input.countryCode !== undefined ? { countryCode: input.countryCode } : {}),
        ...(input.uiLocale !== undefined ? { uiLocale: input.uiLocale } : {}),
        ...(input.receiptLocale !== undefined ? { receiptLocale: input.receiptLocale } : {}),
        ...(input.vatRateBps !== undefined ? { vatRateBps: input.vatRateBps } : {}),
        ...(input.defaultTaxMode !== undefined ? { defaultTaxMode: input.defaultTaxMode } : {}),
        ...(input.cashRoundingStepMajor !== undefined
          ? { cashRoundingStepMajor: input.cashRoundingStepMajor }
          : {}),
        ...(input.scalePriceEmbeddedMultiplier !== undefined
          ? { scalePriceEmbeddedMultiplier: input.scalePriceEmbeddedMultiplier }
          : {}),
        ...(input.storeAddress !== undefined ? { storeAddress: input.storeAddress } : {}),
        ...(input.laoQrStaticTemplate !== undefined
          ? { laoQrStaticTemplate: input.laoQrStaticTemplate }
          : {}),
        ...(input.laoQrVerificationPolicy !== undefined
          ? { laoQrVerificationPolicy: input.laoQrVerificationPolicy }
          : {}),
        ...(input.fxRates !== undefined ? { fxRates: input.fxRates } : {}),
        updatedByUserId: actor,
      });
    }

    await this.host.executeWriteImmediate((db) => {
      db.prepare(
        `UPDATE outlets SET name = ?, tax_id = ?, branch_code = ?, rd_pos_reg_no = ? WHERE id = ?`
      ).run(
        input.storeName.trim(),
        input.taxId.trim(),
        input.branchCode.trim() || '00000',
        input.rdPosRegNo.trim(),
        outletId
      );
    });

    if (cleanPromptPay) {
      await this.setProtectedStoreConfig({
        key: 'promptpay_merchant_id',
        value: cleanPromptPay,
        updatedByUserId: actor,
      });
    }

    return this.getStoreIdentitySettings(outletId);
  }

  public listSecurityAuditLogs(limit = 50): SecurityAuditLogEntryDto[] {
    return this.host.executeRead((db) => {
      const rows = db
        .prepare(
          `SELECT id, event_type AS eventType, actor_user_id AS actorUserId,
                  terminal_id AS terminalId, target_key AS targetKey,
                  old_value_redacted AS oldValueRedacted, new_value_redacted AS newValueRedacted,
                  created_at AS createdAt
           FROM security_audit_logs
           ORDER BY id DESC
           LIMIT ?`
        )
        .all(limit) as Array<Record<string, unknown>>;

      return rows.map((r) => ({
        id: Number(r.id),
        eventType: String(r.eventType),
        actorUserId: r.actorUserId === null ? null : String(r.actorUserId),
        terminalId: r.terminalId === null ? null : String(r.terminalId),
        targetKey: r.targetKey === null ? null : String(r.targetKey),
        oldValueRedacted: r.oldValueRedacted === null ? null : String(r.oldValueRedacted),
        newValueRedacted: r.newValueRedacted === null ? null : String(r.newValueRedacted),
        createdAt: String(r.createdAt),
      }));
    });
  }

  public isSystemOnboarded(): boolean {
    return this.host.executeRead((db) => {
      const cfg = db
        .prepare(`SELECT value FROM store_config WHERE key = 'first_run_onboarded'`)
        .get() as { value?: string } | undefined;
      if (cfg?.value === '1') return true;
      const usr = db.prepare(`SELECT COUNT(*) AS cnt FROM users`).get() as { cnt: number };
      return Number(usr.cnt) > 0;
    });
  }

  public async seedDefaultWarehouseAndCatalog(outletId: string = 'OUTLET-HQ'): Promise<void> {
    await this.host.executeWriteImmediate((db) => {
      this.seedDefaultWarehouseAndCatalogOnDb(db, outletId);
    });
  }

  private ensureBaselineCategoriesForProfileOnDb(
    db: DatabaseSync,
    profile: BusinessProfile,
    countryCode: CountryCode
  ): void {
    const isLa = countryCode === 'LA';
    if (profile === 'CONSTRUCTION') {
      if (isLa) {
        db.prepare(
          `INSERT OR IGNORE INTO categories (id, name, display_color, kitchen_station, sort_order)
           VALUES
             ('CAT-CONST-CEMENT', 'ຊີມັງ / ດິນຊາຍ / ຫີນ (Cement & Aggregates)', '#b45309', 'NONE', 10),
             ('CAT-CONST-STEEL', 'ເຫຼັກເສັ້ນ / ເມທັລຊີດ (Steel & Roofing)', '#1d4ed8', 'NONE', 11),
             ('CAT-CONST-PIPE', 'ທໍ່ PVC / ປະປາ & ໄຟຟ້າ (Plumbing & Electrical)', '#0f766e', 'NONE', 12),
             ('CAT-CONST-PAINT', 'ສີ / ກະເບື້ອງ & ເຄມີພັນ (Paint, Tiles & Chemicals)', '#7c3aed', 'NONE', 13),
             ('CAT-CONST-TOOLS', 'ເຄື່ອງມືຊ່າງ & ຮາດແວ (Tools & Hardware)', '#334155', 'NONE', 14)`
        ).run();
      } else {
        db.prepare(
          `INSERT OR IGNORE INTO categories (id, name, display_color, kitchen_station, sort_order)
           VALUES
             ('CAT-CONST-CEMENT', 'ปูนซีเมนต์ / หิน / ทราย', '#b45309', 'NONE', 10),
             ('CAT-CONST-STEEL', 'เหล็กเส้น / เหล็กรูปพรรณ / หลังคา', '#1d4ed8', 'NONE', 11),
             ('CAT-CONST-PIPE', 'ท่อ PVC / ประปา & ไฟฟ้า', '#0f766e', 'NONE', 12),
             ('CAT-CONST-PAINT', 'สีทาอาคาร / กระเบื้อง & เคมีภัณฑ์', '#7c3aed', 'NONE', 13),
             ('CAT-CONST-TOOLS', 'เครื่องมือช่าง / น็อตสกรู & ฮาร์ดแวร์', '#334155', 'NONE', 14)`
        ).run();
      }
      return;
    }

    if (profile === 'RETAIL' || profile === 'HYBRID') {
      db.prepare(
        `INSERT OR IGNORE INTO categories (id, name, display_color, kitchen_station, sort_order)
         VALUES ('CAT-RETAIL', ?, '#1a73e8', 'NONE', 1)`
      ).run(isLa ? 'ສິນຄ້າທົ່ວໄປ & ຂາຍຍ່ອຍ' : 'สินค้าทั่วไป & ค้าปลีก');
    }
    if (profile === 'HOSPITALITY' || profile === 'HYBRID') {
      db.prepare(
        `INSERT OR IGNORE INTO categories (id, name, display_color, kitchen_station, sort_order)
         VALUES
           ('CAT-CAFE', ?, '#1a73e8', 'BAR', 2),
           ('CAT-RAW', ?, '#5f6368', 'PREP', 3)`
      ).run(
        isLa ? 'ເຄື່ອງດື່ມ & ອາຫານ' : 'เครื่องดื่ม & อาหาร',
        isLa ? 'ວັດຖຸດິບຫຼັງຮ້ານ' : 'วัตถุดิบหลังร้าน'
      );
    }
  }

  private seedConstructionDemoCatalogOnDb(
    db: DatabaseSync,
    outletId: string,
    countryCode: CountryCode
  ): void {
    const isLa = countryCode === 'LA';
    this.ensureBaselineCategoriesForProfileOnDb(db, 'CONSTRUCTION', countryCode);

    db.prepare(
      `INSERT OR IGNORE INTO suppliers (id, code, name, tax_id, phone)
       VALUES ('SUP-001', 'SUP-CONST-01', ?, ?, ?)`
    ).run(
      isLa
        ? 'ບໍລິສັດ ຈະເລີນວັດສະດຸກໍ່ສ້າງ (Vientiane Materials)'
        : 'บริษัท เจริญวัสดุก่อสร้าง ซัพพลาย จำกัด',
      isLa ? '123456789012' : '0105566889900',
      isLa ? '020-5555-7799' : '02-888-9900'
    );

    const insertItem = db.prepare(
      `INSERT OR IGNORE INTO items (id, name, category_id, unit_name, track_stock, is_composite, use_production, is_weighted_scale)
       VALUES (?, ?, ?, ?, 1, 0, 0, ?)`
    );
    const insertVar = db.prepare(
      `INSERT OR IGNORE INTO item_variants (id, item_id, sku, barcode, variant_name, price_satang, default_purchase_cost_micro_baht)
       VALUES (?, ?, ?, ?, 'Standard', ?, ?)`
    );
    const insertLvl = db.prepare(
      `INSERT OR IGNORE INTO inventory_levels (id, outlet_id, variant_id, in_stock_milli, average_cost_micro_baht, optimal_stock_milli, low_stock_threshold_milli)
       VALUES (?, ?, ?, ?, ?, 200000, 20000)`
    );
    const insertTx = db.prepare(
      `INSERT OR IGNORE INTO inventory_transactions (
         id, outlet_id, variant_id, transaction_type, quantity_change_milli,
         stock_before_milli, stock_after_milli, unit_cost_micro_baht,
         reference_type, reference_id, performed_by
       ) VALUES (?, ?, ?, 'PO_RECEIVE', ?, 0, ?, ?, 'INITIAL_SEED', 'CONST-SEED-001', 'USR-OWNER-01')`
    );
    const insertSpec = db.prepare(
      `INSERT OR IGNORE INTO variant_construction_specs (
         variant_id, brand, spec_summary, dimension_text, yard_station, bin_location,
         weight_grams_per_base_unit, allow_cut_to_length, cutting_fee_per_cut_satang,
         min_margin_bps, block_below_cost
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 500, 1)`
    );

    const demoMaterials = isLa
      ? [
          {
            itemId: 'ITM-CONST-CEM',
            varId: 'VAR-CONST-CEM',
            name: 'ຊີມັງປອດແລນ 50 ກກ. (Portland Cement 50kg)',
            catId: 'CAT-CONST-CEMENT',
            unit: 'ຖົງ',
            sku: 'CON-CEM-50',
            barcode: '8859001000015',
            priceMinor: 95_000 * 100,
            costMicro: 78_000 * 1_000_000,
            stockMilli: 240_000,
            isWeighted: 0,
            brand: 'SCG',
            spec: '50kg Type 1',
            dim: '50 kg/bag',
            station: 'CEMENT_SAND',
            bin: 'A-01',
            grams: 50_000,
            allowCut: 0,
            cutFee: 0,
          },
          {
            itemId: 'ITM-CONST-STL',
            varId: 'VAR-CONST-STL',
            name: 'ເຫຼັກຂໍ້ອ້ອຍ DB12 x 10 ມ. (Rebar DB12)',
            catId: 'CAT-CONST-STEEL',
            unit: 'ເສັ້ນ',
            sku: 'CON-STL-12',
            barcode: '8859001000022',
            priceMinor: 115_000 * 100,
            costMicro: 92_000 * 1_000_000,
            stockMilli: 150_000,
            isWeighted: 0,
            brand: 'TATA',
            spec: 'SD40 DB12',
            dim: '12mm x 10m',
            station: 'STEEL_PIPE',
            bin: 'B-02',
            grams: 8_880,
            allowCut: 1,
            cutFee: 5_000 * 100,
          },
          {
            itemId: 'ITM-CONST-PVC',
            varId: 'VAR-CONST-PVC',
            name: 'ທໍ່ PVC 4 ນິ້ວ ຊັ້ນ 8.5 x 4 ມ. (PVC Pipe 4")',
            catId: 'CAT-CONST-PIPE',
            unit: 'ເສັ້ນ',
            sku: 'CON-PVC-04',
            barcode: '8859001000039',
            priceMinor: 185_000 * 100,
            costMicro: 145_000 * 1_000_000,
            stockMilli: 80_000,
            isWeighted: 0,
            brand: 'SCG',
            spec: 'Class 8.5',
            dim: '4" x 4m',
            station: 'STEEL_PIPE',
            bin: 'B-05',
            grams: 5_200,
            allowCut: 1,
            cutFee: 3_000 * 100,
          },
          {
            itemId: 'ITM-CONST-NAIL',
            varId: 'VAR-CONST-NAIL',
            name: 'ຕະປູຕອກໄມ້ 3 ນິ້ວ ຊັ່ງກິໂລ (Wood Nails 3" / kg)',
            catId: 'CAT-CONST-TOOLS',
            unit: 'ກກ.',
            sku: 'CON-HW-03',
            barcode: null,
            priceMinor: 42_000 * 100,
            costMicro: 31_000 * 1_000_000,
            stockMilli: 120_000,
            isWeighted: 1,
            brand: 'Hardware',
            spec: '3-inch Steel Nail',
            dim: '3 inch',
            station: 'PAINT_HARDWARE',
            bin: 'C-01',
            grams: 1_000,
            allowCut: 0,
            cutFee: 0,
          },
        ]
      : [
          {
            itemId: 'ITM-CONST-CEM',
            varId: 'VAR-CONST-CEM',
            name: 'ปูนซีเมนต์ปอร์ตแลนด์ 50 กก.',
            catId: 'CAT-CONST-CEMENT',
            unit: 'ถุง',
            sku: 'CON-CEM-50',
            barcode: '8859001000015',
            priceMinor: 15_500,
            costMicro: 125_000_000,
            stockMilli: 240_000,
            isWeighted: 0,
            brand: 'SCG',
            spec: 'ปูนโครงสร้างประเภท 1 (50 กก.)',
            dim: '50 กก./ถุง',
            station: 'CEMENT_SAND',
            bin: 'A-01',
            grams: 50_000,
            allowCut: 0,
            cutFee: 0,
          },
          {
            itemId: 'ITM-CONST-STL',
            varId: 'VAR-CONST-STL',
            name: 'เหล็กข้ออ้อย DB12 ยาว 10 ม.',
            catId: 'CAT-CONST-STEEL',
            unit: 'เส้น',
            sku: 'CON-STL-12',
            barcode: '8859001000022',
            priceMinor: 19_500,
            costMicro: 162_000_000,
            stockMilli: 150_000,
            isWeighted: 0,
            brand: 'TATA',
            spec: 'SD40 เต็มเส้น มอก.',
            dim: '12 มม. × 10 ม.',
            station: 'STEEL_PIPE',
            bin: 'B-02',
            grams: 8_880,
            allowCut: 1,
            cutFee: 1_000,
          },
          {
            itemId: 'ITM-CONST-PVC',
            varId: 'VAR-CONST-PVC',
            name: 'ท่อ PVC 4 นิ้ว ชั้น 8.5 ยาว 4 ม.',
            catId: 'CAT-CONST-PIPE',
            unit: 'เส้น',
            sku: 'CON-PVC-04',
            barcode: '8859001000039',
            priceMinor: 31_000,
            costMicro: 248_000_000,
            stockMilli: 80_000,
            isWeighted: 0,
            brand: 'SCG',
            spec: 'ท่อน้ำทิ้ง/ประปา ชั้น 8.5',
            dim: '4 นิ้ว × 4 ม.',
            station: 'STEEL_PIPE',
            bin: 'B-05',
            grams: 5_200,
            allowCut: 1,
            cutFee: 500,
          },
          {
            itemId: 'ITM-CONST-NAIL',
            varId: 'VAR-CONST-NAIL',
            name: 'ตะปูตอกไม้ 3 นิ้ว (ชั่ง กก.)',
            catId: 'CAT-CONST-TOOLS',
            unit: 'กก.',
            sku: 'CON-HW-03',
            barcode: null,
            priceMinor: 6_500,
            costMicro: 48_000_000,
            stockMilli: 120_000,
            isWeighted: 1,
            brand: 'Hardware',
            spec: 'ตะปูเหล็ก 3 นิ้ว ขายปลีกชั่งน้ำหนัก',
            dim: '3 นิ้ว',
            station: 'PAINT_HARDWARE',
            bin: 'C-01',
            grams: 1_000,
            allowCut: 0,
            cutFee: 0,
          },
        ];

    for (const p of demoMaterials) {
      insertItem.run(p.itemId, p.name, p.catId, p.unit, p.isWeighted);
      insertVar.run(p.varId, p.itemId, p.sku, p.barcode, p.priceMinor, p.costMicro);
      insertLvl.run(`INV-${outletId}-${p.varId}`, outletId, p.varId, p.stockMilli, p.costMicro);
      insertTx.run(
        `TX-SEED-${p.varId}`,
        outletId,
        p.varId,
        p.stockMilli,
        p.stockMilli,
        p.costMicro
      );
      insertSpec.run(
        p.varId,
        p.brand,
        p.spec,
        p.dim,
        p.station,
        p.bin,
        p.grams,
        p.allowCut,
        p.cutFee
      );
    }
  }

  private seedDefaultWarehouseAndCatalogOnDb(
    db: DatabaseSync,
    outletId: string = 'OUTLET-HQ',
    profile: BusinessProfile = 'HYBRID'
  ): void {
    db.prepare(
      `INSERT OR IGNORE INTO outlets (id, code, name, tax_id, branch_code, rd_pos_reg_no, is_warehouse)
         VALUES (?, 'HQ-01', 'RUBE Flagship Store & Warehouse', '0105566001234', '00000', 'RD-POS-2026-001', 1)`
    ).run(outletId);

    db.prepare(
      `INSERT OR IGNORE INTO pos_terminals (id, outlet_id, terminal_name, role, cluster_epoch)
         VALUES ('POS-TERM-01', ?, 'Main Counter Leader POS', 'LEADER', 1)`
    ).run(outletId);

    const demoHashes = this.getDemoSeedPinHashes();
    db.prepare(
      `INSERT OR IGNORE INTO users (id, username, display_name, role, pin_hash)
         VALUES
           ('USR-OWNER-01', 'owner', 'เจ้าของร้าน (Owner)', 'OWNER', ?),
           ('USR-CASHIER-01', 'cashier1', 'แคชเชียร์กะเช้า', 'CASHIER', ?),
           ('USR-WH-01', 'warehouse1', 'หัวหน้าคลังสินค้า', 'WAREHOUSE', ?)`
    ).run(demoHashes.owner, demoHashes.cashier, demoHashes.wh);

    const defaultProfileHmac = this.computeProtectedConfigHmacHex('business_profile', profile);
    db.prepare(
      `INSERT OR IGNORE INTO store_config (key, value, is_protected, hmac_signature_hex, updated_by)
         VALUES ('business_profile', ?, 1, ?, 'USR-OWNER-01')`
    ).run(profile, defaultProfileHmac);

    if (profile === 'CONSTRUCTION') {
      this.seedConstructionDemoCatalogOnDb(db, outletId, 'TH');
      return;
    }

    const includeRetail = profile === 'RETAIL' || profile === 'HYBRID';
    const includeHospitality = profile === 'HOSPITALITY' || profile === 'HYBRID';

    db.prepare(
      `INSERT OR IGNORE INTO suppliers (id, code, name, tax_id, phone)
         VALUES ('SUP-001', ?, ?, '0105559998887', '02-123-4567')`
    ).run(
      includeHospitality ? 'SUP-THAI-FOODS' : 'SUP-GENERAL',
      includeHospitality
        ? 'บริษัท ไทยฟู้ดส์ แอนด์ เบฟเวอเรจ จำกัด'
        : 'ผู้จำหน่ายสินค้าค้าปลีกทั่วไป (General Retail Supplier)'
    );

    if (includeRetail) {
      db.prepare(
        `INSERT OR IGNORE INTO categories (id, name, display_color, kitchen_station, sort_order)
         VALUES ('CAT-RETAIL', 'สินค้าค้าปลีก & อาหารสด', '#2563EB', 'NONE', 1)`
      ).run();
    }
    if (includeHospitality) {
      db.prepare(
        `INSERT OR IGNORE INTO categories (id, name, display_color, kitchen_station, sort_order)
         VALUES
           ('CAT-CAFE', 'เครื่องดื่มคาเฟ่', '#D97706', 'BAR', 2),
           ('CAT-RAW', 'วัตถุดิบและของกึ่งสำเร็จรูป', '#059669', 'PREP', 3)`
      ).run();
    }

    const insertItem = db.prepare(
      `INSERT OR IGNORE INTO items (id, name, category_id, unit_name, track_stock, is_composite, use_production, is_weighted_scale)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?)`
    );
    const insertVariant = db.prepare(
      `INSERT OR IGNORE INTO item_variants (id, item_id, variant_name, sku, barcode, price_satang, default_purchase_cost_micro_baht)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    const insertInvLevel = db.prepare(
      `INSERT OR IGNORE INTO inventory_levels (id, outlet_id, variant_id, in_stock_milli, average_cost_micro_baht, optimal_stock_milli, low_stock_threshold_milli)
         VALUES (?, ?, ?, ?, ?, 200000, 10000)`
    );
    const insertInvTx = db.prepare(
      `INSERT OR IGNORE INTO inventory_transactions (
           id, outlet_id, variant_id, transaction_type, quantity_change_milli,
           stock_before_milli, stock_after_milli, unit_cost_micro_baht,
           reference_type, reference_id, performed_by
         ) VALUES (?, ?, ?, 'PO_RECEIVE', ?, 0, ?, ?, 'INITIAL_SEED', 'SEED-001', 'USR-WH-01')`
    );

    const variantsToSeed = SEED_VARIANTS.filter((v) =>
      v.id.includes('RET') ? includeRetail : includeHospitality
    );

    for (const v of variantsToSeed) {
      const catId = v.id.includes('RET')
        ? 'CAT-RETAIL'
        : v.id.includes('CAFE')
          ? 'CAT-CAFE'
          : 'CAT-RAW';

      insertItem.run(
        v.itemId,
        v.itemName,
        catId,
        v.unitName,
        v.isComposite ? 1 : 0,
        v.useProduction ? 1 : 0,
        v.isWeightedScale ? 1 : 0
      );
      insertVariant.run(
        v.id,
        v.itemId,
        v.variantName,
        v.sku,
        v.barcode,
        v.priceSatang,
        v.averageCostMicroBaht
      );
      insertInvLevel.run(
        `INV-${outletId}-${v.id}`,
        outletId,
        v.id,
        v.inStockMilli,
        v.averageCostMicroBaht
      );

      if (v.inStockMilli !== 0) {
        insertInvTx.run(
          `TX-SEED-${v.id}`,
          outletId,
          v.id,
          v.inStockMilli,
          v.inStockMilli,
          v.averageCostMicroBaht
        );
      }
    }

    if (includeHospitality) {
      const insertBomEdge = db.prepare(
        `INSERT OR IGNORE INTO item_components (id, composite_variant_id, component_variant_id, component_role, quantity_milli, wastage_basis_points)
           VALUES (?, ?, ?, ?, ?, ?)`
      );
      for (const edge of SEED_BOM_EDGES) {
        insertBomEdge.run(
          `BOM-${edge.compositeVariantId}-${edge.componentVariantId}`,
          edge.compositeVariantId,
          edge.componentVariantId,
          edge.componentRole,
          edge.quantityMilli,
          edge.wastageBasisPoints
        );
      }

      db.prepare(
        `INSERT OR IGNORE INTO modifier_groups (id, name, selection_type, min_selections, max_selections)
           VALUES
             ('GRP-SWEETNESS', 'ระดับความหวาน', 'SINGLE', 1, 1),
             ('GRP-TOPPING', 'ท็อปปิ้งเพิ่มเติม', 'MULTIPLE', 0, 3)`
      ).run();

      const insertModifier = db.prepare(
        `INSERT OR IGNORE INTO modifiers (
             id, modifier_group_id, name, price_delta_satang, modifier_mode,
             component_variant_id, quantity_delta_milli, target_component_role, scale_basis_points
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const mod of SEED_MODIFIERS) {
        insertModifier.run(
          mod.id,
          mod.modifierGroupId,
          mod.name,
          mod.priceDeltaSatang,
          mod.modifierMode,
          mod.componentVariantId,
          mod.quantityDeltaMilli,
          mod.targetComponentRole,
          mod.scaleBasisPoints
        );
      }
    }
  }

  private seedLaoDemoCatalogOnDb(
    db: DatabaseSync,
    outletId: string,
    profile: BusinessProfile = 'HYBRID'
  ): void {
    if (profile === 'CONSTRUCTION') {
      this.seedConstructionDemoCatalogOnDb(db, outletId, 'LA');
      return;
    }

    const includeRetail = profile === 'RETAIL' || profile === 'HYBRID';
    const includeHospitality = profile === 'HOSPITALITY' || profile === 'HYBRID';

    if (includeRetail) {
      db.prepare(
        `INSERT OR IGNORE INTO categories (id, name, display_color, kitchen_station, sort_order)
         VALUES ('CAT-RETAIL', 'ສິນຄ້າຂາຍຍ່ອຍ & ອາຫານສົດ', '#1a73e8', 'NONE', 1)`
      ).run();
    }
    if (includeHospitality) {
      db.prepare(
        `INSERT OR IGNORE INTO categories (id, name, display_color, kitchen_station, sort_order)
         VALUES
           ('CAT-CAFE', 'ກາເຟ & ເຄື່ອງດື່ມຄາເຟ່', '#1a73e8', 'BAR', 2),
           ('CAT-RAW', 'ວັດຖຸດິບຫຼັງຮ້ານ', '#5f6368', 'PREP', 3)`
      ).run();
    }

    db.prepare(
      `INSERT OR IGNORE INTO suppliers (id, code, name, tax_id, phone)
       VALUES ('SUP-001', 'SUP-LAO-GEN', 'ຜູ້ສະໜອງສິນຄ້າທົ່ວໄປ (Vientiane Wholesale)', '123456789012', '020-5555-8888')`
    ).run();

    const insertItem = db.prepare(
      `INSERT OR IGNORE INTO items (id, name, category_id, unit_name, track_stock, is_composite, use_production, is_weighted_scale)
       VALUES (?, ?, ?, ?, 1, ?, 0, ?)`
    );
    const insertVar = db.prepare(
      `INSERT OR IGNORE INTO item_variants (id, item_id, sku, barcode, variant_name, price_satang, default_purchase_cost_micro_baht)
       VALUES (?, ?, ?, ?, 'Standard', ?, ?)`
    );
    const insertLvl = db.prepare(
      `INSERT OR IGNORE INTO inventory_levels (id, outlet_id, variant_id, in_stock_milli, average_cost_micro_baht, optimal_stock_milli, low_stock_threshold_milli)
       VALUES (?, ?, ?, ?, ?, 50000, 10000)`
    );
    const insertTx = db.prepare(
      `INSERT OR IGNORE INTO inventory_transactions (
         id, outlet_id, variant_id, transaction_type, quantity_change_milli,
         stock_before_milli, stock_after_milli, unit_cost_micro_baht,
         reference_type, reference_id, performed_by
       ) VALUES (?, ?, ?, 'ADJUSTMENT', ?, 0, ?, ?, 'DEMO_SEED', 'LAO-SEED-INIT', 'USR-OWNER-01')`
    );

    const demoProducts: Array<{
      itemId: string;
      varId: string;
      name: string;
      catId: string;
      unit: string;
      sku: string;
      barcode: string | null;
      priceLak: number;
      costLak: number;
      stockMilli: number;
      isWeighted: number;
    }> = [
        ...(includeRetail
          ? [
              {
                itemId: 'ITM-LA-WATER',
                varId: 'VAR-LA-WATER',
                name: 'ນ້ຳດື່ມ 600ml (Water 600ml)',
                catId: 'CAT-RETAIL',
                unit: 'ຂວດ',
                sku: 'LA-RET-001',
                barcode: '8850123456789',
                priceLak: 8_000,
                costLak: 4_500,
                stockMilli: 100_000,
                isWeighted: 0,
              },
              {
                itemId: 'ITM-LA-BEER',
                varId: 'VAR-LA-BEER',
                name: 'ເບຍລາວ 640ml (Beerlao Lager)',
                catId: 'CAT-RETAIL',
                unit: 'ຂວດ',
                sku: 'LA-RET-002',
                barcode: '8851234000012',
                priceLak: 25_000,
                costLak: 18_000,
                stockMilli: 60_000,
                isWeighted: 0,
              },
              {
                itemId: 'ITM-LA-PORK',
                varId: 'VAR-LA-PORK',
                name: 'ຊີ້ນໝູສາມຊັ້ນສົດ (Fresh Pork Belly)',
                catId: 'CAT-RETAIL',
                unit: 'ກກ.',
                sku: '00123',
                barcode: null,
                priceLak: 120_000,
                costLak: 95_000,
                stockMilli: 25_000,
                isWeighted: 1,
              },
            ]
          : []),
        ...(includeHospitality
          ? [
              {
                itemId: 'ITM-LA-COFFEE',
                varId: 'VAR-LA-COFFEE',
                name: 'ກາເຟເຢັນລາວ (Iced Lao Coffee)',
                catId: 'CAT-CAFE',
                unit: 'ຈອກ',
                sku: 'LA-CAF-001',
                barcode: null,
                priceLak: 35_000,
                costLak: 12_000,
                stockMilli: 80_000,
                isWeighted: 0,
              },
              {
                itemId: 'ITM-LA-MILKTEA',
                varId: 'VAR-LA-MILKTEA',
                name: 'ຊານົມໄຂ່ມຸກ (Brown Sugar Milk Tea)',
                catId: 'CAT-CAFE',
                unit: 'ຈອກ',
                sku: 'LA-CAF-002',
                barcode: null,
                priceLak: 40_000,
                costLak: 15_000,
                stockMilli: 80_000,
                isWeighted: 0,
              },
            ]
          : []),
      ];

    for (const p of demoProducts) {
      const priceMinor = p.priceLak * 100;
      const costMicro = p.costLak * 1_000_000;
      insertItem.run(p.itemId, p.name, p.catId, p.unit, 0, p.isWeighted);
      insertVar.run(p.varId, p.itemId, p.sku, p.barcode, priceMinor, costMicro);
      insertLvl.run(`INV-${outletId}-${p.varId}`, outletId, p.varId, p.stockMilli, costMicro);
      insertTx.run(
        `TX-SEED-${p.varId}`,
        outletId,
        p.varId,
        p.stockMilli,
        p.stockMilli,
        costMicro
      );
    }
  }

  public async initializeFirstRunOnboarding(input: FirstRunOnboardingInput): Promise<{
    ownerUser: StaffUserDto;
    activeShift: PosShiftDto;
    storeSettings: StoreIdentitySettingsDto;
  }> {
    const outletId = 'OUTLET-HQ';
    const countryCode = normalizeCountryCode(input.countryCode);
    const countryDefaults = getDefaultFiscalConfigForCountry(countryCode);
    const currencyCode = countryDefaults.currencyCode;
    const uiLocale = normalizeLocaleCode(input.uiLocale, countryDefaults.uiLocale);
    const receiptLocale = normalizeLocaleCode(input.receiptLocale, countryDefaults.receiptLocale);
    const vatRateBps =
      input.vatRateBps !== undefined
        ? Math.max(0, Math.min(5000, Math.round(Number(input.vatRateBps))))
        : countryDefaults.vatRateBps;
    const defaultTaxMode: TaxMode =
      input.defaultTaxMode === 'NONE' ||
        input.defaultTaxMode === 'INCLUSIVE' ||
        input.defaultTaxMode === 'EXCLUSIVE'
        ? input.defaultTaxMode
        : vatRateBps === 0
          ? 'NONE'
          : countryDefaults.defaultTaxMode;
    const cashRoundingStepMajor =
      currencyCode === 'LAK'
        ? normalizeCashRoundingStepMajor(input.cashRoundingStepMajor)
        : 0;
    const scalePriceEmbeddedMultiplier = normalizeScalePriceEmbeddedMultiplier(
      input.scalePriceEmbeddedMultiplier,
      countryCode
    );
    const storeAddress = (input.storeAddress ?? '').trim();
    const laoQrStaticTemplate =
      countryCode === 'LA'
        ? this.assertValidLaoQrStaticTemplateIfNonEmpty(input.laoQrStaticTemplate ?? '')
        : '';
    const laoQrVerificationPolicy = normalizeLaoQrVerificationPolicy(input.laoQrVerificationPolicy);
    const fxRates = normalizeFxRatesConfig(input.fxRates, countryCode);

    const cleanPromptPay = (input.promptPayId ?? '').replace(/\D/g, '');
    if (
      countryCode === 'TH' &&
      cleanPromptPay.length !== 10 &&
      cleanPromptPay.length !== 13 &&
      cleanPromptPay.length !== 15
    ) {
      throw new Error('PromptPay ID must be 10, 13, or 15 digits');
    }
    if (
      input.businessProfile !== 'RETAIL' &&
      input.businessProfile !== 'HOSPITALITY' &&
      input.businessProfile !== 'HYBRID' &&
      input.businessProfile !== 'CONSTRUCTION'
    ) {
      throw new Error(`Invalid BusinessProfile mode: ${String(input.businessProfile)}`);
    }

    // Precompute scrypt PIN hash and HMAC signatures outside the writer transaction
    const ownerPinHash = this.hashStaffPin(input.ownerPin);
    const protectedEntries: Array<[string, string]> = [
      ['business_profile', input.businessProfile],
      ['country_code', countryCode],
      ['currency_code', currencyCode],
      ['vat_rate_bps', String(vatRateBps)],
      ['default_tax_mode', defaultTaxMode],
      ['cash_rounding_step_major', String(cashRoundingStepMajor)],
      ['scale_price_embedded_multiplier', String(scalePriceEmbeddedMultiplier)],
      ['lao_qr_static_template', laoQrStaticTemplate],
      ['lao_qr_verification_policy', laoQrVerificationPolicy],
      ['fx_rates_json', JSON.stringify(fxRates)],
      ...(cleanPromptPay ? ([['promptpay_merchant_id', cleanPromptPay]] as Array<[string, string]>) : []),
    ];
    const signedEntries = protectedEntries.map(([key, value]) => ({
      key,
      value,
      hmac: this.computeProtectedConfigHmacHex(key, value),
    }));
    const openingCashSatang = Math.max(0, input.openingCashSatang);

    const activeShift = await this.host.executeWriteImmediate((db) => {
      if (input.loadDemoSampleCatalog && countryCode === 'TH') {
        this.seedDefaultWarehouseAndCatalogOnDb(db, outletId, input.businessProfile);
        // R1-H04: Deactivate demo staff accounts with well-known demo PINs after real onboarding
        db.prepare(
          `UPDATE users SET active = 0 WHERE id IN ('USR-CASHIER-01', 'USR-WH-01')`
        ).run();
      }

      db.prepare(
        `INSERT INTO outlets (id, code, name, tax_id, branch_code, rd_pos_reg_no, is_warehouse, active)
         VALUES (?, 'HQ-01', ?, ?, ?, ?, 1, 1)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           tax_id = excluded.tax_id,
           branch_code = excluded.branch_code,
           rd_pos_reg_no = excluded.rd_pos_reg_no`
      ).run(
        outletId,
        input.storeName.trim(),
        input.taxId.trim(),
        input.branchCode.trim() || '00000',
        input.rdPosRegNo.trim() || (countryCode === 'LA' ? 'LA-POS-0001' : 'RD-POS-0001')
      );

      db.prepare(
        `INSERT OR IGNORE INTO pos_terminals (id, outlet_id, terminal_name, role, cluster_epoch)
         VALUES ('POS-TERM-01', ?, 'Main Counter Leader POS', 'LEADER', 1)`
      ).run(outletId);

      // Upsert real Owner account with real hashed PIN (replaces demo PIN if demo catalog was opted in)
      db.prepare(
        `INSERT INTO users (id, username, display_name, role, pin_hash, active)
         VALUES ('USR-OWNER-01', ?, ?, 'OWNER', ?, 1)
         ON CONFLICT(id) DO UPDATE SET
           username = excluded.username,
           display_name = excluded.display_name,
           pin_hash = excluded.pin_hash,
           active = 1`
      ).run(
        input.ownerUsername?.trim() || 'owner',
        input.ownerDisplayName.trim() || (countryCode === 'LA' ? 'ເຈົ້າຂອງຮ້ານ (Owner)' : 'เจ้าของร้าน'),
        ownerPinHash
      );

      if (input.loadDemoSampleCatalog && countryCode === 'LA') {
        this.seedLaoDemoCatalogOnDb(db, outletId, input.businessProfile);
      } else if (!input.loadDemoSampleCatalog) {
        // Ensure strictly profile-scoped baseline categories & default supplier on Clean Production Start
        this.ensureBaselineCategoriesForProfileOnDb(db, input.businessProfile, countryCode);
        db.prepare(
          `INSERT OR IGNORE INTO suppliers (id, code, name)
           VALUES ('SUP-001', 'SUP-GENERAL', ?)`
        ).run(
          countryCode === 'LA'
            ? 'ຜູ້ສະໜອງສິນຄ້າທົ່ວໄປ (General Supplier)'
            : 'ผู้จำหน่ายทั่วไป (General Supplier)'
        );
      }

      db.prepare(
        `INSERT INTO store_config (key, value, is_protected, updated_by)
         VALUES ('first_run_onboarded', '1', 0, 'USR-OWNER-01')
         ON CONFLICT(key) DO UPDATE SET value = '1', updated_by = 'USR-OWNER-01'`
      ).run();

      const upsertPlain = db.prepare(
        `INSERT INTO store_config (key, value, is_protected, updated_by, updated_at)
         VALUES (?, ?, 0, 'USR-OWNER-01', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         ON CONFLICT(key) DO UPDATE SET
           value = excluded.value,
           updated_by = excluded.updated_by,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
      );
      upsertPlain.run('ui_locale', uiLocale);
      upsertPlain.run('receipt_locale', receiptLocale);
      upsertPlain.run('store_address', storeAddress);

      for (const entry of signedEntries) {
        this.upsertProtectedStoreConfigOnDb(db, {
          key: entry.key,
          value: entry.value,
          hmacSignatureHex: entry.hmac,
          updatedByUserId: 'USR-OWNER-01',
        });
      }

      db.prepare(
        `INSERT INTO security_audit_logs (
           event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
         ) VALUES ('FIRST_RUN_ONBOARDING_COMPLETED', 'USR-OWNER-01', 'POS-TERM-01', 'SYSTEM_BOOTSTRAP', NULL, ?)`
      ).run(
        `country=${countryCode}:currency=${currencyCode}:vat=${vatRateBps}:profile=${input.businessProfile}:cleanStart=${!input.loadDemoSampleCatalog}`
      );

      const existingOpenShift = db
        .prepare(
          `SELECT
             id, shift_number AS shiftNumber, outlet_id AS outletId, terminal_id AS terminalId,
             opened_by AS openedBy, status, opening_cash_satang AS openingCashSatang,
             expected_cash_satang AS expectedCashSatang, counted_cash_satang AS countedCashSatang,
             cash_variance_satang AS cashVarianceSatang, opened_at AS openedAt
           FROM pos_shifts
           WHERE outlet_id = ? AND terminal_id = 'POS-TERM-01' AND status = 'OPEN'
           ORDER BY opened_at DESC LIMIT 1`
        )
        .get(outletId) as Record<string, unknown> | undefined;

      if (existingOpenShift) {
        return {
          id: String(existingOpenShift.id),
          shiftNumber: String(existingOpenShift.shiftNumber),
          outletId: String(existingOpenShift.outletId),
          terminalId: String(existingOpenShift.terminalId),
          openedBy: String(existingOpenShift.openedBy),
          status: String(existingOpenShift.status) as 'OPEN' | 'CLOSED',
          openingCashSatang: Number(existingOpenShift.openingCashSatang),
          expectedCashSatang: Number(existingOpenShift.expectedCashSatang),
          countedCashSatang:
            existingOpenShift.countedCashSatang === null
              ? null
              : Number(existingOpenShift.countedCashSatang),
          cashVarianceSatang:
            existingOpenShift.cashVarianceSatang === null
              ? null
              : Number(existingOpenShift.cashVarianceSatang),
          openedAt: String(existingOpenShift.openedAt),
        } satisfies PosShiftDto;
      }

      const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const checkDupShift = db.prepare(`SELECT 1 FROM pos_shifts WHERE shift_number = ? LIMIT 1`);
      let shiftSeq = 1;
      let shiftNumber = '';
      while (true) {
        shiftNumber = `SHF-${dateStr}-${String(shiftSeq).padStart(3, '0')}`;
        if (!checkDupShift.get(shiftNumber)) {
          break;
        }
        shiftSeq += 1;
      }

      return this.host.insertOpenPosShiftOnDb(db, {
        outletId,
        terminalId: 'POS-TERM-01',
        shiftNumber,
        openedByUserId: 'USR-OWNER-01',
        openingCashSatang,
        notes: 'Initial shift opened via First-Run Setup Wizard',
      });
    });

    const ownerUser = this.listStaffUsers().find((u) => u.id === 'USR-OWNER-01')!;
    return {
      ownerUser,
      activeShift,
      storeSettings: this.getStoreIdentitySettings(outletId),
    };
  }
}
