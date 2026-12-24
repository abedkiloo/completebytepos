/**
 * Warehouse Store screens: stock, receive, requests, send, transit, shop
 * receive, returns, and store vs shop reports.
 *
 * Uses the same PageShell, SummaryCard, and DataTable language as Manage Stock.
 * Shop POS still sells shop qty only. Store qty is a second balance.
 * Product names and variants come from the shop catalog. Store does not keep
 * dummy or warehouse-only products.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Package, Plus } from 'lucide-react';
import { storeAPI } from '../../services/api';
import { isModuleEnabledInSettings, readCachedModules } from '../../utils/moduleCache';
import { isModuleFeatureEnabled } from '../../utils/moduleFeatures';
import { hasPermission, getStoredAuth } from '../../utils/roleAccess';
import { storeCatalogKey, storeCatalogLabel, storeCatalogPayload } from '../../utils/storeCatalog';
import { toast } from '../../utils/toast';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Badge } from '../ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs';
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

const SHOP_VIEWS = new Set(['requests', 'send', 'transit', 'shop-receive', 'returns']);

function viewFromSearch(search) {
  const view = new URLSearchParams(search).get('view') || 'stock';
  return view;
}

function apiError(error) {
  return error?.response?.data?.error || error?.response?.data?.detail || 'Could not save that store action.';
}

const StoreWarehouse = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const { permissions } = getStoredAuth();
  const modules = readCachedModules();
  const shopOn = isModuleEnabledInSettings(modules, 'sales');
  const canReceive = hasPermission(permissions, 'store', 'receive') && isModuleFeatureEnabled('store', 'store_receive');
  const canCount = hasPermission(permissions, 'store', 'count');
  const canConfirm = hasPermission(permissions, 'store', 'confirm');
  const canRequest = hasPermission(permissions, 'store', 'request');
  const canAdjust = hasPermission(permissions, 'store', 'adjust');
  const canManage = hasPermission(permissions, 'store', 'manage');
  const canReport = isModuleFeatureEnabled('store', 'store_reports');

  const [view, setView] = useState(viewFromSearch(location.search));
  const [loading, setLoading] = useState(true);
  const [stock, setStock] = useState([]);
  const [search, setSearch] = useState('');
  const [transfers, setTransfers] = useState([]);
  const [report, setReport] = useState(null);
  const [catalog, setCatalog] = useState([]);
  const [receiveForm, setReceiveForm] = useState({ catalog_key: '', quantity: 1, opening: false, notes: '' });
  const [adjustForm, setAdjustForm] = useState({ catalog_key: '', quantity: 1, notes: '' });
  const [lineForm, setLineForm] = useState({ catalog_key: '', quantity: 1, notes: '' });
  const [activeDoc, setActiveDoc] = useState(null);
  const [counts, setCounts] = useState({});

  useEffect(() => {
    const next = viewFromSearch(location.search);
    if (!shopOn && SHOP_VIEWS.has(next)) {
      setView('stock');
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

  const openView = (next) => {
    navigate(next === 'stock' ? '/store' : `/store?view=${next}`);
  };

  const refresh = async () => {
    await Promise.all([loadStock(), loadTransfers(), loadReport()]);
    const catalogRes = await storeAPI.catalog({ page_size: 200 });
    setCatalog(catalogRes.data.results || catalogRes.data || []);
  };

  const catalogOptions = catalog.map((row) => ({
    key: storeCatalogKey(row.product_id, row.variant_id),
    label: storeCatalogLabel(row),
  }));

  const submitReceive = async (event) => {
    event.preventDefault();
    try {
      await storeAPI.receive({
        ...storeCatalogPayload(receiveForm.catalog_key),
        quantity: Number(receiveForm.quantity),
        opening: Boolean(receiveForm.opening),
        notes: receiveForm.notes,
      });
      toast.success('Received into Store. Shop stock is unchanged.');
      await refresh();
    } catch (error) {
      toast.error(apiError(error));
    }
  };

  const submitAdjust = async (event) => {
    event.preventDefault();
    try {
      await storeAPI.adjust({
        ...storeCatalogPayload(adjustForm.catalog_key),
        quantity: Number(adjustForm.quantity),
        notes: adjustForm.notes,
      });
      toast.success('Store quantity adjusted.');
      await refresh();
    } catch (error) {
      toast.error(apiError(error));
    }
  };

  const submitLines = async (kind) => {
    const payload = {
      notes: lineForm.notes,
      lines: [{ ...storeCatalogPayload(lineForm.catalog_key), quantity: Number(lineForm.quantity) }],
    };
    try {
      if (kind === 'request') await storeAPI.requestGoods(payload);
      if (kind === 'send') await storeAPI.send(payload);
      if (kind === 'return') await storeAPI.startReturn(payload);
      toast.success('Document created.');
      setActiveDoc(null);
      await refresh();
    } catch (error) {
      toast.error(apiError(error));
    }
  };

  const startCount = (doc) => {
    const next = {};
    (doc.lines || []).forEach((line) => {
      next[line.id] = {
        quantity: line.store_counted_qty || line.requested_qty || 0,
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

  const runDocAction = async (fn, success) => {
    try {
      await fn();
      toast.success(success);
      setActiveDoc(null);
      await refresh();
    } catch (error) {
      toast.error(apiError(error));
    }
  };

  const filteredTransfers = transfers.filter((doc) => {
    if (view === 'requests') return doc.kind === 'request' || doc.status === 'requested';
    if (view === 'send') return ['draft', 'requested', 'store_counted'].includes(doc.status);
    if (view === 'transit') return ['in_transit', 'return_in_transit', 'shop_counted', 'store_counted_in'].includes(doc.status);
    if (view === 'shop-receive') return ['in_transit', 'shop_counted'].includes(doc.status);
    if (view === 'returns') return doc.kind === 'return';
    return true;
  });

  if (loading) {
    return <PageLoading rows={8} showStats />;
  }

  return (
    <PageShell>
      <PageHeader
        title="Store"
        description="Warehouse stock before goods reach the shop. Products, names, and variants come from the shop catalog. POS still sells shop stock only."
      />

      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
        <SummaryCard label="Store qty" value={totals.store} tone="success" />
        <SummaryCard label="Shop qty" value={totals.shop} />
        <SummaryCard label="In transit" value={totals.transit} tone="warning" />
        <SummaryCard label="Low store lines" value={totals.low} tone="destructive" />
      </div>

      <Tabs value={view} onValueChange={openView}>
        <TabsList>
          <TabsTrigger value="stock">Store stock</TabsTrigger>
          {canReceive && <TabsTrigger value="receive">Receive</TabsTrigger>}
          {shopOn && <TabsTrigger value="requests">Requests</TabsTrigger>}
          {shopOn && canCount && <TabsTrigger value="send">Send</TabsTrigger>}
          {shopOn && <TabsTrigger value="transit">In transit</TabsTrigger>}
          {shopOn && canConfirm && <TabsTrigger value="shop-receive">Shop receive</TabsTrigger>}
          {shopOn && canConfirm && <TabsTrigger value="returns">Returns</TabsTrigger>}
          {canReport && <TabsTrigger value="reports">Reports</TabsTrigger>}
        </TabsList>

        <TabsContent value="stock">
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
            <form onSubmit={submitAdjust} className="flex flex-wrap gap-2 items-end mb-3">
              <FilterField label="Adjust product">
                <select
                  className="border rounded px-2 py-1"
                  value={adjustForm.catalog_key}
                  onChange={(e) => setAdjustForm((prev) => ({ ...prev, catalog_key: e.target.value }))}
                  required
                >
                  <option value="">Choose shop product</option>
                  {catalogOptions.map((row) => (
                    <option key={row.key} value={row.key}>{row.label}</option>
                  ))}
                </select>
              </FilterField>
              <FilterField label="Signed qty">
                <Input
                  type="number"
                  value={adjustForm.quantity}
                  onChange={(e) => setAdjustForm((prev) => ({ ...prev, quantity: e.target.value }))}
                />
              </FilterField>
              <Button type="submit">Adjust store</Button>
            </form>
          )}
          {stock.length === 0 ? (
            <EmptyState icon={Package} title="No shop products yet" description="Add products in Products first. Store uses those names and variants, then you receive goods into the warehouse." />
          ) : (
            <DataTable>
              <DataTableHeader>
                <DataTableHead>Product</DataTableHead>
                <DataTableHead>SKU</DataTableHead>
                <DataTableHead>Store</DataTableHead>
                <DataTableHead>In transit</DataTableHead>
                <DataTableHead>Shop</DataTableHead>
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
        </TabsContent>

        <TabsContent value="receive">
          <form onSubmit={submitReceive} className="space-y-3 max-w-lg">
            <FilterField label="Product">
              <select
                className="border rounded px-2 py-1 w-full"
                value={receiveForm.catalog_key}
                onChange={(e) => setReceiveForm((prev) => ({ ...prev, catalog_key: e.target.value }))}
                required
              >
                <option value="">Choose shop product</option>
                {catalogOptions.map((row) => (
                  <option key={row.key} value={row.key}>{row.label}</option>
                ))}
              </select>
            </FilterField>
            <FilterField label="Quantity">
              <Input
                type="number"
                min="1"
                value={receiveForm.quantity}
                onChange={(e) => setReceiveForm((prev) => ({ ...prev, quantity: e.target.value }))}
              />
            </FilterField>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={receiveForm.opening}
                onChange={(e) => setReceiveForm((prev) => ({ ...prev, opening: e.target.checked }))}
              />
              Opening count
            </label>
            <Button type="submit"><Plus className="w-4 h-4 mr-1" /> Receive into store</Button>
          </form>
        </TabsContent>

        {['requests', 'send', 'transit', 'shop-receive', 'returns'].map((tab) => (
          <TabsContent key={tab} value={tab}>
            {(tab === 'requests' && canRequest) || (tab === 'send' && canCount) || (tab === 'returns' && canConfirm) ? (
              <div className="flex flex-wrap gap-2 items-end mb-3">
                <FilterField label="Product">
                  <select
                    className="border rounded px-2 py-1"
                    value={lineForm.catalog_key}
                    onChange={(e) => setLineForm((prev) => ({ ...prev, catalog_key: e.target.value }))}
                  >
                    <option value="">Choose shop product</option>
                    {catalogOptions.map((row) => (
                      <option key={row.key} value={row.key}>{row.label}</option>
                    ))}
                  </select>
                </FilterField>
                <FilterField label="Qty">
                  <Input
                    type="number"
                    min="1"
                    value={lineForm.quantity}
                    onChange={(e) => setLineForm((prev) => ({ ...prev, quantity: e.target.value }))}
                  />
                </FilterField>
                {tab === 'requests' && <Button type="button" onClick={() => submitLines('request')}>Request goods</Button>}
                {tab === 'send' && <Button type="button" onClick={() => submitLines('send')}>Send from store</Button>}
                {tab === 'returns' && <Button type="button" onClick={() => submitLines('return')}>Return to store</Button>}
              </div>
            ) : null}

            {filteredTransfers.length === 0 ? (
              <EmptyState title="No documents" description="Nothing in this list yet." />
            ) : (
              <DataTable>
                <DataTableHeader>
                  <DataTableHead>Number</DataTableHead>
                  <DataTableHead>Kind</DataTableHead>
                  <DataTableHead>Status</DataTableHead>
                  <DataTableHead>Action</DataTableHead>
                </DataTableHeader>
                <DataTableBody>
                  {filteredTransfers.map((doc) => (
                    <DataTableRow key={doc.id}>
                      <DataTableCell>{doc.number}</DataTableCell>
                      <DataTableCell>{doc.kind}</DataTableCell>
                      <DataTableCell><Badge variant="secondary">{doc.status}</Badge></DataTableCell>
                      <DataTableCell>
                        <Button type="button" variant="outline" onClick={() => startCount(doc)}>Open</Button>
                      </DataTableCell>
                    </DataTableRow>
                  ))}
                </DataTableBody>
              </DataTable>
            )}
          </TabsContent>
        ))}

        <TabsContent value="reports">
          {report ? (
            <div className="space-y-3">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                <SummaryCard label="Store" value={report.store_qty} />
                <SummaryCard label="Shop" value={report.shop_qty} />
                <SummaryCard label="In transit" value={report.in_transit} tone="warning" />
                <SummaryCard label="Requests waiting" value={report.requests_waiting} />
              </div>
              <p className="text-sm">Open variance documents: {report.variance_open}</p>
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
          )}
        </TabsContent>
      </Tabs>

      {activeDoc && (
        <div className="slide-in-overlay" onClick={() => setActiveDoc(null)}>
          <div className="slide-in-panel" onClick={(e) => e.stopPropagation()}>
            <div className="slide-in-panel-header">
              <h2>{activeDoc.number} · {activeDoc.status}</h2>
              <button type="button" onClick={() => setActiveDoc(null)} className="slide-in-panel-close">×</button>
            </div>
            <div className="slide-in-panel-body space-y-3">
              {(activeDoc.lines || []).map((line) => (
                <div key={line.id} className="border rounded p-2 space-y-1">
                  <div className="font-medium">{line.product_name}</div>
                  <div className="text-sm">Requested {line.requested_qty} · Store on hand {line.store_qty} · Shop {line.shop_qty}</div>
                  <FilterField label="Counted qty">
                    <Input
                      type="number"
                      min="0"
                      value={counts[line.id]?.quantity ?? 0}
                      onChange={(e) => setCounts((prev) => ({
                        ...prev,
                        [line.id]: { ...(prev[line.id] || {}), quantity: e.target.value },
                      }))}
                    />
                  </FilterField>
                  {(activeDoc.status === 'in_transit' || activeDoc.status === 'shop_counted' || activeDoc.kind === 'return') && (
                    <FilterField label="Damaged">
                      <Input
                        type="number"
                        min="0"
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
              <div className="flex flex-wrap gap-2">
                {canCount && ['requested', 'draft', 'store_counted'].includes(activeDoc.status) && (
                  <>
                    <Button type="button" onClick={() => runDocAction(() => storeAPI.storeCount(activeDoc.id, countPayload()), 'Store count saved.')}>Save store count</Button>
                    <Button type="button" onClick={() => runDocAction(() => storeAPI.storeApprove(activeDoc.id), 'Approved. Goods are in transit.')}>Count and approve</Button>
                  </>
                )}
                {canConfirm && ['in_transit', 'shop_counted'].includes(activeDoc.status) && activeDoc.kind !== 'return' && (
                  <>
                    <Button type="button" onClick={() => runDocAction(() => storeAPI.shopCount(activeDoc.id, countPayload()), 'Shop count saved.')}>Save shop count</Button>
                    <Button type="button" onClick={() => runDocAction(() => storeAPI.shopConfirm(activeDoc.id), 'Shop confirmed counted goods.')}>Confirm shop receive</Button>
                  </>
                )}
                {canConfirm && ['return_draft', 'shop_counted_out'].includes(activeDoc.status) && (
                  <>
                    <Button type="button" onClick={() => runDocAction(() => storeAPI.shopCountOut(activeDoc.id, countPayload()), 'Shop count-out saved.')}>Save shop count out</Button>
                    <Button type="button" onClick={() => runDocAction(() => storeAPI.shopConfirmOut(activeDoc.id), 'Return is in transit.')}>Confirm shop count out</Button>
                  </>
                )}
                {canCount && ['return_in_transit', 'store_counted_in'].includes(activeDoc.status) && (
                  <>
                    <Button type="button" onClick={() => runDocAction(() => storeAPI.storeCountIn(activeDoc.id, countPayload()), 'Store count-in saved.')}>Save store count in</Button>
                    <Button type="button" onClick={() => runDocAction(() => storeAPI.storeConfirmIn(activeDoc.id), 'Store confirmed the return.')}>Confirm store receive</Button>
                  </>
                )}
                {canManage && activeDoc.status === 'variance_open' && (
                  <Button type="button" onClick={() => runDocAction(() => storeAPI.settle(activeDoc.id, { notes: 'Settled' }), 'Variance closed.')}>Settle variance</Button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </PageShell>
  );
};

export default StoreWarehouse;
