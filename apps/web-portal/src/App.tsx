import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import {
  PortalFooter,
  PortalHeader,
  type PortalRoute,
} from './components/PortalHeaderFooter.tsx';
import { PageLoadingSkeleton } from './components/ui.tsx';
import { PortalI18nProvider, usePortalI18n } from './i18n/portal-i18n.tsx';
import { isRunningStandalonePwa } from './lib/portal-config.ts';
import { HomePage } from './pages/HomePage.tsx';

// Code-split secondary routes so the landing page never downloads Firebase SDK (~600 KB saved)
const DocsPage = lazy(() =>
  import('./pages/DocsPage.tsx').then((m) => ({ default: m.DocsPage }))
);
const DownloadPage = lazy(() =>
  import('./pages/DownloadPage.tsx').then((m) => ({ default: m.DownloadPage }))
);
const OwnerPwaPage = lazy(() =>
  import('./pages/OwnerPwaPage.tsx').then((m) => ({ default: m.OwnerPwaPage }))
);

function normalizeRoutePath(pathname: string): PortalRoute {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/docs' || clean.startsWith('/docs/')) return '/docs';
  if (clean === '/download' || clean.startsWith('/download/')) return '/download';
  if (clean === '/owner' || clean.startsWith('/owner/')) return '/owner';
  return '/';
}

const PortalRouterShell: React.FC = () => {
  const { pick } = usePortalI18n();
  const mainRef = useRef<HTMLElement | null>(null);
  const [route, setRoute] = useState<PortalRoute>(() =>
    typeof window !== 'undefined' ? normalizeRoutePath(window.location.pathname) : '/'
  );

  // Hide marketing header/footer when store owners launch /owner as an installed mobile PWA
  const isStandaloneOwnerApp = useMemo(
    () => route === '/owner' && isRunningStandalonePwa(),
    [route]
  );

  useEffect(() => {
    const onPopState = () => {
      setRoute(normalizeRoutePath(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    const titles: Record<PortalRoute, string> = {
      '/': pick(
        'RUBE POS — ໂປຣແກຣມຂາຍໜ້າຮ້ານ & ສາງສິນຄ້າຟຣີ ຂາຍໄດ້ແມ້ເນັດດັບ',
        'RUBE POS — โปรแกรมขายหน้าร้านและคลังสินค้าฟรี ขายได้แม้เน็ตดับ',
        'RUBE POS — Free Offline POS & Inventory for Windows'
      ),
      '/docs': pick(
        'ຄູ່ມືການຕິດຕັ້ງ & ຄວາມປອດໄພ | RUBE POS',
        'คู่มือการติดตั้งและความปลอดภัย | RUBE POS',
        'Setup & Security Guide | RUBE POS'
      ),
      '/download': pick(
        'ດາວໂຫຼດຟຣີສຳລັບ Windows | RUBE POS',
        'ดาวน์โหลดฟรีสำหรับ Windows | RUBE POS',
        'Free Windows Download | RUBE POS'
      ),
      '/owner': pick(
        'ແດຊບອດເຈົ້າຂອງຮ້ານ | RUBE POS',
        'แดชบอร์ดเจ้าของร้าน | RUBE POS',
        'Owner Dashboard | RUBE POS'
      ),
    };
    document.title = titles[route];
  }, [route, pick]);

  const navigate = (nextRoute: PortalRoute, hash?: string) => {
    const targetUrl = hash ? `${nextRoute}#${hash}` : nextRoute;
    if (`${window.location.pathname}${window.location.hash}` !== targetUrl) {
      window.history.pushState({}, '', targetUrl);
    }
    setRoute(nextRoute);

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (hash) {
      // Wait briefly for lazy page / section to render before scrolling to anchor
      window.setTimeout(() => {
        const el = document.getElementById(hash);
        if (el) {
          el.scrollIntoView({ behavior: prefersReduced ? 'auto' : 'smooth', block: 'start' });
        }
      }, 120);
    } else {
      window.scrollTo({ top: 0, behavior: prefersReduced ? 'auto' : 'smooth' });
      requestAnimationFrame(() => {
        mainRef.current?.focus({ preventScroll: true });
      });
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-canvas text-ink">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-full focus:bg-primary focus:px-4 focus:py-2.5 focus:text-sm focus:font-medium focus:text-white focus:shadow-lg"
      >
        {pick('ຂ້າມໄປເນື້ອຫາຫຼັກ', 'ข้ามไปยังเนื้อหาหลัก', 'Skip to main content')}
      </a>

      {!isStandaloneOwnerApp && <PortalHeader currentRoute={route} onNavigate={navigate} />}

      <main
        id="main-content"
        ref={mainRef}
        tabIndex={-1}
        className="flex-1 focus:outline-none"
      >
        <Suspense fallback={<PageLoadingSkeleton />}>
          {route === '/' && <HomePage onNavigate={navigate} />}
          {route === '/docs' && <DocsPage onNavigate={navigate} />}
          {route === '/download' && <DownloadPage />}
          {route === '/owner' && <OwnerPwaPage isStandaloneShell={isStandaloneOwnerApp} />}
        </Suspense>
      </main>

      {!isStandaloneOwnerApp && <PortalFooter onNavigate={navigate} />}
    </div>
  );
};

export const App: React.FC = () => (
  <PortalI18nProvider>
    <PortalRouterShell />
  </PortalI18nProvider>
);

export default App;
