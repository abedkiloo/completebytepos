/** Admin-editable storefront name shown in the header, receipts, and login. */

export const DEFAULT_STORE_NAME = 'Omuwenga Suppliers';
export const DEFAULT_STORE_WORDMARK = 'OMUWENGA';
export const DEFAULT_STORE_TAGLINE = 'Think Furniture, Think Omuwenga';
export const DEFAULT_CONTACT_PHONE = '0718515142';
export const DEFAULT_BRAND_LOGO = '/logo.jpg';

/**
 * Resolve client-configurable branding for the POS landing and sign-in page.
 *
 * Precedence: live store settings from `/api/settings/branding/`, then
 * build-time environment (`REACT_APP_STORE_NAME`, `REACT_APP_STORE_LOGO`,
 * `REACT_APP_STORE_TAGLINE`), then the packaged defaults.
 *
 * @param {object|null|undefined} branding Payload from `/api/settings/branding/`
 *   with optional `store_name`, `logo_url`, and `tagline` (0–120 chars each).
 * @returns {{ name: string, wordmark: string, tagline: string, logoUrl: string }}
 *   Display values for the landing header and logo. Never includes phone numbers.
 */
export function resolveLandingBranding(branding) {
  const envName = String(process.env.REACT_APP_STORE_NAME || '').trim().slice(0, 120);
  const envLogo = String(process.env.REACT_APP_STORE_LOGO || '').trim();
  const envTagline = String(process.env.REACT_APP_STORE_TAGLINE || '').trim().slice(0, 120);

  const apiName = String(branding?.store_name || '').trim().slice(0, 120);
  const apiLogo = String(branding?.logo_url || '').trim();
  const apiTagline = String(branding?.tagline || '').trim().slice(0, 120);

  const name = apiName || envName || DEFAULT_STORE_NAME;
  const wordmark = name === DEFAULT_STORE_NAME ? DEFAULT_STORE_WORDMARK : name.toUpperCase();
  const logoUrl = apiLogo || envLogo || DEFAULT_BRAND_LOGO;
  const tagline = apiTagline
    || envTagline
    || (name === DEFAULT_STORE_NAME ? DEFAULT_STORE_TAGLINE : 'Point of Sale');

  return { name, wordmark, tagline, logoUrl };
}

export function resolveStoreName(settings, fallbacks = []) {
  const fromSettings = String(settings?.store_name || '').trim();
  if (fromSettings) return fromSettings;
  for (const value of fallbacks) {
    const text = String(value || '').trim();
    if (text) return text;
  }
  return DEFAULT_STORE_NAME;
}

export function resolveStoreLogoUrl(settings) {
  const uploaded = String(settings?.receipt_logo_url || '').trim();
  return uploaded || DEFAULT_BRAND_LOGO;
}

export function resolveReceiptLogoUrl(settings) {
  if (settings?.receipt_show_logo === false) return null;
  return resolveStoreLogoUrl(settings);
}

/** Resolves to `url` when it loads, otherwise to the packaged brand logo. */
export function loadableLogoUrl(url, { timeoutMs = 4000 } = {}) {
  if (!url || url === DEFAULT_BRAND_LOGO || typeof Image === 'undefined') {
    return Promise.resolve(url || null);
  }
  return new Promise((resolve) => {
    const img = new Image();
    const timer = setTimeout(() => resolve(DEFAULT_BRAND_LOGO), timeoutMs);
    img.onload = () => {
      clearTimeout(timer);
      resolve(url);
    };
    img.onerror = () => {
      clearTimeout(timer);
      resolve(DEFAULT_BRAND_LOGO);
    };
    img.src = url;
  });
}
