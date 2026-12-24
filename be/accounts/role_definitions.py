"""
Single source of truth for bootstrap roles, users, and permission matrices.

Used by ``init_permissions`` and ``create_users`` management commands.
"""

from typing import Optional

from accounts.models import Permission, Role

ROLE_SUPER_ADMIN = 'Super Admin'
ROLE_MANAGER = 'Manager'
ROLE_SALES = 'Sales Personnel'
ROLE_FIELD_AGENT = 'Field Sales'  # was Field Agent
ROLE_DISPATCHER = 'Dispatcher'
ROLE_DELIVERY_AGENT = 'Delivery Driver'  # was Delivery Agent
ROLE_PAYROLL_ADMIN = 'Payroll Admin'
ROLE_DIRECTOR = 'Director'

# Legacy names kept for migrations / existing DB rows; not created on fresh install.
LEGACY_ROLE_NAMES = ('Admin', 'Administrator', 'Cashier')

# When adding modules with UI routes, also update fe/src/utils/permissionRoutes.js
# (PERMISSION_MODULE_ROUTES) and be/accounts/tests/test_permission_matrix.py.
PERMISSIONS_DATA = [
    ('products', 'view', 'View products'),
    (
        'products',
        'view_cost',
        'See cost of goods, margin, and stock value',
    ),
    ('products', 'create', 'Create products'),
    ('products', 'update', 'Update products'),
    ('products', 'delete', 'Delete products'),
    ('products', 'approve', 'Approve product / price changes'),
    ('products', 'export', 'Export products'),
    ('products', 'import', 'Import products'),
    ('categories', 'view', 'View categories'),
    ('categories', 'create', 'Create categories'),
    ('categories', 'update', 'Update categories'),
    ('categories', 'delete', 'Delete categories'),
    ('suppliers', 'view', 'View suppliers'),
    ('suppliers', 'create', 'Create suppliers'),
    ('suppliers', 'update', 'Update suppliers'),
    ('suppliers', 'delete', 'Delete suppliers'),
    ('suppliers', 'export', 'Export suppliers'),
    ('suppliers', 'manage', 'Manage suppliers'),
    ('employees', 'view', 'View employees'),
    ('employees', 'create', 'Create employees'),
    ('employees', 'update', 'Update employees'),
    ('employees', 'delete', 'Delete employees'),
    ('employees', 'export', 'Export employees'),
    ('employees', 'manage', 'Manage employees'),
    ('employees', 'leave_request', 'Request a day off or a sick day'),
    ('employees', 'leave_approve', 'Approve or reject a day off or a sick day'),
    ('appraisals', 'view', 'View own target delivery'),
    ('appraisals', 'view_all', 'View team target delivery'),
    ('appraisals', 'manage', 'Configure target delivery template and pay bands'),
    ('payroll', 'view', 'View payroll runs and payslips'),
    ('payroll', 'create', 'Create payroll runs'),
    ('payroll', 'update', 'Calculate and submit payroll runs'),
    ('payroll', 'approve', 'Approve and lock payroll runs (System Admin)'),
    ('payroll', 'export', 'Export payroll reports and payslip PDFs'),
    ('payroll', 'manage', 'Manage payroll settings and pay components'),
    ('payroll', 'view_own', 'View own locked payslips (employee self-service)'),
    ('inventory', 'view', 'View inventory'),
    ('inventory', 'create', 'Create inventory movements'),
    ('inventory', 'update', 'Update inventory'),
    ('inventory', 'delete', 'Delete inventory movements'),
    ('inventory', 'manage', 'Manage inventory settings'),
    ('inventory', 'approve', 'Approve stock adjustments and transfers'),
    ('store', 'view', 'View store stock, in transit, and store reports'),
    ('store', 'request', 'Request goods from the store'),
    ('store', 'receive', 'Receive purchases and opening counts into the store'),
    ('store', 'count', 'Count and approve goods at the store'),
    ('store', 'confirm', 'Confirm arrived goods at the shop and count returns out'),
    ('store', 'adjust', 'Adjust store quantity'),
    ('store', 'manage', 'Settle store variance and store settings'),
    ('sales', 'view', 'View sales'),
    ('sales', 'create', 'Create sales'),
    ('sales', 'update', 'Update sales'),
    ('sales', 'delete', 'Delete sales'),
    ('sales', 'refund', 'Void/refund completed sales'),
    ('sales', 'rollback', 'Roll back a mistaken sale (full reversal)'),
    ('sales', 'unvoid', 'Unvoid or uncancel a sale (restore stock and customer debt)'),
    ('sales', 'approve', 'Approve and complete sales submitted by cashiers'),
    ('sales', 'export', 'Export sales'),
    ('sales', 'daily_sales', 'View daily sales tracker (paid vs debt by day)'),
    (
        'sales',
        'view_all',
        'View other staff sales (not only your own — history, daily, dashboard)',
    ),
    (
        'sales',
        'period_totals',
        'Calculate selected-period money totals (Sales history and Payments trail Show total)',
    ),
    ('agents', 'view', 'View customer sites and visit media'),
    ('agents', 'create', 'Create customer sites and media'),
    ('agents', 'update', 'Update sites, upload media, finalize visits'),
    (
        'agents',
        'field_load',
        'See field loads, sell from the load, and submit the return count',
    ),
    (
        'agents',
        'field_load_issue',
        'Write a field load for yourself (or issue for someone else when you can approve)',
    ),
    (
        'agents',
        'field_load_approve',
        'Approve or send back a written field load, and accept or send back the return count',
    ),
    ('dispatch', 'view', 'View field-order dispatch queue'),
    ('dispatch', 'update', 'Pack and assign field orders'),
    ('delivery', 'view', 'View delivery routes and stops (sales and drivers)'),
    ('delivery', 'update', 'Arrive, deliver, collect, POD, complete stops'),
    ('delivery', 'history', 'View past delivery routes and completed stops'),
    ('payments', 'view', 'View payment intents'),
    ('payments', 'create', 'Create payment intents and send STK'),
    ('messaging', 'view', 'View message outbox'),
    ('messaging', 'create', 'Queue SMS receipts and reminders'),
    ('pos', 'view', 'Access POS'),
    ('pos', 'create', 'Create sales via POS'),
    ('barcodes', 'view', 'View barcodes'),
    ('barcodes', 'create', 'Generate barcodes'),
    ('barcodes', 'export', 'Export barcodes'),
    ('reports', 'view', 'View reports'),
    (
        'reports',
        'profit',
        'View trading profit (week / month / year) — net sales, COGS, expenses',
    ),
    ('reports', 'export', 'Export reports'),
    ('customers', 'view', 'View customers'),
    ('customers', 'create', 'Create customers'),
    ('customers', 'update', 'Update customers'),
    ('customers', 'delete', 'Delete customers'),
    ('customers', 'export', 'Export customers'),
    (
        'customers',
        'call_book',
        'Open the weekly call book, see numbers, and mark a customer called',
    ),
    ('debt_management', 'view', 'View debt management and aging reports'),
    ('debt_management', 'update', 'Collect customer debt payments (queued for manager approval unless you can approve)'),
    ('debt_management', 'approve', 'Approve salesperson debt collections (same Approve sales screen as cashier sales)'),
    ('debt_management', 'export', 'Export debt management reports'),
    (
        'debt_management',
        'payments_trail',
        'View store-wide payments trail (managers — not sales staff)',
    ),
    (
        'debt_management',
        'correct',
        'Edit cash collected on a posted debt collection (admin by default)',
    ),
    ('invoicing', 'view', 'View invoices and payments'),
    ('invoicing', 'create', 'Create invoices and record payments'),
    ('invoicing', 'update', 'Update invoices'),
    ('invoicing', 'approve', 'Approve / send invoices'),
    ('invoicing', 'export', 'Export invoices'),
    ('expenses', 'view', 'View expenses'),
    ('expenses', 'create', 'Create expenses'),
    (
        'expenses',
        'update',
        'Edit expenses (admin by default; grant to roles that may correct expenses)',
    ),
    ('expenses', 'delete', 'Delete expenses'),
    ('expenses', 'approve', 'Approve expenses'),
    ('expenses', 'claim', 'Claim money you spent'),
    ('expenses', 'claim_approve', 'Approve or return an employee expense claim'),
    ('expenses', 'export', 'Export expenses'),
    ('income', 'view', 'View income'),
    ('income', 'create', 'Create income'),
    ('income', 'update', 'Update income'),
    ('income', 'delete', 'Delete income'),
    ('income', 'approve', 'Approve income'),
    ('income', 'export', 'Export income'),
    ('bank_accounts', 'view', 'View bank accounts'),
    ('bank_accounts', 'create', 'Create bank accounts'),
    ('bank_accounts', 'update', 'Update bank accounts'),
    ('bank_accounts', 'delete', 'Delete bank accounts'),
    ('bank_accounts', 'manage', 'Manage bank accounts'),
    ('money_transfer', 'view', 'View money transfers'),
    ('money_transfer', 'create', 'Create money transfers'),
    ('money_transfer', 'approve', 'Approve money transfers'),
    ('accounting', 'view', 'View accounting'),
    ('accounting', 'create', 'Create journal entries'),
    ('accounting', 'update', 'Update accounting'),
    ('accounting', 'correct', 'Reverse posted journals to correct errors'),
    ('accounting', 'export', 'Export accounting reports'),
    ('users', 'view', 'View users'),
    ('users', 'create', 'Create users'),
    ('users', 'update', 'Update users'),
    ('users', 'delete', 'Delete users'),
    ('users', 'manage', 'Manage users'),
    ('roles', 'view', 'View roles'),
    ('roles', 'create', 'Create roles'),
    ('roles', 'update', 'Update roles'),
    ('roles', 'delete', 'Delete roles'),
    ('roles', 'manage', 'Manage roles'),
    ('settings', 'view', 'View settings'),
    ('settings', 'update', 'Update settings'),
    ('settings', 'manage', 'Manage settings'),
    ('settings', 'approve', 'Approve store settings and maker-checker queue'),
    ('modules', 'view', 'View module settings'),
    ('modules', 'update', 'Update module settings'),
    ('modules', 'manage', 'Manage module settings'),
    ('daily_notes', 'view', 'View daily notes'),
    ('daily_notes', 'create', 'Create daily notes'),
    ('daily_notes', 'update', 'Update daily notes'),
    ('daily_notes', 'delete', 'Delete daily notes'),
    ('daily_notes', 'view_all', 'View all staff daily notes'),
    ('website', 'manage', 'Write and publish website blog posts'),
]

# profile_role maps to UserProfile.role (legacy enum).
BOOTSTRAP_USERS = [
    {
        'username': 'admin',
        'password': 'admin123',
        'email': 'admin@example.com',
        'profile_role': 'super_admin',
        'custom_role_name': ROLE_SUPER_ADMIN,
        'is_superuser': True,
        'is_staff': True,
        'label': 'Super Admin',
    },
    {
        'username': 'manager',
        'password': 'manager123',
        'email': 'manager@example.com',
        'profile_role': 'manager',
        'custom_role_name': ROLE_MANAGER,
        'is_superuser': False,
        'is_staff': True,
        'label': 'Manager',
    },
    {
        'username': 'sales',
        'password': 'sales123',
        'email': 'sales@example.com',
        'profile_role': 'cashier',
        'custom_role_name': ROLE_SALES,
        'is_superuser': False,
        'is_staff': False,
        'label': 'Sales Personnel',
    },
]

# Screens each role should use day-to-day (documentation + FE hints).
ROLE_SCREEN_MATRIX = {
    ROLE_SUPER_ADMIN: [
        'Dashboard (full KPIs)',
        'Module Settings',
        'Users & Roles',
        'Products / Categories / Inventory',
        'POS + Terminal POS',
        'Daily Sales Tracker',
        'Reports hub',
        'Accounting / Expenses / Income',
        'Payroll (approve & lock runs)',
        'System settings',
    ],
    ROLE_PAYROLL_ADMIN: [
        'Payroll runs (create / calculate / submit)',
        'Pay components & assignments',
        'Payslips & year reports',
        'Employees (view)',
    ],
    ROLE_MANAGER: [
        'Dashboard (your sales today/week/month; grant sales.view_all for store-wide)',
        'Products / Categories / Inventory',
        'Stock purchase & transfers',
        'POS + Terminal POS',
        'Customers',
        'Debt Management + Payments trail',
        'Reports (sales, stock, P&L)',
        'Expenses / Income (no user admin)',
        'Target delivery (own progress + team board)',
        'Payroll runs (create / calculate / submit — Super Admin locks)',
        'Employees (staff records for payroll)',
    ],
    ROLE_SALES: [
        'Dashboard (your sales today/week/month + quick POS)',
        'POS (/pos)',
        'Terminal POS (/pos/billing)',
        'Daily notes (returned sales and day tasks)',
        'Target delivery (daily / monthly 5-star progress)',
        'Customers (add walk-in / credit; no Payments trail)',
        'Products & categories (add / import — manager sets prices)',
        'Delivery (today’s route — admin can assign you like a driver)',
        'My payslips (download after payroll is locked for the period)',
    ],
    ROLE_FIELD_AGENT: [
        'Own customers only (register / update dukas you onboarded)',
        'Own sales only (field visit sale + history / daily tracker)',
        'Own commission / payslips (payroll self-service)',
        'Nothing else (no POS, debt board, delivery, catalog edit, notes)',
    ],
    ROLE_DISPATCHER: [
        'Dispatch queue (submitted / packing / ready)',
        'Pack field orders (allocate-on-pack)',
        'Assign a sales person, driver, or anyone with Delivery',
    ],
    ROLE_DELIVERY_AGENT: [
        'Today’s route (ordered stops)',
        'Map-first stop delivery + POD',
        'Collect cash / mark debt',
    ],
}


def ensure_permissions():
    """
    Create missing Permission rows and refresh catalog descriptions.

    Args:
        None.

    Returns:
        int: Count of newly created permission rows (0–len(PERMISSIONS_DATA)).
        Existing rows may have ``description`` updated in place (not counted).
    """
    created = 0
    for module, action, description in PERMISSIONS_DATA:
        obj, was_created = Permission.objects.get_or_create(
            module=module,
            action=action,
            defaults={
                'name': f'{module}.{action}',
                'description': description,
            },
        )
        if was_created:
            created += 1
        elif (obj.description or '') != description:
            obj.description = description
            obj.save(update_fields=['description'])
    return created


# Managers operate day-to-day but must not approve major financial records by default.
_MANAGER_NO_APPROVE_MODULES = frozenset({
    'expenses',
    'income',
    'money_transfer',
    'invoicing',
})


def _manager_queryset():
    return (
        Permission.objects.filter(
            module__in=[
                'products', 'categories', 'suppliers', 'inventory', 'store',
                'sales', 'pos', 'barcodes', 'reports', 'expenses',
                'income', 'customers', 'invoicing', 'bank_accounts',
                'debt_management',
                'money_transfer', 'accounting', 'daily_notes', 'dispatch',
                'delivery', 'payments', 'messaging',
            ],
        )
        .exclude(action='delete')
        .exclude(
            action='approve',
            module__in=_MANAGER_NO_APPROVE_MODULES,
        )
        # Daily Sales Tracker + store-wide sales totals are opt-in checkboxes.
        .exclude(module='sales', action='daily_sales')
        .exclude(module='sales', action='view_all')
        # Period Show total stays admin unless this box is checked on the role.
        .exclude(module='sales', action='period_totals')
        # Void/refund/rollback/unvoid stay off Manager unless explicitly checked.
        .exclude(module='sales', action='rollback')
        .exclude(module='sales', action='refund')
        .exclude(module='sales', action='unvoid')
        .exclude(module='accounting', action='correct')
        # Trading profit report stays admin unless explicitly checked on the role.
        .exclude(module='reports', action='profit')
        # Cost of goods stays admin unless this box is checked on the role.
        .exclude(module='products', action='view_cost')
        # Editing expenses (incl. approved) stays admin unless explicitly checked.
        .exclude(module='expenses', action='update')
        # Correcting posted debt collections stays admin unless explicitly checked.
        .exclude(module='debt_management', action='correct')
    ) | Permission.objects.filter(
        module='appraisals',
        action__in=['view', 'view_all'],
    ) | Permission.objects.filter(
        # Manager runs payroll ops; Super Admin alone locks (approve).
        module='payroll',
        action__in=['view', 'create', 'update', 'manage', 'export'],
    ) | Permission.objects.filter(
        module='employees',
        action__in=['view', 'create', 'update'],
    )


def _sales_queryset():
    return Permission.objects.filter(
        module__in=[
            'products', 'categories', 'sales', 'pos', 'barcodes',
            'customers', 'debt_management', 'invoicing', 'daily_notes', 'payments',
        ],
        action__in=['view', 'create', 'update', 'import'],
    ) | Permission.objects.filter(
        module='messaging', action__in=['view', 'create'],
    ) | Permission.objects.filter(
        module='delivery',
        action__in=['view', 'update'],
    ) | Permission.objects.filter(
        module='appraisals',
        action='view',
    ) | Permission.objects.filter(
        module='payroll',
        action='view_own',
    ) | Permission.objects.filter(
        module='store',
        action__in=['view', 'request', 'confirm'],
    )


def _field_agent_queryset():
    """
    Field Sales locked pack — own customers, own sales, own commission only.

    - Customers: view / create / update (API scopes to ``created_by``).
    - Sales: view / create / update + daily tracker (API scopes to cashier/served_by).
    - Agents: visit pin / site / field sale flow.
    - Products/categories view: pick items on a visit (no catalog edit).
    - Payroll view_own: locked payslips including sales commission.

    No POS, debt board, delivery, invoicing, messaging, daily notes, appraisals,
    or the call centre. Field agents sell in person. Other staff call on a
    cell phone and record the result.
    """
    return (
        Permission.objects.filter(
            module='customers',
            action__in=['view', 'create', 'update'],
        )
        | Permission.objects.filter(
            module='sales',
            action__in=['view', 'create', 'update', 'daily_sales'],
        )
        | Permission.objects.filter(
            module='agents',
            action__in=['view', 'create', 'update', 'field_load', 'field_load_issue'],
        )
        | Permission.objects.filter(
            module='products',
            action='view',
        )
        | Permission.objects.filter(
            module='categories',
            action='view',
        )
        | Permission.objects.filter(
            module='payroll',
            action='view_own',
        )
    )


def _dispatcher_queryset():
    return (
        Permission.objects.filter(
            module='dispatch',
            action__in=['view', 'update'],
        )
        | Permission.objects.filter(
            module='payroll',
            action='view_own',
        )
    )


def _delivery_agent_queryset():
    return (
        Permission.objects.filter(
            module='delivery',
            action__in=['view', 'update'],
        )
        | Permission.objects.filter(
            module='payments',
            action__in=['view', 'create'],
        )
        | Permission.objects.filter(
            module='payroll',
            action='view_own',
        )
    )


SALES_DAILY_NOTES_ACTIONS = ('view', 'create', 'update')


def grant_daily_notes_to_sales_roles():
    """
    Sales desk users need Daily notes (returned-sale sticky tasks).
    Additive — does not strip permissions an admin already granted.
    Field Sales is excluded (own customers / sales / commission only).
    """
    perms = list(
        Permission.objects.filter(
            module='daily_notes',
            action__in=SALES_DAILY_NOTES_ACTIONS,
        )
    )
    if not perms:
        return 0
    role_ids = (
        Role.objects.filter(
            permissions__module__in=['sales', 'pos'],
            permissions__action='view',
        )
        .exclude(name=ROLE_FIELD_AGENT)
        .values_list('id', flat=True)
        .distinct()
    )
    granted = 0
    for role in Role.objects.filter(id__in=role_ids):
        before = role.permissions.filter(
            module='daily_notes',
            action__in=SALES_DAILY_NOTES_ACTIONS,
        ).count()
        role.permissions.add(*perms)
        if before < len(perms):
            granted += 1
    return granted


def grant_appraisals_to_sales_roles():
    """
    Sales desk and managers who sell need appraisal progress.
    Additive — does not strip permissions an admin already granted.
    Field Sales is excluded (own customers / sales / commission only).
    """
    view = list(Permission.objects.filter(module='appraisals', action='view'))
    view_all = list(Permission.objects.filter(module='appraisals', action='view_all'))
    if not view:
        return 0
    role_ids = (
        Role.objects.filter(
            permissions__module__in=['sales', 'pos'],
            permissions__action='view',
        )
        .exclude(name=ROLE_FIELD_AGENT)
        .values_list('id', flat=True)
        .distinct()
    )
    granted = 0
    for role in Role.objects.filter(id__in=role_ids):
        before = role.permissions.filter(module='appraisals', action='view').count()
        role.permissions.add(*view)
        if role.name == ROLE_MANAGER and view_all:
            role.permissions.add(*view_all)
        if before == 0:
            granted += 1
    manager = Role.objects.filter(name=ROLE_MANAGER).first()
    if manager and view_all:
        manager.permissions.add(*view, *view_all)
    try:
        from appraisals.policy import clear_catalog_role_names_cache

        clear_catalog_role_names_cache()
    except Exception:
        pass
    return granted


def grant_call_book_to_all_roles():
    """
    Every active role except Field Sales may open and mark the call centre.

    Staff call on their own cell phone and record the result. Field Sales
    are removed if they already have the permission, because they meet
    customers in person. Additive for every other role. Does not grant
    customer edit, debt, or the day-plan editor. Day-plan edits stay with
    Manager and Super Admin by role name.

    Returns:
        int: Roles that gained ``customers.call_book``. Range 0–10_000.
        A removal from Field Sales counts as 0.
    """
    perm = Permission.objects.filter(module='customers', action='call_book').first()
    if not perm:
        return 0
    field = Role.objects.filter(name=ROLE_FIELD_AGENT, is_active=True).first()
    if field is not None:
        field.permissions.remove(perm)
    granted = 0
    for role in Role.objects.filter(is_active=True).exclude(name=ROLE_FIELD_AGENT):
        if role.permissions.filter(pk=perm.pk).exists():
            continue
        role.permissions.add(perm)
        granted += 1
    return granted


def grant_expense_claims_to_roles():
    """
    Let staff claim money they spent, and let a manager decide.

    Every active role may file a claim. Manager, Director, and Super
    Admin may decide one. Additive. Does not grant expense view, create,
    or the admin expense approval.

    Returns:
        int: Roles that gained at least one claim permission. Range 0–10_000.
    """
    claim_perm = Permission.objects.filter(module='expenses', action='claim').first()
    decide_perm = Permission.objects.filter(
        module='expenses', action='claim_approve',
    ).first()
    if claim_perm is None:
        return 0
    granted = 0
    deciders = {ROLE_MANAGER, ROLE_SUPER_ADMIN, ROLE_DIRECTOR}
    for role in Role.objects.filter(is_active=True):
        changed = False
        if not role.permissions.filter(pk=claim_perm.pk).exists():
            role.permissions.add(claim_perm)
            changed = True
        if decide_perm is not None and role.name in deciders:
            if not role.permissions.filter(pk=decide_perm.pk).exists():
                role.permissions.add(decide_perm)
                changed = True
        if changed:
            granted += 1
    return granted


def grant_leave_to_roles():
    """
    Let every active role ask for a day off, and let managers decide.

    Directors receive ``leave_approve`` as well, because a manager’s
    request is decided by a director. Additive. Does not change payroll
    or employee edit rights.

    Returns:
        int: Roles that gained at least one leave permission. Range 0–10_000.
    """
    request_perm = Permission.objects.filter(
        module='employees', action='leave_request',
    ).first()
    approve_perm = Permission.objects.filter(
        module='employees', action='leave_approve',
    ).first()
    if request_perm is None:
        return 0
    granted = 0
    # Admin / Super Admin get leave_approve so they can open Approvals and
    # see every status; decide still follows the manager/director hierarchy.
    approvers = {
        ROLE_MANAGER,
        ROLE_SUPER_ADMIN,
        ROLE_DIRECTOR,
        'Admin',
        'Administrator',
    }
    for role in Role.objects.filter(is_active=True):
        changed = False
        if not role.permissions.filter(pk=request_perm.pk).exists():
            role.permissions.add(request_perm)
            changed = True
        if approve_perm is not None and role.name in approvers:
            if not role.permissions.filter(pk=approve_perm.pk).exists():
                role.permissions.add(approve_perm)
                changed = True
        if changed:
            granted += 1
    return granted


def grant_field_load_to_roles():
    """
    Give field loads to the roles that carry or check stock.

    Field Sales write a load for themselves (awaits manager approval), sell
    from an open load, and submit the return count. Sales Personnel do the
    same. Manager and Super Admin can also approve issue and accept returns.
    Admin / Administrator get ``field_load`` so they can read every status;
    approve stays on Manager / Super Admin. Additive for Sales and Manager.
    Field Sales is reset earlier in ``sync_default_roles`` and then receives
    ``field_load`` + ``field_load_issue`` here.

    Returns:
        int: Roles that gained at least one field-load permission. Range 0–10_000.
    """
    wanted = {
        'Field Sales': ['field_load', 'field_load_issue'],
        'Sales Personnel': ['field_load', 'field_load_issue'],
        'Manager': ['field_load', 'field_load_issue', 'field_load_approve'],
        'Super Admin': ['field_load', 'field_load_issue', 'field_load_approve'],
        'Admin': ['field_load'],
        'Administrator': ['field_load'],
    }
    granted = 0
    for name, actions in wanted.items():
        role = Role.objects.filter(name=name, is_active=True).first()
        if role is None:
            continue
        perms = list(
            Permission.objects.filter(module='agents', action__in=actions)
        )
        if not perms:
            continue
        before = role.permissions.filter(module='agents', action__in=actions).count()
        role.permissions.add(*perms)
        if before < len(perms):
            granted += 1
    return granted


def grant_payroll_view_own_to_all_roles():
    """
    Every role can open locked payslips for the linked employee (self-service).
    Additive — does not grant run admin (view/manage/approve).
    """
    perm = Permission.objects.filter(module='payroll', action='view_own').first()
    if not perm:
        return 0
    granted = 0
    for role in Role.objects.filter(is_active=True):
        if role.permissions.filter(pk=perm.pk).exists():
            continue
        role.permissions.add(perm)
        granted += 1
    return granted


def grant_payroll_ops_to_manager():
    """
    Let Manager create/calculate/submit payroll and maintain staff records.

    Additive for existing Manager roles (``sync_default_roles`` only ``set``s
    permissions on first create). Does **not** grant ``payroll.approve`` —
    locking stays with Super Admin (maker ≠ checker).

    Returns:
        int: How many permission rows were newly attached (0 when already
        present). Upper bound is the number of payroll/employees actions
        granted (at most 8).
    """
    manager = Role.objects.filter(name=ROLE_MANAGER, is_active=True).first()
    if manager is None:
        return 0
    payroll_perms = list(
        Permission.objects.filter(
            module='payroll',
            action__in=['view', 'create', 'update', 'manage', 'export'],
        )
    )
    emp_perms = list(
        Permission.objects.filter(
            module='employees',
            action__in=['view', 'create', 'update'],
        )
    )
    before = manager.permissions.filter(
        pk__in=[p.pk for p in payroll_perms + emp_perms]
    ).count()
    manager.permissions.add(*(payroll_perms + emp_perms))
    after = manager.permissions.filter(
        pk__in=[p.pk for p in payroll_perms + emp_perms]
    ).count()
    return max(0, after - before)


def _rename_role(old: str, new: str) -> None:
    Role.objects.filter(name=old).exclude(name=new).update(name=new)


def sync_default_roles(created_by=None):
    """
    Upsert system roles. Default permission sets are applied only when
    a role is first created so admin edits in the Roles UI are preserved.
    """
    _rename_role('Field Agent', ROLE_FIELD_AGENT)
    _rename_role('Delivery Agent', ROLE_DELIVERY_AGENT)

    all_perms = Permission.objects.all()

    super_admin, _ = Role.objects.update_or_create(
        name=ROLE_SUPER_ADMIN,
        defaults={
            'description': 'Full system access — configuration, users, modules, all data',
            'is_system_role': True,
            'is_active': True,
            'created_by': created_by,
        },
    )
    super_admin.permissions.set(all_perms)

    manager, manager_created = Role.objects.update_or_create(
        name=ROLE_MANAGER,
        defaults={
            'description': 'Store operations — inventory, reports, finance (no user/role admin)',
            'is_system_role': True,
            'is_active': True,
            'created_by': created_by,
        },
    )
    if manager_created:
        manager.permissions.set(_manager_queryset())
    else:
        # Strip void/refund/unvoid from existing Manager packs unless an admin re-checks them.
        manager.permissions.remove(
            *Permission.objects.filter(
                module='sales',
                action__in=['refund', 'unvoid'],
            )
        )
        manager.permissions.add(*Permission.objects.filter(module='store'))

    sales, sales_created = Role.objects.update_or_create(
        name=ROLE_SALES,
        defaults={
            'description': 'Front-line sales — POS, customers, catalog add, and delivery when assigned',
            'is_system_role': True,
            'is_active': True,
            'created_by': created_by,
        },
    )
    if sales_created:
        sales.permissions.set(_sales_queryset())
    else:
        # Additive: keep customer create/update so the app can edit dukas.
        sales.permissions.add(
            *Permission.objects.filter(
                module='customers',
                action__in=['view', 'create', 'update'],
            )
        )
        sales.permissions.add(
            *Permission.objects.filter(
                module='store',
                action__in=['view', 'request', 'confirm'],
            )
        )
    # A sales person does not void a sale, even if that box was checked earlier.
    sales.permissions.remove(
        *Permission.objects.filter(
            module='sales',
            action__in=['refund', 'unvoid', 'rollback'],
        )
    )

    field_agent, _agent_created = Role.objects.update_or_create(
        name=ROLE_FIELD_AGENT,
        defaults={
            'description': (
                'Field Sales — own onboarded customers, own sales, and own '
                'commission/payslips only'
            ),
            'is_system_role': True,
            'is_active': True,
            'created_by': created_by,
        },
    )
    # Product policy: always reset Field Sales to the locked pack (not additive).
    field_agent.permissions.set(_field_agent_queryset())

    dispatcher, dispatcher_created = Role.objects.update_or_create(
        name=ROLE_DISPATCHER,
        defaults={
            'description': 'Store dispatch — pack field sales and assign a sales person or driver',
            'is_system_role': True,
            'is_active': True,
            'created_by': created_by,
        },
    )
    if dispatcher_created:
        dispatcher.permissions.set(_dispatcher_queryset())

    delivery_agent, delivery_created = Role.objects.update_or_create(
        name=ROLE_DELIVERY_AGENT,
        defaults={
            'description': 'On-road delivery — map-first stops, lines, collect, POD',
            'is_system_role': True,
            'is_active': True,
            'created_by': created_by,
        },
    )
    if delivery_created:
        delivery_agent.permissions.set(_delivery_agent_queryset())

    payroll_admin, payroll_created = Role.objects.update_or_create(
        name=ROLE_PAYROLL_ADMIN,
        defaults={
            'description': (
                'Payroll operations — runs, components, calculates and submits; '
                'cannot lock (System Admin approve)'
            ),
            'is_system_role': True,
            'is_active': True,
            'created_by': created_by,
        },
    )
    if payroll_created:
        payroll_perms = list(
            Permission.objects.filter(module='payroll').exclude(action='approve')
        )
        emp_perms = list(
            Permission.objects.filter(
                module='employees',
                action__in=['view', 'create', 'update'],
            )
        )
        payroll_admin.permissions.set(payroll_perms + emp_perms)
    else:
        payroll_admin.permissions.add(
            *Permission.objects.filter(module='payroll').exclude(action='approve')
        )
        payroll_admin.permissions.add(
            *Permission.objects.filter(
                module='employees',
                action__in=['view', 'create', 'update'],
            )
        )

    director, director_created = Role.objects.update_or_create(
        name=ROLE_DIRECTOR,
        defaults={
            'description': (
                'Directors approve a manager’s day off or sick day and '
                'receive the result of every leave decision.'
            ),
            'is_system_role': True,
            'is_active': True,
            'created_by': created_by,
        },
    )
    if director_created:
        director.permissions.set(
            Permission.objects.filter(
                module='employees',
                action__in=['view', 'leave_request', 'leave_approve'],
            )
        )

    # Deactivate legacy duplicate roles so the UI shows a clean trio.
    Role.objects.filter(name__in=LEGACY_ROLE_NAMES).update(is_active=False)
    grant_daily_notes_to_sales_roles()
    grant_appraisals_to_sales_roles()
    grant_payroll_view_own_to_all_roles()
    grant_payroll_ops_to_manager()
    grant_call_book_to_all_roles()
    grant_field_load_to_roles()
    grant_leave_to_roles()
    grant_expense_claims_to_roles()

    return {
        ROLE_SUPER_ADMIN: super_admin,
        ROLE_MANAGER: manager,
        ROLE_SALES: sales,
        ROLE_FIELD_AGENT: field_agent,
        ROLE_DISPATCHER: dispatcher,
        ROLE_DELIVERY_AGENT: delivery_agent,
        ROLE_PAYROLL_ADMIN: payroll_admin,
        ROLE_DIRECTOR: director,
    }


def get_role_by_name(name: str) -> Optional[Role]:
    return Role.objects.filter(name=name, is_active=True).first()
