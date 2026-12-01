/**
 * RUBE-STOCK-POS v3.1 Outbound-Only Cloud Companion Sync Worker (`cloud-sync-worker.ts`)
 *
 * Security & Air-Gapped Invariants:
 * 1. Opt-In Only: When `config.enabled !== true` or no DPAPI-sealed `terminalDeviceToken` exists,
 *    the worker performs ZERO outbound HTTP requests (guaranteed 100% air-gapped safe).
 * 2. One-Way Outbound HTTPS ONLY (`POS -> Cloud Functions`). Never listens on any inbound network port
 *    and never executes remote writes against local SQLite.
 * 3. Pauses delivery automatically during UPS `LOW_POWER_READ_ONLY_LOCK`; all queued alerts remain
 *    durable inside `cloud_sync_outbox` and flush automatically with idempotency keys once power/network recovers.
 * 4. Keeps `pollSecret` strictly in server memory during the 5-minute QR pairing window and never returns
 *    `pollSecret` or `terminalDeviceToken` to browser UI clients.
 */

import {
  buildCloudPairingQrUrl,
  CURRENT_RUBE_POS_VERSION,
  isAllowedCloudApiUrl,
  type CloudCompanionStatusDto,
  type CloudPairingPollResponseDto,
  type CloudPairingStartResponseDto,
} from '../../../shared-contracts/src/cloud-companion.ts';
import type { CloudOutboxStore } from '../../../core-engine/src/runtime/cloud-outbox-store.ts';

export interface CloudSyncWorkerOptions {
  store: CloudOutboxStore;
  isWriteLockedByLowBattery: () => boolean;
  fetchFn?: typeof fetch | undefined;
  allowLocalLoopbackApi?: boolean | undefined;
  nowProvider?: (() => number) | undefined;
  requestTimeoutMs?: number | undefined;
}

interface ActivePairingSessionState {
  code6: string;
  pollSecret: string;
  expiresAtIso: string;
  apiBaseUrl: string;
}

export interface FlushOutboxResultDto {
  attempted: number;
  delivered: number;
  failed: number;
  skippedReason?:
    | 'DISABLED'
    | 'NOT_LINKED'
    | 'INVALID_API_URL'
    | 'UPS_LOW_BATTERY_LOCK'
    | 'ALREADY_FLUSHING'
    | 'EMPTY_QUEUE';
}

export class CloudSyncWorker {
  private readonly store: CloudOutboxStore;
  private readonly isWriteLockedByLowBattery: () => boolean;
  private readonly fetchFn: typeof fetch;
  private readonly allowLocalLoopbackApi: boolean;
  private readonly nowProvider: () => number;
  private readonly requestTimeoutMs: number;

  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlightFlushPromise: Promise<FlushOutboxResultDto> | null = null;
  private activePairingSession: ActivePairingSessionState | null = null;

  constructor(options: CloudSyncWorkerOptions) {
    this.store = options.store;
    this.isWriteLockedByLowBattery = options.isWriteLockedByLowBattery;
    this.fetchFn = options.fetchFn ?? fetch;
    this.allowLocalLoopbackApi =
      options.allowLocalLoopbackApi === true ||
      process.env.RUBE_CLOUD_ALLOW_LOCAL_EMULATOR === '1';
    this.nowProvider = options.nowProvider ?? (() => Date.now());
    this.requestTimeoutMs = Math.max(1000, Math.min(30_000, options.requestTimeoutMs ?? 8000));
  }

  public isRunning(): boolean {
    return this.timer !== null;
  }

  public getStatus(): CloudCompanionStatusDto {
    const config = this.store.getConfig();
    const stats = this.store.getOutboxStats();
    return {
      config,
      hasTerminalToken: this.store.hasTerminalToken(),
      pendingOutboxCount: stats.pending,
      deliveredOutboxCount: stats.delivered,
      failedOutboxCount: stats.failed,
      workerRunning: this.isRunning(),
      pausedByUpsLowBattery: this.isWriteLockedByLowBattery(),
      currentAppVersion: CURRENT_RUBE_POS_VERSION,
    };
  }

  /**
   * Starts or stops the periodic background flush timer strictly according to Opt-In config.
   * Emits ZERO outbound traffic when `config.enabled !== true` or terminal is not paired.
   */
  public syncTimerWithConfig(): void {
    this.stop();
    const cfg = this.store.getConfig();
    if (!cfg.enabled || !cfg.apiBaseUrl || !this.store.hasTerminalToken()) {
      return;
    }
    const intervalMs = Math.max(5, Math.min(300, cfg.syncIntervalSeconds)) * 1000;
    this.timer = setInterval(() => {
      void this.flushPendingOnce().catch(() => {
        // Errors are captured inside flushPendingOnce and persisted into outbox backoff state
      });
    }, intervalMs);
    this.timer.unref?.();
  }

  public stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public async flushPendingOnce(limit = 20): Promise<FlushOutboxResultDto> {
    const cfg = this.store.getConfig();
    if (!cfg.enabled) {
      return { attempted: 0, delivered: 0, failed: 0, skippedReason: 'DISABLED' };
    }
    if (!this.store.hasTerminalToken() || !cfg.linkedStoreId || !cfg.linkedTerminalId) {
      return { attempted: 0, delivered: 0, failed: 0, skippedReason: 'NOT_LINKED' };
    }
    const apiCheck = isAllowedCloudApiUrl(cfg.apiBaseUrl, this.allowLocalLoopbackApi);
    if (!apiCheck.ok) {
      return { attempted: 0, delivered: 0, failed: 0, skippedReason: 'INVALID_API_URL' };
    }
    if (this.isWriteLockedByLowBattery()) {
      return { attempted: 0, delivered: 0, failed: 0, skippedReason: 'UPS_LOW_BATTERY_LOCK' };
    }

    // Serialize flush calls cleanly: wait for any in-flight HTTP batch before checking for newly
    // enqueued outbox events so events added mid-flight never wait for the next 30s timer tick.
    if (this.inFlightFlushPromise) {
      await this.inFlightFlushPromise.catch(() => undefined);
    }

    if (this.isWriteLockedByLowBattery()) {
      return { attempted: 0, delivered: 0, failed: 0, skippedReason: 'UPS_LOW_BATTERY_LOCK' };
    }
    if (this.inFlightFlushPromise) {
      return this.inFlightFlushPromise;
    }

    const runPromise = this.executeFlushInternal(limit);
    this.inFlightFlushPromise = runPromise;
    try {
      return await runPromise;
    } finally {
      if (this.inFlightFlushPromise === runPromise) {
        this.inFlightFlushPromise = null;
      }
    }
  }

  private async executeFlushInternal(limit: number): Promise<FlushOutboxResultDto> {
    const cfg = this.store.getConfig();
    try {
      const nowMs = this.nowProvider();
      const nowIso = new Date(nowMs).toISOString();
      const batch = this.store.listPendingBatch(limit, nowIso);
      if (batch.length === 0) {
        return { attempted: 0, delivered: 0, failed: 0, skippedReason: 'EMPTY_QUEUE' };
      }

      const terminalToken = this.store.getUnsealedTerminalToken();
      if (!terminalToken) {
        return { attempted: 0, delivered: 0, failed: 0, skippedReason: 'NOT_LINKED' };
      }

      const endpoint = `${cfg.apiBaseUrl}/ingestPosOutboxBatch`;
      const eventsPayload = batch.map((row) => ({
        id: row.id,
        idempotencyKey: row.idempotencyKey,
        eventType: row.eventType,
        outletId: row.outletId,
        createdAtIso: row.createdAtIso,
        payload: JSON.parse(row.payloadJson) as Record<string, unknown>,
      }));

      let response: Response;
      try {
        response = await this.fetchFn(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${terminalToken}`,
            'X-Rube-POS-Version': CURRENT_RUBE_POS_VERSION,
          },
          body: JSON.stringify({
            storeId: cfg.linkedStoreId,
            terminalId: cfg.linkedTerminalId,
            appVersion: CURRENT_RUBE_POS_VERSION,
            events: eventsPayload,
          }),
          signal: AbortSignal.timeout(this.requestTimeoutMs),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await this.store.markBatchFailedWithBackoff(
          batch.map((r) => r.id),
          `NETWORK_ERROR: ${msg}`,
          nowMs,
          false
        );
        return { attempted: batch.length, delivered: 0, failed: batch.length };
      }

      if (response.status === 401 || response.status === 403) {
        const errBody = await response.text().catch(() => '');
        await this.store.markBatchFailedWithBackoff(
          batch.map((r) => r.id),
          `AUTH_REVOKED_HTTP_${response.status}: ${errBody.slice(0, 120)}`,
          nowMs,
          false
        );
        return { attempted: batch.length, delivered: 0, failed: batch.length };
      }

      if (!response.ok) {
        const errBody = await response.text().catch(() => '');
        await this.store.markBatchFailedWithBackoff(
          batch.map((r) => r.id),
          `CLOUD_HTTP_${response.status}: ${errBody.slice(0, 120)}`,
          nowMs,
          false
        );
        return { attempted: batch.length, delivered: 0, failed: batch.length };
      }

      const parsed = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        acceptedIds?: unknown;
        deduplicatedIds?: unknown;
        rejectedIds?: unknown;
      };

      const acceptedSet = new Set<string>();
      if (Array.isArray(parsed.acceptedIds)) {
        for (const id of parsed.acceptedIds) {
          if (typeof id === 'string') acceptedSet.add(id);
        }
      }
      if (Array.isArray(parsed.deduplicatedIds)) {
        for (const id of parsed.deduplicatedIds) {
          if (typeof id === 'string') acceptedSet.add(id);
        }
      }
      if (acceptedSet.size === 0 && parsed.ok !== false && !Array.isArray(parsed.rejectedIds)) {
        for (const row of batch) acceptedSet.add(row.id);
      }

      const deliveredIds = batch.filter((r) => acceptedSet.has(r.id)).map((r) => r.id);
      const rejectedMap = new Map<string, string>();
      if (Array.isArray(parsed.rejectedIds)) {
        for (const entry of parsed.rejectedIds) {
          if (
            entry &&
            typeof entry === 'object' &&
            typeof (entry as { id?: unknown }).id === 'string'
          ) {
            rejectedMap.set(
              String((entry as { id: string }).id),
              String((entry as { reason?: unknown }).reason ?? 'REJECTED_BY_CLOUD')
            );
          }
        }
      }

      if (deliveredIds.length > 0) {
        await this.store.markDelivered(deliveredIds, nowIso);
      }

      const failedIds = batch
        .filter((r) => !acceptedSet.has(r.id))
        .map((r) => r.id);
      if (failedIds.length > 0) {
        const firstReason = rejectedMap.get(failedIds[0]!) ?? 'PARTIAL_REJECT';
        await this.store.markBatchFailedWithBackoff(failedIds, firstReason, nowMs, false);
      }

      return {
        attempted: batch.length,
        delivered: deliveredIds.length,
        failed: failedIds.length,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.store.recordSyncMetadata({ lastSyncError: msg.slice(0, 400) }).catch(() => {});
      return { attempted: 0, delivered: 0, failed: 0 };
    }
  }

  /**
   * Starts a 5-minute single-use QR pairing session with the Cloud Companion API.
   * Keeps `pollSecret` in POS server memory only.
   */
  public async startPairingSession(params: {
    storeName: string;
    countryCode: string;
    currencyCode: string;
    profile: string;
    terminalLabel?: string;
    apiBaseUrlOverride?: string;
    webPortalBaseUrlOverride?: string;
  }): Promise<CloudPairingStartResponseDto> {
    const cfg = this.store.getConfig();
    const apiBaseUrl = (params.apiBaseUrlOverride?.trim() || cfg.apiBaseUrl).replace(/\/+$/, '');
    const webPortalBaseUrl = (params.webPortalBaseUrlOverride?.trim() || cfg.webPortalBaseUrl).replace(
      /\/+$/,
      ''
    );

    const apiCheck = isAllowedCloudApiUrl(apiBaseUrl, this.allowLocalLoopbackApi);
    if (!apiCheck.ok) {
      throw new Error(
        `HTTP 400 Bad Request: Cloud API URL ไม่ถูกต้องหรือต้องใช้ HTTPS (${apiCheck.reason ?? 'INVALID'})`
      );
    }

    const res = await this.fetchFn(`${apiBaseUrl}/createPairingSession`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Rube-POS-Version': CURRENT_RUBE_POS_VERSION,
      },
      body: JSON.stringify({
        storeName: params.storeName,
        countryCode: params.countryCode,
        currencyCode: params.currencyCode,
        profile: params.profile,
        terminalLabel: params.terminalLabel ?? 'POS-TERM-01',
        appVersion: CURRENT_RUBE_POS_VERSION,
      }),
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });

    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(
        `HTTP 502 Bad Gateway: ไม่สามารถสร้างรหัสจับคู่ Cloud ได้ (HTTP ${res.status} ${txt.slice(0, 120)})`
      );
    }

    const data = (await res.json()) as {
      code6?: unknown;
      pollSecret?: unknown;
      expiresAtIso?: unknown;
      pollIntervalMs?: unknown;
    };

    const code6 = typeof data.code6 === 'string' ? data.code6.trim().toUpperCase() : '';
    const pollSecret = typeof data.pollSecret === 'string' ? data.pollSecret.trim() : '';
    const expiresAtIso =
      typeof data.expiresAtIso === 'string' && data.expiresAtIso.trim()
        ? data.expiresAtIso.trim()
        : new Date(this.nowProvider() + 5 * 60 * 1000).toISOString();

    if (!code6 || code6.length < 6 || pollSecret.length < 16) {
      throw new Error('HTTP 502 Bad Gateway: Invalid pairing session response from Cloud API');
    }

    // Persist API base URL if updated via override (keeping enabled unchanged until claimed)
    if (apiBaseUrl !== cfg.apiBaseUrl || (webPortalBaseUrl && webPortalBaseUrl !== cfg.webPortalBaseUrl)) {
      await this.store.updateConfig({
        apiBaseUrl,
        ...(webPortalBaseUrl ? { webPortalBaseUrl } : {}),
      });
    }

    this.activePairingSession = {
      code6,
      pollSecret,
      expiresAtIso,
      apiBaseUrl,
    };

    const effectiveWebBase =
      webPortalBaseUrl || apiBaseUrl.replace(/\/api\/cloud$/i, '');

    return {
      code6,
      qrPayloadUrl: buildCloudPairingQrUrl(effectiveWebBase, code6),
      expiresAtIso,
      pollIntervalMs:
        typeof data.pollIntervalMs === 'number' && data.pollIntervalMs >= 1000
          ? Math.min(10_000, Math.floor(data.pollIntervalMs))
          : 3000,
    };
  }

  /**
   * Polls the active pairing session once. When claimed by the Owner PWA, stores the
   * one-time `terminalDeviceToken` sealed via DPAPI-AES256-GCM and clears `pollSecret`.
   */
  public async pollPairingSession(actorUserId?: string | null): Promise<CloudPairingPollResponseDto> {
    const session = this.activePairingSession;
    if (!session) {
      return { status: 'EXPIRED' };
    }
    if (this.nowProvider() >= Date.parse(session.expiresAtIso)) {
      this.activePairingSession = null;
      return { status: 'EXPIRED' };
    }

    const res = await this.fetchFn(`${session.apiBaseUrl}/pollPairingSession`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Rube-POS-Version': CURRENT_RUBE_POS_VERSION,
      },
      body: JSON.stringify({
        code6: session.code6,
        pollSecret: session.pollSecret,
      }),
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });

    if (res.status === 404 || res.status === 410) {
      this.activePairingSession = null;
      return { status: 'EXPIRED' };
    }
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`HTTP 502 Bad Gateway: Pairing poll failed (HTTP ${res.status} ${txt.slice(0, 120)})`);
    }

    const data = (await res.json()) as {
      status?: unknown;
      storeId?: unknown;
      terminalId?: unknown;
      ownerLabel?: unknown;
      terminalDeviceToken?: unknown;
    };

    if (data.status === 'EXPIRED') {
      this.activePairingSession = null;
      return { status: 'EXPIRED' };
    }

    if (data.status === 'CLAIMED') {
      const storeId = typeof data.storeId === 'string' ? data.storeId.trim() : '';
      const terminalId = typeof data.terminalId === 'string' ? data.terminalId.trim() : '';
      const ownerLabel = typeof data.ownerLabel === 'string' ? data.ownerLabel.trim() : 'Owner';
      const terminalDeviceToken =
        typeof data.terminalDeviceToken === 'string' ? data.terminalDeviceToken.trim() : '';

      if (!storeId || !terminalId || terminalDeviceToken.length < 16) {
        throw new Error('HTTP 502 Bad Gateway: Incomplete CLAIMED pairing payload from Cloud API');
      }

      await this.store.savePairedTerminal({
        linkedStoreId: storeId,
        linkedTerminalId: terminalId,
        linkedOwnerLabel: ownerLabel,
        terminalDeviceToken,
        enableCloudSync: true,
        actorUserId,
      });
      this.activePairingSession = null;
      this.syncTimerWithConfig();

      return {
        status: 'CLAIMED',
        linkedStoreId: storeId,
        linkedTerminalId: terminalId,
        linkedOwnerLabel: ownerLabel,
      };
    }

    return { status: 'PENDING' };
  }

  /**
   * Disconnects this POS terminal from Cloud Companion, notifies the cloud to revoke the token
   * (best-effort if online), wipes the local DPAPI-sealed token, and disables cloud sync.
   */
  public async disconnectAndRevoke(actorUserId?: string | null): Promise<CloudCompanionStatusDto> {
    const cfg = this.store.getConfig();
    const token = this.store.hasTerminalToken() ? this.store.getUnsealedTerminalToken() : null;

    if (token && cfg.apiBaseUrl) {
      const apiCheck = isAllowedCloudApiUrl(cfg.apiBaseUrl, this.allowLocalLoopbackApi);
      if (apiCheck.ok) {
        try {
          await this.fetchFn(`${cfg.apiBaseUrl}/revokeTerminal`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              storeId: cfg.linkedStoreId,
              terminalId: cfg.linkedTerminalId,
            }),
            signal: AbortSignal.timeout(5000),
          });
        } catch {
          // Offline disconnect must ALWAYS succeed locally even when cloud is unreachable
        }
      }
    }

    this.activePairingSession = null;
    await this.store.clearPairedTerminal({
      disableCloudSync: true,
      actorUserId,
    });
    this.stop();
    return this.getStatus();
  }
}
