import { resolveMediaUrl } from './mediaUrl';

/**
 * Collect product view URLs for lightbox / thumbs (featured first).
 *
 * Prefers ``photos`` (0–4 slots). Falls back to ``image_url`` / ``image``.
 * Duplicates are dropped after media URL resolution.
 *
 * @param {object|null|undefined} product Product list/detail payload.
 * @returns {string[]} Absolute or app-relative image URLs, length 0–4.
 */
export function productGalleryUrls(product) {
  if (!product || typeof product !== 'object') return [];
  const urls = [];
  const seen = new Set();

  const push = (raw) => {
    const resolved = resolveMediaUrl(raw);
    if (!resolved || seen.has(resolved)) return;
    seen.add(resolved);
    urls.push(resolved);
  };

  const photos = Array.isArray(product.photos) ? product.photos.slice(0, 4) : [];
  if (photos.length > 0) {
    const ordered = [...photos].sort((a, b) => {
      const feat = Number(Boolean(b?.is_featured)) - Number(Boolean(a?.is_featured));
      if (feat !== 0) return feat;
      return Number(a?.slot || 0) - Number(b?.slot || 0);
    });
    ordered.forEach((row) => push(row?.url));
  } else {
    // Legacy single image only when no ProductPhoto rows exist.
    push(product.image_url || product.image);
  }
  return urls.slice(0, 4);
}
