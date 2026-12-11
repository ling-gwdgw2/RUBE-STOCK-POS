/**
 * RUBE-STOCK-POS v3.3 Offline Staff Mobile Barcode Scanner & Product Intake SPA (`staff-app-main.ts`)
 *
 * Compiled via `scripts/build-staff-scanner-bundle.mjs` into an offline IIFE bundle.
 * Zero `parseFloat`: uses fixed-point integer parsers from `shared-contracts/src/currency.ts`
 * & `shared-contracts/src/fixed-point.ts`.
 */

import {
  formatMicroUnitCostForInput,
  formatMinorAmountForInput,
  formatMoney,
  parseMoneyInputToMinor,
} from '../../../shared-contracts/src/currency.ts';
import { parseDecimalStringToScaledInt } from '../../../shared-contracts/src/fixed-point.ts';
import {
  normalizeBarcodeKey,
  type BarcodeLookupResultDto,
  type StaffProductDraftDto,
} from '../../../shared-contracts/src/staff-scanner.ts';
import {
  createVideoBarcodeScannerSession,
  decodeBarcodeFromImageFile,
  type VideoBarcodeScannerSession,
} from '../app/utils/camera-barcode-decoder.ts';

type UiLang = 'lo' | 'th' | 'en';
type StoreProfile = 'RETAIL' | 'HOSPITALITY' | 'HYBRID' | 'CONSTRUCTION';

interface StaffSessionPayload {
  storeName: string;
  outletId: string;
  businessProfile?: StoreProfile | undefined;
  currencyCode: 'THB' | 'LAK';
  countryCode: 'TH' | 'LA';
  defaultLocale: UiLang;
  enableOnlineLookup: boolean;
  masterDictionaryCount: number;
  device: {
    deviceId: string;
    deviceName: string;
    draftsSubmittedCount: number;
  };
  categories: Array<{ id: string; name: string }>;
  unitPresets: string[];
  recentDrafts: StaffProductDraftDto[];
}

const TOKEN_STORAGE_KEY = 'rube_staff_device_token_v1';
const LANG_STORAGE_KEY = 'rube_staff_scanner_lang_v1';
const STAFF_NAME_STORAGE_KEY = 'rube_staff_scanner_name_v1';

const UNIT_PRESETS_BY_LANG: Record<UiLang, readonly string[]> = {
  lo: ['ອັນ', 'ຕຸກ', 'ຊອງ', 'ແພັກ', 'ກ່ອງ', 'ກກ.'],
  th: ['ชิ้น', 'ขวด', 'ซอง', 'แพ็ค', 'กล่อง', 'กก.'],
  en: ['pcs', 'bottle', 'pack', 'box', 'bag', 'kg'],
};

const CONSTRUCTION_UNIT_PRESETS_BY_LANG: Record<UiLang, readonly string[]> = {
  lo: ['ຖົງ', 'ເສັ້ນ', 'ແຜ່ນ', 'ອັນ', 'ກ່ອງ', 'ກກ.'],
  th: ['ถุง', 'เส้น', 'แผ่น', 'ชิ้น', 'กล่อง', 'กก.'],
  en: ['bag', 'bar', 'sheet', 'pcs', 'box', 'kg'],
};

const HOSPITALITY_UNIT_PRESETS_BY_LANG: Record<UiLang, readonly string[]> = {
  lo: ['ຈອກ', 'ຈານ', 'ກຣາມ', 'ມລ.', 'ກກ.', 'ຖົງ'],
  th: ['แก้ว', 'จาน', 'กรัม', 'มล.', 'กก.', 'ถุง'],
  en: ['cup', 'plate', 'g', 'ml', 'kg', 'bag'],
};

function resolveUnitPresetsForSession(
  activeSession: StaffSessionPayload | null,
  uiLang: UiLang
): readonly string[] {
  if (
    activeSession &&
    Array.isArray(activeSession.unitPresets) &&
    activeSession.unitPresets.length > 0 &&
    uiLang === activeSession.defaultLocale
  ) {
    return activeSession.unitPresets;
  }
  const profile = activeSession?.businessProfile;
  if (profile === 'CONSTRUCTION') return CONSTRUCTION_UNIT_PRESETS_BY_LANG[uiLang];
  if (profile === 'HOSPITALITY') return HOSPITALITY_UNIT_PRESETS_BY_LANG[uiLang];
  return UNIT_PRESETS_BY_LANG[uiLang];
}

function getProfileItemNamePlaceholder(
  profile: StoreProfile | undefined,
  uiLang: UiLang,
  fallback: string
): string {
  if (profile === 'CONSTRUCTION') {
    if (uiLang === 'lo') return 'ເຊັ່ນ ປູນຊີເມັນ 50 ກກ. ຫຼື ເຫຼັກຂໍ້ອ້ອຍ DB12';
    if (uiLang === 'en') return 'e.g. Portland Cement 50kg or Rebar DB12';
    return 'เช่น ปูนซีเมนต์ 50 กก. หรือ เหล็กข้ออ้อย DB12';
  }
  if (profile === 'HOSPITALITY') {
    if (uiLang === 'lo') return 'ເຊັ່ນ ເມັດກາເຟ 1 ກກ. ຫຼື ຊານົມໄຂ່ມຸກ';
    if (uiLang === 'en') return 'e.g. Arabica Beans 1kg or Iced Latte';
    return 'เช่น เมล็ดกาแฟ 1 กก. หรือ ชานมไข่มุก';
  }
  return fallback;
}

function getProfileNotesPlaceholder(
  profile: StoreProfile | undefined,
  uiLang: UiLang,
  fallback: string
): string {
  if (profile === 'CONSTRUCTION') {
    if (uiLang === 'lo') return 'ເຊັ່ນ ໂຊນລານ A-01 ຮັບຈາກສາງ';
    if (uiLang === 'en') return 'e.g. Yard bin A-01, pallet batch';
    return 'เช่น โซนลาน A-01 ล็อตใหม่';
  }
  if (profile === 'HOSPITALITY') {
    if (uiLang === 'lo') return 'ເຊັ່ນ ວາງຊັ້ນຄົວເຢັນ / ຕູ້ແຊ່';
    if (uiLang === 'en') return 'e.g. Kitchen chiller shelf / cold storage';
    return 'เช่น วางชั้นครัวเย็น / ตู้แช่วัตถุดิบ';
  }
  return fallback;
}

function getOnlineFoundTitle(
  profile: StoreProfile | undefined,
  uiLang: UiLang,
  defaultTitle: string
): string {
  if (profile === 'CONSTRUCTION') {
    if (uiLang === 'lo') return 'ດຶງຊື່ສິນຄ້າອັດຕະໂນມັດຈາກຖານຂໍ້ມູນອອນໄລນ໌ແລ້ວ';
    if (uiLang === 'en') return 'Auto-filled from online barcode database';
    return 'ดึงชื่อสินค้าอัตโนมัติจากฐานข้อมูลออนไลน์แล้ว';
  }
  return defaultTitle;
}

const I18N: Record<UiLang, Record<string, string>> = {
  th: {
    title: 'สแกน & เพิ่มสินค้า',
    subtitle: 'ส่งรายการร่างให้เจ้าของร้านอนุมัติบนคอม POS',
    pairTitle: 'จับคู่มือถือพนักงานกับร้าน',
    pairDesc: 'ทำครั้งเดียว ไม่ต้องกรอก PIN ซ้ำ — รายการที่ส่งจะเข้าคิวรออนุมัติบนเครื่อง POS ปลอดภัย 100%',
    pairCodeLabel: 'รหัสจับคู่จากหน้าจอ POS',
    deviceNameLabel: 'ชื่อมือถือ / ชื่อพนักงาน',
    deviceNamePlaceholder: 'เช่น มือถือแอน (จัดสต็อก)',
    pairBtn: 'เชื่อมต่อกับร้าน',
    reconnectTitle: 'ไม่สามารถเชื่อมต่อเครื่อง POS ผ่าน Wi-Fi',
    reconnectDesc: 'มือถือจับคู่ไว้แล้ว แต่ติดต่อเซิร์ฟเวอร์ POS ไม่ได้ กรุณาตรวจว่าต่อ Wi-Fi วงเดียวกับร้านและเปิดพอร์ตสแกนไว้',
    retryConnectBtn: 'ลองเชื่อมต่ออีกครั้ง',
    tabScan: 'สแกน & กรอกสินค้า',
    tabDrafts: 'ที่ส่งแล้ว',
    liveScanBtn: 'เปิดกล้องสแกนสด',
    stopScanBtn: 'ปิดกล้อง',
    torchOnBtn: 'ไฟฉาย',
    torchOffBtn: 'ปิดไฟฉาย',
    photoScanBtn: 'ถ่ายรูปสแกน 1 แชะ',
    photoScanning: 'กำลังอ่านบาร์โค้ด...',
    lookupBtn: 'ค้นหา',
    lookingUp: 'กำลังค้น...',
    barcodeLabel: 'รหัสบาร์โค้ด *',
    barcodePlaceholder: 'สแกนหรือพิมพ์รหัสบาร์โค้ด...',
    itemNameLabel: 'ชื่อสินค้า *',
    itemNamePlaceholder: 'เช่น น้ำดื่มคริสตัล 600 มล.',
    categoryLabel: 'หมวดหมู่ *',
    noCategoriesNotice: 'ยังไม่มีหมวดหมู่สินค้าในระบบ POS กรุณาให้เจ้าของร้านสร้างอย่างน้อย 1 หมวดหมู่ก่อนส่งรายการ',
    unitLabel: 'หน่วยนับ *',
    priceLabel: 'ราคาขาย *',
    costLabel: 'ราคาทุน *',
    qtyLabel: 'จำนวนรับเข้าสต็อก *',
    qtyHintUpdate: 'กรอก 0 ได้หากแก้แค่ข้อมูล/รูป',
    photoLabel: 'รูปถ่ายสินค้า *',
    photoLabelOptional: 'รูปถ่ายสินค้า (เปลี่ยนรูปได้)',
    takePhotoBtn: 'ถ่ายรูป / เลือกรูปสินค้า',
    retakePhotoBtn: 'เปลี่ยนรูปสินค้า',
    removePhotoBtn: 'ลบรูป',
    compressingPhoto: 'กำลังย่อขนาดรูป...',
    notesLabel: 'หมายเหตุ (ถ้ามี)',
    notesPlaceholder: 'เช่น ล็อตใหม่ วางชั้น B2',
    submitNewBtn: 'ส่งรายการร่าง (สินค้าใหม่)',
    submitUpdateBtn: 'ส่งรายการร่าง (อัปเดต/รับเพิ่ม)',
    submitting: 'กำลังส่งรายการ...',
    clearBtn: 'ล้างฟอร์ม',
    refreshBtn: 'รีเฟรช',
    editResubmitBtn: 'แก้ไขและส่งใหม่',
    cameraHintHttps: 'วางบาร์โค้ดให้อยู่ในกรอบกลาง กล้องจะอ่านอัตโนมัติ',
    cameraBlockedHttp: 'โหมด HTTP ใช้ปุ่ม "ถ่ายรูปสแกน 1 แชะ" หรือเปิดผ่าน HTTPS เพื่อสแกนกล้องสด',
    cameraPermissionDenied: 'เบราว์เซอร์ไม่ได้รับอนุญาตให้ใช้กล้อง กรุณาอนุญาตสิทธิ์กล้องในการตั้งค่าเบราว์เซอร์',
    cameraNotFound: 'ไม่พบกล้องบนอุปกรณ์นี้ กรุณาใช้ปุ่ม "ถ่ายรูปสแกน 1 แชะ" หรือพิมพ์เลขเอง',
    cameraGenericError: 'ไม่สามารถเปิดกล้องสดได้ กรุณาลองใหม่หรือใช้ปุ่ม "ถ่ายรูปสแกน 1 แชะ"',
    photoDecodeError: 'ไม่สามารถเปิดหรือบีบอัดรูปนี้ได้ (หากถ่ายเป็น HEIC กรุณาตั้งค่ากล้องเป็น JPEG)',
    requestTimeout: 'หมดเวลาเชื่อมต่อเซิร์ฟเวอร์ POS กรุณาตรวจสอบ Wi-Fi แล้วลองใหม่',
    foundLocalTitle: 'พบสินค้านี้ในร้านแล้ว (โหมดอัปเดต/รับเพิ่ม)',
    foundUomPackPrefix: 'บาร์โค้ดแพ็ก UOM',
    foundMasterTitle: 'ดึงชื่อสินค้าอัตโนมัติจากฐานข้อมูลออฟไลน์แล้ว',
    foundOffTitle: 'ดึงชื่อสินค้าอัตโนมัติจากออนไลน์ (Open Food Facts) แล้ว',
    notFoundTitle: 'ยังไม่พบในระบบ — กรอกข้อมูลสินค้าใหม่ได้เลย',
    currentStock: 'คงเหลือปัจจุบัน',
    statusPending: 'รออนุมัติ',
    statusApproved: 'อนุมัติแล้ว',
    statusRejected: 'ส่งกลับแก้ไข',
    noDraftsYet: 'ยังไม่มีรายการที่ส่งจากเครื่องนี้',
    submitSuccess: 'ส่งรายการร่างเข้าคิว POS เรียบร้อยแล้ว!',
    revokedNotice: 'สิทธิ์มือถือเครื่องนี้ถูกยกเลิกแล้ว กรุณาสแกน QR จับคู่ใหม่จากหน้าจอ POS',
    unpairBtn: 'สลับเครื่อง / เชื่อมต่อใหม่',
    photoRequired: 'กรุณาถ่ายรูปหรือเลือกรูปสินค้าก่อนส่ง',
    invalidPrice: 'กรุณากรอกราคาขายให้ถูกต้อง (มากกว่า 0)',
    invalidCost: 'กรุณากรอกราคาทุนให้ถูกต้อง (0 ขึ้นไป)',
    invalidQty: 'กรุณากรอกจำนวนรับเข้าให้ถูกต้อง (มากกว่า 0)',
    invalidQtyUpdate: 'กรุณากรอกจำนวนรับเข้าให้ถูกต้อง (0 ขึ้นไป)',
    barcodeRequired: 'กรุณาสแกนหรือกรอกบาร์โค้ดก่อน',
    nameRequired: 'กรุณากรอกชื่อสินค้า',
    catRequired: 'กรุณาเลือกหมวดหมู่สินค้า',
    unitRequired: 'กรุณาระบุหน่วยนับ',
    scanFailedPhoto: 'ไม่พบบาร์โค้ดในรูปนี้ กรุณาถ่ายให้ชัดขึ้นหรือพิมพ์เลขเอง',
  },
  lo: {
    title: 'ສະແກນ & ເພີ່ມສິນຄ້າ',
    subtitle: 'ສົ່ງລາຍການຮ່າງໃຫ້ເຈົ້າຂອງຮ້ານອະນຸມັດເທິງຄອມ POS',
    pairTitle: 'ຈັບຄູ່ມືຖືພະນັກງານກັບຮ້ານ',
    pairDesc: 'ເຮັດຄັ້ງດຽວ ບໍ່ຕ້ອງປ້ອນ PIN ຊ້ຳ — ລາຍການຈະເຂົ້າຄິວລໍຖ້າອະນຸມັດເທິງເຄື່ອງ POS',
    pairCodeLabel: 'ລະຫັດຈັບຄູ່ຈາກໜ້າຈໍ POS',
    deviceNameLabel: 'ຊື່ມືຖື / ຊື່ພະນັກງານ',
    deviceNamePlaceholder: 'ເຊັ່ນ ມືຖືນາງນ້ອຍ',
    pairBtn: 'ເຊື່ອມຕໍ່ກັບຮ້ານ',
    reconnectTitle: 'ບໍ່ສາມາດເຊື່ອມຕໍ່ເຄື່ອງ POS ຜ່ານ Wi-Fi',
    reconnectDesc: 'ມືຖືຈັບຄູ່ໄວ້ແລ້ວ ແຕ່ຕິດຕໍ່ເຊີບເວີ POS ບໍ່ໄດ້ ກະລຸນາກວດວ່າຕໍ່ Wi-Fi ວົງດຽວກັບຮ້ານ',
    retryConnectBtn: 'ລອງເຊື່ອມຕໍ່ໃໝ່',
    tabScan: 'ສະແກນ & ປ້ອນສິນຄ້າ',
    tabDrafts: 'ທີ່ສົ່ງແລ້ວ',
    liveScanBtn: 'ເປີດກ້ອງສະແກນສົດ',
    stopScanBtn: 'ປິດກ້ອງ',
    torchOnBtn: 'ໄຟສາຍ',
    torchOffBtn: 'ປິດໄຟສາຍ',
    photoScanBtn: 'ຖ່າຍຮູບສະແກນ 1 ແຊະ',
    photoScanning: 'ກຳລັງອ່ານບາໂຄດ...',
    lookupBtn: 'ຄົ້ນຫາ',
    lookingUp: 'ກຳລັງຄົ້ນ...',
    barcodeLabel: 'ລະຫັດບາໂຄດ *',
    barcodePlaceholder: 'ສະແກນ ຫຼື ພິມລະຫັດບາໂຄດ...',
    itemNameLabel: 'ຊື່ສິນຄ້າ *',
    itemNamePlaceholder: 'ເຊັ່ນ ນ້ຳດື່ມ 600 ມລ.',
    categoryLabel: 'ໝວດໝູ່ *',
    noCategoriesNotice: 'ຍັງບໍ່ມີໝວດໝູ່ສິນຄ້າໃນ POS ກະລຸນາໃຫ້ເຈົ້າຂອງຮ້ານສ້າງຢ່າງໜ້ອຍ 1 ໝວດໝູ່ກ່ອນ',
    unitLabel: 'ໜ່ວຍນັບ *',
    priceLabel: 'ລາຄາຂາຍ *',
    costLabel: 'ລາຄາທຶນ *',
    qtyLabel: 'ຈຳນວນຮັບເຂົ້າສະຕັອກ *',
    qtyHintUpdate: 'ປ້ອນ 0 ໄດ້ຖ້າແກ້ແຄ່ຂໍ້ມູນ/ຮູບ',
    photoLabel: 'ຮູບຖ່າຍສິນຄ້າ *',
    photoLabelOptional: 'ຮູບຖ່າຍສິນຄ້າ (ປ່ຽນຮູບໄດ້)',
    takePhotoBtn: 'ຖ່າຍຮູບ / ເລືອກຮູບສິນຄ້າ',
    retakePhotoBtn: 'ປ່ຽນຮູບສິນຄ້າ',
    removePhotoBtn: 'ລຶບຮູບ',
    compressingPhoto: 'ກຳລັງຫຍໍ້ຂະໜາດຮູບ...',
    notesLabel: 'ໝາຍເຫດ (ຖ້າມີ)',
    notesPlaceholder: 'ເຊັ່ນ ລັອດໃໝ່ ຊັ້ນ B2',
    submitNewBtn: 'ສົ່ງລາຍການຮ່າງ (ສິນຄ້າໃໝ່)',
    submitUpdateBtn: 'ສົ່ງລາຍການຮ່າງ (ອັບເດດ/ຮັບເພີ່ມ)',
    submitting: 'ກຳລັງສົ່ງລາຍການ...',
    clearBtn: 'ລ້າງຟອມ',
    refreshBtn: 'ໂຫຼດໃໝ່',
    editResubmitBtn: 'ແກ້ໄຂ ແລະ ສົ່ງໃໝ່',
    cameraHintHttps: 'ວາງບາໂຄດໃຫ້ຢູ່ໃນກອບກາງ ກ້ອງຈະອ່ານອັດຕະໂນມັດ',
    cameraBlockedHttp: 'ໂໝດ HTTP ໃຫ້ໃຊ້ປຸ່ມ "ຖ່າຍຮູບສະແກນ 1 ແຊະ" ຫຼື ເປີດຜ່ານ HTTPS ເພື່ອສະແກນສົດ',
    cameraPermissionDenied: 'ເບຣົາເຊີບໍ່ໄດ້ຮັບອະນຸຍາດໃຫ້ໃຊ້ກ້ອງ ກະລຸນາອະນຸຍາດສິດກ້ອງໃນການຕັ້ງຄ່າ',
    cameraNotFound: 'ບໍ່ພົບກ້ອງໃນອຸປະກອນນີ້ ກະລຸນາໃຊ້ປຸ່ມ "ຖ່າຍຮູບສະແກນ 1 ແຊະ"',
    cameraGenericError: 'ບໍ່ສາມາດເປີດກ້ອງສົດໄດ້ ກະລຸນາລອງໃໝ່ ຫຼື ໃຊ້ປຸ່ມ "ຖ່າຍຮູບສະແກນ 1 ແຊະ"',
    photoDecodeError: 'ບໍ່ສາມາດເປີດ ຫຼື ບີບອັດຮູບນີ້ໄດ້ (ຖ້າເປັນ HEIC ກະລຸນາຕັ້ງຄ່າກ້ອງເປັນ JPEG)',
    requestTimeout: 'ໝົດເວລາເຊື່ອມຕໍ່ເຊີບເວີ POS ກະລຸນາກວດສອບ Wi-Fi ແລ້ວລອງໃໝ່',
    foundLocalTitle: 'ພົບສິນຄ້ານີ້ໃນຮ້ານແລ້ວ (ໂໝດອັບເດດ/ຮັບເພີ່ມ)',
    foundUomPackPrefix: 'ບາໂຄດແພັກ UOM',
    foundMasterTitle: 'ດຶງຊື່ສິນຄ້າອັດຕະໂນມັດຈາກຖານຂໍ້ມູນອອບໄລນ໌ແລ້ວ',
    foundOffTitle: 'ດຶງຊື່ສິນຄ້າອັດຕະໂນມັດຈາກອອນໄລນ໌ແລ້ວ',
    notFoundTitle: 'ຍັງບໍ່ພົບໃນລະບົບ — ປ້ອນຂໍ້ມູນສິນຄ້າໃໝ່ໄດ້ເລີຍ',
    currentStock: 'ຄົງເຫຼືອປັດຈຸບັນ',
    statusPending: 'ລໍຖ້າອະນຸມັດ',
    statusApproved: 'ອະນຸມັດແລ້ວ',
    statusRejected: 'ສົ່ງກັບແກ້ໄຂ',
    noDraftsYet: 'ຍັງບໍ່ມີລາຍການທີ່ສົ່ງຈາກເຄື່ອງນີ້',
    submitSuccess: 'ສົ່ງລາຍການຮ່າງເຂົ້າຄິວ POS ສຳເລັດແລ້ວ!',
    revokedNotice: 'ສິດມືຖືເຄື່ອງນີ້ຖືກຍົກເລີກແລ້ວ ກະລຸນາສະແກນ QR ຈັບຄູ່ໃໝ່',
    unpairBtn: 'ເຊື່ອມຕໍ່ໃໝ່',
    photoRequired: 'ກະລຸນາຖ່າຍຮູບ ຫຼື ເລືອກຮູບສິນຄ້າກ່ອນສົ່ງ',
    invalidPrice: 'ກະລຸນາປ້ອນລາຄາຂາຍໃຫ້ຖືກຕ້ອງ (> 0)',
    invalidCost: 'ກະລຸນາປ້ອນລາຄາທຶນໃຫ້ຖືກຕ້ອງ (>= 0)',
    invalidQty: 'ກະລຸນາປ້ອນຈຳນວນຮັບເຂົ້າໃຫ້ຖືກຕ້ອງ (> 0)',
    invalidQtyUpdate: 'ກະລຸນາປ້ອນຈຳນວນຮັບເຂົ້າໃຫ້ຖືກຕ້ອງ (>= 0)',
    barcodeRequired: 'ກະລຸນາສະແກນ ຫຼື ປ້ອນບາໂຄດກ່ອນ',
    nameRequired: 'ກະລຸນາປ້ອນຊື່ສິນຄ້າ',
    catRequired: 'ກະລຸນາເລືອກໝວດໝູ່ສິນຄ້າ',
    unitRequired: 'ກະລຸນາລະບຸໜ່ວຍນັບ',
    scanFailedPhoto: 'ບໍ່ພົບບາໂຄດໃນຮູບນີ້ ກະລຸນາຖ່າຍໃໝ່ໃຫ້ຊັດເຈນ ຫຼື ພິມເລກເອງ',
  },
  en: {
    title: 'Scan & Add Products',
    subtitle: 'Submit product drafts for owner approval on POS',
    pairTitle: 'Pair Staff Phone with Store',
    pairDesc: 'Pair once — no PIN required. All submissions enter the POS Draft Queue for safe approval.',
    pairCodeLabel: 'Pairing Code from POS Screen',
    deviceNameLabel: 'Phone / Staff Name',
    deviceNamePlaceholder: 'e.g. Ann Stock Phone',
    pairBtn: 'Connect to Store',
    reconnectTitle: 'Cannot Reach POS Over Store Wi-Fi',
    reconnectDesc: 'This phone is still paired, but the POS server did not respond. Check your store Wi-Fi and make sure the Staff Scanner server is running.',
    retryConnectBtn: 'Retry Connection',
    tabScan: 'Scan & Form',
    tabDrafts: 'Submitted',
    liveScanBtn: 'Start Live Scanner',
    stopScanBtn: 'Stop Camera',
    torchOnBtn: 'Torch',
    torchOffBtn: 'Torch Off',
    photoScanBtn: 'Photo-Snap Scan',
    photoScanning: 'Decoding barcode...',
    lookupBtn: 'Lookup',
    lookingUp: 'Searching...',
    barcodeLabel: 'Barcode *',
    barcodePlaceholder: 'Scan or type barcode...',
    itemNameLabel: 'Product Name *',
    itemNamePlaceholder: 'e.g. Crystal Water 600ml',
    categoryLabel: 'Category *',
    noCategoriesNotice: 'No product categories exist on POS yet. Ask the store owner to create at least one category first.',
    unitLabel: 'Unit *',
    priceLabel: 'Selling Price *',
    costLabel: 'Unit Cost *',
    qtyLabel: 'Incoming Stock Qty *',
    qtyHintUpdate: '0 allowed for metadata/photo updates',
    photoLabel: 'Product Photo *',
    photoLabelOptional: 'Product Photo (optional update)',
    takePhotoBtn: 'Take / Choose Photo',
    retakePhotoBtn: 'Change Photo',
    removePhotoBtn: 'Remove',
    compressingPhoto: 'Optimizing photo...',
    notesLabel: 'Notes (optional)',
    notesPlaceholder: 'e.g. New batch, shelf B2',
    submitNewBtn: 'Submit New Product Draft',
    submitUpdateBtn: 'Submit Update / Restock Draft',
    submitting: 'Submitting...',
    clearBtn: 'Reset',
    refreshBtn: 'Refresh',
    editResubmitBtn: 'Edit & Resubmit',
    cameraHintHttps: 'Align barcode inside the center reticle for auto-scan',
    cameraBlockedHttp: 'HTTP mode: use "Photo-Snap Scan" or switch to Local HTTPS for live camera.',
    cameraPermissionDenied: 'Camera access was denied. Please grant camera permission in browser settings.',
    cameraNotFound: 'No camera detected on this device. Use "Photo-Snap Scan" or type the barcode manually.',
    cameraGenericError: 'Unable to open live camera. Please retry or use "Photo-Snap Scan".',
    photoDecodeError: 'Unable to decode or compress this photo (if HEIC, switch camera format to JPEG).',
    requestTimeout: 'POS server request timed out. Check your store Wi-Fi and retry.',
    foundLocalTitle: 'Existing store product found (Update / Restock mode)',
    foundUomPackPrefix: 'UOM Pack Barcode',
    foundMasterTitle: 'Auto-filled from Offline Master Dictionary',
    foundOffTitle: 'Auto-filled from Open Food Facts',
    notFoundTitle: 'New barcode — fill in details below',
    currentStock: 'Current stock',
    statusPending: 'Pending',
    statusApproved: 'Approved',
    statusRejected: 'Rejected',
    noDraftsYet: 'No drafts submitted from this phone yet',
    submitSuccess: 'Draft submitted to POS approval queue!',
    revokedNotice: 'This phone was disconnected. Please scan the Pairing QR on the POS screen again.',
    unpairBtn: 'Re-pair',
    photoRequired: 'Please take or choose a product photo before submitting.',
    invalidPrice: 'Please enter a valid selling price (> 0).',
    invalidCost: 'Please enter a valid unit cost (>= 0).',
    invalidQty: 'Please enter a valid incoming stock quantity (> 0).',
    invalidQtyUpdate: 'Please enter a valid incoming stock quantity (>= 0).',
    barcodeRequired: 'Please scan or enter a barcode first.',
    nameRequired: 'Please enter a product name.',
    catRequired: 'Please select a category.',
    unitRequired: 'Please enter a unit name.',
    scanFailedPhoto: 'No barcode detected in that photo. Try a closer shot or enter manually.',
  },
};

function getInitialLang(): UiLang {
  try {
    const saved = window.localStorage.getItem(LANG_STORAGE_KEY);
    if (saved === 'lo' || saved === 'th' || saved === 'en') return saved;
  } catch {
    // ignore
  }
  const docLang = document.documentElement.lang;
  if (docLang === 'lo' || docLang === 'th' || docLang === 'en') return docLang;
  return 'th';
}

function formatMilliForDisplay(milli: number): string {
  const safe = Math.trunc(Number(milli) || 0);
  const whole = Math.floor(Math.abs(safe) / 1000);
  const frac = Math.abs(safe) % 1000;
  const sign = safe < 0 ? '-' : '';
  if (frac === 0) return `${sign}${whole}`;
  return `${sign}${whole}.${String(frac).padStart(3, '0').replace(/0+$/, '')}`;
}

function generateClientSubmissionKey(): string {
  const rand = Math.floor(Math.random() * 0xffffffff).toString(36);
  return `sub-${Date.now().toString(36)}-${rand}`;
}

let sharedBeepAudioCtx: AudioContext | null = null;

function playBeep(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (AudioCtx) {
      if (!sharedBeepAudioCtx || sharedBeepAudioCtx.state === 'closed') {
        sharedBeepAudioCtx = new AudioCtx();
      }
      if (sharedBeepAudioCtx.state === 'suspended') {
        void sharedBeepAudioCtx.resume().catch(() => {});
      }
      const ctx = sharedBeepAudioCtx;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1480, ctx.currentTime);
      gain.gain.setValueAtTime(0.14, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.11);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.12);
    }
  } catch {
    // ignore
  }
  try {
    navigator.vibrate?.(45);
  } catch {
    // ignore
  }
}

const MAX_COMPRESSED_DATA_URL_LEN = 1_600_000;

async function compressPhotoFileToJpegDataUrl(file: File, errorMsg: string): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(errorMsg));
      el.src = objectUrl;
    });
    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    if (natW <= 0 || natH <= 0) {
      throw new Error(errorMsg);
    }

    const attempts: ReadonlyArray<readonly [number, number]> = [
      [900, 0.78],
      [760, 0.68],
      [640, 0.58],
      [520, 0.48],
    ];

    let lastDataUrl = '';
    for (const [maxEdge, quality] of attempts) {
      const scale = Math.min(1, maxEdge / Math.max(natW, natH));
      const w = Math.max(1, Math.round(natW * scale));
      const h = Math.max(1, Math.round(natH * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error(errorMsg);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      lastDataUrl = canvas.toDataURL('image/jpeg', quality);
      if (lastDataUrl.length <= MAX_COMPRESSED_DATA_URL_LEN) {
        return lastDataUrl;
      }
    }
    return lastDataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function escapeHtml(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function bootStaffScannerApp(): void {
  const root = document.getElementById('staffAppRoot');
  if (!root) return;

  let lang: UiLang = getInitialLang();
  let token = '';
  try {
    token = window.localStorage.getItem(TOKEN_STORAGE_KEY) || '';
  } catch {
    token = '';
  }

  // Capture `?pair=` once and clean it from browser address bar / history immediately.
  const initialParams = new URLSearchParams(window.location.search);
  let savedPairCode = (initialParams.get('pair') || '').trim().toUpperCase();
  if (savedPairCode && typeof window.history?.replaceState === 'function') {
    try {
      window.history.replaceState(null, '', window.location.pathname);
    } catch {
      // ignore
    }
  }
  let savedPairDeviceName = (() => {
    try {
      return window.localStorage.getItem(STAFF_NAME_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  })();

  let session: StaffSessionPayload | null = null;
  let sessionLoadFailedNetwork = false;
  let activeTab: 'SCAN' | 'DRAFTS' = 'SCAN';
  let currentLookup: BarcodeLookupResultDto | null = null;
  let capturedPhotoDataUrl: string | null = null;
  let existingImagePreviewUrl: string | null = null;
  let pendingSubmissionKey: string = generateClientSubmissionKey();
  let cameraStream: MediaStream | null = null;
  let cameraTrack: MediaStreamTrack | null = null;
  let torchSupported = false;
  let torchEnabled = false;
  let cameraStartEpoch = 0;
  let scannerTimer: number | null = null;
  let scannerSession: VideoBarcodeScannerSession | null = null;
  let scanningBusy = false;
  let lookupSeq = 0;
  let lookupAbortController: AbortController | null = null;
  let bannerMsg: { text: string; tone: 'success' | 'error' | 'info' } | null = null;
  let savedFormValues: {
    barcode: string;
    itemName: string;
    categoryId: string;
    unitName: string;
    price: string;
    cost: string;
    qty: string;
    notes: string;
  } | null = null;

  const tr = (key: string): string => I18N[lang][key] ?? I18N.en[key] ?? key;

  const isLookupMatchingBarcode = (rawBarcode: string): boolean => {
    if (!currentLookup) return false;
    const a = normalizeBarcodeKey(currentLookup.barcode).toUpperCase();
    const b = normalizeBarcodeKey(rawBarcode).toUpperCase();
    return Boolean(a && b && a === b);
  };

  const captureFormValues = () => {
    const pairCodeEl = document.getElementById('pairCodeInput') as HTMLInputElement | null;
    const pairDevEl = document.getElementById('deviceNameInput') as HTMLInputElement | null;
    if (pairCodeEl) savedPairCode = pairCodeEl.value;
    if (pairDevEl) savedPairDeviceName = pairDevEl.value;

    const barcodeEl = document.getElementById('barcodeInput') as HTMLInputElement | null;
    if (!barcodeEl) return;
    savedFormValues = {
      barcode: barcodeEl.value,
      itemName: (document.getElementById('itemNameInput') as HTMLInputElement | null)?.value ?? '',
      categoryId: (document.getElementById('categorySelect') as HTMLSelectElement | null)?.value ?? '',
      unitName: (document.getElementById('unitInput') as HTMLInputElement | null)?.value ?? '',
      price: (document.getElementById('priceInput') as HTMLInputElement | null)?.value ?? '',
      cost: (document.getElementById('costInput') as HTMLInputElement | null)?.value ?? '',
      qty: (document.getElementById('qtyInput') as HTMLInputElement | null)?.value ?? '1',
      notes: (document.getElementById('notesInput') as HTMLInputElement | null)?.value ?? '',
    };
  };

  const restoreFormValues = () => {
    if (!savedFormValues) return;
    const setVal = (id: string, val: string) => {
      const el = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null;
      if (el) el.value = val;
    };
    setVal('barcodeInput', savedFormValues.barcode);
    setVal('itemNameInput', savedFormValues.itemName);
    if (savedFormValues.categoryId) {
      setVal('categorySelect', savedFormValues.categoryId);
    }
    setVal('unitInput', savedFormValues.unitName);
    setVal('priceInput', savedFormValues.price);
    setVal('costInput', savedFormValues.cost);
    setVal('qtyInput', savedFormValues.qty);
    setVal('notesInput', savedFormValues.notes);
  };

  const showBanner = (text: string, tone: 'success' | 'error' | 'info', scrollIntoView = true) => {
    bannerMsg = { text, tone };
    const el = document.getElementById('statusBanner');
    if (el) {
      el.className = `banner banner-${tone}`;
      el.textContent = text;
      el.style.display = 'block';
      if (scrollIntoView && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }
  };

  const clearBanner = () => {
    bannerMsg = null;
    const el = document.getElementById('statusBanner');
    if (el) {
      el.style.display = 'none';
      el.textContent = '';
    }
  };

  const updateTorchButton = () => {
    const torchBtn = document.getElementById('torchToggleBtn') as HTMLButtonElement | null;
    if (!torchBtn) return;
    torchBtn.style.display = torchSupported && cameraStream ? 'inline-flex' : 'none';
    torchBtn.className = `camera-torch-btn${torchEnabled ? ' active' : ''}`;
    torchBtn.textContent = torchEnabled ? `🔦 ${tr('torchOffBtn')}` : `🔦 ${tr('torchOnBtn')}`;
    torchBtn.setAttribute('aria-pressed', String(torchEnabled));
  };

  const stopCamera = () => {
    cameraStartEpoch += 1;
    if (scannerTimer !== null) {
      window.clearInterval(scannerTimer);
      scannerTimer = null;
    }
    if (cameraStream) {
      for (const track of cameraStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      cameraStream = null;
    }
    cameraTrack = null;
    torchSupported = false;
    torchEnabled = false;
    scannerSession = null;
    scanningBusy = false;
    const video = document.getElementById('liveCameraVideo') as HTMLVideoElement | null;
    if (video) {
      try {
        video.pause();
        video.srcObject = null;
      } catch {
        // ignore
      }
    }
    const box = document.getElementById('cameraViewportBox');
    if (box) box.style.display = 'none';
    const btn = document.getElementById('toggleCameraBtn');
    if (btn) btn.textContent = tr('liveScanBtn');
    updateTorchButton();
  };

  // Release camera tracks immediately when app is backgrounded or page is unloaded.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopCamera();
  });
  window.addEventListener('pagehide', () => {
    stopCamera();
  });

  const resetForm = () => {
    currentLookup = null;
    capturedPhotoDataUrl = null;
    existingImagePreviewUrl = null;
    savedFormValues = null;
    pendingSubmissionKey = generateClientSubmissionKey();
    const ids = ['barcodeInput', 'itemNameInput', 'priceInput', 'costInput', 'notesInput'];
    for (const id of ids) {
      const el = document.getElementById(id) as HTMLInputElement | null;
      if (el) el.value = '';
    }
    const catEl = document.getElementById('categorySelect') as HTMLSelectElement | null;
    if (catEl && session && session.categories.length > 0) {
      catEl.value = session.categories[0]!.id;
    }
    const unitEl = document.getElementById('unitInput') as HTMLInputElement | null;
    if (unitEl) {
      unitEl.value = resolveUnitPresetsForSession(session, lang)[0] || 'ชิ้น';
    }
    const qtyEl = document.getElementById('qtyInput') as HTMLInputElement | null;
    if (qtyEl) qtyEl.value = '1';
    renderLookupResultCard();
    updatePhotoPreview();
  };

  const apiFetch = async <T,>(
    path: string,
    init?: RequestInit & { timeoutMs?: number }
  ): Promise<T> => {
    const headers: Record<string, string> = {
      ...(init?.headers as Record<string, string> | undefined),
      'Accept-Language': lang,
      'X-Rube-Locale': lang,
    };
    if (token) {
      headers['X-Staff-Device-Token'] = token;
    }

    const timeoutMs = init?.timeoutMs ?? 15_000;
    const timeoutController = new AbortController();
    const callerSignal = init?.signal;
    const onCallerAbort = () => timeoutController.abort();
    if (callerSignal) {
      if (callerSignal.aborted) {
        timeoutController.abort();
      } else {
        callerSignal.addEventListener('abort', onCallerAbort, { once: true });
      }
    }
    const timeoutId = window.setTimeout(() => timeoutController.abort(), timeoutMs);

    let res: Response;
    try {
      res = await fetch(path, {
        ...init,
        credentials: 'same-origin',
        headers,
        signal: timeoutController.signal,
      });
    } catch (err) {
      if (callerSignal?.aborted) {
        throw err;
      }
      if (timeoutController.signal.aborted) {
        throw new Error(tr('requestTimeout'));
      }
      throw err;
    } finally {
      window.clearTimeout(timeoutId);
      if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
    }

    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.status === 401 && path !== '/staff-api/pair') {
      const hadActiveSession = Boolean(session || token);
      token = '';
      session = null;
      sessionLoadFailedNetwork = false;
      try {
        window.localStorage.removeItem(TOKEN_STORAGE_KEY);
      } catch {
        // ignore
      }
      stopCamera();
      resetForm();
      render();
      if (hadActiveSession) {
        showBanner(tr('revokedNotice'), 'error');
      }
      throw new Error(String(data.error || 'Unauthorized'));
    }
    if (!res.ok) {
      throw new Error(String(data.error || `HTTP ${res.status}`));
    }
    return data as T;
  };

  const toggleTorch = async () => {
    if (!cameraTrack || !torchSupported) return;
    const next = !torchEnabled;
    try {
      await cameraTrack.applyConstraints({
        advanced: [{ torch: next } as unknown as MediaTrackConstraintSet],
      });
      torchEnabled = next;
      updateTorchButton();
    } catch {
      torchSupported = false;
      torchEnabled = false;
      updateTorchButton();
    }
  };

  const startLiveCamera = async () => {
    if (typeof window !== 'undefined' && !window.isSecureContext) {
      showBanner(tr('cameraBlockedHttp'), 'info');
      return;
    }
    const canStream =
      typeof navigator !== 'undefined' &&
      Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function');
    if (!canStream) {
      showBanner(tr('cameraBlockedHttp'), 'info');
      return;
    }

    stopCamera();
    const myEpoch = ++cameraStartEpoch;
    let acquiredStream: MediaStream | null = null;
    try {
      acquiredStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      if (myEpoch !== cameraStartEpoch) {
        for (const t of acquiredStream.getTracks()) {
          try {
            t.stop();
          } catch {
            // ignore
          }
        }
        return;
      }

      cameraStream = acquiredStream;
      const vTrack = acquiredStream.getVideoTracks()[0] ?? null;
      cameraTrack = vTrack;
      if (vTrack) {
        vTrack.addEventListener('ended', () => {
          if (cameraTrack === vTrack) stopCamera();
        });
        try {
          const caps =
            typeof vTrack.getCapabilities === 'function'
              ? (vTrack.getCapabilities() as Record<string, unknown>)
              : {};
          torchSupported = Boolean(caps.torch);
          if (
            Array.isArray(caps.focusMode) &&
            (caps.focusMode as unknown[]).includes('continuous')
          ) {
            void vTrack
              .applyConstraints({
                advanced: [{ focusMode: 'continuous' } as unknown as MediaTrackConstraintSet],
              })
              .catch(() => {});
          }
        } catch {
          torchSupported = false;
        }
      }

      const box = document.getElementById('cameraViewportBox');
      const video = document.getElementById('liveCameraVideo') as HTMLVideoElement | null;
      const btn = document.getElementById('toggleCameraBtn');
      if (box) box.style.display = 'block';
      if (btn) btn.textContent = tr('stopScanBtn');
      updateTorchButton();

      if (video) {
        video.srcObject = acquiredStream;
        await video.play();
      }
      if (myEpoch !== cameraStartEpoch) {
        stopCamera();
        return;
      }

      scannerSession = createVideoBarcodeScannerSession();
      scannerTimer = window.setInterval(async () => {
        if (scanningBusy || !video || !scannerSession || myEpoch !== cameraStartEpoch) return;
        scanningBusy = true;
        try {
          const hit = await scannerSession.scanVideoFrame(video);
          if (hit?.rawValue && myEpoch === cameraStartEpoch) {
            playBeep();
            stopCamera();
            const input = document.getElementById('barcodeInput') as HTMLInputElement | null;
            if (input) input.value = hit.rawValue;
            await performBarcodeLookup(hit.rawValue);
          }
        } catch {
          // ignore frame errors
        } finally {
          scanningBusy = false;
        }
      }, 180);
    } catch (err) {
      if (acquiredStream) {
        for (const t of acquiredStream.getTracks()) {
          try {
            t.stop();
          } catch {
            // ignore
          }
        }
      }
      stopCamera();
      const errName = err instanceof Error ? err.name : '';
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        showBanner(tr('cameraPermissionDenied'), 'error');
      } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
        showBanner(tr('cameraNotFound'), 'error');
      } else {
        showBanner(tr('cameraGenericError'), 'info');
      }
    }
  };

  const renderLookupResultCard = () => {
    const host = document.getElementById('lookupResultCard');
    const qtyHintEl = document.getElementById('qtyFieldHint');
    const photoLabelEl = document.getElementById('photoFieldLabel');
    if (!host || !session) return;

    const isLocalUpdate = Boolean(
      currentLookup?.tier === 'LOCAL_STORE' && currentLookup.existingVariant
    );
    if (qtyHintEl) {
      qtyHintEl.textContent = isLocalUpdate ? tr('qtyHintUpdate') : '';
    }
    if (photoLabelEl) {
      photoLabelEl.textContent = isLocalUpdate ? tr('photoLabelOptional') : tr('photoLabel');
    }

    if (!currentLookup) {
      host.style.display = 'none';
      host.innerHTML = '';
    } else {
      host.style.display = 'block';
      if (currentLookup.tier === 'LOCAL_STORE' && currentLookup.existingVariant) {
        const ev = currentLookup.existingVariant;
        const pack = currentLookup.matchedUomPack;
        host.className = 'lookup-card lookup-local';
        host.innerHTML = `
          <div class="lookup-title">${escapeHtml(tr('foundLocalTitle'))}</div>
          <div class="lookup-body">
            ${ev.imageUrl ? `<img src="${escapeHtml(ev.imageUrl)}" alt="" class="lookup-thumb" />` : ''}
            <div>
              <div class="lookup-name">${escapeHtml(ev.itemName)}</div>
              <div class="lookup-meta">${escapeHtml(formatMoney(ev.priceSatang, session.currencyCode))} · ${escapeHtml(tr('currentStock'))}: ${escapeHtml(formatMilliForDisplay(ev.inStockMilli))} ${escapeHtml(ev.unitName)}</div>
              ${
                pack
                  ? `<div class="uom-pack-pill">${escapeHtml(tr('foundUomPackPrefix'))}: 1 ${escapeHtml(pack.uomName)} = ${escapeHtml(formatMilliForDisplay(pack.conversionFactorMilli))} ${escapeHtml(ev.unitName)}</div>`
                  : ''
              }
            </div>
          </div>
        `;
      } else if (currentLookup.tier === 'OFFLINE_MASTER' && currentLookup.suggestion) {
        host.className = 'lookup-card lookup-auto';
        host.innerHTML = `
          <div class="lookup-title">✨ ${escapeHtml(tr('foundMasterTitle'))}</div>
          <div class="lookup-meta">${escapeHtml(currentLookup.suggestion.itemName)}</div>
        `;
      } else if (currentLookup.tier === 'OPEN_FOOD_FACTS' && currentLookup.suggestion) {
        host.className = 'lookup-card lookup-auto';
        host.innerHTML = `
          <div class="lookup-title">✨ ${escapeHtml(getOnlineFoundTitle(session.businessProfile, lang, tr('foundOffTitle')))}</div>
          <div class="lookup-meta">${escapeHtml(currentLookup.suggestion.itemName)}</div>
        `;
      } else {
        host.className = 'lookup-card lookup-new';
        host.innerHTML = `<div class="lookup-title">${escapeHtml(tr('notFoundTitle'))}</div>`;
      }
    }

    const submitBtn = document.getElementById('submitDraftBtn');
    if (submitBtn) {
      submitBtn.textContent = isLocalUpdate ? tr('submitUpdateBtn') : tr('submitNewBtn');
    }
  };

  const updatePhotoPreview = () => {
    const preview = document.getElementById('photoPreviewImg') as HTMLImageElement | null;
    const btn = document.getElementById('takePhotoLabel');
    const removeBtn = document.getElementById('removePhotoBtn') as HTMLButtonElement | null;
    const src = capturedPhotoDataUrl || existingImagePreviewUrl;
    if (preview) {
      if (src) {
        preview.src = src;
        preview.style.display = 'block';
      } else {
        preview.removeAttribute('src');
        preview.style.display = 'none';
      }
    }
    if (btn) {
      btn.textContent = src ? tr('retakePhotoBtn') : tr('takePhotoBtn');
    }
    if (removeBtn) {
      removeBtn.style.display = capturedPhotoDataUrl ? 'inline-flex' : 'none';
    }
  };

  const performBarcodeLookup = async (rawBarcode: string) => {
    if (!session) return;
    const clean = normalizeBarcodeKey(rawBarcode);
    if (!clean) return;
    clearBanner();

    lookupSeq += 1;
    const mySeq = lookupSeq;
    if (lookupAbortController) {
      lookupAbortController.abort();
    }
    const controller = new AbortController();
    lookupAbortController = controller;

    const lookupBtn = document.getElementById('lookupBtn') as HTMLButtonElement | null;
    if (lookupBtn) {
      lookupBtn.disabled = true;
      lookupBtn.textContent = tr('lookingUp');
    }

    try {
      const result = await apiFetch<BarcodeLookupResultDto>(
        `/staff-api/lookup?barcode=${encodeURIComponent(clean)}`,
        { signal: controller.signal }
      );
      if (mySeq !== lookupSeq) return;

      currentLookup = result;
      pendingSubmissionKey = generateClientSubmissionKey();

      const nameEl = document.getElementById('itemNameInput') as HTMLInputElement | null;
      const catEl = document.getElementById('categorySelect') as HTMLSelectElement | null;
      const unitEl = document.getElementById('unitInput') as HTMLInputElement | null;
      const priceEl = document.getElementById('priceInput') as HTMLInputElement | null;
      const costEl = document.getElementById('costInput') as HTMLInputElement | null;
      const qtyEl = document.getElementById('qtyInput') as HTMLInputElement | null;
      const notesEl = document.getElementById('notesInput') as HTMLInputElement | null;

      // Always clear stale product fields from previous scan before applying new lookup result
      capturedPhotoDataUrl = null;
      existingImagePreviewUrl = null;
      if (nameEl) nameEl.value = '';
      if (catEl && session.categories.length > 0) catEl.value = session.categories[0]!.id;
      if (priceEl) priceEl.value = '';
      if (costEl) costEl.value = '';
      if (notesEl) notesEl.value = '';
      if (qtyEl) qtyEl.value = '1';
      if (unitEl) {
        unitEl.value = resolveUnitPresetsForSession(session, lang)[0] || 'ชิ้น';
      }

      if (result.tier === 'LOCAL_STORE' && result.existingVariant) {
        const ev = result.existingVariant;
        const pack = result.matchedUomPack;
        if (nameEl) nameEl.value = ev.itemName;
        if (catEl && ev.categoryId) catEl.value = ev.categoryId;
        if (unitEl) unitEl.value = pack ? pack.uomName : ev.unitName;
        if (priceEl) {
          priceEl.value = formatMinorAmountForInput(
            pack ? pack.retailPriceSatang : ev.priceSatang,
            session.currencyCode
          );
        }
        if (costEl) {
          costEl.value = formatMicroUnitCostForInput(ev.costMicroBaht, session.currencyCode);
        }
        existingImagePreviewUrl = ev.imageUrl;
      } else if (result.suggestion) {
        if (nameEl) nameEl.value = result.suggestion.itemName;
        if (unitEl && result.suggestion.unitName) unitEl.value = result.suggestion.unitName;
      }

      captureFormValues();
      renderLookupResultCard();
      updatePhotoPreview();
    } catch (err) {
      if (controller.signal.aborted) return;
      showBanner(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      if (mySeq === lookupSeq && lookupBtn) {
        lookupBtn.disabled = false;
        lookupBtn.textContent = tr('lookupBtn');
      }
    }
  };

  const refreshDrafts = async () => {
    if (!session) return;
    const refreshBtn = document.getElementById('refreshDraftsBtn') as HTMLButtonElement | null;
    if (refreshBtn) refreshBtn.disabled = true;
    try {
      const data = await apiFetch<{ drafts: StaffProductDraftDto[] }>('/staff-api/my-drafts');
      session.recentDrafts = data.drafts;
      renderDraftsList();
    } catch (err) {
      showBanner(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      if (refreshBtn) refreshBtn.disabled = false;
    }
  };

  const populateRejectedDraftForEdit = (draft: StaffProductDraftDto) => {
    if (!session) return;
    clearBanner();
    currentLookup = null;
    capturedPhotoDataUrl = null;
    existingImagePreviewUrl = null;
    pendingSubmissionKey = generateClientSubmissionKey();
    savedFormValues = {
      barcode: draft.barcode,
      itemName: draft.itemName,
      categoryId: draft.categoryId || session.categories[0]?.id || '',
      unitName: draft.unitName,
      price: formatMinorAmountForInput(draft.priceSatang, session.currencyCode),
      cost: formatMicroUnitCostForInput(draft.costMicroBaht, session.currencyCode),
      qty: formatMilliForDisplay(draft.receiveQtyMilli),
      notes: draft.notes || '',
    };
    activeTab = 'SCAN';
    render();
    if (draft.rejectionReason) {
      showBanner(`${tr('statusRejected')}: ${draft.rejectionReason}`, 'info');
    }
  };

  const renderDraftsList = () => {
    const listHost = document.getElementById('draftsListHost');
    if (!listHost || !session) return;
    const countBadge = document.getElementById('draftsCountBadge');
    if (countBadge) countBadge.textContent = String(session.recentDrafts.length);
    if (session.recentDrafts.length === 0) {
      listHost.innerHTML = `<div class="empty-box">${escapeHtml(tr('noDraftsYet'))}</div>`;
      return;
    }
    listHost.innerHTML = session.recentDrafts
      .map((d) => {
        const statusClass =
          d.status === 'APPROVED'
            ? 'badge-approved'
            : d.status === 'REJECTED'
              ? 'badge-rejected'
              : 'badge-pending';
        const statusText =
          d.status === 'APPROVED'
            ? tr('statusApproved')
            : d.status === 'REJECTED'
              ? tr('statusRejected')
              : tr('statusPending');
        const thumbUrl =
          d.draftImageUrl ||
          d.imageDataUrl ||
          (d.approvedImageUrl && d.approvedImageUrl.startsWith('/api/catalog/image/')
            ? d.approvedImageUrl.replace('/api/catalog/image/', '/staff-api/product-image/')
            : null);
        return `
          <article class="draft-row">
            <div class="draft-row-top">
              ${thumbUrl ? `<img src="${escapeHtml(thumbUrl)}" alt="" class="draft-thumb" />` : '<div class="draft-thumb draft-thumb-empty">📦</div>'}
              <div class="draft-info">
                <div class="draft-title-line">
                  <span class="draft-name">${escapeHtml(d.itemName)}</span>
                  <span class="status-pill ${statusClass}">${escapeHtml(statusText)}</span>
                </div>
                <div class="draft-sub">
                  <code>${escapeHtml(d.barcode)}</code> · ${escapeHtml(formatMoney(d.priceSatang, session!.currencyCode))} · +${escapeHtml(formatMilliForDisplay(d.receiveQtyMilli))} ${escapeHtml(d.unitName)}
                </div>
                ${d.rejectionReason ? `<div class="draft-reject">${escapeHtml(d.rejectionReason)}</div>` : ''}
                ${
                  d.status === 'REJECTED'
                    ? `<div class="draft-actions"><button type="button" class="btn btn-secondary btn-sm" data-resubmit-draft-id="${escapeHtml(d.draftId)}">${escapeHtml(tr('editResubmitBtn'))}</button></div>`
                    : ''
                }
              </div>
            </div>
          </article>
        `;
      })
      .join('');

    listHost.querySelectorAll<HTMLButtonElement>('[data-resubmit-draft-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const draftId = btn.dataset.resubmitDraftId;
        const found = session?.recentDrafts.find((x) => x.draftId === draftId);
        if (found) populateRejectedDraftForEdit(found);
      });
    });
  };

  const render = () => {
    const langButtons = (['lo', 'th', 'en'] as const)
      .map(
        (code) =>
          `<button type="button" class="lang-btn ${lang === code ? 'active' : ''}" data-lang="${code}">${code === 'lo' ? 'ລາວ' : code === 'th' ? 'ไทย' : 'EN'}</button>`
      )
      .join('');

    // Reconnect screen when paired token exists but Wi-Fi / server was temporarily unreachable
    if (token && !session && sessionLoadFailedNetwork) {
      root.innerHTML = `
        <header class="top-bar">
          <div class="brand">
            <span class="brand-dot">R</span>
            <div>
              <div class="brand-title">RUBE POS Staff</div>
              <div class="brand-sub">${escapeHtml(tr('title'))}</div>
            </div>
          </div>
          <div class="lang-group">${langButtons}</div>
        </header>
        <main class="wrap">
          <div id="statusBanner" class="banner" role="status" aria-live="polite" style="display:none;"></div>
          <section class="card reconnect-card">
            <h1>${escapeHtml(tr('reconnectTitle'))}</h1>
            <p class="muted">${escapeHtml(tr('reconnectDesc'))}</p>
            <div class="reconnect-actions">
              <button type="button" id="retryConnectBtn" class="btn btn-primary btn-full">${escapeHtml(tr('retryConnectBtn'))}</button>
              <button type="button" id="unpairReconnectBtn" class="link-btn">${escapeHtml(tr('unpairBtn'))}</button>
            </div>
          </section>
        </main>
      `;
      bindLangButtons();
      document.getElementById('retryConnectBtn')?.addEventListener('click', () => {
        clearBanner();
        void loadSession();
      });
      document.getElementById('unpairReconnectBtn')?.addEventListener('click', () => {
        stopCamera();
        token = '';
        session = null;
        sessionLoadFailedNetwork = false;
        resetForm();
        try {
          window.localStorage.removeItem(TOKEN_STORAGE_KEY);
        } catch {
          // ignore
        }
        render();
      });
      if (bannerMsg) showBanner(bannerMsg.text, bannerMsg.tone, false);
      return;
    }

    if (!token || !session) {
      root.innerHTML = `
        <header class="top-bar">
          <div class="brand">
            <span class="brand-dot">R</span>
            <div>
              <div class="brand-title">RUBE POS Staff</div>
              <div class="brand-sub">${escapeHtml(tr('title'))}</div>
            </div>
          </div>
          <div class="lang-group">${langButtons}</div>
        </header>
        <main class="wrap">
          <div id="statusBanner" class="banner" role="status" aria-live="polite" style="display:none;"></div>
          <section class="card pair-card">
            <h1>${escapeHtml(tr('pairTitle'))}</h1>
            <p class="muted">${escapeHtml(tr('pairDesc'))}</p>
            <form id="pairForm" class="form-stack">
              <label class="field">
                <span>${escapeHtml(tr('pairCodeLabel'))}</span>
                <input id="pairCodeInput" type="text" required autocomplete="off" value="${escapeHtml(savedPairCode)}" placeholder="ABCD1234" class="input mono-upper" />
              </label>
              <label class="field">
                <span>${escapeHtml(tr('deviceNameLabel'))}</span>
                <input id="deviceNameInput" type="text" value="${escapeHtml(savedPairDeviceName)}" placeholder="${escapeHtml(tr('deviceNamePlaceholder'))}" class="input" />
              </label>
              <button type="submit" id="pairSubmitBtn" class="btn btn-primary btn-full">${escapeHtml(tr('pairBtn'))}</button>
            </form>
          </section>
        </main>
      `;

      bindLangButtons();
      const pairForm = document.getElementById('pairForm');
      pairForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        clearBanner();
        const codeEl = document.getElementById('pairCodeInput') as HTMLInputElement | null;
        const nameEl = document.getElementById('deviceNameInput') as HTMLInputElement | null;
        const btn = document.getElementById('pairSubmitBtn') as HTMLButtonElement | null;
        const pairingCode = (codeEl?.value || '').trim();
        const deviceName = (nameEl?.value || '').trim() || 'Staff Phone';
        savedPairCode = pairingCode;
        savedPairDeviceName = deviceName;
        if (btn) btn.disabled = true;
        try {
          const res = await apiFetch<{ deviceToken?: string }>('/staff-api/pair', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pairingCode, deviceName }),
          });
          // R3-M02: Pure-Rust server authenticates via HttpOnly cookie (no deviceToken in JSON);
          // retain optional localStorage fallback only when legacy TS server supplies deviceToken.
          token = typeof res.deviceToken === 'string' ? res.deviceToken : '';
          savedPairCode = '';
          try {
            if (token) {
              window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
            } else {
              window.localStorage.removeItem(TOKEN_STORAGE_KEY);
            }
            window.localStorage.setItem(STAFF_NAME_STORAGE_KEY, deviceName);
          } catch {
            // ignore
          }
          await loadSession();
        } catch (err) {
          showBanner(err instanceof Error ? err.message : String(err), 'error');
        } finally {
          if (btn) btn.disabled = false;
        }
      });
      if (bannerMsg) showBanner(bannerMsg.text, bannerMsg.tone, false);
      return;
    }

    const currencySymbol = session.currencyCode === 'LAK' ? '₭' : '฿';
    const priceInputMode = session.currencyCode === 'LAK' ? 'numeric' : 'decimal';
    const hasCategories = session.categories.length > 0;
    const categoryOptions = hasCategories
      ? session.categories
          .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`)
          .join('')
      : `<option value="">--</option>`;
    const langUnitPresets = resolveUnitPresetsForSession(session, lang);
    const unitChips = langUnitPresets
      .map(
        (u) => `<button type="button" class="chip" data-unit="${escapeHtml(u)}">${escapeHtml(u)}</button>`
      )
      .join('');
    const itemNamePlaceholder = getProfileItemNamePlaceholder(
      session.businessProfile,
      lang,
      tr('itemNamePlaceholder')
    );
    const notesPlaceholder = getProfileNotesPlaceholder(
      session.businessProfile,
      lang,
      tr('notesPlaceholder')
    );

    root.innerHTML = `
      <header class="top-bar">
        <div class="brand">
          <span class="brand-dot">R</span>
          <div>
            <div class="brand-title">${escapeHtml(session.storeName || 'RUBE POS')}</div>
            <div class="brand-sub">${escapeHtml(session.device.deviceName)} · ${escapeHtml(tr('subtitle'))}</div>
          </div>
        </div>
        <div class="lang-group">${langButtons}</div>
      </header>

      <div class="tab-bar" role="tablist">
        <button type="button" id="tabScanBtn" role="tab" aria-controls="scanPane" aria-selected="${activeTab === 'SCAN'}" class="tab-btn ${activeTab === 'SCAN' ? 'active' : ''}">${escapeHtml(tr('tabScan'))}</button>
        <button type="button" id="tabDraftsBtn" role="tab" aria-controls="draftsPane" aria-selected="${activeTab === 'DRAFTS'}" class="tab-btn ${activeTab === 'DRAFTS' ? 'active' : ''}">
          ${escapeHtml(tr('tabDrafts'))} <span id="draftsCountBadge" class="count-pill">${session.recentDrafts.length}</span>
        </button>
      </div>

      <main class="wrap">
        <div id="statusBanner" class="banner" role="status" aria-live="polite" style="display:none;"></div>
        ${!hasCategories ? `<div class="banner banner-error" role="alert">${escapeHtml(tr('noCategoriesNotice'))}</div>` : ''}

        <section id="scanPane" role="tabpanel" aria-labelledby="tabScanBtn" style="display:${activeTab === 'SCAN' ? 'block' : 'none'};">
          <!-- Dual-Mode Barcode Scanner Card -->
          <div class="card scanner-card">
            <div class="scanner-actions">
              <button type="button" id="toggleCameraBtn" class="btn btn-primary">${escapeHtml(tr('liveScanBtn'))}</button>
              <label class="btn btn-secondary">
                <span id="photoScanLabel">${escapeHtml(tr('photoScanBtn'))}</span>
                <input id="photoScanInput" type="file" accept="image/*" capture="environment" style="display:none;" />
              </label>
            </div>
            <div id="cameraViewportBox" class="camera-box" style="display:none;">
              <video id="liveCameraVideo" playsinline muted class="camera-video"></video>
              <div class="camera-reticle"></div>
              <div class="camera-overlay-top">
                <button type="button" id="torchToggleBtn" class="camera-torch-btn" style="display:none;" aria-pressed="false">🔦 ${escapeHtml(tr('torchOnBtn'))}</button>
              </div>
              <div class="camera-caption">${escapeHtml(tr('cameraHintHttps'))}</div>
            </div>
            <div class="barcode-field">
              <label for="barcodeInput">${escapeHtml(tr('barcodeLabel'))}</label>
              <div class="barcode-row">
                <input id="barcodeInput" type="text" inputmode="text" autocomplete="off" placeholder="${escapeHtml(tr('barcodePlaceholder'))}" class="input mono" />
                <button type="button" id="lookupBtn" class="btn btn-secondary">${escapeHtml(tr('lookupBtn'))}</button>
              </div>
            </div>
            <div id="lookupResultCard" class="lookup-card" role="status" aria-live="polite" style="display:none;"></div>
          </div>

          <!-- Full Required Product Draft Form -->
          <form id="draftForm" class="card form-stack">
            <label class="field">
              <span>${escapeHtml(tr('itemNameLabel'))}</span>
              <input id="itemNameInput" type="text" required placeholder="${escapeHtml(itemNamePlaceholder)}" class="input" />
            </label>

            <div class="grid-2">
              <label class="field">
                <span>${escapeHtml(tr('categoryLabel'))}</span>
                <select id="categorySelect" required class="input" ${!hasCategories ? 'disabled' : ''}>${categoryOptions}</select>
              </label>
              <label class="field">
                <span>${escapeHtml(tr('unitLabel'))}</span>
                <input id="unitInput" type="text" required value="${escapeHtml(langUnitPresets[0] || 'ชิ้น')}" class="input" />
              </label>
            </div>
            <div class="chips-row">${unitChips}</div>

            <div class="grid-3">
              <label class="field">
                <span>${escapeHtml(tr('priceLabel'))} (${currencySymbol})</span>
                <input id="priceInput" type="text" inputmode="${priceInputMode}" required placeholder="0" class="input num" />
              </label>
              <label class="field">
                <span>${escapeHtml(tr('costLabel'))} (${currencySymbol})</span>
                <input id="costInput" type="text" inputmode="decimal" required placeholder="0" class="input num" />
              </label>
              <label class="field">
                <span>${escapeHtml(tr('qtyLabel'))}</span>
                <input id="qtyInput" type="text" inputmode="decimal" required value="1" class="input num" />
                <span id="qtyFieldHint" class="field-hint"></span>
              </label>
            </div>

            <div class="field">
              <span id="photoFieldLabel">${escapeHtml(tr('photoLabel'))}</span>
              <div class="photo-box">
                <img id="photoPreviewImg" alt="" class="photo-preview" style="display:none;" />
                <div class="photo-actions-row">
                  <label class="btn btn-secondary btn-grow">
                    <span id="takePhotoLabel">${escapeHtml(tr('takePhotoBtn'))}</span>
                    <input id="photoFileInput" type="file" accept="image/*" capture="environment" style="display:none;" />
                  </label>
                  <button type="button" id="removePhotoBtn" class="btn btn-danger-soft" style="display:none;">${escapeHtml(tr('removePhotoBtn'))}</button>
                </div>
              </div>
            </div>

            <label class="field">
              <span>${escapeHtml(tr('notesLabel'))}</span>
              <input id="notesInput" type="text" placeholder="${escapeHtml(notesPlaceholder)}" class="input" />
            </label>

            <div class="submit-row">
              <button type="button" id="resetFormBtn" class="btn btn-ghost">${escapeHtml(tr('clearBtn'))}</button>
              <button type="submit" id="submitDraftBtn" class="btn btn-primary btn-grow" ${!hasCategories ? 'disabled' : ''}>${escapeHtml(tr('submitNewBtn'))}</button>
            </div>
          </form>

          <div class="footer-tools">
            <button type="button" id="unpairBtn" class="link-btn">${escapeHtml(tr('unpairBtn'))}</button>
          </div>
        </section>

        <section id="draftsPane" role="tabpanel" aria-labelledby="tabDraftsBtn" style="display:${activeTab === 'DRAFTS' ? 'block' : 'none'};">
          <div class="drafts-toolbar">
            <span class="drafts-toolbar-title">${escapeHtml(tr('tabDrafts'))}</span>
            <button type="button" id="refreshDraftsBtn" class="btn btn-secondary btn-sm">↻ ${escapeHtml(tr('refreshBtn'))}</button>
          </div>
          <div id="draftsListHost" class="drafts-list"></div>
        </section>
      </main>
    `;

    bindLangButtons();
    restoreFormValues();
    renderLookupResultCard();
    updatePhotoPreview();
    renderDraftsList();
    if (bannerMsg) showBanner(bannerMsg.text, bannerMsg.tone, false);

    document.getElementById('tabScanBtn')?.addEventListener('click', () => {
      captureFormValues();
      activeTab = 'SCAN';
      render();
    });
    document.getElementById('tabDraftsBtn')?.addEventListener('click', async () => {
      captureFormValues();
      stopCamera();
      activeTab = 'DRAFTS';
      render();
      await refreshDrafts();
    });
    document.getElementById('refreshDraftsBtn')?.addEventListener('click', () => {
      void refreshDrafts();
    });
    document.getElementById('toggleCameraBtn')?.addEventListener('click', () => {
      if (cameraStream) stopCamera();
      else void startLiveCamera();
    });
    document.getElementById('torchToggleBtn')?.addEventListener('click', () => {
      void toggleTorch();
    });

    document.getElementById('photoScanInput')?.addEventListener('change', async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      clearBanner();
      const scanLabel = document.getElementById('photoScanLabel');
      if (scanLabel) scanLabel.textContent = tr('photoScanning');
      try {
        const decoded = await decodeBarcodeFromImageFile(file, lang);
        if (!decoded) {
          showBanner(tr('scanFailedPhoto'), 'error');
          return;
        }
        playBeep();
        const input = document.getElementById('barcodeInput') as HTMLInputElement | null;
        if (input) input.value = decoded;
        await performBarcodeLookup(decoded);
      } catch (err) {
        showBanner(err instanceof Error ? err.message : String(err), 'error');
      } finally {
        if (scanLabel) scanLabel.textContent = tr('photoScanBtn');
        (e.target as HTMLInputElement).value = '';
      }
    });

    const barcodeInput = document.getElementById('barcodeInput') as HTMLInputElement | null;
    // A-1: Immediately clear stale `currentLookup` whenever the user manually edits the barcode field.
    barcodeInput?.addEventListener('input', () => {
      pendingSubmissionKey = generateClientSubmissionKey();
      if (currentLookup && !isLookupMatchingBarcode(barcodeInput.value)) {
        currentLookup = null;
        existingImagePreviewUrl = null;
        renderLookupResultCard();
        updatePhotoPreview();
      }
    });
    document.getElementById('lookupBtn')?.addEventListener('click', () => {
      if (barcodeInput?.value) void performBarcodeLookup(barcodeInput.value);
    });
    barcodeInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (barcodeInput.value) void performBarcodeLookup(barcodeInput.value);
      }
    });

    document.querySelectorAll<HTMLButtonElement>('[data-unit]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const unitEl = document.getElementById('unitInput') as HTMLInputElement | null;
        if (unitEl) unitEl.value = chip.dataset.unit || '';
      });
    });

    document.getElementById('photoFileInput')?.addEventListener('change', async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      const takeLabel = document.getElementById('takePhotoLabel');
      if (takeLabel) takeLabel.textContent = tr('compressingPhoto');
      try {
        capturedPhotoDataUrl = await compressPhotoFileToJpegDataUrl(file, tr('photoDecodeError'));
        pendingSubmissionKey = generateClientSubmissionKey();
        updatePhotoPreview();
      } catch (err) {
        showBanner(err instanceof Error ? err.message : String(err), 'error');
        updatePhotoPreview();
      } finally {
        (e.target as HTMLInputElement).value = '';
      }
    });

    document.getElementById('removePhotoBtn')?.addEventListener('click', () => {
      capturedPhotoDataUrl = null;
      pendingSubmissionKey = generateClientSubmissionKey();
      updatePhotoPreview();
    });

    document.getElementById('resetFormBtn')?.addEventListener('click', () => {
      clearBanner();
      resetForm();
    });

    document.getElementById('unpairBtn')?.addEventListener('click', () => {
      stopCamera();
      token = '';
      session = null;
      sessionLoadFailedNetwork = false;
      resetForm();
      try {
        window.localStorage.removeItem(TOKEN_STORAGE_KEY);
      } catch {
        // ignore
      }
      render();
    });

    document.getElementById('draftForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!session) return;
      clearBanner();

      const barcode = normalizeBarcodeKey(
        (document.getElementById('barcodeInput') as HTMLInputElement | null)?.value || ''
      );
      const itemName = ((document.getElementById('itemNameInput') as HTMLInputElement | null)?.value || '').trim();
      const categoryEl = document.getElementById('categorySelect') as HTMLSelectElement | null;
      const categoryId = categoryEl?.value || '';
      const categoryName = categoryEl?.selectedOptions[0]?.textContent || '';
      const unitName = ((document.getElementById('unitInput') as HTMLInputElement | null)?.value || '').trim();
      const priceStr = ((document.getElementById('priceInput') as HTMLInputElement | null)?.value || '').trim();
      const costStr = ((document.getElementById('costInput') as HTMLInputElement | null)?.value || '').trim();
      const qtyStr = ((document.getElementById('qtyInput') as HTMLInputElement | null)?.value || '').trim();
      const notes = ((document.getElementById('notesInput') as HTMLInputElement | null)?.value || '').trim();

      if (!barcode) return showBanner(tr('barcodeRequired'), 'error');
      if (!itemName) return showBanner(tr('nameRequired'), 'error');
      if (!categoryId) return showBanner(tr('catRequired'), 'error');
      if (!unitName) return showBanner(tr('unitRequired'), 'error');

      // A-1: Double-verify `currentLookup.barcode` matches the submitted barcode.
      const lookupMatches = isLookupMatchingBarcode(barcode);
      const isUpdate = Boolean(
        lookupMatches && currentLookup?.tier === 'LOCAL_STORE' && currentLookup.existingVariant
      );

      let priceSatang = 0;
      let costMicroBaht = 0;
      let receiveQtyMilli = 0;
      try {
        priceSatang = parseMoneyInputToMinor(priceStr.replace(/,/g, ''), session.currencyCode);
      } catch {
        return showBanner(tr('invalidPrice'), 'error');
      }
      if (priceSatang <= 0) return showBanner(tr('invalidPrice'), 'error');

      try {
        costMicroBaht = parseDecimalStringToScaledInt(costStr.replace(/,/g, ''), 6);
      } catch {
        return showBanner(tr('invalidCost'), 'error');
      }
      if (costMicroBaht < 0) return showBanner(tr('invalidCost'), 'error');

      try {
        receiveQtyMilli = parseDecimalStringToScaledInt(qtyStr.replace(/,/g, ''), 3);
      } catch {
        return showBanner(isUpdate ? tr('invalidQtyUpdate') : tr('invalidQty'), 'error');
      }
      if (isUpdate ? receiveQtyMilli < 0 : receiveQtyMilli <= 0) {
        return showBanner(isUpdate ? tr('invalidQtyUpdate') : tr('invalidQty'), 'error');
      }

      if (!isUpdate && !capturedPhotoDataUrl) {
        return showBanner(tr('photoRequired'), 'error');
      }

      const btn = document.getElementById('submitDraftBtn') as HTMLButtonElement | null;
      if (btn) {
        btn.disabled = true;
        btn.textContent = tr('submitting');
      }
      try {
        await apiFetch('/staff-api/drafts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode: isUpdate ? 'UPDATE' : 'CREATE',
            existingVariantId: isUpdate ? currentLookup?.existingVariant?.id : null,
            matchedUomPack: isUpdate ? (currentLookup?.matchedUomPack ?? null) : null,
            barcode,
            sku: isUpdate ? currentLookup?.existingVariant?.sku : '',
            itemName,
            categoryId,
            categoryName,
            unitName,
            priceSatang,
            costMicroBaht,
            receiveQtyMilli,
            notes,
            imageDataUrl: capturedPhotoDataUrl,
            clientSubmissionKey: pendingSubmissionKey,
            lookupSource:
              lookupMatches && currentLookup?.tier && currentLookup.tier !== 'NOT_FOUND'
                ? currentLookup.tier
                : 'MANUAL',
            submittedByStaffName: session.device.deviceName,
          }),
        });
        playBeep();
        resetForm();
        await refreshDrafts();
        showBanner(tr('submitSuccess'), 'success');
      } catch (err) {
        showBanner(err instanceof Error ? err.message : String(err), 'error');
      } finally {
        if (btn) {
          btn.disabled = !hasCategories;
          btn.textContent =
            currentLookup?.tier === 'LOCAL_STORE' && currentLookup.existingVariant
              ? tr('submitUpdateBtn')
              : tr('submitNewBtn');
        }
      }
    });
  };

  const bindLangButtons = () => {
    document.querySelectorAll<HTMLButtonElement>('[data-lang]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.lang;
        if (next === 'lo' || next === 'th' || next === 'en') {
          stopCamera();
          captureFormValues();
          lang = next;
          document.documentElement.lang = next;
          try {
            window.localStorage.setItem(LANG_STORAGE_KEY, next);
          } catch {
            // ignore
          }
          render();
        }
      });
    });
  };

  const loadSession = async () => {
    try {
      const payload = await apiFetch<StaffSessionPayload>('/staff-api/session');
      session = payload;
      sessionLoadFailedNetwork = false;
      render();
    } catch (err) {
      // Only show reconnect view when session failed due to network error (not unauthenticated 401).
      const msg = err instanceof Error ? err.message : String(err);
      if (msg !== 'Unauthorized' && (session || token)) {
        sessionLoadFailedNetwork = true;
        render();
        showBanner(msg, 'error');
      } else {
        sessionLoadFailedNetwork = false;
        render();
      }
    }
  };

  void loadSession();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootStaffScannerApp);
} else {
  bootStaffScannerApp();
}
