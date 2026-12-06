/**
 * RUBE-STOCK-POS v3.3 Zero-Trust Isolated Staff Mobile Barcode Scanner LAN Server (Port 4175)
 *
 * Security & Isolation Guarantees:
 * - Runs on a SEPARATE `https.Server` (Local Self-Signed X.509 v3) or `http.Server` bound to `0.0.0.0:4175`
 *   (OFF by default — Air-Gapped Safe!).
 * - Completely isolated from POS Core (`127.0.0.1:4173`) and Customer Guest QR (`0.0.0.0:4174`).
 * - Explicitly rejects any POS/Admin `/api/*` path with HTTP 403 Forbidden.
 * - Paired staff phones can ONLY read catalog lookups and submit Pending Product Drafts;
 *   they can NEVER directly write to live SQLite prices, catalog items, or inventory ledgers.
 * - Dynamically refreshes TLS secure context if LAN IPv4 changes (DHCP renewal / boot-before-Wi-Fi).
 * - Authenticates `/staff-api/product-image/*` & `/staff-api/draft-image/*` via device header or
 *   `HttpOnly; SameSite=Strict` cookie and strictly allowlists filenames.
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LocalIpcBridge } from '../../../cluster-gateway/src/local-ipc-bridge.ts';
import type {
  StaffScannerConfigDto,
  StaffScannerRuntimeStatusDto,
} from '../../../shared-contracts/src/staff-scanner.ts';
import {
  checkSlidingWindowBucketLimit,
  detectLanIpv4Addresses,
} from './guest-qr-server.ts';
import { extractHttpStatusCodeFromErrorMessage } from './http-error-status.ts';
import { ensurePersistedLocalTlsCert, type LocalTlsCertificateBundle } from './local-tls-cert.ts';
import { tryServeOfflineFontAsset } from './offline-font-assets.ts';
import { localizeServerMessage, resolveRequestLocale } from './server-error-i18n.ts';
import { isServerCategoryInProfile } from './server-profile-guard.ts';
import { renderStaffScannerHtml } from './staff-scanner-html.ts';
import type { StaffScannerStore, SubmitStaffDraftInput } from './staff-scanner-store.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STAFF_BUNDLE_JS_PATH = path.join(
  __dirname,
  'staff-scanner',
  'staff-scanner-client.bundle.js'
);

const STAFF_DEVICE_COOKIE_NAME = 'rube_staff_token';
const ALLOWED_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);

const FORBIDDEN_POS_PREFIXES = [
  '/api/bootstrap',
  '/api/auth',
  '/api/pos',
  '/api/kds',
  '/api/warehouse',
  '/api/shift',
  '/api/reports',
  '/api/settings',
  '/api/printer',
  '/api/security',
  '/api/onboarding',
  '/api/cluster',
  '/api/hal',
  '/api/catalog',
  '/api/usb-backup',
  '/api/profile',
  '/api/qr-ordering',
  '/api/staff-scanner',
  '/api/cloud',
  '/api/update',
];

export interface StaffScannerServerDeps {
  ipc: LocalIpcBridge;
  store: StaffScannerStore;
  outletId?: string | undefined;
  productImagesDir: string;
  tlsCertFilePath: string;
  getProductImagesMap: () => Record<string, string>;
  isWriteLockedByLowBattery?: (() => boolean) | undefined;
  onDraftSubmitted?: (() => void) | undefined;
}

interface CachedBundleAsset {
  mtimeMs: number;
  buf: Buffer;
  etag: string;
  versionHash: string;
}

function parseCookieHeader(cookieHeader: string | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!cookieHeader) return map;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k && v) {
      try {
        map.set(k, decodeURIComponent(v));
      } catch {
        map.set(k, v);
      }
    }
  }
  return map;
}

export class StaffMobileScannerServer {
  private readonly deps: StaffScannerServerDeps;
  private readonly pairRateBuckets = new Map<string, number[]>();
  private readonly lookupRateBuckets = new Map<string, number[]>();
  private readonly draftRateBuckets = new Map<string, number[]>();
  private readonly assetRateBuckets = new Map<string, number[]>();
  private server: http.Server | https.Server | null = null;
  private boundPort = 0;
  private boundProtocol: 'https' | 'http' = 'https';
  private boundCustomHost = '';
  private boundSanSignature = '';
  private lastTlsRefreshCheckMs = 0;
  private activeCert: LocalTlsCertificateBundle | null = null;
  private lastError: string | undefined = undefined;
  private cachedBundle: CachedBundleAsset | null = null;
  private lifecycleQueue: Promise<unknown> = Promise.resolve();

  constructor(deps: StaffScannerServerDeps) {
    this.deps = deps;
  }

  private enqueueLifecycle<T>(task: () => Promise<T>): Promise<T> {
    const next = this.lifecycleQueue.then(task, task);
    this.lifecycleQueue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  public getActiveOutletId(): string {
    const cfgOutlet = this.deps.store.getConfig().defaultOutletId?.trim();
    return cfgOutlet || this.deps.outletId || 'OUTLET-HQ';
  }

  private refreshTlsContextIfLanChanged(forceCheck = false): void {
    if (!this.server || this.boundProtocol !== 'https') return;
    const now = Date.now();
    if (!forceCheck && now - this.lastTlsRefreshCheckMs < 30_000) return;
    this.lastTlsRefreshCheckMs = now;

    const customHost = this.deps.store.getConfig().customHostOverride.trim();
    const lanIps = detectLanIpv4Addresses();
    const allIps = customHost ? [...lanIps, customHost] : lanIps;
    const extraDns = customHost ? [customHost] : [];
    const nextSig = JSON.stringify({
      ips: [...new Set(allIps)].sort(),
      dns: [...new Set(extraDns)].sort(),
    });
    if (nextSig === this.boundSanSignature) return;

    try {
      const nextCert = ensurePersistedLocalTlsCert(this.deps.tlsCertFilePath, allIps, extraDns);
      const httpsSrv = this.server as https.Server;
      if (typeof httpsSrv.setSecureContext === 'function') {
        httpsSrv.setSecureContext({
          key: nextCert.keyPem,
          cert: nextCert.certPem,
        });
      }
      this.activeCert = nextCert;
      this.boundCustomHost = customHost;
      this.boundSanSignature = nextSig;
    } catch {
      // Non-fatal: retain existing working TLS context
    }
  }

  private loadBundleAsset(): CachedBundleAsset | null {
    try {
      if (!fs.existsSync(STAFF_BUNDLE_JS_PATH)) {
        this.cachedBundle = null;
        return null;
      }
      const stat = fs.statSync(STAFF_BUNDLE_JS_PATH);
      if (this.cachedBundle && this.cachedBundle.mtimeMs === stat.mtimeMs) {
        return this.cachedBundle;
      }
      const buf = fs.readFileSync(STAFF_BUNDLE_JS_PATH);
      const versionHash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);
      this.cachedBundle = {
        mtimeMs: stat.mtimeMs,
        buf,
        etag: `"staff-spa-${versionHash}"`,
        versionHash,
      };
      return this.cachedBundle;
    } catch {
      return null;
    }
  }

  public getRuntimeStatus(cfg?: StaffScannerConfigDto): StaffScannerRuntimeStatusDto {
    const activeCfg = cfg ?? this.deps.store.getConfig();
    this.refreshTlsContextIfLanChanged(false);
    const detectedLanIpv4s = detectLanIpv4Addresses();
    const activeHost =
      activeCfg.customHostOverride.trim() || detectedLanIpv4s[0] || '127.0.0.1';
    const urlHost =
      activeHost.includes(':') && !activeHost.startsWith('[') ? `[${activeHost}]` : activeHost;
    const protocol: 'https' | 'http' = this.server
      ? this.boundProtocol
      : activeCfg.useHttps
        ? 'https'
        : 'http';
    const effectivePort = this.boundPort || activeCfg.port;
    const baseUrl = `${protocol}://${urlHost}:${effectivePort}`;
    const pairingCode = this.deps.store.getPairingCode();

    return {
      running: this.server !== null,
      protocol,
      port: effectivePort,
      detectedLanIpv4s,
      activeHost,
      baseUrl,
      pairingCode,
      pairingQrUrl: `${baseUrl}/staff?pair=${encodeURIComponent(pairingCode)}`,
      certFingerprintSha256: this.activeCert?.fingerprintSha256 ?? null,
      pairedDevicesCount: this.deps.store.getActiveDevicesCount(),
      pendingDraftsCount: this.deps.store.getPendingDraftsCount(),
      masterDictionaryCount: this.deps.store.getMasterDictionaryCount(),
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }

  public syncWithConfig(cfg: StaffScannerConfigDto): Promise<StaffScannerRuntimeStatusDto> {
    return this.enqueueLifecycle(async () => {
      if (!cfg.enabled) {
        await this.stopInternal();
        this.lastError = undefined;
        return this.getRuntimeStatus(cfg);
      }

      const desiredProto: 'https' | 'http' = cfg.useHttps ? 'https' : 'http';
      if (this.server && this.boundPort === cfg.port && this.boundProtocol === desiredProto) {
        this.refreshTlsContextIfLanChanged(true);
        return this.getRuntimeStatus(cfg);
      }

      await this.stopInternal();
      try {
        await this.startInternal(cfg.port, '0.0.0.0', cfg.useHttps);
        this.lastError = undefined;
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : String(err);
      }
      return this.getRuntimeStatus(cfg);
    });
  }

  public start(
    port = 4175,
    host = '0.0.0.0',
    useHttps = true
  ): Promise<{ port: number; protocol: 'https' | 'http' }> {
    return this.enqueueLifecycle(() => this.startInternal(port, host, useHttps));
  }

  public stop(): Promise<void> {
    return this.enqueueLifecycle(() => this.stopInternal());
  }

  private async startInternal(
    port = 4175,
    host = '0.0.0.0',
    useHttps = true
  ): Promise<{ port: number; protocol: 'https' | 'http' }> {
    await this.stopInternal();
    let srv: http.Server | https.Server;
    const customHost = this.deps.store.getConfig().customHostOverride.trim();
    let sanSignature = '';

    if (useHttps) {
      const lanIps = detectLanIpv4Addresses();
      const allIps = customHost ? [...lanIps, customHost] : lanIps;
      const extraDns = customHost ? [customHost] : [];
      sanSignature = JSON.stringify({
        ips: [...new Set(allIps)].sort(),
        dns: [...new Set(extraDns)].sort(),
      });
      this.activeCert = ensurePersistedLocalTlsCert(this.deps.tlsCertFilePath, allIps, extraDns);
      srv = https.createServer(
        {
          key: this.activeCert.keyPem,
          cert: this.activeCert.certPem,
        },
        (req, res) => {
          void this.handleRequest(req, res);
        }
      );
    } else {
      this.activeCert = null;
      srv = http.createServer((req, res) => {
        void this.handleRequest(req, res);
      });
    }

    srv.headersTimeout = 10_000;
    srv.requestTimeout = 20_000;
    srv.keepAliveTimeout = 5_000;

    return new Promise((resolve, reject) => {
      const onError = (err: Error) => {
        try {
          srv.close();
        } catch {
          // ignore
        }
        reject(err);
      };
      srv.once('error', onError);
      srv.listen(port, host, () => {
        srv.removeListener('error', onError);
        this.server = srv;
        const addr = srv.address();
        this.boundPort = typeof addr === 'object' && addr ? addr.port : port;
        this.boundProtocol = useHttps ? 'https' : 'http';
        this.boundCustomHost = customHost;
        this.boundSanSignature = sanSignature;
        this.lastTlsRefreshCheckMs = Date.now();
        resolve({ port: this.boundPort, protocol: this.boundProtocol });
      });
    });
  }

  private async stopInternal(): Promise<void> {
    if (!this.server) {
      this.boundPort = 0;
      this.boundCustomHost = '';
      this.boundSanSignature = '';
      return;
    }
    const closing = this.server;
    this.server = null;
    this.boundPort = 0;
    this.boundCustomHost = '';
    this.boundSanSignature = '';
    await new Promise<void>((resolve) => {
      closing.close(() => resolve());
      if (typeof closing.closeAllConnections === 'function') {
        closing.closeAllConnections();
      }
    });
  }

  private buildDeviceCookieHeader(token: string | null): string {
    const secureFlag = this.boundProtocol === 'https' ? '; Secure' : '';
    if (!token) {
      return `${STAFF_DEVICE_COOKIE_NAME}=; Path=/staff-api; Max-Age=0; HttpOnly; SameSite=Strict${secureFlag}`;
    }
    return `${STAFF_DEVICE_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/staff-api; Max-Age=2592000; HttpOnly; SameSite=Strict${secureFlag}`;
  }

  private extractDeviceTokenFromRequest(req: http.IncomingMessage): string {
    if (typeof req.headers['x-staff-device-token'] === 'string' && req.headers['x-staff-device-token'].trim()) {
      return req.headers['x-staff-device-token'].trim();
    }
    const cookieHeader = Array.isArray(req.headers.cookie) ? req.headers.cookie.join('; ') : req.headers.cookie;
    const cookies = parseCookieHeader(cookieHeader);
    return cookies.get(STAFF_DEVICE_COOKIE_NAME)?.trim() ?? '';
  }

  private sendJson(
    res: http.ServerResponse,
    statusCode: number,
    payload: unknown,
    extraHeaders?: Record<string, string | string[]>
  ): void {
    if (res.headersSent || res.writableEnded) return;
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...(extraHeaders ?? {}),
    });
    res.end(JSON.stringify(payload));
  }

  private assertSafePostRequest(req: http.IncomingMessage): void {
    const ctHeader = Array.isArray(req.headers['content-type'])
      ? req.headers['content-type'][0]
      : req.headers['content-type'];
    if (!ctHeader || !ctHeader.toLowerCase().trim().startsWith('application/json')) {
      throw new Error('HTTP 415 Unsupported Media Type: Content-Type must be application/json');
    }
    const secFetchSite = String(req.headers['sec-fetch-site'] ?? '').trim().toLowerCase();
    if (secFetchSite === 'cross-site') {
      throw new Error('HTTP 403 Forbidden: Cross-site POST requests are blocked');
    }
    const originHeader = Array.isArray(req.headers.origin) ? req.headers.origin[0] : req.headers.origin;
    if (originHeader && originHeader !== 'null') {
      try {
        const parsedOrigin = new URL(originHeader);
        const reqHost = String(req.headers.host ?? '').trim().toLowerCase();
        if (reqHost && parsedOrigin.host.toLowerCase() !== reqHost) {
          throw new Error('HTTP 403 Forbidden: Foreign Origin is not permitted on Staff LAN server');
        }
      } catch (err) {
        if (err instanceof Error && err.message.startsWith('HTTP 403')) throw err;
        throw new Error('HTTP 403 Forbidden: Malformed Origin header');
      }
    }
  }

  private async readJsonBody<T>(req: http.IncomingMessage, maxBytes = 2_600_000): Promise<T> {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        throw new Error('HTTP 413 Payload Too Large');
      }
      chunks.push(buf);
    }
    if (chunks.length === 0) return {} as T;
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8')) as T;
    } catch {
      throw new Error('HTTP 400 Bad Request: Invalid JSON body');
    }
  }

  private resolveStaffRequestLocale(req: http.IncomingMessage): 'th' | 'lo' | 'en' {
    let fallback: 'th' | 'lo' | 'en' = 'th';
    try {
      fallback = this.deps.ipc.getFiscalConfig().uiLocale;
    } catch {
      fallback = 'th';
    }
    const acceptLangHeader = req.headers['accept-language'];
    const acceptLang = Array.isArray(acceptLangHeader) ? acceptLangHeader[0] : acceptLangHeader;
    const primaryAcceptLang = acceptLang ? acceptLang.split(',')[0]?.split(';')[0]?.trim().slice(0, 2) : undefined;
    const xLocale = req.headers['x-rube-locale'];
    return resolveRequestLocale(req, fallback, xLocale ? undefined : primaryAcceptLang);
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const reqLocale = this.resolveStaffRequestLocale(req);
    try {
      this.refreshTlsContextIfLanChanged(false);

      const method = (req.method ?? 'GET').toUpperCase();
      // Fixed loopback base: never pass untrusted req.headers.host into `new URL(...)`
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const pathname = url.pathname;
      const lowerPath = pathname.toLowerCase();
      const clientIp = req.socket.remoteAddress ?? 'unknown';

      // Zero-Trust boundary: explicitly block all POS/Admin API prefixes on LAN port 4175
      if (
        lowerPath === '/api' ||
        lowerPath.startsWith('/api/') ||
        FORBIDDEN_POS_PREFIXES.some((prefix) => lowerPath === prefix || lowerPath.startsWith(`${prefix}/`))
      ) {
        this.sendJson(res, 403, {
          error: localizeServerMessage(
            'HTTP 403 Forbidden: POS/Admin APIs are isolated on loopback port 4173 and unreachable from Staff LAN port.',
            reqLocale
          ),
        });
        return;
      }

      // Silence browser automatic `/favicon.ico` probe cleanly
      if (method === 'GET' && pathname === '/favicon.ico') {
        res.writeHead(204, { 'Cache-Control': 'public, max-age=86400' });
        res.end();
        return;
      }

      // Offline bundled Lao/Thai fonts
      if (method === 'GET' && pathname.startsWith('/fonts/')) {
        if (tryServeOfflineFontAsset(pathname, res, __dirname)) return;
      }

      // Offline compiled Staff Mobile Scanner JS asset (in-memory cached + ETag + rate limited)
      if (method === 'GET' && pathname === '/staff-assets/staff-scanner.js') {
        if (!checkSlidingWindowBucketLimit(this.assetRateBuckets, clientIp, 60, { windowMs: 60_000 })) {
          this.sendJson(res, 429, {
            error: localizeServerMessage(
              'HTTP 429 Too Many Requests: กรุณารอสักครู่แล้วลองใหม่',
              reqLocale
            ),
          });
          return;
        }
        const asset = this.loadBundleAsset();
        if (!asset) {
          this.sendJson(res, 503, {
            error: 'Staff scanner client bundle not built yet. Run npm run build:staff.',
          });
          return;
        }
        if (req.headers['if-none-match'] === asset.etag) {
          res.writeHead(304, {
            ETag: asset.etag,
            'Cache-Control': 'public, max-age=3600',
          });
          res.end();
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
          ETag: asset.etag,
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(asset.buf);
        return;
      }

      // Staff Mobile Scanner HTML App
      if (method === 'GET' && (pathname === '/' || pathname === '/staff' || pathname === '/staff/')) {
        const identity = this.deps.ipc.getStoreIdentitySettings(this.getActiveOutletId());
        const fiscal = identity.fiscalConfig ?? this.deps.ipc.getFiscalConfig();
        const asset = this.loadBundleAsset();
        const html = renderStaffScannerHtml({
          storeName: identity.storeName || 'RUBE POS',
          locale: fiscal.uiLocale,
          assetVersion: asset?.versionHash,
        });
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'DENY',
          'Content-Security-Policy':
            "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'",
        });
        res.end(html);
        return;
      }

      // Enforce JSON Content-Type + same-origin CSRF defense on all POST `/staff-api/*`
      if (method === 'POST' && pathname.startsWith('/staff-api/')) {
        this.assertSafePostRequest(req);
      }

      // One-time Staff Device Pairing (rate-limited: max 10 attempts/min per IP)
      if (method === 'POST' && pathname === '/staff-api/pair') {
        if (this.deps.isWriteLockedByLowBattery?.()) {
          this.sendJson(res, 503, {
            error: localizeServerMessage(
              'HTTP 503 Service Unavailable: ระบบอยู่ในโหมดป้องกันไฟดับ (แบตเตอรี่ UPS ต่ำมาก)',
              reqLocale
            ),
          });
          return;
        }
        if (!checkSlidingWindowBucketLimit(this.pairRateBuckets, clientIp, 10, { windowMs: 60_000 })) {
          this.sendJson(res, 429, {
            error: localizeServerMessage(
              'HTTP 429 Too Many Requests: กรุณารอสักครู่แล้วลองใหม่',
              reqLocale
            ),
          });
          return;
        }
        const body = await this.readJsonBody<{ pairingCode?: string; deviceName?: string }>(req, 16_384);
        const paired = this.deps.store.pairDevice({
          pairingCode: String(body.pairingCode ?? ''),
          deviceName: String(body.deviceName ?? 'Staff Phone'),
        });
        this.sendJson(
          res,
          200,
          { ok: true, ...paired },
          { 'Set-Cookie': this.buildDeviceCookieHeader(paired.deviceToken) }
        );
        return;
      }

      // All remaining `/staff-api/*` endpoints (including product & draft images!) require a valid paired device
      if (pathname.startsWith('/staff-api/')) {
        const rawToken = this.extractDeviceTokenFromRequest(req);
        const device = this.deps.store.verifyDeviceToken(rawToken);
        if (!device) {
          this.sendJson(
            res,
            401,
            {
              error: localizeServerMessage(
                'HTTP 401 Unauthorized: อุปกรณ์ยังไม่ได้จับคู่หรือถูกยกเลิกสิทธิ์แล้ว',
                reqLocale
              ),
            },
            { 'Set-Cookie': this.buildDeviceCookieHeader(null) }
          );
          return;
        }

        // Authenticated + allowlisted product image preview for matched store items
        if (method === 'GET' && pathname.startsWith('/staff-api/product-image/')) {
          let rawName = '';
          try {
            rawName = decodeURIComponent(pathname.slice('/staff-api/product-image/'.length));
          } catch {
            rawName = '';
          }
          if (!/^[A-Za-z0-9._-]+$/.test(rawName) || /^\.+$/.test(rawName)) {
            this.sendJson(res, 400, { error: 'Invalid image filename' });
            return;
          }
          const ext = path.extname(rawName).toLowerCase();
          if (!ALLOWED_IMAGE_EXTS.has(ext)) {
            this.sendJson(res, 404, { error: 'Image not found' });
            return;
          }
          const allowedFilenames = new Set(Object.values(this.deps.getProductImagesMap()));
          if (!allowedFilenames.has(rawName)) {
            this.sendJson(res, 404, { error: 'Image not found' });
            return;
          }
          const resolvedBase = path.resolve(this.deps.productImagesDir);
          const fullPath = path.resolve(resolvedBase, rawName);
          if (
            !fullPath.startsWith(`${resolvedBase}${path.sep}`) ||
            !fs.existsSync(fullPath) ||
            !fs.statSync(fullPath).isFile()
          ) {
            this.sendJson(res, 404, { error: 'Image not found' });
            return;
          }
          const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
          res.writeHead(200, {
            'Content-Type': mime,
            'Cache-Control': 'private, max-age=3600',
            'X-Content-Type-Options': 'nosniff',
          });
          res.end(fs.readFileSync(fullPath));
          return;
        }

        // Authenticated pending draft photo preview (device can only read its own pending drafts)
        if (method === 'GET' && pathname.startsWith('/staff-api/draft-image/')) {
          let draftId = '';
          try {
            draftId = decodeURIComponent(pathname.slice('/staff-api/draft-image/'.length));
          } catch {
            draftId = '';
          }
          const draft = draftId ? this.deps.store.getDraftById(draftId) : null;
          if (!draft || draft.submittedByDeviceId !== device.deviceId) {
            this.sendJson(res, 404, { error: 'Draft image not found' });
            return;
          }
          const img = this.deps.store.readPendingDraftImage(draftId);
          if (!img) {
            this.sendJson(res, 404, { error: 'Draft image not found' });
            return;
          }
          res.writeHead(200, {
            'Content-Type': img.mime,
            'Cache-Control': 'private, no-store',
            'X-Content-Type-Options': 'nosniff',
          });
          res.end(img.buf);
          return;
        }

        if (method === 'GET' && pathname === '/staff-api/session') {
          const outletId = this.getActiveOutletId();
          const identity = this.deps.ipc.getStoreIdentitySettings(outletId);
          const fiscal = identity.fiscalConfig ?? this.deps.ipc.getFiscalConfig();
          const activeProfile = this.deps.ipc.getVerifiedBusinessProfileMode();
          const allCats = this.deps.ipc.listCategories();
          const hasConstSeedCats = allCats.some((c) => c.id.startsWith('CAT-CONST-'));
          const scopedCats = allCats.filter((c) =>
            isServerCategoryInProfile(c, activeProfile, 'WAREHOUSE', hasConstSeedCats)
          );
          const orderedCats =
            activeProfile === 'CONSTRUCTION' && hasConstSeedCats
              ? [...scopedCats].sort((a, b) => {
                  const rank = (id: string) =>
                    id.startsWith('CAT-CONST-') ? 0 : id === 'CAT-RETAIL' ? 2 : 1;
                  return rank(a.id) - rank(b.id);
                })
              : scopedCats;
          const categories = orderedCats.map((c) => ({
            id: c.id,
            name: c.name,
          }));
          const cfg = this.deps.store.getConfig();
          const unitPresets =
            activeProfile === 'CONSTRUCTION'
              ? fiscal.uiLocale === 'lo'
                ? ['ຖົງ', 'ເສັ້ນ', 'ແຜ່ນ', 'ອັນ', 'ກ່ອງ', 'ກກ.']
                : fiscal.uiLocale === 'en'
                  ? ['bag', 'bar', 'sheet', 'pcs', 'box', 'kg']
                  : ['ถุง', 'เส้น', 'แผ่น', 'ชิ้น', 'กล่อง', 'กก.']
              : activeProfile === 'HOSPITALITY'
                ? fiscal.uiLocale === 'lo'
                  ? ['ຈອກ', 'ຈານ', 'ກຣາມ', 'ມລ.', 'ກກ.', 'ຖົງ']
                  : fiscal.uiLocale === 'en'
                    ? ['cup', 'plate', 'g', 'ml', 'kg', 'bag']
                    : ['แก้ว', 'จาน', 'กรัม', 'มล.', 'กก.', 'ถุง']
                : fiscal.uiLocale === 'lo'
                  ? ['ອັນ', 'ຕຸກ', 'ຊອງ', 'ແພັກ', 'ກ່ອງ', 'ກກ.']
                  : fiscal.uiLocale === 'en'
                    ? ['pcs', 'bottle', 'pack', 'box', 'bag', 'kg']
                    : ['ชิ้น', 'ขวด', 'ซอง', 'แพ็ค', 'กล่อง', 'กก.'];
          this.sendJson(
            res,
            200,
            {
              storeName: identity.storeName || 'RUBE POS',
              outletId,
              businessProfile: activeProfile,
              currencyCode: fiscal.currencyCode,
              countryCode: fiscal.countryCode,
              defaultLocale: fiscal.uiLocale,
              enableOnlineLookup: cfg.enableOnlineOpenFoodFactsLookup,
              masterDictionaryCount: this.deps.store.getMasterDictionaryCount(),
              device,
              categories,
              unitPresets,
              recentDrafts: this.deps.store
                .listDrafts({
                  deviceId: device.deviceId,
                  imageUrlPrefix: '/staff-api/draft-image/',
                })
                .slice(0, 40),
            },
            { 'Set-Cookie': this.buildDeviceCookieHeader(rawToken) }
          );
          return;
        }

        if (method === 'GET' && pathname === '/staff-api/lookup') {
          if (!checkSlidingWindowBucketLimit(this.lookupRateBuckets, device.deviceId, 60, { windowMs: 60_000 })) {
            this.sendJson(res, 429, {
              error: localizeServerMessage(
                'HTTP 429 Too Many Requests: ค้นหาบาร์โค้ดถี่เกินไป กรุณารอสักครู่',
                reqLocale
              ),
            });
            return;
          }
          const barcode = url.searchParams.get('barcode') ?? '';
          const lookup = await this.deps.store.lookupBarcode3Tier({
            barcode,
            outletId: this.getActiveOutletId(),
            ipc: this.deps.ipc,
            getProductImagesMap: this.deps.getProductImagesMap,
            locale: reqLocale,
          });
          this.sendJson(res, 200, lookup);
          return;
        }

        if (method === 'GET' && pathname === '/staff-api/my-drafts') {
          this.sendJson(res, 200, {
            drafts: this.deps.store
              .listDrafts({
                deviceId: device.deviceId,
                imageUrlPrefix: '/staff-api/draft-image/',
              })
              .slice(0, 50),
          });
          return;
        }

        if (method === 'POST' && pathname === '/staff-api/drafts') {
          if (this.deps.isWriteLockedByLowBattery?.()) {
            this.sendJson(res, 503, {
              error: localizeServerMessage(
                'HTTP 503 Service Unavailable: ระบบอยู่ในโหมดป้องกันไฟดับ (แบตเตอรี่ UPS ต่ำมาก)',
                reqLocale
              ),
            });
            return;
          }
          if (!checkSlidingWindowBucketLimit(this.draftRateBuckets, device.deviceId, 45, { windowMs: 60_000 })) {
            this.sendJson(res, 429, {
              error: localizeServerMessage(
                'HTTP 429 Too Many Requests: ส่งรายการถี่เกินไป กรุณารอสักครู่',
                reqLocale
              ),
            });
            return;
          }
          const body = await this.readJsonBody<SubmitStaffDraftInput>(req, 2_600_000);
          const activeProfile = this.deps.ipc.getVerifiedBusinessProfileMode();
          const allCats = this.deps.ipc.listCategories();
          const validCategoryIds = new Set(
            allCats
              .filter((c) => isServerCategoryInProfile(c, activeProfile, 'WAREHOUSE', false))
              .map((c) => c.id)
          );
          const draft = this.deps.store.submitDraft(device, {
            ...body,
            outletId: this.getActiveOutletId(),
            validCategoryIds,
          });
          this.deps.onDraftSubmitted?.();
          this.sendJson(res, 201, { ok: true, draft });
          return;
        }
      }

      this.sendJson(res, 404, { error: `Not Found: ${method} ${pathname}` });
    } catch (err) {
      if (res.headersSent || res.writableEnded) return;
      const message = err instanceof Error ? err.message : String(err);
      const status = extractHttpStatusCodeFromErrorMessage(message);
      if (status >= 500) {
        this.sendJson(res, status, {
          error: localizeServerMessage(
            'HTTP 500 Internal Server Error: เกิดข้อผิดพลาดภายในเซิร์ฟเวอร์ กรุณาลองใหม่อีกครั้ง',
            reqLocale
          ),
        });
        return;
      }
      this.sendJson(res, status, { error: localizeServerMessage(message, reqLocale) });
    }
  }
}
