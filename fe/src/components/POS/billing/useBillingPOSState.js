import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  productsAPI,
  customersAPI,
  salesAPI,
} from '../../../services/api';
import { toast } from '../../../utils/toast';
import { saleCheckoutSuccessToast } from '../../../utils/saleCompletionApproval';
import { terminalMpesaScreenshotRequired } from '../../../utils/roleAccess';
import { cartItemKey, getLineStockCap } from '../v2/usePOSState';
import { isProductVariantsEnabled, normalizeProductForSale } from '../../../utils/moduleFeatures';
import { isProductOutOfStock } from '../../../utils/productStock';
import { shouldOpenVariantPicker } from '../../../utils/variantSelector';
import { formatApiError } from '../../../utils/apiErrors';
import { newIdempotencyKey } from '../../../utils/idempotencyKey';
import {
  WALK_IN_CUSTOMER,
  mergeCustomersWithWalkIn,
  prependCustomerToList,
  isWalkInCustomer,
  customerIdForSale,
} from '../../../utils/walkInCustomer';
import { useModuleSettings } from '../../../hooks/useModuleSettings';
import {
  salesShowDiscount,
  salesShowTax,
  salesRequireCustomer,
  salesAllowPartialPayment,
  salesValidateStock,
} from '../../../utils/salesDisplay';
import { buildBillingCartLine, holdingSaleItemToCartLine } from '../../../utils/billingCartLine';
import { mergeCartLines, buildHoldingItemsFromCart } from '../../../utils/mergeCartLines';
import {
  shouldPromptForHoldingRecovery,
  countHoldingItems,
} from '../../../utils/posCartRecovery';
import { evaluatePartialPaymentToggle } from '../../../utils/billingPartialPayment';
import { paymentReferenceRequired } from '../../../utils/paymentMethods';
import { mpesaReceiptMessage } from '../../../utils/formValidation';
import { mpesaCollectingNow } from '../../../utils/mpesaCapture';
import { buildSaleCommitSummary } from '../../../utils/saleCommitSummary';
import {
  normalizeMoney,
  saleUnitPriceOverrideError,
} from '../../../utils/saleUnitPrice';
import {
  evaluateBillingAmountPaid,
  isRegisteredPosCustomer,
} from '../../../utils/posCheckoutValidation';
import { correctionLooksUnchanged } from '../../../utils/correctionUnchanged';
import { dispatchSaleCorrectionSubmitted } from '../../../utils/saleCorrectionEvents';

const HOLDING_SYNC_MS = 600;

/** Clamp line quantity to on-hand stock when the product tracks stock. */
function applyStockCapToLine(line, validateStock = true) {
  const cap = validateStock ? getLineStockCap(line) : null;
  if (cap === null) return line;
  if (line.quantity > cap) {
    return { ...line, quantity: Math.max(0, cap) };
  }
  return line;
}

export function useBillingPOSState({ resumeSaleId = null } = {}) {
  const { settings: salesModuleSettings } = useModuleSettings('sales');
  const validateStock = salesValidateStock(salesModuleSettings);
  const requireCustomer = salesRequireCustomer(salesModuleSettings);
  const allowPartialPayment = salesAllowPartialPayment(salesModuleSettings);
  const showDiscount = salesShowDiscount(salesModuleSettings);
  const showTax = salesShowTax(salesModuleSettings);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [cart, setCart] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [customerQuery, setCustomerQuery] = useState('');
  const [selectedCustomer, setSelectedCustomer] = useState(WALK_IN_CUSTOMER);

  const [holdingId, setHoldingId] = useState(null);
  const [holdingNumber, setHoldingNumber] = useState('');
  const [syncingHolding, setSyncingHolding] = useState(false);
  const [loadingHolding, setLoadingHolding] = useState(true);
  const [cartRecovery, setCartRecovery] = useState(null);
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [returnedSaleNotice, setReturnedSaleNotice] = useState(null);
  /** Snapshot of totals when a returned sale was first loaded into Correction Mode. */
  const [correctionSnapshot, setCorrectionSnapshot] = useState(null);

  const resumeSaleIdNum = Number.parseInt(resumeSaleId, 10);
  const resumeSalePk =
    Number.isFinite(resumeSaleIdNum) && resumeSaleIdNum > 0 ? resumeSaleIdNum : null;

  const [taxPct, setTaxPct] = useState(0);
  const [discount, setDiscount] = useState(0);
  const [discountType, setDiscountType] = useState('flat'); // flat | percentage
  const [paymentMethod, setPaymentMethodState] = useState('cash');
  const [paymentReference, setPaymentReference] = useState('');
  const [mpesaDestination, setMpesaDestination] = useState('');
  const [paymentReceiptFile, setPaymentReceiptFile] = useState(null);

  const setPaymentMethod = useCallback((method) => {
    setPaymentMethodState(method);
    if (method !== 'mpesa') {
      setMpesaDestination('');
      setPaymentReceiptFile(null);
    }
  }, []);
  const [partialPayment, setPartialPayment] = useState(false);
  const [partialPaymentCustomerPrompt, setPartialPaymentCustomerPrompt] = useState(false);
  const [amountPaid, setAmountPaid] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [pendingCheckout, setPendingCheckout] = useState(null);
  const [showSaleCommitConfirm, setShowSaleCommitConfirm] = useState(false);

  const [lastSale, setLastSale] = useState(null);
  const [showReceipt, setShowReceipt] = useState(false);
  const [variantPickerProduct, setVariantPickerProduct] = useState(null);

  const syncTimerRef = useRef(null);
  const skipNextSyncRef = useRef(false);
  /** Serialises draft saves so sync and checkout cannot insert the same lines. */
  const holdingWriteChainRef = useRef(Promise.resolve());
  const holdingIdRef = useRef(null);
  const confirmLockRef = useRef(false);
  holdingIdRef.current = holdingId;
  /** Load active holding once per Terminal session — not on every customer search. */
  const holdingCheckedRef = useRef(false);
  /** After Continue / Start new, never re-open the recovery prompt this session. */
  const recoveryResolvedRef = useRef(false);

  const subtotal = useMemo(
    () => cart.reduce((s, i) => s + i.price * i.quantity, 0),
    [cart]
  );

  const discountAmount = useMemo(() => {
    if (!showDiscount) return 0;
    const d = parseFloat(discount) || 0;
    if (discountType === 'percentage') {
      return Math.min(subtotal, (subtotal * d) / 100);
    }
    return Math.min(subtotal, d);
  }, [discount, discountType, subtotal, showDiscount]);

  const taxableValue = useMemo(
    () => Math.max(0, subtotal - discountAmount),
    [subtotal, discountAmount]
  );

  const taxAmount = useMemo(() => {
    if (!showTax) return 0;
    return (taxableValue * (parseFloat(taxPct) || 0)) / 100;
  }, [taxableValue, taxPct, showTax]);

  const total = useMemo(
    () => taxableValue + taxAmount,
    [taxableValue, taxAmount]
  );

  const itemCount = useMemo(
    () => cart.reduce((n, i) => n + i.quantity, 0),
    [cart]
  );

  const loadCustomers = useCallback(async (search = '') => {
    try {
      const res = await customersAPI.list({
        is_active: true,
        page_size: 50,
        ...(String(search || '').trim() ? { search: String(search).trim() } : {}),
      });
      const data = res.data.results || res.data || [];
      if (requireCustomer) {
        setCustomers(data);
        setSelectedCustomer((prev) => (prev && !isWalkInCustomer(prev) ? prev : null));
      } else {
        setCustomers(mergeCustomersWithWalkIn(data));
      }
    } catch {
      setCustomers(requireCustomer ? [] : [WALK_IN_CUSTOMER]);
    }
  }, [requireCustomer]);

  const addCustomerAndSelect = useCallback(
    (customer) => {
      if (!customer?.id) return;
      setCustomers((prev) => prependCustomerToList(prev, customer, { requireCustomer }));
      setSelectedCustomer(customer);
      setCustomerQuery('');
      setPartialPaymentCustomerPrompt(false);
    },
    [requireCustomer]
  );

  const selectWalkInCustomer = useCallback(() => {
    setSelectedCustomer(WALK_IN_CUSTOMER);
    setCustomerQuery('');
    setPartialPayment(false);
  }, []);

  useEffect(() => {
    if (partialPayment && isWalkInCustomer(selectedCustomer)) {
      setPartialPayment(false);
    }
  }, [selectedCustomer, partialPayment]);

  useEffect(() => {
    const handle = setTimeout(() => {
      loadCustomers(customerQuery);
    }, 280);
    return () => clearTimeout(handle);
  }, [customerQuery, loadCustomers]);
  const attemptSetPartialPayment = useCallback((checked) => {
    const { allow } = evaluatePartialPaymentToggle(checked, selectedCustomer);
    if (allow) {
      setPartialPayment(checked);
      if (!checked) setPartialPaymentCustomerPrompt(false);
      return true;
    }
    setPartialPaymentCustomerPrompt(true);
    return false;
  }, [selectedCustomer]);

  const closePartialPaymentCustomerPrompt = useCallback(() => {
    setPartialPaymentCustomerPrompt(false);
  }, []);

  const payFullAmountLater = useCallback(() => {
    if (!attemptSetPartialPayment(true)) return;
    setAmountPaid('0');
  }, [attemptSetPartialPayment]);

  const hydrateFromHolding = useCallback((holding) => {
    if (!holding) return;
    setHoldingId(holding.id);
    setHoldingNumber(holding.sale_number);
    setTaxPct(
      holding.subtotal > 0
        ? ((parseFloat(holding.tax_amount) || 0) / parseFloat(holding.subtotal)) * 100
        : 0
    );
    setDiscount(parseFloat(holding.discount_amount) || 0);
    setDiscountType('flat');
    if (holding.payment_method) setPaymentMethod(holding.payment_method);
    // Only prefill Amount paid when money was actually taken — unpaid / debt-only
    // corrections must start blank so Confirm is not clicked by mistake.
    const paid = parseFloat(holding.amount_paid);
    if (Number.isFinite(paid) && paid > 0) {
      setAmountPaid(String(paid));
    } else {
      setAmountPaid('');
    }
    if (holding.payment_reference) {
      setPaymentReference(String(holding.payment_reference));
    }

    const restoreWithoutStockCap = Boolean(
      holding.needs_salesperson_action || String(holding.rejection_reason || '').trim()
    );
    const lines = mergeCartLines(
      (holding.items || [])
        .map((item) =>
          holdingSaleItemToCartLine(item, {
            validateStock: restoreWithoutStockCap ? false : validateStock,
          })
        )
        .filter((l) => l.quantity > 0)
    );
    setCart(lines);

    const holdingCustomerId =
      holding.customer != null && typeof holding.customer === 'object'
        ? holding.customer.id
        : holding.customer;
    if (holdingCustomerId != null && holdingCustomerId !== '') {
      setSelectedCustomer((prev) => {
        const next = {
          id: holdingCustomerId,
          name:
            holding.customer_name
            || (typeof holding.customer === 'object' ? holding.customer.name : null)
            || prev?.name
            || 'Customer',
          phone:
            holding.customer_phone
            || (typeof holding.customer === 'object' ? holding.customer.phone : null)
            || prev?.phone
            || '',
          wallet_balance:
            holding.customer_wallet_balance != null
              ? holding.customer_wallet_balance
              : typeof holding.customer === 'object' && holding.customer.wallet_balance != null
                ? holding.customer.wallet_balance
                : prev?.wallet_balance,
        };
        if (prev && String(prev.id) === String(holdingCustomerId)) {
          return {
            ...prev,
            ...next,
            name: next.name || prev.name,
            phone: next.phone || prev.phone || '',
          };
        }
        return next;
      });
    } else {
      setSelectedCustomer(WALK_IN_CUSTOMER);
    }
    const totalDue = parseFloat(holding.total);
    setPartialPayment(
      Number.isFinite(paid) &&
        Number.isFinite(totalDue) &&
        paid + 1e-9 < totalDue &&
        Boolean(holding.customer)
    );
    const comment = String(holding.rejection_reason || '').trim();
    if (holding.needs_salesperson_action || comment) {
      setReturnedSaleNotice({
        saleNumber: holding.sale_number || `#${holding.id}`,
        comment,
      });
      const itemCount = (holding.items || []).reduce(
        (n, item) => n + (Number(item.quantity) || 0),
        0,
      );
      setCorrectionSnapshot({
        total: Number.isFinite(totalDue) ? totalDue : 0,
        paid: Number.isFinite(paid) ? paid : 0,
        itemCount,
        paymentMethod: holding.payment_method || 'cash',
        customerId: holdingCustomerId ?? null,
      });
    } else {
      setReturnedSaleNotice(null);
      setCorrectionSnapshot(null);
    }
  }, [validateStock]);

  const loadActiveHolding = useCallback(async () => {
    if (!resumeSalePk && holdingCheckedRef.current) {
      return;
    }
    setLoadingHolding(true);
    try {
      if (resumeSalePk) {
        try {
          const open =
            typeof salesAPI.openForCorrection === 'function'
              ? salesAPI.openForCorrection
              : null;
          const res = open
            ? await open(resumeSalePk)
            : await salesAPI.get(resumeSalePk);
          const holding = res.data;
          const canFix =
            holding &&
            (holding.status === 'holding' || holding.needs_salesperson_action);
          if (canFix) {
            skipNextSyncRef.current = true;
            hydrateFromHolding(holding);
          } else {
            toast.error(
              holding?.status
                ? `This sale is not waiting for a fix on POS (status: ${holding.status}).`
                : 'This sale is not waiting for a fix on POS.'
            );
          }
        } catch (err) {
          const msg =
            err?.response?.data?.error ||
            err?.response?.data?.detail ||
            'This sale is not waiting for a fix on POS.';
          toast.error(typeof msg === 'string' ? msg : 'This sale is not waiting for a fix on POS.');
        }
        return;
      }
      const res = await salesAPI.activeHolding();
      const holding = res.data?.holding;
      if (shouldPromptForHoldingRecovery(holding)) {
        if (recoveryResolvedRef.current) {
          return;
        }
        setCartRecovery({
          source: 'holding',
          holding,
          itemCount: countHoldingItems(holding),
          label: holding.sale_number,
        });
        return;
      }
      if (holding?.items?.length) {
        skipNextSyncRef.current = true;
        hydrateFromHolding(holding);
      } else if (holding) {
        setHoldingId(holding.id);
        setHoldingNumber(holding.sale_number);
      }
    } catch {
      if (resumeSalePk) {
        toast.error('Could not open this sale on POS.');
      }
    } finally {
      holdingCheckedRef.current = true;
      setLoadingHolding(false);
    }
  }, [hydrateFromHolding, resumeSalePk]);

  const continueCartRecovery = useCallback(() => {
    if (!cartRecovery?.holding) return;
    setRecoveryBusy(true);
    try {
      skipNextSyncRef.current = true;
      recoveryResolvedRef.current = true;
      holdingCheckedRef.current = true;
      hydrateFromHolding(cartRecovery.holding);
      setCartRecovery(null);
    } finally {
      setRecoveryBusy(false);
    }
  }, [cartRecovery, hydrateFromHolding]);

  const startNewSaleFromRecovery = useCallback(async () => {
    setRecoveryBusy(true);
    try {
      const holding = cartRecovery?.holding;
      // Returned corrections stay in the queue — only purge ordinary drafts.
      const isCorrection = Boolean(
        returnedSaleNotice
        || holding?.needs_salesperson_action
        || holding?.rejection_reason
      );
      if (holding?.id && !isCorrection) {
        try {
          await salesAPI.cancelHolding(holding.id);
        } catch {
          /* best effort — draft may already be gone */
        }
      }
      recoveryResolvedRef.current = true;
      holdingCheckedRef.current = true;
      setCart([]);
      setHoldingId(null);
      setHoldingNumber('');
      setCartRecovery(null);
      setReturnedSaleNotice(null);
      setSelectedCustomer(WALK_IN_CUSTOMER);
      setCustomerQuery('');
    } finally {
      setRecoveryBusy(false);
    }
  }, [cartRecovery, returnedSaleNotice]);

  useEffect(() => {
    loadCustomers();
  }, [loadCustomers]);

  useEffect(() => {
    holdingCheckedRef.current = false;
    recoveryResolvedRef.current = false;
    loadActiveHolding();
    // One-shot per Terminal session / resumed sale — do not re-bind to loadActiveHolding
    // or customer search will reset the Continue-sale latch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumeSalePk]);

  const searchProducts = useCallback(async (q) => {
    const term = q.trim();
    if (!term) {
      setSearchResults([]);
      return;
    }
    setSearching(true);
    try {
      const res = await productsAPI.list({ search: term, is_active: 'true', page_size: 10 });
      const data = res.data.results || res.data || [];
      const rows = Array.isArray(data) ? data : [];
      setSearchResults(rows.map((p) => normalizeProductForSale(p)));
    } catch {
      setSearchResults([]);
    } finally {
      setSearching(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => searchProducts(searchQuery), 280);
    return () => clearTimeout(t);
  }, [searchQuery, searchProducts]);

  const buildHoldingPayload = useCallback(
    () => {
      let customerId = customerIdForSale(selectedCustomer);
      // Correction Mode: never drop the returned sale's customer on sync.
      if (
        (customerId == null || customerId === '')
        && returnedSaleNotice
        && correctionSnapshot?.customerId != null
        && correctionSnapshot.customerId !== ''
      ) {
        customerId = correctionSnapshot.customerId;
      }
      const payload = {
        holding_id: holdingId,
        items: buildHoldingItemsFromCart(cart),
        customer_id: customerId,
        tax_amount: parseFloat(taxAmount.toFixed(2)),
        discount_amount: parseFloat(discountAmount.toFixed(2)),
        client_channel: 'web',
      };
      if (returnedSaleNotice) {
        const paid = parseFloat(amountPaid);
        payload.payment_method = paymentMethod;
        payload.payment_reference = paymentReference || '';
        payload.amount_paid = Number.isFinite(paid) && paid >= 0 ? paid : 0;
      }
      return payload;
    },
    [
      holdingId,
      cart,
      selectedCustomer,
      taxAmount,
      discountAmount,
      returnedSaleNotice,
      correctionSnapshot,
      paymentMethod,
      paymentReference,
      amountPaid,
    ]
  );

  /**
   * Run draft writes one at a time.
   *
   * The 600ms sync and Checkout both save the same cart. If they run together,
   * each insert stays and 28 becomes 56.
   *
   * @param {() => Promise<*>} task
   * @returns {Promise<*>}
   */
  const enqueueHoldingWrite = useCallback((task) => {
    const run = holdingWriteChainRef.current.then(task, task);
    holdingWriteChainRef.current = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }, []);

  const syncHolding = useCallback(async () => {
    if (skipNextSyncRef.current) {
      skipNextSyncRef.current = false;
      return;
    }
    const payload = buildHoldingPayload();
    setSyncingHolding(true);
    try {
      await enqueueHoldingWrite(async () => {
        const res = await salesAPI.saveHolding(payload);
        holdingIdRef.current = res.data.id;
        setHoldingId(res.data.id);
        setHoldingNumber(res.data.sale_number);
      });
    } catch (err) {
      toast.error(formatApiError(err, 'Could not save draft invoice'));
    } finally {
      setSyncingHolding(false);
    }
  }, [buildHoldingPayload, enqueueHoldingWrite]);

  useEffect(() => {
    if (loadingHolding || cartRecovery || submitting || showSaleCommitConfirm) return;
    if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    syncTimerRef.current = setTimeout(() => {
      if (cart.length === 0 && !holdingId) return;
      syncHolding();
    }, HOLDING_SYNC_MS);
    return () => {
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    };
  }, [cart, selectedCustomer, taxAmount, discountAmount, loadingHolding, holdingId, cartRecovery, submitting, showSaleCommitConfirm, syncHolding]);

  const addToCart = useCallback((product, variant = null) => {
    if (validateStock && isProductOutOfStock(product)) {
      toast.warning(`${product.name} is out of stock`);
      return;
    }
    if (shouldOpenVariantPicker(product) && !variant) {
      setVariantPickerProduct(product);
      return;
    }
    const base = normalizeProductForSale(product);
    const draft = buildBillingCartLine(base, variant, { validateStock });
    const line = {
      ...draft,
      variant_id: isProductVariantsEnabled() ? draft.variant_id : null,
      has_variants: isProductVariantsEnabled() ? draft.has_variants : false,
    };
    const stockCap = validateStock ? getLineStockCap(line) : null;

    setCart((prev) => {
      const key = cartItemKey(line);
      const idx = prev.findIndex((i) => cartItemKey(i) === key);
      if (idx >= 0) {
        const next = [...prev];
        const cap = validateStock ? getLineStockCap(next[idx]) : null;
        const newQty = next[idx].quantity + 1;
        if (cap !== null && newQty > cap) {
          toast.warning(`Only ${cap} in stock`);
          return prev;
        }
        next[idx] = applyStockCapToLine({ ...next[idx], quantity: newQty }, validateStock);
        return next;
      }
      if (stockCap !== null && stockCap < 1) {
        toast.warning('Out of stock');
        return prev;
      }
      return [...prev, applyStockCapToLine(line, validateStock)];
    });
    setSearchQuery('');
    setSearchResults([]);
  }, [validateStock]);

  const updateQty = useCallback((key, delta) => {
    setCart((prev) =>
      prev
        .map((item) => {
          if (cartItemKey(item) !== key) return item;
          const cap = validateStock ? getLineStockCap(item) : null;
          const nextQty = item.quantity + delta;
          if (nextQty <= 0) return null;
          if (cap !== null && nextQty > cap) {
            toast.warning(`Only ${cap} in stock for ${item.name}`);
            return item;
          }
          return applyStockCapToLine({ ...item, quantity: nextQty }, validateStock);
        })
        .filter(Boolean)
    );
  }, [validateStock]);

  const setQty = useCallback((key, newQty) => {
    const requested = Math.max(0, parseInt(newQty, 10) || 0);
    if (requested === 0) {
      setCart((prev) => prev.filter((i) => cartItemKey(i) !== key));
      return;
    }
    setCart((prev) =>
      prev.map((item) => {
        if (cartItemKey(item) !== key) return item;
        return applyStockCapToLine({ ...item, quantity: requested }, validateStock);
      })
    );
  }, [validateStock]);

  const setLinePrice = useCallback((key, rawPrice, { mayEditPricing = false } = {}) => {
    setCart((prev) => {
      const target = prev.find((i) => cartItemKey(i) === key);
      if (!target) return prev;
      const catalog = target.catalog_price ?? target.selling_price ?? target.price;
      const error = saleUnitPriceOverrideError({
        catalogPrice: catalog,
        requestedPrice: rawPrice,
        mayEditPricing,
      });
      if (error) {
        toast.warning(error);
        return prev;
      }
      const nextPrice = normalizeMoney(rawPrice);
      return prev.map((item) =>
        cartItemKey(item) === key
          ? {
              ...item,
              price: nextPrice,
              // Keep catalog floor stable; only the charged unit price changes.
              catalog_price: item.catalog_price ?? catalog,
              selling_price: item.catalog_price ?? item.selling_price ?? catalog,
            }
          : item
      );
    });
  }, []);

  const removeLine = useCallback((key) => {
    setCart((prev) => prev.filter((i) => cartItemKey(i) !== key));
  }, []);

  const clearCart = useCallback(async () => {
    // Do not purge returned-for-correction holdings from clear-cart.
    if (holdingId && !returnedSaleNotice) {
      try {
        await salesAPI.cancelHolding(holdingId);
      } catch {
        /* best effort */
      }
    }
    setCart([]);
    setHoldingId(null);
    setHoldingNumber('');
    setAmountPaid('');
    setPaymentReference('');
    setReturnedSaleNotice(null);
    setCorrectionSnapshot(null);
    setSelectedCustomer(WALK_IN_CUSTOMER);
    setCustomerQuery('');
  }, [holdingId, returnedSaleNotice]);

  const checkout = useCallback(async (overrides = {}) => {
    if (submitting) return;
    if (cart.length === 0) {
      toast.warning('Add at least one item');
      return;
    }

    if (syncTimerRef.current) {
      clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }
    const creating = !holdingId && !holdingIdRef.current;
    let id = holdingId || holdingIdRef.current;
    try {
      const saved = await enqueueHoldingWrite(async () => {
        const payload = buildHoldingPayload();
        if (!payload.holding_id && holdingIdRef.current) {
          payload.holding_id = holdingIdRef.current;
        }
        return salesAPI.saveHolding(payload);
      });
      id = saved.data.id;
      holdingIdRef.current = id;
      setHoldingId(id);
      setHoldingNumber(saved.data.sale_number);
    } catch (err) {
      toast.error(formatApiError(
        err,
        creating ? 'Could not create draft invoice' : 'Could not update draft invoice',
      ));
      return;
    }

    const paymentRef = String(overrides.paymentReference ?? paymentReference ?? '').trim();
    if (overrides.paymentReference != null) {
      setPaymentReference(paymentRef);
    }

    const paidCheck = evaluateBillingAmountPaid(amountPaid, {
      paymentMethod,
      partialPayment,
      hasRegisteredCustomer: isRegisteredPosCustomer(selectedCustomer),
      total,
    });
    const dest = String(
      overrides.mpesaDestination ?? mpesaDestination ?? '',
    )
      .trim()
      .toLowerCase();
    if (overrides.mpesaDestination != null) {
      setMpesaDestination(dest);
    }
    const receipt =
      overrides.paymentReceiptFile !== undefined
        ? overrides.paymentReceiptFile
        : paymentReceiptFile;
    if (overrides.paymentReceiptFile !== undefined) {
      setPaymentReceiptFile(receipt);
    }

    if (paymentMethod === 'mpesa') {
      if (mpesaCollectingNow(paymentMethod, paidCheck)) {
        if (!dest) {
          toast.warning('Choose till or bank before entering the M-Pesa code.');
          return;
        }
        if (terminalMpesaScreenshotRequired() && !receipt) {
          toast.warning('Attach a screenshot of the M-Pesa payment (till or bank).');
          return;
        }
        const codeError = mpesaReceiptMessage(paymentRef);
        if (codeError) {
          toast.warning(codeError);
          return;
        }
      }
    } else if (paymentReferenceRequired(paymentMethod) && !paymentRef) {
      toast.warning('Enter the M-Pesa confirmation code.');
      return;
    }
    if (!paidCheck.ok) {
      toast.warning(paidCheck.message);
      return;
    }
    const paid = paidCheck.paid;
    if (requireCustomer && (!selectedCustomer || isWalkInCustomer(selectedCustomer))) {
      toast.warning('Select a registered customer to complete this sale.');
      return;
    }
    if (paid < total && !partialPayment) {
      toast.warning(
        'Enable "Allow debt / partial payment" to record unpaid balance as debt.'
      );
      return;
    }
    if (partialPayment) {
      if (!allowPartialPayment) {
        toast.warning('Partial payment is disabled in store settings.');
        return;
      }
      if (isWalkInCustomer(selectedCustomer)) {
        toast.warning('Select a registered customer to record balance as debt.');
        return;
      }
    }

    const amountPaidValue = paid;
    const customerName =
      selectedCustomer && !isWalkInCustomer(selectedCustomer)
        ? selectedCustomer.name
        : null;
    const itemCount = cart.reduce((n, i) => n + (Number(i.quantity) || 0), 0);
    const unchangedCorrection = Boolean(
      returnedSaleNotice
      && correctionLooksUnchanged(correctionSnapshot, {
        total,
        paid: amountPaidValue,
        itemCount,
        paymentMethod,
      }),
    );
    const payLater = !!partialPayment && amountPaidValue <= 0;
    const storedMethod = payLater ? 'on_account' : paymentMethod;
    setPendingCheckout({
      holdingId: id,
      paid: amountPaidValue,
      paymentMethod: storedMethod,
      paymentReference:
        storedMethod === 'mpesa' || paymentReferenceRequired(paymentMethod)
          ? paymentRef
          : '',
      mpesaDestination: storedMethod === 'mpesa' && amountPaidValue > 0 ? dest : '',
      paymentReceiptFile: storedMethod === 'mpesa' && amountPaidValue > 0 ? receipt : null,
      partialPayment,
      confirmUnchanged: unchangedCorrection,
      summary: buildSaleCommitSummary({
        total,
        received: amountPaidValue,
        paymentMethod: storedMethod,
        itemCount,
        customerName,
        paymentReference: paymentRef,
        unchangedCorrection,
      }),
    });
    setShowSaleCommitConfirm(true);
  }, [
    submitting,
    cart,
    holdingId,
    buildHoldingPayload,
    enqueueHoldingWrite,
    amountPaid,
    paymentReference,
    mpesaDestination,
    paymentReceiptFile,
    paymentMethod,
    partialPayment,
    allowPartialPayment,
    requireCustomer,
    selectedCustomer,
    total,
    returnedSaleNotice,
    correctionSnapshot,
  ]);

  const confirmCheckout = useCallback(async () => {
    if (submitting || confirmLockRef.current || !pendingCheckout) return;
    confirmLockRef.current = true;
    const {
      holdingId: id,
      paid,
      paymentMethod: method,
      paymentReference: reference,
      mpesaDestination: dest,
      paymentReceiptFile: receipt,
      partialPayment: allowPartial,
      confirmUnchanged,
    } = pendingCheckout;
    const wasCorrection = Boolean(returnedSaleNotice);

    setSubmitting(true);
    try {
      const checkoutPayload = {
        payment_method: method,
        payment_reference: reference || '',
        mpesa_destination: dest || '',
        amount_paid: paid,
        allow_partial_payment: allowPartial,
        excess_payment_choice: 'change',
        client_channel: 'web',
        confirm_unchanged: Boolean(confirmUnchanged),
        pos_surface: 'terminal',
      };
      let body = checkoutPayload;
      if (receipt) {
        body = new FormData();
        Object.entries(checkoutPayload).forEach(([key, value]) => {
          if (value === undefined || value === null) return;
          body.append(key, String(value));
        });
        body.append('payment_receipt_image', receipt);
      }
      const res = await salesAPI.checkout(id, body);
      const sale = {
        ...res.data,
        change: Math.max(0, paid - parseFloat(res.data.total)),
      };
      setLastSale(sale);
      setShowReceipt(true);
      setCart([]);
      setHoldingId(null);
      setHoldingNumber('');
      setAmountPaid('');
      setPaymentReference('');
      setMpesaDestination('');
      setPaymentReceiptFile(null);
      setDiscount(0);
      setTaxPct(0);
      setSelectedCustomer(WALK_IN_CUSTOMER);
      setCustomerQuery('');
      setReturnedSaleNotice(null);
      setCorrectionSnapshot(null);
      setPendingCheckout(null);
      setShowSaleCommitConfirm(false);
      toast.success(
        saleCheckoutSuccessToast(sale, {
          completedMessage:
            paid === 0 && parseFloat(res.data.total) > 0
              ? 'Sale completed. Full amount recorded as debt.'
              : paid < parseFloat(res.data.total)
                ? 'Sale completed. Balance recorded as debt.'
                : 'Sale completed',
        })
      );
      if (wasCorrection) {
        dispatchSaleCorrectionSubmitted({ saleId: sale.id });
      }
    } catch (err) {
      const msg = formatApiError(err, 'Checkout failed');
      toast.error(msg);
      if (err.response?.status === 404) {
        setHoldingId(null);
        setHoldingNumber('');
      }
    } finally {
      confirmLockRef.current = false;
      setSubmitting(false);
    }
  }, [submitting, pendingCheckout, returnedSaleNotice]);

  const cancelSaleCommitConfirm = useCallback(() => {
    if (submitting) return;
    setShowSaleCommitConfirm(false);
    setPendingCheckout(null);
  }, [submitting]);

  const filteredCustomers = useMemo(() => {
    const registered = customers.filter((c) => !isWalkInCustomer(c));
    return registered.slice(0, 25);
  }, [customers]);

  return {
    searchQuery,
    setSearchQuery,
    searchResults,
    searching,
    cart,
    itemCount,
    subtotal,
    discountAmount,
    taxableValue,
    taxAmount,
    total,
    taxPct,
    setTaxPct,
    discount,
    setDiscount,
    discountType,
    setDiscountType,
    paymentMethod,
    setPaymentMethod,
    partialPayment,
    setPartialPayment,
    attemptSetPartialPayment,
    payFullAmountLater,
    partialPaymentCustomerPrompt,
    closePartialPaymentCustomerPrompt,
    amountPaid,
    setAmountPaid,
    paymentReference,
    setPaymentReference,
    mpesaDestination,
    setMpesaDestination,
    paymentReceiptFile,
    setPaymentReceiptFile,
    selectedCustomer,
    setSelectedCustomer,
    addCustomerAndSelect,
    selectWalkInCustomer,
    loadCustomers,
    isWalkInCustomer,
    customerQuery,
    setCustomerQuery,
    filteredCustomers,
    holdingNumber,
    syncingHolding,
    loadingHolding,
    submitting,
    addToCart,
    updateQty,
    setQty,
    setLinePrice,
    removeLine,
    clearCart,
    checkout,
    confirmCheckout,
    cancelSaleCommitConfirm,
    pendingCheckout,
    showSaleCommitConfirm,
    setShowSaleCommitConfirm,
    variantPickerProduct,
    setVariantPickerProduct,
    lastSale,
    showReceipt,
    setShowReceipt,
    showDiscount,
    showTax,
    allowPartialPayment,
    requireCustomer,
    validateStock,
    cartRecovery,
    recoveryBusy,
    continueCartRecovery,
    startNewSaleFromRecovery,
    returnedSaleNotice,
    correctionSnapshot,
  };
}
