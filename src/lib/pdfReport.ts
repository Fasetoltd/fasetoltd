import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { VELVORA_LOGO_PATH } from '../types/pos.ts';
import type { AnalyticsReport, ReceiptPayload, SalaryRecord, StoreSettings } from '../types/pos.ts';

export interface GeneratedPdfResult {
  blob: Blob;
  fileName: string;
}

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

async function createSalesReportPdfDoc(
  report: AnalyticsReport,
  settings: StoreSettings
): Promise<{ doc: jsPDF; fileName: string }> {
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
  return { doc, fileName };
}

export async function buildSalesReportPdfBlob(
  report: AnalyticsReport,
  settings: StoreSettings
): Promise<GeneratedPdfResult> {
  const { doc, fileName } = await createSalesReportPdfDoc(report, settings);
  return { blob: doc.output('blob'), fileName };
}

export async function generateSalesReportPdf(
  report: AnalyticsReport,
  settings: StoreSettings
): Promise<void> {
  const { doc, fileName } = await createSalesReportPdfDoc(report, settings);
  doc.save(fileName);
}

async function createSalarySlipPdfDoc(
  record: SalaryRecord,
  settings: StoreSettings
): Promise<{ doc: jsPDF; fileName: string }> {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 14;
  const contentWidth = pageWidth - margin * 2;
  const currency = settings.currencySymbol || 'Rs.';

  // Top burgundy & champagne gold brand header bar
  doc.setFillColor(107, 30, 51); // #6B1E33
  doc.rect(0, 0, pageWidth, 4.5, 'F');
  doc.setFillColor(201, 169, 110); // #C9A96E
  doc.rect(0, 4.5, pageWidth, 0.9, 'F');

  // Official VelVora Site Logo
  const logoPng = await loadLogoAsPngDataUrl();
  let textStartX = margin;
  if (logoPng) {
    doc.addImage(logoPng, 'PNG', margin, 11.5, 18, 18);
    textStartX = margin + 22;
  }

  // Store Brand & Address on Left
  doc.setFont('times', 'bold');
  doc.setFontSize(22);
  doc.setTextColor(43, 29, 27); // #2B1D1B
  doc.text(settings.storeName || 'VelVora', textStartX, 18.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.8);
  doc.setTextColor(110, 90, 86); // #6E5A56
  if (settings.tagline) {
    doc.text(settings.tagline, textStartX, 23.2);
  }
  doc.setTextColor(43, 29, 27);
  doc.text(
    settings.address || 'Shop# 04 Rasheed Market, Quaid-e-Azam Road, Mailsi',
    textStartX,
    27.8
  );
  doc.text(`Contact: ${settings.phone || '+92 326 966 9432'}`, textStartX, 32.2);

  // Right-side Salary Slip Title & Metadata
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.setTextColor(107, 30, 51);
  doc.text('SALARY SLIP', pageWidth - margin, 17.5, { align: 'right' });

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(43, 29, 27);
  doc.text(`Slip #: ${record.slipNumber}`, pageWidth - margin, 22.8, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.6);
  doc.setTextColor(110, 90, 86);
  doc.text(`Pay Period: ${record.payPeriodLabel}`, pageWidth - margin, 27.3, { align: 'right' });
  const releaseDateObj = new Date(record.releasedAt);
  const formattedReleaseDate = Number.isNaN(releaseDateObj.getTime())
    ? record.releasedAt
    : releaseDateObj.toLocaleDateString([], {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      });
  doc.text(`Released On: ${formattedReleaseDate}`, pageWidth - margin, 31.8, { align: 'right' });

  // Divider line
  doc.setDrawColor(233, 223, 217);
  doc.setLineWidth(0.45);
  doc.line(margin, 37, pageWidth - margin, 37);

  // Employee & Disbursement Details Card
  const cardY = 42;
  const cardH = 31;
  doc.setFillColor(250, 247, 244); // #FAF7F4
  doc.setDrawColor(233, 223, 217); // #E9DFD9
  doc.setLineWidth(0.35);
  doc.roundedRect(margin, cardY, contentWidth, cardH, 2.5, 2.5, 'FD');

  const leftColX = margin + 4.5;
  const leftValX = margin + 35;
  const rightColX = margin + contentWidth / 2 + 4;
  const rightValX = margin + contentWidth / 2 + 37;

  doc.setFontSize(8.6);
  const drawDetailRow = (
    y: number,
    lLabel: string,
    lVal: string,
    rLabel: string,
    rVal: string,
    rHighlight?: [number, number, number]
  ) => {
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(110, 90, 86);
    doc.text(lLabel, leftColX, y);
    doc.text(rLabel, rightColX, y);

    doc.setFont('helvetica', 'bold');
    doc.setTextColor(43, 29, 27);
    doc.text(lVal, leftValX, y);

    if (rHighlight) {
      doc.setTextColor(rHighlight[0], rHighlight[1], rHighlight[2]);
    } else {
      doc.setTextColor(43, 29, 27);
    }
    doc.text(rVal, rightValX, y);
  };

  drawDetailRow(
    cardY + 8,
    'Employee Name:',
    record.employeeName,
    'Pay Date Range:',
    `${record.periodFrom} to ${record.periodTo}`
  );
  drawDetailRow(
    cardY + 15.5,
    'Username / ID:',
    `@${record.employeeUsername}`,
    'Payment Method:',
    record.paymentMethod === 'bank' ? 'Bank Transfer' : 'Cash Counter'
  );
  drawDetailRow(
    cardY + 23,
    'Designation:',
    record.employeeRoleLabel || 'Salesperson',
    'Employment Status:',
    record.employeeStatus === 'resigned' ? 'Resigned (Archived)' : 'Active Staff',
    record.employeeStatus === 'resigned' ? [185, 28, 28] : [46, 125, 91]
  );

  // Sales & Commission Performance Table
  let currentY = cardY + cardH + 9;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.2);
  doc.setTextColor(43, 29, 27);
  doc.text('Sales & Commission Performance', margin, currentY);

  autoTable(doc, {
    startY: currentY + 3,
    margin: { left: margin, right: margin },
    theme: 'grid',
    headStyles: {
      fillColor: [43, 29, 27],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 8.2,
    },
    styles: {
      fontSize: 8.4,
      textColor: [43, 29, 27],
      cellPadding: 2.8,
      lineColor: [233, 223, 217],
      lineWidth: 0.25,
    },
    head: [['Completed Bills', 'Gross Sales', 'Returns Deducted', 'Net Eligible Sales', 'Commission %', 'Commission Earned']],
    body: [
      [
        String(record.billsCount),
        formatMoney(currency, record.grossSales),
        record.returnsAmount > 0 ? `-${formatMoney(currency, record.returnsAmount)}` : formatMoney(currency, 0),
        formatMoney(currency, record.netSales),
        `${record.commissionRate}%`,
        formatMoney(currency, record.commissionEarned),
      ],
    ],
    columnStyles: {
      0: { halign: 'center' },
      1: { halign: 'right' },
      2: { halign: 'right' },
      3: { halign: 'right', fontStyle: 'bold' },
      4: { halign: 'center', fontStyle: 'bold' },
      5: { halign: 'right', fontStyle: 'bold', textColor: [46, 125, 91] },
    },
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  currentY = ((doc as any).lastAutoTable?.finalY ?? currentY + 24) + 10;

  // Earnings & Deductions Breakdown Table
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.2);
  doc.setTextColor(43, 29, 27);
  doc.text('Salary & Commission Breakdown', margin, currentY);

  const statementRows: Array<[string, string, string]> = [
    [
      'Base Salary',
      `Fixed monthly salary for ${record.payPeriodLabel}`,
      formatMoney(currency, record.baseSalary),
    ],
    [
      'Sales Commission',
      `${record.commissionRate}% commission on net sales of ${formatMoney(currency, record.netSales)}`,
      formatMoney(currency, record.commissionEarned),
    ],
  ];

  if (record.bonus > 0) {
    statementRows.push([
      'Bonus / Allowance',
      'Additional incentive or allowance',
      formatMoney(currency, record.bonus),
    ]);
  }

  if (record.deductions > 0) {
    statementRows.push([
      'Deductions / Advance',
      'Salary advance or adjustment deducted',
      `-${formatMoney(currency, record.deductions)}`,
    ]);
  }

  const netRowIndex = statementRows.length;
  statementRows.push([
    'NET SALARY PAID',
    `Total disbursed via ${record.paymentMethod === 'bank' ? 'Bank Transfer' : 'Cash'}`,
    formatMoney(currency, record.netPayable),
  ]);

  autoTable(doc, {
    startY: currentY + 3,
    margin: { left: margin, right: margin },
    theme: 'grid',
    headStyles: {
      fillColor: [107, 30, 51],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 8.6,
    },
    styles: {
      fontSize: 8.8,
      textColor: [43, 29, 27],
      cellPadding: 3.4,
      lineColor: [233, 223, 217],
      lineWidth: 0.25,
    },
    alternateRowStyles: {
      fillColor: [250, 247, 244],
    },
    head: [['Component', 'Description', 'Amount']],
    body: statementRows,
    columnStyles: {
      0: { cellWidth: 46, fontStyle: 'bold' },
      1: { cellWidth: 'auto' },
      2: { cellWidth: 42, halign: 'right', fontStyle: 'bold' },
    },
    didParseCell: (hookData) => {
      if (hookData.section === 'body') {
        if (hookData.row.index === netRowIndex) {
          hookData.cell.styles.fillColor = [248, 239, 241];
          hookData.cell.styles.textColor = [107, 30, 51];
          hookData.cell.styles.fontStyle = 'bold';
          hookData.cell.styles.fontSize = 9.8;
        } else if (
          record.deductions > 0 &&
          hookData.row.index === netRowIndex - 1 &&
          hookData.column.index === 2
        ) {
          hookData.cell.styles.textColor = [185, 28, 28];
        }
      }
    },
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  currentY = ((doc as any).lastAutoTable?.finalY ?? currentY + 48) + 8;

  // Released By & Optional Remarks Box
  if (record.notes.trim()) {
    doc.setFillColor(250, 247, 244);
    doc.setDrawColor(233, 223, 217);
    doc.roundedRect(margin, currentY, contentWidth, 16, 2, 2, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.2);
    doc.setTextColor(107, 30, 51);
    doc.text('REMARKS / NOTES', margin + 4, currentY + 5.5);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.4);
    doc.setTextColor(43, 29, 27);
    const wrapped = doc.splitTextToSize(record.notes.trim(), contentWidth - 8);
    doc.text(wrapped.slice(0, 2), margin + 4, currentY + 10.8);
    currentY += 22;
  }

  // Issued By Meta Line
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.4);
  doc.setTextColor(110, 90, 86);
  doc.text(
    `Authorized & Released By: ${record.releasedByName || 'Store Admin'}  ·  Disbursement Date: ${formattedReleaseDate}`,
    margin,
    currentY + 2
  );

  // Signature Lines near bottom
  const sigY = Math.max(currentY + 28, pageHeight - 44);
  doc.setDrawColor(160, 145, 140);
  doc.setLineWidth(0.35);
  doc.line(margin, sigY, margin + 66, sigY);
  doc.line(pageWidth - margin - 66, sigY, pageWidth - margin, sigY);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(43, 29, 27);
  doc.text('Authorized Signature', margin, sigY + 5);
  doc.text('Employee Signature', pageWidth - margin - 66, sigY + 5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.8);
  doc.setTextColor(110, 90, 86);
  doc.text(settings.storeName || 'VelVora', margin, sigY + 9.2);
  doc.text(record.employeeName, pageWidth - margin - 66, sigY + 9.2);

  // Footer
  doc.setDrawColor(233, 223, 217);
  doc.line(margin, pageHeight - 15, pageWidth - margin, pageHeight - 15);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.8);
  doc.setTextColor(110, 90, 86);
  doc.text(
    `${settings.storeName} · ${settings.address} · Contact: ${settings.phone}`,
    margin,
    pageHeight - 9.5
  );
  doc.text(`Slip ${record.slipNumber}`, pageWidth - margin, pageHeight - 9.5, { align: 'right' });

  const empSlug = record.employeeName
    .replace(/[^a-z0-9]+/gi, '-')
    .replace(/^-|-$/g, '');
  const periodSlug = record.payPeriodLabel
    .replace(/[^a-z0-9]+/gi, '-')
    .replace(/^-|-$/g, '');
  const fileName = `VelVora-Salary-Slip-${empSlug || record.employeeUsername}-${periodSlug || record.slipNumber}.pdf`;
  return { doc, fileName };
}

export async function buildSalarySlipPdfBlob(
  record: SalaryRecord,
  settings: StoreSettings
): Promise<GeneratedPdfResult> {
  const { doc, fileName } = await createSalarySlipPdfDoc(record, settings);
  return { blob: doc.output('blob'), fileName };
}

export async function generateSalarySlipPdf(
  record: SalaryRecord,
  settings: StoreSettings
): Promise<void> {
  const { doc, fileName } = await createSalarySlipPdfDoc(record, settings);
  doc.save(fileName);
}

export async function buildReceiptPdfBlob(
  payload: ReceiptPayload
): Promise<GeneratedPdfResult> {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a5' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 11;
  const currency = payload.currencySymbol || 'Rs.';

  // Top burgundy & champagne accent bar
  doc.setFillColor(107, 30, 51);
  doc.rect(0, 0, pageWidth, 3.8, 'F');
  doc.setFillColor(201, 169, 110);
  doc.rect(0, 3.8, pageWidth, 0.8, 'F');

  // Official VelVora Logo
  const logoPng = await loadLogoAsPngDataUrl();
  let textStartX = margin;
  if (logoPng) {
    doc.addImage(logoPng, 'PNG', margin, 9, 14, 14);
    textStartX = margin + 17.5;
  }

  doc.setFont('times', 'bold');
  doc.setFontSize(18);
  doc.setTextColor(43, 29, 27);
  doc.text(payload.storeName || 'VelVora', textStartX, 14.8);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.8);
  doc.setTextColor(110, 90, 86);
  if (payload.tagline) {
    doc.text(payload.tagline, textStartX, 18.8);
  }
  doc.setTextColor(43, 29, 27);
  doc.text(payload.address || '', textStartX, 22.6);
  doc.text(`Contact: ${payload.phone || ''}`, textStartX, 26.2);

  // Right-side title & Bill #
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(107, 30, 51);
  const titleText = payload.isReturnSlip
    ? 'RETURN SLIP'
    : payload.isDuplicate
      ? 'DUPLICATE RECEIPT'
      : 'SALES RECEIPT';
  doc.text(titleText, pageWidth - margin, 14, { align: 'right' });

  doc.setFontSize(8.5);
  doc.setTextColor(43, 29, 27);
  doc.text(payload.billNumber, pageWidth - margin, 18.8, { align: 'right' });

  const dt = new Date(payload.createdAt);
  const formattedDate = Number.isNaN(dt.getTime())
    ? payload.createdAt
    : dt.toLocaleString([], {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.6);
  doc.setTextColor(110, 90, 86);
  doc.text(formattedDate, pageWidth - margin, 22.8, { align: 'right' });
  doc.text(`Pay: ${String(payload.paymentMethod).toUpperCase()}`, pageWidth - margin, 26.4, {
    align: 'right',
  });

  // Divider
  doc.setDrawColor(233, 223, 217);
  doc.setLineWidth(0.35);
  doc.line(margin, 29.8, pageWidth - margin, 29.8);

  // Customer & Cashier Info Strip
  doc.setFillColor(250, 247, 244);
  doc.roundedRect(margin, 32.5, pageWidth - margin * 2, 13.5, 2, 2, 'FD');
  doc.setFontSize(8);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(110, 90, 86);
  doc.text('Customer:', margin + 3.5, 38);
  doc.text('Cashier:', margin + 3.5, 43);

  doc.setFont('helvetica', 'bold');
  doc.setTextColor(43, 29, 27);
  doc.text(payload.customerName || 'Walking Customer', margin + 21, 38);
  doc.text(payload.cashierName || 'Staff', margin + 21, 43);

  if (payload.originalBillNumber) {
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(110, 90, 86);
    doc.text(`Orig Bill: ${payload.originalBillNumber}`, pageWidth - margin - 3.5, 38, {
      align: 'right',
    });
  }

  // Items Table
  autoTable(doc, {
    startY: 49.5,
    margin: { left: margin, right: margin },
    theme: 'grid',
    headStyles: {
      fillColor: [107, 30, 51],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 7.6,
    },
    styles: {
      fontSize: 7.5,
      textColor: [43, 29, 27],
      cellPadding: 2.2,
      lineColor: [233, 223, 217],
      lineWidth: 0.2,
    },
    alternateRowStyles: {
      fillColor: [250, 247, 244],
    },
    head: [['Item', 'Size / Color', 'Qty', 'Rate', 'Total']],
    body: payload.items.map((it) => [
      `${it.name}\n${it.sku}`,
      `${it.size || '-'} / ${it.color || '-'}`,
      String(it.qty),
      formatMoney(currency, it.unitPrice),
      formatMoney(currency, it.lineTotal),
    ]),
    columnStyles: {
      2: { halign: 'center', cellWidth: 11 },
      3: { halign: 'right', cellWidth: 23 },
      4: { halign: 'right', cellWidth: 25, fontStyle: 'bold' },
    },
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let curY = ((doc as any).lastAutoTable?.finalY ?? 100) + 5;

  // Totals Summary Table
  const totalsBody: Array<[string, string]> = [
    ['Sub Total', formatMoney(currency, payload.subTotal)],
  ];
  if (payload.discount > 0) {
    totalsBody.push(['Discount', `-${formatMoney(currency, payload.discount)}`]);
  }
  if (payload.labour > 0) {
    totalsBody.push(['Labour / Alterations', formatMoney(currency, payload.labour)]);
  }
  if (payload.tax > 0) {
    totalsBody.push(['Tax', formatMoney(currency, payload.tax)]);
  }
  const grandIdx = totalsBody.length;
  totalsBody.push([
    payload.isReturnSlip ? 'TOTAL REFUND' : 'GRAND TOTAL',
    formatMoney(currency, payload.grandTotal),
  ]);
  if (!payload.isReturnSlip) {
    totalsBody.push(['Paid Amount', formatMoney(currency, payload.paidAmount)]);
    if (payload.creditAmount > 0) {
      totalsBody.push(['Credit Balance Due', formatMoney(currency, payload.creditAmount)]);
    }
  }

  autoTable(doc, {
    startY: curY,
    margin: { left: pageWidth - margin - 66, right: margin },
    theme: 'plain',
    styles: {
      fontSize: 8,
      textColor: [43, 29, 27],
      cellPadding: 1.6,
    },
    body: totalsBody,
    columnStyles: {
      0: { halign: 'left', textColor: [110, 90, 86] },
      1: { halign: 'right', fontStyle: 'bold' },
    },
    didParseCell: (hookData) => {
      if (hookData.section === 'body' && hookData.row.index === grandIdx) {
        hookData.cell.styles.fillColor = [248, 239, 241];
        hookData.cell.styles.textColor = [107, 30, 51];
        hookData.cell.styles.fontStyle = 'bold';
        hookData.cell.styles.fontSize = 9;
      }
    },
  });

  // Footer message
  const footerY = pageHeight - 13;
  doc.setDrawColor(233, 223, 217);
  doc.line(margin, footerY - 3.5, pageWidth - margin, footerY - 3.5);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.2);
  doc.setTextColor(110, 90, 86);
  const footerWrapped = doc.splitTextToSize(
    payload.receiptFooter || `Thank you for shopping at ${payload.storeName || 'VelVora'}.`,
    pageWidth - margin * 2
  );
  doc.text(footerWrapped.slice(0, 2), pageWidth / 2, footerY, { align: 'center' });

  const safeBill = payload.billNumber.replace(/[^a-z0-9-]+/gi, '-');
  const fileName = `VelVora-${payload.isReturnSlip ? 'Return' : 'Receipt'}-${safeBill}.pdf`;
  return { blob: doc.output('blob'), fileName };
}
