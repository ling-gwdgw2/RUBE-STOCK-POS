/**
 * RUBE-STOCK-POS v3.1 Phase 3 Unit Tests:
 * Trilingual FCM Formatter, Privacy Lock-Screen Mode, Fixed-Point Money, Stale Token Detection & Timing-Safe SHA-256
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildFcmNotificationForEvent,
  formatMinorSatangForPush,
  isPermanentInvalidFcmErrorCode,
  shouldDeliverEventToDevice,
} from '../lib/fcm-formatter.js';
import {
  extractBearerToken,
  sha256Hex,
  timingSafeSha256Equals,
} from '../lib/cloud-companion-handlers.js';

describe('Phase 3 Unit: FCM Formatter, Privacy Lock-Screen & Crypto Helpers', () => {
  it('1. Formats LAK and THB integer Satang accurately with zero floating-point drift', () => {
    assert.equal(formatMinorSatangForPush(3500000, 'LAK'), '35,000 ₭');
    assert.equal(formatMinorSatangForPush(1250050, 'THB'), '฿12,500.50');
    assert.equal(formatMinorSatangForPush(-50000, 'THB'), '-฿500.00');
    assert.equal(formatMinorSatangForPush(0, 'LAK'), '0 ₭');
    assert.equal(formatMinorSatangForPush(1999, 'USD'), '19.99 USD');
  });

  it('2. Respects privacyHideAmountsOnLockScreen for VOID_ORDER and SHIFT_CLOSED across lo/th/en', () => {
    const voidPayload = {
      storeName: 'RUBE Café Vientiane',
      receiptNumber: 'RCP-2026-0088',
      totalSatang: 14500000, // 145,000 LAK
      currencyCode: 'LAK',
      voidReason: 'Wrong drink',
      voidedByName: 'Manager A',
    };

    const publicLo = buildFcmNotificationForEvent({
      storeId: 'STR-1',
      eventId: 'EVT-1',
      eventType: 'VOID_ORDER',
      payload: voidPayload,
      locale: 'lo',
      privacyHideAmountsOnLockScreen: false,
    });
    assert.ok(publicLo);
    assert.ok(publicLo.body.includes('145,000 ₭'));
    assert.equal(/[\u0E00-\u0E7F]/.test(publicLo.title + publicLo.body), false);
    assert.equal(publicLo.link, '/owner?store=STR-1&event=EVT-1');

    const privateLo = buildFcmNotificationForEvent({
      storeId: 'STR-1',
      eventId: 'EVT-1',
      eventType: 'VOID_ORDER',
      payload: voidPayload,
      locale: 'lo',
      privacyHideAmountsOnLockScreen: true,
    });
    assert.ok(privateLo);
    assert.equal(privateLo.body.includes('145,000'), false);
    assert.ok(privateLo.body.includes('RCP-2026-0088'));
    assert.equal(/[\u0E00-\u0E7F]/.test(privateLo.title + privateLo.body), false);

    const shiftPrivateEn = buildFcmNotificationForEvent({
      storeId: 'STR-1',
      eventId: 'EVT-2',
      eventType: 'SHIFT_CLOSED',
      payload: {
        storeName: 'RUBE Café',
        shiftNumber: 'SHF-009',
        closedByName: 'Cashier B',
        currencyCode: 'THB',
        netSalesSatang: 2500000,
        cashVarianceSatang: -10000,
      },
      locale: 'en',
      privacyHideAmountsOnLockScreen: true,
    });
    assert.ok(shiftPrivateEn);
    assert.equal(shiftPrivateEn.body.includes('25,000'), false);
    assert.ok(shiftPrivateEn.body.includes('SHF-009'));
    assert.equal(/[\u0E00-\u0E7F\u0E80-\u0EFF]/.test(shiftPrivateEn.title + shiftPrivateEn.body), false);
  });

  it('3. Filters device alertPrefs and classifies stale FCM error codes accurately', () => {
    const prefs = {
      voidOrder: true,
      shiftClosed: false,
      lowStock: true,
      upsPowerAlert: false,
    };
    assert.equal(shouldDeliverEventToDevice('VOID_ORDER', prefs), true);
    assert.equal(shouldDeliverEventToDevice('SHIFT_CLOSED', prefs), false);
    assert.equal(shouldDeliverEventToDevice('LOW_STOCK', prefs), true);
    assert.equal(shouldDeliverEventToDevice('UPS_POWER_ALERT', prefs), false);
    assert.equal(shouldDeliverEventToDevice('TEST_ALERT', prefs), true);
    assert.equal(shouldDeliverEventToDevice('DAILY_SUMMARY_SNAPSHOT', prefs), false);

    assert.equal(isPermanentInvalidFcmErrorCode('messaging/registration-token-not-registered'), true);
    assert.equal(isPermanentInvalidFcmErrorCode('messaging/invalid-registration-token'), true);
    assert.equal(isPermanentInvalidFcmErrorCode('messaging/internal-error'), false);
    assert.equal(isPermanentInvalidFcmErrorCode(undefined), false);
  });

  it('4. Timing-safe SHA-256 verification and Bearer extraction reject malformed inputs', () => {
    const secret = 'rube_term_0123456789abcdef0123456789abcdef';
    const digest = sha256Hex(secret);
    assert.equal(timingSafeSha256Equals(secret, digest), true);
    assert.equal(timingSafeSha256Equals(secret + 'x', digest), false);
    assert.equal(timingSafeSha256Equals(secret, 'not-a-valid-hex-digest'), false);

    assert.equal(extractBearerToken('Bearer abc.123'), 'abc.123');
    assert.equal(extractBearerToken('bearer token_xyz'), 'token_xyz');
    assert.equal(extractBearerToken('Basic foo'), '');
    assert.equal(extractBearerToken(undefined), '');
  });
});
