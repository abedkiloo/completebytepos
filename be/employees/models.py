from django.db import models
from django.db.models import Q
from django.conf import settings
from django.core.validators import EmailValidator, MinValueValidator
from decimal import Decimal


def _check(name, q):
    """Build a CheckConstraint for Django 4 or 5."""
    try:
        return models.CheckConstraint(condition=q, name=name)
    except TypeError:
        return models.CheckConstraint(check=q, name=name)


class Employee(models.Model):
    """
    Staff roster row used by payroll, appraisals, and HR screens.

    Optionally links 1:1 to a login ``User`` (``related_name='employee_record'``).
    ``employee_id`` is the internal staff code (unique), not national ID
    (``id_number``). ``salary`` is monthly basic when set (Decimal ≥ 0).

    Status is soft lifecycle only (``active`` / ``inactive`` / ``on_leave`` /
    ``terminated``); hard delete is gated by module feature flags on the API.
    """

    STATUS_CHOICES = [
        ('active', 'Active'),
        ('inactive', 'Inactive'),
        ('on_leave', 'On Leave'),
        ('terminated', 'Terminated'),
    ]
    
    DEPARTMENT_CHOICES = [
        ('production', 'Production'),
        ('sales', 'Sales'),
        ('admin', 'Administration'),
        ('finance', 'Finance'),
        ('management', 'Management'),
        ('other', 'Other'),
    ]
    
    # Optional link to a login account (Users → make employee)
    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='employee_record',
        help_text='Login user linked to this employee (payslips, appraisals)',
    )

    # Basic Information
    employee_id = models.CharField(
        max_length=50,
        unique=True,
        help_text='Internal staff code (e.g. EMP-0042) — not national ID',
    )
    first_name = models.CharField(max_length=100)
    last_name = models.CharField(max_length=100)
    email = models.EmailField(
        validators=[EmailValidator()],
        blank=True,
        help_text='Personal / work email for payslips and contact',
    )
    id_number = models.CharField(
        max_length=40,
        blank=True,
        help_text='National ID / passport number (personal identity document)',
    )
    phone = models.CharField(max_length=20, blank=True)
    
    # Employment Details
    position = models.CharField(max_length=100, help_text='Job title/position')
    department = models.CharField(max_length=50, choices=DEPARTMENT_CHOICES, default='other')
    hire_date = models.DateField(help_text='Date of hire')
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='active')
    
    # Compensation
    salary = models.DecimalField(
        max_digits=10, 
        decimal_places=2, 
        validators=[MinValueValidator(Decimal('0.00'))],
        null=True,
        blank=True,
        help_text='Monthly salary'
    )

    # Optional bank details for payslips
    bank_name = models.CharField(max_length=120, blank=True)
    bank_account = models.CharField(max_length=60, blank=True)

    # Optional multi-tenant link (null = default / shared store)
    tenant = models.ForeignKey(
        'settings.Tenant',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='employees',
        help_text='Company this employee belongs to (optional)',
    )
    
    # Additional Information
    address = models.TextField(blank=True)
    notes = models.TextField(blank=True, help_text='Additional notes about the employee')
    
    # Audit Fields
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='employees_created'
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    
    class Meta:
        ordering = ['-created_at']
        verbose_name = 'Employee'
        verbose_name_plural = 'Employees'
        indexes = [
            models.Index(fields=['employee_id']),
            models.Index(fields=['status']),
            models.Index(fields=['department']),
        ]
    
    def __str__(self):
        return f"{self.employee_id} - {self.first_name} {self.last_name}"
    
    @property
    def full_name(self):
        """Display name: ``first_name`` + space + ``last_name`` (may be blank parts)."""
        return f"{self.first_name} {self.last_name}"
    
    @property
    def is_active(self):
        """True only when ``status == 'active'`` (not on_leave / inactive / terminated)."""
        return self.status == 'active'


class LeaveRequest(models.Model):
    """
    One calendar day off, either leave or sick.

    A staff request waits for a manager. A manager request waits for a
    director. The person who asked cannot decide their own day.
    Staff and manager notes are each 0–1000 characters.
    """

    KIND_LEAVE = 'leave'
    KIND_SICK = 'sick'
    KIND_CHOICES = [
        (KIND_LEAVE, 'Day off'),
        (KIND_SICK, 'Sick day'),
    ]
    STATUS_PENDING = 'pending'
    STATUS_APPROVED = 'approved'
    STATUS_REJECTED = 'rejected'
    STATUS_CHOICES = [
        (STATUS_PENDING, 'Pending'),
        (STATUS_APPROVED, 'Approved'),
        (STATUS_REJECTED, 'Rejected'),
    ]

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='leave_requests',
    )
    kind = models.CharField(max_length=8, choices=KIND_CHOICES)
    day = models.DateField()
    note = models.CharField(max_length=1000, blank=True)
    status = models.CharField(
        max_length=12,
        choices=STATUS_CHOICES,
        default=STATUS_PENDING,
        db_index=True,
    )
    decision_note = models.CharField(max_length=1000, blank=True)
    decided_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='leave_decisions',
    )
    decided_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-created_at']
        constraints = [
            _check('leave_request_kind', Q(kind__in=['leave', 'sick'])),
            _check('leave_request_status', Q(status__in=['pending', 'approved', 'rejected'])),
        ]

    def __str__(self):
        return f'{self.user_id} {self.kind} {self.day}'
