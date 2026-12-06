import React from 'react';
import {
  Bell,
  BookOpen,
  ChevronDown,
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
import { BUTTON_BASE, BUTTON_VARIANTS } from '../components/ui.tsx';

export const DocsPage: React.FC<{ onNavigate: (route: PortalRoute, hash?: string) => void }> = ({
  onNavigate,
}) => {
  const { pick } = usePortalI18n();

  const navClick = (e: React.MouseEvent<HTMLAnchorElement>, route: PortalRoute) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onNavigate(route);
  };

  const sections = [
    {
      id: 'install',
      tocLabel: pick('1. ຕິດຕັ້ງໂປຣແກຣມ', '1. ติดตั้งโปรแกรม', '1. Install'),
      icon: Download,
      title: pick(
        '1. ການຕິດຕັ້ງເທິງ Windows 10/11 (ໃຊ້ເວລາ 1 ນາທີ)',
        '1. การติดตั้งบน Windows 10/11 (เสร็จใน 1 นาที)',
        '1. Windows 10/11 Offline Installation'
      ),
      items: [
        pick(
          'ດາວໂຫຼດຕົວຕິດຕັ້ງຈາກໜ້າ "ດາວໂຫຼດຟຣີ" ແລ້ວດັບເບິນຄລິກກົດ Next ຈົນຈົບ (ບໍ່ຕ້ອງຕໍ່ອິນເຕີເນັດຕອນໃຊ້ງານ)',
          'ดาวน์โหลดตัวติดตั้งจากหน้า "ดาวน์โหลดฟรี" แล้วดับเบิลคลิกกดถัดไปจนเสร็จ (ไม่ต้องต่ออินเทอร์เน็ตขณะขาย)',
          'Download the Windows installer from the Download page and run it — zero internet required to run your store.'
        ),
        pick(
          'ເປີດໂປຣແກຣມຄັ້ງທຳອິດ ຕັ້ງຊື່ຮ້ານ, ປະເທດ (ລາວ/ໄທ), ລະຫັດ PIN ເຈົ້າຂອງຮ້ານ 6 ຫຼັກ ແລະ ບັນທຶກໄຟລ໌ກູ້ຄືນສຳຮອງໄວ້ໃນແຟລຊໄດຣຟ໌',
          'เปิดโปรแกรมครั้งแรก ตั้งชื่อร้าน เลือกประเทศ (ไทย/ลาว) ตั้งรหัส PIN เจ้าของร้าน 6 หลัก และบันทึกไฟล์กู้คืนสำรองเก็บไว้ในแฟลชไดรฟ์',
          'On first launch, set your store name, country (LA/TH), 6-digit Owner PIN, and save your backup recovery file to a USB drive.'
        ),
      ],
    },
    {
      id: 'hardware',
      tocLabel: pick('2. ເຄື່ອງພິມ & ບາໂຄດ', '2. เครื่องพิมพ์ & บาร์โค้ด', '2. Hardware'),
      icon: Printer,
      title: pick(
        '2. ຕັ້ງຄ່າເຄື່ອງພິມໃບບິນ, ບາໂຄດ ແລະ ຊິງຊັ່ງ',
        '2. ตั้งค่าเครื่องพิมพ์ใบเสร็จ เครื่องยิงบาร์โค้ด และตราชั่ง',
        '2. Printers, Barcode Scanners & Fresh Scales'
      ),
      items: [
        pick(
          'ເຂົ້າ ຕັ້ງຄ່າລະບົບ → ເຄື່ອງພິມ & ອຸປະກອນ: ເລືອກເຄື່ອງພິມ USB ຫຼື ໃສ່ IP ເຄື່ອງພິມ LAN (80mm ຫຼື 58mm) ແລ້ວເປີດເດັ້ງລິ້ນຊັກອັດຕະໂນມັດ',
          'เข้า ตั้งค่าระบบ → เครื่องพิมพ์และอุปกรณ์: เลือกเครื่องพิมพ์ที่เสียบสาย USB หรือกรอก IP เครื่องพิมพ์สาย LAN (80mm/58mm) และเปิดเตะลิ้นชักอัตโนมัติ',
          'Go to Settings → Printers & Devices: pick your USB printer or enter your LAN printer IP (80mm/58mm) and enable auto cash-drawer kick.'
        ),
        pick(
          'ເຄື່ອງຍິງບາໂຄດສຽບສາຍ USB ແລ້ວຍິງໄດ້ທັນທີ ລະບົບກັນແປ້ນພິມພາສາລາວ/ໄທອັດຕະໂນມັດ ແລະ ອ່ານປ້າຍນ້ຳໜັກຂອງສົດໄດ້ເລີຍ',
          'เครื่องยิงบาร์โค้ดแบบ USB เสียบแล้วใช้งานได้ทันที ระบบป้องกันแป้นพิมพ์ไทย/ลาวอัตโนมัติ พร้อมอ่านป้ายบาร์โค้ดตราชั่งของสด',
          'Plug in any USB/Bluetooth barcode scanner and scan immediately — keyboard language protection and fresh weight-scale labels work out of the box.'
        ),
      ],
      itNote:
        'Technical specs: ESC/POS 80mm & 58mm via USB Windows Raw Spooler or LAN TCP :9100, RJ11 drawer kick, TSPL2 / ZPL II / A4 label templates, HID scanner layout-immune buffer, EAN-13 scale Prefix 20–29.',
    },
    {
      id: 'table-qr',
      tocLabel: pick('3. ສັ່ງອາຫານ QR/NFC', '3. สั่งอาหารที่โต๊ะ', '3. Table QR'),
      icon: QrCode,
      title: pick(
        '3. ລູກຄ້າສະແກນສັ່ງອາຫານທີ່ໂຕະ (ບໍ່ໃຊ້ເນັດ)',
        '3. ลูกค้าสแกน QR / แตะ NFC สั่งอาหารที่โต๊ะ (ไม่ต้องใช้เน็ต)',
        '3. In-Store QR & NFC Table Ordering'
      ),
      items: [
        pick(
          'ເຂົ້າ ຕັ້ງຄ່າລະບົບ → ສັ່ງອາຫານ QR & NFC ເປີດໃຊ້ງານຜ່ານ Wi-Fi ໃນຮ້ານ, ປັບສີ/ໂລໂກ້ເມນູໃຫ້ເຂົ້າກັບຮ້ານ ແລະ ພິມປ້າຍ QR ຕັ້ງໂຕະໄດ້ເລີຍ',
          'เข้า ตั้งค่าระบบ → สั่งอาหาร QR & NFC เพื่อเปิดใช้งานผ่าน Wi-Fi ภายในร้าน ปรับสี/โลโก้หน้าเมนูให้เข้ากับร้าน แล้วพิมพ์ป้าย QR วางบนโต๊ะได้ทันที',
          'Go to Settings → QR & NFC Ordering to enable ordering over store Wi-Fi, customize your menu colors/logo, and print table QR cards.'
        ),
      ],
      itNote:
        'Technical specs: Isolated local LAN guest server on port 4174, supports NTAG213/215/216 NFC tags, zero external cloud dependency.',
    },
    {
      id: 'owner-mobile',
      tocLabel: pick('4. ເບິ່ງຍອດຜ່ານມືຖື', '4. ดูยอดผ่านมือถือ', '4. Owner Mobile'),
      icon: Smartphone,
      title: pick(
        '4. ເຊື່ອມຕໍ່ມືຖືເຈົ້າຂອງຮ້ານ (iPhone & Android)',
        '4. เชื่อมต่อดูยอดขายและแจ้งเตือนบนมือถือ (iPhone & Android)',
        '4. Owner Mobile Dashboard & Alerts Setup'
      ),
      items: [
        pick(
          'ເທິງ iPhone: ເປີດໜ້າ /owner ໃນ Safari → ແຕະປຸ່ມ Share → ເລືອກ "Add to Home Screen" → ເປີດແອັບຈາກໜ້າຈໍຫຼັກແລ້ວກົດ ເປີດຮັບແຈ້ງເຕືອນ',
          'บน iPhone: เปิดหน้า /owner ใน Safari → แตะปุ่ม Share → เลือก "เพิ่มไปยังหน้าจอโฮม (Add to Home Screen)" → เปิดแอปจากหน้าจอโฮมแล้วกดเปิดแจ้งเตือน',
          'On iPhone (iOS 16.4+): open /owner in Safari → tap Share → Add to Home Screen → launch the app icon and tap Enable Alerts.'
        ),
        pick(
          'ເທິງຄອມ POS ໜ້າຮ້ານ: ເຂົ້າ ຕັ້ງຄ່າລະບົບ → ເຄືອຂ່າຍ & ສຳຮອງຂໍ້ມູນ → ເປີດເຊື່ອມຕໍ່ມືຖື → ກົດສ້າງລະຫັດ QR 6 ຫຼັກ ແລ້ວປ້ອນໃນໜ້າ /owner ພາຍໃນ 5 ນາທີ',
          'บนคอม POS หน้าร้าน: เข้า ตั้งค่าระบบ → เครือข่ายและสำรองข้อมูล → เปิดสวิตช์เชื่อมต่อมือถือ → กดสร้างรหัส 6 หลัก แล้วนำมากรอกในหน้า /owner ภายใน 5 นาที',
          'On your Windows POS: open Settings → Network & Backup → turn on Owner Mobile → generate a 6-digit code (valid 5 min) and enter it in /owner.'
        ),
      ],
    },
    {
      id: 'security',
      tocLabel: pick('5. ຄວາມປອດໄພ', '5. ความปลอดภัย', '5. Security'),
      icon: ShieldCheck,
      title: pick(
        '5. ຄວາມປອດໄພຂອງຂໍ້ມູນຮ້ານຄ້າ',
        '5. มาตรฐานความปลอดภัยของข้อมูลร้านค้า',
        '5. Store Data Security & Privacy'
      ),
      items: [
        pick(
          'ປິດການເຊື່ອມຕໍ່ອິນເຕີເນັດເປັນຄ່າເລີ່ມຕົ້ນ: ຂໍ້ມູນຍອດຂາຍ ແລະ ສະຕັອກທັງໝົດຢູ່ໃນເຄື່ອງຮ້ານທ່ານເອງ 100%',
          'ปิดการส่งข้อมูลออกเน็ตเป็นค่าเริ่มต้น: ข้อมูลยอดขายและสต็อกทั้งหมดอยู่ในเครื่องร้านคุณเอง 100%',
          'Offline by default: 100% of sales and inventory records stay on your store computer with zero background network traffic.'
        ),
        pick(
          'ເມື່ອເປີດເບິ່ງຍອດຜ່ານມືຖື ລະບົບຈະສົ່ງອອກທາງດຽວເທົ່ານັ້ນ: ມືຖືເບິ່ງໄດ້ຢ່າງດຽວ ບໍ່ສາມາດແກ້ລາຄາ, ສະຕັອກ ຫຼື QR ຮັບເງິນໜ້າຮ້ານໄດ້',
          'เมื่อเปิดดูยอดผ่านมือถือ ระบบส่งข้อมูลออกทางเดียวเท่านั้น: ไม่มีใครจากภายนอกสั่งแก้ราคา สต็อก หรือเปลี่ยน QR รับเงินหน้าร้านได้',
          'Strict one-way read-only mobile sync: mobile devices can only view summaries and alerts — never modify local prices, stock, or payment QR.'
        ),
        pick(
          'ລະບົບອັບເດດກວດສອບໄຟລ໌ແທ້, ຕ້ອງຢືນຢັນດ້ວຍ PIN ເຈົ້າຂອງຮ້ານ ແລະ ສຳຮອງຂໍ້ມູນໃຫ້ອັດຕະໂນມັດກ່ອນຕິດຕັ້ງທຸກຄັ້ງ',
          'ระบบอัปเดตตรวจสอบความถูกต้องของไฟล์แท้ ต้องยืนยันด้วย PIN เจ้าของร้าน และสำรองข้อมูลให้อัตโนมัติก่อนอัปเดตทุกครั้ง',
          'Updates verify cryptographic file authenticity, require your Owner PIN, and back up your database automatically before applying.'
        ),
      ],
      itNote:
        'Security architecture: Air-gapped default (0 outbound packets), Windows DPAPI-AES256-GCM machine-bound token sealing, offline Ed25519 + byte-exact SHA-256 signed updates, 14-shift AES-256 encrypted USB ring backup, and append-only SQLite WAL audit triggers.',
    },
  ];

  return (
    <div className="bg-canvas py-12 sm:py-16 lg:py-20">
      <div className="mx-auto max-w-[960px] px-4 sm:px-6 space-y-10">
        <div className="space-y-4 border-b border-hairline pb-8">
          <div className="inline-flex items-center gap-2 text-xs font-semibold text-primary-dark">
            <BookOpen className="h-4 w-4" aria-hidden="true" />
            <span>RUBE POS v3.3.0 · {pick('ຄູ່ມືເລີ່ມຕົ້ນ', 'คู่มือเริ่มต้นใช้งาน', 'Getting Started')}</span>
          </div>
          <h1 className="heading-page text-ink">
            {pick('ຄູ່ມືການຕິດຕັ້ງ & ຄວາມປອດໄພ', 'คู่มือการติดตั้งและความปลอดภัย', 'Setup & Security Guide')}
          </h1>
          <p className="text-base text-ink-muted max-w-[680px] leading-relaxed">
            {pick(
              'ຂັ້ນຕອນງ່າຍໆ ຕັ້ງແຕ່ການຕິດຕັ້ງເທິງ Windows, ການຕໍ່ເຄື່ອງພິມ/ບາໂຄດ, ການເຊື່ອມຕໍ່ມືຖືເຈົ້າຂອງຮ້ານ ໄປຈົນເຖິງການປົກປ້ອງຂໍ້ມູນຮ້ານ',
              'ขั้นตอนง่ายๆ ตั้งแต่การติดตั้งบน Windows, ต่อเครื่องพิมพ์/บาร์โค้ด, เชื่อมต่อมือถือเจ้าของร้าน ไปจนถึงมาตรฐานการปกป้องข้อมูลร้านของคุณ',
              'Clear step-by-step instructions covering Windows installation, store peripherals, mobile owner alerts, and data safety.'
            )}
          </p>

          {/* Quick-Jump Table of Contents */}
          <nav
            aria-label={pick('ສາລະບານຄູ່ມື', 'สารบัญคู่มือ', 'Guide sections')}
            className="flex flex-wrap gap-2 pt-2"
          >
            {sections.map((sec) => (
              <a
                key={sec.id}
                href={`#${sec.id}`}
                className="inline-flex min-h-9 items-center rounded-full border border-hairline bg-surface-1 px-3.5 py-1.5 text-xs font-medium text-ink-soft transition-colors hover:border-primary hover:bg-primary-soft/50 hover:text-primary-dark"
              >
                {sec.tocLabel}
              </a>
            ))}
          </nav>
        </div>

        <div className="space-y-6">
          {sections.map((sec) => {
            const Icon = sec.icon;
            return (
              <section
                key={sec.id}
                id={sec.id}
                className="scroll-mt-24 rounded-2xl border border-hairline bg-canvas p-6 sm:p-7 space-y-4 shadow-2xs"
              >
                <div className="flex items-center gap-3.5">
                  <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-primary-soft text-primary-dark shrink-0">
                    <Icon className="h-5 w-5" aria-hidden="true" />
                  </div>
                  <h2 className="font-google-display text-lg sm:text-xl font-semibold text-ink">
                    {sec.title}
                  </h2>
                </div>
                <ul className="space-y-2.5 pl-1 text-sm text-ink-soft leading-relaxed">
                  {sec.items.map((item) => (
                    <li key={item} className="flex items-start gap-2.5">
                      <span
                        className="mt-2 h-1.5 w-1.5 rounded-full bg-primary shrink-0"
                        aria-hidden="true"
                      />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>

                {sec.itNote && (
                  <details className="group rounded-xl border border-hairline bg-surface-1/75">
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-2.5 text-xs font-medium text-ink-muted hover:text-ink">
                      <span>
                        {pick(
                          'ລາຍລະອຽດທາງເຕັກນິກສຳລັບຊ່າງ / ຝ່າຍ IT',
                          'รายละเอียดทางเทคนิคสำหรับช่าง / ฝ่าย IT',
                          'Technical specifications for IT & technicians'
                        )}
                      </span>
                      <ChevronDown
                        className="h-3.5 w-3.5 shrink-0 transition-transform duration-200 group-open:rotate-180"
                        aria-hidden="true"
                      />
                    </summary>
                    <p className="border-t border-hairline px-4 py-3 text-xs text-ink-soft leading-relaxed">
                      {sec.itNote}
                    </p>
                  </details>
                )}
              </section>
            );
          })}
        </div>

        {/* Security Highlights Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2">
          {[
            {
              icon: Lock,
              label: pick('ລັອກສິດຜູກກັບເຄື່ອງຮ້ານ', 'ล็อกสิทธิ์ผูกกับเครื่องร้าน', 'Device-Bound Protection'),
              sub: pick('ປ້ອງກັນການລັກກັອບປີ້ໄປໃຊ້ເຄື່ອງອື່ນ', 'ป้องกันการคัดลอกสิทธิ์ไปใช้เครื่องอื่น', 'DPAPI-AES256-GCM sealing'),
            },
            {
              icon: KeyRound,
              label: pick('ອັບເດດກວດໄຟລ໌ແທ້ 100%', 'อัปเดตตรวจไฟล์แท้ 100%', 'Verified Authentic Updates'),
              sub: pick('ປ້ອງກັນໄຟລ໌ປອມແປງ ແລະ ໄວຣັດ', 'ป้องกันไฟล์ดัดแปลงทุกขั้นตอน', 'Offline Ed25519 + SHA-256'),
            },
            {
              icon: HardDrive,
              label: pick('ສຳຮອງຂໍ້ມູນລົງ USB 14 ກະ', 'สำรองข้อมูลลง USB 14 กะ', '14-Shift USB Auto Backup'),
              sub: pick('ເຂົ້າລະຫັດປອດໄພ ກູ້ຄືນໄດ້ທັນທີ', 'เข้ารหัสปลอดภัย กู้คืนได้ทันที', 'Automated encrypted snapshots'),
            },
          ].map((pill) => {
            const Icon = pill.icon;
            return (
              <div
                key={pill.label}
                className="rounded-2xl border border-hairline bg-surface-1 p-4 flex items-center gap-3.5"
              >
                <div className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary-soft text-primary-dark">
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </div>
                <div>
                  <div className="font-google-display text-sm font-semibold text-ink">
                    {pill.label}
                  </div>
                  <div className="text-xs text-ink-muted">{pill.sub}</div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Semantic Navigation Links (replaces <button> navigation) */}
        <div className="flex flex-wrap items-center gap-3 pt-4">
          <a
            href="/download"
            onClick={(e) => navClick(e, '/download')}
            className={`${BUTTON_BASE} ${BUTTON_VARIANTS.primary} min-h-12 px-6 py-3 text-sm`}
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            <span>{pick('ໄປໜ້າດາວໂຫຼດຟຣີ', 'ไปหน้าดาวน์โหลดฟรี', 'Go to Free Download')}</span>
          </a>
          <a
            href="/owner"
            onClick={(e) => navClick(e, '/owner')}
            className={`${BUTTON_BASE} ${BUTTON_VARIANTS.secondaryPrimaryText} min-h-12 px-6 py-3 text-sm`}
          >
            <Bell className="h-4 w-4" aria-hidden="true" />
            <span>{pick('ເປີດແດຊບອດເຈົ້າຂອງຮ້ານ', 'เปิดแดชบอร์ดเจ้าของร้าน', 'Open Owner Dashboard')}</span>
          </a>
        </div>
      </div>
    </div>
  );
};
