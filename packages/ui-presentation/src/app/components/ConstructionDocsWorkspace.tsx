import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  ClipboardList,
  FileCheck2,
  PackageCheck,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Truck,
} from 'lucide-react';
import { parseMoneyInputToMinor } from '../../../../shared-contracts/src/currency.ts';
import { formatMilliUnitsToQtyString, SCALE_MILLI } from '../../../../shared-contracts/src/fixed-point.ts';
import { posTransport } from '../api/pos-transport.ts';
import { useI18n } from '../i18n/index.tsx';
import type {
  BootstrapPayload,
  CustomerDto,
  CustomerPriceTier,
  CustomerProjectDto,
  DeliveryOrderDto,
  OrderLineRemainingDeliveryDto,
  QuotationDto,
  ReturnItemCondition,
  SalesOrderHistoryDto,
  SalesReturnDto,
  StaffUserDto,
  VariantUomPackDto,
} from '../types.ts';
import {
  openConstructionA4PrintWindow,
  type ConstructionA4StoreInfo,
} from '../utils/a4-construction-docs-printer.ts';
import { handleTabListKeyDown, ModalDialog, UI_INTERACTION } from './ui/UiPrimitives.tsx';

type DocsSubTab = 'QUOTATIONS' | 'DELIVERIES' | 'RETURNS' | 'TRACE';
const DOCS_SUB_TABS: readonly DocsSubTab[] = ['QUOTATIONS', 'DELIVERIES', 'RETURNS', 'TRACE'];

function parseDecimalToMilli(raw: string): number {
  const cleaned = raw.trim().replace(/,/g, '');
  if (!cleaned) return 0;
  const parts = cleaned.split('.');
  const intPart = Number.parseInt(parts[0] || '0', 10);
  if (!Number.isSafeInteger(intPart) || intPart < 0) return 0;
  const fracRaw = (parts[1] || '').slice(0, 3).padEnd(3, '0');
  const fracPart = Number.parseInt(fracRaw || '0', 10);
  return intPart * Number(SCALE_MILLI) + (Number.isSafeInteger(fracPart) ? fracPart : 0);
}

function formatWeightShort(grams: number, pick: (th: string, lo: string, en: string) => string): string {
  const safe = Math.max(0, Math.trunc(grams));
  const kgInt = Math.floor(safe / 1000);
  const kgFrac = String(Math.floor((safe % 1000) / 10)).padStart(2, '0');
  return `${kgInt.toLocaleString('en-US')}.${kgFrac} ${pick('กก.', 'ກກ.', 'kg')}`;
}

export interface ConstructionDocsWorkspaceProps {
  bootstrap: BootstrapPayload;
  activeUser: StaffUserDto;
  activeOutletId: string;
  onRefresh: () => Promise<void>;
  onNotify: (message: string, tone: 'success' | 'warn' | 'error') => void;
  onConvertQuotationToPosCart: (quotation: QuotationDto) => void;
}

export const ConstructionDocsWorkspace: React.FC<ConstructionDocsWorkspaceProps> = ({
  bootstrap,
  activeUser,
  activeOutletId,
  onRefresh,
  onNotify,
  onConvertQuotationToPosCart,
}) => {
  const { pick, money, fiscal, locale, countryCode, currencyCode } = useI18n();
  const [subTab, setSubTab] = useState<DocsSubTab>('QUOTATIONS');
  const [loading, setLoading] = useState(false);

  const [customers, setCustomers] = useState<CustomerDto[]>([]);
  const [projects, setProjects] = useState<CustomerProjectDto[]>([]);
  const [uomPacks, setUomPacks] = useState<VariantUomPackDto[]>([]);
  const [quotations, setQuotations] = useState<QuotationDto[]>([]);
  const [remainingLines, setRemainingLines] = useState<OrderLineRemainingDeliveryDto[]>([]);
  const [deliveries, setDeliveries] = useState<DeliveryOrderDto[]>([]);
  const [salesReturns, setSalesReturns] = useState<SalesReturnDto[]>([]);

  // Quotation Modal
  const [qtModalOpen, setQtModalOpen] = useState(false);
  const [qtCustomerId, setQtCustomerId] = useState('');
  const [qtProjectId, setQtProjectId] = useState('');
  const [qtCustomerOverride, setQtCustomerOverride] = useState('');
  const [qtSiteAddress, setQtSiteAddress] = useState('');
  const [qtTier, setQtTier] = useState<CustomerPriceTier>('CONTRACTOR');
  const [qtDeliveryFeeStr, setQtDeliveryFeeStr] = useState('0');
  const [qtDeliveryTaxable, setQtDeliveryTaxable] = useState(false);
  const [qtValidDaysStr, setQtValidDaysStr] = useState('15');
  const [qtNotes, setQtNotes] = useState('');
  const [qtLines, setQtLines] = useState<
    Array<{
      variantId: string;
      uomPackId: string;
      qtyStr: string;
      cutInstructions: string;
      cuttingFeeStr: string;
    }>
  >([]);

  // Partial Delivery Modal
  const [dnTargetOrderId, setDnTargetOrderId] = useState<string | null>(null);
  const [dnQtyMap, setDnQtyMap] = useState<Record<string, string>>({});
  const [dnSiteAddress, setDnSiteAddress] = useState('');
  const [dnDriverOrPlate, setDnDriverOrPlate] = useState('');
  const [dnEnqueueYard, setDnEnqueueYard] = useState(true);
  const [dnNotes, setDnNotes] = useState('');

  // Partial Return (CN) Modal
  const [cnModalOpen, setCnModalOpen] = useState(false);
  const [cnOrderId, setCnOrderId] = useState('');
  const [cnLineQtyMap, setCnLineQtyMap] = useState<Record<string, string>>({});
  const [cnLineCondMap, setCnLineCondMap] = useState<Record<string, ReturnItemCondition>>({});
  const [cnRestockingFeeStr, setCnRestockingFeeStr] = useState('0');
  const [cnRefundMethod, setCnRefundMethod] = useState<'CASH' | 'BANK_TRANSFER' | 'AR_CREDIT_OFFSET'>('CASH');
  const [cnReason, setCnReason] = useState('');
  const [cnManagerPin, setCnManagerPin] = useState('');

  // Trace search
  const [traceQuery, setTraceQuery] = useState('');
  const [traceMatches, setTraceMatches] = useState<
    Array<{
      salesOrderId: string;
      receiptNumber: string;
      abbTaxInvoiceNo: string | null;
      createdAt: string;
      customerName: string | null;
      variantId: string;
      itemName: string;
      sku: string;
      soldUomName: string;
      soldQtyMilli: number;
      serialOrLotTag: string | null;
      warrantyUntilIso: string | null;
      tintFormulaCode: string | null;
      cutInstructions: string | null;
    }>
  >([]);

  const storeA4Info = useMemo<ConstructionA4StoreInfo>(
    () => ({
      storeName: bootstrap.storeSettings.storeName || 'RUBE Construction',
      storeAddress: bootstrap.storeSettings.storeAddress || fiscal.storeAddress || '',
      taxId: bootstrap.storeSettings.taxId,
      branchCode: bootstrap.storeSettings.branchCode,
      rdPosRegNo: bootstrap.storeSettings.rdPosRegNo,
      countryCode,
      currencyCode,
      vatRateBps: fiscal.vatRateBps,
      locale,
    }),
    [bootstrap.storeSettings, countryCode, currencyCode, fiscal.storeAddress, fiscal.vatRateBps, locale]
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [boot, qtRes, remRes, dnRes, cnRes] = await Promise.all([
        posTransport.getConstructionBootstrap(activeOutletId),
        posTransport.listQuotations(activeOutletId),
        posTransport.listRemainingDeliveries(activeOutletId),
        posTransport.listDeliveryOrders(activeOutletId),
        posTransport.listSalesReturns(activeOutletId),
      ]);
      setCustomers(boot.customers);
      setProjects(boot.projects);
      setUomPacks(boot.uomPacks);
      setQuotations(qtRes.quotations);
      setRemainingLines(remRes.remainingLines);
      setDeliveries(dnRes.deliveries);
      setSalesReturns(cnRes.salesReturns);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setLoading(false);
    }
  }, [activeOutletId, onNotify]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Group remaining deliveries by salesOrderId
  const remainingOrdersGrouped = useMemo(() => {
    const map = new Map<
      string,
      {
        salesOrderId: string;
        receiptNumber: string;
        customerName: string;
        projectName: string;
        siteAddress: string;
        lines: OrderLineRemainingDeliveryDto[];
      }
    >();
    for (const line of remainingLines) {
      if (line.remainingSoldQtyMilli <= 0) continue;
      const existing = map.get(line.salesOrderId);
      if (existing) {
        existing.lines.push(line);
      } else {
        map.set(line.salesOrderId, {
          salesOrderId: line.salesOrderId,
          receiptNumber: line.receiptNumber,
          customerName: line.customerName,
          projectName: line.projectName,
          siteAddress: line.siteAddress,
          lines: [line],
        });
      }
    }
    return Array.from(map.values());
  }, [remainingLines]);

  const openNewQuotationModal = () => {
    const firstVariant = bootstrap.catalogDetailed[0];
    setQtCustomerId('');
    setQtProjectId('');
    setQtCustomerOverride('');
    setQtSiteAddress('');
    setQtTier('CONTRACTOR');
    setQtDeliveryFeeStr('0');
    setQtDeliveryTaxable(false);
    setQtValidDaysStr('15');
    setQtNotes('');
    setQtLines(
      firstVariant
        ? [
            {
              variantId: firstVariant.id,
              uomPackId: '',
              qtyStr: '1',
              cutInstructions: '',
              cuttingFeeStr: '0',
            },
          ]
        : []
    );
    setQtModalOpen(true);
  };

  const handleSaveQuotation = async () => {
    const items = qtLines
      .map((l) => ({
        variantId: l.variantId,
        uomPackId: l.uomPackId || null,
        soldQtyMilli: parseDecimalToMilli(l.qtyStr),
        cutInstructions: l.cutInstructions.trim(),
        cuttingFeeSatang: parseMoneyInputToMinor(l.cuttingFeeStr || '0', currencyCode),
      }))
      .filter((l) => l.variantId && l.soldQtyMilli > 0);
    if (items.length === 0) {
      onNotify(
        pick('กรุณาเพิ่มรายการวัสดุอย่างน้อย 1 รายการ', 'ກະລຸນາເພີ່ມລາຍການວັດສະດຸຢ່າງໜ້ອຍ 1 ລາຍການ', 'Add at least 1 material line'),
        'warn'
      );
      return;
    }
    setLoading(true);
    try {
      const validDays = Math.max(1, Number.parseInt(qtValidDaysStr || '15', 10) || 15);
      const res = await posTransport.upsertQuotation({
        outletId: activeOutletId,
        customerId: qtCustomerId || null,
        projectId: qtProjectId || null,
        customerNameOverride: qtCustomerOverride.trim(),
        siteAddress: qtSiteAddress.trim(),
        priceTier: qtTier,
        taxMode: fiscal.defaultTaxMode,
        deliveryFeeSatang: parseMoneyInputToMinor(qtDeliveryFeeStr || '0', currencyCode),
        deliveryFeeTaxable: qtDeliveryTaxable,
        validDays,
        notes: qtNotes.trim(),
        status: 'SENT',
        items,
      });
      setQtModalOpen(false);
      await loadData();
      onNotify(
        pick(
          `บันทึกใบเสนอราคา ${res.quotation.quoteNumber} เรียบร้อยแล้ว`,
          `ບັນທຶກໃບສະເໜີລາຄາ ${res.quotation.quoteNumber} ສຳເລັດແລ້ວ`,
          `Saved quotation ${res.quotation.quoteNumber}`
        ),
        'success'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setLoading(false);
    }
  };

  const openPartialDeliveryModal = (group: (typeof remainingOrdersGrouped)[number]) => {
    setDnTargetOrderId(group.salesOrderId);
    const qtyInit: Record<string, string> = {};
    for (const line of group.lines) {
      qtyInit[line.salesOrderItemId] = String(line.remainingSoldQtyMilli / Number(SCALE_MILLI));
    }
    setDnQtyMap(qtyInit);
    setDnSiteAddress(group.siteAddress || '');
    setDnDriverOrPlate('');
    setDnEnqueueYard(true);
    setDnNotes('');
  };

  const handleSubmitPartialDelivery = async () => {
    if (!dnTargetOrderId) return;
    const targetLines = remainingLines.filter((l) => l.salesOrderId === dnTargetOrderId);
    const items = targetLines
      .map((l) => ({
        salesOrderItemId: l.salesOrderItemId,
        deliveredSoldQtyMilli: parseDecimalToMilli(dnQtyMap[l.salesOrderItemId] || '0'),
      }))
      .filter((i) => i.deliveredSoldQtyMilli > 0);
    if (items.length === 0) {
      onNotify(
        pick('กรุณาระบุจำนวนจัดส่งอย่างน้อย 1 รายการ', 'ກະລຸນາລະບຸຈຳນວນຈັດສົ່ງຢ່າງໜ້ອຍ 1 ລາຍການ', 'Enter delivery quantity for at least 1 line'),
        'warn'
      );
      return;
    }
    setLoading(true);
    try {
      const res = await posTransport.createPartialDelivery({
        salesOrderId: dnTargetOrderId,
        siteAddress: dnSiteAddress.trim(),
        driverOrPlate: dnDriverOrPlate.trim(),
        status: dnEnqueueYard ? 'PENDING_PICKING' : 'DISPATCHED',
        enqueueYardPicking: dnEnqueueYard,
        notes: dnNotes.trim(),
        items,
      });
      setDnTargetOrderId(null);
      await Promise.all([loadData(), onRefresh()]);
      onNotify(
        pick(
          `สร้างใบส่งของ ${res.delivery.deliveryNumber} (เที่ยวที่ ${res.delivery.tripSequence}) เรียบร้อยแล้ว`,
          `ສ້າງໃບສົ່ງເຄື່ອງ ${res.delivery.deliveryNumber} (ຖ້ຽວທີ ${res.delivery.tripSequence}) ສຳເລັດແລ້ວ`,
          `Created delivery note ${res.delivery.deliveryNumber} (Trip #${res.delivery.tripSequence})`
        ),
        'success'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleAdvanceDeliveryStatus = async (
    dn: DeliveryOrderDto,
    nextStatus: 'DISPATCHED' | 'DELIVERED'
  ) => {
    setLoading(true);
    try {
      await posTransport.updateDeliveryOrderStatus({
        deliveryOrderId: dn.id,
        status: nextStatus,
      });
      await loadData();
      onNotify(
        pick(
          `อัปเดตสถานะ ${dn.deliveryNumber} เป็น ${nextStatus}`,
          `ອັບເດດສະຖານະ ${dn.deliveryNumber} ເປັນ ${nextStatus}`,
          `Updated ${dn.deliveryNumber} to ${nextStatus}`
        ),
        'success'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setLoading(false);
    }
  };

  const completedOrders = useMemo(
    () => bootstrap.recentOrders.filter((o) => o.status === 'COMPLETED'),
    [bootstrap.recentOrders]
  );

  const selectedCnOrder: SalesOrderHistoryDto | null = useMemo(
    () => completedOrders.find((o) => o.salesOrderId === cnOrderId) ?? null,
    [cnOrderId, completedOrders]
  );

  const openNewCreditNoteModal = () => {
    const first = completedOrders[0];
    setCnOrderId(first?.salesOrderId ?? '');
    setCnLineQtyMap({});
    setCnLineCondMap({});
    setCnRestockingFeeStr('0');
    setCnRefundMethod('CASH');
    setCnReason('');
    setCnManagerPin('');
    setCnModalOpen(true);
  };

  const handleSubmitCreditNote = async () => {
    if (!selectedCnOrder || !cnReason.trim()) {
      onNotify(
        pick('กรุณาเลือกบิลขายและระบุเหตุผลการคืนสินค้า', 'ກະລຸນາເລືອກບິນຂາຍ ແລະ ລະບຸເຫດຜົນ', 'Select order and provide return reason'),
        'warn'
      );
      return;
    }
    const items = selectedCnOrder.lines
      .map((line) => ({
        salesOrderItemId: line.salesOrderItemId,
        returnedSoldQtyMilli: parseDecimalToMilli(cnLineQtyMap[line.salesOrderItemId] || '0'),
        returnCondition: cnLineCondMap[line.salesOrderItemId] ?? ('RESELLABLE' as ReturnItemCondition),
      }))
      .filter((i) => i.returnedSoldQtyMilli > 0);
    if (items.length === 0) {
      onNotify(
        pick('กรุณาระบุจำนวนสินค้าที่รับคืนอย่างน้อย 1 รายการ', 'ກະລຸນາລະບຸຈຳນວນສິນຄ້າທີ່ຮັບຄືນ', 'Enter return quantity for at least 1 line'),
        'warn'
      );
      return;
    }
    setLoading(true);
    try {
      let overrideToken: string | undefined;
      if (activeUser.role === 'CASHIER' && cnManagerPin.trim()) {
        const verified = await posTransport.verifyManagerOverridePin(cnManagerPin.trim());
        overrideToken = verified.overrideToken;
      }
      const res = await posTransport.createPartialSalesReturn({
        salesOrderId: selectedCnOrder.salesOrderId,
        outletId: activeOutletId,
        refundMethod: cnRefundMethod,
        restockingFeeSatang: parseMoneyInputToMinor(cnRestockingFeeStr || '0', currencyCode),
        reason: cnReason.trim(),
        items,
        overrideToken,
      });
      setCnModalOpen(false);
      await Promise.all([loadData(), onRefresh()]);
      onNotify(
        pick(
          `ออกใบลดหนี้ ${res.salesReturn.creditNoteNumber} เรียบร้อยแล้ว`,
          `ອອກໃບຫຼຸດໜີ້ ${res.salesReturn.creditNoteNumber} ສຳເລັດແລ້ວ`,
          `Issued Credit Note ${res.salesReturn.creditNoteNumber}`
        ),
        'success'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleTraceSearch = async () => {
    setLoading(true);
    try {
      const res = await posTransport.searchSerialOrTintHistory(traceQuery.trim(), activeOutletId);
      setTraceMatches(res.matches);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-google-display text-xl font-bold text-ink flex items-center gap-2">
            <ClipboardList className="w-5 h-5 text-primary" />
            <span>
              {pick(
                'เอกสารวัสดุก่อสร้าง · เสนอราคา / ทยอยส่งของ / รับคืน (CN)',
                'ເອກະສານວັດສະດຸກໍ່ສ້າງ · ສະເໜີລາຄາ / ທະຍອຍສົ່ງເຄື່ອງ / ຮັບຄືນ (CN)',
                'Construction Documents · Quotations / Partial Delivery / Returns'
              )}
            </span>
          </h1>
          <p className="text-xs text-ink-muted mt-0.5">
            {pick(
              'ออกใบเสนอราคา A4 (QT) แปลงเข้าหน้าขาย 1 คลิก, ตัดยอดทยอยส่งหลายเที่ยว (DN) + จอลานวัสดุ, ออกใบลดหนี้รับคืนบางรายการ (CN) และสืบค้น Serial/ล็อต/สูตรสี',
              'ອອກໃບສະເໜີລາຄາ A4 (QT), ທະຍອຍສົ່ງເຄື່ອງຫຼາຍຖ້ຽວ (DN), ອອກໃບຫຼຸດໜີ້ຮັບຄືນ (CN) ແລະ ຄົ້ນຫາ Serial/Lot/ສູດສີ',
              'Create A4 Quotations (QT) with 1-click POS load, dispatch multi-trip Partial Deliveries (DN), issue Partial Return Credit Notes (CN), and search Serial/Lot/Paint-Tint history.'
            )}
          </p>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => void loadData()}
          className={`inline-flex items-center gap-1.5 rounded-full border border-hairline bg-canvas px-4 py-2 text-xs font-semibold text-ink hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>{pick('รีเฟรช', 'ໂຫຼດໃໝ່', 'Refresh')}</span>
        </button>
      </div>

      {/* Sub-tabs */}
      <div
        role="tablist"
        aria-label={pick('หมวดเอกสารวัสดุก่อสร้าง', 'ໝວດເອກະສານວັດສະດຸກໍ່ສ້າງ', 'Construction Documents sections')}
        onKeyDown={(e) => handleTabListKeyDown(e, DOCS_SUB_TABS, subTab, setSubTab, 'construction-docs')}
        className="flex items-center gap-1 overflow-x-auto border-b border-hairline pb-1"
      >
        {(
          [
            ['QUOTATIONS', FileCheck2, pick(`ใบเสนอราคา (QT) (${quotations.length})`, `ໃບສະເໜີລາຄາ (QT) (${quotations.length})`, `Quotations (${quotations.length})`)],
            ['DELIVERIES', Truck, pick(`ทยอยส่งของ (DN) (${remainingOrdersGrouped.length} ค้างส่ง)`, `ທະຍອຍສົ່ງເຄື່ອງ (DN) (${remainingOrdersGrouped.length})`, `Partial Delivery (${remainingOrdersGrouped.length} open)`)],
            ['RETURNS', RotateCcw, pick(`รับคืน / ใบลดหนี้ (CN) (${salesReturns.length})`, `ຮັບຄືນ / ໃບຫຼຸດໜີ້ (CN) (${salesReturns.length})`, `Credit Notes (${salesReturns.length})`)],
            ['TRACE', Sparkles, pick('ค้นหา Serial / ล็อต / สูตรสี', 'ຄົ້ນຫາ Serial / Lot / ສູດສີ', 'Serial / Lot / Tint Lookup')],
          ] as const
        ).map(([id, Icon, label]) => {
          const selected = subTab === id;
          return (
            <button
              key={id}
              id={`construction-docs-tab-${id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => setSubTab(id)}
              className={`relative shrink-0 inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold rounded-t-lg transition-colors ${
                selected
                  ? 'text-primary after:content-[""] after:absolute after:inset-x-0 after:bottom-0 after:border-b-2 after:border-primary'
                  : 'text-ink-muted hover:text-ink'
              } ${UI_INTERACTION.focusButton}`}
            >
              <Icon className="w-4 h-4" />
              <span>{label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: QUOTATIONS */}
      {subTab === 'QUOTATIONS' && (
        <div className="rube-card-elevated rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-google-display text-sm font-bold text-ink">
              {pick('รายการใบเสนอราคา (QT)', 'ລາຍການໃບສະເໜີລາຄາ (QT)', 'Quotations (QT)')}
            </h2>
            <button
              type="button"
              onClick={openNewQuotationModal}
              className={`inline-flex items-center gap-1.5 rounded-full bg-primary px-4 py-2 text-xs font-semibold text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{pick('สร้างใบเสนอราคาใหม่', 'ສ້າງໃບສະເໜີລາຄາໃໝ່', 'New Quotation')}</span>
            </button>
          </div>
          <div className="overflow-auto max-h-[440px] rounded-lg border border-hairline">
            <table className="w-full text-xs text-left border-collapse">
              <thead className="sticky top-0 bg-surface-1 text-ink-muted border-b border-hairline">
                <tr>
                  <th className="px-3 py-2">{pick('เลขที่ใบเสนอราคา', 'ເລກທີໃບສະເໜີລາຄາ', 'Quote No.')}</th>
                  <th className="px-3 py-2">{pick('ลูกค้า / โครงการ', 'ລູກຄ້າ / ໂຄງການ', 'Customer / Site')}</th>
                  <th className="px-3 py-2">{pick('ยืนราคาถึง', 'ໃຊ້ໄດ້ເຖິງ', 'Valid Until')}</th>
                  <th className="px-3 py-2 text-right">{pick('ยอดรวมสุทธิ', 'ຍອດລວມສຸດທິ', 'Grand Total')}</th>
                  <th className="px-3 py-2 text-center">{pick('สถานะ', 'ສະຖານະ', 'Status')}</th>
                  <th className="px-3 py-2 text-right">{pick('ดำเนินการ', 'ດຳເນີນການ', 'Actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline/70">
                {quotations.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-3 py-8 text-center text-ink-muted">
                      {pick('ยังไม่มีใบเสนอราคา', 'ຍັງບໍ່ມີໃບສະເໜີລາຄາ', 'No quotations created yet')}
                    </td>
                  </tr>
                ) : (
                  quotations.map((q) => (
                    <tr key={q.id}>
                      <td className="px-3 py-2 font-mono font-semibold text-ink">
                        {q.quoteNumber}
                        <div className="text-[10px] font-normal text-ink-muted">
                          {q.items.length} {pick('รายการ', 'ລາຍການ', 'lines')} · {q.priceTierApplied}
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        <div className="font-semibold text-ink">{q.customerNameSnapshot || '-'}</div>
                        {q.projectNameSnapshot && (
                          <div className="text-[11px] text-ink-muted">{q.projectNameSnapshot}</div>
                        )}
                      </td>
                      <td className="px-3 py-2 font-mono">{q.validUntilIso.slice(0, 10)}</td>
                      <td className="px-3 py-2 text-right font-mono font-bold text-ink">{money(q.totalSatang)}</td>
                      <td className="px-3 py-2 text-center">
                        <span className="inline-flex rounded-full bg-surface-2 px-2 py-0.5 text-[10px] font-bold">
                          {q.status}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-right">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              void openConstructionA4PrintWindow({
                                formKind: 'QT',
                                store: storeA4Info,
                                quotation: q,
                              })
                            }
                            className="inline-flex items-center gap-1 text-ink-soft hover:text-primary font-semibold"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            <span>A4</span>
                          </button>
                          {(q.status === 'DRAFT' || q.status === 'SENT') && (
                            <button
                              type="button"
                              onClick={() => onConvertQuotationToPosCart(q)}
                              className="inline-flex items-center gap-1 rounded-full bg-primary px-3 py-1 text-[11px] font-semibold text-white hover:bg-primary-hover"
                            >
                              <span>{pick('ส่งเข้า POS', 'ສົ່ງເຂົ້າ POS', 'Load to POS')}</span>
                              <ArrowRight className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: PARTIAL DELIVERIES (DN) */}
      {subTab === 'DELIVERIES' && (
        <div className="space-y-4">
          <div className="rube-card-elevated rounded-xl p-4 space-y-3">
            <h2 className="font-google-display text-sm font-bold text-ink flex items-center gap-2">
              <PackageCheck className="w-4 h-4 text-primary" />
              <span>
                {pick(
                  'บิลที่มีของฝาก / ยอดค้างส่งหน้างาน (Pending Partial Deliveries)',
                  'ບິນທີ່ມີເຄື່ອງຝາກ / ຍອດຄ້າງສົ່ງໜ້າງານ (Pending Partial Deliveries)',
                  'Orders with Remaining Pending Deliveries'
                )}
              </span>
            </h2>
            {remainingOrdersGrouped.length === 0 ? (
              <div className="rounded-lg border border-dashed border-hairline p-6 text-center text-xs text-ink-muted">
                {pick('ไม่มีรายการค้างส่งหน้างานในขณะนี้', 'ບໍ່ມີລາຍການຄ້າງສົ່ງໜ້າງານໃນຂະນະນີ້', 'No pending partial deliveries right now.')}
              </div>
            ) : (
              <div className="space-y-3">
                {remainingOrdersGrouped.map((grp) => (
                  <div key={grp.salesOrderId} className="rounded-lg border border-hairline p-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-mono font-bold text-ink">{grp.receiptNumber}</span>
                        <span className="mx-2 text-ink-muted">·</span>
                        <span className="text-xs font-semibold text-ink">{grp.customerName || '-'}</span>
                        {grp.projectName && (
                          <span className="ml-2 text-xs text-primary font-semibold">({grp.projectName})</span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => openPartialDeliveryModal(grp)}
                        className={`inline-flex items-center gap-1.5 rounded-full bg-primary px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                      >
                        <Truck className="w-3.5 h-3.5" />
                        <span>{pick('ออกใบส่งของเที่ยวถัดไป (DN)', 'ອອກໃບສົ່ງເຄື່ອງຖ້ຽວຖັດໄປ (DN)', 'Create Next Delivery (DN)')}</span>
                      </button>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5 text-xs">
                      {grp.lines.map((line) => (
                        <div
                          key={line.salesOrderItemId}
                          className="flex items-center justify-between rounded bg-surface-1 px-2.5 py-1.5"
                        >
                          <div className="min-w-0">
                            <span className="font-semibold text-ink">{line.itemName}</span>
                            {line.binLocation && (
                              <span className="ml-1.5 font-mono text-[10px] text-primary">[{line.binLocation}]</span>
                            )}
                          </div>
                          <span className="font-mono font-bold text-amber-700 shrink-0 ml-2">
                            {pick('ค้างส่ง', 'ຄ້າງສົ່ງ', 'Rem')}:{' '}
                            {formatMilliUnitsToQtyString(line.remainingSoldQtyMilli, line.soldUomName)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Delivery Orders History */}
          <div className="rube-card-elevated rounded-xl p-4 space-y-3">
            <h2 className="font-google-display text-sm font-bold text-ink">
              {pick('ประวัติใบส่งของ / ใบเบิกวัสดุ (DN)', 'ປະຫວັດໃບສົ່ງເຄື່ອງ (DN)', 'Delivery Notes History (DN)')}
            </h2>
            <div className="overflow-auto max-h-[320px] rounded-lg border border-hairline">
              <table className="w-full text-xs text-left border-collapse">
                <thead className="sticky top-0 bg-surface-1 text-ink-muted border-b border-hairline">
                  <tr>
                    <th className="px-3 py-2">{pick('เลขที่ใบส่งของ', 'ເລກທີໃບສົ່ງເຄື່ອງ', 'Delivery No.')}</th>
                    <th className="px-3 py-2">{pick('ลูกค้า / หน้างาน', 'ລູກຄ້າ / ໜ້າງານ', 'Customer / Site')}</th>
                    <th className="px-3 py-2 text-right">{pick('น้ำหนักบรรทุก', 'ນ້ຳໜັກບັນທຸກ', 'Payload')}</th>
                    <th className="px-3 py-2 text-center">{pick('สถานะ', 'ສະຖານະ', 'Status')}</th>
                    <th className="px-3 py-2 text-right">{pick('จัดการ', 'ຈັດການ', 'Actions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline/70">
                  {deliveries.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-3 py-6 text-center text-ink-muted">
                        {pick('ยังไม่มีใบส่งของ', 'ຍັງບໍ່ມີໃບສົ່ງເຄື່ອງ', 'No delivery notes yet')}
                      </td>
                    </tr>
                  ) : (
                    deliveries.map((dn) => (
                      <tr key={dn.id}>
                        <td className="px-3 py-2 font-mono font-semibold text-ink">
                          {dn.deliveryNumber} (#{dn.tripSequence})
                          <div className="text-[10px] font-normal text-ink-muted">{dn.receiptNumber}</div>
                        </td>
                        <td className="px-3 py-2">
                          <div className="font-semibold text-ink">{dn.customerName || '-'}</div>
                          <div className="text-[11px] text-ink-muted">{dn.siteAddress || dn.driverOrPlate || '-'}</div>
                        </td>
                        <td className="px-3 py-2 text-right font-mono">
                          {formatWeightShort(dn.tripWeightGrams, pick)}
                        </td>
                        <td className="px-3 py-2 text-center">
                          <span className="inline-flex rounded-full bg-surface-2 px-2 py-0.5 text-[10px] font-bold">
                            {dn.status}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right">
                          <div className="inline-flex items-center gap-2">
                            {dn.status === 'PENDING_PICKING' && (
                              <button
                                type="button"
                                onClick={() => void handleAdvanceDeliveryStatus(dn, 'DISPATCHED')}
                                className="text-primary font-semibold hover:underline"
                              >
                                {pick('ปล่อยรถส่ง', 'ປ່ອຍລົດສົ່ງ', 'Dispatch')}
                              </button>
                            )}
                            {dn.status === 'DISPATCHED' && (
                              <button
                                type="button"
                                onClick={() => void handleAdvanceDeliveryStatus(dn, 'DELIVERED')}
                                className="text-emerald-700 font-semibold hover:underline"
                              >
                                {pick('ส่งถึงแล้ว', 'ສົ່ງຮອດແລ້ວ', 'Delivered')}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                void openConstructionA4PrintWindow({
                                  formKind: 'DN',
                                  store: storeA4Info,
                                  delivery: dn,
                                })
                              }
                              className="inline-flex items-center gap-1 font-semibold text-ink-soft hover:text-primary"
                            >
                              <Printer className="w-3.5 h-3.5" />
                              <span>A4</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: PARTIAL RETURNS & CREDIT NOTES (CN) */}
      {subTab === 'RETURNS' && (
        <div className="rube-card-elevated rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-google-display text-sm font-bold text-ink">
              {pick('ใบลดหนี้และรับคืนวัสดุบางรายการ (CN)', 'ໃບຫຼຸດໜີ້ ແລະ ຮັບຄືນວັດສະດຸບາງລາຍການ (CN)', 'Partial Sales Returns & Credit Notes (CN)')}
            </h2>
            <button
              type="button"
              disabled={completedOrders.length === 0}
              onClick={openNewCreditNoteModal}
              className={`inline-flex items-center gap-1.5 rounded-full bg-primary px-4 py-2 text-xs font-semibold text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{pick('ออกใบลดหนี้รับคืน (CN)', 'ອອກໃບຫຼຸດໜີ້ຮັບຄືນ (CN)', 'Issue Credit Note (CN)')}</span>
            </button>
          </div>
          <div className="overflow-auto max-h-[420px] rounded-lg border border-hairline">
            <table className="w-full text-xs text-left border-collapse">
              <thead className="sticky top-0 bg-surface-1 text-ink-muted border-b border-hairline">
                <tr>
                  <th className="px-3 py-2">{pick('เลขที่ใบลดหนี้', 'ເລກທີໃບຫຼຸດໜີ້', 'Credit Note No.')}</th>
                  <th className="px-3 py-2">{pick('อ้างอิงบิลขาย', 'ອ້າງອີງບິນຂາຍ', 'Original Receipt')}</th>
                  <th className="px-3 py-2">{pick('วิธีคืนเงิน', 'ວິທີຄືນເງິນ', 'Refund Method')}</th>
                  <th className="px-3 py-2 text-right">{pick('ยอดคืนสุทธิ', 'ຍອດຄືນສຸດທິ', 'Net Refund')}</th>
                  <th className="px-3 py-2 text-right">{pick('พิมพ์ A4', 'ພິມ A4', 'Print A4')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline/70">
                {salesReturns.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-8 text-center text-ink-muted">
                      {pick('ยังไม่มีรายการรับคืนวัสดุ / ใบลดหนี้', 'ຍັງບໍ່ມີລາຍການຮັບຄືນວັດສະດຸ / ໃບຫຼຸດໜີ້', 'No credit notes issued yet')}
                    </td>
                  </tr>
                ) : (
                  salesReturns.map((cn) => (
                    <tr key={cn.id} className={cn.entryKind === 'REVERSAL' ? 'bg-red-50/50' : ''}>
                      <td className="px-3 py-2 font-mono font-semibold text-ink">
                        {cn.creditNoteNumber}
                        <div className="text-[10px] font-normal text-ink-muted">{cn.entryKind}</div>
                      </td>
                      <td className="px-3 py-2 font-mono">
                        {cn.originalTaxInvoiceNo || cn.originalReceiptNumber}
                        <div className="text-[11px] font-sans text-ink-muted">{cn.reason}</div>
                      </td>
                      <td className="px-3 py-2">{cn.refundMethod}</td>
                      <td className="px-3 py-2 text-right font-mono font-bold text-ink">
                        {money(cn.totalRefundSatang)}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <button
                          type="button"
                          onClick={() =>
                            void openConstructionA4PrintWindow({
                              formKind: 'CN',
                              store: storeA4Info,
                              salesReturn: cn,
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-full border border-hairline px-3 py-1 text-primary font-semibold hover:bg-surface-1"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          <span>A4 (CN)</span>
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: SERIAL / TILE LOT / PAINT TINT SEARCH */}
      {subTab === 'TRACE' && (
        <div className="rube-card-elevated rounded-xl p-4 space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[240px]">
              <Search className="w-4 h-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={traceQuery}
                onChange={(e) => setTraceQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleTraceSearch();
                }}
                placeholder={pick(
                  'พิมพ์ Serial เครื่องมือช่าง, ล็อต/เฉดกระเบื้อง, รหัสสูตรสีผสม หรือชื่อลูกค้า...',
                  'ພິມ Serial ເຄື່ອງມືຊ່າງ, ລັອດກະເບື້ອງ, ລະຫັດສູດສີ ຫຼື ຊື່ລູກຄ້າ...',
                  'Search tool serial, tile lot/shade, paint tint formula, or customer...'
                )}
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 pl-9 pr-3 text-xs ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <button
              type="button"
              disabled={loading}
              onClick={() => void handleTraceSearch()}
              className={`h-9 rounded-full bg-primary px-5 text-xs font-semibold text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
            >
              {pick('ค้นหาประวัติ', 'ຄົ້ນຫາປະຫວັດ', 'Search History')}
            </button>
          </div>
          <div className="overflow-auto max-h-[420px] rounded-lg border border-hairline">
            <table className="w-full text-xs text-left border-collapse">
              <thead className="sticky top-0 bg-surface-1 text-ink-muted border-b border-hairline">
                <tr>
                  <th className="px-3 py-2">{pick('เลขที่บิล / วันที่', 'ເລກທີບິນ / ວັນທີ', 'Receipt / Date')}</th>
                  <th className="px-3 py-2">{pick('ลูกค้า', 'ລູກຄ້າ', 'Customer')}</th>
                  <th className="px-3 py-2">{pick('สินค้า / จำนวน', 'ສິນຄ້າ / ຈຳນວນ', 'Item / Qty')}</th>
                  <th className="px-3 py-2">S/N · Lot</th>
                  <th className="px-3 py-2">{pick('รหัสเฉดสีผสม', 'ລະຫັດສູດສີ', 'Tint Formula')}</th>
                  <th className="px-3 py-2">{pick('ประกันถึง', 'ປະກັນເຖິງ', 'Warranty')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline/70">
                {traceMatches.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-3 py-8 text-center text-ink-muted">
                      {pick(
                        'พิมพ์คำค้นแล้วกด "ค้นหาประวัติ" เพื่อดูประวัติ Serial เครื่องมือช่าง ล็อตกระเบื้อง และสูตรผสมสี',
                        'ພິມຄຳຄົ້ນແລ້ວກົດ "ຄົ້ນຫາປະຫວັດ" ເພື່ອກວດສອບ Serial, Lot ແລະ ສູດສີ',
                        'Enter a query and click Search to trace tool serials, tile batches, and paint tint formulas.'
                      )}
                    </td>
                  </tr>
                ) : (
                  traceMatches.map((m, idx) => (
                    <tr key={`${m.salesOrderId}-${m.variantId}-${idx}`}>
                      <td className="px-3 py-2 font-mono">
                        <div className="font-semibold text-ink">{m.receiptNumber}</div>
                        <div className="text-[10px] text-ink-muted">{m.createdAt.slice(0, 10)}</div>
                      </td>
                      <td className="px-3 py-2">{m.customerName || '-'}</td>
                      <td className="px-3 py-2">
                        <div className="font-semibold text-ink">{m.itemName}</div>
                        <div className="text-[10px] font-mono text-ink-muted">
                          {formatMilliUnitsToQtyString(m.soldQtyMilli, m.soldUomName)}
                        </div>
                      </td>
                      <td className="px-3 py-2 font-mono font-semibold text-primary">{m.serialOrLotTag || '-'}</td>
                      <td className="px-3 py-2 font-mono font-semibold text-amber-700">{m.tintFormulaCode || '-'}</td>
                      <td className="px-3 py-2 font-mono">{m.warrantyUntilIso ? m.warrantyUntilIso.slice(0, 10) : '-'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* NEW QUOTATION MODAL */}
      <ModalDialog
        open={qtModalOpen}
        onClose={() => setQtModalOpen(false)}
        ariaLabel={pick('สร้างใบเสนอราคา', 'ສ້າງໃບສະເໜີລາຄາ', 'Create Quotation')}
        maxWidthClass="max-w-3xl"
      >
        <div className="p-5 space-y-4 text-xs">
          <h1 className="font-google-display text-base font-bold text-ink">
            {pick('สร้างใบเสนอราคาใหม่ (QT)', 'ສ້າງໃບສະເໜີລາຄາໃໝ່ (QT)', 'New Quotation (QT)')}
          </h1>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div>
              <label className="block font-semibold mb-1">{pick('ลูกค้า / ผู้รับเหมา', 'ລູກຄ້າ / ຜູ້ຮັບເໝົາ', 'Customer')}</label>
              <select
                value={qtCustomerId}
                onChange={(e) => {
                  const id = e.target.value;
                  setQtCustomerId(id);
                  setQtProjectId('');
                  const c = customers.find((x) => x.id === id);
                  if (c) {
                    setQtTier(c.priceTier);
                    if (c.defaultSiteAddress) setQtSiteAddress(c.defaultSiteAddress);
                  }
                }}
                className={`w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2 ${UI_INTERACTION.focusSelect}`}
              >
                <option value="">{pick('ลูกค้าทั่วไป (ระบุชื่อเอง)', 'ລູກຄ້າທົ່ວໄປ', 'Walk-in / Custom')}</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.customerCode} — {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold mb-1">{pick('โครงการหน้างาน', 'ໂຄງການໜ້າງານ', 'Project Site')}</label>
              <select
                value={qtProjectId}
                onChange={(e) => {
                  const id = e.target.value;
                  setQtProjectId(id);
                  const p = projects.find((x) => x.id === id);
                  if (p?.siteAddress) setQtSiteAddress(p.siteAddress);
                }}
                className={`w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2 ${UI_INTERACTION.focusSelect}`}
              >
                <option value="">-</option>
                {projects
                  .filter((p) => p.customerId === qtCustomerId)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.projectCode} — {p.projectName}
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold mb-1">{pick('เรทราคา', 'ລະດັບລາຄາ', 'Price Tier')}</label>
              <select
                value={qtTier}
                onChange={(e) => setQtTier(e.target.value as CustomerPriceTier)}
                className={`w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2 ${UI_INTERACTION.focusSelect}`}
              >
                <option value="RETAIL">RETAIL</option>
                <option value="CONTRACTOR">CONTRACTOR</option>
                <option value="WHOLESALE">WHOLESALE</option>
              </select>
            </div>
            {!qtCustomerId && (
              <div>
                <label className="block font-semibold mb-1">{pick('ชื่อลูกค้าบนเอกสาร', 'ຊື່ລູກຄ້າ', 'Customer Name')}</label>
                <input
                  type="text"
                  value={qtCustomerOverride}
                  onChange={(e) => setQtCustomerOverride(e.target.value)}
                  className={`w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2.5 ${UI_INTERACTION.focusControl}`}
                />
              </div>
            )}
            <div className={qtCustomerId ? 'sm:col-span-2' : ''}>
              <label className="block font-semibold mb-1">{pick('สถานที่จัดส่ง', 'ສະຖານທີ່ຈັດສົ່ງ', 'Delivery Site')}</label>
              <input
                type="text"
                value={qtSiteAddress}
                onChange={(e) => setQtSiteAddress(e.target.value)}
                className={`w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2.5 ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">{pick('ยืนราคา (วัน)', 'ຢືນລາຄາ (ວັນ)', 'Valid Days')}</label>
              <input
                type="text"
                value={qtValidDaysStr}
                onChange={(e) => setQtValidDaysStr(e.target.value)}
                className={`w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2.5 font-mono ${UI_INTERACTION.focusControl}`}
              />
            </div>
          </div>

          {/* Lines */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-ink">{pick('รายการวัสดุก่อสร้าง', 'ລາຍການວັດສະດຸກໍ່ສ້າງ', 'Material Lines')}</span>
              <button
                type="button"
                onClick={() => {
                  const v = bootstrap.catalogDetailed[0];
                  if (!v) return;
                  setQtLines((prev) => [
                    ...prev,
                    { variantId: v.id, uomPackId: '', qtyStr: '1', cutInstructions: '', cuttingFeeStr: '0' },
                  ]);
                }}
                className="text-primary font-semibold hover:underline"
              >
                + {pick('เพิ่มรายการ', 'ເພີ່ມລາຍການ', 'Add Line')}
              </button>
            </div>
            <div className="space-y-2 max-h-56 overflow-auto">
              {qtLines.map((line, idx) => {
                const variantPacks = uomPacks.filter((p) => p.variantId === line.variantId && p.canSell && p.active);
                return (
                  <div key={idx} className="grid grid-cols-12 gap-1.5 items-center rounded-lg border border-hairline p-2">
                    <select
                      value={line.variantId}
                      onChange={(e) =>
                        setQtLines((prev) =>
                          prev.map((l, i) => (i === idx ? { ...l, variantId: e.target.value, uomPackId: '' } : l))
                        )
                      }
                      className="col-span-4 h-8 rounded border border-hairline bg-surface-1 px-2"
                    >
                      {bootstrap.catalogDetailed.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.itemName} ({v.unitName})
                        </option>
                      ))}
                    </select>
                    <select
                      value={line.uomPackId}
                      onChange={(e) =>
                        setQtLines((prev) =>
                          prev.map((l, i) => (i === idx ? { ...l, uomPackId: e.target.value } : l))
                        )
                      }
                      className="col-span-2 h-8 rounded border border-hairline bg-surface-1 px-1.5"
                    >
                      <option value="">{pick('หน่วยหลัก', 'ໜ່ວຍຫຼັກ', 'Base')}</option>
                      {variantPacks.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.uomName}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={line.qtyStr}
                      onChange={(e) =>
                        setQtLines((prev) => prev.map((l, i) => (i === idx ? { ...l, qtyStr: e.target.value } : l)))
                      }
                      placeholder={pick('จำนวน', 'ຈຳນວນ', 'Qty')}
                      className="col-span-2 h-8 rounded border border-hairline bg-surface-1 px-2 text-right font-mono"
                    />
                    <input
                      type="text"
                      value={line.cutInstructions}
                      onChange={(e) =>
                        setQtLines((prev) =>
                          prev.map((l, i) => (i === idx ? { ...l, cutInstructions: e.target.value } : l))
                        )
                      }
                      placeholder={pick('สั่งตัด (ถ้ามี)', 'ສັ່ງຕັດ', 'Cut note')}
                      className="col-span-2 h-8 rounded border border-hairline bg-surface-1 px-2"
                    />
                    <input
                      type="text"
                      value={line.cuttingFeeStr}
                      onChange={(e) =>
                        setQtLines((prev) =>
                          prev.map((l, i) => (i === idx ? { ...l, cuttingFeeStr: e.target.value } : l))
                        )
                      }
                      placeholder={pick('ค่าตัด', 'ຄ່າຕັດ', 'Cut fee')}
                      className="col-span-1 h-8 rounded border border-hairline bg-surface-1 px-1.5 text-right font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => setQtLines((prev) => prev.filter((_, i) => i !== idx))}
                      className="col-span-1 text-danger font-bold"
                    >
                      ×
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div>
              <label className="block font-semibold mb-1">{pick('ค่าขนส่ง', 'ຄ່າຂົນສົ່ງ', 'Delivery Fee')} ({currencyCode})</label>
              <input
                type="text"
                value={qtDeliveryFeeStr}
                onChange={(e) => setQtDeliveryFeeStr(e.target.value)}
                className="w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2.5 text-right font-mono"
              />
            </div>
            <div className="flex items-end">
              <label className="inline-flex items-center gap-1.5 h-8 cursor-pointer">
                <input
                  type="checkbox"
                  checked={qtDeliveryTaxable}
                  onChange={(e) => setQtDeliveryTaxable(e.target.checked)}
                />
                <span>{pick('คิด VAT บนค่าขนส่ง', 'ຄິດ VAT ຄ່າຂົນສົ່ງ', 'Delivery Fee VAT-Taxable')}</span>
              </label>
            </div>
            <div>
              <label className="block font-semibold mb-1">{pick('หมายเหตุ', 'ໝາຍເຫດ', 'Notes')}</label>
              <input
                type="text"
                value={qtNotes}
                onChange={(e) => setQtNotes(e.target.value)}
                className="w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2.5"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-hairline">
            <button
              type="button"
              onClick={() => setQtModalOpen(false)}
              className="h-9 rounded-full border border-hairline px-4 font-semibold"
            >
              {pick('ยกเลิก', 'ຍົກເລີກ', 'Cancel')}
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => void handleSaveQuotation()}
              className="h-9 rounded-full bg-primary px-5 font-semibold text-white"
            >
              {pick('บันทึกใบเสนอราคา (QT)', 'ບັນທຶກໃບສະເໜີລາຄາ (QT)', 'Save Quotation')}
            </button>
          </div>
        </div>
      </ModalDialog>

      {/* PARTIAL DELIVERY MODAL */}
      <ModalDialog
        open={Boolean(dnTargetOrderId)}
        onClose={() => setDnTargetOrderId(null)}
        ariaLabel={pick('สร้างใบส่งของเที่ยวถัดไป', 'ສ້າງໃບສົ່ງເຄື່ອງຖ້ຽວຖັດໄປ', 'Create Partial Delivery')}
        maxWidthClass="max-w-2xl"
      >
        <div className="p-5 space-y-4 text-xs">
          <h1 className="font-google-display text-base font-bold text-ink">
            {pick('สร้างใบส่งของ / ใบเบิกวัสดุ (Partial Delivery DN)', 'ສ້າງໃບສົ່ງເຄື່ອງ (Partial Delivery DN)', 'Create Partial Delivery Note (DN)')}
          </h1>
          <div className="space-y-1.5">
            {remainingLines
              .filter((l) => l.salesOrderId === dnTargetOrderId)
              .map((line) => (
                <div key={line.salesOrderItemId} className="flex items-center justify-between gap-2 rounded-lg border border-hairline p-2.5">
                  <div>
                    <div className="font-semibold text-ink">{line.itemName}</div>
                    <div className="text-[11px] text-ink-muted">
                      {pick('คงเหลือส่งได้', 'ຄົງເຫຼືອສົ່ງໄດ້', 'Max Remaining')}:{' '}
                      <span className="font-mono font-semibold">
                        {formatMilliUnitsToQtyString(line.remainingSoldQtyMilli, line.soldUomName)}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={dnQtyMap[line.salesOrderItemId] ?? '0'}
                      onChange={(e) =>
                        setDnQtyMap((prev) => ({ ...prev, [line.salesOrderItemId]: e.target.value }))
                      }
                      className="w-24 h-8 rounded border border-hairline bg-surface-1 px-2 text-right font-mono"
                    />
                    <span className="text-ink-muted">{line.soldUomName}</span>
                  </div>
                </div>
              ))}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block font-semibold mb-1">{pick('สถานที่จัดส่งหน้างาน', 'ສະຖານທີ່ຈັດສົ່ງໜ້າງານ', 'Delivery Site')}</label>
              <input
                type="text"
                value={dnSiteAddress}
                onChange={(e) => setDnSiteAddress(e.target.value)}
                className="w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2.5"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">{pick('ทะเบียนรถ / คนขับ', 'ທະບຽນລົດ / ຄົນຂັບ', 'Truck Plate / Driver')}</label>
              <input
                type="text"
                value={dnDriverOrPlate}
                onChange={(e) => setDnDriverOrPlate(e.target.value)}
                className="w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2.5"
              />
            </div>
          </div>
          <label className="inline-flex items-center gap-2 cursor-pointer font-semibold">
            <input
              type="checkbox"
              checked={dnEnqueueYard}
              onChange={(e) => setDnEnqueueYard(e.target.checked)}
            />
            <span>
              {pick(
                'ส่งใบเบิกขึ้นจอลานวัสดุ (Yard Picking Display) ทันที',
                'ສົ່ງໃບເບີກຂຶ້ນຈໍລານວັດສະດຸ (Yard Picking Display) ທັນທີ',
                'Enqueue ticket to Yard Picking Display immediately'
              )}
            </span>
          </label>
          <div className="flex justify-end gap-2 pt-2 border-t border-hairline">
            <button
              type="button"
              onClick={() => setDnTargetOrderId(null)}
              className="h-9 rounded-full border border-hairline px-4 font-semibold"
            >
              {pick('ยกเลิก', 'ຍົກເລີກ', 'Cancel')}
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => void handleSubmitPartialDelivery()}
              className="h-9 rounded-full bg-primary px-5 font-semibold text-white"
            >
              {pick('ออกใบส่งของ (DN)', 'ອອກໃບສົ່ງເຄື່ອງ (DN)', 'Confirm & Create DN')}
            </button>
          </div>
        </div>
      </ModalDialog>

      {/* PARTIAL RETURN / CREDIT NOTE (CN) MODAL */}
      <ModalDialog
        open={cnModalOpen}
        onClose={() => setCnModalOpen(false)}
        ariaLabel={pick('ออกใบลดหนี้รับคืนวัสดุ', 'ອອກໃບຫຼຸດໜີ້ຮັບຄືນວັດສະດຸ', 'Issue Credit Note')}
        maxWidthClass="max-w-3xl"
      >
        <div className="p-5 space-y-4 text-xs">
          <h1 className="font-google-display text-base font-bold text-ink">
            {pick('ออกใบลดหนี้รับคืนวัสดุบางรายการ (CN)', 'ອອກໃບຫຼຸດໜີ້ຮັບຄືນວັດສະດຸບາງລາຍການ (CN)', 'Issue Partial Sales Return Credit Note (CN)')}
          </h1>
          <div>
            <label className="block font-semibold mb-1">{pick('เลือกบิลขายต้นทาง', 'ເລືອກບິນຂາຍຕົ້ນທາງ', 'Original Sales Order')}</label>
            <select
              value={cnOrderId}
              onChange={(e) => {
                setCnOrderId(e.target.value);
                setCnLineQtyMap({});
              }}
              className="w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3"
            >
              {completedOrders.map((o) => (
                <option key={o.salesOrderId} value={o.salesOrderId}>
                  {o.receiptNumber} ({o.abbTaxInvoiceNo || '-'}) — {money(o.totalSatang)}
                </option>
              ))}
            </select>
          </div>

          {selectedCnOrder && (
            <div className="space-y-1.5 max-h-52 overflow-auto">
              {selectedCnOrder.lines.map((line) => {
                const maxQty = line.soldQtyMilli ?? line.quantityMilli;
                const uom = line.soldUomName || line.unitName;
                return (
                  <div key={line.salesOrderItemId} className="grid grid-cols-12 gap-2 items-center rounded-lg border border-hairline p-2">
                    <div className="col-span-5">
                      <div className="font-semibold text-ink">{line.itemName}</div>
                      <div className="text-[10px] text-ink-muted font-mono">
                        {pick('ซื้อไป', 'ຊື້ໄປ', 'Sold')}: {formatMilliUnitsToQtyString(maxQty, uom)}
                      </div>
                    </div>
                    <input
                      type="text"
                      value={cnLineQtyMap[line.salesOrderItemId] ?? ''}
                      onChange={(e) =>
                        setCnLineQtyMap((prev) => ({ ...prev, [line.salesOrderItemId]: e.target.value }))
                      }
                      placeholder={pick('จำนวนคืน', 'ຈຳນວນຄືນ', 'Return Qty')}
                      className="col-span-3 h-8 rounded border border-hairline bg-surface-1 px-2 text-right font-mono"
                    />
                    <select
                      value={cnLineCondMap[line.salesOrderItemId] ?? 'RESELLABLE'}
                      onChange={(e) =>
                        setCnLineCondMap((prev) => ({
                          ...prev,
                          [line.salesOrderItemId]: e.target.value as ReturnItemCondition,
                        }))
                      }
                      className="col-span-4 h-8 rounded border border-hairline bg-surface-1 px-2"
                    >
                      <option value="RESELLABLE">{pick('สมบูรณ์ (คืนสต็อกขายได้)', 'ສົມບູນ (ຄືນສະຕັອກ)', 'Resellable (Restock)')}</option>
                      <option value="DAMAGED">{pick('ชำรุด (ตัดเป็นของเสีย)', 'ຊຳລຸດ (ຂອງເສຍ)', 'Damaged (Write-Off)')}</option>
                    </select>
                  </div>
                );
              })}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div>
              <label className="block font-semibold mb-1">{pick('วิธีคืนเงิน / ลดหนี้', 'ວິທີຄືນເງິນ / ຫຼຸດໜີ້', 'Refund Method')}</label>
              <select
                value={cnRefundMethod}
                onChange={(e) =>
                  setCnRefundMethod(e.target.value as 'CASH' | 'BANK_TRANSFER' | 'AR_CREDIT_OFFSET')
                }
                className="w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2"
              >
                <option value="CASH">{pick('คืนเงินสดจากลิ้นชักกะ', 'ຄືນເງິນສົດຈາກກະ', 'Cash Refund (PAID_OUT)')}</option>
                <option value="BANK_TRANSFER">{pick('โอนคืนผ่านธนาคาร', 'ໂອນຄືນທະນາຄານ', 'Bank Transfer')}</option>
                <option value="AR_CREDIT_OFFSET">{pick('หักยอดลูกหนี้ AR', 'ຫັກຍອດລູກໜີ້ AR', 'AR Credit Offset')}</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold mb-1">
                {pick('ค่าธรรมเนียมคืนสินค้า (Restocking)', 'ຄ່າທຳນຽມຄືນສິນຄ້າ', 'Restocking Fee')} ({currencyCode})
              </label>
              <input
                type="text"
                value={cnRestockingFeeStr}
                onChange={(e) => setCnRestockingFeeStr(e.target.value)}
                className="w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2.5 text-right font-mono"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">{pick('เหตุผลการรับคืน *', 'ເຫດຜົນການຮັບຄືນ *', 'Reason *')}</label>
              <input
                type="text"
                value={cnReason}
                onChange={(e) => setCnReason(e.target.value)}
                className="w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2.5"
              />
            </div>
          </div>

          {activeUser.role === 'CASHIER' && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-2.5">
              <label className="block font-semibold text-amber-900 mb-1">
                {pick('รหัส PIN ผู้จัดการ (จำเป็นสำหรับการออกใบลดหนี้ CN) *', 'ລະຫັດ PIN ຜູ້ຈັດການ *', 'Manager PIN Override *')}
              </label>
              <input
                type="password"
                value={cnManagerPin}
                onChange={(e) => setCnManagerPin(e.target.value)}
                className="w-48 h-8 rounded border border-amber-400 bg-white px-2.5 font-mono"
              />
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-hairline">
            <button
              type="button"
              onClick={() => setCnModalOpen(false)}
              className="h-9 rounded-full border border-hairline px-4 font-semibold"
            >
              {pick('ยกเลิก', 'ຍົກເລີກ', 'Cancel')}
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => void handleSubmitCreditNote()}
              className="h-9 rounded-full bg-primary px-5 font-semibold text-white"
            >
              {pick('ยืนยันออกใบลดหนี้ (CN)', 'ຢືນຢັນອອກໃບຫຼຸດໜີ້ (CN)', 'Issue Credit Note')}
            </button>
          </div>
        </div>
      </ModalDialog>
    </div>
  );
};
