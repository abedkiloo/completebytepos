import React, { useState } from 'react';
import { Crosshair, Loader2, MapPin } from 'lucide-react';

import { Button } from '../ui/button';
import {
  formatCustomerLocationPingCoords,
  hasCustomerLocationPing,
  snapBrowserLocation,
} from '../../utils/customerLocationSnap';

/**
 * Snap / update / clear GPS ping on customer create and edit forms.
 *
 * @param {object} props
 * @param {object} props.formData Customer form values including latitude/longitude.
 * @param {(key: string, value: unknown) => void} props.onChange Field updater.
 * @param {boolean} [props.disabled=false] Disable while the form is saving.
 */
export default function CustomerLocationPingFields({
  formData,
  onChange,
  disabled = false,
}) {
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState('');
  const hasPing = hasCustomerLocationPing(formData);
  const coords = formatCustomerLocationPingCoords(formData);
  const accuracy =
    formData?.location_accuracy != null && Number.isFinite(Number(formData.location_accuracy))
      ? `±${Math.round(Number(formData.location_accuracy))} m`
      : null;

  const applyPing = (ping) => {
    onChange({
      latitude: ping.latitude,
      longitude: ping.longitude,
      location_accuracy: ping.location_accuracy,
    });
  };

  const clearPing = () => {
    setError('');
    onChange({
      latitude: null,
      longitude: null,
      location_accuracy: null,
    });
  };

  const handleSnap = async () => {
    if (disabled || locating) return;
    setLocating(true);
    setError('');
    try {
      const ping = await snapBrowserLocation();
      applyPing(ping);
    } catch (err) {
      setError(err?.message || 'Could not snap location.');
    } finally {
      setLocating(false);
    }
  };

  return (
    <div
      className="space-y-2 rounded-md border border-border bg-muted/20 p-3"
      data-testid="customer-location-ping"
    >
      <div className="flex items-start gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <MapPin className="h-5 w-5" aria-hidden />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-foreground">
            {hasPing ? 'Location captured' : 'Location optional'}
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {hasPing
              ? [coords, accuracy].filter(Boolean).join(' · ')
              : 'Snap GPS so deliveries know where to stop — you can update it anytime when editing.'}
          </p>
        </div>
      </div>

      {error ? (
        <p className="text-xs text-destructive" data-testid="customer-location-ping-error">
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleSnap}
          disabled={disabled || locating}
          data-testid="customer-form-snap-location"
        >
          {locating ? (
            <>
              <Loader2 className="mr-1 h-4 w-4 animate-spin" />
              Snapping…
            </>
          ) : (
            <>
              <Crosshair className="mr-1 h-4 w-4" />
              {hasPing ? 'Snap again' : 'Snap location'}
            </>
          )}
        </Button>
        {hasPing ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={clearPing}
            disabled={disabled || locating}
            data-testid="customer-form-clear-location"
          >
            Clear pin
          </Button>
        ) : null}
      </div>
    </div>
  );
}
