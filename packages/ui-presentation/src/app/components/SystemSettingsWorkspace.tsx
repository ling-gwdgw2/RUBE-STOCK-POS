import React, { useEffect, useId, useMemo, useState } from 'react';
import {
  Barcode,
  Building2,
  CheckCircle2,
  Cpu,
  Globe,
  HardDrive,
  Info,
  KeyRound,
  Lock,
  Network,
  Printer,
  QrCode,
  RefreshCw,
  RotateCcw,
  Search,
  Shield,
  ShieldCheck,
  Sliders,
  UserPlus,
  Wifi,
  X,
} from 'lucide-react';
import QRCode from 'qrcode';
import {
  DEFAULT_LA_FISCAL_CONFIG,
  DEFAULT_TH_FISCAL_CONFIG,
  type CashRoundingStepMajor,
  type CountryCode,
  type LaoQrVerificationPolicy,
  type LocaleCode,
} from '../../../../shared-contracts/src/currency.ts';
import {
  BARCODE_LABEL_SIZE_PRESETS,
  normalizeBarcodeLabelConfig,
  type BarcodeLabelPrinterConfigDto,
  type BarcodeLabelSizePresetId,
  type BarcodeLabelTargetMode,
} from '../../../../shared-contracts/src/barcode-printing.ts';
import { posTransport } from '../api/pos-transport.ts';
import {
  getSettingsSearchHaystack,
  useI18n,
  type SettingsSearchSectionKey,
  type UiStringKey,
} from '../i18n/index.tsx';
import type {
  BootstrapPayload,
  BusinessProfile,
  DiscoveredStorageDriveDto,
  PrinterTransportMode,
  StaffUserDto,
  TaxMode,
  UsbBackupConfigStatusDto,
  UserRole,
} from '../types.ts';
import { sanitizePinInput } from '../utils/keyboard-digits.ts';
import { getProfileMeta } from '../utils/profile-domain.ts';
import { canManageCriticalStoreSettings } from '../utils/rbac.ts';
import {
  AutoUpdateSettingsCard,
  CloudCompanionSettingsCard,
} from './CloudCompanionSettingsCard.tsx';
import { QrOrderingSettingsCard } from './QrOrderingSettingsCard.tsx';
import {
  GoogleSwitch,
  SettingsCard,
  SettingsRow,
  UI_INTERACTION,
} from './ui/UiPrimitives.tsx';

interface SystemSettingsWorkspaceProps {
  outletId?: string;
  bootstrap: BootstrapPayload;
  currentUser: StaffUserDto;
  hasActiveCartItems?: boolean | undefined;
  simulationModeEnabled: boolean;
  onToggleSimulationMode: (enabled: boolean) => void;
  onClearLocaleOverride?: (() => void) | undefined;
  onRefreshState: () => Promise<void>;
  onToast: (msg: string, tone?: 'success' | 'warn' | 'error') => void;
}

type SettingsCategoryId =
  | 'store_profile'
  | 'region_tax'
  | 'payments_qr'
  | 'printers'
  | 'qr_nfc'
  | 'staff_security'
  | 'network_backup'
  | 'system_advanced';

interface SettingsCategoryDef {
  id: SettingsCategoryId;
  group: 1 | 2 | 3;
  labelKey: UiStringKey;
  icon: React.ComponentType<{ className?: string }>;
}

const SETTINGS_CATEGORIES: ReadonlyArray<SettingsCategoryDef> = [
  { id: 'store_profile', group: 1, labelKey: 'set.cat.storeProfile', icon: Building2 },
  { id: 'region_tax', group: 1, labelKey: 'set.cat.regionTax', icon: Globe },
  { id: 'payments_qr', group: 1, labelKey: 'set.cat.paymentsFx', icon: QrCode },
  { id: 'printers', group: 2, labelKey: 'set.cat.printers', icon: Printer },
  { id: 'qr_nfc', group: 2, labelKey: 'set.cat.qrNfc', icon: Wifi },
  { id: 'staff_security', group: 3, labelKey: 'set.cat.staffSecurity', icon: Shield },
  { id: 'network_backup', group: 3, labelKey: 'set.cat.networkBackup', icon: HardDrive },
  { id: 'system_advanced', group: 3, labelKey: 'set.cat.systemAdvanced', icon: Sliders },
];

type SettingsSectionKey = SettingsSearchSectionKey;

interface SettingsSearchEntry {
  key: SettingsSectionKey;
  category: SettingsCategoryId;
}

const SETTINGS_SEARCH_INDEX: ReadonlyArray<SettingsSearchEntry> = [
  { key: 'business_profile', category: 'store_profile' },
  { key: 'store_identity', category: 'store_profile' },
  { key: 'country_language', category: 'region_tax' },
  { key: 'vat_cash_scale', category: 'region_tax' },
  { key: 'qr_payment', category: 'payments_qr' },
  { key: 'fx_rates', category: 'payments_qr' },
  { key: 'receipt_printer', category: 'printers' },
  { key: 'barcode_printer', category: 'printers' },
  { key: 'qr_ordering', category: 'qr_nfc' },
  { key: 'staff_rbac', category: 'staff_security' },
  { key: 'audit_logs', category: 'staff_security' },
  { key: 'usb_backup', category: 'network_backup' },
  { key: 'cloud_companion', category: 'network_backup' },
  { key: 'lan_cluster', category: 'network_backup' },
  { key: 'auto_update', category: 'system_advanced' },
  { key: 'wizard_recovery', category: 'system_advanced' },
  { key: 'hil_simulation', category: 'system_advanced' },
  { key: 'about_system', category: 'system_advanced' },
];

export const SystemSettingsWorkspace: React.FC<SystemSettingsWorkspaceProps> = ({
  outletId = 'OUTLET-HQ',
  bootstrap,
  currentUser,
  hasActiveCartItems = false,
  simulationModeEnabled,
  onToggleSimulationMode,
  onClearLocaleOverride,
  onRefreshState,
  onToast,
}) => {
  const { dateTime, fiscal, locale, t, pick } = useI18n();
  const uid = useId();
  const isOwner = canManageCriticalStoreSettings(currentUser.role);

  const [activeCategory, setActiveCategory] = useState<SettingsCategoryId>('store_profile');
  const [settingsSearch, setSettingsSearch] = useState('');

  // Store Identity, Country, Tax & Payment state (saved via `updateStoreSettings`)
  const [storeName, setStoreName] = useState(bootstrap.storeSettings.storeName);
  const [storeAddress, setStoreAddress] = useState(
    bootstrap.storeSettings.storeAddress ?? fiscal.storeAddress
  );
  const [taxId, setTaxId] = useState(bootstrap.storeSettings.taxId);
  const [branchCode, setBranchCode] = useState(bootstrap.storeSettings.branchCode);
  const [rdPosRegNo, setRdPosRegNo] = useState(bootstrap.storeSettings.rdPosRegNo);
  const [promptPayId, setPromptPayId] = useState(bootstrap.storeSettings.promptPayId);
  const [countryCode, setCountryCode] = useState<CountryCode>(fiscal.countryCode);
  const [uiLocale, setUiLocale] = useState<LocaleCode>(locale);
  const [receiptLocale, setReceiptLocale] = useState<LocaleCode>(fiscal.receiptLocale);
  const [vatRateBps, setVatRateBps] = useState<number>(fiscal.vatRateBps);
  const [defaultTaxMode, setDefaultTaxMode] = useState<TaxMode>(fiscal.defaultTaxMode);
  const [cashRoundingStepMajor, setCashRoundingStepMajor] = useState<CashRoundingStepMajor>(
    fiscal.cashRoundingStepMajor
  );
  const [scalePriceEmbeddedMultiplier, setScalePriceEmbeddedMultiplier] = useState<number>(
    fiscal.scalePriceEmbeddedMultiplier
  );
  const [laoQrStaticTemplate, setLaoQrStaticTemplate] = useState<string>(
    fiscal.laoQrStaticTemplate
  );
  const [laoQrVerificationPolicy, setLaoQrVerificationPolicy] = useState<LaoQrVerificationPolicy>(
    fiscal.laoQrVerificationPolicy
  );
  const [fxEnabled, setFxEnabled] = useState<boolean>(fiscal.fxRates.enabled);
  const [fxThbRateInput, setFxThbRateInput] = useState<string>(String(fiscal.fxRates.thbToLakRate));
  const [fxUsdRateInput, setFxUsdRateInput] = useState<string>(String(fiscal.fxRates.usdToLakRate));
  const [laoQrPreviewUrl, setLaoQrPreviewUrl] = useState<string | null>(null);
  const [laoQrPreviewInfo, setLaoQrPreviewInfo] = useState<string | null>(null);

  // Staff User Creation / Edit Form
  const [editingStaffId, setEditingStaffId] = useState<string | null>(null);
  const [newUsername, setNewUsername] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('CASHIER');
  const [newPin, setNewPin] = useState('');

  // Cluster Pairing
  const [pairingPinInfo, setPairingPinInfo] = useState<{
    pairingPin: string;
    mdnsRecords: string[];
  } | null>(null);

  // Security Audit Logs
  const [auditLogs, setAuditLogs] = useState<
    Awaited<ReturnType<typeof posTransport.listSecurityAuditLogs>>['auditLogs']
  >([]);
  const [busy, setBusy] = useState(false);

  // Physical Thermal Printer & RJ11 Config
  const [prnMode, setPrnMode] = useState<PrinterTransportMode>(bootstrap.printerConfig.mode);
  const [prnHost, setPrnHost] = useState(bootstrap.printerConfig.tcpHost);
  const [prnPort, setPrnPort] = useState(String(bootstrap.printerConfig.tcpPort));
  const [prnWinName, setPrnWinName] = useState(bootstrap.printerConfig.windowsPrinterName);
  const [prnWidthMm, setPrnWidthMm] = useState<80 | 58>(bootstrap.printerConfig.paperWidthMm);
  const [prnAutoDrawer, setPrnAutoDrawer] = useState(bootstrap.printerConfig.autoKickDrawerOnCash);
  const [winPrinters, setWinPrinters] = useState<
    Array<{ name: string; portName: string; isDefault: boolean }>
  >([]);

  // Product Barcode Label Printer Config
  const [lblCfg, setLblCfg] = useState<BarcodeLabelPrinterConfigDto>(() =>
    normalizeBarcodeLabelConfig(bootstrap.barcodeLabelConfig)
  );

  // Off-Disk External USB Drive Backup Config
  const [usbDrives, setUsbDrives] = useState<DiscoveredStorageDriveDto[]>([]);
  const [usbBackupCfg, setUsbBackupCfg] = useState<UsbBackupConfigStatusDto | null>(
    bootstrap.usbBackupConfig ?? null
  );
  const [usbDirInput, setUsbDirInput] = useState(
    bootstrap.usbBackupConfig?.customBackupDir ?? ''
  );
  const [mirrorLocalFallback, setMirrorLocalFallback] = useState<boolean>(
    bootstrap.usbBackupConfig?.mirrorToLocalFallback ?? true
  );
  const [scanningDrives, setScanningDrives] = useState(false);

  const resetFiscalFormFromBootstrap = () => {
    setStoreName(bootstrap.storeSettings.storeName);
    setStoreAddress(bootstrap.storeSettings.storeAddress ?? fiscal.storeAddress);
    setTaxId(bootstrap.storeSettings.taxId);
    setBranchCode(bootstrap.storeSettings.branchCode);
    setRdPosRegNo(bootstrap.storeSettings.rdPosRegNo);
    setPromptPayId(bootstrap.storeSettings.promptPayId);
    setCountryCode(fiscal.countryCode);
    setUiLocale(locale);
    setReceiptLocale(fiscal.receiptLocale);
    setVatRateBps(fiscal.vatRateBps);
    setDefaultTaxMode(fiscal.defaultTaxMode);
    setCashRoundingStepMajor(fiscal.cashRoundingStepMajor);
    setScalePriceEmbeddedMultiplier(fiscal.scalePriceEmbeddedMultiplier);
    setLaoQrStaticTemplate(fiscal.laoQrStaticTemplate);
    setLaoQrVerificationPolicy(fiscal.laoQrVerificationPolicy);
    setFxEnabled(fiscal.fxRates.enabled);
    setFxThbRateInput(String(fiscal.fxRates.thbToLakRate));
    setFxUsdRateInput(String(fiscal.fxRates.usdToLakRate));
  };

  useEffect(() => {
    setStoreName(bootstrap.storeSettings.storeName);
    setStoreAddress(bootstrap.storeSettings.storeAddress ?? fiscal.storeAddress);
    setTaxId(bootstrap.storeSettings.taxId);
    setBranchCode(bootstrap.storeSettings.branchCode);
    setRdPosRegNo(bootstrap.storeSettings.rdPosRegNo);
    setPromptPayId(bootstrap.storeSettings.promptPayId);
    setCountryCode(fiscal.countryCode);
    setUiLocale(locale);
    setReceiptLocale(fiscal.receiptLocale);
    setVatRateBps(fiscal.vatRateBps);
    setDefaultTaxMode(fiscal.defaultTaxMode);
    setCashRoundingStepMajor(fiscal.cashRoundingStepMajor);
    setScalePriceEmbeddedMultiplier(fiscal.scalePriceEmbeddedMultiplier);
    setLaoQrStaticTemplate(fiscal.laoQrStaticTemplate);
    setLaoQrVerificationPolicy(fiscal.laoQrVerificationPolicy);
    setFxEnabled(fiscal.fxRates.enabled);
    setFxThbRateInput(String(fiscal.fxRates.thbToLakRate));
    setFxUsdRateInput(String(fiscal.fxRates.usdToLakRate));
    setPrnMode(bootstrap.printerConfig.mode);
    setPrnHost(bootstrap.printerConfig.tcpHost);
    setPrnPort(String(bootstrap.printerConfig.tcpPort));
    setPrnWinName(bootstrap.printerConfig.windowsPrinterName);
    setPrnWidthMm(bootstrap.printerConfig.paperWidthMm);
    setPrnAutoDrawer(bootstrap.printerConfig.autoKickDrawerOnCash);
    setLblCfg(normalizeBarcodeLabelConfig(bootstrap.barcodeLabelConfig));
    if (bootstrap.usbBackupConfig) {
      setUsbBackupCfg(bootstrap.usbBackupConfig);
      setUsbDirInput(bootstrap.usbBackupConfig.customBackupDir);
      setMirrorLocalFallback(bootstrap.usbBackupConfig.mirrorToLocalFallback);
    }
  }, [
    bootstrap.barcodeLabelConfig,
    bootstrap.printerConfig,
    bootstrap.storeSettings,
    bootstrap.usbBackupConfig,
    fiscal,
    locale,
  ]);

  const isFiscalDirty = useMemo(() => {
    const baseAddress = bootstrap.storeSettings.storeAddress ?? fiscal.storeAddress;
    return (
      storeName !== bootstrap.storeSettings.storeName ||
      storeAddress !== baseAddress ||
      taxId !== bootstrap.storeSettings.taxId ||
      branchCode !== bootstrap.storeSettings.branchCode ||
      rdPosRegNo !== bootstrap.storeSettings.rdPosRegNo ||
      promptPayId !== bootstrap.storeSettings.promptPayId ||
      countryCode !== fiscal.countryCode ||
      uiLocale !== locale ||
      receiptLocale !== fiscal.receiptLocale ||
      vatRateBps !== fiscal.vatRateBps ||
      defaultTaxMode !== fiscal.defaultTaxMode ||
      cashRoundingStepMajor !== fiscal.cashRoundingStepMajor ||
      scalePriceEmbeddedMultiplier !== fiscal.scalePriceEmbeddedMultiplier ||
      laoQrStaticTemplate !== fiscal.laoQrStaticTemplate ||
      laoQrVerificationPolicy !== fiscal.laoQrVerificationPolicy ||
      fxEnabled !== fiscal.fxRates.enabled ||
      fxThbRateInput !== String(fiscal.fxRates.thbToLakRate) ||
      fxUsdRateInput !== String(fiscal.fxRates.usdToLakRate)
    );
  }, [
    bootstrap.storeSettings,
    branchCode,
    cashRoundingStepMajor,
    countryCode,
    defaultTaxMode,
    fiscal,
    fxEnabled,
    fxThbRateInput,
    fxUsdRateInput,
    laoQrStaticTemplate,
    laoQrVerificationPolicy,
    locale,
    promptPayId,
    rdPosRegNo,
    receiptLocale,
    scalePriceEmbeddedMultiplier,
    storeAddress,
    storeName,
    taxId,
    uiLocale,
    vatRateBps,
  ]);

  const handleScanUsbDrives = async () => {
    setScanningDrives(true);
    try {
      const res = await posTransport.listUsbBackupDrives();
      setUsbDrives(res.drives);
      setUsbBackupCfg(res.usbBackupConfig);
    } catch {
      // ignore on non-Windows or restricted environments
    } finally {
      setScanningDrives(false);
    }
  };

  useEffect(() => {
    void posTransport.listSecurityAuditLogs(40).then((r) => setAuditLogs(r.auditLogs)).catch(() => {});
    void posTransport
      .listWindowsPrinters()
      .then((r) => setWinPrinters(r.printers))
      .catch(() => {});
    void posTransport
      .listUsbBackupDrives()
      .then((r) => {
        setUsbDrives(r.drives);
        setUsbBackupCfg(r.usbBackupConfig);
      })
      .catch(() => {});
  }, [bootstrap.profile]);

  const handleSavePrinterHardware = async () => {
    setBusy(true);
    try {
      await posTransport.savePrinterConfig({
        mode: prnMode,
        tcpHost: prnHost,
        tcpPort: Number(prnPort || 9100),
        windowsPrinterName: prnWinName,
        paperWidthMm: prnWidthMm,
        autoKickDrawerOnCash: prnAutoDrawer,
      });
      await onRefreshState();
      onToast(
        pick(
          'บันทึกพอร์ตเครื่องพิมพ์ใบเสร็จและขนาดกระดาษสำเร็จ',
          'ບັນທຶກພອດເຄື່ອງພິມໃບບິນ ແລະ ຂະໜາດກະດາດສຳເລັດ',
          'Saved thermal receipt printer & paper settings'
        ),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveBarcodeLabelConfig = async () => {
    setBusy(true);
    try {
      await posTransport.saveBarcodeLabelConfig(lblCfg);
      await onRefreshState();
      onToast(
        pick(
          'บันทึกตั้งค่าเครื่องพิมพ์สติกเกอร์บาร์โค้ดสำเร็จ',
          'ບັນທຶກຕັ້ງຄ່າເຄື່ອງພິມສະຕິກເກີບາໂຄດສຳເລັດ',
          'Saved barcode label printer configuration'
        ),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleTestKickDrawer = async () => {
    setBusy(true);
    try {
      const res = await posTransport.kickCashDrawer();
      onToast(
        res.outcome.dispatchedToHardware
          ? pick(
              `ส่งสัญญาณเตะลิ้นชัก ESC p ออกพอร์ต ${res.outcome.transportMode} สำเร็จ`,
              `ສົ່ງສັນຍານເປີດລິ້ນຊັກ ESC p ອອກພອດ ${res.outcome.transportMode} ສຳເລັດ`,
              `Dispatched RJ11 cash drawer pulse via ${res.outcome.transportMode}`
            )
          : pick(
              `จำลองสัญญาณเตะลิ้นชัก ESC p (${res.outcome.transportMode}) สำเร็จ`,
              `ຈຳລອງສັນຍານເປີດລິ້ນຊັກ ESC p (${res.outcome.transportMode}) ສຳເລັດ`,
              `Simulated RJ11 cash drawer pulse (${res.outcome.transportMode})`
            ),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleLaunchSetupWizard = async () => {
    setBusy(true);
    try {
      await posTransport.setPreviewFirstRunWizard(true);
      await onRefreshState();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSwitchProfile = async (profile: BusinessProfile) => {
    setBusy(true);
    try {
      await posTransport.switchBusinessProfile(profile, currentUser.id);
      await onRefreshState();
      onToast(
        pick(
          `สลับโหมดธุรกิจเป็น ${profile} พร้อมลงนาม HMAC-SHA256 สำเร็จ`,
          `ສະຫຼັບໂໝດທຸລະກິດເປັນ ${profile} ພ້ອມລົງນາມ HMAC-SHA256 ສຳເລັດ`,
          `Switched business profile to ${profile} (HMAC signed)`
        ),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleCountryToggleInSettings = (nextCountry: CountryCode) => {
    setCountryCode(nextCountry);
    if (nextCountry === 'LA') {
      const nextLocale = uiLocale === 'en' ? 'en' : DEFAULT_LA_FISCAL_CONFIG.uiLocale;
      setUiLocale(nextLocale);
      setReceiptLocale(nextLocale === 'en' ? 'en' : DEFAULT_LA_FISCAL_CONFIG.receiptLocale);
      setVatRateBps(DEFAULT_LA_FISCAL_CONFIG.vatRateBps);
      setDefaultTaxMode('INCLUSIVE');
      setCashRoundingStepMajor(500);
      setScalePriceEmbeddedMultiplier(10_000);
    } else {
      const nextLocale = uiLocale === 'en' ? 'en' : DEFAULT_TH_FISCAL_CONFIG.uiLocale;
      setUiLocale(nextLocale);
      setReceiptLocale(nextLocale === 'en' ? 'en' : DEFAULT_TH_FISCAL_CONFIG.receiptLocale);
      setVatRateBps(DEFAULT_TH_FISCAL_CONFIG.vatRateBps);
      setDefaultTaxMode('INCLUSIVE');
      setCashRoundingStepMajor(0);
      setScalePriceEmbeddedMultiplier(1);
      setFxEnabled(false);
    }
  };

  const handleValidateOrSampleLaoQr = async (generateSample: boolean) => {
    setBusy(true);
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
        setLaoQrPreviewInfo(null);
        onToast(res.errorReason || 'LAOQR template is invalid', 'error');
        return;
      }
      setLaoQrStaticTemplate(res.normalizedTemplate);
      const url = await QRCode.toDataURL(res.previewPayload, {
        width: 168,
        margin: 1,
        color: { dark: '#202124', light: '#ffffff' },
      });
      setLaoQrPreviewUrl(url);
      setLaoQrPreviewInfo(
        `Tag ${res.merchantAccountTag} · ${res.merchantName || 'LAOQR'} · Dynamic 35,000 ₭ (CRC ${res.previewCrcHex})`
      );
      onToast(
        pick(
          'ตรวจสอบแม่แบบ LAOQR สำเร็จ — กด "บันทึก" เพื่อลงลายเซ็น HMAC-SHA256',
          'ກວດສອບແມ່ແບບ LAOQR ສຳເລັດ — ກົດ "ບັນທຶກ" ເພື່ອລົງລາຍເຊັນ HMAC-SHA256',
          'LAOQR template validated — click Save to HMAC-sign it'
        ),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveStoreSettings = async () => {
    setBusy(true);
    try {
      await posTransport.updateStoreSettings({
        outletId,
        storeName,
        storeAddress,
        taxId,
        branchCode,
        rdPosRegNo,
        promptPayId,
        countryCode,
        uiLocale,
        receiptLocale,
        vatRateBps: defaultTaxMode === 'NONE' ? 0 : vatRateBps,
        defaultTaxMode,
        cashRoundingStepMajor: countryCode === 'LA' ? cashRoundingStepMajor : 0,
        scalePriceEmbeddedMultiplier,
        laoQrStaticTemplate: countryCode === 'LA' ? laoQrStaticTemplate.trim() : '',
        laoQrVerificationPolicy,
        fxRates: {
          enabled: countryCode === 'LA' && fxEnabled,
          thbToLakRate: Math.max(1, Math.round(Number(fxThbRateInput.replace(/\D/g, '') || 640))),
          usdToLakRate: Math.max(1, Math.round(Number(fxUsdRateInput.replace(/\D/g, '') || 21500))),
        },
        updatedByUserId: currentUser.id,
      });
      onClearLocaleOverride?.();
      await onRefreshState();
      const logs = await posTransport.listSecurityAuditLogs(40);
      setAuditLogs(logs.auditLogs);
      onToast(
        pick(
          'บันทึกข้อมูลร้านค้า ประเทศ สกุลเงิน ภาษี VAT และ QR (HMAC Guarded) สำเร็จ',
          'ບັນທຶກຂໍ້ມູນຮ້ານ, ປະເທດ, ສະກຸນເງິນ, ອາກອນ ອມພ ແລະ QR (HMAC Guarded) ສຳເລັດ',
          'Store identity, country, VAT and QR settings saved & HMAC-signed'
        ),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateOrUpdateStaff = async () => {
    if (!newUsername.trim() || !newDisplayName.trim() || (!editingStaffId && newPin.length < 4)) {
      onToast(
        pick(
          'กรุณากรอก Username, ชื่อพนักงาน และรหัส PIN 4–8 หลัก',
          'ກະລຸນາປ້ອນ Username, ຊື່ພະນັກງານ ແລະ ລະຫັດ PIN 4–8 ຫຼັກ',
          'Please enter Username, Display Name, and 4–8 digit PIN'
        ),
        'warn'
      );
      return;
    }
    if (editingStaffId && newPin && !/^\d{4,8}$/.test(newPin)) {
      onToast(
        pick(
          'รหัส PIN ใหม่ต้องเป็นตัวเลข 4–8 หลัก (หรือเว้นว่างเพื่อใช้รหัสเดิม)',
          'ລະຫັດ PIN ໃໝ່ຕ້ອງເປັນຕົວເລກ 4–8 ຫຼັກ (ຫຼື ປະວ່າງເພື່ອໃຊ້ລະຫັດເດີມ)',
          'New PIN must be 4–8 digits (or leave blank to keep current PIN)'
        ),
        'warn'
      );
      return;
    }
    setBusy(true);
    try {
      await posTransport.upsertStaffUser({
        ...(editingStaffId ? { id: editingStaffId } : {}),
        username: newUsername,
        displayName: newDisplayName,
        role: newRole,
        ...(newPin.trim() ? { pin: newPin.trim() } : {}),
        actorUserId: currentUser.id,
      });
      setEditingStaffId(null);
      setNewUsername('');
      setNewDisplayName('');
      setNewPin('');
      await onRefreshState();
      const logs = await posTransport.listSecurityAuditLogs(40);
      setAuditLogs(logs.auditLogs);
      onToast(
        editingStaffId
          ? pick(
              'อัปเดตข้อมูลพนักงานและรหัส PIN สำเร็จ',
              'ອັບເດດຂໍ້ມູນພະນັກງານ ແລະ ລະຫັດ PIN ສຳເລັດ',
              'Updated staff account and PIN'
            )
          : pick(
              'เพิ่มบัญชีผู้ใช้งานพนักงานและเข้ารหัส PIN สำเร็จ',
              'ເພີ່ມບັນຊີພະນັກງານ ແລະ ເຂົ້າລະຫັດ PIN ສຳເລັດ',
              'Created staff account with encrypted PIN'
            ),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveUsbBackupConfig = async (overrideCustomDir?: string) => {
    const targetDir = overrideCustomDir !== undefined ? overrideCustomDir : usbDirInput;
    setBusy(true);
    try {
      const res = await posTransport.saveUsbBackupConfig({
        customBackupDir: targetDir,
        mirrorToLocalFallback: mirrorLocalFallback,
      });
      setUsbBackupCfg(res.usbBackupConfig);
      setUsbDirInput(res.usbBackupConfig.customBackupDir);
      await onRefreshState();
      onToast(
        res.usbBackupConfig.isExternalCustomDir
          ? pick(
              `บันทึกปลายทางสำรองข้อมูลลง "${res.usbBackupConfig.activeEffectiveDir}" สำเร็จ`,
              `ບັນທຶກປາຍທາງສຳຮອງຂໍ້ມູນລົງ "${res.usbBackupConfig.activeEffectiveDir}" ສຳເລັດ`,
              `Saved backup destination to "${res.usbBackupConfig.activeEffectiveDir}"`
            )
          : pick(
              'เปลี่ยนกลับใช้โฟลเดอร์สำรองข้อมูลในเครื่องเป็นค่าเริ่มต้นแล้ว',
              'ປ່ຽນກັບມາໃຊ້ໂຟນເດີສຳຮອງຂໍ້ມູນໃນເຄື່ອງເປັນຄ່າເລີ່ມຕົ້ນແລ້ວ',
              'Reset backup path to default local folder'
            ),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleRunUsbBackupNow = async () => {
    setBusy(true);
    try {
      const res = await posTransport.runUsbBackupNow();
      setUsbBackupCfg(res.usbBackupConfig);
      await onRefreshState();
      if (res.backupWarningThai) {
        onToast(res.backupWarningThai, 'warn');
      } else {
        onToast(
          pick(
            `สำรองฐานข้อมูลเข้ารหัสสำเร็จ (${res.usbBackup.retainedBackupsCount}/14 กะล่าสุด)`,
            `ສຳຮອງຖານຂໍ້ມູນເຂົ້າລະຫັດສຳເລັດ (${res.usbBackup.retainedBackupsCount}/14 ກະລ່າສຸດ)`,
            `Encrypted backup complete (${res.usbBackup.retainedBackupsCount}/14 shifts retained)`
          ),
          'success'
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleOpenPairingPin = async () => {
    setBusy(true);
    try {
      const res = await posTransport.openClusterPairingPin();
      setPairingPinInfo({
        pairingPin: res.pairingPin,
        mdnsRecords: res.mdnsAdvertisement.txtRecords,
      });
      await onRefreshState();
      onToast(
        pick(
          `เปิดหน้าต่างจับคู่เครื่องลูกข่าย mTLS PIN: ${res.pairingPin}`,
          `ເປີດໜ້າຕ່າງຈັບຄູ່ເຄື່ອງລູກຂ່າຍ mTLS PIN: ${res.pairingPin}`,
          `LAN Cluster pairing opened — mTLS PIN: ${res.pairingPin}`
        ),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  // Search filtering across all Google Settings cards
  const trimmedSearch = settingsSearch.trim().toLowerCase();
  const isSearching = trimmedSearch.length > 0;

  const visibleSectionKeys = useMemo<SettingsSectionKey[]>(() => {
    const ownerOnlyKeys: ReadonlySet<SettingsSectionKey> = new Set([
      'wizard_recovery',
      'hil_simulation',
    ]);
    const available = SETTINGS_SEARCH_INDEX.filter(
      (entry) => isOwner || !ownerOnlyKeys.has(entry.key)
    );
    if (!isSearching) {
      return available
        .filter((entry) => entry.category === activeCategory)
        .map((entry) => entry.key);
    }
    const tokens = trimmedSearch.split(/\s+/).filter(Boolean);
    return available
      .filter((entry) => {
        const catDef = SETTINGS_CATEGORIES.find((c) => c.id === entry.category);
        const catLabel = catDef ? t(catDef.labelKey).toLowerCase() : '';
        const haystack = `${getSettingsSearchHaystack(entry.key)} ${catLabel}`;
        return tokens.every((tok) => haystack.includes(tok));
      })
      .map((entry) => entry.key);
  }, [activeCategory, isOwner, isSearching, t, trimmedSearch]);

  const ownerLockBadge = !isOwner ? (
    <span className="inline-flex items-center gap-1 rounded-[48px] border border-hairline bg-surface-1 px-2.5 py-0.5 text-[11px] font-medium text-ink-muted">
      <Lock className="h-3 w-3" aria-hidden="true" /> OWNER
    </span>
  ) : undefined;

  const getCategoryBreadcrumb = (catId: SettingsCategoryId): string | undefined => {
    if (!isSearching) return undefined;
    const def = SETTINGS_CATEGORIES.find((c) => c.id === catId);
    return def ? t(def.labelKey) : undefined;
  };

  const renderSectionCard = (key: SettingsSectionKey): React.ReactNode => {
    switch (key) {
      case 'business_profile':
        return (
          <SettingsCard
            key={key}
            categoryBreadcrumb={getCategoryBreadcrumb('store_profile')}
            icon={<Sliders className="h-4 w-4" aria-hidden="true" />}
            title={pick(
              'โหมดรูปแบบธุรกิจอัจฉริยะ (Polymorphic Business Profile)',
              'ໂໝດຮູບແບບທຸລະກິດອັດສະລິຍະ (Polymorphic Business Profile)',
              'Business Profile Mode (HMAC Protected)'
            )}
            description={pick(
              'ปรับเปลี่ยนหน้าจอขายและเปิด-ปิดโมดูลอัตโนมัติบนฐานข้อมูล SQLite ชุดเดียวกันโดยข้อมูลไม่สูญหาย',
              'ປັບປ່ຽນໜ້າຈໍຂາຍ ແລະ ເປີດ-ປິດໂມດູນອັດຕະໂນມັດເທິງຖານຂໍ້ມູນ SQLite ຊຸດດຽວກັນໂດຍຂໍ້ມູນບໍ່ສູນຫາຍ',
              'Switch POS register layout and active modules seamlessly on the same SQLite database'
            )}
            headerBadge={ownerLockBadge}
          >
            <div className="p-5 grid grid-cols-1 md:grid-cols-3 gap-3">
              {[
                {
                  id: 'RETAIL' as const,
                  title: pick(
                    'RETAIL (ค้าปลีก / ซูเปอร์มาร์เก็ต)',
                    'RETAIL (ຂາຍຍ່ອຍ / ຊູເປີມາເກັດ)',
                    'RETAIL (Retail / Supermarket)'
                  ),
                  desc: pick(
                    'เน้นตารางยิงบาร์โค้ดความเร็วสูง + บาร์โค้ดตราชั่งสด Prefix 20–29 ซ่อนหน้าจอครัว KDS และสูตร BOM',
                    'ເນັ້ນຕາຕະລາງຍິງບາໂຄດຄວາມໄວສູງ + ບາໂຄດຊິງຊັ່ງສົດ Prefix 20–29 ຊ່ອນໜ້າຈໍຄົວ KDS ແລະ ສູດ BOM',
                    'High-speed barcode scan grid + Prefix 20–29 scale support; hides KDS & BOM modules'
                  ),
                },
                {
                  id: 'HOSPITALITY' as const,
                  title: pick(
                    'HOSPITALITY (คาเฟ่ / ร้านอาหาร)',
                    'HOSPITALITY (ຄາເຟ່ / ຮ້ານອາຫານ)',
                    'HOSPITALITY (Café / Restaurant)'
                  ),
                  desc: pick(
                    'เน้นปุ่มเมนูสัมผัส + เลือกความหวาน/ท็อปปิ้งตามบทบาท + ตัดสูตร Multi-Level BOM + ส่งออเดอร์เข้าจอครัว KDS',
                    'ເນັ້ນປຸ່ມເມນູສຳຜັດ + ເລືອກຄວາມຫວານ/ທັອບປິ້ງ + ຕັດສູດ Multi-Level BOM + ສົ່ງອໍເດີ້ເຂົ້າຈໍຄົວ KDS',
                    'Touch menu tiles + modifier roles + Multi-Level BOM deductions + Kitchen KDS sync'
                  ),
                },
                {
                  id: 'HYBRID' as const,
                  title: pick(
                    'HYBRID (ร้านค้าผสมครบวงจร)',
                    'HYBRID (ຮ້ານຄ້າປະສົມຄົບວົງຈອນ)',
                    'HYBRID (All-in-One Complete)'
                  ),
                  desc: pick(
                    'เปิดใช้งานครบทุกโมดูล สลับหน้าจอขายได้ทั้งโหมดตารางสแกนเร็วและปุ่มสัมผัสคาเฟ่ในคลิกเดียว',
                    'ເປີດໃຊ້ງານຄົບທຸກໂມດູນ ສະຫຼັບໜ້າຈໍຂາຍໄດ້ທັງໂໝດສະແກນໄວ ແລະ ປຸ່ມສຳຜັດຄາເຟ່ໃນຄລິກດຽວ',
                    'Enables every module — toggle between rapid retail scan and café touch mode in one click'
                  ),
                },
              ].map((prof) => {
                const active = bootstrap.profile === prof.id;
                return (
                  <button
                    key={prof.id}
                    type="button"
                    disabled={busy || !isOwner}
                    onClick={() => void handleSwitchProfile(prof.id)}
                    className={`rounded-[8px] border p-4 text-left disabled:opacity-60 ${UI_INTERACTION.focusButton} ${
                      active
                        ? 'border-primary bg-primary-soft/55'
                        : 'border-hairline bg-canvas hover:border-primary hover:bg-surface-1/60'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-google-display text-sm font-medium text-ink">
                        {prof.title}
                      </span>
                      {active && (
                        <CheckCircle2 className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
                      )}
                    </div>
                    <p className="text-xs text-ink-muted mt-1.5 leading-relaxed">{prof.desc}</p>
                  </button>
                );
              })}
            </div>
          </SettingsCard>
        );

      case 'store_identity':
        return (
          <SettingsCard
            key={key}
            categoryBreadcrumb={getCategoryBreadcrumb('store_profile')}
            icon={<Building2 className="h-4 w-4" aria-hidden="true" />}
            title={pick(
              'ข้อมูลร้านค้าและใบเสร็จ (Store Identity)',
              'ຂໍ້ມູນຮ້ານຄ້າ ແລະ ຫົວໃບບິນ (Store Identity)',
              'Store Identity & Receipt Header'
            )}
            description={pick(
              'ชื่อร้าน ที่อยู่ และเลขทะเบียนภาษีที่พิมพ์บนหัวใบเสร็จและรายงานภาษี (ลงนาม HMAC-SHA256)',
              'ຊື່ຮ້ານ, ທີ່ຢູ່ ແລະ ເລກທະບຽນອາກອນທີ່ພິມເທິງຫົວໃບບິນ ແລະ ລາຍງານອາກອນ (ລົງນາມ HMAC-SHA256)',
              'Store name, address, and fiscal registration printed on receipts and tax reports (HMAC-SHA256)'
            )}
            headerBadge={ownerLockBadge}
            footer={
              <button
                type="button"
                disabled={busy || !isOwner}
                onClick={() => void handleSaveStoreSettings()}
                className={`h-[42px] rounded-[48px] bg-primary px-6 font-google-display text-xs font-medium tracking-[0.25px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
              >
                {t('set.saveFiscal')}
              </button>
            }
          >
            <SettingsRow
              labelFor={`${uid}-store-name`}
              label={pick('ชื่อร้านค้าบนหัวใบเสร็จ', 'ຊື່ຮ້ານຄ້າເທິງຫົວໃບບິນ', 'Store Name (Receipt Header)')}
              control={
                <input
                  id={`${uid}-store-name`}
                  type="text"
                  disabled={!isOwner}
                  value={storeName}
                  onChange={(e) => setStoreName(e.target.value)}
                  className={`h-10 w-full sm:w-[300px] rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink disabled:bg-surface-1 disabled:text-ink-muted ${UI_INTERACTION.focusControl}`}
                />
              }
            />
            <SettingsRow
              labelFor={`${uid}-store-address`}
              label={pick(
                'ที่อยู่ร้านค้า (พิมพ์บนใบเสร็จ)',
                'ທີ່ຢູ່ຮ້ານຄ້າ (ພິມເທິງໃບບິນ)',
                'Store Address (Printed on Receipt)'
              )}
              control={
                <input
                  id={`${uid}-store-address`}
                  type="text"
                  disabled={!isOwner}
                  placeholder={
                    countryCode === 'LA'
                      ? pick('ບ້ານ / ເມືອງ / ແຂວງ', 'ບ້ານ / ເມືອງ / ແຂວງ', 'Village / District / Province')
                      : pick('ที่อยู่ร้าน (ไม่บังคับ)', 'ທີ່ຢູ່ຮ້ານ (ບໍ່ບັງຄັບ)', 'Store Address (Optional)')
                  }
                  value={storeAddress}
                  onChange={(e) => setStoreAddress(e.target.value)}
                  className={`h-10 w-full sm:w-[300px] rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink placeholder:text-ink-muted disabled:bg-surface-1 disabled:text-ink-muted ${UI_INTERACTION.focusControl}`}
                />
              }
            />
            <SettingsRow
              labelFor={`${uid}-tax-id`}
              label={
                countryCode === 'LA'
                  ? pick('เลขผู้เสียภาษี สปป.ลาว (TIN 12 หลัก)', 'ເລກປະຈຳຕົວຜູ້ເສຍອາກອນ (TIN)', 'Lao TIN')
                  : pick('เลขประจำตัวผู้เสียภาษี 13 หลัก', 'ເລກປະຈຳຕົວຜູ້ເສຍອາກອນ 13 ຫຼັກ', 'Thai Tax ID (13 digits)')
              }
              control={
                <input
                  id={`${uid}-tax-id`}
                  type="text"
                  disabled={!isOwner}
                  value={taxId}
                  onChange={(e) => setTaxId(e.target.value)}
                  className={`h-10 w-full sm:w-[260px] rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink tabular-nums-google disabled:bg-surface-1 disabled:text-ink-muted ${UI_INTERACTION.focusControl}`}
                />
              }
            />
            <SettingsRow
              labelFor={`${uid}-rd-reg`}
              label={
                countryCode === 'LA'
                  ? pick('เลขทะเบียนเครื่อง POS / TaxRIS', 'ເລກທະບຽນເຄື່ອງ POS / TaxRIS', 'POS / TaxRIS Reg No.')
                  : pick('เลขทะเบียนเครื่องเก็บเงินกรมสรรพากร', 'ເລກທະບຽນເຄື່ອງ POS', 'POS Terminal Reg No.')
              }
              control={
                <input
                  id={`${uid}-rd-reg`}
                  type="text"
                  disabled={!isOwner}
                  value={rdPosRegNo}
                  onChange={(e) => setRdPosRegNo(e.target.value)}
                  className={`h-10 w-full sm:w-[260px] rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink tabular-nums-google disabled:bg-surface-1 disabled:text-ink-muted ${UI_INTERACTION.focusControl}`}
                />
              }
            />
            {countryCode === 'TH' && (
              <SettingsRow
                labelFor={`${uid}-branch-code`}
                label={pick(
                  'รหัสสาขา (00000 = สำนักงานใหญ่)',
                  'ລະຫັດສາຂາ (00000 = ສຳນັກງານໃຫຍ່)',
                  'Branch Code (00000 = HQ)'
                )}
                control={
                  <input
                    id={`${uid}-branch-code`}
                    type="text"
                    disabled={!isOwner}
                    value={branchCode}
                    onChange={(e) => setBranchCode(e.target.value)}
                    className={`h-10 w-full sm:w-[200px] rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink tabular-nums-google disabled:bg-surface-1 disabled:text-ink-muted ${UI_INTERACTION.focusControl}`}
                  />
                }
              />
            )}
          </SettingsCard>
        );

      case 'country_language':
        return (
          <SettingsCard
            key={key}
            categoryBreadcrumb={getCategoryBreadcrumb('region_tax')}
            icon={<Globe className="h-4 w-4" aria-hidden="true" />}
            title={pick(
              'ประเทศ สกุลเงิน และภาษา',
              'ປະເທດ, ສະກຸນເງິນ ແລະ ພາສາ',
              'Country, Currency & Languages'
            )}
            description={pick(
              'กำหนดมาตรฐานประเทศ สกุลเงินหลัก และภาษาที่แสดงบนหน้าจอ POS กับใบเสร็จความร้อน 203-DPI',
              'ກຳນົດມາດຕະຖານປະເທດ, ສະກຸນເງິນຫຼັກ ແລະ ພາສາທີ່ສະແດງເທິງໜ້າຈໍ POS ກັບໃບບິນຄວາມຮ້ອນ 203-DPI',
              'Configure store country, primary currency, POS UI language, and 203-DPI thermal receipt language'
            )}
            headerBadge={ownerLockBadge}
          >
            <SettingsRow
              label={pick(
                'ประเทศและระบบสกุลเงินหลักของร้าน',
                'ປະເທດ ແລະ ສະກຸນເງິນຫຼັກຂອງຮ້ານ',
                'Store Country & Primary Currency'
              )}
              description={pick(
                'สลับมาตรฐานภาษี VAT, สกุลเงิน และรูปแบบใบเสร็จอัตโนมัติ',
                'ສະຫຼັບມາດຕະຖານອາກອນ ອມພ, ສະກຸນເງິນ ແລະ ຮູບແບບໃບບິນອັດຕະໂນມັດ',
                'Automatically adjusts VAT rules, currency formatting, and receipt templates'
              )}
              vertical
              control={
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {(['TH', 'LA'] as const).map((code) => (
                    <button
                      key={code}
                      type="button"
                      disabled={!isOwner}
                      onClick={() => handleCountryToggleInSettings(code)}
                      className={`h-11 rounded-[8px] border px-4 text-left font-google-display text-xs font-medium flex items-center justify-between gap-2 disabled:opacity-60 ${UI_INTERACTION.focusButton} ${
                        countryCode === code
                          ? 'border-primary bg-primary-soft text-primary-dark'
                          : 'border-hairline bg-canvas text-ink-soft hover:border-primary'
                      }`}
                    >
                      <span>
                        {code === 'TH'
                          ? pick(
                              'TH · ประเทศไทย (THB ฿)',
                              'TH · ປະເທດໄທ (THB ฿)',
                              'TH · Thailand (THB ฿)'
                            )
                          : pick(
                              'LA · ສປປ.ລາວ (LAK ₭)',
                              'LA · ສປປ.ລາວ (LAK ₭)',
                              'LA · Lao PDR (LAK ₭)'
                            )}
                      </span>
                      {countryCode === code && (
                        <CheckCircle2 className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
                      )}
                    </button>
                  ))}
                </div>
              }
            />
            <SettingsRow
              labelFor={`${uid}-ui-locale`}
              label={pick('ภาษาหน้าจอ POS (UI Language)', 'ພາສາໜ້າຈໍ POS (UI Language)', 'POS UI Language')}
              control={
                <select
                  id={`${uid}-ui-locale`}
                  disabled={!isOwner}
                  value={uiLocale}
                  onChange={(e) => setUiLocale(e.target.value as LocaleCode)}
                  className={`h-10 w-full sm:w-[240px] rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink ${UI_INTERACTION.focusSelect}`}
                >
                  <option value="lo">ພາສາລາວ (Lao)</option>
                  <option value="th">ภาษาไทย (Thai)</option>
                  <option value="en">English</option>
                </select>
              }
            />
            <SettingsRow
              labelFor={`${uid}-receipt-locale`}
              label={pick(
                'ภาษาบนใบเสร็จความร้อน 203-DPI',
                'ພາສາເທິງໃບບິນຄວາມຮ້ອນ 203-DPI',
                'Thermal Receipt Language'
              )}
              control={
                <select
                  id={`${uid}-receipt-locale`}
                  disabled={!isOwner}
                  value={receiptLocale}
                  onChange={(e) => setReceiptLocale(e.target.value as LocaleCode)}
                  className={`h-10 w-full sm:w-[240px] rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink ${UI_INTERACTION.focusSelect}`}
                >
                  <option value="lo">ພາສາລາວ (Lao · ອມພ)</option>
                  <option value="th">ภาษาไทย (Thai)</option>
                  <option value="en">English</option>
                </select>
              }
            />
          </SettingsCard>
        );

      case 'vat_cash_scale':
        return (
          <SettingsCard
            key={key}
            categoryBreadcrumb={getCategoryBreadcrumb('region_tax')}
            title={pick(
              'ภาษี VAT, การปัดเศษเงินสด และตราชั่ง',
              'ອາກອນ ອມພ (VAT), ການປັດເສດເງິນສົດ ແລະ ຊິງຊັ່ງ',
              'VAT, Cash Rounding & Scale Barcode'
            )}
            headerBadge={ownerLockBadge}
            footer={
              <button
                type="button"
                disabled={busy || !isOwner}
                onClick={() => void handleSaveStoreSettings()}
                className={`h-[42px] rounded-[48px] bg-primary px-6 font-google-display text-xs font-medium tracking-[0.25px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
              >
                {t('set.saveFiscal')}
              </button>
            }
          >
            <SettingsRow
              labelFor={`${uid}-vat-preset`}
              label={pick(
                'อัตราภาษี VAT & รูปแบบเริ่มต้น',
                'ອັດຕາອາກອນ ອມພ (VAT) & ຮູບແບບເລີ່ມຕົ້ນ',
                'VAT Rate & Default Mode'
              )}
              control={
                <select
                  id={`${uid}-vat-preset`}
                  disabled={!isOwner}
                  value={defaultTaxMode === 'NONE' ? 'NONE' : `${vatRateBps}:${defaultTaxMode}`}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === 'NONE') {
                      setDefaultTaxMode('NONE');
                      setVatRateBps(0);
                    } else {
                      const [bpsStr, modeStr] = v.split(':');
                      setVatRateBps(Number(bpsStr) || (countryCode === 'LA' ? 1000 : 700));
                      setDefaultTaxMode((modeStr as TaxMode) || 'INCLUSIVE');
                    }
                  }}
                  className={`h-10 w-full sm:w-[280px] rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink disabled:bg-surface-1 ${UI_INTERACTION.focusSelect}`}
                >
                  <option value="1000:INCLUSIVE">
                    VAT 10% Inclusive ({pick('มาตรฐาน สปป.ลาว', 'ມາດຕະຖານ ສປປ.ລາວ', 'Laos Standard')})
                  </option>
                  <option value="1000:EXCLUSIVE">VAT 10% Exclusive (+10%)</option>
                  <option value="700:INCLUSIVE">
                    VAT 7% Inclusive ({pick('มาตรฐานไทย', 'ມາດຕະຖານໄທ', 'Thailand Standard')})
                  </option>
                  <option value="700:EXCLUSIVE">VAT 7% Exclusive (+7%)</option>
                  <option value="NONE">
                    0% {pick('ยกเว้น VAT (ร้านเล็ก)', 'ຍົກເວັ້ນ ອມພ (ຮ້ານຂະໜາດນ້ອຍ)', 'VAT Exempt')}
                  </option>
                </select>
              }
            />
            {countryCode === 'LA' && (
              <>
                <SettingsRow
                  labelFor={`${uid}-cash-rounding`}
                  label={t('set.cashRoundingLabel')}
                  control={
                    <select
                      id={`${uid}-cash-rounding`}
                      disabled={!isOwner}
                      value={cashRoundingStepMajor}
                      onChange={(e) =>
                        setCashRoundingStepMajor(Number(e.target.value) as CashRoundingStepMajor)
                      }
                      className={`h-10 w-full sm:w-[280px] rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink disabled:bg-surface-1 ${UI_INTERACTION.focusSelect}`}
                    >
                      <option value={0}>{t('set.cashRounding.0')}</option>
                      <option value={500}>{t('set.cashRounding.500')}</option>
                      <option value={1000}>{t('set.cashRounding.1000')}</option>
                    </select>
                  }
                />
                <SettingsRow
                  labelFor={`${uid}-scale-mult`}
                  label={t('set.scaleMultLabel')}
                  control={
                    <select
                      id={`${uid}-scale-mult`}
                      disabled={!isOwner}
                      value={scalePriceEmbeddedMultiplier}
                      onChange={(e) => setScalePriceEmbeddedMultiplier(Number(e.target.value))}
                      className={`h-10 w-full sm:w-[280px] rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink disabled:bg-surface-1 ${UI_INTERACTION.focusSelect}`}
                    >
                      <option value={10_000}>
                        {pick(
                          '×100 ₭ (01500 = 150,000 ₭ — แนะนำ)',
                          '×100 ₭ (01500 = 150,000 ₭ — ແນະນຳ)',
                          '×100 ₭ (01500 = 150,000 ₭ — Recommended)'
                        )}
                      </option>
                      <option value={100_000}>
                        {pick(
                          '×1,000 ₭ (00150 = 150,000 ₭)',
                          '×1,000 ₭ (00150 = 150,000 ₭)',
                          '×1,000 ₭ (00150 = 150,000 ₭)'
                        )}
                      </option>
                      <option value={100}>
                        {pick(
                          '×1 ₭ (สูงสุด 99,999 ₭)',
                          '×1 ₭ (ສູງສຸດ 99,999 ₭)',
                          '×1 ₭ (Max 99,999 ₭)'
                        )}
                      </option>
                    </select>
                  }
                />
              </>
            )}
          </SettingsCard>
        );

      case 'qr_payment':
        return (
          <SettingsCard
            key={key}
            categoryBreadcrumb={getCategoryBreadcrumb('payments_qr')}
            icon={<QrCode className="h-4 w-4" aria-hidden="true" />}
            title={
              countryCode === 'LA'
                ? t('set.laoQrTitle')
                : pick(
                    'ระบบชำระเงิน Thai QR / PromptPay (HMAC Locked)',
                    'ລະບົບຊຳລະເງິນ Thai QR / PromptPay (HMAC Locked)',
                    'Thai QR / PromptPay Configuration (HMAC Locked)'
                  )
            }
            headerBadge={ownerLockBadge}
            footer={
              <button
                type="button"
                disabled={busy || !isOwner}
                onClick={() => void handleSaveStoreSettings()}
                className={`h-[42px] rounded-[48px] bg-primary px-6 font-google-display text-xs font-medium tracking-[0.25px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
              >
                {t('set.saveFiscal')}
              </button>
            }
          >
            {countryCode === 'TH' ? (
              <SettingsRow
                labelFor={`${uid}-promptpay`}
                label={pick(
                  'เบอร์ / เลขนิติบุคคล PromptPay (ล็อก HMAC)',
                  'ເບີໂທ / ເລກນິຕິບຸກຄົນ PromptPay (ລັອກ HMAC)',
                  'PromptPay ID / Tax ID (HMAC Locked)'
                )}
                control={
                  <input
                    id={`${uid}-promptpay`}
                    type="text"
                    disabled={!isOwner}
                    value={promptPayId}
                    onChange={(e) => setPromptPayId(e.target.value)}
                    className={`h-10 w-full sm:w-[280px] rounded-[4px] border border-primary bg-canvas px-3 text-xs font-medium text-ink tabular-nums-google disabled:bg-surface-1 disabled:text-ink-muted ${UI_INTERACTION.focusControl}`}
                  />
                }
              />
            ) : (
              <>
                <SettingsRow
                  labelFor={`${uid}-laoqr-policy`}
                  label={t('set.laoQrVerifyPolicy')}
                  control={
                    <select
                      id={`${uid}-laoqr-policy`}
                      disabled={!isOwner}
                      value={laoQrVerificationPolicy}
                      onChange={(e) =>
                        setLaoQrVerificationPolicy(e.target.value as LaoQrVerificationPolicy)
                      }
                      className={`h-10 w-full sm:w-[300px] rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink disabled:bg-surface-1 ${UI_INTERACTION.focusSelect}`}
                    >
                      <option value="STRICT_REF">{t('set.laoQrPolicy.STRICT_REF')}</option>
                      <option value="VISUAL_CONFIRM_ALLOWED">
                        {t('set.laoQrPolicy.VISUAL_CONFIRM_ALLOWED')}
                      </option>
                    </select>
                  }
                />
                <SettingsRow
                  labelFor={`${uid}-laoqr-static`}
                  label={t('set.laoQrTitle')}
                  vertical
                  control={
                    <div className="space-y-2.5">
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          id={`${uid}-laoqr-static`}
                          type="text"
                          disabled={!isOwner}
                          placeholder="00020101021138...53034185802LA...6304XXXX"
                          value={laoQrStaticTemplate}
                          onChange={(e) => setLaoQrStaticTemplate(e.target.value)}
                          className={`h-10 flex-1 rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink font-mono-num disabled:bg-surface-1 ${UI_INTERACTION.focusControl}`}
                        />
                        <div className="flex flex-wrap gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={busy || !isOwner}
                            onClick={() => void handleValidateOrSampleLaoQr(true)}
                            className={`h-10 rounded-[48px] border border-hairline bg-canvas px-3.5 text-xs font-medium text-primary hover:border-primary ${UI_INTERACTION.focusButton}`}
                          >
                            {pick('สร้าง LAOQR ตัวอย่าง', 'ສ້າງ LAOQR ຕົວຢ່າງ', 'Sample LAOQR')}
                          </button>
                          <button
                            type="button"
                            disabled={busy || !isOwner || !laoQrStaticTemplate.trim()}
                            onClick={() => void handleValidateOrSampleLaoQr(false)}
                            className={`h-10 rounded-[48px] border border-primary bg-primary-soft px-4 text-xs font-medium text-primary-dark hover:bg-primary hover:text-white disabled:opacity-45 ${UI_INTERACTION.focusButton}`}
                          >
                            {pick('ทดสอบ Dynamic QR', 'ທົດສອບ Dynamic QR', 'Test QR')}
                          </button>
                        </div>
                      </div>
                      {laoQrPreviewUrl && (
                        <div className="flex items-center gap-3 rounded-[8px] border border-hairline bg-surface-1 p-3">
                          <img
                            src={laoQrPreviewUrl}
                            alt="LAOQR Preview"
                            className="h-16 w-16 rounded-[4px] border border-hairline bg-white p-1 shrink-0"
                          />
                          <div className="text-xs text-ink-soft leading-relaxed">
                            <div className="font-medium text-ink">{laoQrPreviewInfo}</div>
                            <div className="text-ink-muted">
                              {pick(
                                'สแกนทดสอบได้จากแอปธนาคารในเครือ LAPNet / BCEL One',
                                'ສະແກນທົດສອບໄດ້ຈາກແອັບທະນາຄານ LAPNet / BCEL One',
                                'Scannable with LAPNet / BCEL One apps'
                              )}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  }
                />
              </>
            )}
          </SettingsCard>
        );

      case 'fx_rates':
        if (countryCode !== 'LA') {
          return (
            <SettingsCard
              key={key}
              categoryBreadcrumb={getCategoryBreadcrumb('payments_qr')}
              title={t('fx.sectionTitle')}
              headerBadge={ownerLockBadge}
            >
              <div className="px-5 py-4 text-xs text-ink-muted">
                {pick(
                  'ฟีเจอร์รับเงินสดหลายสกุลเงิน (THB / USD ทอนเป็น LAK) เปิดใช้งานเมื่อเลือกประเทศร้านเป็น สปป.ลาว (LA) ในหมวด "ภาษา ประเทศ และภาษี"',
                  'ຟີເຈີຮັບເງິນສົດຫຼາຍສະກຸນເງິນ (THB / USD ທອນເປັນ LAK) ເປີດໃຊ້ງານເມື່ອເລືອກປະເທດຮ້ານເປັນ ສປປ.ລາວ (LA)',
                  'Multi-Currency cash tender (THB / USD -> change in LAK) is available when store country is set to Lao PDR (LA).'
                )}
              </div>
            </SettingsCard>
          );
        }
        return (
          <SettingsCard
            key={key}
            categoryBreadcrumb={getCategoryBreadcrumb('payments_qr')}
            title={t('fx.sectionTitle')}
            headerBadge={ownerLockBadge}
            footer={
              <button
                type="button"
                disabled={busy || !isOwner}
                onClick={() => void handleSaveStoreSettings()}
                className={`h-[42px] rounded-[48px] bg-primary px-6 font-google-display text-xs font-medium tracking-[0.25px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
              >
                {t('set.saveFiscal')}
              </button>
            }
          >
            <SettingsRow
              labelId={`${uid}-fx-toggle-label`}
              label={t('fx.enableToggle')}
              description={
                fxEnabled
                  ? `${pick('ตัวอย่าง:', 'ຕົວຢ່າງ:', 'Preview:')} ฿100 = ${(Math.max(1, Number(fxThbRateInput || 640)) * 100).toLocaleString('en-US')} ₭ · $20 = ${(Math.max(1, Number(fxUsdRateInput || 21500)) * 20).toLocaleString('en-US')} ₭ (HMAC-SHA256)`
                  : undefined
              }
              control={
                <GoogleSwitch
                  checked={fxEnabled}
                  disabled={!isOwner}
                  ariaLabelledBy={`${uid}-fx-toggle-label`}
                  onChange={setFxEnabled}
                />
              }
            />
            <SettingsRow
              labelFor={`${uid}-fx-thb`}
              label={t('fx.thbRateLabel')}
              control={
                <input
                  id={`${uid}-fx-thb`}
                  type="text"
                  inputMode="numeric"
                  disabled={!isOwner || !fxEnabled}
                  value={fxThbRateInput}
                  onChange={(e) => setFxThbRateInput(e.target.value.replace(/\D/g, '').slice(0, 7))}
                  placeholder="640"
                  className={`h-10 w-full sm:w-[200px] rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink tabular-nums-google disabled:bg-surface-1 disabled:text-ink-muted ${UI_INTERACTION.focusControl}`}
                />
              }
            />
            <SettingsRow
              labelFor={`${uid}-fx-usd`}
              label={t('fx.usdRateLabel')}
              control={
                <input
                  id={`${uid}-fx-usd`}
                  type="text"
                  inputMode="numeric"
                  disabled={!isOwner || !fxEnabled}
                  value={fxUsdRateInput}
                  onChange={(e) => setFxUsdRateInput(e.target.value.replace(/\D/g, '').slice(0, 8))}
                  placeholder="21500"
                  className={`h-10 w-full sm:w-[200px] rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink tabular-nums-google disabled:bg-surface-1 disabled:text-ink-muted ${UI_INTERACTION.focusControl}`}
                />
              }
            />
          </SettingsCard>
        );

      case 'receipt_printer':
        return (
          <SettingsCard
            key={key}
            categoryBreadcrumb={getCategoryBreadcrumb('printers')}
            icon={<Printer className="h-4 w-4" aria-hidden="true" />}
            title={pick(
              'เครื่องพิมพ์ใบเสร็จความร้อน (TCP 9100 / Windows Raw USB) & ลิ้นชักเก็บเงิน RJ11',
              'ເຄື່ອງພິມໃບບິນຄວາມຮ້ອນ (TCP 9100 / Windows Raw USB) & ລິ້ນຊັກເກັບເງິນ RJ11',
              'Thermal Receipt Printer (TCP 9100 / Windows Raw USB) & RJ11 Drawer'
            )}
            description={pick(
              'รองรับการวาดฟอนต์ผ่าน HTML5 Canvas 203-DPI แปลงเป็น 1-Bit Monochrome Raster คมชัด 100%',
              'ຮອງຮັບການແຕ້ມຟອນພາສາລາວ-ໄທ ຜ່ານ HTML5 Canvas 203-DPI ແປງເປັນ 1-Bit Monochrome Raster ຄົມຊັດ 100%',
              '203-DPI HTML5 Canvas 1-Bit Monochrome Raster engine for crisp Unicode Lao/Thai/EN printing'
            )}
            footer={
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleTestKickDrawer()}
                  className={`h-[40px] rounded-[48px] border border-hairline bg-canvas px-4 font-google-display text-xs font-medium text-primary hover:border-primary hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
                >
                  {pick('ทดสอบเตะลิ้นชัก RJ11', 'ທົດສອບເປີດລິ້ນຊັກ RJ11', 'Test RJ11 Drawer Kick')}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSavePrinterHardware()}
                  className={`h-[40px] rounded-[48px] bg-primary px-5 font-google-display text-xs font-medium tracking-[0.25px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                >
                  {pick('บันทึกตั้งค่าเครื่องพิมพ์', 'ບັນທຶກຕັ້ງຄ່າເຄື່ອງພິມ', 'Save Printer Settings')}
                </button>
              </>
            }
          >
            <SettingsRow
              labelFor={`${uid}-prn-mode`}
              label={pick('โหมดการเชื่อมต่อเครื่องพิมพ์', 'ໂໝດການເຊື່ອມຕໍ່ເຄື່ອງພິມ', 'Printer Connection Mode')}
              control={
                <select
                  id={`${uid}-prn-mode`}
                  value={prnMode}
                  onChange={(e) => setPrnMode(e.target.value as PrinterTransportMode)}
                  className={`h-10 w-full sm:w-[280px] rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink ${UI_INTERACTION.focusSelect}`}
                >
                  <option value="SIMULATED_MEMORY">
                    {pick('จำลองในหน่วยความจำ (Preview)', 'ຈຳລອງໃນໜ່ວຍຄວາມຈຳ (Preview)', 'Simulated Memory Preview')}
                  </option>
                  <option value="WINDOWS_RAW_USB">
                    {pick('สาย USB (Windows Raw Spooler)', 'ສາຍ USB (Windows Raw Spooler)', 'USB Raw Spooler (Windows)')}
                  </option>
                  <option value="LAN_TCP_9100">
                    {pick('สายแลน LAN (TCP Port 9100)', 'ສາຍແລນ LAN (TCP Port 9100)', 'LAN / Ethernet (TCP 9100)')}
                  </option>
                  <option value="BROWSER_PRINT_DIALOG">Windows Print Dialog (@media print)</option>
                </select>
              }
            />
            {prnMode === 'LAN_TCP_9100' && (
              <SettingsRow
                labelFor={`${uid}-prn-host`}
                label={pick('IP & พอร์ตเครื่องพิมพ์ LAN', 'IP & ພອດເຄື່ອງພິມ LAN', 'LAN Printer IP & TCP Port')}
                control={
                  <div className="flex gap-2 w-full sm:w-[280px]">
                    <input
                      id={`${uid}-prn-host`}
                      type="text"
                      value={prnHost}
                      onChange={(e) => setPrnHost(e.target.value)}
                      placeholder="192.168.1.100"
                      className={`h-10 flex-1 min-w-0 rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
                    />
                    <input
                      id={`${uid}-prn-port`}
                      type="text"
                      aria-label={pick('พอร์ต TCP', 'ພອດ TCP', 'TCP Port')}
                      value={prnPort}
                      onChange={(e) => setPrnPort(e.target.value)}
                      className={`h-10 w-20 rounded-[4px] border border-hairline bg-canvas px-2 text-center text-xs text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
                    />
                  </div>
                }
              />
            )}
            {prnMode === 'WINDOWS_RAW_USB' && (
              <SettingsRow
                labelFor={`${uid}-prn-win`}
                label={pick('เลือกเครื่องพิมพ์ USB ใน Windows', 'ເລືອກເຄື່ອງພິມ USB ໃນ Windows', 'Select Windows USB Printer')}
                control={
                  winPrinters.length > 0 ? (
                    <select
                      id={`${uid}-prn-win`}
                      value={prnWinName}
                      onChange={(e) => setPrnWinName(e.target.value)}
                      className={`h-10 w-full sm:w-[280px] rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink ${UI_INTERACTION.focusSelect}`}
                    >
                      <option value="">
                        {pick('-- เลือกเครื่องพิมพ์ --', '-- ເລືອກເຄື່ອງພິມ --', '-- Select Printer --')}
                      </option>
                      {winPrinters.map((p) => (
                        <option key={p.name} value={p.name}>
                          {p.name} ({p.portName})
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      id={`${uid}-prn-win`}
                      type="text"
                      placeholder={pick('เช่น XP-80C หรือ EPSON TM-T82', 'ເຊັ່ນ XP-80C ຫຼື EPSON TM-T82', 'e.g. XP-80C or EPSON TM-T82')}
                      value={prnWinName}
                      onChange={(e) => setPrnWinName(e.target.value)}
                      className={`h-10 w-full sm:w-[280px] rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink placeholder:text-ink-muted ${UI_INTERACTION.focusControl}`}
                    />
                  )
                }
              />
            )}
            <SettingsRow
              labelFor={`${uid}-prn-width`}
              label={pick('ขนาดกระดาษความร้อน', 'ຂະໜາດກະດາດຄວາມຮ້ອນ', 'Thermal Paper Width')}
              control={
                <select
                  id={`${uid}-prn-width`}
                  value={prnWidthMm}
                  onChange={(e) => setPrnWidthMm(Number(e.target.value) === 58 ? 58 : 80)}
                  className={`h-10 w-full sm:w-[280px] rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink ${UI_INTERACTION.focusSelect}`}
                >
                  <option value={80}>80mm (576 dots @ 203-DPI)</option>
                  <option value={58}>58mm (384 dots @ 203-DPI)</option>
                </select>
              }
            />
            <SettingsRow
              labelId={`${uid}-prn-drawer-label`}
              label={pick('เปิดลิ้นชักเก็บเงิน RJ11 อัตโนมัติเมื่อรับเงินสด', 'ເປີດລິ້ນຊັກເກັບເງິນ RJ11 ອັດຕະໂນມັດເມື່ອຮັບເງິນສົດ', 'Auto-kick RJ11 cash drawer on cash payments')}
              description="ESC p 0 25 250"
              control={
                <GoogleSwitch
                  checked={prnAutoDrawer}
                  ariaLabelledBy={`${uid}-prn-drawer-label`}
                  onChange={setPrnAutoDrawer}
                />
              }
            />
          </SettingsCard>
        );

      case 'barcode_printer':
        return (
          <SettingsCard
            key={key}
            categoryBreadcrumb={getCategoryBreadcrumb('printers')}
            icon={<Barcode className="h-4 w-4" aria-hidden="true" />}
            title={pick(
              'เครื่องพิมพ์บาร์โค้ดสติกเกอร์สินค้า (A4 / TSPL / ZPL / ESC-POS)',
              'ເຄື່ອງພິມບາໂຄດສະຕິກເກີສິນຄ້າ (A4 / TSPL / ZPL / ESC-POS)',
              'Barcode Label Printer Defaults (A4 / TSPL / ZPL / ESC-POS)'
            )}
            description={pick(
              'กำหนดค่าเริ่มต้นสำหรับแท็บ "พิมพ์บาร์โค้ดสินค้า" ในคลังสินค้า',
              'ກຳນົດຄ່າເລີ່ມຕົ້ນສຳລັບແທັບ "ພິມບາໂຄດສິນຄ້າ" ໃນສາງສິນຄ້າ',
              'Default settings for the "Barcode Labels" tab inside Inventory'
            )}
            footer={
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSaveBarcodeLabelConfig()}
                className={`h-[40px] rounded-[48px] bg-primary px-5 font-google-display text-xs font-medium tracking-[0.25px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
              >
                {pick('บันทึกตั้งค่าเครื่องพิมพ์บาร์โค้ด', 'ບັນທຶກຕັ້ງຄ່າເຄື່ອງພິມບາໂຄດ', 'Save Label Printer Settings')}
              </button>
            }
          >
            <SettingsRow
              labelFor={`${uid}-set-lbl-mode`}
              label={pick('โหมดเครื่องพิมพ์บาร์โค้ดเริ่มต้น', 'ໂໝດເຄື່ອງພິມບາໂຄດເລີ່ມຕົ້ນ', 'Default Label Printer Mode')}
              control={
                <select
                  id={`${uid}-set-lbl-mode`}
                  value={lblCfg.mode}
                  onChange={(e) => {
                    const nextMode = e.target.value as BarcodeLabelTargetMode;
                    const nextPreset: BarcodeLabelSizePresetId =
                      nextMode === 'A4_SHEET'
                        ? 'A4_30UP'
                        : nextMode === 'ESCPOS_RECEIPT_PRINTER'
                          ? prnWidthMm === 58
                            ? 'RECEIPT_58MM'
                            : 'RECEIPT_80MM'
                          : '50x30mm';
                    setLblCfg((prev) => ({
                      ...prev,
                      mode: nextMode,
                      defaultPresetId: nextPreset,
                    }));
                  }}
                  className={`h-10 w-full sm:w-[300px] rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink ${UI_INTERACTION.focusSelect}`}
                >
                  <option value="A4_SHEET">
                    {pick('กระดาษสติกเกอร์ A4 (Laser / Inkjet)', 'ກະດາດສະຕິກເກີ A4 (Laser / Inkjet)', 'A4 Sticker Sheet (Laser / Inkjet)')}
                  </option>
                  <option value="THERMAL_LABEL_DIALOG">
                    {pick('สติกเกอร์ความร้อน (Windows Print Dialog)', 'ສະຕິກເກີຄວາມຮ້ອນ (Windows Print Dialog)', 'Thermal Roll Label (Windows Dialog)')}
                  </option>
                  <option value="TSPL_RAW_USB">TSPL USB Raw Spooler (Xprinter / TSC / Gprinter)</option>
                  <option value="TSPL_LAN_9100">TSPL LAN (TCP Port 9100)</option>
                  <option value="ZPL_RAW_USB">ZPL USB Raw Spooler (Zebra)</option>
                  <option value="ZPL_LAN_9100">ZPL LAN (TCP Port 9100)</option>
                  <option value="ESCPOS_RECEIPT_PRINTER">
                    {pick('พิมพ์ผ่านเครื่องพิมพ์ใบเสร็จ 80mm / 58mm', 'ພິມຜ່ານເຄື່ອງພິມໃບບິນ 80mm / 58mm', 'Thermal Receipt Printer (80mm / 58mm)')}
                  </option>
                </select>
              }
            />
            <SettingsRow
              labelFor={`${uid}-set-lbl-preset`}
              label={pick('ขนาดป้ายเริ่มต้น', 'ຂະໜາດປ້າຍເລີ່ມຕົ້ນ', 'Default Label Size')}
              control={
                <select
                  id={`${uid}-set-lbl-preset`}
                  value={lblCfg.defaultPresetId}
                  onChange={(e) =>
                    setLblCfg((prev) => ({
                      ...prev,
                      defaultPresetId: e.target.value as BarcodeLabelSizePresetId,
                    }))
                  }
                  className={`h-10 w-full sm:w-[300px] rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink ${UI_INTERACTION.focusSelect}`}
                >
                  {BARCODE_LABEL_SIZE_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.id} ({p.widthMm}×{p.heightMm}mm)
                    </option>
                  ))}
                </select>
              }
            />
            {(lblCfg.mode === 'TSPL_RAW_USB' || lblCfg.mode === 'ZPL_RAW_USB') && (
              <SettingsRow
                labelFor={`${uid}-set-lbl-win`}
                label={pick('เครื่องพิมพ์สติกเกอร์ USB', 'ເຄື່ອງພິມສະຕິກເກີ USB', 'USB Label Printer')}
                control={
                  winPrinters.length > 0 ? (
                    <select
                      id={`${uid}-set-lbl-win`}
                      value={lblCfg.windowsPrinterName}
                      onChange={(e) =>
                        setLblCfg((prev) => ({ ...prev, windowsPrinterName: e.target.value }))
                      }
                      className={`h-10 w-full sm:w-[300px] rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink ${UI_INTERACTION.focusSelect}`}
                    >
                      <option value="">
                        {pick('-- เลือกเครื่องพิมพ์ --', '-- ເລືອກເຄື່ອງພິມ --', '-- Select Printer --')}
                      </option>
                      {winPrinters.map((p) => (
                        <option key={p.name} value={p.name}>
                          {p.name} ({p.portName})
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      id={`${uid}-set-lbl-win`}
                      type="text"
                      placeholder={pick('เช่น Xprinter XP-365B', 'ເຊັ່ນ Xprinter XP-365B', 'e.g. Xprinter XP-365B')}
                      value={lblCfg.windowsPrinterName}
                      onChange={(e) =>
                        setLblCfg((prev) => ({ ...prev, windowsPrinterName: e.target.value }))
                      }
                      className={`h-10 w-full sm:w-[300px] rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink ${UI_INTERACTION.focusControl}`}
                    />
                  )
                }
              />
            )}
            {(lblCfg.mode === 'TSPL_LAN_9100' || lblCfg.mode === 'ZPL_LAN_9100') && (
              <SettingsRow
                labelFor={`${uid}-set-lbl-host`}
                label={pick('IP:Port เครื่องพิมพ์บาร์โค้ด LAN', 'IP:Port ເຄື່ອງພິມບາໂຄດ LAN', 'LAN Barcode Printer IP:Port')}
                control={
                  <div className="flex gap-2 w-full sm:w-[300px]">
                    <input
                      id={`${uid}-set-lbl-host`}
                      type="text"
                      value={lblCfg.tcpHost}
                      onChange={(e) => setLblCfg((prev) => ({ ...prev, tcpHost: e.target.value }))}
                      className={`h-10 flex-1 min-w-0 rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
                    />
                    <input
                      type="number"
                      aria-label={pick('พอร์ต TCP เครื่องพิมพ์บาร์โค้ด', 'ພອດ TCP ເຄື່ອງພິມບາໂຄດ', 'Label Printer TCP Port')}
                      value={lblCfg.tcpPort}
                      onChange={(e) =>
                        setLblCfg((prev) => ({
                          ...prev,
                          tcpPort: Math.max(1, Math.min(65535, Number(e.target.value) || 9100)),
                        }))
                      }
                      className={`h-10 w-20 rounded-[4px] border border-hairline bg-canvas px-2 text-center text-xs text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
                    />
                  </div>
                }
              />
            )}
          </SettingsCard>
        );

      case 'qr_ordering':
        return (
          <div key={key} className="space-y-2">
            {isSearching && (
              <div className="px-1 text-[11px] font-medium text-primary-dark">
                {getCategoryBreadcrumb('qr_nfc')}
              </div>
            )}
            <QrOrderingSettingsCard
              outletId={outletId}
              bootstrap={bootstrap}
              canManage={isOwner || currentUser.role === 'MANAGER'}
              onRefreshState={onRefreshState}
              onToast={onToast}
            />
          </div>
        );

      case 'staff_rbac':
        return (
          <SettingsCard
            key={key}
            categoryBreadcrumb={getCategoryBreadcrumb('staff_security')}
            icon={<UserPlus className="h-4 w-4" aria-hidden="true" />}
            title={pick(
              'จัดการพนักงานและสิทธิ์การใช้งาน (RBAC & PIN)',
              'ຈັດການພະນັກງານ ແລະ ສິດທິການໃຊ້ງານ (RBAC & PIN)',
              'Staff Accounts & Permissions (RBAC & PIN)'
            )}
            description={pick(
              'เพิ่ม แก้ไขบทบาท หรือเปลี่ยนรหัส PIN เข้ารหัสสำหรับแคชเชียร์ ผู้จัดการ คลังสินค้า และฝ่ายครัว',
              'ເພີ່ມ, ແກ້ໄຂບົດບາດ ຫຼື ປ່ຽນລະຫັດ PIN ເຂົ້າລະຫັດສຳລັບພະນັກງານຂາຍ, ຜູ້ຈັດການ, ສາງ ແລະ ຄົວ',
              'Create, edit roles, or rotate encrypted PINs for cashiers, managers, warehouse, and kitchen staff'
            )}
          >
            <div className="p-5 space-y-3 bg-surface-1/50">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
                <input
                  type="text"
                  aria-label={pick('Username พนักงาน', 'Username ພະນັກງານ', 'Staff Username')}
                  placeholder="Username"
                  value={newUsername}
                  onChange={(e) => setNewUsername(e.target.value)}
                  className={`h-10 rounded-[4px] border border-hairline bg-canvas px-3 text-ink placeholder:text-ink-muted ${UI_INTERACTION.focusControl}`}
                />
                <input
                  type="text"
                  aria-label={pick('ชื่อที่แสดงของพนักงาน', 'ຊື່ທີ່ສະແດງຂອງພະນັກງານ', 'Staff Display Name')}
                  placeholder={pick('ชื่อที่แสดง', 'ຊື່ທີ່ສະແດງ', 'Display Name')}
                  value={newDisplayName}
                  onChange={(e) => setNewDisplayName(e.target.value)}
                  className={`h-10 rounded-[4px] border border-hairline bg-canvas px-3 text-ink placeholder:text-ink-muted ${UI_INTERACTION.focusControl}`}
                />
                <select
                  aria-label={pick('บทบาทสิทธิ์พนักงาน', 'ບົດບາດສິດທິພະນັກງານ', 'Staff Role')}
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value as UserRole)}
                  className={`h-10 rounded-[4px] border border-hairline bg-canvas px-2.5 text-ink ${UI_INTERACTION.focusSelect}`}
                >
                  <option value="CASHIER">CASHIER</option>
                  <option value="MANAGER">MANAGER</option>
                  <option value="WAREHOUSE">WAREHOUSE</option>
                  <option value="KITCHEN">KITCHEN</option>
                  {isOwner && <option value="OWNER">OWNER</option>}
                </select>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={8}
                  aria-label={pick('รหัส PIN พนักงาน 4 ถึง 8 หลัก', 'ລະຫັດ PIN ພະນັກງານ 4 ເຖິງ 8 ຫຼັກ', 'Staff PIN (4-8 digits)')}
                  placeholder={pick('PIN (4–8 หลัก)', 'PIN (4–8 ຫຼັກ)', 'PIN (4-8 digits)')}
                  value={newPin}
                  onChange={(e) => setNewPin(sanitizePinInput(e.target.value))}
                  className={`h-10 rounded-[4px] border border-hairline bg-canvas px-3 text-ink placeholder:text-ink-muted tabular-nums-google ${UI_INTERACTION.focusControl}`}
                />
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                {editingStaffId && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingStaffId(null);
                      setNewUsername('');
                      setNewDisplayName('');
                      setNewRole('CASHIER');
                      setNewPin('');
                    }}
                    className={`h-[40px] rounded-[48px] border border-hairline bg-canvas px-4 font-google-display text-xs font-medium text-ink-muted hover:border-ink hover:text-ink ${UI_INTERACTION.focusButton}`}
                  >
                    {pick('ยกเลิกแก้ไข', 'ຍົກເລີກແກ້ໄຂ', 'Cancel Edit')}
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleCreateOrUpdateStaff()}
                  className={`h-[40px] rounded-[48px] bg-primary px-5 font-google-display text-xs font-medium tracking-[0.25px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                >
                  {editingStaffId
                    ? pick(
                        'บันทึกการแก้ไข / ตั้งรหัส PIN ใหม่',
                        'ບັນທຶກການແກ້ໄຂ / ຕັ້ງລະຫັດ PIN ໃໝ່',
                        'Save Changes / Update PIN'
                      )
                    : pick('+ เพิ่มพนักงานใหม่', '+ ເພີ່ມພະນັກງານໃໝ່', '+ Add Staff Account')}
                </button>
              </div>
            </div>

            {bootstrap.staffUsers.length === 0 ? (
              <div className="py-8 text-center text-xs text-ink-muted">
                {pick(
                  'ยังไม่มีบัญชีผู้ใช้งานพนักงานในระบบ',
                  'ຍັງບໍ່ມີບັນຊີພະນັກງານໃນລະບົບ',
                  'No staff accounts configured yet'
                )}
              </div>
            ) : (
              bootstrap.staffUsers.map((u) => (
                <div
                  key={u.id}
                  className="bg-canvas px-5 py-3.5 flex items-center justify-between gap-3 text-xs hover:bg-surface-1/70 transition-colors duration-150"
                >
                  <div className="min-w-0">
                    <span className="font-medium text-ink">{u.displayName}</span>
                    <span className="text-ink-muted ml-2">@{u.username}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="rounded-[48px] border border-hairline bg-surface-1 px-2.5 py-0.5 text-[11px] font-medium text-primary-dark">
                      {u.role}
                    </span>
                    {(isOwner || u.role !== 'OWNER') && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingStaffId(u.id);
                          setNewUsername(u.username);
                          setNewDisplayName(u.displayName);
                          setNewRole(u.role);
                          setNewPin('');
                        }}
                        className={`rounded-[48px] border border-hairline bg-canvas px-3 py-1.5 text-[11px] font-medium text-primary hover:border-primary hover:bg-primary-soft/40 ${UI_INTERACTION.focusButton}`}
                      >
                        {pick('แก้ไข / PIN', 'ແກ້ໄຂ / PIN', 'Edit / PIN')}
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </SettingsCard>
        );

      case 'audit_logs':
        return (
          <SettingsCard
            key={key}
            categoryBreadcrumb={getCategoryBreadcrumb('staff_security')}
            icon={<Shield className="h-4 w-4" aria-hidden="true" />}
            title={pick(
              'บันทึกเหตุการณ์ความปลอดภัยห้ามลบ/แก้ไข (security_audit_logs)',
              'ບັນທຶກເຫດການຄວາມປອດໄພຫ້າມລຶບ/ແກ້ໄຂ (security_audit_logs)',
              'Immutable Security Audit Trail (security_audit_logs)'
            )}
          >
            <div className="overflow-x-auto max-h-72">
              <table className="w-full text-left text-xs">
                <thead className="bg-surface-1 text-ink-muted font-medium border-b border-hairline">
                  <tr>
                    <th scope="col" className="py-2.5 px-4">{pick('เวลา', 'ເວລາ', 'Timestamp')}</th>
                    <th scope="col" className="py-2.5 px-4">{pick('เหตุการณ์', 'ເຫດການ', 'Event')}</th>
                    <th scope="col" className="py-2.5 px-4">{pick('ผู้กระทำ', 'ຜູ້ດຳເນີນການ', 'Actor')}</th>
                    <th scope="col" className="py-2.5 px-4">{pick('รายละเอียด', 'ລາຍລະອຽດ', 'Details')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline bg-canvas tabular-nums-google text-[11px]">
                  {auditLogs.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-10 text-center text-xs text-ink-muted">
                        {pick(
                          'ยังไม่มีบันทึกเหตุการณ์ด้านความปลอดภัย',
                          'ຍັງບໍ່ມີບັນທຶກເຫດການຄວາມປອດໄພ',
                          'No security audit log entries yet'
                        )}
                      </td>
                    </tr>
                  ) : (
                    auditLogs.map((log) => {
                      const actorName = log.actorUserId
                        ? (bootstrap.staffUsers.find((u) => u.id === log.actorUserId)?.displayName ??
                          log.actorUserId)
                        : '—';
                      return (
                        <tr key={log.id} className="hover:bg-surface-1 transition-colors duration-150">
                          <td className="py-2.5 px-4 text-ink-muted whitespace-nowrap">
                            {dateTime(log.createdAt)}
                          </td>
                          <td className="py-2.5 px-4 font-medium text-ink">{log.eventType}</td>
                          <td className="py-2.5 px-4 text-ink-soft">{actorName}</td>
                          <td className="py-2.5 px-4 text-ink-muted truncate max-w-xs">
                            {log.targetKey ?? '—'}:{' '}
                            {log.oldValueRedacted ? `${log.oldValueRedacted} → ` : ''}
                            {log.newValueRedacted ?? ''}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </SettingsCard>
        );

      case 'usb_backup':
        return (
          <SettingsCard
            key={key}
            categoryBreadcrumb={getCategoryBreadcrumb('network_backup')}
            icon={<HardDrive className="h-4 w-4" aria-hidden="true" />}
            title={pick(
              'โฟลเดอร์ / แฟลชไดรฟ์ USB สำหรับสำรองฐานข้อมูลอัตโนมัติ (14-Shift Off-Disk Backup)',
              'ໂຟນເດີ / ແຟລຊໄດຣຟ໌ USB ສຳລັບສຳຮອງຖານຂໍ້ມູນອັດຕະໂນມັດ (14-Shift Off-Disk Backup)',
              'Automated Backup Folder / USB Drive (14-Shift Off-Disk Ring)'
            )}
            description={pick(
              'สำรองข้อมูลเข้ารหัส AES-256 อัตโนมัติทุกครั้งที่ปิดกะ — แนะนำให้เลือกแฟลชไดรฟ์ USB ภายนอกแยกจากดิสก์หลัก',
              'ສຳຮອງຂໍ້ມູນເຂົ້າລະຫັດ AES-256 ອັດຕະໂນມັດທຸກຄັ້ງທີ່ປິດກະ — ແນະນຳໃຫ້ເລືອກແຟລຊໄດຣຟ໌ USB ພາຍນອກແຍກຈາກດິສກ໌ຫຼັກ',
              'Auto-writes AES-256 encrypted backups on shift close — choose an external USB drive separate from the system disk'
            )}
            headerAction={
              <button
                type="button"
                disabled={scanningDrives}
                onClick={() => void handleScanUsbDrives()}
                className={`inline-flex h-9 items-center gap-1.5 rounded-[48px] border border-hairline bg-canvas px-3.5 font-google-display text-xs font-medium text-primary hover:border-primary hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${scanningDrives ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>{pick('ค้นหาไดรฟ์ใหม่', 'ຄົ້ນຫາໄດຣຟ໌ໃໝ່', 'Rescan Drives')}</span>
              </button>
            }
            footer={
              <>
                {isOwner && (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleSaveUsbBackupConfig('')}
                      className={`h-[40px] rounded-[48px] border border-hairline bg-canvas px-4 font-google-display text-xs font-medium text-ink-muted hover:border-ink hover:text-ink ${UI_INTERACTION.focusButton}`}
                    >
                      {pick('รีเซ็ตเป็นค่าเริ่มต้น', 'ຣີເຊັດເປັນຄ່າເລີ່ມຕົ້ນ', 'Reset Default')}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleSaveUsbBackupConfig()}
                      className={`h-[40px] rounded-[48px] bg-primary px-5 font-google-display text-xs font-medium text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                    >
                      {pick('บันทึกปลายทางสำรองข้อมูล', 'ບັນທຶກປາຍທາງສຳຮອງຂໍ້ມູນ', 'Save Backup Target')}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRunUsbBackupNow()}
                  className={`h-[40px] rounded-[48px] border border-primary bg-canvas px-5 font-google-display text-xs font-medium text-primary hover:bg-primary-soft/40 ${UI_INTERACTION.focusButton}`}
                >
                  {pick('สำรองข้อมูลเดี๋ยวนี้', 'ສຳຮອງຂໍ້ມູນດຽວນີ້', 'Back Up Now')}
                </button>
              </>
            }
          >
            <SettingsRow
              label={pick('สถานะปลายทางสำรองข้อมูล', 'ສະຖານະປາຍທາງສຳຮອງຂໍ້ມູນ', 'Backup Destination Status')}
              description={
                usbBackupCfg
                  ? `${pick('ใช้งานจริง:', 'ໃຊ້ງານຈິງ:', 'Active path:')} ${usbBackupCfg.activeEffectiveDir}`
                  : undefined
              }
              control={
                usbBackupCfg?.isExternalCustomDir && usbBackupCfg.targetWritable ? (
                  <span className="inline-flex items-center gap-1.5 rounded-[48px] border border-primary bg-primary-soft px-3 py-1 text-xs font-medium text-primary-dark">
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{pick('แยกออกนอกโฟลเดอร์หลักแล้ว', 'ແຍກອອກນອກໂຟນເດີຫຼັກແລ້ວ', 'Off-Disk Target Active')}</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 rounded-[48px] border border-hairline bg-surface-1 px-3 py-1 text-xs font-medium text-ink-soft">
                    <span>
                      {usbBackupCfg?.isExternalCustomDir && !usbBackupCfg.targetWritable
                        ? pick(
                            'ไดรฟ์ภายนอกไม่พร้อมใช้งาน (ใช้สำรองในเครื่องชั่วคราว)',
                            'ໄດຣຟ໌ພາຍນອກບໍ່ພ້ອມໃຊ້ງານ (ໃຊ້ສຳຮອງໃນເຄື່ອງຊົ່ວຄາວ)',
                            'External drive unavailable (falling back to local folder)'
                          )
                        : pick(
                            'ยังเก็บอยู่ในดิสก์หลัก — แนะนำเลือก USB ภายนอก',
                            'ຍັງເກັບຢູ່ໃນດິສກ໌ຫຼັກ — ແນະນຳເລືອກ USB ພາຍນອກ',
                            'Stored on OS disk — select an external USB drive'
                          )}
                    </span>
                  </span>
                )
              }
            />

            {usbDrives.length > 0 && (
              <SettingsRow
                label={pick(
                  'เลือกด่วนจากไดรฟ์ที่ตรวจพบในเครื่อง',
                  'ເລືອກດ່ວນຈາກໄດຣຟ໌ທີ່ກວດພົບໃນເຄື່ອງ',
                  'Quick-select from detected drives'
                )}
                vertical
                control={
                  <div className="flex flex-wrap gap-2">
                    {usbDrives.map((d) => {
                      const freeGb = Math.round((d.freeBytes / (1024 * 1024 * 1024)) * 10) / 10;
                      const isSelected =
                        usbDirInput.trim().toLowerCase() === d.suggestedBackupPath.toLowerCase();
                      return (
                        <button
                          key={d.driveLetter}
                          type="button"
                          disabled={!isOwner}
                          onClick={() => setUsbDirInput(d.suggestedBackupPath)}
                          className={`inline-flex min-h-[38px] items-center gap-2 rounded-[48px] border px-3.5 py-1 text-xs disabled:opacity-60 ${UI_INTERACTION.focusButton} ${
                            isSelected
                              ? 'border-primary bg-primary-soft text-primary-dark font-medium'
                              : 'border-hairline bg-surface-1 text-ink hover:border-primary'
                          }`}
                        >
                          <span className="font-medium tabular-nums-google">{d.driveLetter}</span>
                          <span className="text-ink-muted">
                            {d.volumeName ? `${d.volumeName} · ` : ''}
                            {d.driveKind === 'REMOVABLE_USB'
                              ? pick('USB ภายนอก', 'USB ພາຍນອກ', 'Removable USB')
                              : d.driveKind === 'NETWORK_DRIVE'
                                ? pick('ไดรฟ์เครือข่าย', 'ໄດຣຟ໌ເຄືອຂ່າຍ', 'Network Drive')
                                : pick('ดิสก์ในเครื่อง', 'ດິສກ໌ໃນເຄື່ອງ', 'Local Disk')}
                          </span>
                          <span className="text-[11px] text-ink-muted tabular-nums-google">
                            {pick('ว่าง', 'ວ່າງ', 'Free')} {freeGb} GB
                          </span>
                        </button>
                      );
                    })}
                  </div>
                }
              />
            )}

            <SettingsRow
              labelFor={`${uid}-usb-backup-dir`}
              label={pick(
                'พาธโฟลเดอร์ปลายทางสำหรับไฟล์สำรอง .db.enc',
                'ພາດໂຟນເດີປາຍທາງສຳລັບໄຟລ໌ສຳຮອງ .db.enc',
                'Destination Folder Path for .db.enc Backups'
              )}
              description={pick(
                'เว้นว่างเพื่อใช้โฟลเดอร์ในเครื่องเป็นค่าเริ่มต้น',
                'ປະວ່າງເພື່ອໃຊ້ໂຟນເດີໃນເຄື່ອງເປັນຄ່າເລີ່ມຕົ້ນ',
                'Leave blank to use default local folder'
              )}
              vertical
              control={
                <input
                  id={`${uid}-usb-backup-dir`}
                  type="text"
                  disabled={!isOwner}
                  value={usbDirInput}
                  onChange={(e) => setUsbDirInput(e.target.value)}
                  placeholder={
                    usbBackupCfg?.defaultLocalBackupDir ||
                    pick(
                      'เช่น E:\\RubePOS_Backups หรือ D:\\Backups',
                      'ເຊັ່ນ E:\\RubePOS_Backups ຫຼື D:\\Backups',
                      'e.g. E:\\RubePOS_Backups or D:\\Backups'
                    )
                  }
                  className={`h-10 w-full rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink placeholder:text-ink-muted disabled:bg-surface-1 disabled:text-ink-muted ${UI_INTERACTION.focusControl}`}
                />
              }
            />

            <SettingsRow
              labelId={`${uid}-usb-mirror-label`}
              label={pick(
                'สำรองคู่ขนานไว้ในเครื่องด้วยเสมอหากถอดแฟลชไดรฟ์',
                'ສຳຮອງຄູ່ຂະໜານໄວ້ໃນເຄື່ອງນຳສະເໝີຫາກຖອດແຟລຊໄດຣຟ໌',
                'Always keep local fallback mirror when USB drive is disconnected'
              )}
              description="Local Fallback Mirror"
              control={
                <GoogleSwitch
                  checked={mirrorLocalFallback}
                  disabled={!isOwner}
                  ariaLabelledBy={`${uid}-usb-mirror-label`}
                  onChange={setMirrorLocalFallback}
                />
              }
            />
          </SettingsCard>
        );

      case 'cloud_companion':
        return (
          <CloudCompanionSettingsCard
            key={key}
            outletId={outletId}
            initialStatus={bootstrap.cloudCompanionStatus}
            isOwner={isOwner}
            categoryBreadcrumb={getCategoryBreadcrumb('network_backup')}
            onRefreshState={onRefreshState}
            onToast={onToast}
          />
        );

      case 'lan_cluster':
        return (
          <SettingsCard
            key={key}
            categoryBreadcrumb={getCategoryBreadcrumb('network_backup')}
            icon={<Network className="h-4 w-4" aria-hidden="true" />}
            title={pick(
              'คลัสเตอร์วงแลน mDNS & mTLS Pairing',
              'ຄລັສເຕີວົງແລນ mDNS & mTLS Pairing',
              'LAN Cluster mDNS & mTLS Pairing'
            )}
            footer={
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleOpenPairingPin()}
                className={`inline-flex h-[42px] items-center gap-2 rounded-[48px] border border-hairline bg-canvas px-5 font-google-display text-xs font-medium tracking-[0.25px] text-primary hover:border-primary hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
              >
                <KeyRound className="h-4 w-4" aria-hidden="true" />
                <span>
                  {pick(
                    'เปิดโหมด LAN Cluster & สร้างรหัสจับคู่ 6-Digit mTLS PIN',
                    'ເປີດໂໝດ LAN Cluster & ສ້າງລະຫັດຈັບຄູ່ 6-Digit mTLS PIN',
                    'Enable LAN Cluster & Generate 6-Digit mTLS Pairing PIN'
                  )}
                </span>
              </button>
            }
          >
            <SettingsRow
              label={pick('โหมดเครือข่าย', 'ໂໝດເຄືອຂ່າຍ', 'Network Mode')}
              control={
                <span className="text-xs font-medium text-ink tabular-nums-google">
                  {bootstrap.cluster.operatingMode}
                </span>
              }
            />
            <SettingsRow
              label={pick('บทบาทโหนด / Epoch', 'ບົດບາດໂໜດ / Epoch', 'Node Role / Epoch')}
              control={
                <span className="text-xs font-medium text-primary-hover tabular-nums-google">
                  {bootstrap.cluster.roleState} (epoch={bootstrap.cluster.currentEpoch})
                </span>
              }
            />
            <SettingsRow
              label={pick('สถิติ IPC (Read / Write)', 'ສະຖິຕິ IPC (Read / Write)', 'IPC Stats (Read / Write)')}
              control={
                <span className="text-xs font-medium text-ink tabular-nums-google">
                  {bootstrap.cluster.ipcStats.readsRouted} / {bootstrap.cluster.ipcStats.writesRouted}
                </span>
              }
            />
            {pairingPinInfo && (
              <div className="p-5">
                <div className="rounded-[8px] bg-primary-soft p-5 text-center space-y-1.5">
                  <div className="text-xs text-ink-soft">
                    {pick(
                      'รหัสจับคู่เครื่องลูกข่าย / จอครัว KDS (ใช้ครั้งเดียว)',
                      'ລະຫັດຈັບຄູ່ເຄື່ອງລູກຂ່າຍ / ຈໍຄົວ KDS (ໃຊ້ຄັ້ງດຽວ)',
                      'Client / KDS Pairing PIN (Single Use)'
                    )}
                  </div>
                  <div className="font-google-display text-[36px] font-normal tracking-widest text-ink tabular-nums-google">
                    {pairingPinInfo.pairingPin}
                  </div>
                  <div className="text-[11px] text-ink-muted tabular-nums-google">
                    mDNS _rube-pos._tcp.local. · {pairingPinInfo.mdnsRecords.join(' | ')}
                  </div>
                </div>
              </div>
            )}
          </SettingsCard>
        );

      case 'auto_update':
        return (
          <AutoUpdateSettingsCard
            key={key}
            initialStatus={bootstrap.cloudCompanionStatus}
            isOwner={isOwner}
            hasActiveCartItems={hasActiveCartItems}
            categoryBreadcrumb={getCategoryBreadcrumb('system_advanced')}
            onRefreshState={onRefreshState}
            onToast={onToast}
          />
        );

      case 'wizard_recovery':
        if (!isOwner) return null;
        return (
          <SettingsCard
            key={key}
            categoryBreadcrumb={getCategoryBreadcrumb('system_advanced')}
            icon={<RotateCcw className="h-4 w-4" aria-hidden="true" />}
            title={pick(
              'ตัวช่วยตั้งค่าเริ่มต้น & ชุดกู้คืนระบบ',
              'ຕົວຊ່ວຍຕັ້ງຄ່າເລີ່ມຕົ້ນ & ຊຸດກູ້ຄືນລະບົບ',
              'Setup Wizard & Recovery Kit'
            )}
          >
            <SettingsRow
              label={pick(
                'เปิดหน้า First-Run Setup Wizard / ส่งออก .recovery-kit',
                'ເປີດໜ້າ First-Run Setup Wizard / ສົ່ງອອກ .recovery-kit',
                'Open First-Run Setup Wizard / Export .recovery-kit'
              )}
              description={pick(
                'ใช้สำหรับตั้งค่าร้านใหม่เป็นขั้นตอน หรือส่งออกกุญแจกู้คืนฐานข้อมูลเข้ารหัส (.recovery-kit)',
                'ໃຊ້ສຳລັບຕັ້ງຄ່າຮ້ານໃໝ່ເປັນຂັ້ນຕອນ ຫຼື ສົ່ງອອກກະແຈກູ້ຄືນຖານຂໍ້ມູນເຂົ້າລະຫັດ (.recovery-kit)',
                'Re-run guided store onboarding or export your encrypted database recovery kit (.recovery-kit)'
              )}
              control={
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleLaunchSetupWizard()}
                  className={`inline-flex h-[40px] items-center gap-2 rounded-[48px] border border-hairline bg-canvas px-4 font-google-display text-xs font-medium text-primary hover:border-primary hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{pick('เปิด Wizard', 'ເປີດ Wizard', 'Launch Wizard')}</span>
                </button>
              }
            />
          </SettingsCard>
        );

      case 'hil_simulation':
        if (!isOwner) return null;
        return (
          <SettingsCard
            key={key}
            categoryBreadcrumb={getCategoryBreadcrumb('system_advanced')}
            icon={<Cpu className="h-4 w-4" aria-hidden="true" />}
            title={pick(
              'โหมดจำลองฮาร์ดแวร์และเครื่องมือนักพัฒนา',
              'ໂໝດຈຳລອງຮາດແວ ແລະ ເຄື່ອງມືນັກພັດທະນາ',
              'Hardware Simulation & Developer Tools'
            )}
          >
            <SettingsRow
              labelId={`${uid}-hil-toggle-label`}
              label={pick(
                'เปิดโหมดจำลองฮาร์ดแวร์ (HIL & Demo Controls)',
                'ເປີດໂໝດຈຳລອງຮາດແວ (HIL & Demo Controls)',
                'Enable Hardware Simulation (HIL & Demo Controls)'
              )}
              description={pick(
                'ปิดเป็นค่าเริ่มต้นในการขายหน้าร้านจริงเพื่อซ่อนปุ่ม HIL Bench, สลิปธนาคารตัวอย่าง, ปุ่มจำลองตราชั่ง และรหัส PIN ทดสอบ',
                'ປິດເປັນຄ່າເລີ່ມຕົ້ນໃນການຂາຍໜ້າຮ້ານຈິງ ເພື່ອຊ່ອນປຸ່ມ HIL Bench, ສະລິບທະນາຄານຕົວຢ່າງ, ປຸ່ມຈຳລອງຊິງຊັ່ງ ແລະ PIN ທົດສອບ',
                'Disabled by default in live store mode to hide HIL Bench, sample bank slips, test scale triggers, and demo PINs'
              )}
              control={
                <GoogleSwitch
                  checked={simulationModeEnabled}
                  ariaLabelledBy={`${uid}-hil-toggle-label`}
                  onChange={(next) => {
                    onToggleSimulationMode(next);
                    onToast(
                      next
                        ? pick(
                            'เปิดโหมดจำลองฮาร์ดแวร์ (HIL & Demo Controls) สำหรับทดสอบแล้ว',
                            'ເປີດໂໝດຈຳລອງຮາດແວ (HIL & Demo Controls) ສຳລັບທົດສອບແລ້ວ',
                            'Enabled Hardware Simulation & Demo Controls'
                          )
                        : pick(
                            'ปิดโหมดจำลองฮาร์ดแวร์แล้ว — หน้าจออยู่ในโหมดขายหน้าร้านจริง',
                            'ປິດໂໝດຈຳລອງຮາດແວແລ້ວ — ໜ້າຈໍຢູ່ໃນໂໝດຂາຍໜ້າຮ້ານຈິງ',
                            'Hardware Simulation disabled — live store mode active'
                          ),
                      next ? 'warn' : 'success'
                    );
                  }}
                />
              }
            />
          </SettingsCard>
        );

      case 'about_system':
        return (
          <SettingsCard
            key={key}
            categoryBreadcrumb={getCategoryBreadcrumb('system_advanced')}
            icon={<Info className="h-4 w-4" aria-hidden="true" />}
            title={pick('เกี่ยวกับ RUBE POS', 'ກ່ຽວກັບ RUBE POS', 'About RUBE POS')}
          >
            <SettingsRow
              label="RUBE-STOCK-POS"
              description={pick(
                'ระบบขายหน้าร้านและคลังสินค้า Local-First (SQLite WAL)',
                'ລະບົບຂາຍໜ້າຮ້ານ ແລະ ສາງສິນຄ້າ Local-First (SQLite WAL)',
                'Unified Local-First Warehouse & POS System (SQLite WAL)'
              )}
              control={
                <span className="rounded-[48px] border border-hairline bg-surface-1 px-3 py-1 text-xs font-medium text-ink tabular-nums-google">
                  v3.1.1
                </span>
              }
            />
            <SettingsRow
              label={pick('โปรไฟล์ร้านค้าและสกุลเงิน', 'ໂປຣໄຟລ໌ຮ້ານຄ້າ ແລະ ສະກຸນເງິນ', 'Active Profile & Currency')}
              control={
                <span className="text-xs font-medium text-ink">
                  {getProfileMeta(bootstrap.profile, locale).shortBadge} · {fiscal.countryCode}{' '}
                  {fiscal.currencyCode} ({fiscal.currencySymbol})
                </span>
              }
            />
            <SettingsRow
              label={pick('ความถูกต้องบัญชีสต็อก (Ledger Invariant)', 'ຄວາມຖືກຕ້ອງບັນຊີສະຕັອກ (Ledger Invariant)', 'Stock Ledger Invariant')}
              control={
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-primary-dark">
                  <ShieldCheck className="h-4 w-4 text-primary" aria-hidden="true" />
                  <span>
                    {bootstrap.ledgerInvariant.valid ? t('nav.ledgerOk') : t('nav.ledgerErr')}
                  </span>
                </span>
              }
            />
          </SettingsCard>
        );
    }
  };

  const activeCategoryDef =
    SETTINGS_CATEGORIES.find((c) => c.id === activeCategory) ?? SETTINGS_CATEGORIES[0]!;

  return (
    <div className="flex-1 flex flex-col bg-surface-1/60 min-h-full">
      {/* =================================================================== */}
      {/* GOOGLE CHROME SETTINGS TOP SEARCH BAR                               */}
      {/* =================================================================== */}
      <div className="sticky top-0 z-20 border-b border-hairline bg-canvas px-4 lg:px-6 h-16 flex items-center gap-4">
        <div className="flex items-center gap-2.5 lg:w-[236px] shrink-0">
          <h1 className="font-google-display text-[19px] font-normal tracking-[-0.25px] text-ink">
            {t('set.title')}
          </h1>
        </div>

        <div className="flex-1 flex justify-center">
          <div className="relative w-full max-w-[640px]">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-ink-muted"
            />
            <input
              id={`${uid}-settings-search`}
              name="settingsSearch"
              type="search"
              value={settingsSearch}
              onChange={(e) => setSettingsSearch(e.target.value)}
              aria-label={t('set.searchPlaceholder')}
              placeholder={t('set.searchPlaceholder')}
              className="h-11 w-full rounded-[48px] border border-transparent bg-surface-2 pl-11 pr-10 text-xs sm:text-sm text-ink placeholder:text-ink-muted focus:border-primary focus:bg-canvas focus:outline-none focus:ring-2 focus:ring-primary/20 transition-colors duration-150 [&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:appearance-none"
            />
            {isSearching && (
              <button
                type="button"
                aria-label={t('set.searchClear')}
                onClick={() => setSettingsSearch('')}
                className={`absolute right-2 top-1/2 -translate-y-1/2 flex h-8 w-8 items-center justify-center rounded-full text-ink-muted hover:bg-surface-1 hover:text-ink ${UI_INTERACTION.focusButton}`}
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        <div className="hidden xl:block xl:w-[140px] shrink-0" aria-hidden="true" />
      </div>

      {/* =================================================================== */}
      {/* MOBILE / TABLET CATEGORY STRIP (< lg)                               */}
      {/* =================================================================== */}
      <nav
        aria-label={t('set.navAria')}
        className="lg:hidden sticky top-16 z-10 border-b border-hairline bg-canvas px-4 py-2.5 flex items-center gap-1.5 overflow-x-auto"
      >
        {SETTINGS_CATEGORIES.map((cat) => {
          const Icon = cat.icon;
          const active = !isSearching && activeCategory === cat.id;
          return (
            <button
              key={cat.id}
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => {
                setSettingsSearch('');
                setActiveCategory(cat.id);
              }}
              className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-[48px] px-3.5 font-google-display text-xs whitespace-nowrap ${UI_INTERACTION.focusButton} ${
                active
                  ? 'bg-primary-soft text-primary-dark font-medium'
                  : 'border border-hairline bg-canvas text-ink-muted hover:text-ink'
              }`}
            >
              <Icon className={`h-3.5 w-3.5 ${active ? 'text-primary' : 'text-ink-muted'}`} aria-hidden="true" />
              <span>{t(cat.labelKey)}</span>
            </button>
          );
        })}
      </nav>

      {/* =================================================================== */}
      {/* GOOGLE 2-COLUMN SETTINGS BODY                                       */}
      {/* =================================================================== */}
      <div className="flex-1 flex min-w-0">
        {/* Left Category Navigation Rail (Desktop lg+) */}
        <aside className="hidden lg:block w-[264px] shrink-0 border-r border-hairline bg-canvas py-4 pr-3">
          <nav aria-label={t('set.navAria')} className="sticky top-[80px] space-y-0.5">
            {SETTINGS_CATEGORIES.map((cat, index) => {
              const prevGroup = index > 0 ? SETTINGS_CATEGORIES[index - 1]!.group : cat.group;
              const showDivider = index > 0 && cat.group !== prevGroup;
              const Icon = cat.icon;
              const active = !isSearching && activeCategory === cat.id;

              return (
                <React.Fragment key={cat.id}>
                  {showDivider && <div className="my-2.5 ml-4 border-t border-hairline" />}
                  <button
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    data-rube-nav-active={active ? 'true' : undefined}
                    onClick={() => {
                      setSettingsSearch('');
                      setActiveCategory(cat.id);
                    }}
                    className={`relative flex h-11 w-full items-center gap-3 rounded-r-[48px] pl-5 pr-4 text-left font-google-display text-[13px] ${UI_INTERACTION.focusButton} ${
                      active
                        ? 'bg-primary-soft text-primary-dark font-medium'
                        : 'text-ink-soft hover:bg-surface-1 hover:text-ink font-normal'
                    }`}
                  >
                    {active && (
                      <span
                        aria-hidden="true"
                        className="absolute left-0 top-1/2 -translate-y-1/2 h-6 w-[3px] rounded-r-full bg-primary"
                      />
                    )}
                    <Icon
                      aria-hidden="true"
                      className={`h-[18px] w-[18px] shrink-0 ${
                        active ? 'text-primary' : 'text-ink-muted'
                      }`}
                    />
                    <span className="truncate">{t(cat.labelKey)}</span>
                  </button>
                </React.Fragment>
              );
            })}
          </nav>
        </aside>

        {/* Centered Settings Content (widens gracefully for QR + Brand Studio Live 375px Preview) */}
        <div className="flex-1 min-w-0 px-4 sm:px-6 lg:px-10 py-6">
          <div
            className={`mx-auto space-y-6 ${
              visibleSectionKeys.includes('qr_ordering') ? 'max-w-[1080px]' : 'max-w-[820px]'
            }`}
          >
            {/* Sticky Unsaved Fiscal / Store / QR Changes Banner */}
            {isOwner && isFiscalDirty && (
              <div
                role="status"
                className="sticky top-[74px] z-10 rounded-[8px] border border-primary/40 bg-primary-soft px-4 py-3 flex flex-wrap items-center justify-between gap-3"
              >
                <span className="text-xs font-medium text-primary-dark">
                  {t('set.unsavedChanges')}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={resetFiscalFormFromBootstrap}
                    className={`h-9 rounded-[48px] border border-hairline bg-canvas px-4 font-google-display text-xs font-medium text-ink-soft hover:border-ink hover:text-ink ${UI_INTERACTION.focusButton}`}
                  >
                    {t('set.discardChanges')}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSaveStoreSettings()}
                    className={`h-9 rounded-[48px] bg-primary px-5 font-google-display text-xs font-medium text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                  >
                    {t('common.save')}
                  </button>
                </div>
              </div>
            )}

            {/* Section Category Header */}
            <div className="flex items-center justify-between gap-3 px-1">
              <h2 className="font-google-display text-[17px] font-medium text-ink">
                {isSearching
                  ? `${t('set.searchResultsTitle')} (${visibleSectionKeys.length})`
                  : t(activeCategoryDef.labelKey)}
              </h2>
              {isSearching && (
                <button
                  type="button"
                  onClick={() => setSettingsSearch('')}
                  className={`text-xs font-medium text-primary hover:underline ${UI_INTERACTION.focusButton}`}
                >
                  {t('set.searchClear')}
                </button>
              )}
            </div>

            {/* Cards List OR Empty Search State */}
            {visibleSectionKeys.length === 0 ? (
              <div className="rounded-[8px] border border-hairline bg-canvas py-14 px-6 text-center space-y-3">
                <Search className="h-8 w-8 text-ink-muted mx-auto" aria-hidden="true" />
                <div className="font-google-display text-sm font-medium text-ink">
                  {t('set.searchNoResults')}
                </div>
                <button
                  type="button"
                  onClick={() => setSettingsSearch('')}
                  className={`h-9 rounded-[48px] border border-hairline bg-canvas px-5 font-google-display text-xs font-medium text-primary hover:border-primary ${UI_INTERACTION.focusButton}`}
                >
                  {t('set.searchClear')}
                </button>
              </div>
            ) : (
              visibleSectionKeys.map((sectionKey) => renderSectionCard(sectionKey))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
