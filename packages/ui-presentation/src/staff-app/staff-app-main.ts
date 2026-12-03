/**
 * RUBE-STOCK-POS v3.1.1 Offline Staff Mobile Barcode Scanner & Product Intake SPA (`staff-app-main.ts`)
 *
 * Compiled via `scripts/build-staff-scanner-bundle.mjs` into an offline IIFE bundle.
 * Zero `parseFloat`: uses fixed-point integer parsers from `shared-contracts/src/fixed-point.ts`.
 */

import { parseDecimalStringToScaledInt } from '../../../shared-contracts/src/fixed-point.ts';
import type {
  BarcodeLookupResultDto,
  StaffProductDraftDto,
} from '../../../shared-contracts/src/staff-scanner.ts';
import {
  createVideoBarcodeScannerSession,
  decodeBarcodeFromImageFile,
  type VideoBarcodeScannerSession,
} from '../app/utils/camera-barcode-decoder.ts';

type UiLang = 'lo' | 'th' | 'en';

interface StaffSessionPayload {
  storeName: string;
  outletId: string;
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
    tabScan: 'สแกน & กรอกสินค้า',
    tabDrafts: 'ที่ส่งแล้ว',
    liveScanBtn: 'เปิดกล้องสแกนสด',
    stopScanBtn: 'ปิดกล้อง',
    photoScanBtn: 'ถ่ายรูปสแกน 1 แชะ',
    lookupBtn: 'ค้นหา',
    barcodeLabel: 'รหัสบาร์โค้ด *',
    barcodePlaceholder: 'สแกนหรือพิมพ์รหัสบาร์โค้ด...',
    itemNameLabel: 'ชื่อสินค้า *',
    itemNamePlaceholder: 'เช่น น้ำดื่มคริสตัล 600 มล.',
    categoryLabel: 'หมวดหมู่ *',
    unitLabel: 'หน่วยนับ *',
    priceLabel: 'ราคาขาย *',
    costLabel: 'ราคาทุน *',
    qtyLabel: 'จำนวนรับเข้าสต็อก *',
    photoLabel: 'รูปถ่ายสินค้า *',
    takePhotoBtn: 'ถ่ายรูป / เลือกรูปสินค้า',
    retakePhotoBtn: 'เปลี่ยนรูปสินค้า',
    notesLabel: 'หมายเหตุ (ถ้ามี)',
    notesPlaceholder: 'เช่น ล็อตใหม่ วางชั้น B2',
    submitNewBtn: 'ส่งรายการร่าง (สินค้าใหม่)',
    submitUpdateBtn: 'ส่งรายการร่าง (อัปเดต/รับเพิ่ม)',
    submitting: 'กำลังส่งรายการ...',
    clearBtn: 'ล้างฟอร์ม',
    cameraHintHttps: 'วางบาร์โค้ดให้อยู่ในกรอบกลาง กล้องจะอ่านอัตโนมัติ',
    cameraBlockedHttp: 'โหมด HTTP ใช้ปุ่ม "ถ่ายรูปสแกน 1 แชะ" หรือเปิดผ่าน HTTPS เพื่อสแกนกล้องสด',
    foundLocalTitle: 'พบสินค้านี้ในร้านแล้ว (โหมดอัปเดต/รับเพิ่ม)',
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
    tabScan: 'ສະແກນ & ປ້ອນສິນຄ້າ',
    tabDrafts: 'ທີ່ສົ່ງແລ້ວ',
    liveScanBtn: 'ເປີດກ້ອງສະແກນສົດ',
    stopScanBtn: 'ປິດກ້ອງ',
    photoScanBtn: 'ຖ່າຍຮູບສະແກນ 1 ແຊະ',
    lookupBtn: 'ຄົ້ນຫາ',
    barcodeLabel: 'ລະຫັດບາໂຄດ *',
    barcodePlaceholder: 'ສະແກນ ຫຼື ພິມລະຫັດບາໂຄດ...',
    itemNameLabel: 'ຊື່ສິນຄ້າ *',
    itemNamePlaceholder: 'ເຊັ່ນ ນ້ຳດື່ມ 600 ມລ.',
    categoryLabel: 'ໝວດໝູ່ *',
    unitLabel: 'ໜ່ວຍນັບ *',
    priceLabel: 'ລາຄາຂາຍ *',
    costLabel: 'ລາຄາທຶນ *',
    qtyLabel: 'ຈຳນວນຮັບເຂົ້າສະຕັອກ *',
    photoLabel: 'ຮູບຖ່າຍສິນຄ້າ *',
    takePhotoBtn: 'ຖ່າຍຮູບ / ເລືອກຮູບສິນຄ້າ',
    retakePhotoBtn: 'ປ່ຽນຮູບສິນຄ້າ',
    notesLabel: 'ໝາຍເຫດ (ຖ້າມີ)',
    notesPlaceholder: 'ເຊັ່ນ ລັອດໃໝ່ ຊັ້ນ B2',
    submitNewBtn: 'ສົ່ງລາຍການຮ່າງ (ສິນຄ້າໃໝ່)',
    submitUpdateBtn: 'ສົ່ງລາຍການຮ່າງ (ອັບເດດ/ຮັບເພີ່ມ)',
    submitting: 'ກຳລັງສົ່ງລາຍການ...',
    clearBtn: 'ລ້າງຟອມ',
    cameraHintHttps: 'ວາງບາໂຄດໃຫ້ຢູ່ໃນກອບກາງ ກ້ອງຈະອ່ານອັດຕະໂນມັດ',
    cameraBlockedHttp: 'ໂໝດ HTTP ໃຫ້ໃຊ້ປຸ່ມ "ຖ່າຍຮູບສະແກນ 1 ແຊະ" ຫຼື ເປີດຜ່ານ HTTPS ເພື່ອສະແກນສົດ',
    foundLocalTitle: 'ພົບສິນຄ້ານີ້ໃນຮ້ານແລ້ວ (ໂໝດອັບເດດ/ຮັບເພີ່ມ)',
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
    tabScan: 'Scan & Form',
    tabDrafts: 'Submitted',
    liveScanBtn: 'Start Live Scanner',
    stopScanBtn: 'Stop Camera',
    photoScanBtn: 'Photo-Snap Scan',
    lookupBtn: 'Lookup',
    barcodeLabel: 'Barcode *',
    barcodePlaceholder: 'Scan or type barcode...',
    itemNameLabel: 'Product Name *',
    itemNamePlaceholder: 'e.g. Crystal Water 600ml',
    categoryLabel: 'Category *',
    unitLabel: 'Unit *',
    priceLabel: 'Selling Price *',
    costLabel: 'Unit Cost *',
    qtyLabel: 'Incoming Stock Qty *',
    photoLabel: 'Product Photo *',
    takePhotoBtn: 'Take / Choose Photo',
    retakePhotoBtn: 'Change Photo',
    notesLabel: 'Notes (optional)',
    notesPlaceholder: 'e.g. New batch, shelf B2',
    submitNewBtn: 'Submit New Product Draft',
    submitUpdateBtn: 'Submit Update / Restock Draft',
    submitting: 'Submitting...',
    clearBtn: 'Reset',
    cameraHintHttps: 'Align barcode inside the center reticle for auto-scan',
    cameraBlockedHttp: 'HTTP mode: use "Photo-Snap Scan" or switch to Local HTTPS for live camera.',
    foundLocalTitle: 'Existing store product found (Update / Restock mode)',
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

function formatMoneyMinor(satang: number, currencyCode: 'THB' | 'LAK'): string {
  const safe = Math.trunc(Number(satang) || 0);
  const sign = safe < 0 ? '-' : '';
  const abs = Math.abs(safe);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  const wholeStr = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  if (currencyCode === 'LAK') return `${sign}${wholeStr} ₭`;
  return `${sign}฿${wholeStr}.${String(frac).padStart(2, '0')}`;
}

function formatMinorForInput(satang: number, currencyCode: 'THB' | 'LAK'): string {
  const safe = Math.max(0, Math.trunc(Number(satang) || 0));
  const whole = Math.floor(safe / 100);
  const frac = safe % 100;
  if (currencyCode === 'LAK') return String(whole);
  return `${whole}.${String(frac).padStart(2, '0')}`;
}

function formatMicroForInput(microBaht: number, currencyCode: 'THB' | 'LAK'): string {
  const safe = Math.max(0, Math.trunc(Number(microBaht) || 0));
  const whole = Math.floor(safe / 1_000_000);
  const frac = safe % 1_000_000;
  if (currencyCode === 'LAK') return String(whole);
  const frac2 = String(Math.floor(frac / 10_000)).padStart(2, '0');
  return `${whole}.${frac2}`;
}

function formatMilliForDisplay(milli: number): string {
  const safe = Math.trunc(Number(milli) || 0);
  const whole = Math.floor(Math.abs(safe) / 1000);
  const frac = Math.abs(safe) % 1000;
  const sign = safe < 0 ? '-' : '';
  if (frac === 0) return `${sign}${whole}`;
  return `${sign}${whole}.${String(frac).padStart(3, '0').replace(/0+$/, '')}`;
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

async function compressPhotoFileToJpegDataUrl(file: File): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image load failed'));
      el.src = objectUrl;
    });
    const maxEdge = 900;
    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    const scale = Math.min(1, maxEdge / Math.max(natW, natH, 1));
    const w = Math.max(32, Math.round(natW * scale));
    const h = Math.max(32, Math.round(natH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return canvas.toDataURL('image/jpeg', 0.78);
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

  let session: StaffSessionPayload | null = null;
  let activeTab: 'SCAN' | 'DRAFTS' = 'SCAN';
  let currentLookup: BarcodeLookupResultDto | null = null;
  let capturedPhotoDataUrl: string | null = null;
  let existingImagePreviewUrl: string | null = null;
  let cameraStream: MediaStream | null = null;
  let scannerTimer: number | null = null;
  let scannerSession: VideoBarcodeScannerSession | null = null;
  let scanningBusy = false;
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

  const captureFormValues = () => {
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
      if (el && val !== '') el.value = val;
    };
    setVal('barcodeInput', savedFormValues.barcode);
    setVal('itemNameInput', savedFormValues.itemName);
    setVal('categorySelect', savedFormValues.categoryId);
    setVal('unitInput', savedFormValues.unitName);
    setVal('priceInput', savedFormValues.price);
    setVal('costInput', savedFormValues.cost);
    setVal('qtyInput', savedFormValues.qty);
    setVal('notesInput', savedFormValues.notes);
  };

  const tr = (key: string): string => I18N[lang][key] ?? I18N.en[key] ?? key;

  const showBanner = (text: string, tone: 'success' | 'error' | 'info') => {
    bannerMsg = { text, tone };
    const el = document.getElementById('statusBanner');
    if (el) {
      el.className = `banner banner-${tone}`;
      el.textContent = text;
      el.style.display = 'block';
    }
  };

  const clearBanner = () => {
    bannerMsg = null;
    const el = document.getElementById('statusBanner');
    if (el) el.style.display = 'none';
  };

  const stopCamera = () => {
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
    scannerSession = null;
    const box = document.getElementById('cameraViewportBox');
    if (box) box.style.display = 'none';
    const btn = document.getElementById('toggleCameraBtn');
    if (btn) btn.textContent = tr('liveScanBtn');
  };

  const apiFetch = async <T,>(path: string, init?: RequestInit): Promise<T> => {
    const headers: Record<string, string> = {
      ...(init?.headers as Record<string, string> | undefined),
      'Accept-Language': lang,
      'X-Rube-Locale': lang,
    };
    if (token) {
      headers['X-Staff-Device-Token'] = token;
    }
    const res = await fetch(path, { ...init, headers });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.status === 401 && path !== '/staff-api/pair') {
      token = '';
      session = null;
      try {
        window.localStorage.removeItem(TOKEN_STORAGE_KEY);
      } catch {
        // ignore
      }
      stopCamera();
      render();
      showBanner(tr('revokedNotice'), 'error');
      throw new Error(String(data.error || 'Unauthorized'));
    }
    if (!res.ok) {
      throw new Error(String(data.error || `HTTP ${res.status}`));
    }
    return data as T;
  };

  const startLiveCamera = async () => {
    const canStream =
      typeof navigator !== 'undefined' &&
      Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function');
    if (!canStream) {
      showBanner(tr('cameraBlockedHttp'), 'info');
      return;
    }
    try {
      stopCamera();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      cameraStream = stream;
      const box = document.getElementById('cameraViewportBox');
      const video = document.getElementById('liveCameraVideo') as HTMLVideoElement | null;
      const btn = document.getElementById('toggleCameraBtn');
      if (box) box.style.display = 'block';
      if (btn) btn.textContent = tr('stopScanBtn');
      if (video) {
        video.srcObject = stream;
        await video.play();
      }
      scannerSession = createVideoBarcodeScannerSession();
      scannerTimer = window.setInterval(async () => {
        if (scanningBusy || !video || !scannerSession) return;
        scanningBusy = true;
        try {
          const hit = await scannerSession.scanVideoFrame(video);
          if (hit?.rawValue) {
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
    } catch {
      showBanner(tr('cameraBlockedHttp'), 'info');
    }
  };

  const renderLookupResultCard = () => {
    const host = document.getElementById('lookupResultCard');
    if (!host || !session) return;
    if (!currentLookup) {
      host.style.display = 'none';
      host.innerHTML = '';
      return;
    }
    host.style.display = 'block';
    if (currentLookup.tier === 'LOCAL_STORE' && currentLookup.existingVariant) {
      const ev = currentLookup.existingVariant;
      host.className = 'lookup-card lookup-local';
      host.innerHTML = `
        <div class="lookup-title">${escapeHtml(tr('foundLocalTitle'))}</div>
        <div class="lookup-body">
          ${ev.imageUrl ? `<img src="${escapeHtml(ev.imageUrl)}" alt="" class="lookup-thumb" />` : ''}
          <div>
            <div class="lookup-name">${escapeHtml(ev.itemName)}</div>
            <div class="lookup-meta">${escapeHtml(formatMoneyMinor(ev.priceSatang, session.currencyCode))} · ${escapeHtml(tr('currentStock'))}: ${escapeHtml(formatMilliForDisplay(ev.inStockMilli))} ${escapeHtml(ev.unitName)}</div>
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
        <div class="lookup-title">✨ ${escapeHtml(tr('foundOffTitle'))}</div>
        <div class="lookup-meta">${escapeHtml(currentLookup.suggestion.itemName)}</div>
      `;
    } else {
      host.className = 'lookup-card lookup-new';
      host.innerHTML = `<div class="lookup-title">${escapeHtml(tr('notFoundTitle'))}</div>`;
    }

    const submitBtn = document.getElementById('submitDraftBtn');
    if (submitBtn) {
      submitBtn.textContent =
        currentLookup.tier === 'LOCAL_STORE' ? tr('submitUpdateBtn') : tr('submitNewBtn');
    }
  };

  const updatePhotoPreview = () => {
    const preview = document.getElementById('photoPreviewImg') as HTMLImageElement | null;
    const btn = document.getElementById('takePhotoLabel');
    const src = capturedPhotoDataUrl || existingImagePreviewUrl;
    if (preview) {
      if (src) {
        preview.src = src;
        preview.style.display = 'block';
      } else {
        preview.style.display = 'none';
      }
    }
    if (btn) {
      btn.textContent = src ? tr('retakePhotoBtn') : tr('takePhotoBtn');
    }
  };

  const performBarcodeLookup = async (rawBarcode: string) => {
    if (!session) return;
    const clean = rawBarcode.trim();
    if (!clean) return;
    clearBanner();
    try {
      const result = await apiFetch<BarcodeLookupResultDto>(
        `/staff-api/lookup?barcode=${encodeURIComponent(clean)}`
      );
      currentLookup = result;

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
      if (priceEl) priceEl.value = '';
      if (costEl) costEl.value = '';
      if (notesEl) notesEl.value = '';
      if (qtyEl) qtyEl.value = '1';
      if (unitEl) {
        unitEl.value =
          session.unitPresets[0] || (lang === 'lo' ? 'ອັນ' : lang === 'en' ? 'pcs' : 'ชิ้น');
      }

      if (result.tier === 'LOCAL_STORE' && result.existingVariant) {
        const ev = result.existingVariant;
        if (nameEl) nameEl.value = ev.itemName;
        if (catEl && ev.categoryId) catEl.value = ev.categoryId;
        if (unitEl) unitEl.value = ev.unitName;
        if (priceEl) priceEl.value = formatMinorForInput(ev.priceSatang, session.currencyCode);
        if (costEl) costEl.value = formatMicroForInput(ev.costMicroBaht, session.currencyCode);
        existingImagePreviewUrl = ev.imageUrl;
      } else if (result.suggestion) {
        if (nameEl) nameEl.value = result.suggestion.itemName;
        if (unitEl && result.suggestion.unitName) unitEl.value = result.suggestion.unitName;
      }

      captureFormValues();
      renderLookupResultCard();
      updatePhotoPreview();
    } catch (err) {
      showBanner(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const resetForm = () => {
    currentLookup = null;
    capturedPhotoDataUrl = null;
    existingImagePreviewUrl = null;
    savedFormValues = null;
    const ids = ['barcodeInput', 'itemNameInput', 'priceInput', 'costInput', 'notesInput'];
    for (const id of ids) {
      const el = document.getElementById(id) as HTMLInputElement | null;
      if (el) el.value = '';
    }
    const qtyEl = document.getElementById('qtyInput') as HTMLInputElement | null;
    if (qtyEl) qtyEl.value = '1';
    renderLookupResultCard();
    updatePhotoPreview();
  };

  const refreshDrafts = async () => {
    if (!session) return;
    try {
      const data = await apiFetch<{ drafts: StaffProductDraftDto[] }>('/staff-api/my-drafts');
      session.recentDrafts = data.drafts;
      renderDraftsList();
    } catch {
      // handled by apiFetch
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
                  <code>${escapeHtml(d.barcode)}</code> · ${escapeHtml(formatMoneyMinor(d.priceSatang, session!.currencyCode))} · +${escapeHtml(formatMilliForDisplay(d.receiveQtyMilli))} ${escapeHtml(d.unitName)}
                </div>
                ${d.rejectionReason ? `<div class="draft-reject">${escapeHtml(d.rejectionReason)}</div>` : ''}
              </div>
            </div>
          </article>
        `;
      })
      .join('');
  };

  const render = () => {
    const params = new URLSearchParams(window.location.search);
    const qrPairCode = (params.get('pair') || '').trim().toUpperCase();
    const savedStaffName = (() => {
      try {
        return window.localStorage.getItem(STAFF_NAME_STORAGE_KEY) || '';
      } catch {
        return '';
      }
    })();

    const langButtons = (['lo', 'th', 'en'] as const)
      .map(
        (code) =>
          `<button type="button" class="lang-btn ${lang === code ? 'active' : ''}" data-lang="${code}">${code === 'lo' ? 'ລາວ' : code === 'th' ? 'ไทย' : 'EN'}</button>`
      )
      .join('');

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
          <div id="statusBanner" class="banner" style="display:none;"></div>
          <section class="card pair-card">
            <h1>${escapeHtml(tr('pairTitle'))}</h1>
            <p class="muted">${escapeHtml(tr('pairDesc'))}</p>
            <form id="pairForm" class="form-stack">
              <label class="field">
                <span>${escapeHtml(tr('pairCodeLabel'))}</span>
                <input id="pairCodeInput" type="text" required autocomplete="off" value="${escapeHtml(qrPairCode)}" placeholder="ABCD1234" class="input mono-upper" />
              </label>
              <label class="field">
                <span>${escapeHtml(tr('deviceNameLabel'))}</span>
                <input id="deviceNameInput" type="text" value="${escapeHtml(savedStaffName)}" placeholder="${escapeHtml(tr('deviceNamePlaceholder'))}" class="input" />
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
        if (btn) btn.disabled = true;
        try {
          const res = await apiFetch<{ deviceToken: string }>('/staff-api/pair', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pairingCode, deviceName }),
          });
          token = res.deviceToken;
          try {
            window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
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
      if (bannerMsg) showBanner(bannerMsg.text, bannerMsg.tone);
      return;
    }

    const currencySymbol = session.currencyCode === 'LAK' ? '₭' : '฿';
    const categoryOptions = session.categories
      .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`)
      .join('');
    const unitChips = session.unitPresets
      .map(
        (u) => `<button type="button" class="chip" data-unit="${escapeHtml(u)}">${escapeHtml(u)}</button>`
      )
      .join('');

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
        <button type="button" id="tabScanBtn" role="tab" aria-selected="${activeTab === 'SCAN'}" class="tab-btn ${activeTab === 'SCAN' ? 'active' : ''}">${escapeHtml(tr('tabScan'))}</button>
        <button type="button" id="tabDraftsBtn" role="tab" aria-selected="${activeTab === 'DRAFTS'}" class="tab-btn ${activeTab === 'DRAFTS' ? 'active' : ''}">
          ${escapeHtml(tr('tabDrafts'))} <span id="draftsCountBadge" class="count-pill">${session.recentDrafts.length}</span>
        </button>
      </div>

      <main class="wrap">
        <div id="statusBanner" class="banner" style="display:none;"></div>

        <section id="scanPane" style="display:${activeTab === 'SCAN' ? 'block' : 'none'};">
          <!-- Dual-Mode Barcode Scanner Card -->
          <div class="card scanner-card">
            <div class="scanner-actions">
              <button type="button" id="toggleCameraBtn" class="btn btn-primary">${escapeHtml(tr('liveScanBtn'))}</button>
              <label class="btn btn-secondary">
                <span>${escapeHtml(tr('photoScanBtn'))}</span>
                <input id="photoScanInput" type="file" accept="image/*" capture="environment" style="display:none;" />
              </label>
            </div>
            <div id="cameraViewportBox" class="camera-box" style="display:none;">
              <video id="liveCameraVideo" playsinline muted class="camera-video"></video>
              <div class="camera-reticle"></div>
              <div class="camera-caption">${escapeHtml(tr('cameraHintHttps'))}</div>
            </div>
            <div class="barcode-row">
              <input id="barcodeInput" type="text" inputmode="text" autocomplete="off" placeholder="${escapeHtml(tr('barcodePlaceholder'))}" class="input mono" />
              <button type="button" id="lookupBtn" class="btn btn-secondary">${escapeHtml(tr('lookupBtn'))}</button>
            </div>
            <div id="lookupResultCard" class="lookup-card" style="display:none;"></div>
          </div>

          <!-- Full Required Product Draft Form -->
          <form id="draftForm" class="card form-stack">
            <label class="field">
              <span>${escapeHtml(tr('itemNameLabel'))}</span>
              <input id="itemNameInput" type="text" required placeholder="${escapeHtml(tr('itemNamePlaceholder'))}" class="input" />
            </label>

            <div class="grid-2">
              <label class="field">
                <span>${escapeHtml(tr('categoryLabel'))}</span>
                <select id="categorySelect" required class="input">${categoryOptions}</select>
              </label>
              <label class="field">
                <span>${escapeHtml(tr('unitLabel'))}</span>
                <input id="unitInput" type="text" required value="${escapeHtml(session.unitPresets[0] || 'ชิ้น')}" class="input" />
              </label>
            </div>
            <div class="chips-row">${unitChips}</div>

            <div class="grid-3">
              <label class="field">
                <span>${escapeHtml(tr('priceLabel'))} (${currencySymbol})</span>
                <input id="priceInput" type="text" inputmode="decimal" required placeholder="0" class="input num" />
              </label>
              <label class="field">
                <span>${escapeHtml(tr('costLabel'))} (${currencySymbol})</span>
                <input id="costInput" type="text" inputmode="decimal" required placeholder="0" class="input num" />
              </label>
              <label class="field">
                <span>${escapeHtml(tr('qtyLabel'))}</span>
                <input id="qtyInput" type="text" inputmode="decimal" required value="1" class="input num" />
              </label>
            </div>

            <div class="field">
              <span>${escapeHtml(tr('photoLabel'))}</span>
              <div class="photo-box">
                <img id="photoPreviewImg" alt="" class="photo-preview" style="display:none;" />
                <label class="btn btn-secondary btn-full">
                  <span id="takePhotoLabel">${escapeHtml(tr('takePhotoBtn'))}</span>
                  <input id="photoFileInput" type="file" accept="image/*" capture="environment" style="display:none;" />
                </label>
              </div>
            </div>

            <label class="field">
              <span>${escapeHtml(tr('notesLabel'))}</span>
              <input id="notesInput" type="text" placeholder="${escapeHtml(tr('notesPlaceholder'))}" class="input" />
            </label>

            <div class="submit-row">
              <button type="button" id="resetFormBtn" class="btn btn-ghost">${escapeHtml(tr('clearBtn'))}</button>
              <button type="submit" id="submitDraftBtn" class="btn btn-primary btn-grow">${escapeHtml(tr('submitNewBtn'))}</button>
            </div>
          </form>

          <div class="footer-tools">
            <button type="button" id="unpairBtn" class="link-btn">${escapeHtml(tr('unpairBtn'))}</button>
          </div>
        </section>

        <section id="draftsPane" style="display:${activeTab === 'DRAFTS' ? 'block' : 'none'};">
          <div id="draftsListHost" class="drafts-list"></div>
        </section>
      </main>
    `;

    bindLangButtons();
    restoreFormValues();
    renderLookupResultCard();
    updatePhotoPreview();
    renderDraftsList();
    if (bannerMsg) showBanner(bannerMsg.text, bannerMsg.tone);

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
    document.getElementById('toggleCameraBtn')?.addEventListener('click', () => {
      if (cameraStream) stopCamera();
      else void startLiveCamera();
    });

    document.getElementById('photoScanInput')?.addEventListener('change', async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      clearBanner();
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
        (e.target as HTMLInputElement).value = '';
      }
    });

    const barcodeInput = document.getElementById('barcodeInput') as HTMLInputElement | null;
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
      try {
        capturedPhotoDataUrl = await compressPhotoFileToJpegDataUrl(file);
        updatePhotoPreview();
      } catch (err) {
        showBanner(err instanceof Error ? err.message : String(err), 'error');
      } finally {
        (e.target as HTMLInputElement).value = '';
      }
    });

    document.getElementById('resetFormBtn')?.addEventListener('click', () => {
      clearBanner();
      resetForm();
    });

    document.getElementById('unpairBtn')?.addEventListener('click', () => {
      stopCamera();
      token = '';
      session = null;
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

      const barcode = ((document.getElementById('barcodeInput') as HTMLInputElement | null)?.value || '').trim();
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

      let priceSatang = 0;
      let costMicroBaht = 0;
      let receiveQtyMilli = 0;
      try {
        priceSatang = parseDecimalStringToScaledInt(priceStr.replace(/,/g, ''), 2);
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
        return showBanner(tr('invalidQty'), 'error');
      }
      if (receiveQtyMilli <= 0) return showBanner(tr('invalidQty'), 'error');

      const isUpdate = currentLookup?.tier === 'LOCAL_STORE' && Boolean(currentLookup.existingVariant);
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
            lookupSource:
              currentLookup?.tier && currentLookup.tier !== 'NOT_FOUND'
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
          btn.disabled = false;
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
    if (!token) {
      render();
      return;
    }
    try {
      const payload = await apiFetch<StaffSessionPayload>('/staff-api/session');
      session = payload;
      render();
    } catch {
      render();
    }
  };

  void loadSession();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootStaffScannerApp);
} else {
  bootStaffScannerApp();
}
