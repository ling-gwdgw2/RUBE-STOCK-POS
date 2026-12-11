import React, { useEffect, useId, useLayoutEffect, useRef } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useI18n } from '../../i18n/index.tsx';
import type { WorkspaceTabId } from '../../types.ts';

/**
 * Shared accessible interaction primitives conforming to WCAG 2.2 AA,
 * Windows Forced Colors (native outline), and subtle tactile POS feedback.
 */
export const UI_INTERACTION = {
  focusButton:
    'transition-[color,background-color,border-color,box-shadow,transform] duration-150 cursor-pointer active:scale-[0.985] disabled:opacity-45 disabled:cursor-not-allowed disabled:active:scale-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary',
  focusButtonPrimary:
    'transition-[color,background-color,border-color,box-shadow,transform] duration-150 cursor-pointer active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed disabled:active:scale-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary',
  focusControl:
    'transition-[color,background-color,border-color,box-shadow] duration-150 focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-primary focus:border-primary',
  focusSelect:
    'transition-[color,background-color,border-color,box-shadow] duration-150 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-primary focus:border-primary',
} as const;

/**
 * WAI-ARIA Tabs Pattern keyboard handler (`ArrowLeft`, `ArrowRight`, `Home`, `End`)
 * with roving focus management across tab buttons.
 */
export function handleTabListKeyDown<T extends string>(
  e: React.KeyboardEvent,
  tabIds: readonly T[],
  activeId: T,
  onSelect: (nextId: T) => void,
  idPrefix: string
): void {
  const idx = tabIds.indexOf(activeId);
  if (idx < 0 || tabIds.length === 0) return;

  let nextIdx: number | null = null;
  if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabIds.length;
  else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabIds.length) % tabIds.length;
  else if (e.key === 'Home') nextIdx = 0;
  else if (e.key === 'End') nextIdx = tabIds.length - 1;

  if (nextIdx !== null) {
    e.preventDefault();
    const nextId = tabIds[nextIdx]!;
    onSelect(nextId);
    if (typeof document !== 'undefined') {
      document.getElementById(`${idPrefix}-tab-${nextId}`)?.focus();
    }
  }
}

/**
 * Layout-matched loading skeleton for lazy-loaded secondary workspaces (zero CLS).
 */
export const WorkspaceSkeleton: React.FC<{ tab: WorkspaceTabId }> = ({ tab }) => {
  const { pick } = useI18n();
  const loadingLabel = pick('กำลังโหลดหน้างาน...', 'ກຳລັງໂຫຼດໜ້າວຽກ...', 'Loading workspace...');
  return (
    <div
      role="progressbar"
      aria-busy="true"
      aria-label={loadingLabel}
      className="space-y-5 animate-pulse"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-2">
          <div className="h-6 w-56 rounded-md bg-surface-2" />
          <div className="h-3.5 w-80 max-w-[70vw] rounded bg-surface-2/80" />
        </div>
        <div className="h-10 w-36 rounded-full bg-surface-2" />
      </div>

      <div className="h-11 w-full rounded-xl border border-hairline/70 bg-canvas" />

      <div
        className={`grid gap-4 ${
          tab === 'KDS'
            ? 'grid-cols-1 md:grid-cols-3'
            : tab === 'SETTINGS'
              ? 'grid-cols-1 lg:grid-cols-12'
              : 'grid-cols-1 md:grid-cols-3'
        }`}
      >
        {tab === 'SETTINGS' ? (
          <>
            <div className="lg:col-span-3 space-y-2">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="h-10 rounded-xl bg-surface-2/75" />
              ))}
            </div>
            <div className="lg:col-span-9 space-y-4">
              <div className="h-44 rounded-xl border border-hairline/70 bg-canvas" />
              <div className="h-56 rounded-xl border border-hairline/70 bg-canvas" />
            </div>
          </>
        ) : (
          Array.from({ length: 3 }).map((_, i) => (
            <div
              key={i}
              className="h-24 rounded-xl border border-hairline/70 bg-canvas p-4 space-y-2.5"
            >
              <div className="h-3 w-24 rounded bg-surface-2" />
              <div className="h-7 w-32 rounded bg-surface-2" />
            </div>
          ))
        )}
      </div>

      {tab !== 'SETTINGS' && (
        <div className="rounded-xl border border-hairline/70 bg-canvas p-5 space-y-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-10 rounded-lg bg-surface-1" />
          ))}
        </div>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Legacy Modal Stack Helpers (kept exported for HilSimulatorDrawer slide-over)
// ---------------------------------------------------------------------------
interface ModalStackEntry {
  id: symbol;
  minZIndex: number;
}

const activeModalStack: ModalStackEntry[] = [];
const modalStackListeners = new Set<() => void>();
let savedBodyOverflow: string | null = null;

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function notifyModalStackListeners(): void {
  for (const listener of modalStackListeners) {
    listener();
  }
}

export function subscribeModalStack(listener: () => void): () => void {
  modalStackListeners.add(listener);
  return () => {
    modalStackListeners.delete(listener);
  };
}

export function pushModalEntry(id: symbol, minZIndex = 50): void {
  const existing = activeModalStack.find((entry) => entry.id === id);
  if (existing) {
    if (existing.minZIndex !== minZIndex) {
      existing.minZIndex = minZIndex;
      notifyModalStackListeners();
    }
    return;
  }
  if (activeModalStack.length === 0 && typeof document !== 'undefined' && document.body) {
    savedBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  activeModalStack.push({ id, minZIndex });
  notifyModalStackListeners();
}

export function removeModalEntry(id: symbol): void {
  const idx = activeModalStack.findIndex((entry) => entry.id === id);
  if (idx < 0) return;
  activeModalStack.splice(idx, 1);
  if (activeModalStack.length === 0 && typeof document !== 'undefined' && document.body) {
    document.body.style.overflow = savedBodyOverflow ?? '';
    savedBodyOverflow = null;
  }
  notifyModalStackListeners();
}

export function getModalZIndex(id: symbol): number {
  const idx = activeModalStack.findIndex((entry) => entry.id === id);
  if (idx < 0) return 50;
  const entry = activeModalStack[idx]!;
  return Math.max(entry.minZIndex, 50 + idx * 10);
}

export function isTopmostModal(id: symbol): boolean {
  if (activeModalStack.length === 0) return false;
  let topIdx = 0;
  let topZ = Math.max(activeModalStack[0]!.minZIndex, 50);
  for (let i = 1; i < activeModalStack.length; i += 1) {
    const z = Math.max(activeModalStack[i]!.minZIndex, 50 + i * 10);
    if (z >= topZ) {
      topZ = z;
      topIdx = i;
    }
  }
  return activeModalStack[topIdx]?.id === id;
}

function isFocusableElementVisible(el: HTMLElement, container: HTMLElement): boolean {
  if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') {
    return false;
  }
  let cur: HTMLElement | null = el;
  while (cur) {
    if (cur.hasAttribute('hidden') || cur.getAttribute('aria-hidden') === 'true') {
      return false;
    }
    const style = window.getComputedStyle(cur);
    if (style.display === 'none' || style.visibility === 'hidden') {
      return false;
    }
    if (cur === container) break;
    cur = cur.parentElement;
  }
  return true;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const candidates = container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
  const visible: HTMLElement[] = [];
  for (const el of candidates) {
    if (isFocusableElementVisible(el, container)) {
      visible.push(el);
    }
  }
  return visible;
}

/**
 * Traps `Tab` and `Shift+Tab` focus cycling within a non-dialog drawer container.
 */
export function handleModalFocusTrapKeyDown(
  e: KeyboardEvent,
  container: HTMLElement | null
): void {
  if (e.key !== 'Tab' || !container) return;
  const focusables = getFocusableElements(container);
  if (focusables.length === 0) {
    e.preventDefault();
    container.focus({ preventScroll: true });
    return;
  }
  const first = focusables[0]!;
  const last = focusables[focusables.length - 1]!;
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  if (e.shiftKey) {
    if (!active || !container.contains(active) || active === first || active === container) {
      e.preventDefault();
      last.focus({ preventScroll: true });
    }
    return;
  }

  if (!active || !container.contains(active) || active === last || active === container) {
    e.preventDefault();
    first.focus({ preventScroll: true });
  }
}

const openNativeDialogStack: HTMLDialogElement[] = [];

function syncNativeDialogTopmostAttr(): void {
  const top =
    openNativeDialogStack.length > 0
      ? openNativeDialogStack[openNativeDialogStack.length - 1]
      : null;
  for (const dlg of openNativeDialogStack) {
    dlg.setAttribute('data-rube-modal-topmost', dlg === top ? 'true' : 'false');
  }
}

/**
 * Shared hook that synchronizes a native `<dialog>` element with React `open` state
 * using `showModal()`, native top-layer focus/inert management, `cancel` interception,
 * and pointerdown/pointerup outside-click fallback for browsers without `closedby="any"`.
 */
function useNativeModalDialog(
  dialogRef: React.RefObject<HTMLDialogElement | null>,
  open: boolean,
  canDismiss: boolean,
  onClose?: () => void
): void {
  const canDismissRef = useRef(canDismiss);
  const onCloseRef = useRef(onClose);
  canDismissRef.current = canDismiss;
  onCloseRef.current = onClose;

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const removeFromStack = () => {
      const idx = openNativeDialogStack.indexOf(dialog);
      if (idx >= 0) {
        openNativeDialogStack.splice(idx, 1);
      }
      dialog.removeAttribute('data-rube-modal-topmost');
      syncNativeDialogTopmostAttr();
    };

    if (open) {
      if (!dialog.open) {
        try {
          dialog.showModal();
        } catch {
          dialog.setAttribute('open', '');
        }
      }
      const existingIdx = openNativeDialogStack.indexOf(dialog);
      if (existingIdx >= 0) {
        openNativeDialogStack.splice(existingIdx, 1);
      }
      openNativeDialogStack.push(dialog);
      syncNativeDialogTopmostAttr();
      return removeFromStack;
    }

    if (dialog.open) {
      dialog.close();
    }
    removeFromStack();
    return undefined;
  }, [dialogRef, open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !open) return;

    const handleCancel = (e: Event) => {
      e.preventDefault();
      if (canDismissRef.current && onCloseRef.current) {
        onCloseRef.current();
      }
    };

    const handleClose = () => {
      if (canDismissRef.current && onCloseRef.current) {
        onCloseRef.current();
      }
    };

    // Light-dismiss pointer fallback when browser does not support `closedby="any"`
    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const supportsClosedBy =
      typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype;

    const handlePointerDown = (e: PointerEvent) => {
      if (!supportsClosedBy && canDismissRef.current) {
        pressedOutside = isOutside(e);
      }
    };
    const handlePointerUp = (e: PointerEvent) => {
      if (!supportsClosedBy && canDismissRef.current && pressedOutside && isOutside(e)) {
        onCloseRef.current?.();
      }
      pressedOutside = false;
    };

    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('close', handleClose);
    dialog.addEventListener('pointerdown', handlePointerDown);
    dialog.addEventListener('pointerup', handlePointerUp);

    return () => {
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('close', handleClose);
      dialog.removeEventListener('pointerdown', handlePointerDown);
      dialog.removeEventListener('pointerup', handlePointerUp);
    };
  }, [dialogRef, open]);
}

export interface ModalDialogProps {
  open: boolean;
  onClose?: (() => void) | undefined;
  canDismiss?: boolean | undefined;
  labelledBy?: string | undefined;
  ariaLabel?: string | undefined;
  maxWidthClass?: string | undefined;
  minZIndex?: number | undefined;
  children: React.ReactNode;
}

/**
 * Accessible native Top-Layer `<dialog>` modal (`showModal()`, `closedby`, `@starting-style`)
 * with zero root-scrollbar shift and native browser focus & inert handling.
 */
export const ModalDialog: React.FC<ModalDialogProps> = ({
  open,
  onClose,
  canDismiss = true,
  labelledBy,
  ariaLabel,
  maxWidthClass = 'max-w-lg',
  children,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  useNativeModalDialog(dialogRef, open, canDismiss, onClose);

  if (!open) return null;

  const isSsr = typeof window === 'undefined';
  const closedByAttr = canDismiss ? 'any' : 'none';

  return (
    <dialog
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      open={isSsr ? true : undefined}
      data-rube-modal-backdrop="true"
      aria-labelledby={labelledBy}
      aria-label={!labelledBy ? ariaLabel : undefined}
      {...({ closedby: closedByAttr } as Record<string, string>)}
      className={`rube-modal-dialog w-[calc(100vw-2rem)] ${maxWidthClass} max-h-[92vh] rounded-[14px] border border-hairline/90 bg-canvas text-ink shadow-2xl overflow-hidden focus:outline-none`}
    >
      {children}
    </dialog>
  );
};

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string | undefined;
  tone?: 'danger' | 'primary' | undefined;
  busy?: boolean | undefined;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Accessible native `<dialog>` confirmation prompt for destructive actions
 * with safe-action initial focus (`autoFocus` on Cancel).
 */
export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel,
  tone = 'danger',
  busy = false,
  onConfirm,
  onCancel,
}) => {
  const { t } = useI18n();
  const resolvedCancelLabel = cancelLabel ?? t('common.cancel');
  const titleId = useId();
  const descId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useNativeModalDialog(dialogRef, open, !busy, onCancel);

  if (!open) return null;

  const isSsr = typeof window === 'undefined';

  return (
    <dialog
      ref={dialogRef}
      role="alertdialog"
      aria-modal="true"
      open={isSsr ? true : undefined}
      data-rube-modal-backdrop="true"
      aria-labelledby={titleId}
      aria-describedby={descId}
      {...({ closedby: busy ? 'none' : 'any' } as Record<string, string>)}
      className="rube-modal-dialog w-[calc(100vw-2rem)] max-w-md rounded-[14px] border border-hairline/90 bg-canvas text-ink shadow-2xl overflow-hidden focus:outline-none"
    >
      <div className="p-6 flex items-start gap-3.5">
        <div
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${
            tone === 'danger' ? 'bg-danger-soft text-danger' : 'bg-primary-soft text-primary-dark'
          }`}
        >
          <AlertTriangle className="h-5 w-5" aria-hidden="true" />
        </div>
        <div className="space-y-1.5 min-w-0">
          <h1 id={titleId} className="font-google-display text-[17px] font-semibold text-ink">
            {title}
          </h1>
          <p id={descId} className="text-sm text-ink-muted leading-relaxed">
            {description}
          </p>
        </div>
      </div>

      <div className="border-t border-hairline bg-surface-1 px-6 py-3.5 flex flex-wrap justify-end gap-2.5">
        <button
          type="button"
          autoFocus
          disabled={busy}
          onClick={onCancel}
          className={`h-[42px] rounded-full border border-hairline bg-canvas px-5 font-google-display text-xs font-medium text-ink-soft hover:border-ink hover:text-ink ${UI_INTERACTION.focusButton}`}
        >
          {resolvedCancelLabel}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onConfirm}
          className={`h-[42px] rounded-full px-6 font-google-display text-xs font-semibold tracking-[0.25px] text-white ${
            tone === 'danger'
              ? 'bg-danger hover:opacity-90'
              : 'bg-primary hover:bg-primary-hover'
          } ${UI_INTERACTION.focusButtonPrimary}`}
        >
          {confirmLabel}
        </button>
      </div>
    </dialog>
  );
};

export interface GoogleSwitchProps {
  id?: string | undefined;
  checked: boolean;
  disabled?: boolean | undefined;
  ariaLabel?: string | undefined;
  ariaLabelledBy?: string | undefined;
  ariaDescribedBy?: string | undefined;
  onChange: (nextChecked: boolean) => void;
}

/**
 * Accessible Google Chrome Settings style toggle switch (`role="switch"`).
 * Provides >=44x44px hit area, 3:1+ non-text contrast, smooth transition, and visible focus ring.
 */
export const GoogleSwitch: React.FC<GoogleSwitchProps> = ({
  id,
  checked,
  disabled = false,
  ariaLabel,
  ariaLabelledBy,
  ariaDescribedBy,
  onChange,
}) => (
  <button
    id={id}
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    aria-labelledby={ariaLabelledBy}
    aria-describedby={ariaDescribedBy}
    disabled={disabled}
    onClick={() => {
      if (!disabled) onChange(!checked);
    }}
    className={`inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full ${UI_INTERACTION.focusButton}`}
  >
    <span
      aria-hidden="true"
      className={`relative inline-flex h-6 w-11 items-center rounded-full border transition-colors duration-200 ${
        checked
          ? 'border-primary bg-primary'
          : 'border-ink-muted/70 bg-surface-2'
      }`}
    >
      <span
        className={`inline-block h-4 w-4 rounded-full transition-transform duration-200 ${
          checked
            ? 'translate-x-[22px] bg-white'
            : 'translate-x-[3px] bg-ink-muted'
        }`}
      />
    </span>
  </button>
);

export interface SettingsCardProps {
  id?: string | undefined;
  title?: string | undefined;
  description?: string | undefined;
  icon?: React.ReactNode | undefined;
  headerBadge?: React.ReactNode | undefined;
  headerAction?: React.ReactNode | undefined;
  footer?: React.ReactNode | undefined;
  categoryBreadcrumb?: string | undefined;
  children: React.ReactNode;
}

/**
 * Google Settings style grouped card (`rounded-xl border border-hairline bg-canvas divide-y divide-hairline`).
 */
export const SettingsCard: React.FC<SettingsCardProps> = ({
  id,
  title,
  description,
  icon,
  headerBadge,
  headerAction,
  footer,
  categoryBreadcrumb,
  children,
}) => (
  <section id={id} className="space-y-2.5">
    {(title || categoryBreadcrumb || headerAction) && (
      <div className="flex flex-wrap items-end justify-between gap-2 px-1">
        <div className="space-y-0.5 min-w-0">
          {categoryBreadcrumb && (
            <div className="text-[11px] font-medium text-primary-dark tracking-[0.2px]">
              {categoryBreadcrumb}
            </div>
          )}
          {title && (
            <h2 className="font-google-display text-[15px] font-semibold text-ink flex items-center gap-2">
              {icon && <span className="text-primary shrink-0">{icon}</span>}
              <span>{title}</span>
              {headerBadge}
            </h2>
          )}
          {description && (
            <p className="text-xs text-ink-muted leading-relaxed">{description}</p>
          )}
        </div>
        {headerAction && <div className="shrink-0">{headerAction}</div>}
      </div>
    )}
    <div className="rube-card-elevated rounded-xl overflow-hidden divide-y divide-hairline/80">
      {children}
      {footer && (
        <div className="bg-surface-1/75 px-5 py-3.5 flex flex-wrap items-center justify-end gap-2.5">
          {footer}
        </div>
      )}
    </div>
  </section>
);

export interface SettingsRowProps {
  label: React.ReactNode;
  description?: React.ReactNode | undefined;
  labelFor?: string | undefined;
  labelId?: string | undefined;
  control: React.ReactNode;
  vertical?: boolean | undefined;
  className?: string | undefined;
}

/**
 * Single row inside a `SettingsCard`: title + subtitle on left, interactive control on right.
 */
export const SettingsRow: React.FC<SettingsRowProps> = ({
  label,
  description,
  labelFor,
  labelId,
  control,
  vertical = false,
  className = '',
}) => (
  <div
    className={`px-5 py-4 flex ${
      vertical
        ? 'flex-col gap-3'
        : 'flex-col sm:flex-row sm:items-center sm:justify-between gap-3 sm:gap-6'
    } ${className}`}
  >
    <div className="min-w-0 flex-1 space-y-0.5">
      {labelFor ? (
        <label
          id={labelId}
          htmlFor={labelFor}
          className="block text-[13px] font-medium text-ink cursor-pointer"
        >
          {label}
        </label>
      ) : (
        <div id={labelId} className="text-[13px] font-medium text-ink">
          {label}
        </div>
      )}
      {description && (
        <div className="text-xs text-ink-muted leading-relaxed">{description}</div>
      )}
    </div>
    <div className={vertical ? 'w-full' : 'shrink-0 sm:max-w-[340px]'}>{control}</div>
  </div>
);
