import React, { useEffect, useId, useMemo, useState } from 'react';
import { GitBranch, Layers, Plus, ShieldAlert, Sparkles, Trash2 } from 'lucide-react';
import {
  formatMilliUnitsToQtyString,
  parseDecimalStringToScaledInt,
  roundDivBigInt,
  SCALE_BASIS_POINTS,
} from '../../../../shared-contracts/src/fixed-point.ts';
import { posTransport } from '../api/pos-transport.ts';
import { useI18n } from '../i18n/index.tsx';
import type { BootstrapPayload, ComponentRole, StaffUserDto } from '../types.ts';
import { isVariantInProfileDomain } from '../utils/profile-domain.ts';
import { canEditBomRecipes } from '../utils/rbac.ts';
import { ConfirmDialog, UI_INTERACTION } from './ui/UiPrimitives.tsx';

interface BomStudioWorkspaceProps {
  outletId?: string;
  bootstrap: BootstrapPayload;
  currentUser: StaffUserDto;
  simulationModeEnabled?: boolean;
  onRefreshState: () => Promise<void>;
  onToast: (msg: string, tone?: 'success' | 'warn' | 'error') => void;
}

const COMPONENT_ROLES: ComponentRole[] = [
  'STANDARD',
  'TEA_BASE',
  'MILK_BASE',
  'COFFEE_SHOT',
  'SWEETENER',
  'TOPPING',
  'PACKAGING',
];

export const BomStudioWorkspace: React.FC<BomStudioWorkspaceProps> = ({
  outletId = 'OUTLET-HQ',
  bootstrap,
  currentUser,
  simulationModeEnabled = false,
  onRefreshState,
  onToast,
}) => {
  const { money, pick, unitCost } = useI18n();
  const isConstruction = bootstrap.profile === 'CONSTRUCTION';
  const showModifierSim = Boolean(bootstrap.featureFlags.enableRoleBasedModifiers);
  const canEdit = canEditBomRecipes(currentUser.role);
  const compositeVariants = useMemo(
    () =>
      bootstrap.catalogDetailed.filter(
        (v) => v.isComposite && isVariantInProfileDomain(v, bootstrap.profile, 'WAREHOUSE')
      ),
    [bootstrap.catalogDetailed, bootstrap.profile]
  );

  const [selectedParentId, setSelectedParentId] = useState<string>(
    compositeVariants[0]?.id ?? ''
  );
  const [simModIds, setSimModIds] = useState<string[]>(() => {
    if (!showModifierSim) return [];
    const existingIds = new Set(bootstrap.modifiers.map((m) => m.id));
    return ['MOD-SWEET-50', 'MOD-EXTRA-BOBA'].filter((id) => existingIds.has(id));
  });
  const [simPreview, setSimPreview] = useState<{
    deductions: Array<{
      variantId: string;
      transactionType: string;
      quantityChangeMilli: number;
      unitCostMicroBaht: number;
      lineCogsMicroBaht: number;
    }>;
    totalCogsMicroBaht?: number | undefined;
    totalRecipeCogsMicroBaht?: number | undefined;
  } | null>(null);

  // Add Edge Form
  const [childVariantId, setChildVariantId] = useState<string>('');
  const [edgeRole, setEdgeRole] = useState<ComponentRole>(isConstruction ? 'STANDARD' : 'MILK_BASE');
  const [edgeQtyInput, setEdgeQtyInput] = useState<string>(isConstruction ? '1.000' : '120.000');
  const [edgeWastagePctInput, setEdgeWastagePctInput] = useState<string>(isConstruction ? '0.00' : '2.00');
  const [cycleErrorAlert, setCycleErrorAlert] = useState<string | null>(null);

  const uid = useId();
  const [confirmDeleteComp, setConfirmDeleteComp] = useState<{
    compId: string;
    compName: string;
  } | null>(null);
  const [deletingEdge, setDeletingEdge] = useState(false);

  const catalogMap = useMemo(
    () => new Map(bootstrap.catalogDetailed.map((v) => [v.id, v])),
    [bootstrap.catalogDetailed]
  );

  const selectedParent = catalogMap.get(selectedParentId);
  const directEdges = useMemo(
    () => bootstrap.bomEdges.filter((e) => e.compositeVariantId === selectedParentId),
    [bootstrap.bomEdges, selectedParentId]
  );

  const nonParentCatalog = useMemo(
    () =>
      bootstrap.catalogDetailed.filter(
        (v) =>
          v.id !== selectedParentId && isVariantInProfileDomain(v, bootstrap.profile, 'WAREHOUSE')
      ),
    [bootstrap.catalogDetailed, bootstrap.profile, selectedParentId]
  );

  const availableRoles: ComponentRole[] = isConstruction
    ? ['STANDARD', 'PACKAGING']
    : COMPONENT_ROLES;

  useEffect(() => {
    if (
      compositeVariants.length > 0 &&
      !compositeVariants.some((v) => v.id === selectedParentId)
    ) {
      setSelectedParentId(compositeVariants[0]!.id);
    } else if (compositeVariants.length === 0 && selectedParentId) {
      setSelectedParentId('');
    }
    if (nonParentCatalog.length > 0 && !nonParentCatalog.some((v) => v.id === childVariantId)) {
      setChildVariantId(nonParentCatalog[0]!.id);
    } else if (nonParentCatalog.length === 0 && childVariantId) {
      setChildVariantId('');
    }
  }, [childVariantId, compositeVariants, nonParentCatalog, selectedParentId]);

  useEffect(() => {
    if (!selectedParentId || !compositeVariants.some((v) => v.id === selectedParentId)) {
      setSimPreview(null);
      return;
    }
    let cancelled = false;
    void posTransport
      .previewBomRecipe({
        outletId,
        compositeVariantId: selectedParentId,
        qtyMilli: 1_000,
        selectedModifierIds: showModifierSim ? simModIds : [],
      })
      .then((res) => {
        if (!cancelled) {
          setSimPreview(res);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSimPreview(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [compositeVariants, outletId, selectedParentId, showModifierSim, simModIds, bootstrap.bomEdges]);

  const handleUpsertEdge = async (override?: {
    compositeVariantId: string;
    componentVariantId: string;
    componentRole: ComponentRole;
    quantityMilli: number;
    wastageBasisPoints: number;
  }) => {
    setCycleErrorAlert(null);
    try {
      const payload = override ?? {
        compositeVariantId: selectedParentId,
        componentVariantId: childVariantId,
        componentRole: edgeRole,
        quantityMilli: parseDecimalStringToScaledInt(edgeQtyInput, 3),
        wastageBasisPoints: parseDecimalStringToScaledInt(edgeWastagePctInput || '0', 2),
      };
      await posTransport.upsertBomEdge(payload);
      await onRefreshState();
      onToast(
        isConstruction
          ? pick(
              'บันทึกโครงสร้างชุดประกอบ (Kit BOM DAG) สำเร็จ',
              'ບັນທຶກໂຄງສ້າງຊຸດປະກອບ (Kit BOM DAG) ສຳເລັດ',
              'Saved kit assembly structure (BOM DAG)'
            )
          : pick(
              'บันทึกโครงสร้างสูตรการผลิต (BOM DAG) สำเร็จ',
              'ບັນທຶກໂຄງສ້າງສູດການຜະລິດ (BOM DAG) ສຳເລັດ',
              'Saved BOM recipe structure (DAG)'
            ),
        'success'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setCycleErrorAlert(msg);
      onToast(msg, 'error');
    }
  };

  const handleDeleteEdge = async (compId: string) => {
    try {
      await posTransport.deleteBomEdge(selectedParentId, compId);
      await onRefreshState();
      onToast(
        isConstruction
          ? pick(
              'ลบชิ้นส่วนออกจากชุดประกอบสำเร็จ',
              'ລຶບຊິ້ນສ່ວນອອກຈາກຊຸດປະກອບສຳເລັດ',
              'Removed part from kit assembly'
            )
          : pick(
              'ลบส่วนประกอบออกจากสูตรสำเร็จ',
              'ລຶບສ່ວນປະກອບອອກຈາກສູດສຳເລັດ',
              'Removed component from BOM recipe'
            ),
        'warn'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const totalCogsMicroBaht =
    simPreview?.totalCogsMicroBaht ?? simPreview?.totalRecipeCogsMicroBaht ?? 0;
  const totalCogsSatang = Number(roundDivBigInt(BigInt(totalCogsMicroBaht), 10_000n));
  const sellingSatang =
    (selectedParent?.priceSatang ?? 0) +
    (showModifierSim
      ? bootstrap.modifiers
          .filter((m) => simModIds.includes(m.id))
          .reduce((s, m) => s + m.priceDeltaSatang, 0)
      : 0);
  const grossMarginBps =
    sellingSatang > 0
      ? Number(
          roundDivBigInt(
            BigInt(sellingSatang - totalCogsSatang) * SCALE_BASIS_POINTS,
            BigInt(sellingSatang)
          )
        )
      : 0;
  const grossMarginTenths = Number(roundDivBigInt(BigInt(grossMarginBps), 10n));
  const grossMarginSign = grossMarginTenths < 0 ? '-' : '';
  const grossMarginAbsTenths = Math.abs(grossMarginTenths);
  const grossMarginPct = `${grossMarginSign}${Math.trunc(grossMarginAbsTenths / 10)}.${grossMarginAbsTenths % 10}`;

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      {/* LEFT: Recipe Parent Selector & DAG Edge Editor */}
      <div className="xl:col-span-7 space-y-5">
        <div className="rube-card-elevated rounded-2xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-hairline/80 pb-5">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary-soft text-primary-dark">
                <GitBranch className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <h1 className="font-google-display text-[20px] font-semibold leading-[26px] tracking-[-0.2px] text-ink">
                  {isConstruction
                    ? pick(
                        'จัดการชุดประกอบ & สูตรผสมสี (Kits & Assemblies BOM)',
                        'ຈັດການຊຸດປະກອບ & ສູດປະສົມສີ (Kits & Assemblies BOM)',
                        'Kits, Bundles & Paint Mixing (BOM)'
                      )
                    : pick(
                        'สตูดิโอผูกสูตรการผลิตหลายระดับ (Multi-Level BOM DAG)',
                        'ສະຕູດິໂອຜູກສູດການຜະລິດຫຼາຍລະດັບ (Multi-Level BOM DAG)',
                        'Multi-Level BOM Recipe Studio (DAG)'
                      )}
                </h1>
                <p className="text-xs text-ink-muted mt-1">
                  {isConstruction
                    ? pick(
                        'กำหนดรายการชิ้นส่วนย่อยของสินค้าชุด (เช่น ชุดประตู+วงกบ+ลูกบิด) เพื่อตัดสต็อกชิ้นส่วนอัตโนมัติและคำนวณต้นทุนรวม',
                        'ກຳນົດຊິ້ນສ່ວນຍ່ອຍຂອງສິນຄ້າຊຸດ ເພື່ອຕັດສະຕັອກອັດຕະໂນມັດ ແລະ ຄຳນວນຕົ້ນທຶນລວມ',
                        'Define sub-components for bundled construction kits to auto-deduct parts and calculate live cost'
                      )
                    : pick(
                        'ตรวจจับสูตรวนลูปด้วย DFS อัตโนมัติ (HTTP 422) พร้อมกฎหยุดแตกแขนงที่โหนดต้มล่วงหน้า',
                        'ກວດຈັບສູດວົນລູບດ້ວຍ DFS ອັດຕະໂນມັດ (HTTP 422) ພ້ອມກົດຢຸດແຕກແໜງທີ່ໂໜດຕົ້ມລ່ວງໜ້າ',
                        'Automatic DFS cycle guard (HTTP 422) with pre-built batch stop rule'
                      )}
                </p>
              </div>
            </div>

            <select
              aria-label={
                isConstruction
                  ? pick('เลือกสินค้าชุดประกอบ', 'ເລືອກສິນຄ້າຊຸດປະກອບ', 'Select kit or assembly')
                  : pick('เลือกเมนูผูกสูตร BOM', 'ເລືອກເມນູຜູກສູດ BOM', 'Select BOM recipe item')
              }
              value={selectedParentId}
              disabled={compositeVariants.length === 0}
              onChange={(e) => {
                setSelectedParentId(e.target.value);
                setCycleErrorAlert(null);
              }}
              className={`h-11 max-w-full rounded-[4px] border border-hairline bg-canvas px-3.5 text-xs font-medium text-ink ${UI_INTERACTION.focusSelect}`}
            >
              {compositeVariants.length === 0 ? (
                <option value="">
                  {isConstruction
                    ? pick('ยังไม่มีสินค้าชุดประกอบ', 'ຍັງບໍ່ມີສິນຄ້າຊຸດປະກອບ', 'No kit items yet')
                    : pick('ยังไม่มีเมนูผูกสูตร BOM', 'ຍັງບໍ່ມີເມນູຜູກສູດ BOM', 'No BOM recipe items yet')}
                </option>
              ) : (
                compositeVariants.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.itemName} (
                    {isConstruction
                      ? pick('ชุดประกอบ / ผสมสี', 'ຊຸດປະກອບ / ປະສົມສີ', 'Kit / Assembly')
                      : v.useProduction
                        ? pick('Pre-Built ต้มเตรียมไว้', 'Pre-Built ຕົ້ມກຽມໄວ້', 'Pre-Built Batch')
                        : pick('เมนูขายหน้าร้าน', 'ເມນູຂາຍໜ້າຮ້ານ', 'Front-of-House Menu')}
                    )
                  </option>
                ))
              )}
            </select>
          </div>

          {compositeVariants.length === 0 && (
            <div className="rounded-[8px] bg-primary-soft p-4 text-xs text-ink">
              {isConstruction
                ? pick(
                    'ยังไม่มีสินค้าชุดประกอบ — ไปที่แท็บ "คลังสินค้า & สั่งซื้อ" แล้วเพิ่ม/แก้ไขวัสดุก่อสร้าง โดยติ๊กเลือก "ขายเป็นชุดประกอบ (ตัดสต็อกชิ้นส่วนอัตโนมัติ)" ก่อนมากำหนดรายการชิ้นส่วนที่นี่',
                    'ຍັງບໍ່ມີສິນຄ້າຊຸດປະກອບ — ໄປທີ່ແທັບ "ສາງສິນຄ້າ & ສັ່ງຊື້" ແລ້ວຕິກເລືອກ "ຂາຍເປັນຊຸດປະກອບ" ກ່ອນມາກຳນົດຊິ້ນສ່ວນທີ່ນີ້',
                    'No kit items yet — open "Inventory" and check "Kit / Assembly Bundle" on a construction item before adding component parts here'
                  )
                : pick(
                    'ยังไม่มีเมนูที่เปิดใช้งานผูกสูตร BOM — กรุณาไปที่แท็บ "คลังสินค้า & สั่งซื้อ" เพื่อเพิ่มเมนูอาหาร/เครื่องดื่มแล้วติ๊กเลือก "ผูกสูตร BOM" ก่อนกำหนดส่วนผสม',
                    'ຍັງບໍ່ມີເມນູທີ່ເປີດໃຊ້ງານຜູກສູດ BOM — ກະລຸນາໄປທີ່ແທັບ "ສາງສິນຄ້າ & ສັ່ງຊື້" ເພື່ອເພີ່ມເມນູ ຫຼື ຕິກເລືອກ "ຜູກສູດ BOM" ກ່ອນກຳນົດສ່ວນປະສົມ',
                    'No BOM-enabled menu items yet — open "Inventory" and enable "Use Recipe BOM" on a menu item first'
                  )}
            </div>
          )}

          {cycleErrorAlert && (
            <div role="alert" className="rounded-[4px] border border-ink bg-surface-1 p-4 flex items-start gap-3 text-xs text-ink">
              <ShieldAlert className="h-5 w-5 text-ink shrink-0 mt-0.5" />
              <div>
                <div className="font-google-display text-sm font-medium text-ink">
                  {pick(
                    'บล็อกสูตรวนลูปอัตโนมัติ (Circular BOM Dependency Blocked)',
                    'ບລັອກສູດວົນລູບອັດຕະໂນມັດ (Circular BOM Dependency Blocked)',
                    'Circular BOM Dependency Blocked'
                  )}
                </div>
                <div className="mt-0.5 text-ink-muted tabular-nums-google">{cycleErrorAlert}</div>
              </div>
            </div>
          )}

          {/* Direct Ingredients Table */}
          <div className="overflow-x-auto rounded-[4px] border border-hairline">
            <table className="w-full text-left text-xs">
              <thead className="bg-surface-1 text-ink-muted font-medium border-b border-hairline">
                <tr>
                  <th scope="col" className="py-3 px-4">
                    {isConstruction
                      ? pick('ชิ้นส่วน / วัสดุประกอบย่อย', 'ຊິ້ນສ່ວນ / ວັດສະດຸປະກອບຍ່ອຍ', 'Component Part')
                      : pick('วัตถุดิบ / ส่วนประกอบย่อย', 'ວັດຖຸດິບ / ສ່ວນປະກອບຍ່ອຍ', 'Ingredient / Sub-Component')}
                  </th>
                  <th scope="col" className="py-3 px-4">
                    {pick('บทบาท (Role)', 'ບົດບາດ (Role)', 'Role')}
                  </th>
                  <th scope="col" className="py-3 px-4 text-right">
                    {isConstruction
                      ? pick('ปริมาณต่อ 1 ชุด', 'ປະລິມານຕໍ່ 1 ຊຸດ', 'Qty / Kit')
                      : pick('ปริมาณต่อสูตร', 'ປະລິມານຕໍ່ສູດ', 'Qty / Batch')}
                  </th>
                  <th scope="col" className="py-3 px-4 text-right">
                    {pick('เผื่อสูญเสีย', 'ເຜື່ອສູນເສຍ', 'Wastage')}
                  </th>
                  <th scope="col" className="py-3 px-4 text-center">
                    {pick('โหมดตัดสต็อก', 'ໂໝດຕັດສະຕັອກ', 'Deduction Mode')}
                  </th>
                  <th scope="col" className="py-3 px-4 text-right">
                    {pick('ลบ', 'ລຶບ', 'Remove')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline bg-canvas">
                {directEdges.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-ink-muted">
                      {isConstruction
                        ? pick(
                            'ยังไม่มีชิ้นส่วนในชุดประกอบนี้',
                            'ຍັງບໍ່ມີຊິ້ນສ່ວນໃນຊຸດປະກອບນີ້',
                            'No component parts added to this kit yet'
                          )
                        : pick(
                            'ยังไม่มีส่วนประกอบในสูตรนี้',
                            'ຍັງບໍ່ມີສ່ວນປະກອບໃນສູດນີ້',
                            'No ingredients added to this recipe yet'
                          )}
                    </td>
                  </tr>
                ) : (
                  directEdges.map((edge) => {
                    const child = catalogMap.get(edge.componentVariantId);
                    const childName = child?.itemName ?? edge.componentVariantId;
                    return (
                      <tr key={edge.componentVariantId} className="hover:bg-surface-1 transition-colors duration-150">
                        <td className="py-3 px-4">
                          <div className="font-google-display text-sm font-medium text-ink">
                            {childName}
                          </div>
                          <div className="text-[11px] text-ink-muted tabular-nums-google">
                            {edge.componentVariantId}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <span className="rounded-[4px] border border-hairline bg-surface-1 px-2 py-0.5 text-[11px] font-medium text-ink">
                            {edge.componentRole}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right text-ink tabular-nums-google">
                          {formatMilliUnitsToQtyString(edge.quantityMilli, child?.unitName ?? '')}
                        </td>
                        <td className="py-3 px-4 text-right text-ink-muted tabular-nums-google">
                          {(edge.wastageBasisPoints / 100).toFixed(2)}%
                        </td>
                        <td className="py-3 px-4 text-center">
                          {child?.useProduction ? (
                            <span className="rounded-[48px] bg-primary-soft px-2.5 py-0.5 text-[11px] font-medium text-primary-dark">
                              {pick('หยุดที่ Pre-Built', 'ຢຸດທີ່ Pre-Built', 'Stop at Pre-Built')}
                            </span>
                          ) : child?.isComposite ? (
                            <span className="rounded-[48px] border border-primary px-2.5 py-0.5 text-[11px] font-medium text-primary-hover">
                              {pick('แตกแขนงต่อ', 'ແຕກແໜງຕໍ່', 'Expand Sub-BOM')}
                            </span>
                          ) : (
                            <span className="text-[11px] text-ink-muted">
                              {isConstruction
                                ? pick('ตัดสต็อกชิ้นส่วนตรง', 'ຕັດສະຕັອກຊິ້ນສ່ວນໂດຍກົງ', 'Direct Part Deduction')
                                : pick('ตัดวัตถุดิบตรง', 'ຕັດວັດຖຸດິບໂດຍກົງ', 'Direct Raw Deduction')}
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right">
                          {canEdit ? (
                            <button
                              type="button"
                              aria-label={pick(`ลบ ${childName}`, `ລຶບ ${childName}`, `Remove ${childName}`)}
                              onClick={() =>
                                setConfirmDeleteComp({
                                  compId: edge.componentVariantId,
                                  compName: childName,
                                })
                              }
                              className={`inline-flex h-11 w-11 items-center justify-center rounded-full text-ink-muted hover:bg-surface-1 hover:text-ink ${UI_INTERACTION.focusButton}`}
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          ) : (
                            <span className="text-ink-muted">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Add / Update Edge Form (OWNER / MANAGER) */}
          {canEdit ? (
            <div className="rounded-[4px] border border-hairline bg-surface-1 p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-google-display text-sm font-medium text-ink flex items-center gap-1.5">
                  <Plus className="h-4 w-4 text-primary" />
                  {isConstruction
                    ? pick(
                        'เพิ่มหรือปรับจำนวนชิ้นส่วนในชุดประกอบ',
                        'ເພີ່ມ ຫຼື ປັບຈຳນວນຊິ້ນສ່ວນໃນຊຸດປະກອບ',
                        'Add or Update Kit Component Part'
                      )
                    : pick(
                        'เพิ่มหรือปรับสัดส่วนวัตถุดิบในสูตร',
                        'ເພີ່ມ ຫຼື ປັບສັດສ່ວນວັດຖຸດິບໃນສູດ',
                        'Add or Update Recipe Ingredient'
                      )}
                </span>
                {simulationModeEnabled &&
                  (isConstruction
                    ? Boolean(selectedParentId)
                    : catalogMap.has('VAR-RAW-DRY-BOBA') && catalogMap.has('VAR-RAW-BOBA')) && (
                    <button
                      type="button"
                      onClick={() =>
                        void handleUpsertEdge(
                          isConstruction
                            ? {
                                compositeVariantId: selectedParentId,
                                componentVariantId: selectedParentId,
                                componentRole: 'STANDARD',
                                quantityMilli: 1_000,
                                wastageBasisPoints: 0,
                              }
                            : {
                                compositeVariantId: 'VAR-RAW-DRY-BOBA',
                                componentVariantId: 'VAR-RAW-BOBA',
                                componentRole: 'STANDARD',
                                quantityMilli: 1_000,
                                wastageBasisPoints: 0,
                              }
                        )
                      }
                      className={`rounded-[48px] border border-hairline bg-canvas px-3.5 py-1.5 text-xs font-medium text-primary hover:border-primary hover:bg-primary-soft/40 ${UI_INTERACTION.focusButton}`}
                    >
                      {isConstruction
                        ? pick(
                            'ทดสอบจำลองชุดประกอบวนลูป (Test DFS Guard)',
                            'ທົດສອບຈຳລອງຊຸດປະກອບວົນລູບ (Test DFS Guard)',
                            'Test Circular Kit Guard (DFS)'
                          )
                        : pick(
                            'ทดสอบจำลองสูตรวนลูป (Test DFS Guard)',
                            'ທົດສອບຈຳລອງສູດວົນລູບ (Test DFS Guard)',
                            'Test Circular BOM Guard (DFS)'
                          )}
                    </button>
                  )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 text-xs">
                <div className="sm:col-span-5">
                  <label htmlFor={`${uid}-comp`} className="block text-ink-muted mb-1">
                    {isConstruction
                      ? pick('เลือกชิ้นส่วน / วัสดุประกอบ', 'ເລືອກຊິ້ນສ່ວນ / ວັດສະດຸປະກອບ', 'Select Component Part')
                      : pick('เลือกวัตถุดิบ', 'ເລືອກວັດຖຸດິບ', 'Select Ingredient')}
                  </label>
                  <select
                    id={`${uid}-comp`}
                    value={childVariantId}
                    onChange={(e) => setChildVariantId(e.target.value)}
                    className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3 text-ink ${UI_INTERACTION.focusSelect}`}
                  >
                    {nonParentCatalog.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.itemName} ({v.unitName})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-3">
                  <label htmlFor={`${uid}-role`} className="block text-ink-muted mb-1">
                    {pick('บทบาท (Role)', 'ບົດບາດ (Role)', 'Role')}
                  </label>
                  <select
                    id={`${uid}-role`}
                    value={availableRoles.includes(edgeRole) ? edgeRole : 'STANDARD'}
                    onChange={(e) => setEdgeRole(e.target.value as ComponentRole)}
                    className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3 text-ink ${UI_INTERACTION.focusSelect}`}
                  >
                    {availableRoles.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor={`${uid}-qty`} className="block text-ink-muted mb-1">
                    {pick('ปริมาณ', 'ປະລິມານ', 'Qty')}
                  </label>
                  <input
                    id={`${uid}-qty`}
                    type="text"
                    value={edgeQtyInput}
                    onChange={(e) => setEdgeQtyInput(e.target.value)}
                    className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3 text-right text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor={`${uid}-waste`} className="block text-ink-muted mb-1">
                    {pick('สูญเสีย (%)', 'ສູນເສຍ (%)', 'Waste (%)')}
                  </label>
                  <input
                    id={`${uid}-waste`}
                    type="text"
                    value={edgeWastagePctInput}
                    onChange={(e) => setEdgeWastagePctInput(e.target.value)}
                    className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3 text-right text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
                  />
                </div>
              </div>

              <button
                type="button"
                disabled={!selectedParent || nonParentCatalog.length === 0}
                onClick={() => void handleUpsertEdge()}
                className={`h-[48px] w-full rounded-[48px] bg-primary px-6 font-google-display text-sm font-medium tracking-[0.5px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
              >
                {selectedParent
                  ? isConstruction
                    ? pick(
                        `บันทึกชิ้นส่วนเข้าชุดประกอบ ${selectedParent.itemName}`,
                        `ບັນທຶກຊິ້ນສ່ວນເຂົ້າຊຸດປະກອບ ${selectedParent.itemName}`,
                        `Save Part to ${selectedParent.itemName}`
                      )
                    : pick(
                        `บันทึกส่วนประกอบเข้าสูตร ${selectedParent.itemName}`,
                        `ບັນທຶກສ່ວນປະກອບເຂົ້າສູດ ${selectedParent.itemName}`,
                        `Save Ingredient to ${selectedParent.itemName}`
                      )
                  : isConstruction
                    ? pick(
                        'กรุณาเพิ่มสินค้าชุดประกอบในคลังสินค้าก่อน',
                        'ກະລຸນາເພີ່ມສິນຄ້າຊຸດປະກອບໃນສາງສິນຄ້າກ່ອນ',
                        'Create a kit assembly item in Warehouse first'
                      )
                    : pick(
                        'กรุณาเพิ่มเมนูผูกสูตร BOM ในคลังสินค้าก่อน',
                        'ກະລຸນາເພີ່ມເມນູຜູກສູດ BOM ໃນສາງສິນຄ້າກ່ອນ',
                        'Create a BOM menu item in Warehouse first'
                      )}
              </button>
            </div>
          ) : (
            <div className="rounded-[4px] border border-hairline bg-surface-1 px-4 py-3 text-xs text-ink-muted">
              {isConstruction
                ? pick(
                    'โหมดดูรายการชุดประกอบสำหรับฝ่ายคลังสินค้า (Read-Only) — สามารถแก้ไขหรือลบชิ้นส่วนได้โดยผู้จัดการร้าน (MANAGER) หรือเจ้าของร้าน (OWNER)',
                    'ໂໝດເບິ່ງຊຸດປະກອບສຳລັບຝ່າຍສາງ (Read-Only) — ແກ້ໄຂ ຫຼື ລຶບໄດ້ໂດຍ MANAGER ຫຼື OWNER',
                    'Read-Only Kit BOM view for Warehouse staff — Manager or Owner role required to modify parts'
                  )
                : pick(
                    'โหมดดูสูตรการผลิตสำหรับฝ่ายคลังสินค้า (Read-Only) — สามารถแก้ไขหรือลบส่วนประกอบได้โดยผู้จัดการร้าน (MANAGER) หรือเจ้าของร้าน (OWNER)',
                    'ໂໝດເບິ່ງສູດການຜະລິດສຳລັບຝ່າຍສາງ (Read-Only) — ແກ້ໄຂ ຫຼື ລຶບໄດ້ໂດຍຜູ້ຈັດການ (MANAGER) ຫຼື ເຈົ້າຂອງຮ້ານ (OWNER)',
                    'Read-Only BOM view for Warehouse staff — Manager or Owner role required to modify ingredients'
                  )}
            </div>
          )}
        </div>
      </div>

      {/* RIGHT: Live Recipe Costing, Margin & Role-Modifier Simulator */}
      <div className="xl:col-span-5 rounded-[4px] border border-hairline bg-canvas overflow-hidden">
        {/* Canonical Near-Black Hero KPI Band */}
        <div className="bg-hero p-6 text-white space-y-4">
          <div className="flex items-center gap-2 text-xs uppercase tracking-[0.5px] text-white/75">
            <Layers className="h-4 w-4 text-primary" />
            <span>Live COGS &amp; Gross Margin Simulator</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <div className="text-xs text-white/70">
                {pick('ราคาขายรวม', 'ລາຄາຂາຍລວມ', 'Selling Price')}
              </div>
              <div className="mt-1 font-google-display text-[26px] font-normal leading-[32px] tracking-[-0.25px] text-white tabular-nums-google">
                {money(sellingSatang)}
              </div>
            </div>
            <div>
              <div className="text-xs text-white/70">
                {isConstruction
                  ? pick('ต้นทุนชุดประกอบ (COGS)', 'ຕົ້ນທຶນຊຸດປະກອບ (COGS)', 'Kit COGS')
                  : pick('ต้นทุนสูตร (COGS)', 'ຕົ້ນທຶນສູດ (COGS)', 'Recipe COGS')}
              </div>
              <div className="mt-1 font-google-display text-[26px] font-normal leading-[32px] tracking-[-0.25px] text-white tabular-nums-google">
                {unitCost(totalCogsMicroBaht)}
              </div>
            </div>
            <div>
              <div className="text-xs text-white/70">
                {pick('กำไรขั้นต้น (GP)', 'ກຳໄລຂັ້ນຕົ້ນ (GP)', 'Gross Margin (GP)')}
              </div>
              <div className="mt-1 font-google-display text-[26px] font-normal leading-[32px] tracking-[-0.25px] text-primary tabular-nums-google">
                {grossMarginPct}%
              </div>
            </div>
          </div>
        </div>

        <div className="p-6 space-y-5 bg-canvas">
          {showModifierSim && (
            <div>
              <div className="font-google-display text-sm font-medium text-ink mb-2">
                {pick(
                  'ทดลองเลือกตัวเลือกเสริม (ความหวาน / ท็อปปิ้ง)',
                  'ທົດລອງເລືອກຕົວເລືອກເສີມ (ຄວາມຫວານ / ທັອບປິ້ງ)',
                  'Simulate Modifiers (Sweetness / Toppings)'
                )}
              </div>
              {bootstrap.modifiers.length === 0 ? (
                <div className="rounded-[4px] border border-hairline bg-surface-1 px-3.5 py-2.5 text-xs text-ink-muted">
                  {pick(
                    'ยังไม่มีตัวเลือกเสริม — สามารถเพิ่มได้ที่แท็บ "คลังสินค้า & สั่งซื้อ → ตัวเลือกเสริม"',
                    'ຍັງບໍ່ມີຕົວເລືອກເສີມ — ສາມາດເພີ່ມໄດ້ທີ່ແທັບ "ສາງສິນຄ້າ & ສັ່ງຊື້ → ຕົວເລືອກເສີມ"',
                    'No modifiers yet — create modifiers under "Inventory → Modifiers"'
                  )}
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {bootstrap.modifiers.map((mod) => {
                    const active = simModIds.includes(mod.id);
                    return (
                      <button
                        key={mod.id}
                        type="button"
                        onClick={() =>
                          setSimModIds((prev) =>
                            prev.includes(mod.id) ? prev.filter((x) => x !== mod.id) : [...prev, mod.id]
                          )
                        }
                        className={`min-h-[38px] rounded-[48px] border px-3.5 text-xs font-medium ${UI_INTERACTION.focusButton} ${
                          active
                            ? 'border-primary bg-primary text-white hover:bg-primary-hover'
                            : 'border-hairline bg-canvas text-ink-soft hover:border-primary hover:text-primary'
                        }`}
                      >
                        {mod.name}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div className={`${showModifierSim ? 'border-t border-hairline pt-4 ' : ''}space-y-3`}>
            <div className="flex items-center gap-2 text-xs font-medium text-ink-muted">
              <Sparkles className="h-4 w-4 text-primary" />
              <span>
                {isConstruction
                  ? pick(
                      'รายการชิ้นส่วนที่จะถูกตัดออกจากคลังจริงเมื่อขาย 1 ชุด',
                      'ລາຍການຊິ້ນສ່ວນທີ່ຈະຖືກຕັດອອກຈາກສາງຈິງເມື່ອຂາຍ 1 ຊຸດ',
                      'Actual Component Deductions per 1 Kit Sold'
                    )
                  : pick(
                      'รายการวัตถุดิบที่จะถูกตัดออกจากคลังจริงเมื่อขาย 1 หน่วย',
                      'ລາຍການວັດຖຸດິບທີ່ຈະຖືກຕັດອອກຈາກສາງຈິງເມື່ອຂາຍ 1 ໜ່ວຍ',
                      'Actual Inventory Deductions per 1 Unit Sold'
                    )}
              </span>
            </div>

            <div className="divide-y divide-hairline rounded-[4px] border border-hairline">
              {!simPreview || simPreview.deductions.length === 0 ? (
                <div className="py-8 px-4 text-center text-xs text-ink-muted">
                  {isConstruction
                    ? pick(
                        'ยังไม่มีรายการชิ้นส่วนที่จะถูกตัดสต็อกในชุดประกอบนี้',
                        'ຍັງບໍ່ມີລາຍການຊິ້ນສ່ວນທີ່ຈະຖືກຕັດສະຕັອກໃນຊຸດປະກອບນີ້',
                        'No part stock deductions configured for this kit'
                      )
                    : pick(
                        'ยังไม่มีรายการวัตถุดิบที่จะถูกตัดสต็อกในสูตรนี้',
                        'ຍັງບໍ່ມີລາຍການວັດຖຸດິບທີ່ຈະຖືກຕັດສະຕັອກໃນສູດນີ້',
                        'No stock deductions configured for this recipe'
                      )}
                </div>
              ) : (
                simPreview.deductions.map((d, idx) => {
                  const v = catalogMap.get(d.variantId);
                  return (
                    <div
                      key={`${d.variantId}-${idx}`}
                      className="px-4 py-3 flex items-center justify-between text-xs bg-canvas hover:bg-surface-1 transition-colors duration-150"
                    >
                      <div>
                        <div className="font-google-display text-sm font-medium text-ink">
                          {v?.itemName ?? d.variantId}
                        </div>
                        <div className="text-[11px] text-ink-muted tabular-nums-google">
                          {d.transactionType} · MAC {unitCost(d.unitCostMicroBaht)}
                        </div>
                      </div>
                      <div className="text-right tabular-nums-google">
                        <div className="font-google-display text-sm font-medium text-ink">
                          {formatMilliUnitsToQtyString(d.quantityChangeMilli, v?.unitName ?? '')}
                        </div>
                        <div className="text-[11px] text-primary-hover">
                          {pick('ทุน', 'ທຶນ', 'Cost')} {unitCost(d.lineCogsMicroBaht)}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(confirmDeleteComp)}
        title={
          isConstruction
            ? pick(
                `ลบชิ้นส่วน "${confirmDeleteComp?.compName ?? ''}" ออกจากชุดประกอบ?`,
                `ລຶບຊິ້ນສ່ວນ "${confirmDeleteComp?.compName ?? ''}" ອອກຈາກຊຸດປະກອບ?`,
                `Remove "${confirmDeleteComp?.compName ?? ''}" from kit?`
              )
            : pick(
                `ลบส่วนประกอบ "${confirmDeleteComp?.compName ?? ''}" ออกจากสูตร?`,
                `ລຶບສ່ວນປະກອບ "${confirmDeleteComp?.compName ?? ''}" ອອກຈາກສູດ?`,
                `Remove "${confirmDeleteComp?.compName ?? ''}" from recipe?`
              )
        }
        description={
          isConstruction
            ? pick(
                'การลบชิ้นส่วนจะมีผลต่อการคำนวณต้นทุน COGS และการตัดสต็อกชิ้นส่วนสำหรับการขายครั้งถัดไป',
                'ການລຶບຊິ້ນສ່ວນຈະມີຜົນຕໍ່ການຄຳນວນຕົ້ນທຶນ COGS ແລະ ການຕັດສະຕັອກສຳລັບການຂາຍຄັ້ງຕໍ່ໄປ',
                'Removing this part affects COGS calculation and component deductions on subsequent sales'
              )
            : pick(
                'การลบส่วนประกอบจะมีผลต่อการคำนวณต้นทุน COGS และการตัดสต็อกวัตถุดิบสำหรับการขายครั้งถัดไป',
                'ການລຶບສ່ວນປະກອບຈະມີຜົນຕໍ່ການຄຳນວນຕົ້ນທຶນ COGS ແລະ ການຕັດສະຕັອກສຳລັບການຂາຍຄັ້ງຕໍ່ໄປ',
                'Removing this ingredient affects COGS calculation and raw material deductions on subsequent sales'
              )
        }
        confirmLabel={
          isConstruction
            ? pick('ยืนยันลบชิ้นส่วน', 'ຢືນຢັນລຶບຊິ້ນສ່ວນ', 'Confirm Removal')
            : pick('ยืนยันลบส่วนประกอบ', 'ຢືນຢັນລຶບສ່ວນປະກອບ', 'Confirm Removal')
        }
        tone="danger"
        busy={deletingEdge}
        onCancel={() => {
          if (!deletingEdge) setConfirmDeleteComp(null);
        }}
        onConfirm={() => {
          if (!confirmDeleteComp) return;
          setDeletingEdge(true);
          void handleDeleteEdge(confirmDeleteComp.compId).finally(() => {
            setDeletingEdge(false);
            setConfirmDeleteComp(null);
          });
        }}
      />
    </div>
  );
};
