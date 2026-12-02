import {
  formatCustomerLocationPingCoords,
  hasCustomerLocationPing,
  snapBrowserLocation,
} from './customerLocationSnap';

describe('customerLocationSnap (unit)', () => {
  it('detects and formats valid pings', () => {
    expect(hasCustomerLocationPing({ latitude: -1.29, longitude: 36.82 })).toBe(true);
    expect(hasCustomerLocationPing({ latitude: null, longitude: 36.82 })).toBe(false);
    expect(hasCustomerLocationPing(null)).toBe(false);
    expect(formatCustomerLocationPingCoords({ latitude: -1.2921, longitude: 36.8219 })).toBe(
      '-1.29210, 36.82190'
    );
  });

  it('security: rejects out-of-range coordinates as no ping', () => {
    expect(hasCustomerLocationPing({ latitude: 91, longitude: 36 })).toBe(false);
    expect(hasCustomerLocationPing({ latitude: -1, longitude: 181 })).toBe(false);
  });
});

describe('snapBrowserLocation (integration)', () => {
  const original = navigator.geolocation;

  afterEach(() => {
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: original,
    });
  });

  it('resolves coords from the browser geolocation API', async () => {
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition: (ok) =>
          ok({
            coords: { latitude: -1.3, longitude: 36.8, accuracy: 9 },
          }),
      },
    });
    await expect(snapBrowserLocation()).resolves.toEqual({
      latitude: -1.3,
      longitude: 36.8,
      location_accuracy: 9,
    });
  });

  it('maps permission denial to a clear error', async () => {
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition: (_ok, err) => err({ code: 1, message: 'denied' }),
      },
    });
    await expect(snapBrowserLocation()).rejects.toThrow(/Allow location access/i);
  });
});
