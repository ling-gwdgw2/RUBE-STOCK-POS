import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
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
  X,
} from 'lucide-react';
import { computeProratedReturnRefund } from '../../../../shared-contracts/src/construction.ts';
import { formatMilliUnitsToQtyString, SCALE_MILLI } from '../../../../shared-contracts/src/fixed-point.ts';
import { posTransport } from '../api/pos-transport.ts';
import { useI18n } from '../i18n/index.tsx';
import { isVariantInProfileDomain } from '../utils/profile-domain.ts';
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
  type ConstructionA4RenderRequest,
  type ConstructionA4StoreInfo,
} from '../utils/a4-construction-docs-printer.ts';
import {
  parseSafeDecimalToMilli,
  tryParseNonNegativeMoneyToMinor,
} from './ConstructionPosPanel.tsx';
import {
  ConfirmDialog,
  handleTabListKeyDown,
  ModalDialog,
  UI_INTERACTION,
} from './ui/UiPrimitives.tsx';

type DocsSubTab = 'QUOTATIONS' | 'DELIVERIES' | 'RETURNS' | 'TRACE';
const DOCS_SUB_TABS: readonly DocsSubTab[] = ['QUOTATIONS', 'DELIVERIES', 'RETURNS', 'TRACE'];
const WAREHOUSE_DOCS_TABS: readonly DocsSubTab[] = ['DELIVERIES', 'TRACE'];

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
  const uid = useId();
  const { pick, money, fiscal, locale, countryCode, currencyCode } = useI18n();
  const isWarehouseRole = activeUser.role === 'WAREHOUSE';
  const canCancelDelivery = activeUser.role === 'OWNER' || activeUser.role === 'MANAGER';
  const visibleSubTabs = isWarehouseRole ? WAREHOUSE_DOCS_TABS : DOCS_SUB_TABS;
  const [subTab, setSubTab] = useState<DocsSubTab>(() =>
    activeUser.role === 'WAREHOUSE' ? 'DELIVERIES' : 'QUOTATIONS'
  );
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (isWarehouseRole && (subTab === 'QUOTATIONS' || subTab === 'RETURNS')) {
      setSubTab('DELIVERIES');
    }
  }, [isWarehouseRole, subTab]);

  const [customers, setCustomers] = useState<CustomerDto[]>([]);
  const [projects, setProjects] = useState<CustomerProjectDto[]>([]);
  const [uomPacks, setUomPacks] = useState<VariantUomPackDto[]>([]);
  const [quotations, setQuotations] = useState<QuotationDto[]>([]);
  const [remainingLines, setRemainingLines] = useState<OrderLineRemainingDeliveryDto[]>([]);
  const [deliveries, setDeliveries] = useState<DeliveryOrderDto[]>([]);
  const [salesReturns, setSalesReturns] = useState<SalesReturnDto[]>([]);

  // Filters
  const [qtSearch, setQtSearch] = useState('');
  const [qtStatusFilter, setQtStatusFilter] = useState<string>('ALL');
  const [dnSearch, setDnSearch] = useState('');
  const [cnSearch, setCnSearch] = useState('');
  const [hasSearchedTrace, setHasSearchedTrace] = useState(false);

  // Confirm Dialog state
  const [confirmAction, setConfirmAction] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    tone: 'danger' | 'primary';
    onConfirm: () => Promise<void>;
  } | null>(null);

  // Reverse Credit Note Modal
  const [reverseCnTarget, setReverseCnTarget] = useState<SalesReturnDto | null>(null);
  const [reverseCnReason, setReverseCnReason] = useState('');
  const [reverseCnPin, setReverseCnPin] = useState('');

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

  const printA4Doc = useCallback(
    async (docInput: ConstructionA4RenderRequest) => {
      const opened = await openConstructionA4PrintWindow(docInput);
      if (!opened) {
        onNotify(
          pick(
            'เบราว์เซอร์บล็อกหน้าต่างพิมพ์ A4 กรุณาอนุญาตป๊อปอัป',
            'ເບຣົາເຊີບລັອກໜ້າຕ່າງພິມ A4 ກະລຸນາອະນຸຍາດປັອບອັບ',
            'A4 print window blocked by browser popup blocker'
          ),
          'warn'
        );
      }
    },
    [onNotify, pick]
  );

  const formatQuoteStatus = useCallback(
    (s: QuotationDto['status']) => {
      if (s === 'DRAFT') return pick('ร่าง', 'ຮ່າງ', 'Draft');
      if (s === 'SENT') return pick('ส่งแล้ว', 'ສົ່ງແລ້ວ', 'Sent');
      if (s === 'CONVERTED') return pick('เปิดบิลแล้ว', 'ເປີດບິນແລ້ວ', 'Converted');
      if (s === 'EXPIRED') return pick('หมดอายุ', 'ໝົດອາຍຸ', 'Expired');
      return pick('ยกเลิก', 'ຍົກເລີກ', 'Cancelled');
    },
    [pick]
  );

  const formatDeliveryStatus = useCallback(
    (s: DeliveryOrderDto['status']) => {
      if (s === 'PENDING_PICKING') return pick('รอจัดของหน้าลาน', 'ລໍຈັດເຄື່ອງໜ້າລານ', 'Pending Picking');
      if (s === 'DISPATCHED') return pick('กำลังจัดส่ง', 'ກຳລັງຈັດສົ່ງ', 'Dispatched');
      if (s === 'DELIVERED') return pick('ส่งถึงแล้ว', 'ສົ່ງຮອດແລ້ວ', 'Delivered');
      return pick('ยกเลิก', 'ຍົກເລີກ', 'Cancelled');
    },
    [pick]
  );

  const formatRefundMethod = useCallback(
    (m: SalesReturnDto['refundMethod']) => {
      if (m === 'CASH') return pick('เงินสด', 'ເງິນສົດ', 'Cash');
      if (m === 'BANK_TRANSFER') return pick('โอนธนาคาร', 'ໂອນທະນາຄານ', 'Bank Transfer');
      return pick('หักยอดลูกหนี้ AR', 'ຫັກຍອດລູກໜີ້ AR', 'AR Offset');
    },
    [pick]
  );

  const loadDataSeqRef = useRef(0);
  const loadData = useCallback(async () => {
    const seq = ++loadDataSeqRef.current;
    setLoading(true);
    try {
      const [boot, remRes, dnRes, qtRes, cnRes] = await Promise.all([
        posTransport.getConstructionBootstrap(activeOutletId),
        posTransport.listRemainingDeliveries(activeOutletId),
        posTransport.listDeliveryOrders(activeOutletId),
        isWarehouseRole
          ? Promise.resolve({ quotations: [] as QuotationDto[] })
          : posTransport.listQuotations(activeOutletId),
        isWarehouseRole
          ? Promise.resolve({ salesReturns: [] as SalesReturnDto[] })
          : posTransport.listSalesReturns(activeOutletId),
      ]);
      if (seq !== loadDataSeqRef.current) return;
      setCustomers(boot.customers);
      setProjects(boot.projects);
      setUomPacks(boot.uomPacks);
      setQuotations(qtRes.quotations);
      setRemainingLines(remRes.remainingLines);
      setDeliveries(dnRes.deliveries);
      setSalesReturns(cnRes.salesReturns);
    } catch (err) {
      if (seq !== loadDataSeqRef.current) return;
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      if (seq === loadDataSeqRef.current) {
        setLoading(false);
      }
    }
  }, [activeOutletId, isWarehouseRole, onNotify]);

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

  const constructionSellableVariants = useMemo(
    () =>
      bootstrap.catalogDetailed.filter(
        (v) => v.active && isVariantInProfileDomain(v, 'CONSTRUCTION', 'POS')
      ),
    [bootstrap.catalogDetailed]
  );

  const openNewQuotationModal = () => {
    const firstVariant = constructionSellableVariants[0];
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

  const filteredQuotations = useMemo(() => {
    const q = qtSearch.trim().toLowerCase();
    return quotations.filter((item) => {
      if (qtStatusFilter !== 'ALL' && item.status !== qtStatusFilter) return false;
      if (!q) return true;
      return (
        item.quoteNumber.toLowerCase().includes(q) ||
        (item.customerNameSnapshot || '').toLowerCase().includes(q) ||
        (item.projectNameSnapshot || '').toLowerCase().includes(q)
      );
    });
  }, [qtSearch, qtStatusFilter, quotations]);

  const filteredDeliveries = useMemo(() => {
    const q = dnSearch.trim().toLowerCase();
    if (!q) return deliveries;
    return deliveries.filter(
      (d) =>
        d.deliveryNumber.toLowerCase().includes(q) ||
        d.receiptNumber.toLowerCase().includes(q) ||
        (d.customerName || '').toLowerCase().includes(q) ||
        (d.siteAddress || '').toLowerCase().includes(q) ||
        (d.driverOrPlate || '').toLowerCase().includes(q)
    );
  }, [deliveries, dnSearch]);

  const filteredSalesReturns = useMemo(() => {
    const q = cnSearch.trim().toLowerCase();
    if (!q) return salesReturns;
    return salesReturns.filter(
      (r) =>
        r.creditNoteNumber.toLowerCase().includes(q) ||
        r.originalReceiptNumber.toLowerCase().includes(q) ||
        (r.originalTaxInvoiceNo || '').toLowerCase().includes(q) ||
        r.reason.toLowerCase().includes(q)
    );
  }, [cnSearch, salesReturns]);

  const handleSaveQuotation = async () => {
    setLoading(true);
    try {
      const items = qtLines
        .map((l) => ({
          variantId: l.variantId,
          uomPackId: l.uomPackId || null,
          soldQtyMilli: parseSafeDecimalToMilli(l.qtyStr),
          cutInstructions: l.cutInstructions.trim(),
          cuttingFeeSatang: tryParseNonNegativeMoneyToMinor(l.cuttingFeeStr, currencyCode),
        }))
        .filter((l) => l.variantId && l.soldQtyMilli > 0);
      if (items.length === 0) {
        onNotify(
          pick('กรุณาเพิ่มรายการวัสดุอย่างน้อย 1 รายการ', 'ກະລຸນາເພີ່ມລາຍການວັດສະດຸຢ່າງໜ້ອຍ 1 ລາຍການ', 'Add at least 1 material line'),
          'warn'
        );
        return;
      }
      const validDays = Math.max(1, Number.parseInt(qtValidDaysStr || '15', 10) || 15);
      const res = await posTransport.upsertQuotation({
        outletId: activeOutletId,
        customerId: qtCustomerId || null,
        projectId: qtProjectId || null,
        customerNameOverride: qtCustomerOverride.trim(),
        siteAddress: qtSiteAddress.trim(),
        priceTier: qtTier,
        taxMode: fiscal.defaultTaxMode,
        deliveryFeeSatang: tryParseNonNegativeMoneyToMinor(qtDeliveryFeeStr, currencyCode),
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

  const handleUpdateQuotationStatus = async (
    q: QuotationDto,
    nextStatus: 'SENT' | 'EXPIRED' | 'CANCELLED'
  ) => {
    setLoading(true);
    try {
      await posTransport.updateQuotationStatus(q.id, nextStatus);
      await loadData();
      onNotify(
        pick(
          `อัปเดตสถานะใบเสนอราคา ${q.quoteNumber} เป็น ${formatQuoteStatus(nextStatus)}`,
          `ອັບເດດສະຖານະ ${q.quoteNumber} ເປັນ ${formatQuoteStatus(nextStatus)}`,
          `Updated quotation ${q.quoteNumber} to ${formatQuoteStatus(nextStatus)}`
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
        deliveredSoldQtyMilli: parseSafeDecimalToMilli(dnQtyMap[l.salesOrderItemId] || '0'),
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
    nextStatus: 'DISPATCHED' | 'DELIVERED' | 'CANCELLED'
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
          `อัปเดตสถานะ ${dn.deliveryNumber} เป็น ${formatDeliveryStatus(nextStatus)}`,
          `ອັບເດດສະຖານະ ${dn.deliveryNumber} ເປັນ ${formatDeliveryStatus(nextStatus)}`,
          `Updated ${dn.deliveryNumber} to ${formatDeliveryStatus(nextStatus)}`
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

  const returnedQtyByOrderItemId = useMemo(() => {
    const map = new Map<string, number>();
    if (!selectedCnOrder) return map;
    for (const cn of salesReturns) {
      if (cn.salesOrderId !== selectedCnOrder.salesOrderId) continue;
      if (cn.entryKind !== 'ORIGINAL' || cn.isReversed) continue;
      for (const it of cn.items) {
        map.set(
          it.salesOrderItemId,
          (map.get(it.salesOrderItemId) ?? 0) + it.returnedSoldQtyMilli
        );
      }
    }
    return map;
  }, [salesReturns, selectedCnOrder]);

  const cnPreviewRefund = useMemo(() => {
    if (!selectedCnOrder) return null;
    let grossLineReturnSatang = 0;
    for (const line of selectedCnOrder.lines) {
      const retQty = parseSafeDecimalToMilli(cnLineQtyMap[line.salesOrderItemId] || '0');
      if (retQty <= 0) continue;
      const soldQty = Math.max(1, line.soldQtyMilli ?? line.quantityMilli);
      const clampedRet = Math.min(retQty, soldQty);
      grossLineReturnSatang += Math.round((line.lineTotalSatang * clampedRet) / soldQty);
    }
    if (grossLineReturnSatang <= 0) return null;
    const restockingFeeSatang = tryParseNonNegativeMoneyToMinor(cnRestockingFeeStr, currencyCode);
    const merchSubtotal = selectedCnOrder.lines.reduce((acc, l) => acc + l.lineTotalSatang, 0);
    const discountBase =
      selectedCnOrder.constructionMeta?.deliveryFeeTaxable
        ? selectedCnOrder.subtotalSatang
        : Math.max(merchSubtotal, 1);
    return computeProratedReturnRefund({
      grossItemsReturnSatang: grossLineReturnSatang,
      orderMerchandiseSubtotalSatang: Math.max(discountBase, 1),
      orderManualDiscountSatang: selectedCnOrder.discountSatang,
      restockingFeeSatang,
      taxMode: selectedCnOrder.taxMode,
      vatRateBps: fiscal.vatRateBps,
      currencyCode,
    });
  }, [cnLineQtyMap, cnRestockingFeeStr, currencyCode, fiscal.vatRateBps, selectedCnOrder]);

  const handleConfirmReverseCn = async () => {
    if (!reverseCnTarget || !reverseCnReason.trim()) {
      onNotify(
        pick('กรุณากรอกเหตุผลการกลับรายการใบลดหนี้', 'ກະລຸນາປ້ອນເຫດຜົນ', 'Reversal reason is required'),
        'warn'
      );
      return;
    }
    setLoading(true);
    try {
      let overrideToken: string | undefined;
      if (activeUser.role === 'CASHIER' && reverseCnPin.trim()) {
        const verified = await posTransport.verifyManagerOverridePin(
          reverseCnPin.trim(),
          'CREDIT_NOTE_REVERSAL'
        );
        overrideToken = verified.overrideToken;
      }
      const res = await posTransport.reverseSalesReturn({
        salesReturnId: reverseCnTarget.id,
        outletId: activeOutletId,
        reason: reverseCnReason.trim(),
        overrideToken,
      });
      setReverseCnTarget(null);
      setReverseCnReason('');
      setReverseCnPin('');
      await Promise.all([loadData(), onRefresh()]);
      onNotify(
        pick(
          `บันทึกใบกลับรายการ ${res.reversal.creditNoteNumber} เรียบร้อยแล้ว`,
          `ບັນທຶກໃບກັບລາຍການ ${res.reversal.creditNoteNumber} ສຳເລັດແລ້ວ`,
          `Recorded Credit Note reversal ${res.reversal.creditNoteNumber}`
        ),
        'success'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setLoading(false);
    }
  };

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
        returnedSoldQtyMilli: parseSafeDecimalToMilli(cnLineQtyMap[line.salesOrderItemId] || '0'),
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
        const verified = await posTransport.verifyManagerOverridePin(
          cnManagerPin.trim(),
          'SALES_RETURN'
        );
        overrideToken = verified.overrideToken;
      }
      const res = await posTransport.createPartialSalesReturn({
        salesOrderId: selectedCnOrder.salesOrderId,
        outletId: activeOutletId,
        refundMethod: cnRefundMethod,
        restockingFeeSatang: tryParseNonNegativeMoneyToMinor(cnRestockingFeeStr, currencyCode),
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
      setHasSearchedTrace(true);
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
        onKeyDown={(e) => handleTabListKeyDown(e, visibleSubTabs, subTab, setSubTab, 'construction-docs')}
        className="flex items-center gap-1 overflow-x-auto border-b border-hairline pb-1"
      >
        {(
          [
            ...(!isWarehouseRole
              ? ([
                  ['QUOTATIONS', FileCheck2, pick(`ใบเสนอราคา (QT) (${quotations.length})`, `ໃບສະເໜີລາຄາ (QT) (${quotations.length})`, `Quotations (${quotations.length})`)],
                ] as const)
              : []),
            ['DELIVERIES', Truck, pick(`ทยอยส่งของ (DN) (${remainingOrdersGrouped.length} ค้างส่ง)`, `ທະຍອຍສົ່ງເຄື່ອງ (DN) (${remainingOrdersGrouped.length})`, `Partial Delivery (${remainingOrdersGrouped.length} open)`)],
            ...(!isWarehouseRole
              ? ([
                  ['RETURNS', RotateCcw, pick(`รับคืน / ใบลดหนี้ (CN) (${salesReturns.length})`, `ຮັບຄືນ / ໃບຫຼຸດໜີ້ (CN) (${salesReturns.length})`, `Credit Notes (${salesReturns.length})`)],
                ] as const)
              : []),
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
              aria-controls={`construction-docs-panel-${id}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => setSubTab(id)}
              className={`relative shrink-0 inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold rounded-t-lg transition-colors ${
                selected
                  ? 'text-primary after:content-[""] after:absolute after:inset-x-0 after:bottom-0 after:border-b-2 after:border-primary'
                  : 'text-ink-muted hover:text-ink'
              } ${UI_INTERACTION.focusButton}`}
            >
              <Icon className="w-4 h-4" aria-hidden="true" />
              <span>{label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: QUOTATIONS */}
      {!isWarehouseRole && subTab === 'QUOTATIONS' && (
        <div
          role="tabpanel"
          id="construction-docs-panel-QUOTATIONS"
          aria-labelledby="construction-docs-tab-QUOTATIONS"
          className="rube-card-elevated rounded-xl p-4 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-google-display text-sm font-bold text-ink">
              {pick('รายการใบเสนอราคา (QT)', 'ລາຍການໃບສະເໜີລາຄາ (QT)', 'Quotations (QT)')}
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-ink-muted absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                <input
                  type="search"
                  aria-label={pick('ค้นหาใบเสนอราคา', 'ຄົ້ນຫາໃບສະເໜີລາຄາ', 'Search quotations')}
                  value={qtSearch}
                  onChange={(e) => setQtSearch(e.target.value)}
                  placeholder={pick('ค้นหาเลขที่ / ลูกค้า...', 'ຄົ້ນຫາເລກທີ / ລູກຄ້າ...', 'Search QT / customer...')}
                  className={`h-8 w-44 rounded-lg border border-hairline bg-surface-1 pl-8 pr-2.5 text-xs ${UI_INTERACTION.focusControl}`}
                />
              </div>
              <select
                aria-label={pick('กรองสถานะใบเสนอราคา', 'ກັ່ນຕອງສະຖານະ', 'Filter quotation status')}
                value={qtStatusFilter}
                onChange={(e) => setQtStatusFilter(e.target.value)}
                className={`h-8 rounded-lg border border-hairline bg-surface-1 px-2 text-xs ${UI_INTERACTION.focusSelect}`}
              >
                <option value="ALL">{pick('ทุกสถานะ', 'ທຸກສະຖານະ', 'All Status')}</option>
                <option value="DRAFT">{formatQuoteStatus('DRAFT')}</option>
                <option value="SENT">{formatQuoteStatus('SENT')}</option>
                <option value="CONVERTED">{formatQuoteStatus('CONVERTED')}</option>
                <option value="EXPIRED">{formatQuoteStatus('EXPIRED')}</option>
                <option value="CANCELLED">{formatQuoteStatus('CANCELLED')}</option>
              </select>
              <button
                type="button"
                onClick={openNewQuotationModal}
                className={`inline-flex items-center gap-1.5 rounded-full bg-primary px-4 py-2 text-xs font-semibold text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{pick('สร้างใบเสนอราคาใหม่', 'ສ້າງໃບສະເໜີລາຄາໃໝ່', 'New Quotation')}</span>
              </button>
            </div>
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
                {filteredQuotations.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-3 py-8 text-center text-ink-muted">
                      {pick('ไม่พบใบเสนอราคา', 'ບໍ່ພົບໃບສະເໜີລາຄາ', 'No quotations found')}
                    </td>
                  </tr>
                ) : (
                  filteredQuotations.map((q) => {
                    const cust = q.customerId ? customers.find((c) => c.id === q.customerId) : undefined;
                    return (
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
                            {formatQuoteStatus(q.status)}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right">
                          <div className="inline-flex flex-wrap items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                void printA4Doc({
                                  formKind: 'QT',
                                  store: storeA4Info,
                                  customer: cust
                                    ? {
                                        name: cust.name,
                                        code: cust.customerCode,
                                        taxId: cust.taxId,
                                        branchCode: cust.branchCode,
                                        phone: cust.phone,
                                        billingAddress: cust.billingAddress,
                                        projectName: q.projectNameSnapshot,
                                      }
                                    : undefined,
                                  quotation: q,
                                })
                              }
                              className={`inline-flex items-center gap-1 text-ink-soft hover:text-primary font-semibold ${UI_INTERACTION.focusButton}`}
                            >
                              <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>A4</span>
                            </button>
                            {q.status === 'DRAFT' && (
                              <button
                                type="button"
                                disabled={loading}
                                onClick={() => void handleUpdateQuotationStatus(q, 'SENT')}
                                className={`text-primary font-semibold hover:underline ${UI_INTERACTION.focusButton}`}
                              >
                                {pick('ส่งลูกค้า', 'ສົ່ງລູກຄ້າ', 'Mark Sent')}
                              </button>
                            )}
                            {q.status === 'SENT' && (
                              <button
                                type="button"
                                disabled={loading}
                                onClick={() => void handleUpdateQuotationStatus(q, 'EXPIRED')}
                                className={`text-ink-muted font-semibold hover:underline ${UI_INTERACTION.focusButton}`}
                              >
                                {pick('หมดอายุ', 'ໝົດອາຍຸ', 'Expire')}
                              </button>
                            )}
                            {(q.status === 'DRAFT' || q.status === 'SENT') && (
                              <>
                                <button
                                  type="button"
                                  disabled={loading}
                                  onClick={() =>
                                    setConfirmAction({
                                      title: pick(`ยกเลิกใบเสนอราคา ${q.quoteNumber}?`, `ຍົກເລີກໃບສະເໜີລາຄາ ${q.quoteNumber}?`, `Cancel quotation ${q.quoteNumber}?`),
                                      description: pick(
                                        'ใบเสนอราคาที่ยกเลิกจะไม่สามารถนำไปเปิดบิลขายได้',
                                        'ໃບສະເໜີລາຄາທີ່ຍົກເລີກຈະບໍ່ສາມາດນຳໄປເປີດບິນຂາຍໄດ້',
                                        'Cancelled quotations cannot be converted into POS orders.'
                                      ),
                                      confirmLabel: pick('ยืนยันยกเลิก', 'ຢືນຢັນຍົກເລີກ', 'Cancel Quotation'),
                                      tone: 'danger',
                                      onConfirm: () => handleUpdateQuotationStatus(q, 'CANCELLED'),
                                    })
                                  }
                                  className={`text-danger font-semibold hover:underline ${UI_INTERACTION.focusButton}`}
                                >
                                  {pick('ยกเลิก', 'ຍົກເລີກ', 'Cancel')}
                                </button>
                                <button
                                  type="button"
                                  disabled={loading}
                                  onClick={() => onConvertQuotationToPosCart(q)}
                                  className={`inline-flex items-center gap-1 rounded-full bg-primary px-3 py-1 text-[11px] font-semibold text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                                >
                                  <span>{pick('ส่งเข้า POS', 'ສົ່ງເຂົ້າ POS', 'Load to POS')}</span>
                                  <ArrowRight className="w-3 h-3" aria-hidden="true" />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: PARTIAL DELIVERIES (DN) */}
      {subTab === 'DELIVERIES' && (
        <div
          role="tabpanel"
          id="construction-docs-panel-DELIVERIES"
          aria-labelledby="construction-docs-tab-DELIVERIES"
          className="space-y-4"
        >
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
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-google-display text-sm font-bold text-ink">
                {pick('ประวัติใบส่งของ / ใบเบิกวัสดุ (DN)', 'ປະຫວັດໃບສົ່ງເຄື່ອງ (DN)', 'Delivery Notes History (DN)')}
              </h2>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-ink-muted absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                <input
                  type="search"
                  aria-label={pick('ค้นหาใบส่งของ', 'ຄົ້ນຫາໃບສົ່ງເຄື່ອງ', 'Search delivery notes')}
                  value={dnSearch}
                  onChange={(e) => setDnSearch(e.target.value)}
                  placeholder={pick('ค้นหา DN / บิล / หน้างาน...', 'ຄົ້ນຫາ DN / ບິນ...', 'Search DN / receipt / site...')}
                  className={`h-8 w-52 rounded-lg border border-hairline bg-surface-1 pl-8 pr-2.5 text-xs ${UI_INTERACTION.focusControl}`}
                />
              </div>
            </div>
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
                  {filteredDeliveries.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-3 py-6 text-center text-ink-muted">
                        {pick('ไม่พบใบส่งของ', 'ບໍ່ພົບໃບສົ່ງເຄື່ອງ', 'No delivery notes found')}
                      </td>
                    </tr>
                  ) : (
                    filteredDeliveries.map((dn) => {
                      const cust = dn.customerId ? customers.find((c) => c.id === dn.customerId) : undefined;
                      return (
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
                              {formatDeliveryStatus(dn.status)}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-right">
                            <div className="inline-flex flex-wrap items-center justify-end gap-2">
                              {dn.status === 'PENDING_PICKING' && (
                                <button
                                  type="button"
                                  disabled={loading}
                                  onClick={() =>
                                    setConfirmAction({
                                      title: pick(`ปล่อยรถจัดส่ง ${dn.deliveryNumber}?`, `ປ່ອຍລົດຈັດສົ່ງ ${dn.deliveryNumber}?`, `Dispatch ${dn.deliveryNumber}?`),
                                      description: pick(
                                        'ยืนยันว่าจัดของขึ้นรถครบถ้วนและพร้อมออกเดินทางไปยังหน้างาน',
                                        'ຢືນຢັນວ່າຈັດເຄື່ອງຂຶ້ນລົດຄົບຖ້ວນແລ້ວ',
                                        'Confirm materials are loaded and ready for site dispatch.'
                                      ),
                                      confirmLabel: pick('ยืนยันปล่อยรถ', 'ຢືນຢັນປ່ອຍລົດ', 'Confirm Dispatch'),
                                      tone: 'primary',
                                      onConfirm: () => handleAdvanceDeliveryStatus(dn, 'DISPATCHED'),
                                    })
                                  }
                                  className={`text-primary font-semibold hover:underline ${UI_INTERACTION.focusButton}`}
                                >
                                  {pick('ปล่อยรถส่ง', 'ປ່ອຍລົດສົ່ງ', 'Dispatch')}
                                </button>
                              )}
                              {dn.status === 'DISPATCHED' && (
                                <button
                                  type="button"
                                  disabled={loading}
                                  onClick={() =>
                                    setConfirmAction({
                                      title: pick(`ยืนยันส่งถึงหน้างาน ${dn.deliveryNumber}?`, `ຢືນຢັນສົ່ງຮອດໜ້າງານ ${dn.deliveryNumber}?`, `Mark ${dn.deliveryNumber} as Delivered?`),
                                      description: pick(
                                        'สถานะส่งถึงแล้ว (DELIVERED) เป็นสถานะสุดท้าย ไม่สามารถย้อนกลับได้',
                                        'ສະຖານະສົ່ງຮອດແລ້ວເປັນສະຖານະສຸດທ້າຍ',
                                        'DELIVERED is final and cannot be reverted.'
                                      ),
                                      confirmLabel: pick('ยืนยันส่งถึงแล้ว', 'ຢືນຢັນສົ່ງຮອດແລ້ວ', 'Mark Delivered'),
                                      tone: 'primary',
                                      onConfirm: () => handleAdvanceDeliveryStatus(dn, 'DELIVERED'),
                                    })
                                  }
                                  className={`text-success font-semibold hover:underline ${UI_INTERACTION.focusButton}`}
                                >
                                  {pick('ส่งถึงแล้ว', 'ສົ່ງຮອດແລ້ວ', 'Delivered')}
                                </button>
                              )}
                              {canCancelDelivery && (dn.status === 'PENDING_PICKING' || dn.status === 'DISPATCHED') && (
                                <button
                                  type="button"
                                  disabled={loading}
                                  onClick={() =>
                                    setConfirmAction({
                                      title: pick(`ยกเลิกใบส่งของ ${dn.deliveryNumber}?`, `ຍົກເລີກໃບສົ່ງເຄື່ອງ ${dn.deliveryNumber}?`, `Cancel ${dn.deliveryNumber}?`),
                                      description: pick(
                                        'ยอดสินค้าในใบส่งของนี้จะถูกคืนกลับเป็นยอดค้างส่งหน้างาน',
                                        'ຍອດສິນຄ້າຈະຖືກຄືນກັບເປັນຍອດຄ້າງສົ່ງ',
                                        'Quantities on this delivery note will return to pending delivery balance.'
                                      ),
                                      confirmLabel: pick('ยืนยันยกเลิก DN', 'ຢືນຢັນຍົກເລີກ DN', 'Cancel DN'),
                                      tone: 'danger',
                                      onConfirm: () => handleAdvanceDeliveryStatus(dn, 'CANCELLED'),
                                    })
                                  }
                                  className={`text-danger font-semibold hover:underline ${UI_INTERACTION.focusButton}`}
                                >
                                  {pick('ยกเลิก', 'ຍົກເລີກ', 'Cancel')}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  void printA4Doc({
                                    formKind: 'DN',
                                    store: storeA4Info,
                                    customer: cust
                                      ? {
                                          name: cust.name,
                                          code: cust.customerCode,
                                          taxId: cust.taxId,
                                          branchCode: cust.branchCode,
                                          phone: cust.phone,
                                          billingAddress: cust.billingAddress,
                                        }
                                      : undefined,
                                    delivery: dn,
                                  })
                                }
                                className={`inline-flex items-center gap-1 font-semibold text-ink-soft hover:text-primary ${UI_INTERACTION.focusButton}`}
                              >
                                <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>A4</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: PARTIAL RETURNS & CREDIT NOTES (CN) */}
      {!isWarehouseRole && subTab === 'RETURNS' && (
        <div
          role="tabpanel"
          id="construction-docs-panel-RETURNS"
          aria-labelledby="construction-docs-tab-RETURNS"
          className="rube-card-elevated rounded-xl p-4 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-google-display text-sm font-bold text-ink">
              {pick('ใบลดหนี้และรับคืนวัสดุบางรายการ (CN)', 'ໃບຫຼຸດໜີ້ ແລະ ຮັບຄືນວັດສະດຸບາງລາຍການ (CN)', 'Partial Sales Returns & Credit Notes (CN)')}
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-ink-muted absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                <input
                  type="search"
                  aria-label={pick('ค้นหาใบลดหนี้', 'ຄົ້ນຫາໃບຫຼຸດໜີ້', 'Search credit notes')}
                  value={cnSearch}
                  onChange={(e) => setCnSearch(e.target.value)}
                  placeholder={pick('ค้นหา CN / บิล / เหตุผล...', 'ຄົ້ນຫາ CN / ບິນ...', 'Search CN / receipt...')}
                  className={`h-8 w-48 rounded-lg border border-hairline bg-surface-1 pl-8 pr-2.5 text-xs ${UI_INTERACTION.focusControl}`}
                />
              </div>
              <button
                type="button"
                disabled={completedOrders.length === 0}
                onClick={openNewCreditNoteModal}
                className={`inline-flex items-center gap-1.5 rounded-full bg-primary px-4 py-2 text-xs font-semibold text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{pick('ออกใบลดหนี้รับคืน (CN)', 'ອອກໃບຫຼຸດໜີ້ຮັບຄືນ (CN)', 'Issue Credit Note (CN)')}</span>
              </button>
            </div>
          </div>
          <div className="overflow-auto max-h-[420px] rounded-lg border border-hairline">
            <table className="w-full text-xs text-left border-collapse">
              <thead className="sticky top-0 bg-surface-1 text-ink-muted border-b border-hairline">
                <tr>
                  <th className="px-3 py-2">{pick('เลขที่ใบลดหนี้', 'ເລກທີໃບຫຼຸດໜີ້', 'Credit Note No.')}</th>
                  <th className="px-3 py-2">{pick('อ้างอิงบิลขาย', 'ອ້າງອີງບິນຂາຍ', 'Original Receipt')}</th>
                  <th className="px-3 py-2">{pick('วิธีคืนเงิน', 'ວິທີຄືນເງິນ', 'Refund Method')}</th>
                  <th className="px-3 py-2 text-right">{pick('ยอดคืนสุทธิ', 'ຍອດຄືນສຸດທິ', 'Net Refund')}</th>
                  <th className="px-3 py-2 text-right">{pick('ดำเนินการ', 'ດຳເນີນການ', 'Actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline/70">
                {filteredSalesReturns.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-8 text-center text-ink-muted">
                      {pick('ไม่พบรายการรับคืนวัสดุ / ใบลดหนี้', 'ບໍ່ພົບລາຍການຮັບຄືນວັດສະດຸ / ໃບຫຼຸດໜີ້', 'No credit notes found')}
                    </td>
                  </tr>
                ) : (
                  filteredSalesReturns.map((cn) => (
                    <tr key={cn.id} className={cn.entryKind === 'REVERSAL' ? 'bg-danger-soft/50' : ''}>
                      <td className="px-3 py-2 font-mono font-semibold text-ink">
                        {cn.creditNoteNumber}
                        <div className="text-[10px] font-normal text-ink-muted">
                          {cn.entryKind === 'REVERSAL'
                            ? pick('กลับรายการ', 'ກັບລາຍການ', 'Reversal')
                            : pick('ต้นฉบับ', 'ຕົ້ນສະບັບ', 'Original')}
                          {cn.isReversed ? ` · ${pick('ถูกกลับรายการแล้ว', 'ຖືກກັບລາຍການແລ້ວ', 'Reversed')}` : ''}
                        </div>
                      </td>
                      <td className="px-3 py-2 font-mono">
                        {cn.originalTaxInvoiceNo || cn.originalReceiptNumber}
                        <div className="text-[11px] font-sans text-ink-muted">{cn.reason}</div>
                      </td>
                      <td className="px-3 py-2">{formatRefundMethod(cn.refundMethod)}</td>
                      <td className="px-3 py-2 text-right font-mono font-bold text-ink">
                        {money(cn.totalRefundSatang)}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <div className="inline-flex items-center gap-2">
                          {cn.entryKind === 'ORIGINAL' && !cn.isReversed && (
                            <button
                              type="button"
                              disabled={loading}
                              onClick={() => {
                                setReverseCnTarget(cn);
                                setReverseCnReason('');
                                setReverseCnPin('');
                              }}
                              className={`inline-flex items-center gap-1 text-danger font-semibold hover:underline ${UI_INTERACTION.focusButton}`}
                            >
                              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>{pick('กลับรายการ', 'ກັບລາຍການ', 'Reverse')}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              void printA4Doc({
                                formKind: 'CN',
                                store: storeA4Info,
                                salesReturn: cn,
                                approverName:
                                  bootstrap.staffUsers.find((u) => u.id === cn.authorizedByManagerId)?.displayName ||
                                  cn.authorizedByManagerId ||
                                  activeUser.displayName,
                              })
                            }
                            className={`inline-flex items-center gap-1 rounded-full border border-hairline px-3 py-1 text-primary font-semibold hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
                          >
                            <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>A4 (CN)</span>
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
      )}

      {/* TAB 4: SERIAL / TILE LOT / PAINT TINT SEARCH */}
      {subTab === 'TRACE' && (
        <div
          role="tabpanel"
          id="construction-docs-panel-TRACE"
          aria-labelledby="construction-docs-tab-TRACE"
          className="rube-card-elevated rounded-xl p-4 space-y-4"
        >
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
                      {hasSearchedTrace
                        ? pick(
                            `ไม่พบประวัติ Serial / ล็อต / สูตรสีที่ตรงกับ "${traceQuery.trim()}"`,
                            `ບໍ່ພົບປະຫວັດ Serial / Lot / ສູດສີທີ່ຕົງກັບ "${traceQuery.trim()}"`,
                            `No serial, tile lot, or tint history found matching "${traceQuery.trim()}".`
                          )
                        : pick(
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
        canDismiss={!loading}
        onClose={() => setQtModalOpen(false)}
        ariaLabel={pick('สร้างใบเสนอราคา', 'ສ້າງໃບສະເໜີລາຄາ', 'Create Quotation')}
        maxWidthClass="max-w-3xl"
      >
        <div className="shrink-0 border-b border-hairline px-5 py-3.5 flex items-center justify-between gap-2">
          <h1 className="font-google-display text-base font-bold text-ink">
            {pick('สร้างใบเสนอราคาใหม่ (QT)', 'ສ້າງໃບສະເໜີລາຄາໃໝ່ (QT)', 'New Quotation (QT)')}
          </h1>
          <button
            type="button"
            disabled={loading}
            aria-label={pick('ปิด', 'ປິດ', 'Close')}
            onClick={() => setQtModalOpen(false)}
            className={`flex h-8 w-8 items-center justify-center rounded-full text-ink-muted hover:bg-surface-1 hover:text-ink ${UI_INTERACTION.focusButton}`}
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div>
              <label htmlFor={`${uid}-qt-cust`} className="block font-semibold mb-1">{pick('ลูกค้า / ผู้รับเหมา', 'ລູກຄ້າ / ຜູ້ຮັບເໝົາ', 'Customer')}</label>
              <select
                id={`${uid}-qt-cust`}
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
              <label htmlFor={`${uid}-qt-proj`} className="block font-semibold mb-1">{pick('โครงการหน้างาน', 'ໂຄງການໜ້າງານ', 'Project Site')}</label>
              <select
                id={`${uid}-qt-proj`}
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
              <label htmlFor={`${uid}-qt-tier`} className="block font-semibold mb-1">{pick('เรทราคา', 'ລະດັບລາຄາ', 'Price Tier')}</label>
              <select
                id={`${uid}-qt-tier`}
                value={qtTier}
                onChange={(e) => setQtTier(e.target.value as CustomerPriceTier)}
                className={`w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2 ${UI_INTERACTION.focusSelect}`}
              >
                <option value="RETAIL">{pick('เรทปลีก (RETAIL)', 'ລາຄາປີກ (RETAIL)', 'RETAIL')}</option>
                <option value="CONTRACTOR">{pick('เรทช่าง (CONTRACTOR)', 'ລາຄາຊ່າງ (CONTRACTOR)', 'CONTRACTOR')}</option>
                <option value="WHOLESALE">{pick('เรทส่ง (WHOLESALE)', 'ລາຄາສົ່ງ (WHOLESALE)', 'WHOLESALE')}</option>
              </select>
            </div>
            {!qtCustomerId && (
              <div>
                <label htmlFor={`${uid}-qt-custov`} className="block font-semibold mb-1">{pick('ชื่อลูกค้าบนเอกสาร', 'ຊື່ລູກຄ້າ', 'Customer Name')}</label>
                <input
                  id={`${uid}-qt-custov`}
                  type="text"
                  value={qtCustomerOverride}
                  onChange={(e) => setQtCustomerOverride(e.target.value)}
                  className={`w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2.5 ${UI_INTERACTION.focusControl}`}
                />
              </div>
            )}
            <div className={qtCustomerId ? 'sm:col-span-2' : ''}>
              <label htmlFor={`${uid}-qt-addr`} className="block font-semibold mb-1">{pick('สถานที่จัดส่ง', 'ສະຖານທີ່ຈັດສົ່ງ', 'Delivery Site')}</label>
              <input
                id={`${uid}-qt-addr`}
                type="text"
                value={qtSiteAddress}
                onChange={(e) => setQtSiteAddress(e.target.value)}
                className={`w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2.5 ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div>
              <label htmlFor={`${uid}-qt-days`} className="block font-semibold mb-1">{pick('ยืนราคา (วัน)', 'ຢືນລາຄາ (ວັນ)', 'Valid Days')}</label>
              <input
                id={`${uid}-qt-days`}
                type="text"
                inputMode="numeric"
                value={qtValidDaysStr}
                onChange={(e) => setQtValidDaysStr(e.target.value)}
                className={`w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2.5 font-mono ${UI_INTERACTION.focusControl}`}
              />
            </div>
          </div>

          {/* 2-row Card Lines (gives Cutting Fee & Cut Instructions full readable width) */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-ink">{pick('รายการวัสดุก่อสร้าง', 'ລາຍການວັດສະດຸກໍ່ສ້າງ', 'Material Lines')}</span>
              <button
                type="button"
                onClick={() => {
                  const v = constructionSellableVariants[0];
                  if (!v) return;
                  setQtLines((prev) => [
                    ...prev,
                    { variantId: v.id, uomPackId: '', qtyStr: '1', cutInstructions: '', cuttingFeeStr: '0' },
                  ]);
                }}
                className={`text-primary font-semibold hover:underline ${UI_INTERACTION.focusButton}`}
              >
                + {pick('เพิ่มรายการ', 'ເພີ່ມລາຍການ', 'Add Line')}
              </button>
            </div>
            <div className="space-y-2">
              {qtLines.map((line, idx) => {
                const variantPacks = uomPacks.filter((p) => p.variantId === line.variantId && p.canSell && p.active);
                return (
                  <div key={idx} className="rounded-lg border border-hairline bg-surface-1/40 p-2.5 space-y-2">
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                      <div className="sm:col-span-6">
                        <label htmlFor={`${uid}-qtl-var-${idx}`} className="block text-[10px] text-ink-muted mb-0.5">
                          {pick('สินค้า', 'ສິນຄ້າ', 'Product')} #{idx + 1}
                        </label>
                        <select
                          id={`${uid}-qtl-var-${idx}`}
                          value={line.variantId}
                          onChange={(e) =>
                            setQtLines((prev) =>
                              prev.map((l, i) => (i === idx ? { ...l, variantId: e.target.value, uomPackId: '' } : l))
                            )
                          }
                          className={`w-full h-8 rounded border border-hairline bg-canvas px-2 ${UI_INTERACTION.focusSelect}`}
                        >
                          {constructionSellableVariants.map((v) => (
                            <option key={v.id} value={v.id}>
                              {v.itemName} ({v.unitName})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="sm:col-span-3">
                        <label htmlFor={`${uid}-qtl-uom-${idx}`} className="block text-[10px] text-ink-muted mb-0.5">
                          {pick('หน่วยขาย', 'ໜ່ວຍຂາຍ', 'UOM')}
                        </label>
                        <select
                          id={`${uid}-qtl-uom-${idx}`}
                          value={line.uomPackId}
                          onChange={(e) =>
                            setQtLines((prev) =>
                              prev.map((l, i) => (i === idx ? { ...l, uomPackId: e.target.value } : l))
                            )
                          }
                          className={`w-full h-8 rounded border border-hairline bg-canvas px-1.5 ${UI_INTERACTION.focusSelect}`}
                        >
                          <option value="">{pick('หน่วยหลัก', 'ໜ່ວຍຫຼັກ', 'Base')}</option>
                          {variantPacks.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.uomName} (×{p.conversionFactorMilli / 1000})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="sm:col-span-2">
                        <label htmlFor={`${uid}-qtl-qty-${idx}`} className="block text-[10px] text-ink-muted mb-0.5">
                          {pick('จำนวน', 'ຈຳນວນ', 'Qty')}
                        </label>
                        <input
                          id={`${uid}-qtl-qty-${idx}`}
                          type="text"
                          inputMode="decimal"
                          value={line.qtyStr}
                          onChange={(e) =>
                            setQtLines((prev) => prev.map((l, i) => (i === idx ? { ...l, qtyStr: e.target.value } : l)))
                          }
                          className={`w-full h-8 rounded border border-hairline bg-canvas px-2 text-right font-mono ${UI_INTERACTION.focusControl}`}
                        />
                      </div>
                      <div className="sm:col-span-1 flex items-end justify-end pt-3">
                        <button
                          type="button"
                          aria-label={pick(`ลบรายการที่ ${idx + 1}`, `ລຶບລາຍການທີ ${idx + 1}`, `Remove line ${idx + 1}`)}
                          onClick={() => setQtLines((prev) => prev.filter((_, i) => i !== idx))}
                          className={`h-8 w-8 inline-flex items-center justify-center rounded-full text-danger hover:bg-danger-soft font-bold ${UI_INTERACTION.focusButton}`}
                        >
                          <X className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                      <div className="sm:col-span-8">
                        <label htmlFor={`${uid}-qtl-cut-${idx}`} className="block text-[10px] text-ink-muted mb-0.5">
                          {pick('คำสั่งตัดวัสดุ (ถ้ามี)', 'ຄຳສັ່ງຕັດ (ຖ້າມີ)', 'Cut Instructions (optional)')}
                        </label>
                        <input
                          id={`${uid}-qtl-cut-${idx}`}
                          type="text"
                          value={line.cutInstructions}
                          onChange={(e) =>
                            setQtLines((prev) =>
                              prev.map((l, i) => (i === idx ? { ...l, cutInstructions: e.target.value } : l))
                            )
                          }
                          placeholder={pick('เช่น ตัด 3 ม. × 4 ท่อน', 'ຕັດ 3 ມ. × 4 ທ່ອນ', 'e.g. Cut 3m x 4')}
                          className={`w-full h-8 rounded border border-hairline bg-canvas px-2 ${UI_INTERACTION.focusControl}`}
                        />
                      </div>
                      <div className="sm:col-span-4">
                        <label htmlFor={`${uid}-qtl-fee-${idx}`} className="block text-[10px] text-ink-muted mb-0.5">
                          {pick('ค่าบริการตัด', 'ຄ່າບໍລິການຕັດ', 'Cutting Fee')} ({currencyCode})
                        </label>
                        <input
                          id={`${uid}-qtl-fee-${idx}`}
                          type="text"
                          inputMode={currencyCode === 'LAK' ? 'numeric' : 'decimal'}
                          value={line.cuttingFeeStr}
                          onChange={(e) =>
                            setQtLines((prev) =>
                              prev.map((l, i) => (i === idx ? { ...l, cuttingFeeStr: e.target.value } : l))
                            )
                          }
                          className={`w-full h-8 rounded border border-hairline bg-canvas px-2 text-right font-mono ${UI_INTERACTION.focusControl}`}
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div>
              <label htmlFor={`${uid}-qt-deliv`} className="block font-semibold mb-1">{pick('ค่าขนส่ง', 'ຄ່າຂົນສົ່ງ', 'Delivery Fee')} ({currencyCode})</label>
              <input
                id={`${uid}-qt-deliv`}
                type="text"
                inputMode={currencyCode === 'LAK' ? 'numeric' : 'decimal'}
                value={qtDeliveryFeeStr}
                onChange={(e) => setQtDeliveryFeeStr(e.target.value)}
                className={`w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2.5 text-right font-mono ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div className="flex items-end">
              <label className="inline-flex items-center gap-1.5 min-h-[32px] cursor-pointer">
                <input
                  type="checkbox"
                  checked={qtDeliveryTaxable}
                  onChange={(e) => setQtDeliveryTaxable(e.target.checked)}
                />
                <span>{pick('คิด VAT บนค่าขนส่ง', 'ຄິດ VAT ຄ່າຂົນສົ່ງ', 'Delivery Fee VAT-Taxable')}</span>
              </label>
            </div>
            <div>
              <label htmlFor={`${uid}-qt-notes`} className="block font-semibold mb-1">{pick('หมายเหตุ', 'ໝາຍເຫດ', 'Notes')}</label>
              <input
                id={`${uid}-qt-notes`}
                type="text"
                value={qtNotes}
                onChange={(e) => setQtNotes(e.target.value)}
                className={`w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2.5 ${UI_INTERACTION.focusControl}`}
              />
            </div>
          </div>
        </div>
        <div className="shrink-0 border-t border-hairline bg-surface-1/60 px-5 py-3 flex justify-end gap-2 text-xs">
          <button
            type="button"
            disabled={loading}
            onClick={() => setQtModalOpen(false)}
            className={`h-9 rounded-full border border-hairline bg-canvas px-4 font-semibold ${UI_INTERACTION.focusButton}`}
          >
            {pick('ยกเลิก', 'ຍົກເລີກ', 'Cancel')}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void handleSaveQuotation()}
            className={`h-9 rounded-full bg-primary px-5 font-semibold text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
          >
            {pick('บันทึกใบเสนอราคา (QT)', 'ບັນທຶກໃບສະເໜີລາຄາ (QT)', 'Save Quotation')}
          </button>
        </div>
      </ModalDialog>

      {/* PARTIAL DELIVERY MODAL */}
      <ModalDialog
        open={Boolean(dnTargetOrderId)}
        canDismiss={!loading}
        onClose={() => setDnTargetOrderId(null)}
        ariaLabel={pick('สร้างใบส่งของเที่ยวถัดไป', 'ສ້າງໃບສົ່ງເຄື່ອງຖ້ຽວຖັດໄປ', 'Create Partial Delivery')}
        maxWidthClass="max-w-2xl"
      >
        <div className="shrink-0 border-b border-hairline px-5 py-3.5 flex items-center justify-between gap-2">
          <h1 className="font-google-display text-base font-bold text-ink">
            {pick('สร้างใบส่งของ / ใบเบิกวัสดุ (Partial Delivery DN)', 'ສ້າງໃບສົ່ງເຄື່ອງ (Partial Delivery DN)', 'Create Partial Delivery Note (DN)')}
          </h1>
          <button
            type="button"
            disabled={loading}
            aria-label={pick('ปิด', 'ປິດ', 'Close')}
            onClick={() => setDnTargetOrderId(null)}
            className={`flex h-8 w-8 items-center justify-center rounded-full text-ink-muted hover:bg-surface-1 hover:text-ink ${UI_INTERACTION.focusButton}`}
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4 text-xs">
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
                      inputMode="decimal"
                      aria-label={`${line.itemName} (${line.soldUomName})`}
                      value={dnQtyMap[line.salesOrderItemId] ?? '0'}
                      onChange={(e) =>
                        setDnQtyMap((prev) => ({ ...prev, [line.salesOrderItemId]: e.target.value }))
                      }
                      className={`w-24 h-8 rounded border border-hairline bg-surface-1 px-2 text-right font-mono ${UI_INTERACTION.focusControl}`}
                    />
                    <span className="text-ink-muted">{line.soldUomName}</span>
                  </div>
                </div>
              ))}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label htmlFor={`${uid}-dn-addr`} className="block font-semibold mb-1">{pick('สถานที่จัดส่งหน้างาน', 'ສະຖານທີ່ຈັດສົ່ງໜ້າງານ', 'Delivery Site')}</label>
              <input
                id={`${uid}-dn-addr`}
                type="text"
                value={dnSiteAddress}
                onChange={(e) => setDnSiteAddress(e.target.value)}
                className={`w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2.5 ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div>
              <label htmlFor={`${uid}-dn-driver`} className="block font-semibold mb-1">{pick('ทะเบียนรถ / คนขับ', 'ທະບຽນລົດ / ຄົນຂັບ', 'Truck Plate / Driver')}</label>
              <input
                id={`${uid}-dn-driver`}
                type="text"
                value={dnDriverOrPlate}
                onChange={(e) => setDnDriverOrPlate(e.target.value)}
                className={`w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2.5 ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor={`${uid}-dn-notes`} className="block font-semibold mb-1">{pick('หมายเหตุการจัดส่ง', 'ໝາຍເຫດການຈັດສົ່ງ', 'Delivery Notes')}</label>
              <input
                id={`${uid}-dn-notes`}
                type="text"
                value={dnNotes}
                onChange={(e) => setDnNotes(e.target.value)}
                placeholder={pick('เช่น รถเครนเข้าซอยแคบ โทรหาโฟร์แมนก่อนถึง', 'ໝາຍເຫດເພີ່ມເຕີມ', 'Optional delivery instructions')}
                className={`w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2.5 ${UI_INTERACTION.focusControl}`}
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
        </div>
        <div className="shrink-0 border-t border-hairline bg-surface-1/60 px-5 py-3 flex justify-end gap-2 text-xs">
          <button
            type="button"
            disabled={loading}
            onClick={() => setDnTargetOrderId(null)}
            className={`h-9 rounded-full border border-hairline bg-canvas px-4 font-semibold ${UI_INTERACTION.focusButton}`}
          >
            {pick('ยกเลิก', 'ຍົກເລີກ', 'Cancel')}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void handleSubmitPartialDelivery()}
            className={`h-9 rounded-full bg-primary px-5 font-semibold text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
          >
            {pick('ออกใบส่งของ (DN)', 'ອອກໃບສົ່ງເຄື່ອງ (DN)', 'Confirm & Create DN')}
          </button>
        </div>
      </ModalDialog>

      {/* PARTIAL RETURN / CREDIT NOTE (CN) MODAL */}
      <ModalDialog
        open={cnModalOpen}
        canDismiss={!loading}
        onClose={() => setCnModalOpen(false)}
        ariaLabel={pick('ออกใบลดหนี้รับคืนวัสดุ', 'ອອກໃບຫຼຸດໜີ້ຮັບຄືນວັດສະດຸ', 'Issue Credit Note')}
        maxWidthClass="max-w-3xl"
      >
        <div className="shrink-0 border-b border-hairline px-5 py-3.5 flex items-center justify-between gap-2">
          <h1 className="font-google-display text-base font-bold text-ink">
            {pick('ออกใบลดหนี้รับคืนวัสดุบางรายการ (CN)', 'ອອກໃບຫຼຸດໜີ້ຮັບຄືນວັດສະດຸບາງລາຍການ (CN)', 'Issue Partial Sales Return Credit Note (CN)')}
          </h1>
          <button
            type="button"
            disabled={loading}
            aria-label={pick('ปิด', 'ປິດ', 'Close')}
            onClick={() => setCnModalOpen(false)}
            className={`flex h-8 w-8 items-center justify-center rounded-full text-ink-muted hover:bg-surface-1 hover:text-ink ${UI_INTERACTION.focusButton}`}
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4 text-xs">
          <div>
            <label htmlFor={`${uid}-cn-ord`} className="block font-semibold mb-1">{pick('เลือกบิลขายต้นทาง', 'ເລືອກບິນຂາຍຕົ້ນທາງ', 'Original Sales Order')}</label>
            <select
              id={`${uid}-cn-ord`}
              value={cnOrderId}
              onChange={(e) => {
                setCnOrderId(e.target.value);
                setCnLineQtyMap({});
              }}
              className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 ${UI_INTERACTION.focusSelect}`}
            >
              {completedOrders.map((o) => (
                <option key={o.salesOrderId} value={o.salesOrderId}>
                  {o.receiptNumber} ({o.abbTaxInvoiceNo || '-'}) — {money(o.totalSatang)}
                </option>
              ))}
            </select>
          </div>

          {selectedCnOrder && (
            <div className="space-y-1.5">
              {selectedCnOrder.lines.map((line) => {
                const soldQty = line.soldQtyMilli ?? line.quantityMilli;
                const alreadyReturned = returnedQtyByOrderItemId.get(line.salesOrderItemId) ?? 0;
                const remainingReturnable = Math.max(0, soldQty - alreadyReturned);
                const uom = line.soldUomName || line.unitName;
                return (
                  <div key={line.salesOrderItemId} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center rounded-lg border border-hairline p-2.5">
                    <div className="sm:col-span-5">
                      <div className="font-semibold text-ink">{line.itemName}</div>
                      <div className="text-[10px] text-ink-muted font-mono">
                        {pick('ซื้อไป', 'ຊື້ໄປ', 'Sold')}: {formatMilliUnitsToQtyString(soldQty, uom)} ·{' '}
                        <span className={remainingReturnable <= 0 ? 'text-danger' : 'text-primary font-semibold'}>
                          {pick('คืนได้อีก', 'ຄືນໄດ້ອີກ', 'Returnable')}: {formatMilliUnitsToQtyString(remainingReturnable, uom)}
                        </span>
                      </div>
                    </div>
                    <input
                      type="text"
                      inputMode="decimal"
                      disabled={remainingReturnable <= 0}
                      aria-label={`${pick('จำนวนคืน', 'ຈຳນວນຄືນ', 'Return Qty')} ${line.itemName}`}
                      value={cnLineQtyMap[line.salesOrderItemId] ?? ''}
                      onChange={(e) =>
                        setCnLineQtyMap((prev) => ({ ...prev, [line.salesOrderItemId]: e.target.value }))
                      }
                      placeholder={pick('จำนวนคืน', 'ຈຳນວນຄືນ', 'Return Qty')}
                      className={`sm:col-span-3 h-8 rounded border border-hairline bg-surface-1 px-2 text-right font-mono ${UI_INTERACTION.focusControl}`}
                    />
                    <select
                      aria-label={`${pick('สภาพสินค้าคืน', 'ສະພາບສິນຄ້າຄືນ', 'Return Condition')} ${line.itemName}`}
                      value={cnLineCondMap[line.salesOrderItemId] ?? 'RESELLABLE'}
                      onChange={(e) =>
                        setCnLineCondMap((prev) => ({
                          ...prev,
                          [line.salesOrderItemId]: e.target.value as ReturnItemCondition,
                        }))
                      }
                      className={`sm:col-span-4 h-8 rounded border border-hairline bg-surface-1 px-2 ${UI_INTERACTION.focusSelect}`}
                    >
                      <option value="RESELLABLE">{pick('สมบูรณ์ (คืนสต็อกขายได้)', 'ສົມບູນ (ຄືນສະຕັອກ)', 'Resellable (Restock)')}</option>
                      <option value="DAMAGED">{pick('ชำรุด (ตัดเป็นของเสีย)', 'ຊຳລຸດ (ຂອງເສຍ)', 'Damaged (Write-Off)')}</option>
                    </select>
                  </div>
                );
              })}
            </div>
          )}

          {cnPreviewRefund && (
            <div className="rounded-lg border border-primary/25 bg-primary-soft/60 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-ink-soft">
                {pick('ประมาณการยอดคืนสุทธิ (หลังหักส่วนลดเฉลี่ย/ค่าธรรมเนียม):', 'ປະມານການຍອດຄືນສຸດທິ:', 'Estimated Net Refund:')}
              </span>
              <span className="font-mono font-bold text-sm text-primary-dark">
                {money(cnPreviewRefund.totalRefundSatang)}
              </span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div>
              <label htmlFor={`${uid}-cn-method`} className="block font-semibold mb-1">{pick('วิธีคืนเงิน / ลดหนี้', 'ວິທີຄືນເງິນ / ຫຼຸດໜີ້', 'Refund Method')}</label>
              <select
                id={`${uid}-cn-method`}
                value={cnRefundMethod}
                onChange={(e) =>
                  setCnRefundMethod(e.target.value as 'CASH' | 'BANK_TRANSFER' | 'AR_CREDIT_OFFSET')
                }
                className={`w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2 ${UI_INTERACTION.focusSelect}`}
              >
                <option value="CASH">{pick('คืนเงินสดจากลิ้นชักกะ', 'ຄືນເງິນສົດຈາກກະ', 'Cash Refund (PAID_OUT)')}</option>
                <option value="BANK_TRANSFER">{pick('โอนคืนผ่านธนาคาร', 'ໂອນຄືນທະນາຄານ', 'Bank Transfer')}</option>
                <option value="AR_CREDIT_OFFSET">{pick('หักยอดลูกหนี้ AR', 'ຫັກຍອດລູກໜີ້ AR', 'AR Credit Offset')}</option>
              </select>
            </div>
            <div>
              <label htmlFor={`${uid}-cn-restock`} className="block font-semibold mb-1">
                {pick('ค่าธรรมเนียมคืนสินค้า (Restocking)', 'ຄ່າທຳນຽມຄືນສິນຄ້າ', 'Restocking Fee')} ({currencyCode})
              </label>
              <input
                id={`${uid}-cn-restock`}
                type="text"
                inputMode={currencyCode === 'LAK' ? 'numeric' : 'decimal'}
                value={cnRestockingFeeStr}
                onChange={(e) => setCnRestockingFeeStr(e.target.value)}
                className={`w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2.5 text-right font-mono ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div>
              <label htmlFor={`${uid}-cn-reason`} className="block font-semibold mb-1">{pick('เหตุผลการรับคืน *', 'ເຫດຜົນການຮັບຄືນ *', 'Reason *')}</label>
              <input
                id={`${uid}-cn-reason`}
                type="text"
                value={cnReason}
                onChange={(e) => setCnReason(e.target.value)}
                className={`w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2.5 ${UI_INTERACTION.focusControl}`}
              />
            </div>
          </div>

          {activeUser.role === 'CASHIER' && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-2.5">
              <label htmlFor={`${uid}-cn-pin`} className="block font-semibold text-amber-900 mb-1">
                {pick('รหัส PIN ผู้จัดการ (จำเป็นสำหรับการออกใบลดหนี้ CN) *', 'ລະຫັດ PIN ຜູ້ຈັດການ *', 'Manager PIN Override *')}
              </label>
              <input
                id={`${uid}-cn-pin`}
                type="password"
                value={cnManagerPin}
                onChange={(e) => setCnManagerPin(e.target.value)}
                className={`w-48 h-8 rounded border border-amber-400 bg-white px-2.5 font-mono ${UI_INTERACTION.focusControl}`}
              />
            </div>
          )}
        </div>
        <div className="shrink-0 border-t border-hairline bg-surface-1/60 px-5 py-3 flex justify-end gap-2 text-xs">
          <button
            type="button"
            disabled={loading}
            onClick={() => setCnModalOpen(false)}
            className={`h-9 rounded-full border border-hairline bg-canvas px-4 font-semibold ${UI_INTERACTION.focusButton}`}
          >
            {pick('ยกเลิก', 'ຍົກເລີກ', 'Cancel')}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void handleSubmitCreditNote()}
            className={`h-9 rounded-full bg-primary px-5 font-semibold text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
          >
            {pick('ยืนยันออกใบลดหนี้ (CN)', 'ຢືນຢັນອອກໃບຫຼຸດໜີ້ (CN)', 'Issue Credit Note')}
          </button>
        </div>
      </ModalDialog>

      {/* REVERSE CREDIT NOTE MODAL */}
      <ModalDialog
        open={Boolean(reverseCnTarget)}
        canDismiss={!loading}
        onClose={() => setReverseCnTarget(null)}
        ariaLabel={pick('กลับรายการใบลดหนี้', 'ກັບລາຍການໃບຫຼຸດໜີ້', 'Reverse Credit Note')}
        maxWidthClass="max-w-md"
      >
        <div className="shrink-0 border-b border-hairline px-5 py-3.5 flex items-center justify-between gap-2">
          <h1 className="font-google-display text-base font-bold text-danger">
            {pick('กลับรายการใบลดหนี้', 'ກັບລາຍການໃບຫຼຸດໜີ້', 'Reverse Credit Note')}{' '}
            <span className="font-mono">{reverseCnTarget?.creditNoteNumber}</span>
          </h1>
          <button
            type="button"
            disabled={loading}
            aria-label={pick('ปิด', 'ປິດ', 'Close')}
            onClick={() => setReverseCnTarget(null)}
            className={`flex h-8 w-8 items-center justify-center rounded-full text-ink-muted hover:bg-surface-1 hover:text-ink ${UI_INTERACTION.focusButton}`}
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-3 text-xs">
          <p className="text-ink-muted">
            {pick(
              'ระบบจะสร้างเอกสาร REVERSAL แบบ Immutable, ตัดสต็อกที่รับคืนออก, คืนยอด AR และลงบัญชี Audit Log',
              'ລະບົບຈະສ້າງເອກະສານ REVERSAL ແບບ Immutable ແລະ ປັບສະຕັອກ/AR ຄືນ',
              'Creates an immutable REVERSAL entry, reverses restocked items, restores AR balances, and logs to Audit Log.'
            )}
          </p>
          <div>
            <label htmlFor={`${uid}-revcn-reason`} className="block font-semibold mb-1">{pick('เหตุผล *', 'ເຫດຜົນ *', 'Reason *')}</label>
            <input
              id={`${uid}-revcn-reason`}
              type="text"
              value={reverseCnReason}
              onChange={(e) => setReverseCnReason(e.target.value)}
              className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 ${UI_INTERACTION.focusControl}`}
            />
          </div>
          {activeUser.role === 'CASHIER' && (
            <div>
              <label htmlFor={`${uid}-revcn-pin`} className="block font-semibold mb-1">{pick('รหัส PIN ผู้จัดการ *', 'ລະຫັດ PIN ຜູ້ຈັດການ *', 'Manager PIN *')}</label>
              <input
                id={`${uid}-revcn-pin`}
                type="password"
                value={reverseCnPin}
                onChange={(e) => setReverseCnPin(e.target.value)}
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 font-mono ${UI_INTERACTION.focusControl}`}
              />
            </div>
          )}
        </div>
        <div className="shrink-0 border-t border-hairline bg-surface-1/60 px-5 py-3 flex justify-end gap-2 text-xs">
          <button
            type="button"
            disabled={loading}
            onClick={() => setReverseCnTarget(null)}
            className={`h-9 rounded-full border border-hairline bg-canvas px-4 font-semibold ${UI_INTERACTION.focusButton}`}
          >
            {pick('ยกเลิก', 'ຍົກເລີກ', 'Cancel')}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void handleConfirmReverseCn()}
            className={`h-9 rounded-full bg-danger px-5 font-semibold text-white hover:opacity-90 ${UI_INTERACTION.focusButtonPrimary}`}
          >
            {pick('ยืนยันกลับรายการ', 'ຢືນຢັນກັບລາຍການ', 'Confirm Reversal')}
          </button>
        </div>
      </ModalDialog>

      <ConfirmDialog
        open={Boolean(confirmAction)}
        title={confirmAction?.title ?? ''}
        description={confirmAction?.description ?? ''}
        confirmLabel={confirmAction?.confirmLabel ?? pick('ยืนยัน', 'ຢືນຢັນ', 'Confirm')}
        tone={confirmAction?.tone ?? 'primary'}
        busy={loading}
        onCancel={() => setConfirmAction(null)}
        onConfirm={() => {
          const action = confirmAction;
          setConfirmAction(null);
          if (action) void action.onConfirm();
        }}
      />
    </div>
  );
};
