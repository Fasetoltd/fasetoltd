import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { VELVORA_LOGO_PATH } from '../types/pos.ts';
import type { AnalyticsReport, StoreSettings } from '../types/pos.ts';

async function loadLogoAsPngDataUrl(): Promise<string | null> {
  try {
    const res = await fetch(VELVORA_LOGO_PATH);
    if (!res.ok) return null;
    const svgText = await res.text();
    const svgBlob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);

    return await new Promise<string | null>((resolve) => {
      const img = new Image();
      img.onload = () => {
        const size = 256;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(url);
          resolve(null);
          return;
        }
        ctx.clearRect(0, 0, size, size);
        ctx.drawImage(img, 0, 0, size, size);
        const pngDataUrl = canvas.toDataURL('image/png');
        URL.revokeObjectURL(url);
        resolve(pngDataUrl);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(null);
      };
      img.src = url;
    });
  } catch {
    return null;
  }
}

function formatMoney(currency: string, val: number): string {
  return `${currency} ${val.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

export async function generateSalesReportPdf(
  report: AnalyticsReport,
  settings: StoreSettings
): Promise<void> {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 14;
  const currency = settings.currencySymbol || 'Rs.';

  // Top champagne & burgundy header accent bar
  doc.setFillColor(107, 30, 51); // #6B1E33
  doc.rect(0, 0, pageWidth, 4, 'F');
  doc.setFillColor(201, 169, 110); // #C9A96E
  doc.rect(0, 4, pageWidth, 0.8, 'F');

  // Official VelVora Logo
  const logoPng = await loadLogoAsPngDataUrl();
  let textStartX = margin;
  if (logoPng) {
    doc.addImage(logoPng, 'PNG', margin, 11, 17, 17);
    textStartX = margin + 21;
  }

  // Brand Title & Mailsi Store Contact Info
  doc.setFont('times', 'bold');
  doc.setFontSize(22);
  doc.setTextColor(43, 29, 27); // #2B1D1B
  doc.text(settings.storeName || 'VelVora', textStartX, 18);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(110, 90, 86); // #6E5A56
  if (settings.tagline) {
    doc.text(settings.tagline, textStartX, 22.8);
  }
  doc.setTextColor(43, 29, 27);
  doc.text(settings.address || 'Shop# 04 Rasheed Market, Quaid-e-Azam Road, Mailsi', textStartX, 27.4);
  doc.text(`Contact: ${settings.phone || '+92 326 966 9432'}`, textStartX, 31.8);

  // Right-side Report Metadata
  const periodLabel =
    report.from === report.to ? `Date: ${report.from}` : `Period: ${report.from} to ${report.to}`;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(107, 30, 51);
  doc.text('SALES REPORT', pageWidth - margin, 17, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(43, 29, 27);
  doc.text(periodLabel, pageWidth - margin, 22.4, { align: 'right' });
  doc.setTextColor(110, 90, 86);
  doc.text(`Staff: ${report.salespersonName || 'All Staff'}`, pageWidth - margin, 26.8, { align: 'right' });
  doc.text(
    `Bills: ${report.summary.billsCount} · Generated: ${new Date().toLocaleDateString()}`,
    pageWidth - margin,
    31.2,
    { align: 'right' }
  );

  // Divider line
  doc.setDrawColor(233, 223, 217);
  doc.setLineWidth(0.4);
  doc.line(margin, 36, pageWidth - margin, 36);

  // Executive Summary Table
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(43, 29, 27);
  doc.text('Financial Summary', margin, 43);

  autoTable(doc, {
    startY: 46,
    margin: { left: margin, right: margin },
    theme: 'grid',
    headStyles: {
      fillColor: [107, 30, 51],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 8.5,
    },
    styles: {
      fontSize: 8.5,
      textColor: [43, 29, 27],
      cellPadding: 2.8,
      lineColor: [233, 223, 217],
      lineWidth: 0.25,
    },
    alternateRowStyles: {
      fillColor: [250, 247, 244],
    },
    head: [['Metric', 'Amount / Count', 'Payment & Tier Split', 'Amount']],
    body: [
      ['Total Completed Bills', String(report.summary.billsCount), 'Cash Sale', formatMoney(currency, report.summary.cashSale)],
      ['Total Units Sold', String(report.summary.totalItemsSold), 'Bank Sale', formatMoney(currency, report.summary.bankSale)],
      ['Gross Sale (Sub Total)', formatMoney(currency, report.summary.grossSale), 'Credit Sale (Receivable)', formatMoney(currency, report.summary.creditSale)],
      ['Total Discounts', formatMoney(currency, report.summary.totalDiscount), 'Retail Tier Sales', formatMoney(currency, report.summary.retailSale)],
      ['Returns / Refunds (' + report.summary.returnsCount + ')', '-' + formatMoney(currency, report.summary.totalReturns), 'Wholesale Tier Sales', formatMoney(currency, report.summary.wholesaleSale)],
      ['NET SALE (AFTER RETURNS)', formatMoney(currency, report.summary.netSaleAfterReturns), 'Billed Total (Pre-Return)', formatMoney(currency, report.summary.totalSale)],
    ],
    didParseCell: (hookData) => {
      if (hookData.section === 'body' && hookData.row.index === 5 && hookData.column.index <= 1) {
        hookData.cell.styles.fontStyle = 'bold';
        hookData.cell.styles.fillColor = [248, 239, 241];
        hookData.cell.styles.textColor = [107, 30, 51];
      }
    },
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let currentY = ((doc as any).lastAutoTable?.finalY ?? 95) + 8;

  // Profit & Loss by Sale Tier (Cost-Based)
  if (report.profitLoss) {
    const formatSignedMoney = (val: number) => {
      const sign = val < 0 ? '-' : val > 0 ? '+' : '';
      return `${sign}${formatMoney(currency, Math.abs(val))}`;
    };

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(43, 29, 27);
    doc.text('Profit & Loss Statement (Cost-Based: Retail vs. Wholesale)', margin, currentY);

    autoTable(doc, {
      startY: currentY + 3,
      margin: { left: margin, right: margin },
      theme: 'grid',
      headStyles: {
        fillColor: [107, 30, 51],
        textColor: [255, 255, 255],
        fontStyle: 'bold',
        fontSize: 8.2,
      },
      styles: {
        fontSize: 8.2,
        textColor: [43, 29, 27],
        cellPadding: 2.6,
        lineColor: [233, 223, 217],
        lineWidth: 0.25,
      },
      alternateRowStyles: {
        fillColor: [250, 247, 244],
      },
      head: [['Sale Tier', 'Net Units', 'Net Sale', 'Cost Value', 'Profit / Loss', 'Margin %']],
      body: [
        [
          'Retail Sale',
          String(report.profitLoss.retail.unitsSold),
          formatMoney(currency, report.profitLoss.retail.netRevenue),
          formatMoney(currency, report.profitLoss.retail.costValue),
          formatSignedMoney(report.profitLoss.retail.profitOrLoss),
          `${report.profitLoss.retail.marginPercent.toFixed(1)}%`,
        ],
        [
          'Wholesale Sale',
          String(report.profitLoss.wholesale.unitsSold),
          formatMoney(currency, report.profitLoss.wholesale.netRevenue),
          formatMoney(currency, report.profitLoss.wholesale.costValue),
          formatSignedMoney(report.profitLoss.wholesale.profitOrLoss),
          `${report.profitLoss.wholesale.marginPercent.toFixed(1)}%`,
        ],
        [
          'COMBINED TOTAL',
          String(report.profitLoss.total.unitsSold),
          formatMoney(currency, report.profitLoss.total.netRevenue),
          formatMoney(currency, report.profitLoss.total.costValue),
          formatSignedMoney(report.profitLoss.total.profitOrLoss),
          `${report.profitLoss.total.marginPercent.toFixed(1)}%`,
        ],
      ],
      columnStyles: {
        1: { halign: 'right' },
        2: { halign: 'right' },
        3: { halign: 'right' },
        4: { halign: 'right', fontStyle: 'bold' },
        5: { halign: 'right' },
      },
      didParseCell: (hookData) => {
        if (hookData.section === 'body') {
          if (hookData.row.index === 2) {
            hookData.cell.styles.fontStyle = 'bold';
            hookData.cell.styles.fillColor = [248, 239, 241];
          }
          if (hookData.column.index === 4) {
            const bucket =
              hookData.row.index === 0
                ? report.profitLoss.retail
                : hookData.row.index === 1
                  ? report.profitLoss.wholesale
                  : report.profitLoss.total;
            if (bucket.profitOrLoss < 0) {
              hookData.cell.styles.textColor = [185, 28, 28];
            } else if (bucket.profitOrLoss > 0) {
              hookData.cell.styles.textColor = [46, 125, 91];
            }
          }
        }
      },
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    currentY = ((doc as any).lastAutoTable?.finalY ?? currentY + 28) + 8;
  }

  // Itemized Bills Ledger
  if (currentY > 240) {
    doc.addPage();
    currentY = 18;
  }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(43, 29, 27);
  doc.text('Bills Ledger', margin, currentY);

  if (report.bills.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(110, 90, 86);
    doc.text('No completed bills recorded during this date range.', margin, currentY + 6);
    currentY += 14;
  } else {
    autoTable(doc, {
      startY: currentY + 3,
      margin: { left: margin, right: margin },
      theme: 'striped',
      headStyles: {
        fillColor: [43, 29, 27],
        textColor: [255, 255, 255],
        fontStyle: 'bold',
        fontSize: 8,
      },
      styles: {
        fontSize: 7.8,
        textColor: [43, 29, 27],
        cellPadding: 2.3,
        lineColor: [233, 223, 217],
        lineWidth: 0.2,
      },
      alternateRowStyles: {
        fillColor: [250, 247, 244],
      },
      head: [['Bill #', 'Date / Time', 'Customer', 'Cashier', 'Pay', 'Paid', 'Credit', 'Total']],
      body: report.bills.map((b) => [
        b.billNumber,
        new Date(b.createdAt).toLocaleString([], {
          year: 'numeric',
          month: 'short',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
        }),
        b.customerName,
        b.createdByName,
        b.paymentMethod.toUpperCase(),
        formatMoney(currency, b.paidAmount),
        b.creditAmount > 0 ? formatMoney(currency, b.creditAmount) : '-',
        formatMoney(currency, b.grandTotal),
      ]),
      columnStyles: {
        5: { halign: 'right' },
        6: { halign: 'right' },
        7: { halign: 'right', fontStyle: 'bold' },
      },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    currentY = ((doc as any).lastAutoTable?.finalY ?? currentY + 20) + 8;
  }

  // Top Selling Products
  if (report.topProducts.length > 0) {
    if (currentY > 235) {
      doc.addPage();
      currentY = 18;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(43, 29, 27);
    doc.text('Top Selling Products', margin, currentY);

    autoTable(doc, {
      startY: currentY + 3,
      margin: { left: margin, right: margin },
      theme: 'striped',
      headStyles: {
        fillColor: [107, 30, 51],
        textColor: [255, 255, 255],
        fontStyle: 'bold',
        fontSize: 8,
      },
      styles: {
        fontSize: 8,
        textColor: [43, 29, 27],
        cellPadding: 2.3,
      },
      alternateRowStyles: {
        fillColor: [250, 247, 244],
      },
      head: [['Product', 'SKU', 'Size / Color', 'Qty Sold', 'Revenue']],
      body: report.topProducts.map((p) => [
        p.productName,
        p.sku,
        `${p.size} / ${p.color}`,
        String(p.qtySold),
        formatMoney(currency, p.revenue),
      ]),
      columnStyles: {
        3: { halign: 'right' },
        4: { halign: 'right', fontStyle: 'bold' },
      },
    });
  }

  // Page footer with store contact & page numbers on every page
  const totalPages = doc.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    const pageH = doc.internal.pageSize.getHeight();
    doc.setDrawColor(233, 223, 217);
    doc.line(margin, pageH - 13, pageWidth - margin, pageH - 13);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(110, 90, 86);
    doc.text(
      `${settings.storeName} · ${settings.address} · Contact: ${settings.phone}`,
      margin,
      pageH - 8
    );
    doc.text(`Page ${i} of ${totalPages}`, pageWidth - margin, pageH - 8, { align: 'right' });
  }

  const staffSlug = report.salespersonName
    ? `-${report.salespersonName.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '')}`
    : '';
  const fileName =
    report.from === report.to
      ? `VelVora-Sales-Report${staffSlug}-${report.from}.pdf`
      : `VelVora-Sales-Report${staffSlug}-${report.from}-to-${report.to}.pdf`;
  doc.save(fileName);
}
