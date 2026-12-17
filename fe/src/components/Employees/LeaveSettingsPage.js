import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarDays, Settings2 } from 'lucide-react';

import { leaveAPI } from '../../services/api';
import { toast } from '../../utils/toast';
import { isModuleFeatureEnabled } from '../../utils/moduleFeatures';
import { getStoredAuth, hasPermission } from '../../utils/roleAccess';
import {
  EmptyState,
  PageHeader,
  PageLoading,
  PageShell,
} from '../page';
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

const SELECT_CLASS =
  'flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50';

/**
 * Leave settings — shop allowance and per-person overrides.
 *
 * Separate from My leave and Approvals so configuration never sits beside
 * Approve / Decline.
 *
 * @returns {JSX.Element}
 */
export default function LeaveSettingsPage() {
  const enabled = isModuleFeatureEnabled('employees', 'leave_requests');
  const { permissions } = getStoredAuth();
  const canConfigure = hasPermission(permissions, 'employees', 'leave_approve');

  const [shopDays, setShopDays] = useState('1');
  const [people, setPeople] = useState([]);
  const [personId, setPersonId] = useState('');
  const [personDays, setPersonDays] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const config = await leaveAPI.allowance();
    setShopDays(String(config.data?.shop_days ?? 1));
    setPeople(config.data?.people || []);
  }, []);

  useEffect(() => {
    if (!enabled || !canConfigure) {
      setLoading(false);
      return undefined;
    }
    let cancelled = false;
    load()
      .catch(() => {
        if (!cancelled) toast.error('Leave settings could not be loaded.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, canConfigure, load]);

  const filteredPeople = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return people;
    return people.filter((person) => String(person.name || '').toLowerCase().includes(q));
  }, [people, search]);

  if (!enabled) {
    return (
      <PageShell narrow>
        <PageHeader title="Leave settings" description="Rules for this store" />
        <EmptyState
          icon={CalendarDays}
          title="Leave requests are switched off"
          description="Leave requests are switched off for this shop."
        />
      </PageShell>
    );
  }

  if (!canConfigure) {
    return (
      <PageShell narrow>
        <PageHeader title="Leave settings" description="Rules for this store" />
        <EmptyState
          icon={Settings2}
          title="You cannot change leave rules"
          description="Only managers and directors with leave approval can open settings."
        />
        <div className="mt-4">
          <Button asChild variant="outline">
            <Link to="/employees/leave">Back to My leave</Link>
          </Button>
        </div>
      </PageShell>
    );
  }

  return (
    <PageShell narrow>
      <PageHeader title="Leave settings" description="Rules for this store">
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" size="sm">
            <Link to="/employees/leave?view=requests">Open leave requests</Link>
          </Button>
          <Button asChild variant="outline" size="sm">
            <Link to="/employees/leave?view=coverage">Open team coverage</Link>
          </Button>
        </div>
      </PageHeader>

      {loading ? (
        <PageLoading message="Loading leave settings…" />
      ) : (
        <div className="space-y-4">
          <Card data-testid="leave-settings-shop">
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Monthly day-off allowance</CardTitle>
              <CardDescription>
                Shop default for everyone who does not have a personal override.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form
                className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_auto]"
                onSubmit={async (event) => {
                  event.preventDefault();
                  if (saving) return;
                  setSaving(true);
                  try {
                    await leaveAPI.saveAllowance({ monthly_leave_days: Number(shopDays) });
                    toast.success('The shop number was saved.');
                    await load();
                  } catch (error) {
                    toast.error(
                      error.response?.data?.monthly_leave_days || 'That number was not saved.'
                    );
                  } finally {
                    setSaving(false);
                  }
                }}
              >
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
                <Button type="submit" disabled={saving} className="w-full sm:w-auto">
                  Save
                </Button>
              </form>
            </CardContent>
          </Card>

          <Card data-testid="leave-settings-people">
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Per-person overrides</CardTitle>
              <CardDescription>
                Set a different monthly allowance for one person, or clear to use the shop default.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="leave-people-search">Search staff</Label>
                <Input
                  id="leave-people-search"
                  aria-label="Search staff"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Name…"
                />
              </div>
              <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_8rem_auto_auto]">
                <div className="space-y-1.5">
                  <Label htmlFor="leave-person">One person</Label>
                  <select
                    id="leave-person"
                    aria-label="One person"
                    className={SELECT_CLASS}
                    value={personId}
                    onChange={(event) => {
                      setPersonId(event.target.value);
                      const hit = people.find((p) => String(p.id) === event.target.value);
                      setPersonDays(
                        hit?.monthly_leave_days == null ? '' : String(hit.monthly_leave_days)
                      );
                    }}
                  >
                    <option value="">Choose</option>
                    {filteredPeople.map((person) => (
                      <option key={person.id} value={person.id}>
                        {person.name} ({person.effective}
                        {person.monthly_leave_days != null ? ', custom' : ''})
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
                  disabled={!personId || saving}
                  onClick={async () => {
                    if (!personId) return;
                    setSaving(true);
                    try {
                      await leaveAPI.saveAllowance({
                        user_id: Number(personId),
                        monthly_leave_days: personDays === '' ? null : Number(personDays),
                      });
                      toast.success('That person’s number was saved.');
                      await load();
                    } catch {
                      toast.error('That person’s number was not saved.');
                    } finally {
                      setSaving(false);
                    }
                  }}
                >
                  Save for this person
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={!personId || saving}
                  onClick={async () => {
                    if (!personId) return;
                    setSaving(true);
                    try {
                      await leaveAPI.saveAllowance({
                        user_id: Number(personId),
                        monthly_leave_days: null,
                      });
                      setPersonDays('');
                      toast.success('Override cleared.');
                      await load();
                    } catch {
                      toast.error('Could not clear override.');
                    } finally {
                      setSaving(false);
                    }
                  }}
                >
                  Clear override
                </Button>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">How leave works</CardTitle>
              <CardDescription>Current rules for this shop (read-only).</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 text-sm text-muted-foreground">
              <p>One day off or one sick day per request. Staff ask a manager; managers ask a director.</p>
              <p>Day off: today through 90 days ahead. Sick day: from 2 days ago through 30 days ahead.</p>
              <p>Rejected days do not use the monthly allowance. Sick days are not counted against the allowance.</p>
              <p>A decline must include a note to staff. Notes stay on the leave day forever.</p>
            </CardContent>
          </Card>
        </div>
      )}
    </PageShell>
  );
}
