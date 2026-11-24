import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Bluetooth,
  BluetoothConnected,
  BluetoothOff,
  Check,
  Cloud,
  Copy,
  Download,
  KeyRound,
  Printer,
  Radio,
  RefreshCw,
  Save,
  ScanBarcode,
  Trash2,
} from 'lucide-react';
import { apiRequest, downloadBridgeScriptFile } from '../lib/api.ts';
import {
  connectBluetoothPrinter,
  detectPlatformCapabilities,
  disconnectBluetoothPrinter,
  forgetSavedBluetoothPrinter,
  getBluetoothPrinterState,
  loadDevicePrinterConfig,
  printViaBluetooth,
  resolveEffectivePaperWidth,
  restoreSavedBluetoothPrinter,
  runBluetoothDiagnostics,
  saveDevicePrinterConfig,
  subscribeBluetoothPrinterState,
  subscribeDevicePrinterConfig,
} from '../lib/thermalPrinter.ts';
import type {
  BluetoothConnectionStatus,
  BluetoothPrinterState,
  DevicePrinterConfig,
} from '../lib/thermalPrinter.ts';
import { ThermalReceipt } from './ThermalReceipt.tsx';
import type { PaperWidth, PrintJob, StoreSettings } from '../types/pos.ts';

function formatConnectionStatusLabel(status: BluetoothConnectionStatus): string {
  switch (status) {
    case 'connected':
      return 'Connected (GATT Active)';
    case 'connecting':
      return 'Connecting...';
    case 'reconnecting':
      return 'Reconnecting...';
    case 'saved-standby':
      return 'Saved — Standby';
    case 'disconnected':
      return 'Disconnected';
    default:
      return 'Not Paired';
  }
}

function getRssiSignalMeta(rssi: number | null): {
  label: string;
  bars: number;
  toneClass: string;
} {
  if (rssi === null) {
    return { label: 'No Signal Sample', bars: 0, toneClass: 'text-[#6E5A56]' };
  }
  if (rssi >= -60) {
    return { label: 'Excellent', bars: 4, toneClass: 'text-[#2E7D5B]' };
  }
  if (rssi >= -75) {
    return { label: 'Good', bars: 3, toneClass: 'text-[#2E7D5B]' };
  }
  if (rssi >= -85) {
    return { label: 'Fair', bars: 2, toneClass: 'text-[#B45309]' };
  }
  return { label: 'Weak', bars: 1, toneClass: 'text-[#B91C1C]' };
}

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

  // Per-device Bluetooth thermal printer state
  const platform = useMemo(() => detectPlatformCapabilities(), []);
  const [deviceConfig, setDeviceConfig] = useState<DevicePrinterConfig>(() =>
    loadDevicePrinterConfig()
  );
  const [bleState, setBleState] = useState<BluetoothPrinterState>(() =>
    getBluetoothPrinterState()
  );
  const [bleTestBusy, setBleTestBusy] = useState(false);
  const [diagBusy, setDiagBusy] = useState(false);

  useEffect(() => {
    const unsubCfg = subscribeDevicePrinterConfig(setDeviceConfig);
    const unsubBle = subscribeBluetoothPrinterState(setBleState);
    // Attempt silent auto-reconnect to previously paired printer on mount
    if (!getBluetoothPrinterState().connected) {
      void restoreSavedBluetoothPrinter({ silent: true });
    }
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

  async function handleConnectBle(forcePicker = false) {
    try {
      const state = await connectBluetoothPrinter({ forcePicker });
      onNotify(
        `Connected & saved ${state.deviceName || 'Bluetooth Thermal Printer'} — will auto-reconnect next time.`,
        'success'
      );
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Could not connect to Bluetooth printer.',
        'error'
      );
    }
  }

  async function handleRunDiagnostics() {
    setDiagBusy(true);
    try {
      const state = await runBluetoothDiagnostics();
      if (state.connected) {
        onNotify(
          `Printer responding (${state.gattLatencyMs ?? 0} ms${state.rssi !== null ? ` · ${state.rssi} dBm` : ''}).`,
          'success'
        );
      } else {
        onNotify('No active paired Bluetooth printer detected. Tap Connect Bluetooth Printer.', 'error');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Diagnostic check failed.', 'error');
    } finally {
      setDiagBusy(false);
    }
  }

  async function handleBluetoothTestPrint() {
    setBleTestBusy(true);
    try {
      const testPayload = {
        ...samplePayload,
        billNumber: 'VLV-BT-TEST',
        createdAt: new Date().toISOString(),
        customerName: 'Bluetooth Printer Test',
      };
      const effectiveWidth = resolveEffectivePaperWidth(previewWidth, deviceConfig);
      const message = await printViaBluetooth(testPayload, effectiveWidth, deviceConfig);
      onNotify(message, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Bluetooth test print failed.', 'error');
    } finally {
      setBleTestBusy(false);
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
      {/* SECTION 0: Direct Bluetooth Thermal Printer (With Official VelVora Logo) */}
      <section className="bg-white border border-[#E9DFD9] rounded-xl overflow-hidden">
        <div className="p-5 border-b border-[#E9DFD9] flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#F8EFF1] text-[#6B1E33] flex items-center justify-center shrink-0">
              {bleState.connected ? (
                <BluetoothConnected className="w-5 h-5 text-[#2E7D5B]" />
              ) : (
                <Bluetooth className="w-5 h-5" />
              )}
            </div>
            <div>
              <h2 className="font-display text-2xl font-semibold text-[#2B1D1B] leading-tight">
                Bluetooth Thermal Printer
              </h2>
              <p className="text-xs text-[#6E5A56] mt-0.5">
                Connect your 58mm or 80mm Bluetooth thermal printer directly to print customer receipts with the official VelVora logo.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {bleState.connected ? (
              <>
                <span className="font-mono text-xs text-[#2E7D5B] font-semibold px-2.5 py-1.5 rounded-lg bg-[#ECFDF5] border border-[#A7F3D0]">
                  Connected: {bleState.deviceName}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    disconnectBluetoothPrinter();
                    onNotify('Bluetooth printer disconnected (still saved for quick reconnect).', 'success');
                  }}
                  className="h-9 px-3 rounded-lg border border-[#E9DFD9] bg-white text-[#6E5A56] hover:text-[#2B1D1B] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <BluetoothOff className="w-3.5 h-3.5" />
                  <span>Disconnect</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={bleState.connecting}
                onClick={() => void handleConnectBle(false)}
                className="h-9 px-3.5 rounded-lg border border-[#6B1E33] bg-white hover:bg-[#F8EFF1] text-[#6B1E33] text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
              >
                <Bluetooth className="w-3.5 h-3.5" />
                <span>
                  {bleState.connecting
                    ? 'Connecting...'
                    : bleState.savedDeviceName
                      ? `Reconnect ${bleState.savedDeviceName}`
                      : 'Connect Bluetooth Printer'}
                </span>
              </button>
            )}

            <button
              type="button"
              disabled={bleTestBusy || !bleState.supported}
              onClick={() => void handleBluetoothTestPrint()}
              className="h-9 px-3.5 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>{bleTestBusy ? 'Printing...' : 'Test Print Bluetooth'}</span>
            </button>
          </div>
        </div>

        <div className="p-5 space-y-4">
          {!bleState.supported && (
            <div className="p-3.5 rounded-lg bg-[#FFFBEB] border border-[#FDE68A] text-xs text-[#92400E] leading-relaxed">
              {platform.isIOS
                ? 'Apple Safari on iPhone/iPad does not expose Web Bluetooth. Open VelVora POS in the free Bluefy — Web BLE Browser app (App Store) to connect and print directly to your Bluetooth thermal printer.'
                : 'Web Bluetooth requires Chrome or Edge. Open VelVora POS in Chrome/Edge to pair and print directly to your Bluetooth thermal printer.'}
            </div>
          )}

          {/* Saved Paired Printer Strip (No need to pair again once saved) */}
          {(bleState.savedDeviceName || bleState.savedDeviceId) && (
            <div className="p-3.5 rounded-xl bg-[#F8EFF1]/70 border border-[#E9DFD9] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
              <div className="min-w-0">
                <div className="font-semibold text-[#2B1D1B] flex items-center gap-2">
                  <span>Saved Paired Printer:</span>
                  <span className="font-mono text-[#6B1E33] truncate">
                    {bleState.savedDeviceName || 'Bluetooth Thermal Printer'}
                  </span>
                </div>
                <div className="text-[11px] text-[#6E5A56] mt-0.5">
                  Saved on this device — VelVora POS automatically reconnects without asking you to pair again.
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={bleState.connecting}
                  onClick={() => void handleConnectBle(true)}
                  className="h-8 px-2.5 rounded-lg border border-[#E9DFD9] bg-white hover:bg-[#FAF7F4] text-[#2B1D1B] font-semibold cursor-pointer"
                >
                  Change Printer
                </button>
                <button
                  type="button"
                  onClick={() => {
                    forgetSavedBluetoothPrinter();
                    onNotify('Saved Bluetooth printer removed.', 'success');
                  }}
                  className="h-8 px-2.5 rounded-lg border border-[#E9DFD9] bg-white hover:bg-[#FEF2F2] text-[#B91C1C] font-semibold inline-flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Forget</span>
                </button>
              </div>
            </div>
          )}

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
                <div className="text-[11px] text-[#6E5A56]">Turn OFF for printers without cutter blade</div>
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

          {/* Bluetooth Signal Strength (Raw RSSI) & Connection Diagnostics */}
          {(() => {
            const rssiMeta = getRssiSignalMeta(bleState.rssi);
            const statusTone =
              bleState.status === 'connected'
                ? 'text-[#2E7D5B]'
                : bleState.status === 'connecting' || bleState.status === 'reconnecting'
                  ? 'text-[#B45309]'
                  : 'text-[#6E5A56]';
            const statusDot =
              bleState.status === 'connected'
                ? 'bg-[#2E7D5B]'
                : bleState.status === 'connecting' || bleState.status === 'reconnecting'
                  ? 'bg-[#D97706] animate-pulse'
                  : 'bg-[#A89690]';

            return (
              <div className="rounded-xl border border-[#E9DFD9] bg-white overflow-hidden">
                <div className="px-4 py-3 border-b border-[#E9DFD9] bg-[#FAF7F4]/70 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Activity className="w-4 h-4 text-[#6B1E33]" />
                    <h3 className="text-sm font-semibold text-[#2B1D1B]">
                      Bluetooth Signal &amp; Connection Diagnostics
                    </h3>
                  </div>
                  <button
                    type="button"
                    disabled={diagBusy || !bleState.supported}
                    onClick={() => void handleRunDiagnostics()}
                    className="h-8 px-3 rounded-lg border border-[#E9DFD9] bg-white hover:bg-[#FAF7F4] text-xs font-semibold text-[#2B1D1B] inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 text-[#6B1E33] ${diagBusy ? 'animate-spin' : ''}`} />
                    <span>{diagBusy ? 'Checking...' : 'Ping & Refresh Signal'}</span>
                  </button>
                </div>

                <div className="p-4 space-y-4">
                  {/* Top 3 Primary Diagnostic Readouts */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {/* 1. Connection Status */}
                    <div className="p-3 rounded-lg bg-[#FAF7F4] border border-[#E9DFD9]">
                      <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#6E5A56]">
                        Connection Status
                      </div>
                      <div className={`mt-1.5 flex items-center gap-2 text-sm font-semibold ${statusTone}`}>
                        <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${statusDot}`} />
                        <span>{formatConnectionStatusLabel(bleState.status)}</span>
                      </div>
                      <div className="mt-1 text-[11px] font-mono text-[#6E5A56] truncate">
                        {bleState.deviceName || bleState.savedDeviceName || 'No printer paired'}
                      </div>
                    </div>

                    {/* 2. Raw Bluetooth Signal Strength (RSSI dBm) */}
                    <div className="p-3 rounded-lg bg-[#FAF7F4] border border-[#E9DFD9]">
                      <div className="flex items-center justify-between">
                        <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[#6E5A56]">
                          Raw Signal (RSSI)
                        </span>
                        <div className="flex items-end gap-0.5 h-3.5" aria-hidden="true">
                          {[1, 2, 3, 4].map((level) => (
                            <span
                              key={level}
                              style={{ height: `${level * 25}%` }}
                              className={`w-1 rounded-[1px] ${
                                level <= rssiMeta.bars ? 'bg-[#6B1E33]' : 'bg-[#E9DFD9]'
                              }`}
                            />
                          ))}
                        </div>
                      </div>
                      <div className={`mt-1.5 font-mono tabular-nums text-lg font-bold leading-none ${rssiMeta.toneClass}`}>
                        {bleState.rssi !== null ? `${bleState.rssi} dBm` : 'N/A'}
                      </div>
                      <div className="mt-1 text-[11px] text-[#6E5A56] flex items-center justify-between gap-2">
                        <span>{rssiMeta.label}</span>
                        {bleState.txPower !== null && (
                          <span className="font-mono">TX {bleState.txPower} dBm</span>
                        )}
                      </div>
                    </div>

                    {/* 3. GATT Link Latency & Auto-Reconnect */}
                    <div className="p-3 rounded-lg bg-[#FAF7F4] border border-[#E9DFD9]">
                      <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#6E5A56]">
                        GATT Link Latency
                      </div>
                      <div className="mt-1.5 font-mono tabular-nums text-lg font-bold leading-none text-[#2B1D1B]">
                        {bleState.gattLatencyMs !== null ? `${bleState.gattLatencyMs} ms` : '—'}
                      </div>
                      <div className="mt-1 text-[11px] text-[#6E5A56]">
                        Auto-Reconnect:{' '}
                        <strong className="text-[#2B1D1B]">
                          {bleState.getDevicesSupported ? 'Persistent' : 'Session'}
                        </strong>
                      </div>
                    </div>
                  </div>

                  {/* Raw RSSI History Strip (when advertisement samples are received) */}
                  {bleState.rssiHistory.length > 0 && (
                    <div className="px-3 py-2 rounded-lg bg-[#FAF7F4] border border-[#E9DFD9] flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span className="inline-flex items-center gap-1.5 font-semibold text-[#6E5A56]">
                        <Radio className="w-3.5 h-3.5 text-[#6B1E33]" />
                        <span>Recent Raw RSSI Samples:</span>
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5 font-mono tabular-nums text-[#2B1D1B]">
                        {bleState.rssiHistory.slice(-8).map((val, idx) => (
                          <span
                            key={`${idx}-${val}`}
                            className="px-1.5 py-0.5 rounded bg-white border border-[#E9DFD9]"
                          >
                            {val} dBm
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Detailed Hardware / GATT Troubleshooting Fields */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-2 text-xs pt-1 border-t border-[#E9DFD9]">
                    <div className="flex items-center justify-between gap-2 py-1 border-b border-[#E9DFD9]/60">
                      <span className="text-[#6E5A56]">Device ID</span>
                      <span className="font-mono text-[11px] text-[#2B1D1B] truncate max-w-[210px]">
                        {bleState.deviceId || bleState.savedDeviceId || '—'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 py-1 border-b border-[#E9DFD9]/60">
                      <span className="text-[#6E5A56]">Write Mode &amp; MTU Chunk</span>
                      <span className="font-mono text-[11px] text-[#2B1D1B]">
                        {bleState.writeMode
                          ? `${bleState.writeMode} · ${bleState.bleChunkSize} B`
                          : `${bleState.bleChunkSize} B`}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 py-1 border-b border-[#E9DFD9]/60">
                      <span className="text-[#6E5A56]">GATT Service UUID</span>
                      <span className="font-mono text-[11px] text-[#2B1D1B] truncate max-w-[210px]">
                        {bleState.serviceUuid || '—'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 py-1 border-b border-[#E9DFD9]/60">
                      <span className="text-[#6E5A56]">Write Characteristic UUID</span>
                      <span className="font-mono text-[11px] text-[#2B1D1B] truncate max-w-[210px]">
                        {bleState.characteristicUuid || '—'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 py-1">
                      <span className="text-[#6E5A56]">Last Connected</span>
                      <span className="font-mono text-[11px] text-[#2B1D1B]">
                        {bleState.lastConnectedAt
                          ? new Date(bleState.lastConnectedAt).toLocaleString([], {
                              day: '2-digit',
                              month: 'short',
                              hour: '2-digit',
                              minute: '2-digit',
                              second: '2-digit',
                            })
                          : '—'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 py-1">
                      <span className="text-[#6E5A56]">Last Signal / Ping</span>
                      <span className="font-mono text-[11px] text-[#2B1D1B]">
                        {bleState.rssiUpdatedAt || bleState.lastPingAt
                          ? new Date(
                              bleState.rssiUpdatedAt || bleState.lastPingAt || ''
                            ).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                              second: '2-digit',
                            })
                          : '—'}
                      </span>
                    </div>
                  </div>

                  {bleState.rssi === null && bleState.connected && (
                    <div className="text-[11px] text-[#6E5A56] leading-relaxed">
                      Raw RSSI (dBm) is reported via BLE advertisements (<code className="font-mono">watchAdvertisements</code>). Many thermal printers pause broadcasting advertisements while a GATT link is active — use <strong>GATT Link Latency</strong> above to verify real-time connection health, or tap <strong>Ping &amp; Refresh Signal</strong>.
                    </div>
                  )}

                  {bleState.lastError && (
                    <div className="p-2.5 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#B91C1C]">
                      <strong>Last Error:</strong> {bleState.lastError}
                    </div>
                  )}
                </div>
              </div>
            );
          })()}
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
