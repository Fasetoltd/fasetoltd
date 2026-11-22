import { VELVORA_LOGO_PATH } from '../types/pos.ts';
import type { PaperWidth, ReceiptPayload } from '../types/pos.ts';

interface ThermalReceiptProps {
  payload: ReceiptPayload;
  paperWidth: PaperWidth;
  printRoot?: boolean;
}

export function ThermalReceipt({ payload, paperWidth, printRoot = false }: ThermalReceiptProps) {
  const is58 = paperWidth === '58mm';
  const cur = payload.currencySymbol || 'Rs.';

  return (
    <div
      id={printRoot ? 'velvora-thermal-print-root' : undefined}
      data-paper={paperWidth}
      className={`mx-auto bg-white text-[#1A1211] print:text-black border border-[#E9DFD9] print:border-0 font-mono tabular-nums ${
        is58 ? 'w-[228px] text-[10.5px] px-3 py-3.5' : 'w-[304px] text-[11.5px] px-4 py-4'
      }`}
    >
      {/* Brand Header with Official VelVora Mark */}
      <div className="flex flex-col items-center text-center pb-2.5 border-b border-dashed border-[#2B1D1B]/50 print:border-black">
        <img
          src={VELVORA_LOGO_PATH}
          alt="VelVora mark"
          className={is58 ? 'w-9 h-9 mb-1' : 'w-11 h-11 mb-1.5'}
        />
        <div
          className={`font-display font-bold tracking-wide text-[#2B1D1B] print:text-black leading-none ${
            is58 ? 'text-xl' : 'text-2xl'
          }`}
        >
          {payload.storeName}
        </div>
        {payload.tagline && (
          <div className="font-sans text-[10px] text-[#6E5A56] print:text-black mt-0.5">{payload.tagline}</div>
        )}
        {payload.address && (
          <div className="font-sans text-[10px] text-[#2B1D1B] print:text-black mt-1.5 leading-snug">
            {payload.address}
          </div>
        )}
        {payload.phone && (
          <div className="text-[10.5px] font-semibold text-[#2B1D1B] print:text-black mt-0.5">
            Contact: {payload.phone}
          </div>
        )}
      </div>

      {/* Duplicate Copy Indicator (reprints only) */}
      {payload.isDuplicate && !payload.isReturnSlip && (
        <div className="my-2 py-1 px-2 border-y-2 border-dashed border-[#1A1211] print:border-black text-center font-mono font-bold text-[11px] tracking-[0.16em] uppercase text-[#1A1211] print:text-black">
          DUPLICATE COPY
        </div>
      )}

      {/* Bill / Return Slip Metadata */}
      <div className="py-2 space-y-0.5 border-b border-dashed border-[#2B1D1B]/50 print:border-black text-[10.5px]">
        {payload.isReturnSlip && (
          <div className="text-center font-sans font-bold text-[11px] tracking-wider uppercase text-[#6B1E33] print:text-black pb-1.5">
            Return Credit Slip (7-Day Policy)
          </div>
        )}
        <div className="flex justify-between gap-2">
          <span className="text-[#6E5A56] print:text-black">{payload.isReturnSlip ? 'Return #' : 'Bill #'}</span>
          <span className="font-semibold">{payload.billNumber}</span>
        </div>
        {payload.isReturnSlip && payload.originalBillNumber && (
          <div className="flex justify-between gap-2">
            <span className="text-[#6E5A56] print:text-black">Original Bill</span>
            <span className="font-semibold">{payload.originalBillNumber}</span>
          </div>
        )}
        <div className="flex justify-between gap-2">
          <span className="text-[#6E5A56] print:text-black">Date</span>
          <span>
            {new Date(payload.createdAt).toLocaleString([], {
              day: '2-digit',
              month: 'short',
              year: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            })}
          </span>
        </div>
        <div className="flex justify-between gap-2">
          <span className="text-[#6E5A56] print:text-black">Customer</span>
          <span className="truncate max-w-[165px] text-right font-medium">{payload.customerName}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span className="text-[#6E5A56] print:text-black">{payload.isReturnSlip ? 'Processed By' : 'Cashier'}</span>
          <span>
            {payload.cashierName} · {String(payload.paymentMethod).replace('_', ' ').toUpperCase()}
          </span>
        </div>
        {payload.isReturnSlip && payload.returnReason && (
          <div className="flex justify-between gap-2">
            <span className="text-[#6E5A56] print:text-black">Reason</span>
            <span className="text-right truncate max-w-[175px]">{payload.returnReason}</span>
          </div>
        )}
      </div>

      {/* Items */}
      <div className="py-2 border-b border-dashed border-[#2B1D1B]/50 print:border-black">
        <div className="flex justify-between text-[10px] font-semibold text-[#6E5A56] print:text-black pb-1 border-b border-[#E9DFD9] print:border-black/40">
          <span>{payload.isReturnSlip ? 'Returned Item' : 'Item'}</span>
          <span>{payload.isReturnSlip ? 'Refund' : 'Total'}</span>
        </div>
        <div className="divide-y divide-[#E9DFD9]/70 print:divide-black/25">
          {payload.items.map((item, idx) => (
            <div key={`${item.sku}-${idx}`} className="py-1.5">
              <div className="font-sans font-medium text-[#2B1D1B] print:text-black leading-snug">{item.name}</div>
              <div className="text-[9.5px] text-[#6E5A56] print:text-black mt-0.5">
                {item.size} · {item.color}
                {!payload.isReturnSlip ? ` · ${item.priceTier === 'wholesale' ? 'WS' : 'RT'}` : ''}
              </div>
              <div className="flex justify-between mt-0.5 text-[10.5px]">
                <span>
                  {item.qty} × {cur} {item.unitPrice.toLocaleString()}
                </span>
                <span className="font-semibold">
                  {payload.isReturnSlip ? '-' : ''}
                  {cur} {item.lineTotal.toLocaleString()}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Totals */}
      <div className="py-2 space-y-1 border-b border-dashed border-[#2B1D1B]/50 print:border-black">
        {!payload.isReturnSlip && (
          <div className="flex justify-between">
            <span className="text-[#6E5A56] print:text-black">Sub Total</span>
            <span>
              {cur} {payload.subTotal.toLocaleString()}
            </span>
          </div>
        )}
        {payload.discount > 0 && (
          <div className="flex justify-between">
            <span className="text-[#6E5A56] print:text-black">Discount</span>
            <span>
              -{cur} {payload.discount.toLocaleString()}
            </span>
          </div>
        )}
        {payload.labour > 0 && (
          <div className="flex justify-between">
            <span className="text-[#6E5A56] print:text-black">Labour / Delivery</span>
            <span>
              {cur} {payload.labour.toLocaleString()}
            </span>
          </div>
        )}
        {payload.tax > 0 && (
          <div className="flex justify-between">
            <span className="text-[#6E5A56] print:text-black">Tax</span>
            <span>
              {cur} {payload.tax.toLocaleString()}
            </span>
          </div>
        )}
        <div className="flex justify-between pt-1.5 mt-1 border-t border-[#2B1D1B]/25 print:border-black text-[13px] font-bold">
          <span>{payload.isReturnSlip ? 'Total Refund' : 'Grand Total'}</span>
          <span>
            {payload.isReturnSlip ? '-' : ''}
            {cur} {payload.grandTotal.toLocaleString()}
          </span>
        </div>
        {!payload.isReturnSlip && (
          <div className="flex justify-between text-[10.5px]">
            <span className="text-[#6E5A56] print:text-black">Paid ({String(payload.paymentMethod).toUpperCase()})</span>
            <span>
              {cur} {payload.paidAmount.toLocaleString()}
            </span>
          </div>
        )}
        {payload.creditAmount > 0 && (
          <div className="flex justify-between text-[10.5px] font-semibold">
            <span>Credit Due</span>
            <span>
              {cur} {payload.creditAmount.toLocaleString()}
            </span>
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="pt-2 text-center font-sans text-[10px] text-[#6E5A56] print:text-black leading-relaxed">
        <div>{payload.receiptFooter}</div>
        <div className="mt-1 font-mono text-[9.5px] text-[#2B1D1B]/70 print:text-black">{payload.storeName} POS</div>
      </div>
    </div>
  );
}
