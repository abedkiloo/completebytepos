import React, { useState, useEffect } from 'react';
import { expensesAPI } from '../../services/api';
import { toast } from '../../utils/toast';
import SearchableSelect from '../Shared/SearchableSelect';
import ChangeReasonField from '../Approvals/ChangeReasonField';
import CommitConfirm from '../Shared/CommitConfirm';
import { formatCurrency } from '../../utils/formatters';
import { formatOccurredDate, toDateInputValue, toLocalISODate } from '../../utils/localDate';
import { Input } from '../ui/input';
import { useStoreSettings } from '../../hooks/useStoreSettings';
import {
  financialSubmitSuccessMessage,
  getPermissionsFromStorage,
  isMakerCheckerEnabled,
} from '../../utils/makerChecker';
import { hasPermission } from '../../utils/roleAccess';
import { findCategoryByName } from '../../utils/expenseFilters';
import { resubmitSuccessMessage } from '../../utils/approvalReturn';
import { CATALOG_FETCH_PAGE_SIZE } from '../../config/pagination';
import { dispatchNavBadgesRefresh } from '../../utils/navBadges';
import { formatApiError } from '../../utils/apiErrors';
import {
  dateMessage,
  moneyMessage,
  required,
  requiredChoiceMessage,
} from '../../utils/formValidation';
import { formBannerMessage } from '../../utils/formFeedback';
import FormBanner from '../form/FormBanner';
import { resolveMediaUrl } from '../../utils/mediaUrl';

const ExpenseForm = ({ expense, categories, onClose, onSave, onCategoryCreated }) => {
  const canCorrectPosted = hasPermission(
    getPermissionsFromStorage(),
    'expenses',
    'update'
  );
  const isPostedCorrection =
    canCorrectPosted &&
    expense &&
    ['approved', 'paid', 'completed'].includes(expense.status);
  const [formData, setFormData] = useState({
    category: '',
    amount: '',
    description: '',
    payment_method: 'cash',
    vendor: '',
    receipt_number: '',
    expense_date: toLocalISODate(),
    notes: '',
  });
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState({});
  const [showCategoryForm, setShowCategoryForm] = useState(false);
  const [newCategory, setNewCategory] = useState({ name: '', description: '' });
  const [creatingCategory, setCreatingCategory] = useState(false);
  const [proposalReason, setProposalReason] = useState('');
  const [showCommitConfirm, setShowCommitConfirm] = useState(false);
  const [imageFile, setImageFile] = useState(null);
  const [imagePreview, setImagePreview] = useState(null);
  const { settings: storeSettings, refresh: refreshStoreSettings } = useStoreSettings();
  const makerCheckerOn = isMakerCheckerEnabled(storeSettings);
  const showReasonField =
    (makerCheckerOn && !isPostedCorrection) || Boolean(errors.proposal_reason);

  useEffect(() => {
    if (expense) {
      const categoryId = expense.category
        || findCategoryByName(categories, expense.category_name)?.id
        || '';
      setFormData({
        category: categoryId,
        amount: expense.amount || '',
        description: expense.description || '',
        payment_method: expense.payment_method || 'cash',
        vendor: expense.vendor || '',
        receipt_number: expense.receipt_number || '',
        expense_date: toDateInputValue(expense.expense_date),
        notes: expense.notes || '',
      });
      setImageFile(null);
      setImagePreview(resolveMediaUrl(expense.image_url || '') || null);
    } else {
      setImageFile(null);
      setImagePreview(null);
    }
  }, [expense, categories]);

  const handleImageChange = (e) => {
    const file = e.target.files?.[0] || null;
    if (!file) {
      setImageFile(null);
      setImagePreview(
        expense ? resolveMediaUrl(expense.image_url || '') || null : null
      );
      return;
    }
    if (!file.type.startsWith('image/')) {
      toast.error('Choose an image file (JPG, PNG, or similar)');
      e.target.value = '';
      return;
    }
    setImageFile(file);
    setImagePreview(URL.createObjectURL(file));
  };

  const handleChange = (e) => {
    const { name, value, type, checked } = e.target;
    setFormData((prev) => ({
      ...prev,
      [name]: type === 'checkbox' ? checked : value,
    }));
    if (errors[name]) {
      setErrors((prev) => {
        const next = { ...prev };
        delete next[name];
        return next;
      });
    }
  };

  const validate = () => {
    const newErrors = {};

    // Claims may ship without a category; shop expenses still need one.
    if (!(expense && expense.is_claim && !formData.category)) {
      const categoryErr = requiredChoiceMessage(formData.category, 'category');
      if (categoryErr) newErrors.category = categoryErr;
    }
    const amountErr = moneyMessage(formData.amount);
    if (amountErr) newErrors.amount = amountErr;
    const descErr = required(formData.description, 'Enter a description, e.g. Shop rent for September');
    if (descErr) newErrors.description = descErr;
    const dateErr = dateMessage(formData.expense_date, { label: 'expense date' });
    if (dateErr) newErrors.expense_date = dateErr;
    if (makerCheckerOn && !isPostedCorrection && !proposalReason.trim()) {
      newErrors.proposal_reason = 'A reason is required when maker-checker is enabled.';
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const selectCategory = (category) => {
    if (!category?.id) return;
    setFormData((prev) => ({ ...prev, category: category.id }));
    setNewCategory({ name: '', description: '' });
    setShowCategoryForm(false);
    if (onCategoryCreated) {
      onCategoryCreated(category);
    }
  };

  const resolveExistingCategory = async (name) => {
    const local = findCategoryByName(categories, name);
    if (local) return local;
    try {
      const response = await expensesAPI.categories.list({
        search: name,
        page_size: CATALOG_FETCH_PAGE_SIZE,
      });
      const rows = response.data.results || response.data || [];
      return findCategoryByName(Array.isArray(rows) ? rows : [], name);
    } catch {
      return null;
    }
  };

  const handleCreateCategory = async (e) => {
    e.preventDefault();
    e.stopPropagation();

    if (!newCategory.name.trim()) {
      toast.error('Category name is required');
      return;
    }

    setCreatingCategory(true);
    try {
      const response = await expensesAPI.categories.create(newCategory);
      const created = response.data;
      if (response.status === 200) {
        toast.success(`Using existing category “${created.name}”`);
      } else {
        toast.success('Category created successfully');
      }
      selectCategory(created);
    } catch (error) {
      const errorData = error.response?.data;
      const nameError = errorData?.name?.[0] || '';
      if (/already exists/i.test(nameError)) {
        const existing = await resolveExistingCategory(newCategory.name);
        if (existing) {
          toast.success(`Using existing category “${existing.name}”`);
          selectCategory(existing);
          return;
        }
      }
      if (nameError) {
        toast.error(nameError);
      } else {
        toast.error('Failed to create category: ' + (errorData?.detail || error.message));
      }
    } finally {
      setCreatingCategory(false);
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();

    if (!validate()) {
      return;
    }
    setShowCommitConfirm(true);
  };

  const confirmCommit = async () => {
    if (loading) return;
    setLoading(true);
    try {
      let payload;
      if (imageFile) {
        const body = new FormData();
        Object.entries(formData).forEach(([key, value]) => {
          if (value === null || value === undefined) return;
          body.append(key, String(value));
        });
        if (proposalReason.trim()) {
          body.append('proposal_reason', proposalReason.trim());
        }
        body.append('image', imageFile);
        payload = body;
      } else {
        payload = { ...formData };
        if (proposalReason.trim()) {
          payload.proposal_reason = proposalReason.trim();
        }
      }
      if (expense) {
        await expensesAPI.update(expense.id, payload);
      } else {
        await expensesAPI.create(payload);
      }
      const wasRejected = expense && expense.status === 'rejected';
      const mcMsg = financialSubmitSuccessMessage(storeSettings);
      if (wasRejected) {
        toast.success(resubmitSuccessMessage());
        dispatchNavBadgesRefresh();
      } else if (mcMsg) {
        toast.warning(mcMsg);
        dispatchNavBadgesRefresh();
      } else {
        toast.success(expense ? 'Expense updated' : 'Expense created');
      }
      setShowCommitConfirm(false);
      onSave();
    } catch (error) {
      const errorData = error.response?.data;
      const msg = formatApiError(error, 'Failed to save expense. Check the form fields.');
      if (errorData && typeof errorData === 'object' && !Array.isArray(errorData)) {
        setErrors({ ...errorData, _form: errorData._form || errorData.error || msg });
        if (errorData.proposal_reason) refreshStoreSettings().catch(() => {});
      } else {
        setErrors({ _form: msg });
      }
      toast.error(msg);
      setShowCommitConfirm(false);
    } finally {
      setLoading(false);
    }
  };

  const categoryName =
    (categories || []).find((c) => Number(c.id) === Number(formData.category))?.name ||
    formData.category ||
    '—';
  const commitRows = [
    { label: 'Category', value: String(categoryName) },
    {
      label: 'Amount',
      value: formatCurrency(formData.amount),
      tone: 'danger',
      emphasis: true,
    },
    formData.description ? { label: 'Description', value: formData.description } : null,
    formData.vendor ? { label: 'Vendor', value: formData.vendor } : null,
    formData.expense_date
      ? { label: 'Date occurred', value: formatOccurredDate(formData.expense_date) }
      : null,
    { label: 'Method', value: formData.payment_method },
    imageFile || imagePreview
      ? { label: 'Image', value: imageFile ? imageFile.name : 'Attached' }
      : null,
  ].filter(Boolean);


  return (
    <>
    <div className="slide-in-overlay" onClick={onClose}>
      <div className="slide-in-panel" onClick={(e) => e.stopPropagation()}>
        <div className="slide-in-panel-header">
          <h2>{expense ? 'Edit Expense' : 'Add New Expense'}</h2>
          <button className="slide-in-panel-close" onClick={onClose}>×</button>
        </div>

        <div className="slide-in-panel-body">
          <form onSubmit={handleSubmit}>
          <FormBanner message={formBannerMessage(errors)} />
          <div className="form-grid">
            <div className="form-group full-width">
              <label htmlFor="expense_date">When did this expense happen? *</label>
              <Input
                id="expense_date"
                type="date"
                name="expense_date"
                value={formData.expense_date}
                onChange={handleChange}
                className={errors.expense_date ? 'error min-h-11' : 'min-h-11'}
                required
              />
              <p className="mt-1 text-xs text-muted-foreground">
                Pick the day the money was spent. You can backdate it if you are recording it later.
              </p>
              {errors.expense_date && <span className="error-text">{errors.expense_date}</span>}
            </div>

            <div className="form-group">
              <label>Category *</label>
              <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-end' }}>
                <div style={{ flex: 1 }}>
                  <SearchableSelect
                    name="category"
                    value={formData.category}
                    onChange={handleChange}
                    options={categories.map(cat => ({ id: cat.id, name: cat.name }))}
                    placeholder="Select Category"
                    className={errors.category ? 'error' : ''}
                    onAddNew={() => setShowCategoryForm(!showCategoryForm)}
                    addNewLabel="+ Add Category"
                  />
                </div>
              </div>
              {errors.category && <span className="error-text">{errors.category}</span>}
              {categories.length === 0 && (
                <div
                  className="info-message"
                  style={{
                    marginTop: '0.5rem',
                    padding: '0.75rem',
                    background: 'hsl(var(--warning) / 0.12)',
                    border: '1px solid hsl(var(--warning) / 0.45)',
                    borderRadius: '4px',
                    fontSize: '0.875rem',
                  }}
                >
                  No categories available. Please create a category first.
                </div>
              )}

              {showCategoryForm && (
                <div
                  className="category-form"
                  style={{
                    marginTop: '1rem',
                    padding: '1rem',
                    background: 'hsl(var(--muted))',
                    border: '1px solid hsl(var(--border))',
                    borderRadius: '6px',
                  }}
                >
                  <h4 style={{ margin: '0 0 0.75rem 0', fontSize: '0.9rem', fontWeight: '600' }}>Create New Category</h4>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                    <input
                      type="text"
                      placeholder="Category name *"
                      value={newCategory.name}
                      onChange={(e) => setNewCategory({ ...newCategory, name: e.target.value })}
                      style={{
                        padding: '0.5rem',
                        border: '1px solid hsl(var(--input))',
                        borderRadius: '4px',
                      }}
                    />
                    <textarea
                      placeholder="Description (optional)"
                      value={newCategory.description}
                      onChange={(e) => setNewCategory({ ...newCategory, description: e.target.value })}
                      rows="2"
                      style={{
                        padding: '0.5rem',
                        border: '1px solid hsl(var(--input))',
                        borderRadius: '4px',
                        resize: 'vertical',
                      }}
                    />
                    <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
                      <button
                        type="button"
                        onClick={() => {
                          setShowCategoryForm(false);
                          setNewCategory({ name: '', description: '' });
                        }}
                        disabled={creatingCategory}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={handleCreateCategory}
                        disabled={creatingCategory || !newCategory.name.trim()}
                        style={{
                          background: 'hsl(var(--primary))',
                          color: 'hsl(var(--primary-foreground))',
                        }}
                      >
                        {creatingCategory ? 'Creating...' : 'Create'}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="form-group">
              <label>Amount *</label>
              <input
                type="number"
                name="amount"
                value={formData.amount}
                onChange={handleChange}
                step="0.01"
                min="0.01"
                className={errors.amount ? 'error' : ''}
                required
              />
              {errors.amount && <span className="error-text">{errors.amount}</span>}
            </div>

            <div className="form-group">
              <label>Payment Method *</label>
              <SearchableSelect
                name="payment_method"
                value={formData.payment_method}
                onChange={handleChange}
                options={[
                  { id: 'cash', name: 'Cash' },
                  { id: 'mpesa', name: 'M-PESA' },
                  { id: 'bank', name: 'Bank Transfer' },
                  { id: 'card', name: 'Card' },
                  { id: 'other', name: 'Other' }
                ]}
                placeholder="Select Payment Method"
              />
            </div>

            <div className="form-group full-width">
              <label>Description *</label>
              <textarea
                name="description"
                value={formData.description}
                onChange={handleChange}
                rows="6"
                maxLength={500}
                placeholder="Write the full details — room to type"
                className={`min-h-[9rem] w-full resize-y leading-relaxed ${errors.description ? 'error' : ''}`}
                required
              />
              {errors.description && <span className="error-text">{errors.description}</span>}
            </div>

            <div className="form-group">
              <label>Vendor</label>
              <input
                type="text"
                name="vendor"
                value={formData.vendor}
                onChange={handleChange}
                placeholder="Vendor/Supplier name"
              />
            </div>

            <div className="form-group">
              <label>Receipt Number</label>
              <input
                type="text"
                name="receipt_number"
                value={formData.receipt_number}
                onChange={handleChange}
                placeholder="Receipt number"
              />
            </div>

            <div className="form-group full-width">
              <label htmlFor="expense-image">Expense image (optional)</label>
              <input
                id="expense-image"
                type="file"
                accept="image/*"
                onChange={handleImageChange}
              />
              <p className="mt-1 text-xs text-muted-foreground">
                Attach a photo of the receipt or proof of payment — not required.
              </p>
              {imagePreview ? (
                <div className="mt-2">
                  <img
                    src={imagePreview}
                    alt="Expense proof preview"
                    className="max-h-40 rounded-md border object-contain"
                  />
                </div>
              ) : null}
            </div>

            {showReasonField ? (
              <ChangeReasonField
                context="financial"
                value={proposalReason}
                onChange={setProposalReason}
                error={errors.proposal_reason}
              />
            ) : null}

            <div className="form-group full-width">
              <label>Notes</label>
              <textarea
                name="notes"
                value={formData.notes}
                onChange={handleChange}
                rows="4"
                maxLength={300}
                placeholder="Additional notes..."
                className="min-h-[6rem] w-full resize-y leading-relaxed"
              />
            </div>
          </div>
          <div className="slide-in-panel-footer">
            <button type="button" onClick={onClose} disabled={loading} className="btn btn-secondary">
              Cancel
            </button>
            <button type="submit" disabled={loading} className="btn btn-primary">
              {loading ? 'Saving...' : expense ? 'Update' : 'Create'}
            </button>
          </div>
          </form>
        </div>
      </div>
    </div>
    <CommitConfirm
      open={showCommitConfirm}
      onOpenChange={(open) => {
        if (!open && !loading) setShowCommitConfirm(false);
      }}
      title="Confirm expense?"
      description="Review the expense details, then confirm to save."
      rows={commitRows}
      submitting={loading}
      confirmText={makerCheckerOn ? 'Submit for approval' : (expense ? 'Confirm & update' : 'Confirm & create')}
      onConfirm={confirmCommit}
      variant="warning"
    />
    </>
  );
};

export default ExpenseForm;
