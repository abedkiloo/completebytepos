import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  Clock,
  Mail,
  MapPin,
  Pencil,
  Phone,
  Receipt,
  TrendingDown,
  User,
  Users,
  Wallet,
} from 'lucide-react';

import { customersAPI, salesAPI } from '../../services/api';
import { formatCurrency, formatDateTime } from '../../utils/formatters';
import { toast } from '../../utils/toast';
import { getStoredAuth, hasPermission, isManagerOrAdminFromStorage } from '../../utils/roleAccess';
import { dispatchNavBadgesRefresh } from '../../utils/navBadges';
import { userCanRefundSales, userCanUnvoidSales, userCanRollbackSales, handleSaleRefundResponse } from '../../utils/saleRefund';
import { userHasAdminSaleOverride } from '../../utils/saleCompletionApproval';
import { saleCancellationPendingToastMessage } from '../../utils/makerChecker';
import {
  formatDebtTrail,
  formatSettlementMeta,
  debtPaymentCanBeMoved,
  isDebtRepaymentRow,
  ledgerSourceLabel,
  standingLabel,
} from '../../utils/customerDetail';
import { getWalletDebtAmount } from '../../utils/walletDisplay';
import { formatPurchaseCount } from '../../utils/customerIntelligence';
import { CustomerClassificationBadges } from './ClassificationBadge';
import ReceiptImageLink from '../Shared/ReceiptImageLink';
import PaymentDetailDialog from './PaymentDetailDialog';
import TransferCollectionCustomerDialog from './TransferCollectionCustomerDialog';
import { customerCommitRows } from '../../utils/formCommitSummary';
import {
  EMPTY_CUSTOMER_FORM,
  customerFormBackendErrors,
  customerFormFromRecord,
  customerSavePayload,
  validateCustomerForm,
} from '../../utils/customerFormState';
import { applyCustomerFormFieldUpdate } from '../../utils/customerFormFieldUpdate';
import {
  canEditCustomer,
  customerHasLocationPing,
  customerMapsUrl,
  customersShowCustomerType,
  customersShowNotes,
  customersShowStatus,
  customersShowTaxId,
  formatCustomerLocationPing,
  formatCustomerPlaceLine,
} from '../../utils/customerDisplay';
import { useModuleSettings } from '../../hooks/useModuleSettings';
import { isModuleFeatureEnabled } from '../../utils/moduleFeatures';
import { useStoreSettings } from '../../hooks/useStoreSettings';
import CommitConfirm from '../Shared/CommitConfirm';
import CenterScreenLoader from '../Shared/CenterScreenLoader';
import CustomerFormDialog from './CustomerFormDialog';

import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { CustomerWalletBalance } from './CustomerWalletBalance';
import SaleDetailDialog from '../Sales/SaleDetailDialog';
import SaleChannelIcon from '../Sales/SaleChannelIcon';
import RefundSaleDialog from '../Sales/RefundSaleDialog';
import SaleRollbackDialog from '../Sales/SaleRollbackDialog';
import ReceiveWalletPaymentDialog from './ReceiveWalletPaymentDialog';
import {
  PageShell,
  PageHeader,
  PageLoading,
  EmptyState,
  SummaryCard,
  DataTable,
  DataTableHeader,
  DataTableHead,
  DataTableBody,
  DataTableRow,
  DataTableCell,
  ListPaginationRail,
} from '../page';
import { useListOrdering } from '../../hooks/useListOrdering';

const TABS = [
  { id: 'orders', label: 'Orders' },
  { id: 'ledger', label: 'Debt & payments' },
];

/**
 * Relationship label for the customer information table.
 *
 * @param {object|null} customer Profile row.
 * @returns {string} At most 20 characters. Empty when the customer is missing.
 */
function customerTypeLabel(customer) {
  if (!customer) return '';
  if (customer.engagement_tier === 'prospect') return 'Registered only';
  if (customer.buyer_segment === 'dormant') return 'Dormant';
  if (customer.buyer_segment === 'at_risk') return 'Cooling off';
  if (customer.buyer_segment === 'new') return 'New buyer';
  if (customer.buyer_segment === 'champion') return 'Champion';
  return 'Existing';
}

/**
 * Place line for the information table.
 *
 * @param {object} customer Profile row.
 * @returns {string} Ward, sub-county, and county, else the city. Empty when none are stored.
 */
function customerPlace(customer) {
  const parts = [customer.ward, customer.sub_county, customer.county].filter(Boolean);
  if (parts.length) return parts.join(', ');
  return customer.city || '';
}

/**
 * Phone, type, location, goods, and last purchase.
 *
 * @param {object} props.customer Profile from the detail API.
 */
function CustomerFacts({ customer }) {
  const goods = (customer.typical_goods || []).filter(Boolean);
  const place = customerPlace(customer);
  const lastPurchase = customer.last_purchased_at
    ? new Date(customer.last_purchased_at).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'Africa/Nairobi',
    })
    : '';
  const rows = [
    ['Phone', customer.phone || 'No number'],
    ['Customer type', customerTypeLabel(customer)],
    ['Location', place || 'Not recorded'],
    ['Products of interest', goods.length ? goods.join(', ') : 'None recorded'],
    ['Last purchase', lastPurchase || 'No purchase yet'],
  ];
  return (
    <section className="rounded-md border border-border" data-testid="customer-facts">
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <h2 className="text-base font-semibold">Customer information</h2>
        <Badge variant={customer.is_active ? 'success' : 'outline'}>
          {customer.is_active ? 'Active' : 'Inactive'}
        </Badge>
      </div>
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-muted-foreground">
            <th className="px-3 py-2 font-medium">Field</th>
            <th className="px-3 py-2 font-medium">Information</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([field, value]) => (
            <tr key={field} className="border-t border-border">
              <td className="px-3 py-2 text-muted-foreground">{field}</td>
              <td className="px-3 py-2">{value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/**
 * Recorded calls, newest first. The first three stay visible.
 *
 * @param {Array} props.calls Up to 50 call rows. No phone numbers.
 * @param {number} props.count Total recorded calls, 0 or more.
 */
function CallHistory({ calls, count }) {
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? calls : calls.slice(0, 3);
  return (
    <section className="rounded-md border border-border p-3" data-testid="customer-call-history">
      <h2 className="text-base font-semibold">Call history</h2>
      {shown.length === 0 && (
        <p className="mt-2 text-sm text-muted-foreground">No calls recorded yet.</p>
      )}
      <ol className="mt-2 space-y-3">
        {shown.map((call, index) => (
          <li key={call.id || index} className="text-sm">
            <p className="font-medium">
              {index + 1} {call.called_on || 'Call'} – {call.outcome_label || 'Called'}
            </p>
            <p className="text-muted-foreground">
              {[call.called_by, call.request_summary].filter(Boolean).join(' · ')}
            </p>
          </li>
        ))}
      </ol>
      {count > calls.length && (
        <p className="mt-2 text-xs text-muted-foreground">
          Showing the latest {calls.length} of {count}.
        </p>
      )}
      {calls.length > 3 && !showAll && (
        <Button type="button" variant="outline" className="mt-3 w-full" onClick={() => setShowAll(true)}>
          <Clock className="mr-1 h-4 w-4" />
          View complete call history
        </Button>
      )}
    </section>
  );
}

/**
 * One customer's profile, orders, and debt ledger.
 *
 * An admin can move a posted debt payment from the Debt & payments tab onto
 * another active customer. The payment amount moves. Sales stay unless the
 * admin also ticks that box in the dialog. No phone numbers are shown there.
 */
export default function CustomerDetailPage() {
  const { customerId } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = searchParams.get('tab') === 'ledger' ? 'ledger' : 'orders';

  const [loading, setLoading] = useState(true);
  const [payload, setPayload] = useState(null);
  const [ordersPage, setOrdersPage] = useState(1);
  const [ledgerPage, setLedgerPage] = useState(1);
  const { ordering: ordersOrdering, setOrdering: setOrdersOrdering } = useListOrdering();
  const { ordering: ledgerOrdering, setOrdering: setLedgerOrdering } = useListOrdering();
  const [selectedSale, setSelectedSale] = useState(null);
  const [saleDetailOpen, setSaleDetailOpen] = useState(false);
  const [selectedPayment, setSelectedPayment] = useState(null);
  const [paymentDetailOpen, setPaymentDetailOpen] = useState(false);
  const [paymentDetailLoading, setPaymentDetailLoading] = useState(false);
  const [refundSale, setRefundSale] = useState(null);
  const [refundSubmitting, setRefundSubmitting] = useState(false);
  const [rollbackSale, setRollbackSale] = useState(null);
  const [rollbackSubmitting, setRollbackSubmitting] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const [movingPayment, setMovingPayment] = useState(null);
  const [editOpen, setEditOpen] = useState(false);
  const [formData, setFormData] = useState(EMPTY_CUSTOMER_FORM);
  const [formErrors, setFormErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [showCommitConfirm, setShowCommitConfirm] = useState(false);
  const activitySectionRef = useRef(null);

  const { permissions } = getStoredAuth();
  const { settings: customerModuleSettings } = useModuleSettings('customers');
  const { settings: storeSettings } = useStoreSettings();
  const canEdit = canEditCustomer(customerModuleSettings, permissions, {
    isManagerOrAdmin: isManagerOrAdminFromStorage(),
  });
  const showCustomerType = customersShowCustomerType(customerModuleSettings);
  const showTaxId = customersShowTaxId(customerModuleSettings);
  const showNotes = customersShowNotes(customerModuleSettings);
  const showStatus = customersShowStatus(customerModuleSettings, storeSettings);
  const canViewDebt = hasPermission(permissions, 'debt_management', 'view');
  const canCollect = hasPermission(permissions, 'debt_management', 'update');
  const isAdmin = userHasAdminSaleOverride();
  const canRefund = userCanRefundSales(permissions, { isAdmin });
  const canRollback = userCanRollbackSales(permissions);
  const canUnvoid = userCanUnvoidSales(permissions, { isAdmin });
  const canReturnForCorrection = isAdmin;
  const canMoveDebtPayment =
    (isAdmin || hasPermission(permissions, 'debt_management', 'correct')) &&
    isModuleFeatureEnabled('customers', 'transfer_customer_on_collection', true);

  const load = useCallback(async () => {
    if (!customerId) return;
    setLoading(true);
    try {
      const res = await customersAPI.detail(customerId, {
        orders_page: ordersPage,
        orders_page_size: 25,
        ledger_page: ledgerPage,
        ledger_page_size: 50,
        ...(ordersOrdering ? { orders_ordering: ordersOrdering } : {}),
        ...(ledgerOrdering ? { ledger_ordering: ledgerOrdering } : {}),
      });
      setPayload(res.data);
    } catch (err) {
      setPayload(null);
      toast.error(err.response?.data?.error || err.message || 'Could not load customer');
    } finally {
      setLoading(false);
    }
  }, [customerId, ordersPage, ledgerPage, ordersOrdering, ledgerOrdering]);

  useEffect(() => {
    load();
  }, [load]);

  const setTab = (next) => {
    setSearchParams((prev) => {
      const p = new URLSearchParams(prev);
      if (next === 'orders') p.delete('tab');
      else p.set('tab', next);
      return p;
    });
  };

  /**
   * Switch Orders / Debt & payments and scroll the activity tables into view.
   *
   * @param {'orders'|'ledger'} next Tab id. Only these two values are valid.
   * @returns {void}
   */
  const goToActivityTab = (next) => {
    setTab(next);
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        activitySectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  };

  /**
   * Open the invoices list filtered to this customer's name / code.
   *
   * @returns {void}
   */
  const openCustomerInvoices = () => {
    const q = (customer?.name || customer?.customer_code || '').trim();
    navigate(q ? `/invoices?search=${encodeURIComponent(q)}` : '/invoices');
  };

  const customer = payload?.customer;
  const standing = payload?.standing_summary;
  const orders = payload?.orders || [];
  const ledger = payload?.ledger || [];
  const ordersPagination = payload?.orders_pagination;
  const ledgerPagination = payload?.ledger_pagination;

  const walletDebt = useMemo(
    () => getWalletDebtAmount(customer?.wallet_balance),
    [customer?.wallet_balance]
  );

  const openSale = async (order) => {
    try {
      const res = await salesAPI.get(order.id);
      setSelectedSale(res.data);
      setSaleDetailOpen(true);
    } catch (err) {
      toast.error(err.response?.data?.error || err.message);
    }
  };

  const openMovePayment = (entry) => {
    if (!debtPaymentCanBeMoved(entry)) return;
    setMovingPayment({
      ...entry,
      kind: 'debt_settlement',
      customer_id: customer?.id || Number(customerId),
      customer_name: customer?.name || '',
    });
  };

  const openPayment = async (entry) => {
    if (!entry?.id || !isDebtRepaymentRow(entry)) return;
    const seed = {
      ...entry,
      kind: 'debt_settlement',
      customer_id: customer?.id || Number(customerId),
      customer_name: customer?.name || '',
      customer_phone: customer?.phone || '',
      customer_code: customer?.customer_code || '',
    };
    setSelectedPayment(seed);
    setPaymentDetailOpen(true);
    setPaymentDetailLoading(true);
    try {
      const res = await customersAPI.walletSettlementDetail(entry.id);
      setSelectedPayment({
        ...res.data,
        customer_id: res.data.customer_id || seed.customer_id,
        customer_name: res.data.customer_name || seed.customer_name,
        customer_phone: res.data.customer_phone || seed.customer_phone,
        customer_code: res.data.customer_code || seed.customer_code,
      });
    } catch {
      /* ledger row is enough */
    } finally {
      setPaymentDetailLoading(false);
    }
  };

  const handleRefundSubmit = async (body) => {
    if (!refundSale) return;
    setRefundSubmitting(true);
    try {
      const res = await salesAPI.refund(refundSale.id, body);
      handleSaleRefundResponse(res, {
        onApplied: () => toast.success('Sale refunded'),
        onPending: () => toast.success(saleCancellationPendingToastMessage()),
        onRequiresApproval: () => {
          toast.warning(saleCancellationPendingToastMessage());
        },
        onImmediate: () => toast.success('Sale refunded'),
      });
      setRefundSale(null);
      load();
    } catch (err) {
      toast.error(err.response?.data?.error || err.message);
    } finally {
      setRefundSubmitting(false);
    }
  };

  const handleRollbackSubmit = async (payload) => {
    if (!rollbackSale) return;
    setRollbackSubmitting(true);
    try {
      const res = await salesAPI.rollback(rollbackSale.id, payload);
      handleSaleRefundResponse(res, {
        onApplied: (data) => toast.success(`Sale rolled back as ${data.refund_number}`),
        onPending: () => toast.success(saleCancellationPendingToastMessage()),
      });
      setRollbackSale(null);
      load();
    } catch (err) {
      toast.error(err.response?.data?.error || err.message || 'Rollback failed');
    } finally {
      setRollbackSubmitting(false);
    }
  };

  const openEdit = async () => {
    if (!customer) return;
    setFormData(customerFormFromRecord(customer));
    setFormErrors({});
    setEditOpen(true);
    try {
      const res = await customersAPI.get(customer.id);
      setFormData(customerFormFromRecord(res.data));
    } catch (_err) {
      // Keep the profile already on screen if the full record cannot load.
    }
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

  const handleEditSubmit = (e) => {
    e?.preventDefault?.();
    const errors = validateCustomerForm(formData, { requireGender: false });
    setFormErrors(errors);
    if (Object.keys(errors).length > 0) {
      toast.error(Object.values(errors)[0]);
      return;
    }
    setShowCommitConfirm(true);
  };

  const confirmEdit = async () => {
    if (saving || !customer) return;
    setSaving(true);
    try {
      await customersAPI.update(customer.id, customerSavePayload(formData));
      toast.success('Duka updated');
      setShowCommitConfirm(false);
      setEditOpen(false);
      load();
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

  if (loading && !payload) {
    return <PageLoading rows={8} showStats />;
  }

  if (!customer) {
    return (
      <PageShell>
        <EmptyState
          icon={Users}
          title="Customer not found"
          description="This customer may have been removed or you do not have access."
          actionLabel="Back to customers"
          onAction={() => navigate('/customers')}
        />
      </PageShell>
    );
  }

  return (
    <PageShell>
      <PageHeader
        title={customer.name}
        description={
          [
            customer.customer_code,
            customer.phone,
            standingLabel(customer.standing),
          ]
            .filter(Boolean)
            .join(' · ')
        }
      >
        <Button variant="outline" size="sm" asChild>
          <Link to="/customers">
            <ArrowLeft className="mr-1 h-4 w-4" />
            Customers
          </Link>
        </Button>
        {canEdit && (
          <Button variant="outline" size="sm" onClick={openEdit}>
            <Pencil className="mr-1 h-4 w-4" />
            Edit
          </Button>
        )}
        {canViewDebt && walletDebt > 0 && (
          <Button variant="outline" size="sm" asChild>
            <Link to="/customers/debt">Debt board</Link>
          </Button>
        )}
        {canCollect && walletDebt > 0 && (
          <Button size="sm" onClick={() => setPayOpen(true)}>
            Receive payment
          </Button>
        )}
      </PageHeader>

      <div className="flex flex-wrap items-center gap-2" data-testid="customer-classification">
        <CustomerClassificationBadges
          engagementTier={customer.engagement_tier}
          buyerSegment={customer.buyer_segment}
          size="md"
        />
        {customer.engagement_tier === 'buyer' && Number(customer.purchase_count) > 0 ? (
          <span className="text-sm text-muted-foreground">
            {formatPurchaseCount(customer.purchase_count)}
            {customer.last_purchased_at
              ? ` · last ${formatDateTime(customer.last_purchased_at)}`
              : ''}
          </span>
        ) : null}
        {customer.engagement_tier === 'prospect' ? (
          <span className="text-sm text-muted-foreground">
            No completed Omuwenga purchases yet
          </span>
        ) : null}
      </div>

      <section
        className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
        data-testid="customer-standing-cards"
        aria-label="Customer standing summary"
      >
        <SummaryCard
          label="Wallet debt"
          value={formatCurrency(standing?.wallet_debt || 0)}
          icon={TrendingDown}
          tone={walletDebt > 0 ? 'warning' : 'default'}
          onClick={() => goToActivityTab('ledger')}
          pressed={tab === 'ledger'}
          testId="customer-card-wallet-debt"
        />
        <SummaryCard
          label="Invoice outstanding"
          value={formatCurrency(standing?.total_outstanding || 0)}
          icon={Receipt}
          onClick={openCustomerInvoices}
          testId="customer-card-invoice-outstanding"
        />
        <SummaryCard
          label="Lifetime sales"
          value={formatCurrency(standing?.lifetime_sales_total || 0)}
          icon={Wallet}
          subtext={`${standing?.lifetime_orders || 0} orders`}
          onClick={() => goToActivityTab('orders')}
          pressed={tab === 'orders'}
          testId="customer-card-lifetime-sales"
        />
        <SummaryCard
          label="Debt collected"
          value={formatCurrency(standing?.total_debt_collected || 0)}
          icon={Users}
          subtext={`Incurred ${formatCurrency(standing?.total_debt_incurred || 0)}`}
          onClick={() => goToActivityTab('ledger')}
          pressed={tab === 'ledger'}
          testId="customer-card-debt-collected"
        />
      </section>

      <CustomerFacts customer={customer} />
      {payload?.calls_enabled !== false && (
        <CallHistory
          calls={payload?.calls || []}
          count={payload?.calls_count || 0}
        />
      )}

      <section
        ref={activitySectionRef}
        className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_280px]"
        data-testid="customer-activity-section"
      >
        <div className="space-y-4">
          <div className="flex gap-1 border-b border-border">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={
                  tab === t.id
                    ? 'border-b-2 border-primary px-3 py-2 text-sm font-medium text-foreground'
                    : 'px-3 py-2 text-sm text-muted-foreground hover:text-foreground'
                }
              >
                {t.label}
              </button>
            ))}
          </div>

          {tab === 'orders' ? (
            <ListPaginationRail
              page={ordersPagination?.page || ordersPage}
              pageSize={ordersPagination?.page_size || 25}
              totalCount={ordersPagination?.count || 0}
              ordering={ordersOrdering}
              onOrderingChange={setOrdersOrdering}
              onPageChange={setOrdersPage}
            >
              {orders.length === 0 ? (
                <EmptyState
                  icon={Receipt}
                  title="No orders yet"
                  description="Sales linked to this customer will appear here."
                />
              ) : (
                <DataTable>
                  <DataTableHeader>
                    <DataTableHead sortKey="name" ordering={ordersOrdering} onOrderingChange={setOrdersOrdering}>
                      Sale
                    </DataTableHead>
                    <DataTableHead sortKey="saved" ordering={ordersOrdering} onOrderingChange={setOrdersOrdering}>
                      When
                    </DataTableHead>
                    <DataTableHead align="right">Total</DataTableHead>
                    <DataTableHead align="right">Paid</DataTableHead>
                    <DataTableHead align="right">Debt</DataTableHead>
                    <DataTableHead>Status</DataTableHead>
                  </DataTableHeader>
                  <DataTableBody>
                    {orders.map((order) => (
                      <DataTableRow
                        key={order.id}
                        className="cursor-pointer"
                        onClick={() => openSale(order)}
                      >
                        <DataTableCell className="font-medium">
                          <span className="inline-flex items-center gap-1.5">
                            <SaleChannelIcon channel={order.client_channel} />
                            {order.sale_number}
                          </span>
                        </DataTableCell>
                        <DataTableCell className="text-muted-foreground text-sm whitespace-nowrap">
                          {formatDateTime(order.occurred_at || order.created_at)}
                        </DataTableCell>
                        <DataTableCell align="right" className="tabular-nums">
                          {formatCurrency(order.total)}
                        </DataTableCell>
                        <DataTableCell align="right" className="tabular-nums">
                          {formatCurrency(order.paid_amount)}
                        </DataTableCell>
                        <DataTableCell align="right" className="tabular-nums">
                          {formatCurrency(order.debt_amount)}
                        </DataTableCell>
                        <DataTableCell>
                          <Badge
                            variant={
                              order.payment_status === 'paid' ? 'secondary' : 'destructive'
                            }
                          >
                            {order.payment_status}
                          </Badge>
                        </DataTableCell>
                      </DataTableRow>
                    ))}
                  </DataTableBody>
                </DataTable>
              )}
            </ListPaginationRail>
          ) : (
            <ListPaginationRail
              page={ledgerPagination?.page || ledgerPage}
              pageSize={ledgerPagination?.page_size || 50}
              totalCount={ledgerPagination?.count || 0}
              ordering={ledgerOrdering}
              onOrderingChange={setLedgerOrdering}
              onPageChange={setLedgerPage}
            >
              {ledger.length === 0 ? (
                <EmptyState
                  icon={Wallet}
                  title="No wallet transactions"
                  description="Debt from partial POS payments and settlements will show here."
                />
              ) : (
                <DataTable>
                  <DataTableHeader>
                    <DataTableHead sortKey="saved" ordering={ledgerOrdering} onOrderingChange={setLedgerOrdering}>
                      When
                    </DataTableHead>
                    <DataTableHead sortKey="name" ordering={ledgerOrdering} onOrderingChange={setLedgerOrdering}>
                      Type
                    </DataTableHead>
                    <DataTableHead>Settlement</DataTableHead>
                    <DataTableHead>Debt flow</DataTableHead>
                    <DataTableHead align="right">Amount</DataTableHead>
                    <DataTableHead align="right">Balance</DataTableHead>
                  </DataTableHeader>
                  <DataTableBody>
                    {ledger.map((entry) => {
                      const isRepayment = isDebtRepaymentRow(entry);
                      const canMoveRow = canMoveDebtPayment && debtPaymentCanBeMoved(entry);
                      return (
                      <DataTableRow
                        key={entry.id}
                        className={
                          isRepayment
                            ? 'cursor-pointer bg-muted/60 hover:bg-muted/80'
                            : undefined
                        }
                        onClick={isRepayment ? () => openPayment(entry) : undefined}
                        data-testid={isRepayment ? `debt-repayment-row-${entry.id}` : undefined}
                      >
                        <DataTableCell className="text-sm text-muted-foreground whitespace-nowrap">
                          {formatDateTime(entry.occurred_at || entry.created_at)}
                        </DataTableCell>
                        <DataTableCell>
                          <div className="font-medium text-sm">
                            {ledgerSourceLabel(entry.source_type, entry.notes)}
                          </div>
                          {entry.sale_number && (
                            <div className="text-xs text-muted-foreground">
                              {entry.sale_number}
                            </div>
                          )}
                        </DataTableCell>
                        <DataTableCell
                          className="text-sm text-muted-foreground max-w-xs"
                          onClick={isRepayment ? (e) => e.stopPropagation() : undefined}
                        >
                          {isRepayment ? (
                            <div className="space-y-1">
                              <div>{formatSettlementMeta(entry) || '—'}</div>
                              {canMoveRow ? (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  data-testid={`move-debt-payment-${entry.id}`}
                                  aria-label="Move this payment to another customer"
                                  onClick={() => openMovePayment(entry)}
                                >
                                  Move
                                </Button>
                              ) : null}
                              {entry.receipt_image_url ? (
                                <ReceiptImageLink
                                  url={entry.receipt_image_url}
                                  label="Payment screenshot"
                                />
                              ) : null}
                            </div>
                          ) : (
                            '—'
                          )}
                        </DataTableCell>
                        <DataTableCell className="text-sm text-muted-foreground max-w-md">
                          {formatDebtTrail(entry)}
                        </DataTableCell>
                        <DataTableCell
                          align="right"
                          className={
                            isRepayment
                              ? 'tabular-nums font-semibold text-foreground'
                              : 'tabular-nums font-medium'
                          }
                        >
                          {formatCurrency(entry.amount)}
                        </DataTableCell>
                        <DataTableCell align="right" className="tabular-nums text-sm">
                          {formatCurrency(entry.balance_after)}
                        </DataTableCell>
                      </DataTableRow>
                      );
                    })}
                  </DataTableBody>
                </DataTable>
              )}
            </ListPaginationRail>
          )}
        </div>

        <aside className="space-y-4 rounded-lg border border-border p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-medium uppercase tracking-wide text-muted-foreground">
              Profile
            </h2>
            {canEdit && (
              <Button variant="ghost" size="sm" onClick={openEdit}>
                <Pencil className="mr-1 h-3.5 w-3.5" />
                Edit
              </Button>
            )}
          </div>
          <CustomerWalletBalance balance={customer.wallet_balance} />
          <dl className="space-y-3 text-sm">
            {customer.owner_name && (
              <div className="flex gap-2">
                <User className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                <div>
                  <dt className="text-muted-foreground">Owner</dt>
                  <dd>{customer.owner_name}</dd>
                </div>
              </div>
            )}
            {customer.phone && (
              <div className="flex gap-2">
                <Phone className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                <div>
                  <dt className="text-muted-foreground">Phone</dt>
                  <dd>{customer.phone}</dd>
                </div>
              </div>
            )}
            {customer.email && (
              <div className="flex gap-2">
                <Mail className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                <div>
                  <dt className="text-muted-foreground">Email</dt>
                  <dd className="break-all">{customer.email}</dd>
                </div>
              </div>
            )}
            {(formatCustomerPlaceLine(customer) ||
              customerHasLocationPing(customer)) && (
              <div className="flex gap-2">
                <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                <div>
                  <dt className="text-muted-foreground">Location</dt>
                  <dd className="space-y-1">
                    {formatCustomerPlaceLine(customer) ? (
                      <span className="block">{formatCustomerPlaceLine(customer)}</span>
                    ) : null}
                    {customerHasLocationPing(customer) ? (
                      <span className="block">
                        <span className="text-muted-foreground">Pinned: </span>
                        {customerMapsUrl(customer) ? (
                          <a
                            href={customerMapsUrl(customer)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-primary underline-offset-2 hover:underline"
                          >
                            {formatCustomerLocationPing(customer)}
                          </a>
                        ) : (
                          formatCustomerLocationPing(customer)
                        )}
                        {Number.isFinite(Number(customer.location_accuracy)) ? (
                          <span className="text-muted-foreground">
                            {` · ±${Math.round(Number(customer.location_accuracy))} m`}
                          </span>
                        ) : null}
                      </span>
                    ) : null}
                  </dd>
                </div>
              </div>
            )}
            {customer.notes && (
              <div>
                <dt className="text-muted-foreground">Notes</dt>
                <dd className="mt-1 whitespace-pre-wrap">{customer.notes}</dd>
              </div>
            )}
            {customer.contact_person && (
              <div>
                <dt className="text-muted-foreground">Contact person</dt>
                <dd className="mt-1">{customer.contact_person}</dd>
              </div>
            )}
          </dl>
        </aside>
      </section>

      <PaymentDetailDialog
        payment={selectedPayment}
        open={paymentDetailOpen}
        loading={paymentDetailLoading}
        canTransfer={canMoveDebtPayment && debtPaymentCanBeMoved(selectedPayment)}
        onTransfer={() => {
          if (selectedPayment) setMovingPayment(selectedPayment);
          setPaymentDetailOpen(false);
        }}
        onOpenChange={(open) => {
          setPaymentDetailOpen(open);
          if (!open) setSelectedPayment(null);
        }}
      />
      <TransferCollectionCustomerDialog
        open={Boolean(movingPayment)}
        collection={movingPayment}
        onOpenChange={(open) => {
          if (!open) setMovingPayment(null);
        }}
        onSaved={() => {
          setMovingPayment(null);
          load();
        }}
      />
      <SaleDetailDialog
        sale={selectedSale}
        open={saleDetailOpen}
        onOpenChange={setSaleDetailOpen}
        canRefund={canRefund}
        canRollback={canRollback}
        canUnvoid={canUnvoid}
        canReturnForCorrection={canReturnForCorrection}
        onReturned={() => {
          setSaleDetailOpen(false);
          load();
        }}
        onUnvoided={(updated) => {
          setSelectedSale(updated);
          load();
        }}
        onRefund={(sale) => {
          setSaleDetailOpen(false);
          setRefundSale(sale);
        }}
        onRollback={(sale) => {
          setSaleDetailOpen(false);
          setRollbackSale(sale);
        }}
        onUpdated={(updated) => {
          setSelectedSale(updated);
          load();
        }}
      />

      <RefundSaleDialog
        sale={refundSale}
        open={!!refundSale}
        onOpenChange={(open) => {
          if (!open) setRefundSale(null);
        }}
        submitting={refundSubmitting}
        onSubmit={handleRefundSubmit}
      />

      <SaleRollbackDialog
        sale={rollbackSale}
        open={!!rollbackSale}
        onOpenChange={(open) => {
          if (!open) setRollbackSale(null);
        }}
        submitting={rollbackSubmitting}
        onSubmit={handleRollbackSubmit}
      />

      <CenterScreenLoader
        open={refundSubmitting || rollbackSubmitting}
        label={
          refundSubmitting
            ? 'Submitting void for approval…'
            : rollbackSubmitting
              ? 'Submitting rollback for approval…'
              : 'Loading…'
        }
      />

      <ReceiveWalletPaymentDialog
        open={payOpen}
        customer={customer}
        onOpenChange={setPayOpen}
        onSuccess={() => {
          setPayOpen(false);
          dispatchNavBadgesRefresh();
          load();
        }}
      />

      <CustomerFormDialog
        open={editOpen}
        onOpenChange={(next) => {
          if (saving) return;
          setEditOpen(next);
          if (!next) setShowCommitConfirm(false);
        }}
        editing={customer}
        formData={formData}
        formErrors={formErrors}
        onChange={updateField}
        onSubmit={handleEditSubmit}
        saving={saving}
        showCustomerType={showCustomerType}
        showTaxId={showTaxId}
        showNotes={showNotes}
        showStatus={showStatus}
      />
      <CommitConfirm
        open={showCommitConfirm}
        onOpenChange={(open) => {
          if (!open && !saving) setShowCommitConfirm(false);
        }}
        title="Update this duka?"
        description="Review the customer details, then confirm to save."
        rows={customerCommitRows(formData, { isEdit: true })}
        submitting={saving}
        confirmText="Confirm & update"
        onConfirm={confirmEdit}
      />
    </PageShell>
  );
}
