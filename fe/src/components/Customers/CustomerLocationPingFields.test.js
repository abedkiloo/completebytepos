import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import CustomerLocationPingFields from './CustomerLocationPingFields';
import { snapBrowserLocation } from '../../utils/customerLocationSnap';

jest.mock('lucide-react', () => {
  const React = require('react');
  const Icon = () => React.createElement('span');
  return new Proxy({}, { get: () => Icon });
});

jest.mock('../ui/button', () => ({
  Button: ({ children, onClick, disabled, ...rest }) => (
    <button type="button" onClick={onClick} disabled={disabled} {...rest}>
      {children}
    </button>
  ),
}));

jest.mock('../../utils/customerLocationSnap', () => {
  const actual = jest.requireActual('../../utils/customerLocationSnap');
  return {
    ...actual,
    snapBrowserLocation: jest.fn(),
  };
});

describe('CustomerLocationPingFields', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('corrected: snap applies GPS onto the form for edit/create', async () => {
    snapBrowserLocation.mockResolvedValue({
      latitude: -1.2921,
      longitude: 36.8219,
      location_accuracy: 11,
    });
    const onChange = jest.fn();
    render(
      <CustomerLocationPingFields
        formData={{ latitude: null, longitude: null }}
        onChange={onChange}
      />
    );
    fireEvent.click(screen.getByTestId('customer-form-snap-location'));
    await waitFor(() => {
      expect(onChange).toHaveBeenCalledWith({
        latitude: -1.2921,
        longitude: 36.8219,
        location_accuracy: 11,
      });
    });
  });

  it('clears an existing pin', () => {
    const onChange = jest.fn();
    render(
      <CustomerLocationPingFields
        formData={{ latitude: -1.29, longitude: 36.82, location_accuracy: 10 }}
        onChange={onChange}
      />
    );
    fireEvent.click(screen.getByTestId('customer-form-clear-location'));
    expect(onChange).toHaveBeenCalledWith({
      latitude: null,
      longitude: null,
      location_accuracy: null,
    });
  });

  it('stress: repeated snaps keep working', async () => {
    snapBrowserLocation.mockResolvedValue({
      latitude: -1.25,
      longitude: 36.8,
      location_accuracy: 5,
    });
    const onChange = jest.fn();
    render(
      <CustomerLocationPingFields
        formData={{ latitude: null, longitude: null }}
        onChange={onChange}
      />
    );
    for (let i = 0; i < 8; i += 1) {
      fireEvent.click(screen.getByTestId('customer-form-snap-location'));
      // eslint-disable-next-line no-await-in-loop
      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(i + 1));
    }
    expect(snapBrowserLocation).toHaveBeenCalledTimes(8);
  });

  it('module: disabled while saving blocks snap', () => {
    snapBrowserLocation.mockResolvedValue({
      latitude: -1.2,
      longitude: 36.8,
      location_accuracy: 1,
    });
    const onChange = jest.fn();
    render(
      <CustomerLocationPingFields
        formData={{ latitude: null, longitude: null }}
        onChange={onChange}
        disabled
      />
    );
    expect(screen.getByTestId('customer-form-snap-location')).toBeDisabled();
    fireEvent.click(screen.getByTestId('customer-form-snap-location'));
    expect(snapBrowserLocation).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('security: snap errors surface without leaking raw device details', async () => {
    snapBrowserLocation.mockRejectedValue(new Error('Allow location access so we can pin this duka for deliveries.'));
    render(
      <CustomerLocationPingFields
        formData={{ latitude: null, longitude: null }}
        onChange={jest.fn()}
      />
    );
    fireEvent.click(screen.getByTestId('customer-form-snap-location'));
    expect(await screen.findByTestId('customer-location-ping-error')).toHaveTextContent(
      /Allow location access/i
    );
    expect(screen.queryByText(/coords|device|IMEI|token/i)).not.toBeInTheDocument();
  });
});
