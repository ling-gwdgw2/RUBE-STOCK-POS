# RUBE-STOCK-POS (v3.3.1)

Unified Local-First Warehouse & POS System (Enterprise Production & Audit-Hardened Blueprint)

[![Phase 0–13 & HIL Tests](https://img.shields.io/badge/Node%20Tests-113%2F113%20Passing-brightgreen)](#automated-testing)
[![Rust Workspace Tests](https://img.shields.io/badge/Cargo%20Tests-28%2F28%20Passing-brightgreen)](#automated-testing)
[![Architecture Version](https://img.shields.io/badge/Architecture-v3.3.1-blue)](#key-architectural-pillars)
[![Platform](https://img.shields.io/badge/Platform-Windows%20Standalone%20%7C%20Local%20LAN-orange)](#overview)

<p align="center">
  <img src="docs/assets/promo-showcase.png" alt="RUBE-STOCK-POS v3.1 Commercial Hero Showcase" width="100%" />
</p>

---

## ภาพรวมโครงการ (Project Overview)

**RUBE-STOCK-POS** เป็นระบบจัดการคลังสินค้าและจุดขาย (WMS & POS) แบบ **Local-First** ที่ทำงานได้เสถียรแม้ไม่มีอินเทอร์เน็ตออกแบบมาเพื่อธุรกิจค้าปลีก/ซูเปอร์มาร์เก็ต (Retail) และคาเฟ่/ร้านอาหาร (Hospitality) ภายใต้แกนประมวลผลเดี่ยว (Single Unified Engine)

### จุดเด่นด้านสถาปัตยกรรม (Key Architectural Pillars - v3.1)

1. **Fixed-Point Scaled Integer & `i128` Intermediate Math**:
   - ป้องกันปัญหา Floating-Point Drift และ Integer Overflow โดยจัดเก็บสต็อกในหน่วยมิลลิยูนิต ($\text{Milli-Units}, \times 10^3$), ยอดเงินในหน่วยสตางค์ ($\text{Satang}, \times 10^2$), และต้นทุนในหน่วยไมโครบาท ($\text{Micro-Baht}, \times 10^6$)
   - คำนวณระหว่างทางด้วย `i128` แบบ Round-Half-Away-From-Zero บนค่าสัมบูรณ์
2. **External Keystore Manifest (`keystore.manifest.json`)**:
   - แยกส่วนหัวกุญแจเข้ารหัส SQLCipher ออกจากฐานข้อมูลเพื่อขจัด Bootstrap Paradox
   - รองรับ **Windows DPAPI + TPM 2.0** สำหรับเปิดเครื่องกะเช้าอัตโนมัติ (Unattended Boot) และ **Argon2id Recovery Kit** สำหรับกู้คืนข้ามเครื่อง
3. **Thai Hardware Real-World Edge-Case Immunity**:
   - **Scanner HAL**: ดักจับระดับ USB Raw Input (`WM_INPUT`) และ `KeyboardEvent.code` แก้ปัญหาแป้นพิมพ์ Windows ค้างที่ภาษาไทย พร้อมระบบ **First-Char Rollback**
   - **Scale Barcode Parser**: รองรับบาร์โค้ดตราชั่ง EAN-13 ทั้งแบบฝังน้ำหนัก (Prefix `20`–`24`) และฝังราคารวม (Prefix `25`–`29`)
   - **Printer HAL**: พิมพ์ภาษาไทยโหมดบิตแมป 203-DPI แบบหั่นแถบ (**Chunked `GS v 0`** แถบละ 64–128 dots) ป้องกันบัฟเฟอร์เครื่องพิมพ์ล้น
   - **Payment HAL**: ตรวจสอบโครงสร้าง TLV ของสลิป **BOT Mini-QR** ออฟไลน์ ป้องกันสลิปซ้ำ และมีหน้าต่างยืนยันโลโก้ธนาคารและยอดเงิน
4. **Local LAN Cluster & Epoch Fencing**:
   - ค้นหาเครื่องแม่ข่ายอัตโนมัติด้วย mDNS (`_rube-pos._tcp.local.`) และเข้ารหัส mTLS
   - ซิงค์เครื่องสำรองด้วยสตรีมธุรกรรมเชิงตรรกะ (`global_tx_seq`) และกั้น Split-Brain ด้วย `cluster_epoch`
5. **Complete Shift Management, Multi-Country Fiscal (`TH` / `LA`) & Multi-Currency FX**:
   - ตาราง `pos_shifts` และ `cash_drawer_movements` ควบคุมเงินสดในลิ้นชักแบบ Blind Drop แม่นยำ
   - รองรับทั้ง **ประเทศไทย (`THB ฿`, VAT 7% ABB, PromptPay & BOT Mini-QR)** และ **สปป.ลาว (`LAK ₭`, ອມພ 10%/0%, ปัดเศษเงินสด 500/1,000 ₭, Static-to-Dynamic LAOQR/BCEL OnePay, ภาษา ລາວ/ไทย/EN พร้อมฟอนต์ Noto Sans Lao ออฟไลน์)**
   - รองรับการรับเงินสดหลายสกุลเงิน (**Multi-Currency FX Cash Tender: `LAK` + `THB` + `USD`**) พร้อมอัตราแลกเปลี่ยนที่ลงนาม `HMAC-SHA256` และรายงานแยกสกุลเงินบน Z-Report
6. **Zero-Trust Local LAN QR Table Ordering & Captive Portal (100% Offline)**:
   - เซิร์ฟเวอร์ลูกค้าแยกพอร์ตอิสระ (`0.0.0.0:4174`, ปิดเป็นค่าเริ่มต้น) แยกขาดจากพอร์ต POS หลัก (`127.0.0.1:4173`) พร้อมดักจับ Captive Portal Probe (`/generate_204`, `/hotspot-detect.html`, `/ncsi.txt`) และ Per-IP Rate Limiting
   - หน้าเว็บเมนูมือถือ 3 ภาษา (**ລາວ / ไทย / EN**) โหลดผ่าน Wi-Fi วง LAN โดยตรง, รองรับ **HMAC-Signed Table QR**, พิมพ์ใบเปิดโต๊ะความร้อน 80mm/58mm (Wi-Fi QR + Table QR) และแผ่นป้ายตั้งโต๊ะ A4 ทุกโต๊ะ, รวมออเดอร์เข้าบิลพักโต๊ะ + ส่งจอครัว KDS พร้อมติดตามสถานะสดบนมือถือลูกค้า

---

## โครงสร้าง Monorepo (Monorepo Directory Structure)

```text
rube-stock-pos/
├── Cargo.toml                                                # Rust Workspace (Tauri v2 + Core Crates)
├── package.json                                              # Monorepo Workspace configuration
├── tsconfig.base.json                                        # TypeScript Base Config
├── Changelog.md                                              # บันทึกประวัติการพัฒนาและอัปเกรดทั้งหมด
├── rube_stock_pos_complete_architecture_specification (1).md # Blueprint สถาปัตยกรรมฉบับสมบูรณ์ (v3.1)
├── rube_stock_pos_team_implementation_assembly_playbook.md   # คู่มือแบ่งงานและขั้นตอนประกอบร่าง
│
├── packages/
│   ├── shared-contracts/      # [ทุกทีมใช้ร่วมกัน] Fixed-Point Math, Types, DTOs, Mock Catalog
│   ├── core-engine/           # [Squad A] 34-Table SQLite DDL, SQLCipher Pool, i128 MAC, BOM DAG
│   ├── hal-drivers/           # [Squad B] Scanner, Chunked Raster Printer, PromptPay, Virtual Bench
│   ├── cluster-gateway/       # [Squad D] Zero-Port IPC, mDNS, mTLS CA, KDS Sync, Epoch Replicator
│   └── ui-presentation/       # [Squad C] React 19 Frontend, Profiles, usePhysicalScanner Hook
│
├── scripts/
│   └── verify-schema-checksum.mjs  # ตรวจสอบความถูกต้องและสร้าง SHA-256 ของ Schema
│
└── tests/
    ├── property-invariants/   # Automated Invariants Test Suite (Ledger, MAC, Landed Cost, BOM DAG)
    └── e2e-integration/       # Phase 0 & Phase 1 Integration Assembly Checkpoint Tests
```

---

## หน้าจอตัวอย่าง

<p align="center">
  <img src="docs/assets/rube_pos_ui_mockup.jpg" alt="RUBE-STOCK-POS v3.1 Interactive UI Desktop Application Mockup" width="100%" />
</p>

รันคำสั่งด้านล่างเพื่อเปิดระบบ **RUBE-STOCK-POS v3.1** แบบโต้ตอบครบทั้ง 6 โมดูล (หน้าขาย POS, จอครัว KDS, คลังสินค้า/PO, ผูกสูตร BOM DAG, รายงานบัญชี 4 มิติ, และแผงจำลองฮาร์ดแวร์ HIL):

```bash
npm start
# เปิดเบราว์เซอร์หรือ WebView2 ไปที่ http://127.0.0.1:4173
```

---

## การทดสอบระบบอัตโนมัติ (Automated Testing)

รันคำสั่งตรวจสอบความถูกต้องของโครงสร้างฐานข้อมูลและชุดทดสอบทางบัญชี/ฮาร์ดแวร์:

```bash
# ตรวจสอบกฎ PR Gatekeeping ทั้ง 3 ข้อ (Static Analysis ไร้ทศนิยม, Contract Parity, Schema Checksum)
npm run verify:pr-gatekeeping

# ตรวจสอบ SHA-256 Checksum ของ Schema (34 ตาราง + 4 Immutable Triggers)
npm run verify:schema

# รันชุดทดสอบเฉพาะเฟสที่ 1 (SQLite WAL Split Pool + Landed Cost + Multi-Level BOM + Scale Barcode)
npm run test:phase1

# รันชุดทดสอบเฉพาะเฟสที่ 2 (POS Checkout + Shift Blind Drop + ABB Tax Invoice + BOT Slip Anti-Fraud)
npm run test:phase2

# รันชุดทดสอบเฉพาะเฟสที่ 3 (LAN Cluster + KDS Sync + Multi-Outlet Transfer + UPS & 14-Shift USB Backup)
npm run test:phase3

# รันชุดทดสอบเฉพาะเฟสที่ 4 (Dual-KEK Keystore Recovery + Polymorphic HMAC Guard + High-Concurrency Chaos Soak)
npm run test:phase4

# รันชุดทดสอบเฉพาะเฟสที่ 5 (5-Step FK-Safe Schema Upgrade + Auto USB Backup + UPS Banner + Financial Reports + EV Signed MSI)
npm run test:phase5

# รันชุดทดสอบรายการตรวจสอบการประกอบร่างบนชุดฮาร์ดแวร์ Section 6.2 (5-Point HIL Assembly Checklist)
npm run test:hil

# รันชุดทดสอบเซิร์ฟเวอร์และหน้าจอ Interactive POS & Warehouse UI Server (E2E)
npm run test:ui-server

# รันชุดทดสอบรองรับ สปป.ลาว (LAK, VAT 10%/0%, LAOQR/BCEL OnePay, Multi-Currency FX THB/USD -> LAK)
npm run test:lao

# รันชุดทดสอบระบบสแกนสั่งอาหารผ่าน Wi-Fi วง LAN (Isolated Guest Port 4174, Captive Portal, Signed Table QR, Held Bill + KDS)
npm run test:qr

# รันชุดทดสอบทั้งหมดของฝั่ง TypeScript / SQLite Runtime (50/50 Tests: Phase 0–8 + Section 6.2 HIL + Accounting Invariants)
npm test

# รันชุดทดสอบและคอมไพล์ฝั่ง Rust Workspace + Tauri Shell (23/23 Tests)
cargo test && cargo test --manifest-path src-tauri/Cargo.toml
```
---

## เอกสารอ้างอิงหลัก (Core Specifications)

- [ARCHITECTURE.md](rube_stock_pos_complete_architecture_specification%20(1).md) - สถาปัตยกรรมระบบโดยละเอียด (v3.1)
- [IMPLEMENTATION_PLAYBOOK.md](rube_stock_pos_team_implementation_assembly_playbook.md) - แผนผังทีมงานและตาราง Master WBS 16 สัปดาห์
- [Changelog.md](Changelog.md) - รายการอัปเกรดและประวัติการเปลี่ยนแปลง

