/**
 * RUBE-STOCK-POS v3.1 Modular Warehouse Sub-Component: WarehousePrepBuildTab
 * Extracted from WarehouseWorkspace.tsx (Stage R4).
 */

import { Factory } from 'lucide-react';
import { UI_INTERACTION } from '../ui/UiPrimitives.tsx';
import { formatMilliUnitsToQtyString } from '../../../../../shared-contracts/src/fixed-point.ts';
import { type CatalogVariantDetailDto } from '../../types.ts';
import React, { type Dispatch, type SetStateAction } from 'react';
import { useI18n } from '../../i18n/index.tsx';

import type { WmsSubTab } from '../WarehouseWorkspace.tsx';

export interface WarehousePrepBuildTabProps {
  busy: boolean;
  handlePrepBuild: () => Promise<void>;
  prepCandidates: CatalogVariantDetailDto[];
  prepQtyInput: string;
  prepVariantId: string;
  setPrepQtyInput: Dispatch<SetStateAction<string>>;
  setPrepVariantId: Dispatch<SetStateAction<string>>;
  subTab: WmsSubTab;
  uid: string;
}

export const WarehousePrepBuildTab: React.FC<WarehousePrepBuildTabProps> = ({
  busy,
  handlePrepBuild,
  prepCandidates,
  prepQtyInput,
  prepVariantId,
  setPrepQtyInput,
  setPrepVariantId,
  subTab,
  uid,
}) => {
  const { pick } = useI18n();
  return (
<>
      {subTab === 'PREP_BUILD' && (
        <div className="rounded-[4px] border border-hairline bg-canvas overflow-hidden max-w-2xl">
          <div className="bg-hero p-6 text-white">
            <div className="flex items-center gap-2 text-xs uppercase tracking-[0.5px] text-white/75">
              <Factory className="h-4 w-4 text-primary" />
              <span>Pre-Built Batch Production (use_production = 1)</span>
            </div>
            <h3 className="mt-1.5 font-google-display text-[26px] font-normal leading-[34px] tracking-[-0.25px]">
              {pick('สั่งผลิตของเตรียมขายล่วงหน้า', 'ສັ່ງຜະລິດຂອງກຽມຂາຍລ່ວງໜ້າ', 'Build Pre-Built Batch Inventory')}
            </h3>
            <p className="text-xs text-white/75 mt-1">
              {pick(
                'ตัดสต็อกวัตถุดิบตั้งต้นทันทีและคำนวณต้นทุน MAC ของวัตถุดิบกึ่งสำเร็จรูปล็อตใหม่',
                'ຕັດສະຕັອກວັດຖຸດິບຕັ້ງຕົ້ນທັນທີ ແລະ ຄຳນວນຕົ້ນທຶນ MAC ຂອງວັດຖຸດິບເຄິ່ງສຳເລັດຮູບລັອດໃໝ່',
                'Deducts raw ingredients immediately and updates MAC for the pre-built batch'
              )}
            </p>
          </div>

          <div className="p-6 space-y-5">
            {prepCandidates.length === 0 ? (
              <div className="rounded-[4px] border border-hairline bg-surface-1 p-5 text-xs text-ink-muted">
                {pick(
                  'ยังไม่มีสินค้ากึ่งสำเร็จรูปในคลัง กรุณาสร้างรายการในแท็บ "ทะเบียนสินค้า & คลัง" และติ๊กเลือก ',
                  'ຍັງບໍ່ມີສິນຄ້າເຄິ່ງສຳເລັດຮູບໃນສາງ ກະລຸນາສ້າງລາຍການໃນແທັບ "ທະບຽນສິນຄ້າ & ສາງ" ແລະ ຕິກເລືອກ ',
                  'No pre-built items yet — create one in "Catalog & Stock" and check '
                )}
                <strong className="text-ink">
                  {pick('ต้มเตรียมล่วงหน้า (Pre-Built)', 'ຕົ້ມກຽມລ່ວງໜ້າ (Pre-Built)', 'Pre-Built Batch')}
                </strong>{' '}
                {pick('ก่อนสั่งผลิต', 'ກ່ອນສັ່ງຜະລິດ', 'before producing.')}
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                <div>
                  <label htmlFor={`${uid}-prep-var`} className="block font-medium text-ink-muted mb-1.5">
                    {pick('เลือกรายการกึ่งสำเร็จรูป (Pre-Built Node)', 'ເລືອກລາຍການເຄິ່ງສຳເລັດຮູບ (Pre-Built Node)', 'Select Pre-Built Item')}
                  </label>
                  <select
                    id={`${uid}-prep-var`}
                    value={prepVariantId}
                    onChange={(e) => setPrepVariantId(e.target.value)}
                    className={`h-12 w-full rounded-[4px] border border-hairline bg-canvas px-3.5 text-ink ${UI_INTERACTION.focusSelect}`}
                  >
                    {prepCandidates.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.itemName} ({pick('คงเหลือ', 'ຄົງເຫຼືອ', 'On Hand')}{' '}
                        {formatMilliUnitsToQtyString(c.inStockMilli, c.unitName)})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor={`${uid}-prep-qty`} className="block font-medium text-ink-muted mb-1.5">
                    {pick('ปริมาณที่ผลิตได้ในรอบนี้', 'ປະລິມານທີ່ຜະລິດໄດ້ໃນຮອບນີ້', 'Batch Yield Quantity')}
                  </label>
                  <input
                    id={`${uid}-prep-qty`}
                    type="text"
                    value={prepQtyInput}
                    onChange={(e) => setPrepQtyInput(e.target.value)}
                    className={`h-12 w-full rounded-[4px] border border-hairline bg-canvas px-3.5 text-base font-medium text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
                  />
                </div>
              </div>
            )}

            <button
              type="button"
              disabled={busy || prepCandidates.length === 0}
              onClick={() => void handlePrepBuild()}
              className={`h-[50px] w-full rounded-[48px] bg-primary px-6 font-google-display text-sm font-medium tracking-[0.5px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
            >
              {pick(
                'บันทึกการผลิตล็อตใหม่ & ตัดวัตถุดิบตั้งต้นอัตโนมัติ',
                'ບັນທຶກການຜະລິດລັອດໃໝ່ & ຕັດວັດຖຸດິບຕັ້ງຕົ້ນອັດຕະໂນມັດ',
                'Record Production Batch & Deduct Raw Ingredients'
              )}
            </button>
          </div>
        </div>
      )}
      </>
  );
};
