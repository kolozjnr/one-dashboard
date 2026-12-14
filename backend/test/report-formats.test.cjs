'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { reportToCsv, reportToPdf, reportToXlsx, reportToFormat } = require('../dist/modules/reports/report-formats.js');
const { reportStoragePath } = require('../dist/modules/reports/report-generation.service.js');

const document = {
  title: 'Overall analytics report — 2026-01-01 to 2026-01-31',
  type: 'overall',
  typeLabel: 'Overall analytics report',
  generatedAt: '2026-02-01T10:00:00.000Z',
  range: { from: '2026-01-01T00:00:00.000Z', to: '2026-01-31T23:59:59.999Z' },
  scope: {
    period: '2026-01-01 – 2026-01-31',
    accounts: ['Main account'],
    platforms: ['Instagram'],
    websites: [],
    metrics: ['Impressions', 'Reach'],
  },
  summary: ['Two metrics have data for the period.'],
  metrics: [
    {
      id: 'impressions',
      label: 'Impressions',
      value: 1200,
      displayValue: '1,200',
      unit: 'views',
      available: true,
      complete: true,
      previousValue: 1000,
      previousDisplayValue: '1,000',
      changePct: 20,
    },
  ],
  series: {
    title: 'Impressions over time',
    metric: 'impressions',
    points: [
      { label: '2026-01-01', value: 100, available: true },
      { label: '2026-01-02', value: null, available: false },
    ],
  },
  table: {
    title: 'Selected metrics',
    columns: [
      { key: 'metric', label: 'Metric' },
      { key: 'value', label: 'Value', align: 'right' },
    ],
    rows: [{ metric: 'Impressions', value: '1,200' }],
  },
  notes: ['Missing data is never reported as zero.'],
};

test('CSV export includes metadata, metrics and a UTF-8 BOM', () => {
  const csv = reportToCsv(document);
  assert.ok(csv.startsWith('\uFEFFReport,'));
  assert.match(csv, /Impressions/);
  assert.match(csv, /2026-01-01,100/);
  assert.match(csv, /Missing data/);
});

test('XLSX export is a stored ZIP containing a worksheet', () => {
  const xlsx = reportToXlsx(document);
  assert.equal(xlsx.subarray(0, 4).toString('hex'), '504b0304');
  assert.ok(xlsx.includes(Buffer.from('xl/worksheets/sheet1.xml', 'utf8')));
  assert.ok(xlsx.includes(Buffer.from('Overall analytics report', 'utf8')));
  assert.equal(xlsx.subarray(-22, -18).toString('hex'), '504b0506');
});

test('PDF export is a well-formed PDF with an xref table', () => {
  const pdf = reportToPdf(document).toString('latin1');
  assert.ok(pdf.startsWith('%PDF-1.4'));
  assert.match(pdf, /\/Type \/Catalog/);
  assert.match(pdf, /startxref\n\d+\n%%EOF/);
  assert.match(pdf, /Impressions/);
});

test('reportToFormat dispatches by format', () => {
  assert.equal(reportToFormat(document, 'CSV').subarray(0, 3).toString('hex'), 'efbbbf');
  assert.equal(reportToFormat(document, 'XLSX').subarray(0, 2).toString('utf8'), 'PK');
  assert.ok(reportToFormat(document, 'PDF').subarray(0, 4).toString('utf8').startsWith('%PDF'));
});

test('report storage paths cannot escape the configured root', () => {
  const root = 'C:\\reports';
  const inside = reportStoragePath(root, 'workspace-id/report-id.csv');
  assert.ok(inside.endsWith('report-id.csv'));
  assert.throws(() => reportStoragePath(root, '../outside.csv'));
});
