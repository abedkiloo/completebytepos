import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Wallet,
  Users,
  TrendingDown,
  Banknote,
  History,
  Search,
  ExternalLink,
  ChevronLeft,
  ChevronRight,
  X,
  MessageSquareText,
  Pencil,
} from 'lucide-react';

import { customersAPI, pendingChangesAPI } from '../../services/api';
import { formatCurrency, formatDateTime } from '../../utils/formatters';
import { toast } from '../../utils/toast';
import ReceiptImageLink from '../Shared/ReceiptImageLink';
import { getStoredAuth, hasPermission } from '../../utils/roleAccess';
import { dispatchNavBadgesRefresh } from '../../utils/navBadges';
import { useModuleSettings } from '../../hooks/useModuleSettings';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { userHasAdminSaleOverride } from '../../utils/saleCompletionApproval';
import { isModuleFeatureEnabled } from '../../utils/moduleFeatures';
import {
  customersShowWalletBalance,
  customersEnableWalletPayment,
} from '../../utils/customerDisplay';
import {
  AGING_BUCKET_LABELS,
  AGING_BUCKET_OPTIONS,
  emptyDebtSummary,
  emptyDebtCollections,
  getTodayDateString,
  shiftDate,
  formatDateLabel,
  settlementMethodLabel,
  settlementReferenceLabel,
} from '../../utils/debtManagement';
import { customerDetailPath } from '../../utils/customerDetail';
import { parseRejectedDebtCollectionChange } from '../../utils/debtCollectionResubmit';
import ReceiveWalletPaymentDialog from './ReceiveWalletPaymentDialog';
import CorrectCollectionAmountDialog from './CorrectCollectionAmountDialog';
import TransferCollectionCustomerDialog from './TransferCollectionCustomerDialog';
import DebtReminderDialog from './DebtReminderDialog';
import PaymentDetailDialog from './PaymentDetailDialog';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Badge } from '../ui/badge';
import SearchableSelect from '../Shared/SearchableSelect';
import {
  PageShell,
  PageHeader,
  PageLoading,
  EmptyState,
  SummaryCard,
  FilterBar,
  FilterField,
  DataTable,
  DataTableHeader,
  DataTableHead,
  DataTableBody,
  DataTableRow,
  DataTableCell,
  ListPaginationRail,
} from '../page';
import { DEFAULT_PAGE_SIZE } from '../../config/pagination';

const ORDER_OPTIONS = [
  { id: '-debt_amount', name: 'Highest debt' },
  { id: 'debt_amount', name: 'Lowest debt' },
  { id: '-debt_age_days', name: 'Oldest first' },
  { id: 'debt_age_days', name: 'Newest first' },
  { id: 'name', name: 'Name A–Z' },
  { id: '-name', name: 'Name Z–A' },
  { id: '-saved', name: 'Newest saved' },
  { id: 'saved', name: 'Oldest saved' },
];

export default function DebtManagementPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const resubmitId = searchParams.get('resubmit');
  const { permissions } = getStoredAuth();
  const { settings: customerSettings, loading: settingsLoading } = useModuleSettings('customers');
  const showWallet = customersShowWalletBalance(customerSettings);
  const canCollect =
    hasPermission(permissions, 'debt_management', 'update') &&
    customersEnableWalletPayment(customerSettings);
  const canViewPaymentsTrail = hasPermission(
    permissions,
    'debt_management',
    'payments_trail'
  );
  const canSendReminders =
    hasPermission(permissions, 'messaging', 'create') ||
    hasPermission(permissions, 'debt_management', 'update');
  const canCorrectCollection =
    userHasAdminSaleOverride() ||
    hasPermission(permissions, 'debt_management', 'correct');
  const canTransferCollection =
    canCorrectCollection &&
    isModuleFeatureEnabled('customers', 'transfer_customer_on_collection', true);

  const [summary, setSummary] = useState(emptyDebtSummary());
  const [correctingCollection, setCorrectingCollection] = useState(null);
  const [transferringCollection, setTransferringCollection] = useState(null);
  const [selectedPayment, setSelectedPayment] = useState(null);
  const [paymentDetailOpen, setPaymentDetailOpen] = useState(false);
  const [paymentDetailLoading, setPaymentDetailLoading] = useState(false);

  const openPayment = async (row) => {
    if (!row?.id) return;
    const seed = { ...row, kind: 'debt_settlement' };
    setSelectedPayment(seed);
    setPaymentDetailOpen(true);
    setPaymentDetailLoading(true);
    try {
      const res = await customersAPI.walletSettlementDetail(row.id);
      setSelectedPayment(res.data);
    } catch {
      /* list row is enough */
    } finally {
      setPaymentDetailLoading(false);
    }
  };
  const [debtors, setDebtors] = useState([]);
  const [count, setCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 350);
  const [agingBucket, setAgingBucket] = useState('');
  const [ordering, setOrdering] = useState('-debt_amount');
  const [page, setPage] = useState(1);
  const [pageSize] = useState(DEFAULT_PAGE_SIZE);
  const [payCustomer, setPayCustomer] = useState(null);
  const [correction, setCorrection] = useState(null);
  const [rejectedCollections, setRejectedCollections] = useState([]);
  const [showCollections, setShowCollections] = useState(false);
  const [collectionDate, setCollectionDate] = useState(getTodayDateString);
  const [collections, setCollections] = useState(emptyDebtCollections());
  const [collectionsLoading, setCollectionsLoading] = useState(false);
  const [reminderOpen, setReminderOpen] = useState(false);

  const clearResubmitParam = useCallback(() => {
    if (!searchParams.has('resubmit')) return;
    const next = new URLSearchParams(searchParams);
    next.delete('resubmit');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  const openCorrectionFromChange = useCallback(
    async (changeOrId) => {
      try {
        const change =
          typeof changeOrId === 'object' && changeOrId
            ? changeOrId
            : (await pendingChangesAPI.get(changeOrId)).data;
        const parsed = parseRejectedDebtCollectionChange(change);
        if (!parsed.ok) {
          toast.error(parsed.error);
          clearResubmitParam();
          return;
        }
        let customer = {
          id: Number(parsed.customerId) || parsed.customerId,
          name: parsed.customerName || 'Customer',
          phone: parsed.prefill.payer_phone || '',
          wallet_balance: change.original_values?.wallet_balance ?? '0',
        };
        try {
          const custRes = await customersAPI.get(parsed.customerId);
          customer = {
            id: custRes.data.id,
            name: custRes.data.name || customer.name,
            phone: custRes.data.phone || customer.phone,
            wallet_balance: custRes.data.wallet_balance,
          };
        } catch {
          /* list/repr is enough to open the form */
        }
        setCorrection({
          customer,
          resubmitPendingId: parsed.resubmitPendingId,
          rejectionReason: parsed.rejectionReason,
          initialValues: parsed.prefill,
          hasPriorReceipt: parsed.hasPriorReceipt,
        });
        setPayCustomer(null);
      } catch {
        toast.error('Could not load returned collection');
        clearResubmitParam();
      }
    },
    [clearResubmitParam]
  );

  const loadRejectedCollections = useCallback(async () => {
    if (!canCollect) {
      setRejectedCollections([]);
      return;
    }
    try {
      const res = await pendingChangesAPI.mySubmissions({
        status: 'rejected',
        action_type: 'debt_collection',
        page_size: 50,
      });
      const rows = res.data?.results || res.data || [];
      setRejectedCollections(Array.isArray(rows) ? rows : []);
    } catch {
      setRejectedCollections([]);
    }
  }, [canCollect]);

  const loadSummary = useCallback(async () => {
    if (!showWallet) {
      setSummary(emptyDebtSummary());
      return;
    }
    try {
      const res = await customersAPI.debtSummary();
      setSummary({ ...emptyDebtSummary(), ...(res.data || {}) });
    } catch {
      setSummary(emptyDebtSummary());
    }
  }, [showWallet]);

  const loadDebtors = useCallback(async () => {
    if (!showWallet) {
      setDebtors([]);
      setCount(0);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await customersAPI.debtors({
        search: debouncedSearch.trim() || undefined,
        aging_bucket: agingBucket || undefined,
        ordering,
        page,
        page_size: pageSize,
      });
      setDebtors(res.data?.results || []);
      setCount(res.data?.count || 0);
    } catch (err) {
      setDebtors([]);
      setCount(0);
      // Axios cancel / timeout (ECONNABORTED) — avoid noisy toasts on remount.
      if (err.code === 'ERR_CANCELED' || err.code === 'ECONNABORTED') {
        return;
      }
      const msg = err.response?.data?.error || 'Could not load debtors';
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  }, [showWallet, debouncedSearch, agingBucket, ordering, page, pageSize]);

  const loadCollections = useCallback(async (dateStr) => {
    if (!showWallet) {
      setCollections(emptyDebtCollections());
      return;
    }
    setCollectionsLoading(true);
    try {
      const res = await customersAPI.debtCollections({ date: dateStr, page_size: 200 });
      setCollections({ ...emptyDebtCollections(), ...(res.data || {}), date: dateStr });
    } catch (err) {
      setCollections({ ...emptyDebtCollections(), date: dateStr });
      toast.error(err.response?.data?.error || 'Could not load collections');
    } finally {
      setCollectionsLoading(false);
    }
  }, [showWallet]);

  useEffect(() => {
    if (settingsLoading) return;
    loadSummary();
  }, [settingsLoading, loadSummary]);

  useEffect(() => {
    if (settingsLoading) return;
    loadDebtors();
  }, [settingsLoading, loadDebtors]);

  useEffect(() => {
    if (settingsLoading) return;
    loadRejectedCollections();
  }, [settingsLoading, loadRejectedCollections]);

  useEffect(() => {
    if (settingsLoading || !showCollections) return;
    loadCollections(collectionDate);
  }, [settingsLoading, showCollections, collectionDate, loadCollections]);

  useEffect(() => {
    if (settingsLoading || !resubmitId || !canCollect) return;
    openCorrectionFromChange(resubmitId);
  }, [settingsLoading, resubmitId, canCollect, openCorrectionFromChange]);

  const refreshAll = useCallback(async () => {
    const jobs = [loadSummary(), loadDebtors(), loadRejectedCollections()];
    if (showCollections) {
      jobs.push(loadCollections(collectionDate));
    }
    await Promise.all(jobs);
    dispatchNavBadgesRefresh();
  }, [
    loadSummary,
    loadDebtors,
    loadRejectedCollections,
    showCollections,
    collectionDate,
    loadCollections,
  ]);

  const agingCards = useMemo(
    () =>
      Object.keys(AGING_BUCKET_LABELS).map((key) => ({
        key,
        label: AGING_BUCKET_LABELS[key],
        count: summary.aging?.[key]?.count || 0,
        amount: summary.aging?.[key]?.amount || '0.00',
      })),
    [summary]
  );

  if (settingsLoading) {
    return <PageLoading rows={6} />;
  }

  if (!showWallet) {
    return (
      <PageShell>
        <PageHeader
          title="Debt Management"
          description="Track customers who owe money from debt and partial payments."
        />
        <EmptyState
          icon={Wallet}
          title="Wallet debt is hidden"
          description="Turn on “Show wallet balance” in Customers module settings to use Debt Management."
        />
      </PageShell>
    );
  }

  return (
    <PageShell>
      <PageHeader
        title="Debt Management"
        description="See who owes money, how old the debt is, and collect payments."
      >
        {canViewPaymentsTrail ? (
          <Button type="button" variant="outline" asChild>
            <Link to="/customers/payments">
              <Banknote className="mr-1.5 h-4 w-4" />
              Payments trail
            </Link>
          </Button>
        ) : null}
        {canSendReminders ? (
          <>
            <Button type="button" variant="outline" onClick={() => setReminderOpen(true)}>
              <MessageSquareText className="mr-1.5 h-4 w-4" />
              SMS reminders
            </Button>
            <Button type="button" variant="ghost" asChild>
              <Link to="/sms-templates">SMS templates</Link>
            </Button>
          </>
        ) : null}
      </PageHeader>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <SummaryCard
          icon={Users}
          label="Customers with debt"
          value={(summary.customers_with_debt || 0).toLocaleString()}
          tone={summary.customers_with_debt > 0 ? 'warning' : 'default'}
        />
        <SummaryCard
          icon={TrendingDown}
          label="Total debt outstanding"
          value={formatCurrency(summary.total_debt)}
          tone={Number(summary.total_debt) > 0 ? 'destructive' : 'default'}
        />
        <SummaryCard
          icon={Wallet}
          label="Average debt"
          value={formatCurrency(summary.average_debt)}
        />
        <SummaryCard
          icon={Banknote}
          label="Collected today"
          value={formatCurrency(summary.collected_today)}
          subtext="Tap to see who paid"
          tone={Number(summary.collected_today) > 0 ? 'success' : 'default'}
          onClick={() => {
            setCollectionDate(getTodayDateString());
            setShowCollections(true);
          }}
        />
      </div>

      {canCollect && rejectedCollections.length > 0 ? (
        <section
          className="space-y-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4"
          data-testid="returned-debt-collections"
          aria-labelledby="returned-collections-heading"
        >
          <div>
            <h2 id="returned-collections-heading" className="text-base font-semibold">
              Collections sent back for correction
            </h2>
            <p className="text-sm text-muted-foreground">
              Select a collection to review the previous entry, edit it, and send it back for
              approval.
            </p>
          </div>
          <ul className="space-y-2">
            {rejectedCollections.map((row) => {
              const amount =
                row.apply_payload?.amount || row.proposed_values?.amount || '';
              const method =
                row.apply_payload?.payment_method ||
                row.proposed_values?.payment_method ||
                '';
              return (
                <li
                  key={row.id}
                  className="flex flex-wrap items-start justify-between gap-2 rounded-md border bg-background px-3 py-2 text-sm"
                >
                  <div className="min-w-0">
                    <p className="font-medium">{row.entity_repr || 'Customer'}</p>
                    <p className="text-muted-foreground">
                      {[
                        amount ? formatCurrency(amount) : null,
                        method ? String(method).toUpperCase() : null,
                      ]
                        .filter(Boolean)
                        .join(' · ') || 'Debt collection'}
                    </p>
                    {row.rejection_reason ? (
                      <p className="mt-1 text-destructive">{row.rejection_reason}</p>
                    ) : null}
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      setSearchParams({ resubmit: String(row.id) });
                      openCorrectionFromChange(row);
                    }}
                  >
                    <Pencil className="mr-1 h-3.5 w-3.5" />
                    Fix &amp; resubmit
                  </Button>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {agingCards.map((bucket) => (
          <button
            key={bucket.key}
            type="button"
            onClick={() => {
              setAgingBucket((prev) => (prev === bucket.key ? '' : bucket.key));
              setPage(1);
            }}
            className={`rounded-md border px-3 py-2 text-left text-sm transition-colors ${
              agingBucket === bucket.key
                ? 'border-primary bg-primary/5'
                : 'hover:bg-muted/40'
            }`}
          >
            <span className="text-muted-foreground">{bucket.label}</span>
            <span className="ml-2 font-semibold tabular-nums">{bucket.count}</span>
            <span className="ml-2 tabular-nums text-muted-foreground">
              {formatCurrency(bucket.amount)}
            </span>
          </button>
        ))}
      </div>

      {showCollections ? (
        <section
          className="rounded-lg border bg-card p-4 shadow-sm"
          aria-labelledby="debt-collections-heading"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 id="debt-collections-heading" className="text-base font-semibold">
                Collections
              </h2>
              <p className="text-sm text-muted-foreground">
                How each debt was settled, by whom, and any reference on{' '}
                {formatDateLabel(collectionDate)}.
              </p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setShowCollections(false)}
              aria-label="Close collections"
            >
              <X className="h-4 w-4" />
              Close
            </Button>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setCollectionDate((prev) => shiftDate(prev, -1))}
              aria-label="Previous day"
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Input
              type="date"
              value={collectionDate}
              onChange={(e) => setCollectionDate(e.target.value || getTodayDateString())}
              className="h-9 w-[11.5rem]"
              aria-label="Collection date"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setCollectionDate((prev) => shiftDate(prev, 1))}
              disabled={collectionDate >= getTodayDateString()}
              aria-label="Next day"
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
            {collectionDate !== getTodayDateString() ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setCollectionDate(getTodayDateString())}
              >
                Today
              </Button>
            ) : null}
            <p className="ml-auto text-sm font-medium tabular-nums">
              {collections.count} payment{collections.count === 1 ? '' : 's'} ·{' '}
              {formatCurrency(collections.total)}
            </p>
          </div>

          {collectionsLoading ? (
            <div className="mt-4">
              <PageLoading rows={4} />
            </div>
          ) : collections.results.length === 0 ? (
            <div className="mt-4">
              <EmptyState
                icon={Banknote}
                title="No collections on this day"
                description="Debt payments recorded here will list method, collector, and reference."
              />
            </div>
          ) : (
            <div className="mt-4">
              <DataTable>
                <DataTableHeader>
                  <DataTableHead>Time</DataTableHead>
                  <DataTableHead>Customer</DataTableHead>
                  <DataTableHead align="right">Amount paid</DataTableHead>
                  <DataTableHead>Method</DataTableHead>
                  <DataTableHead>Reference</DataTableHead>
                  <DataTableHead>Collected by</DataTableHead>
                  <DataTableHead align="right">Balance after</DataTableHead>
                  <DataTableHead>Notes</DataTableHead>
                  {canCorrectCollection ? <DataTableHead> </DataTableHead> : null}
                </DataTableHeader>
                <DataTableBody>
                  {collections.results.map((row) => {
                    const remaining = Number(row.balance_after);
                    const stillOwes = !Number.isNaN(remaining) && remaining < 0;
                    const method = settlementMethodLabel(row);
                    return (
                      <DataTableRow
                        key={row.id}
                        className="cursor-pointer"
                        onClick={() => openPayment(row)}
                        data-testid={`debt-collection-row-${row.id}`}
                      >
                        <DataTableCell
                          className="whitespace-nowrap text-sm text-muted-foreground"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div>
                            {row.occurred_at || row.created_at
                              ? formatDateTime(row.occurred_at || row.created_at)
                              : '—'}
                          </div>
                          {row.is_backdated ? (
                            <Badge variant="outline" className="mt-1 text-[10px]">
                              Past day
                            </Badge>
                          ) : null}
                          {row.receipt_image_url ? (
                            <ReceiptImageLink
                              url={row.receipt_image_url}
                              label="Payment screenshot"
                            />
                          ) : null}
                        </DataTableCell>
                        <DataTableCell>
                          <Link
                            to={customerDetailPath(row.customer_id, { tab: 'ledger' })}
                            className="font-medium hover:underline"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {row.customer_name || 'Customer'}
                          </Link>
                          <div className="text-xs text-muted-foreground">
                            {[row.customer_phone, row.customer_code].filter(Boolean).join(' · ') ||
                              '—'}
                          </div>
                        </DataTableCell>
                        <DataTableCell align="right" className="font-semibold text-success">
                          {formatCurrency(row.amount)}
                        </DataTableCell>
                        <DataTableCell>
                          <Badge variant="secondary" className="text-[10px]">
                            {method}
                          </Badge>
                        </DataTableCell>
                        <DataTableCell className="font-mono text-sm">
                          {settlementReferenceLabel(row)}
                        </DataTableCell>
                        <DataTableCell className="text-sm">
                          {row.received_by || '—'}
                        </DataTableCell>
                        <DataTableCell
                          align="right"
                          className={
                            stillOwes
                              ? 'text-sm text-destructive'
                              : 'text-sm text-muted-foreground'
                          }
                        >
                          {stillOwes ? formatCurrency(Math.abs(remaining)) : 'Settled'}
                        </DataTableCell>
                        <DataTableCell className="max-w-[12rem] truncate text-sm text-muted-foreground">
                          {row.notes || '—'}
                        </DataTableCell>
                        {canCorrectCollection ? (
                          <DataTableCell onClick={(e) => e.stopPropagation()}>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              aria-label={`Edit amount for ${row.customer_name || 'collection'}`}
                              onClick={() => setCorrectingCollection(row)}
                            >
                              <Pencil className="h-4 w-4" />
                              Edit
                            </Button>
                          </DataTableCell>
                        ) : null}
                      </DataTableRow>
                    );
                  })}
                </DataTableBody>
              </DataTable>
            </div>
          )}
        </section>
      ) : null}

      <FilterBar>
        <FilterField label="Search" className="min-w-[200px] flex-[2]">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Name, phone, or code…"
              className="h-10 pl-9"
            />
          </div>
        </FilterField>
        <FilterField label="Age">
          <SearchableSelect
            value={agingBucket}
            onChange={(e) => {
              setAgingBucket(e.target.value);
              setPage(1);
            }}
            options={AGING_BUCKET_OPTIONS}
            placeholder="All ages"
          />
        </FilterField>
        <FilterField label="Sort">
          <SearchableSelect
            value={ordering}
            onChange={(e) => {
              setOrdering(e.target.value);
              setPage(1);
            }}
            options={ORDER_OPTIONS}
            placeholder="Sort"
          />
        </FilterField>
      </FilterBar>

      {loading && debtors.length === 0 ? (
        <PageLoading rows={6} />
      ) : debtors.length === 0 ? (
        <EmptyState
          icon={Wallet}
          title="No customers with debt"
          description={
            search || agingBucket
              ? 'Try clearing filters, or check Sales for outstanding debt balances.'
              : 'When sales are recorded as debt, debtors will appear here.'
          }
        />
      ) : (
        <ListPaginationRail
          page={page}
          pageSize={pageSize}
          totalCount={count}
          suffix={`${count} debtor${count === 1 ? '' : 's'}`}
          onPageChange={setPage}
        >
          <DataTable>
            <DataTableHeader>
              <DataTableHead>Customer</DataTableHead>
              <DataTableHead align="right">Debt</DataTableHead>
              <DataTableHead>Age</DataTableHead>
              <DataTableHead>Last sale</DataTableHead>
              <DataTableHead>Last payment</DataTableHead>
              <DataTableHead align="right">Actions</DataTableHead>
            </DataTableHeader>
            <DataTableBody>
              {debtors.map((row) => (
                <DataTableRow key={row.id}>
                  <DataTableCell>
                    <div className="font-medium">{row.name}</div>
                    <div className="text-xs text-muted-foreground">
                      {[row.phone, row.customer_code].filter(Boolean).join(' · ') || '—'}
                    </div>
                  </DataTableCell>
                  <DataTableCell align="right" className="font-semibold text-destructive">
                    {formatCurrency(row.debt_amount)}
                  </DataTableCell>
                  <DataTableCell>
                    <Badge variant="secondary">
                      {row.debt_age_days}d · {AGING_BUCKET_LABELS[row.aging_bucket] || row.aging_bucket}
                    </Badge>
                  </DataTableCell>
                  <DataTableCell className="text-muted-foreground whitespace-nowrap text-sm">
                    {row.last_sale_at ? formatDateTime(row.last_sale_at) : '—'}
                  </DataTableCell>
                  <DataTableCell className="text-muted-foreground whitespace-nowrap text-sm">
                    {row.last_payment_at ? formatDateTime(row.last_payment_at) : '—'}
                  </DataTableCell>
                  <DataTableCell align="right">
                    <div className="flex flex-wrap justify-end gap-1">
                      {canCollect && (
                        <Button
                          variant="default"
                          size="sm"
                          onClick={() =>
                            setPayCustomer({
                              id: row.id,
                              name: row.name,
                              phone: row.phone,
                              wallet_balance: row.wallet_balance,
                            })
                          }
                        >
                          Receive payment
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          navigate(customerDetailPath(row.id, { tab: 'ledger' }))
                        }
                      >
                        <History className="mr-1 h-3.5 w-3.5" />
                        History
                      </Button>
                      <Link
                        to={customerDetailPath(row.id)}
                        className="inline-flex h-8 items-center gap-1 rounded-md px-2.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        Customer
                      </Link>
                    </div>
                  </DataTableCell>
                </DataTableRow>
              ))}
            </DataTableBody>
          </DataTable>
        </ListPaginationRail>
      )}

      <ReceiveWalletPaymentDialog
        open={Boolean(payCustomer) && !correction}
        customer={payCustomer}
        onOpenChange={(open) => {
          if (!open) setPayCustomer(null);
        }}
        onSuccess={() => {
          setPayCustomer(null);
          refreshAll();
        }}
      />
      <ReceiveWalletPaymentDialog
        open={Boolean(correction)}
        customer={correction?.customer}
        correctionMode
        resubmitPendingId={correction?.resubmitPendingId}
        rejectionReason={correction?.rejectionReason || ''}
        initialValues={correction?.initialValues || null}
        hasPriorReceipt={Boolean(correction?.hasPriorReceipt)}
        onOpenChange={(open) => {
          if (!open) {
            setCorrection(null);
            clearResubmitParam();
          }
        }}
        onSuccess={() => {
          setCorrection(null);
          clearResubmitParam();
          refreshAll();
        }}
      />
      <CorrectCollectionAmountDialog
        open={Boolean(correctingCollection)}
        collection={correctingCollection}
        onOpenChange={(open) => {
          if (!open) setCorrectingCollection(null);
        }}
        onSaved={() => {
          setCorrectingCollection(null);
          refreshAll();
        }}
      />
      <TransferCollectionCustomerDialog
        open={Boolean(transferringCollection)}
        collection={transferringCollection}
        onOpenChange={(open) => {
          if (!open) setTransferringCollection(null);
        }}
        onSaved={() => {
          setTransferringCollection(null);
          refreshAll();
        }}
      />
      <PaymentDetailDialog
        payment={selectedPayment}
        open={paymentDetailOpen}
        loading={paymentDetailLoading}
        canCorrect={canCorrectCollection}
        onCorrect={() => {
          if (selectedPayment) setCorrectingCollection(selectedPayment);
          setPaymentDetailOpen(false);
        }}
        canTransfer={canTransferCollection}
        onTransfer={() => {
          if (selectedPayment) setTransferringCollection(selectedPayment);
          setPaymentDetailOpen(false);
        }}
        onOpenChange={(open) => {
          setPaymentDetailOpen(open);
          if (!open) setSelectedPayment(null);
        }}
      />
      {canSendReminders ? (
        <DebtReminderDialog open={reminderOpen} onOpenChange={setReminderOpen} />
      ) : null}
    </PageShell>
  );
}
