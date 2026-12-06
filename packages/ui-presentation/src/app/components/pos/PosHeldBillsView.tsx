/**
 * RUBE-STOCK-POS v3.1 Modular POS Sub-Component: PosHeldBillsView
 * Extracted from PosRegisterWorkspace.tsx (Stage R4).
 */

import { UI_INTERACTION } from '../ui/UiPrimitives.tsx';
import { RefreshCw, PauseCircle, Lock, Clock, PlayCircle } from 'lucide-react';
import { canApproveVoidWithoutOverride } from '../../utils/rbac.ts';
import type { BusinessProfile } from '../../../../../shared-contracts/src/ipc-commands.ts';
import { type HeldBillRecordDto, type StaffUserDto } from '../../types.ts';
import { formatOrderTypeLabel } from '../../utils/profile-domain.ts';
import { useI18n } from '../../i18n/index.tsx';
import React from 'react';

export interface PosHeldBillsViewProps {
  currentUser: StaffUserDto;
  handleOpenVoidHeldBillModal: (held: HeldBillRecordDto) => void;
  handleRecallHeldBill: (held: HeldBillRecordDto) => Promise<void>;
  heldBills: HeldBillRecordDto[];
  outletId: string;
  posSubView: "STUDIO_CARDS" | "SCAN_LEDGER" | "HELD_BILLS" | "QR_ORDERS" | "ORDER_HISTORY";
  profile: BusinessProfile;
  refreshServerHeldBills: () => Promise<void>;
  syncingHeldBills: boolean;
}

export const PosHeldBillsView: React.FC<PosHeldBillsViewProps> = ({
  currentUser,
  handleOpenVoidHeldBillModal,
  handleRecallHeldBill,
  heldBills,
  outletId,
  posSubView,
  profile,
  refreshServerHeldBills,
  syncingHeldBills,
}) => {
  const { dateTime, locale, money, pick, t } = useI18n();
  return (
<>
        {posSubView === 'HELD_BILLS' && (
          <div
            role="tabpanel"
            id="pos-panel-HELD_BILLS"
            aria-labelledby="pos-tab-HELD_BILLS"
            className="rube-card-elevated rounded-2xl overflow-hidden"
          >
            <div className="border-b border-hairline bg-surface-1 px-6 py-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-google-display text-[20px] font-normal text-ink">
                  {pick(
                    `รายการบิลที่พักไว้บนเซิร์ฟเวอร์ (Synced Held Bills · ${outletId})`,
                    `ລາຍການບິນທີ່ພັກໄວ້ໃນເຊີບເວີ (Synced Held Bills · ${outletId})`,
                    `Synced Held Bills (${outletId})`
                  )}
                </h3>
                <p className="text-sm text-ink-muted">
                  {pick(
                    'ซิงค์ลงฐานข้อมูลหลักอัตโนมัติ — พักบิลที่เครื่องจุดขาย 1 แล้วเรียกคิดเงินที่เครื่องจุดขาย 2 ได้ทันที (ปุ่มลัด F8)',
                    'ຊິງຄ໌ລົງຖານຂໍ້ມູນຫຼັກອັດຕະໂນມັດ — ພັກບິນທີ່ເຄື່ອງ 1 ແລ້ວເອີ້ນຄິດເງິນທີ່ເຄື່ອງ 2 ໄດ້ທັນທີ (ປຸ່ມລັດ F8)',
                    'Synced to local database automatically — hold at one terminal and recall at another (F8)'
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void refreshServerHeldBills()}
                className={`inline-flex h-10 items-center gap-1.5 rounded-[48px] border border-hairline bg-canvas px-4 font-google-display text-xs font-medium text-primary hover:border-primary hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${syncingHeldBills ? 'animate-spin' : ''}`} />
                <span>{pick('รีเฟรชบิลพักข้ามเครื่อง', 'ໂຫຼດບິນພັກຄືນໃໝ່', 'Refresh Held Bills')}</span>
              </button>
            </div>

            {heldBills.length === 0 ? (
              <div className="py-16 text-center px-6">
                <PauseCircle className="h-10 w-10 text-ink-muted mx-auto mb-3" />
                <p className="font-google-display text-[18px] text-ink">
                  {pick('ไม่มีรายการบิลที่พักไว้ขณะนี้', 'ບໍ່ມີລາຍການບິນທີ່ພັກໄວ້ໃນຂະນະນີ້', 'No held bills at the moment')}
                </p>
                <p className="text-sm text-ink-muted mt-1">
                  {pick(
                    'เมื่อมีสินค้าในตะกร้า สามารถกดปุ่ม "พักบิล (F8)" เพื่อเก็บรายการไว้ชั่วคราวได้ทันที',
                    'ເມື່ອມີສິນຄ້າໃນກະຕ່າ ສາມາດກົດປຸ່ມ "ພັກບິນ (F8)" ເພື່ອເກັບລາຍການໄວ້ຊົ່ວຄາວໄດ້ທັນທີ',
                    'With items in the cart, press "Hold (F8)" to park the bill safely.'
                  )}
                </p>
              </div>
            ) : (
              <div className="divide-y divide-hairline">
                {heldBills.map((h) => {
                  const hasKdsItems = h.cart.some((c) => c.kdsDispatched);
                  const isCurrentlyClaimed = Boolean(h.activeClaimToken);
                  const requiresPinToVoidHeld = !canApproveVoidWithoutOverride(currentUser.role);
                  return (
                    <div
                      key={h.id}
                      className="p-6 flex flex-wrap items-center justify-between gap-4 hover:bg-surface-1 transition-colors duration-200"
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-google-display text-[20px] font-normal text-ink">
                            {h.referenceLabel}
                          </span>
                          <span className="rounded-[4px] border border-hairline bg-surface-1 px-2 py-0.5 text-xs text-ink-muted">
                            {formatOrderTypeLabel(h.orderType, profile, locale)}
                          </span>
                          <span className="inline-flex items-center gap-1 rounded-[4px] border border-primary/30 bg-primary-soft px-2 py-0.5 text-[11px] font-medium text-primary-dark">
                            <Lock className="h-3 w-3" />
                            {hasKdsItems && profile !== 'RETAIL'
                              ? profile === 'CONSTRUCTION'
                                ? pick('ส่งลานจัดวัสดุ (ล็อก)', 'ສົ່ງລານຈັດວັດສະດຸ (ລັອກ)', 'Yard Sent (Locked)')
                                : pick('ส่งครัว KDS (ล็อก)', 'ສົ່ງຄົວ KDS (ລັອກ)', 'KDS Sent (Locked)')
                              : pick('บิลพัก (ล็อก)', 'ບິນພັກ (ລັອກ)', 'Held Bill (Locked)')}
                          </span>
                          {isCurrentlyClaimed && (
                            <span className="inline-flex items-center gap-1 rounded-[4px] border border-danger/40 bg-danger-soft px-2 py-0.5 text-[11px] font-medium text-danger">
                              {pick('กำลังคิดเงิน', 'ກຳລັງຄິດເງິນ', 'Claimed')} ({h.activeClaimedByName ?? 'POS'})
                            </span>
                          )}
                        </div>
                        <p className="text-sm text-ink-muted">
                          {h.cart.map((c) => c.itemName).join(', ')}
                        </p>
                        <div className="text-xs text-ink-muted flex items-center gap-2">
                          <Clock className="h-3.5 w-3.5" />
                          <span>
                            {pick('พักเมื่อ', 'ພັກເມື່ອ', 'Held at')} {dateTime(h.heldAtIso)}
                          </span>
                          <span>·</span>
                          <span>
                            {pick('โดย', 'ໂດຍ', 'By')} {h.heldByName}
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-3">
                        <div className="text-right mr-2">
                          <div className="text-xs text-ink-muted">{t('pos.netPayable')}</div>
                          <div className="font-google-display text-[24px] font-normal text-ink tabular-nums-google">
                            {money(h.totalSatang)}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleOpenVoidHeldBillModal(h)}
                          className={`inline-flex h-[46px] items-center gap-1.5 rounded-[48px] border border-danger/40 bg-canvas px-4 font-google-display text-sm font-medium text-danger hover:bg-danger-soft ${UI_INTERACTION.focusButton}`}
                        >
                          <Lock className="h-3.5 w-3.5" />
                          <span>
                            {requiresPinToVoidHeld
                              ? pick('ยกเลิกบิลพัก (PIN)', 'ຍົກເລີກບິນພັກ (PIN)', 'Void Bill (PIN)')
                              : pick('ยกเลิกบิลพัก', 'ຍົກເລີກບິນພັກ', 'Void Held Bill')}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRecallHeldBill(h)}
                          className={`flex h-[46px] items-center gap-2 rounded-[48px] bg-primary px-6 font-google-display text-sm font-medium tracking-[0.5px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                        >
                          <PlayCircle className="h-4 w-4" />
                          <span>
                            {isCurrentlyClaimed
                              ? pick('เรียกคิดเงินต่อ', 'ດຶງມາຄິດເງິນຕໍ່', 'Resume Claim')
                              : pick('เรียกบิลคิดเงิน', 'ເອີ້ນບິນຄິດເງິນ', 'Recall Bill')}
                          </span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </>
  );
};
