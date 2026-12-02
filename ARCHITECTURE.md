# RUBE-STOCK-POS — คู่มือสถาปัตยกรรมระบบฉบับสมบูรณ์ (Architecture & Developer Onboarding Guide)

> **เวอร์ชันเอกสาร:** v3.1.1 (อัปเดตตามโครงสร้างโค้ดจริงล่าสุดบน `main`)
> **กลุ่มเป้าหมาย:** วิศวกรซอฟต์แวร์ (Frontend, Backend, Rust/Desktop, Cloud/Firebase, QA) ที่เข้าร่วมพัฒนาและดูแลระบบในอนาคต

---

## สารบัญ (Table of Contents)

1. [ภาพรวมระบบและปรัชญาการออกแบบ](#1-ภาพรวมระบบและปรัชญาการออกแบบ-system-vision--principles)
2. [แผนผังสถาปัตยกรรมภาพรวม](#2-แผนผังสถาปัตยกรรมภาพรวม-high-level-system-architecture)
3. [โครงสร้าง Monorepo และกราฟการพึ่งพา](#3-โครงสร้าง-monorepo-และกราฟการพึ่งพา-monorepo-layout--dependency-graph)
4. [กฎเหล็กทางคณิตศาสตร์และสมการบัญชี (Fixed-Point & Invariants)](#4-กฎเหล็กทางคณิตศาสตร์และสมการบัญชี-fixed-point--accounting-invariants)
5. [สถาปัตยกรรมฐานข้อมูล SQLite และ Domain Repositories](#5-สถาปัตยกรรมฐานข้อมูล-sqlite-และ-domain-repositories)
6. [Backend HTTP Server, Local IPC และ Guest LAN Server](#6-backend-http-server-local-ipc-และ-guest-lan-server)
7. [สถาปัตยกรรม Frontend UI, i18n และระบบดีไซน์](#7-สถาปัตยกรรม-frontend-ui-i18n-และระบบดีไซน์)
8. [Hardware Abstraction Layer (HAL) และ Local LAN Cluster](#8-hardware-abstraction-layer-hal-และ-local-lan-cluster)
9. [สถาปัตยกรรมความปลอดภัย (Defense-in-Depth)](#9-สถาปัตยกรรมความปลอดภัย-defense-in-depth)
10. [Cloud Companion PWA และ Ed25519 Auto-Update](#10-cloud-companion-pwa-และ-ed25519-auto-update)
11. [Desktop Shell (Tauri v2), ตัวติดตั้ง Windows WPF และ Build Pipeline](#11-desktop-shell-tauri-v2-ตัวติดตั้ง-windows-wpf-และ-build-pipeline)
12. [คู่มือเริ่มต้นสำหรับนักพัฒนาใหม่ (Onboarding, Testing & PR Rules)](#12-คู่มือเริ่มต้นสำหรับนักพัฒนาใหม่-onboarding-testing--pr-rules)

---

## 1. ภาพรวมระบบและปรัชญาการออกแบบ (System Vision & Principles)

**RUBE-STOCK-POS** คือระบบขายหน้าร้าน (POS) และบริหารคลังสินค้า (WMS) แบบ **Local-First / Offline-First** ที่ออกแบบมาเพื่อใช้งานจริงในร้านค้าปลีก/มินิมาร์ท (`RETAIL`), คาเฟ่/ร้านอาหาร (`HOSPITALITY`), และร้านค้าผสม (`HYBRID`) ภายใต้แกนประมวลผลและฐานข้อมูล SQLite ชุดเดียว

### หลักการออกแบบ 6 ข้อที่ห้ามละเมิด (Non-Negotiable Principles)

| หลักการ | เหตุผลและแนวทางปฏิบัติในโค้ด |
|---|---|
| **1. Air-Gapped by Default** | แอปต้องเปิดขาย พิมพ์ใบเสร็จ สั่งเข้าครัว และปิดกะได้ **100% โดยไม่มีอินเทอร์เน็ต** ฟีเจอร์ Cloud Companion และ Auto-Update ปิดเป็นค่าเริ่มต้น (`enabled = false` = 0 outbound packets) |
| **2. Zero Floating-Point Money/Stock** | ห้ามใช้ `f32`/`f64` ใน Rust และห้ามใช้ `parseFloat()` ใน TypeScript สำหรับเงิน/สต็อก/ภาษี ใช้ Scaled Integer + `i128`/`BigInt` เท่านั้น (บังคับตรวจอัตโนมัติผ่าน PR Gatekeeping) |
| **3. Append-Only Ledger & Audit Trail** | ประวัติการเคลื่อนไหวสต็อก (`inventory_transactions`) และประวัติความปลอดภัย (`security_audit_logs`) **ห้าม UPDATE/DELETE** มี SQLite Trigger 4 ตัวล็อกระดับฐานข้อมูล |
| **4. Polymorphic Business Profiles** | การสลับระหว่าง `RETAIL`, `HOSPITALITY`, `HYBRID` ปรับเฉพาะมุมมอง UI และโมดูลที่แสดง บนฐานข้อมูลชุดเดิมโดยไม่สูญเสียข้อมูล |
| **5. Multi-Country Fiscal Native** | รองรับ **ไทย (`TH` · THB ฿ · VAT 7% · PromptPay & BOT Mini-QR)** และ **สปป.ลาว (`LA` · LAK ₭ · VAT 10%/0% · LAOQR/OnePay · ปัดเศษเงินสด 500/1,000 ₭ · Multi-Currency Cash THB/USD)** พร้อมภาษา **ไทย / ລາວ / EN** ออฟไลน์ |
| **6. Zero-Trust Boundary Isolation** | เซิร์ฟเวอร์ POS หลักผูกเฉพาะ `127.0.0.1:4173` แยกขาดจาก Guest QR Server (`0.0.0.0:4174`) และ Cloud เป็นแบบ **One-Way Read-Only** เท่านั้น |

---

## 2. แผนผังสถาปัตยกรรมภาพรวม (High-Level System Architecture)

```mermaid
flowchart TB
    subgraph WindowsPC["Windows Store Terminal (100% Offline-Capable)"]
        subgraph TauriShell["Tauri v2 Native Desktop Shell (src-tauri)"]
            WebView["WebView2 UI Window\n(Dynamic Title Sync + Kiosk)"]
            JobWatchdog["Win32 Job Object\n+ Backend Watchdog"]
        end

        subgraph NodeRuntime["Bundled Node.js 22+ Backend (runtime/node.exe)"]
            PosHttp["POS Core HTTP Server\n127.0.0.1:4173 (Loopback Only)\n7 Route Modules + HMAC Auth"]
            GuestHttp["Isolated Guest QR Server\n0.0.0.0:4174 (Opt-In)\nCaptive Portal + Rate Limit"]
            LocalIPC["LocalIpcBridge\n(packages/cluster-gateway)"]
            CoreEngine["SqliteReadWritePoolEngine\n1 Writer + 4-8 Readers (WAL)\n8 Domain Repositories"]
            HalLayer["HAL Drivers (packages/hal-drivers)\nScanner · Scale · 203-DPI Printer\nBarcode Labels · QR Payment · UPS"]
            CloudWorker["CloudSyncWorker & AutoUpdateService\n(Opt-In Default OFF)"]
        end

        subgraph LocalStorage["Local Persistent Storage (%LOCALAPPDATA%\\RubeStockPOS)"]
            SqliteDb["rube_pos_live.db\n34 Locked Tables + 4 Triggers\n+ 2 Cloud Outbox Tables"]
            Keystore["keystore.manifest.json\nDual-KEK (DPAPI + Argon2id/scrypt)"]
            UsbBackup["14-Shift AES-256\nUSB Ring-Buffer Backups"]
            MediaDir["product-images/\n(JPG / Transparent WebP / PNG)"]
        end
    end

    subgraph StoreLAN["Store Local Wi-Fi / LAN"]
        GuestPhone["Customer Phone\n(Scan Table QR / Tap NFC)"]
        SecondaryPos["Secondary POS / Kitchen KDS\n(mDNS + mTLS Pairing)"]
        ThermalPrn["Thermal Printer (USB / LAN 9100)\n+ RJ11 Cash Drawer"]
    end

    subgraph CloudOptIn["Firebase Cloud (Opt-In Read-Only · asia-southeast1)"]
        CloudFn["Firebase Functions v2\n5 HTTPS Endpoints"]
        Firestore["Cloud Firestore\nMulti-Tenant Fail-Closed Rules"]
        FcmPush["Firebase Cloud Messaging\n(FCM Web Push)"]
        WebPortal["Web Portal & Owner PWA\n(apps/web-portal -> Firebase Hosting)"]
    end

    WebView <-->|"HTTP + HMAC Bearer Token"| PosHttp
    JobWatchdog -.->|"Spawns & Monitors"| NodeRuntime
    PosHttp --> LocalIPC
    GuestHttp -->|"Read Menu / Submit Guest Order"| LocalIPC
    LocalIPC --> CoreEngine
    PosHttp --> HalLayer
    CoreEngine <--> SqliteDb
    CoreEngine -.-> Keystore
    CoreEngine -.-> UsbBackup
    PosHttp <--> MediaDir

    GuestPhone <-->|"Wi-Fi LAN :4174"| GuestHttp
    LocalIPC <-->|"mDNS / mTLS"| SecondaryPos
    HalLayer --> ThermalPrn

    CloudWorker -.->|"Outbound HTTPS Only\n(DPAPI-Sealed Token)"| CloudFn
    CloudFn --> Firestore
    CloudFn --> FcmPush
    Firestore --> WebPortal
    FcmPush --> WebPortal
    CloudWorker -.->|"Ed25519 Verified\nlatest.json"| WebPortal
```

---

## 3. โครงสร้าง Monorepo และกราฟการพึ่งพา (Monorepo Layout & Dependency Graph)

โปรเจกต์ใช้ **NPM Workspaces** (TypeScript / Node 22+ Native TS Strip Types) ควบคู่กับ **Cargo Workspace** (Rust Core Crates + Tauri v2 Desktop Shell)

### กราฟการพึ่งพาระหว่างแพ็กเกจ (Strict Acyclic Layering)

```mermaid
flowchart LR
    SC["packages/shared-contracts\nFixed-Point · Currency · DTOs\nQR/NFC · Barcode · Cloud"]
    CE["packages/core-engine\nSQLite Pool · 8 Domain Repos\nDual-KEK · Outbox · Rust Core"]
    HAL["packages/hal-drivers\nScanner · Scale · Printer\nPayment QR · UPS · HIL"]
    CG["packages/cluster-gateway\nLocalIpcBridge · LAN Cluster\nmDNS · mTLS · Release Packager"]
    UI["packages/ui-presentation\nHTTP Servers (4173 & 4174)\nReact 19 App + Guest App"]
    TAURI["src-tauri\nTauri v2 Desktop Shell"]
    PORTAL["apps/web-portal\nMarketing Site + Owner PWA"]
    FB["firebase/functions\n5 Cloud Functions + Rules"]

    CE --> SC
    HAL --> SC
    CG --> SC
    CG --> CE
    UI --> SC
    UI --> CE
    UI --> HAL
    UI --> CG
    TAURI -.->|"Launches Runtime"| UI
    FB -.->|"Shared Contract Semantics"| SC
    PORTAL -.->|"Firebase SDK"| FB
```

> **กฎการพึ่งพา:** ห้ามสร้าง Circular Dependency ข้ามแพ็กเกจเด็ดขาด (`shared-contracts` ต้องไม่มี dependency ไปยังแพ็กเกจอื่นใน monorepo และฝั่ง React UI ภายใต้ `packages/ui-presentation/src/app/` ห้าม import `node:*` หรือโค้ดเซิร์ฟเวอร์โดยตรง)

### แผนที่โฟลเดอร์ทั้งหมดในโปรเจกต์

```text
RUBE-STOCK-POS/
├── ARCHITECTURE.md                  # เอกสารสถาปัตยกรรมฉบับนี้ (Source of Truth สำหรับทีม)
├── README.md                        # ภาพรวมเบื้องต้นและคำสั่งรัน/ทดสอบ
├── Changelog.md                     # ประวัติการพัฒนาแต่ละเวอร์ชัน
├── Cargo.toml                       # Rust Workspace (4 core crates)
├── package.json                     # NPM Workspace + สคริปต์รัน/ทดสอบ/Build หลัก
├── firebase.json / .firebaserc      # คอนฟิก Firebase Hosting, Firestore, Functions, Auth
│
├── packages/
│   ├── shared-contracts/            # สัญญาข้อมูลกลาง (TypeScript + Rust lib.rs Parity)
│   │   └── src/
│   │       ├── fixed-point.ts       # MilliUnit, Satang, MicroBaht, BasisPoints, roundDivBigInt, Landed Cost
│   │       ├── currency.ts          # TH/LA Fiscal Config, VAT, LAK Cash Rounding, FX Conversion
│   │       ├── ipc-commands.ts      # Request/Response DTOs, BusinessProfile, UserRole, TaxMode
│   │       ├── lao-payment.ts       # EMVCo LAOQR Static-to-Dynamic Parser & CRC16 Validator
│   │       ├── qr-ordering.ts       # Table QR Sessions, NFC NDEF/WSC Builder, Guest Order DTOs
│   │       ├── guest-brand-theme.ts # Curated Themes, WCAG Contrast Helpers สำหรับเมนู QR
│   │       ├── barcode-printing.ts  # Label Size Presets (A4/50x30/40x30/58mm/80mm) & Printer Modes
│   │       ├── cloud-companion.ts   # Cloud Outbox Event Types, Signed Release Manifest, Semver
│   │       ├── hal-events.ts        # Hardware Event Payloads (Scanner, Printer, UPS)
│   │       └── lib.rs               # Rust Mirror ของสัญญาข้อมูลหลัก (ตรวจ parity อัตโนมัติ)
│   │
│   ├── core-engine/                 # แกนประมวลผลธุรกิจ & ฐานข้อมูล SQLite
│   │   ├── migrations/
│   │   │   ├── 0001_initial_v3_1_schema.sql     # DDL ล็อกตาย 34 ตาราง + 4 Immutable Triggers
│   │   │   └── 0001_initial_v3_1_schema.sha256  # SHA-256 Lock (ห้ามแก้ไขไฟล์ SQL!)
│   │   └── src/
│   │       ├── db/ & domains/       # Rust Core Crates (math_i128, costing_mac, bom_dag, backup, keyring)
│   │       └── runtime/
│   │           ├── sqlite-engine.ts             # Facade: 1 Writer + 4-8 Readers Pool & Crypto
│   │           ├── keystore-envelope.ts         # Dual-KEK External Keystore (DPAPI + Argon2id/scrypt)
│   │           ├── cloud-outbox-store.ts        # Additive Cloud Tables + DPAPI Token Sealing
│   │           └── domains/                     # 8 Cohesive Domain Repositories + engine-types.ts
│   │               ├── catalog-modifiers-domain.ts
│   │               ├── inventory-po-transfer-domain.ts
│   │               ├── bom-kds-domain.ts
│   │               ├── sales-shift-domain.ts
│   │               ├── held-bills-domain.ts
│   │               ├── qr-guest-domain.ts
│   │               ├── reports-domain.ts
│   │               └── security-settings-domain.ts
│   │
│   ├── hal-drivers/                 # ไดรเวอร์และจำลองฮาร์ดแวร์หน้าร้าน (TS + Rust)
│   │   └── src/
│   │       ├── scanner/mod.ts       # Scancode Decoder (แก้คีย์ไทย/ลาวค้าง) + First-Char Rollback
│   │       ├── barcode/mod.ts       # Scale EAN-13 Parser (Prefix 20-24 น้ำหนัก, 25-29 ราคา)
│   │       ├── printer/             # 203-DPI Chunked GS v 0 Raster, USB WinSpool, LAN 9100, TSPL/ZPL Labels
│   │       ├── payment/mod.ts       # EMVCo PromptPay QR Generator & BOT Slip Mini-QR Verifier
│   │       ├── ups/mod.ts           # UPS Power-Loss Monitor & Low-Battery Lock
│   │       └── simulators/          # Virtual Hardware Bench (สำหรับทดสอบ HIL)
│   │
│   ├── cluster-gateway/             # ระบบ IPC ภายในและ Multi-Terminal LAN Cluster (TS + Rust)
│   │   └── src/
│   │       ├── local-ipc-bridge.ts          # ตัวกลางคำสั่งระหว่าง HTTP Server <-> Core Engine
│   │       ├── lan-cluster-coordinator.ts   # mDNS Discovery, 6-Digit mTLS Pairing, Epoch Fencing
│   │       ├── release-packager.ts          # Air-Gapped MSI Envelope & EV Manifest Sign/Verify
│   │       └── *.rs                         # Rust implementations (ipc_router, kds_sync, mdns, mtls_ca, tx_replicator)
│   │
│   └── ui-presentation/             # เซิร์ฟเวอร์แอปพลิเคชัน + React 19 Desktop UI + Guest Mobile UI
│       ├── vite.config.mjs          # Vite 6 + Tailwind CSS v4 + Manual Vendor Chunks
│       └── src/
│           ├── server/              # Node HTTP Core Server (:4173) + Guest QR Server (:4174)
│           │   ├── pos-desktop-server.ts    # Main Server Orchestrator & HMAC Session Auth
│           │   ├── guest-qr-server.ts       # Zero-Trust Isolated Guest LAN Server
│           │   ├── cloud-sync-worker.ts     # Background Outbox Flusher (Backoff + UPS Pause)
│           │   ├── cloud-event-hooks.ts     # Non-Blocking Event Enqueue Hooks
│           │   ├── auto-update-service.ts   # Ed25519 + SHA-256 + Pre-Update Backup Updater
│           │   ├── server-media-usb-helpers.ts  # Product Images (JPG/PNG/WebP) + USB Drive Scanner
│           │   └── routes/                  # 7 Modular Route Handlers
│           ├── app/                 # React 19 Main POS & Back-Office Frontend
│           │   ├── App.tsx                  # Root Shell, Lazy Workspaces, PinLock, Toast, Footer
│           │   ├── styles.css               # Design Tokens, Elevated Cards, Native <dialog>/<details>
│           │   ├── api/pos-transport.ts     # Typed HTTP Client + Bearer Session Storage
│           │   ├── i18n/                    # Offline 3-Language Dictionary (`th` | `lo` | `en`)
│           │   ├── hooks/                   # Global Barcode Scanner Hook
│           │   ├── utils/                   # Image Alpha Helper, Canvas Rasterizer, RBAC, A4 QR, Web NFC
│           │   └── components/              # Workspaces, `pos/*`, `warehouse/*`, `ui/UiPrimitives.tsx`
│           └── guest-app/           # Vanilla TS Lightweight Guest Mobile Menu (Compiled -> Single Bundle)
│
├── src-tauri/                       # Tauri v2 Native Windows Desktop Shell (Rust)
│   ├── src/main.rs                  # Spawns Bundled Node, Win32 Job Object, Watchdog, Title Sync
│   └── tauri.conf.json              # WebView2 Config & Capabilities
│
├── apps/web-portal/                 # Public Portal + Owner Companion PWA (React + Vite -> Firebase Hosting)
├── firebase/                        # Firestore Rules, Indexes & Cloud Functions v2 (asia-southeast1)
├── scripts/                         # Build, Start, Gatekeeping, Schema Checksum & Ed25519 Release Signing
└── tests/                           # 78 Automated Tests (Property Invariants + Phase 0–10 + HIL)
```

---

## 4. กฎเหล็กทางคณิตศาสตร์และสมการบัญชี (Fixed-Point & Accounting Invariants)

ระบบการเงินและสต็อกทั้งหมดใช้ **Scaled Integer Arithmetic** เพื่อขจัด Floating-Point Drift (`0.1 + 0.2 !== 0.3`) และใช้ `i128` (Rust) / `BigInt` (TypeScript) สำหรับการคูณ-หารระหว่างทาง

### 4.1 หน่วยจัดเก็บมาตรฐาน (Storage Scale Factors)

| ชนิดข้อมูล | คอลัมน์ / Suffix | ตัวคูณ (Scale) | ตัวอย่างค่าจริง → ค่าที่เก็บใน DB |
|---|---|---|---|
| `MilliUnit` | `*_milli` | `× 1,000` (10^3) | `1.500 kg` → `1500` |
| `Satang` | `*_satang` | `× 100` (10^2) | `65.00 ฿` → `6500` / `35,000 ₭` → `3500000` |
| `MicroBaht` | `*_micro_baht` | `× 1,000,000` (10^6) | ต้นทุน `0.0125 ฿/กรัม` → `12500` |
| `BasisPoints` | `*_basis_points` | `× 10,000` (10^4) | `VAT 7.00%` → `700` / `VAT 10.00%` → `1000` |

- **สูตรการปัดเศษ (`roundDivBigInt` / `round_div_i128`):** ใช้ **Round-Half-Away-From-Zero** บนค่าสัมบูรณ์ เพื่อความสมมาตรทั้งบวกและลบ (`packages/shared-contracts/src/fixed-point.ts` และ `packages/core-engine/src/domains/math_i128.rs`)
- **Overflow Guard:** ตรวจสอบขอบเขต `i64` และ `Number.MAX_SAFE_INTEGER` ผ่าน `toSafeFixedPointNumber()` ทุกครั้งก่อนคืนค่าเป็น JS `number`

### 4.2 สมการบัญชีที่ต้องเป็นจริงเสมอ (5 Core Accounting Invariants)

1. **Stock Conservation Invariant:** สำหรับทุก `(outlet_id, variant_id)` ยอดคงเหลือใน `inventory_levels.in_stock_milli` ต้องเท่ากับ `SUM(inventory_transactions.qty_delta_milli)` เสมอ (ตรวจสอบแบบเรียลไทม์และแสดงบน Footer แอป)
2. **Moving Average Cost (MAC) & Negative Stock Guard:** เมื่อรับของเข้า (`PO_RECEIVE`, `TRANSFER_IN`, `PRODUCTION_BUILD`) ต้นทุนเฉลี่ยคำนวณแบบถ่วงน้ำหนักด้วย `MicroBaht`; หากสต็อกติดลบหรือเป็นศูนย์ (`<= 0`) แล้วรับของใหม่ ระบบจะ **รีเซ็ต MAC** เป็นต้นทุนล็อตใหม่ทันทีเพื่อป้องกันตัวหารติดลบ
3. **Exact Landed Cost Apportionment:** ค่าขนส่ง/ภาษีนำเข้าท้ายใบ PO ถูกเฉลี่ยเข้าต้นทุนสินค้าแต่ละรายการด้วย **Largest Remainder Method** (`allocateLandedCostExact`) ทำให้ผลรวมต้นทุนที่ปันส่วนเท่ากับยอดค่าใช้จ่ายจริงเป๊ะ 100% (0 micro-baht lost)
4. **BOM DAG & Pre-Built Boundary:** สูตรวัตถุดิบ (`item_components`) ถูกตรวจจับ Cycle (DFS) ทุกครั้งที่เพิ่มขอบ; เมื่อตัดสต็อกจากการขาย ระบบจะเดินลึกตาม DAG แต่ **หยุดแตกย่อย** ที่โหนดที่ตั้งค่า `use_production = 1` (เช่น ไข่มุกต้มสุกที่ผลิตเตรียมไว้ก่อนแล้ว) และปรับสัดส่วนตาม `ComponentRole` + Modifier (เช่น หวาน 50%)
5. **Historical Cost Mirror Void & Blind Drop Shift:** การยกเลิกบิล (`VOID_RETURN`) คืนสต็อกด้วย **ต้นทุนย้อนหลัง ณ เวลาขาย** (ไม่ใช้ MAC ปัจจุบัน) เพื่อไม่ให้กำไรขั้นต้นเพี้ยน และการปิดกะ (`pos_shifts`) เก็บยอดนับจริงแบบ Blind Drop เทียบกับยอดคาดหวังจากเงินสดเปิดกะ + ยอดขายสด + `cash_drawer_movements`

---

## 5. สถาปัตยกรรมฐานข้อมูล SQLite และ Domain Repositories

### 5.1 โมเดล Concurrency: 1 Serialized Writer + 4–8 Readers

`SqliteReadWritePoolEngine` (`packages/core-engine/src/runtime/sqlite-engine.ts`) ใช้ Node.js Built-in `node:sqlite` (`DatabaseSync`) ออกแบบเป็น Read/Write Split Pool:

- **Writer Connection (1 เส้น):** รันคำสั่งเขียนทั้งหมดผ่าน FIFO `writerQueue` แบบ Serialized (`BEGIN IMMEDIATE ... COMMIT`) พร้อม `PRAGMA journal_mode = WAL`, `PRAGMA synchronous = NORMAL`, `PRAGMA foreign_keys = ON`, `PRAGMA busy_timeout = 5000`
- **Reader Pool (4–8 เส้น):** เปิดด้วย `PRAGMA query_only = ON` เพื่อรองรับการอ่านพร้อมกันสูง (เช่น หน้าขาย POS, รายงาน, และ Guest QR Menu) โดยไม่บล็อก Writer และป้องกันการเขียนหลุดเข้า Reader

### 5.2 โครงสร้างตารางฐานข้อมูลทั้งหมด (34 Locked Tables + 4 Triggers + 2 Cloud Tables)

> **คำเตือนสำคัญสำหรับนักพัฒนา:** ไฟล์ `packages/core-engine/migrations/0001_initial_v3_1_schema.sql` ถูกล็อก Checksum ด้วย SHA-256 (`866a600d3e5eaf0351712c2e7d3085dc6abd68f39f800a1dc7d7ada1895b8d37`) ใน `0001_initial_v3_1_schema.sha256` **ห้ามแก้ไขไฟล์นี้โดยตรง** การเพิ่มข้อมูลคอนฟิกรุ่นใหม่ทำได้ 2 วิธี:
> 1. เก็บเป็น key-value ลง `store_config` (พร้อมลงลายเซ็น `HMAC-SHA256` หากเป็นค่าสำคัญ)
> 2. สร้างตารางเสริมแบบ Additive (`CREATE TABLE IF NOT EXISTS`) โดยไม่แตะ `schema_migrations` (ตามแบบ `CloudOutboxStore`)

| กลุ่มตาราง | รายชื่อตารางใน `0001_initial_v3_1_schema.sql` | หน้าที่หลัก |
|---|---|---|
| **System & Security (4)** | `store_config`, `security_keyring`, `security_audit_logs`, `schema_migrations` | คอนฟิกร้าน (HMAC), คีย์ระบบ, ประวัติความปลอดภัย, เวอร์ชันสกีมา |
| **Organization & Shift (5)** | `outlets`, `pos_terminals`, `users`, `pos_shifts`, `cash_drawer_movements` | สาขา, เครื่อง POS, พนักงาน/PIN/Role, กะขาย, เงินเข้า-ออกลิ้นชัก |
| **Catalog, BOM & Modifiers (7)** | `categories`, `items`, `item_variants`, `item_components`, `modifier_groups`, `item_modifier_groups`, `modifiers` | หมวดหมู่, สินค้า/SKU, สูตร BOM DAG, ตัวเลือกเสริม (หวาน/ท็อปปิ้ง) |
| **Inventory & Ledger (2)** | `inventory_levels`, `inventory_transactions` | สต็อกคงเหลือปัจจุบัน + สมุดบัญชีสต็อกแบบ Append-Only |
| **Procurement & WMS (10)** | `suppliers`, `purchase_orders`, `purchase_order_items`, `purchase_order_landed_costs`, `transfer_orders`, `transfer_order_items`, `stock_adjustments`, `stock_adjustment_items`, `inventory_counts`, `inventory_count_items` | ซัพพลายเออร์, ใบสั่งซื้อ PO + Landed Cost, โอนสต็อกข้ามสาขา, ปรับสต็อก, ตรวจนับสต็อก |
| **Sales, Payments & KDS (6)** | `sales_orders`, `sales_order_items`, `sales_order_item_modifiers`, `payment_transactions`, `kitchen_orders`, `kitchen_order_items` | บิลขาย, รายการสินค้า/ตัวเลือกในบิล, ชำระเงินแยกจ่าย (Split-Tender), ตั๋วครัว KDS |
| **Immutable Triggers (4)** | `trg_prevent_inv_tx_update`, `trg_prevent_inv_tx_delete`, `trg_prevent_sec_audit_update`, `trg_prevent_sec_audit_mutation` | บล็อก `UPDATE`/`DELETE` บน `inventory_transactions` และ `security_audit_logs` ระดับ SQLite |
| **Additive Cloud Tables (2)** | `cloud_sync_config`, `cloud_sync_outbox` *(สร้างโดย `CloudOutboxStore`)* | คอนฟิก Cloud Companion + Token เข้ารหัส DPAPI + คิว Outbox ทนเน็ตหลุด |

### 5.3 การแบ่ง Domain Repositories (8 โมดูล)

`SqliteReadWritePoolEngine` ทำหน้าที่เป็น Facade และมอบหมายตรรกะ SQL ทั้งหมดไปยัง 8 โมดูลเฉพาะทางใน `packages/core-engine/src/runtime/domains/`:

| ไฟล์ Domain Repository | ความรับผิดชอบ |
|---|---|
| `catalog-modifiers-domain.ts` | CRUD หมวดหมู่, สินค้า/Variant, ซัพพลายเออร์, Modifier Groups & Modifiers |
| `inventory-po-transfer-domain.ts` | รับของ PO + Landed Cost, ปรับสต็อก, ตรวจนับสต็อก (Stocktake), โอนสต็อกระหว่างสาขา, เช็ก Ledger Invariant |
| `bom-kds-domain.ts` | จัดการกราฟสูตร BOM DAG (ป้องกัน Cycle), ผลิตเตรียมขาย (`PRODUCTION_BUILD`), คิวตั๋วครัว KDS และ Bump |
| `sales-shift-domain.ts` | Checkout (รวม Split-Tender & Multi-Currency FX), ตัดสต็อก BOM, ยกเลิกบิล (`VOID_RETURN`), เปิด/ปิดกะ (Blind Drop) |
| `held-bills-domain.ts` | พักบิล/บิลโต๊ะ, ล็อก Claim ไม่ให้ทับกัน, ยกเลิกรายการในบิลพัก (พร้อม HMAC Tamper Guard) |
| `qr-guest-domain.ts` | คอนฟิก QR/NFC, Brand Theme, เซสชันโต๊ะแบบ Signed Token, รับออเดอร์ลูกค้าและเรียกพนักงาน |
| `reports-domain.ts` | รายงาน 4 มิติ: Shift Z-Report, ภาษีขาย ABB/TaxRIS, มูลค่าคลัง (MAC), กำไรขั้นต้น & ต้นทุน COGS |
| `security-settings-domain.ts` | First-Run Onboarding, พนักงาน & PIN Hash, โหมดธุรกิจ, ตั้งค่าร้าน/ภาษี/QR (HMAC), Audit Logs, USB Backup & Schema Upgrade |

---

## 6. Backend HTTP Server, Local IPC และ Guest LAN Server

### 6.1 การไหลของคำขอ (Request Lifecycle)

```text
React UI (pos-transport.ts)
  ──▶ HTTP Request + Authorization: Bearer <HMAC Session Token>
  ──▶ pos-desktop-server.ts (Session Verify + RBAC Guard + Locale Resolve)
  ──▶ Route Module (1 ใน 7 ไฟล์ใต้ src/server/routes/)
  ──▶ LocalIpcBridge (packages/cluster-gateway)
  ──▶ SqliteReadWritePoolEngine ──▶ Domain Repository ──▶ SQLite WAL
  ──▶ [Non-Blocking] CloudEventHookPublisher ──▶ cloud_sync_outbox (ถ้าเปิด Cloud)
```

### 6.2 แผนที่ 7 โมดูล Route ของ POS Core Server (`127.0.0.1:4173`)

| ไฟล์ใน `packages/ui-presentation/src/server/routes/` | กลุ่ม Endpoint หลัก |
|---|---|
| `onboarding-bootstrap-routes.ts` | `/api/bootstrap`, `/api/onboarding/complete`, `/api/onboarding/preview-wizard` |
| `printer-auth-routes.ts` | `/api/auth/pin-login`, `/api/auth/logout`, `/api/auth/users`, `/api/printer/*`, `/api/hal/kick-drawer`, `/api/hal/print-canvas-raster` |
| `pos-checkout-routes.ts` | `/api/pos/checkout`, `/api/pos/void`, `/api/pos/reprint`, `/api/pos/orders`, `/api/pos/held-bills*`, `/api/pos/promptpay-qr`, `/api/pos/validate-laoqr-template`, `/api/pos/verify-slip-step1`, `/api/hal/simulate-scan` |
| `catalog-kds-routes.ts` | `/api/catalog`, `/api/catalog/variant*`, `/api/catalog/category`, `/api/catalog/supplier`, `/api/catalog/modifier*`, `/api/catalog/image/*`, `/api/kds/tickets`, `/api/kds/bump` |
| `warehouse-barcode-routes.ts` | `/api/warehouse/po-*`, `/api/warehouse/receive-po`, `/api/warehouse/build-prep`, `/api/warehouse/bom-*`, `/api/warehouse/adjust-stock`, `/api/warehouse/stocktake`, `/api/warehouse/transfer-*`, `/api/warehouse/ledger`, `/api/warehouse/barcode-label-config`, `/api/warehouse/print-barcode-labels` |
| `shift-reports-settings-routes.ts` | `/api/shift/*`, `/api/reports`, `/api/usb-backup/*`, `/api/profile/switch`, `/api/settings/store|fiscal|locale`, `/api/security/audit-logs`, `/api/cluster/open-pin`, `/api/hal/printer-state|ups-state` |
| `qr-cloud-update-routes.ts` | `/api/qr-ordering/*` (Config, Brand Studio, NFC Tags, Table Sessions, Guest Inbox), `/api/settings/cloud-companion*`, `/api/settings/auto-update/*` |

- **Session Authentication & RBAC:** เมื่อ `enforceApiSessionAuth = true` (เปิดเสมอในการใช้งานจริง) ระบบออก Session Token ลงนาม `HMAC-SHA256` ผูกกับ `userId`, `role` (`OWNER`, `MANAGER`, `CASHIER`, `WAREHOUSE`, `KITCHEN`), และ `nonce` (เพิกถอนได้เมื่อ Logout) พร้อมป้องกัน Brute-Force PIN (ล็อกชั่วคราว 30 วินาทีหลังกรอกผิด 5 ครั้งติดกัน)

### 6.3 Zero-Trust Isolated Guest LAN Server (`0.0.0.0:4174`)

ไฟล์ `packages/ui-presentation/src/server/guest-qr-server.ts` รันเป็น **`http.Server` แยกอิสระ** (ปิดเป็นค่าเริ่มต้น):

- **Hard Isolation:** ปฏิเสธทุกเส้นทาง POS/Admin (`/api/bootstrap`, `/api/pos/*`, `/api/settings*`, ฯลฯ) ด้วย **HTTP 403** ทันที
- **Allowlisted Endpoints Only:** เปิดเฉพาะหน้าเมนูมือถือ (`/m`), ภาพสินค้าที่เปิดขาย, ฟอนต์ออฟไลน์, Captive Portal Probes (`/generate_204`, `/hotspot-detect.html`, `/ncsi.txt`, ฯลฯ), `POST /api/guest/orders`, `POST /api/guest/service-call`, และสถานะออเดอร์
- **Server-Side Price Re-Computation:** ราคาสินค้าและตัวเลือกทั้งหมดคำนวณใหม่จาก SQLite ฝั่งเซิร์ฟเวอร์ด้วย Fixed-Point เสมอ (ไม่เชื่อราคาที่ส่งจากมือถือลูกค้า)
- **Sliding-Window Rate Limiter:** จำกัดจำนวนออเดอร์ต่อ IP ต่อนาที (ค่าเริ่มต้น 10 ครั้ง/นาที, FIFO bounded 500 IPs)

---

## 7. สถาปัตยกรรม Frontend UI, i18n และระบบดีไซน์

### 7.1 Tech Stack & Bundle Splitting (`packages/ui-presentation`)

- **Framework:** React 19 + TypeScript Strict + Vite 6 + Tailwind CSS v4 (`@tailwindcss/vite`)
- **Code Splitting (`vite.config.mjs`):**
  - แยก vendor chunk ชัดเจน: `vendor-react`, `vendor-icons` (`lucide-react`), `vendor-qrcode`, และ `vendor-zxing` (โหลดแบบ **Lazy Dynamic Import** เฉพาะตอนเปิดกล้องสแกนบาร์โค้ดเท่านั้น เพื่อไม่ให้ถ่วงเวลาเปิดแอป)
  - Secondary Workspaces (`WarehouseWorkspace`, `KdsWorkspace`, `BomStudioWorkspace`, `ShiftAndReportsWorkspace`, `SystemSettingsWorkspace`, `FirstRunWizardModal`, `HilSimulatorDrawer`) โหลดด้วย `React.lazy` + `WorkspaceSkeleton` (Zero CLS)
  - ฟอนต์หลัก `Noto Sans Thai` และ `Noto Sans Lao` (weights `400–700`) บันเดิลออฟไลน์ในแอป ส่วนฟอนต์ตกแต่งของ Brand Studio (`offline-fonts.ts`) โหลดแบบ Dynamic `import()` เฉพาะเมื่อเปิด `GuestBrandStudioPanel`

### 7.2 โครงสร้างหน้าจอและ Component หลัก (`src/app/components/`)

| โมดูล | คอมโพเนนต์สำคัญ | รายละเอียดเชิงสถาปัตยกรรม |
|---|---|---|
| **App Shell** | `App.tsx`, `AppSidebar.tsx`, `PinLockModal.tsx` | Collapsible Icon Rail, Dynamic `document.title` (ซิงก์ไป Win32 Title Bar), Global Barcode Hook, Bottom-Center Semantic Toast |
| **POS Register** | `PosRegisterWorkspace.tsx`, `pos/PosCatalogStudioGrid.tsx`, `pos/ProductEditorialArtwork.tsx`, `pos/PosCartSidebar.tsx`, `pos/PosCheckoutModal.tsx`, `pos/PosCompletedReceiptsView.tsx`, `pos/PosHeldBillsView.tsx`, `pos/PosSupermarketScanLedger.tsx` | การ์ดสินค้าสไตล์ **Floating Cutout** พร้อม **Smart Dual-Framing** (รูปไดคัท PNG/WebP โปร่งใสแสดงแบบลอยมีเงา ส่วนรูป JPG ถ่ายจริงแสดงกรอบโค้งกว้างเต็มตา), ตะกร้าฝั่งขวาแบบ Viewport-Locked (`lg:h-[calc(100dvh-100px)]`), แยกจ่าย Split-Tender + Multi-Currency FX |
| **Warehouse & WMS** | `WarehouseWorkspace.tsx` + 7 แท็บใน `warehouse/*` + `BarcodeLabelPrintWorkspace.tsx` | แยกเป็นโมดูลย่อยครบ (Catalog, Categories, Modifiers, PO, Prep Build, Stocktake/Transfer, Semantic Emerald/Rose Ledger) |
| **Onboarding & Settings** | `FirstRunWizardModal.tsx`, `SystemSettingsWorkspace.tsx`, `CloudCompanionSettingsCard.tsx`, `QrOrderingSettingsCard.tsx`, `GuestBrandStudioPanel.tsx` | ดีไซน์สว่างคลีนสไตล์ Apple/Stripe, ภาษาคนทั่วไปทั้ง ไทย/ลาว/EN, ซ่อนค่าเทคนิคไว้ใน Native `<details class="rube-disclosure">` |
| **Shared Primitives** | `ui/UiPrimitives.tsx` | Native Top-Layer `<dialog>` (`showModal()`, `closedby="any"` + pointer fallback, `@starting-style`), `GoogleSwitch`, `SettingsCard`, `SettingsRow`, WAI-ARIA `handleTabListKeyDown` |

### 7.3 ระบบหลายภาษาออฟไลน์ (`th` | `lo` | `en`) & AST Guards

- พจนานุกรมหลักอยู่ใน `packages/ui-presentation/src/app/i18n/translations.ts` พร้อม Hook `useI18n()` (`t()`, `pick()`, `money()`, `dateTime()`)
- **Guest Mobile App (`src/guest-app/`)** แยกคอมไพล์เป็น Single-File Bundle ด้วย `scripts/build-guest-menu-bundle.mjs` (รันอัตโนมัติใน `npm run build:ui`) ให้เบาและโหลดไวบนมือถือผ่าน Wi-Fi ร้าน
- **Automated Localization Guards (Phase 8O):** ชุดทดสอบ `phase8-local-qr-ordering.test.ts` รัน TypeScript AST Scanner ตรวจสอบทุกไฟล์ใน `src/app/` เพื่อรับประกัน:
  1. **Zero-Thai-Leakage:** ห้ามมีข้อความภาษาไทยหลุดนอก `pick(th, lo, en)` หรือ `translations.ts`
  2. **Zero Mixed-Script:** ห้ามมีอักษรไทยปะปนในสตริงภาษาลาว (`lo`)
  3. **SSR Health:** ทุก Component หลักทั้ง 16 ตัวต้องเรนเดอร์ `renderToStaticMarkup` ได้ในโหมด `lo` และ `en` โดยไม่พัง

---

## 8. Hardware Abstraction Layer (HAL) และ Local LAN Cluster

### 8.1 HAL Drivers (`packages/hal-drivers`)

- **Scanner (`scanner/mod.ts` + `useGlobalBarcodeScanner.ts`):** อ่าน `KeyboardEvent.code` แทน `event.key` ทำให้ยิงบาร์โค้ดติด 100% แม้คีย์บอร์ด Windows ค้างเป็นภาษาไทยหรือลาว พร้อมกลไก **First-Char Rollback** ลบอักขระตัวแรกที่อาจหลุดเข้าช่องค้นหา
- **Scale Barcode (`barcode/mod.ts`):** ถอดรหัสบาร์โค้ด EAN-13 จากเครื่องชั่งน้ำหนักสินค้าสด ทั้งแบบฝังน้ำหนัก (`Prefix 20–24`) และฝังราคา (`Prefix 25–29` พร้อมตัวคูณปรับได้สำหรับเงินกีบ LAK)
- **Thermal Receipt Printer (`printer/mod.ts`, `printer/transport.ts`, `utils/thai-canvas-rasterizer.ts`):** วาดใบเสร็จเป็นภาพ 1-Bit Monochrome `203-DPI` ผ่าน HTML5 Canvas (ทำให้พิมพ์สระลอยไทยและอักษรลาวได้สวย 100% ไม่เพี้ยน) แล้วหั่นเป็นแถบ `GS v 0` แถบละ 64–128 dots ส่งออกผ่าน **Windows Raw Spooler (`winspool.drv`)** หรือ **LAN TCP Port 9100** พร้อมส่งคำสั่งเปิดลิ้นชัก `ESC p`
- **Barcode Label Printer (`printer/barcode-label.ts`):** รองรับสติกเกอร์ A4, Windows Print Dialog, **TSPL** (Xprinter/TSC/Gprinter), **ZPL** (Zebra), และพิมพ์ป้ายบนเครื่องพิมพ์ใบเสร็จ 80mm/58mm
- **Payment QR & Slip Anti-Fraud (`payment/mod.ts`, `shared-contracts/src/lao-payment.ts`):** สร้าง EMVCo PromptPay QR & Dynamic LAOQR แบบออฟไลน์ 100% พร้อมตรวจโครงสร้าง TLV และป้องกันสลิปโอนซ้ำ (`duplicate ref/transRef`)
- **UPS Monitor (`ups/mod.ts`):** ตรวจจับไฟดับและแบตเตอรี่ต่ำเพื่อทำ WAL Checkpoint ป้องกันข้อมูลเสียหาย และพัก Cloud Sync ชั่วคราวเมื่อแบตวิกฤต

### 8.2 Local LAN Cluster (`packages/cluster-gateway`)

- รองรับการเชื่อมหลายเครื่องในร้าน (Primary POS + Secondary POS + Kitchen KDS) ผ่าน **mDNS (`_rube-pos._tcp.local.`)**
- จับคู่อย่างปลอดภัยด้วย **6-Digit One-Time mTLS Pairing PIN** (`mtls_ca.rs`)
- ซิงค์ออเดอร์ครัวด้วยเลขลำดับเพิ่มทางเดียว (`sequence_id` ใน `kds_sync.rs`) และป้องกัน Split-Brain ด้วย `cluster_epoch` + `global_tx_seq` (`tx_replicator.rs`, `lan-cluster-coordinator.ts`)

---

## 9. สถาปัตยกรรมความปลอดภัย (Defense-in-Depth)

| ชั้นป้องกัน | กลไกที่ใช้งานจริง | ไฟล์อ้างอิง |
|---|---|---|
| **1. Dual-KEK External Keystore** | แยก `keystore.manifest.json` ไว้นอกฐานข้อมูล ห่อ 256-bit DEK ไว้ 2 ช่องด้วย AES-256-GCM: (1) **DPAPI Slot** สำหรับเปิดเครื่องอัตโนมัติทุกเช้า และ (2) **Recovery Slot (`scrypt`/Argon2id)** สำหรับกู้คืนข้ามเครื่องผ่าน `.recovery-kit` เขียนไฟล์แบบ Atomic (`.part` + `fsync` + `rename`) | `packages/core-engine/src/runtime/keystore-envelope.ts` |
| **2. Config & Held-Bill Integrity** | ลงนาม `HMAC-SHA256` บนค่าสำคัญใน `store_config` (ชื่อร้าน, Tax ID, PromptPay, LAOQR, อัตราแลกเปลี่ยน, โหมดธุรกิจ) และ `held_bills` หากมีการแอบแก้ไฟล์ SQLite โดยตรงระบบจะแจ้ง `Security Tamper Alert` ทันที | `security-settings-domain.ts`, `held-bills-domain.ts` |
| **3. Immutable Database Audit** | SQLite Triggers 4 ตัวห้ามแก้ไข/ลบ `inventory_transactions` และ `security_audit_logs` | `0001_initial_v3_1_schema.sql` |
| **4. 14-Shift Encrypted USB Backup** | สำรองฐานข้อมูลเข้ารหัส AES-256 อัตโนมัติทุกครั้งที่ปิดกะ (หมุนเวียนเก็บ 14 กะล่าสุด) รองรับไดรฟ์ USB ภายนอกพร้อม Local Fallback Mirror | `server-media-usb-helpers.ts`, `security-settings-domain.ts` |
| **5. API Session & RBAC** | Token ลงนาม `HMAC-SHA256` + ตรวจ Role ฝั่ง Server ทุก Endpoint + PIN Lockout 5 ครั้ง | `pos-desktop-server.ts`, `utils/rbac.ts` |

---

## 10. Cloud Companion PWA และ Ed25519 Auto-Update

### 10.1 Opt-In One-Way Cloud Companion (`apps/web-portal` + `firebase/`)

```mermaid
sequenceDiagram
    participant POS as POS Terminal (Local SQLite)
    participant Worker as CloudSyncWorker (Opt-In)
    participant Fn as Firebase Functions v2 (asia-southeast1)
    participant DB as Cloud Firestore (Fail-Closed Rules)
    participant Owner as Owner Companion PWA (Mobile)

    Note over POS,Owner: 1. การจับคู่ 6-Digit QR (อายุ 5 นาที)
    POS->>Fn: POST createPairingSession
    Fn-->>POS: code6 + pollSecret + QR URL
    Owner->>Fn: POST claimPairingSession (Firebase Auth ID Token)
    POS->>Fn: POST pollPairingSession (pollSecret)
    Fn-->>POS: terminalDeviceToken (เก็บแบบ DPAPI-AES256-GCM)

    Note over POS,Owner: 2. การซิงก์ยอดและแจ้งเตือนทางเดียว (Read-Only Cloud)
    POS->>POS: Event (Sale / Void / Shift Close / Low Stock / UPS) -> cloud_sync_outbox
    Worker->>Fn: POST ingestPosOutboxBatch (Bearer terminalDeviceToken + Idempotency Key)
    Fn->>DB: เขียน dailySummaries & events (Admin SDK Only)
    Fn-->>Owner: ส่งแจ้งเตือน FCM Web Push (เลือกเปิด-ปิดตามเหตุการณ์ได้)
    Owner->>DB: อ่านยอดขายสดแบบ Read-Only (ตรวจ ownerUid == request.auth.uid)
```

- **Firebase Functions v2 (`firebase/functions/src/index.ts`):** ส่งออก 5 HTTPS Endpoints ใน `asia-southeast1`: `createPairingSession`, `claimPairingSession`, `pollPairingSession`, `ingestPosOutboxBatch`, และ `revokeTerminal`
- **Firestore Security Rules (`firebase/firestore.rules`):** ใช้หลัก Fail-Closed Multi-Tenant — ผู้ใช้ฝั่ง Client อ่านได้เฉพาะ `stores/{storeId}` ที่ตนเป็นเจ้าของ และ **ไม่สามารถสร้าง/แก้ไข/ลบข้อมูลร้านได้เลย** (เขียนได้เฉพาะ Admin SDK จาก Cloud Functions เท่านั้น) ส่วน `terminalSecrets`, `pairingSessions`, และ `rateLimits` ถูกบล็อก 100% จาก Client

### 10.2 Zero-Trust Signed Auto-Update (`auto-update-service.ts`)

1. ปิดเป็นค่าเริ่มต้น (`autoUpdateEnabled = false`)
2. ดาวน์โหลด `latest.json` เฉพาะ HTTPS จากโดเมนใน Allowlist (บล็อก Cross-Domain Redirect)
3. ตรวจสอบลายเซ็น **Offline Ed25519** ด้วย Public Key ที่ฝังในแอป (Private Key อยู่เครื่องผู้พัฒนาเท่านั้นผ่าน `npm run release:keygen` / `npm run release:sign`)
4. **Anti-Downgrade:** ปฏิเสธเวอร์ชันที่ต่ำกว่าหรือเท่ากับเวอร์ชันปัจจุบัน
5. บังคับกรอก **Owner PIN** + ตรวจว่าไม่มีสินค้าค้างในตะกร้า POS
6. สำรองฐานข้อมูล SQLite เข้ารหัสลง `usb-backups/` ก่อนอัปเดต
7. ตรวจ **SHA-256** แบบ `timingSafeEqual` ของไฟล์ `Setup.exe` ก่อนสั่งรัน `Setup.exe --silent`

---

## 11. Desktop Shell (Tauri v2), ตัวติดตั้ง Windows WPF และ Build Pipeline

### 11.1 Tauri v2 Native Desktop Shell (`src-tauri/src/main.rs`)

- **Bundled Runtime:** สปอว์น `runtime/node.exe` ที่แพ็กติดมากับตัวติดตั้งเพื่อรัน `scripts/start-pos-app.ts` โดยลูกค้าไม่ต้องลง Node.js แยก
- **Win32 Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`):** ผูกโปรเซสลูก Node.js เข้ากับ Job Object ของ Windows เพื่อให้เมื่อปิดหน้าต่างแอป โปรเซสเบื้องหลังถูกปิดสะอาดทันทีไม่เหลือ Zombie Process
- **Backend Watchdog & Single-Instance Lock:** ตรวจสอบพอร์ต `4173–4195` และรีสตาร์ต Backend อัตโนมัติหากล่ม เก็บฐานข้อมูลจริงไว้ที่ `%LOCALAPPDATA%\RubeStockPOS\data\rube_pos_live.db` และ Log ที่ `%LOCALAPPDATA%\RubeStockPOS\logs\backend.log`
- **Dynamic Title Bar Sync:** ใช้ `.on_document_title_changed` ซิงก์ Title Bar ของหน้าต่าง Windows ตามภาษา (`ไทย / ລາວ / EN`) และแท็บที่เปิดอยู่แบบเรียลไทม์ รองรับโหมด `--kiosk` เต็มจอ

### 11.2 ตัวติดตั้ง Windows Native WPF & 5-Stage Build Pipeline (`scripts/build-desktop-installer.ts`)

เมื่อรัน `npm run build:installer` ระบบจะทำ 5 ขั้นตอนอัตโนมัติ:

1. **`[1/5] Build UI`:** รัน `npm run build:ui` (คอมไพล์ Guest App Bundle + React 19 Production Bundle)
2. **`[2/5] Compile Tauri v2 Shell`:** สร้างไอคอน squircle (`icon.ico`), คอมไพล์ `src-tauri` โหมด `--release --features custom-protocol` → `RubeStockPOS-DesktopShell.exe` และรัน `--check-only` smoke test
3. **`[3/5] Stage Payload + Compile WPF Uninstaller`:** รวบรวมไฟล์ Runtime + `runtime/node.exe` และคอมไพล์ `Uninstall.exe` ด้วย `.NET 4.x csc.exe` + WPF (`/codepage:65001`)
4. **`[4/5] Compile Standalone WPF Setup Installer`:** บีบอัด Payload ฝังเป็น Resource (`RubePayload.zip`) และคอมไพล์ `RubeStockPOS_3.1.1_x64_Setup.exe` (Frameless Rounded WPF UI รองรับ 3 ภาษา `ไทย | ລາວ | EN` พร้อมโหมด `--silent` / `/S` สำหรับ Auto-Update และช่างติดตั้ง)
5. **`[5/5] Air-Gapped MSI + EV Manifest`:** สร้าง `RubeStockPOS_3.1.1_x64_AirGapped.msi`, ไฟล์ตรวจสอบ `manifest.json` ผูกกับ Schema SHA-256 และ `INSTALL_GUIDE_TH.txt` ใน `dist-installer/`

---

## 12. คู่มือเริ่มต้นสำหรับนักพัฒนาใหม่ (Onboarding, Testing & PR Rules)

### 12.1 เครื่องมือที่ต้องติดตั้ง (Prerequisites)

- **Node.js `>= 22.6.0`** (จำเป็นสำหรับ Built-in `node:sqlite` และ Native TypeScript Execution)
- **Rust Toolchain (`cargo`, `rustc`)** (สำหรับ `cargo test` และคอมไพล์ `src-tauri`)
- **Windows 10/11 + .NET Framework 4.x (`csc.exe`)** (ติดตั้งมากับ Windows อยู่แล้ว — ใช้คอมไพล์ตัวติดตั้ง WPF ใน `npm run build:installer`)
- **Firebase CLI** (เฉพาะกรณีพัฒนา/Deploy `firebase/functions` หรือ `apps/web-portal`)

### 12.2 คำสั่งที่ใช้งานบ่อย (Essential Commands)

| คำสั่ง | หน้าที่ |
|---|---|
| `npm install` | ติดตั้ง Dependencies ทั้ง Monorepo |
| `npm start` | เปิดระบบเต็มรูปแบบ (Backend + Production UI) ที่ `http://127.0.0.1:4173` (เข้า First-Run Wizard หาก DB ว่าง) |
| `npm run dev:ui` | เปิด Vite HMR Dev Server (`:5173`) พร้อม Proxy `/api` ไปที่ `:4173` |
| `npm run build:ui` | คอมไพล์ Guest Mobile Bundle + React 19 UI Production Bundle |
| `npm run verify:pr-gatekeeping` | **บังคับรันก่อน PR:** ตรวจ 0 Float/parseFloat, Rust↔TS Contract Parity, และ Schema SHA-256 Lock |
| `npm test` | รันชุดทดสอบอัตโนมัติฝั่ง Node/TS ทั้งหมด (**78 Tests**: Accounting Invariants + Phase 0–10 + HIL + AST i18n/SSR) |
| `npm run test:rust` | รันชุดทดสอบฝั่ง Rust Core Crates (`cargo test`) |
| `npm run build:installer` | สร้างตัวติดตั้ง Windows ครบชุด (`Setup.exe`, `AirGapped.msi`, `DesktopShell.exe`) ใน `dist-installer/` |
| `npm run portal:dev` / `portal:build` | พัฒนา / Build เว็บพอร์ทัลและ Owner Companion PWA (`apps/web-portal`) |
| `npm run test:firebase:unit` | ทดสอบ Firebase Cloud Functions v2 (Unit Tests) |
| `npm run test:firebase:emulator` | ทดสอบ Firestore Security Rules และ Functions บน Firebase Emulator |

### 12.3 กฎ 5 ข้อก่อนเปิด Pull Request (PR Checklist)

1. **ห้ามใช้ Float กับเงิน/สต็อก/ภาษี:** รัน `npm run verify:pr-gatekeeping` ต้องผ่านครบทั้ง 3 กฎ
2. **ห้ามแก้ไข `0001_initial_v3_1_schema.sql`:** ใช้ `store_config` หรือตารางเสริมแบบ Additive (`CREATE TABLE IF NOT EXISTS`) แทน
3. **รักษา Contract Parity:** หากแก้ Enum หรือ Fixed-Point Type ใน `packages/shared-contracts/src/` ต้องอัปเดตทั้งฝั่ง TypeScript และ Rust (`lib.rs`) ให้ตรงกัน
4. **ทุกข้อความ UI ต้องรองรับ 3 ภาษา (`th` / `lo` / `en`) และปราศจาก Mixed-Script:** ใช้ `t()` หรือ `pick(th, lo, en)` เสมอ และใช้ภาษาคนทั่วไปสำหรับหน้าจอร้านค้า (แยกค่าเชิงเทคนิคไว้ในส่วน `"สำหรับช่าง"`)
5. **ผ่านการตรวจครบก่อน Merge:** Strict TypeScript (`tsc --noEmit`), `npm run verify:pr-gatekeeping`, `npm test` (78/78), และ `cargo test` (หากแก้โค้ด Rust)

### 12.4 แผนที่นำทางด่วน: "อยากแก้เรื่องนี้ ต้องไปไฟล์ไหน?"

| งานที่ต้องการทำ | ไฟล์ปลายทาง |
|---|---|
| เพิ่ม/แก้ Endpoint API ของ POS | `packages/ui-presentation/src/server/routes/*.ts` + `packages/ui-presentation/src/app/api/pos-transport.ts` |
| เพิ่ม/แก้ตรรกะขาย, สต็อก, PO, BOM, กะ, รายงาน | `packages/core-engine/src/runtime/domains/*.ts` + `sqlite-engine.ts` + `local-ipc-bridge.ts` |
| ปรับหน้าขาย POS, ตะกร้า, การ์ดสินค้า, เช็กเอาต์ | `packages/ui-presentation/src/app/components/PosRegisterWorkspace.tsx` และ `components/pos/*` |
| ปรับหน้าคลังสินค้า, สูตร BOM, พิมพ์บาร์โค้ด | `WarehouseWorkspace.tsx`, `components/warehouse/*`, `BomStudioWorkspace.tsx`, `BarcodeLabelPrintWorkspace.tsx` |
| ปรับหน้าตั้งค่าร้านครั้งแรก หรือหน้าตั้งค่าระบบ | `FirstRunWizardModal.tsx`, `SystemSettingsWorkspace.tsx`, `CloudCompanionSettingsCard.tsx`, `QrOrderingSettingsCard.tsx` |
| ปรับหน้าเมนูมือถือลูกค้า (QR Table Ordering) | `packages/ui-presentation/src/guest-app/*` และ `server/guest-qr-server.ts` (แล้วรัน `npm run build:guest`) |
| ปรับระบบพิมพ์ใบเสร็จ / ลิ้นชัก / เครื่องชั่ง / สแกนเนอร์ | `packages/hal-drivers/src/*` และ `app/utils/thai-canvas-rasterizer.ts` |
| ปรับหน้าต่าง Desktop Windows (Tauri) | `src-tauri/src/main.rs` และ `src-tauri/tauri.conf.json` |
| ปรับหน้าต่างติดตั้ง/ถอนการติดตั้ง Windows (WPF) | `scripts/build-desktop-installer.ts` |
| ปรับ Owner Companion PWA / Firestore Rules / Cloud Functions | `apps/web-portal/src/*`, `firebase/firestore.rules`, `firebase/functions/src/*` |
