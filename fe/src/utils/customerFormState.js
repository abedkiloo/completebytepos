import { typicalGoodsPayload } from '../components/Customers/TypicalGoodsFields';
import { emailMessage, personNameMessage, phoneMessage } from './formValidation';

export const KENYA_LOCATION_DEFAULTS = {
  county: 'Nairobi',
  sub_county: 'Starehe',
  ward: 'Landimawe',
};

export const CUSTOMER_GENDER_OPTIONS = [
  { value: 'male', label: 'Male' },
  { value: 'female', label: 'Female' },
];

export const EMPTY_CUSTOMER_FORM = {
  name: '',
  owner_name: '',
  customer_type: 'business',
  gender: '',
  email: '',
  phone: '',
  address: '',
  // Blank until the user picks — do not pre-fill Landimawe/Starehe/Nairobi.
  city: '',
  county: '',
  sub_county: '',
  ward: '',
  country: 'Kenya',
  tax_id: '',
  notes: '',
  contact_person: '',
  typical_goods: [''],
  is_active: true,
  latitude: null,
  longitude: null,
  location_accuracy: null,
};

/**
 * Coerce a GPS number from API / form state; invalid values become null.
 *
 * @param {unknown} value Raw latitude, longitude, or accuracy.
 * @returns {number|null}
 */
function coordOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function customerFormFromRecord(customer) {
  if (!customer) return { ...EMPTY_CUSTOMER_FORM };
  return {
    name: customer.name || '',
    owner_name: customer.owner_name || '',
    customer_type: customer.customer_type || 'business',
    gender: customer.gender || '',
    email: customer.email || '',
    phone: customer.phone || '',
    address: customer.address || '',
    city: customer.city || customer.county || '',
    // Keep blanks blank on edit so save does not invent Landimawe.
    county: customer.county || customer.city || '',
    sub_county: customer.sub_county || '',
    ward: customer.ward || '',
    country: customer.country || 'Kenya',
    tax_id: customer.tax_id || '',
    notes: customer.notes || '',
    contact_person: customer.contact_person || '',
    typical_goods:
      Array.isArray(customer.typical_goods) && customer.typical_goods.length
        ? customer.typical_goods
        : [''],
    is_active: customer.is_active !== undefined ? customer.is_active : true,
    latitude: coordOrNull(customer.latitude),
    longitude: coordOrNull(customer.longitude),
    location_accuracy: coordOrNull(customer.location_accuracy),
  };
}

export function customerSavePayload(formData) {
  const latitude = coordOrNull(formData.latitude);
  const longitude = coordOrNull(formData.longitude);
  const locationAccuracy = coordOrNull(formData.location_accuracy);
  const hasPing = latitude != null && longitude != null;
  return {
    name: String(formData.name || '').trim(),
    customer_type: formData.customer_type,
    gender: String(formData.gender || '').trim().toLowerCase(),
    email: String(formData.email || '').trim(),
    phone: String(formData.phone || '').trim(),
    owner_name: String(formData.owner_name || '').trim(),
    address: String(formData.address || '').trim(),
    city: String(formData.county || formData.city || '').trim(),
    county: String(formData.county || '').trim(),
    sub_county: String(formData.sub_county || '').trim(),
    ward: String(formData.ward || '').trim(),
    country: String(formData.country || '').trim() || 'Kenya',
    tax_id: String(formData.tax_id || '').trim(),
    notes: String(formData.notes || '').trim(),
    contact_person: String(formData.contact_person || '').trim(),
    typical_goods: typicalGoodsPayload(formData.typical_goods),
    is_active: formData.is_active,
    // Always send GPS keys so edit can update or clear a prior pin.
    latitude: hasPing ? latitude : null,
    longitude: hasPing ? longitude : null,
    location_accuracy: hasPing ? locationAccuracy : null,
  };
}

/**
 * Client-side customer create/edit checks before calling the API.
 *
 * @param {object} formData Editor state (name, phone, Kenya admin, etc.).
 * @param {{ requireGender?: boolean }} [options]
 * @returns {Record<string, string>} Field → message; empty object when valid.
 */
export function validateCustomerForm(formData, { requireGender = false } = {}) {
  const errors = {};
  const nameErr = personNameMessage(formData.name, {
    label: 'duka name',
    example: 'Wambua Hardware',
  });
  if (nameErr) errors.name = nameErr;

  const gender = String(formData.gender || '').trim().toLowerCase();
  if (requireGender && !gender) {
    errors.gender = 'Select whether this customer is male or female.';
  } else if (gender && !['male', 'female'].includes(gender)) {
    errors.gender = 'Choose Male or Female.';
  }

  const emailErr = emailMessage(formData.email);
  if (emailErr) errors.email = emailErr;

  const phoneErr = phoneMessage(formData.phone);
  if (phoneErr) errors.phone = phoneErr;

  if (!String(formData.county || '').trim()) {
    errors.county = 'Select a county.';
  }
  if (!String(formData.sub_county || '').trim()) {
    errors.sub_county = 'Select a sub-county.';
  }
  if (!String(formData.ward || '').trim()) {
    errors.ward = 'Select a ward.';
  }

  return errors;
}

export function customerFormBackendErrors(data) {
  if (!data || typeof data !== 'object' || data.error || data.detail) return null;
  const backendErrors = {};
  for (const [field, messages] of Object.entries(data)) {
    backendErrors[field] = Array.isArray(messages) ? messages.join(', ') : String(messages);
  }
  return Object.keys(backendErrors).length ? backendErrors : null;
}
