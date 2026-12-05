'use strict';

const fs = require('node:fs');
const path = require('node:path');
const PDFDocument = require('pdfkit');

const ROOT_DIR = path.resolve(__dirname, '..');

const ENV_SECTIONS = [
  { title: 'Admin frontend · admin/.env', file: 'admin/.env' },
  { title: 'Firebase Functions backend · functions/.env', file: 'functions/.env' },
  { title: 'Helper app frontend · helpers/.env', file: 'helpers/.env' },
  { title: 'Helpers web frontend · helpers-web/.env', file: 'helpers-web/.env' },
  { title: 'Customer app frontend · uncedo/.env', file: 'uncedo/.env' },
  { title: 'Web frontend · web/.env', file: 'web/.env' },
  { title: 'Root workspace · .env', file: '.env' },
];

function parseEnvFile(relativePath) {
  const fullPath = path.join(ROOT_DIR, relativePath);
  if (!fs.existsSync(fullPath)) return [];
  const raw = fs.readFileSync(fullPath, 'utf8');
  const rows = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    rows.push({ key, value });
  }
  return rows;
}

function wrapMonospaceText(text, maxCharsPerLine) {
  const input = String(text ?? '');
  if (!input) return '';
  const chunks = [];
  for (const segment of input.split('\n')) {
    if (segment.length <= maxCharsPerLine) {
      chunks.push(segment);
      continue;
    }
    let remaining = segment;
    while (remaining.length > maxCharsPerLine) {
      let splitAt = maxCharsPerLine;
      const commaIdx = remaining.lastIndexOf(',', maxCharsPerLine);
      const spaceIdx = remaining.lastIndexOf(' ', maxCharsPerLine);
      const bestBreak = Math.max(commaIdx, spaceIdx);
      if (bestBreak > Math.floor(maxCharsPerLine * 0.45)) {
        splitAt = bestBreak + 1;
      }
      chunks.push(remaining.slice(0, splitAt));
      remaining = remaining.slice(splitAt);
    }
    if (remaining) chunks.push(remaining);
  }
  return chunks.join('\n');
}

function formatExportDate(date = new Date()) {
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

function generateMigrationPdf(outputPaths, { exportDate = formatExportDate() } = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      layout: 'landscape',
      margins: { top: 24, bottom: 24, left: 28, right: 28 },
      autoFirstPage: false,
      info: {
        Title: 'Uncedo environment migration values',
        Author: 'Uncedo Operations',
        Subject: `Private configuration export · ${exportDate}`,
      },
    });

    const buffers = [];
    doc.on('data', (chunk) => buffers.push(chunk));
    doc.on('error', reject);
    doc.on('end', () => {
      const pdfBuffer = Buffer.concat(buffers);
      for (const outPath of outputPaths) {
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, pdfBuffer);
      }
      resolve({ byteLength: pdfBuffer.length, outputPaths });
    });

    const pageWidth = 841.89;
    const pageHeight = 595.28;
    const marginX = 28;
    const topY = 24;
    const bottomLimitY = pageHeight - 26;
    const tableWidth = pageWidth - marginX * 2;
    const col1Width = Math.round(tableWidth * 0.352);
    const col2Width = tableWidth - col1Width;
    const splitX = marginX + col1Width;
    const cellPadX = 7;
    const cellPadY = 5.5;
    const monoFontSize = 7.6;
    const approxCharWidth = monoFontSize * 0.6;
    const maxKeyChars = Math.floor((col1Width - cellPadX * 2) / approxCharWidth);
    const maxValChars = Math.floor((col2Width - cellPadX * 2) / approxCharWidth);

    const drawPageChrome = (sectionTitle, isContinuation) => {
      doc.addPage({ size: 'A4', layout: 'landscape', margins: { top: 24, bottom: 24, left: 28, right: 28 } });

      let y = topY;
      doc.font('Helvetica-Bold').fontSize(17).fillColor('#1b364c')
        .text('Uncedo environment migration values', marginX, y, { lineBreak: false });
      y += 22;

      const subtitle = isContinuation
        ? `${sectionTitle} (continued)`
        : `Private configuration export · ${exportDate}`;
      doc.font('Helvetica').fontSize(8.5).fillColor('#5d6d7e')
        .text(subtitle, marginX, y, { lineBreak: false });
      y += 14;

      doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#135e67')
        .text(sectionTitle, marginX, y, { lineBreak: false });
      y += 19;

      const headerHeight = 22;
      doc.save();
      doc.rect(marginX, y, tableWidth, headerHeight).fill('#dce7ee');
      doc.moveTo(marginX, y).lineTo(marginX + tableWidth, y).lineWidth(0.75).strokeColor('#c4d3de').stroke();
      doc.moveTo(marginX, y + headerHeight).lineTo(marginX + tableWidth, y + headerHeight).lineWidth(0.75).strokeColor('#c4d3de').stroke();
      doc.moveTo(splitX, y).lineTo(splitX, y + headerHeight).lineWidth(0.75).strokeColor('#b8cad6').stroke();
      doc.restore();

      doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#1b364c');
      doc.text('Variable', marginX + cellPadX, y + 6.5, { width: col1Width - cellPadX * 2, lineBreak: false });
      doc.text('Value', splitX + cellPadX, y + 6.5, { width: col2Width - cellPadX * 2, lineBreak: false });

      return y + headerHeight;
    };

    for (const section of ENV_SECTIONS) {
      const rows = parseEnvFile(section.file);
      if (!rows.length) continue;

      let cursorY = drawPageChrome(section.title, false);
      let rowIndexOnPage = 0;

      for (const row of rows) {
        const keyText = wrapMonospaceText(row.key, maxKeyChars);
        const valText = wrapMonospaceText(row.value, maxValChars);

        doc.font('Courier').fontSize(monoFontSize);
        const keyHeight = doc.heightOfString(keyText || ' ', { width: col1Width - cellPadX * 2, lineGap: 1.5 });
        const valHeight = doc.heightOfString(valText || ' ', { width: col2Width - cellPadX * 2, lineGap: 1.5 });
        const rowHeight = Math.max(20, Math.ceil(Math.max(keyHeight, valHeight) + cellPadY * 2));

        if (cursorY + rowHeight > bottomLimitY) {
          cursorY = drawPageChrome(section.title, true);
          rowIndexOnPage = 0;
        }

        const bgColor = rowIndexOnPage % 2 === 1 ? '#f4f8fb' : '#ffffff';
        doc.save();
        doc.rect(marginX, cursorY, tableWidth, rowHeight).fill(bgColor);
        doc.moveTo(marginX, cursorY + rowHeight).lineTo(marginX + tableWidth, cursorY + rowHeight).lineWidth(0.5).strokeColor('#e1e8ee').stroke();
        doc.moveTo(splitX, cursorY).lineTo(splitX, cursorY + rowHeight).lineWidth(0.75).strokeColor('#c9d6e0').stroke();
        doc.restore();

        doc.font('Courier').fontSize(monoFontSize).fillColor('#2c3e50');
        doc.text(keyText, marginX + cellPadX, cursorY + cellPadY, {
          width: col1Width - cellPadX * 2,
          lineGap: 1.5,
        });
        if (valText) {
          doc.text(valText, splitX + cellPadX, cursorY + cellPadY, {
            width: col2Width - cellPadX * 2,
            lineGap: 1.5,
          });
        }

        cursorY += rowHeight;
        rowIndexOnPage += 1;
      }
    }

    doc.end();
  });
}

async function main() {
  const defaultRootOut = path.join(ROOT_DIR, 'Uncedo-environment-migration-values-latest.pdf');
  const cliOut = process.argv[2] ? [path.resolve(process.argv[2])] : [defaultRootOut];
  const extraOut = process.argv[3] ? [path.resolve(process.argv[3])] : [];
  const result = await generateMigrationPdf([...cliOut, ...extraOut]);
  console.log(`Generated ${result.outputPaths.join(', ')} (${result.byteLength} bytes)`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = {
  ENV_SECTIONS,
  generateMigrationPdf,
  parseEnvFile,
};
