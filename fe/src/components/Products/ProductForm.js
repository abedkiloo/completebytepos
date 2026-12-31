import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { Link } from 'react-router-dom';
import { productsAPI, categoriesAPI, sizesAPI, colorsAPI, suppliersAPI } from '../../services/api';
import { toast } from '../../utils/toast';
import { resolveMediaUrl } from '../../utils/mediaUrl';
import { useProductVariantsEnabled } from '../../hooks/useProductVariantsEnabled';
import SearchableSelect from '../Shared/SearchableSelect';
import CommitConfirm from '../Shared/CommitConfirm';
import CenterScreenLoader from '../Shared/CenterScreenLoader';
import { productCommitRows, productPriceHoldCommitNote } from '../../utils/formCommitSummary';
import CategoryForm from './CategoryForm';
import SupplierForm from '../Suppliers/SupplierForm';
import {
  SELLING_PRICE_CLASS,
  STOCK_OPENING_LABEL,
  STOCK_OPENING_HINT,
} from '../../utils/productDisplay';
import { CATALOG_FETCH_PAGE_SIZE } from '../../config/pagination';
import { moneyMessage, required } from '../../utils/formValidation';
import { formBannerMessage } from '../../utils/formFeedback';
import FormBanner from '../form/FormBanner';
import { useStoreSettings } from '../../hooks/useStoreSettings';
import { useModuleSettings } from '../../hooks/useModuleSettings';
import { getPersonaFromStorage, PERSONA } from '../../utils/roleAccess';
import { useProductUnits } from '../../hooks/useProductUnits';
import ChangeReasonField from '../Approvals/ChangeReasonField';
import ProductVariantsPanel from './ProductVariantsPanel';
import VariantDraftSummary from './VariantDraftSummary';
import {
  combinationsPayloadFromKeys,
  unionSizeColorIdsFromKeys,
  buildRowFromKey,
  combinationRowLabel,
} from '../../utils/variantCombinations';
import {
  variantDraftNumericValidationMessage,
  variantFinancialValidationMessage,
} from '../../utils/variantPayload';
import {
  extractApiReasonError,
  extractPendingChange,
  isMakerCheckerEnabled,
  isPendingApprovalResponse,
  pendingApprovalToastMessage,
  productEditNeedsReason,
  proposedPendingCost,
  stockReasonValidationMessage,
} from '../../utils/makerChecker';
import { formatCurrency } from '../../utils/formatters';
import PendingApprovalBadges from '../Approvals/PendingApprovalBadges';
import {
  crossParentSubcategoryHint,
  fetchSubcategories,
  findCategoryByExactName,
  mergeCategoryOptions,
  resolveSubcategoryDuplicate,
} from '../../utils/categorySelect';
import { applyVariantDraftsAfterProductSave, variantDraftsApplyNeedsReason } from '../../utils/variantDrafts';

const defaultFieldAccess = (catalogOnly, financialFieldsLocked) => ({
  catalog: true,
  pricing: !catalogOnly && !financialFieldsLocked,
  cost: !catalogOnly && !financialFieldsLocked,
  stock: !catalogOnly && !financialFieldsLocked,
  catalogOnly,
});

/**
 * Create or edit a catalog product, including selling price and cost.
 *
 * Price and cost are 0–99999999.99. When the inventory hold setting is on
 * and shop stock remains, a save queues the new amounts until that stock
 * finishes. The confirm dialog states whether remaining pieces keep the
 * current amounts or every remaining piece takes the new amounts.
 * Quantity on this form is not changed for an existing product.
 *
 * @param {object} props
 * @param {object|null} props.product - Existing product, or null when creating.
 * @param {Array} [props.categories] - Category options.
 * @param {Function} props.onClose - Close the form.
 * @param {Function} props.onSave - Called after a successful save.
 * @returns {JSX.Element}
 */
const ProductForm = ({
  product,
  categories = [],
  onClose,
  onSave,
  catalogOnly = false,
  fieldAccess: fieldAccessProp = null,
  financialFieldsLocked = false,
  showProductStatus = true,
  showCost = true,
  showMrp = true,
}) => {
  const variantsEnabled = useProductVariantsEnabled();
  const { settings: storeSettings } = useStoreSettings();
  const inventorySettingsState = useModuleSettings('inventory') || {};
  const inventorySettings = inventorySettingsState.settings || {};
  const holdOldPrice = inventorySettings.hold_old_price_until_stock_finishes !== false;
  const { options: unitOptions } = useProductUnits();
  const makerCheckerOn = isMakerCheckerEnabled(storeSettings);
  const fieldAccess =
    fieldAccessProp ?? defaultFieldAccess(catalogOnly, financialFieldsLocked);
  const showPricingFields = fieldAccess.pricing;
  const showCostField = fieldAccess.cost && showCost;
  const signedInSuper = getPersonaFromStorage() === PERSONA.SUPER_ADMIN;
  const canEditVariantCost = showCostField && signedInSuper;
  const showStockFields = fieldAccess.stock;
  const makerCheckerFinancialLocked =
    !fieldAccess.pricing && !fieldAccess.cost && !fieldAccess.stock;
  const [changeReason, setChangeReason] = useState('');
  const [pendingApproval, setPendingApproval] = useState(null);
  const variantDraftsRef = useRef({});
  const [variantDrafts, setVariantDrafts] = useState({});
  const [variantCombinationKeys, setVariantCombinationKeys] = useState([]);
  const handleVariantDraftsChange = useCallback((drafts) => {
    const next = drafts || {};
    variantDraftsRef.current = next;
    setVariantDrafts(next);
  }, []);
  const handleVariantCombinationKeysChange = useCallback((keys) => {
    const list = Array.isArray(keys) ? keys : [];
    setVariantCombinationKeys(list);
    const { sizeIds, colorIds } = unionSizeColorIdsFromKeys(list);
    setFormData((prev) => ({
      ...prev,
      available_sizes: sizeIds,
      available_colors: colorIds,
    }));
  }, []);
  const [formData, setFormData] = useState({
    name: '',
    sku: '',
    barcode: '',
    category: '',
    subcategory: '',
    has_variants: false,
    available_sizes: [],
    available_colors: [],
    mrp: '',
    selling_price: '',
    cost: '',
    stock_quantity: 0,
    low_stock_threshold: 10,
    reorder_quantity: 50,
    unit: 'piece',
    description: '',
    supplier: '',
    supplier_name: '',
    supplier_contact: '',
    tax_rate: 0,
    is_taxable: true,
    track_stock: true,
    is_active: true,
  });
  const [image, setImage] = useState(null);
  const [imagePreview, setImagePreview] = useState(null);
  const [views, setViews] = useState(() => [1, 2, 3, 4].map((slot) => ({
    slot,
    file: null,
    preview: '',
    clear: false,
  })));
  const [featuredSlot, setFeaturedSlot] = useState(1);
  const [loading, setLoading] = useState(false);
  const [showCommitConfirm, setShowCommitConfirm] = useState(false);
  const [errors, setErrors] = useState({});
  const [forceShowChangeReason, setForceShowChangeReason] = useState(false);
  const [subcategories, setSubcategories] = useState([]);
  const [subcategorySearchTerm, setSubcategorySearchTerm] = useState('');
  const debouncedSubcategorySearch = useDebouncedValue(subcategorySearchTerm);
  const [subcategoryHint, setSubcategoryHint] = useState('');
  const [subcategoryFormInitialName, setSubcategoryFormInitialName] = useState('');
  const [sizes, setSizes] = useState([]);
  const [colors, setColors] = useState([]);
  const [showCategoryForm, setShowCategoryForm] = useState(false);
  const [showSubcategoryForm, setShowSubcategoryForm] = useState(false);
  const [showSupplierForm, setShowSupplierForm] = useState(false);
  const [allCategories, setAllCategories] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [duplicateMessage, setDuplicateMessage] = useState('');
  const debouncedName = useDebouncedValue(formData.name);

  useEffect(() => {
    const name = String(debouncedName || '').trim();
    const unchanged =
      product && name.toLowerCase() === String(product.name || '').trim().toLowerCase();
    if (!name || unchanged) {
      setDuplicateMessage('');
      return undefined;
    }
    let cancelled = false;
    productsAPI
      .checkDuplicate(name, product?.id)
      .then((res) => {
        if (!cancelled) setDuplicateMessage(res.data?.duplicate ? res.data.message : '');
      })
      .catch(() => {
        if (!cancelled) setDuplicateMessage('');
      });
    return () => {
      cancelled = true;
    };
  }, [debouncedName, product]);

  useEffect(() => {
    // Load sizes and colors
    const loadSizesAndColors = async () => {
      try {
        const [sizesRes, colorsRes] = await Promise.all([
          sizesAPI.list({ is_active: 'true', page_size: CATALOG_FETCH_PAGE_SIZE }),
          colorsAPI.list({ is_active: 'true', page_size: CATALOG_FETCH_PAGE_SIZE })
        ]);
        setSizes(sizesRes.data.results || sizesRes.data || []);
        setColors(colorsRes.data.results || colorsRes.data || []);
      } catch (error) {
      }
    };
    loadSizesAndColors();
  }, []);

  useEffect(() => {
    // Load all categories for the searchable dropdown
    const loadAllCategories = async () => {
      try {
        const response = await categoriesAPI.list({ is_active: 'true' });
        const categoriesData = response.data.results || response.data || [];
        setAllCategories(Array.isArray(categoriesData) ? categoriesData : []);
      } catch (error) {
      }
    };
    loadAllCategories();
  }, []);

  useEffect(() => {
    // Load suppliers for the searchable dropdown
    const loadSuppliers = async () => {
      try {
        const response = await suppliersAPI.list({ is_active: 'true' });
        const suppliersData = response.data.results || response.data || [];
        setSuppliers(Array.isArray(suppliersData) ? suppliersData : []);
      } catch (error) {
        // If suppliers module is disabled, just set empty array
        setSuppliers([]);
      }
    };
    loadSuppliers();
  }, []);

  useEffect(() => {
    if (!formData.category) {
      setSubcategories([]);
      setSubcategorySearchTerm('');
      setSubcategoryHint('');
      if (formData.subcategory) {
        setFormData((prev) => ({ ...prev, subcategory: '' }));
      }
      return undefined;
    }

    const categoryId = parseInt(formData.category, 10);
    if (Number.isNaN(categoryId)) {
      setSubcategories([]);
      return undefined;
    }

    let cancelled = false;
    (async () => {
      try {
        const rows = await fetchSubcategories(categoryId);
        if (cancelled) return;
        setSubcategories(rows);

        if (formData.subcategory) {
          const subcategoryId = parseInt(formData.subcategory, 10);
          const subcategoryExists = rows.some((sub) => sub.id === subcategoryId);
          if (!subcategoryExists) {
            setFormData((prev) => ({ ...prev, subcategory: '' }));
          }
        }
      } catch (error) {
        if (!cancelled) {
          setSubcategories([]);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [formData.category]);

  useEffect(() => {
    const term = debouncedSubcategorySearch.trim();
    if (!term || !formData.category) {
      setSubcategoryHint('');
      return undefined;
    }

    const localMatch = subcategories.some((sub) =>
      sub.name?.toLowerCase().includes(term.toLowerCase())
    );
    if (localMatch) {
      setSubcategoryHint('');
      return undefined;
    }

    let cancelled = false;
    (async () => {
      try {
        const exact = await findCategoryByExactName(term);
        if (cancelled) return;
        const parent = allCategories.find(
          (c) => String(c.id) === String(formData.category)
        );
        setSubcategoryHint(
          crossParentSubcategoryHint(exact, formData.category, parent?.name)
        );
      } catch {
        if (!cancelled) setSubcategoryHint('');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [debouncedSubcategorySearch, formData.category, subcategories, allCategories]);

  useEffect(() => {
    if (product) {
      // Extract size and color IDs, ensuring they're numbers
      const sizeIds = product.available_sizes_detail 
        ? product.available_sizes_detail.map(s => Number(s.id)).filter(id => !isNaN(id))
        : (Array.isArray(product.available_sizes) ? product.available_sizes : []).map(id => Number(id)).filter(id => !isNaN(id));
      
      const colorIds = product.available_colors_detail
        ? product.available_colors_detail.map(c => Number(c.id)).filter(id => !isNaN(id))
        : (Array.isArray(product.available_colors) ? product.available_colors : []).map(id => Number(id)).filter(id => !isNaN(id));

      setFormData(prev => ({
        ...prev,
        name: product.name || '',
        sku: product.sku || '',
        barcode: product.barcode || '',
        category: product.category ? String(product.category) : '',
        subcategory: product.subcategory ? String(product.subcategory) : '',
        has_variants: product.has_variants || false,
        available_sizes: sizeIds,
        available_colors: colorIds,
        mrp: product.mrp ?? product.price ?? '',
        selling_price: product.queued_price ?? product.selling_price ?? product.price ?? '',
        cost: product.queued_cost ?? product.cost ?? '',
        stock_quantity: product.stock_quantity || 0,
        low_stock_threshold: product.low_stock_threshold || 10,
        reorder_quantity: product.reorder_quantity || 50,
        unit: product.unit || 'piece',
        description: product.description || '',
        supplier: product.supplier ? String(product.supplier) : (product.supplier_detail?.id ? String(product.supplier_detail.id) : ''),
        supplier_name: product.supplier_name || product.supplier_name_display || (product.supplier_detail?.name || ''),
        supplier_contact: product.supplier_contact || '',
        tax_rate: product.tax_rate || 0,
        is_taxable: product.is_taxable !== undefined ? product.is_taxable : true,
        track_stock: product.track_stock !== undefined ? product.track_stock : true,
        is_active: product.is_active !== undefined ? product.is_active : true,
      }));
      const saved = Array.isArray(product.photos) ? product.photos : [];
      const featured = saved.find((row) => row.is_featured);
      setFeaturedSlot(Number(featured?.slot || product.featured_slot || 1));
      setImage(null);
      setViews([1, 2, 3, 4].map((slot) => {
        const row = saved.find((item) => Number(item.slot) === slot);
        const preview = row?.url
          ? resolveMediaUrl(row.url)
          : (slot === 1 && product.image_url ? resolveMediaUrl(product.image_url) : '');
        return {
          slot,
          file: null,
          preview: preview || '',
          clear: false,
          saved: Boolean(preview),
        };
      }));
      if (product.image_url) {
        setImagePreview(resolveMediaUrl(product.image_url));
      } else {
        setImagePreview(null);
      }
      setPendingApproval(product.pending_approval || null);
    }
  }, [product]);

  const handleChange = (e) => {
    const { name, value, type, checked } = e.target;
    setFormData(prev => ({
      ...prev,
      [name]: type === 'checkbox' ? checked : value
    }));
    if (name === 'name') setDuplicateMessage('');
    // Clear error for this field
    if (errors[name]) {
      setErrors(prev => {
        const newErrors = { ...prev };
        delete newErrors[name];
        return newErrors;
      });
    }
  };

  const handleCategoryCreated = (newCategory) => {
    // Reload all categories
    const loadAllCategories = async () => {
      try {
        const response = await categoriesAPI.list({ is_active: 'true' });
        const categoriesData = response.data.results || response.data || [];
        const updatedCategories = Array.isArray(categoriesData) ? categoriesData : [];
        setAllCategories(updatedCategories);
        
        // If it's a parent category, select it
        if (!newCategory.parent) {
          setFormData(prev => ({ ...prev, category: String(newCategory.id) }));
        } else {
          // If it's a subcategory, select its parent and the subcategory
          setFormData(prev => ({ 
            ...prev, 
            category: String(newCategory.parent),
            subcategory: String(newCategory.id)
          }));
        }
      } catch (error) {
      }
    };
    loadAllCategories();
  };

  const handleSubcategoryCreated = (newSubcategory) => {
    const loadAllCategories = async () => {
      try {
        const response = await categoriesAPI.list({ is_active: 'true' });
        const categoriesData = response.data.results || response.data || [];
        const updatedCategories = Array.isArray(categoriesData) ? categoriesData : [];
        setAllCategories(updatedCategories);

        const rows = await fetchSubcategories(formData.category);
        setSubcategories(rows);
        setSubcategorySearchTerm('');
        setSubcategoryHint('');
        setSubcategoryFormInitialName('');
        setFormData((prev) => ({ ...prev, subcategory: String(newSubcategory.id) }));
      } catch (error) {
      }
    };
    loadAllCategories();
  };

  const handleResolveSubcategoryDuplicate = async (name) => {
    const result = await resolveSubcategoryDuplicate(name, formData.category);
    if (!result) return false;

    if (result.sameParent) {
      const rows = await fetchSubcategories(formData.category);
      setSubcategories((prev) => mergeCategoryOptions(prev, rows));
      setFormData((prev) => ({ ...prev, subcategory: String(result.existing.id) }));
      setShowSubcategoryForm(false);
      setSubcategoryFormInitialName('');
      toast.info(
        `"${result.existing.name}" is already under this category — selected it for you.`
      );
      return true;
    }

    const otherParent = allCategories.find(
      (c) => String(c.id) === String(result.existing.parent)
    );
    toast.error(
      crossParentSubcategoryHint(
        result.existing,
        formData.category,
        otherParent?.name
      )
    );
    return false;
  };

  const handleSupplierCreated = (newSupplier) => {
    // Reload suppliers
    const loadSuppliers = async () => {
      try {
        const response = await suppliersAPI.list({ is_active: 'true' });
        const suppliersData = response.data.results || response.data || [];
        const updatedSuppliers = Array.isArray(suppliersData) ? suppliersData : [];
        setSuppliers(updatedSuppliers);
        
        // Select the newly created supplier
        setFormData(prev => ({ 
          ...prev, 
          supplier: String(newSupplier.id),
          supplier_name: newSupplier.name
        }));
      } catch (error) {
      }
    };
    loadSuppliers();
  };

  const validate = () => {
    const newErrors = {};
    
    const nameErr = required(formData.name, 'Enter product name, e.g. Sugar 2kg');
    if (nameErr) newErrors.name = nameErr;
    else if (duplicateMessage) newErrors.name = duplicateMessage;
    
    if (showPricingFields && !formData.has_variants) {
      const sellingErr = moneyMessage(formData.selling_price, {
        allowZero: true,
        label: 'selling price',
      });
      if (sellingErr) newErrors.selling_price = sellingErr;

      if (showMrp) {
        const mrpErr = moneyMessage(formData.mrp, {
          allowZero: true,
          required: false,
          label: 'MRP',
        });
        if (mrpErr) newErrors.mrp = mrpErr;
      }

      if (
        showMrp &&
        formData.mrp &&
        formData.selling_price &&
        parseFloat(formData.mrp) < parseFloat(formData.selling_price)
      ) {
        newErrors.mrp = 'MRP should be at least the selling price';
      }

      if (
        canEditVariantCost &&
        parseFloat(formData.selling_price) < parseFloat(formData.cost || 0)
      ) {
        const selling = parseFloat(formData.selling_price) || 0;
        const cost = parseFloat(formData.cost) || 0;
        newErrors.cost = `Cost (${cost}) cannot be higher than selling price (${selling}). Increase selling price or lower cost.`;
      }
    }

    if (canEditVariantCost && !formData.has_variants) {
      const costErr = moneyMessage(formData.cost, {
        allowZero: false,
        required: true,
        label: 'cost',
      });
      if (costErr) newErrors.cost = costErr;
    }
    
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const sensitiveProductEdit = useMemo(
    () =>
      makerCheckerOn &&
      product &&
      productEditNeedsReason(formData, product, {
        financialFieldsLocked: makerCheckerFinancialLocked,
        variantProduct: formData.has_variants,
        fieldAccess,
      }),
    [makerCheckerOn, product, formData, makerCheckerFinancialLocked, fieldAccess]
  );

  const sensitiveVariantDraftApplies = useMemo(() => {
    if (!makerCheckerOn || !variantsEnabled || !formData.has_variants) return false;
    const productBaseline = product || {
      price: formData.selling_price ?? formData.price,
      mrp: formData.mrp,
      cost: formData.cost,
    };
    return variantDraftsApplyNeedsReason(variantDrafts, variantCombinationKeys, {
      product: productBaseline,
      variants: product?.variants || [],
      sizes,
      colors,
    });
  }, [
    makerCheckerOn,
    variantsEnabled,
    formData.has_variants,
    formData.selling_price,
    formData.price,
    formData.mrp,
    formData.cost,
    variantDrafts,
    variantCombinationKeys,
    product,
    sizes,
    colors,
  ]);

  const showCatalogChangeReason =
    sensitiveProductEdit || sensitiveVariantDraftApplies || forceShowChangeReason;

  const pendingCost = proposedPendingCost(pendingApproval);
  const priceHoldConfirmNote = productPriceHoldCommitNote({
    isEdit: !!product,
    hasVariants: !!formData.has_variants,
    holdOldPrice,
    stockQuantity: product?.stock_quantity,
    nextPrice: formData.selling_price,
    livePrice: product?.selling_price ?? product?.price,
    nextCost: formData.cost,
    liveCost: product?.cost,
    includeCost: showCostField,
  });
  const productConfirmDescription = priceHoldConfirmNote
    ? `Review the product details, then confirm to save. ${priceHoldConfirmNote}`
    : 'Review the product details, then confirm to save.';

  const handleSubmit = async (e) => {
    e.preventDefault();
    
    if (!validate()) {
      return;
    }

    if (variantsEnabled && formData.has_variants && variantCombinationKeys.length === 0) {
      toast.warning('Add at least one variant combination (size and/or color) before saving.');
      return;
    }

    if (variantsEnabled && formData.has_variants) {
      for (const key of variantCombinationKeys) {
        const draft = variantDraftsRef.current[key];
        if (!draft) continue;
        const row = buildRowFromKey(key, [], sizes, colors);
        const label = combinationRowLabel(row);
        const numericError = variantDraftNumericValidationMessage(draft, {
          label,
          canEditMrp: showMrp && showPricingFields,
          canEditCost: canEditVariantCost,
          allowStockInput: showStockFields && !product,
        });
        if (numericError) {
          toast.warning(numericError);
          return;
        }
        const financialError = variantFinancialValidationMessage(draft, {
          label,
          canEditMrp: showMrp && showPricingFields,
          canEditCost: canEditVariantCost,
          requireCost: canEditVariantCost,
        });
        if (financialError) {
          toast.warning(financialError);
          return;
        }
      }
    }

    const payloadForReason = { ...formData };
    if (payloadForReason.has_variants) {
      delete payloadForReason.selling_price;
      delete payloadForReason.mrp;
      delete payloadForReason.cost;
      delete payloadForReason.stock_quantity;
    }
    const needsReason =
      makerCheckerOn &&
      product &&
      (forceShowChangeReason ||
        productEditNeedsReason(payloadForReason, product, {
          financialFieldsLocked: makerCheckerFinancialLocked,
          variantProduct: payloadForReason.has_variants,
          fieldAccess,
        }) ||
        sensitiveVariantDraftApplies);
    if (needsReason) {
      const reasonError = stockReasonValidationMessage(changeReason);
      if (reasonError) {
        toast.warning(
          reasonError === 'A reason is required for stock changes.'
            ? 'Enter a reason below — unit, price, cost, or stock changes need manager approval.'
            : reasonError
        );
        return;
      }
    } else if (makerCheckerOn && !product && sensitiveVariantDraftApplies) {
      const reasonError = stockReasonValidationMessage(changeReason);
      if (reasonError) {
        toast.warning(
          reasonError === 'A reason is required for stock changes.'
            ? 'Enter a reason below — variant price or cost changes need manager approval.'
            : reasonError
        );
        return;
      }
    }

    setShowCommitConfirm(true);
  };

  const confirmCommit = async () => {
    if (loading) return;
    setLoading(true);
    try {
      const payload = { ...formData };
      if (payload.has_variants) {
        delete payload.selling_price;
        delete payload.mrp;
        delete payload.cost;
        delete payload.stock_quantity;
      }
      if (product) {
        delete payload.stock_quantity;
        delete payload.low_stock_threshold;
        delete payload.reorder_quantity;
        delete payload.track_stock;
      }
      if (!fieldAccess.pricing) {
        delete payload.selling_price;
        delete payload.mrp;
        delete payload.tax_rate;
        delete payload.is_taxable;
        if (!product) {
          payload.selling_price = 0;
          payload.mrp = 0;
        }
      }
      if (!fieldAccess.cost) {
        delete payload.cost;
        if (!product) {
          payload.cost = 0;
        }
      }
      if (!fieldAccess.stock) {
        delete payload.stock_quantity;
        delete payload.low_stock_threshold;
        delete payload.reorder_quantity;
        delete payload.track_stock;
        if (!product) {
          payload.stock_quantity = 0;
        }
      }
      if (!variantsEnabled) {
        payload.has_variants = false;
        payload.available_sizes = [];
        payload.available_colors = [];
      }

      const submitData = new FormData();
      
      Object.keys(payload).forEach(key => {
        // Skip SKU and Barcode - they are system-generated
        if (key === 'sku' || key === 'barcode') {
          return;
        }
        if (key === 'available_sizes' || key === 'available_colors') {
          // Handle array fields
          payload[key].forEach(id => {
            submitData.append(key, id);
          });
        } else if (payload[key] !== '' && payload[key] !== null && payload[key] !== undefined) {
          submitData.append(key, payload[key]);
        }
      });
      
      views.forEach((view) => {
        if (!view.file) return;
        if (view.slot === 1) submitData.append('image', view.file);
        else submitData.append(`photo_${view.slot}`, view.file);
      });
      const cleared = views
        .filter((view) => view.clear && view.saved)
        .map((view) => view.slot);
      if (cleared.length) submitData.append('clear_photos', cleared.join(','));
      const photosTouched = views.some((view) => view.file || (view.clear && view.saved));
      const savedFeatured = Number(
        (Array.isArray(product?.photos) ? product.photos : []).find((row) => row.is_featured)?.slot
        || product?.featured_slot
        || 1
      );
      if (!product || photosTouched || featuredSlot !== savedFeatured) {
        submitData.append('featured_slot', String(featuredSlot));
      }

      if (payload.has_variants && variantCombinationKeys.length) {
        submitData.append(
          'variant_combinations',
          JSON.stringify(
            combinationsPayloadFromKeys(variantCombinationKeys, variantDraftsRef.current)
          )
        );
      }

      const needsReason =
        makerCheckerOn &&
        product &&
        (forceShowChangeReason ||
          productEditNeedsReason(payload, product, {
            financialFieldsLocked: makerCheckerFinancialLocked,
            variantProduct: payload.has_variants,
            fieldAccess,
          }) ||
          sensitiveVariantDraftApplies);
      if (needsReason) {
        const reasonError = stockReasonValidationMessage(changeReason);
        if (reasonError) {
          toast.warning(
            reasonError === 'A reason is required for stock changes.'
              ? 'Enter a reason below — unit, price, cost, or stock changes need manager approval.'
              : reasonError
          );
          setLoading(false);
          return;
        }
        submitData.append('reason', changeReason.trim());
      } else if (makerCheckerOn && !product && sensitiveVariantDraftApplies) {
        const reasonError = stockReasonValidationMessage(changeReason);
        if (reasonError) {
          toast.warning(
            reasonError === 'A reason is required for stock changes.'
              ? 'Enter a reason below — variant price or cost changes need manager approval.'
              : reasonError
          );
          setLoading(false);
          return;
        }
      }

      let response;
      let savedProductId = product?.id;
      if (product) {
        response = await productsAPI.update(product.id, submitData);
        if (isPendingApprovalResponse(response.status)) {
          toast.warning(pendingApprovalToastMessage());
          const refreshed = response.data?.product;
          if (refreshed?.pending_approval) {
            setPendingApproval(refreshed.pending_approval);
          } else if (extractPendingChange(response.data)) {
            setPendingApproval((prev) => ({
              ...(prev || {}),
              pending_price: true,
              message: 'Pending approval — changes not yet active',
            }));
          }
        } else {
          toast.success('Product updated successfully');
          setPendingApproval(response.data?.pending_approval || null);
        }
      } else {
        response = await productsAPI.create(submitData);
        savedProductId = response.data?.id;
        toast.success('Product created successfully');
      }

      if (payload.has_variants && savedProductId && Object.keys(variantDraftsRef.current).length) {
        try {
          const { applied } = await applyVariantDraftsAfterProductSave(
            savedProductId,
            variantDraftsRef.current,
            {
              includeStock: !product && showStockFields && fieldAccess.stock,
              reason: makerCheckerOn ? changeReason.trim() : '',
            }
          );
          if (applied > 0) {
            toast.success(
              product
                ? `Updated ${applied} variant row(s)`
                : `Updated price and stock for ${applied} variant row(s)`
            );
          }
        } catch (err) {
          const detail = err?.message || 'Edit variants and try again.';
          toast.warning(
            product
              ? `Product saved, but some variant price or cost values could not be applied. ${detail}`
              : `Product saved, but some variant price or stock values could not be applied. ${detail}`
          );
        }
      }

      setShowCommitConfirm(false);
      setTimeout(() => {
        onSave();
      }, 200);
    } catch (error) {
      setShowCommitConfirm(false);
      if (error.response?.data) {
        const raw = error.response.data;
        const mapped = {};
        Object.entries(raw).forEach(([key, val]) => {
          const msg = Array.isArray(val) ? val.join(' ') : String(val);
          if (key === 'price') {
            mapped.selling_price = msg;
          } else {
            mapped[key] = msg;
          }
        });
        const reasonFromApi = extractApiReasonError(raw);
        if (reasonFromApi) {
          setForceShowChangeReason(true);
        }
        const errorMessage =
          reasonFromApi ||
          raw.error ||
          mapped.cost ||
          mapped.selling_price ||
          mapped.price ||
          Object.values(mapped).join(', ') ||
          'Failed to save product';
        setErrors({ ...mapped, _form: mapped._form || raw.error || errorMessage });
        toast.error(errorMessage);
      } else {
        const msg = 'Failed to save product: ' + (error.message || 'Unknown error');
        setErrors({ _form: msg });
        toast.error(msg);
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="slide-in-overlay"
      onClick={(e) => {
        if (e.target !== e.currentTarget) return;
        if (showCategoryForm || showSubcategoryForm || showSupplierForm) return;
        onClose();
      }}
    >
      <div className="slide-in-panel" onClick={(e) => e.stopPropagation()}>
        <div className="slide-in-panel-header">
          <h2>{product ? 'Edit Product' : 'Add Product'}</h2>
          <button onClick={onClose} className="slide-in-panel-close">×</button>
        </div>

        <div className="slide-in-panel-body">
          <form onSubmit={handleSubmit} className="product-form">
          <FormBanner message={formBannerMessage(errors)} />
          <div className="form-row">
            <div className="form-group">
              <label>Product Name *</label>
              <input
                type="text"
                name="name"
                value={formData.name}
                onChange={handleChange}
                required
                aria-invalid={Boolean(errors.name || duplicateMessage)}
              />
              {errors.name ? (
                <span className="error">{errors.name}</span>
              ) : duplicateMessage ? (
                <span className="error" role="alert">{duplicateMessage}</span>
              ) : null}
            </div>

          </div>

          <div className="form-row form-row-paired">
            <div className="form-group">
              <label>Category</label>
              <div className="select-with-add">
                <SearchableSelect
                  name="category"
                  value={formData.category}
                  onChange={handleChange}
                  options={allCategories.filter(cat => !cat.parent).map(cat => ({
                    id: cat.id,
                    name: cat.name,
                  }))}
                  placeholder="Select category…"
                  searchable={true}
                  onAddNew={() => setShowCategoryForm(true)}
                  addNewLabel="+ Add category"
                />
              </div>
            </div>

            <div className="form-group">
              <label>Subcategory</label>
              <div className="select-with-add">
                <SearchableSelect
                  key={`subcategory-${formData.category || 'none'}`}
                  name="subcategory"
                  value={formData.subcategory}
                  onChange={handleChange}
                  options={subcategories.map((subcat) => ({
                    id: subcat.id,
                    name: subcat.name,
                  }))}
                  placeholder={
                    !formData.category
                      ? 'Select category first'
                      : subcategories.length === 0
                        ? 'No subcategories — add one'
                        : 'Select subcategory (optional)'
                  }
                  searchable={true}
                  disabled={!formData.category}
                  onSearchTermChange={setSubcategorySearchTerm}
                  noResultsHint={subcategoryHint}
                  onAddNew={
                    formData.category
                      ? () => {
                          setSubcategoryFormInitialName(subcategorySearchTerm.trim());
                          setShowSubcategoryForm(true);
                        }
                      : () => {
                          toast.error('Select a category before adding a subcategory');
                        }
                  }
                  addNewLabel="+ Add subcategory"
                />
                {formData.category && subcategories.length === 0 && (
                  <small className="form-text text-muted">
                    Optional. Use + Add subcategory or leave empty.
                  </small>
                )}
              </div>
            </div>
          </div>

          {variantsEnabled ? (
          <div className="form-row">
            <div className="form-group">
              <label>
                <input
                  type="checkbox"
                  name="has_variants"
                  checked={formData.has_variants}
                  onChange={handleChange}
                />
                {' '}This product has size/color variants
              </label>
            </div>
          </div>
          ) : (
            <p className="mb-2 text-sm text-muted-foreground">
              Size/color variants are turned off. Enable{' '}
              <strong>Products → Product Variants</strong> in Module Settings if you need them.
            </p>
          )}

          {variantsEnabled && formData.has_variants && (
            <>
            {(sizes.length === 0 || colors.length === 0) && (
              <div className="form-banner-error mb-3" role="status">
                {sizes.length === 0 && colors.length === 0
                  ? 'No sizes or colors exist yet. '
                  : sizes.length === 0
                    ? 'No sizes defined yet. '
                    : 'No colors defined yet. '}
                Add them under{' '}
                <Link to="/product-attributes" className="font-medium underline">
                  Sizes, colors &amp; units
                </Link>
                , then return here and select from the lists below.
              </div>
            )}
            <div className="mt-2">
              <p className="mb-2 text-sm text-muted-foreground">
                Build variants one at a time — pick a size and color, click{' '}
                <strong>Add variant</strong>, then enter
                {showMrp && showPricingFields ? ' MRP,' : ''} price
                {canEditVariantCost ? ', cost' : ''}
                {showStockFields && !product ? ', and opening stock' : ''}{' '}
                for that row
                {showStockFields && !product
                  ? '. Set low-stock threshold and reorder quantity above — they apply to every variant.'
                  : '.'}
              </p>
              <ProductVariantsPanel
                productId={product?.id}
                sizes={sizes}
                colors={colors}
                canEditPrice={showPricingFields}
                canEditMrp={showMrp && showPricingFields}
                canEditStock={showStockFields && !product}
                canEditCost={canEditVariantCost}
                defaultLowStockThreshold={formData.low_stock_threshold}
                onDraftsChange={handleVariantDraftsChange}
                onCombinationKeysChange={handleVariantCombinationKeysChange}
              />
            </div>
            </>
          )}

          {showPricingFields && !formData.has_variants && (
          <div className="form-row">
            {showMrp && (
            <div className="form-group">
              <label>MRP (KES)</label>
              <input
                type="number"
                name="mrp"
                value={formData.mrp}
                onChange={handleChange}
                step="0.01"
                min="0"
                placeholder="List / sticker price"
              />
              {errors.mrp && <span className="error">{errors.mrp}</span>}
              <small className="text-muted">Maximum retail price for display</small>
            </div>
            )}

            <div className="form-group">
              <label className={SELLING_PRICE_CLASS}>Selling price (KES) *</label>
              <input
                type="number"
                name="selling_price"
                value={formData.selling_price}
                onChange={handleChange}
                step="0.01"
                min="0"
                required
                className={SELLING_PRICE_CLASS}
              />
              {errors.selling_price && <span className="error">{errors.selling_price}</span>}
              <small className="text-muted">Used at POS, on invoices, and in all reports</small>
              {product && holdOldPrice && Number(product.stock_quantity || 0) > 0 ? (
                <small className="mt-1 block text-muted">
                  Pieces already in stock keep the current selling price and cost until they finish.
                  {product.queued_price != null
                    ? ` Shop still sells at ${formatCurrency(product.selling_price ?? product.price ?? 0)} until then.`
                    : ''}
                </small>
              ) : null}
            </div>
          </div>
          )}

          {canEditVariantCost && !formData.has_variants && (
          <div className="form-row">
            <div className="form-group">
              <label className="inline-flex flex-wrap items-center gap-2">
                Cost (KES) *
                <PendingApprovalBadges pendingApproval={pendingApproval} />
              </label>
              <input
                type="number"
                name="cost"
                value={formData.cost}
                onChange={handleChange}
                step="0.01"
                min="0.01"
                required
              />
              <small className="form-text">Required — used for trading profit and stock valuation.</small>
              {errors.cost && <span className="error">{errors.cost}</span>}
              {pendingCost != null && (
                <small className="mt-1 block text-amber-700">
                  Pending approval: {formatCurrency(pendingCost)} (current live cost:{' '}
                  {formatCurrency(product?.cost ?? 0)})
                </small>
              )}
              {product && product.queued_cost != null && holdOldPrice ? (
                <small className="mt-1 block text-muted">
                  Current stock still uses cost {formatCurrency(product.cost ?? 0)} until it finishes.
                </small>
              ) : null}
            </div>
          </div>
          )}

          {product && showStockFields ? (
            <p className="form-text">The count stays as it is here. Change it from Stock.</p>
          ) : null}

          {showStockFields && !product && (
          <div className="form-row">
            {formData.has_variants ? null : (
            <div className="form-group">
              <label htmlFor="product-opening-stock">{STOCK_OPENING_LABEL}</label>
              <small className="form-text">{STOCK_OPENING_HINT}</small>
              <input
                id="product-opening-stock"
                type="number"
                name="stock_quantity"
                value={formData.stock_quantity}
                onChange={handleChange}
                min="0"
              />
            </div>
            )}
            <div className="form-group">
              <label htmlFor="product-low-stock-threshold">Low Stock Threshold</label>
              {formData.has_variants ? (
                <small className="form-text">Default for new variants — adjust per row below.</small>
              ) : null}
              <input
                id="product-low-stock-threshold"
                type="number"
                name="low_stock_threshold"
                value={formData.low_stock_threshold}
                onChange={handleChange}
                min="0"
              />
            </div>

            <div className="form-group">
              <label htmlFor="product-reorder-quantity">Reorder Quantity</label>
              {formData.has_variants ? (
                <small className="form-text">Suggested restock quantity for this product.</small>
              ) : null}
              <input
                id="product-reorder-quantity"
                type="number"
                name="reorder_quantity"
                value={formData.reorder_quantity}
                onChange={handleChange}
                min="0"
              />
            </div>
          </div>
          )}

          <div className="form-row">
            <div className="form-group">
              <label>Unit</label>
              <SearchableSelect
                name="unit"
                value={formData.unit}
                onChange={handleChange}
                options={unitOptions}
                placeholder="Select unit..."
                searchable={true}
              />
            </div>
          </div>

          <div className="form-row">
            <div className="form-group">
              <label>Supplier (Optional)</label>
              <div className="select-with-add">
                <SearchableSelect
                  name="supplier"
                  value={formData.supplier}
                  onChange={handleChange}
                  options={suppliers.map(sup => ({
                    id: sup.id,
                    name: sup.name
                  }))}
                  placeholder="Select supplier (optional)..."
                  searchable={true}
                  onAddNew={() => {
                    setShowSupplierForm(true);
                  }}
                  addNewLabel="+ Add New Supplier"
                />
              </div>
              {formData.supplier_name && !formData.supplier && (
                <small className="form-text">Legacy supplier: {formData.supplier_name}</small>
              )}
              {suppliers.length === 0 && (
                <small className="form-text">No suppliers available. Click "+ Add New Supplier" to create one.</small>
              )}
            </div>

            <div className="form-group">
              <label>Supplier Contact (Legacy - Optional)</label>
              <input
                type="text"
                name="supplier_contact"
                value={formData.supplier_contact}
                onChange={handleChange}
                placeholder="Legacy field - use supplier dropdown above"
                disabled={!!formData.supplier}
              />
              {formData.supplier && (
                <small className="form-text">Using selected supplier above</small>
              )}
            </div>
          </div>

          {showPricingFields && (
          <div className="form-row">
            <div className="form-group">
              <label>Tax Rate (%)</label>
              <input
                type="number"
                name="tax_rate"
                value={formData.tax_rate}
                onChange={handleChange}
                step="0.01"
                min="0"
              />
            </div>
          </div>
          )}

          <div className="form-row">
            <div className="form-group">
              <label>Product photos</label>
              <p className="form-text">
                One featured photo and up to three other views. Each file must be 2 MB or smaller.
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                {views.map((view) => (
                  <div key={view.slot} className="rounded-md border border-border p-2">
                    <label className="mb-1 flex items-center gap-2 text-sm">
                      <input
                        type="radio"
                        name="featured_slot"
                        checked={featuredSlot === view.slot}
                        onChange={() => setFeaturedSlot(view.slot)}
                        aria-label={`Feature view ${view.slot}`}
                      />
                      {view.slot === featuredSlot ? 'Featured view' : `View ${view.slot}`}
                    </label>
                    <input
                      id={view.slot === 1 ? 'product-image' : `product-image-${view.slot}`}
                      type="file"
                      accept="image/*"
                      data-testid={view.slot === 1 ? 'product-image-input' : `product-image-${view.slot}`}
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (!file) return;
                        if (file.size > 2 * 1024 * 1024) {
                          toast.error('Each photo must be 2 MB or smaller.');
                          event.target.value = '';
                          return;
                        }
                        if (view.slot === 1) setImage(file);
                        setViews((prev) => prev.map((row) => (
                          row.slot === view.slot
                            ? { ...row, file, clear: false }
                            : row
                        )));
                        const reader = new FileReader();
                        reader.onloadend = () => {
                          setViews((prev) => prev.map((row) => (
                            row.slot === view.slot
                              ? { ...row, preview: reader.result }
                              : row
                          )));
                          if (view.slot === 1) setImagePreview(reader.result);
                        };
                        reader.readAsDataURL(file);
                      }}
                    />
                    {(view.preview || (view.slot === 1 && imagePreview)) && !view.clear && (
                      <img
                        src={view.preview || imagePreview}
                        alt={`View ${view.slot}`}
                        className="image-preview mt-2"
                      />
                    )}
                    {(view.preview || view.file) && (
                      <button
                        type="button"
                        className="mt-1 text-xs text-destructive"
                        onClick={() => {
                          if (view.slot === 1) {
                            setImage(null);
                            setImagePreview(null);
                          }
                          setViews((prev) => prev.map((row) => (
                            row.slot === view.slot
                              ? { ...row, file: null, preview: '', clear: true }
                              : row
                          )));
                        }}
                      >
                        Remove view {view.slot}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="form-group">
            <label>Description</label>
            <textarea
              name="description"
              value={formData.description}
              onChange={handleChange}
              rows="3"
            />
          </div>

          <div className="form-checkboxes">
            {showStockFields && !product && (
            <label>
              <input
                type="checkbox"
                name="track_stock"
                checked={formData.track_stock}
                onChange={handleChange}
              />
              Track Stock
            </label>
            )}
            {showPricingFields && (
            <label>
              <input
                type="checkbox"
                name="is_taxable"
                checked={formData.is_taxable}
                onChange={handleChange}
              />
              Taxable
            </label>
            )}
            {showProductStatus && (
            <label>
              <input
                type="checkbox"
                name="is_active"
                checked={formData.is_active}
                onChange={handleChange}
              />
              Active
            </label>
            )}
          </div>

          </form>
        </div>
        {showCatalogChangeReason ? (
          <div className="border-t border-amber-200/80 bg-amber-50/30 px-4 py-3 dark:border-amber-900 dark:bg-amber-950/20">
            <ChangeReasonField
              context="catalog"
              minLength={5}
              value={changeReason}
              onChange={setChangeReason}
            />
          </div>
        ) : null}

        {variantsEnabled && formData.has_variants ? (
          <div className="border-t border-border px-4 py-3">
            <VariantDraftSummary
              productName={formData.name}
              draftsByKey={variantDrafts}
              sizes={sizes}
              colors={colors}
            />
          </div>
        ) : null}

        <div className="slide-in-panel-footer">
          <button type="button" onClick={onClose} className="btn btn-secondary">Cancel</button>
          <button type="submit" onClick={handleSubmit} disabled={loading} className="btn btn-primary">
            {loading ? 'Saving...' : product ? 'Update' : 'Create'}
          </button>
        </div>
      </div>

      <CommitConfirm
        open={showCommitConfirm}
        onOpenChange={(open) => {
          if (!open && !loading) setShowCommitConfirm(false);
        }}
        title={product ? 'Update this product?' : 'Create this product?'}
        description={productConfirmDescription}
        rows={productCommitRows(formData, { isEdit: !!product, includeCost: showCostField })}
        submitting={loading}
        confirmText={product ? 'Confirm & update' : 'Confirm & create'}
        onConfirm={confirmCommit}
      />

      <CenterScreenLoader
        open={loading}
        label={product ? 'Saving product…' : 'Creating product…'}
      />

      {/* Category Form - Nested Slide-in Panel */}
      <CategoryForm
        isOpen={showCategoryForm}
        onClose={() => setShowCategoryForm(false)}
        onSave={handleCategoryCreated}
        categories={allCategories}
      />

      {/* Subcategory Form - Nested Slide-in Panel */}
      <CategoryForm
        isOpen={showSubcategoryForm}
        onClose={() => {
          setShowSubcategoryForm(false);
          setSubcategoryFormInitialName('');
        }}
        onSave={handleSubcategoryCreated}
        onResolveDuplicate={handleResolveSubcategoryDuplicate}
        initialName={subcategoryFormInitialName}
        parentCategory={formData.category}
        categories={allCategories}
      />

      {/* Supplier Form - Nested Slide-in Panel - Only show when explicitly requested */}
      {showSupplierForm && (
        <SupplierForm
          supplier={null}
          onClose={() => setShowSupplierForm(false)}
          onSave={handleSupplierCreated}
        />
      )}
    </div>
  );
};

export default ProductForm;

