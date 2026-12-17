import React, { useEffect, useState } from 'react';
import { Check, X } from 'lucide-react';

import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Label } from '../ui/label';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';
import { formatLeaveDay, kindLabel, statusDisplay } from './leaveDisplay';

/**
 * Day detail panel: requester note, status, manager note, and optional decide.
 *
 * Used from My leave, Approvals, and Team coverage. Both notes stay visible
 * after a decision. Decline requires a note to staff.
 *
 * @param {object} props
 * @param {object|null} props.row - Leave row payload, or null when closed.
 * @param {boolean} [props.open] - Dialog open state.
 * @param {() => void} props.onClose - Close handler.
 * @param {(row: object, decision: string, note: string) => Promise<void>} [props.onDecide]
 *   Optional approve/decline callback when ``row.can_decide``.
 * @param {boolean} [props.deciding] - True while a decide call is in flight.
 * @returns {JSX.Element|null}
 */
export default function LeaveDayDetail({
  row,
  open = Boolean(row),
  onClose,
  onDecide,
  deciding = false,
}) {
  const [decisionNote, setDecisionNote] = useState('');

  useEffect(() => {
    setDecisionNote('');
  }, [row?.id]);

  if (!row) return null;

  const status = statusDisplay(row.status);
  const staffNote = (row.note || '').trim();
  const managerNote = (row.decision_note || '').trim();
  const canDecide = Boolean(row.can_decide && onDecide);
  const declineBlocked = !decisionNote.trim();

  const managerNoteBlock = () => {
    if (row.status === 'pending') {
      return (
        <p className="text-sm text-muted-foreground" data-testid="leave-manager-note">
          Waiting for decision.
        </p>
      );
    }
    if (!managerNote) {
      return (
        <p className="text-sm text-muted-foreground" data-testid="leave-manager-note">
          No manager note
        </p>
      );
    }
    return (
      <p
        className={
          row.status === 'rejected'
            ? 'rounded-md border border-destructive/30 bg-destructive/5 p-2 text-sm text-foreground'
            : 'text-sm text-foreground'
        }
        data-testid="leave-manager-note"
      >
        “{managerNote}”
      </p>
    );
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose?.()}>
      <DialogContent
        className="max-w-md"
        description="Leave day detail with staff and manager notes."
        data-testid="leave-day-detail"
      >
        <DialogHeader>
          <DialogTitle className="pr-8">
            {kindLabel(row.kind)} · {formatLeaveDay(row.day)}
          </DialogTitle>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Badge variant={status.tone === 'success' ? 'success' : status.tone === 'destructive' ? 'destructive' : 'secondary'}>
              {status.label}
            </Badge>
          </div>
        </DialogHeader>

        <div className="space-y-4 text-sm">
          <div className="grid grid-cols-[7rem_1fr] gap-y-1.5 gap-x-2">
            <span className="text-muted-foreground">Requested by</span>
            <span className="font-medium text-foreground">{row.requester_name || '—'}</span>
            <span className="text-muted-foreground">Decided by</span>
            <span className="text-foreground">
              {row.decided_by_name
                ? `${row.decided_by_name}${row.decided_at ? ` · ${formatLeaveDay(String(row.decided_at).slice(0, 10))}` : ''}`
                : row.status === 'pending'
                  ? '—'
                  : '—'}
            </span>
          </div>

          <div className="space-y-1.5 border-t pt-3">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Note from staff
            </p>
            <p className="text-sm text-foreground" data-testid="leave-staff-note">
              {staffNote ? `“${staffNote}”` : 'No note'}
            </p>
          </div>

          <div className="space-y-1.5 border-t pt-3">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Note from manager
            </p>
            {managerNoteBlock()}
          </div>

          {canDecide ? (
            <div className="space-y-2 border-t pt-3">
              <Label htmlFor="leave-decision-note">Note to staff</Label>
              <textarea
                id="leave-decision-note"
                aria-label="Note to staff"
                rows={3}
                maxLength={300}
                placeholder="Required when you decline"
                className="min-h-[4.5rem] w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                value={decisionNote}
                onChange={(event) => setDecisionNote(event.target.value)}
              />
              <p className="text-xs text-muted-foreground">{decisionNote.length}/300</p>
            </div>
          ) : null}
        </div>

        {canDecide ? (
          <DialogFooter className="gap-2 sm:gap-2">
            <Button
              type="button"
              disabled={deciding}
              onClick={() => onDecide(row, 'approved', decisionNote.trim())}
            >
              <Check className="mr-1 h-4 w-4" />
              Approve
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deciding || declineBlocked}
              title={declineBlocked ? 'Add a note to decline' : undefined}
              onClick={() => onDecide(row, 'rejected', decisionNote.trim())}
            >
              <X className="mr-1 h-4 w-4" />
              Decline
            </Button>
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
