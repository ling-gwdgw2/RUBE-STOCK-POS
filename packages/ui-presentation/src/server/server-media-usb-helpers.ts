/**
 * RUBE-STOCK-POS v3.1 Server Media Assets, Resilient USB Backup & Report UI Formatters
 * Extracted from `pos-desktop-server.ts` (Stage R2) for clear domain separation.
 */

import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { promisify } from 'node:util';
import type { LocalIpcBridge } from '../../../cluster-gateway/src/local-ipc-bridge.ts';
import type {
  AbbSalesTaxReportDto,
  InventoryValuationReportDto,
  MenuGrossMarginReportDto,
  ShiftZReportDto,
  SqliteReadWritePoolEngine,
} from '../../../core-engine/src/runtime/sqlite-engine.ts';
import {
  formatForeignMoney,
  formatMicroUnitCost,
  formatMoney,
  type FiscalConfigDto,
} from '../../../shared-contracts/src/currency.ts';
import {
  formatMilliUnitsToQtyString,
  roundDivBigInt,
  SCALE_BASIS_POINTS,
} from '../../../shared-contracts/src/fixed-point.ts';

const execFileAsync = promisify(execFile);

export interface UsbBackupConfigStatusDto {
  customBackupDir: string;
  defaultLocalBackupDir: string;
  activeEffectiveDir: string;
  isExternalCustomDir: boolean;
  targetWritable: boolean;
  mirrorToLocalFallback: boolean;
}

export interface DiscoveredStorageDriveDto {
  driveLetter: string;
  volumeName: string;
  driveKind: 'REMOVABLE_USB' | 'FIXED_DISK' | 'NETWORK_DRIVE' | 'OTHER';
  freeBytes: number;
  totalBytes: number;
  suggestedBackupPath: string;
}

export class ServerMediaStorageHelper {
  private readonly engine: SqliteReadWritePoolEngine;
  private readonly ipc: LocalIpcBridge;
  private readonly productImagesDir: string;

  constructor(deps: {
    engine: SqliteReadWritePoolEngine;
    ipc: LocalIpcBridge;
    productImagesDir: string;
  }) {
    this.engine = deps.engine;
    this.ipc = deps.ipc;
    this.productImagesDir = deps.productImagesDir;
  }

  public getProductImagesMap(): Record<string, string> {
    try {
      const row = this.engine.executeRead((db) => {
        return db
          .prepare(`SELECT value FROM store_config WHERE key = 'catalog_product_images'`)
          .get() as { value?: string } | undefined;
      });
      if (row?.value) {
        const parsed = JSON.parse(row.value) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, string>;
        }
      }
    } catch {
      // ignore fallback
    }
    return {};
  }

  public hydrateCatalogVariantImages<T extends { id: string }>(
    variants: T[]
  ): Array<T & { imageUrl: string | null }> {
    const imgMap = this.getProductImagesMap();
    return variants.map((v) => {
      const fname = imgMap[v.id];
      return {
        ...v,
        imageUrl: fname ? `/api/catalog/image/${encodeURIComponent(fname)}` : null,
      };
    });
  }

  public decodeAndWriteImageAsset(prefix: string, dataUrl: string): string {
    const match = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(
      dataUrl.trim()
    );
    if (!match) {
      throw new Error('รองรับเฉพาะไฟล์รูปภาพ JPEG, PNG หรือ WebP เท่านั้น');
    }
    const mime = match[1]!.toLowerCase();
    const b64 = match[2]!;
    const buf = Buffer.from(b64, 'base64');
    if (buf.byteLength === 0 || buf.byteLength > 2 * 1024 * 1024) {
      throw new Error('ขนาดรูปภาพใหญ่เกิน 2 MB กรุณาเลือกรูปที่เล็กลง');
    }
    const isJpeg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    const isPng =
      buf.length >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a;
    const isWebp =
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP';
    const matchesDeclaredMime =
      (mime === 'image/png' && isPng) ||
      (mime === 'image/webp' && isWebp) ||
      ((mime === 'image/jpeg' || mime === 'image/jpg') && isJpeg);
    if (!matchesDeclaredMime) {
      throw new Error('รองรับเฉพาะไฟล์รูปภาพ JPEG, PNG หรือ WebP เท่านั้น');
    }
    const safePrefix = prefix.replace(/[^A-Za-z0-9_-]/g, '') || 'asset';
    const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
    const filename = `${safePrefix}-${Date.now()}-${randomBytes(3).toString('hex')}.${ext}`;
    fs.mkdirSync(this.productImagesDir, { recursive: true });
    fs.writeFileSync(path.join(this.productImagesDir, filename), buf);
    return filename;
  }

  public deleteStoredImageFileIfExists(filename: string | null | undefined): void {
    if (!filename) return;
    try {
      const fullPath = path.join(this.productImagesDir, path.basename(filename));
      if (fullPath.startsWith(this.productImagesDir) && fs.existsSync(fullPath)) {
        fs.unlinkSync(fullPath);
      }
    } catch {
      // ignore cleanup failure
    }
  }

  public async saveOrRemoveProductImage(
    variantId: string,
    dataUrl: string | null,
    actorUserId = 'USR-OWNER-01'
  ): Promise<string | null> {
    const safeVariantId = variantId.replace(/[^A-Za-z0-9_-]/g, '');
    if (!safeVariantId) throw new Error('Invalid variantId');

    const nextFilename =
      dataUrl && dataUrl.trim() ? this.decodeAndWriteImageAsset(safeVariantId, dataUrl) : null;

    let prevFilename: string | undefined;
    try {
      prevFilename = await this.engine.executeWriteImmediate((db) => {
        const row = db
          .prepare(`SELECT value FROM store_config WHERE key = 'catalog_product_images'`)
          .get() as { value?: string } | undefined;
        let imgMap: Record<string, string> = {};
        if (row?.value) {
          try {
            const parsed = JSON.parse(row.value) as unknown;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              imgMap = parsed as Record<string, string>;
            }
          } catch {
            imgMap = {};
          }
        }
        const existing = imgMap[variantId];
        if (nextFilename) {
          imgMap[variantId] = nextFilename;
        } else {
          delete imgMap[variantId];
        }
        db.prepare(
          `INSERT INTO store_config (key, value, is_protected, updated_by)
           VALUES ('catalog_product_images', ?, 0, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
        ).run(JSON.stringify(imgMap), actorUserId);
        return existing;
      });
    } catch (err) {
      this.deleteStoredImageFileIfExists(nextFilename);
      throw err;
    }

    if (prevFilename && prevFilename !== nextFilename) {
      this.deleteStoredImageFileIfExists(prevFilename);
    }

    return nextFilename ? `/api/catalog/image/${encodeURIComponent(nextFilename)}` : null;
  }

  public async saveOrRemoveBrandAssetImage(
    kind: 'LOGO' | 'HERO',
    dataUrl: string | null,
    actorUserId = 'USR-OWNER-01'
  ): Promise<{
    filename: string | null;
    imageUrl: string | null;
    config: ReturnType<LocalIpcBridge['getQrOrderingConfig']>;
  }> {
    const prefix = kind === 'LOGO' ? 'brand-logo' : 'brand-hero';
    const nextFilename =
      dataUrl && dataUrl.trim() ? this.decodeAndWriteImageAsset(prefix, dataUrl) : null;
    const currentCfg = this.ipc.getQrOrderingConfig();
    const prevTheme = currentCfg.brandTheme;
    const prevFilename = kind === 'LOGO' ? prevTheme?.logoImageFile : prevTheme?.heroImageFile;

    let updatedCfg: ReturnType<LocalIpcBridge['getQrOrderingConfig']>;
    try {
      updatedCfg = await this.ipc.updateQrOrderingConfig({
        brandTheme: {
          themePreset: prevTheme?.themePreset ?? 'EMERALD_BISTRO',
          layoutPreset: prevTheme?.layoutPreset ?? 'QUICK_GRID',
          fontPairing: prevTheme?.fontPairing ?? 'MODERN_CLEAN',
          cornerRadius: prevTheme?.cornerRadius ?? 'SOFT',
          customAccentHex: prevTheme?.customAccentHex ?? null,
          heroTagline: prevTheme?.heroTagline ?? '',
          logoImageFile: kind === 'LOGO' ? nextFilename : (prevTheme?.logoImageFile ?? null),
          heroImageFile: kind === 'HERO' ? nextFilename : (prevTheme?.heroImageFile ?? null),
          showDishNumbers: prevTheme?.showDishNumbers ?? true,
          methodHighlights: prevTheme?.methodHighlights ?? [],
        },
        updatedByUserId: actorUserId,
      });
    } catch (err) {
      this.deleteStoredImageFileIfExists(nextFilename);
      throw err;
    }

    if (prevFilename && prevFilename !== nextFilename) {
      this.deleteStoredImageFileIfExists(prevFilename);
    }

    return {
      filename: nextFilename,
      imageUrl: nextFilename ? `/api/catalog/image/${encodeURIComponent(nextFilename)}` : null,
      config: updatedCfg,
    };
  }
}

export class ServerUsbBackupHelper {
  private readonly engine: SqliteReadWritePoolEngine;
  private readonly ipc: LocalIpcBridge;
  private readonly defaultUsbBackupDir: string;
  private lastUsbWriteProbeCache: { dir: string; ok: boolean; checkedAtMs: number } | null = null;

  constructor(deps: {
    engine: SqliteReadWritePoolEngine;
    ipc: LocalIpcBridge;
    defaultUsbBackupDir: string;
  }) {
    this.engine = deps.engine;
    this.ipc = deps.ipc;
    this.defaultUsbBackupDir = deps.defaultUsbBackupDir;
  }

  public probeDirectoryWritable(dirPath: string): { ok: boolean; error?: string } {
    try {
      fs.mkdirSync(dirPath, { recursive: true });
      const probeFile = path.join(dirPath, `.rube_write_probe_${process.pid}_${Date.now()}.tmp`);
      fs.writeFileSync(probeFile, 'RUBE_PROBE');
      fs.unlinkSync(probeFile);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public readStoredUsbBackupConfig(): {
    customBackupDir: string;
    mirrorToLocalFallback: boolean;
  } {
    try {
      const row = this.engine.executeRead((db) => {
        return db
          .prepare(`SELECT value FROM store_config WHERE key = 'usb_backup_config'`)
          .get() as { value?: string } | undefined;
      });
      if (row?.value) {
        const parsed = JSON.parse(row.value) as {
          customBackupDir?: unknown;
          mirrorToLocalFallback?: unknown;
        };
        return {
          customBackupDir:
            typeof parsed.customBackupDir === 'string' ? parsed.customBackupDir.trim() : '',
          mirrorToLocalFallback: parsed.mirrorToLocalFallback !== false,
        };
      }
    } catch {
      // ignore fallback
    }
    return { customBackupDir: '', mirrorToLocalFallback: true };
  }

  public getUsbBackupConfigStatus(runWriteProbe = false): UsbBackupConfigStatusDto {
    const stored = this.readStoredUsbBackupConfig();
    const customDir = stored.customBackupDir;
    const isCustomNormalizedDiff =
      Boolean(customDir) &&
      path.resolve(customDir).toLowerCase() !==
        path.resolve(this.defaultUsbBackupDir).toLowerCase();

    let targetWritable = true;
    let activeEffectiveDir = this.defaultUsbBackupDir;

    if (customDir) {
      if (runWriteProbe) {
        const probe = this.probeDirectoryWritable(customDir);
        targetWritable = probe.ok;
        this.lastUsbWriteProbeCache = {
          dir: customDir,
          ok: probe.ok,
          checkedAtMs: Date.now(),
        };
      } else {
        const dirExists = fs.existsSync(customDir);
        if (this.lastUsbWriteProbeCache && this.lastUsbWriteProbeCache.dir === customDir) {
          targetWritable = dirExists && this.lastUsbWriteProbeCache.ok;
        } else {
          targetWritable = dirExists;
        }
      }
      if (targetWritable) {
        activeEffectiveDir = customDir;
      }
    }

    return {
      customBackupDir: customDir,
      defaultLocalBackupDir: this.defaultUsbBackupDir,
      activeEffectiveDir,
      isExternalCustomDir: isCustomNormalizedDiff,
      targetWritable,
      mirrorToLocalFallback: stored.mirrorToLocalFallback,
    };
  }

  public async saveUsbBackupConfig(params: {
    customBackupDir: string;
    mirrorToLocalFallback?: boolean | undefined;
    actorUserId?: string | undefined;
  }): Promise<UsbBackupConfigStatusDto> {
    const trimmedDir = params.customBackupDir.trim();
    if (trimmedDir) {
      if (!path.isAbsolute(trimmedDir)) {
        throw new Error(
          'พาธโฟลเดอร์สำรองข้อมูลต้องเป็นพาธเต็ม (Absolute Path เช่น E:\\RubePOS_Backups)'
        );
      }
      const resolvedDir = (() => {
        try {
          return fs.realpathSync(trimmedDir);
        } catch {
          return path.resolve(trimmedDir);
        }
      })();
      const lowerWin = resolvedDir.toLowerCase().replace(/\//g, '\\');
      const lowerUnix = resolvedDir.toLowerCase().replace(/\\/g, '/');
      const isWinSys =
        lowerWin.includes('\\windows\\') ||
        lowerWin.endsWith('\\windows') ||
        lowerWin.includes('\\system32') ||
        lowerWin.includes('\\program files') ||
        lowerWin.includes('\\programdata');
      const isUnixSys = [
        '/etc',
        '/bin',
        '/sbin',
        '/usr',
        '/boot',
        '/dev',
        '/proc',
        '/sys',
        '/lib',
        '/lib64',
        '/var/lib',
      ].some((prefix) => lowerUnix === prefix || lowerUnix.startsWith(`${prefix}/`));
      if (isWinSys || isUnixSys) {
        throw new Error('ไม่อนุญาตให้เลือกโฟลเดอร์ระบบปฏิบัติการเป็นปลายทางสำรองข้อมูล');
      }
      const probe = this.probeDirectoryWritable(trimmedDir);
      if (!probe.ok) {
        throw new Error(
          `ไม่สามารถเขียนไฟล์ลงโฟลเดอร์ "${trimmedDir}" ได้ (${probe.error ?? 'กรุณาตรวจสอบว่าเสียบแฟลชไดรฟ์ USB แล้ว'})`
        );
      }
    }

    const nextCfg = {
      customBackupDir: trimmedDir,
      mirrorToLocalFallback: params.mirrorToLocalFallback !== false,
    };
    await this.engine.executeWriteImmediate((db) => {
      db.prepare(
        `INSERT INTO store_config (key, value, is_protected, updated_by)
         VALUES ('usb_backup_config', ?, 0, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
      ).run(JSON.stringify(nextCfg), params.actorUserId ?? 'USR-OWNER-01');
    });

    return this.getUsbBackupConfigStatus(true);
  }

  public async listWindowsStorageDrives(): Promise<DiscoveredStorageDriveDto[]> {
    if (process.platform !== 'win32') {
      return [];
    }
    try {
      const psScript =
        'Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID,VolumeName,DriveType,FreeSpace,Size | ConvertTo-Json -Compress';
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psScript],
        { timeout: 5_000, windowsHide: true }
      );
      const trimmed = stdout.trim();
      if (!trimmed) return [];
      const parsed = JSON.parse(trimmed) as
        | Record<string, unknown>
        | Array<Record<string, unknown>>;
      const rows = Array.isArray(parsed) ? parsed : [parsed];

      const drives: DiscoveredStorageDriveDto[] = [];
      for (const r of rows) {
        const deviceId = String(r.DeviceID ?? '').trim();
        if (!deviceId) continue;
        const driveType = Number(r.DriveType ?? 0);
        const driveKind: DiscoveredStorageDriveDto['driveKind'] =
          driveType === 2
            ? 'REMOVABLE_USB'
            : driveType === 3
              ? 'FIXED_DISK'
              : driveType === 4
                ? 'NETWORK_DRIVE'
                : 'OTHER';
        drives.push({
          driveLetter: deviceId,
          volumeName: String(r.VolumeName ?? '').trim(),
          driveKind,
          freeBytes: Math.max(0, Number(r.FreeSpace ?? 0)),
          totalBytes: Math.max(0, Number(r.Size ?? 0)),
          suggestedBackupPath: `${deviceId}\\RubePOS_Backups`,
        });
      }

      const priority: Record<DiscoveredStorageDriveDto['driveKind'], number> = {
        REMOVABLE_USB: 0,
        NETWORK_DRIVE: 1,
        FIXED_DISK: 2,
        OTHER: 3,
      };
      return drives.sort((a, b) => {
        const diff = priority[a.driveKind] - priority[b.driveKind];
        return diff !== 0 ? diff : a.driveLetter.localeCompare(b.driveLetter);
      });
    } catch {
      return [];
    }
  }

  public async executeResilientBackupForLabel(shiftOrManualLabel: string): Promise<{
    usbBackup: {
      writtenBackupPath: string;
      evictedOldestBackupPath: string | null;
      retainedBackupsCount: number;
      cleanedOrphanedPartFilesCount: number;
    };
    usedFallbackLocal: boolean;
    backupWarningThai?: string | undefined;
  }> {
    const stored = this.readStoredUsbBackupConfig();
    const customDir = stored.customBackupDir;

    if (customDir) {
      try {
        const primary = await this.ipc.exportEncryptedUsbBackupWithRingBuffer(
          customDir,
          shiftOrManualLabel
        );
        this.lastUsbWriteProbeCache = {
          dir: customDir,
          ok: true,
          checkedAtMs: Date.now(),
        };
        if (
          stored.mirrorToLocalFallback &&
          path.resolve(customDir).toLowerCase() !==
            path.resolve(this.defaultUsbBackupDir).toLowerCase()
        ) {
          await this.ipc
            .exportEncryptedUsbBackupWithRingBuffer(this.defaultUsbBackupDir, shiftOrManualLabel)
            .catch(() => {});
        }
        return {
          usbBackup: primary,
          usedFallbackLocal: false,
        };
      } catch {
        this.lastUsbWriteProbeCache = {
          dir: customDir,
          ok: false,
          checkedAtMs: Date.now(),
        };
        const fallback = await this.ipc.exportEncryptedUsbBackupWithRingBuffer(
          this.defaultUsbBackupDir,
          shiftOrManualLabel
        );
        return {
          usbBackup: fallback,
          usedFallbackLocal: true,
          backupWarningThai: `ไม่พบหรือเขียนข้อมูลลงไดรฟ์สำรองภายนอก (${customDir}) ไม่ได้ — ระบบสำรองข้อมูลลงโฟลเดอร์สำรองในเครื่องชั่วคราวแล้ว กรุณาตรวจสอบแฟลชไดรฟ์ USB`,
        };
      }
    }

    const usbBackup = await this.ipc.exportEncryptedUsbBackupWithRingBuffer(
      this.defaultUsbBackupDir,
      shiftOrManualLabel
    );
    return {
      usbBackup,
      usedFallbackLocal: false,
    };
  }

  public listUsbBackupFiles(): Array<{ filename: string; sizeBytes: number; modifiedAt: string }> {
    const status = this.getUsbBackupConfigStatus();
    const dirsToTry =
      status.activeEffectiveDir !== this.defaultUsbBackupDir
        ? [status.activeEffectiveDir, this.defaultUsbBackupDir]
        : [this.defaultUsbBackupDir];

    // R3-M05: Merge backup files across all candidate directories (newest first, deduped by filename)
    const byName = new Map<string, { filename: string; sizeBytes: number; modifiedAt: string }>();
    for (const dir of dirsToTry) {
      try {
        if (!fs.existsSync(dir)) continue;
        for (const filename of fs.readdirSync(dir)) {
          if (!filename.startsWith('rube_backup_')) continue;
          const full = path.join(dir, filename);
          const st = fs.statSync(full);
          const item = {
            filename,
            sizeBytes: st.size,
            modifiedAt: st.mtime.toISOString(),
          };
          const prev = byName.get(filename);
          if (!prev || item.modifiedAt > prev.modifiedAt) {
            byName.set(filename, item);
          }
        }
      } catch {
        // try next directory
      }
    }
    return Array.from(byName.values()).sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  }
}

export function formatZReportForUi(z: ShiftZReportDto, fiscal: FiscalConfigDto) {
  const money = (satang: number) => formatMoney(satang, fiscal.currencyCode);
  return {
    ...z,
    openingCashFormatted: money(z.openingCashSatang),
    grossSalesFormatted: money(z.grossSalesSatang),
    discountsFormatted: money(z.discountTotalSatang),
    netBeforeTaxFormatted: money(z.netBeforeTaxSatang),
    vat7PercentFormatted: money(z.vatTotalSatang),
    netSalesTotalFormatted: money(z.netSalesTotalSatang),
    cashSalesFormatted: money(z.cashSalesSatang),
    promptPaySalesFormatted: money(z.promptPayQrSalesSatang),
    cardSalesFormatted: money(z.cardSalesSatang),
    voucherSalesFormatted: money(z.voucherSalesSatang),
    paidInFormatted: money(z.paidInSatang),
    paidOutFormatted: money(z.paidOutSatang),
    cashDropFormatted: money(z.cashDropSatang),
    voidedTotalFormatted: money(z.voidedTotalSatang),
    expectedDrawerCashFormatted: money(z.expectedCashSatang),
    countedDrawerCashFormatted: z.countedCashSatang === null ? null : money(z.countedCashSatang),
    cashVarianceFormatted: z.cashVarianceSatang === null ? null : money(z.cashVarianceSatang),
    ...(z.fxCashSummary
      ? {
          fxCashSummaryFormatted: {
            ...z.fxCashSummary,
            thbCollectedFormatted: formatForeignMoney(z.fxCashSummary.thbCollectedSatang, 'THB'),
            thbEquivalentFormatted: money(z.fxCashSummary.thbEquivalentBaseSatang),
            usdCollectedFormatted: formatForeignMoney(z.fxCashSummary.usdCollectedSatang, 'USD'),
            usdEquivalentFormatted: money(z.fxCashSummary.usdEquivalentBaseSatang),
            totalForeignEquivalentFormatted: money(
              z.fxCashSummary.totalForeignEquivalentBaseSatang
            ),
            expectedNativeBaseCashFormatted: money(
              z.fxCashSummary.expectedNativeBaseCashInDrawerSatang
            ),
          },
        }
      : {}),
  };
}

export function formatAbbReportForUi(abb: AbbSalesTaxReportDto, fiscal: FiscalConfigDto) {
  const money = (satang: number) => formatMoney(satang, fiscal.currencyCode);
  return {
    ...abb,
    totalTaxableBaseFormatted: money(abb.totalNetBeforeTaxSatang),
    totalVatFormatted: money(abb.totalVatSatang),
    totalGrossFormatted: money(abb.totalGrossAmountSatang),
    invoices: abb.invoices.map((inv) => ({
      ...inv,
      netBeforeTaxFormatted: money(inv.netBeforeTaxSatang),
      taxFormatted: money(inv.taxSatang),
      totalFormatted: money(inv.totalSatang),
    })),
  };
}

export function formatValuationReportForUi(
  val: InventoryValuationReportDto,
  fiscal: FiscalConfigDto
) {
  return {
    ...val,
    totalWarehouseValuationFormatted: formatMoney(
      val.totalWarehouseValuationSatang,
      fiscal.currencyCode
    ),
    lines: val.lines.map((l) => ({
      ...l,
      stockFormatted: formatMilliUnitsToQtyString(l.inStockMilli, l.unitName),
      macFormatted: formatMicroUnitCost(l.averageCostMicroBaht, fiscal.currencyCode),
      valuationFormatted: formatMoney(l.totalValuationSatang, fiscal.currencyCode),
    })),
  };
}

export function formatMarginReportForUi(m: MenuGrossMarginReportDto, fiscal: FiscalConfigDto) {
  const money = (satang: number) => formatMoney(satang, fiscal.currencyCode);
  const totalGpBps =
    m.totalRevenueSatang > 0
      ? Number(
          roundDivBigInt(
            BigInt(m.totalGrossProfitSatang) * SCALE_BASIS_POINTS,
            BigInt(m.totalRevenueSatang)
          )
        )
      : 0;
  return {
    ...m,
    totalRevenueFormatted: money(m.totalRevenueSatang),
    totalCogsFormatted: money(m.totalCogsSatang),
    totalGrossProfitFormatted: money(m.totalGrossProfitSatang),
    totalGrossMarginPercentFormatted: `${(totalGpBps / 100).toFixed(2)}%`,
    lines: m.lines.map((l) => ({
      ...l,
      soldQtyFormatted: formatMilliUnitsToQtyString(l.soldQtyMilli),
      revenueFormatted: money(l.grossRevenueSatang),
      cogsFormatted: money(l.totalCogsSatang),
      grossProfitFormatted: money(l.grossProfitSatang),
      grossMarginPercentFormatted: `${(l.grossMarginBasisPoints / 100).toFixed(2)}%`,
    })),
  };
}
