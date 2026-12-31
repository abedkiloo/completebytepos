# products

## Purpose

Product catalog: categories, sizes/colors, units, products, and variants. Owns sellable qty/price/cost helpers and role-based field stripping. **Stock deltas belong in inventory/sales**, not ad-hoc catalog edits (except permitted stock fields).

## Key models

| Model | Role |
|-------|------|
| `Category` | Tree (parent/child) |
| `Size` / `Color` / `UnitOfMeasure` | Variant dimensions / units |
| `Product` | SKU/barcode, price/cost, stock, tax |
| `ProductVariant` | Size×color row with own sku/price/cost/stock |

## Public entry points

- `ProductService` / `ProductVariantService` create/update/bulk/CSV
- `sellable_stock_quantity` / `sellable_unit_price` / `build_variant_sku`
- HTTP: `/api/products/` (products, categories, sizes, colors, units, variants)

## Bounds & invariants

- Create product + variants in **one** `transaction.atomic()`.
- Duplicate product **names** → 400. SKU/barcode unique.
- Stock/price/cost ≥ 0 (DB check on stock).
- Cost, margin, profit, and stock value are returned only to an admin or super admin, or to a role with `products.view_cost` or `reports.profit` checked. A supplier phone on the product is returned only to management.
- Variant parents: sellable stock is variant-level for POS.
- Selling price and cost can be edited without changing stock. `queued_price` / `queued_cost` hold the next amounts while `inventory.hold_old_price_until_stock_finishes` is on and quantity remains. The product confirm dialog states whether remaining pieces keep the current amounts or every remaining piece takes the new amounts. Cost fields, including `queued_cost`, stay hidden from roles that cannot see cost.
- Hard delete blocked if stock/history/sales usage exists.

## Audit

Catalog ViewSets use `AuditedModelViewSetMixin`. Single-product writes also use `log_product_write`.

## Gaps

- Bulk activate/deactivate/CSV import may not emit per-row audit events.
- Legacy `supplier_name` coexists with supplier FK.
