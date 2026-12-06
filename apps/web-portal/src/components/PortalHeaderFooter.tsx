import React, { useEffect, useId, useRef, useState } from 'react';
import { Check, Copy, Download, Mail, Menu, Smartphone, X } from 'lucide-react';
import { usePortalI18n, type PortalLocale } from '../i18n/portal-i18n.tsx';
import { CONTACT_EMAIL, copyTextToClipboard } from '../lib/portal-config.ts';
import { BUTTON_BASE, BUTTON_VARIANTS } from './ui.tsx';

export type PortalRoute = '/' | '/docs' | '/download' | '/owner';

interface PortalHeaderProps {
  currentRoute: PortalRoute;
  onNavigate: (route: PortalRoute, hash?: string) => void;
}

/**
 * Canonical 4-color RUBE brand mark.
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

export const LOCALE_OPTIONS: ReadonlyArray<{ code: PortalLocale; label: string }> = [
  { code: 'lo', label: 'ລາວ' },
  { code: 'th', label: 'ไทย' },
  { code: 'en', label: 'EN' },
];

export const PortalHeader: React.FC<PortalHeaderProps> = ({ currentRoute, onNavigate }) => {
  const { locale, setLocale, pick } = usePortalI18n();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const mobileMenuId = useId();
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);

  const navItems: Array<{ route: PortalRoute; label: string }> = [
    { route: '/', label: pick('ໜ້າຫຼັກ', 'หน้าแรก', 'Home') },
    { route: '/docs', label: pick('ຄູ່ມື & ຄວາມປອດໄພ', 'คู่มือการใช้งาน', 'Setup Guide') },
    { route: '/download', label: pick('ດາວໂຫຼດຟຣີ', 'ดาวน์โหลดฟรี', 'Download Free') },
  ];

  // Close mobile menu on Escape and restore keyboard focus to toggle button
  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileMenuOpen(false);
        menuButtonRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileMenuOpen]);

  const handleLinkClick = (e: React.MouseEvent<HTMLAnchorElement>, route: PortalRoute) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    setMobileMenuOpen(false);
    onNavigate(route);
  };

  return (
    <>
      {mobileMenuOpen && (
        <div
          aria-hidden="true"
          onClick={() => setMobileMenuOpen(false)}
          className="md:hidden fixed inset-0 z-20 bg-slate-950/40 backdrop-blur-[1px]"
        />
      )}
      <header className="sticky top-0 z-30 min-h-16 border-b border-hairline/90 bg-canvas/95 backdrop-blur-md">
      <div className="mx-auto flex min-h-16 max-w-[1280px] items-center justify-between gap-4 px-4 sm:px-6 py-2">
        <a
          href="/"
          onClick={(e) => handleLinkClick(e, '/')}
          className="inline-flex items-center gap-2.5 rounded-lg py-1 transition-opacity hover:opacity-90"
        >
          <RubeFourColorMark size={30} />
          <span className="font-google-display text-[17px] font-semibold tracking-[-0.01em] text-ink">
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
                className={`inline-flex min-h-10 items-center rounded-lg px-3.5 py-2 font-google-display text-sm font-medium transition-colors duration-150 ${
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

        {/* Right Controls: Language Switcher + Owner Mobile CTA */}
        <div className="hidden md:flex items-center gap-3">
          <div
            role="group"
            aria-label={pick('ເລືອກພາສາ', 'เลือกภาษา', 'Language')}
            className="inline-flex items-center rounded-full border border-hairline bg-surface-1 p-0.5"
          >
            {LOCALE_OPTIONS.map((opt) => {
              const active = locale === opt.code;
              return (
                <button
                  key={opt.code}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setLocale(opt.code)}
                  className={`min-h-8 rounded-full px-3 py-1 font-google-display text-xs font-medium transition-all duration-150 ${
                    active
                      ? 'bg-canvas text-primary-dark shadow-xs'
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
            className={`${BUTTON_BASE} min-h-10 px-4 py-2 text-xs ${
              currentRoute === '/owner'
                ? 'bg-primary-dark text-white shadow-xs'
                : BUTTON_VARIANTS.primary
            }`}
          >
            <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{pick('ເບິ່ງຍອດຜ່ານມືຖື', 'ดูยอดผ่านมือถือ', 'Owner Mobile')}</span>
          </a>
        </div>

        {/* Mobile Hamburger */}
        <button
          ref={menuButtonRef}
          type="button"
          aria-expanded={mobileMenuOpen}
          aria-controls={mobileMenuId}
          aria-label={
            mobileMenuOpen
              ? pick('ປິດເມນູ', 'ปิดเมนู', 'Close menu')
              : pick('ເປີດເມນູ', 'เปิดเมนู', 'Open menu')
          }
          onClick={() => setMobileMenuOpen((v) => !v)}
          className="md:hidden inline-flex min-h-11 min-w-11 items-center justify-center rounded-full text-ink transition-colors hover:bg-surface-1 active:scale-[0.96]"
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
        <div
          id={mobileMenuId}
          className="md:hidden relative z-30 border-b border-hairline bg-canvas px-4 py-4 space-y-3 shadow-xl"
        >
          <nav
            aria-label={pick('ເມນູມືຖື', 'เมนูมือถือ', 'Mobile')}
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
                  className={`flex min-h-11 items-center rounded-lg px-3.5 py-2 text-sm font-medium transition-colors ${
                    active
                      ? 'bg-primary-soft text-primary-dark'
                      : 'text-ink-soft hover:bg-surface-1 hover:text-ink'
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
              className={`${BUTTON_BASE} ${BUTTON_VARIANTS.primary} mt-2 min-h-11 px-4 py-2.5 text-sm`}
            >
              <Smartphone className="h-4 w-4" aria-hidden="true" />
              <span>{pick('ເປີດແອັບເບິ່ງຍອດເຈົ້າຂອງຮ້ານ', 'เปิดแอปดูยอดขายเจ้าของร้าน', 'Open Owner Mobile App')}</span>
            </a>
          </nav>

          <div className="pt-3 border-t border-hairline flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-ink-muted">
              {pick('ພາສາ', 'ภาษา', 'Language')}
            </span>
            <div
              role="group"
              aria-label={pick('ເລືອກພາສາ', 'เลือกภาษา', 'Language')}
              className="inline-flex rounded-full border border-hairline bg-surface-1 p-0.5"
            >
              {LOCALE_OPTIONS.map((opt) => (
                <button
                  key={opt.code}
                  type="button"
                  aria-pressed={locale === opt.code}
                  onClick={() => setLocale(opt.code)}
                  className={`min-h-9 rounded-full px-3.5 py-1 text-xs font-medium transition-colors ${
                    locale === opt.code
                      ? 'bg-canvas text-primary-dark shadow-xs'
                      : 'text-ink-muted hover:text-ink'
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
    </>
  );
};

export const PortalFooter: React.FC<{ onNavigate: (route: PortalRoute, hash?: string) => void }> = ({
  onNavigate,
}) => {
  const { pick } = usePortalI18n();
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');

  const handleCopyEmail = async () => {
    const ok = await copyTextToClipboard(CONTACT_EMAIL);
    setCopyState(ok ? 'copied' : 'failed');
    setTimeout(() => setCopyState('idle'), 2400);
  };

  const navClick = (e: React.MouseEvent<HTMLAnchorElement>, route: PortalRoute) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onNavigate(route);
  };

  return (
    <footer className="border-t border-hairline bg-surface-1 text-ink-muted">
      <div className="mx-auto max-w-[1280px] px-4 sm:px-6 py-12 lg:py-14">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-10">
          <div className="space-y-3">
            <div className="inline-flex items-center gap-2.5">
              <RubeFourColorMark size={26} />
              <span className="font-google-display text-base font-semibold text-ink">
                RUBE POS v3.3.0
              </span>
            </div>
            <p className="text-sm leading-relaxed text-ink-muted">
              {pick(
                'ໂປຣແກຣມຂາຍໜ້າຮ້ານ ແລະ ຄຸມສະຕັອກ ທີ່ຂາຍໄດ້ຕະຫຼອດເຖິງບໍ່ມີອິນເຕີເນັດ ໃຊ້ງານຟຣີ ພ້ອມເຊື່ອມຕໍ່ເບິ່ງຍອດຜ່ານມືຖືໄດ້ເມື່ອຕ້ອງການ',
                'โปรแกรมขายหน้าร้านและคุมสต็อกที่ทำงานได้แม้ไม่มีเน็ต ใช้งานฟรีไม่มีรายเดือน พร้อมเชื่อมต่อดูยอดขายผ่านมือถือได้เมื่อต้องการ',
                'Fast offline POS and inventory software for Windows — free forever, with optional read-only mobile sales tracking for owners.'
              )}
            </p>
          </div>

          <div className="space-y-3">
            <h2 className="font-google-display text-sm font-semibold text-ink">
              {pick('ລິ້ງດ່ວນ', 'ลิงก์ด่วน', 'Quick Links')}
            </h2>
            <ul className="space-y-2.5 text-sm">
              <li>
                <a
                  href="/"
                  onClick={(e) => navClick(e, '/')}
                  className="inline-flex items-center rounded py-0.5 text-ink-soft transition-colors hover:text-primary-dark"
                >
                  {pick('ໜ້າຫຼັກ & ຈຸດເດັ່ນ', 'หน้าแรกและจุดเด่น', 'Overview & Features')}
                </a>
              </li>
              <li>
                <a
                  href="/docs"
                  onClick={(e) => navClick(e, '/docs')}
                  className="inline-flex items-center rounded py-0.5 text-ink-soft transition-colors hover:text-primary-dark"
                >
                  {pick('ຄູ່ມືການຕິດຕັ້ງ & ຄວາມປອດໄພ', 'คู่มือการติดตั้งและความปลอดภัย', 'Setup & Security Guide')}
                </a>
              </li>
              <li>
                <a
                  href="/download"
                  onClick={(e) => navClick(e, '/download')}
                  className="inline-flex items-center gap-1.5 rounded py-0.5 text-ink-soft transition-colors hover:text-primary-dark"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{pick('ດາວໂຫຼດຟຣີສຳລັບ Windows', 'ดาวน์โหลดฟรีสำหรับ Windows', 'Free Windows Download')}</span>
                </a>
              </li>
              <li>
                <a
                  href="/owner"
                  onClick={(e) => navClick(e, '/owner')}
                  className="inline-flex items-center gap-1.5 rounded py-0.5 text-ink-soft transition-colors hover:text-primary-dark"
                >
                  <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{pick('ແອັບເບິ່ງຍອດເຈົ້າຂອງຮ້ານ', 'แอปดูยอดขายเจ้าของร้าน', 'Owner Mobile Dashboard')}</span>
                </a>
              </li>
            </ul>
          </div>

          <div className="space-y-3">
            <h2 className="font-google-display text-sm font-semibold text-ink">
              {pick('ຕິດຕໍ່ພວກເຮົາ (ອີເມວ)', 'ติดต่อสอบถาม (อีเมล)', 'Contact (Email)')}
            </h2>
            <p className="text-sm leading-relaxed text-ink-muted">
              {pick(
                'ສອບຖາມການຕິດຕັ້ງ, ແຈ້ງບັນຫາ ຫຼື ຂໍຄຳແນະນຳການຕັ້ງຄ່າເຄື່ອງພິມໄດ້ທາງອີເມວ:',
                'สอบถามการติดตั้ง แจ้งปัญหา หรือขอคำแนะนำการตั้งค่าอุปกรณ์หน้าร้านได้ทางอีเมล:',
                'Reach out via email for installation help, printer setup questions, or bug reports:'
              )}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={`mailto:${CONTACT_EMAIL}`}
                className={`${BUTTON_BASE} ${BUTTON_VARIANTS.secondaryPrimaryText} min-h-10 px-4 py-2 text-xs`}
              >
                <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{CONTACT_EMAIL}</span>
              </a>
              <button
                type="button"
                onClick={() => void handleCopyEmail()}
                className={`${BUTTON_BASE} ${BUTTON_VARIANTS.secondary} min-h-10 px-3.5 py-2 text-xs`}
              >
                {copyState === 'copied' ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-success-ink" aria-hidden="true" />
                    <span className="text-success-ink">{pick('ສຳເນົາແລ້ວ', 'คัดลอกแล้ว', 'Copied')}</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      {copyState === 'failed'
                        ? pick('ກົດຄັດລອກອີກຄັ້ງ', 'ลองคัดลอกอีกครั้ง', 'Try again')
                        : pick('ສຳເນົາອີເມວ', 'คัดลอกอีเมล', 'Copy Email')}
                    </span>
                  </>
                )}
              </button>
              <span className="sr-only" aria-live="polite">
                {copyState === 'copied'
                  ? pick('ສຳເນົາອີເມວແລ້ວ', 'คัดลอกอีเมลแล้ว', 'Email copied to clipboard')
                  : ''}
              </span>
            </div>
          </div>
        </div>

        <div className="mt-10 pt-6 border-t border-hairline flex flex-wrap items-center justify-between gap-3 text-xs text-ink-muted">
          <span>
            © {new Date().getFullYear()} RUBE POS ·{' '}
            {pick('ຂໍ້ມູນຢູ່ໃນເຄື່ອງຮ້ານທ່ານ ປອດໄພ 100%', 'ข้อมูลอยู่ในเครื่องร้านคุณ ปลอดภัย 100%', 'Your Store Data Stays on Your Device')}
          </span>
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
