import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CATALOG_FETCH_PAGE_SIZE } from '../../../config/pagination';
import {
  productsAPI,
  categoriesAPI,
  customersAPI,
  salesAPI,
  authAPI,
  inventoryAPI,
} from '../../../services/api';
import { toast } from '../../../utils/toast';
import { saleCheckoutSuccessToast } from '../../../utils/saleCompletionApproval';
import { normalizeProductForSale } from '../../../utils/moduleFeatures';
import { isProductOutOfStock } from '../../../utils/productStock';
import { shouldOpenVariantPicker } from '../../../utils/variantSelector';
import {
  extractProductScanCode,
  isDuplicateScan,
  pickExactScanProduct,
} from '../../../utils/posBarcodeScan';
import {
  posCartDraftKey,
  serializeRetailCartDraft,
  loadRetailCartDraft,
  saveRetailCartDraft,
  clearRetailCartDraft,
  localDraftNeedsRecoveryPrompt,
  countLocalDraftItems,
  countHoldingItems,
  resolveBranchIdFromUser,
  shouldPromptForHoldingRecovery,
} from '../../../utils/posCartRecovery';
import { holdingSaleItemToCartLine } from '../../../utils/billingCartLine';
import { mergeCartLines, buildHoldingItemsFromCart } from '../../../utils/mergeCartLines';
import { customerIdForSale } from '../../../utils/walkInCustomer';
import { useModuleSettings } from '../../../hooks/useModuleSettings';
import { paymentReferenceRequired } from '../../../utils/paymentMethods';
import { mpesaReceiptMessage } from '../../../utils/formValidation';
import { mpesaCollectingNow } from '../../../utils/mpesaCapture';
import {
  evaluatePosAmountReceived,
  isRegisteredPosCustomer,
} from '../../../utils/posCheckoutValidation';
import { evaluatePartialPaymentToggle } from '../../../utils/billingPartialPayment';
import { buildSaleCommitSummary } from '../../../utils/saleCommitSummary';
import { correctionLooksUnchanged } from '../../../utils/correctionUnchanged';
import { dispatchSaleCorrectionSubmitted } from '../../../utils/saleCorrectionEvents';
import { prependCustomerToList } from '../../../utils/walkInCustomer';
import { newIdempotencyKey } from '../../../utils/idempotencyKey';
import {
  salesShowDiscount,
  salesShowTax,
  salesShowDelivery,
  salesRequireCustomer,
  salesAllowPartialPayment,
  salesAllowExcessToWallet,
  salesValidateStock,
} from '../../../utils/salesDisplay';
import {
  normalizeMoney,
  saleUnitPriceOverrideError,
} from '../../../utils/saleUnitPrice';
import { cartItemKey, cartLineKey, saleLineKey } from '../../../utils/cartLineKey';

export { cartItemKey, cartLineKey, saleLineKey };

/**
 * Resolve the *effective* stock cap for a cart line.
 *
 * Returns `null` when the item is not stock-tracked (e.g. a service product
 * with no quantity) — in that case the UI should not impose any cap.
 */
export const getLineStockCap = (item) => {
  if (item == null) return null;
  const raw = item.stock_quantity;
  if (raw === undefined || raw === null || raw === '') return null;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) ? n : null;
};

/**
 * usePOSState
 *
 * Owns every piece of POS state and the business logic that mutates it.
 * Returned as a flat bag so child components can pick what they need without
 * prop-drilling 35 props through 4 layers.
 *
 * What lives here:
 *  - data loads (products / categories / customers / user)
 *  - search + filter state with debounce
 *  - cart mutations (add / qty change / remove / clear)
 *  - totals (subtotal, discount, tax, delivery, total)
 *  - checkout: cash-tendered, payment method, partial/excess flows
 *  - sale submission with in-flight guard (double-submit protection)
 *
 * What does NOT live here:
 *  - UI/layout — that's POSPage and its children
 *  - one-off device tricks (fullscreen, system calculator) — those are
 *    component-local
 */
export function usePOSState({ sendForApproval = false, resumeSaleId = null } = {}) {
  const { settings: salesModuleSettings } = useModuleSettings('sales');
  const validateStock = salesValidateStock(salesModuleSettings);
  const requireCustomer = salesRequireCustomer(salesModuleSettings);
  const allowPartialPayment = salesAllowPartialPayment(salesModuleSettings);
  const allowExcessToWallet = salesAllowExcessToWallet(salesModuleSettings);

  const stockCapForItem = useCallback(
    (item) => (validateStock ? getLineStockCap(item) : null),
    [validateStock]
  );

  // --- Data ---
  const [products, setProducts] = useState([]);
  const [categories, setCategories] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  /** Product ids blocked by an open stock checkpoint (must count stock at hand first). */
  const [blockedCheckpointProductIds, setBlockedCheckpointProductIds] = useState(
    () => new Set()
  );

  // --- Filter / search ---
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [selectedSubcategory, setSelectedSubcategory] = useState(null);

  // --- Cart ---
  const [cart, setCart] = useState([]);

  // --- Customer ---
  const [selectedCustomer, setSelectedCustomer] = useState(null);

  // --- Totals knobs ---
  const [taxPct, setTaxPct] = useState(0);          // VAT / sales-tax %
  const [discount, setDiscount] = useState(0);
  const [discountType, setDiscountType] = useState('percentage'); // 'percentage' | 'flat'
  const [deliveryEnabled, setDeliveryEnabled] = useState(false);
  const [deliveryMethod, setDeliveryMethod] = useState('pickup');
  const [deliveryCost, setDeliveryCost] = useState(0);
  const [shippingAddress, setShippingAddress] = useState('');

  // --- Checkout ---
  const [paymentMethod, setPaymentMethod] = useState('cash');
  const [receivedAmount, setReceivedAmount] = useState('');
  const [paymentOnAccount, setPaymentOnAccount] = useState(false);
  const [paymentOnAccountCustomerPrompt, setPaymentOnAccountCustomerPrompt] = useState(false);
  const [paymentReference, setPaymentReference] = useState('');
  const [mpesaDestination, setMpesaDestination] = useState('');
  const [paymentReceiptFile, setPaymentReceiptFile] = useState(null);
  const [submitting, setSubmitting] = useState(false);     // double-submit guard

  const attemptSetPaymentOnAccount = useCallback((checked) => {
    const { allow } = evaluatePartialPaymentToggle(checked, selectedCustomer);
    if (allow) {
      setPaymentOnAccount(checked);
      if (!checked) setPaymentOnAccountCustomerPrompt(false);
      return true;
    }
    setPaymentOnAccountCustomerPrompt(true);
    return false;
  }, [selectedCustomer]);

  const payFullAmountLater = useCallback(() => {
    if (!attemptSetPaymentOnAccount(true)) return;
    setReceivedAmount('0');
  }, [attemptSetPaymentOnAccount]);

  useEffect(() => {
    if (paymentOnAccount && !isRegisteredPosCustomer(selectedCustomer)) {
      setPaymentOnAccount(false);
    }
  }, [selectedCustomer, paymentOnAccount]);

  // --- Pending confirmation state (lifted so dialogs can read it) ---
  const [pendingSaleData, setPendingSaleData] = useState(null);
  const [showPartialPaymentConfirm, setShowPartialPaymentConfirm] = useState(false);
  const [showExcessPaymentConfirm, setShowExcessPaymentConfirm] = useState(false);
  const [showSaleCommitConfirm, setShowSaleCommitConfirm] = useState(false);

  // --- Receipt / success after sale ---
  const [lastSale, setLastSale] = useState(null);
  const [showReceipt, setShowReceipt] = useState(false);

  // --- Variant picker ---
  const [variantPickerProduct, setVariantPickerProduct] = useState(null);

  const [cartRecovery, setCartRecovery] = useState(null);
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [holdingId, setHoldingId] = useState(null);
  const [serverHoldingChecked, setServerHoldingChecked] = useState(false);
  const [returnedSaleNotice, setReturnedSaleNotice] = useState(null);
  const [correctionSnapshot, setCorrectionSnapshot] = useState(null);
  const draftCheckedRef = useRef(false);
  const resumeSaleIdNum = Number.parseInt(resumeSaleId, 10);
  const resumeSalePk =
    Number.isFinite(resumeSaleIdNum) && resumeSaleIdNum > 0 ? resumeSaleIdNum : null;

  // --- Bookkeeping ---
  const [orderNumber, setOrderNumber] = useState(
    () => `#ORD${Date.now().toString().slice(-6)}`
  );

  // Track the most-recent search/category state so a stale fetch can't
  // overwrite results from a fresher query.
  const requestSeqRef = useRef(0);

  // ------------------------------------------------------------------
  // Data loaders
  // ------------------------------------------------------------------

  const loadCategories = useCallback(async () => {
    try {
      const res = await categoriesAPI.list({ is_active: 'true' });
      const data = res.data.results || res.data || [];
      const organised = data
        .map((cat) => ({ ...cat, children: data.filter((c) => c.parent === cat.id) }))
        .filter((cat) => !cat.parent);
      setCategories(organised);
    } catch (e) {
      // Categories are non-fatal; the All tab still shows everything.
    }
  }, []);

  const loadProducts = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    try {
      const params = { is_active: 'true', page_size: CATALOG_FETCH_PAGE_SIZE };
      if (selectedCategory !== 'all') params.category = selectedCategory;
      if (selectedSubcategory) params.subcategory = selectedSubcategory;
      if (searchQuery.trim()) params.search = searchQuery.trim();
      const res = await productsAPI.list(params);
      if (seq !== requestSeqRef.current) return;       // stale, ignore
      const data = res.data.results || res.data || [];
      const rows = Array.isArray(data) ? data : [];
      setProducts(rows.map((p) => normalizeProductForSale(p)));
    } catch (e) {
      if (seq === requestSeqRef.current) setProducts([]);
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  }, [selectedCategory, selectedSubcategory, searchQuery]);

  const loadCustomers = useCallback(async () => {
    try {
      // Cap matches API max page size; CustomerPicker searches for the rest.
      const res = await customersAPI.list({ is_active: true, page_size: 200 });
      const data = res.data.results || res.data || [];
      const list = Array.isArray(data) ? data : [];
      // A virtual walk-in customer keeps the UX simple (one customer field,
      // always populated) without polluting the customers table with a
      // synthetic row. Sale processing turns id==='walk-in' into null.
      const walkIn = { id: 'walk-in', name: 'Walk-in customer', customer_code: 'WALK-IN', is_active: true };
      if (requireCustomer) {
        setCustomers(list);
        setSelectedCustomer((prev) => (prev && prev.id !== 'walk-in' ? prev : null));
      } else {
        const merged = list.some((c) => c.id === 'walk-in') ? list : [walkIn, ...list];
        setCustomers(merged);
        setSelectedCustomer((prev) => prev || walkIn);
      }
    } catch (e) {
      const walkIn = { id: 'walk-in', name: 'Walk-in customer', customer_code: 'WALK-IN', is_active: true };
      if (requireCustomer) {
        setCustomers([]);
        setSelectedCustomer(null);
      } else {
        setCustomers([walkIn]);
        setSelectedCustomer((prev) => prev || walkIn);
      }
    }
  }, [requireCustomer]);

  const addCustomerAndSelect = useCallback(
    (customer) => {
      if (!customer?.id) return;
      setCustomers((prev) => prependCustomerToList(prev, customer, { requireCustomer }));
      setSelectedCustomer(customer);
      setPaymentOnAccountCustomerPrompt(false);
    },
    [requireCustomer]
  );

  const loadUser = useCallback(async () => {
    try {
      const stored = localStorage.getItem('user');
      if (stored) {
        setUser(JSON.parse(stored));
        return;
      }
      const res = await authAPI.me();
      setUser(res.data?.user || res.data);
    } catch (e) {
      setUser({ username: 'Admin' });
    }
  }, []);

  const loadBlockedCheckpointProducts = useCallback(async () => {
    try {
      const res = await inventoryAPI.blockedCheckpointProducts();
      const ids = Array.isArray(res.data?.product_ids) ? res.data.product_ids : [];
      setBlockedCheckpointProductIds(new Set(ids.map((id) => Number(id))));
    } catch {
      setBlockedCheckpointProductIds(new Set());
    }
  }, []);

  useEffect(() => {
    loadCategories();
    loadCustomers();
    loadUser();
    loadBlockedCheckpointProducts();
  }, [loadCategories, loadCustomers, loadUser, loadBlockedCheckpointProducts]);

  const cartDraftKey = useMemo(() => {
    if (!user?.id) return null;
    return posCartDraftKey(user.id, resolveBranchIdFromUser(user));
  }, [user]);

  useEffect(() => {
    if (!user?.id) return undefined;
    let cancelled = false;
    (async () => {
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
            if (cancelled) return;
            const canFix =
              holding &&
              (holding.status === 'holding' || holding.needs_salesperson_action);
            if (canFix) {
              setCartRecovery({
                source: 'holding',
                holding,
                itemCount: countHoldingItems(holding),
                label: holding.sale_number,
                autoContinue: true,
              });
              setHoldingId(holding.id);
            } else {
              toast.error(
                holding?.status
                  ? `This sale is not waiting for a fix on POS (status: ${holding.status}).`
                  : 'This sale is not waiting for a fix on POS.'
              );
            }
          } catch (err) {
            if (!cancelled) {
              const msg =
                err?.response?.data?.error ||
                err?.response?.data?.detail ||
                'This sale is not waiting for a fix on POS.';
              toast.error(
                typeof msg === 'string' ? msg : 'This sale is not waiting for a fix on POS.'
              );
            }
          }
        } else {
          const res = await salesAPI.activeHolding();
          const holding = res.data?.holding;
          if (cancelled) return;
          if (shouldPromptForHoldingRecovery(holding)) {
            setCartRecovery({
              source: 'holding',
              holding,
              itemCount: countHoldingItems(holding),
              label: holding.sale_number,
            });
            setHoldingId(holding.id);
          }
        }
      } catch {
        if (resumeSalePk && !cancelled) {
          toast.error('Could not open this sale on POS.');
        }
      } finally {
        if (!cancelled) setServerHoldingChecked(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user?.id, resumeSalePk]);

  useEffect(() => {
    if (!cartDraftKey || draftCheckedRef.current || !serverHoldingChecked) return;
    draftCheckedRef.current = true;
    if (cartRecovery || resumeSalePk) return;
    const draft = loadRetailCartDraft(cartDraftKey);
    if (localDraftNeedsRecoveryPrompt(draft)) {
      setCartRecovery({
        source: 'local',
        draft,
        itemCount: countLocalDraftItems(draft),
      });
    }
  }, [cartDraftKey, serverHoldingChecked, cartRecovery, resumeSalePk]);

  useEffect(() => {
    if (!cartDraftKey || cartRecovery) return;
    if (cart.length === 0) {
      if (!draftCheckedRef.current) return;
      const pending = loadRetailCartDraft(cartDraftKey);
      if (pending && localDraftNeedsRecoveryPrompt(pending)) return;
      clearRetailCartDraft(cartDraftKey);
      return;
    }
    const timer = setTimeout(() => {
      saveRetailCartDraft(
        cartDraftKey,
        serializeRetailCartDraft({
          cart,
          selectedCustomer,
          taxPct,
          discount,
          discountType,
          paymentMethod,
        })
      );
    }, 450);
    return () => clearTimeout(timer);
  }, [
    cart,
    cartDraftKey,
    cartRecovery,
    selectedCustomer,
    taxPct,
    discount,
    discountType,
    paymentMethod,
  ]);

  const continueCartRecovery = useCallback(() => {
    const holding = cartRecovery?.holding;
    if (holding) {
      setRecoveryBusy(true);
      try {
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
            .filter((line) => line.quantity > 0)
        );
        setCart(lines);
        const subtotal = parseFloat(holding.subtotal) || 0;
        setTaxPct(
          subtotal > 0
            ? ((parseFloat(holding.tax_amount) || 0) / subtotal) * 100
            : 0
        );
        setDiscount(parseFloat(holding.discount_amount) || 0);
        setDiscountType('flat');
        if (holding.payment_method) setPaymentMethod(holding.payment_method);
        // Only prefill Amount paid when money was actually taken — unpaid
        // corrections must start blank so Confirm is not clicked by mistake.
        const paid = parseFloat(holding.amount_paid);
        if (Number.isFinite(paid) && paid > 0) {
          setReceivedAmount(String(paid));
        } else {
          setReceivedAmount('');
        }
        if (holding.payment_reference) {
          setPaymentReference(String(holding.payment_reference));
        }
        const holdingCustomerId =
          holding.customer != null && typeof holding.customer === 'object'
            ? holding.customer.id
            : holding.customer;
        if (holdingCustomerId != null && holdingCustomerId !== '') {
          const fromList = customers.find(
            (c) => String(c.id) === String(holdingCustomerId),
          );
          setSelectedCustomer({
            ...(fromList || {}),
            id: holdingCustomerId,
            name: holding.customer_name || fromList?.name || 'Customer',
            phone: holding.customer_phone || fromList?.phone || '',
            wallet_balance:
              holding.customer_wallet_balance != null
                ? holding.customer_wallet_balance
                : fromList?.wallet_balance,
          });
        }
        const totalDue = parseFloat(holding.total);
        setPaymentOnAccount(
          Number.isFinite(paid) &&
            Number.isFinite(totalDue) &&
            paid + 1e-9 < totalDue &&
            Boolean(holdingCustomerId)
        );
        setHoldingId(holding.id);
        const comment = String(holding.rejection_reason || '').trim();
        if (holding.needs_salesperson_action || comment) {
          setReturnedSaleNotice({
            saleNumber: holding.sale_number || `#${holding.id}`,
            comment,
          });
          setCorrectionSnapshot({
            total: Number.isFinite(totalDue) ? totalDue : 0,
            paid: Number.isFinite(paid) ? paid : 0,
            itemCount: (holding.items || []).reduce(
              (n, item) => n + (Number(item.quantity) || 0),
              0,
            ),
            paymentMethod: holding.payment_method || 'cash',
            customerId: holdingCustomerId ?? null,
          });
        } else {
          setReturnedSaleNotice(null);
          setCorrectionSnapshot(null);
        }
        setCartRecovery(null);
      } finally {
        setRecoveryBusy(false);
      }
      return;
    }
    const draft = cartRecovery?.draft;
    if (!draft) return;
    setRecoveryBusy(true);
    try {
      setCart(
        (draft.cart || []).map((line) =>
          normalizeProductForSale({
            ...line,
            price: parseFloat(line.price),
            quantity: Math.max(1, parseInt(line.quantity, 10) || 1),
          })
        )
      );
      setTaxPct(parseFloat(draft.taxPct) || 0);
      setDiscount(parseFloat(draft.discount) || 0);
      setDiscountType(draft.discountType === 'flat' ? 'flat' : 'percentage');
      if (draft.paymentMethod) setPaymentMethod(draft.paymentMethod);
      if (draft.selectedCustomer) {
        setSelectedCustomer((prev) => {
          if (draft.selectedCustomer.id === 'walk-in') {
            return (
              customers.find((c) => c.id === 'walk-in') || draft.selectedCustomer
            );
          }
          return (
            customers.find((c) => c.id === draft.selectedCustomer.id) ||
            draft.selectedCustomer
          );
        });
      }
      setCartRecovery(null);
    } finally {
      setRecoveryBusy(false);
    }
  }, [cartRecovery, customers, validateStock]);

  useEffect(() => {
    if (!cartRecovery?.autoContinue || !cartRecovery.holding) return;
    continueCartRecovery();
  }, [cartRecovery, continueCartRecovery]);

  const startNewSaleFromRecovery = useCallback(async () => {
    setRecoveryBusy(true);
    try {
      const holding = cartRecovery?.holding;
      const abandonId = holding?.id || holdingId;
      // Returned corrections stay in the queue — only purge ordinary drafts.
      const isCorrection = Boolean(
        returnedSaleNotice
        || holding?.needs_salesperson_action
        || holding?.rejection_reason
      );
      if (abandonId && !isCorrection) {
        try {
          await salesAPI.cancelHolding(abandonId);
        } catch {
          /* draft may already be gone */
        }
      }
      if (cartDraftKey) clearRetailCartDraft(cartDraftKey);
      setCart([]);
      setCartRecovery(null);
      setHoldingId(null);
      setReturnedSaleNotice(null);
      setReceivedAmount('');
      setDiscount(0);
      setTaxPct(0);
      setSelectedCustomer(
        customers.find((c) => c.id === 'walk-in') || {
          id: 'walk-in',
          name: 'Walk-in customer',
        }
      );
    } finally {
      setRecoveryBusy(false);
    }
  }, [cartDraftKey, cartRecovery, customers, holdingId, returnedSaleNotice]);

  // Debounced product reload on filter/search changes.
  useEffect(() => {
    const t = setTimeout(() => {
      loadProducts();
    }, 450);
    return () => clearTimeout(t);
  }, [loadProducts]);

  // ------------------------------------------------------------------
  // Cart mutations
  // ------------------------------------------------------------------

  const lastPickerAddRef = useRef({ stamp: '', at: 0 });
  const lastScanRef = useRef({ code: '', at: 0 });
  const saleSubmitLockRef = useRef(false);

  const addProductToCart = useCallback((product) => {
    const key = cartItemKey(product);
    const qtyToAdd = product.quantity || 1;
    // Variant picker sends an explicit quantity. Ignore a second identical
    // add within 500ms (double-click / double-fire → 1→2 or 3→6).
    if (product.quantity != null && product.quantity !== undefined) {
      const stamp = `${key}:${qtyToAdd}`;
      const now = Date.now();
      if (
        lastPickerAddRef.current.stamp === stamp &&
        now - lastPickerAddRef.current.at < 500
      ) {
        return;
      }
      lastPickerAddRef.current = { stamp, at: now };
    }
    setCart((prev) => {
      const existing = prev.find((item) => cartItemKey(item) === key);
      if (existing) {
        const cap = stockCapForItem(existing);
        const requested = existing.quantity + qtyToAdd;
        const next = cap !== null ? Math.min(requested, cap) : requested;
        if (cap !== null && requested > cap) {
          toast.warning(
            `Only ${cap} ${existing.name} in stock — capped at the available quantity.`
          );
        }
        if (next === existing.quantity) return prev;
        return prev.map((item) =>
          cartItemKey(item) === key ? { ...item, quantity: next } : item
        );
      }
      const stock =
        product.stock_quantity !== undefined
          ? product.stock_quantity
          : product.variant?.stock_quantity ?? null;
      const wholesale = parseFloat(
        product.wholesale_price
          ?? product.catalog_price
          ?? product.selling_price
          ?? product.price
          ?? 0
      );
      const retailRaw = parseFloat(
        product.retail_price ?? product.mrp ?? product.effective_mrp ?? 0
      );
      const retail = retailRaw > 0 ? retailRaw : wholesale;
      const newItem = {
        ...product,
        quantity: qtyToAdd,
        // Default charged = Retail (MRP); floor = wholesale selling price.
        price: retail,
        catalog_price: wholesale,
        selling_price: wholesale,
        wholesale_price: wholesale,
        retail_price: retail,
        mrp: retail,
        sku: product.sku || product.variant?.sku || '',
        stock_quantity: stock,
      };
      const cap = stockCapForItem(newItem);
      if (cap !== null && qtyToAdd > cap) {
        toast.warning(
          `Only ${cap} ${product.name} in stock — capped at the available quantity.`
        );
        newItem.quantity = Math.max(0, cap);
        if (newItem.quantity === 0) {
          toast.error(`${product.name} is out of stock.`);
          return prev;
        }
      }
      return [...prev, newItem];
    });
    // Drop search hits so the cart line (qty steppers) is what the cashier sees next.
    setSearchQuery('');
  }, []);

  const tryAddToCart = useCallback(
    (product) => {
      if (blockedCheckpointProductIds.has(Number(product.id))) {
        toast.warning(
          `Stock checkpoint open — count stock at hand before selling ${product.name}.`
        );
        return;
      }
      if (validateStock && isProductOutOfStock(product)) {
        toast.warning(`${product.name} is out of stock`);
        return;
      }
      const wholesale = parseFloat(
        product.wholesale_price ?? product.selling_price ?? product.price ?? 0
      );
      if (!wholesale || wholesale <= 0) {
        toast.warning(`${product.name} has no wholesale (selling) price yet. Ask a manager to set pricing.`);
        return;
      }
      if (shouldOpenVariantPicker(product)) {
        setVariantPickerProduct(product);
        return;
      }
      addProductToCart(normalizeProductForSale(product));
    },
    [addProductToCart, blockedCheckpointProductIds, validateStock]
  );

  /**
   * Resolve a barcode/SKU (camera or HID gun) and add to cart on exact match.
   *
   * @param {string} rawCode
   * @returns {Promise<boolean>} True when a line was added / variant picker opened.
   */
  const addByScanCode = useCallback(
    async (rawCode) => {
      const code = extractProductScanCode(rawCode);
      if (!code) return false;
      if (isDuplicateScan(lastScanRef.current, code)) {
        return false;
      }
      lastScanRef.current = { code, at: Date.now() };
      try {
        const res = await productsAPI.search(code, 8);
        const rows = Array.isArray(res.data) ? res.data : res.data?.results || [];
        const { product, reason } = pickExactScanProduct(rows, code);
        if (!product) {
          if (reason === 'ambiguous') {
            toast.warning('Several products share that code — pick from the list.');
            setSearchQuery(code);
          } else {
            toast.error(`No product for “${code}”. Check the barcode or add it in Products.`);
          }
          return false;
        }
        tryAddToCart(product);
        toast.success(`${product.name} added`);
        return true;
      } catch (err) {
        toast.error(err?.response?.data?.detail || 'Could not look up that barcode.');
        return false;
      }
    },
    [tryAddToCart]
  );

  const setItemQuantity = useCallback((item, newQty) => {
    const requested = Math.max(0, parseInt(newQty, 10) || 0);
    if (requested === 0) {
      setCart((prev) => prev.filter((i) => cartItemKey(i) !== cartItemKey(item)));
      return;
    }
    setCart((prev) =>
      prev.map((i) => {
        if (cartItemKey(i) !== cartItemKey(item)) return i;
        const cap = stockCapForItem(i);
        const next = cap !== null ? Math.min(requested, cap) : requested;
        if (cap !== null && requested > cap) {
          toast.warning(`Only ${cap} in stock for ${i.name}.`);
        }
        return { ...i, quantity: next };
      })
    );
  }, []);

  const setItemPrice = useCallback((item, rawPrice, { mayEditPricing = false } = {}) => {
    const catalog =
      item.catalog_price ?? item.selling_price ?? item.price;
    const error = saleUnitPriceOverrideError({
      catalogPrice: catalog,
      requestedPrice: rawPrice,
      mayEditPricing,
    });
    if (error) {
      toast.warning(error);
      return false;
    }
    const nextPrice = normalizeMoney(rawPrice);
    setCart((prev) =>
      prev.map((i) =>
        cartItemKey(i) === cartItemKey(item)
          ? {
              ...i,
              price: nextPrice,
              // Keep catalog floor stable; only the charged unit price changes.
              catalog_price: i.catalog_price ?? catalog,
              selling_price: i.catalog_price ?? i.selling_price ?? catalog,
            }
          : i
      )
    );
    return true;
  }, []);

  const adjustItemQuantity = useCallback((item, delta) => {
    setCart((prev) => {
      const next = prev
        .map((i) => {
          if (cartItemKey(i) !== cartItemKey(item)) return i;
          const cap = stockCapForItem(i);
          const requested = i.quantity + delta;
          if (delta > 0 && cap !== null && requested > cap) {
            toast.warning(`Only ${cap} in stock for ${i.name}.`);
            return { ...i, quantity: cap };
          }
          return { ...i, quantity: Math.max(0, requested) };
        })
        .filter((i) => i.quantity > 0);
      return next;
    });
  }, []);

  const removeFromCart = useCallback((item) => {
    setCart((prev) => prev.filter((i) => cartItemKey(i) !== cartItemKey(item)));
  }, []);

  const clearCart = useCallback(async () => {
    if (holdingId && !returnedSaleNotice) {
      try {
        await salesAPI.cancelHolding(holdingId);
      } catch {
        /* draft may already be gone */
      }
    }
    if (cartDraftKey) clearRetailCartDraft(cartDraftKey);
    setCart([]);
    setReturnedSaleNotice(null);
    setCorrectionSnapshot(null);
    setHoldingId(null);
  }, [cartDraftKey, holdingId, returnedSaleNotice]);

  // ------------------------------------------------------------------
  // Totals
  // ------------------------------------------------------------------

  const subtotal = useMemo(
    () => cart.reduce((sum, item) => sum + item.price * item.quantity, 0),
    [cart]
  );

  const discountAmount = useMemo(() => {
    if (!salesShowDiscount(salesModuleSettings)) return 0;
    if (discountType === 'percentage') return (subtotal * discount) / 100;
    return Math.min(discount, subtotal);
  }, [subtotal, discount, discountType, salesModuleSettings]);

  const taxAmount = useMemo(() => {
    if (!salesShowTax(salesModuleSettings)) return 0;
    return (subtotal - discountAmount) * (taxPct / 100);
  }, [subtotal, discountAmount, taxPct, salesModuleSettings]);

  const total = useMemo(() => {
    const delivery = salesShowDelivery(salesModuleSettings) && deliveryEnabled ? deliveryCost : 0;
    return subtotal - discountAmount + taxAmount + delivery;
  }, [subtotal, discountAmount, taxAmount, deliveryEnabled, deliveryCost, salesModuleSettings]);

  const change = useMemo(() => {
    if (!['cash', 'mpesa'].includes(paymentMethod)) return 0;
    if (!receivedAmount) return 0;
    return Math.max(0, parseFloat(receivedAmount) - total);
  }, [paymentMethod, receivedAmount, total]);

  const cartItemCount = useMemo(
    () => cart.reduce((sum, item) => sum + item.quantity, 0),
    [cart]
  );

  /**
   * Any cart line whose qty exceeds its stock cap. With clamping in
   * setItemQuantity/adjustItemQuantity this should normally be empty, but
   * we still compute it as a defence-in-depth signal — e.g. if stock was
   * decremented in another tab while items were sitting in the cart, the
   * latest products payload (used by ProductGrid) will refresh and any
   * subsequent re-add will reveal the new cap.
   */
  const hasOversell = useMemo(
    () =>
      validateStock &&
      cart.some((item) => {
        const cap = stockCapForItem(item);
        return cap !== null && item.quantity > cap;
      }),
    [cart, validateStock, stockCapForItem]
  );

  // ------------------------------------------------------------------
  // Submit
  // ------------------------------------------------------------------

  const resetAfterSale = useCallback(() => {
    if (cartDraftKey) clearRetailCartDraft(cartDraftKey);
    setCart([]);
    setHoldingId(null);
    setReturnedSaleNotice(null);
    setCorrectionSnapshot(null);
    setReceivedAmount('');
    setPaymentOnAccount(false);
    setPaymentOnAccountCustomerPrompt(false);
    setPaymentReference('');
    setMpesaDestination('');
    setPaymentReceiptFile(null);
    setDiscount(0);
    setTaxPct(0);
    setDeliveryEnabled(false);
    setDeliveryMethod('pickup');
    setDeliveryCost(0);
    setShippingAddress('');
    setPendingSaleData(null);
    setShowPartialPaymentConfirm(false);
    setShowExcessPaymentConfirm(false);
    setShowSaleCommitConfirm(false);
    setOrderNumber(`#ORD${Date.now().toString().slice(-6)}`);
  }, [cartDraftKey]);

  const buildSalePayload = useCallback(
    ({
      confirmedReceived,
      allowPartial,
      excessChoice,
      paymentReference: refOverride,
      mpesaDestination: destOverride,
      paymentReceiptFile: receiptOverride,
    } = {}) => {
      const received =
        confirmedReceived !== undefined
          ? confirmedReceived
          : parseFloat(receivedAmount) || 0;

      const isTendered = paymentMethod === 'cash' || paymentMethod === 'mpesa';

      const formatAmountPaid = (amount) => {
        let v = Math.round(amount * 100) / 100;
        const max = 99999999.99;
        if (v > max) v = max;
        return parseFloat(v.toFixed(2));
      };

      const reference = String(refOverride ?? paymentReference ?? '').trim();
      const amountPaid = isTendered
        ? formatAmountPaid(received)
        : formatAmountPaid(total);
      const payLater = !!allowPartial && amountPaid <= 0;
      const method = payLater ? 'on_account' : paymentMethod;
      const dest =
        method === 'mpesa' && amountPaid > 0
          ? String(destOverride ?? mpesaDestination ?? '').trim().toLowerCase()
          : '';

      return {
        items: cart.map((item) => ({
          product_id: item.id,
          variant_id: item.variant_id || null,
          quantity: item.quantity,
          unit_price: parseFloat(item.price),
        })),
        tax_amount: parseFloat(taxAmount.toFixed(2)),
        discount_amount: parseFloat(discountAmount.toFixed(2)),
        delivery_method: deliveryEnabled ? deliveryMethod : 'pickup',
        delivery_cost: parseFloat((deliveryEnabled ? deliveryCost : 0).toFixed(2)),
        shipping_address: deliveryEnabled && shippingAddress ? shippingAddress : null,
        payment_method: method,
        payment_reference:
          method === 'mpesa' && amountPaid > 0 && paymentReferenceRequired('mpesa')
            ? reference
            : '',
        mpesa_destination: dest,
        amount_paid: amountPaid,
        customer_id:
          selectedCustomer?.id && selectedCustomer.id !== 'walk-in'
            ? selectedCustomer.id
            : null,
        sale_type: 'pos',
        client_channel: 'web',
        allow_partial_payment: !!allowPartial,
        excess_payment_choice: excessChoice || 'change',
        payment_receipt_file:
          method === 'mpesa' && amountPaid > 0
            ? (receiptOverride ?? paymentReceiptFile)
            : null,
      };
    },
    [
      cart,
      taxAmount,
      discountAmount,
      deliveryEnabled,
      deliveryMethod,
      deliveryCost,
      shippingAddress,
      paymentMethod,
      paymentReference,
      mpesaDestination,
      paymentReceiptFile,
      receivedAmount,
      selectedCustomer,
      total,
    ]
  );

  const submitSale = useCallback(
    async ({ allowPartial = false, excessChoice = 'change' } = {}) => {
      if (submitting || saleSubmitLockRef.current) return;
      const wasCorrection = Boolean(returnedSaleNotice);
      saleSubmitLockRef.current = true;
      setSubmitting(true);
      try {
        const payload = buildSalePayload({
          confirmedReceived: pendingSaleData?.received,
          allowPartial,
          excessChoice,
          paymentReference: pendingSaleData?.paymentReference,
          mpesaDestination: pendingSaleData?.mpesaDestination,
          paymentReceiptFile: pendingSaleData?.paymentReceiptFile,
        });
        const toCheckoutBody = (base) => {
          if (!payload.payment_receipt_file) return base;
          const body = new FormData();
          Object.entries(base).forEach(([key, value]) => {
            if (value === undefined || value === null) return;
            body.append(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
          });
          body.append('payment_receipt_image', payload.payment_receipt_file);
          return body;
        };
        let res;
        const submitKey = newIdempotencyKey();
        if (holdingId) {
          let customerId = customerIdForSale(selectedCustomer);
          if (
            (customerId == null || customerId === '')
            && returnedSaleNotice
            && correctionSnapshot?.customerId != null
            && correctionSnapshot.customerId !== ''
          ) {
            customerId = correctionSnapshot.customerId;
          }
          const holdingPayload = {
            holding_id: holdingId,
            items: buildHoldingItemsFromCart(cart),
            customer_id: customerId,
            tax_amount: parseFloat(taxAmount.toFixed(2)),
            discount_amount: parseFloat(discountAmount.toFixed(2)),
            client_channel: 'web',
          };
          if (returnedSaleNotice) {
            holdingPayload.payment_method = payload.payment_method;
            holdingPayload.payment_reference = payload.payment_reference || '';
            holdingPayload.amount_paid = payload.amount_paid;
          }
          await salesAPI.saveHolding(holdingPayload, { idempotencyKey: `${submitKey}-hold` });
          res = await salesAPI.checkout(
            holdingId,
            toCheckoutBody({
              payment_method: payload.payment_method,
              payment_reference: payload.payment_reference,
              mpesa_destination: payload.mpesa_destination || '',
              amount_paid: payload.amount_paid,
              allow_partial_payment: payload.allow_partial_payment,
              excess_payment_choice: payload.excess_payment_choice,
              client_channel: 'web',
              confirm_unchanged: Boolean(pendingSaleData?.unchangedCorrection),
            }),
            { idempotencyKey: `${submitKey}-checkout` },
          );
        } else {
          const { payment_receipt_file: receiptFile, ...jsonPayload } = payload;
          if (receiptFile) {
            const body = new FormData();
            body.append('items', JSON.stringify(jsonPayload.items));
            Object.entries(jsonPayload).forEach(([key, value]) => {
              if (key === 'items' || value === undefined || value === null) return;
              if (typeof value === 'object') {
                body.append(key, JSON.stringify(value));
              } else {
                body.append(key, String(value));
              }
            });
            body.append('payment_receipt_image', receiptFile);
            res = await salesAPI.create(body, { idempotencyKey: submitKey });
          } else {
            res = await salesAPI.create(jsonPayload, { idempotencyKey: submitKey });
          }
        }
        const backendTotal = parseFloat(res.data.total) || 0;
        const received =
          pendingSaleData?.received !== undefined
            ? pendingSaleData.received
            : parseFloat(receivedAmount) || 0;
        const calcChange =
          payload.payment_method === 'cash' || payload.payment_method === 'mpesa'
            ? excessChoice === 'wallet'
              ? 0
              : Math.max(0, received - backendTotal)
            : 0;

        const sale = { ...res.data, change: calcChange };
        setLastSale(sale);
        setShowReceipt(true);
        resetAfterSale();

        if (allowPartial && pendingSaleData?.balance > 0) {
          if (pendingSaleData.received === 0) {
            toast.success(
              saleCheckoutSuccessToast(sale, {
                completedMessage: 'Sale completed. Full amount recorded as debt.',
              })
            );
          } else {
            toast.success(
              saleCheckoutSuccessToast(sale, {
                completedMessage: 'Sale completed. Balance recorded as debt.',
              })
            );
          }
        } else if (excessChoice === 'wallet' && pendingSaleData?.excess > 0) {
          toast.success(
            saleCheckoutSuccessToast(sale, {
              completedMessage: "Sale completed. Excess credited to customer's wallet.",
            })
          );
        } else {
          toast.success(saleCheckoutSuccessToast(sale));
        }
        if (wasCorrection) {
          dispatchSaleCorrectionSubmitted({ saleId: sale.id });
        }
      } catch (err) {
        toast.error(
          'Sale failed: ' + (err.response?.data?.error || err.message || 'unknown error')
        );
      } finally {
        saleSubmitLockRef.current = false;
        setSubmitting(false);
      }
    },
    [
      submitting,
      buildSalePayload,
      pendingSaleData,
      receivedAmount,
      resetAfterSale,
      holdingId,
      cart,
      selectedCustomer,
      taxAmount,
      discountAmount,
      returnedSaleNotice,
      correctionSnapshot,
    ]
  );

  /**
   * Click handler for the Pay button. Routes through the partial-payment /
   * excess-payment confirmations when needed, otherwise submits directly.
   *
   * Pre-flight validation is intentionally permissive — the backend's
   * `validate_sale_items` is authoritative. Frontend just blocks the most
   * common cashier mistakes.
   */
  const requestPayment = useCallback((overrides = {}) => {
    if (submitting) return;
    if (cart.length === 0) {
      toast.warning('Cart is empty');
      return;
    }
    if (requireCustomer && (!selectedCustomer || selectedCustomer.id === 'walk-in')) {
      toast.warning('Select a registered customer before completing this sale.');
      return;
    }
    if (hasOversell) {
      toast.error(
        'One or more items exceed available stock. Adjust quantities before completing the sale.'
      );
      return;
    }

    const paymentRef = String(overrides.paymentReference ?? paymentReference ?? '').trim();
    if (overrides.paymentReference != null) {
      setPaymentReference(paymentRef);
    }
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
      const receivedCheck = evaluatePosAmountReceived(receivedAmount, {
        allowPartialPayment,
        hasRegisteredCustomer: isRegisteredPosCustomer(selectedCustomer),
        paymentOnAccount,
      });
      if (mpesaCollectingNow(paymentMethod, receivedCheck)) {
        if (!dest) {
          toast.warning('Choose till or bank before entering the M-Pesa code.');
          return;
        }
        if (!receipt) {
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

    const isTendered = paymentMethod === 'cash' || paymentMethod === 'mpesa';
    const receivedCheck = evaluatePosAmountReceived(receivedAmount, {
      allowPartialPayment,
      hasRegisteredCustomer: isRegisteredPosCustomer(selectedCustomer),
      paymentOnAccount,
    });

    if (isTendered) {
      if (!receivedCheck.ok) {
        toast.warning(receivedCheck.message);
        return;
      }
      const received = receivedCheck.received;

      if (receivedCheck.creditSale || received < total) {
        if (!allowPartialPayment) {
          toast.warning('Debt / partial payment is disabled in store settings.');
          return;
        }
        if (!paymentOnAccount) {
          toast.warning(
            'Enable "Allow debt / partial payment" to record unpaid balance as debt.'
          );
          return;
        }
        if (!isRegisteredPosCustomer(selectedCustomer)) {
          toast.warning(
            'Pick a registered customer before recording balance as debt.'
          );
          return;
        }
        setPendingSaleData({
          total,
          received,
          balance: total - received,
          paymentReference: paymentRef,
          mpesaDestination: dest,
          paymentReceiptFile: receipt,
        });
        setShowPartialPaymentConfirm(true);
        return;
      }

      if (received > total && selectedCustomer && selectedCustomer.id !== 'walk-in') {
        if (allowExcessToWallet) {
          setPendingSaleData({
            total,
            received,
            excess: received - total,
            paymentReference: paymentRef,
            mpesaDestination: dest,
            paymentReceiptFile: receipt,
          });
          setShowExcessPaymentConfirm(true);
          return;
        }
      }

      const customerName =
        selectedCustomer && selectedCustomer.id !== 'walk-in'
          ? selectedCustomer.name
          : null;
      const itemCount = cart.reduce((n, i) => n + (Number(i.quantity) || 0), 0);
      setPendingSaleData({
        ...buildSaleCommitSummary({
          total,
          received,
          paymentMethod: received <= 0 && paymentOnAccount ? 'on_account' : paymentMethod,
          itemCount,
          customerName,
          paymentReference: paymentRef,
          mpesaDestination: dest,
          queuedForApproval: sendForApproval,
          unchangedCorrection: Boolean(
            returnedSaleNotice
            && correctionLooksUnchanged(correctionSnapshot, {
              total,
              paid: received,
              itemCount,
              paymentMethod,
            }),
          ),
        }),
        mpesaDestination: dest,
        paymentReceiptFile: receipt,
      });
      setShowSaleCommitConfirm(true);
      return;
    }

    const customerName =
      selectedCustomer && selectedCustomer.id !== 'walk-in'
        ? selectedCustomer.name
        : null;
    const itemCount = cart.reduce((n, i) => n + (Number(i.quantity) || 0), 0);
    const received =
      paymentMethod === 'wallet' ? total : parseFloat(receivedAmount) || 0;
    setPendingSaleData(
      buildSaleCommitSummary({
        total,
        received,
        paymentMethod,
        itemCount,
        customerName,
        paymentReference: paymentRef,
        queuedForApproval: sendForApproval,
        unchangedCorrection: Boolean(
          returnedSaleNotice
          && correctionLooksUnchanged(correctionSnapshot, {
            total,
            paid: received,
            itemCount,
            paymentMethod,
          }),
        ),
      })
    );
    setShowSaleCommitConfirm(true);
  }, [
    submitting,
    cart,
    requireCustomer,
    hasOversell,
    paymentMethod,
    paymentReference,
    mpesaDestination,
    paymentReceiptFile,
    receivedAmount,
    total,
    selectedCustomer,
    returnedSaleNotice,
    correctionSnapshot,
    allowPartialPayment,
    paymentOnAccount,
    allowExcessToWallet,
    sendForApproval,
    buildSalePayload,
  ]);

  return {
    // data
    products,
    categories,
    customers,
    user,
    loading,
    orderNumber,

    // filters
    searchQuery, setSearchQuery,
    selectedCategory, setSelectedCategory,
    selectedSubcategory, setSelectedSubcategory,

    // cart
    cart,
    cartItemCount,
    hasOversell,
    tryAddToCart,
    addByScanCode,
    addProductToCart,
    setItemQuantity,
    setItemPrice,
    adjustItemQuantity,
    removeFromCart,
    clearCart,

    // customer
    selectedCustomer, setSelectedCustomer,
    setCustomers,
    addCustomerAndSelect,
    requireCustomer,
    allowPartialPayment,
    allowExcessToWallet,
    validateStock,
    salesModuleSettings,

    // totals & knobs
    taxPct, setTaxPct,
    discount, setDiscount,
    discountType, setDiscountType,
    deliveryEnabled, setDeliveryEnabled,
    deliveryMethod, setDeliveryMethod,
    deliveryCost, setDeliveryCost,
    shippingAddress, setShippingAddress,
    subtotal,
    discountAmount,
    taxAmount,
    total,
    change,

    // checkout
    paymentMethod, setPaymentMethod,
    receivedAmount, setReceivedAmount,
    paymentOnAccount,
    attemptSetPaymentOnAccount,
    payFullAmountLater,
    paymentOnAccountCustomerPrompt,
    setPaymentOnAccountCustomerPrompt,
    paymentReference, setPaymentReference,
    mpesaDestination, setMpesaDestination,
    paymentReceiptFile, setPaymentReceiptFile,
    submitting,
    requestPayment,
    submitSale,

    // confirmation flow
    pendingSaleData,
    showPartialPaymentConfirm, setShowPartialPaymentConfirm,
    showExcessPaymentConfirm, setShowExcessPaymentConfirm,
    showSaleCommitConfirm, setShowSaleCommitConfirm,

    // receipt
    lastSale,
    showReceipt, setShowReceipt,

    // variant picker
    variantPickerProduct, setVariantPickerProduct,

    cartRecovery,
    recoveryBusy,
    continueCartRecovery,
    startNewSaleFromRecovery,
    returnedSaleNotice,
    correctionSnapshot,

    // reloads
    reloadProducts: loadProducts,
    reloadCustomers: loadCustomers,
    blockedCheckpointProductIds,
    reloadBlockedCheckpointProducts: loadBlockedCheckpointProducts,
  };
}
