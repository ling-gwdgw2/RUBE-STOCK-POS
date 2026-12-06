import React from 'react';

export const BUTTON_BASE =
  'inline-flex items-center justify-center gap-2 rounded-full font-google-display font-medium transition-[background-color,border-color,color,box-shadow,transform] duration-150 ease-out active:scale-[0.98] disabled:pointer-events-none disabled:opacity-55';

export const BUTTON_VARIANTS = {
  primary:
    'bg-primary text-white shadow-xs hover:bg-primary-hover hover:shadow-sm',
  primaryLarge:
    'min-h-[50px] px-6 py-3 text-sm bg-primary text-white shadow-sm hover:bg-primary-hover hover:shadow-md',
  secondary:
    'border border-control-border/55 bg-canvas text-ink hover:border-primary hover:bg-primary-soft/45 hover:text-primary-dark',
  secondaryPrimaryText:
    'border border-control-border/50 bg-canvas text-primary-dark hover:border-primary hover:bg-primary-soft/45',
  ghostOnDark:
    'min-h-[50px] px-6 py-3 text-sm border border-white/25 bg-white/[0.06] text-white hover:bg-white/[0.14] hover:border-white/45',
  danger:
    'bg-danger text-white shadow-xs hover:bg-danger-ink hover:shadow-sm',
  dangerOutline:
    'border border-danger-ink/50 bg-canvas text-danger-ink hover:bg-danger-soft/75 hover:border-danger-ink',
} as const;

export const INPUT_CONTROL_CLASS =
  'min-h-11 w-full rounded-lg border border-control-border bg-canvas px-3.5 py-2 text-sm text-ink placeholder:text-ink-muted/80 transition-[border-color,box-shadow] duration-150 focus:border-primary focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-primary';

export const SELECT_CONTROL_CLASS =
  'min-h-10 rounded-lg border border-control-border bg-canvas px-3 py-1.5 text-xs text-ink transition-[border-color] duration-150 focus:border-primary focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-primary';

interface ScreenshotPictureProps {
  /** Base filename under /screenshots without extension (e.g. "pos-register-lao") */
  name: 'pos-register-lao' | 'settings-brand-studio' | 'settings-cloud-qr';
  alt: string;
  priority?: boolean;
  className?: string;
}

export const ScreenshotPicture: React.FC<ScreenshotPictureProps> = ({
  name,
  alt,
  priority = false,
  className = 'w-full h-auto',
}) => (
  <picture>
    <source type="image/avif" srcSet={`/screenshots/${name}.avif`} />
    <source type="image/webp" srcSet={`/screenshots/${name}.webp`} />
    <img
      src={`/screenshots/${name}.png`}
      alt={alt}
      width={1440}
      height={900}
      loading={priority ? 'eager' : 'lazy'}
      fetchPriority={priority ? 'high' : 'auto'}
      decoding="async"
      className={className}
    />
  </picture>
);

export const GoogleBrandGlyph: React.FC<{ className?: string }> = ({ className = 'h-4 w-4' }) => (
  <svg viewBox="0 0 24 24" aria-hidden="true" className={className}>
    <path
      fill="#4285F4"
      d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.44a5.5 5.5 0 0 1-2.39 3.61v3h3.87c2.26-2.08 3.57-5.15 3.57-8.64Z"
    />
    <path
      fill="#34A853"
      d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.95H1.29v3.1A12 12 0 0 0 12 24Z"
    />
    <path
      fill="#FBBC05"
      d="M5.29 14.29A7.2 7.2 0 0 1 4.91 12c0-.79.14-1.56.38-2.29V6.61H1.29A12 12 0 0 0 0 12c0 1.94.46 3.77 1.29 5.39l4-3.1Z"
    />
    <path
      fill="#EA4335"
      d="M12 4.77c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.61l4 3.1C6.23 6.88 8.88 4.77 12 4.77Z"
    />
  </svg>
);

export const PageLoadingSkeleton: React.FC = () => (
  <div
    role="status"
    aria-busy="true"
    aria-label="Loading page"
    className="mx-auto max-w-[1040px] px-4 sm:px-6 py-12 lg:py-16 space-y-8 animate-pulse"
  >
    <div className="space-y-3">
      <div className="h-6 w-40 rounded-full bg-surface-2" />
      <div className="h-10 w-2/3 max-w-[420px] rounded-lg bg-surface-2" />
      <div className="h-5 w-full max-w-[560px] rounded-lg bg-surface-2" />
    </div>
    <div className="rounded-2xl border border-hairline bg-canvas p-6 sm:p-8 space-y-4">
      <div className="h-7 w-56 rounded-lg bg-surface-2" />
      <div className="h-4 w-full rounded bg-surface-2" />
      <div className="h-4 w-5/6 rounded bg-surface-2" />
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2">
        <div className="h-20 rounded-xl bg-surface-1" />
        <div className="h-20 rounded-xl bg-surface-1" />
        <div className="h-20 rounded-xl bg-surface-1" />
      </div>
    </div>
  </div>
);
