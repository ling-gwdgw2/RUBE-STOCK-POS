import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';

export interface OfflineFontEntry {
  distPrefix: string;
  pkgSubpath: string;
}

export const OFFLINE_FONT_ASSETS: Readonly<Record<string, OfflineFontEntry>> = {
  '/fonts/noto-sans-lao-400.woff2': {
    distPrefix: 'noto-sans-lao-lao-400-normal',
    pkgSubpath: 'noto-sans-lao/files/noto-sans-lao-lao-400-normal.woff2',
  },
  '/fonts/noto-sans-lao-700.woff2': {
    distPrefix: 'noto-sans-lao-lao-700-normal',
    pkgSubpath: 'noto-sans-lao/files/noto-sans-lao-lao-700-normal.woff2',
  },
  '/fonts/archivo-black-400.woff2': {
    distPrefix: 'archivo-black-latin-400-normal',
    pkgSubpath: 'archivo-black/files/archivo-black-latin-400-normal.woff2',
  },
  '/fonts/space-grotesk-400.woff2': {
    distPrefix: 'space-grotesk-latin-400-normal',
    pkgSubpath: 'space-grotesk/files/space-grotesk-latin-400-normal.woff2',
  },
  '/fonts/space-grotesk-700.woff2': {
    distPrefix: 'space-grotesk-latin-700-normal',
    pkgSubpath: 'space-grotesk/files/space-grotesk-latin-700-normal.woff2',
  },
  '/fonts/courier-prime-400.woff2': {
    distPrefix: 'courier-prime-latin-400-normal',
    pkgSubpath: 'courier-prime/files/courier-prime-latin-400-normal.woff2',
  },
  '/fonts/courier-prime-700.woff2': {
    distPrefix: 'courier-prime-latin-700-normal',
    pkgSubpath: 'courier-prime/files/courier-prime-latin-700-normal.woff2',
  },
  '/fonts/playfair-display-400.woff2': {
    distPrefix: 'playfair-display-latin-400-normal',
    pkgSubpath: 'playfair-display/files/playfair-display-latin-400-normal.woff2',
  },
  '/fonts/playfair-display-700.woff2': {
    distPrefix: 'playfair-display-latin-700-normal',
    pkgSubpath: 'playfair-display/files/playfair-display-latin-700-normal.woff2',
  },
  '/fonts/noto-sans-thai-400.woff2': {
    distPrefix: 'noto-sans-thai-thai-400-normal',
    pkgSubpath: 'noto-sans-thai/files/noto-sans-thai-thai-400-normal.woff2',
  },
  '/fonts/noto-sans-thai-700.woff2': {
    distPrefix: 'noto-sans-thai-thai-700-normal',
    pkgSubpath: 'noto-sans-thai/files/noto-sans-thai-thai-700-normal.woff2',
  },
  '/fonts/noto-serif-thai-400.woff2': {
    distPrefix: 'noto-serif-thai-thai-400-normal',
    pkgSubpath: 'noto-serif-thai/files/noto-serif-thai-thai-400-normal.woff2',
  },
  '/fonts/noto-serif-thai-700.woff2': {
    distPrefix: 'noto-serif-thai-thai-700-normal',
    pkgSubpath: 'noto-serif-thai/files/noto-serif-thai-thai-700-normal.woff2',
  },
};

const resolvedPathCache = new Map<string, string | null>();

export function resolveOfflineFontFile(pathname: string, callerDir: string): string | null {
  const entry = OFFLINE_FONT_ASSETS[pathname];
  if (!entry) return null;
  if (resolvedPathCache.has(pathname)) {
    return resolvedPathCache.get(pathname) ?? null;
  }

  const candidates: string[] = [];
  const distAssetsDir = path.resolve(callerDir, '../../dist/assets');
  if (fs.existsSync(distAssetsDir)) {
    try {
      const files = fs.readdirSync(distAssetsDir);
      const matched = files.find(
        (f) => f.startsWith(entry.distPrefix) && f.endsWith('.woff2')
      );
      if (matched) {
        candidates.push(path.join(distAssetsDir, matched));
      }
    } catch {
      // ignore missing dist assets
    }
  }

  candidates.push(
    path.resolve(callerDir, '../../../../node_modules/@fontsource', entry.pkgSubpath)
  );

  for (const cand of candidates) {
    if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
      resolvedPathCache.set(pathname, cand);
      return cand;
    }
  }

  resolvedPathCache.set(pathname, null);
  return null;
}

export function tryServeOfflineFontAsset(
  pathname: string,
  res: http.ServerResponse,
  callerDir: string
): boolean {
  if (!(pathname in OFFLINE_FONT_ASSETS)) {
    return false;
  }
  const fontFile = resolveOfflineFontFile(pathname, callerDir);
  if (!fontFile) {
    res.writeHead(404);
    res.end();
    return true;
  }
  res.writeHead(200, {
    'Content-Type': 'font/woff2',
    'Cache-Control': 'public, max-age=86400',
    'Access-Control-Allow-Origin': '*',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(fs.readFileSync(fontFile));
  return true;
}
