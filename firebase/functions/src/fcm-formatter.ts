/**
 * RUBE-STOCK-POS v3.1 Trilingual FCM Web Push Formatter & Privacy Filter (`fcm-formatter.ts`)
 *
 * Security & UX Guarantees:
 * 1. Integer fixed-point money formatting ONLY (zero `parseFloat` or IEEE-754 rounding errors).
 * 2. Respects `privacyHideAmountsOnLockScreen`: when enabled, suppresses monetary amounts from
 *    lock-screen notification titles/bodies so passersby cannot read revenue/void figures.
 * 3. Supports Lao (`lo`), Thai (`th`), and English (`en`) push notifications with deep-link URLs
 *    back to `/owner` PWA.
 * 4. Classifies permanently invalid FCM tokens for automatic stale token pruning.
 */

import type {
  CloudAlertPrefsDoc,
  CloudLocaleCode,
  CloudOutboxEventType,
} from './types';

export interface FormattedFcmNotification {
  title: string;
  body: string;
  link: string;
  data: Record<string, string>;
}

const PERMANENT_INVALID_FCM_CODES: ReadonlySet<string> = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/invalid-argument',
  'messaging/mismatched-credential',
]);

export function isPermanentInvalidFcmErrorCode(code: string | undefined): boolean {
  if (!code) return false;
  return PERMANENT_INVALID_FCM_CODES.has(code);
}

/**
 * Formats integer minor-unit `Satang` (`100 = 1 major unit`) using pure BigInt/integer arithmetic.
 */
export function formatMinorSatangForPush(minorSatang: number, currencyCode: string): string {
  const safeInt = Number.isSafeInteger(minorSatang) ? minorSatang : Math.round(Number(minorSatang) || 0);
  const sign = safeInt < 0 ? '-' : '';
  const abs = Math.abs(safeInt);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  const wholeFormatted = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const code = (currencyCode || 'LAK').toUpperCase();

  if (code === 'LAK') {
    return `${sign}${wholeFormatted} ₭`;
  }
  const fracStr = String(frac).padStart(2, '0');
  if (code === 'THB') {
    return `${sign}฿${wholeFormatted}.${fracStr}`;
  }
  return `${sign}${wholeFormatted}.${fracStr} ${code}`;
}

export function shouldDeliverEventToDevice(
  eventType: CloudOutboxEventType,
  alertPrefs: Partial<CloudAlertPrefsDoc> | undefined
): boolean {
  const prefs = alertPrefs ?? {};
  switch (eventType) {
    case 'VOID_ORDER':
      return prefs.voidOrder !== false;
    case 'SHIFT_CLOSED':
      return prefs.shiftClosed !== false;
    case 'LOW_STOCK':
      return prefs.lowStock !== false;
    case 'UPS_POWER_ALERT':
      return prefs.upsPowerAlert !== false;
    case 'TEST_ALERT':
      return true;
    case 'DAILY_SUMMARY_SNAPSHOT':
      return false;
  }
}

function pickLocale(locale: CloudLocaleCode, lo: string, th: string, en: string): string {
  if (locale === 'lo') return lo;
  if (locale === 'en') return en;
  return th;
}

export function buildFcmNotificationForEvent(params: {
  storeId: string;
  eventId: string;
  eventType: CloudOutboxEventType;
  payload: Record<string, unknown>;
  locale: CloudLocaleCode;
  privacyHideAmountsOnLockScreen: boolean;
}): FormattedFcmNotification | null {
  const { storeId, eventId, eventType, payload, locale, privacyHideAmountsOnLockScreen } = params;
  if (eventType === 'DAILY_SUMMARY_SNAPSHOT') {
    return null;
  }

  const storeName = String(payload.storeName ?? storeId).slice(0, 60);
  const currencyCode = String(payload.currencyCode ?? 'LAK');
  const link = `/owner?store=${encodeURIComponent(storeId)}&event=${encodeURIComponent(eventId)}`;
  const baseData: Record<string, string> = {
    storeId,
    eventId,
    eventType,
    link,
  };

  if (eventType === 'VOID_ORDER') {
    const receiptNumber = String(payload.receiptNumber ?? '-');
    const voidedByName = String(payload.voidedByName ?? '-');
    const voidReason = String(payload.voidReason ?? '-').slice(0, 80);
    const totalSatang = Number(payload.totalSatang ?? 0);
    const amountStr = formatMinorSatangForPush(totalSatang, currencyCode);

    const title = pickLocale(
      locale,
      `ຍົກເລີກບິນ · ${storeName}`,
      `ยกเลิกบิล · ${storeName}`,
      `Voided Order · ${storeName}`
    );
    const body = privacyHideAmountsOnLockScreen
      ? pickLocale(
          locale,
          `ໃບບິນ #${receiptNumber} ໂດຍ ${voidedByName} (ແຕະເພື່ອເບິ່ງລາຍລະອຽດ)`,
          `บิล #${receiptNumber} โดย ${voidedByName} (แตะเพื่อดูรายละเอียด)`,
          `Receipt #${receiptNumber} by ${voidedByName} (tap for details)`
        )
      : pickLocale(
          locale,
          `ໃບບິນ #${receiptNumber} ຍອດ ${amountStr} ໂດຍ ${voidedByName} (${voidReason})`,
          `บิล #${receiptNumber} ยอด ${amountStr} โดย ${voidedByName} (${voidReason})`,
          `Receipt #${receiptNumber} · ${amountStr} by ${voidedByName} (${voidReason})`
        );

    return { title, body, link, data: baseData };
  }

  if (eventType === 'SHIFT_CLOSED') {
    const shiftNumber = String(payload.shiftNumber ?? '-');
    const closedByName = String(payload.closedByName ?? '-');
    const netSalesSatang = Number(payload.netSalesSatang ?? 0);
    const cashVarianceSatang = Number(payload.cashVarianceSatang ?? 0);
    const netStr = formatMinorSatangForPush(netSalesSatang, currencyCode);
    const varStr = formatMinorSatangForPush(cashVarianceSatang, currencyCode);

    const title = pickLocale(
      locale,
      `ປິດກະ Z-Report · ${storeName}`,
      `ปิดกะ Z-Report · ${storeName}`,
      `Shift Closed (Z-Report) · ${storeName}`
    );
    const body = privacyHideAmountsOnLockScreen
      ? pickLocale(
          locale,
          `ກະ ${shiftNumber} ປິດໂດຍ ${closedByName} (ແຕະເພື່ອເບິ່ງສະຫຼຸບຍອດ)`,
          `กะ ${shiftNumber} ปิดโดย ${closedByName} (แตะเพื่อดูสรุปยอด)`,
          `Shift ${shiftNumber} closed by ${closedByName} (tap to view summary)`
        )
      : pickLocale(
          locale,
          `ກະ ${shiftNumber} ຍອດສຸດທິ ${netStr} · ສ່ວນຕ່າງເງິນສົດ ${varStr}`,
          `กะ ${shiftNumber} ยอดสุทธิ ${netStr} · ส่วนต่างเงินสด ${varStr}`,
          `Shift ${shiftNumber} net sales ${netStr} · cash variance ${varStr}`
        );

    return { title, body, link, data: baseData };
  }

  if (eventType === 'LOW_STOCK') {
    const items = Array.isArray(payload.items)
      ? (payload.items as Array<Record<string, unknown>>)
      : [];
    const count = items.length;
    const firstName = String(items[0]?.itemName ?? '-').slice(0, 40);

    const title = pickLocale(
      locale,
      `ສະຕັອກໃກ້ໝົດ (${count} ລາຍການ) · ${storeName}`,
      `สต็อกใกล้หมด (${count} รายการ) · ${storeName}`,
      `Low Stock Alert (${count} item${count === 1 ? '' : 's'}) · ${storeName}`
    );
    const body =
      count > 1
        ? pickLocale(
            locale,
            `${firstName} ແລະ ອີກ ${count - 1} ລາຍການຕ່ຳກວ່າເກນສັ່ງຊື້`,
            `${firstName} และอีก ${count - 1} รายการต่ำกว่าเกณฑ์สั่งซื้อ`,
            `${firstName} and ${count - 1} more item(s) below threshold`
          )
        : pickLocale(
            locale,
            `${firstName} ຄົງເຫຼືອຕ່ຳກວ່າເກນສັ່ງຊື້`,
            `${firstName} คงเหลือต่ำกว่าเกณฑ์สั่งซื้อ`,
            `${firstName} dropped below reorder threshold`
          );

    return { title, body, link, data: baseData };
  }

  if (eventType === 'UPS_POWER_ALERT') {
    const pct = Number(payload.batteryChargePercent ?? 0);
    const title = pickLocale(
      locale,
      `ແຈ້ງເຕືອນໄຟດັບ (UPS ${pct}%) · ${storeName}`,
      `แจ้งเตือนไฟดับ (UPS ${pct}%) · ${storeName}`,
      `UPS Power Alert (${pct}% battery) · ${storeName}`
    );
    const body = pickLocale(
      locale,
      `ເຄື່ອງ POS ສະຫຼັບໄປໃຊ້ແບັດເຕີຣີ UPS (${pct}%) ແລະ ບັນທຶກ WAL Checkpoint ແລ້ວ`,
      `เครื่อง POS สลับไปใช้แบตเตอรี่ UPS (${pct}%) และบันทึก WAL Checkpoint แล้ว`,
      `POS switched to UPS battery (${pct}%) and flushed SQLite WAL checkpoint`
    );
    return { title, body, link, data: baseData };
  }

  // TEST_ALERT
  const requestedByName = String(payload.requestedByName ?? 'Owner');
  return {
    title: pickLocale(
      locale,
      `ທົດສອບການແຈ້ງເຕືອນ · ${storeName}`,
      `ทดสอบการแจ้งเตือน · ${storeName}`,
      `Test Notification · ${storeName}`
    ),
    body: pickLocale(
      locale,
      `ເຊື່ອມຕໍ່ RUBE POS ກັບມືຖືສຳເລັດແລ້ວ (ສົ່ງໂດຍ ${requestedByName})`,
      `เชื่อมต่อ RUBE POS กับมือถือสำเร็จแล้ว (ส่งโดย ${requestedByName})`,
      `RUBE POS mobile alerts are active (sent by ${requestedByName})`
    ),
    link,
    data: baseData,
  };
}
