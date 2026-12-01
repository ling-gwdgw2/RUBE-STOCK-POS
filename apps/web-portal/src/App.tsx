import React, { useEffect, useState } from 'react';
import {
  PortalFooter,
  PortalHeader,
  type PortalRoute,
} from './components/PortalHeaderFooter.tsx';
import { PortalI18nProvider, usePortalI18n } from './i18n/portal-i18n.tsx';
import { DocsPage } from './pages/DocsPage.tsx';
import { DownloadPage } from './pages/DownloadPage.tsx';
import { HomePage } from './pages/HomePage.tsx';
import { OwnerPwaPage } from './pages/OwnerPwaPage.tsx';

function normalizeRoutePath(pathname: string): PortalRoute {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/docs' || clean.startsWith('/docs/')) return '/docs';
  if (clean === '/download' || clean.startsWith('/download/')) return '/download';
  if (clean === '/owner' || clean.startsWith('/owner/')) return '/owner';
  return '/';
}

const PortalRouterShell: React.FC = () => {
  const { pick } = usePortalI18n();
  const [route, setRoute] = useState<PortalRoute>(() =>
    typeof window !== 'undefined' ? normalizeRoutePath(window.location.pathname) : '/'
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
        'RUBE-STOCK-POS — ລະບົບ POS & ສາງສິນຄ້າອອບໄລນ໌ 100% ໃຊ້ງານຟຣີ',
        'RUBE-STOCK-POS — ระบบ POS และคลังสินค้าออฟไลน์ 100% ใช้งานฟรี',
        'RUBE-STOCK-POS — 100% Offline Local-First POS & Inventory (Free)'
      ),
      '/docs': pick(
        'ຄູ່ມື & ຄວາມປອດໄພ | RUBE-STOCK-POS',
        'คู่มือและความปลอดภัย | RUBE-STOCK-POS',
        'Docs & Security | RUBE-STOCK-POS'
      ),
      '/download': pick(
        'ດາວໂຫຼດຟຣີ | RUBE-STOCK-POS',
        'ดาวน์โหลดฟรี | RUBE-STOCK-POS',
        'Free Download | RUBE-STOCK-POS'
      ),
      '/owner': pick(
        'Owner Companion PWA | RUBE-STOCK-POS',
        'Owner Companion PWA | RUBE-STOCK-POS',
        'Owner Companion PWA | RUBE-STOCK-POS'
      ),
    };
    document.title = titles[route];
  }, [route, pick]);

  const navigate = (nextRoute: PortalRoute) => {
    if (window.location.pathname !== nextRoute) {
      window.history.pushState({}, '', nextRoute);
    }
    setRoute(nextRoute);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div className="min-h-screen flex flex-col bg-canvas text-ink">
      <PortalHeader currentRoute={route} onNavigate={navigate} />
      <main id="main-content" className="flex-1">
        {route === '/' && <HomePage onNavigate={navigate} />}
        {route === '/docs' && <DocsPage onNavigate={navigate} />}
        {route === '/download' && <DownloadPage />}
        {route === '/owner' && <OwnerPwaPage />}
      </main>
      <PortalFooter onNavigate={navigate} />
    </div>
  );
};

export const App: React.FC = () => (
  <PortalI18nProvider>
    <PortalRouterShell />
  </PortalI18nProvider>
);

export default App;
