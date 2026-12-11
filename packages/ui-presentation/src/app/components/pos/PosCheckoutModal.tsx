/**
 * RUBE-STOCK-POS v3.1 Modular POS Sub-Component: PosCheckoutModal
 * Extracted from PosRegisterWorkspace.tsx (Stage R4).
 */

import { ModalDialog, UI_INTERACTION } from '../ui/UiPrimitives.tsx';
import { Banknote, QrCode, CreditCard, Layers, X, Delete, ShieldAlert, CheckCircle2, AlertTriangle } from 'lucide-react';
import { computeFxCashChangeBaseLakMinor, formatForeignMoney, formatForeignAmountForInput, baseLakMinorToRequiredForeignMinor, getForeignQuickCashButtons, getQuickCashTenderButtonsForCountry, getSplitCashQuickPresetsForCountry, type CashTenderCurrencyCode, type CountryCode, type CurrencyCode, type FiscalConfigDto } from '../../../../../shared-contracts/src/currency.ts';
import { LAO_BANKS } from '../../../../../shared-contracts/src/lao-payment.ts';
import { type SlipConfirmationModalDto } from '../../api/pos-transport.ts';
import { type TaxMode } from '../../types.ts';
import React, { type Dispatch, type SetStateAction } from 'react';
import { useI18n } from '../../i18n/index.tsx';
import { SLIP_PRESETS_RAW, getSlipPresetLabel } from './pos-cart-helpers.ts';
import type { PosCartSummaryDto } from './PosCartSidebar.tsx';

export interface PosCheckoutModalProps {
  activeForeignCurrency: "THB" | "USD" | null;
  activeFxRateWholeLak: number;
  cartSummary: PosCartSummaryDto;
  cashTenderCurrency: CashTenderCurrencyCode;
  cashTenderedBahtInput: string;
  cashTenderedForeignSatangPreview: number;
  cashTenderedSatangPreview: number;
  checkoutModalOpen: boolean;
  clearPromptPayQrState: () => void;
  countryCode: CountryCode;
  currencyCode: CurrencyCode;
  executeFinalCheckout: (method: "CASH" | "PROMPTPAY_QR" | "CARD" | "SPLIT", verifiedSlipRaw?: string | undefined, instantExactCash?: boolean) => Promise<void>;
  fiscal: FiscalConfigDto;
  fxTenderEnabled: boolean;
  handleCashNumpadPress: (key: string) => void;
  handleSelectCashTenderCurrency: (nextCurr: CashTenderCurrencyCode) => void;
  handleVerifySlipStep1: (overrideAmountSatang?: number | undefined, explicitQrRaw?: string | undefined) => Promise<void>;
  isLaos: boolean;
  laoSenderBankCode: string;
  loadPromptPayQr: (overrideAmountSatang?: number | undefined) => Promise<void>;
  moneyInput: (minorSatang: number) => string;
  paymentTab: "CASH" | "PROMPTPAY_QR" | "CARD" | "SPLIT";
  processingCheckout: boolean;
  qrCrcHex: string;
  qrDataUrl: string | null;
  qrMethodLabel: string;
  qrPayloadText: string;
  setCashNumpadPristine: Dispatch<SetStateAction<boolean>>;
  setCashTenderedBahtInput: Dispatch<SetStateAction<string>>;
  setCheckoutModalOpen: Dispatch<SetStateAction<boolean>>;
  setLaoSenderBankCode: Dispatch<SetStateAction<string>>;
  setPaymentTab: Dispatch<SetStateAction<"CASH" | "PROMPTPAY_QR" | "CARD" | "SPLIT">>;
  setSlipMiniQrInput: Dispatch<SetStateAction<string>>;
  setSlipVerificationModal: Dispatch<SetStateAction<SlipConfirmationModalDto | null>>;
  setSplitCashBahtInput: Dispatch<SetStateAction<string>>;
  setSplitCashTenderedBahtInput: Dispatch<SetStateAction<string>>;
  setSplitSecondMethod: Dispatch<SetStateAction<"PROMPTPAY_QR" | "CARD">>;
  simulationModeEnabled: boolean;
  slipMiniQrInput: string;
  slipVerificationModal: SlipConfirmationModalDto | null;
  splitCashBahtInput: string;
  splitCashTenderedBahtInput: string;
  splitCashSatang: number;
  splitCashTenderedSatang: number;
  splitCashChangeSatang: number;
  splitRemainingSatang: number;
  splitSecondMethod: "PROMPTPAY_QR" | "CARD";
  taxMode: TaxMode;
  uid: string;
  vatDisplayName: string;
}

export const PosCheckoutModal: React.FC<PosCheckoutModalProps> = ({
  activeForeignCurrency,
  activeFxRateWholeLak,
  cartSummary,
  cashTenderCurrency,
  cashTenderedBahtInput,
  cashTenderedForeignSatangPreview,
  cashTenderedSatangPreview,
  checkoutModalOpen,
  clearPromptPayQrState,
  countryCode,
  currencyCode,
  executeFinalCheckout,
  fiscal,
  fxTenderEnabled,
  handleCashNumpadPress,
  handleSelectCashTenderCurrency,
  handleVerifySlipStep1,
  isLaos,
  laoSenderBankCode,
  loadPromptPayQr,
  moneyInput,
  paymentTab,
  processingCheckout,
  qrCrcHex,
  qrDataUrl,
  qrMethodLabel,
  qrPayloadText,
  setCashNumpadPristine,
  setCashTenderedBahtInput,
  setCheckoutModalOpen,
  setLaoSenderBankCode,
  setPaymentTab,
  setSlipMiniQrInput,
  setSlipVerificationModal,
  setSplitCashBahtInput,
  setSplitCashTenderedBahtInput,
  setSplitSecondMethod,
  simulationModeEnabled,
  slipMiniQrInput,
  slipVerificationModal,
  splitCashBahtInput,
  splitCashTenderedBahtInput,
  splitCashSatang,
  splitCashTenderedSatang,
  splitCashChangeSatang,
  splitRemainingSatang,
  splitSecondMethod,
  taxMode,
  uid,
  vatDisplayName,
}) => {
  const { locale, money, pick, t } = useI18n();
  const isCreditArMode =
    cartSummary.paymentTermsMode === 'CREDIT_AR' && cartSummary.payableNowSatang === 0;
  const isDepositMode = cartSummary.paymentTermsMode === 'DEPOSIT';
  const effectiveDueNowSatang = cartSummary.payableNowSatang;
  const effectiveCashDueNowSatang = cartSummary.cashPayableNowSatang;
  return (
      <ModalDialog
        open={checkoutModalOpen}
        canDismiss={!processingCheckout}
        onClose={() => setCheckoutModalOpen(false)}
        ariaLabel={pick('หน้าต่างรับชำระเงิน', 'ໜ້າຕ່າງຮັບຊຳລະເງິນ', 'Checkout Dialog')}
        maxWidthClass="max-w-4xl"
      >
        {/* Top Bar */}
        <div className="flex items-center justify-between border-b border-hairline px-4 sm:px-6 h-16 shrink-0 gap-3">
          {isCreditArMode ? (
            <div className="font-google-display text-sm font-semibold text-primary">
              {pick(
                'ยืนยันบันทึกบิลเครดิตผู้รับเหมา (CREDIT AR · ชำระวันนี้ 0)',
                'ຢືນຢັນບັນທຶກບິນເຄຣດິດຜູ້ຮັບເໝົາ (CREDIT AR)',
                'Confirm Contractor Credit AR Sale (Due Today: 0)'
              )}
            </div>
          ) : (
            <div className="flex items-center gap-4 sm:gap-5 h-full overflow-x-auto" role="tablist" aria-label={pick('ช่องทางการรับชำระเงิน', 'ຊ່ອງທາງການຊຳລະເງິນ', 'Payment Methods')}>
              {[
                { id: 'CASH' as const, label: t('pos.cashTab'), icon: Banknote },
                { id: 'PROMPTPAY_QR' as const, label: qrMethodLabel, icon: QrCode },
                { id: 'CARD' as const, label: t('pos.cardTab'), icon: CreditCard },
                { id: 'SPLIT' as const, label: t('pos.splitTab'), icon: Layers },
              ].map((tabItem) => {
                const Icon = tabItem.icon;
                const active = paymentTab === tabItem.id;
                const tabDisabled =
                  effectiveDueNowSatang <= 0 &&
                  (tabItem.id === 'PROMPTPAY_QR' || tabItem.id === 'CARD' || tabItem.id === 'SPLIT');
                return (
                  <button
                    key={tabItem.id}
                    type="button"
                    role="tab"
                    disabled={tabDisabled}
                    aria-selected={active}
                    onClick={() => {
                      if (tabDisabled) return;
                      setPaymentTab(tabItem.id);
                      setSlipVerificationModal(null);
                      clearPromptPayQrState();
                      if (tabItem.id === 'PROMPTPAY_QR' && effectiveDueNowSatang > 0) {
                        void loadPromptPayQr();
                      } else if (
                        tabItem.id === 'SPLIT' &&
                        splitSecondMethod === 'PROMPTPAY_QR' &&
                        splitRemainingSatang > 0 &&
                        effectiveDueNowSatang > 0
                      ) {
                        void loadPromptPayQr(splitRemainingSatang);
                      }
                    }}
                    className={`relative flex h-full items-center gap-2 px-1 font-google-display text-[14px] font-medium tracking-[0.25px] whitespace-nowrap ${UI_INTERACTION.focusButton} ${active ? 'text-ink' : 'text-ink-muted hover:text-ink'
                      }`}
                  >
                    <Icon className={`h-4 w-4 ${active ? 'text-primary' : ''}`} />
                    <span>{tabItem.label}</span>
                    {active && (
                      <span className="absolute bottom-0 left-0 right-0 h-[4px] bg-primary" />
                    )}
                  </button>
                );
              })}
            </div>
          )}

          <button
            type="button"
            disabled={processingCheckout}
            aria-label={t('common.close')}
            onClick={() => setCheckoutModalOpen(false)}
            className={`flex h-10 w-10 items-center justify-center rounded-full text-ink-muted hover:bg-surface-1 hover:text-ink shrink-0 ${UI_INTERACTION.focusButton}`}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 overflow-y-auto flex-1">
          {/* Left Summary Column: Black Hero Total + VAT Breakdown */}
          <div className="md:col-span-5 border-b md:border-b-0 md:border-r border-hairline bg-surface-1 flex flex-col justify-between">
            <div>
              <div className="bg-hero p-6 text-white">
                <div className="text-xs uppercase tracking-[0.5px] text-white/75">
                  {isCreditArMode
                    ? pick('ชำระวันนี้ (เครดิต AR)', 'ຊຳລະວັນນີ້ (ເຄຣດິດ AR)', 'Due Today (Credit AR)')
                    : isDepositMode
                      ? pick('ยอดมัดจำที่ต้องรับวันนี้', 'ຍອດມັດຈຳທີ່ຕ້ອງຮັບວັນນີ້', 'Deposit Due Today')
                      : t('pos.netPayable')}
                </div>
                <div className="mt-1 font-google-display text-[36px] sm:text-[44px] font-normal leading-[44px] sm:leading-[52px] tracking-[-0.5px] tabular-nums-google">
                  {money(
                    !isCreditArMode && paymentTab === 'CASH'
                      ? effectiveCashDueNowSatang
                      : effectiveDueNowSatang
                  )}
                </div>
                {(isCreditArMode || isDepositMode) && (
                  <div className="mt-2 space-y-0.5 text-xs text-white/85 tabular-nums-google">
                    <div>
                      {pick('ยอดบิลรวมทั้งหมด:', 'ຍອດບິນລວມທັງໝົດ:', 'Full Order Total:')}{' '}
                      <strong>{money(cartSummary.totalSatang)}</strong>
                    </div>
                    <div>
                      {pick('ตั้งลูกหนี้คงค้าง (AR):', 'ຕັ້ງລູກໜີ້ຄົງຄ້າງ (AR):', 'Remaining AR Balance:')}{' '}
                      <strong>{money(cartSummary.arBalanceSatang)}</strong>
                    </div>
                  </div>
                )}
                {!isCreditArMode && !isDepositMode && paymentTab === 'CASH' && cartSummary.cashRoundingDiscountSatang > 0 && (
                  <div className="mt-2 inline-flex items-center rounded-[48px] border border-white/25 px-2.5 py-0.5 text-[11px] text-white/90 tabular-nums-google">
                    {t('pos.cashRounding')}: -{money(cartSummary.cashRoundingDiscountSatang)}
                  </div>
                )}
              </div>

              <div className="p-6 space-y-2.5 text-sm">
                <div className="flex justify-between text-ink-muted">
                  <span>{pick('จำนวนสินค้า', 'ຈຳນວນສິນຄ້າ', 'Items')}</span>
                  <span className="text-ink tabular-nums-google">
                    {cartSummary.totalItemUnitsCount} {t('pos.itemsUnit')}
                  </span>
                </div>
                <div className="flex justify-between text-ink-muted">
                  <span>{pick('มูลค่าก่อนภาษี', 'ມູນຄ່າກ່ອນອາກອນ', 'Net Before Tax')}</span>
                  <span className="text-ink tabular-nums-google">
                    {money(
                      paymentTab === 'CASH'
                        ? cartSummary.cashNetBeforeTaxSatang
                        : cartSummary.netBeforeTaxSatang
                    )}
                  </span>
                </div>
                <div className="flex justify-between text-ink-muted">
                  <span>
                    {taxMode === 'NONE'
                      ? pick('ภาษี (ยกเว้น 0%)', 'ອາກອນ (ຍົກເວັ້ນ 0%)', 'Tax (Exempt 0%)')
                      : vatDisplayName}
                  </span>
                  <span className="text-ink tabular-nums-google">
                    {money(
                      paymentTab === 'CASH'
                        ? cartSummary.cashTaxSatang
                        : cartSummary.taxSatang
                    )}
                  </span>
                </div>
                {cartSummary.discountSatang > 0 && (
                  <div className="flex justify-between text-primary-hover font-medium">
                    <span>{pick('ส่วนลดท้ายบิล', 'ສ່ວນຫຼຸດທ້າຍບິນ', 'Order Discount')}</span>
                    <span className="tabular-nums-google">
                      -{money(cartSummary.discountSatang)}
                    </span>
                  </div>
                )}
                {!isCreditArMode && !isDepositMode && paymentTab === 'CASH' && cartSummary.cashRoundingDiscountSatang > 0 && (
                  <div className="flex justify-between text-primary-hover font-medium">
                    <span>{t('pos.cashRounding')}</span>
                    <span className="tabular-nums-google">
                      -{money(cartSummary.cashRoundingDiscountSatang)}
                    </span>
                  </div>
                )}
              </div>
            </div>

            {!isCreditArMode && paymentTab === 'CASH' && (
              <div className="p-6 border-t border-hairline bg-canvas">
                <div className="text-xs text-ink-muted">
                  {t('pos.changeLabel')} (Change Due)
                </div>
                <div className="mt-1 font-google-display text-[36px] font-normal leading-[44px] tracking-[-0.25px] text-primary tabular-nums-google">
                  {money(
                    activeForeignCurrency
                      ? computeFxCashChangeBaseLakMinor(
                          cashTenderedSatangPreview,
                          effectiveCashDueNowSatang,
                          fiscal.cashRoundingStepMajor
                        )
                      : Math.max(0, cashTenderedSatangPreview - effectiveCashDueNowSatang)
                  )}
                </div>
              </div>
            )}

            {!isCreditArMode && paymentTab === 'SPLIT' && (
              <div className="p-6 border-t border-hairline bg-canvas space-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-ink-muted">
                    {pick('ส่วนที่ 1 (เงินสด)', 'ສ່ວນທີ 1 (ເງິນສົດ)', 'Part 1 (Cash)')}
                  </span>
                  <span className="font-google-display font-medium text-ink tabular-nums-google">
                    {money(splitCashSatang)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-ink-muted">
                    {pick('ส่วนที่ 2', 'ສ່ວນທີ 2', 'Part 2')} (
                    {splitSecondMethod === 'PROMPTPAY_QR' ? qrMethodLabel : t('pos.cardTab')})
                  </span>
                  <span className="font-google-display text-lg font-medium text-primary tabular-nums-google">
                    {money(splitRemainingSatang)}
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Right Interactive Payment Surface */}
          <div className="md:col-span-7 p-6 bg-canvas">
            {isCreditArMode ? (
              <div className="py-8 text-center space-y-5">
                <CheckCircle2 className="h-12 w-12 text-primary mx-auto" />
                <div className="space-y-1.5">
                  <div className="font-google-display text-[20px] font-semibold text-ink">
                    {pick(
                      'บันทึกบิลเครดิตผู้รับเหมา (AR) · ชำระวันนี้ 0',
                      'ບັນທຶກບິນເຄຣດິດຜູ້ຮັບເໝົາ (AR) · ຊຳລະວັນນີ້ 0',
                      'Post Contractor Credit AR Bill · Due Today 0'
                    )}
                  </div>
                  <p className="text-sm text-ink-muted">
                    {pick(
                      `ระบบจะตัดสต็อกและตั้งยอดลูกหนี้ AR จำนวน ${money(cartSummary.arBalanceSatang)} โดยไม่รับเงินสดเข้าลิ้นชักวันนี้`,
                      `ລະບົບຈະຕັດສະຕັອກ ແລະ ຕັ້ງຍອດລູກໜີ້ AR ຈຳນວນ ${money(cartSummary.arBalanceSatang)} ໂດຍບໍ່ຮັບເງິນສົດວັນນີ້`,
                      `Stock will be committed and ${money(cartSummary.arBalanceSatang)} posted to Contractor AR with 0 cash drawer movement.`
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={processingCheckout}
                  onClick={() => void executeFinalCheckout('CASH', undefined, true)}
                  className={`h-[50px] w-full rounded-[48px] bg-primary px-6 font-google-display text-[15px] sm:text-[16px] font-medium tracking-[0.5px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                >
                  {processingCheckout
                    ? pick('กำลังบันทึกบิลเครดิต AR...', 'ກຳລັງບັນທຶກບິນເຄຣດິດ AR...', 'Posting Credit AR bill...')
                    : pick('ยืนยันบันทึกบิลเครดิต AR', 'ຢືນຢັນບັນທຶກບິນເຄຣດິດ AR', 'Confirm & Post Credit AR')}
                </button>
              </div>
            ) : (
            <>
            {paymentTab === 'CASH' && (
              <div className="space-y-4">
                {fxTenderEnabled && (
                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-ink-muted">
                      {t('fx.tenderCurrencyLabel')}
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      {(
                        [
                          { id: 'LAK' as const, label: 'LAK ₭', sub: pick('กีบลาว (หลัก)', 'ກີບລາວ (ຫຼັກ)', 'Base LAK') },
                          {
                            id: 'THB' as const,
                            label: 'THB ฿',
                            sub: `1 = ${fiscal.fxRates.thbToLakRate.toLocaleString('en-US')} ₭`,
                          },
                          {
                            id: 'USD' as const,
                            label: 'USD $',
                            sub: `1 = ${fiscal.fxRates.usdToLakRate.toLocaleString('en-US')} ₭`,
                          },
                        ] as const
                      ).map((curOpt) => {
                        const active = cashTenderCurrency === curOpt.id;
                        return (
                          <button
                            key={curOpt.id}
                            type="button"
                            onClick={() => handleSelectCashTenderCurrency(curOpt.id)}
                            className={`rounded-[4px] border px-3 py-2 text-left ${UI_INTERACTION.focusButton} ${active
                              ? 'border-primary bg-primary-soft text-primary-dark'
                              : 'border-hairline bg-surface-1 text-ink hover:border-primary'
                              }`}
                          >
                            <div className="font-google-display text-xs font-medium">{curOpt.label}</div>
                            <div className="text-[10px] text-ink-muted tabular-nums-google">{curOpt.sub}</div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div>
                  <label htmlFor={`${uid}-cash-tendered`} className="block text-xs font-medium text-ink-muted mb-1.5">
                    {t('pos.receivedCash')} ({activeForeignCurrency ?? currencyCode})
                  </label>
                  <input
                    id={`${uid}-cash-tendered`}
                    type="text"
                    value={cashTenderedBahtInput}
                    onChange={(e) => {
                      setCashTenderedBahtInput(e.target.value);
                      setCashNumpadPristine(false);
                    }}
                    className={`h-14 w-full rounded-[4px] border border-hairline bg-canvas px-4 font-google-display text-[28px] font-normal text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
                  />
                  {activeForeignCurrency && (
                    <div className="mt-1.5 flex items-center justify-between rounded-[4px] border border-hairline bg-surface-1 px-3 py-1.5 text-xs tabular-nums-google">
                      <span className="text-ink-muted">
                        {t('fx.convertedLakLabel')} (@ {activeFxRateWholeLak.toLocaleString('en-US')} ₭):
                      </span>
                      <span className="font-google-display font-medium text-ink">
                        {formatForeignMoney(cashTenderedForeignSatangPreview, activeForeignCurrency)} ={' '}
                        {money(cashTenderedSatangPreview)}
                      </span>
                    </div>
                  )}
                </div>

                {/* Quick Banknotes (Country & Foreign-Currency Aware) */}
                <div className="flex flex-wrap gap-2">
                  {(activeForeignCurrency
                    ? [
                      {
                        label: `${t('pos.exactAmount')} (${activeForeignCurrency})`,
                        val: formatForeignAmountForInput(
                          baseLakMinorToRequiredForeignMinor(
                            effectiveCashDueNowSatang,
                            activeFxRateWholeLak
                          ),
                          activeForeignCurrency
                        ),
                      },
                      ...getForeignQuickCashButtons(activeForeignCurrency).map((btn) => ({
                        label: btn.label,
                        val: formatForeignAmountForInput(btn.satang, activeForeignCurrency),
                      })),
                    ]
                    : [
                      {
                        label: t('pos.exactAmount'),
                        val: moneyInput(effectiveCashDueNowSatang),
                      },
                      ...getQuickCashTenderButtonsForCountry(countryCode).map((btn) => ({
                        label: money(btn.satang),
                        val: moneyInput(btn.satang),
                      })),
                    ]
                  ).map((b) => (
                    <button
                      key={b.label}
                      type="button"
                      onClick={() => {
                        setCashTenderedBahtInput(b.val);
                        setCashNumpadPristine(false);
                      }}
                      className={`min-h-[40px] rounded-[48px] border border-hairline bg-canvas px-4 font-google-display text-xs font-medium text-primary hover:border-primary hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
                    >
                      {b.label}
                    </button>
                  ))}
                </div>

                {/* 4x4 Full Touchscreen Cash Numpad (`000` for native LAK, `.` for THB / USD) */}
                <div className="grid grid-cols-4 gap-2">
                  {[
                    '7',
                    '8',
                    '9',
                    'BACKSPACE',
                    '4',
                    '5',
                    '6',
                    'CLEAR',
                    '1',
                    '2',
                    '3',
                    'EXACT',
                    '0',
                    !activeForeignCurrency && currencyCode === 'LAK' ? '000' : '.',
                    '00',
                  ].map((k) => (
                    <button
                      key={k}
                      type="button"
                      aria-label={
                        k === 'BACKSPACE'
                          ? pick('ลบตัวเลขสุดท้าย', 'ລຶບຕົວເລກສຸດທ້າຍ', 'Backspace')
                          : k === 'CLEAR'
                            ? pick('ล้างจำนวนเงินสด', 'ລ້າງຈຳນວນເງິນ', 'Clear amount')
                            : k === 'EXACT'
                              ? t('pos.exactAmount')
                              : k === '.'
                                ? pick('จุดทศนิยม', 'ຈຸດທົດສະນິຍົມ', 'Decimal point')
                                : `${pick('ป้อนเลข', 'ປ້ອນເລກ', 'Enter')} ${k}`
                      }
                      onClick={() => handleCashNumpadPress(k)}
                      className={`flex h-12 items-center justify-center rounded-[4px] border border-hairline font-google-display text-[18px] font-normal hover:border-primary ${UI_INTERACTION.focusButton} ${k === '0'
                        ? 'col-span-2 bg-surface-1 text-ink hover:bg-canvas'
                        : k === 'EXACT'
                          ? 'border-primary bg-surface-1 text-primary-dark hover:bg-canvas'
                          : 'bg-surface-1 text-ink hover:bg-canvas'
                        }`}
                    >
                      {k === 'BACKSPACE' ? (
                        <Delete className="h-5 w-5 text-ink-muted" />
                      ) : k === 'CLEAR' ? (
                        <span className="text-xs font-medium text-ink-muted">
                          {pick('ล้างค่า', 'ລ້າງຄ່າ', 'Clear')}
                        </span>
                      ) : k === 'EXACT' ? (
                        <span className="text-xs font-medium">{t('pos.exactAmount')}</span>
                      ) : (
                        k
                      )}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  disabled={
                    processingCheckout ||
                    cashTenderedSatangPreview < effectiveCashDueNowSatang
                  }
                  onClick={() => void executeFinalCheckout('CASH')}
                  className={`flex h-[50px] w-full items-center justify-center gap-2 rounded-[48px] bg-primary px-6 font-google-display text-[15px] sm:text-[16px] font-medium tracking-[0.5px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                >
                  {processingCheckout
                    ? pick('กำลังบันทึกบิลและสั่งพิมพ์ใบเสร็จ...', 'ກຳລັງບັນທຶກບິນ ແລະ ພິມໃບບິນ...', 'Saving & printing receipt...')
                    : t('pos.confirmPayCash')}
                </button>
              </div>
            )}

            {paymentTab === 'PROMPTPAY_QR' && (
              <div className="space-y-4">
                {effectiveDueNowSatang <= 0 ? (
                  <div className="rounded-[4px] border border-hairline bg-surface-1 p-5 text-center space-y-3">
                    <p className="text-sm font-medium text-ink">
                      {pick(
                        `ยอดชำระสุทธิเป็น ${money(0)} ไม่สามารถสร้าง ${qrMethodLabel} ได้`,
                        `ຍອດຊຳລະສຸດທິເປັນ ${money(0)} ບໍ່ສາມາດສ້າງ ${qrMethodLabel} ໄດ້`,
                        `Total is ${money(0)}; cannot generate ${qrMethodLabel}`
                      )}
                    </p>
                    <p className="text-xs text-ink-muted">
                      {pick(
                        `กรุณาสลับไปที่แท็บเงินสดเพื่อปิดบิลยอด ${money(0)}`,
                        `ກະລຸນາສະຫຼັບໄປແຖບເງິນສົດເພື່ອປິດບິນຍອດ ${money(0)}`,
                        `Please switch to Cash tab to complete ${money(0)} order`
                      )}
                    </p>
                    <button
                      type="button"
                      onClick={() => setPaymentTab('CASH')}
                      className={`h-[44px] rounded-[48px] bg-primary px-6 font-google-display text-xs font-medium text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                    >
                      {t('pos.cashTab')} ({money(0)})
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="flex flex-col sm:flex-row items-center gap-5 rounded-[4px] border border-hairline p-4">
                      {qrDataUrl ? (
                        <img
                          src={qrDataUrl}
                          alt={`${qrMethodLabel} Dynamic Code`}
                          className="h-44 w-44 rounded-[4px] border border-hairline shrink-0"
                        />
                      ) : (
                        <div className="h-44 w-44 rounded-[4px] border border-hairline bg-surface-1 flex items-center justify-center text-xs text-ink-muted shrink-0">
                          {pick('กำลังสร้าง QR...', 'ກຳລັງສ້າງ QR...', 'Generating QR...')}
                        </div>
                      )}
                      <div className="space-y-1.5 text-sm">
                        <div className="font-google-display text-[18px] text-ink">
                          {isLaos
                            ? pick(
                              'สแกนจ่าย LAOQR / BCEL OnePay (Dynamic QR)',
                              'ສະແກນຈ່າຍ LAOQR / BCEL OnePay (Dynamic QR)',
                              'Scan LAOQR / BCEL OnePay (Dynamic QR)'
                            )
                            : pick(
                              'สแกนจ่ายพร้อมเพย์ (Offline EMVCo Dynamic QR)',
                              'ສະແກນຈ່າຍ PromptPay (EMVCo Dynamic QR)',
                              'Scan Thai QR PromptPay (Dynamic QR)'
                            )}
                        </div>
                        <p className="text-xs text-ink-muted">
                          {isLaos
                            ? pick(
                              `ล็อกยอด ${money(effectiveDueNowSatang)} อัตโนมัติ (Tag 53=418 LAK · Tag 58=LA · CRC16 ${qrCrcHex}) ทำงานออฟไลน์ 100%`,
                              `ລັອກຍອດ ${money(effectiveDueNowSatang)} ອັດຕະໂນມັດ (Tag 53=418 LAK · CRC16 ${qrCrcHex}) ໃຊ້ງານອອບໄລນ໌ 100%`,
                              `Amount locked at ${money(effectiveDueNowSatang)} (EMVCo 418 LAK · CRC16 ${qrCrcHex}) — 100% offline.`
                            )
                            : pick(
                              `ล็อกยอดเงินตรงตามบิลอัตโนมัติ คำนวณรหัสตรวจสอบ CRC16 (${qrCrcHex}) โดยไม่ต้องพึ่งอินเทอร์เน็ต`,
                              `ລັອກຍອດເງິນຕົງຕາມບິນອັດຕະໂນມັດ ຄຳນວນລະຫັດ CRC16 (${qrCrcHex}) ແບບອອບໄລນ໌`,
                              `Exact bill amount locked offline with EMVCo CRC16 checksum (${qrCrcHex}).`
                            )}
                        </p>
                        {qrPayloadText && (
                          <p className="text-[11px] text-ink-muted break-all line-clamp-2">
                            {qrPayloadText}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="space-y-2.5">
                      {isLaos && (
                        <div>
                          <label htmlFor={`${uid}-lao-bank`} className="block text-xs font-medium text-ink-muted mb-1">
                            {t('pos.laoSlipBankLabel')}
                          </label>
                          <select
                            id={`${uid}-lao-bank`}
                            value={laoSenderBankCode}
                            onChange={(e) => {
                              setLaoSenderBankCode(e.target.value);
                              setSlipVerificationModal(null);
                            }}
                            className={`h-10 w-full rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink ${UI_INTERACTION.focusSelect}`}
                          >
                            {LAO_BANKS.map((bank) => (
                              <option key={bank.code} value={bank.code}>
                                {bank.code} — {locale === 'lo' ? bank.displayNameLao : locale === 'en' ? bank.displayNameEn : bank.displayNameThai}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      <label htmlFor={`${uid}-slip-miniqr`} className="block text-xs font-medium text-ink">
                        {isLaos
                          ? pick(
                            'ตรวจสลิปโอนเงินป้องกันใช้ซ้ำ: สแกนหรือกรอกเลข Ref / Ticket สลิปลูกค้า (SHA-256 Deduplication)',
                            'ກວດສອບສະລິບປ້ອງກັນການໂອນຊ້ຳ: ສະແກນ ຫຼື ປ້ອນເລກ Ref / Ticket ຈາກສະລິບລູກຄ້າ',
                            'Anti-duplicate slip check: scan or type customer transfer Ticket / Ref ID'
                          )
                          : pick(
                            'ขั้นตอนป้องกันสลิปปลอม: ยิงปืนสแกน 2D ที่ Mini-QR บนสลิปลูกค้าได้ทันที (ระบบตรวจให้อัตโนมัติ)',
                            'ຂັ້ນຕອນປ້ອງກັນສະລິບປອມ: ຍິງສະແກນ 2D ທີ່ Mini-QR ເທິງສະລິບລູກຄ້າໄດ້ທັນທີ',
                            'Slip fraud check: scan the customer BOT Mini-QR with your 2D scanner'
                          )}
                      </label>
                      <input
                        id={`${uid}-slip-miniqr`}
                        data-scanner-slip-allow="true"
                        type="text"
                        value={slipMiniQrInput}
                        onChange={(e) => {
                          setSlipMiniQrInput(e.target.value);
                          setSlipVerificationModal(null);
                        }}
                        placeholder={
                          isLaos
                            ? t('pos.laoSlipRefPlaceholder')
                            : pick(
                              'ยิงปืนสแกน 2D บนสลิปโอนเงินลูกค้าทันทีโดยไม่ต้องคลิกช่องนี้...',
                              'ຍິງສະແກນ 2D ເທິງສະລິບໂອນເງິນໄດ້ທັນທີ...',
                              'Scan customer slip Mini-QR directly...'
                            )
                        }
                        className={`h-11 w-full rounded-[4px] border border-hairline px-3.5 text-xs text-ink placeholder:text-ink-muted ${UI_INTERACTION.focusControl}`}
                      />

                      {simulationModeEnabled && !isLaos && (
                        <div className="flex flex-wrap gap-2">
                          {SLIP_PRESETS_RAW.map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => {
                                setSlipMiniQrInput(p.raw);
                                setSlipVerificationModal(null);
                              }}
                              className={`rounded-[48px] border border-hairline bg-canvas px-3.5 py-1.5 text-xs text-ink-soft hover:border-primary hover:text-primary ${UI_INTERACTION.focusButton}`}
                            >
                              {getSlipPresetLabel(p.id, pick)}
                            </button>
                          ))}
                        </div>
                      )}

                      {!slipVerificationModal?.valid ? (
                        <>
                          {slipVerificationModal && !slipVerificationModal.valid && (
                            <div className="rounded-[4px] border border-ink bg-surface-1 p-3.5 flex items-start gap-2.5 text-xs text-ink">
                              <ShieldAlert className="h-5 w-5 text-ink shrink-0" />
                              <div>
                                <div className="font-medium">{slipVerificationModal.errorCode}</div>
                                <div className="text-ink-muted mt-0.5">
                                  {slipVerificationModal.errorMessageThai}
                                </div>
                              </div>
                            </div>
                          )}
                          <button
                            type="button"
                            disabled={processingCheckout}
                            onClick={() => void handleVerifySlipStep1()}
                            className={`h-[50px] w-full rounded-[48px] bg-primary px-6 font-google-display text-[15px] font-medium tracking-[0.5px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                          >
                            {isLaos
                              ? `${t('pos.verifySlipBtn')} LAOQR (Step 1)`
                              : pick(
                                'ตรวจสอบโครงสร้างสลิป BOT Mini-QR (Step 1)',
                                'ກວດສອບໂຄງສ້າງສະລິບ BOT Mini-QR (Step 1)',
                                'Verify BOT Mini-QR Slip (Step 1)'
                              )}
                          </button>

                          {isLaos && fiscal.laoQrVerificationPolicy === 'VISUAL_CONFIRM_ALLOWED' && (
                            <button
                              type="button"
                              disabled={processingCheckout || effectiveDueNowSatang <= 0}
                              onClick={() => void executeFinalCheckout('PROMPTPAY_QR', undefined)}
                              className={`h-[44px] w-full rounded-[48px] border border-primary bg-canvas px-5 font-google-display text-xs font-medium text-primary hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
                            >
                              {t('pos.visualConfirmOnePay')}
                            </button>
                          )}
                        </>
                      ) : (
                        <div className="rounded-[8px] bg-primary-soft p-4 space-y-3">
                          <div className="flex items-center justify-between">
                            <span className="inline-flex items-center gap-1.5 font-google-display text-sm font-medium text-primary-dark">
                              <CheckCircle2 className="h-4 w-4" />
                              {pick(
                                'สลิปถูกต้องและไม่เคยถูกใช้ซ้ำ',
                                'ສະລິບຖືກຕ້ອງ ແລະ ບໍ່ເຄີຍຖືກໃຊ້ຊ້ຳ',
                                'Slip valid and not previously used'
                              )}
                            </span>
                            <span className="text-xs font-medium text-ink tabular-nums-google">
                              Ref *{slipVerificationModal.transRefLast4}
                            </span>
                          </div>
                          <div className="rounded-[4px] border border-hairline bg-canvas p-3">
                            <div className="text-xs text-ink-muted">
                              {pick('ธนาคารต้นทาง', 'ທະນາຄານຕົ້ນທາງ', 'Sender Bank')}
                            </div>
                            <div className="font-google-display text-[18px] text-ink">
                              {slipVerificationModal.bankDisplayNameThai}
                            </div>
                            <div className="mt-1.5 text-xs text-ink-soft flex items-center gap-1.5">
                              <AlertTriangle className="h-4 w-4 text-primary shrink-0" />
                              {pick(
                                'โปรดตรวจยอดเงินบนสลิปลูกค้าให้ตรงกับ',
                                'ກະລຸນາກວດຍອດເງິນເທິງສະລິບໃຫ້ກົງກັບ',
                                'Verify slip amount matches'
                              )}{' '}
                              <strong>{slipVerificationModal.expectedAmountFormatted}</strong>
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={processingCheckout || effectiveDueNowSatang <= 0}
                            onClick={() =>
                              void executeFinalCheckout('PROMPTPAY_QR', slipMiniQrInput.trim())
                            }
                            className={`h-[50px] w-full rounded-[48px] bg-primary px-6 font-google-display text-[15px] sm:text-[16px] font-medium tracking-[0.5px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                          >
                            {t('pos.confirmPayQr')}
                          </button>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}

            {paymentTab === 'CARD' && (
              <div className="py-10 text-center space-y-5">
                <Layers className="h-10 w-10 text-primary mx-auto" />
                <div>
                  <div className="font-google-display text-[20px] text-ink">
                    {pick('รับชำระผ่านเครื่องรูดบัตร EDC', 'ຮັບຊຳລະຜ່ານເຄື່ອງຮູດບັດ EDC', 'Card / EDC Terminal Payment')}
                  </div>
                  <p className="text-sm text-ink-muted mt-1">
                    {pick('ตรวจสอบสลิปอนุมัติจากเครื่อง EDC ยอด', 'ກວດສອບສະລິບອະນຸມັດຈາກເຄື່ອງ EDC ຍອດ', 'Verify EDC approval slip for')}{' '}
                    <strong className="text-ink">{money(effectiveDueNowSatang)}</strong>{' '}
                    {pick('ก่อนกดยืนยัน', 'ກ່ອນກົດຢືນຢັນ', 'before confirming')}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={processingCheckout}
                  onClick={() => void executeFinalCheckout('CARD')}
                  className={`h-[50px] w-full rounded-[48px] bg-primary px-6 font-google-display text-[16px] font-medium tracking-[0.5px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                >
                  {t('pos.confirmPayCard')}
                </button>
              </div>
            )}

            {paymentTab === 'SPLIT' && (
              <div className="space-y-4">
                {effectiveDueNowSatang <= 0 ? (
                  <div className="rounded-[4px] border border-hairline bg-surface-1 p-5 text-center space-y-3">
                    <p className="text-sm font-medium text-ink">
                      {pick(
                        `ยอดชำระสุทธิเป็น ${money(0)} ไม่สามารถใช้โหมดแยกจ่ายได้`,
                        `ຍອດຊຳລະສຸດທິເປັນ ${money(0)} ບໍ່ສາມາດໃຊ້ໂໝດແຍກຈ່າຍໄດ້`,
                        `Total is ${money(0)}; cannot use split payment`
                      )}
                    </p>
                    <button
                      type="button"
                      onClick={() => setPaymentTab('CASH')}
                      className={`h-[44px] rounded-[48px] bg-primary px-6 font-google-display text-xs font-medium text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                    >
                      {t('pos.cashTab')} ({money(0)})
                    </button>
                  </div>
                ) : (
                  <>
                    <div>
                      <label htmlFor={`${uid}-split-cash`} className="block text-xs font-medium text-ink-muted mb-1.5">
                        {pick('ส่วนที่ 1: ยอดรับเงินสด', 'ສ່ວນທີ 1: ຍອດຮັບເງິນສົດ', 'Part 1: Cash Amount')} ({currencyCode})
                      </label>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          id={`${uid}-split-cash`}
                          type="text"
                          value={splitCashBahtInput}
                          onChange={(e) => {
                            setSplitCashBahtInput(e.target.value);
                            setSlipVerificationModal(null);
                            clearPromptPayQrState();
                          }}
                          className={`h-12 flex-1 rounded-[4px] border border-hairline bg-canvas px-4 font-google-display text-[22px] text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
                        />
                        {splitSecondMethod === 'PROMPTPAY_QR' && splitRemainingSatang > 0 && (
                          <button
                            type="button"
                            onClick={() => void loadPromptPayQr(splitRemainingSatang)}
                            className={`min-h-[44px] rounded-[48px] border border-primary bg-canvas px-4 font-google-display text-xs font-medium text-primary hover:bg-surface-1 whitespace-nowrap ${UI_INTERACTION.focusButton}`}
                          >
                            {pick('อัปเดต QR ยอดคงเหลือ', 'ອັບເດດ QR ຍອດທີ່ເຫຼືອ', 'Refresh Remainder QR')}
                          </button>
                        )}
                      </div>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {[
                          ...getSplitCashQuickPresetsForCountry(countryCode).map((p) => ({
                            label: money(p.satang),
                            satang: p.satang,
                          })),
                          {
                            label: t('pos.halfBill'),
                            satang: Math.floor(effectiveDueNowSatang / 200) * 100,
                          },
                        ]
                          .filter((x) => x.satang > 0 && x.satang < effectiveDueNowSatang)
                          .map((preset) => (
                            <button
                              key={preset.label}
                              type="button"
                              onClick={() => {
                                setSplitCashBahtInput(moneyInput(preset.satang));
                                setSplitCashTenderedBahtInput('');
                                setSlipVerificationModal(null);
                                const rem = Math.max(0, effectiveDueNowSatang - preset.satang);
                                if (splitSecondMethod === 'PROMPTPAY_QR' && rem > 0) {
                                  void loadPromptPayQr(rem);
                                }
                              }}
                              className={`rounded-[48px] border border-hairline bg-canvas px-3 py-1 text-xs font-medium text-primary hover:border-primary hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
                            >
                              {preset.label}
                            </button>
                          ))}
                      </div>

                      {/* BUG-07: Optional actual cash tendered + live change calculation for Split CASH leg */}
                      <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2.5 rounded-[4px] border border-hairline bg-surface-1 p-3">
                        <div>
                          <label
                            htmlFor={`${uid}-split-cash-tendered`}
                            className="block text-[11px] font-medium text-ink-muted mb-1"
                          >
                            {pick(
                              'เงินสดที่ลูกค้ายื่นให้จริง (เว้นว่าง = พอดี)',
                              'ເງິນສົດທີ່ລູກຄ້າຍື່ນໃຫ້ຈິງ (ປະຫວ່າງ = ພໍດີ)',
                              'Cash Tendered for Part 1 (blank = exact)'
                            )}
                          </label>
                          <input
                            id={`${uid}-split-cash-tendered`}
                            type="text"
                            inputMode="decimal"
                            value={splitCashTenderedBahtInput}
                            onChange={(e) => setSplitCashTenderedBahtInput(e.target.value)}
                            placeholder={moneyInput(splitCashSatang)}
                            className={`h-10 w-full rounded-[4px] border border-hairline bg-canvas px-3 text-sm font-medium text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
                          />
                        </div>
                        <div className="flex flex-col justify-center rounded-[4px] border border-hairline bg-canvas px-3 py-1.5">
                          <span className="text-[11px] text-ink-muted">
                            {pick('เงินทอนส่วนเงินสด', 'ເງິນທອນສ່ວນເງິນສົດ', 'Cash Leg Change')}
                          </span>
                          <span
                            className={`font-google-display text-lg font-medium tabular-nums-google ${
                              splitCashTenderedSatang < splitCashSatang
                                ? 'text-danger'
                                : 'text-primary'
                            }`}
                          >
                            {splitCashTenderedSatang < splitCashSatang
                              ? pick('รับเงินไม่พอ', 'ຮັບເງິນບໍ່ພໍ', 'Insufficient')
                              : money(splitCashChangeSatang)}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="border-t border-hairline pt-3 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-medium text-ink-muted">
                          {pick('ส่วนที่ 2: ชำระยอดคงเหลือ', 'ສ່ວນທີ 2: ຊຳລະຍອດທີ່ເຫຼືອ', 'Part 2: Pay remainder')}{' '}
                          {money(splitRemainingSatang)}{' '}
                          {pick('ด้วย', 'ດ້ວຍ', 'via')}
                        </span>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setSplitSecondMethod('PROMPTPAY_QR');
                              setSlipVerificationModal(null);
                              if (splitRemainingSatang > 0) {
                                void loadPromptPayQr(splitRemainingSatang);
                              }
                            }}
                            className={`rounded-[48px] border px-3.5 py-1.5 text-xs font-medium ${UI_INTERACTION.focusButton} ${splitSecondMethod === 'PROMPTPAY_QR'
                              ? 'border-primary bg-primary text-white hover:bg-primary-hover'
                              : 'border-hairline bg-canvas text-ink-soft hover:border-primary hover:text-primary'
                              }`}
                          >
                            {qrMethodLabel}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSplitSecondMethod('CARD');
                              setSlipVerificationModal(null);
                              clearPromptPayQrState();
                            }}
                            className={`rounded-[48px] border px-3.5 py-1.5 text-xs font-medium ${UI_INTERACTION.focusButton} ${splitSecondMethod === 'CARD'
                              ? 'border-primary bg-primary text-white hover:bg-primary-hover'
                              : 'border-hairline bg-canvas text-ink-soft hover:border-primary hover:text-primary'
                              }`}
                          >
                            {t('pos.cardTab')}
                          </button>
                        </div>
                      </div>

                      {splitSecondMethod === 'PROMPTPAY_QR' ? (
                        <div className="space-y-3">
                          <div className="flex flex-col sm:flex-row items-center gap-4 rounded-[4px] border border-hairline p-3">
                            {qrDataUrl ? (
                              <img
                                src={qrDataUrl}
                                alt={`Split ${qrMethodLabel}`}
                                className="h-28 w-28 rounded-[4px] border border-hairline shrink-0"
                              />
                            ) : (
                              <div className="h-28 w-28 rounded-[4px] border border-hairline bg-surface-1 flex items-center justify-center text-[11px] text-ink-muted shrink-0">
                                {pick('กดอัปเดต QR', 'ກົດອັບເດດ QR', 'Refresh QR')}
                              </div>
                            )}
                            <div className="text-xs space-y-1">
                              <div className="font-google-display text-sm font-medium text-ink">
                                {qrMethodLabel}: {money(splitRemainingSatang)}
                              </div>
                              <p className="text-ink-muted">
                                {isLaos
                                  ? pick(
                                    'สแกนหรือกรอกเลข Ref สลิปสำหรับยอดโอนส่วนที่ 2',
                                    'ສະແກນ ຫຼື ປ້ອນເລກ Ref ສະລິບສຳລັບຍອດໂອນສ່ວນທີ 2',
                                    'Scan or enter transfer Ref for Part 2'
                                  )
                                  : pick(
                                    'สแกน Mini-QR บนสลิปลูกค้าเพื่อป้องกันสลิปซ้ำ หรือกดตรวจสลิป Step 1',
                                    'ສະແກນ Mini-QR ເທິງສະລິບລູກຄ້າເພື່ອປ້ອງກັນສະລິບຊ້ຳ ຫຼື ກົດກວດສະລິບ Step 1',
                                    'Scan slip Mini-QR to prevent duplicate reuse or run Step 1 check'
                                  )}
                              </p>
                            </div>
                          </div>

                          {isLaos && (
                            <select
                              aria-label={t('pos.laoSlipBankLabel')}
                              value={laoSenderBankCode}
                              onChange={(e) => {
                                setLaoSenderBankCode(e.target.value);
                                setSlipVerificationModal(null);
                              }}
                              className={`h-10 w-full rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink ${UI_INTERACTION.focusSelect}`}
                            >
                              {LAO_BANKS.map((bank) => (
                                <option key={bank.code} value={bank.code}>
                                  {bank.code} — {locale === 'lo' ? bank.displayNameLao : locale === 'en' ? bank.displayNameEn : bank.displayNameThai}
                                </option>
                              ))}
                            </select>
                          )}

                          <input
                            type="text"
                            data-scanner-slip-allow="true"
                            aria-label={pick('ข้อมูลสลิปสำหรับส่วนที่ 2', 'ຂໍ້ມູນສະລິບສ່ວນທີ 2', 'Part 2 Slip Ref')}
                            value={slipMiniQrInput}
                            onChange={(e) => {
                              setSlipMiniQrInput(e.target.value);
                              setSlipVerificationModal(null);
                            }}
                            placeholder={
                              isLaos
                                ? t('pos.laoSlipRefPlaceholder')
                                : pick(
                                  'ยิงปืน 2D สแกนสลิปส่วนที่ 2 ได้ทันที...',
                                  'ຍິງສະແກນ 2D ສະລິບສ່ວນທີ 2 ໄດ້ທັນທີ...',
                                  'Scan Part 2 transfer slip Mini-QR...'
                                )
                            }
                            className={`h-10 w-full rounded-[4px] border border-hairline px-3 text-xs text-ink placeholder:text-ink-muted ${UI_INTERACTION.focusControl}`}
                          />

                          {!slipVerificationModal?.valid ? (
                            <div className="space-y-2">
                              <button
                                type="button"
                                disabled={
                                  processingCheckout ||
                                  splitCashSatang <= 0 ||
                                  splitRemainingSatang <= 0
                                }
                                onClick={() => void handleVerifySlipStep1(splitRemainingSatang)}
                                className={`h-[48px] w-full rounded-[48px] bg-primary px-6 font-google-display text-sm font-medium text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                              >
                                {t('pos.verifySlipBtn')} ({money(splitRemainingSatang)})
                              </button>
                              {isLaos && fiscal.laoQrVerificationPolicy === 'VISUAL_CONFIRM_ALLOWED' && (
                                <button
                                  type="button"
                                  disabled={
                                    processingCheckout ||
                                    splitCashSatang <= 0 ||
                                    splitRemainingSatang <= 0
                                  }
                                  onClick={() => void executeFinalCheckout('SPLIT', undefined)}
                                  className={`h-[42px] w-full rounded-[48px] border border-primary bg-canvas px-5 font-google-display text-xs font-medium text-primary hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
                                >
                                  {t('pos.visualConfirmOnePay')}
                                </button>
                              )}
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={
                                processingCheckout ||
                                splitCashSatang <= 0 ||
                                splitRemainingSatang <= 0
                              }
                              onClick={() =>
                                void executeFinalCheckout('SPLIT', slipMiniQrInput.trim())
                              }
                              className={`h-[50px] w-full rounded-[48px] bg-primary px-6 font-google-display text-[15px] font-medium text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                            >
                              {pick(
                                `ยืนยันแยกจ่าย (เงินสด + ${qrMethodLabel}) · เปิดลิ้นชัก & พิมพ์ใบเสร็จ`,
                                `ຢືນຢັນແຍກຈ່າຍ (ເງິນສົດ + ${qrMethodLabel}) · ພິມໃບບິນ`,
                                `Confirm Split (Cash + ${qrMethodLabel}) & Print`
                              )}
                            </button>
                          )}
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={
                            processingCheckout ||
                            effectiveDueNowSatang <= 0 ||
                            splitCashSatang <= 0 ||
                            splitRemainingSatang <= 0
                          }
                          onClick={() => void executeFinalCheckout('SPLIT')}
                          className={`h-[50px] w-full rounded-[48px] bg-primary px-6 font-google-display text-[15px] font-medium text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                        >
                          {pick(
                            'ยืนยันแยกจ่าย (เงินสด + บัตร EDC) · เปิดลิ้นชัก & พิมพ์ใบเสร็จ',
                            'ຢືນຢັນແຍກຈ່າຍ (ເງິນສົດ + ບັດ EDC) · ພິມໃບບິນ',
                            'Confirm Split (Cash + Card) & Print'
                          )}
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}
            </>
            )}
          </div>
        </div>
      </ModalDialog>
  );
};
