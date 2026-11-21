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
      className={`mx-auto bg-white text-[#1A1211] border border-[#E9DFD9] font-mono tabular-nums ${
        is58 ? 'w-[228px] text-[10.5px] px-3 py-4' : 'w-[304px] text-[11.5px] px-4 py-5'
      }`}
    >
      {/* Brand Header with Official VelVora Mark */}
      <div className="flex flex-col items-center text-center pb-3 border-b border-dashed border-[#2B1D1B]/40">
        <img
          src={VELVORA_LOGO_PATH}
          alt="VelVora mark"
          className={is58 ? 'w-9 h-9 mb-1' : 'w-11 h-11 mb-1.5'}
        />
        <div
          className={`font-display font-bold tracking-wide text-[#2B1D1B] leading-none ${
            is58 ? 'text-xl' : 'text-2xl'
          }`}
        >
          {payload.storeName}
        </div>
        {payload.tagline && (
          <div className="font-sans text-[10px] text-[#6E5A56] mt-0.5">{payload.tagline}</div>
        )}
        {payload.address && (
          <div className="font-sans text-[10px] text-[#2B1D1B] mt-1.5 leading-snug">
            {payload.address}
          </div>
        )}
        {payload.phone && (
          <div className="text-[10.5px] font-semibold text-[#2B1D1B] mt-0.5">
            Contact: {payload.phone}
          </div>
        )}
      </div>

      {/* Bill / Return Slip Metadata */}
      <div className="py-2.5 space-y-0.5 border-b border-dashed border-[#2B1D1B]/40 text-[10.5px]">
        {payload.isReturnSlip && (
          <div className="text-center font-sans font-bold text-[11px] tracking-wider uppercase text-[#6B1E33] pb-1.5">
            Return Credit Slip (7-Day Policy)
          </div>
        )}
        <div className="flex justify-between gap-2">
          <span className="text-[#6E5A56]">{payload.isReturnSlip ? 'Return #' : 'Bill #'}</span>
          <span className="font-semibold">{payload.billNumber}</span>
        </div>
        {payload.isReturnSlip && payload.originalBillNumber && (
          <div className="flex justify-between gap-2">
            <span className="text-[#6E5A56]">Original Bill</span>
            <span className="font-semibold">{payload.originalBillNumber}</span>
          </div>
        )}
        <div className="flex justify-between gap-2">
          <span className="text-[#6E5A56]">Date</span>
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
          <span className="text-[#6E5A56]">Customer</span>
          <span className="truncate max-w-[165px] text-right font-medium">{payload.customerName}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span className="text-[#6E5A56]">{payload.isReturnSlip ? 'Processed By' : 'Cashier'}</span>
          <span>
            {payload.cashierName} · {String(payload.paymentMethod).replace('_', ' ').toUpperCase()}
          </span>
        </div>
        {payload.isReturnSlip && payload.returnReason && (
          <div className="flex justify-between gap-2">
            <span className="text-[#6E5A56]">Reason</span>
            <span className="text-right truncate max-w-[175px]">{payload.returnReason}</span>
          </div>
        )}
      </div>

      {/* Items */}
      <div className="py-2.5 border-b border-dashed border-[#2B1D1B]/40">
        <div className="flex justify-between text-[10px] font-semibold text-[#6E5A56] pb-1 border-b border-[#E9DFD9]">
          <span>{payload.isReturnSlip ? 'Returned Item' : 'Item'}</span>
          <span>{payload.isReturnSlip ? 'Refund' : 'Total'}</span>
        </div>
        <div className="divide-y divide-[#E9DFD9]/70">
          {payload.items.map((item, idx) => (
            <div key={`${item.sku}-${idx}`} className="py-1.5">
              <div className="font-sans font-medium text-[#2B1D1B] leading-snug">{item.name}</div>
              <div className="text-[9.5px] text-[#6E5A56] mt-0.5">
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
      <div className="py-2.5 space-y-1 border-b border-dashed border-[#2B1D1B]/40">
        {!payload.isReturnSlip && (
          <div className="flex justify-between">
            <span className="text-[#6E5A56]">Sub Total</span>
            <span>
              {cur} {payload.subTotal.toLocaleString()}
            </span>
          </div>
        )}
        {payload.discount > 0 && (
          <div className="flex justify-between">
            <span className="text-[#6E5A56]">Discount</span>
            <span>
              -{cur} {payload.discount.toLocaleString()}
            </span>
          </div>
        )}
        {payload.labour > 0 && (
          <div className="flex justify-between">
            <span className="text-[#6E5A56]">Labour / Delivery</span>
            <span>
              {cur} {payload.labour.toLocaleString()}
            </span>
          </div>
        )}
        {payload.tax > 0 && (
          <div className="flex justify-between">
            <span className="text-[#6E5A56]">Tax</span>
            <span>
              {cur} {payload.tax.toLocaleString()}
            </span>
          </div>
        )}
        <div className="flex justify-between pt-1.5 mt-1 border-t border-[#2B1D1B]/25 text-[13px] font-bold">
          <span>{payload.isReturnSlip ? 'Total Refund' : 'Grand Total'}</span>
          <span>
            {payload.isReturnSlip ? '-' : ''}
            {cur} {payload.grandTotal.toLocaleString()}
          </span>
        </div>
        {!payload.isReturnSlip && (
          <div className="flex justify-between text-[10.5px]">
            <span className="text-[#6E5A56]">Paid ({String(payload.paymentMethod).toUpperCase()})</span>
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
      <div className="pt-2.5 text-center font-sans text-[10px] text-[#6E5A56] leading-relaxed">
        <div>{payload.receiptFooter}</div>
        <div className="mt-1 font-mono text-[9.5px] text-[#2B1D1B]/70">{payload.storeName} POS</div>
      </div>
    </div>
  );
}
