import React, { useCallback, useEffect, useState } from 'react';
import { CalendarDays, Check, Settings2, X } from 'lucide-react';

import { leaveAPI } from '../../services/api';
import { toast } from '../../utils/toast';
import { isModuleFeatureEnabled } from '../../utils/moduleFeatures';
import {
  EmptyState,
  PageHeader,
  PageLoading,
  PageShell,
  StatusBadge,
} from '../page';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../ui/card';
import { Input } from '../ui/input';
import { Label } from '../ui/label';

const KINDS = [
  { id: 'leave', label: 'Day off' },
  { id: 'sick', label: 'Sick day' },
];

const SELECT_CLASS =
  'flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50';

function todayKey() {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

/**
 * Ask for one day off or one sick day, and decide the requests you are allowed to see.
 *
 * A manager decides for staff. A director decides for a manager. The shop texts
 * the result to the employee and the directors.
 *
 * @returns {JSX.Element}
 */
export default function LeavePage() {
  const enabled = isModuleFeatureEnabled('employees', 'leave_requests');
  const [rows, setRows] = useState([]);
  const [allowance, setAllowance] = useState(null);
  const [canConfigure, setCanConfigure] = useState(false);
  const [shopDays, setShopDays] = useState('1');
  const [people, setPeople] = useState([]);
  const [personId, setPersonId] = useState('');
  const [personDays, setPersonDays] = useState('');
  const [kind, setKind] = useState('leave');
  const [day, setDay] = useState(todayKey);
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [decidingId, setDecidingId] = useState(null);

  const load = useCallback(async () => {
    const response = await leaveAPI.list();
    const data = response.data || {};
    setRows(data.results || []);
    setAllowance(data.allowance || null);
    setCanConfigure(Boolean(data.can_configure));
    if (data.can_configure) {
      const config = await leaveAPI.allowance();
      setShopDays(String(config.data?.shop_days ?? 1));
      setPeople(config.data?.people || []);
    }
  }, []);

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return undefined;
    }
    let cancelled = false;
    load()
      .catch(() => {
        if (!cancelled) toast.error('Leave could not be loaded.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, load]);

  const submit = async (event) => {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    try {
      await leaveAPI.create({ kind, day, note: note.trim() });
      setNote('');
      toast.success('Request sent.');
      await load();
    } catch (error) {
      const data = error.response?.data || {};
      const message =
        data.day || data.kind || data.note || data.detail || 'The request was not saved.';
      toast.error(Array.isArray(message) ? message[0] : message);
    } finally {
      setSubmitting(false);
    }
  };

  const decide = async (row, decision) => {
    setDecidingId(row.id);
    try {
      await leaveAPI.decide(row.id, { decision });
      toast.success(
        decision === 'approved'
          ? 'Approved. The employee and directors are told.'
          : 'Rejected. The employee and directors are told.'
      );
      await load();
    } catch (error) {
      toast.error(error.response?.data?.detail || 'That decision was not saved.');
    } finally {
      setDecidingId(null);
    }
  };

  if (!enabled) {
    return (
      <PageShell narrow>
        <PageHeader title="Leave" subtitle="Staff day-off and sick-day requests." />
        <EmptyState
          icon={CalendarDays}
          title="Leave requests are switched off"
          description="Leave requests are switched off for this shop."
        />
      </PageShell>
    );
  }

  return (
    <PageShell narrow>
      <PageHeader
        title="Leave"
        subtitle="One day at a time. A manager decides for staff; a director decides when a manager asks to be off. Results are sent to the employee and directors."
      />

      {allowance ? (
        <Card className="border-primary/20 bg-primary/5">
          <CardContent className="flex flex-wrap items-center justify-between gap-2 py-3">
            <div className="flex items-center gap-2 text-sm">
              <CalendarDays className="h-4 w-4 shrink-0 text-primary" />
              <span data-testid="leave-allowance" className="font-medium text-foreground">
                {allowance.remaining} of {allowance.limit} day off left in {allowance.month}.
                {' '}
                <span className="font-normal text-muted-foreground">
                  Sick days are not counted.
                </span>
              </span>
            </div>
            <Badge variant={allowance.remaining > 0 ? 'success' : 'secondary'}>
              {allowance.remaining} left
            </Badge>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Request a day off</CardTitle>
          <CardDescription>Pick the day and type, then send for approval.</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="leave-kind">Type</Label>
                <select
                  id="leave-kind"
                  aria-label="Type"
                  className={SELECT_CLASS}
                  value={kind}
                  onChange={(event) => setKind(event.target.value)}
                >
                  {KINDS.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="leave-day">Day</Label>
                <Input
                  id="leave-day"
                  aria-label="Day"
                  type="date"
                  value={day}
                  onChange={(event) => setDay(event.target.value)}
                  required
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="leave-note">Note</Label>
              <textarea
                id="leave-note"
                aria-label="Note"
                rows={4}
                maxLength={300}
                placeholder="Optional reason or handover note..."
                className="min-h-[6rem] w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm leading-relaxed shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
              <p className="text-xs text-muted-foreground">{note.length}/300</p>
            </div>
            <div className="flex justify-end">
              <Button type="submit" disabled={submitting} className="w-full sm:w-auto">
                {submitting ? 'Sending…' : 'Send request'}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {canConfigure ? (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <Settings2 className="h-4 w-4 text-muted-foreground" />
              Monthly leave allowance
            </CardTitle>
            <CardDescription>
              Set the default monthly days off for everyone, or override one staff member.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              className="space-y-4"
              onSubmit={async (event) => {
                event.preventDefault();
                try {
                  await leaveAPI.saveAllowance({ monthly_leave_days: Number(shopDays) });
                  toast.success('The shop number was saved.');
                  await load();
                } catch (error) {
                  toast.error(
                    error.response?.data?.monthly_leave_days || 'That number was not saved.'
                  );
                }
              }}
            >
              <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_auto]">
                <div className="space-y-1.5">
                  <Label htmlFor="leave-shop-days">Days off each month for everyone</Label>
                  <Input
                    id="leave-shop-days"
                    aria-label="Days off each month for everyone"
                    type="number"
                    min="0"
                    max="31"
                    value={shopDays}
                    onChange={(event) => setShopDays(event.target.value)}
                  />
                </div>
                <Button type="submit" variant="outline" className="w-full sm:w-auto">
                  Save for everyone
                </Button>
              </div>

              <div className="grid grid-cols-1 items-end gap-3 border-t pt-4 sm:grid-cols-[1fr_8rem_auto]">
                <div className="space-y-1.5">
                  <Label htmlFor="leave-person">One person</Label>
                  <select
                    id="leave-person"
                    aria-label="One person"
                    className={SELECT_CLASS}
                    value={personId}
                    onChange={(event) => setPersonId(event.target.value)}
                  >
                    <option value="">Choose</option>
                    {people.map((person) => (
                      <option key={person.id} value={person.id}>
                        {person.name} ({person.effective})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="leave-person-days">Their days</Label>
                  <Input
                    id="leave-person-days"
                    aria-label="Their days"
                    type="number"
                    min="0"
                    max="31"
                    value={personDays}
                    onChange={(event) => setPersonDays(event.target.value)}
                  />
                </div>
                <Button
                  type="button"
                  variant="outline"
                  className="w-full sm:w-auto"
                  onClick={async () => {
                    if (!personId) return;
                    try {
                      await leaveAPI.saveAllowance({
                        user_id: Number(personId),
                        monthly_leave_days: personDays === '' ? null : Number(personDays),
                      });
                      toast.success('That person’s number was saved.');
                      await load();
                    } catch (error) {
                      toast.error('That person’s number was not saved.');
                    }
                  }}
                >
                  Save for this person
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Requests</CardTitle>
          <CardDescription>
            {rows.length} {rows.length === 1 ? 'request' : 'requests'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <PageLoading message="Loading leave…" />
          ) : rows.length === 0 ? (
            <EmptyState
              icon={CalendarDays}
              title="No leave requests yet"
              description="Requests you submit or can approve will appear here."
            />
          ) : (
            <ul className="space-y-2.5">
              {rows.map((row) => (
                <li
                  key={row.id}
                  data-testid="leave-row"
                  className="flex flex-col gap-3 rounded-lg border bg-card p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-foreground">
                        {row.requester_name}
                      </span>
                      <Badge variant="outline">
                        {row.kind === 'sick' ? 'Sick day' : 'Day off'}
                      </Badge>
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {row.day}
                      </span>
                      <StatusBadge status={row.status} />
                    </div>
                    {row.note ? (
                      <p className="text-sm text-muted-foreground">{row.note}</p>
                    ) : null}
                  </div>
                  {row.can_decide ? (
                    <div className="flex flex-col gap-2 sm:flex-row sm:shrink-0">
                      <Button
                        type="button"
                        size="sm"
                        className="w-full sm:w-auto"
                        disabled={decidingId === row.id}
                        onClick={() => decide(row, 'approved')}
                      >
                        <Check className="mr-1 h-4 w-4" />
                        Approve
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        className="w-full sm:w-auto"
                        disabled={decidingId === row.id}
                        onClick={() => decide(row, 'rejected')}
                      >
                        <X className="mr-1 h-4 w-4" />
                        Reject
                      </Button>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </PageShell>
  );
}
