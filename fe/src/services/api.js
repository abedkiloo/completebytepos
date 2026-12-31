import axios from 'axios';
import { resolveApiBaseUrl } from '../config/apiBaseUrl';
import {
  buildPdfFilename,
  downloadAuthenticatedFile,
  downloadAuthenticatedPdf,
} from '../utils/pdfDownload';
import { downloadReportExport } from '../utils/reportExport';
import {
  isSessionTeardownActive,
  logoutAndRedirect,
} from '../utils/authSession';
import { markSessionActivity } from '../utils/sessionIdle';
import { toast } from '../utils/toast';
import { withIdempotency } from '../utils/idempotencyKey';

const API_BASE_URL = resolveApiBaseUrl();

// Only add ngrok header if using ngrok URL
const isNgrokUrl = API_BASE_URL.includes('ngrok');
const defaultHeaders = {
  'Content-Type': 'application/json',
};
if (isNgrokUrl) {
  defaultHeaders['ngrok-skip-browser-warning'] = 'true';
}

const api = axios.create({
  baseURL: API_BASE_URL,
  headers: defaultHeaders,
  // Hung Gunicorn/DB after deploy used to leave the SPA on a grey skeleton forever.
  timeout: 12000,
});

// Get token from localStorage
const getToken = () => {
  if (isSessionTeardownActive()) return null;
  return localStorage.getItem('access_token');
};

function isAuthBypassUrl(url = '') {
  return (
    url.includes('/token/refresh/') ||
    url.includes('/accounts/auth/logout/') ||
    url.includes('/accounts/auth/login/') ||
    url.includes('/auth/login')
  );
}

/** Single in-flight refresh so parallel 401s do not stampede the server. */
let refreshPromise = null;

async function refreshAccessToken() {
  if (refreshPromise) return refreshPromise;

  refreshPromise = (async () => {
    const refreshToken = localStorage.getItem('refresh_token');
    if (!refreshToken) {
      throw new Error('No refresh token');
    }

    const refreshHeaders = { 'Content-Type': 'application/json' };
    if (isNgrokUrl) {
      refreshHeaders['ngrok-skip-browser-warning'] = 'true';
    }

    const response = await axios.post(
      `${API_BASE_URL}/token/refresh/`,
      { refresh: refreshToken },
      { headers: refreshHeaders, timeout: 8000 }
    );

    const { access } = response.data || {};
    if (!access) {
      throw new Error('Refresh response missing access token');
    }

    localStorage.setItem('access_token', access);
    return access;
  })().finally(() => {
    refreshPromise = null;
  });

  return refreshPromise;
}

// Request interceptor - Add JWT token and branch ID to requests
api.interceptors.request.use(
  (config) => {
    config.headers = config.headers || {};
    config.headers['X-Client-Channel'] = 'web';
    // Let the browser set multipart boundary. A hardcoded Content-Type
    // (or the instance default application/json) drops the uploaded file.
    if (typeof FormData !== 'undefined' && config.data instanceof FormData) {
      if (typeof config.headers.delete === 'function') {
        config.headers.delete('Content-Type');
      } else {
        delete config.headers['Content-Type'];
        delete config.headers['content-type'];
      }
    }

    // Never send a stale Bearer on login/refresh/logout — SimpleJWT rejects
    // expired access tokens even on AllowAny endpoints (Chrome keeps old
    // localStorage; Safari often does not).
    const token = getToken();
    if (token && !isAuthBypassUrl(config.url || '')) {
      config.headers.Authorization = `Bearer ${token}`;
    } else if (config.headers.Authorization || config.headers.authorization) {
      delete config.headers.Authorization;
      delete config.headers.authorization;
    }
    
    // Only add branch header if branch support is enabled AND endpoint needs it
    // Default: DON'T send the header unless explicitly needed
    
    // First, check if this endpoint should NEVER get the branch header
    const neverSendBranchHeader = config.url && (
      config.url.includes('/auth/') ||
      config.url.includes('/settings/modules') ||
      config.url.includes('/settings/module-features') ||
      config.url.includes('/settings/branches') ||
      config.url.includes('/settings/tenants') ||
      config.url.includes('/settings/setup-status') ||
      config.url.includes('/settings/fresh-install') ||
      config.url.includes('/settings/store-settings') ||
      config.url.includes('/token/')
    );
    
    // If endpoint is in the never-send list, explicitly don't add header
    if (neverSendBranchHeader) {
      // Explicitly remove header if it exists
      delete config.headers['X-Branch-ID'];
      delete config.headers['x-branch-id'];
      return config;
    }
    
    // For other endpoints, check if branch support is enabled
    try {
      const enabledModules = JSON.parse(localStorage.getItem('enabled_modules') || '{}');
      const settingsModule = enabledModules['settings'];
      const multiBranchFeature = settingsModule?.features?.multi_branch_support;
      const branchSupportEnabled = multiBranchFeature?.is_enabled === true; // Explicitly check for true
      
      // Only add branch header if branch support is explicitly enabled
      if (branchSupportEnabled) {
        const currentBranch = localStorage.getItem('current_branch');
        if (currentBranch) {
          try {
            const branch = JSON.parse(currentBranch);
            if (branch && branch.id) {
              config.headers['X-Branch-ID'] = branch.id;
            }
          } catch (e) {
            // Ignore parsing errors
          }
        }
      } else {
        // Branch support disabled - explicitly remove header
        delete config.headers['X-Branch-ID'];
        delete config.headers['x-branch-id'];
      }
    } catch (e) {
      // If we can't check, default to NOT sending the header
      delete config.headers['X-Branch-ID'];
      delete config.headers['x-branch-id'];
    }
    
    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

// Response interceptor - Handle token refresh on 401
api.interceptors.response.use(
  (response) => {
    if (getToken()) {
      markSessionActivity();
    }
    return response;
  },
  async (error) => {
    const originalRequest = error.config || {};
    const url = originalRequest.url || '';
    const status = error.response?.status;

    if (status !== 401) {
      return Promise.reject(error);
    }

    // Never recurse on auth endpoints or while tearing down the session.
    if (isAuthBypassUrl(url) || isSessionTeardownActive()) {
      return Promise.reject(error);
    }

    const isLoginRequest =
      url.includes('/accounts/auth/login') || url.includes('/auth/login');
    if (isLoginRequest) {
      return Promise.reject(error);
    }

    if (!originalRequest._retry) {
      originalRequest._retry = true;
      try {
        const access = await refreshAccessToken();
        originalRequest.headers.Authorization = `Bearer ${access}`;
        return api(originalRequest);
      } catch {
        await logoutAndRedirect({ reason: 'auth' });
        return Promise.reject(error);
      }
    }

    await logoutAndRedirect({ reason: 'auth' });
    return Promise.reject(error);
  }
);

// API endpoints
export const productsAPI = {
  list: (params) => api.get('/products/', { params }),
  get: (id) => api.get(`/products/${id}/`),
  create: (data) => api.post('/products/', data, {
    headers: { 'Content-Type': 'multipart/form-data' }
  }),
  update: (id, data) => api.patch(
    `/products/${id}/`,
    data,
    data instanceof FormData
      ? { headers: { 'Content-Type': 'multipart/form-data' } }
      : undefined,
  ),
  delete: (id, data) => api.delete(`/products/${id}/`, { data: data || {} }),
  search: (query, limit = 10) => api.get('/products/search/', { params: { q: query, limit } }),
  checkDuplicate: (name, excludeId) =>
    api.get('/products/check_duplicate/', {
      params: excludeId ? { name, exclude: excludeId } : { name },
    }),
  lowStock: () => api.get('/products/low_stock/'),
  outOfStock: () => api.get('/products/out_of_stock/'),
  bulkUpdate: (data) => api.post('/products/bulk_update/', data),
  bulkDelete: (data) => api.post('/products/bulk_delete/', data),
  bulkActivate: (data) => api.post('/products/bulk_activate/', data),
  bulkDeactivate: (data) => api.post('/products/bulk_deactivate/', data),
  statistics: () => api.get('/products/statistics/'),
  export: () => api.get('/products/export/', { responseType: 'blob' }),
  importCSV: (formData) => api.post('/products/import_csv/', formData, {
    headers: { 'Content-Type': 'multipart/form-data' }
  }),
  units: {
    list: (params) => api.get('/products/units/', { params }),
    options: () => api.get('/products/units/', { params: { format: 'options', is_active: 'true' } }),
    create: (data) => api.post('/products/units/', data),
    update: (id, data) => api.put(`/products/units/${id}/`, data),
    patch: (id, data) => api.patch(`/products/units/${id}/`, data),
    delete: (id) => api.delete(`/products/units/${id}/`),
  },
};

export const categoriesAPI = {
  list: (params) => api.get('/products/categories/', { params }),
  get: (id) => api.get(`/products/categories/${id}/`),
  create: (data) => api.post('/products/categories/', data),
  update: (id, data) => api.put(`/products/categories/${id}/`, data),
  delete: (id, data) => api.delete(`/products/categories/${id}/`, { data: data || {} }),
  products: (id) => api.get(`/products/categories/${id}/products/`),
};

export const sizesAPI = {
  list: (params) => api.get('/products/sizes/', { params }),
  get: (id) => api.get(`/products/sizes/${id}/`),
  create: (data) => api.post('/products/sizes/', data),
  update: (id, data) => api.put(`/products/sizes/${id}/`, data),
  delete: (id) => api.delete(`/products/sizes/${id}/`),
};

export const colorsAPI = {
  list: (params) => api.get('/products/colors/', { params }),
  get: (id) => api.get(`/products/colors/${id}/`),
  create: (data) => api.post('/products/colors/', data),
  update: (id, data) => api.put(`/products/colors/${id}/`, data),
  delete: (id) => api.delete(`/products/colors/${id}/`),
};

export const suppliersAPI = {
  list: (params) => api.get('/suppliers/suppliers/', { params }),
  get: (id) => api.get(`/suppliers/suppliers/${id}/`),
  create: (data) => api.post('/suppliers/suppliers/', data),
  update: (id, data) => api.put(`/suppliers/suppliers/${id}/`, data),
  delete: (id) => api.delete(`/suppliers/suppliers/${id}/`),
  statistics: () => api.get('/suppliers/suppliers/statistics/'),
  products: (id) => api.get(`/suppliers/suppliers/${id}/products/`),
};

export const dailyNotesAPI = {
  list: (params) => api.get('/daily-notes/notes/', { params }),
  get: (id) => api.get(`/daily-notes/notes/${id}/`),
  create: (data) =>
    api.post(
      '/daily-notes/notes/',
      data,
      data instanceof FormData
        ? { headers: { 'Content-Type': 'multipart/form-data' } }
        : undefined
    ),
  update: (id, data) =>
    api.put(
      `/daily-notes/notes/${id}/`,
      data,
      data instanceof FormData
        ? { headers: { 'Content-Type': 'multipart/form-data' } }
        : undefined
    ),
  patch: (id, data) => api.patch(`/daily-notes/notes/${id}/`, data),
  delete: (id) => api.delete(`/daily-notes/notes/${id}/`),
  recentDates: () => api.get('/daily-notes/notes/recent-dates/'),
  blocking: () => api.get('/daily-notes/notes/blocking/'),
  toggleDone: (id) => api.post(`/daily-notes/notes/${id}/toggle-done/`),
  toggleChecklistItem: (noteId, itemId) =>
    api.post(`/daily-notes/notes/${noteId}/checklist-items/${itemId}/toggle-done/`),
  staff: () => api.get('/daily-notes/notes/staff/'),
  roles: () => api.get('/daily-notes/notes/roles/'),
  reviewers: () => api.get('/daily-notes/notes/reviewers/'),
  requestReview: (id, data) => api.post(`/daily-notes/notes/${id}/request-review/`, data),
  completeReview: (noteId, reviewId, data) =>
    api.post(`/daily-notes/notes/${noteId}/reviews/${reviewId}/complete/`, data),
};

export const cmsAPI = {
  listPosts: (params) => api.get('/cms/blog-posts/', { params }),
  getPost: (id) => api.get(`/cms/blog-posts/${id}/`),
  createPost: (data) => api.post('/cms/blog-posts/', data),
  updatePost: (id, data) => api.patch(`/cms/blog-posts/${id}/`, data),
  deletePost: (id) => api.delete(`/cms/blog-posts/${id}/`),
  listEnquiries: (params) => api.get('/cms/enquiries/', { params }),
  updateEnquiry: (id, data) => api.patch(`/cms/enquiries/${id}/`, data),
};

export const dailyTasksAPI = {
  list: (params) => api.get('/daily-notes/tasks/', { params }),
  get: (id) => api.get(`/daily-notes/tasks/${id}/`),
  create: (data) => api.post('/daily-notes/tasks/', data),
  update: (id, data) => api.patch(`/daily-notes/tasks/${id}/`, data),
  delete: (id) => api.delete(`/daily-notes/tasks/${id}/`),
  toggleDone: (id) => api.post(`/daily-notes/tasks/${id}/toggle-done/`),
  pending: () => api.get('/daily-notes/tasks/pending/'),
  pendingCount: () => api.get('/daily-notes/tasks/pending-count/'),
};

export const employeesAPI = {
  list: (params) => api.get('/employees/employees/', { params }),
  get: (id) => api.get(`/employees/employees/${id}/`),
  create: (data) => api.post('/employees/employees/', data),
  update: (id, data) => api.put(`/employees/employees/${id}/`, data),
  delete: (id) => api.delete(`/employees/employees/${id}/`),
  statistics: (params) => api.get('/employees/employees/statistics/', { params }),
  linkableUsers: (params) =>
    api.get('/employees/employees/linkable-users/', { params }),
  createFromUser: (data) => api.post('/employees/employees/from-user/', data),
};

export const appraisalsAPI = {
  policy: () => api.get('/appraisals/policy/'),
  savePolicy: (data) => api.put('/appraisals/policy/', data),
  me: (params) => api.get('/appraisals/me/', { params }),
  team: (params) => api.get('/appraisals/team/', { params }),
  increments: (params) => api.get('/appraisals/increments/', { params }),
  decideIncrement: (id, data) => api.post(`/appraisals/increments/${id}/decision/`, data),
};

export const payrollAPI = {
  getSettings: () => api.get('/payroll/settings/'),
  updateSettings: (data) => api.put('/payroll/settings/', data),
  listComponents: (params) => api.get('/payroll/components/', { params }),
  createComponent: (data) => api.post('/payroll/components/', data),
  updateComponent: (id, data) => api.patch(`/payroll/components/${id}/`, data),
  seedComponents: () => api.post('/payroll/components/seed-starters/'),
  listAssignments: (params) => api.get('/payroll/assignments/', { params }),
  createAssignment: (data) => api.post('/payroll/assignments/', data),
  updateAssignment: (id, data) => api.patch(`/payroll/assignments/${id}/`, data),
  deleteAssignment: (id) => api.delete(`/payroll/assignments/${id}/`),
  listPackages: (params) => api.get('/payroll/packages/', { params }),
  getPackage: (id) => api.get(`/payroll/packages/${id}/`),
  packageStaff: (id) => api.get(`/payroll/packages/${id}/staff/`),
  packageStaffOverview: (params) =>
    api.get('/payroll/packages/staff-overview/', { params }),
  createPackage: (data) => api.post('/payroll/packages/', data),
  updatePackage: (id, data) => api.patch(`/payroll/packages/${id}/`, data),
  addPackageLine: (id, data) => api.post(`/payroll/packages/${id}/lines/`, data),
  updatePackageLine: (id, data) => api.patch(`/payroll/package-lines/${id}/`, data),
  deletePackageLine: (id) => api.delete(`/payroll/package-lines/${id}/`),
  listRuns: (params) => api.get('/payroll/runs/', { params }),
  createRun: (data) => api.post('/payroll/runs/', data),
  getRun: (id) => api.get(`/payroll/runs/${id}/`),
  calculateRun: (id) => api.post(`/payroll/runs/${id}/calculate/`),
  submitRun: (id) => api.post(`/payroll/runs/${id}/submit/`),
  approveRun: (id) => api.post(`/payroll/runs/${id}/approve/`),
  rejectRun: (id, data) => api.post(`/payroll/runs/${id}/reject/`, data || {}),
  cancelRun: (id) => api.post(`/payroll/runs/${id}/cancel/`),
  runPayslips: (id) => api.get(`/payroll/runs/${id}/payslips/`),
  runSummary: (id) => api.get(`/payroll/runs/${id}/summary/`),
  listPayslips: (params) => api.get('/payroll/payslips/', { params }),
  getPayslip: (id) => api.get(`/payroll/payslips/${id}/`),
  payslipPdf: (id) =>
    api.get(`/payroll/payslips/${id}/pdf/`, { responseType: 'blob' }),
  myPay: () => api.get('/payroll/me/pay/'),
  /** Agent daily commission dashboard; optional ``date=YYYY-MM-DD`` for former days. */
  commissionDay: (params) => api.get('/payroll/me/commission-day/', { params }),
  myPayslips: (params) => api.get('/payroll/me/payslips/', { params }),
  myPayslipPdf: (id) =>
    api.get(`/payroll/me/payslips/${id}/pdf/`, { responseType: 'blob' }),
  yearReport: (params) => api.get('/payroll/reports/year/', { params }),
};

export const variantsAPI = {
  list: (params) => api.get('/products/variants/', { params }),
  get: (id) => api.get(`/products/variants/${id}/`),
  create: (data) => api.post('/products/variants/', data),
  update: (id, data) => api.patch(`/products/variants/${id}/`, data),
  delete: (id, data) => api.delete(`/products/variants/${id}/`, { data: data || {} }),
  /**
   * Active and inactive sizes for one product.
   * `page_size` is 200, the API cap, so a newly added size is not dropped
   * by the default page of 10.
   * @param {number} productId Product id, 1–2^31-1.
   * @returns {Promise} Variant rows, at most 200.
   */
  getByProduct: (productId) =>
    api.get(`/products/variants/?product=${productId}&page_size=200`),
};

export const salesAPI = {
  list: (params) => api.get('/sales/', { params }),
  /** Today/month totals for dashboard (sales.view — no reports.view required). */
  dashboardSummary: () => api.get('/sales/dashboard-summary/'),
  /** On-click Sales history totals for the selected period / filters (managers). */
  historySummary: (params) => api.get('/sales/history-summary/', { params }),
  get: (id) => api.get(`/sales/${id}/`),
  openForCorrection: (id) => api.post(`/sales/${id}/open-for-correction/`),
  /**
   * Create a POS sale. Sends Idempotency-Key so timeout retries do not duplicate.
   * @param {object|FormData} data Sale payload.
   * @param {{ idempotencyKey?: string }} [opts] Reuse key on retry of the same body.
   */
  create: (data, opts = {}) => {
    const { headers } = withIdempotency(opts.idempotencyKey);
    return api.post('/sales/', data, { headers });
  },
  receipt: (id) => api.get(`/sales/${id}/receipt/`),
  complete: (id, data) => api.post(`/sales/${id}/complete/`, data || {}),
  rejectComplete: (id, data) => api.post(`/sales/${id}/reject-complete/`, data),
  /** Permanently remove a returned-for-correction sale (admin confirm). */
  discardReturned: (id, data) => api.post(`/sales/${id}/discard-returned/`, data),
  /** Register draft invoice (holding) — synced as items are added */
  activeHolding: () => api.get('/sales/active-holding/'),
  /**
   * Upsert a holding draft. Idempotent when the same key is retried.
   * @param {object} data Holding payload.
   * @param {{ idempotencyKey?: string }} [opts]
   */
  saveHolding: (data, opts = {}) => {
    const { headers } = withIdempotency(opts.idempotencyKey);
    return api.post('/sales/holding/', data, { headers });
  },
  /**
   * Checkout a holding. Reuse idempotencyKey across timeout retries.
   * @param {number|string} id Holding sale id.
   * @param {object|FormData} data Checkout tender payload.
   * @param {{ idempotencyKey?: string }} [opts]
   */
  checkout: (id, data, opts = {}) => {
    const { headers } = withIdempotency(opts.idempotencyKey);
    return api.post(`/sales/${id}/checkout/`, data, { headers });
  },
  cancelHolding: (id) => api.post(`/sales/${id}/cancel-holding/`),
  refund: (id, data) => api.post(`/sales/${id}/refund/`, data),
  rollback: (id, data) => api.post(`/sales/${id}/rollback/`, data),
  unvoid: (id, data) => api.post(`/sales/${id}/unvoid/`, data || {}),
  correctDate: (id, data) => api.post(`/sales/${id}/correct-date/`, data),
  /**
   * Move one completed sale onto another customer.
   * @param {number} id Sale id, 1–2^31-1.
   * @param {{ customer_id: number, send_sms?: boolean, reason?: string }} data
   */
  transferCustomer: (id, data) => api.post(`/sales/${id}/transfer-customer/`, data),
  /**
   * Active staff names for moving a sale. At most 20. No phone numbers.
   * @param {string} [q] Name, 0–80 characters.
   */
  staffChoices: (q = '') => api.get('/sales/staff/', { params: q ? { q } : {} }),
  /**
   * Move one completed sale to another salesperson. Admin only.
   * @param {number} id Sale id, 1–2^31-1.
   * @param {{ user_id: number, reason?: string }} data
   */
  transferStaff: (id, data) => api.post(`/sales/${id}/transfer-staff/`, data),
  backfill: (data, photoFile) => {
    if (photoFile) {
      const body = new FormData();
      Object.entries(data).forEach(([key, value]) => {
        if (value === null || value === undefined) return;
        if (key === 'items') {
          body.append(key, JSON.stringify(value));
        } else if (typeof value === 'boolean') {
          body.append(key, value ? 'true' : 'false');
        } else {
          body.append(key, value);
        }
      });
      body.append('backfill_receipt_photo', photoFile);
      return api.post('/sales/backfill/', body, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
    }
    return api.post('/sales/backfill/', data);
  },
  backfillPreflight: (data) => api.post('/sales/backfill-preflight/', data),
  backfillImportCsv: (file, options = {}) => {
    const body = new FormData();
    body.append('file', file);
    if (options.acknowledge_stock_warnings) {
      body.append('acknowledge_stock_warnings', 'true');
    }
    return api.post('/sales/backfill-import-csv/', body, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },
  backfillImportTemplate: () =>
    api.get('/sales/backfill-import-template/', { responseType: 'blob' }),
  daily: (params) => api.get('/sales/daily/', { params }),
  sellers: () => api.get('/sales/sellers/'),
  dailyCustomer: (customerId, params) =>
    api.get(`/sales/daily/customer/${customerId}/`, { params }),
};

export const customersAPI = {
  list: (params) => api.get('/sales/customers/', { params }),
  callBook: (params) => api.get('/sales/call-book/', { params }),
  markCall: (customerId, data) => api.post(`/sales/call-book/${customerId}/mark/`, data),
  holdCall: (customerId) => api.post(`/sales/call-book/${customerId}/hold/`, {}),
  callBookPlan: () => api.get('/sales/call-book/plan/'),
  saveCallBookPlan: (data) => api.put('/sales/call-book/plan/', data),
  callBookDayLog: (params) => api.get('/sales/call-book/day-log/', { params }),
  get: (id) => api.get(`/sales/customers/${id}/`),
  /** Lifetime profile: standing, orders, debt/payment trail. */
  detail: (id, params) => api.get(`/sales/customers/${id}/detail/`, { params }),
  kenyaLocations: () => api.get('/sales/customers/kenya-locations/'),
  /**
   * Create a customer. Idempotency-Key prevents duplicate rows on timeout retry.
   * @param {object} data Customer payload.
   * @param {{ idempotencyKey?: string }} [opts]
   */
  create: (data, opts = {}) => {
    const { headers } = withIdempotency(opts.idempotencyKey);
    return api.post('/sales/customers/', data, { headers });
  },
  update: (id, data) => api.put(`/sales/customers/${id}/`, data),
  delete: (id) => api.delete(`/sales/customers/${id}/`),
  walletTransactions: (id, params) =>
    api.get(`/sales/customers/${id}/wallet-transactions/`, { params }),
  receiveWalletPayment: (id, data) =>
    data instanceof FormData
      ? api.post(`/sales/customers/${id}/receive-wallet-payment/`, data, {
          headers: { 'Content-Type': 'multipart/form-data' },
        })
      : api.post(`/sales/customers/${id}/receive-wallet-payment/`, data),
  /** Full debt-collection payment detail (proof, payer, till/bank, allocations). */
  walletSettlementDetail: (txnId) =>
    api.get(`/sales/customers/wallet-settlements/${txnId}/`),
  /** Admin-only: correct cash collected on a posted debt settlement. */
  correctWalletSettlementAmount: (txnId, data) =>
    api.patch(`/sales/customers/wallet-settlements/${txnId}/amount/`, data),
  /**
   * Move a posted debt repayment onto another customer.
   * @param {number} txnId Settlement id, 1–2^31-1.
   * @param {{ customer_id: number, move_sales?: boolean, reason?: string }} data
   */
  transferWalletSettlementCustomer: (txnId, data) =>
    api.post(`/sales/customers/wallet-settlements/${txnId}/transfer-customer/`, data),
  debtSummary: () => api.get('/sales/customers/debt-summary/', { timeout: 30000 }),
  debtors: (params) => api.get('/sales/customers/debtors/', { params, timeout: 30000 }),
  debtorCount: () => api.get('/sales/customers/debtor-count/'),
  debtCollections: (params) => api.get('/sales/customers/debt-collections/', { params }),
  paymentsTrail: (params) =>
    api.get('/sales/customers/payments-trail/', { params, timeout: 30000 }),
  paymentsTrailSummary: (params) =>
    api.get('/sales/customers/payments-trail/summary/', { params, timeout: 30000 }),
  /**
   * Download Payments trail Excel for the given filters.
   * @param {{ date_from?: string, date_to?: string, kind?: string, search?: string }} params
   */
  paymentsTrailExport: async (params = {}) => {
    const query = new URLSearchParams();
    Object.entries({ ...params, format: 'xlsx' }).forEach(([key, value]) => {
      if (value === undefined || value === null || value === '') return;
      query.set(key, String(value));
    });
    const qs = query.toString();
    const path = `/sales/customers/payments-trail/export/${qs ? `?${qs}` : ''}`;
    const day = params.date_to || params.date_from || 'range';
    const filename = buildPdfFilename('payments-trail', day, 'xlsx');
    await downloadAuthenticatedFile(api, path, filename, {
      emptyMessage: 'The Excel file was empty',
      failedMessage: 'Could not download payments Excel',
      onDownloaded: (response) => {
        const truncated = response.headers?.['x-export-truncated'];
        if (truncated !== '1' && String(truncated || '').toLowerCase() !== 'true') {
          return;
        }
        const total = response.headers?.['x-export-total-count'];
        toast.warning(
          total
            ? `Excel includes a subset of payments (${total} match these filters). Narrow the date range if needed.`
            : 'Excel includes a subset of payments. Narrow the date range to export everything.'
        );
      },
    });
    return filename;
  },
};

export const messagingAPI = {
  listTemplates: () => api.get('/messaging/templates/'),
  getTemplate: (key) => api.get(`/messaging/templates/${key}/`),
  saveTemplate: (key, body) => api.patch(`/messaging/templates/${key}/`, { body }),
  resetTemplate: (key) => api.delete(`/messaging/templates/${key}/`),
  debtReminderTemplate: () => api.get('/messaging/reminders/debt/template/'),
  saveDebtReminderTemplate: (body) =>
    api.patch('/messaging/reminders/debt/template/', { body }),
  debtReminderPreview: (data) =>
    data
      ? api.post('/messaging/reminders/debt/preview/', data)
      : api.get('/messaging/reminders/debt/preview/'),
  debtReminderSend: (data) => api.post('/messaging/reminders/debt/send/', data),
  customerWeekPreview: (data) =>
    data
      ? api.post('/messaging/promos/customer-week/preview/', data)
      : api.get('/messaging/promos/customer-week/preview/'),
  customerWeekSend: (data) =>
    api.post('/messaging/promos/customer-week/send/', data),
  blastPreview: (data) => api.post('/messaging/blast/preview/', data),
  blastSend: (data) => api.post('/messaging/blast/send/', data),
};

export const invoicesAPI = {
  list: (params) => api.get('/sales/invoices/', { params }),
  get: (id) => api.get(`/sales/invoices/${id}/`),
  create: (data) => api.post('/sales/invoices/', data),
  update: (id, data) => api.put(`/sales/invoices/${id}/`, data),
  delete: (id) => api.delete(`/sales/invoices/${id}/`),
  send: (id) => api.post(`/sales/invoices/${id}/send/`),
  statistics: (id) => api.get(`/sales/invoices/${id}/statistics/`),
  downloadPDF: (id, invoiceNumber) =>
    downloadAuthenticatedPdf(
      api,
      `/sales/invoices/${id}/download_pdf/`,
      buildPdfFilename('Invoice', invoiceNumber || id),
    ),
};

export const paymentsAPI = {
  list: (params) => api.get('/sales/payments/', { params }),
  get: (id) => api.get(`/sales/payments/${id}/`),
  create: (data) => api.post('/sales/payments/', data),
  update: (id, data) => api.put(`/sales/payments/${id}/`, data),
  delete: (id) => api.delete(`/sales/payments/${id}/`),
};

export const paymentIntentsAPI = {
  create: (data) => api.post('/payments/intents/', data),
  get: (id) => api.get(`/payments/intents/${id}/`),
  stk: (id) => api.post(`/payments/intents/${id}/stk/`),
  query: (id) => api.post(`/payments/intents/${id}/query/`),
};

export const inventoryAPI = {
  list: (params) => api.get('/inventory/', { params }),
  get: (id) => api.get(`/inventory/${id}/`),
  adjust: (data) => api.post('/inventory/adjust/', data),
  purchase: (data) => api.post('/inventory/purchase/', data),
  pendingPrices: (productId, variantId) => api.get('/inventory/pending-prices/', {
    params: {
      product_id: productId,
      ...(variantId ? { variant_id: variantId } : {}),
    },
  }),
  setSalePrice: (data) => api.post('/inventory/set-sale-price/', data),
  setLayerCost: (data) => api.post('/inventory/set-layer-cost/', data),
  setOnHand: (data) => api.post('/inventory/set-on-hand/', data),
  transfer: (data) => api.post('/inventory/transfer/', data),
  undo: (id) => api.post(`/inventory/${id}/undo/`),
  bulkAdjust: (data) => api.post('/inventory/bulk_adjust/', data),
  lowStock: () => api.get('/inventory/low_stock/'),
  outOfStock: () => api.get('/inventory/out_of_stock/'),
  needsReorder: () => api.get('/inventory/needs_reorder/'),
  report: () => api.get('/inventory/report/'),
  movementsByType: (params) => api.get('/inventory/movements_by_type/', { params }),
  productHistory: (productId, params = {}) =>
    api.get('/inventory/product_history/', {
      params: { product_id: productId, ...params },
    }),
  checkpoints: (params) => api.get('/inventory/checkpoints/', { params }),
  checkpoint: (id) => api.get(`/inventory/checkpoints/${id}/`),
  openCheckpoint: (data) => api.post('/inventory/checkpoints/open/', data),
  countCheckpointLine: (checkpointId, lineId, data) =>
    api.post(`/inventory/checkpoints/${checkpointId}/lines/${lineId}/count/`, data),
  countCheckpointAll: (checkpointId, data) =>
    api.post(`/inventory/checkpoints/${checkpointId}/count-all/`, data),
  closeCheckpoint: (id) => api.post(`/inventory/checkpoints/${id}/close/`),
  cancelCheckpoint: (id) => api.post(`/inventory/checkpoints/${id}/cancel/`),
  checkpointBaselines: () => api.get('/inventory/checkpoints/baselines/'),
  blockedCheckpointProducts: () => api.get('/inventory/checkpoints/blocked-products/'),
};

export const storeAPI = {
  stock: (params) => api.get('/store/stock/', { params }),
  catalog: (params) => api.get('/store/catalog/', { params }),
  receive: (data) => api.post('/store/receive/', data),
  adjust: (data) => api.post('/store/adjust/', data),
  transfers: (params) => api.get('/store/transfers/', { params }),
  transfer: (id) => api.get(`/store/${id}/`),
  requestGoods: (data) => api.post('/store/request/', data),
  send: (data) => api.post('/store/send/', data),
  startReturn: (data) => api.post('/store/return/', data),
  storeCount: (id, data) => api.post(`/store/${id}/store-count/`, data),
  storeApprove: (id) => api.post(`/store/${id}/store-approve/`),
  shopCount: (id, data) => api.post(`/store/${id}/shop-count/`, data),
  shopConfirm: (id) => api.post(`/store/${id}/shop-confirm/`),
  shopCountOut: (id, data) => api.post(`/store/${id}/shop-count-out/`, data),
  shopConfirmOut: (id) => api.post(`/store/${id}/shop-confirm-out/`),
  storeCountIn: (id, data) => api.post(`/store/${id}/store-count-in/`, data),
  storeConfirmIn: (id) => api.post(`/store/${id}/store-confirm-in/`),
  settle: (id, data) => api.post(`/store/${id}/settle/`, data || {}),
  report: () => api.get('/store/report/'),
};

export const authAPI = {
  login: (credentials) => api.post('/accounts/auth/login/', credentials),
  logout: (refreshToken) => api.post('/accounts/auth/logout/', { refresh: refreshToken }),
  me: () => api.get('/accounts/auth/me/'),
  refreshToken: (refreshToken) => api.post('/token/refresh/', { refresh: refreshToken }),
};

export const reportsAPI = {
  dashboard: () => api.get('/reports/dashboard/'),
  sales: (params) => api.get('/reports/sales/', { params }),
  purchase: (params) => api.get('/reports/purchase/', { params }),
  products: (params) => api.get('/reports/products/', { params }),
  inventory: () => api.get('/reports/inventory/'),
  invoice: (params) => api.get('/reports/invoice/', { params }),
  supplier: (params) => api.get('/reports/supplier/', { params }),
  customer: (params) => api.get('/reports/customer/', { params }),
  expense: (params) => api.get('/reports/expense/', { params }),
  income: (params) => api.get('/reports/income/', { params }),
  tax: (params) => api.get('/reports/tax/', { params }),
  profitLoss: (params) => api.get('/reports/profit_loss/', { params }),
  tradingProfit: (params) => api.get('/reports/trading_profit/', { params }),
  tradingProfitCogs: (params) => api.get('/reports/trading_profit/cogs/', { params }),
  tradingProfitBreakdown: (params) =>
    api.get('/reports/trading_profit/breakdown/', { params }),
  annual: (params) => api.get('/reports/annual/', { params }),
  // New operational tiles for the redesigned Reports hub. Each accepts a
  // ?period=today|week|month query param.
  salesOverview: (params) => api.get('/reports/sales_overview/', { params }),
  topProducts: (params) => api.get('/reports/top_products/', { params }),
  productTrends: (params) => api.get('/reports/product-trends/', { params }),
  cashAndPayments: (params) => api.get('/reports/cash_and_payments/', { params }),
  inventoryHealth: (params) => api.get('/reports/inventory_health/', { params }),
  stockValuation: (params) => api.get('/reports/stock_valuation/', { params }),
  customerOutstanding: (params) => api.get('/reports/customer_outstanding/', { params }),
  salesByPerson: (params) => api.get('/reports/sales_by_person/', { params }),
  salesByPersonCsv: (params) =>
    api.get('/reports/sales_by_person/', {
      params: { ...params, format: 'csv' },
      responseType: 'blob',
    }),
  exportFile: (slug, params, format) =>
    downloadReportExport(api, { slug, params, format }),
};

// Audit log — super-admin only on the backend (IsSuperAdmin).
export const auditLogAPI = {
  list: (params) => api.get('/accounts/audit-logs/', { params }),
  get: (id) => api.get(`/accounts/audit-logs/${id}/`),
  facets: (params) => api.get('/accounts/audit-logs/facets/', { params }),
};

export const pendingChangesAPI = {
  list: (params) => api.get('/approvals/pending-changes/', { params }),
  pending: (params) => api.get('/approvals/pending-changes/pending/', { params }),
  pendingCount: (params) =>
    api.get('/approvals/pending-changes/pending-count/', { params }),
  mySubmissions: (params) => api.get('/approvals/pending-changes/my-submissions/', { params }),
  myDecisions: (params) => api.get('/approvals/pending-changes/my-decisions/', { params }),
  decisionPeople: () => api.get('/approvals/pending-changes/decision-people/'),
  get: (id) => api.get(`/approvals/pending-changes/${id}/`),
  approve: (id, data = {}) => api.post(`/approvals/pending-changes/${id}/approve/`, data),
  reject: (id, data) => api.post(`/approvals/pending-changes/${id}/reject/`, data),
  resubmit: (id, data = {}) => api.post(`/approvals/pending-changes/${id}/resubmit/`, data),
};

export const barcodesAPI = {
  generate: (params) => api.get('/barcodes/generate', { params }),
  image: (params) => {
    return api.get('/barcodes/image', { params, responseType: 'blob' });
  },
  generateMissing: (data) => api.post('/barcodes/generate_missing/', data),
  printLabels: (data, config = {}) => api.post('/barcodes/print_labels/', data, config),
};

export const expensesAPI = {
  list: (params) => api.get('/expenses/', { params }),
  get: (id) => api.get(`/expenses/${id}/`),
  create: (data) =>
    api.post(
      '/expenses/',
      data,
      data instanceof FormData
        ? { headers: { 'Content-Type': 'multipart/form-data' } }
        : undefined
    ),
  update: (id, data) =>
    api.put(
      `/expenses/${id}/`,
      data,
      data instanceof FormData
        ? { headers: { 'Content-Type': 'multipart/form-data' } }
        : undefined
    ),
  delete: (id) => api.delete(`/expenses/${id}/`),
  void: (id, data) => api.post(`/expenses/${id}/void/`, data),
  approve: (id) => api.post(`/expenses/${id}/approve/`),
  reject: (id, data) => api.post(`/expenses/${id}/reject/`, data),
  claim: (data) => api.post('/expenses/claims/', data),
  decideClaim: (id, data) => api.post(`/expenses/${id}/decide-claim/`, data),
  redo: (id, data) => api.post(`/expenses/${id}/redo/`, data),
  resubmit: (id) => api.post(`/expenses/${id}/resubmit/`),
  statistics: (params) => api.get('/expenses/statistics/', { params }),
  categories: {
    list: (params) => api.get('/expenses/categories/', { params }),
    get: (id) => api.get(`/expenses/categories/${id}/`),
    create: (data) => api.post('/expenses/categories/', data),
    update: (id, data) => api.put(`/expenses/categories/${id}/`, data),
    delete: (id) => api.delete(`/expenses/categories/${id}/`),
  },
};

export const accountingAPI = {
  accounts: {
    list: (params) => api.get('/accounting/accounts/', { params }),
    get: (id) => api.get(`/accounting/accounts/${id}/`),
    create: (data) => api.post('/accounting/accounts/', data),
    update: (id, data) => api.put(`/accounting/accounts/${id}/`, data),
    delete: (id) => api.delete(`/accounting/accounts/${id}/`),
    updateBalance: (id) => api.post(`/accounting/accounts/${id}/update_balance/`),
  },
  accountTypes: {
    list: () => api.get('/accounting/account-types/'),
    get: (id) => api.get(`/accounting/account-types/${id}/`),
  },
  journalEntries: {
    list: (params) => api.get('/accounting/journal-entries/', { params }),
    get: (id) => api.get(`/accounting/journal-entries/${id}/`),
    create: (data) => api.post('/accounting/journal-entries/', data),
  },
  transactions: {
    list: (params) => api.get('/accounting/transactions/', { params }),
    get: (id) => api.get(`/accounting/transactions/${id}/`),
    create: (data) => api.post('/accounting/transactions/', data),
    reverse: (id, data) => api.post(`/accounting/transactions/${id}/reverse/`, data),
  },
  reports: {
    balanceSheet: (params) => api.get('/accounting/reports/balance_sheet/', { params }),
    incomeStatement: (params) => api.get('/accounting/reports/income_statement/', { params }),
    trialBalance: (params) => api.get('/accounting/reports/trial_balance/', { params }),
    generalLedger: (params) => api.get('/accounting/reports/general_ledger/', { params }),
    cashFlow: (params) => api.get('/accounting/reports/cash_flow/', { params }),
    accountStatement: (params) => api.get('/accounting/reports/account_statement/', { params }),
    downloadBalanceSheet: (params) => {
      const queryString = new URLSearchParams({ ...params, format: 'pdf' }).toString();
      const date = params.date || new Date().toISOString().split('T')[0];
      return downloadAuthenticatedPdf(
        api,
        `/accounting/reports/balance_sheet/?${queryString}`,
        buildPdfFilename('BalanceSheet', date),
      );
    },
    downloadIncomeStatement: (params) => {
      const queryString = new URLSearchParams({ ...params, format: 'pdf' }).toString();
      const dateFrom = params.date_from || new Date().toISOString().split('T')[0];
      const dateTo = params.date_to || new Date().toISOString().split('T')[0];
      return downloadAuthenticatedPdf(
        api,
        `/accounting/reports/income_statement/?${queryString}`,
        buildPdfFilename('IncomeStatement', `${dateFrom}_to_${dateTo}`),
      );
    },
    downloadTrialBalance: (params) => {
      const queryString = new URLSearchParams({ ...params, format: 'pdf' }).toString();
      const date = params.date || new Date().toISOString().split('T')[0];
      return downloadAuthenticatedPdf(
        api,
        `/accounting/reports/trial_balance/?${queryString}`,
        buildPdfFilename('TrialBalance', date),
      );
    },
  },
};

export const incomeAPI = {
  list: (params) => api.get('/income/', { params }),
  get: (id) => api.get(`/income/${id}/`),
  create: (data) => api.post('/income/', data),
  update: (id, data) => api.put(`/income/${id}/`, data),
  delete: (id) => api.delete(`/income/${id}/`),
  void: (id, data) => api.post(`/income/${id}/void/`, data),
  approve: (id) => api.post(`/income/${id}/approve/`),
  reject: (id, data) => api.post(`/income/${id}/reject/`, data),
  resubmit: (id) => api.post(`/income/${id}/resubmit/`),
  statistics: () => api.get('/income/statistics/'),
  categories: {
    list: (params) => api.get('/income/categories/', { params }),
    get: (id) => api.get(`/income/categories/${id}/`),
    create: (data) => api.post('/income/categories/', data),
    update: (id, data) => api.put(`/income/categories/${id}/`, data),
    delete: (id) => api.delete(`/income/categories/${id}/`),
  },
};

export const bankAccountsAPI = {
  accounts: {
    list: (params) => api.get('/bank-accounts/accounts/', { params }),
    get: (id) => api.get(`/bank-accounts/accounts/${id}/`),
    create: (data) => api.post('/bank-accounts/accounts/', data),
    update: (id, data) => api.put(`/bank-accounts/accounts/${id}/`, data),
    delete: (id) => api.delete(`/bank-accounts/accounts/${id}/`),
    updateBalance: (id) => api.post(`/bank-accounts/accounts/${id}/update_balance/`),
  },
  transactions: {
    list: (params) => api.get('/bank-accounts/transactions/', { params }),
    get: (id) => api.get(`/bank-accounts/transactions/${id}/`),
    create: (data) => api.post('/bank-accounts/transactions/', data),
    update: (id, data) => api.put(`/bank-accounts/transactions/${id}/`, data),
    delete: (id) => api.delete(`/bank-accounts/transactions/${id}/`),
  },
};

export const transfersAPI = {
  list: (params) => api.get('/transfers/', { params }),
  get: (id) => api.get(`/transfers/${id}/`),
  create: (data) => api.post('/transfers/', data),
  update: (id, data) => api.put(`/transfers/${id}/`, data),
  delete: (id) => api.delete(`/transfers/${id}/`),
  approve: (id) => api.post(`/transfers/${id}/approve/`),
  reject: (id, data) => api.post(`/transfers/${id}/reject/`, data),
  resubmit: (id) => api.post(`/transfers/${id}/resubmit/`),
  statistics: () => api.get('/transfers/statistics/'),
};

export const installAPI = {
  status: () => api.get('/settings/setup-status/', { timeout: 20000 }),
  branding: () => api.get('/settings/branding/', { timeout: 10000 }),
  freshInstall: (data) => api.post('/settings/fresh-install/', data),
};

export const modulesAPI = {
  list: () => api.get('/settings/modules/'),
  get: (id) => api.get(`/settings/modules/${id}/`),
  update: (id, data) => api.put(`/settings/modules/${id}/`, data),
  patch: (id, data) => api.patch(`/settings/modules/${id}/`, data),
  applyPreset: (presetId) =>
    api.post('/settings/modules/apply-preset/', { preset_id: presetId }),
};

export const tenantsAPI = {
  list: (params) => api.get('/settings/tenants/', { params }),
  get: (id) => api.get(`/settings/tenants/${id}/`),
  create: (data) => api.post('/settings/tenants/', data),
  update: (id, data) => api.put(`/settings/tenants/${id}/`, data),
  delete: (id) => api.delete(`/settings/tenants/${id}/`),
  active: () => api.get('/settings/tenants/active/'),
  setCurrent: (id) => api.post(`/settings/tenants/${id}/set_current/`),
  clearCurrent: () => api.post('/settings/tenants/clear_current/'),
};

export const branchesAPI = {
  list: (params) => api.get('/settings/branches/', { params }),
  get: (id) => api.get(`/settings/branches/${id}/`),
  create: (data) => api.post('/settings/branches/', data),
  update: (id, data) => api.put(`/settings/branches/${id}/`, data),
  delete: (id) => api.delete(`/settings/branches/${id}/`),
  active: () => api.get('/settings/branches/active/'),
  headquarters: () => api.get('/settings/branches/headquarters/'),
  setCurrent: (id) => api.post(`/settings/branches/${id}/set_current/`),
  clearCurrent: () => api.post('/settings/branches/clear_current/'),
};

export const moduleFeaturesAPI = {
  list: (params) => api.get('/settings/module-features/', { params }),
  get: (id) => api.get(`/settings/module-features/${id}/`),
  update: (id, data) => api.put(`/settings/module-features/${id}/`, data),
  patch: (id, data) => api.patch(`/settings/module-features/${id}/`, data),
};

export const storeSettingsAPI = {
  get: () => api.get('/settings/store-settings/'),
  update: (data) => {
    if (data instanceof FormData) {
      return api.patch('/settings/store-settings/', data, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
    }
    return api.patch('/settings/store-settings/', data);
  },
};

/** Per-module feature flags: GET/PATCH /api/settings/{module}/ */
export const moduleSettingsAPI = {
  get: (module) => api.get(`/settings/${module}/`),
  patch: (module, data) => api.patch(`/settings/${module}/`, data),
};

export const usersAPI = {
  list: (params) => api.get('/accounts/users/', { params }),
  get: (id) => api.get(`/accounts/users/${id}/`),
  create: (data) => api.post('/accounts/users/', data),
  update: (id, data) => api.put(`/accounts/users/${id}/`, data),
  delete: (id) => api.delete(`/accounts/users/${id}/`),
  search: (query) => api.get('/accounts/users/search/', { params: { q: query } }),
  assignRole: (id, roleId) => api.post(`/accounts/users/${id}/assign_role/`, { role_id: roleId }),
  changePassword: (id, newPassword) => api.post(`/accounts/users/${id}/change_password/`, { new_password: newPassword }),
};

export const rolesAPI = {
  list: (params) => api.get('/accounts/roles/', { params }),
  get: (id) => api.get(`/accounts/roles/${id}/`),
  create: (data) => api.post('/accounts/roles/', data),
  update: (id, data) => api.put(`/accounts/roles/${id}/`, data),
  delete: (id) => api.delete(`/accounts/roles/${id}/`),
  assignPermissions: (id, permissionIds) => api.post(`/accounts/roles/${id}/assign_permissions/`, { permission_ids: permissionIds }),
  users: (id) => api.get(`/accounts/roles/${id}/users/`),
};

export const permissionsAPI = {
  list: (params) => api.get('/accounts/permissions/', { params }),
  get: (id) => api.get(`/accounts/permissions/${id}/`),
  byModule: () => api.get('/accounts/permissions/by_module/'),
  byDomain: () => api.get('/accounts/permissions/by_domain/'),
};

/**
 * One-day leave and sick-day HTTP helpers.
 *
 * ``updateNote`` patches a decided manager note (0–1000 characters). A declined
 * day still needs a non-blank note. Status is not changed.
 */
export const leaveAPI = {
  list: (params) => api.get('/employees/leave-requests/', { params }),
  create: (data) => api.post('/employees/leave-requests/', data),
  decide: (id, data) => api.post(`/employees/leave-requests/${id}/decide/`, data),
  updateNote: (id, data) => api.patch(`/employees/leave-requests/${id}/note/`, data),
  allowance: () => api.get('/employees/leave-allowance/'),
  saveAllowance: (data) => api.patch('/employees/leave-allowance/', data),
  coverage: (params) => api.get('/employees/leave-coverage/', { params }),
};

export const fieldLoadsAPI = {
  list: () => api.get('/agents/field-loads/'),
  agents: () => api.get('/agents/field-loads/agents/'),
  create: (data) => api.post('/agents/field-loads/', data),
  approveIssue: (id) => api.post(`/agents/field-loads/${id}/approve-issue/`, {}),
  declineIssue: (id, data) => api.post(`/agents/field-loads/${id}/decline-issue/`, data || {}),
  reviseIssue: (id, data) => api.post(`/agents/field-loads/${id}/revise-issue/`, data),
  get: (id) => api.get(`/agents/field-loads/${id}/`),
  addLine: (id, data) => api.post(`/agents/field-loads/${id}/lines/`, data),
  sell: (id, data) => api.post(`/agents/field-loads/${id}/sell/`, data),
  returnCount: (id, data) => api.post(`/agents/field-loads/${id}/return/`, data),
  accept: (id, data) => api.post(`/agents/field-loads/${id}/accept/`, data),
  reject: (id, data) => api.post(`/agents/field-loads/${id}/reject/`, data),
};

export const dispatchAPI = {
  list: (params) => api.get('/dispatch/field-orders/', { params }),
  get: (id) => api.get(`/dispatch/field-orders/${id}/`),
  queue: () => api.get('/dispatch/queue/'),
  drivers: () => api.get('/dispatch/drivers/'),
  createDriver: (data) => api.post('/dispatch/drivers/', data),
  pack: (id) => api.post(`/dispatch/field-orders/${id}/pack/`),
  assign: (id, data) => api.post(`/dispatch/field-orders/${id}/assign/`, data),
};

/** Planned delivery maps (polyline + pins). Live GPS is not in this API. */
export const deliveryAPI = {
  todayGeometry: () => api.get('/delivery/routes/today/geometry/'),
  staffGeometry: (params) => api.get('/delivery/routes/geometry/', { params }),
  staffRoute: (params) => api.get('/delivery/routes/lookup/', { params }),
  listRoutes: (params) => api.get('/delivery/routes/', { params }),
};

export default api;

