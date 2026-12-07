from rest_framework import serializers
from decimal import Decimal

from django.utils import timezone

from utils.field_types import (
    date_error_messages,
    money_error_messages,
    raise_field_error,
    required_text_error,
)
from .models import ExpenseCategory, Expense


class ExpenseCategorySerializer(serializers.ModelSerializer):
    expense_count = serializers.IntegerField(read_only=True)
    
    class Meta:
        model = ExpenseCategory
        fields = [
            'id', 'name', 'description', 'is_active',
            'include_in_trading_profit',
            'expense_count', 'created_at', 'updated_at'
        ]
        read_only_fields = ['created_at', 'updated_at']


class ExpenseSerializer(serializers.ModelSerializer):
    category_name = serializers.CharField(source='category.name', read_only=True)
    category_include_in_trading_profit = serializers.SerializerMethodField()
    created_by_name = serializers.CharField(source='created_by.username', read_only=True)
    approved_by_name = serializers.CharField(source='approved_by.username', read_only=True)
    manager_approved_by_name = serializers.CharField(
        source='manager_approved_by.username', read_only=True,
    )
    image_url = serializers.SerializerMethodField()
    amount = serializers.DecimalField(
        max_digits=14,
        decimal_places=2,
        min_value=Decimal('0.01'),
        error_messages=money_error_messages(allow_zero=False),
    )
    expense_date = serializers.DateField(
        required=False,
        allow_null=True,
        error_messages=date_error_messages(label='expense date'),
    )
    image = serializers.ImageField(required=False, allow_null=True)
    
    class Meta:
        model = Expense
        fields = [
            'id', 'expense_number', 'category', 'category_name',
            'category_include_in_trading_profit',
            'amount', 'description', 'payment_method', 'status',
            'source', 'payroll_run',
            'vendor', 'receipt_number', 'image', 'image_url', 'expense_date',
            'created_by', 'created_by_name', 'approved_by', 'approved_by_name',
            'manager_approved_by', 'manager_approved_by_name',
            'notes', 'needs_redo', 'is_claim', 'created_at', 'updated_at'
        ]
        read_only_fields = [
            'expense_number', 'status', 'approved_by', 'manager_approved_by',
            'created_by', 'created_at', 'updated_at',
            'image_url', 'needs_redo', 'is_claim',
            'source', 'payroll_run',
        ]

    def get_category_include_in_trading_profit(self, obj):
        if not obj.category_id:
            return True
        return bool(obj.category.include_in_trading_profit)

    def get_image_url(self, obj):
        """
        Absolute media URL for the optional expense photo.

        Args:
            obj: Expense instance.

        Returns:
            str URL or None when no image is attached.
        """
        image = getattr(obj, 'image', None)
        if not image:
            return None
        try:
            relative = image.url
        except (ValueError, AttributeError, OSError):
            return None
        from config.media_urls import absolute_media_url

        return absolute_media_url(self.context.get('request'), relative)

    def validate_description(self, value):
        raise_field_error(
            required_text_error(
                value, label='description', example='Shop rent for September', min_length=1
            )
        )
        return value.strip()

    def validate_image(self, value):
        """
        Compress expense photos to ≤ 1.5 MiB JPEG.

        Args:
            value: Uploaded image or ``None``.

        Returns:
            Compressed ``SimpleUploadedFile``, or ``None``.

        Raises:
            ValidationError: Empty, over 5 MiB intake, or non-image.
        """
        if not value:
            return value
        from utils.image_upload import (
            GENERAL_MAX_INPUT_BYTES,
            TARGET_STORED_BYTES,
            prepare_uploaded_image,
        )

        return prepare_uploaded_image(
            value,
            field_name='image',
            max_input_bytes=GENERAL_MAX_INPUT_BYTES,
            target_bytes=TARGET_STORED_BYTES,
            label='Expense photo',
            preferred_name=getattr(value, 'name', 'expense.jpg') or 'expense.jpg',
        )

    def validate(self, attrs):
        attrs = super().validate(attrs)
        if self.instance is None and not attrs.get('expense_date'):
            attrs['expense_date'] = timezone.localdate()
        return attrs


class ExpenseListSerializer(serializers.ModelSerializer):
    """Lightweight serializer for expense lists"""
    category_name = serializers.CharField(source='category.name', read_only=True)
    category_include_in_trading_profit = serializers.SerializerMethodField()
    created_by_name = serializers.CharField(source='created_by.username', read_only=True)
    image_url = serializers.SerializerMethodField()
    
    class Meta:
        model = Expense
        fields = [
            'id', 'expense_number', 'category', 'category_name',
            'category_include_in_trading_profit',
            'amount', 'description', 'payment_method', 'status',
            'source', 'payroll_run',
            'vendor', 'receipt_number', 'expense_date', 'image_url', 'notes',
            'needs_redo', 'is_claim',
            'created_by', 'created_by_name', 'created_at'
        ]
        read_only_fields = ['source', 'payroll_run']

    def get_category_include_in_trading_profit(self, obj):
        if not obj.category_id:
            return True
        return bool(obj.category.include_in_trading_profit)

    def get_image_url(self, obj):
        image = getattr(obj, 'image', None)
        if not image:
            return None
        try:
            relative = image.url
        except (ValueError, AttributeError, OSError):
            return None
        from config.media_urls import absolute_media_url

        return absolute_media_url(self.context.get('request'), relative)

