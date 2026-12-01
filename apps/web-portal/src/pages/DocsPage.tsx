import React from 'react';
import {
  Bell,
  BookOpen,
  Download,
  HardDrive,
  KeyRound,
  Lock,
  Printer,
  QrCode,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { usePortalI18n } from '../i18n/portal-i18n.tsx';
import type { PortalRoute } from '../components/PortalHeaderFooter.tsx';

export const DocsPage: React.FC<{ onNavigate: (route: PortalRoute) => void }> = ({
  onNavigate,
}) => {
  const { pick } = usePortalI18n();

  const sections = [
    {
      icon: Download,
      title: pick('1. ການຕິດຕັ້ງ Windows 10/11 (ອອບໄລນ໌ 100%)', '1. การติดตั้งบน Windows 10/11 (ออฟไลน์ 100%)', '1. Windows 10/11 Offline Installation'),
      items: [
        pick(
          'ດາວໂຫຼດ RubeStockPOS_3.1.1_x64_Setup.exe ຈາກໜ້າ Download ແລ້ວດັບເບິນຄລິກຕິດຕັ້ງ (ບໍ່ຕ້ອງຕໍ່ອິນເຕີເນັດ)',
          'ดาวน์โหลด RubeStockPOS_3.1.1_x64_Setup.exe จากหน้าดาวน์โหลด แล้วดับเบิลคลิกติดตั้ง (ไม่ต้องต่ออินเทอร์เน็ต)',
          'Download RubeStockPOS_3.1.1_x64_Setup.exe from the Download page and run the installer — zero internet required.'
        ),
        pick(
          'ເປີດໂປຣແກຣມຄັ້ງທຳອິດ ຕັ້ງຊື່ຮ້ານ, ປະເທດ (LA/TH), ລະຫັດ PIN ເຈົ້າຂອງຮ້ານ 6 ຫຼັກ ແລະ ສົ່ງອອກໄຟລ໌ .recovery-kit ເກັບໄວ້ໃນ USB',
          'เปิดครั้งแรกตั้งชื่อร้าน ประเทศ (TH/LA) รหัส PIN เจ้าของร้าน 6 หลัก และส่งออกไฟล์ .recovery-kit เก็บไว้ใน USB',
          'On first launch, configure store name, country (LA/TH), 6-digit Owner PIN, and export your .recovery-kit to USB.'
        ),
      ],
    },
    {
      icon: Printer,
      title: pick('2. ຕັ້ງຄ່າເຄື່ອງພິມໃບບິນ, ບາໂຄດ ແລະ ຊິງຊັ່ງ', '2. ตั้งค่าเครื่องพิมพ์ใบเสร็จ บาร์โค้ด และตราชั่ง', '2. Printers, Barcode Scanners & Scales'),
      items: [
        pick(
          'ເຂົ້າ ຕັ້ງຄ່າລະບົບ → ເຄື່ອງພິມ & ອຸປະກອນ: ເລືອກ USB Windows Raw Spooler ຫຼື LAN TCP :9100 (80mm ຫຼື 58mm) ແລະ ເປີດເດັ້ງລິ້ນຊັກ RJ11',
          'เข้า ตั้งค่าระบบ → เครื่องพิมพ์และอุปกรณ์: เลือก USB Windows Raw Spooler หรือ LAN TCP :9100 (80mm/58mm) และเปิดเตะลิ้นชัก RJ11',
          'Go to Settings → Printers & Devices: select USB Windows Raw Spooler or LAN TCP :9100 (80mm/58mm) with auto RJ11 drawer kick.'
        ),
        pick(
          'ເຄື່ອງຍິງບາໂຄດ USB HID ສຽບແລ້ວໃຊ້ໄດ້ທັນທີ ລະບົບປ້ອງກັນແປ້ນພິມພາສາລາວ/ໄທອັດຕະໂນມັດ ພ້ອມອ່ານບາໂຄດຊິງຊັ່ງ Prefix 20–29',
          'เครื่องยิงบาร์โค้ด USB HID เสียบใช้งานได้ทันที ระบบกันแป้นพิมพ์ไทย/ลาวอัตโนมัติ พร้อมอ่านบาร์โค้ดตราชั่ง Prefix 20–29',
          'USB HID scanners work immediately with automatic Thai/Lao keyboard-layout immunity and Prefix 20–29 scale barcode parsing.'
        ),
      ],
    },
    {
      icon: QrCode,
      title: pick('3. ສັ່ງອາຫານ QR & NFC ພາຍໃນຮ້ານ + Brand Studio', '3. สั่งอาหาร QR & NFC ในร้าน + Brand Studio', '3. Local LAN QR/NFC Table Ordering & Brand Studio'),
      items: [
        pick(
          'ເຂົ້າ ຕັ້ງຄ່າລະບົບ → ສັ່ງອາຫານ QR & NFC ເພື່ອເປີດເຊີບເວີວົງ LAN ພອດ 4174, ປັບແຕ່ງສີ/ໂລໂກ້/ຟອນຕ໌ໃນ Brand Studio ແລະ ພິມປ້າຍ QR ຕັ້ງໂຕະ',
          'เข้า ตั้งค่าระบบ → สั่งอาหาร QR & NFC เพื่อเปิดเซิร์ฟเวอร์วง LAN พอร์ต 4174 แต่งสี/โลโก้/ฟอนต์ใน Brand Studio และพิมพ์ป้าย QR ตั้งโต๊ะ',
          'Enable the isolated LAN server (port 4174) under Settings → QR & NFC, customize your menu in Brand Studio, and print table QR tents.'
        ),
      ],
    },
    {
      icon: Smartphone,
      title: pick('4. ເຊື່ອມຕໍ່ Owner Companion PWA & FCM Push (iOS 16.4+ / Android)', '4. เชื่อมต่อ Owner Companion PWA & FCM Push (iOS 16.4+ / Android)', '4. Owner Companion PWA & FCM Push Setup'),
      items: [
        pick(
          'ເທິງ iPhone (iOS 16.4+): ເປີດໜ້າ /owner ໃນ Safari → ກົດປຸ່ມ Share → Add to Home Screen → ເປີດແອັບຈາກໜ້າຈໍຫຼັກແລ້ວກົດ ເປີດຮັບແຈ້ງເຕືອນ',
          'บน iPhone (iOS 16.4+): เปิดหน้า /owner ใน Safari → กด Share → Add to Home Screen → เปิดแอปจากหน้าจอโฮมแล้วกดเปิดแจ้งเตือน',
          'On iPhone (iOS 16.4+): open /owner in Safari → tap Share → Add to Home Screen → open from Home Screen and tap Enable Push Notifications.'
        ),
        pick(
          'ເທິງ POS Windows: ເຂົ້າ ຕັ້ງຄ່າລະບົບ → ເຄືອຂ່າຍ LAN & ສຳຮອງຂໍ້ມູນ → ເປີດສະວິດ Opt-In → ກົດສ້າງ QR 6 ຫຼັກ (ອາຍຸ 5 ນາທີ) ແລ້ວປ້ອນລະຫັດໃນໜ້າ /owner',
          'บน POS Windows: เข้า ตั้งค่าระบบ → เครือข่าย LAN และสำรองข้อมูล → เปิดสวิตช์ Opt-In → กดสร้าง QR 6 หลัก (อายุ 5 นาที) แล้วกรอกรหัสในหน้า /owner',
          'On Windows POS: go to Settings → Network & Backup → toggle Opt-In → Generate 6-Digit QR (5 min) and claim it inside /owner.'
        ),
      ],
    },
    {
      icon: ShieldCheck,
      title: pick('5. ສະຖາປັດຕະຍະກຳຄວາມປອດໄພ (Zero-Trust Security)', '5. สถาปัตยกรรมความปลอดภัย (Zero-Trust Security)', '5. Zero-Trust Security Architecture'),
      items: [
        pick(
          'ປິດການເຊື່ອມຕໍ່ Cloud & Auto-Update ເປັນຄ່າເລີ່ມຕົ້ນ (Air-Gapped Safe — 0 ແພັກເກັດອອກອິນເຕີເນັດ)',
          'ปิดการเชื่อมต่อ Cloud และ Auto-Update เป็นค่าเริ่มต้น (Air-Gapped Safe — 0 แพ็กเก็ตออกอินเทอร์เน็ต)',
          'Both Cloud Sync and Auto-Update are OFF by default — 0 outbound network packets in air-gapped stores.'
        ),
        pick(
          'ສົ່ງຂໍ້ມູນອອກທາງດຽວ (POS → Cloud → ມືຖື): Cloud ອ່ານໄດ້ຢ່າງດຽວ ບໍ່ສາມາດສັ່ງແກ້ລາຄາ, ສະຕັອກ ຫຼື QR ຮັບເງິນໃນ SQLite ໄດ້',
          'ส่งข้อมูลออกทางเดียว (POS → Cloud → มือถือ): Cloud อ่านได้อย่างเดียว ไม่สามารถสั่งแก้ราคา สต็อก หรือ QR รับเงินใน SQLite ได้',
          'Strict one-way outbound model (POS → Cloud → PWA): Cloud is Read-Only and cannot modify local SQLite prices, stock, or payment QR.'
        ),
        pick(
          'Token ເຄື່ອງຖືກເຂົ້າລະຫັດດ້ວຍ DPAPI-AES256-GCM ແລະ Auto-Update ກວດສອບທັງລາຍເຊັນ Ed25519 ອອບໄລນ໌ + SHA-256 + Owner PIN + ສຳຮອງ SQLite ກ່ອນຕິດຕັ້ງ',
          'Token เครื่องเข้ารหัสด้วย DPAPI-AES256-GCM และ Auto-Update ตรวจสอบทั้งลายเซ็น Ed25519 ออฟไลน์ + SHA-256 + Owner PIN + สำรอง SQLite ก่อนติดตั้ง',
          'Terminal tokens are sealed with DPAPI-AES256-GCM; Auto-Update verifies offline Ed25519 + byte-exact SHA-256 + Owner PIN + Pre-Update SQLite snapshot.'
        ),
      ],
    },
  ];

  return (
    <div className="bg-canvas py-12 lg:py-16">
      <div className="mx-auto max-w-[960px] px-4 sm:px-6 space-y-10">
        <div className="space-y-3 border-b border-hairline pb-8">
          <div className="inline-flex items-center gap-2 text-xs font-medium text-primary">
            <BookOpen className="h-4 w-4" aria-hidden="true" />
            <span>RUBE-STOCK-POS v3.1.1 Documentation</span>
          </div>
          <h1 className="font-google-display text-[32px] sm:text-[42px] font-normal tracking-[-0.5px] text-ink">
            {pick('ຄູ່ມືການຕິດຕັ້ງ & ຄວາມປອດໄພ', 'คู่มือการติดตั้งและความปลอดภัย', 'Setup & Security Documentation')}
          </h1>
          <p className="text-base text-ink-muted max-w-[680px]">
            {pick(
              'ຂັ້ນຕອນການຕິດຕັ້ງ POS ອອບໄລນ໌, ການເຊື່ອມຕໍ່ອຸປະກອນໜ້າຮ້ານ, ການຈັບຄູ່ Owner Companion PWA ແລະ ມາດຕະຖານຄວາມປອດໄພ',
              'ขั้นตอนการติดตั้ง POS ออฟไลน์ การเชื่อมต่ออุปกรณ์หน้าร้าน การจับคู่ Owner Companion PWA และมาตรฐานความปลอดภัย',
              'Step-by-step guide to offline POS installation, store hardware setup, Owner Companion PWA pairing, and Zero-Trust security.'
            )}
          </p>
        </div>

        <div className="space-y-6">
          {sections.map((sec) => {
            const Icon = sec.icon;
            return (
              <section
                key={sec.title}
                className="rounded-[4px] border border-hairline bg-canvas p-6 space-y-4"
              >
                <div className="flex items-center gap-3">
                  <div className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-primary-soft text-primary shrink-0">
                    <Icon className="h-5 w-5" aria-hidden="true" />
                  </div>
                  <h2 className="font-google-display text-lg font-medium text-ink">{sec.title}</h2>
                </div>
                <ul className="space-y-2.5 pl-1 text-sm text-ink-soft leading-relaxed">
                  {sec.items.map((item) => (
                    <li key={item} className="flex items-start gap-2.5">
                      <span className="mt-2 h-1.5 w-1.5 rounded-full bg-primary shrink-0" aria-hidden="true" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>

        {/* Security Highlights Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2">
          {[
            { icon: Lock, label: 'DPAPI-AES256-GCM', sub: pick('ເຂົ້າລະຫັດ Token ຜູກກັບເຄື່ອງ', 'เข้ารหัส Token ผูกกับเครื่อง', 'Machine-bound Token Sealing') },
            { icon: KeyRound, label: 'Offline Ed25519', sub: pick('ລາຍເຊັນອັບເດດອອບໄລນ໌', 'ลายเซ็นอัปเดตออฟไลน์', 'Signed Release Manifests') },
            { icon: HardDrive, label: '14-Shift USB Ring', sub: pick('ສຳຮອງຖານຂໍ້ມູນອັດຕະໂນມັດ', 'สำรองฐานข้อมูลอัตโนมัติ', 'Automated Encrypted Backups') },
          ].map((pill) => {
            const Icon = pill.icon;
            return (
              <div key={pill.label} className="rounded-[4px] border border-hairline bg-surface-1 p-4 flex items-center gap-3">
                <Icon className="h-5 w-5 text-primary shrink-0" aria-hidden="true" />
                <div>
                  <div className="font-google-display text-sm font-medium text-ink">{pill.label}</div>
                  <div className="text-xs text-ink-muted">{pill.sub}</div>
                </div>
              </div>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-4">
          <button
            type="button"
            onClick={() => onNavigate('/download')}
            className="inline-flex h-11 items-center gap-2 rounded-[48px] bg-primary px-6 font-google-display text-sm font-medium text-white hover:bg-primary-hover"
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            <span>{pick('ໄປໜ້າດາວໂຫຼດຟຣີ', 'ไปหน้าดาวน์โหลดฟรี', 'Go to Download Center')}</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/owner')}
            className="inline-flex h-11 items-center gap-2 rounded-[48px] border border-hairline bg-canvas px-6 font-google-display text-sm font-medium text-primary hover:border-primary"
          >
            <Bell className="h-4 w-4" aria-hidden="true" />
            <span>{pick('ເປີດ Owner Companion PWA', 'เปิด Owner Companion PWA', 'Open Owner Companion PWA')}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
