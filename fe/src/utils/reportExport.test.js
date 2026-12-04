import {
  EXPORT_FORMATS,
  REPORT_EXPORT_PATHS,
  downloadReportExport,
  normalizeReportExportFormat,
  formatSaleExportDatePart,
  reportExportFilename,
  reportExportPath,
  reportExportQuery,
  salesExportFilename,
  salesHistoryExportParams,
  reportExportRequestPath,
} from './reportExport';
import { toast } from './toast';

jest.mock('./toast', () => ({
  toast: { info: jest.fn(), warning: jest.fn(), error: jest.fn(), success: jest.fn() },
}));

describe('reportExport', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    const click = jest.fn();
    const anchor = { click, href: '', download: '' };
    jest.spyOn(document, 'createElement').mockReturnValue(anchor);
    Object.defineProperty(document.body, 'appendChild', { value: jest.fn(), configurable: true });
    Object.defineProperty(document.body, 'removeChild', { value: jest.fn(), configurable: true });
    window.URL.createObjectURL = jest.fn(() => 'blob:export');
    window.URL.revokeObjectURL = jest.fn();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('maps report slugs to API paths', () => {
    expect(reportExportPath('sales')).toBe('/reports/sales/');
    expect(reportExportPath('profit-loss')).toBe('/reports/profit_loss/');
    expect(reportExportPath('sales-by-person')).toBe('/reports/sales_by_person/');
    expect(reportExportPath('stock-valuation')).toBe('/reports/stock_valuation/');
    expect(reportExportPath('sales-history')).toBe('/sales/export/');
    expect(reportExportPath('unknown')).toBeNull();
    expect(Object.keys(REPORT_EXPORT_PATHS).length).toBeGreaterThan(10);
  });

  it('normalizes format aliases', () => {
    expect(normalizeReportExportFormat('Excel')).toBe('xlsx');
    expect(normalizeReportExportFormat('xls')).toBe('xlsx');
    expect(normalizeReportExportFormat('PDF')).toBe('pdf');
    expect(normalizeReportExportFormat('csv')).toBe('csv');
    expect(normalizeReportExportFormat('')).toBeNull();
    expect(normalizeReportExportFormat('ppt')).toBeNull();
  });

  it('builds dated filenames', () => {
    const when = new Date('2026-08-17T10:00:00.000Z');
    expect(reportExportFilename('sales', 'pdf', when)).toBe('sales_2026-08-17.pdf');
    expect(reportExportFilename('sales', 'excel', when)).toBe('sales_2026-08-17.xlsx');
    expect(reportExportFilename('', 'csv', when)).toBe('report_2026-08-17.csv');
  });

  it('builds sales history filenames from selected dates', () => {
    expect(formatSaleExportDatePart('2026-10-09')).toBe('oct-9');
    expect(formatSaleExportDatePart('2026-11-20')).toBe('nov-20');
    expect(formatSaleExportDatePart('bad')).toBe('');
    expect(
      salesExportFilename(
        { date_from: '2026-10-09', date_to: '2026-11-20' },
        'xlsx'
      )
    ).toBe('sale-oct-9-to-nov-20.xlsx');
    expect(salesExportFilename({ date_from: '2026-10-09' }, 'excel')).toBe(
      'sale-oct-9.xlsx'
    );
    expect(salesExportFilename({ date_to: '2026-11-20' }, 'pdf')).toBe(
      'sale-to-nov-20.pdf'
    );
    expect(salesExportFilename({}, 'xlsx')).toBe('sale.xlsx');
    expect(
      salesExportFilename(
        { date_from: '2026-10-09', date_to: '2026-10-09' },
        'xlsx'
      )
    ).toBe('sale-oct-9.xlsx');
  });

  it('uses sale date-range filename for sales-history downloads', async () => {
    const get = jest.fn().mockResolvedValue({
      data: new Blob(['PK'], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
      headers: {
        'content-type':
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      },
    });
    const filename = await downloadReportExport(
      { get },
      {
        slug: 'sales-history',
        params: { date_from: '2026-10-09', date_to: '2026-11-20' },
        format: 'xlsx',
      }
    );
    expect(filename).toBe('sale-oct-9-to-nov-20.xlsx');
  });

  it('omits empty query params and adds format', () => {
    expect(reportExportQuery({ date_from: '2026-08-01', date_to: '', period: 'month' }, 'xlsx')).toEqual(
      { date_from: '2026-08-01', period: 'month', format: 'xlsx' }
    );
  });

  it('builds request path with query string', () => {
    expect(reportExportRequestPath('sales', { period: 'month' }, 'pdf')).toBe(
      '/reports/sales/?period=month&format=pdf'
    );
    expect(reportExportRequestPath('missing', {}, 'pdf')).toBeNull();
  });

  it('downloads via authenticated client', async () => {
    const get = jest.fn().mockResolvedValue({
      data: new Blob(['%PDF-1.4'], { type: 'application/pdf' }),
      headers: { 'content-type': 'application/pdf' },
    });
    const filename = await downloadReportExport(
      { get },
      { slug: 'sales', params: { period: 'month' }, format: 'pdf' }
    );
    expect(filename).toMatch(/sales_.*\.pdf/);
    expect(get).toHaveBeenCalled();
    const [path] = get.mock.calls[0];
    expect(path).toContain('/reports/sales/');
    expect(path).toContain('format=pdf');
  });

  it('rejects unknown report and format', async () => {
    await expect(
      downloadReportExport({ get: jest.fn() }, { slug: 'nope', format: 'pdf' })
    ).rejects.toThrow(/cannot be exported/i);
    await expect(
      downloadReportExport({ get: jest.fn() }, { slug: 'sales', format: 'ppt' })
    ).rejects.toThrow(/Choose PDF/i);
  });

  it('omits format when none is provided', () => {
    expect(reportExportQuery({ period: 'month' })).toEqual({ period: 'month' });
    expect(reportExportRequestPath('inventory', {}, 'pdf')).toBe(
      '/reports/inventory/?format=pdf'
    );
  });

  it('defaults filename, query, and path when format is missing', () => {
    const when = new Date('2026-08-17T10:00:00.000Z');
    expect(reportExportFilename('sales', null, when)).toBe('sales_2026-08-17.pdf');
    expect(reportExportQuery()).toEqual({});
    expect(reportExportQuery({ period: null, date_from: '2026-08-01' })).toEqual({
      date_from: '2026-08-01',
    });
    expect(reportExportRequestPath('sales')).toBe('/reports/sales/?format=pdf');
    expect(reportExportRequestPath('sales', {}, '')).toBe('/reports/sales/');
  });

  it('defaults download format to pdf', async () => {
    const get = jest.fn().mockResolvedValue({
      data: new Blob(['%PDF-1.4'], { type: 'application/pdf' }),
      headers: { 'content-type': 'application/pdf' },
    });
    await downloadReportExport({ get }, { slug: 'sales' });
    expect(get.mock.calls[0][0]).toContain('format=pdf');
  });

  it('exposes the three download formats', () => {
    expect(EXPORT_FORMATS.map((row) => row.id)).toEqual(['pdf', 'xlsx', 'csv']);
  });

  it('builds sales-history export params from list filters', () => {
    expect(
      salesHistoryExportParams({
        date_from: '2026-08-01',
        date_to: '',
        payment_method: 'cash',
        search: '  ',
        status: 'voided',
      })
    ).toEqual({
      date_from: '2026-08-01',
      payment_method: 'cash',
      search: '  ',
      status: 'voided',
    });
    expect(salesHistoryExportParams({ cashier_id: '8' })).toEqual({ cashier_id: '8' });
    expect(salesHistoryExportParams()).toEqual({});
  });

  it('warns when sales-history export is truncated with a total count', async () => {
    const get = jest.fn().mockResolvedValue({
      data: new Blob(['id,total\n1,10'], { type: 'text/csv' }),
      headers: {
        'content-type': 'text/csv',
        'x-export-truncated': '1',
        'x-export-total-count': '500',
      },
    });
    await downloadReportExport(
      { get },
      { slug: 'sales-history', params: { date_from: '2026-08-01' }, format: 'csv' }
    );
    expect(toast.warning).toHaveBeenCalledWith(
      expect.stringContaining('500 match these filters')
    );
  });

  it('warns when sales-history export is truncated without a total count', async () => {
    const get = jest.fn().mockResolvedValue({
      data: new Blob(['id,total\n1,10'], { type: 'text/csv' }),
      headers: {
        'content-type': 'text/csv',
        'x-export-truncated': 'true',
      },
    });
    await downloadReportExport({ get }, { slug: 'sales-history', format: 'csv' });
    expect(toast.warning).toHaveBeenCalledWith(
      expect.stringContaining('Narrow filters to export everything')
    );
  });

  it('skips truncation toast for non-sales-history or non-truncated exports', async () => {
    const get = jest.fn().mockResolvedValue({
      data: new Blob(['%PDF-1.4'], { type: 'application/pdf' }),
      headers: {
        'content-type': 'application/pdf',
        'x-export-truncated': '1',
        'x-export-total-count': '9',
      },
    });
    await downloadReportExport({ get }, { slug: 'sales', format: 'pdf' });
    expect(toast.warning).not.toHaveBeenCalled();

    get.mockResolvedValueOnce({
      data: new Blob(['id,total\n1,10'], { type: 'text/csv' }),
      headers: { 'content-type': 'text/csv', 'x-export-truncated': '0' },
    });
    await downloadReportExport({ get }, { slug: 'sales-history', format: 'csv' });
    expect(toast.warning).not.toHaveBeenCalled();
  });
});
