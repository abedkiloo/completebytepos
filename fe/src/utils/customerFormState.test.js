import {
  EMPTY_CUSTOMER_FORM,
  customerFormFromRecord,
  customerSavePayload,
  validateCustomerForm,
} from './customerFormState';

describe('customerFormState', () => {
  it('maps a customer record into the editor form', () => {
    const form = customerFormFromRecord({
      name: 'Wambua Hardware',
      owner_name: 'Jane',
      phone: '0712345678',
      gender: 'female',
      county: 'Nairobi',
      sub_county: 'Kamukunji',
      ward: 'Pumwani',
      typical_goods: ['cement'],
      latitude: -1.2921,
      longitude: 36.8219,
      location_accuracy: 12,
    });
    expect(form.name).toBe('Wambua Hardware');
    expect(form.owner_name).toBe('Jane');
    expect(form.gender).toBe('female');
    expect(form.ward).toBe('Pumwani');
    expect(form.typical_goods).toEqual(['cement']);
    expect(form.latitude).toBeCloseTo(-1.2921);
    expect(form.longitude).toBeCloseTo(36.8219);
    expect(customerSavePayload(form).phone).toBe('0712345678');
    expect(customerSavePayload(form).gender).toBe('female');
    expect(customerSavePayload(form).latitude).toBeCloseTo(-1.2921);
    expect(customerSavePayload(form).longitude).toBeCloseTo(36.8219);
  });

  it('corrected: empty form and missing admin fields stay blank (no Landimawe invent)', () => {
    expect(EMPTY_CUSTOMER_FORM.county).toBe('');
    expect(EMPTY_CUSTOMER_FORM.ward).toBe('');
    const form = customerFormFromRecord({
      name: 'No Admin Duka',
      phone: '0712000000',
    });
    expect(form.county).toBe('');
    expect(form.sub_county).toBe('');
    expect(form.ward).toBe('');
  });

  it('requires county, sub-county, and ward', () => {
    const errors = validateCustomerForm({ name: 'Wambua Hardware' });
    expect(errors.county).toBeTruthy();
    expect(errors.sub_county).toBeTruthy();
    expect(errors.ward).toBeTruthy();
    expect(
      validateCustomerForm({
        name: 'Wambua Hardware',
        county: 'Nairobi',
        sub_county: 'Kamukunji',
        ward: 'Pumwani',
      }).county
    ).toBeFalsy();
  });

  it('corrected: save payload can clear a prior GPS pin on edit', () => {
    const form = customerFormFromRecord({
      name: 'Clear Pin Duka',
      latitude: -1.29,
      longitude: 36.82,
      location_accuracy: 10,
    });
    form.latitude = null;
    form.longitude = null;
    form.location_accuracy = null;
    const payload = customerSavePayload(form);
    expect(payload.latitude).toBeNull();
    expect(payload.longitude).toBeNull();
    expect(payload.location_accuracy).toBeNull();
  });

  it('requires a duka name', () => {
    expect(validateCustomerForm({ name: '' }).name).toBeTruthy();
  });

  it('treats gender as optional unless requireGender is explicitly enabled', () => {
    expect(validateCustomerForm({ name: 'Wambua Hardware' }).gender).toBeFalsy();
    expect(validateCustomerForm({ name: 'Wambua Hardware' }, { requireGender: true }).gender).toBeTruthy();
    expect(
      validateCustomerForm({ name: 'Wambua Hardware', gender: 'male' }, { requireGender: true }).gender
    ).toBeFalsy();
  });
});
