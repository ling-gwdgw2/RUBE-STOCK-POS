/**
 * RUBE-STOCK-POS v3.2 Offline A4 Construction Document & Tax Form Printer
 *
 * Pure offline HTML/CSS `@page { size: A4; }` generator supporting all 6 formal
 * Construction Materials Mode forms across Thailand (THB / 7% VAT) and Laos (LAK / 10% VAT)
 * in 3 complete locales (`th` / `lo` / `en`) with zero Thai character leakage in `lo` & `en`:
 *  1. `QT`     — Quotation (ใบเสนอราคา / ໃບສະເໜີລາຄາ)
 *  2. `INV`    — Full Tax Invoice / Receipt (ใบกำกับภาษีเต็มรูป / ໃບກຳກັບອາກອນເຕັມຮູບ)
 *  3. `DN`     — Delivery & Yard Picking Note (ใบส่งของ·ใบเบิกของหน้างาน / ໃບສົ່ງເຄື່ອງ)
 *  4. `BL`     — Consolidated Billing Statement (ใบวางบิลรวม / ໃບວາງບິນລວມ)
 *  5. `AR_RCP` — AR Debt Collection Receipt (ใบเสร็จรับชำระหนี้ / ໃບເສັດຮັບຊຳລະໜີ້)
 *  6. `CN`     — Partial Return Credit Note (ใบลดหนี้·ใบรับคืนวัสดุ / ໃບຫຼຸດໜີ້)
 *
 * Zero external CDN URLs, strict HTML escaping (`escHtml`), zero `parseFloat`, zero `window.alert`.
 */

import QRCode from 'qrcode';
import {
  formatMoney,
  formatVatRatePercent,
  type CountryCode,
  type CurrencyCode,
  type LocaleCode,
} from '../../../../shared-contracts/src/currency.ts';
import { formatMilliUnitsToQtyString } from '../../../../shared-contracts/src/fixed-point.ts';
import type {
  ArBillingStatementDto,
  ArPaymentDto,
  DeliveryOrderDto,
  QuotationDto,
  SalesReturnDto,
} from '../../../../shared-contracts/src/construction.ts';
import type { SalesOrderHistoryDto } from '../types.ts';
import { resolveBackendAssetUrl } from '../api/pos-transport.ts';

function formatPrintableVariantSuffix(variantName: string | null | undefined): string {
  const clean = String(variantName ?? '').trim();
  if (!clean) return '';
  const low = clean.toLowerCase();
  if (clean === 'ปกติ' || clean === 'ປົກກະຕິ' || low === 'standard' || low === 'default') {
    return '';
  }
  return ` (${escHtml(clean)})`;
}

function escHtml(input: string | number | null | undefined): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatWeightLocalized(grams: number, locale: LocaleCode): string {
  const safeGrams = Math.max(0, Math.trunc(grams));
  const kgInt = Math.floor(safeGrams / 1_000);
  const remGrams = safeGrams % 1_000;
  const kgFrac = String(Math.floor(remGrams / 10)).padStart(2, '0');
  const kgUnit = locale === 'lo' ? 'ກກ.' : locale === 'en' ? 'kg' : 'กก.';
  const tonUnit = locale === 'lo' ? 'ໂຕນ' : locale === 'en' ? 't' : 'ตัน';
  const kgStr = `${kgInt.toLocaleString('en-US')}.${kgFrac} ${kgUnit}`;
  if (safeGrams >= 1_000_000) {
    const tonsInt = Math.floor(safeGrams / 1_000_000);
    const tonsRem = Math.floor((safeGrams % 1_000_000) / 10_000);
    return `${kgStr} (${tonsInt}.${String(tonsRem).padStart(2, '0')} ${tonUnit})`;
  }
  return kgStr;
}

function formatIsoDateShort(iso: string | null | undefined): string {
  if (!iso) return '-';
  const trimmed = iso.trim();
  if (trimmed.length >= 10) {
    return trimmed.slice(0, 10);
  }
  return trimmed;
}

export interface ConstructionA4StoreInfo {
  storeName: string;
  storeAddress?: string | undefined;
  taxId: string;
  branchCode: string;
  rdPosRegNo?: string | undefined;
  phone?: string | undefined;
  countryCode: CountryCode;
  currencyCode: CurrencyCode;
  vatRateBps: number;
  locale: LocaleCode;
}

export interface ConstructionA4CustomerInfo {
  name: string;
  code?: string | undefined;
  taxId?: string | undefined;
  branchCode?: string | undefined;
  phone?: string | undefined;
  billingAddress?: string | undefined;
  siteAddress?: string | undefined;
  projectName?: string | undefined;
  projectCode?: string | undefined;
}

export type ConstructionA4RenderRequest =
  | {
      formKind: 'QT';
      store: ConstructionA4StoreInfo;
      customer?: ConstructionA4CustomerInfo | undefined;
      quotation: QuotationDto;
      paymentQrPayload?: string | undefined;
    }
  | {
      formKind: 'INV';
      store: ConstructionA4StoreInfo;
      customer?: ConstructionA4CustomerInfo | undefined;
      order: SalesOrderHistoryDto;
      paymentQrPayload?: string | undefined;
    }
  | {
      formKind: 'DN';
      store: ConstructionA4StoreInfo;
      customer?: ConstructionA4CustomerInfo | undefined;
      delivery: DeliveryOrderDto;
      referenceDocNo?: string | undefined;
    }
  | {
      formKind: 'BL';
      store: ConstructionA4StoreInfo;
      customer?: ConstructionA4CustomerInfo | undefined;
      statement: ArBillingStatementDto;
      paymentQrPayload?: string | undefined;
    }
  | {
      formKind: 'AR_RCP';
      store: ConstructionA4StoreInfo;
      customer?: ConstructionA4CustomerInfo | undefined;
      payment: ArPaymentDto;
    }
  | {
      formKind: 'CN';
      store: ConstructionA4StoreInfo;
      customer?: ConstructionA4CustomerInfo | undefined;
      salesReturn: SalesReturnDto;
      referenceInvoiceNo?: string | undefined;
      approverName?: string | undefined;
    };

interface A4LocaleStrings {
  printBtn: string;
  closeBtn: string;
  taxIdLabel: string;
  branchLabel: string;
  headOffice: string;
  posRegLabel: string;
  phoneLabel: string;
  customerSection: string;
  docInfoSection: string;
  docNoLabel: string;
  docDateLabel: string;
  validUntilLabel: string;
  dueDateLabel: string;
  refDocLabel: string;
  projectSiteLabel: string;
  siteAddressLabel: string;
  driverPlateLabel: string;
  tripLabel: string;
  priceTierLabel: string;
  paymentTermsLabel: string;
  totalWeightLabel: string;
  colNo: string;
  colItem: string;
  colBinOrRef: string;
  colQty: string;
  colUnitPrice: string;
  colAmount: string;
  subtotalLabel: string;
  cuttingFeeLabel: string;
  discountLabel: string;
  proratedDiscountLabel: string;
  restockingFeeLabel: string;
  deliveryFeeExemptLabel: string;
  deliveryFeeTaxableLabel: string;
  netBeforeVatLabel: string;
  vatLabel: string;
  vatExemptLabel: string;
  paidTodayLabel: string;
  arRemainingLabel: string;
  statusLabel: string;
  statusIssued: string;
  statusSettled: string;
  statusVoided: string;
  grandTotalLabel: string;
  notesLabel: string;
  qrScanTitle: string;
  reversalBadge: string;
  walkInCustomer: string;
  tierRetail: string;
  tierContractor: string;
  tierWholesale: string;
  termsFull: string;
  termsDeposit: string;
  termsCreditAr: string;
  methodCash: string;
  methodQr: string;
  methodCard: string;
  methodBankTransfer: string;
  methodArOffset: string;
  condResellable: string;
  condDamaged: string;
  qtTitle: string;
  qtSubtitle: string;
  invTitle: string;
  invSubtitle: string;
  dnTitle: string;
  dnSubtitle: string;
  blTitle: string;
  blSubtitle: string;
  arRcpTitle: string;
  arRcpSubtitle: string;
  cnTitle: string;
  cnSubtitle: string;
  arRcpVatNotice: string;
  arRcpLegsHeading: string;
  arRcpInvoicesHeading: string;
  whtDeductedLabel: string;
  whtCertRefLabel: string;
  settlementDiscountLabel: string;
  totalSettledLabel: string;
  cashBankReceivedLabel: string;
  blColInvoiceNo: string;
  blColReceiptNo: string;
  blColDueDate: string;
  blColBilled: string;
  blColBalance: string;
  cnReasonLabel: string;
  cnRefundMethodLabel: string;
  cnApproverLabel: string;
  cnConditionCol: string;
  sigPreparedBy: string;
  sigApprovedBy: string;
  sigCustomer: string;
  sigPicker: string;
  sigDriver: string;
  sigReceiver: string;
  sigCollector: string;
  sigPayer: string;
  dateLine: string;
  cutPrefix: string;
  serialPrefix: string;
  warrantyPrefix: string;
  tintPrefix: string;
}

function getA4Strings(locale: LocaleCode, countryCode: CountryCode): A4LocaleStrings {
  return locale === 'lo'
    ? {
      printBtn: 'ພິມເອກະສານ A4 / ບັນທຶກ PDF',
      closeBtn: 'ປິດໜ້າຕ່າງ',
      taxIdLabel: 'ເລກປະຈຳຕົວຜູ້ເສຍອາກອນ',
      branchLabel: 'ສາຂາ',
      headOffice: 'ສຳນັກງານໃຫຍ່',
      posRegLabel: 'ລະຫັດເຄື່ອງ POS',
      phoneLabel: 'ໂທລະສັບ',
      customerSection: 'ຂໍ້ມູນລູກຄ້າ / ຜູ້ຮັບເໝົາ',
      docInfoSection: 'ລາຍລະອຽດເອກະສານ',
      docNoLabel: 'ເລກທີເອກະສານ',
      docDateLabel: 'ວັນທີອອກເອກະສານ',
      validUntilLabel: 'ໃຊ້ໄດ້ເຖິງວັນທີ',
      dueDateLabel: 'ກຳນົດຊຳລະ',
      refDocLabel: 'ອ້າງອີງເອກະສານ',
      projectSiteLabel: 'ໂຄງການ / ໜ້າງານ',
      siteAddressLabel: 'ສະຖານທີ່ຈັດສົ່ງ',
      driverPlateLabel: 'ລົດຂົນສົ່ງ / ຄົນຂັບ',
      tripLabel: 'ຖ້ຽວຈັດສົ່ງທີ',
      priceTierLabel: 'ລະດັບລາຄາ',
      paymentTermsLabel: 'ເງື່ອນໄຂການຊຳລະ',
      totalWeightLabel: 'ນ້ຳໜັກລວມປະມານ',
      colNo: 'ລຳດັບ',
      colItem: 'ລາຍການວັດສະດຸ / ລາຍລະອຽດ',
      colBinOrRef: 'ພິກັດລານ / ໝາຍເຫດ',
      colQty: 'ຈຳນວນ',
      colUnitPrice: 'ລາຄາ/ໜ່ວຍ',
      colAmount: 'ຈຳນວນເງິນ',
      subtotalLabel: 'ລວມມູນຄ່າສິນຄ້າ',
      cuttingFeeLabel: 'ຄ່າບໍລິການຕັດວັດສະດຸ',
      discountLabel: 'ສ່ວນຫຼຸດທ້າຍບິນ',
      proratedDiscountLabel: 'ຫັກສ່ວນຫຼຸດທ້າຍບິນຕາມສັດສ່ວນ',
      restockingFeeLabel: 'ຫັກຄ່າທຳນຽມຄືນສິນຄ້າ (Restocking Fee)',
      deliveryFeeExemptLabel: 'ຄ່າຂົນສົ່ງ (ຍົກເວັ້ນອາກອນ)',
      deliveryFeeTaxableLabel: 'ຄ່າຂົນສົ່ງ (ລວມອາກອນ)',
      netBeforeVatLabel: 'ມູນຄ່າກ່ອນອາກອນ (VAT)',
      vatLabel: 'ອາກອນມູນຄ່າເພີ່ມ (VAT)',
      vatExemptLabel: 'ອາກອນມູນຄ່າເພີ່ມ (ຍົກເວັ້ນ 0%)',
      paidTodayLabel: 'ຊຳລະແລ້ວວັນນີ້ / ມັດຈຳ',
      arRemainingLabel: 'ຍອດຄ້າງຊຳລະ (AR)',
      statusLabel: 'ສະຖານະເອກະສານ',
      statusIssued: 'ອອກໃບວາງບິນແລ້ວ (ISSUED)',
      statusSettled: 'ຊຳລະຄົບແລ້ວ (SETTLED)',
      statusVoided: 'ຍົກເລີກແລ້ວ (VOIDED)',
      grandTotalLabel: 'ຍອດເງິນສຸດທິ',
      notesLabel: 'ໝາຍເຫດ',
      qrScanTitle: countryCode === 'LA' ? 'ສະແກນ LAOQR / OnePay ຊຳລະເງິນ' : 'ສະແກນ QR ຊຳລະເງິນ',
      reversalBadge: 'ເອກະສານກັບລາຍການ (REVERSAL)',
      walkInCustomer: 'ລູກຄ້າທົ່ວໄປ (Walk-in)',
      tierRetail: 'ລາຄາປີກ (Retail)',
      tierContractor: 'ລາຄາຊ່າງ / ຜູ້ຮັບເໝົາ (Contractor)',
      tierWholesale: 'ລາຄາຂາຍສົ່ງ (Wholesale)',
      termsFull: 'ຊຳລະເຕັມຈຳນວນທັນທີ',
      termsDeposit: 'ມັດຈຳບາງສ່ວນ + ຄ້າງຊຳລະ',
      termsCreditAr: 'ເຄຣດິດຜູ້ຮັບເໝົາ (AR Credit)',
      methodCash: 'ເງິນສົດ',
      methodQr: countryCode === 'LA' ? 'LAOQR / OnePay' : 'PromptPay QR',
      methodCard: 'ບັດເຄຣດິດ/ເດບິດ',
      methodBankTransfer: 'ໂອນເງິນຜ່ານທະນາຄານ',
      methodArOffset: 'ຫັກຍອດໜີ້ຄ້າງຊຳລະ (AR Offset)',
      condResellable: 'ສົມບູນ — ຄືນສະຕັອກຂາຍໄດ້',
      condDamaged: 'ຊຳລຸດ — ຕັດເປັນຂອງເສຍ',
      qtTitle: 'ໃບສະເໜີລາຄາ',
      qtSubtitle: 'QUOTATION',
      invTitle: 'ໃບກຳກັບອາກອນເຕັມຮູບ / ໃບເສັດຮັບເງິນ',
      invSubtitle: 'FULL TAX INVOICE / RECEIPT',
      dnTitle: 'ໃບສົ່ງເຄື່ອງ / ໃບເບີກວັດສະດຸໜ້າງານ',
      dnSubtitle: 'DELIVERY NOTE / YARD PICKING SLIP',
      blTitle: 'ໃບວາງບິນລວມ',
      blSubtitle: 'CONSOLIDATED BILLING STATEMENT',
      arRcpTitle: 'ໃບເສັດຮັບຊຳລະໜີ້ລູກໜີ້ການຄ້າ',
      arRcpSubtitle: 'ACCOUNTS RECEIVABLE PAYMENT RECEIPT',
      cnTitle: 'ໃບຫຼຸດໜີ້ / ໃບຮັບຄືນວັດສະດຸ',
      cnSubtitle: 'CREDIT NOTE / PARTIAL RETURN',
      arRcpVatNotice:
        'ໝາຍເຫດທາງບັນຊີ: ອາກອນມູນຄ່າເພີ່ມ (VAT) ໄດ້ຮັບຮູ້ໃນໃບກຳກັບອາກອນຕົ້ນສະບັບແລ້ວ ເອກະສານນີ້ເປັນຫຼັກຖານຮັບຊຳລະໜີ້ເທົ່ານັ້ນ (ບໍ່ຄິດ VAT ຊ້ຳຊ້ອນ)',
      arRcpLegsHeading: 'ຊ່ອງທາງການຮັບຊຳລະ (Payment Legs)',
      arRcpInvoicesHeading: 'ລາຍການໃບແຈ້ງໜີ້ທີ່ຕັດຊຳລະ',
      whtDeductedLabel: 'ອາກອນຫັກ ນະ ທີ່ຈ່າຍ (WHT)',
      whtCertRefLabel: 'ເລກທີໜັງສືຮັບຮອງຫັກ ນະ ທີ່ຈ່າຍ',
      settlementDiscountLabel: 'ສ່ວນຫຼຸດປິດຍອດຊຳລະ',
      totalSettledLabel: 'ລວມຍອດຕັດໜີ້ທັງໝົດ',
      cashBankReceivedLabel: 'ຍອດເງິນສົດ/ໂອນທີ່ຮັບຈິງ',
      blColInvoiceNo: 'ເລກທີໃບແຈ້ງໜີ້ AR',
      blColReceiptNo: 'ເລກທີບິນຂາຍ',
      blColDueDate: 'ກຳນົດຊຳລະ',
      blColBilled: 'ຍອດຕັ້ງໜີ້',
      blColBalance: 'ຍອດຄ້າງຊຳລະ',
      cnReasonLabel: 'ເຫດຜົນການຄືນວັດສະດຸ',
      cnRefundMethodLabel: 'ວິທີການຄືນເງິນ / ຫຼຸດໜີ້',
      cnApproverLabel: 'ຜູ້ອະນຸມັດ (Manager)',
      cnConditionCol: 'ສະພາບສິນຄ້າ',
      sigPreparedBy: 'ຜູ້ຈັດທຳເອກະສານ',
      sigApprovedBy: 'ຜູ້ອະນຸມັດ',
      sigCustomer: 'ລູກຄ້າ / ຜູ້ສັ່ງຊື້',
      sigPicker: 'ພະນັກງານຈັດເຄື່ອງລານວັດສະດຸ',
      sigDriver: 'ພະນັກງານຂັບລົດຂົນສົ່ງ',
      sigReceiver: 'ຜູ້ຮັບວັດສະດຸໜ້າງານ (ກວດຮັບຄົບຖ້ວນ)',
      sigCollector: 'ຜູ້ຮັບເງິນ',
      sigPayer: 'ຜູ້ຊຳລະເງິນ',
      dateLine: 'ວັນທີ ....../....../..........',
      cutPrefix: 'ສັ່ງຕັດ:',
      serialPrefix: 'S/N·Lot:',
      warrantyPrefix: 'ປະກັນເຖິງ:',
      tintPrefix: 'ສູດສີ:',
    }
    : locale === 'en'
      ? {
      printBtn: 'Print A4 Document / Save PDF',
      closeBtn: 'Close',
      taxIdLabel: 'Tax ID',
      branchLabel: 'Branch',
      headOffice: 'Head Office',
      posRegLabel: 'POS Reg. No.',
      phoneLabel: 'Tel',
      customerSection: 'Customer / Contractor',
      docInfoSection: 'Document Details',
      docNoLabel: 'Document No.',
      docDateLabel: 'Issue Date',
      validUntilLabel: 'Valid Until',
      dueDateLabel: 'Due Date',
      refDocLabel: 'Reference Doc',
      projectSiteLabel: 'Project / Site',
      siteAddressLabel: 'Delivery Site',
      driverPlateLabel: 'Truck / Driver',
      tripLabel: 'Delivery Trip #',
      priceTierLabel: 'Price Tier',
      paymentTermsLabel: 'Payment Terms',
      totalWeightLabel: 'Est. Payload Weight',
      colNo: '#',
      colItem: 'Material Description',
      colBinOrRef: 'Yard Bin / Spec',
      colQty: 'Qty / UOM',
      colUnitPrice: 'Unit Price',
      colAmount: 'Amount',
      subtotalLabel: 'Merchandise Subtotal',
      cuttingFeeLabel: 'Cut-to-Length Service Fee',
      discountLabel: 'Bill Discount',
      proratedDiscountLabel: 'Less Prorated Bill Discount',
      restockingFeeLabel: 'Less Restocking Fee',
      deliveryFeeExemptLabel: 'Delivery Fee (VAT-Exempt)',
      deliveryFeeTaxableLabel: 'Delivery Fee (VAT-Taxable)',
      netBeforeVatLabel: 'Net Before VAT',
      vatLabel: 'Value Added Tax (VAT)',
      vatExemptLabel: 'Tax (Exempt 0%)',
      paidTodayLabel: 'Paid Today / Deposit',
      arRemainingLabel: 'Remaining AR Balance',
      statusLabel: 'Status',
      statusIssued: 'ISSUED',
      statusSettled: 'SETTLED',
      statusVoided: 'VOIDED',
      grandTotalLabel: 'Grand Total',
      notesLabel: 'Notes',
      qrScanTitle: countryCode === 'LA' ? 'Scan LAOQR / OnePay to Pay' : 'Scan PromptPay QR to Pay',
      reversalBadge: 'REVERSAL ENTRY',
      walkInCustomer: 'Walk-in Customer',
      tierRetail: 'Retail Tier',
      tierContractor: 'Contractor Tier',
      tierWholesale: 'Wholesale Tier',
      termsFull: 'Paid in Full',
      termsDeposit: 'Deposit + AR Balance',
      termsCreditAr: 'Contractor Credit AR',
      methodCash: 'Cash',
      methodQr: countryCode === 'LA' ? 'LAOQR / OnePay' : 'PromptPay QR',
      methodCard: 'Card',
      methodBankTransfer: 'Bank Transfer',
      methodArOffset: 'AR Credit Offset',
      condResellable: 'Resellable — Restocked',
      condDamaged: 'Damaged — Written Off',
      qtTitle: 'QUOTATION',
      qtSubtitle: 'CONSTRUCTION MATERIALS ESTIMATE',
      invTitle: 'FULL TAX INVOICE / RECEIPT',
      invSubtitle: 'ORIGINAL TAX DOCUMENT',
      dnTitle: 'DELIVERY NOTE / YARD PICKING SLIP',
      dnSubtitle: 'DISPATCH & SITE RECEIPT',
      blTitle: 'CONSOLIDATED BILLING STATEMENT',
      blSubtitle: 'ACCOUNTS RECEIVABLE SUMMARY',
      arRcpTitle: 'AR PAYMENT RECEIPT',
      arRcpSubtitle: 'DEBT COLLECTION RECEIPT',
      cnTitle: 'CREDIT NOTE / SALES RETURN',
      cnSubtitle: 'PARTIAL RETURN & TAX ADJUSTMENT',
      arRcpVatNotice:
        'Accounting Notice: VAT was previously recognized on the original Tax Invoice(s). This receipt records AR debt settlement only (no duplicate VAT).',
      arRcpLegsHeading: 'Payment Channels (Split Legs)',
      arRcpInvoicesHeading: 'Settled AR Invoices',
      whtDeductedLabel: 'Withholding Tax Deducted (WHT)',
      whtCertRefLabel: 'WHT Certificate Ref',
      settlementDiscountLabel: 'Settlement Discount',
      totalSettledLabel: 'Total AR Debt Settled',
      cashBankReceivedLabel: 'Net Cash / Bank Received',
      blColInvoiceNo: 'AR Invoice No.',
      blColReceiptNo: 'Order / Receipt No.',
      blColDueDate: 'Due Date',
      blColBilled: 'Billed Amount',
      blColBalance: 'Outstanding Balance',
      cnReasonLabel: 'Return Reason',
      cnRefundMethodLabel: 'Refund / Credit Method',
      cnApproverLabel: 'Authorized Manager',
      cnConditionCol: 'Condition',
      sigPreparedBy: 'Prepared By',
      sigApprovedBy: 'Authorized Signature',
      sigCustomer: 'Customer Acceptance',
      sigPicker: 'Yard Picker',
      sigDriver: 'Delivery Driver',
      sigReceiver: 'Site Receiver (Inspected & Received)',
      sigCollector: 'Cashier / Collector',
      sigPayer: 'Payer Signature',
      dateLine: 'Date ....../....../..........',
      cutPrefix: 'Cut:',
      serialPrefix: 'S/N·Lot:',
      warrantyPrefix: 'Warranty:',
      tintPrefix: 'Tint:',
    }
    : {
    printBtn: 'พิมพ์เอกสาร A4 / บันทึก PDF',
    closeBtn: 'ปิดหน้าต่าง',
    taxIdLabel: 'เลขประจำตัวผู้เสียภาษี',
    branchLabel: 'สาขา',
    headOffice: 'สำนักงานใหญ่',
    posRegLabel: 'รหัสเครื่อง POS',
    phoneLabel: 'โทรศัพท์',
    customerSection: 'ข้อมูลลูกค้า / ผู้รับเหมา',
    docInfoSection: 'รายละเอียดเอกสาร',
    docNoLabel: 'เลขที่เอกสาร',
    docDateLabel: 'วันที่ออกเอกสาร',
    validUntilLabel: 'ยืนราคาถึงวันที่',
    dueDateLabel: 'ครบกำหนดชำระ',
    refDocLabel: 'อ้างอิงเอกสาร',
    projectSiteLabel: 'โครงการ / หน้างาน',
    siteAddressLabel: 'สถานที่จัดส่ง',
    driverPlateLabel: 'รถขนส่ง / คนขับ',
    tripLabel: 'เที่ยวจัดส่งที่',
    priceTierLabel: 'ระดับราคา',
    paymentTermsLabel: 'เงื่อนไขการชำระ',
    totalWeightLabel: 'น้ำหนักรวมประมาณ',
    colNo: 'ลำดับ',
    colItem: 'รายการวัสดุก่อสร้าง / รายละเอียด',
    colBinOrRef: 'พิกัดลาน / หมายเหตุ',
    colQty: 'จำนวน',
    colUnitPrice: 'ราคา/หน่วย',
    colAmount: 'จำนวนเงิน',
    subtotalLabel: 'รวมมูลค่าสินค้า',
    cuttingFeeLabel: 'ค่าบริการตัดวัสดุ',
    discountLabel: 'ส่วนลดท้ายบิล',
    proratedDiscountLabel: 'หักส่วนลดท้ายบิลตามสัดส่วน',
    restockingFeeLabel: 'หักค่าธรรมเนียมคืนสินค้า (Restocking Fee)',
    deliveryFeeExemptLabel: 'ค่าขนส่ง (ยกเว้นภาษีมูลค่าเพิ่ม)',
    deliveryFeeTaxableLabel: 'ค่าขนส่ง (รวมภาษีมูลค่าเพิ่ม)',
    netBeforeVatLabel: 'มูลค่าก่อนภาษีมูลค่าเพิ่ม',
    vatLabel: 'ภาษีมูลค่าเพิ่ม (VAT)',
    vatExemptLabel: 'ภาษีมูลค่าเพิ่ม (ยกเว้น 0%)',
    paidTodayLabel: 'ชำระวันนี้ / มัดจำ',
    arRemainingLabel: 'ยอดค้างชำระลูกหนี้ (AR)',
    statusLabel: 'สถานะเอกสาร',
    statusIssued: 'ออกใบวางบิลแล้ว (ISSUED)',
    statusSettled: 'ชำระครบแล้ว (SETTLED)',
    statusVoided: 'ยกเลิกแล้ว (VOIDED)',
    grandTotalLabel: 'ยอดเงินสุทธิทั้งสิ้น',
    notesLabel: 'หมายเหตุ',
    qrScanTitle: countryCode === 'LA' ? 'สแกน LAOQR ชำระเงิน' : 'สแกน PromptPay QR ชำระเงิน',
    reversalBadge: 'เอกสารกลับรายการ (REVERSAL)',
    walkInCustomer: 'ลูกค้าทั่วไป (Walk-in)',
    tierRetail: 'ราคาปลีก (Retail)',
    tierContractor: 'ราคาช่าง / ผู้รับเหมา (Contractor)',
    tierWholesale: 'ราคาขายส่ง (Wholesale)',
    termsFull: 'ชำระเต็มจำนวนทันที',
    termsDeposit: 'มัดจำบางส่วน + ค้างชำระ',
    termsCreditAr: 'เครดิตผู้รับเหมา (AR Credit)',
    methodCash: 'เงินสด',
    methodQr: countryCode === 'LA' ? 'LAOQR / OnePay' : 'พร้อมเพย์ QR',
    methodCard: 'บัตรเครดิต/เดบิต',
    methodBankTransfer: 'โอนเงินผ่านธนาคาร',
    methodArOffset: 'หักยอดลูกหนี้ค้างชำระ (AR Offset)',
    condResellable: 'สมบูรณ์ — คืนสต็อกขายได้',
    condDamaged: 'ชำรุด — ตัดบัญชีของเสีย',
    qtTitle: 'ใบเสนอราคา',
    qtSubtitle: 'QUOTATION',
    invTitle: 'ใบกำกับภาษีเต็มรูป / ใบเสร็จรับเงิน',
    invSubtitle: 'FULL TAX INVOICE / RECEIPT',
    dnTitle: 'ใบส่งของ / ใบเบิกวัสดุหน้างาน',
    dnSubtitle: 'DELIVERY NOTE / YARD PICKING SLIP',
    blTitle: 'ใบวางบิลรวม',
    blSubtitle: 'CONSOLIDATED BILLING STATEMENT',
    arRcpTitle: 'ใบเสร็จรับชำระหนี้ลูกหนี้การค้า',
    arRcpSubtitle: 'ACCOUNTS RECEIVABLE PAYMENT RECEIPT',
    cnTitle: 'ใบลดหนี้ / ใบรับคืนวัสดุ',
    cnSubtitle: 'CREDIT NOTE / PARTIAL RETURN',
    arRcpVatNotice:
      'หมายเหตุทางบัญชี: ภาษีมูลค่าเพิ่ม (VAT) ได้รับรู้ในใบกำกับภาษีต้นฉบับแล้ว เอกสารนี้เป็นหลักฐานการรับชำระหนี้เท่านั้น (ไม่คิด VAT ซ้ำซ้อน)',
    arRcpLegsHeading: 'ช่องทางการรับชำระเงิน (Split Legs)',
    arRcpInvoicesHeading: 'รายการใบแจ้งหนี้ที่ตัดชำระ',
    whtDeductedLabel: 'ภาษีหัก ณ ที่จ่าย (WHT)',
    whtCertRefLabel: 'เลขที่หนังสือรับรองหัก ณ ที่จ่าย',
    settlementDiscountLabel: 'ส่วนลดปิดยอดชำระ',
    totalSettledLabel: 'รวมยอดตัดหนี้ทั้งสิ้น',
    cashBankReceivedLabel: 'ยอดเงินสด/เงินโอนที่รับจริง',
    blColInvoiceNo: 'เลขที่ใบแจ้งหนี้ AR',
    blColReceiptNo: 'เลขที่บิลขาย',
    blColDueDate: 'ครบกำหนดชำระ',
    blColBilled: 'ยอดตั้งหนี้',
    blColBalance: 'ยอดค้างชำระ',
    cnReasonLabel: 'เหตุผลการคืนวัสดุ',
    cnRefundMethodLabel: 'วิธีการคืนเงิน / ลดหนี้',
    cnApproverLabel: 'ผู้อนุมัติ (Manager)',
    cnConditionCol: 'สภาพสินค้า',
    sigPreparedBy: 'ผู้จัดทำเอกสาร',
    sigApprovedBy: 'ผู้อนุมัติ',
    sigCustomer: 'ลูกค้า / ผู้สั่งซื้อ',
    sigPicker: 'พนักงานจัดของลานวัสดุ',
    sigDriver: 'พนักงานขับรถขนส่ง',
    sigReceiver: 'ผู้รับวัสดุหน้างาน (ตรวจรับครบถ้วน)',
    sigCollector: 'ผู้รับเงิน',
    sigPayer: 'ผู้ชำระเงิน',
    dateLine: 'วันที่ ....../....../..........',
    cutPrefix: 'สั่งตัด:',
    serialPrefix: 'S/N·Lot:',
    warrantyPrefix: 'ประกันถึง:',
    tintPrefix: 'สูตรสี:',
  };
}

function formatTierLabel(tier: string, s: A4LocaleStrings): string {
  if (tier === 'CONTRACTOR') return s.tierContractor;
  if (tier === 'WHOLESALE') return s.tierWholesale;
  return s.tierRetail;
}

function formatTermsLabel(terms: string, s: A4LocaleStrings): string {
  if (terms === 'DEPOSIT') return s.termsDeposit;
  if (terms === 'CREDIT_AR') return s.termsCreditAr;
  return s.termsFull;
}

function formatMethodLabel(method: string, s: A4LocaleStrings): string {
  if (method === 'CASH') return s.methodCash;
  if (method === 'PROMPTPAY_QR') return s.methodQr;
  if (method === 'CARD') return s.methodCard;
  if (method === 'BANK_TRANSFER') return s.methodBankTransfer;
  if (method === 'AR_CREDIT_OFFSET') return s.methodArOffset;
  return method;
}

function formatBranchText(branchCode: string | undefined, s: A4LocaleStrings): string {
  const code = (branchCode ?? '').trim();
  if (!code || code === '00000') return `${s.headOffice} (00000)`;
  return `${s.branchLabel} ${code}`;
}

async function generateOptionalQrDataUrl(payload?: string): Promise<string> {
  if (!payload || !payload.trim()) return '';
  try {
    return await QRCode.toDataURL(payload.trim(), {
      width: 168,
      margin: 1,
      errorCorrectionLevel: 'M',
    });
  } catch {
    return '';
  }
}

function renderSignatureStrip(roles: readonly string[], dateLine: string): string {
  return `
    <section class="sig-grid" style="grid-template-columns: repeat(${roles.length}, minmax(0, 1fr));">
      ${roles
        .map(
          (label) => `
        <div class="sig-box">
          <div class="sig-line"></div>
          <div class="sig-role">${escHtml(label)}</div>
          <div class="sig-date">${escHtml(dateLine)}</div>
        </div>`
        )
        .join('')}
    </section>
  `;
}

export async function renderConstructionA4DocumentHtml(
  req: ConstructionA4RenderRequest
): Promise<string> {
  const { store } = req;
  const s = getA4Strings(store.locale, store.countryCode);
  const money = (satang: number) => formatMoney(satang, store.currencyCode);
  const vatPct = formatVatRatePercent(store.vatRateBps);

  const paymentQrDataUrl =
    'paymentQrPayload' in req ? await generateOptionalQrDataUrl(req.paymentQrPayload) : '';

  let docTitle = '';
  let docSubtitle = '';
  let docNo = '';
  let docDate = '';
  let isReversal = false;
  let metaRowsHtml = '';
  let customerBlockHtml = '';
  let bodyContentHtml = '';
  let notesText = '';
  let signatures: string[] = [s.sigPreparedBy, s.sigApprovedBy, s.sigCustomer];

  const renderCustomerCard = (cust: ConstructionA4CustomerInfo): string => {
    const lines: string[] = [
      `<div class="cust-name">${escHtml(cust.name || s.walkInCustomer)}${cust.code ? ` <span class="muted">(${escHtml(cust.code)})</span>` : ''}</div>`,
    ];
    if (cust.taxId) {
      lines.push(
        `<div><strong>${escHtml(s.taxIdLabel)}:</strong> ${escHtml(cust.taxId)} &nbsp;|&nbsp; ${escHtml(formatBranchText(cust.branchCode, s))}</div>`
      );
    }
    if (cust.billingAddress) {
      lines.push(`<div>${escHtml(cust.billingAddress)}</div>`);
    }
    if (cust.projectName || cust.projectCode) {
      lines.push(
        `<div><strong>${escHtml(s.projectSiteLabel)}:</strong> ${escHtml([cust.projectCode, cust.projectName].filter(Boolean).join(' — '))}</div>`
      );
    }
    if (cust.siteAddress) {
      lines.push(
        `<div><strong>${escHtml(s.siteAddressLabel)}:</strong> ${escHtml(cust.siteAddress)}</div>`
      );
    }
    if (cust.phone) {
      lines.push(`<div><strong>${escHtml(s.phoneLabel)}:</strong> ${escHtml(cust.phone)}</div>`);
    }
    return lines.join('\n');
  };

  if (req.formKind === 'QT') {
    const q = req.quotation;
    docTitle = s.qtTitle;
    docSubtitle = s.qtSubtitle;
    docNo = q.quoteNumber;
    docDate = formatIsoDateShort(q.createdAt);
    notesText = q.notes;
    customerBlockHtml = renderCustomerCard({
      name: req.customer?.name || q.customerNameSnapshot || s.walkInCustomer,
      code: req.customer?.code,
      taxId: req.customer?.taxId,
      branchCode: req.customer?.branchCode,
      phone: req.customer?.phone,
      billingAddress: req.customer?.billingAddress,
      siteAddress: q.siteAddress || req.customer?.siteAddress,
      projectName: q.projectNameSnapshot || req.customer?.projectName,
      projectCode: req.customer?.projectCode,
    });
    metaRowsHtml = `
      <tr><th>${escHtml(s.docNoLabel)}</th><td class="mono bold">${escHtml(q.quoteNumber)}</td></tr>
      <tr><th>${escHtml(s.docDateLabel)}</th><td>${escHtml(docDate)}</td></tr>
      <tr><th>${escHtml(s.validUntilLabel)}</th><td>${escHtml(formatIsoDateShort(q.validUntilIso))}</td></tr>
      <tr><th>${escHtml(s.priceTierLabel)}</th><td>${escHtml(formatTierLabel(q.priceTierApplied, s))}</td></tr>
      ${q.estimatedWeightGrams > 0 ? `<tr><th>${escHtml(s.totalWeightLabel)}</th><td>${escHtml(formatWeightLocalized(q.estimatedWeightGrams, store.locale))}</td></tr>` : ''}
    `;
    const rowsHtml = q.items
      .map((item, idx) => {
        const subNotes: string[] = [];
        if (item.cutInstructions) subNotes.push(`${s.cutPrefix} ${item.cutInstructions}`);
        if (item.cuttingFeeSatang > 0) subNotes.push(`+${money(item.cuttingFeeSatang)}`);
        if (item.notes) subNotes.push(item.notes);
        return `
          <tr>
            <td class="center">${idx + 1}</td>
            <td>
              <div class="bold">${escHtml(item.itemName)}${formatPrintableVariantSuffix(item.variantName)}</div>
              <div class="sub mono">${escHtml(item.sku)}</div>
              ${subNotes.length > 0 ? `<div class="sub">${escHtml(subNotes.join(' · '))}</div>` : ''}
            </td>
            <td class="right mono">${escHtml(formatMilliUnitsToQtyString(item.soldQtyMilli, item.soldUomName))}</td>
            <td class="right mono">${escHtml(money(item.soldUnitPriceSatang))}</td>
            <td class="right mono bold">${escHtml(money(item.lineTotalSatang))}</td>
          </tr>`;
      })
      .join('\n');

    const netBeforeTax = Math.max(0, q.totalSatang - q.taxSatang);
    const qtMerchandiseSubtotal = Math.max(
      0,
      q.subtotalSatang - q.cuttingFeeTotalSatang - (q.deliveryFeeTaxable ? q.deliveryFeeSatang : 0)
    );
    const qtVatRowLabel =
      q.taxMode === 'NONE' ? s.vatExemptLabel : `${s.vatLabel} (${vatPct})`;
    bodyContentHtml = `
      <table class="doc-table">
        <thead>
          <tr>
            <th class="center" style="width:36px">${escHtml(s.colNo)}</th>
            <th>${escHtml(s.colItem)}</th>
            <th class="right" style="width:105px">${escHtml(s.colQty)}</th>
            <th class="right" style="width:110px">${escHtml(s.colUnitPrice)}</th>
            <th class="right" style="width:120px">${escHtml(s.colAmount)}</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <div class="summary-wrap">
        <div class="summary-left">
          ${paymentQrDataUrl ? `<div class="qr-box"><img src="${paymentQrDataUrl}" alt="QR" /><div class="qr-caption">${escHtml(s.qrScanTitle)}</div></div>` : ''}
        </div>
        <table class="totals-table">
          <tr><th>${escHtml(s.subtotalLabel)}</th><td class="right mono">${escHtml(money(qtMerchandiseSubtotal))}</td></tr>
          ${q.cuttingFeeTotalSatang > 0 ? `<tr><th>${escHtml(s.cuttingFeeLabel)}</th><td class="right mono">${escHtml(money(q.cuttingFeeTotalSatang))}</td></tr>` : ''}
          ${q.discountSatang > 0 ? `<tr><th>${escHtml(s.discountLabel)}</th><td class="right mono">-${escHtml(money(q.discountSatang))}</td></tr>` : ''}
          ${q.deliveryFeeSatang > 0 ? `<tr><th>${escHtml(q.deliveryFeeTaxable ? s.deliveryFeeTaxableLabel : s.deliveryFeeExemptLabel)}</th><td class="right mono">${escHtml(money(q.deliveryFeeSatang))}</td></tr>` : ''}
          <tr><th>${escHtml(s.netBeforeVatLabel)}</th><td class="right mono">${escHtml(money(netBeforeTax))}</td></tr>
          <tr><th>${escHtml(qtVatRowLabel)}</th><td class="right mono">${escHtml(money(q.taxSatang))}</td></tr>
          <tr class="grand-row"><th>${escHtml(s.grandTotalLabel)}</th><td class="right mono">${escHtml(money(q.totalSatang))}</td></tr>
        </table>
      </div>
    `;
  } else if (req.formKind === 'INV') {
    const o = req.order;
    const cs = o.constructionMeta ?? o.constructionSummary ?? null;
    docTitle = s.invTitle;
    docSubtitle = s.invSubtitle;
    docNo = cs?.fullTaxInvoiceNo || o.abbTaxInvoiceNo || o.receiptNumber;
    docDate = formatIsoDateShort(o.createdAt);
    customerBlockHtml = renderCustomerCard({
      name: req.customer?.name || cs?.customerNameSnapshot || s.walkInCustomer,
      code: req.customer?.code,
      taxId: req.customer?.taxId || cs?.customerTaxIdSnapshot || undefined,
      branchCode: req.customer?.branchCode || cs?.customerBranchCodeSnapshot || undefined,
      phone: req.customer?.phone,
      billingAddress: req.customer?.billingAddress || cs?.customerAddressSnapshot || undefined,
      siteAddress: cs?.siteAddress || req.customer?.siteAddress,
      projectName: cs?.projectNameSnapshot || req.customer?.projectName,
      projectCode: req.customer?.projectCode,
    });
    metaRowsHtml = `
      <tr><th>${escHtml(s.docNoLabel)}</th><td class="mono bold">${escHtml(docNo)}</td></tr>
      <tr><th>${escHtml(s.refDocLabel)}</th><td class="mono">${escHtml(o.receiptNumber)}</td></tr>
      <tr><th>${escHtml(s.docDateLabel)}</th><td>${escHtml(docDate)}</td></tr>
      ${cs ? `<tr><th>${escHtml(s.paymentTermsLabel)}</th><td>${escHtml(formatTermsLabel(cs.paymentTermsMode, s))}</td></tr>` : ''}
      ${cs && cs.totalWeightGrams > 0 ? `<tr><th>${escHtml(s.totalWeightLabel)}</th><td>${escHtml(formatWeightLocalized(cs.totalWeightGrams, store.locale))}</td></tr>` : ''}
    `;

    const rowsHtml = o.lines
      .map((line, idx) => {
        const displayQty = line.soldQtyMilli ?? line.quantityMilli;
        const displayUom = line.soldUomName || line.unitName;
        const displayPrice = line.soldUnitPriceSatang ?? line.unitPriceSatang;
        const tags: string[] = [];
        if (line.cutInstructions) tags.push(`${s.cutPrefix} ${line.cutInstructions}`);
        if (line.cuttingFeeSatang && line.cuttingFeeSatang > 0) {
          tags.push(`${s.cuttingFeeLabel} ${money(line.cuttingFeeSatang)}`);
        }
        if (line.serialOrLotTag) tags.push(`${s.serialPrefix} ${line.serialOrLotTag}`);
        if (line.warrantyUntilIso) tags.push(`${s.warrantyPrefix} ${formatIsoDateShort(line.warrantyUntilIso)}`);
        if (line.tintFormulaCode) tags.push(`${s.tintPrefix} ${line.tintFormulaCode}`);
        return `
          <tr>
            <td class="center">${idx + 1}</td>
            <td>
              <div class="bold">${escHtml(line.itemName)}</div>
              ${tags.length > 0 ? `<div class="sub">${escHtml(tags.join(' · '))}</div>` : ''}
            </td>
            <td class="right mono">${escHtml(formatMilliUnitsToQtyString(displayQty, displayUom))}</td>
            <td class="right mono">${escHtml(money(displayPrice))}</td>
            <td class="right mono bold">${escHtml(money(line.lineTotalSatang))}</td>
          </tr>`;
      })
      .join('\n');

    const invMerchandiseSubtotal = cs
      ? cs.merchandiseSubtotalSatang
      : Math.max(0, o.subtotalSatang);
    const invVatRowLabel =
      o.taxMode === 'NONE' ? s.vatExemptLabel : `${s.vatLabel} (${vatPct})`;
    const paidTodaySatang =
      o.payments && o.payments.length > 0
        ? o.payments.reduce((sum, p) => sum + Number(p.amountSatang ?? 0), 0)
        : cs && cs.paymentTermsMode === 'CREDIT_AR'
          ? 0
          : cs && typeof cs.arBalanceSatang === 'number' && cs.arBalanceSatang > 0
            ? Math.max(0, o.totalSatang - cs.arBalanceSatang)
            : o.totalSatang;
    const arRemainingSatang = Math.max(0, o.totalSatang - paidTodaySatang);
    const showTermsBreakdown =
      Boolean(cs && cs.paymentTermsMode !== 'IMMEDIATE') || arRemainingSatang > 0;

    bodyContentHtml = `
      <table class="doc-table">
        <thead>
          <tr>
            <th class="center" style="width:36px">${escHtml(s.colNo)}</th>
            <th>${escHtml(s.colItem)}</th>
            <th class="right" style="width:105px">${escHtml(s.colQty)}</th>
            <th class="right" style="width:110px">${escHtml(s.colUnitPrice)}</th>
            <th class="right" style="width:120px">${escHtml(s.colAmount)}</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <div class="summary-wrap">
        <div class="summary-left">
          ${paymentQrDataUrl ? `<div class="qr-box"><img src="${paymentQrDataUrl}" alt="QR" /><div class="qr-caption">${escHtml(s.qrScanTitle)}</div></div>` : ''}
        </div>
        <table class="totals-table">
          <tr><th>${escHtml(s.subtotalLabel)}</th><td class="right mono">${escHtml(money(invMerchandiseSubtotal))}</td></tr>
          ${cs && cs.cuttingFeeTotalSatang > 0 ? `<tr><th>${escHtml(s.cuttingFeeLabel)}</th><td class="right mono">${escHtml(money(cs.cuttingFeeTotalSatang))}</td></tr>` : ''}
          ${o.discountSatang > 0 ? `<tr><th>${escHtml(s.discountLabel)}</th><td class="right mono">-${escHtml(money(o.discountSatang))}</td></tr>` : ''}
          ${cs && cs.deliveryFeeSatang > 0 ? `<tr><th>${escHtml(cs.deliveryFeeTaxable ? s.deliveryFeeTaxableLabel : s.deliveryFeeExemptLabel)}</th><td class="right mono">${escHtml(money(cs.deliveryFeeSatang))}</td></tr>` : ''}
          <tr><th>${escHtml(s.netBeforeVatLabel)}</th><td class="right mono">${escHtml(money(o.netBeforeTaxSatang))}</td></tr>
          <tr><th>${escHtml(invVatRowLabel)}</th><td class="right mono">${escHtml(money(o.taxSatang))}</td></tr>
          <tr class="grand-row"><th>${escHtml(s.grandTotalLabel)}</th><td class="right mono">${escHtml(money(o.totalSatang))}</td></tr>
          ${showTermsBreakdown ? `<tr><th>${escHtml(s.paidTodayLabel)}</th><td class="right mono">${escHtml(money(paidTodaySatang))}</td></tr><tr><th>${escHtml(s.arRemainingLabel)}</th><td class="right mono bold">${escHtml(money(arRemainingSatang))}</td></tr>` : ''}
        </table>
      </div>
    `;
    signatures = [s.sigCollector, s.sigApprovedBy, s.sigCustomer];
  } else if (req.formKind === 'DN') {
    const d = req.delivery;
    docTitle = s.dnTitle;
    docSubtitle = s.dnSubtitle;
    docNo = d.deliveryNumber;
    docDate = formatIsoDateShort(d.createdAt);
    notesText = d.notes;
    customerBlockHtml = renderCustomerCard({
      name: req.customer?.name || d.customerName || s.walkInCustomer,
      code: req.customer?.code,
      phone: req.customer?.phone,
      siteAddress: d.siteAddress || req.customer?.siteAddress,
      projectName: d.projectName || req.customer?.projectName,
      projectCode: req.customer?.projectCode,
    });
    metaRowsHtml = `
      <tr><th>${escHtml(s.docNoLabel)}</th><td class="mono bold">${escHtml(d.deliveryNumber)}</td></tr>
      <tr><th>${escHtml(s.refDocLabel)}</th><td class="mono">${escHtml(req.referenceDocNo || d.receiptNumber)}</td></tr>
      <tr><th>${escHtml(s.tripLabel)}</th><td class="mono bold">#${escHtml(d.tripSequence)}</td></tr>
      <tr><th>${escHtml(s.docDateLabel)}</th><td>${escHtml(docDate)}</td></tr>
      ${d.driverOrPlate ? `<tr><th>${escHtml(s.driverPlateLabel)}</th><td>${escHtml(d.driverOrPlate)}</td></tr>` : ''}
      <tr><th>${escHtml(s.totalWeightLabel)}</th><td class="bold">${escHtml(formatWeightLocalized(d.tripWeightGrams, store.locale))}</td></tr>
    `;

    const rowsHtml = d.items
      .map(
        (item, idx) => `
          <tr>
            <td class="center">${idx + 1}</td>
            <td>
              <div class="bold">${escHtml(item.itemName)}${formatPrintableVariantSuffix(item.variantName)}</div>
              <div class="sub mono">${escHtml(item.sku)}</div>
              ${item.cutInstructionsSnapshot ? `<div class="sub bold">${escHtml(s.cutPrefix)} ${escHtml(item.cutInstructionsSnapshot)}</div>` : ''}
            </td>
            <td class="mono">${escHtml(item.binLocationSnapshot || '-')}</td>
            <td class="right mono bold">${escHtml(formatMilliUnitsToQtyString(item.deliveredSoldQtyMilli, item.soldUomName))}</td>
          </tr>`
      )
      .join('\n');

    bodyContentHtml = `
      <table class="doc-table">
        <thead>
          <tr>
            <th class="center" style="width:36px">${escHtml(s.colNo)}</th>
            <th>${escHtml(s.colItem)}</th>
            <th style="width:150px">${escHtml(s.colBinOrRef)}</th>
            <th class="right" style="width:130px">${escHtml(s.colQty)}</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    `;
    signatures = [s.sigPicker, s.sigDriver, s.sigReceiver];
  } else if (req.formKind === 'BL') {
    const b = req.statement;
    docTitle = s.blTitle;
    docSubtitle = s.blSubtitle;
    docNo = b.statementNumber;
    docDate = formatIsoDateShort(b.issueDateIso);
    notesText = b.notes;
    customerBlockHtml = renderCustomerCard({
      name: req.customer?.name || b.customerName,
      code: req.customer?.code,
      taxId: req.customer?.taxId || b.customerTaxId || undefined,
      branchCode: req.customer?.branchCode,
      phone: req.customer?.phone,
      billingAddress: req.customer?.billingAddress || b.customerAddress || undefined,
      projectName: b.projectName || req.customer?.projectName,
      projectCode: req.customer?.projectCode,
    });
    const blStatusText =
      b.status === 'SETTLED'
        ? s.statusSettled
        : b.status === 'CANCELLED'
          ? s.statusVoided
          : s.statusIssued;
    metaRowsHtml = `
      <tr><th>${escHtml(s.docNoLabel)}</th><td class="mono bold">${escHtml(b.statementNumber)}</td></tr>
      <tr><th>${escHtml(s.docDateLabel)}</th><td>${escHtml(docDate)}</td></tr>
      <tr><th>${escHtml(s.dueDateLabel)}</th><td class="bold">${escHtml(formatIsoDateShort(b.dueDateIso))}</td></tr>
      <tr><th>${escHtml(s.statusLabel)}</th><td class="bold">${escHtml(blStatusText)}</td></tr>
    `;

    const rowsHtml = b.items
      .map(
        (item, idx) => `
          <tr>
            <td class="center">${idx + 1}</td>
            <td class="mono bold">${escHtml(item.invoiceNumber)}</td>
            <td class="mono">${escHtml(item.salesOrderReceiptNo)}</td>
            <td class="center">${escHtml(formatIsoDateShort(item.dueDateIso))}</td>
            <td class="right mono">${escHtml(money(item.billedSatang))}</td>
            <td class="right mono bold">${escHtml(money(item.snapshotBalanceSatang))}</td>
          </tr>`
      )
      .join('\n');

    bodyContentHtml = `
      <table class="doc-table">
        <thead>
          <tr>
            <th class="center" style="width:36px">${escHtml(s.colNo)}</th>
            <th>${escHtml(s.blColInvoiceNo)}</th>
            <th>${escHtml(s.blColReceiptNo)}</th>
            <th class="center" style="width:95px">${escHtml(s.blColDueDate)}</th>
            <th class="right" style="width:115px">${escHtml(s.blColBilled)}</th>
            <th class="right" style="width:120px">${escHtml(s.blColBalance)}</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <div class="summary-wrap">
        <div class="summary-left">
          ${paymentQrDataUrl ? `<div class="qr-box"><img src="${paymentQrDataUrl}" alt="QR" /><div class="qr-caption">${escHtml(s.qrScanTitle)}</div></div>` : ''}
        </div>
        <table class="totals-table">
          <tr class="grand-row"><th>${escHtml(s.grandTotalLabel)}</th><td class="right mono">${escHtml(money(b.totalBalanceSatang))}</td></tr>
        </table>
      </div>
    `;
    signatures = [s.sigPreparedBy, s.sigApprovedBy, s.sigCustomer];
  } else if (req.formKind === 'AR_RCP') {
    const p = req.payment;
    docTitle = s.arRcpTitle;
    docSubtitle = s.arRcpSubtitle;
    docNo = p.arReceiptNumber;
    docDate = formatIsoDateShort(p.createdAt);
    isReversal = p.entryKind === 'REVERSAL';
    notesText = p.notes;
    customerBlockHtml = renderCustomerCard({
      name: req.customer?.name || p.customerName,
      code: req.customer?.code,
      taxId: req.customer?.taxId,
      branchCode: req.customer?.branchCode,
      phone: req.customer?.phone,
      billingAddress: req.customer?.billingAddress,
    });
    metaRowsHtml = `
      <tr><th>${escHtml(s.docNoLabel)}</th><td class="mono bold">${escHtml(p.arReceiptNumber)}</td></tr>
      <tr><th>${escHtml(s.docDateLabel)}</th><td>${escHtml(docDate)}</td></tr>
      ${p.whtCertificateRef ? `<tr><th>${escHtml(s.whtCertRefLabel)}</th><td class="mono">${escHtml(p.whtCertificateRef)}</td></tr>` : ''}
    `;

    const allocRows = p.allocations
      .map(
        (alloc, idx) => `
          <tr>
            <td class="center">${idx + 1}</td>
            <td class="mono bold">${escHtml(alloc.invoiceNumber)}</td>
            <td class="right mono">${escHtml(money(alloc.whtShareSatang))}</td>
            <td class="right mono">${escHtml(money(alloc.discountShareSatang))}</td>
            <td class="right mono bold">${escHtml(money(alloc.allocatedSatang))}</td>
          </tr>`
      )
      .join('\n');

    const legsHtml = p.legs
      .map(
        (leg) =>
          `<li><span class="bold">${escHtml(formatMethodLabel(leg.paymentMethod, s))}:</span> <span class="mono">${escHtml(money(leg.amountSatang))}</span></li>`
      )
      .join('\n');

    bodyContentHtml = `
      <div class="section-heading">${escHtml(s.arRcpInvoicesHeading)}</div>
      <table class="doc-table">
        <thead>
          <tr>
            <th class="center" style="width:36px">${escHtml(s.colNo)}</th>
            <th>${escHtml(s.blColInvoiceNo)}</th>
            <th class="right" style="width:115px">${escHtml(s.whtDeductedLabel)}</th>
            <th class="right" style="width:115px">${escHtml(s.settlementDiscountLabel)}</th>
            <th class="right" style="width:125px">${escHtml(s.colAmount)}</th>
          </tr>
        </thead>
        <tbody>${allocRows}</tbody>
      </table>
      <div class="summary-wrap">
        <div class="summary-left">
          <div class="legs-card">
            <div class="bold" style="margin-bottom:4px">${escHtml(s.arRcpLegsHeading)}</div>
            ${p.legs.length > 0 ? `<ul class="legs-list">${legsHtml}</ul>` : `<div class="muted">-</div>`}
          </div>
          <div class="notice-box">${escHtml(s.arRcpVatNotice)}</div>
        </div>
        <table class="totals-table">
          <tr><th>${escHtml(s.cashBankReceivedLabel)}</th><td class="right mono">${escHtml(money(p.cashOrBankReceivedSatang))}</td></tr>
          ${p.whtDeductedSatang !== 0 ? `<tr><th>${escHtml(s.whtDeductedLabel)}</th><td class="right mono">${escHtml(money(p.whtDeductedSatang))}</td></tr>` : ''}
          ${p.settlementDiscountSatang !== 0 ? `<tr><th>${escHtml(s.settlementDiscountLabel)}</th><td class="right mono">${escHtml(money(p.settlementDiscountSatang))}</td></tr>` : ''}
          <tr class="grand-row"><th>${escHtml(s.totalSettledLabel)}</th><td class="right mono">${escHtml(money(p.totalSettledSatang))}</td></tr>
        </table>
      </div>
    `;
    signatures = [s.sigCollector, s.sigPayer];
  } else {
    const cn = req.salesReturn;
    docTitle = s.cnTitle;
    docSubtitle = s.cnSubtitle;
    docNo = cn.creditNoteNumber;
    docDate = formatIsoDateShort(cn.createdAt);
    isReversal = cn.entryKind === 'REVERSAL';
    notesText = cn.reason;
    customerBlockHtml = renderCustomerCard({
      name: req.customer?.name || cn.customerName || s.walkInCustomer,
      code: req.customer?.code,
      taxId: req.customer?.taxId,
      branchCode: req.customer?.branchCode,
      phone: req.customer?.phone,
      billingAddress: req.customer?.billingAddress,
    });
    metaRowsHtml = `
      <tr><th>${escHtml(s.docNoLabel)}</th><td class="mono bold">${escHtml(cn.creditNoteNumber)}</td></tr>
      <tr><th>${escHtml(s.refDocLabel)}</th><td class="mono">${escHtml(req.referenceInvoiceNo || cn.originalTaxInvoiceNo || cn.originalReceiptNumber)}</td></tr>
      <tr><th>${escHtml(s.docDateLabel)}</th><td>${escHtml(docDate)}</td></tr>
      <tr><th>${escHtml(s.cnRefundMethodLabel)}</th><td>${escHtml(formatMethodLabel(cn.refundMethod, s))}</td></tr>
      <tr><th>${escHtml(s.cnApproverLabel)}</th><td>${escHtml(req.approverName || cn.authorizedByManagerId)}</td></tr>
    `;

    const rowsHtml = cn.items
      .map(
        (item, idx) => `
          <tr>
            <td class="center">${idx + 1}</td>
            <td>
              <div class="bold">${escHtml(item.itemName)}${formatPrintableVariantSuffix(item.variantName)}</div>
              <div class="sub mono">${escHtml(item.sku)}</div>
            </td>
            <td>${escHtml(item.returnCondition === 'DAMAGED' ? s.condDamaged : s.condResellable)}</td>
            <td class="right mono">${escHtml(formatMilliUnitsToQtyString(Math.abs(item.returnedSoldQtyMilli), item.soldUomName))}</td>
            <td class="right mono bold">${escHtml(money(item.netRefundLineSatang))}</td>
          </tr>`
      )
      .join('\n');

    bodyContentHtml = `
      <table class="doc-table">
        <thead>
          <tr>
            <th class="center" style="width:36px">${escHtml(s.colNo)}</th>
            <th>${escHtml(s.colItem)}</th>
            <th style="width:165px">${escHtml(s.cnConditionCol)}</th>
            <th class="right" style="width:105px">${escHtml(s.colQty)}</th>
            <th class="right" style="width:120px">${escHtml(s.colAmount)}</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <div class="summary-wrap">
        <div class="summary-left">
          <div class="notice-box"><strong>${escHtml(s.cnReasonLabel)}:</strong> ${escHtml(cn.reason)}</div>
        </div>
        <table class="totals-table">
          <tr><th>${escHtml(s.subtotalLabel)}</th><td class="right mono">${escHtml(money(cn.grossItemsReturnSatang))}</td></tr>
          ${cn.proratedBillDiscountSatang !== 0 ? `<tr><th>${escHtml(s.proratedDiscountLabel)}</th><td class="right mono">-${escHtml(money(Math.abs(cn.proratedBillDiscountSatang)))}</td></tr>` : ''}
          ${cn.restockingFeeSatang !== 0 ? `<tr><th>${escHtml(s.restockingFeeLabel)}</th><td class="right mono">-${escHtml(money(Math.abs(cn.restockingFeeSatang)))}</td></tr>` : ''}
          <tr><th>${escHtml(s.netBeforeVatLabel)}</th><td class="right mono">${escHtml(money(cn.subtotalRefundSatang))}</td></tr>
          <tr><th>${escHtml(s.vatLabel)} (${escHtml(vatPct)})</th><td class="right mono">${escHtml(money(cn.taxRefundSatang))}</td></tr>
          <tr class="grand-row"><th>${escHtml(s.grandTotalLabel)}</th><td class="right mono">${escHtml(money(cn.totalRefundSatang))}</td></tr>
        </table>
      </div>
    `;
    signatures = [s.sigPreparedBy, s.sigApprovedBy, s.sigCustomer];
  }

  const htmlLang = store.locale === 'lo' ? 'lo' : store.locale === 'en' ? 'en' : 'th';
  const branchText = formatBranchText(store.branchCode, s);
  const resolveFontUrl = (fontPath: string): string => {
    const resolved = resolveBackendAssetUrl(fontPath);
    if (resolved && /^https?:\/\//i.test(resolved)) return resolved;
    if (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null') {
      return `${window.location.origin}${fontPath}`;
    }
    return fontPath;
  };
  const laoFont400 = resolveFontUrl('/fonts/noto-sans-lao-400.woff2');
  const laoFont700 = resolveFontUrl('/fonts/noto-sans-lao-700.woff2');
  const thaiFont400 = resolveFontUrl('/fonts/noto-sans-thai-400.woff2');
  const thaiFont700 = resolveFontUrl('/fonts/noto-sans-thai-700.woff2');

  return `<!DOCTYPE html>
<html lang="${htmlLang}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escHtml(docNo)} — ${escHtml(docTitle)}</title>
  <style>
    @font-face {
      font-family: 'Noto Sans Lao';
      font-style: normal;
      font-weight: 400;
      font-display: swap;
      src: url('${escHtml(laoFont400)}') format('woff2');
    }
    @font-face {
      font-family: 'Noto Sans Lao';
      font-style: normal;
      font-weight: 700;
      font-display: swap;
      src: url('${escHtml(laoFont700)}') format('woff2');
    }
    @font-face {
      font-family: 'Noto Sans Thai';
      font-style: normal;
      font-weight: 400;
      font-display: swap;
      src: url('${escHtml(thaiFont400)}') format('woff2');
    }
    @font-face {
      font-family: 'Noto Sans Thai';
      font-style: normal;
      font-weight: 700;
      font-display: swap;
      src: url('${escHtml(thaiFont700)}') format('woff2');
    }
    @page { size: A4 portrait; margin: 12mm; }
    * { box-sizing: border-box; print-color-adjust: exact; -webkit-print-color-adjust: exact; }
    body {
      margin: 0;
      padding: 16px;
      background: #f1f5f9;
      color: #0f172a;
      font-family: 'Noto Sans Lao', 'Noto Sans Thai', 'Sarabun', 'Segoe UI', system-ui, sans-serif;
      font-size: 12px;
      line-height: 1.45;
    }
    .toolbar {
      max-width: 210mm;
      margin: 0 auto 14px;
      padding: 10px 14px;
      background: #0f172a;
      color: #ffffff;
      border-radius: 10px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .toolbar-title { font-weight: 700; font-size: 13px; }
    .toolbar-actions { display: flex; gap: 8px; }
    .btn {
      border: 1px solid #475569;
      background: #1e293b;
      color: #ffffff;
      border-radius: 8px;
      padding: 7px 14px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .btn-primary { background: #0d9488; border-color: #0d9488; }
    .sheet {
      max-width: 210mm;
      min-height: 273mm;
      margin: 0 auto;
      background: #ffffff;
      padding: 14mm 14mm 12mm;
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      display: flex;
      flex-direction: column;
      position: relative;
    }
    .reversal-banner {
      background: #fef2f2;
      border: 1.5px solid #dc2626;
      color: #991b1b;
      text-align: center;
      font-weight: 800;
      padding: 6px 10px;
      border-radius: 6px;
      margin-bottom: 10px;
      letter-spacing: 0.04em;
    }
    .doc-header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      border-bottom: 2px solid #0f172a;
      padding-bottom: 10px;
      margin-bottom: 12px;
    }
    .store-name { font-size: 18px; font-weight: 800; color: #0f172a; margin-bottom: 2px; }
    .store-meta { font-size: 11px; color: #334155; }
    .doc-badge { text-align: right; flex-shrink: 0; }
    .doc-title { font-size: 17px; font-weight: 800; color: #0f766e; }
    .doc-subtitle { font-size: 10px; font-weight: 700; color: #64748b; letter-spacing: 0.08em; }
    .info-grid {
      display: grid;
      grid-template-columns: 1.35fr 1fr;
      gap: 12px;
      margin-bottom: 14px;
    }
    .info-card {
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      padding: 8px 10px;
      background: #f8fafc;
    }
    .card-label {
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      color: #475569;
      margin-bottom: 4px;
      border-bottom: 1px solid #e2e8f0;
      padding-bottom: 2px;
    }
    .cust-name { font-size: 13px; font-weight: 700; color: #0f172a; margin-bottom: 2px; }
    .meta-table { width: 100%; border-collapse: collapse; font-size: 11px; }
    .meta-table th { text-align: left; color: #475569; font-weight: 600; padding: 2px 6px 2px 0; white-space: nowrap; }
    .meta-table td { text-align: right; padding: 2px 0; color: #0f172a; }
    .section-heading { font-size: 11px; font-weight: 700; color: #334155; margin: 4px 0 6px; }
    .doc-table { width: 100%; border-collapse: collapse; margin-bottom: 14px; }
    .doc-table thead { display: table-header-group; }
    .doc-table tr { break-inside: avoid; page-break-inside: avoid; }
    .doc-table th {
      background: #e2e8f0;
      color: #0f172a;
      font-size: 11px;
      font-weight: 700;
      padding: 6px 8px;
      text-align: left;
      border: 1px solid #475569;
      border-bottom: 2px solid #0f172a;
    }
    .doc-table td {
      padding: 6px 8px;
      border: 1px solid #cbd5e1;
      vertical-align: top;
      font-size: 11.5px;
    }
    .doc-table tbody tr:nth-child(even) { background: #f8fafc; }
    .summary-wrap {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      margin-bottom: 14px;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .summary-left { flex: 1; display: flex; flex-direction: column; gap: 8px; }
    .totals-table { width: 290px; border-collapse: collapse; flex-shrink: 0; }
    .totals-table th {
      text-align: left;
      padding: 4px 8px;
      font-size: 11.5px;
      color: #334155;
      border: 1px solid #cbd5e1;
      background: #f8fafc;
    }
    .totals-table td {
      padding: 4px 8px;
      font-size: 11.5px;
      border: 1px solid #cbd5e1;
    }
    .totals-table .grand-row th,
    .totals-table .grand-row td {
      background: #f0fdfa;
      color: #0f172a;
      font-size: 13px;
      font-weight: 800;
      border: 1.5px solid #0f766e;
    }
    .qr-box {
      display: inline-flex;
      flex-direction: column;
      align-items: center;
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      padding: 8px;
      width: fit-content;
    }
    .qr-box img { width: 110px; height: 110px; display: block; }
    .qr-caption { font-size: 10px; font-weight: 700; color: #334155; margin-top: 4px; text-align: center; }
    .legs-card { border: 1px solid #cbd5e1; border-radius: 6px; padding: 8px 10px; background: #f8fafc; }
    .legs-list { margin: 0; padding-left: 16px; font-size: 11px; }
    .notice-box {
      border: 1px solid #e2e8f0;
      background: #f8fafc;
      border-radius: 6px;
      padding: 7px 10px;
      font-size: 10.5px;
      color: #334155;
    }
    .notes-block {
      border: 1px dashed #cbd5e1;
      border-radius: 6px;
      padding: 7px 10px;
      font-size: 11px;
      margin-bottom: 14px;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .sig-grid {
      margin-top: auto;
      padding-top: 20px;
      display: grid;
      gap: 18px;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .sig-box { text-align: center; font-size: 11px; }
    .sig-line { border-bottom: 1px solid #64748b; height: 34px; margin-bottom: 5px; }
    .sig-role { font-weight: 700; color: #0f172a; }
    .sig-date { font-size: 10px; color: #64748b; margin-top: 2px; }
    .right { text-align: right !important; }
    .center { text-align: center !important; }
    .bold { font-weight: 700; }
    .mono { font-family: ui-monospace, 'Cascadia Mono', 'Consolas', monospace; font-variant-numeric: tabular-nums; }
    .sub { font-size: 10px; color: #475569; margin-top: 2px; }
    .muted { color: #64748b; font-weight: 500; }
    @media print {
      body { background: #ffffff; padding: 0; }
      .toolbar { display: none !important; }
      .sheet { border: none; border-radius: 0; padding: 0; min-height: auto; max-width: none; }
    }
  </style>
</head>
<body>
  <div class="toolbar no-print">
    <div class="toolbar-title">${escHtml(docNo)} · ${escHtml(docTitle)}</div>
    <div class="toolbar-actions">
      <button type="button" class="btn btn-primary" onclick="window.print()">${escHtml(s.printBtn)}</button>
      <button type="button" class="btn" onclick="window.close()">${escHtml(s.closeBtn)}</button>
    </div>
  </div>
  <main class="sheet">
    ${isReversal ? `<div class="reversal-banner">${escHtml(s.reversalBadge)}</div>` : ''}
    <header class="doc-header">
      <div>
        <div class="store-name">${escHtml(store.storeName)}</div>
        ${store.storeAddress ? `<div class="store-meta">${escHtml(store.storeAddress)}</div>` : ''}
        <div class="store-meta">
          <strong>${escHtml(s.taxIdLabel)}:</strong> ${escHtml(store.taxId || '-')} &nbsp;|&nbsp; ${escHtml(branchText)}
          ${store.rdPosRegNo ? ` &nbsp;|&nbsp; <strong>${escHtml(s.posRegLabel)}:</strong> ${escHtml(store.rdPosRegNo)}` : ''}
        </div>
        ${store.phone ? `<div class="store-meta"><strong>${escHtml(s.phoneLabel)}:</strong> ${escHtml(store.phone)}</div>` : ''}
      </div>
      <div class="doc-badge">
        <div class="doc-title">${escHtml(docTitle)}</div>
        <div class="doc-subtitle">${escHtml(docSubtitle)}</div>
      </div>
    </header>

    <section class="info-grid">
      <div class="info-card">
        <div class="card-label">${escHtml(s.customerSection)}</div>
        ${customerBlockHtml}
      </div>
      <div class="info-card">
        <div class="card-label">${escHtml(s.docInfoSection)}</div>
        <table class="meta-table">
          <tbody>${metaRowsHtml}</tbody>
        </table>
      </div>
    </section>

    ${bodyContentHtml}

    ${notesText && req.formKind !== 'CN' ? `<div class="notes-block"><strong>${escHtml(s.notesLabel)}:</strong> ${escHtml(notesText)}</div>` : ''}

    ${renderSignatureStrip(signatures, s.dateLine)}
  </main>
</body>
</html>`;
}

export async function openConstructionA4PrintWindow(
  req: ConstructionA4RenderRequest
): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  // Open popup synchronously inside user click gesture BEFORE async QR rendering to avoid popup blockers
  const printWin = window.open('', '_blank', 'width=960,height=840');
  try {
    const html = await renderConstructionA4DocumentHtml(req);
    if (!printWin) return false;
    printWin.document.open();
    printWin.document.write(html);
    printWin.document.close();
    return true;
  } catch (err) {
    if (printWin && !printWin.closed) {
      printWin.close();
    }
    throw err;
  }
}
