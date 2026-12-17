import React, { useCallback, useEffect, useState } from 'react';

import { customersAPI, fieldLoadsAPI, productsAPI } from '../../services/api';
import { toast } from '../../utils/toast';
import { formatCurrency, formatDate } from '../../utils/formatters';
import {
  confirmAcceptReturn,
  confirmApproveIssue,
  confirmSaveFieldLoad,
  confirmSubmitReturn,
  displayStatus,
  draftLineKey,
  draftLineName,
  fieldLoadCarryingLabel,
  fieldLoadHasSales,
  fieldLoadItemCount,
  fieldLoadNextStepLabel,
  fieldLoadNoSalesLabel,
  fieldLoadSinceLabel,
  loadMatchesFilter,
  missingUnits,
  returnCountHasMismatch,
  saleBasketTotal,
  shortageUnits,
  statusLabel,
} from '../../utils/fieldLoad';
import {
  normalizeMoney,
  saleUnitPriceOverrideError,
} from '../../utils/saleUnitPrice';
import {
  getVariantRowLabel,
  shouldOpenFieldLoadVariantPicker,
} from '../../utils/variantSelector';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import ConfirmDialog from '../ConfirmDialog/ConfirmDialog';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { PageHeader, PageShell } from '../page';
import { isFeatureEnabled } from '../../utils/moduleSettings';
import { CustomerPicker } from '../POS/v2/CustomerPicker';
import VariantSelector from '../POS/VariantSelector';

const FILTERS = [
  { id: 'all', label: 'All', empty: 'No field loads yet.' },
  { id: 'awaiting', label: 'Needs approval', empty: 'Nothing needs approval.' },
  { id: 'open', label: 'In the field', empty: 'No loads are out for sale.' },
  { id: 'shortage', label: 'Shortage', empty: 'No shortages to review.' },
  { id: 'accepted', label: 'Closed', empty: 'No closed loads.' },
];

/**
 * Field loads for the shop and the agent.
 *
 * Issuing stock, the physical count, and the manager's decision live here.
 * A sale on this screen is a field-load sale: it uses stock already on the
 * load and does not create a field order.
 */
export default function FieldLoadsPage() {
  const loadsOn = isFeatureEnabled('sales', 'field_load');
  const [book, setBook] = useState({ can_issue: false, can_approve: false, results: [] });
  const [selectedId, setSelectedId] = useState(null);
  const [filter, setFilter] = useState('all');
  const [view, setView] = useState('list');
  const [loading, setLoading] = useState(true);

  /**
   * Reload the newest 100 loads this user may see.
   *
   * @returns {Promise<void>} Sets an error toast when the request fails.
   */
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await fieldLoadsAPI.list();
      setBook(data);
    } catch (error) {
      toast.error(error?.response?.data?.error || 'Could not open field loads.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (loadsOn) load();
  }, [load, loadsOn]);

  const results = book.results || [];
  const visible = results.filter((row) => loadMatchesFilter(row, filter));
  const selected = results.find((row) => row.id === selectedId) || null;
  const activeFilter = FILTERS.find((item) => item.id === filter) || FILTERS[0];

  /**
   * Put an updated load at the top of the list.
   *
   * @param {object} next Serialized load with an `id`.
   * @returns {void}
   */
  const replace = (next) => {
    setBook((prev) => ({
      ...prev,
      results: [next, ...prev.results.filter((row) => row.id !== next.id)],
    }));
    setSelectedId(next.id);
  };

  /**
   * Open one tab and leave the approval or the create form.
   *
   * @param {string} nextFilter One of `FILTERS[].id`.
   * @returns {void}
   */
  const showList = (nextFilter) => {
    setFilter(nextFilter);
    setView('list');
  };

  if (!loadsOn) {
    return (
      <PageShell>
        <PageHeader
          eyebrow="Field"
          title="Field loads"
          description="Field loads are turned off. Turn them on under Module settings, Sales, Field loads."
        />
      </PageShell>
    );
  }

  return (
    <PageShell>
      <PageHeader
        eyebrow="Field"
        title="Field loads"
        description="Stock an agent carries. Issue a bag, sell from that bag, then count what comes back. This is not a field order."
      />
      {view === 'list' && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2">
              {FILTERS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={filter === item.id}
                  className={`rounded-full px-3 py-1 text-sm ${filter === item.id ? 'bg-primary text-primary-foreground' : 'bg-muted text-foreground'}`}
                  onClick={() => showList(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>
            {book.can_issue && (
              <Button type="button" onClick={() => setView('create')}>
                + New field load
              </Button>
            )}
          </div>
          <p className="text-sm text-muted-foreground">
            Loads that need someone to act come first.
          </p>
          {loading && <p className="text-sm text-muted-foreground">Opening loads…</p>}
          {!loading && visible.length === 0 && (
            <p className="text-sm text-muted-foreground">{activeFilter.empty}</p>
          )}
          {!loading && visible.length > 0 && (
            <div
              className="overflow-x-auto rounded-xl border border-border bg-card"
              data-testid="field-load-table"
            >
              <table className="w-full min-w-[36rem] text-left text-sm">
                <thead className="border-b border-border bg-muted/40 text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-4 py-3 font-medium">Salesperson</th>
                    <th scope="col" className="px-4 py-3 font-medium">Carrying</th>
                    <th scope="col" className="px-4 py-3 font-medium">Status</th>
                    <th scope="col" className="px-4 py-3 font-medium">Since</th>
                    <th scope="col" className="px-4 py-3 font-medium">Next step</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((row) => {
                    const shown = displayStatus(row);
                    const short = shortageUnits(row.lines || []);
                    const needsAction = shown === 'awaiting_issue'
                      || shown === 'pending_review'
                      || shown === 'shortage';
                    const next = fieldLoadNextStepLabel(shown);
                    const openRow = () => {
                      setSelectedId(row.id);
                      setView('detail');
                    };
                    return (
                      <tr
                        key={row.id}
                        className={`border-b border-border last:border-0 ${
                          needsAction ? 'bg-warning/10' : ''
                        }`}
                        data-action-needed={needsAction ? 'true' : undefined}
                      >
                        <td className="px-4 py-3 align-middle">
                          <button
                            type="button"
                            className="text-left"
                            onClick={openRow}
                          >
                            <span className="block font-medium text-foreground">
                              {row.agent_name}
                            </span>
                            <span className="text-muted-foreground">
                              {row.reference || `Load ${row.id}`}
                            </span>
                          </button>
                        </td>
                        <td className="px-4 py-3 align-middle text-muted-foreground">
                          {fieldLoadCarryingLabel(row.lines)}
                        </td>
                        <td className="px-4 py-3 align-middle">
                          <StatusBadge status={shown} shortageUnits={short} />
                        </td>
                        <td className="px-4 py-3 align-middle text-muted-foreground">
                          {fieldLoadSinceLabel(row) || '—'}
                        </td>
                        <td className="px-4 py-3 align-middle">
                          {next === 'None' ? (
                            <span className="text-muted-foreground">None</span>
                          ) : (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={openRow}
                            >
                              {next}
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      {view === 'create' && book.can_issue && (
        <IssueForm
          onBack={() => setView('list')}
          onCreated={(next) => {
            replace(next);
            showList(next?.status === 'open' ? 'open' : 'awaiting');
          }}
        />
      )}
      {view === 'detail' && selected && (
        <LoadDetail
          load={selected}
          canApprove={book.can_approve}
          onChange={replace}
          onBack={() => setView('list')}
        />
      )}
    </PageShell>
  );
}

/**
 * Colored status chip using the app tokens.
 *
 * @param {object} props
 * @param {string} props.status Display status.
 * @param {number} [props.shortageUnits] Missing units when status is shortage.
 */
function StatusBadge({ status, shortageUnits: short = 0 }) {
  const tone = status === 'shortage'
    ? 'bg-warning/15 text-warning'
    : status === 'awaiting_issue' || status === 'pending_review'
      ? 'bg-warning text-warning-foreground'
      : status === 'accepted'
        ? 'bg-primary/10 text-primary'
        : status === 'open'
          ? 'bg-success/15 text-success'
          : 'bg-muted text-foreground';
  return (
    <span
      className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${tone}`}
      data-action-needed={status === 'awaiting_issue' || status === 'pending_review' ? 'true' : undefined}
    >
      {statusLabel(status, { shortageUnits: short })}
    </span>
  );
}

/**
 * A sales person writes a new load for themselves. A manager chooses
 * themselves or another person, and that load opens immediately.
 *
 * Product search uses the same lookup as the till: name, SKU, or barcode,
 * and the matches update as the text settles. Choosing a product closes
 * the list and shows the quantity in that same place. The reference is
 * assigned when the load is issued.
 *
 * @param {Function} props.onCreated Receives the created load.
 * @param {Function} props.onBack Returns to the load list.
 */
function IssueForm({ onCreated, onBack }) {
  const [agents, setAgents] = useState([]);
  const [agentId, setAgentId] = useState('');
  const [chooseEmployee, setChooseEmployee] = useState(false);
  const [carrierReady, setCarrierReady] = useState(false);
  const [lockedName, setLockedName] = useState('');
  const [query, setQuery] = useState('');
  const [products, setProducts] = useState([]);
  const [searching, setSearching] = useState(false);
  const [picked, setPicked] = useState(null);
  const [takeQty, setTakeQty] = useState('1');
  const [lines, setLines] = useState([]);
  const [saving, setSaving] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [variantPickerProduct, setVariantPickerProduct] = useState(null);
  const [pendingVariantQty, setPendingVariantQty] = useState(1);
  const debouncedQuery = useDebouncedValue(query, 280);

  useEffect(() => {
    fieldLoadsAPI.agents().then(({ data }) => {
      const rows = Array.isArray(data.results) ? data.results : [];
      setAgents(rows);
      const choose = data.choose_employee !== false;
      setChooseEmployee(choose);
      if (!choose && rows[0]) {
        setAgentId(String(rows[0].id));
        setLockedName(rows[0].name || '');
      }
      setCarrierReady(true);
    }).catch(() => {
      setAgents([]);
      setCarrierReady(true);
    });
  }, []);

  useEffect(() => {
    const term = debouncedQuery.trim();
    if (!term) {
      setProducts([]);
      setSearching(false);
      return undefined;
    }
    let cancelled = false;
    setSearching(true);
    productsAPI.search(term, 20).then(({ data }) => {
      if (cancelled) return;
      const rows = Array.isArray(data) ? data : (data.results || []);
      setProducts(rows.slice(0, 20));
    }).catch(() => {
      if (!cancelled) setProducts([]);
    }).finally(() => {
      if (!cancelled) setSearching(false);
    });
    return () => {
      cancelled = true;
    };
  }, [debouncedQuery]);

  /**
   * Append or increase a draft line for a product / variant pair.
   *
   * @param {object} product Catalogue product row.
   * @param {object|null} variant Selected variant, or null for plain products.
   * @param {number} qty Units to add (1–100000).
   * @returns {void}
   */
  const addLineFromPick = useCallback((product, variant, qty) => {
    if (!product?.id) return;
    const variantId = variant?.id != null ? Number(variant.id) : null;
    const stockRaw = variant
      ? Number(variant.stock_quantity)
      : Number(product.stock_quantity);
    const available = Number.isFinite(stockRaw) && stockRaw > 0
      ? Math.min(stockRaw, 100000)
      : 100000;
    const asked = Math.min(available, Math.max(1, Math.floor(Number(qty) || 1)));
    const key = draftLineKey(product.id, variantId);
    const variantLabel = variant ? getVariantRowLabel(variant) : '';
    const name = draftLineName(product.name, variantLabel);
    setLines((prev) => {
      const existing = prev.find((line) => line.key === key);
      if (!existing) {
        return [...prev, {
          key,
          product_id: product.id,
          variant_id: variantId,
          name,
          quantity: String(asked),
          stock: available,
        }];
      }
      const next = Math.min(available, (Number(existing.quantity) || 0) + asked);
      return prev.map((line) => (
        line.key === key ? { ...line, quantity: String(next), stock: available } : line
      ));
    });
    setTakeQty('1');
    setPicked(null);
    setQuery('');
    setProducts([]);
  }, []);

  /**
   * Put the selected product on the draft, opening the variant picker when needed.
   *
   * @returns {void}
   */
  const addPicked = () => {
    if (!picked) return;
    const asked = Math.max(1, Math.floor(Number(takeQty) || 1));
    if (shouldOpenFieldLoadVariantPicker(picked)) {
      setPendingVariantQty(asked);
      setVariantPickerProduct(picked);
      return;
    }
    addLineFromPick(picked, null, asked);
  };

  /**
   * Drop one draft line before the load is issued.
   *
   * @param {string} key Draft line key from ``draftLineKey``.
   * @returns {void} Shop stock is unchanged.
   */
  const removeLine = (key) => {
    setLines((prev) => prev.filter((line) => line.key !== key));
  };

  /**
   * Issue the chosen lines after the save confirmation.
   *
   * @returns {Promise<void>}
   */
  const save = async () => {
    setConfirmOpen(false);
    setSaving(true);
    try {
      const { data } = await fieldLoadsAPI.create({
        agent_id: Number(agentId),
        lines: lines.map((line) => ({
          product_id: line.product_id,
          quantity: Number(line.quantity),
          ...(line.variant_id ? { variant_id: line.variant_id } : {}),
        })),
      });
      toast.success(chooseEmployee
        ? 'Load issued. These pieces have left the shop.'
        : 'Load sent to the manager. Shop stock has not moved yet.');
      setLines([]);
      setPicked(null);
      setQuery('');
      onCreated(data);
    } catch (error) {
      toast.error(error?.response?.data?.error || 'Could not issue this load.');
    } finally {
      setSaving(false);
    }
  };

  const totalQty = lines.reduce((sum, line) => sum + (Number(line.quantity) || 0), 0);
  const pickedStock = Number(picked?.stock_quantity);
  const saveConfirm = confirmSaveFieldLoad(fieldLoadItemCount(lines));

  return (
    <section className="space-y-4 rounded-xl border border-border bg-card p-4">
      <Button type="button" variant="ghost" onClick={onBack}>Back to loads</Button>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold">Create new field load</h2>
        <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">Draft</span>
      </div>
      <div>
        <p className="text-xs uppercase tracking-wide text-muted-foreground">Load reference</p>
        <p className="text-sm font-medium">Assigned when the load is issued</p>
      </div>
      <label className="block text-sm">
        <span className="mb-1 block text-muted-foreground">
          {chooseEmployee ? 'Person carrying this load' : 'Sales employee'}
        </span>
        {!carrierReady ? (
          <Input aria-label="Sales employee" value="" readOnly />
        ) : chooseEmployee ? (
          <>
            <select
              className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
              aria-label="Person carrying this load"
              value={agentId}
              onChange={(event) => setAgentId(event.target.value)}
            >
              <option value="">Choose</option>
              {agents.map((agent) => (
                <option key={agent.id} value={agent.id}>{agent.name}</option>
              ))}
            </select>
            <p className="mt-1 text-xs text-muted-foreground">
              Choose yourself or another person. This load is ready to sell and does not wait for approval.
            </p>
          </>
        ) : (
          <Input aria-label="Sales employee" value={lockedName} readOnly />
        )}
      </label>
      <label className="block text-sm">
        <span className="mb-1 block text-muted-foreground">Load date</span>
        <Input aria-label="Load date" value={formatDate(new Date())} readOnly />
      </label>

      <div className="space-y-3 border-t border-border pt-3">
        <h3 className="text-sm font-semibold">Add products to load</h3>
        <Input
          aria-label="Find product"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setPicked(null);
          }}
          placeholder="Type a name, then choose the product"
        />
        {searching && !picked && <p className="text-xs text-muted-foreground">Searching…</p>}
        {!picked && !searching && debouncedQuery.trim() && products.length === 0 && (
          <p className="text-xs text-muted-foreground">No matching product.</p>
        )}
        {!picked && products.length > 0 && (
          <ul className="max-h-48 space-y-1 overflow-auto rounded-md border border-border p-1">
            {products.map((product) => (
              <li key={product.id}>
                <button
                  type="button"
                  className="w-full rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent"
                  onClick={() => {
                    setPicked(product);
                    setTakeQty('1');
                    setQuery('');
                    setProducts([]);
                  }}
                >
                  <span className="block font-medium">{product.name}</span>
                  <span className="block text-xs text-muted-foreground">
                    {product.has_variants
                      ? 'Has sizes/colours — choose a variant when adding'
                      : `${product.sku ? `SKU: ${product.sku} · ` : ''}Available: ${product.stock_quantity ?? 0}`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {picked && (
          <div className="space-y-3 rounded-md border border-primary p-3 text-sm">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-base font-semibold">{picked.name}</p>
                <p className="text-xs text-muted-foreground">
                  {picked.has_variants
                    ? 'Has sizes/colours — Add to load opens the variant picker'
                    : `${picked.sku ? `SKU: ${picked.sku} · ` : ''}Available: ${picked.stock_quantity ?? 0} pieces`}
                </p>
              </div>
              {pickedStock > 0 && (
                <span className="rounded-full bg-success/15 px-2 py-0.5 text-xs text-success">In stock</span>
              )}
            </div>
            <label className="flex items-center justify-between gap-2">
              <span className="font-medium">How many to take</span>
              <Input
                type="number"
                min={1}
                max={pickedStock > 0 ? pickedStock : 100000}
                className="h-11 w-24 text-base"
                aria-label={`Quantity of ${picked.name}`}
                value={takeQty}
                onChange={(event) => setTakeQty(event.target.value)}
              />
            </label>
            <Button type="button" className="w-full" onClick={addPicked}>
              Add to load
            </Button>
            <Button type="button" variant="ghost" className="w-full" onClick={() => setPicked(null)}>
              Choose a different product
            </Button>
          </div>
        )}
      </div>

      <div className="space-y-2 border-t border-border pt-3">
        <h3 className="text-sm font-semibold">Current load items</h3>
        {lines.length === 0 && (
          <p className="text-sm text-muted-foreground">No products on this draft yet.</p>
        )}
        {lines.length > 0 && (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-muted-foreground">
                <th className="py-1 font-medium">Product</th>
                <th className="py-1 text-right font-medium">Quantity</th>
                <th className="py-1 text-right font-medium"> </th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => (
                <tr key={line.key} className="border-t border-border">
                  <td className="py-2">{line.name}</td>
                  <td className="py-2 text-right">
                    <Input
                      type="number"
                      min={1}
                      className="ml-auto h-8 w-20"
                      aria-label={`Quantity of ${line.name}`}
                      value={line.quantity}
                      onChange={(event) => {
                        const quantity = event.target.value;
                        setLines((prev) => prev.map((row) => (
                          row.key === line.key ? { ...row, quantity } : row
                        )));
                      }}
                    />
                  </td>
                  <td className="py-2 text-right">
                    <Button
                      type="button"
                      variant="ghost"
                      className="text-destructive"
                      aria-label={`Remove ${line.name}`}
                      onClick={() => removeLine(line.key)}
                    >
                      Remove
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div>
          <p className="text-sm font-semibold">Total product quantities</p>
          <p className="text-lg font-semibold tabular-nums">{totalQty}</p>
        </div>
      </div>
      <div className="rounded-xl bg-success/10 p-3 text-sm">
        <p className="font-medium text-success">Stock movement confirmation</p>
        <p>
          {chooseEmployee
            ? 'Shop stock leaves as soon as you issue this load. No second approval.'
            : 'A manager confirms these quantities. Shop stock leaves only after that approval.'}
        </p>
      </div>
      <Button
        type="button"
        variant="success"
        className="w-full"
        onClick={() => setConfirmOpen(true)}
        disabled={saving || !agentId || lines.length === 0}
      >
        {saving ? 'Sending…' : (chooseEmployee ? 'Issue load' : 'Submit for approval')}
      </Button>
      <ConfirmDialog
        isOpen={confirmOpen}
        title={saveConfirm.title}
        message={saveConfirm.message}
        confirmText={saveConfirm.confirmText}
        type={saveConfirm.type}
        busy={saving}
        onCancel={() => !saving && setConfirmOpen(false)}
        onConfirm={save}
      />
      {variantPickerProduct ? (
        <VariantSelector
          product={variantPickerProduct}
          validateStock
          initialQuantity={pendingVariantQty}
          onSelect={(payload) => {
            addLineFromPick(
              variantPickerProduct,
              payload?.variant ?? null,
              payload?.quantity ?? pendingVariantQty,
            );
            setVariantPickerProduct(null);
            setPendingVariantQty(1);
          }}
          onClose={() => setVariantPickerProduct(null)}
        />
      ) : null}
    </section>
  );
}

/**
 * A sent-back load, for the person who wrote it to correct and send again.
 *
 * Someone else sees the products and the manager's note, and cannot change them.
 * Quantity on each row is a whole number from 1 to 100000. Shop stock does not move.
 *
 * @param {object} props.load Serialized load in `issue_rejected`.
 * @param {Function} props.onChange Receives the load after it is sent again.
 * @param {Function} props.onBack Returns to the load list after a successful send.
 * @returns {JSX.Element}
 */
function ReviseSentLoad({ load, onChange, onBack }) {
  const [lines, setLines] = useState(() => (load.lines || []).map((item) => {
    const variantId = item.variant_id != null ? Number(item.variant_id) : null;
    return {
      key: draftLineKey(item.product_id, variantId),
      product_id: item.product_id,
      variant_id: variantId,
      name: item.product_name || draftLineName(item.product_name, item.variant_label),
      quantity: String(item.quantity_taken),
    };
  }));
  const [query, setQuery] = useState('');
  const [products, setProducts] = useState([]);
  const [picked, setPicked] = useState(null);
  const [takeQty, setTakeQty] = useState('1');
  const [saving, setSaving] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [variantPickerProduct, setVariantPickerProduct] = useState(null);
  const [pendingVariantQty, setPendingVariantQty] = useState(1);
  const debouncedQuery = useDebouncedValue(query, 280);
  const canRevise = Boolean(load.can_revise_issue);
  const reviseConfirm = confirmSaveFieldLoad(fieldLoadItemCount(lines));

  useEffect(() => {
    if (!canRevise) return undefined;
    const term = debouncedQuery.trim();
    if (!term) {
      setProducts([]);
      return undefined;
    }
    let cancelled = false;
    productsAPI.search(term, 20).then(({ data }) => {
      if (cancelled) return;
      const rows = Array.isArray(data) ? data : (data.results || []);
      setProducts(rows.slice(0, 20));
    }).catch(() => {
      if (!cancelled) setProducts([]);
    });
    return () => {
      cancelled = true;
    };
  }, [debouncedQuery, canRevise]);

  /**
   * Append or increase a revise draft line for product / variant.
   *
   * @param {object} product Catalogue product row.
   * @param {object|null} variant Selected variant, or null for plain products.
   * @param {number} qty Units to add (1–100000).
   * @returns {void}
   */
  const addLineFromPick = useCallback((product, variant, qty) => {
    if (!product?.id) return;
    const variantId = variant?.id != null ? Number(variant.id) : null;
    const stockRaw = variant
      ? Number(variant.stock_quantity)
      : Number(product.stock_quantity);
    const available = Number.isFinite(stockRaw) && stockRaw > 0
      ? Math.min(stockRaw, 100000)
      : 100000;
    const asked = Math.min(available, Math.max(1, Math.floor(Number(qty) || 1)));
    const key = draftLineKey(product.id, variantId);
    const variantLabel = variant ? getVariantRowLabel(variant) : '';
    const name = draftLineName(product.name, variantLabel);
    setLines((prev) => {
      const existing = prev.find((line) => line.key === key);
      if (!existing) {
        return [...prev, {
          key,
          product_id: product.id,
          variant_id: variantId,
          name,
          quantity: String(asked),
        }];
      }
      const next = Math.min(available, (Number(existing.quantity) || 0) + asked);
      return prev.map((line) => (
        line.key === key ? { ...line, quantity: String(next) } : line
      ));
    });
    setTakeQty('1');
    setPicked(null);
    setQuery('');
    setProducts([]);
  }, []);

  /**
   * Put the selected product on the revise draft, opening the variant picker when needed.
   *
   * @returns {void} Does nothing until a product is chosen.
   */
  const addPicked = () => {
    if (!picked) return;
    const asked = Math.max(1, Math.floor(Number(takeQty) || 1));
    if (shouldOpenFieldLoadVariantPicker(picked)) {
      setPendingVariantQty(asked);
      setVariantPickerProduct(picked);
      return;
    }
    addLineFromPick(picked, null, asked);
  };

  /**
   * Send the corrected products back to the manager.
   *
   * @returns {Promise<void>} Shop stock stays put.
   */
  const sendAgain = async () => {
    setConfirmOpen(false);
    setSaving(true);
    try {
      const { data } = await fieldLoadsAPI.reviseIssue(load.id, {
        lines: lines.map((line) => ({
          product_id: line.product_id,
          quantity: Number(line.quantity),
          ...(line.variant_id ? { variant_id: line.variant_id } : {}),
        })),
      });
      toast.success('Sent again for approval. Shop stock has not moved.');
      onChange(data);
      onBack();
    } catch (error) {
      toast.error(error?.response?.data?.error || 'Could not send this load again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3 rounded-xl border border-border p-3">
      <h3 className="text-base font-semibold">This load was sent back</h3>
      <p className="text-sm text-muted-foreground">
        {load.review_note
          ? load.review_note
          : 'A manager asked for these quantities to be checked.'}
      </p>
      {canRevise ? (
        <>
          <p className="text-sm">Change the products, then send the same load for approval again.</p>
          <ul className="space-y-2">
            {lines.map((line) => (
              <li key={line.key} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 text-sm font-medium">{line.name}</span>
                <Input
                  aria-label={`Quantity of ${line.name}`}
                  type="number"
                  min={1}
                  max={100000}
                  className="w-24"
                  value={line.quantity}
                  onChange={(event) => setLines((prev) => prev.map((row) => (
                    row.key === line.key ? { ...row, quantity: event.target.value } : row
                  )))}
                />
                <Button
                  type="button"
                  variant="ghost"
                  aria-label={`Remove ${line.name}`}
                  onClick={() => setLines((prev) => prev.filter((row) => row.key !== line.key))}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
          {lines.length === 0 && (
            <p className="text-sm text-muted-foreground">Add at least one product.</p>
          )}
          {!picked && (
            <label className="block text-sm">
              <span className="mb-1 block text-muted-foreground">Add a product</span>
              <Input
                aria-label="Find product"
                value={query}
                placeholder="Type a name, then choose the product"
                onChange={(event) => {
                  setQuery(event.target.value);
                  setPicked(null);
                }}
              />
            </label>
          )}
          {!picked && products.length > 0 && (
            <ul className="space-y-1">
              {products.map((product) => (
                <li key={product.id}>
                  <button
                    type="button"
                    className="w-full rounded-lg border border-border px-3 py-2 text-left text-sm"
                    onClick={() => {
                      setPicked(product);
                      setQuery('');
                      setProducts([]);
                      setTakeQty('1');
                    }}
                  >
                    <span className="block font-medium">{product.name}</span>
                    <span className="block text-xs text-muted-foreground">
                      {product.has_variants
                        ? 'Has sizes/colours — choose a variant when adding'
                        : 'Tap to select'}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {picked && (
            <div className="space-y-2 rounded-lg border border-border p-3">
              <p className="font-medium">{picked.name}</p>
              {picked.has_variants ? (
                <p className="text-xs text-muted-foreground">
                  Has sizes/colours — Add to load opens the variant picker
                </p>
              ) : null}
              <label className="block text-sm">
                <span className="mb-1 block text-muted-foreground">How many to take</span>
                <Input
                  aria-label={`Quantity of ${picked.name}`}
                  type="number"
                  min={1}
                  value={takeQty}
                  onChange={(event) => setTakeQty(event.target.value)}
                />
              </label>
              <Button type="button" variant="success" onClick={addPicked}>Add to load</Button>
            </div>
          )}
          <Button
            type="button"
            variant="success"
            className="w-full"
            disabled={saving || lines.length === 0}
            onClick={() => setConfirmOpen(true)}
          >
            {saving ? 'Sending…' : 'Send again for approval'}
          </Button>
          <ConfirmDialog
            isOpen={confirmOpen}
            title={reviseConfirm.title}
            message={reviseConfirm.message}
            confirmText="Send again"
            type={reviseConfirm.type}
            busy={saving}
            onCancel={() => !saving && setConfirmOpen(false)}
            onConfirm={sendAgain}
          />
          {variantPickerProduct ? (
            <VariantSelector
              product={variantPickerProduct}
              validateStock
              initialQuantity={pendingVariantQty}
              onSelect={(payload) => {
                addLineFromPick(
                  variantPickerProduct,
                  payload?.variant ?? null,
                  payload?.quantity ?? pendingVariantQty,
                );
                setVariantPickerProduct(null);
                setPendingVariantQty(1);
              }}
              onClose={() => setVariantPickerProduct(null)}
            />
          ) : null}
        </>
      ) : (
        <ul className="space-y-1 text-sm">
          {load.lines.map((item) => (
            <li key={item.id} className="flex justify-between gap-2">
              <span>{item.product_name}</span>
              <span>{item.quantity_taken}</span>
            </li>
          ))}
          <li className="text-muted-foreground">The person who wrote this load can change it and send it again.</li>
        </ul>
      )}
    </div>
  );
}

/**
 * One load: the products on the left, the sale on the right.
 *
 * Each product that is still on the load has its own quantity. Blank means
 * that product is not in this sale. One payment covers every quantity and
 * stays beside the list on a wide screen. A narrow screen puts that short
 * sale panel on top of the products. The return count is a separate step.
 *
 * @param {object} props.load Serialized load.
 * @param {boolean} props.canApprove Whether this user may accept the count.
 * @param {Function} props.onChange Receives the updated load.
 * @param {Function} props.onBack Returns to the load list. A finished approval uses this too.
 */
function LoadDetail({ load, canApprove, onChange, onBack }) {
  const [returns, setReturns] = useState({});
  const [saleQtys, setSaleQtys] = useState({});
  const [salePrices, setSalePrices] = useState({});
  const [paid, setPaid] = useState('');
  const [customer, setCustomer] = useState(null);
  const [counting, setCounting] = useState(false);
  const [payment, setPayment] = useState('cash');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState(null);
  const shown = displayStatus(load);
  const short = shortageUnits(load.lines);
  const isDebt = payment === 'debt' || payment === 'credit' || payment === 'on_account';
  const customerId = customer?.id && customer.id !== 'walk-in' ? customer.id : '';

  useEffect(() => {
    const next = {};
    const prices = {};
    load.lines.forEach((line) => {
      next[line.id] = line.quantity_returned ?? '';
      // Default charge = Retail (MRP / unit_price); wholesale is the floor.
      const retail = normalizeMoney(line.retail_price ?? line.unit_price);
      prices[line.id] = Number.isFinite(retail) ? String(retail) : '';
    });
    setReturns(next);
    setSaleQtys({});
    setSalePrices(prices);
    setCounting(false);
    setCustomer(null);
    setPaid('');
    setPayment('cash');
    setNote('');
  }, [load]);

  const saleRows = load.lines.map((item) => {
    const available = item.available ?? (Number(item.quantity_taken) - Number(item.quantity_sold || 0));
    const typed = Number(saleQtys[item.id]);
    const quantity = Number.isFinite(typed) && typed > 0 ? Math.min(Math.floor(typed), available) : 0;
    const wholesale = normalizeMoney(item.wholesale_price ?? item.unit_price);
    const retail = normalizeMoney(item.retail_price ?? item.unit_price);
    const typedPrice = normalizeMoney(salePrices[item.id]);
    const unitPrice = Number.isFinite(typedPrice)
      ? typedPrice
      : (Number.isFinite(retail) ? retail : (Number.isFinite(wholesale) ? wholesale : 0));
    return {
      item,
      available,
      quantity,
      catalog: Number.isFinite(wholesale) ? wholesale : 0,
      retail: Number.isFinite(retail) ? retail : 0,
      wholesale: Number.isFinite(wholesale) ? wholesale : 0,
      unitPrice,
    };
  });
  const chosen = saleRows.filter((row) => row.quantity > 0);
  const total = saleBasketTotal(chosen.map((row) => ({
    unitPrice: row.unitPrice,
    quantity: row.quantity,
  })));
  const taken = load.units_taken ?? load.lines.reduce((sum, item) => sum + Number(item.quantity_taken || 0), 0);
  const sold = load.units_sold ?? load.lines.reduce((sum, item) => sum + Number(item.quantity_sold || 0), 0);

  useEffect(() => {
    if (isDebt) {
      setPaid('0');
      return;
    }
    if (chosen.length > 0 && total > 0) {
      setPaid(String(total));
    }
  }, [isDebt, chosen.length, total]);

  /**
   * Set how many of one product go on this sale.
   *
   * @param {number|string} lineId Load line id.
   * @param {number} next Whole units, 0 through what is still available.
   *   Zero clears the field.
   * @returns {void}
   */
  const setLineQty = (lineId, next) => {
    setSaleQtys((prev) => ({
      ...prev,
      [lineId]: next > 0 ? String(next) : '',
    }));
  };

  /**
   * Set the charged unit price for one load line.
   *
   * Wholesale (selling) price is the floor. Default is Retail (MRP). Blank
   * restores retail on submit validation. Values are typed strings (0–12 chars).
   *
   * @param {number|string} lineId Load line id.
   * @param {string} next Raw input from the price field.
   * @returns {void}
   */
  const setLinePrice = (lineId, next) => {
    setSalePrices((prev) => ({
      ...prev,
      [lineId]: next,
    }));
  };

  /**
   * Run one load action and replace the open load with the response.
   *
   * @param {Function} work Returns the API promise.
   * @param {string} success Toast text, one short sentence.
   * @param {boolean} [leave] Return to the list after a successful approval.
   * @returns {Promise<void>}
   */
  const run = async (work, success, leave = false) => {
    setBusy(true);
    try {
      const { data } = await work();
      toast.success(success);
      onChange(data);
      if (leave) onBack();
    } catch (error) {
      toast.error(error?.response?.data?.error || 'Could not update this load.');
    } finally {
      setBusy(false);
      setPendingConfirm(null);
    }
  };

  const itemCount = fieldLoadItemCount(load.lines);
  const unitCount = load.lines.reduce(
    (sum, item) => sum + (Number(item.quantity_taken) || 0),
    0,
  );
  const returnMismatch = returnCountHasMismatch(load.lines, returns);
  const approveIssueConfirm = confirmApproveIssue(itemCount, unitCount);
  const submitReturnConfirm = confirmSubmitReturn(itemCount, returnMismatch);
  const acceptConfirm = confirmAcceptReturn(itemCount, short > 0);

  /**
   * Open a confirm dialog, then run the pending action on confirm.
   *
   * @param {object} copy Confirm dialog copy from fieldLoad helpers.
   * @param {Function} work API work.
   * @param {string} success Toast text.
   * @param {boolean} [leave] Leave detail after success.
   * @returns {void}
   */
  const askThenRun = (copy, work, success, leave = false) => {
    setPendingConfirm({
      ...copy,
      work,
      success,
      leave,
    });
  };

  return (
    <section className="space-y-4" data-testid="field-load-detail">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <Button type="button" variant="ghost" className="-ml-2 h-8 px-2" onClick={onBack}>
            Back to loads
          </Button>
          <h2 className="truncate text-lg font-semibold">{load.reference || `Load ${load.id}`}</h2>
          <p className="text-sm text-muted-foreground">
            {load.agent_name}
            {load.issued_at ? ` · ${formatDate(load.issued_at)}` : ''}
            {` · Taken ${taken} · Sold ${sold}`}
          </p>
          {!fieldLoadHasSales(load) && (
            <p className="mt-1 text-sm font-medium text-muted-foreground" data-testid="field-load-no-sales">
              {fieldLoadNoSalesLabel(load)}
            </p>
          )}
        </div>
        <StatusBadge status={shown} />
      </div>

      {load.status === 'awaiting_issue' && (
        <div className="space-y-3 rounded-xl border border-border p-3">
          <h3 className="text-base font-semibold">Quantities to approve</h3>
          <p className="text-sm text-muted-foreground">
            {load.issued_by ? `${load.issued_by} wrote this load. ` : ''}
            Shop stock stays on the shelf until a manager approves it.
          </p>
          <ul className="space-y-1 text-sm">
            {load.lines.map((item) => (
              <li key={item.id} className="flex justify-between gap-2">
                <span>{item.product_name}</span>
                <span>{item.quantity_taken}</span>
              </li>
            ))}
          </ul>
          {load.can_confirm_issue && (
            <div className="space-y-2">
              <Button
                type="button"
                variant="success"
                disabled={busy}
                onClick={() => askThenRun(
                  approveIssueConfirm,
                  () => fieldLoadsAPI.approveIssue(load.id),
                  'Load approved. Those quantities have left the shop.',
                  true,
                )}
              >
                Approve quantities
              </Button>
              <Button
                type="button"
                variant="warning"
                disabled={busy}
                data-testid="field-load-send-back-issue"
                onClick={() => run(
                  () => fieldLoadsAPI.declineIssue(load.id, { note: 'Check the quantities' }),
                  'Sent back to the sales person.',
                  true,
                )}
              >
                Send back
              </Button>
            </div>
          )}
          {!load.can_confirm_issue && (
            <p className="text-sm">Waiting for a manager. Selling starts after this load is approved. It will then be under Open.</p>
          )}
        </div>
      )}

      {load.status === 'open' && !counting && (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="order-2 space-y-2 lg:order-1">
            <h3 className="text-sm font-semibold">Sell from this load</h3>
            <p className="text-sm text-muted-foreground">
              Choose the customer first, then quantities. Charge starts at Retail (MRP). You may type Wholesale or any amount down to wholesale, or higher. Leave other products blank.
            </p>
            {saleRows.map((row) => (
              <div
                key={row.item.id}
                className={`flex flex-wrap items-center gap-3 rounded-lg border bg-card px-3 py-2 ${row.quantity > 0 ? 'border-primary' : 'border-border'}`}
              >
                <div className="min-w-0 flex-1 basis-40">
                  <p className="truncate text-sm font-medium">{row.item.product_name}</p>
                  <p className="text-xs text-muted-foreground">
                    {row.available} left
                    {` · Retail ${formatCurrency(row.retail)} · Wholesale ${formatCurrency(row.wholesale)}`}
                  </p>
                </div>
                {row.available > 0 ? (
                  <>
                    <div className="flex flex-col gap-1">
                      <label className="flex items-center gap-1">
                        <span className="text-xs text-muted-foreground">Charge</span>
                        <Input
                          aria-label={`Unit price of ${row.item.product_name}`}
                          className="h-9 w-20 px-1 text-right"
                          inputMode="decimal"
                          value={salePrices[row.item.id] ?? ''}
                          onChange={(event) => setLinePrice(row.item.id, event.target.value)}
                        />
                      </label>
                      <div className="flex gap-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 px-2 text-[10px]"
                          onClick={() => setLinePrice(row.item.id, String(row.retail))}
                        >
                          Retail
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 px-2 text-[10px]"
                          onClick={() => setLinePrice(row.item.id, String(row.wholesale))}
                        >
                          Wholesale
                        </Button>
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-9 w-9 px-0"
                        aria-label={`Less ${row.item.product_name}`}
                        onClick={() => setLineQty(row.item.id, row.quantity - 1)}
                      >
                        −
                      </Button>
                      <Input
                        aria-label={`Quantity of ${row.item.product_name}`}
                        className="h-9 w-14 px-1 text-center"
                        inputMode="numeric"
                        value={saleQtys[row.item.id] ?? ''}
                        onChange={(event) => setSaleQtys((prev) => ({
                          ...prev,
                          [row.item.id]: event.target.value,
                        }))}
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-9 w-9 px-0"
                        aria-label={`More ${row.item.product_name}`}
                        disabled={row.quantity >= row.available}
                        onClick={() => setLineQty(row.item.id, row.quantity + 1)}
                      >
                        +
                      </Button>
                    </div>
                  </>
                ) : (
                  <span className="text-xs text-muted-foreground">Sold out</span>
                )}
              </div>
            ))}
            <Button type="button" variant="ghost" className="h-8 px-2" onClick={() => setCounting(true)}>
              Return to shop
            </Button>
          </div>
        <div className="order-1 space-y-3 rounded-lg border border-border bg-card p-3 lg:sticky lg:top-4 lg:order-2">
          <div className="space-y-1">
            <span className="block text-xs font-medium text-foreground">
              1. {isDebt ? 'Customer (required for debt)' : 'Customer first'}
            </span>
            <CustomerPicker
              selectedCustomer={customer}
              requireCustomer={isDebt}
              showWalletBalance
              onSelect={(next) => {
                if (!next || next.id === 'walk-in') {
                  setCustomer(null);
                  return;
                }
                setCustomer(next);
              }}
            />
          </div>
          <div className="flex items-end justify-between gap-3 border-t border-border pt-3">
            <div>
              <p className="text-xs text-muted-foreground">Sale total</p>
              <p className="text-2xl font-semibold tabular-nums">{formatCurrency(total)}</p>
            </div>
            <p className="text-right text-xs text-muted-foreground">
              {chosen.length === 0 ? 'No products yet' : `${chosen.length} in this sale`}
            </p>
          </div>
          <p className="text-xs text-muted-foreground">
            2. Set quantities on the left (or below on phone). This does not create a field order
            and it does not take units off the shelf again.
          </p>
          <div className="grid grid-cols-3 gap-1" role="radiogroup" aria-label="Payment">
            {[
              ['cash', 'Cash'],
              ['mpesa', 'M-Pesa'],
              ['debt', 'Debt'],
            ].map(([value, label]) => (
              <Button
                key={value}
                type="button"
                size="sm"
                variant={payment === value ? 'default' : 'secondary'}
                className="h-9"
                aria-pressed={payment === value}
                onClick={() => setPayment(value)}
              >
                {label}
              </Button>
            ))}
          </div>
          {isDebt && (
            <p className="text-xs text-muted-foreground">
              Debt puts the full sale on this customer&apos;s account. Nothing is received now.
            </p>
          )}
          <label className="block text-sm">
            <span className="mb-1 block text-xs text-muted-foreground">Amount received</span>
            <Input
              aria-label="Amount received"
              value={isDebt ? '0' : paid}
              disabled={isDebt}
              onChange={(event) => setPaid(event.target.value)}
            />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block text-xs text-muted-foreground">Note</span>
            <textarea aria-label="Sale notes" value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} />
          </label>
          <Button
            type="button"
            variant="success"
            disabled={busy || chosen.length === 0}
            onClick={() => {
              if (isDebt && !customerId) {
                toast.error('Choose a customer for a debt sale.');
                return;
              }
              for (const row of chosen) {
                const priceError = saleUnitPriceOverrideError({
                  catalogPrice: row.catalog,
                  requestedPrice: row.unitPrice,
                });
                if (priceError) {
                  toast.error(priceError);
                  return;
                }
              }
              const amount = isDebt ? 0 : Number(paid);
              if (!isDebt && (!Number.isFinite(amount) || amount < 0)) {
                toast.error('Enter the amount received.');
                return;
              }
              if (payment === 'mpesa' && Number(amount) !== Number(total)) {
                toast.error('M-Pesa must pay this sale in full.');
                return;
              }
              if (!isDebt && Number(amount) < Number(total) && !customerId) {
                toast.error('Choose a customer when the sale is not fully paid.');
                return;
              }
              run(
                () => fieldLoadsAPI.sell(load.id, {
                  lines: chosen.map((row) => ({
                    product_id: row.item.product_id,
                    ...(row.item.variant_id ? { variant_id: row.item.variant_id } : {}),
                    quantity: row.quantity,
                    unit_price: Number(row.unitPrice).toFixed(2),
                  })),
                  customer_id: customerId ? Number(customerId) : null,
                  amount_paid: isDebt ? 0 : (paid || 0),
                  payment_method: isDebt ? 'debt' : payment,
                  client_channel: 'web',
                  notes: note,
                }),
                isDebt
                  ? 'Field load debt sale recorded on the customer.'
                  : 'Field load sale recorded. Shop stock was not taken again.',
              );
            }}
          >
            Record a field load sale
          </Button>
        </div>
        </div>
      )}

      {load.status === 'open' && counting && (
        <div className="space-y-3">
          <Button type="button" variant="ghost" onClick={() => setCounting(false)}>
            Back to stock
          </Button>
          <h3 className="text-base font-semibold">Physical stock count</h3>
          <p className="text-sm text-muted-foreground">
            Count the whole bag. Missing = taken − sold − returned, for each product.
          </p>
          {load.lines.map((item) => {
            const missing = missingUnits(item.quantity_taken, item.quantity_sold, returns[item.id]);
            return (
              <label key={item.id} className="block text-sm">
                <span className="mb-1 flex justify-between gap-2">
                  <span>{item.product_name}</span>
                  <span className="text-muted-foreground">
                    Taken {item.quantity_taken} · Sold {item.quantity_sold}
                    {missing == null ? '' : ` · Missing ${missing}`}
                  </span>
                </span>
                <Input
                  type="number"
                  min={0}
                  aria-label={`Returned ${item.product_name}`}
                  value={returns[item.id] ?? ''}
                  onChange={(event) => setReturns((prev) => ({ ...prev, [item.id]: event.target.value }))}
                />
              </label>
            );
          })}
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => askThenRun(
              submitReturnConfirm,
              () => fieldLoadsAPI.returnCount(load.id, {
                lines: load.lines.map((item) => ({
                  line_id: item.id,
                  quantity_returned: Number(returns[item.id] || 0),
                })),
              }),
              'Physical count sent to the manager.',
            )}
          >
            Submit physical count
          </Button>
        </div>
      )}

      {load.status === 'issue_rejected' && (
        <ReviseSentLoad load={load} onChange={onChange} onBack={onBack} />
      )}

      {load.status !== 'open' && load.status !== 'awaiting_issue' && load.status !== 'issue_rejected' && (
        <div className="space-y-3">
          <h3 className="text-base font-semibold">Stock accountability</h3>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-muted-foreground">
                <th className="py-1 font-medium">Product</th>
                <th className="py-1 font-medium">Taken</th>
                <th className="py-1 font-medium">Sold</th>
                <th className="py-1 font-medium">Returned</th>
                <th className="py-1 font-medium">Missing</th>
              </tr>
            </thead>
            <tbody>
              {load.lines.map((item) => (
                <tr key={item.id} className="border-t border-border">
                  <td className="py-1">{item.product_name}</td>
                  <td>{item.quantity_taken}</td>
                  <td>{item.quantity_sold}</td>
                  <td>{item.quantity_returned ?? '—'}</td>
                  <td>{item.quantity_missing ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <h3 className="text-base font-semibold">Sales on this load</h3>
          {!fieldLoadHasSales(load) ? (
            <p className="text-sm text-muted-foreground" data-testid="field-load-no-sales-section">
              {fieldLoadNoSalesLabel(load)}
            </p>
          ) : (
            <>
              <ul className="space-y-2" data-testid="field-load-sales-list">
                {(load.sales || []).map((sale) => (
                  <li
                    key={sale.id}
                    className="flex items-center justify-between gap-2 border-b border-border py-2 text-sm"
                  >
                    <span className="min-w-0">
                      <span className="block font-medium">{sale.sale_number || `Sale ${sale.id}`}</span>
                      <span className={`block text-xs ${sale.status === 'pending_approval' ? 'font-medium text-warning' : 'text-muted-foreground'}`}>
                        {[
                          sale.status === 'pending_approval' ? 'Waiting for manager approval' : null,
                          sale.customer_name,
                          sale.payment_method,
                        ].filter(Boolean).join(' · ') || 'Field load sale'}
                      </span>
                    </span>
                    <span className="shrink-0 font-semibold tabular-nums">
                      {formatCurrency(sale.total)}
                    </span>
                  </li>
                ))}
              </ul>
              <dl className="space-y-1 text-sm">
                <div className="flex justify-between"><dt>Expected sales value</dt><dd>{formatCurrency(load.money?.expected)}</dd></div>
                <div className="flex justify-between"><dt>Cash received</dt><dd>{formatCurrency(load.money?.cash)}</dd></div>
                <div className="flex justify-between"><dt>M-Pesa received</dt><dd>{formatCurrency(load.money?.mpesa)}</dd></div>
                <div className="flex justify-between"><dt>Customer credit</dt><dd>{formatCurrency(load.money?.credit)}</dd></div>
              </dl>
            </>
          )}
          {short > 0 && (
            <div className="rounded-xl bg-warning/15 p-3 text-sm">
              <p className="font-medium text-warning">Shortage identified</p>
              <p className="text-lg font-semibold text-warning">{short} units</p>
              <p>The manager can accept the shortage, or send the count back.</p>
            </div>
          )}
        </div>
      )}

      {load.status === 'pending_review' && canApprove && (
        <div className="space-y-2">
          <Button
            type="button"
            variant="success"
            disabled={busy}
            onClick={() => askThenRun(
              acceptConfirm,
              () => fieldLoadsAPI.accept(load.id, {}),
              'Load accepted. Returns are back on the shelf.',
              true,
            )}
          >
            Approve reconciliation
          </Button>
          <Button
            type="button"
            variant="warning"
            disabled={busy}
            data-testid="field-load-send-back-return"
            onClick={() => run(() => fieldLoadsAPI.reject(load.id, { note: 'Count again' }), 'Sent back to be counted again.', true)}
          >
            Send back for correction
          </Button>
        </div>
      )}

      <ConfirmDialog
        isOpen={Boolean(pendingConfirm)}
        title={pendingConfirm?.title}
        message={pendingConfirm?.message}
        confirmText={pendingConfirm?.confirmText || 'Confirm'}
        type={pendingConfirm?.type || 'info'}
        busy={busy}
        onCancel={() => !busy && setPendingConfirm(null)}
        onConfirm={() => {
          if (!pendingConfirm) return;
          run(pendingConfirm.work, pendingConfirm.success, pendingConfirm.leave);
        }}
      />
    </section>
  );
}
