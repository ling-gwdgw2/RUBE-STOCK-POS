import React from 'react';
import {
  ArrowRight,
  Barcode,
  Bell,
  Check,
  CheckCircle2,
  Download,
  Mail,
  Monitor,
  Printer,
  QrCode,
  ShieldCheck,
  Smartphone,
  Store,
  Utensils,
  WifiOff,
  Zap,
} from 'lucide-react';
import { usePortalI18n } from '../i18n/portal-i18n.tsx';
import { CONTACT_EMAIL } from '../lib/firebase-client.ts';
import { RubeFourColorMark, type PortalRoute } from '../components/PortalHeaderFooter.tsx';

interface HomePageProps {
  onNavigate: (route: PortalRoute) => void;
}

export const HomePage: React.FC<HomePageProps> = ({ onNavigate }) => {
  const { pick } = usePortalI18n();

  const navClick = (e: React.MouseEvent<HTMLAnchorElement>, route: PortalRoute) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onNavigate(route);
  };

  return (
    <div className="bg-canvas text-ink">
      {/* =================================================================== */}
      {/* 1. NEAR-BLACK HERO BAND (google.design.md: #000000 + Google Blue CTA)*/}
      {/* =================================================================== */}
      <section className="bg-hero text-white">
        <div className="mx-auto max-w-[1280px] px-4 sm:px-6 py-16 lg:py-20">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
            <div className="lg:col-span-6 space-y-6">
              <div className="inline-flex items-center gap-2 rounded-[48px] border border-white/20 bg-white/10 px-3.5 py-1.5 text-xs font-medium text-white/90">
                <WifiOff className="h-3.5 w-3.5 text-[#8ab4f8]" aria-hidden="true" />
                <span>
                  {pick(
                    'ອອບໄລນ໌ 100% · Local-First SQLite WAL · ໃຊ້ງານຟຣີ',
                    'ออฟไลน์ 100% · Local-First SQLite WAL · ใช้งานฟรี',
                    '100% Offline · Local-First SQLite WAL · Free to Use'
                  )}
                </span>
              </div>

              <h1 className="font-google-display text-[36px] sm:text-[48px] lg:text-[56px] font-normal leading-[1.15] tracking-[-0.5px] text-white">
                {pick(
                  'ລະບົບ POS & ສາງສິນຄ້າ ທີ່ຂາຍໄດ້ຕະຫຼອດ ເຖິງແມ່ນອິນເຕີເນັດຈະດັບ',
                  'ระบบ POS และคลังสินค้า ที่ขายหน้าร้านได้ตลอด แม้อินเทอร์เน็ตจะดับ',
                  'The POS & Inventory System That Never Stops When Wi-Fi Drops'
                )}
              </h1>

              <p className="text-base sm:text-lg leading-relaxed text-white/75 max-w-[540px]">
                {pick(
                  'ອອກແບບເພື່ອຮ້ານຄ້າ, ຄາເຟ່ ແລະ ຊູເປີມາເກັດໃນ ສປປ.ລາວ ແລະ ໄທ — ຮອງຮັບ LAK/THB, LAOQR/PromptPay, ສັ່ງອາຫານ QR & NFC ພາຍໃນຮ້ານ ພ້ອມແຈ້ງເຕືອນມືຖືເຈົ້າຂອງຮ້ານແບບ Opt-In ປອດໄພ',
                  'ออกแบบเพื่อร้านค้า คาเฟ่ และซูเปอร์มาร์เก็ตในไทยและ สปป.ลาว — รองรับ THB/LAK, PromptPay/LAOQR, สั่งอาหาร QR & NFC ในวง LAN พร้อมแจ้งเตือนมือถือเจ้าของร้านแบบ Opt-In ปลอดภัย',
                  'Built for retail, cafés, and hybrid shops in Laos & Thailand — full LAK/THB support, LAOQR/PromptPay, local QR & NFC table ordering, and opt-in Owner Companion PWA alerts.'
                )}
              </p>

              <div className="flex flex-wrap items-center gap-3 pt-2">
                <a
                  href="/download"
                  onClick={(e) => navClick(e, '/download')}
                  className="inline-flex h-[50px] items-center gap-2 rounded-[48px] bg-primary px-6 font-google-display text-sm font-medium tracking-[0.25px] text-white hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  <span>{pick('ດາວໂຫຼດຟຣີ (Windows x64)', 'ดาวน์โหลดฟรี (Windows x64)', 'Download Free (Windows x64)')}</span>
                </a>
                <a
                  href="/owner"
                  onClick={(e) => navClick(e, '/owner')}
                  className="inline-flex h-[50px] items-center gap-2 rounded-[48px] border border-white/30 bg-transparent px-6 font-google-display text-sm font-medium tracking-[0.25px] text-white hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                >
                  <Smartphone className="h-4 w-4" aria-hidden="true" />
                  <span>{pick('ເປີດ Owner PWA', 'เปิด Owner PWA', 'Open Owner PWA')}</span>
                </a>
              </div>

              <div className="pt-2 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-white/70">
                <span className="inline-flex items-center gap-1.5">
                  <Check className="h-3.5 w-3.5 text-[#8ab4f8]" aria-hidden="true" />
                  {pick('ບໍ່ມີຄ່າລາຍເດືອນ', 'ไม่มีค่ารายเดือน', 'No monthly fee')}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Check className="h-3.5 w-3.5 text-[#8ab4f8]" aria-hidden="true" />
                  {pick('ຂໍ້ມູນຢູ່ໃນເຄື່ອງຮ້ານ 100%', 'ข้อมูลอยู่ในเครื่องร้าน 100%', '100% local SQLite data')}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Check className="h-3.5 w-3.5 text-[#8ab4f8]" aria-hidden="true" />
                  {pick('ຢືນຢັນອັບເດດດ້ວຍ Ed25519', 'ยืนยันอัปเดตด้วย Ed25519', 'Ed25519 verified updates')}
                </span>
              </div>
            </div>

            <div className="lg:col-span-6">
              <figure className="rounded-[8px] border border-white/15 bg-white/5 p-2 shadow-2xl">
                <img
                  src="/screenshots/pos-register-lao.png"
                  alt={pick(
                    'ໜ້າຈໍຂາຍ RUBE-STOCK-POS v3.1.1 ພ້ອມແຖບເມນູແນວຕັ້ງ ພາສາລາວ',
                    'หน้าจอขาย RUBE-STOCK-POS v3.1.1 พร้อมแถบเมนูแนวตั้ง',
                    'RUBE-STOCK-POS v3.1.1 live POS register with collapsible vertical sidebar'
                  )}
                  className="w-full h-auto rounded-[4px] border border-white/10"
                />
                <figcaption className="px-2 pt-2.5 pb-1 text-xs text-white/65 flex items-center justify-between gap-2">
                  <span>RUBE-STOCK-POS v3.1.1 · Windows Desktop (Tauri + SQLite WAL)</span>
                  <span className="tabular-nums-google">ລາວ · ไทย · EN</span>
                </figcaption>
              </figure>
            </div>
          </div>
        </div>
      </section>

      {/* =================================================================== */}
      {/* 2. THREE BUSINESS MODES + PRODUCT SHOWCASE CARDS (4px hairline)     */}
      {/* =================================================================== */}
      <section className="mx-auto max-w-[1280px] px-4 sm:px-6 py-16 lg:py-20">
        <div className="max-w-[720px] space-y-3">
          <h2 className="font-google-display text-[32px] sm:text-[42px] font-normal leading-tight tracking-[-0.5px] text-ink">
            {pick(
              'ໜຶ່ງໂປຣແກຣມ ປັບໄດ້ 3 ຮູບແບບທຸລະກິດ',
              'หนึ่งโปรแกรม ปรับได้ 3 รูปแบบธุรกิจ',
              'One App. Three Polymorphic Store Modes.'
            )}
          </h2>
          <p className="text-base sm:text-lg text-ink-muted leading-relaxed">
            {pick(
              'ສະຫຼັບໂໝດຂາຍຍ່ອຍ, ຄາເຟ່/ຮ້ານອາຫານ ຫຼື ແບບປະສົມ ໄດ້ທັນທີເທິງຖານຂໍ້ມູນ SQLite ຊຸດດຽວກັນ ໂດຍບໍ່ຕ້ອງລົງໂປຣແກຣມໃໝ່',
              'สลับโหมดค้าปลีก คาเฟ่/ร้านอาหาร หรือแบบผสมได้ทันทีบนฐานข้อมูล SQLite ชุดเดียวกันโดยข้อมูลไม่สูญหาย',
              'Switch seamlessly between Retail, Hospitality, or Hybrid on the exact same SQLite database without losing a single ledger entry.'
            )}
          </p>
        </div>

        <div className="mt-10 grid grid-cols-1 md:grid-cols-3 gap-6">
          {[
            {
              icon: Barcode,
              badge: 'RETAIL',
              title: pick('ຮ້ານຂາຍຍ່ອຍ & ຊູເປີມາເກັດ', 'ค้าปลีกและซูเปอร์มาร์เก็ต', 'Retail & Supermarket'),
              desc: pick(
                'ຕາຕະລາງຍິງບາໂຄດຄວາມໄວສູງ ກັນແປ້ນພິມພາສາລາວ/ໄທອັດຕະໂນມັດ ພ້ອມອ່ານບາໂຄດຊິງຊັ່ງ Prefix 20–29 ແລະ ພິມສະຕິກເກີ TSPL/ZPL',
                'ตารางยิงบาร์โค้ดความเร็วสูง กันแป้นพิมพ์ภาษาไทย/ลาวอัตโนมัติ อ่านบาร์โค้ดตราชั่งสด Prefix 20–29 และพิมพ์สติกเกอร์ TSPL/ZPL',
                'High-speed scan grid immune to Thai/Lao keyboard layouts, Prefix 20–29 weight/price scale barcodes, and TSPL/ZPL label printing.'
              ),
              image: '/screenshots/pos-register-lao.png',
            },
            {
              icon: Utensils,
              badge: 'HOSPITALITY',
              title: pick('ຄາເຟ່ & ຮ້ານອາຫານ + QR/NFC', 'คาเฟ่ ร้านอาหาร และ QR/NFC', 'Café, Dining & QR/NFC'),
              desc: pick(
                'ຕັດສູດວັດຖຸດິບ Multi-Level BOM, ຈໍຄົວ KDS, ສັ່ງອາຫານຜ່ານ QR/NFC ໃນວົງ LAN ໂດຍບໍ່ໃຊ້ເນັດ ພ້ອມ Brand Studio ແຕ່ງທີມເມນູ',
                'ตัดสูตรวัตถุดิบ Multi-Level BOM, จอครัว KDS, ลูกค้าสแกนสั่งอาหาร QR/NFC ในวง LAN ไม่ต้องใช้เน็ต พร้อม Brand Studio แต่งธีมเมนู',
                'Multi-level BOM recipe deductions, Kitchen KDS, offline LAN QR/NFC table ordering, and built-in Brand Studio theme designer.'
              ),
              image: '/screenshots/settings-brand-studio.png',
            },
            {
              icon: Store,
              badge: 'HYBRID + OWNER PWA',
              title: pick('ຮ້ານປະສົມ & ແຈ້ງເຕືອນມືຖື', 'ร้านค้าผสมและแจ้งเตือนมือถือ', 'Hybrid + Owner Companion'),
              desc: pick(
                'ເປີດໃຊ້ງານຄົບທຸກໂມດູນ ແລະ ເລືອກເປີດເຊື່ອມຕໍ່ Owner Companion PWA ດ້ວຍ QR 6 ຫຼັກ ເພື່ອເບິ່ງຍອດຂາຍ & ຮັບແຈ້ງເຕືອນ FCM',
                'เปิดใช้งานครบทุกโมดูล และเลือกเชื่อมต่อ Owner Companion PWA ด้วย QR 6 หลัก เพื่อดูยอดขายและรับแจ้งเตือน FCM ทันที',
                'Combines every module plus opt-in 6-digit QR pairing to Owner Companion PWA for live sales summaries and FCM push alerts.'
              ),
              image: '/screenshots/settings-cloud-qr.png',
            },
          ].map((card) => {
            const Icon = card.icon;
            return (
              <article
                key={card.badge}
                className="flex flex-col rounded-[4px] border border-hairline bg-canvas overflow-hidden"
              >
                <div className="aspect-[16/10] border-b border-hairline bg-surface-1 overflow-hidden">
                  <img
                    src={card.image}
                    alt={card.title}
                    loading="lazy"
                    className="h-full w-full object-cover object-top"
                  />
                </div>
                <div className="p-6 flex-1 flex flex-col gap-3">
                  <div className="inline-flex items-center gap-2 text-xs font-medium text-primary">
                    <Icon className="h-4 w-4" aria-hidden="true" />
                    <span>{card.badge}</span>
                  </div>
                  <h3 className="font-google-display text-xl font-normal text-ink">{card.title}</h3>
                  <p className="text-sm text-ink-muted leading-relaxed flex-1">{card.desc}</p>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {/* =================================================================== */}
      {/* 3. OFFLINE LOCAL-FIRST VS CLOUD-ONLY POS COMPARISON TABLE           */}
      {/* =================================================================== */}
      <section className="border-y border-hairline bg-surface-1">
        <div className="mx-auto max-w-[1280px] px-4 sm:px-6 py-16 lg:py-20">
          <div className="max-w-[720px] space-y-3 mb-8">
            <h2 className="font-google-display text-[30px] sm:text-[40px] font-normal tracking-[-0.5px] text-ink">
              {pick(
                'ເປັນຫຍັງ Local-First + Opt-In Cloud ຈຶ່ງປອດໄພກວ່າ?',
                'ทำไม Local-First + Opt-In Cloud จึงมั่นใจและปลอดภัยกว่า?',
                'Why Local-First + Opt-In Read-Only Cloud Wins'
              )}
            </h2>
            <p className="text-base text-ink-muted">
              {pick(
                'ໄດ້ທັງຄວາມໄວ ແລະ ຄວາມປອດໄພແບບອອບໄລນ໌ 100% ພ້ອມຄວາມສະດວກໃນການເບິ່ງຍອດຜ່ານມືຖື',
                'ได้ทั้งความเร็วและความปลอดภัยระดับออฟไลน์ 100% พร้อมความสะดวกในการติดตามยอดขายบนมือถือ',
                'Offline speed and air-gapped security at the counter, with optional mobile visibility for owners.'
              )}
            </p>
          </div>

          <div className="overflow-x-auto rounded-[4px] border border-hairline bg-canvas">
            <table className="w-full text-left border-collapse text-sm">
              <caption className="sr-only">
                {pick(
                  'ຕາຕະລາງປຽບທຽບ RUBE-STOCK-POS ກັບ Cloud POS ທົ່ວໄປ',
                  'ตารางเปรียบเทียบ RUBE-STOCK-POS กับ Cloud POS ทั่วไป',
                  'Comparison between RUBE-STOCK-POS and Cloud-Only POS'
                )}
              </caption>
              <thead>
                <tr className="border-b border-hairline bg-surface-1 text-xs font-medium text-ink-muted">
                  <th scope="col" className="px-5 py-4">
                    {pick('ຄຸນສົມບັດ', 'คุณสมบัติ', 'Capability')}
                  </th>
                  <th scope="col" className="px-5 py-4 text-primary-dark">
                    RUBE-STOCK-POS v3.1.1
                  </th>
                  <th scope="col" className="px-5 py-4">
                    {pick('Cloud POS ທົ່ວໄປ', 'Cloud POS ทั่วไป', 'Typical Cloud-Only POS')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {[
                  {
                    label: pick('ອິນເຕີເນັດດັບໜ້າຮ້ານ', 'อินเทอร์เน็ตดับหน้าร้าน', 'When store internet drops'),
                    rube: pick('ຂາຍໄດ້ປົກກະຕິ 100% + ຄິວແຈ້ງເຕືອນພັກໃນ SQLite', 'ขายได้ปกติ 100% + คิวแจ้งเตือนพักใน SQLite', '100% uninterrupted sales + durable SQLite outbox'),
                    cloud: pick('ຄ້າງ, ເຂົ້າລະບົບບໍ່ໄດ້ ຫຼື ຕັດສະຕັອກບໍ່ໄດ້', 'ค้าง ล็อกอินไม่ได้ หรือตัดสต็อกไม่ได้', 'Stalls, login fails, or loses stock sync'),
                  },
                  {
                    label: pick('ຄວາມປອດໄພຖານຂໍ້ມູນ', 'ความปลอดภัยฐานข้อมูล', 'Database security'),
                    rube: pick('SQLite ໃນເຄື່ອງ + ປິດເນັດເປັນຄ່າເລີ່ມຕົ້ນ · Cloud ອ່ານໄດ້ຢ່າງດຽວ', 'SQLite ในเครื่อง + ปิดเน็ตเป็นค่าเริ่มต้น · Cloud อ่านได้อย่างเดียว', 'Local SQLite + Air-gapped default · Read-Only Cloud'),
                    cloud: pick('ຖ້າ Cloud ຖືກແຮັກ ສາມາດແກ້ລາຄາ/QR ໜ້າຮ້ານໄດ້', 'หาก Cloud ถูกแฮ็ก อาจแก้ราคา/QR หน้าร้านได้', 'Cloud breach can mutate store prices or QR codes'),
                  },
                  {
                    label: pick('ຄ່າບໍລິການລາຍເດືອນ', 'ค่าบริการรายเดือน', 'Monthly subscription'),
                    rube: pick('ໃຊ້ງານຟຣີ (ບໍ່ລັອກຂໍ້ມູນ)', 'ใช้งานฟรี (ไม่ล็อกข้อมูล)', 'Free to use (no vendor lock-in)'),
                    cloud: pick('ເສຍຄ່າເຊົ່າລາຍເດືອນຕະຫຼອດໄປ', 'เสียค่าเช่ารายเดือนตลอดไป', 'Recurring monthly per-terminal fees'),
                  },
                  {
                    label: pick('ແຈ້ງເຕືອນມືຖືເຈົ້າຂອງຮ້ານ', 'แจ้งเตือนมือถือเจ้าของร้าน', 'Owner mobile alerts'),
                    rube: pick('PWA + FCM Web Push (iOS 16.4+ & Android) + ຊ່ອນຍອດໜ້າຈໍລັອກ', 'PWA + FCM Web Push (iOS 16.4+ & Android) + ซ่อนยอดหน้าจอล็อก', 'PWA + FCM Web Push (iOS 16.4+ & Android) + lock-screen privacy'),
                    cloud: pick('ມັກຕ້ອງຊື້ແພັກເກັດ Pro ຫຼື ລົງແອັບແຍກ', 'มักต้องอัปเกรดแพ็กเกจ Pro', 'Often gated behind paid Pro tiers'),
                  },
                ].map((row) => (
                  <tr key={row.label} className="hover:bg-surface-1/50">
                    <th scope="row" className="px-5 py-4 font-medium text-ink">
                      {row.label}
                    </th>
                    <td className="px-5 py-4 text-ink font-medium">
                      <span className="inline-flex items-start gap-2">
                        <CheckCircle2 className="h-4 w-4 text-primary shrink-0 mt-0.5" aria-hidden="true" />
                        <span>{row.rube}</span>
                      </span>
                    </td>
                    <td className="px-5 py-4 text-ink-muted">{row.cloud}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* =================================================================== */}
      {/* 4. SUPPORTED HARDWARE SPECS                                         */}
      {/* =================================================================== */}
      <section className="mx-auto max-w-[1280px] px-4 sm:px-6 py-16 lg:py-20">
        <div className="max-w-[720px] space-y-3 mb-10">
          <h2 className="font-google-display text-[30px] sm:text-[40px] font-normal tracking-[-0.5px] text-ink">
            {pick('ອຸປະກອນຮາດແວທີ່ຮອງຮັບ', 'อุปกรณ์ฮาร์ดแวร์ที่รองรับ', 'Supported Store Hardware')}
          </h2>
          <p className="text-base text-ink-muted">
            {pick(
              'ໃຊ້ໄດ້ກັບຄອມພິວເຕີ Windows ແລະ ອຸປະກອນ POS ມາດຕະຖານທົ່ວໄປ ໂດຍບໍ່ຜູກຂາດຍີ່ຫໍ້',
              'ใช้งานได้กับคอมพิวเตอร์ Windows และอุปกรณ์ POS มาตรฐานทั่วไป ไม่ผูกขาดยี่ห้อ',
              'Works with standard Windows PCs and off-the-shelf POS peripherals — zero hardware lock-in.'
            )}
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {[
            {
              icon: Monitor,
              title: pick('ເຄື່ອງ POS ຫຼັກ (Windows x64)', 'เครื่อง POS หลัก (Windows x64)', 'Primary POS Terminal (Windows x64)'),
              desc: pick(
                'Windows 10 / 11 (64-bit), RAM 4 GB+ (ແນະນຳ 8 GB), SSD ວ່າງ 500 MB+, ຮອງຮັບຈໍສຳຜັດ',
                'Windows 10 / 11 (64-bit), RAM 4 GB+ (แนะนำ 8 GB), SSD ว่าง 500 MB+, รองรับจอสัมผัส',
                'Windows 10/11 (64-bit), 4 GB+ RAM (8 GB recommended), 500 MB+ SSD, touchscreen ready.'
              ),
            },
            {
              icon: Printer,
              title: pick('ເຄື່ອງພິມໃບບິນ & ສະຕິກເກີ', 'เครื่องพิมพ์ใบเสร็จและบาร์โค้ด', 'Receipt & Barcode Printers'),
              desc: pick(
                'ຄວາມຮ້ອນ 80mm / 58mm (USB Windows Spooler & LAN TCP :9100), ລິ້ນຊັກ RJ11, ສະຕິກເກີ TSPL/ZPL/A4',
                'ความร้อน 80mm / 58mm (USB Windows Spooler & LAN TCP :9100), ลิ้นชัก RJ11, สติกเกอร์ TSPL/ZPL/A4',
                '80mm/58mm thermal (USB Spooler & LAN TCP :9100), RJ11 cash drawer kick, TSPL/ZPL/A4 barcode labels.'
              ),
            },
            {
              icon: Barcode,
              title: pick('ເຄື່ອງຍິງບາໂຄດ & ຊິງຊັ່ງ', 'เครื่องยิงบาร์โค้ดและตราชั่ง', 'Scanners & Fresh Scales'),
              desc: pick(
                'USB / Bluetooth HID Scanner (ກັນພາສາລາວ/ໄທອັດຕະໂນມັດ), ບາໂຄດຊິງຊັ່ງ Prefix 20–29',
                'USB / Bluetooth HID Scanner (กันภาษาไทย/ลาวอัตโนมัติ), บาร์โค้ดตราชั่ง Prefix 20–29',
                'USB/Bluetooth HID scanners (keyboard-layout immune) and Prefix 20–29 weight/price scale labels.'
              ),
            },
            {
              icon: QrCode,
              title: pick('ຈໍຄົວ KDS & ສັ່ງອາຫານ QR/NFC', 'จอครัว KDS และสั่งอาหาร QR/NFC', 'Kitchen KDS & QR/NFC Ordering'),
              desc: pick(
                'ໃຊ້ແທັບເລັດ/ມືຖື iOS ຫຼື Android ຜ່ານ Wi-Fi ໃນຮ້ານ ເປີດເບຣົາເຊີໄດ້ທັນທີ ຮອງຮັບແທັກ NTAG213/215/216',
                'ใช้แท็บเล็ต/มือถือ iOS หรือ Android ผ่าน Wi-Fi ในร้าน เปิดเบราว์เซอร์ได้ทันที รองรับแท็ก NTAG213/215/216',
                'Any iOS/Android tablet or phone over store LAN Wi-Fi; supports NTAG213/215/216 NFC tags.'
              ),
            },
            {
              icon: Zap,
              title: pick('ເຄື່ອງສຳຮອງໄຟ UPS & ແຟລຊໄດຣຟ໌', 'เครื่องสำรองไฟ UPS และ USB Backup', 'UPS Power & USB Ring Backup'),
              desc: pick(
                'ກວດຈັບໄຟດັບ USB-HID UPS + WAL Checkpoint ອັດຕະໂນມັດ ແລະ ສຳຮອງໄຟລ໌ເຂົ້າລະຫັດ AES-256 ລົງ USB 14 ກະ',
                'ตรวจจับไฟดับ USB-HID UPS + WAL Checkpoint อัตโนมัติ และสำรองไฟล์เข้ารหัส AES-256 ลง USB 14 กะ',
                'USB-HID UPS power-loss WAL checkpoint + 14-shift AES-256 encrypted external USB ring backups.'
              ),
            },
            {
              icon: Bell,
              title: pick('ມືຖືເຈົ້າຂອງຮ້ານ (Owner PWA)', 'มือถือเจ้าของร้าน (Owner PWA)', 'Owner Mobile (PWA + FCM)'),
              desc: pick(
                'iPhone (iOS 16.4+ ກົດ Add to Home Screen) ແລະ Android (Chrome) ຮັບແຈ້ງເຕືອນ FCM Web Push ທັນທີ',
                'iPhone (iOS 16.4+ กด Add to Home Screen) และ Android (Chrome) รับแจ้งเตือน FCM Web Push ทันที',
                'iOS 16.4+ (Add to Home Screen) and Android Chrome with instant FCM Web Push alerts.'
              ),
            },
          ].map((hw) => {
            const Icon = hw.icon;
            return (
              <div key={hw.title} className="rounded-[4px] border border-hairline bg-canvas p-5 space-y-2.5">
                <div className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-primary-soft text-primary">
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </div>
                <h3 className="font-google-display text-base font-medium text-ink">{hw.title}</h3>
                <p className="text-sm text-ink-muted leading-relaxed">{hw.desc}</p>
              </div>
            );
          })}
        </div>
      </section>

      {/* =================================================================== */}
      {/* 5. CENTERED 4-COLOR ANCHOR + FREE-TO-USE PACKAGE SECTION            */}
      {/* =================================================================== */}
      <section className="border-t border-hairline bg-canvas">
        <div className="mx-auto max-w-[1040px] px-4 sm:px-6 py-16 lg:py-20 text-center space-y-6">
          <div className="flex justify-center">
            <div className="inline-flex h-16 w-16 items-center justify-center rounded-full border border-hairline bg-surface-1">
              <RubeFourColorMark size={38} />
            </div>
          </div>

          <div className="space-y-2">
            <span className="inline-flex items-center rounded-[48px] bg-success-soft px-3.5 py-1 text-xs font-medium text-success">
              {pick('ໃຊ້ງານຟຣີ 100%', 'ใช้งานฟรี 100%', '100% Free to Use')}
            </span>
            <h2 className="font-google-display text-[32px] sm:text-[44px] font-normal tracking-[-0.5px] text-ink">
              {pick('ເລີ່ມໃຊ້ງານໄດ້ຟຣີ ບໍ່ມີຄ່າລາຍເດືອນ', 'เริ่มต้นใช้งานฟรี ไม่มีค่ารายเดือน', 'Free to Use. Zero Monthly Subscription.')}
            </h2>
            <p className="mx-auto max-w-[640px] text-base text-ink-muted">
              {pick(
                'ດາວໂຫຼດຕິດຕັ້ງໃຊ້ງານໜ້າຮ້ານໄດ້ຄົບທຸກຟັງຊັນທັນທີ ໂດຍບໍ່ຕ້ອງຜູກບັດເຄຣດິດ ແລະ ບໍ່ລັອກຂໍ້ມູນຮ້ານຂອງທ່ານ',
                'ดาวน์โหลดติดตั้งใช้งานหน้าร้านได้ครบทุกฟังก์ชันทันที โดยไม่ต้องผูกบัตรเครดิตและไม่ล็อกข้อมูลร้านของคุณ',
                'Download and run every POS, warehouse, BOM, KDS, and QR ordering feature right away — no credit card required.'
              )}
            </p>
          </div>

          <div className="mt-8 grid grid-cols-1 md:grid-cols-2 gap-6 text-left">
            <div className="rounded-[4px] border-2 border-primary bg-canvas p-6 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <span className="font-google-display text-lg font-medium text-ink">
                  {pick('RUBE POS Desktop (ອອບໄລນ໌)', 'RUBE POS Desktop (ออฟไลน์)', 'RUBE POS Desktop (Offline)')}
                </span>
                <span className="shrink-0 whitespace-nowrap rounded-[48px] bg-primary-soft px-3 py-1 font-google-display text-xs font-medium text-primary-dark">
                  {pick('ໃຊ້ງານຟຣີ', 'ใช้งานฟรี', 'Free')}
                </span>
              </div>
              <div className="font-google-display text-[34px] font-normal text-ink">
                {pick('ໃຊ້ງານຟຣີ', 'ใช้งานฟรี', 'Free')}
              </div>
              <ul className="space-y-2.5 text-sm text-ink-soft">
                {[
                  pick('ຄົບທັງ 3 ໂໝດ: Retail, Hospitality, Hybrid', 'ครบทั้ง 3 โหมด: Retail, Hospitality, Hybrid', 'All 3 modes: Retail, Hospitality, Hybrid'),
                  pick('ສາງສິນຄ້າ, Landed Cost, ສູດ BOM, ຈໍຄົວ KDS', 'คลังสินค้า, Landed Cost, สูตร BOM, จอครัว KDS', 'Warehouse, Landed Cost, Multi-Level BOM & KDS'),
                  pick('ສັ່ງອາຫານ QR/NFC ໃນວົງ LAN + Brand Studio', 'สั่งอาหาร QR/NFC ในวง LAN + Brand Studio', 'Local LAN QR/NFC Table Ordering + Brand Studio'),
                  pick('ສຳຮອງຂໍ້ມູນເຂົ້າລະຫັດ AES-256 ລົງ USB + Ed25519 Auto-Update', 'สำรองข้อมูลเข้ารหัส AES-256 ลง USB + Ed25519 Auto-Update', 'AES-256 USB backups + Ed25519 verified Auto-Update'),
                ].map((item) => (
                  <li key={item} className="flex items-start gap-2">
                    <Check className="h-4 w-4 text-primary shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
              <div className="pt-2">
                <a
                  href="/download"
                  onClick={(e) => navClick(e, '/download')}
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-[48px] bg-primary px-5 font-google-display text-sm font-medium text-white hover:bg-primary-hover"
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  <span>{pick('ໄປໜ້າດາວໂຫຼດຟຣີ', 'ไปหน้าดาวน์โหลดฟรี', 'Go to Free Download')}</span>
                </a>
              </div>
            </div>

            <div className="rounded-[4px] border border-hairline bg-canvas p-6 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <span className="font-google-display text-lg font-medium text-ink">
                  {pick('Owner Companion PWA + FCM', 'Owner Companion PWA + FCM', 'Owner Companion PWA + FCM')}
                </span>
                <span className="shrink-0 whitespace-nowrap rounded-[48px] bg-surface-2 px-3 py-1 font-google-display text-xs font-medium text-ink-soft">
                  {pick('ໃຊ້ງານຟຣີ · Opt-In', 'ใช้งานฟรี · Opt-In', 'Free · Opt-In')}
                </span>
              </div>
              <div className="font-google-display text-[34px] font-normal text-ink">
                {pick('ໃຊ້ງານຟຣີ', 'ใช้งานฟรี', 'Free')}
              </div>
              <ul className="space-y-2.5 text-sm text-ink-soft">
                {[
                  pick('ເຊື່ອມຕໍ່ດ້ວຍ QR 6 ຫຼັກ (ປິດໄວ້ເປັນຄ່າເລີ່ມຕົ້ນ)', 'เชื่อมต่อด้วย QR 6 หลัก (ปิดเป็นค่าเริ่มต้น)', '6-digit QR pairing (disabled by default)'),
                  pick('ແຈ້ງເຕືອນມືຖືທັນທີ: ຍົກເລີກບິນ, ປິດກະ, ສະຕັອກຕ່ຳ, UPS', 'แจ้งเตือนมือถือทันที: ยกเลิกบิล, ปิดกะ, สต็อกต่ำ, UPS', 'Instant FCM alerts: Voids, Z-Report, Low Stock, UPS'),
                  pick('ເບິ່ງຍອດຂາຍຫຼາຍສາຂາໃນບັນຊີດຽວ (Read-Only 100%)', 'ดูยอดขายหลายสาขาในบัญชีเดียว (Read-Only 100%)', 'Multi-store Read-Only dashboard in one account'),
                  pick('ລັອກອິນດ້ວຍ Google ຫຼື ອີເມວ + ຊ່ອນຍອດໜ້າຈໍລັອກໄດ້', 'ล็อกอินด้วย Google หรืออีเมล + ซ่อนยอดหน้าจอล็อกได้', 'Google or Email sign-in + lock-screen amount privacy'),
                ].map((item) => (
                  <li key={item} className="flex items-start gap-2">
                    <Check className="h-4 w-4 text-primary shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
              <div className="pt-2">
                <a
                  href="/owner"
                  onClick={(e) => navClick(e, '/owner')}
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-[48px] border border-hairline bg-canvas px-5 font-google-display text-sm font-medium text-primary hover:border-primary hover:bg-primary-soft/40"
                >
                  <Smartphone className="h-4 w-4" aria-hidden="true" />
                  <span>{pick('ເປີດ Owner Companion PWA', 'เปิด Owner Companion PWA', 'Open Owner Companion PWA')}</span>
                </a>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* =================================================================== */}
      {/* 6. SOFT-BLUE (#e8f0fe) EMAIL CONTACT & DOCS CTA BAND                */}
      {/* =================================================================== */}
      <section className="mx-auto max-w-[1280px] px-4 sm:px-6 pb-20">
        <div className="rounded-[8px] bg-primary-soft px-6 sm:px-12 py-10 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-6">
          <div className="space-y-2 max-w-[660px]">
            <div className="inline-flex items-center gap-2 text-xs font-medium text-primary-dark">
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              <span>{pick('ພ້ອມຊ່ວຍເຫຼືອການຕິດຕັ້ງ', 'พร้อมช่วยเหลือการติดตั้ง', 'Ready to help you get started')}</span>
            </div>
            <h2 className="font-google-display text-2xl sm:text-3xl font-normal text-ink">
              {pick(
                'ຕ້ອງການສອບຖາມ ຫຼື ຄຳແນະນຳການຕິດຕັ້ງໜ້າຮ້ານ?',
                'ต้องการสอบถามหรือขอคำแนะนำการติดตั้งหน้าร้าน?',
                'Have questions about store setup or hardware?'
              )}
            </h2>
            <p className="text-sm sm:text-base text-ink-soft">
              {pick(
                'ຕິດຕໍ່ທີມງານຜ່ານອີເມວໄດ້ໂດຍກົງ ຫຼື ອ່ານຄູ່ມືຕິດຕັ້ງ & ຄວາມປອດໄພຄົບທຸກຂັ້ນຕອນ',
                'ติดต่อทีมงานทางอีเมลได้โดยตรง หรืออ่านคู่มือการติดตั้งและความปลอดภัยครบทุกขั้นตอน',
                'Email us directly or browse the complete installation and security documentation.'
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <a
              href={`mailto:${CONTACT_EMAIL}`}
              className="inline-flex h-[48px] items-center gap-2 rounded-[48px] bg-canvas px-6 font-google-display text-sm font-medium text-primary border border-hairline hover:border-primary"
            >
              <Mail className="h-4 w-4" aria-hidden="true" />
              <span>{CONTACT_EMAIL}</span>
            </a>
            <a
              href="/docs"
              onClick={(e) => navClick(e, '/docs')}
              className="inline-flex h-[48px] items-center gap-2 rounded-[48px] bg-primary px-6 font-google-display text-sm font-medium text-white hover:bg-primary-hover"
            >
              <span>{pick('ອ່ານຄູ່ມື', 'อ่านคู่มือ', 'Read Docs')}</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </a>
          </div>
        </div>
      </section>
    </div>
  );
};
