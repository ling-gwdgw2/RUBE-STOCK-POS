/**
 * RUBE-STOCK-POS v3.1 Modular Warehouse Sub-Component: WarehouseModifiersTab
 * Extracted from WarehouseWorkspace.tsx (Stage R4).
 */

import { UI_INTERACTION } from '../ui/UiPrimitives.tsx';
import { type ComponentRole, type BootstrapPayload } from '../../types.ts';
import { Trash2 } from 'lucide-react';
import React, { type Dispatch, type SetStateAction } from 'react';
import { useI18n } from '../../i18n/index.tsx';
import { isVariantInProfileDomain } from '../../utils/profile-domain.ts';

import type { WmsSubTab } from './warehouse-types.ts';
import type { CurrencyCode } from '../../../../../shared-contracts/src/currency.ts';

export interface WarehouseModifiersTabProps {
  bootstrap: BootstrapPayload;
  busy: boolean;
  currencyCode: CurrencyCode;
  handleCreateModifierGroup: () => Promise<void>;
  handleCreateModifierItem: () => Promise<void>;
  modCompVariantId: string;
  modGroupName: string;
  modGroupRequired: boolean;
  modGroupType: "SINGLE" | "MULTIPLE";
  modItemName: string;
  modMode: "FIXED_QTY_DELTA" | "ROLE_SCALE_BPS";
  modPriceDeltaBaht: string;
  modQtyDeltaInput: string;
  modRoleTarget: ComponentRole;
  modScalePctInput: string;
  modTargetGroupId: string;
  setConfirmDeleteMod: Dispatch<SetStateAction<{ kind: "group" | "item"; id: string; name: string; } | null>>;
  setModCompVariantId: Dispatch<SetStateAction<string>>;
  setModGroupName: Dispatch<SetStateAction<string>>;
  setModGroupRequired: Dispatch<SetStateAction<boolean>>;
  setModGroupType: Dispatch<SetStateAction<"SINGLE" | "MULTIPLE">>;
  setModItemName: Dispatch<SetStateAction<string>>;
  setModMode: Dispatch<SetStateAction<"FIXED_QTY_DELTA" | "ROLE_SCALE_BPS">>;
  setModPriceDeltaBaht: Dispatch<SetStateAction<string>>;
  setModQtyDeltaInput: Dispatch<SetStateAction<string>>;
  setModRoleTarget: Dispatch<SetStateAction<ComponentRole>>;
  setModScalePctInput: Dispatch<SetStateAction<string>>;
  setModTargetGroupId: Dispatch<SetStateAction<string>>;
  subTab: WmsSubTab;
  uid: string;
}

export const WarehouseModifiersTab: React.FC<WarehouseModifiersTabProps> = ({
  bootstrap,
  busy,
  currencyCode,
  handleCreateModifierGroup,
  handleCreateModifierItem,
  modCompVariantId,
  modGroupName,
  modGroupRequired,
  modGroupType,
  modItemName,
  modMode,
  modPriceDeltaBaht,
  modQtyDeltaInput,
  modRoleTarget,
  modScalePctInput,
  modTargetGroupId,
  setConfirmDeleteMod,
  setModCompVariantId,
  setModGroupName,
  setModGroupRequired,
  setModGroupType,
  setModItemName,
  setModMode,
  setModPriceDeltaBaht,
  setModQtyDeltaInput,
  setModRoleTarget,
  setModScalePctInput,
  setModTargetGroupId,
  subTab,
  uid,
}) => {
  const { money, pick } = useI18n();
  return (
<>
      {subTab === 'MODIFIERS' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          <div className="xl:col-span-5 space-y-5">
            {/* Create Group */}
            <div className="rounded-[4px] border border-hairline bg-canvas p-6 space-y-4 text-xs">
              <h3 className="font-google-display text-[18px] font-normal text-ink">
                {pick(
                  '1. สร้างกลุ่มตัวเลือกเสริมใหม่ (ความหวาน / ท็อปปิ้ง)',
                  '1. ສ້າງກຸ່ມຕົວເລືອກເສີມໃໝ່ (ຄວາມຫວານ / ທັອບປິ້ງ)',
                  '1. Create Modifier Group (Sweetness / Toppings)'
                )}
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <input
                  type="text"
                  aria-label={pick('ชื่อกลุ่มตัวเลือกเสริม', 'ຊື່ກຸ່ມຕົວເລືອກເສີມ', 'Modifier group name')}
                  placeholder={pick('ชื่อกลุ่มตัวเลือก...', 'ຊື່ກຸ່ມຕົວເລືອກ...', 'Group name...')}
                  value={modGroupName}
                  onChange={(e) => setModGroupName(e.target.value)}
                  className={`sm:col-span-2 h-11 rounded-[4px] border border-hairline bg-canvas px-3.5 text-ink placeholder:text-ink-muted ${UI_INTERACTION.focusControl}`}
                />
                <select
                  aria-label={pick('ประเภทการเลือกกลุ่มตัวเลือก', 'ປະເພດການເລືອກກຸ່ມຕົວເລືອກ', 'Modifier selection type')}
                  value={modGroupType}
                  onChange={(e) => {
                    const nextType = e.target.value as 'SINGLE' | 'MULTIPLE';
                    setModGroupType(nextType);
                    setModGroupRequired(nextType === 'SINGLE');
                  }}
                  className={`h-11 rounded-[4px] border border-hairline bg-canvas px-2.5 text-ink ${UI_INTERACTION.focusSelect}`}
                >
                  <option value="SINGLE">{pick('เลือก 1 ข้อ', 'ເລືອກ 1 ຂໍ້', 'Single Choice')}</option>
                  <option value="MULTIPLE">{pick('เลือกหลายข้อ', 'ເລືອກຫຼາຍຂໍ້', 'Multi-Select')}</option>
                </select>
              </div>
              <label className="flex items-center gap-2 text-xs text-ink-soft cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={modGroupRequired}
                  onChange={(e) => setModGroupRequired(e.target.checked)}
                  className="h-4 w-4 rounded border-hairline accent-primary"
                />
                <span>
                  {pick(
                    'บังคับลูกค้าเลือกอย่างน้อย 1 ข้อก่อนสั่ง (Required)',
                    'ບັງຄັບລູກຄ້າເລືອກຢ່າງໜ້ອຍ 1 ຂໍ້ກ່ອນສັ່ງ (Required)',
                    'Require at least 1 option before ordering (Required)'
                  )}
                </span>
              </label>
              <button
                type="button"
                disabled={busy || !modGroupName.trim()}
                onClick={() => void handleCreateModifierGroup()}
                className={`h-[46px] w-full rounded-[48px] bg-primary px-5 font-google-display text-xs font-medium tracking-[0.5px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
              >
                {pick('+ สร้างกลุ่มตัวเลือกเสริม', '+ ສ້າງກຸ່ມຕົວເລືອກເສີມ', '+ Create Modifier Group')}
              </button>
            </div>

            {/* Create Modifier Item */}
            <div className="rounded-[4px] border border-hairline bg-canvas p-6 space-y-4 text-xs">
              <h3 className="font-google-display text-[18px] font-normal text-ink">
                {pick('2. เพิ่มรายการย่อยในกลุ่มตัวเลือก', '2. ເພີ່ມລາຍການຍ່ອຍໃນກຸ່ມຕົວເລືອກ', '2. Add Option to Modifier Group')}
              </h3>
              {bootstrap.modifierGroups.length === 0 ? (
                <div className="rounded-[8px] bg-primary-soft p-4 text-xs text-ink">
                  {pick(
                    'กรุณาสร้างกลุ่มตัวเลือกเสริมในฟอร์มด้านบนอย่างน้อย 1 กลุ่มก่อนเพิ่มรายการย่อย',
                    'ກະລຸນາສ້າງກຸ່ມຕົວເລືອກເສີມໃນຟອມດ້ານເທິງຢ່າງໜ້ອຍ 1 ກຸ່ມກ່ອນເພີ່ມລາຍການຍ່ອຍ',
                    'Create at least 1 modifier group above before adding options'
                  )}
                </div>
              ) : (
                <>
                  <div>
                    <label htmlFor={`${uid}-mod-group`} className="block text-ink-muted mb-1">
                      {pick('เลือกกลุ่มเป้าหมาย', 'ເລືອກກຸ່ມເປົ້າໝາຍ', 'Target Group')}
                    </label>
                    <select
                      id={`${uid}-mod-group`}
                      value={modTargetGroupId}
                      onChange={(e) => setModTargetGroupId(e.target.value)}
                      className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3 text-ink ${UI_INTERACTION.focusSelect}`}
                    >
                      {bootstrap.modifierGroups.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name} ({g.selectionType})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label htmlFor={`${uid}-mod-name`} className="block text-ink-muted mb-1">
                        {pick('ชื่อตัวเลือก', 'ຊື່ຕົວເລືອກ', 'Option Name')}
                      </label>
                      <input
                        id={`${uid}-mod-name`}
                        type="text"
                        placeholder={pick('เช่น หวานน้อย 25%, เพิ่มบุก', 'ເຊັ່ນ ຫວານໜ້ອຍ 25%, ເພີ່ມໄຂ່ມຸກ', 'e.g. 25% Sugar, Extra Boba')}
                        value={modItemName}
                        onChange={(e) => setModItemName(e.target.value)}
                        className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3 text-ink placeholder:text-ink-muted ${UI_INTERACTION.focusControl}`}
                      />
                    </div>
                    <div>
                      <label htmlFor={`${uid}-mod-price`} className="block text-ink-muted mb-1">
                        {pick('ราคาบวกเพิ่ม', 'ລາຄາບວກເພີ່ມ', 'Price Delta')} ({currencyCode})
                      </label>
                      <input
                        id={`${uid}-mod-price`}
                        type="text"
                        value={modPriceDeltaBaht}
                        onChange={(e) => setModPriceDeltaBaht(e.target.value)}
                        className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3 text-right text-primary-hover font-medium tabular-nums-google ${UI_INTERACTION.focusControl}`}
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor={`${uid}-mod-mode`} className="block text-ink-muted mb-1">
                      {pick('กลไกตัดสต็อกเบื้องหลัง', 'ກົນໄກຕັດສະຕັອກເບື້ອງຫຼັງ', 'Backend Stock Deduction Mode')}
                    </label>
                    <select
                      id={`${uid}-mod-mode`}
                      value={modMode}
                      onChange={(e) =>
                        setModMode(e.target.value as 'FIXED_QTY_DELTA' | 'ROLE_SCALE_BPS')
                      }
                      className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3 text-ink ${UI_INTERACTION.focusSelect}`}
                    >
                      <option value="FIXED_QTY_DELTA">
                        {pick('ตัดสต็อกวัตถุดิบตามปริมาณคงที่ (+40g)', 'ຕັດສະຕັອກວັດຖຸດິບຕາມປະລິມານຄົງທີ່ (+40g)', 'Fixed Ingredient Qty Delta (+40g)')}
                      </option>
                      <option value="ROLE_SCALE_BPS">
                        {pick('ปรับเปอร์เซ็นต์ตามบทบาทวัตถุดิบ (-75%)', 'ປັບເປີເຊັນຕາມບົດບາດວັດຖຸດິບ (-75%)', 'Scale Ingredient Role % (-75%)')}
                      </option>
                    </select>
                  </div>

                  {modMode === 'FIXED_QTY_DELTA' ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label htmlFor={`${uid}-mod-comp`} className="block text-ink-muted mb-1">
                          {pick('วัตถุดิบที่จะตัดเพิ่ม', 'ວັດຖຸດິບທີ່ຈະຕັດເພີ່ມ', 'Extra Deducted Ingredient')}
                        </label>
                        <select
                          id={`${uid}-mod-comp`}
                          value={modCompVariantId}
                          onChange={(e) => setModCompVariantId(e.target.value)}
                          className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3 text-ink ${UI_INTERACTION.focusSelect}`}
                        >
                          <option value="">
                            {pick('ไม่ตัดสต็อกวัตถุดิบ (ปรับราคาอย่างเดียว)', 'ບໍ່ຕັດສະຕັອກວັດຖຸດິບ (ປັບລາຄາຢ່າງດຽວ)', 'No stock deduction (price adjustment only)')}
                          </option>
                          {bootstrap.catalogDetailed
                            .filter((v) =>
                              isVariantInProfileDomain(v, bootstrap.profile, 'WAREHOUSE')
                            )
                            .map((v) => (
                              <option key={v.id} value={v.id}>
                                {v.itemName} ({v.unitName})
                              </option>
                            ))}
                        </select>
                      </div>
                      <div>
                        <label htmlFor={`${uid}-mod-qty`} className="block text-ink-muted mb-1">
                          {pick('ปริมาณที่ตัดเพิ่ม', 'ປະລິມານທີ່ຕັດເພີ່ມ', 'Additional Deduction Qty')}
                        </label>
                        <input
                          id={`${uid}-mod-qty`}
                          type="text"
                          value={modQtyDeltaInput}
                          onChange={(e) => setModQtyDeltaInput(e.target.value)}
                          className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3 text-right text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label htmlFor={`${uid}-mod-role`} className="block text-ink-muted mb-1">
                          {pick('บทบาทวัตถุดิบในสูตร', 'ບົດບາດວັດຖຸດິບໃນສູດ', 'Recipe Component Role')}
                        </label>
                        <select
                          id={`${uid}-mod-role`}
                          value={modRoleTarget}
                          onChange={(e) => setModRoleTarget(e.target.value as ComponentRole)}
                          className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3 text-ink ${UI_INTERACTION.focusSelect}`}
                        >
                          <option value="SWEETENER">{pick('SWEETENER (ความหวาน/ไซรัป)', 'SWEETENER (ຄວາມຫວານ/ນ້ຳເຊື່ອມ)', 'SWEETENER (Sugar / Syrup)')}</option>
                          <option value="COFFEE_SHOT">{pick('COFFEE_SHOT (ช็อตกาแฟ)', 'COFFEE_SHOT (ຊັອດກາເຟ)', 'COFFEE_SHOT (Espresso)')}</option>
                          <option value="MILK_BASE">{pick('MILK_BASE (นม)', 'MILK_BASE (ນົມ)', 'MILK_BASE (Milk)')}</option>
                          <option value="TEA_BASE">{pick('TEA_BASE (เบสชา)', 'TEA_BASE (ເບສຊາ)', 'TEA_BASE (Tea Base)')}</option>
                        </select>
                      </div>
                      <div>
                        <label htmlFor={`${uid}-mod-scale`} className="block text-ink-muted mb-1">
                          {pick('% ที่เปลี่ยนแปลง (เช่น -50)', '% ທີ່ປ່ຽນແປງ (ເຊັ່ນ -50)', '% Change (e.g. -50)')}
                        </label>
                        <input
                          id={`${uid}-mod-scale`}
                          type="text"
                          value={modScalePctInput}
                          onChange={(e) => setModScalePctInput(e.target.value)}
                          className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3 text-right text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
                        />
                      </div>
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={busy || !modItemName.trim() || !modTargetGroupId}
                    onClick={() => void handleCreateModifierItem()}
                    className={`h-[46px] w-full rounded-[48px] bg-primary px-5 font-google-display text-xs font-medium tracking-[0.5px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                  >
                    {pick('+ บันทึกตัวเลือกเสริมเข้าสู่หน้าขาย POS', '+ ບັນທຶກຕົວເລືອກເສີມເຂົ້າສູ່ໜ້າຂາຍ POS', '+ Save Option to POS Menu')}
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Existing Modifier Groups & Items List */}
          <div className="xl:col-span-7 space-y-4">
            {bootstrap.modifierGroups.length === 0 ? (
              <div className="rounded-[4px] border border-hairline bg-canvas p-12 text-center text-xs text-ink-muted">
                {pick(
                  'ยังไม่มีกลุ่มตัวเลือกเสริมในระบบ — สร้างกลุ่มใหม่ทางด้านซ้าย (เช่น ระดับความหวาน, ท็อปปิ้ง)',
                  'ຍັງບໍ່ມີກຸ່ມຕົວເລືອກເສີມໃນລະບົບ — ສ້າງກຸ່ມໃໝ່ທາງດ້ານຊ້າຍ (ເຊັ່ນ ລະດັບຄວາມຫວານ, ທັອບປິ້ງ)',
                  'No modifier groups yet — create one on the left (e.g. Sweetness, Toppings)'
                )}
              </div>
            ) : (
              bootstrap.modifierGroups.map((group) => (
                <div
                  key={group.id}
                  className="rounded-[4px] border border-hairline bg-canvas p-5 space-y-4"
                >
                  <div className="flex items-center justify-between border-b border-hairline pb-3">
                    <div className="flex items-center gap-2.5">
                      <span className="font-google-display text-[18px] font-normal text-ink">
                        {group.name}
                      </span>
                      <span className="rounded-[48px] border border-hairline bg-surface-1 px-2.5 py-0.5 text-[11px] font-medium text-primary-dark">
                        {group.selectionType}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setConfirmDeleteMod({ kind: 'group', id: group.id, name: group.name })
                      }
                      className={`rounded-[48px] border border-hairline bg-canvas px-3 py-1 text-xs font-medium text-ink-muted hover:border-ink hover:text-ink flex items-center gap-1 ${UI_INTERACTION.focusButton}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" /> {pick('ลบกลุ่ม', 'ລຶບກຸ່ມ', 'Delete Group')}
                    </button>
                  </div>

                  {group.modifiers.length === 0 ? (
                    <div className="rounded-[4px] border border-hairline bg-surface-1 py-5 text-center text-xs text-ink-muted">
                      {pick('ยังไม่มีตัวเลือกย่อยในกลุ่มนี้', 'ຍັງບໍ່ມີຕົວເລືອກຍ່ອຍໃນກຸ່ມນີ້', 'No options in this group yet')}
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {group.modifiers.map((mod) => (
                        <div
                          key={mod.id}
                          className="rounded-[4px] border border-hairline bg-surface-1 p-3.5 flex items-center justify-between text-xs"
                        >
                          <div>
                            <div className="font-medium text-ink">{mod.name}</div>
                            <div className="text-[11px] tabular-nums-google text-primary-hover mt-0.5">
                              {mod.priceDeltaSatang > 0
                                ? `+${money(mod.priceDeltaSatang)}`
                                : mod.priceDeltaSatang < 0
                                  ? `-${money(Math.abs(mod.priceDeltaSatang))}`
                                  : pick('ไม่บวกราคา', 'ບໍ່ບວກລາຄາ', 'No charge')}{' '}
                              ·{' '}
                              <span className="text-ink-muted">
                                {mod.modifierMode === 'ROLE_SCALE_BPS'
                                  ? `${mod.targetComponentRole} ${mod.scaleBasisPoints / 100}%`
                                  : mod.componentVariantId
                                    ? `${mod.quantityDeltaMilli >= 0 ? '+' : ''}${mod.quantityDeltaMilli / 1000} ${pick('หน่วย', 'ໜ່ວຍ', 'units')}`
                                    : pick('ไม่ตัดสต็อก', 'ບໍ່ຕັດສະຕັອກ', 'No stock deduction')}
                              </span>
                            </div>
                          </div>
                          <button
                            type="button"
                            aria-label={pick(`ลบ ${mod.name}`, `ລຶບ ${mod.name}`, `Delete ${mod.name}`)}
                            onClick={() =>
                              setConfirmDeleteMod({ kind: 'item', id: mod.id, name: mod.name })
                            }
                            className={`flex h-11 w-11 items-center justify-center rounded-full text-ink-muted hover:bg-canvas hover:text-ink ${UI_INTERACTION.focusButton}`}
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}
      </>
  );
};
