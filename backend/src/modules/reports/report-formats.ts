import { formatDocValue, type ReportDocument, type ReportTable } from './report-document';

/* ------------------------------------------------------------------ shared */

function csvCell(value: string | number | null | undefined): string {
  const text = formatDocValue(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function tableRows(table: ReportTable): string[][] {
  return table.rows.map((row) => table.columns.map((column) => formatDocValue(row[column.key])));
}

function metadataRows(document: ReportDocument): string[][] {
  return [
    ['Report', document.title],
    ['Type', document.typeLabel],
    ['Generated', document.generatedAt],
    ['Period', document.scope.period],
    ['Accounts', document.scope.accounts.join(', ') || 'All connected accounts'],
    ['Platforms', document.scope.platforms.join(', ') || 'All platforms'],
    ...(document.scope.websites.length ? [['Websites', document.scope.websites.join(', ')]] : []),
    ['Metrics', document.scope.metrics.join(', ') || 'Default metrics'],
  ];
}

/* ------------------------------------------------------------------ CSV */

export function reportToCsv(document: ReportDocument): string {
  const lines: string[][] = [];
  metadataRows(document).forEach((row) => lines.push(row));
  lines.push([]);

  lines.push(['Executive summary']);
  document.summary.forEach((bullet) => lines.push([bullet]));
  lines.push([]);

  lines.push(['Key metrics', 'Value', 'Previous', 'Change %', 'Availability']);
  document.metrics.forEach((metric) =>
    lines.push([
      metric.label,
      metric.displayValue ?? '',
      metric.previousDisplayValue ?? '',
      metric.changePct === null ? '' : metric.changePct.toFixed(1),
      metric.available ? (metric.complete ? 'available' : 'partial') : 'not available',
    ]),
  );
  lines.push([]);

  if (document.series && document.series.points.length) {
    lines.push([document.series.title, 'Value']);
    document.series.points.forEach((point) =>
      lines.push([point.label, point.value === null ? '' : String(point.value)]),
    );
    lines.push([]);
  }

  lines.push([document.table.title]);
  lines.push(document.table.columns.map((column) => column.label));
  tableRows(document.table).forEach((row) => lines.push(row));
  if (document.notes.length) {
    lines.push([]);
    lines.push(['Notes']);
    document.notes.forEach((note) => lines.push([note]));
  }

  // The BOM keeps Excel from misreading UTF-8 labels.
  return `\uFEFF${lines.map((line) => line.map(csvCell).join(',')).join('\r\n')}`;
}

/* ------------------------------------------------------------------ XLSX */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Minimal ZIP writer (stored entries, UTF-8 names) — enough for OOXML. */
function zipStore(files: Array<{ name: string; content: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8');
    const size = file.content.length;
    const crc = crc32(file.content);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x0021, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(size, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, file.content);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x0021, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(size, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);

    offset += local.length + name.length + size;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirectory, end]);
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
}

function columnName(index: number): string {
  let value = index + 1;
  let name = '';
  while (value > 0) {
    const remainder = (value - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    value = Math.floor((value - 1) / 26);
  }
  return name;
}

function sheetCell(reference: string, value: string | number): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return `<c r="${reference}"><v>${value}</v></c>`;
  }
  return `<c r="${reference}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(String(value))}</t></is></c>`;
}

function xlsxRows(document: ReportDocument): Array<Array<string | number>> {
  const rows: Array<Array<string | number>> = [];
  rows.push([document.title]);
  metadataRows(document).forEach((row) => rows.push(row));
  rows.push([]);
  rows.push(['Executive summary']);
  document.summary.forEach((bullet) => rows.push([bullet]));
  rows.push([]);
  rows.push(['Key metrics', 'Value', 'Previous', 'Change %', 'Availability']);
  document.metrics.forEach((metric) =>
    rows.push([
      metric.label,
      metric.displayValue ?? '',
      metric.previousDisplayValue ?? '',
      metric.changePct === null ? '' : Number(metric.changePct.toFixed(1)),
      metric.available ? (metric.complete ? 'available' : 'partial') : 'not available',
    ]),
  );
  rows.push([]);
  if (document.series && document.series.points.length) {
    rows.push([document.series.title, 'Value']);
    document.series.points.forEach((point) => rows.push([point.label, point.value ?? '']));
    rows.push([]);
  }
  rows.push([document.table.title]);
  rows.push(document.table.columns.map((column) => column.label));
  tableRows(document.table).forEach((row) => rows.push(row));
  if (document.notes.length) {
    rows.push([]);
    rows.push(['Notes']);
    document.notes.forEach((note) => rows.push([note]));
  }
  return rows;
}

export function reportToXlsx(document: ReportDocument): Buffer {
  const rows = xlsxRows(document);
  const sheetRows = rows
    .map((row, rowIndex) => {
      const cells = row
        .map((value, columnIndex) => sheetCell(`${columnName(columnIndex)}${rowIndex + 1}`, value))
        .join('');
      return `<row r="${rowIndex + 1}">${cells}</row>`;
    })
    .join('');

  const files = [
    {
      name: '[Content_Types].xml',
      content: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
          '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
          '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
          '</Types>',
        'utf8',
      ),
    },
    {
      name: '_rels/.rels',
      content: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
          '</Relationships>',
        'utf8',
      ),
    },
    {
      name: 'xl/workbook.xml',
      content: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
          '<sheets><sheet name="Report" sheetId="1" r:id="rId1"/></sheets>' +
          '</workbook>',
        'utf8',
      ),
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      content: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
          '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
          '</Relationships>',
        'utf8',
      ),
    },
    {
      name: 'xl/styles.xml',
      content: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
          '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
          '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
          '<borders count="1"><border/></borders>' +
          '<cellStyleXfs count="1"><xf/></cellStyleXfs>' +
          '<cellXfs count="2"><xf/><xf fontId="1"/></cellXfs>' +
          '</styleSheet>',
        'utf8',
      ),
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      content: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
          `<sheetData>${sheetRows}</sheetData>` +
          '</worksheet>',
        'utf8',
      ),
    },
  ];

  return zipStore(files);
}

/* ------------------------------------------------------------------ PDF */

interface PdfLine {
  text: string;
  size: number;
  bold: boolean;
  gap?: number;
}

function pdfText(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[^\x20-\x7e]/g, '?')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapPdf(text: string, width: number): string[] {
  if (text.length <= width) return [text];
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= width) {
      current += ` ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function pdfLines(document: ReportDocument): PdfLine[] {
  const lines: PdfLine[] = [];
  const push = (text: string, size = 10, bold = false, gap = 0) => {
    const width = Math.max(24, Math.floor(500 / (size * 0.5)));
    wrapPdf(text, width).forEach((line, index) =>
      lines.push({ text: line, size, bold, gap: index === 0 ? gap : 0 }),
    );
  };

  push(document.title, 16, true);
  push(`${document.typeLabel} report`, 10);
  push(`Generated ${document.generatedAt}`, 9);
  push(`Period ${document.scope.period}`, 9);
  push(`Accounts ${document.scope.accounts.join(', ') || 'All connected accounts'}`, 9);
  push(`Platforms ${document.scope.platforms.join(', ') || 'All platforms'}`, 9);
  if (document.scope.websites.length) push(`Websites ${document.scope.websites.join(', ')}`, 9);
  push(`Metrics ${document.scope.metrics.join(', ') || 'Default metrics'}`, 9, false, 8);

  push('Executive summary', 12, true, 10);
  document.summary.forEach((bullet) => push(`• ${bullet}`, 10));

  push('Key metrics', 12, true, 12);
  document.metrics.forEach((metric) => {
    const change =
      metric.changePct === null
        ? ''
        : ` (${metric.changePct >= 0 ? '+' : ''}${metric.changePct.toFixed(1)}% vs previous)`;
    const previous = metric.previousDisplayValue ? ` · previous ${metric.previousDisplayValue}` : '';
    const availability = metric.available ? (metric.complete ? '' : ' [partial]') : ' [not available]';
    push(`${metric.label}: ${metric.displayValue ?? '—'}${previous}${change}${availability}`, 10);
  });

  if (document.series && document.series.points.length) {
    push(document.series.title, 12, true, 12);
    const points = document.series.points
      .map((point) => `${point.label}: ${point.value === null ? '—' : point.value}`)
      .join('   ');
    push(points, 9);
  }

  push(document.table.title, 12, true, 12);
  push(document.table.columns.map((column) => column.label).join('  |  '), 9, true);
  document.table.rows.forEach((row) => {
    push(document.table.columns.map((column) => formatDocValue(row[column.key])).join('  |  '), 9);
  });

  if (document.notes.length) {
    push('Notes', 12, true, 12);
    document.notes.forEach((note) => push(note, 9));
  }

  return lines;
}

export function reportToPdf(document: ReportDocument): Buffer {
  const lines = pdfLines(document);
  const pages: PdfLine[][] = [];
  let page: PdfLine[] = [];
  let y = 792;
  const bottom = 54;

  for (const line of lines) {
    const lineHeight = line.size * 1.45;
    const needed = lineHeight + (line.gap ?? 0);
    if (y - needed < bottom && page.length) {
      pages.push(page);
      page = [];
      y = 792;
    }
    y -= line.gap ?? 0;
    y -= lineHeight;
    page.push({ ...line, gap: y });
  }
  if (page.length) pages.push(page);

  const pageCount = pages.length || 1;
  const pageIds = Array.from({ length: pageCount }, (_, index) => 3 + index);
  const contentIds = Array.from({ length: pageCount }, (_, index) => 3 + pageCount + index);
  const regularFontId = 3 + pageCount * 2;
  const boldFontId = regularFontId + 1;

  const contentStreams = pages.length
    ? pages.map((pageLines) =>
        pageLines
          .map((line) => {
            const font = line.bold ? '/F2' : '/F1';
            return `BT ${font} ${line.size} Tf 1 0 0 1 50 ${(line.gap ?? y).toFixed(2)} Tm (${pdfText(line.text)}) Tj ET`;
          })
          .join('\n'),
      )
    : [''];
  if (!pages.length) {
    contentStreams[0] = `BT /F1 12 Tf 1 0 0 1 50 760 Tm (${pdfText(document.title)}) Tj ET`;
  }

  const objects: string[] = [];
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] =
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageCount} >>`;
  pageIds.forEach((id, index) => {
    objects[id] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] ` +
      `/Resources << /Font << /F1 ${regularFontId} 0 R /F2 ${boldFontId} 0 R >> >> ` +
      `/Contents ${contentIds[index]} 0 R >>`;
  });
  contentIds.forEach((id, index) => {
    const stream = contentStreams[index] ?? '';
    objects[id] = `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`;
  });
  objects[regularFontId] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[boldFontId] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';

  const maxId = boldFontId;
  let output = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (let id = 1; id <= maxId; id += 1) {
    offsets[id] = Buffer.byteLength(output, 'latin1');
    output += `${id} 0 obj\n${objects[id] ?? '<< >>'}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(output, 'latin1');
  output += `xref\n0 ${maxId + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= maxId; id += 1) {
    output += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  output += `trailer\n<< /Size ${maxId + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(output, 'latin1');
}

export function reportToFormat(document: ReportDocument, format: 'PDF' | 'CSV' | 'XLSX'): Buffer {
  if (format === 'CSV') return Buffer.from(reportToCsv(document), 'utf8');
  if (format === 'XLSX') return reportToXlsx(document);
  return reportToPdf(document);
}
