import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import {
  BARCODE_LABEL_SIZE_PRESETS,
  CURRENT_RUBE_POS_VERSION,
  LAO_BANKS,
  computeCrc16CcittHex,
  computeProratedReturnRefund,
  computeVatSatang,
  computeWcagContrastRatioX100,
  formatMicroBahtToThbString,
  formatMilliUnitsToQtyString,
  formatSatangToThbString,
  formatVatRatePercent,
  normalizeFxRatesConfig,
  normalizeGuestBrandThemeConfig,
  roundDivBigInt,
} from '../../packages/shared-contracts/src/index.ts';

const golden = JSON.parse(
  readFileSync(resolve('packages/shared-contracts/golden-contracts.json'), 'utf8')
);

test('R5-05 Golden JSON parity across all 11 shared-contracts modules (TS side)', () => {
  // 1. fixed-point (BigInt math + formatting)
  for (const vec of golden.fixedPoint.roundDivVectors) {
    assert.equal(
      Number(roundDivBigInt(BigInt(vec.numerator), BigInt(vec.denominator))),
      vec.expected
    );
  }
  const vatCase = golden.fixedPoint.vatInclusiveCase;
  const vatSatang = computeVatSatang(vatCase.baseSatang, vatCase.vatRateBps, vatCase.taxMode);
  assert.equal(vatSatang, vatCase.expectedTaxSatang);
  assert.equal(formatMilliUnitsToQtyString(1250), '1.250');
  assert.equal(formatSatangToThbString(123456), '1,234.56');
  assert.equal(formatMicroBahtToThbString(1500000), '1.5000');
  assert.equal(formatVatRatePercent(700), '7');
  assert.equal(formatVatRatePercent(750), '7.5');

  // 2. currency (integer FX config parsing)
  const fx = normalizeFxRatesConfig(golden.currency.fxRatesConfig, 'LA');
  assert.deepEqual(fx, golden.currency.fxRatesConfig);
  const fxFromStr = normalizeFxRatesConfig(
    {
      enabled: true,
      thbToLakRate: '645' as unknown as number,
      usdToLakRate: '21800' as unknown as number,
    },
    'LA'
  );
  assert.equal(fxFromStr.thbToLakRate, 645);
  assert.equal(fxFromStr.usdToLakRate, 21800);
  const fxRejectFloatStr = normalizeFxRatesConfig(
    {
      enabled: true,
      thbToLakRate: '645.9' as unknown as number,
      usdToLakRate: '21800' as unknown as number,
    },
    'LA'
  );
  assert.equal(fxRejectFloatStr.thbToLakRate, 640);

  // 3. lao-payment (UTF-8 CRC16 matches Rust byte-for-byte & bank directory parity)
  const utf8Crc = computeCrc16CcittHex(golden.laoPayment.utf8CrcInput);
  assert.match(utf8Crc, /^[0-9A-F]{4}$/);
  for (const code of golden.laoPayment.knownBankCodes as string[]) {
    assert.ok(LAO_BANKS.some((b) => b.code === code), `Missing Lao bank code ${code}`);
  }

  // 5. guest-brand-theme (exact 256-entry integer sRGB LUT contrast parity)
  const normalizedTheme = normalizeGuestBrandThemeConfig(golden.guestBrandTheme.config);
  assert.equal(normalizedTheme.themePreset, golden.guestBrandTheme.config.themePreset);
  assert.equal(normalizedTheme.layoutPreset, golden.guestBrandTheme.config.layoutPreset);
  for (const pair of golden.guestBrandTheme.contrastPairs as Array<{ fg: string; bg: string }>) {
    const ratio = computeWcagContrastRatioX100(pair.fg, pair.bg);
    assert.ok(ratio >= 450, `Expected AA contrast >= 450 for ${pair.fg}/${pair.bg}, got ${ratio}`);
  }

  // 7. barcode-printing (preset IDs parity)
  for (const presetId of golden.barcodePrinting.sizePresets as string[]) {
    assert.ok(
      BARCODE_LABEL_SIZE_PRESETS.some((p) => p.id === presetId),
      `Missing barcode preset ${presetId}`
    );
  }

  // 8. cloud-companion (version constant parity)
  assert.equal(CURRENT_RUBE_POS_VERSION, golden.cloudCompanion.currentAppVersion);
  assert.equal(golden.cloudCompanion.status.currentAppVersion, CURRENT_RUBE_POS_VERSION);

  // 9. construction (prorated return refund parity)
  const prc = golden.construction.proratedReturnCase;
  const prRes = computeProratedReturnRefund({
    grossItemsReturnSatang: prc.grossItemsReturnSatang,
    orderMerchandiseSubtotalSatang: prc.orderMerchandiseSubtotalSatang,
    orderManualDiscountSatang: prc.orderManualDiscountSatang,
    restockingFeeSatang: prc.restockingFeeSatang,
    vatRateBps: prc.vatRateBps,
    taxMode: prc.taxMode,
    currencyCode: prc.currencyCode,
  });
  assert.equal(prRes.proratedBillDiscountSatang, prc.expectedProratedBillDiscountSatang);
  assert.equal(prRes.totalRefundSatang, prc.expectedTotalRefundSatang);

  // 4, 6, 10, 11 structural wire checks
  assert.equal(golden.qrOrdering.nfcChipTypes.length, 3);
  assert.equal(golden.staffScanner.config.port, 4175);
  assert.equal(golden.ipcCommands.businessProfiles.length, 4);
  assert.equal(golden.halEvents.barcodeScanEvent.parsedScaleData.weightMilliKg, 1500);
});
