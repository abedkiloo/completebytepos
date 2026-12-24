"""
Canonical module catalog for CompleteByte POS.

Single source of truth for:
  - init_modules (seed DB rows)
  - API catalog grouping (Module Settings UI)
  - Install presets (fresh setup + wizard)
  - Nav / feature documentation

Domains group modules by business capability — not by DB table names.
"""

from __future__ import annotations

from typing import Any

# ---------------------------------------------------------------------------
# Domains (top-level classification)
# ---------------------------------------------------------------------------

DOMAINS: list[dict[str, Any]] = [
    {
        'id': 'commerce',
        'label': 'Sell & serve',
        'description': 'Checkout, customers, and invoicing.',
        'sort_order': 10,
    },
    {
        'id': 'catalog',
        'label': 'Catalog & buying',
        'description': 'Products, labels, and suppliers.',
        'sort_order': 20,
    },
    {
        'id': 'inventory',
        'label': 'Stock & warehouse',
        'description': 'Quantities, movements, and replenishment.',
        'sort_order': 30,
    },
    {
        'id': 'finance',
        'label': 'Money & accounting',
        'description': 'Expenses, income, banks, and books.',
        'sort_order': 40,
    },
    {
        'id': 'insights',
        'label': 'Insights',
        'description': 'Reports and business analytics.',
        'sort_order': 50,
    },
    {
        'id': 'people',
        'label': 'People',
        'description': 'Staff records and target delivery.',
        'sort_order': 60,
    },
    {
        'id': 'platform',
        'label': 'Platform',
        'description': 'Users, roles, branches, and system toggles.',
        'sort_order': 70,
    },
]

DOMAIN_BY_ID = {d['id']: d for d in DOMAINS}

# Modules folded under a parent in the UI (legacy duplicate rows in DB).
ROLLUP_UNDER: dict[str, str] = {
    'balance_sheet': 'accounting',
    'trial_balance': 'accounting',
    'cash_flow': 'accounting',
    'account_statement': 'accounting',
}

# ---------------------------------------------------------------------------
# Module definitions
# ---------------------------------------------------------------------------

def _f(key, name, description='', order=0, enabled=True):
    return {
        'key': key,
        'name': name,
        'description': description,
        'order': order,
        'enabled_by_default': enabled,
    }


MODULE_DEFINITIONS: list[dict[str, Any]] = [
    # --- Commerce ---
    {
        'module_name': 'sales',
        'domain': 'commerce',
        'display_name': 'Sales',
        'description': 'Point of sale, billing desk, and sales history.',
        'default_enabled': True,
        'sort_order': 10,
        'features': [
            _f('pos', 'Retail POS', 'Fast walk-in checkout.', 1),
            _f('billing_pos', 'Terminal POS', 'Invoices, credit, and held carts.', 2),
            _f('normal_sale', 'Normal sale', 'Full sale with delivery fields.', 3, enabled=False),
            _f('sales_history', 'Sales history', 'Search past transactions.', 4),
            _f(
                'history_export',
                'Sales history export',
                'PDF / Excel / CSV download of sales with goods sold (package add-on).',
                5,
            ),
            _f('receipt_printing', 'Receipt printing', 'Print or reprint receipts.', 6),
            _f(
                'daily_sales',
                'Daily sales tracker',
                'Day-by-day paid vs debt tracker. Toggle off in Module Settings without rebuilding apps.',
                7,
            ),
            _f(
                'late_sale_sms',
                'Late sale SMS opt-in',
                'Allow cashier to send customer SMS when recording a past (backfill) sale.',
                8,
            ),
            _f(
                'camera_barcode_scan',
                'Phone camera barcode scan',
                'Open the phone camera on Retail POS to scan barcodes into the cart '
                '(package add-on; Bluetooth HID guns still work via the search box).',
                9,
            ),
            _f(
                'payments_trail_export',
                'Payments trail Excel',
                'Download Excel of money-in for a day or date range '
                '(sale tender, invoice payments, debt collections).',
                10,
            ),
            _f(
                'transfer_sale_customer',
                'Move a sale to the right customer',
                'An admin can move one completed sale onto the customer it was for. '
                'Payments stay where they were keyed.',
                12,
            ),
            _f(
                'transfer_sale_staff',
                'Move a sale to another salesperson',
                'An admin can move one completed sale from one salesperson to another. '
                'The customer, the amount, and the stock stay. Commission follows the new person.',
                13,
            ),
            _f(
                'field_load',
                'Field loads',
                'Selectable sales feature, on by default. A sales person writes the '
                'products they are taking. A manager approves before shop stock leaves. '
                'Turn off to hide Field loads on the web and the phone.',
                11,
            ),
        ],
    },
    {
        'module_name': 'daily_notes',
        'domain': 'commerce',
        'display_name': 'Daily notes',
        'description': 'Staff day journals — sales and managers log notes; returned-sale tasks.',
        'default_enabled': True,
        'sort_order': 15,
        'features': [
            _f('note_management', 'Daily journal', 'Create and browse dated staff notes.', 1),
            _f('daily_tasks', 'Daily tasks', 'Standalone day tasks alongside notes.', 2),
            _f('checklists', 'Note checklists', 'Optional checklist rows on notes.', 3),
            _f(
                'note_priority',
                'Priority levels',
                'Highest / medium / less icons and colours on notes and tasks.',
                4,
            ),
            _f('sticky_notes', 'Must-tick notes', 'Blocking sticky notes for assignees.', 5),
            _f(
                'note_review',
                'Ask someone to review',
                'On a finished note, tag a colleague to look at it and leave feedback.',
                6,
            ),
        ],
    },
    {
        'module_name': 'customers',
        'domain': 'commerce',
        'display_name': 'Customers',
        'description': 'CRM, balances, and walk-in profiles.',
        'default_enabled': True,
        'sort_order': 20,
        'features': [
            _f('customer_management', 'Customer records', '', 1),
            _f('customer_history', 'Purchase history', '', 2),
            _f('customer_reports', 'Customer reports', '', 3, enabled=False),
            _f(
                'location_filters',
                'Kenya location filters',
                'County / sub-county / ward filters and invalid-location cleanup.',
                4,
            ),
            _f(
                'collection_payer_details',
                'Collection payer details',
                'Require who paid (name + phone) on debt collections, and mark '
                'M-Pesa codes as till or bank so payments can be filtered.',
                5,
            ),
            _f(
                'call_book',
                'Weekly call book',
                'Monday–Friday phone book by ward. Shared across staff. '
                'Called this week resets each Monday.',
                6,
            ),
            _f(
                'transfer_customer_on_collection',
                'Move a repayment to the right customer',
                'An admin can move a posted debt repayment, and the sales it paid, '
                'onto the customer who actually paid.',
                7,
            ),
        ],
    },
    {
        'module_name': 'invoicing',
        'domain': 'commerce',
        'display_name': 'Invoicing',
        'description': 'Formal invoices and payment plans.',
        'default_enabled': False,
        'sort_order': 30,
        'features': [
            _f('invoice_creation', 'Create invoices', '', 1),
            _f('invoice_tracking', 'Track status', '', 2),
            _f('payment_tracking', 'Record payments', '', 3),
            _f('partial_payments', 'Partial payments', '', 4),
            _f('invoice_reports', 'Invoice reports', '', 5, enabled=False),
        ],
    },
    # --- Catalog ---
    {
        'module_name': 'products',
        'domain': 'catalog',
        'display_name': 'Products',
        'description': 'SKU catalog, pricing, and categories.',
        'default_enabled': True,
        'sort_order': 10,
        'features': [
            _f('barcode_printing', 'Barcode printing', '', 1),
            _f('qr_printing', 'QR printing', '', 2, enabled=False),
            _f('product_variants', 'Variants (size/color)', '', 3, enabled=False),
            _f('product_images', 'Product images', '', 4),
            _f('bulk_operations', 'Bulk actions', '', 5),
            _f('csv_import_export', 'CSV import/export', '', 6),
        ],
    },
    {
        'module_name': 'barcodes',
        'domain': 'catalog',
        'display_name': 'Barcodes & labels',
        'description': 'Generate and print product labels.',
        'default_enabled': False,
        'sort_order': 20,
        'features': [
            _f('barcode_generation', 'Barcodes', '', 1),
            _f('qr_generation', 'QR codes', '', 2),
            _f('label_printing', 'Label printing', '', 3),
            _f('bulk_generation', 'Bulk generation', '', 4),
        ],
    },
    {
        'module_name': 'suppliers',
        'domain': 'catalog',
        'display_name': 'Suppliers',
        'description': 'Vendors and purchase relationships.',
        'default_enabled': False,
        'sort_order': 30,
        'features': [
            _f('supplier_management', 'Supplier records', '', 1),
            _f('supplier_products', 'Supplier products', '', 2, enabled=False),
            _f('supplier_reports', 'Supplier reports', '', 3, enabled=False),
        ],
    },
    # --- Inventory ---
    {
        'module_name': 'inventory',
        'domain': 'inventory',
        'display_name': 'Inventory',
        'description': 'Stock levels, movements, and alerts.',
        'default_enabled': True,
        'sort_order': 10,
        'features': [
            _f('stock_adjustments', 'Adjustments', '', 1),
            _f('stock_transfers', 'Transfers', '', 2),
            _f('low_stock_alerts', 'Low stock alerts', '', 3),
            _f('reorder_points', 'Reorder points', '', 4, enabled=False),
            _f('inventory_reports', 'Inventory reports', '', 5),
        ],
    },
    {
        'module_name': 'stock',
        'domain': 'inventory',
        'display_name': 'Stock operations',
        'description': 'Operational stock screens in the menu.',
        'default_enabled': True,
        'sort_order': 20,
        'features': [
            _f('manage_stock', 'Manage stock', '', 1),
            _f('stock_adjustments', 'Adjustments', '', 2),
            _f('stock_transfers', 'Transfers', '', 3),
            _f('stock_reports', 'Stock reports', '', 4),
            _f('low_stock_alerts', 'Low stock alerts', '', 5),
        ],
    },
    {
        'module_name': 'store',
        'domain': 'inventory',
        'display_name': 'Store',
        'description': 'Warehouse stock held before goods reach the shop.',
        'default_enabled': False,
        'sort_order': 30,
        'features': [
            _f('store_stock', 'Store stock', '', 1),
            _f('store_receive', 'Receive into store', '', 2),
            _f('store_requests', 'Shop requests', '', 3),
            _f('store_dispatch', 'Send from store', '', 4),
            _f('store_returns', 'Return to store', '', 5),
            _f('store_reports', 'Store vs shop reports', '', 6),
        ],
    },
    # --- Finance ---
    {
        'module_name': 'expenses',
        'domain': 'finance',
        'display_name': 'Expenses',
        'description': 'Track money going out.',
        'default_enabled': False,
        'sort_order': 10,
        'features': [
            _f(
                'employee_claims',
                'Employee expense claims',
                'A staff member claims money they spent. A manager accepts first; '
                'an admin or super admin must then approve before it counts as an expense.',
                1,
            ),
        ],
    },
    {
        'module_name': 'income',
        'domain': 'finance',
        'display_name': 'Income',
        'description': 'Non-POS revenue streams.',
        'default_enabled': False,
        'sort_order': 20,
        'features': [],
    },
    {
        'module_name': 'bank_accounts',
        'domain': 'finance',
        'display_name': 'Bank accounts',
        'description': 'Cash and bank balances.',
        'default_enabled': False,
        'sort_order': 30,
        'features': [],
    },
    {
        'module_name': 'money_transfer',
        'domain': 'finance',
        'display_name': 'Transfers',
        'description': 'Move funds between accounts.',
        'default_enabled': False,
        'sort_order': 40,
        'features': [],
    },
    {
        'module_name': 'accounting',
        'domain': 'finance',
        'display_name': 'Accounting',
        'description': 'Chart of accounts, journals, and financial statements.',
        'default_enabled': False,
        'sort_order': 50,
        'features': [
            _f('chart_of_accounts', 'Chart of accounts', '', 1),
            _f('journal_entries', 'Journal entries', '', 2),
            _f('balance_sheet', 'Balance sheet', '', 3),
            _f('income_statement', 'Income statement (P&L)', '', 4),
            _f('trial_balance', 'Trial balance', '', 5),
            _f('general_ledger', 'General ledger', '', 6),
        ],
    },
    # Legacy standalone accounting report modules (kept for DB compat; hidden by preset)
    {
        'module_name': 'balance_sheet',
        'domain': 'finance',
        'display_name': 'Balance sheet (legacy)',
        'description': 'Use Accounting module instead.',
        'default_enabled': False,
        'sort_order': 901,
        'rollup_under': 'accounting',
        'features': [],
    },
    {
        'module_name': 'trial_balance',
        'domain': 'finance',
        'display_name': 'Trial balance (legacy)',
        'description': 'Use Accounting module instead.',
        'default_enabled': False,
        'sort_order': 902,
        'rollup_under': 'accounting',
        'features': [],
    },
    {
        'module_name': 'cash_flow',
        'domain': 'finance',
        'display_name': 'Cash flow (legacy)',
        'description': 'Use Accounting module instead.',
        'default_enabled': False,
        'sort_order': 903,
        'rollup_under': 'accounting',
        'features': [],
    },
    {
        'module_name': 'account_statement',
        'domain': 'finance',
        'display_name': 'Account statement (legacy)',
        'description': 'Use Accounting module instead.',
        'default_enabled': False,
        'sort_order': 904,
        'rollup_under': 'accounting',
        'features': [],
    },
    # --- Insights ---
    {
        'module_name': 'reports',
        'domain': 'insights',
        'display_name': 'Reports',
        'description': 'Sales, product, and inventory analytics.',
        'default_enabled': False,
        'sort_order': 10,
        'features': [
            _f('sales_reports', 'Sales reports', '', 1),
            _f('product_reports', 'Product reports', '', 2),
            _f(
                'product_trends',
                'Product trends',
                'Multi-SKU compare, any end month/quarter, purchase cues, and sold vs received charts.',
                3,
            ),
            _f(
                'product_profitability',
                'Product profitability',
                'Rank goods by total or average gross profit per unit and margin %.',
                4,
            ),
            _f('inventory_reports', 'Inventory reports', '', 5),
            _f('financial_reports', 'Financial reports', '', 6),
            _f(
                'trading_profit',
                'Trading profit & COGS',
                'Trading profit desk, COGS drill-down, and COGS Excel export.',
                7,
            ),
            _f(
                'payroll_in_trading_profit',
                'Payroll salaries in trading profit',
                'Subtract locked (approved) payroll run gross totals from trading profit.',
                8,
            ),
        ],
    },
    # --- People ---
    {
        'module_name': 'employees',
        'domain': 'people',
        'display_name': 'Employees',
        'description': 'Staff records (optional).',
        'default_enabled': False,
        'sort_order': 10,
        'features': [
            _f('employee_management', 'Employee records', '', 1),
            _f('employee_reports', 'Reports', '', 2, enabled=False),
            _f(
                'leave_requests',
                'Leave requests',
                'One-day leave and sick day. A manager decides for staff. '
                'Directors decide for a manager. The result is sent to the '
                'employee and the directors.',
                3,
            ),
        ],
    },
    {
        'module_name': 'appraisals',
        'domain': 'people',
        'display_name': 'Target delivery',
        'description': '5-star daily target and customer follow-up tips for sales staff.',
        'default_enabled': True,
        'sort_order': 20,
        'features': [
            _f('progress', 'Progress bars', 'Daily, monthly, and annual goal tracking.', 1),
            _f('greeting', 'Login greeting', 'Show progress when there are no sticky notes.', 2),
            _f(
                'monthly_bonus',
                'Monthly bonus ladder',
                '4★+ cash bonus (KES 2,000 base) up to KES 10,000, editable per role.',
                3,
            ),
            _f('daily_tips', 'Daily sales tips', 'Short rotating coaching tips on progress screens.', 4),
        ],
    },
    {
        'module_name': 'payroll',
        'domain': 'people',
        'display_name': 'Payroll & payslips',
        'description': 'Monthly payroll runs, pay components, and employee payslips (sync only).',
        'default_enabled': False,
        'sort_order': 30,
        'features': [
            _f('payroll_runs', 'Payroll runs', 'Create, calculate, submit, and lock monthly runs.', 1),
            _f('pay_components', 'Pay components', 'Earnings and deductions library.', 2),
            _f('payslips', 'Payslips', 'PDF payslips with store letterhead.', 3),
            _f('self_service', 'Employee self-service', 'Staff can download their locked payslips.', 4),
            _f(
                'appraisal_bonus',
                'Appraisal bonus sync',
                'Pull target-delivery bonus into earnings at calculate time.',
                5,
            ),
            _f(
                'sales_commission',
                'Sales commission',
                'Field sales commission on payslips from net field sales × rate '
                '(role template general, Staff pay per person).',
                6,
            ),
            _f(
                'statutory',
                'Statutory deductions',
                'PAYE / NSSF / SHIF — off by default until configured.',
                7,
                enabled=False,
            ),
            _f(
                'mid_join_proration',
                'Mid-join salary proration',
                'Prorate basic when an employee joins mid-month '
                '(month counts as at least 4 weeks / 28 days).',
                8,
            ),
        ],
    },
    # --- Platform ---
    {
        'module_name': 'settings',
        'domain': 'platform',
        'display_name': 'System settings',
        'description': 'Users, roles, modules, and branches.',
        'default_enabled': True,
        'sort_order': 10,
        'features': [
            _f('user_management', 'User management', '', 1),
            _f('role_management', 'Role management', '', 2),
            _f('permission_management', 'Permissions', '', 3),
            _f('module_settings', 'Module settings', '', 4),
            _f('system_configuration', 'Store configuration', '', 5),
            _f('multi_branch_support', 'Multi-branch', 'Branch selector in header.', 6, enabled=False),
            _f(
                'audit_sensitive_reads',
                'Audit record opens',
                'Log when staff open customer, sale, invoice, employee, and similar detail pages (not lists).',
                7,
            ),
        ],
    },
]

MODULE_BY_NAME = {m['module_name']: m for m in MODULE_DEFINITIONS}

PRIMARY_MODULE_NAMES = [
    m['module_name']
    for m in MODULE_DEFINITIONS
    if not m.get('rollup_under')
]

# ---------------------------------------------------------------------------
# Install / settings presets
# ---------------------------------------------------------------------------

PRESETS: dict[str, dict[str, Any]] = {
    'retail_starter': {
        'id': 'retail_starter',
        'label': 'Retail starter',
        'description': 'Terminal POS, invoicing, products, customers, and stock — lean setup for new stores.',
        'sort_order': 1,
        'modules': {
            'products': True,
            'sales': True,
            'customers': True,
            'invoicing': True,
            'inventory': True,
            'stock': True,
            'store': False,
            'settings': True,
            'appraisals': True,
        },
        'features': {
            # No retail POS, normal sale, or barcode module in the starter pack.
            'sales': [
                'billing_pos',
                'receipt_printing',
                'sales_history',
                'daily_sales',
                'field_load',
                'transfer_sale_customer',
                'transfer_sale_staff',
            ],
            'products': ['bulk_operations', 'csv_import_export'],
            'customers': [
                'customer_management',
                'customer_history',
                'collection_payer_details',
                'transfer_customer_on_collection',
            ],
            'invoicing': ['invoice_creation', 'invoice_tracking', 'payment_tracking'],
            'inventory': ['stock_adjustments', 'low_stock_alerts', 'inventory_reports'],
            'stock': ['manage_stock', 'stock_adjustments', 'low_stock_alerts'],
            'settings': [
                'user_management',
                'role_management',
                'permission_management',
                'module_settings',
                'audit_sensitive_reads',
            ],
        },
        'disable_unlisted': True,
    },
    'retail_full': {
        'id': 'retail_full',
        'label': 'Full retail',
        'description': 'Starter plus POS, barcodes, suppliers, and reports.',
        'sort_order': 2,
        'extends': 'retail_starter',
        'modules': {
            'suppliers': True,
            'barcodes': True,
            'reports': True,
        },
        'features': {
            'sales': [
                'pos',
                'normal_sale',
                'camera_barcode_scan',
                'history_export',
                'payments_trail_export',
                'field_load',
            ],
            'products': ['barcode_printing'],
            'customers': ['call_book'],
            'invoicing': ['partial_payments'],
            'suppliers': ['supplier_management'],
            'barcodes': ['barcode_generation', 'label_printing'],
            'reports': [
                'sales_reports',
                'product_reports',
                'product_trends',
                'product_profitability',
                'inventory_reports',
            ],
        },
        'disable_unlisted': False,
    },
    'finance_pack': {
        'id': 'finance_pack',
        'label': 'Finance pack',
        'description': 'Expenses, income, and accounting on top of retail.',
        'sort_order': 3,
        'modules': {
            'expenses': True,
            'income': True,
            'accounting': True,
            'reports': True,
        },
        'features': {
            'expenses': ['employee_claims'],
            'accounting': [
                'chart_of_accounts',
                'journal_entries',
                'balance_sheet',
                'income_statement',
                'trial_balance',
            ],
            'reports': [
                'sales_reports',
                'financial_reports',
                'trading_profit',
                'payroll_in_trading_profit',
            ],
        },
        'disable_unlisted': False,
    },
    'store_only': {
        'id': 'store_only',
        'label': 'Store only',
        'description': 'Warehouse receive, hold, count, and store reports. Shop selling stays off.',
        'sort_order': 4,
        'modules': {
            'products': True,
            'store': True,
            'settings': True,
            'sales': False,
            'inventory': False,
            'stock': False,
        },
        'features': {
            'store': [
                'store_stock',
                'store_receive',
                'store_reports',
            ],
            'products': ['bulk_operations', 'csv_import_export'],
            'settings': [
                'user_management',
                'role_management',
                'permission_management',
                'module_settings',
            ],
        },
        'disable_unlisted': True,
    },
}


def get_preset_manifest() -> list[dict[str, Any]]:
    return [
        {
            'id': p['id'],
            'label': p['label'],
            'description': p['description'],
            'sort_order': p.get('sort_order', 99),
        }
        for p in sorted(PRESETS.values(), key=lambda x: x.get('sort_order', 99))
    ]


def resolve_preset(preset_id: str) -> dict[str, Any]:
    """Merge preset with its `extends` chain."""
    base = PRESETS.get(preset_id)
    if not base:
        raise ValueError(f'Unknown preset: {preset_id}')

    modules: dict[str, bool] = {}
    features: dict[str, list[str]] = {}
    disable_unlisted = base.get('disable_unlisted', False)

    chain: list[str] = []
    current = preset_id
    seen = set()
    while current and current not in seen:
        seen.add(current)
        chain.insert(0, current)
        parent = PRESETS.get(current, {}).get('extends')
        current = parent

    for pid in chain:
        p = PRESETS[pid]
        modules.update(p.get('modules', {}))
        for mod, feats in p.get('features', {}).items():
            features.setdefault(mod, [])
            features[mod] = list(dict.fromkeys(features[mod] + feats))
        if p.get('disable_unlisted'):
            disable_unlisted = True

    return {
        'id': preset_id,
        'modules': modules,
        'features': features,
        'disable_unlisted': disable_unlisted,
    }


# ---------------------------------------------------------------------------
# Permission rows (accounts.Permission.module) → catalog domain / module
# ---------------------------------------------------------------------------

# Permission.module keys that belong to each business domain (for Roles UI).
PERMISSION_MODULE_DOMAIN: dict[str, str] = {
    'products': 'catalog',
    'categories': 'catalog',
    'suppliers': 'catalog',
    'barcodes': 'catalog',
    'sales': 'commerce',
    'pos': 'commerce',
    'customers': 'commerce',
    'debt_management': 'commerce',
    'invoicing': 'commerce',
    'inventory': 'inventory',
    'stock': 'inventory',
    'store': 'inventory',
    'expenses': 'finance',
    'income': 'finance',
    'bank_accounts': 'finance',
    'money_transfer': 'finance',
    'accounting': 'finance',
    'balance_sheet': 'finance',
    'trial_balance': 'finance',
    'cash_flow': 'finance',
    'account_statement': 'finance',
    'reports': 'insights',
    'employees': 'people',
    'appraisals': 'people',
    'payroll': 'people',
    'daily_notes': 'commerce',
    'users': 'platform',
    'roles': 'platform',
    'settings': 'platform',
    'modules': 'platform',
}

# Tie permission modules to a catalog module for display (defaults to self).
PERMISSION_CATALOG_MODULE: dict[str, str] = {
    'categories': 'products',
    'pos': 'sales',
    'users': 'settings',
    'roles': 'settings',
    'modules': 'settings',
    'balance_sheet': 'accounting',
    'trial_balance': 'accounting',
    'cash_flow': 'accounting',
    'account_statement': 'accounting',
}


def get_permission_domain_info(permission_module: str) -> dict[str, str]:
    """Resolve domain + catalog module labels for a permission row."""
    domain_id = PERMISSION_MODULE_DOMAIN.get(permission_module, 'platform')
    domain = DOMAIN_BY_ID.get(domain_id, {'id': domain_id, 'label': domain_id.title()})
    catalog_key = PERMISSION_CATALOG_MODULE.get(permission_module, permission_module)
    catalog_def = MODULE_BY_NAME.get(catalog_key, {})
    return {
        'domain': domain_id,
        'domain_label': domain.get('label', domain_id),
        'catalog_module': catalog_key,
        'catalog_module_label': catalog_def.get('display_name', catalog_key.replace('_', ' ').title()),
    }
