/**
 * RUBE-STOCK-POS v3.1 Server-Side HTTP Error & Warning Localization (`th` | `lo` | `en`)
 *
 * Preserves exact HTTP status codes and interpolated identifiers/quantities while translating
 * thrown server/engine errors and warning strings into Lao (`lo`) or English (`en`) whenever
 * requested via `X-Rube-Locale` or active store `uiLocale`. Leaves `'th'` untouched for 100%
 * backward compatibility with Thai-language assertions and existing tests.
 */

import type http from 'node:http';
import { normalizeLocaleCode, type LocaleCode } from '../../../shared-contracts/src/currency.ts';

export function resolveRequestLocale(
  req: http.IncomingMessage | undefined,
  fallbackLocale: LocaleCode = 'th',
  explicitHint?: unknown
): LocaleCode {
  if (explicitHint !== undefined && explicitHint !== null && String(explicitHint).trim()) {
    return normalizeLocaleCode(explicitHint, fallbackLocale);
  }
  const headerVal = req?.headers?.['x-rube-locale'];
  const rawHeader = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  if (rawHeader && rawHeader.trim()) {
    return normalizeLocaleCode(rawHeader, fallbackLocale);
  }
  return fallbackLocale;
}

function pickErr(locale: LocaleCode, loText: string, enText: string, thFallback: string): string {
  if (locale === 'lo') return loText;
  if (locale === 'en') return enText;
  return thFallback;
}

interface PatternRule {
  readonly regex: RegExp;
  readonly render: (m: RegExpExecArray, locale: LocaleCode, original: string) => string;
}

const EXACT_TRANSLATIONS: ReadonlyArray<readonly [string, string, string]> = [
  [
    'HTTP 401 Unauthorized: รูปแบบ Session Token ไม่ถูกต้อง',
    'HTTP 401 Unauthorized: ຮູບແບບ Session Token ບໍ່ຖືກຕ້ອງ',
    'HTTP 401 Unauthorized: Invalid session token format',
  ],
  [
    'HTTP 401 Unauthorized: ลายเซ็น Session Token ไม่ถูกต้อง',
    'HTTP 401 Unauthorized: ລາຍເຊັນ Session Token ບໍ່ຖືກຕ້ອງ',
    'HTTP 401 Unauthorized: Invalid session token signature',
  ],
  [
    'HTTP 401 Unauthorized: ไม่สามารถอ่าน Session Token ได้',
    'HTTP 401 Unauthorized: ບໍ່ສາມາດອ່ານ Session Token ໄດ້',
    'HTTP 401 Unauthorized: Unable to read session token payload',
  ],
  [
    'HTTP 401 Unauthorized: ข้อมูล Session Token ไม่สมบูรณ์',
    'HTTP 401 Unauthorized: ຂໍ້ມູນ Session Token ບໍ່ຄົບຖ້ວນ',
    'HTTP 401 Unauthorized: Incomplete session token payload',
  ],
  [
    'HTTP 401 Unauthorized: เซสชันหมดอายุแล้ว กรุณากดรหัส PIN ใหม่',
    'HTTP 401 Unauthorized: ເຊສຊັນໝົດອາຍຸແລ້ວ ກະລຸນາປ້ອນລະຫັດ PIN ໃໝ່',
    'HTTP 401 Unauthorized: Session expired. Please sign in again with your PIN',
  ],
  [
    'HTTP 401 Unauthorized: เซสชันถูกออกจากระบบแล้ว',
    'HTTP 401 Unauthorized: ເຊສຊັນໄດ້ອອກຈາກລະບົບແລ້ວ',
    'HTTP 401 Unauthorized: Session has been signed out',
  ],
  [
    'HTTP 401 Unauthorized: ไม่พบบัญชีพนักงานหรือบัญชีถูกระงับการใช้งาน',
    'HTTP 401 Unauthorized: ບໍ່ພົບບັນຊີພະນັກງານ ຫຼື ບັນຊີຖືກລະງັບ',
    'HTTP 401 Unauthorized: Staff account not found or deactivated',
  ],
  [
    'HTTP 401 Unauthorized: ต้องส่ง Bearer Token ในส่วนหัว Authorization',
    'HTTP 401 Unauthorized: ຕ້ອງສົ່ງ Bearer Token ໃນສ່ວນຫົວ Authorization',
    'HTTP 401 Unauthorized: Missing Bearer token in Authorization header',
  ],
  [
    'HTTP 401 Unauthorized: กรุณายืนยันรหัส PIN พนักงานก่อนทำรายการ',
    'HTTP 401 Unauthorized: ກະລຸນາຢືນຢັນລະຫັດ PIN ພະນັກງານກ່ອນທຳລາຍການ',
    'HTTP 401 Unauthorized: Staff PIN authentication required',
  ],
  [
    'HTTP 403 Forbidden: ต้องใช้รหัสอนุมัติของ MANAGER หรือ OWNER เท่านั้น',
    'HTTP 403 Forbidden: ຕ້ອງໃຊ້ລະຫັດອະນຸມັດຂອງ MANAGER ຫຼື OWNER ເທົ່ານັ້ນ',
    'HTTP 403 Forbidden: MANAGER or OWNER approval PIN is required',
  ],
  [
    'HTTP 403 Forbidden: เฉพาะ OWNER เท่านั้นที่สามารถสร้างบัญชี OWNER ได้',
    'HTTP 403 Forbidden: ສະເພາະ OWNER ເທົ່ານັ້ນທີ່ສາມາດສ້າງບັນຊີ OWNER ໄດ້',
    'HTTP 403 Forbidden: Only OWNER can create an OWNER account',
  ],
  [
    'HTTP 403 Forbidden: เฉพาะ OWNER เท่านั้นที่สามารถแก้ไขบัญชี OWNER ได้',
    'HTTP 403 Forbidden: ສະເພາະ OWNER ເທົ່ານັ້ນທີ່ສາມາດແກ້ໄຂບັນຊີ OWNER ໄດ້',
    'HTTP 403 Forbidden: Only OWNER can modify an OWNER account',
  ],
  [
    'HTTP 403 Forbidden: สิทธิ์ CASHIER ต้องให้ MANAGER หรือ OWNER กดรหัส PIN อนุมัติลบ/ลดรายการในบิลพัก',
    'HTTP 403 Forbidden: ສິດ CASHIER ຕ້ອງໃຫ້ MANAGER ຫຼື OWNER ປ້ອນລະຫັດ PIN ອະນຸມັດລຶບ/ຫຼຸດລາຍການໃນບິນພັກ',
    'HTTP 403 Forbidden: CASHIER must obtain MANAGER or OWNER PIN override to reduce or remove held bill items',
  ],
  [
    'HTTP 403 Forbidden: สิทธิ์ CASHIER ต้องให้ MANAGER หรือ OWNER กดรหัส PIN อนุมัติยกเลิกบิลพัก',
    'HTTP 403 Forbidden: ສິດ CASHIER ຕ້ອງໃຫ້ MANAGER ຫຼື OWNER ປ້ອນລະຫັດ PIN ອະນຸມັດຍົກເລີກບິນພັກ',
    'HTTP 403 Forbidden: CASHIER must obtain MANAGER or OWNER PIN override to void a held bill',
  ],
  [
    'HTTP 403 Forbidden: สิทธิ์ CASHIER ต้องให้ MANAGER หรือ OWNER กดรหัส PIN อนุมัติยกเลิกบิล',
    'HTTP 403 Forbidden: ສິດ CASHIER ຕ້ອງໃຫ້ MANAGER ຫຼື OWNER ປ້ອນລະຫັດ PIN ອະນຸມັດຍົກເລີກບິນ',
    'HTTP 403 Forbidden: CASHIER must obtain MANAGER or OWNER PIN override to void a bill',
  ],
  [
    'HTTP 403 Forbidden: ต้องกรอกรหัส PIN ของเจ้าของร้าน (OWNER) เพื่อยืนยันการติดตั้งอัปเดต',
    'HTTP 403 Forbidden: ຕ້ອງປ້ອນລະຫັດ PIN ຂອງເຈົ້າຂອງຮ້ານ (OWNER) ເພື່ອຢືນຢັນການຕິດຕັ້ງອັບເດດ',
    'HTTP 403 Forbidden: Owner PIN is required to confirm software update installation',
  ],
  [
    'HTTP 403 Forbidden: ต้องใช้รหัส PIN ของเจ้าของร้าน (OWNER) เท่านั้นในการติดตั้งอัปเดตโปรแกรม',
    'HTTP 403 Forbidden: ຕ້ອງໃຊ້ລະຫັດ PIN ຂອງເຈົ້າຂອງຮ້ານ (OWNER) ເທົ່ານັ້ນໃນການຕິດຕັ້ງອັບເດດໂປຣແກຣມ',
    'HTTP 403 Forbidden: Only an OWNER PIN can authorize software update installation',
  ],
  [
    'HTTP 403 Forbidden: ระบบสั่งอาหารจากโต๊ะ (Guest QR) ใช้ได้เฉพาะโหมดคาเฟ่/ร้านอาหาร หรือโหมดผสมเท่านั้น',
    'HTTP 403 Forbidden: ລະບົບສັ່ງອາຫານຈາກໂຕະ (Guest QR) ໃຊ້ໄດ້ສະເພາະໂໝດຄາເຟ່/ຮ້ານອາຫານ ຫຼື ໂໝດປະສົມເທົ່ານັ້ນ',
    'HTTP 403 Forbidden: Guest QR table ordering is only available in Hospitality or Hybrid store mode',
  ],
  [
    'HTTP 403 Forbidden: ฟีเจอร์วัสดุก่อสร้างใช้ได้เฉพาะเมื่อเปิดโหมดร้านวัสดุก่อสร้าง (CONSTRUCTION) เท่านั้น',
    'HTTP 403 Forbidden: ຟີເຈີວັດສະດຸກໍ່ສ້າງໃຊ້ໄດ້ສະເພາະເມື່ອເປີດໂໝດຮ້ານວັດສະດຸກໍ່ສ້າງ (CONSTRUCTION) ເທົ່ານັ້ນ',
    'HTTP 403 Forbidden: Construction materials features are only available in Construction store mode',
  ],
  [
    'HTTP 403 Forbidden: ระบบจอครัว/จอลานจัดวัสดุไม่ได้เปิดใช้งานในโหมดร้านค้าปัจจุบัน',
    'HTTP 403 Forbidden: ລະບົບຈໍຄົວ/ຈໍລານຈັດວັດສະດຸບໍ່ໄດ້ເປີດໃຊ້ງານໃນໂໝດຮ້ານຄ້າປັດຈຸບັນ',
    'HTTP 403 Forbidden: Kitchen/Yard display system is not enabled for the current store mode',
  ],
  [
    'HTTP 403 Forbidden: ระบบตัวเลือกเสริม (Modifiers) ใช้ได้เฉพาะโหมดคาเฟ่/ร้านอาหาร หรือโหมดผสมเท่านั้น',
    'HTTP 403 Forbidden: ລະບົບຕົວເລືອກເສີມ (Modifiers) ໃຊ້ໄດ້ສະເພາະໂໝດຄາເຟ່/ຮ້ານອາຫານ ຫຼື ໂໝດປະສົມເທົ່ານັ້ນ',
    'HTTP 403 Forbidden: Modifiers are only available in Hospitality or Hybrid store mode',
  ],
  [
    'HTTP 403 Forbidden: ระบบผลิตเตรียมขายล่วงหน้า (Prep Batch) ใช้ได้เฉพาะโหมดคาเฟ่/ร้านอาหาร หรือโหมดผสมเท่านั้น',
    'HTTP 403 Forbidden: ລະບົບຜະລິດກະກຽມຂາຍລ່ວງໜ້າ (Prep Batch) ໃຊ້ໄດ້ສະເພາະໂໝດຄາເຟ່/ຮ້ານອາຫານ ຫຼື ໂໝດປະສົມເທົ່ານັ້ນ',
    'HTTP 403 Forbidden: Prep batch production is only available in Hospitality or Hybrid store mode',
  ],
  [
    'HTTP 403 Forbidden: ระบบสูตร/ชุดประกอบ (BOM) ไม่ได้เปิดใช้งานในโหมดร้านค้าปัจจุบัน',
    'HTTP 403 Forbidden: ລະບົບສູດ/ຊຸດປະກອບ (BOM) ບໍ່ໄດ້ເປີດໃຊ້ງານໃນໂໝດຮ້ານຄ້າປັດຈຸບັນ',
    'HTTP 403 Forbidden: Multi-level BOM / Kit assembly is not enabled for the current store mode',
  ],
  [
    'HTTP 409 Conflict: กรุณาชำระเงินหรือพักบิลที่ค้างในตะกร้าก่อนเริ่มอัปเดตโปรแกรม',
    'HTTP 409 Conflict: ກະລຸນາຊຳລະເງິນ ຫຼື ພັກບິນທີ່ຄ້າງໃນກະຕ່າກ່ອນເລີ່ມອັບເດດໂປຣແກຣມ',
    'HTTP 409 Conflict: Please settle or hold active cart items before starting the software update',
  ],
  [
    'HTTP 422 Unprocessable Entity: UPDATE_SHA256_MISMATCH — ไฟล์ติดตั้งไม่ตรงกับลายเซ็น Ed25519 ยกเลิกการติดตั้งเพื่อความปลอดภัย',
    'HTTP 422 Unprocessable Entity: UPDATE_SHA256_MISMATCH — ໄຟລ໌ຕິດຕັ້ງບໍ່ຕົງກັບລາຍເຊັນ Ed25519 ຍົກເລີກການຕິດຕັ້ງເພື່ອຄວາມປອດໄພ',
    'HTTP 422 Unprocessable Entity: UPDATE_SHA256_MISMATCH — Installer checksum does not match signed Ed25519 manifest; installation aborted',
  ],
  [
    'HTTP 400 กรุณาระบุเหตุผลการลดหรือยกเลิกรายการในบิลพัก',
    'HTTP 400 ກະລຸນາລະບຸເຫດຜົນການຫຼຸດ ຫຼື ຍົກເລີກລາຍການໃນບິນພັກ',
    'HTTP 400 Please provide a reason for reducing or voiding the held bill item',
  ],
  [
    'HTTP 400 กรุณาระบุเหตุผลการลดหรือลบรายการในบิลพัก',
    'HTTP 400 ກະລຸນາລະບຸເຫດຜົນການຫຼຸດ ຫຼື ລຶບລາຍການໃນບິນພັກ',
    'HTTP 400 Please provide a reason for reducing or removing the held bill item',
  ],
  [
    'HTTP 400 กรุณาระบุเหตุผลการยกเลิกบิลพัก',
    'HTTP 400 ກະລຸນາລະບຸເຫດຜົນການຍົກເລີກບິນພັກ',
    'HTTP 400 Please provide a reason for voiding the held bill',
  ],
  [
    'HTTP 404 ไม่พบบิลพักที่ระบุ (อาจถูกชำระเงินหรือยกเลิกไปแล้ว)',
    'HTTP 404 ບໍ່ພົບບິນພັກທີ່ລະບຸ (ອາດຖືກຊຳລະເງິນ ຫຼື ຍົກເລີກໄປແລ້ວ)',
    'HTTP 404 Held bill not found (it may already be settled or voided)',
  ],
  [
    'HTTP 404 ไม่พบบิลพักที่ต้องการยกเลิก',
    'HTTP 404 ບໍ່ພົບບິນພັກທີ່ຕ້ອງການຍົກເລີກ',
    'HTTP 404 Target held bill not found',
  ],
  [
    'HTTP 404 ไม่พบบิลพักที่ระบุ',
    'HTTP 404 ບໍ່ພົບບິນພັກທີ່ລະບຸ',
    'HTTP 404 Held bill not found',
  ],
  [
    'HTTP 404 ไม่พบรายการสินค้าที่ต้องการลด/ลบในบิลพัก',
    'HTTP 404 ບໍ່ພົບລາຍການສິນຄ້າທີ່ຕ້ອງການຫຼຸດ/ລຶບໃນບິນພັກ',
    'HTTP 404 Target item not found in held bill',
  ],
  [
    'HTTP 400 จำนวนใหม่ต้องน้อยกว่าจำนวนเดิมในบิลพัก',
    'HTTP 400 ຈຳນວນໃໝ່ຕ້ອງໜ້ອຍກວ່າຈຳນວນເດີມໃນບິນພັກ',
    'HTTP 400 New quantity must be less than the current quantity in the held bill',
  ],
  [
    'HTTP 409 บิลพักที่ระบุถูกชำระเงินปิดบิลหรือถูกยกเลิกไปแล้ว',
    'HTTP 409 ບິນພັກທີ່ລະບຸຖືກຊຳລະເງິນປິດບິນ ຫຼື ຖືກຍົກເລີກໄປແລ້ວ',
    'HTTP 409 This held bill has already been settled or voided',
  ],
  [
    'HTTP 409 บิลพักมีการอัปเดตรายการใหม่จากภายนอก กรุณากดอัปเดตยอดล่าสุดก่อนรับชำระ',
    'HTTP 409 ບິນພັກມີການອັບເດດລາຍການໃໝ່ຈາກພາຍນອກ ກະລຸນາກົດອັບເດດຍອດຫຼ້າສຸດກ່ອນຮັບຊຳລະ',
    'HTTP 409 Held bill was updated externally. Sync the latest bill before checkout',
  ],
  [
    'HTTP 409 บิลพักมีการอัปเดตรายการใหม่ (เช่น ออเดอร์ QR สั่งเพิ่ม) กรุณากดอัปเดตยอดล่าสุดก่อนรับชำระ',
    'HTTP 409 ບິນພັກມີການອັບເດດລາຍການໃໝ່ (ເຊັ່ນ ອໍເດີ QR ສັ່ງເພີ່ມ) ກະລຸນາກົດອັບເດດຍອດຫຼ້າສຸດກ່ອນຮັບຊຳລະ',
    'HTTP 409 Held bill was updated externally (e.g. a new QR order). Sync the latest bill before checkout',
  ],
  [
    'HTTP 409 บิลพักมีการอัปเดตรายการใหม่ กรุณารีเฟรชบิลก่อนแก้ไข',
    'HTTP 409 ບິນພັກມີການອັບເດດລາຍການໃໝ່ ກະລຸນາໂຫຼດບິນຄືນໃໝ່ກ່ອນແກ້ໄຂ',
    'HTTP 409 Held bill was updated elsewhere. Refresh the bill before editing',
  ],
  [
    'HTTP 409 ใบสั่งจัดเตรียมนี้ถูกยกเลิกบิลแล้ว',
    'HTTP 409 ໃບສັ່ງຈັດກຽມນີ້ຖືກຍົກເລີກບິນແລ້ວ',
    'HTTP 409 This preparation ticket belongs to a voided bill',
  ],
  [
    'HTTP 409 ออเดอร์ครัวนี้ถูกยกเลิกบิลแล้ว',
    'HTTP 409 ອໍເດີຄົວນີ້ຖືກຍົກເລີກບິນແລ້ວ',
    'HTTP 409 This kitchen ticket belongs to a voided bill',
  ],
  [
    'HTTP 409 ไม่สามารถลบสินค้าที่มีใบโอนสาขากำลังรอรับเข้า (IN_TRANSIT)',
    'HTTP 409 ບໍ່ສາມາດລຶບສິນຄ້າທີ່ມີໃບໂອນສາຂາກຳລັງລໍຖ້າຮັບເຂົ້າ (IN_TRANSIT)',
    'HTTP 409 Cannot delete an item with pending IN_TRANSIT branch transfers',
  ],
  [
    'HTTP 409 กรุณาเปิดกะการขายก่อนรับออเดอร์เข้าจอครัว KDS',
    'HTTP 409 ກະລຸນາເປີດກະການຂາຍກ່ອນຮັບອໍເດີເຂົ້າຈໍຄົວ KDS',
    'HTTP 409 Please open a POS shift before accepting orders to KDS',
  ],
  [
    'HTTP 413 Payload Too Large: ขนาดคำขอเกินขีดจำกัด 5 MB',
    'HTTP 413 Payload Too Large: ຂະໜາດຄຳຂໍເກີນຂີດຈຳກັດ 5 MB',
    'HTTP 413 Payload Too Large: Request body exceeds the 5 MB limit',
  ],
  [
    'HTTP 423 Locked: ระบบอยู่ในโหมดป้องกันไฟดับ (แบตเตอรี่ UPS ต่ำมาก)',
    'HTTP 423 Locked: ລະບົບຢູ່ໃນໂໝດປ້ອງກັນໄຟດັບ (ແບັດເຕີຣີ UPS ຕ່ຳຫຼາຍ)',
    'HTTP 423 Locked: System is in low-battery Read-Only protection mode (critical UPS battery)',
  ],
  [
    'รองรับเฉพาะไฟล์รูปภาพ JPEG, PNG หรือ WebP เท่านั้น',
    'ຮອງຮັບສະເພາະໄຟລ໌ຮູບພາບ JPEG, PNG ຫຼື WebP ເທົ່ານັ້ນ',
    'Only JPEG, PNG, or WebP image files are supported',
  ],
  [
    'ขนาดรูปภาพใหญ่เกิน 2 MB กรุณาเลือกรูปที่เล็กลง',
    'ຂະໜາດຮູບພາບໃຫຍ່ເກີນ 2 MB ກະລຸນາເລືອກຮູບທີ່ນ້ອຍລົງ',
    'Image file exceeds 2 MB. Please choose a smaller image',
  ],
  [
    'พาธโฟลเดอร์สำรองข้อมูลต้องเป็นพาธเต็ม (Absolute Path เช่น E:\\RubePOS_Backups)',
    'ພາດໂຟນເດີສຳຮອງຂໍ້ມູນຕ້ອງເປັນພາດເຕັມ (Absolute Path ເຊັ່ນ E:\\RubePOS_Backups)',
    'Backup folder path must be an absolute path (e.g., E:\\RubePOS_Backups)',
  ],
  [
    'ไม่อนุญาตให้เลือกโฟลเดอร์ระบบ Windows เป็นปลายทางสำรองข้อมูล',
    'ບໍ່ອະນຸຍາດໃຫ້ເລືອກໂຟນເດີລະບົບ Windows ເປັນປາຍທາງສຳຮອງຂໍ້ມູນ',
    'Windows system folders cannot be used as the backup destination',
  ],
  [
    'กรุณาเลือกสินค้าอย่างน้อย 1 รายการก่อนสั่งพิมพ์บาร์โค้ด',
    'ກະລຸນາເລືອກສິນຄ້າຢ່າງໜ້ອຍ 1 ລາຍການກ່ອນສັ່ງພິມບາໂຄດ',
    'Please select at least 1 product before printing barcode labels',
  ],
  [
    'จำกัดจำนวนรายการต่อชุดพิมพ์ไม่เกิน 500 รายการต่อครั้ง',
    'ຈຳກັດຈຳນວນລາຍການຕໍ່ຊຸດພິມບໍ່ເກີນ 500 ລາຍການຕໍ່ຄັ້ງ',
    'Print batch is limited to at most 500 items per job',
  ],
  [
    'ตรวจพบการใช้สลิปโอนเงินซ้ำ! (Duplicate Slip Fraud Alert)',
    'ກວດພົບການໃຊ້ສະລິບໂອນເງິນຊ້ຳ! (Duplicate Slip Fraud Alert)',
    'Duplicate transfer slip detected! (Duplicate Slip Fraud Alert)',
  ],
  [
    'ข้อมูลสลิปไม่ถูกต้อง',
    'ຂໍ້ມູນສະລິບບໍ່ຖືກຕ້ອງ',
    'Invalid transfer slip payload',
  ],
  [
    'จำลองการดึงแฟลชไดรฟ์ USB ออกกลางคันสำเร็จ (ทิ้งไฟล์ .part ชำรุดไว้ในไดเรกทอรีสำรองข้อมูล)',
    'ຈຳລອງການດຶງແຟລຊໄດຣຟ USB ອອກກາງຄັນສຳເລັດ (ປະໄຟລ໌ .part ເສຍຫາຍໄວ້ໃນໂຟນເດີສຳຮອງຂໍ້ມູນ)',
    'Simulated unexpected USB removal successfully (left a partial .part file in the backup directory)',
  ],
  [
    'HTTP 400 กรุณาระบุหมายเลขโต๊ะสำหรับสร้าง QR Session',
    'HTTP 400 ກະລຸນາລະບຸເລກໂຕະສຳລັບສ້າງ QR Session',
    'HTTP 400 Please specify a table label to open a QR session',
  ],
  [
    'HTTP 400 กรุณาเลือกเมนูอย่างน้อย 1 รายการก่อนส่งออเดอร์',
    'HTTP 400 ກະລຸນາເລືອກເມນູຢ່າງໜ້ອຍ 1 ລາຍການກ່ອນສົ່ງອໍເດີ',
    'HTTP 400 Please select at least 1 menu item before submitting',
  ],
  [
    'HTTP 400 จำนวนรายการต่อคำสั่งซื้อเกินขีดจำกัด 50 รายการ',
    'HTTP 400 ຈຳນວນລາຍການຕໍ່ຄຳສັ່ງຊື້ເກີນຂີດຈຳກັດ 50 ລາຍການ',
    'HTTP 400 Order exceeds the maximum of 50 line items',
  ],
  [
    'HTTP 503 ระบบสั่งอาหารผ่าน QR ปิดรับออเดอร์ชั่วคราว',
    'HTTP 503 ລະບົບສັ່ງອາຫານຜ່ານ QR ປິດຮັບອໍເດີຊົ່ວຄາວ',
    'HTTP 503 QR table ordering is currently paused',
  ],
  [
    'HTTP 503 ระบบสั่งอาหารผ่าน QR ปิดรับชั่วคราว',
    'HTTP 503 ລະບົບສັ່ງອາຫານຜ່ານ QR ປິດຮັບຊົ່ວຄາວ',
    'HTTP 503 QR table ordering service is currently disabled',
  ],
  [
    'HTTP 400 กรุณาเลือกหมายเลขโต๊ะก่อนส่งออเดอร์',
    'HTTP 400 ກະລຸນາເລືອກເລກໂຕະກ່ອນສົ່ງອໍເດີ',
    'HTTP 400 Please select a table before placing your order',
  ],
  [
    'HTTP 400 กรุณาเลือกหมายเลขโต๊ะก่อนเรียกพนักงาน',
    'HTTP 400 ກະລຸນາເລືອກເລກໂຕະກ່ອນເອີ້ນພະນັກງານ',
    'HTTP 400 Please select a table before calling staff',
  ],
  [
    'HTTP 403 QR โต๊ะนี้หมดอายุหรือถูกปิดบิลแล้ว กรุณาขอใบ QR ใหม่จากพนักงาน',
    'HTTP 403 QR ໂຕະນີ້ໝົດອາຍຸ ຫຼື ຖືກປິດບິນແລ້ວ ກະລຸນາຂໍ QR ໃໝ່ຈາກພະນັກງານ',
    'HTTP 403 This table QR code has expired or the bill was closed. Please ask staff for a new QR code',
  ],
  [
    'HTTP 403 ร้านนี้เปิดรับเฉพาะออเดอร์ที่สแกนจากใบ QR ประจำโต๊ะเท่านั้น',
    'HTTP 403 ຮ້ານນີ້ເປີດຮັບສະເພາະອໍເດີທີ່ສະແກນຈາກ QR ປະຈຳໂຕະເທົ່ານັ້ນ',
    'HTTP 403 This store only accepts orders scanned from a valid table QR slip',
  ],
  [
    'HTTP 403 ร้านนี้เปิดรับเฉพาะการสแกนจากใบ QR ประจำโต๊ะเท่านั้น',
    'HTTP 403 ຮ້ານນີ້ເປີດຮັບສະເພາະການສະແກນຈາກ QR ປະຈຳໂຕະເທົ່ານັ້ນ',
    'HTTP 403 This store requires scanning a valid table QR slip to call staff',
  ],
  [
    'HTTP 400 ข้อมูลจำนวนเมนูไม่ถูกต้อง',
    'HTTP 400 ຂໍ້ມູນຈຳນວນເມນູບໍ່ຖືກຕ້ອງ',
    'HTTP 400 Invalid item quantity',
  ],
  [
    'HTTP 403 ไม่อนุญาตให้สั่งรายการวัตถุดิบหลังร้าน',
    'HTTP 403 ບໍ່ອະນຸຍາດໃຫ້ສັ່ງລາຍການວັດຖຸດິບຫຼັງຮ້ານ',
    'HTTP 403 Back-of-house raw ingredients cannot be ordered directly',
  ],
  [
    'HTTP 400 สินค้าชั่งน้ำหนักตามจริงไม่สามารถสั่งผ่าน QR ประจำโต๊ะได้',
    'HTTP 400 ສິນຄ້າຊັ່ງນ້ຳໜັກຕາມຈິງບໍ່ສາມາດສັ່ງຜ່ານ QR ປະຈຳໂຕະໄດ້',
    'HTTP 400 Weighted-scale items cannot be ordered via Table QR',
  ],
  [
    'HTTP 404 ไม่พบรายการเรียกพนักงานที่ระบุ',
    'HTTP 404 ບໍ່ພົບລາຍການເອີ້ນພະນັກງານທີ່ລະບຸ',
    'HTTP 404 Staff call request not found',
  ],
  [
    'HTTP 404 ไม่พบออเดอร์ QR ที่ระบุ',
    'HTTP 404 ບໍ່ພົບອໍເດີ QR ທີ່ລະບຸ',
    'HTTP 404 Guest QR order not found',
  ],
  [
    'HTTP 503 Service Unavailable: ระบบสำรองไฟฉุกเฉินกำลังบันทึกข้อมูล งดรับออเดอร์ชั่วคราว',
    'HTTP 503 Service Unavailable: ລະບົບໄຟສຳຮອງສຸກເສີນກຳລັງບັນທຶກຂໍ້ມູນ ງົດຮັບອໍເດີຊົ່ວຄາວ',
    'HTTP 503 Service Unavailable: Emergency UPS backup protection active — orders temporarily paused',
  ],
  [
    'HTTP 503 Service Unavailable: ระบบสำรองไฟฉุกเฉิน งดรับคำขอชั่วคราว',
    'HTTP 503 Service Unavailable: ລະບົບໄຟສຳຮອງສຸກເສີນ ງົດຮັບຄຳຂໍຊົ່ວຄາວ',
    'HTTP 503 Service Unavailable: Emergency UPS protection active — requests temporarily paused',
  ],
  [
    'HTTP 429 Too Many Requests: ส่งคำสั่งซื้อถี่เกินไป กรุณารอสักครู่แล้วลองใหม่อีกครั้ง',
    'HTTP 429 Too Many Requests: ສົ່ງຄຳສັ່ງຊື້ຖີ່ເກີນໄປ ກະລຸນາລໍຖ້າຈັກໜ່ອຍແລ້ວລອງໃໝ່',
    'HTTP 429 Too Many Requests: Too many orders submitted. Please wait a moment and try again',
  ],
  [
    'HTTP 429 Too Many Requests: กดเรียกพนักงานถี่เกินไป กรุณารอสักครู่',
    'HTTP 429 Too Many Requests: ກົດເອີ້ນພະນັກງານຖີ່ເກີນໄປ ກະລຸນາລໍຖ້າຈັກໜ່ອຍ',
    'HTTP 429 Too Many Requests: Too many staff call requests. Please wait a moment',
  ],
  [
    'HTTP 409 บิลพักเต็มจำนวนสูงสุด 100 บิลต่อสาขา กรุณาชำระเงินหรือยกเลิกบิลเก่าก่อน',
    'HTTP 409 ບິນພັກເຕັມຈຳນວນສູງສຸດ 100 ບິນຕໍ່ສາຂາ ກະລຸນາຊຳລະເງິນ ຫຼື ຍົກເລີກບິນເກົ່າກ່ອນ',
    'HTTP 409 Held bills limit reached (max 100 per outlet). Please settle or void an existing bill first',
  ],
  [
    'HTTP 400 จำนวนดวงสติกเกอร์ต้องเป็นตัวเลขตั้งแต่ 1 ขึ้นไป',
    'HTTP 400 ຈຳນວນດວງສະຕິກເກີຕ້ອງເປັນຕົວເລກຕັ້ງແຕ່ 1 ຂຶ້ນໄປ',
    'HTTP 400 Label copies must be a finite number of at least 1',
  ],
  [
    'จำกัดจำนวนสติกเกอร์รวมต่อครั้งสำหรับเครื่องพิมพ์ใบเสร็จ ESC/POS ไม่เกิน 500 ดวง',
    'ຈຳກັດຈຳນວນສະຕິກເກີລວມຕໍ່ຄັ້ງສຳລັບເຄື່ອງພິມໃບບິນ ESC/POS ບໍ່ເກີນ 500 ດວງ',
    'ESC/POS receipt printer label batch is limited to 500 labels per job',
  ],
  [
    'HTTP 400 จำกัดจำนวนสติกเกอร์รวมต่อครั้งสำหรับเครื่องพิมพ์ใบเสร็จ ESC/POS ไม่เกิน 500 ดวง',
    'HTTP 400 ຈຳກັດຈຳນວນສະຕິກເກີລວມຕໍ່ຄັ້ງສຳລັບເຄື່ອງພິມໃບບິນ ESC/POS ບໍ່ເກີນ 500 ດວງ',
    'HTTP 400 ESC/POS receipt printer label batch is limited to 500 labels per job',
  ],
  [
    'ไม่ทราบธนาคาร',
    'ບໍ່ຮູ້ຈັກທະນາຄານ',
    'Unknown Bank',
  ],
  [
    'ธนาคารกรุงเทพ (BBL)',
    'ທະນາຄານກຸງເທບ (BBL)',
    'Bangkok Bank (BBL)',
  ],
  [
    'ธนาคารกสิกรไทย (KBANK)',
    'ທະນາຄານກະສິກອນໄທ (KBANK)',
    'Kasikornbank (KBANK)',
  ],
  [
    'ธนาคารกรุงไทย (KTB)',
    'ທະນາຄານກຸງໄທ (KTB)',
    'Krungthai Bank (KTB)',
  ],
  [
    'ธนาคารทหารไทยธนชาต (ttb)',
    'ທະນາຄານທະຫານໄທທະນະຊາດ (ttb)',
    'TMBThanachart Bank (ttb)',
  ],
  [
    'ธนาคารไทยพาณิชย์ (SCB)',
    'ທະນາຄານໄທພານິດ (SCB)',
    'Siam Commercial Bank (SCB)',
  ],
  [
    'ธนาคารกรุงศรีอยุธยา (BAY)',
    'ທະນາຄານກຸງສີອະຍຸດທະຍາ (BAY)',
    'Bank of Ayudhya (BAY)',
  ],
  [
    'ธนาคารออมสิน (GSB)',
    'ທະນາຄານອອມສິນ (GSB)',
    'Government Savings Bank (GSB)',
  ],
  [
    'รูปแบบ QR ไม่ใช่สลิปโอนเงินมาตรฐานธนาคารแห่งประเทศไทย (Invalid BOT Slip Mini-QR)',
    'ຮູບແບບ QR ບໍ່ແມ່ນສະລິບໂອນເງິນມາດຕະຖານທະນາຄານແຫ່ງປະເທດໄທ (Invalid BOT Slip Mini-QR)',
    'QR payload is not a valid Bank of Thailand slip (Invalid BOT Slip Mini-QR)',
  ],
  [
    'ความยาว TLV หรือรหัสอ้างอิงธุรกรรม (TransRef) ใน Mini-QR ไม่สมบูรณ์',
    'ຄວາມຍາວ TLV ຫຼື ລະຫັດອ້າງອີງທຸລະກຳ (TransRef) ໃນ Mini-QR ບໍ່ສົມບູນ',
    'Incomplete TLV length or transaction reference (TransRef) in BOT Mini-QR',
  ],
  [
    'โปรดตรวจสอบยอดเงินบนสลิป/แจ้งเตือนเงินเข้าให้ตรงกับยอดสุทธิขนาดใหญ่ด้านบน (ป้องกันสลิปโอน 1 บาทตัดต่อตัวเลข)',
    'ກະລຸນາກວດສອບຍອດເງິນໃນສະລິບ/ແຈ້ງເຕືອນເງິນເຂົ້າໃຫ້ກົງກັບຍອດສຸດທິດ້ານເທິງ (ປ້ອງກັນສະລິບໂອນປອມແປງຕົວເລກ)',
    'Verify that the slip or bank alert amount matches the large net total above (anti-1-baht forged slip protection)',
  ],
  [
    'กรุณากรอกหรือสแกนเลขที่อ้างอิงสลิปโอนเงิน (อย่างน้อย 4 ตัวอักษร)',
    'ກະລຸນາປ້ອນ ຫຼື ສະແກນເລກອ້າງອີງສະລິບໂອນເງິນ (ຢ່າງໜ້ອຍ 4 ຕົວອັກສອນ)',
    'Please enter or scan the bank transfer slip reference (at least 4 characters)',
  ],
  [
    'โปรดตรวจสอบยอดเงินกีบในแอปธนาคาร/เสียงแจ้งเตือน OnePay ให้ตรงกับยอดสุทธิขนาดใหญ่ด้านบนก่อนกดยืนยัน',
    'ກະລຸນາກວດສອບຍອດເງິນກີບໃນແອັບທະນາຄານ/ສຽງແຈ້ງເຕືອນ OnePay ໃຫ້ກົງກັບຍອດສຸດທິດ້ານເທິງກ່ອນກົດຢືນຢັນ',
    'Verify the LAK amount in your banking app or OnePay voice alert matches the large net total above before confirming',
  ],
  [
    'HTTP 403 Forbidden: สิทธิ์ CASHIER ต้องขอรหัสอนุมัติ PIN ผู้จัดการเมื่อเปิดวงเงินเครดิตหรือตั้งเรทราคาช่าง/ขายส่ง',
    'HTTP 403 Forbidden: ສິດ CASHIER ຕ້ອງຂໍລະຫັດອະນຸມັດ PIN ຜູ້ຈັດການເມື່ອເປີດວົງເງິນເຄຣດິດ ຫຼື ຕັ້ງເຣດລາຄາຊ່າງ/ຂາຍສົ່ງ',
    'HTTP 403 Forbidden: CASHIER role requires Manager PIN override to enable credit limits or assign Contractor/Wholesale price tiers',
  ],
  [
    'HTTP 403 Forbidden: ต้องใช้รหัสอนุมัติของ MANAGER หรือ OWNER เท่านั้นในการยกเลิกใบรับชำระหนี้ AR',
    'HTTP 403 Forbidden: ຕ້ອງໃຊ້ລະຫັດອະນຸມັດຂອງ MANAGER ຫຼື OWNER ເທົ່ານັ້ນໃນການຍົກເລີກໃບຮັບຊຳລະໜີ້ AR',
    'HTTP 403 Forbidden: Only MANAGER or OWNER authorization may reverse an AR payment receipt',
  ],
  [
    'HTTP 403 Forbidden: ต้องใช้รหัสอนุมัติของ MANAGER หรือ OWNER เท่านั้นในการออกใบลดหนี้รับคืนวัสดุ (CN)',
    'HTTP 403 Forbidden: ຕ້ອງໃຊ້ລະຫັດອະນຸມັດຂອງ MANAGER ຫຼື OWNER ເທົ່ານັ້ນໃນການອອກໃບຫຼຸດໜີ້ຮັບຄືນວັດສະດຸ (CN)',
    'HTTP 403 Forbidden: Only MANAGER or OWNER authorization may issue a partial return Credit Note (CN)',
  ],
  [
    'HTTP 403 Forbidden: ต้องใช้รหัสอนุมัติของ MANAGER หรือ OWNER เท่านั้นในการยกเลิกใบลดหนี้ (CN)',
    'HTTP 403 Forbidden: ຕ້ອງໃຊ້ລະຫັດອະນຸມັດຂອງ MANAGER ຫຼື OWNER ເທົ່ານັ້ນໃນການຍົກເລີກໃບຫຼຸດໜີ້ (CN)',
    'HTTP 403 Forbidden: Only MANAGER or OWNER authorization may reverse a Credit Note (CN)',
  ],
  [
    'HTTP 429 Too Many Requests: กรุณารอสักครู่แล้วลองใหม่',
    'HTTP 429 Too Many Requests: ກະລຸນາລໍຖ້າຈັກໜ່ອຍແລ້ວລອງໃໝ່',
    'HTTP 429 Too Many Requests: Please wait a moment and try again',
  ],
  [
    'HTTP 429 Too Many Requests: ส่งรายการถี่เกินไป กรุณารอสักครู่',
    'HTTP 429 Too Many Requests: ສົ່ງລາຍການຖີ່ເກີນໄປ ກະລຸນາລໍຖ້າຈັກໜ່ອຍ',
    'HTTP 429 Too Many Requests: Too many draft submissions. Please wait a moment',
  ],
  [
    'HTTP 401 Unauthorized: อุปกรณ์ยังไม่ได้จับคู่หรือถูกยกเลิกสิทธิ์แล้ว',
    'HTTP 401 Unauthorized: ອຸປະກອນຍັງບໍ່ໄດ້ຈັບຄູ່ ຫຼື ຖືກຍົກເລີກສິດແລ້ວ',
    'HTTP 401 Unauthorized: Device is not paired or access has been revoked',
  ],
  [
    'HTTP 401 Unauthorized: รหัสจับคู่มือถือไม่ถูกต้องหรือหมดอายุแล้ว กรุณาสแกน QR ใหม่จากหน้าจอ POS',
    'HTTP 401 Unauthorized: ລະຫັດຈັບຄູ່ມືຖືບໍ່ຖືກຕ້ອງ ຫຼື ໝົດອາຍຸແລ້ວ ກະລຸນາສະແກນ QR ໃໝ່ຈາກໜ້າຈໍ POS',
    'HTTP 401 Unauthorized: Pairing code is invalid or expired. Please scan a fresh QR from the POS screen',
  ],
  [
    'HTTP 400 Bad Request: กรุณาสแกนหรือกรอกรหัสบาร์โค้ดสินค้า',
    'HTTP 400 Bad Request: ກະລຸນາສະແກນ ຫຼື ປ້ອນລະຫັດບາໂຄດສິນຄ້າ',
    'HTTP 400 Bad Request: Please scan or enter a product barcode',
  ],
  [
    'HTTP 400 Bad Request: กรุณากรอกชื่อสินค้า',
    'HTTP 400 Bad Request: ກະລຸນາປ້ອນຊື່ສິນຄ້າ',
    'HTTP 400 Bad Request: Please enter a product name',
  ],
  [
    'HTTP 400 Bad Request: กรุณาระบุหน่วยนับสินค้า',
    'HTTP 400 Bad Request: ກະລຸນາລະບຸໜ່ວຍນັບສິນຄ້າ',
    'HTTP 400 Bad Request: Please enter a product unit name',
  ],
  [
    'HTTP 400 Bad Request: กรุณาเลือกหมวดหมู่สินค้า',
    'HTTP 400 Bad Request: ກະລຸນາເລືອກໝວດໝູ່ສິນຄ້າ',
    'HTTP 400 Bad Request: Please select a product category',
  ],
  [
    'HTTP 413 Payload Too Large: รูปภาพสินค้ามีขนาดใหญ่เกินไป (สูงสุด 1.4 MB)',
    'HTTP 413 Payload Too Large: ຮູບພາບສິນຄ້າມີຂະໜາດໃຫຍ່ເກີນໄປ (ສູງສຸດ 1.4 MB)',
    'HTTP 413 Payload Too Large: Product photo exceeds the 1.4 MB maximum size',
  ],
  [
    'HTTP 400 Bad Request: รูปภาพต้องเป็นไฟล์ JPEG, PNG หรือ WebP เท่านั้น',
    'HTTP 400 Bad Request: ຮູບພາບຕ້ອງເປັນໄຟລ໌ JPEG, PNG ຫຼື WebP ເທົ່ານັ້ນ',
    'HTTP 400 Bad Request: Product photo must be a JPEG, PNG, or WebP image',
  ],
  [
    'HTTP 400 Bad Request: กรุณาถ่ายรูปหรือเลือกรูปสินค้าก่อนส่งรายการร่าง',
    'HTTP 400 Bad Request: ກະລຸນາຖ່າຍຮູບ ຫຼື ເລືອກຮູບສິນຄ້າກ່ອນສົ່ງລາຍການຮ່າງ',
    'HTTP 400 Bad Request: Please capture or choose a product photo before submitting a new draft',
  ],
  [
    'HTTP 409 Conflict: รายการร่างนี้ถูกตรวจสอบไปแล้ว',
    'HTTP 409 Conflict: ລາຍການຮ່າງນີ້ຖືກກວດສອບໄປແລ້ວ',
    'HTTP 409 Conflict: This product draft has already been reviewed',
  ],
  [
    'HTTP 409 Conflict: รายการร่างนี้กำลังถูกอนุมัติอยู่',
    'HTTP 409 Conflict: ລາຍການຮ່າງນີ້ກຳລັງຖືກອະນຸມັດຢູ່',
    'HTTP 409 Conflict: This product draft is currently being approved',
  ],
  [
    'HTTP 400 Bad Request: กรุณาเลือกไฟล์ CSV ที่มีข้อมูลสินค้า',
    'HTTP 400 Bad Request: ກະລຸນາເລືອກໄຟລ໌ CSV ທີ່ມີຂໍ້ມູນສິນຄ້າ',
    'HTTP 400 Bad Request: Please select a non-empty CSV file',
  ],
  [
    'HTTP 404 Not Found: ไม่พบรายการร่างที่ต้องการอนุมัติ',
    'HTTP 404 Not Found: ບໍ່ພົບລາຍການຮ່າງທີ່ຕ້ອງການອະນຸມັດ',
    'HTTP 404 Not Found: Product draft to approve was not found',
  ],
  [
    'HTTP 400 Bad Request: ไม่พบหมวดหมู่สินค้าที่เลือกในระบบ',
    'HTTP 400 Bad Request: ບໍ່ພົບໝວດໝູ່ສິນຄ້າທີ່ເລືອກໃນລະບົບ',
    'HTTP 400 Bad Request: Selected product category does not exist',
  ],
  [
    'HTTP 409 Conflict: รหัส SKU นี้มีอยู่ในระบบแล้ว กรุณาระบุรหัส SKU อื่น',
    'HTTP 409 Conflict: ລະຫັດ SKU ນີ້ມີຢູ່ໃນລະບົບແລ້ວ ກະລຸນາລະບຸລະຫັດ SKU ອື່ນ',
    'HTTP 409 Conflict: This SKU already exists in the catalog. Please specify another SKU',
  ],
  [
    'HTTP 409 Conflict: บาร์โค้ดนี้ถูกใช้งานเป็นบาร์โค้ดแพ็ก (UOM Pack) ของสินค้าอื่นแล้ว ไม่สามารถสร้างสินค้าใหม่ซ้ำได้',
    'HTTP 409 Conflict: ບາໂຄດນີ້ຖືກໃຊ້ງານເປັນບາໂຄດແພັກ (UOM Pack) ຂອງສິນຄ້າອື່ນແລ້ວ ບໍ່ສາມາດສ້າງສິນຄ້າໃໝ່ຊ້ຳໄດ້',
    'HTTP 409 Conflict: This barcode is already assigned to a UOM pack on another product and cannot be created as a duplicate item',
  ],
  [
    'HTTP 429 Too Many Requests: ค้นหาบาร์โค้ดถี่เกินไป กรุณารอสักครู่',
    'HTTP 429 Too Many Requests: ຄົ້ນຫາບາໂຄດຖີ່ເກີນໄປ ກະລຸນາລໍຖ້າສັກຄູ່',
    'HTTP 429 Too Many Requests: Too many barcode lookups. Please wait a moment',
  ],
  [
    'HTTP 503 Service Unavailable: ระบบอยู่ในโหมดป้องกันไฟดับ (แบตเตอรี่ UPS ต่ำมาก)',
    'HTTP 503 Service Unavailable: ລະບົບຢູ່ໃນໂໝດປ້ອງກັນໄຟດັບ (ແບັດເຕີຣີ UPS ຕ່ຳຫຼາຍ)',
    'HTTP 503 Service Unavailable: System is write-locked due to critically low UPS battery',
  ],
  [
    'HTTP 500 Internal Server Error: เกิดข้อผิดพลาดภายในเซิร์ฟเวอร์ กรุณาลองใหม่อีกครั้ง',
    'HTTP 500 Internal Server Error: ເກີດຂໍ້ຜິດພາດພາຍໃນເຊີບເວີ ກະລຸນາລອງໃໝ່ອີກຄັ້ງ',
    'HTTP 500 Internal Server Error: Internal server error occurred. Please try again',
  ],
];

const EXACT_MAP = new Map<string, readonly [string, string]>(
  EXACT_TRANSLATIONS.map(([th, lo, en]) => [th, [lo, en]])
);

const PATTERN_RULES: ReadonlyArray<PatternRule> = [
  {
    regex: /^HTTP 429 Too Many Requests: คิวรายการร่างรออนุมัติเต็มแล้ว \(สูงสุด (\d+) รายการ\) กรุณาให้แอดมินตรวจสอบก่อนส่งเพิ่ม$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 429 Too Many Requests: ຄິວລາຍການຮ່າງລໍຖ້າອະນຸມັດເຕັມແລ້ວ (ສູງສຸດ ${m[1]} ລາຍການ) ກະລຸນາໃຫ້ຜູ້ດູແລກວດສອບກ່ອນສົ່ງເພີ່ມ`,
        `HTTP 429 Too Many Requests: Pending draft queue is full (max ${m[1]} drafts). Please wait for review before submitting more`,
        orig
      ),
  },
  {
    regex: /^HTTP 400 Bad Request: ไม่พบสาขา\/คลังสินค้า '(.+)' ในระบบ$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 400 Bad Request: ບໍ່ພົບສາຂາ/ຄັງສິນຄ້າ '${m[1]}' ໃນລະບົບ`,
        `HTTP 400 Bad Request: Outlet '${m[1]}' was not found`,
        orig
      ),
  },
  {
    regex: /^HTTP 403 Forbidden: สิทธิ์การใช้งาน \((.+)\) ไม่ได้รับอนุญาตให้ทำรายการนี้$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 403 Forbidden: ສິດການໃຊ້ງານ (${m[1]}) ບໍ່ໄດ້ຮັບອະນຸຍາດໃຫ້ທຳລາຍການນີ້`,
        `HTTP 403 Forbidden: Role (${m[1]}) is not permitted to perform this action`,
        orig
      ),
  },
  {
    regex: /^HTTP 429 Too Many Requests: กดรหัส PIN ผิดเกิน 5 ครั้ง ระบบล็อกหน้าจอชั่วคราว \(รออีก (\d+) วินาที\)$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 429 Too Many Requests: ປ້ອນລະຫັດ PIN ຜິດເກີນ 5 ຄັ້ງ ລະບົບລັອກຊົ່ວຄາວ (ລໍຖ້າອີກ ${m[1]} ວິນາທີ)`,
        `HTTP 429 Too Many Requests: Too many failed PIN attempts. Terminal temporarily locked (wait ${m[1]}s)`,
        orig
      ),
  },
  {
    regex: /^HTTP 429 Too Many Requests: กดรหัส PIN ผิดครบ 5 ครั้ง ระบบล็อกหน้าจอชั่วคราว (\d+) วินาที$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 429 Too Many Requests: ປ້ອນລະຫັດ PIN ຜິດຄົບ 5 ຄັ້ງ ລະບົບລັອກຊົ່ວຄາວ ${m[1]} ວິນາທີ`,
        `HTTP 429 Too Many Requests: 5 failed PIN attempts reached. Terminal locked for ${m[1]}s`,
        orig
      ),
  },
  {
    regex: /^HTTP 403 Forbidden: ห้ามลบหรือลดรายการในบิลพักขณะชำระเงิน ต้องขออนุมัติ PIN ผู้จัดการก่อน \((.+)\)$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 403 Forbidden: ຫ້າມລຶບ ຫຼື ຫຼຸດລາຍການໃນບິນພັກຂະນະຊຳລະເງິນ ຕ້ອງຂໍອະນຸມັດ PIN ຜູ້ຈັດການກ່ອນ (${m[1]})`,
        `HTTP 403 Forbidden: Cannot remove or reduce locked held-bill items during checkout without MANAGER PIN override (${m[1]})`,
        orig
      ),
  },
  {
    regex: /^HTTP 403 Forbidden: ห้ามลบหรือลดรายการในบิลพักโดยไม่มีรหัสอนุมัติ PIN ผู้จัดการ \((.+)\)$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 403 Forbidden: ຫ້າມລຶບ ຫຼື ຫຼຸດລາຍການໃນບິນພັກໂດຍບໍ່ມີລະຫັດອະນຸມັດ PIN ຜູ້ຈັດການ (${m[1]})`,
        `HTTP 403 Forbidden: Cannot reduce or delete locked held-bill items without MANAGER PIN override (${m[1]})`,
        orig
      ),
  },
  {
    regex: /^HTTP 409 บิลพัก "(.+)" กำลังถูกเรียกคิดเงินอยู่โดย (.+)$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 409 ບິນພັກ "${m[1]}" ກຳລັງຖືກເອີ້ນຄິດເງິນຢູ່ໂດຍ ${m[2]}`,
        `HTTP 409 Held bill "${m[1]}" is currently claimed by ${m[2]}`,
        orig
      ),
  },
  {
    regex: /^HTTP 409 บิลพัก "(.+)" ถูกเรียกใช้งานโดยเครื่องอื่นแล้ว$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 409 ບິນພັກ "${m[1]}" ຖືກເອີ້ນໃຊ້ງານໂດຍເຄື່ອງອື່ນແລ້ວ`,
        `HTTP 409 Held bill "${m[1]}" is already claimed by another terminal`,
        orig
      ),
  },
  {
    regex: /^ไม่พบสินค้าที่ต้องการลบ \((.+)\)$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `ບໍ່ພົບສິນຄ້າທີ່ຕ້ອງການລຶບ (${m[1]})`,
        `Product to delete was not found (${m[1]})`,
        orig
      ),
  },
  {
    regex: /^ไม่สามารถลบหมวดหมู่นี้ได้ เนื่องจากยังมีสินค้าใช้งานอยู่ (\d+) รายการ กรุณาย้ายหรือลบสินค้าก่อน$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `ບໍ່ສາມາດລຶບໝວດໝູ່ນີ້ໄດ້ ເນື່ອງຈາກຍັງມີສິນຄ້າໃຊ້ງານຢູ່ ${m[1]} ລາຍການ ກະລຸນາຍ້າຍ ຫຼື ລຶບສິນຄ້າກ່ອນ`,
        `Cannot delete this category because ${m[1]} item(s) still reference it. Reassign or remove them first`,
        orig
      ),
  },
  {
    regex: /^ไม่สามารถเขียนไฟล์ลงโฟลเดอร์ "(.+)" ได้ \((.+)\)$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `ບໍ່ສາມາດຂຽນໄຟລ໌ລົງໂຟນເດີ "${m[1]}" ໄດ້ (${m[2]})`,
        `Unable to write files into folder "${m[1]}" (${m[2]})`,
        orig
      ),
  },
  {
    regex: /^ไม่พบหรือเขียนข้อมูลลงไดรฟ์สำรองภายนอก \((.+)\) ไม่ได้ — ระบบสำรองข้อมูลลงโฟลเดอร์สำรองในเครื่องชั่วคราวแล้ว กรุณาตรวจสอบแฟลชไดรฟ์ USB$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `ບໍ່ພົບ ຫຼື ຂຽນຂໍ້ມູນລົງໄດຣຟສຳຮອງພາຍນອກ (${m[1]}) ບໍ່ໄດ້ — ລະບົບໄດ້ສຳຮອງຂໍ້ມູນລົງໂຟນເດີໃນເຄື່ອງຊົ່ວຄາວແລ້ວ ກະລຸນາກວດສອບ USB`,
        `External backup drive (${m[1]}) is unavailable or not writable — backup saved to local fallback folder instead. Please check the USB drive`,
        orig
      ),
  },
  {
    regex: /^โหมด "(.+)" พิมพ์ผ่านหน้าต่างเบราว์เซอร์โดยตรง ไม่ต้องส่งคำสั่ง RAW มายังเซิร์ฟเวอร์$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `ໂໝດ "${m[1]}" ພິມຜ່ານໜ້າຕ່າງບຣາວເຊີໂດຍຕົງ ບໍ່ຈຳເປັນຕ້ອງສົ່ງຄຳສັ່ງ RAW ຫາເຊີບເວີ`,
        `Mode "${m[1]}" prints directly via the browser dialog without sending RAW commands to the server`,
        orig
      ),
  },
  {
    regex: /^HTTP 400 เมนูที่เลือกไม่พร้อมจำหน่าย \((.+)\)$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 400 ເມນູທີ່ເລືອກບໍ່ພ້ອມຈຳໜ່າຍ (${m[1]})`,
        `HTTP 400 Selected menu item is currently unavailable (${m[1]})`,
        orig
      ),
  },
  {
    regex: /^HTTP 400 ไม่พบตัวเลือกเสริมที่เลือก \((.+)\)$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 400 ບໍ່ພົບຕົວເລືອກເສີມທີ່ເລືອກ (${m[1]})`,
        `HTTP 400 Selected modifier was not found (${m[1]})`,
        orig
      ),
  },
  {
    regex: /^HTTP 400 ตัวเลือกเสริม "(.+)" ไม่ได้ผูกไว้กับเมนูนี้$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 400 ຕົວເລືອກເສີມ "${m[1]}" ບໍ່ໄດ້ຜູກໄວ້ກັບເມນູນີ້`,
        `HTTP 400 Modifier "${m[1]}" is not linked to this menu item`,
        orig
      ),
  },
  {
    regex: /^HTTP 400 กลุ่มตัวเลือก "(.+)" เลือกได้เพียง 1 รายการ$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 400 ກຸ່ມຕົວເລືອກ "${m[1]}" ເລືອກໄດ້ພຽງ 1 ລາຍການ`,
        `HTTP 400 Modifier group "${m[1]}" allows only 1 selection`,
        orig
      ),
  },
  {
    regex: /^HTTP 400 กลุ่มตัวเลือก "(.+)" เลือกได้ไม่เกิน (\d+) รายการ$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 400 ກຸ່ມຕົວເລືອກ "${m[1]}" ເລືອກໄດ້ບໍ່ເກີນ ${m[2]} ລາຍການ`,
        `HTTP 400 Modifier group "${m[1]}" allows at most ${m[2]} selections`,
        orig
      ),
  },
  {
    regex: /^HTTP 400 กรุณาเลือก "(.+)" อย่างน้อย (\d+) รายการ$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 400 ກະລຸນາເລືອກ "${m[1]}" ຢ່າງໜ້ອຍ ${m[2]} ລາຍການ`,
        `HTTP 400 Please select at least ${m[2]} option(s) for "${m[1]}"`,
        orig
      ),
  },
  {
    regex: /^HTTP 400 ไม่พบหมายเลขโต๊ะ "(.+)" ในรายการโต๊ะของร้าน$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 400 ບໍ່ພົບເລກໂຕະ "${m[1]}" ໃນລາຍການໂຕະຂອງຮ້ານ`,
        `HTTP 400 Table "${m[1]}" was not found in the store table list`,
        orig
      ),
  },
  {
    regex: /^HTTP 400 สั่งได้สูงสุด (\d+) ที่ต่อเมนูในหนึ่งครั้ง$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 400 ສັ່ງໄດ້ສູງສຸດ ${m[1]} ທີ່ຕໍ່ເມນູໃນໜຶ່ງຄັ້ງ`,
        `HTTP 400 Maximum ${m[1]} units per item allowed per order`,
        orig
      ),
  },
  {
    regex: /^HTTP 409 สินค้าหรือวัตถุดิบ "(.+)" คงเหลือไม่เพียงพอสำหรับการรับออเดอร์นี้$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 409 ສິນຄ້າ ຫຼື ວັດຖຸດິບ "${m[1]}" ຄົງເຫຼືອບໍ່ພຽງພໍສຳລັບການຮັບອໍເດີນີ້`,
        `HTTP 409 Insufficient stock of "${m[1]}" to accept this order`,
        orig
      ),
  },
  {
    regex: /^HTTP 409 สินค้าหรือวัตถุดิบ "(.+)" คงเหลือไม่เพียงพอ$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 409 ສິນຄ້າ ຫຼື ວັດຖຸດິບ "${m[1]}" ຄົງເຫຼືອບໍ່ພຽງພໍ`,
        `HTTP 409 Insufficient stock for "${m[1]}"`,
        orig
      ),
  },
  {
    regex: /^HTTP 409 ออเดอร์ (.+) ถูกดำเนินการไปแล้ว \(สถานะ: (.+)\)$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 409 ອໍເດີ ${m[1]} ຖືກດຳເນີນການໄປແລ້ວ (ສະຖານະ: ${m[2]})`,
        `HTTP 409 Order ${m[1]} has already been processed (status: ${m[2]})`,
        orig
      ),
  },
  {
    regex: /^รหัสธนาคาร ([A-Za-z0-9_]+)$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `ລະຫັດທະນາຄານ ${m[1]}`,
        `Bank Code ${m[1]}`,
        orig
      ),
  },
  {
    regex: /^HTTP 409 Variant (.+) is inactive or deleted$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 409 ສິນຄ້າ (${m[1]}) ຖືກພັກຂາຍ ຫຼື ຖືກລຶບແລ້ວ`,
        orig,
        orig
      ),
  },
  {
    regex: /^HTTP 400 Bad Request: Cloud API URL ไม่ถูกต้องหรือต้องใช้ HTTPS \((.+)\)$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 400 Bad Request: URL ຂອງ Cloud API ບໍ່ຖືກຕ້ອງ ຫຼື ຕ້ອງໃຊ້ HTTPS (${m[1]})`,
        `HTTP 400 Bad Request: Invalid Cloud API URL or HTTPS required (${m[1]})`,
        orig
      ),
  },
  {
    regex: /^HTTP 502 Bad Gateway: ไม่สามารถสร้างรหัสจับคู่ Cloud ได้ \((.+)\)$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 502 Bad Gateway: ບໍ່ສາມາດສ້າງລະຫັດຈັບຄູ່ Cloud ໄດ້ (${m[1]})`,
        `HTTP 502 Bad Gateway: Failed to create Cloud pairing session (${m[1]})`,
        orig
      ),
  },
  {
    regex: /^HTTP 502 Bad Gateway: ไม่สามารถโหลด Release Feed ได้ \((.+)\)$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 502 Bad Gateway: ບໍ່ສາມາດໂຫຼດ Release Feed ໄດ້ (${m[1]})`,
        `HTTP 502 Bad Gateway: Failed to fetch Release Feed (${m[1]})`,
        orig
      ),
  },
  {
    regex: /^HTTP 502 Bad Gateway: ดาวน์โหลดไฟล์ติดตั้งล้มเหลว \((.+)\)$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 502 Bad Gateway: ດາວໂຫຼດໄຟລ໌ຕິດຕັ້ງລົ້ມເຫຼວ (${m[1]})`,
        `HTTP 502 Bad Gateway: Failed to download installer package (${m[1]})`,
        orig
      ),
  },
  {
    regex: /^HTTP 422 Unprocessable Entity: ไม่สามารถอัปเดตได้ \((.+)\)$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 422 Unprocessable Entity: ບໍ່ສາມາດອັບເດດໄດ້ (${m[1]})`,
        `HTTP 422 Unprocessable Entity: Cannot apply update (${m[1]})`,
        orig
      ),
  },
  {
    regex: /^HTTP 409 Conflict: เวอร์ชันเป้าหมายไม่ตรงกัน \((.+)\)$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 409 Conflict: ເວີຊັນປາຍທາງບໍ່ຕົງກັນ (${m[1]})`,
        `HTTP 409 Conflict: Target version mismatch (${m[1]})`,
        orig
      ),
  },
  {
    regex: /^HTTP 403 Forbidden: ไม่อนุญาตให้สลับเรทราคา '(.+)' ให้ลูกค้าที่ไม่มีสิทธิ์เรทดังกล่าวโดยไม่มีรหัสอนุมัติ PIN ผู้จัดการ$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 403 Forbidden: ບໍ່ອະນຸຍາດໃຫ້ປັບເຣດລາຄາ '${m[1]}' ໃຫ້ລູກຄ້າທີ່ບໍ່ມີສິດໂດຍບໍ່ມີລະຫັດອະນຸມັດ PIN ຜູ້ຈັດການ`,
        `HTTP 403 Forbidden: Cannot elevate price tier to '${m[1]}' without Manager PIN override`,
        orig
      ),
  },
  {
    regex: /^HTTP 403 Forbidden: ไม่อนุญาตให้ลดราคาสินค้า '(.+)' ต่ำกว่าเรทราคาในระบบ \(เรท=(\d+), ส่งมา=(\d+)\)$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 403 Forbidden: ບໍ່ອະນຸຍາດໃຫ້ຫຼຸດລາຄາສິນຄ້າ '${m[1]}' ຕ່ຳກວ່າເຣດລາຄາໃນລະບົບ (ເຣດ=${m[2]}, ສົ່ງມາ=${m[3]})`,
        `HTTP 403 Forbidden: Selling price for '${m[1]}' cannot be below authoritative tier price (tier=${m[2]}, sent=${m[3]})`,
        orig
      ),
  },
  {
    regex: /^HTTP 403 Forbidden: (?:ส่วนลดท้ายบิลทำให้)?ราคาขาย(?:สุทธิ)?ของ '(.+)' ต่ำกว่าต้นทุนขั้นต่ำ \(MAC Floor Price Guard\) ต้องขอรหัส PIN ผู้จัดการอนุมัติ$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 403 Forbidden: ລາຄາຂາຍສຸດທິຂອງ '${m[1]}' ຕ່ຳກວ່າຕົ້ນທຶນຂັ້ນຕ່ຳ (MAC Floor Price Guard) — ຕ້ອງຂໍ PIN ຜູ້ຈັດການ`,
        `HTTP 403 Forbidden: Net selling price for '${m[1]}' is below minimum MAC floor price — Manager PIN override required`,
        orig
      ),
  },
  {
    regex: /^HTTP 400 กรุณาระบุ Serial Number หรือหมายเลข Lot สำหรับสินค้า '(.+)'$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 400 ກະລຸນາລະບຸ Serial Number ຫຼື ໝາຍເລກ Lot ສຳລັບສິນຄ້າ '${m[1]}'`,
        `HTTP 400 Serial Number or Lot tag is required for '${m[1]}'`,
        orig
      ),
  },
  {
    regex: /^HTTP 400 โหมดมัดจำ \(DEPOSIT\) ต้องรับเงินมัดจำมากกว่า 0/,
    render: (_m, loc, orig) =>
      pickErr(
        loc,
        'HTTP 400 ໂໝດມັດຈຳ (DEPOSIT) ຕ້ອງຮັບເງິນມັດຈຳຫຼາຍກວ່າ 0 (ຫາກຕ້ອງການຍອດຊຳລະມື້ນີ້ 0 ໃຫ້ໃຊ້ໂໝດ CREDIT_AR)',
        'HTTP 400 DEPOSIT mode requires an immediate deposit > 0 (use CREDIT_AR on a credit-enabled customer for 0 today)',
        orig
      ),
  },
  {
    regex: /^HTTP 400 กรุณาระบุเลขที่หนังสือรับรองหัก ณ ที่จ่าย/,
    render: (_m, loc, orig) =>
      pickErr(
        loc,
        'HTTP 400 ກະລຸນາລະບຸເລກທີໃບຢັ້ງຢືນຫັກພາສີ ນະ ທີ່ຈ່າຍ (whtCertificateRef) ເມື່ອມີການຫັກພາສີ',
        'HTTP 400 Withholding tax certificate reference (whtCertificateRef) is required when WHT > 0',
        orig
      ),
  },
  {
    regex: /^HTTP 400 ภาษีหัก ณ ที่จ่าย \((\d+)\) เกินเพดานกฎหมาย 5% ของฐานก่อน VAT \((\d+)\)$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 400 ພາສີຫັກ ນະ ທີ່ຈ່າຍ (${m[1]}) ເກີນເພດານກົດໝາຍ 5% ຂອງຖານກ່ອນ VAT (${m[2]})`,
        `HTTP 400 Withholding tax (${m[1]}) exceeds legal 5% cap of pre-VAT tax base (${m[2]})`,
        orig
      ),
  },
  {
    regex: /^HTTP 403 Forbidden: ภาษีหัก ณ ที่จ่ายเกิน 3% ของฐานก่อน VAT ต้องได้รับการอนุมัติจากผู้จัดการ \(Manager PIN\)$/,
    render: (_m, loc, orig) =>
      pickErr(
        loc,
        'HTTP 403 Forbidden: ພາສີຫັກ ນະ ທີ່ຈ່າຍເກີນ 3% ຂອງຖານກ່ອນ VAT ຕ້ອງໄດ້ຮັບການອະນຸມັດຈາກຜູ້ຈັດການ (Manager PIN)',
        'HTTP 403 Forbidden: Withholding tax exceeding 3% of pre-VAT base requires Manager PIN override',
        orig
      ),
  },
  {
    regex: /^HTTP 403 Forbidden: การตัดยอดลูกหนี้โดยไม่รับเงินสดหรือเงินโอนต้องได้รับการอนุมัติจากผู้จัดการ \(Manager PIN\)$/,
    render: (_m, loc, orig) =>
      pickErr(
        loc,
        'HTTP 403 Forbidden: ການຕັດຍອດລູກໜີ້ໂດຍບໍ່ຮັບເງິນສົດ ຫຼື ເງິນໂອນ ຕ້ອງໄດ້ຮັບການອະນຸມັດຈາກຜູ້ຈັດການ (Manager PIN)',
        'HTTP 403 Forbidden: Settling AR invoices with zero cash/bank legs requires Manager PIN override',
        orig
      ),
  },
  {
    regex: /^HTTP 403 Forbidden: ส่วนลดปิดยอดลูกหนี้ \(settlementDiscountSatang\) ต้องได้รับการอนุมัติจากผู้จัดการ \(Manager PIN\)$/,
    render: (_m, loc, orig) =>
      pickErr(
        loc,
        'HTTP 403 Forbidden: ສ່ວນຫຼຸດປິດຍອດລູກໜີ້ຕ້ອງໄດ້ຮັບການອະນຸມັດຈາກຜູ້ຈັດການ (Manager PIN)',
        'HTTP 403 Forbidden: AR settlement discount requires Manager PIN override',
        orig
      ),
  },
  {
    regex: /^HTTP 403 Forbidden: สิทธิ์ CASHIER ต้องขอรหัสอนุมัติ PIN ผู้จัดการเมื่อ(.+)$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 403 Forbidden: ສິດ CASHIER ຕ້ອງຂໍລະຫັດອະນຸມັດ PIN ຜູ້ຈັດການ (${m[1]})`,
        `HTTP 403 Forbidden: CASHIER requires Manager PIN override for customer credit/tier changes`,
        orig
      ),
  },
  {
    regex: /^HTTP 403 Forbidden: แคชเชียร์ไม่สามารถปรับระดับราคาใบเสนอราคาเป็น (.+) สูงกว่าสิทธิ์ลูกค้า \((.+)\) โดยไม่มี PIN ผู้จัดการ$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 403 Forbidden: ແຄັດເຊຍບໍ່ສາມາດປັບລະດັບລາຄາໃບສະເໜີລາຄາເປັນ ${m[1]} ສູງກວ່າສິດລູກຄ້າ (${m[2]}) ໂດຍບໍ່ມີ PIN ຜູ້ຈັດການ`,
        `HTTP 403 Forbidden: CASHIER cannot elevate quotation price tier to ${m[1]} above customer tier (${m[2]}) without Manager PIN`,
        orig
      ),
  },
  {
    regex: /^HTTP 403 Forbidden: แคชเชียร์ไม่สามารถลดราคาต่อหน่วยใบเสนอราคาต่ำกว่าราคาตั้งขาย \((\d+)\) โดยไม่มี PIN ผู้จัดการ$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 403 Forbidden: ແຄັດເຊຍບໍ່ສາມາດຫຼຸດລາຄາຕໍ່ໜ່ວຍໃບສະເໜີລາຄາຕ່ຳກວ່າລາຄາຕັ້ງຂາຍ (${m[1]}) ໂດຍບໍ່ມີ PIN ຜູ້ຈັດການ`,
        `HTTP 403 Forbidden: CASHIER cannot discount quotation unit price below authoritative price (${m[1]}) without Manager PIN`,
        orig
      ),
  },
  {
    regex: /^HTTP 403 Forbidden: ส่วนลดท้ายใบเสนอราคาเกิน 10% ต้องได้รับการอนุมัติจากผู้จัดการ \(Manager PIN\)$/,
    render: (_m, loc, orig) =>
      pickErr(
        loc,
        'HTTP 403 Forbidden: ສ່ວນຫຼຸດທ້າຍໃບສະເໜີລາຄາເກີນ 10% ຕ້ອງໄດ້ຮັບການອະນຸມັດຈາກຜູ້ຈັດການ (Manager PIN)',
        'HTTP 403 Forbidden: Quotation discount exceeding 10% requires Manager PIN override',
        orig
      ),
  },
  {
    regex: /^HTTP 403 Forbidden: เฉพาะผู้จัดการหรือเจ้าของร้านเท่านั้นที่สามารถยกเลิกใบส่งของได้$/,
    render: (_m, loc, orig) =>
      pickErr(
        loc,
        'HTTP 403 Forbidden: ສະເພາະຜູ້ຈັດການ ຫຼື ເຈົ້າຂອງຮ້ານເທົ່ານັ້ນທີ່ສາມາດຍົກເລີກໃບສົ່ງຂອງໄດ້',
        'HTTP 403 Forbidden: Only MANAGER or OWNER can cancel a delivery order',
        orig
      ),
  },
  {
    regex: /^HTTP 403 Forbidden: เฉพาะผู้จัดการหรือเจ้าของร้านเท่านั้นที่สามารถแก้ไขเพดานราคาขั้นต่ำ/,
    render: (_m, loc, orig) =>
      pickErr(
        loc,
        'HTTP 403 Forbidden: ສະເພາະຜູ້ຈັດການ ຫຼື ເຈົ້າຂອງຮ້ານເທົ່ານັ້ນທີ່ສາມາດແກ້ໄຂເພດານລາຄາຂັ້ນຕ່ຳ',
        'HTTP 403 Forbidden: Only MANAGER or OWNER can modify floor price / minimum margin guard settings',
        orig
      ),
  },
  {
    regex: /^HTTP 403 Forbidden: ต้องใช้รหัสอนุมัติของ MANAGER หรือ OWNER เท่านั้นในการ(.+)$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 403 Forbidden: ຕ້ອງໃຊ້ລະຫັດອະນຸມັດຂອງ MANAGER ຫຼື OWNER ເທົ່ານັ້ນ (${m[1]})`,
        `HTTP 403 Forbidden: MANAGER or OWNER PIN override is required for this action`,
        orig
      ),
  },
  {
    regex: /^HTTP 409 Cannot void sales order: (.+)$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 409 ບໍ່ສາມາດຍົກເລີກບິນໄດ້: ${m[1]}`,
        orig,
        orig
      ),
  },
  {
    regex: /^HTTP 409 Delivery quantity \((\d+)\) exceeds remaining undelivered quantity \((\d+)\) for '(.+)'$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 409 ຈຳນວນທີ່ສົ່ງ (${m[1]}) ເກີນຍອດຄົງເຫຼືອຄ້າງສົ່ງ (${m[2]}) ສຳລັບ '${m[3]}'`,
        orig,
        orig
      ),
  },
  {
    regex: /^HTTP 409 Barcode '(.+)' is already assigned to UOM pack '(.+)' on SKU (.+)$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 409 ບາໂຄ້ດ '${m[1]}' ຖືກໃຊ້ກັບແພັກ '${m[2]}' ຂອງ SKU ${m[3]} ແລ້ວ`,
        orig,
        orig
      ),
  },
  {
    regex: /^HTTP 404 Not Found: ไม่พบอุปกรณ์ (.+)$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 404 Not Found: ບໍ່ພົບອຸປະກອນ ${m[1]}`,
        `HTTP 404 Not Found: Staff device ${m[1]} was not found`,
        orig
      ),
  },
  {
    regex: /^HTTP 404 Not Found: ไม่พบรายการร่าง (.+)$/,
    render: (m, loc, orig) =>
      pickErr(
        loc,
        `HTTP 404 Not Found: ບໍ່ພົບລາຍການຮ່າງ ${m[1]}`,
        `HTTP 404 Not Found: Product draft ${m[1]} was not found`,
        orig
      ),
  },
];

export function localizeServerMessage(rawMessage: string, locale: LocaleCode): string {
  if (locale === 'th' || !rawMessage) {
    return rawMessage;
  }
  const exact = EXACT_MAP.get(rawMessage);
  if (exact) {
    return locale === 'lo' ? exact[0] : exact[1];
  }
  for (const rule of PATTERN_RULES) {
    const match = rule.regex.exec(rawMessage);
    if (match) {
      return rule.render(match, locale, rawMessage);
    }
  }
  // Substring fallback inside custom error messages
  return rawMessage
    .replace('กรุณาตรวจสอบว่าเสียบแฟลชไดรฟ์ USB แล้ว', locale === 'lo' ? 'ກະລຸນາກວດສອບວ່າສຽບແຟລຊໄດຣຟ USB ແລ້ວ' : 'Please check that the USB drive is connected')
    .replace('เครื่องอื่น', locale === 'lo' ? 'ເຄື່ອງອື່ນ' : 'another terminal');
}
