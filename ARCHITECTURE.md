# RUBE-STOCK-POS — คู่มือสถาปัตยกรรมระบบฉบับสมบูรณ์ (Architecture & Developer Onboarding Guide)

> **เวอร์ชันเอกสาร:** v4.0.0 — Pure Native Rust + SQLCipher 4.x Single-Binary Enterprise & Franchise Edition (อัปเดตตามโครงสร้างโค้ดจริงล่าสุดบน `main`)
> **กลุ่มเป้าหมาย:** วิศวกรซอฟต์แวร์ (Rust Core/Backend, Tauri Desktop, React Frontend, Cloud/Firebase, QA) ที่เข้าร่วมพัฒนาและดูแลระบบในอนาคต

---

## สารบัญ (Table of Contents)

1. [ภาพรวมระบบและปรัชญาการออกแบบ](#1-ภาพรวมระบบและปรัชญาการออกแบบ-system-vision--principles)
2. [แผนผังสถาปัตยกรรมภาพรวม](#2-แผนผังสถาปัตยกรรมภาพรวม-high-level-system-architecture)
3. [โครงสร้าง Monorepo และกราฟการพึ่งพา](#3-โครงสร้าง-monorepo-และกราฟการพึ่งพา-monorepo-layout--dependency-graph)
4. [กฎเหล็กทางคณิตศาสตร์และสมการบัญชี (Fixed-Point & Invariants)](#4-กฎเหล็กทางคณิตศาสตร์และสมการบัญชี-fixed-point--accounting-invariants)
5. [สถาปัตยกรรมฐานข้อมูล SQLCipher 4.x และ 12 Domain Repositories](#5-สถาปัตยกรรมฐานข้อมูล-sqlcipher-4x-และ-12-domain-repositories)
6. [Pure-Rust Application Server (`rube-app-server`), In-Memory IPC และ On-Demand LAN Servers](#6-pure-rust-application-server-rube-app-server-in-memory-ipc-และ-on-demand-lan-servers)
7. [สถาปัตยกรรม Frontend UI, i18n และระบบดีไซน์](#7-สถาปัตยกรรม-frontend-ui-i18n-และระบบดีไซน์)
8. [Native Rust HAL Drivers และ Local LAN Cluster](#8-native-rust-hal-drivers-และ-local-lan-cluster)
9. [สถาปัตยกรรมความปลอดภัยและการป้องกัน IP (Defense-in-Depth & IP Hardening)](#9-สถาปัตยกรรมความปลอดภัยและการป้องกัน-ip-defense-in-depth--ip-hardening)
10. [Cloud Companion PWA และ Ed25519 Auto-Update](#10-cloud-companion-pwa-และ-ed25519-auto-update)
11. [Single-Binary Desktop Shell (Tauri v2), ตัวติดตั้ง Windows WPF และ Build Pipeline](#11-single-binary-desktop-shell-tauri-v2-ตัวติดตั้ง-windows-wpf-และ-build-pipeline)
12. [คู่มือเริ่มต้นสำหรับนักพัฒนาใหม่ (Onboarding, Testing & PR Rules)](#12-คู่มือเริ่มต้นสำหรับนักพัฒนาใหม่-onboarding-testing--pr-rules)

---

## 1. ภาพรวมระบบและปรัชญาการออกแบบ (System Vision & Principles)

**RUBE-STOCK-POS v4.0** คือระบบขายหน้าร้าน (POS) และบริหารคลังสินค้า (WMS) แบบ **Local-First / Offline-First** ที่คอมไพล์เป็น **Pure Native Rust + SQLCipher 4.x Single Binary** (ไร้ Node.js Runtime ในเครื่องลูกค้า) รองรับทั้งเครื่อง POS สเปกต่ำมาก (RAM 2–4 GB Celeron) และเซิร์ฟเวอร์สาขา Linux/Windows (`rube-pos-headless`) ครอบคลุม 4 โหมดธุรกิจบนฐานข้อมูลเข้ารหัสชุดเดียว:

- `RETAIL` — ร้านค้าปลีก / มินิมาร์ท / ซูเปอร์มาร์เก็ต (สแกนบาร์โค้ดเร็ว + เครื่องชั่งน้ำหนัก)
- `HOSPITALITY` — คาเฟ่ / ร้านอาหาร (สูตร BOM DAG + ตัวเลือกเสริม + KDS + สั่งอาหารจากโต๊ะผ่าน QR/NFC)
- `HYBRID` — ร้านค้าผสม (เปิดใช้ทั้งค้าปลีกและอาหาร/เครื่องดื่มพร้อมกัน)
- `CONSTRUCTION` — ร้านวัสดุก่อสร้างและขายส่ง B2B (หลายหน่วยนับ Multi-UOM, ราคา 3 ระดับ, คำนวณพื้นที่/เผื่อเสีย, ใบเสนอราคา QT, ทยอยส่งของ DO, ลูกหนี้การค้า AR/WHT/วางบิล/Aging, รับคืนสินค้า CN)

### หลักการออกแบบ 7 ข้อที่ห้ามละเมิด (Non-Negotiable Principles)

| หลักการ | เหตุผลและแนวทางปฏิบัติในโค้ดจริง |
|---|---|
| **1. Air-Gapped by Default** | เปิดขาย พิมพ์ใบเสร็จ สั่งเข้าครัว และปิดกะได้ **100% โดยไม่มีอินเทอร์เน็ต** ฟีเจอร์ Cloud Companion และ Auto-Update ปิดเป็นค่าเริ่มต้น (`enabled = false` = 0 outbound packets) |
| **2. Zero Floating-Point Money/Stock** | ห้ามประกาศ `f32`/`f64` ในไฟล์ Rust ภายใต้ `packages/**/*.rs` และห้ามเรียก `parseFloat()` ใน TypeScript ภายใต้ `packages/**/*.ts` ใช้ Scaled Integer + `i128`/`BigInt` เท่านั้น (ตรวจล็อกอัตโนมัติใน `verify:pr-gatekeeping`) |
| **3. Append-Only Ledger & Audit Trail** | ตาราง `inventory_transactions` และ `security_audit_logs` **ห้าม UPDATE/DELETE** มี SQLite Trigger 4 ตัวล็อกระดับฐานข้อมูล |
| **4. Polymorphic Business Profiles & Isolation** | สลับโหมด `RETAIL`, `HOSPITALITY`, `HYBRID`, `CONSTRUCTION` ได้บนฐานข้อมูลชุดเดียว พร้อม Data Isolation Guard ฝั่งเซิร์ฟเวอร์ (แยกหมวดหมู่ สินค้า ตัวเลือก และ KDS ตามโหมด) |
| **5. Multi-Country Fiscal Native** | รองรับ **ไทย (`TH` · THB ฿ · VAT 7% · PromptPay & BOT Mini-QR)** และ **สปป.ลาว (`LA` · LAK ₭ · VAT 10%/0% · LAOQR/OnePay · ปัดเศษเงินสด 500/1,000 ₭ · รับเงินสดต่างประเทศ THB/USD)** พร้อม UI/ใบเสร็จ/Error 3 ภาษา (**ไทย / ລາວ / EN**) ออฟไลน์ |
| **6. Zero-Port Desktop IPC & On-Demand LAN** | โหมด Desktop ใช้ Custom URI Scheme `rubeipc://` (`http://rubeipc.localhost` บน Windows) ยิงตรงเข้า `axum::Router` ในหน่วยความจำพร้อม 256-bit `X-Rube-Ipc-Nonce` (**ไม่เปิดพอร์ต TCP `:4173`**) ส่วน Guest QR (`:4174`), Staff Scanner TLS 1.3 (`:4175`), และ Cluster mTLS เปิดเฉพาะเมื่อกดเปิดใช้งานและปิด Socket ทันทีเมื่อปิดสวิตช์ |
| **7. Maximum Single-Binary IP Protection** | ฐานข้อมูลเข้ารหัสทั้งไฟล์ด้วย **SQLCipher 4.x** (AES-256-CBC + HMAC-SHA512) ปฏิเสธไฟล์ Plaintext `SQLite format 3\0`, คอมไพล์ Rust แบบ `opt-level="s"`, `lto="fat"`, `codegen-units=1`, `panic="abort"`, `strip="symbols"`, ซ่อนความลับด้วย `obfstr!`, ล็อก WebView2 Release, ตัด `node.exe`/`.ts`/`.sql`/`.map`/`.pdb` ออกจากแพ็กเกจติดตั้ง 100% |

---

## 2. แผนผังสถาปัตยกรรมภาพรวม (High-Level System Architecture)

```mermaid
flowchart TB
    subgraph WindowsPC["Store Terminal — Single Native Binary Process (100% Offline-Capable)"]
        subgraph SingleExe["RubeStockPOS-DesktopShell.exe (~12.3 MB · Zero Node.js · 0 Open Ports by Default)"]
            WebView["WebView2 UI Window (Embedded React 19 Dist)\nRelease Lockdown: No DevTools / No Context Menu / CSP"]
            Protocol["Tauri v2 Custom Protocol: rubeipc://\n(In-Memory Axum Dispatch + Per-Boot 256-bit X-Rube-Ipc-Nonce)"]
            AppServer["rube-app-server (Axum 0.7 + Low-Spec Tokio 2-4 Threads)\n9 Route Modules (112 UI Routes) · HMAC Auth · RBAC · 3-Locale i18n"]
            GuestLan["On-Demand Guest QR Server\n0.0.0.0:4174 (Default OFF)\nEmbedded SPA + 13 Offline Fonts"]
            StaffLan["On-Demand Staff Scanner HTTPS TLS 1.3\n0.0.0.0:4175 (Default OFF)\nECDSA P-256 SAN Cert (rcgen + rustls)"]
            LocalIPC["LocalIpcBridge & LanClusterCoordinator\n(rube-cluster-gateway · Split-Brain HTTP 423 Fencing)"]
            CoreEngine["CoreEngine (rube-core-engine)\nSQLCipher 4.x WAL Pool (1 Writer + 2-8 Readers)\n12 Domain Repositories"]
            HalLayer["Native Rust HAL (rube-hal-drivers)\nZero-PowerShell winspool.drv · Linux Raw · TCP 9100\n203-DPI ESC/POS · TSPL2/ZPL · PromptPay/LAOQR · UPS · USB"]
            CloudWorker["CloudSyncWorker & AutoUpdateService\n(reqwest + rustls/ring · ed25519-dalek · Default OFF)"]
        end

        subgraph LocalStorage["Local Persistent Storage (%LOCALAPPDATA%\\RubeStockPOS)"]
            SqlCipherDb["rube_pos_v4.db (SQLCipher 4.x Encrypted)\n57 Tables (34 Locked + 19 Construction + 4 Cloud/Staff) + 4 Triggers"]
            Keystore["keystore.manifest.json\nDual-KEK (Win32 DPAPI / Linux Seal + Argon2id + Zeroize)"]
            UsbBackup["14-Shift Encrypted USB Ring-Buffer Backups\n(Atomic .part + fsync + rename)"]
            MediaDir["product-images/ & staff-draft-images/\n(Magic-Byte Validated JPG / WebP / PNG)"]
        end
    end

    subgraph HeadlessOpt["Optional Linux / Windows Mini-Server"]
        HeadlessBin["rube-pos-headless (~8.7 MB · No WebView)\nCLI Server for Linux/ARM64 Branch Servers & Vite Dev"]
    end

    subgraph StoreLAN["Store Local Wi-Fi / LAN"]
        GuestPhone["Customer Phone\n(Scan Table QR / Tap NFC)"]
        StaffPhone["Staff Smartphone\n(Camera Barcode & Photo Draft Intake)"]
        SecondaryPos["Secondary POS / Kitchen KDS\n(mDNS + ECDSA P-256 mTLS Pairing)"]
        ThermalPrn["Thermal Receipt & Label Printers\n(USB Spooler / LAN 9100) + RJ11 Drawer"]
    end

    subgraph CloudOptIn["Firebase Cloud (Opt-In Read-Only · asia-southeast1)"]
        CloudFn["Firebase Functions v2\n5 HTTPS Endpoints"]
        Firestore["Cloud Firestore\nMulti-Tenant Fail-Closed Rules"]
        FcmPush["Firebase Cloud Messaging\n(FCM Web Push)"]
        WebPortal["Web Portal & Owner PWA\n(apps/web-portal -> Firebase Hosting)"]
    end

    WebView <-->|"In-Memory rubeipc://\n+ X-Rube-Ipc-Nonce + Bearer"| Protocol
    Protocol -->|"tower::ServiceExt::oneshot"| AppServer
    AppServer --> LocalIPC
    GuestLan -->|"Zero-Trust 403 on POS API"| LocalIPC
    StaffLan -->|"Zero-Trust 403 on POS API"| CoreEngine
    LocalIPC --> CoreEngine
    AppServer --> HalLayer
    CoreEngine <-->|"256-bit DEK (Zeroizing)"| SqlCipherDb
    CoreEngine -.-> Keystore
    CoreEngine -.-> UsbBackup
    AppServer <--> MediaDir
    HeadlessBin -.->|"Shares Same rube-app-server Crate"| AppServer

    GuestPhone <-->|"Wi-Fi LAN :4174 (Opt-In)"| GuestLan
    StaffPhone <-->|"Wi-Fi LAN HTTPS :4175 (Opt-In)"| StaffLan
    LocalIPC <-->|"mDNS / mTLS (Opt-In)"| SecondaryPos
    HalLayer --> ThermalPrn

    CloudWorker -.->|"Outbound HTTPS Only\n(OS-Sealed Token)"| CloudFn
    CloudFn --> Firestore
    CloudFn --> FcmPush
    Firestore --> WebPortal
    FcmPush --> WebPortal
    CloudWorker -.->|"Ed25519 Verified\nlatest.json"| WebPortal
```

---

## 3. โครงสร้าง Monorepo และกราฟการพึ่งพา (Monorepo Layout & Dependency Graph)

โปรเจกต์ใช้ **Unified Cargo Workspace** (6 Rust Crates รวม `src-tauri` และ Vendored SQLCipher) ควบคู่กับ **NPM Workspaces** (สำหรับ Build React 19 UI, Guest/Staff Offline Bundles, Firebase Functions/Portal, และสคริปต์ตรวจสอบ/สร้างตัวติดตั้ง)

### กราฟการพึ่งพาระหว่างแพ็กเกจ (Strict Acyclic Layering)

```mermaid
flowchart LR
    VENDOR["vendor/libsqlite3-sys\nVendored SQLCipher 4.x\n(AES-256-CBC + HMAC-SHA512)"]
    SC["packages/shared-contracts\nFixed-Point · Currency · Construction\nQR/NFC · Barcode · Staff · Cloud DTOs"]
    CE["packages/core-engine\nSQLCipher WAL Pool · Dual-KEK\n12 Repositories · Pure Math Domains"]
    HAL["packages/hal-drivers\nWin32/Linux Printer · TCP 9100 · Labels\nScanner · Barcode · Payment · UPS · USB"]
    CG["packages/cluster-gateway\nLocalIpcBridge · LanClusterCoordinator\nmDNS · ECDSA P-256 mTLS CA · Fencing"]
    AS["packages/app-server\nAxum Router (9 Modules) · Guest QR :4174\nStaff TLS :4175 · Cloud · AutoUpdate\n+ bin/rube-pos-headless"]
    UI["packages/ui-presentation\nReact 19 App + guest-app + staff-app\n(Vite 6 -> Embedded Static Dist)"]
    TAURI["src-tauri\nrube-stock-pos-desktop\nSingle-Binary Tauri v2 + rubeipc://"]
    PORTAL["apps/web-portal\nMarketing Site + Owner PWA"]
    FB["firebase/functions\n5 Cloud Functions + Fail-Closed Rules"]

    CE --> VENDOR
    CE --> SC
    HAL --> SC
    CG --> SC
    CG --> CE
    AS --> SC
    AS --> CE
    AS --> HAL
    AS --> CG
    UI --> SC
    UI --> HAL
    TAURI --> AS
    TAURI --> CE
    TAURI --> SC
    TAURI -.->|"Embeds Dist at Compile Time"| UI
    FB -.->|"Shared Contract Semantics"| SC
    PORTAL -.->|"Firebase SDK"| FB
```

> **กฎการพึ่งพา:** ห้ามสร้าง Circular Dependency ข้ามแพ็กเกจเด็ดขาด (`shared-contracts` ต้องไม่มี dependency ไปยัง crate/แพ็กเกจอื่นใน monorepo, ฝั่ง React UI ภายใต้ `packages/ui-presentation/src/app/` ห้าม import `node:*`, และ `rube-app-server` / `rube-pos-headless` ต้องไม่มี dependency ของ Tauri/WebView เพื่อให้คอมไพล์แบบ Headless Linux ได้)

### แผนที่โฟลเดอร์จริงทั้งหมดในโปรเจกต์

```text
RUBE-STOCK-POS/
├── ARCHITECTURE.md                  # เอกสารสถาปัตยกรรมฉบับนี้ (Source of Truth)
├── README.md                        # ภาพรวมและคำสั่งรัน/ทดสอบ
├── Changelog.md                     # ประวัติการพัฒนาแต่ละเวอร์ชัน
├── Cargo.toml                       # Unified Rust Workspace (6 crates + Fat-LTO/Strip release profile)
├── package.json                     # NPM Workspace + สคริปต์ Build/Test/Verify/Installer v4.0.0
├── firebase.json / .firebaserc      # คอนฟิก Firebase Hosting, Firestore, Functions, Auth
│
├── vendor/
│   └── libsqlite3-sys/              # Patched libsqlite3-sys เชื่อม SQLCipher 4.x แบบ Static
│
├── packages/
│   ├── shared-contracts/            # สัญญาข้อมูลกลาง (Rust + TypeScript Parity ครบทุกโมดูล)
│   │   └── src/
│   │       ├── lib.rs / index.ts
│   │       ├── fixed_point.rs       / fixed-point.ts       # MilliUnit, Satang, MicroBaht, BasisPoints, round_div_i128/roundDivBigInt
│   │       ├── currency.rs          / currency.ts          # TH/LA Fiscal Config, VAT, LAK Cash Rounding, FX Rates
│   │       ├── ipc_commands.rs      / ipc-commands.ts      # BusinessProfile (4 โหมด), UserRole, TaxMode, Core DTOs
│   │       ├── construction.rs      / construction.ts      # Multi-UOM, 3-Tier Price, QT/DO/AR/CN & Estimator Math
│   │       ├── lao_payment.rs       / lao-payment.ts       # EMVCo LAOQR Static-to-Dynamic Parser & CRC16 Validator
│   │       ├── qr_ordering.rs       / qr-ordering.ts       # Table QR Sessions, NFC NDEF/WSC Builder, Guest Order DTOs
│   │       ├── guest_brand_theme.rs / guest-brand-theme.ts # Curated Brand Themes & WCAG Contrast Helpers
│   │       ├── barcode_printing.rs  / barcode-printing.ts  # Label Presets (A4/50x30/40x30/58mm/80mm) & Modes
│   │       ├── staff_scanner.rs     / staff-scanner.ts     # Staff Mobile Scanner Config, Pairing, Draft & CSV DTOs
│   │       ├── cloud_companion.rs   / cloud-companion.ts   # Cloud Outbox Events, Signed Release Manifest, Semver
│   │       └── hal_events.rs        / hal-events.ts        # Hardware Event Payloads (Scanner, Printer, UPS)
│   │
│   ├── core-engine/                 # แกนธุรกิจ & ฐานข้อมูล SQLCipher 4.x (Pure Rust Core)
│   │   ├── migrations/
│   │   │   ├── 0001_initial_v3_1_schema.sql     # DDL ล็อกตาย 34 ตาราง + 4 Immutable Triggers
│   │   │   ├── 0001_initial_v3_1_schema.sha256  # SHA-256 Lock (ห้ามแก้ไขไฟล์ 0001!)
│   │   │   ├── 0002_construction_materials.sql  # 19 ตารางเสริมสำหรับโหมดวัสดุก่อสร้าง (CONSTRUCTION)
│   │   │   └── 0003_cloud_outbox_and_staff_scanner.sql # 4 ตารางเสริม Cloud Outbox + Staff Mobile Scanner
│   │   ├── tests/
│   │   │   └── phase2_repositories_invariants.rs # 9 Integration & Randomized Invariant Tests
│   │   └── src/
│   │       ├── lib.rs                           # CoreEngine Facade
│   │       ├── db/                              # pool.rs (SQLCipher WAL Split Pool), keyring.rs (Dual-KEK),
│   │       │                                    # platform_sealer.rs (Win32 DPAPI / Linux Seal), migrator.rs
│   │       ├── domains/                         # math_i128.rs, costing_mac.rs, bom_dag.rs, sales_shift.rs,
│   │       │                                    # construction_math.rs, backup.rs
│   │       ├── repositories/                    # 12 SQLCipher Domain Repositories + types.rs:
│   │       │   ├── catalog_modifiers.rs         ├── inventory_po_transfer.rs   ├── bom_kds.rs
│   │       │   ├── sales_shift.rs               ├── held_bills.rs              ├── qr_guest.rs
│   │       │   ├── reports.rs                   ├── security_settings.rs       ├── construction_catalog_customer.rs
│   │       │   ├── construction_docs_ar.rs      ├── cloud_outbox.rs            └── staff_scanner.rs
│   │       └── lib.rs                           # Pure-Rust Single-Stack Core (ไม่มี Legacy TS runtime แล้ว)
│   │
│   ├── hal-drivers/                 # ไดรเวอร์ฮาร์ดแวร์ Native Rust (ไร้ PowerShell) + TS UI Helpers
│   │   └── src/
│   │       ├── lib.rs
│   │       ├── scanner/mod.rs       # Scancode Decoder (กันคีย์ไทย/ลาวค้าง) + First-Char Rollback
│   │       ├── barcode/mod.rs       # EAN-13/EAN-8/Code128 Encoder + Scale EAN-13 Parser (20-29)
│   │       ├── printer/             # win32_spooler.rs (winspool.drv FFI), linux_raw.rs, tcp_9100.rs,
│   │       │                        # escpos_chunker.rs, headless_raster.rs, barcode_label.rs (TSPL2/ZPL/ESC-POS), spooler_queue.rs
│   │       ├── payment/mod.rs       # EMVCo PromptPay/LAOQR Dynamic QR + BOT/Lao Slip Anti-Replay Verifier
│   │       ├── ups/mod.rs           # UPS HID/OS Power-Loss Monitor & Low-Battery Write Lock
│   │       ├── storage/mod.rs       # Native Win32/Linux Removable USB Drive Discovery
│   │       └── simulators/mod.rs    # Virtual Hardware Bench (HIL)
│   │
│   ├── cluster-gateway/             # Local IPC Bridge & Opt-In Multi-Terminal LAN Cluster (Pure Rust)
│   │   ├── tests/phase3_cluster_invariants.rs
│   │   └── src/
│   │       ├── local_ipc_bridge.rs          # Zero-Port Local IPC + Split-Brain Epoch Fencing Guard
│   │       ├── lan_cluster_coordinator.rs   # Leader/Follower Coordination, Logical Tx Replication, Failover
│   │       ├── mtls_ca.rs                   # Real ECDSA P-256 X.509 CA + SAN Cert Generator (rcgen)
│   │       ├── mdns_discovery.rs            # `_rube-pos._tcp.local.` TXT Advertisement & Parser
│   │       ├── kds_sync.rs                  # Monotonic KDS `sequence_id` Gap Recovery
│   │       ├── tx_replicator.rs             # Epoch Fencing & Split-Brain Quarantine Logic
│   │       └── ipc_router.rs                # NetworkOperatingMode (StandaloneIpcOnly | MultiTerminalLanCluster)
│   │
│   ├── app-server/                  # Unified Pure-Rust App Server & Headless CLI Binary (`rube-app-server`)
│   │   ├── assets/                  # 16 Offline LAN Assets ที่ฝังเข้าไบนารีตอนคอมไพล์ (Guest JS/CSS, Staff JS, 13 WOFF2 Fonts)
│   │   ├── tests/phase4_app_server_e2e.rs # 8 Full-Stack E2E Tests (Onboarding, Nonce/RBAC, Checkout, WMS, Construction, QR, Staff TLS, Update)
│   │   └── src/
│   │       ├── lib.rs / state.rs / assets.rs / network_util.rs
│   │       ├── auth_rbac.rs         # HMAC-SHA256 Session/Override Tokens, PIN Lockout (5 fails -> 429), RBAC Sanitizers
│   │       ├── error_i18n.rs        # HTTP Status Extractor + 3-Language Error Localizer (`th`/`lo`/`en`)
│   │       ├── media_usb_reports.rs # Printer/Label Config + SSRF Guard, Magic-Byte Image Store, Resilient USB Backup, UI Formatters
│   │       ├── guest_qr_listener.rs # On-Demand `0.0.0.0:4174` Axum Listener + Captive Portal + Zero-Trust Isolation
│   │       ├── staff_scanner_listener.rs # On-Demand `0.0.0.0:4175` HTTPS TLS 1.3 (tokio-rustls + hyper-util) + 3-Tier Lookup
│   │       ├── cloud_sync.rs        # Opt-In Outbound-Only CloudSyncWorker + CloudEventPublisher
│   │       ├── auto_update.rs       # `obfstr!` Ed25519 Manifest Verifier + Anti-Downgrade + Constant-Time SHA-256
│   │       ├── bin/rube-pos-headless.rs # Standalone Headless Server Binary (~9.9 MB, ไม่มี WebView/Tauri)
│   │       ├── api_contracts/       # Typed Rust HTTP Response DTOs + Deterministic TS Codegen (`api-routes.generated.ts`)
│   │       └── routes/              # 10 Modular Axum Route Handlers (0 `serde_json::json!`, 100% Typed DTOs):
│   │           ├── mod.rs           ├── onboarding_bootstrap.rs  ├── printer_auth.rs      ├── pos_checkout.rs
│   │           ├── catalog_kds.rs   ├── warehouse_barcode.rs     ├── shift_reports_settings.rs
│   │           ├── qr_cloud_update.rs ├── staff_scanner.rs       └── construction.rs
│   │
│   └── ui-presentation/             # React 19 Desktop UI + Guest/Staff Offline Bundles (Static Build Only in v4.0)
│       ├── vite.config.mjs          # Vite 6 + Tailwind CSS v4 + `sourcemap: false` + Drop console/debugger
│       └── src/
│           ├── app/                 # React 19 Frontend (`App.tsx`, `styles.css`, `api/pos-transport.ts`, `i18n/`, `hooks/`, `utils/`, `components/`)
│           ├── guest-app/           # Vanilla TS Guest Mobile Menu SPA + CSS (`npm run build:guest` -> `packages/app-server/assets/`)
│           └── staff-app/           # Staff Mobile Barcode Scanner SPA (`npm run build:staff` -> `packages/app-server/assets/`)
│
├── src-tauri/                       # Unified Tauri v2 Single-Binary Desktop Shell (`rube-stock-pos-desktop`)
│   ├── Cargo.toml                   # อยู่ใน Root Cargo Workspace · ฝัง `rube-app-server` ตรง (ไม่เปิด `devtools`)
│   ├── tauri.conf.json              # Strict Offline CSP (`rubeipc://` / `http://rubeipc.localhost`)
│   ├── capabilities/default.json    # Minimum-Privilege Tauri v2 ACL
│   └── src/main.rs                  # Zero-Node, Zero-TCP `:4173`, `rubeipc://` Protocol, WebView2 Lockdown, Anti-Debug
│
├── apps/web-portal/                 # Public Portal + Owner Companion PWA (React + Vite -> Firebase Hosting)
├── firebase/                        # Firestore Rules (Fail-Closed), Indexes & Cloud Functions v2 (asia-southeast1)
├── scripts/                         # `build-desktop-installer.ts`, `verify-pr-gatekeeping.mjs` (6 Rules),
│                                    # `verify-binary-hardening.mjs`, `verify-schema-checksum.mjs`, `sign-release-manifest.ts`
└── tests/                           # Property Invariants, Golden JSON Parity, Frontend React 19 SSR/i18n, Client Printers/QR/NFC/A4 & Live Rust Black-Box E2E
```

---

## 4. กฎเหล็กทางคณิตศาสตร์และสมการบัญชี (Fixed-Point & Accounting Invariants)

ระบบการเงิน สต็อก ภาษี และการคำนวณวัสดุก่อสร้างทั้งหมดใช้ **Scaled Integer Arithmetic** เพื่อขจัด Floating-Point Drift (`0.1 + 0.2 !== 0.3`) และใช้ `i128` (Rust) / `BigInt` (TypeScript) สำหรับการคูณ-หารระหว่างทาง

### 4.1 หน่วยจัดเก็บมาตรฐาน (Storage Scale Factors)

| ชนิดข้อมูล | คอลัมน์ / Suffix | ตัวคูณ (Scale) | ตัวอย่างค่าจริง → ค่าที่เก็บใน DB |
|---|---|---|---|
| `MilliUnit` | `*_milli` | `× 1,000` ($10^3$) | `1.500 kg` → `1500` / `20.000 ตร.ม.` → `20000` |
| `Satang` | `*_satang` | `× 100` ($10^2$) | `65.00 ฿` → `6500` / `35,000 ₭` → `3500000` |
| `MicroBaht` | `*_micro_baht` | `× 1,000,000` ($10^6$) | ต้นทุน `0.0125 ฿/กรัม` → `12500` |
| `BasisPoints` | `*_basis_points` / `*_bps` | `× 10,000` ($10^4$) | `VAT 7.00%` → `700` / `เผื่อเสีย 10.00%` → `1000` |

- **สูตรการปัดเศษ (`round_div_i128` / `roundDivBigInt`):** ใช้ **Round-Half-Away-From-Zero** บนค่าสัมบูรณ์ เพื่อความสมมาตรทั้งบวกและลบ (`packages/core-engine/src/domains/math_i128.rs` และ `packages/shared-contracts/src/fixed-point.ts`)
- **Overflow Guard:** ตรวจสอบขอบเขต `i64` และ `Number.MAX_SAFE_INTEGER` ทุกครั้งก่อนส่งผ่าน JSON

### 4.2 สมการบัญชีและคณิตศาสตร์ธุรกิจที่ต้องเป็นจริงเสมอ (Invariants)

1. **Stock Conservation Invariant:** สำหรับทุก `(outlet_id, variant_id)` ยอดคงเหลือใน `inventory_levels.in_stock_milli` ต้องเท่ากับ `SUM(inventory_transactions.qty_delta_milli)` เสมอ (ตรวจสอบผ่าน `/api/warehouse/conservation-check` และแสดงบน Footer แอป)
2. **Moving Average Cost (MAC) & Negative Stock Guard:** เมื่อรับของเข้า (`PO_RECEIVE`, `TRANSFER_IN`, `PRODUCTION_BUILD`) ต้นทุนเฉลี่ยคำนวณแบบถ่วงน้ำหนักด้วย `MicroBaht` ผ่าน `i128`; หากสต็อกเดิม `<= 0` ระบบจะ **รีเซ็ต MAC** เป็นต้นทุนล็อตใหม่ทันทีเพื่อป้องกันตัวหารติดลบหรือผิดเพี้ยน
3. **Exact Landed Cost Apportionment:** ค่าขนส่ง/ภาษีนำเข้าท้ายใบ PO เฉลี่ยเข้าต้นทุนแต่ละรายการด้วย **Largest Remainder Method** (`allocate_landed_cost_exact`) ทำให้ผลรวมที่ปันส่วนเท่ากับยอดค่าใช้จ่ายจริงเป๊ะ 100% (`0` micro-baht lost)
4. **BOM DAG & Pre-Built Boundary:** สูตรวัตถุดิบ (`item_components`) ตรวจจับ Cycle ด้วย DFS ทุกครั้งที่เพิ่มขอบ; เมื่อตัดสต็อกจากการขายจะแตก DAG และ **หยุดแตกย่อย** ที่โหนด `use_production = 1` พร้อมปรับปริมาณตาม `ComponentRole` + Modifier
5. **Historical Cost Mirror Void & Blind Drop Shift:** การยกเลิกบิล (`VOID_RETURN`) คืนสต็อกด้วย **ต้นทุนย้อนหลัง ณ เวลาขาย** (ไม่ใช้ MAC ปัจจุบัน) และการปิดกะ (`pos_shifts`) ซ่อนยอดคาดหวังจาก `CASHIER` (`expectedCashSatang: null, expectedCashRedacted: true`) เพื่อบังคับนับเงินสดจริงแบบ Blind Drop
6. **Construction B2B Math Invariants (`domains/construction_math.rs`):**
   - **Multi-UOM Pack Conversion:** แปลงหน่วยขาย (`กล่อง`, `พาเลท`, `มัด`, `ตัน`) กลับเป็นหน่วยฐาน (`conversion_factor_milli`) แบบ `i128` ไม่เพี้ยนเศษ
   - **Area Estimator with Wastage Ceiling:** คำนวณจำนวนกล่อง/แผ่นจากพื้นที่เป้าหมาย + เปอร์เซ็นต์เผื่อเสีย (`waste_bps`) แล้วปัดขึ้นเต็มหน่วยเสมอ
   - **Floor Price & Margin Guard:** ป้องกันขายต่ำกว่าต้นทุน MAC หรือต่ำกว่าอัตรากำไรขั้นต่ำ (`min_margin_bps`) เว้นแต่ได้รับ Manager Override Token
   - **Prorated Sales Return Refund:** คำนวณยอดคืนเงินสินค้าตามสัดส่วนส่วนลดท้ายบิล เพื่อป้องกันการคืนเงินเกินยอดที่จ่ายจริง

---

## 5. สถาปัตยกรรมฐานข้อมูล SQLCipher 4.x และ 12 Domain Repositories

### 5.1 โมเดล SQLCipher 4.x Read/Write Split Pool (`packages/core-engine/src/db/pool.rs`)

`SqlCipherPool` ใช้ `rusqlite` ผูกกับ `vendor/libsqlite3-sys` (`bundled-sqlcipher`) เพื่อเข้ารหัสฐานข้อมูลทั้งไฟล์ในระดับหน้า (Page-Level AES-256-CBC + HMAC-SHA512 + PBKDF2-HMAC-SHA512):

- **Strict Ciphertext Enforcement:** ก่อนเปิดไฟล์ที่มีอยู่แล้ว ระบบตรวจสอบ 16 ไบต์แรก — หากพบ Header `SQLite format 3\0` (ไฟล์ไม่ได้เข้ารหัส) ระบบจะ **ปฏิเสธทันที** เพื่อบังคับใช้ฐานข้อมูลเข้ารหัส v4.0 เท่านั้น
- **Memory-Adaptive Profiles (`PoolMemoryProfile`):**
  - `UltraLowSpec2Gb` (หรือ `AutoDetect` บนเครื่อง RAM `<= 4 GB`): จำกัด Reader 2 เส้น, `cache_size = -8000` (~8 MB), `mmap_size = 0` เพื่อให้ RAM รวมของแอปต่ำกว่า 150 MB
  - `Standard4GbPlus`: Reader 4–8 เส้น, `cache_size = -32000`, `mmap_size = 67108864`
- **Writer Connection (1 เส้น):** ทำงานแบบ Serialized ผ่าน `Mutex<Connection>` ด้วย `BEGIN IMMEDIATE ... COMMIT` พร้อม `PRAGMA journal_mode = WAL`, `PRAGMA synchronous = NORMAL`, `PRAGMA foreign_keys = ON`, `PRAGMA busy_timeout = 5000`
- **Reader Pool (2–8 เส้น):** เปิดด้วย `PRAGMA query_only = ON` เพื่อรองรับการอ่านพร้อมกันสูง (หน้าขาย POS, รายงาน, Guest QR Menu, Staff Scanner) โดยไม่บล็อก Writer และไม่เสี่ยงต่อการเขียนหลุดเข้า Reader

### 5.2 โครงสร้างตารางฐานข้อมูลทั้งหมด (57 Encrypted Tables + 4 Immutable Triggers)

> **คำเตือนสำคัญสำหรับนักพัฒนา:** ไฟล์ `packages/core-engine/migrations/0001_initial_v3_1_schema.sql` ถูกล็อก Checksum ด้วย SHA-256 (`866a600d3e5eaf0351712c2e7d3085dc6abd68f39f800a1dc7d7ada1895b8d37`) ใน `0001_initial_v3_1_schema.sha256` **ห้ามแก้ไขไฟล์ `0001` โดยตรง** การเพิ่มข้อมูลรุ่นใหม่ให้เก็บใน `store_config` (ลงลายเซ็น `HMAC-SHA256` สำหรับค่าสำคัญ) หรือสร้างไฟล์ Migration ใหม่แบบ Additive (`0005_*.sql`) พร้อม `CREATE TABLE IF NOT EXISTS` และอัปเดต checksum ใน `verify-schema-checksum.mjs`

| กลุ่มตาราง | ไฟล์ Migration & รายชื่อตาราง | หน้าที่หลัก |
|---|---|---|
| **System & Security (4)** | `0001`: `store_config`, `security_keyring`, `security_audit_logs`, `schema_migrations` | คอนฟิกร้าน (HMAC), คีย์ระบบ, ประวัติความปลอดภัย, เวอร์ชันสกีมา |
| **Organization & Shift (5)** | `0001`: `outlets`, `pos_terminals`, `users`, `pos_shifts`, `cash_drawer_movements` | สาขา, เครื่อง POS, พนักงาน/Argon2id PIN/Role, กะขาย, เงินเข้า-ออกลิ้นชัก |
| **Catalog, BOM & Modifiers (7)** | `0001`: `categories`, `items`, `item_variants`, `item_components`, `modifier_groups`, `item_modifier_groups`, `modifiers` | หมวดหมู่, สินค้า/SKU, สูตร BOM DAG, ตัวเลือกเสริม |
| **Inventory & Ledger (2)** | `0001`: `inventory_levels`, `inventory_transactions` | สต็อกคงเหลือปัจจุบัน + สมุดบัญชีสต็อกแบบ Append-Only |
| **Procurement & WMS (10)** | `0001`: `suppliers`, `purchase_orders`, `purchase_order_items`, `purchase_order_landed_costs`, `transfer_orders`, `transfer_order_items`, `stock_adjustments`, `stock_adjustment_items`, `inventory_counts`, `inventory_count_items` | ซัพพลายเออร์, ใบสั่งซื้อ PO + Landed Cost, โอนสต็อกข้ามสาขา, ปรับสต็อก, ตรวจนับสต็อก |
| **Sales, Payments & KDS (6)** | `0001`: `sales_orders`, `sales_order_items`, `sales_order_item_modifiers`, `payment_transactions`, `kitchen_orders`, `kitchen_order_items` | บิลขาย, รายการสินค้า/ตัวเลือกในบิล, ชำระเงิน Split-Tender, ตั๋วครัว KDS |
| **Immutable Triggers (4)** | `0001`: `trg_prevent_inv_tx_update`, `trg_prevent_inv_tx_delete`, `trg_prevent_sec_audit_update`, `trg_prevent_sec_audit_mutation` | บล็อก `UPDATE`/`DELETE` บน `inventory_transactions` และ `security_audit_logs` ระดับ SQLite |
| **Construction Materials B2B (19)** | `0002`: `variant_construction_specs`, `variant_uom_packs`, `variant_price_tiers`, `customers`, `customer_projects`, `quotations`, `quotation_items`, `sales_order_construction_meta`, `sales_order_item_uom_meta`, `delivery_orders`, `delivery_order_items`, `ar_invoices`, `ar_payments`, `ar_payment_legs`, `ar_payment_allocations`, `ar_billing_statements`, `ar_billing_statement_items`, `sales_returns`, `sales_return_items` | สเปกวัสดุก่อสร้าง, หลายหน่วยนับ (UOM Packs), ราคา 3 ระดับ, ลูกค้า/โครงการ, ใบเสนอราคา (QT), ใบส่งของทยอยส่ง (DO), ลูกหนี้การค้า/ใบวางบิล/รับชำระ (AR/WHT/BL), ใบลดหนี้/รับคืนสินค้า (CN) |
| **Cloud & Staff Scanner (4)** | `0003`: `cloud_sync_config`, `cloud_sync_outbox`, `staff_scanner_kv`, `staff_master_catalog` | คอนฟิก Cloud + Token เข้ารหัส OS Sealer + คิว Outbox + จับคู่/ร่างสินค้า/พจนานุกรมบาร์โค้ดมือถือพนักงาน |

### 5.3 การแบ่ง 12 Rust Domain Repositories (`packages/core-engine/src/repositories/`)

`CoreEngine` เป็น Facade หลักที่เปิด method ครบทั้ง 12 โดเมนภายใต้ฐานข้อมูล SQLCipher เดียวกัน:

| ไฟล์ Repository (Rust) | ความรับผิดชอบ |
|---|---|
| `catalog_modifiers.rs` | CRUD หมวดหมู่, สินค้า/Variant (Hard Delete vs Safe Archive), ซัพพลายเออร์, Modifier Groups & Modifiers |
| `inventory_po_transfer.rs` | PO Preview & Receive (MAC + Landed Cost), ปรับสต็อก, Stocktake, โอนสต็อกข้ามสาขา, Ledger Conservation Check |
| `bom_kds.rs` | กราฟสูตร BOM DAG (กัน Cycle), พรีวิวต้นทุน BOM, ผลิตเตรียมขาย (`PRODUCTION_BUILD`), คิวครัว KDS และ Bump |
| `sales_shift.rs` | Checkout (Split-Tender, Multi-Currency FX, Construction Meta), ตัดสต็อก BOM, ยกเลิกบิล (`VOID_RETURN`), เปิด/ปิดกะ Blind Drop |
| `held_bills.rs` | พักบิล/บิลโต๊ะ, ล็อก Claim ด้วย Version/Token, ยกเลิกรายการในบิลพัก (พร้อม HMAC Tamper Guard) |
| `qr_guest.rs` | คอนฟิก QR/NFC, Brand Theme, Signed Table Sessions, รับ/ปฏิเสธออเดอร์ลูกค้า, เรียกพนักงาน |
| `reports.rs` | รายงาน 4 มิติ: Shift Z-Report, ภาษีขาย ABB/TaxRIS, มูลค่าคลัง (MAC), กำไรขั้นต้น & ต้นทุน COGS |
| `security_settings.rs` | First-Run Onboarding, พนักงาน & Argon2id PIN, โหมดธุรกิจ, ตั้งค่าร้าน/ภาษี/QR (HMAC), Audit Logs, 14-Shift Encrypted USB Backup |
| `construction_catalog_customer.rs` | สเปกวัสดุก่อสร้าง, UOM Packs, ราคา 3 ระดับ (Retail/Contractor/Wholesale), Bulk Price Update, ลูกค้า/โครงการ, คำนวณพื้นที่ |
| `construction_docs_ar.rs` | ใบเสนอราคา (QT), ทยอยส่งของ (DO), ลูกหนี้การค้า (AR Invoices, Payments + WHT, Reverse, Billing Statements, AR Aging), รับคืนสินค้า (CN) |
| `cloud_outbox.rs` | จัดการคอนฟิก Cloud Companion, ซีล `terminal_device_token` ด้วย OS Sealer, คิว Outbox พร้อม Idempotency Key & Pruning |
| `staff_scanner.rs` | จัดการอุปกรณ์มือถือพนักงานที่จับคู่, พจนานุกรมบาร์โค้ดออฟไลน์ (CSV Import), ค้นหา 3 ระดับ, บันทึก/อนุมัติ/ปฏิเสธ Draft + รูปถ่าย |

---

## 6. Pure-Rust Application Server (`rube-app-server`), In-Memory IPC และ On-Demand LAN Servers

Crate ใหม่ `packages/app-server` (`rube-app-server`) รวมตรรกะเซิร์ฟเวอร์ทั้งหมดไว้ที่ศูนย์กลางเดียว ใช้ร่วมกันทั้งใน **Tauri Desktop (In-Memory ไร้พอร์ต TCP)** และ **Headless Server Binary (`rube-pos-headless`)**

### 6.1 การไหลของคำขอ (Request Lifecycle)

```text
[Desktop Mode — Zero TCP Port]
React UI (pos-transport.ts)
  ──▶ fetch("http://rubeipc.localhost/api/...") + X-Rube-Ipc-Nonce + Authorization: Bearer <HMAC>
  ──▶ src-tauri register_asynchronous_uri_scheme_protocol("rubeipc")
  ──▶ tower::ServiceExt::oneshot(axum::Router)  [In-Memory 100%, ไม่เปิดพอร์ต :4173]

[Headless / Vite Dev Mode]
HTTP Client / Vite Proxy (:5173 -> 127.0.0.1:4173)
  ──▶ rube-pos-headless (axum::serve)

[Shared Axum Pipeline in rube-app-server]
  ──▶ Security Middleware (Host DNS-Rebinding Guard · CORS/Origin/Sec-Fetch-Site ·
                           Constant-Time X-Rube-Ipc-Nonce · UPS HTTP 423 Write Lock · 5 MB Body Limit)
  ──▶ Route Module (1 ใน 9 ไฟล์ใต้ packages/app-server/src/routes/)
  ──▶ Session Auth & RBAC Guard + BUG-07 Override Semantics + 3-Locale Error i18n
  ──▶ LocalIpcBridge (rube-cluster-gateway) ──▶ CoreEngine (SQLCipher WAL)
  ──▶ [Non-Blocking] CloudEventPublisher ──▶ cloud_sync_outbox (เฉพาะเมื่อเปิด Cloud)
```

### 6.2 แผนที่ 9 โมดูล Route ของ `rube-app-server` (ครอบคลุม 112/112 UI Routes · 179 Endpoints)

| ไฟล์ใน `packages/app-server/src/routes/` | กลุ่ม Endpoint หลัก |
|---|---|
| `onboarding_bootstrap.rs` | `/api/health`, `/api/onboarding/status\|complete\|preview-wizard`, `/api/bootstrap`, `/api/cluster/status\|open-pin` |
| `printer_auth.rs` | `/api/auth/me\|pin-login\|logout`, `/api/printer/config\|windows-list\|print-raw\|test-print\|kick-drawer`, `/api/hal/kick-drawer\|print-canvas-raster\|printer-state` |
| `pos_checkout.rs` | `/api/pos/checkout`, `/api/pos/void`, `/api/pos/reprint`, `/api/pos/orders`, `/api/pos/held-bills*`, `/api/pos/promptpay-qr`, `/api/pos/validate-laoqr-template`, `/api/pos/verify-slip-step1`, `/api/hal/simulate-scan` |
| `catalog_kds.rs` | `/api/catalog/variant*`, `/api/catalog/category`, `/api/catalog/supplier`, `/api/catalog/modifier*`, `/api/catalog/image/*`, `/api/warehouse/bom-*\|build-prep`, `/api/kds/tickets\|bump` |
| `warehouse_barcode.rs` | `/api/warehouse/po-preview\|receive-po\|po-history`, `/api/warehouse/outlet*`, `/api/warehouse/transfer-*\|transfers`, `/api/warehouse/stocktake\|adjust-stock\|ledger\|conservation-check`, `/api/warehouse/barcode-label-config\|print-barcode-labels`, `/api/warehouse/barcode-labels/generate-ean13` |
| `shift_reports_settings.rs` | `/api/shift/open\|active\|history\|cash-movement*\|close-and-reopen\|simulate-yank-usb`, `/api/reports*`, `/api/security/audit-logs`, `/api/profile/switch`, `/api/settings/store\|fiscal\|locale\|staff`, `/api/auth/users`, `/api/usb-backup/*`, `/api/hal/ups-state` |
| `qr_cloud_update.rs` | `/api/qr-ordering/*` (Config, NFC Tags, Brand Image/Preview, Table Sessions, Orders, Service Calls), `/api/settings/cloud-companion*`, `/api/settings/auto-update/check\|apply` |
| `staff_scanner.rs` | `/api/staff-scanner/state\|config\|rotate-pairing`, `/api/staff-scanner/devices/revoke`, `/api/staff-scanner/master-catalog/import\|clear`, `/api/staff-scanner/drafts/*` (Approve, Approve-All, Reject, Delete, Signed Draft Image) |
| `construction.rs` | `/api/construction/bootstrap`, `/specs`, `/uom-packs`, `/price-tiers`, `/bulk-price-update`, `/customers*`, `/projects`, `/estimate-area`, `/serial-tint-search`, `/pending-pickups`, `/quotations*`, `/deliveries*`, `/ar/invoices\|payments*\|statements\|aging`, `/returns*` |

- **Session Auth, RBAC & BUG-07 Regression Guard (`auth_rbac.rs`):** ออก Token ลงนาม `HMAC-SHA256` แยกวัตถุประสงค์ระหว่าง `SESSION` (16 ชม.) และ `OVERRIDE` (3 นาที), ล็อก PIN 30 วินาทีหลังกรอกผิด 5 ครั้ง (`HTTP 429`), ปิดบังยอดเงินสด/MAC/COGS สำหรับ `CASHIER`, และคืน `HTTP 403` เสมอเมื่อ Override Token ผิดพลาด (ไม่คืน `401` เพื่อไม่ให้แคชเชียร์ถูกเตะออกจากระบบ)

### 6.3 On-Demand Zero-Trust LAN Servers (ปิดเป็นค่าเริ่มต้น 100%)

ทั้งสองเซิร์ฟเวอร์ควบคุมด้วย `tokio_util::sync::CancellationToken` เปิดพอร์ตเฉพาะเมื่อผู้ใช้กดเปิดสวิตช์และปิด Socket ทันทีเมื่อกดปิด:

1. **Guest QR Ordering Server (`guest_qr_listener.rs` · `0.0.0.0:4174`):**
   - **Hard Isolation:** บล็อกเส้นทาง POS/Admin (`/api/bootstrap`, `/api/pos/*`, `/api/settings/*`, ฯลฯ) ด้วย **HTTP 403**
   - **Embedded Offline Assets:** ฝัง `guest-menu-client.js`, `guest-menu-styles.css`, และฟอนต์ WOFF2 ออฟไลน์ 13 ไฟล์ไว้ในไบนารี (`include_str!`/`include_bytes!` ใน `assets.rs`) พร้อม Captive Portal Probes และ Sliding-Window Rate Limiter
   - **Server-Side Pricing:** คำนวณราคาจาก SQLCipher ฝั่งเซิร์ฟเวอร์ทุกบิล ไม่เชื่อราคาจากมือถือลูกค้า
2. **Staff Mobile Barcode Scanner Server (`staff_scanner_listener.rs` · `0.0.0.0:4175`):**
   - **Native HTTPS TLS 1.3:** สร้างใบรับรอง ECDSA P-256 SAN อัตโนมัติด้วย `rcgen` และให้บริการผ่าน `tokio-rustls` + `hyper-util` (รองรับกล้องเว็บมือถือ `getUserMedia` บน LAN โดยไม่ต้องพึ่งอินเทอร์เน็ต)
   - **Zero-Trust Isolation + Device Cookie Auth:** บล็อก `/api/*` ด้วย **HTTP 403**; มือถือพนักงานต้องจับคู่ด้วย Pairing Code แล้วส่งคำขอผ่าน `/staff-api/*` (Lookup 3 ระดับ: Local Store → Offline Master CSV → Optional OpenFoodFacts, ส่ง Draft + รูปสินค้าตรวจ Magic Bytes เพื่อรอแอดมินอนุมัติบนหน้าจอ POS)

---

## 7. สถาปัตยกรรม Frontend UI, i18n และระบบดีไซน์

### 7.1 Tech Stack & Hardened Production Bundle (`packages/ui-presentation`)

- **Framework:** React 19 + TypeScript 5.8 + Vite 6 + Tailwind CSS v4 (`@tailwindcss/vite`)
- **Production Hardening (`vite.config.mjs`):**
  - บังคับ `build.sourcemap: false` (0 ไฟล์ `.map` ในแพ็กเกจ — ตรวจล็อกโดย Rule 5 และ `verify:hardening`)
  - ตัด `console.*`, `debugger`, และ Legal Comments อัตโนมัติด้วย `esbuild` ในโหมด `build`
  - แยก Vendor Chunk (`vendor-react`, `vendor-icons`, `vendor-qrcode`, `vendor-zxing` โหลดแบบ Lazy) และ Lazy-Load Workspaces รองเพื่อลด Cold-Boot Time
- **Transport (`src/app/api/pos-transport.ts`):**
  - อ่าน `window.__RUBE_API_BASE__` (`http://rubeipc.localhost` บน Windows / `rubeipc://localhost` บน Linux/macOS) และแนบ `X-Rube-Ipc-Nonce` จาก `window.__RUBE_IPC_NONCE__` อัตโนมัติทุกคำขอ รวมถึง `resolveBackendAssetUrl()` สำหรับ `<img>` และฟอนต์
  - ยังคงรองรับ `npm run dev:ui` (Vite `:5173` Proxy ไป `rube-pos-headless` `:4173`) ตอนพัฒนา UI เหมือนเดิม

### 7.2 โครงสร้างหน้าจอและ Workspace หลัก (`src/app/components/`)

| โมดูล | คอมโพเนนต์สำคัญ | รายละเอียด |
|---|---|---|
| **App Shell** | `App.tsx`, `AppSidebar.tsx`, `PinLockModal.tsx`, `VoidOrderAuthModal.tsx` | Collapsible Icon Rail, Dynamic Title Sync, Global Barcode Hook, Toast & Conservation Footer |
| **POS Register** | `PosRegisterWorkspace.tsx`, `pos/*`, `ConstructionPosPanel.tsx` | การ์ดสินค้าสไตล์ Floating Cutout + Smart Dual-Framing, Split-Tender + Multi-Currency FX, รองรับเลือก UOM Pack & ระดับราคาวัสดุก่อสร้าง |
| **Warehouse & WMS** | `WarehouseWorkspace.tsx`, `warehouse/*`, `ConstructionWarehousePanel.tsx`, `BarcodeLabelPrintWorkspace.tsx`, `BomStudioWorkspace.tsx` | จัดการสินค้า/หมวดหมู่/Modifiers/PO/Prep/Stocktake/Transfer, คิวอนุมัติ Draft จากมือถือพนักงาน, สูตร BOM DAG, พิมพ์ฉลากบาร์โค้ด |
| **Construction B2B** | `ConstructionDocsWorkspace.tsx`, `ConstructionArWorkspace.tsx` | ใบเสนอราคา (QT), ทยอยส่งของ (DO), ลูกหนี้การค้า/ใบวางบิล/รับชำระ/หัก ณ ที่จ่าย/Aging, ใบลดหนี้/รับคืนสินค้า (CN) |
| **KDS & QR Ordering** | `KdsWorkspace.tsx`, `QrOrderingInboxPanel.tsx`, `QrOrderingSettingsCard.tsx`, `GuestBrandStudioPanel.tsx` | จอครัว KDS, รับออเดอร์ลูกค้าจากโต๊ะ + เรียกพนักงาน, ปรับแต่งแบรนด์เมนูมือถือ + NFC Tag Packages |
| **Onboarding & Settings** | `FirstRunWizardModal.tsx`, `ShiftAndReportsWorkspace.tsx`, `SystemSettingsWorkspace.tsx`, `CloudCompanionSettingsCard.tsx`, `HilSimulatorDrawer.tsx` | Wizard ตั้งค่าร้านครั้งแรก (ดาวน์โหลด Recovery Kit `.json`), รายงาน 4 มิติ, ตั้งค่าร้าน/ภาษี/เครื่องพิมพ์/USB Backup/Cloud/Auto-Update |

### 7.3 ระบบหลายภาษาออฟไลน์ (`th` | `lo` | `en`) & Offline Mobile Bundles

- พจนานุกรมหลักอยู่ใน `packages/ui-presentation/src/app/i18n/translations.ts` ควบคู่กับ `packages/app-server/src/error_i18n.rs` (แปล Error ฝั่ง Rust ครบ 3 ภาษา)
- `guest-app/` และ `staff-app/` คอมไพล์ด้วย `npm run build:guest` และ `npm run build:staff` แล้วฝังลงใน `packages/app-server/assets/` (รวมฟอนต์ `Noto Sans Lao` / `Noto Sans Thai` / Editorial Fonts ออฟไลน์ทั้งหมด)

---

## 8. Native Rust HAL Drivers และ Local LAN Cluster

### 8.1 Native Rust HAL (`packages/hal-drivers`) — ไร้ PowerShell 100%

- **Thermal Printer & Cash Drawer (`printer/`):**
  - ฝั่ง Desktop UI วาดใบเสร็จ `203-DPI` 1-Bit Monochrome บน HTML5 `<canvas>` + `Intl.Segmenter` (`utils/thai-canvas-rasterizer.ts`) เพื่อให้สระลอยไทยและอักษรลาวคมชัด 100% แล้วส่งผ่าน `/api/hal/print-canvas-raster` เข้าตัวหั่นแถบ `GS v 0` (`escpos_chunker.rs`) และคิวพักงานพิมพ์ (`spooler_queue.rs`) พร้อม Fallback Rasterizer แบบ Pure Rust (`headless_raster.rs`) สำหรับโหมด Headless
  - ส่งออกฮาร์ดแวร์ตรงผ่าน **Win32 `winspool.drv` FFI** (`win32_spooler.rs` — ใช้เวลา `< 5 ms`, ไม่มี `powershell.exe`), **Linux Raw USB** (`linux_raw.rs` `/dev/usb/lp*`), หรือ **LAN TCP `:9100`** (`tcp_9100.rs` พร้อม SSRF Guard) และสั่งเปิดลิ้นชัก `ESC p`
  - โหมด `PrinterHardwareMode`: `SIMULATED_MEMORY`, `WINDOWS_RAW_USB`, `LAN_TCP_9100`, `BROWSER_PRINT_DIALOG`
- **Barcode Label Printers (`printer/barcode_label.rs` & `barcode/mod.rs`):** สร้างบาร์โค้ด EAN-13 (Internal Prefix `885999` สำหรับไทย), EAN-8, Code128, Scale EAN-13 (Prefix `20–29`), และส่งออกคำสั่ง **TSPL2** (`b ^ 0xff`), **ZPL II**, **ESC/POS Receipt Label**, หรือ A4/Dialog
- **Scanner (`scanner/mod.rs`):** ถอดรหัส Physical Keycode กันคีย์บอร์ดไทย/ลาวค้าง + First-Char Rollback
- **Payment QR & Slip Anti-Fraud (`payment/mod.rs`):** สร้าง EMVCo PromptPay / Dynamic LAOQR ออฟไลน์ + ตรวจ BOT Slip Mini-QR / Lao Transfer Slip แบบ 2 ขั้นตอนพร้อมตรวจสลิปซ้ำทั้งใน RAM และ SQLCipher DB
- **UPS Power Guard (`ups/mod.rs`):** ตรวจไฟดับและแบตเตอรี่ต่ำ → ทำ `PRAGMA wal_checkpoint(TRUNCATE)` และเปิด **Low-Battery Read-Only Write Lock (`HTTP 423 Locked`)** ทันที
- **Native USB Drive Discovery (`storage/mod.rs`):** ค้นหาแฟลชไดรฟ์ USB ถอดได้ผ่าน Win32 API / Linux `/sys/block` + `/proc/mounts` โดยไม่เรียก Shell/PowerShell

### 8.2 Local LAN Cluster (`packages/cluster-gateway`)

- โหมดเริ่มต้นคือ `STANDALONE_IPC_ONLY` (0 พอร์ต LAN); เปิด `MULTI_TERMINAL_LAN_CLUSTER` เฉพาะเมื่อจับคู่เครื่องลูก (Secondary POS / Kitchen KDS)
- ค้นหาเครื่องแม่ผ่าน **mDNS (`_rube-pos._tcp.local.`)** (`mdns_discovery.rs`)
- จับคู่ด้วย **6-Digit One-Time CSPRNG PIN** และออกใบรับรอง mTLS **ECDSA P-256 X.509** จริงจาก CA ภายในร้าน (`mtls_ca.rs` ด้วย `rcgen`)
- ซิงค์ตั๋วครัวด้วย `sequence_id` (`kds_sync.rs`) และป้องกัน Split-Brain ด้วย `cluster_epoch` + `READ_ONLY_QUARANTINE` (`HTTP 423`) ผ่าน `LocalIpcBridge` และ `LanClusterCoordinator`

---

## 9. สถาปัตยกรรมความปลอดภัยและการป้องกัน IP (Defense-in-Depth & IP Hardening)

| ชั้นป้องกัน | กลไกที่ใช้งานจริงใน v4.0 | ไฟล์อ้างอิง |
|---|---|---|
| **1. SQLCipher 4.x Full-DB Encryption** | เข้ารหัสฐานข้อมูลทั้งไฟล์ด้วย AES-256-CBC + HMAC-SHA512 + PBKDF2-HMAC-SHA512 ปฏิเสธไฟล์ Plaintext `SQLite format 3\0` และล้างคีย์ใน RAM ด้วย `Zeroizing<String>` | `packages/core-engine/src/db/pool.rs`, `vendor/libsqlite3-sys/` |
| **2. Dual-KEK External Keystore** | แยก `keystore.manifest.json` นอก DB ห่อ 256-bit DEK ไว้ 2 ช่องด้วย AES-256-GCM: (1) **OS Platform Slot** (Win32 DPAPI `CryptProtectData` / Linux Machine Seal) สำหรับเปิดเครื่องอัตโนมัติ และ (2) **Recovery Slot (`Argon2id`)** สำหรับกู้คืนข้ามเครื่องผ่าน Recovery Kit `.json` เขียนไฟล์แบบ Atomic | `packages/core-engine/src/db/keyring.rs`, `platform_sealer.rs` |
| **3. Zero-TCP IPC + Per-Boot 256-bit Nonce** | ตัดพอร์ต TCP `:4173` ออกจาก Desktop Shell สื่อสารผ่าน `rubeipc://` ในหน่วยความจำ และตรวจ Header `X-Rube-Ipc-Nonce` (สุ่มใหม่ทุกครั้งที่เปิดโปรแกรม) แบบ Constant-Time (`subtle::ConstantTimeEq`) | `src-tauri/src/main.rs`, `packages/app-server/src/routes/mod.rs` |
| **4. Binary & WebView2 IP Hardening** | Release Build ใช้ `opt-level="s"`, `lto="fat"`, `codegen-units=1`, `panic="abort"`, `strip="symbols"`, ซ่อนสตริงสำคัญด้วย `obfstr!`, ตัด Tauri `devtools`, ปิด WebView2 DevTools/Context Menu/Status Bar/F12/Ctrl+U, ตรวจ `IsDebuggerPresent` / `CheckRemoteDebuggerPresent`, และ Vite `sourcemap: false` (ตรวจอัตโนมัติใน `verify:hardening` + PR Rule 5) | `Cargo.toml`, `src-tauri/src/main.rs`, `vite.config.mjs`, `scripts/verify-binary-hardening.mjs` |
| **5. Config & Held-Bill Integrity** | ลงลายเซ็น `HMAC-SHA256` บนค่าสำคัญใน `store_config` และ `held_bills` แจ้งเตือนทันทีหากถูกแก้ไขโดยตรง | `packages/core-engine/src/repositories/security_settings.rs`, `held_bills.rs` |
| **6. Immutable Database Audit** | SQLite Triggers 4 ตัวบล็อก `UPDATE`/`DELETE` บน `inventory_transactions` และ `security_audit_logs` | `0001_initial_v3_1_schema.sql` |
| **7. 14-Shift Encrypted USB Backup** | สำรองฐานข้อมูล SQLCipher อัตโนมัติทุกครั้งที่ปิดกะ (เก็บหมุนเวียน 14 กะ, Atomic `.part` + `fsync` + `rename`, รองรับ USB ภายนอก + Local Mirror) | `packages/app-server/src/media_usb_reports.rs`, `security_settings.rs` |
| **8. API Session, RBAC & PIN Lockout** | Token ลงนาม `HMAC-SHA256` (`SESSION` / `OVERRIDE`), ตรวจสิทธิ์ Role ทุก Endpoint, ซ่อน Blind Drop/MAC/COGS จาก Cashier, ล็อก PIN 30 วินาทีเมื่อผิด 5 ครั้ง (`HTTP 429`), BUG-07 (`HTTP 403`) | `packages/app-server/src/auth_rbac.rs`, `routes/printer_auth.rs` |

---

## 10. Cloud Companion PWA และ Ed25519 Auto-Update

### 10.1 Opt-In One-Way Cloud Companion (`apps/web-portal` + `firebase/` + `packages/app-server/src/cloud_sync.rs`)

```mermaid
sequenceDiagram
    participant POS as POS Terminal (SQLCipher DB)
    participant Worker as Rust CloudSyncWorker (Opt-In)
    participant Fn as Firebase Functions v2 (asia-southeast1)
    participant DB as Cloud Firestore (Fail-Closed Rules)
    participant Owner as Owner Companion PWA (Mobile)

    Note over POS,Owner: 1. การจับคู่ 6-Digit QR (อายุ 5 นาที · pollSecret เก็บเฉพาะใน RAM)
    POS->>Fn: POST createPairingSession (reqwest + rustls/ring)
    Fn-->>POS: code6 + pollSecret + QR URL
    Owner->>Fn: POST claimPairingSession (Firebase Auth ID Token)
    POS->>Fn: POST pollPairingSession (pollSecret)
    Fn-->>POS: terminalDeviceToken (ซีลด้วย Win32 DPAPI / Linux Seal)

    Note over POS,Owner: 2. การซิงก์ยอดและแจ้งเตือนทางเดียว (Read-Only Cloud)
    POS->>POS: Event (Sale / Void / Shift Close / Low Stock / UPS) -> cloud_sync_outbox
    Worker->>Fn: POST ingestPosOutboxBatch (Bearer terminalDeviceToken + Idempotency Key)
    Fn->>DB: เขียน dailySummaries & events (Admin SDK Only)
    Fn-->>Owner: ส่งแจ้งเตือน FCM Web Push (เลือกเปิด-ปิดตามเหตุการณ์ได้)
    Owner->>DB: อ่านยอดขายสดแบบ Read-Only (ตรวจ ownerUid == request.auth.uid)
```

- **Firebase Functions v2 (`firebase/functions/src/index.ts`):** 5 HTTPS Endpoints ใน `asia-southeast1` (`createPairingSession`, `claimPairingSession`, `pollPairingSession`, `ingestPosOutboxBatch`, `revokeTerminal`)
- **Firestore Security Rules (`firebase/firestore.rules`):** Fail-Closed Multi-Tenant — Client อ่านได้เฉพาะ `stores/{storeId}` ของตนเท่านั้น ห้ามเขียนจาก Client โดยตรง และบล็อก `terminalSecrets`, `pairingSessions`, `rateLimits` 100%

### 10.2 Zero-Trust Signed Auto-Update (`packages/app-server/src/auto_update.rs`)

1. ปิดเป็นค่าเริ่มต้น (`autoUpdateEnabled = false`)
2. ดาวน์โหลด `latest.json` เฉพาะ HTTPS จากโดเมนใน Allowlist โดยปิด HTTP Redirect (`redirect::Policy::none()`)
3. ตรวจลายเซ็น **Offline Ed25519 (`ed25519-dalek`)** ด้วย Public Key ที่ซ่อนด้วย `obfstr!` (Private Key อยู่เครื่องผู้พัฒนาผ่าน `npm run release:keygen` / `npm run release:sign`)
4. **Anti-Downgrade:** ตรวจ SemVer ปฏิเสธเวอร์ชันที่ต่ำกว่าหรือเท่ากับปัจจุบัน
5. บังคับยืนยัน **Owner PIN** + ตะกร้า POS ต้องว่าง + ไม่อยู่ในสถานะ UPS Low-Battery
6. สำรองฐานข้อมูล SQLCipher ลง `usb-backups/` ก่อนอัปเดต
7. ตรวจ **SHA-256** แบบ Constant-Time (`subtle::ConstantTimeEq`) ก่อน Staging เพื่อสั่งอัปเดต

---

## 11. Single-Binary Desktop Shell (Tauri v2), ตัวติดตั้ง Windows WPF และ Build Pipeline

### 11.1 Unified Single-Binary Tauri v2 Desktop Shell (`src-tauri/src/main.rs`)

- **Zero Node.js / Zero Child Process:** ฝัง `rube-app-server`, `rube-core-engine` (SQLCipher 4.x), `rube-hal-drivers`, `rube-cluster-gateway`, และ React 19 Dist ไว้ในไฟล์เดียว (`RubeStockPOS-DesktopShell.exe` ขนาด **~12.26 MB**)
- **Zero Localhost TCP `:4173`:** ลงทะเบียน `register_asynchronous_uri_scheme_protocol("rubeipc", ...)` ยิงคำขอจาก WebView2 ตรงเข้า `axum::Router` ในหน่วยความจำ พร้อม 256-bit `X-Rube-Ipc-Nonce`
- **Low-Spec Runtime Tuning:** จำกัด Tokio Worker Threads `2..=4` และ Thread Stack `1 MB` พร้อม `PoolMemoryProfile::AutoDetect` เก็บฐานข้อมูลเข้ารหัสที่ `%LOCALAPPDATA%\RubeStockPOS\data\rube_pos_v4.db` (Windows) หรือ `$XDG_DATA_HOME/rube-stock-pos/data/rube_pos_v4.db` (Linux)
- **Zero-Port Single-Instance Lock:** ใช้ Win32 Named Mutex (`Local\RubeStockPosDesktopSingleInstance_v4_0` ซ่อนด้วย `obfstr!`) และปลุกหน้าต่างเดิมด้วย `FindWindowW` + `ShowWindow` + `SetForegroundWindow` (ไม่เปิดพอร์ต TCP แม้แต่พอร์ตเดียว)
- **Graceful Shutdown & `--check-only`:** เมื่อปิดหน้าต่างจะหยุด LAN Listeners และทำ `PRAGMA wal_checkpoint(TRUNCATE)` ทันที รองรับ `--kiosk`, `--clean-start`, `--demo`, `--low-spec`, และ `--check-only` (รัน Self-Test ยืนยันการเข้ารหัส SQLCipher 4.x + Dual-KEK)

### 11.2 ตัวติดตั้ง Windows Native WPF & 5-Stage Pipeline (`scripts/build-desktop-installer.ts`)

เมื่อรัน `npm run build:installer` ระบบสร้างแพ็กเกจขนาดเล็กพิเศษ (**~6.62 MB**, ลดลง 86% จาก v3.3.1 ที่ 47.1 MB) ใน 5 ขั้นตอน:

1. **`[1/5] Build Hardened UI`:** รัน `npm run build:ui` (คอมไพล์ Guest/Staff Offline Bundles + React 19 Production Bundle โดยไม่มี `.map` และลบ `console`/`debugger`)
2. **`[2/5] Compile Unified Tauri v2 Single Binary`:** สร้างไอคอน `icon.ico`, คอมไพล์ `cargo build --release -p rube-stock-pos-desktop --features custom-protocol` (Fat-LTO + Strip) → `dist-installer/RubeStockPOS-DesktopShell.exe` (~12.26 MB) และรัน `--check-only`
3. **`[3/5] Stage Zero-Source Payload + Compile WPF Uninstaller`:** วางเฉพาะ `RubeStockPOS-DesktopShell.exe`, `WebView2Loader.dll` (ถ้ามี), `icon.ico`, และ `Uninstall.exe` — **ไม่มี `node.exe`, `.ts`, `.js`, `.sql`, `.map`, หรือ `.pdb` แม้แต่ไฟล์เดียว**
4. **`[4/5] Compile Standalone WPF Setup Installer`:** บีบอัด Payload ฝังเป็น Resource (`RubePayload.zip`) และคอมไพล์ `RubeStockPOS_4.0.0_x64_Setup.exe` (**~6.62 MB**, UI 3 ภาษา `ไทย | ລາວ | EN` พร้อมโหมด `--silent` / `/S`)
5. **`[5/5] Air-Gapped MSI + EV Manifest`:** สร้าง `RubeStockPOS_4.0.0_x64_AirGapped.msi`, `RubeStockPOS_4.0.0_x64_AirGapped.manifest.json` (ผูก Schema SHA-256), และ `INSTALL_GUIDE_TH.txt` ใน `dist-installer/`

---

## 12. คู่มือเริ่มต้นสำหรับนักพัฒนาใหม่ (Onboarding, Testing & PR Rules)

### 12.1 เครื่องมือที่ต้องติดตั้ง (Prerequisites)

- **Rust Toolchain (`cargo`, `rustc` 1.80+ MSVC บน Windows หรือ GNU บน Linux)** — สำหรับพัฒนา/ทดสอบทุก Crate และคอมไพล์ไบนารีหลัก
- **Node.js `>= 22.6.0`** — สำหรับ Build Vite React 19 UI, สคริปต์ตรวจสอบ Gatekeeping/Hardening, ชุดทดสอบ Frontend/Contract/Black-Box E2E และตัวติดตั้ง Windows
- **Windows 10/11 + .NET Framework 4.x (`csc.exe`)** — ติดตั้งมากับ Windows อยู่แล้ว ใช้คอมไพล์ตัวติดตั้ง WPF ใน `npm run build:installer`
- **Firebase CLI** — เฉพาะกรณีพัฒนา/Deploy `firebase/functions` หรือ `apps/web-portal`

### 12.2 คำสั่งที่ใช้งานบ่อย (Essential Commands)

| คำสั่ง | หน้าที่ |
|---|---|
| `npm install` | ติดตั้ง Frontend / Tooling Dependencies ทั้ง Monorepo |
| `npm run tauri:dev` | รันแอป Desktop Rust + SQLCipher + WebView2 แบบเต็มรูปแบบ (In-Memory `rubeipc://`) |
| `npm run start:headless` | รันเซิร์ฟเวอร์ Pure-Rust Headless (`rube-pos-headless`) ที่ `127.0.0.1:4173` (ใช้คู่กับ `npm run dev:ui` หรือรันบน Linux Server) |
| `npm run dev:ui` | เปิด Vite HMR Dev Server (`:5173`) พร้อม Proxy `/api` ไปที่ `rube-pos-headless` (`:4173`) |
| `npm run build:ui` | คอมไพล์ Guest Bundle + Staff Bundle + ซิงก์เข้า `packages/app-server/assets/` อัตโนมัติ + React 19 Production Bundle (`sourcemap: false`) |
| `npm run typecheck:ui` | ตรวจชนิดข้อมูล TypeScript ของ UI หลัก (`packages/ui-presentation/tsconfig.json`) |
| `npm run sync:contracts` | รัน Rust Codegen เพื่อซิงก์ `packages/shared-contracts/src/api-routes.generated.ts` (`PosApiEndpointMap`) ให้ตรงกับ Rust `api_contracts/` |
| `npm run test:rust` | รันชุดทดสอบ Pure-Rust ทั้ง Workspace (`cargo test --workspace` ครบทั้ง 6 Crates รวม WAL Soak & Cross-Profile HTTP, 0 warnings) |
| `npm run test:rust:blackbox` | รัน Black-Box HTTP E2E กับไบนารี `rube-pos-headless` จริง (TH Hybrid + LA/LAK Construction B2B) |
| `npm run build:desktop` | Build UI + คอมไพล์ Release Single Binary `target/release/rube-stock-pos-desktop.exe` |
| `npm run build:headless` | คอมไพล์ Release Headless Binary `target/release/rube-pos-headless.exe` (~9.9 MB) |
| `npm run build:installer` | สร้างตัวติดตั้ง Windows ครบชุด (`Setup.exe` ~7 MB ใช้ Win32 COM `IShellLinkW`, `AirGapped.msi`, `DesktopShell.exe`) ใน `dist-installer/` |
| `npm run verify:pr-gatekeeping` | **บังคับรันก่อน PR:** ตรวจครบทั้ง 6 กฎ (0 Float/parseFloat, Rust↔TS + Generated Route Map, 4 Migration SHA-256 Locks, SQLCipher, Single-Binary IP Hardening + Embedded Assets, 0 `serde_json::json!` ใน Routes & 0 Legacy TS Backend) |
| `npm run verify:schema` | ตรวจ SHA-256 + จำนวนตาราง/Immutable Triggers ครบทั้ง 4 Migrations (`0001` 34 ตาราง + 4 Triggers, `0002` 19 ตาราง + 10 Triggers, `0003` 4 ตาราง, `0004` 2 ตาราง + 2 Triggers) |
| `npm run verify:hardening` | ตรวจ Production UI (0 `.map`), สแกนไบนารี Release (0 plaintext `obfstr!` secrets), รัน `--check-only` SQLCipher test, และตรวจ `dist-installer/` (0 `.ts`/`.js`/`.sql`/`.pdb`/`node.exe`) |
| `npm test` | รันชุดทดสอบ Fast Node.js (Property Invariants, Golden JSON Parity, Phase 0 Assembly, React 19 SSR/Zero-Thai AST i18n, Client Printers/QR/NFC/Barcode/A4/Release Packager) |
| `npm run portal:dev` / `portal:build` | พัฒนา / Build เว็บพอร์ทัลและ Owner Companion PWA (`apps/web-portal`) |
| `npm run test:firebase:unit` / `emulator` | ทดสอบ Firebase Functions v2 และ Firestore Security Rules |

### 12.3 กฎ 6 ข้อของ PR Gatekeeping (`scripts/verify-pr-gatekeeping.mjs`)

1. **Rule 1 — Zero Float & Mandatory `i128`/`BigInt` Math:** ห้ามมี `f32`/`f64` ใน `packages/**/*.rs` และ `src-tauri/src/**/*.rs` และห้ามมี `parseFloat()` ในไฟล์ `.ts`/`.tsx` ใต้ `packages/`, `apps/web-portal/src/` และ `firebase/functions/src/` พร้อมยืนยัน `round_div_i128` และ `roundDivBigInt`
2. **Rule 2 — Cross-Language & Generated HTTP Route Contract Parity:** รักษาความตรงกันของ `MilliUnit`, `Satang`, `MicroBaht`, `BasisPoints`, `BusinessProfile`, `TaxMode`, `ComponentRole`, `ModifierMode` ระหว่าง Rust และ TypeScript และบังคับให้มี `packages/shared-contracts/src/api-routes.generated.ts` (`PosApiEndpointMap`) ที่ถูกนำเข้าใช้งานโดย `packages/ui-presentation/src/app/api/pos-transport.ts`
3. **Rule 3 — SQLite Schema Checksum Lock:** ห้ามแก้ไข `0001_initial_v3_1_schema.sql` (34 ตาราง + 4 Immutable Triggers, SHA-256 ล็อกตาย) และตรวจ SHA-256 ครบทั้ง 4 Migrations (`0001..0004`)
4. **Rule 4 — Mandatory SQLCipher Static Encryption:** Root `Cargo.toml` ต้องเปิด `rusqlite` ด้วยฟีเจอร์ `bundled-sqlcipher` เท่านั้น (ห้ามใช้ `bundled` ธรรมดา) และตรวจ `Cargo.lock`
5. **Rule 5 — Single-Binary v4.0 IP Hardening & Embedded Asset Parity:** `src-tauri/Cargo.toml` ต้องฝัง `rube-app-server` และห้ามเปิด `devtools`, `src-tauri/src/main.rs` ต้องใช้ `rubeipc` และห้ามสปอว์น `node.exe`, `vite.config.mjs` ต้องตั้ง `sourcemap: false`, `build-desktop-installer.ts` ต้องไม่แพ็ก `node.exe` หรือ `start-pos-app.ts`, และไฟล์ใน `packages/app-server/assets/` ต้องตรง byte-for-byte กับผลลัพธ์ `esbuild` จาก `guest-app/` และ `staff-app/`
6. **Rule 6 — Zero Untyped `serde_json::json!` in Axum Routes & Pure-Rust Single-Stack Policy:** ห้ามใช้ `serde_json::json!(` ในไฟล์ `packages/app-server/src/routes/**/*.rs` (ต้องใช้ Typed DTO structs ใน `packages/app-server/src/api_contracts/` เท่านั้น) และห้ามมีไฟล์ `.ts`/`.tsx` ใน `packages/core-engine/src/runtime/`, `packages/ui-presentation/src/server/` หรือ `scripts/start-pos-app.ts`

### 12.4 แผนที่นำทางด่วน: "อยากแก้เรื่องนี้ ต้องไปไฟล์ไหน?"

| งานที่ต้องการทำ | ไฟล์ปลายทาง |
|---|---|
| เพิ่ม/แก้ Endpoint API ของ POS, WMS, Construction, QR, Staff | `packages/app-server/src/routes/*.rs` + `packages/ui-presentation/src/app/api/pos-transport.ts` |
| เพิ่ม/แก้ตรรกะขาย, สต็อก, PO, BOM, กะ, รายงาน, Construction B2B | `packages/core-engine/src/repositories/*.rs` + `domains/*.rs` + `packages/cluster-gateway/src/local_ipc_bridge.rs` |
| แก้ระบบ SQLCipher Pool, Dual-KEK Keystore, หรือเพิ่ม Migration ใหม่ | `packages/core-engine/src/db/{pool,keyring,platform_sealer,migrator}.rs` + `packages/core-engine/migrations/0004_ar_active_slip_locks.sql` (หรือ `0005_*.sql`) |
| แก้ On-Demand Guest QR Server (`:4174`) หรือหน้าเมนูมือถือลูกค้า | `packages/app-server/src/guest_qr_listener.rs`, `assets.rs` + `packages/ui-presentation/src/guest-app/*` (`npm run build:guest`) |
| แก้ On-Demand Staff Scanner HTTPS (`:4175`) หรือแอปสแกนมือถือพนักงาน | `packages/app-server/src/staff_scanner_listener.rs`, `routes/staff_scanner.rs` + `packages/ui-presentation/src/staff-app/*` (`npm run build:staff`) |
| ปรับระบบพิมพ์ใบเสร็จ / ฉลาก TSPL2-ZPL / ลิ้นชัก / เครื่องชั่ง / สแกนเนอร์ / UPS / USB | `packages/hal-drivers/src/*` + `packages/ui-presentation/src/app/utils/thai-canvas-rasterizer.ts` |
| ปรับหน้าขาย POS, คลังสินค้า, Construction Docs/AR, การตั้งค่า | `packages/ui-presentation/src/app/components/*` + `i18n/translations.ts` |
| ปรับ Tauri Desktop Shell, `rubeipc://`, WebView2 Lockdown, หรือ Anti-Debug | `src-tauri/src/main.rs`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json` |
| ปรับ CLI Headless Mini-Server สำหรับ Linux/Windows | `packages/app-server/src/bin/rube-pos-headless.rs` |
| ปรับตัวติดตั้ง/ถอนการติดตั้ง Windows (WPF) และ Binary Audit | `scripts/build-desktop-installer.ts`, `scripts/verify-binary-hardening.mjs`, `scripts/verify-pr-gatekeeping.mjs` |
| ปรับ Owner Companion PWA / Firestore Rules / Cloud Functions | `apps/web-portal/src/*`, `firebase/firestore.rules`, `firebase/functions/src/*` |
