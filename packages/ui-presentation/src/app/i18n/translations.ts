/**
 * RUBE-STOCK-POS v3.1 Offline Multi-Language Translation Dictionary (`th` | `lo` | `en`)
 * Zero external runtime dependencies; bundled directly into the offline desktop UI.
 */

import type { LocaleCode } from '../../../../shared-contracts/src/currency.ts';

export type LocalizedTriple = Readonly<{
  th: string;
  lo: string;
  en: string;
}>;

export const UI_STRINGS = {
  // Navigation & App Shell
  'nav.pos': { th: 'หน้าขาย POS', lo: 'ໜ້າຂາຍ POS', en: 'POS Register' },
  'nav.kds': { th: 'จอครัว', lo: 'ຈໍຄົວ', en: 'Kitchen' },
  'nav.yardPicking': { th: 'จอลานจัดวัสดุ', lo: 'ຈໍລານຈັດວັດສະດຸ', en: 'Yard Picking' },
  'nav.warehouse': { th: 'คลังสินค้า & สั่งซื้อ', lo: 'ສາງສິນຄ້າ & ສັ່ງຊື້', en: 'Inventory' },
  'nav.bom': { th: 'สูตรวัตถุดิบ', lo: 'ສູດວັດຖຸດິບ', en: 'Recipes' },
  'nav.constructionAssemblies': { th: 'ชุดประกอบ / ผสมสี', lo: 'ຊຸດປະກອບ / ປະສົມສີ', en: 'Kits & Assemblies' },
  'nav.constructionDocs': { th: 'เสนอราคา / ส่งของ / คืน', lo: 'ສະເໜີລາຄາ / ສົ່ງເຄື່ອງ / ຄືນ', en: 'Quotes & Delivery' },
  'nav.constructionAr': { th: 'ลูกหนี้ผู้รับเหมา (AR)', lo: 'ລູກໜີ້ຜູ້ຮັບເໝົາ (AR)', en: 'Contractor AR' },
  'nav.shifts': { th: 'ปิดกะ & รายงาน', lo: 'ປິດກະ & ລາຍງານ', en: 'Shifts & Reports' },
  'nav.settings': { th: 'ตั้งค่าร้าน', lo: 'ຕັ້ງຄ່າຮ້ານ', en: 'Settings' },
  'nav.noOpenShift': { th: 'ยังไม่เปิดกะ', lo: 'ຍັງບໍ່ເປີດກະ', en: 'Shift Closed' },
  'nav.switchUser': { th: 'สลับพนักงาน / ล็อกหน้าจอ', lo: 'ປ່ຽນພະນັກງານ / ລັອກໜ້າຈໍ', en: 'Switch Staff / Lock' },
  'nav.lockedTerminal': { th: 'หน้าจอถูกล็อก', lo: 'ໜ້າຈໍຖືກລັອກ', en: 'Screen Locked' },
  'nav.loading': { th: 'กำลังเปิดระบบร้านค้า...', lo: 'ກຳລັງເປີດລະບົບຮ້ານຄ້າ...', en: 'Starting your store...' },
  'nav.printerReady': { th: 'พร้อมใช้งาน', lo: 'ພ້ອມໃຊ້ງານ', en: 'Ready' },
  'nav.printerOffline': { th: 'ยังไม่เชื่อมต่อ', lo: 'ຍັງບໍ່ເຊື່ອມຕໍ່', en: 'Offline' },
  'nav.printerLabel': { th: 'เครื่องพิมพ์', lo: 'ເຄື່ອງພິມ', en: 'Printer' },
  'nav.ledgerOk': { th: 'ยอดบัญชีและสต็อกถูกต้อง 100%', lo: 'ຍອດບັນຊີ ແລະ ສະຕັອກຖືກຕ້ອງ 100%', en: 'Books & stock balanced 100%' },
  'nav.ledgerErr': { th: 'ตรวจพบยอดสต็อกไม่ตรงกัน', lo: 'ກວດພົບຍອດສະຕັອກບໍ່ຕົງກັນ', en: 'Stock mismatch detected' },
  'nav.shortcuts': {
    th: 'คีย์ลัด: F2 ค้นหา · F4 ตัวคูณ · F8 พักบิล · F9 ส่วนลด · F10 แยกจ่าย/เลือกชำระ · F12 รับเงินสดด่วน',
    lo: 'ຄີລັດ: F2 ຄົ້ນຫາ · F4 ຕົວຄູນ · F8 ພັກບິນ · F9 ສ່ວນຫຼຸດ · F10 ຊຳລະ/ແຍກຈ່າຍ · F12 ຮັບເງິນສົດດ່ວນ',
    en: 'Keys: F2 Search · F4 Qty · F8 Hold · F9 Discount · F10 Pay/Split · F12 Quick Cash',
  },
  'nav.taxIdPrefix.TH': { th: 'เลขผู้เสียภาษี', lo: 'ເລກຜູ້ເສຍພາສີ', en: 'Tax ID' },
  'nav.taxIdPrefix.LA': { th: 'เลข TIN', lo: 'ເລກ TIN', en: 'TIN' },

  // Country & Language Labels
  'country.TH': { th: 'ประเทศไทย (THB ฿ · VAT 7%)', lo: 'ປະເທດໄທ (THB ฿ · VAT 7%)', en: 'Thailand (THB ฿ · VAT 7%)' },
  'country.LA': { th: 'สปป.ลาว (LAK ₭ · ອມພ 10%)', lo: 'ສປປ.ລາວ (LAK ₭ · ອມພ 10%)', en: 'Lao PDR (LAK ₭ · VAT 10%)' },
  'currency.unit.THB': { th: 'บาท', lo: 'ບາດ', en: 'THB' },
  'currency.unit.LAK': { th: 'กีบ', lo: 'ກີບ', en: 'LAK' },
  'locale.th': { th: 'ไทย', lo: 'ໄທ (TH)', en: 'Thai' },
  'locale.lo': { th: 'ລາວ (Lao)', lo: 'ລາວ', en: 'Lao' },
  'locale.en': { th: 'English', lo: 'ອັງກິດ (EN)', en: 'English' },

  // POS Register
  'pos.tab.catalog': { th: 'รายการขาย', lo: 'ລາຍການຂາຍ', en: 'Catalog' },
  'pos.tab.retailTable': { th: 'ตารางสแกนด่วน', lo: 'ຕາຕະລາງສະແກນດ່ວນ', en: 'Fast Scan Grid' },
  'pos.tab.heldBills': { th: 'บิลพักไว้', lo: 'ບິນພັກໄວ້', en: 'Held Bills' },
  'pos.tab.history': { th: 'ใบเสร็จย้อนหลัง', lo: 'ໃບບິນຍ້ອນຫຼັງ', en: 'Receipts' },
  'pos.searchPlaceholder': {
    th: 'ยิงบาร์โค้ด (ป้องกันคีย์ไทย/ลาวอัตโนมัติ) หรือพิมพ์ชื่อสินค้า / SKU... (กด F2)',
    lo: 'ຍິງບາໂຄດ (ປ້ອງກັນຄີລາວ/ໄທອັດຕະໂນມັດ) ຫຼື ພິມຊື່ສິນຄ້າ / SKU... (ກົດ F2)',
    en: 'Scan barcode (auto layout guard) or search item / SKU... (F2)',
  },
  'pos.allItems': { th: 'รายการขายทั้งหมด', lo: 'ສິນຄ້າທັງໝົດ', en: 'All Items' },
  'pos.qtyMultiplier': { th: 'ตัวคูณสแกน (F4):', lo: 'ຕົວຄູນສະແກນ (F4):', en: 'Scan Qty (F4):' },
  'pos.netPayable': { th: 'ยอดชำระสุทธิ', lo: 'ຍອດຊຳລະສຸດທິ', en: 'Net Total' },
  'pos.itemsUnit': { th: 'รายการ', lo: 'ລາຍການ', en: 'items' },
  'pos.subtotal': { th: 'ยอดรวมสินค้า (Subtotal)', lo: 'ລວມລາຄາສິນຄ້າ (Subtotal)', en: 'Subtotal' },
  'pos.discount': { th: 'ส่วนลด (F9)', lo: 'ສ່ວນຫຼຸດ (F9)', en: 'Discount (F9)' },
  'pos.cashRounding': { th: 'ปัดเศษเงินสด', lo: 'ປັດເສດເງິນສົດ', en: 'Cash Rounding' },
  'pos.readyForOrder': { th: 'พร้อมรับรายการขายใหม่', lo: 'ພ້ອມຮັບລາຍການຂາຍໃໝ່', en: 'Ready for New Order' },
  'pos.readyForOrderHint': {
    th: 'แตะเลือกสินค้าด้านซ้าย หรือยิงบาร์โค้ดเข้าสู่รายการขายทันที',
    lo: 'ແຕະເລືອກສິນຄ້າດ້ານຊ້າຍ ຫຼື ຍິງບາໂຄດເຂົ້າລາຍການຂາຍທັນທີ',
    en: 'Tap an item on the left or scan a barcode to add it immediately',
  },
  'pos.payButton': { th: 'ชำระเงิน / แยกจ่าย', lo: 'ຊຳລະເງິນ / ແຍກຈ່າຍ', en: 'Checkout / Split' },
  'pos.quickCash': { th: 'รับเงินสดด่วน (F12)', lo: 'ຮັບເງິນສົດດ່ວນ (F12)', en: 'Quick Cash (F12)' },
  'pos.splitPay': { th: 'แยกจ่าย (เงินสด + QR/บัตร)', lo: 'ແຍກຈ່າຍ (ເງິນສົດ + QR/ບັດ)', en: 'Split Pay' },
  'pos.holdBill': { th: 'พักบิล (F8)', lo: 'ພັກບິນ (F8)', en: 'Hold (F8)' },
  'pos.clearCart': { th: 'ล้างบิล', lo: 'ລ້າງບິນ', en: 'Clear' },
  'pos.qrLabel.TH': { th: 'Thai QR / PromptPay', lo: 'Thai QR / PromptPay', en: 'Thai QR / PromptPay' },
  'pos.qrLabel.LA': { th: 'LAOQR / OnePay', lo: 'LAOQR / OnePay', en: 'LAOQR / OnePay' },
  'pos.cashTab': { th: 'เงินสด (Cash)', lo: 'ເງິນສົດ (Cash)', en: 'Cash' },
  'pos.cardTab': { th: 'บัตร / EDC', lo: 'ບັດ / EDC', en: 'Card / EDC' },
  'pos.splitTab': { th: 'แยกจ่าย (Split)', lo: 'ແຍກຈ່າຍ (Split)', en: 'Split Tender' },
  'pos.exactAmount': { th: 'รับพอดี', lo: 'ຮັບພໍດີ', en: 'Exact' },
  'pos.changeLabel': { th: 'เงินทอน', lo: 'ເງິນທອນ', en: 'Change' },
  'pos.receivedCash': { th: 'รับเงินสดจากลูกค้า', lo: 'ຮັບເງິນສົດຈາກລູກຄ້າ', en: 'Cash Tendered' },
  'pos.confirmPayCash': { th: 'ยืนยันรับเงินสด & พิมพ์ใบเสร็จ', lo: 'ຢືນຢັນຮັບເງິນສົດ & ພິມໃບບິນ', en: 'Confirm Cash & Print' },
  'pos.confirmPayQr': { th: 'ยืนยันรับเงินโอน QR & พิมพ์ใบเสร็จ', lo: 'ຢືນຢັນຮັບເງິນໂອນ QR & ພິມໃບບິນ', en: 'Confirm QR Payment & Print' },
  'pos.confirmPayCard': { th: 'ยืนยันชำระด้วยบัตร & พิมพ์ใบเสร็จ', lo: 'ຢືນຢັນຊຳລະດ້ວຍບັດ & ພິມໃບບິນ', en: 'Confirm Card & Print' },
  'pos.halfBill': { th: 'ครึ่งบิล', lo: 'ເຄິ່ງບິນ', en: 'Half Bill' },
  'pos.orderType.RETAIL': { th: 'ขายปลีกหน้าร้าน (Retail)', lo: 'ຂາຍຍ່ອຍໜ້າຮ້ານ (Retail)', en: 'Retail Counter' },
  'pos.orderType.TAKEAWAY': { th: 'สั่งกลับบ้าน (Takeaway)', lo: 'ສັ່ງກັບບ້ານ (Takeaway)', en: 'Takeaway' },
  'pos.orderType.DINE_IN': { th: 'ทานที่ร้าน (Dine-In)', lo: 'ທານທີ່ຮ້ານ (Dine-In)', en: 'Dine-In' },
  'pos.orderType.DELIVERY': { th: 'เดลิเวอรี (Delivery)', lo: 'ສົ່ງເຖິງທີ່ (Delivery)', en: 'Delivery' },
  'pos.taxMode.INCLUSIVE': { th: 'รวมในราคา', lo: 'ລວມໃນລາຄາ', en: 'Inclusive' },
  'pos.taxMode.EXCLUSIVE': { th: 'แยกนอก', lo: 'ແຍກນອກ', en: 'Exclusive' },
  'pos.taxMode.NONE': { th: 'ไม่คิด VAT (ยกเว้น)', lo: 'ບໍ່ຄິດອາກອນ (ຍົກເວັ້ນ)', en: 'No VAT (Exempt)' },
  'pos.laoSlipBankLabel': { th: 'ธนาคารผู้โอน (สปป.ลาว)', lo: 'ທະນາຄານຜູ້ໂອນ (ສປປ.ລາວ)', en: 'Sender Bank (Laos)' },
  'pos.laoSlipRefPlaceholder': {
    th: 'สแกน QR สลิป หรือกรอกเลข Ticket / Ref อย่างน้อย 4 ตัว...',
    lo: 'ສະແກນ QR ສະລິບ ຫຼື ປ້ອນເລກອ້າງອີງ Ticket / Ref (ຢ່າງໜ້ອຍ 4 ຕົວ)...',
    en: 'Scan slip QR or enter Ticket / Ref ID (min 4 chars)...',
  },
  'pos.verifySlipBtn': { th: 'ตรวจสอบสลิป', lo: 'ກວດສອບສະລິບ', en: 'Verify Slip' },
  'pos.visualConfirmOnePay': {
    th: 'ยืนยันเห็นเงินเข้าแล้ว (OnePay Alert / ไม่กรอก Ref)',
    lo: 'ຢືນຢັນເຫັນເງິນເຂົ້າແລ້ວ (ແຈ້ງເຕືອນ OnePay / ບໍ່ປ້ອນ Ref)',
    en: 'Visual Confirm Received (OnePay Alert)',
  },

  // Warehouse
  'wms.tab.catalog': { th: 'ทะเบียนสินค้า & คลัง', lo: 'ທະບຽນສິນຄ້າ & ສາງ', en: 'Catalog & Stock' },
  'wms.tab.categories': { th: 'หมวดหมู่ร้าน', lo: 'ໝວດໝູ່ຮ້ານ', en: 'Categories' },
  'wms.tab.modifiers': { th: 'ตัวเลือกเสริม (Modifiers)', lo: 'ຕົວເລືອກເສີມ (Modifiers)', en: 'Modifiers' },
  'wms.tab.po': { th: 'รับของ PO & ค่าขนส่ง', lo: 'ຮັບສິນຄ້າ PO & ຄ່າຂົນສົ່ງ', en: 'PO & Landed Cost' },
  'wms.tab.prep': { th: 'ผลิตเตรียมขาย (Prep)', lo: 'ຜະລິດກຽມຂາຍ (Prep)', en: 'Prep Production' },
  'wms.tab.stocktake': { th: 'ตรวจนับ & โอนสาขา', lo: 'ກວດນັບ & ໂອນສາຂາ', en: 'Stocktake & Transfer' },
  'wms.tab.barcodes': { th: 'พิมพ์บาร์โค้ดสินค้า', lo: 'ພິມບາໂຄດສິນຄ້າ', en: 'Barcode Labels' },
  'wms.tab.ledger': { th: 'สมุดบัญชีสต็อก', lo: 'ປຶ້ມບັນຊີສະຕັອກ', en: 'Stock Ledger' },
  'wms.addProduct': { th: 'เพิ่มสินค้า / วัตถุดิบใหม่', lo: 'ເພີ່ມສິນຄ້າ / ວັດຖຸດິບໃໝ່', en: 'Add Product / Material' },

  // Shift & Reports
  'rep.tab.drawer': { th: 'ลิ้นชัก & ปิดกะ (Blind Drop)', lo: 'ລິ້ນຊັກ & ປິດກະ (Blind Drop)', en: 'Drawer & Blind Drop' },
  'rep.tab.zreport': { th: 'รายงานปิดกะ (Z-Report)', lo: 'ລາຍງານປິດກະ (Z-Report)', en: 'Z-Report' },
  'rep.tab.tax.TH': { th: 'รายงานภาษีขาย (ภ.พ.30 / ABB)', lo: 'ລາຍງານອາກອນຂາຍ (ABB)', en: 'Sales Tax Report (ABB)' },
  'rep.tab.tax.LA': { th: 'รายงานภาษีมูลค่าเพิ่ม (TaxRIS / ອມພ)', lo: 'ລາຍງານອາກອນມູນຄ່າເພີ່ມ (TaxRIS / ອມພ)', en: 'VAT Sales Report (TaxRIS)' },
  'rep.tab.valuation': { th: 'มูลค่าคลังสินค้า (MAC)', lo: 'ມູນຄ່າສາງສິນຄ້າ (MAC)', en: 'Inventory Valuation' },
  'rep.tab.margin': { th: 'กำไรขั้นต้น & ต้นทุน COGS', lo: 'ກຳໄລຂັ້ນຕົ້ນ & ຕົ້ນທຶນ COGS', en: 'Gross Margin & COGS' },
  'rep.noteLabel': { th: 'แบงก์', lo: 'ໃບ', en: 'Note' },
  'rep.coinLabel': { th: 'เหรียญ', lo: 'ຫຼຽນ', en: 'Coin' },
  'rep.openShift': { th: 'เปิดกะใหม่', lo: 'ເປີດກະໃໝ່', en: 'Open Shift' },
  'rep.closeShift': { th: 'ยืนยันปิดกะ (Blind Drop)', lo: 'ຢືນຢັນປິດກະ (Blind Drop)', en: 'Close Shift (Blind Drop)' },

  // Settings
  'set.countrySectionTitle': {
    th: 'ประเทศ สกุลเงิน ภาษา ภาษี และรับโอน QR',
    lo: 'ປະເທດ, ສະກຸນເງິນ, ພາສາ, ອາກອນ ແລະ ຮັບໂອນ QR',
    en: 'Country, Currency, Language, Tax & QR Payments',
  },
  'set.saveFiscal': {
    th: 'บันทึกการตั้งค่า',
    lo: 'ບັນທຶກການຕັ້ງຄ່າ',
    en: 'Save changes',
  },
  'set.cashRoundingLabel': {
    th: 'การปัดเศษเงินสด (สำหรับเงินกีบ)',
    lo: 'ການປັດເສດເງິນສົດ (ສຳລັບເງິນກີບ)',
    en: 'Cash rounding (LAK)',
  },
  'set.cashRounding.0': { th: 'ไม่ปัดเศษ (คิดตามจริง)', lo: 'ບໍ່ປັດເສດ (ຄິດຕາມຈິງ)', en: 'No rounding (exact)' },
  'set.cashRounding.500': { th: 'ปัดเศษลงทุก 500 ₭ (แนะนำ)', lo: 'ປັດເສດລົງທຸກ 500 ₭ (ແນະນຳ)', en: 'Round down to 500 ₭ (Recommended)' },
  'set.cashRounding.1000': { th: 'ปัดเศษลงทุก 1,000 ₭', lo: 'ປັດເສດລົງທຸກ 1,000 ₭', en: 'Round down to 1,000 ₭' },
  'set.laoQrTitle': {
    th: 'รับโอนผ่าน QR ธนาคาร (LAOQR / BCEL OnePay)',
    lo: 'ຮັບໂອນຜ່ານ QR ທະນາຄານ (LAOQR / BCEL OnePay)',
    en: 'Bank QR Payments (LAOQR / BCEL OnePay)',
  },
  'set.laoQrVerifyPolicy': {
    th: 'วิธีตรวจสอบสลิปโอนเงินของลูกค้า',
    lo: 'ວິທີກວດສອບສະລິບໂອນເງິນຂອງລູກຄ້າ',
    en: 'Transfer slip verification rule',
  },
  'set.laoQrPolicy.STRICT_REF': {
    th: 'ต้องสแกนหรือกรอกเลขอ้างอิงสลิปทุกครั้ง (ป้องกันโอนซ้ำสูงสุด)',
    lo: 'ຕ້ອງສະແກນ ຫຼື ປ້ອນເລກອ້າງອີງສະລິບທຸກຄັ້ງ (ປ້ອງກັນໂອນຊ້ຳສູງສຸດ)',
    en: 'Require slip reference or QR scan (highest protection)',
  },
  'set.laoQrPolicy.VISUAL_CONFIRM_ALLOWED': {
    th: 'ดูสลิปด้วยตาหรือฟังเสียงแจ้งเตือน OnePay แล้วกดยืนยันได้ทันที',
    lo: 'ເບິ່ງສະລິບດ້ວຍຕາ ຫຼື ຟັງສຽງແຈ້ງເຕືອນ OnePay ແລ້ວກົດຢືນຢັນໄດ້ທັນທີ',
    en: 'Allow visual check or OnePay soundbox confirmation',
  },
  'set.scaleMultLabel': {
    th: 'ตัวคูณราคาจากบาร์โค้ดเครื่องชั่งน้ำหนัก',
    lo: 'ຕົວຄູນລາຄາຈາກບາໂຄດຊິງຊັ່ງນ້ຳໜັກ',
    en: 'Weighing scale barcode price multiplier',
  },
  'fx.sectionTitle': {
    th: 'รับเงินสดหลายสกุลเงิน (บาทไทย / ดอลลาร์)',
    lo: 'ຮັບເງິນສົດຫຼາຍສະກຸນເງິນ (ບາດໄທ / ໂດລາ)',
    en: 'Accept Multi-Currency Cash (THB / USD)',
  },
  'fx.enableToggle': {
    th: 'เปิดรับเงินสดบาทไทย (THB) และดอลลาร์ (USD) โดยทอนเป็นกีบ',
    lo: 'ເປີດຮັບເງິນສົດບາດໄທ (THB) ແລະ ໂດລາ (USD) ໂດຍທອນເປັນກີບ',
    en: 'Accept THB / USD cash and give change in LAK',
  },
  'fx.thbRateLabel': {
    th: 'อัตราแลกเปลี่ยน: 1 บาทไทย = กี่กีบ',
    lo: 'ອັດຕາແລກປ່ຽນ: 1 ບາດໄທ = ຈັກກີບ',
    en: 'Exchange rate: 1 THB = LAK',
  },
  'fx.usdRateLabel': {
    th: 'อัตราแลกเปลี่ยน: 1 ดอลลาร์ = กี่กีบ',
    lo: 'ອັດຕາແລກປ່ຽນ: 1 ໂດລາ = ຈັກກີບ',
    en: 'Exchange rate: 1 USD = LAK',
  },
  'fx.tenderCurrencyLabel': {
    th: 'สกุลเงินสดที่ลูกค้ายื่น',
    lo: 'ສະກຸນເງິນສົດທີ່ລູກຄ້າຈ່າຍ',
    en: 'Customer Cash Currency',
  },
  'fx.convertedLakLabel': {
    th: 'เทียบเท่าเงินกีบ (LAK)',
    lo: 'ທຽບເທົ່າເງິນກີບ (LAK)',
    en: 'Equivalent in LAK',
  },
  'fx.drawerSummaryTitle': {
    th: 'สรุปเงินสดในลิ้นชักแยกตามสกุลเงิน (Multi-Currency Drawer)',
    lo: 'ສະຫຼຸບເງິນສົດໃນລິ້ນຊັກແຍກຕາມສະກຸນເງິນ (Multi-Currency)',
    en: 'Multi-Currency Drawer Cash Breakdown',
  },

  // Common Buttons & Dialogs
  'common.cancel': { th: 'ยกเลิก', lo: 'ຍົກເລີກ', en: 'Cancel' },
  'common.confirm': { th: 'ยืนยัน', lo: 'ຢືນຢັນ', en: 'Confirm' },
  'common.save': { th: 'บันทึก', lo: 'ບັນທຶກ', en: 'Save' },
  'common.close': { th: 'ปิด', lo: 'ປິດ', en: 'Close' },
  'common.delete': { th: 'ลบ', lo: 'ລຶບ', en: 'Delete' },
  'common.edit': { th: 'แก้ไข', lo: 'ແກ້ໄຂ', en: 'Edit' },
  'common.print': { th: 'พิมพ์', lo: 'ພິມ', en: 'Print' },
  'common.next': { th: 'ถัดไป', lo: 'ຕໍ່ໄປ', en: 'Next' },
  'common.back': { th: 'ย้อนกลับ', lo: 'ຍ້ອນກັບ', en: 'Back' },

  // PIN Lock & Void & App Shell Status
  'app.windowTitle': {
    th: 'RUBE POS — ระบบขายหน้าร้านและสต็อก',
    lo: 'RUBE POS — ລະບົບຂາຍໜ້າຮ້ານ ແລະ ສະຕັອກ',
    en: 'RUBE POS — Point of Sale & Inventory',
  },
  'nav.mainNavAria': { th: 'เมนูหลัก', lo: 'ເມນູຫຼັກ', en: 'Main navigation' },
  'nav.mobileNavAria': { th: 'เมนูหลักมือถือ', lo: 'ເມນູຫຼັກມືຖື', en: 'Mobile navigation' },
  'nav.expandSidebar': { th: 'ขยายแถบเมนู', lo: 'ຂະຫຍາຍແຖບເມນູ', en: 'Expand sidebar' },
  'nav.collapseSidebar': { th: 'ย่อแถบเมนูเป็นไอคอน', lo: 'ຫຍໍ້ແຖບເມນູເປັນໄອຄອນ', en: 'Collapse to icon rail' },
  'nav.openMobileMenu': { th: 'เปิดเมนูนำทาง', lo: 'ເປີດເມນູນຳທາງ', en: 'Open navigation menu' },
  'nav.closeMobileMenu': { th: 'ปิดเมนูนำทาง', lo: 'ປິດເມນູນຳທາງ', en: 'Close navigation menu' },
  'nav.skipToContent': { th: 'ข้ามไปยังเนื้อหาหลัก', lo: 'ຂ້າມໄປຍັງເນື້ອຫາຫຼັກ', en: 'Skip to main content' },
  'nav.languageLabel': { th: 'ภาษาหน้าจอ', lo: 'ພາສາໜ້າຈໍ', en: 'Display language' },

  // Settings Categories & Search
  'set.title': { th: 'ตั้งค่าร้าน', lo: 'ຕັ້ງຄ່າຮ້ານ', en: 'Settings' },
  'set.navAria': { th: 'หมวดหมู่การตั้งค่าร้าน', lo: 'ໝວດໝູ່ການຕັ້ງຄ່າຮ້ານ', en: 'Settings categories' },
  'set.searchPlaceholder': {
    th: 'ค้นหาการตั้งค่า เช่น ชื่อร้าน, ภาษี, เครื่องพิมพ์, พนักงาน...',
    lo: 'ຄົ້ນຫາການຕັ້ງຄ່າ ເຊັ່ນ ຊື່ຮ້ານ, ອາກອນ, ເຄື່ອງພິມ, ພະນັກງານ...',
    en: 'Search settings (e.g. store name, tax, printer, staff)...',
  },
  'set.searchClear': { th: 'ล้างคำค้นหา', lo: 'ລ້າງຄຳຄົ້ນຫາ', en: 'Clear search' },
  'set.searchResultsTitle': { th: 'ผลการค้นหา', lo: 'ຜົນການຄົ້ນຫາ', en: 'Search results' },
  'set.searchNoResults': {
    th: 'ไม่พบการตั้งค่าที่ตรงกับคำค้นหา',
    lo: 'ບໍ່ພົບການຕັ້ງຄ່າທີ່ຕົງກັບຄຳຄົ້ນຫາ',
    en: 'No settings match your search',
  },
  'set.cat.storeProfile': { th: 'ข้อมูลร้านและรูปแบบขาย', lo: 'ຂໍ້ມູນຮ້ານ & ຮູບແບບຂາຍ', en: 'Store & Mode' },
  'set.cat.regionTax': { th: 'ภาษา ประเทศ และภาษี', lo: 'ພາສາ, ປະເທດ & ອາກອນ', en: 'Language & Tax' },
  'set.cat.paymentsFx': { th: 'การรับเงินและสกุลเงิน', lo: 'ການຮັບເງິນ & ສະກຸນເງິນ', en: 'Payments & Currency' },
  'set.cat.printers': { th: 'เครื่องพิมพ์และลิ้นชัก', lo: 'ເຄື່ອງພິມ & ລິ້ນຊັກ', en: 'Printers & Drawer' },
  'set.cat.qrNfc': { th: 'สั่งอาหารจากโต๊ะ (QR)', lo: 'ສັ່ງອາຫານຈາກໂຕະ (QR)', en: 'Table QR Ordering' },
  'set.cat.staffSecurity': { th: 'พนักงานและรหัสผ่าน', lo: 'ພະນັກງານ & ລະຫັດຜ່ານ', en: 'Staff & Passwords' },
  'set.cat.networkBackup': { th: 'สำรองข้อมูลและเชื่อมต่อ', lo: 'ສຳຮອງຂໍ້ມູນ & ເຊື່ອມຕໍ່', en: 'Backup & Connections' },
  'set.cat.systemAdvanced': { th: 'อัปเดตและเกี่ยวกับแอป', lo: 'ອັບເດດ & ກ່ຽວກັບແອັບ', en: 'Updates & About' },
  'set.unsavedChanges': {
    th: 'มีการแก้ไขข้อมูลร้าน ภาษี หรือการชำระเงินที่ยังไม่ได้บันทึก',
    lo: 'ມີການແກ້ໄຂຂໍ້ມູນຮ້ານ, ອາກອນ ຫຼື ການຊຳລະເງິນທີ່ຍັງບໍ່ໄດ້ບັນທຶກ',
    en: 'You have unsaved store, tax, or payment changes',
  },
  'set.discardChanges': { th: 'ยกเลิกการแก้ไข', lo: 'ຍົກເລີກການແກ້ໄຂ', en: 'Discard' },
  'nav.selectOutletAria': { th: 'เลือกสาขาประจำเครื่อง', lo: 'ເລືອກສາຂາປະຈຳເຄື່ອງ', en: 'Select active outlet' },
  'nav.branchPrefix': { th: 'สาขา', lo: 'ສາຂາ', en: 'Branch' },
  'nav.printQueue': { th: 'คิวพิมพ์', lo: 'ຄິວພິມ', en: 'Print Queue' },
  'nav.openHilAria': { th: 'เปิดแผงจำลองฮาร์ดแวร์ HIL Bench', lo: 'ເປີດແຜງຈຳລອງຮາດແວ HIL Bench', en: 'Open HIL Hardware Simulator' },
  'nav.lockTerminalTitle': { th: 'ล็อกหน้าจอเครื่องจุดขายทันที', lo: 'ລັອກໜ້າຈໍເຄື່ອງ POS ທັນທີ', en: 'Lock terminal immediately' },
  'nav.lockedAria': {
    th: 'หน้าจอถูกล็อก กรุณาปลดล็อกด้วยรหัส PIN',
    lo: 'ໜ້າຈໍຖືກລັອກ ກະລຸນາປົດລັອກດ້ວຍລະຫັດ PIN',
    en: 'Terminal locked — unlock with staff PIN',
  },
  'nav.lockedBannerTitle': {
    th: 'หน้าจอเครื่องจุดขายถูกล็อกเพื่อความปลอดภัย',
    lo: 'ໜ້າຈໍເຄື່ອງ POS ຖືກລັອກເພື່ອຄວາມປອດໄພ',
    en: 'POS Terminal Locked for Security',
  },
  'nav.lockedBannerHint': {
    th: 'กรุณายืนยันรหัส PIN พนักงานเพื่อปลดล็อกและเข้าถึงข้อมูลหน้าร้าน',
    lo: 'ກະລຸນາຢືນຢັນລະຫັດ PIN ພະນັກງານເພື່ອປົດລັອກ ແລະ ເຂົ້າໃຊ້ລະບົບໜ້າຮ້ານ',
    en: 'Enter a valid staff PIN to unlock and access POS operations.',
  },
  'nav.bootErrorTitle': {
    th: 'ไม่สามารถเชื่อมต่อฐานข้อมูลท้องถิ่นได้',
    lo: 'ບໍ່ສາມາດເຊື່ອມຕໍ່ຖານຂໍ້ມູນທ້ອງຖິ່ນໄດ້',
    en: 'Unable to Connect to Local Database',
  },
  'nav.retryConnect': { th: 'ลองเชื่อมต่อใหม่', lo: 'ລອງເຊື່ອມຕໍ່ໃໝ່', en: 'Retry Connection' },
  'nav.shiftOpenBadge': { th: 'กะเปิดอยู่', lo: 'ກະເປີດຢູ່', en: 'Shift Open' },
  'toast.warnPrefix': { th: 'แจ้งเตือน:', lo: 'ແຈ້ງເຕືອນ:', en: 'Warning:' },
  'toast.errorPrefix': { th: 'ข้อผิดพลาด:', lo: 'ຂໍ້ຜິດພາດ:', en: 'Error:' },
  'toast.regionAria': { th: 'การแจ้งเตือนระบบ', lo: 'ການແຈ້ງເຕືອນລະບົບ', en: 'System notifications' },
  'role.OWNER': { th: 'เจ้าของร้าน (Owner)', lo: 'ເຈົ້າຂອງຮ້ານ (Owner)', en: 'Owner' },
  'role.MANAGER': { th: 'ผู้จัดการร้าน (Manager)', lo: 'ຜູ້ຈັດການຮ້ານ (Manager)', en: 'Manager' },
  'role.CASHIER': { th: 'แคชเชียร์ (Cashier)', lo: 'ພະນັກງານຂາຍ (Cashier)', en: 'Cashier' },
  'role.WAREHOUSE': { th: 'คลังสินค้า (Warehouse)', lo: 'ສາງສິນຄ້າ (Warehouse)', en: 'Warehouse' },
  'role.KITCHEN': { th: 'ฝ่ายครัว/บาร์ (Kitchen)', lo: 'ຝ່າຍຄົວ/ບາ (Kitchen)', en: 'Kitchen' },
  'role.YARD': { th: 'ฝ่ายลานจัดวัสดุ (Yard)', lo: 'ຝ່າຍລານຈັດວັດສະດຸ (Yard)', en: 'Yard Picking' },
  'pin.title': { th: 'ปลดล็อกเครื่อง / สลับพนักงาน', lo: 'ປົດລັອກເຄື່ອງ / ປ່ຽນພະນັກງານ', en: 'Unlock Terminal / Switch Staff' },
  'pin.enterPin': { th: 'กรอกรหัส PIN 4–8 หลัก', lo: 'ປ້ອນລະຫັດ PIN 4–8 ຫຼັກ', en: 'Enter 4–8 digit PIN' },
  'pin.unlockBtn': { th: 'ยืนยันเข้าใช้งาน', lo: 'ຢືນຢັນເຂົ້າໃຊ້ງານ', en: 'Unlock & Sign In' },
  'pin.minDigitsErr': { th: 'กรุณากรอกรหัส PIN อย่างน้อย 4 หลัก', lo: 'ກະລຸນາປ້ອນລະຫັດ PIN ຢ່າງໜ້ອຍ 4 ຫຼັກ', en: 'Please enter at least 4 PIN digits' },
  'void.title': { th: 'ยกเลิกบิลและคืนสต็อกอัตโนมัติ (Void Reversal)', lo: 'ຍົກເລີກບິນ ແລະ ຄືນສະຕັອກອັດຕະໂນມັດ', en: 'Void Order & Reverse Stock' },
} as const satisfies Record<string, LocalizedTriple>;

export type UiStringKey = keyof typeof UI_STRINGS;

export function translateKey(key: UiStringKey, locale: LocaleCode): string {
  const entry = UI_STRINGS[key];
  return entry[locale] ?? entry.th;
}

export function pickLocaleText(
  locale: LocaleCode,
  thText: string,
  loText: string,
  enText: string
): string {
  if (locale === 'lo') return loText;
  if (locale === 'en') return enText;
  return thText;
}

export const SETTINGS_SEARCH_KEYWORDS = {
  business_profile: {
    th: 'โหมดธุรกิจ ค้าปลีก คาเฟ่ ร้านอาหาร ซูเปอร์มาร์เก็ต ผสม วัสดุก่อสร้าง ฮาร์ดแวร์ ลานวัสดุ ลูกหนี้',
    lo: 'ໂໝດທຸລະກິດ ຂາຍຍ່ອຍ ຄາເຟ່ ຮ້ານອາຫານ ຊູເປີມາເກັດ ປະສົມ ວັດສະດຸກໍ່ສ້າງ ຮາດແວ ລານວັດສະດຸ ລູກໜີ້',
    en: 'business profile mode retail hospitality hybrid construction hardware yard ar cafe supermarket restaurant kds bom',
  },
  store_identity: {
    th: 'ชื่อร้าน ที่อยู่ เลขผู้เสียภาษี สาขา ใบเสร็จ ทะเบียนเครื่อง',
    lo: 'ຊື່ຮ້ານ ທີ່ຢູ່ ເລກຜູ້ເສຍອາກອນ ທະບຽນ ຫົວໃບບິນ',
    en: 'store name address tax id tin branch code rd pos taxris receipt header identity',
  },
  country_language: {
    th: 'ประเทศ สกุลเงิน ภาษา ลาว ไทย อังกฤษ ใบเสร็จ',
    lo: 'ປະເທດ ສະກຸນເງິນ ພາສາ ລາວ ໄທ ອັງກິດ ໃບບິນ',
    en: 'country currency language locale lao thai english thb lak receipt',
  },
  vat_cash_scale: {
    th: 'ภาษี มูลค่าเพิ่ม ปัดเศษ เงินสด ตราชั่ง บาร์โค้ด',
    lo: 'ອາກອນ ອມພ ປັດເສດ ເງິນສົດ ຊິງຊັ່ງ ບາໂຄດ',
    en: 'vat tax inclusive exclusive exempt cash rounding 500 1000 lak scale barcode prefix 25 29 multiplier',
  },
  qr_payment: {
    th: 'ชำระเงิน โอนเงิน สลิป พร้อมเพย์ คิวอาร์',
    lo: 'ຊຳລະເງິນ ໂອນເງິນ ສະລິບ ຄິວອາ',
    en: 'qr payment promptpay laoqr bcel onepay lapnet slip verification policy static dynamic',
  },
  fx_rates: {
    th: 'อัตราแลกเปลี่ยน สกุลเงิน บาท ดอลลาร์ กีบ เงินทอน',
    lo: 'ອັດຕາແລກປ່ຽນ ສະກຸນເງິນ ບາດ ໂດລາ ກີບ ເງິນທອນ',
    en: 'fx exchange rate multi currency cash tender thb usd lak change',
  },
  receipt_printer: {
    th: 'เครื่องพิมพ์ ใบเสร็จ ลิ้นชัก เก็บเงิน กระดาษความร้อน สายแลน',
    lo: 'ເຄື່ອງພິມ ໃບບິນ ລິ້ນຊັກ ເກັບເງິນ ກະດາດຄວາມຮ້ອນ ສາຍແລນ',
    en: 'thermal receipt printer usb lan tcp 9100 windows spooler 80mm 58mm rj11 cash drawer kick esc p',
  },
  barcode_printer: {
    th: 'สติกเกอร์ บาร์โค้ด ป้ายราคา เครื่องพิมพ์บาร์โค้ด',
    lo: 'ສະຕິກເກີ ບາໂຄດ ປ້າຍລາຄາ ເຄື່ອງພິມບາໂຄດ',
    en: 'barcode label sticker printer a4 tspl zpl xprinter tsc zebra escpos',
  },
  qr_ordering: {
    th: 'สั่งอาหาร โต๊ะ ป้ายตั้งโต๊ะ ไวไฟ แท็ก สแกน ธีม สีแบรนด์ โลโก้ ภาพปก ฟอนต์ คอนทราสต์ แบรนด์สตูดิโอ',
    lo: 'ສັ່ງອາຫານ ໂຕະ ປ້າຍຕັ້ງໂຕະ ແທັກ ສະແກນ ທີມ ສີແບຣນ ໂລໂກ້ ພາບປົກ ຟອນຕ໌ ແບຣນສະຕູດິໂອ',
    en: 'qr table ordering guest wifi ssid captive portal port 4174 nfc ntag213 ntag215 ntag216 ndef router firewall token brand studio curated preset theme palette emerald bistro editorial trattoria midnight omakase nordic matcha layout font pairing wcag contrast logo hero banner tagline',
  },
  staff_rbac: {
    th: 'พนักงาน บัญชี สิทธิ์ บทบาท รหัสผ่าน แคชเชียร์ ผู้จัดการ',
    lo: 'ພະນັກງານ ບັນຊີ ສິດທິ ບົດບາດ ລະຫັດ ຜູ້ຈັດການ',
    en: 'staff user account role permission rbac pin cashier manager owner warehouse kitchen',
  },
  audit_logs: {
    th: 'บันทึก เหตุการณ์ ความปลอดภัย ประวัติ ตรวจสอบ',
    lo: 'ບັນທຶກ ເຫດການ ຄວາມປອດໄພ ປະຫວັດ ກວດສອບ',
    en: 'security audit log trail immutable history event actor',
  },
  usb_backup: {
    th: 'สำรองข้อมูล แฟลชไดรฟ์ ไดรฟ์ โฟลเดอร์ เข้ารหัส',
    lo: 'ສຳຮອງຂໍ້ມູນ ແຟລຊໄດຣຟ໌ ໄດຣຟ໌ ໂຟນເດີ ເຂົ້າລະຫັດ',
    en: 'usb flash drive backup off disk aes 256 encrypted 14 shift folder mirror fallback',
  },
  cloud_companion: {
    th: 'มือถือเจ้าของร้าน แจ้งเตือน คลาวด์ จับคู่ คิวอาร์ ยอดขาย ยกเลิกบิล ปิดกะ สต็อกต่ำ ไฟดับ ออฟไลน์',
    lo: 'ມືຖືເຈົ້າຂອງຮ້ານ ແຈ້ງເຕືອນ ຄລາວ ຈັບຄູ່ ຄິວອາ ຍອດຂາຍ ຍົກເລີກບິນ ປິດກະ ສະຕັອກຕ່ຳ ໄຟດັບ ອອບໄລນ໌',
    en: 'cloud companion owner pwa fcm web push mobile alert notification qr pairing 6 digit outbox opt in air gapped dpapi revoke void shift low stock ups',
  },
  lan_cluster: {
    th: 'เครือข่าย คลัสเตอร์ จับคู่ เครื่องลูกข่าย เชื่อมต่อ วงแลน',
    lo: 'ເຄືອຂ່າຍ ຄລັສເຕີ ຈັບຄູ່ ເຄື່ອງລູກຂ່າຍ ວົງແລນ',
    en: 'lan cluster mdns mtls pairing pin multi terminal follower leader epoch ipc',
  },
  auto_update: {
    th: 'อัปเดต โปรแกรม อัตโนมัติ เวอร์ชันใหม่ ลายเซ็น ตรวจสอบอัปเดต ติดตั้ง',
    lo: 'ອັບເດດ ໂປຣແກຣມ ອັດຕະໂນມັດ ເວີຊັນໃໝ່ ລາຍເຊັນ ກວດສອບອັບເດດ ຕິດຕັ້ງ',
    en: 'auto update software version check release feed latest json ed25519 signature sha256 verified owner pin snapshot silent setup installer',
  },
  wizard_recovery: {
    th: 'ตั้งค่าเริ่มต้น กู้คืน รีเซ็ต ส่งออก',
    lo: 'ຕັ້ງຄ່າເລີ່ມຕົ້ນ ກູ້ຄືນ ຣີເຊັດ ສົ່ງອອກ',
    en: 'first run setup wizard recovery kit export reset',
  },
  hil_simulation: {
    th: 'จำลอง ฮาร์ดแวร์ ทดสอบ นักพัฒนา',
    lo: 'ຈຳລອງ ຮາດແວ ທົດສອບ ນັກພັດທະນາ',
    en: 'hil hardware simulation developer demo bench controls',
  },
  about_system: {
    th: 'เกี่ยวกับ เวอร์ชัน ระบบ ข้อมูลระบบ สัญญาอนุญาต ลิขสิทธิ์ ประกาศสิทธิ์',
    lo: 'ກ່ຽວກັບ ເວີຊັນ ລະບົບ ຂໍ້ມູນລະບົບ ໃບອະນຸຍາດ ລິຂະສິດ',
    en: 'about rube pos version sqlite ledger invariant outlet info license copyright notice polyform shield anousith rubepos',
  },
} as const satisfies Record<string, LocalizedTriple>;

export type SettingsSearchSectionKey = keyof typeof SETTINGS_SEARCH_KEYWORDS;

export function getSettingsSearchHaystack(
  key: SettingsSearchSectionKey,
  options?: { enableScaleBarcodeParser?: boolean | undefined }
): string {
  if (key === 'vat_cash_scale' && options?.enableScaleBarcodeParser === false) {
    return 'vat tax inclusive exclusive exempt cash rounding 500 1000 lak ອາກອນ ອມພ ປັດເສດ ເງິນສົດ ภาษี มูลค่าเพิ่ม ปัดเศษ เงินสด';
  }
  const entry = SETTINGS_SEARCH_KEYWORDS[key];
  return `${entry.en} ${entry.lo} ${entry.th}`.toLowerCase();
}
