import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Building2,
  CheckCircle2,
  CreditCard,
  Download,
  FileSpreadsheet,
  FileText,
  FolderKanban,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import {
  formatDateInTimeZoneYyyyMmDd,
  formatMinorAmountForInput,
  getStoreTimeZone,
} from '../../../../shared-contracts/src/currency.ts';
import { posTransport } from '../api/pos-transport.ts';
import { useI18n } from '../i18n/index.tsx';
import type {
  ArAgingReportDto,
  ArBillingStatementDto,
  ArInvoiceDto,
  ArPaymentDto,
  ArPaymentLegInput,
  BootstrapPayload,
  CustomerArSummaryDto,
  CustomerDto,
  CustomerPriceTier,
  CustomerProjectDto,
  StaffUserDto,
} from '../types.ts';
import {
  openConstructionA4PrintWindow,
  type ConstructionA4StoreInfo,
} from '../utils/a4-construction-docs-printer.ts';
import { tryParseNonNegativeMoneyToMinor } from './ConstructionPosPanel.tsx';
import {
  ConfirmDialog,
  handleTabListKeyDown,
  ModalDialog,
  UI_INTERACTION,
} from './ui/UiPrimitives.tsx';

type ArSubTab = 'CUSTOMERS' | 'INVOICES_PAYMENTS' | 'STATEMENTS' | 'AGING';

const AR_SUB_TABS: readonly ArSubTab[] = [
  'CUSTOMERS',
  'INVOICES_PAYMENTS',
  'STATEMENTS',
  'AGING',
];

function parsePositiveInt(raw: string, fallback = 0): number {
  const digits = raw.replace(/[^\d]/g, '');
  if (!digits) return fallback;
  const n = Number.parseInt(digits, 10);
  return Number.isSafeInteger(n) && n >= 0 ? n : fallback;
}

export interface ConstructionArWorkspaceProps {
  bootstrap: BootstrapPayload;
  activeUser: StaffUserDto;
  activeOutletId: string;
  onRefresh: () => Promise<void>;
  onNotify: (message: string, tone: 'success' | 'warn' | 'error') => void;
}

export const ConstructionArWorkspace: React.FC<ConstructionArWorkspaceProps> = ({
  bootstrap,
  activeUser,
  activeOutletId,
  onRefresh,
  onNotify,
}) => {
  const uid = useId();
  const { pick, money, fiscal, locale, countryCode, currencyCode } = useI18n();
  const [subTab, setSubTab] = useState<ArSubTab>('CUSTOMERS');
  const [loading, setLoading] = useState(false);
  const [confirmStatementOpen, setConfirmStatementOpen] = useState(false);
  const [invoiceSearch, setInvoiceSearch] = useState('');
  const [stmtSearch, setStmtSearch] = useState('');

  const [customers, setCustomers] = useState<CustomerDto[]>([]);
  const [projects, setProjects] = useState<CustomerProjectDto[]>([]);
  const [invoices, setInvoices] = useState<ArInvoiceDto[]>([]);
  const [payments, setPayments] = useState<ArPaymentDto[]>([]);
  const [statements, setStatements] = useState<ArBillingStatementDto[]>([]);
  const [agingReport, setAgingReport] = useState<ArAgingReportDto | null>(null);

  const [customerSearch, setCustomerSearch] = useState('');
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('');
  const [selectedSummary, setSelectedSummary] = useState<CustomerArSummaryDto | null>(null);

  // Customer Modal state
  const [customerModalOpen, setCustomerModalOpen] = useState(false);
  const [editingCustomerId, setEditingCustomerId] = useState<string | undefined>(undefined);
  const [custCode, setCustCode] = useState('');
  const [custName, setCustName] = useState('');
  const [custContactPerson, setCustContactPerson] = useState('');
  const [custTier, setCustTier] = useState<CustomerPriceTier>('CONTRACTOR');
  const [custTaxId, setCustTaxId] = useState('');
  const [custBranch, setCustBranch] = useState('00000');
  const [custPhone, setCustPhone] = useState('');
  const [custBillingAddr, setCustBillingAddr] = useState('');
  const [custSiteAddr, setCustSiteAddr] = useState('');
  const [custCreditEnabled, setCustCreditEnabled] = useState(true);
  const [custCreditLimitStr, setCustCreditLimitStr] = useState('100000');
  const [custCreditDaysStr, setCustCreditDaysStr] = useState('30');
  const [custNotes, setCustNotes] = useState('');
  const [custOverridePin, setCustOverridePin] = useState('');

  // Project inline form
  const [projCode, setProjCode] = useState('');
  const [projName, setProjName] = useState('');
  const [projAddress, setProjAddress] = useState('');
  const [projContactName, setProjContactName] = useState('');
  const [projContactPhone, setProjContactPhone] = useState('');

  // Invoice filter & multi-invoice AR payment modal
  const [invoiceCustomerFilter, setInvoiceCustomerFilter] = useState('');
  const [openInvoicesOnly, setOpenInvoicesOnly] = useState(true);
  const [selectedInvoiceIds, setSelectedInvoiceIds] = useState<string[]>([]);
  const [payModalOpen, setPayModalOpen] = useState(false);
  const [allocMapStr, setAllocMapStr] = useState<Record<string, string>>({});
  const [payLegs, setPayLegs] = useState<
    Array<{ paymentMethod: ArPaymentLegInput['paymentMethod']; amountStr: string; ref: string }>
  >([{ paymentMethod: 'BANK_TRANSFER', amountStr: '', ref: '' }]);
  const [whtAmountStr, setWhtAmountStr] = useState('0');
  const [whtCertRef, setWhtCertRef] = useState('');
  const [settlementDiscStr, setSettlementDiscStr] = useState('0');
  const [payNotes, setPayNotes] = useState('');
  const [payOverridePin, setPayOverridePin] = useState('');

  // Reversal modal
  const [reverseTargetPayment, setReverseTargetPayment] = useState<ArPaymentDto | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [reversePin, setReversePin] = useState('');

  // Statement creator state
  const [stmtCustomerId, setStmtCustomerId] = useState('');
  const [stmtProjectId, setStmtProjectId] = useState('');
  const [stmtDueDate, setStmtDueDate] = useState('');
  const [stmtNotes, setStmtNotes] = useState('');

  // Aging date (store fiscal timezone)
  const [agingDate, setAgingDate] = useState(() =>
    formatDateInTimeZoneYyyyMmDd(new Date(), getStoreTimeZone(countryCode))
  );

  const canViewAging = activeUser.role === 'OWNER' || activeUser.role === 'MANAGER';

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

  const loadAgingOnly = useCallback(
    async (targetDate: string) => {
      if (!canViewAging) return;
      try {
        const agingRes = await posTransport.getArAgingReport(activeOutletId, targetDate);
        setAgingReport(agingRes.aging);
      } catch (err) {
        onNotify(err instanceof Error ? err.message : String(err), 'error');
      }
    },
    [activeOutletId, canViewAging, onNotify]
  );

  const loadDataSeqRef = useRef(0);
  const loadData = useCallback(async () => {
    const seq = ++loadDataSeqRef.current;
    setLoading(true);
    try {
      const [custRes, projRes, invRes, payRes, stmtRes] = await Promise.all([
        posTransport.listCustomers(undefined, true),
        posTransport.listCustomerProjects(),
        posTransport.listArInvoices({ outletId: activeOutletId }),
        posTransport.listArPayments(activeOutletId),
        posTransport.listArBillingStatements(activeOutletId),
      ]);
      if (seq !== loadDataSeqRef.current) return;
      setCustomers(custRes.customers);
      setProjects(projRes.projects);
      setInvoices(invRes.invoices);
      setPayments(payRes.payments);
      setStatements(stmtRes.statements);
    } catch (err) {
      if (seq !== loadDataSeqRef.current) return;
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      if (seq === loadDataSeqRef.current) {
        setLoading(false);
      }
    }
  }, [activeOutletId, onNotify]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    void loadAgingOnly(agingDate);
  }, [agingDate, loadAgingOnly]);

  useEffect(() => {
    if (!selectedCustomerId) {
      setSelectedSummary(null);
      return;
    }
    let cancelled = false;
    void posTransport
      .getCustomerArSummary(selectedCustomerId)
      .then((res) => {
        if (!cancelled) setSelectedSummary(res.summary);
      })
      .catch(() => {
        if (!cancelled) setSelectedSummary(null);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedCustomerId, invoices, payments]);

  const filteredCustomers = useMemo(() => {
    const q = customerSearch.trim().toLowerCase();
    if (!q) return customers;
    return customers.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.customerCode.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q) ||
        c.taxId.toLowerCase().includes(q)
    );
  }, [customerSearch, customers]);

  const selectedCustomer = useMemo(
    () => customers.find((c) => c.id === selectedCustomerId) ?? null,
    [customers, selectedCustomerId]
  );

  const selectedCustomerProjects = useMemo(
    () => projects.filter((p) => p.customerId === selectedCustomerId),
    [projects, selectedCustomerId]
  );

  const filteredInvoices = useMemo(() => {
    const q = invoiceSearch.trim().toLowerCase();
    return invoices.filter((inv) => {
      if (invoiceCustomerFilter && inv.customerId !== invoiceCustomerFilter) return false;
      if (openInvoicesOnly && (inv.status === 'PAID' || inv.status === 'VOIDED')) return false;
      if (!q) return true;
      return (
        inv.invoiceNumber.toLowerCase().includes(q) ||
        inv.receiptNumber.toLowerCase().includes(q) ||
        inv.customerName.toLowerCase().includes(q) ||
        (inv.projectName || '').toLowerCase().includes(q)
      );
    });
  }, [invoiceCustomerFilter, invoiceSearch, invoices, openInvoicesOnly]);

  const filteredStatements = useMemo(() => {
    const q = stmtSearch.trim().toLowerCase();
    if (!q) return statements;
    return statements.filter(
      (s) =>
        s.statementNumber.toLowerCase().includes(q) ||
        s.customerName.toLowerCase().includes(q) ||
        (s.projectName || '').toLowerCase().includes(q)
    );
  }, [statements, stmtSearch]);

  const formatInvoiceStatus = useCallback(
    (s: ArInvoiceDto['status']) => {
      if (s === 'OPEN') return pick('ค้างชำระ', 'ຄ້າງຊຳລະ', 'Open');
      if (s === 'PARTIAL') return pick('ชำระบางส่วน', 'ຊຳລະບາງສ່ວນ', 'Partial');
      if (s === 'PAID') return pick('ชำระครบแล้ว', 'ຊຳລະຄົບແລ້ວ', 'Paid');
      return pick('ยกเลิก', 'ຍົກເລີກ', 'Voided');
    },
    [pick]
  );

  const openNewCustomerModal = () => {
    setEditingCustomerId(undefined);
    setCustCode('');
    setCustName('');
    setCustContactPerson('');
    setCustTier(activeUser.role === 'CASHIER' ? 'RETAIL' : 'CONTRACTOR');
    setCustTaxId('');
    setCustBranch('00000');
    setCustPhone('');
    setCustBillingAddr('');
    setCustSiteAddr('');
    setCustCreditEnabled(activeUser.role !== 'CASHIER');
    setCustCreditLimitStr(
      activeUser.role === 'CASHIER' ? '0' : currencyCode === 'LAK' ? '50000000' : '100000'
    );
    setCustCreditDaysStr('30');
    setCustNotes('');
    setCustOverridePin('');
    setCustomerModalOpen(true);
  };

  const openEditCustomerModal = (c: CustomerDto) => {
    setEditingCustomerId(c.id);
    setCustCode(c.customerCode);
    setCustName(c.name);
    setCustContactPerson(c.contactPerson);
    setCustTier(c.priceTier);
    setCustTaxId(c.taxId);
    setCustBranch(c.branchCode || '00000');
    setCustPhone(c.phone);
    setCustBillingAddr(c.billingAddress);
    setCustSiteAddr(c.defaultSiteAddress);
    setCustCreditEnabled(c.creditEnabled);
    setCustCreditLimitStr(formatMinorAmountForInput(c.creditLimitSatang, currencyCode));
    setCustCreditDaysStr(String(c.paymentTermDays));
    setCustNotes(c.notes);
    setCustOverridePin('');
    setCustomerModalOpen(true);
  };

  const handleSaveCustomer = async () => {
    if (!custName.trim()) {
      onNotify(pick('กรุณากรอกชื่อลูกค้า / ผู้รับเหมา', 'ກະລຸນາປ້ອນຊື່ລູກຄ້າ / ຜູ້ຮັບເໝົາ', 'Customer name is required'), 'warn');
      return;
    }
    setLoading(true);
    try {
      let overrideToken: string | undefined;
      if (activeUser.role === 'CASHIER' && custOverridePin.trim()) {
        const verified = await posTransport.verifyManagerOverridePin(
          custOverridePin.trim(),
          'CUSTOMER_CREDIT_OVERRIDE'
        );
        overrideToken = verified.overrideToken;
      }
      const res = await posTransport.upsertCustomer({
        ...(editingCustomerId ? { id: editingCustomerId } : {}),
        ...(custCode.trim() ? { customerCode: custCode.trim() } : {}),
        name: custName.trim(),
        contactPerson: custContactPerson.trim(),
        priceTier: custTier,
        taxId: custTaxId.trim(),
        branchCode: custBranch.trim() || '00000',
        phone: custPhone.trim(),
        billingAddress: custBillingAddr.trim(),
        defaultSiteAddress: custSiteAddr.trim(),
        creditEnabled: custCreditEnabled,
        creditLimitSatang: tryParseNonNegativeMoneyToMinor(custCreditLimitStr, currencyCode),
        paymentTermDays: parsePositiveInt(custCreditDaysStr, 30),
        notes: custNotes.trim(),
        overrideToken,
      });
      setCustomers(res.customers);
      setSelectedCustomerId(res.customer.id);
      setCustomerModalOpen(false);
      onNotify(
        pick(
          `บันทึกข้อมูลลูกค้า "${res.customer.name}" เรียบร้อยแล้ว`,
          `ບັນທຶກຂໍ້ມູນລູກຄ້າ "${res.customer.name}" ສຳເລັດແລ້ວ`,
          `Saved customer "${res.customer.name}"`
        ),
        'success'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleAddProject = async () => {
    if (!selectedCustomerId || !projName.trim()) {
      onNotify(
        pick('กรุณาเลือกลูกค้าและกรอกชื่อโครงการหน้างาน', 'ກະລຸນາເລືອກລູກຄ້າ ແລະ ປ້ອນຊື່ໂຄງການ', 'Select customer and enter project name'),
        'warn'
      );
      return;
    }
    setLoading(true);
    try {
      await posTransport.upsertCustomerProject({
        customerId: selectedCustomerId,
        ...(projCode.trim() ? { projectCode: projCode.trim() } : {}),
        projectName: projName.trim(),
        siteAddress: projAddress.trim(),
        siteContactName: projContactName.trim(),
        siteContactPhone: projContactPhone.trim(),
      });
      setProjCode('');
      setProjName('');
      setProjAddress('');
      setProjContactName('');
      setProjContactPhone('');
      await loadData();
      onNotify(
        pick('เพิ่มโครงการหน้างานเรียบร้อยแล้ว', 'ເພີ່ມໂຄງການໜ້າງານສຳເລັດແລ້ວ', 'Project site added'),
        'success'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setLoading(false);
    }
  };

  const toggleInvoiceSelection = (inv: ArInvoiceDto) => {
    if (inv.status === 'PAID' || inv.status === 'VOIDED') return;
    setSelectedInvoiceIds((prev) => {
      if (prev.includes(inv.id)) {
        return prev.filter((id) => id !== inv.id);
      }
      // Enforce single-customer batch payment
      if (prev.length > 0) {
        const firstInv = invoices.find((i) => i.id === prev[0]);
        if (firstInv && firstInv.customerId !== inv.customerId) {
          onNotify(
            pick(
              'กรุณาเลือกใบแจ้งหนี้ของลูกค้ารายเดียวกันในใบรับชำระเดียวกัน',
              'ກະລຸນາເລືອກໃບແຈ້ງໜີ້ຂອງລູກຄ້າຄົນດຽວກັນ',
              'Select invoices belonging to the same customer for one receipt'
            ),
            'warn'
          );
          return prev;
        }
      }
      return [...prev, inv.id];
    });
  };

  const openMultiInvoicePaymentModal = () => {
    const selected = invoices.filter((i) => selectedInvoiceIds.includes(i.id));
    if (selected.length === 0) {
      onNotify(
        pick('กรุณาติ๊กเลือกใบแจ้งหนี้ค้างชำระอย่างน้อย 1 ใบ', 'ກະລຸນາເລືອກໃບແຈ້ງໜີ້ຄ້າງຊຳລະຢ່າງໜ້ອຍ 1 ໃບ', 'Select at least one open invoice'),
        'warn'
      );
      return;
    }
    const nextAlloc: Record<string, string> = {};
    let totalBal = 0;
    for (const inv of selected) {
      nextAlloc[inv.id] = formatMinorAmountForInput(inv.balanceSatang, currencyCode);
      totalBal += inv.balanceSatang;
    }
    setAllocMapStr(nextAlloc);
    setPayLegs([
      {
        paymentMethod: 'BANK_TRANSFER',
        amountStr: formatMinorAmountForInput(totalBal, currencyCode),
        ref: '',
      },
    ]);
    setWhtAmountStr('0');
    setWhtCertRef('');
    setSettlementDiscStr('0');
    setPayNotes('');
    setPayOverridePin('');
    setPayModalOpen(true);
  };

  const selectedInvoicesForPayment = useMemo(
    () => invoices.filter((i) => selectedInvoiceIds.includes(i.id)),
    [invoices, selectedInvoiceIds]
  );

  const paymentSummaryMath = useMemo(() => {
    const allocTotal = selectedInvoicesForPayment.reduce(
      (acc, inv) => acc + tryParseNonNegativeMoneyToMinor(allocMapStr[inv.id], currencyCode),
      0
    );
    const legsTotal = payLegs.reduce(
      (acc, l) => acc + tryParseNonNegativeMoneyToMinor(l.amountStr, currencyCode),
      0
    );
    const whtSatang = tryParseNonNegativeMoneyToMinor(whtAmountStr, currencyCode);
    const discSatang = tryParseNonNegativeMoneyToMinor(settlementDiscStr, currencyCode);
    const totalSources = legsTotal + whtSatang + discSatang;
    const preVatAllocatedSatang = selectedInvoicesForPayment.reduce((acc, inv) => {
      const alloc = tryParseNonNegativeMoneyToMinor(allocMapStr[inv.id], currencyCode);
      if (alloc <= 0) return acc;
      if (
        inv.orderTotalSatang &&
        inv.orderTotalSatang > 0 &&
        inv.orderNetBeforeTaxSatang !== undefined
      ) {
        return acc + Math.round((alloc * inv.orderNetBeforeTaxSatang) / inv.orderTotalSatang);
      }
      if (inv.taxMode === 'NONE' || fiscal.vatRateBps <= 0) {
        return acc + alloc;
      }
      return acc + Math.round((alloc * 10_000) / (10_000 + fiscal.vatRateBps));
    }, 0);
    return {
      allocTotal,
      legsTotal,
      whtSatang,
      discSatang,
      totalSources,
      preVatAllocatedSatang,
      delta: totalSources - allocTotal,
    };
  }, [allocMapStr, currencyCode, fiscal.vatRateBps, payLegs, selectedInvoicesForPayment, settlementDiscStr, whtAmountStr]);

  const applyQuickWht3Percent = () => {
    const allocTotal = paymentSummaryMath.allocTotal;
    if (allocTotal <= 0) return;
    const rawWht = Math.round((paymentSummaryMath.preVatAllocatedSatang * 3) / 100);
    const wht = currencyCode === 'LAK' ? Math.round(rawWht / 100) * 100 : rawWht;
    const otherLegsTotal = payLegs
      .slice(1)
      .reduce((acc, l) => acc + tryParseNonNegativeMoneyToMinor(l.amountStr, currencyCode), 0);
    const remainingForFirstLeg = Math.max(
      0,
      allocTotal - wht - paymentSummaryMath.discSatang - otherLegsTotal
    );
    setWhtAmountStr(formatMinorAmountForInput(wht, currencyCode));
    setPayLegs((prev) => {
      const first = prev[0] ?? { paymentMethod: 'BANK_TRANSFER' as const, amountStr: '0', ref: '' };
      return [
        {
          ...first,
          amountStr: formatMinorAmountForInput(remainingForFirstLeg, currencyCode),
        },
        ...prev.slice(1),
      ];
    });
  };

  const handleSubmitArPayment = async () => {
    if (selectedInvoicesForPayment.length === 0) return;
    const customerId = selectedInvoicesForPayment[0]!.customerId;
    if (paymentSummaryMath.delta !== 0) {
      onNotify(
        pick(
          `ยอดเงินรับ + หัก ณ ที่จ่าย + ส่วนลด (${money(paymentSummaryMath.totalSources)}) ต้องเท่ากับยอดจัดสรรตัดหนี้รวม (${money(paymentSummaryMath.allocTotal)})`,
          `ຍອດເງິນຮັບ + WHT + ສ່ວນຫຼຸດ (${money(paymentSummaryMath.totalSources)}) ຕ້ອງເທົ່າກັບຍອດຕັດໜີ້ລວມ (${money(paymentSummaryMath.allocTotal)})`,
          `Payment sources (${money(paymentSummaryMath.totalSources)}) must equal total allocated (${money(paymentSummaryMath.allocTotal)})`
        ),
        'warn'
      );
      return;
    }

    setLoading(true);
    try {
      let overrideToken: string | undefined;
      if (activeUser.role === 'CASHIER' && payOverridePin.trim()) {
        const verified = await posTransport.verifyManagerOverridePin(
          payOverridePin.trim(),
          'AR_PAYMENT'
        );
        overrideToken = verified.overrideToken;
      }
      const legs: ArPaymentLegInput[] = payLegs
        .map((l) => ({
          paymentMethod: l.paymentMethod,
          amountSatang: tryParseNonNegativeMoneyToMinor(l.amountStr, currencyCode),
          ...(l.ref.trim() ? { slipTransRefRaw: l.ref.trim() } : {}),
        }))
        .filter((l) => l.amountSatang > 0);

      const allocations = selectedInvoicesForPayment
        .map((inv) => ({
          arInvoiceId: inv.id,
          allocatedSatang: tryParseNonNegativeMoneyToMinor(allocMapStr[inv.id], currencyCode),
        }))
        .filter((a) => a.allocatedSatang > 0);

      const res = await posTransport.recordArPayment({
        outletId: activeOutletId,
        customerId,
        legs,
        whtDeductedSatang: paymentSummaryMath.whtSatang,
        whtCertificateRef: whtCertRef.trim(),
        settlementDiscountSatang: paymentSummaryMath.discSatang,
        allocations,
        notes: payNotes.trim(),
        overrideToken,
      });
      setPayModalOpen(false);
      setSelectedInvoiceIds([]);
      await Promise.all([loadData(), loadAgingOnly(agingDate), onRefresh()]);
      onNotify(
        pick(
          `ออกใบรับชำระหนี้ ${res.payment.arReceiptNumber} เรียบร้อยแล้ว`,
          `ອອກໃບຮັບຊຳລະໜີ້ ${res.payment.arReceiptNumber} ສຳເລັດແລ້ວ`,
          `Issued AR receipt ${res.payment.arReceiptNumber}`
        ),
        'success'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmReversePayment = async () => {
    if (!reverseTargetPayment || !reverseReason.trim()) {
      onNotify(
        pick('กรุณากรอกเหตุผลในการกลับรายการรับชำระ', 'ກະລຸນາປ້ອນເຫດຜົນການກັບລາຍການ', 'Reversal reason is required'),
        'warn'
      );
      return;
    }
    setLoading(true);
    try {
      let overrideToken: string | undefined;
      if (activeUser.role === 'CASHIER' && reversePin.trim()) {
        const verified = await posTransport.verifyManagerOverridePin(
          reversePin.trim(),
          'AR_PAYMENT_REVERSAL'
        );
        overrideToken = verified.overrideToken;
      }
      const res = await posTransport.reverseArPayment({
        arPaymentId: reverseTargetPayment.id,
        outletId: activeOutletId,
        reason: reverseReason.trim(),
        overrideToken,
      });
      setReverseTargetPayment(null);
      setReverseReason('');
      setReversePin('');
      await Promise.all([loadData(), loadAgingOnly(agingDate), onRefresh()]);
      onNotify(
        pick(
          `บันทึกใบกลับรายการ ${res.reversal.arReceiptNumber} เรียบร้อยแล้ว`,
          `ບັນທຶກໃບກັບລາຍການ ${res.reversal.arReceiptNumber} ສຳເລັດແລ້ວ`,
          `Recorded reversal ${res.reversal.arReceiptNumber}`
        ),
        'success'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleCreateStatement = async () => {
    if (!stmtCustomerId) {
      onNotify(pick('กรุณาเลือกลูกค้าเพื่อออกใบวางบิล', 'ກະລຸນາເລືອກລູກຄ້າ', 'Select a customer'), 'warn');
      return;
    }
    setLoading(true);
    try {
      const res = await posTransport.createArBillingStatement({
        outletId: activeOutletId,
        customerId: stmtCustomerId,
        projectId: stmtProjectId || null,
        ...(stmtDueDate ? { dueDateIso: stmtDueDate } : {}),
        notes: stmtNotes.trim(),
      });
      setStmtNotes('');
      await loadData();
      onNotify(
        pick(
          `สร้างใบวางบิลรวม ${res.statement.statementNumber} เรียบร้อยแล้ว`,
          `ສ້າງໃບວາງບິນລວມ ${res.statement.statementNumber} ສຳເລັດແລ້ວ`,
          `Created billing statement ${res.statement.statementNumber}`
        ),
        'success'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setLoading(false);
    }
  };

  const handlePrintArReceipt = async (payment: ArPaymentDto) => {
    const cust = customers.find((c) => c.id === payment.customerId);
    const opened = await openConstructionA4PrintWindow({
      formKind: 'AR_RCP',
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
      payment,
    });
    if (!opened) {
      onNotify(
        pick('เบราว์เซอร์บล็อกหน้าต่างพิมพ์ กรุณาอนุญาตป๊อปอัป', 'ເບຣົາເຊີບລັອກໜ້າຕ່າງພິມ', 'Popup blocked by browser'),
        'warn'
      );
    }
  };

  const handlePrintStatement = async (stmt: ArBillingStatementDto) => {
    const cust = customers.find((c) => c.id === stmt.customerId);
    const opened = await openConstructionA4PrintWindow({
      formKind: 'BL',
      store: storeA4Info,
      customer: cust
        ? {
            name: cust.name,
            code: cust.customerCode,
            taxId: cust.taxId,
            branchCode: cust.branchCode,
            phone: cust.phone,
            billingAddress: cust.billingAddress,
            projectName: stmt.projectName,
          }
        : undefined,
      statement: stmt,
    });
    if (!opened) {
      onNotify(
        pick('เบราว์เซอร์บล็อกหน้าต่างพิมพ์ กรุณาอนุญาตป๊อปอัป', 'ເບຣົາເຊີບລັອກໜ້າຕ່າງພິມ', 'Popup blocked by browser'),
        'warn'
      );
    }
  };

  const handleExportAgingCsv = () => {
    if (!agingReport || typeof window === 'undefined') return;
    const header = [
      'CustomerCode',
      'CustomerName',
      'Phone',
      'CreditLimit',
      'CurrentNotDue',
      'Days1To30',
      'Days31To60',
      'Days61To90',
      'Over90Days',
      'TotalBalance',
      'OpenInvoices',
    ];
    const fmtCsv = (s: number) => formatMinorAmountForInput(s, currencyCode);
    const lines = [
      header.join(','),
      ...agingReport.rows.map((r) =>
        [
          `"${r.customerCode.replace(/"/g, '""')}"`,
          `"${r.customerName.replace(/"/g, '""')}"`,
          `"${r.phone.replace(/"/g, '""')}"`,
          fmtCsv(r.creditLimitSatang),
          fmtCsv(r.currentNotDueSatang),
          fmtCsv(r.days1To30Satang),
          fmtCsv(r.days31To60Satang),
          fmtCsv(r.days61To90Satang),
          fmtCsv(r.over90DaysSatang),
          fmtCsv(r.totalBalanceSatang),
          r.openInvoicesCount,
        ].join(',')
      ),
    ];
    const blob = new Blob([`\uFEFF${lines.join('\n')}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `AR_Aging_${agingReport.asOfLocalDate}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const totalOpenArSatang = useMemo(
    () =>
      invoices
        .filter((i) => i.status === 'OPEN' || i.status === 'PARTIAL')
        .reduce((acc, i) => acc + i.balanceSatang, 0),
    [invoices]
  );

  const totalOverdueArSatang = useMemo(
    () =>
      invoices
        .filter((i) => (i.status === 'OPEN' || i.status === 'PARTIAL') && i.isOverdue)
        .reduce((acc, i) => acc + i.balanceSatang, 0),
    [invoices]
  );

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-google-display text-xl font-bold text-ink flex items-center gap-2">
            <Building2 className="w-5 h-5 text-primary" />
            <span>
              {pick(
                'ลูกหนี้ผู้รับเหมา · วางบิล & อายุหนี้ (Construction AR)',
                'ລູກໜີ້ຜູ້ຮັບເໝົາ · ວາງບິນ & ອາຍຸໜີ້ (Construction AR)',
                'Contractor AR · Billing & Aging'
              )}
            </span>
          </h1>
          <p className="text-xs text-ink-muted mt-0.5">
            {pick(
              'จัดการทะเบียนผู้รับเหมา โครงการหน้างาน ใบวางบิลรวม (BL) รับชำระหลายบิลพร้อมหัก ณ ที่จ่าย 3% (AR-RCP) และรายงานอายุลูกหนี้',
              'ຈັດການທະບຽນຜູ້ຮັບເໝົາ ໂຄງການໜ້າງານ ໃບວາງບິນລວມ (BL) ຮັບຊຳລະຫຼາຍບິນພ້ອມ WHT 3% (AR-RCP) ແລະ ລາຍງານອາຍຸລູກໜີ້',
              'Manage contractor accounts, multi-site projects, consolidated billing (BL), multi-invoice split + WHT receipts (AR-RCP), and AR aging.'
            )}
          </p>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => void Promise.all([loadData(), loadAgingOnly(agingDate)])}
          className={`inline-flex items-center gap-1.5 rounded-full border border-hairline bg-canvas px-4 py-2 text-xs font-semibold text-ink hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>{pick('รีเฟรชข้อมูล', 'ໂຫຼດຂໍ້ມູນໃໝ່', 'Refresh')}</span>
        </button>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="rube-card-elevated rounded-xl p-4">
          <div className="text-xs text-ink-muted">
            {pick('ลูกค้า / ผู้รับเหมาทั้งหมด', 'ລູກຄ້າ / ຜູ້ຮັບເໝົາທັງໝົດ', 'Registered Accounts')}
          </div>
          <div className="mt-1 font-google-display text-2xl font-bold text-ink">
            {customers.length}{' '}
            <span className="text-xs font-normal text-ink-muted">
              ({projects.length} {pick('โครงการ', 'ໂຄງການ', 'projects')})
            </span>
          </div>
        </div>
        <div className="rube-card-elevated rounded-xl p-4">
          <div className="text-xs text-ink-muted">
            {pick('ยอดลูกหนี้ค้างชำระรวม (Open AR)', 'ຍອດລູກໜີ້ຄ້າງຊຳລະລວມ (Open AR)', 'Total Open AR Balance')}
          </div>
          <div className="mt-1 font-google-display text-2xl font-bold text-primary">
            {money(totalOpenArSatang)}
          </div>
        </div>
        <div className="rube-card-elevated rounded-xl p-4">
          <div className="text-xs text-ink-muted">
            {pick('ยอดเกินกำหนดชำระ (Overdue)', 'ຍອດເກີນກຳນົດຊຳລະ (Overdue)', 'Overdue Balance')}
          </div>
          <div
            className={`mt-1 font-google-display text-2xl font-bold ${
              totalOverdueArSatang > 0 ? 'text-danger' : 'text-emerald-600'
            }`}
          >
            {money(totalOverdueArSatang)}
          </div>
        </div>
      </div>

      {/* Sub-tabs */}
      <div
        role="tablist"
        aria-label={pick('หมวดงานลูกหนี้ผู้รับเหมา', 'ໝວດງານລູກໜີ້ຜູ້ຮັບເໝົາ', 'Construction AR sections')}
        onKeyDown={(e) => handleTabListKeyDown(e, AR_SUB_TABS, subTab, setSubTab, 'construction-ar')}
        className="flex items-center gap-1 overflow-x-auto border-b border-hairline pb-1"
      >
        {(
          [
            ['CUSTOMERS', Users, pick('ลูกค้า & โครงการ', 'ລູກຄ້າ & ໂຄງການ', 'Customers & Sites')],
            ['INVOICES_PAYMENTS', Wallet, pick('ใบแจ้งหนี้ & รับชำระ AR', 'ໃບແຈ້ງໜີ້ & ຮັບຊຳລະ AR', 'Invoices & AR Receipts')],
            ['STATEMENTS', FileText, pick('ใบวางบิลรวม (BL)', 'ໃບວາງບິນລວມ (BL)', 'Billing Statements (BL)')],
            ['AGING', FileSpreadsheet, pick('รายงานอายุลูกหนี้', 'ລາຍງານອາຍຸລູກໜີ້', 'AR Aging Report')],
          ] as const
        ).map(([id, Icon, label]) => {
          const selected = subTab === id;
          return (
            <button
              key={id}
              id={`construction-ar-tab-${id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`construction-ar-panel-${id}`}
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

      {/* TAB 1: CUSTOMERS & MULTI-SITE PROJECTS */}
      {subTab === 'CUSTOMERS' && (
        <div
          role="tabpanel"
          id="construction-ar-panel-CUSTOMERS"
          aria-labelledby="construction-ar-tab-CUSTOMERS"
          className="grid grid-cols-1 lg:grid-cols-12 gap-4"
        >
          <div className="lg:col-span-7 rube-card-elevated rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-4 h-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={customerSearch}
                  onChange={(e) => setCustomerSearch(e.target.value)}
                  placeholder={pick(
                    'ค้นหาชื่อผู้รับเหมา, รหัส, เบอร์โทร, เลขผู้เสียภาษี...',
                    'ຄົ້ນຫາຊື່ຜູ້ຮັບເໝົາ, ລະຫັດ, ເບີໂທ...',
                    'Search contractor, code, phone, tax ID...'
                  )}
                  className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 pl-9 pr-3 text-xs text-ink ${UI_INTERACTION.focusControl}`}
                />
              </div>
              <button
                type="button"
                onClick={openNewCustomerModal}
                className={`inline-flex items-center gap-1.5 rounded-full bg-primary px-4 py-2 text-xs font-semibold text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{pick('เพิ่มลูกค้า / ช่าง', 'ເພີ່ມລູກຄ້າ / ຊ່າງ', 'New Customer')}</span>
              </button>
            </div>

            <div
              tabIndex={0}
              role="region"
              aria-label={pick('รายชื่อลูกค้าและผู้รับเหมา', 'ລາຍຊື່ລູກຄ້າ ແລະ ຜູ້ຮັບເໝົາ', 'Customer directory')}
              className="overflow-auto max-h-[460px] rounded-lg border border-hairline"
            >
              <table className="w-full text-xs text-left border-collapse">
                <thead className="sticky top-0 bg-surface-1 text-ink-muted border-b border-hairline">
                  <tr>
                    <th className="px-3 py-2">{pick('รหัส / ชื่อ', 'ລະຫັດ / ຊື່', 'Code / Name')}</th>
                    <th className="px-3 py-2">{pick('เรทราคา', 'ລະດັບລາຄາ', 'Tier')}</th>
                    <th className="px-3 py-2 text-right">{pick('วงเงินเครดิต', 'ວົງເງິນເຄຣດິດ', 'Credit Limit')}</th>
                    <th className="px-3 py-2 text-right">{pick('จัดการ', 'ຈັດການ', 'Action')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline/70">
                  {filteredCustomers.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-3 py-8 text-center text-ink-muted">
                        {pick('ยังไม่มีทะเบียนลูกค้าผู้รับเหมา', 'ຍັງບໍ່ມີທະບຽນລູກຄ້າຜູ້ຮັບເໝົາ', 'No customers registered yet')}
                      </td>
                    </tr>
                  ) : (
                    filteredCustomers.map((c) => {
                      const active = c.id === selectedCustomerId;
                      return (
                        <tr
                          key={c.id}
                          tabIndex={0}
                          aria-selected={active}
                          onClick={() => setSelectedCustomerId(c.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setSelectedCustomerId(c.id);
                            }
                          }}
                          className={`cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-primary ${
                            active ? 'bg-primary/10' : 'hover:bg-surface-1/80'
                          }`}
                        >
                          <td className="px-3 py-2.5">
                            <div className="font-semibold text-ink">{c.name}</div>
                            <div className="text-[11px] text-ink-muted font-mono">
                              {c.customerCode} {c.phone ? `· ${c.phone}` : ''}
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <span className="inline-flex rounded-full bg-surface-2 px-2 py-0.5 text-[11px] font-semibold text-ink">
                              {c.priceTier}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono">
                            {c.creditEnabled ? (
                              <div>
                                <div className="font-semibold text-ink">{money(c.creditLimitSatang)}</div>
                                <div className="text-[10px] text-ink-muted">
                                  {c.paymentTermDays} {pick('วัน', 'ວັນ', 'days')}
                                </div>
                              </div>
                            ) : (
                              <span className="text-ink-muted">{pick('เงินสดเท่านั้น', 'ເງິນສົດເທົ່ານັ້ນ', 'Cash Only')}</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openEditCustomerModal(c);
                              }}
                              className="text-primary font-semibold hover:underline"
                            >
                              {pick('แก้ไข', 'ແກ້ໄຂ', 'Edit')}
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Selected Customer Detail & Multi-Site Projects */}
          <div className="lg:col-span-5 rube-card-elevated rounded-xl p-4 space-y-4">
            <h2 className="font-google-display text-sm font-bold text-ink flex items-center gap-2">
              <FolderKanban className="w-4 h-4 text-primary" />
              <span>{pick('โครงการหน้างาน & สถานะเครดิต', 'ໂຄງການໜ້າງານ & ສະຖານະເຄຣດິດ', 'Site Projects & Credit Status')}</span>
            </h2>

            {!selectedCustomer ? (
              <div className="rounded-lg border border-dashed border-hairline p-6 text-center text-xs text-ink-muted">
                {pick(
                  'คลิกเลือกลูกค้าจากตารางด้านซ้าย เพื่อดูวงเงินเครดิตและเพิ่มโครงการหน้างาน (SITE-01, SITE-02...)',
                  'ຄລິກເລືອກລູກຄ້າຈາກຕາຕະລາງດ້ານຊ້າຍ ເພື່ອເບິ່ງວົງເງິນເຄຣດິດ ແລະ ເພີ່ມໂຄງການໜ້າງານ',
                  'Select a customer on the left to inspect credit status and manage site projects.'
                )}
              </div>
            ) : (
              <>
                <div className="rounded-lg border border-hairline bg-surface-1 p-3 space-y-1.5 text-xs">
                  <div className="font-bold text-ink text-sm">{selectedCustomer.name}</div>
                  {selectedCustomer.taxId && (
                    <div className="text-ink-muted">
                      {pick('เลขผู้เสียภาษี', 'ເລກຜູ້ເສຍອາກອນ', 'Tax ID')}:{' '}
                      <span className="font-mono text-ink">{selectedCustomer.taxId}</span> ({selectedCustomer.branchCode})
                    </div>
                  )}
                  {selectedSummary && (
                    <div className="grid grid-cols-2 gap-2 pt-2 border-t border-hairline/70">
                      <div>
                        <div className="text-[11px] text-ink-muted">
                          {pick('ยอดหนี้คงค้าง', 'ຍອດໜີ້ຄົງຄ້າງ', 'Outstanding')}
                        </div>
                        <div className="font-mono font-bold text-ink">
                          {money(selectedSummary.totalUnpaidBalanceSatang)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-ink-muted">
                          {pick('วงเงินคงเหลือ', 'ວົງເງິນຄົງເຫຼືອ', 'Available Credit')}
                        </div>
                        <div
                          className={`font-mono font-bold ${
                            selectedSummary.availableCreditSatang <= 0 && selectedCustomer.creditEnabled
                              ? 'text-danger'
                              : 'text-emerald-600'
                          }`}
                        >
                          {money(selectedSummary.availableCreditSatang)}
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* Projects list */}
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-ink">
                    {pick('โครงการหน้างานที่ผูกไว้', 'ໂຄງການໜ້າງານທີ່ຜູກໄວ້', 'Linked Site Projects')} ({selectedCustomerProjects.length})
                  </div>
                  {selectedCustomerProjects.length === 0 ? (
                    <div className="text-xs text-ink-muted italic">
                      {pick('ยังไม่มีโครงการหน้างาน', 'ຍັງບໍ່ມີໂຄງການໜ້າງານ', 'No site projects yet')}
                    </div>
                  ) : (
                    <ul className="space-y-1.5 max-h-40 overflow-auto">
                      {selectedCustomerProjects.map((p) => (
                        <li key={p.id} className="rounded-lg border border-hairline bg-canvas p-2.5 text-xs">
                          <div className="font-semibold text-ink">
                            <span className="font-mono text-primary">{p.projectCode}</span> — {p.projectName}
                          </div>
                          {p.siteAddress && <div className="text-[11px] text-ink-muted mt-0.5">{p.siteAddress}</div>}
                          {(p.siteContactName || p.siteContactPhone) && (
                            <div className="text-[11px] text-ink-muted">
                              {p.siteContactName} {p.siteContactPhone}
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {/* Quick Add Project form */}
                <div className="rounded-lg border border-hairline p-3 space-y-2">
                  <div className="text-xs font-semibold text-ink">
                    {pick('เพิ่มโครงการ / หน้างานใหม่', 'ເພີ່ມໂຄງການ / ໜ້າງານໃໝ່', 'Add Site Project')}
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <input
                      type="text"
                      value={projCode}
                      onChange={(e) => setProjCode(e.target.value)}
                      placeholder={pick('รหัส (เช่น SITE-01)', 'ລະຫັດ (SITE-01)', 'Code (SITE-01)')}
                      className={`h-8 rounded-lg border border-hairline bg-surface-1 px-2.5 text-xs ${UI_INTERACTION.focusControl}`}
                    />
                    <input
                      type="text"
                      value={projName}
                      onChange={(e) => setProjName(e.target.value)}
                      placeholder={pick('ชื่อโครงการ / หมู่บ้าน', 'ຊື່ໂຄງການ', 'Project name')}
                      className={`col-span-2 h-8 rounded-lg border border-hairline bg-surface-1 px-2.5 text-xs ${UI_INTERACTION.focusControl}`}
                    />
                  </div>
                  <input
                    type="text"
                    value={projAddress}
                    onChange={(e) => setProjAddress(e.target.value)}
                    placeholder={pick('ที่อยู่จัดส่งหน้างาน', 'ທີ່ຢູ່ຈັດສົ່ງໜ້າງານ', 'Site delivery address')}
                    className={`w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2.5 text-xs ${UI_INTERACTION.focusControl}`}
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={projContactName}
                      onChange={(e) => setProjContactName(e.target.value)}
                      placeholder={pick('ชื่อโฟร์แมน / ผู้รับของ', 'ຊື່ໂຟແມນ / ຜູ້ຮັບເຄື່ອງ', 'Site contact')}
                      className={`h-8 rounded-lg border border-hairline bg-surface-1 px-2.5 text-xs ${UI_INTERACTION.focusControl}`}
                    />
                    <input
                      type="text"
                      value={projContactPhone}
                      onChange={(e) => setProjContactPhone(e.target.value)}
                      placeholder={pick('เบอร์โทรหน้างาน', 'ເບີໂທໜ້າງານ', 'Site phone')}
                      className={`h-8 rounded-lg border border-hairline bg-surface-1 px-2.5 text-xs ${UI_INTERACTION.focusControl}`}
                    />
                  </div>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void handleAddProject()}
                    className={`w-full h-8 rounded-lg bg-primary text-xs font-semibold text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                  >
                    {pick('บันทึกโครงการหน้างาน', 'ບັນທຶກໂຄງການໜ້າງານ', 'Save Site Project')}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: AR INVOICES & MULTI-INVOICE RECEIPTS */}
      {subTab === 'INVOICES_PAYMENTS' && (
        <div
          role="tabpanel"
          id="construction-ar-panel-INVOICES_PAYMENTS"
          aria-labelledby="construction-ar-tab-INVOICES_PAYMENTS"
          className="space-y-4"
        >
          <div className="rube-card-elevated rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-ink-muted absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                  <input
                    type="search"
                    aria-label={pick('ค้นหาใบแจ้งหนี้ AR', 'ຄົ້ນຫາໃບແຈ້ງໜີ້ AR', 'Search AR invoices')}
                    value={invoiceSearch}
                    onChange={(e) => setInvoiceSearch(e.target.value)}
                    placeholder={pick('ค้นหาเลข AR / บิล / ลูกค้า...', 'ຄົ້ນຫາ AR / ບິນ...', 'Search AR / receipt...')}
                    className={`h-9 w-48 rounded-lg border border-hairline bg-surface-1 pl-8 pr-2.5 text-xs ${UI_INTERACTION.focusControl}`}
                  />
                </div>
                <select
                  aria-label={pick('กรองตามลูกค้า', 'ກັ່ນຕອງຕາມລູກຄ້າ', 'Filter by customer')}
                  value={invoiceCustomerFilter}
                  onChange={(e) => {
                    setInvoiceCustomerFilter(e.target.value);
                    setSelectedInvoiceIds([]);
                  }}
                  className={`h-9 rounded-lg border border-hairline bg-surface-1 px-3 text-xs text-ink ${UI_INTERACTION.focusSelect}`}
                >
                  <option value="">{pick('ทุกรายชื่อลูกค้า', 'ລູກຄ້າທັງໝົດ', 'All Customers')}</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.customerCode} — {c.name}
                    </option>
                  ))}
                </select>
                <label className="inline-flex items-center gap-1.5 text-xs text-ink cursor-pointer">
                  <input
                    type="checkbox"
                    checked={openInvoicesOnly}
                    onChange={(e) => setOpenInvoicesOnly(e.target.checked)}
                  />
                  <span>{pick('แสดงเฉพาะยอดค้างชำระ', 'ສະແດງສະເພາະຍອດຄ້າງຊຳລະ', 'Open balances only')}</span>
                </label>
              </div>
              <button
                type="button"
                disabled={selectedInvoiceIds.length === 0}
                onClick={openMultiInvoicePaymentModal}
                className={`inline-flex items-center gap-1.5 rounded-full bg-primary px-4 py-2 text-xs font-semibold text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
              >
                <CreditCard className="w-3.5 h-3.5" />
                <span>
                  {pick(
                    `รับชำระหนี้ที่เลือก (${selectedInvoiceIds.length} บิล)`,
                    `ຮັບຊຳລະໜີ້ທີ່ເລືອກ (${selectedInvoiceIds.length} ບິນ)`,
                    `Collect Payment (${selectedInvoiceIds.length} selected)`
                  )}
                </span>
              </button>
            </div>

            <div
              tabIndex={0}
              role="region"
              aria-label={pick('รายการใบแจ้งหนี้ลูกหนี้ AR', 'ລາຍການໃບແຈ້ງໜີ້ລູກໜີ້ AR', 'AR Invoices Table')}
              className="overflow-auto max-h-[340px] rounded-lg border border-hairline"
            >
              <table className="w-full text-xs text-left border-collapse">
                <thead className="sticky top-0 bg-surface-1 text-ink-muted border-b border-hairline">
                  <tr>
                    <th className="px-3 py-2 w-10"></th>
                    <th className="px-3 py-2">{pick('เลขที่ AR / บิลขาย', 'ເລກທີ AR / ບິນຂາຍ', 'AR Invoice / Receipt')}</th>
                    <th className="px-3 py-2">{pick('ลูกค้า / โครงการ', 'ລູກຄ້າ / ໂຄງການ', 'Customer / Site')}</th>
                    <th className="px-3 py-2">{pick('ครบกำหนด', 'ຄົບກຳນົດ', 'Due Date')}</th>
                    <th className="px-3 py-2 text-right">{pick('ยอดตั้งหนี้', 'ຍອດຕັ້ງໜີ້', 'Billed')}</th>
                    <th className="px-3 py-2 text-right">{pick('ยอดคงค้าง', 'ຍອດຄົງຄ້າງ', 'Balance')}</th>
                    <th className="px-3 py-2 text-center">{pick('สถานะ', 'ສະຖານະ', 'Status')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline/70">
                  {filteredInvoices.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-3 py-8 text-center text-ink-muted">
                        {pick('ไม่พบรายการใบแจ้งหนี้ลูกหนี้', 'ບໍ່ພົບລາຍການໃບແຈ້ງໜີ້ລູກໜີ້', 'No AR invoices found')}
                      </td>
                    </tr>
                  ) : (
                    filteredInvoices.map((inv) => {
                      const checked = selectedInvoiceIds.includes(inv.id);
                      const selectable = inv.status === 'OPEN' || inv.status === 'PARTIAL';
                      return (
                        <tr key={inv.id} className={checked ? 'bg-primary/10' : 'hover:bg-surface-1/60'}>
                          <td className="px-3 py-2 text-center">
                            <input
                              type="checkbox"
                              disabled={!selectable}
                              checked={checked}
                              onChange={() => toggleInvoiceSelection(inv)}
                            />
                          </td>
                          <td className="px-3 py-2 font-mono">
                            <div className="font-semibold text-ink">{inv.invoiceNumber}</div>
                            <div className="text-[11px] text-ink-muted">{inv.receiptNumber}</div>
                          </td>
                          <td className="px-3 py-2">
                            <div className="font-semibold text-ink">{inv.customerName}</div>
                            {inv.projectName && (
                              <div className="text-[11px] text-ink-muted">{inv.projectName}</div>
                            )}
                          </td>
                          <td className="px-3 py-2 font-mono">
                            <div>{inv.dueDateIso}</div>
                            {inv.isOverdue && inv.balanceSatang > 0 && (
                              <div className="text-[10px] font-semibold text-danger">
                                {pick(`เกินกำหนด ${inv.daysPastDue} วัน`, `ເກີນກຳນົດ ${inv.daysPastDue} ວັນ`, `${inv.daysPastDue}d overdue`)}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right font-mono">{money(inv.billedSatang)}</td>
                          <td className="px-3 py-2 text-right font-mono font-bold text-ink">
                            {money(inv.balanceSatang)}
                          </td>
                          <td className="px-3 py-2 text-center">
                            <span
                              className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                inv.status === 'PAID'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : inv.isOverdue
                                    ? 'bg-red-100 text-red-800'
                                    : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              {formatInvoiceStatus(inv.status)}
                            </span>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* AR Payments History */}
          <div className="rube-card-elevated rounded-xl p-4 space-y-3">
            <h2 className="font-google-display text-sm font-bold text-ink">
              {pick('ประวัติใบเสร็จรับชำระหนี้ (AR-RCP)', 'ປະຫວັດໃບເສັດຮັບຊຳລະໜີ້ (AR-RCP)', 'AR Payment Receipts (AR-RCP)')}
            </h2>
            <div className="overflow-auto max-h-[280px] rounded-lg border border-hairline">
              <table className="w-full text-xs text-left border-collapse">
                <thead className="sticky top-0 bg-surface-1 text-ink-muted border-b border-hairline">
                  <tr>
                    <th className="px-3 py-2">{pick('เลขที่ใบรับชำระ', 'ເລກທີໃບຮັບຊຳລະ', 'Receipt No.')}</th>
                    <th className="px-3 py-2">{pick('ลูกค้า', 'ລູກຄ້າ', 'Customer')}</th>
                    <th className="px-3 py-2 text-right">{pick('รับเงินจริง', 'ຮັບເງິນຈິງ', 'Cash/Bank')}</th>
                    <th className="px-3 py-2 text-right">{pick('หัก ณ ที่จ่าย', 'WHT', 'WHT')}</th>
                    <th className="px-3 py-2 text-right">{pick('ยอดตัดหนี้รวม', 'ຍອດຕັດໜີ້ລວມ', 'Total Settled')}</th>
                    <th className="px-3 py-2 text-right">{pick('ดำเนินการ', 'ດຳເນີນການ', 'Actions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline/70">
                  {payments.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-3 py-6 text-center text-ink-muted">
                        {pick('ยังไม่มีประวัติรับชำระหนี้ AR', 'ຍັງບໍ່ມີປະຫວັດຮັບຊຳລະໜີ້ AR', 'No AR payment receipts yet')}
                      </td>
                    </tr>
                  ) : (
                    payments.map((p) => (
                      <tr key={p.id} className={p.entryKind === 'REVERSAL' ? 'bg-red-50/50' : ''}>
                        <td className="px-3 py-2 font-mono">
                          <div className="font-semibold text-ink">{p.arReceiptNumber}</div>
                          <div className="text-[10px] text-ink-muted">
                            {p.entryKind} {p.isReversed ? '· REVERSED' : ''}
                          </div>
                        </td>
                        <td className="px-3 py-2">{p.customerName}</td>
                        <td className="px-3 py-2 text-right font-mono">{money(p.cashOrBankReceivedSatang)}</td>
                        <td className="px-3 py-2 text-right font-mono">{money(p.whtDeductedSatang)}</td>
                        <td className="px-3 py-2 text-right font-mono font-bold">{money(p.totalSettledSatang)}</td>
                        <td className="px-3 py-2 text-right">
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void handlePrintArReceipt(p)}
                              className="inline-flex items-center gap-1 text-primary font-semibold hover:underline"
                            >
                              <Printer className="w-3.5 h-3.5" />
                              <span>A4</span>
                            </button>
                            {p.entryKind === 'ORIGINAL' && !p.isReversed && (
                              <button
                                type="button"
                                onClick={() => {
                                  setReverseTargetPayment(p);
                                  setReverseReason('');
                                  setReversePin('');
                                }}
                                className="inline-flex items-center gap-1 text-danger font-semibold hover:underline"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                                <span>{pick('กลับรายการ', 'ກັບລາຍການ', 'Reverse')}</span>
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
        </div>
      )}

      {/* TAB 3: BILLING STATEMENTS (BL) */}
      {subTab === 'STATEMENTS' && (
        <div
          role="tabpanel"
          id="construction-ar-panel-STATEMENTS"
          aria-labelledby="construction-ar-tab-STATEMENTS"
          className="grid grid-cols-1 lg:grid-cols-12 gap-4"
        >
          <div className="lg:col-span-4 rube-card-elevated rounded-xl p-4 space-y-3">
            <h2 className="font-google-display text-sm font-bold text-ink">
              {pick('ออกใบวางบิลรวมใหม่ (BL)', 'ອອກໃບວາງບິນລວມໃໝ່ (BL)', 'Create Billing Statement (BL)')}
            </h2>
            <div className="space-y-2.5 text-xs">
              <div>
                <label className="block font-semibold text-ink mb-1">
                  {pick('เลือกลูกค้า / ผู้รับเหมา', 'ເລືອກລູກຄ້າ / ຜູ້ຮັບເໝົາ', 'Customer')}
                </label>
                <select
                  value={stmtCustomerId}
                  onChange={(e) => {
                    setStmtCustomerId(e.target.value);
                    setStmtProjectId('');
                  }}
                  className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-2.5 ${UI_INTERACTION.focusSelect}`}
                >
                  <option value="">{pick('-- เลือกลูกค้า --', '-- ເລືອກລູກຄ້າ --', '-- Select Customer --')}</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.customerCode} — {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-ink mb-1">
                  {pick('แยกเฉพาะโครงการหน้างาน (ถ้ามี)', 'ແຍກສະເພາະໂຄງການ (ຖ້າມີ)', 'Filter by Project Site (optional)')}
                </label>
                <select
                  value={stmtProjectId}
                  onChange={(e) => setStmtProjectId(e.target.value)}
                  className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-2.5 ${UI_INTERACTION.focusSelect}`}
                >
                  <option value="">{pick('รวมทุกโครงการของลูกค้ารายนี้', 'ລວມທຸກໂຄງການຂອງລູກຄ້ານີ້', 'All sites for this customer')}</option>
                  {projects
                    .filter((p) => p.customerId === stmtCustomerId)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.projectCode} — {p.projectName}
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-ink mb-1">
                  {pick('วันครบกำหนดนัดชำระ', 'ວັນຄົບກຳນົດນັດຊຳລະ', 'Payment Due Date')}
                </label>
                <input
                  type="date"
                  value={stmtDueDate}
                  onChange={(e) => setStmtDueDate(e.target.value)}
                  className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-2.5 ${UI_INTERACTION.focusControl}`}
                />
              </div>
              <div>
                <label className="block font-semibold text-ink mb-1">{pick('หมายเหตุ', 'ໝາຍເຫດ', 'Notes')}</label>
                <textarea
                  rows={2}
                  value={stmtNotes}
                  onChange={(e) => setStmtNotes(e.target.value)}
                  className={`w-full rounded-lg border border-hairline bg-surface-1 p-2 text-xs ${UI_INTERACTION.focusControl}`}
                />
              </div>
              <button
                type="button"
                disabled={loading || !stmtCustomerId}
                onClick={() => setConfirmStatementOpen(true)}
                className={`w-full h-9 rounded-full bg-primary text-xs font-semibold text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
              >
                {pick('สร้างใบวางบิลรวม (BL)', 'ສ້າງໃບວາງບິນລວມ (BL)', 'Generate Billing Statement')}
              </button>
            </div>
          </div>

          <div className="lg:col-span-8 rube-card-elevated rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-google-display text-sm font-bold text-ink">
                {pick('รายการใบวางบิลที่ออกแล้ว', 'ລາຍການໃບວາງບິນທີ່ອອກແລ້ວ', 'Issued Billing Statements')}
              </h2>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-ink-muted absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                <input
                  type="search"
                  aria-label={pick('ค้นหาใบวางบิล', 'ຄົ້ນຫາໃບວາງບິນ', 'Search billing statements')}
                  value={stmtSearch}
                  onChange={(e) => setStmtSearch(e.target.value)}
                  placeholder={pick('ค้นหา BL / ลูกค้า...', 'ຄົ້ນຫາ BL / ລູກຄ້າ...', 'Search BL / customer...')}
                  className={`h-8 w-48 rounded-lg border border-hairline bg-surface-1 pl-8 pr-2.5 text-xs ${UI_INTERACTION.focusControl}`}
                />
              </div>
            </div>
            <div className="overflow-auto max-h-[420px] rounded-lg border border-hairline">
              <table className="w-full text-xs text-left border-collapse">
                <thead className="sticky top-0 bg-surface-1 text-ink-muted border-b border-hairline">
                  <tr>
                    <th className="px-3 py-2">{pick('เลขที่ใบวางบิล', 'ເລກທີໃບວາງບິນ', 'Statement No.')}</th>
                    <th className="px-3 py-2">{pick('ลูกค้า / โครงการ', 'ລູກຄ້າ / ໂຄງການ', 'Customer / Project')}</th>
                    <th className="px-3 py-2">{pick('ครบกำหนด', 'ຄົບກຳນົດ', 'Due Date')}</th>
                    <th className="px-3 py-2 text-right">{pick('ยอดวางบิลรวม', 'ຍອດວາງບິນລວມ', 'Total Due')}</th>
                    <th className="px-3 py-2 text-right">{pick('พิมพ์ A4', 'ພິມ A4', 'Print A4')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline/70">
                  {filteredStatements.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-3 py-8 text-center text-ink-muted">
                        {pick('ไม่พบใบวางบิลรวม', 'ບໍ່ພົບໃບວາງບິນລວມ', 'No billing statements found')}
                      </td>
                    </tr>
                  ) : (
                    filteredStatements.map((st) => (
                      <tr key={st.id}>
                        <td className="px-3 py-2 font-mono font-semibold text-ink">
                          {st.statementNumber}
                          <div className="text-[10px] font-normal text-ink-muted">
                            {st.items.length} {pick('บิล', 'ບິນ', 'invoices')}
                          </div>
                        </td>
                        <td className="px-3 py-2">
                          <div className="font-semibold text-ink">{st.customerName}</div>
                          {st.projectName && <div className="text-[11px] text-ink-muted">{st.projectName}</div>}
                        </td>
                        <td className="px-3 py-2 font-mono">{st.dueDateIso}</td>
                        <td className="px-3 py-2 text-right font-mono font-bold">{money(st.totalBalanceSatang)}</td>
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            onClick={() => void handlePrintStatement(st)}
                            className="inline-flex items-center gap-1 rounded-full border border-hairline px-3 py-1 text-primary font-semibold hover:bg-surface-1"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            <span>A4 (BL)</span>
                          </button>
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

      {/* TAB 4: AR AGING REPORT */}
      {subTab === 'AGING' && (
        <div
          role="tabpanel"
          id="construction-ar-panel-AGING"
          aria-labelledby="construction-ar-tab-AGING"
          className="rube-card-elevated rounded-xl p-4 space-y-4"
        >
          {!canViewAging ? (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-xs text-amber-900">
              {pick(
                'รายงานอายุลูกหนี้สงวนสิทธิ์สำหรับผู้จัดการ (MANAGER) และเจ้าของร้าน (OWNER) เท่านั้น',
                'ລາຍງານອາຍຸລູກໜີ້ສະຫງວນສິດສຳລັບ MANAGER ແລະ OWNER ເທົ່ານັ້ນ',
                'AR Aging Report is restricted to MANAGER and OWNER roles.'
              )}
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs">
                  <label className="font-semibold text-ink">
                    {pick('คำนวณ ณ วันที่:', 'ຄຳນວນ ນະ ວັນທີ:', 'As of Date:')}
                  </label>
                  <input
                    type="date"
                    value={agingDate}
                    onChange={(e) => setAgingDate(e.target.value)}
                    className={`h-9 rounded-lg border border-hairline bg-surface-1 px-2.5 ${UI_INTERACTION.focusControl}`}
                  />
                </div>
                <button
                  type="button"
                  disabled={!agingReport}
                  onClick={handleExportAgingCsv}
                  className={`inline-flex items-center gap-1.5 rounded-full border border-hairline bg-canvas px-4 py-2 text-xs font-semibold text-ink hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{pick('ส่งออก CSV', 'ສົ່ງອອກ CSV', 'Export CSV')}</span>
                </button>
              </div>

              {agingReport && (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2 text-xs">
                    {(
                      [
                        [pick('ยังไม่ครบกำหนด', 'ຍັງບໍ່ຄົບກຳນົດ', 'Current'), agingReport.totalCurrentNotDueSatang, 'text-emerald-700'],
                        [pick('1–30 วัน', '1–30 ວັນ', '1–30 Days'), agingReport.totalDays1To30Satang, 'text-amber-700'],
                        [pick('31–60 วัน', '31–60 ວັນ', '31–60 Days'), agingReport.totalDays31To60Satang, 'text-orange-700'],
                        [pick('61–90 วัน', '61–90 ວັນ', '61–90 Days'), agingReport.totalDays61To90Satang, 'text-red-600'],
                        [pick('> 90 วัน', '> 90 ວັນ', '> 90 Days'), agingReport.totalOver90DaysSatang, 'text-red-800'],
                        [pick('รวมทั้งหมด', 'ລວມທັງໝົດ', 'Grand Total'), agingReport.grandTotalBalanceSatang, 'text-primary'],
                      ] as const
                    ).map(([title, amt, cls]) => (
                      <div key={title} className="rounded-lg border border-hairline bg-surface-1 p-2.5">
                        <div className="text-[11px] text-ink-muted">{title}</div>
                        <div className={`font-mono font-bold text-sm mt-0.5 ${cls}`}>{money(amt)}</div>
                      </div>
                    ))}
                  </div>

                  <div
                    tabIndex={0}
                    role="region"
                    aria-label={pick('ตารางอายุลูกหนี้', 'ຕາຕະລາງອາຍຸລູກໜີ້', 'AR Aging Table')}
                    className="overflow-auto max-h-[400px] rounded-lg border border-hairline"
                  >
                    <table className="w-full text-xs text-left border-collapse">
                      <thead className="sticky top-0 bg-surface-1 text-ink-muted border-b border-hairline">
                        <tr>
                          <th className="px-3 py-2">{pick('ลูกค้า / ผู้รับเหมา', 'ລູກຄ້າ / ຜູ້ຮັບເໝົາ', 'Customer')}</th>
                          <th className="px-3 py-2 text-right">{pick('ยังไม่ครบกำหนด', 'ຍັງບໍ່ຄົບກຳນົດ', 'Current')}</th>
                          <th className="px-3 py-2 text-right">1–30</th>
                          <th className="px-3 py-2 text-right">31–60</th>
                          <th className="px-3 py-2 text-right">61–90</th>
                          <th className="px-3 py-2 text-right">&gt; 90</th>
                          <th className="px-3 py-2 text-right">{pick('ยอดรวม', 'ຍອດລວມ', 'Total')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-hairline/70">
                        {agingReport.rows.length === 0 ? (
                          <tr>
                            <td colSpan={7} className="px-3 py-8 text-center text-ink-muted">
                              {pick('ไม่มียอดลูกหนี้ค้างชำระ ณ วันที่เลือก', 'ບໍ່ມີຍອດລູກໜີ້ຄ້າງຊຳລະ', 'No outstanding AR balances as of selected date')}
                            </td>
                          </tr>
                        ) : (
                          agingReport.rows.map((r) => (
                            <tr key={r.customerId}>
                              <td className="px-3 py-2">
                                <div className="font-semibold text-ink">{r.customerName}</div>
                                <div className="text-[10px] font-mono text-ink-muted">
                                  {r.customerCode} · {r.openInvoicesCount} {pick('บิล', 'ບິນ', 'inv')}
                                </div>
                              </td>
                              <td className="px-3 py-2 text-right font-mono">{money(r.currentNotDueSatang)}</td>
                              <td className="px-3 py-2 text-right font-mono">{money(r.days1To30Satang)}</td>
                              <td className="px-3 py-2 text-right font-mono">{money(r.days31To60Satang)}</td>
                              <td className="px-3 py-2 text-right font-mono">{money(r.days61To90Satang)}</td>
                              <td className="px-3 py-2 text-right font-mono text-danger font-semibold">
                                {money(r.over90DaysSatang)}
                              </td>
                              <td className="px-3 py-2 text-right font-mono font-bold text-ink">
                                {money(r.totalBalanceSatang)}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </>
          )}
        </div>
      )}

      {/* CUSTOMER CREATE / EDIT MODAL */}
      <ModalDialog
        open={customerModalOpen}
        canDismiss={!loading}
        onClose={() => setCustomerModalOpen(false)}
        ariaLabel={pick('ข้อมูลลูกค้าผู้รับเหมา', 'ຂໍ້ມູນລູກຄ້າຜູ້ຮັບເໝົາ', 'Customer Form')}
        maxWidthClass="max-w-2xl"
      >
        <div className="shrink-0 border-b border-hairline px-5 py-3.5 flex items-center justify-between gap-2">
          <h1 className="font-google-display text-base font-bold text-ink">
            {editingCustomerId
              ? pick('แก้ไขข้อมูลลูกค้า / ผู้รับเหมา', 'ແກ້ໄຂຂໍ້ມູນລູກຄ້າ / ຜູ້ຮັບເໝົາ', 'Edit Customer / Contractor')
              : pick('เพิ่มลูกค้า / ผู้รับเหมาใหม่', 'ເພີ່ມລູກຄ້າ / ຜູ້ຮັບເໝົາໃໝ່', 'New Customer / Contractor')}
          </h1>
          <button
            type="button"
            disabled={loading}
            aria-label={pick('ปิด', 'ປິດ', 'Close')}
            onClick={() => setCustomerModalOpen(false)}
            className={`flex h-8 w-8 items-center justify-center rounded-full text-ink-muted hover:bg-surface-1 hover:text-ink ${UI_INTERACTION.focusButton}`}
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div>
              <label htmlFor={`${uid}-c-code`} className="block font-semibold mb-1">{pick('รหัสลูกค้า', 'ລະຫັດລູກຄ້າ', 'Customer Code')}</label>
              <input
                id={`${uid}-c-code`}
                type="text"
                value={custCode}
                onChange={(e) => setCustCode(e.target.value)}
                placeholder="CUST-001"
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div>
              <label htmlFor={`${uid}-c-name`} className="block font-semibold mb-1">{pick('ชื่อลูกค้า / บริษัท *', 'ຊື່ລູກຄ້າ / ບໍລິສັດ *', 'Customer / Company Name *')}</label>
              <input
                id={`${uid}-c-name`}
                type="text"
                value={custName}
                onChange={(e) => setCustName(e.target.value)}
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div>
              <label htmlFor={`${uid}-c-contact`} className="block font-semibold mb-1">{pick('ชื่อผู้ติดต่อ / โฟร์แมน', 'ຊື່ຜູ້ຕິດຕໍ່ / ໂຟແມນ', 'Contact Person')}</label>
              <input
                id={`${uid}-c-contact`}
                type="text"
                value={custContactPerson}
                onChange={(e) => setCustContactPerson(e.target.value)}
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div>
              <label htmlFor={`${uid}-c-tier`} className="block font-semibold mb-1">{pick('ระดับราคา (Price Tier)', 'ລະດັບລາຄາ (Price Tier)', 'Price Tier')}</label>
              <select
                id={`${uid}-c-tier`}
                value={custTier}
                onChange={(e) => setCustTier(e.target.value as CustomerPriceTier)}
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 ${UI_INTERACTION.focusSelect}`}
              >
                <option value="RETAIL">{pick('เรทปลีก (RETAIL)', 'ລາຄາປີກ (RETAIL)', 'RETAIL')}</option>
                <option value="CONTRACTOR">{pick('เรทช่าง (CONTRACTOR)', 'ລາຄາຊ່າງ (CONTRACTOR)', 'CONTRACTOR')}</option>
                <option value="WHOLESALE">{pick('เรทส่ง (WHOLESALE)', 'ລາຄາສົ່ງ (WHOLESALE)', 'WHOLESALE')}</option>
              </select>
            </div>
            <div>
              <label htmlFor={`${uid}-c-taxid`} className="block font-semibold mb-1">{pick('เลขประจำตัวผู้เสียภาษี (13 หลัก)', 'ເລກຜູ້ເສຍອາກອນ', 'Tax ID')}</label>
              <input
                id={`${uid}-c-taxid`}
                type="text"
                value={custTaxId}
                onChange={(e) => setCustTaxId(e.target.value)}
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 font-mono ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div>
              <label htmlFor={`${uid}-c-branch`} className="block font-semibold mb-1">{pick('รหัสสาขา (5 หลัก)', 'ລະຫັດສາຂາ', 'Branch Code')}</label>
              <input
                id={`${uid}-c-branch`}
                type="text"
                value={custBranch}
                onChange={(e) => setCustBranch(e.target.value)}
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 font-mono ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div>
              <label htmlFor={`${uid}-c-phone`} className="block font-semibold mb-1">{pick('เบอร์โทรศัพท์', 'ເບີໂທລະສັບ', 'Phone')}</label>
              <input
                id={`${uid}-c-phone`}
                type="text"
                value={custPhone}
                onChange={(e) => setCustPhone(e.target.value)}
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div className="flex items-end gap-2">
              <label className="inline-flex items-center gap-2 h-9 cursor-pointer font-semibold">
                <input
                  type="checkbox"
                  checked={custCreditEnabled}
                  onChange={(e) => setCustCreditEnabled(e.target.checked)}
                />
                <span>{pick('เปิดสิทธิ์เครดิตลูกหนี้ (AR)', 'ເປີດສິດເຄຣດິດລູກໜີ້ (AR)', 'Enable Credit AR')}</span>
              </label>
            </div>
            {custCreditEnabled && (
              <>
                <div>
                  <label htmlFor={`${uid}-c-limit`} className="block font-semibold mb-1">
                    {pick('วงเงินเครดิต', 'ວົງເງິນເຄຣດິດ', 'Credit Limit')} ({currencyCode})
                  </label>
                  <input
                    id={`${uid}-c-limit`}
                    type="text"
                    inputMode={currencyCode === 'LAK' ? 'numeric' : 'decimal'}
                    value={custCreditLimitStr}
                    onChange={(e) => setCustCreditLimitStr(e.target.value)}
                    className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 font-mono ${UI_INTERACTION.focusControl}`}
                  />
                </div>
                <div>
                  <label htmlFor={`${uid}-c-days`} className="block font-semibold mb-1">
                    {pick('ระยะเวลาเครดิต (วัน)', 'ໄລຍະເວລາເຄຣດິດ (ວັນ)', 'Credit Term (Days)')}
                  </label>
                  <input
                    id={`${uid}-c-days`}
                    type="text"
                    inputMode="numeric"
                    value={custCreditDaysStr}
                    onChange={(e) => setCustCreditDaysStr(e.target.value)}
                    className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 font-mono ${UI_INTERACTION.focusControl}`}
                  />
                </div>
              </>
            )}
            <div className="sm:col-span-2">
              <label htmlFor={`${uid}-c-baddr`} className="block font-semibold mb-1">{pick('ที่อยู่ออกใบกำกับภาษี', 'ທີ່ຢູ່ອອກໃບກຳກັບອາກອນ', 'Billing Address')}</label>
              <input
                id={`${uid}-c-baddr`}
                type="text"
                value={custBillingAddr}
                onChange={(e) => setCustBillingAddr(e.target.value)}
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor={`${uid}-c-saddr`} className="block font-semibold mb-1">{pick('ที่อยู่จัดส่งเริ่มต้น', 'ທີ່ຢູ່ຈັດສົ່ງເລີ່ມຕົ້ນ', 'Default Delivery Site')}</label>
              <input
                id={`${uid}-c-saddr`}
                type="text"
                value={custSiteAddr}
                onChange={(e) => setCustSiteAddr(e.target.value)}
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor={`${uid}-c-notes`} className="block font-semibold mb-1">{pick('หมายเหตุลูกค้า', 'ໝາຍເຫດລູກຄ້າ', 'Customer Notes')}</label>
              <input
                id={`${uid}-c-notes`}
                type="text"
                value={custNotes}
                onChange={(e) => setCustNotes(e.target.value)}
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 ${UI_INTERACTION.focusControl}`}
              />
            </div>
            {activeUser.role === 'CASHIER' && (custCreditEnabled || custTier !== 'RETAIL' || Boolean(editingCustomerId)) && (
              <div className="sm:col-span-2 rounded-lg border border-amber-300 bg-amber-50 p-3">
                <label htmlFor={`${uid}-c-pin`} className="block font-semibold text-amber-900 mb-1">
                  {pick(
                    'รหัส PIN ผู้จัดการ (จำเป็นเมื่อ Cashier เปิด/แก้เครดิตหรือตั้งเรทช่าง/ขายส่ง)',
                    'ລະຫັດ PIN ຜູ້ຈັດການ (ຈຳເປັນສຳລັບ Cashier)',
                    'Manager PIN Override (required for Cashier credit/tier changes)'
                  )}
                </label>
                <input
                  id={`${uid}-c-pin`}
                  type="password"
                  value={custOverridePin}
                  onChange={(e) => setCustOverridePin(e.target.value)}
                  placeholder="PIN"
                  className={`w-48 h-8 rounded-lg border border-amber-400 bg-white px-3 font-mono ${UI_INTERACTION.focusControl}`}
                />
              </div>
            )}
          </div>
        </div>
        <div className="shrink-0 border-t border-hairline bg-surface-1/60 px-5 py-3 flex justify-end gap-2 text-xs">
          <button
            type="button"
            disabled={loading}
            onClick={() => setCustomerModalOpen(false)}
            className={`h-9 rounded-full border border-hairline bg-canvas px-4 font-semibold ${UI_INTERACTION.focusButton}`}
          >
            {pick('ยกเลิก', 'ຍົກເລີກ', 'Cancel')}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void handleSaveCustomer()}
            className={`h-9 rounded-full bg-primary px-5 font-semibold text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
          >
            {pick('บันทึกข้อมูล', 'ບັນທຶກຂໍ້ມູນ', 'Save')}
          </button>
        </div>
      </ModalDialog>

      {/* MULTI-INVOICE SPLIT + WHT AR PAYMENT MODAL */}
      <ModalDialog
        open={payModalOpen}
        canDismiss={!loading}
        onClose={() => setPayModalOpen(false)}
        ariaLabel={pick('รับชำระหนี้ลูกหนี้ AR', 'ຮັບຊຳລະໜີ້ລູກໜີ້ AR', 'Collect AR Payment')}
        maxWidthClass="max-w-3xl"
      >
        <div className="shrink-0 border-b border-hairline px-5 py-3.5 flex items-center justify-between gap-2">
          <h1 className="font-google-display text-base font-bold text-ink flex items-center gap-2">
            <CheckCircle2 className="w-5 h-5 text-primary" aria-hidden="true" />
            <span>
              {pick(
                'รับชำระหนี้หลายบิล (Split Payment + หัก ณ ที่จ่าย WHT)',
                'ຮັບຊຳລະໜີ້ຫຼາຍບິນ (Split Payment + WHT)',
                'Multi-Invoice AR Collection (Split + WHT)'
              )}
            </span>
          </h1>
          <button
            type="button"
            disabled={loading}
            aria-label={pick('ปิด', 'ປິດ', 'Close')}
            onClick={() => setPayModalOpen(false)}
            className={`flex h-8 w-8 items-center justify-center rounded-full text-ink-muted hover:bg-surface-1 hover:text-ink ${UI_INTERACTION.focusButton}`}
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4 text-xs">
          {/* Allocations */}
          <div className="space-y-1.5">
            <div className="font-semibold text-ink">
              {pick('1. ยอดจัดสรรตัดหนี้รายบิล', '1. ຍອດຈັດສັນຕັດໜີ້ລາຍບິນ', '1. Invoice Allocations')}
            </div>
            <div className="rounded-lg border border-hairline divide-y divide-hairline">
              {selectedInvoicesForPayment.map((inv) => (
                <div key={inv.id} className="flex items-center justify-between gap-2 px-3 py-2">
                  <div>
                    <div className="font-mono font-semibold text-ink">{inv.invoiceNumber}</div>
                    <div className="text-[11px] text-ink-muted">
                      {pick('คงค้าง', 'ຄົງຄ້າງ', 'Open')}: {money(inv.balanceSatang)}
                    </div>
                  </div>
                  <input
                    type="text"
                    inputMode={currencyCode === 'LAK' ? 'numeric' : 'decimal'}
                    aria-label={`${pick('ยอดจัดสรร', 'ຍອດຈັດສັນ', 'Allocation')} ${inv.invoiceNumber}`}
                    value={allocMapStr[inv.id] ?? '0'}
                    onChange={(e) => setAllocMapStr((prev) => ({ ...prev, [inv.id]: e.target.value }))}
                    className={`w-36 h-8 rounded-lg border border-hairline bg-surface-1 px-2.5 text-right font-mono ${UI_INTERACTION.focusControl}`}
                  />
                </div>
              ))}
            </div>
          </div>

          {/* Payment legs */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <div className="font-semibold text-ink">
                {pick('2. ช่องทางรับเงิน (Split Legs)', '2. ຊ່ອງທາງຮັບເງິນ (Split Legs)', '2. Payment Channels (Split Legs)')}
              </div>
              <button
                type="button"
                onClick={() =>
                  setPayLegs((prev) => [...prev, { paymentMethod: 'CASH', amountStr: '0', ref: '' }])
                }
                className={`text-primary font-semibold hover:underline ${UI_INTERACTION.focusButton}`}
              >
                + {pick('เพิ่มช่องทาง', 'ເພີ່ມຊ່ອງທາງ', 'Add Leg')}
              </button>
            </div>
            {payLegs.map((leg, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2">
                <select
                  aria-label={`${pick('ช่องทางรับเงิน', 'ຊ່ອງທາງຮັບເງິນ', 'Payment method')} #${idx + 1}`}
                  value={leg.paymentMethod}
                  onChange={(e) =>
                    setPayLegs((prev) =>
                      prev.map((l, i) =>
                        i === idx
                          ? { ...l, paymentMethod: e.target.value as ArPaymentLegInput['paymentMethod'] }
                          : l
                      )
                    )
                  }
                  className={`col-span-4 h-8 rounded-lg border border-hairline bg-surface-1 px-2 ${UI_INTERACTION.focusSelect}`}
                >
                  <option value="BANK_TRANSFER">{pick('โอนเงินธนาคาร', 'ໂອນເງິນທະນາຄານ', 'Bank Transfer')}</option>
                  <option value="CASH">{pick('เงินสด (เข้าลิ้นชักกะ)', 'ເງິນສົດ (ເຂົ້າກະ)', 'Cash (Shift PAID_IN)')}</option>
                  <option value="PROMPTPAY_QR">{countryCode === 'LA' ? 'LAOQR / OnePay' : 'Thai QR / PromptPay'}</option>
                  <option value="CARD">{pick('บัตรเครดิต/เดบิต', 'ບັດ', 'Card')}</option>
                </select>
                <input
                  type="text"
                  inputMode={currencyCode === 'LAK' ? 'numeric' : 'decimal'}
                  aria-label={`${pick('จำนวนเงิน', 'ຈຳນວນເງິນ', 'Amount')} #${idx + 1}`}
                  value={leg.amountStr}
                  onChange={(e) =>
                    setPayLegs((prev) =>
                      prev.map((l, i) => (i === idx ? { ...l, amountStr: e.target.value } : l))
                    )
                  }
                  placeholder={pick('จำนวนเงิน', 'ຈຳນວນເງິນ', 'Amount')}
                  className={`col-span-4 h-8 rounded-lg border border-hairline bg-surface-1 px-2.5 text-right font-mono ${UI_INTERACTION.focusControl}`}
                />
                <input
                  type="text"
                  aria-label={`${pick('เลขอ้างอิงสลิป', 'ເລກອ້າງອີງ', 'Slip reference')} #${idx + 1}`}
                  value={leg.ref}
                  onChange={(e) =>
                    setPayLegs((prev) =>
                      prev.map((l, i) => (i === idx ? { ...l, ref: e.target.value } : l))
                    )
                  }
                  placeholder={pick('เลขอ้างอิงสลิป', 'ເລກອ້າງອີງ', 'Ref (optional)')}
                  className={`col-span-3 h-8 rounded-lg border border-hairline bg-surface-1 px-2.5 ${UI_INTERACTION.focusControl}`}
                />
                {payLegs.length > 1 && (
                  <button
                    type="button"
                    aria-label={pick(`ลบช่องทางที่ ${idx + 1}`, `ລຶບຊ່ອງທາງທີ ${idx + 1}`, `Remove leg ${idx + 1}`)}
                    onClick={() => setPayLegs((prev) => prev.filter((_, i) => i !== idx))}
                    className={`col-span-1 text-danger font-bold ${UI_INTERACTION.focusButton}`}
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
          </div>

          {/* WHT + Settlement Discount */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label htmlFor={`${uid}-p-wht`} className="font-semibold">{pick('ภาษีหัก ณ ที่จ่าย (WHT)', 'WHT', 'WHT Deducted')}</label>
                <button
                  type="button"
                  onClick={applyQuickWht3Percent}
                  className={`text-[11px] text-primary font-semibold hover:underline ${UI_INTERACTION.focusButton}`}
                >
                  {pick('คำนวณ 3% ก่อน VAT', 'ຄຳນວນ 3% ກ່ອນ VAT', '3% Pre-VAT')}
                </button>
              </div>
              <input
                id={`${uid}-p-wht`}
                type="text"
                inputMode={currencyCode === 'LAK' ? 'numeric' : 'decimal'}
                value={whtAmountStr}
                onChange={(e) => setWhtAmountStr(e.target.value)}
                className={`w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2.5 text-right font-mono ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div>
              <label htmlFor={`${uid}-p-cert`} className="block font-semibold mb-1">
                {pick('เลขที่ใบรับรอง WHT', 'ເລກທີໃບຮັບຮອງ WHT', 'WHT Cert Ref')}
                {paymentSummaryMath.whtSatang > 0 ? ' *' : ''}
              </label>
              <input
                id={`${uid}-p-cert`}
                type="text"
                required={paymentSummaryMath.whtSatang > 0}
                value={whtCertRef}
                onChange={(e) => setWhtCertRef(e.target.value)}
                placeholder="WHT-50T-001"
                className={`w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2.5 font-mono ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div>
              <label htmlFor={`${uid}-p-disc`} className="block font-semibold mb-1">
                {pick('ส่วนลดปิดยอดชำระ', 'ສ່ວນຫຼຸດປິດຍອດ', 'Settlement Discount')}
              </label>
              <input
                id={`${uid}-p-disc`}
                type="text"
                inputMode={currencyCode === 'LAK' ? 'numeric' : 'decimal'}
                value={settlementDiscStr}
                onChange={(e) => setSettlementDiscStr(e.target.value)}
                className={`w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2.5 text-right font-mono ${UI_INTERACTION.focusControl}`}
              />
            </div>
          </div>

          <div>
            <label htmlFor={`${uid}-p-notes`} className="block font-semibold mb-1">
              {pick('หมายเหตุการรับชำระ', 'ໝາຍເຫດການຮັບຊຳລະ', 'Payment Notes')}
            </label>
            <input
              id={`${uid}-p-notes`}
              type="text"
              value={payNotes}
              onChange={(e) => setPayNotes(e.target.value)}
              className={`w-full h-8 rounded-lg border border-hairline bg-surface-1 px-2.5 ${UI_INTERACTION.focusControl}`}
            />
          </div>

          {/* Conservation Check */}
          <div
            className={`rounded-lg border p-3 flex flex-wrap items-center justify-between gap-2 ${
              paymentSummaryMath.delta === 0
                ? 'border-success/35 bg-success-soft text-ink'
                : 'border-amber-300 bg-amber-50 text-amber-900'
            }`}
          >
            <div>
              {pick('รับเงิน + WHT + ส่วนลด:', 'ຮັບເງິນ + WHT + ສ່ວນຫຼຸດ:', 'Sources Total:')}{' '}
              <strong className="font-mono">{money(paymentSummaryMath.totalSources)}</strong>
            </div>
            <div>
              {pick('ยอดตัดหนี้รวม:', 'ຍອດຕັດໜີ້ລວມ:', 'Allocated:')}{' '}
              <strong className="font-mono">{money(paymentSummaryMath.allocTotal)}</strong>
            </div>
          </div>

          {activeUser.role === 'CASHIER' &&
            (paymentSummaryMath.discSatang > 0 ||
              paymentSummaryMath.legsTotal === 0 ||
              paymentSummaryMath.whtSatang > 0) && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-2.5">
                <label htmlFor={`${uid}-p-pin`} className="block font-semibold text-amber-900 mb-1">
                  {pick(
                    'PIN ผู้จัดการ (จำเป็นเมื่อมีส่วนลดปิดยอด, WHT > 3% หรือปิดหนี้แบบไม่รับเงิน)',
                    'PIN ຜູ້ຈັດການ (ສຳລັບສ່ວນຫຼຸດ / WHT > 3% / ບໍ່ຮັບເງິນ)',
                    'Manager PIN (required for settlement discount, WHT > 3%, or zero-cash settlement)'
                  )}
                </label>
                <input
                  id={`${uid}-p-pin`}
                  type="password"
                  value={payOverridePin}
                  onChange={(e) => setPayOverridePin(e.target.value)}
                  className={`w-44 h-8 rounded border border-amber-400 bg-white px-2.5 font-mono ${UI_INTERACTION.focusControl}`}
                />
              </div>
            )}
        </div>
        <div className="shrink-0 border-t border-hairline bg-surface-1/60 px-5 py-3 flex justify-end gap-2 text-xs">
          <button
            type="button"
            disabled={loading}
            onClick={() => setPayModalOpen(false)}
            className={`h-9 rounded-full border border-hairline bg-canvas px-4 font-semibold ${UI_INTERACTION.focusButton}`}
          >
            {pick('ยกเลิก', 'ຍົກເລີກ', 'Cancel')}
          </button>
          <button
            type="button"
            disabled={
              loading ||
              paymentSummaryMath.delta !== 0 ||
              paymentSummaryMath.allocTotal <= 0 ||
              (paymentSummaryMath.whtSatang > 0 && !whtCertRef.trim())
            }
            onClick={() => void handleSubmitArPayment()}
            className={`h-9 rounded-full bg-primary px-5 font-semibold text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
          >
            {pick('ยืนยันออกใบรับชำระ (AR-RCP)', 'ຢືນຢັນອອກໃບຮັບຊຳລະ (AR-RCP)', 'Confirm & Issue AR-RCP')}
          </button>
        </div>
      </ModalDialog>

      {/* REVERSE AR PAYMENT MODAL */}
      <ModalDialog
        open={Boolean(reverseTargetPayment)}
        canDismiss={!loading}
        onClose={() => setReverseTargetPayment(null)}
        ariaLabel={pick('กลับรายการใบรับชำระหนี้', 'ກັບລາຍການໃບຮັບຊຳລະໜີ້', 'Reverse AR Receipt')}
        maxWidthClass="max-w-md"
      >
        <div className="shrink-0 border-b border-hairline px-5 py-3.5 flex items-center justify-between gap-2">
          <h1 className="font-google-display text-base font-bold text-danger">
            {pick('กลับรายการใบรับชำระหนี้', 'ກັບລາຍການໃບຮັບຊຳລະໜີ້', 'Reverse AR Receipt')}{' '}
            <span className="font-mono">{reverseTargetPayment?.arReceiptNumber}</span>
          </h1>
          <button
            type="button"
            disabled={loading}
            aria-label={pick('ปิด', 'ປິດ', 'Close')}
            onClick={() => setReverseTargetPayment(null)}
            className={`flex h-8 w-8 items-center justify-center rounded-full text-ink-muted hover:bg-surface-1 hover:text-ink ${UI_INTERACTION.focusButton}`}
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-3 text-xs">
          <p className="text-ink-muted">
            {pick(
              'ระบบจะบันทึกเอกสาร REVERSAL แบบ Immutable และคืนยอดหนี้กลับเข้าใบแจ้งหนี้ต้นทาง (รวมทั้งบันทึก PAID_OUT หากมีเงินสดเข้ากะ)',
              'ລະບົບຈະບັນທຶກເອກະສານ REVERSAL ແລະ ຄືນຍອດໜີ້ກັບເຂົ້າໃບແຈ້ງໜີ້ຕົ້ນທາງ',
              'This creates an immutable REVERSAL entry, restores invoice balances, and posts a compensating shift cash movement if cash was collected.'
            )}
          </p>
          <div>
            <label htmlFor={`${uid}-rev-reason`} className="block font-semibold mb-1">{pick('เหตุผล *', 'ເຫດຜົນ *', 'Reason *')}</label>
            <input
              id={`${uid}-rev-reason`}
              type="text"
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
              className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 ${UI_INTERACTION.focusControl}`}
            />
          </div>
          {activeUser.role === 'CASHIER' && (
            <div>
              <label htmlFor={`${uid}-rev-pin`} className="block font-semibold mb-1">{pick('รหัส PIN ผู้จัดการ *', 'ລະຫັດ PIN ຜູ້ຈັດການ *', 'Manager PIN *')}</label>
              <input
                id={`${uid}-rev-pin`}
                type="password"
                value={reversePin}
                onChange={(e) => setReversePin(e.target.value)}
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 font-mono ${UI_INTERACTION.focusControl}`}
              />
            </div>
          )}
        </div>
        <div className="shrink-0 border-t border-hairline bg-surface-1/60 px-5 py-3 flex justify-end gap-2 text-xs">
          <button
            type="button"
            disabled={loading}
            onClick={() => setReverseTargetPayment(null)}
            className={`h-9 rounded-full border border-hairline bg-canvas px-4 font-semibold ${UI_INTERACTION.focusButton}`}
          >
            {pick('ยกเลิก', 'ຍົກເລີກ', 'Cancel')}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void handleConfirmReversePayment()}
            className={`h-9 rounded-full bg-danger px-5 font-semibold text-white hover:opacity-90 ${UI_INTERACTION.focusButtonPrimary}`}
          >
            {pick('ยืนยันกลับรายการ', 'ຢືນຢັນກັບລາຍການ', 'Confirm Reversal')}
          </button>
        </div>
      </ModalDialog>

      <ConfirmDialog
        open={confirmStatementOpen}
        title={pick('ยืนยันออกใบวางบิลรวม (BL)?', 'ຢືນຢັນອອກໃບວາງບິນລວມ (BL)?', 'Generate Billing Statement (BL)?')}
        description={pick(
          'ระบบจะรวบรวมใบแจ้งหนี้ AR ที่ค้างชำระทั้งหมดของลูกค้ารายนี้ลงใบวางบิลรวม (BL)',
          'ລະບົບຈະລວບລວມໃບແຈ້ງໜີ້ AR ທີ່ຄ້າງຊຳລະຂອງລູກຄ້ານີ້ລົງໃບວາງບິນລວມ',
          'All open AR invoices for the selected customer/project will be consolidated into a Billing Statement (BL).'
        )}
        confirmLabel={pick('สร้างใบวางบิลรวม', 'ສ້າງໃບວາງບິນລວມ', 'Create Statement')}
        tone="primary"
        busy={loading}
        onCancel={() => setConfirmStatementOpen(false)}
        onConfirm={() => {
          setConfirmStatementOpen(false);
          void handleCreateStatement();
        }}
      />
    </div>
  );
};
