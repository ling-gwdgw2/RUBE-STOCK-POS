import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_QR_ORDERING_CONFIG } from '../../packages/shared-contracts/src/qr-ordering.ts';
import {
  DEFAULT_LA_FISCAL_CONFIG,
  DEFAULT_TH_FISCAL_CONFIG,
} from '../../packages/shared-contracts/src/currency.ts';
import { resolveProfileFeatureFlags } from '../../packages/ui-presentation/src/profiles/profile-config.ts';
import { getSettingsSearchHaystack } from '../../packages/ui-presentation/src/app/i18n/translations.ts';

test('UI-SSR-01: QrOrderingSettingsCard & TableQrSlipModal (host preview, warnings, static NFC without activeSession, WIFI_WSC_ONLY & overflow)', async () => {
  const esbuild = await import('esbuild');
  const React = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { createRequire } = await import('node:module');

  const appDir = path.resolve(import.meta.dirname, '../../packages/ui-presentation/src/app');
  const toImport = (rel: string) => path.join(appDir, rel);

  const entrySource = [
    `export { I18nProvider } from ${JSON.stringify(toImport('i18n/index.tsx'))};`,
    `export { QrOrderingSettingsCard } from ${JSON.stringify(toImport('components/QrOrderingSettingsCard.tsx'))};`,
    `export { TableQrSlipModal } from ${JSON.stringify(toImport('components/QrOrderingInboxPanel.tsx'))};`,
  ].join('\n');

  const built = await esbuild.build({
    stdin: {
      contents: entrySource,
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

  const cjsCode = built.outputFiles[0]!.text;
  const req = createRequire(import.meta.url);
  const cjsModule: { exports: Record<string, unknown> } = { exports: {} };
  const fn = new Function('exports', 'require', 'module', cjsCode);
  fn(cjsModule.exports, req, cjsModule);
  const mod = cjsModule.exports as {
    I18nProvider: React.FC<{ fiscalConfig: unknown; children: React.ReactNode }>;
    QrOrderingSettingsCard: React.FC<Record<string, unknown>>;
    TableQrSlipModal: React.FC<Record<string, unknown>>;
  };

  const baseFiscal = {
    countryCode: 'TH',
    currencyCode: 'THB',
    currencySymbol: '฿',
    currencyDecimals: 2,
    uiLocale: 'en',
    receiptLocale: 'en',
    defaultTaxMode: 'INCLUSIVE',
    vatRateBps: 700,
    storeAddress: '',
    laoQrStaticTemplate: '',
  };

  const makeBootstrap = (qrCfg: Record<string, unknown>, sessions: unknown[] = []) => ({
    storeSettings: { storeName: 'Rube Cafe' },
    printerConfig: { paperWidthMm: 80 },
    qrOrderingConfig: qrCfg,
    qrOrderingStatus: {
      running: true,
      port: Number(qrCfg.port ?? 4174),
      detectedLanIpv4s: ['192.168.1.50'],
      activeHost: String(qrCfg.customHostOverride || '192.168.1.50'),
      baseUrl: `http://${qrCfg.customHostOverride || '192.168.1.50'}:${qrCfg.port ?? 4174}`,
    },
    qrTableSessions: sessions,
  });

  const renderWithI18n = (el: React.ReactElement) =>
    renderToStaticMarkup(React.createElement(mod.I18nProvider, { fiscalConfig: baseFiscal }, el));

  // 1. QrOrderingSettingsCard: STATIC_TABLE + !allowOpenTableSelection + WIFI_WSC_ONLY with short WPA key
  const settingsWarnHtml = renderWithI18n(
    React.createElement(mod.QrOrderingSettingsCard, {
      outletId: 'OUTLET-HQ',
      bootstrap: makeBootstrap({
        ...DEFAULT_QR_ORDERING_CONFIG,
        enabled: true,
        customHostOverride: '10.0.0.88',
        port: 4199,
        wifiSsid: 'RubeCafe',
        wifiPassword: 'short',
        wifiSecurity: 'WPA',
        allowOpenTableSelection: false,
        tableLabels: ['T01', 'T04'],
        nfcEnabled: true,
        nfcTagMode: 'STATIC_TABLE',
        nfcRecordLayout: 'WIFI_WSC_ONLY',
        nfcChipType: 'NTAG215',
      }),
      canManage: true,
      onRefreshState: async () => {},
      onToast: () => {},
    })
  );
  assert.ok(settingsWarnHtml.includes('http://10.0.0.88:4199/m'));
  assert.ok(settingsWarnHtml.includes('STATIC_TABLE NFC tags are unsigned'));
  assert.ok(settingsWarnHtml.includes('WPA password must be at least 8 characters'));

  // 2. QrOrderingSettingsCard: SIGNED_SESSION unopened tables warning + blank SSID warning
  const settingsSignedHtml = renderWithI18n(
    React.createElement(mod.QrOrderingSettingsCard, {
      outletId: 'OUTLET-HQ',
      bootstrap: makeBootstrap({
        ...DEFAULT_QR_ORDERING_CONFIG,
        enabled: true,
        wifiSsid: '',
        wifiPassword: '',
        tableLabels: ['T01', 'T04'],
        nfcEnabled: true,
        nfcTagMode: 'SIGNED_SESSION',
        nfcRecordLayout: 'URI_AND_WIFI_WSC',
        nfcChipType: 'NTAG215',
      }),
      canManage: true,
      onRefreshState: async () => {},
      onToast: () => {},
    })
  );
  assert.ok(settingsSignedHtml.includes('Wi-Fi SSID is blank'));
  assert.ok(settingsSignedHtml.includes('2 table(s) have no active HMAC session yet'));

  // 3. TableQrSlipModal: STATIC_TABLE renders NFC Tools WITHOUT activeSession, shows capacity & static warning
  const modalStaticHtml = renderWithI18n(
    React.createElement(mod.TableQrSlipModal, {
      open: true,
      outletId: 'OUTLET-HQ',
      bootstrap: makeBootstrap({
        ...DEFAULT_QR_ORDERING_CONFIG,
        enabled: true,
        wifiSsid: 'RubeCafe_Super_Long_Guest_WiFi_SSID',
        wifiPassword: 'SuperLongWifiPassword2026',
        wifiSecurity: 'WPA',
        allowOpenTableSelection: false,
        tableLabels: ['T01', 'T04'],
        nfcEnabled: true,
        nfcTagMode: 'STATIC_TABLE',
        nfcRecordLayout: 'URI_AND_WIFI_WSC',
        nfcChipType: 'NTAG213',
      }),
      currentUser: { id: 'U1', displayName: 'Cashier', role: 'CASHIER' },
      tableSessions: [],
      onClose: () => {},
      onSessionsChanged: async () => {},
      onToast: () => {},
    })
  );
  assert.ok(
    modalStaticHtml.includes('NFC Tools (T01)'),
    'NFC Tools panel must render without activeSession in STATIC_TABLE mode'
  );
  assert.ok(modalStaticHtml.includes('Static URL'));
  assert.ok(modalStaticHtml.includes('137 B (NTAG213)'));
  assert.ok(modalStaticHtml.includes('NDEF size exceeds NTAG213'));
  assert.ok(
    modalStaticHtml.includes('STATIC_TABLE tags are unsigned while open table selection is disabled')
  );
  assert.ok(modalStaticHtml.includes('Copy NFC URL'));

  // 4. TableQrSlipModal: WIFI_WSC_ONLY shows Copy WSC Base64 & NTAG215 budget
  const modalWscOnlyHtml = renderWithI18n(
    React.createElement(mod.TableQrSlipModal, {
      open: true,
      outletId: 'OUTLET-HQ',
      bootstrap: makeBootstrap({
        ...DEFAULT_QR_ORDERING_CONFIG,
        enabled: true,
        wifiSsid: 'RubeCafe_5G',
        wifiPassword: 'password123',
        wifiSecurity: 'WPA',
        tableLabels: ['T01'],
        nfcEnabled: true,
        nfcTagMode: 'STATIC_TABLE',
        nfcRecordLayout: 'WIFI_WSC_ONLY',
        nfcChipType: 'NTAG215',
      }),
      currentUser: { id: 'U1', displayName: 'Cashier', role: 'CASHIER' },
      tableSessions: [],
      onClose: () => {},
      onSessionsChanged: async () => {},
      onToast: () => {},
    })
  );
  assert.ok(modalWscOnlyHtml.includes('WIFI_WSC_ONLY'));
  assert.ok(modalWscOnlyHtml.includes('Copy WSC Base64'));
  assert.ok(modalWscOnlyHtml.includes('492 B (NTAG215)'));

  // 5. TableQrSlipModal: SIGNED_SESSION with active tableSessions renders Rotate & Signed Token
  const modalSignedActiveHtml = renderWithI18n(
    React.createElement(mod.TableQrSlipModal, {
      open: true,
      outletId: 'OUTLET-HQ',
      bootstrap: makeBootstrap({
        ...DEFAULT_QR_ORDERING_CONFIG,
        enabled: true,
        wifiSsid: 'RubeCafe_5G',
        wifiPassword: 'password123',
        wifiSecurity: 'WPA',
        tableLabels: ['T01', 'T04'],
        nfcEnabled: true,
        nfcTagMode: 'SIGNED_SESSION',
        nfcRecordLayout: 'URI_ONLY',
        nfcChipType: 'NTAG215',
      }),
      currentUser: { id: 'U1', displayName: 'Cashier', role: 'CASHIER' },
      tableSessions: [
        {
          outletId: 'OUTLET-HQ',
          tableLabel: 'T01',
          sessionNonce: 'abc12345',
          token: 'abc12345.deadbeef1234',
          menuUrl: 'http://192.168.1.50:4174/m?t=T01&s=abc12345.deadbeef1234',
          nfcMenuUrl: 'http://192.168.1.50:4174/m?t=T01&s=abc12345.deadbeef1234&via=nfc',
          wifiQrPayload: 'WIFI:T:WPA;S:RubeCafe_5G;P:password123;;',
          openedByName: 'Cashier',
          openedAtIso: '2026-11-28T00:00:00.000Z',
        },
      ],
      onClose: () => {},
      onSessionsChanged: async () => {},
      onToast: () => {},
    })
  );
  assert.ok(modalSignedActiveHtml.includes('Rotate Table QR for T01'));
  assert.ok(modalSignedActiveHtml.includes('Signed Token'));
  assert.ok(!modalSignedActiveHtml.includes('Open table above first to generate a rotating HMAC token'));
});

test('UI-SSR-02: Held Bill protection badges, Cashier PIN Void button & VoidOrderAuthModal held modes', async () => {
  const esbuild = await import('esbuild');
  const React = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { createRequire } = await import('node:module');

  const appDir = path.resolve(import.meta.dirname, '../../packages/ui-presentation/src/app');
  const toImport = (rel: string) => path.join(appDir, rel);

  const entrySource = [
    `export { I18nProvider } from ${JSON.stringify(toImport('i18n/index.tsx'))};`,
    `export { VoidOrderAuthModal } from ${JSON.stringify(toImport('components/VoidOrderAuthModal.tsx'))};`,
    `export { PosRegisterWorkspace } from ${JSON.stringify(toImport('components/PosRegisterWorkspace.tsx'))};`,
  ].join('\n');

  const built = await esbuild.build({
    stdin: {
      contents: entrySource,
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

  const cjsCode = built.outputFiles[0]!.text;
  const req = createRequire(import.meta.url);
  const cjsModule: { exports: Record<string, unknown> } = { exports: {} };
  const fn = new Function('exports', 'require', 'module', cjsCode);
  fn(cjsModule.exports, req, cjsModule);
  const mod = cjsModule.exports as {
    I18nProvider: React.FC<{ fiscalConfig: unknown; children: React.ReactNode }>;
    VoidOrderAuthModal: React.FC<Record<string, unknown>>;
    PosRegisterWorkspace: React.FC<Record<string, unknown>>;
  };

  const baseFiscal = {
    countryCode: 'TH',
    currencyCode: 'THB',
    currencySymbol: '฿',
    currencyDecimals: 2,
    uiLocale: 'th',
    receiptLocale: 'th',
    defaultTaxMode: 'INCLUSIVE',
    vatRateBps: 700,
    storeAddress: '',
    laoQrStaticTemplate: '',
  };

  const renderWithI18n = (el: React.ReactElement) =>
    renderToStaticMarkup(React.createElement(mod.I18nProvider, { fiscalConfig: baseFiscal }, el));

  const cashierUser = {
    id: 'USR-C1',
    username: 'cashier1',
    displayName: 'Cashier A',
    role: 'CASHIER',
    active: true,
    createdAt: '2026-11-28T00:00:00Z',
  };

  const itemVoidHtml = renderWithI18n(
    React.createElement(mod.VoidOrderAuthModal, {
      open: true,
      order: {
        mode: 'HELD_BILL_ITEM_VOID',
        salesOrderId: 'HOLD-1',
        receiptNumber: 'T01',
        abbTaxInvoiceNo: null,
        totalSatang: 7_300,
        subtitle: 'ชานมไข่มุก: 1 แก้ว -> ลบออกจากบิล (ส่งเข้าครัว KDS แล้ว)',
      },
      currentUser: cashierUser,
      onClose: () => {},
      onVoidAuthorized: async () => {},
    })
  );
  assert.ok(itemVoidHtml.includes('อนุมัติลด/ลบรายการบิลพัก'));
  assert.ok(itemVoidHtml.includes('ลูกค้าขอยกเลิกรายการก่อนรับของ'));
  assert.ok(itemVoidHtml.includes('อนุมัติด้วย PIN &amp; ลด/ลบรายการ'));

  const workspaceHtml = renderWithI18n(
    React.createElement(mod.PosRegisterWorkspace, {
      outletId: 'OUTLET-HQ',
      currentUser: cashierUser,
      cart: [
        {
          cartKey: 'V1::::kds',
          variantId: 'V1',
          itemName: 'ชานมไข่มุก',
          variantName: 'ปกติ',
          sku: 'SKU-1',
          unitName: 'แก้ว',
          quantityMilli: 1_000,
          unitPriceSatang: 4_000,
          selectedModifierIds: [],
          isWeightedScale: false,
          kdsDispatched: true,
          heldLineLocked: true,
          lockedMinQtyMilli: 1_000,
          heldBillOriginId: 'HOLD-T01',
        },
      ],
      setCart: () => {},
      searchQuery: '',
      setSearchQuery: () => {},
      rollbackCount: 0,
      onScanBarcodeString: () => {},
      lastPrintedReceipt: null,
      setLastPrintedReceipt: () => {},
      bootstrap: {
        onboarded: true,
        profile: 'HOSPITALITY',
        fiscalConfig: baseFiscal,
        featureFlags: {
          profile: 'HOSPITALITY',
          defaultPosView: 'CAFE_TOUCH_TILES',
          enableGlobalBarcodeScanner: true,
          enableScaleBarcodeParser: false,
          enableMultiLevelBom: true,
          enableRoleBasedModifiers: true,
          enableKitchenDisplaySystem: true,
        },
        activeShift: null,
        catalog: [],
        catalogDetailed: [],
        categories: [],
        suppliers: [],
        outlets: [],
        bomEdges: [],
        modifiers: [],
        modifierGroups: [],
        kdsTickets: [],
        recentOrders: [],
        heldBills: [
          {
            id: 'HOLD-T01',
            outletId: 'OUTLET-HQ',
            referenceLabel: 'T01',
            orderType: 'DINE_IN',
            taxMode: 'INCLUSIVE',
            cart: [],
            totalSatang: 4_000,
            heldByName: 'Cashier A',
            heldAtIso: '2026-11-28T00:00:00Z',
          },
        ],
        shiftsHistory: [],
        drawerMovements: [],
        staffUsers: [cashierUser],
        storeSettings: {
          outletId: 'OUTLET-HQ',
          outletCode: 'HQ',
          storeName: 'Rube Cafe',
          taxId: '0105550000000',
          branchCode: '00000',
          rdPosRegNo: 'E01',
          promptPayId: '0812345678',
          businessProfile: 'HOSPITALITY',
        },
        printerConfig: {
          mode: 'SIMULATED_MEMORY',
          tcpHost: '',
          tcpPort: 9100,
          windowsPrinterName: '',
          paperWidthMm: 80,
          autoKickDrawerOnCash: true,
        },
        usbBackups: [],
        ledgerInvariant: { valid: true, mismatches: [] },
        upsBanner: {
          visible: false,
          severity: 'NONE',
          headlineThai: '',
          batteryChargePercent: 100,
          estimatedRuntimeSeconds: 0,
          walCheckpointFlushed: false,
        },
        printer: { ready: true, pendingQueueLength: 0 },
        cluster: {
          operatingMode: 'STANDALONE_IPC_ONLY',
          roleState: 'ACTIVE_LEADER',
          currentEpoch: 1,
          terminalId: 'POS-TERM-01',
          globalTxSeq: 1,
          ipcStats: { readsRouted: 0, writesRouted: 0 },
        },
      },
      onRefreshState: async () => {},
      onToast: () => {},
    })
  );
  assert.ok(workspaceHtml.includes('ส่งครัว KDS'));
  assert.ok(workspaceHtml.includes('ขอยกเลิกรายการ ชานมไข่มุก (ต้องใช้ PIN ผู้จัดการ)'));
  assert.ok(workspaceHtml.includes('ยกเลิก (PIN)'));
});

test('UI-SSR-03: Zero Thai leakage in lo/en UI locales (TypeScript AST audit + 16-component React 19 SSR)', async () => {
  const ts = await import('typescript');
  const appDir = path.resolve(import.meta.dirname, '../../packages/ui-presentation/src/app');
  const walkTsFiles = (dir: string): string[] => {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walkTsFiles(full));
      else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
    }
    return out;
  };

  // Thai Unicode block excluding universal Thai Baht symbol ฿ (U+0E3F)
  const thaiScriptRe = /[\u0E01-\u0E3A\u0E40-\u0E7F]/;
  const laoScriptRe = /[\u0E80-\u0EFF]/;
  const astViolations: string[] = [];
  const mixedScriptViolations: string[] = [];

  for (const file of walkTsFiles(appDir)) {
    const rel = path.relative(appDir, file).replace(/\\/g, '/');
    if (rel === 'utils/keyboard-digits.ts' || rel === 'i18n/translations.ts') continue;
    const code = fs.readFileSync(file, 'utf8');
    const sf = ts.createSourceFile(
      file,
      code,
      ts.ScriptTarget.Latest,
      true,
      file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    );

    const visit = (node: import('typescript').Node) => {
      const isText =
        ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node) ||
        ts.isJsxText(node);
      if (isText) {
        const txt = (node as { text?: string }).text ?? '';
        if (txt.trim().length > 0 && (thaiScriptRe.test(txt) || /th-TH/.test(txt))) {
          let allowed = false;
          let isIntendedThaiOnly = false;
          let cur: import('typescript').Node = node;
          while (cur.parent) {
            const p = cur.parent;
            if (ts.isCallExpression(p)) {
              const fn = p.expression.getText(sf);
              const argIdx = p.arguments.indexOf(cur as import('typescript').Expression);
              if (
                (fn === 'pick' || fn === 'pickApp' || fn === 'pickFn' || fn.endsWith('.pick')) &&
                argIdx === 0
              ) {
                allowed = true;
                isIntendedThaiOnly = true;
                break;
              }
              if (fn === 'pickLocaleText' && argIdx === 1) {
                allowed = true;
                isIntendedThaiOnly = true;
                break;
              }
              if (fn === 'msg.includes' && txt.trim() === 'บิลพัก') {
                allowed = true;
                break;
              }
            }
            if (
              ts.isPropertyAssignment(p) &&
              /^(th|labelTh|titleTh|descTh|thText)$/.test(p.name.getText(sf))
            ) {
              allowed = true;
              isIntendedThaiOnly = true;
              break;
            }
            if (
              ts.isBinaryExpression(p) &&
              p.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
              /^(storeName|ownerDisplayName|clean)$/.test(p.left.getText(sf))
            ) {
              allowed = true;
              break;
            }
            if (rel === 'components/FirstRunWizardModal.tsx') {
              let anc: import('typescript').Node | undefined = p;
              while (anc) {
                if (ts.isVariableDeclaration(anc) && /^DEFAULT_WIZARD_/.test(anc.name.getText(sf))) {
                  allowed = true;
                  break;
                }
                anc = anc.parent;
              }
              if (allowed) break;
            }
            if (ts.isConditionalExpression(p)) {
              const cond = p.condition.getText(sf);
              if (
                /===\s*'th'|loc\s*===\s*'th'|locale\s*===\s*'th'|effectiveLocale\s*===\s*'th'/.test(
                  cond
                ) &&
                cur === p.whenTrue &&
                !/th-TH/.test(txt)
              ) {
                allowed = true;
                isIntendedThaiOnly = true;
                break;
              }
              if (
                cur === p.whenFalse &&
                (/===\s*'lo'/.test(cond) || /===\s*'en'/.test(cond)) &&
                p.parent &&
                ts.isConditionalExpression(p.parent) &&
                (/===\s*'lo'/.test(p.parent.condition.getText(sf)) ||
                  /===\s*'en'/.test(p.parent.condition.getText(sf)))
              ) {
                allowed = true;
                isIntendedThaiOnly = true;
                break;
              }
            }
            cur = p;
          }
          if (/^(ไทย|ภาษาไทย \(Thai\))$/.test(txt.trim())) {
            allowed = true;
          }
          if (!allowed) {
            const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
            astViolations.push(`${rel}:${pos.line + 1} => ${JSON.stringify(txt.trim())}`);
          }
          if (!isIntendedThaiOnly && laoScriptRe.test(txt) && thaiScriptRe.test(txt)) {
            const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
            mixedScriptViolations.push(`${rel}:${pos.line + 1} => ${JSON.stringify(txt.trim())}`);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  assert.deepEqual(
    astViolations,
    [],
    `Found unlocalized Thai/th-TH strings in app/: ${astViolations.join('; ')}`
  );
  assert.deepEqual(
    mixedScriptViolations,
    [],
    `Found accidental Thai characters inside Lao strings: ${mixedScriptViolations.join('; ')}`
  );

  // React 19 SSR check across all 16 UI components in both `lo` and `en` locales
  const esbuild = await import('esbuild');
  const React = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { createRequire } = await import('node:module');

  const toImport = (rel: string) => path.join(appDir, rel);
  const componentDefs = [
    { name: 'PosRegisterWorkspace', file: 'components/PosRegisterWorkspace.tsx' },
    { name: 'VoidOrderAuthModal', file: 'components/VoidOrderAuthModal.tsx' },
    { name: 'QrOrderingInboxPanel', file: 'components/QrOrderingInboxPanel.tsx' },
    { name: 'QrOrderingSettingsCard', file: 'components/QrOrderingSettingsCard.tsx' },
    { name: 'PinLockModal', file: 'components/PinLockModal.tsx' },
    { name: 'KdsWorkspace', file: 'components/KdsWorkspace.tsx' },
    { name: 'BarcodeCameraScannerModal', file: 'components/BarcodeCameraScannerModal.tsx' },
    { name: 'HilSimulatorDrawer', file: 'components/HilSimulatorDrawer.tsx' },
    { name: 'FirstRunWizardModal', file: 'components/FirstRunWizardModal.tsx' },
    { name: 'SystemSettingsWorkspace', file: 'components/SystemSettingsWorkspace.tsx' },
    { name: 'CloudCompanionSettingsCard', file: 'components/CloudCompanionSettingsCard.tsx' },
    { name: 'AutoUpdateSettingsCard', file: 'components/CloudCompanionSettingsCard.tsx' },
    { name: 'BomStudioWorkspace', file: 'components/BomStudioWorkspace.tsx' },
    { name: 'BarcodeLabelPrintWorkspace', file: 'components/BarcodeLabelPrintWorkspace.tsx' },
    { name: 'ShiftAndReportsWorkspace', file: 'components/ShiftAndReportsWorkspace.tsx' },
    { name: 'WarehouseWorkspace', file: 'components/WarehouseWorkspace.tsx' },
  ] as const;

  const entrySource = [
    `export { I18nProvider } from ${JSON.stringify(toImport('i18n/index.tsx'))};`,
    `export { TableQrSlipModal } from ${JSON.stringify(toImport('components/QrOrderingInboxPanel.tsx'))};`,
    ...componentDefs.map((c) => `export { ${c.name} } from ${JSON.stringify(toImport(c.file))};`),
  ].join('\n');

  const built = await esbuild.build({
    stdin: {
      contents: entrySource,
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

  const cjsCode = built.outputFiles[0]!.text;
  const req = createRequire(import.meta.url);
  const cjsModule: { exports: Record<string, unknown> } = { exports: {} };
  new Function('exports', 'require', 'module', cjsCode)(cjsModule.exports, req, cjsModule);
  const mod = cjsModule.exports as Record<string, React.FC<Record<string, unknown>>>;

  const ownerUser = {
    id: 'USR-OWNER-01',
    username: 'owner',
    displayName: 'Store Owner',
    role: 'OWNER',
    active: true,
    createdAt: '2026-11-28T00:00:00Z',
  };

  for (const locale of ['lo', 'en'] as const) {
    const fiscalConfig = {
      ...(locale === 'lo' ? DEFAULT_LA_FISCAL_CONFIG : DEFAULT_TH_FISCAL_CONFIG),
      uiLocale: locale,
      receiptLocale: locale,
      storeAddress: '123 Main Road',
    };

    const bootstrap = {
      onboarded: true,
      isSessionAuthenticated: true,
      profile: 'HOSPITALITY',
      fiscalConfig,
      featureFlags: {
        profile: 'HOSPITALITY',
        defaultPosView: 'CAFE_TOUCH_TILES',
        enableGlobalBarcodeScanner: true,
        enableScaleBarcodeParser: true,
        enableMultiLevelBom: true,
        enableRoleBasedModifiers: true,
        enableKitchenDisplaySystem: true,
      },
      activeShift: null,
      catalog: [],
      catalogDetailed: [],
      categories: [],
      suppliers: [],
      outlets: [],
      bomEdges: [],
      modifiers: [],
      modifierGroups: [],
      kdsTickets: [],
      recentOrders: [],
      heldBills: [],
      shiftsHistory: [],
      drawerMovements: [],
      staffUsers: [ownerUser],
      storeSettings: {
        outletId: 'OUTLET-HQ',
        outletCode: 'HQ',
        storeName: 'Rube Cafe',
        storeAddress: '123 Main Road',
        taxId: '0105550000000',
        branchCode: '00000',
        rdPosRegNo: 'E01',
        promptPayId: '0812345678',
        businessProfile: 'HOSPITALITY',
        fiscalConfig,
      },
      printerConfig: {
        mode: 'SIMULATED_MEMORY',
        tcpHost: '',
        tcpPort: 9100,
        windowsPrinterName: '',
        paperWidthMm: 80,
        autoKickDrawerOnCash: true,
      },
      qrOrderingConfig: {
        ...DEFAULT_QR_ORDERING_CONFIG,
        enabled: true,
      },
      qrOrderingStatus: {
        running: false,
        port: 4174,
        detectedLanIpv4s: ['192.168.1.50'],
        activeHost: '192.168.1.50',
        baseUrl: 'http://192.168.1.50:4174',
      },
      qrGuestOrders: [],
      qrTableSessions: [],
      qrServiceCalls: [],
      usbBackupConfig: {
        customBackupDir: '',
        defaultLocalBackupDir: 'C:\\RubeBackups',
        activeEffectiveDir: 'C:\\RubeBackups',
        isExternalCustomDir: false,
        targetWritable: true,
        mirrorToLocalFallback: true,
      },
      usbBackups: [],
      ledgerInvariant: { valid: true, mismatches: [] },
      upsBanner: {
        visible: false,
        severity: 'NONE',
        headlineThai: '',
        batteryChargePercent: 100,
        estimatedRuntimeSeconds: 0,
        walCheckpointFlushed: false,
      },
      printer: { ready: true, pendingQueueLength: 0 },
      cluster: {
        operatingMode: 'STANDALONE_IPC_ONLY',
        roleState: 'ACTIVE_LEADER',
        currentEpoch: 1,
        terminalId: 'POS-TERM-01',
        globalTxSeq: 1,
        ipcStats: { readsRouted: 0, writesRouted: 0 },
      },
    };

    const renderCmp = (name: string, props: Record<string, unknown>) => {
      const rawHtml = renderToStaticMarkup(
        React.createElement(
          mod['I18nProvider']!,
          { fiscalConfig },
          React.createElement(mod[name]!, props)
        )
      );
      const sanitizedHtml = rawHtml
        .replace(/<option value="th">ภาษาไทย \(Thai\)<\/option>/g, '')
        .replace(/>ไทย<\/button>/g, '></button>');
      const match = thaiScriptRe.exec(sanitizedHtml);
      assert.equal(
        match,
        null,
        `Unexpected Thai text in ${name} under locale="${locale}": "${match ? sanitizedHtml.slice(Math.max(0, match.index - 24), match.index + 48) : ''}"`
      );
      return rawHtml;
    };

    const posHtml = renderCmp('PosRegisterWorkspace', {
      outletId: 'OUTLET-HQ',
      bootstrap,
      currentUser: ownerUser,
      cart: [],
      setCart: () => {},
      searchQuery: '',
      setSearchQuery: () => {},
      rollbackCount: 0,
      onScanBarcodeString: () => {},
      lastPrintedReceipt: null,
      setLastPrintedReceipt: () => {},
      onRefreshState: async () => {},
      onToast: () => {},
    });
    assert.ok(
      posHtml.includes(locale === 'lo' ? 'ສິນຄ້າ' : 'Products') ||
        posHtml.includes(locale === 'lo' ? 'ຊຳລະເງິນ' : 'Checkout') ||
        posHtml.length > 200
    );

    renderCmp('VoidOrderAuthModal', {
      open: true,
      order: {
        mode: 'HELD_BILL_VOID',
        salesOrderId: 'HOLD-1',
        receiptNumber: 'T01',
        abbTaxInvoiceNo: null,
        totalSatang: 4_000,
        subtitle: 'Table T01',
      },
      currentUser: ownerUser,
      onClose: () => {},
      onVoidAuthorized: async () => {},
    });
    renderCmp('QrOrderingInboxPanel', {
      outletId: 'OUTLET-HQ',
      bootstrap,
      guestOrders: [],
      tableSessions: [],
      qrStatus: bootstrap.qrOrderingStatus,
      syncing: false,
      onRefreshOrders: async () => {},
      onOpenTableQrModal: async () => {},
      onAcceptedOrder: () => {},
      onToast: () => {},
    });
    renderCmp('TableQrSlipModal', {
      open: true,
      outletId: 'OUTLET-HQ',
      bootstrap,
      currentUser: ownerUser,
      tableSessions: [],
      onClose: () => {},
      onSessionsChanged: async () => {},
      onToast: () => {},
    });
    renderCmp('QrOrderingSettingsCard', {
      outletId: 'OUTLET-HQ',
      bootstrap,
      canManage: true,
      onRefreshState: async () => {},
      onToast: () => {},
    });
    renderCmp('PinLockModal', {
      open: true,
      canDismiss: false,
      staffUsers: [ownerUser],
      currentUser: ownerUser,
      simulationModeEnabled: false,
      onAuthenticated: () => {},
      onClose: () => {},
    });
    renderCmp('KdsWorkspace', {
      outletId: 'OUTLET-HQ',
      initialTickets: [],
      onRefreshBootstrap: async () => {},
      onToast: () => {},
    });
    renderCmp('BarcodeCameraScannerModal', {
      open: true,
      mode: 'BARCODE',
      onClose: () => {},
      onBarcodeDetected: () => {},
    });
    renderCmp('HilSimulatorDrawer', {
      open: true,
      onClose: () => {},
      bootstrap,
      lastPrintedReceipt: null,
      onInjectScannedBarcodeToPos: () => {},
      onRefreshState: async () => {},
      onToast: () => {},
    });
    renderCmp('FirstRunWizardModal', {
      open: true,
      isPreviewMode: true,
      initialStoreSettings: bootstrap.storeSettings,
      initialPrinterConfig: bootstrap.printerConfig,
      onCompleted: async () => {},
      onCancelPreview: async () => {},
    });
    renderCmp('SystemSettingsWorkspace', {
      outletId: 'OUTLET-HQ',
      bootstrap,
      currentUser: ownerUser,
      hasActiveCartItems: false,
      simulationModeEnabled: false,
      onToggleSimulationMode: () => {},
      onClearLocaleOverride: () => {},
      onRefreshState: async () => {},
      onToast: () => {},
    });
    renderCmp('CloudCompanionSettingsCard', {
      outletId: 'OUTLET-HQ',
      isOwner: true,
      onRefreshState: async () => {},
      onToast: () => {},
    });
    renderCmp('AutoUpdateSettingsCard', {
      isOwner: true,
      hasActiveCartItems: false,
      onRefreshState: async () => {},
      onToast: () => {},
    });
    renderCmp('BomStudioWorkspace', {
      outletId: 'OUTLET-HQ',
      bootstrap,
      currentUser: ownerUser,
      simulationModeEnabled: false,
      onRefreshState: async () => {},
      onToast: () => {},
    });
    renderCmp('BarcodeLabelPrintWorkspace', {
      outletId: 'OUTLET-HQ',
      bootstrap,
      currentUser: ownerUser,
      queueEntries: [],
      setQueueEntries: () => {},
      onRefreshState: async () => {},
      onToast: () => {},
    });
    renderCmp('ShiftAndReportsWorkspace', {
      outletId: 'OUTLET-HQ',
      bootstrap,
      currentUser: ownerUser,
      onRefreshState: async () => {},
      onToast: () => {},
    });
    renderCmp('WarehouseWorkspace', {
      outletId: 'OUTLET-HQ',
      bootstrap,
      currentUser: ownerUser,
      onRefreshState: async () => {},
      onToast: () => {},
    });
  }
});

test('UI-SSR-04: CloudCompanionSettingsCard & AutoUpdateSettingsCard across lo/th/en + search keywords + native <dialog> a11y', async () => {
  const esbuild = await import('esbuild');
  const React = (await import('react')).default;
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { createRequire } = await import('node:module');

  const cloudHay = getSettingsSearchHaystack('cloud_companion');
  assert.ok(
    cloudHay.includes('fcm') &&
      cloudHay.includes('pwa') &&
      cloudHay.includes('ມືຖື') &&
      cloudHay.includes('มือถือ')
  );
  const updateHay = getSettingsSearchHaystack('auto_update');
  assert.ok(
    updateHay.includes('ed25519') && updateHay.includes('ອັບເດດ') && updateHay.includes('อัปเดต')
  );

  const thaiRegex = /[\u0E00-\u0E7F]/;
  const appDir = path.resolve(import.meta.dirname, '../../packages/ui-presentation/src/app');
  const entrySource = [
    `export { I18nProvider } from ${JSON.stringify(path.join(appDir, 'i18n/index.tsx'))};`,
    `export { CloudCompanionSettingsCard, AutoUpdateSettingsCard } from ${JSON.stringify(path.join(appDir, 'components/CloudCompanionSettingsCard.tsx'))};`,
  ].join('\n');

  const built = await esbuild.build({
    stdin: { contents: entrySource, resolveDir: appDir, loader: 'tsx' },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    packages: 'external',
    logLevel: 'silent',
  });

  const req = createRequire(import.meta.url);
  const mod: { exports: Record<string, unknown> } = { exports: {} };
  new Function('exports', 'require', 'module', built.outputFiles[0]!.text)(mod.exports, req, mod);

  const I18nProvider = mod.exports.I18nProvider as React.FC<{
    fiscalConfig?: unknown;
    overrideLocale?: 'th' | 'lo' | 'en';
    children?: React.ReactNode;
  }>;
  const CloudCompanionSettingsCard = mod.exports.CloudCompanionSettingsCard as React.FC<
    Record<string, unknown>
  >;
  const AutoUpdateSettingsCard = mod.exports.AutoUpdateSettingsCard as React.FC<
    Record<string, unknown>
  >;

  const linkedStatus = {
    config: {
      enabled: true,
      apiBaseUrl: 'https://rubepos.com/api/cloud',
      webPortalBaseUrl: 'https://rubepos.com',
      linkedStoreId: 'STORE-VT-01',
      linkedTerminalId: 'POS-TERM-01',
      linkedOwnerLabel: 'owner@rubepos.la',
      linkedAtIso: '2026-12-01T08:00:00.000Z',
      syncIntervalSeconds: 30,
      alertToggles: {
        voidOrder: true,
        shiftClosed: true,
        lowStock: true,
        upsPowerAlert: true,
      },
      autoUpdateEnabled: true,
      releaseFeedUrl: 'https://rubepos.com/releases/latest.json',
      allowedDownloadHosts: ['rubepos.com'],
      lastCheckedUpdateAtIso: '2026-12-01T09:00:00.000Z',
      lastDeliveredAtIso: '2026-12-01T09:05:00.000Z',
      lastSyncError: null,
    },
    hasTerminalToken: true,
    pendingOutboxCount: 2,
    deliveredOutboxCount: 14,
    failedOutboxCount: 0,
    workerRunning: true,
    pausedByUpsLowBattery: true,
    currentAppVersion: '4.0.0',
  };

  for (const loc of ['lo', 'en', 'th'] as const) {
    const fiscalConfig = loc === 'lo' ? DEFAULT_LA_FISCAL_CONFIG : DEFAULT_TH_FISCAL_CONFIG;

    const htmlCloudOffline = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { fiscalConfig, overrideLocale: loc },
        React.createElement(CloudCompanionSettingsCard, {
          outletId: 'OUTLET-HQ',
          isOwner: true,
          onRefreshState: async () => {},
          onToast: () => {},
        })
      )
    );

    const htmlCloudLinked = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { fiscalConfig, overrideLocale: loc },
        React.createElement(CloudCompanionSettingsCard, {
          outletId: 'OUTLET-HQ',
          initialStatus: linkedStatus,
          isOwner: true,
          onRefreshState: async () => {},
          onToast: () => {},
        })
      )
    );

    const htmlAutoUpdate = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { fiscalConfig, overrideLocale: loc },
        React.createElement(AutoUpdateSettingsCard, {
          initialStatus: linkedStatus,
          isOwner: false,
          hasActiveCartItems: true,
          onRefreshState: async () => {},
          onToast: () => {},
        })
      )
    );

    for (const [label, html] of [
      ['CloudCompanion(offline)', htmlCloudOffline],
      ['CloudCompanion(linked)', htmlCloudLinked],
      ['AutoUpdate', htmlAutoUpdate],
    ] as const) {
      assert.ok(html.length > 200, `Expected non-empty SSR HTML for ${label}`);
      assert.equal(html.includes('role="dialog"'), false, `Redundant role="dialog" found in ${label}`);
      assert.equal(html.includes('aria-modal='), false, `Redundant aria-modal found in ${label}`);
      if (loc === 'lo' || loc === 'en') {
        assert.equal(
          thaiRegex.test(html),
          false,
          `Thai script leaked into ${label} under locale=${loc}`
        );
      }
    }

    assert.ok(htmlCloudLinked.includes('owner@rubepos.la'));
    assert.ok(htmlAutoUpdate.includes('v4.0.0'));
    assert.ok(htmlAutoUpdate.includes('OWNER'));
  }
});

test('UI-SSR-05: 4-Mode UI Component & Compiled Rust-Embedded Staff Mobile SPA Isolation Audit', async () => {
  const esbuild = await import('esbuild');
  const React = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { createRequire } = await import('node:module');

  const appDir = path.resolve(import.meta.dirname, '../../packages/ui-presentation/src/app');
  const toImport = (rel: string) => path.join(appDir, rel);

  const entrySource = [
    `export { I18nProvider } from ${JSON.stringify(toImport('i18n/index.tsx'))};`,
    `export { PosCatalogStudioGrid } from ${JSON.stringify(toImport('components/pos/PosCatalogStudioGrid.tsx'))};`,
    `export { PosHeldBillsView } from ${JSON.stringify(toImport('components/pos/PosHeldBillsView.tsx'))};`,
    `export { PosCompletedReceiptsView } from ${JSON.stringify(toImport('components/pos/PosCompletedReceiptsView.tsx'))};`,
    `export { VoidOrderAuthModal } from ${JSON.stringify(toImport('components/VoidOrderAuthModal.tsx'))};`,
    `export { KdsWorkspace } from ${JSON.stringify(toImport('components/KdsWorkspace.tsx'))};`,
    `export { BomStudioWorkspace } from ${JSON.stringify(toImport('components/BomStudioWorkspace.tsx'))};`,
    `export { SystemSettingsWorkspace } from ${JSON.stringify(toImport('components/SystemSettingsWorkspace.tsx'))};`,
    `export { HilSimulatorDrawer } from ${JSON.stringify(toImport('components/HilSimulatorDrawer.tsx'))};`,
    `export { getLocalizedRoleLabel } from ${JSON.stringify(toImport('utils/rbac.ts'))};`,
    `export { getReceiptReferenceLabel, formatOrderTypeLabel } from ${JSON.stringify(toImport('utils/profile-domain.ts'))};`,
  ].join('\n');

  const built = await esbuild.build({
    stdin: { contents: entrySource, resolveDir: appDir, loader: 'tsx' },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    packages: 'external',
    logLevel: 'silent',
  });

  const cjsCode = built.outputFiles[0]!.text;
  const req = createRequire(import.meta.url);
  const cjsModule: { exports: Record<string, unknown> } = { exports: {} };
  new Function('exports', 'require', 'module', cjsCode)(cjsModule.exports, req, cjsModule);
  const mod = cjsModule.exports as Record<string, any>;

  const baseFiscal = {
    ...DEFAULT_TH_FISCAL_CONFIG,
    uiLocale: 'th' as const,
    receiptLocale: 'th' as const,
  };

  const renderTh = (el: React.ReactElement) =>
    renderToStaticMarkup(React.createElement(mod.I18nProvider, { fiscalConfig: baseFiscal }, el));

  assert.equal(mod.getLocalizedRoleLabel('KITCHEN', 'th', 'CONSTRUCTION'), 'ฝ่ายลานจัดวัสดุ (Yard)');
  assert.equal(mod.getLocalizedRoleLabel('KITCHEN', 'en', 'CONSTRUCTION'), 'Yard Picking');
  assert.ok(!mod.getReceiptReferenceLabel('CONSTRUCTION', 'th').includes('โต๊ะ'));
  assert.ok(!mod.getReceiptReferenceLabel('RETAIL', 'th').includes('โต๊ะ'));
  assert.ok(mod.getReceiptReferenceLabel('HOSPITALITY', 'th').includes('โต๊ะ'));
  assert.notEqual(mod.formatOrderTypeLabel('RETAIL', 'CONSTRUCTION', 'th'), 'RETAIL');

  const constructionKitVariant = {
    id: 'VAR-CONST-KIT-1',
    itemId: 'ITM-CONST-KIT-1',
    itemName: 'ชุดประตูไม้สักพร้อมวงกบ',
    variantName: 'ชุด',
    sku: 'CON-DOOR-KIT',
    barcode: null,
    categoryId: 'CAT-CONST-TOOLS',
    categoryName: 'เครื่องมือช่าง',
    kitchenStation: 'NONE',
    unitName: 'ชุด',
    priceSatang: 350_000,
    averageCostMicroBaht: 250_000_000,
    defaultPurchaseCostMicroBaht: 250_000_000,
    inStockMilli: 0,
    lowStockThresholdMilli: 5_000,
    optimalStockMilli: 20_000,
    isComposite: true,
    useProduction: false,
    isWeightedScale: false,
    active: true,
    imageUrl: null,
  };
  const constGridHtml = renderTh(
    React.createElement(mod.PosCatalogStudioGrid, {
      categoriesById: new Map(),
      handleProductSelect: () => {},
      inCartQtyByVariant: new Map(),
      posSubView: 'STUDIO_CARDS',
      profile: 'CONSTRUCTION',
      searchQuery: '',
      selectedCategoryId: 'ALL',
      sellableCatalog: [constructionKitVariant],
      setSearchQuery: () => {},
      setSelectedCategoryId: () => {},
    })
  );
  assert.ok(constGridHtml.includes('cm-bag-'), 'CONSTRUCTION artwork must render Construction Materials SVG');
  assert.ok(constGridHtml.includes('ชุดประกอบ'), 'CONSTRUCTION composite card must say ชุดประกอบ');
  assert.ok(!constGridHtml.includes('boba-liq-'), 'CONSTRUCTION must never render boba cup SVG');
  assert.ok(!constGridHtml.includes('btl-body-'), 'CONSTRUCTION must never render chilled bottle SVG');
  assert.ok(!constGridHtml.includes('สูตร BOM'), 'CONSTRUCTION must never say สูตร BOM');

  const ownerUser = { id: 'USR-1', username: 'owner', displayName: 'Owner', role: 'OWNER', active: true };
  const voidSummary = {
    mode: 'HELD_BILL_VOID',
    salesOrderId: 'HB-1',
    receiptNumber: 'REF-01',
    abbTaxInvoiceNo: null,
    totalSatang: 10_000,
  };
  const voidRetailHtml = renderTh(
    React.createElement(mod.VoidOrderAuthModal, {
      open: true,
      order: voidSummary,
      currentUser: ownerUser,
      profile: 'RETAIL',
      onClose: () => {},
      onVoidAuthorized: async () => {},
    })
  );
  assert.ok(!voidRetailHtml.includes('ครัวแจ้งวัตถุดิบหมด'), 'RETAIL void presets must not mention kitchen');
  assert.ok(!voidRetailHtml.includes('เปิดโต๊ะผิด'), 'RETAIL void presets must not mention tables');

  const voidConstHtml = renderTh(
    React.createElement(mod.VoidOrderAuthModal, {
      open: true,
      order: voidSummary,
      currentUser: ownerUser,
      profile: 'CONSTRUCTION',
      onClose: () => {},
      onVoidAuthorized: async () => {},
    })
  );
  assert.ok(voidConstHtml.includes('ลานวัสดุแจ้งของหมด'), 'CONSTRUCTION void presets must use Yard terminology');
  assert.ok(!voidConstHtml.includes('ครัวแจ้งวัตถุดิบหมด'), 'CONSTRUCTION void presets must not mention kitchen');
  assert.ok(!voidConstHtml.includes('เปิดโต๊ะผิด'), 'CONSTRUCTION void presets must not mention tables');

  const sampleHeld = {
    id: 'HB-99',
    outletId: 'OUTLET-HQ',
    referenceLabel: 'กข-4567',
    orderType: 'RETAIL',
    taxMode: 'INCLUSIVE',
    cart: [{ variantId: 'VAR-CONST-CEM', itemName: 'ปูนซีเมนต์ 50 กก.', kdsDispatched: true }],
    totalSatang: 14_500,
    heldByName: 'Cashier',
    heldAtIso: new Date().toISOString(),
  };
  const heldConstHtml = renderTh(
    React.createElement(mod.PosHeldBillsView, {
      currentUser: ownerUser,
      handleOpenVoidHeldBillModal: () => {},
      handleRecallHeldBill: async () => {},
      heldBills: [sampleHeld],
      outletId: 'OUTLET-HQ',
      posSubView: 'HELD_BILLS',
      profile: 'CONSTRUCTION',
      refreshServerHeldBills: async () => {},
      syncingHeldBills: false,
    })
  );
  assert.ok(heldConstHtml.includes('ส่งลานจัดวัสดุ (ล็อก)'), 'CONSTRUCTION held bill must say ส่งลานจัดวัสดุ (ล็อก)');
  assert.ok(!heldConstHtml.includes('ส่งครัว KDS'), 'CONSTRUCTION held bill must not say ส่งครัว KDS');

  const mixedTickets = [
    {
      kitchenOrderId: 'KO-BAR-1',
      salesOrderId: 'SO-1',
      outletId: 'OUTLET-HQ',
      station: 'BAR',
      queueNumber: 'T-05',
      status: 'QUEUED',
      sequenceId: 1,
      createdAt: new Date().toISOString(),
      items: [{ id: 'KI-1', itemSummaryText: 'ชานมไต้หวันพ่นไฟ', quantityMilli: 1_000, modifiersSummaryText: '' }],
    },
    {
      kitchenOrderId: 'KO-YARD-1',
      salesOrderId: 'SO-2',
      outletId: 'OUTLET-HQ',
      station: 'YARD_CEMENT_SAND',
      queueNumber: 'YARD-01',
      status: 'QUEUED',
      sequenceId: 2,
      createdAt: new Date().toISOString(),
      items: [{ id: 'KI-2', itemSummaryText: 'ปูนซีเมนต์ 50 กก.', quantityMilli: 2_000, modifiersSummaryText: '' }],
    },
  ];
  const yardHtml = renderTh(
    React.createElement(mod.KdsWorkspace, {
      outletId: 'OUTLET-HQ',
      profile: 'CONSTRUCTION',
      initialTickets: mixedTickets,
      onRefreshBootstrap: async () => {},
      onToast: () => {},
    })
  );
  assert.ok(yardHtml.includes('YARD-01'), 'Yard Picking must display YARD_* ticket');
  assert.ok(!yardHtml.includes('T-05'), 'Yard Picking must NEVER display café BAR ticket');
  assert.ok(yardHtml.includes('ทุกลานวัสดุ (All)'), 'Yard Picking must say ทุกลานวัสดุ (All)');
  assert.ok(yardHtml.includes('โซนลาน:'), 'Yard Picking ticket must say โซนลาน:');
  assert.ok(yardHtml.includes('เสียงแจ้งเตือน'), 'Yard Picking sound toggle must say เสียงแจ้งเตือน');
  assert.ok(!yardHtml.includes('เสียงกระดิ่ง'), 'Yard Picking must not say เสียงกระดิ่ง');

  const kdsHospHtml = renderTh(
    React.createElement(mod.KdsWorkspace, {
      outletId: 'OUTLET-HQ',
      profile: 'HOSPITALITY',
      initialTickets: mixedTickets,
      onRefreshBootstrap: async () => {},
      onToast: () => {},
    })
  );
  assert.ok(kdsHospHtml.includes('T-05'), 'Hospitality KDS must display BAR ticket');
  assert.ok(!kdsHospHtml.includes('YARD-01'), 'Hospitality KDS must NEVER display YARD_* ticket');

  const makeMockBootstrap = (profile: 'RETAIL' | 'HOSPITALITY' | 'HYBRID' | 'CONSTRUCTION') => ({
    profile,
    featureFlags: resolveProfileFeatureFlags(profile),
    fiscalConfig: baseFiscal,
    storeSettings: {
      storeName: 'Test Store',
      storeAddress: '',
      taxId: '0105567000123',
      branchCode: '00000',
      rdPosRegNo: 'E0100000001',
      promptPayId: '0812345678',
    },
    outlets: [{ id: 'OUTLET-HQ', code: 'HQ', name: 'HQ', isDefault: true }],
    categories: [],
    catalogDetailed: [constructionKitVariant],
    suppliers: [],
    modifierGroups: [],
    modifiers: [],
    bomEdges: [],
    staffUsers: [ownerUser],
    auditLogs: [],
    recentOrders: [],
    kdsTickets: [],
    drawerMovements: [],
    activeShift: null,
    printerConfig: { mode: 'SIMULATED_MEMORY', paperWidthMm: 80, autoKickDrawerOnCash: true },
    printer: { ready: true, pendingQueueLength: 0 },
    printerHealth: { paperReady: true, pendingSpoolCount: 0, printedCount: 0 },
    upsBanner: { severity: 'NONE', batteryChargePercent: 100, acPresent: true },
    cluster: {
      operatingMode: 'STANDALONE_IPC_ONLY',
      roleState: 'ACTIVE_LEADER',
      currentEpoch: 1,
      ipcStats: { readsRouted: 0, writesRouted: 0 },
    },
    ledgerInvariant: { valid: true },
    usbBackups: [],
    usbBackupConfig: { configuredDir: '', mirrorLocalFallback: true },
  });

  const bomConstHtml = renderTh(
    React.createElement(mod.BomStudioWorkspace, {
      outletId: 'OUTLET-HQ',
      bootstrap: makeMockBootstrap('CONSTRUCTION'),
      currentUser: ownerUser,
      simulationModeEnabled: true,
      onRefreshState: async () => {},
      onToast: () => {},
    })
  );
  assert.ok(bomConstHtml.includes('ชิ้นส่วน / วัสดุประกอบย่อย'), 'CONSTRUCTION BOM must say ชิ้นส่วน');
  assert.ok(bomConstHtml.includes('ต้นทุนชุดประกอบ (COGS)'), 'CONSTRUCTION BOM must say ต้นทุนชุดประกอบ (COGS)');
  assert.ok(!bomConstHtml.includes('วัตถุดิบ / ส่วนประกอบย่อย'), 'CONSTRUCTION BOM must not say วัตถุดิบ');

  const settingsRetailHtml = renderTh(
    React.createElement(mod.SystemSettingsWorkspace, {
      outletId: 'OUTLET-HQ',
      bootstrap: makeMockBootstrap('RETAIL'),
      currentUser: ownerUser,
      simulationModeEnabled: false,
      onToggleSimulationMode: () => {},
      onRefreshState: async () => {},
      onToast: () => {},
    })
  );
  assert.ok(!settingsRetailHtml.includes('สั่งอาหารจากโต๊ะ (QR)'), 'RETAIL Settings must hide Guest QR category');

  const settingsConstHtml = renderTh(
    React.createElement(mod.SystemSettingsWorkspace, {
      outletId: 'OUTLET-HQ',
      bootstrap: makeMockBootstrap('CONSTRUCTION'),
      currentUser: ownerUser,
      simulationModeEnabled: false,
      onToggleSimulationMode: () => {},
      onRefreshState: async () => {},
      onToast: () => {},
    })
  );
  assert.ok(!settingsConstHtml.includes('สั่งอาหารจากโต๊ะ (QR)'), 'CONSTRUCTION Settings must hide Guest QR category');

  const settingsHospHtml = renderTh(
    React.createElement(mod.SystemSettingsWorkspace, {
      outletId: 'OUTLET-HQ',
      bootstrap: makeMockBootstrap('HOSPITALITY'),
      currentUser: ownerUser,
      simulationModeEnabled: false,
      onToggleSimulationMode: () => {},
      onRefreshState: async () => {},
      onToast: () => {},
    })
  );
  assert.ok(settingsHospHtml.includes('สั่งอาหารจากโต๊ะ (QR)'), 'HOSPITALITY Settings must show Guest QR category');

  const hilConstHtml = renderTh(
    React.createElement(mod.HilSimulatorDrawer, {
      open: true,
      onClose: () => {},
      bootstrap: makeMockBootstrap('CONSTRUCTION'),
      lastPrintedReceipt: null,
      onInjectScannedBarcodeToPos: () => {},
      onRefreshState: async () => {},
      onToast: () => {},
    })
  );
  assert.ok(hilConstHtml.includes('8859001000015'), 'CONSTRUCTION HIL must show cement barcode preset');
  assert.ok(!hilConstHtml.includes('หมูสามชั้น'), 'CONSTRUCTION HIL must not show fresh pork preset');

  const hilHospHtml = renderTh(
    React.createElement(mod.HilSimulatorDrawer, {
      open: true,
      onClose: () => {},
      bootstrap: makeMockBootstrap('HOSPITALITY'),
      lastPrintedReceipt: null,
      onInjectScannedBarcodeToPos: () => {},
      onRefreshState: async () => {},
      onToast: () => {},
    })
  );
  assert.ok(hilHospHtml.includes('CAFE-MT-16'), 'HOSPITALITY HIL must show café SKU preset');
  assert.ok(!hilHospHtml.includes('หมูสามชั้น'), 'HOSPITALITY HIL must not show fresh pork preset');
  assert.ok(!hilHospHtml.includes('ตราชั่ง'), 'HOSPITALITY HIL must not mention scale barcodes');

  // Verify Rust-embedded Offline Staff Mobile Scanner SPA Bundle directly in packages/app-server/assets/
  const staffBundlePath = path.resolve(
    import.meta.dirname,
    '../../packages/app-server/assets/staff-scanner-client.bundle.js'
  );
  const staffBundleJs = fs.readFileSync(staffBundlePath, 'utf8');
  assert.ok(staffBundleJs.includes('businessProfile'), 'Staff SPA bundle must read session businessProfile');
  assert.ok(staffBundleJs.includes('unitPresets'), 'Staff SPA bundle must include profile unit preset definitions');
  assert.ok(staffBundleJs.includes('ปูนซีเมนต์ 50 กก.'), 'Staff SPA bundle must include Construction placeholder');
  assert.ok(staffBundleJs.includes('โซนลาน A-01'), 'Staff SPA bundle must include Construction yard notes placeholder');
  assert.ok(staffBundleJs.includes('ฐานข้อมูลออนไลน์'), 'Staff SPA bundle must include neutral online lookup label for Construction');
});
