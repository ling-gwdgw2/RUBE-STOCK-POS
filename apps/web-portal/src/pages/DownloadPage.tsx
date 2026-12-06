import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Download,
  Info,
  Mail,
  Monitor,
  ShieldCheck,
  Sparkles,
  Store,
} from 'lucide-react';
import { usePortalI18n } from '../i18n/portal-i18n.tsx';
import { CONTACT_EMAIL, copyTextToClipboard } from '../lib/portal-config.ts';
import { BUTTON_BASE, BUTTON_VARIANTS } from '../components/ui.tsx';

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
  version: '3.3.1',
  downloadUrl:
    'https://github.com/ling-gwdgw2/RUBE-STOCK-POS/releases/download/v3.3.1/RubeStockPOS_3.3.1_x64_Setup.exe',
  sha256Hex: '821f1582afe495ef8f07a14b1b6881004165065efbd6e7346539d4f1780dbd80',
  sizeBytes: 49411584,
  releaseNotes: {
    lo: 'ແຍກຂໍ້ຄວາມ, ຟັງຊັນ ແລະ ຂໍ້ມູນຂອງ 4 ໂໝດຮ້ານຄ້າ (ຂາຍຍ່ອຍ, ຄາເຟ່/ຮ້ານອາຫານ, ປະສົມ, ວັດສະດຸກໍ່ສ້າງ) ອອກຈາກກັນທົ່ວທັງລະບົບ 61 ຈຸດ ທັງ POS, ຄລັງສິນຄ້າ, ບາໂຄດ, KDS/ລານວັດສະດຸ, ມືຖືສະແກນພະນັກງານ, ຕັ້ງຄ່າ, ລາຍງານ ແລະ HTTP 403 Guards ຝັ່ງເຊີບເວີ',
    th: 'แยกข้อความ ฟังก์ชัน และข้อมูลของทั้ง 4 โหมดร้านค้า (ค้าปลีก, คาเฟ่/ร้านอาหาร, ผสม, วัสดุก่อสร้าง) ออกจากกันอย่างสมบูรณ์ทั่วทั้งระบบครบ 61 จุด ทั้ง POS, คลังสินค้า/เพิ่มสินค้า, บาร์โค้ด, KDS/ลานวัสดุ, มือถือพนักงานสแกน, ตั้งค่า, รายงาน และ HTTP 403 Guards ฝั่งเซิร์ฟเวอร์',
    en: 'Whole-system 4-mode cross-profile isolation across Retail, Hospitality, Hybrid, and Construction Materials (61 findings resolved): profile-scoped seeding, POS/cart/receipts, KDS/yard picking, warehouse & barcode modals, Staff Mobile Scanner, reports/settings, and backend HTTP 403 guards.',
  },
  publishedAtIso: '2026-12-06T18:06:20.780Z',
  keyId: 'rube-ed25519-4669990ee5ec',
};

function formatSizeMbInteger(sizeBytes: number): string {
  const tenths = Math.max(1, Math.round((sizeBytes * 10) / (1024 * 1024)));
  return `${Math.floor(tenths / 10)}.${tenths % 10} MB`;
}

export const DownloadPage: React.FC = () => {
  const { locale, pick, formatDateTime } = usePortalI18n();
  const [manifest, setManifest] = useState<ReleaseManifestView>(FALLBACK_MANIFEST);
  const [loadingManifest, setLoadingManifest] = useState(true);
  const [copiedSha, setCopiedSha] = useState(false);
  const [downloadStarted, setDownloadStarted] = useState(false);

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
        // Keep reliable GitHub Release fallback
      })
      .finally(() => {
        if (!cancelled) setLoadingManifest(false);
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
    if (!manifest.sha256Hex) return;
    const ok = await copyTextToClipboard(manifest.sha256Hex);
    if (ok) {
      setCopiedSha(true);
      setTimeout(() => setCopiedSha(false), 2200);
    }
  };

  return (
    <div className="bg-canvas py-12 sm:py-16 lg:py-20">
      <div className="mx-auto max-w-[960px] px-4 sm:px-6 space-y-8">
        <div className="space-y-3">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-success-soft px-3.5 py-1 text-xs font-semibold text-success-ink">
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {pick(
                'ໃຊ້ງານຟຣີຕະຫຼອດຊີບ · ຂາຍໄດ້ແມ້ເນັດດັບ',
                'ใช้งานฟรีตลอดชีพ · ขายได้แม้ไม่มีเน็ต',
                'Free Forever · Works 100% Offline'
              )}
            </span>
          </span>
          <h1 className="heading-page text-ink">
            {pick('ດາວໂຫຼດ RUBE POS ຟຣີ', 'ดาวน์โหลด RUBE POS ฟรี', 'Download RUBE POS Free')}
          </h1>
          <p className="text-base text-ink-muted max-w-[660px] leading-relaxed">
            {pick(
              'ຕົວຕິດຕັ້ງຄົບຊຸດສຳລັບຄອມພິວເຕີ Windows 10 ແລະ 11 ດັບເບິນຄລິກຕິດຕັ້ງໄດ້ເລີຍໃນ 1 ນາທີ ບໍ່ຕ້ອງຕໍ່ອິນເຕີເນັດຕອນໃຊ້ງານ',
              'ตัวติดตั้งครบชุดสำหรับคอมพิวเตอร์ Windows 10 และ 11 ดับเบิลคลิกติดตั้งได้ทันทีใน 1 นาที ไม่ต้องต่ออินเทอร์เน็ตขณะขายหน้าร้าน',
              'All-in-one Windows 10 & 11 installer. Double-click to install in 1 minute — no internet needed at the counter.'
            )}
          </p>
        </div>

        {/* Main Standalone Offline Installer Card */}
        <section className="rounded-2xl border-2 border-primary bg-canvas p-6 sm:p-8 space-y-6 shadow-sm">
          {loadingManifest ? (
            <div aria-busy="true" className="space-y-4 animate-pulse">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-2.5">
                  <div className="h-4 w-48 rounded bg-surface-2" />
                  <div className="h-8 w-72 rounded-lg bg-surface-2" />
                  <div className="h-4 w-56 rounded bg-surface-2" />
                </div>
                <div className="h-12 w-52 rounded-full bg-surface-2" />
              </div>
              <div className="h-20 rounded-xl bg-surface-1" />
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-5">
                <div className="space-y-2">
                  <div className="inline-flex items-center gap-2 text-xs font-semibold text-primary-dark">
                    <Monitor className="h-4 w-4" aria-hidden="true" />
                    <span>
                      {pick(
                        'ສຳລັບຄອມພິວເຕີ Windows 10 / 11 ທົ່ວໄປ',
                        'สำหรับคอมพิวเตอร์ Windows 10 และ 11 ทั่วไป',
                        'For Windows 10 & 11 PCs (64-bit)'
                      )}
                    </span>
                  </div>
                  <h2 className="font-google-display text-2xl sm:text-[26px] font-semibold text-ink">
                    {pick(
                      `RUBE POS ສຳລັບ Windows (ເວີຊັນ ${manifest.version})`,
                      `RUBE POS สำหรับ Windows (เวอร์ชัน ${manifest.version})`,
                      `RUBE POS for Windows (v${manifest.version})`
                    )}
                  </h2>
                  <p className="text-xs text-ink-muted tabular-nums-google">
                    {pick('ຂະໜາດໄຟລ໌:', 'ขนาดไฟล์:', 'Size:')}{' '}
                    {formatSizeMbInteger(manifest.sizeBytes)} ·{' '}
                    {pick('ອັບເດດລ່າສຸດ:', 'อัปเดตล่าสุด:', 'Updated:')}{' '}
                    {formatDateTime(manifest.publishedAtIso)}
                  </p>
                </div>

                <div className="flex flex-col items-start sm:items-end gap-1.5">
                  <a
                    href={manifest.downloadUrl}
                    download
                    onClick={() => setDownloadStarted(true)}
                    className={`${BUTTON_BASE} ${BUTTON_VARIANTS.primaryLarge}`}
                  >
                    <Download className="h-4 w-4" aria-hidden="true" />
                    <span>
                      {pick('ດາວໂຫຼດ ແລະ ຕິດຕັ້ງຟຣີ', 'ดาวน์โหลดและติดตั้งฟรี', 'Download Free Installer')}
                    </span>
                  </a>
                  <span className="text-[11px] text-ink-muted">
                    {pick(
                      'ບໍ່ຕ້ອງສະໝັກສະມາຊິກ · ຖອນການຕິດຕັ້ງໄດ້ທຸກເມື່ອ',
                      'ไม่ต้องสมัครสมาชิก · ถอนการติดตั้งได้ตลอดเวลา',
                      'No sign-up required · Easy clean uninstall'
                    )}
                  </span>
                </div>
              </div>

              {/* Post-click friendly guidance & SmartScreen reassurance */}
              {downloadStarted && (
                <div
                  role="status"
                  aria-live="polite"
                  className="rounded-xl border border-primary/25 bg-primary-soft/60 p-4 flex items-start gap-3 text-sm text-ink"
                >
                  <Info className="h-5 w-5 text-primary-dark shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="space-y-1">
                    <div className="font-semibold text-primary-dark">
                      {pick(
                        'ເລີ່ມດາວໂຫຼດແລ້ວ! ຂັ້ນຕອນຖັດໄປ:',
                        'เริ่มดาวน์โหลดแล้ว! ขั้นตอนถัดไป:',
                        'Download started! Next steps:'
                      )}
                    </div>
                    <p className="text-xs sm:text-sm text-ink-soft leading-relaxed">
                      {pick(
                        'ເມື່ອໂຫຼດສຳເລັດ ໃຫ້ດັບເບິນຄລິກໄຟລ໌ທີ່ໂຫຼດມາເພື່ອຕິດຕັ້ງ. ຫາກ Windows ສະແດງໜ້າຕ່າງສີຟ້າເຕືອນຄວາມປອດໄພ ໃຫ້ກົດ "ຂໍ້ມູນເພີ່ມເຕີມ (More info)" ແລ້ວກົດ "ເອີ້ນໃຊ້ຕໍ່ໄປ (Run anyway)".',
                        'เมื่อดาวน์โหลดเสร็จ ให้ดับเบิลคลิกไฟล์เพื่อติดตั้ง หาก Windows แสดงหน้าต่างสีฟ้าแจ้งเตือนความปลอดภัย ให้กด "ข้อมูลเพิ่มเติม (More info)" แล้วกด "เรียกใช้ต่อไป (Run anyway)"',
                        'Once finished, double-click the installer file. If Windows shows a blue security screen, click "More info" and then "Run anyway".'
                      )}
                    </p>
                  </div>
                </div>
              )}

              {/* 3-Step Simple Install Strip */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 rounded-xl border border-hairline bg-surface-1 p-4 sm:p-5">
                {[
                  {
                    step: '1',
                    title: pick('ກົດດາວໂຫຼດຟຣີ', 'กดดาวน์โหลดฟรี', 'Download installer'),
                    desc: pick(
                      'ໄຟລ໌ຂະໜາດປະມານ 46 MB ໂຫຼດບໍ່ຮອດ 1 ນາທີ',
                      'ไฟล์ขนาดประมาณ 46 MB โหลดเสร็จในไม่กี่วินาที',
                      'Lightweight ~46 MB download, ready in seconds.'
                    ),
                  },
                  {
                    step: '2',
                    title: pick('ດັບເບິນຄລິກຕິດຕັ້ງ', 'ดับเบิลคลิกติดตั้ง', 'Double-click setup'),
                    desc: pick(
                      'ກົດ Next ຈົນສຳເລັດ ບໍ່ຕ້ອງຕັ້ງຄ່າຖານຂໍ້ມູນເອງ',
                      'กดถัดไปจนเสร็จ ไม่ต้องตั้งค่าฐานข้อมูลหรือโปรแกรมเสริม',
                      'Guided installer with zero database setup needed.'
                    ),
                  },
                  {
                    step: '3',
                    title: pick('ຕັ້ງຊື່ຮ້ານແລ້ວຂາຍເລີຍ', 'ตั้งชื่อร้านแล้วขายได้เลย', 'Name shop & sell'),
                    desc: pick(
                      'ໃຊ້ງານໄດ້ທັນທີເຖິງບໍ່ມີອິນເຕີເນັດໜ້າຮ້ານ',
                      'เริ่มยิงบาร์โค้ดและออกใบเสร็จได้ทันทีแม้ไม่มีเน็ต',
                      'Start scanning and printing receipts right away.'
                    ),
                  },
                ].map((s) => (
                  <div key={s.step} className="flex items-start gap-3">
                    <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary-soft text-xs font-semibold text-primary-dark tabular-nums-google">
                      {s.step}
                    </span>
                    <div className="space-y-0.5">
                      <div className="text-sm font-semibold text-ink">{s.title}</div>
                      <p className="text-xs text-ink-muted leading-relaxed">{s.desc}</p>
                    </div>
                  </div>
                ))}
              </div>

              {/* Release Highlights */}
              <div className="rounded-xl border border-hairline bg-canvas p-4 space-y-2">
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink">
                  <Sparkles className="h-3.5 w-3.5 text-primary-dark" aria-hidden="true" />
                  <span>
                    {pick('ສິ່ງໃໝ່ໃນເວີຊັນນີ້', 'สิ่งใหม่ในเวอร์ชันนี้', 'What’s New in This Version')}
                  </span>
                </div>
                <p className="text-sm text-ink-soft leading-relaxed">{localizedNotes}</p>
              </div>

              {/* Progressive Disclosure for IT Admins: SHA-256 & Ed25519 Verification */}
              <details className="group rounded-xl border border-hairline bg-surface-1/75">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-xs font-medium text-ink-soft hover:text-ink">
                  <span className="inline-flex items-center gap-2">
                    <ShieldCheck className="h-4 w-4 text-primary-dark shrink-0" aria-hidden="true" />
                    <span>
                      {pick(
                        'ສຳລັບຝ່າຍ IT: ກວດສອບຄວາມຖືກຕ້ອງຂອງໄຟລ໌ (SHA-256 & ລາຍເຊັນດິຈິຕອນ)',
                        'สำหรับฝ่าย IT: ตรวจสอบความถูกต้องของไฟล์ (SHA-256 & ลายเซ็นดิจิทัล)',
                        'For IT Admins: Verify file integrity (SHA-256 & Ed25519 signature)'
                      )}
                    </span>
                  </span>
                  <ChevronDown
                    className="h-4 w-4 text-ink-muted shrink-0 transition-transform duration-200 group-open:rotate-180"
                    aria-hidden="true"
                  />
                </summary>

                <div className="border-t border-hairline px-4 py-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
                    <span>
                      File: <code className="text-ink">RubeStockPOS_{manifest.version}_x64_Setup.exe</code> · Key:{' '}
                      <code className="text-ink">{manifest.keyId}</code>
                    </span>
                    {manifest.sha256Hex && (
                      <button
                        type="button"
                        onClick={() => void handleCopySha()}
                        className={`${BUTTON_BASE} ${BUTTON_VARIANTS.secondary} min-h-8 px-3 py-1 text-xs`}
                      >
                        {copiedSha ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-success-ink" aria-hidden="true" />
                            <span className="text-success-ink">
                              {pick('ສຳເນົາແລ້ວ', 'คัดลอกแล้ว', 'Copied')}
                            </span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{pick('ສຳເນົາ SHA-256', 'คัดลอก SHA-256', 'Copy SHA-256')}</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>

                  {manifest.sha256Hex ? (
                    <code className="block rounded-lg bg-canvas border border-hairline px-3 py-2 text-xs text-ink break-all">
                      {manifest.sha256Hex}
                    </code>
                  ) : (
                    <p className="text-xs text-ink-muted">
                      {pick(
                        'ສາມາດກວດຄ່າ SHA-256 ລ່າສຸດໄດ້ຈາກໄຟລ໌ /releases/latest.json',
                        'ตรวจสอบค่า SHA-256 ล่าสุดได้จากไฟล์ /releases/latest.json',
                        'Check the signed SHA-256 checksum directly in /releases/latest.json.'
                      )}
                    </p>
                  )}

                  <div className="text-xs text-ink-muted">
                    PowerShell:{' '}
                    <code className="rounded bg-canvas border border-hairline px-1.5 py-0.5 text-ink break-all">
                      Get-FileHash .\RubeStockPOS_{manifest.version}_x64_Setup.exe -Algorithm SHA256
                    </code>
                  </div>
                </div>
              </details>
            </>
          )}
        </section>

        {/* System Requirements & Upcoming Microsoft Store */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <section className="rounded-2xl border border-hairline bg-canvas p-6 space-y-3 shadow-2xs">
            <div className="inline-flex items-center gap-2 text-xs font-semibold text-primary-dark">
              <Mail className="h-4 w-4" aria-hidden="true" />
              <span>{pick('ສະເປັກຄອມພິວເຕີ & ຊ່ວຍເຫຼືອ', 'สเปกคอมพิวเตอร์และช่วยเหลือ', 'PC Requirements & Support')}</span>
            </div>
            <h2 className="font-google-display text-lg font-semibold text-ink">
              {pick('ໃຊ້ກັບຄອມພິວເຕີທົ່ວໄປໄດ້ເລີຍ', 'ใช้กับคอมพิวเตอร์หน้าร้านทั่วไปได้เลย', 'Runs on Everyday Windows PCs')}
            </h2>
            <ul className="space-y-2 text-sm text-ink-soft">
              <li className="flex items-start gap-2">
                <Check className="h-4 w-4 text-primary-dark shrink-0 mt-0.5" aria-hidden="true" />
                <span>{pick('Windows 10 ຫຼື Windows 11 (64-bit)', 'Windows 10 หรือ Windows 11 (64-bit)', 'Windows 10 or Windows 11 (64-bit)')}</span>
              </li>
              <li className="flex items-start gap-2">
                <Check className="h-4 w-4 text-primary-dark shrink-0 mt-0.5" aria-hidden="true" />
                <span>{pick('RAM 4 GB ຂຶ້ນໄປ (ແນະນຳ 8 GB) ແລະ ພື້ນທີ່ວ່າງ 500 MB', 'RAM 4 GB ขึ้นไป (แนะนำ 8 GB) และพื้นที่ว่าง 500 MB', '4 GB+ RAM (8 GB recommended) & 500 MB free space')}</span>
              </li>
              <li className="flex items-start gap-2">
                <Check className="h-4 w-4 text-primary-dark shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  {pick('ຕິດຕໍ່ຊ່ວຍເຫຼືອການຕິດຕັ້ງ:', 'สอบถามหรือให้ช่วยติดตั้ง:', 'Setup support:')}{' '}
                  <a href={`mailto:${CONTACT_EMAIL}`} className="text-primary-dark hover:underline font-medium">
                    {CONTACT_EMAIL}
                  </a>
                </span>
              </li>
            </ul>
          </section>

          <section className="rounded-2xl border border-hairline bg-canvas p-6 space-y-3 shadow-2xs">
            <div className="inline-flex items-center gap-2 text-xs font-semibold text-primary-dark">
              <Store className="h-4 w-4" aria-hidden="true" />
              <span>Microsoft Store</span>
            </div>
            <h2 className="font-google-display text-lg font-semibold text-ink">
              {pick(
                'ຊ່ອງທາງ Microsoft Store (ກຳລັງກຽມພ້ອມ)',
                'ช่องทาง Microsoft Store (กำลังเตรียมเปิดให้โหลด)',
                'Microsoft Store Channel (Coming Soon)'
              )}
            </h2>
            <p className="text-sm text-ink-muted leading-relaxed">
              {pick(
                'ນອກຈາກຕົວຕິດຕັ້ງແບບດາວໂຫຼດຟຣີຂ້າງເທິງແລ້ວ ພວກເຮົາກຳລັງກຽມເປີດໃຫ້ຕິດຕັ້ງຜ່ານ Microsoft Store ເພື່ອໃຫ້ກົດຕິດຕັ້ງໄດ້ໃນຄລິກດຽວ ໂດຍບໍ່ມີໜ້າຕ່າງແຈ້ງເຕືອນຈາກ Windows',
                'นอกจากตัวติดตั้งด้านบนที่ใช้งานแบบออฟไลน์ได้ทันทีแล้ว เรากำลังเตรียมเปิดให้โหลดผ่าน Microsoft Store เพื่อให้ติดตั้งได้ในคลิกเดียวโดยไม่ติดหน้าต่างเตือนความปลอดภัย',
                'Alongside our standalone offline installer, we are preparing a Microsoft Store listing for one-click installs with zero Windows security prompts.'
              )}
            </p>
          </section>
        </div>
      </div>
    </div>
  );
};
