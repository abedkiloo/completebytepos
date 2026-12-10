import React from 'react';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';

import CallBookPage from './CallBookPage';

jest.mock('../../services/api', () => ({
  customersAPI: {
    callBook: jest.fn(),
    markCall: jest.fn(),
    holdCall: jest.fn(),
    callBookPlan: jest.fn(),
    saveCallBookPlan: jest.fn(),
    callBookDayLog: jest.fn(),
  },
}));

jest.mock('../../utils/toast', () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

jest.mock('../../utils/roleAccess', () => ({
  isManagerOrAdminFromStorage: () => false,
}));

const { customersAPI } = require('../../services/api');

/**
 * One call-book row for the place-filter fixtures.
 *
 * @param {number} id Customer id.
 * @param {string} name Display name.
 * @param {string} county County.
 * @param {string} subCounty Sub-county.
 * @param {number} weekday Scheduled weekday 0–4.
 * @returns {object} Row shaped like the API. Phone is 10 digits.
 */
function row(id, name, county, subCounty, weekday) {
  return {
    customer_id: id,
    name,
    phone: `07181000${String(id).padStart(2, '0')}`,
    county,
    sub_county: subCounty,
    ward: 'Ward',
    buyer_segment: 'active',
    weekday,
    called_this_week: false,
    outcome: '',
    request_summary: '',
    previous_summary: '',
    follow_up_on: '',
    missed_last_week: false,
    callers_this_week: [],
    callers_last_week: [],
    caller_changed: false,
    call_later_due: false,
    hold: null,
  };
}

const placeBook = {
  summary: {
    week_start: '2026-11-16',
    week_end: '2026-11-20',
    is_call_day: true,
    weekday: 0,
    scope: 'week',
    callable: 3,
    called: 0,
    not_called: 3,
    cannot_call: 0,
    follow_ups: 0,
    missed_last_week: 0,
    today_callable: 2,
    today_not_called: 2,
    days: [
      { weekday: 0, callable: 2, called: 0, not_called: 2, sub_counties: ['Westlands'] },
      { weekday: 1, callable: 1, called: 0, not_called: 1, sub_counties: ['Kiambu Town'] },
      { weekday: 2, callable: 0, called: 0, not_called: 0 },
      { weekday: 3, callable: 0, called: 0, not_called: 0 },
      { weekday: 4, callable: 0, called: 0, not_called: 0 },
    ],
  },
  count: 3,
  page: 1,
  page_size: 10,
  locations: [
    {
      county: 'Kiambu',
      sub_counties: ['Kiambu Town'],
      wards_by_sub_county: { 'Kiambu Town': ['Ndumberi'] },
    },
    {
      county: 'Nairobi',
      sub_counties: ['Westlands'],
      wards_by_sub_county: { Westlands: ['Kangemi', 'Parklands'] },
    },
  ],
  results: [
    row(1, 'Westlands Shop', 'Nairobi', 'Westlands', 0),
    row(2, 'Westlands Two', 'Nairobi', 'Westlands', 0),
    row(3, 'Kiambu Shop', 'Kiambu', 'Kiambu Town', 1),
  ],
};

const noPlaceBook = { ...placeBook, locations: [] };

/**
 * Parameters of the most recent book request.
 *
 * @returns {object} Query params passed to `customersAPI.callBook`. Empty when none.
 */
function lastBookParams() {
  const calls = customersAPI.callBook.mock.calls;
  return calls.length ? calls[calls.length - 1][0] : {};
}

describe('CallBookPage place filter', () => {
  beforeEach(() => {
    customersAPI.callBook.mockResolvedValue({ data: placeBook });
    customersAPI.markCall.mockResolvedValue({ data: { called_this_week: true } });
    customersAPI.holdCall.mockResolvedValue({ data: { day_claim: true, hold_minutes: 480 } });
    customersAPI.callBookDayLog.mockResolvedValue({
      data: { day: '2026-11-16', count: 0, callers: [], results: [] },
    });
  });

  test('lists counties and sends the chosen county from every day', async () => {
    render(<CallBookPage />);
    const county = await screen.findByTestId('call-book-county');
    const options = within(county).getAllByRole('option').map((option) => option.textContent);
    expect(options).toEqual(['All counties', 'Kiambu', 'Nairobi']);

    fireEvent.change(county, { target: { value: 'Kiambu' } });

    await waitFor(() => {
      expect(lastBookParams()).toEqual(expect.objectContaining({ county: 'Kiambu' }));
    });
    expect(lastBookParams().sub_county).toBeUndefined();
    expect(screen.getByTestId('call-book-place-label')).toHaveTextContent(
      'Showing Kiambu from every day.',
    );
    expect(await screen.findByText('Any day · Kiambu')).toBeInTheDocument();
  });

  test('sub-county follows the county, and All places returns to the normal list', async () => {
    render(<CallBookPage />);
    await screen.findByTestId('call-book-county');
    const sub = screen.getByTestId('call-book-sub-county');
    const ward = screen.getByTestId('call-book-ward');
    expect(sub).toBeDisabled();
    expect(ward).toBeDisabled();

    fireEvent.change(screen.getByTestId('call-book-county'), { target: { value: 'Nairobi' } });
    await waitFor(() => expect(sub).not.toBeDisabled());
    expect(ward).toBeDisabled();
    expect(within(sub).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'All sub-counties',
      'Westlands',
    ]);

    fireEvent.change(sub, { target: { value: 'Westlands' } });
    await waitFor(() => expect(ward).not.toBeDisabled());
    expect(within(ward).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'All wards',
      'Kangemi',
      'Parklands',
    ]);

    fireEvent.change(ward, { target: { value: 'Parklands' } });
    await waitFor(() => {
      expect(lastBookParams()).toEqual(
        expect.objectContaining({ county: 'Nairobi', sub_county: 'Westlands', ward: 'Parklands' }),
      );
    });
    expect(screen.getByTestId('call-book-place-label')).toHaveTextContent(
      'Showing Nairobi · Westlands · Parklands from every day.',
    );

    fireEvent.click(screen.getByTestId('call-book-place-clear'));
    await waitFor(() => {
      expect(lastBookParams().county).toBeUndefined();
    });
    expect(lastBookParams().sub_county).toBeUndefined();
    expect(lastBookParams().ward).toBeUndefined();
    expect(screen.queryByTestId('call-book-place-label')).not.toBeInTheDocument();
  });

  test('corrected: place mode hides the single-day ticker', async () => {
    render(<CallBookPage />);
    expect(await screen.findByTestId('call-day-ticker')).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('call-book-county'), { target: { value: 'Nairobi' } });

    await waitFor(() => {
      expect(screen.queryByTestId('call-day-ticker')).not.toBeInTheDocument();
    });
  });

  test('module: no place choices are shown when the location feature is off', async () => {
    customersAPI.callBook.mockResolvedValue({ data: noPlaceBook });
    render(<CallBookPage />);
    await screen.findByText('Westlands Shop');
    expect(screen.queryByTestId('call-book-place-filter')).not.toBeInTheDocument();
    expect(screen.queryByTestId('call-book-county')).not.toBeInTheDocument();
  });

  test('security: place choices show names only, never a phone number', async () => {
    render(<CallBookPage />);
    const filter = await screen.findByTestId('call-book-place-filter');
    expect(filter.textContent).not.toMatch(/0718/);
    expect(filter.textContent).not.toMatch(/\d{7,}/);
  });

  test('stress: rapid county changes end on the last county sent once', async () => {
    render(<CallBookPage />);
    const county = await screen.findByTestId('call-book-county');
    for (let index = 0; index < 25; index += 1) {
      fireEvent.change(county, { target: { value: index % 2 ? 'Kiambu' : 'Nairobi' } });
    }
    fireEvent.change(county, { target: { value: 'Kiambu' } });
    await waitFor(() => {
      expect(lastBookParams()).toEqual(expect.objectContaining({ county: 'Kiambu' }));
    });
    expect(county).toHaveValue('Kiambu');
  });
});
