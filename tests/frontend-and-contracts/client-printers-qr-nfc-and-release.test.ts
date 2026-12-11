import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  BarcodeFormat,
  BinaryBitmap,
  DecodeHintType,
  HybridBinarizer,
  MultiFormatReader,
  RGBLuminanceSource,
} from '@zxing/library';
import {
  DEFAULT_LA_FISCAL_CONFIG,
  baseLakMinorToRequiredForeignMinor,
  computeOrderFinancialTotals,
  foreignMinorToBaseLakMinor,
  formatFiscalDateTime,
  formatForeignMoney,
  formatFxTenderReceiptLine,
  formatMicroUnitCost,
  formatMicroUnitCostForInput,
  formatMinorAmountForInput,
  formatMoney,
  formatVatRatePercent,
  getCashDenominationsForCountry,
  getQuickCashTenderButtonsForCountry,
  parseMoneyInputToMinor,
  type CountryCode,
  type LocaleCode,
} from '../../packages/shared-contracts/src/currency.ts';
import {
  DEFAULT_QR_ORDERING_CONFIG,
  NFC_CHIP_USABLE_NDEF_BYTES,
  buildNfcTableTagPackage,
  buildTableMenuUrl,
  buildTableNfcUrl,
  buildWifiQrPayload,
  buildWifiWscCredentialBytes,
  computeGuestOrderLineSatang,
  encodeNdefMessageBytes,
  encodeNdefUriRecordSpec,
  normalizeQrOrderingConfig,
  sanitizeHostOverride,
  wrapNdefInType2TlvBytes,
} from '../../packages/shared-contracts/src/qr-ordering.ts';
import {
  BARCODE_LABEL_SIZE_PRESETS,
  normalizeBarcodeLabelConfig,
} from '../../packages/shared-contracts/src/barcode-printing.ts';
import type { SignedReleaseManifestDto } from '../../packages/shared-contracts/src/cloud-companion.ts';
import { verifySignedReleaseManifest } from '../../scripts/sign-release-manifest.ts';
import type {
  ArBillingStatementDto,
  ArPaymentDto,
  DeliveryOrderDto,
  QuotationDto,
  SalesReturnDto,
} from '../../packages/shared-contracts/src/construction.ts';
import {
  buildSampleStaticLaoQrTemplate,
  buildTwoPhaseLaoSlipConfirmationModal,
  computeCrc16CcittHex,
  generateOfflineLaoQrDynamicQr,
  parseEmvCoTlv,
  validateLaoQrStaticTemplate,
  verifyOfflineLaoTransferSlip,
} from '../../packages/hal-drivers/src/payment/mod.ts';
import {
  matchesScaleBarcodePlu,
  parseScaleBarcodeEan13,
  verifyEan13CheckDigit,
} from '../../packages/hal-drivers/src/scanner/mod.ts';
import { renderThaiReceiptAbbEscPosJob } from '../../packages/hal-drivers/src/printer/mod.ts';
import {
  buildScaleBarcodeEan13,
  encodeCode128Modules,
  encodeEan13Modules,
  encodeEan8Modules,
  generateValidInternalEan13,
  getInternalEan13PrefixForCountry,
  resolveBarcodeEncoding,
  type BarcodeModuleEncoding,
} from '../../packages/hal-drivers/src/barcode/mod.ts';
import {
  buildEscPosLabelBatchWirePayload,
  buildTsplLabelBatchWirePayload,
  buildZplLabelBatchWirePayload,
} from '../../packages/hal-drivers/src/printer/barcode-label.ts';
import { AirGappedReleasePackager } from '../../packages/cluster-gateway/src/release-packager.ts';
import {
  mapThaiLaoKeyboardDigitInput,
  sanitizePinInput,
} from '../../packages/ui-presentation/src/app/utils/keyboard-digits.ts';
import {
  buildUtf8BomCsvContent,
  escapeCsvCell,
} from '../../packages/ui-presentation/src/app/utils/csv-exporter.ts';
import {
  buildWebNfcRecordsFromPackage,
  isWebNfcSupported,
  writeNfcPackageViaBrowserReader,
} from '../../packages/ui-presentation/src/app/utils/web-nfc-writer.ts';
import {
  openA4TableQrPrintWindow,
  renderA4TableQrCardsHtml,
} from '../../packages/ui-presentation/src/app/utils/a4-qr-sheet-printer.ts';
import {
  renderConstructionA4DocumentHtml,
  type ConstructionA4StoreInfo,
} from '../../packages/ui-presentation/src/app/utils/a4-construction-docs-printer.ts';

function parseWscTlvs(buf: Uint8Array): Map<number, Uint8Array> {
  const out = new Map<number, Uint8Array>();
  assert.equal(buf[0], 0x10);
  assert.equal(buf[1], 0x0e);
  const innerLen = (buf[2]! << 8) | buf[3]!;
  assert.equal(innerLen + 4, buf.length);
  let pos = 4;
  while (pos + 4 <= buf.length) {
    const tag = (buf[pos]! << 8) | buf[pos + 1]!;
    const len = (buf[pos + 2]! << 8) | buf[pos + 3]!;
    pos += 4;
    out.set(tag, buf.slice(pos, pos + len));
    pos += len;
  }
  assert.equal(pos, buf.length);
  return out;
}

function decodeModulesWithZxing(encoding: BarcodeModuleEncoding): {
  text: string;
  format: BarcodeFormat;
} {
  const scaleX = 3;
  const height = 64;
  const qz = encoding.quietZoneModules;
  const width = (encoding.modules.length + qz * 2) * scaleX;
  const luminances = new Uint8ClampedArray(width * height);
  luminances.fill(255);

  for (let m = 0; m < encoding.modules.length; m += 1) {
    if (encoding.modules[m] === 1) {
      const xStart = (qz + m) * scaleX;
      for (let y = 6; y < height - 6; y += 1) {
        const rowBase = y * width;
        for (let dx = 0; dx < scaleX; dx += 1) {
          luminances[rowBase + xStart + dx] = 0;
        }
      }
    }
  }

  const reader = new MultiFormatReader();
  const hints = new Map<DecodeHintType, unknown>();
  hints.set(DecodeHintType.POSSIBLE_FORMATS, [
    BarcodeFormat.EAN_13,
    BarcodeFormat.EAN_8,
    BarcodeFormat.CODE_128,
  ]);
  hints.set(DecodeHintType.TRY_HARDER, true);
  reader.setHints(hints);

  const source = new RGBLuminanceSource(luminances, width, height);
  const bitmap = new BinaryBitmap(new HybridBinarizer(source));
  const result = reader.decodeWithState(bitmap);
  return {
    text: result.getText(),
    format: result.getBarcodeFormat(),
  };
}

test('RELEASE-01: AirGappedReleasePackager EV-signed Windows installer manifest & tamper block', () => {
  const schemaChecksum = '866a600d3e5eaf0351712c2e7d3085dc6abd68f39f800a1dc7d7ada1895b8d37';
  const evTokenKey = 'HSM-EV-TOKEN-SECRET-RUBE-POS-2026-PROD';
  const evCertThumbprint = 'A1B2C3D4E5F60718293A4B5C6D7E8F90112233445566778899AABBCCDDEEFF00';
  const msiPayload = Buffer.from(
    'MSI_INSTALLER_BINARY_V4_0_0_WEBVIEW2_131_SQLCIPHER_4_6_1_AIRGAPPED',
    'utf8'
  );

  const manifest = AirGappedReleasePackager.buildEvSignedInstallerManifest({
    appVersion: '4.0.0',
    installerFormat: 'MSI',
    installerBinaryPayload: msiPayload,
    schemaMigrationChecksumSha256: schemaChecksum,
    evHardwareTokenSecretKey: evTokenKey,
    evCertThumbprintSha256: evCertThumbprint,
  });

  assert.equal(manifest.installerFilename, 'RubeStockPOS_4.0.0_x64_AirGapped.msi');
  assert.equal(manifest.offlineAirGappedReady, true);

  const verified = AirGappedReleasePackager.verifyAirGappedInstallerPackage({
    manifest,
    installerBinaryPayload: msiPayload,
    evHardwareTokenVerifyKey: evTokenKey,
    expectedEvCertThumbprintSha256: evCertThumbprint,
    expectedSchemaChecksumSha256: schemaChecksum,
  });
  assert.equal(verified.valid, true);
  assert.equal(verified.smartScreenReputationTrusted, true);

  const tamperedMsi = Buffer.from('MSI_INSTALLER_BINARY_V4_0_0_MALICIOUS_MODIFICATION', 'utf8');
  assert.throws(
    () =>
      AirGappedReleasePackager.verifyAirGappedInstallerPackage({
        manifest,
        installerBinaryPayload: tamperedMsi,
        evHardwareTokenVerifyKey: evTokenKey,
        expectedEvCertThumbprintSha256: evCertThumbprint,
        expectedSchemaChecksumSha256: schemaChecksum,
      }),
    /INSTALLER_VERIFY_FAILED: Binary payload SHA-256 hash mismatch/
  );
});

test('RELEASE-02: CLI sign-release-manifest refuses in-repo private keygen and signs verifiable latest.json outside repo', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-sign-cli-'));
  const keysDir = path.join(tmpDir, 'offline-keys');
  const fakeInstaller = path.join(tmpDir, 'RubeStockPOS_4.0.1_x64_Setup.exe');
  const outManifest = path.join(tmpDir, 'latest.json');
  fs.writeFileSync(fakeInstaller, Buffer.from('MOCK-INSTALLER-4.0.1-BYTES'));

  try {
    assert.throws(() => {
      execFileSync(
        process.execPath,
        ['scripts/sign-release-manifest.ts', 'keygen', '--out-dir', path.resolve('release-keys-test')],
        { stdio: 'pipe' }
      );
    });

    execFileSync(
      process.execPath,
      ['scripts/sign-release-manifest.ts', 'keygen', '--out-dir', keysDir],
      { stdio: 'pipe' }
    );
    const privKeyPath = path.join(keysDir, 'rube-release-ed25519.private.pem');
    const pubKeyPath = path.join(keysDir, 'rube-release-ed25519.public.pem');
    assert.ok(fs.existsSync(privKeyPath));
    assert.ok(fs.existsSync(pubKeyPath));

    execFileSync(
      process.execPath,
      [
        'scripts/sign-release-manifest.ts',
        'sign',
        '--installer',
        fakeInstaller,
        '--version',
        '4.0.1',
        '--download-url',
        'https://rubepos.com/releases/RubeStockPOS_4.0.1_x64_Setup.exe',
        '--private-key',
        privKeyPath,
        '--out',
        outManifest,
      ],
      { stdio: 'pipe' }
    );
    assert.ok(fs.existsSync(outManifest));
    const signed = JSON.parse(fs.readFileSync(outManifest, 'utf8')) as SignedReleaseManifestDto;
    const pubKeyPem = fs.readFileSync(pubKeyPath, 'utf8');
    assert.equal(signed.version, '4.0.1');
    assert.equal(verifySignedReleaseManifest(signed, pubKeyPem), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('LAO-FX-01: LAK formatting, 10%/0% VAT & cash rounding, LAOQR EMVCo, slip dedup, KBDLAO digits & FX BigInt math', () => {
  assert.equal(formatMoney(3_500_000, 'LAK'), '35,000 ₭');
  assert.equal(formatMoney(0, 'LAK'), '0 ₭');
  assert.equal(formatMoney(-50_000, 'LAK'), '-500 ₭');
  assert.equal(formatMoney(4_550, 'THB'), '฿45.50');

  assert.equal(formatMinorAmountForInput(3_500_000, 'LAK'), '35000');
  assert.equal(parseMoneyInputToMinor('35000', 'LAK'), 3_500_000);
  assert.equal(parseMoneyInputToMinor('35000.40', 'LAK'), 3_500_000);

  assert.equal(formatMicroUnitCost(25_500_000, 'LAK'), '25.50 ₭');
  assert.equal(formatMicroUnitCost(18_000_000_000, 'LAK'), '18,000 ₭');
  assert.equal(formatMicroUnitCostForInput(25_500_000, 'LAK'), '25.50');
  assert.equal(formatMicroUnitCostForInput(18_000_000_000, 'LAK'), '18000');

  const largePoMinor = parseMoneyInputToMinor('500000000', 'LAK');
  assert.equal(largePoMinor, 50_000_000_000);
  assert.ok(Number.isSafeInteger(largePoMinor));
  assert.equal(formatMoney(largePoMinor, 'LAK'), '500,000,000 ₭');

  assert.equal(formatVatRatePercent(1000), '10');
  assert.equal(formatVatRatePercent(700), '7');
  assert.equal(formatVatRatePercent(0), '0');

  assert.equal(DEFAULT_LA_FISCAL_CONFIG.countryCode, 'LA');
  assert.equal(DEFAULT_LA_FISCAL_CONFIG.currencyCode, 'LAK');
  assert.equal(DEFAULT_LA_FISCAL_CONFIG.uiLocale, 'lo');
  assert.equal(DEFAULT_LA_FISCAL_CONFIG.receiptLocale, 'lo');
  assert.equal(DEFAULT_LA_FISCAL_CONFIG.vatRateBps, 1000);
  const laoDenoms = getCashDenominationsForCountry('LA');
  assert.equal(laoDenoms.length, 8);
  assert.equal(laoDenoms[0]!.satang, 10_000_000);
  assert.equal(laoDenoms[laoDenoms.length - 1]!.satang, 50_000);
  assert.ok(laoDenoms.every((d) => d.kind === 'NOTE'));
  assert.deepEqual(
    getQuickCashTenderButtonsForCountry('LA').map((b) => b.majorValue),
    [10_000, 20_000, 50_000, 100_000, 200_000]
  );

  const sampleIso = '2026-05-15T07:30:00.000Z';
  const laDate = formatFiscalDateTime(sampleIso, 'LA', 'lo');
  assert.ok(laDate.includes('2026') && !laDate.includes('2569'));
  const thDate = formatFiscalDateTime(sampleIso, 'TH', 'th');
  assert.ok(thDate.includes('2569'));

  // VAT & cash rounding
  const inc10 = computeOrderFinancialTotals({
    subtotalSatang: 11_000_000,
    discountSatang: 0,
    vatRateBps: 1000,
    taxMode: 'INCLUSIVE',
    currencyCode: 'LAK',
    applyCashRounding: false,
  });
  assert.equal(inc10.netBeforeTaxSatang, 10_000_000);
  assert.equal(inc10.taxSatang, 1_000_000);
  assert.equal(inc10.netBeforeTaxSatang + inc10.taxSatang, inc10.totalSatang);

  const roundedInc500 = computeOrderFinancialTotals({
    subtotalSatang: 3_540_000,
    discountSatang: 0,
    vatRateBps: 1000,
    taxMode: 'INCLUSIVE',
    currencyCode: 'LAK',
    applyCashRounding: true,
    cashRoundingStepMajor: 500,
  });
  assert.equal(roundedInc500.totalSatang, 3_500_000);
  assert.equal(roundedInc500.cashRoundingDiscountSatang, 40_000);

  const smallBill = computeOrderFinancialTotals({
    subtotalSatang: 30_000,
    discountSatang: 0,
    vatRateBps: 1000,
    taxMode: 'INCLUSIVE',
    currencyCode: 'LAK',
    applyCashRounding: true,
    cashRoundingStepMajor: 500,
  });
  assert.equal(smallBill.totalSatang, 30_000);
  assert.equal(smallBill.cashRoundingDiscountSatang, 0);

  // Static-to-Dynamic LAOQR EMVCo upgrade
  const staticTpl = buildSampleStaticLaoQrTemplate('VIENTIANE COFFEE', 'VIENTIANE', 'BCEL-VTE-888');
  const validation = validateLaoQrStaticTemplate(staticTpl);
  assert.equal(validation.valid, true);
  assert.equal(validation.currencyNumeric, '418');
  const dynamic = generateOfflineLaoQrDynamicQr(staticTpl, 3_500_000, 'LA-BILL-001');
  assert.equal(dynamic.wholeLakAmount, 35_000);
  const parsedNodes = parseEmvCoTlv(dynamic.payload);
  assert.ok(parsedNodes !== null);
  assert.equal(parsedNodes.find((n) => n.tag === '01')?.value, '12');
  assert.equal(parsedNodes.find((n) => n.tag === '54')?.value, '35000');
  assert.equal(
    computeCrc16CcittHex(dynamic.payload.slice(0, dynamic.payload.length - 4)),
    dynamic.crcHex
  );
  assert.equal(validateLaoQrStaticTemplate(`${staticTpl.slice(0, -4)}FFFF`).valid, false);

  // Lao bank slip SHA-256 deduplication
  const usedHashes = new Set<string>();
  const modal = buildTwoPhaseLaoSlipConfirmationModal('BCEL2026112700199', 'BCEL', 3_500_000, usedHashes, 'lo');
  assert.equal(modal.canProceedToStep2Confirm, true);
  assert.equal(usedHashes.size, 0);
  const firstCommit = verifyOfflineLaoTransferSlip('BCEL2026112700199', 'BCEL', 3_500_000, usedHashes, {
    commitSlipHash: true,
    locale: 'lo',
  });
  assert.equal(firstCommit.isDuplicate, false);
  assert.equal(
    verifyOfflineLaoTransferSlip('  bcel2026112700199 ', 'BCEL', 3_500_000, usedHashes, {
      commitSlipHash: false,
      locale: 'lo',
    }).isDuplicate,
    true
  );

  // Scale barcode + Win32 KBDLAO.DLL digits + Lao ESC/POS receipt
  const laScale = parseScaleBarcodeEan13('2510045015009', undefined, { priceEmbeddedMultiplier: 10_000 });
  assert.equal(laScale.totalPriceSatang, 15_000_000);
  assert.equal(mapThaiLaoKeyboardDigitInput('ຢຟໂຖຸູຄຕຈຂ'), '1234567890');
  assert.equal(sanitizePinInput('ຢຟໂຖຸູ'), '123456');
  assert.equal(sanitizePinInput('໑໒໓໔໕໖໗໘', 8), '12345678');

  const job = renderThaiReceiptAbbEscPosJob({
    countryCode: 'LA',
    receiptLocale: 'lo',
    storeName: 'ຮ້ານກາເຟ ວຽງຈັນ',
    storeAddress: 'ຖະໜົນລ້ານຊ້າງ, ນະຄອນຫຼວງວຽງຈັນ',
    taxId: '100234567890',
    posRegNo: 'POS-LA-001',
    abbTaxInvoiceNo: 'INV-LA-20261127-0001',
    receiptNumber: 'RCP-0001',
    vatRatePercentLabel: '10',
    taxMode: 'INCLUSIVE',
    lines: [{ itemName: 'ກາເຟລາວເຢັນ', quantityFormatted: '1 ຈອກ', lineTotalFormatted: '35,000 ₭' }],
    subtotalFormatted: '35,400 ₭',
    discountFormatted: '0 ₭',
    cashRoundingDiscountFormatted: '400 ₭',
    netBeforeTaxFormatted: '31,818 ₭',
    taxFormatted: '3,182 ₭',
    totalFormatted: '35,000 ₭',
    paymentMethod: 'CASH',
    cashTenderedFormatted: '50,000 ₭',
    changeGivenFormatted: '15,000 ₭',
  });
  const joined = job.formattedTextLines.join('\n');
  assert.ok(joined.includes('ໃບບິນຮັບເງິນ / ໃບອາກອນມູນຄ່າເພີ່ມ'));
  assert.ok(joined.includes('ປັດເສດເງິນສົດ'));
  assert.ok(job.maxPacketByteLength <= 8_192);

  // Multi-currency FX BigInt math
  assert.equal(foreignMinorToBaseLakMinor(10_000, 640), 6_400_000);
  assert.equal(foreignMinorToBaseLakMinor(2_000, 21_500), 43_000_000);
  assert.equal(foreignMinorToBaseLakMinor(2_550, 640), 1_632_000);
  const reqThb = baseLakMinorToRequiredForeignMinor(3_500_000, 640);
  assert.equal(reqThb, 5_469);
  assert.ok(foreignMinorToBaseLakMinor(reqThb, 640) >= 3_500_000);
  assert.equal(formatForeignMoney(10_000, 'THB'), '฿100.00');
  assert.equal(formatForeignMoney(2_000, 'USD'), '$20.00');
  assert.equal(
    formatFxTenderReceiptLine(
      {
        currency: 'THB',
        foreignAmountSatang: 10_000,
        exchangeRateWholeLak: 640,
        equivalentBaseSatang: 6_400_000,
        changeGivenBaseSatang: 2_900_000,
      },
      'lo'
    ),
    'ຮັບເງິນສົດ ฿100.00 (@ 640 ₭) = 64,000 ₭'
  );
});

test('QR-NFC-01: QR ordering contracts, UTF-8 WSC truncation, NDEF encoding, host sanitization & formula-safe CSV', () => {
  assert.equal(
    buildWifiQrPayload('Cafe;Rube:5G', 'P@ss\\word,1"', 'WPA'),
    'WIFI:T:WPA;S:Cafe\\;Rube\\:5G;P:P@ss\\\\word\\,1\\";;'
  );
  assert.equal(buildWifiQrPayload('Guest Free', 'ignored', 'NOPASS'), 'WIFI:T:nopass;S:Guest Free;;');
  assert.equal(buildWifiQrPayload('   ', '1234', 'WPA'), '');

  const cfg = normalizeQrOrderingConfig({
    enabled: true,
    port: 4173,
    maxQtyPerItem: 500,
    tableLabels: ['T01', 't01', 'T02', 'TAKEAWAY'],
  });
  assert.equal(cfg.port, 4174);
  assert.equal(cfg.maxQtyPerItem, 20);
  assert.deepEqual(cfg.tableLabels, ['T01', 'T02', 'TAKEAWAY']);

  assert.equal(buildTableMenuUrl('http://192.168.1.50:4174/', 'T04', 'abc.123'), 'http://192.168.1.50:4174/m?t=T04&s=abc.123');
  assert.equal(buildTableNfcUrl('http://192.168.1.50:4174/', 'T04', 'abc.123'), 'http://192.168.1.50:4174/m?t=T04&s=abc.123&via=nfc');

  const staticUriPkg = buildNfcTableTagPackage({
    baseUrl: 'http://192.168.1.50:4174',
    tableLabel: 'T04',
    config: { ...cfg, nfcEnabled: true, nfcTagMode: 'STATIC_TABLE', nfcRecordLayout: 'URI_ONLY', nfcChipType: 'NTAG213' },
  });
  assert.equal(staticUriPkg.fitsSelectedChip, true);
  assert.ok(staticUriPkg.ndefByteLength <= NFC_CHIP_USABLE_NDEF_BYTES.NTAG213);

  const pricing = computeGuestOrderLineSatang({
    quantityMilli: 3_000,
    unitPriceSatang: 6_500,
    modifierPriceDeltasSatang: [1_000, -500],
  });
  assert.equal(pricing.lineTotalSatang, 21_000);

  // Multi-byte Lao/Thai WSC truncation
  const longLaoSsid = 'ຮ້ານກາເຟລາວສະບາຍດີທຸກຄົນ';
  const longThaiPass = 'รหัสผ่านไวไฟร้านกาแฟรูบสต็อกพส';
  const wscUtf8 = buildWifiWscCredentialBytes(longLaoSsid, longThaiPass, 'WPA');
  const tlvs = parseWscTlvs(wscUtf8);
  assert.ok(tlvs.get(0x1045)!.length <= 32);
  assert.ok(tlvs.get(0x1027)!.length <= 64);
  const utf8Fatal = new TextDecoder('utf-8', { fatal: true });
  assert.ok(longLaoSsid.startsWith(utf8Fatal.decode(tlvs.get(0x1045)!)));
  assert.ok(longThaiPass.startsWith(utf8Fatal.decode(tlvs.get(0x1027)!)));

  assert.equal(buildWifiWscCredentialBytes('RubeCafe', '1234567', 'WPA').length, 0);
  const u1 = encodeNdefUriRecordSpec('HTTP://WWW.Example.COM/Menu?t=T04&s=AbCdEf');
  assert.equal(u1.payloadBytes[0], 0x01);
  assert.equal(new TextDecoder().decode(u1.payloadBytes.slice(1)), 'Example.COM/Menu?t=T04&s=AbCdEf');

  // Long NDEF SR=0 + 3-byte Type 2 TLV
  const longNdef = encodeNdefMessageBytes([
    { tnf: 0x02, typeBytes: new TextEncoder().encode('text/plain'), payloadBytes: new Uint8Array(300).fill(0x41) },
  ]);
  assert.equal((longNdef[0]! & 0x10) === 0, true);
  const longTlv = wrapNdefInType2TlvBytes(longNdef);
  assert.equal(longTlv[0], 0x03);
  assert.equal(longTlv[1], 0xff);
  assert.equal(longTlv[longTlv.length - 1], 0xfe);

  assert.equal(sanitizeHostOverride('http://192.168.1.88:4174/m?t=T01'), '192.168.1.88');
  assert.equal(sanitizeHostOverride('::1'), '[::1]');

  assert.equal(escapeCsvCell('=CMD("calc")'), `"'=CMD(""calc"")"`);
  assert.equal(escapeCsvCell('-50.00'), '-50.00');
  const csv = buildUtf8BomCsvContent(['col1', 'col2'], [['=HYPERLINK("x")', '-125.50']]);
  assert.ok(csv.startsWith('\uFEFFcol1,col2\r\n'));
});

test('QR-NFC-02: web-nfc-writer.ts & a4-qr-sheet-printer.ts (NDEF write, AbortSignal, XSS escaping, lo/th/en)', async () => {
  const g = globalThis as unknown as {
    window?: Record<string, unknown> | undefined;
    NDEFReader?: unknown;
  };
  const hadWindow = Object.prototype.hasOwnProperty.call(g, 'window');
  const prevWindow = g.window;
  const hadNdef = Object.prototype.hasOwnProperty.call(g, 'NDEFReader');
  const prevNdef = g.NDEFReader;

  try {
    delete g.window;
    delete g.NDEFReader;
    assert.equal(isWebNfcSupported(), false);

    const cfg: typeof DEFAULT_QR_ORDERING_CONFIG = {
      ...DEFAULT_QR_ORDERING_CONFIG,
      wifiSsid: 'RubeCafe_5G',
      wifiPassword: 'password123',
      wifiSecurity: 'WPA',
      nfcEnabled: true,
      nfcTagMode: 'STATIC_TABLE',
      nfcRecordLayout: 'URI_AND_WIFI_WSC',
      nfcChipType: 'NTAG215',
    };
    const comboPkg = buildNfcTableTagPackage({
      baseUrl: 'http://192.168.1.50:4174',
      tableLabel: 'T04',
      config: cfg,
    });
    const comboRecords = buildWebNfcRecordsFromPackage(comboPkg);
    assert.equal(comboRecords.length, 2);
    assert.equal(comboRecords[0]?.recordType, 'url');
    assert.equal(comboRecords[1]?.recordType, 'mime');

    await assert.rejects(() => writeNfcPackageViaBrowserReader(comboPkg), /ไม่รองรับ Web NFC/);

    let mockMode: 'OK' | 'TIMEOUT_ABORT_ERROR' | 'EXTERNAL_ABORT' = 'OK';
    class MockNdefReader {
      async write(
        _message: { records: unknown[] },
        options?: { overwrite?: boolean; signal?: AbortSignal }
      ): Promise<void> {
        if (mockMode === 'OK') return;
        return new Promise<void>((_resolve, reject) => {
          options?.signal?.addEventListener(
            'abort',
            () => {
              const err = new Error('The operation was aborted.');
              err.name = 'AbortError';
              reject(err);
            },
            { once: true }
          );
        });
      }
    }
    g.window = { NDEFReader: MockNdefReader };
    assert.equal(isWebNfcSupported(), true);
    const okRes = await writeNfcPackageViaBrowserReader(comboPkg);
    assert.equal(okRes.recordsCount, 2);

    const overflowPkg = { ...comboPkg, fitsSelectedChip: false, chipType: 'NTAG213' as const, chipCapacityBytes: 137 };
    await assert.rejects(() => writeNfcPackageViaBrowserReader(overflowPkg), /ใหญ่เกินความจุชิป NTAG213/);

    mockMode = 'TIMEOUT_ABORT_ERROR';
    await assert.rejects(() => writeNfcPackageViaBrowserReader(comboPkg, 30), /หมดเวลาแตะแท็ก NFC/);

    mockMode = 'EXTERNAL_ABORT';
    const extController = new AbortController();
    const pendingWrite = writeNfcPackageViaBrowserReader(comboPkg, 10_000, extController.signal);
    setTimeout(() => extController.abort(), 25);
    await assert.rejects(() => pendingWrite, /ยกเลิกการเขียนแท็ก NFC แล้ว/);
  } finally {
    if (hadWindow) g.window = prevWindow;
    else delete g.window;
    if (hadNdef) g.NDEFReader = prevNdef;
    else delete g.NDEFReader;
  }

  // A4 QR sheet printer
  const baseCfg = {
    ...DEFAULT_QR_ORDERING_CONFIG,
    enabled: true,
    wifiSsid: 'Rube<script>alert(1)</script>',
    wifiPassword: 'pass"1234',
    wifiSecurity: 'WPA' as const,
    tableLabels: ['T01', 'T04<img src=x onerror=alert(2)>'],
    nfcEnabled: true,
    nfcTagMode: 'STATIC_TABLE' as const,
    nfcRecordLayout: 'URI_ONLY' as const,
    nfcChipType: 'NTAG213' as const,
  };

  const htmlTh = await renderA4TableQrCardsHtml({
    outletId: 'OUTLET-BR-02',
    storeName: 'Rube <script>evil()</script> Cafe',
    locale: 'th',
    baseUrl: 'http://192.168.1.50:4174',
    config: baseCfg,
    activeSessions: [],
  });
  assert.ok(!htmlTh.includes('<script>evil()</script>'));
  assert.ok(htmlTh.includes('&lt;script&gt;evil()&lt;/script&gt;'));
  assert.ok(htmlTh.includes('o=OUTLET-BR-02'));

  const htmlLo = await renderA4TableQrCardsHtml({
    outletId: 'OUTLET-HQ',
    storeName: 'ຮ້ານກາເຟລາວ',
    locale: 'lo',
    baseUrl: 'http://192.168.1.50:4174',
    config: baseCfg,
    activeSessions: [],
  });
  assert.ok(htmlLo.includes('<html lang="lo">'));
  assert.ok(htmlLo.includes('ປ້າຍ QR ຕັ້ງໂຕະ (A4)'));

  const gWin = globalThis as unknown as { window?: { open?: unknown } | undefined };
  const hadW = Object.prototype.hasOwnProperty.call(gWin, 'window');
  const prevW = gWin.window;
  try {
    gWin.window = { open: () => null };
    assert.equal(
      await openA4TableQrPrintWindow({
        storeName: 'Rube Cafe',
        locale: 'en',
        baseUrl: 'http://192.168.1.50:4174',
        config: { ...baseCfg, tableLabels: ['T01'] },
        activeSessions: [],
      }),
      false
    );
  } finally {
    if (hadW) gWin.window = prevW;
    else delete gWin.window;
  }
});

test('BARCODE-01: 1D Barcode encoders (ZXing round-trip), TSPL2/ZPL/ESC-POS wire builders & 203-DPI label renderer guards', async () => {
  const ean13 = encodeEan13Modules('8851952350161');
  assert.equal(ean13.modules.length, 95);
  assert.equal(decodeModulesWithZxing(ean13).text, '8851952350161');

  const ean8 = encodeEan8Modules('9638507');
  assert.equal(ean8.modules.length, 67);
  assert.equal(decodeModulesWithZxing(ean8).format, BarcodeFormat.EAN_8);

  for (const sku of ['SKU-YUZU-01', 'CAFE-MT-16', '0011223344']) {
    const decoded = decodeModulesWithZxing(encodeCode128Modules(sku));
    assert.equal(decoded.text, sku);
    assert.equal(decoded.format, BarcodeFormat.CODE_128);
  }

  const weightBarcode = buildScaleBarcodeEan13({
    mode: 'WEIGHT_EMBEDDED',
    skuOrPlu: '10045',
    weightMilliKg: 1_250,
  });
  assert.ok(verifyEan13CheckDigit(weightBarcode));
  assert.equal(decodeModulesWithZxing(resolveBarcodeEncoding(weightBarcode, 'AUTO')).text, weightBarcode);
  assert.equal(parseScaleBarcodeEan13(weightBarcode, 18_000).weightMilliKg, 1_250);

  const existing = new Set<string>(['8851952350161']);
  const genTh = generateValidInternalEan13(existing, getInternalEan13PrefixForCountry('TH'));
  assert.ok(verifyEan13CheckDigit(genTh) && genTh.startsWith('885999'));
  assert.equal(matchesScaleBarcodePlu({ sku: 'SKU-45' }, '00045'), true);

  // TSPL2 inverted active-low bitmap + gapMm=0
  const bitmap = new Uint8Array([0xff, 0x00, 0xaa, 0x55, 0xf0, 0x0f, 0x00, 0xff]);
  const tsplBytes = buildTsplLabelBatchWirePayload([
    {
      packedMonochromeBitmap: bitmap,
      widthPx: 16,
      heightPx: 4,
      labelWidthMm: 50,
      labelHeightMm: 30,
      gapMm: 0,
      copies: 3,
    },
  ]);
  const tsplAscii = Buffer.from(tsplBytes).toString('ascii');
  assert.ok(tsplAscii.includes('GAP 0 mm,0 mm\r\n'));
  const marker = Buffer.from('BITMAP 0,0,2,4,0,', 'ascii');
  const idx = Buffer.from(tsplBytes).indexOf(marker);
  assert.ok(idx >= 0);
  for (let i = 0; i < bitmap.length; i += 1) {
    assert.equal(tsplBytes[idx + marker.length + i], bitmap[i]! ^ 0xff);
  }

  // ZPL II
  const zplText = new TextDecoder().decode(
    buildZplLabelBatchWirePayload([
      { packedMonochromeBitmap: bitmap, widthPx: 16, heightPx: 4, labelWidthMm: 50, labelHeightMm: 30, copies: 4 },
    ])
  );
  assert.ok(zplText.includes('^FO0,0^GFA,8,8,2,FF00AA55F00F00FF^FS'));
  assert.ok(zplText.includes('^PQ4,0,1,Y'));

  // ESC/POS band chunking <= 8KB
  const escBitmap = new Uint8Array(72 * 280).fill(0x81);
  const escJob = buildEscPosLabelBatchWirePayload([
    { packedMonochromeBitmap: escBitmap, widthPx: 576, heightPx: 280, labelWidthMm: 72, labelHeightMm: 35, copies: 2 },
  ]);
  assert.ok(escJob.packetsCount >= 2 && escJob.maxPacketByteLength <= 8_192);

  for (const preset of BARCODE_LABEL_SIZE_PRESETS) {
    assert.equal(preset.widthPx203Dpi % 8, 0);
  }

  // QuickBarcodePrintModal SSR + 203-DPI QR collision guard
  const esbuild = await import('esbuild');
  const React = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { createRequire } = await import('node:module');
  const appDir = path.resolve(import.meta.dirname, '../../packages/ui-presentation/src/app');
  const toImport = (rel: string) => path.join(appDir, rel);
  const built = await esbuild.build({
    stdin: {
      contents: [
        `export { I18nProvider } from ${JSON.stringify(toImport('i18n/index.tsx'))};`,
        `export { renderBarcodeLabelsDocumentHtml, renderBarcodeLabelTo203DpiCanvasRaster } from ${JSON.stringify(toImport('utils/barcode-label-renderer.ts'))};`,
        `export { QuickBarcodePrintModal, filterBarcodePresetsForTargetMode, getBarcodeQueueEntryKey, upsertBarcodeQueueEntry } from ${JSON.stringify(toImport('components/BarcodeLabelPrintWorkspace.tsx'))};`,
      ].join('\n'),
      resolveDir: appDir,
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    packages: 'external',
    logLevel: 'silent',
  });
  const req = createRequire(import.meta.url);
  const cjsModule: { exports: Record<string, any> } = { exports: {} };
  new Function('exports', 'require', 'module', built.outputFiles[0]!.text)(cjsModule.exports, req, cjsModule);
  const mod = cjsModule.exports;

  const baseTemplate = {
    showStoreName: true,
    showItemName: true,
    showVariantName: true,
    showPrice: true,
    showSku: true,
    showUnit: true,
    showBarcodeText: true,
    symbology: 'CODE_128',
  };
  const zeroPriceHtml = mod.renderBarcodeLabelsDocumentHtml({
    storeName: 'ร้านทดสอบ',
    locale: 'th',
    presetId: '50x30mm',
    template: baseTemplate,
    items: [
      {
        variantId: 'VAR-FREE-1',
        itemName: 'สินค้าตัวอย่างไม่มีราคา',
        variantName: 'Default',
        sku: 'SKU-ZERO-1',
        barcodeValue: 'SKU-ZERO-1',
        unitName: 'ขวด',
        priceSatang: 0,
        priceFormatted: '',
        copies: 1,
      },
    ],
  });
  assert.ok(zeroPriceHtml && !zeroPriceHtml.includes('/ขวด'));

  const tsplPresets = mod.filterBarcodePresetsForTargetMode('TSPL_LAN_9100');
  assert.ok(tsplPresets.every((p: { kind: string }) => p.kind === 'THERMAL_LABEL'));

  const baseCfg = normalizeBarcodeLabelConfig({
    mode: 'TSPL_LAN_9100',
    tcpHost: '192.168.1.222',
    tcpPort: 9100,
    gapMm: 0,
    defaultPresetId: '50x30mm',
  });
  const quickModalHtml = renderToStaticMarkup(
    React.createElement(
      mod.I18nProvider,
      {
        fiscalConfig: {
          countryCode: 'TH',
          currencyCode: 'THB',
          currencySymbol: '฿',
          currencyDecimals: 2,
          uiLocale: 'en',
          receiptLocale: 'th',
          vatRateBps: 700,
          defaultTaxMode: 'INCLUSIVE',
          cashRoundingStepMajor: 0,
          scalePriceEmbeddedMultiplier: 100,
          laoQrStaticTemplate: '',
          laoQrVerificationPolicy: 'STRICT_REF',
          fxRates: { enabled: false, thbToLakRate: 640, usdToLakRate: 21_500 },
        },
      },
      React.createElement(mod.QuickBarcodePrintModal, {
        open: true,
        outletId: 'OUTLET-HQ',
        variant: {
          id: 'VAR-1',
          sku: '8851952350161',
          barcode: '8851952350161',
          itemName: 'Mineral Water',
          variantName: 'Default',
          unitName: 'Bottle',
          priceSatang: 1_500,
          inStockMilli: 50_000,
          isWeightedScale: false,
          isComposite: false,
          active: true,
        },
        bootstrap: {
          profile: 'RETAIL',
          catalogDetailed: [],
          barcodeLabelConfig: baseCfg,
          printerConfig: { paperWidthMm: 80, mode: 'SIMULATED_MEMORY', autoKickDrawerOnCash: false },
          storeSettings: { storeName: 'Rube', taxId: '0105559999999', branchCode: '00000', rdPosRegNo: 'E0101' },
        },
        currentUser: { id: 'USR-OWNER-01', username: 'owner', displayName: 'Owner', role: 'OWNER', active: true },
        onAddToBatchQueue: () => {},
        onRefreshState: async () => {},
        onToast: () => {},
      })
    )
  );
  assert.ok(quickModalHtml.includes('192.168.1.222'));
  assert.ok(quickModalHtml.includes('Label Gap Spacing (mm)'));
});

test('CONST-A4-01: Offline Construction A4 HTML Printer (6 Forms × 3 Locales × 2 Countries = 36 docs), XSS Escaping, Zero Thai Leakage & UI Hygiene', async () => {
  const xssPayload = `<script>alert("xss")</script> & "Builder"`;
  const sampleQuotation: QuotationDto = {
    id: 'QT-1',
    quoteNumber: 'QT-20260501-0001',
    outletId: 'OUTLET-HQ',
    customerId: 'C-1',
    projectId: 'P-1',
    customerNameSnapshot: xssPayload,
    projectNameSnapshot: 'Site Alpha',
    siteAddress: '123 Road',
    priceTierApplied: 'CONTRACTOR',
    taxMode: 'INCLUSIVE',
    subtotalSatang: 100_000,
    discountSatang: 5_000,
    cuttingFeeTotalSatang: 2_000,
    deliveryFeeSatang: 30_000,
    deliveryFeeTaxable: false,
    taxSatang: 6_346,
    totalSatang: 127_000,
    estimatedWeightGrams: 1_250_000,
    validUntilIso: '2026-05-15',
    status: 'SENT',
    convertedSalesOrderId: null,
    notes: 'Deliver morning',
    createdBy: 'USR-OWNER-01',
    createdAt: '2026-05-01T08:00:00Z',
    updatedAt: '2026-05-01T08:00:00Z',
    items: [
      {
        id: 'QTI-1',
        quotationId: 'QT-1',
        variantId: 'V-1',
        sku: 'CEM-01',
        itemName: 'Portland Cement 50kg',
        variantName: '',
        uomPackId: null,
        soldUomName: 'Bag',
        soldQtyMilli: 10_000,
        conversionFactorMilli: 1_000,
        baseQtyMilli: 10_000,
        soldUnitPriceSatang: 10_000,
        cutInstructions: '',
        cuttingFeeSatang: 0,
        lineTotalSatang: 100_000,
        notes: '',
      },
    ],
  };

  const sampleDelivery: DeliveryOrderDto = {
    id: 'DN-1',
    deliveryNumber: 'DN-20260501-0001',
    salesOrderId: 'SO-1',
    receiptNumber: 'RCP-0001',
    outletId: 'OUTLET-HQ',
    customerId: 'C-1',
    customerName: xssPayload,
    projectId: 'P-1',
    projectName: 'Site Alpha',
    tripSequence: 1,
    siteAddress: '123 Road',
    driverOrPlate: 'TRK-8899',
    receiverName: 'Foreman Som',
    tripWeightGrams: 500_000,
    status: 'DISPATCHED',
    linkedYardTicketId: 'KO-1',
    notes: 'Unload near gate',
    createdBy: 'USR-OWNER-01',
    createdAt: '2026-05-01T09:00:00Z',
    deliveredAt: null,
    items: [
      {
        id: 'DOI-1',
        deliveryOrderId: 'DN-1',
        salesOrderItemId: 'SOI-1',
        variantId: 'V-1',
        sku: 'CEM-01',
        itemName: 'Portland Cement 50kg',
        variantName: '',
        soldUomName: 'Bag',
        deliveredSoldQtyMilli: 10_000,
        deliveredBaseQtyMilli: 10_000,
        cutInstructionsSnapshot: '',
        binLocationSnapshot: 'YARD-A1',
      },
    ],
  };

  const sampleStatement: ArBillingStatementDto = {
    id: 'BL-1',
    statementNumber: 'BL-20260501-0001',
    outletId: 'OUTLET-HQ',
    customerId: 'C-1',
    customerName: xssPayload,
    customerTaxId: '0105566001234',
    customerAddress: '123 Road',
    projectId: 'P-1',
    projectName: 'Site Alpha',
    issueDateIso: '2026-05-01',
    dueDateIso: '2026-05-31',
    totalBalanceSatang: 120_000,
    status: 'ISSUED',
    notes: 'Monthly billing',
    createdBy: 'USR-OWNER-01',
    createdAt: '2026-05-01T10:00:00Z',
    items: [
      {
        arInvoiceId: 'AR-1',
        invoiceNumber: 'INV-20260501-0001',
        salesOrderReceiptNo: 'RCP-0001',
        dueDateIso: '2026-05-31',
        billedSatang: 120_000,
        snapshotBalanceSatang: 120_000,
        currentBalanceSatang: 120_000,
      },
    ],
  };

  const samplePayment: ArPaymentDto = {
    id: 'ARP-1',
    arReceiptNumber: 'AR-RCP-20260501-0001',
    entryKind: 'ORIGINAL',
    reversalOfPaymentId: null,
    isReversed: false,
    customerId: 'C-1',
    customerName: xssPayload,
    outletId: 'OUTLET-HQ',
    terminalId: 'POS-TERM-01',
    shiftId: 'SHF-1',
    cashOrBankReceivedSatang: 116_400,
    whtDeductedSatang: 3_600,
    whtCertificateRef: 'WHT-01',
    settlementDiscountSatang: 0,
    totalSettledSatang: 120_000,
    notes: 'Paid on time',
    receivedBy: 'USR-OWNER-01',
    authorizedByManagerId: null,
    createdAt: '2026-05-01T11:00:00Z',
    legs: [{ id: 'LEG-1', paymentMethod: 'BANK_TRANSFER', amountSatang: 116_400, linkedCashMovementId: null }],
    allocations: [
      {
        arInvoiceId: 'AR-1',
        invoiceNumber: 'INV-20260501-0001',
        allocatedSatang: 120_000,
        whtShareSatang: 3_600,
        discountShareSatang: 0,
      },
    ],
  };

  const sampleReturn: SalesReturnDto = {
    id: 'CN-1',
    creditNoteNumber: 'CN-20260501-0001',
    entryKind: 'ORIGINAL',
    reversalOfReturnId: null,
    isReversed: false,
    salesOrderId: 'SO-1',
    originalReceiptNumber: 'RCP-0001',
    originalTaxInvoiceNo: 'INV-20260501-0001',
    outletId: 'OUTLET-HQ',
    terminalId: 'POS-TERM-01',
    shiftId: 'SHF-1',
    customerId: 'C-1',
    customerName: xssPayload,
    refundMethod: 'CASH',
    grossItemsReturnSatang: 20_000,
    proratedBillDiscountSatang: 2_000,
    restockingFeeSatang: 1_000,
    subtotalRefundSatang: 15_888,
    taxRefundSatang: 1_112,
    totalRefundSatang: 17_000,
    reason: 'Excess stock returned',
    linkedCashMovementId: null,
    authorizedByManagerId: 'USR-OWNER-01',
    performedBy: 'USR-OWNER-01',
    createdAt: '2026-05-01T12:00:00Z',
    items: [
      {
        id: 'CNI-1',
        salesReturnId: 'CN-1',
        salesOrderItemId: 'SOI-1',
        variantId: 'V-1',
        sku: 'CEM-01',
        itemName: 'Portland Cement 50kg',
        variantName: '',
        soldUomName: 'Bag',
        returnCondition: 'RESELLABLE',
        returnedSoldQtyMilli: 2_000,
        returnedBaseQtyMilli: 2_000,
        grossLineReturnSatang: 20_000,
        proratedDiscountSatang: 2_000,
        netRefundLineSatang: 18_000,
        restoredCogsMicroBaht: 120_000_000,
      },
    ],
  };

  const sampleOrder = {
    salesOrderId: 'SO-1',
    receiptNumber: 'RCP-0001',
    abbTaxInvoiceNo: 'INV-20260501-0001',
    shiftId: 'SHF-1',
    cashierId: 'USR-OWNER-01',
    cashierName: 'Owner',
    orderType: 'RETAIL' as const,
    tableOrQueueNo: null,
    status: 'COMPLETED' as const,
    taxMode: 'INCLUSIVE' as const,
    subtotalSatang: 100_000,
    discountSatang: 0,
    netBeforeTaxSatang: 93_458,
    taxSatang: 6_542,
    totalSatang: 100_000,
    totalCogsMicroBaht: 700_000_000,
    paymentMethod: 'CASH' as const,
    cashTenderedSatang: 100_000,
    changeGivenSatang: 0,
    senderBankCode: null,
    slipTransRefLast4: null,
    voidReason: null,
    createdAt: '2026-05-01T08:30:00Z',
    lines: [
      {
        salesOrderItemId: 'SOI-1',
        variantId: 'V-1',
        itemName: 'Portland Cement 50kg',
        unitName: 'Bag',
        quantityMilli: 10_000,
        unitPriceSatang: 10_000,
        modifiersTotalSatang: 0,
        lineTotalSatang: 100_000,
        modifiers: [],
      },
    ],
    constructionSummary: {
      salesOrderId: 'SO-1',
      customerId: 'C-1',
      projectId: 'P-1',
      customerNameSnapshot: xssPayload,
      customerTaxIdSnapshot: '0105566001234',
      customerBranchCodeSnapshot: '00000',
      customerAddressSnapshot: '123 Road',
      projectNameSnapshot: 'Site Alpha',
      priceTierApplied: 'CONTRACTOR' as const,
      merchandiseSubtotalSatang: 100_000,
      cuttingFeeTotalSatang: 0,
      deliveryFeeSatang: 0,
      deliveryFeeTaxable: false,
      totalWeightGrams: 500_000,
      siteAddress: '123 Road',
      truckDriverNote: 'TRK-8899',
      documentType: 'FULL_TAX_INVOICE' as const,
      fullTaxInvoiceNo: 'INV-20260501-0001',
      paymentTermsMode: 'IMMEDIATE' as const,
      quotationId: null,
      creditWarningBypassed: false,
    },
  };

  const countries: readonly CountryCode[] = ['TH', 'LA'];
  const locales: readonly LocaleCode[] = ['th', 'lo', 'en'];
  let renderedCount = 0;

  for (const countryCode of countries) {
    for (const locale of locales) {
      const store: ConstructionA4StoreInfo = {
        storeName: countryCode === 'LA' ? 'RUBE Vientiane Hardware' : 'RUBE Builders Supply',
        storeAddress: '88 Highway',
        taxId: '0105566009999',
        branchCode: '00000',
        rdPosRegNo: 'POS-0001',
        countryCode,
        currencyCode: countryCode === 'LA' ? 'LAK' : 'THB',
        vatRateBps: countryCode === 'LA' ? 1_000 : 700,
        locale,
      };

      const docs = await Promise.all([
        renderConstructionA4DocumentHtml({ formKind: 'QT', store, quotation: sampleQuotation }),
        renderConstructionA4DocumentHtml({ formKind: 'INV', store, order: sampleOrder }),
        renderConstructionA4DocumentHtml({ formKind: 'DN', store, delivery: sampleDelivery }),
        renderConstructionA4DocumentHtml({ formKind: 'BL', store, statement: sampleStatement }),
        renderConstructionA4DocumentHtml({ formKind: 'AR_RCP', store, payment: samplePayment }),
        renderConstructionA4DocumentHtml({ formKind: 'CN', store, salesReturn: sampleReturn }),
      ]);

      for (const html of docs) {
        renderedCount += 1;
        assert.ok(html.includes('@page { size: A4 portrait;'));
        assert.ok(!html.includes('<script>alert('));
        assert.ok(html.includes('&lt;script&gt;'));
        assert.ok(!/https?:\/\/(fonts\.googleapis|cdn\.|unpkg\.com)/i.test(html));
        if (locale === 'lo' || locale === 'en') {
          const thaiRegex = countryCode === 'LA' ? /[\u0E00-\u0E7F]/ : /[\u0E01-\u0E3E\u0E40-\u0E7F]/;
          assert.equal(thaiRegex.exec(html), null, `Thai leaked in A4 HTML (${locale}/${countryCode})`);
        }
      }
    }
  }
  assert.equal(renderedCount, 36);

  // C14 regression: live constructionMeta, print-color-adjust, DEPOSIT, taxMode=NONE & WAREHOUSE guard
  const invHtml = await renderConstructionA4DocumentHtml({
    formKind: 'INV',
    store: {
      storeName: 'RUBE Builders Supply',
      storeAddress: '88 Highway',
      taxId: '0105566009999',
      branchCode: '00000',
      rdPosRegNo: 'POS-0001',
      countryCode: 'TH',
      currencyCode: 'THB',
      vatRateBps: 700,
      locale: 'en',
    },
    order: {
      ...sampleOrder,
      taxMode: 'NONE',
      subtotalSatang: 110_000,
      netBeforeTaxSatang: 110_000,
      taxSatang: 0,
      totalSatang: 160_000,
      constructionSummary: undefined,
      constructionMeta: {
        ...sampleOrder.constructionSummary,
        customerNameSnapshot: 'Contractor Beta',
        cuttingFeeTotalSatang: 10_000,
        deliveryFeeSatang: 50_000,
        paymentTermsMode: 'DEPOSIT',
        immediatePaidSatang: 60_000,
        arBalanceSatang: 100_000,
        dueDateIso: '2026-06-01',
      },
    },
  });
  assert.ok(invHtml.includes('Contractor Beta'));
  assert.ok(invHtml.includes('print-color-adjust: exact'));
  assert.ok(invHtml.includes('฿600.00'));
  assert.ok(invHtml.includes('฿1,000.00'));
  assert.ok(!invHtml.includes('VAT 7%'));

  for (const rel of [
    'packages/ui-presentation/src/app/utils/a4-construction-docs-printer.ts',
    'packages/ui-presentation/src/app/components/ConstructionArWorkspace.tsx',
    'packages/ui-presentation/src/app/components/ConstructionDocsWorkspace.tsx',
    'packages/ui-presentation/src/app/components/ConstructionPosPanel.tsx',
    'packages/ui-presentation/src/app/components/ConstructionWarehousePanel.tsx',
  ]) {
    const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
    assert.ok(!/\bwindow\.(alert|confirm|prompt)\s*\(/.test(src), `${rel} must not use blocking window dialogs`);
    assert.ok(!/\bparseFloat\s*\(/.test(src), `${rel} must not use parseFloat`);
  }
});
