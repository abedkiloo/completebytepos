import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Expand, Shrink, ZoomIn } from 'lucide-react';

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';
import { cn } from '../../lib/cn';
import { productGalleryUrls } from '../../utils/productGallery';

/**
 * Full-stage product image viewer with optional multi-photo navigation.
 *
 * Designed for catalogue / POS thumbs: dark stage, image-first, caption
 * with product context, Esc / backdrop / X to dismiss, click-to-zoom, and
 * prev/next when more than one view exists (0–4 product photos).
 *
 * @param {object} props
 * @param {boolean} props.open Whether the dialog is shown.
 * @param {Function} props.onOpenChange Receives next open boolean.
 * @param {string} [props.src] Single image URL (legacy). Used when ``sources`` is empty.
 * @param {string[]} [props.sources] Gallery URLs, 0–4. Featured should be first.
 * @param {number} [props.initialIndex=0] Starting slide, 0 through sources.length-1.
 * @param {string} [props.alt]
 * @param {string} [props.title]
 * @param {string} [props.subtitle]
 * @param {string} [props.meta]
 */
export default function ProductImageLightbox({
  open,
  onOpenChange,
  src,
  sources,
  initialIndex = 0,
  alt = '',
  title,
  subtitle,
  meta,
}) {
  const gallery = useMemo(() => {
    if (Array.isArray(sources) && sources.length > 0) {
      return sources.filter(Boolean).slice(0, 4);
    }
    return src ? [src] : [];
  }, [sources, src]);

  const [index, setIndex] = useState(0);
  const [zoomed, setZoomed] = useState(false);

  useEffect(() => {
    if (!open) {
      setZoomed(false);
      return;
    }
    const max = Math.max(gallery.length - 1, 0);
    const start = Number.isFinite(initialIndex)
      ? Math.min(Math.max(Math.floor(initialIndex), 0), max)
      : 0;
    setIndex(start);
    setZoomed(false);
  }, [open, initialIndex, gallery.length]);

  const current = gallery[index] || null;
  const multi = gallery.length > 1;

  const go = useCallback(
    (delta) => {
      if (gallery.length < 2) return;
      setZoomed(false);
      setIndex((i) => (i + delta + gallery.length) % gallery.length);
    },
    [gallery.length],
  );

  useEffect(() => {
    if (!open || !multi) return undefined;
    const onKey = (event) => {
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        go(-1);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        go(1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, multi, go]);

  const toggleZoom = useCallback(() => {
    setZoomed((z) => !z);
  }, []);

  if (!current) return null;

  const caption = title || alt;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        description={
          caption
            ? `Enlarged product image for ${caption}. Use arrow keys to change view. Press Escape to close.`
            : 'Enlarged product image. Use arrow keys to change view. Press Escape to close.'
        }
        className={cn(
          'max-w-[min(56rem,calc(100vw-1.5rem))] gap-0 overflow-hidden border-0',
          'bg-zinc-950 p-0 text-zinc-50 shadow-2xl sm:rounded-xl',
          '[&>button]:text-zinc-200 [&>button]:hover:text-white',
          '[&>button]:ring-offset-zinc-950'
        )}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{caption || 'Product image'}</DialogTitle>
        </DialogHeader>

        <div className="relative flex max-h-[min(78dvh,40rem)] min-h-[12rem] items-center justify-center overflow-auto bg-zinc-950">
          <button
            type="button"
            onClick={toggleZoom}
            className={cn(
              'block w-full cursor-zoom-in focus:outline-none focus-visible:ring-2 focus-visible:ring-white/40',
              zoomed && 'cursor-zoom-out'
            )}
            aria-label={zoomed ? 'Zoom out' : 'Zoom in'}
          >
            <img
              key={current}
              src={current}
              alt={alt || caption || 'Product'}
              className={cn(
                'mx-auto max-h-[min(78dvh,40rem)] w-auto object-contain transition-transform duration-200',
                zoomed ? 'max-w-none scale-150 origin-center' : 'max-w-full'
              )}
              draggable={false}
            />
          </button>

          {multi ? (
            <>
              <button
                type="button"
                onClick={() => go(-1)}
                className="absolute left-2 top-1/2 z-10 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-sm hover:bg-black/75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
                aria-label="Previous image"
              >
                <ChevronLeft className="h-5 w-5" aria-hidden />
              </button>
              <button
                type="button"
                onClick={() => go(1)}
                className="absolute right-2 top-1/2 z-10 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-sm hover:bg-black/75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
                aria-label="Next image"
              >
                <ChevronRight className="h-5 w-5" aria-hidden />
              </button>
              <div className="pointer-events-none absolute left-3 top-3 rounded-md bg-black/50 px-2 py-1 text-[11px] tabular-nums text-zinc-200 backdrop-blur-sm">
                {index + 1} / {gallery.length}
              </div>
            </>
          ) : null}

          <div className="pointer-events-none absolute bottom-3 right-3 flex items-center gap-1.5 rounded-md bg-black/50 px-2 py-1 text-[11px] text-zinc-200 backdrop-blur-sm">
            {zoomed ? (
              <Shrink className="h-3 w-3" aria-hidden />
            ) : (
              <ZoomIn className="h-3 w-3" aria-hidden />
            )}
            <span>{zoomed ? 'Click to zoom out' : 'Click to zoom'}</span>
          </div>
        </div>

        {multi ? (
          <div
            className="flex gap-2 overflow-x-auto border-t border-white/10 bg-zinc-900/90 px-3 py-2"
            role="tablist"
            aria-label="Product views"
          >
            {gallery.map((url, i) => (
              <button
                key={`${url}-${i}`}
                type="button"
                role="tab"
                aria-selected={i === index}
                aria-label={`View ${i + 1} of ${gallery.length}`}
                onClick={() => {
                  setZoomed(false);
                  setIndex(i);
                }}
                className={cn(
                  'h-14 w-14 shrink-0 overflow-hidden rounded-md border-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50',
                  i === index ? 'border-white' : 'border-transparent opacity-70 hover:opacity-100'
                )}
              >
                <img
                  src={url}
                  alt=""
                  className="h-full w-full object-cover"
                  draggable={false}
                />
              </button>
            ))}
          </div>
        ) : null}

        {(caption || subtitle || meta) && (
          <div className="border-t border-white/10 bg-zinc-900/95 px-4 py-3 sm:px-5">
            {caption ? (
              <p className="truncate text-sm font-medium leading-snug text-zinc-50">
                {caption}
              </p>
            ) : null}
            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-zinc-400">
              {subtitle ? (
                <span className="font-mono text-[11px] text-zinc-300">{subtitle}</span>
              ) : null}
              {meta ? <span>{meta}</span> : null}
              {multi ? (
                <span className="tabular-nums">
                  {gallery.length} views
                </span>
              ) : null}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Clickable thumbnail that opens {@link ProductImageLightbox}.
 * Use anywhere a product image is shown (list, detail, POS).
 *
 * @param {object} props
 * @param {string} [props.src] Featured / single image.
 * @param {string[]} [props.sources] Full gallery (0–4). When set, lightbox can navigate.
 * @param {number} [props.initialIndex=0]
 * @param {object} [props.product] Optional product — builds ``sources`` via ``productGalleryUrls``.
 */
export function ProductImageThumb({
  src,
  sources,
  product,
  initialIndex = 0,
  alt = '',
  title,
  subtitle,
  meta,
  className,
  imgClassName,
  size = 'sm',
  rounded = 'rounded-md',
}) {
  const [open, setOpen] = useState(false);
  const gallery = useMemo(() => {
    if (Array.isArray(sources) && sources.length > 0) return sources.filter(Boolean).slice(0, 4);
    if (product) return productGalleryUrls(product);
    return src ? [src] : [];
  }, [sources, product, src]);
  const thumb = gallery[0] || src || null;

  if (!thumb) return null;

  const sizeClass =
    size === 'lg'
      ? 'h-20 w-20'
      : size === 'md'
      ? 'h-14 w-14'
      : 'h-10 w-10';

  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          e.preventDefault();
          setOpen(true);
        }}
        className={cn(
          'group relative shrink-0 overflow-hidden border bg-muted',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
          'transition-shadow hover:ring-2 hover:ring-primary/40',
          rounded,
          sizeClass,
          className
        )}
        aria-label={`View larger image${title || alt ? ` of ${title || alt}` : ''}`}
      >
        <img
          src={thumb}
          alt={alt || title || 'Product'}
          className={cn('h-full w-full object-cover', imgClassName)}
          loading="lazy"
          draggable={false}
        />
        <span
          className={cn(
            'pointer-events-none absolute inset-0 flex items-center justify-center',
            'bg-black/0 transition-colors group-hover:bg-black/35 group-focus-visible:bg-black/35'
          )}
          aria-hidden
        >
          <Expand
            className={cn(
              'h-3.5 w-3.5 text-white opacity-0 drop-shadow',
              'transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100',
              size === 'lg' && 'h-5 w-5'
            )}
          />
        </span>
        {gallery.length > 1 ? (
          <span className="pointer-events-none absolute bottom-0.5 right-0.5 rounded bg-black/60 px-1 text-[9px] font-medium tabular-nums text-white">
            {gallery.length}
          </span>
        ) : null}
      </button>

      <ProductImageLightbox
        open={open}
        onOpenChange={setOpen}
        sources={gallery}
        initialIndex={initialIndex}
        alt={alt}
        title={title}
        subtitle={subtitle}
        meta={meta}
      />
    </>
  );
}
