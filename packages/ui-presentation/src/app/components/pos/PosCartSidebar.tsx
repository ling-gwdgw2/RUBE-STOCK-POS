/**
 * RUBE-STOCK-POS v3.1 Modular POS Sub-Component: PosCartSidebar
 * Extracted from PosRegisterWorkspace.tsx (Stage R4).
 */

import { UI_INTERACTION } from '../ui/UiPrimitives.tsx';
import { Printer, CheckCircle2, X, Lock, RefreshCw, PauseCircle, ScanBarcode, AlertTriangle, SlidersHorizontal, Minus, Check, Plus, Trash2, Tag, Banknote, Layers, QrCode } from 'lucide-react';
import { type CheckoutOrderRequest, type ConstructionPaymentTermsMode, type TaxMode, type ActiveHeldBillMeta, type BootstrapPayload, type CartItem, type CatalogVariantDetailDto, type HeldBillRecordDto, type ModifierDto, type PrintedReceiptPreview, type StaffUserDto, type ModifierGroupWithItemsDto } from '../../types.ts';
import { formatMilliUnitsToQtyString, parseDecimalStringToScaledInt } from '../../../../../shared-contracts/src/fixed-point.ts';
import { canApproveVoidWithoutOverride } from '../../utils/rbac.ts';
import React, { type Dispatch, type SetStateAction, type RefObject } from 'react';
import { type FiscalConfigDto } from '../../../../../shared-contracts/src/currency.ts';
import { useI18n } from '../../i18n/index.tsx';
import { applyManualQtyToCartLines, getCartLineDisplayQtyMilli, toPersistedHeldBillCart } from './pos-cart-helpers.ts';
import type { OrderTypeOption } from '../../utils/profile-domain.ts';

export type ComputedCartLineSummary = CartItem & {
  mods: ModifierDto[];
  effectiveUnitSatang: number;
  lineTotalSatang: number;
};

export interface PosCartSummaryDto {
  lines: ComputedCartLineSummary[];
  totalItemUnitsCount: number;
  subtotalSatang: number;
  cuttingFeeTotalSatang: number;
  deliveryFeeSatang: number;
  deliveryFeeTaxable: boolean;
  discountSatang: number;
  netBeforeTaxSatang: number;
  taxSatang: number;
  totalSatang: number;
  paymentTermsMode: ConstructionPaymentTermsMode;
  payableNowSatang: number;
  cashPayableTotalSatang: number;
  cashPayableNowSatang: number;
  cashRoundingDiscountSatang: number;
  cashNetBeforeTaxSatang: number;
  cashTaxSatang: number;
  arBalanceSatang: number;
}

export interface LastCompletedSaleSummaryDto {
  salesOrderId?: string | undefined;
  receiptNumber: string;
  abbTaxInvoiceNo: string;
  totalSatang: number;
  tenderedSatang?: number | undefined;
  changeGivenSatang: number;
  paymentLabel: string;
  spoolStatus: string;
  isFullTaxInvoice?: boolean | undefined;
}

export interface PosCartSidebarProps {
  activeHeldBillMeta: ActiveHeldBillMeta | null;
  allowedOrderTypes: OrderTypeOption[];
  bootstrap: BootstrapPayload;
  cart: CartItem[];
  cartSummary: PosCartSummaryDto;
  currentUser: StaffUserDto;
  discountInput: string;
  discountInputRef: RefObject<HTMLInputElement | null>;
  discountMode: "BAHT" | "PERCENT";
  editingCartKey: string | null;
  editingQtyInput: string;
  executeFinalCheckout: (method: "CASH" | "PROMPTPAY_QR" | "CARD" | "SPLIT", verifiedSlipRaw?: string | undefined, instantExactCash?: boolean) => Promise<void>;
  fiscal: FiscalConfigDto;
  getLineLockedMinMilli: (line: CartItem) => number;
  handleHoldCurrentBill: () => Promise<void>;
  handleOpenCartLineModifierEditor: (line: CartItem) => void;
  handleOpenVoidHeldBillModal: (held: HeldBillRecordDto) => void;
  handleReleaseActiveHeldBill: () => Promise<void>;
  handleRequestReduceOrRemoveCartLine: (line: CartItem, nextQuantityMilli: number) => void;
  handleSyncUpdatedHeldBillFromServer: () => void;
  hasLockedHeldLines: boolean;
  heldBillHasNewerServerVersion: boolean;
  heldBills: HeldBillRecordDto[];
  isLaos: boolean;
  lastCompletedSaleSummary: LastCompletedSaleSummaryDto | null;
  lastPrintedReceipt: PrintedReceiptPreview | null;
  onPrintLastA4Inv?: ((salesOrderId: string) => void) | undefined;
  onResetConstructionDraft?: (() => void) | undefined;
  onToast: (msg: string, tone?: "success" | "warn" | "error" | undefined) => void;
  openCheckoutModal: (initialTab: "CASH" | "PROMPTPAY_QR" | "CARD" | "SPLIT") => Promise<void>;
  orderRefMeta: { ariaLabel: string; placeholder: string; };
  orderType: "RETAIL" | "DINE_IN" | "TAKEAWAY" | "DELIVERY";
  outletId: string;
  processingCheckout: boolean;
  queueOrTableLabel: string;
  resolveVariantModifierGroups: (variant: CatalogVariantDetailDto | null | undefined) => ModifierGroupWithItemsDto[];
  setCart: Dispatch<SetStateAction<CartItem[]>>;
  setConfirmAction: Dispatch<SetStateAction<{ title: string; description: string; confirmLabel: string; tone: "danger" | "primary"; onConfirm: () => void | Promise<void>; } | null>>;
  setDiscountInput: Dispatch<SetStateAction<string>>;
  setDiscountMode: Dispatch<SetStateAction<"BAHT" | "PERCENT">>;
  setEditingCartKey: Dispatch<SetStateAction<string | null>>;
  setEditingQtyInput: Dispatch<SetStateAction<string>>;
  setLastCompletedSaleSummary: Dispatch<SetStateAction<LastCompletedSaleSummaryDto | null>>;
  setOrderType: Dispatch<SetStateAction<"RETAIL" | "DINE_IN" | "TAKEAWAY" | "DELIVERY">>;
  setQueueOrTableLabel: Dispatch<SetStateAction<string>>;
  setReceiptModalOpen: Dispatch<SetStateAction<boolean>>;
  setTaxMode: Dispatch<SetStateAction<TaxMode>>;
  taxMode: TaxMode;
  uid: string;
  vatDisplayName: string;
}

export const PosCartSidebar: React.FC<PosCartSidebarProps> = ({
  activeHeldBillMeta,
  allowedOrderTypes,
  bootstrap,
  cart,
  cartSummary,
  currentUser,
  discountInput,
  discountInputRef,
  discountMode,
  editingCartKey,
  editingQtyInput,
  executeFinalCheckout,
  fiscal,
  getLineLockedMinMilli,
  handleHoldCurrentBill,
  handleOpenCartLineModifierEditor,
  handleOpenVoidHeldBillModal,
  handleReleaseActiveHeldBill,
  handleRequestReduceOrRemoveCartLine,
  handleSyncUpdatedHeldBillFromServer,
  hasLockedHeldLines,
  heldBillHasNewerServerVersion,
  heldBills,
  isLaos,
  lastCompletedSaleSummary,
  lastPrintedReceipt,
  onPrintLastA4Inv,
  onResetConstructionDraft,
  onToast,
  openCheckoutModal,
  orderRefMeta,
  orderType,
  outletId,
  processingCheckout,
  queueOrTableLabel,
  resolveVariantModifierGroups,
  setCart,
  setConfirmAction,
  setDiscountInput,
  setDiscountMode,
  setEditingCartKey,
  setEditingQtyInput,
  setLastCompletedSaleSummary,
  setOrderType,
  setQueueOrTableLabel,
  setReceiptModalOpen,
  setTaxMode,
  taxMode,
  uid,
  vatDisplayName,
}) => {
  const { money, pick, t } = useI18n();
  const isUpsWriteLocked = bootstrap.upsBanner?.severity === 'CRITICAL_LOW_BATTERY_LOCK';
  return (
      <aside className="lg:col-span-5 xl:col-span-4 lg:sticky lg:top-[var(--rube-sticky-top,16px)] lg:h-[calc(100dvh-6.25rem)] flex flex-col">
        <div className="rube-card-elevated rounded-2xl flex flex-col flex-1 min-h-0 overflow-hidden">
          {/* 1. REFINED DARK CARBON HERO BAND (`#111318`, compact height so CTA dock fits 900px viewport) */}
          <div className="shrink-0 bg-hero px-5 py-4 text-white">
            <div className="flex items-center justify-between text-xs text-white/75">
              <span className="font-google-display uppercase tracking-[0.5px] text-white/80">
                {t('pos.netPayable')} · {cartSummary.totalItemUnitsCount} {t('pos.itemsUnit')}
              </span>
              {lastPrintedReceipt && (
                <button
                  type="button"
                  onClick={() => setReceiptModalOpen(true)}
                  className={`inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-white/5 px-3 py-1 font-google-display text-xs text-white hover:border-white hover:bg-white/15 ${UI_INTERACTION.focusButton}`}
                >
                  <Printer className="h-3.5 w-3.5" /> {pick('ใบเสร็จล่าสุด', 'ໃບບິນຫຼ້າສຸດ', 'Last Receipt')}
                </button>
              )}
            </div>

            <div className="mt-1.5 font-google-display text-[34px] sm:text-[40px] font-semibold leading-[40px] sm:leading-[46px] tracking-[-0.5px] text-white tabular-nums-google">
              {money(cartSummary.totalSatang)}
            </div>
            {cartSummary.paymentTermsMode !== 'IMMEDIATE' && cartSummary.totalSatang > 0 && (
              <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-white/85 tabular-nums-google">
                <span>
                  {cartSummary.paymentTermsMode === 'CREDIT_AR'
                    ? pick(
                        `ชำระวันนี้: ${money(0)} (เครดิต AR)`,
                        `ຊຳລະວັນນີ້: ${money(0)} (ເຄຣດິດ AR)`,
                        `Due Today: ${money(0)} (Credit AR)`
                      )
                    : `${pick('มัดจำวันนี้', 'ມັດຈຳວັນນີ້', 'Deposit Today')}: ${money(cartSummary.payableNowSatang)}`}
                </span>
                <span>
                  {pick('คงค้าง AR', 'ຄົງຄ້າງ AR', 'AR Balance')}: {money(cartSummary.arBalanceSatang)}
                </span>
              </div>
            )}

            {/* Order Context Controls on Hero Band (Strictly Scoped to Active Shop Profile) */}
            <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2">
              <select
                aria-label={pick('รูปแบบออเดอร์', 'ຮູບແບບອໍເດີ', 'Order type')}
                value={orderType}
                onChange={(e) => setOrderType(e.target.value as CheckoutOrderRequest['orderType'])}
                className="h-9 rounded-lg border border-white/20 bg-white/10 px-2.5 text-xs font-medium text-white transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-primary cursor-pointer"
              >
                {allowedOrderTypes.map((opt) => (
                  <option key={opt.value} value={opt.value} className="bg-canvas text-ink">
                    {opt.label}
                  </option>
                ))}
              </select>

              <input
                type="text"
                aria-label={orderRefMeta.ariaLabel}
                value={queueOrTableLabel}
                onChange={(e) => setQueueOrTableLabel(e.target.value)}
                placeholder={orderRefMeta.placeholder}
                className="h-9 rounded-lg border border-white/20 bg-white/10 px-2.5 text-xs text-white placeholder:text-white/60 transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-primary"
              />
            </div>
          </div>

          {/* 1.5 NON-BLOCKING POST-CHECKOUT CHANGE BANNER (auto-clears on next scan) */}
          {cartSummary.lines.length === 0 && lastCompletedSaleSummary && (
            <div
              role="status"
              aria-live="polite"
              className="shrink-0 border-b border-success/25 bg-success-soft/75 px-4 py-3 space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-success">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>
                    {pick('ปิดบิลสำเร็จ', 'ປິດບິນສຳເລັດ', 'Sale Completed')} ·{' '}
                    {lastCompletedSaleSummary.abbTaxInvoiceNo}
                  </span>
                </span>
                <button
                  type="button"
                  aria-label={pick('ปิดแถบสรุปเงินทอน', 'ປິດແຖບສະຫຼຸບເງິນທອນ', 'Dismiss change summary')}
                  onClick={() => setLastCompletedSaleSummary(null)}
                  className={`flex h-8 w-8 items-center justify-center rounded-full text-ink-muted hover:bg-canvas hover:text-ink ${UI_INTERACTION.focusButton}`}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {lastCompletedSaleSummary.changeGivenSatang > 0 ? (
                <div className="rounded-xl border border-success/25 bg-canvas px-3.5 py-2.5 flex items-baseline justify-between gap-2">
                  <span className="text-xs font-medium text-ink-soft">{t('pos.changeLabel')}</span>
                  <span className="font-google-display text-[26px] sm:text-[28px] font-semibold leading-none tracking-[-0.4px] text-success tabular-nums-google">
                    {money(lastCompletedSaleSummary.changeGivenSatang)}
                  </span>
                </div>
              ) : (
                <div className="text-xs text-ink-soft tabular-nums-google">
                  {pick('รับชำระครบถ้วน', 'ຮັບຊຳລະຄົບຖ້ວນ', 'Paid in full')}{' '}
                  {money(lastCompletedSaleSummary.totalSatang)} ({lastCompletedSaleSummary.paymentLabel})
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px] text-ink-muted">
                <span>
                  {pick(
                    'ยิงบาร์โค้ดหรือแตะสินค้าชิ้นถัดไปเพื่อเริ่มบิลใหม่ทันที',
                    'ຍິງບາໂຄດ ຫຼື ແຕະສິນຄ້າຊິ້ນຕໍ່ໄປເພື່ອເລີ່ມບິນໃໝ່ທັນທີ',
                    'Scan or tap next item to start a new order'
                  )}
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {lastCompletedSaleSummary.isFullTaxInvoice &&
                    lastCompletedSaleSummary.salesOrderId &&
                    onPrintLastA4Inv && (
                      <button
                        type="button"
                        onClick={() => onPrintLastA4Inv(lastCompletedSaleSummary.salesOrderId!)}
                        className={`inline-flex items-center gap-1 rounded-full border border-primary bg-primary px-3 py-1 text-xs font-medium text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                      >
                        <Printer className="h-3 w-3" />{' '}
                        {pick('พิมพ์ A4 INV', 'ພິມ A4 INV', 'Print A4 INV')}
                      </button>
                    )}
                  <button
                    type="button"
                    onClick={() => setReceiptModalOpen(true)}
                    className={`inline-flex items-center gap-1 rounded-full border border-primary/40 bg-canvas px-3 py-1 text-xs font-medium text-primary-dark hover:border-primary hover:bg-primary-soft/40 ${UI_INTERACTION.focusButton}`}
                  >
                    <Printer className="h-3 w-3" />{' '}
                    {pick('ดูใบเสร็จ / พิมพ์ซ้ำ', 'ເບິ່ງໃບບິນ / ພິມຊ້ຳ', 'View / Reprint Receipt')}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* 1.8 ACTIVE HELD BILL PROTECTION STATUS STRIP */}
          {activeHeldBillMeta && (
            <div className="shrink-0 border-b border-primary/25 bg-primary-soft/60 px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <Lock className="h-3.5 w-3.5 text-primary-dark shrink-0" />
                <div className="min-w-0">
                  <span className="font-medium text-primary-dark">
                    {pick('กำลังคิดเงินบิลพัก', 'ກຳລັງຄິດເງິນບິນພັກ', 'Settling Held Bill')}:{' '}
                    {activeHeldBillMeta.referenceLabel}
                  </span>
                  <span className="text-ink-soft ml-1.5">
                    ·{' '}
                    {pick(
                      'รายการเดิมถูกล็อก (ลด/ลบต้องใช้ PIN ผู้จัดการ)',
                      'ລາຍການເດີມຖືກລັອກ (ຫຼຸດ/ລຶບຕ້ອງໃຊ້ PIN ຜູ້ຈັດການ)',
                      'Original lines locked (reduction/removal requires Manager PIN)'
                    )}
                  </span>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {heldBillHasNewerServerVersion && (
                  <button
                    type="button"
                    onClick={handleSyncUpdatedHeldBillFromServer}
                    className={`inline-flex items-center gap-1 rounded-[48px] bg-primary px-3 py-1 text-[11px] font-medium text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                  >
                    <RefreshCw className="h-3 w-3" />
                    <span>
                      {bootstrap.featureFlags.enableGuestQrOrdering
                        ? pick('ดึงออเดอร์ QR ล่าสุด', 'ດຶງອໍເດີ QR ຫຼ້າສຸດ', 'Sync Latest QR Orders')
                        : pick('ดึงข้อมูลบิลล่าสุด', 'ດຶງຂໍ້ມູນບິນຫຼ້າສຸດ', 'Sync Latest Bill')}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleReleaseActiveHeldBill()}
                  className={`inline-flex items-center gap-1 rounded-[48px] border border-primary/40 bg-canvas px-3 py-1 text-[11px] font-medium text-primary-dark hover:border-primary ${UI_INTERACTION.focusButton}`}
                >
                  <PauseCircle className="h-3 w-3" />
                  <span>{pick('วางกลับเข้าบิลพัก', 'ວາງກັບຄືນບິນພັກ', 'Return to Held Bills')}</span>
                </button>
              </div>
            </div>
          )}

          {/* 2. SCROLLABLE CART LINE ITEMS (flex-1 min-h-0 so Checkout CTA Dock is ALWAYS visible) */}
          <div className="flex-1 min-h-[140px] lg:min-h-0 overflow-y-auto divide-y divide-hairline/70 bg-canvas">
            {cartSummary.lines.length === 0 ? (
              <div className="py-10 px-5 text-center flex flex-col items-center justify-center h-full">
                <ScanBarcode className="h-8 w-8 text-ink-muted/75 mx-auto mb-2" aria-hidden="true" />
                <p className="font-google-display text-[16px] font-semibold text-ink">
                  {t('pos.readyForOrder')}
                </p>
                <p className="text-xs text-ink-muted mt-1">
                  {t('pos.readyForOrderHint')}
                </p>
              </div>
            ) : (
              cartSummary.lines.map((line) => {
                const isEditingQty = editingCartKey === line.cartKey;
                const minLockedMilli = getLineLockedMinMilli(line);
                const isLineLocked = minLockedMilli > 0;
                const displayQtyMilli = getCartLineDisplayQtyMilli(line);
                const displayUomName = line.uomPackId
                  ? (line.soldUomName || line.unitName)
                  : line.unitName;
                const baseVariant = bootstrap.catalogDetailed.find((v) => v.id === line.variantId);
                const baseUnitName = baseVariant?.unitName ?? line.unitName;
                return (
                  <div key={line.cartKey} className="px-5 py-3.5 hover:bg-surface-1 transition-colors duration-150">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              if (isEditingQty) {
                                setEditingCartKey(null);
                              } else {
                                setEditingCartKey(line.cartKey);
                                setEditingQtyInput(
                                  line.isWeightedScale || displayQtyMilli % 1000 !== 0
                                    ? formatMilliUnitsToQtyString(displayQtyMilli)
                                    : String(Math.round(displayQtyMilli / 1000))
                                );
                              }
                            }}
                            className={`font-google-display text-[16px] font-medium text-ink hover:text-primary text-left rounded-[4px] ${UI_INTERACTION.focusButton}`}
                          >
                            {line.itemName}
                          </button>
                          {isLineLocked && (
                            <span
                              title={
                                bootstrap.profile === 'RETAIL'
                                  ? pick(
                                      'รายการนี้ถูกบันทึกในบิลพักแล้ว — เพิ่มจำนวนได้ แต่ลด/ลบต้องใช้ PIN ผู้จัดการ',
                                      'ລາຍການນີ້ຖືກບັນທຶກໃນບິນພັກແລ້ວ — ເພີ່ມຈຳນວນໄດ້ ແຕ່ຫຼຸດ/ລຶບຕ້ອງໃຊ້ PIN ຜູ້ຈັດການ',
                                      'Locked held-bill line — extra units can be added, but reducing/removing requires Manager PIN'
                                    )
                                  : bootstrap.profile === 'CONSTRUCTION'
                                    ? pick(
                                        'รายการนี้ถูกบันทึกในบิลพัก/ส่งลานจัดวัสดุแล้ว — เพิ่มจำนวนได้ แต่ลด/ลบต้องใช้ PIN ผู้จัดการ',
                                        'ລາຍການນີ້ຖືກບັນທຶກໃນບິນພັກ/ສົ່ງລານຈັດວັດສະດຸແລ້ວ — ເພີ່ມຈຳນວນໄດ້ ແຕ່ຫຼຸດ/ລຶບຕ້ອງໃຊ້ PIN ຜູ້ຈັດການ',
                                        'Locked held/yard line — extra units can be added, but reducing/removing requires Manager PIN'
                                      )
                                    : pick(
                                        'รายการนี้ถูกบันทึกในบิลพัก/ส่งครัวแล้ว — เพิ่มจำนวนได้ แต่ลด/ลบต้องใช้ PIN ผู้จัดการ',
                                        'ລາຍການນີ້ຖືກບັນທຶກໃນບິນພັກ/ສົ່ງຄົວແລ້ວ — ເພີ່ມຈຳນວນໄດ້ ແຕ່ຫຼຸດ/ລຶບຕ້ອງໃຊ້ PIN ຜູ້ຈັດການ',
                                        'Locked held/KDS line — extra units can be added, but reducing/removing requires Manager PIN'
                                      )
                              }
                              className="inline-flex items-center gap-1 rounded-[4px] border border-primary/30 bg-primary-soft px-1.5 py-0.5 text-[10px] font-medium text-primary-dark"
                            >
                              <Lock className="h-2.5 w-2.5" />
                              <span>
                                {line.kdsDispatched && bootstrap.featureFlags.enableKitchenDisplaySystem
                                  ? bootstrap.profile === 'CONSTRUCTION'
                                    ? pick('ส่งลานจัดวัสดุ', 'ສົ່ງລານຈັດວັດສະດຸ', 'Sent to Yard')
                                    : pick('ส่งครัว KDS', 'ສົ່ງຄົວ KDS', 'Sent to KDS')
                                  : pick('บิลพัก', 'ບິນພັກ', 'Held Bill')}
                              </span>
                            </span>
                          )}
                          {line.unavailableReason && (
                            <span className="inline-flex items-center gap-1 rounded-[4px] border border-danger/40 bg-danger-soft px-1.5 py-0.5 text-[10px] font-medium text-danger">
                              <AlertTriangle className="h-2.5 w-2.5" />
                              <span>
                                {line.unavailableReason === 'ITEM_INACTIVE'
                                  ? pick('พักขาย/ถูกลบ (ใช้ PIN ลบ)', 'ພັກຂາຍ/ຖືກລຶບ (ໃຊ້ PIN ລຶບ)', 'Paused/Deleted (PIN Void)')
                                  : pick('ตัวเลือกเสริมถูกลบ (ใช้ PIN ลบ)', 'ຕົວເລືອກເສີມຖືກລຶບ (ໃຊ້ PIN ລຶບ)', 'Modifier Deleted (PIN Void)')}
                              </span>
                            </span>
                          )}
                        </div>

                        {(line.mods.length > 0 ||
                          (!isLineLocked &&
                            bootstrap.featureFlags.enableRoleBasedModifiers &&
                            resolveVariantModifierGroups(
                              bootstrap.catalogDetailed.find((v) => v.id === line.variantId)
                            ).length > 0)) && (
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            {line.mods.map((m) => (
                              <span
                                key={m.id}
                                className="rounded-[4px] border border-hairline bg-surface-1 px-2 py-0.5 text-xs text-ink-muted"
                              >
                                {m.name}
                                {m.priceDeltaSatang > 0
                                  ? ` +${money(m.priceDeltaSatang)}`
                                  : ''}
                              </span>
                            ))}
                            {!isLineLocked &&
                              bootstrap.featureFlags.enableRoleBasedModifiers &&
                              resolveVariantModifierGroups(
                                bootstrap.catalogDetailed.find((v) => v.id === line.variantId)
                              ).length > 0 && (
                                <button
                                  type="button"
                                  onClick={() => handleOpenCartLineModifierEditor(line)}
                                  className={`inline-flex items-center gap-1 rounded-[48px] border border-hairline bg-canvas px-2.5 py-0.5 text-[11px] font-medium text-primary hover:border-primary hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
                                >
                                  <SlidersHorizontal className="h-3 w-3" />
                                  <span>{pick('แก้ตัวเลือก', 'ແກ້ຕົວເລືອກ', 'Edit Options')}</span>
                                </button>
                              )}
                          </div>
                        )}

                        {line.scaleBadgeText && (
                          <div className="mt-1 text-xs text-primary-hover">{line.scaleBadgeText}</div>
                        )}
                        {line.uomPackId && (
                          <div className="mt-0.5 text-[11px] font-mono text-primary-dark">
                            = {formatMilliUnitsToQtyString(line.quantityMilli, baseUnitName)}
                          </div>
                        )}
                        {((line.cuttingFeeSatang && line.cuttingFeeSatang > 0) || line.cutInstructions) && (
                          <div className="mt-0.5 text-[11px] text-ink-soft">
                            {line.cutInstructions ? `${line.cutInstructions} ` : ''}
                            {line.cuttingFeeSatang && line.cuttingFeeSatang > 0
                              ? `(${pick('ค่าตัด', 'ຄ່າຕັດ', 'Cut')} +${money(line.cuttingFeeSatang)})`
                              : ''}
                          </div>
                        )}
                      </div>

                      <div className="text-right shrink-0 tabular-nums-google">
                        <div className="font-google-display text-[18px] font-normal text-ink">
                          {money(line.lineTotalSatang)}
                        </div>
                        <div className="text-xs text-ink-muted">
                          @{money(line.effectiveUnitSatang)}/{displayUomName}
                        </div>
                      </div>
                    </div>

                    {/* 44x44px Accessible Touch Target Steppers */}
                    <div className="mt-2.5 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          aria-label={pick(
                            `ลดจำนวน ${line.itemName}`,
                            `ຫຼຸດຈຳນວນ ${line.itemName}`,
                            `Decrease quantity of ${line.itemName}`
                          )}
                          title={
                            isLineLocked && line.quantityMilli <= minLockedMilli
                              ? pick(
                                'ลดต่ำกว่ายอดที่พักไว้ต้องใช้ PIN ผู้จัดการ',
                                'ຫຼຸດຕ່ຳກວ່າຍອດທີ່ພັກໄວ້ຕ້ອງໃຊ້ PIN ຜູ້ຈັດການ',
                                'Reducing below held quantity requires Manager PIN'
                              )
                              : pick(
                                `ลดจำนวน ${line.itemName}`,
                                `ຫຼຸດຈຳນວນ ${line.itemName}`,
                                `Decrease quantity of ${line.itemName}`
                              )
                          }
                          onClick={() => {
                            const step = line.isWeightedScale ? 250 : 1_000;
                            handleRequestReduceOrRemoveCartLine(
                              line,
                              Math.max(0, displayQtyMilli - step)
                            );
                          }}
                          className={`flex h-11 w-11 items-center justify-center rounded-full border border-hairline bg-canvas text-ink hover:border-primary hover:text-primary ${UI_INTERACTION.focusButton}`}
                        >
                          <Minus className="h-4 w-4" />
                        </button>

                        {isEditingQty ? (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              try {
                                const parsedMilli = parseDecimalStringToScaledInt(
                                  editingQtyInput,
                                  3
                                );
                                setEditingCartKey(null);
                                handleRequestReduceOrRemoveCartLine(line, parsedMilli);
                              } catch {
                                onToast(
                                  pick('รูปแบบจำนวนไม่ถูกต้อง', 'ຮູບແບບຈຳນວນບໍ່ຖືກຕ້ອງ', 'Invalid quantity format'),
                                  'error'
                                );
                              }
                            }}
                            className="flex items-center gap-1"
                          >
                            <input
                              type="text"
                              aria-label={pick(
                                `แก้ไขจำนวน ${line.itemName}`,
                                `ແກ້ໄຂຈຳນວນ ${line.itemName}`,
                                `Edit quantity for ${line.itemName}`
                              )}
                              autoFocus
                              value={editingQtyInput}
                              onChange={(e) => setEditingQtyInput(e.target.value)}
                              className={`h-11 w-20 rounded-[4px] border border-primary bg-canvas px-2 text-center text-sm text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
                            />
                            <button
                              type="submit"
                              aria-label={pick(
                                `ยืนยันจำนวน ${line.itemName}`,
                                `ຢືນຢັນຈຳນວນ ${line.itemName}`,
                                `Confirm quantity for ${line.itemName}`
                              )}
                              className={`flex h-11 w-11 items-center justify-center rounded-full bg-primary text-white hover:bg-primary-hover ${UI_INTERACTION.focusButton}`}
                            >
                              <Check className="h-4 w-4" />
                            </button>
                          </form>
                        ) : (
                          <button
                            type="button"
                            title={pick('คลิกเพื่อพิมพ์จำนวนเอง', 'ຄລິກເພື່ອປ້ອນຈຳນວນເອງ', 'Click to enter quantity')}
                            onClick={() => {
                              setEditingCartKey(line.cartKey);
                              setEditingQtyInput(
                                line.isWeightedScale || displayQtyMilli % 1000 !== 0
                                  ? formatMilliUnitsToQtyString(displayQtyMilli)
                                  : String(Math.round(displayQtyMilli / 1000))
                              );
                            }}
                            className={`min-h-[44px] min-w-[78px] rounded-[4px] border border-transparent px-2 py-1 text-center font-google-display text-sm font-medium text-ink hover:border-hairline tabular-nums-google ${UI_INTERACTION.focusButton}`}
                          >
                            {line.isWeightedScale || displayQtyMilli % 1000 !== 0
                              ? formatMilliUnitsToQtyString(displayQtyMilli, displayUomName)
                              : `${Math.round(displayQtyMilli / 1000)} ${displayUomName}`}
                          </button>
                        )}

                        <button
                          type="button"
                          aria-label={pick(
                            `เพิ่มจำนวน ${line.itemName}`,
                            `ເພີ່ມຈຳນວນ ${line.itemName}`,
                            `Increase quantity of ${line.itemName}`
                          )}
                          onClick={() => {
                            const step = line.isWeightedScale ? 250 : 1_000;
                            setCart((prev) =>
                              applyManualQtyToCartLines(
                                prev,
                                line,
                                displayQtyMilli + step,
                                getLineLockedMinMilli
                              )
                            );
                          }}
                          className={`flex h-11 w-11 items-center justify-center rounded-full border border-hairline bg-canvas text-ink hover:border-primary hover:text-primary ${UI_INTERACTION.focusButton}`}
                        >
                          <Plus className="h-4 w-4" />
                        </button>
                      </div>

                      <button
                        type="button"
                        aria-label={
                          isLineLocked
                            ? pick(
                              `ขอยกเลิกรายการ ${line.itemName} (ต้องใช้ PIN ผู้จัดการ)`,
                              `ຂໍຍົກເລີກລາຍການ ${line.itemName} (ຕ້ອງໃຊ້ PIN ຜູ້ຈັດການ)`,
                              `Request removal of ${line.itemName} (Manager PIN required)`
                            )
                            : pick(`ลบ ${line.itemName}`, `ລຶບ ${line.itemName}`, `Remove ${line.itemName}`)
                        }
                        title={
                          isLineLocked
                            ? bootstrap.profile === 'RETAIL'
                              ? pick(
                                  'รายการในบิลพัก — ต้องใช้ PIN ผู้จัดการเพื่อลบออก',
                                  'ລາຍການໃນບິນພັກ — ຕ້ອງໃຊ້ PIN ຜູ້ຈັດການເພື່ອລຶບ',
                                  'Locked held-bill item — removing requires Manager PIN'
                                )
                              : bootstrap.profile === 'CONSTRUCTION'
                                ? pick(
                                    'รายการในบิลพัก/ส่งลานจัดวัสดุแล้ว — ต้องใช้ PIN ผู้จัดการเพื่อลบออก',
                                    'ລາຍການໃນບິນພັກ/ສົ່ງລານຈັດວັດສະດຸແລ້ວ — ຕ້ອງໃຊ້ PIN ຜູ້ຈັດການເພື່ອລຶບ',
                                    'Locked held/yard item — removing requires Manager PIN'
                                  )
                                : pick(
                                    'รายการในบิลพัก/ส่งครัวแล้ว — ต้องใช้ PIN ผู้จัดการเพื่อลบออก',
                                    'ລາຍການໃນບິນພັກ/ສົ່ງຄົວແລ້ວ — ຕ້ອງໃຊ້ PIN ຜູ້ຈັດການເພື່ອລຶບ',
                                    'Locked held/KDS item — removing requires Manager PIN'
                                  )
                            : pick(`ลบ ${line.itemName}`, `ລຶບ ${line.itemName}`, `Remove ${line.itemName}`)
                        }
                        onClick={() => handleRequestReduceOrRemoveCartLine(line, 0)}
                        className={`flex h-11 w-11 items-center justify-center rounded-full ${isLineLocked
                          ? 'text-danger hover:bg-danger-soft'
                          : 'text-ink-muted hover:bg-surface-1 hover:text-ink'
                          } ${UI_INTERACTION.focusButton}`}
                      >
                        {isLineLocked ? <Lock className="h-4 w-4" /> : <Trash2 className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* 3. PINNED FINANCIAL RAIL & CTA DOCK (shrink-0, 100% fits 900px viewport) */}
          <div className="shrink-0 p-3.5 bg-canvas border-t border-hairline/80 space-y-3">
            <div className="rounded-xl bg-primary-soft/75 border border-primary/15 p-3 space-y-2 text-xs text-ink">
              <div className="flex items-center justify-between">
                <span className="text-ink-soft">{t('pos.subtotal')}</span>
                <span className="font-semibold tabular-nums-google">
                  {money(cartSummary.subtotalSatang)}
                </span>
              </div>
              {cartSummary.cuttingFeeTotalSatang > 0 && (
                <div className="flex items-center justify-between text-[11px] text-ink-soft">
                  <span>{pick('รวมค่าบริการตัดในบิล', 'ລວມຄ່າບໍລິການຕັດ', 'Includes Cutting Fees')}</span>
                  <span className="tabular-nums-google">{money(cartSummary.cuttingFeeTotalSatang)}</span>
                </div>
              )}
              {cartSummary.deliveryFeeSatang > 0 && (
                <div className="flex items-center justify-between text-[11px] text-ink-soft">
                  <span>
                    {pick('ค่าขนส่ง', 'ຄ່າຂົນສົ່ງ', 'Delivery Fee')}{' '}
                    {cartSummary.deliveryFeeTaxable
                      ? `(${pick('คิด VAT', 'ຄິດ VAT', 'Taxable')})`
                      : `(${pick('ยกเว้น VAT', 'ຍົກເວັ້ນ VAT', 'Exempt')})`}
                  </span>
                  <span className="font-semibold tabular-nums-google">{money(cartSummary.deliveryFeeSatang)}</span>
                </div>
              )}

              {/* Discount Row with Currency / Percent Toggle */}
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor={`${uid}-discount`}
                  className="text-ink-soft flex items-center gap-1.5 font-medium"
                >
                  <Tag className="h-3.5 w-3.5 text-primary-dark" aria-hidden="true" />
                  {t('pos.discount')}
                </label>
                <div className="flex items-center gap-1.5">
                  <div className="inline-flex rounded-full border border-hairline bg-canvas p-0.5">
                    <button
                      type="button"
                      aria-label={fiscal.currencySymbol}
                      onClick={() => setDiscountMode('BAHT')}
                      className={`min-h-[30px] min-w-[36px] rounded-full px-2.5 text-xs font-semibold ${UI_INTERACTION.focusButton} ${discountMode === 'BAHT'
                        ? 'bg-primary text-white hover:bg-primary-hover'
                        : 'text-ink-muted hover:text-ink'
                        }`}
                    >
                      {fiscal.currencySymbol}
                    </button>
                    <button
                      type="button"
                      aria-label="%"
                      onClick={() => setDiscountMode('PERCENT')}
                      className={`min-h-[30px] min-w-[36px] rounded-full px-2.5 text-xs font-semibold ${UI_INTERACTION.focusButton} ${discountMode === 'PERCENT'
                        ? 'bg-primary text-white hover:bg-primary-hover'
                        : 'text-ink-muted hover:text-ink'
                        }`}
                    >
                      %
                    </button>
                  </div>
                  <input
                    id={`${uid}-discount`}
                    ref={discountInputRef}
                    type="text"
                    aria-label={t('pos.discount')}
                    value={discountInput}
                    onChange={(e) => setDiscountInput(e.target.value)}
                    className={`h-9 w-24 rounded-lg border border-hairline bg-canvas px-2.5 text-right text-sm font-medium text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
                  />
                </div>
              </div>

              {/* Dynamic Country Tax Mode & VAT Readout */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-primary/15 text-[11px] text-ink-soft">
                <select
                  aria-label="Tax Mode"
                  value={taxMode}
                  onChange={(e) => setTaxMode(e.target.value as TaxMode)}
                  className={`rounded-md border border-hairline bg-canvas px-2 py-1 text-[11px] font-medium text-ink ${UI_INTERACTION.focusSelect}`}
                >
                  <option value="INCLUSIVE">
                    {vatDisplayName} {t('pos.taxMode.INCLUSIVE')}
                  </option>
                  <option value="EXCLUSIVE">
                    {vatDisplayName} {t('pos.taxMode.EXCLUSIVE')}
                  </option>
                  <option value="NONE">{t('pos.taxMode.NONE')}</option>
                </select>
                <span className="tabular-nums-google">
                  Net {money(cartSummary.netBeforeTaxSatang)} · {vatDisplayName}{' '}
                  {money(cartSummary.taxSatang)}
                </span>
              </div>
              {isLaos && cartSummary.paymentTermsMode === 'IMMEDIATE' && cartSummary.cashRoundingDiscountSatang > 0 && (
                <div className="flex items-center justify-between text-xs text-primary-dark pt-0.5">
                  <span>
                    {t('pos.cashRounding')} ({fiscal.cashRoundingStepMajor.toLocaleString('en-US')} ₭)
                  </span>
                  <span className="tabular-nums-google font-semibold">
                    -{money(cartSummary.cashRoundingDiscountSatang)} →{' '}
                    {money(cartSummary.cashPayableNowSatang)}
                  </span>
                </div>
              )}
            </div>

            {/* 4. COMPACT 3-ROW PILL CTA DOCK (All buttons visible above fold at 900px) */}
            <div className="space-y-2">
              <button
                type="button"
                disabled={cart.length === 0 || processingCheckout || isUpsWriteLocked}
                onClick={() => void openCheckoutModal('CASH')}
                className={`flex h-12 w-full items-center justify-center gap-2 rounded-full bg-primary px-5 font-google-display text-[15px] font-semibold tracking-[0.2px] text-white shadow-xs hover:bg-primary-hover disabled:opacity-50 disabled:cursor-not-allowed ${UI_INTERACTION.focusButtonPrimary}`}
              >
                <Banknote className="h-5 w-5 shrink-0" aria-hidden="true" />
                <span>
                  {cartSummary.paymentTermsMode === 'CREDIT_AR'
                    ? `${pick('บันทึกบิลเครดิต AR', 'ບັນທຶກບິນເຄຣດິດ AR', 'Post Credit AR')} · ${money(0)} (F10)`
                    : cartSummary.paymentTermsMode === 'DEPOSIT'
                      ? `${pick('รับมัดจำวันนี้', 'ຮັບມັດຈຳວັນນີ້', 'Pay Deposit')} · ${money(cartSummary.payableNowSatang)} (F10)`
                      : `${t('pos.payButton')} · ${money(cartSummary.totalSatang)} (F10)`}
                </span>
              </button>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={
                    cart.length === 0 ||
                    processingCheckout ||
                    isUpsWriteLocked ||
                    cartSummary.paymentTermsMode === 'CREDIT_AR' ||
                    (cartSummary.paymentTermsMode === 'DEPOSIT' &&
                      (cartSummary.payableNowSatang <= 0 ||
                        cartSummary.payableNowSatang >= cartSummary.totalSatang))
                  }
                  onClick={() => void executeFinalCheckout('CASH', undefined, true)}
                  className={`flex h-10 items-center justify-center gap-1.5 rounded-full border border-primary bg-canvas px-2.5 font-google-display text-[11px] xl:text-xs font-semibold text-primary whitespace-nowrap hover:bg-primary-soft/45 disabled:opacity-50 disabled:cursor-not-allowed ${UI_INTERACTION.focusButton}`}
                >
                  <Banknote className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{t('pos.quickCash')}</span>
                </button>

                <button
                  type="button"
                  disabled={cart.length === 0 || processingCheckout || isUpsWriteLocked || cartSummary.payableNowSatang <= 0}
                  onClick={() => void openCheckoutModal('SPLIT')}
                  className={`flex h-10 items-center justify-center gap-1.5 rounded-full border border-hairline bg-canvas px-2.5 font-google-display text-[11px] xl:text-xs font-medium text-ink whitespace-nowrap hover:border-primary hover:text-primary disabled:opacity-50 disabled:cursor-not-allowed ${UI_INTERACTION.focusButton}`}
                >
                  <Layers className="h-3.5 w-3.5 text-primary shrink-0" aria-hidden="true" />
                  <span className="truncate">{t('pos.splitPay')}</span>
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
                <button
                  type="button"
                  disabled={cart.length === 0 || processingCheckout || isUpsWriteLocked || cartSummary.payableNowSatang <= 0}
                  onClick={() => void openCheckoutModal('PROMPTPAY_QR')}
                  className={`flex h-9 items-center justify-center gap-1.5 rounded-full border border-hairline bg-canvas px-2.5 font-google-display text-xs font-medium text-primary hover:border-primary hover:bg-surface-1 disabled:opacity-50 disabled:cursor-not-allowed ${UI_INTERACTION.focusButton}`}
                >
                  <QrCode className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{isLaos ? 'LAOQR' : 'Thai QR'}</span>
                </button>

                <button
                  type="button"
                  disabled={isUpsWriteLocked}
                  onClick={() => void handleHoldCurrentBill()}
                  className={`flex h-9 items-center justify-center gap-1.5 rounded-full border border-hairline bg-canvas px-2.5 font-google-display text-xs font-medium text-primary hover:border-primary hover:bg-surface-1 disabled:opacity-50 disabled:cursor-not-allowed ${UI_INTERACTION.focusButton}`}
                >
                  <PauseCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    {t('pos.holdBill').replace(' (F8)', '')}{' '}
                    {heldBills.length > 0 ? `(${heldBills.length})` : '(F8)'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={cart.length === 0}
                  onClick={() => {
                    if (hasLockedHeldLines) {
                      if (activeHeldBillMeta) {
                        const targetHeld =
                          heldBills.find((b) => b.id === activeHeldBillMeta.id) ?? {
                            id: activeHeldBillMeta.id,
                            outletId,
                            referenceLabel: activeHeldBillMeta.referenceLabel,
                            orderType,
                            taxMode,
                            cart: toPersistedHeldBillCart(cart),
                            totalSatang: cartSummary.totalSatang,
                            heldByName: currentUser.displayName,
                            heldAtIso: new Date().toISOString(),
                          };
                        handleOpenVoidHeldBillModal(targetHeld);
                      } else {
                        onToast(
                          bootstrap.profile === 'RETAIL'
                            ? pick(
                                'มีรายการบิลพักที่ล็อกอยู่ในบิล — กรุณากดปุ่มแม่กุญแจรายบรรทัดเพื่อขอ PIN ผู้จัดการก่อนลบ',
                                'ມີລາຍການບິນພັກທີ່ລັອກຢູ່ໃນບິນ — ກະລຸນາກົດປຸ່ມກະແຈແຕ່ລະແຖວເພື່ອຂໍ PIN ຜູ້ຈັດການກ່ອນລຶບ',
                                'Bill contains locked held-bill items — use the per-line lock button with Manager PIN to void'
                              )
                            : bootstrap.profile === 'CONSTRUCTION'
                              ? pick(
                                  'มีรายการที่ส่งลานจัดวัสดุแล้วในบิล — กรุณากดปุ่มแม่กุญแจรายบรรทัดเพื่อขอ PIN ผู้จัดการก่อนลบ',
                                  'ມີລາຍການທີ່ສົ່ງລານຈັດວັດສະດຸແລ້ວໃນບິນ — ກະລຸນາກົດປຸ່ມກະແຈແຕ່ລະແຖວເພື່ອຂໍ PIN ຜູ້ຈັດການກ່ອນລຶບ',
                                  'Bill contains yard-dispatched items — use the per-line lock button with Manager PIN to void'
                                )
                              : pick(
                                  'มีรายการที่ส่งเข้าครัวแล้วในบิล — กรุณากดปุ่มแม่กุญแจรายบรรทัดเพื่อขอ PIN ผู้จัดการก่อนลบ',
                                  'ມີລາຍການທີ່ສົ່ງເຂົ້າຄົວແລ້ວໃນບິນ — ກະລຸນາກົດປຸ່ມກະແຈແຕ່ລະແຖວເພື່ອຂໍ PIN ຜູ້ຈັດການກ່ອນລຶບ',
                                  'Bill contains kitchen-dispatched items — use the per-line lock button with Manager PIN to void'
                                ),
                          'warn'
                        );
                      }
                      return;
                    }
                    setConfirmAction({
                      title: pick('ล้างรายการสินค้าทั้งหมดในบิล?', 'ລ້າງລາຍການສິນຄ້າທັງໝົດໃນບິນ?', 'Clear entire bill?'),
                      description: `${cartSummary.totalItemUnitsCount} ${t('pos.itemsUnit')} (${money(cartSummary.totalSatang)})`,
                      confirmLabel: t('common.confirm'),
                      tone: 'danger',
                      onConfirm: () => {
                        setCart([]);
                        setDiscountInput('0');
                        onResetConstructionDraft?.();
                        onToast(pick('ล้างรายการในตะกร้าเรียบร้อยแล้ว', 'ລ້າງລາຍການໃນກະຕ່າແລ້ວ', 'Cart cleared'), 'warn');
                      },
                    });
                  }}
                  className={`flex h-9 items-center justify-center gap-1.5 rounded-full border px-2.5 font-google-display text-xs font-medium ${UI_INTERACTION.focusButton} ${hasLockedHeldLines
                    ? 'border-danger/40 bg-canvas text-danger hover:bg-danger-soft'
                    : 'border-danger/30 bg-canvas text-danger hover:bg-danger-soft'
                    }`}
                >
                  {hasLockedHeldLines ? (
                    <>
                      <Lock className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        {canApproveVoidWithoutOverride(currentUser.role)
                          ? pick('ยกเลิกบิลพัก', 'ຍົກເລີກບິນພັກ', 'Void Held Bill')
                          : pick('ยกเลิก (PIN)', 'ຍົກເລີກ (PIN)', 'Void (PIN)')}
                      </span>
                    </>
                  ) : (
                    <>
                      <Trash2 className="h-4 w-4 shrink-0" />
                      <span>{t('pos.clearCart')}</span>
                    </>
                  )}
                </button>
              </div>
              {cart.length > 0 && cartSummary.totalSatang <= 0 && (
                <p className="rounded-[4px] border border-hairline bg-surface-1 px-3 py-2 text-xs text-ink-soft">
                  {pick(
                    `ยอดชำระสุทธิเป็น ${money(0)} — ปิดการขายด้วยปุ่มเงินสดเท่านั้น`,
                    `ຍອດຊຳລະສຸດທິເປັນ ${money(0)} — ປິດການຂາຍດ້ວຍປຸ່ມເງິນສົດເທົ່ານັ້ນ`,
                    `Net total is ${money(0)} — complete via Cash only`
                  )}
                </p>
              )}
            </div>
          </div>
        </div>
      </aside>
  );
};
