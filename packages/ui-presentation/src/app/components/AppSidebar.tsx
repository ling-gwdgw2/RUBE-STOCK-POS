import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BarChart3,
  Building2,
  Check,
  ChefHat,
  ClipboardList,
  Cpu,
  Globe,
  HardHat,
  Landmark,
  Layers,
  Lock,
  Menu,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Printer,
  Settings,
  ShoppingBag,
  UserCheck,
  Wallet,
  X,
} from 'lucide-react';
import { formatMoney, type LocaleCode } from '../../../../shared-contracts/src/currency.ts';
import { useI18n } from '../i18n/index.tsx';
import type { BootstrapPayload, StaffUserDto, WorkspaceTabId } from '../types.ts';
import { getProfileMeta } from '../utils/profile-domain.ts';
import { UI_INTERACTION } from './ui/UiPrimitives.tsx';

export interface SidebarNavItem {
  id: WorkspaceTabId;
  label: string;
  badge?: string | number | undefined;
  hidden?: boolean | undefined;
}

export interface AppSidebarProps {
  expanded: boolean;
  onToggleExpanded: () => void;
  mobileOpen: boolean;
  onSetMobileOpen: (open: boolean) => void;
  hasUpsBanner: boolean;
  inert?: boolean | undefined;
  bootstrap: BootstrapPayload;
  activeTab: WorkspaceTabId;
  onSelectTab: (tab: WorkspaceTabId) => void;
  onSelectHome: () => void;
  navItems: SidebarNavItem[];
  activeOutletId: string;
  canSwitchOutlet: boolean;
  onSwitchOutlet: (nextOutletId: string) => void;
  activeUiLocale: LocaleCode;
  onChangeUiLocale: (nextLocale: LocaleCode) => void;
  isTerminalLocked: boolean;
  activeUser: StaffUserDto;
  showExpectedDrawer: boolean;
  canAccessShifts: boolean;
  canAccessSettings: boolean;
  showHilBenchButton: boolean;
  onOpenHilDrawer: () => void;
  onOpenPinModal: () => void;
  onLockTerminal: () => void;
  onPrinterQueueClick: () => void;
}

/**
 * The SINGLE Four-Color Brand Gesture on the entire page (`google.design.md` lines 12, 247, 390):
 * Canonical Blue (#1a73e8), Red (#ea4335), Yellow (#fbbc04), Green (#34a853) inside a 50% circular mask.
 * Held strictly in reserve here; all remaining page chrome runs on Ink + Hairline + singular Google Blue.
 */
export const ReservedFourColorBrandMark: React.FC = () => (
  <span
    aria-hidden="true"
    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[50%] border border-[#dadce0] bg-white"
  >
    <svg viewBox="0 0 24 24" className="h-5 w-5">
      <path d="M12 2 A10 10 0 0 1 22 12 L17.5 12 A5.5 5.5 0 0 0 12 6.5 Z" fill="#1a73e8" />
      <path d="M12 2 A10 10 0 0 0 2 12 L6.5 12 A5.5 5.5 0 0 1 12 6.5 Z" fill="#ea4335" />
      <path d="M2 12 A10 10 0 0 0 12 22 L12 17.5 A5.5 5.5 0 0 1 6.5 12 Z" fill="#fbbc04" />
      <path d="M22 12 A10 10 0 0 1 12 22 L12 17.5 A5.5 5.5 0 0 0 17.5 12 Z" fill="#34a853" />
    </svg>
  </span>
);

const TAB_ICON_MAP: Record<WorkspaceTabId, React.ComponentType<{ className?: string }>> = {
  POS: ShoppingBag,
  KDS: ChefHat,
  WAREHOUSE: Package,
  BOM: Layers,
  CONSTRUCTION_DOCS: ClipboardList,
  CONSTRUCTION_AR: Landmark,
  SHIFTS_REPORTS: BarChart3,
  SETTINGS: Settings,
};

const LOCALE_OPTIONS: ReadonlyArray<{ code: LocaleCode; shortLabel: string; fullLabel: string }> = [
  { code: 'lo', shortLabel: 'ລາວ', fullLabel: 'ພາສາລາວ (Lao)' },
  { code: 'th', shortLabel: 'ไทย', fullLabel: 'ภาษาไทย (Thai)' },
  { code: 'en', shortLabel: 'EN', fullLabel: 'English' },
];

interface FloatingTooltipState {
  label: string;
  sublabel?: string | undefined;
  top: number;
  left: number;
}

interface FloatingPopoverState {
  kind: 'locale' | 'outlet';
  bottom: number;
  left: number;
}

export const AppSidebar: React.FC<AppSidebarProps> = ({
  expanded,
  onToggleExpanded,
  mobileOpen,
  onSetMobileOpen,
  hasUpsBanner,
  inert = false,
  bootstrap,
  activeTab,
  onSelectTab,
  onSelectHome,
  navItems,
  activeOutletId,
  canSwitchOutlet,
  onSwitchOutlet,
  activeUiLocale,
  onChangeUiLocale,
  isTerminalLocked,
  activeUser,
  showExpectedDrawer,
  canAccessShifts,
  showHilBenchButton,
  onOpenHilDrawer,
  onOpenPinModal,
  onLockTerminal,
  onPrinterQueueClick,
}) => {
  const { fiscal, t, pick } = useI18n();
  const [tooltip, setTooltip] = useState<FloatingTooltipState | null>(null);
  const [railPopover, setRailPopover] = useState<FloatingPopoverState | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const mobileDrawerRef = useRef<HTMLDivElement | null>(null);
  const mobileTriggerRef = useRef<HTMLButtonElement | null>(null);

  const visibleNavItems = navItems.filter((n) => !n.hidden);
  const activeNavItem = visibleNavItems.find((n) => n.id === activeTab);
  const profileBadge = getProfileMeta(bootstrap.profile, activeUiLocale).shortBadge;
  const activeLocaleOption =
    LOCALE_OPTIONS.find((opt) => opt.code === activeUiLocale) ?? LOCALE_OPTIONS[0]!;
  const activeOutlet = (bootstrap.outlets ?? []).find((o) => o.id === activeOutletId);

  const showRailTooltip = useCallback(
    (el: HTMLElement, label: string, sublabel?: string) => {
      if (expanded) return;
      const rect = el.getBoundingClientRect();
      setTooltip({
        label,
        sublabel,
        top: rect.top + rect.height / 2,
        left: rect.right + 10,
      });
    },
    [expanded]
  );

  const hideRailTooltip = useCallback(() => {
    setTooltip(null);
  }, []);

  // Clear tooltips and floating rail popovers when expanding or locking
  useEffect(() => {
    if (expanded || inert) {
      setTooltip(null);
      setRailPopover(null);
    }
  }, [expanded, inert]);

  // Dismiss tooltip / rail popover on Escape (WCAG 1.4.13) and click outside
  useEffect(() => {
    if (!tooltip && !railPopover) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setTooltip(null);
        setRailPopover(null);
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      if (
        railPopover &&
        popoverRef.current &&
        e.target instanceof Node &&
        !popoverRef.current.contains(e.target)
      ) {
        setRailPopover(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, [railPopover, tooltip]);

  // Mobile drawer Escape & focus management
  useEffect(() => {
    if (!mobileOpen) return;
    const timer = window.setTimeout(() => {
      mobileDrawerRef.current?.focus({ preventScroll: true });
    }, 0);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onSetMobileOpen(false);
        mobileTriggerRef.current?.focus({ preventScroll: true });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [mobileOpen, onSetMobileOpen]);

  const openRailPopover = (kind: 'locale' | 'outlet', el: HTMLElement) => {
    setTooltip(null);
    if (railPopover?.kind === kind) {
      setRailPopover(null);
      return;
    }
    const rect = el.getBoundingClientRect();
    const bottomOffset = Math.max(12, window.innerHeight - rect.bottom);
    setRailPopover({
      kind,
      bottom: bottomOffset,
      left: rect.right + 10,
    });
  };

  const shiftTooltipLabel = bootstrap.activeShift
    ? showExpectedDrawer && bootstrap.activeShift.expectedCashSatang !== null
      ? `${bootstrap.activeShift.shiftNumber} · ${formatMoney(bootstrap.activeShift.expectedCashSatang, fiscal.currencyCode)}`
      : `${bootstrap.activeShift.shiftNumber} · ${t('nav.shiftOpenBadge')}`
    : '';

  const staffAriaLabel = isTerminalLocked
    ? t('nav.lockedAria')
    : pick(
        `สลับผู้ใช้งาน (ปัจจุบัน: ${activeUser.displayName} บทบาท ${activeUser.role})`,
        `ປ່ຽນພະນັກງານ (ປັດຈຸບັນ: ${activeUser.displayName} ບົດບາດ ${activeUser.role})`,
        `Switch staff user (Current: ${activeUser.displayName}, Role: ${activeUser.role})`
      );

  const renderNavButtons = (isExpandedView: boolean, onAfterSelect?: () => void) => (
    <ul className="space-y-1">
      {visibleNavItems.map((item) => {
        const active = activeTab === item.id;
        const Icon =
          item.id === 'KDS' && bootstrap.profile === 'CONSTRUCTION'
            ? HardHat
            : TAB_ICON_MAP[item.id];
        const tooltipText =
          item.badge !== undefined ? `${item.label} (${item.badge})` : item.label;

        return (
          <li key={item.id}>
            <button
              type="button"
              aria-current={active ? 'page' : undefined}
              aria-label={!isExpandedView ? tooltipText : undefined}
              data-rube-nav-active={active ? 'true' : undefined}
              onClick={() => {
                onSelectTab(item.id);
                setTooltip(null);
                onAfterSelect?.();
              }}
              onMouseEnter={(e) => {
                if (!isExpandedView) showRailTooltip(e.currentTarget, item.label, item.badge !== undefined ? String(item.badge) : undefined);
              }}
              onMouseLeave={hideRailTooltip}
              onFocus={(e) => {
                if (!isExpandedView) showRailTooltip(e.currentTarget, item.label, item.badge !== undefined ? String(item.badge) : undefined);
              }}
              onBlur={hideRailTooltip}
              className={`group relative flex h-11 w-full items-center rounded-[48px] font-google-display text-[14px] tracking-[0.15px] ${UI_INTERACTION.focusButton} ${
                isExpandedView ? 'justify-start gap-3 px-3.5' : 'justify-center px-0'
              } ${
                active
                  ? 'bg-primary-soft text-primary-dark font-medium'
                  : 'text-ink-muted hover:bg-surface-1 hover:text-ink font-normal'
              }`}
            >
              {/* WCAG 1.4.1 Non-color-only active indicator bar */}
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute left-0 top-1/2 -translate-y-1/2 h-6 w-[3.5px] rounded-r-full bg-primary"
                />
              )}

              <Icon
                aria-hidden="true"
                className={`h-5 w-5 shrink-0 ${
                  active ? 'text-primary' : 'text-ink-muted group-hover:text-ink'
                }`}
              />

              {isExpandedView && (
                <>
                  <span className="truncate">{item.label}</span>
                  {item.badge !== undefined && (
                    <span className="ml-auto rounded-[48px] bg-primary px-2 py-0.5 text-[11px] font-medium text-white tabular-nums-google shrink-0">
                      {item.badge}
                    </span>
                  )}
                </>
              )}

              {!isExpandedView && item.badge !== undefined && (
                <span
                  aria-hidden="true"
                  className="absolute top-1 right-2 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-primary px-1 text-[10px] font-medium text-white tabular-nums-google"
                >
                  {item.badge}
                </span>
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );

  const renderUtilityStack = (isExpandedView: boolean, onAfterAction?: () => void) => (
    <div className="border-t border-hairline p-2 space-y-1.5 shrink-0">
      {/* Printer Offline Queue Alert */}
      {!isTerminalLocked && bootstrap.printer && !bootstrap.printer.ready && (
        <button
          type="button"
          onClick={() => {
            onPrinterQueueClick();
            onAfterAction?.();
          }}
          aria-label={`${t('nav.printQueue')} ${bootstrap.printer.pendingQueueLength}`}
          onMouseEnter={(e) => {
            if (!isExpandedView) {
              showRailTooltip(
                e.currentTarget,
                `${t('nav.printQueue')} (${bootstrap.printer.pendingQueueLength})`
              );
            }
          }}
          onMouseLeave={hideRailTooltip}
          onFocus={(e) => {
            if (!isExpandedView) {
              showRailTooltip(
                e.currentTarget,
                `${t('nav.printQueue')} (${bootstrap.printer.pendingQueueLength})`
              );
            }
          }}
          onBlur={hideRailTooltip}
          className={`relative flex h-10 w-full items-center rounded-[48px] border border-ink bg-primary-soft text-xs font-medium text-ink ${UI_INTERACTION.focusButton} ${
            isExpandedView ? 'justify-start gap-2.5 px-3.5' : 'justify-center px-0'
          }`}
        >
          <Printer className="h-4 w-4 text-primary-dark shrink-0" aria-hidden="true" />
          {isExpandedView ? (
            <span className="truncate tabular-nums-google">
              {t('nav.printQueue')} {bootstrap.printer.pendingQueueLength}
            </span>
          ) : (
            <span
              aria-hidden="true"
              className="absolute top-0.5 right-2 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-ink px-1 text-[10px] font-medium text-white tabular-nums-google"
            >
              {bootstrap.printer.pendingQueueLength}
            </span>
          )}
        </button>
      )}

      {/* Active Shift Status Pill */}
      {!isTerminalLocked && bootstrap.activeShift && canAccessShifts && (
        <button
          type="button"
          onClick={() => {
            onSelectTab('SHIFTS_REPORTS');
            onAfterAction?.();
          }}
          aria-label={shiftTooltipLabel}
          onMouseEnter={(e) => {
            if (!isExpandedView) {
              showRailTooltip(
                e.currentTarget,
                bootstrap.activeShift!.shiftNumber,
                showExpectedDrawer && bootstrap.activeShift!.expectedCashSatang !== null
                  ? formatMoney(bootstrap.activeShift!.expectedCashSatang, fiscal.currencyCode)
                  : t('nav.shiftOpenBadge')
              );
            }
          }}
          onMouseLeave={hideRailTooltip}
          onFocus={(e) => {
            if (!isExpandedView) {
              showRailTooltip(
                e.currentTarget,
                bootstrap.activeShift!.shiftNumber,
                showExpectedDrawer && bootstrap.activeShift!.expectedCashSatang !== null
                  ? formatMoney(bootstrap.activeShift!.expectedCashSatang, fiscal.currencyCode)
                  : t('nav.shiftOpenBadge')
              );
            }
          }}
          onBlur={hideRailTooltip}
          className={`relative flex w-full items-center rounded-[48px] border border-hairline bg-canvas text-xs text-ink-soft hover:border-primary hover:text-primary ${UI_INTERACTION.focusButton} ${
            isExpandedView ? 'min-h-[40px] justify-start gap-2.5 px-3 py-1.5' : 'h-10 justify-center px-0'
          }`}
        >
          <Wallet className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
          {!isExpandedView && (
            <span
              aria-hidden="true"
              className="absolute top-2 right-3 h-2 w-2 rounded-full bg-[#34a853]"
            />
          )}
          {isExpandedView && (
            <div className="min-w-0 flex-1 text-left leading-tight">
              <div className="truncate text-[11px] font-medium text-ink tabular-nums-google">
                {bootstrap.activeShift.shiftNumber}
              </div>
              <div className="truncate text-[11px] text-ink-muted tabular-nums-google">
                {showExpectedDrawer && bootstrap.activeShift.expectedCashSatang !== null
                  ? formatMoney(bootstrap.activeShift.expectedCashSatang, fiscal.currencyCode)
                  : t('nav.shiftOpenBadge')}
              </div>
            </div>
          )}
        </button>
      )}

      {/* Multi-Outlet Selector (only when >= 2 outlets exist) */}
      {(bootstrap.outlets ?? []).length > 1 &&
        (isExpandedView ? (
          <div className="flex h-10 items-center gap-2 rounded-[48px] border border-hairline bg-canvas pl-3 pr-2 text-xs text-ink">
            <Building2 className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
            <select
              aria-label={t('nav.selectOutletAria')}
              disabled={!canSwitchOutlet}
              value={activeOutletId}
              onChange={(e) => onSwitchOutlet(e.target.value)}
              className="w-full min-w-0 bg-transparent font-google-display text-xs font-medium text-ink focus:outline-none cursor-pointer disabled:cursor-default truncate"
            >
              {bootstrap.outlets.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.code} · {o.name}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <button
            type="button"
            disabled={!canSwitchOutlet}
            aria-label={t('nav.selectOutletAria')}
            aria-expanded={railPopover?.kind === 'outlet'}
            onClick={(e) => openRailPopover('outlet', e.currentTarget)}
            onMouseEnter={(e) =>
              showRailTooltip(
                e.currentTarget,
                t('nav.selectOutletAria'),
                activeOutlet ? `${activeOutlet.code} · ${activeOutlet.name}` : activeOutletId
              )
            }
            onMouseLeave={hideRailTooltip}
            onFocus={(e) =>
              showRailTooltip(
                e.currentTarget,
                t('nav.selectOutletAria'),
                activeOutlet ? `${activeOutlet.code} · ${activeOutlet.name}` : activeOutletId
              )
            }
            onBlur={hideRailTooltip}
            className={`flex h-10 w-full items-center justify-center rounded-[48px] border border-hairline bg-canvas text-ink-soft hover:border-primary hover:text-primary ${UI_INTERACTION.focusButton}`}
          >
            <Building2 className="h-4 w-4 text-primary" aria-hidden="true" />
          </button>
        ))}

      {/* Quick Offline Language Switcher (`ລາວ` / `ไทย` / `EN`) */}
      {isExpandedView ? (
        <div
          role="group"
          aria-label={t('nav.languageLabel')}
          className="grid grid-cols-3 gap-0.5 rounded-[48px] border border-hairline bg-surface-1 p-0.5"
        >
          {LOCALE_OPTIONS.map((opt) => {
            const active = activeUiLocale === opt.code;
            return (
              <button
                key={opt.code}
                type="button"
                aria-pressed={active}
                onClick={() => onChangeUiLocale(opt.code)}
                className={`h-8 rounded-[48px] font-google-display text-[11px] font-medium ${UI_INTERACTION.focusButton} ${
                  active
                    ? 'bg-canvas text-primary-dark border border-primary/40'
                    : 'text-ink-muted hover:text-ink border border-transparent'
                }`}
              >
                {opt.shortLabel}
              </button>
            );
          })}
        </div>
      ) : (
        <button
          type="button"
          aria-label={`${t('nav.languageLabel')}: ${activeLocaleOption.fullLabel}`}
          aria-expanded={railPopover?.kind === 'locale'}
          onClick={(e) => openRailPopover('locale', e.currentTarget)}
          onMouseEnter={(e) =>
            showRailTooltip(e.currentTarget, t('nav.languageLabel'), activeLocaleOption.fullLabel)
          }
          onMouseLeave={hideRailTooltip}
          onFocus={(e) =>
            showRailTooltip(e.currentTarget, t('nav.languageLabel'), activeLocaleOption.fullLabel)
          }
          onBlur={hideRailTooltip}
          className={`flex h-10 w-full items-center justify-center gap-1 rounded-[48px] border border-hairline bg-canvas px-1.5 text-ink hover:border-primary ${UI_INTERACTION.focusButton}`}
        >
          <Globe className="h-3.5 w-3.5 text-primary shrink-0" aria-hidden="true" />
          <span className="font-google-display text-[11px] font-medium leading-none">
            {activeLocaleOption.shortLabel}
          </span>
        </button>
      )}

      {/* HIL Hardware Simulator Bench (Owner + Simulation mode only) */}
      {showHilBenchButton && (
        <button
          type="button"
          onClick={() => {
            onOpenHilDrawer();
            onAfterAction?.();
          }}
          aria-label={t('nav.openHilAria')}
          onMouseEnter={(e) => {
            if (!isExpandedView) showRailTooltip(e.currentTarget, 'HIL Bench');
          }}
          onMouseLeave={hideRailTooltip}
          onFocus={(e) => {
            if (!isExpandedView) showRailTooltip(e.currentTarget, 'HIL Bench');
          }}
          onBlur={hideRailTooltip}
          className={`flex h-10 w-full items-center rounded-[48px] border border-hairline bg-canvas font-google-display text-xs font-medium text-primary hover:border-primary hover:bg-surface-1 ${UI_INTERACTION.focusButton} ${
            isExpandedView ? 'justify-start gap-2.5 px-3.5' : 'justify-center px-0'
          }`}
        >
          <Cpu className="h-4 w-4 shrink-0" aria-hidden="true" />
          {isExpandedView && <span className="truncate">HIL Bench</span>}
        </button>
      )}

      {/* Active Staff User + Quick Terminal Lock */}
      {isExpandedView ? (
        <div className="flex items-center gap-1.5 pt-0.5">
          <button
            type="button"
            onClick={() => {
              onOpenPinModal();
              onAfterAction?.();
            }}
            aria-label={staffAriaLabel}
            className={`flex h-11 min-w-0 flex-1 items-center gap-2 rounded-[48px] border border-hairline bg-canvas px-3 font-google-display text-xs font-medium text-ink hover:border-primary ${UI_INTERACTION.focusButton}`}
          >
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary-soft text-primary-dark">
              <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1 text-left leading-tight">
              <span className="block truncate text-xs font-medium text-ink">
                {isTerminalLocked ? t('nav.lockedTerminal') : activeUser.displayName}
              </span>
              <span className="block truncate text-[10px] font-medium text-primary-dark">
                {isTerminalLocked ? 'LOCKED' : activeUser.role}
              </span>
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              onLockTerminal();
              onAfterAction?.();
            }}
            title={t('nav.lockTerminalTitle')}
            aria-label={t('nav.lockTerminalTitle')}
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-hairline bg-canvas text-ink-muted hover:border-ink hover:text-ink ${UI_INTERACTION.focusButton}`}
          >
            <Lock className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      ) : (
        <div className="space-y-1.5 pt-0.5">
          <button
            type="button"
            onClick={onOpenPinModal}
            aria-label={staffAriaLabel}
            onMouseEnter={(e) =>
              showRailTooltip(
                e.currentTarget,
                isTerminalLocked ? t('nav.lockedTerminal') : activeUser.displayName,
                isTerminalLocked ? 'LOCKED' : activeUser.role
              )
            }
            onMouseLeave={hideRailTooltip}
            onFocus={(e) =>
              showRailTooltip(
                e.currentTarget,
                isTerminalLocked ? t('nav.lockedTerminal') : activeUser.displayName,
                isTerminalLocked ? 'LOCKED' : activeUser.role
              )
            }
            onBlur={hideRailTooltip}
            className={`flex h-10 w-full items-center justify-center rounded-[48px] border border-hairline bg-canvas text-primary hover:border-primary hover:bg-primary-soft/40 ${UI_INTERACTION.focusButton}`}
          >
            <UserCheck className="h-4 w-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={onLockTerminal}
            aria-label={t('nav.lockTerminalTitle')}
            onMouseEnter={(e) => showRailTooltip(e.currentTarget, t('nav.lockTerminalTitle'))}
            onMouseLeave={hideRailTooltip}
            onFocus={(e) => showRailTooltip(e.currentTarget, t('nav.lockTerminalTitle'))}
            onBlur={hideRailTooltip}
            className={`flex h-10 w-full items-center justify-center rounded-[48px] border border-hairline bg-canvas text-ink-muted hover:border-ink hover:text-ink ${UI_INTERACTION.focusButton}`}
          >
            <Lock className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );

  return (
    <>
      {/* ================================================================= */}
      {/* DESKTOP VERTICAL SIDEBAR (md+): 72px Icon Rail <-> 256px Expanded */}
      {/* ================================================================= */}
      <aside
        inert={inert ? true : undefined}
        aria-label={t('nav.mainNavAria')}
        className={`hidden md:flex md:flex-col shrink-0 sticky border-r border-hairline bg-canvas z-30 transition-[width] duration-200 ease-out ${
          hasUpsBanner ? 'top-[38px] h-[calc(100dvh-38px)]' : 'top-0 h-dvh'
        } ${expanded ? 'w-[256px]' : 'w-[72px]'}`}
      >
        {/* Top Brand + Expand/Collapse Control */}
        {expanded ? (
          <div className="h-16 shrink-0 border-b border-hairline px-3 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={onSelectHome}
              className={`flex min-w-0 items-center gap-2.5 rounded-[4px] py-1 pr-1 hover:opacity-85 ${UI_INTERACTION.focusButton}`}
            >
              <ReservedFourColorBrandMark />
              <div className="min-w-0 text-left">
                <div className="font-google-display text-[17px] font-medium tracking-[-0.25px] text-ink leading-tight truncate">
                  RUBE POS
                </div>
                <div className="text-[11px] text-ink-muted leading-none truncate">
                  {profileBadge} · {fiscal.countryCode} {fiscal.currencySymbol}
                </div>
              </div>
            </button>

            <button
              type="button"
              aria-expanded={true}
              aria-label={t('nav.collapseSidebar')}
              title={t('nav.collapseSidebar')}
              onClick={onToggleExpanded}
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-ink-muted hover:bg-surface-1 hover:text-ink ${UI_INTERACTION.focusButton}`}
            >
              <PanelLeftClose className="h-[18px] w-[18px]" aria-hidden="true" />
            </button>
          </div>
        ) : (
          <div className="shrink-0 border-b border-hairline py-3 px-2 flex flex-col items-center gap-2">
            <button
              type="button"
              onClick={onSelectHome}
              aria-label={`RUBE POS (${profileBadge} · ${fiscal.countryCode} ${fiscal.currencySymbol})`}
              onMouseEnter={(e) =>
                showRailTooltip(
                  e.currentTarget,
                  'RUBE POS',
                  `${profileBadge} · ${fiscal.countryCode} ${fiscal.currencySymbol}`
                )
              }
              onMouseLeave={hideRailTooltip}
              onFocus={(e) =>
                showRailTooltip(
                  e.currentTarget,
                  'RUBE POS',
                  `${profileBadge} · ${fiscal.countryCode} ${fiscal.currencySymbol}`
                )
              }
              onBlur={hideRailTooltip}
              className={`flex h-10 w-10 items-center justify-center rounded-full hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
            >
              <ReservedFourColorBrandMark />
            </button>

            <button
              type="button"
              aria-expanded={false}
              aria-label={t('nav.expandSidebar')}
              onClick={onToggleExpanded}
              onMouseEnter={(e) => showRailTooltip(e.currentTarget, t('nav.expandSidebar'))}
              onMouseLeave={hideRailTooltip}
              onFocus={(e) => showRailTooltip(e.currentTarget, t('nav.expandSidebar'))}
              onBlur={hideRailTooltip}
              className={`flex h-9 w-10 items-center justify-center rounded-[48px] border border-hairline bg-surface-1/80 text-ink-soft hover:border-primary hover:bg-primary-soft/60 hover:text-primary-dark ${UI_INTERACTION.focusButton}`}
            >
              <PanelLeftOpen className="h-[18px] w-[18px]" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Primary Workspace Links */}
        <nav
          aria-label={t('nav.mainNavAria')}
          className="flex-1 overflow-y-auto overflow-x-hidden py-3 px-2"
        >
          {renderNavButtons(expanded)}
        </nav>

        {/* Bottom Utility Stack */}
        {renderUtilityStack(expanded)}
      </aside>

      {/* ================================================================= */}
      {/* FLOATING RAIL TOOLTIP (Fixed viewport coords: never clipped)      */}
      {/* ================================================================= */}
      {!expanded && tooltip && !railPopover && (
        <div
          aria-hidden="true"
          style={{ top: tooltip.top, left: tooltip.left }}
          className="hidden md:flex pointer-events-none fixed z-50 -translate-y-1/2 items-center gap-2 rounded-[6px] bg-ink px-3 py-1.5 text-xs text-white whitespace-nowrap"
        >
          <span className="font-google-display font-medium">{tooltip.label}</span>
          {tooltip.sublabel && (
            <span className="rounded-[48px] bg-white/15 px-1.5 py-0.5 text-[10px] text-white/90 tabular-nums-google">
              {tooltip.sublabel}
            </span>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* FLOATING RAIL POPOVER (Language / Multi-Outlet in Icon Rail mode) */}
      {/* ================================================================= */}
      {!expanded && railPopover && (
        <div
          ref={popoverRef}
          role="dialog"
          aria-label={
            railPopover.kind === 'locale' ? t('nav.languageLabel') : t('nav.selectOutletAria')
          }
          style={{ bottom: railPopover.bottom, left: railPopover.left }}
          className="hidden md:block fixed z-50 min-w-[190px] max-w-[260px] rounded-xl border border-hairline/90 bg-canvas p-1.5 shadow-xl"
        >
          {railPopover.kind === 'locale' ? (
            <div className="space-y-0.5">
              <div className="px-2.5 py-1 text-[11px] font-medium text-ink-muted">
                {t('nav.languageLabel')}
              </div>
              {LOCALE_OPTIONS.map((opt) => {
                const active = activeUiLocale === opt.code;
                return (
                  <button
                    key={opt.code}
                    type="button"
                    onClick={() => {
                      onChangeUiLocale(opt.code);
                      setRailPopover(null);
                    }}
                    className={`flex h-9 w-full items-center justify-between gap-2 rounded-[6px] px-2.5 text-left text-xs ${UI_INTERACTION.focusButton} ${
                      active
                        ? 'bg-primary-soft text-primary-dark font-medium'
                        : 'text-ink hover:bg-surface-1'
                    }`}
                  >
                    <span>{opt.fullLabel}</span>
                    {active && <Check className="h-3.5 w-3.5 text-primary shrink-0" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="space-y-0.5">
              <div className="px-2.5 py-1 text-[11px] font-medium text-ink-muted">
                {t('nav.selectOutletAria')}
              </div>
              {bootstrap.outlets.map((o) => {
                const active = activeOutletId === o.id;
                return (
                  <button
                    key={o.id}
                    type="button"
                    disabled={!canSwitchOutlet}
                    onClick={() => {
                      onSwitchOutlet(o.id);
                      setRailPopover(null);
                    }}
                    className={`flex h-9 w-full items-center justify-between gap-2 rounded-[6px] px-2.5 text-left text-xs ${UI_INTERACTION.focusButton} ${
                      active
                        ? 'bg-primary-soft text-primary-dark font-medium'
                        : 'text-ink hover:bg-surface-1'
                    }`}
                  >
                    <span className="truncate">
                      {o.code} · {o.name}
                    </span>
                    {active && <Check className="h-3.5 w-3.5 text-primary shrink-0" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* MOBILE COMPACT TOP BAR + SLIDE-OVER DRAWER (< md)                 */}
      {/* ================================================================= */}
      <header
        inert={inert ? true : undefined}
        className={`md:hidden sticky z-30 h-14 border-b border-hairline bg-canvas px-3 flex items-center justify-between gap-2 ${
          hasUpsBanner ? 'top-[38px]' : 'top-0'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <button
            ref={mobileTriggerRef}
            type="button"
            aria-expanded={mobileOpen}
            aria-label={t('nav.openMobileMenu')}
            onClick={() => onSetMobileOpen(true)}
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-ink hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
          >
            <Menu className="h-5 w-5" aria-hidden="true" />
          </button>
          <ReservedFourColorBrandMark />
          <div className="min-w-0">
            <div className="font-google-display text-[15px] font-medium text-ink truncate leading-tight">
              {activeNavItem?.label ?? 'RUBE POS'}
            </div>
            <div className="text-[10px] text-ink-muted truncate leading-none">
              RUBE POS · {fiscal.countryCode} {fiscal.currencySymbol}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onOpenPinModal}
            aria-label={staffAriaLabel}
            className={`flex h-9 items-center gap-1.5 rounded-[48px] border border-hairline bg-canvas px-2.5 text-xs font-medium text-ink hover:border-primary ${UI_INTERACTION.focusButton}`}
          >
            <UserCheck className="h-3.5 w-3.5 text-primary shrink-0" aria-hidden="true" />
            <span className="max-w-[72px] truncate">
              {isTerminalLocked ? t('nav.lockedTerminal') : activeUser.displayName}
            </span>
          </button>
          <button
            type="button"
            onClick={onLockTerminal}
            aria-label={t('nav.lockTerminalTitle')}
            className={`flex h-9 w-9 items-center justify-center rounded-full border border-hairline bg-canvas text-ink-muted hover:border-ink hover:text-ink ${UI_INTERACTION.focusButton}`}
          >
            <Lock className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </header>

      {mobileOpen && (
        <div
          className="md:hidden fixed inset-0 z-40 flex bg-black/45"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              onSetMobileOpen(false);
            }
          }}
        >
          <div
            ref={mobileDrawerRef}
            role="dialog"
            aria-modal="true"
            aria-label={t('nav.mobileNavAria')}
            tabIndex={-1}
            className="flex h-dvh w-[280px] max-w-[85vw] flex-col justify-between border-r border-hairline bg-canvas focus:outline-none"
          >
            <div className="h-14 shrink-0 border-b border-hairline px-3.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <ReservedFourColorBrandMark />
                <div className="min-w-0">
                  <div className="font-google-display text-[16px] font-medium text-ink leading-tight truncate">
                    RUBE POS
                  </div>
                  <div className="text-[11px] text-ink-muted leading-none truncate">
                    {profileBadge} · {fiscal.countryCode} {fiscal.currencySymbol}
                  </div>
                </div>
              </div>

              <button
                type="button"
                aria-label={t('nav.closeMobileMenu')}
                onClick={() => onSetMobileOpen(false)}
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-ink-muted hover:bg-surface-1 hover:text-ink ${UI_INTERACTION.focusButton}`}
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <nav aria-label={t('nav.mobileNavAria')} className="flex-1 overflow-y-auto py-3 px-2.5">
              {renderNavButtons(true, () => onSetMobileOpen(false))}
            </nav>

            {renderUtilityStack(true, () => onSetMobileOpen(false))}
          </div>
        </div>
      )}
    </>
  );
};
