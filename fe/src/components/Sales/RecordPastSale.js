import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AlertTriangle, Clock, Download, Plus, Search, Trash2, Upload, X } from 'lucide-react';
import { customersAPI, pendingChangesAPI, productsAPI, salesAPI, usersAPI, variantsAPI } from '../../services/api';
import { formatCurrency } from '../../utils/formatters';
import { toast } from '../../utils/toast';
import { handleSaleBackfillResponse } from '../../utils/saleBackfill';
import { pendingApprovalToastMessage } from '../../utils/makerChecker';
import { makerCheckerReasonCopy } from '../../utils/makerChecker';
import { useStoreSettings } from '../../hooks/useStoreSettings';
import { salesShowDiscount } from '../../utils/salesDisplay';
import { isMakerCheckerEnabled, getCurrentUserId } from '../../utils/makerChecker';
import { isManagerOrAdminFromStorage, userMayEditFinancialFieldsFromStorage } from '../../utils/roleAccess';
import {
  lineCatalogFloor,
  saleUnitPriceOverrideError,
} from '../../utils/saleUnitPrice';
import ChangeReasonField from '../Approvals/ChangeReasonField';
import CommitConfirm from '../Shared/CommitConfirm';
import SearchableSelect from '../Shared/SearchableSelect';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Switch } from '../ui/switch';
import { PageHeader, PageShell } from '../page';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs';
import VariantSelector from '../POS/VariantSelector';
import { shouldOpenVariantPicker, getVariantRowLabel } from '../../utils/variantSelector';
import {
  defaultOccurredAtLocal,
  minOccurredAtLocal,
  toIsoDatetime,
  linesFromBackfillPayload,
  parseRejectedBackfillChange,
  buildBackfillSubmitPayload,
  backfillPendingNavigatePath,
  backfillPendingToastMessage,
  servedByIdForPrefill,
  resolveBackfillMaxDays,
  backfillWindowDescription,
} from '../../utils/recordPastSaleBackfill';

function selectValue(setter) {
  return (e) => setter(e.target.value);
}

function downloadBlob(blob, filename) {
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.URL.revokeObjectURL(url);
}

function SinglePastSaleForm({
  maxDays,
  mcOn,
  mcBackfill,
  backfillCopy,
  canPickServedBy,
  resubmitId,
  rejectedSubmissions,
  onEditResubmit,
}) {
  const navigate = useNavigate();
  const { settings } = useStoreSettings();
  const showDiscount = salesShowDiscount(settings);
  const currentUserId = getCurrentUserId();
  const [resubmitPendingId, setResubmitPendingId] = useState(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [loadingResubmit, setLoadingResubmit] = useState(false);
  const [occurredAt, setOccurredAt] = useState(defaultOccurredAtLocal);
  const [backfillReason, setBackfillReason] = useState('');
  const [saleType, setSaleType] = useState('pos');
  const [servedById, setServedById] = useState(
    currentUserId != null ? String(currentUserId) : ''
  );
  const [customerId, setCustomerId] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('cash');
  const [paymentReference, setPaymentReference] = useState('');
  const [amountPaid, setAmountPaid] = useState('');
  const [allowPartial, setAllowPartial] = useState(false);
  const [notifyCustomer, setNotifyCustomer] = useState(false);
  const [lines, setLines] = useState([]);
  const [selectedProduct, setSelectedProduct] = useState(null);
  const [productSearch, setProductSearch] = useState('');
  const [productResults, setProductResults] = useState([]);
  const [searchingProducts, setSearchingProducts] = useState(false);
  const [customerOptions, setCustomerOptions] = useState([]);
  const [staffOptions, setStaffOptions] = useState([]);
  const [pickQty, setPickQty] = useState('1');
  const [discountAmount, setDiscountAmount] = useState('');
  const [variantPickerProduct, setVariantPickerProduct] = useState(null);
  const [pendingQty, setPendingQty] = useState(1);
  const [lineQtyDrafts, setLineQtyDrafts] = useState({});
  const [receiptPhoto, setReceiptPhoto] = useState(null);
  const [stockWarnings, setStockWarnings] = useState([]);
  const [ackStockWarnings, setAckStockWarnings] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [showCommitConfirm, setShowCommitConfirm] = useState(false);

  useEffect(() => {
    if (!canPickServedBy) return;
    usersAPI.list({ page_size: 100 }).then((res) => {
      const rows = res.data?.results || res.data || [];
      setStaffOptions(
        rows.map((u) => ({
          value: String(u.id),
          label: [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username,
        }))
      );
    });
  }, [canPickServedBy]);

  const [customerSearchTerm, setCustomerSearchTerm] = useState('');

  const loadCustomerOptions = useCallback(async (term = '') => {
    try {
      const res = await customersAPI.list({
        page_size: 50,
        is_active: true,
        ...(term.trim() ? { search: term.trim() } : {}),
      });
      const rows = res.data?.results || res.data || [];
      setCustomerOptions(
        rows.map((c) => ({
          value: String(c.id),
          label: [c.name, c.phone, c.customer_code].filter(Boolean).join(' · ') || `#${c.id}`,
        }))
      );
    } catch {
      setCustomerOptions([]);
    }
  }, []);

  useEffect(() => {
    loadCustomerOptions('');
  }, [loadCustomerOptions]);

  useEffect(() => {
    const handle = setTimeout(() => {
      loadCustomerOptions(customerSearchTerm);
    }, 280);
    return () => clearTimeout(handle);
  }, [customerSearchTerm, loadCustomerOptions]);

  useEffect(() => {
    if (!resubmitId) {
      setResubmitPendingId(null);
      setRejectionReason('');
      return;
    }
    let cancelled = false;
    setLoadingResubmit(true);
    pendingChangesAPI
      .get(resubmitId)
      .then(async (res) => {
        if (cancelled) return;
        const parsed = parseRejectedBackfillChange(res.data, {
          canPickServedBy,
          currentUserId,
        });
        if (!parsed.ok) {
          toast.error(parsed.error);
          return;
        }
        const { prefill } = parsed;
        setResubmitPendingId(parsed.resubmitPendingId);
        setRejectionReason(parsed.rejectionReason);
        setOccurredAt(prefill.occurredAtLocal);
        setBackfillReason(prefill.backfillReason);
        setSaleType(prefill.saleType);
        setCustomerId(prefill.customerId);
        setPaymentMethod(prefill.paymentMethod);
        setPaymentReference(prefill.paymentReference);
        setAmountPaid(prefill.amountPaid);
        setAllowPartial(prefill.allowPartial);
        setNotifyCustomer(Boolean(prefill.notifyCustomer));
        setDiscountAmount(prefill.discountAmount);
        setServedById(
          servedByIdForPrefill({
            canPickServedBy,
            payloadServedById: res.data.apply_payload?.served_by_id,
            currentUserId,
          }) || prefill.servedById
        );
        const nextLines = await linesFromBackfillPayload(prefill.items, {
          getProduct: (id) => productsAPI.get(id).then((r) => r.data),
          getVariants: (id) =>
            variantsAPI.getByProduct(id).then((r) => r.data?.results || r.data || []),
          getVariantRowLabel,
        });
        if (!cancelled) setLines(nextLines);
      })
      .catch(() => {
        if (!cancelled) toast.error('Could not load rejected submission');
      })
      .finally(() => {
        if (!cancelled) setLoadingResubmit(false);
      });
    return () => {
      cancelled = true;
    };
  }, [resubmitId, canPickServedBy, currentUserId]);

  useEffect(() => {
    const term = productSearch.trim();
    if (!term || selectedProduct) {
      setProductResults([]);
      return undefined;
    }
    const timer = setTimeout(async () => {
      setSearchingProducts(true);
      try {
        const res = await productsAPI.list({
          search: term,
          is_active: 'true',
          page_size: 20,
        });
        const rows = res.data?.results || res.data || [];
        setProductResults(Array.isArray(rows) ? rows : []);
      } catch {
        setProductResults([]);
        toast.error('Could not search products');
      } finally {
        setSearchingProducts(false);
      }
    }, 280);
    return () => clearTimeout(timer);
  }, [productSearch, selectedProduct]);

  useEffect(() => {
    setAckStockWarnings(false);
    if (!lines.length || !occurredAt) {
      setStockWarnings([]);
      return;
    }
    const timer = setTimeout(() => {
      salesAPI
        .backfillPreflight({
          occurred_at: toIsoDatetime(occurredAt),
          items: lines.map((row) => ({
            product_id: row.product_id,
            variant_id: row.variant_id ?? undefined,
            quantity: row.quantity,
            unit_price: row.unit_price,
          })),
        })
        .then((res) => setStockWarnings(res.data?.warnings || []))
        .catch(() => setStockWarnings([]));
    }, 400);
    return () => clearTimeout(timer);
  }, [occurredAt, lines]);

  const subtotal = useMemo(
    () =>
      lines.reduce((sum, row) => {
        const draft = lineQtyDrafts[row.key];
        let qty = row.quantity;
        if (draft !== undefined && draft !== '') {
          const parsed = parseInt(draft, 10);
          if (!Number.isNaN(parsed)) qty = Math.max(1, parsed);
        }
        return sum + qty * row.unit_price;
      }, 0),
    [lineQtyDrafts, lines]
  );

  const discountValue = useMemo(() => {
    if (!showDiscount) return 0;
    return Math.max(0, parseFloat(discountAmount) || 0);
  }, [discountAmount, showDiscount]);

  const total = useMemo(
    () => Math.max(0, subtotal - discountValue),
    [subtotal, discountValue]
  );

  const addLineFromProduct = useCallback((product, variant, qty) => {
    const quantity = Math.max(1, parseInt(qty, 10) || 1);
    const wholesale = variant
      ? parseFloat(variant.effective_price || variant.price || product.price || product.selling_price || 0)
      : parseFloat(product.price ?? product.selling_price ?? 0);
    const retailRaw = parseFloat(
      variant?.effective_mrp ?? variant?.mrp ?? product.mrp ?? 0
    );
    const retail = retailRaw > 0 ? retailRaw : wholesale;
    const variantLabel = variant ? getVariantRowLabel(variant) : '';
    const productName = variantLabel
      ? `${product.name} — ${variantLabel}`
      : `${product.name}${product.sku ? ` (${product.sku})` : ''}`;

    setLines((prev) => [
      ...prev,
      {
        key: `${product.id}-${variant?.id || 'base'}-${Date.now()}`,
        product_id: product.id,
        variant_id: variant?.id ?? null,
        product_name: productName,
        quantity,
        unit_price: retail,
        catalog_price: wholesale,
        wholesale_price: wholesale,
        retail_price: retail,
        mrp: retail,
      },
    ]);
    setSelectedProduct(null);
    setProductSearch('');
    setProductResults([]);
    setPickQty('1');
  }, []);

  const pickProduct = useCallback((product) => {
    setSelectedProduct(product);
    setProductSearch('');
    setProductResults([]);
  }, []);

  const addLine = useCallback(() => {
    if (!selectedProduct) {
      toast.error('Pick a product to add.');
      return;
    }
    const qty = Math.max(1, parseInt(pickQty, 10) || 1);
    if (shouldOpenVariantPicker(selectedProduct)) {
      setPendingQty(qty);
      setVariantPickerProduct(selectedProduct);
      return;
    }
    addLineFromProduct(selectedProduct, null, qty);
  }, [addLineFromProduct, pickQty, selectedProduct]);

  const handleVariantSelect = useCallback(
    (payload) => {
      if (!variantPickerProduct) return;
      const qty = payload?.quantity ?? pendingQty;
      addLineFromProduct(variantPickerProduct, payload?.variant ?? null, qty);
      setVariantPickerProduct(null);
      setPendingQty(1);
    },
    [addLineFromProduct, pendingQty, variantPickerProduct]
  );

  const handleLineQtyInput = useCallback((key, raw) => {
    setLineQtyDrafts((prev) => ({ ...prev, [key]: raw }));
  }, []);

  const commitLineQty = useCallback((key) => {
    setLineQtyDrafts((prev) => {
      const raw = prev[key];
      if (raw === undefined) return prev;
      const quantity = Math.max(1, parseInt(raw, 10) || 1);
      setLines((current) =>
        current.map((row) => (row.key === key ? { ...row, quantity } : row))
      );
      const { [key]: _removed, ...rest } = prev;
      return rest;
    });
  }, []);

  const updateLinePrice = useCallback((key, rawPrice) => {
    setLines((prev) => {
      const target = prev.find((row) => row.key === key);
      if (!target) return prev;
      const catalog = lineCatalogFloor(target) || target.catalog_price || target.unit_price;
      const mayEditPricing = userMayEditFinancialFieldsFromStorage();
      const error = saleUnitPriceOverrideError({
        catalogPrice: catalog,
        requestedPrice: rawPrice,
        mayEditPricing,
      });
      if (error) {
        toast.warning(error);
        return prev;
      }
      const nextPrice = Math.max(0, parseFloat(rawPrice) || 0);
      return prev.map((row) =>
        row.key === key
          ? {
              ...row,
              unit_price: nextPrice,
              catalog_price: row.catalog_price ?? catalog,
              wholesale_price: row.wholesale_price ?? catalog,
            }
          : row
      );
    });
  }, []);

  const removeLine = (key) => {
    setLines((prev) => prev.filter((row) => row.key !== key));
    setLineQtyDrafts((prev) => {
      if (!(key in prev)) return prev;
      const { [key]: _removed, ...rest } = prev;
      return rest;
    });
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!lines.length) {
      toast.error('Add at least one item.');
      return;
    }
    if (!backfillReason.trim() || backfillReason.trim().length < 10) {
      toast.error('Enter a reason (min 10 characters).');
      return;
    }
    if (stockWarnings.length > 0 && !ackStockWarnings) {
      toast.warning('Confirm the stock-count warning before recording this sale.');
      return;
    }
    const paid = parseFloat(amountPaid) || 0;
    if (!allowPartial && paid <= 0 && paymentMethod !== 'wallet') {
      toast.error('Enter amount paid or allow partial payment.');
      return;
    }
    if (allowPartial && !customerId) {
      toast.error('Select a customer for partial payment or debt.');
      return;
    }
    setShowCommitConfirm(true);
  };

  const confirmCommit = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const payload = buildBackfillSubmitPayload({
        occurredAt,
        backfillReason,
        saleType,
        canPickServedBy,
        servedById,
        currentUserId,
        customerId,
        paymentMethod,
        paymentReference,
        amountPaid,
        allowPartial,
        ackStockWarnings,
        lines,
        discountAmount: showDiscount ? discountAmount : '0',
        resubmitPendingId,
        notifyCustomer: Boolean(customerId) && notifyCustomer,
      });

      const res = await salesAPI.backfill(payload, receiptPhoto);
      setShowCommitConfirm(false);
      handleSaleBackfillResponse(res, {
        onApplied: (data) => {
          toast.success(`Past sale recorded as ${data.sale_number}`);
          navigate('/sales');
        },
        onPending: () => {
          toast.success(
            backfillPendingToastMessage(resubmitPendingId, pendingApprovalToastMessage())
          );
          navigate(backfillPendingNavigatePath(resubmitPendingId));
        },
      });
    } catch (error) {
      const data = error.response?.data;
      if (data?.stock_warnings?.length) {
        setStockWarnings(data.stock_warnings);
        setShowCommitConfirm(false);
        toast.warning(data.error || 'Review stock warnings and confirm to continue.');
        return;
      }
      const msg =
        data?.error ||
        data?.occurred_at?.[0] ||
        data?.backfill_reason?.[0] ||
        data?.detail ||
        error.message;
      toast.error(typeof msg === 'string' ? msg : 'Could not record sale');
      setShowCommitConfirm(false);
    } finally {
      setSubmitting(false);
    }
  };

  const commitRows = [
    { label: 'When', value: occurredAt || '—' },
    { label: 'Items', value: String(lines.length) },
    { label: 'Total', value: formatCurrency(total), emphasis: true },
    {
      label: 'Paid',
      value: formatCurrency(parseFloat(amountPaid) || 0),
      tone: 'success',
    },
    { label: 'Method', value: paymentMethod },
    allowPartial ? { label: 'Partial', value: 'Yes — balance as debt' } : null,
    {
      label: 'Customer SMS',
      value:
        customerId && notifyCustomer
          ? 'Yes — send receipt SMS'
          : 'No — do not text customer',
    },
  ].filter(Boolean);

  return (
    <>
    <form onSubmit={handleSubmit} className="space-y-6">
      {loadingResubmit ? (
        <p className="text-sm text-muted-foreground">Loading rejected submission…</p>
      ) : null}
      {rejectionReason ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/5 p-4 text-sm">
          <p className="font-medium text-destructive">Sent back for correction</p>
          <p className="mt-1 text-muted-foreground">{rejectionReason}</p>
        </div>
      ) : null}
      {!resubmitId && rejectedSubmissions?.length > 0 ? (
        <div className="space-y-2 rounded-md border border-destructive/30 bg-destructive/5 p-4">
          <p className="font-medium">Past sales sent back for correction</p>
          <ul className="space-y-2">
            {rejectedSubmissions.map((row) => (
              <li
                key={row.id}
                className="flex flex-wrap items-start justify-between gap-2 text-sm"
              >
                <div className="min-w-0">
                  <p>{row.entity_repr || 'Past sale'}</p>
                  {row.rejection_reason ? (
                    <p className="text-muted-foreground">{row.rejection_reason}</p>
                  ) : null}
                </div>
                <Button type="button" size="sm" variant="outline" onClick={() => onEditResubmit(row.id)}>
                  Fix & resubmit
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {mcOn && mcBackfill ? (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">
          {backfillCopy.summary}
        </p>
      ) : null}

      <section className="grid gap-4 rounded-lg border p-4 sm:grid-cols-2">
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="occurred_at">When did the sale happen?</Label>
          <Input
            id="occurred_at"
            type="datetime-local"
            value={occurredAt}
            min={minOccurredAtLocal(maxDays)}
            max={defaultOccurredAtLocal()}
            onChange={(e) => setOccurredAt(e.target.value)}
            required
          />
          <p className="text-xs text-muted-foreground">
            You can record a sale from {backfillWindowDescription(maxDays)}.
          </p>
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <ChangeReasonField
            label={backfillCopy.label}
            placeholder={backfillCopy.placeholder}
            value={backfillReason}
            onChange={setBackfillReason}
            required
          />
        </div>
        <div className="space-y-1.5">
          <Label>Sale type</Label>
          <SearchableSelect
            value={saleType}
            onChange={selectValue(setSaleType)}
            options={[
              { value: 'pos', label: 'POS / walk-in' },
              { value: 'normal', label: 'Normal sale (invoice)' },
            ]}
          />
        </div>
        <div className="space-y-1.5">
          <Label>Served by</Label>
          {canPickServedBy ? (
            <SearchableSelect
              value={servedById}
              onChange={selectValue(setServedById)}
              placeholder="Who made the sale?"
              options={staffOptions}
            />
          ) : (
            <p className="rounded-md border bg-muted/30 px-3 py-2 text-sm text-muted-foreground">
              You — recorded as the person who made this sale
            </p>
          )}
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label>Customer</Label>
          <SearchableSelect
            value={customerId}
            onChange={selectValue(setCustomerId)}
            placeholder="Search name, phone, or code…"
            options={[{ value: '', label: 'None' }, ...customerOptions]}
            onSearchTermChange={setCustomerSearchTerm}
            noResultsHint="Type more of the name or phone — every customer is searchable."
          />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="receipt_photo">Paper receipt photo (optional)</Label>
          <Input
            id="receipt_photo"
            type="file"
            accept="image/*"
            onChange={(e) => setReceiptPhoto(e.target.files?.[0] || null)}
          />
          <p className="text-xs text-muted-foreground">
            Admin only — not printed on customer receipts.
          </p>
        </div>
      </section>

      {stockWarnings.length > 0 ? (
        <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-3 text-sm text-amber-950">
          <p className="flex items-center gap-2 font-medium">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            Stock was adjusted after this sale date
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {stockWarnings.map((w) => (
              <li key={w.product_id}>{w.message}</li>
            ))}
          </ul>
          <label className="mt-3 flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-1"
              checked={ackStockWarnings}
              onChange={(e) => setAckStockWarnings(e.target.checked)}
            />
            <span>I understand current stock may not match what was on hand when this sale happened.</span>
          </label>
        </div>
      ) : null}

      <section className="space-y-3 overflow-visible rounded-lg border p-4">
        <h2 className="font-semibold">Items</h2>
        <div className="space-y-2">
          <Label>Product</Label>
          {selectedProduct ? (
            <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/30 px-3 py-2 text-sm">
              <span>
                <span className="font-medium">{selectedProduct.name}</span>
                {selectedProduct.sku ? (
                  <span className="text-muted-foreground"> ({selectedProduct.sku})</span>
                ) : null}
                {selectedProduct.has_variants ? (
                  <span className="text-muted-foreground"> · pick variant on Add</span>
                ) : null}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setSelectedProduct(null)}
              >
                <X className="mr-1 h-4 w-4" />
                Change
              </Button>
            </div>
          ) : (
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={productSearch}
                onChange={(e) => setProductSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && productResults[0]) {
                    e.preventDefault();
                    pickProduct(productResults[0]);
                  }
                }}
                placeholder="Type product name or SKU…"
                className="pl-9"
              />
              {productSearch.trim() ? (
                <ul className="absolute z-20 mt-1 max-h-48 w-full overflow-y-auto rounded-md border bg-background shadow-md">
                  {searchingProducts ? (
                    <li className="px-3 py-2 text-sm text-muted-foreground">Searching…</li>
                  ) : null}
                  {!searchingProducts && productResults.length === 0 ? (
                    <li className="px-3 py-2 text-sm text-muted-foreground">No products found</li>
                  ) : null}
                  {productResults.map((product) => (
                    <li key={product.id}>
                      <button
                        type="button"
                        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-muted"
                        onClick={() => pickProduct(product)}
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block font-medium">{product.name}</span>
                          {product.sku ? (
                            <span className="text-xs text-muted-foreground">{product.sku}</span>
                          ) : null}
                        </span>
                        <span className="shrink-0 text-primary tabular-nums">
                          {formatCurrency(product.price ?? product.selling_price ?? 0)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div className="w-24 space-y-1">
            <Label>Qty</Label>
            <Input
              type="number"
              min={1}
              value={pickQty}
              onChange={(e) => setPickQty(e.target.value)}
            />
          </div>
          <Button type="button" variant="secondary" onClick={addLine} disabled={!selectedProduct}>
            <Plus className="mr-1 h-4 w-4" />
            Add
          </Button>
        </div>
        {lines.length === 0 ? (
          <p className="text-sm text-muted-foreground">No items yet.</p>
        ) : (
          <ul className="divide-y rounded-md border">
            {lines.map((row) => {
              const draftQty = lineQtyDrafts[row.key];
              let displayQty = row.quantity;
              if (draftQty !== undefined && draftQty !== '') {
                const parsed = parseInt(draftQty, 10);
                if (!Number.isNaN(parsed)) displayQty = Math.max(1, parsed);
              }
              return (
              <li key={row.key} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                <div className="min-w-0 flex-1">
                  <span>{row.product_name}</span>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    Retail {formatCurrency(row.retail_price ?? row.mrp ?? row.unit_price)}
                    {' · '}
                    Wholesale {formatCurrency(row.wholesale_price ?? row.catalog_price ?? row.unit_price)}
                  </div>
                  <div className="mt-1 flex gap-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-6 px-1.5 text-[10px]"
                      onClick={() =>
                        updateLinePrice(
                          row.key,
                          String(row.retail_price ?? row.mrp ?? row.unit_price)
                        )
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
                        updateLinePrice(
                          row.key,
                          String(row.wholesale_price ?? row.catalog_price ?? row.unit_price)
                        )
                      }
                    >
                      Wholesale
                    </Button>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <div className="w-20 space-y-0.5">
                    <Label className="sr-only" htmlFor={`price-${row.key}`}>
                      Charge for {row.product_name}
                    </Label>
                    <Input
                      id={`price-${row.key}`}
                      type="number"
                      min={row.wholesale_price ?? row.catalog_price ?? row.unit_price}
                      step="0.01"
                      className="h-8 px-2 text-right tabular-nums"
                      defaultValue={row.unit_price}
                      key={`${row.key}-price-${row.unit_price}`}
                      title="Wholesale or higher. Default is retail."
                      onBlur={(e) => updateLinePrice(row.key, e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          e.currentTarget.blur();
                        }
                      }}
                    />
                  </div>
                  <div className="w-16 space-y-0.5">
                    <Label className="sr-only" htmlFor={`qty-${row.key}`}>
                      Quantity for {row.product_name}
                    </Label>
                    <Input
                      id={`qty-${row.key}`}
                      type="number"
                      min={1}
                      className="h-8 px-2 text-right tabular-nums"
                      value={lineQtyDrafts[row.key] ?? String(row.quantity)}
                      onChange={(e) => handleLineQtyInput(row.key, e.target.value)}
                      onBlur={() => commitLineQty(row.key)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitLineQty(row.key);
                        }
                      }}
                    />
                  </div>
                  <span className="w-24 text-right font-medium tabular-nums">
                    {formatCurrency(displayQty * row.unit_price)}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => removeLine(row.key)}
                    aria-label="Remove line"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </li>
            );
            })}
          </ul>
        )}
        <div className="space-y-1 text-right text-sm">
          <p>
            Subtotal: <span className="font-medium tabular-nums">{formatCurrency(subtotal)}</span>
          </p>
          {showDiscount ? (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Label htmlFor="discount_amount" className="text-muted-foreground">
                Discount
              </Label>
              <Input
                id="discount_amount"
                type="number"
                min={0}
                step="0.01"
                className="h-8 w-28 text-right tabular-nums"
                value={discountAmount}
                onChange={(e) => setDiscountAmount(e.target.value)}
                placeholder="0"
              />
            </div>
          ) : null}
          <p className="font-semibold">
            Total: <span className="tabular-nums">{formatCurrency(total)}</span>
          </p>
        </div>
      </section>

      <section className="grid gap-4 rounded-lg border p-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label>Payment method</Label>
          <SearchableSelect
            value={paymentMethod}
            onChange={selectValue(setPaymentMethod)}
            options={[
              { value: 'cash', label: 'Cash' },
              { value: 'mpesa', label: 'M-Pesa' },
            ]}
          />
        </div>
        <div className="space-y-1.5">
          <Label>Payment reference</Label>
          <Input
            value={paymentReference}
            onChange={(e) => setPaymentReference(e.target.value)}
            placeholder="M-Pesa code, etc."
          />
        </div>
        <div className="space-y-1.5">
          <Label>Amount paid</Label>
          <Input
            type="number"
            min={0}
            step="0.01"
            value={amountPaid}
            onChange={(e) => setAmountPaid(e.target.value)}
          />
        </div>
        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <input
            type="checkbox"
            checked={allowPartial}
            onChange={(e) => setAllowPartial(e.target.checked)}
          />
          Allow partial payment / record balance as debt
        </label>
        <div className="flex items-start justify-between gap-3 rounded-md border border-border/70 bg-muted/30 px-3 py-2 sm:col-span-2">
          <div className="min-w-0 space-y-0.5">
            <Label htmlFor="past-sale-customer-sms" className="text-sm font-medium">
              Send SMS receipt to customer
            </Label>
            <p className="text-xs text-muted-foreground">
              Off by default for late sales. Turn on only if this customer should get a text for
              this past sale{customerId ? '' : ' (select a customer first)'}.
            </p>
          </div>
          <Switch
            id="past-sale-customer-sms"
            checked={Boolean(customerId) && notifyCustomer}
            onCheckedChange={setNotifyCustomer}
            disabled={!customerId}
            data-testid="past-sale-sms-switch"
          />
        </div>
      </section>

      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" asChild>
          <Link to="/sales">Cancel</Link>
        </Button>
        <Button type="submit" disabled={submitting}>
          <Clock className="mr-1 h-4 w-4" />
          {mcOn && mcBackfill ? 'Submit for approval' : 'Record sale'}
        </Button>
      </div>
    </form>

      {variantPickerProduct ? (
        <VariantSelector
          product={variantPickerProduct}
          validateStock={false}
          initialQuantity={pendingQty}
          onSelect={handleVariantSelect}
          onClose={() => setVariantPickerProduct(null)}
        />
      ) : null}
    <CommitConfirm
      open={showCommitConfirm}
      onOpenChange={(open) => {
        if (!open && !submitting) setShowCommitConfirm(false);
      }}
      title="Confirm past sale?"
      description="Review the backdated sale summary, then confirm to record it."
      rows={commitRows}
      submitting={submitting}
      confirmText={mcOn ? 'Submit for approval' : 'Confirm & record sale'}
      onConfirm={confirmCommit}
      variant="warning"
    />
    </>
  );
}

function BulkPastSaleImport({ mcOn, mcBackfill }) {
  const navigate = useNavigate();
  const [csvFile, setCsvFile] = useState(null);
  const [ackStockWarnings, setAckStockWarnings] = useState(false);
  const [importing, setImporting] = useState(false);
  const [lastResult, setLastResult] = useState(null);

  const downloadTemplate = async () => {
    try {
      const res = await salesAPI.backfillImportTemplate();
      downloadBlob(res.data, 'past_sales_import_template.csv');
    } catch {
      toast.error('Could not download template');
    }
  };

  const handleImport = async (e) => {
    e.preventDefault();
    if (!csvFile) {
      toast.error('Choose a CSV file.');
      return;
    }
    setImporting(true);
    try {
      const res = await salesAPI.backfillImportCsv(csvFile, {
        acknowledge_stock_warnings: ackStockWarnings,
      });
      setLastResult(res.data);
      toast.success(res.data?.message || 'Import finished');
      if (res.data?.pending > 0) {
        navigate('/pending-approvals');
      } else if (res.data?.created > 0) {
        navigate('/sales');
      }
    } catch (error) {
      const data = error.response?.data;
      toast.error(data?.error || data?.message || 'Import failed');
    } finally {
      setImporting(false);
    }
  };

  return (
    <form onSubmit={handleImport} className="space-y-6">
      {mcOn && mcBackfill ? (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">
          Each imported sale may require checker approval before stock and accounts update.
        </p>
      ) : null}

      <section className="space-y-3 rounded-lg border p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-semibold">Bulk CSV import</h2>
            <p className="text-sm text-muted-foreground">
              One row per line item. Use the same sale_reference to group items into one sale.
            </p>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={downloadTemplate}>
            <Download className="mr-1 h-4 w-4" />
            Download template
          </Button>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="csv_file">CSV file</Label>
          <Input
            id="csv_file"
            type="file"
            accept=".csv,text/csv"
            onChange={(e) => setCsvFile(e.target.files?.[0] || null)}
          />
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={ackStockWarnings}
            onChange={(e) => setAckStockWarnings(e.target.checked)}
          />
          <span>
            Acknowledge stock-count warnings when stock was adjusted after a sale date in the file.
          </span>
        </label>
      </section>

      {lastResult?.errors?.length ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm">
          <p className="font-medium">Issues</p>
          <ul className="mt-1 list-disc pl-5">
            {lastResult.errors.slice(0, 10).map((err) => (
              <li key={err}>{err}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" asChild>
          <Link to="/sales">Cancel</Link>
        </Button>
        <Button type="submit" disabled={importing || !csvFile}>
          <Upload className="mr-1 h-4 w-4" />
          Import sales
        </Button>
      </div>
    </form>
  );
}

export default function RecordPastSale() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const resubmitId = searchParams.get('resubmit');
  const canPickServedBy = isManagerOrAdminFromStorage();
  const { settings } = useStoreSettings();
  const backfillCopy = makerCheckerReasonCopy('sale_backfill');
  const mcOn = isMakerCheckerEnabled(settings);
  const mcBackfill = settings.backfill_maker_checker_enabled !== false;
  const maxDays = resolveBackfillMaxDays(settings.backfill_max_days);
  const [rejectedSubmissions, setRejectedSubmissions] = useState([]);

  const loadRejected = useCallback(() => {
    pendingChangesAPI
      .mySubmissions({ status: 'rejected', action_type: 'sale_backfill' })
      .then((res) => setRejectedSubmissions(res.data || []))
      .catch(() => setRejectedSubmissions([]));
  }, []);

  useEffect(() => {
    loadRejected();
  }, [loadRejected, resubmitId]);

  const onEditResubmit = (id) => {
    navigate(`/sales/record-past?resubmit=${id}`);
  };

  return (
    <PageShell>
      <PageHeader
        title="Record past sale"
        description={`Enter sales that happened outside the system (${backfillWindowDescription(maxDays)}). Stock, accounts, and reports update like a normal sale.`}
      >
        <Button variant="outline" asChild>
          <Link to="/sales">Back to sales</Link>
        </Button>
      </PageHeader>

      <div className="mx-auto max-w-3xl">
        <Tabs defaultValue="single">
          <TabsList className="mb-4 grid w-full grid-cols-2">
            <TabsTrigger value="single">Single sale</TabsTrigger>
            <TabsTrigger value="bulk">Bulk CSV</TabsTrigger>
          </TabsList>
          <TabsContent value="single">
            <SinglePastSaleForm
              maxDays={maxDays}
              mcOn={mcOn}
              mcBackfill={mcBackfill}
              backfillCopy={backfillCopy}
              canPickServedBy={canPickServedBy}
              resubmitId={resubmitId}
              rejectedSubmissions={rejectedSubmissions}
              onEditResubmit={onEditResubmit}
            />
          </TabsContent>
          <TabsContent value="bulk">
            <BulkPastSaleImport mcOn={mcOn} mcBackfill={mcBackfill} />
          </TabsContent>
        </Tabs>
      </div>
    </PageShell>
  );
}
