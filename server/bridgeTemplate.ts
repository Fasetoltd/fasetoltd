export function generateBridgeScript(serverUrl: string, bridgeTokenPlaceholder: string): string {
  return `#!/usr/bin/env node
/**
 * VelVora POS — Local ESC/POS Thermal Print Bridge (Zero-Dependency Node.js)
 *
 * Connects outbound over HTTPS to your VelVora POS server's Cloud Print Queue
 * and prints incoming 58mm / 80mm receipts directly to a LAN (TCP 9100) or USB
 * ESC/POS thermal printer with zero router port-forwarding required.
 *
 * Usage:
 *   VELVORA_SERVER_URL="${serverUrl}" \\
 *   VELVORA_BRIDGE_TOKEN="${bridgeTokenPlaceholder}" \\
 *   PRINTER_HOST="192.168.1.100" \\
 *   PRINTER_PORT="9100" \\
 *   node velvora-print-bridge.mjs
 *
 * For USB printers on Linux/macOS, set PRINTER_USB_PATH="/dev/usb/lp0" instead of PRINTER_HOST.
 */

import fs from 'fs';
import net from 'net';

const SERVER_URL = (process.env.VELVORA_SERVER_URL || '${serverUrl}').replace(/\\/+$/, '');
const BRIDGE_TOKEN = process.env.VELVORA_BRIDGE_TOKEN || '${bridgeTokenPlaceholder}';
const PRINTER_HOST = process.env.PRINTER_HOST || '192.168.1.100';
const PRINTER_PORT = Number(process.env.PRINTER_PORT || '9100');
const PRINTER_USB_PATH = process.env.PRINTER_USB_PATH || '';
const POLL_MS = Number(process.env.POLL_MS || '2500');

const ESC = 0x1b;
const GS = 0x1d;

function padLine(left, right, width) {
  const maxLeft = Math.max(4, width - right.length - 1);
  const cleanLeft = left.length > maxLeft ? left.slice(0, maxLeft) : left;
  const spaces = Math.max(1, width - cleanLeft.length - right.length);
  return cleanLeft + ' '.repeat(spaces) + right;
}

function formatEscPos(job) {
  const p = job.payload;
  const cols = job.paperWidth === '58mm' ? 32 : 48;
  const sep = '-'.repeat(cols);
  const chunks = [];

  const pushText = (str) => chunks.push(Buffer.from(str + '\\n', 'utf8'));
  const pushBytes = (...bytes) => chunks.push(Buffer.from(bytes));

  // Initialize printer
  pushBytes(ESC, 0x40);
  // Center align + double size store name
  pushBytes(ESC, 0x61, 0x01);
  pushBytes(GS, 0x21, 0x11);
  pushText((p.storeName || 'VelVora').toUpperCase());
  pushBytes(GS, 0x21, 0x00);
  if (p.tagline) pushText(p.tagline);
  if (p.address) pushText(p.address);
  if (p.phone) pushText('Contact: ' + p.phone);
  if (p.isDuplicate) {
    pushText(sep);
    pushBytes(ESC, 0x45, 0x01);
    pushText('*** DUPLICATE COPY ***');
    pushBytes(ESC, 0x45, 0x00);
  }
  pushText(sep);

  // Left align metadata
  pushBytes(ESC, 0x61, 0x00);
  if (p.isReturnSlip) {
    pushBytes(ESC, 0x61, 0x01);
    pushBytes(ESC, 0x45, 0x01);
    pushText('*** RETURN CREDIT SLIP (7-DAY) ***');
    pushBytes(ESC, 0x45, 0x00);
    pushBytes(ESC, 0x61, 0x00);
    pushText(padLine('Return: ' + p.billNumber, new Date(p.createdAt).toLocaleString(), cols));
    if (p.originalBillNumber) pushText('Original Bill: ' + p.originalBillNumber);
  } else {
    pushText(padLine('Bill: ' + p.billNumber, new Date(p.createdAt).toLocaleString(), cols));
  }
  pushText('Customer: ' + p.customerName);
  pushText((p.isReturnSlip ? 'Staff: ' : 'Cashier: ') + p.cashierName + ' | ' + String(p.paymentMethod).replace('_', ' ').toUpperCase());
  if (p.isReturnSlip && p.returnReason) pushText('Reason: ' + p.returnReason);
  pushText(sep);

  for (const item of p.items) {
    pushText(item.name);
    const meta = [item.size, item.color].filter(Boolean).join(' / ');
    if (meta) pushText('  ' + meta + (p.isReturnSlip ? '' : ' (' + item.priceTier.toUpperCase() + ')'));
    const qtyRate = '  ' + item.qty + ' x ' + p.currencySymbol + item.unitPrice.toFixed(0);
    const total = (p.isReturnSlip ? '-' : '') + p.currencySymbol + item.lineTotal.toFixed(0);
    pushText(padLine(qtyRate, total, cols));
  }

  pushText(sep);
  if (!p.isReturnSlip) {
    pushText(padLine('Sub Total', p.currencySymbol + p.subTotal.toFixed(0), cols));
  }
  if (p.discount > 0) pushText(padLine('Discount', '-' + p.currencySymbol + p.discount.toFixed(0), cols));
  if (p.labour > 0) pushText(padLine('Delivery / Labour', p.currencySymbol + p.labour.toFixed(0), cols));
  if (p.tax > 0) pushText(padLine('Tax', p.currencySymbol + p.tax.toFixed(0), cols));

  pushBytes(ESC, 0x45, 0x01); // Bold on
  pushText(
    padLine(
      p.isReturnSlip ? 'TOTAL REFUND' : 'GRAND TOTAL',
      (p.isReturnSlip ? '-' : '') + p.currencySymbol + p.grandTotal.toFixed(0),
      cols
    )
  );
  pushBytes(ESC, 0x45, 0x00); // Bold off

  if (!p.isReturnSlip) {
    pushText(padLine('Paid', p.currencySymbol + p.paidAmount.toFixed(0), cols));
  }
  if (p.creditAmount > 0) {
    pushText(padLine('Credit Balance', p.currencySymbol + p.creditAmount.toFixed(0), cols));
  }

  pushText(sep);
  pushBytes(ESC, 0x61, 0x01);
  if (p.receiptFooter) pushText(p.receiptFooter);
  pushText('');
  // Partial paper cut (minimal feed so no empty blank paper wastes out)
  pushBytes(GS, 0x56, 0x42, 0x03);

  return Buffer.concat(chunks);
}

function sendToPrinter(buffer) {
  if (PRINTER_USB_PATH) {
    return new Promise((resolve, reject) => {
      fs.writeFile(PRINTER_USB_PATH, buffer, (err) => (err ? reject(err) : resolve()));
    });
  }
  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    socket.setTimeout(6000);
    socket.connect(PRINTER_PORT, PRINTER_HOST, () => {
      socket.write(buffer, () => {
        socket.end();
        resolve();
      });
    });
    socket.on('timeout', () => {
      socket.destroy();
      reject(new Error('Printer TCP timeout (' + PRINTER_HOST + ':' + PRINTER_PORT + ')'));
    });
    socket.on('error', (err) => reject(err));
  });
}

async function pollLoop() {
  if (!BRIDGE_TOKEN || BRIDGE_TOKEN.includes('PASTE_BRIDGE_TOKEN')) {
    console.error('[VelVora Bridge] Set VELVORA_BRIDGE_TOKEN before running.');
    process.exit(1);
  }
  console.log('[VelVora Bridge] Connected to', SERVER_URL);
  console.log('[VelVora Bridge] Target printer:', PRINTER_USB_PATH || (PRINTER_HOST + ':' + PRINTER_PORT));

  while (true) {
    try {
      const res = await fetch(SERVER_URL + '/api/print-jobs/bridge/next', {
        headers: { 'X-Bridge-Token': BRIDGE_TOKEN },
      });
      if (res.ok) {
        const data = await res.json();
        if (data.job) {
          console.log('[VelVora Bridge] Printing bill', data.job.billNumber);
          try {
            const escpos = formatEscPos(data.job);
            await sendToPrinter(escpos);
            await fetch(SERVER_URL + '/api/print-jobs/bridge/' + data.job.id + '/ack', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-Bridge-Token': BRIDGE_TOKEN,
              },
              body: JSON.stringify({ status: 'printed' }),
            });
            console.log('[VelVora Bridge] Printed successfully:', data.job.billNumber);
          } catch (printErr) {
            console.error('[VelVora Bridge] Print error:', printErr.message);
            await fetch(SERVER_URL + '/api/print-jobs/bridge/' + data.job.id + '/ack', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-Bridge-Token': BRIDGE_TOKEN,
              },
              body: JSON.stringify({ status: 'failed', errorMessage: printErr.message }),
            });
          }
          continue;
        }
      } else if (res.status === 401) {
        console.error('[VelVora Bridge] Invalid Bridge Token (401). Rotate & update token.');
      }
    } catch (err) {
      console.error('[VelVora Bridge] Network error:', err.message);
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

pollLoop();
`;
}
