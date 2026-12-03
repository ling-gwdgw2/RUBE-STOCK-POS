/**
 * RUBE-STOCK-POS v3.1.1 Zero-Trust Isolated Staff Mobile Barcode Scanner LAN Server (Port 4175)
 *
 * Security & Isolation Guarantees:
 * - Runs on a SEPARATE `https.Server` (Local Self-Signed X.509 v3) or `http.Server` bound to `0.0.0.0:4175`
 *   (OFF by default — Air-Gapped Safe!).
 * - Completely isolated from POS Core (`127.0.0.1:4173`) and Customer Guest QR (`0.0.0.0:4174`).
 * - Explicitly rejects any POS/Admin `/api/*` path with HTTP 403 Forbidden.
 * - Paired staff phones can ONLY read catalog lookups and submit Pending Product Drafts;
 *   they can NEVER directly write to live SQLite prices, catalog items, or inventory ledgers.
 */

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
import { renderStaffScannerHtml } from './staff-scanner-html.ts';
import type { StaffScannerStore, SubmitStaffDraftInput } from './staff-scanner-store.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STAFF_BUNDLE_JS_PATH = path.join(
  __dirname,
  'staff-scanner',
  'staff-scanner-client.bundle.js'
);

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
  onDraftSubmitted?: (() => void) | undefined;
}

export class StaffMobileScannerServer {
  private readonly deps: StaffScannerServerDeps;
  private readonly pairRateBuckets = new Map<string, number[]>();
  private readonly draftRateBuckets = new Map<string, number[]>();
  private server: http.Server | https.Server | null = null;
  private boundPort = 0;
  private boundProtocol: 'https' | 'http' = 'https';
  private boundCustomHost = '';
  private activeCert: LocalTlsCertificateBundle | null = null;
  private lastError: string | undefined = undefined;

  constructor(deps: StaffScannerServerDeps) {
    this.deps = deps;
  }

  public getActiveOutletId(): string {
    return this.deps.outletId ?? 'OUTLET-HQ';
  }

  public getRuntimeStatus(cfg?: StaffScannerConfigDto): StaffScannerRuntimeStatusDto {
    const activeCfg = cfg ?? this.deps.store.getConfig();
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

  public async syncWithConfig(cfg: StaffScannerConfigDto): Promise<StaffScannerRuntimeStatusDto> {
    if (!cfg.enabled) {
      await this.stop();
      this.lastError = undefined;
      return this.getRuntimeStatus(cfg);
    }

    const desiredProto: 'https' | 'http' = cfg.useHttps ? 'https' : 'http';
    const desiredCustomHost = cfg.customHostOverride.trim();
    const certHostChanged = desiredProto === 'https' && this.boundCustomHost !== desiredCustomHost;
    if (
      this.server &&
      this.boundPort === cfg.port &&
      this.boundProtocol === desiredProto &&
      !certHostChanged
    ) {
      return this.getRuntimeStatus(cfg);
    }

    await this.stop();
    try {
      await this.start(cfg.port, '0.0.0.0', cfg.useHttps);
      this.lastError = undefined;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
    }
    return this.getRuntimeStatus(cfg);
  }

  public async start(
    port = 4175,
    host = '0.0.0.0',
    useHttps = true
  ): Promise<{ port: number; protocol: 'https' | 'http' }> {
    await this.stop();
    let srv: http.Server | https.Server;
    const customHost = this.deps.store.getConfig().customHostOverride.trim();

    if (useHttps) {
      const lanIps = detectLanIpv4Addresses();
      const allIps = customHost ? [...lanIps, customHost] : lanIps;
      const extraDns = customHost ? [customHost] : [];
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
        resolve({ port: this.boundPort, protocol: this.boundProtocol });
      });
    });
  }

  public async stop(): Promise<void> {
    if (!this.server) {
      this.boundPort = 0;
      this.boundCustomHost = '';
      return;
    }
    const closing = this.server;
    this.server = null;
    this.boundPort = 0;
    this.boundCustomHost = '';
    await new Promise<void>((resolve) => {
      closing.close(() => resolve());
      if (typeof closing.closeAllConnections === 'function') {
        closing.closeAllConnections();
      }
    });
  }

  private sendJson(res: http.ServerResponse, statusCode: number, payload: unknown): void {
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(JSON.stringify(payload));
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
      const method = (req.method ?? 'GET').toUpperCase();
      // Fixed loopback base: never pass untrusted req.headers.host into `new URL(...)`
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const pathname = url.pathname;
      const lowerPath = pathname.toLowerCase();
      const clientIp = req.socket.remoteAddress ?? 'unknown';

      // Zero-Trust boundary: explicitly block all POS/Admin API prefixes on LAN port 4175
      // (blanket `/api` match as defense-in-depth; the explicit list documents known POS surfaces)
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

      // Offline bundled Lao/Thai fonts (pass __dirname so resolveOfflineFontFile locates dist/assets & @fontsource)
      if (method === 'GET' && pathname.startsWith('/fonts/')) {
        if (tryServeOfflineFontAsset(pathname, res, __dirname)) return;
      }

      // Offline compiled Staff Mobile Scanner JS asset (includes @zxing/library)
      if (method === 'GET' && pathname === '/staff-assets/staff-scanner.js') {
        if (!fs.existsSync(STAFF_BUNDLE_JS_PATH)) {
          this.sendJson(res, 503, {
            error: 'Staff scanner client bundle not built yet. Run npm run build:staff.',
          });
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(fs.readFileSync(STAFF_BUNDLE_JS_PATH));
        return;
      }

      // Staff Mobile Scanner HTML App
      if (method === 'GET' && (pathname === '/' || pathname === '/staff' || pathname === '/staff/')) {
        const identity = this.deps.ipc.getStoreIdentitySettings(this.getActiveOutletId());
        const fiscal = identity.fiscalConfig ?? this.deps.ipc.getFiscalConfig();
        const html = renderStaffScannerHtml({
          storeName: identity.storeName || 'RUBE POS',
          locale: fiscal.uiLocale,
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

      // One-time Staff Device Pairing (rate-limited: max 10 attempts/min per IP)
      if (method === 'POST' && pathname === '/staff-api/pair') {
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
        this.sendJson(res, 200, { ok: true, ...paired });
        return;
      }

      // Product image preview for matched store items (sanitized filename only)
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
        const ext = path.extname(fullPath).toLowerCase();
        const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
        res.writeHead(200, {
          'Content-Type': mime,
          'Cache-Control': 'public, max-age=3600',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(fs.readFileSync(fullPath));
        return;
      }

      // All remaining `/staff-api/*` endpoints require a valid, non-revoked paired device token
      if (pathname.startsWith('/staff-api/')) {
        const rawToken =
          typeof req.headers['x-staff-device-token'] === 'string'
            ? req.headers['x-staff-device-token']
            : '';
        const device = this.deps.store.verifyDeviceToken(rawToken);
        if (!device) {
          this.sendJson(res, 401, {
            error: localizeServerMessage(
              'HTTP 401 Unauthorized: อุปกรณ์ยังไม่ได้จับคู่หรือถูกยกเลิกสิทธิ์แล้ว',
              reqLocale
            ),
          });
          return;
        }

        if (method === 'GET' && pathname === '/staff-api/session') {
          const outletId = this.getActiveOutletId();
          const identity = this.deps.ipc.getStoreIdentitySettings(outletId);
          const fiscal = identity.fiscalConfig ?? this.deps.ipc.getFiscalConfig();
          const categories = this.deps.ipc.listCategories().map((c) => ({ id: c.id, name: c.name }));
          const cfg = this.deps.store.getConfig();
          const unitPresets =
            fiscal.uiLocale === 'lo'
              ? ['ອັນ', 'ຕຸກ', 'ຊອງ', 'ແພັກ', 'ກ່ອງ', 'ກກ.']
              : fiscal.uiLocale === 'en'
                ? ['pcs', 'bottle', 'pack', 'box', 'bag', 'kg']
                : ['ชิ้น', 'ขวด', 'ซอง', 'แพ็ค', 'กล่อง', 'กก.'];
          this.sendJson(res, 200, {
            storeName: identity.storeName || 'RUBE POS',
            outletId,
            currencyCode: fiscal.currencyCode,
            countryCode: fiscal.countryCode,
            defaultLocale: fiscal.uiLocale,
            enableOnlineLookup: cfg.enableOnlineOpenFoodFactsLookup,
            masterDictionaryCount: this.deps.store.getMasterDictionaryCount(),
            device,
            categories,
            unitPresets,
            recentDrafts: this.deps.store.listDrafts({ deviceId: device.deviceId }).slice(0, 40),
          });
          return;
        }

        if (method === 'GET' && pathname === '/staff-api/lookup') {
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
            drafts: this.deps.store.listDrafts({ deviceId: device.deviceId }).slice(0, 50),
          });
          return;
        }

        if (method === 'POST' && pathname === '/staff-api/drafts') {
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
          const draft = this.deps.store.submitDraft(device, {
            ...body,
            outletId: this.getActiveOutletId(),
          });
          this.deps.onDraftSubmitted?.();
          this.sendJson(res, 201, { ok: true, draft });
          return;
        }
      }

      this.sendJson(res, 404, { error: `Not Found: ${method} ${pathname}` });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status = extractHttpStatusCodeFromErrorMessage(message);
      this.sendJson(res, status, { error: localizeServerMessage(message, reqLocale) });
    }
  }
}
