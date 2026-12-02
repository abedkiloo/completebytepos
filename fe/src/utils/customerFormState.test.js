import {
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
      typical_goods: ['cement'],
      latitude: -1.2921,
      longitude: 36.8219,
      location_accuracy: 12,
    });
    expect(form.name).toBe('Wambua Hardware');
    expect(form.owner_name).toBe('Jane');
    expect(form.gender).toBe('female');
    expect(form.typical_goods).toEqual(['cement']);
    expect(form.latitude).toBeCloseTo(-1.2921);
    expect(form.longitude).toBeCloseTo(36.8219);
    expect(customerSavePayload(form).phone).toBe('0712345678');
    expect(customerSavePayload(form).gender).toBe('female');
    expect(customerSavePayload(form).latitude).toBeCloseTo(-1.2921);
    expect(customerSavePayload(form).longitude).toBeCloseTo(36.8219);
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
