# รายงานผลทดสอบการใช้งานจริงบนเบราว์เซอร์ (Live Chrome E2E Coverage Report) — RUBE-STOCK-POS v4.0

เอกสารฉบับนี้สรุปผลจากการทดสอบใช้งานจริงผ่านเบราว์เซอร์ Chrome แบบ End-to-End (ไม่ใช้ Mock) กับไบนารี Pure-Rust Release (`rube-pos-headless.exe` + Production UI Bundle บนพอร์ต `:4173` และ Guest QR `:4174`) รวมทั้งหมด **2 รอบใหญ่ (5 Browser Sessions)** ในโหมดประเทศลาว (`LA / LAK ₭`) ข้ามทั้ง 4 โปรไฟล์ธุรกิจ (`HYBRID`, `HOSPITALITY`, `RETAIL`, `CONSTRUCTION`) พร้อมเทียบกับฟังก์ชันทั้งหมดที่มีอยู่ในระบบจริง เพื่อระบุชัดว่าฟังก์ชันใด **ผ่านการกดทดสอบจริงบนเบราว์เซอร์แล้ว** และฟังก์ชันใด **ยังไม่ได้ทดสอบบนเบราว์เซอร์**

> รายการที่ระบุว่า **ยังไม่ได้ทดสอบบนเบราว์เซอร์** ส่วนใหญ่มีชุดทดสอบอัตโนมัติ (Rust `cargo test --workspace` **102/102**, Node `npm test` **114/114**, Firebase Unit **4/4**, และ Black-Box HTTP E2E **1/1**) คุ้มครองอยู่แล้ว แต่ยังไม่ได้กดผ่านหน้าจอ UI จริงในเบราว์เซอร์ หรือจำเป็นต้องใช้ฮาร์ดแวร์/บริการภายนอกจริง

---

## 1. ภาพรวมความครอบคลุมแยกตามระบบ (Executive Summary)

| # | ระบบ / โมดูลหลัก | ทั้งหมด | ผ่านจริงบนเบราว์เซอร์ (`PASS`) | ผ่านบางส่วน (`PARTIAL`) | ยังไม่ทดสอบบนเบราว์เซอร์ (`NOT TESTED`) | อัตราผ่านบนเบราว์เซอร์ |
|---|---|---:|---:|---:|---:|---:|
| 1 | Onboarding, Auth, RBAC & Session | 8 | **6** | 0 | 2 | 75.0% |
| 2 | POS Register & Checkout (ขายหน้าร้าน) | 11 | **6** | 0 | 5 | 54.5% |
| 3 | KDS (จอครัว) | 4 | **3** | 0 | 1 | 75.0% |
| 4 | Guest QR Ordering (`:4174`) & NFC | 8 | **6** | 0 | 2 | 75.0% |
| 5 | Warehouse, PO, Transfers, Stocktake & Labels | 12 | **8** | 0 | 4 | 66.7% |
| 6 | BOM Studio (สูตรวัตถุดิบ & COGS) | 3 | **2** | 0 | 1 | 66.7% |
| 7 | Shifts, Blind Drop & Reports | 9 | **4** | 0 | 5 | 44.4% |
| 8 | Construction POS, Warehouse & Docs (`QT/DN/CN`) | 11 | **8** | 0 | 3 | 72.7% |
| 9 | Construction Accounts Receivable (`AR/BL/WHT`) | 7 | **5** | 1 | 1 | 71.4% |
| 10 | System Settings, Printers, USB Backup & HIL | 7 | **3** | 0 | 4 | 42.9% |
| 11 | Companion Apps, LAN Cluster, Cloud & Desktop/Installer | 6 | **0** | 0 | 6 | 0.0% |
| | **รวมเฉพาะระบบ Web POS หลัก (ระบบ 1–10)** | **80** | **51** | **1** | **28** | **63.8%** |
| | **รวมทุกระบบในโปรเจกต์ (ระบบ 1–11)** | **86** | **51** | **1** | **34** | **59.3%** |

**สรุปสถิติสำคัญจากการทดสอบจริงบนเบราว์เซอร์**:
- **บั๊กจริงที่ค้นพบจากการกดเบราว์เซอร์ (และแก้ไขจนทดสอบซ้ำผ่านแล้ว 100%)**:
  - **รอบที่ 1 (4 โหมดธุรกิจ LA)**: พบและแก้ **4 บั๊ก + 1 UX** (`pre-auth 401 /api/printer/windows-list`, `422 /api/kds/bump`, `422 /api/warehouse/bom-preview`, CORS `/fonts/*` ใน `srcdoc` iframe, และ toast แจ้งเตือน Area Estimator ว่าง)
  - **รอบที่ 2 (Deep E2E ขั้นสูง)**: พบและแก้ **15 บั๊ก + 4 UX/Guard** (หน้าขาวเมื่อ Cold Reload, `422 /api/shift/cash-movement`, เงินทอน FX preview & running balance ลิ้นชัก, React Crash 2 จุดบน Guest QR Config & Polling, `TypeError` บน QR Accept Toast, `422` 6 จุดใน Warehouse PO/Stocktake/Outlet/Adjust/Transfer, `400` 2 จุดใน Construction `BL` & `3% WHT`, global scanner listener กลืนตัวอักษรใน Product Modal, `Ctrl+V`, i18n และ Toast `z-[120]`)
- **ผลรอบ Re-Verify ล่าสุด**: POS `:4173` **116/116 requests = HTTP 200**, Guest QR `:4174` **17/17 requests = HTTP 200/201**, **0 Console Errors**, **0 Uncaught Page Errors**

---

## 2. รายละเอียดผลทดสอบแยกทีละฟังก์ชันตามระบบ (86 ฟังก์ชัน)

### ระบบที่ 1: Onboarding, Auth, RBAC & Session (`6 PASS` / `2 NOT TESTED`)

| # | ฟังก์ชัน / โฟลว์ | สถานะ | หลักฐานจาก Chrome / หมายเหตุ |
|---|---|---|---|
| 1 | First-Run Onboarding Wizard (`LA / ລາວ / HYBRID`, Demo Catalog, Pre-auth Windows Printer List, Opening Float, SQLCipher Dual-KEK) | **PASS** | `POST /api/onboarding/complete [200]`, `GET /api/printer/windows-list [200]` (0 error) |
| 2 | Cold Unauthenticated Reload + `<PinLockModal>` + PIN Unlock | **PASS** | ล้าง `sessionStorage` + Hard Reload → หน้าจอล็อกภาษาลาวไม่ขาว, `POST /api/auth/pin-login [200]` |
| 3 | สร้างพนักงานใหม่ & สลับผู้ใช้งาน (`OWNER` ↔ `CASHIER`) | **PASS** | `POST /api/auth/users [200]`, สลับสิทธิ์เข้าสู่ระบบ Cashier จริง |
| 4 | Manager Override PIN แบบระบุ Scope (`CRIT-01`: `VOID_ORDER` ผ่าน `X-Rube-Override-Token`) | **PASS** | Cashier ใส่ PIN Owner อนุมัติ Void ได้โดยไม่หลุดเซสชัน Cashier |
| 5 | สลับภาษา 3 ภาษา (`ລາວ` ↔ `ไทย` ↔ `EN`) และสวิตช์ 4 โปรไฟล์ (`HYBRID`, `HOSPITALITY`, `RETAIL`, `CONSTRUCTION`) | **PASS** | `POST /api/profile/switch [200]`, ตรวจการซ่อน/แสดงเมนูและแค็ตตาล็อกตามโปรไฟล์ครบทั้ง 4 โหมด |
| 6 | หน้าตรวจสอบบันทึกความปลอดภัย (`Audit Logs`) | **PASS** | `GET /api/security/audit-logs [200]` |
| 7 | ปุ่ม Logout (`/api/auth/logout`), PIN Lockout (ใส่ PIN ผิดซ้ำ), และการแยกเมนูตามบทบาท `MANAGER` / `WAREHOUSE` / `KITCHEN` บน UI จริง | **NOT TESTED** | ผ่าน Rust HTTP E2E ([phase4_app_server_e2e.rs](../packages/app-server/tests/phase4_app_server_e2e.rs), [sprint2_http_rbac_isolation.rs](../packages/app-server/tests/sprint2_http_rbac_isolation.rs)) |
| 8 | Onboarding ประเทศไทย (`TH / THB ฿ / VAT 7%`) & โหมด `Preview Wizard` (`/api/onboarding/preview-mode`) | **NOT TESTED** | ผ่าน Black-Box E2E ([rust-headless-blackbox.test.ts](../tests/e2e-integration/rust-headless-blackbox.test.ts)) |

### ระบบที่ 2: POS Register & Checkout (`6 PASS` / `5 NOT TESTED`)

| # | ฟังก์ชัน / โฟลว์ | สถานะ | หลักฐานจาก Chrome / หมายเหตุ |
|---|---|---|---|
| 9 | ขายเงินสด `LAK` (ทั้งมุมมอง Studio Cards และ Retail Fast-Scan Table) | **PASS** | ทดสอบครบทั้ง 4 โหมด (`INV-LA-...`, ตัดสต็อก, คิดเงินทอน) |
| 10 | รับชำระเงินตราต่างประเทศ `THB → LAK` + ปัดเศษเงินทอนขั้น `1,000 ₭` | **PASS** | `35,000 ₭` จ่าย `100 THB` (`64,500 ₭`) → พรีวิวและทอนจริง `30,000 ₭` (`POST /api/pos/checkout [200]`) |
| 11 | ชำระแบบผสม (`Split-Tender`: เงินสด + `LAOQR`) + ตรวจ Lao QR & สลิปขั้น 1 | **PASS** | `POST /api/pos/validate-laoqr-template [200]`, `POST /api/pos/verify-slip-step1 [200]`, Checkout `[200]` |
| 12 | พักบิล / ดึงบิลกลับมาขายต่อ (`Held Bills`: Park + Claim Lock + Checkout) | **PASS** | `POST /api/pos/held-bills [200]`, `POST /api/pos/held-bills/claim [200]` |
| 13 | พรีวิวใบเสร็จความร้อน 203-DPI ภาษาลาว (กันสระลอย + `<PosReceiptPreviewModal>`) | **PASS** | `POST /api/hal/print-canvas-raster [200]`, `alt` text ภาษาลาวถูกต้อง |
| 14 | ยกเลิกบิลขาย (`Void Order` — ทั้ง Owner และ Cashier + Override PIN พร้อมคืนสต็อก/เงินสด) | **PASS** | `POST /api/pos/void [200]`, สถานะเปลี่ยนเป็น `VOIDED` |
| 15 | ชำระสกุล **`USD → LAK`**, บัตร (`CARD`), คูปอง (`VOUCHER`), และส่วนลดท้ายบิล/รายการ (`F9` + `BILL_DISCOUNT` Override) | **NOT TESTED** | ผ่าน Rust/TS Unit Tests ([sales_shift.rs](../packages/core-engine/src/repositories/sales_shift.rs)) |
| 16 | เลือกตัวเลือกเสริมสินค้า (`<PosModifierModal>`: ระดับหวาน/ท็อปปิ้ง) บนหน้าขายแล้ว Checkout จริง | **NOT TESTED** | ผ่าน Rust/TS Unit Tests |
| 17 | พิมพ์ใบเสร็จซ้ำ (`Reprint` `/api/pos/reprint`) และยกเลิกรายการในบิลพัก / ยกเลิกบิลพัก / ปล่อยล็อก (`/held-bills/void-item`, `/void`, `/release`) | **NOT TESTED** | ผ่าน Rust E2E ([phase4_app_server_e2e.rs](../packages/app-server/tests/phase4_app_server_e2e.rs)) |
| 18 | สแกนบาร์โค้ดด้วยกล้องเว็บแคม (`<BarcodeCameraScannerModal>`), บาร์โค้ดเครื่องชั่ง `20..29`, และคีย์ลัด `F2 / F4 / F8 / F9 / F10 / F12` | **NOT TESTED** | ผ่าน HIL 5-Point Tests (`npm test`) |
| 19 | ชำระเงินด้วย **Thai PromptPay QR + BOT Mini-QR สองขั้น** ในโหมดประเทศไทย (`TH`) | **NOT TESTED** | ผ่าน Rust & HIL Unit Tests |

### ระบบที่ 3: จอครัว KDS (`3 PASS` / `1 NOT TESTED`)

| # | ฟังก์ชัน / โฟลว์ | สถานะ | หลักฐานจาก Chrome / หมายเหตุ |
|---|---|---|---|
| 20 | ส่งตั๋วเข้าครัวอัตโนมัติทั้งจาก POS Checkout และจาก Guest QR Order | **PASS** | ตั๋ว `Q001`, `QR-001`, `QR-002` เข้า KDS ครบ |
| 21 | กด Bump สถานะครบ 3 ขั้น (`QUEUED → PREPARING → READY → SERVED`) | **PASS** | `POST /api/kds/bump [200]` ทุกขั้น |
| 22 | สลับแสดงตั๋วที่เสิร์ฟแล้ว (`includeServed=true`) | **PASS** | `GET /api/kds/tickets?includeServed=true [200]` |
| 23 | กรองตามสถานีครัว (`HOT_KITCHEN` / `BAR` / `BAKERY` / `YARD_PICKING`) + เสียงเตือนตั๋วใหม่ + KDS Sync ผ่าน LAN Cluster | **NOT TESTED** | ผ่าน Rust Cluster Tests ([kds_sync.rs](../packages/cluster-gateway/src/kds_sync.rs)) |

### ระบบที่ 4: สั่งอาหารจากโต๊ะผ่าน QR ลูกค้า (`:4174`) & NFC (`6 PASS` / `2 NOT TESTED`)

| # | ฟังก์ชัน / โฟลว์ | สถานะ | หลักฐานจาก Chrome / หมายเหตุ |
|---|---|---|---|
| 24 | ตั้งค่าและเปิด/ปิดเซิร์ฟเวอร์ Guest QR LAN (`:4174`, Wi-Fi SSID) | **PASS** | `POST /api/qr-ordering/config [200]` (คืน `tableSessions` ครบ 0 React Crash) |
| 25 | พรีวิวธีมแบรนด์เมนูลูกค้า (`<GuestBrandStudioPanel>` 375px `srcdoc` iframe + ฟอนต์ออฟไลน์) | **PASS** | `POST /api/qr-ordering/brand-preview [200]`, โหลด `/fonts/* [200]` 0 CORS error |
| 26 | สร้างและหมุนรหัส Signed Table QR (`T01` + `<TableQrSlipModal>`) | **PASS** | `POST /api/qr-ordering/table-session [200]` |
| 27 | แอปเมนูลูกค้าบน `:4174` (โหลดเมนู, ใส่ตะกร้า, ส่งออเดอร์, ติดตามสถานะ) | **PASS** | `GET /api/guest/menu [200]`, `POST /api/guest/orders [201]` (`QR-001`, `QR-002`), 0 Console Errors |
| 28 | ลูกค้ากดเรียกพนักงาน & POS กดรับทราบ (`Service Call`) | **PASS** | `POST /api/guest/service-call [201]`, `POST /api/qr-ordering/service-calls/ack [200]` |
| 29 | POS Polling ทุก 5 วินาที & กดรับออเดอร์เข้า Held Bill + KDS | **PASS** | `GET /api/qr-ordering/orders [200]`, `POST /api/qr-ordering/orders/accept [200]` + Toast ภาษาลาวสำเร็จ |
| 30 | ปฏิเสธออเดอร์ลูกค้า (`/orders/reject`), ยกเลิก Session โต๊ะ (`DELETE /table-session`), อัปโหลดโลโก้/ภาพปกแบรนด์ (`/brand-asset`) | **NOT TESTED** | ผ่าน Rust E2E ([phase4_app_server_e2e.rs](../packages/app-server/tests/phase4_app_server_e2e.rs)) |
| 31 | Web NFC (`NTAG213/215/216` / Wi-Fi WSC NDEF `/nfc-tags`) & โหมด `AUTO_ACCEPT_SIGNED_TABLE` | **NOT TESTED** | ต้องใช้ฮาร์ดแวร์ NFC จริง (Android Chrome); ผ่าน Rust/TS Unit Tests |

### ระบบที่ 5: คลังสินค้า, PO, Transfers, Stocktake & Barcode Labels (`8 PASS` / `4 NOT TESTED`)

| # | ฟังก์ชัน / โฟลว์ | สถานะ | หลักฐานจาก Chrome / หมายเหตุ |
|---|---|---|---|
| 32 | สร้าง/แก้ไขสินค้าใน `<ProductVariantEditorModal>` (พร้อมพิมพ์เร็วไม่ถูก scanner listener กลืน) | **PASS** | `POST /api/catalog/variant [200]` (`Steel Test 12mm`, `Portland Cement Vientiane`) |
| 33 | คำนวณปันส่วนต้นทุนแฝงใบสั่งซื้อ (`PO Preview` + `FREIGHT` Largest Remainder `i128`) | **PASS** | `POST /api/warehouse/po-preview [200]` |
| 34 | รับสินค้าเข้าคลังจากใบสั่งซื้อ (`Receive PO` พร้อมคำนวณ MAC ใหม่) | **PASS** | `POST /api/warehouse/receive-po [200]` → `PO-LIVE-0001` |
| 35 | ปรับปรุงสต็อกรายตัว (`Quick Stock Adjust`) | **PASS** | `POST /api/warehouse/adjust-stock [200]` |
| 36 | สร้างสาขา/คลังปลายทางใหม่ (`Register Outlet`) | **PASS** | `POST /api/warehouse/outlet [200]` → `OUTLET-BR02` |
| 37 | ส่งโอนสต็อกระหว่างสาขาและกดรับเข้าสาขาปลายทาง (`Transfer Dispatch & Receive`) | **PASS** | `POST /api/warehouse/transfer-dispatch [200]` (`TRF-LIVE-0001` `IN_TRANSIT`) → `/transfer-receive [200]` (`COMPLETED`) |
| 38 | ตรวจนับสต็อกจริง (`Physical Stocktake`) | **PASS** | `POST /api/warehouse/stocktake [200]` |
| 39 | พิมพ์ฉลากบาร์โค้ด 203-DPI (`<BarcodeLabelPrintWorkspace>` — `CRIT-04`) | **PASS** | `POST /api/warehouse/print-barcode-labels [200]` (`bytesSent: 19068`) |
| 40 | แท็บหมวดหมู่ (`WarehouseCategoriesTab`), จัดการซัพพลายเออร์ (`/supplier`), อัปโหลดรูปสินค้า (`/variant-image`), ลบสินค้า (`DELETE /variant`) | **NOT TESTED** | ผ่าน Rust/Node Tests |
| 41 | แท็บตัวเลือกเสริม (`WarehouseModifiersTab` — `/modifier-group`, `/modifier`) | **NOT TESTED** | ผ่าน Rust/Node Tests |
| 42 | แท็บผลิตเตรียมขายล่วงหน้า (`WarehousePrepBuildTab` / `use_production=true` — `/api/warehouse/build-prep`) | **NOT TESTED** | ผ่าน Rust `sprint2` & `phase2` Tests |
| 43 | แท็บบัญชีสต็อก (`WarehouseLedgerTab` — `/ledger`, `/conservation-check`), สร้าง EAN-13 (`/generate-ean13`), และแท็บอนุมัติ Drafts จากมือถือ (`WarehouseStaffDraftsTab`) | **NOT TESTED** | ผ่าน Rust E2E ([phase4_app_server_e2e.rs](../packages/app-server/tests/phase4_app_server_e2e.rs)) |

### ระบบที่ 6: สูตรวัตถุดิบ BOM Studio (`2 PASS` / `1 NOT TESTED`)

| # | ฟังก์ชัน / โฟลว์ | สถานะ | หลักฐานจาก Chrome / หมายเหตุ |
|---|---|---|---|
| 44 | เพิ่มส่วนประกอบในสูตร BOM | **PASS** | `POST /api/warehouse/bom-edge [200]` |
| 45 | จำลองต้นทุน COGS & กำไรขั้นต้น (GP%) แบบเรียลไทม์ (`R4-H01`) | **PASS** | `POST /api/warehouse/bom-preview [200]` (`COGS = 9,000 ₭`, `GP = 77.5%`) |
| 46 | ลบส่วนประกอบสูตร (`DELETE /bom-edge`), ทดสอบป้องกัน DAG Cycle (`HTTP 422`), และจำลองร่วมกับ Modifier (`ROLE_SCALE_BPS`) บน UI | **NOT TESTED** | ผ่าน Rust/TS Unit Tests ([bom_dag.rs](../packages/core-engine/src/domains/bom_dag.rs)) |

### ระบบที่ 7: กะ, ลิ้นชักเงินสด & รายงาน (`4 PASS` / `5 NOT TESTED`)

| # | ฟังก์ชัน / โฟลว์ | สถานะ | หลักฐานจาก Chrome / หมายเหตุ |
|---|---|---|---|
| 47 | บันทึกนำเงินเข้า / นำเงินออกลิ้นชัก (`PAID_IN` / `PAID_OUT`) + ยอด Running Balance ตรงกับ FX Net Cash | **PASS** | `POST /api/shift/cash-movement [200]`, ยืนยัน `expectedCashAfter = 584,500 ₭` |
| 48 | ปิดกะแบบ `True Blind Drop` (นับธนบัตร LAK + FX THB) + เปิดกะใหม่ + USB Ring Buffer | **PASS** | `POST /api/shift/close-and-reopen [200]` (`Variance: 0 ₭`, เปิด `SHF-LIVE-002`) |
| 49 | รายงานปิดกะ (`Z-Report`) | **PASS** | `GET /api/reports [200]` |
| 50 | รายงานภาษีขาย / ອມພ 10% (`TaxRIS / ABB Tax` — แยกบิลขายกับบิล Void) | **PASS** | `GET /api/reports [200]`, ยอด VAT 10% ตรง |
| 51 | รายการนำฝากเซฟ (`CASH_DROP`), ปิดกะโดยไม่เปิดกะใหม่ (`/close-blind-drop`), และเปิดกะด้วยมือ (`/shift/open`) | **NOT TESTED** | ผ่าน Rust/Node Tests |
| 52 | แท็บรายงานมูลค่าสินค้าคงคลัง (`VALUATION` — MAC) | **NOT TESTED** | ผ่าน Rust `sprint2` Tests |
| 53 | แท็บรายงานกำไรขั้นต้นและต้นทุนขาย (`MARGIN / COGS`) | **NOT TESTED** | ผ่าน Rust/Node Tests |
| 54 | ปุ่ม Export CSV (TaxRIS/ABB & Margin) และพิมพ์ใบ Z-Report ออกเครื่องพิมพ์ความร้อน | **NOT TESTED** | ยังไม่ได้ทดสอบดาวน์โหลดไฟล์ CSV / พิมพ์ Z-Report บน UI |
| 55 | ตรวจหน้าปิดกะในสิทธิ์ `CASHIER` (ซ่อนยอด `expectedCashSatang` + ซ่อนแท็บต้นทุน/กำไรบนหน้าเว็บจริง) | **NOT TESTED** | ผ่าน Rust HTTP RBAC Test ([sprint2_http_rbac_isolation.rs](../packages/app-server/tests/sprint2_http_rbac_isolation.rs)) |

### ระบบที่ 8: วัสดุก่อสร้าง — POS, คลัง B2B & เอกสาร (`8 PASS` / `3 NOT TESTED`)

| # | ฟังก์ชัน / โฟลว์ | สถานะ | หลักฐานจาก Chrome / หมายเหตุ |
|---|---|---|---|
| 56 | โปรแกรมคำนวณพื้นที่วัสดุก่อสร้าง (`Area Estimator` รวมเผื่อเสีย 10% + เตือนเมื่อคลังว่าง) | **PASS** | `POST /api/construction/estimate-area [200]` (`4×5m + 10%` → `16` กล่อง) |
| 57 | ตั้งค่า Multi-UOM Pack (`ถุง → พาเล็ต ×40`) | **PASS** | `POST /api/construction/uom-packs [200]` |
| 58 | ตั้งค่าราคา 3 ระดับ / ราคาผู้รับเหมา (`Price Tiers`) | **PASS** | `POST /api/construction/price-tiers [200]` |
| 59 | ปรับราคาขายยกชุดแบบ Dry-Run (`Bulk Price Update`) | **PASS** | `POST /api/construction/bulk-price-update [200]` |
| 60 | สร้างใบเสนอราคา (`QT`) และแปลงเข้าตะกร้า POS | **PASS** | `POST /api/construction/quotations [200]` → `QT-20261211-0001` |
| 61 | ขายเชื่อเครดิต + ออกใบกำกับภาษีเต็มรูป (`FULL_TAX_INVOICE` + `CREDIT_AR` + ตรวจเลขผู้เสียภาษี) | **PASS** | `POST /api/pos/checkout [200]` (`TAX-...`, `ARINV-...`) + ตรวจเคสไม่มี TIN `[400]` |
| 62 | ใบส่งของแบบทยอยส่ง (`Partial Delivery Order — DN` + อัปเดตสถานะจัดส่ง/ส่งมอบแล้ว) | **PASS** | `POST /api/construction/deliveries [200]` → `DN-20261211-0001`, `/deliveries/status [200]` |
| 63 | ใบลดหนี้/รับคืนสินค้าบางส่วน (`CN` — `RESELLABLE` + `AR_CREDIT_OFFSET`) | **PASS** | `POST /api/construction/returns [200]` → `CN-20261211-0001` |
| 64 | ตั้งค่า Spec วัสดุก่อสร้าง/น้ำหนัก/ค่าตัด (`/specs`) + คิด Payload Weight & Cutting Fee บนหน้าขาย POS | **NOT TESTED** | ผ่าน Rust/Node Tests |
| 65 | แท็บ Traceability ค้นหา Serial / สูตรผสมสี (`TRACE` — `/serial-tint-search`), คิวรอรับของ (`/pending-pickups`), และยกเลิกใบลดหนี้ (`/returns/reverse`) | **NOT TESTED** | ผ่าน Rust/Node Tests |
| 66 | พิมพ์เอกสารขนาด A4 (`a4-construction-docs-printer.ts`: `QT` / `DN` / `BL` / `CN` / ใบกำกับภาษี) | **NOT TESTED** | ยังไม่ได้กดเปิดหน้าต่าง Print A4 บน Chrome |

### ระบบที่ 9: ลูกหนี้การค้า B2B — Construction AR (`5 PASS` / `1 PARTIAL` / `1 NOT TESTED`)

| # | ฟังก์ชัน / โฟลว์ | สถานะ | หลักฐานจาก Chrome / หมายเหตุ |
|---|---|---|---|
| 67 | สร้างและแก้ไขลูกค้า B2B (วงเงินเครดิต, เครดิตเทอม, เลขผู้เสียภาษี) | **PASS** | `POST /api/construction/customers [200]` |
| 68 | สร้างโครงการ/ไซต์งาน (`Customer Projects`) | **PASS** | `POST /api/construction/projects [200]` |
| 69 | ออกใบวางบิลรวมยอด (`BL` Auto-select บิลค้างชำระ + ซิงก์ `ISSUED ↔ SETTLED`) | **PASS** | `POST /api/construction/ar/statements [200]` → `BL-20261211-0001` |
| 70 | รับชำระหนี้ + หัก ณ ที่จ่าย `WHT 3%` + ป้องกันสลิปซ้ำ (`HTTP 409`) | **PASS** | `POST /api/construction/ar/payments [200]` (`AR-RCP`, WHT `10,909 ₭`), สลิปซ้ำ `[409]` |
| 71 | ยกเลิกรายการรับชำระหนี้ (`AR-REV`) + นำสลิปเดิมมาชำระซ้ำ (`Migration 0004`) | **PASS** | `/payments/reverse [200]` → `AR-REV-...`, ชำระซ้ำสลิปเดิม `[200]` → `AR-RCP-...0002` |
| 72 | แท็บตารางอายุหนี้ลูกหนี้ (`AR Aging` 0–30 / 31–60 / 61–90 / 90+ วัน) | **PARTIAL** | `GET /api/construction/ar/aging [200]` โหลดผ่าน แต่ยังไม่ได้ทดสอบข้อมูลบิลเกินกำหนดหลายช่วงอายุ |
| 73 | รับชำระหนี้แบบ **หลายใบแจ้งหนี้พร้อมกัน + ส่วนลดปิดยอด (`Settlement Discount`) + Split Legs** และปรับสถานะ `BL` ด้วยมือ (`/statements/status`) | **NOT TESTED** | ผ่าน Rust Unit/Integration Tests ([sprint2_accounting_stock_rbac.rs](../packages/core-engine/tests/sprint2_accounting_stock_rbac.rs)) |

### ระบบที่ 10: ตั้งค่าระบบ, ฮาร์ดแวร์, แบ็กอัป & HIL (`3 PASS` / `4 NOT TESTED`)

| # | ฟังก์ชัน / โฟลว์ | สถานะ | หลักฐานจาก Chrome / หมายเหตุ |
|---|---|---|---|
| 74 | ตั้งค่าข้อมูลร้านค้า, ภาษี/ปัดเศษ `LAK`, และอัตราแลกเปลี่ยน `FX` | **PASS** | `POST /api/settings/store [200]` |
| 75 | ตรวจจับรายชื่อเครื่องพิมพ์ Windows | **PASS** | `GET /api/printer/windows-list [200]` |
| 76 | ระบบ Toast แจ้งเตือนลอยเหนือ Modal (`z-[120]`) | **PASS** | ยืนยัน computed `zIndex: "120"` เหนือ `TableQrSlipModal` (`z-50`) |
| 77 | ตั้งค่าและสั่งพิมพ์ออกเครื่องพิมพ์จริง (`/printer/config`, `/test-print`, `/kick-drawer`, TCP `:9100`, Windows Spooler, TSPL2/ZPL II) | **NOT TESTED** | ทดสอบเฉพาะ `SIMULATED_MEMORY`; ฮาร์ดแวร์จริงยังไม่ได้ต่อ (ผ่าน Rust/HIL Unit Tests) |
| 78 | กดสำรองข้อมูลลง USB ทันที (`/usb-backup/config`, `/export`, `/files`) + จำลองดึง USB ออก (`/simulate-yank-usb`) + กู้คืนฐานข้อมูลข้ามเครื่องด้วย Recovery Key | **NOT TESTED** | เห็น `GET /api/usb-backup/drives [200]` และ auto-backup ตอนปิดกะ; ผ่าน Rust `test_9_c1` & `test_16_shift` |
| 79 | ลิ้นชักจำลองฮาร์ดแวร์ (`<HilSimulatorDrawer>`: จำลองไฟดับ UPS Read-Only Lock `/ups-state`, กระดาษหมด/ฝาเปิด `/printer-state`, ยิงสแกน `/simulate-scan`) | **NOT TESTED** | ผ่าน Rust E2E (`test_10_c2`) & HIL 5-Point Tests |
| 80 | ตรวจสอบและติดตั้งอัปเดตเวอร์ชัน (`Ed25519 Auto-Update` — `/auto-update/check`, `/apply`) | **NOT TESTED** | ผ่าน Rust E2E (`test_8`) |

### ระบบที่ 11: แอปเสริม, LAN Cluster, Cloud & Desktop Shell / Installer (`0 PASS` / `6 NOT TESTED`)

| # | ฟังก์ชัน / โฟลว์ | สถานะ | หลักฐานจาก Chrome / หมายเหตุ |
|---|---|---|---|
| 81 | **LAN Multi-Terminal Cluster & mTLS** (`/cluster/status`, `/open-pin`, `/stop`, `/recover-quarantine`) | **NOT TESTED** | ต้องเปิดอย่างน้อย 2 เครื่อง/โปรเซส; ผ่าน Rust `phase3_cluster_invariants.rs` & `sprint3_hardware_cluster_hardening.rs` |
| 82 | **Opt-In Cloud Companion & Owner PWA Alert Pairing** (`<CloudCompanionSettingsCard>` + Firebase Functions + FCM) | **NOT TESTED** | ต้องต่อ Firebase/Internet จริง; ผ่าน Rust `test_8` & Firebase Unit Tests (4/4) |
| 83 | **Mobile Staff Scanner SPA (`staff-app` — HTTPS TLS 1.3)** (จับคู่เครื่องมือถือ, นำเข้า CSV, ถ่ายรูปส่ง Drafts, อนุมัติ) | **NOT TESTED** | ผ่าน Rust E2E (`test_7_on_demand_staff_scanner_https_tls13_pairing_and_draft_approval`) |
| 84 | **Web Portal & Owner PWA (`apps/web-portal`)** (หน้า Home, Download, Docs, Owner Dashboard) | **NOT TESTED** | ผ่าน `npm run portal:typecheck` (0 errors) |
| 85 | **Tauri v2 Native Desktop Shell (`RubeStockPOS-DesktopShell.exe` — `rubeipc://` WebView2)** | **NOT TESTED** | ผ่าน `--check-only`, `cargo test` (2/2), และ `verify-binary-hardening` |
| 86 | **Windows Installer & Uninstaller (`Setup.exe`, `AirGapped.msi`, `Uninstall.exe` GUI Flow)** | **NOT TESTED** | ผ่าน build & ZIP payload audit (3 native entries only) |

---

## 3. แผนแนะนำสำหรับรอบทดสอบถัดไป (`23 + 3 + 8 = 34` รายการที่ยังไม่ทดสอบบนเบราว์เซอร์)

1. **กลุ่ม A — ทดสอบบนเบราว์เซอร์ได้ทันที (23 รายการ: `#7, #8, #15–#17, #19, #23, #30, #40–#43, #46, #51–#55, #64–#66, #73, #79`)**:
   - **รอบ `TH / THB ฿` + RBAC**: Onboarding ไทย (`VAT 7%`) + PromptPay QR + Logout + PIN Lockout + ล็อกอินเป็น `CASHIER` / `WAREHOUSE` / `KITCHEN`
   - **POS, KDS & Reports ขั้นสูง**: `USD → LAK`, `CARD`, `F9` ส่วนลด + Override, `<PosModifierModal>`, `Reprint`, ยกเลิกรายการใน Held Bill, กรองสถานีครัว KDS, แท็บ `VALUATION` (MAC), `MARGIN / COGS`, Export CSV, และ `CASH_DROP`
   - **Guest QR, Warehouse, BOM & Construction ส่วนที่เหลือ**: ปฏิเสธ Guest QR / ยกเลิก Table Session / อัปโหลดโลโก้, หมวดหมู่/ซัพพลายเออร์/ลบสินค้า, `ModifiersTab`, `PrepBuildTab` (`use_production`), `LedgerTab`, สร้าง `EAN-13`, BOM ลบเส้น/Cycle `422`, Construction Spec/Cutting/Weight, `TRACE` (Serial/Tint), ยกเลิก `CN`, พิมพ์ A4, รับชำระ AR หลายบิล + Settlement Discount, และ `<HilSimulatorDrawer>`
2. **กลุ่ม B — แอปเสริม/เซิร์ฟเวอร์คู่ขนานบนเครื่องโลคอล (3 รายการ: `#81, #83, #84`)**:
   - Mobile Staff Scanner HTTPS SPA, Web Portal (`apps/web-portal`), และ LAN Cluster 2 โหนด
3. **กลุ่ม C — เครื่องจริง/ฮาร์ดแวร์จริง/บริการภายนอก (8 รายการ: `#18, #31, #77, #78, #80, #82, #85, #86`)**:
   - ติดตั้ง/เปิดใช้งานจริงผ่าน `RubeStockPOS_4.0.0_x64_Setup.exe` → `RubeStockPOS-DesktopShell.exe` (`rubeipc://`) → `Uninstall.exe`
   - เครื่องพิมพ์ความร้อน TCP `:9100` / Windows Spooler, ลิ้นชัก RJ11, ปืนสแกน USB HID, กล้องเว็บแคม/เครื่องชั่ง `20..29`, แฟลชไดรฟ์ USB, Web NFC, Ed25519 Auto-Update, และ Firebase Cloud Companion จริง
