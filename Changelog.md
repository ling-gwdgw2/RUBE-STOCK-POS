# Changelog: RUBE-STOCK-POS

All notable changes to the **RUBE-STOCK-POS** system specification, architecture blueprints, and implementation codebase will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [4.0.0] - 2026-12-11

### Pure Native Rust + SQLCipher 4.x Single-Binary Architecture & Audit Hardening

#### Added
- **Pure-Rust Embedded App Server (`packages/app-server`) & Tauri v2 `rubeipc://` Bridge (`src-tauri`)**:
  - รวม backend ทั้งระบบเป็น Pure Native Rust (`axum` + `tokio` + `rusqlite` static `bundled-sqlcipher`) โดยฝัง `rube-app-server` เข้าไปในไบนารี Desktop ผ่าน custom URI scheme `rubeipc://` (**Zero Node.js runtime**, **Zero localhost `:4173` exposure** ในโหมด Desktop, **Zero DevTools**, `sourcemap: false`)
  - เพิ่มไบนารี Standalone Linux/Dev Headless Server (`rube-pos-headless`) พร้อมชุดทดสอบ Black-Box HTTP E2E ([rust-headless-blackbox.test.ts](tests/e2e-integration/rust-headless-blackbox.test.ts))
- **SQLite Migration `0004_ar_active_slip_locks.sql` & Multi-Migration Checksum Locks**:
  - แยกตาราง `ar_active_slip_locks` พร้อมคง immutable triggers บน `ar_payment_legs` เพื่อให้สลิป AR ที่ถูก Reverse ปลดล็อกและนำกลับมาใช้ใหม่ได้ถูกต้องโดยยังคงป้องกันสลิปซ้ำ (`HTTP 409`)
  - ขยาย `scripts/verify-schema-checksum.mjs` และ `scripts/verify-pr-gatekeeping.mjs` ให้ล็อก SHA-256 + จำนวนตาราง/trigger ครบทั้ง 4 migrations (`0001..0004`), ตรวจ SQLCipher ข้ามทุก member `Cargo.toml` + `Cargo.lock`, และตรวจ byte-parity ของ embedded assets (`packages/app-server/assets/`)
- **Cross-Language Golden Contract Parity (`packages/shared-contracts/golden-contracts.json`)**:
  - เพิ่มชุดทดสอบ Golden JSON parity ข้าม Rust ↔ TypeScript ครบทั้ง 11 โมดูล (`shared-contracts-golden-parity.test.ts` + `packages/shared-contracts/src/lib.rs`)
- **Live Browser E2E Coverage Report ([docs/LIVE_BROWSER_E2E_REPORT.md](docs/LIVE_BROWSER_E2E_REPORT.md))**:
  - บันทึกผลทดสอบใช้งานจริงบน Chrome ครบ 2 รอบใหญ่ (5 Browser Sessions) ข้ามทั้ง 4 โปรไฟล์ธุรกิจในโหมด สปป.ลาว (`LA / LAK ₭`) พร้อมสรุปความครอบคลุมทั้ง 86 ฟังก์ชันใน 11 ระบบ

#### Security & Audit Remediation (Sprint 1–3 & Teamwork Audit Sprint A–E — 65/65 Complete)
- **Auth, RBAC & Override Hardening**: บังคับ `OVERRIDE` token ต้องระบุ `overrideScope` แบบ fail-closed (`CRIT-01`), Real Argon2id/scrypt PIN hashing, persistent PIN lockout exponential backoff, session revocation cutoff, และ RBAC redaction ครบทุก endpoint
- **LAN Cluster & TLS 1.3**: Persistent sealed Cluster Root CA + dynamic SAN refresh (`CRIT-02`), Heartbeat `peer_role == LEADER` guard + `/api/cluster/recover-quarantine` (`CRIT-03`), 5-minute TTL / 5-failure auto-close บน Pairing PIN, และ TLS 1.3-only + HttpOnly cookie สำหรับ Staff Scanner
- **HAL, Printer, UPS & Installer**: ปิด SSRF บน Printer TCP `:9100` และ Cloud Sync, ตรวจ `paperWidthPx` ก่อน commit, ล็อก UPS Low-Battery Read-Only Lock ครอบคลุมทุก write route, และเปลี่ยนการสร้างทางลัดใน `scripts/build-desktop-installer.ts` เป็น Win32 COM `IShellLinkW` + `IPersistFile` (Zero `powershell.exe`)

#### Fixed (Live Chrome Deep E2E Pass 1 & Pass 2 — 19 Bugs + UX Fixes)
- **Onboarding & Cold Unauthenticated Boot**: อนุญาต `GET /api/printer/windows-list` ก่อน onboard, เพิ่ม safe fallback fields ใน unauthenticated `/api/bootstrap` + React guards ป้องกันหน้าขาวเมื่อ reload ตอนล็อก PIN
- **POS, FX Multi-Currency & Shift Drawer**: แก้สูตรพรีวิวเงินทอน `FX THB → LAK` (`computeFxCashChangeBaseLakMinor`), ใส่ `#[serde(default)]` + active shift auto-resolve ให้ `/api/shift/cash-movement`, และแก้ `list_cash_drawer_movements` ให้คำนวณยอดเข้าลิ้นชักจาก `cash_tendered_satang - COALESCE(change_given_satang, 0)` ให้ตรงยอดจริงหลังปัดเศษ `LAK` (`584,500 ₭`)
- **KDS, BOM Studio & Guest QR (`:4174`)**: แก้ `HTTP 422` บน `/api/kds/bump` และ `/api/warehouse/bom-preview`, อนุญาต CORS เฉพาะ static `/fonts/*` สำหรับ iframe preview, คืน `tableSessions`/`serviceCalls`/`pendingCount`/`status` ครบใน `/api/qr-ordering/config` และ `/orders`, และกระจายฟิลด์ `heldBillId`/`kdsSequenceIds`/`order` ไว้ระดับ top-level ใน `/api/qr-ordering/orders/accept`
- **Warehouse & Construction B2B/AR**: ใส่ `#[serde(default)]`/defaults/aliases ให้ `PO Preview`, `Receive PO`, `Stocktake`, `Register Outlet` (`OUTLET-{CODE}`), `Adjust Stock` (`reason` → `notes`), `Transfer Dispatch` (`transfer_number`, `dispatchedByUserId`) และ `Transfer Receive`; ให้ `create_ar_billing_statement` เลือกบิล `OPEN`/`PARTIAL` อัตโนมัติเมื่อ `ar_invoice_ids` ว่าง; รองรับรูปแบบ UI total-settled `3% WHT` + `LAK` step rounding บน `record_ar_payment`; กัน modal scanner listener ไม่ให้กลืนตัวอักษรในฟอร์มปกติ; และยกระดับ Toast container เป็น `z-[120]`

---

## [3.1.0] - 2026-11-05

### Architectural Hardening & Production Upgrades (Specification v3.0 -> v3.1)

#### Added
- **External Keystore Manifest (`keystore.manifest.json`)**:
  - แก้ปัญหา **Bootstrap Paradox** ของ SQLCipher โดยแยกส่วนหัวกุญแจเข้ารหัส (Envelope Header) ออกจากไฟล์ฐานข้อมูลมาเก็บไว้ที่ `%PROGRAMDATA%\RubePOS\keystore.manifest.json`
  - รองรับ 2 Slot: `dpapi_slot` (Windows DPAPI + TPM 2.0 สำหรับเปิดเครื่องตอนเช้าแบบ Unattended Kiosk Boot) และ `argon2_recovery_slot` (Argon2id KEK สำหรับกู้คืนข้ามเครื่องหรือปลดล็อกเมื่อรหัสผ่าน Windows บนเครื่องเดิมถูกรีเซ็ต)
- **128-bit Intermediate Integer Math Mandate (`math_i128.rs` / `roundDivBigInt`)**:
  - ป้องกันปัญหา **Integer Overflow** ในระดับ `i64` และ JavaScript `MAX_SAFE_INTEGER` โดยบังคับใช้ `i128` สำหรับตัวแปรระหว่างการคูณและหารในสูตร MAC, Landed Cost, และ BOM ก่อนย่อสเกลกลับเป็น `i64`
  - ฟังก์ชันการปัดเศษสมมาตรแบบ Round-Half-Away-From-Zero บนค่าสัมบูรณ์ (`round_div(a, b)`)
- **Complete Cashier Shift & Cash Drawer Tracking**:
  - เพิ่มตาราง `pos_shifts` (บันทึกยอดเงินทอนตั้งต้น `opening_cash_satang`, ยอดคาดหวัง `expected_cash_satang`, ยอดนับจริง `counted_cash_satang`, และผลต่าง `cash_variance_satang`)
  - เพิ่มตาราง `cash_drawer_movements` สำหรับบันทึกรายการนำเงินเข้า-ออกลิ้นชัก (`OPENING_FLOAT`, `PAID_IN`, `PAID_OUT`, `CASH_DROP`)
- **Thai VAT & Simplified Tax Invoice (ใบกำกับภาษีอย่างย่อ - ABB)**:
  - เพิ่มฟิลด์ `tax_mode` (`INCLUSIVE`, `EXCLUSIVE`, `NONE`) และ `abb_tax_invoice_no` ในตาราง `sales_orders`
  - สูตรคำนวณถอดภาษีมูลค่าเพิ่ม 7% แบบสตางค์แม่นยำ
- **Pre-Built Sub-Assembly Stopping Rule & Role-Based Modifiers**:
  - กำหนดกฎการเดินกราฟ BOM ให้ **หยุดแตกแขนงที่โหนดลูกที่มี `use_production = 1`** เพื่อตัดสต็อกของสำเร็จรูปกึ่งผลิต (เช่น เบสชานมต้มสุก หรือไข่มุกต้มสุก) โดยไม่ตัดสต็อกวัตถุดิบตั้งต้นซ้ำซ้อน
  - เพิ่มระบบ `component_role` (`SWEETENER`, `MILK_BASE`, `TEA_BASE`, ฯลฯ) และ `modifier_mode` (`ROLE_SCALE_BPS`) ทำให้ตัวเลือกเสริมอย่าง "หวานน้อย 50%" สามารถปรับลดปริมาณความหวานได้ถูกต้องทุกเมนู ไม่ว่าจะใช้น้ำเชื่อม น้ำผึ้ง หรือนมข้นหวาน
- **Thai Hardware Real-World Hardening**:
  - **Scanner HAL**: ดักจับระดับ USB Raw Input (`WM_INPUT`) ร่วมกับรหัสปุ่มกายภาพ (`KeyboardEvent.code`) แก้ปัญหาบาร์โค้ดเพี้ยนเมื่อแป้นพิมพ์ Windows ค้างที่ภาษาไทย พร้อมระบบ **First-Char Rollback** ลบอักษรแรกที่รั่วเข้าช่องค้นหาเมื่อตรวจพบความเร็ว `< 50ms`
  - **Scale Barcode**: รองรับบาร์โค้ดตราชั่ง EAN-13 ทั้งแบบฝังน้ำหนัก (Prefix `20`–`24`) และแบบฝังราคารวม (Prefix `25`–`29` คำนวณน้ำหนักย้อนกลับจากราคาต่อหน่วย)
  - **Printer HAL**: โหมด **Chunked Band 203-DPI Raster (`GS v 0`)** แบ่งแถบภาพแนวนอนละ $64\text{--}128\text{ px}$ พร้อมคำสั่งข้ามพื้นที่สีขาว `ESC J n` ป้องกันบัฟเฟอร์ขนาด $4\text{--}8\text{ KB}$ ของเครื่องพิมพ์ราคาประหยัดล้น
  - **Payment HAL**: ตรวจสอบโครงสร้าง TLV ของ **BOT Slip Mini-QR** (ธนาคารแห่งประเทศไทย) ถอดรหัส `sender_bank_code` และ `TransRef` ทำแฮช SHA-256 ป้องกันสลิปซ้ำ พร้อมหน้าต่างยืนยันโลโก้ธนาคารและยอดเงินขนาดใหญ่ ป้องกันสลิป 1 บาทตัดต่อตัวเลข
- **Cluster Gateway Logical Sync & Epoch Fencing**:
  - เปลี่ยนจาก Raw WAL Streaming เป็น **Logical Transaction Stream (`global_tx_seq`)** ป้องกันฐานข้อมูลสำรองพังหลังเกิด `wal_checkpoint(TRUNCATE)`
  - เพิ่ม `cluster_epoch` Fencing Token ป้องกันปัญหา Split-Brain เมื่อกู้คืนระบบ (เครื่อง Leader เดิมจะลดสถานะเป็น Read-Only Quarantine อัตโนมัติหากพบโหนดที่มี Epoch สูงกว่า)

#### Changed
- ขยายโครงสร้างฐานข้อมูล SQLite DDL ใน `0001_initial_v3_1_schema.sql` จาก 24 ตาราง เป็น **34 ตาราง** พร้อม **4 Immutable Triggers** (ห้ามแก้ไข/ลบ `inventory_transactions` และ `security_audit_logs`)
- ล็อกมาตรฐานสถาปัตยกรรมเป็น **Tauri v2 + Rust Core** ร่วมกับ React 19 + TypeScript (`specta` Type-Safe IPC) แทนตัวเลือกรันไม์แบบเปิด
- ย้ายการเปิดใช้งาน SQLCipher และ Connection Pool แยกอ่าน-เขียนมาไว้ใน **เฟสที่ 1** (เริ่มตั้งแต่สัปดาห์ที่ 2) โดยใช้กุญแจ Hex Key ตั้งแต่วันแรก

---

### Phase 0 Monorepo Scaffold & Core Implementation

#### Monorepo Foundation & Workspaces
- สร้างโครงสร้าง Monorepo มาตรฐานตาม `IMPLEMENTATION_PLAYBOOK.md`:
  - `package.json` (Node.js Workspace รองรับ Node >= 22.6.0)
  - `Cargo.toml` (Rust Workspace รวม 4 crates)
  - `tsconfig.base.json` (TypeScript Project Configuration)
  - `.gitignore` (กรองไฟล์แคช, ไบนารี, ฐานข้อมูล และ keystore)

#### Package Implementations
1. **`packages/shared-contracts`**:
   - `src/lib.rs`: Rust Type definitions (`MilliUnit`, `Satang`, `MicroBaht`, `BasisPoints`, `KeystoreManifest`)
   - `src/fixed-point.ts`: ฟังก์ชัน `roundDivBigInt`, `allocateLandedCostExact` (Largest Remainder Method), `computeNewMovingAverageCost` (พร้อม Negative Stock Guard), `computeVatSatang`
   - `src/ipc-commands.ts`: โครงสร้าง DTOs, `validateBomDagAcyclic` (DFS Cycle Detection), `calculateOrderLineDeductions` (Pre-Built Boundary & Role Modifiers)
   - `src/hal-events.ts`: โครงสร้าง Event ฮาร์ดแวร์ครบวงจร
   - `src/mocks/mock-ipc-bridge.ts`: แค็ตตาล็อกจำลอง (สินค้าปลีก, สินค้าชั่งน้ำหนัก, วัตถุดิบคาเฟ่, ไข่มุกต้มสุก Pre-built, สูตรเครื่องดื่ม, ตัวเลือกเสริม)

2. **`packages/core-engine`**:
   - `migrations/0001_initial_v3_1_schema.sql`: โครงสร้างฐานข้อมูล DDL ฉบับสมบูรณ์ 34 ตาราง พร้อม 4 Immutable Triggers
   - `migrations/0001_initial_v3_1_schema.sha256`: ลายเซ็นดิจิทัล SHA-256 แบบ Normalized LF ของสคริปต์ DDL (`866a600d3e5eaf0351712c2e7d3085dc6abd68f39f800a1dc7d7ada1895b8d37`)
   - `src/domains/math_i128.rs`: เอนจินคณิตศาสตร์จำนวนเต็ม `i128` ป้องกัน Overflow
   - `src/domains/costing_mac.rs`: เอนจินคำนวณต้นทุน MAC และการปันส่วน Landed Cost
   - `src/domains/bom_dag.rs`: อัลกอริทึมตรวจสอบกราฟ DAG ป้องกันสูตรวนลูป
   - `src/domains/sales_shift.rs`: เอนจินคำนวณภาษี ABB, การยกเลิกบิลย้อนกลับแบบสะท้อนประวัติจริง (`VOID_RETURN`), และสมการอนุรักษ์เงินสดในกะ
   - `src/domains/backup.rs`: โมดูลสำรองข้อมูลลงแฟลชไดรฟ์ USB แบบ `.part` + `fsync` พร้อม Ring Buffer หมุนเวียน 14 กะย้อนหลัง
   - `src/db/pool.rs`: ตัวสร้าง PRAGMA Initialization สำหรับ SQLCipher Raw Hex Key + Read/Write Split Pool
   - `src/db/keyring.rs`: ตัวจัดการอ่าน-เขียนไฟล์ `keystore.manifest.json` แบบ Atomic
   - `src/db/migrator.rs`: ตัวรัน Migration 5 ขั้นตอนที่จัดการ `PRAGMA foreign_keys` นอก Transaction อย่างปลอดภัย

3. **`packages/hal-drivers`**:
   - `src/scanner/mod.ts`: ตัวแปลง `KeyboardEvent.code` ป้องกันแป้นพิมพ์ไทย และตัวแยกบาร์โค้ดตราชั่ง EAN-13 (น้ำหนัก/ราคา)
   - `src/printer/mod.ts`: ตัวแปลงและหั่นภาพบิตแมปเป็นคำสั่ง `GS v 0` แถบละ 64–128 dots พร้อมแปลงช่องว่างเป็นคำสั่งเลื่อนกระดาษ `ESC J n`
   - `src/payment/mod.ts`: ตัวสร้าง Dynamic QR พร้อมเพย์ออฟไลน์ (CRC16-CCITT `0x1021`) และตัวตรวจสอบโครงสร้าง BOT Mini-QR ป้องกันสลิปซ้ำ
   - `src/simulators/virtual-hardware-bench.ts`: ชุดจำลองฮาร์ดแวร์เสมือน (ปืนบาร์โค้ด, พิมพ์ใบเสร็จ, จำลองไฟดับ UPS `AC_PRESENT = 0`, จำลองเสียบ USB สำรองข้อมูล 14 กะ)

4. **`packages/cluster-gateway`**:
   - `src/ipc_router.rs`: โครงสร้าง Standalone IPC Isolation (ปิดพอร์ต TCP ในโหมดเครื่องเดียว)
   - `src/mdns_discovery.rs`: ตัวจัดรูปแบบ TXT Record สำหรับ mDNS `_rube-pos._tcp.local.`
   - `src/mtls_ca.rs`: ฟังก์ชันตรวจสอบรหัส 6-Digit Pairing PIN สำหรับออกใบรับรอง mTLS
   - `src/kds_sync.rs`: ฟังก์ชันกรองดึงออเดอร์ตกหล่นในครัว (`sequence_id > last_acked_kds_seq`)
   - `src/tx_replicator.rs`: ตัวจัดการซิงค์สตรีมธุรกรรมเชิงตรรกะ และตัวป้องกัน Split-Brain ด้วย `cluster_epoch`

5. **`packages/ui-presentation`**:
   - `src/profiles/profile-config.ts`: แมทริกซ์ Feature Flags ตามโปรไฟล์ธุรกิจ (`RETAIL`, `HOSPITALITY`, `HYBRID`)
   - `src/hooks/usePhysicalScanner.ts`: สตรีมบัฟเฟอร์ดักจับบาร์โค้ด `< 50ms` พร้อมระบบ First-Char Rollback

#### Automated Verification & Testing
- `scripts/verify-schema-checksum.mjs`: สคริปต์ตรวจสอบความถูกต้องของโครงสร้าง 34 ตารางและ 3 ทริกเกอร์ พร้อมบันทึก SHA-256
- `tests/property-invariants/accounting-invariants.test.ts`:
  - ทดสอบ Invariant 1: Ledger Conservation และ Negative Stock Guard ของ MAC
  - ทดสอบ Invariant 2: Landed Cost Exact Apportionment ด้วยสุ่มฟัซซิ่ง 500 รอบ และคำสั่งซื้อขนาดใหญ่พิเศษระดับ `i128` โดยไม่มีเศษตกหล่น
  - ทดสอบ Invariant 3: บล็อกสูตร BOM วนลูป, หยุดเดินกราฟที่โหนด `use_production = true`, และปรับลดความหวานตามบทบาท `SWEETENER` ถูกต้องข้ามเมนู
  - ทดสอบ Invariant 4: ความแม่นยำของภาษีมูลค่าเพิ่ม 7% ทั้ง Inclusive และ Exclusive
- `tests/e2e-integration/phase0-assembly.test.ts`:
  - ยืนยันสคริปต์ SQL DDL 34 ตาราง
  - ยืนยันการยิงบาร์โค้ดขณะแป้นพิมพ์เป็นภาษาไทยและลบอักษรตัวแรกที่รั่วเข้าช่องค้นหาออกสำเร็จ
  - ยืนยันตัวแยกบาร์โค้ดตราชั่งทั้งแบบน้ำหนักและราคา
  - ยืนยันการหั่นภาพใบเสร็จ Chunked Raster 203-DPI ไม่เกินบัฟเฟอร์ 8KB ของเครื่องพิมพ์
  - ยืนยันการสร้าง QR พร้อมเพย์และบล็อกสลิป BOT Mini-QR ซ้ำ
  - ยืนยันการตัดเข้าโหมดสำรองไฟ UPS และการหมุนเวียนไฟล์สำรองใน USB Flash Drive คงเหลือ 14 กะล่าสุด
- **ผลการทดสอบทั้งหมด (Phase 0)**: ผ่านครบ **10/10 tests (100% pass)** ในเวลา ~116ms

---

### Phase 1: High-Speed SQLCipher Read/Write Split Pool & `i128` Costing/BOM Engine (Weeks 2–4)

#### Squad A: Core Database & Accounting Engine (`packages/core-engine`)
- **`src/db/pool.rs` & `src/runtime/sqlite-engine.ts` (`WBS-01` & `WBS-02`)**:
  - พัฒนา `SqliteReadWriteSplitPool` และ `SqliteReadWritePoolEngine` (ใช้ `node:sqlite` `DatabaseSync` บนฐานข้อมูลไฟล์จริงโหมด WAL)
  - แยก **1 Dedicated Writer Connection** ที่ทำงานผ่านคิว FIFO แบบอนุกรมด้วย `BEGIN IMMEDIATE TRANSACTION;` ออกจาก **4–8 Concurrent Reader Connections** ที่ล็อก `PRAGMA query_only = ON;` และกระจายโหลดแบบ Round-Robin ขจัดปัญหา `SQLITE_BUSY` 100%
  - ปรับปรุงตัวรัน Migration 5 ขั้นตอนให้คัดกรองคำสั่งระดับการเชื่อมต่อ (`PRAGMA journal_mode`, `PRAGMA synchronous`) ออกก่อนรัน DDL ภายใน `BEGIN EXCLUSIVE TRANSACTION;` และตรวจสอบ `PRAGMA foreign_key_check;` ก่อน `COMMIT`
- **`src/domains/costing_mac.rs` & `src/runtime/sqlite-engine.ts` (`WBS-04`)**:
  - เชื่อมต่อระบบรับสินค้าเข้าคลัง (`receivePurchaseOrderWithLandedCosts`) และระบบจำลองต้นทุนก่อนรับจริง (`previewPurchaseOrderCosting`) เข้ากับตาราง `purchase_orders`, `purchase_order_items`, `purchase_order_landed_costs`, `inventory_levels`, และ `inventory_transactions`
  - บังคับใช้ **Negative/Zero Stock Guard** รีเซ็ตค่าเฉลี่ยเคลื่อนที่ (MAC) เป็นต้นทุนล็อตใหม่ทันทีเมื่อสต็อกก่อนรับติดลบหรือเป็นศูนย์
- **`src/domains/bom_dag.rs` & `src/runtime/sqlite-engine.ts` (`WBS-05`)**:
  - เพิ่มฟังก์ชัน `compute_multilevel_bom_deductions` (Rust) และ `executeProductionBuildBatch` / `computeLiveRecipePreview` (SQLite Runtime)
  - รองรับการต้ม/ผลิตวัตถุดิบเตรียมไว้ล่วงหน้า (`PRODUCTION_BUILD` สำหรับสินค้า `use_production = 1`) พร้อมคำนวณต้นทุน MAC ของล็อตที่ผลิตจากวัตถุดิบย่อยและเปอร์เซ็นต์สูญเสีย (`wastage_basis_points`)
  - บังคับใช้กฎ **Pre-Built Stopping Rule** (หยุดแตกแขนงที่โหนด `use_production = 1`) และ **Role-Based Modifiers** (`ROLE_SCALE_BPS` ปรับสัดส่วนเฉพาะบทบาท เช่น `SWEETENER`)

#### Squad B: Hardware Abstraction Layer (`packages/hal-drivers`)
- **`src/scanner/mod.ts` (`WBS-07`)**:
  - เพิ่มอัลกอริทึมคำนวณและตรวจสอบเลขตรวจสอบมาตรฐาน GS1 EAN-13 Modulo-10 (`computeEan13CheckDigit`, `verifyEan13CheckDigit`)
  - อัปเกรด `parseScaleBarcodeEan13` ให้คืนค่าสถานะ `checkDigitValid` และรองรับโหมดบังคับตรวจเลข Check Digit (`enforceCheckDigit`) สำหรับบาร์โค้ดตราชั่งทั้งแบบฝังน้ำหนัก (`Prefix 20–24`) และแบบฝังราคารวม (`Prefix 25–29`)

#### Squad C: UI Presentation Views (`packages/ui-presentation` — `WBS-12`)
- **`src/views/inventory/InventoryView.ts` (`INV_VIEW`)**:
  - สร้าง `InventoryViewController` แปลงข้อมูลคงคลังในหน่วย `Milli-Units` และต้นทุน `Micro-Baht` เป็น ViewModel พร้อมแจ้งเตือนสต็อกต่ำ/ติดลบ และจับคู่บาร์โค้ดตราชั่งจากรหัสปุ่มกายภาพ (`resolveScannedKeyCodes`)
- **`src/views/inventory/PurchaseOrderView.ts` (`PO_VIEW`)**:
  - สร้าง `PurchaseOrderViewController` แสดงตัวอย่างการปันส่วนค่าขนส่ง/ค่าธรรมเนียม (Landed Cost Preview) และเปรียบเทียบ `MAC เดิม -> ต้นทุนสุทธิล็อตใหม่ -> MAC ใหม่` ก่อนกดยืนยันรับของเข้าคลัง
- **`src/views/bom-editor/BomEditorView.ts` (`BOM_VIEW`)**:
  - สร้าง `BomEditorViewController` สำหรับผูกสูตรการผลิตหลายระดับ (Multi-Level BOM), บล็อกสูตรวนลูปแบบทันที, คำนวณต้นทุนสูตร (Live Recipe COGS & Gross Margin Preview), และสั่งผลิตวัตถุดิบเตรียมขาย (`runPrepBatchBuild`)

#### Squad D: Local IPC Bridge & Phase 1 Assembly Verification (`packages/cluster-gateway` & `tests/e2e-integration`)
- **`packages/cluster-gateway/src/local-ipc-bridge.ts`**:
  - สร้าง `LocalIpcBridge` เชื่อมต่อ View Controllers ของ Squad C เข้ากับ `SqliteReadWritePoolEngine` ของ Squad A พร้อมตัวนับสถิติ Read/Write IPC
- **`tests/e2e-integration/phase1-warehouse-assembly.test.ts`**:
  - ทดสอบการทำงานร่วมกันของทั้ง 4 ทีมบนฐานข้อมูล SQLite โหมด WAL จริง:
    1. ทดสอบ Read/Write Split Pool (`1 Writer` + `4 Readers`), ยืนยันว่า Reader บล็อกการเขียนด้วย `PRAGMA query_only = ON`, และยืนยันว่า Immutable Triggers บล็อกการ `UPDATE`/`DELETE` บน `inventory_transactions`
    2. ทดสอบรับใบสั่งซื้อพร้อมปันส่วน Landed Cost (`FREIGHT` + `HANDLING`) ครบทุกไมโครบาท และทดสอบ Negative Stock Guard เมื่อรับสินค้าเข้าสต็อกที่ติดลบ
    3. ทดสอบผูกสูตร BOM 2 ระดับ, บล็อกวงจรปิด 3 โหนด (`HTTP 422 Circular BOM Dependency`), สั่งต้มไข่มุก (`PRODUCTION_BUILD`), คำนวณตัดสต็อกชานมหวาน 50% (`MOD-SWEET-50`), สแกนบาร์โค้ดตราชั่ง (`Prefix 20` & `Prefix 25`), และยืนยันสมการอนุรักษ์สต็อก (`verifyLedgerConservationInvariant`)
- **ผลการทดสอบทั้งหมด (Phase 0 + Phase 1 + Property Invariants + Rust SQLCipher Workspace)**:
  - **Node.js / TypeScript Suite (`npm test`)**: ผ่านครบ **14/14 tests (100% pass)**
  - **Rust Workspace & Native SQLCipher Suite (`cargo test --workspace`)**: ผ่านครบ **9/9 tests (100% pass)** (รวมการทดสอบเข้ารหัสฐานข้อมูลจริงด้วย `bundled-sqlcipher-vendored-openssl` และการรัน `execute_fk_safe_migration` 34 ตารางบน SQLCipher)

---

### Logic Audit & Regression Fixes (Post-Phase 1 Hardening)

#### Fixed (การแก้ไขจุดบกพร่องทางตรรกะทั้ง 14 รายการ)
1. **Rust 5-Step Migrator `PRAGMA` Stripping & Line-Ending Normalization (`packages/core-engine/src/db/migrator.rs`)**:
   - เพิ่มฟังก์ชัน `strip_connection_level_pragmas` เพื่อคัดกรองคำสั่งระดับการเชื่อมต่อ (`PRAGMA foreign_keys`, `PRAGMA journal_mode`, `PRAGMA synchronous`) ออกก่อนรัน DDL ภายใน `BEGIN EXCLUSIVE TRANSACTION;` ป้องกันข้อผิดพลาด `Safety level may not be changed inside a transaction` ในฝั่ง Rust ให้สอดคล้องกับฝั่ง TypeScript
   - ปรับ `compute_migration_checksum_hex` ให้แปลง `\r\n` เป็น `\n` ก่อนคำนวณ SHA-256 เพื่อให้ได้ค่า Checksum เดียวกันทุกระบบปฏิบัติการ
2. **Atomic `UPSERT` on `inventory_levels` & Pre-Built Production Validation (`packages/core-engine/src/runtime/sqlite-engine.ts`)**:
   - เปลี่ยนคำสั่งอัปเดตยอดคงคลังใน `executeProductionBuildBatch` และ `recordStockDelta` จาก `UPDATE inventory_levels` เป็น `INSERT INTO inventory_levels ... ON CONFLICT(outlet_id, variant_id) DO UPDATE` ป้องกันกรณีสินค้าหรือสาขาใหม่ยังไม่มีแถวตั้งต้นใน `inventory_levels` ซึ่งจะทำให้สมการอนุรักษ์สต็อก (`Invariant 1`) คลาดเคลื่อน
   - เพิ่มการตรวจสอบ `buildQtyMilli > 0` และตรวจสอบว่าสินค้าที่สั่งผลิตต้องมี `is_composite = 1` และ `use_production = 1` เท่านั้น พร้อมรองรับการแตกสูตรย่อยแบบ Recursive หากวัตถุดิบลูกเป็นสูตรเสมือน (`is_composite = 1, use_production = 0`)
3. **Signed COGS Calculation for Negative `FIXED_QTY_DELTA` Modifiers (`packages/shared-contracts/src/ipc-commands.ts` & `packages/core-engine/src/domains/bom_dag.rs`)**:
   - แก้ไขการคำนวณ `lineCogsMicroBaht` ของตัวเลือกเสริมโหมด `FIXED_QTY_DELTA` ให้คงเครื่องหมายบวก/ลบตาม `deltaMilli` (แทนการใช้ค่าสัมบูรณ์ `absDelta`) เพื่อให้ตัวเลือกเสริมแบบลดวัตถุดิบ (เช่น "ไม่ใส่ไข่มุก" `quantityDeltaMilli < 0`) ลดต้นทุน COGS ลงอย่างถูกต้อง
4. **Complete Immutable Triggers on `security_audit_logs` (`packages/core-engine/migrations/0001_initial_v3_1_schema.sql`)**:
   - เพิ่มทริกเกอร์ `trg_prevent_sec_audit_update` (`BEFORE UPDATE ON security_audit_logs`) ควบคู่กับ `trg_prevent_sec_audit_mutation` (`BEFORE DELETE`) รวมเป็น **4 Immutable Triggers** ป้องกันการแก้ไขหรือลบประวัติความปลอดภัยย้อนหลัง 100%
5. **Multi-Level BOM `ROLE_SCALE_BPS` Double-Scaling Guard & Leaf Aggregation (`ipc-commands.ts` & `bom_dag.rs`)**:
   - เพิ่มชุดติดตาม `scaledRolesInAncestors` ระหว่างเดินกราฟ BOM หลายระดับ เพื่อป้องกันไม่ให้บทบาทเดียวกัน (เช่น `SWEETENER`) ถูกคูณลดสัดส่วนซ้ำสองรอบเมื่อทั้งโหนดแม่และโหนดลูกต่างระบุบทบาท `SWEETENER`
   - รวมยอดรายการตัดสต็อก `SALE_BOM` ที่มี `variantId` เดียวกันในออเดอร์เดียวกันเข้าด้วยกัน ป้องกันข้อมูลทับกันเมื่อแปลงเป็น `Map`
6. **Missing Catalog Variant Error Parity (`bom_dag.rs`, `math_i128.rs`, `ipc-commands.ts`)**:
   - เพิ่ม `FixedPointError::MissingComponentVariant(String)` ในฝั่ง Rust และปรับให้ทั้ง Rust และ TypeScript โยน Error ทันทีเมื่อไม่พบรหัสวัตถุดิบของสูตร BOM หรือ Modifier ในแค็ตตาล็อก แทนการข้ามไปเงียบๆ (`continue`)
7. **Database-Driven Modifiers in `computeLiveRecipePreview` (`sqlite-engine.ts`)**:
   - เพิ่มเมธอด `listModifiers()` ดึงข้อมูลจากตาราง `modifiers` ใน SQLite โดยตรงแทนการอ้างอิงเฉพาะ `SEED_MODIFIERS`
8. **BOT Slip Mini-QR Exact TLV Length Validation & Two-Phase Hash Commit (`packages/hal-drivers/src/payment/mod.ts`)**:
   - ตรวจสอบความยาว TLV ของ BOT Mini-QR อย่างเคร่งครัด (`outerTlvLen === 21 + declaredLen` และ `transRef.length === declaredLen`) ป้องกันข้อมูล QR ที่ถูกตัดทอนหรือยาวเกิน 35 ตัวอักษร
   - เพิ่มตัวเลือก `commitSlipHash?: boolean` และฟังก์ชัน `commitVerifiedBotSlipHash` เพื่อรองรับการตรวจสอบสลิปแบบ 2 ขั้นตอน (Two-Phase Confirmation) โดยไม่ล็อกสลิปเป็นซ้ำหากแคชเชียร์กดยกเลิกหน้าต่างยืนยันยอดเงินก่อนบันทึกบิล
   - เพิ่มการตรวจสอบ `amountSatang > 0` ใน `generateOfflinePromptPayDynamicQr`
9. **Mid-Band Whitespace Splitting in Thermal Printer Driver (`packages/hal-drivers/src/printer/mod.ts`)**:
   - ปรับปรุง `encodeChunkedRasterGsV0` ให้ตรวจสอบล่วงหน้าภายในแถบภาพ หากพบบรรทัดสีขาวติดต่อกัน `>= 16 dots` เริ่มต้นขึ้นกลางแถบ จะตัดจบแถบ `GS v 0` ปัจจุบันทันทีเพื่อส่งคำสั่งเลื่อนกระดาษ `ESC J n` ในรอบถัดไป
10. **Modifier Key Filtering in Physical Scanner Stream Buffer (`packages/ui-presentation/src/hooks/usePhysicalScanner.ts`)**:
    - กรองปุ่มควบคุม (`ShiftLeft`, `ShiftRight`, `Control`, `Alt`, `Meta`, `CapsLock`, `Tab`, `Escape`) และปุ่มที่ไม่อยู่ในตารางบาร์โค้ดออกก่อนเข้าบัฟเฟอร์ ป้องกันการกด `Shift + ตัวอักษร` ของพนักงานไปกระตุ้น `onRollbackFirstChar` โดยไม่ตั้งใจ
11. **Weighted Scale SKU Resolution Priority (`packages/ui-presentation/src/views/inventory/InventoryView.ts`)**:
    - จัดลำดับความสำคัญในการค้นหาสินค้าจากบาร์โค้ดตราชั่ง (`Prefix 20–29`) ให้เลือกสินค้าที่มี `isWeightedScale === true` เป็นอันดับแรก ป้องกันการจับคู่ผิดไปโดนสินค้าปลีกทั่วไปที่มีรหัส EAN-13 ลงท้ายด้วยเลข 5 หลักเดียวกัน
12. **JavaScript `MAX_SAFE_INTEGER` Precision Guard & Negative Cost Validation (`fixed-point.ts` & `costing_mac.rs`)**:
    - เพิ่มฟังก์ชัน `toSafeFixedPointNumber` ตรวจสอบทั้งขอบเขต `i64` และ `Number.MAX_SAFE_INTEGER` ก่อนแปลง `bigint` เป็น `number`
    - บังคับตรวจสอบ `totalLandedCostSatang >= 0` และต้นทุนต่อหน่วย `>= 0` ทั้งในฝั่ง TypeScript และ Rust
13. **Natural Numeric Sorting for 14-Shift USB Ring Buffer (`backup.rs` & `virtual-hardware-bench.ts`)**:
    - เพิ่ม `compare_backup_filenames_natural` (Rust) และ `localeCompare(..., { numeric: true })` (TypeScript) เพื่อให้ชื่อไฟล์กะที่ไม่ได้เติมศูนย์นำหน้า (เช่น `20261105-S2` กับ `20261105-S10`) เรียงตามลำดับตัวเลขจริง ไม่ลบไฟล์ `S10` ก่อน `S2`
14. **Deterministic Schema Checksum Verification (`scripts/verify-schema-checksum.mjs` & `tx_replicator.rs`)**:
    - ปรับสคริปต์ `verify-schema-checksum.mjs` ให้ตรวจสอบเทียบค่ากับไฟล์ `.sha256` เป็นค่าเริ่มต้น (และอัปเดตเมื่อระบุ `--update`) พร้อมบังคับกักกันโหนด `ActiveLeader` ทันทีหากตรวจพบ `peer_epoch >= current_epoch` และบล็อกการเลื่อนสถานะตัวเองขณะอยู่ในโหมด `ReadOnlyQuarantine`
15. **Native Windows Rust Workspace Compilation & Unit Testing (`Cargo.toml`, `packages/core-engine/Cargo.toml`)**:
    - ปรับแต่ง `rusqlite` (`features = ["bundled", "backup", "functions"]`) ให้คอมไพล์ผ่าน MSVC บน Windows ได้โดยตรงโดยไม่ต้องพึ่งพา Perl/OpenSSL ภายนอก
    - ยืนยันผลการรัน `cargo test` ผ่านครบทั้ง 4 Crates (`rube-shared-contracts`, `rube-core-engine`, `rube-hal-drivers`, `rube-cluster-gateway` — 11/11 Unit Tests, 0 warnings)

---

### Phase 2: High-Speed POS Terminal, Shift & Blind Drop, Thai ABB Tax Invoice, Chunked 203-DPI Printing & BOT Mini-QR Anti-Fraud (Weeks 5–8)

#### Squad A: Shift Lifecycle, Atomic Idempotent Checkout & Historical Mirror Void (`packages/core-engine`)
- **`src/domains/sales_shift.rs` & `src/runtime/sqlite-engine.ts` (`WBS-06`)**:
  - **Shift & Cash Drawer Management (`SHIFT_SVC`)**:
    - เพิ่ม `openPosShift` (เปิดกะพร้อมบันทึก `OPENING_FLOAT`), `getActiveShift`, `getShiftById`, `recordCashDrawerMovement` (`PAID_IN`, `PAID_OUT`, `CASH_DROP`), และ `closePosShiftBlindDrop` (ตรวจสอบสมการอนุรักษ์เงินสดในลิ้นชักโดยคำนวณยอดขายสดสุทธิหักบิลยกเลิก บวกเงินนำเข้า หักเงินนำออก/ดรอปเข้าเซฟ แล้วเทียบกับยอดนับจริงแบบ Blind Drop)
  - **Atomic Idempotent Checkout (`CHECKOUT_SVC`)**:
    - เพิ่ม `checkoutSalesOrder` ทำงานภายใต้คิว Single-Writer `BEGIN IMMEDIATE TRANSACTION;`
    - ป้องกันการคิดเงินหรือตัดสต็อกซ้ำ 100% ด้วย `idempotency_key` (`replayedFromIdempotencyKey: true`)
    - ออกเลขใบเสร็จและเลขใบกำกับภาษีอย่างย่อตามมาตรฐานกรมสรรพากร (`abb_tax_invoice_no` รูปแบบ `ABB-YYYYMMDD-XXXXXX`) พร้อมคำนวณภาษีมูลค่าเพิ่ม 7% (`INCLUSIVE`, `EXCLUSIVE`, `NONE`)
    - แตกสูตรการผลิตหลายระดับ (Multi-Level BOM) ร่วมกับ Role-Based Modifiers (`ROLE_SCALE_BPS`) และ `FIXED_QTY_DELTA` บันทึกลง `sales_orders`, `sales_order_items`, `sales_order_item_modifiers`, `payment_transactions`, `inventory_levels`, และ `inventory_transactions`
    - ส่งใบสั่งทำเข้าคิวหน้าจอครัว (`kitchen_orders` & `kitchen_order_items` พร้อม `sequence_id` อัตโนมัติ) ทันทีเมื่อมีเมนูเครื่องดื่ม/อาหาร (`kitchen_station != 'NONE'`)
  - **Historical Cost Mirror Bill Void (`VOID_RETURN`)**:
    - เพิ่ม `voidSalesOrder` คืนสต็อกด้วยรายการ `VOID_RETURN` โดยดึง `unit_cost_micro_baht` จากแถว `inventory_transactions` ของบิลขายเดิมโดยตรง (ไม่ใช้ค่า MAC ปัจจุบันที่อาจเปลี่ยนไปแล้วหลังรับของล็อตใหม่) พร้อมหักยอดเงินสดคาดหวังในกะ (`expected_cash_satang`) ยกเลิกออเดอร์ครัว และบันทึกหลักฐานลง `security_audit_logs`

#### Squad B: Thai ABB Thermal Raster Renderer & Two-Phase Slip Anti-Fraud (`packages/hal-drivers`)
- **`src/printer/mod.ts` (`WBS-08`)**:
  - เพิ่ม `renderThaiReceiptAbbEscPosJob` สร้างบิตแมปใบเสร็จรับเงิน/ใบกำกับภาษีอย่างย่อ (ABB) ความละเอียด 203-DPI (`576px`/`384px`) หั่นเป็นแถบคำสั่ง `GS v 0` ขนาดปลอดภัย (`<= 8 KB` ต่อแถบ) ข้ามช่องว่างด้วย `ESC J n` พร้อมคำสั่งเตะลิ้นชักเก็บเงินอัตโนมัติ (`ESC p 0 25 250`) เมื่อชำระด้วยเงินสด และคำสั่งตัดกระดาษ (`GS V 66 0`)
- **`src/payment/mod.ts` (`WBS-09`)**:
  - เพิ่ม `buildTwoPhaseSlipConfirmationModal` สำหรับตรวจสอบสลิปโอนเงิน BOT Mini-QR แบบ 2 ขั้นตอน (Two-Phase Confirmation): ขั้นตอนที่ 1 ตรวจสอบโครงสร้าง TLV และตรวจสลิปซ้ำโดยยังไม่ล็อกแฮช (`commitSlipHash: false`) พร้อมแสดงชื่อธนาคาร 4 ตัวท้ายของ `TransRef` และป้ายเตือนยอดเงินสุทธิขนาดใหญ่ จนกว่าแคชเชียร์จะกดยืนยันรับชำระในขั้นตอนที่ 2

#### Squad C: POS Terminal & Shift Drawer UI Controllers (`packages/ui-presentation` — `WBS-11`)
- **`src/views/pos-terminal/PosTerminalView.ts` (`POS_TERMINAL`)**:
  - สร้าง `PosTerminalViewController` ผสาน `PhysicalScannerStreamBuffer` เข้ากับระบบลบอักษรตัวแรกที่รั่วเข้าช่องค้นหา (`handleKeyDownWithFocusedSearchInput` + `firstCharRollbackCount`), รองรับการยิงบาร์โค้ดสินค้าปลีกและบาร์โค้ดตราชั่งเข้าตะกร้า, การเลือกตัวเลือกเสริมคาเฟ่, การสร้าง Dynamic PromptPay QR, การตรวจสลิป 2 ขั้นตอน (`verifyScannedSlipStep1` / `cancelSlipVerificationModal`), และการยืนยันชำระเงินพร้อมพิมพ์ใบกำกับภาษีอย่างย่อ (`confirmCheckoutAndPrint`)
- **`src/views/pos-terminal/ShiftDrawerView.ts` (`SHIFT_DRAWER_VIEW`)**:
  - สร้าง `ShiftDrawerViewController` จัดการเปิดกะ, ซ่อนยอดเงินสดคาดหวังก่อนนับเงินปิดกะ (`getActiveShiftBlindViewModel` -> `expectedCashHiddenForBlindDrop: true`), บันทึกเงินเข้า-ออกลิ้นชัก, ปิดกะแบบ Blind Drop (`closeShiftWithBlindDrop`), และยกเลิกบิล (`voidCompletedOrder`)

#### Squad D: Local IPC Bridge & Phase 2 End-to-End Assembly Suite (`packages/cluster-gateway` & `tests/e2e-integration`)
- **`packages/cluster-gateway/src/local-ipc-bridge.ts`**:
  - เชื่อมต่อคำสั่ง IPC ของเฟสที่ 2 ทั้งหมด (`openPosShift`, `getActiveShift`, `getShiftById`, `recordCashDrawerMovement`, `closePosShiftBlindDrop`, `checkoutSalesOrder`, `voidSalesOrder`, `listModifiers`)
- **`tests/e2e-integration/phase2-pos-assembly.test.ts`**:
  - ทดสอบบูรณาการเฟสที่ 2 บนฐานข้อมูล SQLite โหมด WAL จริง:
    1. ทดสอบยิงบาร์โค้ดขณะแป้นพิมพ์ค้างภาษาไทยพร้อม First-Char Rollback, ยิงบาร์โค้ดตราชั่ง (`Prefix 20`), สั่งชานมไข่มุกหวาน 50% + เพิ่มไข่มุก, ออกใบกำกับภาษีอย่างย่อ ABB, ส่งคิวครัว KDS, พิมพ์ใบเสร็จ Chunked Raster 203-DPI พร้อมเตะลิ้นชักเก็บเงิน, และป้องกันบิลซ้ำด้วย `Idempotency-Key`
    2. ทดสอบสร้าง Dynamic PromptPay QR, สแกนสลิป BOT Mini-QR ขั้นตอนที่ 1 แล้วกดยกเลิก (ยืนยันว่าสลิปไม่ถูกล็อกค้าง), ยืนยันชำระเงินในขั้นตอนที่ 2, และบล็อกการนำสลิปเดิมมาวนซ้ำในบิลถัดไป (`HTTP 409 Duplicate Slip TransRef`)
    3. ทดสอบยกเลิกบิล (`VOID_RETURN`) หลังจากมีใบสั่งซื้อล็อตใหม่เข้ามาเปลี่ยนค่า MAC (ยืนยันว่าคืนสต็อกด้วยต้นทุนประวัติศาสตร์ขณะขายจริง 100%) และทดสอบปิดกะแบบ Blind Drop พร้อมยืนยันสมการอนุรักษ์สต็อก (`verifyLedgerConservationInvariant`)
- **ผลการทดสอบทั้งหมด (Node.js `17/17 Tests` + Rust `11/11 Tests`)**: ผ่านครบ **100% Pass**

---

### Phase 3: Opt-In mTLS LAN Cluster, KDS Sequence Sync, Multi-Outlet Stock Transfers, Physical Stocktake & 3-Tier Data Resilience (Weeks 9–12)

#### Squad A: Inter-Outlet Stock Transfers, Physical Stocktake, KDS Persistence & 3-Tier Backup (`packages/core-engine`)
- **`src/runtime/sqlite-engine.ts`**:
  - **Inter-Outlet Stock Transfers (`TRANSFER_SVC`)**:
    - เพิ่ม `registerOutlet`, `dispatchTransferOrder` (`TRANSFER_OUT` ล็อกต้นทุน MAC ปัจจุบันของสาขาต้นทางลงใน `transfer_unit_cost_micro_baht`), และ `receiveTransferOrder` (`TRANSFER_IN` รับเข้าสาขาปลายทางพร้อมคำนวณ MAC ใหม่ด้วยต้นทุนที่โอนมา)
  - **Physical Inventory Stocktake (`STOCKTAKE_SVC`)**:
    - เพิ่ม `executePhysicalInventoryCount` เทียบยอดนับจริง (`counted_stock_milli`) กับยอดในระบบ (`expected_stock_milli`), คำนวณส่วนต่างทั้งปริมาณและมูลค่า (`variance_cost_satang`), และบันทึกแถว `RE_COUNT` ลงใน `inventory_transactions` เพื่อรักษาสมการอนุรักษ์สต็อก (`Invariant 1`) 100%
  - **Monotonic KDS Sync & Status Persistence (`KDS_SYNC`)**:
    - เพิ่ม `getMissedKitchenOrders` (`WHERE sequence_id > lastAckedKdsSeq`) และ `acknowledgeAndAdvanceKdsOrder` อัปเดตสถานะใบสั่งทำครัว (`PREPARING`, `READY`, `SERVED`) พร้อมบันทึก `pos_terminals.last_acked_kds_seq`
  - **3-Tier Data Resilience (`BACKUP_SVC`)**:
    - เพิ่ม `triggerEmergencyUpsWalCheckpoint` สั่ง `PRAGMA wal_checkpoint(TRUNCATE);` ทันทีเมื่อเกิดไฟดับและบันทึกหลักฐานลง `security_audit_logs`
    - เพิ่ม `exportEncryptedUsbBackupWithRingBuffer` สำรองไฟล์ฐานข้อมูลเข้ารหัสลง USB Flash Drive แบบ `.part` + `fsyncSync` + Atomic Rename พร้อมหมุนเวียนเก็บ 14 กะล่าสุดด้วย Natural Numeric Sorting

#### Squad B: UPS USB-HID Power-Loss Monitor (`packages/hal-drivers` — `WBS-10`)
- **`src/ups/mod.ts` (`UPS_HAL`)**:
  - สร้าง `UpsPowerHidMonitor` ดักจับสัญญาณ USB-HID Power Device Page (`0x84`) เมื่อไฟบ้านดับ (`acPresent = false`) จะสั่ง `onTriggerEmergencyWalCheckpoint` ทันที และเมื่อแบตเตอรี่ต่ำกว่า `<= 20%` หรือเวลาสำรองไฟ `<= 120 วินาที` จะล็อกระบบเข้าสู่โหมด `LOW_POWER_READ_ONLY_LOCK` ป้องกันฐานข้อมูลพังขณะเครื่องดับ

#### Squad C: Kitchen Display System (`KDS_VIEW`) & Transfer/Stocktake Views (`packages/ui-presentation` — `WBS-16`)
- **`src/views/kds/KdsStationView.ts` (`KDS_VIEW`)**:
  - สร้าง `KdsStationViewController` ซิงค์ดึงใบสั่งทำตกหล่นหลังสัญญาณ Wi-Fi หลุด (`syncMissedTicketsFromLeader`), คำนวณสถานะเวลา SLA (`NORMAL`, `WARNING`, `OVERDUE`), และเปลี่ยนสถานะออเดอร์ครัว (`bumpTicketStatus`)
- **`src/views/inventory/TransferAndStocktakeView.ts` (`TRANSFER_STOCKTAKE_VIEW`)**:
  - สร้าง `TransferAndStocktakeViewController` สำหรับส่ง-รับสินค้าข้ามสาขา (`dispatchTransfer`, `receiveTransfer`) และส่งผลการนับสต็อกจริงพร้อมรายงานผลต่าง (`submitPhysicalInventoryCount`)

#### Squad D: LAN Cluster Coordinator, mDNS, 6-Digit PIN mTLS Pairing & Epoch Fencing (`packages/cluster-gateway` — `WBS-13`, `WBS-14`, `WBS-15`)
- **Rust Modules (`mdns_discovery.rs`, `mtls_ca.rs`, `kds_sync.rs`, `tx_replicator.rs`)**:
  - เพิ่มฟังก์ชัน `parse_mdns_txt_record`, `verify_pin_and_issue_cert`, และการเรียงลำดับ `filter_missed_kds_orders` พร้อม Unit Tests ครบทุกโมดูลใน `rube-cluster-gateway`
- **TypeScript Cluster Coordinator (`src/lan-cluster-coordinator.ts`)**:
  - สร้าง `LanClusterCoordinator` รองรับโหมด `STANDALONE_IPC_ONLY` (ไม่เปิดพอร์ต TCP) และ `MULTI_TERMINAL_LAN_CLUSTER`
  - รองรับการประกาศและค้นหาเครื่องแม่ข่ายผ่าน mDNS (`_rube-pos._tcp.local.`) แม้เราเตอร์เปลี่ยน IP ตาม DHCP
  - รองรับการจับคู่เครื่องลูกข่ายด้วยรหัส 6 หลักใช้ครั้งเดียว (`openPairingWindowWith6DigitPin` / `pairFollowerTerminalWithPin`) พร้อมบันทึก SHA-256 Client Certificate Fingerprint ลงตาราง `pos_terminals`
  - รองรับการซิงค์สตรีมธุรกรรมเชิงตรรกะ (`recordAndReplicateLogicalTx` ด้วย `global_tx_seq`), การเลื่อนสถานะเครื่องสำรองขึ้นเป็นแม่ข่าย (`promoteWarmStandbyToLeader` เพิ่ม `cluster_epoch + 1`), และการกักกันเครื่องแม่ข่ายเก่าเข้าสู่ `READ_ONLY_QUARANTINE` ทันทีเมื่อตรวจพบ `peerEpoch >= currentEpoch` ป้องกันปัญหา Split-Brain 100%
- **`tests/e2e-integration/phase3-cluster-resilience-assembly.test.ts`**:
  - ทดสอบบูรณาการเฟสที่ 3 ครบทั้ง 4 สถานการณ์หลัก ผ่านครบ **100%**
- **ผลการทดสอบทั้งหมด (Node.js `21/21 Tests` + Rust `14/14 Tests`)**: ผ่านครบ **100% Pass**

---

### Phase 4: Dual-KEK Keystore Recovery Kit, Polymorphic Business Profile HMAC Guard & Chaos/Soak Testing (Weeks 13–16)

#### Squad A: Dual-KEK External Keystore Envelope Manager & Protected `store_config` HMAC (`packages/core-engine` — `WBS-18` & `WBS-19`)
- **`src/runtime/keystore-envelope.ts` (`KeystoreEnvelopeManager`)**:
  - สร้างระบบจัดการไฟล์กุญแจภายนอก `keystore.manifest.json` แบบ Atomic (`.part` + `fsyncSync` + `renameSync`) เพื่อขจัดปัญหา Bootstrap Paradox ของฐานข้อมูลเข้ารหัส SQLCipher
  - รองรับการห่อหุ้มกุญแจหลัก 256-bit (`rawHexKey64`) ด้วย AES-256-GCM 2 ช่องสัญญาณ (Dual-KEK Envelope Encryption):
    1. **Slot 1 (`dpapiSlot`)**: ปลดล็อกอัตโนมัติในกะเช้าด้วย Machine DPAPI (`unlockWithMachineDpapi`)
    2. **Slot 2 (`argon2RecoverySlot`)**: กู้คืนข้ามเครื่องเมื่อเมนบอร์ดพังหรือเมื่อรหัสผ่าน Windows ถูกรีเซ็ตด้วยรหัสกู้คืนของเจ้าของร้าน (`unlockWithRecoveryPassphraseAndResealDpapi`) พร้อมผนึก `dpapiSlot` ใหม่เข้ากับเครื่องทดแทนให้อัตโนมัติ
- **`src/runtime/sqlite-engine.ts` & `src/db/keyring.rs`**:
  - เพิ่ม `computeProtectedConfigHmacHex`, `setProtectedStoreConfig`, `getVerifiedProtectedStoreConfig`, `setBusinessProfileMode`, และ `getVerifiedBusinessProfileMode` (รวมถึง `compute_protected_config_hmac_hex` และ `verify_protected_config_hmac` ใน Rust)
  - ป้องกันการแอบแก้ไขตาราง `store_config` (`business_profile`, `rd_pos_reg_no`, ฯลฯ) ผ่านโปรแกรมแก้ไข SQLite ภายนอกด้วยการตรวจสอบลายเซ็น `hmac_signature_hex` แบบ Constant-Time (`timingSafeEqual`) และบันทึกประวัติลงตารางนิรภัย `security_audit_logs`

#### Squad C & D: Polymorphic Profile Switcher & Recovery Kit Wizard (`packages/ui-presentation` & `packages/cluster-gateway` — `WBS-18`)
- **`packages/cluster-gateway/src/local-ipc-bridge.ts`**:
  - เชื่อมต่อคำสั่ง IPC สำหรับ `setProtectedStoreConfig`, `getVerifiedProtectedStoreConfig`, `setBusinessProfileMode`, และ `getVerifiedBusinessProfileMode`
- **`packages/ui-presentation/src/views/settings/SystemSecurityAndProfileView.ts` (`SystemSecurityAndProfileViewController`)**:
  - รองรับการสลับโหมดธุรกิจ (`RETAIL` / `HOSPITALITY` / `HYBRID`) พร้อมอัปเดต `ProfileFeatureFlags` ทันทีหลังจากตรวจสอบลายเซ็น HMAC-SHA256
  - รองรับหน้าจอตั้งค่าและกู้คืนกุญแจ `initializeKeystoreManifest`, `bootUnattendedWithDpapi`, และ `recoverAndResealKeystoreWithPassphrase`

#### End-to-End Security, Chaos & High-Concurrency Soak Test Suite (`WBS-19` & `WBS-20`)
- **`tests/e2e-integration/phase4-security-chaos-soak-assembly.test.ts`**:
  - ทดสอบการเปิดเครื่องกะเช้าอัตโนมัติผ่าน DPAPI, การจำลองเมนบอร์ดพัง/เปลี่ยนเครื่องใหม่, การปลดล็อกด้วยรหัสกู้คืนของเจ้าของร้าน และการ Re-seal DPAPI อัตโนมัติบนเครื่องใหม่
  - ทดสอบการสลับโหมด `RETAIL` -> `HOSPITALITY` -> `HYBRID` และการตรวจจับการปลอมแปลงข้อมูลใน `store_config` ด้วย HMAC-SHA256
  - ทดสอบ **High-Concurrency Chaos & Soak Stress Test**: รันธุรกรรมพร้อมกันประกอบด้วยใบสั่งขาย POS 50 บิล, ยกเลิกบิลย้อนหลัง (`VOID_RETURN`) 10 บิล, รับสินค้าเข้าคลังพร้อมปันส่วนค่าขนส่ง (`PO_RECEIVE`) 10 ใบ, ต้มไข่มุกกึ่งสำเร็จรูป (`PRODUCTION_BUILD`) 10 รอบ, โอนย้ายสินค้าข้ามสาขา (`TRANSFER_OUT`/`TRANSFER_IN`), นับสต็อกจริง (`RE_COUNT`), คิวรีอ่านข้อมูลพร้อมกัน 120 ครั้งผ่าน Reader Pool (`query_only = ON`), จำลองไฟดับฉุกเฉิน UPS WAL Checkpoint, สำรองข้อมูลลง USB และปิดกะ Blind Drop โดยไม่เกิด `SQLITE_BUSY` แม้แต่ครั้งเดียว และรักษาสมการอนุรักษ์สต็อก (`verifyLedgerConservationInvariant`) รวมถึงสมการเงินสดในลิ้นชักถูกต้อง **100%**
- **ผลการทดสอบครบทั้ง 4 เฟส (Node.js `24/24 Tests` + Rust `16/16 Tests`)**: ผ่านครบ **100% Pass**

---

### Phase 5: 5-Step FK-Safe Database Upgrade (`MIGRATE_SVC`), Auto USB Backup on Shift Close, UPS Alert Banner, Financial Reports (`REPORT_VIEW`) & EV Code-Signed `.msi` Release Pipeline (Weeks 14–16)

#### Squad A: 5-Step FK-Safe Schema Upgrade (`MIGRATE_SVC`), Yanked USB `.part` Recovery & Financial Reports Engine (`packages/core-engine` — `WBS-15`)
- **`src/runtime/sqlite-engine.ts` & `src/db/migrator.rs`**:
  - **`executeFiveStepSchemaUpgrade` (`MIGRATE_SVC`)**:
    - รันโปรโตคอลอัปเกรดโครงสร้างฐานข้อมูล 5 ขั้นตอน: (1) Quiesce คิวเขียน + `PRAGMA wal_checkpoint(TRUNCATE);` + สร้างไฟล์สำรองก่อนอัปเกรด (`rube_pre_migration_v{N}.db.bak`), (2) สั่ง `PRAGMA foreign_keys = OFF;` นอก Transaction, (3) รัน `BEGIN EXCLUSIVE TRANSACTION;` + DDL + ตรวจ `PRAGMA foreign_key_check;` + บันทึก `schema_migrations`, (4) เปิด `PRAGMA foreign_keys = ON;` คืนใน `finally`, และ (5) บันทึก `SCHEMA_MIGRATION_APPLIED` ลง `security_audit_logs`
    - หากเกิดข้อผิดพลาดหรือ `foreign_key_check` ไม่ผ่าน ระบบจะสั่ง `ROLLBACK` อัตโนมัติ (`autoRolledBack = true`) พร้อมเปิด `PRAGMA foreign_keys = ON` คืน 100%
  - **`exportEncryptedUsbBackupWithRingBuffer` (`BACKUP_SVC`)**:
    - เพิ่มระบบกวาดล้างไฟล์ `.part` ที่ค้างจากการดึง USB Flash Drive ออกกลางคัน (`cleanedOrphanedPartFilesCount`) โดยไม่กระทบไฟล์สำรอง `.db.enc` ทั้ง 14 กะใน Ring Buffer
  - **Financial & Accounting Reports Engine (`REPORT_SVC`)**:
    - เพิ่ม `generateShiftZReport` (รายงานปิดกะ Z-Report), `generateAbbSalesTaxReport` (รายงานภาษีขายใบกำกับภาษีอย่างย่อ ABB), `generateInventoryValuationReport` (รายงานมูลค่าสต็อกคงเหลือคำนวณด้วย `roundDivBigInt`), และ `generateMenuGrossMarginAndCogsReport` (รายงานต้นทุนขาย COGS และกำไรขั้นต้นรายเมนูเป็น Basis Points)

#### Squad B: UPS Power-Loss On-Screen Alert Banner (`packages/hal-drivers`)
- **`src/ups/mod.ts` (`UpsPowerHidMonitor`)**:
  - เพิ่ม `getActiveUiAlertBanner` สำหรับส่งสถานะแถบแจ้งเตือนภาษาไทยขึ้นหน้าจอ POS ทันทีเมื่อไฟดับ (`WARNING_ON_BATTERY` พร้อมยืนยันการสั่ง `PRAGMA wal_checkpoint(TRUNCATE);` หรือ `CRITICAL_LOW_BATTERY_LOCK` เมื่อแบตเตอรี่ต่ำกว่าเกณฑ์)

#### Squad C: Financial Reports & Auto-Backup / Air-Gapped Upgrade View (`packages/ui-presentation`)
- **`src/views/reports/FinancialAndBackupReportView.ts` (`FinancialAndBackupReportViewController`)**:
  - รองรับการดึงรายงานทั้ง 4 ประเภท (`getShiftZReportView`, `getAbbSalesTaxReportView`, `getInventoryValuationReportView`, `getMenuCogsAndMarginReportView`)
  - เพิ่ม `closeShiftWithAutoUsbBackup` ปิดกะแบบ Blind Drop พร้อมออกใบ Z-Report และสำรองฐานข้อมูลเข้ารหัสลง USB อัตโนมัติในคำสั่งเดียว
  - เพิ่ม `applyAirGappedSchemaUpgrade` สำหรับอัปเกรดฐานข้อมูลแบบออฟไลน์

#### Squad D: Air-Gapped `.msi` / `.exe` Release Packager & EV Code Signing (`packages/cluster-gateway`)
- **`src/release-packager.ts` (`AirGappedReleasePackager`)**:
  - สร้างและตรวจสอบแพ็กเกจติดตั้ง `RubeStockPOS_3.1.0_x64_AirGapped.msi` พร้อมลายเซ็นดิจิทัล **Hardware Token EV Code Signing (`Authenticode SHA-256` + `RFC 3161 Timestamp`)**, ตรวจสอบความครบถ้วนของ WebView2 Evergreen Offline Bootstrapper และ SQLCipher Bundled Runtime, และบล็อกไฟล์ `.msi` ที่ถูกแก้ไขดัดแปลงทันที
- **`tests/e2e-integration/phase5-production-release-assembly.test.ts`**:
  - ทดสอบประกอบร่างขั้นสุดท้ายครบทั้ง 4 สถานการณ์หลักของเฟสที่ 5 ผ่านครบ **100%**
- **ผลการทดสอบครบสมบูรณ์ทุกเฟส (Phase 0–5: Node.js `28/28 Tests` + Rust `17/17 Tests`)**: ผ่านครบ **100% Pass**

---

### Section 6: Integration Rituals, PR Gatekeeping & 5-Point Hardware-in-the-Loop (HIL) Assembly Checklist

#### Section 6.1: Automated PR Gatekeeping (`scripts/verify-pr-gatekeeping.mjs`)
- **Rule 1 (`Static Analysis สำหรับหน่วยเงิน สต็อก และ i128 Intermediate Math`)**:
  - สแกนไฟล์โค้ดทั้งหมดใน `packages/` (`19` ไฟล์ `.rs` และ `30` ไฟล์ `.ts`) ยืนยันว่าไม่มีการใช้ `f32`/`f64` ใน Rust หรือ `parseFloat()` ใน TypeScript แม้แต่จุดเดียว และบังคับใช้ `round_div_i128` (`i128`) ร่วมกับ `roundDivBigInt` (`BigInt`)
- **Rule 2 (`Contract Compatibility Check`)**:
  - ตรวจสอบความตรงกันของสัญลักษณ์และโครงสร้างข้อมูลระหว่าง `packages/shared-contracts/src/lib.rs` และ `packages/shared-contracts/src/ipc-commands.ts` / `fixed-point.ts` พร้อมเพิ่ม Unit Test `test_shared_contracts_serde_screaming_snake_case_parity` ใน crate `rube-shared-contracts`
- **Rule 3 (`Automated Invariant & Schema Checksum Lock`)**:
  - ยืนยัน SHA-256 Checksum ของสคริปต์ `0001_initial_v3_1_schema.sql` (`866a600d3e5eaf0351712c2e7d3085dc6abd68f39f800a1dc7d7ada1895b8d37`) และรันชุดทดสอบสมการบัญชีครบ 100%

#### Section 6.2: 5-Point Hardware-in-the-Loop (HIL) Assembly Bench (`tests/e2e-integration/section6-hil-assembly-checklist.test.ts`)
- **เพิ่ม `ThermalPrinterSpoolerQueue` (`QUEUE_MGR`) ใน `packages/hal-drivers/src/printer/mod.ts`**:
  - รองรับการเก็บงานพิมพ์ใบเสร็จเข้าคิวอัตโนมัติเมื่อกระดาษหมดหรือฝาเครื่องพิมพ์เปิดขณะกดปิดบิล (`QUEUED_PAPER_OUT_OR_COVER_OPEN`) พร้อมแจ้งเตือนภาษาไทยบนหน้าจอ POS และสั่งพิมพ์ใบเสร็จค้างคิวออกมาเองทันทีเมื่อใส่กระดาษและปิดฝาเครื่องพิมพ์เสร็จ (`setHardwareReadyState(true)`) โดยไม่ตัดสต็อกซ้ำซ้อน
- **ทดสอบและติ๊กผ่านครบทั้ง 5 รายการใน Section 6.2 (`[x] 1..5`)**:
  1. `[x]` คีย์บอร์ดภาษาไทยค้าง + ป้องกันอักษรแรกหลุด (ยิงบาร์โค้ด 10 ชิ้นรวด + บาร์โค้ดตราชั่ง Prefix `20` และ `25`)
  2. `[x]` พิมพ์ใบเสร็จยาว 30 รายการ (ชื่อเมนูภาษาไทยวรรณยุกต์ซ้อน) แบบหั่นแถบ `Chunked GS v 0` (`<= 8 KB`), เตะลิ้นชัก RJ11, และตัดกระดาษอัตโนมัติ
  3. `[x]` กระดาษหมด/เปิดฝาเครื่องพิมพ์กลางคัน (`Spool Queue Resilience`) พิมพ์ใบเสร็จย้อนหลังอัตโนมัติโดยไม่ตัดสต็อกซ้ำ
  4. `[x]` ตรวจสอบสลิป BOT Mini-QR แบบ 2 จังหวะ (แสดงชื่อธนาคาร + 4 ตัวท้าย `TransRef` + ยอดเงินขนาดใหญ่) และบล็อกสลิปซ้ำ (`HTTP 409`)
  5. `[x]` สายแลนจอครัว KDS หลุด 30 วินาทีซิงค์ครบ 100%, โปรโมตเครื่องสำรองกั้น Split-Brain (`READ_ONLY_QUARANTINE`), และดึงปลั๊ก UPS สั่ง `PRAGMA wal_checkpoint(TRUNCATE);` ทันที
- **ผลการทดสอบรวมทั้งโครงการ (Node.js `33/33 Tests` + Rust `18/18 Tests` + PR Gatekeeping `3/3 Rules`)**: ผ่านครบ **100% Pass**

---

### Interactive Full-Stack POS, KDS, Warehouse, BOM, Financial Reports & HIL Bench Desktop/Web Application (`npm start`)

- **`packages/ui-presentation/src/web/index.html` & `packages/ui-presentation/src/server/pos-desktop-server.ts` (`RubePosInteractiveAppServer`)**:
  - สร้างหน้าจอใช้งานจริงแบบโต้ตอบได้ครบทั้ง 6 โมดูลหลักในหน้าเดียวเชื่อมต่อกับ `SqliteReadWritePoolEngine`, `LocalIpcBridge`, และชุดจำลองฮาร์ดแวร์ HAL:
    1. **🛒 หน้าจอขาย POS (Dual-Mode)**: จำลองการยิงปืนสแกนบาร์โค้ดขณะแป้นพิมพ์ค้างภาษาไทย (`< 50ms` First-Char Rollback), บาร์โค้ดตราชั่งน้ำหนัก/ราคา (`Prefix 20` / `25`), ตัวเลือกเสริมคาเฟ่ (`หวานน้อย 50%`, `ไม่หวาน 0%`, `เพิ่มไข่มุก`), คำนวณภาษีมูลค่าเพิ่ม 7% (`INCLUSIVE` / `EXCLUSIVE`), ชำระเงินสด/PromptPay QR พร้อมตรวจสลิป BOT Mini-QR 2 จังหวะ, แสดงตัวอย่างใบเสร็จความร้อน 203-DPI (`Chunked GS v 0`), และปุ่มยกเลิกบิล (`VOID_RETURN`)
    2. **👨‍🍳 จอครัว KDS (Sequence Sync)**: แสดงรายการเครื่องดื่ม/อาหารค้างทำและกดอัปเดตสถานะ (`PREPARING` -> `READY` -> `SERVED`)
    3. **📦 คลังสินค้า & รับของ PO (MAC / Landed Cost)**: ตารางสต็อกคงเหลือ + ต้นทุนถัวเฉลี่ยเคลื่อนที่ (MAC), ปุ่มรับสินค้าเข้าคลังพร้อมปันส่วนค่าขนส่งแฝง (`PO_RECEIVE`), และปุ่มต้มไข่มุกกึ่งสำเร็จรูป (`PRODUCTION_BUILD`)
    4. **🧪 ผูกสูตร BOM DAG & ต้นทุนเมนู**: ตารางโครงสร้างสูตรการผลิตหลายระดับ พร้อมปุ่มทดสอบบล็อกการผูกสูตรวนลูป (`HTTP 422 Circular BOM Dependency`)
    5. **📊 ปิดกะ & รายงานบัญชี 4 มิติ**: แสดง Z-Report, รายงานภาษีขายใบกำกับภาษีอย่างย่อ (ABB), รายงานมูลค่าสต็อกคงเหลือ, รายงาน COGS & กำไรขั้นต้นรายเมนู, และปุ่มปิดกะ Blind Drop พร้อมสำรองฐานข้อมูลลง USB อัตโนมัติ (14-Shift Ring Buffer)
    6. **⚡ จำลองฮาร์ดแวร์ & ความปลอดภัย (HIL Bench)**: สลับโหมดธุรกิจ (`RETAIL` / `HOSPITALITY` / `HYBRID`) พร้อมลายเซ็น `HMAC-SHA256`, จำลองเปิดฝาเครื่องพิมพ์/กระดาษหมด (`Spool Queue Resilience`), และจำลองไฟดับเครื่องสำรองไฟ UPS (`AC_PRESENT = 0` -> `PRAGMA wal_checkpoint(TRUNCATE);`)
- **`scripts/start-pos-app.ts` & `tests/e2e-integration/phase6-interactive-ui-server.test.ts`**:
  - เพิ่มคำสั่ง `npm start` สำหรับเปิดใช้งานระบบผ่านเบราว์เซอร์หรือ WebView2 ที่ `http://127.0.0.1:4173`
  - เพิ่มชุดทดสอบอัตโนมัติ `npm run test:ui-server` ทดสอบ API และหน้าจอครบทุกส่วน ผ่านครบ **100% (`34/34` Node Tests + `18/18` Rust Tests)**

---

## [3.1.1] - 2026-11-06T14:24:45+07:00

### Hardware-in-the-Loop (HIL) Real-World Hardware Simulation & Shift Sequence Hardening

#### Added & Hardened
- **Visual Assets & High-Fidelity UI Desktop Mockups (`docs/assets/ui-desktop-mockup.jpg` & `docs/assets/promo-showcase.png`)**:
  - เพิ่มภาพตัวอย่างจำลองหน้าจอแอปพลิเคชันจริง (High-Fidelity UI Mockup) แสดงผลทั้ง 6 โมดูลหลัก (หน้าขาย POS, สแกนเนอร์ภาษาไทย, คาเฟ่ท็อปปิ้ง, ภาษี ABB VAT 7%, PromptPay QR, และใบเสร็จ 203-DPI Chunked GS v 0) พร้อมภาพ Commercial Counter Showcase
- **`packages/ui-presentation/src/web/index.html` & `packages/ui-presentation/src/server/pos-desktop-server.ts`**:
  - **จำลองการดึงแฟลชไดรฟ์ USB ออกกลางคัน (`simulateYankUsb` / `POST /api/shift/simulate-yank-usb`)**:
    - สร้างไฟล์สำรองข้อมูลชั่วคราวที่เขียนไม่เสร็จ (`.part`) ในโฟลเดอร์สำรองข้อมูล USB เพื่อจำลองพฤติกรรมฮาร์ดแวร์เมื่อผู้ใช้ดึง Flash Drive ออกกะทันหัน
    - ระบบปิดกะรอบถัดไปตรวจจับไฟล์ตกค้างและกำจัดไฟล์ `.part` ทิ้งอัตโนมัติ (`cleanedOrphanedPartFilesCount: 1`) พร้อมเขียนไฟล์สำรองข้อมูลที่สมบูรณ์และหมุนเวียน Ring-Buffer ขนาด 14 กะอย่างปลอดภัย
  - **ระบบปิดกะแบบยอดเงินไม่ตรง (`closeShiftBlindDrop` with Cash Variance)**:
    - รองรับการส่ง `cashVarianceOffsetSatang` เพื่อจำลองกรณีเงินสดขาด/เกินในลิ้นชัก (เช่น เงินขาด 50.00 บาท = `-5000 satang`)
    - ออก Z-Report บันทึกผลต่างเงินสดที่นับได้จริงเทียบกับยอดคาดหวังลงใน `pos_shifts` อย่างแม่นยำ

#### Fixed & Resolved
- **ป้องกันข้อผิดพลาดหมายเลขกะและใบสั่งซื้อซ้ำ (`UNIQUE constraint failed: pos_shifts.shift_number` & `po_records.po_number`)**:
  - แก้ไข `ensureActiveShiftOpen()` และการรับของเข้าคลัง `receivePurchaseOrderWithLandedCosts()` ใน [`pos-desktop-server.ts`](file:///d:/RUBE-STOCK-POS/packages/ui-presentation/src/server/pos-desktop-server.ts) ให้ดึงจำนวนแถวจากฐานข้อมูลจริงมาตั้งต้นเลขกะและเลข PO
  - เพิ่มกลไก While-Try-Catch Increment Retry Loop เมื่อพบข้อผิดพลาด `UNIQUE constraint` ทำให้การรันเซิร์ฟเวอร์ต่อยอดบนฐานข้อมูลเดิม (`rube_pos_live.db`) ไม่เกิดการหยุดชะงักและสร้างกะถัดไป (`SHF-LIVE-003`, `SHF-LIVE-004`) ได้อย่างราบรื่น 100%

#### Verified & Tested (2026-11-06 14:24:45 ICT)
- **การทดสอบเคสฮาร์ดแวร์จริง (HIL Bench Verification 6/6 ผ่านครบ 100%)**:
  1. **Thai Scanner Rollback**: จำลองยิงปืนสแกนเนอร์เร็ว `< 50ms` ขณะค้างภาษาไทย ตรวจจับ `firstCharRollbackCount: 1`, ล้างช่องค้นหา และเพิ่มสินค้าลงตะกร้าถูกต้อง
  2. **Scale Barcodes (Prefix 20 & 25)**:
     - Prefix 20 (`2010045015004`): ถอดรหัสน้ำหนัก 1.500 กก. @ 180.00 บาท/กก. = 270.00 บาท
     - Prefix 25 (`2510045090005`): ถอดรหัสราคา 90.00 บาท คำนวณน้ำหนักได้ 0.500 กก.
  3. **Thermal Printer Spool Queue**: ฝาเปิดขณะชำระเงิน บิลถูกพักเข้าคิว (`QUEUED_PAPER_OUT_OR_COVER_OPEN`), เมื่อปิดฝา ระบบสั่งพิมพ์อัตโนมัติ (`autoFlushedCount: 1`) โดยไม่ตัดสต็อกซ้ำ
  4. **UPS Power-Loss Emergency Checkpoint**:
     - แบตเตอรี่ 65%: ทริกเกอร์ `wal_checkpoint(TRUNCATE)` ซิงค์ข้อมูลลงดิสก์ทันที (`walCheckpointFlushed: true`)
     - แบตเตอรี่ 15%: ล็อกระบบเป็นโหมดอ่านอย่างเดียว (`LOW_POWER_READ_ONLY_LOCK`)
     - ไฟมา 100%: กลับสู่สถานะ `NORMAL_AC_ONLINE` ปกติ
  5. **BOM Cycle Guard**: ปฏิเสธการผูกสูตรวนลูปด้วย `HTTP 422 Unprocessable Entity` ("Circular BOM Dependency detected")
  6. **Yanked USB & Cash Variance Blind Drop**: จำลองดึง USB ทิ้งไฟล์ `.part` และปิดกะเงินสดขาด -50.00 บาท ระบบสร้าง Z-Report บันทึกผลต่าง ลบไฟล์ `.part` ชำรุด และหมุนเวียนไฟล์สำรองข้อมูล 14-Shift Ring Buffer สำเร็จ
- **ผลทดสอบรวมทุกระบบ**:
  - Node.js Test Suite: **34/34 passing (100%)**
  - Rust Cargo Workspace (`cargo test --workspace`): **18/18 passing (100%)**
  - Schema Checksum Verification: **34 Tables, 4 Triggers, SHA-256 Checksum Match**

---

## [3.1.1] - 2026-11-27

### Multi-Country Support (Lao PDR `LA` Phases 1–4), Multi-Currency FX Cash Tender (Phase 5) & Local LAN QR Table Ordering with Captive Portal (Phase 8)

#### Added — Lao PDR (`LA`) Full Country Support (Phases 1–4)
- **Multi-Country Fiscal, Currency & Tax Engine (`packages/shared-contracts/src/currency.ts`, `packages/core-engine/src/runtime/sqlite-engine.ts`)**:
  - รองรับการสลับโปรไฟล์ประเทศ **ไทย (`TH` — THB `฿`, ทศนิยม 2 ตำแหน่ง, VAT 7%)** และ **สปป.ลาว (`LA` — LAK `₭`, ทศนิยม 0 ตำแหน่งสำหรับราคาขายปลีก พร้อมคงความละเอียด Sub-Kip ใน BOM/MAC, อากอน ອມພ 10% / 0%)** โดยไม่แก้ไข `0001_initial_v3_1_schema.sql` (เก็บค่าการตั้งค่าด้วยลายเซ็น `HMAC-SHA256` ใน `store_config`)
  - รองรับนโยบายปัดเศษเงินสดกีบอัตโนมัติ (**LAK Cash Rounding**: ไม่ปัด / ปัดลง `500 ₭` / ปัดลง `1,000 ₭`) พร้อมคงสมการบัญชีและส่วนลดปัดเศษแม่นยำ 100%
  - รองรับรหัสใบกำกับภาษีลาว (`INV-LA-YYYYMMDD-XXXXXX`), ปี ค.ศ. (Gregorian CE) ในเขตเวลา `Asia/Vientiane`, และตัวคูณราคาบาร์โค้ดตราชั่งลาว (`Prefix 25–29` สำหรับ `×100 ₭`, `×1,000 ₭`, `×1 ₭`)
- **Offline Static-to-Dynamic LAOQR / BCEL OnePay & Lao Slip Anti-Fraud (`packages/shared-contracts/src/lao-payment.ts`, `packages/hal-drivers/src/payment/mod.ts`)**:
  - รองรับการนำเข้า Static EMVCo QR ของร้านในเครือ **LAPNet / LAOQR / BCEL OnePay** และแปลงเป็น **Dynamic QR ออฟไลน์ 100%** (อัปเดต `Tag 01=12`, `Tag 53=418`, แทรก `Tag 54` ยอดกีบ, `Tag 58=LA` และคำนวณ `Tag 63 CRC16-CCITT` ใหม่ทุกบิล)
  - ระบบป้องกันสลิปโอนเงินซ้ำด้วยแฮช `SHA-256` ครอบคลุมธนาคารลาว (BCEL, LDB, JDB, APB, Maruhan, Sacombank ฯลฯ) พร้อมนโยบายตรวจสลิป (`STRICT_REF` / `VISUAL_CONFIRM_ALLOWED`)
- **3-Language Offline i18n (`lo` / `th` / `en`), Bundled Lao Fonts & Win32 `KBDLAO.DLL` Scanner (`packages/ui-presentation/src/app/i18n/`, `packages/hal-drivers/src/scanner/mod.ts`, `packages/ui-presentation/src/app/utils/keyboard-digits.ts`)**:
  - ฝังฟอนต์ออฟไลน์ **`@fontsource/noto-sans-lao` (`.woff2` / `.woff`)** ลงใน Production Bundle และ `Setup.exe` โดยไม่ต้องต่ออินเทอร์เน็ต
  - ตั้งค่าเริ่มต้นหน้าจอและใบเสร็จเป็น **ภาษาลาว (`lo`)** อัตโนมัติเมื่อเลือกประเทศ `LA` และสลับ **ລາວ / ไทย / EN** ได้ทันทีบนแถบด้านบน
  - รองรับการแปลงเลขลาว (`໐–໙`) และแป้นพิมพ์ Win32 `KBDLAO.DLL` เข้าสู่ตัวเลขมาตรฐาน พร้อมปุ่มธนบัตรกีบ (`500 ₭` – `100,000 ₭`), ปุ่มพิมพ์ลัด `000`, และการนับเงินปิดกะ Blind Drop สกุลกีบ
  - อัปเกรดตัววาดใบเสร็จและ Z-Report 203-DPI (`thai-canvas-rasterizer.ts` & `packages/hal-drivers/src/printer/mod.ts`) ให้รองรับทั้ง 3 ภาษา (ลาว/ไทย/อังกฤษ) ไม่มีสระลอย

#### Added — Multi-Currency FX Cash Tender (Phase 5: `LAK` + `THB` + `USD`)
- **HMAC-Protected Store FX Rates & Exact BigInt Conversion (`currency.ts`, `sqlite-engine.ts`, `pos-desktop-server.ts`)**:
  - รองรับร้านค้าใน สปป.ลาว รับชำระเงินสดเป็น **บาทไทย (`THB ฿`)** หรือ **ดอลลาร์สหรัฐ (`USD $`)** และคำนวณยอดทอนเป็น **กีบ (`LAK ₭`)** ด้วยคณิตศาสตร์ `BigInt` ไร้ทศนิยมลอย
  - บันทึกอัตราแลกเปลี่ยนร้านค้าลง `store_config` (`fx_rates_json`) พร้อมลายเซ็น `HMAC-SHA256` และบันทึกหลักฐานธุรกรรม FX ลงตารางนิรภัย `security_audit_logs` (`event_type = 'FX_CASH_TENDER'`) โดยเชื่อม `JOIN sales_orders` เพื่อตัดบิลยกเลิก (`VOIDED`) ออกจากรายงานอัตโนมัติ
  - เพิ่มสลับสกุลเงินสดในหน้าชำระเงิน (`PosRegisterWorkspace.tsx`), พิมพ์บรรทัด FX บนใบเสร็จ 203-DPI และใบพิมพ์ซ้ำ, เพิ่มเครื่องนับธนบัตร `THB`/`USD` ในหน้าปิดกะ Blind Drop และส่วนสรุป **Multi-Currency Drawer Breakdown** บนรายงาน Z-Report (`ShiftAndReportsWorkspace.tsx`)

#### Added — Local LAN QR Table Ordering & Captive Portal (Phase 8)
- **Zero-Trust Port Isolation (`packages/ui-presentation/src/server/guest-qr-server.ts`)**:
  - แยกเซิร์ฟเวอร์สำหรับมือถือลูกค้าเป็น `http.Server` อิสระบน **`0.0.0.0:4174`** (**ปิดเป็นค่าเริ่มต้น**, เปิด/ปิดได้แบบ Live ในหน้าตั้งค่า) ขณะที่ระบบ POS หลักยังคงล็อก Loopback **`127.0.0.1:4173`** 100% และบล็อก API ของ POS/Admin บนพอร์ตลูกค้าด้วย `HTTP 403`
  - รองรับ **Captive Portal OS Probe Intercept** (`/generate_204`, `/gen_204`, `/hotspot-detect.html`, `/ncsi.txt`, `/connecttest.txt`, `/redirect`, `/canonical.html` -> `302 /m?captive=1`), **Per-IP Rate Limiting (`HTTP 429`)**, ซ่อนวัตถุดิบ `CAT-RAW` และต้นทุน MAC จาก `GET /api/guest/menu`, และคำนวณราคาออเดอร์ใหม่ฝั่งเซิร์ฟเวอร์ทุกครั้งด้วย `BigInt`
- **Offline Mobile Customer Self-Ordering Web App (`packages/ui-presentation/src/server/guest-menu-html.ts`)**:
  - หน้าเว็บมือถือ Zero-Dependency 3 ภาษา (**ລາວ / ไทย / EN**) ใช้ฟอนต์ `Noto Sans Lao` จากเครื่อง POS โดยตรง ไม่มี CDN ภายนอก
  - รองรับการเลือกหมวดหมู่, เลือกตัวเลือกเสริม **Modifiers** + โน้ตถึงครัว, เลือกโต๊ะ (หรือล็อกโต๊ะอัตโนมัติจาก Signed Table QR), และหน้าติดตามสถานะสดจาก KDS (`รอร้านรับ -> รับออเดอร์แล้ว -> กำลังทำ -> พร้อมเสิร์ฟ`)
- **HMAC-Signed Table Sessions, Cashier Inbox, KDS Integration & Printable Thermal/A4 QR (`qr-ordering.ts`, `QrOrderingInboxPanel.tsx`, `QrOrderingSettingsCard.tsx`, `thai-canvas-rasterizer.ts`, `a4-qr-sheet-printer.ts`)**:
  - แท็บ **"ออเดอร์ QR"** ในหน้าขาย POS พร้อมเสียงกระดิ่ง WebAudio แจ้งเตือนเมื่อมีออเดอร์ใหม่, ปุ่ม **"รับออเดอร์ -> รวมบิลโต๊ะ & ส่งครัว KDS"** (รองรับทั้งโหมด **Cashier Confirm** ค่าเริ่มต้น และ **Auto-Accept เฉพาะ Signed Table QR**), และปุ่มปฏิเสธพร้อมส่งเหตุผลกลับหน้าจอมือถือลูกค้า
  - ข้ามการส่งตั๋วครัว KDS ซ้ำอัตโนมัติ (`skipKdsEnqueue`) เมื่อเช็กบิลโต๊ะที่ส่งเข้าครัวไปแล้ว และยกเลิก Signed Table QR ของโต๊ะนั้นอัตโนมัติทันทีที่ชำระเงินปิดบิล
  - รองรับการพิมพ์ **สลิปเปิดโต๊ะความร้อน 203-DPI (80mm / 58mm)** ที่มีทั้ง **Wi-Fi QR** และ **Signed Table QR** จากหน้า POS รวมถึงหน้า **พิมพ์แผ่นป้าย QR ตั้งโต๊ะ A4 ทุกโต๊ะ** และคู่มือตั้งค่า Captive Portal (MikroTik / OpenWrt / UniFi) + Windows Firewall ในหน้าตั้งค่าระบบ

#### Verified & Tested (2026-11-27)
- **TypeScript (`npx tsc --noEmit`)**: **0 errors**
- **PR Gatekeeping (`npm run verify:pr-gatekeeping`)**: **3/3 Rules PASSED** (Zero `f32`/`f64`/`parseFloat` ทั่ว 19 Rust files & 49 TS files, Contract Parity, SQLite Schema SHA-256 `866a600d3e5eaf0351712c2e7d3085dc6abd68f39f800a1dc7d7ada1895b8d37` คงเดิม 100%)
- **Automated Node.js E2E & Invariant Suite (`npm test`)**: **50/50 tests PASSED (0 failed)** — เพิ่ม `tests/e2e-integration/phase7-lao-country-support.test.ts` (8 tests) และ `tests/e2e-integration/phase8-local-qr-ordering.test.ts` (2 comprehensive suites)
- **Rust Workspace & Tauri Native Tests (`cargo test`)**: **23/23 tests PASSED (0 failed)**
- **UI/UX & Offline Audit**: **0 violations** (Zero CDN, Zero `#80868b`, Zero `shadow-*`, Zero `window.alert/confirm/prompt`)
- **Windows Installer Build (`npm run build:installer`)**: สร้าง `dist-installer/RubeStockPOS_3.1.1_x64_Setup.exe` (`46,904,832` bytes) สำเร็จพร้อมฟอนต์ลาวออฟไลน์ครบชุด

---

## [3.1.1] - 2026-11-28

### NFC Tag Table Ordering (NDEF URI & WFA WSC), Local QR Ordering v2 Hardening & Barcode Label Printing System

#### Added — NFC Tag Table Ordering Integration (`NTAG213` / `NTAG215` / `NTAG216`)
- **Pure Offline NDEF URI & Wi-Fi WSC Encoders (`packages/shared-contracts/src/qr-ordering.ts`)**:
  - เพิ่มโครงสร้างข้อมูลและค่าปรับตั้งแบบ Additive/Optional-Safe บน `QrOrderingConfigDto` (`nfcEnabled`, `nfcTagMode`: `'STATIC_TABLE' | 'SIGNED_SESSION'`, `nfcRecordLayout`: `'URI_ONLY' | 'WIFI_WSC_ONLY' | 'URI_AND_WIFI_WSC'`, `nfcChipType`: `'NTAG213' | 'NTAG215' | 'NTAG216'`) โดยคงชื่อตัวแปร พอร์ต และพฤติกรรม `buildTableMenuUrl` เดิมไว้ครบ 100%
  - เพิ่มฟังก์ชัน `buildTableNfcUrl`, `buildWifiWscCredentialBytes` (เข้ารหัสไบนารี TLV ตามมาตรฐาน Wi-Fi Alliance Simple Configuration `application/vnd.wfa.wsc` สำหรับ Android Tap-to-Join Wi-Fi), `encodeNdefUriRecordSpec` (บีบอัด Prefix `0x03` `"http://"`), `encodeNdefMimeRecordSpec`, `encodeNdefMessageBytes`, `wrapNdefInType2TlvBytes` และ `buildNfcTableTagPackage` พร้อมตรวจขนาด EEPROM (`137 / 492 / 872` Bytes)
- **Zero-Trust NFC Routing & POS Endpoint (`guest-qr-server.ts`, `guest-menu-html.ts`, `pos-desktop-server.ts`, `sqlite-engine.ts`)**:
  - รองรับพารามิเตอร์ `?via=nfc` และ `entryChannel: 'NFC'` บนหน้าเมนูมือถือ Port `4174` (แสดงป้าย `NFC Tap` 3 ภาษา `lo`/`th`/`en` และบันทึกช่องทางลง `GuestOrderRecordDto` / `GuestServiceCallDto` ใน `store_config` โดยไม่แก้ Schema Migration)
  - เพิ่ม Endpoint เฉพาะ Loopback Port `4173` (`GET /api/qr-ordering/nfc-tags`) สำหรับเตรียมแพ็กเกจเขียนแท็กทุกโต๊ะ พร้อมบล็อก `/api/qr-ordering/*` บนพอร์ต `4174` ด้วย `HTTP 403` และคงการปกป้องรหัส Wi-Fi ไม่ให้หลุดออกไปฝั่งลูกค้า
- **POS NFC Settings, Web NFC Writer & A4 Sticker Zone (`QrOrderingSettingsCard.tsx`, `QrOrderingInboxPanel.tsx`, `web-nfc-writer.ts`, `a4-qr-sheet-printer.ts`)**:
  - เพิ่ม **Web NFC Writer (`NDEFReader`)** ใน `packages/ui-presentation/src/app/utils/web-nfc-writer.ts` สำหรับเขียนแท็ก NFC โดยตรงจากแท็บเล็ต Android Chrome พร้อม **Bridge QR**, **Copy URL**, และ **Export CSV / NDEF JSON** สำหรับเครื่อง Windows POS และแอปเขียนแท็ก NFC Tools
  - แสดง Badge `NFC Tap` ในคิวรับออเดอร์แคชเชียร์ / `TableQrSlipModal` และเพิ่มกรอบจุดติดสติ๊กเกอร์ NFC (`TAP NFC`) บนแผ่นป้ายตั้งโต๊ะ A4 ควบคู่กับ Wi-Fi QR และ Table QR เดิม (รองรับ iOS Safari URI + Wi-Fi QR และ Android WSC + Captive Portal)

#### Added & Hardened — Local QR Ordering v2 & Barcode Label Printing System
- **Local QR Table Ordering v2 Hardening (`Phase 8C–8E`)**:
  - รองรับ `clientSubmissionKey` Idempotency ป้องกันการกดส่งออเดอร์ซ้ำ, ตรวจความถูกต้องของ Modifier Groups และ Cumulative BOM Stock Deduction แบบเรียลไทม์, Tracking Token Privacy (`token`), คำขอ **Call Staff / Request Bill** พร้อมหน้ารับทราบของแคชเชียร์, และ Per-Line `skipKds` Deduplication เพื่อไม่ให้บิลรวมโต๊ะยิงตั๋วครัวซ้ำเมื่อชำระเงิน
  - ปรับปรุง Per-IP Sliding-Window Rate Limiter และ Bounded FIFO Tracking Map พร้อมล็อกสถานะ `SETTLED` เมื่อเช็กบิลโต๊ะสำเร็จ
- **Barcode Label Printing System (`Phase 9`, `barcode-printing.ts`, `barcode-label.ts`, `barcode-label-renderer.ts`, `BarcodeLabelPrintWorkspace.tsx`)**:
  - เพิ่มระบบออกแบบและพิมพ์สติ๊กเกอร์บาร์โค้ด (`EAN-13`, `EAN-8`, `Code 128`, Weight/Price-Embedded Scale EAN-13) รองรับเครื่องพิมพ์ **TSPL2**, **ZPL II**, และ **ESC/POS** พร้อมพรีวิว 203-DPI และบันทึกการตั้งค่าข้ามเครื่อง (`store_config`)

#### Fixed & Hardened — NFC Tag Table Ordering & Guest Captive Portal (`/boost`)
- **NDEF / WFA WSC Binary & Host Sanitization (`packages/shared-contracts/src/qr-ordering.ts`, `packages/ui-presentation/src/server/guest-qr-server.ts`)**:
  - เพิ่ม `encodeUtf8TruncatedAtCharBoundary` ตัดข้อความ Wi-Fi SSID (`32 B`) และ Password (`64 B`) ตรงขอบ character codepoint ป้องกันตัวอักษรไทย/ลาวแตกกลาง UTF-8
  - บังคับรหัสผ่าน `WPA >= 8` ตัวอักษร/ไบต์ใน `buildWifiWscCredentialBytes` (มิฉะนั้นคืน `Uint8Array(0)` เพื่อ fallback เป็น `URI_ONLY`), รองรับ prefix URI แบบ case-insensitive (`HTTP://`/`HTTPS://`/`WWW.`) ใน `encodeNdefUriRecordSpec` และเพิ่ม `sanitizeHostOverride` ตัด scheme/path/query/`:port` พร้อมวงเล็บ `[IPv6]`
- **CSS Theme Tokens & POS UI Controls (`packages/ui-presentation/src/app/styles.css`, `QrOrderingSettingsCard.tsx`, `QrOrderingInboxPanel.tsx`, `csv-exporter.ts`)**:
  - เพิ่ม `@theme` tokens (`--color-danger`, `--color-danger-soft`, `--color-surface-2`) ให้คลาสเตือนภัยใน UI คอมไพล์ลงไฟล์ CSS จริง
  - ปรับ `QrOrderingSettingsCard` ให้พรีวิวและคำสั่ง Firewall อัปเดตตาม Host/Port ในฟอร์ม, รีเซ็ตฟอร์มหลังบันทึก idempotent (`applyConfigToForm`), เพิ่มคำเตือนโหมด `STATIC_TABLE` / `SIGNED_SESSION` / Wi-Fi WSC, ป้องกันเขียน Web NFC ซ้อนพร้อมกัน, ยกเลิก `AbortController` เมื่อปิด/สลับสาขา และ Export NFC CSV ด้วย `downloadUtf8BomCsv` (`\uFEFF` + formula-safe escaping)
  - ปรับ `TableQrSlipModal` ให้แสดงเครื่องมือ NFC สำหรับ `STATIC_TABLE` ได้โดยไม่ต้องรอเปิดรอบโต๊ะ, ซิงค์สถานะโต๊ะ/รอบโต๊ะแบบ synchronous + `sessionOverride` แก้ปัญหาค้าง 1 เฟรมและให้ SSR ถูกต้อง
- **Web NFC Writer, A4 QR Printer, Guest Captive HTML & RBAC (`web-nfc-writer.ts`, `a4-qr-sheet-printer.ts`, `guest-menu-html.ts`, `pos-desktop-server.ts`)**:
  - รองรับ `globalThis.atob`, `isSecureContext === false`, external `AbortSignal` และแปล error timeout เป็นภาษาไทยใน `web-nfc-writer.ts`
  - แยก `renderA4TableQrCardsHtml` พร้อมส่งต่อ `outletId`, ใช้ `input.baseUrl` สำหรับโต๊ะที่มี session, เพิ่มแถบเตือนความจุชิปล้นและคำแนะนำ `WIFI_WSC_ONLY` บนแผ่นป้าย A4
  - แก้ `Copy Link` ใน Captive Portal (`URL.searchParams.delete('captive')` + fallback `document.execCommand('copy')` บน HTTP LAN), จับคู่ `tableSelect` แบบ case-insensitive, ล็อกการสั่งอาหารเมื่อ Token หมดอายุหรือปิด Walk-in, ปกปิด `wifiPassword`/`wifiQrPayload` สำหรับบทบาท `KITCHEN`/`WAREHOUSE` และแมป `HTTP 404`
- **Permanent Unit & E2E Regression Tests (`tests/e2e-integration/phase8-local-qr-ordering.test.ts`)**:
  - เพิ่มชุดทดสอบ `Phase 8G`–`Phase 8L` ครอบคลุม NDEF UTF-8/WPA/SR=0, `web-nfc-writer.ts`, `a4-qr-sheet-printer.ts`, RBAC `401/403/200` ของ `/api/qr-ordering/nfc-tags`, Bootstrap redaction, HTTP `404`, SQLite HMAC tamper fail-closed, Multi-outlet `OUTLET-BR-02` `AUTO_ACCEPT_SIGNED_TABLE` NFC rotation, Guest SPA VM state guards และ React SSR (`Settings` + `TableQrSlipModal`)

#### Verified & Built (2026-11-28)
- **TypeScript (`npx tsc --noEmit -p packages/ui-presentation/tsconfig.json`)**: **0 errors**
- **PR Gatekeeping (`npm run verify:pr-gatekeeping`)**: **3/3 Rules PASSED** (`19 Rust files` & `54 TS files`, SQLite Schema SHA-256 `866a600d3e5eaf0351712c2e7d3085dc6abd68f39f800a1dc7d7ada1895b8d37` คงเดิม 100%)
- **Automated Node.js E2E & Invariant Suite (`npm test`)**: **63/63 tests PASSED (0 failed)** — ครอบคลุม `Phase 8A`–`Phase 8L` (NFC Tag Hardening & SSR) และ `Phase 9` (Barcode Label Printing)
- **Rust Workspace & Tauri Native Tests (`cargo test --workspace` + `src-tauri`)**: **23/23 tests PASSED (0 failed)** (`4` cluster-gateway + `15` core-engine + `1` hal-drivers + `1` shared-contracts + `2` tauri-desktop)
- **Production Vite UI Bundle (`npm run build:ui`)**: **Built cleanly (`index-DS-CIbs2.css` 45,975 bytes, `index-BvRIX9NN.js` 1,437.48 kB)** พร้อมฟอนต์ Noto Sans Lao ออฟไลน์ (`--color-danger`/`--color-surface-2` ครบ, `Zero CDN`, `Zero #80868b`, `Zero shadow-*`, `Zero parseFloat(`)
- **Windows Installer Build (`npm run build:installer`)**: สร้าง `dist-installer/RubeStockPOS_3.1.1_x64_Setup.exe` (`47,058,944` bytes), `dist-installer/RubeStockPOS_3.1.1_x64_AirGapped.msi` (`47,059,258` bytes) และ `dist-installer/RubeStockPOS-DesktopShell.exe` (`9,451,008` bytes) สำเร็จ

---

### Held Bill Protection, Manager PIN Void Override & Complete 3-Language (`lo` / `th` / `en`) Localization

#### Added & Hardened — Held Bill Protection & Non-Destructive Manager Void Override (`Phase 8M`–`8N`)
- **Held Bill Line Locking & Optimistic Concurrency Contracts (`packages/shared-contracts/src/ipc-commands.ts`, `packages/ui-presentation/src/app/types.ts`)**:
  - เพิ่มฟิลด์ `heldLineLocked`, `lockedMinQtyMilli`, `heldBillOriginId`, `kdsDispatched` ใน `HeldBillCartLineDto` (`CartItem`), ขยาย `HeldBillRecordDto` (`version`, `activeClaimToken`, `activeClaimedByUserId`, `activeClaimedByName`, `activeClaimedAtIso`, `linkedGuestOrderIds`, `linkedKdsSalesOrderIds`) และเพิ่ม `heldBillId`, `expectedHeldBillVersion` ใน `CheckoutOrderRequest`
- **SQLite HMAC Fail-Closed Guard, KDS/QR Linking & Atomic Settlement (`packages/core-engine/src/runtime/sqlite-engine.ts`, `packages/cluster-gateway/src/local-ipc-bridge.ts`)**:
  - ปกป้องรายการ `held_bills_${outletId}` ใน `store_config` ด้วย `HMAC-SHA256` (`is_protected = 1`) และเพิ่มเมธอด `listHeldBills`, `upsertHeldBill`, `claimHeldBill`, `releaseHeldBillClaim`, `voidHeldBill`, `voidHeldBillItem` (ไม่แก้ DDL Schema `0001_initial_v3_1_schema.sql`)
  - ป้องกันแคชเชียร์ลบหรือลดจำนวนรายการที่พักบิล/ส่งครัว KDS แล้วโดยพลการ, บังคับอนุมัติด้วยสิทธิ์ `MANAGER`/`OWNER` พร้อมบันทึก `security_audit_logs` (`HELD_BILL_ITEM_VOIDED`, `HELD_BILL_VOIDED`), ยกเลิกตั๋วครัว KDS และ Guest Order ที่เชื่อมอยู่เมื่อ void ทั้งบิล และตรวจ `expectedHeldBillVersion` ตอนชำระเงิน (คืน `HTTP 409` เมื่อมีออเดอร์ QR แทรกเข้ามาเปลี่ยนเวอร์ชัน)
- **HTTP Endpoints, POS Register Recall & Void Authorization Modal (`pos-desktop-server.ts`, `pos-transport.ts`, `VoidOrderAuthModal.tsx`, `PosRegisterWorkspace.tsx`)**:
  - เพิ่ม Endpoints `POST /api/pos/held-bills/claim`, `/release`, `/void-item`, `/void` ร่วมกับ Guard บน `/api/pos/held-bills` และ `/api/pos/checkout` (`X-Rube-Override-Token` / `HTTP 403` / `HTTP 409`)
  - อัปเกรด `PosRegisterWorkspace` ให้เรียกบิลคิดเงินแบบ **Non-Destructive Claim** พร้อมตัวเลือก Force Takeover, ปุ่มวางกลับเข้าบิลพัก, ปุ่มซิงค์ออเดอร์ QR ล่าสุด, ป้ายสถานะ `ส่งครัว KDS` / `บิลพัก` และเปิด `VoidOrderAuthModal` (`HELD_BILL_ITEM_VOID` / `HELD_BILL_VOID`) เมื่อลดจำนวนต่ำกว่ายอดเดิมหรือยกเลิกบิลพักทั้งใบ

#### Fixed & Completed — 3-Language UI (`lo` / `th` / `en`) & Server Error Localization (`Phase 8O`)
- **Strict TypeScript `enText`, Locale State Sync & App Shell (`i18n/translations.ts`, `i18n/index.tsx`, `pos-transport.ts`, `App.tsx`)**:
  - บังคับพารามิเตอร์ `enText: string` บน `pick(...)` และ `pickLocaleText(...)` แทน fallback `?? thText` เพื่อตรวจจับข้อความขาดภาษาอังกฤษตั้งแต่ตอน compile
  - ซิงค์ `document.documentElement.lang` / `document.title` ตาม `effectiveLocale`, ส่ง Header `X-Rube-Locale` ไปกับทุกคำขอ HTTP และแก้บั๊ก `overrideLocale` ให้บันทึกตาม `updateUiLocale` หลังปลดล็อก PIN, ล้าง override เมื่อกดบันทึกในหน้าตั้งค่า (`onClearLocaleOverride`) และคง `'en'` เมื่อสลับประเทศ (`TH` ↔ `LA`)
- **HTTP Backend & Guest QR Server Localization (`server/server-error-i18n.ts` [NEW], `pos-desktop-server.ts`, `guest-qr-server.ts`)**:
  - เพิ่ม `server-error-i18n.ts` (`resolveRequestLocale`, `localizeServerMessage`) แปลข้อความ Error/Warning ฝั่งเซิร์ฟเวอร์ (`401`, `403`, `404`, `409`, `423`, `429`, `simulate-yank-usb`, `backupWarningThai`) ตาม `X-Rube-Locale`, `?lang=` หรือ `uiLocale` พร้อมรองรับ `X-Rube-Locale` ใน CORS `Access-Control-Allow-Headers`
- **Complete 14-Component + Utility Trilingual Coverage (`UiPrimitives.tsx`, `utils/*.ts`, Workspaces & Modals)**:
  - แปล `ConfirmDialog`, `rbac.ts`, `profile-domain.ts`, `web-nfc-writer.ts`, `image-helper.ts`, `camera-barcode-decoder.ts`, และหน้าจอทั้งหมด 14 คอมโพเนนต์หลักร่วมกับ `TableQrSlipModal` (`PosRegisterWorkspace`, `VoidOrderAuthModal`, `QrOrderingInboxPanel`, `QrOrderingSettingsCard`, `PinLockModal`, `KdsWorkspace`, `BarcodeCameraScannerModal`, `HilSimulatorDrawer`, `FirstRunWizardModal`, `SystemSettingsWorkspace` — แก้ตัวอักษรไทย `ก` ปะปนในคำลาว `ຍົกເລີກແກ້ໄຂ` และเปลี่ยนวันที่เป็น `dateTime(...)`, `BomStudioWorkspace`, `BarcodeLabelPrintWorkspace`, `ShiftAndReportsWorkspace`, `WarehouseWorkspace`)
- **Automated Regression Tests (`phase6-interactive-ui-server.test.ts`, `phase8-local-qr-ordering.test.ts`)**:
  - อัปเดต `HOLD-RACE-001` และเพิ่ม `Phase 8M`–`Phase 8O` ครอบคลุม E2E บิลพัก, TypeScript AST zero-Thai-leakage audit ทั่ว `src/app/`, React 19 SSR ทุกหน้าจอในโหมด `'lo'` / `'en'` และทดสอบ HTTP server error localization จริง

#### Verified & Built (2026-11-28 — Held Bill Protection & 3-Language i18n Release)
- **TypeScript (`npx tsc --noEmit -p packages/ui-presentation/tsconfig.json`)**: **0 errors**
- **PR Gatekeeping & Schema (`npm run verify:pr-gatekeeping`, `npm run verify:schema`)**: **PASSED** (`19 Rust files`, `55 TS files`, 34 Tables, 4 Triggers, Schema SHA-256 `866a600d3e5eaf0351712c2e7d3085dc6abd68f39f800a1dc7d7ada1895b8d37`)
- **Automated Node.js E2E & Invariant Suite (`npm test`)**: **66/66 tests PASSED (0 failed)** (`HOLD-RACE-001`, `Phase 8M`–`8O` ครบทุกชุด)
- **Rust Workspace & Tauri Native Tests (`cargo test --workspace` + `src-tauri`)**: **23/23 tests PASSED (0 failed)** (`4` cluster-gateway + `15` core-engine + `1` hal-drivers + `1` shared-contracts + `2` tauri-desktop)
- **Production Vite UI Bundle (`npm run build:ui`)**: `dist/assets/index-CFQGwK-1.css` (`46.33 kB`), `dist/assets/index-BvBTJRlW.js` (`1,577.53 kB`), `3.96s` (`1906` modules)
- **Windows Installer Build (`npm run build:installer`)**: สร้าง `dist-installer/RubeStockPOS_3.1.1_x64_Setup.exe` (`47,219,200` bytes), `dist-installer/RubeStockPOS_3.1.1_x64_AirGapped.msi` (`47,219,514` bytes), `dist-installer/RubeStockPOS-DesktopShell.exe` (`9,480,192` bytes) และ `dist-installer/RubeStockPOS_3.1.1_x64_AirGapped.manifest.json` (`offlineVerificationPassed: true`) สำเร็จ

---

## [3.1.1] - 2026-11-29

### Held-Bill Protection Hardening, Barcode Label Fixes, Edge-Case Resilience & Live E2E Verification (`H1`–`H5`, `M1`–`M4`, `L1`–`L7`)

#### Fixed & Hardened — Phase 1 High-Severity Issues (`H1`–`H5`)
- **Anchored HTTP Status Parsing (`H1` — `http-error-status.ts` [NEW], `pos-desktop-server.ts`, `guest-qr-server.ts`, `PosRegisterWorkspace.tsx`)**:
  - เพิ่มตัวแยกโค้ดสถานะ `extractHttpStatusCodeFromErrorMessage` ด้วย Regex แบบ anchored `/^HTTP\s+(400|401|403|404|409|413|422|423|429|503)\b/` แทนการใช้ `.includes('401'/'403'/'409')` เพื่อป้องกันข้อความ error ที่มีตัวเลขพ่วงทำให้แคชเชียร์หลุด Logout ผิดพลาด
- **Lifted Held-Bill Lifecycle & Active Claim Cleanup (`H2` — `App.tsx`, `types.ts`, `PosRegisterWorkspace.tsx`)**:
  - ยก State ของบิลพักที่กำลังแก้ไข (`activeHeldBill`, order/tax/discount metadata) ขึ้นไว้ที่ `App.tsx` เพื่อให้สลับแท็บหรือสลับภาษา (`lo`/`th`/`en`) ได้โดยข้อมูลไม่สูญหาย พร้อมคืนสิทธิ์ Claim / เก็บ State เรียบร้อยเมื่อล็อกจอ, สลับสาขา, สลับพนักงาน, หรือ Session หมดอายุ
- **Strict `claimToken` & Two-Pass 1-to-1 Held Line Matching (`H3`, `H4` — `sqlite-engine.ts`, `ipc-commands.ts`, `pos-transport.ts`, `pos-desktop-server.ts`)**:
  - ส่งต่อและบังคับตรวจสอบ `heldBillClaimToken` ข้ามทั้ง `checkoutSalesOrder`, `upsertHeldBill`, และ `releaseHeldBillClaim` เพื่อป้องกันสองเครื่องแย่งแก้ไขหรือเช็กบิลโต๊ะเดียวกันพร้อมกัน (`HTTP 409`)
  - อัปเกรดอัลกอริทึมจับคู่บรรทัดบิลพักเป็น Two-Pass 1-to-1 Matching (`usedPrevIndices`) ป้องกันรายการเมนูเดียวกันที่มีตัวเลือก/โน้ตต่างกันถูกล็อกสลับบรรทัด
- **Scale Barcode Qty Preservation, Unavailable Lines & Stale-Catalog Sync (`H5` — `PosRegisterWorkspace.tsx`, `server-error-i18n.ts`)**:
  - เพิ่ม `applyManualQtyToCartLines`, `mergeReconciledCartWithLocalAdditions`, และคงรายการที่ถูกระงับ/ลบตัวเลือกเสริม (`ITEM_INACTIVE` / `MODIFIER_DELETED`) ไว้ให้ Manager PIN Void ใน `reconcileCartFromHeldBill`
  - เพิ่ม reactive `useEffect` ซิงค์ `unavailableReason` ทันทีเมื่อ `bootstrap.catalogDetailed` อัปเดตหลังกด Recall, ป้องกันเปิด Checkout Modal ผ่าน `getUnavailableCartWarning`, สั่ง `void onRefreshState()` เมื่อเจอ `409`/สินค้าถูกปิดขาย, และเพิ่มคำแปลภาษาลาวสำหรับ `HTTP 409 Variant ... is inactive or deleted`

#### Fixed & Hardened — Phase 2 Medium, Low & Edge Cases (`M1`–`M4`, `L1`–`L7`)
- **QR-to-KDS Void Exclusion from Reports & Receipt Sequence (`M1` — `sqlite-engine.ts`)**:
  - คัดกรองแถว `SO-QRKDS-%` ออกจากการนับเลขลำดับใบเสร็จใน `checkoutSalesOrder`, `generateShiftZReport`, `generateAbbSalesTaxReport`, และ `listRecentSalesOrders` ขณะที่ยังอัปเดตสถานะเป็น `'VOIDED'` ใน `voidAndCleanupHeldBillOnDb` เพื่อบล็อกการ Bump ตั๋วที่ถูกยกเลิกด้วย `HTTP 409`
- **Modal Persistence Across UI Locale Switches & Passive Held-Bill Polling (`M2`, `M3` — `VoidOrderAuthModal.tsx`, `BarcodeCameraScannerModal.tsx`, `PosRegisterWorkspace.tsx`)**:
  - คง Manager PIN, ตัวเลือกเหตุผล และหมายเหตุใน `VoidOrderAuthModal` รวมถึงสถานะ error/stream ของกล้องใน `BarcodeCameraScannerModal` ข้ามการสลับภาษา `lo`/`th`/`en`
  - เพิ่ม Polling รายการ Held Bills แบบเงียบทุก 5 วินาทีใน `PosRegisterWorkspace` เพื่อซิงค์จำนวนบิลพักระหว่างเครื่องในร้าน
- **100 Held-Bill Capacity Guard & Laos `LAK` Cash Rounding Audit Split (`L5`, `L6` — `sqlite-engine.ts`, `pos-desktop-server.ts`, `PosRegisterWorkspace.tsx`, `types.ts`)**:
  - เพิ่ม `MAX_HELD_BILLS_PER_OUTLET = 100` และ `assertNewHeldBillCapacity` (คืน `HTTP 409` เมื่อเกิน 100 บิลพักโดยไม่ตัดข้อมูลเก่าทิ้งแบบเงียบๆ)
  - บันทึกและดึงคืน `cashRoundingDiscountSatang` ผ่าน `'CASH_ROUNDING_DISCOUNT'` ใน `security_audit_logs` เพื่อแยกส่วนลดจากผู้ใช้ (`Discount`) ออกจากยอดปัดเศษเงินสด (`Cash Rounding`) ทั้งในประวัติและ `POST /api/pos/reprint`
- **BOT Mini-QR Slip & Server Error Localization (`L7` — `server-error-i18n.ts`, `pos-desktop-server.ts`)**:
  - แปลข้อความตรวจสอบสลิป BOT Mini-QR, `bankDisplayNameThai` และ `visualPromptThai` เป็นภาษา `lo`/`en` ครบถ้วนไม่มีภาษาไทยปนใน `POST /api/pos/verify-slip-step1`
- **Barcode Label Printing, 203-DPI Collision Guard & SSRF Validation (`M4`, `L1`–`L4` — `BarcodeLabelPrintWorkspace.tsx`, `WarehouseWorkspace.tsx`, `barcode-label-renderer.ts`, `barcode-label.ts`, `pos-desktop-server.ts`)**:
  - **`L1`**: เพิ่ม `filterBarcodePresetsForTargetMode` และคอมโพเนนต์ร่วม `BarcodeHardwareTargetFields` ใน `QuickBarcodePrintModal` เพื่อแสดงเฉพาะ Preset แบบ `THERMAL_LABEL` พร้อมช่องตั้งค่า USB/LAN IP/TCP Port/TSPL Gap
  - **`L2`**: เพิ่มขอบเขต `maxUpperBottomY` ในตัววาด `QR_CODE` 203-DPI เพื่อป้องกันข้อความด้านบนทับราคาด้านล่างบนฉลาก `32×25mm`
  - **`L3`**: เพิ่ม `getBarcodeQueueEntryKey` และ `upsertBarcodeQueueEntry` ใช้คีย์ผสมแยกรายการบาร์โค้ดชั่งน้ำหนักที่ต่างน้ำหนัก/ราคาบนสินค้าเดียวกัน
  - **`L4` / `M4`**: บังคับ `validatePrinterTcpTarget` ใน `saveBarcodeLabelConfig` กัน SSRF ไปยัง `127.0.0.1` หรือพอร์ตภายใน (`4173`), รักษาค่า `gapMm = 0` (`Number.isFinite`), ตัด `/ <unit>` ออกเมื่อราคาเป็นศูนย์, ปฏิเสธ `copies` ที่ไม่ถูกต้องด้วย `HTTP 400`, และขยายขีดจำกัด `ESCPOS_RECEIPT_PRINTER` Batch Payload เป็น `500` ดวง

#### Removed
- **Legacy Documentation Assets (`docs/assets/`)**: ลบไฟล์ภาพตัวอย่างเดิม `promo-showcase.jpg`, `promo-showcase.png`, และ `rube_pos_ui_mockup.jpg` ตามสถานะการทำงานบน branch `verify_code_barcode_tests`

#### Verified & Tested (2026-11-29)
- **TypeScript (`npx tsc --noEmit -p packages/ui-presentation/tsconfig.json`)**: **0 errors**
- **PR Gatekeeping & Schema (`npm run verify:pr-gatekeeping`, `npm run verify:schema`)**: **PASSED** (`19 Rust files`, `56 TS files`, 34 Tables, 4 Triggers, Schema SHA-256 `866a600d3e5eaf0351712c2e7d3085dc6abd68f39f800a1dc7d7ada1895b8d37` คงเดิม)
- **Permanent Regression Suites (`Phase 8P`, `Phase 8Q`, `Phase 9.4`)**:
  - `npm run test:barcode`: **4/4 passed**
  - `npm test`: **69/69 passed** across **8 suites**
- **Rust Workspace & Tauri Check (`cargo test --workspace` & `cargo check --manifest-path src-tauri/Cargo.toml`)**: **21/21 workspace unit tests passed** (`4` cluster-gateway + `15` core-engine + `1` hal-drivers + `1` shared-contracts) และ `src-tauri` check ผ่าน
- **Vite Production Build (`npm run build:ui`)**: `1,906` modules built cleanly
- **Live Interactive E2E (`npm start` on Chrome DevTools, `http://127.0.0.1:4173`)**: ทดสอบใช้งานจริงครบทุกเคส **`H1`–`H5`, `M1`–`M4`, `L1`–`L4`, `L6`, `L7`** (ส่วน `L5` เพดาน 100 บิลพักตรวจผ่าน `Phase 8Q` HTTP server integration test) โดยไม่พบ uncaught JS console errors

---

### Guest Mobile Self-Ordering UX/UI Upgrade, Per-Item Modifier Bindings & Cross-Device Table Bill Sync (`Phase 8R`)

#### Added & Improved
- **Per-Item Modifier Group Bindings (`ipc-commands.ts`, `qr-ordering.ts`, `sqlite-engine.ts`, `pos-transport.ts`, `WarehouseWorkspace.tsx`, `PosRegisterWorkspace.tsx`, `server-error-i18n.ts`)**:
  - เพิ่ม `modifierGroupIds` บน `ItemVariantDto` และ `GuestMenuItemDto` พร้อมตัวช่วยจัดการ `readExplicitModifierItemSetOnDb`, `writeExplicitModifierItemSetOnDb`, `readItemModifierBindingsMapOnDb`, `resolveItemModifierGroupIdsOnDb` ใน SQLite Engine โดยไม่เปลี่ยน DDL Schema Checksum (`866a600d...`)
  - บังคับตรวจสิทธิ์ตัวเลือกเสริมรายเมนูใน `validateModifierSelectionsOnDb(..., itemId)` (คืน `HTTP 400` และแปลภาษา `lo`/`en` ผ่าน `server-error-i18n.ts` เมื่อส่งตัวเลือกที่ไม่ได้ผูกกับเมนูนั้น)
  - เพิ่มโหมดเลือกผูกตัวเลือกเสริม (`Auto` vs `Custom Selection`) ในหน้าสร้าง/แก้ไขสินค้าของ `WarehouseWorkspace` พร้อม checkbox **`Require at least 1 option before ordering (Required)`** (`modGroupRequired`) ตอนสร้างกลุ่มตัวเลือกเสริม และใช้ตัวช่วย `resolveVariantModifierGroups` ร่วมกันทุกจุดใน `PosRegisterWorkspace` (รวมถึงแก้แท็ก JSX ปิดค้างในตารางตัวเลือกของตะกร้าขาย)
- **Zero-Trust Cross-Device Table Bill Summary Sync (`qr-ordering.ts`, `sqlite-engine.ts`, `local-ipc-bridge.ts`, `guest-qr-server.ts`)**:
  - เพิ่ม `GuestTableBillSummaryDto`, `computeHeldBillLineTotalSatang`, และ `getGuestTableBillSummary` (ตรวจ `verifyTableQrTokenOnDb` HMAC session nonce อย่างเข้มงวด, รวมยอดบิลพัก + ออเดอร์ QR + รายการที่พนักงานเพิ่มเอง `POS_STAFF`, และไม่ส่งคืน `trackingToken`)
  - เปิด Endpoint `GET /api/guest/table-orders` (จำกัด rate limit, คืน `HTTP 403` ทันทีเมื่อ session ไม่ถูกต้อง/หมดอายุ/ถูกเช็กบิลแล้ว) และแนบ `tableBillSummary` ตั้งต้นมากับ `GET /api/guest/menu` สำหรับโทเคนโต๊ะที่ถูกต้อง
- **Offline Guest Mobile Self-Ordering Web App (`guest-menu-html.ts`, `index.html`)**:
  - ปรับโทนสีและเลย์เอาต์มือถือออฟไลน์ 100% เป็น Emerald/Teal (`#0d9488` / `#0f766e` CTA, ฟอนต์ท้องถิ่น `/fonts/noto-sans-lao-*.woff2`, SVG ไอคอน, `<link rel="icon" href="data:," />` ทั้งหน้ามือถือและเดสก์ท็อป)
  - เพิ่ม Sticky Control Band (`#stickyNavBand` + แถบหมวดหมู่ `#catStrip` + `#searchInput` พร้อมปุ่มล้างคำค้น), ปุ่ม `Call Staff` / `Request Bill` แบบกดยืนยัน 2 ครั้ง + cooldown 15 วินาที, 1-tap quick-add (`+`) และ `- qty +` บนการ์ดเมนูที่ไม่มีตัวเลือก, และการบันทึกตะกร้าใน `localStorage` (`rube_guest_qr_cart_v1`)
  - ใช้ `<dialog closedby="any">` (`openDialogSheet`/`closeDialogSheet`) พร้อม Safari `pointerdown`/`pointerup` light-dismiss fallback, `@starting-style`/`allow-discrete`/`data-closing`, และวาง `#itemSheetAlert` / `#cartSheetAlert` ภายใน top-layer เพื่อไม่ให้ alert โดน backdrop บัง
  - ปรับจูนจากการทดสอบสดบนมือถือ `375×812`: คง DOM identity ของปุ่มข้ามรอบ poll ทุก 4 วินาที (`lastRenderSigs`), ขยาย touch target `@media (pointer: coarse)` เป็น `>= 44×44px` พร้อม wrap `.card-stepper` บนการ์ดแคบไม่ให้ล้นจอ, รองรับ `?lang=` ทั้งฝั่ง SSR (`/m`) และ Client JS, แสดงกราฟีมภาษาไทย/ลาวบน Avatar (`firstGraphemes`), และแสดงชื่อตัวเลือกเสริมในรายการ `POS_STAFF` ของ `Table Bill Summary`

#### Verified & Tested (2026-11-29 — Guest Mobile UX & Table Sync)
- **TypeScript (`npx tsc --noEmit -p packages/ui-presentation/tsconfig.json`)**: **0 errors**
- **PR Gatekeeping & Schema (`npm run verify:pr-gatekeeping`, `npm run verify:schema`)**: **PASSED** (`866a600d3e5eaf0351712c2e7d3085dc6abd68f39f800a1dc7d7ada1895b8d37`)
- **Automated Regression Tests (`Phase 8R` + `Phase 8O`)**:
  - `npm run test:qr`: **18/18 passed**
  - `npm test`: **70/70 passed** across **8 suites**
- **Production Vite UI Build (`npm run build:ui`)**: `1,906` modules (`4.42s`)
- **Rust Workspace & Tauri Check (`cargo test --workspace` & `cargo check --manifest-path src-tauri/Cargo.toml`)**: **21/21 passed** *(ไม่มีการแก้ไขไฟล์ Rust หลังการรันล่าสุด)*
- **Live Chrome DevTools E2E (`npm start` ที่ `375×812` Touch Emulation, Pass 1 & Pass 2)**: ทดสอบ Desktop POS + Phone A + Phone B ข้ามอุปกรณ์จริงครบถ้วน พบ **0 console errors**, **0 `/favicon.ico` 404**, ปุ่มทุกจุดใน `@media (pointer: coarse)` วัดได้ `>= 44×44px`, `scrollWidth === innerWidth` (`375/375`), `DOM identity` คงเดิมข้ามรอบ poll 5 วินาที, รองรับ `?lang=lo`/`?lang=en` ทันทีตอนโหลด, และการตรวจตัวเลือกบังคับใน `<dialog>` รวมถึง `Table Bill Summary` ข้ามเครื่องทำงานถูกต้อง

---

## [3.1.2] - 2026-12-02

### Deep Security, Checkout Split-Tender, Shift Blind-Drop, BOM Inventory Hardening & Dynamic `terminalId` (`P0–P3`, `Phase 11`)

#### Fixed & Hardened
- **P0 Checkout Security, Pricing & RBAC (`BUG-01..03, 08, NEW-01..03, 06`)**:
  - รองรับบิลสมนาคุณ / ส่วนลด 100% ยอดสุทธิ `0` นับใน `transactionCount` และออกเลข `ABB-`/`INV-LA-` โดยไม่แทรกแถว `amount_satang = 0` ใน `payment_transactions` พร้อมปิดตัวเลือก `CARD`/`QR`/`SPLIT` บนหน้าจอเมื่อยอดเป็น 0
  - บังคับราคาฐานจาก SQLite และตรวจสิทธิ์ตัวเลือกเสริมรายเมนู, บังคับนโยบายส่วนลดแคชเชียร์ (≤10% บิลปกติ / 0% บิลพักที่ส่งครัวแล้วต้องใช้ Manager PIN Override), เพิ่ม Safe-Int validation ทุก write route/domain, ปิดช่องโหว่ Blind Drop & MAC/COGS RBAC ผ่าน `server-rbac-sanitizers.ts`, กันการข้ามสาขา/เครื่องและห้าม Void ออเดอร์ `OPEN` ของ KDS, และแจ้ง `Security Tamper Alert` เมื่อ HMAC ของ `store_config` ถูกแก้ไข
- **P1 Split-Tender, Slip, Z-Report & Receipts (`BUG-04..07, 09..12, NEW-04, 05, 07`)**:
  - แก้สูตร `overrideLineTotalSatang + modifiersTotalSatang`, บังคับตรวจสลิปฝั่งเซิร์ฟเวอร์ (HTTP 422) และบันทึก `slipTransRefHashes[]` รองรับหลายขา QR, อัปเกรด Replay ให้คืนข้อมูลครบและรวมขา `CASH` ทุกขา, คืน HTTP 403 เมื่อ Override Token ผิด (ไม่หลุด Session), เพิ่มช่องเงินสดที่ลูกค้ายื่นจริง+เงินทอนใน Split Modal, บันทึก Z-Report snapshot พร้อม HMAC ตอนปิดกะ, ยกเลิกการสร้างกะหลอกใน `GET /api/reports`, ใช้เวลาท้องถิ่น UTC+7 ในรายงาน/เลขเอกสาร, เพิ่ม SSRF guard เครื่องพิมพ์ LAN, และวาดรายละเอียด Split Payment ลง bitmap ESC/POS 203-DPI
- **P2 Inventory, BOM DAG, Cluster Quarantine & SQLite (`BUG-14..19`)**:
  - จำกัดค่าลบ `FIXED_QTY_DELTA` ไม่ให้เสกสต็อกเพิ่ม และให้ composite/sub-recipe ที่ไม่มีสูตรย่อยตัดสต็อกตัวเองแบบ leaf ทั้งฝั่ง TS และ Rust (`bom_dag.rs`), เพิ่ม `assertNotQuarantined()` ครบทั้ง 10 write methods ใน `LocalIpcBridge`, เพิ่ม cost fallback + orphan ledger `UNION` check, เพิ่ม `closeAsync()` drain `writerQueue` และแสดงคำเตือนความปลอดภัยใน log ว่า Live DB `node:sqlite` เป็น plaintext (เข้ารหัสเฉพาะไฟล์ Backup `RUBE-ENC-V1`)
- **Dynamic `terminalId` Across Routes & Transport**:
  - ปลดฮาร์ดโค้ด `'POS-TERM-01'` ผ่าน `resolveTerminalId(req, explicitTerminalId)`, `X-Rube-Terminal-Id`, `cloud-event-hooks.ts` และ `qr-cloud-update-routes.ts` พร้อมตรวจทะเบียนใน `pos_terminals`
- **Automated Hardening Tests (`Phase 11` & Rust Unit Tests)**:
  - เพิ่ม `tests/e2e-integration/phase11-checkout-shift-inventory-hardening.test.ts` (`T1–T6`) และ 2 Rust unit tests ใน `packages/core-engine/src/domains/bom_dag.rs`

---

## [3.2.0] - 2026-12-03

### Construction Materials & Hardware Store Mode (`CONSTRUCTION` — Option A Full Suite, `Phase 12`)

#### Added
- **4th Independent Business Profile (`CONSTRUCTION`) & Pure `BigInt`/`i128` Math**:
  - เพิ่มโปรไฟล์ธุรกิจ `CONSTRUCTION` (`RETAIL | HOSPITALITY | HYBRID | CONSTRUCTION`) ทั้งฝั่ง TypeScript (`packages/shared-contracts/src/construction.ts`) และ Rust (`packages/shared-contracts/src/lib.rs`, `packages/core-engine/src/domains/construction_math.rs`)
- **Additive Schema `0002` Extension (Preserving Locked `0001` Schema SHA-256)**:
  - เพิ่ม 19 ตารางเสริม + 8 Immutable Triggers ใน `packages/core-engine/migrations/0002_construction_materials.sql` โหลดแบบ idempotent ผ่าน `ConstructionSchemaExtension.ensureTablesOnWriter` โดยคง `0001_initial_v3_1_schema.sql` (`866a600d...`) และ `schema_migrations = [1]` ครบ 100%
- **Multi-UOM, 3-Tier & Qty-Break Pricing, MAC Floor Guard & Bulk Price Update**:
  - รองรับหลายหน่วยซื้อ/ขาย (`variant_uom_packs` พร้อมบาร์โค้ดแยกแพ็ก) ทั้งฝั่งรับเข้า PO (+ Landed Cost MAC) และฝั่งขาย POS, ราคา 3 ระดับ (`RETAIL` / `CONTRACTOR` / `WHOLESALE`) + ขั้นบันไดจำนวน, กฎกันขายต่ำกว่าต้นทุน MAC + Min Margin (ต้องใช้ Manager PIN Override), และปรับราคาเป็นกลุ่ม (Dry-Run + Apply)
- **Specs, Yard Bins, Payload Weight, Material Estimator, Cut-to-Length & Serial/Lot/Paint-Tint Trace**:
  - จัดเก็บยี่ห้อ/สเปก/พิกัดลาน/น้ำหนักต่อหน่วยฐาน/พื้นที่ครอบคลุมต่อหน่วย พร้อมเครื่องคำนวณพื้นที่ `กว้าง × ยาว + % เผื่อเสีย` (ปัดขึ้นเต็มแพ็ก), น้ำหนักบรรทุกรวม (กก./ตัน), คำสั่งตัดวัสดุ + ค่าบริการตัด และระบบสืบค้น Serial เครื่องมือช่าง / ล็อตกระเบื้อง / สูตรผสมสี
- **Contractor Accounts, Multi-Site Projects, Quotations (`QT-`), Partial Deliveries (`DN-`) & Yard Picking Display**:
  - ทะเบียนลูกค้าและหลายโครงการหน้างาน (`customers`, `customer_projects`), ใบเสนอราคา (`QT-`) แปลงเข้าตะกร้า POS ใน 1 คลิก, ทยอยส่งของหลายเที่ยว (`DN-`) พร้อมกันส่งเกินยอดคงเหลือ (HTTP 409), ซิงค์คิวจัดของลานวัสดุ (`YARD_*`) บน `KdsWorkspace` และตัวช่วยยอด `ของฝากลูกค้ารอรับ` ในหน้าตรวจนับสต็อก
- **Deposits, Contractor Credit AR, Consolidated Billing (`BL-`), Multi-Invoice Split+WHT Receipts (`AR-RCP-`), Partial Returns (`CN-`) & Reports**:
  - รองรับมัดจำและเครดิตผู้รับเหมา พร้อม Soft Warning + Audit Log (`AR_CREDIT_LIMIT_WARNING_BYPASSED`), ใบวางบิลรวมตามโครงการ (`BL-`), รับชำระหลายบิลแบบแยกช่องทาง (`CASH`/`QR`/`CARD`/`BANK_TRANSFER`) + หัก ณ ที่จ่าย 3% (WHT) + กลับรายการแบบ Immutable, ใบลดหนี้รับคืนบางรายการ (`CN-` แบบเฉลี่ยส่วนลดบิลด้วย `BigInt`, Restocking Fee, คืนสต็อก `RESELLABLE` vs `DAMAGED`, คืนเงินสด/โอน/หัก AR) + Cross-Document Void Guard (HTTP 409), อัปเดตรายงานภาษีขายเป็น `ABB + INV - CN` (ไม่คิด VAT ซ้ำบน `AR-RCP`) และเพิ่มรายงานอายุลูกหนี้ (`AR Aging` 5 ช่วงวัน + Export CSV)
- **Offline A4 Document Printer (6 Forms × 3 Locales × TH/LA) & Dedicated UI Workspaces**:
  - เพิ่ม `a4-construction-docs-printer.ts` พิมพ์เอกสาร A4 ออฟไลน์ครบ 6 แบบ (`QT`, `INV`, `DN`, `BL`, `AR_RCP`, `CN`) พร้อม XSS escaping และ Zero Thai leakage ใน `lo`/`en`
  - เพิ่มหน้างาน `ConstructionArWorkspace`, `ConstructionDocsWorkspace`, `ConstructionPosPanel`, `ConstructionWarehousePanel`, ปุ่มพิมพ์ `A4 INV` ในประวัติใบเสร็จ และการ์ดโหมด `CONSTRUCTION` ใน Setup Wizard & Settings
- **Verification (`Phase 12` & Rust Unit Tests)**:
  - เพิ่มชุดเทสต์ `tests/e2e-integration/phase12-construction-materials.test.ts` (`C1–C10`) และ 5 Rust unit tests ใน `construction_math.rs` — ผ่านครบ **94/94 Node E2E tests** + **28/28 Rust tests** + **3/3 PR Gatekeeping**

---

## [3.3.0] - 2026-12-03

### Staff Mobile Barcode Scanner, 3-Tier Auto-Fill & Draft Product Approval Queue (`Port 4175`, Local HTTPS)

#### Added
- **Zero-Trust Isolated Staff LAN Server (`Port 4175`) & Pure-Node Local HTTPS (`local-tls-cert.ts`)**:
  - แยกเซิร์ฟเวอร์สำหรับมือถือพนักงานบนพอร์ต `4175` (ปิดเป็นค่าเริ่มต้น / Air-Gapped Safe) แยกขาดจาก POS Core (`127.0.0.1:4173`) และ Guest QR (`4174`) บล็อกทุกเส้นทาง `/api/*` (case-insensitive) ด้วย HTTP 403 พร้อม `X-Frame-Options: DENY` และ `Content-Security-Policy`
  - สร้างใบรับรอง Local Self-Signed X.509 v3 (ECDSA P-256 + SAN LAN IPv4 + `customHostOverride` DNS SAN) ด้วย `node:crypto` ล้วนโดยไม่ต้องติดตั้ง OpenSSL เพื่อปลดล็อกกล้องสแกนบาร์โค้ดสดบน iOS Safari / Android Chrome ผ่าน Wi-Fi ร้าน
- **3-Tier Barcode Auto-Fill & Sidecar Draft Store (`staff-scanner.ts`, `staff-scanner-store.ts`)**:
  - **ชั้นที่ 1 (`LOCAL_STORE`)**: ค้นในคลังร้านก่อน — หากพบจะสลับเป็นโหมดอัปเดต/รับสต็อกเพิ่มทันที พร้อมตรวจจับความสอดคล้องของ barcode/SKU ฝั่งเซิร์ฟเวอร์ (Zero-Trust)
  - **ชั้นที่ 2 (`OFFLINE_MASTER`)**: ฐานข้อมูลบาร์โค้ดออฟไลน์ รองรับการนำเข้า CSV หัวตารางไทย/ลาว/อังกฤษ และ UTF-8 BOM
  - **ชั้นที่ 3 (`OPEN_FOOD_FACTS`)**: แบบ Opt-In (ปิดเป็นค่าเริ่มต้น) ดึงชื่อสินค้า ปริมาณ และหน่วยนับตามภาษา (`lo`/`th`/`en`) อัตโนมัติเมื่อร้านเปิดสวิตช์
  - เก็บ device token เป็น SHA-256 hash ตรวจด้วย `timingSafeEqual`, เก็บสถานะแยกไฟล์ JSON โดยไม่แตะ SQLite Schema 34 ตาราง และล้าง base64 `imageDataUrl` อัตโนมัติหลังอนุมัติ/ปฏิเสธพร้อมลิงก์ `approvedImageUrl` ลดขนาดไฟล์และทราฟฟิกโพล
- **100% Offline Mobile Web App (3 Languages `lo`/`th`/`en`)**:
  - สร้าง `staff-app-main.ts`, `staff-scanner-html.ts`, `tsconfig.staff.json` และตัวคอมไพล์ `scripts/build-staff-scanner-bundle.mjs` (รวม `@zxing/library` ครบในเครื่อง)
  - รองรับจับคู่ผ่าน QR ครั้งเดียว, สแกนกล้องสด + ปุ่มถ่ายรูปสแกน 1 แชะ + พิมพ์เลขเอง, ย่อขนาด/บีบอัดรูป JPEG บนมือถือ, ใช้คณิตศาสตร์ fixed-point ล้วน (ไม่มี `parseFloat`), reuse `AudioContext` และคงค่าฟอร์มระหว่างสลับภาษา/แท็บพร้อมล้างค่าเก่าเมื่อสแกนชิ้นถัดไป
- **Desktop POS Draft Approval Queue & QR Pairing Controls (`WarehouseStaffDraftsTab.tsx`, `staff-scanner-routes.ts`)**:
  - แสดง Badge จำนวนรายการรออนุมัติบนเมนูคลังสินค้า & แท็บ "รายการร่างจากมือถือ", จัดการเปิด/ปิดพอร์ต `4175`, Local HTTPS, Opt-In ออนไลน์, นำเข้า CSV, QR จับคู่ + ปุ่มหมุนรหัส QR + ยกเลิกสิทธิ์มือถือ
  - แก้ไขชื่อ/หมวด/ราคา/ต้นทุน/จำนวนก่อนกด "อนุมัติเข้าคลัง" หรือ "อนุมัติทั้งหมด" (รองรับ `overridesByDraftId`), มี `approvalsInFlight` lock กันอนุมัติซ้ำ และห่อการบันทึกรูปแบบ non-fatal หลังบันทึกสต็อกป้องกันสต็อกเบิ้ล
- **Security Hardening, Server i18n & Regression Tests (`11A–11F`)**:
  - คัดกรอง `pairingCode` / `pairingQrUrl` ออกจาก `/api/bootstrap` สำหรับสิทธิ์ `CASHIER` และ `KITCHEN`, ป้องกัน malformed `Host` header DoS, แปลข้อความ error ฝั่ง Staff Scanner ครบทั้งลาว/อังกฤษใน `server-error-i18n.ts` และเพิ่มชุดทดสอบ `tests/e2e-integration/phase11-staff-mobile-scanner.test.ts` (`11A–11F`) — ผ่านครบ **100/100 Node E2E tests** + **28/28 Rust tests** + **3/3 PR Gatekeeping**

---

## [3.3.1] - 2026-12-06

### Whole-System 4-Mode Cross-Profile Isolation (`RETAIL` / `HOSPITALITY` / `HYBRID` / `CONSTRUCTION`)

#### Fixed & Improved (61 Audit Findings Resolved)
- **Profile-Scoped Seeding & Switching (`security-settings-domain.ts`, `profile-domain.ts`)**:
  - แยกการ Seed หมวดหมู่และสินค้าสาธิต TH/LA ตามโหมดร้านค้าอย่างเคร่งครัด พร้อมชุดสินค้าสาธิตวัสดุก่อสร้าง 4 รายการ (`VAR-CONST-CEM`, `VAR-CONST-STL`, `VAR-CONST-PVC`, `VAR-CONST-NAIL`), Auto-Seed หมวด `CAT-CONST-*` เมื่อสลับโหมด, และจำกัด `executeBulkPriceUpdate` ให้กระทบเฉพาะสินค้าในโดเมนวัสดุก่อสร้าง
- **Backend HTTP 403 Guards, Guest QR, Ledger/Valuation & Trilingual Error i18n (`server-profile-guard.ts`)**:
  - บล็อก `/api/construction/*` (26 เส้นทาง), `constructionMeta`, `/api/qr-ordering/*`, `/api/kds/bump`, Modifier CRUD และ `/api/warehouse/bom-*` / `build-prep` นอกโหมดที่เปิดใช้งานด้วย HTTP 403 พร้อมคำแปล 3 ภาษา (`th`/`lo`/`en`), หยุด Guest QR Server อัตโนมัติเมื่อสลับโหมด, และกรองเมนู Guest QR, คิว KDS/Yard, บัญชีเคลื่อนไหวคลัง (`/api/warehouse/ledger`) และรายงานมูลค่าคงคลังตามโหมด
- **Staff Mobile Barcode Scanner Isolation (`staff-app-main.ts`, `staff-scanner-server.ts`)**:
  - ส่ง `businessProfile` ใน `/staff-api/session`, กรองหมวดหมู่/Tier-1a lookup/Tier-1b UOM Pack/หน่วยนับด่วน/Placeholder และหัวข้อค้นหาออนไลน์ตามโหมดร้านค้า พร้อมคอมไพล์ `staff-scanner-client.bundle.js` ใหม่
- **POS, Cart, Held Bills, Void, 80mm Receipt, Artwork, KDS/Yard, Warehouse, Barcode, BOM, Settings, Wizard, Reports & HIL**:
  - แยกข้อความ Order Type, ป้ายอ้างอิงบิล, การ์ดสินค้า + ภาพเวกเตอร์วัสดุก่อสร้าง, Modal เพิ่ม/แก้ไขสินค้าในคลัง, ฉลากบาร์โค้ดตัวอย่าง, ชื่อบทบาท `KITCHEN` → `พนักงานลานวัสดุ` (`role.YARD`) ในโหมด `CONSTRUCTION`, การตั้งค่า, First-Run Wizard, รายงาน/ปิดกะ และ HIL presets ออกจากกันครบทั้ง 4 โหมดโดยไม่มีคำปะปนข้ามร้าน
- **Verification (`Phase 13`)**:
  - เพิ่มชุดทดสอบ `tests/e2e-integration/phase13-cross-profile-isolation.test.ts` (`13A`–`13E`) ครอบคลุม Live HTTP 4 โหมด + React SSR DOM Audit — ผ่านครบ **113/113 Node E2E tests** + **28/28 Rust tests** + **3/3 PR Gatekeeping**






