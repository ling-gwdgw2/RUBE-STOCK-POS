import React from 'react';
import {
  ArrowRight,
  Barcode,
  Bell,
  Check,
  CheckCircle2,
  ChevronDown,
  Download,
  Mail,
  MinusCircle,
  Monitor,
  Printer,
  QrCode,
  ShieldCheck,
  Smartphone,
  Store,
  Utensils,
  WifiOff,
  Wrench,
  Zap,
} from 'lucide-react';
import { usePortalI18n } from '../i18n/portal-i18n.tsx';
import { CONTACT_EMAIL } from '../lib/portal-config.ts';
import { RubeFourColorMark, type PortalRoute } from '../components/PortalHeaderFooter.tsx';
import { BUTTON_BASE, BUTTON_VARIANTS, ScreenshotPicture } from '../components/ui.tsx';

interface HomePageProps {
  onNavigate: (route: PortalRoute, hash?: string) => void;
}

export const HomePage: React.FC<HomePageProps> = ({ onNavigate }) => {
  const { locale, pick } = usePortalI18n();

  const navClick = (
    e: React.MouseEvent<HTMLAnchorElement>,
    route: PortalRoute,
    hash?: string
  ) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onNavigate(route, hash);
  };

  const zeroPriceDisplay = locale === 'lo' ? '0 ₭' : locale === 'th' ? '฿0' : '$0';

  const businessModes: ReadonlyArray<{
    id: string;
    icon: React.ComponentType<{ className?: string }>;
    badge: string;
    title: string;
    desc: string;
    screenshot: 'pos-register-lao' | 'settings-brand-studio' | 'settings-cloud-qr';
    alt: string;
  }> = [
    {
      id: 'retail',
      icon: Barcode,
      badge: pick('ຮ້ານຂາຍຍ່ອຍ & ມິນິມາດ', 'ร้านค้าปลีกและมินิมาร์ท', 'Retail & Minimart'),
      title: pick('ຍິງບາໂຄດໄວ ຄິດເງິນຄ່ອງ', 'สแกนบาร์โค้ดไว คิดเงินไม่สะดุด', 'Fast Checkout & Smart Stock'),
      desc: pick(
        'ຍິງບາໂຄດໄດ້ທັນທີບໍ່ຕ້ອງສະຫຼັບພາສາແປ້ນພິມ ຮອງຮັບປ້າຍຊັ່ງນ້ຳໜັກຂອງສົດ ແລະ ພິມສະຕິກເກີບາໂຄດຕິດສິນຄ້າໄດ້ເລີຍ',
        'สแกนบาร์โค้ดได้ทันทีไม่ต้องสลับภาษาแป้นพิมพ์ รองรับป้ายน้ำหนักตราชั่งของสด และพิมพ์สติกเกอร์บาร์โค้ดติดสินค้าได้ในตัว',
        'Instant barcode scanning immune to Thai/Lao keyboard layouts, fresh weight-scale labels, and built-in barcode sticker printing.'
      ),
      screenshot: 'pos-register-lao',
      alt: pick('ໜ້າຈໍຂາຍໜ້າຮ້ານ RUBE POS', 'หน้าจอขายหน้าร้าน RUBE POS', 'RUBE POS retail checkout screen'),
    },
    {
      id: 'hospitality',
      icon: Utensils,
      badge: pick('ຄາເຟ່ & ຮ້ານອາຫານ', 'คาเฟ่และร้านอาหาร', 'Café & Restaurant'),
      title: pick('ຕັດສູດອັດຕະໂນມັດ & ສັ່ງອາຫານທີ່ໂຕະ', 'ตัดสต็อกตามสูตร & สั่งอาหารที่โต๊ะ', 'Recipe Stock & Table QR Ordering'),
      desc: pick(
        'ຕັດວັດຖຸດິບຕາມສູດເຄື່ອງດື່ມ/ອາຫານອັດຕະໂນມັດ ສົ່ງອໍເດີ້ຂຶ້ນຈໍຄົວ ລູກຄ້າສະແກນສັ່ງທີ່ໂຕະໄດ້ເຖິງບໍ່ມີເນັດ ພ້ອມແຕ່ງໜ້າເມນູໃຫ້ເຂົ້າກັບຮ້ານ',
        'ตัดสต็อกวัตถุดิบตามสูตรอาหารอัตโนมัติ ส่งออเดอร์ขึ้นจอครัว ลูกค้าสแกนสั่งที่โต๊ะได้แม้ไม่มีเน็ต พร้อมตกแต่งหน้าเมนูให้เข้ากับสไตล์ร้าน',
        'Automatic ingredient recipe deduction, live kitchen display, offline in-store QR/NFC table ordering, and customizable menu themes.'
      ),
      screenshot: 'settings-brand-studio',
      alt: pick('ໜ້າປັບແຕ່ງເມນູ QR ຕາມສີຮ້ານ', 'หน้าตกแต่งธีมเมนู QR ของร้าน', 'In-store QR menu theme designer'),
    },
    {
      id: 'hybrid',
      icon: Store,
      badge: pick('ຮ້ານປະສົມ + ແອັບເຈົ້າຂອງຮ້ານ', 'ร้านแบบผสม + แอปเจ้าของร้าน', 'All-in-One + Owner Mobile'),
      title: pick('ຄົບທັງໜ້າຮ້ານ ຄົວ ແລະ ມືຖືເຈົ້າຂອງ', 'คุมครบทั้งหน้าร้าน คลัง และมือถือคุณ', 'Full Store + Live Mobile Alerts'),
      desc: pick(
        'ເປີດໃຊ້ງານໄດ້ທຸກຄວາມສາມາດໃນໂປຣແກຣມດຽວ ສະແກນ QR ເຊື່ອມຕໍ່ມືຖືໃນ 10 ວິນາທີ ເພື່ອເບິ່ງຍອດຂາຍ ແລະ ຮັບແຈ້ງເຕືອນເມື່ອມີການຍົກເລີກບິນ',
        'ใช้งานได้ครบทุกฟังก์ชันในโปรแกรมเดียว สแกน QR เชื่อมต่อมือถือเจ้าของร้านใน 10 วินาที เพื่อเช็กยอดขายและรับแจ้งเตือนเมื่อมีการยกเลิกบิลหรือปิดกะ',
        'Combine retail and dining in one app, then pair your phone with a 6-digit QR in 10 seconds for live sales and void/shift alerts.'
      ),
      screenshot: 'settings-cloud-qr',
      alt: pick('ໜ້າຈັບຄູ່ QR 6 ຫຼັກເຂົ້າມືຖືເຈົ້າຂອງຮ້ານ', 'หน้าสแกน QR 6 หลักเชื่อมต่อมือถือเจ้าของร้าน', '6-digit QR pairing screen for owner mobile alerts'),
    },
  ];

  const comparisons = [
    {
      label: pick('ເມື່ອອິນເຕີເນັດໜ້າຮ້ານດັບ', 'เมื่ออินเทอร์เน็ตหน้าร้านดับ', 'When store Wi-Fi goes down'),
      rube: pick(
        'ຂາຍຕໍ່ໄດ້ປົກກະຕິ 100% ພໍເນັດກັບມາຄ່ອຍສົ່ງຍອດແຈ້ງເຕືອນເຂົ້າມືຖືອັດຕະໂນມັດ',
        'ขายต่อได้ปกติ 100% พอเน็ตกลับมาค่อยส่งยอดแจ้งเตือนเข้ามือถือให้อัตโนมัติ',
        'Keep selling 100% uninterrupted; mobile summaries sync automatically once Wi-Fi returns.'
      ),
      cloud: pick(
        'ໜ້າຈໍຄ້າງ ເຂົ້າລະບົບບໍ່ໄດ້ ຫຼື ຕັດສະຕັອກຜິດພາດ',
        'หน้าจอค้าง ล็อกอินไม่ได้ หรือตัดสต็อกไม่ได้จนต้องจดมือ',
        'Checkout stalls, login fails, or inventory goes out of sync.'
      ),
    },
    {
      label: pick('ຄວາມປອດໄພຂໍ້ມູນ & ລາຄາໜ້າຮ້ານ', 'ความปลอดภัยข้อมูลและราคาสินค้า', 'Data privacy & price protection'),
      rube: pick(
        'ຂໍ້ມູນຢູ່ໃນເຄື່ອງຮ້ານທ່ານເອງ ບໍ່ບັງຄັບຕໍ່ເນັດ ບໍ່ມີໃຜຈາກພາຍນອກແກ້ລາຄາ ຫຼື ປ່ຽນ QR ຮັບເງິນໄດ້',
        'ข้อมูลอยู่ในเครื่องร้านคุณเอง ไม่บังคับต่อเน็ต ไม่มีใครจากภายนอกสั่งแก้ราคาหรือเปลี่ยน QR รับเงินได้',
        'All records stay safely on your store PC; nothing external can alter prices or payment QR codes.'
      ),
      cloud: pick(
        'ຂໍ້ມູນຢູ່ເຊີບເວີຄົນອື່ນ ຖ້າບັນຊີຫຼຸດອາດຖືກແກ້ລາຄາ ຫຼື QR ໄດ້',
        'ข้อมูลอยู่บนเซิร์ฟเวอร์ภายนอก หากระบบล่มหรือถูกเจาะอาจกระทบหน้าร้าน',
        'Relies on external servers where outages or breaches can disrupt counter sales.'
      ),
    },
    {
      label: pick('ຄ່າໃຊ້ຈ່າຍລາຍເດືອນ', 'ค่าบริการรายเดือน', 'Monthly subscription cost'),
      rube: pick(
        'ໃຊ້ງານຟຣີຕະຫຼອດຊີບ ບໍ່ຈຳກັດບິນ ບໍ່ລັອກຂໍ້ມູນ',
        'ใช้งานฟรีตลอดชีพ ไม่จำกัดจำนวนบิล และไม่ล็อกข้อมูลร้าน',
        'Free forever with unlimited receipts and zero vendor lock-in.'
      ),
      cloud: pick(
        'ຕ້ອງຈ່າຍຄ່າເຊົ່າລາຍເດືອນຕະຫຼອດໄປ ຍິ່ງເພີ່ມເຄື່ອງຍິ່ງແພງ',
        'เสียค่าเช่ารายเดือนตลอดไป เพิ่มเครื่องหรือสาขาก็ยิ่งจ่ายเพิ่ม',
        'Ongoing monthly subscription fees for every terminal.'
      ),
    },
    {
      label: pick('ເບິ່ງຍອດຂາຍຜ່ານມືຖືເຈົ້າຂອງຮ້ານ', 'ดูยอดขายและแจ้งเตือนผ่านมือถือ', 'Owner mobile alerts'),
      rube: pick(
        'ເປີດເບິ່ງເທິງ iPhone & Android ໄດ້ຟຣີທັນທີ ພ້ອມຕັ້ງຊ່ອນຕົວເລກຍອດເງິນເທິງໜ້າຈໍລັອກໄດ້',
        'เปิดดูยอดและรับแจ้งเตือนบน iPhone และ Android ได้ฟรีทันที พร้อมซ่อนตัวเลขบนหน้าจอล็อกได้',
        'Included free on iPhone & Android with optional lock-screen amount privacy.'
      ),
      cloud: pick(
        'ມັກຕ້ອງອັບເກຣດແພັກເກັດ Pro ທີ່ແພງຂຶ້ນ',
        'มักต้องอัปเกรดเป็นแพ็กเกจ Pro ที่ราคาสูงกว่า',
        'Usually locked behind expensive paid Pro tiers.'
      ),
    },
  ];

  const hardwareItems = [
    {
      icon: Monitor,
      title: pick('ຄອມພິວເຕີ Windows ທົ່ວໄປ', 'คอมพิวเตอร์ Windows ทั่วไป', 'Standard Windows PCs'),
      desc: pick(
        'ໃຊ້ໄດ້ກັບຄອມ Windows 10 ຫຼື 11 ທົ່ວໄປ (RAM 4 GB ຂຶ້ນໄປ) ພ້ອມຮອງຮັບຈໍສຳຜັດ',
        'ใช้ได้กับคอมพิวเตอร์หรือโน้ตบุ๊ก Windows 10 และ 11 ทั่วไป (RAM 4 GB ขึ้นไป) รองรับจอสัมผัส',
        'Runs smoothly on everyday Windows 10 or 11 PCs (4 GB+ RAM) and touchscreens.'
      ),
    },
    {
      icon: Printer,
      title: pick('ເຄື່ອງພິມໃບບິນ & ສະຕິກເກີ', 'เครื่องพิมพ์ใบเสร็จและบาร์โค้ด', 'Receipt & Label Printers'),
      desc: pick(
        'ໃຊ້ໄດ້ກັບເຄື່ອງພິມຄວາມຮ້ອນ 80mm / 58mm ທຸກຍີ່ຫໍ້ (ທັງສາຍ USB ແລະ LAN), ເດັ້ງລິ້ນຊັກອັດຕະໂນມັດ ແລະ ພິມສະຕິກເກີບາໂຄດ',
        'รองรับเครื่องพิมพ์ใบเสร็จ 80mm / 58mm ทุกรุ่น (ทั้งเสียบสาย USB และสาย LAN), ลิ้นชักเก็บเงินเด้งอัตโนมัติ และพิมพ์สติกเกอร์บาร์โค้ด',
        'Works with standard 80mm/58mm USB & LAN thermal printers, auto cash drawers, and barcode label printers.'
      ),
    },
    {
      icon: Barcode,
      title: pick('ເຄື່ອງຍິງບາໂຄດ & ຊິງຊັ່ງຂອງສົດ', 'เครื่องยิงบาร์โค้ดและตราชั่งของสด', 'Barcode Scanners & Fresh Scales'),
      desc: pick(
        'ສຽບສາຍ USB ຫຼື ຕໍ່ Bluetooth ແລ້ວຍິງໄດ້ເລີຍ ບໍ່ຕ້ອງກົດປ່ຽນພາສາແປ້ນພິມ ພ້ອມອ່ານປ້າຍນ້ຳໜັກຂອງສົດ',
        'เสียบสาย USB หรือต่อ Bluetooth แล้วยิงได้ทันที ไม่ต้องคอยสลับภาษาแป้นพิมพ์ พร้อมอ่านป้ายบาร์โค้ดตราชั่งของสด',
        'Plug-and-play USB/Bluetooth scanners with automatic keyboard-language protection and fresh weight-scale labels.'
      ),
    },
    {
      icon: QrCode,
      title: pick('ຈໍຄົວ & ລູກຄ້າສະແກນສັ່ງທີ່ໂຕະ', 'จอครัวและลูกค้าสแกนสั่งที่โต๊ะ', 'Kitchen Display & Table QR'),
      desc: pick(
        'ໃຊ້ແທັບເລັດ ຫຼື ມືຖືເຄື່ອງໃດກໍໄດ້ຜ່ານ Wi-Fi ໃນຮ້ານ ເປີດເວັບໄດ້ທັນທີບໍ່ຕ້ອງລົງແອັບເພີ່ມ',
        'ใช้แท็บเล็ตหรือมือถือที่มีอยู่แล้วเปิดผ่าน Wi-Fi ในร้านได้ทันที ไม่ต้องลงแอปเพิ่ม รองรับทั้งสแกน QR และแตะป้าย NFC',
        'Use any existing tablet or phone over store Wi-Fi — no app install required for kitchen screens or guest table ordering.'
      ),
    },
    {
      icon: Zap,
      title: pick('ປ້ອງກັນໄຟດັບ & ສຳຮອງລົງແຟລຊໄດຣຟ໌', 'ป้องกันไฟดับและสำรองข้อมูลลง USB', 'Power-Loss Protection & USB Backup'),
      desc: pick(
        'ເມື່ອໄຟດັບລະບົບຊ່ວຍບັນທຶກຂໍ້ມູນຢ່າງປອດໄພກ່ອນເຄື່ອງປິດ ແລະ ສຽບແຟລຊໄດຣຟ໌ສຳຮອງຍ້ອນຫຼັງໄດ້ອັດຕະໂນມັດ 14 ກະ',
        'เมื่อไฟดับระบบช่วยบันทึกข้อมูลปลอดภัยก่อนเครื่องดับ พร้อมสำรองข้อมูลแบบเข้ารหัสลงแฟลชไดรฟ์อัตโนมัติย้อนหลัง 14 กะ',
        'Safely flushes records during UPS power outages and rotates 14 shifts of encrypted backups onto any USB drive.'
      ),
    },
    {
      icon: Bell,
      title: pick('ມືຖືເຈົ້າຂອງຮ້ານ (iPhone & Android)', 'มือถือเจ้าของร้าน (iPhone & Android)', 'Owner Phone Alerts (iOS & Android)'),
      desc: pick(
        'ເປີດເບິ່ງຍອດຂາຍປະຈຳວັນ ແລະ ຮັບແຈ້ງເຕືອນເທິງ iPhone ຫຼື Android ໄດ້ເລີຍ ບໍ່ຕ້ອງໂຫຼດແອັບຈາກ Store',
        'เปิดดูยอดขายประจำวันและรับแจ้งเตือนบน iPhone หรือ Android ได้ทันที ใช้งานง่ายเหมือนแอปจริงโดยไม่ต้องโหลดจาก Store',
        'Check daily sales and get instant push alerts on iPhone and Android straight from your home screen.'
      ),
    },
  ];

  return (
    <div className="bg-canvas text-ink">
      {/* =================================================================== */}
      {/* 1. OBSIDIAN HERO BAND WITH SUBTLE RADIAL SPOTLIGHT                  */}
      {/* =================================================================== */}
      <section className="relative overflow-x-clip bg-hero text-white">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(62%_55%_at_76%_36%,rgba(26,115,232,0.24),transparent_72%)]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-gradient-to-r from-transparent via-white/15 to-transparent"
        />

        <div className="relative mx-auto max-w-[1280px] px-4 sm:px-6 py-16 sm:py-20 lg:py-24">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
            <div className="lg:col-span-6 space-y-6">
              <div className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[0.08] px-3.5 py-1.5 text-xs font-medium text-white/95 backdrop-blur-xs">
                <WifiOff className="h-3.5 w-3.5 text-primary-on-dark shrink-0" aria-hidden="true" />
                <span>
                  {pick(
                    'ຂາຍໄດ້ແມ້ເນັດດັບ 100% · ຕິດຕັ້ງງ່າຍໃນ 1 ນາທີ · ໃຊ້ງານຟຣີ',
                    'ขายได้แม้เน็ตดับ 100% · ติดตั้งง่ายใน 1 นาที · ใช้งานฟรี',
                    'Works 100% Offline · 1-Minute Windows Setup · Free Forever'
                  )}
                </span>
              </div>

              <h1 className="heading-hero text-white">
                {pick(
                  'ໂປຣແກຣມຂາຍໜ້າຮ້ານ & ຄຸມສະຕັອກ ທີ່ຂາຍໄດ້ຕະຫຼອດ ເຖິງແມ່ນອິນເຕີເນັດຈະດັບ',
                  'โปรแกรมขายหน้าร้านและคุมสต็อก ที่ขายต่อได้ตลอด แม้อินเทอร์เน็ตจะดับ',
                  'The POS & Inventory App That Keeps Selling Even When Wi-Fi Drops'
                )}
              </h1>

              <p className="text-base sm:text-lg leading-relaxed text-white/80 max-w-[540px]">
                {pick(
                  'ອອກແບບມາເພື່ອຮ້ານຄ້າປີກ, ຄາເຟ່ ແລະ ຮ້ານອາຫານໃນ ສປປ.ລາວ ແລະ ໄທ — ຮອງຮັບເງິນກີບ/ບາດ, ສະແກນຈ່າຍ LAOQR/PromptPay, ລູກຄ້າສະແກນສັ່ງອາຫານທີ່ໂຕະ ພ້ອມເບິ່ງຍອດຂາຍຜ່ານມືຖືເຈົ້າຂອງຮ້ານ',
                  'ออกแบบเพื่อร้านค้าปลีก คาเฟ่ และร้านอาหารในไทยและลาว — รองรับเงินบาท/กีบ, สแกนจ่าย PromptPay/LAOQR, ลูกค้าสแกนสั่งที่โต๊ะได้ทันที พร้อมดูยอดขายและรับแจ้งเตือนผ่านมือถือเจ้าของร้าน',
                  'Built for shops, cafés, and restaurants in Laos & Thailand — LAK/THB billing, LAOQR/PromptPay, instant table QR ordering, and optional mobile sales alerts for owners.'
                )}
              </p>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <a
                  href="/download"
                  onClick={(e) => navClick(e, '/download')}
                  className={`${BUTTON_BASE} ${BUTTON_VARIANTS.primaryLarge} focus-visible:outline-white`}
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {pick(
                      'ດາວໂຫຼດຟຣີ (ສຳລັບຄອມ Windows)',
                      'ดาวน์โหลดฟรี (สำหรับคอม Windows)',
                      'Download Free for Windows'
                    )}
                  </span>
                </a>
                <a
                  href="/owner"
                  onClick={(e) => navClick(e, '/owner')}
                  className={`${BUTTON_BASE} ${BUTTON_VARIANTS.ghostOnDark} focus-visible:outline-white`}
                >
                  <Smartphone className="h-4 w-4" aria-hidden="true" />
                  <span>{pick('ເບິ່ງຍອດຂາຍຜ່ານມືຖື', 'ดูยอดขายผ่านมือถือ', 'Owner Mobile View')}</span>
                </a>
              </div>

              <div className="pt-2 flex flex-wrap items-center gap-x-6 gap-y-2.5 text-xs text-white/75">
                <span className="inline-flex items-center gap-1.5">
                  <Check className="h-3.5 w-3.5 text-primary-on-dark shrink-0" aria-hidden="true" />
                  {pick('ບໍ່ມີຄ່າລາຍເດືອນ ບໍ່ມີຄ່າແອບແຝງ', 'ไม่มีค่ารายเดือน ไม่มีค่าแอบแฝง', 'No monthly fee or hidden limits')}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Check className="h-3.5 w-3.5 text-primary-on-dark shrink-0" aria-hidden="true" />
                  {pick('ຂໍ້ມູນຍອດຂາຍຢູ່ໃນເຄື່ອງຮ້ານທ່ານ 100%', 'ข้อมูลยอดขายเก็บปลอดภัยในเครื่องร้านคุณเอง', '100% private data on your store PC')}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Check className="h-3.5 w-3.5 text-primary-on-dark shrink-0" aria-hidden="true" />
                  {pick('ອັບເດດປອດໄພ ກວດສອບໄຟລ໌ແທ້ອັດຕະໂນມັດ', 'อัปเดตปลอดภัย ตรวจไฟล์แท้ให้อัตโนมัติ', 'Verified tamper-proof updates')}
                </span>
              </div>
            </div>

            <div className="lg:col-span-6">
              <figure className="rounded-2xl border border-white/15 bg-white/[0.04] p-2.5 shadow-[0_24px_80px_-16px_rgba(0,0,0,0.8)] ring-1 ring-inset ring-white/10">
                <div className="overflow-hidden rounded-xl border border-white/10 bg-canvas">
                  <ScreenshotPicture
                    name="pos-register-lao"
                    priority
                    alt={pick(
                      'ໜ້າຈໍຂາຍໜ້າຮ້ານ RUBE POS ພ້ອມລາຍການສິນຄ້າ ແລະ ປຸ່ມຄິດເງິນໄວ',
                      'หน้าจอขายหน้าร้าน RUBE POS พร้อมรายการสินค้าและปุ่มคิดเงินไว',
                      'RUBE POS live checkout screen with products, barcode bar, and quick tender buttons'
                    )}
                    className="w-full h-auto block"
                  />
                </div>
                <figcaption className="px-2 pt-3 pb-1 text-xs text-white/70 flex flex-wrap items-center justify-between gap-2">
                  <span>
                    {pick(
                      'ໜ້າຈໍຂາຍຈິງຂອງ RUBE POS v3.3.1 · Windows',
                      'หน้าจอขายจริงของ RUBE POS v3.3.1 · Windows',
                      'Actual RUBE POS v3.3.1 screen · Windows Desktop'
                    )}
                  </span>
                  <span className="tabular-nums-google text-white/85">ລາວ · ไทย · EN</span>
                </figcaption>
              </figure>
            </div>
          </div>
        </div>
      </section>

      {/* =================================================================== */}
      {/* 2. THREE BUSINESS MODES SHOWCASE                                    */}
      {/* =================================================================== */}
      <section className="mx-auto max-w-[1280px] px-4 sm:px-6 py-16 sm:py-20 lg:py-24">
        <div className="max-w-[720px] space-y-3">
          <h2 className="heading-section text-ink">
            {pick(
              'ໜຶ່ງໂປຣແກຣມ ປັບໄດ້ 3 ຮູບແບບຮ້ານຄ້າ',
              'หนึ่งโปรแกรม ปรับใช้งานได้ครบ 3 รูปแบบร้านค้า',
              'One App. Ready for Any Store Format.'
            )}
          </h2>
          <p className="text-base sm:text-lg text-ink-muted leading-relaxed">
            {pick(
              'ສະຫຼັບໂໝດຮ້ານຂາຍຍ່ອຍ, ຄາເຟ່/ຮ້ານອາຫານ ຫຼື ແບບປະສົມ ໄດ້ທັນທີໃນໂປຣແກຣມດຽວ ໂດຍບໍ່ຕ້ອງລົງໃໝ່ ແລະ ຂໍ້ມູນຍອດຂາຍບໍ່ສູນຫາຍ',
              'สลับโหมดค้าปลีก คาเฟ่/ร้านอาหาร หรือแบบผสมได้ทันทีในโปรแกรมเดียว โดยไม่ต้องลงใหม่และประวัติยอดขายไม่สูญหาย',
              'Switch effortlessly between Retail, Hospitality, or Hybrid at any time without reinstalling or losing sales history.'
            )}
          </p>
        </div>

        <div className="mt-10 grid grid-cols-1 md:grid-cols-3 gap-6">
          {businessModes.map((card) => {
            const Icon = card.icon;
            return (
              <article
                key={card.id}
                className="group flex flex-col rounded-2xl border border-hairline bg-canvas overflow-hidden shadow-2xs transition-[border-color,box-shadow,transform] duration-200 hover:border-primary/45 hover:shadow-md hover:-translate-y-0.5"
              >
                <div className="border-b border-hairline bg-surface-1 p-2.5">
                  <div className="aspect-[16/10] overflow-hidden rounded-xl border border-hairline/80 bg-canvas">
                    <ScreenshotPicture
                      name={card.screenshot}
                      alt={card.alt}
                      className="h-full w-full object-cover object-top transition-transform duration-300 group-hover:scale-[1.02]"
                    />
                  </div>
                </div>
                <div className="p-6 flex-1 flex flex-col gap-3">
                  <div className="inline-flex items-center gap-2 text-xs font-semibold text-primary-dark">
                    <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{card.badge}</span>
                  </div>
                  <h3 className="font-google-display text-xl font-semibold leading-snug text-ink">
                    {card.title}
                  </h3>
                  <p className="text-sm text-ink-muted leading-relaxed flex-1">{card.desc}</p>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {/* =================================================================== */}
      {/* 3. WHY RUBE POS WINS (RESPONSIVE CARDS ON MOBILE + TABLE ON MD+)    */}
      {/* =================================================================== */}
      <section className="border-y border-hairline bg-surface-1">
        <div className="mx-auto max-w-[1280px] px-4 sm:px-6 py-16 sm:py-20 lg:py-24">
          <div className="max-w-[740px] space-y-3 mb-10">
            <h2 className="heading-section text-ink">
              {pick(
                'ເປັນຫຍັງຮ້ານຄ້າຈຶ່ງໝັ້ນໃຈໃຊ້ RUBE POS ຫຼາຍກວ່າລະບົບ Cloud ທົ່ວໄປ?',
                'ทำไมร้านค้าถึงมั่นใจใช้ RUBE POS มากกว่าระบบ Cloud ทั่วไป?',
                'Why Store Owners Prefer RUBE POS Over Cloud-Only POS'
              )}
            </h2>
            <p className="text-base text-ink-muted leading-relaxed">
              {pick(
                'ໄດ້ທັງຄວາມໄວ ແລະ ຄວາມສະບາຍໃຈແບບຂາຍອອບໄລນ໌ 100% ພ້ອມຄວາມສະດວກໃນການເຊັກຍອດຂາຍເທິງມືຖືເມື່ອຕ້ອງການ',
                'ได้ทั้งความเร็วและความสบายใจแบบขายออฟไลน์ 100% พร้อมความสะดวกในการเช็กยอดขายบนมือถือได้ทุกเมื่อที่ต้องการ',
                'Zero-lag offline reliability at the counter paired with effortless optional mobile visibility for owners.'
              )}
            </p>
          </div>

          {/* Mobile Stacked Comparison Cards (< md) */}
          <div className="space-y-4 md:hidden">
            {comparisons.map((row) => (
              <div
                key={row.label}
                className="rounded-2xl border border-hairline bg-canvas p-5 space-y-3.5 shadow-2xs"
              >
                <h3 className="font-google-display text-base font-semibold text-ink">
                  {row.label}
                </h3>
                <div className="rounded-xl bg-primary-soft/55 border border-primary/20 p-3.5 space-y-1">
                  <div className="text-xs font-semibold text-primary-dark">RUBE POS</div>
                  <div className="flex items-start gap-2 text-sm text-ink">
                    <CheckCircle2 className="h-4 w-4 text-primary-dark shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{row.rube}</span>
                  </div>
                </div>
                <div className="rounded-xl bg-surface-1 p-3.5 space-y-1">
                  <div className="text-xs font-medium text-ink-muted">
                    {pick('Cloud POS ທົ່ວໄປ', 'Cloud POS ทั่วไป', 'Typical Cloud-Only POS')}
                  </div>
                  <div className="flex items-start gap-2 text-sm text-ink-muted">
                    <MinusCircle className="h-4 w-4 shrink-0 mt-0.5 opacity-70" aria-hidden="true" />
                    <span>{row.cloud}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* Desktop Comparison Table (md+) */}
          <div className="hidden md:block overflow-hidden rounded-2xl border border-hairline bg-canvas shadow-xs">
            <table className="w-full text-left border-collapse text-sm">
              <caption className="sr-only">
                {pick(
                  'ຕາຕະລາງປຽບທຽບ RUBE POS ກັບລະບົບ Cloud POS ທົ່ວໄປ',
                  'ตารางเปรียบเทียบ RUBE POS กับระบบ Cloud POS ทั่วไป',
                  'Comparison between RUBE POS and typical Cloud-Only POS systems'
                )}
              </caption>
              <thead>
                <tr className="border-b border-hairline text-xs font-semibold">
                  <th scope="col" className="w-[24%] bg-surface-1 px-6 py-4 text-ink-muted">
                    {pick('ສະຖານະການໜ້າຮ້ານ', 'สถานการณ์หน้าร้าน', 'Store Scenario')}
                  </th>
                  <th scope="col" className="w-[42%] bg-primary-soft/60 px-6 py-4 text-primary-dark">
                    RUBE POS v3.3.1
                  </th>
                  <th scope="col" className="w-[34%] bg-surface-1 px-6 py-4 text-ink-muted">
                    {pick('Cloud POS ທົ່ວໄປ', 'Cloud POS ทั่วไป', 'Typical Cloud-Only POS')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {comparisons.map((row) => (
                  <tr key={row.label} className="transition-colors hover:bg-surface-1/40">
                    <th scope="row" className="px-6 py-4.5 font-semibold text-ink align-top">
                      {row.label}
                    </th>
                    <td className="bg-primary-soft/20 px-6 py-4.5 text-ink font-medium align-top">
                      <span className="inline-flex items-start gap-2.5">
                        <CheckCircle2
                          className="h-4 w-4 text-primary-dark shrink-0 mt-0.5"
                          aria-hidden="true"
                        />
                        <span className="leading-relaxed">{row.rube}</span>
                      </span>
                    </td>
                    <td className="px-6 py-4.5 text-ink-muted align-top leading-relaxed">
                      {row.cloud}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* =================================================================== */}
      {/* 4. SUPPORTED STORE HARDWARE + PROGRESSIVE IT SPECS                  */}
      {/* =================================================================== */}
      <section className="mx-auto max-w-[1280px] px-4 sm:px-6 py-16 sm:py-20 lg:py-24">
        <div className="max-w-[720px] space-y-3 mb-10">
          <h2 className="heading-section text-ink">
            {pick('ໃຊ້ໄດ້ກັບອຸປະກອນໜ້າຮ້ານທີ່ທ່ານມີຢູ່ແລ້ວ', 'ใช้ได้กับอุปกรณ์หน้าร้านทั่วไป ไม่บังคับซื้อเครื่องใหม่', 'Works With Standard Store Hardware')}
          </h2>
          <p className="text-base text-ink-muted leading-relaxed">
            {pick(
              'ຮອງຮັບຄອມພິວເຕີ Windows ແລະ ອຸປະກອນ POS ມາດຕະຖານທົ່ວໄປ ໂດຍບໍ່ຜູກຂາດຍີ່ຫໍ້',
              'รองรับคอมพิวเตอร์ Windows และอุปกรณ์ POS มาตรฐานทั่วไปตามท้องตลาด ไม่ผูกขาดยี่ห้อ',
              'Plug in everyday Windows PCs and off-the-shelf POS peripherals — zero proprietary hardware lock-in.'
            )}
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {hardwareItems.map((hw) => {
            const Icon = hw.icon;
            return (
              <div
                key={hw.title}
                className="rounded-2xl border border-hairline bg-canvas p-6 space-y-3 shadow-2xs transition-[border-color,box-shadow] duration-200 hover:border-primary/40 hover:shadow-sm"
              >
                <div className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-primary-soft text-primary-dark">
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </div>
                <h3 className="font-google-display text-base font-semibold text-ink">{hw.title}</h3>
                <p className="text-sm text-ink-muted leading-relaxed">{hw.desc}</p>
              </div>
            );
          })}
        </div>

        {/* Progressive Disclosure for Technicians & IT Admins */}
        <div className="mt-6">
          <details className="group rounded-2xl border border-hairline bg-surface-1/75">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-5 py-3.5 text-xs sm:text-sm font-medium text-ink-soft hover:text-ink">
              <span className="inline-flex items-center gap-2">
                <Wrench className="h-4 w-4 text-primary-dark shrink-0" aria-hidden="true" />
                <span>
                  {pick(
                    'ສຳລັບຊ່າງ / ຝ່າຍ IT: ເບິ່ງສະເປັກພອດ ແລະ ໂປຣໂຕຄໍຮາດແວທັງໝົດ',
                    'สำหรับช่าง / ฝ่าย IT: ดูสเปกพอร์ตและโปรโตคอลฮาร์ดแวร์ทั้งหมด',
                    'For Technicians & IT: View detailed protocols & hardware specifications'
                  )}
                </span>
              </span>
              <ChevronDown
                className="h-4 w-4 text-ink-muted shrink-0 transition-transform duration-200 group-open:rotate-180"
                aria-hidden="true"
              />
            </summary>
            <div className="border-t border-hairline px-5 py-4 text-xs text-ink-soft space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                <div className="rounded-xl border border-hairline bg-canvas p-3">
                  <div className="font-semibold text-ink">Printers & Cash Drawer</div>
                  <p className="mt-1 text-ink-muted">
                    ESC/POS 80mm & 58mm (USB Windows Raw Spooler & LAN TCP :9100), RJ11 drawer kick, TSPL2 / ZPL II / A4 labels.
                  </p>
                </div>
                <div className="rounded-xl border border-hairline bg-canvas p-3">
                  <div className="font-semibold text-ink">Scanners, Scales & NFC</div>
                  <p className="mt-1 text-ink-muted">
                    USB/Bluetooth HID keyboard-immune parser, EAN-13 scale Prefix 20–29, NFC tags NTAG213/215/216, Local LAN QR port 4174.
                  </p>
                </div>
                <div className="rounded-xl border border-hairline bg-canvas p-3">
                  <div className="font-semibold text-ink">Database, UPS & Security</div>
                  <p className="mt-1 text-ink-muted">
                    Embedded SQLite WAL, USB-HID UPS auto-checkpoint, 14-shift AES-256 USB ring backup, DPAPI token sealing, Ed25519 signed updates.
                  </p>
                </div>
              </div>
              <div>
                <a
                  href="/docs#hardware"
                  onClick={(e) => navClick(e, '/docs', 'hardware')}
                  className="inline-flex items-center gap-1 font-medium text-primary-dark hover:underline"
                >
                  <span>
                    {pick('ອ່ານຄູ່ມືຕັ້ງຄ່າຮາດແວແບບລະອຽດ', 'อ่านคู่มือตั้งค่าอุปกรณ์แบบละเอียด', 'Read full hardware setup guide')}
                  </span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              </div>
            </div>
          </details>
        </div>
      </section>

      {/* =================================================================== */}
      {/* 5. FREE FOREVER PACKAGE SECTION (EQUAL-HEIGHT ALIGNED CARDS)        */}
      {/* =================================================================== */}
      <section className="border-t border-hairline bg-surface-1/50">
        <div className="mx-auto max-w-[1280px] px-4 sm:px-6 py-16 sm:py-20 lg:py-24">
          <div className="mx-auto max-w-[680px] text-center space-y-4">
            <div className="flex justify-center">
              <div className="inline-flex h-16 w-16 items-center justify-center rounded-2xl border border-hairline bg-canvas shadow-xs">
                <RubeFourColorMark size={38} />
              </div>
            </div>

            <span className="inline-flex items-center rounded-full bg-success-soft px-3.5 py-1 text-xs font-semibold text-success-ink">
              {pick('ໃຊ້ງານຟຣີ 100% ບໍ່ມີຂໍ້ຜູກມັດ', 'ใช้งานฟรี 100% ไม่มีข้อผูกมัด', '100% Free Forever')}
            </span>

            <h2 className="heading-section text-ink">
              {pick(
                'ເລີ່ມໃຊ້ງານໄດ້ຟຣີ ບໍ່ມີຄ່າລາຍເດືອນ',
                'เริ่มต้นใช้งานฟรี ไม่มีค่ารายเดือน',
                'Start Free. Zero Monthly Subscription.'
              )}
            </h2>

            <p className="text-base text-ink-muted leading-relaxed">
              {pick(
                'ດາວໂຫຼດຕິດຕັ້ງໃຊ້ງານໜ້າຮ້ານໄດ້ຄົບທຸກຟັງຊັນທັນທີ ໂດຍບໍ່ຕ້ອງຜູກບັດເຄຣດິດ ແລະ ບໍ່ຈຳກັດຈຳນວນບິນ',
                'ดาวน์โหลดติดตั้งใช้งานหน้าร้านได้ครบทุกฟังก์ชันทันที ไม่ต้องผูกบัตรเครดิต ไม่จำกัดจำนวนบิล และไม่ล็อกข้อมูลร้าน',
                'Download and use every POS, inventory, recipe, kitchen, and mobile alert feature right away — no credit card needed.'
              )}
            </p>
          </div>

          <div className="mx-auto mt-10 grid max-w-[980px] grid-cols-1 md:grid-cols-2 gap-6">
            {/* Desktop POS Card */}
            <div className="flex flex-col rounded-2xl border border-primary ring-1 ring-primary bg-canvas p-7 shadow-sm">
              <div className="flex items-start justify-between gap-2">
                <h3 className="font-google-display text-lg font-semibold text-ink">
                  {pick('ໂປຣແກຣມຂາຍໜ້າຮ້ານ (Windows)', 'โปรแกรมขายหน้าร้าน (Windows)', 'RUBE POS Desktop')}
                </h3>
                <span className="shrink-0 whitespace-nowrap rounded-full bg-primary-soft px-3 py-1 text-xs font-semibold text-primary-dark">
                  {pick('ແນະນຳ', 'แนะนำ', 'Recommended')}
                </span>
              </div>

              <div className="mt-4 flex items-baseline gap-2">
                <span className="font-google-display text-4xl font-semibold text-ink tabular-nums-google">
                  {zeroPriceDisplay}
                </span>
                <span className="text-sm text-ink-muted">
                  / {pick('ຕະຫຼອດຊີບ · ບໍ່ຈຳກັດບິນ', 'ตลอดชีพ · ไม่จำกัดบิล', 'forever · unlimited bills')}
                </span>
              </div>

              <ul className="mt-6 space-y-3 text-sm text-ink-soft flex-1">
                {[
                  pick('ຄົບທັງ 3 ໂໝດ: ຮ້ານຂາຍຍ່ອຍ, ຄາເຟ່/ຮ້ານອາຫານ ແລະ ແບບປະສົມ', 'ครบทั้ง 3 โหมด: ค้าปลีก, คาเฟ่/ร้านอาหาร และแบบผสม', 'All 3 store modes: Retail, Hospitality & Hybrid'),
                  pick('ຄຸມສະຕັອກສິນຄ້າ, ຄິດຕົ້ນທຶນນຳເຂົ້າ, ຕັດສູດອາຫານ ແລະ ຈໍຄົວ', 'คุมสต็อก, คำนวณต้นทุนสินค้า, ตัดสูตรวัตถุดิบ และจอรับออเดอร์ในครัว', 'Full inventory, costing, recipe deduction & kitchen display'),
                  pick('ລູກຄ້າສະແກນ QR/NFC ສັ່ງອາຫານທີ່ໂຕະ ພ້ອມແຕ່ງທີມເມນູໄດ້ເອງ', 'ลูกค้าสแกน QR/NFC สั่งอาหารที่โต๊ะได้แม้ไม่มีเน็ต พร้อมแต่งธีมเมนูเอง', 'Offline in-store QR/NFC table ordering & menu theme editor'),
                  pick('ສຳຮອງຂໍ້ມູນລົງແຟລຊໄດຣຟ໌ອັດຕະໂນມັດ & ອັບເດດເວີຊັນໃໝ່ປອດໄພ', 'สำรองข้อมูลลงแฟลชไดรฟ์อัตโนมัติ และอัปเดตเวอร์ชันใหม่อย่างปลอดภัย', 'Automated encrypted USB backups & verified safe updates'),
                ].map((item) => (
                  <li key={item} className="flex items-start gap-2.5">
                    <Check className="h-4 w-4 text-primary-dark shrink-0 mt-0.5" aria-hidden="true" />
                    <span className="leading-relaxed">{item}</span>
                  </li>
                ))}
              </ul>

              <div className="mt-auto pt-6">
                <a
                  href="/download"
                  onClick={(e) => navClick(e, '/download')}
                  className={`${BUTTON_BASE} ${BUTTON_VARIANTS.primary} min-h-12 w-full px-5 py-3 text-sm`}
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  <span>{pick('ໄປໜ້າດາວໂຫຼດຟຣີ', 'ไปหน้าดาวน์โหลดฟรี', 'Go to Free Download')}</span>
                </a>
              </div>
            </div>

            {/* Owner Mobile Card */}
            <div className="flex flex-col rounded-2xl border border-hairline bg-canvas p-7 shadow-2xs">
              <div className="flex items-start justify-between gap-2">
                <h3 className="font-google-display text-lg font-semibold text-ink">
                  {pick('ແອັບເບິ່ງຍອດມືຖືເຈົ້າຂອງຮ້ານ', 'แอปดูยอดขายมือถือเจ้าของร้าน', 'Owner Mobile Dashboard')}
                </h3>
                <span className="shrink-0 whitespace-nowrap rounded-full bg-surface-2 px-3 py-1 text-xs font-semibold text-ink-soft">
                  {pick('ເລືອກເປີດໃຊ້ເສີມໄດ້', 'เปิดใช้เสริมได้', 'Optional')}
                </span>
              </div>

              <div className="mt-4 flex items-baseline gap-2">
                <span className="font-google-display text-4xl font-semibold text-ink tabular-nums-google">
                  {zeroPriceDisplay}
                </span>
                <span className="text-sm text-ink-muted">
                  / {pick('ລວມໃຫ້ຟຣີ · ບໍ່ຕ້ອງລົງແອັບ', 'รวมให้ฟรี · เปิดผ่านเว็บได้เลย', 'included free · no store install')}
                </span>
              </div>

              <ul className="mt-6 space-y-3 text-sm text-ink-soft flex-1">
                {[
                  pick('ເຊື່ອມຕໍ່ດ້ວຍລະຫັດ QR 6 ຫຼັກໃນ 10 ວິນາທີ (ປິດໄວ້ຈົນກວ່າທ່ານຈະເປີດເອງ)', 'เชื่อมต่อด้วยรหัส QR 6 หลักใน 10 วินาที (ปิดไว้เป็นค่าเริ่มต้นจนกว่าจะเปิดเอง)', '10-second 6-digit QR pairing (strictly opt-in)'),
                  pick('ແຈ້ງເຕືອນມືຖືທັນທີ: ຍົກເລີກບິນ, ສະຫຼຸບປິດກະ, ສິນຄ້າໃກ້ໝົດ, ໄຟດັບ', 'แจ้งเตือนเข้ามือถือทันที: ยกเลิกบิล, สรุปปิดกะ, สินค้าใกล้หมด และไฟดับ', 'Instant alerts: voided bills, shift close, low stock & power loss'),
                  pick('ເບິ່ງຍອດຂາຍຫຼາຍສາຂາໃນບັນຊີດຽວ ແບບປອດໄພ (ອ່ານໄດ້ຢ່າງດຽວ)', 'ดูยอดขายหลายสาขาในบัญชีเดียว ปลอดภัยแบบดูอย่างเดียวแก้ราคาไม่ได้', 'Multi-branch live sales in one account (safe read-only view)'),
                  pick('ເຂົ້າລະບົບດ້ວຍ Google ຫຼື ອີເມວ + ຕັ້ງຊ່ອນຕົວເລກເທິງໜ້າຈໍລັອກໄດ້', 'ล็อกอินด้วย Google หรืออีเมล + ตั้งซ่อนตัวเลขยอดเงินบนหน้าจอล็อกได้', 'Google or email login + lock-screen amount privacy'),
                ].map((item) => (
                  <li key={item} className="flex items-start gap-2.5">
                    <Check className="h-4 w-4 text-primary-dark shrink-0 mt-0.5" aria-hidden="true" />
                    <span className="leading-relaxed">{item}</span>
                  </li>
                ))}
              </ul>

              <div className="mt-auto pt-6">
                <a
                  href="/owner"
                  onClick={(e) => navClick(e, '/owner')}
                  className={`${BUTTON_BASE} ${BUTTON_VARIANTS.secondaryPrimaryText} min-h-12 w-full px-5 py-3 text-sm`}
                >
                  <Smartphone className="h-4 w-4" aria-hidden="true" />
                  <span>{pick('ເປີດແດຊບອດເຈົ້າຂອງຮ້ານ', 'เปิดแดชบอร์ดเจ้าของร้าน', 'Open Owner Dashboard')}</span>
                </a>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* =================================================================== */}
      {/* 6. CONTACT & SETUP GUIDE CTA BAND                                   */}
      {/* =================================================================== */}
      <section className="mx-auto max-w-[1280px] px-4 sm:px-6 pt-12 pb-20 lg:pt-14 lg:pb-24">
        <div className="rounded-2xl border border-primary/15 bg-primary-soft px-6 sm:px-12 py-10 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-6">
          <div className="space-y-2.5 max-w-[660px]">
            <div className="inline-flex items-center gap-2 text-xs font-semibold text-primary-dark">
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              <span>{pick('ພ້ອມຊ່ວຍເຫຼືອການຕິດຕັ້ງ', 'พร้อมช่วยเหลือทุกขั้นตอนการติดตั้ง', 'Friendly setup support')}</span>
            </div>
            <h2 className="font-google-display text-2xl sm:text-3xl font-semibold text-ink leading-snug">
              {pick(
                'ຕ້ອງການສອບຖາມ ຫຼື ຄຳແນະນຳການຕັ້ງຄ່າໜ້າຮ້ານ?',
                'มีคำถามเรื่องการติดตั้ง หรือเลือกเครื่องพิมพ์หน้าร้าน?',
                'Have questions about store setup or printers?'
              )}
            </h2>
            <p className="text-sm sm:text-base text-ink-soft leading-relaxed">
              {pick(
                'ສົ່ງອີເມວສອບຖາມທີມງານໄດ້ໂດຍກົງ ຫຼື ເບິ່ງຄູ່ມືຂັ້ນຕອນການຕິດຕັ້ງງ່າຍໆ ພາຍໃນ 3 ນາທີ',
                'ส่งอีเมลสอบถามทีมงานได้โดยตรง หรืออ่านคู่มือเริ่มต้นใช้งานแบบทีละขั้นตอน',
                'Email our team directly or browse the quick step-by-step installation guide.'
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <a
              href={`mailto:${CONTACT_EMAIL}`}
              className={`${BUTTON_BASE} ${BUTTON_VARIANTS.secondaryPrimaryText} min-h-12 px-6 py-3 text-sm`}
            >
              <Mail className="h-4 w-4" aria-hidden="true" />
              <span>{CONTACT_EMAIL}</span>
            </a>
            <a
              href="/docs"
              onClick={(e) => navClick(e, '/docs')}
              className={`${BUTTON_BASE} ${BUTTON_VARIANTS.primary} min-h-12 px-6 py-3 text-sm`}
            >
              <span>{pick('ອ່ານຄູ່ມືເລີ່ມຕົ້ນ', 'อ่านคู่มือเริ่มต้น', 'Read Setup Guide')}</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </a>
          </div>
        </div>
      </section>
    </div>
  );
};
