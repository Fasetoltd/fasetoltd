import { VELVORA_LOGO_PATH } from '../types/pos.ts';
import type { PaperWidth, ReceiptPayload } from '../types/pos.ts';

export interface DevicePrinterConfig {
  paperWidthOverride: PaperWidth | 'store-default';
  autoCut: boolean;
  feedLines: number;
  bleChunkSize: number;
  lastBluetoothId: string | null;
  lastBluetoothName: string | null;
  lastConnectedAt: string | null;
}

export interface PlatformCapabilities {
  isAndroid: boolean;
  isIOS: boolean;
  isMobile: boolean;
  isStandalonePWA: boolean;
  hasWebBluetooth: boolean;
  hasGetDevices: boolean;
}

export type BluetoothConnectionStatus =
  | 'not-paired'
  | 'saved-standby'
  | 'connecting'
  | 'reconnecting'
  | 'connected'
  | 'disconnected';

export interface BluetoothPrinterState {
  supported: boolean;
  getDevicesSupported: boolean;
  watchAdvertisementsSupported: boolean;
  status: BluetoothConnectionStatus;
  connected: boolean;
  connecting: boolean;
  savedDeviceId: string | null;
  savedDeviceName: string | null;
  deviceName: string | null;
  deviceId: string | null;
  // Raw signal & connection diagnostics
  rssi: number | null;
  txPower: number | null;
  rssiUpdatedAt: string | null;
  rssiHistory: number[];
  watchingAdvertisements: boolean;
  gattLatencyMs: number | null;
  serviceUuid: string | null;
  characteristicUuid: string | null;
  writeMode: 'writeWithoutResponse' | 'writeWithResponse' | 'writeValue' | null;
  bleChunkSize: number;
  lastConnectedAt: string | null;
  lastPingAt: string | null;
  reconnectAttempts: number;
  lastError: string | null;
}

const DEVICE_PRINTER_STORAGE_KEY = 'velvora_device_printer_v1';

const DEFAULT_CONFIG: DevicePrinterConfig = {
  paperWidthOverride: 'store-default',
  autoCut: true,
  feedLines: 3,
  bleChunkSize: 100,
  lastBluetoothId: null,
  lastBluetoothName: null,
  lastConnectedAt: null,
};

// Structural Web Bluetooth interfaces (no external @types package required)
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

interface BluetoothAdvertisingEventLike extends Event {
  rssi?: number;
  txPower?: number;
  device?: BluetoothDeviceLike;
}

interface BluetoothDeviceLike {
  id: string;
  name?: string;
  gatt?: BluetoothRemoteGATTServerLike;
  watchingAdvertisements?: boolean;
  watchAdvertisements?: (options?: { signal?: AbortSignal }) => Promise<void>;
  addEventListener: (type: string, listener: (event: Event) => void) => void;
  removeEventListener: (type: string, listener: (event: Event) => void) => void;
}

interface NavigatorBluetoothLike {
  requestDevice: (options: {
    acceptAllDevices?: boolean;
    filters?: Array<{ services?: string[]; namePrefix?: string }>;
    optionalServices?: string[];
  }) => Promise<BluetoothDeviceLike>;
  getDevices?: () => Promise<BluetoothDeviceLike[]>;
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
      hasGetDevices: false,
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
  const bt = getNavigatorBluetooth();
  const hasWebBluetooth = bt !== null;
  const hasGetDevices = bt !== null && typeof bt.getDevices === 'function';

  return {
    isAndroid,
    isIOS,
    isMobile,
    isStandalonePWA,
    hasWebBluetooth,
    hasGetDevices,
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
        typeof parsed.bleChunkSize === 'number' &&
        parsed.bleChunkSize >= 20 &&
        parsed.bleChunkSize <= 512
          ? Math.round(parsed.bleChunkSize)
          : DEFAULT_CONFIG.bleChunkSize,
      lastBluetoothId:
        typeof parsed.lastBluetoothId === 'string' && parsed.lastBluetoothId.trim()
          ? parsed.lastBluetoothId.trim()
          : null,
      lastBluetoothName:
        typeof parsed.lastBluetoothName === 'string' && parsed.lastBluetoothName.trim()
          ? parsed.lastBluetoothName.trim()
          : null,
      lastConnectedAt:
        typeof parsed.lastConnectedAt === 'string' && parsed.lastConnectedAt.trim()
          ? parsed.lastConnectedAt.trim()
          : null,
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
// ESC/POS VELVORA LOGO RASTER BITMAP ENCODER (GS v 0 — 1-bit monochrome)
// ============================================================================
const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

const cachedLogoEscPos = new Map<PaperWidth, Uint8Array>();

function loadImageSafe(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function drawVelvoraMarkFallback(ctx: CanvasRenderingContext2D, size: number): void {
  const scale = size / 64;
  ctx.save();
  ctx.scale(scale, scale);

  ctx.fillStyle = '#000000';
  const leftPetal = new Path2D('M32 57 C 23 46 9 31 11 9 C 22 13 30.5 29 32 57 Z');
  const rightPetal = new Path2D('M32 57 C 41 46 55 31 53 9 C 42 13 33.5 29 32 57 Z');
  ctx.fill(leftPetal);
  ctx.fill(rightPetal);

  ctx.beginPath();
  ctx.arc(32, 11, 4, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

async function renderVelvoraLogoEscPos(paperWidth: PaperWidth): Promise<Uint8Array> {
  const cached = cachedLogoEscPos.get(paperWidth);
  if (cached) return cached;

  const widthPx = paperWidth === '58mm' ? 96 : 120;
  const heightPx = widthPx;
  const widthBytes = widthPx / 8;

  const canvas = document.createElement('canvas');
  canvas.width = widthPx;
  canvas.height = heightPx;
  const ctx = canvas.getContext('2d');
  if (!ctx) return new Uint8Array(0);

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, widthPx, heightPx);

  const logoImg = await loadImageSafe(VELVORA_LOGO_PATH);
  if (logoImg) {
    ctx.drawImage(logoImg, 0, 0, widthPx, heightPx);
  } else {
    drawVelvoraMarkFallback(ctx, widthPx);
  }

  const imageData = ctx.getImageData(0, 0, widthPx, heightPx).data;

  const headerSize = 8;
  const totalSize = headerSize + widthBytes * heightPx;
  const out = new Uint8Array(totalSize);

  out[0] = GS;
  out[1] = 0x76; // 'v'
  out[2] = 0x30; // '0'
  out[3] = 0x00; // Normal 1x1 raster mode
  out[4] = widthBytes & 0xff;
  out[5] = (widthBytes >> 8) & 0xff;
  out[6] = heightPx & 0xff;
  out[7] = (heightPx >> 8) & 0xff;

  let offset = headerSize;
  for (let y = 0; y < heightPx; y++) {
    for (let xByte = 0; xByte < widthBytes; xByte++) {
      let byteVal = 0;
      for (let bit = 0; bit < 8; bit++) {
        const x = xByte * 8 + bit;
        const idx = (y * widthPx + x) * 4;
        const r = imageData[idx];
        const g = imageData[idx + 1];
        const b = imageData[idx + 2];
        const a = imageData[idx + 3];
        const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
        if (a > 64 && luminance < 205) {
          byteVal |= 0x80 >> bit;
        }
      }
      out[offset++] = byteVal;
    }
  }

  cachedLogoEscPos.set(paperWidth, out);
  return out;
}

// ============================================================================
// ESC/POS BINARY RECEIPT ENCODER (58mm = 32 cols, 80mm = 48 cols)
// ============================================================================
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

export async function buildEscPosReceiptWithLogo(
  payload: ReceiptPayload,
  paperWidth: PaperWidth,
  options?: { autoCut?: boolean; feedLines?: number }
): Promise<Uint8Array> {
  const cols = paperWidth === '58mm' ? 32 : 48;
  const sep = '-'.repeat(cols);
  const doubleSep = '='.repeat(cols);
  const autoCut = options?.autoCut ?? true;
  const feedLines = options?.feedLines ?? 3;

  const chunks: Uint8Array[] = [];
  const pushBytes = (...arr: number[]) => {
    chunks.push(new Uint8Array(arr.map((b) => b & 0xff)));
  };
  const pushLine = (str: string) => {
    const clean = str.replace(/[^\x20-\x7E]/g, ' ');
    const buf = new Uint8Array(clean.length + 1);
    for (let i = 0; i < clean.length; i++) {
      buf[i] = clean.charCodeAt(i) & 0x7f;
    }
    buf[clean.length] = LF;
    chunks.push(buf);
  };

  pushBytes(ESC, 0x40);
  pushBytes(ESC, 0x61, 0x01);

  try {
    const logoBytes = await renderVelvoraLogoEscPos(paperWidth);
    if (logoBytes.length > 0) {
      chunks.push(logoBytes);
      pushBytes(LF);
    }
  } catch {
    // Proceed with text header if canvas raster is unavailable
  }

  pushBytes(ESC, 0x61, 0x01);
  pushBytes(ESC, 0x45, 0x01);
  pushBytes(GS, 0x21, 0x11);
  pushLine(toPrinterAscii(payload.storeName || 'VelVora').toUpperCase());
  pushBytes(GS, 0x21, 0x00);
  pushBytes(ESC, 0x45, 0x00);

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

  if (payload.isDuplicate && !payload.isReturnSlip) {
    pushLine(sep);
    pushBytes(ESC, 0x45, 0x01);
    pushLine('*** DUPLICATE COPY ***');
    pushBytes(ESC, 0x45, 0x00);
  }

  if (payload.isReturnSlip) {
    pushLine(sep);
    pushBytes(ESC, 0x45, 0x01);
    pushLine('RETURN CREDIT SLIP (7-DAY)');
    pushBytes(ESC, 0x45, 0x00);
  }

  pushLine(sep);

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
  pushBytes(ESC, 0x45, 0x01);
  pushBytes(GS, 0x21, 0x01);
  pushLine(
    padEscPosLine(
      payload.isReturnSlip ? 'TOTAL REFUND' : 'GRAND TOTAL',
      (payload.isReturnSlip ? '-' : '') +
        formatAmount(payload.currencySymbol, payload.grandTotal),
      cols
    )
  );
  pushBytes(GS, 0x21, 0x00);
  pushBytes(ESC, 0x45, 0x00);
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

  pushBytes(ESC, 0x61, 0x01);
  if (payload.receiptFooter) {
    for (const fLine of wrapPrinterText(payload.receiptFooter, cols)) {
      pushLine(fLine);
    }
  }
  pushLine(`${toPrinterAscii(payload.storeName || 'VelVora')} POS`);

  for (let i = 0; i < feedLines; i++) {
    pushBytes(LF);
  }

  if (autoCut) {
    pushBytes(GS, 0x56, 0x42, 0x03);
  }

  let totalLength = 0;
  for (const c of chunks) totalLength += c.length;
  const merged = new Uint8Array(totalLength);
  let pos = 0;
  for (const c of chunks) {
    merged.set(c, pos);
    pos += c.length;
  }
  return merged;
}

// ============================================================================
// DIRECT BLUETOOTH (BLE) PRINTER MANAGER + PERSISTENT AUTO-RECONNECT + RSSI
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
let disconnectHandlerRef: ((ev: Event) => void) | null = null;
let advertisementHandlerRef: ((ev: Event) => void) | null = null;
let watchAbortController: AbortController | null = null;
let manualDisconnectRequested = false;
let reconnectTimerRef: number | null = null;

function createInitialBleState(): BluetoothPrinterState {
  const bt = getNavigatorBluetooth();
  const cfg = loadDevicePrinterConfig();
  const hasSaved = Boolean(cfg.lastBluetoothId || cfg.lastBluetoothName);
  return {
    supported: bt !== null,
    getDevicesSupported: bt !== null && typeof bt.getDevices === 'function',
    watchAdvertisementsSupported: false,
    status: hasSaved ? 'saved-standby' : 'not-paired',
    connected: false,
    connecting: false,
    savedDeviceId: cfg.lastBluetoothId,
    savedDeviceName: cfg.lastBluetoothName,
    deviceName: cfg.lastBluetoothName,
    deviceId: cfg.lastBluetoothId,
    rssi: null,
    txPower: null,
    rssiUpdatedAt: null,
    rssiHistory: [],
    watchingAdvertisements: false,
    gattLatencyMs: null,
    serviceUuid: null,
    characteristicUuid: null,
    writeMode: null,
    bleChunkSize: cfg.bleChunkSize,
    lastConnectedAt: cfg.lastConnectedAt,
    lastPingAt: null,
    reconnectAttempts: 0,
    lastError: null,
  };
}

let bleState: BluetoothPrinterState = createInitialBleState();

type BleListener = (state: BluetoothPrinterState) => void;
const bleListeners = new Set<BleListener>();

function updateBleState(patch: Partial<BluetoothPrinterState>) {
  const bt = getNavigatorBluetooth();
  bleState = {
    ...bleState,
    ...patch,
    supported: bt !== null,
    getDevicesSupported: bt !== null && typeof bt.getDevices === 'function',
  };
  bleListeners.forEach((l) => l(bleState));
}

export function getBluetoothPrinterState(): BluetoothPrinterState {
  const bt = getNavigatorBluetooth();
  return {
    ...bleState,
    supported: bt !== null,
    getDevicesSupported: bt !== null && typeof bt.getDevices === 'function',
  };
}

export function subscribeBluetoothPrinterState(listener: BleListener): () => void {
  bleListeners.add(listener);
  return () => {
    bleListeners.delete(listener);
  };
}

function stopAdvertisementWatcher(): void {
  if (watchAbortController) {
    try {
      watchAbortController.abort();
    } catch {
      // ignore
    }
    watchAbortController = null;
  }
  if (activeBleDevice && advertisementHandlerRef) {
    try {
      activeBleDevice.removeEventListener('advertisementreceived', advertisementHandlerRef);
    } catch {
      // ignore
    }
    advertisementHandlerRef = null;
  }
  updateBleState({ watchingAdvertisements: false });
}

async function startAdvertisementWatcher(
  device: BluetoothDeviceLike,
  autoReconnectOnPacket = false
): Promise<boolean> {
  if (typeof device.watchAdvertisements !== 'function') {
    updateBleState({
      watchAdvertisementsSupported: false,
      watchingAdvertisements: false,
    });
    return false;
  }

  stopAdvertisementWatcher();

  advertisementHandlerRef = (ev: Event) => {
    const adv = ev as BluetoothAdvertisingEventLike;
    const rawRssi = typeof adv.rssi === 'number' && Number.isFinite(adv.rssi) ? adv.rssi : null;
    const rawTx =
      typeof adv.txPower === 'number' && Number.isFinite(adv.txPower) ? adv.txPower : null;
    const nowIso = new Date().toISOString();

    if (rawRssi !== null) {
      const nextHistory = [...bleState.rssiHistory, rawRssi].slice(-12);
      updateBleState({
        rssi: rawRssi,
        txPower: rawTx ?? bleState.txPower,
        rssiUpdatedAt: nowIso,
        rssiHistory: nextHistory,
      });
    }

    // If printer came back in range / powered on while in standby, reconnect automatically
    if (
      autoReconnectOnPacket &&
      !manualDisconnectRequested &&
      !device.gatt?.connected &&
      !bleState.connecting
    ) {
      void connectToExistingDevice(device, { silent: true });
    }
  };

  device.addEventListener('advertisementreceived', advertisementHandlerRef);

  try {
    watchAbortController = new AbortController();
    await device.watchAdvertisements({ signal: watchAbortController.signal });
    updateBleState({
      watchAdvertisementsSupported: true,
      watchingAdvertisements: true,
    });
    return true;
  } catch {
    // Some Chrome/Android/Bluefy builds throw NotSupportedError without experimental flag
    if (advertisementHandlerRef) {
      device.removeEventListener('advertisementreceived', advertisementHandlerRef);
      advertisementHandlerRef = null;
    }
    watchAbortController = null;
    updateBleState({
      watchAdvertisementsSupported: false,
      watchingAdvertisements: false,
    });
    return false;
  }
}

interface ResolvedCharacteristicInfo {
  serviceUuid: string;
  characteristic: BluetoothRemoteGATTCharacteristicLike;
  writeMode: 'writeWithoutResponse' | 'writeWithResponse' | 'writeValue';
}

async function resolveWritableCharacteristic(
  server: BluetoothRemoteGATTServerLike
): Promise<ResolvedCharacteristicInfo> {
  const discoveredServices: BluetoothRemoteGATTServiceLike[] = [];

  try {
    const all = await server.getPrimaryServices();
    discoveredServices.push(...all);
  } catch {
    for (const uuid of THERMAL_BLE_SERVICES) {
      try {
        const svc = await server.getPrimaryService(uuid);
        discoveredServices.push(svc);
      } catch {
        // service not present on this printer
      }
    }
  }

  let fallback: ResolvedCharacteristicInfo | null = null;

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
      const writeMode: ResolvedCharacteristicInfo['writeMode'] =
        Boolean(ch.properties?.writeWithoutResponse) &&
        typeof ch.writeValueWithoutResponse === 'function'
          ? 'writeWithoutResponse'
          : typeof ch.writeValueWithResponse === 'function'
            ? 'writeWithResponse'
            : 'writeValue';

      const info: ResolvedCharacteristicInfo = {
        serviceUuid: service.uuid,
        characteristic: ch,
        writeMode,
      };
      if (PREFERRED_WRITE_CHAR_UUIDS.has(ch.uuid.toLowerCase())) {
        return info;
      }
      if (!fallback) {
        fallback = info;
      }
    }
  }

  if (fallback) return fallback;
  throw new Error(
    'This Bluetooth device does not expose a writable BLE thermal printer characteristic.'
  );
}

function attachDeviceListeners(device: BluetoothDeviceLike): void {
  if (activeBleDevice && activeBleDevice !== device && disconnectHandlerRef) {
    activeBleDevice.removeEventListener('gattserverdisconnected', disconnectHandlerRef);
  }
  if (disconnectHandlerRef) {
    device.removeEventListener('gattserverdisconnected', disconnectHandlerRef);
  }

  disconnectHandlerRef = () => {
    activeBleChar = null;
    if (manualDisconnectRequested) {
      updateBleState({
        status: bleState.savedDeviceId ? 'saved-standby' : 'disconnected',
        connected: false,
        connecting: false,
      });
      return;
    }

    // Unexpected disconnect (printer slept or moved out of range): attempt automatic reconnect
    updateBleState({
      status: 'reconnecting',
      connected: false,
      connecting: false,
    });

    if (reconnectTimerRef !== null) {
      window.clearTimeout(reconnectTimerRef);
    }
    if (bleState.reconnectAttempts < 2 && activeBleDevice === device) {
      reconnectTimerRef = window.setTimeout(() => {
        if (manualDisconnectRequested || activeBleDevice !== device || device.gatt?.connected) {
          return;
        }
        updateBleState({ reconnectAttempts: bleState.reconnectAttempts + 1 });
        void connectToExistingDevice(device, { silent: true }).catch(() => {
          // If printer is still off/out of range, watch advertisements so it wakes cleanly
          void startAdvertisementWatcher(device, true);
        });
      }, 2000);
    } else {
      updateBleState({ status: 'saved-standby' });
      void startAdvertisementWatcher(device, true);
    }
  };

  device.addEventListener('gattserverdisconnected', disconnectHandlerRef);
}

async function connectToExistingDevice(
  device: BluetoothDeviceLike,
  options?: { silent?: boolean }
): Promise<BluetoothPrinterState> {
  if (!device.gatt) {
    throw new Error('Selected Bluetooth device does not expose a GATT server.');
  }

  manualDisconnectRequested = false;
  if (reconnectTimerRef !== null) {
    window.clearTimeout(reconnectTimerRef);
    reconnectTimerRef = null;
  }

  updateBleState({
    status: bleState.reconnectAttempts > 0 ? 'reconnecting' : 'connecting',
    connecting: true,
    lastError: options?.silent ? bleState.lastError : null,
  });

  const startedAt = performance.now();
  try {
    // Capture a quick advertisement RSSI sample before GATT connect if supported
    void startAdvertisementWatcher(device, false);

    const server = device.gatt.connected ? device.gatt : await device.gatt.connect();
    const resolved = await resolveWritableCharacteristic(server);
    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));

    activeBleDevice = device;
    activeBleChar = resolved.characteristic;
    attachDeviceListeners(device);

    const name = device.name || loadDevicePrinterConfig().lastBluetoothName || 'Bluetooth Thermal Printer';
    const connectedAt = new Date().toISOString();
    const cfg = saveDevicePrinterConfig({
      lastBluetoothId: device.id,
      lastBluetoothName: name,
      lastConnectedAt: connectedAt,
    });

    updateBleState({
      status: 'connected',
      connected: true,
      connecting: false,
      savedDeviceId: device.id,
      savedDeviceName: name,
      deviceName: name,
      deviceId: device.id,
      gattLatencyMs: latencyMs,
      serviceUuid: resolved.serviceUuid,
      characteristicUuid: resolved.characteristic.uuid,
      writeMode: resolved.writeMode,
      bleChunkSize: cfg.bleChunkSize,
      lastConnectedAt: connectedAt,
      lastPingAt: connectedAt,
      reconnectAttempts: 0,
      lastError: null,
      watchAdvertisementsSupported: typeof device.watchAdvertisements === 'function',
    });
    return getBluetoothPrinterState();
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : 'Failed to reconnect to saved Bluetooth printer.';
    const hasSaved = Boolean(bleState.savedDeviceId || device.id);
    updateBleState({
      status: hasSaved ? 'saved-standby' : 'disconnected',
      connecting: false,
      connected: false,
      lastError: options?.silent ? bleState.lastError : msg,
    });
    throw new Error(msg);
  }
}

/**
 * Automatically restores and connects to the previously paired Bluetooth thermal printer
 * using Web Bluetooth `getDevices()` — so once paired, users do not need to pair again.
 */
export async function restoreSavedBluetoothPrinter(options?: {
  silent?: boolean;
}): Promise<BluetoothPrinterState | null> {
  if (activeBleDevice?.gatt?.connected && activeBleChar) {
    return getBluetoothPrinterState();
  }

  const bt = getNavigatorBluetooth();
  if (!bt || typeof bt.getDevices !== 'function') {
    return null;
  }

  const cfg = loadDevicePrinterConfig();
  let permittedDevices: BluetoothDeviceLike[] = [];
  try {
    permittedDevices = await bt.getDevices();
  } catch {
    return null;
  }

  if (permittedDevices.length === 0) {
    return null;
  }

  const matched =
    (cfg.lastBluetoothId
      ? permittedDevices.find((d) => d.id === cfg.lastBluetoothId)
      : undefined) ??
    (cfg.lastBluetoothName
      ? permittedDevices.find((d) => d.name && d.name === cfg.lastBluetoothName)
      : undefined) ??
    permittedDevices[0];

  if (!matched) return null;

  activeBleDevice = matched;
  const savedName = matched.name || cfg.lastBluetoothName || 'Bluetooth Thermal Printer';
  saveDevicePrinterConfig({
    lastBluetoothId: matched.id,
    lastBluetoothName: savedName,
  });
  updateBleState({
    savedDeviceId: matched.id,
    savedDeviceName: savedName,
    deviceId: matched.id,
    deviceName: savedName,
    watchAdvertisementsSupported: typeof matched.watchAdvertisements === 'function',
  });

  try {
    return await connectToExistingDevice(matched, { silent: options?.silent });
  } catch (err) {
    // Printer may currently be turned off — watch advertisements so it auto-connects when turned on
    void startAdvertisementWatcher(matched, true);
    if (!options?.silent) throw err;
    return null;
  }
}

export async function connectBluetoothPrinter(options?: {
  forcePicker?: boolean;
}): Promise<BluetoothPrinterState> {
  const bt = getNavigatorBluetooth();
  if (!bt) {
    const msg = detectPlatformCapabilities().isIOS
      ? 'iOS Safari does not expose Web Bluetooth. Open VelVora POS in Bluefy — Web BLE Browser (free on App Store) to connect your Bluetooth thermal printer.'
      : 'Web Bluetooth is not supported in this browser. Open VelVora POS in Chrome or Edge to connect your Bluetooth thermal printer.';
    updateBleState({ lastError: msg, connecting: false });
    throw new Error(msg);
  }

  // Try reconnecting to already-saved paired printer first unless user explicitly asked to pick another
  if (!options?.forcePicker) {
    try {
      const restored = await restoreSavedBluetoothPrinter({ silent: true });
      if (restored?.connected) {
        return restored;
      }
    } catch {
      // Fall through to picker if saved device is unavailable
    }
  }

  manualDisconnectRequested = false;
  updateBleState({ status: 'connecting', connecting: true, lastError: null });
  try {
    const device = await bt.requestDevice({
      acceptAllDevices: true,
      optionalServices: THERMAL_BLE_SERVICES,
    });

    return await connectToExistingDevice(device, { silent: false });
  } catch (err) {
    const isCancel =
      err instanceof Error &&
      (err.name === 'NotFoundError' || /cancel/i.test(err.message));
    const msg = isCancel
      ? 'Bluetooth pairing cancelled.'
      : err instanceof Error
        ? err.message
        : 'Failed to connect to Bluetooth printer.';
    const hasSaved = Boolean(bleState.savedDeviceId || bleState.savedDeviceName);
    updateBleState({
      status: activeBleDevice?.gatt?.connected
        ? 'connected'
        : hasSaved
          ? 'saved-standby'
          : 'not-paired',
      connecting: false,
      connected: Boolean(activeBleDevice?.gatt?.connected && activeBleChar),
      lastError: isCancel ? null : msg,
    });
    throw new Error(msg);
  }
}

export interface AutoPairLoginResult {
  outcome: 'connected' | 'standby' | 'unsupported' | 'needs-gesture' | 'cancelled' | 'error';
  deviceName?: string | null;
  message?: string;
}

/**
 * Called immediately on POS login:
 * 1. If a printer was previously paired, automatically restores & reconnects with zero popup.
 * 2. If no printer has been paired on this device yet, immediately opens the Bluetooth pairing
 *    dialog while the Sign-In button click user gesture is still active.
 */
export async function autoPairBluetoothOnLogin(): Promise<AutoPairLoginResult> {
  const bt = getNavigatorBluetooth();
  if (!bt) {
    return { outcome: 'unsupported' };
  }

  if (activeBleDevice?.gatt?.connected && activeBleChar) {
    return {
      outcome: 'connected',
      deviceName: bleState.deviceName,
      message: `Bluetooth printer ready: ${bleState.deviceName || 'Thermal Printer'}.`,
    };
  }

  // Step 1: Silently restore & connect any already-saved paired printer (zero popup)
  try {
    const restored = await restoreSavedBluetoothPrinter({ silent: true });
    if (restored?.connected) {
      return {
        outcome: 'connected',
        deviceName: restored.deviceName,
        message: `Bluetooth printer connected: ${restored.deviceName || 'Thermal Printer'}.`,
      };
    }
  } catch {
    // proceed to check whether a saved device exists in standby
  }

  // If browser remembered a paired device handle but printer is currently powered off, stay in standby auto-wake
  if (activeBleDevice) {
    return {
      outcome: 'standby',
      deviceName: bleState.savedDeviceName,
      message: `Saved printer (${bleState.savedDeviceName || 'Bluetooth Printer'}) is in standby — turn it on to auto-connect.`,
    };
  }

  // Step 2: First-time login on this device — launch Bluetooth pairing dialog immediately
  try {
    const state = await connectBluetoothPrinter({ forcePicker: true });
    return {
      outcome: 'connected',
      deviceName: state.deviceName,
      message: `Paired & saved Bluetooth printer: ${state.deviceName || 'Thermal Printer'}.`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (/cancel/i.test(msg)) {
      return { outcome: 'cancelled' };
    }
    if (/gesture|activation|SecurityError/i.test(msg)) {
      updateBleState({ lastError: null });
      return { outcome: 'needs-gesture' };
    }
    return { outcome: 'error', message: msg };
  }
}

export function disconnectBluetoothPrinter(): void {
  manualDisconnectRequested = true;
  if (reconnectTimerRef !== null) {
    window.clearTimeout(reconnectTimerRef);
    reconnectTimerRef = null;
  }
  stopAdvertisementWatcher();
  try {
    if (activeBleDevice?.gatt?.connected) {
      activeBleDevice.gatt.disconnect();
    }
  } catch {
    // ignore
  } finally {
    activeBleChar = null;
    const cfg = loadDevicePrinterConfig();
    const hasSaved = Boolean(cfg.lastBluetoothId || cfg.lastBluetoothName);
    updateBleState({
      status: hasSaved ? 'saved-standby' : 'disconnected',
      connected: false,
      connecting: false,
      gattLatencyMs: null,
      reconnectAttempts: 0,
      lastError: null,
    });
  }
}

export function forgetSavedBluetoothPrinter(): void {
  manualDisconnectRequested = true;
  if (reconnectTimerRef !== null) {
    window.clearTimeout(reconnectTimerRef);
    reconnectTimerRef = null;
  }
  stopAdvertisementWatcher();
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
    saveDevicePrinterConfig({
      lastBluetoothId: null,
      lastBluetoothName: null,
      lastConnectedAt: null,
    });
    updateBleState({
      status: 'not-paired',
      connected: false,
      connecting: false,
      savedDeviceId: null,
      savedDeviceName: null,
      deviceName: null,
      deviceId: null,
      rssi: null,
      txPower: null,
      rssiUpdatedAt: null,
      rssiHistory: [],
      watchingAdvertisements: false,
      gattLatencyMs: null,
      serviceUuid: null,
      characteristicUuid: null,
      writeMode: null,
      lastConnectedAt: null,
      lastPingAt: null,
      reconnectAttempts: 0,
      lastError: null,
    });
  }
}

/**
 * Runs a live Bluetooth diagnostic check:
 * - Restores/verifies the saved paired device if not yet connected
 * - Probes GATT primary services round-trip latency (ms)
 * - Starts/refreshes BLE advertisement watcher to capture raw RSSI (dBm) & TX Power
 */
export async function runBluetoothDiagnostics(): Promise<BluetoothPrinterState> {
  if (!activeBleDevice) {
    await restoreSavedBluetoothPrinter({ silent: true });
  }

  const device = activeBleDevice;
  if (!device) {
    updateBleState({
      lastPingAt: new Date().toISOString(),
    });
    return getBluetoothPrinterState();
  }

  // Trigger or refresh advertisement watcher to sample raw RSSI (dBm)
  void startAdvertisementWatcher(device, false);

  if (!device.gatt) {
    return getBluetoothPrinterState();
  }

  const pingStarted = performance.now();
  try {
    const server = device.gatt.connected ? device.gatt : await device.gatt.connect();
    const resolved = await resolveWritableCharacteristic(server);
    const latencyMs = Math.max(1, Math.round(performance.now() - pingStarted));

    activeBleChar = resolved.characteristic;
    attachDeviceListeners(device);

    const nowIso = new Date().toISOString();
    const name = device.name || bleState.savedDeviceName || 'Bluetooth Thermal Printer';
    saveDevicePrinterConfig({
      lastBluetoothId: device.id,
      lastBluetoothName: name,
      lastConnectedAt: nowIso,
    });

    updateBleState({
      status: 'connected',
      connected: true,
      connecting: false,
      deviceId: device.id,
      deviceName: name,
      savedDeviceId: device.id,
      savedDeviceName: name,
      gattLatencyMs: latencyMs,
      serviceUuid: resolved.serviceUuid,
      characteristicUuid: resolved.characteristic.uuid,
      writeMode: resolved.writeMode,
      lastConnectedAt: nowIso,
      lastPingAt: nowIso,
      lastError: null,
    });
    return getBluetoothPrinterState();
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : 'Printer did not respond to Bluetooth diagnostic ping.';
    updateBleState({
      status: bleState.savedDeviceId ? 'saved-standby' : 'disconnected',
      connected: false,
      connecting: false,
      gattLatencyMs: null,
      lastPingAt: new Date().toISOString(),
      lastError: msg,
    });
    throw new Error(msg);
  }
}

async function ensureConnectedBleCharacteristic(): Promise<BluetoothRemoteGATTCharacteristicLike> {
  if (activeBleDevice?.gatt?.connected && activeBleChar) {
    return activeBleChar;
  }

  // 1. Try reconnecting directly to in-memory paired device handle (zero popup)
  if (activeBleDevice?.gatt) {
    try {
      await connectToExistingDevice(activeBleDevice, { silent: true });
      if (activeBleChar) return activeBleChar;
    } catch {
      // fall through to getDevices / picker
    }
  }

  // 2. Try restoring previously paired device from Web Bluetooth getDevices() (zero popup!)
  const restored = await restoreSavedBluetoothPrinter({ silent: true });
  if (restored?.connected && activeBleChar) {
    return activeBleChar;
  }

  // 3. Only prompt Bluetooth pairing dialog if no saved device could be auto-connected
  await connectBluetoothPrinter({ forcePicker: true });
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
    const slice = new Uint8Array(
      bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length))
    );
    if (useWithoutResponse && characteristic.writeValueWithoutResponse) {
      await characteristic.writeValueWithoutResponse(slice);
    } else if (typeof characteristic.writeValueWithResponse === 'function') {
      await characteristic.writeValueWithResponse(slice);
    } else if (typeof characteristic.writeValue === 'function') {
      await characteristic.writeValue(slice);
    } else {
      throw new Error('Bluetooth characteristic does not support write operations.');
    }
    await new Promise((r) => window.setTimeout(r, 25));
  }
}

export async function printViaBluetooth(
  payload: ReceiptPayload,
  paperWidth: PaperWidth,
  config: DevicePrinterConfig = loadDevicePrinterConfig()
): Promise<string> {
  const characteristic = await ensureConnectedBleCharacteristic();
  const escposBytes = await buildEscPosReceiptWithLogo(payload, paperWidth, {
    autoCut: config.autoCut,
    feedLines: config.feedLines,
  });

  const startedAt = performance.now();
  try {
    await writeChunkedToBle(characteristic, escposBytes, config.bleChunkSize || 100);
  } catch (err) {
    if ((config.bleChunkSize || 100) > 20) {
      await writeChunkedToBle(characteristic, escposBytes, 20);
      saveDevicePrinterConfig({ bleChunkSize: 20 });
      updateBleState({ bleChunkSize: 20 });
    } else {
      const msg = err instanceof Error ? err.message : 'Bluetooth print write failed.';
      updateBleState({ lastError: msg });
      throw new Error(msg);
    }
  }

  const elapsedMs = Math.max(1, Math.round(performance.now() - startedAt));
  updateBleState({
    lastPingAt: new Date().toISOString(),
    lastError: null,
    gattLatencyMs: bleState.gattLatencyMs ?? elapsedMs,
  });

  return `Printed ${paperWidth} receipt with logo on ${bleState.deviceName || 'Bluetooth Thermal Printer'}.`;
}
