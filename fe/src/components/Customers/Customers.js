import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import {
  Plus,
  Search,
  Users as UsersIcon,
  Mail,
  Phone,
  MapPin,
  Pencil,
  Trash2,
  X,
  Wallet,
  CalendarPlus,
} from 'lucide-react';

import { customersAPI } from '../../services/api';
import { DEFAULT_PAGE_SIZE } from '../../config/pagination';
import { formatCurrency, formatDate } from '../../utils/formatters';
import { getTodayDateString } from '../../utils/debtManagement';
import { toast } from '../../utils/toast';
import ConfirmDialog from '../ConfirmDialog/ConfirmDialog';
import CommitConfirm from '../Shared/CommitConfirm';
import { customerCommitRows } from '../../utils/formCommitSummary';
import { customerDetailPath } from '../../utils/customerDetail';
import CustomerFormDialog from './CustomerFormDialog';
import {
  EMPTY_CUSTOMER_FORM,
  customerFormBackendErrors,
  customerFormFromRecord,
  customerSavePayload,
  validateCustomerForm,
} from '../../utils/customerFormState';
import { applyCustomerFormFieldUpdate } from '../../utils/customerFormFieldUpdate';

import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Badge } from '../ui/badge';
import { Skeleton } from '../ui/skeleton';
import { cn } from '../../lib/cn';
import { PageShell, PageHeader, ListPaginationRail } from '../page';
import { useListOrdering } from '../../hooks/useListOrdering';
import { withListOrdering } from '../../utils/listOrdering';
import { SortableHeadButton } from '../page/ListSortBar';
import { useModuleSettings } from '../../hooks/useModuleSettings';
import { useStoreSettings } from '../../hooks/useStoreSettings';
import { isModuleFeatureEnabled } from '../../utils/moduleFeatures';
import {
  customersShowCustomerCode,
  customersShowOutstandingBalance,
  customersShowWalletBalance,
  customersEnableWalletPayment,
  customersEnableCreate,
  canEditCustomer,
  customersEnableDelete,
  customersShowCustomerType,
  customersShowTaxId,
  customersShowNotes,
  customersShowStatus,
  customerHasLocationPing,
  formatCustomerLocationPing,
  customerMapsUrl,
} from '../../utils/customerDisplay';
import {
  getStoredAuth,
  isFieldSalesFromStorage,
  isManagerOrAdminFromStorage,
} from '../../utils/roleAccess';
import { getWalletCreditAmount, getWalletDebtAmount } from '../../utils/walletDisplay';
import { dispatchNavBadgesRefresh } from '../../utils/navBadges';
import {
  ENGAGEMENT_TIERS,
  BUYER_SEGMENT_FILTERS,
  CUSTOMER_RANK_OPTIONS,
  buyerSegmentLabel,
} from '../../utils/customerIntelligence';
import { CustomerClassificationBadges } from './ClassificationBadge';
import { CustomerWalletBalance } from './CustomerWalletBalance';
import ReceiveWalletPaymentDialog from './ReceiveWalletPaymentDialog';
import SearchableSelect from '../Shared/SearchableSelect';
import {
  kenyaSubCounties,
  kenyaWards,
  useKenyaAdminUnits,
} from '../../hooks/useKenyaAdminUnits';

const LOCATION_ISSUE_LABELS = {
  missing: 'Missing location',
  invalid_county: 'Unknown county',
  invalid_sub_county: 'Sub-county mismatch',
  invalid_ward: 'Ward mismatch',
};

/**
 * Ward · sub-county · county line for the customers directory.
 *
 * @param {object} customer List row from the API.
 * @returns {string} Empty when admin units are blank.
 */
function formatCustomerLocation(customer) {
  const parts = [customer.ward, customer.sub_county, customer.county || customer.city]
    .map((part) => (part || '').trim())
    .filter(Boolean);
  if (parts.length === 0) return '';
  // Prefer ward · sub-county · county when all present; drop duplicates.
  return [...new Set(parts)].join(' · ');
}

const Customers = () => {
  const navigate = useNavigate();
  const { settings: customerModuleSettings } = useModuleSettings('customers');
  const { settings: storeSettings } = useStoreSettings();
  const locationFiltersEnabled = isModuleFeatureEnabled(
    'customers',
    'location_filters',
    true,
  );

  const { permissions } = getStoredAuth();
  const showCustomerCode = customersShowCustomerCode(customerModuleSettings);
  const showOutstanding = customersShowOutstandingBalance(customerModuleSettings);
  const showWallet = customersShowWalletBalance(customerModuleSettings);
  const canRecordWalletPayment = customersEnableWalletPayment(customerModuleSettings);
  const canCreate = customersEnableCreate(customerModuleSettings);
  const canEdit = canEditCustomer(customerModuleSettings, permissions, {
    isManagerOrAdmin: isManagerOrAdminFromStorage(),
  });
  const canDelete = customersEnableDelete(customerModuleSettings);
  const showCustomerType = customersShowCustomerType(customerModuleSettings);
  const showTaxId = customersShowTaxId(customerModuleSettings);
  const showNotes = customersShowNotes(customerModuleSettings);
  const showStatus = customersShowStatus(customerModuleSettings, storeSettings);

  // --- Data ---
  const [customers, setCustomers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearch = useDebouncedValue(searchQuery);
  const [addedOn, setAddedOn] = useState('');
  const [engagementTier, setEngagementTier] = useState('');
  const [buyerSegment, setBuyerSegment] = useState('');
  const [filterCounty, setFilterCounty] = useState('');
  const [filterSubCounty, setFilterSubCounty] = useState('');
  const [filterWard, setFilterWard] = useState('');
  /** '' | 'valid' | 'invalid' — catalog match quality before drilling by level */
  const [locationStatus, setLocationStatus] = useState('');
  /** '' | 'wallet_debt' | 'wallet_credit' | 'invoice' — summary card filter */
  const [balanceFilter, setBalanceFilter] = useState('');
  const [balanceSummary, setBalanceSummary] = useState(null);
  const { counties: kenyaCounties, loading: kenyaLoading } = useKenyaAdminUnits();
  const todayStr = getTodayDateString();
  const needsLocationFix = locationStatus === 'invalid';
  const locationOkOnly = locationStatus === 'valid';

  const countyFilterOptions = useMemo(
    () =>
      Object.keys(kenyaCounties)
        .sort((a, b) => a.localeCompare(b))
        .map((name) => ({ value: name, label: name })),
    [kenyaCounties]
  );
  const subCountyFilterOptions = useMemo(
    () =>
      kenyaSubCounties(kenyaCounties, filterCounty).map((name) => ({
        value: name,
        label: name,
      })),
    [kenyaCounties, filterCounty]
  );
  const wardFilterOptions = useMemo(
    () =>
      kenyaWards(kenyaCounties, filterCounty, filterSubCounty).map((name) => ({
        value: name,
        label: name,
      })),
    [kenyaCounties, filterCounty, filterSubCounty]
  );

  // --- Editor / delete confirm state ---
  const [showModal, setShowModal] = useState(false);
  const [editingCustomer, setEditingCustomer] = useState(null);
  const [formData, setFormData] = useState(EMPTY_CUSTOMER_FORM);
  const [formErrors, setFormErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [showCommitConfirm, setShowCommitConfirm] = useState(false);

  const [pendingDelete, setPendingDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [walletPaymentCustomer, setWalletPaymentCustomer] = useState(null);
  const [pagination, setPagination] = useState({
    page: 1,
    page_size: DEFAULT_PAGE_SIZE,
    count: 0,
  });
  const { ordering, setOrdering } = useListOrdering();

  // --- Data loading (debounced search) ---
  const loadCustomers = useCallback(async (signal) => {
    setLoading(true);
    try {
      const params = withListOrdering({
        is_active: 'true',
        page: pagination.page,
        page_size: pagination.page_size,
      }, ordering);
      if (debouncedSearch.trim()) params.search = debouncedSearch.trim();
      if (addedOn) params.created_on = addedOn;
      if (engagementTier) params.engagement_tier = engagementTier;
      if (buyerSegment && engagementTier !== 'prospect') {
        params.buyer_segment = buyerSegment;
      }
      if (locationFiltersEnabled) {
        if (filterCounty) params.county = filterCounty;
        if (filterSubCounty) params.sub_county = filterSubCounty;
        if (filterWard) params.ward = filterWard;
        if (locationStatus === 'invalid' || locationStatus === 'valid') {
          params.location_status = locationStatus;
        }
      }
      if (
        balanceFilter === 'wallet_debt' ||
        balanceFilter === 'wallet_credit' ||
        balanceFilter === 'invoice'
      ) {
        params.balance = balanceFilter;
      }
      const response = await customersAPI.list(params);
      if (signal?.aborted) return;
      const data = response.data.results || response.data || [];
      setCustomers(Array.isArray(data) ? data : []);
      setBalanceSummary(response.data?.balance_summary || null);
      setPagination((prev) => ({
        ...prev,
        count: response.data?.count ?? (Array.isArray(data) ? data.length : 0),
      }));
    } catch (error) {
      if (signal?.aborted) return;
      toast.error('Failed to load customers');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [
    debouncedSearch,
    addedOn,
    engagementTier,
    buyerSegment,
    locationFiltersEnabled,
    filterCounty,
    filterSubCounty,
    filterWard,
    locationStatus,
    balanceFilter,
    pagination.page,
    pagination.page_size,
    ordering,
  ]);

  useEffect(() => {
    setPagination((prev) => (prev.page === 1 ? prev : { ...prev, page: 1 }));
  }, [
    debouncedSearch,
    addedOn,
    engagementTier,
    buyerSegment,
    locationFiltersEnabled,
    filterCounty,
    filterSubCounty,
    filterWard,
    locationStatus,
    balanceFilter,
  ]);

  useEffect(() => {
    if (engagementTier === 'prospect' && buyerSegment) {
      setBuyerSegment('');
    }
  }, [engagementTier, buyerSegment]);

  useEffect(() => {
    const controller = new AbortController();
    loadCustomers(controller.signal);
    return () => controller.abort();
  }, [loadCustomers]);

  // --- Derived ---
  const totals = useMemo(
    () => {
      if (balanceSummary) {
        return {
          count: Number(balanceSummary.count ?? pagination.count) || 0,
          withDebt: Number(balanceSummary.with_invoice) || 0,
          totalOwed: Number(balanceSummary.invoice_outstanding) || 0,
          withWalletDebt: Number(balanceSummary.with_wallet_debt) || 0,
          totalWalletDebt: Number(balanceSummary.total_wallet_debt) || 0,
          withWalletCredit: Number(balanceSummary.with_wallet_credit) || 0,
          totalWalletCredit: Number(balanceSummary.total_wallet_credit) || 0,
        };
      }
      return {
        count: pagination.count,
        withDebt: showOutstanding
          ? customers.filter((c) => (c.total_outstanding || 0) > 0).length
          : 0,
        totalOwed: showOutstanding
          ? customers.reduce((sum, c) => sum + parseFloat(c.total_outstanding || 0), 0)
          : 0,
        withWalletDebt: showWallet
          ? customers.filter((c) => getWalletDebtAmount(c.wallet_balance) > 0).length
          : 0,
        totalWalletDebt: showWallet
          ? customers.reduce((sum, c) => sum + getWalletDebtAmount(c.wallet_balance), 0)
          : 0,
        withWalletCredit: showWallet
          ? customers.filter((c) => getWalletCreditAmount(c.wallet_balance) > 0).length
          : 0,
        totalWalletCredit: showWallet
          ? customers.reduce((sum, c) => sum + getWalletCreditAmount(c.wallet_balance), 0)
          : 0,
      };
    },
    [balanceSummary, customers, pagination.count, showOutstanding, showWallet]
  );

  /**
   * Select a balance card, or clear it when that card is already selected.
   *
   * @param {string} key `wallet_debt`, `wallet_credit`, or `invoice`.
   * @returns {void}
   */
  const toggleBalance = (key) => {
    setBalanceFilter((current) => (current === key ? '' : key));
  };

  const tableColumnCount =
    4 +
    (showOutstanding ? 1 : 0) +
    (showWallet ? 1 : 0) +
    (showStatus ? 1 : 0) +
    (canEdit || canDelete || canRecordWalletPayment ? 1 : 0);

  // --- Editor handlers ---
  const openCreate = () => {
    setEditingCustomer(null);
    setFormData(EMPTY_CUSTOMER_FORM);
    setFormErrors({});
    setShowModal(true);
  };

  const openEdit = async (customer) => {
    setEditingCustomer(customer);
    setFormData(customerFormFromRecord(customer));
    setFormErrors({});
    setShowModal(true);
    try {
      const res = await customersAPI.get(customer.id);
      setFormData(customerFormFromRecord(res.data));
      setEditingCustomer(res.data);
    } catch (_err) {
      // Keep the list row if the full record cannot load (GPS accuracy may be missing).
    }
  };

  const closeModal = () => {
    if (saving) return;
    setShowModal(false);
    setEditingCustomer(null);
    setFormErrors({});
  };

  const updateField = (keyOrPatch, value) => {
    setFormData((prev) => applyCustomerFormFieldUpdate(prev, keyOrPatch, value));
    const keys =
      keyOrPatch != null && typeof keyOrPatch === 'object' && !Array.isArray(keyOrPatch)
        ? Object.keys(keyOrPatch)
        : [keyOrPatch];
    if (keys.some((k) => formErrors[k])) {
      setFormErrors((prev) => {
        const next = { ...prev };
        keys.forEach((k) => {
          delete next[k];
        });
        return next;
      });
    }
  };

  const handleSubmit = async (e) => {
    e?.preventDefault?.();
    // Gender optional until the mobile build with gender is released (then re-enable on create).
    const errors = validateCustomerForm(formData, { requireGender: false });
    setFormErrors(errors);
    if (Object.keys(errors).length > 0) {
      const msg = Object.values(errors)[0];
      toast.error(msg);
      return;
    }

    setShowCommitConfirm(true);
  };

  const confirmCommit = async () => {
    if (saving) return;
    const payload = customerSavePayload(formData);

    setSaving(true);
    try {
      if (editingCustomer) {
        await customersAPI.update(editingCustomer.id, payload);
        toast.success('Duka updated');
      } else {
        await customersAPI.create(payload);
        toast.success('Duka registered');
      }
      setShowCommitConfirm(false);
      setShowModal(false);
      setEditingCustomer(null);
      loadCustomers();
    } catch (error) {
      const data = error.response?.data;
      const backendErrors = customerFormBackendErrors(data);
      if (backendErrors) {
        setFormErrors(backendErrors);
        toast.error(Object.values(backendErrors)[0] || 'Failed to save customer');
      } else {
        const msg =
          data?.error || data?.detail || error.message || 'Failed to save customer';
        setFormErrors({ _form: msg });
        toast.error(msg);
      }
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      await customersAPI.delete(pendingDelete.id);
      toast.success('Customer deleted');
      setPendingDelete(null);
      loadCustomers();
    } catch (error) {
      toast.error(
        'Failed to delete customer: ' +
          (error.response?.data?.error || error.message)
      );
    } finally {
      setDeleting(false);
    }
  };

  return (
    <PageShell>
        <PageHeader
          title="Customers"
          description={
            isFieldSalesFromStorage()
              ? 'Only dukas you registered. Search, update contact details, and collect on customers you onboarded.'
              : 'Classify buyers vs registered-only dukas, track contact details, invoice balances, and POS wallet debt.'
          }
        >
          {canCreate && (
            <Button onClick={openCreate}>
              <Plus className="h-4 w-4" />
              Register duka
            </Button>
          )}
        </PageHeader>

        {/* --- Summary chips --- */}
        <div
          className={cn(
            'grid grid-cols-1 gap-3',
            showOutstanding && showWallet
              ? 'sm:grid-cols-2 xl:grid-cols-4'
              : showOutstanding || showWallet
                ? 'sm:grid-cols-3'
                : 'sm:grid-cols-1'
          )}
        >
          <SummaryCard
            icon={UsersIcon}
            label="Total customers"
            value={totals.count.toLocaleString()}
            onClick={() => setBalanceFilter('')}
            pressed={balanceFilter === ''}
            testId="customers-balance-all"
          />
          {showOutstanding && (
            <>
              <SummaryCard
                icon={UsersIcon}
                label="With invoice balance"
                value={totals.withDebt.toLocaleString()}
                tone={totals.withDebt > 0 ? 'warning' : 'default'}
                onClick={() => toggleBalance('invoice')}
                pressed={balanceFilter === 'invoice'}
                testId="customers-balance-invoice-count"
              />
              <SummaryCard
                icon={UsersIcon}
                label="Invoice outstanding"
                value={formatCurrency(totals.totalOwed)}
                tone={totals.totalOwed > 0 ? 'destructive' : 'default'}
                onClick={() => toggleBalance('invoice')}
                pressed={balanceFilter === 'invoice'}
                testId="customers-balance-invoice"
              />
            </>
          )}
          {showWallet && (
            <>
              <SummaryCard
                icon={Wallet}
                label="With wallet debt"
                value={totals.withWalletDebt.toLocaleString()}
                tone={totals.withWalletDebt > 0 ? 'warning' : 'default'}
                onClick={() => toggleBalance('wallet_debt')}
                pressed={balanceFilter === 'wallet_debt'}
                testId="customers-balance-wallet-count"
              />
              <SummaryCard
                icon={Wallet}
                label="Total wallet debt"
                value={formatCurrency(totals.totalWalletDebt)}
                tone={totals.totalWalletDebt > 0 ? 'destructive' : 'default'}
                onClick={() => toggleBalance('wallet_debt')}
                pressed={balanceFilter === 'wallet_debt'}
                testId="customers-balance-wallet"
              />
              <SummaryCard
                icon={Wallet}
                label="Holding their money"
                value={totals.withWalletCredit.toLocaleString()}
                tone={totals.withWalletCredit > 0 ? 'success' : 'default'}
                onClick={() => toggleBalance('wallet_credit')}
                pressed={balanceFilter === 'wallet_credit'}
                testId="customers-balance-credit-count"
              />
              <SummaryCard
                icon={Wallet}
                label="Money we hold"
                value={formatCurrency(totals.totalWalletCredit)}
                tone={totals.totalWalletCredit > 0 ? 'success' : 'default'}
                onClick={() => toggleBalance('wallet_credit')}
                pressed={balanceFilter === 'wallet_credit'}
                testId="customers-balance-credit"
              />
            </>
          )}
        </div>

        {/* --- Search toolbar --- */}
        <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by name, phone, place, or code…"
            className="h-10 pl-9"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute right-2 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
              aria-label="Clear search"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
          <div className="flex items-center gap-2">
            <label
              htmlFor="customers-added-on"
              className="whitespace-nowrap text-sm text-muted-foreground"
            >
              Added on
            </label>
            <Input
              id="customers-added-on"
              type="date"
              value={addedOn}
              max={todayStr}
              onChange={(e) => setAddedOn(e.target.value)}
              className="h-10 w-auto"
              data-testid="customers-added-on"
            />
            <Button
              type="button"
              variant={addedOn === todayStr ? 'default' : 'outline'}
              onClick={() => setAddedOn(addedOn === todayStr ? '' : todayStr)}
              aria-pressed={addedOn === todayStr}
              data-testid="customers-added-today"
            >
              <CalendarPlus className="h-4 w-4" />
              Today
            </Button>
            {addedOn && addedOn !== todayStr && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => setAddedOn('')}
                aria-label="Clear added-on date"
              >
                <X className="h-4 w-4" />
              </Button>
            )}
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Purchase tier">
              {ENGAGEMENT_TIERS.map((tier) => (
                <Button
                  key={tier.id || 'all'}
                  type="button"
                  size="sm"
                  variant={engagementTier === tier.id ? 'default' : 'outline'}
                  onClick={() => setEngagementTier(tier.id)}
                  aria-pressed={engagementTier === tier.id}
                  title={tier.tip}
                  aria-label={`${tier.label}. ${tier.tip}`}
                  data-testid={`customers-tier-${tier.id || 'all'}`}
                >
                  {tier.label}
                </Button>
              ))}
            </div>
            {engagementTier !== 'prospect' ? (
              <div
                className="flex flex-wrap items-center gap-1.5"
                role="group"
                aria-label="Buyer segment"
              >
                {BUYER_SEGMENT_FILTERS.map((seg) => (
                  <Button
                    key={seg.id || 'any-segment'}
                    type="button"
                    size="sm"
                    variant={buyerSegment === seg.id ? 'default' : 'outline'}
                    onClick={() => setBuyerSegment(seg.id)}
                    aria-pressed={buyerSegment === seg.id}
                    title={seg.tip}
                    aria-label={`${seg.label}. ${seg.tip}`}
                    data-testid={`customers-segment-${seg.id || 'any'}`}
                  >
                    {seg.label}
                  </Button>
                ))}
              </div>
            ) : null}
          </div>
        </div>

        {locationFiltersEnabled ? (
        <div
          className="flex flex-wrap items-end gap-2"
          role="group"
          aria-label="Location filters"
        >
          <div
            className="flex flex-wrap items-center gap-1.5 pb-0.5"
            role="group"
            aria-label="Location quality"
          >
            <Button
              type="button"
              size="sm"
              variant={locationOkOnly ? 'default' : 'outline'}
              onClick={() =>
                setLocationStatus((prev) => (prev === 'valid' ? '' : 'valid'))
              }
              aria-pressed={locationOkOnly}
              title="Only customers whose county, sub-county, and ward match our list — then pick a level"
              data-testid="customers-location-ok"
            >
              <MapPin className="h-4 w-4" />
              Location OK
            </Button>
            <Button
              type="button"
              size="sm"
              variant={needsLocationFix ? 'default' : 'outline'}
              onClick={() =>
                setLocationStatus((prev) => (prev === 'invalid' ? '' : 'invalid'))
              }
              aria-pressed={needsLocationFix}
              title="Show customers whose county, sub-county, or ward is blank or not in our location list"
              data-testid="customers-needs-location-fix"
            >
              Needs location fix
            </Button>
          </div>
          <div className="w-full min-w-[10rem] max-w-[14rem]">
            <label className="mb-1 block text-xs text-muted-foreground" htmlFor="customers-filter-county">
              County
            </label>
            <SearchableSelect
              name="customers-filter-county"
              value={filterCounty}
              onChange={(event) => {
                const next = event?.target?.value ?? '';
                setFilterCounty(next);
                setFilterSubCounty('');
                setFilterWard('');
              }}
              options={[{ value: '', label: 'All counties' }, ...countyFilterOptions]}
              placeholder={kenyaLoading ? 'Loading…' : 'All counties'}
              disabled={kenyaLoading}
              searchable
            />
          </div>
          <div className="w-full min-w-[10rem] max-w-[14rem]">
            <label
              className="mb-1 block text-xs text-muted-foreground"
              htmlFor="customers-filter-sub-county"
            >
              Sub-county
            </label>
            <SearchableSelect
              name="customers-filter-sub-county"
              value={filterSubCounty}
              onChange={(event) => {
                const next = event?.target?.value ?? '';
                setFilterSubCounty(next);
                setFilterWard('');
              }}
              options={[{ value: '', label: 'All sub-counties' }, ...subCountyFilterOptions]}
              placeholder={filterCounty ? 'All sub-counties' : 'Pick a county first'}
              disabled={!filterCounty || kenyaLoading}
              searchable
            />
          </div>
          <div className="w-full min-w-[10rem] max-w-[14rem]">
            <label className="mb-1 block text-xs text-muted-foreground" htmlFor="customers-filter-ward">
              Ward
            </label>
            <SearchableSelect
              name="customers-filter-ward"
              value={filterWard}
              onChange={(event) => setFilterWard(event?.target?.value ?? '')}
              options={[{ value: '', label: 'All wards' }, ...wardFilterOptions]}
              placeholder={filterSubCounty ? 'All wards' : 'Pick a sub-county first'}
              disabled={!filterCounty || !filterSubCounty || kenyaLoading}
              searchable
            />
          </div>
          {(filterCounty || filterSubCounty || filterWard || locationStatus) && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setFilterCounty('');
                setFilterSubCounty('');
                setFilterWard('');
                setLocationStatus('');
              }}
              aria-label="Clear location filters"
            >
              <X className="h-4 w-4" />
              Clear location
            </Button>
          )}
        </div>
        ) : null}

        {locationFiltersEnabled && locationOkOnly && (
          <div
            className="flex items-center gap-2 rounded-lg border bg-muted/40 px-4 py-3 text-sm"
            data-testid="customers-location-ok-banner"
          >
            <MapPin className="h-4 w-4 text-muted-foreground" />
            <span>
              Correct locations
              {filterWard
                ? ` in ${filterWard}`
                : filterSubCounty
                  ? ` in ${filterSubCounty}`
                  : filterCounty
                    ? ` in ${filterCounty}`
                    : ''}
              .
              {!loading ? (
                <>
                  {' '}
                  <strong className="tabular-nums">{pagination.count.toLocaleString()}</strong>{' '}
                  {pagination.count === 1 ? 'customer' : 'customers'}.
                </>
              ) : null}
            </span>
          </div>
        )}

        {locationFiltersEnabled && needsLocationFix && (
          <div
            className="flex items-center gap-2 rounded-lg border border-warning/40 bg-warning/10 px-4 py-3 text-sm"
            data-testid="customers-location-fix-banner"
          >
            <MapPin className="h-4 w-4 text-warning" />
            <span>
              These locations need a correction. Open Edit and pick the county again.
              {!loading ? (
                <>
                  {' '}
                  <strong className="tabular-nums">{pagination.count.toLocaleString()}</strong>{' '}
                  {pagination.count === 1 ? 'customer' : 'customers'} need attention
                  {filterCounty ? ` in ${filterCounty}` : ''}.
                </>
              ) : null}
            </span>
          </div>
        )}

        {addedOn && (
          <div
            className="flex items-center gap-2 rounded-lg border bg-muted/40 px-4 py-3 text-sm"
            data-testid="customers-added-count"
          >
            <CalendarPlus className="h-4 w-4 text-muted-foreground" />
            {loading ? (
              <span className="text-muted-foreground">Counting…</span>
            ) : (
              <span>
                <strong className="text-base">{pagination.count.toLocaleString()}</strong>{' '}
                {pagination.count === 1 ? 'customer' : 'customers'} added{' '}
                {addedOn === todayStr ? 'today' : `on ${formatDate(`${addedOn}T00:00:00`)}`}
                {debouncedSearch.trim() ? ' (matching your search)' : ''}
              </span>
            )}
          </div>
        )}

        {/* --- Table --- */}
        <ListPaginationRail
          page={pagination.page}
          pageSize={pagination.page_size}
          totalCount={pagination.count}
          suffix={`${pagination.count} customers`}
          ordering={ordering}
          onOrderingChange={setOrdering}
          sortOptions={CUSTOMER_RANK_OPTIONS}
          onPageChange={(nextPage) =>
            setPagination((prev) => ({ ...prev, page: nextPage }))
          }
        >
        <div className="overflow-hidden rounded-lg border bg-background">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-border text-sm">
              <thead className="bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-4 py-2.5 text-left font-medium">
                    <SortableHeadButton
                      sortKey="name"
                      ordering={ordering}
                      onOrderingChange={setOrdering}
                    >
                      Customer
                    </SortableHeadButton>
                  </th>
                  <th className="px-4 py-2.5 text-left font-medium">Contact</th>
                  <th className="px-4 py-2.5 text-left font-medium">Location</th>
                  {showOutstanding && (
                    <th className="px-4 py-2.5 text-right font-medium">Invoice balance</th>
                  )}
                  {showWallet && (
                    <th className="px-4 py-2.5 text-right font-medium">Wallet</th>
                  )}
                  {showStatus && (
                    <th className="px-4 py-2.5 text-left font-medium">Status</th>
                  )}
                  {(canEdit || canDelete || (canRecordWalletPayment && showWallet)) && (
                    <th className="px-4 py-2.5 text-right font-medium">Actions</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {loading && customers.length === 0 ? (
                  Array.from({ length: 5 }).map((_, i) => (
                    <tr key={i}>
                      {Array.from({ length: tableColumnCount }).map((__, j) => (
                        <td key={j} className="px-4 py-3">
                          <Skeleton className="h-4 w-full" />
                        </td>
                      ))}
                    </tr>
                  ))
                ) : customers.length === 0 ? (
                  <tr>
                    <td colSpan={tableColumnCount} className="px-4 py-12 text-center">
                      <EmptyState
                        onCreate={canCreate ? openCreate : undefined}
                        searchQuery={searchQuery}
                        engagementTier={engagementTier}
                        buyerSegment={buyerSegment}
                        addedOn={addedOn}
                        needsLocationFix={needsLocationFix}
                        locationOkOnly={locationOkOnly}
                        filterCounty={filterCounty}
                        balanceFilter={balanceFilter}
                      />
                    </td>
                  </tr>
                ) : (
                  customers.map((customer) => (
                    <CustomerRow
                      key={customer.id}
                      customer={customer}
                      showCustomerCode={showCustomerCode}
                      showOutstanding={showOutstanding}
                      showWallet={showWallet}
                      showStatus={showStatus}
                      showCustomerType={showCustomerType}
                      canEdit={canEdit}
                      canDelete={canDelete}
                      canRecordWalletPayment={canRecordWalletPayment}
                      highlightLocationIssues={needsLocationFix}
                      onView={() => navigate(customerDetailPath(customer.id))}
                      onEdit={() => openEdit(customer)}
                      onDelete={() => setPendingDelete(customer)}
                      onReceivePayment={() => setWalletPaymentCustomer(customer)}
                    />
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
        </ListPaginationRail>

      {/* --- Editor dialog --- */}
      <CustomerFormDialog
        open={showModal}
        onOpenChange={(next) => (next ? setShowModal(true) : closeModal())}
        editing={editingCustomer}
        formData={formData}
        formErrors={formErrors}
        onChange={updateField}
        onSubmit={handleSubmit}
        saving={saving}
        showCustomerType={showCustomerType}
        showTaxId={showTaxId}
        showNotes={showNotes}
        showStatus={showStatus}
      />

      <ReceiveWalletPaymentDialog
        open={!!walletPaymentCustomer}
        customer={walletPaymentCustomer}
        onOpenChange={(next) => {
          if (!next) setWalletPaymentCustomer(null);
        }}
        onSuccess={(updated) => {
          setCustomers((prev) =>
            prev.map((c) => (c.id === updated.id ? { ...c, wallet_balance: updated.wallet_balance } : c))
          );
          setWalletPaymentCustomer(null);
          dispatchNavBadgesRefresh();
        }}
      />

      {/* --- Delete confirm --- */}
      <ConfirmDialog
        isOpen={!!pendingDelete}
        title="Delete customer"
        message={
          pendingDelete
            ? `Delete ${pendingDelete.name}? Their sales history will be preserved but they will no longer appear in customer pickers.`
            : ''
        }
        confirmText="Delete customer"
        cancelText="Keep"
        type="danger"
        busy={deleting}
        onConfirm={confirmDelete}
        onCancel={() => (deleting ? null : setPendingDelete(null))}
      />
      <CommitConfirm
        open={showCommitConfirm}
        onOpenChange={(open) => {
          if (!open && !saving) setShowCommitConfirm(false);
        }}
        title={editingCustomer ? 'Update this duka?' : 'Register this duka?'}
        description="Review the customer details, then confirm to save."
        rows={customerCommitRows(formData, { isEdit: !!editingCustomer })}
        submitting={saving}
        confirmText={editingCustomer ? 'Confirm & update' : 'Confirm & create'}
        onConfirm={confirmCommit}
      />
      </PageShell>
  );
};

/**
 * One customer-list total. Click filters the table to that balance.
 *
 * @param {object} props
 * @param {React.ComponentType} props.icon Lucide icon component.
 * @param {string} props.label Card title, at most 40 characters.
 * @param {string|number} props.value Display value.
   * @param {'default'|'warning'|'destructive'|'success'} [props.tone]
 * @param {Function} [props.onClick] Selects this card.
 * @param {boolean} [props.pressed] True when this filter is active.
 * @param {string} [props.testId] Test hook.
 * @returns {JSX.Element}
 */
function SummaryCard({ icon: Icon, label, value, tone = 'default', onClick, pressed = false, testId }) {
  const toneClasses = {
    default: 'text-foreground',
    warning: 'text-warning',
    destructive: 'text-destructive',
    success: 'text-success',
  };
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={pressed}
      data-testid={testId}
      className={cn(
        'flex w-full items-center gap-3 rounded-lg border bg-background px-4 py-3 text-left transition-colors hover:border-primary/40 hover:bg-muted/30',
        pressed && 'ring-2 ring-primary'
      )}
    >
      <div className="flex h-9 w-9 items-center justify-center rounded-md bg-muted">
        <Icon className="h-4 w-4 text-muted-foreground" />
      </div>
      <div className="min-w-0">
        <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          {label}
        </div>
        <div className={cn('text-lg font-semibold tabular-nums', toneClasses[tone])}>
          {value}
        </div>
      </div>
    </button>
  );
}

function CustomerRow({
  customer,
  showCustomerCode,
  showOutstanding,
  showWallet,
  showStatus,
  showCustomerType,
  canEdit,
  canDelete,
  canRecordWalletPayment,
  highlightLocationIssues = false,
  onView,
  onEdit,
  onDelete,
  onReceivePayment,
}) {
  const outstanding = parseFloat(customer.total_outstanding || 0);
  const walletDebt = getWalletDebtAmount(customer.wallet_balance);
  const showPaymentAction = canRecordWalletPayment && walletDebt > 0;
  const hasRowActions = canEdit || canDelete || showPaymentAction;
  const locationLabel = formatCustomerLocation(customer);
  const locationPing = formatCustomerLocationPing(customer);
  const mapsUrl = customerMapsUrl(customer);
  const hasPing = customerHasLocationPing(customer);
  const locationIssue = customer.location_issue || '';
  const locationInvalid = customer.location_valid === false;
  const issueLabel = LOCATION_ISSUE_LABELS[locationIssue] || (locationInvalid ? 'Fix location' : '');
  return (
    <tr
      className={cn(
        'cursor-pointer transition-colors hover:bg-muted/40',
        showStatus && !customer.is_active && 'opacity-60',
        highlightLocationIssues && locationInvalid && 'bg-warning/5'
      )}
      onClick={onView}
    >
      <td className="px-4 py-3">
        <div className="flex flex-col gap-1">
          <span className="font-medium text-foreground">{customer.name}</span>
          {showCustomerCode && customer.customer_code && (
            <span className="font-mono text-xs text-muted-foreground">
              {customer.customer_code}
            </span>
          )}
          <CustomerClassificationBadges
            engagementTier={customer.engagement_tier}
            buyerSegment={customer.buyer_segment}
            purchaseCount={customer.purchase_count}
            showPurchaseCount
            size="sm"
          />
        </div>
      </td>
      <td className="px-4 py-3">
        <div className="flex flex-col gap-0.5 text-xs">
          {customer.email && (
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <Mail className="h-3 w-3" />
              <span className="truncate">{customer.email}</span>
            </span>
          )}
          {customer.phone && (
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <Phone className="h-3 w-3" />
              <span>{customer.phone}</span>
            </span>
          )}
          {!customer.email && !customer.phone && (
            <span className="text-muted-foreground">—</span>
          )}
        </div>
      </td>
      <td className="px-4 py-3 text-muted-foreground">
        {locationLabel || issueLabel || hasPing ? (
          <div className="flex flex-col gap-1" data-testid={`customer-location-${customer.id}`}>
            {locationLabel ? (
              <span className="inline-flex items-start gap-1 text-sm text-foreground">
                <MapPin className="mt-0.5 h-3 w-3 shrink-0 text-muted-foreground" />
                <span>{locationLabel}</span>
              </span>
            ) : (
              <span className="text-muted-foreground">—</span>
            )}
            {hasPing ? (
              mapsUrl ? (
                <a
                  href={mapsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-mono text-xs text-primary hover:underline"
                  data-testid={`customer-coords-${customer.id}`}
                  onClick={(e) => e.stopPropagation()}
                >
                  {locationPing}
                </a>
              ) : (
                <span
                  className="font-mono text-xs text-muted-foreground"
                  data-testid={`customer-coords-${customer.id}`}
                >
                  {locationPing}
                </span>
              )
            ) : null}
            {issueLabel ? (
              <Badge variant="outline" className="w-fit border-warning/50 text-warning">
                {issueLabel}
              </Badge>
            ) : null}
          </div>
        ) : (
          '—'
        )}
      </td>
      {showOutstanding && (
        <td className="px-4 py-3 text-right">
          <span
            className={cn(
              'font-semibold tabular-nums',
              outstanding > 0 ? 'text-destructive' : 'text-muted-foreground'
            )}
          >
            {formatCurrency(outstanding)}
          </span>
        </td>
      )}
      {showWallet && (
        <td className="px-4 py-3 text-right">
          <CustomerWalletBalance balance={customer.wallet_balance} />
        </td>
      )}
      {showStatus && (
        <td className="px-4 py-3">
          <Badge variant={customer.is_active ? 'success' : 'outline'}>
            {customer.is_active ? 'Active' : 'Inactive'}
          </Badge>
          {showCustomerType && customer.customer_type === 'business' && (
            <Badge variant="secondary" className="ml-1.5">
              Business
            </Badge>
          )}
        </td>
      )}
      {hasRowActions && (
        <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center justify-end gap-1">
            {showPaymentAction && (
              <Button
                variant="outline"
                size="sm"
                onClick={onReceivePayment}
                aria-label="Receive wallet payment"
              >
                <Wallet className="h-3.5 w-3.5" />
                <span className="sr-only sm:not-sr-only sm:ml-1">Receive payment</span>
              </Button>
            )}
            {canEdit && (
              <Button variant="ghost" size="sm" onClick={onEdit} aria-label="Edit customer">
                <Pencil className="h-3.5 w-3.5" />
                <span className="sr-only sm:not-sr-only sm:ml-1">Edit</span>
              </Button>
            )}
            {canDelete && (
              <Button
                variant="ghost"
                size="sm"
                onClick={onDelete}
                aria-label="Delete customer"
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span className="sr-only sm:not-sr-only sm:ml-1">Delete</span>
              </Button>
            )}
          </div>
        </td>
      )}
    </tr>
  );
}

function EmptyState({
  onCreate,
  searchQuery,
  engagementTier = '',
  buyerSegment = '',
  addedOn = '',
  needsLocationFix = false,
  locationOkOnly = false,
  filterCounty = '',
  balanceFilter = '',
}) {
  if (searchQuery) {
    return (
      <div className="flex flex-col items-center gap-2 text-muted-foreground">
        <UsersIcon className="h-8 w-8 opacity-50" />
        <p className="font-medium text-foreground">No customers match “{searchQuery}”</p>
        <p className="text-sm">Try a different name, phone, or email.</p>
      </div>
    );
  }

  if (balanceFilter === 'wallet_debt') {
    return (
      <div className="flex flex-col items-center gap-2 text-muted-foreground">
        <Wallet className="h-8 w-8 opacity-50" />
        <p className="font-medium text-foreground">No customers with wallet debt</p>
        <p className="text-sm">Tap Total customers to see the full list.</p>
      </div>
    );
  }

  if (balanceFilter === 'wallet_credit') {
    return (
      <div className="flex flex-col items-center gap-2 text-muted-foreground">
        <Wallet className="h-8 w-8 opacity-50" />
        <p className="font-medium text-foreground">No customers with money we are holding</p>
        <p className="text-sm">Tap Total customers to see the full list.</p>
      </div>
    );
  }

  if (balanceFilter === 'invoice') {
    return (
      <div className="flex flex-col items-center gap-2 text-muted-foreground">
        <UsersIcon className="h-8 w-8 opacity-50" />
        <p className="font-medium text-foreground">No customers with an invoice balance</p>
        <p className="text-sm">Tap Total customers to see the full list.</p>
      </div>
    );
  }

  if (needsLocationFix) {
    return (
      <div className="flex flex-col items-center gap-2 text-muted-foreground">
        <MapPin className="h-8 w-8 opacity-50" />
        <p className="font-medium text-foreground">No customers need a location fix</p>
        <p className="text-sm">
          Everyone{filterCounty ? ` in ${filterCounty}` : ''} already has a county, sub-county, and
          ward from our list.
        </p>
      </div>
    );
  }

  if (locationOkOnly) {
    return (
      <div className="flex flex-col items-center gap-2 text-muted-foreground">
        <MapPin className="h-8 w-8 opacity-50" />
        <p className="font-medium text-foreground">
          No customers with a fixed location
          {filterCounty ? ` in ${filterCounty}` : ''}
        </p>
        <p className="text-sm">
          Try another county, sub-county, or ward — or clear Location OK to see everyone.
        </p>
      </div>
    );
  }

  if (filterCounty) {
    return (
      <div className="flex flex-col items-center gap-2 text-muted-foreground">
        <MapPin className="h-8 w-8 opacity-50" />
        <p className="font-medium text-foreground">No customers in {filterCounty}</p>
        <p className="text-sm">Clear or change the location filters to see more customers.</p>
      </div>
    );
  }

  if (engagementTier === 'buyer' && buyerSegment) {
    const seg = buyerSegmentLabel(buyerSegment) || buyerSegment;
    return (
      <div className="flex flex-col items-center gap-2 text-muted-foreground">
        <UsersIcon className="h-8 w-8 opacity-50" />
        <p className="font-medium text-foreground">No customers in “{seg}”</p>
        <p className="text-sm">
          Buyers move into this segment based on how recently and how often they purchase.
        </p>
      </div>
    );
  }

  if (engagementTier === 'buyer') {
    return (
      <div className="flex flex-col items-center gap-2 text-muted-foreground">
        <UsersIcon className="h-8 w-8 opacity-50" />
        <p className="font-medium text-foreground">No buyers yet</p>
        <p className="text-sm">
          Customers who complete a sale from Omuwenga show up here as buyers.
        </p>
      </div>
    );
  }

  if (engagementTier === 'prospect') {
    return (
      <div className="flex flex-col items-center gap-2 text-muted-foreground">
        <UsersIcon className="h-8 w-8 opacity-50" />
        <p className="font-medium text-foreground">No registered-only customers</p>
        <p className="text-sm">
          Everyone here has already bought — switch to All customers or Bought from Omuwenga.
        </p>
      </div>
    );
  }

  if (addedOn) {
    return (
      <div className="flex flex-col items-center gap-2 text-muted-foreground">
        <UsersIcon className="h-8 w-8 opacity-50" />
        <p className="font-medium text-foreground">No customers added on this date</p>
        <p className="text-sm">Clear the date filter to see the full list.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center gap-3 text-muted-foreground">
      <UsersIcon className="h-10 w-10 opacity-40" />
      <div>
        <p className="font-medium text-foreground">No customers yet</p>
        <p className="text-sm">
          Add a customer to start tracking purchases, balances and wallet credit.
        </p>
      </div>
      {onCreate && (
        <Button onClick={onCreate} variant="default" size="sm">
          <Plus className="h-4 w-4" />
          Register your first duka
        </Button>
      )}
    </div>
  );
}

export default Customers;
