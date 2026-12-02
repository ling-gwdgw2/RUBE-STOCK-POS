/**
 * RUBE-STOCK-POS v3.1 Modular POS Sub-Component: PosModifierModal
 * Extracted from PosRegisterWorkspace.tsx (Stage R4).
 */

import { ModalDialog, UI_INTERACTION } from '../ui/UiPrimitives.tsx';
import { Sparkles, X, Minus, Plus } from 'lucide-react';
import { parseDecimalStringToScaledInt, roundDivBigInt, SCALE_MILLI } from '../../../../../shared-contracts/src/fixed-point.ts';
import { type CartItem, type CatalogVariantDetailDto, type ModifierDto, type ModifierGroupWithItemsDto } from '../../types.ts';
import React, { type Dispatch, type SetStateAction } from 'react';
import { useI18n } from '../../i18n/index.tsx';

export interface PosModifierModalProps {
  addVariantToCartDirect: (variant: CatalogVariantDetailDto, qtyMilli: number, modifierIds?: string[]) => void;
  customizingVariant: CatalogVariantDetailDto | null;
  draftModIds: string[];
  draftQtyInput: string;
  editingModifierCartKey: string | null;
  modifiersById: Map<string, ModifierDto>;
  onToast: (msg: string, tone?: "success" | "warn" | "error" | undefined) => void;
  resolveVariantModifierGroups: (variant: CatalogVariantDetailDto | null | undefined) => ModifierGroupWithItemsDto[];
  setCart: Dispatch<SetStateAction<CartItem[]>>;
  setCustomizingVariant: Dispatch<SetStateAction<CatalogVariantDetailDto | null>>;
  setDraftModIds: Dispatch<SetStateAction<string[]>>;
  setDraftQtyInput: Dispatch<SetStateAction<string>>;
  setEditingModifierCartKey: Dispatch<SetStateAction<string | null>>;
  uid: string;
}

export const PosModifierModal: React.FC<PosModifierModalProps> = ({
  addVariantToCartDirect,
  customizingVariant,
  draftModIds,
  draftQtyInput,
  editingModifierCartKey,
  modifiersById,
  onToast,
  resolveVariantModifierGroups,
  setCart,
  setCustomizingVariant,
  setDraftModIds,
  setDraftQtyInput,
  setEditingModifierCartKey,
  uid,
}) => {
  const { money, pick, t } = useI18n();
  return (
      <ModalDialog
        open={Boolean(customizingVariant)}
        onClose={() => {
          setCustomizingVariant(null);
          setEditingModifierCartKey(null);
        }}
        labelledBy={`${uid}-modifier-title`}
        maxWidthClass="max-w-lg"
      >
        {customizingVariant && (
          <>
            <div className="flex items-center justify-between border-b border-hairline px-6 py-4 shrink-0">
              <div>
                <h3 id={`${uid}-modifier-title`} className="font-google-display text-[22px] font-normal text-ink">
                  {editingModifierCartKey
                    ? `${pick('แก้ไขตัวเลือก:', 'ແກ້ໄຂຕົວເລືອກ:', 'Edit options:')} ${customizingVariant.itemName}`
                    : customizingVariant.itemName}
                </h3>
                <p className="text-xs text-ink-muted flex items-center gap-1.5 mt-0.5">
                  <Sparkles className="h-3.5 w-3.5 text-primary" />
                  {pick(
                    'ปรับสัดส่วนวัตถุดิบอัตโนมัติตามบทบาทในสูตร (Stock-Aware Modifiers)',
                    'ປັບສັດສ່ວນວັດຖຸດິບອັດຕະໂນມັດຕາມບົດບາດໃນສູດ (Stock-Aware Modifiers)',
                    'Automatically scales recipe ingredients by modifier role'
                  )}
                </p>
              </div>
              <button
                type="button"
                aria-label={pick('ปิดหน้าต่างตัวเลือกเสริม', 'ປິດໜ້າຕ່າງຕົວເລືອກເສີມ', 'Close modifiers dialog')}
                onClick={() => {
                  setCustomizingVariant(null);
                  setEditingModifierCartKey(null);
                }}
                className={`flex h-10 w-10 items-center justify-center rounded-full text-ink-muted hover:bg-surface-1 hover:text-ink ${UI_INTERACTION.focusButton}`}
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-6 space-y-5 overflow-y-auto flex-1">
              {resolveVariantModifierGroups(customizingVariant).map((group) => (
                <div key={group.id} className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-google-display text-sm font-medium text-ink">
                      {group.name}
                    </span>
                    <span className="text-xs text-ink-muted">
                      {group.selectionType === 'SINGLE'
                        ? pick('เลือก 1 รายการ', 'ເລືອກ 1 ລາຍການ', 'Choose 1')
                        : pick('เลือกได้หลายรายการ', 'ເລືອກໄດ້ຫຼາຍລາຍການ', 'Choose multiple')}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    {group.modifiers.map((mod) => {
                      const active = draftModIds.includes(mod.id);
                      return (
                        <button
                          key={mod.id}
                          type="button"
                          onClick={() => {
                            if (group.selectionType === 'SINGLE') {
                              const otherIds = new Set(group.modifiers.map((m) => m.id));
                              setDraftModIds((prev) => [
                                ...prev.filter((id) => !otherIds.has(id)),
                                mod.id,
                              ]);
                            } else {
                              setDraftModIds((prev) =>
                                prev.includes(mod.id)
                                  ? prev.filter((id) => id !== mod.id)
                                  : [...prev, mod.id]
                              );
                            }
                          }}
                          className={`min-h-[68px] rounded-[4px] border p-3.5 text-left ${UI_INTERACTION.focusButton} ${active
                            ? 'border-primary bg-surface-1 text-ink'
                            : 'border-hairline bg-canvas text-ink-soft hover:border-primary'
                            }`}
                        >
                          <div className="font-google-display text-sm font-medium text-ink">
                            {mod.name}
                          </div>
                          <div className={`text-xs mt-1 tabular-nums-google ${active ? 'text-primary-dark font-medium' : 'text-primary'}`}>
                            {mod.priceDeltaSatang > 0
                              ? `+${money(mod.priceDeltaSatang)}`
                              : mod.priceDeltaSatang < 0
                                ? `-${money(Math.abs(mod.priceDeltaSatang))}`
                                : pick('ไม่เพิ่มราคา', 'ບໍ່ເພີ່ມລາຄາ', 'Free')}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}

              <div className="flex items-center justify-between pt-3 border-t border-hairline">
                <label htmlFor={`${uid}-mod-qty`} className="font-google-display text-sm font-medium text-ink">
                  {pick('จำนวน', 'ຈຳນວນ', 'Quantity')} ({customizingVariant.unitName})
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    aria-label={pick('ลดจำนวน', 'ຫຼຸດຈຳນວນ', 'Decrease quantity')}
                    onClick={() =>
                      setDraftQtyInput((prev) => {
                        const parsed = Number.parseInt(prev, 10);
                        const base = Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;
                        return String(Math.max(1, base - 1));
                      })
                    }
                    className={`flex h-11 w-11 items-center justify-center rounded-full border border-hairline text-ink hover:border-primary hover:text-primary ${UI_INTERACTION.focusButton}`}
                  >
                    <Minus className="h-4 w-4" />
                  </button>
                  <input
                    id={`${uid}-mod-qty`}
                    type="text"
                    aria-label={pick('จำนวนที่สั่ง', 'ຈຳນວນທີ່ສັ່ງ', 'Order quantity')}
                    value={draftQtyInput}
                    onChange={(e) => setDraftQtyInput(e.target.value)}
                    className={`h-11 w-20 rounded-[4px] border border-hairline text-center font-google-display text-base text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
                  />
                  <button
                    type="button"
                    aria-label={pick('เพิ่มจำนวน', 'ເພີ່ມຈຳນວນ', 'Increase quantity')}
                    onClick={() =>
                      setDraftQtyInput((prev) => {
                        const parsed = Number.parseInt(prev, 10);
                        const base = Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;
                        return String(Math.max(1, base + 1));
                      })
                    }
                    className={`flex h-11 w-11 items-center justify-center rounded-full border border-hairline text-ink hover:border-primary hover:text-primary ${UI_INTERACTION.focusButton}`}
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                </div>
              </div>
            </div>

            <div className="border-t border-hairline bg-surface-1 px-6 py-4 flex flex-wrap items-center justify-end gap-3 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setCustomizingVariant(null);
                  setEditingModifierCartKey(null);
                }}
                className={`h-[50px] rounded-[48px] border border-hairline bg-canvas px-6 font-google-display text-[15px] font-medium text-primary hover:border-primary hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={() => {
                  try {
                    const qtyMilli = Math.max(
                      1_000,
                      parseDecimalStringToScaledInt(draftQtyInput || '1', 3)
                    );
                    if (editingModifierCartKey) {
                      const sortedMods = [...draftModIds].sort();
                      const newCartKey = `${customizingVariant.id}::${sortedMods.join(',')}`;
                      setCart((prev) => {
                        const targetIdx = prev.findIndex(
                          (c) => c.cartKey === editingModifierCartKey
                        );
                        if (targetIdx < 0) return prev;
                        const duplicateIdx = prev.findIndex(
                          (c, idx) => idx !== targetIdx && c.cartKey === newCartKey
                        );
                        if (duplicateIdx >= 0) {
                          return prev
                            .map((c, idx) =>
                              idx === duplicateIdx
                                ? { ...c, quantityMilli: c.quantityMilli + qtyMilli }
                                : c
                            )
                            .filter((_, idx) => idx !== targetIdx);
                        }
                        const updated = [...prev];
                        const cur = updated[targetIdx]!;
                        updated[targetIdx] = {
                          ...cur,
                          cartKey: newCartKey,
                          quantityMilli: qtyMilli,
                          selectedModifierIds: sortedMods,
                        };
                        return updated;
                      });
                    } else {
                      addVariantToCartDirect(customizingVariant, qtyMilli, draftModIds);
                    }
                    setCustomizingVariant(null);
                    setEditingModifierCartKey(null);
                  } catch {
                    onToast(
                      pick(
                        'รูปแบบจำนวนสินค้าไม่ถูกต้อง',
                        'ຮູບແບບຈຳນວນສິນຄ້າບໍ່ຖືກຕ້ອງ',
                        'Invalid item quantity format'
                      ),
                      'error'
                    );
                  }
                }}
                className={`h-[50px] rounded-[48px] bg-primary px-8 font-google-display text-[16px] font-medium tracking-[0.5px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
              >
                {editingModifierCartKey
                  ? pick('บันทึกการแก้ไขตัวเลือก · ', 'ບັນທຶກຕົວເລືອກ · ', 'Save Modifiers · ')
                  : pick('เพิ่มลงรายการขาย · ', 'ເພີ່ມລົງບິນ · ', 'Add to Order · ')}
                {(() => {
                  const modDelta = draftModIds.reduce(
                    (s, id) => s + (modifiersById.get(id)?.priceDeltaSatang ?? 0),
                    0
                  );
                  let qtyMilli = 1_000;
                  try {
                    qtyMilli = Math.max(1_000, parseDecimalStringToScaledInt(draftQtyInput || '1', 3));
                  } catch {
                    qtyMilli = 1_000;
                  }
                  const lineTotal = Number(
                    roundDivBigInt(
                      BigInt(qtyMilli) * BigInt(customizingVariant.priceSatang + modDelta),
                      SCALE_MILLI
                    )
                  );
                  return money(lineTotal);
                })()}
              </button>
            </div>
          </>
        )}
      </ModalDialog>
  );
};
