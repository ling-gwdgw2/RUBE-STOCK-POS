import React, { useEffect, useId, useMemo, useState } from 'react';
import {
  Barcode,
  Building2,
  CheckCircle2,
  ChevronDown,
  Copy,
  Cpu,
  ExternalLink,
  FileText,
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
import { CURRENT_RUBE_POS_VERSION } from '../../../../shared-contracts/src/cloud-companion.ts';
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
import { canManageCriticalStoreSettings, getLocalizedRoleLabel } from '../utils/rbac.ts';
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

const ABOUT_REQUIRED_NOTICE_TEXT = [
  'Required Notice: Copyright 2026 ANOUSITH / RUBEPOS (https://rube-pos-app.web.app/)',
  'Required Notice: RUBE-STOCK-POS Source Repository (https://github.com/ling-gwdgw2/RUBE-STOCK-POS)',
].join('\n');

const ABOUT_LICENSE_LINKS = {
  licenseFile: 'https://github.com/ling-gwdgw2/RUBE-STOCK-POS/blob/main/LICENSE.md',
  polyformShield: 'https://polyformproject.org/licenses/shield/1.0.0',
  website: 'https://rube-pos-app.web.app/',
  supportEmail: 'rubepos.support@gmail.com',
} as const;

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
    let cancelled = false;
    void posTransport
      .listSecurityAuditLogs(40)
      .then((r) => {
        if (!cancelled) setAuditLogs(r.auditLogs);
      })
      .catch(() => {});
    void posTransport
      .listWindowsPrinters()
      .then((r) => {
        if (!cancelled) setWinPrinters(r.printers);
      })
      .catch(() => {});
    void posTransport
      .listUsbBackupDrives()
      .then((r) => {
        if (!cancelled) {
          setUsbDrives(r.drives);
          setUsbBackupCfg(r.usbBackupConfig);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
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
              'ส่งคำสั่งเปิดลิ้นชักเก็บเงินสำเร็จ',
              'ສົ່ງຄຳສັ່ງເປີດລິ້ນຊັກເກັບເງິນສຳເລັດ',
              'Cash drawer opened successfully'
            )
          : pick(
              'ทดสอบเปิดลิ้นชักเก็บเงินสำเร็จ (โหมดจำลอง)',
              'ທົດສອບເປີດລິ້ນຊັກເກັບເງິນສຳເລັດ (ໂໝດຈຳລອງ)',
              'Simulated cash drawer open succeeded'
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
          'เปลี่ยนประเภทร้านค้าเรียบร้อยแล้ว',
          'ປ່ຽນປະເພດຮ້ານຄ້າຮຽບຮ້ອຍແລ້ວ',
          'Store mode updated'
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
        `${res.merchantName || 'LAOQR'} · ${pick('ตัวอย่างยอดโอน 35,000 ₭', 'ຕົວຢ່າງຍອດໂອນ 35,000 ₭', 'Sample 35,000 ₭')}`
      );
      onToast(
        pick(
          'ตรวจสอบ QR ธนาคารเรียบร้อย — กด "บันทึกการตั้งค่า" เพื่อยืนยัน',
          'ກວດສອບ QR ທະນາຄານຮຽບຮ້ອຍ — ກົດ "ບັນທຶກການຕັ້ງຄ່າ" ເພື່ອຢືນຢັນ',
          'Bank QR verified — click Save changes to apply'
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
          'บันทึกข้อมูลร้าน ภาษา ภาษี และระบบรับเงินเรียบร้อยแล้ว',
          'ບັນທຶກຂໍ້ມູນຮ້ານ, ພາສາ, ອາກອນ ແລະ ລະບົບຮັບເງິນຮຽບຮ້ອຍແລ້ວ',
          'Store details, tax, and payment settings saved'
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
          `สร้างรหัสเชื่อมต่อเครื่องเสริมแล้ว: ${res.pairingPin}`,
          `ສ້າງລະຫັດເຊື່ອມຕໍ່ເຄື່ອງເສີມແລ້ວ: ${res.pairingPin}`,
          `Generated pairing PIN for additional device: ${res.pairingPin}`
        ),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const visibleCategories = useMemo(
    () =>
      SETTINGS_CATEGORIES.filter(
        (cat) => cat.id !== 'qr_nfc' || bootstrap.featureFlags.enableGuestQrOrdering
      ),
    [bootstrap.featureFlags.enableGuestQrOrdering]
  );

  useEffect(() => {
    if (!bootstrap.featureFlags.enableGuestQrOrdering && activeCategory === 'qr_nfc') {
      setActiveCategory('store_profile');
    }
  }, [activeCategory, bootstrap.featureFlags.enableGuestQrOrdering]);

  // Search filtering across all Google Settings cards
  const trimmedSearch = settingsSearch.trim().toLowerCase();
  const isSearching = trimmedSearch.length > 0;

  const visibleSectionKeys = useMemo<SettingsSectionKey[]>(() => {
    const ownerOnlyKeys: ReadonlySet<SettingsSectionKey> = new Set([
      'wizard_recovery',
      'hil_simulation',
    ]);
    const available = SETTINGS_SEARCH_INDEX.filter(
      (entry) =>
        (isOwner || !ownerOnlyKeys.has(entry.key)) &&
        (entry.key !== 'qr_ordering' || bootstrap.featureFlags.enableGuestQrOrdering)
    );
    if (!isSearching) {
      return available
        .filter((entry) => entry.category === activeCategory)
        .map((entry) => entry.key);
    }
    const tokens = trimmedSearch.split(/\s+/).filter(Boolean);
    return available
      .filter((entry) => {
        const catDef = visibleCategories.find((c) => c.id === entry.category);
        const catLabel = catDef ? t(catDef.labelKey).toLowerCase() : '';
        const haystack = `${getSettingsSearchHaystack(entry.key, {
          enableScaleBarcodeParser: bootstrap.featureFlags.enableScaleBarcodeParser,
        })} ${catLabel}`;
        return tokens.every((tok) => haystack.includes(tok));
      })
      .map((entry) => entry.key);
  }, [
    activeCategory,
    bootstrap.featureFlags.enableGuestQrOrdering,
    bootstrap.featureFlags.enableScaleBarcodeParser,
    isOwner,
    isSearching,
    t,
    trimmedSearch,
    visibleCategories,
  ]);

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
              'ประเภทร้านค้าและรูปแบบหน้าขาย',
              'ປະເພດຮ້ານຄ້າ ແລະ ຮູບແບບໜ້າຂາຍ',
              'Store Type & Register Layout'
            )}
            description={pick(
              'สลับรูปแบบหน้าจอขายได้ตลอดเวลา โดยข้อมูลสินค้าและประวัติยอดขายเดิมทั้งหมดไม่สูญหาย',
              'ສະຫຼັບຮູບແບບໜ້າຈໍຂາຍໄດ້ຕະຫຼອດເວລາ ໂດຍຂໍ້ມູນສິນຄ້າ ແລະ ປະຫວັດຍອດຂາຍເດີມທັງໝົດບໍ່ສູນຫາຍ',
              'Switch your register layout anytime without losing products or sales history'
            )}
            headerBadge={ownerLockBadge}
          >
            <div className="p-5 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
              {[
                {
                  id: 'RETAIL' as const,
                  title: pick(
                    'ร้านค้าปลีก / มินิมาร์ท',
                    'ຮ້ານຂາຍຍ່ອຍ / ມິນິມາດ',
                    'Retail / Minimart'
                  ),
                  desc: pick(
                    'เน้นยิงบาร์โค้ดไวและชั่งน้ำหนักสินค้า ซ่อนหน้าจอครัวและเมนูสูตรอาหารให้หน้าจอโล่ง',
                    'ເນັ້ນຍິງບາໂຄດໄວ ແລະ ຊັ່ງນ້ຳໜັກສິນຄ້າ ເຊື່ອງໜ້າຈໍຄົວ ແລະ ເມນູສູດອາຫານໃຫ້ໜ້າຈໍໂລ່ງ',
                    'Fast barcode scanning & weighted items; hides kitchen screen and recipes'
                  ),
                },
                {
                  id: 'HOSPITALITY' as const,
                  title: pick(
                    'คาเฟ่ / ร้านอาหาร',
                    'ຄາເຟ່ / ຮ້ານອາຫານ',
                    'Café / Restaurant'
                  ),
                  desc: pick(
                    'เน้นปุ่มเมนูภาพใหญ่ เลือกระดับความหวาน/ท็อปปิ้ง ตัดสต็อกตามสูตร และส่งออเดอร์เข้าครัว',
                    'ເນັ້ນປຸ່ມເມນູພາບໃຫຍ່ ເລືອກຄວາມຫວານ/ທັອບປິ້ງ ຕັດສະຕັອກຕາມສູດ ແລະ ສົ່ງອໍເດີເຂົ້າຄົວ',
                    'Visual menu tiles, add-ons, automatic recipe deductions & kitchen display'
                  ),
                },
                {
                  id: 'HYBRID' as const,
                  title: pick(
                    'ร้านผสมครบวงจร',
                    'ຮ້ານປະສົມຄົບວົງຈອນ',
                    'All-in-One (Retail + Café)'
                  ),
                  desc: pick(
                    'รวมค้าปลีก + คาเฟ่/ร้านอาหาร สลับหน้าขายได้ทั้งแบบยิงบาร์โค้ดและแบบปุ่มภาพเมนูในคลิกเดียว',
                    'ລວມຂາຍຍ່ອຍ + ຄາເຟ່/ຮ້ານອາຫານ ສະຫຼັບໜ້າຂາຍໄດ້ທັງແບບຍິງບາໂຄດ ແລະ ປຸ່ມພາບເມນູໃນຄລິກດຽວ',
                    'Combines Retail & Café/Restaurant — toggle between barcode scan and visual menu in one click'
                  ),
                },
                {
                  id: 'CONSTRUCTION' as const,
                  title: pick(
                    'ร้านวัสดุก่อสร้าง / ฮาร์ดแวร์',
                    'ຮ້ານວັດສະດຸກໍ່ສ້າງ / ຮາດແວ',
                    'Construction & Hardware'
                  ),
                  desc: pick(
                    'ครบเครื่องงานวัสดุ: หลายหน่วยขาย (พาเลท/มัด/ถุง), ราคาช่าง 3 ระดับ, ใบเสนอราคา, ทยอยส่งของ, ลูกหนี้เครดิต AR, จอลานวัสดุ และพิมพ์ฟอร์ม A4',
                    'ຄົບເຄື່ອງງານວັດສະດຸ: ຫຼາຍໜ່ວຍຂາຍ, ລາຄາຊ່າງ 3 ລະດັບ, ໃບສະເໜີລາຄາ, ທະຍອຍສົ່ງ, ລູກໜີ້ເຄຣດິດ AR, ຈໍລານວັດສະດຸ ແລະ ພິມຟອມ A4',
                    'Full materials suite: Multi-UOM packs, 3-tier contractor pricing, quotes, partial deliveries, Credit AR, Yard Picking & A4 forms'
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
                    className={`flex flex-col justify-start rounded-xl border p-4 text-left disabled:opacity-60 ${UI_INTERACTION.focusButton} ${
                      active
                        ? 'border-primary bg-primary-soft/55 ring-1 ring-primary/25'
                        : 'border-hairline bg-canvas hover:border-primary/60 hover:bg-surface-1/60'
                    }`}
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="font-google-display text-sm font-semibold text-ink">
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
              'ข้อมูลร้านค้าและหัวใบเสร็จ',
              'ຂໍ້ມູນຮ້ານຄ້າ ແລະ ຫົວໃບບິນ',
              'Store Details & Receipt Header'
            )}
            description={pick(
              'ชื่อร้าน ที่อยู่ และเลขผู้เสียภาษีที่จะพิมพ์บนหัวใบเสร็จให้ลูกค้า',
              'ຊື່ຮ້ານ, ທີ່ຢູ່ ແລະ ເລກຜູ້ເສຍອາກອນທີ່ຈະພິມເທິງຫົວໃບບິນໃຫ້ລູກຄ້າ',
              'Store name, address, and tax info printed at the top of customer receipts'
            )}
            headerBadge={ownerLockBadge}
            footer={
              <button
                type="button"
                disabled={busy || !isOwner}
                onClick={() => void handleSaveStoreSettings()}
                className={`h-[42px] rounded-full bg-primary px-6 font-google-display text-xs font-semibold tracking-[0.2px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
              >
                {t('set.saveFiscal')}
              </button>
            }
          >
            <SettingsRow
              labelFor={`${uid}-store-name`}
              label={pick('ชื่อร้านค้าบนหัวใบเสร็จ', 'ຊື່ຮ້ານຄ້າເທິງຫົວໃບບິນ', 'Store name on receipt')}
              control={
                <input
                  id={`${uid}-store-name`}
                  type="text"
                  disabled={!isOwner}
                  value={storeName}
                  onChange={(e) => setStoreName(e.target.value)}
                  className={`h-10 w-full sm:w-[300px] rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink disabled:bg-surface-1 disabled:text-ink-muted ${UI_INTERACTION.focusControl}`}
                />
              }
            />
            <SettingsRow
              labelFor={`${uid}-store-address`}
              label={pick(
                'ที่อยู่ร้านค้า (พิมพ์บนใบเสร็จ)',
                'ທີ່ຢູ່ຮ້ານຄ້າ (ພິມເທິງໃບບິນ)',
                'Store address (printed on receipt)'
              )}
              control={
                <input
                  id={`${uid}-store-address`}
                  type="text"
                  disabled={!isOwner}
                  placeholder={
                    countryCode === 'LA'
                      ? pick('บ้าน / เมือง / แขวง', 'ບ້ານ / ເມືອງ / ແຂວງ', 'Village / District / Province')
                      : pick('ที่อยู่ร้าน (ไม่บังคับ)', 'ທີ່ຢູ່ຮ້ານ (ບໍ່ບັງຄັບ)', 'Store address (optional)')
                  }
                  value={storeAddress}
                  onChange={(e) => setStoreAddress(e.target.value)}
                  className={`h-10 w-full sm:w-[300px] rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink placeholder:text-ink-muted disabled:bg-surface-1 disabled:text-ink-muted ${UI_INTERACTION.focusControl}`}
                />
              }
            />
            <SettingsRow
              labelFor={`${uid}-tax-id`}
              label={
                countryCode === 'LA'
                  ? pick('เลขประจำตัวผู้เสียภาษี (ถ้ามี)', 'ເລກປະຈຳຕົວຜູ້ເສຍອາກອນ (TIN)', 'Tax ID (TIN)')
                  : pick('เลขประจำตัวผู้เสียภาษี 13 หลัก', 'ເລກປະຈຳຕົວຜູ້ເສຍອາກອນ 13 ຫຼັກ', 'Thai Tax ID (13 digits)')
              }
              control={
                <input
                  id={`${uid}-tax-id`}
                  type="text"
                  disabled={!isOwner}
                  value={taxId}
                  onChange={(e) => setTaxId(e.target.value)}
                  className={`h-10 w-full sm:w-[260px] rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink tabular-nums-google disabled:bg-surface-1 disabled:text-ink-muted ${UI_INTERACTION.focusControl}`}
                />
              }
            />
            <SettingsRow
              labelFor={`${uid}-rd-reg`}
              label={
                countryCode === 'LA'
                  ? pick('รหัสเครื่องเก็บเงิน / TaxRIS (ถ้ามี)', 'ລະຫັດເຄື່ອງເກັບເງິນ / TaxRIS (ຖ້າມີ)', 'Register / TaxRIS ID (optional)')
                  : pick('รหัสเครื่องเก็บเงิน (ถ้ามี)', 'ລະຫັດເຄື່ອງເກັບເງິນ (ຖ້າມີ)', 'Register ID (optional)')
              }
              control={
                <input
                  id={`${uid}-rd-reg`}
                  type="text"
                  disabled={!isOwner}
                  value={rdPosRegNo}
                  onChange={(e) => setRdPosRegNo(e.target.value)}
                  className={`h-10 w-full sm:w-[260px] rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink tabular-nums-google disabled:bg-surface-1 disabled:text-ink-muted ${UI_INTERACTION.focusControl}`}
                />
              }
            />
            {countryCode === 'TH' && (
              <SettingsRow
                labelFor={`${uid}-branch-code`}
                label={pick(
                  'รหัสสาขา (00000 = สำนักงานใหญ่)',
                  'ລະຫັດສາຂາ (00000 = ສຳນັກງານໃຫຍ່)',
                  'Branch code (00000 = HQ)'
                )}
                control={
                  <input
                    id={`${uid}-branch-code`}
                    type="text"
                    disabled={!isOwner}
                    value={branchCode}
                    onChange={(e) => setBranchCode(e.target.value)}
                    className={`h-10 w-full sm:w-[200px] rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink tabular-nums-google disabled:bg-surface-1 disabled:text-ink-muted ${UI_INTERACTION.focusControl}`}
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
              'เลือกประเทศ สกุลเงิน และภาษาที่แสดงบนหน้าจอและใบเสร็จของร้าน',
              'ເລືອກປະເທດ, ສະກຸນເງິນ ແລະ ພາສາທີ່ສະແດງເທິງໜ້າຈໍ ແລະ ໃບບິນຂອງຮ້ານ',
              'Choose store country, currency, screen language, and receipt language'
            )}
            headerBadge={ownerLockBadge}
          >
            <SettingsRow
              label={pick(
                'ประเทศและสกุลเงินหลักของร้าน',
                'ປະເທດ ແລະ ສະກຸນເງິນຫຼັກຂອງຮ້ານ',
                'Store country & currency'
              )}
              description={pick(
                'ปรับอัตราภาษี สกุลเงิน และรูปแบบใบเสร็จให้ตรงกับประเทศที่เลือกโดยอัตโนมัติ',
                'ປັບອັດຕາອາກອນ, ສະກຸນເງິນ ແລະ ຮູບແບບໃບບິນໃຫ້ຕົງກັບປະເທດທີ່ເລືອກໂດຍອັດຕະໂນມັດ',
                'Automatically adjusts tax rules, currency, and receipt format'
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
                      className={`h-11 rounded-xl border px-4 text-left font-google-display text-xs font-medium flex items-center justify-between gap-2 disabled:opacity-60 ${UI_INTERACTION.focusButton} ${
                        countryCode === code
                          ? 'border-primary bg-primary-soft text-primary-dark'
                          : 'border-hairline bg-canvas text-ink-soft hover:border-primary'
                      }`}
                    >
                      <span>
                        {code === 'TH'
                          ? pick(
                              'ประเทศไทย · บาท (฿)',
                              'ປະເທດໄທ · ບາດ (฿)',
                              'Thailand · THB (฿)'
                            )
                          : pick(
                              'สปป.ลาว · กีบ (₭)',
                              'ສປປ.ລາວ · ກີບ (₭)',
                              'Lao PDR · LAK (₭)'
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
              label={pick('ภาษาบนหน้าจอโปรแกรม', 'ພາສາເທິງໜ້າຈໍໂປຣແກຣມ', 'App display language')}
              control={
                <select
                  id={`${uid}-ui-locale`}
                  disabled={!isOwner}
                  value={uiLocale}
                  onChange={(e) => setUiLocale(e.target.value as LocaleCode)}
                  className={`h-10 w-full sm:w-[240px] rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink ${UI_INTERACTION.focusSelect}`}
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
                'ภาษาที่พิมพ์บนใบเสร็จ',
                'ພາສາທີ່ພິມເທິງໃບບິນ',
                'Printed receipt language'
              )}
              control={
                <select
                  id={`${uid}-receipt-locale`}
                  disabled={!isOwner}
                  value={receiptLocale}
                  onChange={(e) => setReceiptLocale(e.target.value as LocaleCode)}
                  className={`h-10 w-full sm:w-[240px] rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink ${UI_INTERACTION.focusSelect}`}
                >
                  <option value="lo">ພາສາລາວ (Lao)</option>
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
            title={
              bootstrap.featureFlags.enableScaleBarcodeParser
                ? pick(
                    'ภาษี VAT, การปัดเศษเงินสด และตราชั่ง',
                    'ອາກອນ ອມພ (VAT), ການປັດເສດເງິນສົດ ແລະ ຊິງຊັ່ງ',
                    'VAT, Cash Rounding & Scale Barcode'
                  )
                : pick(
                    'ภาษี VAT และการปัดเศษเงินสด',
                    'ອາກອນ ອມພ (VAT) ແລະ ການປັດເສດເງິນສົດ',
                    'VAT & Cash Rounding'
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
                  className={`h-10 w-full sm:w-[280px] rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink disabled:bg-surface-1 ${UI_INTERACTION.focusSelect}`}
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
                      className={`h-10 w-full sm:w-[280px] rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink disabled:bg-surface-1 ${UI_INTERACTION.focusSelect}`}
                    >
                      <option value={0}>{t('set.cashRounding.0')}</option>
                      <option value={500}>{t('set.cashRounding.500')}</option>
                      <option value={1000}>{t('set.cashRounding.1000')}</option>
                    </select>
                  }
                />
                {bootstrap.featureFlags.enableScaleBarcodeParser && (
                  <SettingsRow
                    labelFor={`${uid}-scale-mult`}
                    label={t('set.scaleMultLabel')}
                    control={
                      <select
                        id={`${uid}-scale-mult`}
                        disabled={!isOwner}
                        value={scalePriceEmbeddedMultiplier}
                        onChange={(e) => setScalePriceEmbeddedMultiplier(Number(e.target.value))}
                        className={`h-10 w-full sm:w-[280px] rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink disabled:bg-surface-1 ${UI_INTERACTION.focusSelect}`}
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
                )}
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
                    'รับโอนเงินผ่านพร้อมเพย์ (PromptPay QR)',
                    'ຮັບໂອນເງິນຜ່ານ PromptPay QR',
                    'PromptPay QR Payments'
                  )
            }
            headerBadge={ownerLockBadge}
            footer={
              <button
                type="button"
                disabled={busy || !isOwner}
                onClick={() => void handleSaveStoreSettings()}
                className={`h-[42px] rounded-full bg-primary px-6 font-google-display text-xs font-semibold tracking-[0.2px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
              >
                {t('set.saveFiscal')}
              </button>
            }
          >
            {countryCode === 'TH' ? (
              <SettingsRow
                labelFor={`${uid}-promptpay`}
                label={pick(
                  'เบอร์มือถือ / เลขประจำตัวผู้เสียภาษีรับเงินพร้อมเพย์',
                  'ເບີໂທ / ເລກນິຕິບຸກຄົນຮັບເງິນ PromptPay',
                  'PromptPay mobile number or Tax ID'
                )}
                control={
                  <input
                    id={`${uid}-promptpay`}
                    type="text"
                    disabled={!isOwner}
                    value={promptPayId}
                    onChange={(e) => setPromptPayId(e.target.value)}
                    className={`h-10 w-full sm:w-[280px] rounded-xl border border-primary/60 bg-canvas px-3 text-xs font-medium text-ink tabular-nums-google disabled:bg-surface-1 disabled:text-ink-muted ${UI_INTERACTION.focusControl}`}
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
                      className={`h-10 w-full sm:w-[300px] rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink disabled:bg-surface-1 ${UI_INTERACTION.focusSelect}`}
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
                  label={pick(
                    'ข้อความจากป้าย QR รับเงินของร้าน',
                    'ຂໍ້ຄວາມຈາກປ້າຍ QR ຮັບເງິນຂອງຮ້ານ',
                    'Store bank QR text'
                  )}
                  description={pick(
                    'วางข้อความที่สแกนได้จากป้าย QR ร้าน เพื่อให้เครื่องสร้าง QR พร้อมยอดเงินอัตโนมัติ',
                    'ວາງຂໍ້ຄວາມທີ່ສະແກນໄດ້ຈາກປ້າຍ QR ຮ້ານ ເພື່ອໃຫ້ເຄື່ອງສ້າງ QR ພ້ອມຍອດເງິນອັດຕະໂນມັດ',
                    'Paste the scanned text from your bank QR standee to generate exact-amount QR codes'
                  )}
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
                          className={`h-10 flex-1 rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink font-mono-num disabled:bg-surface-1 ${UI_INTERACTION.focusControl}`}
                        />
                        <div className="flex flex-wrap gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={busy || !isOwner}
                            onClick={() => void handleValidateOrSampleLaoQr(true)}
                            className={`h-10 rounded-full border border-hairline bg-canvas px-3.5 text-xs font-medium text-primary hover:border-primary ${UI_INTERACTION.focusButton}`}
                          >
                            {pick('สร้าง QR ตัวอย่าง', 'ສ້າງ QR ຕົວຢ່າງ', 'Sample QR')}
                          </button>
                          <button
                            type="button"
                            disabled={busy || !isOwner || !laoQrStaticTemplate.trim()}
                            onClick={() => void handleValidateOrSampleLaoQr(false)}
                            className={`h-10 rounded-full border border-primary bg-primary-soft px-4 text-xs font-medium text-primary-dark hover:bg-primary hover:text-white disabled:opacity-45 ${UI_INTERACTION.focusButton}`}
                          >
                            {pick('ทดสอบ QR', 'ທົດສອບ QR', 'Test QR')}
                          </button>
                        </div>
                      </div>
                      {laoQrPreviewUrl && (
                        <div className="flex items-center gap-3 rounded-xl border border-hairline bg-surface-1 p-3">
                          <img
                            src={laoQrPreviewUrl}
                            alt="LAOQR Preview"
                            className="h-16 w-16 rounded-lg border border-hairline bg-white p-1 shrink-0"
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
                  ? `${pick('ตัวอย่าง:', 'ຕົວຢ່າງ:', 'Preview:')} ฿100 = ${(Math.max(1, Number(fxThbRateInput || 640)) * 100).toLocaleString('en-US')} ₭ · $20 = ${(Math.max(1, Number(fxUsdRateInput || 21500)) * 20).toLocaleString('en-US')} ₭`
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
                  className={`h-10 w-full sm:w-[200px] rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink tabular-nums-google disabled:bg-surface-1 disabled:text-ink-muted ${UI_INTERACTION.focusControl}`}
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
                  className={`h-10 w-full sm:w-[200px] rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink tabular-nums-google disabled:bg-surface-1 disabled:text-ink-muted ${UI_INTERACTION.focusControl}`}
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
              'เครื่องพิมพ์ใบเสร็จและลิ้นชักเก็บเงิน',
              'ເຄື່ອງພິມໃບບິນ ແລະ ລິ້ນຊັກເກັບເງິນ',
              'Receipt Printer & Cash Drawer'
            )}
            description={pick(
              'รองรับเครื่องพิมพ์ความร้อนทุกยี่ห้อ พิมพ์ภาษาไทย ลาว และอังกฤษได้คมชัด พร้อมเปิดลิ้นชักอัตโนมัติ',
              'ຮອງຮັບເຄື່ອງພິມຄວາມຮ້ອນທຸກຍີ່ຫໍ້ ພິມພາສາລາວ, ໄທ ແລະ ອັງກິດໄດ້ຄົມຊັດ ພ້ອມເປີດລິ້ນຊັກອັດຕະໂນມັດ',
              'Works with standard thermal receipt printers in Lao, Thai & English with automatic cash drawer opening'
            )}
            footer={
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleTestKickDrawer()}
                  className={`h-[40px] rounded-full border border-hairline bg-canvas px-4 font-google-display text-xs font-medium text-primary hover:border-primary hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
                >
                  {pick('ทดสอบเปิดลิ้นชักเก็บเงิน', 'ທົດສອບເປີດລິ້ນຊັກເກັບເງິນ', 'Test Cash Drawer')}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSavePrinterHardware()}
                  className={`h-[40px] rounded-full bg-primary px-5 font-google-display text-xs font-semibold tracking-[0.2px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                >
                  {pick('บันทึกตั้งค่าเครื่องพิมพ์', 'ບັນທຶກຕັ້ງຄ່າເຄື່ອງພິມ', 'Save Printer Settings')}
                </button>
              </>
            }
          >
            <SettingsRow
              labelFor={`${uid}-prn-mode`}
              label={pick('วิธีเชื่อมต่อเครื่องพิมพ์', 'ວິທີເຊື່ອມຕໍ່ເຄື່ອງພິມ', 'Printer connection type')}
              control={
                <select
                  id={`${uid}-prn-mode`}
                  value={prnMode}
                  onChange={(e) => setPrnMode(e.target.value as PrinterTransportMode)}
                  className={`h-10 w-full sm:w-[280px] rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink ${UI_INTERACTION.focusSelect}`}
                >
                  <option value="SIMULATED_MEMORY">
                    {pick('ยังไม่มีเครื่องพิมพ์ (ดูใบเสร็จบนหน้าจอ)', 'ຍັງບໍ່ມີເຄື່ອງພິມ (ເບິ່ງເທິງໜ້າຈໍ)', 'No printer yet (On-screen preview)')}
                  </option>
                  <option value="WINDOWS_RAW_USB">
                    {pick('เครื่องพิมพ์เสียบสาย USB', 'ເຄື່ອງພິມສຽບສາຍ USB', 'USB Receipt Printer')}
                  </option>
                  <option value="LAN_TCP_9100">
                    {pick('เครื่องพิมพ์ต่อสายแลน / Wi-Fi (IP)', 'ເຄື່ອງພິມຕໍ່ສາຍແລນ / Wi-Fi (IP)', 'Network Printer (LAN / Wi-Fi)')}
                  </option>
                  <option value="BROWSER_PRINT_DIALOG">
                    {pick('เครื่องพิมพ์ทั่วไปของ Windows', 'ເຄື່ອງພິມທົ່ວໄປຂອງ Windows', 'Standard Windows Printer')}
                  </option>
                </select>
              }
            />
            {prnMode === 'LAN_TCP_9100' && (
              <SettingsRow
                labelFor={`${uid}-prn-host`}
                label={pick('หมายเลข IP และพอร์ตเครื่องพิมพ์', 'ໝາຍເລກ IP ແລະ ພອດເຄື່ອງພິມ', 'Printer IP & Port')}
                control={
                  <div className="flex gap-2 w-full sm:w-[280px]">
                    <input
                      id={`${uid}-prn-host`}
                      type="text"
                      value={prnHost}
                      onChange={(e) => setPrnHost(e.target.value)}
                      placeholder="192.168.1.100"
                      className={`h-10 flex-1 min-w-0 rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
                    />
                    <input
                      id={`${uid}-prn-port`}
                      type="text"
                      aria-label={pick('พอร์ตเครื่องพิมพ์', 'ພອດເຄື່ອງພິມ', 'Printer Port')}
                      value={prnPort}
                      onChange={(e) => setPrnPort(e.target.value)}
                      className={`h-10 w-20 rounded-xl border border-hairline bg-canvas px-2 text-center text-xs text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
                    />
                  </div>
                }
              />
            )}
            {prnMode === 'WINDOWS_RAW_USB' && (
              <SettingsRow
                labelFor={`${uid}-prn-win`}
                label={pick('เลือกชื่อเครื่องพิมพ์ USB', 'ເລືອກຊື່ເຄື່ອງພິມ USB', 'Select USB Printer')}
                control={
                  winPrinters.length > 0 ? (
                    <select
                      id={`${uid}-prn-win`}
                      value={prnWinName}
                      onChange={(e) => setPrnWinName(e.target.value)}
                      className={`h-10 w-full sm:w-[280px] rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink ${UI_INTERACTION.focusSelect}`}
                    >
                      <option value="">
                        {pick('-- เลือกเครื่องพิมพ์ --', '-- ເລືອກເຄື່ອງພິມ --', '-- Select Printer --')}
                      </option>
                      {winPrinters.map((p) => (
                        <option key={p.name} value={p.name}>
                          {p.name}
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
                      className={`h-10 w-full sm:w-[280px] rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink placeholder:text-ink-muted ${UI_INTERACTION.focusControl}`}
                    />
                  )
                }
              />
            )}
            <SettingsRow
              labelFor={`${uid}-prn-width`}
              label={pick('ขนาดกระดาษใบเสร็จ', 'ຂະໜາດກະດາດໃບບິນ', 'Receipt paper width')}
              control={
                <select
                  id={`${uid}-prn-width`}
                  value={prnWidthMm}
                  onChange={(e) => setPrnWidthMm(Number(e.target.value) === 58 ? 58 : 80)}
                  className={`h-10 w-full sm:w-[280px] rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink ${UI_INTERACTION.focusSelect}`}
                >
                  <option value={80}>
                    {pick('กว้าง 80 มม. (ขนาดมาตรฐานทั่วไป)', 'ກວ້າງ 80 ມມ. (ຂະໜາດມາດຕະຖານທົ່ວໄປ)', '80 mm (Standard)')}
                  </option>
                  <option value={58}>
                    {pick('กว้าง 58 มม. (ขนาดเล็ก / พกพา)', 'ກວ້າງ 58 ມມ. (ຂະໜາດນ້ອຍ / ພົກພາ)', '58 mm (Compact)')}
                  </option>
                </select>
              }
            />
            <SettingsRow
              labelId={`${uid}-prn-drawer-label`}
              label={pick('เปิดลิ้นชักเก็บเงินอัตโนมัติเมื่อรับเงินสด', 'ເປີດລິ້ນຊັກເກັບເງິນອັດຕະໂນມັດເມື່ອຮັບເງິນສົດ', 'Auto-open cash drawer on cash sales')}
              description={pick(
                'ลิ้นชักจะเด้งเปิดเองทันทีที่กดรับชำระเงินสด',
                'ລິ້ນຊັກຈະເປີດເອງທັນທີທີ່ກົດຮັບຊຳລະເງິນສົດ',
                'Automatically opens the cash drawer right after a cash payment'
              )}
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
              'เครื่องพิมพ์สติกเกอร์บาร์โค้ดและป้ายราคา',
              'ເຄື່ອງພິມສະຕິກເກີບາໂຄດ ແລະ ປ້າຍລາຄາ',
              'Barcode & Price Sticker Printer'
            )}
            description={pick(
              'ตั้งค่าเริ่มต้นสำหรับสั่งพิมพ์ป้ายบาร์โค้ดแปะสินค้าจากหน้าคลังสินค้า',
              'ຕັ້ງຄ່າເລີ່ມຕົ້ນສຳລັບສັ່ງພິມປ້າຍບາໂຄດຕິດສິນຄ້າຈາກໜ້າສາງສິນຄ້າ',
              'Default printer settings for printing product barcode stickers from Inventory'
            )}
            footer={
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSaveBarcodeLabelConfig()}
                className={`h-[40px] rounded-full bg-primary px-5 font-google-display text-xs font-semibold tracking-[0.2px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
              >
                {pick('บันทึกตั้งค่าเครื่องพิมพ์บาร์โค้ด', 'ບັນທຶກຕັ້ງຄ່າເຄື່ອງພິມບາໂຄດ', 'Save Label Printer')}
              </button>
            }
          >
            <SettingsRow
              labelFor={`${uid}-set-lbl-mode`}
              label={pick('ประเภทเครื่องพิมพ์สติกเกอร์', 'ປະເພດເຄື່ອງພິມສະຕິກເກີ', 'Label printer type')}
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
                  className={`h-10 w-full sm:w-[300px] rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink ${UI_INTERACTION.focusSelect}`}
                >
                  <option value="A4_SHEET">
                    {pick('กระดาษสติกเกอร์ A4 (เครื่องพิมพ์เอกสารทั่วไป)', 'ກະດາດສະຕິກເກີ A4 (ເຄື່ອງພິມເອກະສານທົ່ວໄປ)', 'A4 Sticker Sheet (Office Printer)')}
                  </option>
                  <option value="THERMAL_LABEL_DIALOG">
                    {pick('เครื่องพิมพ์สติกเกอร์ผ่าน Windows', 'ເຄື່ອງພິມສະຕິກເກີຜ່ານ Windows', 'Thermal Label Printer (Windows)')}
                  </option>
                  <option value="TSPL_RAW_USB">
                    {pick('เครื่องพิมพ์สติกเกอร์สาย USB (Xprinter / TSC / Gprinter)', 'ເຄື່ອງພິມສະຕິກເກີ USB (Xprinter / TSC)', 'USB Sticker Printer (Xprinter / TSC)')}
                  </option>
                  <option value="TSPL_LAN_9100">
                    {pick('เครื่องพิมพ์สติกเกอร์สายแลน (Xprinter / TSC)', 'ເຄື່ອງພິມສະຕິກເກີ LAN (Xprinter / TSC)', 'LAN Sticker Printer (Xprinter / TSC)')}
                  </option>
                  <option value="ZPL_RAW_USB">
                    {pick('เครื่องพิมพ์สติกเกอร์ Zebra (สาย USB)', 'ເຄື່ອງພິມສະຕິກເກີ Zebra (USB)', 'Zebra Sticker Printer (USB)')}
                  </option>
                  <option value="ZPL_LAN_9100">
                    {pick('เครื่องพิมพ์สติกเกอร์ Zebra (สายแลน)', 'ເຄື່ອງພິມສະຕິກເກີ Zebra (LAN)', 'Zebra Sticker Printer (LAN)')}
                  </option>
                  <option value="ESCPOS_RECEIPT_PRINTER">
                    {pick('พิมพ์ผ่านเครื่องพิมพ์ใบเสร็จ (80 มม. / 58 มม.)', 'ພິມຜ່ານເຄື່ອງພິມໃບບິນ (80 ມມ. / 58 ມມ.)', 'Print on Receipt Printer (80mm / 58mm)')}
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
                  className={`h-10 w-full sm:w-[300px] rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink ${UI_INTERACTION.focusSelect}`}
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
                      className={`h-10 w-full sm:w-[300px] rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink ${UI_INTERACTION.focusSelect}`}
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
                      className={`h-10 w-full sm:w-[300px] rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink ${UI_INTERACTION.focusControl}`}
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
                      className={`h-10 flex-1 min-w-0 rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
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
                      className={`h-10 w-20 rounded-xl border border-hairline bg-canvas px-2 text-center text-xs text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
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
              'พนักงานและรหัสเข้าใช้งาน',
              'ພະນັກງານ ແລະ ລະຫັດເຂົ້າໃຊ້ງານ',
              'Staff & Login PINs'
            )}
            description={
              bootstrap.profile === 'RETAIL'
                ? pick(
                    'เพิ่มรายชื่อพนักงาน กำหนดหน้าที่ หรือตั้งรหัส PIN สำหรับแคชเชียร์ ผู้จัดการ และสต็อก',
                    'ເພີ່ມລາຍຊື່ພະນັກງານ, ກຳນົດໜ້າທີ່ ຫຼື ຕັ້ງລະຫັດ PIN ສຳລັບພະນັກງານຂາຍ, ຜູ້ຈັດການ ແລະ ສາງ',
                    'Add team members, assign roles, or update PINs for cashiers, managers, and stock staff'
                  )
                : bootstrap.profile === 'CONSTRUCTION'
                  ? pick(
                      'เพิ่มรายชื่อพนักงาน กำหนดหน้าที่ หรือตั้งรหัส PIN สำหรับแคชเชียร์ ผู้จัดการ คลังสินค้า และฝ่ายลานจัดวัสดุ',
                      'ເພີ່ມລາຍຊື່ພະນັກງານ, ກຳນົດໜ້າທີ່ ຫຼື ຕັ້ງລະຫັດ PIN ສຳລັບພະນັກງານຂາຍ, ຜູ້ຈັດການ, ສາງ ແລະ ຝ່າຍລານຈັດວັດສະດຸ',
                      'Add team members, assign roles, or update PINs for cashiers, managers, warehouse, and yard picking staff'
                    )
                  : pick(
                      'เพิ่มรายชื่อพนักงาน กำหนดหน้าที่ หรือตั้งรหัส PIN สำหรับแคชเชียร์ ผู้จัดการ สต็อก และห้องครัว',
                      'ເພີ່ມລາຍຊື່ພະນັກງານ, ກຳນົດໜ້າທີ່ ຫຼື ຕັ້ງລະຫັດ PIN ສຳລັບພະນັກງານຂາຍ, ຜູ້ຈັດການ, ສາງ ແລະ ຄົວ',
                      'Add team members, assign roles, or update PINs for cashiers, managers, stock, and kitchen staff'
                    )
            }
          >
            <div className="p-5 space-y-3 bg-surface-1/50">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
                <input
                  type="text"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-label={pick('ชื่อบัญชีพนักงาน', 'ຊື່ບັນຊີພະນັກງານ', 'Staff username')}
                  placeholder={pick('ชื่อบัญชี (เช่น cashier1)', 'ຊື່ບັນຊີ (ເຊັ່ນ cashier1)', 'Username (e.g. cashier1)')}
                  value={newUsername}
                  onChange={(e) => setNewUsername(e.target.value)}
                  className={`h-10 rounded-xl border border-hairline bg-canvas px-3 text-ink placeholder:text-ink-muted ${UI_INTERACTION.focusControl}`}
                />
                <input
                  type="text"
                  aria-label={pick('ชื่อพนักงาน', 'ຊື່ພະນັກງານ', 'Staff name')}
                  placeholder={pick('ชื่อพนักงาน', 'ຊື່ພະນັກງານ', 'Full name')}
                  value={newDisplayName}
                  onChange={(e) => setNewDisplayName(e.target.value)}
                  className={`h-10 rounded-xl border border-hairline bg-canvas px-3 text-ink placeholder:text-ink-muted ${UI_INTERACTION.focusControl}`}
                />
                <select
                  aria-label={pick('ตำแหน่งพนักงาน', 'ຕຳແໜ່ງພະນັກງານ', 'Staff role')}
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value as UserRole)}
                  className={`h-10 rounded-xl border border-hairline bg-canvas px-2.5 text-ink ${UI_INTERACTION.focusSelect}`}
                >
                  <option value="CASHIER">{getLocalizedRoleLabel('CASHIER', locale, bootstrap.profile)}</option>
                  <option value="MANAGER">{getLocalizedRoleLabel('MANAGER', locale, bootstrap.profile)}</option>
                  <option value="WAREHOUSE">{getLocalizedRoleLabel('WAREHOUSE', locale, bootstrap.profile)}</option>
                  {(bootstrap.featureFlags.enableKitchenDisplaySystem || newRole === 'KITCHEN') && (
                    <option value="KITCHEN">
                      {getLocalizedRoleLabel('KITCHEN', locale, bootstrap.profile)}
                    </option>
                  )}
                  {isOwner && (
                    <option value="OWNER">{getLocalizedRoleLabel('OWNER', locale, bootstrap.profile)}</option>
                  )}
                </select>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={8}
                  aria-label={pick('รหัส PIN 4 ถึง 8 หลัก', 'ລະຫັດ PIN 4 ເຖິງ 8 ຫຼັກ', 'Staff PIN (4-8 digits)')}
                  placeholder={pick('รหัส PIN (4–8 หลัก)', 'ລະຫັດ PIN (4–8 ຫຼັກ)', 'PIN (4-8 digits)')}
                  value={newPin}
                  onChange={(e) => setNewPin(sanitizePinInput(e.target.value))}
                  className={`h-10 rounded-xl border border-hairline bg-canvas px-3 text-ink placeholder:text-ink-muted tabular-nums-google ${UI_INTERACTION.focusControl}`}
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
                    className={`h-[40px] rounded-full border border-hairline bg-canvas px-4 font-google-display text-xs font-medium text-ink-muted hover:border-ink hover:text-ink ${UI_INTERACTION.focusButton}`}
                  >
                    {pick('ยกเลิกแก้ไข', 'ຍົກເລີກແກ້ໄຂ', 'Cancel Edit')}
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleCreateOrUpdateStaff()}
                  className={`h-[40px] rounded-full bg-primary px-5 font-google-display text-xs font-semibold tracking-[0.2px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                >
                  {editingStaffId
                    ? pick(
                        'บันทึกการแก้ไข',
                        'ບັນທຶກການແກ້ໄຂ',
                        'Save Changes'
                      )
                    : pick('+ เพิ่มพนักงานใหม่', '+ ເພີ່ມພະນັກງານໃໝ່', '+ Add Staff Member')}
                </button>
              </div>
            </div>

            {bootstrap.staffUsers.length === 0 ? (
              <div className="py-8 text-center text-xs text-ink-muted">
                {pick(
                  'ยังไม่มีรายชื่อพนักงานในระบบ',
                  'ຍັງບໍ່ມີລາຍຊື່ພະນັກງານໃນລະບົບ',
                  'No staff members added yet'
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
                    <span className="rounded-full border border-hairline bg-surface-1 px-2.5 py-0.5 text-[11px] font-medium text-primary-dark">
                      {getLocalizedRoleLabel(u.role, locale, bootstrap.profile)}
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
                        className={`rounded-full border border-hairline bg-canvas px-3 py-1.5 text-[11px] font-medium text-primary hover:border-primary hover:bg-primary-soft/40 ${UI_INTERACTION.focusButton}`}
                      >
                        {pick('แก้ไข / เปลี่ยน PIN', 'ແກ້ໄຂ / ປ່ຽນ PIN', 'Edit / PIN')}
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
              'ประวัติการใช้งานและการแก้ไขสำคัญ',
              'ປະຫວັດການໃຊ້ງານ ແລະ ການແກ້ໄຂສຳຄັນ',
              'Activity & Security History'
            )}
            description={pick(
              'บันทึกอัตโนมัติทุกครั้งที่มีการเปลี่ยนตั้งค่าร้าน ยกเลิกบิล หรือแก้ไขสิทธิ์พนักงาน (ไม่สามารถลบได้)',
              'ບັນທຶກອັດຕະໂນມັດທຸກຄັ້ງທີ່ມີການປ່ຽນຕັ້ງຄ່າຮ້ານ, ຍົກເລີກບິນ ຫຼື ແກ້ໄຂສິດພະນັກງານ (ບໍ່ສາມາດລຶບໄດ້)',
              'Automatically logs important store changes, voided bills, and staff edits (tamper-proof)'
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
              'สำรองข้อมูลร้านลงแฟลชไดรฟ์ (USB)',
              'ສຳຮອງຂໍ້ມູນຮ້ານລົງແຟລຊໄດຣຟ໌ (USB)',
              'Automatic USB Drive Backups'
            )}
            description={pick(
              'สำรองข้อมูลร้านแบบเข้ารหัสอัตโนมัติทุกครั้งที่ปิดกะ (เก็บย้อนหลัง 14 กะ) — แนะนำเสียบแฟลชไดรฟ์ไว้เพื่อความปลอดภัยสูงสุด',
              'ສຳຮອງຂໍ້ມູນຮ້ານແບບເຂົ້າລະຫັດອັດຕະໂນມັດທຸກຄັ້ງທີ່ປິດກະ (ເກັບຍ້ອນຫຼັງ 14 ກະ) — ແນະນຳສຽບແຟລຊໄດຣຟ໌ໄວ້',
              'Automatically saves encrypted backups every shift close (keeps last 14 shifts) — use an external USB drive for best safety'
            )}
            headerAction={
              <button
                type="button"
                disabled={scanningDrives}
                onClick={() => void handleScanUsbDrives()}
                className={`inline-flex h-9 items-center gap-1.5 rounded-full border border-hairline bg-canvas px-3.5 font-google-display text-xs font-medium text-primary hover:border-primary hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${scanningDrives ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>{pick('ค้นหาแฟลชไดรฟ์', 'ຄົ້ນຫາແຟລຊໄດຣຟ໌', 'Rescan Drives')}</span>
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
                      className={`h-[40px] rounded-full border border-hairline bg-canvas px-4 font-google-display text-xs font-medium text-ink-muted hover:border-ink hover:text-ink ${UI_INTERACTION.focusButton}`}
                    >
                      {pick('ใช้ค่าเริ่มต้น', 'ໃຊ້ຄ່າເລີ່ມຕົ້ນ', 'Reset Default')}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleSaveUsbBackupConfig()}
                      className={`h-[40px] rounded-full bg-primary px-5 font-google-display text-xs font-semibold text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                    >
                      {pick('บันทึกที่เก็บสำรอง', 'ບັນທຶກທີ່ເກັບສຳຮອງ', 'Save Backup Folder')}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRunUsbBackupNow()}
                  className={`h-[40px] rounded-full border border-primary bg-canvas px-5 font-google-display text-xs font-medium text-primary hover:bg-primary-soft/40 ${UI_INTERACTION.focusButton}`}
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
                'โฟลเดอร์เก็บไฟล์สำรองข้อมูล',
                'ໂຟນເດີເກັບໄຟລ໌ສຳຮອງຂໍ້ມູນ',
                'Backup destination folder'
              )}
              description={pick(
                'เว้นว่างเพื่อเก็บในโฟลเดอร์เริ่มต้นของเครื่อง',
                'ປະວ່າງເພື່ອເກັບໃນໂຟນເດີເລີ່ມຕົ້ນຂອງເຄື່ອງ',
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
                  className={`h-10 w-full rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink placeholder:text-ink-muted disabled:bg-surface-1 disabled:text-ink-muted ${UI_INTERACTION.focusControl}`}
                />
              }
            />

            <SettingsRow
              labelId={`${uid}-usb-mirror-label`}
              label={pick(
                'เก็บสำเนาสำรองไว้ในเครื่องด้วยเสมอหากไม่ได้เสียบแฟลชไดรฟ์',
                'ເກັບສຳເນົາສຳຮອງໄວ້ໃນເຄື່ອງນຳສະເໝີຫາກບໍ່ໄດ້ສຽບແຟລຊໄດຣຟ໌',
                'Keep a backup copy on this computer if USB drive is unplugged'
              )}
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
            profile={bootstrap.profile}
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
              'เชื่อมต่อหลายเครื่องในร้าน (Wi-Fi / LAN)',
              'ເຊື່ອມຕໍ່ຫຼາຍເຄື່ອງໃນຮ້ານ (Wi-Fi / LAN)',
              'Connect Multiple Devices in Store'
            )}
            description={
              bootstrap.profile === 'RETAIL'
                ? pick(
                    'เชื่อมเครื่องแคชเชียร์เสริมในวง Wi-Fi เดียวกันให้ข้อมูลตรงกันแบบเรียลไทม์',
                    'ເຊື່ອມເຄື່ອງແຄັດເຊຍເສີມໃນວົງ Wi-Fi ດຽວກັນໃຫ້ຂໍ້ມູນຕົງກັນແບບທັນທີ',
                    'Sync additional checkout registers over your local store Wi-Fi / LAN'
                  )
                : bootstrap.profile === 'CONSTRUCTION'
                  ? pick(
                      'เชื่อมเครื่องแคชเชียร์เสริมหรือจอลานจัดวัสดุในวง Wi-Fi เดียวกันให้ข้อมูลตรงกันแบบเรียลไทม์',
                      'ເຊື່ອມເຄື່ອງແຄັດເຊຍເສີມ ຫຼື ຈໍລານຈັດວັດສະດຸໃນວົງ Wi-Fi ດຽວກັນໃຫ້ຂໍ້ມູນຕົງກັນແບບທັນທີ',
                      'Sync additional registers or yard picking displays over your local store Wi-Fi / LAN'
                    )
                  : pick(
                      'เชื่อมเครื่องแคชเชียร์เสริมหรือจอครัวในวง Wi-Fi เดียวกันให้ข้อมูลตรงกันแบบเรียลไทม์',
                      'ເຊື່ອມເຄື່ອງແຄັດເຊຍເສີມ ຫຼື ຈໍຄົວໃນວົງ Wi-Fi ດຽວກັນໃຫ້ຂໍ້ມູນຕົງກັນແບບທັນທີ',
                      'Sync additional registers or kitchen displays over your local store Wi-Fi / LAN'
                    )
            }
            footer={
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleOpenPairingPin()}
                className={`inline-flex h-[42px] items-center gap-2 rounded-full border border-hairline bg-canvas px-5 font-google-display text-xs font-medium text-primary hover:border-primary hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
              >
                <KeyRound className="h-4 w-4" aria-hidden="true" />
                <span>
                  {pick(
                    'สร้างรหัส 6 หลักเพื่อเชื่อมเครื่องเสริม',
                    'ສ້າງລະຫັດ 6 ຫຼັກເພື່ອເຊື່ອມເຄື່ອງເສີມ',
                    'Generate 6-Digit Device Pairing Code'
                  )}
                </span>
              </button>
            }
          >
            <SettingsRow
              label={pick('สถานะการเชื่อมต่อหลายเครื่อง', 'ສະຖານະການເຊື່ອມຕໍ່ຫຼາຍເຄື່ອງ', 'Multi-device status')}
              control={
                <span className="rounded-full border border-hairline bg-surface-1 px-3 py-1 text-xs font-medium text-ink">
                  {bootstrap.cluster.operatingMode === 'STANDALONE_IPC_ONLY'
                    ? pick('ใช้งานเครื่องเดียว', 'ໃຊ້ງານເຄື່ອງດຽວ', 'Single Device Mode')
                    : pick('เชื่อมต่อหลายเครื่องในร้าน', 'ເຊື່ອມຕໍ່ຫຼາຍເຄື່ອງໃນຮ້ານ', 'Multi-Device Connected')}
                </span>
              }
            />
            {pairingPinInfo && (
              <div className="p-5">
                <div className="rounded-xl bg-primary-soft p-5 text-center space-y-1.5">
                  <div className="text-xs text-ink-soft">
                    {bootstrap.profile === 'RETAIL'
                      ? pick(
                          'กรอกรหัส 6 หลักนี้บนเครื่องแคชเชียร์เสริม (ใช้ได้ครั้งเดียว)',
                          'ປ້ອນລະຫັດ 6 ຫຼັກນີ້ເທິງເຄື່ອງແຄັດເຊຍເສີມ (ໃຊ້ໄດ້ຄັ້ງດຽວ)',
                          'Enter this 6-digit code on your secondary register'
                        )
                      : bootstrap.profile === 'CONSTRUCTION'
                        ? pick(
                            'กรอกรหัส 6 หลักนี้บนเครื่องแคชเชียร์เสริมหรือจอลานจัดวัสดุ (ใช้ได้ครั้งเดียว)',
                            'ປ້ອນລະຫັດ 6 ຫຼັກນີ້ເທິງເຄື່ອງແຄັດເຊຍເສີມ ຫຼື ຈໍລານຈັດວັດສະດຸ (ໃຊ້ໄດ້ຄັ້ງດຽວ)',
                            'Enter this 6-digit code on your secondary register or yard display'
                          )
                        : pick(
                            'กรอกรหัส 6 หลักนี้บนเครื่องแคชเชียร์เสริมหรือจอครัว (ใช้ได้ครั้งเดียว)',
                            'ປ້ອນລະຫັດ 6 ຫຼັກນີ້ເທິງເຄື່ອງແຄັດເຊຍເສີມ ຫຼື ຈໍຄົວ (ໃຊ້ໄດ້ຄັ້ງດຽວ)',
                            'Enter this 6-digit code on your secondary terminal or kitchen display'
                          )}
                  </div>
                  <div className="font-google-display text-[36px] font-semibold tracking-widest text-ink tabular-nums-google">
                    {pairingPinInfo.pairingPin}
                  </div>
                </div>
              </div>
            )}
            <div className="px-5 py-3">
              <details className="rube-disclosure">
                <summary className="flex items-center justify-between gap-2 py-1 text-xs font-medium text-ink-muted hover:text-ink">
                  <span>{pick('รายละเอียดเชิงเทคนิค (สำหรับช่าง)', 'ລາຍລະອຽດເຕັກນິກ (ສຳລັບຊ່າງ)', 'Technical details (for IT)')}</span>
                  <ChevronDown className="rube-disclosure-chevron h-4 w-4 shrink-0" aria-hidden="true" />
                </summary>
                <div className="mt-2.5 space-y-1.5 rounded-xl bg-surface-1 p-3.5 text-[11px] text-ink-muted tabular-nums-google">
                  <div>Mode: {bootstrap.cluster.operatingMode}</div>
                  <div>
                    Node Role: {bootstrap.cluster.roleState} (epoch={bootstrap.cluster.currentEpoch})
                  </div>
                  <div>
                    IPC Reads / Writes: {bootstrap.cluster.ipcStats.readsRouted} /{' '}
                    {bootstrap.cluster.ipcStats.writesRouted}
                  </div>
                  {pairingPinInfo && (
                    <div className="break-all">
                      mDNS: _rube-pos._tcp.local. · {pairingPinInfo.mdnsRecords.join(' | ')}
                    </div>
                  )}
                </div>
              </details>
            </div>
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
              'ตั้งค่าร้านใหม่ & ดาวน์โหลดไฟล์กู้คืน',
              'ຕັ້ງຄ່າຮ້ານໃໝ່ & ດາວໂຫຼດໄຟລ໌ກູ້ຄືນ',
              'Store Setup Guide & Backup Recovery Key'
            )}
          >
            <SettingsRow
              label={pick(
                'เปิดหน้าช่วยตั้งค่าร้านใหม่ / สำรองไฟล์กู้คืนข้อมูล',
                'ເປີດໜ້າຊ່ວຍຕັ້ງຄ່າຮ້ານໃໝ່ / ສຳຮອງໄຟລ໌ກູ້ຄືນຂໍ້ມູນ',
                'Re-open Store Setup Guide / Export Recovery File'
              )}
              description={pick(
                'เหมาะสำหรับเปลี่ยนข้อมูลร้านทีละขั้นตอน หรือดาวน์โหลดไฟล์กู้คืนร้านค้าเก็บไว้ในแฟลชไดรฟ์',
                'ເໝາະສຳລັບປ່ຽນຂໍ້ມູນຮ້ານເປັນຂັ້ນຕອນ ຫຼື ດາວໂຫຼດໄຟລ໌ກູ້ຄືນຮ້ານຄ້າເກັບໄວ້ໃນແຟລຊໄດຣຟ໌',
                'Walk through store setup step by step or download a fresh copy of your store recovery file'
              )}
              control={
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleLaunchSetupWizard()}
                  className={`inline-flex h-[40px] items-center gap-2 rounded-full border border-hairline bg-canvas px-4 font-google-display text-xs font-medium text-primary hover:border-primary hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{pick('เปิดหน้าตั้งค่าร้าน', 'ເປີດໜ້າຕັ້ງຄ່າຮ້ານ', 'Open Setup Guide')}</span>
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
              'โหมดทดลองใช้งาน (สำหรับทดสอบระบบ)',
              'ໂໝດທົດລອງໃຊ້ງານ (ສຳລັບທົດສອບລະບົບ)',
              'Demo & Testing Tools'
            )}
          >
            <SettingsRow
              labelId={`${uid}-hil-toggle-label`}
              label={pick(
                'เปิดปุ่มจำลองอุปกรณ์หน้าร้าน (สำหรับทดสอบเท่านั้น)',
                'ເປີດປຸ່ມຈຳລອງອຸປະກອນໜ້າຮ້ານ (ສຳລັບທົດສອບເທົ່ານັ້ນ)',
                'Enable hardware testing & demo buttons'
              )}
              description={
                bootstrap.featureFlags.enableScaleBarcodeParser
                  ? pick(
                      'แนะนำให้ปิดไว้ขณะเปิดขายจริง เพื่อซ่อนปุ่มจำลองสลิปโอนเงิน ปุ่มจำลองเครื่องชั่ง และรหัสทดสอบ',
                      'ແນະນຳໃຫ້ປິດໄວ້ຂະນະເປີດຂາຍຈິງ ເພື່ອເຊື່ອງປຸ່ມຈຳລອງສະລິບໂອນເງິນ, ປຸ່ມຊິງຊັ່ງ ແລະ ລະຫັດທົດສອບ',
                      'Keep off during live sales to hide test slips, simulated scale triggers, and demo PINs'
                    )
                  : pick(
                      'แนะนำให้ปิดไว้ขณะเปิดขายจริง เพื่อซ่อนปุ่มจำลองสลิปโอนเงิน และรหัสทดสอบ',
                      'ແນະນຳໃຫ້ປິດໄວ້ຂະນະເປີດຂາຍຈິງ ເພື່ອເຊື່ອງປຸ່ມຈຳລອງສະລິບໂອນເງິນ ແລະ ລະຫັດທົດສອບ',
                      'Keep off during live sales to hide test slips and demo PINs'
                    )
              }
              control={
                <GoogleSwitch
                  checked={simulationModeEnabled}
                  ariaLabelledBy={`${uid}-hil-toggle-label`}
                  onChange={(next) => {
                    onToggleSimulationMode(next);
                    onToast(
                      next
                        ? pick(
                            'เปิดโหมดทดลองใช้งานแล้ว',
                            'ເປີດໂໝດທົດລອງໃຊ້ງານແລ້ວ',
                            'Demo & testing tools enabled'
                          )
                        : pick(
                            'ปิดโหมดทดลองแล้ว — กลับสู่โหมดขายหน้าร้านจริง',
                            'ປິດໂໝດທົດລອງແລ້ວ — ກັບສູ່ໂໝດຂາຍໜ້າຮ້ານຈິງ',
                            'Demo mode disabled — live store mode active'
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
              label="RUBE POS"
              description={pick(
                'ระบบขายหน้าร้านและจัดการสต็อก ทำงานได้แม้ไม่มีอินเทอร์เน็ต',
                'ລະບົບຂາຍໜ້າຮ້ານ ແລະ ຈັດການສະຕັອກ ເຮັດວຽກໄດ້ແມ້ບໍ່ມີອິນເຕີເນັດ',
                'Offline-ready Point of Sale & Inventory System'
              )}
              control={
                <span className="rounded-full border border-hairline bg-surface-1 px-3 py-1 text-xs font-medium text-ink tabular-nums-google">
                  v{CURRENT_RUBE_POS_VERSION}
                </span>
              }
            />
            <SettingsRow
              label={pick('รูปแบบร้านและสกุลเงินที่ใช้อยู่', 'ຮູບແບບຮ້ານ ແລະ ສະກຸນເງິນທີ່ໃຊ້ຢູ່', 'Active store mode & currency')}
              control={
                <span className="text-xs font-medium text-ink">
                  {getProfileMeta(bootstrap.profile, locale).shortBadge} · {fiscal.countryCode}{' '}
                  {fiscal.currencyCode} ({fiscal.currencySymbol})
                </span>
              }
            />
            <SettingsRow
              label={pick('ความถูกต้องยอดบัญชีและสต็อก', 'ຄວາມຖືກຕ້ອງຍອດບັນຊີ ແລະ ສະຕັອກ', 'Books & stock integrity')}
              control={
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-success">
                  <ShieldCheck className="h-4 w-4 text-success" aria-hidden="true" />
                  <span>
                    {bootstrap.ledgerInvariant.valid ? t('nav.ledgerOk') : t('nav.ledgerErr')}
                  </span>
                </span>
              }
            />
            <SettingsRow
              vertical
              labelId={`${uid}-about-license-label`}
              label={pick(
                'สัญญาอนุญาตและประกาศลิขสิทธิ์ (License & Required Notice)',
                'ໃບອະນຸຍາດ ແລະ ປະກາດລິຂະສິດ (License & Required Notice)',
                'License & Required Notice'
              )}
              description={pick(
                'เผยแพร่แบบ Source-Available ภายใต้ PolyForm Shield License 1.0.0 โดย ANOUSITH / RUBEPOS — ร้านค้าใช้งานขายหน้าร้านได้ฟรี ห้ามนำไปจำหน่ายต่อ รีแบรนด์ (White-Label) หรือพัฒนาเป็นโปรแกรม POS/WMS แข่งขัน',
                'ເຜີຍແຜ່ແບບ Source-Available ພາຍໃຕ້ PolyForm Shield License 1.0.0 ໂດຍ ANOUSITH / RUBEPOS — ຮ້ານຄ້າໃຊ້ງານຂາຍໜ້າຮ້ານໄດ້ຟຣີ ຫ້າມນຳໄປຈຳໜ່າຍຕໍ່ ຣີແບຣນ ຫຼື ພັດທະນາເປັນໂປຣແກຣມ POS/WMS ແຂ່ງຂັນ',
                'Source-Available under the PolyForm Shield License 1.0.0 by ANOUSITH / RUBEPOS — free for internal store operations; competing POS/WMS products, reselling, or white-label distribution are prohibited.'
              )}
              control={
                <div className="space-y-3">
                  <div className="rounded-xl border border-hairline bg-surface-1/80 p-3.5 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span
                        id={`${uid}-required-notice-heading`}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-ink"
                      >
                        <FileText className="h-3.5 w-3.5 text-primary shrink-0" aria-hidden="true" />
                        <span>PolyForm Shield License 1.0.0</span>
                      </span>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
                              await navigator.clipboard.writeText(ABOUT_REQUIRED_NOTICE_TEXT);
                              onToast(
                                pick(
                                  'คัดลอกข้อความ Required Notice แล้ว',
                                  'ຄັດລອກຂໍ້ຄວາມ Required Notice ແລ້ວ',
                                  'Copied Required Notice to clipboard'
                                ),
                                'success'
                              );
                            }
                          } catch {
                            onToast(
                              pick(
                                'ไม่สามารถเข้าถึงคลิปบอร์ดอัตโนมัติ กรุณาลากคลุมคัดลอกข้อความด้านล่าง',
                                'ບໍ່ສາມາດເຂົ້າເຖິງຄລິບບອດອັດຕະໂນມັດ ກະລຸນາຄັດລອກຂໍ້ຄວາມດ້ານລຸ່ມ',
                                'Clipboard unavailable — please select and copy the notice below'
                              ),
                              'warn'
                            );
                          }
                        }}
                        className={`inline-flex h-8 items-center gap-1.5 rounded-[48px] border border-hairline bg-canvas px-3 text-xs font-medium text-ink hover:border-primary hover:text-primary ${UI_INTERACTION.focusButton}`}
                      >
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {pick('คัดลอก Notice', 'ຄັດລອກ Notice', 'Copy Notice')}
                        </span>
                      </button>
                    </div>

                    <pre
                      role="region"
                      aria-labelledby={`${uid}-required-notice-heading`}
                      tabIndex={0}
                      className="overflow-x-auto rounded-lg border border-hairline/80 bg-canvas px-3 py-2 text-[11px] leading-relaxed text-ink select-text"
                    >
                      <code className="font-mono-num whitespace-pre">{ABOUT_REQUIRED_NOTICE_TEXT}</code>
                    </pre>

                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <a
                        href={ABOUT_LICENSE_LINKS.licenseFile}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={`inline-flex h-8 items-center gap-1.5 rounded-[48px] border border-hairline bg-canvas px-3 text-xs font-medium text-primary hover:border-primary ${UI_INTERACTION.focusButton}`}
                      >
                        <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>LICENSE.md</span>
                      </a>
                      <a
                        href={ABOUT_LICENSE_LINKS.polyformShield}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={`inline-flex h-8 items-center gap-1.5 rounded-[48px] border border-hairline bg-canvas px-3 text-xs font-medium text-ink hover:border-primary hover:text-primary ${UI_INTERACTION.focusButton}`}
                      >
                        <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>PolyForm Shield 1.0.0</span>
                      </a>
                      <a
                        href={ABOUT_LICENSE_LINKS.website}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={`inline-flex h-8 items-center gap-1.5 rounded-[48px] border border-hairline bg-canvas px-3 text-xs font-medium text-ink hover:border-primary hover:text-primary ${UI_INTERACTION.focusButton}`}
                      >
                        <Globe className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>rube-pos-app.web.app</span>
                      </a>
                    </div>
                  </div>

                  <details className="rounded-xl border border-hairline/80 bg-canvas px-3.5 py-2.5 text-xs text-ink-muted">
                    <summary className="cursor-pointer font-medium text-ink select-none">
                      {pick(
                        'ดูสรุปสิทธิ์การใช้งานและช่องทางติดต่อ Commercial License',
                        'ເບິ່ງສະຫຼຸບສິດການໃຊ້ງານ ແລະ ຊ່ອງທາງຕິດຕໍ່ Commercial License',
                        'View usage summary & Commercial License contact'
                      )}
                    </summary>
                    <div className="mt-2.5 space-y-1.5 leading-relaxed">
                      <p>
                        {pick(
                          '• อนุญาต: ติดตั้งใช้งานจริงภายในร้านค้า/ธุรกิจของคุณเอง (ฟรี แม้เป็นการขายเชิงพาณิชย์ของร้าน), ศึกษา และดัดแปลงใช้งานภายในองค์กร พร้อมคงข้อความ Required Notice และลิงก์สัญญาอนุญาตไว้ครบถ้วน',
                          '• ອະນຸຍາດ: ຕິດຕັ້ງໃຊ້ງານຈິງພາຍໃນຮ້ານຄ້າ/ທຸລະກິດຂອງທ່ານເອງ (ຟຣີ), ສຶກສາ ແລະ ດັດແປງໃຊ້ງານພາຍໃນອົງກອນ ພ້ອມຄົງຂໍ້ຄວາມ Required Notice ແລະ ລິ້ງໃບອະນຸຍາດໄວ້ຄົບຖ້ວນ',
                          '• Permitted: Free internal use in your own store/business, auditing, and internal modifications, provided all Required Notice lines and license terms/URL are preserved.'
                        )}
                      </p>
                      <p>
                        {pick(
                          '• ไม่อนุญาต: นำซอร์สโค้ดหรือส่วนใดส่วนหนึ่งไปพัฒนา รีแบรนด์ (White-Label) จำหน่ายต่อ หรือให้บริการผลิตภัณฑ์ POS/WMS/HAL/QR Ordering ที่แข่งขันกับ RUBE-STOCK-POS (ไม่ว่าคิดค่าบริการหรือแจกฟรี) รวมถึงห้ามโอนสิทธิ์หรือให้สิทธิ์ช่วง',
                          '• ບໍ່ອະນຸຍາດ: ນຳຊອດໂຄ້ດ ຫຼື ສ່ວນໃດສ່ວນໜຶ່ງໄປພັດທະນາ ຣີແບຣນ (White-Label) ຈຳໜ່າຍຕໍ່ ຫຼື ໃຫ້ບໍລິການຜະລິດຕະພັນ POS/WMS/HAL/QR Ordering ທີ່ແຂ່ງຂັນກັບ RUBE-STOCK-POS ລວມທັງຫ້າມໂອນສິດ',
                          '• Prohibited: Providing, reselling, white-labeling, or distributing any competing POS/WMS/HAL/QR Ordering product or service (free or paid), or sublicensing/transferring rights.'
                        )}
                      </p>
                      <p>
                        {pick(
                          '• ติดต่อขอใบอนุญาตเชิงพาณิชย์ / OEM / White-Label: ',
                          '• ຕິດຕໍ່ຂໍໃບອະນຸຍາດເຊີງພານິດ / OEM / White-Label: ',
                          '• Commercial / OEM / White-Label Licensing Inquiries: '
                        )}
                        <a
                          href={`mailto:${ABOUT_LICENSE_LINKS.supportEmail}`}
                          className="font-medium text-primary underline underline-offset-2"
                        >
                          {ABOUT_LICENSE_LINKS.supportEmail}
                        </a>
                      </p>
                    </div>
                  </details>
                </div>
              }
            />
          </SettingsCard>
        );
    }
  };

  const activeCategoryDef =
    visibleCategories.find((c) => c.id === activeCategory) ?? visibleCategories[0]!;

  return (
    <div className="flex-1 flex flex-col bg-surface-1/60 min-h-full">
      {/* =================================================================== */}
      {/* GOOGLE CHROME SETTINGS TOP SEARCH BAR                               */}
      {/* =================================================================== */}
      <div className="sticky top-0 z-20 border-b border-hairline/80 bg-canvas/95 backdrop-blur-sm px-4 lg:px-6 h-16 flex items-center gap-4">
        <div className="flex items-center gap-2.5 lg:w-[236px] shrink-0">
          <h1 className="font-google-display text-[19px] font-semibold tracking-[-0.015em] text-ink">
            {t('set.title')}
          </h1>
        </div>

        <search className="flex-1 flex justify-center">
          <div className="relative w-full max-w-[600px]">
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
              className="h-10 w-full rounded-full border border-hairline/70 bg-surface-1 pl-11 pr-10 text-xs sm:text-sm text-ink placeholder:text-ink-muted focus:border-primary focus:bg-canvas focus:outline-none focus:ring-2 focus:ring-primary/20 transition-colors duration-150 [&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:appearance-none"
            />
            {isSearching && (
              <button
                type="button"
                aria-label={t('set.searchClear')}
                onClick={() => setSettingsSearch('')}
                className={`absolute right-1.5 top-1/2 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded-full text-ink-muted hover:bg-surface-2 hover:text-ink ${UI_INTERACTION.focusButton}`}
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>
        </search>

        <div className="hidden xl:block xl:w-[140px] shrink-0" aria-hidden="true" />
      </div>

      {/* =================================================================== */}
      {/* MOBILE / TABLET CATEGORY STRIP (< lg)                               */}
      {/* =================================================================== */}
      <nav
        aria-label={t('set.navAria')}
        className="lg:hidden sticky top-16 z-10 border-b border-hairline bg-canvas px-4 py-2.5 flex items-center gap-1.5 overflow-x-auto"
      >
        {visibleCategories.map((cat) => {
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
        <aside className="hidden lg:block w-[264px] shrink-0 border-r border-hairline/80 bg-canvas py-4 px-3">
          <nav aria-label={t('set.navAria')} className="sticky top-[80px] space-y-1">
            {visibleCategories.map((cat, index) => {
              const prevGroup = index > 0 ? visibleCategories[index - 1]!.group : cat.group;
              const showDivider = index > 0 && cat.group !== prevGroup;
              const Icon = cat.icon;
              const active = !isSearching && activeCategory === cat.id;

              return (
                <React.Fragment key={cat.id}>
                  {showDivider && <div className="my-2.5 mx-2 border-t border-hairline/70" />}
                  <button
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    data-rube-nav-active={active ? 'true' : undefined}
                    onClick={() => {
                      setSettingsSearch('');
                      setActiveCategory(cat.id);
                    }}
                    className={`flex h-10 w-full items-center gap-3 rounded-xl px-3.5 text-left font-google-display text-[13px] ${UI_INTERACTION.focusButton} ${
                      active
                        ? 'bg-primary-soft text-primary-dark font-semibold'
                        : 'text-ink-soft hover:bg-surface-1 hover:text-ink font-normal'
                    }`}
                  >
                    <Icon
                      aria-hidden="true"
                      className={`h-[17px] w-[17px] shrink-0 ${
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
