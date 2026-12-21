from django.db import models
from django.contrib.auth.models import User
from django.core.validators import MinValueValidator, MaxValueValidator, EmailValidator
from django.utils import timezone
from products.models import Product, ProductVariant
from decimal import Decimal
import uuid


class Customer(models.Model):
    """Customer model for managing customer information"""
    CUSTOMER_TYPE_CHOICES = [
        ('individual', 'Individual'),
        ('business', 'Business'),
    ]
    GENDER_CHOICES = [
        ('male', 'Male'),
        ('female', 'Female'),
    ]
    ENGAGEMENT_TIER_CHOICES = [
        ('prospect', 'Registered only'),
        ('buyer', 'Has bought from Omuwenga'),
    ]
    BUYER_SEGMENT_CHOICES = [
        ('none', 'No purchases'),
        ('new', 'New buyer'),
        ('active', 'Active'),
        ('at_risk', 'Cooling off'),
        ('dormant', 'Dormant'),
        ('champion', 'Champion'),
    ]
    
    name = models.CharField(max_length=200, db_index=True)
    customer_code = models.CharField(max_length=50, unique=True, editable=False, db_index=True)
    branch = models.ForeignKey(
        'settings.Branch',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='customers',
        help_text='Primary branch for this customer (optional - customers can be shared)'
    )
    customer_type = models.CharField(max_length=20, choices=CUSTOMER_TYPE_CHOICES, default='individual')
    gender = models.CharField(
        max_length=10,
        choices=GENDER_CHOICES,
        blank=True,
        default='',
        help_text='Owner/contact gender. Required for new customers; older records may be blank.',
    )
    email = models.EmailField(blank=True, validators=[EmailValidator()])
    phone = models.CharField(max_length=20, blank=True, db_index=True)
    latitude = models.DecimalField(
        max_digits=10,
        decimal_places=7,
        null=True,
        blank=True,
        help_text='Map pin latitude snapped when registering this duka.',
    )
    longitude = models.DecimalField(
        max_digits=10,
        decimal_places=7,
        null=True,
        blank=True,
        help_text='Map pin longitude snapped when registering this duka.',
    )
    location_accuracy = models.FloatField(
        null=True,
        blank=True,
        help_text='GPS accuracy in metres when the location was snapped.',
    )
    address = models.TextField(blank=True)
    city = models.CharField(max_length=100, blank=True)
    county = models.CharField(
        max_length=100,
        blank=True,
        default='',
        help_text='Kenya county (official name).',
    )
    sub_county = models.CharField(
        max_length=100,
        blank=True,
        default='',
        help_text='Kenya sub-county within the county.',
    )
    ward = models.CharField(
        max_length=100,
        blank=True,
        default='',
        help_text='Kenya ward within the sub-county.',
    )
    country = models.CharField(max_length=100, default='Kenya')
    tax_id = models.CharField(max_length=50, blank=True, help_text='Tax ID or VAT number')
    notes = models.TextField(blank=True)
    owner_name = models.CharField(
        max_length=200,
        blank=True,
        help_text='Owner of the duka.',
    )
    contact_person = models.CharField(
        max_length=200,
        blank=True,
        help_text='Person to ask for at the duka, if different from the owner.',
    )
    typical_goods = models.JSONField(
        default=list,
        blank=True,
        help_text='Goods this duka usually buys.',
    )
    is_active = models.BooleanField(default=True)
    wallet_balance = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        default=Decimal('0.00'),
        validators=[
            MinValueValidator(Decimal('-99999999.99')),  # Allow negative for debt, but limit to reasonable range (8 digits + 2 decimals = 10 total)
            MaxValueValidator(Decimal('99999999.99'))   # Enforce upper bound to match max_digits=10 constraint (8 digits + 2 decimals = 10 total)
        ],
        help_text='Customer wallet balance (positive = credit, negative = debt/amount owed). Range: -99,999,999.99 to 99,999,999.99'
    )
    # Denormalized purchase intelligence (refreshed on sale complete — not at list time).
    engagement_tier = models.CharField(
        max_length=20,
        choices=ENGAGEMENT_TIER_CHOICES,
        default='prospect',
        db_index=True,
        help_text='prospect = registered only; buyer = has completed a purchase from Omuwenga.',
    )
    buyer_segment = models.CharField(
        max_length=20,
        choices=BUYER_SEGMENT_CHOICES,
        default='none',
        db_index=True,
        help_text='RFM-lite segment for buyers (new/active/at_risk/dormant/champion).',
    )
    purchase_count = models.PositiveIntegerField(
        default=0,
        help_text='Completed sales count (excludes fully refunded).',
    )
    lifetime_sales_value = models.DecimalField(
        max_digits=14,
        decimal_places=2,
        default=Decimal('0.00'),
        help_text='Sum of completed sale totals for this customer.',
    )
    first_purchased_at = models.DateTimeField(null=True, blank=True)
    last_purchased_at = models.DateTimeField(null=True, blank=True)
    intelligence_updated_at = models.DateTimeField(null=True, blank=True)
    created_by = models.ForeignKey(
        User,
        on_delete=models.SET_NULL,
        null=True,
        related_name='customers_created'
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)
    
    class Meta:
        ordering = ['name']
        indexes = [
            models.Index(fields=['name']),
            models.Index(fields=['phone']),
            models.Index(fields=['email']),
            models.Index(fields=['is_active']),
            models.Index(fields=['engagement_tier', 'buyer_segment']),
            models.Index(fields=['engagement_tier', 'last_purchased_at']),
        ]
    
    def save(self, *args, **kwargs):
        if self.county and str(self.county).strip():
            self.city = str(self.county).strip()
        if not self.customer_code:
            # Generate unique customer code
            prefix = 'CUST'
            last_customer = Customer.objects.order_by('-id').first()
            if last_customer and last_customer.customer_code:
                try:
                    last_num = int(last_customer.customer_code.split('-')[-1])
                    new_num = last_num + 1
                except (ValueError, IndexError):
                    new_num = 1
            else:
                new_num = 1
            self.customer_code = f"{prefix}-{str(new_num).zfill(6)}"
        super().save(*args, **kwargs)
    
    def __str__(self):
        return f"{self.name} ({self.customer_code})"
    
    @property
    def total_invoices(self):
        """Get total number of invoices for this customer"""
        return self.invoices.count()
    
    @property
    def total_outstanding(self):
        """Get total outstanding balance"""
        from django.db.models import Sum
        return self.invoices.aggregate(
            total=Sum('balance')
        )['total'] or 0


class Sale(models.Model):
    """Sales transactions"""
    SALE_TYPES = [
        ('pos', 'POS Sale'),
        ('normal', 'Normal Sale'),
    ]

    STATUS_CHOICES = [
        ('holding', 'Holding'),
        ('pending_approval', 'Pending approval'),
        ('awaiting_payment', 'Awaiting payment'),
        ('completed', 'Completed'),
        ('cancelled', 'Cancelled'),
        ('discarded', 'Permanently removed'),
    ]

    REFUND_STATUS_CHOICES = [
        ('none', 'None'),
        ('partial', 'Partially refunded'),
        ('refunded', 'Fully refunded'),
    ]

    ENTRY_SOURCE_CHOICES = [
        ('pos', 'POS'),
        ('billing', 'Billing'),
        ('normal', 'Normal sale'),
        ('backfill', 'Past sale entry'),
        ('field', 'Field sale'),
        ('field_load', 'Field load sale'),
    ]

    CLIENT_CHANNEL_CHOICES = [
        ('web', 'Web'),
        ('mobile', 'Mobile app'),
        ('unknown', 'Unknown'),
    ]
    
    PAYMENT_METHODS = [
        ('cash', 'Cash'),
        ('mpesa', 'M-PESA'),
        ('on_account', 'Debt'),
        ('card', 'Card'),
        ('other', 'Other'),
    ]

    MPESA_DESTINATION_CHOICES = [
        ('', '—'),
        ('till', 'Till'),
        ('bank', 'Bank'),
    ]

    sale_number = models.CharField(max_length=50, unique=True, editable=False, db_index=True)
    status = models.CharField(
        max_length=20,
        choices=STATUS_CHOICES,
        default='completed',
        db_index=True,
        help_text='Holding = draft at the register; pending_approval = waiting for a manager; awaiting_payment = approved, collect funds; completed = stock moved and sale finalised.',
    )
    sale_type = models.CharField(
        max_length=20, 
        choices=SALE_TYPES, 
        default='pos',
        help_text='POS Sale: immediate payment, no invoice. Normal Sale: creates invoice, supports partial payments.'
    )
    branch = models.ForeignKey(
        'settings.Branch',
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name='sales',
        help_text='Branch where sale was made'
    )
    cashier = models.ForeignKey(
        User, 
        on_delete=models.SET_NULL, 
        null=True,
        related_name='sales'
    )
    customer = models.ForeignKey(
        'Customer',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='sales',
        help_text='Customer attached to this sale (optional for walk-in).',
    )
    subtotal = models.DecimalField(
        max_digits=10, 
        decimal_places=2,
        validators=[MinValueValidator(0)]
    )
    tax_amount = models.DecimalField(
        max_digits=10, 
        decimal_places=2, 
        default=0,
        validators=[MinValueValidator(0)]
    )
    discount_amount = models.DecimalField(
        max_digits=10, 
        decimal_places=2, 
        default=0,
        validators=[MinValueValidator(0)]
    )
    total = models.DecimalField(
        max_digits=10, 
        decimal_places=2,
        validators=[MinValueValidator(0)]
    )
    payment_method = models.CharField(max_length=20, choices=PAYMENT_METHODS, default='cash')
    payment_reference = models.CharField(
        max_length=100,
        blank=True,
        help_text='M-Pesa confirmation code for non-cash collection',
    )
    mpesa_destination = models.CharField(
        max_length=16,
        choices=MPESA_DESTINATION_CHOICES,
        blank=True,
        default='',
        help_text='Till or bank when collecting M-Pesa at the sale.',
    )
    payment_receipt_image = models.ImageField(
        upload_to='sale_payment_receipts/',
        blank=True,
        null=True,
        help_text='Screenshot of the M-Pesa / bank payment confirmation at checkout.',
    )
    amount_paid = models.DecimalField(
        max_digits=10, 
        decimal_places=2,
        validators=[MinValueValidator(0)]
    )
    change = models.DecimalField(
        max_digits=10, 
        decimal_places=2, 
        default=0,
        validators=[MinValueValidator(0)]
    )
    delivery_method = models.CharField(
        max_length=50,
        blank=True,
        null=True,
        help_text='Delivery method (pickup, delivery, etc.)'
    )
    delivery_cost = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        default=0,
        validators=[MinValueValidator(0)],
        help_text='Additional cost for delivery'
    )
    shipping_address = models.TextField(
        blank=True,
        null=True,
        help_text='Shipping address for delivery'
    )
    shipping_location = models.CharField(
        max_length=200,
        blank=True,
        null=True,
        help_text='Shipping location/area'
    )
    notes = models.TextField(blank=True)
    occurred_at = models.DateTimeField(
        db_index=True,
        help_text='When the sale actually happened (business date for reports).',
    )
    entry_source = models.CharField(
        max_length=20,
        choices=ENTRY_SOURCE_CHOICES,
        default='pos',
        db_index=True,
    )

    @property
    def is_field_sale(self) -> bool:
        """
        Whether this sale came from a packed field order.

        Returns:
            bool: True only when ``entry_source`` is ``field``. A sale of stock
            the agent was already carrying is not a field order.
        """
        return self.entry_source == 'field'

    @property
    def is_field_load_sale(self) -> bool:
        """
        Whether this sale consumed stock already issued on a field load.

        Returns:
            bool: True only when ``entry_source`` is ``field_load``. Shop stock
            was removed when the load was issued, not when this sale was recorded.
        """
        return self.entry_source == 'field_load'

    @property
    def sale_origin(self) -> str:
        """
        Where the sale belongs in reports.

        Returns:
            str: ``field`` for a packed field order, ``field_load`` for a sale
            from carried stock, otherwise ``shop``. Length 4–10.
        """
        if self.entry_source == 'field_load':
            return 'field_load'
        if self.entry_source == 'field':
            return 'field'
        return 'shop'
    client_channel = models.CharField(
        max_length=16,
        choices=CLIENT_CHANNEL_CHOICES,
        default='unknown',
        db_index=True,
        help_text='Whether this sale was recorded from the web POS or the mobile app.',
    )
    backfill_reason = models.TextField(
        blank=True,
        help_text='Required when entry_source is backfill — why this sale is being entered late.',
    )
    served_by = models.ForeignKey(
        User,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='sales_served',
        help_text='Staff member who made the sale (commission attribution). Defaults to cashier.',
    )
    backfill_receipt_photo = models.ImageField(
        upload_to='sale_backfill/',
        blank=True,
        null=True,
        help_text='Optional photo of the paper receipt for past sale entries.',
    )
    refund_status = models.CharField(
        max_length=20,
        choices=REFUND_STATUS_CHOICES,
        default='none',
        db_index=True,
        help_text='Whether this completed sale has been partially or fully refunded.',
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['created_at']),
            models.Index(fields=['occurred_at']),
            models.Index(fields=['sale_number']),
            models.Index(fields=['cashier', 'created_at']),
            models.Index(fields=['served_by', 'occurred_at']),
            models.Index(fields=['status', 'cashier']),
            # Appraisals / reports: posted_sales().filter(occurred_at__range=…)
            models.Index(
                fields=['status', 'occurred_at'],
                name='sales_sale_status_occurred_idx',
            ),
            models.Index(fields=['refund_status', 'created_at']),
            models.Index(fields=['entry_source', 'occurred_at']),
        ]

    def save(self, *args, **kwargs):
        if not self.sale_number:
            self.sale_number = f"SALE-{uuid.uuid4().hex[:8].upper()}"
        if not self.occurred_at:
            from django.utils import timezone
            self.occurred_at = timezone.now()
        super().save(*args, **kwargs)

    @property
    def is_late_entry(self) -> bool:
        return self.entry_source == 'backfill'

    @property
    def attributed_staff(self):
        """Staff credited for this sale (served_by or cashier)."""
        return self.served_by or self.cashier

    def __str__(self):
        return f"{self.sale_number} - {self.total} KES"

    @property
    def item_count(self):
        """Get total number of items in sale"""
        from django.db.models import Sum
        return self.items.aggregate(total=Sum('quantity'))['total'] or 0

    @property
    def amount_refunded(self):
        from django.db.models import Sum

        total = self.refunds.aggregate(s=Sum('amount'))['s']
        return total or Decimal('0')

    def refundable_remaining(self):
        """Amount that can still be refunded on this sale."""
        return max(Decimal('0'), self.total - self.amount_refunded)


class SaleItem(models.Model):
    """Items in a sale"""
    sale = models.ForeignKey(
        Sale, 
        on_delete=models.CASCADE, 
        related_name='items'
    )
    product = models.ForeignKey(
        Product, 
        on_delete=models.CASCADE,
        related_name='sale_items'
    )
    variant = models.ForeignKey(
        ProductVariant,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='sale_items',
        help_text='Product variant (size/color) if applicable'
    )
    size = models.ForeignKey(
        'products.Size',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        help_text='Size (stored for historical records)'
    )
    color = models.ForeignKey(
        'products.Color',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        help_text='Color (stored for historical records)'
    )
    quantity = models.IntegerField(validators=[MinValueValidator(1)])
    unit_price = models.DecimalField(
        max_digits=10, 
        decimal_places=2,
        validators=[MinValueValidator(0)]
    )
    unit_cost = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        null=True,
        blank=True,
        validators=[MinValueValidator(0)],
        help_text='Layer COGS for this line (FIFO stock layer at sale time).',
    )
    subtotal = models.DecimalField(
        max_digits=10, 
        decimal_places=2,
        validators=[MinValueValidator(0)]
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['created_at']

    def __str__(self):
        variant_info = ""
        if self.variant:
            variant_parts = []
            if self.variant.size:
                variant_parts.append(f"Size: {self.variant.size.name}")
            if self.variant.color:
                variant_parts.append(f"Color: {self.variant.color.name}")
            if variant_parts:
                variant_info = f" ({', '.join(variant_parts)})"
        return f"{self.product.name}{variant_info} x {self.quantity} = {self.subtotal} KES"

    def save(self, *args, **kwargs):
        # Auto-calculate subtotal
        self.subtotal = self.quantity * self.unit_price
        
        # Store size and color from variant if variant is set
        if self.variant:
            self.size = self.variant.size
            self.color = self.variant.color
        
        super().save(*args, **kwargs)


class SaleItemLayerAllocation(models.Model):
    """FIFO layer slice consumed by a sale line (supports cross-layer lines)."""

    sale_item = models.ForeignKey(
        SaleItem,
        on_delete=models.CASCADE,
        related_name='layer_allocations',
    )
    stock_layer = models.ForeignKey(
        'inventory.StockLayer',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='sale_allocations',
    )
    quantity = models.PositiveIntegerField()
    qty_returned = models.PositiveIntegerField(
        default=0,
        help_text='Units already restored to the layer via refunds.',
    )
    unit_cost = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        validators=[MinValueValidator(0)],
    )
    unit_sell_price = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        validators=[MinValueValidator(0)],
    )

    class Meta:
        ordering = ['id']

    def __str__(self):
        return f'SaleItem {self.sale_item_id} × {self.quantity} @ cost {self.unit_cost}'


class SaleRefund(models.Model):
    """Refund record — original sale row stays immutable for audit/reporting."""

    REFUND_TYPE_CHOICES = [
        ('full', 'Full refund'),
        ('partial', 'Partial refund'),
        ('rollback', 'Rollback'),
    ]

    sale = models.ForeignKey(Sale, on_delete=models.PROTECT, related_name='refunds')
    refund_number = models.CharField(max_length=50, unique=True, editable=False, db_index=True)
    refund_type = models.CharField(max_length=20, choices=REFUND_TYPE_CHOICES)
    amount = models.DecimalField(max_digits=10, decimal_places=2, validators=[MinValueValidator(0)])
    reason = models.TextField()
    refunded_by = models.ForeignKey(
        User,
        on_delete=models.SET_NULL,
        null=True,
        related_name='sale_refunds_processed',
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ['-created_at']

    def save(self, *args, **kwargs):
        if not self.refund_number:
            self.refund_number = f"RF-{uuid.uuid4().hex[:8].upper()}"
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.refund_number} ({self.amount})"


class SaleRefundItem(models.Model):
    """Line-level refund detail."""

    refund = models.ForeignKey(SaleRefund, on_delete=models.CASCADE, related_name='items')
    sale_item = models.ForeignKey(
        SaleItem,
        on_delete=models.PROTECT,
        related_name='refund_lines',
    )
    product = models.ForeignKey(Product, on_delete=models.PROTECT)
    variant = models.ForeignKey(
        ProductVariant,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
    )
    quantity = models.PositiveIntegerField()
    unit_price = models.DecimalField(max_digits=10, decimal_places=2)
    subtotal = models.DecimalField(max_digits=10, decimal_places=2)

    class Meta:
        ordering = ['id']


class Invoice(models.Model):
    """Invoices for sales with payment tracking"""
    STATUS_CHOICES = [
        ('draft', 'Draft'),
        ('sent', 'Sent'),
        ('partial', 'Partially Paid'),
        ('paid', 'Paid'),
        ('overdue', 'Overdue'),
        ('cancelled', 'Cancelled'),
    ]
    
    invoice_number = models.CharField(max_length=50, unique=True, editable=False, db_index=True)
    branch = models.ForeignKey(
        'settings.Branch',
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name='invoices',
        help_text='Branch where invoice was created'
    )
    sale = models.ForeignKey(
        Sale,
        on_delete=models.CASCADE,
        related_name='invoices',
        null=True,
        blank=True,
        help_text='Original sale if invoice was generated from a sale'
    )
    customer = models.ForeignKey(
        'Customer',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='invoices',
        help_text='Customer for this invoice'
    )
    # Keep these fields for backward compatibility and quick reference
    customer_name = models.CharField(max_length=200, blank=True, help_text='Customer name (auto-filled from customer)')
    customer_email = models.EmailField(blank=True, help_text='Customer email (auto-filled from customer)')
    customer_phone = models.CharField(max_length=20, blank=True, help_text='Customer phone (auto-filled from customer)')
    customer_address = models.TextField(blank=True, help_text='Customer address (auto-filled from customer)')
    
    subtotal = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        validators=[MinValueValidator(0)]
    )
    tax_amount = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        default=0,
        validators=[MinValueValidator(0)]
    )
    discount_amount = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        default=0,
        validators=[MinValueValidator(0)]
    )
    total = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        validators=[MinValueValidator(0)]
    )
    amount_paid = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        default=0,
        validators=[MinValueValidator(0)],
        help_text='Total amount paid so far'
    )
    balance = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        default=0,
        validators=[MinValueValidator(0)],
        help_text='Remaining balance'
    )
    
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='draft')
    due_date = models.DateField(null=True, blank=True)
    issued_date = models.DateField(null=True, blank=True)
    notes = models.TextField(blank=True)
    
    created_by = models.ForeignKey(
        User,
        on_delete=models.SET_NULL,
        null=True,
        related_name='invoices_created'
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)
    
    class Meta:
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['invoice_number']),
            models.Index(fields=['status']),
            models.Index(fields=['due_date']),
            models.Index(fields=['created_at']),
        ]
    
    def save(self, *args, **kwargs):
        if not self.invoice_number:
            self.invoice_number = f"INV-{uuid.uuid4().hex[:8].upper()}"
        
        # Auto-fill customer details from customer object if customer is set
        if self.customer:
            if not self.customer_name:
                self.customer_name = self.customer.name
            if not self.customer_email:
                self.customer_email = self.customer.email
            if not self.customer_phone:
                self.customer_phone = self.customer.phone
            if not self.customer_address:
                self.customer_address = self.customer.address
        
        # Calculate balance
        self.balance = self.total - self.amount_paid
        
        # Update status based on payment
        if self.amount_paid == 0:
            if self.status not in ['draft', 'cancelled']:
                self.status = 'sent'
        elif self.amount_paid >= self.total:
            self.status = 'paid'
            self.balance = Decimal('0')
        elif self.amount_paid > 0:
            self.status = 'partial'
        
        # Check if overdue
        if self.due_date and self.balance > 0:
            from django.utils import timezone
            if timezone.now().date() > self.due_date:
                if self.status not in ['paid', 'cancelled']:
                    self.status = 'overdue'
        
        super().save(*args, **kwargs)
    
    def __str__(self):
        return f"{self.invoice_number} - {self.total} KES ({self.status})"
    
    @property
    def payment_percentage(self):
        """Get payment percentage"""
        if self.total == 0:
            return 0
        return (self.amount_paid / self.total) * 100
    
    @property
    def is_fully_paid(self):
        """Check if invoice is fully paid"""
        return self.amount_paid >= self.total
    
    @property
    def is_overdue(self):
        """Check if invoice is overdue"""
        if not self.due_date or self.is_fully_paid:
            return False
        from django.utils import timezone
        return timezone.now().date() > self.due_date


class InvoiceItem(models.Model):
    """Items in an invoice"""
    invoice = models.ForeignKey(
        Invoice,
        on_delete=models.CASCADE,
        related_name='items'
    )
    product = models.ForeignKey(
        Product,
        on_delete=models.CASCADE,
        related_name='invoice_items'
    )
    variant = models.ForeignKey(
        ProductVariant,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='invoice_items'
    )
    size = models.ForeignKey(
        'products.Size',
        on_delete=models.SET_NULL,
        null=True,
        blank=True
    )
    color = models.ForeignKey(
        'products.Color',
        on_delete=models.SET_NULL,
        null=True,
        blank=True
    )
    quantity = models.IntegerField(validators=[MinValueValidator(1)])
    unit_price = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        validators=[MinValueValidator(0)]
    )
    subtotal = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        validators=[MinValueValidator(0)]
    )
    description = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    
    class Meta:
        ordering = ['created_at']
    
    def save(self, *args, **kwargs):
        # Auto-calculate subtotal
        self.subtotal = self.quantity * self.unit_price
        
        # Store size and color from variant if variant is set
        if self.variant:
            self.size = self.variant.size
            self.color = self.variant.color
        
        super().save(*args, **kwargs)
    
    def __str__(self):
        variant_info = ""
        if self.variant:
            variant_parts = []
            if self.variant.size:
                variant_parts.append(f"Size: {self.variant.size.name}")
            if self.variant.color:
                variant_parts.append(f"Color: {self.variant.color.name}")
            if variant_parts:
                variant_info = f" ({', '.join(variant_parts)})"
        return f"{self.product.name}{variant_info} x {self.quantity} = {self.subtotal} KES"


class Payment(models.Model):
    """Payments made against invoices"""
    PAYMENT_METHODS = [
        ('cash', 'Cash'),
        ('mpesa', 'M-PESA'),
        ('bank_transfer', 'Bank Transfer'),
        ('other', 'Other'),
    ]
    
    invoice = models.ForeignKey(
        Invoice,
        on_delete=models.CASCADE,
        related_name='payments'
    )
    amount = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        validators=[MinValueValidator(0)]
    )
    payment_method = models.CharField(max_length=20, choices=PAYMENT_METHODS, default='cash')
    payment_date = models.DateField()
    reference = models.CharField(max_length=100, blank=True, help_text='Payment reference number')
    notes = models.TextField(blank=True)
    
    recorded_by = models.ForeignKey(
        User,
        on_delete=models.SET_NULL,
        null=True,
        related_name='payments_recorded'
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    
    class Meta:
        ordering = ['-payment_date', '-created_at']
        indexes = [
            models.Index(fields=['invoice', 'payment_date']),
            models.Index(fields=['payment_date']),
        ]
    
    def save(self, *args, **kwargs):
        super().save(*args, **kwargs)
        # Update invoice amount_paid
        invoice = self.invoice
        invoice.amount_paid = invoice.payments.aggregate(
            total=models.Sum('amount')
        )['total'] or Decimal('0')
        invoice.save()
        
        # Note: Journal entries for payments are created in PaymentViewSet.create()
        # Initial payments from sales are handled by the sale journal entry
        # This ensures we don't double-count payments
    
    def delete(self, *args, **kwargs):
        invoice = self.invoice
        super().delete(*args, **kwargs)
        # Recalculate invoice amount_paid
        invoice.amount_paid = invoice.payments.aggregate(
            total=models.Sum('amount')
        )['total'] or Decimal('0')
        invoice.save()
    
    def __str__(self):
        return f"Payment of {self.amount} KES for {self.invoice.invoice_number} on {self.payment_date}"


class PaymentPlan(models.Model):
    """Payment plans for invoices with installments"""
    FREQUENCY_CHOICES = [
        ('daily', 'Daily'),
        ('weekly', 'Weekly'),
        ('biweekly', 'Bi-Weekly'),
        ('monthly', 'Monthly'),
        ('quarterly', 'Quarterly'),
        ('custom', 'Custom'),
    ]
    
    invoice = models.OneToOneField(
        Invoice,
        on_delete=models.CASCADE,
        related_name='payment_plan',
        help_text='Invoice this payment plan is for'
    )
    total_amount = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        validators=[MinValueValidator(0)],
        help_text='Total amount to be paid in installments'
    )
    number_of_installments = models.IntegerField(
        validators=[MinValueValidator(1)],
        help_text='Total number of installments'
    )
    installment_amount = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        validators=[MinValueValidator(0)],
        help_text='Amount per installment'
    )
    frequency = models.CharField(
        max_length=20,
        choices=FREQUENCY_CHOICES,
        default='monthly',
        help_text='Payment frequency'
    )
    start_date = models.DateField(help_text='Date of first payment')
    next_payment_date = models.DateField(
        null=True,
        blank=True,
        help_text='Next payment due date'
    )
    last_payment_date = models.DateField(
        null=True,
        blank=True,
        help_text='Date of last payment'
    )
    completed_installments = models.IntegerField(
        default=0,
        help_text='Number of installments completed'
    )
    is_active = models.BooleanField(
        default=True,
        help_text='Whether this payment plan is active'
    )
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(
        User,
        on_delete=models.SET_NULL,
        null=True,
        related_name='payment_plans_created'
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    
    class Meta:
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['invoice']),
            models.Index(fields=['next_payment_date']),
            models.Index(fields=['is_active']),
        ]
    
    def save(self, *args, **kwargs):
        # Calculate next payment date if not set
        if not self.next_payment_date and self.is_active:
            from django.utils import timezone
            from datetime import timedelta
            
            if self.completed_installments == 0:
                self.next_payment_date = self.start_date
            else:
                # Calculate next payment based on frequency
                last_payment = self.start_date
                if self.last_payment_date:
                    last_payment = self.last_payment_date
                
                if self.frequency == 'daily':
                    self.next_payment_date = last_payment + timedelta(days=1)
                elif self.frequency == 'weekly':
                    self.next_payment_date = last_payment + timedelta(weeks=1)
                elif self.frequency == 'biweekly':
                    self.next_payment_date = last_payment + timedelta(weeks=2)
                elif self.frequency == 'monthly':
                    # Add approximately 30 days
                    self.next_payment_date = last_payment + timedelta(days=30)
                elif self.frequency == 'quarterly':
                    self.next_payment_date = last_payment + timedelta(days=90)
        
        super().save(*args, **kwargs)
    
    def __str__(self):
        return f"Payment Plan for {self.invoice.invoice_number} - {self.completed_installments}/{self.number_of_installments} installments"
    
    @property
    def remaining_installments(self):
        """Get remaining number of installments"""
        return self.number_of_installments - self.completed_installments
    
    @property
    def is_complete(self):
        """Check if payment plan is complete"""
        return self.completed_installments >= self.number_of_installments or self.invoice.is_fully_paid


class PaymentReminder(models.Model):
    """Reminders for upcoming or overdue payments"""
    REMINDER_TYPES = [
        ('upcoming', 'Upcoming Payment'),
        ('overdue', 'Overdue Payment'),
        ('custom', 'Custom Reminder'),
    ]
    
    STATUS_CHOICES = [
        ('pending', 'Pending'),
        ('sent', 'Sent'),
        ('dismissed', 'Dismissed'),
    ]
    
    invoice = models.ForeignKey(
        Invoice,
        on_delete=models.CASCADE,
        related_name='reminders',
        help_text='Invoice this reminder is for'
    )
    payment_plan = models.ForeignKey(
        PaymentPlan,
        on_delete=models.CASCADE,
        related_name='reminders',
        null=True,
        blank=True,
        help_text='Payment plan if reminder is for installment'
    )
    reminder_type = models.CharField(
        max_length=20,
        choices=REMINDER_TYPES,
        default='upcoming'
    )
    reminder_date = models.DateField(help_text='Date when reminder should be sent')
    due_date = models.DateField(help_text='Payment due date')
    amount_due = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        validators=[MinValueValidator(0)],
        help_text='Amount due on this date'
    )
    status = models.CharField(
        max_length=20,
        choices=STATUS_CHOICES,
        default='pending'
    )
    message = models.TextField(blank=True, help_text='Custom reminder message')
    sent_at = models.DateTimeField(null=True, blank=True)
    created_by = models.ForeignKey(
        User,
        on_delete=models.SET_NULL,
        null=True,
        related_name='reminders_created'
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    
    class Meta:
        ordering = ['reminder_date', '-created_at']
        indexes = [
            models.Index(fields=['invoice', 'reminder_date']),
            models.Index(fields=['status']),
            models.Index(fields=['reminder_date']),
        ]
    
    def __str__(self):
        return f"Reminder for {self.invoice.invoice_number} - {self.reminder_type} on {self.reminder_date}"
    
    @property
    def is_overdue(self):
        """Check if reminder is for overdue payment"""
        from django.utils import timezone
        return timezone.now().date() > self.due_date
    
    @property
    def days_until_due(self):
        """Get days until payment is due"""
        from django.utils import timezone
        delta = self.due_date - timezone.now().date()
        return delta.days


class CustomerWalletTransaction(models.Model):
    """Track customer wallet transactions (credits and debits)"""
    TRANSACTION_TYPES = [
        ('credit', 'Credit (Added to Wallet)'),
        ('debit', 'Debit (Used from Wallet)'),
    ]
    
    SOURCE_TYPES = [
        ('overpayment', 'Overpayment from Sale'),
        ('debt', 'Unpaid Sale Balance'),
        ('debt_settlement', 'Debt Payment Received'),
        ('refund', 'Refund'),
        ('manual', 'Manual Adjustment'),
        ('payment', 'Payment from Wallet'),
        ('other', 'Other'),
    ]
    
    customer = models.ForeignKey(
        Customer,
        on_delete=models.CASCADE,
        related_name='wallet_transactions'
    )
    transaction_type = models.CharField(max_length=20, choices=TRANSACTION_TYPES)
    source_type = models.CharField(max_length=20, choices=SOURCE_TYPES, default='other')
    amount = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        validators=[MinValueValidator(Decimal('0.00'))]
    )
    balance_after = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        help_text='Wallet balance after this transaction'
    )
    sale = models.ForeignKey(
        Sale,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='wallet_transactions',
        help_text='Sale that triggered this transaction (if applicable)'
    )
    invoice = models.ForeignKey(
        Invoice,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='wallet_transactions',
        help_text='Invoice related to this transaction (if applicable)'
    )
    reference = models.CharField(max_length=100, blank=True, help_text='Reference number or code')
    payment_method = models.CharField(
        max_length=20,
        blank=True,
        default='',
        help_text='How a debt settlement was paid (cash / mpesa). Blank for non-settlement rows.',
    )
    payer_name = models.CharField(
        max_length=120,
        blank=True,
        default='',
        help_text='Name of the person who paid (may differ from the customer on file).',
    )
    payer_phone = models.CharField(
        max_length=32,
        blank=True,
        default='',
        help_text='Phone number of the person who paid.',
    )
    mpesa_destination = models.CharField(
        max_length=16,
        blank=True,
        default='',
        choices=[
            ('till', 'Till'),
            ('bank', 'Bank'),
        ],
        help_text='For M-Pesa codes: till or bank. Blank for cash / non-code flows.',
    )
    notes = models.TextField(blank=True, help_text='Transaction notes')
    receipt_image = models.ImageField(
        upload_to='debt_receipts/',
        blank=True,
        null=True,
        help_text='Screenshot or photo of the M-Pesa (or other) repayment receipt.',
    )
    occurred_at = models.DateTimeField(
        null=True,
        blank=True,
        db_index=True,
        help_text=(
            'Business time the customer paid. May differ from created_at when '
            'staff record a past-day repayment. Null on legacy rows — use created_at.'
        ),
    )
    created_by = models.ForeignKey(
        User,
        on_delete=models.SET_NULL,
        null=True,
        related_name='wallet_transactions_created'
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    @property
    def effective_occurred_at(self):
        """Business payment time (occurred_at), else recorded-at for legacy rows."""
        return self.occurred_at or self.created_at
    
    class Meta:
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['customer', 'created_at']),
            models.Index(fields=['sale']),
            models.Index(fields=['invoice']),
            models.Index(fields=['source_type', 'created_at']),
            models.Index(fields=['source_type', 'occurred_at']),
            models.Index(fields=['mpesa_destination', 'reference']),
        ]
    
    def __str__(self):
        return f"{self.customer.name} - {self.get_transaction_type_display()} {self.amount} KES ({self.get_source_type_display()})"


class DebtSettlementAllocation(models.Model):
    """Which POS sale(s) a debt_settlement payment was applied to (FIFO trail)."""

    wallet_transaction = models.ForeignKey(
        CustomerWalletTransaction,
        on_delete=models.CASCADE,
        related_name='sale_allocations',
        limit_choices_to={'source_type': 'debt_settlement'},
    )
    sale = models.ForeignKey(
        Sale,
        on_delete=models.CASCADE,
        related_name='debt_settlement_allocations',
    )
    amount = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        validators=[MinValueValidator(Decimal('0.01'))],
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['id']
        indexes = [
            models.Index(fields=['wallet_transaction']),
            models.Index(fields=['sale']),
        ]

    def __str__(self):
        return f'{self.wallet_transaction_id} → {self.sale_id}: {self.amount}'


class CallBookSettings(models.Model):
    """
    Store tuning for the weekly call book.

    One row (pk=1). ``unlocated_weekday`` is where customers with a blank or
    invalid Kenya location are listed so they are not skipped. ``hold_minutes``
    is how long copying a number reserves that customer for one staff member.
    """

    unlocated_weekday = models.PositiveSmallIntegerField(
        default=0,
        validators=[MinValueValidator(0), MaxValueValidator(4)],
        help_text='0=Monday … 4=Friday. Customers with no valid ward land here.',
    )
    hold_minutes = models.PositiveSmallIntegerField(
        default=5,
        validators=[MinValueValidator(1), MaxValueValidator(30)],
        help_text=(
            'Legacy tuning field (1–30). Opening a customer now claims them '
            'until the end of the Nairobi day regardless of this value.'
        ),
    )

    class Meta:
        verbose_name = 'Call book settings'
        verbose_name_plural = 'Call book settings'

    def save(self, *args, **kwargs):
        """
        Persist the singleton row.

        Args:
            *args: Passed to ``Model.save``.
            **kwargs: Passed to ``Model.save``.

        Returns:
            None. Forces ``pk`` to 1. Side effect: writes one settings row.
        """
        self.pk = 1
        super().save(*args, **kwargs)

    def __str__(self):
        """
        Returns:
            str: Weekday index and hold length. Under 80 characters.
        """
        return f'Call book: unlocated day {self.unlocated_weekday}, hold {self.hold_minutes}m'

    @classmethod
    def load(cls):
        """
        Return the singleton, creating it with defaults when missing.

        Returns:
            CallBookSettings: The pk=1 row. Side effect: may insert one row.
        """
        obj, _created = cls.objects.get_or_create(
            pk=1,
            defaults={'unlocated_weekday': 0, 'hold_minutes': 5},
        )
        return obj


class CallDayPlan(models.Model):
    """
    Assigns a county, sub-county, or ward to a Monday–Friday call day.

    A row with a ward is the most specific. A row with only a county covers
    that county where no tighter row matches. Customers that match nothing
    fall through to a stable hash of their location across Monday–Friday.
    """

    weekday = models.PositiveSmallIntegerField(
        validators=[MinValueValidator(0), MaxValueValidator(4)],
        help_text='0=Monday … 4=Friday. Saturday and Sunday are not call days.',
    )
    county = models.CharField(max_length=100, blank=True, default='')
    sub_county = models.CharField(max_length=100, blank=True, default='')
    ward = models.CharField(max_length=100, blank=True, default='')

    class Meta:
        ordering = ['weekday', 'county', 'sub_county', 'ward']
        constraints = [
            models.UniqueConstraint(
                fields=['county', 'sub_county', 'ward'],
                name='calldayplan_location_uniq',
            ),
        ]

    def __str__(self):
        """
        Returns:
            str: Weekday and location, at most 200 characters.
        """
        place = ', '.join(
            part for part in (self.ward, self.sub_county, self.county) if part
        )
        return f'{self.weekday}: {place or "blank"}'


class CustomerCall(models.Model):
    """
    One phone attempt. Any outcome this Monday–Sunday counts as called.

    ``week_start`` is the Monday (Africa/Nairobi) of ``called_at``. The book
    derives “called this week” from that date, so Monday starts a fresh list
    without anyone clearing a checkbox. The summary stays for the next week.
    """

    OUTCOME_CALLED = 'called'
    OUTCOME_ASK_LATER = 'ask_later'
    OUTCOME_NO_ANSWER = 'no_answer'
    OUTCOME_UNREACHABLE = 'unreachable'
    OUTCOME_CHOICES = [
        (OUTCOME_CALLED, 'Called'),
        (OUTCOME_ASK_LATER, 'Call later'),
        (OUTCOME_NO_ANSWER, 'No answer'),
        (OUTCOME_UNREACHABLE, 'Unreachable'),
    ]

    customer = models.ForeignKey(
        Customer,
        on_delete=models.CASCADE,
        related_name='calls',
    )
    called_by = models.ForeignKey(
        User,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='customer_calls',
    )
    called_at = models.DateTimeField(
        default=timezone.now,
        db_index=True,
        help_text='When the call was recorded in Africa/Nairobi.',
    )
    week_start = models.DateField(
        db_index=True,
        help_text='Monday of the call week in Africa/Nairobi.',
    )
    outcome = models.CharField(max_length=20, choices=OUTCOME_CHOICES)
    request_summary = models.CharField(
        max_length=500,
        blank=True,
        default='',
        help_text='What they asked for, or a note to ask later. 0–500 characters.',
    )
    follow_up_on = models.DateField(
        null=True,
        blank=True,
        help_text='Optional date to call again. Blank, or today through 90 days ahead.',
    )
    follow_up_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text='When a call-later should return to the top of the list. Blank unless the outcome is call later.',
    )

    class Meta:
        ordering = ['-called_at']
        indexes = [
            models.Index(fields=['customer', 'week_start']),
            models.Index(fields=['week_start', 'called_at']),
        ]

    def __str__(self):
        """
        Returns:
            str: Customer id, outcome, and week start. Under 80 characters.
        """
        return f'{self.customer_id} {self.outcome} {self.week_start}'


class CallHold(models.Model):
    """
    Same-day claim so two people do not dial the same shop on one day.

    One row per customer. Expiry is end of the Nairobi calendar day when
    claimed. Expired rows do not block. Marking the call deletes the hold;
    a second person is still blocked that day by the recorded call.
    """

    customer = models.OneToOneField(
        Customer,
        on_delete=models.CASCADE,
        related_name='call_hold',
    )
    held_by = models.ForeignKey(
        User,
        on_delete=models.CASCADE,
        related_name='call_holds',
    )
    expires_at = models.DateTimeField(db_index=True)

    def __str__(self):
        """
        Returns:
            str: Customer id and expiry. Under 80 characters.
        """
        return f'hold {self.customer_id} until {self.expires_at}'
