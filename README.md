# RUBE-STOCK-POS (v4.0.0)

Unified Local-First Pure-Native Rust + SQLCipher Warehouse & POS System (Enterprise Production & Audit-Hardened Single-Binary Release)

[![Cargo Workspace Tests](https://img.shields.io/badge/Cargo%20Tests-102%2F102%20Passing-brightgreen)](#การทดสอบระบบอัตโนมัติ-automated-testing)
[![Node Regression Tests](https://img.shields.io/badge/Node%20Tests-114%2F114%20Passing-brightgreen)](#การทดสอบระบบอัตโนมัติ-automated-testing)
[![Firebase Unit Tests](https://img.shields.io/badge/Firebase%20Tests-4%2F4%20Passing-brightgreen)](#การทดสอบระบบอัตโนมัติ-automated-testing)
[![Architecture Version](https://img.shields.io/badge/Architecture-v4.0.0%20Pure%20Rust%20%2B%20SQLCipher-blue)](#จุดเด่นด้านสถาปัตยกรรม-key-architectural-pillars---v400)
[![Platform](https://img.shields.io/badge/Platform-Windows%20Single--Binary%20%7C%20Linux%20Headless%20%7C%20Local%20LAN-orange)](#ภาพรวมโครงการ-project-overview)
[![License: PolyForm Shield 1.0.0](https://img.shields.io/badge/License-PolyForm%20Shield%201.0.0-purple.svg)](LICENSE.md)

<p align="center">
  <img src="docs/assets/promo-showcase.png" alt="RUBE-STOCK-POS v3.1 Commercial Hero Showcase" width="100%" />
</p>

---

## ภาพรวมโครงการ (Project Overview)

**RUBE-STOCK-POS v4.0.0** เป็นระบบจัดการคลังสินค้าและจุดขาย (WMS & POS) แบบ **Local-First Pure Native Rust + SQLCipher 4.x Single-Binary** ที่ทำงานได้ 100% แม้ไม่มีอินเทอร์เน็ต ออกแบบมาเพื่อธุรกิจ **4 โหมดครบวงจร** ได้แก่ **ค้าปลีก (`RETAIL`)**, **คาเฟ่/ร้านอาหาร (`HOSPITALITY`)**, **ผสมผสาน (`HYBRID`)**, และ **ร้านวัสดุก่อสร้าง & ลูกหนี้ B2B (`CONSTRUCTION`)** ภายใต้แกนประมวลผลเดี่ยว (Single Unified Rust Engine) ที่ฝังในตัวแอป Desktop Tauri v2 ผ่านโปรโตคอล `rubeipc://` (ไร้ Node.js Runtime ในเครื่องลูกค้า)

### จุดเด่นด้านสถาปัตยกรรม (Key Architectural Pillars - v4.0.0)

1. **Pure Native Rust + SQLCipher 4.x Single-Binary IP Protection**:
   - เข้ารหัสฐานข้อมูล SQLite ทั้งไฟล์แบบ static `bundled-sqlcipher` (AES-256-CBC + HMAC-SHA512), ฝัง `rube-app-server` เข้าใน `src-tauri` ผ่าน `rubeipc://` (ไม่เปิดพอร์ต `:4173` ในโหมด Desktop, ปิด DevTools และ `sourcemap: false`), พร้อม `rube-pos-headless` สำหรับเซิร์ฟเวอร์ Linux/Dev
2. **Fixed-Point Scaled Integer & `i128` Intermediate Math**:
   - ป้องกัน Floating-Point Drift และ Integer Overflow 100% (ห้ามใช้ `f32`/`f64`/`parseFloat` ในโค้ดบัญชี/สต็อก) โดยจัดเก็บสต็อกเป็น `MilliUnit` ($\times 10^3$), เงินเป็น `Satang` ($\times 10^2$), ต้นทุนเป็น `MicroBaht` ($\times 10^6$), และอัตราเป็น `BasisPoints` ($\times 10^4$) พร้อมปันส่วนต้นทุนแฝงด้วย Largest Remainder Method และ MAC Negative Stock Guard
3. **External Dual-KEK Keystore (`keystore.manifest.json`) & Immutable Audit Ledger**:
   - แยกส่วนหัวกุญแจเข้ารหัส SQLCipher ออกจากฐานข้อมูล รองรับ **Windows DPAPI** (Unattended Boot) + **Argon2id Recovery Key** สำหรับกู้คืนข้ามเครื่อง พร้อมฐานข้อมูล 4 Migrations ที่ล็อก SHA-256 และ Immutable Audit Triggers (`0001..0004` รวมถึง `ar_active_slip_locks`)
4. **Native Rust HAL & Real-World Thai/Lao Edge-Case Immunity**:
   - **Scanner HAL**: ดักจับ `KeyboardEvent.code` ป้องกันแป้นพิมพ์ไทยค้าง + First-Char Rollback และรองรับบาร์โค้ดตราชั่ง EAN-13 (`20..24` น้ำหนัก, `25..29` ราคา)
   - **Printer HAL (Zero PowerShell)**: วาดใบเสร็จ/ฉลากบาร์โค้ด `203-DPI` รองรับภาษาไทย/ลาวไม่สระลอย แบบหั่นแถบ `GS v 0` ส่งตรงผ่าน Win32 `winspool.drv` FFI, Linux Raw USB, หรือ LAN TCP `:9100` (มี SSRF Guard) รวมถึง TSPL2/ZPL II
   - **Payment HAL & UPS Protection**: ตรวจสอบ BOT Mini-QR & LAOQR ป้องกันสลิปซ้ำ (`HTTP 409`), และล็อก UPS Low-Battery Read-Only อัตโนมัติพร้อมสำรองข้อมูล USB Ring Buffer 14 กะ
5. **Multi-Country Fiscal (`TH` / `LA`), Multi-Currency FX & Construction B2B AR**:
   - รองรับ **ประเทศไทย (`THB ฿`, VAT 7% ABB, PromptPay)** และ **สปป.ลาว (`LAK ₭`, ອມພ 10%/0%, ปัดเศษเงินสด 500/1,000 ₭, LAOQR/BCEL OnePay, Multi-Currency FX `THB`/`USD` → `LAK`, 3 ภาษา `ລາວ`/`ไทย`/`EN` พร้อมฟอนต์ออฟไลน์)**
   - โหมด **Construction B2B**: โปรแกรมคำนวณพื้นที่, Multi-UOM Packs, 3 Price Tiers, ใบเสนอราคา (`QT`), ใบส่งของทยอยส่ง (`DN`), ใบวางบิล (`BL`), รับชำระหนี้หัก ณ ที่จ่าย (`WHT 3%`) + Reversal + Slip Reuse และใบลดหนี้ (`CN`)
6. **Zero-Trust On-Demand LAN Servers & Opt-In Cloud Companion**:
   - **Guest QR Table Ordering (`:4174`)**: แยกพอร์ตอิสระ ปิดเป็นค่าเริ่มต้น รองรับ Signed Table QR, Web NFC, Captive Portal, ส่งออเดอร์เข้า Held Bill + KDS
   - **Mobile Staff Scanner (HTTPS TLS 1.3)**, **LAN Multi-Terminal Cluster (mTLS + Epoch Fencing)**, และ **Opt-In Cloud Companion / Owner PWA + Ed25519 Auto-Update** (Air-Gapped by Default)

---

## โครงสร้าง Monorepo (Monorepo Directory Structure)

```text
rube-stock-pos/
├── Cargo.toml                           # Rust Workspace (6 Native Crates, bundled-sqlcipher)
├── package.json                         # Monorepo Scripts, Typechecks, Builders & Verifiers
├── ARCHITECTURE.md                      # เอกสารสถาปัตยกรรมฉบับสมบูรณ์ (v4.0.0)
├── Changelog.md                         # บันทึกประวัติการพัฒนาและอัปเกรดทั้งหมด
├── docs/
│   └── LIVE_BROWSER_E2E_REPORT.md       # รายงานผลทดสอบการใช้งานจริงบน Chrome (86 ฟังก์ชัน / 11 ระบบ)
│
├── src-tauri/                           # Single-Binary Tauri v2 Desktop Shell (rubeipc://, Zero Node.js)
├── packages/
│   ├── shared-contracts/                # Rust <-> TS Fixed-Point Math, DTOs & Golden JSON Parity
│   ├── core-engine/                     # SQLCipher Pool, Dual-KEK Keystore, Migrations 0001..0004, Domains
│   ├── hal-drivers/                     # Native Win32/Linux/TCP9100 Printers, 203-DPI Raster, Scanner, UPS
│   ├── cluster-gateway/                 # mDNS, mTLS CA, KDS Sync & Epoch-Fenced Replicator
│   ├── app-server/                      # Axum REST API, Guest QR :4174, Staff Scanner TLS, rube-pos-headless
│   └── ui-presentation/                 # React 19 + Vite 6 + Tailwind v4 + Guest/Staff Offline SPAs
├── apps/web-portal/                     # Public Website & Owner Companion PWA
├── firebase/                            # Opt-In Cloud Companion Functions & Firestore Security Rules
├── scripts/                             # PR Gatekeepers, Schema Checksum, Installer & Binary Hardening
└── tests/                               # Node/TS Regression Suites, Golden Parity & Rust Black-Box E2E
```

---

## หน้าจอตัวอย่างและการรันใช้งาน (Quick Start)

<p align="center">
  <img src="docs/assets/rube_pos_ui_mockup.jpg" alt="RUBE-STOCK-POS v4.0 Interactive UI Desktop Application Mockup" width="100%" />
</p>

```bash
# 1) บิลด์ Frontend Production Assets (ซิงก์ Guest & Staff SPA เข้า Rust อัตโนมัติ)
npm run build:ui

# 2) รันเซิร์ฟเวอร์ Pure-Rust Headless + SQLCipher พร้อมเปิดหน้าเว็บ POS ที่ http://127.0.0.1:4173
npm run build:headless
./target/release/rube-pos-headless --ui-dist-dir packages/ui-presentation/dist --require-wizard

# 3) บิลด์ Windows Single-Binary Desktop Shell + WPF Setup.exe + AirGapped.msi
npm run build:installer
npm run verify:hardening
```

---

## การทดสอบระบบอัตโนมัติ (Automated Testing)

รันคำสั่งตรวจสอบ Gatekeepers, ฐานข้อมูล SQLCipher, ชุดทดสอบ Rust/Node/Firebase และ Black-Box E2E:

```bash
# ตรวจสอบกฎ PR Gatekeeping ทั้ง 6 ข้อ (Zero Float/parseFloat, Typed API Route Contracts, Schema Locks, SQLCipher, IP Hardening, Pure-Rust Single-Stack)
npm run verify:pr-gatekeeping

# ตรวจสอบ SHA-256 Checksum & Table/Trigger Locks ครบทั้ง 4 Migrations (0001..0004)
npm run verify:schema

# ซิงก์สัญญา HTTP API TypeScript จาก Rust DTOs (เมื่อแก้ไข packages/app-server/src/api_contracts/)
npm run sync:contracts

# ตรวจสอบ TypeScript Typecheck ทั้ง 4 โปรเจกต์ (POS UI, Guest App, Staff App, Web Portal)
npm run typecheck:ui && npm run typecheck:guest && npm run typecheck:staff && npm run portal:typecheck

# รันชุดทดสอบ Pure-Rust Workspace ครบทั้ง 6 Crates (0 Warnings)
npm run test:rust

# รัน Black-Box HTTP E2E กับไบนารี rube-pos-headless จริง (TH Hybrid + LA/LAK Construction B2B)
npm run test:rust:blackbox

# รันชุดทดสอบ Fast Node.js (Property Invariants, Golden Parity, React 19 SSR/i18n, Client Printers/QR/NFC/A4 & Release Packager)
npm test

# รันชุดทดสอบ Firebase Cloud Functions Unit Tests (4/4 Tests)
npm run test:firebase:unit
```

---

## เอกสารอ้างอิงหลัก (Core Specifications)

- [ARCHITECTURE.md](ARCHITECTURE.md) — สถาปัตยกรรมระบบฉบับสมบูรณ์ (v4.0.0 Pure Native Rust + SQLCipher)
- [Changelog.md](Changelog.md) — รายการอัปเกรดและประวัติการเปลี่ยนแปลงทั้งหมด
- [docs/LIVE_BROWSER_E2E_REPORT.md](docs/LIVE_BROWSER_E2E_REPORT.md) — รายงานผลทดสอบการใช้งานจริงบนเบราว์เซอร์ Chrome แยกตามฟังก์ชันและระบบ

---

## สัญญาอนุญาตและสิทธิ์การใช้งาน (License & Usage Rights)

**RUBE-STOCK-POS** เผยแพร่แบบ **Source-Available** ภายใต้สัญญาอนุญาต **[PolyForm Shield License 1.0.0](LICENSE.md)** โดย **ANOUSITH / RUBEPOS** (ไม่ใช่ OSI Open-Source License แบบ MIT หรือ Apache 2.0)

### สรุปสิทธิ์โดยย่อ (Quick Summary)

| สิทธิ์การใช้งาน | สถานะ | รายละเอียด |
|---|---|---|
| **ใช้งานภายในร้าน / องค์กรของตนเอง (Self-Hosted Internal Use)** | ✅ **อนุญาต** | ติดตั้งและใช้งานขายหน้าร้าน จัดการคลังสินค้า หรือเชื่อมต่ออุปกรณ์ภายในธุรกิจของคุณเองได้ (ร้านค้าปลีก, คาเฟ่/ร้านอาหาร, ร้านวัสดุก่อสร้าง ฯลฯ) แม้เป็นการใช้งานเชิงพาณิชย์ภายในร้านของคุณเอง |
| **ศึกษา ตรวจสอบโค้ด และดัดแปลงใช้งานภายใน** | ✅ **อนุญาต** | อ่านซอร์สโค้ด ตรวจสอบความปลอดภัย (Audit) และแก้ไข/ต่อยอดเพื่อใช้งานภายในองค์กร หรือสร้างส่วนเสริมที่ไม่แข่งขันกับ RUBE-STOCK-POS |
| **แจกจ่ายต่อ (สำหรับวัตถุประสงค์ที่ได้รับอนุญาต)** | ✅ **อนุญาต (มีเงื่อนไข)** | ต้องแนบไฟล์ `LICENSE.md` (หรือลิงก์ต้นฉบับของ PolyForm Shield 1.0.0) พร้อมคงข้อความ `Required Notice:` ทุกบรรทัดไว้ครบถ้วน |
| **นำไปสร้าง/ขาย/ให้บริการผลิตภัณฑ์ที่แข่งขัน (Competing Product / SaaS / White-Label)** | ❌ **ไม่อนุญาต** | ห้ามนำซอร์สโค้ดหรือส่วนหนึ่งส่วนใดไปพัฒนา รีแบรนด์ (White-Label) จำหน่าย หรือให้บริการระบบ POS, WMS, ระบบพิมพ์ใบเสร็จ/บาร์โค้ด HAL, ระบบ QR สั่งอาหาร, ระบบสแกนสต็อกมือถือ หรือ Cloud Portal ที่แข่งขันกับ RUBE-STOCK-POS หรือสายธุรกิจใน `Licensor Line of Business:` **ไม่ว่าจะเก็บค่าบริการหรือแจกฟรี** และไม่ว่าจะเปลี่ยนภาษาโปรแกรมหรือแพลตฟอร์ม |
| **โอนสิทธิ์ / ให้สิทธิ์ช่วง (Sublicense / Transfer)** | ❌ **ไม่อนุญาต** | ไม่สามารถโอนสิทธิ์หรือออกใบอนุญาตช่วงต่อให้บุคคลที่สามได้ |

### การขอใบอนุญาตเชิงพาณิชย์ (Commercial & White-Label Licensing)

หากต้องการนำ **RUBE-STOCK-POS** ไปจำหน่ายต่อ (Resell), ทำ White-Label / OEM, ให้บริการแบบ Managed Hosting / SaaS หรือขอรับบริการติดตั้งและ SLA ระดับองค์กร กรุณาติดต่อ **ANOUSITH / RUBEPOS** ได้ที่:

- **Email:** `rubepos.support@gmail.com`
- **Website:** <https://rube-pos-app.web.app/>

### การมีส่วนร่วมพัฒนาโค้ด (Contributions & CLA)

ยินดีต้อนรับการแจ้งบั๊ก (Issues) และการส่ง Pull Request (PR) เพื่อช่วยปรับปรุง **RUBE-STOCK-POS** โดยผู้ร่วมส่งโค้ด (Contributor) ทุกท่านตกลงตามเงื่อนไขใน [CLA.md](CLA.md) ว่าโค้ดที่ส่งเข้ามานั้นเป็นผลงานที่ตนมีสิทธิ์ส่งมอบอย่างถูกต้องตามกฎหมาย และอนุญาตให้ **ANOUSITH / RUBEPOS** ใช้ แก้ไข ทำซ้ำ ให้สิทธิ์ช่วง และเผยแพร่ผลงานดังกล่าวทั้งภายใต้ **[PolyForm Shield License 1.0.0](LICENSE.md)** และภายใต้สัญญาอนุญาตเชิงพาณิชย์ของโครงการได้โดยไม่มีค่าตอบแทน

> **หมายเหตุ:** ตารางด้านบนเป็นเพียงสรุปเพื่อความเข้าใจเบื้องต้นเท่านั้น ข้อกำหนดและเงื่อนไขที่มีผลบังคับใช้ทางกฎหมายให้ยึดตามเนื้อหาฉบับเต็มในไฟล์ [LICENSE.md](LICENSE.md)

