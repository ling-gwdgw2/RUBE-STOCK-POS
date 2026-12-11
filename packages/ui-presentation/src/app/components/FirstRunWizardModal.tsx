import React, { useEffect, useId, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  Coffee,
  Download,
  Eye,
  EyeOff,
  Globe,
  HardHat,
  KeyRound,
  Layers,
  Monitor,
  Network,
  Printer,
  QrCode,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Store,
  Usb,
} from 'lucide-react';
import QRCode from 'qrcode';
import {
  DEFAULT_LA_FISCAL_CONFIG,
  DEFAULT_TH_FISCAL_CONFIG,
  parseMoneyInputToMinor,
  type CashRoundingStepMajor,
  type CountryCode,
  type LaoQrVerificationPolicy,
  type LocaleCode,
} from '../../../../shared-contracts/src/currency.ts';
import { posTransport } from '../api/pos-transport.ts';
import { pickLocaleText } from '../i18n/index.tsx';
import type {
  BusinessProfile,
  PrinterHardwareConfigDto,
  PrinterTransportMode,
  StaffUserDto,
  StoreIdentitySettingsDto,
  TaxMode,
} from '../types.ts';
import { sanitizePinInput } from '../utils/keyboard-digits.ts';
import { UI_INTERACTION } from './ui/UiPrimitives.tsx';

interface FirstRunWizardModalProps {
  open: boolean;
  isPreviewMode?: boolean | undefined;
  initialStoreSettings?: StoreIdentitySettingsDto | undefined;
  initialPrinterConfig?: PrinterHardwareConfigDto | undefined;
  onCompleted: (ownerUser: StaffUserDto) => Promise<void>;
  onCancelPreview?: (() => Promise<void>) | undefined;
}

const DEFAULT_WIZARD_STORE_NAMES = new Set([
  'ร้านค้าของฉัน',
  'ร้านค้าของฉัน (My Store)',
  'ร้านค้าของฉัน (สปป.ลาว)',
  'ຮ້ານຄ້າຂອງຂ້ອຍ',
  'ຮ້ານຄ້າຂອງຂ້ອຍ (My Lao Store)',
  'My Store',
]);
const DEFAULT_WIZARD_OWNER_NAMES = new Set([
  'เจ้าของร้าน',
  'เจ้าของร้าน (Owner)',
  'ເຈົ້າຂອງຮ້ານ',
  'ເຈົ້າຂອງຮ້ານ (Owner)',
  'Store Owner',
]);

function defaultStoreNameForLocale(locale: LocaleCode, country: CountryCode): string {
  return pickLocaleText(
    locale,
    country === 'LA' ? 'ร้านค้าของฉัน' : 'ร้านค้าของฉัน',
    'ຮ້ານຄ້າຂອງຂ້ອຍ',
    'My Store'
  );
}

function defaultOwnerNameForLocale(locale: LocaleCode): string {
  return pickLocaleText(locale, 'เจ้าของร้าน', 'ເຈົ້າຂອງຮ້ານ', 'Store Owner');
}

export const FirstRunWizardModal: React.FC<FirstRunWizardModalProps> = ({
  open,
  isPreviewMode = false,
  initialStoreSettings,
  initialPrinterConfig,
  onCompleted,
  onCancelPreview,
}) => {
  const uid = useId();
  const stepHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const initialFiscal = initialStoreSettings?.fiscalConfig;
  const initialUiLocale: LocaleCode = initialFiscal?.uiLocale ?? 'th';
  const initialCountry: CountryCode = initialFiscal?.countryCode ?? 'TH';
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [countryCode, setCountryCode] = useState<CountryCode>(initialCountry);
  const [uiLocale, setUiLocale] = useState<LocaleCode>(initialUiLocale);
  const [receiptLocale, setReceiptLocale] = useState<LocaleCode>(
    initialFiscal?.receiptLocale ?? 'th'
  );
  const [vatRateBps, setVatRateBps] = useState<number>(initialFiscal?.vatRateBps ?? 700);
  const [defaultTaxMode, setDefaultTaxMode] = useState<TaxMode>(
    initialFiscal?.defaultTaxMode ?? 'INCLUSIVE'
  );
  const [cashRoundingStepMajor, setCashRoundingStepMajor] = useState<CashRoundingStepMajor>(
    initialFiscal?.cashRoundingStepMajor ?? 0
  );
  const [businessProfile, setBusinessProfile] = useState<BusinessProfile>(
    initialStoreSettings?.businessProfile ?? 'HYBRID'
  );
  const [storeName, setStoreName] = useState(
    initialStoreSettings?.storeName || defaultStoreNameForLocale(initialUiLocale, initialCountry)
  );
  const [storeAddress, setStoreAddress] = useState(
    initialStoreSettings?.storeAddress || initialFiscal?.storeAddress || ''
  );
  const [taxId, setTaxId] = useState(initialStoreSettings?.taxId || '0105566009999');
  const [branchCode, setBranchCode] = useState(initialStoreSettings?.branchCode || '00000');
  const [rdPosRegNo, setRdPosRegNo] = useState(initialStoreSettings?.rdPosRegNo || 'RD-POS-0001');
  const [promptPayId, setPromptPayId] = useState(
    initialStoreSettings?.promptPayId || '0812345678'
  );
  const [laoQrStaticTemplate, setLaoQrStaticTemplate] = useState(
    initialFiscal?.laoQrStaticTemplate || ''
  );
  const [laoQrVerificationPolicy, setLaoQrVerificationPolicy] = useState<LaoQrVerificationPolicy>(
    initialFiscal?.laoQrVerificationPolicy ?? 'STRICT_REF'
  );
  const [fxEnabled, setFxEnabled] = useState<boolean>(initialFiscal?.fxRates?.enabled ?? false);
  const [fxThbRateInput, setFxThbRateInput] = useState<string>(
    String(initialFiscal?.fxRates?.thbToLakRate ?? 640)
  );
  const [fxUsdRateInput, setFxUsdRateInput] = useState<string>(
    String(initialFiscal?.fxRates?.usdToLakRate ?? 21500)
  );
  const [laoQrPreviewUrl, setLaoQrPreviewUrl] = useState<string | null>(null);
  const [laoQrPreviewMeta, setLaoQrPreviewMeta] = useState<string | null>(null);
  const [validatingLaoQr, setValidatingLaoQr] = useState(false);
  const [validatingStep1, setValidatingStep1] = useState(false);
  const [loadDemoSampleCatalog, setLoadDemoSampleCatalog] = useState(false);

  // Step 2: Owner Account & Recovery Passphrase
  const [ownerDisplayName, setOwnerDisplayName] = useState(() =>
    defaultOwnerNameForLocale(initialUiLocale)
  );
  const [ownerUsername, setOwnerUsername] = useState('owner');
  const [ownerPin, setOwnerPin] = useState('');
  const [ownerPinConfirm, setOwnerPinConfirm] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [recoveryPassphrase, setRecoveryPassphrase] = useState('RUBE-RECOVERY-2026-SAFE');

  // Step 3: Printer & Initial Opening Float
  const [printerMode, setPrinterMode] = useState<PrinterTransportMode>(
    initialPrinterConfig?.mode ?? 'WINDOWS_RAW_USB'
  );
  const [tcpHost, setTcpHost] = useState(initialPrinterConfig?.tcpHost || '192.168.1.200');
  const [tcpPort, setTcpPort] = useState(String(initialPrinterConfig?.tcpPort ?? 9100));
  const [windowsPrinterName, setWindowsPrinterName] = useState(
    initialPrinterConfig?.windowsPrinterName ?? ''
  );
  const [discoveredPrinters, setDiscoveredPrinters] = useState<
    Array<{ name: string; portName: string; isDefault: boolean }>
  >([]);
  const [paperWidthMm, setPaperWidthMm] = useState<80 | 58>(
    initialPrinterConfig?.paperWidthMm === 58 ? 58 : 80
  );
  const [openingCashBaht, setOpeningCashBaht] = useState(
    initialFiscal?.countryCode === 'LA' ? '500000' : '1000.00'
  );

  // Step 4: Generated Recovery Kit
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [completedData, setCompletedData] = useState<{
    ownerUser: StaffUserDto;
    recoveryKitFilename: string;
    recoveryKitContent: string;
  } | null>(null);
  const [downloadedKit, setDownloadedKit] = useState(false);

  const pick = (thText: string, loText: string, enText: string) =>
    pickLocaleText(uiLocale, thText, loText, enText);

  useEffect(() => {
    if (!open) return;
    stepHeadingRef.current?.focus({ preventScroll: true });
  }, [open, step]);

  const handleSelectCountry = (nextCountry: CountryCode) => {
    setCountryCode(nextCountry);
    setErrorMsg(null);
    if (nextCountry === 'LA') {
      const nextLoc = uiLocale === 'en' ? 'en' : DEFAULT_LA_FISCAL_CONFIG.uiLocale;
      setUiLocale(nextLoc);
      setReceiptLocale(nextLoc === 'en' ? 'en' : DEFAULT_LA_FISCAL_CONFIG.receiptLocale);
      setVatRateBps(DEFAULT_LA_FISCAL_CONFIG.vatRateBps);
      setDefaultTaxMode('INCLUSIVE');
      setCashRoundingStepMajor(500);
      if (!storeName || DEFAULT_WIZARD_STORE_NAMES.has(storeName)) {
        setStoreName(defaultStoreNameForLocale(nextLoc, 'LA'));
      }
      if (!taxId || taxId === '0105566009999') {
        setTaxId('123456789012');
      }
      if (!rdPosRegNo || rdPosRegNo === 'RD-POS-0001') {
        setRdPosRegNo('LA-POS-0001');
      }
      if (!ownerDisplayName || DEFAULT_WIZARD_OWNER_NAMES.has(ownerDisplayName)) {
        setOwnerDisplayName(defaultOwnerNameForLocale(nextLoc));
      }
      if (openingCashBaht === '1000.00') {
        setOpeningCashBaht('500000');
      }
    } else {
      const nextLoc = uiLocale === 'en' ? 'en' : DEFAULT_TH_FISCAL_CONFIG.uiLocale;
      setUiLocale(nextLoc);
      setReceiptLocale(nextLoc === 'en' ? 'en' : DEFAULT_TH_FISCAL_CONFIG.receiptLocale);
      setVatRateBps(DEFAULT_TH_FISCAL_CONFIG.vatRateBps);
      setDefaultTaxMode('INCLUSIVE');
      setCashRoundingStepMajor(0);
      if (!storeName || DEFAULT_WIZARD_STORE_NAMES.has(storeName)) {
        setStoreName(defaultStoreNameForLocale(nextLoc, 'TH'));
      }
      if (!taxId || taxId === '123456789012') {
        setTaxId('0105566009999');
      }
      if (!rdPosRegNo || rdPosRegNo === 'LA-POS-0001') {
        setRdPosRegNo('RD-POS-0001');
      }
      if (!ownerDisplayName || DEFAULT_WIZARD_OWNER_NAMES.has(ownerDisplayName)) {
        setOwnerDisplayName(defaultOwnerNameForLocale(nextLoc));
      }
      if (openingCashBaht === '500000') {
        setOpeningCashBaht('1000.00');
      }
    }
  };

  const handleValidateOrSampleLaoQr = async (generateSample: boolean) => {
    setValidatingLaoQr(true);
    setErrorMsg(null);
    try {
      const res = await posTransport.validateLaoQrTemplate(
        generateSample
          ? {
              generateSample: true,
              merchantName: storeName || 'RUBE LAO SHOP',
              merchantCity: 'VIENTIANE',
              previewAmountSatang: 3_500_000,
            }
          : {
              rawTemplate: laoQrStaticTemplate,
              previewAmountSatang: 3_500_000,
            }
      );
      if (!res.valid || !res.normalizedTemplate || !res.previewPayload) {
        setLaoQrPreviewUrl(null);
        setLaoQrPreviewMeta(null);
        setErrorMsg(
          res.errorReason ||
            pick(
              'รหัส QR ร้านไม่ถูกต้อง กรุณาตรวจสอบอีกครั้ง',
              'ລະຫັດ QR ຮ້ານບໍ່ຖືກຕ້ອງ ກະລຸນາກວດສອບອີກຄັ້ງ',
              'Store QR code format is invalid'
            )
        );
        return;
      }
      setLaoQrStaticTemplate(res.normalizedTemplate);
      const url = await QRCode.toDataURL(res.previewPayload, {
        width: 176,
        margin: 1,
        color: { dark: '#181a1f', light: '#ffffff' },
      });
      setLaoQrPreviewUrl(url);
      setLaoQrPreviewMeta(
        `${res.merchantName || 'LAOQR'} · ${pick('ตัวอย่างยอดโอน 35,000 ₭', 'ຕົວຢ່າງຍອດໂອນ 35,000 ₭', 'Sample 35,000 ₭')}`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setValidatingLaoQr(false);
    }
  };

  useEffect(() => {
    if (!open || !initialStoreSettings?.storeName) return;
    setBusinessProfile(initialStoreSettings.businessProfile);
    setStoreName(initialStoreSettings.storeName);
    setStoreAddress(
      initialStoreSettings.storeAddress ?? initialStoreSettings.fiscalConfig?.storeAddress ?? ''
    );
    setTaxId(initialStoreSettings.taxId);
    setBranchCode(initialStoreSettings.branchCode);
    setRdPosRegNo(initialStoreSettings.rdPosRegNo);
    setPromptPayId(initialStoreSettings.promptPayId);
    if (initialStoreSettings.fiscalConfig) {
      setCountryCode(initialStoreSettings.fiscalConfig.countryCode);
      setUiLocale(initialStoreSettings.fiscalConfig.uiLocale);
      setReceiptLocale(initialStoreSettings.fiscalConfig.receiptLocale);
      setVatRateBps(initialStoreSettings.fiscalConfig.vatRateBps);
      setDefaultTaxMode(initialStoreSettings.fiscalConfig.defaultTaxMode);
      setCashRoundingStepMajor(initialStoreSettings.fiscalConfig.cashRoundingStepMajor);
      setLaoQrStaticTemplate(initialStoreSettings.fiscalConfig.laoQrStaticTemplate);
      setLaoQrVerificationPolicy(initialStoreSettings.fiscalConfig.laoQrVerificationPolicy);
      if (initialStoreSettings.fiscalConfig.fxRates) {
        setFxEnabled(initialStoreSettings.fiscalConfig.fxRates.enabled);
        setFxThbRateInput(String(initialStoreSettings.fiscalConfig.fxRates.thbToLakRate));
        setFxUsdRateInput(String(initialStoreSettings.fiscalConfig.fxRates.usdToLakRate));
      }
    }
  }, [open, initialStoreSettings]);

  useEffect(() => {
    if (!open || !initialPrinterConfig) return;
    setPrinterMode(initialPrinterConfig.mode);
    setTcpHost(initialPrinterConfig.tcpHost);
    setTcpPort(String(initialPrinterConfig.tcpPort));
    setPaperWidthMm(initialPrinterConfig.paperWidthMm);
    if (initialPrinterConfig.windowsPrinterName) {
      setWindowsPrinterName(initialPrinterConfig.windowsPrinterName);
    }
  }, [open, initialPrinterConfig]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void posTransport
      .listWindowsPrinters()
      .then((res) => {
        if (cancelled) return;
        setDiscoveredPrinters(res.printers);
        const def = res.printers.find((p) => p.isDefault) ?? res.printers[0];
        if (def) {
          setWindowsPrinterName((prev) => prev || def.name);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open]);

  if (!open) return null;

  const handleStep1Next = async () => {
    if (validatingStep1) return;
    if (!storeName.trim()) {
      setErrorMsg(
        pick('กรุณากรอกชื่อร้านของคุณ', 'ກະລຸນາປ້ອນຊື່ຮ້ານຂອງທ່ານ', 'Please enter your store name')
      );
      return;
    }
    if (countryCode === 'TH') {
      const cleanPp = promptPayId.replace(/\D/g, '');
      if (cleanPp.length !== 10 && cleanPp.length !== 13 && cleanPp.length !== 15) {
        setErrorMsg(
          pick(
            'หมายเลขพร้อมเพย์ต้องเป็นเบอร์มือถือ 10 หลัก หรือเลขประจำตัวผู้เสียภาษี 13 หลัก',
            'ໝາຍເລກ PromptPay ຕ້ອງມີ 10 ຫຼື 13 ຫຼັກ',
            'PromptPay ID must be a 10-digit mobile number or 13-digit Tax ID'
          )
        );
        return;
      }
    } else if (laoQrStaticTemplate.trim()) {
      setValidatingStep1(true);
      try {
        const check = await posTransport.validateLaoQrTemplate({
          rawTemplate: laoQrStaticTemplate.trim(),
        });
        if (!check.valid) {
          setErrorMsg(
            check.errorReason ||
              pick(
                'รหัส QR รับโอนไม่ถูกต้อง กรุณาตรวจสอบหรือเว้นว่างไว้ก่อน',
                'ລະຫັດ QR ຮັບໂອນບໍ່ຖືກຕ້ອງ ກະລຸນາກວດສອບ ຫຼື ປະວ່າງໄວ້ກ່ອນ',
                'LAOQR template is invalid — please check or leave blank for now'
              )
          );
          return;
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
        return;
      } finally {
        setValidatingStep1(false);
      }
    }
    setErrorMsg(null);
    setStep(2);
  };

  const handleStep2Next = () => {
    if (!/^\d{4,8}$/.test(ownerPin)) {
      setErrorMsg(
        pick(
          'รหัส PIN เจ้าของร้านต้องเป็นตัวเลข 4–8 หลัก',
          'ລະຫັດ PIN ເຈົ້າຂອງຮ້ານຕ້ອງເປັນຕົວເລກ 4–8 ຫຼັກ',
          'Owner PIN must be 4–8 digits'
        )
      );
      return;
    }
    if (ownerPin !== ownerPinConfirm) {
      setErrorMsg(
        pick(
          'รหัส PIN ทั้งสองช่องไม่ตรงกัน กรุณากรอกใหม่',
          'ລະຫັດ PIN ທັງສອງຊ່ອງບໍ່ຕົງກັນ ກະລຸນາປ້ອນໃໝ່',
          'Both PIN fields must match'
        )
      );
      return;
    }
    if (recoveryPassphrase.trim().length < 12) {
      setErrorMsg(
        pick(
          'รหัสลับกู้คืนข้อมูลต้องยาวอย่างน้อย 12 ตัวอักษร',
          'ລະຫັດລັບກູ້ຄືນຂໍ້ມູນຕ້ອງຍາວຢ່າງໜ້ອຍ 12 ຕົວອັກສອນ',
          'Backup recovery password must be at least 12 characters'
        )
      );
      return;
    }
    setErrorMsg(null);
    setStep(3);
  };

  const handleCompleteSetup = async () => {
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const currencyCode = countryCode === 'LA' ? 'LAK' : 'THB';
      const openingCashSatang = Math.max(
        0,
        parseMoneyInputToMinor(openingCashBaht || '0', currencyCode)
      );
      const printerConfig: PrinterHardwareConfigDto = {
        mode: printerMode,
        tcpHost: tcpHost.trim() || '192.168.1.200',
        tcpPort: Number(tcpPort || 9100),
        windowsPrinterName,
        paperWidthMm,
        autoKickDrawerOnCash: true,
      };

      const res = await posTransport.completeFirstRunOnboarding({
        businessProfile,
        countryCode,
        uiLocale,
        receiptLocale,
        vatRateBps: defaultTaxMode === 'NONE' ? 0 : vatRateBps,
        defaultTaxMode,
        cashRoundingStepMajor: countryCode === 'LA' ? cashRoundingStepMajor : 0,
        scalePriceEmbeddedMultiplier: countryCode === 'LA' ? 10_000 : 1,
        storeName,
        storeAddress,
        taxId,
        branchCode,
        rdPosRegNo,
        promptPayId: countryCode === 'TH' ? promptPayId : '',
        laoQrStaticTemplate: countryCode === 'LA' ? laoQrStaticTemplate.trim() : '',
        laoQrVerificationPolicy,
        fxRates: {
          enabled: countryCode === 'LA' && fxEnabled,
          thbToLakRate: Math.max(1, Math.round(Number(fxThbRateInput.replace(/\D/g, '') || 640))),
          usdToLakRate: Math.max(1, Math.round(Number(fxUsdRateInput.replace(/\D/g, '') || 21500))),
        },
        ownerDisplayName,
        ownerUsername,
        ownerPin,
        recoveryPassphrase,
        loadDemoSampleCatalog,
        openingCashSatang,
        printerConfig,
      });

      setCompletedData({
        ownerUser: res.ownerUser,
        recoveryKitFilename: res.recoveryKitFilename,
        recoveryKitContent: res.recoveryKitContent,
      });
      setStep(4);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const triggerDownloadRecoveryKit = () => {
    if (!completedData) return;
    const blob = new Blob([completedData.recoveryKitContent], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = completedData.recoveryKitFilename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setDownloadedKit(true);
  };

  const wizardSteps = [
    { n: 1 as const, label: pick('ข้อมูลร้าน', 'ຂໍ້ມູນຮ້ານ', 'Store') },
    { n: 2 as const, label: pick('รหัสผ่าน', 'ລະຫັດຜ່ານ', 'Owner PIN') },
    { n: 3 as const, label: pick('เครื่องพิมพ์', 'ເຄື່ອງພິມ', 'Printer') },
    { n: 4 as const, label: pick('พร้อมใช้งาน', 'ພ້ອມໃຊ້ງານ', 'Ready') },
  ];

  const inputClass = `h-11 w-full rounded-xl border border-hairline bg-canvas px-3.5 text-sm text-ink placeholder:text-ink-muted ${UI_INTERACTION.focusControl}`;
  const selectClass = `h-11 w-full rounded-xl border border-hairline bg-canvas px-3.5 text-sm text-ink ${UI_INTERACTION.focusSelect}`;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${uid}-wizard-title`}
      className="fixed inset-0 z-50 overflow-y-auto bg-app-bg text-ink"
      style={{
        backgroundImage:
          'radial-gradient(ellipse 80% 50% at 50% -10%, rgba(26, 115, 232, 0.09), transparent 65%)',
      }}
    >
      <div className="mx-auto max-w-[760px] px-4 sm:px-6 py-4 sm:py-6 space-y-4">
        {/* Clean Top Brand & Language Bar */}
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div
              className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-[#1a73e8] to-[#1557b0] text-white font-google-display text-lg font-bold shadow-sm"
              aria-hidden="true"
            >
              R
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-google-display text-[15px] font-semibold tracking-[-0.01em] text-ink">
                  RUBE POS
                </span>
                <span className="rounded-full bg-primary-soft px-2.5 py-0.5 text-[11px] font-medium text-primary-dark">
                  {isPreviewMode
                    ? pick('ตั้งค่าร้านใหม่', 'ຕັ້ງຄ່າຮ້ານໃໝ່', 'Store Setup')
                    : pick('เริ่มต้นใช้งาน', 'ເລີ່ມຕົ້ນໃຊ້ງານ', 'Welcome Setup')}
                </span>
              </div>
              <p className="text-xs text-ink-muted">
                {pick(
                  'ใช้งานง่าย พร้อมขายได้แม้ไม่มีอินเทอร์เน็ต',
                  'ໃຊ້ງານງ່າຍ ພ້ອມຂາຍໄດ້ແມ້ບໍ່ມີອິນເຕີເນັດ',
                  'Simple offline-ready point of sale'
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div
              className="inline-flex items-center rounded-xl bg-surface-2 p-1 text-xs"
              role="group"
              aria-label={pick('เลือกภาษา', 'ເລືອກພາສາ', 'Select language')}
            >
              {(['lo', 'th', 'en'] as const).map((loc) => (
                <button
                  key={loc}
                  type="button"
                  onClick={() => {
                    setUiLocale(loc);
                    setReceiptLocale(loc);
                    if (DEFAULT_WIZARD_STORE_NAMES.has(storeName)) {
                      setStoreName(defaultStoreNameForLocale(loc, countryCode));
                    }
                    if (DEFAULT_WIZARD_OWNER_NAMES.has(ownerDisplayName)) {
                      setOwnerDisplayName(defaultOwnerNameForLocale(loc));
                    }
                  }}
                  className={`h-8 rounded-lg px-3 font-google-display text-xs font-medium ${UI_INTERACTION.focusButton} ${
                    uiLocale === loc
                      ? 'bg-canvas text-ink shadow-xs'
                      : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {loc === 'lo' ? 'ລາວ' : loc === 'th' ? 'ไทย' : 'EN'}
                </button>
              ))}
            </div>

            {onCancelPreview && (
              <button
                type="button"
                onClick={() => void onCancelPreview()}
                className={`h-10 rounded-full border border-hairline bg-canvas px-4 font-google-display text-xs font-medium text-ink-soft hover:border-ink hover:text-ink ${UI_INTERACTION.focusButton}`}
              >
                {pick('กลับหน้าขาย', 'ກັບໜ້າຂາຍ', 'Back to POS')}
              </button>
            )}
          </div>
        </header>

        {/* Accessible Progress Stepper */}
        <nav
          aria-label={pick('ขั้นตอนการตั้งค่าร้าน', 'ຂັ້ນຕອນການຕັ້ງຄ່າຮ້ານ', 'Setup progress')}
          className="px-1"
        >
          <ol className="grid grid-cols-4 gap-2 sm:gap-3">
            {wizardSteps.map((s) => {
              const isCurrent = step === s.n;
              const isDone = step > s.n;
              return (
                <li
                  key={s.n}
                  aria-current={isCurrent ? 'step' : undefined}
                  className="space-y-2"
                >
                  <div
                    className={`h-1.5 rounded-full transition-colors duration-200 ${
                      isDone || isCurrent ? 'bg-primary' : 'bg-hairline/80'
                    }`}
                  />
                  <div className="flex items-center gap-1.5 text-xs">
                    <span
                      className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${
                        isDone
                          ? 'bg-success-soft text-success'
                          : isCurrent
                            ? 'bg-primary text-white'
                            : 'bg-surface-2 text-ink-muted'
                      }`}
                    >
                      {isDone ? <Check className="h-3 w-3" aria-hidden="true" /> : s.n}
                    </span>
                    <span
                      className={`truncate font-google-display ${
                        isCurrent
                          ? 'font-semibold text-ink'
                          : isDone
                            ? 'font-medium text-ink-soft'
                            : 'text-ink-muted'
                      }`}
                    >
                      {s.label}
                    </span>
                  </div>
                </li>
              );
            })}
          </ol>
        </nav>

        {/* Main Elevated Light-Clean Card */}
        <main className="rounded-2xl border border-black/[0.07] bg-canvas p-5 sm:p-7 shadow-[0_12px_36px_-12px_rgba(15,23,42,0.10),0_1px_3px_rgba(15,23,42,0.05)]">
          {errorMsg && (
            <div
              role="alert"
              className="mb-6 rounded-xl border border-danger/30 bg-danger-soft px-4 py-3 text-sm font-medium text-danger"
            >
              {errorMsg}
            </div>
          )}

          {/* ==================== STEP 1: STORE BASICS ==================== */}
          {step === 1 && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleStep1Next();
              }}
              className="space-y-5"
            >
              <div>
                <h1
                  id={`${uid}-wizard-title`}
                  ref={stepHeadingRef}
                  tabIndex={-1}
                  className="font-google-display text-2xl sm:text-[28px] font-semibold tracking-[-0.02em] text-ink focus:outline-none"
                >
                  {pick('เริ่มตั้งค่าร้านของคุณ', 'ເລີ່ມຕັ້ງຄ່າຮ້ານຂອງທ່ານ', 'Set up your store')}
                </h1>
                <p className="mt-1.5 text-sm text-ink-muted">
                  {pick(
                    'กรอกข้อมูลพื้นฐานไม่กี่อย่างก็พร้อมขายได้เลย ตั้งค่าอื่นปรับเพิ่มทีหลังได้ทุกเมื่อ',
                    'ປ້ອນຂໍ້ມູນພື້ນຖານບໍ່ເທົ່າໃດຢ່າງກໍພ້ອມຂາຍໄດ້ເລີຍ ຕັ້ງຄ່າອື່ນປັບເພີ່ມພາຍຫຼັງໄດ້ຕະຫຼອດ',
                    'Just a few essentials to get started — you can adjust everything later in Settings.'
                  )}
                </p>
              </div>

              {/* Country & Currency */}
              <fieldset className="space-y-2.5">
                <legend className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.04em] text-ink-muted">
                  <Globe className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                  <span>{pick('ประเทศและสกุลเงิน', 'ປະເທດ ແລະ ສະກຸນເງິນ', 'Country & currency')}</span>
                </legend>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    aria-pressed={countryCode === 'TH'}
                    onClick={() => handleSelectCountry('TH')}
                    className={`flex flex-col justify-start rounded-xl border p-4 text-left ${UI_INTERACTION.focusButton} ${
                      countryCode === 'TH'
                        ? 'border-primary bg-primary-soft/55 ring-1 ring-primary/30'
                        : 'border-hairline bg-canvas hover:border-primary/60 hover:bg-surface-1/60'
                    }`}
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="font-google-display text-[15px] font-semibold text-ink">
                        {pick('ประเทศไทย · บาท (฿)', 'ປະເທດໄທ · ບາດ (฿)', 'Thailand · THB (฿)')}
                      </span>
                      {countryCode === 'TH' && (
                        <CheckCircle2 className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
                      )}
                    </div>
                    <p className="mt-1 text-xs text-ink-muted">
                      {pick(
                        'ภาษี 7% · ใบเสร็จมาตรฐานไทย · รับโอนพร้อมเพย์',
                        'ອາກອນ 7% · ໃບບິນມາດຕະຖານໄທ · ຮັບໂອນ PromptPay',
                        '7% VAT · Thai receipts · PromptPay QR'
                      )}
                    </p>
                  </button>

                  <button
                    type="button"
                    aria-pressed={countryCode === 'LA'}
                    onClick={() => handleSelectCountry('LA')}
                    className={`flex flex-col justify-start rounded-xl border p-4 text-left ${UI_INTERACTION.focusButton} ${
                      countryCode === 'LA'
                        ? 'border-primary bg-primary-soft/55 ring-1 ring-primary/30'
                        : 'border-hairline bg-canvas hover:border-primary/60 hover:bg-surface-1/60'
                    }`}
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="font-google-display text-[15px] font-semibold text-ink">
                        {pick('สปป.ลาว · กีบ (₭)', 'ສປປ.ລາວ · ກີບ (₭)', 'Lao PDR · LAK (₭)')}
                      </span>
                      {countryCode === 'LA' && (
                        <CheckCircle2 className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
                      )}
                    </div>
                    <p className="mt-1 text-xs text-ink-muted">
                      {pick(
                        'ภาษี 10% หรือ 0% · รับโอน LAOQR / OnePay · ปัดเศษเงินสด',
                        'ອມພ 10% ຫຼື 0% · ຮັບໂອນ LAOQR / OnePay · ປັດເສດເງິນສົດ',
                        '10% or 0% VAT · LAOQR / OnePay · Cash rounding'
                      )}
                    </p>
                  </button>
                </div>
              </fieldset>

              {/* Business Type */}
              <fieldset className="space-y-2.5">
                <legend className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.04em] text-ink-muted">
                  <Store className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                  <span>{pick('ประเภทร้านค้าของคุณ', 'ປະເພດຮ້ານຄ້າຂອງທ່ານ', 'Store type')}</span>
                </legend>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {[
                    {
                      id: 'HOSPITALITY' as const,
                      icon: Coffee,
                      title: pick('คาเฟ่ / ร้านอาหาร', 'ຄາເຟ່ / ຮ້ານອາຫານ', 'Café / Restaurant'),
                      sub: pick(
                        'ปุ่มเมนูภาพใหญ่ สั่งเข้าครัว และตัดสต็อกตามสูตร',
                        'ປຸ່ມເມນູພາບໃຫຍ່ ສົ່ງເຂົ້າຄົວ ແລະ ຕັດສະຕັອກຕາມສູດ',
                        'Visual menu tiles, kitchen screen & recipes'
                      ),
                    },
                    {
                      id: 'RETAIL' as const,
                      icon: ShoppingBag,
                      title: pick('ร้านค้าปลีก / มินิมาร์ท', 'ຮ້ານຂາຍຍ່ອຍ / ມິນິມາດ', 'Retail / Minimart'),
                      sub: pick(
                        'เน้นยิงบาร์โค้ดไว และชั่งน้ำหนักสินค้า',
                        'ເນັ້ນຍິງບາໂຄດໄວ ແລະ ຊັ່ງນ້ຳໜັກສິນຄ້າ',
                        'Fast barcode scanning & weighted items'
                      ),
                    },
                    {
                      id: 'HYBRID' as const,
                      icon: Layers,
                      title: pick('ร้านผสมครบวงจร', 'ຮ້ານປະສົມຄົບວົງຈອນ', 'All-in-One (Retail + Café)'),
                      sub: pick(
                        'รวมค้าปลีก + คาเฟ่/ร้านอาหาร สลับหน้าขายได้อิสระ',
                        'ລວມຂາຍຍ່ອຍ + ຄາເຟ່/ຮ້ານອາຫານ ສະຫຼັບໜ້າຂາຍໄດ້ອິດສະຫຼະ',
                        'Combines retail & café/restaurant features in one register'
                      ),
                    },
                    {
                      id: 'CONSTRUCTION' as const,
                      icon: HardHat,
                      title: pick('ร้านวัสดุก่อสร้าง / ฮาร์ดแวร์', 'ຮ້ານວັດສະດຸກໍ່ສ້າງ / ຮາດແວ', 'Construction / Hardware'),
                      sub: pick(
                        'หลายหน่วยขาย (พาเลท/มัด/ถุง), ราคาช่าง 3 ระดับ, ใบเสนอราคา, ทยอยส่งของ, ลูกหนี้เครดิต AR & พิมพ์ A4',
                        'ຫຼາຍໜ່ວຍຂາຍ, ລາຄາຊ່າງ 3 ລະດັບ, ໃບສະເໜີລາຄາ, ທະຍອຍສົ່ງ, ລູກໜີ້ເຄຣດິດ AR & ພິມ A4',
                        'Multi-UOM packs, 3-tier contractor pricing, quotes, partial deliveries, Credit AR & A4 forms'
                      ),
                    },
                  ].map((p) => {
                    const Icon = p.icon;
                    const active = businessProfile === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setBusinessProfile(p.id)}
                        className={`flex flex-col justify-start rounded-xl border p-4 text-left space-y-2 ${UI_INTERACTION.focusButton} ${
                          active
                            ? 'border-primary bg-primary-soft/55 ring-1 ring-primary/30'
                            : 'border-hairline bg-canvas hover:border-primary/60 hover:bg-surface-1/60'
                        }`}
                      >
                        <div className="flex w-full items-center justify-between">
                          <span
                            className={`inline-flex h-8 w-8 items-center justify-center rounded-lg ${
                              active ? 'bg-primary text-white' : 'bg-surface-2 text-ink-soft'
                            }`}
                          >
                            <Icon className="h-4 w-4" aria-hidden="true" />
                          </span>
                          {active && (
                            <CheckCircle2 className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
                          )}
                        </div>
                        <div>
                          <div className="font-google-display text-sm font-semibold text-ink">
                            {p.title}
                          </div>
                          <div className="mt-0.5 text-xs text-ink-muted leading-relaxed">
                            {p.sub}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </fieldset>

              {/* Essential Store Name & Quick Payment Field */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className={countryCode === 'LA' ? 'sm:col-span-2' : ''}>
                  <label
                    htmlFor={`${uid}-store-name`}
                    className="block text-xs font-semibold text-ink mb-1.5"
                  >
                    {pick('ชื่อร้านของคุณ', 'ຊື່ຮ້ານຂອງທ່ານ', 'Store name')}{' '}
                    <span className="text-danger" aria-hidden="true">
                      *
                    </span>
                  </label>
                  <input
                    id={`${uid}-store-name`}
                    name="storeName"
                    type="text"
                    required
                    enterKeyHint="next"
                    value={storeName}
                    onChange={(e) => {
                      setStoreName(e.target.value);
                      if (errorMsg) setErrorMsg(null);
                    }}
                    placeholder={
                      businessProfile === 'CONSTRUCTION'
                        ? pick(
                            'เช่น ร้านเจริญวัสดุก่อสร้าง',
                            'ເຊັ່ນ ຮ້ານຈະເລີນວັດສະດຸກໍ່ສ້າງ',
                            'e.g. Charoen Building Materials'
                          )
                        : businessProfile === 'RETAIL'
                          ? pick(
                              'เช่น ร้านโชคดีมินิมาร์ท',
                              'ເຊັ່ນ ຮ້ານໂຊກດີມິນິມາດ',
                              'e.g. Lucky Minimart'
                            )
                          : businessProfile === 'HYBRID'
                            ? pick(
                                'เช่น ร้านบ้านสวน คาเฟ่ & มาร์ท',
                                'ເຊັ່ນ ຮ້ານບ້ານສວນ ຄາເຟ່ & ມາດ',
                                'e.g. Garden Café & Mart'
                              )
                            : pick('เช่น คาเฟ่บ้านสวน', 'ເຊັ່ນ ຄາເຟ່ບ້ານສວນ', 'e.g. Garden Café')
                    }
                    className={inputClass}
                  />
                  <p className="mt-1 text-[11px] text-ink-muted">
                    {pick(
                      'จะแสดงบนหัวใบเสร็จให้ลูกค้าเห็น',
                      'ຈະສະແດງເທິງຫົວໃບບິນໃຫ້ລູກຄ້າເຫັນ',
                      'Printed at the top of customer receipts'
                    )}
                  </p>
                </div>

                {countryCode === 'TH' && (
                  <div>
                    <label
                      htmlFor={`${uid}-promptpay`}
                      className="block text-xs font-semibold text-ink mb-1.5"
                    >
                      {pick('เบอร์มือถือ / เลขพร้อมเพย์รับเงิน', 'ເບີໂທ / ເລກ PromptPay ຮັບເງິນ', 'PromptPay ID')}
                    </label>
                    <input
                      id={`${uid}-promptpay`}
                      name="promptPayId"
                      type="text"
                      inputMode="numeric"
                      enterKeyHint="next"
                      value={promptPayId}
                      onChange={(e) => {
                        setPromptPayId(e.target.value);
                        if (errorMsg) setErrorMsg(null);
                      }}
                      placeholder="0812345678"
                      className={`${inputClass} tabular-nums-google`}
                    />
                    <p className="mt-1 text-[11px] text-ink-muted">
                      {pick(
                        'ใช้สร้าง QR รับเงินโอนตรงยอดอัตโนมัติ',
                        'ໃຊ້ສ້າງ QR ຮັບເງິນໂອນອັດຕະໂນມັດ',
                        'Generates exact-amount QR codes at checkout'
                      )}
                    </p>
                  </div>
                )}

                {countryCode === 'LA' && (
                  <div className="sm:col-span-2">
                    <label
                      htmlFor={`${uid}-store-addr`}
                      className="block text-xs font-semibold text-ink mb-1.5"
                    >
                      {pick(
                        'ที่อยู่ร้านบนใบเสร็จ (ใส่ทีหลังได้)',
                        'ທີ່ຢູ່ຮ້ານເທິງໃບບິນ (ໃສ່ພາຍຫຼັງໄດ້)',
                        'Store address on receipt (optional)'
                      )}
                    </label>
                    <input
                      id={`${uid}-store-addr`}
                      name="storeAddress"
                      type="text"
                      autoComplete="street-address"
                      placeholder={pick(
                        'เช่น บ้านสีหอม เมืองจันทะบูลี นครหลวงเวียงจันทน์',
                        'ເຊັ່ນ ບ້ານສີຫອມ, ເມືອງຈັນທະບູລີ, ນະຄອນຫຼວງວຽງຈັນ',
                        'e.g. Chanthabouly, Vientiane'
                      )}
                      value={storeAddress}
                      onChange={(e) => setStoreAddress(e.target.value)}
                      className={inputClass}
                    />
                  </div>
                )}
              </div>

              {/* Clean DB vs Sample Data */}
              <fieldset className="space-y-2.5">
                <legend className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.04em] text-ink-muted">
                  <Sparkles className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                  <span>
                    {pick('ต้องการเริ่มร้านแบบไหน?', 'ຕ້ອງການເລີ່ມຮ້ານແບບໃດ?', 'How would you like to start?')}
                  </span>
                </legend>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label
                    className={`flex items-start gap-3 rounded-xl border p-4 cursor-pointer transition-colors duration-150 ${
                      !loadDemoSampleCatalog
                        ? 'border-primary bg-primary-soft/50'
                        : 'border-hairline bg-canvas hover:border-primary/60'
                    }`}
                  >
                    <input
                      type="radio"
                      name="seedMode"
                      checked={!loadDemoSampleCatalog}
                      onChange={() => setLoadDemoSampleCatalog(false)}
                      className="mt-1 h-4 w-4 accent-primary"
                    />
                    <div>
                      <div className="text-sm font-semibold text-ink">
                        {pick('เริ่มร้านใหม่แบบว่างเปล่า (แนะนำ)', 'ເລີ່ມຮ້ານໃໝ່ແບບວ່າງເປົ່າ (ແນະນຳ)', 'Start fresh & clean (Recommended)')}
                      </div>
                      <div className="mt-0.5 text-xs text-ink-muted">
                        {pick(
                          'ไม่มีสินค้าตัวอย่างปะปน พร้อมเพิ่มสินค้าจริงของร้านทันที',
                          'ບໍ່ມີສິນຄ້າຕົວຢ່າງປົນ ພ້ອມເພີ່ມສິນຄ້າຈິງຂອງຮ້ານທັນທີ',
                          'Empty catalog ready for your real products'
                        )}
                      </div>
                    </div>
                  </label>

                  <label
                    className={`flex items-start gap-3 rounded-xl border p-4 cursor-pointer transition-colors duration-150 ${
                      loadDemoSampleCatalog
                        ? 'border-primary bg-primary-soft/50'
                        : 'border-hairline bg-canvas hover:border-primary/60'
                    }`}
                  >
                    <input
                      type="radio"
                      name="seedMode"
                      checked={loadDemoSampleCatalog}
                      onChange={() => setLoadDemoSampleCatalog(true)}
                      className="mt-1 h-4 w-4 accent-primary"
                    />
                    <div>
                      <div className="text-sm font-semibold text-ink">
                        {pick('ใส่สินค้าตัวอย่างให้ลองกดเล่นก่อน', 'ໃສ່ສິນຄ້າຕົວຢ່າງໃຫ້ລອງກົດຫຼິ້ນກ່ອນ', 'Include sample items to try out')}
                      </div>
                      <div className="mt-0.5 text-xs text-ink-muted">
                        {businessProfile === 'CONSTRUCTION'
                          ? pick(
                              'มีปูนซีเมนต์ 50 กก., เหล็กข้ออ้อย DB12, ท่อ PVC และตะปูชั่งกิโลพร้อมสเปกลานวัสดุให้ทดลองขาย',
                              'ມີປູນຊີເມັນ 50 ກກ., ເຫຼັກຂໍ້ອ້ອຍ DB12, ທໍ່ PVC ແລະ ຕະປູຊັ່ງກິໂລພ້ອມສະເປັກລານວັດສະດຸ',
                              'Adds sample 50kg cement, DB12 rebar, PVC pipes & weighted nails with yard specs'
                            )
                          : businessProfile === 'RETAIL'
                            ? countryCode === 'LA'
                              ? pick(
                                  'มีน้ำดื่ม เบียร์ลาว และสินค้าชั่งกิโลให้ทดลองยิงบาร์โค้ด',
                                  'ມີນ້ຳດື່ມ, ເບຍລາວ ແລະ ສິນຄ້າຊັ່ງກິໂລໃຫ້ທົດລອງຍິງບາໂຄດ',
                                  'Adds sample drinking water, Beerlao & weighted retail items'
                                )
                              : pick(
                                  'มีน้ำดื่มคริสตัล 600 มล. และสินค้าชั่งกิโลให้ทดลองยิงบาร์โค้ด',
                                  'ມີນ້ຳດື່ມ 600 ມລ. ແລະ ສິນຄ້າຊັ່ງກິໂລໃຫ້ທົດລອງຍິງບາໂຄດ',
                                  'Adds sample bottled water & weighted retail items'
                                )
                            : businessProfile === 'HOSPITALITY'
                              ? countryCode === 'LA'
                                ? pick(
                                    'มีกาแฟลาว 35,000 ₭, ชานมไข่มุก และวัตถุดิบผูกสูตร BOM ให้ทดลองขาย',
                                    'ມີກາເຟລາວ 35,000 ₭, ຊານົມໄຂ່ມຸກ ແລະ ວັດຖຸດິບຜູກສູດ BOM ໃຫ້ທົດລອງຂາຍ',
                                    'Adds sample Lao coffee, boba tea & BOM recipe ingredients'
                                  )
                                : pick(
                                    'มีชานมไข่มุก ชาเขียว และวัตถุดิบผูกสูตร BOM ให้ทดลองขายและส่งครัว',
                                    'ມີຊານົມໄຂ່ມຸກ, ຊາຂຽວ ແລະ ວັດຖຸດິບຜູກສູດ BOM ໃຫ້ທົດລອງຂາຍ',
                                    'Adds sample boba tea, iced green tea & BOM recipe ingredients'
                                  )
                              : countryCode === 'LA'
                                ? pick(
                                    'มีกาแฟลาว 35,000 ₭, เบียร์ลาว และสินค้าชั่งกิโลให้ทดลอง',
                                    'ມີກາເຟລາວ 35,000 ₭, ເບຍລາວ ແລະ ສິນຄ້າຊັ່ງກິໂລໃຫ້ທົດລອງ',
                                    'Adds sample Lao coffee, Beerlao & weighted items'
                                  )
                                : pick(
                                    'มีชานมไข่มุก น้ำดื่ม และหมูสามชั้นชั่งกิโลให้ทดลองขาย',
                                    'ມີຊານົມໄຂ່ມຸກ, ນ້ຳດື່ມ ແລະ ຊີ້ນໝູຊັ່ງກິໂລໃຫ້ທົດລອງຂາຍ',
                                    'Adds sample tea, bottled water & weighted items'
                                  )}
                      </div>
                    </div>
                  </label>
                </div>
              </fieldset>

              {/* Progressive Disclosure: Optional Tax, Receipt & QR Settings */}
              <details className="rube-disclosure rounded-xl border border-hairline bg-surface-1/70">
                <summary className="flex items-center justify-between gap-3 px-4 py-3.5 text-xs font-semibold text-ink-soft hover:text-ink rounded-xl">
                  <span>
                    {pick(
                      'ตั้งค่าเพิ่มเติม: ภาษี เลขผู้เสียภาษี และ QR ธนาคาร (ใส่ทีหลังได้)',
                      'ຕັ້ງຄ່າເພີ່ມເຕີມ: ອາກອນ, ເລກຜູ້ເສຍອາກອນ ແລະ QR ທະນາຄານ (ໃສ່ພາຍຫຼັງໄດ້)',
                      'Optional details: Tax ID, VAT & Bank QR (can set up later)'
                    )}
                  </span>
                  <ChevronDown
                    className="rube-disclosure-chevron h-4 w-4 shrink-0 text-ink-muted"
                    aria-hidden="true"
                  />
                </summary>

                <div className="border-t border-hairline/70 px-4 py-4 grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                  <div>
                    <label htmlFor={`${uid}-tax-id`} className="block text-xs font-medium text-ink-muted mb-1">
                      {countryCode === 'LA'
                        ? pick('เลขประจำตัวผู้เสียภาษี (ถ้ามี)', 'ເລກປະຈຳຕົວຜູ້ເສຍອາກອນ TIN (ຖ້າມີ)', 'Tax ID / TIN (optional)')
                        : pick('เลขประจำตัวผู้เสียภาษี 13 หลัก (ถ้ามี)', 'ເລກປະຈຳຕົວຜູ້ເສຍອາກອນ 13 ຫຼັກ (ຖ້າມີ)', 'Thai Tax ID (optional)')}
                    </label>
                    <input
                      id={`${uid}-tax-id`}
                      name="taxId"
                      type="text"
                      value={taxId}
                      onChange={(e) => setTaxId(e.target.value)}
                      className={`${inputClass} tabular-nums-google`}
                    />
                  </div>

                  <div>
                    <label htmlFor={`${uid}-rd-reg`} className="block text-xs font-medium text-ink-muted mb-1">
                      {pick('รหัสเครื่องเก็บเงิน (ถ้ามี)', 'ລະຫັດເຄື່ອງເກັບເງິນ (ຖ້າມີ)', 'Register ID (optional)')}
                    </label>
                    <input
                      id={`${uid}-rd-reg`}
                      name="rdPosRegNo"
                      type="text"
                      value={rdPosRegNo}
                      onChange={(e) => setRdPosRegNo(e.target.value)}
                      className={`${inputClass} tabular-nums-google`}
                    />
                  </div>

                  {countryCode === 'TH' ? (
                    <div>
                      <label htmlFor={`${uid}-branch-code`} className="block text-xs font-medium text-ink-muted mb-1">
                        {pick('รหัสสาขา (00000 = สำนักงานใหญ่)', 'ລະຫັດສາຂາ (00000 = ສຳນັກງານໃຫຍ່)', 'Branch Code (00000 = HQ)')}
                      </label>
                      <input
                        id={`${uid}-branch-code`}
                        name="branchCode"
                        type="text"
                        value={branchCode}
                        onChange={(e) => setBranchCode(e.target.value)}
                        className={`${inputClass} tabular-nums-google`}
                      />
                    </div>
                  ) : (
                    <>
                      <div>
                        <label htmlFor={`${uid}-lao-vat`} className="block text-xs font-medium text-ink-muted mb-1">
                          {pick('ภาษีมูลค่าเพิ่ม (VAT)', 'ອາກອນມູນຄ່າເພີ່ມ (ອມພ / VAT)', 'VAT rate')}
                        </label>
                        <select
                          id={`${uid}-lao-vat`}
                          name="laoVat"
                          value={defaultTaxMode === 'NONE' ? 'NONE' : `${vatRateBps}:${defaultTaxMode}`}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (val === 'NONE') {
                              setDefaultTaxMode('NONE');
                              setVatRateBps(0);
                            } else {
                              const [bpsStr, modeStr] = val.split(':');
                              setVatRateBps(Number(bpsStr) || 1000);
                              setDefaultTaxMode((modeStr as TaxMode) || 'INCLUSIVE');
                            }
                          }}
                          className={selectClass}
                        >
                          <option value="1000:INCLUSIVE">
                            {pick('รวมภาษี 10% ในราคาขายแล้ว', 'ລວມອາກອນ 10% ໃນລາຄາຂາຍແລ້ວ', '10% VAT included in price')}
                          </option>
                          <option value="1000:EXCLUSIVE">
                            {pick('บวกภาษี 10% เพิ่มท้ายบิล', 'ບວກອາກອນ 10% ເພີ່ມທ້າຍບິນ', '+10% VAT added at checkout')}
                          </option>
                          <option value="NONE">
                            {pick('ไม่คิดภาษี (ร้านค้าขนาดเล็ก)', 'ບໍ່ຄິດອາກອນ (ຮ້ານຂະໜາດນ້ອຍ)', 'No VAT (Small shop)')}
                          </option>
                        </select>
                      </div>

                      <div>
                        <label htmlFor={`${uid}-lao-rounding`} className="block text-xs font-medium text-ink-muted mb-1">
                          {pick('การปัดเศษเงินสด', 'ການປັດເສດເງິນສົດ', 'Cash rounding')}
                        </label>
                        <select
                          id={`${uid}-lao-rounding`}
                          name="cashRounding"
                          value={cashRoundingStepMajor}
                          onChange={(e) =>
                            setCashRoundingStepMajor(Number(e.target.value) as CashRoundingStepMajor)
                          }
                          className={selectClass}
                        >
                          <option value={0}>{pick('ไม่ปัดเศษ (คิดตามจริง)', 'ບໍ່ປັດເສດ (ຄິດຕາມຈິງ)', 'No rounding')}</option>
                          <option value={500}>
                            {pick('ปัดเศษลงทุก 500 ₭ (แนะนำ)', 'ປັດເສດລົງທຸກ 500 ₭ (ແນະນຳ)', 'Round down to 500 ₭ (Recommended)')}
                          </option>
                          <option value={1000}>
                            {pick('ปัดเศษลงทุก 1,000 ₭', 'ປັດເສດລົງທຸກ 1,000 ₭', 'Round down to 1,000 ₭')}
                          </option>
                        </select>
                      </div>

                      {/* Optional LAOQR / BCEL OnePay */}
                      <div className="sm:col-span-2 rounded-xl border border-hairline bg-canvas p-4 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                            <QrCode className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
                            <span>
                              {pick(
                                'รับโอนผ่าน QR ธนาคาร (LAOQR / BCEL OnePay)',
                                'ຮັບໂອນຜ່ານ QR ທະນາຄານ (LAOQR / BCEL OnePay)',
                                'Bank QR Payments (LAOQR / BCEL OnePay)'
                              )}
                            </span>
                          </div>
                          <button
                            type="button"
                            disabled={validatingLaoQr}
                            onClick={() => void handleValidateOrSampleLaoQr(true)}
                            className={`h-8 rounded-full border border-hairline bg-surface-1 px-3 text-xs font-medium text-primary hover:border-primary ${UI_INTERACTION.focusButton}`}
                          >
                            {pick('ลองสร้าง QR ตัวอย่าง', 'ລອງສ້າງ QR ຕົວຢ່າງ', 'Try sample QR')}
                          </button>
                        </div>
                        <div className="flex flex-col sm:flex-row gap-2">
                          <input
                            id={`${uid}-laoqr-tpl`}
                            type="text"
                            autoCorrect="off"
                            autoCapitalize="none"
                            spellCheck={false}
                            placeholder={pick(
                              'วางข้อความจากป้าย QR ร้าน (หรือข้ามไปตั้งทีหลังได้)',
                              'ວາງຂໍ້ຄວາມຈາກປ້າຍ QR ຮ້ານ (ຫຼື ຂ້າມໄປຕັ້ງພາຍຫຼັງໄດ້)',
                              'Paste your store QR text (or set up later)'
                            )}
                            value={laoQrStaticTemplate}
                            onChange={(e) => setLaoQrStaticTemplate(e.target.value)}
                            className={`h-10 flex-1 rounded-xl border border-hairline px-3 text-xs text-ink font-mono-num placeholder:text-ink-muted ${UI_INTERACTION.focusControl}`}
                          />
                          <button
                            type="button"
                            disabled={validatingLaoQr || !laoQrStaticTemplate.trim()}
                            onClick={() => void handleValidateOrSampleLaoQr(false)}
                            className={`h-10 rounded-full border border-primary bg-primary-soft px-4 text-xs font-medium text-primary-dark hover:bg-primary hover:text-white disabled:opacity-45 ${UI_INTERACTION.focusButton}`}
                          >
                            {pick('ตรวจสอบ QR', 'ກວດສອບ QR', 'Verify QR')}
                          </button>
                        </div>
                        {laoQrPreviewUrl && (
                          <div className="flex items-center gap-4 rounded-xl border border-hairline bg-surface-1 p-3">
                            <img
                              src={laoQrPreviewUrl}
                              alt="LAOQR Preview"
                              className="h-18 w-18 rounded-lg border border-hairline bg-white p-1 shrink-0"
                            />
                            <div className="text-xs space-y-1">
                              <div className="font-semibold text-success">
                                {pick(
                                  'QR ถูกต้อง พร้อมสร้างยอดโอนอัตโนมัติ',
                                  'QR ຖືກຕ້ອງ ພ້ອມສ້າງຍອດໂອນອັດຕະໂນມັດ',
                                  'Valid QR — ready to generate exact payment amounts'
                                )}
                              </div>
                              <div className="text-ink-muted tabular-nums-google">{laoQrPreviewMeta}</div>
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Optional Multi-Currency Cash */}
                      <div className="sm:col-span-2 rounded-xl border border-hairline bg-canvas p-4 space-y-3">
                        <label className="flex items-center gap-2.5 text-xs font-semibold text-ink cursor-pointer">
                          <input
                            type="checkbox"
                            checked={fxEnabled}
                            onChange={(e) => setFxEnabled(e.target.checked)}
                            className="h-4 w-4 accent-primary"
                          />
                          <span>
                            {pick(
                              'รับเงินสดบาทไทย (THB) หรือดอลลาร์ (USD) และทอนเป็นกีบ (LAK)',
                              'ຮັບເງິນສົດບາດໄທ (THB) ຫຼື ໂດລາ (USD) ແລະ ທອນເປັນກີບ (LAK)',
                              'Accept Thai Baht (THB) / US Dollar (USD) cash and give change in LAK'
                            )}
                          </span>
                        </label>
                        {fxEnabled && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                            <div>
                              <label htmlFor={`${uid}-wiz-fx-thb`} className="block text-ink-muted mb-1">
                                {pick('1 บาท (THB) = กี่กีบ (LAK)', '1 ບາດ (THB) = ຈັກກີບ (LAK)', '1 THB = LAK')}
                              </label>
                              <input
                                id={`${uid}-wiz-fx-thb`}
                                type="text"
                                inputMode="numeric"
                                value={fxThbRateInput}
                                onChange={(e) => setFxThbRateInput(e.target.value.replace(/\D/g, '').slice(0, 7))}
                                className={`${inputClass} h-10 tabular-nums-google`}
                              />
                            </div>
                            <div>
                              <label htmlFor={`${uid}-wiz-fx-usd`} className="block text-ink-muted mb-1">
                                {pick('1 ดอลลาร์ (USD) = กี่กีบ (LAK)', '1 ໂດລາ (USD) = ຈັກກີບ (LAK)', '1 USD = LAK')}
                              </label>
                              <input
                                id={`${uid}-wiz-fx-usd`}
                                type="text"
                                inputMode="numeric"
                                value={fxUsdRateInput}
                                onChange={(e) => setFxUsdRateInput(e.target.value.replace(/\D/g, '').slice(0, 8))}
                                className={`${inputClass} h-10 tabular-nums-google`}
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </div>
              </details>

              <div className="flex justify-end pt-2">
                <button
                  type="submit"
                  disabled={validatingStep1}
                  enterKeyHint="next"
                  className={`inline-flex h-12 items-center gap-2 rounded-full bg-primary px-7 font-google-display text-sm font-semibold text-white shadow-sm hover:bg-primary-hover disabled:opacity-60 ${UI_INTERACTION.focusButtonPrimary}`}
                >
                  <span>{pick('ถัดไป: ตั้งรหัสผ่าน', 'ຕໍ່ໄປ: ຕັ້ງລະຫັດຜ່ານ', 'Continue to Owner PIN')}</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </form>
          )}

          {/* ==================== STEP 2: OWNER PIN ==================== */}
          {step === 2 && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleStep2Next();
              }}
              className="space-y-6"
            >
              <div>
                <h1
                  id={`${uid}-wizard-title`}
                  ref={stepHeadingRef}
                  tabIndex={-1}
                  className="font-google-display text-2xl sm:text-[28px] font-semibold tracking-[-0.02em] text-ink focus:outline-none"
                >
                  {pick('ตั้งรหัสผ่านเจ้าของร้าน', 'ຕັ້ງລະຫັດຜ່ານເຈົ້າຂອງຮ້ານ', 'Create your owner PIN')}
                </h1>
                <p className="mt-1.5 text-sm text-ink-muted">
                  {pick(
                    'ใช้รหัส PIN นี้สำหรับเข้าจัดการตั้งค่าร้าน ดูรายงานยอดขาย และอนุมัติการยกเลิกบิล',
                    'ໃຊ້ລະຫັດ PIN ນີ້ສຳລັບຈັດການຕັ້ງຄ່າຮ້ານ, ເບິ່ງລາຍງານຍອດຂາຍ ແລະ ອະນຸມັດການຍົກເລີກບິນ',
                    'Use this PIN to manage settings, view profit reports, and approve voided bills.'
                  )}
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor={`${uid}-owner-display`} className="block text-xs font-semibold text-ink mb-1.5">
                    {pick('ชื่อเจ้าของร้าน', 'ຊື່ເຈົ້າຂອງຮ້ານ', 'Owner name')}
                  </label>
                  <input
                    id={`${uid}-owner-display`}
                    name="ownerDisplayName"
                    type="text"
                    autoComplete="name"
                    value={ownerDisplayName}
                    onChange={(e) => setOwnerDisplayName(e.target.value)}
                    className={inputClass}
                  />
                </div>
                <div>
                  <label htmlFor={`${uid}-owner-user`} className="block text-xs font-semibold text-ink mb-1.5">
                    {pick('ชื่อบัญชีผู้ใช้', 'ຊື່ບັນຊີຜູ້ໃຊ້', 'Username')}
                  </label>
                  <input
                    id={`${uid}-owner-user`}
                    name="ownerUsername"
                    type="text"
                    autoComplete="username"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={ownerUsername}
                    onChange={(e) => setOwnerUsername(e.target.value)}
                    className={inputClass}
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label htmlFor={`${uid}-owner-pin`} className="text-xs font-semibold text-ink">
                      {pick('ตั้งรหัส PIN (ตัวเลข 4–8 หลัก)', 'ຕັ້ງລະຫັດ PIN (ຕົວເລກ 4–8 ຫຼັກ)', 'Owner PIN (4–8 digits)')}{' '}
                      <span className="text-danger" aria-hidden="true">
                        *
                      </span>
                    </label>
                    <button
                      type="button"
                      aria-pressed={showPin}
                      onClick={() => setShowPin((v) => !v)}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"
                    >
                      {showPin ? (
                        <>
                          <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{pick('ซ่อน', 'ເຊື່ອງ', 'Hide')}</span>
                        </>
                      ) : (
                        <>
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{pick('แสดง', 'ສະແດງ', 'Show')}</span>
                        </>
                      )}
                    </button>
                  </div>
                  <input
                    id={`${uid}-owner-pin`}
                    name="ownerPin"
                    type={showPin ? 'text' : 'password'}
                    autoComplete="new-password"
                    inputMode="numeric"
                    maxLength={8}
                    required
                    placeholder={pick('เช่น 258099', 'ເຊັ່ນ 258099', 'e.g. 258099')}
                    value={ownerPin}
                    onChange={(e) => {
                      setOwnerPin(sanitizePinInput(e.target.value));
                      if (errorMsg) setErrorMsg(null);
                    }}
                    className={`${inputClass} tabular-nums-google tracking-widest`}
                  />
                </div>

                <div>
                  <label htmlFor={`${uid}-owner-pin-confirm`} className="block text-xs font-semibold text-ink mb-1.5">
                    {pick('ยืนยันรหัส PIN อีกครั้ง', 'ຢືນຢັນລະຫັດ PIN ອີກຄັ້ງ', 'Confirm PIN')}{' '}
                    <span className="text-danger" aria-hidden="true">
                      *
                    </span>
                  </label>
                  <input
                    id={`${uid}-owner-pin-confirm`}
                    name="ownerPinConfirm"
                    type={showPin ? 'text' : 'password'}
                    autoComplete="new-password"
                    inputMode="numeric"
                    maxLength={8}
                    required
                    placeholder={pick('พิมพ์รหัส PIN ซ้ำอีกครั้ง', 'ພິມລະຫັດ PIN ຊ້ຳອີກຄັ້ງ', 'Re-enter PIN')}
                    value={ownerPinConfirm}
                    onChange={(e) => {
                      setOwnerPinConfirm(sanitizePinInput(e.target.value));
                      if (errorMsg) setErrorMsg(null);
                    }}
                    className={`${inputClass} tabular-nums-google tracking-widest`}
                  />
                </div>
              </div>

              {/* Friendly Recovery Password Box */}
              <div className="rounded-xl border border-hairline bg-surface-1/75 p-4 space-y-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                  <KeyRound className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
                  <label htmlFor={`${uid}-recovery-phrase`}>
                    {pick(
                      'รหัสลับสำหรับกู้คืนข้อมูลร้าน (อย่างน้อย 12 ตัวอักษร)',
                      'ລະຫັດລັບສຳລັບກູ້ຄືນຂໍ້ມູນຮ້ານ (ຢ່າງໜ້ອຍ 12 ຕົວອັກສອນ)',
                      'Store backup password (at least 12 characters)'
                    )}
                  </label>
                </div>
                <input
                  id={`${uid}-recovery-phrase`}
                  name="recoveryPassphrase"
                  type="text"
                  autoCorrect="off"
                  spellCheck={false}
                  aria-describedby={`${uid}-recovery-help`}
                  value={recoveryPassphrase}
                  onChange={(e) => {
                    setRecoveryPassphrase(e.target.value);
                    if (errorMsg) setErrorMsg(null);
                  }}
                  className={inputClass}
                />
                <p id={`${uid}-recovery-help`} className="text-xs text-ink-muted leading-relaxed">
                  {pick(
                    'ใช้สำหรับกู้คืนข้อมูลร้านเมื่อย้ายไปคอมพิวเตอร์เครื่องใหม่หรือเครื่องเดิมชำรุด (สามารถใช้รหัสที่ระบบตั้งให้หรือเปลี่ยนเองได้)',
                    'ໃຊ້ສຳລັບກູ້ຄືນຂໍ້ມູນຮ້ານເມື່ອຍ້າຍໄປຄອມພິວເຕີເຄື່ອງໃໝ່ ຫຼື ເຄື່ອງເດີມເສຍ (ໃຊ້ຄ່າທີ່ລະບົບຕັ້ງໃຫ້ ຫຼື ປ່ຽນເອງໄດ້)',
                    'Used to restore your store data on a new computer if this PC is ever replaced.'
                  )}
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setStep(1);
                  }}
                  className={`inline-flex h-12 items-center gap-2 rounded-full border border-hairline bg-canvas px-6 font-google-display text-sm font-medium text-ink-soft hover:border-ink hover:text-ink ${UI_INTERACTION.focusButton}`}
                >
                  <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                  <span>{pick('ย้อนกลับ', 'ກັບຄືນ', 'Back')}</span>
                </button>
                <button
                  type="submit"
                  enterKeyHint="next"
                  className={`inline-flex h-12 items-center gap-2 rounded-full bg-primary px-7 font-google-display text-sm font-semibold text-white shadow-sm hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                >
                  <span>{pick('ถัดไป: เครื่องพิมพ์ใบเสร็จ', 'ຕໍ່ໄປ: ເຄື່ອງພິມໃບບິນ', 'Continue to Printer')}</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </form>
          )}

          {/* ==================== STEP 3: PRINTER & STARTING CASH ==================== */}
          {step === 3 && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleCompleteSetup();
              }}
              className="space-y-6"
            >
              <div>
                <h1
                  id={`${uid}-wizard-title`}
                  ref={stepHeadingRef}
                  tabIndex={-1}
                  className="font-google-display text-2xl sm:text-[28px] font-semibold tracking-[-0.02em] text-ink focus:outline-none"
                >
                  {pick(
                    'เครื่องพิมพ์ใบเสร็จ & เงินทอนเริ่มต้น',
                    'ເຄື່ອງພິມໃບບິນ & ເງິນທອນເລີ່ມຕົ້ນ',
                    'Receipt printer & starting cash'
                  )}
                </h1>
                <p className="mt-1.5 text-sm text-ink-muted">
                  {pick(
                    'หากยังไม่มีเครื่องพิมพ์สามารถเลือกดูบนหน้าจอก่อน และมาเชื่อมต่อเพิ่มทีหลังได้',
                    'ຫາກຍັງບໍ່ມີເຄື່ອງພິມສາມາດເລືອກເບິ່ງເທິງໜ້າຈໍກ່ອນ ແລະ ມາເຊື່ອມຕໍ່ເພີ່ມພາຍຫຼັງໄດ້',
                    'No printer yet? You can preview receipts on screen and connect a printer anytime.'
                  )}
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {[
                  {
                    id: 'WINDOWS_RAW_USB' as const,
                    icon: Usb,
                    title: pick('เครื่องพิมพ์เสียบสาย USB', 'ເຄື່ອງພິມສຽບສາຍ USB', 'USB Receipt Printer'),
                    sub: pick(
                      'ต่อสาย USB เข้าเครื่องคอมพิวเตอร์ (เปิดลิ้นชักเก็บเงินอัตโนมัติ)',
                      'ຕໍ່ສາຍ USB ເຂົ້າຄອມພິວເຕີ (ເປີດລິ້ນຊັກເກັບເງິນອັດຕະໂນມັດ)',
                      'Connected via USB cable (auto-opens cash drawer)'
                    ),
                  },
                  {
                    id: 'LAN_TCP_9100' as const,
                    icon: Network,
                    title: pick('เครื่องพิมพ์ต่อสายแลน / Wi-Fi', 'ເຄື່ອງພິມຕໍ່ສາຍແລນ / Wi-Fi', 'Network Printer (LAN / Wi-Fi)'),
                    sub: pick(
                      'เชื่อมต่อผ่านเครือข่ายในร้านด้วยหมายเลขเครื่อง (IP)',
                      'ເຊື່ອມຕໍ່ຜ່ານເຄືອຂ່າຍໃນຮ້ານດ້ວຍໝາຍເລກ IP',
                      'Connect over your shop network via IP address'
                    ),
                  },
                  {
                    id: 'BROWSER_PRINT_DIALOG' as const,
                    icon: Printer,
                    title: pick('เครื่องพิมพ์ทั่วไปของ Windows', 'ເຄື່ອງພິມທົ່ວໄປຂອງ Windows', 'Standard Windows Printer'),
                    sub: pick(
                      'สั่งพิมพ์ผ่านหน้าต่างเลือกเครื่องพิมพ์ของ Windows',
                      'ສັ່ງພິມຜ່ານໜ້າຕ່າງເລືອກເຄື່ອງພິມຂອງ Windows',
                      'Print using the standard Windows print dialog'
                    ),
                  },
                  {
                    id: 'SIMULATED_MEMORY' as const,
                    icon: Monitor,
                    title: pick('ยังไม่มีเครื่องพิมพ์ (ดูบนหน้าจอ)', 'ຍັງບໍ່ມີເຄື່ອງພິມ (ເບິ່ງເທິງໜ້າຈໍ)', 'No Printer Yet (On-Screen)'),
                    sub: pick(
                      'แสดงใบเสร็จตัวอย่างบนหน้าจอ เริ่มขายได้ทันที',
                      'ສະແດງໃບບິນຕົວຢ່າງເທິງໜ້າຈໍ ເລີ່ມຂາຍໄດ້ທັນທີ',
                      'Preview receipts on screen and start selling right away'
                    ),
                  },
                ].map((m) => {
                  const Icon = m.icon;
                  const active = printerMode === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setPrinterMode(m.id)}
                      className={`rounded-xl border p-4 text-left flex items-start gap-3 ${UI_INTERACTION.focusButton} ${
                        active
                          ? 'border-primary bg-primary-soft/55 ring-1 ring-primary/30'
                          : 'border-hairline bg-canvas hover:border-primary/60 hover:bg-surface-1/60'
                      }`}
                    >
                      <span
                        className={`mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                          active ? 'bg-primary text-white' : 'bg-surface-2 text-ink-soft'
                        }`}
                      >
                        <Icon className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <div className="min-w-0">
                        <div className="font-google-display text-sm font-semibold text-ink">
                          {m.title}
                        </div>
                        <div className="mt-0.5 text-xs text-ink-muted leading-relaxed">
                          {m.sub}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              {printerMode === 'WINDOWS_RAW_USB' && (
                <div>
                  <label htmlFor={`${uid}-wiz-winprn`} className="block text-xs font-semibold text-ink mb-1.5">
                    {pick('เลือกชื่อเครื่องพิมพ์ใบเสร็จ', 'ເລືອກຊື່ເຄື່ອງພິມໃບບິນ', 'Select receipt printer')}
                  </label>
                  {discoveredPrinters.length > 0 ? (
                    <select
                      id={`${uid}-wiz-winprn`}
                      value={windowsPrinterName}
                      onChange={(e) => setWindowsPrinterName(e.target.value)}
                      className={selectClass}
                    >
                      {discoveredPrinters.map((p) => (
                        <option key={p.name} value={p.name}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      id={`${uid}-wiz-winprn`}
                      type="text"
                      placeholder={pick(
                        'เช่น XP-80C หรือ EPSON TM-T82 (เว้นว่างไว้ก่อนได้)',
                        'ເຊັ່ນ XP-80C ຫຼື EPSON TM-T82 (ປະວ່າງໄວ້ກ່ອນໄດ້)',
                        'e.g. XP-80C or EPSON TM-T82 (optional)'
                      )}
                      value={windowsPrinterName}
                      onChange={(e) => setWindowsPrinterName(e.target.value)}
                      className={inputClass}
                    />
                  )}
                </div>
              )}

              {printerMode === 'LAN_TCP_9100' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label htmlFor={`${uid}-wiz-tcphost`} className="block text-xs font-semibold text-ink mb-1.5">
                      {pick('หมายเลข IP ของเครื่องพิมพ์', 'ໝາຍເລກ IP ຂອງເຄື່ອງພິມ', 'Printer IP address')}
                    </label>
                    <input
                      id={`${uid}-wiz-tcphost`}
                      type="text"
                      value={tcpHost}
                      onChange={(e) => setTcpHost(e.target.value)}
                      className={`${inputClass} tabular-nums-google`}
                    />
                  </div>
                  <div>
                    <label htmlFor={`${uid}-wiz-tcpport`} className="block text-xs font-semibold text-ink mb-1.5">
                      {pick('พอร์ต (ค่าเริ่มต้น 9100)', 'ພອດ (ຄ່າເລີ່ມຕົ້ນ 9100)', 'Port (default 9100)')}
                    </label>
                    <input
                      id={`${uid}-wiz-tcpport`}
                      type="text"
                      inputMode="numeric"
                      value={tcpPort}
                      onChange={(e) => setTcpPort(e.target.value)}
                      className={`${inputClass} tabular-nums-google`}
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor={`${uid}-wiz-width`} className="block text-xs font-semibold text-ink mb-1.5">
                    {pick('ขนาดกระดาษใบเสร็จ', 'ຂະໜາດກະດາດໃບບິນ', 'Receipt paper width')}
                  </label>
                  <select
                    id={`${uid}-wiz-width`}
                    value={paperWidthMm}
                    onChange={(e) => setPaperWidthMm(Number(e.target.value) === 58 ? 58 : 80)}
                    className={selectClass}
                  >
                    <option value={80}>
                      {pick('กว้าง 80 มม. (ขนาดมาตรฐานทั่วไป)', 'ກວ້າງ 80 ມມ. (ຂະໜາດມາດຕະຖານທົ່ວໄປ)', '80 mm (Standard counter size)')}
                    </option>
                    <option value={58}>
                      {pick('กว้าง 58 มม. (ขนาดเล็ก / พกพา)', 'ກວ້າງ 58 ມມ. (ຂະໜາດນ້ອຍ / ພົກພາ)', '58 mm (Compact / portable)')}
                    </option>
                  </select>
                </div>

                <div>
                  <label htmlFor={`${uid}-wiz-open-cash`} className="block text-xs font-semibold text-ink mb-1.5">
                    {countryCode === 'LA'
                      ? pick('เงินทอนเริ่มต้นในลิ้นชัก (กีบ ₭)', 'ເງິນທອນເລີ່ມຕົ້ນໃນລິ້ນຊັກ (ກີບ ₭)', 'Starting cash in drawer (LAK ₭)')
                      : pick('เงินทอนเริ่มต้นในลิ้นชัก (บาท ฿)', 'ເງິນທອນເລີ່ມຕົ້ນໃນລິ້ນຊັກ (ບາດ ฿)', 'Starting cash in drawer (THB ฿)')}
                  </label>
                  <input
                    id={`${uid}-wiz-open-cash`}
                    type="text"
                    inputMode="decimal"
                    value={openingCashBaht}
                    onChange={(e) => setOpeningCashBaht(e.target.value)}
                    className={`${inputClass} tabular-nums-google`}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setStep(2);
                  }}
                  className={`inline-flex h-12 items-center gap-2 rounded-full border border-hairline bg-canvas px-6 font-google-display text-sm font-medium text-ink-soft hover:border-ink hover:text-ink ${UI_INTERACTION.focusButton}`}
                >
                  <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                  <span>{pick('ย้อนกลับ', 'ກັບຄືນ', 'Back')}</span>
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  enterKeyHint="done"
                  className={`inline-flex h-12 items-center gap-2 rounded-full bg-primary px-8 font-google-display text-sm font-semibold text-white shadow-sm hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                >
                  <span>
                    {submitting
                      ? pick('กำลังเตรียมร้านของคุณ...', 'ກຳລັງກຽມຮ້ານຂອງທ່ານ...', 'Preparing your store...')
                      : pick('บันทึกและเปิดใช้งานร้าน', 'ບັນທຶກ ແລະ ເປີດໃຊ້ງານຮ້ານ', 'Finish & open store')}
                  </span>
                  {!submitting && <ArrowRight className="h-4 w-4" aria-hidden="true" />}
                </button>
              </div>
            </form>
          )}

          {/* ==================== STEP 4: ALL SET ==================== */}
          {step === 4 && completedData && (
            <div className="space-y-6 text-center py-2">
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-success-soft text-success">
                <CheckCircle2 className="h-9 w-9" aria-hidden="true" />
              </div>

              <div className="space-y-1.5">
                <h1
                  id={`${uid}-wizard-title`}
                  ref={stepHeadingRef}
                  tabIndex={-1}
                  className="font-google-display text-2xl sm:text-[28px] font-semibold tracking-[-0.02em] text-ink focus:outline-none"
                >
                  {pick(
                    'ตั้งค่าร้านของคุณเรียบร้อยแล้ว!',
                    'ຕັ້ງຄ່າຮ້ານຂອງທ່ານສຳເລັດແລ້ວ!',
                    'Your store is ready!'
                  )}
                </h1>
                <p className="text-sm text-ink-muted max-w-md mx-auto">
                  {pick(
                    'แนะนำให้ดาวน์โหลดไฟล์กู้คืนร้านค้าเก็บไว้ในแฟลชไดรฟ์ เผื่อกรณีย้ายเครื่องหรือคอมพิวเตอร์เสียในอนาคต',
                    'ແນະນຳໃຫ້ດາວໂຫຼດໄຟລ໌ກູ້ຄືນຮ້ານຄ້າເກັບໄວ້ໃນແຟລຊໄດຣຟ໌ ເພື່ອກໍລະນີຍ້າຍເຄື່ອງ ຫຼື ຄອມພິວເຕີເສຍໃນອະນາຄົດ',
                    'Save a copy of your store recovery file to a USB drive so you can always restore your data if this PC is replaced.'
                  )}
                </p>
              </div>

              <div className="rounded-2xl border border-hairline bg-surface-1/80 p-5 text-left flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-0.5 min-w-0">
                  <div className="text-sm font-semibold text-ink">
                    {pick('ไฟล์กู้คืนข้อมูลร้านค้า', 'ໄຟລ໌ກູ້ຄືນຂໍ້ມູນຮ້ານຄ້າ', 'Store recovery file')}
                  </div>
                  <div className="text-xs text-ink-muted truncate font-mono-num">
                    {completedData.recoveryKitFilename}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={triggerDownloadRecoveryKit}
                  className={`inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-full border px-5 font-google-display text-xs font-semibold ${UI_INTERACTION.focusButton} ${
                    downloadedKit
                      ? 'border-success/40 bg-success-soft text-success'
                      : 'border-primary bg-canvas text-primary hover:bg-primary-soft/50'
                  }`}
                >
                  {downloadedKit ? (
                    <>
                      <Check className="h-4 w-4" aria-hidden="true" />
                      <span>{pick('ดาวน์โหลดเก็บไว้แล้ว', 'ດາວໂຫຼດເກັບໄວ້ແລ້ວ', 'Saved')}</span>
                    </>
                  ) : (
                    <>
                      <Download className="h-4 w-4" aria-hidden="true" />
                      <span>{pick('ดาวน์โหลดไฟล์กู้คืน', 'ດາວໂຫຼດໄຟລ໌ກູ້ຄືນ', 'Download backup key')}</span>
                    </>
                  )}
                </button>
              </div>

              <div className="flex items-center justify-center gap-2 text-xs text-ink-muted">
                <ShieldCheck className="h-4 w-4 text-success shrink-0" aria-hidden="true" />
                <span>
                  {pick(
                    'ข้อมูลร้านค้าและรหัสผ่านของคุณถูกบันทึกและเข้ารหัสอย่างปลอดภัยเรียบร้อยแล้ว',
                    'ຂໍ້ມູນຮ້ານຄ້າ ແລະ ລະຫັດຜ່ານຂອງທ່ານຖືກບັນທຶກ ແລະ ເຂົ້າລະຫັດຢ່າງປອດໄພຮຽບຮ້ອຍແລ້ວ',
                    'Your store profile and owner PIN have been encrypted and saved securely.'
                  )}
                </span>
              </div>

              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => void onCompleted(completedData.ownerUser)}
                  className={`inline-flex h-12 items-center gap-2 rounded-full bg-primary px-9 font-google-display text-sm font-semibold text-white shadow-sm hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                >
                  <span>
                    {pick('เข้าสู่หน้าขายเลย', 'ເຂົ້າສູ່ໜ້າຂາຍເລີຍ', 'Start selling now')}
                  </span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
};
