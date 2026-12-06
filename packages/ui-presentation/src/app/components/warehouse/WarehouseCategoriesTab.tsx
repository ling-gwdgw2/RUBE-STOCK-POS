/**
 * RUBE-STOCK-POS v3.1 Modular Warehouse Sub-Component: WarehouseCategoriesTab
 * Extracted from WarehouseWorkspace.tsx (Stage R4).
 */

import { FolderPlus, Trash2 } from 'lucide-react';
import { UI_INTERACTION } from '../ui/UiPrimitives.tsx';
import {
  type ShopCategoryDepartment,
  getCategoryDepartment,
  getDepartmentLabel,
  getProfileMeta,
  getWarehouseProfileCopy,
  isVariantInProfileDomain,
} from '../../utils/profile-domain.ts';
import { type BootstrapPayload, type CategoryDto } from '../../types.ts';
import React, { type Dispatch, type SetStateAction } from 'react';
import { useI18n } from '../../i18n/index.tsx';

import type { WmsSubTab } from './warehouse-types.ts';

export interface WarehouseCategoriesTabProps {
  bootstrap: BootstrapPayload;
  busy: boolean;
  catDeptInput: ShopCategoryDepartment;
  catEditingId: string | null;
  catNameInput: string;
  handleSaveCategory: (overrideName?: string | undefined, overrideDept?: ShopCategoryDepartment | undefined) => Promise<void>;
  profileWarehouseCategories: CategoryDto[];
  setCatDeptInput: Dispatch<SetStateAction<ShopCategoryDepartment>>;
  setCatEditingId: Dispatch<SetStateAction<string | null>>;
  setCatNameInput: Dispatch<SetStateAction<string>>;
  setConfirmDeleteCategory: Dispatch<SetStateAction<CategoryDto | null>>;
  subTab: WmsSubTab;
  uid: string;
}

export const WarehouseCategoriesTab: React.FC<WarehouseCategoriesTabProps> = ({
  bootstrap,
  busy,
  catDeptInput,
  catEditingId,
  catNameInput,
  handleSaveCategory,
  profileWarehouseCategories,
  setCatDeptInput,
  setCatEditingId,
  setCatNameInput,
  setConfirmDeleteCategory,
  subTab,
  uid,
}) => {
  const { locale, pick, t } = useI18n();
  const profileCopy = getWarehouseProfileCopy(bootstrap.profile, locale);
  const profileMeta = getProfileMeta(bootstrap.profile, locale);
  const showDepartmentSelector =
    bootstrap.profile === 'HOSPITALITY' || bootstrap.profile === 'HYBRID';
  return (
<>
      {subTab === 'CATEGORIES' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          <div className="xl:col-span-5 rounded-[4px] border border-hairline bg-canvas p-6 space-y-4 text-xs">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary-soft text-primary-dark">
                <FolderPlus className="h-4 w-4" />
              </div>
              <div>
                <h3 className="font-google-display text-[18px] font-normal text-ink">
                  {catEditingId
                    ? profileCopy.categoryFormEditTitle
                    : profileCopy.categoryFormCreateTitle}
                </h3>
                <p className="text-ink-muted">{profileCopy.categoryFormSubtitle}</p>
              </div>
            </div>

            <div>
              <label htmlFor={`${uid}-cat-name`} className="block text-ink-muted mb-1">
                {profileCopy.categoryNameLabel}
              </label>
              <input
                id={`${uid}-cat-name`}
                type="text"
                value={catNameInput}
                onChange={(e) => setCatNameInput(e.target.value)}
                placeholder={profileCopy.categoryNamePlaceholder}
                className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3.5 text-ink placeholder:text-ink-muted ${UI_INTERACTION.focusControl}`}
              />
            </div>

            {showDepartmentSelector && (
              <div>
                <label htmlFor={`${uid}-cat-dept`} className="block text-ink-muted mb-1">
                  {pick('ประเภทหมวดหมู่ในร้าน', 'ປະເພດໝວດໝູ່ໃນຮ້ານ', 'Category Department')}
                </label>
                <select
                  id={`${uid}-cat-dept`}
                  value={catDeptInput}
                  onChange={(e) => setCatDeptInput(e.target.value as ShopCategoryDepartment)}
                  className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3 text-ink ${UI_INTERACTION.focusSelect}`}
                >
                  {bootstrap.profile === 'HYBRID' && (
                    <option value="RETAIL">
                      {pick(
                        'สินค้าปลีกหน้าร้าน (ไม่ส่งจอครัว)',
                        'ສິນຄ້າຂາຍຍ່ອຍໜ້າຮ້ານ (ບໍ່ສົ່ງຈໍຄົວ)',
                        'Retail Counter Products (No KDS)'
                      )}
                    </option>
                  )}
                  <option value="HOSPITALITY">
                    {pick(
                      'เมนูคาเฟ่ / ร้านอาหาร (ส่งจอครัว BAR/MAIN)',
                      'ເມນູຄາເຟ່ / ຮ້ານອາຫານ (ສົ່ງຈໍຄົວ BAR/MAIN)',
                      'Café / Restaurant Menu (Kitchen/Bar KDS)'
                    )}
                  </option>
                  <option value="RAW_MATERIAL">
                    {pick(
                      'วัตถุดิบหลังร้าน / ของเตรียม (ซ่อนจากหน้าขาย POS)',
                      'ວັດຖຸດິບຫຼັງຮ້ານ / ຂອງກຽມ (ຊ່ອນຈາກໜ້າຂາຍ POS)',
                      'Back-of-House Ingredient / Prep (Hidden on POS)'
                    )}
                  </option>
                </select>
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy || !catNameInput.trim()}
                onClick={() => void handleSaveCategory()}
                className={`flex-1 h-[46px] rounded-[48px] bg-primary px-5 font-google-display text-xs font-medium tracking-[0.5px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
              >
                {catEditingId
                  ? pick('บันทึกการแก้ไขหมวดหมู่', 'ບັນທຶກການແກ້ໄຂໝວດໝູ່', 'Save Category Changes')
                  : pick('+ เพิ่มหมวดหมู่ใหม่', '+ ເພີ່ມໝວດໝູ່ໃໝ່', '+ Create Category')}
              </button>
              {catEditingId && (
                <button
                  type="button"
                  onClick={() => {
                    setCatEditingId(null);
                    setCatNameInput('');
                  }}
                  className={`h-[46px] rounded-[48px] border border-hairline bg-canvas px-4 text-xs font-medium text-ink-muted hover:border-ink hover:text-ink ${UI_INTERACTION.focusButton}`}
                >
                  {t('common.cancel')}
                </button>
              )}
            </div>
          </div>

          <div className="xl:col-span-7 rounded-[4px] border border-hairline bg-canvas overflow-hidden">
            <div className="border-b border-hairline bg-surface-1 px-5 py-4">
              <h3 className="font-google-display text-[18px] font-normal text-ink">
                {pick('รายการหมวดหมู่ทั้งหมด', 'ລາຍການໝວດໝູ່ທັງໝົດ', 'All Categories')} ({profileWarehouseCategories.length}{' '}
                {pick('หมวดหมู่', 'ໝວດໝູ່', 'categories')} · {profileMeta.shortBadge})
              </h3>
            </div>
            <div className="divide-y divide-hairline">
              {profileWarehouseCategories.length === 0 ? (
                <div className="py-12 text-center text-xs text-ink-muted">
                  {pick(
                    'ยังไม่มีหมวดหมู่ในโหมดธุรกิจนี้ — สร้างหมวดหมู่ใหม่ได้จากฟอร์มด้านซ้าย',
                    'ຍັງບໍ່ມີໝວດໝູ່ໃນໂໝດທຸລະກິດນີ້ — ສ້າງໝວດໝູ່ໃໝ່ໄດ້ຈາກຟອມດ້ານຊ້າຍ',
                    'No categories in this business profile — create one on the left'
                  )}
                </div>
              ) : (
                profileWarehouseCategories.map((cat) => {
                  const dept = getCategoryDepartment(cat);
                  const countInCat = bootstrap.catalogDetailed.filter(
                    (v) =>
                      v.categoryId === cat.id &&
                      isVariantInProfileDomain(v, bootstrap.profile, 'WAREHOUSE')
                  ).length;
                  return (
                    <div
                      key={cat.id}
                      className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs hover:bg-surface-1 transition-colors duration-150"
                    >
                      <div className="space-y-0.5">
                        <div className="font-google-display text-sm font-medium text-ink flex items-center gap-2">
                          <span>{cat.name}</span>
                          <span className="rounded-[48px] border border-hairline bg-surface-1 px-2.5 py-0.5 text-[11px] font-medium text-primary-dark">
                            {getDepartmentLabel(dept, locale, bootstrap.profile)}
                          </span>
                        </div>
                        <div className="text-[11px] text-ink-muted tabular-nums-google">
                          ID: {cat.id}
                          {showDepartmentSelector && (
                            <>
                              {' '}
                              · {pick('สถานี', 'ສະຖານີ', 'Station')} {cat.kitchenStation}
                            </>
                          )}{' '}
                          · {pick(`มี ${countInCat} รายการ`, `ມີ ${countInCat} ລາຍການ`, `${countInCat} items`)}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setCatEditingId(cat.id);
                            setCatNameInput(cat.name);
                            setCatDeptInput(dept);
                          }}
                          className={`rounded-[48px] border border-hairline bg-canvas px-3.5 py-1.5 text-[11px] font-medium text-primary hover:border-primary hover:bg-primary-soft/40 ${UI_INTERACTION.focusButton}`}
                        >
                          {pick('แก้ไขชื่อ', 'ແກ້ໄຂຊື່', 'Rename')}
                        </button>
                        <button
                          type="button"
                          aria-label={pick(`ลบหมวดหมู่ ${cat.name}`, `ລຶບໝວດໝູ່ ${cat.name}`, `Delete category ${cat.name}`)}
                          onClick={() => setConfirmDeleteCategory(cat)}
                          className={`inline-flex h-11 w-11 items-center justify-center rounded-full border border-hairline bg-canvas text-ink-muted hover:border-ink hover:text-ink ${UI_INTERACTION.focusButton}`}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
      </>
  );
};
