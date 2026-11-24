import React, { useEffect, useMemo, useState } from 'react';
import {
  Bluetooth,
  BluetoothConnected,
  BluetoothOff,
  Check,
  Cloud,
  Copy,
  Download,
  KeyRound,
  Printer,
  RefreshCw,
  Save,
  ScanBarcode,
  Share2,
  Smartphone,
} from 'lucide-react';
import { apiRequest, downloadBridgeScriptFile } from '../lib/api.ts';
import {
  connectBluetoothPrinter,
  detectPlatformCapabilities,
  disconnectBluetoothPrinter,
  dispatchThermalPrint,
  getBluetoothPrinterState,
  loadDevicePrinterConfig,
  resolveEffectivePaperWidth,
  saveDevicePrinterConfig,
  subscribeBluetoothPrinterState,
  subscribeDevicePrinterConfig,
} from '../lib/thermalPrinter.ts';
import type {
  BluetoothPrinterState,
  DevicePrintMode,
  DevicePrinterConfig,
  RawBtTransport,
} from '../lib/thermalPrinter.ts';
import { ThermalReceipt } from './ThermalReceipt.tsx';
import type { PaperWidth, PrintJob, StoreSettings } from '../types/pos.ts';

interface PrinterAndHostingViewProps {
  settings: StoreSettings;
  isOwner: boolean;
  printJobs: PrintJob[];
  counterAutoPrint: boolean;
  onToggleCounterAutoPrint: () => void;
  onSettingsUpdated: (settings: StoreSettings) => void;
  onRefreshJobs: () => Promise<void>;
  onBrowserPrintJob: (job: PrintJob) => void;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}

export function PrinterAndHostingView({
  settings,
  isOwner,
  printJobs,
  counterAutoPrint,
  onToggleCounterAutoPrint,
  onSettingsUpdated,
  onRefreshJobs,
  onBrowserPrintJob,
  onNotify,
}: PrinterAndHostingViewProps) {
  const [form, setForm] = useState({
    storeName: settings.storeName,
    tagline: settings.tagline,
    address: settings.address,
    phone: settings.phone,
    currencySymbol: settings.currencySymbol,
    defaultPaperWidth: settings.defaultPaperWidth as PaperWidth,
    receiptFooter: settings.receiptFooter,
    printerName: settings.printerName,
  });
  const [savingSettings, setSavingSettings] = useState(false);
  const [togglingBarcode, setTogglingBarcode] = useState(false);
  const [revealedBridgeToken, setRevealedBridgeToken] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [previewWidth, setPreviewWidth] = useState<PaperWidth>(() =>
    resolveEffectivePaperWidth(settings.defaultPaperWidth)
  );
  const [sendingTest, setSendingTest] = useState(false);

  // Per-device Bluetooth / RawBT / iOS printer state
  const platform = useMemo(() => detectPlatformCapabilities(), []);
  const [deviceConfig, setDeviceConfig] = useState<DevicePrinterConfig>(() =>
    loadDevicePrinterConfig()
  );
  const [bleState, setBleState] = useState<BluetoothPrinterState>(() =>
    getBluetoothPrinterState()
  );
  const [deviceTestBusy, setDeviceTestBusy] = useState<DevicePrintMode | null>(null);

  useEffect(() => {
    const unsubCfg = subscribeDevicePrinterConfig(setDeviceConfig);
    const unsubBle = subscribeBluetoothPrinterState(setBleState);
    return () => {
      unsubCfg();
      unsubBle();
    };
  }, []);

  const serverOrigin = typeof window !== 'undefined' ? window.location.origin : 'https://pos.velvora.pk';

  function updateDeviceConfig(patch: Partial<DevicePrinterConfig>) {
    const next = saveDevicePrinterConfig(patch);
    setDeviceConfig(next);
    if (patch.paperWidthOverride) {
      setPreviewWidth(resolveEffectivePaperWidth(settings.defaultPaperWidth, next));
    }
  }

  async function handleConnectBle() {
    try {
      const state = await connectBluetoothPrinter();
      updateDeviceConfig({ mode: 'bluetooth' });
      onNotify(`Connected to ${state.deviceName || 'Bluetooth Thermal Printer'}.`, 'success');
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Could not connect to Bluetooth printer.',
        'error'
      );
    }
  }

  async function handleDeviceTestPrint(mode: DevicePrintMode) {
    setDeviceTestBusy(mode);
    try {
      const testPayload = {
        ...samplePayload,
        billNumber: 'VLV-BT-TEST',
        createdAt: new Date().toISOString(),
        customerName: 'Bluetooth Printer Test',
      };
      const effectiveWidth = resolveEffectivePaperWidth(previewWidth, deviceConfig);
      if (mode === 'browser') {
        onBrowserPrintJob({
          id: 0,
          billId: null,
          billNumber: testPayload.billNumber,
          paperWidth: effectiveWidth,
          status: 'pending',
          payload: testPayload,
          requestedBy: 'Test',
          errorMessage: null,
          createdAt: testPayload.createdAt,
          printedAt: null,
        });
        return;
      }
      const res = await dispatchThermalPrint(testPayload, effectiveWidth, mode);
      onNotify(res.message, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Thermal test print failed.', 'error');
    } finally {
      setDeviceTestBusy(null);
    }
  }

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    setSavingSettings(true);
    try {
      const res = await apiRequest<{ settings: StoreSettings }>('/api/settings', {
        method: 'PUT',
        body: form,
      });
      onSettingsUpdated(res.settings);
      onNotify('Store branding, receipt address, and printer defaults saved.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save settings.', 'error');
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleToggleBarcodeScanner() {
    if (!isOwner || togglingBarcode) return;
    setTogglingBarcode(true);
    try {
      const nextEnabled = !settings.barcodeScannerEnabled;
      const res = await apiRequest<{ settings: StoreSettings }>('/api/settings/barcode-scanner', {
        method: 'PATCH',
        body: { enabled: nextEnabled },
      });
      onSettingsUpdated(res.settings);
      onNotify(
        nextEnabled ? 'Barcode scanner enabled on New Bill.' : 'Barcode scanner disabled on New Bill.',
        'success'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to update barcode scanner setting.', 'error');
    } finally {
      setTogglingBarcode(false);
    }
  }

  async function handleRotateBridgeToken() {
    try {
      const res = await apiRequest<{ bridgeToken: string; settings: StoreSettings }>(
        '/api/settings/rotate-bridge-token',
        { method: 'POST' }
      );
      setRevealedBridgeToken(res.bridgeToken);
      onSettingsUpdated(res.settings);
      onNotify('New Local Print Bridge token generated. Copy it now — it is shown once.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not rotate bridge token.', 'error');
    }
  }

  async function handleSendTestPrint() {
    setSendingTest(true);
    try {
      await apiRequest('/api/print-jobs', {
        method: 'POST',
        body: { testPrint: true, paperWidth: previewWidth },
      });
      onNotify(`Queued ${previewWidth} test receipt to Cloud Print Queue.`, 'success');
      await onRefreshJobs();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to enqueue test print.', 'error');
    } finally {
      setSendingTest(false);
    }
  }

  async function handleUpdateJobStatus(job: PrintJob, status: 'pending' | 'printed') {
    try {
      await apiRequest(`/api/print-jobs/${job.id}`, {
        method: 'PATCH',
        body: { status },
      });
      await onRefreshJobs();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to update print job.', 'error');
    }
  }

  function copyText(key: string, text: string) {
    void navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((k) => (k === key ? null : k)), 1800);
  }

  const bridgeCommand = `VELVORA_SERVER_URL="${serverOrigin}" \\
VELVORA_BRIDGE_TOKEN="${revealedBridgeToken || 'YOUR_BRIDGE_TOKEN'}" \\
PRINTER_HOST="192.168.1.100" \\
PRINTER_PORT="9100" \\
node velvora-print-bridge.mjs`;

  const cloudflareTunnelCmd = `# 1. Install cloudflared & start VelVora Node.js POS
npm install && npm run build && NODE_ENV=production npm start

# 2. Expose securely under your Cloudflare domain (free HTTPS, zero port forwarding)
cloudflared tunnel --url http://localhost:3000`;

  const samplePayload = printJobs[0]?.payload ?? {
    storeName: form.storeName,
    tagline: form.tagline,
    address: form.address,
    phone: form.phone,
    currencySymbol: form.currencySymbol,
    receiptFooter: form.receiptFooter,
    billNumber: 'VLV-PREVIEW-001',
    createdAt: new Date().toISOString(),
    customerName: 'Ayesha Boutique Mailsi',
    cashierName: 'VelVora Counter',
    paymentMethod: 'cash' as const,
    subTotal: 3450,
    discount: 150,
    labour: 0,
    tax: 0,
    grandTotal: 3300,
    paidAmount: 3300,
    creditAmount: 0,
    items: [
      {
        name: 'VelVora Signature 2-Piece Lace Set',
        sku: 'VLV-LS301',
        size: '34C / M',
        color: 'Velvet Wine',
        priceTier: 'retail' as const,
        unitPrice: 3450,
        qty: 1,
        lineTotal: 3450,
      },
    ],
  };

  return (
    <div className="space-y-6">
      {/* SECTION 0: Mobile & Bluetooth Thermal Printer (Android RawBT, Direct BLE & iOS) */}
      <section className="bg-white border border-[#E9DFD9] rounded-xl overflow-hidden">
        <div className="p-5 border-b border-[#E9DFD9] flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#F8EFF1] text-[#6B1E33] flex items-center justify-center shrink-0">
              <Bluetooth className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-display text-2xl font-semibold text-[#2B1D1B] leading-tight">
                Bluetooth &amp; Mobile Thermal Printer (This Device)
              </h2>
              <p className="text-xs text-[#6E5A56] mt-0.5">
                Choose how receipts print from this phone, tablet, or computer. Saved automatically on this device.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-mono text-[11px] text-[#6E5A56] px-2.5 py-1.5 rounded-lg bg-[#FAF7F4] border border-[#E9DFD9]">
              Active Mode:{' '}
              <strong className="text-[#6B1E33]">
                {deviceConfig.mode === 'rawbt'
                  ? 'RawBT (Android)'
                  : deviceConfig.mode === 'bluetooth'
                    ? bleState.connected
                      ? `BLE (${bleState.deviceName})`
                      : 'Bluetooth BLE'
                    : deviceConfig.mode === 'share-image'
                      ? 'Share to Printer App'
                      : 'Browser Print'}
              </strong>
            </span>
          </div>
        </div>

        <div className="p-5 space-y-5">
          {/* 4 Print Mode Selector Cards */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {/* MODE 1: RawBT App (Android Bluetooth) */}
            <div
              className={`rounded-xl border p-4 transition-colors ${
                deviceConfig.mode === 'rawbt'
                  ? 'border-[#6B1E33] bg-[#F8EFF1]/60'
                  : 'border-[#E9DFD9] bg-[#FAF7F4]/50 hover:border-[#C98A97]'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    updateDeviceConfig({ mode: 'rawbt' });
                    onNotify('This device will now print directly to RawBT Bluetooth printer.', 'success');
                  }}
                  className="text-left flex-1 cursor-pointer"
                >
                  <div className="flex items-center gap-2">
                    <Smartphone className="w-4 h-4 text-[#6B1E33] shrink-0" />
                    <span className="text-sm font-semibold text-[#2B1D1B]">
                      RawBT App (Android Bluetooth)
                    </span>
                    {platform.isAndroid && (
                      <span className="text-[10px] font-mono font-semibold uppercase tracking-wide text-[#6B1E33]">
                        Recommended
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[#6E5A56] mt-1 leading-relaxed">
                    Sends raw ESC/POS commands directly to your installed RawBT app so your already-paired Classic or BLE Bluetooth printer prints receipts in 1 tap.
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => updateDeviceConfig({ mode: 'rawbt' })}
                  className={`h-8 px-2.5 rounded-md text-xs font-semibold shrink-0 cursor-pointer ${
                    deviceConfig.mode === 'rawbt'
                      ? 'bg-[#6B1E33] text-white'
                      : 'bg-white border border-[#E9DFD9] text-[#2B1D1B]'
                  }`}
                >
                  {deviceConfig.mode === 'rawbt' ? 'Active' : 'Use RawBT'}
                </button>
              </div>

              <div className="mt-3 pt-3 border-t border-[#E9DFD9] flex flex-wrap items-center justify-between gap-2">
                <label className="flex items-center gap-2 text-xs text-[#6E5A56]">
                  <span>Delivery:</span>
                  <select
                    value={deviceConfig.rawBtTransport}
                    onChange={(e) =>
                      updateDeviceConfig({
                        rawBtTransport: e.target.value as RawBtTransport,
                      })
                    }
                    className="h-8 px-2 rounded-md border border-[#E9DFD9] bg-white text-xs text-[#2B1D1B] focus:outline-none focus:border-[#6B1E33]"
                  >
                    <option value="intent">Android Intent (Chrome / PWA)</option>
                    <option value="scheme">Direct rawbt: Link (Firefox / Samsung)</option>
                    <option value="websocket">RawBT WebSocket (localhost:40213)</option>
                  </select>
                </label>

                <button
                  type="button"
                  disabled={deviceTestBusy === 'rawbt'}
                  onClick={() => {
                    updateDeviceConfig({ mode: 'rawbt' });
                    void handleDeviceTestPrint('rawbt');
                  }}
                  className="h-8 px-3 rounded-md bg-[#6B1E33] hover:bg-[#541627] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>{deviceTestBusy === 'rawbt' ? 'Sending...' : 'Test Print RawBT'}</span>
                </button>
              </div>
            </div>

            {/* MODE 2: Direct Bluetooth (Web BLE) */}
            <div
              className={`rounded-xl border p-4 transition-colors ${
                deviceConfig.mode === 'bluetooth'
                  ? 'border-[#6B1E33] bg-[#F8EFF1]/60'
                  : 'border-[#E9DFD9] bg-[#FAF7F4]/50 hover:border-[#C98A97]'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <button
                  type="button"
                  onClick={() => updateDeviceConfig({ mode: 'bluetooth' })}
                  className="text-left flex-1 cursor-pointer"
                >
                  <div className="flex items-center gap-2">
                    {bleState.connected ? (
                      <BluetoothConnected className="w-4 h-4 text-[#2E7D5B] shrink-0" />
                    ) : (
                      <Bluetooth className="w-4 h-4 text-[#6B1E33] shrink-0" />
                    )}
                    <span className="text-sm font-semibold text-[#2B1D1B]">
                      Direct Bluetooth (Web BLE)
                    </span>
                  </div>
                  <p className="text-xs text-[#6E5A56] mt-1 leading-relaxed">
                    Pair BLE 58mm/80mm thermal printers directly in Chrome/Edge (Android &amp; Desktop) or in the free <strong>Bluefy</strong> browser on iPhone/iPad — no RawBT needed.
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => updateDeviceConfig({ mode: 'bluetooth' })}
                  className={`h-8 px-2.5 rounded-md text-xs font-semibold shrink-0 cursor-pointer ${
                    deviceConfig.mode === 'bluetooth'
                      ? 'bg-[#6B1E33] text-white'
                      : 'bg-white border border-[#E9DFD9] text-[#2B1D1B]'
                  }`}
                >
                  {deviceConfig.mode === 'bluetooth' ? 'Active' : 'Use BLE'}
                </button>
              </div>

              <div className="mt-3 pt-3 border-t border-[#E9DFD9] flex flex-wrap items-center justify-between gap-2">
                {bleState.connected ? (
                  <div className="flex items-center gap-2 text-xs text-[#2E7D5B] font-semibold">
                    <span>Connected: {bleState.deviceName}</span>
                    <button
                      type="button"
                      onClick={() => {
                        disconnectBluetoothPrinter();
                        onNotify('Bluetooth printer disconnected.', 'success');
                      }}
                      className="h-7 px-2 rounded border border-[#E9DFD9] bg-white text-[#6E5A56] hover:text-[#B91C1C] font-medium inline-flex items-center gap-1 cursor-pointer"
                    >
                      <BluetoothOff className="w-3 h-3" />
                      <span>Disconnect</span>
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={bleState.connecting}
                    onClick={() => void handleConnectBle()}
                    className="h-8 px-3 rounded-md border border-[#6B1E33] bg-white hover:bg-[#F8EFF1] text-[#6B1E33] text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
                  >
                    <Bluetooth className="w-3.5 h-3.5" />
                    <span>
                      {bleState.connecting ? 'Searching...' : 'Connect Bluetooth Printer'}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={deviceTestBusy === 'bluetooth' || !bleState.supported}
                  onClick={() => {
                    updateDeviceConfig({ mode: 'bluetooth' });
                    void handleDeviceTestPrint('bluetooth');
                  }}
                  className="h-8 px-3 rounded-md bg-[#6B1E33] hover:bg-[#541627] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>{deviceTestBusy === 'bluetooth' ? 'Printing...' : 'Test Print BLE'}</span>
                </button>
              </div>

              {!bleState.supported && (
                <div className="mt-2 text-[11px] text-[#B45309] leading-relaxed">
                  {platform.isIOS
                    ? 'iOS Safari does not expose Web Bluetooth. Use "Share to Printer App" on Safari, or open VelVora POS inside Bluefy — Web BLE Browser (free on App Store) for direct BLE.'
                    : 'This browser does not expose Web Bluetooth. Use Chrome/Edge or select RawBT mode on Android.'}
                </div>
              )}
            </div>

            {/* MODE 3: iOS & Mobile Share to Printer App (Thermal PNG) */}
            <div
              className={`rounded-xl border p-4 transition-colors ${
                deviceConfig.mode === 'share-image'
                  ? 'border-[#6B1E33] bg-[#F8EFF1]/60'
                  : 'border-[#E9DFD9] bg-[#FAF7F4]/50 hover:border-[#C98A97]'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    updateDeviceConfig({ mode: 'share-image' });
                    onNotify('This device will now share crisp thermal receipt images to your printer app.', 'success');
                  }}
                  className="text-left flex-1 cursor-pointer"
                >
                  <div className="flex items-center gap-2">
                    <Share2 className="w-4 h-4 text-[#6B1E33] shrink-0" />
                    <span className="text-sm font-semibold text-[#2B1D1B]">
                      Share to Printer App (iOS Safari / Android)
                    </span>
                    {platform.isIOS && (
                      <span className="text-[10px] font-mono font-semibold uppercase tracking-wide text-[#6B1E33]">
                        Best for iOS Safari
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[#6E5A56] mt-1 leading-relaxed">
                    Generates a crisp 58mm (384px) or 80mm (576px) thermal PNG receipt and opens your phone&apos;s Share Sheet — tap your Bluetooth thermal printer app (or WhatsApp) to print.
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => updateDeviceConfig({ mode: 'share-image' })}
                  className={`h-8 px-2.5 rounded-md text-xs font-semibold shrink-0 cursor-pointer ${
                    deviceConfig.mode === 'share-image'
                      ? 'bg-[#6B1E33] text-white'
                      : 'bg-white border border-[#E9DFD9] text-[#2B1D1B]'
                  }`}
                >
                  {deviceConfig.mode === 'share-image' ? 'Active' : 'Use Share'}
                </button>
              </div>

              <div className="mt-3 pt-3 border-t border-[#E9DFD9] flex items-center justify-between gap-2">
                <span className="text-[11px] text-[#6E5A56]">
                  Works with iPhone/iPad printer apps, RawBT Share, &amp; WhatsApp
                </span>
                <button
                  type="button"
                  disabled={deviceTestBusy === 'share-image'}
                  onClick={() => {
                    updateDeviceConfig({ mode: 'share-image' });
                    void handleDeviceTestPrint('share-image');
                  }}
                  className="h-8 px-3 rounded-md bg-[#6B1E33] hover:bg-[#541627] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60 shrink-0 cursor-pointer"
                >
                  <Share2 className="w-3.5 h-3.5" />
                  <span>{deviceTestBusy === 'share-image' ? 'Building...' : 'Test Share'}</span>
                </button>
              </div>
            </div>

            {/* MODE 4: System / Browser Print */}
            <div
              className={`rounded-xl border p-4 transition-colors ${
                deviceConfig.mode === 'browser'
                  ? 'border-[#6B1E33] bg-[#F8EFF1]/60'
                  : 'border-[#E9DFD9] bg-[#FAF7F4]/50 hover:border-[#C98A97]'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <button
                  type="button"
                  onClick={() => updateDeviceConfig({ mode: 'browser' })}
                  className="text-left flex-1 cursor-pointer"
                >
                  <div className="flex items-center gap-2">
                    <Printer className="w-4 h-4 text-[#6B1E33] shrink-0" />
                    <span className="text-sm font-semibold text-[#2B1D1B]">
                      Browser / System Print
                    </span>
                  </div>
                  <p className="text-xs text-[#6E5A56] mt-1 leading-relaxed">
                    Uses your computer or phone&apos;s standard print dialog for USB thermal printers, AirPrint Wi-Fi printers, or Android Print Services.
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => updateDeviceConfig({ mode: 'browser' })}
                  className={`h-8 px-2.5 rounded-md text-xs font-semibold shrink-0 cursor-pointer ${
                    deviceConfig.mode === 'browser'
                      ? 'bg-[#6B1E33] text-white'
                      : 'bg-white border border-[#E9DFD9] text-[#2B1D1B]'
                  }`}
                >
                  {deviceConfig.mode === 'browser' ? 'Active' : 'Use Browser'}
                </button>
              </div>

              <div className="mt-3 pt-3 border-t border-[#E9DFD9] flex items-center justify-between gap-2">
                <span className="text-[11px] text-[#6E5A56]">
                  Best for Desktop USB / LAN / AirPrint
                </span>
                <button
                  type="button"
                  onClick={() => {
                    updateDeviceConfig({ mode: 'browser' });
                    void handleDeviceTestPrint('browser');
                  }}
                  className="h-8 px-3 rounded-md border border-[#E9DFD9] bg-white hover:bg-[#FAF7F4] text-[#2B1D1B] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Test System Print</span>
                </button>
              </div>
            </div>
          </div>

          {/* Thermal Paper Width & Cut Controls (Device-Local) */}
          <div className="p-4 rounded-xl bg-[#FAF7F4] border border-[#E9DFD9] grid grid-cols-1 md:grid-cols-3 gap-4 items-center">
            <label className="block">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#6E5A56]">
                This Device Paper Width
              </span>
              <select
                value={deviceConfig.paperWidthOverride}
                onChange={(e) =>
                  updateDeviceConfig({
                    paperWidthOverride: e.target.value as PaperWidth | 'store-default',
                  })
                }
                className="mt-1 w-full h-9 px-2.5 rounded-lg border border-[#E9DFD9] bg-white font-mono text-xs text-[#2B1D1B] focus:outline-none focus:border-[#6B1E33]"
              >
                <option value="store-default">
                  Store Default ({settings.defaultPaperWidth})
                </option>
                <option value="58mm">58mm Bluetooth (32 cols)</option>
                <option value="80mm">80mm Thermal (48 cols)</option>
              </select>
            </label>

            <label className="block">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#6E5A56]">
                Paper Feed Before Tear
              </span>
              <select
                value={deviceConfig.feedLines}
                onChange={(e) =>
                  updateDeviceConfig({ feedLines: Number(e.target.value) })
                }
                className="mt-1 w-full h-9 px-2.5 rounded-lg border border-[#E9DFD9] bg-white font-mono text-xs text-[#2B1D1B] focus:outline-none focus:border-[#6B1E33]"
              >
                <option value={2}>2 lines (compact)</option>
                <option value={3}>3 lines (standard)</option>
                <option value={4}>4 lines (portable tear bar)</option>
                <option value={5}>5 lines (extra margin)</option>
              </select>
            </label>

            <div className="flex items-center justify-between md:justify-end gap-3 pt-2 md:pt-4">
              <div className="text-xs">
                <div className="font-semibold text-[#2B1D1B]">Auto-Cut Command</div>
                <div className="text-[11px] text-[#6E5A56]">Turn OFF for mini cutters without blade</div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={deviceConfig.autoCut}
                onClick={() => updateDeviceConfig({ autoCut: !deviceConfig.autoCut })}
                className={`h-9 px-3 rounded-lg border text-xs font-semibold shrink-0 cursor-pointer ${
                  deviceConfig.autoCut
                    ? 'bg-[#6B1E33] border-[#6B1E33] text-white'
                    : 'bg-white border-[#E9DFD9] text-[#2B1D1B]'
                }`}
              >
                {deviceConfig.autoCut ? 'Cut ON' : 'Cut OFF'}
              </button>
            </div>
          </div>

          {/* Quick Platform Setup Checklist (Android RawBT vs iOS) */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 text-xs">
            <div className="p-3.5 rounded-xl border border-[#E9DFD9] bg-white">
              <div className="font-semibold text-[#6B1E33]">
                Android Setup (with RawBT — Ready in 10 Seconds)
              </div>
              <ol className="mt-1.5 space-y-1 text-[#6E5A56] list-decimal list-inside leading-relaxed">
                <li>Keep your Bluetooth thermal printer connected in the <strong>RawBT</strong> app.</li>
                <li>Select <strong>RawBT App (Android Bluetooth)</strong> above (or right inside any Bill Receipt popup).</li>
                <li>Tap <strong>Test Print RawBT</strong> — Chrome/PWA hands the ESC/POS receipt straight to RawBT and prints immediately.</li>
                <li>If using a 58mm portable printer, set <strong>This Device Paper Width</strong> to <strong>58mm</strong>.</li>
              </ol>
            </div>

            <div className="p-3.5 rounded-xl border border-[#E9DFD9] bg-white">
              <div className="font-semibold text-[#6B1E33]">
                iOS Setup (iPhone &amp; iPad Bluetooth Thermal Printer)
              </div>
              <ol className="mt-1.5 space-y-1 text-[#6E5A56] list-decimal list-inside leading-relaxed">
                <li><strong>Option A (Safari / Home Screen App):</strong> Select <strong>Share to Printer App</strong>, tap Print, and pick your iOS Bluetooth thermal printer app (e.g. Bluetooth Print, Thermal Printer, Rongta, Xprinter, Munbyn) from the Share Sheet.</li>
                <li><strong>Option B (1-Tap Direct Bluetooth on iOS):</strong> Open VelVora POS inside the free <strong>Bluefy — Web BLE Browser</strong> (App Store), then tap <strong>Connect Bluetooth Printer</strong> above.</li>
              </ol>
            </div>
          </div>
        </div>
      </section>

      {/* SECTION 1: Cloud Print Queue & Counter Station */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <div className="xl:col-span-7 bg-white border border-[#E9DFD9] rounded-xl overflow-hidden">
          <div className="p-5 border-b border-[#E9DFD9] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-2xl font-semibold text-[#2B1D1B]">
                Cloud Thermal Print Queue
              </h2>
              <p className="text-xs text-[#6E5A56] mt-0.5">
                Bills sent from any phone, tablet, or desktop queue here for your counter thermal printer.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onToggleCounterAutoPrint}
                className={`h-9 px-3 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  counterAutoPrint
                    ? 'bg-[#2E7D5B] border-[#2E7D5B] text-white'
                    : 'bg-[#FAF7F4] border-[#E9DFD9] text-[#2B1D1B]'
                }`}
              >
                {counterAutoPrint ? 'Counter Auto-Print: ON' : 'Counter Auto-Print: OFF'}
              </button>
              <button
                type="button"
                disabled={sendingTest}
                onClick={() => void handleSendTestPrint()}
                className="h-9 px-3.5 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Send Test Print</span>
              </button>
            </div>
          </div>

          <div className="divide-y divide-[#E9DFD9] max-h-[420px] overflow-y-auto">
            {printJobs.length === 0 ? (
              <div className="p-10 text-center text-sm text-[#6E5A56]">
                No thermal print jobs queued yet. Tap "Send Test Print" or complete a bill.
              </div>
            ) : (
              printJobs.map((job) => (
                <div
                  key={job.id}
                  className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                >
                  <div>
                    <div className="flex items-center gap-2 text-sm">
                      <span className="font-mono font-semibold text-[#2B1D1B]">{job.billNumber}</span>
                      <span className="text-[#E9DFD9]">·</span>
                      <span className="font-mono text-xs text-[#6E5A56]">{job.paperWidth}</span>
                      <span className="text-[#E9DFD9]">·</span>
                      <span
                        className={`text-xs font-semibold capitalize ${
                          job.status === 'printed'
                            ? 'text-[#2E7D5B]'
                            : job.status === 'failed'
                              ? 'text-[#B91C1C]'
                              : 'text-[#B45309]'
                        }`}
                      >
                        {job.status}
                      </span>
                    </div>
                    <div className="text-xs text-[#6E5A56] mt-0.5">
                      {job.payload.customerName} · Requested by {job.requestedBy} ·{' '}
                      {new Date(job.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </div>
                    {job.errorMessage && (
                      <div className="text-xs text-[#B91C1C] mt-0.5">{job.errorMessage}</div>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => onBrowserPrintJob(job)}
                      className="h-8 px-2.5 rounded-md border border-[#E9DFD9] hover:bg-[#FAF7F4] text-xs font-medium text-[#2B1D1B] cursor-pointer"
                    >
                      Print Here
                    </button>
                    {job.status !== 'printed' && (
                      <button
                        type="button"
                        onClick={() => void handleUpdateJobStatus(job, 'printed')}
                        className="h-8 px-2.5 rounded-md border border-[#E9DFD9] hover:bg-[#FAF7F4] text-xs font-medium text-[#2E7D5B] cursor-pointer"
                      >
                        Mark Printed
                      </button>
                    )}
                    {job.status !== 'pending' && (
                      <button
                        type="button"
                        onClick={() => void handleUpdateJobStatus(job, 'pending')}
                        aria-label="Retry print job"
                        className="h-8 px-2.5 rounded-md border border-[#E9DFD9] hover:bg-[#FAF7F4] text-xs font-medium text-[#6B1E33] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <RefreshCw className="w-3 h-3" />
                        <span>Requeue</span>
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Live Branded Thermal Receipt Preview */}
        <div className="xl:col-span-5 bg-white border border-[#E9DFD9] rounded-xl p-5">
          <div className="flex items-center justify-between gap-2 pb-4 border-b border-[#E9DFD9]">
            <div>
              <h3 className="font-display text-xl font-semibold text-[#2B1D1B]">
                Live Thermal Receipt Preview
              </h3>
              <p className="text-xs text-[#6E5A56]">Includes official VelVora mark & Mailsi contact</p>
            </div>
            <div className="inline-flex items-center p-0.5 bg-[#FAF7F4] border border-[#E9DFD9] rounded-md">
              {(['58mm', '80mm'] as const).map((w) => (
                <button
                  key={w}
                  type="button"
                  onClick={() => setPreviewWidth(w)}
                  className={`px-2.5 py-1 text-xs font-mono rounded cursor-pointer ${
                    previewWidth === w ? 'bg-[#6B1E33] text-white' : 'text-[#6E5A56]'
                  }`}
                >
                  {w}
                </button>
              ))}
            </div>
          </div>
          <div className="pt-5 overflow-x-auto">
            <ThermalReceipt payload={samplePayload} paperWidth={previewWidth} />
          </div>
        </div>
      </section>

      {/* SECTION 2: Local Node.js ESC/POS Print Bridge & Cloudflare Hosting */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Local Print Bridge Card */}
        <div className="bg-white border border-[#E9DFD9] rounded-xl p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="font-display text-2xl font-semibold text-[#2B1D1B]">
                Local Node.js ESC/POS Print Bridge
              </h3>
              <p className="text-xs text-[#6E5A56] mt-0.5">
                Run this zero-dependency Node.js script on your shop counter PC or Raspberry Pi to print bills over the internet directly to a LAN (TCP 9100) or USB thermal printer.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleRotateBridgeToken()}
              className="h-10 px-3.5 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>{settings.hasBridgeToken ? 'Rotate Bridge Token' : 'Generate Bridge Token'}</span>
            </button>
            <button
              type="button"
              onClick={() =>
                void downloadBridgeScriptFile().catch((err) =>
                  onNotify(err instanceof Error ? err.message : 'Download failed', 'error')
                )
              }
              className="h-10 px-3.5 rounded-lg border border-[#E9DFD9] hover:bg-[#FAF7F4] text-xs font-semibold text-[#2B1D1B] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-[#6B1E33]" />
              <span>Download velvora-print-bridge.mjs</span>
            </button>
          </div>

          {revealedBridgeToken && (
            <div className="p-3 rounded-lg bg-[#F8EFF1] border border-[#C98A97] text-xs">
              <div className="font-semibold text-[#6B1E33]">
                New Bridge Token (copy now — stored hashed on server):
              </div>
              <div className="mt-1.5 flex items-center justify-between gap-2">
                <code className="font-mono text-[11px] break-all text-[#2B1D1B]">
                  {revealedBridgeToken}
                </code>
                <button
                  type="button"
                  onClick={() => copyText('token', revealedBridgeToken)}
                  className="px-2.5 py-1 rounded bg-white border border-[#E9DFD9] text-[#2B1D1B] shrink-0 cursor-pointer"
                >
                  {copiedKey === 'token' ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>
          )}

          <div className="relative">
            <pre className="p-3.5 rounded-lg bg-[#2B1D1B] text-[#FAF7F4] font-mono text-[11px] overflow-x-auto leading-relaxed">
              {bridgeCommand}
            </pre>
            <button
              type="button"
              onClick={() => copyText('bridge', bridgeCommand)}
              className="absolute top-2.5 right-2.5 h-7 px-2 rounded bg-white/15 hover:bg-white/25 text-white text-[11px] inline-flex items-center gap-1 cursor-pointer"
            >
              {copiedKey === 'bridge' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
              <span>{copiedKey === 'bridge' ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
        </div>

        {/* Cloudflare Hosting Guide */}
        <div className="bg-white border border-[#E9DFD9] rounded-xl p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Cloud className="w-5 h-5 text-[#6B1E33]" />
            <h3 className="font-display text-2xl font-semibold text-[#2B1D1B]">
              Cloudflare Hosting Setup
            </h3>
          </div>
          <p className="text-xs text-[#6E5A56] leading-relaxed">
            Host your full-stack Node.js + React VelVora POS securely under your domain with Cloudflare:
          </p>

          <div className="space-y-3 text-xs text-[#2B1D1B]">
            <div className="p-3 rounded-lg bg-[#FAF7F4] border border-[#E9DFD9]">
              <div className="font-semibold text-[#6B1E33]">
                Option 1 (Recommended): Cloudflare Tunnel + Node.js Server
              </div>
              <p className="text-[#6E5A56] mt-1">
                Runs Node.js + SQLite on your counter PC or VPS and exposes it via free Cloudflare HTTPS with zero router port-forwarding.
              </p>
            </div>

            <div className="relative">
              <pre className="p-3.5 rounded-lg bg-[#2B1D1B] text-[#FAF7F4] font-mono text-[11px] overflow-x-auto leading-relaxed">
                {cloudflareTunnelCmd}
              </pre>
              <button
                type="button"
                onClick={() => copyText('cf', cloudflareTunnelCmd)}
                className="absolute top-2.5 right-2.5 h-7 px-2 rounded bg-white/15 hover:bg-white/25 text-white text-[11px] inline-flex items-center gap-1 cursor-pointer"
              >
                {copiedKey === 'cf' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                <span>{copiedKey === 'cf' ? 'Copied' : 'Copy'}</span>
              </button>
            </div>

            <div className="p-3 rounded-lg bg-[#FAF7F4] border border-[#E9DFD9]">
              <div className="font-semibold text-[#2B1D1B]">
                Option 2: Cloudflare Pages (React) + Node.js API
              </div>
              <p className="text-[#6E5A56] mt-1">
                In Cloudflare Pages, set Build Command <code className="font-mono text-[#2B1D1B]">npm run build</code>, Output Directory <code className="font-mono text-[#2B1D1B]">dist</code>, and env <code className="font-mono text-[#2B1D1B]">VITE_API_URL</code> to your Node.js server URL (add your Pages URL to <code className="font-mono text-[#2B1D1B]">ALLOWED_ORIGINS</code> on the server).
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* SECTION 3: Store Branding, Hardware Controls & Receipt Info */}
      <section className="bg-white border border-[#E9DFD9] rounded-xl p-5">
        <div className="pb-4 border-b border-[#E9DFD9]">
          <h3 className="font-display text-2xl font-semibold text-[#2B1D1B]">
            Store Identity, Receipt & PDF Report Settings
          </h3>
          <p className="text-xs text-[#6E5A56] mt-0.5">
            Printed alongside your VelVora logo on every thermal bill and downloadable PDF sales report.
          </p>
        </div>

        {isOwner && (
          <div className="mt-4 p-4 rounded-xl bg-[#FAF7F4] border border-[#E9DFD9] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-[#F8EFF1] text-[#6B1E33] flex items-center justify-center shrink-0">
                <ScanBarcode className="w-4 h-4" />
              </div>
              <div>
                <div className="text-sm font-semibold text-[#2B1D1B]">
                  Barcode / SKU Scanner Input (New Bill)
                </div>
                <p className="text-xs text-[#6E5A56] mt-0.5">
                  Owner control: when turned ON, the barcode scanner bar appears on New Bill and automatically adds matching SKU products to the cart on scan.
                </p>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.barcodeScannerEnabled}
              disabled={togglingBarcode}
              onClick={() => void handleToggleBarcodeScanner()}
              className={`h-10 px-3.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-2.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors disabled:opacity-60 ${
                settings.barcodeScannerEnabled
                  ? 'bg-[#6B1E33] border-[#6B1E33] text-white'
                  : 'bg-white border-[#E9DFD9] text-[#2B1D1B] hover:bg-[#F8EFF1]'
              }`}
            >
              <span
                className={`w-8 h-4 rounded-full relative transition-colors inline-block ${
                  settings.barcodeScannerEnabled ? 'bg-white/30' : 'bg-[#D6C7C0]'
                }`}
              >
                <span
                  className={`w-3 h-3 rounded-full bg-white absolute top-0.5 transition-transform ${
                    settings.barcodeScannerEnabled ? 'translate-x-4' : 'translate-x-0.5'
                  }`}
                />
              </span>
              <span>{settings.barcodeScannerEnabled ? 'Barcode ON' : 'Barcode OFF'}</span>
            </button>
          </div>
        )}

        <form onSubmit={handleSaveSettings} className="pt-4 grid grid-cols-1 md:grid-cols-2 gap-4">
          <label className="block">
            <span className="text-xs font-medium text-[#6E5A56]">Brand / Store Name</span>
            <input
              type="text"
              required
              value={form.storeName}
              onChange={(e) => setForm({ ...form, storeName: e.target.value })}
              className="mt-1 w-full h-11 px-3 rounded-lg border border-[#E9DFD9] text-sm focus:outline-none focus:border-[#6B1E33]"
            />
          </label>

          <label className="block">
            <span className="text-xs font-medium text-[#6E5A56]">Tagline</span>
            <input
              type="text"
              value={form.tagline}
              onChange={(e) => setForm({ ...form, tagline: e.target.value })}
              className="mt-1 w-full h-11 px-3 rounded-lg border border-[#E9DFD9] text-sm focus:outline-none focus:border-[#6B1E33]"
            />
          </label>

          <label className="block md:col-span-2">
            <span className="text-xs font-medium text-[#6E5A56]">Shop Address (printed on Bills & PDF Reports)</span>
            <input
              type="text"
              required
              value={form.address}
              onChange={(e) => setForm({ ...form, address: e.target.value })}
              className="mt-1 w-full h-11 px-3 rounded-lg border border-[#E9DFD9] text-sm focus:outline-none focus:border-[#6B1E33]"
            />
          </label>

          <label className="block">
            <span className="text-xs font-medium text-[#6E5A56]">Contact Number (printed on Bills & PDF Reports)</span>
            <input
              type="text"
              required
              value={form.phone}
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
              className="mt-1 w-full h-11 px-3 rounded-lg border border-[#E9DFD9] font-mono text-sm focus:outline-none focus:border-[#6B1E33]"
            />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="text-xs font-medium text-[#6E5A56]">Currency Symbol</span>
              <input
                type="text"
                required
                value={form.currencySymbol}
                onChange={(e) => setForm({ ...form, currencySymbol: e.target.value })}
                className="mt-1 w-full h-11 px-3 rounded-lg border border-[#E9DFD9] font-mono text-sm focus:outline-none focus:border-[#6B1E33]"
              />
            </label>
            <label className="block">
              <span className="text-xs font-medium text-[#6E5A56]">Default Paper Width</span>
              <select
                value={form.defaultPaperWidth}
                onChange={(e) =>
                  setForm({ ...form, defaultPaperWidth: e.target.value as PaperWidth })
                }
                className="mt-1 w-full h-11 px-3 rounded-lg border border-[#E9DFD9] bg-white font-mono text-sm focus:outline-none focus:border-[#6B1E33]"
              >
                <option value="80mm">80mm Thermal</option>
                <option value="58mm">58mm Thermal</option>
              </select>
            </label>
          </div>

          <label className="block md:col-span-2">
            <span className="text-xs font-medium text-[#6E5A56]">Receipt Footer Message</span>
            <input
              type="text"
              value={form.receiptFooter}
              onChange={(e) => setForm({ ...form, receiptFooter: e.target.value })}
              className="mt-1 w-full h-11 px-3 rounded-lg border border-[#E9DFD9] text-sm focus:outline-none focus:border-[#6B1E33]"
            />
          </label>

          <div className="md:col-span-2 flex justify-end pt-1">
            <button
              type="submit"
              disabled={savingSettings}
              className="h-11 px-5 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
            >
              <Save className="w-4 h-4" />
              <span>{savingSettings ? 'Saving Settings...' : 'Save Store & Receipt Settings'}</span>
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
