import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CalendarDays, ChevronLeft, ChevronRight, Plus, Settings2 } from 'lucide-react';

import { leaveAPI } from '../../services/api';
import { toast } from '../../utils/toast';
import { isModuleFeatureEnabled } from '../../utils/moduleFeatures';
import { getStoredAuth, hasPermission } from '../../utils/roleAccess';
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
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';
import LeaveDayDetail from './LeaveDayDetail';
import {
  LEAVE_KINDS,
  LEAVE_NOTE_MAX,
  addDays,
  formatLeaveDay,
  kindLabel,
  mondayOf,
  signedInName,
  statusDisplay,
  todayKey,
} from './leaveDisplay';

/**
 * Leave hub: My leave, Request leave, Approvals, and Team coverage.
 *
 * Managers toggle Requests | Team coverage. Allowance configuration lives on
 * ``/employees/leave/settings``. Day detail always shows staff and manager notes.
 * After a decision, a manager may edit the manager note.
 *
 * @returns {JSX.Element}
 */
export default function LeavePage() {
  const enabled = isModuleFeatureEnabled('employees', 'leave_requests');
  const { permissions, user } = getStoredAuth();
  const canApprove = hasPermission(permissions, 'employees', 'leave_approve');
  const myUserId = user?.id;

  const [searchParams, setSearchParams] = useSearchParams();
  const viewParam = searchParams.get('view');
  const dayParam = searchParams.get('day');
  const view = canApprove && (viewParam === 'coverage' || viewParam === 'requests')
    ? viewParam
    : canApprove && viewParam === 'mine'
      ? 'mine'
      : canApprove
        ? 'requests'
        : 'mine';

  const [rows, setRows] = useState([]);
  const [allowance, setAllowance] = useState(null);
  const [canConfigure, setCanConfigure] = useState(false);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(null);
  const [decidingId, setDecidingId] = useState(null);
  const [requestOpen, setRequestOpen] = useState(false);
  const [coverage, setCoverage] = useState(null);
  const [weekStart, setWeekStart] = useState(() => mondayOf());
  const [statusFilter, setStatusFilter] = useState('');
  const [personFilter, setPersonFilter] = useState('');

  const load = useCallback(async () => {
    const params = {};
    if (statusFilter) params.status = statusFilter;
    if (personFilter) params.user_id = personFilter;
    const response = await leaveAPI.list(params);
    const data = response.data || {};
    setRows(data.results || []);
    setAllowance(data.allowance || null);
    setCanConfigure(Boolean(data.can_configure));
  }, [statusFilter, personFilter]);

  const loadCoverage = useCallback(async () => {
    if (!canApprove) return;
    const response = await leaveAPI.coverage({ week_start: weekStart });
    setCoverage(response.data || null);
  }, [canApprove, weekStart]);

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return undefined;
    }
    let cancelled = false;
    setLoading(true);
    Promise.all([
      load(),
      view === 'coverage' ? loadCoverage() : Promise.resolve(),
    ])
      .catch(() => {
        if (!cancelled) toast.error('Leave could not be loaded.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, load, loadCoverage, view]);

  useEffect(() => {
    if (!dayParam || !rows.length) return;
    const hit = rows.find((row) => String(row.id) === String(dayParam));
    if (hit) setSelected(hit);
  }, [dayParam, rows]);

  const setView = (next) => {
    const nextParams = new URLSearchParams(searchParams);
    if (next === 'mine' && !canApprove) {
      nextParams.delete('view');
    } else {
      nextParams.set('view', next);
    }
    setSearchParams(nextParams);
  };

  const openDetail = (row) => {
    setSelected(row);
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set('day', String(row.id));
    setSearchParams(nextParams);
  };

  const closeDetail = () => {
    setSelected(null);
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('day');
    setSearchParams(nextParams);
  };

  /**
   * Save a manager note on a decided day. Status stays the same.
   *
   * @param {object} row - Leave row. ``status`` is ``approved`` or ``rejected``.
   * @param {string} note - Replacement note, 0–1000 characters. Required when
   *   ``row.status`` is ``rejected``.
   * @returns {Promise<void>}
   */
  const saveNote = async (row, note) => {
    if (row.status === 'rejected' && !(note || '').trim()) {
      toast.error('Add a note to staff when you decline.');
      return;
    }
    setDecidingId(row.id);
    try {
      await leaveAPI.updateNote(row.id, { note: note || '' });
      toast.success('Manager note saved.');
      closeDetail();
      await load();
      if (view === 'coverage') await loadCoverage();
    } catch (error) {
      const data = error.response?.data || {};
      toast.error(
        data.note?.[0] || data.note || data.detail || 'That note was not saved.'
      );
    } finally {
      setDecidingId(null);
    }
  };

  const decide = async (row, decision, note) => {
    if (decision === 'rejected' && !(note || '').trim()) {
      toast.error('Add a note to staff when you decline.');
      return;
    }
    setDecidingId(row.id);
    try {
      await leaveAPI.decide(row.id, { decision, note: note || '' });
      toast.success(
        decision === 'approved'
          ? 'Approved. The employee and directors are told.'
          : 'Declined. The employee and directors are told.'
      );
      closeDetail();
      await load();
      if (view === 'coverage') await loadCoverage();
    } catch (error) {
      const data = error.response?.data || {};
      toast.error(
        data.note?.[0] || data.note || data.detail || 'That decision was not saved.'
      );
    } finally {
      setDecidingId(null);
    }
  };

  const myRows = useMemo(
    () => rows.filter((row) => myUserId == null || row.user_id == null || row.user_id === myUserId),
    [rows, myUserId]
  );

  const pendingForMe = useMemo(
    () => rows.filter((row) => row.can_decide),
    [rows]
  );

  const personOptions = useMemo(() => {
    const map = new Map();
    rows.forEach((row) => {
      if (row.user_id != null && row.requester_name) {
        map.set(row.user_id, row.requester_name);
      }
    });
    return [...map.entries()].map(([id, name]) => ({ id, name }));
  }, [rows]);

  const offTodayCount = useMemo(() => {
    const today = todayKey();
    return rows.filter(
      (row) =>
        row.day === today &&
        (row.status === 'approved' || row.status === 'pending') &&
        (myUserId == null || row.user_id !== myUserId)
    ).length;
  }, [rows, myUserId]);

  if (!enabled) {
    return (
      <PageShell>
        <PageHeader title="My leave" description="Staff day-off and sick-day requests." />
        <EmptyState
          icon={CalendarDays}
          title="Leave requests are switched off"
          description="Leave requests are switched off for this shop."
        />
      </PageShell>
    );
  }

  const name = signedInName();

  return (
    <PageShell>
      <PageHeader
        title={view === 'coverage' ? 'Team coverage' : view === 'requests' ? 'Leave approvals' : 'My leave'}
        description={
          view === 'coverage'
            ? 'Who is working, asked, or on leave this week.'
            : view === 'requests'
              ? 'Decide requests and see notes for each day.'
              : name
                ? `Signed in as ${name}`
                : 'Your balance and leave history.'
        }
      >
        <div className="flex flex-wrap items-center gap-2">
          {canApprove ? (
            <div className="inline-flex rounded-md border bg-background p-0.5" role="tablist" aria-label="Leave view">
              <Button
                type="button"
                size="sm"
                variant={view === 'requests' ? 'default' : 'ghost'}
                onClick={() => setView('requests')}
              >
                Requests
              </Button>
              <Button
                type="button"
                size="sm"
                variant={view === 'coverage' ? 'default' : 'ghost'}
                onClick={() => setView('coverage')}
              >
                Team coverage
              </Button>
              <Button
                type="button"
                size="sm"
                variant={view === 'mine' ? 'default' : 'ghost'}
                onClick={() => setView('mine')}
              >
                My leave
              </Button>
            </div>
          ) : null}
          {canConfigure ? (
            <Button asChild variant="outline" size="sm">
              <Link to="/employees/leave/settings">
                <Settings2 className="mr-1 h-4 w-4" />
                Leave settings
              </Link>
            </Button>
          ) : null}
          {view === 'mine' || !canApprove ? (
            <Button type="button" size="sm" onClick={() => setRequestOpen(true)}>
              <Plus className="mr-1 h-4 w-4" />
              Request leave
            </Button>
          ) : null}
        </div>
      </PageHeader>

      {loading ? (
        <PageLoading message="Loading leave…" />
      ) : view === 'coverage' ? (
        <CoverageGrid
          coverage={coverage}
          weekStart={weekStart}
          onWeekChange={setWeekStart}
          onOpenCell={(leaveId) => {
            const hit = rows.find((row) => row.id === leaveId);
            if (hit) openDetail(hit);
            else {
              leaveAPI.list().then((response) => {
                const found = (response.data?.results || []).find((row) => row.id === leaveId);
                if (found) openDetail(found);
              }).catch(() => toast.error('Could not open that leave day.'));
            }
          }}
        />
      ) : view === 'requests' ? (
        <ApprovalsView
          rows={rows}
          pendingCount={pendingForMe.length}
          pendingInShopCount={rows.filter((row) => row.status === 'pending').length}
          offTodayCount={offTodayCount}
          selected={selected}
          statusFilter={statusFilter}
          personFilter={personFilter}
          personOptions={personOptions}
          onStatusFilter={setStatusFilter}
          onPersonFilter={setPersonFilter}
          onSelect={openDetail}
          onDecide={decide}
          onSaveNote={saveNote}
          decidingId={decidingId}
        />
      ) : (
        <MyLeaveView
          allowance={allowance}
          rows={myRows}
          onOpen={openDetail}
          onRequest={() => setRequestOpen(true)}
        />
      )}

      <RequestLeaveDialog
        open={requestOpen}
        onClose={() => setRequestOpen(false)}
        allowance={allowance}
        onSubmitted={async () => {
          setRequestOpen(false);
          await load();
          setView('mine');
        }}
      />

      <LeaveDayDetail
        row={selected}
        open={Boolean(selected)}
        onClose={closeDetail}
        onDecide={canApprove ? decide : undefined}
        onSaveNote={canApprove ? saveNote : undefined}
        deciding={selected ? decidingId === selected.id : false}
      />
    </PageShell>
  );
}

/**
 * Staff home: KPI cards + My requests table.
 *
 * @param {object} props
 * @returns {JSX.Element}
 */
function MyLeaveView({ allowance, rows, onOpen, onRequest }) {
  const pending = rows.filter((row) => row.status === 'pending' && row.kind === 'leave').length;
  const taken = rows.filter((row) => row.status === 'approved' && row.kind === 'leave').length;
  const sickPending = rows.filter((row) => row.status === 'pending' && row.kind === 'sick').length;
  const sickTaken = rows.filter((row) => row.status === 'approved' && row.kind === 'sick').length;

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Card className="border-primary/20 bg-primary/5" data-testid="leave-kpi-annual">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Annual leave</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            <p className="text-2xl font-semibold tabular-nums" data-testid="leave-allowance">
              {allowance ? `${allowance.remaining} of ${allowance.limit}` : '—'}
            </p>
            <p className="text-muted-foreground">
              {allowance
                ? `${taken} taken · ${pending} waiting · ${allowance.month}`
                : 'Balance loading…'}
            </p>
          </CardContent>
        </Card>
        <Card data-testid="leave-kpi-sick">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Sick leave</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            <p className="text-2xl font-semibold tabular-nums">{sickTaken}</p>
            <p className="text-muted-foreground">
              {sickPending} waiting · not counted against day-off limit
            </p>
          </CardContent>
        </Card>
        <Card data-testid="leave-kpi-holiday">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Next public holiday</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            <p className="text-2xl font-semibold">—</p>
            <p className="text-muted-foreground">Holidays not seeded yet</p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">My requests</CardTitle>
          <CardDescription>Click a row to see notes and status.</CardDescription>
        </CardHeader>
        <CardContent>
          {rows.length === 0 ? (
            <EmptyState
              icon={CalendarDays}
              title="No leave yet"
              description="Request a day off or sick day when you need it."
              actionLabel="Request leave"
              onAction={onRequest}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[28rem] text-left text-sm">
                <thead>
                  <tr className="border-b text-muted-foreground">
                    <th className="py-2 pr-3 font-medium">Type</th>
                    <th className="py-2 pr-3 font-medium">Dates</th>
                    <th className="py-2 pr-3 font-medium">Days</th>
                    <th className="py-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const status = statusDisplay(row.status);
                    return (
                      <tr
                        key={row.id}
                        data-testid="leave-row"
                        className="cursor-pointer border-b last:border-0 hover:bg-muted/40"
                        onClick={() => onOpen(row)}
                      >
                        <td className="py-2.5 pr-3 font-medium">{kindLabel(row.kind)}</td>
                        <td className="py-2.5 pr-3 tabular-nums text-muted-foreground">
                          {formatLeaveDay(row.day)}
                        </td>
                        <td className="py-2.5 pr-3 tabular-nums">1</td>
                        <td className="py-2.5">
                          <Badge
                            variant={
                              status.tone === 'success'
                                ? 'success'
                                : status.tone === 'destructive'
                                  ? 'destructive'
                                  : 'warning'
                            }
                          >
                            {status.label}
                          </Badge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/**
 * Manager approvals: list + detail pane.
 *
 * @param {object} props
 * @returns {JSX.Element}
 */
function ApprovalsView({
  rows,
  pendingCount,
  pendingInShopCount,
  offTodayCount,
  selected,
  statusFilter,
  personFilter,
  personOptions,
  onStatusFilter,
  onPersonFilter,
  onSelect,
  onDecide,
  onSaveNote,
  decidingId,
}) {
  const list = rows;
  const active = selected || list.find((row) => row.can_decide) || list[0] || null;

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Card>
          <CardContent className="py-4">
            <p className="text-sm text-muted-foreground">Waiting for you</p>
            <p className="text-2xl font-semibold tabular-nums">{pendingCount}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="py-4">
            <p className="text-sm text-muted-foreground">Pending in shop</p>
            <p
              className="text-2xl font-semibold tabular-nums"
              data-testid="leave-pending-in-shop"
            >
              {pendingInShopCount}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="py-4">
            <p className="text-sm text-muted-foreground">Off today</p>
            <p className="text-2xl font-semibold tabular-nums">{offTodayCount}</p>
          </CardContent>
        </Card>
      </div>

      <div className="flex flex-wrap gap-2">
        <select
          aria-label="Filter by status"
          className="h-9 rounded-md border border-input bg-background px-3 text-sm"
          value={statusFilter}
          onChange={(event) => onStatusFilter(event.target.value)}
        >
          <option value="">All statuses</option>
          <option value="pending">Waiting</option>
          <option value="approved">Approved</option>
          <option value="rejected">Declined</option>
        </select>
        <select
          aria-label="Filter by person"
          className="h-9 rounded-md border border-input bg-background px-3 text-sm"
          value={personFilter}
          onChange={(event) => onPersonFilter(event.target.value)}
        >
          <option value="">All people</option>
          {personOptions.map((person) => (
            <option key={person.id} value={person.id}>
              {person.name}
            </option>
          ))}
        </select>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Requests</CardTitle>
            <CardDescription>{list.length} in view</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {list.length === 0 ? (
              <EmptyState
                icon={CalendarDays}
                title="No requests"
                description="Pending and past leave for your team will show here."
              />
            ) : (
              list.map((row) => {
                const status = statusDisplay(row.status);
                const isActive = active && active.id === row.id;
                return (
                  <button
                    key={row.id}
                    type="button"
                    data-testid="leave-row"
                    className={`w-full rounded-lg border p-3 text-left transition-colors ${
                      isActive ? 'border-primary bg-primary/5' : 'hover:bg-muted/40'
                    }`}
                    onClick={() => onSelect(row)}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium">{row.requester_name}</span>
                      <Badge
                        variant={
                          status.tone === 'success'
                            ? 'success'
                            : status.tone === 'destructive'
                              ? 'destructive'
                              : 'warning'
                        }
                      >
                        {status.label}
                      </Badge>
                    </div>
                    <p className="mt-1 text-sm text-muted-foreground">
                      {kindLabel(row.kind)} · {formatLeaveDay(row.day)} · 1 day
                    </p>
                    {!row.note ? (
                      <p className="mt-1 text-xs text-amber-700">Missing note</p>
                    ) : null}
                  </button>
                );
              })
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Detail</CardTitle>
            <CardDescription>Notes stay visible after you decide.</CardDescription>
          </CardHeader>
          <CardContent>
            {!active ? (
              <p className="text-sm text-muted-foreground">Select a request.</p>
            ) : (
              <ApprovalsDetail
                row={active}
                onDecide={onDecide}
                onSaveNote={onSaveNote}
                deciding={decidingId === active.id}
              />
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

/**
 * Inline detail for the approvals right pane (same note rules as the dialog).
 *
 * After a decision, ``row.can_edit_note`` shows an editable manager note
 * (0–1000 characters) and Save note. A declined day still needs a non-blank note.
 *
 * @param {object} props
 * @param {object} props.row - Leave row payload.
 * @param {(row: object, decision: string, note: string) => Promise<void>} [props.onDecide]
 * @param {(row: object, note: string) => Promise<void>} [props.onSaveNote]
 * @param {boolean} props.deciding - True while decide or note save is in flight.
 * @returns {JSX.Element}
 */
function ApprovalsDetail({ row, onDecide, onSaveNote, deciding }) {
  const [note, setNote] = useState('');
  const [editNote, setEditNote] = useState('');
  useEffect(() => {
    setNote('');
    setEditNote((row.decision_note || '').trim());
  }, [row.id, row.decision_note]);

  const status = statusDisplay(row.status);
  const staffNote = (row.note || '').trim();
  const managerNote = (row.decision_note || '').trim();
  const canEditNote = Boolean(row.can_edit_note && onSaveNote);
  const editDeclineBlocked = row.status === 'rejected' && !editNote.trim();

  return (
    <div className="space-y-4" data-testid="leave-approvals-detail">
      <div>
        <p className="text-lg font-semibold">{row.requester_name}</p>
        <p className="text-sm text-muted-foreground">
          {kindLabel(row.kind)} · {formatLeaveDay(row.day)}
        </p>
        <div className="mt-2">
          <StatusBadge status={row.status} />
          <span className="sr-only">{status.label}</span>
        </div>
      </div>

      <div className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Requester note
        </p>
        <p className="text-sm" data-testid="leave-staff-note">
          {staffNote ? `“${staffNote}”` : 'No note'}
        </p>
      </div>

      <div className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Note from manager
        </p>
        {row.status === 'pending' ? (
          <p className="text-sm text-muted-foreground" data-testid="leave-manager-note">
            Waiting for decision.
          </p>
        ) : canEditNote ? (
          <div className="space-y-2">
            <textarea
              id="approvals-edit-manager-note"
              aria-label="Note from manager"
              rows={5}
              maxLength={LEAVE_NOTE_MAX}
              className="min-h-[4.5rem] w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm"
              value={editNote}
              onChange={(event) => setEditNote(event.target.value)}
              placeholder={row.status === 'rejected' ? 'Required when you decline' : 'Optional note to staff'}
              data-testid="leave-manager-note"
            />
            <Button
              type="button"
              disabled={deciding || editDeclineBlocked}
              onClick={() => onSaveNote(row, editNote.trim())}
            >
              Save note
            </Button>
          </div>
        ) : managerNote ? (
          <p
            className={
              row.status === 'rejected'
                ? 'rounded-md border border-destructive/30 bg-destructive/5 p-2 text-sm'
                : 'text-sm'
            }
            data-testid="leave-manager-note"
          >
            “{managerNote}”
          </p>
        ) : (
          <p className="text-sm text-muted-foreground" data-testid="leave-manager-note">
            No manager note
          </p>
        )}
      </div>

      {row.can_decide ? (
        <div className="space-y-3 border-t pt-3">
          <div className="space-y-1.5">
            <Label htmlFor="approvals-decision-note">Note to staff</Label>
            <textarea
              id="approvals-decision-note"
              aria-label="Note to staff"
              rows={5}
              maxLength={LEAVE_NOTE_MAX}
              className="min-h-[4.5rem] w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Required when you decline"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={deciding}
              onClick={() => onDecide(row, 'approved', note.trim())}
            >
              Approve
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deciding || !note.trim()}
              onClick={() => onDecide(row, 'rejected', note.trim())}
            >
              Decline
            </Button>
          </div>
        </div>
      ) : row.status === 'pending' ? (
        <p
          className="border-t pt-3 text-sm text-muted-foreground"
          data-testid="leave-awaiting-manager"
        >
          Status is visible. A manager or director still needs to decide this day.
        </p>
      ) : null}
    </div>
  );
}

/**
 * Team coverage week grid.
 *
 * @param {object} props
 * @returns {JSX.Element}
 */
function CoverageGrid({ coverage, weekStart, onWeekChange, onOpenCell }) {
  const days = coverage?.days || [];
  const staff = coverage?.staff || [];
  const dayLabels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  const cellClass = (status) => {
    if (status === 'leave') return 'bg-emerald-100 text-emerald-900 border-emerald-200';
    if (status === 'asked') return 'border-dashed border-amber-400 bg-amber-50 text-amber-900';
    if (status === 'rest') return 'bg-muted/50 text-muted-foreground';
    return 'bg-background text-muted-foreground';
  };

  const cellLabel = (status) => {
    if (status === 'leave') return 'Leave';
    if (status === 'asked') return 'Asked';
    if (status === 'rest') return 'Rest';
    return 'Working';
  };

  return (
    <div className="space-y-3" data-testid="leave-coverage">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="icon"
            variant="outline"
            aria-label="Previous week"
            onClick={() => onWeekChange(addDays(weekStart, -7))}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <p className="text-sm font-medium">
            Week of {formatLeaveDay(coverage?.week_start || weekStart)}
          </p>
          <Button
            type="button"
            size="icon"
            variant="outline"
            aria-label="Next week"
            onClick={() => onWeekChange(addDays(weekStart, 7))}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Pending counts as off for staffing.
        </p>
      </div>

      {!staff.length ? (
        <EmptyState
          icon={CalendarDays}
          title="No team to show"
          description="People you supervise will appear in this week grid."
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full min-w-[40rem] text-left text-xs sm:text-sm">
            <thead>
              <tr className="border-b bg-muted/40">
                <th className="sticky left-0 bg-muted/40 px-3 py-2 font-medium">Staff</th>
                {days.map((day, index) => (
                  <th key={day} className="px-2 py-2 text-center font-medium">
                    <div>{dayLabels[index] || day}</div>
                    <div className="text-[10px] font-normal text-muted-foreground tabular-nums">
                      {day.slice(8)}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {staff.map((person) => (
                <tr key={person.user_id} className="border-b last:border-0">
                  <td className="sticky left-0 bg-background px-3 py-2">
                    <div className="font-medium">{person.name}</div>
                    {person.role ? (
                      <div className="text-xs text-muted-foreground">{person.role}</div>
                    ) : null}
                  </td>
                  {days.map((day) => {
                    const cell = person.cells?.[day] || { status: 'working' };
                    const clickable = cell.leave_id && (cell.status === 'leave' || cell.status === 'asked');
                    return (
                      <td key={day} className="p-1">
                        <button
                          type="button"
                          disabled={!clickable}
                          className={`flex h-10 w-full items-center justify-center rounded border text-[10px] font-medium sm:text-xs ${cellClass(cell.status)} ${
                            clickable ? 'cursor-pointer hover:opacity-90' : 'cursor-default'
                          }`}
                          onClick={() => clickable && onOpenCell(cell.leave_id)}
                        >
                          {cellLabel(cell.status)}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/**
 * Request leave dialog (type, day, note to manager).
 *
 * @param {object} props
 * @returns {JSX.Element}
 */
function RequestLeaveDialog({ open, onClose, allowance, onSubmitted }) {
  const [kind, setKind] = useState('leave');
  const [day, setDay] = useState(todayKey);
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setKind('leave');
      setDay(todayKey());
      setNote('');
    }
  }, [open]);

  const balanceAfter =
    kind === 'leave' && allowance
      ? Math.max(0, Number(allowance.remaining || 0) - 1)
      : allowance?.remaining;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose?.()}>
      <DialogContent className="max-w-md" description="Request one day of leave.">
        <DialogHeader>
          <DialogTitle>Request leave</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={async (event) => {
            event.preventDefault();
            if (submitting) return;
            setSubmitting(true);
            try {
              await leaveAPI.create({ kind, day, note: note.trim() });
              toast.success('Request sent.');
              await onSubmitted?.();
            } catch (error) {
              const data = error.response?.data || {};
              const message =
                data.day || data.kind || data.note || data.detail || 'The request was not saved.';
              toast.error(Array.isArray(message) ? message[0] : message);
            } finally {
              setSubmitting(false);
            }
          }}
        >
          <div className="space-y-2">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              1. Type
            </p>
            <div className="flex flex-wrap gap-2">
              {LEAVE_KINDS.map((item) => (
                <Button
                  key={item.id}
                  type="button"
                  size="sm"
                  variant={kind === item.id ? 'default' : 'outline'}
                  onClick={() => setKind(item.id)}
                >
                  {item.short}
                </Button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              2. Dates
            </p>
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

          <div className="space-y-1.5">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              3. Note to manager
            </p>
            <textarea
              id="leave-note"
              aria-label="Note"
              rows={5}
              maxLength={LEAVE_NOTE_MAX}
              placeholder="Optional reason or handover note…"
              className="min-h-[4.5rem] w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm"
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">{note.length}/{LEAVE_NOTE_MAX}</p>
          </div>

          <Card className="bg-muted/30">
            <CardContent className="space-y-1 py-3 text-sm">
              <p className="font-medium">Before you send</p>
              <p className="text-muted-foreground">Working days in this request: 1</p>
              {kind === 'leave' && allowance ? (
                <p className="text-muted-foreground">
                  Balance after request: {balanceAfter} of {allowance.limit}
                </p>
              ) : (
                <p className="text-muted-foreground">Sick days do not use the day-off balance.</p>
              )}
            </CardContent>
          </Card>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? 'Sending…' : 'Send request'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
