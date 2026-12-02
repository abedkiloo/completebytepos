/**
 * Browser GPS helpers for customer location ping (create + edit).
 */

/**
 * True when both coordinates are finite numbers in valid ranges.
 *
 * @param {object|null|undefined} ping
 * @returns {boolean}
 */
export function hasCustomerLocationPing(ping) {
  if (!ping) return false;
  // Number(null) === 0 — reject null/blank before coercing.
  if (ping.latitude == null || ping.latitude === '') return false;
  if (ping.longitude == null || ping.longitude === '') return false;
  const lat = Number(ping.latitude);
  const lng = Number(ping.longitude);
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

/**
 * Format a ping for the form card (5 decimal places).
 *
 * @param {object|null|undefined} ping
 * @returns {string} Empty when missing; otherwise `"lat, lng"`.
 */
export function formatCustomerLocationPingCoords(ping) {
  if (!hasCustomerLocationPing(ping)) return '';
  return `${Number(ping.latitude).toFixed(5)}, ${Number(ping.longitude).toFixed(5)}`;
}

/**
 * Snap the device / browser current position for a duka pin.
 *
 * @param {{ timeoutMs?: number }} [options]
 * @param {number} [options.timeoutMs=15000] Geolocate timeout 1–60000 ms.
 * @returns {Promise<{ latitude: number, longitude: number, location_accuracy: number|null }>}
 */
export function snapBrowserLocation({ timeoutMs = 15000 } = {}) {
  const timeout = Math.max(1, Math.min(60000, Number(timeoutMs) || 15000));
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(new Error('Location is not available in this browser.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const latitude = pos?.coords?.latitude;
        const longitude = pos?.coords?.longitude;
        const accuracy = pos?.coords?.accuracy;
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
          reject(new Error('Could not read a valid GPS position.'));
          return;
        }
        resolve({
          latitude,
          longitude,
          location_accuracy: Number.isFinite(accuracy) ? accuracy : null,
        });
      },
      (err) => {
        const code = err?.code;
        if (code === 1) {
          reject(
            new Error('Allow location access so we can pin this duka for deliveries.')
          );
          return;
        }
        if (code === 2) {
          reject(new Error('Turn on location services, then snap again.'));
          return;
        }
        if (code === 3) {
          reject(new Error('Location timed out. Try snap again outdoors.'));
          return;
        }
        reject(new Error(err?.message || 'Could not snap location.'));
      },
      { enableHighAccuracy: true, timeout, maximumAge: 0 }
    );
  });
}
