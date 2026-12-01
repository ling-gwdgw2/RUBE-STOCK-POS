import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';

export type PortalLocale = 'lo' | 'th' | 'en';

export interface PortalI18nContextValue {
  locale: PortalLocale;
  setLocale: (loc: PortalLocale) => void;
  pick: (loText: string, thText: string, enText: string) => string;
  formatMoneySatang: (minorSatang: number, currencyCode?: string) => string;
  formatDateTime: (iso: string | null | undefined) => string;
}

const STORAGE_KEY = 'rube_portal_locale_v1';

function detectInitialLocale(): PortalLocale {
  if (typeof window === 'undefined') return 'lo';
  try {
    const params = new URLSearchParams(window.location.search);
    const qLang = params.get('lang');
    if (qLang === 'lo' || qLang === 'th' || qLang === 'en') return qLang;
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'lo' || saved === 'th' || saved === 'en') return saved;
  } catch {
    // ignore storage errors
  }
  return 'lo';
}

/**
 * Pure integer fixed-point Satang formatter (zero `parseFloat`, zero floating-point drift).
 */
export function formatSatangInteger(minorSatang: number, currencyCode = 'LAK'): string {
  const safeInt = Number.isSafeInteger(minorSatang)
    ? minorSatang
    : Math.round(Number(minorSatang) || 0);
  const sign = safeInt < 0 ? '-' : '';
  const abs = Math.abs(safeInt);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  const wholeFormatted = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const code = (currencyCode || 'LAK').toUpperCase();
  if (code === 'LAK') {
    return `${sign}${wholeFormatted} ₭`;
  }
  const fracStr = String(frac).padStart(2, '0');
  if (code === 'THB') {
    return `${sign}฿${wholeFormatted}.${fracStr}`;
  }
  return `${sign}${wholeFormatted}.${fracStr} ${code}`;
}

export function formatIsoDateTimeForLocale(
  iso: string | null | undefined,
  locale: PortalLocale
): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const intlLocale = locale === 'lo' ? 'lo-LA' : locale === 'th' ? 'th-TH' : 'en-US';
  try {
    return new Intl.DateTimeFormat(intlLocale, {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(d);
  } catch {
    return d.toISOString().slice(0, 16).replace('T', ' ');
  }
}

const PortalI18nContext = createContext<PortalI18nContextValue>({
  locale: 'lo',
  setLocale: () => {},
  pick: (lo) => lo,
  formatMoneySatang: (s, c) => formatSatangInteger(s, c),
  formatDateTime: (iso) => iso ?? '—',
});

export const PortalI18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [locale, setLocaleState] = useState<PortalLocale>(detectInitialLocale);

  const setLocale = (next: PortalLocale) => {
    setLocaleState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale;
    }
  }, [locale]);

  const value = useMemo<PortalI18nContextValue>(
    () => ({
      locale,
      setLocale,
      pick: (loText, thText, enText) => {
        if (locale === 'th') return thText;
        if (locale === 'en') return enText;
        return loText;
      },
      formatMoneySatang: (minorSatang, currencyCode = 'LAK') =>
        formatSatangInteger(minorSatang, currencyCode),
      formatDateTime: (iso) => formatIsoDateTimeForLocale(iso, locale),
    }),
    [locale]
  );

  return <PortalI18nContext.Provider value={value}>{children}</PortalI18nContext.Provider>;
};

export function usePortalI18n(): PortalI18nContextValue {
  return useContext(PortalI18nContext);
}
