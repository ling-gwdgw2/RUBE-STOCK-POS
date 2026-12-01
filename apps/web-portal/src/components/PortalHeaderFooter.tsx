import React, { useState } from 'react';
import { Check, Copy, Download, Mail, Menu, Smartphone, X } from 'lucide-react';
import { usePortalI18n, type PortalLocale } from '../i18n/portal-i18n.tsx';
import { CONTACT_EMAIL } from '../lib/firebase-client.ts';

export type PortalRoute = '/' | '/docs' | '/download' | '/owner';

interface PortalHeaderProps {
  currentRoute: PortalRoute;
  onNavigate: (route: PortalRoute) => void;
}

/**
 * Canonical 4-color RUBE brand mark — held in reserve per google.design.md
 * (appears cleanly as the brand mark while all interactive UI uses singular Google Blue #1a73e8).
 */
export const RubeFourColorMark: React.FC<{ size?: number }> = ({ size = 28 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 32 32"
    aria-hidden="true"
    className="shrink-0"
  >
    <rect width="32" height="32" rx="7" fill="#1a73e8" />
    <path
      d="M10 8h8.2c2.8 0 4.8 1.7 4.8 4.4 0 2-1.1 3.5-2.9 4.1L23.4 23h-3.4l-2.9-5.9H13.2V23H10V8zm3.2 2.8v3.7h4.6c1.2 0 2-.7 2-1.85s-.8-1.85-2-1.85h-4.6z"
      fill="#ffffff"
    />
    <rect x="4" y="27.5" width="6" height="2" rx="1" fill="#4285f4" />
    <rect x="10" y="27.5" width="6" height="2" rx="1" fill="#ea4335" />
    <rect x="16" y="27.5" width="6" height="2" rx="1" fill="#fbbc04" />
    <rect x="22" y="27.5" width="6" height="2" rx="1" fill="#34a853" />
  </svg>
);

const LOCALE_OPTIONS: ReadonlyArray<{ code: PortalLocale; label: string }> = [
  { code: 'lo', label: 'ລາວ' },
  { code: 'th', label: 'ไทย' },
  { code: 'en', label: 'EN' },
];

export const PortalHeader: React.FC<PortalHeaderProps> = ({ currentRoute, onNavigate }) => {
  const { locale, setLocale, pick } = usePortalI18n();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const navItems: Array<{ route: PortalRoute; label: string }> = [
    { route: '/', label: pick('ໜ້າຫຼັກ', 'หน้าแรก', 'Home') },
    { route: '/docs', label: pick('ຄູ່ມື & ຄວາມປອດໄພ', 'คู่มือและความปลอดภัย', 'Docs & Security') },
    { route: '/download', label: pick('ດາວໂຫຼດຟຣີ', 'ดาวน์โหลดฟรี', 'Download Free') },
  ];

  const handleLinkClick = (e: React.MouseEvent<HTMLAnchorElement>, route: PortalRoute) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    setMobileMenuOpen(false);
    onNavigate(route);
  };

  return (
    <header className="sticky top-0 z-30 h-16 border-b border-hairline bg-canvas/95 backdrop-blur-sm">
      <div className="mx-auto flex h-full max-w-[1280px] items-center justify-between gap-4 px-4 sm:px-6">
        <a
          href="/"
          onClick={(e) => handleLinkClick(e, '/')}
          className="inline-flex items-center gap-2.5 rounded-[4px] py-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        >
          <RubeFourColorMark size={30} />
          <span className="font-google-display text-[17px] font-medium tracking-[-0.25px] text-ink">
            RUBE POS
          </span>
        </a>

        {/* Desktop Nav */}
        <nav
          aria-label={pick('ເມນູຫຼັກ', 'เมนูหลัก', 'Primary')}
          className="hidden md:flex items-center gap-1"
        >
          {navItems.map((item) => {
            const active = currentRoute === item.route;
            return (
              <a
                key={item.route}
                href={item.route}
                aria-current={active ? 'page' : undefined}
                onClick={(e) => handleLinkClick(e, item.route)}
                className={`inline-flex h-11 items-center rounded-[4px] px-3.5 font-google-display text-sm font-medium tracking-[0.2px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                  active
                    ? 'bg-primary-soft text-primary-dark'
                    : 'text-ink-soft hover:bg-surface-1 hover:text-ink'
                }`}
              >
                {item.label}
              </a>
            );
          })}
        </nav>

        {/* Right Controls: Language Switcher + Owner PWA CTA */}
        <div className="hidden md:flex items-center gap-3">
          <div
            role="group"
            aria-label={pick('ເລືອກພາສາ', 'เลือกภาษา', 'Language')}
            className="inline-flex h-9 items-center rounded-[48px] border border-hairline bg-surface-1 p-0.5"
          >
            {LOCALE_OPTIONS.map((opt) => {
              const active = locale === opt.code;
              return (
                <button
                  key={opt.code}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setLocale(opt.code)}
                  className={`h-8 rounded-[48px] px-3 font-google-display text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                    active
                      ? 'bg-canvas text-primary shadow-xs'
                      : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <a
            href="/owner"
            aria-current={currentRoute === '/owner' ? 'page' : undefined}
            onClick={(e) => handleLinkClick(e, '/owner')}
            className={`inline-flex h-10 items-center gap-2 rounded-[48px] px-4 font-google-display text-xs font-medium tracking-[0.25px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
              currentRoute === '/owner'
                ? 'bg-primary-dark text-white'
                : 'bg-primary text-white hover:bg-primary-hover'
            }`}
          >
            <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{pick('Owner PWA', 'Owner PWA', 'Owner PWA')}</span>
          </a>
        </div>

        {/* Mobile Hamburger */}
        <button
          type="button"
          aria-expanded={mobileMenuOpen}
          aria-label={
            mobileMenuOpen
              ? pick('ປິດເມນູ', 'ปิดเมนู', 'Close menu')
              : pick('ເປີດເມນູ', 'เปิดเมนู', 'Open menu')
          }
          onClick={() => setMobileMenuOpen((v) => !v)}
          className="md:hidden inline-flex h-11 w-11 items-center justify-center rounded-full text-ink hover:bg-surface-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        >
          {mobileMenuOpen ? (
            <X className="h-5 w-5" aria-hidden="true" />
          ) : (
            <Menu className="h-5 w-5" aria-hidden="true" />
          )}
        </button>
      </div>

      {/* Mobile Dropdown Navigation */}
      {mobileMenuOpen && (
        <div className="md:hidden border-b border-hairline bg-canvas px-4 py-4 space-y-3 shadow-md">
          <nav
            aria-label={pick('ເມນູມືຖື', 'เมนูมือถือ', 'Mobile navigation')}
            className="flex flex-col gap-1"
          >
            {navItems.map((item) => {
              const active = currentRoute === item.route;
              return (
                <a
                  key={item.route}
                  href={item.route}
                  aria-current={active ? 'page' : undefined}
                  onClick={(e) => handleLinkClick(e, item.route)}
                  className={`flex h-11 items-center rounded-[4px] px-3 text-sm font-medium ${
                    active ? 'bg-primary-soft text-primary-dark' : 'text-ink-soft hover:bg-surface-1'
                  }`}
                >
                  {item.label}
                </a>
              );
            })}
            <a
              href="/owner"
              aria-current={currentRoute === '/owner' ? 'page' : undefined}
              onClick={(e) => handleLinkClick(e, '/owner')}
              className="mt-1 inline-flex h-11 items-center justify-center gap-2 rounded-[48px] bg-primary px-4 font-google-display text-sm font-medium text-white"
            >
              <Smartphone className="h-4 w-4" aria-hidden="true" />
              <span>{pick('ເປີດ Owner Companion PWA', 'เปิด Owner Companion PWA', 'Open Owner Companion PWA')}</span>
            </a>
          </nav>

          <div className="pt-2 border-t border-hairline flex items-center justify-between gap-2">
            <span className="text-xs text-ink-muted">
              {pick('ພາສາ', 'ภาษา', 'Language')}
            </span>
            <div className="inline-flex rounded-[48px] border border-hairline bg-surface-1 p-0.5">
              {LOCALE_OPTIONS.map((opt) => (
                <button
                  key={opt.code}
                  type="button"
                  aria-pressed={locale === opt.code}
                  onClick={() => setLocale(opt.code)}
                  className={`h-8 rounded-[48px] px-3 text-xs font-medium ${
                    locale === opt.code ? 'bg-canvas text-primary' : 'text-ink-muted'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </header>
  );
};

export const PortalFooter: React.FC<{ onNavigate: (route: PortalRoute) => void }> = ({
  onNavigate,
}) => {
  const { pick } = usePortalI18n();
  const [copiedEmail, setCopiedEmail] = useState(false);

  const handleCopyEmail = async () => {
    try {
      await navigator.clipboard.writeText(CONTACT_EMAIL);
      setCopiedEmail(true);
      setTimeout(() => setCopiedEmail(false), 2200);
    } catch {
      // fallback: mailto link still works
    }
  };

  const navClick = (e: React.MouseEvent<HTMLAnchorElement>, route: PortalRoute) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onNavigate(route);
  };

  return (
    <footer className="border-t border-hairline bg-surface-1 text-ink-muted">
      <div className="mx-auto max-w-[1280px] px-4 sm:px-6 py-12">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
          <div className="space-y-3">
            <div className="inline-flex items-center gap-2.5">
              <RubeFourColorMark size={26} />
              <span className="font-google-display text-base font-medium text-ink">
                RUBE-STOCK-POS v3.1.1
              </span>
            </div>
            <p className="text-sm leading-relaxed text-ink-muted">
              {pick(
                'ລະບົບ POS & ສາງສິນຄ້າ Local-First (SQLite WAL) ອອບໄລນ໌ 100% ໃຊ້ງານຟຣີ ພ້ອມ Owner Companion PWA ແບບ Opt-In ປອດໄພ',
                'ระบบ POS และคลังสินค้า Local-First (SQLite WAL) ออฟไลน์ 100% ใช้งานฟรี พร้อม Owner Companion PWA แบบ Opt-In ปลอดภัย',
                'Local-First SQLite WAL POS & Inventory system — 100% offline, free to use, with opt-in Read-Only Owner Companion PWA.'
              )}
            </p>
          </div>

          <div className="space-y-2.5">
            <div className="font-google-display text-sm font-medium text-ink">
              {pick('ລິ້ງດ່ວນ', 'ลิงก์ด่วน', 'Quick Links')}
            </div>
            <ul className="space-y-2 text-sm">
              <li>
                <a href="/" onClick={(e) => navClick(e, '/')} className="hover:text-primary">
                  {pick('ໜ້າຫຼັກ & ຈຸດເດັ່ນ', 'หน้าแรกและจุดเด่น', 'Overview & Features')}
                </a>
              </li>
              <li>
                <a href="/docs" onClick={(e) => navClick(e, '/docs')} className="hover:text-primary">
                  {pick('ຄູ່ມືການຕິດຕັ້ງ & ຄວາມປອດໄພ', 'คู่มือการติดตั้งและความปลอดภัย', 'Setup & Security Docs')}
                </a>
              </li>
              <li>
                <a href="/download" onClick={(e) => navClick(e, '/download')} className="inline-flex items-center gap-1.5 hover:text-primary">
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{pick('ດາວໂຫຼດ Windows Setup.exe (ຟຣີ)', 'ดาวน์โหลด Windows Setup.exe (ฟรี)', 'Download Windows Setup.exe (Free)')}</span>
                </a>
              </li>
              <li>
                <a href="/owner" onClick={(e) => navClick(e, '/owner')} className="inline-flex items-center gap-1.5 hover:text-primary">
                  <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{pick('Owner Companion PWA', 'Owner Companion PWA', 'Owner Companion PWA')}</span>
                </a>
              </li>
            </ul>
          </div>

          <div className="space-y-3">
            <div className="font-google-display text-sm font-medium text-ink">
              {pick('ຕິດຕໍ່ພວກເຮົາ (ອີເມວ)', 'ติดต่อสอบถาม (อีเมล)', 'Contact (Email)')}
            </div>
            <p className="text-sm text-ink-muted">
              {pick(
                'ສອບຖາມການຕິດຕັ້ງ, ແຈ້ງບັນຫາ ຫຼື ຂໍຄຳແນະນຳການຕັ້ງຄ່າເຄື່ອງພິມໄດ້ທາງອີເມວ:',
                'สอบถามการติดตั้ง แจ้งปัญหา หรือขอคำแนะนำการตั้งค่าอุปกรณ์หน้าร้านได้ทางอีเมล:',
                'Reach out via email for installation help, printer setup questions, or bug reports:'
              )}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={`mailto:${CONTACT_EMAIL}`}
                className="inline-flex h-10 items-center gap-2 rounded-[48px] border border-hairline bg-canvas px-4 font-google-display text-xs font-medium text-primary hover:border-primary"
              >
                <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{CONTACT_EMAIL}</span>
              </a>
              <button
                type="button"
                onClick={() => void handleCopyEmail()}
                className="inline-flex h-10 items-center gap-1.5 rounded-[48px] border border-hairline bg-canvas px-3.5 text-xs font-medium text-ink-soft hover:border-primary hover:text-primary"
              >
                {copiedEmail ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" />
                    <span>{pick('ສຳເນົາແລ້ວ', 'คัดลอกแล้ว', 'Copied')}</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{pick('ສຳເນົາອີເມວ', 'คัดลอกอีเมล', 'Copy Email')}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>

        <div className="mt-10 pt-6 border-t border-hairline flex flex-wrap items-center justify-between gap-3 text-xs text-ink-muted">
          <span>© {new Date().getFullYear()} RUBE-STOCK-POS · Air-Gapped Safe By Default</span>
          <span>
            {pick(
              'ຮອງຮັບ ລາວ (LAK ₭) · ໄທ (THB ฿) · English',
              'รองรับ ลาว (LAK ₭) · ไทย (THB ฿) · English',
              'Supports Lao (LAK ₭) · Thai (THB ฿) · English'
            )}
          </span>
        </div>
      </div>
    </footer>
  );
};
