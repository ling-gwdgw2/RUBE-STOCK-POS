//! Anchored HTTP Error Status Extraction & 3-Language Server Error Localization (`error_i18n.rs`).

use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use rube_shared_contracts::currency::{normalize_locale_code, LocaleCode};

/// Anchored extractor mirroring `http-error-status.ts`: only matches leading `HTTP <status>` so
/// domain numbers inside text (e.g. "Table 401") are never misclassified.
pub fn extract_http_status_code(message: &str) -> StatusCode {
    let trimmed = message.trim_start();
    if let Some(rest) = trimmed.strip_prefix("HTTP") {
        let rest = rest.trim_start();
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        if digits.len() == 3 {
            let boundary_ok = rest
                .as_bytes()
                .get(3)
                .map(|b| !b.is_ascii_alphanumeric())
                .unwrap_or(true);
            if boundary_ok {
                match digits.as_str() {
                    "400" => return StatusCode::BAD_REQUEST,
                    "401" => return StatusCode::UNAUTHORIZED,
                    "403" => return StatusCode::FORBIDDEN,
                    "404" => return StatusCode::NOT_FOUND,
                    "409" => return StatusCode::CONFLICT,
                    "413" => return StatusCode::PAYLOAD_TOO_LARGE,
                    "415" => return StatusCode::UNSUPPORTED_MEDIA_TYPE,
                    "422" => return StatusCode::UNPROCESSABLE_ENTITY,
                    "423" => return StatusCode::LOCKED,
                    "429" => return StatusCode::TOO_MANY_REQUESTS,
                    "500" => return StatusCode::INTERNAL_SERVER_ERROR,
                    "502" => return StatusCode::BAD_GATEWAY,
                    "503" => return StatusCode::SERVICE_UNAVAILABLE,
                    _ => {}
                }
            }
        }
    }
    StatusCode::BAD_REQUEST
}

pub fn resolve_request_locale(
    headers: &HeaderMap,
    fallback: LocaleCode,
    explicit_hint: Option<&str>,
) -> LocaleCode {
    if let Some(hint) = explicit_hint {
        if !hint.trim().is_empty() {
            return normalize_locale_code(hint, fallback);
        }
    }
    if let Some(val) = headers.get("x-rube-locale").and_then(|v| v.to_str().ok()) {
        if !val.trim().is_empty() {
            return normalize_locale_code(val, fallback);
        }
    }
    fallback
}

/// Core exact translations for auth, RBAC, profile guards, UPS, slip fraud, and updates (`th` | `lo` | `en`).
const EXACT_TRANSLATIONS: &[(&str, &str, &str)] = &[
    (
        "HTTP 401 Unauthorized: รูปแบบ Session Token ไม่ถูกต้อง",
        "HTTP 401 Unauthorized: ຮູບແບບ Session Token ບໍ່ຖືກຕ້ອງ",
        "HTTP 401 Unauthorized: Invalid session token format",
    ),
    (
        "HTTP 401 Unauthorized: ลายเซ็น Session Token ไม่ถูกต้อง",
        "HTTP 401 Unauthorized: ລາຍເຊັນ Session Token ບໍ່ຖືກຕ້ອງ",
        "HTTP 401 Unauthorized: Invalid session token signature",
    ),
    (
        "HTTP 401 Unauthorized: ไม่สามารถอ่าน Session Token ได้",
        "HTTP 401 Unauthorized: ບໍ່ສາມາດອ່ານ Session Token ໄດ້",
        "HTTP 401 Unauthorized: Unable to read session token payload",
    ),
    (
        "HTTP 401 Unauthorized: ข้อมูล Session Token ไม่สมบูรณ์",
        "HTTP 401 Unauthorized: ຂໍ້ມູນ Session Token ບໍ່ຄົບຖ້ວນ",
        "HTTP 401 Unauthorized: Incomplete session token payload",
    ),
    (
        "HTTP 401 Unauthorized: เซสชันหมดอายุแล้ว กรุณากดรหัส PIN ใหม่",
        "HTTP 401 Unauthorized: ເຊສຊັນໝົດອາຍຸແລ້ວ ກະລຸນາປ້ອນລະຫັດ PIN ໃໝ່",
        "HTTP 401 Unauthorized: Session expired. Please sign in again with your PIN",
    ),
    (
        "HTTP 401 Unauthorized: เซสชันถูกออกจากระบบแล้ว",
        "HTTP 401 Unauthorized: ເຊສຊັນໄດ້ອອກຈາກລະບົບແລ້ວ",
        "HTTP 401 Unauthorized: Session has been signed out",
    ),
    (
        "HTTP 401 Unauthorized: ไม่พบบัญชีพนักงานหรือบัญชีถูกระงับการใช้งาน",
        "HTTP 401 Unauthorized: ບໍ່ພົບບັນຊີພະນັກງານ ຫຼື ບັນຊີຖືກລະງັບ",
        "HTTP 401 Unauthorized: Staff account not found or deactivated",
    ),
    (
        "HTTP 401 Unauthorized: ต้องส่ง Bearer Token ในส่วนหัว Authorization",
        "HTTP 401 Unauthorized: ຕ້ອງສົ່ງ Bearer Token ໃນສ່ວນຫົວ Authorization",
        "HTTP 401 Unauthorized: Missing Bearer token in Authorization header",
    ),
    (
        "HTTP 401 Unauthorized: กรุณายืนยันรหัส PIN พนักงานก่อนทำรายการ",
        "HTTP 401 Unauthorized: ກະລຸນາຢືນຢັນລະຫັດ PIN ພະນັກງານກ່ອນທຳລາຍການ",
        "HTTP 401 Unauthorized: Staff PIN authentication required",
    ),
    (
        "HTTP 401 Unauthorized: รหัส PIN พนักงานไม่ถูกต้อง",
        "HTTP 401 Unauthorized: ລະຫັດ PIN ພະນັກງານບໍ່ຖືກຕ້ອງ",
        "HTTP 401 Unauthorized: Invalid staff PIN",
    ),
    (
        "HTTP 403 Forbidden: รหัส PIN ผู้อนุมัติไม่ถูกต้อง",
        "HTTP 403 Forbidden: ລະຫັດ PIN ຜູ້ອະນຸມັດບໍ່ຖືກຕ້ອງ",
        "HTTP 403 Forbidden: Invalid manager approval PIN",
    ),
    (
        "HTTP 400 Bad Request: การขอรหัสอนุมัติผู้จัดการ (OVERRIDE) ต้องระบุ overrideScope ที่ชัดเจนและห้ามใช้ ANY",
        "HTTP 400 Bad Request: ການຂໍລະຫັດອະນຸມັດຜູ້ຈັດການ (OVERRIDE) ຕ້ອງລະບຸ overrideScope ທີ່ຊັດເຈນ ແລະ ຫ້າມໃຊ້ ANY",
        "HTTP 400 Bad Request: Manager OVERRIDE token requests must specify an explicit overrideScope (ANY is prohibited)",
    ),
    (
        "HTTP 403 Forbidden: ต้องกรอกรหัส PIN ของเจ้าของร้าน (OWNER) เพื่อยืนยันการติดตั้งอัปเดต",
        "HTTP 403 Forbidden: ຕ້ອງປ້ອນລະຫັດ PIN ຂອງເຈົ້າຂອງຮ້ານ (OWNER) ເພື່ອຢືນຢັນການຕິດຕັ້ງອັບເດດ",
        "HTTP 403 Forbidden: Owner PIN is required to confirm software update installation",
    ),
    (
        "HTTP 403 Forbidden: ต้องใช้รหัส PIN ของเจ้าของร้าน (OWNER) เท่านั้นในการติดตั้งอัปเดตโปรแกรม",
        "HTTP 403 Forbidden: ຕ້ອງໃຊ້ລະຫັດ PIN ຂອງເຈົ້າຂອງຮ້ານ (OWNER) ເທົ່ານັ້ນໃນການຕິດຕັ້ງອັບເດດໂປຣແກຣມ",
        "HTTP 403 Forbidden: Only an OWNER PIN can authorize software update installation",
    ),
    (
        "HTTP 409 Conflict: กรุณาชำระเงินหรือพักบิลที่ค้างในตะกร้าก่อนเริ่มอัปเดตโปรแกรม",
        "HTTP 409 Conflict: ກະລຸນາຊຳລະເງິນ ຫຼື ພັກບິນທີ່ຄ້າງໃນກະຕ່າກ່ອນເລີ່ມອັບເດດໂປຣແກຣມ",
        "HTTP 409 Conflict: Please settle or hold active cart items before starting the software update",
    ),
    (
        "HTTP 400 กรุณาระบุเหตุผลการลดหรือยกเลิกรายการในบิลพัก",
        "HTTP 400 ກະລຸນາລະບຸເຫດຜົນການຫຼຸດ ຫຼື ຍົກເລີກລາຍການໃນບິນພັກ",
        "HTTP 400 Please provide a reason for reducing or voiding the held bill item",
    ),
    (
        "HTTP 400 กรุณาระบุเหตุผลการยกเลิกบิลพัก",
        "HTTP 400 ກະລຸນາລະບຸເຫດຜົນການຍົກເລີກບິນພັກ",
        "HTTP 400 Please provide a reason for voiding the held bill",
    ),
    (
        "HTTP 400 ตะกร้าสินค้าว่างเปล่า",
        "HTTP 400 ກະຕ່າສິນຄ້າວ່າງເປົ່າ",
        "HTTP 400 Cart is empty",
    ),
    (
        "HTTP 503 ระบบสั่งอาหารผ่าน QR ปิดรับออเดอร์ชั่วคราว",
        "HTTP 503 ລະບົບສັ່ງອາຫານຜ່ານ QR ປິດຮັບອໍເດີຊົ່ວຄາວ",
        "HTTP 503 QR table ordering is currently paused",
    ),
    (
        "HTTP 403 Forbidden: สิทธิ์ CASHIER ต้องขอรหัสอนุมัติ PIN ผู้จัดการเมื่อเปิดวงเงินเครดิตหรือตั้งเรทราคาช่าง/ขายส่ง",
        "HTTP 403 Forbidden: ສິດ CASHIER ຕ້ອງຂໍລະຫັດອະນຸມັດ PIN ຜູ້ຈັດການເມື່ອເປີດວົງເງິນເຄຣດິດ ຫຼື ຕັ້ງເຣດລາຄາຊ່າງ/ຂາຍສົ່ງ",
        "HTTP 403 Forbidden: CASHIER role requires Manager PIN override to enable credit limits or assign Contractor/Wholesale price tiers",
    ),
    (
        "HTTP 403 Forbidden: ต้องใช้รหัสอนุมัติของ MANAGER หรือ OWNER เท่านั้นในการยกเลิกใบรับชำระหนี้ AR",
        "HTTP 403 Forbidden: ຕ້ອງໃຊ້ລະຫັດອະນຸມັດຂອງ MANAGER ຫຼື OWNER ເທົ່ານັ້ນໃນການຍົກເລີກໃບຮັບຊຳລະໜີ້ AR",
        "HTTP 403 Forbidden: Only MANAGER or OWNER authorization may reverse an AR payment receipt",
    ),
    (
        "HTTP 403 Forbidden: ต้องใช้รหัสอนุมัติของ MANAGER หรือ OWNER เท่านั้นในการออกใบลดหนี้รับคืนวัสดุ (CN)",
        "HTTP 403 Forbidden: ຕ້ອງໃຊ້ລະຫັດອະນຸມັດຂອງ MANAGER ຫຼື OWNER ເທົ່ານັ້ນໃນການອອກໃບຫຼຸດໜີ້ຮັບຄືນວັດສະດຸ (CN)",
        "HTTP 403 Forbidden: Only MANAGER or OWNER authorization may issue a partial return Credit Note (CN)",
    ),
    (
        "HTTP 403 Forbidden: ต้องใช้รหัสอนุมัติของ MANAGER หรือ OWNER เท่านั้นในการยกเลิกใบลดหนี้ (CN)",
        "HTTP 403 Forbidden: ຕ້ອງໃຊ້ລະຫັດອະນຸມັດຂອງ MANAGER ຫຼື OWNER ເທົ່ານັ້ນໃນການຍົກເລີກໃບຫຼຸດໜີ້ (CN)",
        "HTTP 403 Forbidden: Only MANAGER or OWNER authorization may reverse a Credit Note (CN)",
    ),
    (
        "HTTP 403 Forbidden: ต้องใช้รหัสอนุมัติของ MANAGER หรือ OWNER เท่านั้น",
        "HTTP 403 Forbidden: ຕ້ອງໃຊ້ລະຫັດອະນຸມັດຂອງ MANAGER ຫຼື OWNER ເທົ່ານັ້ນ",
        "HTTP 403 Forbidden: MANAGER or OWNER approval PIN is required",
    ),
    (
        "HTTP 403 Forbidden: รหัสอนุมัติผู้จัดการ (Override Token) ไม่ถูกต้องหรือหมดอายุ กรุณากด PIN ผู้จัดการใหม่",
        "HTTP 403 Forbidden: ລະຫັດອະນຸມັດຜູ້ຈັດການ (Override Token) ບໍ່ຖືກຕ້ອງ ຫຼື ໝົດອາຍຸ ກະລຸນາປ້ອນ PIN ຜູ້ຈັດການໃໝ່",
        "HTTP 403 Forbidden: Manager override token is invalid or expired. Please enter Manager PIN again",
    ),
    (
        "HTTP 403 Forbidden: เฉพาะ OWNER เท่านั้นที่สามารถสร้างบัญชี OWNER ได้",
        "HTTP 403 Forbidden: ສະເພາະ OWNER ເທົ່ານັ້ນທີ່ສາມາດສ້າງບັນຊີ OWNER ໄດ້",
        "HTTP 403 Forbidden: Only OWNER can create an OWNER account",
    ),
    (
        "HTTP 403 Forbidden: เฉพาะ OWNER เท่านั้นที่สามารถแก้ไขบัญชี OWNER ได้",
        "HTTP 403 Forbidden: ສະເພາະ OWNER ເທົ່ານັ້ນທີ່ສາມາດແກ້ໄຂບັນຊີ OWNER ໄດ້",
        "HTTP 403 Forbidden: Only OWNER can modify an OWNER account",
    ),
    (
        "HTTP 403 Forbidden: สิทธิ์ CASHIER ต้องให้ MANAGER หรือ OWNER กดรหัส PIN อนุมัติลบ/ลดรายการในบิลพัก",
        "HTTP 403 Forbidden: ສິດ CASHIER ຕ້ອງໃຫ້ MANAGER ຫຼື OWNER ປ້ອນລະຫັດ PIN ອະນຸມັດລຶບ/ຫຼຸດລາຍການໃນບິນພັກ",
        "HTTP 403 Forbidden: CASHIER must obtain MANAGER or OWNER PIN override to reduce or remove held bill items",
    ),
    (
        "HTTP 403 Forbidden: สิทธิ์ CASHIER ต้องให้ MANAGER หรือ OWNER กดรหัส PIN อนุมัติยกเลิกบิลพัก",
        "HTTP 403 Forbidden: ສິດ CASHIER ຕ້ອງໃຫ້ MANAGER ຫຼື OWNER ປ້ອນລະຫັດ PIN ອະນຸມັດຍົກເລີກບິນພັກ",
        "HTTP 403 Forbidden: CASHIER must obtain MANAGER or OWNER PIN override to void a held bill",
    ),
    (
        "HTTP 403 Forbidden: สิทธิ์ CASHIER ต้องให้ MANAGER หรือ OWNER กดรหัส PIN อนุมัติยกเลิกบิล",
        "HTTP 403 Forbidden: ສິດ CASHIER ຕ້ອງໃຫ້ MANAGER ຫຼື OWNER ປ້ອນລະຫັດ PIN ອະນຸມັດຍົກເລີກບິນ",
        "HTTP 403 Forbidden: CASHIER must obtain MANAGER or OWNER PIN override to void a bill",
    ),
    (
        "HTTP 403 Forbidden: ระบบสั่งอาหารจากโต๊ะ (Guest QR) ใช้ได้เฉพาะโหมดคาเฟ่/ร้านอาหาร หรือโหมดผสมเท่านั้น",
        "HTTP 403 Forbidden: ລະບົບສັ່ງອາຫານຈາກໂຕະ (Guest QR) ໃຊ້ໄດ້ສະເພາະໂໝດຄາເຟ່/ຮ້ານອາຫານ ຫຼື ໂໝດປະສົມເທົ່ານັ້ນ",
        "HTTP 403 Forbidden: Guest QR table ordering is only available in Hospitality or Hybrid store mode",
    ),
    (
        "HTTP 403 Forbidden: ฟีเจอร์วัสดุก่อสร้างใช้ได้เฉพาะเมื่อเปิดโหมดร้านวัสดุก่อสร้าง (CONSTRUCTION) เท่านั้น",
        "HTTP 403 Forbidden: ຟີເຈີວັດສະດຸກໍ່ສ້າງໃຊ້ໄດ້ສະເພາະເມື່ອເປີດໂໝດຮ້ານວັດສະດຸກໍ່ສ້າງ (CONSTRUCTION) ເທົ່ານັ້ນ",
        "HTTP 403 Forbidden: Construction materials features are only available in Construction store mode",
    ),
    (
        "HTTP 403 Forbidden: ระบบจอครัว/จอลานจัดวัสดุไม่ได้เปิดใช้งานในโหมดร้านค้าปัจจุบัน",
        "HTTP 403 Forbidden: ລະບົບຈໍຄົວ/ຈໍລານຈັດວັດສະດຸບໍ່ໄດ້ເປີດໃຊ້ງານໃນໂໝດຮ້ານຄ້າປັດຈຸບັນ",
        "HTTP 403 Forbidden: Kitchen/Yard display system is not enabled for the current store mode",
    ),
    (
        "HTTP 403 Forbidden: ระบบตัวเลือกเสริม (Modifiers) ใช้ได้เฉพาะโหมดคาเฟ่/ร้านอาหาร หรือโหมดผสมเท่านั้น",
        "HTTP 403 Forbidden: ລະບົບຕົວເລືອກເສີມ (Modifiers) ໃຊ້ໄດ້ສະເພາະໂໝດຄາເຟ່/ຮ້ານອາຫານ ຫຼື ໂໝດປະສົມເທົ່ານັ້ນ",
        "HTTP 403 Forbidden: Modifiers are only available in Hospitality or Hybrid store mode",
    ),
    (
        "HTTP 403 Forbidden: ระบบผลิตเตรียมขายล่วงหน้า (Prep Batch) ใช้ได้เฉพาะโหมดคาเฟ่/ร้านอาหาร หรือโหมดผสมเท่านั้น",
        "HTTP 403 Forbidden: ລະບົບຜະລິດກະກຽມຂາຍລ່ວງໜ້າ (Prep Batch) ໃຊ້ໄດ້ສະເພາະໂໝດຄາເຟ່/ຮ້ານອາຫານ ຫຼື ໂໝດປະສົມເທົ່ານັ້ນ",
        "HTTP 403 Forbidden: Prep batch production is only available in Hospitality or Hybrid store mode",
    ),
    (
        "HTTP 403 Forbidden: ระบบสูตร/ชุดประกอบ (BOM) ไม่ได้เปิดใช้งานในโหมดร้านค้าปัจจุบัน",
        "HTTP 403 Forbidden: ລະບົບສູດ/ຊຸດປະກອບ (BOM) ບໍ່ໄດ້ເປີດໃຊ້ງານໃນໂໝດຮ້ານຄ້າປັດຈຸບັນ",
        "HTTP 403 Forbidden: Multi-level BOM / Kit assembly is not enabled for the current store mode",
    ),
    (
        "HTTP 423 Locked: ระบบเข้าสู่โหมดอ่านอย่างเดียวเนื่องจากแบตเตอรี่ UPS ต่ำมาก (Low-Battery Write Lock)",
        "HTTP 423 Locked: ລະບົບເຂົ້າສູ່ໂໝດອ່ານຢ່າງດຽວເນື່ອງຈາກແບັດເຕີຣີ UPS ຕ່ຳຫຼາຍ (Low-Battery Write Lock)",
        "HTTP 423 Locked: System entered Read-Only Mode due to critically low UPS battery",
    ),
    (
        "ตรวจพบการใช้สลิปโอนเงินซ้ำ! (Duplicate Slip Fraud Alert)",
        "ກວດພົບການໃຊ້ສະລິບໂອນເງິນຊ້ຳ! (Duplicate Slip Fraud Alert)",
        "Duplicate transfer slip detected! (Duplicate Slip Fraud Alert)",
    ),
    (
        "HTTP 401 Unauthorized: อุปกรณ์ยังไม่ได้จับคู่หรือถูกยกเลิกสิทธิ์แล้ว",
        "HTTP 401 Unauthorized: ອຸປະກອນຍັງບໍ່ໄດ້ຈັບຄູ່ ຫຼື ຖືກຍົກເລີກສິດແລ້ວ",
        "HTTP 401 Unauthorized: Device is not paired or has been revoked",
    ),
    (
        "HTTP 429 Too Many Requests: ส่งคำสั่งซื้อถี่เกินไป กรุณารอสักครู่แล้วลองใหม่อีกครั้ง",
        "HTTP 429 Too Many Requests: ສົ່ງຄຳສັ່ງຊື້ຖີ່ເກີນໄປ ກະລຸນາລໍຖ້າສັກຄູ່ແລ້ວລອງໃໝ່",
        "HTTP 429 Too Many Requests: Too many orders submitted. Please wait and try again",
    ),
    (
        "HTTP 429 Too Many Requests: กรุณารอสักครู่แล้วลองใหม่",
        "HTTP 429 Too Many Requests: ກະລຸນາລໍຖ້າສັກຄູ່ແລ້ວລອງໃໝ່",
        "HTTP 429 Too Many Requests: Too many requests. Please wait a moment",
    ),
    (
        "HTTP 403 QR โต๊ะนี้หมดอายุหรือถูกปิดบิลแล้ว กรุณาขอใบ QR ใหม่จากพนักงาน",
        "HTTP 403 QR ໂຕະນີ້ໝົດອາຍຸ ຫຼື ຖືກປິດບິນແລ້ວ ກະລຸນາຂໍໃບ QR ໃໝ່ຈາກພະນັກງານ",
        "HTTP 403 This table QR code has expired or been settled. Please request a new QR slip from staff",
    ),
];

pub fn localize_server_message(raw_message: &str, locale: LocaleCode) -> String {
    if matches!(locale, LocaleCode::Th) {
        return raw_message.to_string();
    }
    let trimmed = raw_message.trim();
    for (th, lo, en) in EXACT_TRANSLATIONS {
        if trimmed == *th {
            return match locale {
                LocaleCode::Lo => (*lo).to_string(),
                LocaleCode::En => (*en).to_string(),
                LocaleCode::Th => (*th).to_string(),
            };
        }
    }
    // Dynamic pattern translations for parameterized Thai server messages
    if let Some(rest) = trimmed.strip_prefix("HTTP 403 Forbidden: สิทธิ์ระดับ ") {
        if let Some(role) = rest.strip_suffix(" ไม่มีสิทธิ์ดำเนินการในส่วนนี้") {
            return match locale {
                LocaleCode::Lo => format!("HTTP 403 Forbidden: ສິດລະດັບ {role} ບໍ່ມີສິດດຳເນີນການໃນສ່ວນນີ້"),
                LocaleCode::En => format!("HTTP 403 Forbidden: Role {role} is not permitted to perform this action"),
                LocaleCode::Th => trimmed.to_string(),
            };
        }
    }
    if let Some(rest) = trimmed.strip_prefix("HTTP 429 Too Many Requests: กดรหัส PIN ผิดติดต่อกันเกินกำหนด กรุณารออีก ") {
        if let Some(secs) = rest.strip_suffix(" วินาทีแล้วลองใหม่") {
            return match locale {
                LocaleCode::Lo => format!("HTTP 429 Too Many Requests: ປ້ອນລະຫັດ PIN ຜິດຕິດຕໍ່ກັນເກີນກຳນົດ ກະລຸນາລໍຖ້າອີກ {secs} ວິນາທີແລ້ວລອງໃໝ່"),
                LocaleCode::En => format!("HTTP 429 Too Many Requests: Too many failed PIN attempts. Please wait {secs} seconds and try again"),
                LocaleCode::Th => trimmed.to_string(),
            };
        }
    }
    if let Some(rest) = trimmed.strip_prefix("HTTP 400 Bad Request: paperWidthPx ต้องเป็น 384 (58mm) หรือ 576 (80mm) เท่านั้น (ได้รับ ") {
        if let Some(got) = rest.strip_suffix(')') {
            return match locale {
                LocaleCode::Lo => format!("HTTP 400 Bad Request: paperWidthPx ຕ້ອງເປັນ 384 (58mm) ຫຼື 576 (80mm) ເທົ່ານັ້ນ (ໄດ້ຮັບ {got})"),
                LocaleCode::En => format!("HTTP 400 Bad Request: paperWidthPx must be 384 (58mm) or 576 (80mm) (received {got})"),
                LocaleCode::Th => trimmed.to_string(),
            };
        }
    }
    raw_message.to_string()
}

#[derive(Debug, Clone)]
pub struct ApiError {
    pub status: StatusCode,
    pub message: String,
}

impl ApiError {
    pub fn from_message(raw: impl Into<String>, locale: LocaleCode) -> Self {
        let msg = raw.into();
        let status = extract_http_status_code(&msg);
        let localized = localize_server_message(&msg, locale);
        Self {
            status,
            message: localized,
        }
    }

    pub fn with_status(status: StatusCode, raw: impl Into<String>, locale: LocaleCode) -> Self {
        let msg = raw.into();
        Self {
            status,
            message: localize_server_message(&msg, locale),
        }
    }

    pub fn raw(status: StatusCode, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }
}

impl From<String> for ApiError {
    fn from(msg: String) -> Self {
        let status = extract_http_status_code(&msg);
        Self {
            status,
            message: msg,
        }
    }
}

impl From<&str> for ApiError {
    fn from(msg: &str) -> Self {
        Self::from(msg.to_string())
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (
            self.status,
            [
                ("cache-control", "no-store"),
                ("x-content-type-options", "nosniff"),
            ],
            Json(serde_json::json!({ "error": self.message })),
        )
            .into_response()
    }
}

pub type ApiResult<T> = Result<T, ApiError>;
