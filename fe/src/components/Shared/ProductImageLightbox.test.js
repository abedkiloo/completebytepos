import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import ProductImageLightbox, { ProductImageThumb } from './ProductImageLightbox';

describe('ProductImageLightbox gallery', () => {
  test('unit: single source has no prev/next', () => {
    render(
      <ProductImageLightbox
        open
        onOpenChange={() => {}}
        src="/media/one.jpg"
        title="Sofa"
      />
    );
    expect(screen.getByAltText('Sofa')).toHaveAttribute('src', '/media/one.jpg');
    expect(screen.queryByLabelText('Previous image')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Next image')).not.toBeInTheDocument();
  });

  test('corrected: can navigate between product views', async () => {
    render(
      <ProductImageLightbox
        open
        onOpenChange={() => {}}
        sources={['/media/a.jpg', '/media/b.jpg', '/media/c.jpg']}
        title="Cooker"
        subtitle="CK-1"
      />
    );
    expect(screen.getByText('1 / 3')).toBeInTheDocument();
    expect(screen.getByAltText('Cooker')).toHaveAttribute('src', '/media/a.jpg');
    await userEvent.click(screen.getByLabelText('Next image'));
    expect(screen.getByText('2 / 3')).toBeInTheDocument();
    expect(screen.getByAltText('Cooker')).toHaveAttribute('src', '/media/b.jpg');
    await userEvent.click(screen.getByLabelText('Previous image'));
    expect(screen.getByText('1 / 3')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'View 3 of 3' }));
    expect(screen.getByText('3 / 3')).toBeInTheDocument();
    expect(screen.getByAltText('Cooker')).toHaveAttribute('src', '/media/c.jpg');
  });

  test('module: thumb opens gallery from product photos', async () => {
    render(
      <ProductImageThumb
        product={{
          name: 'Pins',
          sku: 'P1',
          photos: [
            { slot: 1, url: '/media/p1.jpg', is_featured: true },
            { slot: 2, url: '/media/p2.jpg', is_featured: false },
          ],
        }}
        title="Pins"
        alt="Pins"
      />
    );
    expect(screen.getByText('2')).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText(/View larger image/i));
    expect(await screen.findByText('1 / 2')).toBeInTheDocument();
    expect(screen.getByLabelText('Next image')).toBeInTheDocument();
  });
});
