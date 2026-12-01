/**
 * RUBE-STOCK-POS v3.1 Offline-Ed25519 Signed Auto-Update Service (`auto-update-service.ts`)
 *
 * Security Chain (Zero-Trust Supply Chain Defense):
 * 1. Opt-In Default OFF: When `autoUpdateEnabled === false`, background checks emit 0 network requests.
 * 2. Offline Ed25519 Signature Verification: Verifies `latest.json` canonical payload against the
 *    embedded Ed25519 public key whose private key stays offline on the developer's machine.
 * 3. Anti-Downgrade Protection: Rejects any manifest whose semver is `<= currentVersion`.
 * 4. Strict HTTPS + Host Allowlist: Rejects non-HTTPS URLs, embedded credentials, untrusted domains,
 *    and open redirects to non-allowlisted hosts.
 * 5. Pre-Update Encrypted SQLite Snapshot: Creates a full encrypted SQLite backup in `usb-backups/`
 *    BEFORE launching any installer.
 * 6. Byte-Exact SHA-256 Verification: Computes SHA-256 over the downloaded `Setup.exe` and compares
 *    with `timingSafeEqual` against the signed manifest before launching `Setup.exe --silent`.
 */

import { spawn } from 'node:child_process';
import { createHash, createPublicKey, timingSafeEqual, verify as cryptoVerify } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  canonicalizeReleaseManifestForSigning,
  compareSemver,
  CURRENT_RUBE_POS_VERSION,
  isAllowedHttpsDownloadUrl,
  parseSemverTriplet,
  type AutoUpdateApplyResultDto,
  type AutoUpdateCheckResultDto,
  type SignedReleaseManifestDto,
} from '../../../shared-contracts/src/cloud-companion.ts';
import type { CloudOutboxStore } from '../../../core-engine/src/runtime/cloud-outbox-store.ts';

/**
 * Default embedded Ed25519 SPKI public key.
 * Replace with the public key generated offline via `npm run release:keygen` prior to publishing
 * signed production releases (never commit the matching `.private.pem` to git).
 */
export const DEFAULT_EMBEDDED_RELEASE_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAiwZaAPHk/5UA+uZu9GG4ROuqpYXdxMx6SEtB33+5i0M=
-----END PUBLIC KEY-----
`;

const MAX_INSTALLER_DOWNLOAD_BYTES = 250 * 1024 * 1024; // 250 MB safety cap

export interface AutoUpdateServiceOptions {
  store: CloudOutboxStore;
  updatesTempDir: string;
  createPreUpdateBackupFn: (backupLabel: string) => Promise<string>;
  currentVersion?: string | undefined;
  trustedPublicKeyPem?: string | undefined;
  fetchFn?: typeof fetch | undefined;
  allowLocalLoopback?: boolean | undefined;
  spawnInstallerFn?: ((installerPath: string, args: string[]) => Promise<void> | void) | undefined;
  onBeforeShutdownForUpdate?: (() => Promise<void> | void) | undefined;
  requestTimeoutMs?: number | undefined;
}

function isSignedManifestShape(raw: unknown): raw is SignedReleaseManifestDto {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  if (obj.product !== 'RUBE-STOCK-POS') return false;
  if (typeof obj.version !== 'string' || !parseSemverTriplet(obj.version)) return false;
  if (typeof obj.downloadUrl !== 'string' || !obj.downloadUrl.trim()) return false;
  if (typeof obj.sha256Hex !== 'string' || !/^[0-9a-fA-F]{64}$/.test(obj.sha256Hex)) return false;
  if (
    typeof obj.sizeBytes !== 'number' ||
    !Number.isSafeInteger(obj.sizeBytes) ||
    obj.sizeBytes <= 0 ||
    obj.sizeBytes > MAX_INSTALLER_DOWNLOAD_BYTES
  ) {
    return false;
  }
  if (
    typeof obj.minSchemaVersion !== 'number' ||
    !Number.isSafeInteger(obj.minSchemaVersion) ||
    obj.minSchemaVersion < 1
  ) {
    return false;
  }
  if (!obj.releaseNotes || typeof obj.releaseNotes !== 'object') return false;
  const notes = obj.releaseNotes as Record<string, unknown>;
  if (
    typeof notes.lo !== 'string' ||
    typeof notes.th !== 'string' ||
    typeof notes.en !== 'string'
  ) {
    return false;
  }
  if (typeof obj.publishedAtIso !== 'string' || !obj.publishedAtIso.trim()) return false;
  if (typeof obj.keyId !== 'string' || !obj.keyId.trim()) return false;
  if (typeof obj.ed25519SignatureBase64 !== 'string' || !obj.ed25519SignatureBase64.trim()) {
    return false;
  }
  return true;
}

export class AutoUpdateService {
  private readonly store: CloudOutboxStore;
  private readonly updatesTempDir: string;
  private readonly createPreUpdateBackupFn: (backupLabel: string) => Promise<string>;
  private readonly currentVersion: string;
  private readonly trustedPublicKeyPem: string;
  private readonly fetchFn: typeof fetch;
  private readonly allowLocalLoopback: boolean;
  private readonly spawnInstallerFn: (installerPath: string, args: string[]) => Promise<void> | void;
  private readonly onBeforeShutdownForUpdate?: (() => Promise<void> | void) | undefined;
  private readonly requestTimeoutMs: number;

  constructor(options: AutoUpdateServiceOptions) {
    this.store = options.store;
    this.updatesTempDir = options.updatesTempDir;
    this.createPreUpdateBackupFn = options.createPreUpdateBackupFn;
    this.currentVersion = options.currentVersion ?? CURRENT_RUBE_POS_VERSION;
    this.trustedPublicKeyPem =
      options.trustedPublicKeyPem?.trim() ||
      process.env.RUBE_RELEASE_PUBLIC_KEY_PEM?.trim() ||
      DEFAULT_EMBEDDED_RELEASE_PUBLIC_KEY_PEM;
    this.fetchFn = options.fetchFn ?? fetch;
    this.allowLocalLoopback =
      options.allowLocalLoopback === true ||
      process.env.RUBE_CLOUD_ALLOW_LOCAL_EMULATOR === '1';
    this.requestTimeoutMs = Math.max(1000, Math.min(60_000, options.requestTimeoutMs ?? 12_000));
    this.onBeforeShutdownForUpdate = options.onBeforeShutdownForUpdate;
    this.spawnInstallerFn =
      options.spawnInstallerFn ??
      ((installerPath: string, args: string[]) => {
        const child = spawn(installerPath, args, {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        });
        child.unref();
      });
  }

  public getCurrentVersion(): string {
    return this.currentVersion;
  }

  public verifyManifestSignature(manifest: SignedReleaseManifestDto): boolean {
    try {
      const sigBytes = Buffer.from(manifest.ed25519SignatureBase64, 'base64');
      if (sigBytes.length !== 64) {
        return false;
      }
      const canonicalJson = canonicalizeReleaseManifestForSigning(manifest);
      const publicKeyObj = createPublicKey(this.trustedPublicKeyPem);
      return cryptoVerify(null, Buffer.from(canonicalJson, 'utf8'), publicKeyObj, sigBytes);
    } catch {
      return false;
    }
  }

  /**
   * Checks the configured `releaseFeedUrl` for an Ed25519-signed newer release.
   * When `force !== true` and `config.autoUpdateEnabled !== true`, emits ZERO network requests.
   */
  public async checkForUpdate(options: {
    force?: boolean;
    actorUserId?: string | null;
  } = {}): Promise<AutoUpdateCheckResultDto> {
    const checkedAtIso = new Date().toISOString();
    const cfg = this.store.getConfig();

    if (!options.force && !cfg.autoUpdateEnabled) {
      return {
        currentVersion: this.currentVersion,
        updateAvailable: false,
        verifiedSignature: false,
        manifest: null,
        checkedAtIso,
        rejectedReason: 'AUTO_UPDATE_DISABLED',
      };
    }

    if (!cfg.releaseFeedUrl) {
      return {
        currentVersion: this.currentVersion,
        updateAvailable: false,
        verifiedSignature: false,
        manifest: null,
        checkedAtIso,
        rejectedReason: 'RELEASE_FEED_URL_NOT_CONFIGURED',
      };
    }

    const feedCheck = isAllowedHttpsDownloadUrl(
      cfg.releaseFeedUrl,
      cfg.allowedDownloadHosts,
      this.allowLocalLoopback
    );
    if (!feedCheck.ok) {
      await this.store.recordAutoUpdateAudit({
        eventType: 'AUTO_UPDATE_REJECTED',
        actorUserId: options.actorUserId,
        summaryRedacted: `feedRejected=${feedCheck.reason ?? 'UNTRUSTED_FEED'}`,
      });
      return {
        currentVersion: this.currentVersion,
        updateAvailable: false,
        verifiedSignature: false,
        manifest: null,
        checkedAtIso,
        rejectedReason: `UNTRUSTED_FEED_URL:${feedCheck.reason ?? 'INVALID'}`,
      };
    }

    const response = await this.fetchFn(cfg.releaseFeedUrl, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'Cache-Control': 'no-cache',
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });

    if (response.status >= 300 && response.status < 400) {
      await this.store.recordAutoUpdateAudit({
        eventType: 'AUTO_UPDATE_REJECTED',
        actorUserId: options.actorUserId,
        summaryRedacted: `feedRedirectBlocked=HTTP_${response.status}`,
      });
      return {
        currentVersion: this.currentVersion,
        updateAvailable: false,
        verifiedSignature: false,
        manifest: null,
        checkedAtIso,
        rejectedReason: 'FEED_REDIRECT_FORBIDDEN',
      };
    }

    if (!response.ok) {
      throw new Error(`HTTP 502 Bad Gateway: ไม่สามารถโหลด Release Feed ได้ (HTTP ${response.status})`);
    }

    const rawJson = (await response.json()) as unknown;
    if (!isSignedManifestShape(rawJson)) {
      await this.store.recordAutoUpdateAudit({
        eventType: 'AUTO_UPDATE_REJECTED',
        actorUserId: options.actorUserId,
        summaryRedacted: 'reason=MALFORMED_MANIFEST',
      });
      return {
        currentVersion: this.currentVersion,
        updateAvailable: false,
        verifiedSignature: false,
        manifest: null,
        checkedAtIso,
        rejectedReason: 'MALFORMED_MANIFEST',
      };
    }

    const manifest: SignedReleaseManifestDto = {
      ...rawJson,
      sha256Hex: rawJson.sha256Hex.toLowerCase(),
    };

    const sigValid = this.verifyManifestSignature(manifest);
    if (!sigValid) {
      await this.store.recordAutoUpdateAudit({
        eventType: 'AUTO_UPDATE_REJECTED',
        actorUserId: options.actorUserId,
        summaryRedacted: `version=${manifest.version};reason=INVALID_ED25519_SIGNATURE`,
      });
      return {
        currentVersion: this.currentVersion,
        updateAvailable: false,
        verifiedSignature: false,
        manifest: null,
        checkedAtIso,
        rejectedReason: 'INVALID_ED25519_SIGNATURE',
      };
    }

    const dlCheck = isAllowedHttpsDownloadUrl(
      manifest.downloadUrl,
      cfg.allowedDownloadHosts,
      this.allowLocalLoopback
    );
    if (!dlCheck.ok) {
      await this.store.recordAutoUpdateAudit({
        eventType: 'AUTO_UPDATE_REJECTED',
        actorUserId: options.actorUserId,
        summaryRedacted: `version=${manifest.version};reason=UNTRUSTED_DOWNLOAD_URL:${dlCheck.reason ?? 'INVALID'}`,
      });
      return {
        currentVersion: this.currentVersion,
        updateAvailable: false,
        verifiedSignature: true,
        manifest: null,
        checkedAtIso,
        rejectedReason: `UNTRUSTED_DOWNLOAD_URL:${dlCheck.reason ?? 'INVALID'}`,
      };
    }

    const cmp = compareSemver(manifest.version, this.currentVersion);
    if (cmp < 0) {
      await this.store.recordAutoUpdateAudit({
        eventType: 'AUTO_UPDATE_REJECTED',
        actorUserId: options.actorUserId,
        summaryRedacted: `version=${manifest.version};current=${this.currentVersion};reason=DOWNGRADE_BLOCKED`,
      });
      return {
        currentVersion: this.currentVersion,
        updateAvailable: false,
        verifiedSignature: true,
        manifest: null,
        checkedAtIso,
        rejectedReason: 'DOWNGRADE_BLOCKED',
      };
    }

    await this.store.recordSyncMetadata({ lastCheckedUpdateAtIso: checkedAtIso });
    await this.store.recordAutoUpdateAudit({
      eventType: 'AUTO_UPDATE_CHECKED',
      actorUserId: options.actorUserId,
      summaryRedacted: `current=${this.currentVersion};latest=${manifest.version};updateAvailable=${cmp > 0}`,
    });

    return {
      currentVersion: this.currentVersion,
      updateAvailable: cmp > 0,
      verifiedSignature: true,
      manifest,
      checkedAtIso,
    };
  }

  /**
   * Downloads and verifies the installer with byte-exact SHA-256 + Ed25519 re-verification,
   * creates a Pre-Update Encrypted SQLite Snapshot, and launches `Setup.exe --silent`.
   * Caller MUST enforce Owner PIN confirmation prior to calling this method.
   */
  public async applyVerifiedUpdate(params: {
    expectedVersion?: string | undefined;
    actorUserId?: string | null;
    hasActiveCartItems?: boolean | undefined;
    dryRun?: boolean | undefined;
  }): Promise<AutoUpdateApplyResultDto> {
    if (params.hasActiveCartItems === true) {
      throw new Error(
        'HTTP 409 Conflict: กรุณาชำระเงินหรือพักบิลที่ค้างในตะกร้าก่อนเริ่มอัปเดตโปรแกรม'
      );
    }

    // Re-fetch and re-verify Ed25519 signature right before downloading (never trust client-sent manifest)
    const check = await this.checkForUpdate({
      force: true,
      actorUserId: params.actorUserId,
    });
    if (!check.verifiedSignature || !check.updateAvailable || !check.manifest) {
      throw new Error(
        `HTTP 422 Unprocessable Entity: ไม่สามารถอัปเดตได้ (${check.rejectedReason ?? 'NO_UPDATE_AVAILABLE'})`
      );
    }

    const manifest = check.manifest;
    if (params.expectedVersion && params.expectedVersion.trim() !== manifest.version) {
      throw new Error(
        `HTTP 409 Conflict: เวอร์ชันเป้าหมายไม่ตรงกัน (expected ${params.expectedVersion}, signed ${manifest.version})`
      );
    }

    const cfg = this.store.getConfig();
    const dlCheck = isAllowedHttpsDownloadUrl(
      manifest.downloadUrl,
      cfg.allowedDownloadHosts,
      this.allowLocalLoopback
    );
    if (!dlCheck.ok) {
      throw new Error(
        `HTTP 422 Unprocessable Entity: UNTRUSTED_DOWNLOAD_URL (${dlCheck.reason ?? 'INVALID'})`
      );
    }

    // 1. Download binary with redirect safety check & byte limit
    const dlRes = await this.fetchFn(manifest.downloadUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(Math.max(this.requestTimeoutMs, 60_000)),
    });

    if (dlRes.status >= 300 && dlRes.status < 400) {
      const location = dlRes.headers.get('location') ?? '';
      await this.store.recordAutoUpdateAudit({
        eventType: 'AUTO_UPDATE_REJECTED',
        actorUserId: params.actorUserId,
        summaryRedacted: `version=${manifest.version};reason=DOWNLOAD_REDIRECT_BLOCKED;loc=${location.slice(0, 80)}`,
      });
      throw new Error('HTTP 422 Unprocessable Entity: DOWNLOAD_REDIRECT_FORBIDDEN');
    }

    if (!dlRes.ok) {
      throw new Error(`HTTP 502 Bad Gateway: ดาวน์โหลดไฟล์ติดตั้งล้มเหลว (HTTP ${dlRes.status})`);
    }

    const installerBytes = Buffer.from(await dlRes.arrayBuffer());
    if (
      installerBytes.byteLength !== manifest.sizeBytes ||
      installerBytes.byteLength > MAX_INSTALLER_DOWNLOAD_BYTES
    ) {
      await this.store.recordAutoUpdateAudit({
        eventType: 'AUTO_UPDATE_REJECTED',
        actorUserId: params.actorUserId,
        summaryRedacted: `version=${manifest.version};reason=SIZE_MISMATCH;actual=${installerBytes.byteLength};expected=${manifest.sizeBytes}`,
      });
      throw new Error(
        `HTTP 422 Unprocessable Entity: UPDATE_SIZE_MISMATCH (expected ${manifest.sizeBytes}, got ${installerBytes.byteLength})`
      );
    }

    // 2. Verify SHA-256 byte-exact using timing-safe comparison
    const actualSha256Hex = createHash('sha256').update(installerBytes).digest('hex');
    const actualBuf = Buffer.from(actualSha256Hex, 'hex');
    const expectedBuf = Buffer.from(manifest.sha256Hex, 'hex');
    if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
      await this.store.recordAutoUpdateAudit({
        eventType: 'AUTO_UPDATE_REJECTED',
        actorUserId: params.actorUserId,
        summaryRedacted: `version=${manifest.version};reason=UPDATE_SHA256_MISMATCH`,
      });
      throw new Error(
        'HTTP 422 Unprocessable Entity: UPDATE_SHA256_MISMATCH — ไฟล์ติดตั้งไม่ตรงกับลายเซ็น Ed25519 ยกเลิกการติดตั้งเพื่อความปลอดภัย'
      );
    }

    // 3. Create Pre-Update Encrypted SQLite Snapshot BEFORE staging/launching installer
    const safeVersionLabel = manifest.version.replace(/[^0-9A-Za-z._-]/g, '_');
    const backupLabel = `pre_update_v${this.currentVersion.replace(/[^0-9A-Za-z._-]/g, '_')}_to_v${safeVersionLabel}`;
    const preUpdateBackupPath = await this.createPreUpdateBackupFn(backupLabel);

    // 4. Write verified installer atomically to staging temp dir
    fs.mkdirSync(this.updatesTempDir, { recursive: true });
    const finalInstallerPath = path.join(
      this.updatesTempDir,
      `RubeStockPOS_${safeVersionLabel}_x64_Setup.exe`
    );
    const partInstallerPath = `${finalInstallerPath}.part`;
    fs.writeFileSync(partInstallerPath, installerBytes);
    fs.renameSync(partInstallerPath, finalInstallerPath);

    await this.store.recordAutoUpdateAudit({
      eventType: 'AUTO_UPDATE_APPLIED',
      actorUserId: params.actorUserId,
      summaryRedacted: `from=${this.currentVersion};to=${manifest.version};sha256Prefix=${actualSha256Hex.slice(0, 12)};dryRun=${Boolean(params.dryRun)}`,
    });

    let installerLaunched = false;
    if (!params.dryRun) {
      await this.spawnInstallerFn(finalInstallerPath, ['--silent']);
      installerLaunched = true;
      if (this.onBeforeShutdownForUpdate) {
        await this.onBeforeShutdownForUpdate();
      }
    }

    return {
      ok: true,
      targetVersion: manifest.version,
      downloadedInstallerPath: finalInstallerPath,
      verifiedSha256Hex: actualSha256Hex,
      preUpdateBackupPath,
      installerLaunched,
      dryRun: Boolean(params.dryRun),
    };
  }
}
