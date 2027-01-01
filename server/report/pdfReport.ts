import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { RISK_DISCLAIMER, type MetadataGroup, type ScanRecordDTO } from '../../src/types.ts';

const PAGE_W = 595.28; // A4
const PAGE_H = 841.89;
const MARGIN = 44;
const CONTENT_W = PAGE_W - MARGIN * 2;

const COLOR_TEXT = rgb(0.06, 0.09, 0.16); // slate-900
const COLOR_MUTED = rgb(0.39, 0.45, 0.55); // slate-500
const COLOR_BORDER = rgb(0.89, 0.91, 0.94); // slate-200
const COLOR_BG = rgb(0.97, 0.98, 0.99); // slate-50
const COLOR_INDIGO = rgb(0.26, 0.22, 0.79); // indigo-700
const COLOR_HIGH = rgb(0.73, 0.11, 0.11); // red-700
const COLOR_MED = rgb(0.71, 0.33, 0.04); // amber-700
const COLOR_LOW = rgb(0.09, 0.4, 0.2); // green-800

function sanitizePdfText(input: string): string {
  // Standard PDF WinAnsi fonts only support Latin-1 printable characters cleanly
  return String(input ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '?')
    .trim();
}

function wrapText(text: string, font: PDFFont, fontSize: number, maxWidth: number): string[] {
  const safe = sanitizePdfText(text);
  if (!safe) return [''];
  const words = safe.split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      if (font.widthOfTextAtSize(word, fontSize) > maxWidth) {
        let chunk = '';
        for (const ch of word) {
          if (font.widthOfTextAtSize(chunk + ch, fontSize) > maxWidth) {
            lines.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        current = chunk;
      } else {
        current = word;
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export async function generatePrivacyReportPdf(scan: ScanRecordDTO): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.setTitle(`DataShadow Privacy Report — ${sanitizePdfText(scan.fileName)}`);
  doc.setProducer('DataShadow');
  doc.setCreator('DataShadow Local Privacy Analyzer');

  const fontRegular = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const fontMono = await doc.embedFont(StandardFonts.Courier);

  let page: PDFPage = doc.addPage([PAGE_W, PAGE_H]);
  let y = PAGE_H - MARGIN;

  const ensureSpace = (needed: number) => {
    if (y - needed < MARGIN + 24) {
      page = doc.addPage([PAGE_W, PAGE_H]);
      y = PAGE_H - MARGIN;
    }
  };

  // Header
  page.drawText('DataShadow', {
    x: MARGIN,
    y: y - 4,
    size: 18,
    font: fontBold,
    color: COLOR_INDIGO,
  });
  page.drawText('Privacy Metadata Report', {
    x: PAGE_W - MARGIN - fontRegular.widthOfTextAtSize('Privacy Metadata Report', 10),
    y: y,
    size: 10,
    font: fontRegular,
    color: COLOR_MUTED,
  });
  y -= 18;
  page.drawLine({
    start: { x: MARGIN, y },
    end: { x: PAGE_W - MARGIN, y },
    thickness: 1,
    color: COLOR_BORDER,
  });
  y -= 24;

  // File Summary Box
  page.drawRectangle({
    x: MARGIN,
    y: y - 82,
    width: CONTENT_W,
    height: 82,
    color: COLOR_BG,
    borderColor: COLOR_BORDER,
    borderWidth: 0.75,
  });

  const fileLabel = sanitizePdfText(scan.fileName);
  const titleLines = wrapText(fileLabel, fontBold, 12, CONTENT_W - 24);
  page.drawText(titleLines[0] ?? fileLabel, {
    x: MARGIN + 12,
    y: y - 22,
    size: 12,
    font: fontBold,
    color: COLOR_TEXT,
  });

  const infoLine1 = `Type: ${scan.fileType}   |   Size: ${formatBytes(scan.fileSize)}   |   Fields found: ${scan.metadataCount}`;
  page.drawText(sanitizePdfText(infoLine1), {
    x: MARGIN + 12,
    y: y - 41,
    size: 9.5,
    font: fontRegular,
    color: COLOR_MUTED,
  });

  const scanDateStr = new Date(scan.createdAt).toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
  page.drawText(sanitizePdfText(`Scanned: ${scanDateStr}   |   Status: ${scan.scanStatus}`), {
    x: MARGIN + 12,
    y: y - 56,
    size: 9,
    font: fontRegular,
    color: COLOR_MUTED,
  });

  page.drawText(sanitizePdfText(`SHA-256: ${scan.sha256}`), {
    x: MARGIN + 12,
    y: y - 71,
    size: 7.5,
    font: fontMono,
    color: COLOR_MUTED,
  });

  y -= 104;

  // Risk Assessment
  const riskColor =
    scan.riskLevel === 'High'
      ? COLOR_HIGH
      : scan.riskLevel === 'Medium'
        ? COLOR_MED
        : COLOR_LOW;

  page.drawText('Privacy Risk Assessment', {
    x: MARGIN,
    y,
    size: 12,
    font: fontBold,
    color: COLOR_TEXT,
  });
  y -= 18;

  page.drawText(`Risk Level: ${scan.riskLevel}`, {
    x: MARGIN,
    y,
    size: 11,
    font: fontBold,
    color: riskColor,
  });
  y -= 16;

  for (const line of wrapText(scan.riskSummary, fontRegular, 9.5, CONTENT_W)) {
    page.drawText(line, { x: MARGIN, y, size: 9.5, font: fontRegular, color: COLOR_TEXT });
    y -= 13;
  }

  for (const reason of scan.riskReasons) {
    const rLines = wrapText(`- ${reason}`, fontRegular, 9, CONTENT_W - 10);
    for (const rl of rLines) {
      ensureSpace(16);
      page.drawText(rl, { x: MARGIN + 8, y, size: 9, font: fontRegular, color: COLOR_MUTED });
      y -= 12.5;
    }
  }

  y -= 6;
  for (const dLine of wrapText(`Note: ${RISK_DISCLAIMER}`, fontRegular, 8, CONTENT_W)) {
    ensureSpace(14);
    page.drawText(dLine, { x: MARGIN, y, size: 8, font: fontRegular, color: COLOR_MUTED });
    y -= 11;
  }
  y -= 14;

  // Discovered Metadata Groups
  const groups: MetadataGroup[] = [
    'Personal Information',
    'Document Information',
    'Technical Information',
  ];

  for (const group of groups) {
    const items = scan.metadata.filter((m) => m.group === group);
    if (items.length === 0) continue;

    ensureSpace(46);
    page.drawText(`${group} (${items.length})`, {
      x: MARGIN,
      y,
      size: 11.5,
      font: fontBold,
      color: COLOR_TEXT,
    });
    y -= 8;
    page.drawLine({
      start: { x: MARGIN, y },
      end: { x: PAGE_W - MARGIN, y },
      thickness: 0.75,
      color: COLOR_BORDER,
    });
    y -= 14;

    for (const item of items) {
      const valueLines = wrapText(item.value, fontMono, 8.5, CONTENT_W - 140);
      const explainLines = wrapText(item.explanation, fontRegular, 8, CONTENT_W - 140);
      const relLines = wrapText(`Privacy relevance: ${item.privacyRelevance}`, fontRegular, 7.8, CONTENT_W - 140);
      const rowHeight = Math.max(
        26,
        valueLines.length * 11 + explainLines.length * 10 + relLines.length * 10 + 12
      );

      ensureSpace(rowHeight + 6);

      page.drawText(sanitizePdfText(item.label), {
        x: MARGIN,
        y: y - 2,
        size: 9,
        font: fontBold,
        color: COLOR_TEXT,
      });
      page.drawText(sanitizePdfText(item.source), {
        x: MARGIN,
        y: y - 13,
        size: 7.2,
        font: fontRegular,
        color: COLOR_MUTED,
      });

      let ry = y - 2;
      for (const vl of valueLines) {
        page.drawText(vl, { x: MARGIN + 140, y: ry, size: 8.5, font: fontMono, color: COLOR_TEXT });
        ry -= 11;
      }
      for (const el of explainLines) {
        page.drawText(el, { x: MARGIN + 140, y: ry, size: 8, font: fontRegular, color: COLOR_MUTED });
        ry -= 10;
      }
      for (const rl of relLines) {
        page.drawText(rl, { x: MARGIN + 140, y: ry, size: 7.8, font: fontRegular, color: COLOR_INDIGO });
        ry -= 10;
      }

      y -= rowHeight;
      page.drawLine({
        start: { x: MARGIN, y: y + 4 },
        end: { x: PAGE_W - MARGIN, y: y + 4 },
        thickness: 0.4,
        color: COLOR_BORDER,
      });
      y -= 4;
    }

    y -= 10;
  }

  // Metadata Removal Summary (if cleaning was performed)
  if (scan.cleaningHistory) {
    const ch = scan.cleaningHistory;
    ensureSpace(80);
    page.drawText('Metadata Removal Results', {
      x: MARGIN,
      y,
      size: 11.5,
      font: fontBold,
      color: COLOR_TEXT,
    });
    y -= 8;
    page.drawLine({
      start: { x: MARGIN, y },
      end: { x: PAGE_W - MARGIN, y },
      thickness: 0.75,
      color: COLOR_BORDER,
    });
    y -= 16;

    const cleanSummaryText = `Cleaned file: ${ch.cleanedFileName}   |   Removed: ${ch.removedCount}   |   Remaining: ${ch.remainingCount}   |   Risk: ${ch.originalRiskLevel} -> ${ch.cleanedRiskLevel}`;
    for (const line of wrapText(cleanSummaryText, fontRegular, 9, CONTENT_W)) {
      page.drawText(line, { x: MARGIN, y, size: 9, font: fontRegular, color: COLOR_TEXT });
      y -= 13;
    }
    const sizeText = `Size: ${formatBytes(ch.originalFileSize)} -> ${formatBytes(ch.cleanedFileSize)}`;
    page.drawText(sizeText, { x: MARGIN, y, size: 8.5, font: fontRegular, color: COLOR_MUTED });
    y -= 16;

    for (const entry of ch.entries) {
      ensureSpace(18);
      const statusTag = entry.status.toUpperCase();
      const line = `[${statusTag}] ${entry.label}: ${entry.originalValue}${entry.cleanedValue ? ` -> ${entry.cleanedValue}` : ''}`;
      for (const wrapped of wrapText(line, fontRegular, 8.2, CONTENT_W - 8)) {
        ensureSpace(12);
        page.drawText(wrapped, {
          x: MARGIN + 4,
          y,
          size: 8.2,
          font: fontRegular,
          color: entry.status === 'removed' ? COLOR_LOW : COLOR_MUTED,
        });
        y -= 11;
      }
    }
  }

  // Running footer page numbers
  const pages = doc.getPages();
  for (let i = 0; i < pages.length; i += 1) {
    const p = pages[i];
    p.drawText('Generated locally by DataShadow — Your files may reveal more about you than you think.', {
      x: MARGIN,
      y: 22,
      size: 7.5,
      font: fontRegular,
      color: COLOR_MUTED,
    });
    const pgLabel = `Page ${i + 1} of ${pages.length}`;
    p.drawText(pgLabel, {
      x: PAGE_W - MARGIN - fontRegular.widthOfTextAtSize(pgLabel, 7.5),
      y: 22,
      size: 7.5,
      font: fontRegular,
      color: COLOR_MUTED,
    });
  }

  return Buffer.from(await doc.save());
}
