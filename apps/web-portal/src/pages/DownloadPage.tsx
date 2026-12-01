import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  Mail,
  Monitor,
  ShieldCheck,
  Store,
} from 'lucide-react';
import { usePortalI18n } from '../i18n/portal-i18n.tsx';
import { CONTACT_EMAIL } from '../lib/firebase-client.ts';

interface ReleaseManifestView {
  product: string;
  version: string;
  downloadUrl: string;
  sha256Hex: string;
  sizeBytes: number;
  releaseNotes: { lo: string; th: string; en: string };
  publishedAtIso: string;
  keyId: string;
}

const FALLBACK_MANIFEST: ReleaseManifestView = {
  product: 'RUBE-STOCK-POS',
  version: '3.1.1',
  downloadUrl: '/releases/RubeStockPOS_3.1.1_x64_Setup.exe',
  sha256Hex: 'pending-offline-release-sign-run-npm-run-release-sign',
  sizeBytes: 48056320,
  releaseNotes: {
    lo: 'ແຖບເມນູແນວຕັ້ງແບບຫຍໍ້ຂະຫຍາຍ, ໜ້າຕັ້ງຄ່າ Google Settings 3 ພາສາ, Brand Studio, Owner Companion PWA & FCM (Opt-In) ແລະ Ed25519 Auto-Update',
    th: 'แถบเมนูแนวตั้งพับเก็บได้, หน้าตั้งค่า Google Settings 3 ภาษา, Brand Studio, Owner Companion PWA & FCM (Opt-In) และ Ed25519 Auto-Update',
    en: 'Collapsible vertical sidebar, Google Settings with trilingual search, Guest QR Brand Studio, Opt-In Owner Companion PWA & FCM, and Ed25519 Auto-Update.',
  },
  publishedAtIso: '2026-12-01T00:00:00.000Z',
  keyId: 'rube-ed25519-release',
};

function formatSizeMbInteger(sizeBytes: number): string {
  const tenths = Math.max(1, Math.round((sizeBytes * 10) / (1024 * 1024)));
  return `${Math.floor(tenths / 10)}.${tenths % 10} MB`;
}

export const DownloadPage: React.FC = () => {
  const { locale, pick, formatDateTime } = usePortalI18n();
  const [manifest, setManifest] = useState<ReleaseManifestView>(FALLBACK_MANIFEST);
  const [copiedSha, setCopiedSha] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void fetch('/releases/latest.json', { cache: 'no-cache' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: ReleaseManifestView | null) => {
        if (!cancelled && data && typeof data.version === 'string') {
          setManifest(data);
        }
      })
      .catch(() => {
        // Keep clean fallback manifest
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const localizedNotes = useMemo(() => {
    if (locale === 'lo') return manifest.releaseNotes.lo || manifest.releaseNotes.en;
    if (locale === 'th') return manifest.releaseNotes.th || manifest.releaseNotes.en;
    return manifest.releaseNotes.en || manifest.releaseNotes.lo;
  }, [locale, manifest]);

  const handleCopySha = async () => {
    try {
      await navigator.clipboard.writeText(manifest.sha256Hex);
      setCopiedSha(true);
      setTimeout(() => setCopiedSha(false), 2000);
    } catch {
      // ignore
    }
  };

  return (
    <div className="bg-canvas py-12 lg:py-16">
      <div className="mx-auto max-w-[960px] px-4 sm:px-6 space-y-8">
        <div className="space-y-3">
          <span className="inline-flex items-center gap-1.5 rounded-[48px] bg-success-soft px-3.5 py-1 text-xs font-medium text-success">
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{pick('ໃຊ້ງານຟຣີ · ອອບໄລນ໌ 100%', 'ใช้งานฟรี · ออฟไลน์ 100%', 'Free to Use · 100% Offline')}</span>
          </span>
          <h1 className="font-google-display text-[32px] sm:text-[42px] font-normal tracking-[-0.5px] text-ink">
            {pick('ດາວໂຫຼດ RUBE-STOCK-POS', 'ดาวน์โหลด RUBE-STOCK-POS', 'Download RUBE-STOCK-POS')}
          </h1>
          <p className="text-base text-ink-muted max-w-[680px]">
            {pick(
              'ຕົວຕິດຕັ້ງ Windows x64 ແບບຄົບຊຸດ (Offline Setup.exe) ພ້ອມຄ່າກວດສອບ SHA-256 ຈາກໄຟລ໌ latest.json',
              'ตัวติดตั้ง Windows x64 แบบครบชุด (Offline Setup.exe) พร้อมค่าตรวจสอบ SHA-256 จากไฟล์ latest.json',
              'Complete Windows x64 standalone offline installer with SHA-256 integrity checksum from latest.json.'
            )}
          </p>
        </div>

        {/* Main Standalone Offline Installer Card */}
        <section className="rounded-[4px] border-2 border-primary bg-canvas p-6 sm:p-8 space-y-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1.5">
              <div className="inline-flex items-center gap-2 text-xs font-medium text-primary">
                <Monitor className="h-4 w-4" aria-hidden="true" />
                <span>Windows 10 / 11 (64-bit x64) · Standalone Air-Gapped Installer</span>
              </div>
              <h2 className="font-google-display text-2xl font-normal text-ink tabular-nums-google">
                RubeStockPOS_{manifest.version}_x64_Setup.exe
              </h2>
              <p className="text-xs text-ink-muted tabular-nums-google">
                v{manifest.version} · {formatSizeMbInteger(manifest.sizeBytes)} ·{' '}
                {pick('ອັບເດດລ່າສຸດ:', 'อัปเดตล่าสุด:', 'Published:')} {formatDateTime(manifest.publishedAtIso)}
              </p>
            </div>

            <a
              href={manifest.downloadUrl}
              download
              className="inline-flex h-[48px] items-center gap-2 rounded-[48px] bg-primary px-6 font-google-display text-sm font-medium text-white hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              <span>{pick('ດາວໂຫຼດຟຣີ (.exe)', 'ดาวน์โหลดฟรี (.exe)', 'Download Free (.exe)')}</span>
            </a>
          </div>

          <div className="rounded-[4px] border border-hairline bg-surface-1 p-4 space-y-2">
            <div className="text-xs font-medium text-ink">
              {pick('ສິ່ງທີ່ເພີ່ມເຂົ້າມາໃນເວີຊັນນີ້ (Release Notes)', 'สิ่งใหม่ในเวอร์ชันนี้ (Release Notes)', 'What’s New (Release Notes)')}
            </div>
            <p className="text-sm text-ink-soft leading-relaxed">{localizedNotes}</p>
          </div>

          <div className="rounded-[4px] border border-hairline bg-surface-1 p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center gap-1.5 text-xs font-medium text-ink">
                <ShieldCheck className="h-4 w-4 text-primary" aria-hidden="true" />
                <span>SHA-256 Checksum & Ed25519 Key ({manifest.keyId})</span>
              </div>
              <button
                type="button"
                onClick={() => void handleCopySha()}
                className="inline-flex h-8 items-center gap-1.5 rounded-[48px] border border-hairline bg-canvas px-3 text-xs font-medium text-ink-soft hover:border-primary hover:text-primary"
              >
                {copiedSha ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" />
                    <span>{pick('ສຳເນົາແລ້ວ', 'คัดลอกแล้ว', 'Copied')}</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{pick('ສຳເນົາ SHA-256', 'คัดลอก SHA-256', 'Copy SHA-256')}</span>
                  </>
                )}
              </button>
            </div>
            <code className="block rounded-[4px] bg-canvas border border-hairline px-3 py-2 text-xs text-ink break-all">
              {manifest.sha256Hex}
            </code>
            <div className="text-xs text-ink-muted">
              PowerShell:{' '}
              <code className="rounded bg-canvas px-1.5 py-0.5 text-ink">
                Get-FileHash .\RubeStockPOS_{manifest.version}_x64_Setup.exe -Algorithm SHA256
              </code>
            </div>
          </div>
        </section>

        {/* Distribution Options & System Requirements */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="rounded-[4px] border border-hairline bg-canvas p-6 space-y-3">
            <div className="inline-flex items-center gap-2 text-xs font-medium text-primary">
              <Store className="h-4 w-4" aria-hidden="true" />
              <span>Microsoft Store (MSIX Roadmap)</span>
            </div>
            <h3 className="font-google-display text-lg font-medium text-ink">
              {pick('ຊ່ອງທາງ Microsoft Store (ກຳລັງກຽມພ້ອມ)', 'ช่องทาง Microsoft Store (กำลังเตรียมพร้อม)', 'Microsoft Store Distribution (Planned)')}
            </h3>
            <p className="text-sm text-ink-muted leading-relaxed">
              {pick(
                'ນອກຈາກຕົວຕິດຕັ້ງ Offline Setup.exe ທີ່ໃຊ້ໄດ້ກັບຮ້ານບໍ່ຕໍ່ເນັດແລ້ວ ພວກເຮົາກຳລັງກຽມແພັກເກັດ MSIX ເພື່ອເຜີຍແຜ່ຜ່ານ Microsoft Store ໃຫ້ຕິດຕັ້ງໄດ້ໂດຍບໍ່ຕິດແຈ້ງເຕືອນ SmartScreen',
                'นอกจากตัวติดตั้ง Offline Setup.exe สำหรับร้านไม่ต่อเน็ตแล้ว เรากำลังเตรียมแพ็กเกจ MSIX สำหรับเผยแพร่ผ่าน Microsoft Store เพื่อติดตั้งได้ทันทีโดยไม่ติด SmartScreen',
                'Alongside the Offline Setup.exe for air-gapped stores, we are preparing an MSIX package for Microsoft Store distribution to eliminate SmartScreen friction.'
              )}
            </p>
          </div>

          <div className="rounded-[4px] border border-hairline bg-canvas p-6 space-y-3">
            <div className="inline-flex items-center gap-2 text-xs font-medium text-primary">
              <Mail className="h-4 w-4" aria-hidden="true" />
              <span>{pick('ສະເປັກຂັ້ນຕ່ຳ & ຊ່ວຍເຫຼືອ', 'สเปกขั้นต่ำและช่วยเหลือ', 'System Requirements & Support')}</span>
            </div>
            <ul className="space-y-2 text-sm text-ink-soft">
              <li>• Windows 10 (1903+) / Windows 11 64-bit (x64)</li>
              <li>• RAM 4 GB+ (8 GB recommended), 500 MB free disk</li>
              <li>• Microsoft Edge WebView2 Runtime (built into Windows 11)</li>
              <li>
                • {pick('ຕິດຕໍ່ຊ່ວຍເຫຼືອ:', 'ติดต่อช่วยเหลือ:', 'Email support:')}{' '}
                <a href={`mailto:${CONTACT_EMAIL}`} className="text-primary hover:underline font-medium">
                  {CONTACT_EMAIL}
                </a>
              </li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
};
