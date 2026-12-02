/**
 * RUBE-STOCK-POS v3.1 Modular Warehouse Sub-Component: QuickStockAdjustModal
 * Extracted from WarehouseWorkspace.tsx (Stage R4).
 */

import { ModalDialog, UI_INTERACTION } from '../ui/UiPrimitives.tsx';
import { formatMilliUnitsToQtyString } from '../../../../../shared-contracts/src/fixed-point.ts';
import { X } from 'lucide-react';
import { type CatalogVariantDetailDto } from '../../types.ts';
import React, { type Dispatch, type SetStateAction } from 'react';
import { useI18n } from '../../i18n/index.tsx';

export interface QuickStockAdjustModalProps {
  adjDeltaInput: string;
  adjReason: string;
  adjTarget: CatalogVariantDetailDto | null;
  busy: boolean;
  handleConfirmAdjustment: () => Promise<void>;
  setAdjDeltaInput: Dispatch<SetStateAction<string>>;
  setAdjReason: Dispatch<SetStateAction<string>>;
  setAdjTarget: Dispatch<SetStateAction<CatalogVariantDetailDto | null>>;
  uid: string;
}

export const QuickStockAdjustModal: React.FC<QuickStockAdjustModalProps> = ({
  adjDeltaInput,
  adjReason,
  adjTarget,
  busy,
  handleConfirmAdjustment,
  setAdjDeltaInput,
  setAdjReason,
  setAdjTarget,
  uid,
}) => {
  const { pick, t } = useI18n();
  return (
      <ModalDialog
        open={Boolean(adjTarget)}
        onClose={() => setAdjTarget(null)}
        labelledBy={`${uid}-adj-modal-title`}
        maxWidthClass="max-w-md"
      >
        {adjTarget && (
          <>
            <div className="border-b border-hairline px-6 py-4 flex items-start justify-between gap-2 shrink-0">
              <div>
                <h3 id={`${uid}-adj-modal-title`} className="font-google-display text-[20px] font-normal text-ink">
                  {pick('ปรับปรุงสต็อก', 'ປັບປຸງສະຕັອກ', 'Adjust Stock')} ({adjTarget.itemName})
                </h3>
                <p className="text-xs text-ink-muted mt-1">
                  {pick('คงเหลือปัจจุบัน:', 'ຄົງເຫຼືອປັດຈຸບັນ:', 'Current on hand:')}{' '}
                  <strong className="font-medium text-ink tabular-nums-google">
                    {formatMilliUnitsToQtyString(adjTarget.inStockMilli, adjTarget.unitName)}
                  </strong>
                </p>
              </div>
              <button
                type="button"
                aria-label={pick('ปิดหน้าต่างปรับปรุงสต็อก', 'ປິດໜ້າຕ່າງປັບປຸງສະຕັອກ', 'Close stock adjustment modal')}
                onClick={() => setAdjTarget(null)}
                className={`flex h-9 w-9 items-center justify-center rounded-full text-ink-muted hover:bg-surface-1 hover:text-ink shrink-0 ${UI_INTERACTION.focusButton}`}
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="p-6 space-y-4 text-xs overflow-y-auto flex-1">
              <div>
                <label htmlFor={`${uid}-adj-delta`} className="block text-ink-muted mb-1">
                  {pick(
                    'ปริมาณที่ต้องการเพิ่ม/ลด (เช่น -1.500 หรือ 5.000)',
                    'ປະລິມານທີ່ຕ້ອງການເພີ່ມ/ຫຼຸດ (ເຊັ່ນ -1.500 ຫຼື 5.000)',
                    'Quantity Adjustment Delta (e.g. -1.500 or 5.000)'
                  )}
                </label>
                <input
                  id={`${uid}-adj-delta`}
                  type="text"
                  value={adjDeltaInput}
                  onChange={(e) => setAdjDeltaInput(e.target.value)}
                  className={`h-12 w-full rounded-[4px] border border-hairline bg-canvas px-3.5 text-base font-medium text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
                />
              </div>
              <div>
                <label htmlFor={`${uid}-adj-reason`} className="block text-ink-muted mb-1">
                  {pick('สาเหตุการปรับปรุง', 'ສາເຫດການປັບປຸງ', 'Adjustment Reason')}
                </label>
                <input
                  id={`${uid}-adj-reason`}
                  type="text"
                  value={adjReason}
                  onChange={(e) => setAdjReason(e.target.value)}
                  className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3.5 text-xs text-ink ${UI_INTERACTION.focusControl}`}
                />
              </div>
            </div>
            <div className="border-t border-hairline bg-surface-1 px-6 py-4 flex justify-end gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() => setAdjTarget(null)}
                className={`h-[44px] rounded-[48px] border border-hairline bg-canvas px-5 font-google-display text-xs font-medium text-primary hover:border-primary hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleConfirmAdjustment()}
                className={`h-[44px] rounded-[48px] bg-primary px-6 font-google-display text-xs font-medium tracking-[0.5px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
              >
                {pick('ยืนยันบันทึกสมุดสต็อก', 'ຢືນຢັນບັນທຶກປຶ້ມສະຕັອກ', 'Commit Stock Adjustment')}
              </button>
            </div>
          </>
        )}
      </ModalDialog>
  );
};
