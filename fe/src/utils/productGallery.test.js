import { productGalleryUrls } from './productGallery';

describe('productGalleryUrls', () => {
  test('unit: empty product yields no urls', () => {
    expect(productGalleryUrls(null)).toEqual([]);
    expect(productGalleryUrls({})).toEqual([]);
  });

  test('corrected: photos are featured-first and capped at 4', () => {
    const urls = productGalleryUrls({
      image_url: '/media/legacy.jpg',
      photos: [
        { slot: 2, url: '/media/b.jpg', is_featured: false },
        { slot: 1, url: '/media/a.jpg', is_featured: true },
        { slot: 3, url: '/media/c.jpg', is_featured: false },
        { slot: 4, url: '/media/d.jpg', is_featured: false },
        { slot: 5, url: '/media/extra.jpg', is_featured: false },
      ],
    });
    expect(urls[0]).toContain('/media/a.jpg');
    expect(urls).toHaveLength(4);
    expect(urls.join('')).not.toContain('extra.jpg');
  });

  test('corrected: falls back to image_url when photos missing', () => {
    expect(productGalleryUrls({ image_url: '/media/only.jpg' })).toEqual([
      '/media/only.jpg',
    ]);
  });

  test('stress: many duplicate urls collapse to one', () => {
    const same = '/media/same.jpg';
    const urls = productGalleryUrls({
      photos: Array.from({ length: 40 }, (_, i) => ({
        slot: (i % 4) + 1,
        url: same,
        is_featured: i === 0,
      })),
      image_url: same,
    });
    expect(urls).toEqual([same]);
  });

  test('security: ignores blank or non-string photo urls', () => {
    expect(
      productGalleryUrls({
        photos: [
          { slot: 1, url: '', is_featured: true },
          { slot: 2, url: null, is_featured: false },
          { slot: 3, url: '/media/ok.jpg', is_featured: false },
        ],
      })
    ).toEqual(['/media/ok.jpg']);
  });
});
