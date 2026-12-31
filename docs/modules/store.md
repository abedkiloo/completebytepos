# store

## Purpose

Sellable warehouse module. **Store** holds goods before they reach the **Shop**. Shop stock stays the single sellable number already used by POS, field loads, Manage Stock, and checkpoints. Store is a second balance with its own ledger.

Existing shop, POS, field load, and Manage Stock stay unchanged while Store is off. The Store module is fail-closed: a missing settings row means Store is off.

## Agreed business rules

- Store is the warehouse. Shop is the selling floor.
- Current shop quantities stay as they are. Store is a second batch.
- New purchases land in the Store when the Store module is on.
- Shop POS sells only shop stock. Store stock is not sellable at the till.
- Shop staff can request goods. The Store can also send goods without a request.
- Store counts and approves before goods leave. Then stock is in transit.
- Shop counts what arrived and confirms counted good units. Only then does shop stock rise.
- Slow shop stock can return to Store with the same two-count flow.
- Variance (short, extra, damaged) stays open for a manager. It does not silently enter shop stock.
- Standalone Store is warehouse-only until Shop/sales is also on.

## Key models

| Model | Role |
|-------|------|
| `StoreStock` | On-hand qty per product/variant. `variant_key` 0 means no sizes. |
| `StoreMovement` | Store ledger: purchase, opening, dispatch, return_in, adjustment. |
| `StoreTransfer` | Numbered document: request, send, or return. |
| `StoreTransferLine` | Requested, store-counted, shop-counted, damaged. |

## Public entry points

- `StoreService.receive` / `adjust` / `list_stock` / `list_catalog` / `report`
- Store catalog is the shop catalog: names, SKUs, and variants. No dummy Store products.
- Transfer flow: `create_request` / `create_send` / `create_return`, then count, approve, confirm, settle
- HTTP: `/api/store/`
- When Store is on, `/api/inventory/purchase/` also lands in Store and leaves shop `stock_quantity` unchanged

## Bounds & invariants

- Receive/request qty 1–1_000_000. Adjust qty non-zero, ±1_000_000.
- Store approve cannot exceed store on-hand.
- Shop confirm uses counted good qty (`shop_counted_qty - damaged_qty`), not sent qty.
- Shop `stock_quantity` changes only on shop confirm (inbound) or shop confirm-out (return).
- Company total = store + in transit + shop.
- POS, field loads, and shop checkpoints keep using shop qty only.
- Store cost follows `inventory.hold_old_price_until_stock_finishes`. Remaining warehouse pieces keep `StoreStock.unit_cost` until Store quantity is 0. A waiting cost sits on `queued_cost`. New Store receives and shop intake of new quantity pick the waiting cost.

## Packaging

Catalog module `store`, default **off**. Features: `store_stock`, `store_receive`, `store_requests`, `store_dispatch`, `store_returns`, `store_reports`.

Permissions: `store.view`, `store.request`, `store.receive`, `store.count`, `store.confirm`, `store.adjust`, `store.manage`.

API + nav gated. Shop request/send/receive/return also require the sales module.

Web UI is one job at a time. Sidebar: Store (to-do home), Stock, Receive goods, Store vs shop. Home shows Receive / Send / Ask / Return cards and a to-do list. Each screen has its own title and one-line job. Waiting documents sit above “start another” on send, request, and return. Each document has one confirm that saves the count and finishes that step. While that panel is open, the list buttons pause. Old `?view=` links still open the matching job.

After deploy run:

```bash
python manage.py init_modules
python manage.py init_permissions
```

## Audit

Store mutations write `AuditLog` rows with `module='store'`.

## Gaps

- Bins, pallets, multi-warehouse routing, and customer dispatch from a standalone Store are out of scope.
- Mobile Store screens are not added yet. Record delivery still posts to `/inventory/purchase/`, which lands in Store when the module is on.
- Store has no separate product list. Names, SKUs, and size/colour variants come from the shop catalog (`GET /api/store/catalog/`). Add products in Products first.
