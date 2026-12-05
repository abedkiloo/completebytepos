/* @refresh reset */
import React, { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Search,
  ScanBarcode,
  ShoppingCart,
  Trash2,
  UserPlus,
  User,
  Check,
  Loader2,
} from 'lucide-react';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { Badge } from '../../ui/badge';
import { cn } from '../../../lib/cn';
import { formatCurrency } from '../../../utils/formatters';
import { cartVariantLabel } from '../../../utils/variantCombinations';
import { useBillingPOSState } from './useBillingPOSState';
import { terminalMpesaScreenshotRequired } from '../../../utils/roleAccess';
import VariantSelector from '../VariantSelector';
import { CartQtyInput } from '../CartQtyInput';
import { getLineStockCap } from '../v2/usePOSState';
import PosCartRecoveryDialog from '../PosCartRecoveryDialog';
import { buildCartRecoveryPreview } from '../../../utils/posCartRecovery';
import CustomerRecentSales from './CustomerRecentSales';
import PartialPaymentCustomerDialog from './PartialPaymentCustomerDialog';
import CustomerFormModal from '../../Customers/CustomerFormModal';
import ReceiptDialog from '../v2/ReceiptDialog';
import { SaleCommitConfirm } from '../v2/SaleCommitConfirm';
import { toast } from '../../../utils/toast';
import { saleUnitPriceOverrideError } from '../../../utils/saleUnitPrice';
import { getSellableStock, isProductOutOfStock } from '../../../utils/productStock';
import { useStoreSettings } from '../../../hooks/useStoreSettings';
import {
  filterEnabledPaymentMethods,
  paymentReferenceLabel,
  paymentReferencePlaceholder,
  paymentReferenceRequired,
} from '../../../utils/paymentMethods';
import { evaluateBillingAmountPaid } from '../../../utils/posCheckoutValidation';
import {
  MPESA_CAPTURE_CODE,
  isLiveMpesaPrompt,
  mpesaCollectingNow,
} from '../../../utils/mpesaCapture';
import {
  mpesaReceiptMessage,
  normalizeMpesaReceipt,
  phoneMessage,
} from '../../../utils/formValidation';
import {
  MPESA_DESTINATION_OPTIONS,
  mpesaDestinationLabel,
} from '../../../utils/collectionPayer';
import MpesaCapture from '../../Payments/MpesaCapture';
import StkWaitDialog from '../../Payments/StkWaitDialog';
import {
  isManagerOrAdminFromStorage,
  getStoredAuth,
  userMayEditFinancialFieldsFromStorage,
} from '../../../utils/roleAccess';
import { useModuleSettings } from '../../../hooks/useModuleSettings';
import { canQuickAddCustomerAtPos, customersShowWalletBalance } from '../../../utils/customerDisplay';
import { CustomerWalletBalance } from '../../Customers/CustomerWalletBalance';
import { AccountPaymentBlock } from '../AccountPaymentBlock';
import BrandMark from '../../Shared/BrandMark';
import CenterScreenLoader from '../../Shared/CenterScreenLoader';
import { resolveStoreName } from '../../../utils/storeBranding';
import {
  BILLING_AMOUNT_RECEIVED_CLASS,
  BILLING_INVOICE_CARD_CLASS,
  BILLING_LEFT_COLUMN_CLASS,
  BILLING_PAYMENT_METHODS_GRID_CLASS,
  BILLING_PAYMENT_SECTION_CLASS,
  BILLING_RIGHT_COLUMN_CLASS,
  BILLING_TOTALS_SECTION_CLASS,
} from './billingInvoiceLayout';
import CorrectionModePanel, {
  CorrectionTotalsCompare,
} from '../CorrectionModePanel';
import CorrectionSaleLines from '../CorrectionSaleLines';

export default function BillingPOSPage() {
  const [searchParams] = useSearchParams();
  const resumeSaleId = searchParams.get('sale');
  const state = useBillingPOSState({ resumeSaleId });
  const { settings } = useStoreSettings();
  const storeName = resolveStoreName(settings);
  const paymentModes = filterEnabledPaymentMethods(settings.enabled_payment_methods).map((m) => ({
    id: m.id,
    label: m.id === 'mpesa' ? 'UPI / M-PESA' : m.label,
  }));
  const searchRef = useRef(null);
  const customerSearchRef = useRef(null);
  const [showNewCustomer, setShowNewCustomer] = useState(false);
  const [mpesaMode, setMpesaMode] = useState(MPESA_CAPTURE_CODE);
  const [mpesaPhone, setMpesaPhone] = useState('');
  const [stkOpen, setStkOpen] = useState(false);
  const [showMpesaErrors, setShowMpesaErrors] = useState(false);
  const { settings: customerModuleSettings } = useModuleSettings('customers');
  const { permissions } = getStoredAuth();
  const canAddCustomer = canQuickAddCustomerAtPos(
    isManagerOrAdminFromStorage(),
    customerModuleSettings,
    permissions
  );
  const mayEditPricing = Boolean(userMayEditFinancialFieldsFromStorage());
  const showWalletBalance = customersShowWalletBalance(customerModuleSettings);
  const isMpesa = state.paymentMethod === 'mpesa';
  const paidCheck = evaluateBillingAmountPaid(state.amountPaid, {
    paymentMethod: state.paymentMethod,
    partialPayment: state.partialPayment,
    hasRegisteredCustomer: !state.isWalkInCustomer(state.selectedCustomer),
    total: state.total,
  });
  const collectNow = mpesaCollectingNow(state.paymentMethod, paidCheck);
  const collectingMpesaNow =
    isMpesa && collectNow && !isLiveMpesaPrompt(mpesaMode);
  const needsTillBank = isMpesa && !paidCheck.creditSale;
  const codeUnlocked =
    !needsTillBank || Boolean(String(state.mpesaDestination || '').trim());

  useEffect(() => {
    if (state.selectedCustomer?.phone) {
      setMpesaPhone((prev) => prev || state.selectedCustomer.phone);
    }
  }, [state.selectedCustomer?.phone]);

  useEffect(() => {
    if (state.paymentMethod !== 'mpesa') {
      setMpesaMode(MPESA_CAPTURE_CODE);
      setShowMpesaErrors(false);
      setStkOpen(false);
    }
  }, [state.paymentMethod]);

  const handleCheckout = () => {
    if (isMpesa && collectNow && isLiveMpesaPrompt(mpesaMode)) {
      setShowMpesaErrors(true);
      const phoneErr = phoneMessage(mpesaPhone, { required: true });
      if (phoneErr) {
        toast.warning(phoneErr);
        return;
      }
      setStkOpen(true);
      return;
    }
    if (isMpesa && collectNow) {
      setShowMpesaErrors(true);
      if (!String(state.mpesaDestination || '').trim()) {
        toast.warning('Choose till or bank before entering the M-Pesa code.');
        return;
      }
      if (terminalMpesaScreenshotRequired() && !state.paymentReceiptFile) {
        toast.warning('Attach a screenshot of the M-Pesa payment (till or bank).');
        return;
      }
      const codeError = mpesaReceiptMessage(state.paymentReference);
      if (codeError) {
        toast.warning(codeError);
        return;
      }
      state.checkout({
        paymentReference: normalizeMpesaReceipt(state.paymentReference),
        mpesaDestination: state.mpesaDestination,
        paymentReceiptFile: state.paymentReceiptFile,
      });
      return;
    }
    state.checkout();
  };

  if (state.loadingHolding) {
    return (
      <div className="flex h-[70vh] items-center justify-center text-muted-foreground">
          <Loader2 className="mr-2 h-6 w-6 animate-spin text-primary" />
          Loading register…
        </div>
    );
  }

  const isRectify = Boolean(state.returnedSaleNotice);

  return (
    <>
    <div
      className={cn(
        'flex h-[100dvh] flex-col overflow-hidden',
        isRectify ? 'bg-amber-50/70' : 'bg-slate-50',
      )}
      data-testid={isRectify ? 'billing-rectify-workspace' : 'billing-pos-workspace'}
    >
        {/* Top bar */}
        <div
          className={cn(
            'flex flex-col gap-2 border-b px-3 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-4',
            isRectify ? 'border-amber-200 bg-amber-100/80' : 'bg-white',
          )}
        >
          <div className="flex min-w-0 items-center gap-2">
            <BrandMark className="h-8 w-8" name={storeName} />
            <div className="min-w-0">
            <h1 className="truncate text-lg font-semibold text-slate-900">
              {isRectify ? 'Rectify sale' : storeName}
            </h1>
            <p className="truncate text-xs text-muted-foreground">
              {isRectify ? (
                <>
                  Fix lines and payment on{' '}
                  <span className="font-mono text-amber-900">
                    {state.returnedSaleNotice.saleNumber}
                  </span>
                  , then send back for approval
                </>
              ) : (
                <>
                  Draft invoice saved automatically
                  {state.holdingNumber && (
                    <span className="ml-2 font-mono text-primary">{state.holdingNumber}</span>
                  )}
                </>
              )}
              {state.syncingHolding && (
                <span className="ml-2 text-amber-600">· saving…</span>
              )}
            </p>
            </div>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="w-full shrink-0 sm:w-auto"
            onClick={() => {
              if (state.returnedSaleNotice) {
                const ok = window.confirm(
                  'Abandon this correction and start a new sale? The returned sale stays in your queue until you fix and send it again.',
                );
                if (!ok) return;
              }
              state.clearCart();
            }}
          >
            {isRectify ? 'Leave correction' : 'New sale'}
          </Button>
        </div>
        {state.returnedSaleNotice ? (
          <CorrectionModePanel
            notice={state.returnedSaleNotice}
            customer={state.selectedCustomer}
            originalSnapshot={state.correctionSnapshot}
          />
        ) : null}

        <div className="grid min-h-0 min-w-0 flex-1 gap-4 overflow-hidden p-2 sm:p-4 lg:grid-cols-[1fr_minmax(300px,380px)]">
          {/* Left: search + cart */}
          <div className={BILLING_LEFT_COLUMN_CLASS}>
            {/* Scan / search */}
            <div
              className={cn(
                'rounded-xl border p-4 shadow-sm',
                isRectify
                  ? 'border-amber-200/80 bg-amber-50/50'
                  : 'bg-white',
              )}
            >
              <div
                className={cn(
                  'mb-2 flex items-center gap-2 text-sm font-medium',
                  isRectify ? 'text-amber-950' : 'text-slate-700',
                )}
              >
                <ScanBarcode
                  className={cn('h-4 w-4', isRectify ? 'text-amber-800' : 'text-primary')}
                />
                {isRectify ? 'Add or replace a product' : 'Scan / Search Product'}
              </div>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  ref={searchRef}
                  autoFocus
                  placeholder={
                    isRectify
                      ? 'Search to add another line on this sale…'
                      : 'Scan barcode or type product name…'
                  }
                  value={state.searchQuery}
                  onChange={(e) => state.setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && state.searchResults[0]) {
                      const first = state.searchResults[0];
                      if (state.validateStock && isProductOutOfStock(first)) {
                        toast.warning(`${first.name} is out of stock`);
                        return;
                      }
                      state.addToCart(first);
                    }
                  }}
                  className={cn('h-11 pl-10', isRectify && 'border-amber-200 bg-white')}
                />
              </div>
              {state.searchQuery && (
                <ul className="mt-2 max-h-48 overflow-y-auto rounded-lg border">
                  {state.searching && (
                    <li className="px-3 py-2 text-sm text-muted-foreground">Searching…</li>
                  )}
                  {!state.searching && state.searchResults.length === 0 && (
                    <li className="px-3 py-2 text-sm text-muted-foreground">No products found</li>
                  )}
                  {state.searchResults.map((p) => {
                    const outOfStock = state.validateStock && isProductOutOfStock(p);
                    const stock = getSellableStock(p);
                    return (
                      <li key={p.id}>
                        <button
                          type="button"
                          disabled={outOfStock}
                          aria-disabled={outOfStock}
                          className={cn(
                            'flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm',
                            outOfStock
                              ? 'cursor-not-allowed bg-red-50 text-red-700'
                              : 'hover:bg-primary/5'
                          )}
                          onClick={() => !outOfStock && state.addToCart(p)}
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block font-medium">{p.name}</span>
                            {p.new_sale_price_unset ? (
                              <span className="block text-xs text-amber-700">You can sell the pieces that already have a price. New sale price has not been set</span>
                            ) : null}
                          </span>
                          <span className="flex shrink-0 flex-col items-end gap-0.5">
                            <span
                              className={cn(
                                'tabular-nums',
                                outOfStock ? 'text-red-600' : 'text-primary'
                              )}
                            >
                              {formatCurrency(p.price)}
                            </span>
                            {stock !== null && (
                              <span
                                className={cn(
                                  'text-[11px] tabular-nums',
                                  outOfStock ? 'font-medium text-red-600' : 'text-muted-foreground'
                                )}
                              >
                                {outOfStock ? 'Out of stock' : `Stock: ${stock}`}
                              </span>
                            )}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {isRectify ? (
              <CorrectionSaleLines
                cart={state.cart}
                itemCount={state.itemCount}
                subtotal={state.subtotal}
                saleNumber={state.returnedSaleNotice?.saleNumber}
                validateStock={state.validateStock}
                mayEditPricing={mayEditPricing}
                onUpdateQty={state.updateQty}
                onSetQty={state.setQty}
                onSetLinePrice={state.setLinePrice}
                onRemoveLine={state.removeLine}
                onClearLines={state.clearCart}
              />
            ) : (
            /* Cart table */
            <div className="flex flex-1 flex-col rounded-xl border bg-white shadow-sm">
              <div className="flex items-center justify-between border-b px-4 py-3">
                <div className="flex items-center gap-2 font-medium">
                  <ShoppingCart className="h-4 w-4 text-primary" />
                  Cart
                  <Badge variant="secondary">{state.itemCount} items</Badge>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={state.clearCart}
                  disabled={state.cart.length === 0}
                  aria-label="Clear cart"
                >
                  <Trash2 className="h-4 w-4 text-destructive" />
                </Button>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b bg-slate-50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                      <th className="px-4 py-2 font-medium">Item</th>
                      <th className="px-2 py-2 font-medium text-right">Retail</th>
                      <th className="px-2 py-2 font-medium text-right">Wholesale</th>
                      <th className="px-2 py-2 font-medium text-right">Charge</th>
                      <th className="px-2 py-2 font-medium text-center">Qty</th>
                      <th className="px-2 py-2 font-medium text-right">Total</th>
                      <th className="w-10" />
                    </tr>
                  </thead>
                  <tbody>
                    {state.cart.length === 0 && (
                      <tr>
                        <td colSpan={7} className="px-4 py-12 text-center text-muted-foreground">
                          Search and add products to start a holding invoice
                        </td>
                      </tr>
                    )}
                    {state.cart.map((item) => {
                      const key = item.variant_id
                        ? `${item.id}-${item.variant_id}`
                        : `${item.id}`;
                      const lineTotal = item.price * item.quantity;
                      const stockCap = state.validateStock ? getLineStockCap(item) : null;
                      const wholesale = Number(
                        item.wholesale_price ?? item.catalog_price ?? item.selling_price ?? item.price
                      );
                      const retail = Number(
                        item.retail_price ?? item.mrp ?? (Number.isFinite(wholesale) ? wholesale : item.price)
                      );
                      return (
                        <tr key={key} className="border-b last:border-0">
                          <td className="px-4 py-3">
                            <div className="font-medium">{item.name}</div>
                            {cartVariantLabel(item) ? (
                              <div className="mt-0.5 text-xs text-muted-foreground">
                                {cartVariantLabel(item)}
                              </div>
                            ) : null}
                            <div className="mt-1 flex gap-1">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-6 px-1.5 text-[10px]"
                                onClick={() =>
                                  state.setLinePrice(key, String(retail), { mayEditPricing })
                                }
                              >
                                Retail
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-6 px-1.5 text-[10px]"
                                onClick={() =>
                                  state.setLinePrice(key, String(wholesale), { mayEditPricing })
                                }
                              >
                                Wholesale
                              </Button>
                            </div>
                          </td>
                          <td className="px-2 py-3 text-right tabular-nums text-muted-foreground">
                            {formatCurrency(retail)}
                          </td>
                          <td className="px-2 py-3 text-right tabular-nums text-muted-foreground">
                            {formatCurrency(wholesale)}
                          </td>
                          <td className="px-2 py-3 text-right">
                            <Input
                              type="number"
                              min={wholesale}
                              step="0.01"
                              className="ml-auto h-8 w-24 px-2 text-right tabular-nums"
                              defaultValue={item.price}
                              key={`${key}-price-${item.price}`}
                              aria-label={`Unit price for ${item.name}`}
                              title={`Wholesale or higher (min ${wholesale}). Default is retail.`}
                              onBlur={(e) => {
                                const error = saleUnitPriceOverrideError({
                                  catalogPrice: wholesale,
                                  requestedPrice: e.target.value,
                                  mayEditPricing,
                                });
                                if (error) {
                                  e.target.value = String(item.price);
                                }
                                state.setLinePrice(key, e.target.value, { mayEditPricing });
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  e.currentTarget.blur();
                                }
                              }}
                            />
                          </td>
                          <td className="px-2 py-3">
                            <CartQtyInput
                              quantity={item.quantity}
                              stockCap={stockCap}
                              onDelta={(delta) => state.updateQty(key, delta)}
                              onSetQuantity={(qty) => state.setQty(key, qty)}
                              disablePlus={
                                stockCap !== null && item.quantity >= stockCap
                              }
                            />
                          </td>
                          <td className="px-2 py-3 text-right font-medium tabular-nums">
                            {formatCurrency(lineTotal)}
                          </td>
                          <td className="px-2 py-3">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              onClick={() => state.removeLine(key)}
                            >
                              <Trash2 className="h-3.5 w-3.5 text-muted-foreground" />
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  {state.cart.length > 0 && (
                    <tfoot>
                      <tr className="bg-slate-50 font-medium">
                        <td className="px-4 py-2" colSpan={5}>
                          {state.itemCount} items
                        </td>
                        <td className="px-2 py-2 text-right tabular-nums" colSpan={2}>
                          {formatCurrency(state.subtotal)}
                        </td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            </div>
            )}
          </div>

          {/* Right: customer + invoice */}
          <div className={BILLING_RIGHT_COLUMN_CLASS}>
            {/* Customer */}
            <div
              className={cn(
                'rounded-xl border p-4 shadow-sm',
                isRectify ? 'border-amber-200/70 bg-amber-50/30' : 'bg-white',
              )}
            >
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <User className={cn('h-4 w-4', isRectify ? 'text-amber-800' : 'text-primary')} />
                  {isRectify ? 'Customer on this sale' : 'Customer'}
                </div>
                {canAddCustomer && !isRectify && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 gap-1"
                    onClick={() => setShowNewCustomer(true)}
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                    New Customer
                  </Button>
                )}
              </div>
              <div className="mb-2 flex items-center justify-between rounded-lg bg-primary/5 px-3 py-2">
                <div>
                  <div className="font-medium">{state.selectedCustomer?.name}</div>
                  {state.selectedCustomer?.phone && (
                    <div className="text-xs text-muted-foreground">
                      {state.selectedCustomer.phone}
                    </div>
                  )}
                  {showWalletBalance && state.selectedCustomer?.wallet_balance != null && (
                    <div className="text-xs">
                      <CustomerWalletBalance
                        balance={state.selectedCustomer.wallet_balance}
                        showZero
                        className="font-medium"
                      />
                    </div>
                  )}
                  {state.isWalkInCustomer(state.selectedCustomer) && (
                    <div className="text-xs text-muted-foreground">Default for cash sales</div>
                  )}
                </div>
                {!state.requireCustomer &&
                  !state.isWalkInCustomer(state.selectedCustomer) && (
                  <Button variant="ghost" size="sm" onClick={state.selectWalkInCustomer}>
                    Walk-in
                  </Button>
                )}
              </div>
              <Input
                ref={customerSearchRef}
                placeholder="Search duka, owner, contact, or phone…"
                value={state.customerQuery}
                onChange={(e) => state.setCustomerQuery(e.target.value)}
                className="h-10"
                aria-label="Search customer by name or phone"
              />
              {state.customerQuery && (
                <ul className="mt-2 max-h-32 overflow-y-auto rounded-lg border">
                  {state.filteredCustomers.map((c) => (
                    <li key={c.id}>
                      <button
                        type="button"
                        className="w-full px-3 py-2 text-left text-sm hover:bg-accent"
                        onClick={() => {
                          state.setSelectedCustomer(c);
                          state.setCustomerQuery('');
                        }}
                      >
                        <div className="font-medium">{c.name}</div>
                        <div className="text-xs text-muted-foreground">
                          {[
                            c.owner_name ? `Owner: ${c.owner_name}` : null,
                            c.contact_person ? `Contact: ${c.contact_person}` : null,
                            c.phone,
                            c.customer_code,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </div>
                        {showWalletBalance && c.wallet_balance != null && (
                          <div className="mt-0.5">
                            <CustomerWalletBalance balance={c.wallet_balance} showZero />
                          </div>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {!isRectify && !state.isWalkInCustomer(state.selectedCustomer) && (
                <CustomerRecentSales customerId={state.selectedCustomer?.id} />
              )}
            </div>

            {/* Invoice details */}
            <div
              className={cn(
                BILLING_INVOICE_CARD_CLASS,
                isRectify && 'border-amber-200/70 bg-amber-50/20',
              )}
              data-testid="billing-invoice-details"
            >
              <h2 className="mb-4 text-sm font-semibold text-slate-800">
                {isRectify ? 'Payment & send back' : 'Invoice Details'}
              </h2>

              {state.showDiscount && (
              <div className="mb-4">
                <Label className="mb-1.5 text-xs text-muted-foreground">Discount</Label>
                <div className="flex gap-2">
                  <div className="flex rounded-md border">
                    <button
                      type="button"
                      className={cn(
                        'px-3 py-2 text-sm',
                        state.discountType === 'flat' && 'bg-primary text-primary-foreground'
                      )}
                      onClick={() => state.setDiscountType('flat')}
                    >
                      KES
                    </button>
                    <button
                      type="button"
                      className={cn(
                        'px-3 py-2 text-sm',
                        state.discountType === 'percentage' && 'bg-primary text-primary-foreground'
                      )}
                      onClick={() => state.setDiscountType('percentage')}
                    >
                      %
                    </button>
                  </div>
                  <Input
                    type="number"
                    min="0"
                    value={state.discount}
                    onChange={(e) => state.setDiscount(e.target.value)}
                    className="h-10 flex-1"
                  />
                </div>
              </div>
              )}

              {state.showTax && (
              <div className="mb-4">
                <Label className="mb-1.5 text-xs text-muted-foreground">Tax % (GST)</Label>
                <Input
                  type="number"
                  min="0"
                  max="100"
                  step="0.01"
                  value={state.taxPct}
                  onChange={(e) => state.setTaxPct(e.target.value)}
                  className="h-10"
                />
              </div>
              )}

              <section
                className={BILLING_PAYMENT_SECTION_CLASS}
                data-testid="billing-payment-section"
              >
                <Label className="block text-xs font-medium text-muted-foreground">
                  Payment Mode
                </Label>

                {state.allowPartialPayment ? (
                  <AccountPaymentBlock
                    visible
                    checked={state.partialPayment}
                    onCheckedChange={state.attemptSetPartialPayment}
                    hasRegisteredCustomer={!state.isWalkInCustomer(state.selectedCustomer)}
                    total={state.total}
                    amountPaid={state.amountPaid}
                    onPayFullAmountLater={state.payFullAmountLater}
                  />
                ) : null}

                <div
                  className={cn(
                    BILLING_PAYMENT_METHODS_GRID_CLASS,
                    paymentModes.length <= 2 ? 'grid-cols-2' : 'grid-cols-3'
                  )}
                >
                  {paymentModes.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => state.setPaymentMethod(m.id)}
                      className={cn(
                        'min-h-[2.75rem] rounded-lg border-2 px-2 py-3 text-center text-sm font-medium transition-colors',
                        state.paymentMethod === m.id
                          ? 'border-primary bg-primary/10 text-primary'
                          : 'border-slate-200 hover:border-slate-300'
                      )}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                {isMpesa ? (
                  <div className="mt-3 space-y-3" data-testid="billing-mpesa-destination-block">
                    {needsTillBank ? (
                      <div className="space-y-2">
                        <Label className="text-xs uppercase tracking-wide text-muted-foreground">
                          Till or bank *
                        </Label>
                        <div className="grid grid-cols-2 gap-2">
                          {MPESA_DESTINATION_OPTIONS.map((opt) => (
                            <button
                              key={opt.value}
                              type="button"
                              data-testid={`billing-mpesa-via-${opt.value}`}
                              disabled={state.submitting}
                              onClick={() => state.setMpesaDestination(opt.value)}
                              className={
                                state.mpesaDestination === opt.value
                                  ? 'rounded-md border border-primary bg-primary/10 px-2 py-2 text-xs font-medium text-primary'
                                  : 'rounded-md border border-border bg-background px-2 py-2 text-xs font-medium hover:bg-accent'
                              }
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                        {showMpesaErrors && !state.mpesaDestination ? (
                          <p className="text-xs text-destructive">
                            Choose till or bank before entering the code.
                          </p>
                        ) : (
                          <p className="text-xs text-muted-foreground">
                            Choose till or bank first, then enter the M-Pesa code.
                            {state.mpesaDestination
                              ? ` Selected: ${mpesaDestinationLabel(state.mpesaDestination)}.`
                              : ''}
                          </p>
                        )}
                      </div>
                    ) : null}
                    {codeUnlocked ? (
                      <MpesaCapture
                        mode={mpesaMode}
                        onModeChange={setMpesaMode}
                        phone={mpesaPhone}
                        onPhoneChange={setMpesaPhone}
                        code={state.paymentReference}
                        onCodeChange={state.setPaymentReference}
                        disabled={state.submitting}
                        showErrors={showMpesaErrors}
                      />
                    ) : null}
                    {collectingMpesaNow && codeUnlocked ? (
                      <div className="space-y-2">
                        <Label
                          htmlFor="billing-payment-receipt"
                          className="text-xs uppercase tracking-wide text-muted-foreground"
                        >
                          {terminalMpesaScreenshotRequired()
                            ? 'Payment screenshot *'
                            : 'Payment screenshot'}
                        </Label>
                        <Input
                          id="billing-payment-receipt"
                          type="file"
                          accept="image/jpeg,image/png,image/webp,image/gif"
                          disabled={state.submitting}
                          onChange={(e) =>
                            state.setPaymentReceiptFile(e.target.files?.[0] || null)
                          }
                          data-testid="billing-payment-receipt"
                        />
                        {terminalMpesaScreenshotRequired() && showMpesaErrors && !state.paymentReceiptFile ? (
                          <p className="text-xs text-destructive">
                            Attach a screenshot of the M-Pesa payment (till or bank).
                          </p>
                        ) : (
                          <p className="text-xs text-muted-foreground">
                            {terminalMpesaScreenshotRequired()
                              ? 'Required for till and bank payments — used when reviewing the sale later.'
                              : 'Optional on Terminal POS. You can attach a screenshot, or finish the sale without one.'}
                          </p>
                        )}
                      </div>
                    ) : null}
                  </div>
                ) : paymentReferenceRequired(state.paymentMethod) ? (
                  <div className="mt-3 space-y-1">
                    <Label
                      htmlFor="billing-payment-reference"
                      className="block text-xs font-medium text-muted-foreground"
                    >
                      {paymentReferenceLabel(state.paymentMethod)} *
                    </Label>
                    <Input
                      id="billing-payment-reference"
                      type="text"
                      value={state.paymentReference}
                      onChange={(e) => state.setPaymentReference(e.target.value)}
                      placeholder={paymentReferencePlaceholder(state.paymentMethod)}
                      className="h-10 font-mono text-sm"
                      autoComplete="off"
                    />
                  </div>
                ) : null}

                <div
                  className={BILLING_AMOUNT_RECEIVED_CLASS}
                  data-testid="billing-amount-received"
                >
                    <Label
                      htmlFor="billing-amount-received"
                      className="block text-xs font-medium text-muted-foreground"
                    >
                      Amount received
                    </Label>
                    <Input
                      id="billing-amount-received"
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="0.01"
                      value={state.amountPaid}
                      onChange={(e) => state.setAmountPaid(e.target.value)}
                      placeholder="0.00"
                      className="h-11 text-right text-lg font-semibold tabular-nums"
                    />
                  </div>
              </section>

              {state.returnedSaleNotice && state.correctionSnapshot ? (
                <CorrectionTotalsCompare
                  originalSnapshot={state.correctionSnapshot}
                  currentTotal={state.total}
                  currentPaid={parseFloat(state.amountPaid) || 0}
                />
              ) : null}

              <dl className={BILLING_TOTALS_SECTION_CLASS}>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Subtotal</dt>
                  <dd className="tabular-nums">{formatCurrency(state.subtotal)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Discount</dt>
                  <dd className="tabular-nums text-destructive">
                    −{formatCurrency(state.discountAmount)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Taxable value</dt>
                  <dd className="tabular-nums">{formatCurrency(state.taxableValue)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">GST</dt>
                  <dd className="tabular-nums">{formatCurrency(state.taxAmount)}</dd>
                </div>
                <div className="flex justify-between border-t pt-2 text-base font-bold">
                  <dt>Grand Total</dt>
                  <dd className="tabular-nums text-primary">{formatCurrency(state.total)}</dd>
                </div>
              </dl>

              <Button
                className="mt-4 h-12 w-full gap-2 text-base font-semibold"
                disabled={state.submitting || state.cart.length === 0}
                onClick={handleCheckout}
              >
                {state.submitting ? (
                  <Loader2 className="h-5 w-5 animate-spin" />
                ) : (
                  <Check className="h-5 w-5" />
                )}
                {isMpesa && collectNow && isLiveMpesaPrompt(mpesaMode)
                  ? `Send M-Pesa prompt · ${formatCurrency(paidCheck.paid || state.total)}`
                  : isRectify
                    ? `Send back for approval · ${formatCurrency(state.total)}`
                    : 'Checkout · view receipt'}
              </Button>
            </div>
          </div>
        </div>
      </div>

      <PartialPaymentCustomerDialog
        open={state.partialPaymentCustomerPrompt}
        canAddCustomer={canAddCustomer}
        onClose={state.closePartialPaymentCustomerPrompt}
        onSelectCustomer={() => {
          state.closePartialPaymentCustomerPrompt();
          customerSearchRef.current?.focus();
          customerSearchRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
        }}
        onAddCustomer={() => {
          state.closePartialPaymentCustomerPrompt();
          if (canAddCustomer) setShowNewCustomer(true);
        }}
      />

      <PosCartRecoveryDialog
        open={Boolean(state.cartRecovery) && !state.cartRecovery?.autoContinue}
        source={state.cartRecovery?.source || 'holding'}
        itemCount={state.cartRecovery?.itemCount || 0}
        label={state.cartRecovery?.label}
        previewLines={buildCartRecoveryPreview({
          source: state.cartRecovery?.source || 'holding',
          holding: state.cartRecovery?.holding,
          draft: state.cartRecovery?.draft,
        })}
        onContinue={state.continueCartRecovery}
        onStartNew={state.startNewSaleFromRecovery}
        busy={state.recoveryBusy}
      />

      {state.variantPickerProduct && (
        <VariantSelector
          product={state.variantPickerProduct}
          validateStock={state.validateStock}
          onSelect={(line) => {
            state.addToCart(state.variantPickerProduct, line);
            state.setVariantPickerProduct(null);
          }}
          onClose={() => state.setVariantPickerProduct(null)}
        />
      )}

      {canAddCustomer && (
        <CustomerFormModal
          isOpen={showNewCustomer}
          onClose={() => setShowNewCustomer(false)}
          onCustomerCreated={(customer) => {
            state.addCustomerAndSelect(customer);
            setShowNewCustomer(false);
            toast.success('Customer added and selected for this sale');
            void state.loadCustomers();
          }}
        />
      )}

      <SaleCommitConfirm
        open={state.showSaleCommitConfirm}
        onOpenChange={(open) => {
          if (!open) state.cancelSaleCommitConfirm();
        }}
        summary={state.pendingCheckout?.summary}
        submitting={state.submitting}
        onConfirm={() => state.confirmCheckout()}
      />

      <StkWaitDialog
        open={stkOpen}
        onOpenChange={setStkOpen}
        amount={paidCheck.paid || state.total}
        phone={mpesaPhone}
        purpose="pos"
        customerId={
          state.isWalkInCustomer(state.selectedCustomer)
            ? null
            : state.selectedCustomer?.id
        }
        customerName={state.selectedCustomer?.name || ''}
        onPaid={(paid) => {
          const receipt = paid?.mpesa_receipt || paid?.invoice_number || '';
          state.setPaymentReference(receipt);
          state.checkout({ paymentReference: receipt });
        }}
      />

      {/* Keep register load UI as-is; only overlay checkout submit (not STK wait). */}
      <CenterScreenLoader
        open={Boolean(state.submitting) && !stkOpen}
        label="Processing sale…"
      />
    </>
  );
}
