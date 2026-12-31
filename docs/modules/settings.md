# settings

## Purpose

System configuration hub: module on/off, granular features, typed per-module JSON knobs, singleton store prefs, tenants/branches, install bootstrap.

## Key models

| Model | Role |
|-------|------|
| `ModuleSettings` / `ModuleFeature` | Module enable + feature toggles |
| `ModuleSetting` | Typed JSON value per `(module, key)` |
| `StoreSettings` | Singleton `pk=1` store prefs (payments, receipt, maker-checker) |
| `Tenant` / `Branch` | Company / outlet |

## Public APIs

Prefix: `/api/settings/` — modules, module-features, tenants, branches, store-settings, per-module keys, setup-status, fresh-install.

## Bounds & invariants

- Missing module/feature config defaults **enabled**.
- `StoreSettings` forced to `pk=1`.
- At most one HQ branch per tenant.
- Maker-checker may turn sensitive PATCHes into `PendingChange` (202).

## Audit

Features/tenants/branches use audited mixin; module toggle/preset/store patches use `log_domain_event`.

## Packaging rule

Sold as **modules and packages**. Catalog truth: `settings/module_registry.py`.
Typed store knobs: `module_settings_registry.py`. Agent checklist:
`CompleteBytePOS/.cursor/skills/module-packaging/SKILL.md`.

- **Module** = SKU on/off (`ModuleSettings`).
- **ModuleFeature** = sellable capability inside a module.
- **ModuleSetting** = how this store runs an installed capability.
- Enforce on API + nav; missing rows default **enabled** (fail-open).
- Inventory setting `hold_old_price_until_stock_finishes` (default on) keeps old selling price and cost on pieces already in stock until that quantity finishes. The product confirm dialog states whether remaining stock keeps the current amounts or every remaining piece takes the new amounts.

## Gaps

- Dual config systems (`ModuleSettings` vs `ModuleSetting`) can drift.
- `fresh-install` / `setup-status` are unauthenticated — ops exposure risk.
- Legacy `ModuleFeature.MODULE_FEATURES` dict in models can lag the registry —
  seed from registry via `init_modules`.
