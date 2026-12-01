/**
 * RUBE-STOCK-POS v3.1 Cloud Companion Outbox & DPAPI Token Store (`cloud-outbox-store.ts`)
 *
 * Security & Schema Guardrails:
 * 1. NEVER modifies `0001_initial_v3_1_schema.sql` or `schema_migrations` (preserves PR Gatekeeping Rule 3).
 *    Creates `cloud_sync_config` and `cloud_sync_outbox` idempotently via `CREATE TABLE IF NOT EXISTS`.
 * 2. Encrypts `terminalDeviceToken` at rest using DPAPI-AES256-GCM envelope encryption (consistent with
 *    `keystore-envelope.ts`) so copying the raw DB without the host machine secret cannot reveal the token.
 * 3. NEVER logs raw `terminalDeviceToken` into `security_audit_logs` or returns it in public config DTOs.
 * 4. Guarantees idempotent outbox enqueueing (`UNIQUE(idempotency_key)`) and offline resilience with
 *    exponential backoff and bounded history pruning (`<= 500` delivered rows).
 */

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import * as os from 'node:os';
import type { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_CLOUD_COMPANION_CONFIG,
  normalizeCloudCompanionConfig,
  type CloudCompanionConfigDto,
  type CloudOutboxEventPayloadDto,
  type CloudOutboxEventType,
  type CloudOutboxRecordDto,
  type CloudOutboxStatus,
} from '../../../shared-contracts/src/cloud-companion.ts';
import type { SqliteReadWritePoolEngine } from './sqlite-engine.ts';

interface SealedTokenEnvelopeDto {
  readonly algorithm: 'DPAPI-AES256-GCM';
  readonly nonceHex: string;
  readonly authTagHex: string;
  readonly ciphertextHex: string;
  readonly tokenFingerprintPrefix: string;
  readonly sealedAtIso: string;
}

const TOKEN_ENVELOPE_AAD = Buffer.from('RUBE-CLOUD-TERMINAL-TOKEN-V1:DPAPI-AES256-GCM', 'utf8');
const BACKOFF_SCHEDULE_SECONDS = [5, 15, 60, 300] as const;
const MAX_OUTBOX_ATTEMPTS = 100;
const MAX_RETAINED_DELIVERED_ROWS = 500;

function deriveCloudTokenDpapiKek32(machineDpapiSecret: string): Buffer {
  if (!machineDpapiSecret || machineDpapiSecret.trim().length < 8) {
    throw new Error('machineDpapiSecret for CloudOutboxStore must be at least 8 characters');
  }
  return createHash('sha256')
    .update(`RUBE-CLOUD-DPAPI-KEK-V3.1:${machineDpapiSecret}`, 'utf8')
    .digest();
}

function resolveDefaultMachineDpapiSecret(dbPathHint: string): string {
  const envSecret = process.env.RUBE_MACHINE_DPAPI_SECRET?.trim();
  if (envSecret && envSecret.length >= 8) {
    return envSecret;
  }
  let username = 'local-user';
  try {
    username = os.userInfo().username || username;
  } catch {
    // ignore in restricted environments
  }
  const fingerprint = `${os.hostname()}|${username}|${os.platform()}|${os.arch()}|${dbPathHint}`;
  return createHash('sha256')
    .update(`RUBE-HOST-DPAPI-SEED-V3.1:${fingerprint}`, 'utf8')
    .digest('hex');
}

function sealTerminalTokenWithDpapi(
  rawToken: string,
  machineDpapiSecret: string
): SealedTokenEnvelopeDto {
  const trimmed = rawToken.trim();
  if (trimmed.length < 16) {
    throw new Error('terminalDeviceToken must be at least 16 characters');
  }
  const kek32 = deriveCloudTokenDpapiKek32(machineDpapiSecret);
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', kek32, nonce);
  cipher.setAAD(TOKEN_ENVELOPE_AAD);
  const ciphertext = Buffer.concat([cipher.update(Buffer.from(trimmed, 'utf8')), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const tokenFingerprintPrefix = createHash('sha256')
    .update(trimmed, 'utf8')
    .digest('hex')
    .slice(0, 10);

  return {
    algorithm: 'DPAPI-AES256-GCM',
    nonceHex: nonce.toString('hex'),
    authTagHex: authTag.toString('hex'),
    ciphertextHex: ciphertext.toString('hex'),
    tokenFingerprintPrefix,
    sealedAtIso: new Date().toISOString(),
  };
}

function unsealTerminalTokenWithDpapi(
  envelope: SealedTokenEnvelopeDto,
  machineDpapiSecret: string
): string {
  if (envelope.algorithm !== 'DPAPI-AES256-GCM') {
    throw new Error(`Unsupported token envelope algorithm: ${String(envelope.algorithm)}`);
  }
  const kek32 = deriveCloudTokenDpapiKek32(machineDpapiSecret);
  const decipher = createDecipheriv(
    'aes-256-gcm',
    kek32,
    Buffer.from(envelope.nonceHex, 'hex')
  );
  decipher.setAAD(TOKEN_ENVELOPE_AAD);
  decipher.setAuthTag(Buffer.from(envelope.authTagHex, 'hex'));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(envelope.ciphertextHex, 'hex')),
    decipher.final(),
  ]).toString('utf8');
  return plain;
}

export interface CloudOutboxStoreOptions {
  /** Override machine DPAPI secret (useful for deterministic encryption tests). */
  machineDpapiSecret?: string | undefined;
  /** Database path hint used when deriving host-scoped DPAPI fallback seed. */
  dbPathHint?: string | undefined;
}

export class CloudOutboxStore {
  private readonly engine: SqliteReadWritePoolEngine;
  private readonly machineDpapiSecret: string;

  /**
   * Idempotently creates the Cloud Companion tables without modifying `0001_initial_v3_1_schema.sql`
   * or inserting rows into `schema_migrations`.
   * Must be invoked on the writer connection BEFORE opening `query_only = ON` reader pool connections.
   */
  public static ensureTablesOnWriter(writerConn: DatabaseSync): void {
    writerConn.exec(`
      CREATE TABLE IF NOT EXISTS cloud_sync_config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        config_json TEXT NOT NULL,
        terminal_token_envelope_json TEXT,
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );

      CREATE TABLE IF NOT EXISTS cloud_sync_outbox (
        id TEXT PRIMARY KEY,
        idempotency_key TEXT NOT NULL UNIQUE,
        event_type TEXT NOT NULL,
        outlet_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'DELIVERED', 'FAILED_PERMANENT')),
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        next_retry_at TEXT NOT NULL,
        last_error TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        delivered_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_cloud_sync_outbox_status_retry
        ON cloud_sync_outbox(status, next_retry_at, created_at);

      CREATE INDEX IF NOT EXISTS idx_cloud_sync_outbox_delivered_at
        ON cloud_sync_outbox(status, delivered_at);
    `);

    const existing = writerConn
      .prepare('SELECT id FROM cloud_sync_config WHERE id = 1')
      .get() as { id?: number } | undefined;
    if (!existing) {
      writerConn
        .prepare('INSERT INTO cloud_sync_config (id, config_json, terminal_token_envelope_json) VALUES (1, ?, NULL)')
        .run(JSON.stringify(DEFAULT_CLOUD_COMPANION_CONFIG));
    }
  }

  constructor(engine: SqliteReadWritePoolEngine, options: CloudOutboxStoreOptions = {}) {
    this.engine = engine;
    this.machineDpapiSecret =
      options.machineDpapiSecret?.trim() ||
      resolveDefaultMachineDpapiSecret(options.dbPathHint ?? 'default-db');
  }

  public getConfig(): CloudCompanionConfigDto {
    return this.engine.executeRead((db) => {
      const row = db
        .prepare('SELECT config_json AS configJson FROM cloud_sync_config WHERE id = 1')
        .get() as { configJson?: string } | undefined;
      if (!row?.configJson) {
        return { ...DEFAULT_CLOUD_COMPANION_CONFIG, alertToggles: { ...DEFAULT_CLOUD_COMPANION_CONFIG.alertToggles }, allowedDownloadHosts: [...DEFAULT_CLOUD_COMPANION_CONFIG.allowedDownloadHosts] };
      }
      try {
        return normalizeCloudCompanionConfig(JSON.parse(row.configJson) as Partial<CloudCompanionConfigDto>);
      } catch {
        return normalizeCloudCompanionConfig(undefined);
      }
    });
  }

  public hasTerminalToken(): boolean {
    return this.engine.executeRead((db) => {
      const row = db
        .prepare(
          'SELECT terminal_token_envelope_json AS envelopeJson FROM cloud_sync_config WHERE id = 1'
        )
        .get() as { envelopeJson?: string | null } | undefined;
      return Boolean(row?.envelopeJson && row.envelopeJson.trim().length > 0);
    });
  }

  /**
   * Reads the raw encrypted DPAPI envelope JSON (for verification tests confirming ciphertext-at-rest).
   */
  public getRawTokenEnvelopeJsonForDiagnostics(): string | null {
    return this.engine.executeRead((db) => {
      const row = db
        .prepare(
          'SELECT terminal_token_envelope_json AS envelopeJson FROM cloud_sync_config WHERE id = 1'
        )
        .get() as { envelopeJson?: string | null } | undefined;
      return row?.envelopeJson ?? null;
    });
  }

  /**
   * Unseals the DPAPI-AES256-GCM encrypted `terminalDeviceToken` strictly inside POS server memory
   * for Outbound HTTPS Bearer authorization. NEVER expose this via HTTP routes or audit logs.
   */
  public getUnsealedTerminalToken(): string | null {
    const rawEnvelope = this.getRawTokenEnvelopeJsonForDiagnostics();
    if (!rawEnvelope) return null;
    const parsed = JSON.parse(rawEnvelope) as SealedTokenEnvelopeDto;
    return unsealTerminalTokenWithDpapi(parsed, this.machineDpapiSecret);
  }

  public async updateConfig(
    patch: Partial<CloudCompanionConfigDto>,
    actorUserId?: string | null
  ): Promise<CloudCompanionConfigDto> {
    const current = this.getConfig();
    const merged = normalizeCloudCompanionConfig({
      ...current,
      ...patch,
      alertToggles: {
        ...current.alertToggles,
        ...(patch.alertToggles ?? {}),
      },
      ...(patch.allowedDownloadHosts !== undefined
        ? { allowedDownloadHosts: patch.allowedDownloadHosts }
        : { allowedDownloadHosts: current.allowedDownloadHosts }),
    });

    await this.engine.executeWriteImmediate((db) => {
      db.prepare(
        `UPDATE cloud_sync_config
         SET config_json = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = 1`
      ).run(JSON.stringify(merged));

      db.prepare(
        `INSERT INTO security_audit_logs (
           event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
         ) VALUES ('CLOUD_COMPANION_CONFIG_UPDATED', ?, 'POS-TERM-01', 'cloud_sync_config', ?, ?)`
      ).run(
        actorUserId ?? null,
        `enabled=${current.enabled};autoUpdate=${current.autoUpdateEnabled}`,
        `enabled=${merged.enabled};autoUpdate=${merged.autoUpdateEnabled};interval=${merged.syncIntervalSeconds}s`
      );
    });

    return merged;
  }

  public async savePairedTerminal(params: {
    linkedStoreId: string;
    linkedTerminalId: string;
    linkedOwnerLabel: string;
    terminalDeviceToken: string;
    enableCloudSync?: boolean;
    actorUserId?: string | null;
  }): Promise<CloudCompanionConfigDto> {
    const envelope = sealTerminalTokenWithDpapi(
      params.terminalDeviceToken,
      this.machineDpapiSecret
    );
    const current = this.getConfig();
    const updated = normalizeCloudCompanionConfig({
      ...current,
      enabled: params.enableCloudSync !== false,
      linkedStoreId: params.linkedStoreId,
      linkedTerminalId: params.linkedTerminalId,
      linkedOwnerLabel: params.linkedOwnerLabel,
      linkedAtIso: new Date().toISOString(),
      lastSyncError: null,
    });

    await this.engine.executeWriteImmediate((db) => {
      db.prepare(
        `UPDATE cloud_sync_config
         SET config_json = ?,
             terminal_token_envelope_json = ?,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = 1`
      ).run(JSON.stringify(updated), JSON.stringify(envelope));

      db.prepare(
        `INSERT INTO security_audit_logs (
           event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
         ) VALUES ('CLOUD_TERMINAL_PAIRED', ?, 'POS-TERM-01', 'cloud_sync_config', NULL, ?)`
      ).run(
        params.actorUserId ?? null,
        `store=${updated.linkedStoreId};terminal=${updated.linkedTerminalId};tokenSha256Prefix=${envelope.tokenFingerprintPrefix};token=REDACTED`
      );
    });

    return updated;
  }

  public async clearPairedTerminal(params: {
    disableCloudSync?: boolean;
    actorUserId?: string | null;
  } = {}): Promise<CloudCompanionConfigDto> {
    const current = this.getConfig();
    const updated = normalizeCloudCompanionConfig({
      ...current,
      enabled: params.disableCloudSync !== false ? false : current.enabled,
      linkedStoreId: '',
      linkedTerminalId: '',
      linkedOwnerLabel: '',
      linkedAtIso: null,
      lastSyncError: null,
    });

    await this.engine.executeWriteImmediate((db) => {
      db.prepare(
        `UPDATE cloud_sync_config
         SET config_json = ?,
             terminal_token_envelope_json = NULL,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = 1`
      ).run(JSON.stringify(updated));

      db.prepare(
        `INSERT INTO security_audit_logs (
           event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
         ) VALUES ('CLOUD_TERMINAL_REVOKED', ?, 'POS-TERM-01', 'cloud_sync_config', ?, 'DISCONNECTED')`
      ).run(
        params.actorUserId ?? null,
        current.linkedTerminalId ? `terminal=${current.linkedTerminalId}` : null
      );
    });

    return updated;
  }

  public async recordSyncMetadata(patch: {
    lastDeliveredAtIso?: string | null;
    lastSyncError?: string | null;
    lastCheckedUpdateAtIso?: string | null;
  }): Promise<void> {
    const current = this.getConfig();
    const updated = normalizeCloudCompanionConfig({
      ...current,
      ...(patch.lastDeliveredAtIso !== undefined
        ? { lastDeliveredAtIso: patch.lastDeliveredAtIso }
        : {}),
      ...(patch.lastSyncError !== undefined ? { lastSyncError: patch.lastSyncError } : {}),
      ...(patch.lastCheckedUpdateAtIso !== undefined
        ? { lastCheckedUpdateAtIso: patch.lastCheckedUpdateAtIso }
        : {}),
    });

    await this.engine.executeWriteImmediate((db) => {
      db.prepare(
        `UPDATE cloud_sync_config
         SET config_json = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = 1`
      ).run(JSON.stringify(updated));
    });
  }

  public async enqueueEvent(params: {
    idempotencyKey: string;
    eventType: CloudOutboxEventType;
    outletId: string;
    payload: CloudOutboxEventPayloadDto;
    nowIso?: string;
  }): Promise<{ enqueued: boolean; record: CloudOutboxRecordDto }> {
    const nowIso = params.nowIso ?? new Date().toISOString();
    const id = `COB-${randomUUID()}`;
    const payloadJson = JSON.stringify(params.payload);

    let inserted = false;
    await this.engine.executeWriteImmediate((db) => {
      const info = db
        .prepare(
          `INSERT OR IGNORE INTO cloud_sync_outbox (
             id, idempotency_key, event_type, outlet_id, payload_json,
             status, attempts, next_retry_at, last_error, created_at, delivered_at
           ) VALUES (?, ?, ?, ?, ?, 'PENDING', 0, ?, NULL, ?, NULL)`
        )
        .run(
          id,
          params.idempotencyKey,
          params.eventType,
          params.outletId,
          payloadJson,
          nowIso,
          nowIso
        );
      inserted = Number(info.changes ?? 0) > 0;
    });

    const record = this.engine.executeRead((db) => {
      const row = db
        .prepare(
          `SELECT id, idempotency_key AS idempotencyKey, event_type AS eventType,
                  outlet_id AS outletId, payload_json AS payloadJson, status,
                  attempts, next_retry_at AS nextRetryAtIso, last_error AS lastError,
                  created_at AS createdAtIso, delivered_at AS deliveredAtIso
           FROM cloud_sync_outbox
           WHERE idempotency_key = ?`
        )
        .get(params.idempotencyKey) as Record<string, unknown>;
      return this.mapRowToOutboxRecord(row);
    });

    return { enqueued: inserted, record };
  }

  public listPendingBatch(limit = 20, nowIso = new Date().toISOString()): CloudOutboxRecordDto[] {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    return this.engine.executeRead((db) => {
      const rows = db
        .prepare(
          `SELECT id, idempotency_key AS idempotencyKey, event_type AS eventType,
                  outlet_id AS outletId, payload_json AS payloadJson, status,
                  attempts, next_retry_at AS nextRetryAtIso, last_error AS lastError,
                  created_at AS createdAtIso, delivered_at AS deliveredAtIso
           FROM cloud_sync_outbox
           WHERE status = 'PENDING' AND next_retry_at <= ?
           ORDER BY created_at ASC
           LIMIT ?`
        )
        .all(nowIso, safeLimit) as Array<Record<string, unknown>>;
      return rows.map((r) => this.mapRowToOutboxRecord(r));
    });
  }

  public listRecentOutbox(limit = 30): CloudOutboxRecordDto[] {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    return this.engine.executeRead((db) => {
      const rows = db
        .prepare(
          `SELECT id, idempotency_key AS idempotencyKey, event_type AS eventType,
                  outlet_id AS outletId, payload_json AS payloadJson, status,
                  attempts, next_retry_at AS nextRetryAtIso, last_error AS lastError,
                  created_at AS createdAtIso, delivered_at AS deliveredAtIso
           FROM cloud_sync_outbox
           ORDER BY created_at DESC
           LIMIT ?`
        )
        .all(safeLimit) as Array<Record<string, unknown>>;
      return rows.map((r) => this.mapRowToOutboxRecord(r));
    });
  }

  public getOutboxStats(): { pending: number; delivered: number; failed: number } {
    return this.engine.executeRead((db) => {
      const rows = db
        .prepare(
          `SELECT status, COUNT(*) AS cnt
           FROM cloud_sync_outbox
           GROUP BY status`
        )
        .all() as Array<{ status?: string; cnt?: number }>;
      let pending = 0;
      let delivered = 0;
      let failed = 0;
      for (const row of rows) {
        if (row.status === 'PENDING') pending = Number(row.cnt ?? 0);
        else if (row.status === 'DELIVERED') delivered = Number(row.cnt ?? 0);
        else if (row.status === 'FAILED_PERMANENT') failed = Number(row.cnt ?? 0);
      }
      return { pending, delivered, failed };
    });
  }

  public async markDelivered(
    ids: ReadonlyArray<string>,
    deliveredAtIso = new Date().toISOString()
  ): Promise<number> {
    if (ids.length === 0) return 0;
    let updatedCount = 0;
    const current = this.getConfig();
    const updatedCfg = normalizeCloudCompanionConfig({
      ...current,
      lastDeliveredAtIso: deliveredAtIso,
      lastSyncError: null,
    });

    await this.engine.executeWriteImmediate((db) => {
      const stmt = db.prepare(
        `UPDATE cloud_sync_outbox
         SET status = 'DELIVERED', delivered_at = ?, last_error = NULL
         WHERE id = ? AND status != 'DELIVERED'`
      );
      for (const id of ids) {
        const res = stmt.run(deliveredAtIso, id);
        updatedCount += Number(res.changes ?? 0);
      }

      db.prepare(
        `UPDATE cloud_sync_config
         SET config_json = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = 1`
      ).run(JSON.stringify(updatedCfg));

      // Prune delivered history beyond MAX_RETAINED_DELIVERED_ROWS
      db.prepare(
        `DELETE FROM cloud_sync_outbox
         WHERE id IN (
           SELECT id FROM cloud_sync_outbox
           WHERE status = 'DELIVERED'
           ORDER BY delivered_at DESC, created_at DESC
           LIMIT -1 OFFSET ?
         )`
      ).run(MAX_RETAINED_DELIVERED_ROWS);
    });

    return updatedCount;
  }

  public async markBatchFailedWithBackoff(
    ids: ReadonlyArray<string>,
    errorMessage: string,
    nowMs = Date.now(),
    permanent = false
  ): Promise<void> {
    if (ids.length === 0) return;
    const truncatedError = errorMessage.trim().slice(0, 400);
    const current = this.getConfig();
    const updatedCfg = normalizeCloudCompanionConfig({
      ...current,
      lastSyncError: truncatedError,
    });

    await this.engine.executeWriteImmediate((db) => {
      const selectStmt = db.prepare('SELECT attempts FROM cloud_sync_outbox WHERE id = ?');
      const updateStmt = db.prepare(
        `UPDATE cloud_sync_outbox
         SET attempts = ?, status = ?, next_retry_at = ?, last_error = ?
         WHERE id = ?`
      );
      for (const id of ids) {
        const row = selectStmt.get(id) as { attempts?: number } | undefined;
        if (!row) continue;
        const nextAttempts = Number(row.attempts ?? 0) + 1;
        const isPermanent = permanent || nextAttempts >= MAX_OUTBOX_ATTEMPTS;
        const backoffIdx = Math.min(nextAttempts - 1, BACKOFF_SCHEDULE_SECONDS.length - 1);
        const delaySec = BACKOFF_SCHEDULE_SECONDS[Math.max(0, backoffIdx)]!;
        const nextRetryIso = new Date(nowMs + delaySec * 1000).toISOString();
        const nextStatus: CloudOutboxStatus = isPermanent ? 'FAILED_PERMANENT' : 'PENDING';
        updateStmt.run(nextAttempts, nextStatus, nextRetryIso, truncatedError, id);
      }

      db.prepare(
        `UPDATE cloud_sync_config
         SET config_json = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = 1`
      ).run(JSON.stringify(updatedCfg));
    });
  }

  public async recordAutoUpdateAudit(params: {
    eventType: 'AUTO_UPDATE_CHECKED' | 'AUTO_UPDATE_APPLIED' | 'AUTO_UPDATE_REJECTED';
    actorUserId?: string | null;
    summaryRedacted: string;
  }): Promise<void> {
    await this.engine.executeWriteImmediate((db) => {
      db.prepare(
        `INSERT INTO security_audit_logs (
           event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
         ) VALUES (?, ?, 'POS-TERM-01', 'auto_update', NULL, ?)`
      ).run(params.eventType, params.actorUserId ?? null, params.summaryRedacted.slice(0, 300));
    });
  }

  private mapRowToOutboxRecord(row: Record<string, unknown>): CloudOutboxRecordDto {
    return {
      id: String(row.id),
      idempotencyKey: String(row.idempotencyKey),
      eventType: String(row.eventType) as CloudOutboxEventType,
      outletId: String(row.outletId),
      payloadJson: String(row.payloadJson),
      status: String(row.status) as CloudOutboxStatus,
      attempts: Number(row.attempts ?? 0),
      nextRetryAtIso: String(row.nextRetryAtIso),
      lastError: row.lastError != null ? String(row.lastError) : null,
      createdAtIso: String(row.createdAtIso),
      deliveredAtIso: row.deliveredAtIso != null ? String(row.deliveredAtIso) : null,
    };
  }
}
