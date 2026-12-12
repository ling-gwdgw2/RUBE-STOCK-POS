"use strict";
(() => {
  // packages/ui-presentation/src/guest-app/guest-i18n.ts
  var GUEST_TEXT = {
    th: {
      tabMenu: "เลือกเมนูอาหาร",
      tabOrders: "บิล & สถานะ",
      searchPlaceholder: "ค้นหาเมนูอาหารหรือเครื่องดื่ม...",
      clearSearch: "ล้างคำค้นหา",
      allCat: "ทั้งหมด",
      soldOut: "หมดชั่วคราว",
      customize: "เลือกปรับแต่ง",
      tablePrefix: "โต๊ะ",
      signedOk: "ยืนยันโต๊ะอัตโนมัติ",
      signedExpired: "QR โต๊ะนี้หมดอายุหรือปิดบิลแล้ว กรุณาขอใบ QR ใหม่จากพนักงาน",
      signedRequiredOnly: "ร้านนี้เปิดรับเฉพาะออเดอร์ที่สแกนจาก QR / NFC ประจำโต๊ะที่เปิดใช้งานแล้วเท่านั้น กรุณาขอใบ QR จากพนักงาน",
      captiveTip: "หากกำลังเปิดผ่านหน้าต่าง Wi-Fi แนะนำให้คัดลอกลิงก์ไปเปิดใน Safari / Chrome เพื่อให้สั่งเพิ่มได้สะดวก",
      copyLink: "คัดลอกลิงก์เมนู",
      copied: "คัดลอกลิงก์แล้ว",
      viewCart: "ดูตะกร้าสั่งอาหาร",
      itemsUnit: "รายการ",
      addToCart: "เพิ่มลงตะกร้า",
      addedToast: "เพิ่มลงตะกร้าแล้ว",
      noteLabel: "โน้ตถึงครัว (เช่น ไม่ใส่ผัก / หวานน้อย)",
      notePlaceholder: "ระบุคำขอเพิ่มเติม (ถ้ามี)",
      qtyLabel: "จำนวน",
      cartTitle: "ตะกร้าออเดอร์ของคุณ",
      selectTableLabel: "เลือกหมายเลขโต๊ะ / รับกลับบ้าน",
      customerNameLabel: "ชื่อผู้สั่ง (ไม่บังคับ)",
      customerNamePlaceholder: "เช่น คุณเอ / โต๊ะริมหน้าต่าง",
      orderNoteLabel: "หมายเหตุรวมทั้งออเดอร์ (ไม่บังคับ)",
      subtotal: "ยอดรวมเมนู",
      estimatedTotal: "ยอดประมาณการ (ชำระเงินตอนเช็กบิล)",
      placeOrder: "ส่งออเดอร์เข้าครัว",
      sending: "กำลังส่งออเดอร์...",
      orderSuccess: "ส่งออเดอร์เรียบร้อยแล้ว! เลขออเดอร์:",
      noOrdersYet: "ยังไม่มีรายการออเดอร์ที่ส่งจากเครื่องนี้",
      orderMore: "สั่งเมนูเพิ่มเติม",
      stepPending: "รอร้านรับ",
      stepAccepted: "รับออเดอร์แล้ว",
      stepPreparing: "กำลังทำ",
      stepReady: "พร้อมเสิร์ฟ",
      statusServed: "เสิร์ฟเรียบร้อยแล้ว",
      statusSettled: "ชำระเงินปิดบิลเรียบร้อยแล้ว",
      statusRejected: "ร้านไม่สามารถรับออเดอร์ได้",
      callStaff: "เรียกพนักงาน",
      requestBill: "ขอเช็กบิล",
      confirmCallStaff: "แตะอีกครั้งเพื่อเรียกพนักงาน",
      confirmRequestBill: "แตะอีกครั้งเพื่อยืนยันขอเช็กบิล",
      serviceCallSent: "ส่งคำขอไปยังเคาน์เตอร์เรียบร้อยแล้ว",
      cooldownPrefix: "รอ",
      secUnit: "วิ",
      nfcTagBadge: "NFC Tap",
      reasonPrefix: "เหตุผล:",
      loadingMenu: "กำลังโหลดรายการเมนู...",
      loadError: "ไม่สามารถเชื่อมต่อระบบร้านค้าในวง Wi-Fi ได้ กรุณาลองใหม่",
      remove: "ลบ",
      free: "ฟรี",
      pickOne: "เลือกได้ 1 อย่าง",
      pickMany: "เลือกได้หลายอย่าง",
      requiredPick: "จำเป็นต้องเลือกอย่างน้อย",
      maxPickPrefix: "สูงสุด",
      missingReqGroup: "กรุณาเลือกตัวเลือกในกลุ่มที่บังคับให้ครบก่อน",
      maxReachedNote: "เลือกครบจำนวนสูงสุดของกลุ่มนี้แล้ว",
      emptyMenu: "ไม่พบเมนูที่ค้นหา",
      unavailableInCartBanner: "บางรายการในตะกร้าเพิ่งหมดหรือปิดขาย กรุณาลบออกก่อนส่งออเดอร์",
      removeUnavailableBtn: "ลบรายการที่หมด",
      tableSummaryTitle: "สรุปบิลรวมโต๊ะ",
      deviceSummaryTitle: "ยอดรวมออเดอร์จากเครื่องนี้",
      tableSummaryHint: "รวมทุกรายการในโต๊ะเดียวกันจากทุกเครื่องที่สแกน QR โต๊ะนี้",
      deviceSummaryHint: "แสดงเฉพาะออเดอร์ที่สั่งจากมือถือเครื่องนี้เท่านั้น",
      confirmedBillLabel: "ยอดรับออเดอร์ / บิลโต๊ะปัจจุบัน",
      pendingBillLabel: "รอร้านกดรับออเดอร์",
      combinedBillLabel: "ยอดรวมประมาณการทั้งโต๊ะ",
      staffAddedTag: "พนักงานเพิ่ม",
      qrOrderTag: "สั่งผ่าน QR",
      lastUpdated: "อัปเดตล่าสุด",
      clearFinished: "ล้างประวัติที่จบแล้ว",
      receiptBreakdownBase: "ราคาจานหลัก",
      craftHighlightsTitle: "เอกลักษณ์และมาตรฐานของร้าน",
      previewModeNotice: "โหมดตัวอย่างการออกแบบ — บันทึกและเปิดเซิร์ฟเวอร์ QR เพื่อรับออเดอร์จริง",
      badgeSIGNATURE: "ซิกเนเจอร์",
      badgeCHEF_PICK: "เชฟแนะนำ",
      badgeSPICY: "รสเผ็ด",
      badgeVEGETARIAN: "มังสวิรัติ",
      badgeVEGAN: "วีแกน",
      badgeGLUTEN_FREE: "ปลอดกลูเตน",
      serviceMenuTitle: "บริการประจำโต๊ะ",
      serviceBtnLabel: "เรียกพนักงาน / ขอเช็คบิล",
      searchToggleLabel: "ค้นหาเมนู"
    },
    lo: {
      tabMenu: "ເລືອກເມນູອາຫານ",
      tabOrders: "ບິນ & ສະຖານະ",
      searchPlaceholder: "ຄົ້ນຫາເມນູອາຫານ ຫຼື ເຄື່ອງດື່ມ...",
      clearSearch: "ລ້າງຄຳຄົ້ນຫາ",
      allCat: "ທັງໝົດ",
      soldOut: "ໝົດຊົ່ວຄາວ",
      customize: "ເລືອກຕົວເລືອກ",
      tablePrefix: "ໂຕະ",
      signedOk: "ຢືນຢັນໂຕະອັດຕະໂນມັດ",
      signedExpired: "QR ໂຕະນີ້ໝົດອາຍຸ ຫຼື ປິດບິນແລ້ວ ກະລຸນາຂໍໃບ QR ໃໝ່ຈາກພະນັກງານ",
      signedRequiredOnly: "ຮ້ານນີ້ເປີດຮັບສະເພາະອໍເດີທີ່ສະແກນຈາກ QR / NFC ປະຈຳໂຕະທີ່ເປີດໃຊ້ງານແລ້ວເທົ່ານັ້ນ",
      captiveTip: "ຫາກເປີດຜ່ານໜ້າຕ່າງ Wi-Fi ແນະນຳໃຫ້ຄັດລອກລິ້ງໄປເປີດໃນ Safari / Chrome ເພື່ອສັ່ງເພີ່ມໄດ້ສະດວກ",
      copyLink: "ຄັດລອກລິ້ງເມນູ",
      copied: "ຄັດລອກລິ້ງແລ້ວ",
      viewCart: "ເບິ່ງກະຕ່າສັ່ງອາຫານ",
      itemsUnit: "ລາຍການ",
      addToCart: "ເພີ່ມລົງກະຕ່າ",
      addedToast: "ເພີ່ມລົງກະຕ່າແລ້ວ",
      noteLabel: "ໝາຍເຫດເຖິງຄົວ (ເຊັ່ນ ບໍ່ໃສ່ຜັກ / ຫວານໜ້ອຍ)",
      notePlaceholder: "ລະບຸຄຳຂໍເພີ່ມເຕີມ (ຖ້າມີ)",
      qtyLabel: "ຈຳນວນ",
      cartTitle: "ກະຕ່າອໍເດີຂອງທ່ານ",
      selectTableLabel: "ເລືອກເລກໂຕະ / ກັບບ້ານ",
      customerNameLabel: "ຊື່ຜູ້ສັ່ງ (ບໍ່ບັງຄັບ)",
      customerNamePlaceholder: "ເຊັ່ນ ທ້າວ ກ / ໂຕະແຄມປ່ອງຢ້ຽມ",
      orderNoteLabel: "ໝາຍເຫດລວມທັງອໍເດີ (ບໍ່ບັງຄັບ)",
      subtotal: "ລວມລາຄາເມນູ",
      estimatedTotal: "ຍອດປະມານການ (ຊຳລະເງິນຕອນເຊັກບິນ)",
      placeOrder: "ສົ່ງອໍເດີເຂົ້າຄົວ",
      sending: "ກຳລັງສົ່ງອໍເດີ...",
      orderSuccess: "ສົ່ງອໍເດີສຳເລັດແລ້ວ! ເລກອໍເດີ:",
      noOrdersYet: "ຍັງບໍ່ມີລາຍການອໍເດີຈາກເຄື່ອງນີ້",
      orderMore: "ສັ່ງເມນູເພີ່ມເຕີມ",
      stepPending: "ລໍຖ້າຮັບ",
      stepAccepted: "ຮັບແລ້ວ",
      stepPreparing: "ກຳລັງເຮັດ",
      stepReady: "ພ້ອມເສີບ",
      statusServed: "ເສີບສຳເລັດແລ້ວ",
      statusSettled: "ຊຳລະເງິນປິດບິນສຳເລັດແລ້ວ",
      statusRejected: "ຮ້ານບໍ່ສາມາດຮັບອໍເດີໄດ້",
      callStaff: "ເອີ້ນພະນັກງານ",
      requestBill: "ຂໍເຊັກບິນ",
      confirmCallStaff: "ແຕະອີກຄັ້ງເພື່ອເອີ້ນພະນັກງານ",
      confirmRequestBill: "ແຕະອີກຄັ້ງເພື່ອຢືນຢັນຂໍເຊັກບິນ",
      serviceCallSent: "ສົ່ງຄຳຂໍໄປຍັງເຄົາເຕີສຳເລັດແລ້ວ",
      cooldownPrefix: "ລໍຖ້າ",
      secUnit: "ວິ",
      nfcTagBadge: "ແຕະ NFC",
      reasonPrefix: "ເຫດຜົນ:",
      loadingMenu: "ກຳລັງໂຫຼດລາຍການເມນູ...",
      loadError: "ບໍ່ສາມາດເຊື່ອມຕໍ່ລະບົບຮ້ານໃນວົງ Wi-Fi ໄດ້",
      remove: "ລຶບ",
      free: "ຟຣີ",
      pickOne: "ເລືອກໄດ້ 1 ຢ່າງ",
      pickMany: "ເລືອກໄດ້ຫຼາຍຢ່າງ",
      requiredPick: "ບັງຄັບເລືອກຢ່າງໜ້ອຍ",
      maxPickPrefix: "ສູງສຸດ",
      missingReqGroup: "ກະລຸນາເລືອກຕົວເລືອກໃນກຸ່ມທີ່ບັງຄັບໃຫ້ຄົບກ່ອນ",
      maxReachedNote: "ເລືອກຄົບຈຳນວນສູງສຸດຂອງກຸ່ມນີ້ແລ້ວ",
      emptyMenu: "ບໍ່ພົບເມນູທີ່ຄົ້ນຫາ",
      unavailableInCartBanner: "ບາງລາຍການໃນກະຕ່າໝົດຊົ່ວຄາວແລ້ວ ກະລຸນາລຶບອອກກ່ອນສົ່ງອໍເດີ",
      removeUnavailableBtn: "ລຶບລາຍການທີ່ໝົດ",
      tableSummaryTitle: "ສະຫຼຸບບິນລວມໂຕະ",
      deviceSummaryTitle: "ຍອດລວມອໍເດີຈາກເຄື່ອງນີ້",
      tableSummaryHint: "ລວມທຸກລາຍການໃນໂຕະດຽວກັນຈາກທຸກເຄື່ອງທີ່ສະແກນ QR ໂຕະນີ້",
      deviceSummaryHint: "ສະແດງສະເພາະອໍເດີທີ່ສັ່ງຈາກມືຖືເຄື່ອງນີ້ເທົ່ານັ້ນ",
      confirmedBillLabel: "ຍອດບິນໂຕະປັດຈຸບັນ",
      pendingBillLabel: "ລໍຖ້າຮ້ານກົດຮັບ",
      combinedBillLabel: "ຍອດລວມປະມານການທັງໂຕະ",
      staffAddedTag: "ພະນັກງານເພີ່ມ",
      qrOrderTag: "ສັ່ງຜ່ານ QR",
      lastUpdated: "ອັບເດດລ່າສຸດ",
      clearFinished: "ລ້າງປະຫວັດທີ່ຈົບແລ້ວ",
      receiptBreakdownBase: "ລາຄາຫຼັກ",
      craftHighlightsTitle: "ເອກະລັກ ແລະ ມາດຕະຖານຂອງຮ້ານ",
      previewModeNotice: "ໂໝດຕົວຢ່າງການອອກແບບ — ບັນທຶກ ແລະ ເປີດເຊີບເວີ QR ເພື່ອຮັບອໍເດີຈິງ",
      badgeSIGNATURE: "ເມນູເດັດປະຈຳຮ້ານ",
      badgeCHEF_PICK: "ແນະນຳໂດຍເຊັບ",
      badgeSPICY: "ລົດເຜັດ",
      badgeVEGETARIAN: "ມັງສະວິລັດ",
      badgeVEGAN: "ວີແກນ",
      badgeGLUTEN_FREE: "ບໍ່ມີກລູເຕັນ",
      serviceMenuTitle: "ບໍລິການປະຈຳໂຕະ",
      serviceBtnLabel: "ເອີ້ນພະນັກງານ / ຂໍເຊັກບິນ",
      searchToggleLabel: "ຄົ້ນຫາເມນູ"
    },
    en: {
      tabMenu: "Menu",
      tabOrders: "Bill & Status",
      searchPlaceholder: "Search food or drinks...",
      clearSearch: "Clear search",
      allCat: "All",
      soldOut: "Sold Out",
      customize: "Options",
      tablePrefix: "Table",
      signedOk: "Verified Table",
      signedExpired: "This Table QR has expired or been settled. Please ask staff for a new QR slip.",
      signedRequiredOnly: "This store accepts verified Table QR / NFC orders only. Please ask staff for an active table slip.",
      captiveTip: "Opened inside Wi-Fi login popup? Copy the menu link to open full-screen in Safari or Chrome.",
      copyLink: "Copy Link",
      copied: "Link Copied",
      viewCart: "View Cart",
      itemsUnit: "items",
      addToCart: "Add to Cart",
      addedToast: "Added to cart",
      noteLabel: "Kitchen Note (e.g. Less sweet / No ice)",
      notePlaceholder: "Optional preparation note",
      qtyLabel: "Quantity",
      cartTitle: "Your Order Cart",
      selectTableLabel: "Select Table / Takeaway",
      customerNameLabel: "Your Name (Optional)",
      customerNamePlaceholder: "e.g. Alex",
      orderNoteLabel: "Order Note (Optional)",
      subtotal: "Subtotal",
      estimatedTotal: "Estimated Total (Pay at counter)",
      placeOrder: "Place Order",
      sending: "Submitting order...",
      orderSuccess: "Order sent! Order Code:",
      noOrdersYet: "No orders submitted from this device yet.",
      orderMore: "Order More Items",
      stepPending: "Pending",
      stepAccepted: "Accepted",
      stepPreparing: "Preparing",
      stepReady: "Ready",
      statusServed: "Served",
      statusSettled: "Bill Settled",
      statusRejected: "Order Declined",
      callStaff: "Call Staff",
      requestBill: "Request Bill",
      confirmCallStaff: "Tap again to call staff",
      confirmRequestBill: "Tap again to request bill",
      serviceCallSent: "Request sent to staff",
      cooldownPrefix: "Wait",
      secUnit: "s",
      nfcTagBadge: "NFC Tap",
      reasonPrefix: "Reason:",
      loadingMenu: "Loading menu...",
      loadError: "Unable to reach the store Wi-Fi ordering server.",
      remove: "Remove",
      free: "Free",
      pickOne: "Choose 1",
      pickMany: "Multiple allowed",
      requiredPick: "Required: pick at least",
      maxPickPrefix: "Up to",
      missingReqGroup: "Please select required options before adding to cart.",
      maxReachedNote: "Maximum choices selected for this group.",
      emptyMenu: "No matching menu items",
      unavailableInCartBanner: "Some items in your cart became unavailable. Please remove them before placing your order.",
      removeUnavailableBtn: "Remove Unavailable",
      tableSummaryTitle: "Table Bill Summary",
      deviceSummaryTitle: "Device Order Total",
      tableSummaryHint: "Combined items across all phones scanned into this verified table session.",
      deviceSummaryHint: "Shows orders submitted from this device only.",
      confirmedBillLabel: "Active Table Bill",
      pendingBillLabel: "Pending Store Acceptance",
      combinedBillLabel: "Estimated Table Total",
      staffAddedTag: "Added by Staff",
      qrOrderTag: "QR Order",
      lastUpdated: "Updated",
      clearFinished: "Clear Finished",
      receiptBreakdownBase: "Base item",
      craftHighlightsTitle: "Our Craft & Standards",
      previewModeNotice: "Design Preview — Save & enable Guest QR Server for live orders",
      badgeSIGNATURE: "Signature",
      badgeCHEF_PICK: "Chef's Pick",
      badgeSPICY: "Spicy",
      badgeVEGETARIAN: "Vegetarian",
      badgeVEGAN: "Vegan",
      badgeGLUTEN_FREE: "Gluten-Free",
      serviceMenuTitle: "Table Service",
      serviceBtnLabel: "Call Staff / Request Bill",
      searchToggleLabel: "Search menu"
    }
  };
  var GUEST_ICONS = {
    plus: '<svg class="icon-sm" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    minus: '<svg class="icon-sm" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M5 12h14"/></svg>',
    close: '<svg class="icon-svg" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    cart: '<svg class="icon-svg" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/></svg>',
    bell: '<svg class="icon-sm" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>',
    receipt: '<svg class="icon-sm" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z"/><path d="M8 7h8M8 11h8M8 15h5"/></svg>',
    alert: '<svg class="icon-sm" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/></svg>',
    check: '<svg class="icon-sm" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
    radioOn: '<svg class="icon-svg" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4" fill="currentColor"/></svg>',
    radioOff: '<svg class="icon-svg" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/></svg>',
    boxOn: '<svg class="icon-svg" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="4" fill="currentColor" fill-opacity="0.15"/><path d="m8 12 3 3 5-6"/></svg>',
    boxOff: '<svg class="icon-svg" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="4"/></svg>',
    trash: '<svg class="icon-sm" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/></svg>',
    spark: '<svg class="icon-sm" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3 1.9 5.8L20 10.5l-5 3.6L16.5 20 12 16.5 7.5 20 9 14.1l-5-3.6 6.1-1.7Z"/></svg>'
  };

  // packages/ui-presentation/src/guest-app/guest-app-main.ts
  var BOOT = window.__RUBE_GUEST_BOOT__;
  var STORAGE_ORDERS_KEY = "rube_guest_qr_orders_v1";
  var STORAGE_TOKENS_KEY = "rube_guest_qr_tokens_v1";
  var STORAGE_CART_KEY = "rube_guest_qr_cart_v1::" + (BOOT.outletId || "OUTLET-HQ");
  function readInitialLangFromUrl() {
    try {
      const qsStr = window.location && window.location.search || "";
      if (!qsStr) return "";
      const sp = new URLSearchParams(qsStr);
      const q = String(sp.get("lang") || "").trim().toLowerCase();
      if (q === "th" || q === "lo" || q === "en") return q;
    } catch (_e) {
    }
    return "";
  }
  function firstGraphemes(str, maxCount) {
    const raw = String(str || "").trim();
    if (!raw) return "M";
    const matches = raw.match(/[^\u0300-\u036f\u0e31\u0e33-\u0e3a\u0e47-\u0e4e\u0eb1\u0eb3-\u0ebc\u0ec8-\u0ecd][\u0300-\u036f\u0e31\u0e33-\u0e3a\u0e47-\u0e4e\u0eb1\u0eb3-\u0ebc\u0ec8-\u0ecd]*/g);
    if (matches && matches.length > 0) {
      if (/[\u0e33\u0eb3]$/.test(matches[0])) return matches[0].toUpperCase();
      return matches.slice(0, maxCount).join("").toUpperCase();
    }
    return raw.slice(0, maxCount).toUpperCase();
  }
  var lastRenderSigs = {
    serviceBar: "",
    catStrip: "",
    menuGrid: "",
    brandHero: "",
    brandStory: "",
    ordersData: "",
    themeSig: "",
    cartSheet: ""
  };
  var state = {
    lang: readInitialLangFromUrl() || BOOT.defaultLocale || "th",
    tab: "menu",
    menu: BOOT.previewMenu || null,
    brandTheme: BOOT.brandTheme || null,
    selectedCategoryId: "ALL",
    search: "",
    searchOpen: false,
    cart: [],
    selectedTable: BOOT.initialTable || "",
    customerName: "",
    customerNote: "",
    submitting: false,
    activeItem: null,
    itemQty: 1,
    itemMods: {},
    itemNote: "",
    itemValidationAttempted: false,
    itemError: "",
    itemGroupHint: "",
    cartError: "",
    trackedOrderIds: [],
    trackedOrderTokens: {},
    cartSubmissionKey: "",
    trackedOrders: {},
    tableBillSummary: null,
    bannerText: "",
    bannerTone: "info",
    lockBannerMode: "",
    servicePendingConfirm: "",
    serviceCooldownUntil: { CALL_STAFF: 0, REQUEST_BILL: 0 },
    lastOrdersSyncIso: ""
  };
  if (!BOOT.previewMode) {
    try {
      const savedIds = JSON.parse(window.localStorage.getItem(STORAGE_ORDERS_KEY) || "[]");
      if (Array.isArray(savedIds)) {
        state.trackedOrderIds = savedIds.slice(0, 15);
      }
      const savedTokens = JSON.parse(window.localStorage.getItem(STORAGE_TOKENS_KEY) || "{}");
      if (savedTokens && typeof savedTokens === "object") {
        state.trackedOrderTokens = savedTokens;
      }
      const savedDraftRaw = window.localStorage.getItem(STORAGE_CART_KEY);
      if (savedDraftRaw) {
        const parsedDraft = JSON.parse(savedDraftRaw);
        if (parsedDraft && typeof parsedDraft === "object") {
          if (Array.isArray(parsedDraft.cart)) {
            state.cart = parsedDraft.cart.filter(function(l) {
              return l && typeof l.variantId === "string" && Number(l.quantityCount) >= 1;
            });
          }
          if (!BOOT.initialTable && typeof parsedDraft.selectedTable === "string" && parsedDraft.selectedTable) {
            state.selectedTable = parsedDraft.selectedTable;
          }
          if (typeof parsedDraft.customerName === "string") {
            state.customerName = parsedDraft.customerName;
          }
          if (typeof parsedDraft.customerNote === "string") {
            state.customerNote = parsedDraft.customerNote;
          }
        }
      }
    } catch (_e) {
    }
  }
  function persistCartDraft() {
    if (BOOT.previewMode) return;
    try {
      window.localStorage.setItem(
        STORAGE_CART_KEY,
        JSON.stringify({
          cart: state.cart,
          selectedTable: state.selectedTable,
          customerName: state.customerName,
          customerNote: state.customerNote
        })
      );
    } catch (_e) {
    }
  }
  function resetCartSubmissionKey() {
    state.cartSubmissionKey = "GSUB-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
  }
  function L() {
    return GUEST_TEXT[state.lang] || GUEST_TEXT.th;
  }
  function badgeLabel(badgeId) {
    const key = "badge" + String(badgeId || "").toUpperCase();
    return L()[key] || String(badgeId || "");
  }
  function applyBrandThemeTokens(bt) {
    if (!bt) return;
    state.brandTheme = bt;
    const themeSig = JSON.stringify(bt);
    if (lastRenderSigs.themeSig === themeSig) return;
    lastRenderSigs.themeSig = themeSig;
    try {
      const root = document.documentElement;
      const bodyEl = document.body;
      const mainEl = document.getElementById("mainContent");
      const pal = bt.resolvedPalette;
      if (bodyEl && typeof bodyEl.setAttribute === "function") {
        if (bt.themePreset) bodyEl.setAttribute("data-theme", bt.themePreset);
        if (bt.fontPairing) bodyEl.setAttribute("data-fonts", bt.fontPairing);
        if (pal && pal.colorScheme) bodyEl.setAttribute("data-scheme", pal.colorScheme);
      }
      if (mainEl && typeof mainEl.setAttribute === "function") {
        if (bt.layoutPreset) mainEl.setAttribute("data-layout", bt.layoutPreset);
        if (bt.themePreset) mainEl.setAttribute("data-theme", bt.themePreset);
        if (bt.fontPairing) mainEl.setAttribute("data-fonts", bt.fontPairing);
      }
      if (pal && root && root.style && typeof root.style.setProperty === "function") {
        root.style.setProperty("color-scheme", pal.colorScheme);
        root.style.setProperty("--canvas", pal.canvas);
        root.style.setProperty("--surface-1", pal.surface1);
        root.style.setProperty("--surface-2", pal.surface2);
        root.style.setProperty("--hairline", pal.hairline);
        root.style.setProperty("--ink", pal.ink);
        root.style.setProperty("--ink-soft", pal.inkSoft);
        root.style.setProperty("--ink-muted", pal.inkMuted);
        root.style.setProperty("--primary", pal.accent);
        root.style.setProperty("--primary-hover", pal.accentHover);
        root.style.setProperty("--primary-ink", pal.accentInk);
        root.style.setProperty("--primary-text", pal.accentText);
        root.style.setProperty("--primary-soft", pal.accentSoft);
        root.style.setProperty("--badge-bg", pal.badgeBg);
        root.style.setProperty("--badge-ink", pal.badgeInk);
        root.style.setProperty("--ok", pal.ok);
        root.style.setProperty("--ok-soft", pal.okSoft);
        root.style.setProperty("--ok-border", pal.okBorder);
        root.style.setProperty("--warn", pal.warn);
        root.style.setProperty("--warn-soft", pal.warnSoft);
        root.style.setProperty("--warn-border", pal.warnBorder);
        root.style.setProperty("--danger", pal.danger);
        root.style.setProperty("--danger-soft", pal.dangerSoft);
        root.style.setProperty("--danger-border", pal.dangerBorder);
        root.style.setProperty("--border-w", pal.borderWidthPx + "px");
        root.style.setProperty("--radius-card", pal.cardRadiusPx + "px");
        root.style.setProperty("--radius-btn", pal.buttonRadiusPx + "px");
        const metaTheme = document.getElementById("themeColorMeta");
        if (metaTheme && typeof metaTheme.setAttribute === "function") {
          metaTheme.setAttribute("content", pal.themeColor);
        }
      }
    } catch (_e) {
    }
  }
  function announcePolite(msg) {
    try {
      const el = document.getElementById("liveAnnouncer");
      if (!el) return;
      el.textContent = "";
      if (typeof window.setTimeout === "function") {
        window.setTimeout(function() {
          el.textContent = msg;
        }, 40);
      } else {
        el.textContent = msg;
      }
    } catch (_e) {
    }
  }
  var toastTimer = 0;
  function showToast(msg) {
    try {
      const el = document.getElementById("toastPill");
      if (!el) return;
      el.innerHTML = GUEST_ICONS.check + " <span>" + esc(msg) + "</span>";
      el.classList.add("show");
      announcePolite(msg);
      if (typeof window.clearTimeout === "function" && toastTimer) {
        window.clearTimeout(toastTimer);
      }
      if (typeof window.setTimeout === "function") {
        toastTimer = window.setTimeout(function() {
          el.classList.remove("show");
        }, 2200);
      }
    } catch (_e) {
    }
  }
  function isOrderingLocked() {
    if (!state.menu) return true;
    if (state.menu.signedTableExpired) return true;
    if (!state.menu.signedTableValid && !state.menu.allowOpenTableSelection) return true;
    return false;
  }
  function getLockReasonText() {
    if (!state.menu) return L().loadError;
    if (state.menu.signedTableExpired) return L().signedExpired;
    return L().signedRequiredOnly;
  }
  function esc(str) {
    return String(str == null ? "" : str).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function formatSatang(satang) {
    const amt = Number(satang || 0);
    const abs = Math.abs(Math.trunc(amt));
    const sign = amt < 0 ? "-" : "";
    if (state.menu && state.menu.currencyCode === "LAK") {
      const wholeKip = Math.round(abs / 100);
      return sign + wholeKip.toLocaleString("en-US") + " ₭";
    }
    const baht = Math.floor(abs / 100);
    const rem = abs % 100;
    return sign + "฿" + baht.toLocaleString("en-US") + "." + String(rem).padStart(2, "0");
  }
  function setBanner(text, tone, lockMode = "") {
    state.bannerText = text;
    state.bannerTone = tone || "info";
    if (lockMode !== void 0) {
      state.lockBannerMode = lockMode;
    }
    renderBanner();
  }
  function renderBanner() {
    const el = document.getElementById("alertBanner");
    if (!el) return;
    if (!state.bannerText) {
      el.style.display = "none";
      return;
    }
    el.style.display = "flex";
    el.className = "banner" + (state.bannerTone === "error" ? " banner-warn" : state.bannerTone === "ok" ? " banner-ok" : " banner-info");
    el.innerHTML = '<span style="display:inline-flex;align-items:center;gap:6px;">' + (state.bannerTone === "error" ? GUEST_ICONS.alert : GUEST_ICONS.check) + "<span>" + esc(state.bannerText) + "</span></span>";
  }
  function stripCaptiveParamFromUrl(rawHref) {
    try {
      const parsed = new URL(rawHref);
      parsed.searchParams.delete("captive");
      return parsed.toString();
    } catch (_e) {
      return String(rawHref || "").replace(/([?&])captive=[^&#]*(&|#|$)/, function(_m, p1, p2) {
        if (p1 === "?" && p2 === "&") return "?";
        if (p2 === "&") return "&";
        if (p2 === "#") return "#";
        return "";
      });
    }
  }
  function renderCaptiveBanner() {
    const el = document.getElementById("captiveBanner");
    if (!el) return;
    if (!BOOT.isCaptiveMode && BOOT.entryChannel !== "CAPTIVE") {
      el.style.display = "none";
      return;
    }
    el.style.display = "flex";
    el.innerHTML = "<span>" + esc(L().captiveTip) + '</span><button type="button" id="copyUrlBtn" class="btn btn-sm">' + esc(L().copyLink) + "</button>";
    const btn = document.getElementById("copyUrlBtn");
    if (btn) {
      btn.onclick = async function() {
        const targetHref = stripCaptiveParamFromUrl(window.location.href);
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(targetHref);
            btn.textContent = L().copied;
            return;
          }
        } catch (_e) {
        }
        try {
          const ta = document.createElement("textarea");
          ta.value = targetHref;
          if (typeof ta.setAttribute === "function") ta.setAttribute("readonly", "");
          ta.style.position = "fixed";
          ta.style.left = "-9999px";
          document.body.appendChild(ta);
          if (typeof ta.select === "function") ta.select();
          const ok = document.execCommand && document.execCommand("copy");
          document.body.removeChild(ta);
          if (ok) {
            btn.textContent = L().copied;
            return;
          }
        } catch (_e2) {
        }
        setBanner(targetHref, "info");
      };
    }
  }
  function renderTopbar() {
    document.querySelectorAll(".lang-btn").forEach(function(btn) {
      const active = btn.getAttribute("data-lang") === state.lang;
      btn.classList.toggle("active", active);
      if (typeof btn.setAttribute === "function") {
        btn.setAttribute("aria-pressed", active ? "true" : "false");
      }
    });
    try {
      if (document.documentElement) {
        document.documentElement.lang = state.lang;
      }
      const searchLabelEl = document.getElementById("searchInputLabel");
      if (searchLabelEl) searchLabelEl.textContent = L().searchPlaceholder;
    } catch (_e) {
    }
    const storeNameText = state.menu ? state.menu.storeName : document.getElementById("storeNameEl") ? document.getElementById("storeNameEl").textContent : "R";
    const markEl = document.getElementById("brandMarkEl");
    if (markEl) {
      const logoUrl = state.brandTheme && state.brandTheme.logoUrl;
      const nextMark = logoUrl ? '<img src="' + esc(logoUrl) + '" alt="' + esc(storeNameText) + '" />' : esc(firstGraphemes(storeNameText || "R", 2));
      if (markEl.innerHTML !== nextMark) markEl.innerHTML = nextMark;
    }
    const titleEl = document.getElementById("storeNameEl");
    const subEl = document.getElementById("storeSubEl");
    if (state.menu && titleEl && subEl) {
      titleEl.textContent = state.menu.storeName;
      const badges = [];
      if (state.menu.lockedTableLabel && state.menu.signedTableValid) {
        badges.push('<span class="badge badge-primary">' + GUEST_ICONS.check + " " + esc(L().tablePrefix) + " " + esc(state.menu.lockedTableLabel) + " · " + esc(L().signedOk) + "</span>");
      } else if (state.menu.allowOpenTableSelection && !state.menu.signedTableExpired && state.selectedTable) {
        badges.push('<span class="badge">' + esc(L().tablePrefix) + " " + esc(state.selectedTable) + "</span>");
      }
      if (state.menu.wifiSsid) {
        badges.push('<span class="badge">Wi-Fi: ' + esc(state.menu.wifiSsid) + "</span>");
      }
      if ((state.menu.entryChannel || BOOT.entryChannel) === "NFC") {
        badges.push('<span class="badge badge-primary">' + esc(L().nfcTagBadge) + "</span>");
      }
      subEl.innerHTML = badges.join("");
    }
  }
  function renderBrandHeroAndStory() {
    const bt = state.brandTheme;
    const heroEl = document.getElementById("brandHero");
    const storyEl = document.getElementById("brandStory");
    if (heroEl) {
      const showHero = Boolean(
        state.tab === "menu" && bt && (bt.heroImageUrl || bt.heroTagline || bt.themePreset !== "EMERALD_BISTRO" || bt.layoutPreset === "EDITORIAL_SHOWCASE")
      );
      if (!showHero) {
        if (lastRenderSigs.brandHero !== "HIDDEN") {
          heroEl.style.display = "none";
          heroEl.innerHTML = "";
          lastRenderSigs.brandHero = "HIDDEN";
        }
      } else {
        const addr = state.menu && state.menu.storeAddress ? state.menu.storeAddress : "";
        const storeN = state.menu ? state.menu.storeName : "";
        const nextHeroHtml = (bt.heroImageUrl ? '<img class="brand-hero-media" src="' + esc(bt.heroImageUrl) + '" alt="' + esc(storeN || "Restaurant cover") + '" />' : "") + (bt.heroTagline || addr ? '<div class="brand-hero-body">' + (storeN ? '<span class="brand-hero-kicker">' + esc(storeN) + "</span>" : "") + (bt.heroTagline ? '<p class="brand-hero-tagline">' + esc(bt.heroTagline) + "</p>" : "") + (addr ? '<div style="font-size:12px;color:var(--ink-muted);">' + esc(addr) + "</div>" : "") + "</div>" : "");
        if (!nextHeroHtml) {
          heroEl.style.display = "none";
          lastRenderSigs.brandHero = "HIDDEN";
        } else {
          heroEl.style.display = "block";
          if (lastRenderSigs.brandHero !== nextHeroHtml) {
            heroEl.innerHTML = nextHeroHtml;
            lastRenderSigs.brandHero = nextHeroHtml;
          }
        }
      }
    }
    if (storyEl) {
      const items = bt && Array.isArray(bt.methodHighlights) ? bt.methodHighlights : [];
      if (state.tab !== "menu" || items.length === 0) {
        if (lastRenderSigs.brandStory !== "HIDDEN") {
          storyEl.style.display = "none";
          storyEl.innerHTML = "";
          lastRenderSigs.brandStory = "HIDDEN";
        }
      } else {
        const nextStoryHtml = '<h2 class="craft-title">' + esc(L().craftHighlightsTitle) + '</h2><div class="craft-grid">' + items.map(function(txt, i) {
          return '<div class="craft-item"><span class="craft-num">0' + (i + 1) + "</span><span>" + esc(txt) + "</span></div>";
        }).join("") + "</div>";
        storyEl.style.display = "block";
        if (lastRenderSigs.brandStory !== nextStoryHtml) {
          storyEl.innerHTML = nextStoryHtml;
          lastRenderSigs.brandStory = nextStoryHtml;
        }
      }
    }
  }
  function getTrackerOrderCount() {
    if (state.tableBillSummary && Array.isArray(state.tableBillSummary.orders)) {
      const ids = /* @__PURE__ */ new Set();
      state.tableBillSummary.orders.forEach(function(o) {
        ids.add(o.id);
      });
      state.trackedOrderIds.forEach(function(id) {
        ids.add(id);
      });
      return ids.size;
    }
    return state.trackedOrderIds.length;
  }
  function renderTabs() {
    const tMenu = document.getElementById("tabMenuBtn");
    const tOrd = document.getElementById("tabOrdersBtn");
    if (!tMenu || !tOrd) return;
    tMenu.textContent = L().tabMenu;
    const count = getTrackerOrderCount();
    tOrd.textContent = count > 0 ? L().tabOrders + " (" + count + ")" : L().tabOrders;
    const isMenu = state.tab === "menu";
    tMenu.classList.toggle("active", isMenu);
    tOrd.classList.toggle("active", !isMenu);
    if (typeof tMenu.setAttribute === "function") {
      tMenu.setAttribute("aria-selected", isMenu ? "true" : "false");
      tOrd.setAttribute("aria-selected", !isMenu ? "true" : "false");
    }
    const menuSec = document.getElementById("menuSection");
    const ordSec = document.getElementById("ordersSection");
    const menuCtrl = document.getElementById("menuControls");
    const stickyNav = document.getElementById("stickyNavBand");
    if (menuSec) {
      menuSec.style.display = isMenu ? "block" : "none";
      menuSec.hidden = !isMenu;
    }
    if (ordSec) {
      ordSec.style.display = !isMenu ? "block" : "none";
      ordSec.hidden = isMenu;
    }
    if (menuCtrl) {
      menuCtrl.style.display = isMenu ? "block" : "none";
    }
    if (stickyNav) {
      stickyNav.style.display = isMenu ? "block" : "none";
    }
    renderBrandHeroAndStory();
    renderServiceBar();
  }
  var serviceConfirmTimer = 0;
  var serviceTicker = 0;
  function scheduleServiceCooldownTick() {
    if (typeof window.clearTimeout === "function" && serviceTicker) {
      window.clearTimeout(serviceTicker);
      serviceTicker = 0;
    }
    const now = Date.now();
    const maxUntil = Math.max(
      state.serviceCooldownUntil.CALL_STAFF || 0,
      state.serviceCooldownUntil.REQUEST_BILL || 0
    );
    if (maxUntil > now && typeof window.setTimeout === "function") {
      serviceTicker = window.setTimeout(function() {
        renderServiceBar();
      }, 1e3);
    }
  }
  function openServiceSheet() {
    if (!state.menu || isOrderingLocked()) return;
    renderServiceBar();
    openDialogSheet(document.getElementById("serviceSheetBackdrop"));
  }
  function closeServiceSheet() {
    void closeDialogSheet(document.getElementById("serviceSheetBackdrop"));
  }
  function renderServiceBar() {
    const bar = document.getElementById("serviceBar");
    const openBtn = document.getElementById("openServiceBtn");
    const titleEl = document.getElementById("serviceSheetTitle");
    const canCall = Boolean(state.menu && !isOrderingLocked());
    if (openBtn) {
      openBtn.style.display = canCall ? "inline-flex" : "none";
      if (typeof openBtn.setAttribute === "function") {
        openBtn.setAttribute("aria-label", L().serviceBtnLabel);
        openBtn.setAttribute("title", L().serviceBtnLabel);
      }
    }
    if (titleEl) {
      titleEl.textContent = L().serviceMenuTitle;
    }
    if (!bar) return;
    if (!canCall) {
      if (lastRenderSigs.serviceBar !== "HIDDEN") {
        bar.style.display = "none";
        bar.innerHTML = "";
        lastRenderSigs.serviceBar = "HIDDEN";
      }
      return;
    }
    const now = Date.now();
    const staffLeft = Math.max(0, Math.ceil(((state.serviceCooldownUntil.CALL_STAFF || 0) - now) / 1e3));
    const billLeft = Math.max(0, Math.ceil(((state.serviceCooldownUntil.REQUEST_BILL || 0) - now) / 1e3));
    const staffConfirm = state.servicePendingConfirm === "CALL_STAFF";
    const billConfirm = state.servicePendingConfirm === "REQUEST_BILL";
    const nextHtml = '<button type="button" id="callStaffBtn" class="btn' + (staffConfirm ? " btn-warn" : "") + '"' + (staffLeft > 0 ? " disabled" : "") + ">" + GUEST_ICONS.bell + "<span>" + esc(
      staffLeft > 0 ? L().callStaff + " (" + L().cooldownPrefix + " " + staffLeft + L().secUnit + ")" : staffConfirm ? L().confirmCallStaff : L().callStaff
    ) + '</span></button><button type="button" id="requestBillBtn" class="btn' + (billConfirm ? " btn-warn" : "") + '"' + (billLeft > 0 ? " disabled" : "") + ">" + GUEST_ICONS.receipt + "<span>" + esc(
      billLeft > 0 ? L().requestBill + " (" + L().cooldownPrefix + " " + billLeft + L().secUnit + ")" : billConfirm ? L().confirmRequestBill : L().requestBill
    ) + "</span></button>";
    bar.style.display = "flex";
    if (lastRenderSigs.serviceBar !== nextHtml) {
      let handleServiceBtn2 = function(callType) {
        const curNow = Date.now();
        const curLeft = Math.max(0, Math.ceil(((state.serviceCooldownUntil[callType] || 0) - curNow) / 1e3));
        if (curLeft > 0) return;
        if (state.servicePendingConfirm !== callType) {
          state.servicePendingConfirm = callType;
          renderServiceBar();
          if (typeof window.clearTimeout === "function" && serviceConfirmTimer) {
            window.clearTimeout(serviceConfirmTimer);
          }
          if (typeof window.setTimeout === "function") {
            serviceConfirmTimer = window.setTimeout(function() {
              if (state.servicePendingConfirm === callType) {
                state.servicePendingConfirm = "";
                renderServiceBar();
              }
            }, 5e3);
          }
          return;
        }
        state.servicePendingConfirm = "";
        void sendServiceCall(callType);
      };
      var handleServiceBtn = handleServiceBtn2;
      bar.innerHTML = nextHtml;
      lastRenderSigs.serviceBar = nextHtml;
      document.getElementById("callStaffBtn").onclick = function() {
        handleServiceBtn2("CALL_STAFF");
      };
      document.getElementById("requestBillBtn").onclick = function() {
        handleServiceBtn2("REQUEST_BILL");
      };
    }
    scheduleServiceCooldownTick();
  }
  async function sendServiceCall(callType) {
    if (!state.menu || isOrderingLocked()) return;
    if (BOOT.previewMode) {
      renderServiceBar();
      closeServiceSheet();
      showToast(L().previewModeNotice);
      return;
    }
    const tableToSend = state.menu.lockedTableLabel && state.menu.signedTableValid ? state.menu.lockedTableLabel : state.selectedTable || state.menu.tableLabels && state.menu.tableLabels[0] || "T01";
    try {
      const res = await fetch("/api/guest/service-call?lang=" + encodeURIComponent(state.lang), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          outletId: BOOT.outletId,
          tableLabel: tableToSend,
          signedToken: BOOT.initialToken || "",
          callType,
          entryChannel: BOOT.entryChannel || "QR"
        })
      });
      const data = await res.json().catch(function() {
        return {};
      });
      if (!res.ok) throw new Error(data.error || "HTTP " + res.status);
      state.serviceCooldownUntil[callType] = Date.now() + 15e3;
      renderServiceBar();
      closeServiceSheet();
      showToast(L().serviceCallSent + " (" + tableToSend + ")");
      setBanner(L().serviceCallSent + " (" + tableToSend + ")", "ok", "");
    } catch (err) {
      setBanner(err && err.message ? err.message : L().loadError, "error", "");
    }
  }
  function resolveModifierGroupsForItem(item) {
    if (!state.menu || !item) return [];
    const allGroups = Array.isArray(state.menu.modifierGroups) ? state.menu.modifierGroups : [];
    if (Array.isArray(item.modifierGroupIds)) {
      const groupById = {};
      allGroups.forEach(function(g) {
        groupById[g.id] = g;
      });
      const matched = [];
      item.modifierGroupIds.forEach(function(gid) {
        if (groupById[gid]) matched.push(groupById[gid]);
      });
      return matched;
    }
    return item.isComposite || item.kitchenStation === "BAR" || item.kitchenStation === "MAIN" ? allGroups : [];
  }
  function getVariantCartQty(variantId) {
    return state.cart.reduce(function(sum, l) {
      return l.variantId === variantId ? sum + Number(l.quantityCount || 0) : sum;
    }, 0);
  }
  function quickAddDirect(item, delta) {
    if (!item || !item.isAvailable || isOrderingLocked() || !state.menu) return;
    const maxQty = state.menu.maxQtyPerItem || 20;
    const lineKey = item.variantId + "::::";
    const existingIdx = state.cart.findIndex(function(l) {
      return l.lineKey === lineKey;
    });
    if (existingIdx >= 0) {
      const nextQty = state.cart[existingIdx].quantityCount + delta;
      if (nextQty <= 0) {
        state.cart.splice(existingIdx, 1);
      } else {
        state.cart[existingIdx].quantityCount = Math.min(maxQty, nextQty);
      }
    } else if (delta > 0) {
      state.cart.push({
        lineKey,
        variantId: item.variantId,
        itemName: item.itemName,
        unitPriceSatang: item.priceSatang,
        quantityCount: 1,
        selectedModifierIds: [],
        modifiers: [],
        note: "",
        unavailable: false
      });
    }
    resetCartSubmissionKey();
    persistCartDraft();
    renderCategoriesAndMenu();
    renderCartDock();
    if (delta > 0) {
      showToast(item.itemName + " · " + L().addedToast);
    }
  }
  function setupCatStripEdgeObserver() {
    try {
      if (typeof window.IntersectionObserver !== "function") return;
      if (typeof window.CSS === "object" && window.CSS.supports && window.CSS.supports("animation-timeline", "scroll()")) {
        return;
      }
      const strip = document.getElementById("catStrip");
      if (!strip || !strip.firstElementChild || !strip.lastElementChild) return;
      const first = strip.firstElementChild;
      const last = strip.lastElementChild;
      const obs = new window.IntersectionObserver(function(entries) {
        entries.forEach(function(en) {
          strip.classList.toggle(en.target === first ? "more-start" : "more-end", en.intersectionRatio < 1);
        });
      }, { root: strip, threshold: 1, rootMargin: "1px" });
      obs.observe(first);
      obs.observe(last);
    } catch (_e) {
    }
  }
  function syncSearchVisibility() {
    const isOpen = Boolean(state.searchOpen || state.search.trim().length > 0);
    const wrap = document.getElementById("searchWrap");
    const toggleBtn = document.getElementById("searchToggleBtn");
    if (wrap) {
      wrap.style.display = isOpen ? "block" : "none";
    }
    if (toggleBtn) {
      if (typeof toggleBtn.setAttribute === "function") {
        toggleBtn.setAttribute("aria-expanded", isOpen ? "true" : "false");
        toggleBtn.setAttribute("aria-label", L().searchToggleLabel);
        toggleBtn.setAttribute("title", L().searchToggleLabel);
      }
      if (toggleBtn.classList) {
        toggleBtn.classList.toggle("has-query", state.search.trim().length > 0);
      }
    }
  }
  function renderCategoriesAndMenu() {
    syncSearchVisibility();
    const searchEl = document.getElementById("searchInput");
    if (searchEl) searchEl.placeholder = L().searchPlaceholder;
    const searchLabelEl = document.getElementById("searchInputLabel");
    if (searchLabelEl) searchLabelEl.textContent = L().searchPlaceholder;
    const clearBtn = document.getElementById("searchClearBtn");
    if (clearBtn) {
      clearBtn.style.display = "inline-flex";
      if (typeof clearBtn.setAttribute === "function") {
        clearBtn.setAttribute("aria-label", L().clearSearch);
      }
    }
    const strip = document.getElementById("catStrip");
    const grid = document.getElementById("menuGrid");
    if (!strip || !grid) return;
    if (!state.menu) {
      const loadingHtml = '<div class="empty-state" style="grid-column:1/-1;">' + esc(L().loadingMenu) + "</div>";
      if (lastRenderSigs.menuGrid !== loadingHtml) {
        grid.innerHTML = loadingHtml;
        lastRenderSigs.menuGrid = loadingHtml;
      }
      return;
    }
    const countsByCat = {};
    state.menu.items.forEach(function(it) {
      const cid = it.categoryId || "";
      countsByCat[cid] = (countsByCat[cid] || 0) + 1;
    });
    const catButtons = [
      '<button type="button" class="cat-pill' + (state.selectedCategoryId === "ALL" ? " active" : "") + '" data-cat="ALL"><span>' + esc(L().allCat) + '</span><span class="cat-count tnum">(' + state.menu.items.length + ")</span></button>"
    ];
    state.menu.categories.forEach(function(c) {
      const cnt = countsByCat[c.id] || 0;
      if (cnt === 0) return;
      catButtons.push(
        '<button type="button" class="cat-pill' + (state.selectedCategoryId === c.id ? " active" : "") + '" data-cat="' + esc(c.id) + '"><span>' + esc(c.name) + '</span><span class="cat-count tnum">(' + cnt + ")</span></button>"
      );
    });
    const nextCatHtml = catButtons.join("");
    if (lastRenderSigs.catStrip !== nextCatHtml) {
      strip.innerHTML = nextCatHtml;
      lastRenderSigs.catStrip = nextCatHtml;
      strip.querySelectorAll(".cat-pill").forEach(function(btn) {
        btn.onclick = function() {
          state.selectedCategoryId = btn.getAttribute("data-cat") || "ALL";
          renderCategoriesAndMenu();
          if (typeof btn.scrollIntoView === "function") {
            try {
              btn.scrollIntoView({ block: "nearest", inline: "nearest" });
            } catch (_e) {
            }
          }
        };
      });
      setupCatStripEdgeObserver();
    }
    const q = state.search.trim().toLowerCase();
    const filtered = state.menu.items.filter(function(it) {
      if (state.selectedCategoryId !== "ALL" && it.categoryId !== state.selectedCategoryId) {
        return false;
      }
      if (q) {
        const nameHit = it.itemName.toLowerCase().indexOf(q) !== -1;
        const catHit = it.categoryName.toLowerCase().indexOf(q) !== -1;
        const descHit = it.description ? it.description.toLowerCase().indexOf(q) !== -1 : false;
        if (!nameHit && !catHit && !descHit) return false;
      }
      return true;
    });
    if (filtered.length === 0) {
      const emptyHtml = '<div class="empty-state" style="grid-column:1/-1;">' + esc(L().emptyMenu) + "</div>";
      if (lastRenderSigs.menuGrid !== emptyHtml) {
        grid.innerHTML = emptyHtml;
        lastRenderSigs.menuGrid = emptyHtml;
      }
      return;
    }
    const orderingLocked = isOrderingLocked();
    const bt = state.brandTheme || {};
    const showNumbers = bt.showDishNumbers !== false && bt.layoutPreset !== "QUICK_GRID";
    const showTagsAndDesc = bt.layoutPreset !== "QUICK_GRID";
    const nextGridHtml = filtered.map(function(it, idx) {
      const initials = firstGraphemes(it.itemName || "M", 2);
      const inCartQty = getVariantCartQty(it.variantId);
      const itemModGroups = resolveModifierGroupsForItem(it);
      const indexText = String(idx + 1).padStart(2, "0");
      const imgHtml = it.imageUrl ? '<img src="' + esc(it.imageUrl) + '" alt="' + esc(it.itemName) + '" loading="lazy" />' : '<div class="card-placeholder">' + esc(initials) + "</div>";
      const indexBadgeHtml = showNumbers ? '<span class="card-dish-index">' + indexText + "</span>" : "";
      const qtyOverlayHtml = inCartQty > 0 ? '<span class="card-qty-pill tnum">' + inCartQty + "</span>" : "";
      const canOrderItem = it.isAvailable && !orderingLocked;
      const badgesArr = Array.isArray(it.badges) ? it.badges : [];
      const tagsHtml = badgesArr.length > 0 ? '<div class="card-tags">' + (showTagsAndDesc ? badgesArr : badgesArr.slice(0, 1)).map(function(b) {
        const isFeat = b === "SIGNATURE" || b === "CHEF_PICK";
        return '<span class="dish-tag' + (isFeat ? " featured" : "") + '">' + (isFeat ? GUEST_ICONS.spark : "") + "<span>" + esc(badgeLabel(b)) + "</span></span>";
      }).join("") + "</div>" : "";
      const descHtml = showTagsAndDesc && it.description ? '<p class="card-desc">' + esc(it.description) + "</p>" : "";
      let actionHtml = "";
      if (!it.isAvailable) {
        actionHtml = '<span class="badge badge-danger">' + esc(L().soldOut) + "</span>";
      } else if (!orderingLocked) {
        if (itemModGroups.length === 0) {
          if (inCartQty > 0) {
            actionHtml = '<div class="card-stepper"><button type="button" data-qdelta="-1" data-qvid="' + esc(it.variantId) + '" aria-label="Decrease">' + GUEST_ICONS.minus + '</button><span class="tnum">' + inCartQty + '</span><button type="button" data-qdelta="1" data-qvid="' + esc(it.variantId) + '" aria-label="Increase">' + GUEST_ICONS.plus + "</button></div>";
          } else {
            actionHtml = '<button type="button" class="plus-chip quick-add-btn" data-qadd="' + esc(it.variantId) + '" aria-label="' + esc(L().addToCart + " " + it.itemName) + '">' + GUEST_ICONS.plus + "</button>";
          }
        } else {
          actionHtml = '<button type="button" class="plus-chip quick-mod-btn" data-openmod="' + esc(it.variantId) + '" aria-label="' + esc(L().customize + " " + it.itemName) + '">' + GUEST_ICONS.plus + "</button>";
        }
      }
      const cardClass = !it.isAvailable ? " soldout" : orderingLocked ? " locked" : "";
      const wrapClass = "menu-card" + (!it.isAvailable ? " soldout" : "") + (inCartQty > 0 ? " in-cart" : "");
      return '<article class="' + wrapClass + '"><button type="button" class="card' + cardClass + '" data-vid="' + esc(it.variantId) + '"' + (canOrderItem ? "" : " disabled") + '><div class="card-img-wrap">' + imgHtml + indexBadgeHtml + qtyOverlayHtml + '</div><div class="card-body"><header><span class="card-cat">' + esc(it.categoryName) + '</span><h2 class="card-name">' + esc(it.itemName) + "</h2></header>" + descHtml + tagsHtml + '</div></button><footer class="card-footer"><span class="card-price tnum">' + esc(formatSatang(it.priceSatang)) + "</span>" + actionHtml + "</footer></article>";
    }).join("");
    if (lastRenderSigs.menuGrid === nextGridHtml) {
      return;
    }
    grid.innerHTML = nextGridHtml;
    lastRenderSigs.menuGrid = nextGridHtml;
    grid.querySelectorAll(".card[data-vid]").forEach(function(card) {
      card.onclick = function() {
        if (isOrderingLocked()) return;
        const vid = card.getAttribute("data-vid");
        const found = state.menu.items.find(function(x) {
          return x.variantId === vid;
        });
        if (found && found.isAvailable) {
          openItemSheet(found);
        }
      };
    });
    grid.querySelectorAll(".quick-add-btn[data-qadd]").forEach(function(btn) {
      btn.onclick = function() {
        const vid = btn.getAttribute("data-qadd");
        const found = state.menu.items.find(function(x) {
          return x.variantId === vid;
        });
        if (found) quickAddDirect(found, 1);
      };
    });
    grid.querySelectorAll("button[data-qdelta]").forEach(function(btn) {
      btn.onclick = function() {
        const vid = btn.getAttribute("data-qvid");
        const delta = Number(btn.getAttribute("data-qdelta") || 0);
        const found = state.menu.items.find(function(x) {
          return x.variantId === vid;
        });
        if (found && delta) quickAddDirect(found, delta);
      };
    });
    grid.querySelectorAll(".quick-mod-btn[data-openmod]").forEach(function(btn) {
      btn.onclick = function() {
        if (isOrderingLocked()) return;
        const vid = btn.getAttribute("data-openmod");
        const found = state.menu.items.find(function(x) {
          return x.variantId === vid;
        });
        if (found && found.isAvailable) openItemSheet(found);
      };
    });
  }
  function computeCartLineTotalSatang(line) {
    const modSum = line.modifiers.reduce(function(s, m) {
      return s + Number(m.priceDeltaSatang || 0);
    }, 0);
    return Math.max(0, (Number(line.unitPriceSatang || 0) + modSum) * Number(line.quantityCount || 1));
  }
  function renderCartDock() {
    const dock = document.getElementById("cartDock");
    if (!dock) return;
    const totalCount = state.cart.reduce(function(s, l) {
      return s + l.quantityCount;
    }, 0);
    if (totalCount === 0 || state.tab !== "menu" || isOrderingLocked()) {
      dock.style.display = "none";
      return;
    }
    const totalSatang = state.cart.reduce(function(s, l) {
      return s + computeCartLineTotalSatang(l);
    }, 0);
    dock.style.display = "block";
    document.getElementById("cartDockLabel").innerHTML = GUEST_ICONS.cart + "<span>" + esc(L().viewCart + " (" + totalCount + " " + L().itemsUnit + ")") + "</span>";
    document.getElementById("cartDockTotal").textContent = formatSatang(totalSatang);
  }
  var cachedDisplayTransition = null;
  function canTransitionDisplay() {
    if (cachedDisplayTransition !== null) return cachedDisplayTransition;
    try {
      if (!window.CSS || !window.CSS.supports || !window.CSS.supports("transition-behavior", "allow-discrete") || !document.body) {
        cachedDisplayTransition = false;
        return false;
      }
      const probe = document.createElement("div");
      probe.style.cssText = "transition: display 1s allow-discrete !important; display: block;";
      document.body.appendChild(probe);
      window.getComputedStyle(probe).display;
      probe.style.display = "none";
      cachedDisplayTransition = window.getComputedStyle(probe).display === "block";
      probe.remove();
      return cachedDisplayTransition;
    } catch (_e) {
      cachedDisplayTransition = false;
      return false;
    }
  }
  function supportsTopLayerExit() {
    try {
      return Boolean(window.CSS && window.CSS.supports && window.CSS.supports("overlay", "auto") && canTransitionDisplay());
    } catch (_e) {
      return false;
    }
  }
  function openDialogSheet(el) {
    if (!el) return;
    if (typeof el.removeAttribute === "function") {
      el.removeAttribute("data-closing");
    }
    el.classList.add("open");
    if (typeof el.showModal === "function" && !el.open) {
      try {
        el.showModal();
      } catch (_e) {
      }
    }
  }
  async function closeDialogSheet(el) {
    if (!el) return;
    el.classList.remove("open");
    if (typeof el.close === "function" && el.open) {
      if (!supportsTopLayerExit() && typeof el.setAttribute === "function" && typeof el.getAnimations === "function") {
        try {
          el.setAttribute("data-closing", "");
          const anims = el.getAnimations({ subtree: true });
          if (anims.length > 0) {
            await Promise.race([
              Promise.allSettled(anims.map(function(a) {
                return a.finished;
              })),
              new Promise(function(r) {
                if (typeof window.setTimeout === "function") window.setTimeout(r, 350);
                else r();
              })
            ]);
          }
          if (!el.hasAttribute("data-closing")) return;
          el.removeAttribute("data-closing");
        } catch (_e) {
          try {
            el.removeAttribute("data-closing");
          } catch (_e2) {
          }
        }
      }
      try {
        el.close();
      } catch (_e3) {
      }
    }
  }
  function wireDialogBehaviors(dlg, onDismissed) {
    if (!dlg || typeof dlg.addEventListener !== "function") return;
    dlg.addEventListener("cancel", function(ev) {
      ev.preventDefault();
      void closeDialogSheet(dlg).then(onDismissed);
    });
    let hasClosedBy = false;
    try {
      hasClosedBy = typeof HTMLDialogElement !== "undefined" && "closedBy" in HTMLDialogElement.prototype;
    } catch (_e) {
      hasClosedBy = false;
    }
    if (!hasClosedBy) {
      let pressedOutside = false;
      const isOutside = function(ev) {
        if (!dlg.getBoundingClientRect) return false;
        const r = dlg.getBoundingClientRect();
        return ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom;
      };
      dlg.addEventListener("pointerdown", function(ev) {
        pressedOutside = isOutside(ev);
      });
      dlg.addEventListener("pointerup", function(ev) {
        if (pressedOutside && isOutside(ev)) {
          pressedOutside = false;
          void closeDialogSheet(dlg).then(onDismissed);
        }
        pressedOutside = false;
      });
    }
  }
  function openItemSheet(item) {
    if (!state.menu || isOrderingLocked()) return;
    state.activeItem = item;
    state.itemQty = 1;
    state.itemMods = {};
    state.itemNote = "";
    state.itemValidationAttempted = false;
    state.itemError = "";
    state.itemGroupHint = "";
    const groups = resolveModifierGroupsForItem(item);
    groups.forEach(function(g) {
      if (g.selectionType === "SINGLE" && Number(g.minSelections || 0) >= 1 && Array.isArray(g.modifiers) && g.modifiers.length > 0) {
        const preferred = g.modifiers.find(function(m) {
          return m.id === "MOD-SWEET-100";
        });
        if (preferred) state.itemMods[g.id] = [preferred.id];
      }
    });
    renderItemSheet();
    openDialogSheet(document.getElementById("itemSheetBackdrop"));
  }
  function closeItemSheet() {
    void closeDialogSheet(document.getElementById("itemSheetBackdrop"));
    state.activeItem = null;
    state.itemError = "";
    state.itemValidationAttempted = false;
  }
  function findMissingRequiredGroups(groups) {
    const missing = [];
    groups.forEach(function(g) {
      const minReq = Number(g.minSelections || 0);
      if (minReq > 0 && Array.isArray(g.modifiers) && g.modifiers.length > 0) {
        const picked = state.itemMods[g.id] || [];
        if (picked.length < minReq) {
          missing.push(g);
        }
      }
    });
    return missing;
  }
  function renderItemSheet() {
    const item = state.activeItem;
    if (!item || !state.menu) return;
    const maxQty = state.menu.maxQtyPerItem || 20;
    const groups = resolveModifierGroupsForItem(item);
    let modDeltaPerUnit = 0;
    const selectedModObjs = [];
    groups.forEach(function(g) {
      const picked = state.itemMods[g.id] || [];
      picked.forEach(function(mid) {
        const m = g.modifiers.find(function(x) {
          return x.id === mid;
        });
        if (m) {
          modDeltaPerUnit += Number(m.priceDeltaSatang || 0);
          selectedModObjs.push(m);
        }
      });
    });
    const lineTotal = Math.max(0, (Number(item.priceSatang) + modDeltaPerUnit) * state.itemQty);
    const missingGroups = state.itemValidationAttempted ? findMissingRequiredGroups(groups) : [];
    const missingSet = {};
    missingGroups.forEach(function(g) {
      missingSet[g.id] = true;
    });
    const itemBadges = Array.isArray(item.badges) ? item.badges : [];
    let html = '<div class="sheet-header"><div style="display:flex;align-items:flex-start;gap:12px;min-width:0;">' + (item.imageUrl ? '<img class="sheet-item-thumb" src="' + esc(item.imageUrl) + '" alt="' + esc(item.itemName) + '" />' : "") + '<div style="min-width:0;"><h1 class="sheet-title" id="itemSheetTitle">' + esc(item.itemName) + '</h1><div class="store-sub tnum">' + esc(formatSatang(item.priceSatang)) + (item.unitName ? " / " + esc(item.unitName) : "") + " · " + esc(item.categoryName) + "</div>" + (item.description ? '<p style="margin:6px 0 0;font-size:13px;color:var(--ink-soft);">' + esc(item.description) + "</p>" : "") + (itemBadges.length > 0 ? '<div class="card-tags" style="margin-top:6px;">' + itemBadges.map(function(b) {
      return '<span class="dish-tag">' + esc(badgeLabel(b)) + "</span>";
    }).join("") + "</div>" : "") + '</div></div><button type="button" class="close-btn" id="closeItemSheetBtn" aria-label="Close">' + GUEST_ICONS.close + "</button></div>";
    groups.forEach(function(g) {
      const picked = state.itemMods[g.id] || [];
      const minReq = Number(g.minSelections || 0);
      const maxAllow = Number(g.maxSelections || (g.selectionType === "SINGLE" ? 1 : g.modifiers.length));
      const isGroupInvalid = Boolean(missingSet[g.id]);
      const ruleLabel = minReq > 0 && g.modifiers.length > 0 ? L().requiredPick + " " + minReq : g.selectionType === "SINGLE" ? L().pickOne : L().pickMany + (maxAllow > 0 && maxAllow < g.modifiers.length ? " (" + L().maxPickPrefix + " " + maxAllow + ")" : "");
      const badgeClass = minReq > 0 && g.modifiers.length > 0 ? "badge badge-primary" : "badge";
      html += '<div class="mod-group' + (isGroupInvalid ? " invalid" : "") + '" id="modgrp-' + esc(g.id) + '">';
      html += '<div class="mod-group-title"><span>' + esc(g.name) + '</span><span class="' + badgeClass + '">' + esc(ruleLabel) + "</span></div>";
      if (isGroupInvalid) {
        html += '<div class="field-error-text" role="alert">' + GUEST_ICONS.alert + "<span>" + esc(L().requiredPick + " " + minReq) + "</span></div>";
      } else if (state.itemGroupHint === g.id) {
        html += '<div class="field-error-text" style="color:var(--warn);">' + GUEST_ICONS.alert + "<span>" + esc(L().maxReachedNote) + "</span></div>";
      }
      g.modifiers.forEach(function(m) {
        const isSel = picked.indexOf(m.id) !== -1;
        const deltaText = m.priceDeltaSatang > 0 ? "+" + formatSatang(m.priceDeltaSatang) : m.priceDeltaSatang < 0 ? formatSatang(m.priceDeltaSatang) : L().free;
        const icon = g.selectionType === "SINGLE" ? isSel ? GUEST_ICONS.radioOn : GUEST_ICONS.radioOff : isSel ? GUEST_ICONS.boxOn : GUEST_ICONS.boxOff;
        html += '<button type="button" class="mod-option' + (isSel ? " selected" : "") + '" data-gid="' + esc(g.id) + '" data-mid="' + esc(m.id) + '" data-seltype="' + esc(g.selectionType) + '" aria-pressed="' + (isSel ? "true" : "false") + '"><span class="mod-opt-left">' + icon + "<span>" + esc(m.name) + '</span></span><span class="tnum" style="font-size:13px;color:var(--ink-soft);">' + esc(deltaText) + "</span></button>";
      });
      html += "</div>";
    });
    const receiptRowsHtml = '<div class="receipt-breakdown"><div class="receipt-row"><span>' + esc(L().receiptBreakdownBase) + '</span><span class="tnum">' + esc(formatSatang(item.priceSatang)) + "</span></div>" + selectedModObjs.map(function(m) {
      const d = m.priceDeltaSatang > 0 ? "+" + formatSatang(m.priceDeltaSatang) : m.priceDeltaSatang < 0 ? formatSatang(m.priceDeltaSatang) : L().free;
      return '<div class="receipt-row"><span>+ ' + esc(m.name) + '</span><span class="tnum">' + esc(d) + "</span></div>";
    }).join("") + (state.itemQty > 1 ? '<div class="receipt-row" style="border-top:1px solid var(--hairline);padding-top:3px;font-weight:700;color:var(--ink);"><span>' + esc(L().qtyLabel) + " × " + state.itemQty + '</span><span class="tnum">' + esc(formatSatang(lineTotal)) + "</span></div>" : "") + "</div>";
    html += '<label class="field-label" for="itemNoteInput"><span>' + esc(L().noteLabel) + '</span><span class="tnum" id="itemNoteLen">' + state.itemNote.length + '/120</span></label><input type="text" id="itemNoteInput" class="input" maxlength="120" value="' + esc(state.itemNote) + '" placeholder="' + esc(L().notePlaceholder) + '" /><div class="qty-row"><span style="font-weight:700;">' + esc(L().qtyLabel) + '</span><div class="stepper"><button type="button" id="qtyMinusBtn" aria-label="Decrease">' + GUEST_ICONS.minus + '</button><span class="tnum">' + state.itemQty + '</span><button type="button" id="qtyPlusBtn" aria-label="Increase">' + GUEST_ICONS.plus + '</button></div></div><div class="sheet-sticky-cta">' + (selectedModObjs.length > 0 || state.itemQty > 1 ? receiptRowsHtml : "") + (state.itemError ? '<div id="itemSheetAlert" class="banner banner-warn" role="alert" style="margin-bottom:8px;"><span>' + esc(state.itemError) + "</span></div>" : "") + '<button type="button" id="confirmAddItemBtn" class="btn btn-primary" style="width:100%;min-height:48px;font-size:15px;">' + esc(L().addToCart) + ' · <span class="tnum">' + esc(formatSatang(lineTotal)) + "</span></button></div>";
    const container = document.getElementById("itemSheetContent");
    if (!container) return;
    container.innerHTML = html;
    document.getElementById("closeItemSheetBtn").onclick = closeItemSheet;
    document.getElementById("itemNoteInput").oninput = function(e) {
      state.itemNote = e.target.value;
      const cntEl = document.getElementById("itemNoteLen");
      if (cntEl) cntEl.textContent = String(state.itemNote.length) + "/120";
    };
    document.getElementById("qtyMinusBtn").onclick = function() {
      if (state.itemQty > 1) {
        state.itemQty -= 1;
        renderItemSheet();
      }
    };
    document.getElementById("qtyPlusBtn").onclick = function() {
      if (state.itemQty < maxQty) {
        state.itemQty += 1;
        renderItemSheet();
      }
    };
    container.querySelectorAll(".mod-option").forEach(function(opt) {
      opt.onclick = function() {
        const gid = opt.getAttribute("data-gid");
        const mid = opt.getAttribute("data-mid");
        const selType = opt.getAttribute("data-seltype");
        const grp = groups.find(function(x) {
          return x.id === gid;
        });
        const cur = state.itemMods[gid] || [];
        const minReq = grp ? Number(grp.minSelections || 0) : 0;
        const maxAllow = grp ? Number(grp.maxSelections || 99) : 99;
        state.itemGroupHint = "";
        state.itemError = "";
        if (selType === "SINGLE") {
          if (cur[0] === mid) {
            if (minReq === 0) state.itemMods[gid] = [];
          } else {
            state.itemMods[gid] = [mid];
          }
        } else {
          if (cur.indexOf(mid) !== -1) {
            if (cur.length - 1 >= minReq || !state.itemValidationAttempted) {
              state.itemMods[gid] = cur.filter(function(x) {
                return x !== mid;
              });
            }
          } else {
            if (maxAllow > 0 && cur.length >= maxAllow) {
              state.itemGroupHint = gid;
            } else {
              state.itemMods[gid] = cur.concat([mid]);
            }
          }
        }
        renderItemSheet();
      };
    });
    document.getElementById("confirmAddItemBtn").onclick = function() {
      const missing = findMissingRequiredGroups(groups);
      if (missing.length > 0) {
        state.itemValidationAttempted = true;
        state.itemError = L().missingReqGroup;
        renderItemSheet();
        announcePolite(L().missingReqGroup);
        const firstMissing = document.getElementById("modgrp-" + missing[0].id);
        if (firstMissing && typeof firstMissing.scrollIntoView === "function") {
          try {
            firstMissing.scrollIntoView({ block: "nearest" });
          } catch (_e) {
          }
        }
        return;
      }
      const modIds = selectedModObjs.map(function(m) {
        return m.id;
      }).sort();
      const noteTrim = state.itemNote.trim();
      const lineKey = item.variantId + "::" + modIds.join(",") + "::" + noteTrim;
      const existing = state.cart.find(function(l) {
        return l.lineKey === lineKey;
      });
      if (existing) {
        existing.quantityCount = Math.min(maxQty, existing.quantityCount + state.itemQty);
        existing.unavailable = false;
      } else {
        state.cart.push({
          lineKey,
          variantId: item.variantId,
          itemName: item.itemName,
          unitPriceSatang: item.priceSatang,
          quantityCount: state.itemQty,
          selectedModifierIds: modIds,
          modifiers: selectedModObjs,
          note: noteTrim,
          unavailable: false
        });
      }
      closeItemSheet();
      resetCartSubmissionKey();
      persistCartDraft();
      renderCategoriesAndMenu();
      renderCartDock();
      showToast(item.itemName + " · " + L().addedToast);
    };
  }
  function reconcileCartWithMenu() {
    if (!state.menu || !Array.isArray(state.menu.items)) return;
    const byVid = {};
    state.menu.items.forEach(function(it) {
      byVid[it.variantId] = it;
    });
    let changed = false;
    state.cart.forEach(function(line) {
      const item = byVid[line.variantId];
      const isUnavail = !item || !item.isAvailable;
      if (Boolean(line.unavailable) !== isUnavail) {
        line.unavailable = isUnavail;
        changed = true;
      }
      if (item && item.priceSatang !== line.unitPriceSatang) {
        line.unitPriceSatang = item.priceSatang;
        line.itemName = item.itemName;
        changed = true;
      }
    });
    if (changed) persistCartDraft();
  }
  function openCartSheet() {
    if (!state.menu || isOrderingLocked()) return;
    state.cartError = "";
    lastRenderSigs.cartSheet = "";
    reconcileCartWithMenu();
    renderCartSheet();
    openDialogSheet(document.getElementById("cartSheetBackdrop"));
    if (!BOOT.previewMode) void loadMenu({ silent: true });
  }
  function closeCartSheet() {
    state.cartError = "";
    lastRenderSigs.cartSheet = "";
    void closeDialogSheet(document.getElementById("cartSheetBackdrop"));
  }
  function renderCartSheet(forceRender) {
    const container = document.getElementById("cartSheetContent");
    if (!container || !state.menu) return;
    reconcileCartWithMenu();
    const maxQty = state.menu.maxQtyPerItem || 20;
    const isLockedTable = Boolean(state.menu.lockedTableLabel && state.menu.signedTableValid);
    const orderingLocked = isOrderingLocked();
    const unavailableCount = state.cart.filter(function(l) {
      return Boolean(l.unavailable);
    }).length;
    const subtotal = state.cart.reduce(function(s, l) {
      return s + computeCartLineTotalSatang(l);
    }, 0);
    const cartSheetSig = JSON.stringify({
      lang: state.lang,
      submitting: state.submitting,
      cartError: state.cartError,
      isLockedTable,
      lockedTableLabel: state.menu.lockedTableLabel || "",
      selectedTable: state.selectedTable || "",
      tableLabels: state.menu.tableLabels || [],
      orderingLocked,
      lockReason: orderingLocked ? getLockReasonText() : "",
      unavailableCount,
      subtotal,
      lines: state.cart.map(function(l) {
        return {
          k: l.lineKey,
          q: l.quantityCount,
          p: l.unitPriceSatang,
          n: l.itemName,
          u: Boolean(l.unavailable),
          m: l.modifiers.map(function(x) {
            return x.id + ":" + x.priceDeltaSatang;
          }),
          note: l.note
        };
      })
    });
    if (!forceRender && lastRenderSigs.cartSheet === cartSheetSig) {
      return;
    }
    lastRenderSigs.cartSheet = cartSheetSig;
    let html = '<div class="sheet-header"><h1 class="sheet-title" id="cartSheetTitle">' + esc(L().cartTitle) + '</h1><button type="button" class="close-btn" id="closeCartSheetBtn" aria-label="Close">' + GUEST_ICONS.close + "</button></div>";
    if (orderingLocked) {
      html += '<div class="banner banner-warn" style="margin-bottom:12px;"><span>' + esc(getLockReasonText()) + "</span></div>";
    } else if (isLockedTable) {
      html += '<div class="banner banner-ok" style="margin-bottom:12px;"><span>' + GUEST_ICONS.check + " " + esc(L().tablePrefix) + " <strong>" + esc(state.menu.lockedTableLabel) + "</strong> · " + esc(L().signedOk) + "</span></div>";
    } else {
      html += '<label class="field-label" for="tableSelect">' + esc(L().selectTableLabel) + "</label>";
      html += '<select id="tableSelect" class="select">';
      (state.menu.tableLabels || []).forEach(function(tbl) {
        const sel = tbl.toUpperCase() === String(state.selectedTable || "").toUpperCase() ? " selected" : "";
        html += '<option value="' + esc(tbl) + '"' + sel + ">" + esc(tbl) + "</option>";
      });
      html += "</select>";
    }
    if (unavailableCount > 0) {
      html += '<div class="banner banner-warn" role="alert" style="margin-bottom:10px;"><span>' + esc(L().unavailableInCartBanner) + '</span><button type="button" class="btn btn-sm btn-danger-soft" id="removeUnavailableBtn">' + esc(L().removeUnavailableBtn + " (" + unavailableCount + ")") + "</button></div>";
    }
    state.cart.forEach(function(line, idx) {
      const modsStr = line.modifiers.map(function(m) {
        return m.name;
      }).join(", ");
      const lineTotal = computeCartLineTotalSatang(line);
      html += '<div class="cart-line' + (line.unavailable ? " unavailable" : "") + '"><div style="flex:1;min-width:0;"><div style="font-weight:700;display:flex;align-items:center;gap:6px;flex-wrap:wrap;"><span>' + esc(line.itemName) + "</span>" + (line.unavailable ? '<span class="badge badge-danger">' + esc(L().soldOut) + "</span>" : "") + "</div>" + (modsStr ? '<div style="font-size:12px;color:var(--ink-muted);">+ ' + esc(modsStr) + "</div>" : "") + (line.note ? '<div style="font-size:12px;color:var(--primary-text);">Note: ' + esc(line.note) + "</div>" : "") + '<div class="tnum" style="font-size:13px;font-weight:700;margin-top:4px;">' + esc(formatSatang(lineTotal)) + '</div></div><div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px;"><div class="stepper"><button type="button" data-cidx="' + idx + '" data-cdelta="-1" aria-label="Decrease">' + GUEST_ICONS.minus + '</button><span class="tnum">' + line.quantityCount + '</span><button type="button" data-cidx="' + idx + '" data-cdelta="1" aria-label="Increase">' + GUEST_ICONS.plus + '</button></div><button type="button" class="btn btn-sm" data-cremove="' + idx + '">' + GUEST_ICONS.trash + "<span>" + esc(L().remove) + "</span></button></div></div>";
    });
    html += '<label class="field-label" for="custNameInput" style="margin-top:10px;">' + esc(L().customerNameLabel) + '</label><input type="text" id="custNameInput" class="input" maxlength="50" autocomplete="name" value="' + esc(state.customerName) + '" placeholder="' + esc(L().customerNamePlaceholder) + '" /><label class="field-label" for="custNoteInput">' + esc(L().orderNoteLabel) + '</label><input type="text" id="custNoteInput" class="input" maxlength="160" value="' + esc(state.customerNote) + '" /><div class="sheet-sticky-cta">' + (state.cartError ? '<div id="cartSheetAlert" class="banner banner-warn" role="alert" style="margin-bottom:8px;"><span>' + GUEST_ICONS.alert + " " + esc(state.cartError) + "</span></div>" : "") + '<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0 10px;"><span style="font-size:13px;color:var(--ink-muted);">' + esc(L().estimatedTotal) + '</span><strong class="tnum" style="font-size:19px;color:var(--ink);">' + esc(formatSatang(subtotal)) + '</strong></div><button type="button" id="submitOrderBtn" class="btn btn-primary" style="width:100%;min-height:50px;font-size:15px;"' + (state.submitting || state.cart.length === 0 || orderingLocked || unavailableCount > 0 ? " disabled" : "") + ">" + esc(state.submitting ? L().sending : L().placeOrder) + "</button></div>";
    container.innerHTML = html;
    document.getElementById("closeCartSheetBtn").onclick = closeCartSheet;
    const rmUnavailBtn = document.getElementById("removeUnavailableBtn");
    if (rmUnavailBtn) {
      rmUnavailBtn.onclick = function() {
        state.cart = state.cart.filter(function(l) {
          return !l.unavailable;
        });
        state.cartError = "";
        resetCartSubmissionKey();
        persistCartDraft();
        renderCategoriesAndMenu();
        renderCartDock();
        if (state.cart.length === 0) closeCartSheet();
        else renderCartSheet();
      };
    }
    const tblSel = document.getElementById("tableSelect");
    if (tblSel) {
      tblSel.onchange = function(e) {
        state.selectedTable = e.target.value;
        persistCartDraft();
        renderTopbar();
      };
    }
    document.getElementById("custNameInput").oninput = function(e) {
      state.customerName = e.target.value;
      persistCartDraft();
    };
    document.getElementById("custNoteInput").oninput = function(e) {
      state.customerNote = e.target.value;
      persistCartDraft();
    };
    container.querySelectorAll("button[data-cidx]").forEach(function(btn) {
      btn.onclick = function() {
        const idx = Number(btn.getAttribute("data-cidx"));
        const delta = Number(btn.getAttribute("data-cdelta"));
        const item = state.cart[idx];
        if (!item) return;
        state.cartError = "";
        const nextQty = item.quantityCount + delta;
        if (nextQty <= 0) {
          state.cart.splice(idx, 1);
        } else {
          item.quantityCount = Math.min(maxQty, nextQty);
        }
        resetCartSubmissionKey();
        persistCartDraft();
        renderCategoriesAndMenu();
        renderCartDock();
        if (state.cart.length === 0) {
          closeCartSheet();
        } else {
          renderCartSheet();
        }
      };
    });
    container.querySelectorAll("button[data-cremove]").forEach(function(btn) {
      btn.onclick = function() {
        const idx = Number(btn.getAttribute("data-cremove"));
        state.cartError = "";
        state.cart.splice(idx, 1);
        resetCartSubmissionKey();
        persistCartDraft();
        renderCategoriesAndMenu();
        renderCartDock();
        if (state.cart.length === 0) {
          closeCartSheet();
        } else {
          renderCartSheet();
        }
      };
    });
    document.getElementById("submitOrderBtn").onclick = submitGuestOrder;
  }
  async function submitGuestOrder() {
    if (state.submitting || state.cart.length === 0 || !state.menu) return;
    if (BOOT.previewMode) {
      closeCartSheet();
      showToast(L().previewModeNotice);
      return;
    }
    if (isOrderingLocked()) {
      state.cartError = getLockReasonText();
      setBanner(state.cartError, "error", state.menu.signedTableExpired ? "expired" : "required");
      renderCartSheet();
      return;
    }
    const tableToSend = state.menu.lockedTableLabel && state.menu.signedTableValid ? state.menu.lockedTableLabel : state.selectedTable || state.menu.tableLabels && state.menu.tableLabels[0] || "T01";
    if (!state.cartSubmissionKey) {
      resetCartSubmissionKey();
    }
    state.cartError = "";
    state.submitting = true;
    renderCartSheet();
    try {
      const payload = {
        outletId: BOOT.outletId,
        tableLabel: tableToSend,
        signedToken: BOOT.initialToken || "",
        customerName: state.customerName.trim(),
        customerNote: state.customerNote.trim(),
        clientSubmissionKey: state.cartSubmissionKey,
        entryChannel: BOOT.entryChannel || "QR",
        lines: state.cart.map(function(l) {
          return {
            variantId: l.variantId,
            quantityCount: l.quantityCount,
            selectedModifierIds: l.selectedModifierIds,
            note: l.note
          };
        })
      };
      const res = await fetch("/api/guest/orders?lang=" + encodeURIComponent(state.lang), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const data = await res.json().catch(function() {
        return {};
      });
      if (!res.ok) {
        throw new Error(data.error || "HTTP " + res.status);
      }
      const created = data.order;
      if (created && created.id) {
        state.trackedOrders[created.id] = created;
        if (created.trackingToken) {
          state.trackedOrderTokens[created.id] = created.trackingToken;
        }
        state.trackedOrderIds = [created.id].concat(
          state.trackedOrderIds.filter(function(x) {
            return x !== created.id;
          })
        ).slice(0, 15);
        try {
          window.localStorage.setItem(STORAGE_ORDERS_KEY, JSON.stringify(state.trackedOrderIds));
          window.localStorage.setItem(STORAGE_TOKENS_KEY, JSON.stringify(state.trackedOrderTokens));
        } catch (_e) {
        }
        setBanner(L().orderSuccess + " " + created.orderCode, "ok", "");
        showToast(L().orderSuccess + " " + created.orderCode);
      }
      state.cart = [];
      state.cartSubmissionKey = "";
      state.customerNote = "";
      state.cartError = "";
      persistCartDraft();
      closeCartSheet();
      state.tab = "orders";
      renderTabs();
      renderCategoriesAndMenu();
      renderCartDock();
      renderOrdersTracker();
      void pollTrackedOrders();
    } catch (err) {
      const errMsg = err && err.message ? err.message : L().loadError;
      state.cartError = errMsg;
      setBanner(errMsg, "error", "");
      void loadMenu({ silent: true });
    } finally {
      state.submitting = false;
      const cartDlg = document.getElementById("cartSheetBackdrop");
      if (cartDlg && (cartDlg.open || cartDlg.classList && cartDlg.classList.contains("open"))) {
        renderCartSheet();
      }
    }
  }
  function renderOrderCardHtml(ord) {
    const stepIndex = ord.status === "PENDING_CONFIRM" ? 0 : ord.status === "ACCEPTED" ? 1 : ord.status === "PREPARING" ? 2 : ord.status === "READY" || ord.status === "SERVED" ? 3 : -1;
    let statusHtml = "";
    if (ord.status === "REJECTED") {
      statusHtml = '<div class="banner banner-warn" style="margin:10px 0 6px;"><div><strong>' + esc(L().statusRejected) + "</strong>" + (ord.rejectionReason ? "<div>" + esc(L().reasonPrefix) + " " + esc(ord.rejectionReason) + "</div>" : "") + "</div></div>";
    } else if (ord.status === "SETTLED") {
      statusHtml = '<div class="banner banner-ok" style="margin:10px 0 6px;"><strong>' + esc(L().statusSettled) + "</strong></div>";
    } else {
      statusHtml = '<div class="steps"><div class="step' + (stepIndex >= 0 ? " done" : "") + '">' + esc(L().stepPending) + '</div><div class="step' + (stepIndex >= 1 ? " done" : "") + '">' + esc(L().stepAccepted) + '</div><div class="step' + (stepIndex >= 2 ? " done" : "") + '">' + esc(L().stepPreparing) + '</div><div class="step' + (stepIndex >= 3 ? " ready" : "") + '">' + esc(ord.status === "SERVED" ? L().statusServed : L().stepReady) + "</div></div>";
    }
    const linesHtml = (ord.lines || []).map(function(ln) {
      const qty = Math.max(1, Math.round(Number(ln.quantityMilli || 1e3) / 1e3));
      const mods = ln.modifierNames && ln.modifierNames.length > 0 ? " (" + ln.modifierNames.join(", ") + ")" : "";
      return '<div style="display:flex;justify-content:space-between;gap:8px;font-size:13px;padding:3px 0;"><span>' + qty + "x " + esc(ln.itemName + mods) + (ln.note ? " [" + esc(ln.note) + "]" : "") + '</span><span class="tnum" style="font-weight:700;">' + esc(formatSatang(ln.lineTotalSatang)) + "</span></div>";
    }).join("");
    return '<div class="tracker-card"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;"><div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;"><strong style="font-size:16px;">' + esc(ord.orderCode) + '</strong><span class="badge badge-primary">' + esc(L().tablePrefix) + " " + esc(ord.tableLabel) + "</span>" + (ord.customerName ? '<span class="badge">' + esc(ord.customerName) + "</span>" : "") + '</div><strong class="tnum" style="color:var(--primary-text);">' + esc(formatSatang(ord.estimatedTotalSatang)) + "</strong></div>" + statusHtml + '<div style="border-top:1px solid var(--surface-2);padding-top:8px;">' + linesHtml + "</div></div>";
  }
  function renderOrdersTracker() {
    const sec = document.getElementById("ordersSection");
    if (!sec) return;
    const summary = state.tableBillSummary;
    const mergedById = {};
    const orderedIds = [];
    if (summary && Array.isArray(summary.orders)) {
      summary.orders.forEach(function(o) {
        mergedById[o.id] = o;
        orderedIds.push(o.id);
      });
    }
    state.trackedOrderIds.forEach(function(id) {
      const ord = state.trackedOrders[id];
      if (ord && !mergedById[id]) {
        mergedById[id] = ord;
        orderedIds.push(id);
      }
    });
    const ordersDataSig = JSON.stringify({
      lang: state.lang,
      summary: summary || null,
      ids: state.trackedOrderIds,
      orders: orderedIds.map(function(id) {
        return mergedById[id];
      })
    });
    if (lastRenderSigs.ordersData === ordersDataSig) {
      const badgeEl = document.getElementById("ordersSyncBadge");
      if (badgeEl && state.lastOrdersSyncIso) {
        badgeEl.textContent = L().lastUpdated + " " + state.lastOrdersSyncIso;
      }
      return;
    }
    lastRenderSigs.ordersData = ordersDataSig;
    let html = "";
    if (summary) {
      const staffLines = (summary.heldBillLines || []).filter(function(hl) {
        return hl.source === "POS_STAFF";
      });
      html += '<div class="bill-summary-card"><div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;flex-wrap:wrap;"><div><strong style="font-size:16px;">' + esc(L().tableSummaryTitle + " · " + L().tablePrefix + " " + summary.tableLabel) + '</strong><div style="font-size:12px;color:var(--ink-muted);margin-top:2px;">' + esc(L().tableSummaryHint) + "</div></div>" + (state.lastOrdersSyncIso ? '<span class="badge" id="ordersSyncBadge">' + esc(L().lastUpdated + " " + state.lastOrdersSyncIso) + "</span>" : "") + '</div><div style="margin-top:10px;padding-top:10px;border-top:1px solid var(--hairline);display:grid;gap:4px;font-size:13px;"><div style="display:flex;justify-content:space-between;"><span>' + esc(L().confirmedBillLabel) + '</span><strong class="tnum">' + esc(formatSatang(summary.confirmedHeldTotalSatang)) + "</strong></div>" + (summary.pendingConfirmTotalSatang > 0 ? '<div style="display:flex;justify-content:space-between;color:var(--warn);"><span>' + esc(L().pendingBillLabel) + '</span><strong class="tnum">' + esc(formatSatang(summary.pendingConfirmTotalSatang)) + "</strong></div>" : "") + '<div style="display:flex;justify-content:space-between;align-items:center;padding-top:6px;margin-top:4px;border-top:1px solid var(--hairline);font-size:16px;"><strong>' + esc(L().combinedBillLabel) + '</strong><strong class="tnum" style="color:var(--primary-text);">' + esc(formatSatang(summary.combinedEstimatedTotalSatang)) + "</strong></div></div>" + (staffLines.length > 0 ? '<div style="margin-top:10px;padding-top:8px;border-top:1px dashed var(--hairline);font-size:12px;"><div style="font-weight:700;color:var(--ink-muted);margin-bottom:4px;">' + esc(L().staffAddedTag) + "</div>" + staffLines.map(function(hl) {
        const q = Math.max(1, Math.round(Number(hl.quantityMilli || 1e3) / 1e3));
        const mods = Array.isArray(hl.modifierNames) && hl.modifierNames.length > 0 ? " (" + hl.modifierNames.join(", ") + ")" : "";
        return '<div style="display:flex;justify-content:space-between;gap:8px;padding:2px 0;"><span>' + q + "x " + esc(hl.itemName + mods) + '</span><span class="tnum">' + esc(formatSatang(hl.lineTotalSatang)) + "</span></div>";
      }).join("") + "</div>" : "") + "</div>";
    } else if (orderedIds.length > 0) {
      let activeSum = 0;
      orderedIds.forEach(function(id) {
        const ord = mergedById[id];
        if (ord && ord.status !== "REJECTED" && ord.status !== "SETTLED") {
          activeSum += Number(ord.estimatedTotalSatang || 0);
        }
      });
      html += '<div class="bill-summary-card"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;"><div><strong style="font-size:15px;">' + esc(L().deviceSummaryTitle) + '</strong><div style="font-size:12px;color:var(--ink-muted);margin-top:2px;">' + esc(L().deviceSummaryHint) + '</div></div><strong class="tnum" style="font-size:18px;color:var(--primary-text);">' + esc(formatSatang(activeSum)) + "</strong></div></div>";
    }
    if (orderedIds.length === 0 && !summary) {
      sec.innerHTML = '<div class="empty-state"><div style="margin-bottom:12px;">' + esc(L().noOrdersYet) + '</div><button type="button" class="btn btn-primary" id="backToMenuBtn">' + esc(L().orderMore) + "</button></div>";
      const btn2 = document.getElementById("backToMenuBtn");
      if (btn2) btn2.onclick = function() {
        state.tab = "menu";
        renderTabs();
        renderCartDock();
      };
      return;
    }
    const cards = orderedIds.map(function(id) {
      return renderOrderCardHtml(mergedById[id]);
    }).join("");
    const hasFinished = state.trackedOrderIds.some(function(id) {
      const o = state.trackedOrders[id];
      return o && (o.status === "SETTLED" || o.status === "REJECTED");
    });
    sec.innerHTML = html + cards + '<div style="display:flex;gap:8px;flex-wrap:wrap;"><button type="button" class="btn btn-primary" id="orderMoreBtn" style="flex:1;min-height:48px;">' + esc(L().orderMore) + "</button>" + (hasFinished ? '<button type="button" class="btn" id="clearFinishedBtn">' + esc(L().clearFinished) + "</button>" : "") + "</div>";
    const btn = document.getElementById("orderMoreBtn");
    if (btn) btn.onclick = function() {
      state.tab = "menu";
      renderTabs();
      renderCartDock();
    };
    const clearFinBtn = document.getElementById("clearFinishedBtn");
    if (clearFinBtn) {
      clearFinBtn.onclick = function() {
        state.trackedOrderIds = state.trackedOrderIds.filter(function(id) {
          const o = state.trackedOrders[id];
          return !(o && (o.status === "SETTLED" || o.status === "REJECTED"));
        });
        try {
          window.localStorage.setItem(STORAGE_ORDERS_KEY, JSON.stringify(state.trackedOrderIds));
        } catch (_e) {
        }
        renderTabs();
        renderOrdersTracker();
      };
    }
  }
  var pollTrackedOrdersInFlight = false;
  var loadMenuInFlight = false;
  async function pollTrackedOrders() {
    if (BOOT.previewMode || pollTrackedOrdersInFlight) return;
    pollTrackedOrdersInFlight = true;
    try {
      let changed = false;
      if (state.menu && state.menu.signedTableValid && state.menu.lockedTableLabel && BOOT.initialToken) {
        try {
          let tblUrl = "/api/guest/table-orders?t=" + encodeURIComponent(state.menu.lockedTableLabel) + "&s=" + encodeURIComponent(BOOT.initialToken) + "&lang=" + encodeURIComponent(state.lang);
          if (BOOT.outletId && BOOT.outletId !== "OUTLET-HQ") {
            tblUrl += "&o=" + encodeURIComponent(BOOT.outletId);
          }
          const tRes = await fetch(tblUrl);
          if (tRes.ok) {
            const tData = await tRes.json();
            if (tData.tableBillSummary) {
              state.tableBillSummary = tData.tableBillSummary;
              state.lastOrdersSyncIso = (/* @__PURE__ */ new Date()).toTimeString().slice(0, 8);
              changed = true;
            }
          } else if (tRes.status === 403) {
            state.tableBillSummary = null;
            await loadMenu({ silent: true });
            return;
          }
        } catch (_e) {
        }
      }
      for (let i = 0; i < state.trackedOrderIds.length; i++) {
        const id = state.trackedOrderIds[i];
        const existing = state.trackedOrders[id];
        if (existing && (existing.status === "SERVED" || existing.status === "SETTLED" || existing.status === "REJECTED")) {
          continue;
        }
        try {
          const tok = state.trackedOrderTokens[id] || existing && existing.trackingToken || "";
          let statusUrl = "/api/guest/order-status?id=" + encodeURIComponent(id);
          if (tok) statusUrl += "&token=" + encodeURIComponent(tok);
          if (BOOT.outletId && BOOT.outletId !== "OUTLET-HQ") {
            statusUrl += "&o=" + encodeURIComponent(BOOT.outletId);
          }
          const res = await fetch(statusUrl);
          if (res.ok) {
            const data = await res.json();
            if (data.order) {
              state.trackedOrders[id] = data.order;
              changed = true;
            }
          }
        } catch (_e) {
        }
      }
      if (changed) {
        renderTabs();
        if (state.tab === "orders") renderOrdersTracker();
      }
    } finally {
      pollTrackedOrdersInFlight = false;
    }
  }
  function applyLoadedMenuData(data) {
    state.menu = data;
    if (data.brandTheme) {
      applyBrandThemeTokens(data.brandTheme);
    }
    if (data.tableBillSummary !== void 0) {
      state.tableBillSummary = data.tableBillSummary;
      if (data.tableBillSummary) {
        state.lastOrdersSyncIso = (/* @__PURE__ */ new Date()).toTimeString().slice(0, 8);
      }
    }
    const candidateTable = data.lockedTableLabel || state.selectedTable || "";
    if (data.lockedTableLabel && data.signedTableValid) {
      state.selectedTable = data.lockedTableLabel;
    } else if (Array.isArray(data.tableLabels) && data.tableLabels.length > 0) {
      const matchedTable = candidateTable ? data.tableLabels.find(function(tbl) {
        return String(tbl).toUpperCase() === String(candidateTable).toUpperCase();
      }) : null;
      state.selectedTable = matchedTable || data.tableLabels[0];
    } else if (!state.selectedTable) {
      state.selectedTable = data.lockedTableLabel || "T01";
    }
    reconcileCartWithMenu();
    if (data.signedTableExpired) {
      state.cart = [];
      state.tableBillSummary = null;
      persistCartDraft();
      closeItemSheet();
      closeCartSheet();
      setBanner(L().signedExpired, "error", "expired");
    } else if (!data.signedTableValid && !data.allowOpenTableSelection) {
      state.cart = [];
      state.tableBillSummary = null;
      persistCartDraft();
      closeItemSheet();
      closeCartSheet();
      setBanner(L().signedRequiredOnly, "error", "required");
    } else if (state.lockBannerMode) {
      setBanner("", "info", "");
    }
    renderTopbar();
    renderCaptiveBanner();
    renderTabs();
    renderCategoriesAndMenu();
    renderCartDock();
    if (state.tab === "orders") renderOrdersTracker();
    const cartDlg = document.getElementById("cartSheetBackdrop");
    if (cartDlg && (cartDlg.open || cartDlg.classList && cartDlg.classList.contains("open"))) {
      renderCartSheet();
    }
  }
  async function loadMenu(opts) {
    if (BOOT.previewMode && BOOT.previewMenu) {
      applyLoadedMenuData(BOOT.previewMenu);
      return;
    }
    const silent = Boolean(opts && opts.silent);
    if (silent && loadMenuInFlight) return;
    loadMenuInFlight = true;
    try {
      const qs = new URLSearchParams();
      if (BOOT.outletId && BOOT.outletId !== "OUTLET-HQ") qs.set("o", BOOT.outletId);
      if (BOOT.initialTable) qs.set("t", BOOT.initialTable);
      if (BOOT.initialToken) qs.set("s", BOOT.initialToken);
      if (BOOT.entryChannel === "NFC") qs.set("via", "nfc");
      if (BOOT.isCaptiveMode || BOOT.entryChannel === "CAPTIVE") qs.set("captive", "1");
      qs.set("lang", state.lang);
      const res = await fetch("/api/guest/menu" + (qs.toString() ? "?" + qs.toString() : ""));
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || L().loadError);
      applyLoadedMenuData(data);
    } catch (err) {
      if (!silent) {
        setBanner(err && err.message ? err.message : L().loadError, "error", "");
      }
    } finally {
      loadMenuInFlight = false;
    }
  }
  document.querySelectorAll(".lang-btn").forEach(function(btn) {
    btn.onclick = function() {
      state.lang = btn.getAttribute("data-lang") || "th";
      if (state.lockBannerMode === "expired") {
        setBanner(L().signedExpired, "error", "expired");
      } else if (state.lockBannerMode === "required") {
        setBanner(L().signedRequiredOnly, "error", "required");
      }
      renderTopbar();
      renderCaptiveBanner();
      renderTabs();
      renderCategoriesAndMenu();
      renderCartDock();
      if (state.tab === "orders") renderOrdersTracker();
      const itemDlg = document.getElementById("itemSheetBackdrop");
      if (itemDlg && (itemDlg.open || itemDlg.classList && itemDlg.classList.contains("open"))) {
        renderItemSheet();
      }
      const cartDlg = document.getElementById("cartSheetBackdrop");
      if (cartDlg && (cartDlg.open || cartDlg.classList && cartDlg.classList.contains("open"))) {
        renderCartSheet();
      }
    };
  });
  document.getElementById("tabMenuBtn").onclick = function() {
    state.tab = "menu";
    renderTabs();
    renderCartDock();
  };
  document.getElementById("tabOrdersBtn").onclick = function() {
    state.tab = "orders";
    renderTabs();
    renderCartDock();
    renderOrdersTracker();
    void pollTrackedOrders();
  };
  var searchToggle = document.getElementById("searchToggleBtn");
  if (searchToggle) {
    searchToggle.onclick = function() {
      state.searchOpen = !state.searchOpen;
      if (!state.searchOpen && state.search) {
        state.search = "";
        const si = document.getElementById("searchInput");
        if (si) si.value = "";
        renderCategoriesAndMenu();
      } else {
        syncSearchVisibility();
        if (state.searchOpen) {
          const si = document.getElementById("searchInput");
          if (si && typeof si.focus === "function") si.focus();
        }
      }
    };
  }
  document.getElementById("searchInput").oninput = function(e) {
    state.search = e.target.value;
    if (state.search.length > 0) state.searchOpen = true;
    renderCategoriesAndMenu();
  };
  var searchClr = document.getElementById("searchClearBtn");
  if (searchClr) {
    searchClr.onclick = function() {
      const hadQuery = state.search.trim().length > 0;
      state.search = "";
      const si = document.getElementById("searchInput");
      if (si) {
        si.value = "";
      }
      if (!hadQuery) {
        state.searchOpen = false;
      } else if (si && typeof si.focus === "function") {
        si.focus();
      }
      renderCategoriesAndMenu();
    };
  }
  var openSvcBtn = document.getElementById("openServiceBtn");
  if (openSvcBtn) openSvcBtn.onclick = openServiceSheet;
  var closeSvcBtn = document.getElementById("closeServiceSheetBtn");
  if (closeSvcBtn) closeSvcBtn.onclick = closeServiceSheet;
  var svcDlgEl = document.getElementById("serviceSheetBackdrop");
  if (svcDlgEl) {
    svcDlgEl.onclick = function(e) {
      if (e.target === e.currentTarget) closeServiceSheet();
    };
    wireDialogBehaviors(svcDlgEl, function() {
      state.servicePendingConfirm = "";
    });
  }
  document.getElementById("openCartBtn").onclick = openCartSheet;
  var itemDlgEl = document.getElementById("itemSheetBackdrop");
  if (itemDlgEl) {
    itemDlgEl.onclick = function(e) {
      if (e.target === e.currentTarget) closeItemSheet();
    };
    wireDialogBehaviors(itemDlgEl, function() {
      state.activeItem = null;
      state.itemError = "";
    });
  }
  var cartDlgEl = document.getElementById("cartSheetBackdrop");
  if (cartDlgEl) {
    cartDlgEl.onclick = function(e) {
      if (e.target === e.currentTarget) closeCartSheet();
    };
    wireDialogBehaviors(cartDlgEl, function() {
      state.cartError = "";
    });
  }
  if (BOOT.brandTheme) {
    applyBrandThemeTokens(BOOT.brandTheme);
  }
  renderTopbar();
  renderCaptiveBanner();
  renderTabs();
  void loadMenu({ silent: false });
  if (!BOOT.previewMode) {
    void pollTrackedOrders();
    window.setInterval(function() {
      if (!document.hidden) void pollTrackedOrders();
    }, 4e3);
    window.setInterval(function() {
      if (!document.hidden) void loadMenu({ silent: true });
    }, 25e3);
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", function() {
        if (!document.hidden) {
          void pollTrackedOrders();
        }
      });
    }
  }
})();
