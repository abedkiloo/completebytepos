import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ExternalLink, RotateCcw } from 'lucide-react';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import SaleChannelIcon, { saleChannelLabel } from './SaleChannelIcon';
import SaleOriginBadge from './SaleOriginBadge';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';
import { formatCurrency, formatDateTime } from '../../utils/formatters';
import { saleIsRefundable, saleIsRollbackable, saleIsUnvoidable } from '../../utils/saleRefund';
import HelpHint from '../Shared/HelpHint';
import {
  saleAmountRefunded,
  saleAppliedPaid,
  saleChangeDue,
  saleFinalStatusLabel,
  saleHasRefundActivity,
  saleItemVariantLabel,
  saleNetBalanceDue,
  saleNetPaymentStatusLabel,
  normalizeSaleForReceipt,
} from '../../utils/saleItemDisplay';
import {
  SALE_AWAITING_APPROVAL_MESSAGE,
  saleIsAwaitingApproval,
  saleNeedsSalespersonAction,
  saleReceiptBlockedReason,
  saleRejectionReason,
  saleCanAdminReturnForCorrection,
  saleCanPermanentlyDiscard,
  saleDateInputValue,
  saleMaxCorrectableDateInput,
  userCanCorrectSaleDate,
  userHasAdminSaleOverride,
} from '../../utils/saleCompletionApproval';
import { salesAPI } from '../../services/api';
import { getStoredAuth, hasPermission } from '../../utils/roleAccess';
import { isModuleFeatureEnabled } from '../../utils/moduleFeatures';
import TransferSaleCustomerDialog from './TransferSaleCustomerDialog';
import TransferSaleStaffDialog from './TransferSaleStaffDialog';
import { toast } from '../../utils/toast';
import { hasDuplicateSaleLines } from '../../utils/detectDuplicateSaleLines';
import { useStoreSettings } from '../../hooks/useStoreSettings';
import { resolveStoreName } from '../../utils/storeBranding';
import ReceiptImageLink from '../Shared/ReceiptImageLink';
import { salePaymentMethodLabel } from '../../utils/saleItemDisplay';
import SaleActivityTrail from './SaleActivityTrail';

export default function SaleDetailDialog({
  sale,
  open,
  onOpenChange,
  onRefund,
  canRefund = false,
  onRollback,
  canRollback = false,
  canUnvoid = false,
  onUnvoided,
  onPrint,
  canReturnForCorrection = false,
  onReturned,
  onDiscarded,
  onUpdated,
  showCustomerName = true,
  showAdminDetails = true,
}) {
  const navigate = useNavigate();
  const { settings } = useStoreSettings();
  const storeName = resolveStoreName(settings);
  const [showReturn, setShowReturn] = useState(false);
  const [returnReason, setReturnReason] = useState('');
  const [clearPayment, setClearPayment] = useState(false);
  const [returning, setReturning] = useState(false);
  const [showUnvoid, setShowUnvoid] = useState(false);
  const [unvoidReason, setUnvoidReason] = useState('');
  const [unvoiding, setUnvoiding] = useState(false);
  const [showDiscard, setShowDiscard] = useState(false);
  const [discardReason, setDiscardReason] = useState('');
  const [discardConfirmNumber, setDiscardConfirmNumber] = useState('');
  const [discarding, setDiscarding] = useState(false);
  const [saleDate, setSaleDate] = useState(() => saleDateInputValue(sale?.occurred_at || sale?.created_at));
  const [savingDate, setSavingDate] = useState(false);
  const [showMoveCustomer, setShowMoveCustomer] = useState(false);
  const [showMoveStaff, setShowMoveStaff] = useState(false);
  const actionPanelRef = useRef(null);

  useEffect(() => {
    if (showReturn || showUnvoid || showDiscard) {
      actionPanelRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    }
  }, [showReturn, showUnvoid, showDiscard]);

  useEffect(() => {
    setShowReturn(false);
    setReturnReason('');
    // Keep previously keyed payment by default so POS/edit pre-fills it and avoids double entry.
    setClearPayment(false);
    setShowUnvoid(false);
    setUnvoidReason('');
    setShowDiscard(false);
    setDiscardReason('');
    setDiscardConfirmNumber('');
    setSaleDate(saleDateInputValue(sale?.occurred_at || sale?.created_at));
    setShowMoveCustomer(false);
    setShowMoveStaff(false);
  }, [sale?.id, sale?.occurred_at, sale?.created_at, sale?.amount_paid]);

  if (!sale) return null;

  const receiptSale = normalizeSaleForReceipt(sale);
  const finalStatus = saleFinalStatusLabel(sale);
  const duplicateLines = hasDuplicateSaleLines(sale.items);
  const refundedAmount = saleAmountRefunded(sale);
  const hasRefund = saleHasRefundActivity(sale);
  const balanceDue = saleNetBalanceDue(sale);
  const paymentStatus = saleNetPaymentStatusLabel(sale);
  const returnedToSalesperson = saleNeedsSalespersonAction(sale);
  const managerComment = saleRejectionReason(sale);
  const receiptBlocked = saleReceiptBlockedReason(sale);
  const canReturn = canReturnForCorrection && saleCanAdminReturnForCorrection(sale);
  const canDiscard =
    canReturnForCorrection && saleCanPermanentlyDiscard(sale);
  const canCorrectDate =
    sale.status !== 'cancelled' &&
    (sale.can_correct_date === true || userCanCorrectSaleDate());
  const auth = getStoredAuth();
  const canMoveCustomer =
    sale.status === 'completed' &&
    (userHasAdminSaleOverride(auth) ||
      hasPermission(auth.permissions, 'debt_management', 'correct')) &&
    isModuleFeatureEnabled('sales', 'transfer_sale_customer', true);
  const staffRole = auth?.profile?.custom_role?.name || '';
  const canMoveStaff =
    sale.status === 'completed' &&
    (userHasAdminSaleOverride(auth) ||
      staffRole === 'Super Admin' ||
      staffRole === 'Admin' ||
      staffRole === 'Administrator') &&
    isModuleFeatureEnabled('sales', 'transfer_sale_staff', true);
  const originalSaleDate = saleDateInputValue(sale.occurred_at || sale.created_at);
  const saleDateChanged = Boolean(saleDate) && saleDate !== originalSaleDate;

  const isCancelledRestore = sale?.status === 'cancelled';
  const unvoidLabel = isCancelledRestore ? 'Uncancel' : 'Unvoid';

  const returnForCorrection = async () => {
    if (!returnReason.trim()) {
      toast.warning('Please say why you are returning this sale');
      return;
    }
    setReturning(true);
    try {
      const res = await salesAPI.rejectComplete(sale.id, {
        rejection_reason: returnReason.trim(),
        clear_payment: Boolean(clearPayment),
      });
      toast.success(
        clearPayment
          ? 'Sale returned unpaid — payment cleared. Salesperson must resend for admin approval.'
          : 'Sale returned to the salesperson for correction.',
      );
      onReturned?.(res.data);
      onOpenChange(false);
    } catch (err) {
      const data = err.response?.data;
      toast.error(
        data?.error || data?.rejection_reason || data?.detail || 'Could not return this sale'
      );
    } finally {
      setReturning(false);
    }
  };

  const confirmUnvoid = async () => {
    if (!unvoidReason.trim()) {
      toast.warning(
        isCancelledRestore
          ? 'Please say why you are restoring this cancelled sale'
          : 'Please say why you are unvoiding this sale'
      );
      return;
    }
    setUnvoiding(true);
    try {
      const res = await salesAPI.unvoid(sale.id, { reason: unvoidReason.trim() });
      toast.success(
        isCancelledRestore
          ? 'Sale restored to holding — fix it on Terminal if needed.'
          : 'Sale unvoided — stock and customer debt restored.'
      );
      onUnvoided?.(res.data);
      onUpdated?.(res.data);
      setShowUnvoid(false);
      setUnvoidReason('');
    } catch (err) {
      const data = err.response?.data;
      toast.error(
        data?.error || data?.reason?.[0] || data?.detail || 'Could not restore this sale'
      );
    } finally {
      setUnvoiding(false);
    }
  };

  const permanentlyDiscard = async () => {
    if (!discardReason.trim()) {
      toast.warning('Please say why you are permanently removing this sale');
      return;
    }
    if (discardConfirmNumber.trim() !== String(sale.sale_number || '').trim()) {
      toast.warning(`Type the sale number ${sale.sale_number} to confirm removal`);
      return;
    }
    setDiscarding(true);
    try {
      const res = await salesAPI.discardReturned(sale.id, {
        confirm: true,
        confirm_sale_number: discardConfirmNumber.trim(),
        reason: discardReason.trim(),
      });
      toast.success(
        res.data?.message ||
          `Sale ${sale.sale_number} was permanently removed from history and reports.`
      );
      onDiscarded?.(res.data);
      onOpenChange(false);
    } catch (err) {
      const data = err.response?.data;
      toast.error(
        data?.error || data?.detail || 'Could not permanently remove this sale'
      );
    } finally {
      setDiscarding(false);
    }
  };

  const saveSaleDate = async () => {
    if (!saleDateChanged) return;
    setSavingDate(true);
    try {
      const res = await salesAPI.correctDate(sale.id, { occurred_on: saleDate });
      toast.success('Sale date updated. Daily sales, reports, and books follow the new date.');
      onUpdated?.(res.data);
    } catch (err) {
      const data = err.response?.data;
      toast.error(
        data?.error || data?.occurred_on || data?.occurred_at || data?.detail || 'Could not change the sale date'
      );
    } finally {
      setSavingDate(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92dvh] w-[calc(100vw-1rem)] max-w-lg overflow-y-auto p-4 sm:p-6">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5">
              <SaleChannelIcon channel={sale.client_channel} className="h-4 w-4" />
              <span>Sale — {sale.sale_number}</span>
            </span>
            {showAdminDetails && duplicateLines ? (
              <Badge variant="outline" className="text-xs text-amber-800 border-amber-300">
                Duplicate lines
              </Badge>
            ) : null}
          </DialogTitle>
        </DialogHeader>

        {returnedToSalesperson ? (
          <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm">
            <p className="font-semibold text-amber-950">Needs correction</p>
            <p className="text-amber-900">
              This sale was returned. Open Correction Mode on Terminal, fix the cart or payment,
              then send it again. A sticky Daily note was also sent.
            </p>
            {managerComment ? (
              <p className="mt-1 text-amber-900">Manager comment: {managerComment}</p>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="border-amber-400 bg-white"
              data-testid="sale-detail-fix-on-terminal"
              onClick={() => {
                // Close the receipt pane first so it cannot sit on top of Terminal.
                onOpenChange(false);
                window.setTimeout(() => {
                  navigate(`/pos/billing?sale=${sale.id}`);
                }, 0);
              }}
            >
              <ExternalLink className="mr-1 h-3.5 w-3.5" />
              Fix on Terminal
            </Button>
          </div>
        ) : saleIsAwaitingApproval(sale) ? (
          <div className="rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-950">
            {SALE_AWAITING_APPROVAL_MESSAGE}
          </div>
        ) : null}

        <div className="receipt-content space-y-4 text-sm">
          <div className="receipt-info space-y-1">
            <p className="inline-flex items-center gap-1.5">
              <strong>{storeName}</strong>
              <SaleOriginBadge sale={sale} />
            </p>
            {saleChannelLabel(sale.client_channel) ? (
              <p className="inline-flex items-center gap-1.5">
                <strong>Recorded on:</strong>
                <SaleChannelIcon channel={sale.client_channel} />
                {saleChannelLabel(sale.client_channel)}
              </p>
            ) : null}
            <p>
              <strong>Date:</strong> {formatDateTime(sale.occurred_at || sale.created_at)}
            </p>
            {showCustomerName && sale.customer_name ? (
              <p>
                <strong>Customer:</strong> {sale.customer_name}
                {sale.customer_phone ? (
                  <span className="text-muted-foreground"> · {sale.customer_phone}</span>
                ) : null}
              </p>
            ) : null}
            {!showCustomerName && sale.customer_phone ? (
              <p>
                <strong>Phone:</strong> {sale.customer_phone}
              </p>
            ) : null}
            <p>
              <strong>Cashier:</strong> {sale.cashier_name || 'N/A'}
            </p>
          </div>

          <div className="receipt-items overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs uppercase text-muted-foreground">
                  <th className="pb-2 pr-2">Item</th>
                  <th className="pb-2 px-2 text-right">Qty</th>
                  <th className="pb-2 px-2 text-right">Price</th>
                  <th className="pb-2 pl-2 text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {receiptSale.items?.length ? (
                  receiptSale.items.map((item) => {
                    const variantLabel = saleItemVariantLabel(item);
                    return (
                      <tr key={item.id} className="border-b border-dashed border-border/60">
                        <td className="py-2 pr-2">
                          <div>{item.product_name || item.product?.name || 'Item'}</div>
                          {variantLabel ? (
                            <div className="text-xs text-muted-foreground">{variantLabel}</div>
                          ) : null}
                        </td>
                        <td className="py-2 px-2 text-right tabular-nums">{item.quantity}</td>
                        <td className="py-2 px-2 text-right tabular-nums">
                          {formatCurrency(item.unit_price)}
                        </td>
                        <td className="py-2 pl-2 text-right tabular-nums">
                          {formatCurrency(item.subtotal)}
                        </td>
                      </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan={4} className="py-4 text-center text-muted-foreground">
                      No items on this sale.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="receipt-summary space-y-1 border-t pt-3">
            <SummaryRow label="Subtotal" value={formatCurrency(receiptSale.subtotal)} />
            {parseFloat(receiptSale.tax_amount) > 0 ? (
              <SummaryRow label="Tax" value={formatCurrency(receiptSale.tax_amount)} />
            ) : null}
            {parseFloat(receiptSale.discount_amount) > 0 ? (
              <SummaryRow
                label="Discount"
                value={`-${formatCurrency(receiptSale.discount_amount)}`}
              />
            ) : null}
            <SummaryRow label="Total" value={formatCurrency(receiptSale.total)} strong />
            <SummaryRow
              label="Payment method"
              value={salePaymentMethodLabel(sale)}
            />
            {sale.payment_receipt_image_url ? (
              <div className="space-y-1 pt-1">
                <p className="text-muted-foreground">Payment screenshot</p>
                <ReceiptImageLink
                  url={sale.payment_receipt_image_url}
                  label="Payment screenshot"
                  variant="card"
                />
              </div>
            ) : null}
            <SummaryRow label="Amount paid" value={formatCurrency(saleAppliedPaid(receiptSale))} />
            {saleChangeDue(receiptSale) > 0 ? (
              <SummaryRow label="Change" value={formatCurrency(saleChangeDue(receiptSale))} />
            ) : null}
          </div>

          {(sale.shipping_address || sale.shipping_location) && (
            <div className="space-y-1 border-t border-dashed pt-3">
              <p className="font-semibold">Shipping</p>
              {sale.delivery_method ? (
                <p className="text-muted-foreground">
                  <strong>Method:</strong>{' '}
                  {sale.delivery_method.charAt(0).toUpperCase() + sale.delivery_method.slice(1)}
                </p>
              ) : null}
              {sale.shipping_address ? (
                <p className="text-muted-foreground">
                  <strong>Address:</strong> {sale.shipping_address}
                </p>
              ) : null}
              {sale.shipping_location ? (
                <p className="text-muted-foreground">
                  <strong>Location:</strong> {sale.shipping_location}
                </p>
              ) : null}
              {parseFloat(receiptSale.delivery_cost) > 0 ? (
                <p className="text-muted-foreground">
                  <strong>Delivery cost:</strong> {formatCurrency(receiptSale.delivery_cost)}
                </p>
              ) : null}
            </div>
          )}

          {sale.notes ? (
            <div className="border-t border-dashed pt-3">
              <p>
                <strong>Notes:</strong> {sale.notes}
              </p>
            </div>
          ) : null}
        </div>

        <SaleActivityTrail activity={sale.activity} className="print:hidden" />

        {showAdminDetails ? (
          <div className="space-y-1 rounded-md border bg-muted/30 px-3 py-2 text-sm">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Admin
            </p>
            {sale.is_late_entry ? (
              <SummaryRow label="Late entry" value="Yes" className="text-amber-800" />
            ) : null}
            {sale.occurred_at ? (
              <SummaryRow
                label="Sale date (books)"
                value={formatDateTime(sale.occurred_at)}
              />
            ) : null}
            <SummaryRow
              label="First recorded in system"
              value={formatDateTime(sale.created_at)}
            />
            {Array.isArray(sale.activity) &&
            sale.activity.some((e) => e?.kind === 'rejected') &&
            sale.occurred_at &&
            sale.created_at &&
            String(sale.occurred_at).slice(0, 10) !== String(sale.created_at).slice(0, 10) ? (
              <p className="pt-1 text-xs text-muted-foreground">
                Activity times (approve / return) are not the sale business day. Daily Sales
                and reports use Sale date above — correct it here if the books day is wrong.
              </p>
            ) : null}
            {sale.served_by_name ? (
              <SummaryRow label="Served by" value={sale.served_by_name} />
            ) : null}
            {sale.backfill_reason ? (
              <SummaryRow label="Entry reason" value={sale.backfill_reason} />
            ) : null}
            {sale.backfill_receipt_photo_url ? (
              <div className="space-y-1 pt-1">
                <p className="text-muted-foreground">Paper receipt</p>
                <ReceiptImageLink
                  url={sale.backfill_receipt_photo_url}
                  label="Paper receipt"
                  variant="card"
                />
              </div>
            ) : null}
            <SummaryRow label="Status" value={finalStatus} />
            <SummaryRow label="Payment status" value={paymentStatus} />
            {balanceDue > 0 ? (
              <SummaryRow
                label="Balance due"
                value={formatCurrency(balanceDue)}
                className="text-destructive"
              />
            ) : null}
            {hasRefund && refundedAmount > 0 ? (
              <SummaryRow
                label="Amount refunded"
                value={formatCurrency(refundedAmount)}
                className="text-amber-800"
              />
            ) : null}
            {parseFloat(sale.refundable_remaining) > 0 && sale.refund_status !== 'refunded' ? (
              <SummaryRow
                label="Still refundable"
                value={formatCurrency(sale.refundable_remaining)}
              />
            ) : null}
          </div>
        ) : null}

        {canCorrectDate ? (
          <div className="space-y-2 rounded-md border bg-muted/30 px-3 py-2 text-sm">
            <div className="flex items-center gap-1">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Sale date
              </p>
              <HelpHint actionKey="sale_correct_date" />
            </div>
            <p className="text-xs text-muted-foreground">
              Daily sales, reports, and the books use this date. The recorded time of day stays the same.
            </p>
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-[10rem] flex-1">
                <Label htmlFor={`sale-date-${sale.id}`} className="sr-only">
                  Sale date
                </Label>
                <Input
                  id={`sale-date-${sale.id}`}
                  type="date"
                  value={saleDate}
                  max={saleMaxCorrectableDateInput()}
                  onChange={(e) => setSaleDate(e.target.value)}
                />
              </div>
              <Button
                type="button"
                onClick={saveSaleDate}
                disabled={!saleDateChanged || savingDate}
              >
                {savingDate ? 'Saving…' : 'Save date'}
              </Button>
            </div>
          </div>
        ) : null}

        {canReturn && showReturn ? (
          <div
            ref={actionPanelRef}
            className="space-y-3 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-3 text-sm"
          >
            <p className="font-semibold">Return this sale to the salesperson</p>
            <p className="text-muted-foreground">
              {sale.status === 'completed'
                ? 'Stock, journal, and accounting for this sale will be reversed. After they edit it, the sale goes through approval again before it can affect stock and books.'
                : 'The salesperson must change the sale, then send it for approval again.'}
            </p>
            <div className="space-y-1">
              <Label htmlFor={`return-sale-${sale.id}`}>1. Reason *</Label>
              <Input
                id={`return-sale-${sale.id}`}
                value={returnReason}
                onChange={(event) => setReturnReason(event.target.value)}
                placeholder="Why should this sale be corrected?"
              />
            </div>
            <label
              className="flex items-start gap-2 text-sm"
              htmlFor={`clear-payment-${sale.id}`}
            >
              <input
                id={`clear-payment-${sale.id}`}
                type="checkbox"
                className="mt-0.5 h-4 w-4 shrink-0"
                checked={clearPayment}
                onChange={(event) => setClearPayment(event.target.checked)}
                data-testid="clear-payment-on-return"
              />
              <span>
                <span className="font-medium">2. Clear payment — sale was not paid (optional)</span>
                <span className="mt-0.5 block text-muted-foreground">
                  Leave unchecked to keep the keyed paid amount pre-filled so the agent can edit it
                  (for example 2,200 → 3,000). Clearing only zeros the till amount on the holding —
                  it does not put cash onto the customer wallet. Use this when nothing was actually paid.
                </span>
              </span>
            </label>
            <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="w-full sm:w-auto"
                onClick={() => setShowReturn(false)}
                disabled={returning}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                variant="destructive"
                className="w-full sm:w-auto"
                onClick={returnForCorrection}
                disabled={returning}
              >
                {returning ? 'Returning…' : 'Confirm return'}
              </Button>
            </div>
          </div>
        ) : null}

        {canUnvoid && saleIsUnvoidable(sale) && showUnvoid ? (
          <div
            className="space-y-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-sm"
            data-testid="sale-unvoid-panel"
          >
            <p className="font-semibold">
              {isCancelledRestore ? 'Restore this cancelled sale' : 'Unvoid this sale'}
            </p>
            <p className="text-muted-foreground">
              {isCancelledRestore
                ? 'The sale goes back on hold so it can be fixed or re-sent for approval.'
                : 'Stock and customer debt from this void will be restored.'}
            </p>
            <Label htmlFor={`unvoid-sale-${sale.id}`}>Reason</Label>
            <Input
              id={`unvoid-sale-${sale.id}`}
              value={unvoidReason}
              onChange={(event) => setUnvoidReason(event.target.value)}
              placeholder={
                isCancelledRestore
                  ? 'Why are you restoring this cancelled sale?'
                  : 'Why are you unvoiding this sale?'
              }
              autoFocus
            />
            <Button size="sm" onClick={confirmUnvoid} disabled={unvoiding}>
              {unvoiding ? 'Restoring…' : `Confirm ${unvoidLabel.toLowerCase()}`}
            </Button>
          </div>
        ) : null}

        {canDiscard && showDiscard ? (
          <div
            className="space-y-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm"
            data-testid="sale-discard-panel"
          >
            <p className="font-semibold">Permanently remove this returned sale</p>
            <p className="text-muted-foreground">
              Stock and money were already reversed when it was returned. This hides the
              sale from history and reports forever. Type the sale number to confirm.
            </p>
            <Label htmlFor={`discard-reason-${sale.id}`}>Reason</Label>
            <Input
              id={`discard-reason-${sale.id}`}
              value={discardReason}
              onChange={(event) => setDiscardReason(event.target.value)}
              placeholder="Why remove this sale permanently?"
            />
            <Label htmlFor={`discard-number-${sale.id}`}>
              Type {sale.sale_number} to confirm
            </Label>
            <Input
              id={`discard-number-${sale.id}`}
              value={discardConfirmNumber}
              onChange={(event) => setDiscardConfirmNumber(event.target.value)}
              placeholder={sale.sale_number}
              autoComplete="off"
            />
            <Button
              size="sm"
              variant="destructive"
              onClick={permanentlyDiscard}
              disabled={discarding}
              data-testid="confirm-permanent-discard"
            >
              {discarding ? 'Removing…' : 'Confirm permanent removal'}
            </Button>
          </div>
        ) : null}

        <DialogFooter className="flex-col-reverse gap-2 sm:flex-row sm:flex-wrap sm:justify-between">
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center sm:gap-1">
            {canRollback && saleIsRollbackable(sale) && onRollback ? (
              <span className="inline-flex items-center">
                <Button variant="destructive" onClick={() => onRollback(sale)}>
                  <RotateCcw className="mr-1 h-4 w-4" />
                  Roll back sale
                </Button>
                <HelpHint actionKey="sale_rollback" />
              </span>
            ) : null}
            {canRefund && saleIsRefundable(sale) && onRefund ? (
              <span className="inline-flex items-center">
                <Button variant="destructive" onClick={() => onRefund(sale)}>
                  <RotateCcw className="mr-1 h-4 w-4" />
                  Void / refund
                </Button>
                <HelpHint actionKey="sale_refund" />
              </span>
            ) : null}
            {canUnvoid && saleIsUnvoidable(sale) ? (
              <Button
                variant="outline"
                onClick={() => {
                  setShowReturn(false);
                  setShowDiscard(false);
                  setShowUnvoid((open) => !open);
                }}
                disabled={unvoiding}
              >
                <RotateCcw className="mr-1 h-4 w-4" />
                {unvoidLabel}
              </Button>
            ) : null}
            {canReturn ? (
              <span className="inline-flex items-center">
                <Button
                  variant="destructive"
                  onClick={() => {
                    setShowUnvoid(false);
                    setShowDiscard(false);
                    setShowReturn((open) => !open);
                  }}
                  disabled={returning}
                >
                  <RotateCcw className="mr-1 h-4 w-4" />
                  Return for correction
                </Button>
              </span>
            ) : null}
            {canMoveCustomer ? (
              <Button
                type="button"
                variant="outline"
                data-testid="sale-detail-move-customer"
                onClick={() => setShowMoveCustomer(true)}
              >
                Move this sale
              </Button>
            ) : null}
            {canMoveStaff ? (
              <Button
                type="button"
                variant="outline"
                data-testid="sale-detail-move-staff"
                onClick={() => setShowMoveStaff(true)}
              >
                Move to another salesperson
              </Button>
            ) : null}
            {canDiscard ? (
              <Button
                variant="destructive"
                onClick={() => {
                  setShowReturn(false);
                  setShowUnvoid(false);
                  setShowDiscard((open) => !open);
                }}
                disabled={discarding}
                data-testid="permanent-remove-sale"
              >
                Permanently remove
              </Button>
            ) : null}
          </div>
          <div className="flex w-full flex-col-reverse gap-2 sm:w-auto sm:flex-row">
            <Button variant="outline" className="w-full sm:w-auto" onClick={() => onOpenChange(false)}>
              Close
            </Button>
            {onPrint && !receiptBlocked ? (
              <Button className="w-full sm:w-auto" onClick={onPrint}>Print receipt</Button>
            ) : null}
          </div>
        </DialogFooter>
      </DialogContent>
      {showMoveCustomer ? (
        <TransferSaleCustomerDialog
          open
          sale={sale}
          onOpenChange={setShowMoveCustomer}
          onSaved={() => {
            setShowMoveCustomer(false);
            onUpdated?.();
          }}
        />
      ) : null}
      {showMoveStaff ? (
        <TransferSaleStaffDialog
          open
          sale={sale}
          onOpenChange={setShowMoveStaff}
          onSaved={() => {
            setShowMoveStaff(false);
            onUpdated?.();
          }}
        />
      ) : null}
    </Dialog>
  );
}

function SummaryRow({ label, value, strong = false, className = '' }) {
  return (
    <div className={`flex justify-between gap-4 ${className}`}>
      <span className={strong ? 'font-semibold' : 'text-muted-foreground'}>{label}</span>
      <span className={strong ? 'font-semibold tabular-nums' : 'tabular-nums'}>{value}</span>
    </div>
  );
}
