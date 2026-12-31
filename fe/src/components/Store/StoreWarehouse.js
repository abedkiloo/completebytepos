/**
 * Warehouse Store screens built around one job at a time.
 *
 * Home shows what needs doing. Receive, send, shop count, and return each
 * have one primary action. Shop POS still sells shop qty only. Product names
 * and variants come from the shop catalog.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowLeftRight,
  ClipboardCheck,
  Package,
  Plus,
  Scale,
  Warehouse,
} from 'lucide-react';
import { storeAPI } from '../../services/api';
import { isModuleEnabledInSettings, readCachedModules } from '../../utils/moduleCache';
import { isModuleFeatureEnabled } from '../../utils/moduleFeatures';
import { hasPermission, getStoredAuth } from '../../utils/roleAccess';
import { storeCatalogKey, storeCatalogLabel, storeCatalogPayload } from '../../utils/storeCatalog';
import {
  STORE_COUNT_MAX,
  STORE_COUNT_MIN,
  STORE_QTY_MAX,
  STORE_QTY_MIN,
  STORE_SHOP_VIEWS,
  storeDefaultCount,
  storeDocumentsForView,
  storeKindLabel,
  storeLineSummary,
  storeNextStep,
  storeParseQty,
  storeStatusLabel,
  storeTodoDocuments,
  storeViewCopy,
  storeViewFromSearch,
} from '../../utils/storeFlow';
import { toast } from '../../utils/toast';
import SearchableSelect from '../Shared/SearchableSelect';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Badge } from '../ui/badge';
import { Card, CardContent } from '../ui/card';
import {
  PageShell,
  PageHeader,
  PageLoading,
  EmptyState,
  FilterBar,
  FilterField,
  DataTable,
  DataTableHeader,
  DataTableHead,
  DataTableBody,
  DataTableRow,
  DataTableCell,
  SummaryCard,
} from '../page';

/**
 * Read a Store API error without leaking extra payload fields.
 *
 * @param {object} error - Axios error.
 * @returns {string} Safe message for a toast.
 */
function apiError(error) {
  return error?.response?.data?.error || error?.response?.data?.detail || 'Could not save that store action.';
}

/**
 * Product picker options from the shop catalog.
 *
 * @param {object[]} catalog - Catalog rows.
 * @returns {{ id: string, name: string }[]} SearchableSelect options.
 */
function catalogSelectOptions(catalog) {
  return (catalog || []).map((row) => ({
    id: storeCatalogKey(row.product_id, row.variant_id),
    name: storeCatalogLabel(row),
  }));
}

/**
 * Store warehouse page: home to-do, one job screens, and one confirm per
 * transfer. Quantity inputs follow Store API bounds (receive 1–1_000_000,
 * counts 0–1_000_000). Shop POS still sells shop qty only.
 *
 * @returns {JSX.Element} Store screens for the signed-in user.
 */
const StoreWarehouse = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const { permissions } = getStoredAuth();
  const modules = readCachedModules();
  const shopOn = isModuleEnabledInSettings(modules, 'sales');
  const canReceive = hasPermission(permissions, 'store', 'receive') && isModuleFeatureEnabled('store', 'store_receive');
  const canCount = hasPermission(permissions, 'store', 'count');
  const canConfirm = hasPermission(permissions, 'store', 'confirm');
  const canRequest = hasPermission(permissions, 'store', 'request') && isModuleFeatureEnabled('store', 'store_requests');
  const canAdjust = hasPermission(permissions, 'store', 'adjust');
  const canManage = hasPermission(permissions, 'store', 'manage');
  const canReport = isModuleFeatureEnabled('store', 'store_reports');
  const canSend = canCount && isModuleFeatureEnabled('store', 'store_dispatch');
  const canReturn = canConfirm && isModuleFeatureEnabled('store', 'store_returns');
  const access = useMemo(
    () => ({ canCount, canConfirm, canManage }),
    [canCount, canConfirm, canManage]
  );

  const [view, setView] = useState(storeViewFromSearch(location.search));
  const [loading, setLoading] = useState(true);
  const [stock, setStock] = useState([]);
  const [search, setSearch] = useState('');
  const [transfers, setTransfers] = useState([]);
  const [report, setReport] = useState(null);
  const [catalog, setCatalog] = useState([]);
  const [receiveForm, setReceiveForm] = useState({ catalog_key: '', quantity: 1, opening: false });
  const [adjustForm, setAdjustForm] = useState({ catalog_key: '', quantity: 1, notes: '' });
  const [showAdjust, setShowAdjust] = useState(false);
  const [lineForm, setLineForm] = useState({ catalog_key: '', quantity: 1 });
  const [draftLines, setDraftLines] = useState([]);
  const [activeDoc, setActiveDoc] = useState(null);
  const [counts, setCounts] = useState({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const next = storeViewFromSearch(location.search);
    if (!shopOn && STORE_SHOP_VIEWS.has(next)) {
      setView('home');
      navigate('/store', { replace: true });
      return;
    }
    setView(next);
  }, [location.search, shopOn, navigate]);

  const loadStock = useCallback(async () => {
    const response = await storeAPI.stock({ search, page_size: 200 });
    setStock(response.data.results || []);
  }, [search]);

  const loadTransfers = useCallback(async () => {
    const response = await storeAPI.transfers();
    setTransfers(response.data || []);
  }, []);

  const loadReport = useCallback(async () => {
    if (!canReport) return;
    const response = await storeAPI.report();
    setReport(response.data);
  }, [canReport]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        await Promise.all([loadStock(), loadTransfers(), loadReport()]);
        const catalogRes = await storeAPI.catalog({ page_size: 200 });
        if (!cancelled) {
          setCatalog(catalogRes.data.results || catalogRes.data || []);
        }
      } catch (error) {
        if (!cancelled) toast.error(apiError(error));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadStock, loadTransfers, loadReport]);

  const totals = useMemo(() => {
    return stock.reduce(
      (acc, row) => ({
        store: acc.store + Number(row.store_qty || 0),
        shop: acc.shop + Number(row.shop_qty || 0),
        transit: acc.transit + Number(row.in_transit || 0),
        low: acc.low + (row.low_store ? 1 : 0),
      }),
      { store: 0, shop: 0, transit: 0, low: 0 }
    );
  }, [stock]);

  const pickerOptions = useMemo(() => catalogSelectOptions(catalog), [catalog]);
  const todos = useMemo(() => storeTodoDocuments(transfers, access), [transfers, access]);
  const viewDocs = useMemo(() => storeDocumentsForView(transfers, view), [transfers, view]);

  const openView = (next) => {
    setDraftLines([]);
    setLineForm({ catalog_key: '', quantity: 1 });
    navigate(!next || next === 'home' ? '/store' : `/store?view=${next}`);
  };

  const refresh = async () => {
    await Promise.all([loadStock(), loadTransfers(), loadReport()]);
    const catalogRes = await storeAPI.catalog({ page_size: 200 });
    setCatalog(catalogRes.data.results || catalogRes.data || []);
  };

  const addDraftLine = () => {
    const qty = storeParseQty(lineForm.quantity, STORE_QTY_MIN, STORE_QTY_MAX);
    if (!lineForm.catalog_key || qty == null) {
      toast.error('Choose a product and a quantity from 1 to 1,000,000.');
      return;
    }
    const payload = storeCatalogPayload(lineForm.catalog_key);
    const label = pickerOptions.find((row) => row.id === lineForm.catalog_key)?.name || 'Product';
    setDraftLines((prev) => {
      const existing = prev.find((row) => row.catalog_key === lineForm.catalog_key);
      if (existing) {
        return prev.map((row) =>
          row.catalog_key === lineForm.catalog_key
            ? { ...row, quantity: Math.min(STORE_QTY_MAX, row.quantity + qty) }
            : row
        );
      }
      return [...prev, { catalog_key: lineForm.catalog_key, label, quantity: qty, ...payload }];
    });
    setLineForm({ catalog_key: '', quantity: 1 });
  };

  const submitReceive = async (event) => {
    event.preventDefault();
    const qty = storeParseQty(receiveForm.quantity, STORE_QTY_MIN, STORE_QTY_MAX);
    if (!receiveForm.catalog_key || qty == null) {
      toast.error('Choose a product and a quantity from 1 to 1,000,000.');
      return;
    }
    setBusy(true);
    try {
      await storeAPI.receive({
        ...storeCatalogPayload(receiveForm.catalog_key),
        quantity: qty,
        opening: Boolean(receiveForm.opening),
      });
      toast.success('Received into Store. Shop stock is unchanged.');
      setReceiveForm({ catalog_key: '', quantity: 1, opening: false });
      await refresh();
    } catch (error) {
      toast.error(apiError(error));
    } finally {
      setBusy(false);
    }
  };

  const submitAdjust = async (event) => {
    event.preventDefault();
    const qty = storeParseQty(Math.abs(Number(adjustForm.quantity)), STORE_QTY_MIN, STORE_QTY_MAX);
    const signed = Number(adjustForm.quantity);
    if (!adjustForm.catalog_key || qty == null || !Number.isFinite(signed) || signed === 0) {
      toast.error('Choose a product and a quantity that is not zero.');
      return;
    }
    setBusy(true);
    try {
      await storeAPI.adjust({
        ...storeCatalogPayload(adjustForm.catalog_key),
        quantity: Math.trunc(signed),
        notes: adjustForm.notes,
      });
      toast.success('Store quantity adjusted.');
      await refresh();
    } catch (error) {
      toast.error(apiError(error));
    } finally {
      setBusy(false);
    }
  };

  const submitDraft = async (kind) => {
    if (draftLines.length === 0) {
      toast.error('Add at least one product.');
      return;
    }
    setBusy(true);
    try {
      const payload = {
        lines: draftLines.map((row) => ({
          product_id: row.product_id,
          ...(row.variant_id ? { variant_id: row.variant_id } : {}),
          quantity: row.quantity,
        })),
      };
      let created;
      if (kind === 'request') created = await storeAPI.requestGoods(payload);
      if (kind === 'send') created = await storeAPI.send(payload);
      if (kind === 'return') created = await storeAPI.startReturn(payload);
      toast.success(
        kind === 'request'
          ? 'Shop request sent to Store.'
          : kind === 'send'
            ? 'Send started. Count the goods next.'
            : 'Return started. Count what is leaving the shop.'
      );
      setDraftLines([]);
      await refresh();
      if (created?.data) startCount(created.data);
    } catch (error) {
      toast.error(apiError(error));
    } finally {
      setBusy(false);
    }
  };

  const startCount = (doc) => {
    const next = {};
    (doc.lines || []).forEach((line) => {
      next[line.id] = {
        quantity: storeDefaultCount(line, doc.status),
        damaged_qty: line.damaged_qty || 0,
      };
    });
    setCounts(next);
    setActiveDoc(doc);
  };

  const countPayload = () => ({
    counts: Object.entries(counts).map(([lineId, row]) => ({
      line_id: Number(lineId),
      quantity: Number(row.quantity || 0),
      damaged_qty: Number(row.damaged_qty || 0),
    })),
  });

  const runPrimaryAction = async () => {
    if (!activeDoc) return;
    const step = storeNextStep(activeDoc, access);
    if (!step.canAct) return;
    if (step.needsCount) {
      const invalid = Object.values(counts).some((row) => {
        const qty = storeParseQty(row.quantity, STORE_COUNT_MIN, STORE_COUNT_MAX);
        const damaged = storeParseQty(row.damaged_qty ?? 0, STORE_COUNT_MIN, STORE_COUNT_MAX);
        return qty == null || damaged == null;
      });
      if (invalid) {
        toast.error('Enter a counted quantity from 0 to 1,000,000 on every line.');
        return;
      }
    }
    setBusy(true);
    try {
      if (step.key === 'send') {
        await storeAPI.storeCount(activeDoc.id, countPayload());
        await storeAPI.storeApprove(activeDoc.id);
        toast.success('Counted goods are on the way to the shop.');
      } else if (step.key === 'shop-receive') {
        await storeAPI.shopCount(activeDoc.id, countPayload());
        await storeAPI.shopConfirm(activeDoc.id);
        toast.success('Counted good units are now in shop stock.');
      } else if (step.key === 'return-out') {
        await storeAPI.shopCountOut(activeDoc.id, countPayload());
        await storeAPI.shopConfirmOut(activeDoc.id);
        toast.success('Return is on the way to Store.');
      } else if (step.key === 'return-in') {
        await storeAPI.storeCountIn(activeDoc.id, countPayload());
        await storeAPI.storeConfirmIn(activeDoc.id);
        toast.success('Store received the counted goods.');
      } else if (step.key === 'settle') {
        await storeAPI.settle(activeDoc.id, { notes: 'Settled' });
        toast.success('Difference closed.');
      }
      setActiveDoc(null);
      await refresh();
    } catch (error) {
      toast.error(apiError(error));
    } finally {
      setBusy(false);
    }
  };

  /**
   * Waiting documents for the current job. List buttons pause while a
   * document panel is open so only the panel confirm stays active.
   *
   * @param {object[]} docs - Transfers for this screen. Empty shows the
   *   empty state. Length is unbounded beyond the API list.
   * @param {string} emptyTitle - Heading when ``docs`` is empty.
   * @param {string} emptyDescription - Help text when ``docs`` is empty.
   * @returns {JSX.Element} List or empty state.
   */
  const renderDocList = (docs, emptyTitle, emptyDescription) => {
    if (docs.length === 0) {
      return <EmptyState title={emptyTitle} description={emptyDescription} />;
    }
    return (
      <div className="space-y-2">
        {docs.map((doc) => {
          const step = storeNextStep(doc, access);
          return (
            <Card key={doc.id}>
              <CardContent className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="font-medium">{storeLineSummary(doc)}</p>
                  <p className="text-sm text-muted-foreground">
                    {doc.number} · {storeKindLabel(doc.kind)} · {storeStatusLabel(doc.status)}
                  </p>
                </div>
                <Button
                  type="button"
                  onClick={() => startCount(doc)}
                  disabled={Boolean(activeDoc)}
                  data-testid={`store-doc-${doc.id}`}
                >
                  {step.canAct ? step.label : 'View'}
                </Button>
              </CardContent>
            </Card>
          );
        })}
      </div>
    );
  };

  const renderDraftBuilder = (kind, submitLabel) => (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <FilterField label="Product">
          <SearchableSelect
            value={lineForm.catalog_key}
            onChange={(e) => setLineForm((prev) => ({ ...prev, catalog_key: e.target.value }))}
            options={pickerOptions}
            placeholder="Search shop product"
          />
        </FilterField>
        <FilterField label="Quantity">
          <Input
            type="number"
            min={STORE_QTY_MIN}
            max={STORE_QTY_MAX}
            value={lineForm.quantity}
            onChange={(e) => setLineForm((prev) => ({ ...prev, quantity: e.target.value }))}
          />
        </FilterField>
        <Button type="button" variant="outline" onClick={addDraftLine}>
          Add product
        </Button>
      </div>
      {draftLines.length > 0 && (
        <ul className="space-y-1 text-sm">
          {draftLines.map((row) => (
            <li key={row.catalog_key} className="flex items-center justify-between rounded border px-2 py-1">
              <span>{row.label} × {row.quantity}</span>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setDraftLines((prev) => prev.filter((item) => item.catalog_key !== row.catalog_key))}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Button type="button" onClick={() => submitDraft(kind)} disabled={busy}>
        {submitLabel}
      </Button>
    </div>
  );

  if (loading) {
    return <PageLoading rows={8} showStats />;
  }

  const step = activeDoc ? storeNextStep(activeDoc, access) : null;
  const header = storeViewCopy(view);

  return (
    <PageShell>
      <PageHeader title={header.title} description={header.description}>
        {view !== 'home' && (
          <Button type="button" variant="outline" onClick={() => openView('home')}>
            Back to Store
          </Button>
        )}
      </PageHeader>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <SummaryCard
          icon={Warehouse}
          label="In Store"
          value={totals.store}
          tone="success"
          onClick={() => openView('stock')}
        />
        <SummaryCard
          icon={ArrowLeftRight}
          label="On the way"
          value={totals.transit}
          tone="warning"
          onClick={() => shopOn && openView('transit')}
        />
        <SummaryCard
          icon={Package}
          label="In the shop"
          value={totals.shop}
          onClick={() => openView('stock')}
        />
      </div>

      {view === 'home' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            {canReceive && (
              <button
                type="button"
                className="rounded-lg border bg-card p-4 text-left hover:border-primary/40"
                onClick={() => openView('receive')}
                data-testid="store-action-receive"
              >
                <Package className="mb-2 h-5 w-5 text-primary" />
                <p className="font-semibold">Receive goods</p>
                <p className="text-sm text-muted-foreground">New purchases go into Store first.</p>
              </button>
            )}
            {shopOn && canSend && (
              <button
                type="button"
                className="rounded-lg border bg-card p-4 text-left hover:border-primary/40"
                onClick={() => openView('send')}
                data-testid="store-action-send"
              >
                <ArrowLeftRight className="mb-2 h-5 w-5 text-primary" />
                <p className="font-semibold">Send to shop</p>
                <p className="text-sm text-muted-foreground">Count goods, then send them to the shop.</p>
              </button>
            )}
            {shopOn && canRequest && (
              <button
                type="button"
                className="rounded-lg border bg-card p-4 text-left hover:border-primary/40"
                onClick={() => openView('requests')}
                data-testid="store-action-request"
              >
                <ClipboardCheck className="mb-2 h-5 w-5 text-primary" />
                <p className="font-semibold">Ask Store for goods</p>
                <p className="text-sm text-muted-foreground">Shop asks Store to send stock.</p>
              </button>
            )}
            {shopOn && canReturn && (
              <button
                type="button"
                className="rounded-lg border bg-card p-4 text-left hover:border-primary/40"
                onClick={() => openView('returns')}
                data-testid="store-action-return"
              >
                <Scale className="mb-2 h-5 w-5 text-primary" />
                <p className="font-semibold">Return to Store</p>
                <p className="text-sm text-muted-foreground">Slow shop stock goes back to the warehouse.</p>
              </button>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={() => openView('stock')}>See stock</Button>
            {canReport && (
              <Button type="button" variant="outline" onClick={() => openView('reports')}>Store vs shop</Button>
            )}
          </div>

          <div>
            <h2 className="mb-2 text-base font-semibold">To do</h2>
            {renderDocList(
              todos,
              'Nothing waiting',
              'When goods need counting, sending, or receiving, they show up here.'
            )}
          </div>
        </div>
      )}

      {view === 'stock' && (
        <div className="space-y-3">
          <FilterBar>
            <FilterField label="Search">
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Name or SKU"
              />
            </FilterField>
            <Button type="button" variant="outline" onClick={loadStock}>Search</Button>
          </FilterBar>
          {canAdjust && (
            <div>
              <Button type="button" variant="outline" onClick={() => setShowAdjust((open) => !open)}>
                {showAdjust ? 'Hide count correction' : 'Correct a Store count'}
              </Button>
              {showAdjust && (
                <form onSubmit={submitAdjust} className="mt-2 flex flex-wrap items-end gap-2">
                  <FilterField label="Product">
                    <SearchableSelect
                      value={adjustForm.catalog_key}
                      onChange={(e) => setAdjustForm((prev) => ({ ...prev, catalog_key: e.target.value }))}
                      options={pickerOptions}
                      placeholder="Search shop product"
                    />
                  </FilterField>
                  <FilterField label="Add or remove">
                    <Input
                      type="number"
                      value={adjustForm.quantity}
                      onChange={(e) => setAdjustForm((prev) => ({ ...prev, quantity: e.target.value }))}
                    />
                  </FilterField>
                  <p className="text-xs text-muted-foreground">Use a minus to remove, for example -2.</p>
                  <Button type="submit" disabled={busy}>Save correction</Button>
                </form>
              )}
            </div>
          )}
          {stock.length === 0 ? (
            <EmptyState
              icon={Package}
              title="No shop products yet"
              description="Add products in Products first. Store uses those names and variants, then you receive goods into the warehouse."
            />
          ) : (
            <DataTable>
              <DataTableHeader>
                <DataTableHead>Product</DataTableHead>
                <DataTableHead>SKU</DataTableHead>
                <DataTableHead>In Store</DataTableHead>
                <DataTableHead>On the way</DataTableHead>
                <DataTableHead>In shop</DataTableHead>
              </DataTableHeader>
              <DataTableBody>
                {stock.map((row) => (
                  <DataTableRow key={`${row.product_id}-${row.variant_id || 0}`}>
                    <DataTableCell>
                      {row.name}{' '}
                      {row.low_store && <Badge variant="warning">Low store</Badge>}
                    </DataTableCell>
                    <DataTableCell>{row.sku}</DataTableCell>
                    <DataTableCell>{row.store_qty}</DataTableCell>
                    <DataTableCell>{row.in_transit}</DataTableCell>
                    <DataTableCell>{row.shop_qty}</DataTableCell>
                  </DataTableRow>
                ))}
              </DataTableBody>
            </DataTable>
          )}
        </div>
      )}

      {view === 'receive' && canReceive && (
        <form onSubmit={submitReceive} className="max-w-lg space-y-3">
          <FilterField label="Product">
            <SearchableSelect
              value={receiveForm.catalog_key}
              onChange={(e) => setReceiveForm((prev) => ({ ...prev, catalog_key: e.target.value }))}
              options={pickerOptions}
              placeholder="Search shop product"
            />
          </FilterField>
          <FilterField label="Quantity">
            <Input
              type="number"
              min={STORE_QTY_MIN}
              max={STORE_QTY_MAX}
              value={receiveForm.quantity}
              onChange={(e) => setReceiveForm((prev) => ({ ...prev, quantity: e.target.value }))}
            />
          </FilterField>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={receiveForm.opening}
              onChange={(e) => setReceiveForm((prev) => ({ ...prev, opening: e.target.checked }))}
            />
            <span>
              This is the first warehouse count
              <span className="mt-0.5 block text-muted-foreground">
                Tick this only when you are entering goods that were already in Store.
              </span>
            </span>
          </label>
          <Button type="submit" disabled={busy}>
            <Plus className="mr-1 h-4 w-4" /> Receive into Store
          </Button>
        </form>
      )}

      {view === 'receive' && !canReceive && (
        <EmptyState title="Receive is off" description="You need permission to receive goods into Store." />
      )}

      {view === 'requests' && shopOn && (
        <div className="space-y-4">
          {viewDocs.length > 0 && renderDocList(viewDocs, 'No open requests', 'Shop requests waiting for Store show here.')}
          {canRequest && (
            <div className="space-y-2">
              {viewDocs.length > 0 && <h2 className="text-base font-semibold">Ask for more goods</h2>}
              {renderDraftBuilder('request', 'Send request to Store')}
            </div>
          )}
          {viewDocs.length === 0 && renderDocList(viewDocs, 'No open requests', 'Shop requests waiting for Store show here.')}
        </div>
      )}

      {view === 'send' && shopOn && (
        <div className="space-y-4">
          {viewDocs.length > 0 && renderDocList(viewDocs, 'Nothing waiting to send', 'Counted sends leave Store and wait for the shop.')}
          {canSend && (
            <div className="space-y-2">
              {viewDocs.length > 0 && <h2 className="text-base font-semibold">Start another send</h2>}
              {renderDraftBuilder('send', 'Start send')}
            </div>
          )}
          {viewDocs.length === 0 && renderDocList(viewDocs, 'Nothing waiting to send', 'Counted sends leave Store and wait for the shop.')}
        </div>
      )}

      {view === 'transit' && shopOn && (
        renderDocList(viewDocs, 'Nothing on the way', 'Goods stay here until the other side counts them.')
      )}

      {view === 'shop-receive' && shopOn && (
        renderDocList(viewDocs, 'Nothing to count at the shop', 'When goods arrive, count them here.')
      )}

      {view === 'returns' && shopOn && (
        <div className="space-y-4">
          {viewDocs.length > 0 && renderDocList(viewDocs, 'No open returns', 'Returns wait here until Store counts them in.')}
          {canReturn && (
            <div className="space-y-2">
              {viewDocs.length > 0 && <h2 className="text-base font-semibold">Start another return</h2>}
              {renderDraftBuilder('return', 'Start return')}
            </div>
          )}
          {viewDocs.length === 0 && renderDocList(viewDocs, 'No open returns', 'Returns wait here until Store counts them in.')}
        </div>
      )}

      {view === 'reports' && (
        report ? (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
              <SummaryCard label="In Store" value={report.store_qty} />
              <SummaryCard label="In shop" value={report.shop_qty} />
              <SummaryCard label="On the way" value={report.in_transit} tone="warning" />
              <SummaryCard label="Requests waiting" value={report.requests_waiting} />
            </div>
            <p className="text-sm">Counts that do not match: {report.variance_open}</p>
            <DataTable>
              <DataTableHeader>
                <DataTableHead>Slow shop stock</DataTableHead>
                <DataTableHead>Shop</DataTableHead>
                <DataTableHead>Store</DataTableHead>
              </DataTableHeader>
              <DataTableBody>
                {(report.slow_shop_stock || []).map((row) => (
                  <DataTableRow key={`slow-${row.product_id}-${row.variant_id || 0}`}>
                    <DataTableCell>{row.name}</DataTableCell>
                    <DataTableCell>{row.shop_qty}</DataTableCell>
                    <DataTableCell>{row.store_qty}</DataTableCell>
                  </DataTableRow>
                ))}
              </DataTableBody>
            </DataTable>
          </div>
        ) : (
          <EmptyState title="Reports off" description="Turn on Store vs shop reports to see this comparison." />
        )
      )}

      {activeDoc && step && (
        <div className="slide-in-overlay" onClick={() => setActiveDoc(null)}>
          <div
            className="slide-in-panel"
            role="dialog"
            aria-labelledby="store-doc-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="slide-in-panel-header">
              <h2 id="store-doc-title">{storeKindLabel(activeDoc.kind)}</h2>
              <button type="button" onClick={() => setActiveDoc(null)} className="slide-in-panel-close">×</button>
            </div>
            <div className="slide-in-panel-body space-y-3">
              <p className="text-sm text-muted-foreground">
                {activeDoc.number} · {storeStatusLabel(activeDoc.status)}
              </p>
              <p className="text-sm">{step.hint}</p>
              {(activeDoc.lines || []).map((line) => (
                <div key={line.id} className="space-y-2 rounded border p-2">
                  <div className="font-medium">{line.product_name}</div>
                  <div className="text-sm text-muted-foreground">
                    Asked {line.requested_qty} · In Store {line.store_qty} · In shop {line.shop_qty}
                  </div>
                  {step.needsCount && step.canAct && (
                    <FilterField label="Counted quantity">
                      <Input
                        type="number"
                        min={STORE_COUNT_MIN}
                        max={STORE_COUNT_MAX}
                        value={counts[line.id]?.quantity ?? 0}
                        onChange={(e) => setCounts((prev) => ({
                          ...prev,
                          [line.id]: { ...(prev[line.id] || {}), quantity: e.target.value },
                        }))}
                      />
                    </FilterField>
                  )}
                  {step.needsDamaged && step.canAct && (
                    <FilterField label="Damaged">
                      <Input
                        type="number"
                        min={STORE_COUNT_MIN}
                        max={STORE_COUNT_MAX}
                        value={counts[line.id]?.damaged_qty ?? 0}
                        onChange={(e) => setCounts((prev) => ({
                          ...prev,
                          [line.id]: { ...(prev[line.id] || {}), damaged_qty: e.target.value },
                        }))}
                      />
                    </FilterField>
                  )}
                </div>
              ))}
              {step.canAct ? (
                <Button type="button" onClick={runPrimaryAction} disabled={busy} data-testid="store-primary-action">
                  {step.label}
                </Button>
              ) : (
                <p className="text-sm text-muted-foreground">You can view this document. Someone with the next permission finishes it.</p>
              )}
            </div>
          </div>
        </div>
      )}
    </PageShell>
  );
};

export default StoreWarehouse;
