import { VELVORA_LOGO_PATH } from '../types/pos.ts';
import type { PaperWidth, ReceiptPayload } from '../types/pos.ts';

export type DevicePrintMode = 'rawbt' | 'bluetooth' | 'share-image' | 'browser';
export type RawBtTransport = 'intent' | 'scheme' | 'websocket';

export interface DevicePrinterConfig {
  mode: DevicePrintMode;
  rawBtTransport: RawBtTransport;
  rawBtWsUrl: string;
  paperWidthOverride: PaperWidth | 'store-default';
  autoCut: boolean;
  feedLines: number;
  bleChunkSize: number;
  lastBluetoothName: string | null;
}

export interface PlatformCapabilities {
  isAndroid: boolean;
  isIOS: boolean;
  isMobile: boolean;
  isStandalonePWA: boolean;
  hasWebBluetooth: boolean;
  hasFileShare: boolean;
}

export interface BluetoothPrinterState {
  supported: boolean;
  connected: boolean;
  connecting: boolean;
  deviceName: string | null;
  deviceId: string | null;
  lastError: string | null;
}

export interface PrintDispatchResult {
  method: DevicePrintMode;
  message: string;
  usedBrowserPrint?: boolean;
}

const DEVICE_PRINTER_STORAGE_KEY = 'velvora_device_printer_v1';

const DEFAULT_CONFIG: DevicePrinterConfig = {
  mode: 'browser',
  rawBtTransport: 'intent',
  rawBtWsUrl: 'ws://localhost:40213/',
  paperWidthOverride: 'store-default',
  autoCut: true,
  feedLines: 3,
  bleChunkSize: 100,
  lastBluetoothName: null,
};

// Minimal Web Bluetooth structural interfaces so TypeScript stays strict without extra @types packages
interface BluetoothCharacteristicPropertiesLike {
  write?: boolean;
  writeWithoutResponse?: boolean;
}

interface BluetoothRemoteGATTCharacteristicLike {
  uuid: string;
  properties: BluetoothCharacteristicPropertiesLike;
  writeValueWithoutResponse?: (value: BufferSource) => Promise<void>;
  writeValueWithResponse?: (value: BufferSource) => Promise<void>;
  writeValue?: (value: BufferSource) => Promise<void>;
}

interface BluetoothRemoteGATTServiceLike {
  uuid: string;
  getCharacteristics: () => Promise<BluetoothRemoteGATTCharacteristicLike[]>;
}

interface BluetoothRemoteGATTServerLike {
  connected: boolean;
  connect: () => Promise<BluetoothRemoteGATTServerLike>;
  disconnect: () => void;
  getPrimaryServices: () => Promise<BluetoothRemoteGATTServiceLike[]>;
  getPrimaryService: (uuid: string) => Promise<BluetoothRemoteGATTServiceLike>;
}

interface BluetoothDeviceLike {
  id: string;
  name?: string;
  gatt?: BluetoothRemoteGATTServerLike;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
}

interface NavigatorBluetoothLike {
  requestDevice: (options: {
    acceptAllDevices?: boolean;
    filters?: Array<{ services?: string[]; namePrefix?: string }>;
    optionalServices?: string[];
  }) => Promise<BluetoothDeviceLike>;
}

function getNavigatorBluetooth(): NavigatorBluetoothLike | null {
  if (typeof navigator === 'undefined') return null;
  const nav = navigator as Navigator & { bluetooth?: NavigatorBluetoothLike };
  if (nav.bluetooth && typeof nav.bluetooth.requestDevice === 'function') {
    return nav.bluetooth;
  }
  return null;
}

export function detectPlatformCapabilities(): PlatformCapabilities {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') {
    return {
      isAndroid: false,
      isIOS: false,
      isMobile: false,
      isStandalonePWA: false,
      hasWebBluetooth: false,
      hasFileShare: false,
    };
  }
  const ua = navigator.userAgent || '';
  const isAndroid = /android/i.test(ua);
  const isIOS =
    /iPad|iPhone|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isMobile = isAndroid || isIOS || /mobile|tablet/i.test(ua);
  const isStandalonePWA =
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
  const hasWebBluetooth = getNavigatorBluetooth() !== null;
  const hasFileShare =
    typeof navigator.share === 'function' && typeof navigator.canShare === 'function';

  return {
    isAndroid,
    isIOS,
    isMobile,
    isStandalonePWA,
    hasWebBluetooth,
    hasFileShare,
  };
}

// Persisted per-device printer configuration + reactive subscribers
type ConfigListener = (config: DevicePrinterConfig) => void;
const configListeners = new Set<ConfigListener>();

export function loadDevicePrinterConfig(): DevicePrinterConfig {
  try {
    const raw = window.localStorage.getItem(DEVICE_PRINTER_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CONFIG };
    const parsed = JSON.parse(raw) as Partial<DevicePrinterConfig>;
    return {
      mode:
        parsed.mode === 'rawbt' ||
        parsed.mode === 'bluetooth' ||
        parsed.mode === 'share-image' ||
        parsed.mode === 'browser'
          ? parsed.mode
          : DEFAULT_CONFIG.mode,
      rawBtTransport:
        parsed.rawBtTransport === 'intent' ||
        parsed.rawBtTransport === 'scheme' ||
        parsed.rawBtTransport === 'websocket'
          ? parsed.rawBtTransport
          : DEFAULT_CONFIG.rawBtTransport,
      rawBtWsUrl:
        typeof parsed.rawBtWsUrl === 'string' && parsed.rawBtWsUrl.trim()
          ? parsed.rawBtWsUrl.trim()
          : DEFAULT_CONFIG.rawBtWsUrl,
      paperWidthOverride:
        parsed.paperWidthOverride === '58mm' ||
        parsed.paperWidthOverride === '80mm' ||
        parsed.paperWidthOverride === 'store-default'
          ? parsed.paperWidthOverride
          : DEFAULT_CONFIG.paperWidthOverride,
      autoCut: typeof parsed.autoCut === 'boolean' ? parsed.autoCut : DEFAULT_CONFIG.autoCut,
      feedLines:
        typeof parsed.feedLines === 'number' && parsed.feedLines >= 1 && parsed.feedLines <= 8
          ? Math.round(parsed.feedLines)
          : DEFAULT_CONFIG.feedLines,
      bleChunkSize:
        typeof parsed.bleChunkSize === 'number' && parsed.bleChunkSize >= 20 && parsed.bleChunkSize <= 512
          ? Math.round(parsed.bleChunkSize)
          : DEFAULT_CONFIG.bleChunkSize,
      lastBluetoothName:
        typeof parsed.lastBluetoothName === 'string' ? parsed.lastBluetoothName : null,
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveDevicePrinterConfig(
  patch: Partial<DevicePrinterConfig>
): DevicePrinterConfig {
  const next: DevicePrinterConfig = { ...loadDevicePrinterConfig(), ...patch };
  try {
    window.localStorage.setItem(DEVICE_PRINTER_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota / private mode
  }
  configListeners.forEach((listener) => listener(next));
  return next;
}

export function subscribeDevicePrinterConfig(listener: ConfigListener): () => void {
  configListeners.add(listener);
  return () => {
    configListeners.delete(listener);
  };
}

export function resolveEffectivePaperWidth(
  storeDefault: PaperWidth,
  config: DevicePrinterConfig = loadDevicePrinterConfig()
): PaperWidth {
  if (config.paperWidthOverride === '58mm' || config.paperWidthOverride === '80mm') {
    return config.paperWidthOverride;
  }
  return storeDefault;
}

// ============================================================================
// ESC/POS BINARY RECEIPT ENCODER (58mm = 32 cols, 80mm = 48 cols)
// Pure ASCII-safe output so every Bluetooth thermal printer renders cleanly.
// ============================================================================
const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

function toPrinterAscii(input: string): string {
  return String(input ?? '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u00D7/g, 'x')
    .replace(/\u00B7/g, '|')
    .replace(/\u2022/g, '*')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function wrapPrinterText(text: string, width: number): string[] {
  const clean = toPrinterAscii(text);
  if (!clean) return [];
  if (clean.length <= width) return [clean];
  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    if (!current) {
      if (word.length <= width) {
        current = word;
      } else {
        for (let i = 0; i < word.length; i += width) {
          lines.push(word.slice(i, i + width));
        }
      }
      continue;
    }
    if (current.length + 1 + word.length <= width) {
      current += ' ' + word;
    } else {
      lines.push(current);
      if (word.length <= width) {
        current = word;
      } else {
        for (let i = 0; i < word.length; i += width) {
          const slice = word.slice(i, i + width);
          if (i + width < word.length) {
            lines.push(slice);
          } else {
            current = slice;
          }
        }
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

function padEscPosLine(leftRaw: string, rightRaw: string, width: number): string {
  const left = toPrinterAscii(leftRaw);
  const right = toPrinterAscii(rightRaw);
  const maxLeft = Math.max(4, width - right.length - 1);
  const trimmedLeft = left.length > maxLeft ? left.slice(0, maxLeft) : left;
  const spaces = Math.max(1, width - trimmedLeft.length - right.length);
  return trimmedLeft + ' '.repeat(spaces) + right;
}

function formatReceiptDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return toPrinterAscii(iso);
  return toPrinterAscii(
    d.toLocaleString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    })
  );
}

function formatAmount(currencySymbol: string, value: number): string {
  const cur = toPrinterAscii(currencySymbol || 'Rs.');
  const rounded = Math.round(Number(value) || 0);
  return `${cur} ${rounded.toLocaleString('en-US')}`;
}

export function buildEscPosReceipt(
  payload: ReceiptPayload,
  paperWidth: PaperWidth,
  options?: { autoCut?: boolean; feedLines?: number }
): Uint8Array {
  const cols = paperWidth === '58mm' ? 32 : 48;
  const sep = '-'.repeat(cols);
  const doubleSep = '='.repeat(cols);
  const autoCut = options?.autoCut ?? true;
  const feedLines = options?.feedLines ?? 3;

  const bytes: number[] = [];
  const pushBytes = (...arr: number[]) => {
    for (const b of arr) bytes.push(b & 0xff);
  };
  const pushLine = (str: string) => {
    const clean = str.replace(/[^\x20-\x7E]/g, ' ');
    for (let i = 0; i < clean.length; i++) {
      bytes.push(clean.charCodeAt(i) & 0x7f);
    }
    bytes.push(LF);
  };

  // Initialize printer
  pushBytes(ESC, 0x40);

  // Center aligned store header
  pushBytes(ESC, 0x61, 0x01); // Center
  pushBytes(ESC, 0x45, 0x01); // Bold on
  pushBytes(GS, 0x21, 0x11); // Double width + double height
  pushLine(toPrinterAscii(payload.storeName || 'VelVora').toUpperCase());
  pushBytes(GS, 0x21, 0x00); // Normal size
  pushBytes(ESC, 0x45, 0x00); // Bold off

  if (payload.tagline) {
    for (const line of wrapPrinterText(payload.tagline, cols)) {
      pushLine(line);
    }
  }
  if (payload.address) {
    for (const line of wrapPrinterText(payload.address, cols)) {
      pushLine(line);
    }
  }
  if (payload.phone) {
    pushBytes(ESC, 0x45, 0x01);
    pushLine(`Contact: ${toPrinterAscii(payload.phone)}`);
    pushBytes(ESC, 0x45, 0x00);
  }

  // Duplicate banner (reprints only)
  if (payload.isDuplicate && !payload.isReturnSlip) {
    pushLine(sep);
    pushBytes(ESC, 0x45, 0x01);
    pushLine('*** DUPLICATE COPY ***');
    pushBytes(ESC, 0x45, 0x00);
  }

  // Return slip header
  if (payload.isReturnSlip) {
    pushLine(sep);
    pushBytes(ESC, 0x45, 0x01);
    pushLine('RETURN CREDIT SLIP (7-DAY)');
    pushBytes(ESC, 0x45, 0x00);
  }

  pushLine(sep);

  // Metadata (left aligned)
  pushBytes(ESC, 0x61, 0x00);
  pushLine(
    padEscPosLine(
      payload.isReturnSlip ? 'Return #' : 'Bill #',
      payload.billNumber,
      cols
    )
  );
  if (payload.isReturnSlip && payload.originalBillNumber) {
    pushLine(padEscPosLine('Orig Bill', payload.originalBillNumber, cols));
  }
  pushLine(padEscPosLine('Date', formatReceiptDate(payload.createdAt), cols));
  pushLine(padEscPosLine('Customer', payload.customerName || 'Walk-in', cols));
  pushLine(
    padEscPosLine(
      payload.isReturnSlip ? 'Staff' : 'Cashier',
      `${payload.cashierName} (${String(payload.paymentMethod).replace('_', ' ').toUpperCase()})`,
      cols
    )
  );
  if (payload.isReturnSlip && payload.returnReason) {
    for (const line of wrapPrinterText(`Reason: ${payload.returnReason}`, cols)) {
      pushLine(line);
    }
  }

  pushLine(sep);
  pushBytes(ESC, 0x45, 0x01);
  pushLine(
    padEscPosLine(
      payload.isReturnSlip ? 'RETURNED ITEM' : 'ITEM',
      payload.isReturnSlip ? 'REFUND' : 'TOTAL',
      cols
    )
  );
  pushBytes(ESC, 0x45, 0x00);
  pushLine(sep);

  // Line items
  for (const item of payload.items) {
    for (const nameLine of wrapPrinterText(item.name, cols)) {
      pushLine(nameLine);
    }
    const metaParts = [item.size, item.color].filter(Boolean);
    const metaStr =
      metaParts.join(' / ') +
      (!payload.isReturnSlip ? ` (${item.priceTier === 'wholesale' ? 'WS' : 'RT'})` : '');
    if (metaStr.trim()) {
      for (const mLine of wrapPrinterText(metaStr, cols - 2)) {
        pushLine('  ' + mLine);
      }
    }
    const qtyPrice = `  ${item.qty} x ${formatAmount(payload.currencySymbol, item.unitPrice)}`;
    const lineTotal =
      (payload.isReturnSlip ? '-' : '') +
      formatAmount(payload.currencySymbol, item.lineTotal);
    pushLine(padEscPosLine(qtyPrice, lineTotal, cols));
  }

  pushLine(sep);

  // Totals
  if (!payload.isReturnSlip) {
    pushLine(
      padEscPosLine('Sub Total', formatAmount(payload.currencySymbol, payload.subTotal), cols)
    );
  }
  if (payload.discount > 0) {
    pushLine(
      padEscPosLine(
        'Discount',
        '-' + formatAmount(payload.currencySymbol, payload.discount),
        cols
      )
    );
  }
  if (payload.labour > 0) {
    pushLine(
      padEscPosLine(
        'Labour / Delivery',
        formatAmount(payload.currencySymbol, payload.labour),
        cols
      )
    );
  }
  if (payload.tax > 0) {
    pushLine(padEscPosLine('Tax', formatAmount(payload.currencySymbol, payload.tax), cols));
  }

  pushLine(doubleSep);
  pushBytes(ESC, 0x45, 0x01); // Bold on
  pushBytes(GS, 0x21, 0x01); // Double height
  pushLine(
    padEscPosLine(
      payload.isReturnSlip ? 'TOTAL REFUND' : 'GRAND TOTAL',
      (payload.isReturnSlip ? '-' : '') +
        formatAmount(payload.currencySymbol, payload.grandTotal),
      cols
    )
  );
  pushBytes(GS, 0x21, 0x00); // Normal height
  pushBytes(ESC, 0x45, 0x00); // Bold off
  pushLine(doubleSep);

  if (!payload.isReturnSlip) {
    pushLine(
      padEscPosLine(
        `Paid (${String(payload.paymentMethod).toUpperCase()})`,
        formatAmount(payload.currencySymbol, payload.paidAmount),
        cols
      )
    );
  }
  if (payload.creditAmount > 0) {
    pushBytes(ESC, 0x45, 0x01);
    pushLine(
      padEscPosLine('Credit Due', formatAmount(payload.currencySymbol, payload.creditAmount), cols)
    );
    pushBytes(ESC, 0x45, 0x00);
  }

  pushLine(sep);

  // Centered footer
  pushBytes(ESC, 0x61, 0x01);
  if (payload.receiptFooter) {
    for (const fLine of wrapPrinterText(payload.receiptFooter, cols)) {
      pushLine(fLine);
    }
  }
  pushLine(`${toPrinterAscii(payload.storeName || 'VelVora')} POS`);

  // Feed paper cleanly past the tear bar
  for (let i = 0; i < feedLines; i++) {
    bytes.push(LF);
  }

  if (autoCut) {
    // Partial cut (GS V B 3) — standard ESC/POS
    pushBytes(GS, 0x56, 0x42, 0x03);
  }

  return new Uint8Array(bytes);
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

// ============================================================================
// 1. RAWBT ANDROID BLUETOOTH PRINTING (Intent, Scheme, or Local WebSocket)
// ============================================================================
export function buildRawBtUri(bytes: Uint8Array, transport: 'intent' | 'scheme'): string {
  const b64 = uint8ArrayToBase64(bytes);
  if (transport === 'scheme') {
    return `rawbt:base64,${b64}`;
  }
  return `intent:base64,${b64}#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;`;
}

function triggerHiddenAnchorUri(uri: string): void {
  const anchor = document.createElement('a');
  anchor.href = uri;
  anchor.style.display = 'none';
  anchor.rel = 'noopener noreferrer';
  document.body.appendChild(anchor);
  anchor.click();
  window.setTimeout(() => {
    anchor.remove();
  }, 500);
}

function sendViaRawBtWebSocket(bytes: Uint8Array, wsUrl: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl);
    } catch (err) {
      reject(
        new Error(
          err instanceof Error
            ? `RawBT WebSocket error: ${err.message}`
            : 'Could not open RawBT WebSocket connection.'
        )
      );
      return;
    }

    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        ws.close();
      } catch {
        // ignore
      }
      reject(
        new Error(
          'RawBT WebSocket timed out. Enable WebSocket server in RawBT settings or switch RawBT Delivery to "Android Intent (Chrome / PWA)".'
        )
      );
    }, 4500);

    ws.onopen = () => {
      try {
        ws.send(new Uint8Array(bytes));
        window.setTimeout(() => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          try {
            ws.close();
          } catch {
            // ignore
          }
          resolve();
        }, 250);
      } catch (err) {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        reject(err instanceof Error ? err : new Error('Failed sending receipt to RawBT WebSocket.'));
      }
    };

    ws.onerror = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      reject(
        new Error(
          'Could not reach RawBT WebSocket (localhost:40213). Switch RawBT Delivery to "Android Intent (Chrome / PWA)" for zero-setup printing.'
        )
      );
    };
  });
}

export async function printViaRawBT(
  payload: ReceiptPayload,
  paperWidth: PaperWidth,
  config: DevicePrinterConfig = loadDevicePrinterConfig()
): Promise<string> {
  const escposBytes = buildEscPosReceipt(payload, paperWidth, {
    autoCut: config.autoCut,
    feedLines: config.feedLines,
  });

  if (config.rawBtTransport === 'websocket') {
    await sendViaRawBtWebSocket(escposBytes, config.rawBtWsUrl);
    return `Sent ${paperWidth} receipt to RawBT WebSocket printer.`;
  }

  const uri = buildRawBtUri(escposBytes, config.rawBtTransport);
  triggerHiddenAnchorUri(uri);
  return `Sent ${paperWidth} ESC/POS receipt to RawBT Bluetooth printer.`;
}

// ============================================================================
// 2. DIRECT WEB BLUETOOTH (BLE) PRINTER MANAGER
// Works on Android Chrome/PWA, Desktop Chrome/Edge, and iOS Bluefy Browser.
// ============================================================================
const THERMAL_BLE_SERVICES = [
  '000018f0-0000-1000-8000-00805f9b34fb', // Standard ESC/POS BLE
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2', // Star / Rongta / Munbyn / Generic BLE
  '49535343-fe7d-4ae5-8fa9-9fafd205e455', // ISSC / Microchip / Xprinter BLE
  '0000ffe0-0000-1000-8000-00805f9b34fb', // HM-10 / Serial BLE
  '0000ff00-0000-1000-8000-00805f9b34fb', // Generic 58mm/80mm BLE
  '0000ae30-0000-1000-8000-00805f9b34fb', // Pocket / Mini BLE thermal
  '0000fff0-0000-1000-8000-00805f9b34fb', // Generic thermal BLE
  '0000fee7-0000-1000-8000-00805f9b34fb', // Generic BLE
  'bef8d6c9-9c21-4c9e-b632-bd58c1009f9f', // Generic ESC/POS BLE
  '00001101-0000-1000-8000-00805f9b34fb', // SPP-over-BLE bridge
];

const PREFERRED_WRITE_CHAR_UUIDS = new Set([
  '00002af1-0000-1000-8000-00805f9b34fb',
  'bef8d6c9-9c21-4c9e-b632-bd58c1009f9f',
  '49535343-8841-43f4-a8d4-ecbe34729bb3',
  '0000ffe1-0000-1000-8000-00805f9b34fb',
  '0000ff02-0000-1000-8000-00805f9b34fb',
  '0000ae01-0000-1000-8000-00805f9b34fb',
  '0000fff2-0000-1000-8000-00805f9b34fb',
]);

let activeBleDevice: BluetoothDeviceLike | null = null;
let activeBleChar: BluetoothRemoteGATTCharacteristicLike | null = null;
let disconnectHandlerRef: (() => void) | null = null;

let bleState: BluetoothPrinterState = {
  supported: getNavigatorBluetooth() !== null,
  connected: false,
  connecting: false,
  deviceName: null,
  deviceId: null,
  lastError: null,
};

type BleListener = (state: BluetoothPrinterState) => void;
const bleListeners = new Set<BleListener>();

function updateBleState(patch: Partial<BluetoothPrinterState>) {
  bleState = { ...bleState, ...patch, supported: getNavigatorBluetooth() !== null };
  bleListeners.forEach((l) => l(bleState));
}

export function getBluetoothPrinterState(): BluetoothPrinterState {
  return { ...bleState, supported: getNavigatorBluetooth() !== null };
}

export function subscribeBluetoothPrinterState(listener: BleListener): () => void {
  bleListeners.add(listener);
  return () => {
    bleListeners.delete(listener);
  };
}

async function resolveWritableCharacteristic(
  server: BluetoothRemoteGATTServerLike
): Promise<BluetoothRemoteGATTCharacteristicLike> {
  const discoveredServices: BluetoothRemoteGATTServiceLike[] = [];

  try {
    const all = await server.getPrimaryServices();
    discoveredServices.push(...all);
  } catch {
    // Some Android/iOS BLE stacks restrict getPrimaryServices() — probe known UUIDs individually
    for (const uuid of THERMAL_BLE_SERVICES) {
      try {
        const svc = await server.getPrimaryService(uuid);
        discoveredServices.push(svc);
      } catch {
        // service not present on this printer
      }
    }
  }

  let fallbackWritable: BluetoothRemoteGATTCharacteristicLike | null = null;

  for (const service of discoveredServices) {
    let chars: BluetoothRemoteGATTCharacteristicLike[] = [];
    try {
      chars = await service.getCharacteristics();
    } catch {
      continue;
    }
    for (const ch of chars) {
      const canWrite = Boolean(ch.properties?.writeWithoutResponse || ch.properties?.write);
      if (!canWrite) continue;
      if (PREFERRED_WRITE_CHAR_UUIDS.has(ch.uuid.toLowerCase())) {
        return ch;
      }
      if (!fallbackWritable) {
        fallbackWritable = ch;
      }
    }
  }

  if (fallbackWritable) return fallbackWritable;
  throw new Error(
    'This Bluetooth device has no writable BLE thermal print characteristic. If it is a Classic Bluetooth (SPP) printer, use RawBT mode on Android or Share to Printer App on iOS.'
  );
}

export async function connectBluetoothPrinter(): Promise<BluetoothPrinterState> {
  const bt = getNavigatorBluetooth();
  if (!bt) {
    const msg = detectPlatformCapabilities().isIOS
      ? 'Apple Safari does not support Web Bluetooth. On iPhone/iPad, use "Share to Printer App" or open VelVora POS in the free Bluefy Web BLE browser.'
      : 'Web Bluetooth is not supported in this browser. Use Chrome/Edge on Android or select RawBT mode.';
    updateBleState({ lastError: msg, connecting: false });
    throw new Error(msg);
  }

  updateBleState({ connecting: true, lastError: null });
  try {
    const device = await bt.requestDevice({
      acceptAllDevices: true,
      optionalServices: THERMAL_BLE_SERVICES,
    });

    if (!device.gatt) {
      throw new Error('Selected Bluetooth device does not expose a GATT server.');
    }

    // Clean up prior device listener
    if (activeBleDevice && disconnectHandlerRef) {
      activeBleDevice.removeEventListener('gattserverdisconnected', disconnectHandlerRef);
    }

    const server = await device.gatt.connect();
    const writable = await resolveWritableCharacteristic(server);

    activeBleDevice = device;
    activeBleChar = writable;

    disconnectHandlerRef = () => {
      activeBleChar = null;
      updateBleState({
        connected: false,
        connecting: false,
      });
    };
    device.addEventListener('gattserverdisconnected', disconnectHandlerRef);

    const name = device.name || 'Bluetooth Thermal Printer';
    saveDevicePrinterConfig({ lastBluetoothName: name });
    updateBleState({
      connected: true,
      connecting: false,
      deviceName: name,
      deviceId: device.id,
      lastError: null,
    });
    return getBluetoothPrinterState();
  } catch (err) {
    const isCancel =
      err instanceof Error &&
      (err.name === 'NotFoundError' || /cancel/i.test(err.message));
    const msg = isCancel
      ? 'Bluetooth pairing cancelled.'
      : err instanceof Error
        ? err.message
        : 'Failed to connect to Bluetooth printer.';
    updateBleState({
      connecting: false,
      connected: Boolean(activeBleDevice?.gatt?.connected && activeBleChar),
      lastError: isCancel ? null : msg,
    });
    throw new Error(msg);
  }
}

export function disconnectBluetoothPrinter(): void {
  try {
    if (activeBleDevice && disconnectHandlerRef) {
      activeBleDevice.removeEventListener('gattserverdisconnected', disconnectHandlerRef);
    }
    if (activeBleDevice?.gatt?.connected) {
      activeBleDevice.gatt.disconnect();
    }
  } catch {
    // ignore
  } finally {
    activeBleDevice = null;
    activeBleChar = null;
    disconnectHandlerRef = null;
    updateBleState({
      connected: false,
      connecting: false,
      deviceName: null,
      deviceId: null,
      lastError: null,
    });
  }
}

async function ensureConnectedBleCharacteristic(): Promise<BluetoothRemoteGATTCharacteristicLike> {
  if (activeBleDevice?.gatt?.connected && activeBleChar) {
    return activeBleChar;
  }
  if (activeBleDevice?.gatt) {
    updateBleState({ connecting: true, lastError: null });
    try {
      const server = await activeBleDevice.gatt.connect();
      const writable = await resolveWritableCharacteristic(server);
      activeBleChar = writable;
      updateBleState({
        connected: true,
        connecting: false,
        deviceName: activeBleDevice.name || 'Bluetooth Thermal Printer',
        deviceId: activeBleDevice.id,
      });
      return writable;
    } catch {
      updateBleState({ connected: false, connecting: false });
    }
  }
  await connectBluetoothPrinter();
  if (!activeBleChar) {
    throw new Error('Bluetooth thermal printer is not connected.');
  }
  return activeBleChar;
}

async function writeChunkedToBle(
  characteristic: BluetoothRemoteGATTCharacteristicLike,
  bytes: Uint8Array,
  chunkSize: number
): Promise<void> {
  const useWithoutResponse =
    Boolean(characteristic.properties?.writeWithoutResponse) &&
    typeof characteristic.writeValueWithoutResponse === 'function';

  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.slice(offset, Math.min(offset + chunkSize, bytes.length));
    if (useWithoutResponse && characteristic.writeValueWithoutResponse) {
      await characteristic.writeValueWithoutResponse(slice);
    } else if (typeof characteristic.writeValueWithResponse === 'function') {
      await characteristic.writeValueWithResponse(slice);
    } else if (typeof characteristic.writeValue === 'function') {
      await characteristic.writeValue(slice);
    } else {
      throw new Error('Bluetooth characteristic does not support write operations.');
    }
    // Gentle pacing prevents buffer overrun on portable 58mm/80mm Bluetooth thermal printers
    await new Promise((r) => window.setTimeout(r, 25));
  }
}

export async function printViaBluetooth(
  payload: ReceiptPayload,
  paperWidth: PaperWidth,
  config: DevicePrinterConfig = loadDevicePrinterConfig()
): Promise<string> {
  const characteristic = await ensureConnectedBleCharacteristic();
  const escposBytes = buildEscPosReceipt(payload, paperWidth, {
    autoCut: config.autoCut,
    feedLines: config.feedLines,
  });

  try {
    await writeChunkedToBle(characteristic, escposBytes, config.bleChunkSize || 100);
  } catch (err) {
    // Automatic fallback to strict 20-byte BLE MTU packets for legacy BLE thermal modules
    if ((config.bleChunkSize || 100) > 20) {
      await writeChunkedToBle(characteristic, escposBytes, 20);
      saveDevicePrinterConfig({ bleChunkSize: 20 });
    } else {
      throw err instanceof Error ? err : new Error('Bluetooth print write failed.');
    }
  }

  return `Printed ${paperWidth} receipt on ${bleState.deviceName || 'Bluetooth Thermal Printer'}.`;
}

// ============================================================================
// 3. HIGH-CONTRAST THERMAL PNG RECEIPT GENERATOR + iOS/MOBILE SHARE SHEET
// Produces authentic 384px (58mm) or 576px (80mm) crisp black-on-white thermal
// receipt images for iOS Bluetooth printer apps, RawBT image share, & WhatsApp.
// ============================================================================
function loadImageSafe(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const clean = String(text ?? '').trim();
  if (!clean) return [];
  const words = clean.split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

export async function renderThermalReceiptPngBlob(
  payload: ReceiptPayload,
  paperWidth: PaperWidth
): Promise<Blob> {
  const is58 = paperWidth === '58mm';
  const width = is58 ? 384 : 576; // 203 DPI authentic thermal head dot width
  const padX = is58 ? 16 : 24;
  const contentW = width - padX * 2;
  const baseFont = is58 ? 17 : 21;
  const smallFont = is58 ? 15 : 18;
  const titleFont = is58 ? 32 : 40;
  const lineH = is58 ? 24 : 30;
  const smallLineH = is58 ? 20 : 25;

  const logoImg = await loadImageSafe(VELVORA_LOGO_PATH);

  // Use a scratch canvas for measuring height, then draw cleanly on exact-height canvas
  const measureCanvas = document.createElement('canvas');
  const mctx = measureCanvas.getContext('2d');
  if (!mctx) throw new Error('Canvas rendering unavailable in this browser.');

  type DrawOp = (ctx: CanvasRenderingContext2D) => void;
  const ops: DrawOp[] = [];
  let y = is58 ? 18 : 24;

  const addDashedRule = (thick = false) => {
    const ruleY = y + 6;
    ops.push((ctx) => {
      ctx.save();
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = thick ? 2.5 : 1.5;
      ctx.setLineDash(thick ? [] : [6, 5]);
      ctx.beginPath();
      ctx.moveTo(padX, ruleY);
      ctx.lineTo(width - padX, ruleY);
      ctx.stroke();
      ctx.restore();
    });
    y += 16;
  };

  const addCentered = (text: string, font: string, lh: number) => {
    mctx.font = font;
    const lines = wrapCanvasText(mctx, text, contentW);
    for (const line of lines) {
      const drawY = y + lh - 4;
      ops.push((ctx) => {
        ctx.font = font;
        ctx.fillStyle = '#000000';
        ctx.textAlign = 'center';
        ctx.fillText(line, width / 2, drawY);
      });
      y += lh;
    }
  };

  const addLeftRight = (left: string, right: string, font: string, lh: number) => {
    const drawY = y + lh - 4;
    ops.push((ctx) => {
      ctx.font = font;
      ctx.fillStyle = '#000000';
      ctx.textAlign = 'right';
      const rightW = ctx.measureText(right).width;
      ctx.fillText(right, width - padX, drawY);
      ctx.textAlign = 'left';
      const maxLeftW = Math.max(40, contentW - rightW - 10);
      let leftText = left;
      while (leftText.length > 3 && ctx.measureText(leftText).width > maxLeftW) {
        leftText = leftText.slice(0, -1);
      }
      ctx.fillText(leftText, padX, drawY);
    });
    y += lh;
  };

  // Logo
  if (logoImg) {
    const logoSize = is58 ? 54 : 68;
    const drawY = y;
    ops.push((ctx) => {
      ctx.drawImage(logoImg, (width - logoSize) / 2, drawY, logoSize, logoSize);
    });
    y += logoSize + 8;
  }

  // Store Header
  addCentered(
    (payload.storeName || 'VelVora').toUpperCase(),
    `700 ${titleFont}px Georgia, serif`,
    titleFont + 6
  );
  if (payload.tagline) {
    addCentered(payload.tagline, `600 ${smallFont}px sans-serif`, smallLineH);
  }
  if (payload.address) {
    y += 2;
    addCentered(payload.address, `500 ${smallFont}px sans-serif`, smallLineH);
  }
  if (payload.phone) {
    addCentered(`Contact: ${payload.phone}`, `700 ${smallFont}px monospace`, smallLineH + 2);
  }

  if (payload.isDuplicate && !payload.isReturnSlip) {
    addDashedRule(true);
    addCentered('*** DUPLICATE COPY ***', `700 ${baseFont}px monospace`, lineH);
  }

  if (payload.isReturnSlip) {
    addDashedRule(true);
    addCentered('RETURN CREDIT SLIP (7-DAY)', `700 ${baseFont}px sans-serif`, lineH);
  }

  addDashedRule();

  // Metadata
  const monoNormal = `500 ${smallFont}px monospace`;
  const monoBold = `700 ${smallFont}px monospace`;
  addLeftRight(payload.isReturnSlip ? 'Return #' : 'Bill #', payload.billNumber, monoBold, smallLineH);
  if (payload.isReturnSlip && payload.originalBillNumber) {
    addLeftRight('Original Bill', payload.originalBillNumber, monoNormal, smallLineH);
  }
  addLeftRight('Date', formatReceiptDate(payload.createdAt), monoNormal, smallLineH);
  addLeftRight('Customer', payload.customerName || 'Walk-in', monoNormal, smallLineH);
  addLeftRight(
    payload.isReturnSlip ? 'Staff' : 'Cashier',
    `${payload.cashierName} (${String(payload.paymentMethod).replace('_', ' ').toUpperCase()})`,
    monoNormal,
    smallLineH
  );
  if (payload.isReturnSlip && payload.returnReason) {
    mctx.font = monoNormal;
    for (const rLine of wrapCanvasText(mctx, `Reason: ${payload.returnReason}`, contentW)) {
      const drawY = y + smallLineH - 4;
      ops.push((ctx) => {
        ctx.font = monoNormal;
        ctx.fillStyle = '#000000';
        ctx.textAlign = 'left';
        ctx.fillText(rLine, padX, drawY);
      });
      y += smallLineH;
    }
  }

  addDashedRule();
  addLeftRight(
    payload.isReturnSlip ? 'RETURNED ITEM' : 'ITEM',
    payload.isReturnSlip ? 'REFUND' : 'TOTAL',
    monoBold,
    smallLineH
  );
  addDashedRule();

  // Items
  const itemTitleFont = `700 ${smallFont}px sans-serif`;
  for (const item of payload.items) {
    mctx.font = itemTitleFont;
    for (const nLine of wrapCanvasText(mctx, item.name, contentW)) {
      const drawY = y + smallLineH - 4;
      ops.push((ctx) => {
        ctx.font = itemTitleFont;
        ctx.fillStyle = '#000000';
        ctx.textAlign = 'left';
        ctx.fillText(nLine, padX, drawY);
      });
      y += smallLineH;
    }

    const meta = [item.size, item.color].filter(Boolean).join(' / ') +
      (!payload.isReturnSlip ? ` (${item.priceTier === 'wholesale' ? 'WS' : 'RT'})` : '');
    if (meta.trim()) {
      const drawY = y + smallLineH - 5;
      ops.push((ctx) => {
        ctx.font = `500 ${smallFont - 2}px sans-serif`;
        ctx.fillStyle = '#000000';
        ctx.textAlign = 'left';
        ctx.fillText(meta, padX, drawY);
      });
      y += smallLineH - 2;
    }

    addLeftRight(
      `${item.qty} x ${formatAmount(payload.currencySymbol, item.unitPrice)}`,
      (payload.isReturnSlip ? '-' : '') + formatAmount(payload.currencySymbol, item.lineTotal),
      monoBold,
      smallLineH + 4
    );
  }

  addDashedRule();

  // Totals
  if (!payload.isReturnSlip) {
    addLeftRight('Sub Total', formatAmount(payload.currencySymbol, payload.subTotal), monoNormal, smallLineH);
  }
  if (payload.discount > 0) {
    addLeftRight(
      'Discount',
      '-' + formatAmount(payload.currencySymbol, payload.discount),
      monoNormal,
      smallLineH
    );
  }
  if (payload.labour > 0) {
    addLeftRight(
      'Labour / Delivery',
      formatAmount(payload.currencySymbol, payload.labour),
      monoNormal,
      smallLineH
    );
  }
  if (payload.tax > 0) {
    addLeftRight('Tax', formatAmount(payload.currencySymbol, payload.tax), monoNormal, smallLineH);
  }

  addDashedRule(true);
  addLeftRight(
    payload.isReturnSlip ? 'TOTAL REFUND' : 'GRAND TOTAL',
    (payload.isReturnSlip ? '-' : '') + formatAmount(payload.currencySymbol, payload.grandTotal),
    `700 ${baseFont + 3}px monospace`,
    lineH + 6
  );
  addDashedRule(true);

  if (!payload.isReturnSlip) {
    addLeftRight(
      `Paid (${String(payload.paymentMethod).toUpperCase()})`,
      formatAmount(payload.currencySymbol, payload.paidAmount),
      monoNormal,
      smallLineH
    );
  }
  if (payload.creditAmount > 0) {
    addLeftRight(
      'Credit Due',
      formatAmount(payload.currencySymbol, payload.creditAmount),
      monoBold,
      smallLineH
    );
  }

  addDashedRule();

  if (payload.receiptFooter) {
    addCentered(payload.receiptFooter, `500 ${smallFont - 1}px sans-serif`, smallLineH);
  }
  addCentered(`${payload.storeName || 'VelVora'} POS`, `600 ${smallFont - 2}px monospace`, smallLineH);

  y += is58 ? 22 : 28;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = Math.ceil(y);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas context unavailable.');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (const op of ops) {
    op(ctx);
  }

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) reject(new Error('Could not generate thermal receipt image.'));
        else resolve(blob);
      },
      'image/png',
      1.0
    );
  });
}

export async function shareOrDownloadReceiptImage(
  payload: ReceiptPayload,
  paperWidth: PaperWidth
): Promise<string> {
  const blob = await renderThermalReceiptPngBlob(payload, paperWidth);
  const safeNum = toPrinterAscii(payload.billNumber || 'receipt').replace(/[^A-Za-z0-9_-]/g, '_');
  const filename = `VelVora-${safeNum}-${paperWidth}.png`;
  const file = new File([blob], filename, { type: 'image/png' });

  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof navigator.canShare === 'function' &&
    navigator.canShare({ files: [file] })
  ) {
    try {
      await navigator.share({
        files: [file],
        title: `${payload.storeName} Receipt ${payload.billNumber}`,
        text: `${payload.storeName} — Bill ${payload.billNumber}`,
      });
      return 'Opened Share Sheet — select your Bluetooth printer app or WhatsApp.';
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return 'Share cancelled.';
      }
      throw err;
    }
  }

  // Clean fallback download for desktop browsers without Web Share file support
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  return `Downloaded ${paperWidth} thermal receipt image (${filename}).`;
}

// ============================================================================
// UNIFIED PRINT DISPATCHER
// ============================================================================
export async function dispatchThermalPrint(
  payload: ReceiptPayload,
  paperWidth: PaperWidth,
  modeOverride?: DevicePrintMode
): Promise<PrintDispatchResult> {
  const config = loadDevicePrinterConfig();
  const mode = modeOverride ?? config.mode;

  if (mode === 'rawbt') {
    const message = await printViaRawBT(payload, paperWidth, config);
    return { method: 'rawbt', message };
  }

  if (mode === 'bluetooth') {
    const message = await printViaBluetooth(payload, paperWidth, config);
    return { method: 'bluetooth', message };
  }

  if (mode === 'share-image') {
    const message = await shareOrDownloadReceiptImage(payload, paperWidth);
    return { method: 'share-image', message };
  }

  return {
    method: 'browser',
    message: 'Opening system print dialog...',
    usedBrowserPrint: true,
  };
}
