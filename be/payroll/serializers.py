"""DRF serializers for payroll settings, packages, runs, and payslips."""

from rest_framework import serializers

from payroll.engine import normalize_rate
from payroll.models import (
    EmployeePayAssignment,
    PayComponent,
    PayrollRun,
    PayrollSettings,
    Payslip,
    PayslipLine,
    RolePayPackage,
    RolePayPackageLine,
    StatutoryRule,
)


class PayrollSettingsSerializer(serializers.ModelSerializer):
    class Meta:
        model = PayrollSettings
        fields = [
            'id',
            'tenant',
            'currency',
            'pay_day',
            'prorate_mid_join',
            'min_month_days',
            'statutory_enabled',
            'include_appraisal_bonus',
            'include_sales_commission',
            'sales_commission_template',
            'letterhead_line',
            'created_at',
            'updated_at',
        ]
        read_only_fields = ['id', 'created_at', 'updated_at']

    def validate_min_month_days(self, value):
        """
        Enforce at-least-four-weeks month floor (28–31 days).

        Args:
            value: Proposed min_month_days (int).

        Returns:
            Validated int in 28–31.

        Raises:
            serializers.ValidationError: Outside 28–31.
        """
        if value is None:
            return 28
        n = int(value)
        if n < 28 or n > 31:
            raise serializers.ValidationError(
                'A pay month must be at least 4 weeks (28 days) and at most 31.'
            )
        return n

    def validate_sales_commission_template(self, value):
        """
        Normalize the editable daily-band (or percent) commission template.

        Args:
            value: Mapping or empty.

        Returns:
            Normalized template dict.
        """
        from payroll.commission_template import normalize_commission_template

        if value in (None, '', {}):
            return normalize_commission_template(None)
        if not isinstance(value, dict):
            raise serializers.ValidationError('Commission template must be an object.')
        return normalize_commission_template(value)

    def to_representation(self, instance):
        data = super().to_representation(instance)
        from payroll.commission_template import normalize_commission_template

        data['sales_commission_template'] = normalize_commission_template(
            getattr(instance, 'sales_commission_template', None) or None
        )
        return data


class PayComponentSerializer(serializers.ModelSerializer):
    class Meta:
        model = PayComponent
        fields = [
            'id',
            'code',
            'name',
            'kind',
            'calculation_type',
            'default_amount',
            'default_rate',
            'is_taxable',
            'is_statutory',
            'is_active',
            'sort_order',
            'description',
            'created_at',
            'updated_at',
        ]
        read_only_fields = ['id', 'created_at', 'updated_at']

    def validate_default_rate(self, value):
        """
        Store percent rates as fractions (``15`` → ``0.15``).

        Args:
            value: Posted rate; ``None`` stays None.

        Returns:
            Normalized Decimal fraction, or None.
        """
        if value in (None, ''):
            return value
        return normalize_rate(value)

    def validate_code(self, value):
        code = (value or '').strip().upper().replace(' ', '_')
        if not code:
            raise serializers.ValidationError('Code is required.')
        if len(code) > 40:
            raise serializers.ValidationError('Code must be 40 characters or fewer.')
        qs = PayComponent.objects.filter(code__iexact=code)
        if self.instance:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError(f'Component code “{code}” already exists.')
        return code

    def create(self, validated_data):
        # Custom allowances/deductions are never statutory by default.
        validated_data.setdefault('is_statutory', False)
        validated_data.setdefault('is_active', True)
        validated_data.setdefault('calculation_type', PayComponent.CALC_FIXED)
        return super().create(validated_data)


class RolePayPackageLineSerializer(serializers.ModelSerializer):
    component_code = serializers.CharField(source='component.code', read_only=True)
    component_name = serializers.CharField(source='component.name', read_only=True)
    component_kind = serializers.CharField(source='component.kind', read_only=True)

    class Meta:
        model = RolePayPackageLine
        fields = [
            'id',
            'package',
            'component',
            'component_code',
            'component_name',
            'component_kind',
            'amount',
            'rate',
            'is_active',
            'notes',
            'sort_order',
        ]
        read_only_fields = ['id']

    def validate_rate(self, value):
        """Normalize package percent overrides (``15`` → ``0.15``)."""
        if value in (None, ''):
            return value
        return normalize_rate(value)


class RolePayPackageSerializer(serializers.ModelSerializer):
    role_name = serializers.CharField(source='role.name', read_only=True)
    display_name = serializers.SerializerMethodField()
    lines = RolePayPackageLineSerializer(many=True, read_only=True)
    line_count = serializers.SerializerMethodField()

    class Meta:
        model = RolePayPackage
        fields = [
            'id',
            'role',
            'role_name',
            'name',
            'display_name',
            'default_basic',
            'is_active',
            'notes',
            'lines',
            'line_count',
            'created_at',
            'updated_at',
        ]
        read_only_fields = ['id', 'created_at', 'updated_at']

    def get_display_name(self, obj):
        return obj.display_name()

    def get_line_count(self, obj):
        if hasattr(obj, '_prefetched_objects_cache') and 'lines' in obj._prefetched_objects_cache:
            return len(obj.lines.all())
        return obj.lines.count()


class RolePayPackageWriteSerializer(serializers.ModelSerializer):
    class Meta:
        model = RolePayPackage
        fields = [
            'id',
            'role',
            'name',
            'default_basic',
            'is_active',
            'notes',
        ]
        read_only_fields = ['id']


class EmployeePayAssignmentSerializer(serializers.ModelSerializer):
    component_code = serializers.CharField(source='component.code', read_only=True)
    component_name = serializers.CharField(source='component.name', read_only=True)
    employee_name = serializers.CharField(source='employee.full_name', read_only=True)
    employee_code = serializers.CharField(source='employee.employee_id', read_only=True)

    class Meta:
        model = EmployeePayAssignment
        fields = [
            'id',
            'employee',
            'employee_code',
            'employee_name',
            'component',
            'component_code',
            'component_name',
            'amount',
            'rate',
            'is_active',
            'effective_from',
            'effective_to',
            'notes',
            'created_at',
            'updated_at',
        ]
        read_only_fields = ['id', 'created_at', 'updated_at']

    def validate_rate(self, value):
        """Normalize personal percent overrides (``15`` → ``0.15``)."""
        if value in (None, ''):
            return value
        return normalize_rate(value)


class StatutoryRuleSerializer(serializers.ModelSerializer):
    component_code = serializers.CharField(
        source='component.code', read_only=True, allow_null=True
    )

    class Meta:
        model = StatutoryRule
        fields = [
            'id',
            'code',
            'name',
            'component',
            'component_code',
            'is_active',
            'config',
            'description',
            'created_at',
            'updated_at',
        ]
        read_only_fields = ['id', 'created_at', 'updated_at']


class PayslipLineSerializer(serializers.ModelSerializer):
    class Meta:
        model = PayslipLine
        fields = [
            'id',
            'code',
            'name',
            'kind',
            'amount',
            'is_taxable',
            'sort_order',
            'meta',
        ]


class PayslipSerializer(serializers.ModelSerializer):
    lines = PayslipLineSerializer(many=True, read_only=True)
    period = serializers.CharField(source='run.period_label', read_only=True)
    run_status = serializers.CharField(source='run.status', read_only=True)
    year = serializers.IntegerField(source='run.year', read_only=True)
    month = serializers.IntegerField(source='run.month', read_only=True)
    filename = serializers.SerializerMethodField()

    class Meta:
        model = Payslip
        fields = [
            'id',
            'run',
            'employee',
            'period',
            'year',
            'month',
            'run_status',
            'employee_id_snapshot',
            'employee_name_snapshot',
            'position_snapshot',
            'department_snapshot',
            'bank_name_snapshot',
            'bank_account_snapshot',
            'basic_salary',
            'gross_pay',
            'total_deductions',
            'net_pay',
            'currency',
            'bonus_snapshot',
            'calculation_meta',
            'lines',
            'created_at',
            'filename',
        ]

    def get_filename(self, obj):
        from payroll.pdf import payslip_download_filename

        return payslip_download_filename(obj)


class PayslipListSerializer(serializers.ModelSerializer):
    period = serializers.CharField(source='run.period_label', read_only=True)
    run_status = serializers.CharField(source='run.status', read_only=True)
    year = serializers.IntegerField(source='run.year', read_only=True)
    month = serializers.IntegerField(source='run.month', read_only=True)
    filename = serializers.SerializerMethodField()
    lines = PayslipLineSerializer(many=True, read_only=True)

    class Meta:
        model = Payslip
        fields = [
            'id',
            'run',
            'employee',
            'period',
            'year',
            'month',
            'run_status',
            'employee_id_snapshot',
            'employee_name_snapshot',
            'basic_salary',
            'gross_pay',
            'total_deductions',
            'net_pay',
            'currency',
            'bonus_snapshot',
            'calculation_meta',
            'lines',
            'filename',
        ]

    def get_filename(self, obj):
        from payroll.pdf import payslip_download_filename

        return payslip_download_filename(obj)


class PayrollRunSerializer(serializers.ModelSerializer):
    period = serializers.CharField(source='period_label', read_only=True)
    can_calculate = serializers.SerializerMethodField()
    can_submit = serializers.SerializerMethodField()
    can_approve = serializers.SerializerMethodField()
    can_cancel = serializers.SerializerMethodField()

    class Meta:
        model = PayrollRun
        fields = [
            'id',
            'tenant',
            'year',
            'month',
            'period',
            'status',
            'period_start',
            'period_end',
            'notes',
            'gross_total',
            'deduction_total',
            'net_total',
            'employee_count',
            'calculated_at',
            'submitted_at',
            'locked_at',
            'created_at',
            'updated_at',
            'can_calculate',
            'can_submit',
            'can_approve',
            'can_cancel',
        ]
        read_only_fields = [
            'id',
            'status',
            'period_start',
            'period_end',
            'gross_total',
            'deduction_total',
            'net_total',
            'employee_count',
            'calculated_at',
            'submitted_at',
            'locked_at',
            'created_at',
            'updated_at',
        ]

    def get_can_calculate(self, obj):
        return obj.status in (
            PayrollRun.STATUS_DRAFT,
            PayrollRun.STATUS_CALCULATED,
        )

    def get_can_submit(self, obj):
        return obj.status == PayrollRun.STATUS_CALCULATED and obj.employee_count > 0

    def get_can_approve(self, obj):
        return obj.status == PayrollRun.STATUS_PENDING_APPROVAL

    def get_can_cancel(self, obj):
        return obj.status not in (
            PayrollRun.STATUS_LOCKED,
            PayrollRun.STATUS_CANCELLED,
        )


class PayrollRunCreateSerializer(serializers.Serializer):
    year = serializers.IntegerField(min_value=2000, max_value=2100)
    month = serializers.IntegerField(min_value=1, max_value=12)
    notes = serializers.CharField(required=False, allow_blank=True, default='')
