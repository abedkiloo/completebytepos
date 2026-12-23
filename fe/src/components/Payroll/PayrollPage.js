import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Calculator,
  CheckCircle2,
  Download,
  Eye,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Send,
  Wallet,
  XCircle,
} from 'lucide-react';

import { payrollAPI } from '../../services/api';
import { formatCurrency } from '../../utils/formatters';
import { prorationNote } from '../../utils/payRate';
import { toast } from '../../utils/toast';
import { getStoredAuth, hasPermission } from '../../utils/roleAccess';
import { isAdminOrSuperAdminFromStorage } from '../../utils/navAccess';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Badge } from '../ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';
import { PageShell, PageHeader, EmptyState } from '../page';
import { cn } from '../../lib/cn';
import StaffPayPanel from './StaffPayPanel';
import RolePackagesPanel from './RolePackagesPanel';

function payslipSuggestedName(payslip, payslipId) {
  const suggested =
    (payslip && typeof payslip === 'object' && payslip.filename) ||
    [
      payslip?.employee_name_snapshot,
      payslip?.period,
      payslip?.employee_id_snapshot,
    ]
      .filter(Boolean)
      .join('_')
      .replace(/\s+/g, '_');
  const raw = `${suggested || `payslip_${payslipId}`}`;
  const withExt = raw.toLowerCase().endsWith('.pdf') ? raw : `${raw}.pdf`;
  return withExt.replace(/\.pdf\.pdf$/i, '.pdf');
}

function payrollAccess() {
  const { permissions, user, profile } = getStoredAuth();
  const isSuper =
    Boolean(user?.is_superuser) ||
    profile?.role === 'super_admin' ||
    profile?.role === 'admin' ||
    profile?.is_super_admin ||
    profile?.custom_role?.name === 'Super Admin';
  // API create needs payroll.create; calculate/submit need update; settings need manage.
  // Treat any of those as "can run payroll" so the New run UI matches the backend.
  const canAdmin =
    isSuper ||
    hasPermission(permissions, 'payroll', 'view') ||
    hasPermission(permissions, 'payroll', 'create') ||
    hasPermission(permissions, 'payroll', 'update') ||
    hasPermission(permissions, 'payroll', 'manage');
  const canOwn =
    isSuper || canAdmin || hasPermission(permissions, 'payroll', 'view_own');
  return { canAdmin, canOwn };
}

/**
 * Prefer API ``detail`` / ``error``, else first field error, else fallback.
 *
 * @param {unknown} err Axios-style error.
 * @param {string} fallback Message when the body is empty.
 * @returns {string} Human-readable toast text (1–500 chars typical).
 */
function payrollErr(err, fallback) {
  const data = err?.response?.data;
  if (!data) return fallback;
  if (typeof data.detail === 'string' && data.detail.trim()) return data.detail;
  if (typeof data.error === 'string' && data.error.trim()) return data.error;
  if (data.non_field_errors?.length) return String(data.non_field_errors[0]);
  for (const key of Object.keys(data)) {
    const val = data[key];
    if (Array.isArray(val) && val.length) return String(val[0]);
    if (typeof val === 'string' && val.trim()) return val;
  }
  return fallback;
}

const STATUS_TONE = {
  draft: 'secondary',
  calculated: 'default',
  pending_approval: 'warning',
  locked: 'success',
  cancelled: 'destructive',
};

function unwrapList(data) {
  if (!data) return [];
  if (Array.isArray(data)) return data;
  if (Array.isArray(data.results)) return data.results;
  return [];
}

function currentPeriod() {
  const d = new Date();
  return { year: d.getFullYear(), month: d.getMonth() + 1 };
}

/**
 * Payroll runs, packages, staff pay, and payslip review.
 *
 * Admins calculate a monthly run and inspect basic/gross/net plus line
 * breakdowns. Mid-join slips show a prorated-days note. Self-service users
 * see only their own locked slips.
 *
 * @returns {JSX.Element}
 */
export default function PayrollPage() {
  const { canAdmin, canOwn } = useMemo(() => payrollAccess(), []);
  const canEditSettings = isAdminOrSuperAdminFromStorage();
  const [tab, setTab] = useState(canAdmin ? 'runs' : 'mine');
  const [staffFocusId, setStaffFocusId] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);
  const [runs, setRuns] = useState([]);
  const [components, setComponents] = useState([]);
  const [settings, setSettings] = useState(null);
  const [myPayslips, setMyPayslips] = useState([]);
  const [myPay, setMyPay] = useState(null);
  const [mineError, setMineError] = useState('');
  const [selectedRun, setSelectedRun] = useState(null);
  const [payslips, setPayslips] = useState([]);
  const [expandedPayslipId, setExpandedPayslipId] = useState(null);
  const [summary, setSummary] = useState(null);
  const period = useMemo(() => currentPeriod(), []);
  const [newYear, setNewYear] = useState(period.year);
  const [newMonth, setNewMonth] = useState(period.month);
  const [pdfPreview, setPdfPreview] = useState(null);
  const [newComp, setNewComp] = useState({
    name: '',
    code: '',
    kind: 'earning',
    calculation_type: 'fixed',
    default_amount: '',
    default_rate: '',
    is_taxable: true,
  });

  const suggestCode = (name) =>
    String(name || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 40);

  const loadRuns = useCallback(async () => {
    const res = await payrollAPI.listRuns({ page_size: 50 });
    setRuns(unwrapList(res.data));
  }, []);

  const loadComponents = useCallback(async () => {
    const res = await payrollAPI.listComponents({ page_size: 100 });
    setComponents(unwrapList(res.data));
  }, []);

  const loadSettings = useCallback(async () => {
    const res = await payrollAPI.getSettings();
    setSettings(res.data);
  }, []);

  const loadMine = useCallback(async () => {
    setMineError('');
    try {
      const [slipsRes, payRes] = await Promise.all([
        payrollAPI.myPayslips(),
        payrollAPI.myPay(),
      ]);
      setMyPayslips(unwrapList(slipsRes.data.results || slipsRes.data));
      setMyPay(payRes?.data || null);
    } catch (err) {
      setMyPayslips([]);
      setMyPay(null);
      setMineError(
        err?.response?.data?.detail ||
          err?.response?.data?.error ||
          'Could not load your payslips.'
      );
      throw err;
    }
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const tasks = [];
      if (canOwn) {
        tasks.push(
          loadMine().catch((err) => {
            // Stay on this page — never bounce self-service users to the home dashboard.
            toast.error(
              err?.response?.data?.detail ||
                err?.response?.data?.error ||
                'Could not load your payslips'
            );
          })
        );
      }
      if (canAdmin) {
        tasks.push(loadRuns(), loadComponents(), loadSettings());
      }
      await Promise.all(tasks);
    } catch (err) {
      toast.error(err?.response?.data?.detail || 'Failed to load payroll');
    } finally {
      setLoading(false);
    }
  }, [canAdmin, canOwn, loadRuns, loadComponents, loadSettings, loadMine]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const openRun = async (run) => {
    setSelectedRun(run);
    try {
      const [slips, sum] = await Promise.all([
        payrollAPI.runPayslips(run.id),
        payrollAPI.runSummary(run.id),
      ]);
      setPayslips(unwrapList(slips.data));
      setExpandedPayslipId(null);
      setSummary(sum.data);
    } catch (err) {
      toast.error(err?.response?.data?.detail || 'Failed to load run details');
    }
  };

  const act = async (runId, action, label) => {
    setBusyId(`${runId}-${action}`);
    try {
      const fn = {
        calculate: payrollAPI.calculateRun,
        submit: payrollAPI.submitRun,
        approve: payrollAPI.approveRun,
        reject: payrollAPI.rejectRun,
        cancel: payrollAPI.cancelRun,
      }[action];
      const res = await fn(runId);
      if (action === 'calculate' && Number(res.data?.employee_count || 0) < 1) {
        toast.error(
          'No payslips for this period. Add active employees, set a role package or Staff pay, then calculate again.'
        );
        setTab('staff');
      } else {
        toast.success(`${label} succeeded`);
      }
      await loadRuns();
      if (canOwn) {
        await loadMine().catch(() => {});
      }
      if (selectedRun?.id === runId || action === 'calculate') {
        await openRun(res.data);
      }
    } catch (err) {
      toast.error(payrollErr(err, `${label} failed`));
    } finally {
      setBusyId(null);
    }
  };

  const createRun = async () => {
    setBusyId('create');
    try {
      const res = await payrollAPI.createRun({ year: Number(newYear), month: Number(newMonth) });
      toast.success(`Created ${res.data.period}`);
      await loadRuns();
      await openRun(res.data);
      setTab('runs');
    } catch (err) {
      toast.error(payrollErr(err, 'Could not create run'));
    } finally {
      setBusyId(null);
    }
  };

  const saveSettings = async () => {
    setBusyId('settings');
    try {
      const res = await payrollAPI.updateSettings({
        currency: settings.currency,
        pay_day: Number(settings.pay_day),
        statutory_enabled: Boolean(settings.statutory_enabled),
        include_appraisal_bonus: Boolean(settings.include_appraisal_bonus),
        include_sales_commission: Boolean(settings.include_sales_commission),
        sales_commission_template: settings.sales_commission_template || undefined,
        letterhead_line: settings.letterhead_line || '',
      });
      setSettings(res.data);
      toast.success('Payroll settings saved');
    } catch (err) {
      toast.error(err?.response?.data?.detail || 'Save failed');
    } finally {
      setBusyId(null);
    }
  };

  const updateCommissionBand = (index, field, value) => {
    const tpl = settings.sales_commission_template || {};
    const bands = [...(tpl.bands || [])];
    if (!bands[index]) return;
    bands[index] = {
      ...bands[index],
      [field]: value === '' && field === 'max' ? null : value,
    };
    setSettings({
      ...settings,
      sales_commission_template: { ...tpl, bands },
    });
  };

  const updateCommissionTransport = (field, value) => {
    const tpl = settings.sales_commission_template || {};
    setSettings({
      ...settings,
      sales_commission_template: {
        ...tpl,
        transport: { ...(tpl.transport || {}), [field]: value },
      },
    });
  };

  const resetCommissionTemplate = () => {
    setSettings({
      ...settings,
      sales_commission_template: {
        scheme: 'daily_bands',
        bands: [
          { min: '0', max: '12499.99', commission: '0' },
          { min: '12500', max: '19999.99', commission: '500' },
          { min: '20000', max: '31999.99', commission: '1000' },
          { min: '32000', max: '39999.99', commission: '2000' },
          { min: '40000', max: '49999.99', commission: '3500' },
          { min: '50000', max: null, commission: '4000' },
        ],
        transport: { min_sales: '5000', amount: '200' },
        exclude_products_from_commission: true,
        exclude_product_keywords: ['zip', 'sofa cup holder'],
        field_only: true,
        require_full_payment_same_day: true,
      },
    });
  };

  const seedComponents = async () => {
    setBusyId('seed');
    try {
      const res = await payrollAPI.seedComponents();
      const created = res.data?.created ?? 0;
      await loadComponents();
      toast.success(
        created > 0
          ? `Added ${created} starter component${created === 1 ? '' : 's'}`
          : 'Starter library already loaded'
      );
    } catch (err) {
      toast.error(
        err?.response?.data?.detail ||
          'Could not load starters — need payroll.manage permission'
      );
    } finally {
      setBusyId(null);
    }
  };

  const createComponent = async (e) => {
    e?.preventDefault?.();
    const name = (newComp.name || '').trim();
    const code = (newComp.code || suggestCode(name) || '').trim().toUpperCase();
    if (!name || !code) {
      toast.error('Name and code are required');
      return;
    }
    setBusyId('create-comp');
    try {
      const payload = {
        name,
        code,
        kind: newComp.kind || 'earning',
        calculation_type: newComp.calculation_type || 'fixed',
        is_taxable: Boolean(newComp.is_taxable),
        is_statutory: false,
        is_active: true,
        default_amount: newComp.default_amount === '' ? '0' : String(newComp.default_amount),
        default_rate: newComp.default_rate === '' ? '0' : String(newComp.default_rate),
      };
      await payrollAPI.createComponent(payload);
      setNewComp({
        name: '',
        code: '',
        kind: 'earning',
        calculation_type: 'fixed',
        default_amount: '',
        default_rate: '',
        is_taxable: true,
      });
      await loadComponents();
      toast.success(
        `${code} added — set amount under Role packages or Staff pay, then recalculate`
      );
    } catch (err) {
      const data = err?.response?.data;
      const msg =
        data?.code?.[0] ||
        data?.name?.[0] ||
        data?.detail ||
        (typeof data === 'string' ? data : null) ||
        'Could not create component — need payroll.manage';
      toast.error(msg);
    } finally {
      setBusyId(null);
    }
  };

  const toggleComponentActive = async (component) => {
    const next = !component.is_active;
    setBusyId(`comp-${component.id}`);
    // Optimistic UI
    setComponents((prev) =>
      prev.map((c) => (c.id === component.id ? { ...c, is_active: next } : c))
    );
    try {
      await payrollAPI.updateComponent(component.id, { is_active: next });
      toast.success(
        next
          ? `${component.code} enabled`
          : `${component.code} disabled — skipped on next calculate`
      );
    } catch (err) {
      setComponents((prev) =>
        prev.map((c) =>
          c.id === component.id ? { ...c, is_active: component.is_active } : c
        )
      );
      toast.error(
        err?.response?.data?.detail ||
          'Could not update — need payroll.manage permission'
      );
    } finally {
      setBusyId(null);
    }
  };

  const closePdfPreview = useCallback(() => {
    setPdfPreview((prev) => {
      if (prev?.url) URL.revokeObjectURL(prev.url);
      return null;
    });
  }, []);

  const previewPdf = async (payslip, mine = false) => {
    const payslipId = typeof payslip === 'object' ? payslip?.id : payslip;
    const filename = payslipSuggestedName(
      typeof payslip === 'object' ? payslip : null,
      payslipId
    );
    setBusyId(`pdf-${payslipId}`);
    try {
      const res = mine
        ? await payrollAPI.myPayslipPdf(payslipId)
        : await payrollAPI.payslipPdf(payslipId);
      const blob = new Blob([res.data], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      setPdfPreview((prev) => {
        if (prev?.url) URL.revokeObjectURL(prev.url);
        return {
          url,
          filename,
          title:
            payslip?.employee_name_snapshot ||
            payslip?.period ||
            `Payslip #${payslipId}`,
          subtitle: [
            payslip?.period,
            payslip?.employee_id_snapshot,
          ]
            .filter(Boolean)
            .join(' · '),
        };
      });
    } catch (err) {
      toast.error('Could not generate payslip preview');
    } finally {
      setBusyId(null);
    }
  };

  const downloadPreviewPdf = () => {
    if (!pdfPreview?.url) return;
    const a = document.createElement('a');
    a.href = pdfPreview.url;
    a.download = pdfPreview.filename || 'payslip.pdf';
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const tabs = [
    ...(canAdmin
      ? [
          { id: 'runs', label: 'Runs' },
          { id: 'packages', label: 'Role templates' },
          { id: 'staff', label: 'Staff pay' },
          { id: 'components', label: 'Components' },
          ...(canEditSettings ? [{ id: 'settings', label: 'Settings' }] : []),
        ]
      : []),
    ...(canOwn ? [{ id: 'mine', label: 'My payslips' }] : []),
  ];

  if (!canOwn && !canAdmin) {
    return (
      <PageShell>
        <PageHeader
          title="Payslips"
          description="You do not have access to payroll."
          icon={Wallet}
        />
      </PageShell>
    );
  }

  return (
    <PageShell>
      <PageHeader
        title={canAdmin ? 'Payroll' : 'My payslips'}
        description={
          canAdmin
            ? 'Create a run, calculate payslips from Staff pay / packages, submit for Super Admin to lock'
            : 'Download your locked payslips after payroll is approved for the period'
        }
        icon={Wallet}
        actions={
          <Button type="button" variant="outline" size="sm" onClick={refresh} disabled={loading}>
            <RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} />
            Refresh
          </Button>
        }
      />

      {tabs.length > 1 ? (
        <div className="mb-4 flex flex-wrap gap-2">
          {tabs.map((t) => (
            <Button
              key={t.id}
              type="button"
              size="sm"
              variant={tab === t.id ? 'default' : 'outline'}
              onClick={() => {
                setTab(t.id);
                if (t.id === 'mine' && canOwn) {
                  loadMine().catch(() => {});
                }
              }}
            >
              {t.label}
            </Button>
          ))}
        </div>
      ) : null}

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground py-12 justify-center">
          <Loader2 className="h-5 w-5 animate-spin" />
          Loading payroll…
        </div>
      ) : null}

      {!loading && canAdmin && tab === 'runs' ? (
        <div className="grid min-w-0 gap-6 lg:grid-cols-[1fr_1.2fr]">
          <section className="min-w-0 space-y-4">
            <div className="flex flex-wrap items-end gap-3 rounded-lg border border-border/60 bg-background/60 p-4">
              <div>
                <Label htmlFor="pay-year">Year</Label>
                <Input
                  id="pay-year"
                  type="number"
                  value={newYear}
                  onChange={(e) => setNewYear(e.target.value)}
                  className="w-28"
                />
              </div>
              <div>
                <Label htmlFor="pay-month">Month</Label>
                <Input
                  id="pay-month"
                  type="number"
                  min={1}
                  max={12}
                  value={newMonth}
                  onChange={(e) => setNewMonth(e.target.value)}
                  className="w-24"
                />
              </div>
              <Button type="button" onClick={createRun} disabled={busyId === 'create'}>
                {busyId === 'create' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                New run
              </Button>
            </div>

            <ul className="divide-y divide-border/60 rounded-lg border border-border/60">
              {runs.length === 0 ? (
                <li className="p-6 text-sm text-muted-foreground">No payroll runs yet.</li>
              ) : (
                runs.map((run) => (
                  <li
                    key={run.id}
                    className={cn(
                      'flex flex-wrap items-center justify-between gap-3 p-4 cursor-pointer hover:bg-muted/40',
                      selectedRun?.id === run.id && 'bg-muted/50'
                    )}
                    onClick={() => openRun(run)}
                  >
                    <div>
                      <div className="font-medium">{run.period}</div>
                      <div className="text-xs text-muted-foreground">
                        {run.employee_count} staff · Net {formatCurrency(run.net_total)}
                      </div>
                    </div>
                    <Badge variant={STATUS_TONE[run.status] || 'secondary'}>{run.status}</Badge>
                  </li>
                ))
              )}
            </ul>
          </section>

          <section className="min-w-0 space-y-4 rounded-lg border border-border/60 p-4 min-h-[320px]">
            {!selectedRun ? (
              <p className="text-sm text-muted-foreground py-8 text-center">Select a run to manage payslips.</p>
            ) : (
              <>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-lg font-semibold">{selectedRun.period}</h2>
                    <p className="text-sm text-muted-foreground">
                      Gross {formatCurrency(selectedRun.gross_total)} · Deductions{' '}
                      {formatCurrency(selectedRun.deduction_total)} · Net{' '}
                      {formatCurrency(selectedRun.net_total)}
                    </p>
                  </div>
                  <Badge variant={STATUS_TONE[selectedRun.status] || 'secondary'}>
                    {selectedRun.status}
                  </Badge>
                </div>

                <div className="flex flex-wrap gap-2">
                  {selectedRun.can_calculate ? (
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => act(selectedRun.id, 'calculate', 'Calculate')}
                      disabled={!!busyId}
                    >
                      <Calculator className="h-4 w-4" />
                      Calculate
                    </Button>
                  ) : null}
                  {selectedRun.can_submit ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => act(selectedRun.id, 'submit', 'Submit')}
                      disabled={!!busyId}
                    >
                      <Send className="h-4 w-4" />
                      Submit
                    </Button>
                  ) : null}
                  {selectedRun.can_approve ? (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => act(selectedRun.id, 'approve', 'Approve & lock')}
                        disabled={!!busyId}
                      >
                        <Lock className="h-4 w-4" />
                        Approve & lock
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => act(selectedRun.id, 'reject', 'Reject')}
                        disabled={!!busyId}
                      >
                        <XCircle className="h-4 w-4" />
                        Send back
                      </Button>
                    </>
                  ) : null}
                  {selectedRun.can_cancel ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => act(selectedRun.id, 'cancel', 'Cancel')}
                      disabled={!!busyId}
                    >
                      Cancel run
                    </Button>
                  ) : null}
                </div>

                {summary?.by_department?.length ? (
                  <div className="text-xs text-muted-foreground">
                    By department:{' '}
                    {summary.by_department
                      .map((d) => `${d.department} (${d.count})`)
                      .join(' · ')}
                  </div>
                ) : null}

                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b text-left text-muted-foreground">
                        <th className="py-2 pr-3">Employee</th>
                        <th className="py-2 pr-3">Basic</th>
                        <th className="py-2 pr-3">Gross</th>
                        <th className="py-2 pr-3">Deductions</th>
                        <th className="py-2 pr-3">Net</th>
                        <th className="py-2">Preview</th>
                      </tr>
                    </thead>
                    <tbody>
                      {payslips.map((p) => {
                        const note = prorationNote(p.calculation_meta?.proration);
                        const open = expandedPayslipId === p.id;
                        return (
                        <React.Fragment key={p.id}>
                        <tr
                          className="border-b border-border/40 cursor-pointer hover:bg-muted/30"
                          onClick={() =>
                            setExpandedPayslipId((prev) => (prev === p.id ? null : p.id))
                          }
                        >
                          <td className="py-2 pr-3">
                            <div className="font-medium">{p.employee_name_snapshot}</div>
                            <div className="text-xs text-muted-foreground">{p.employee_id_snapshot}</div>
                            {note ? (
                              <div className="text-xs text-amber-700">{note}</div>
                            ) : null}
                          </td>
                          <td className="py-2 pr-3">{formatCurrency(p.basic_salary)}</td>
                          <td className="py-2 pr-3">{formatCurrency(p.gross_pay)}</td>
                          <td className="py-2 pr-3">{formatCurrency(p.total_deductions)}</td>
                          <td className="py-2 pr-3">{formatCurrency(p.net_pay)}</td>
                          <td className="py-2">
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={busyId === `pdf-${p.id}`}
                              onClick={(ev) => {
                                ev.stopPropagation();
                                previewPdf(p);
                              }}
                              title="Preview payslip"
                            >
                              {busyId === `pdf-${p.id}` ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                              ) : (
                                <Eye className="h-4 w-4" />
                              )}
                            </Button>
                          </td>
                        </tr>
                        {open ? (
                          <tr className="border-b border-border/40 bg-muted/20">
                            <td colSpan={6} className="px-3 py-3">
                              <div className="sticky left-0 grid w-[min(28rem,calc(100vw-4.5rem))] gap-3 text-sm sm:grid-cols-2">
                                <div>
                                  <div className="text-xs font-medium uppercase text-muted-foreground mb-1">
                                    Earnings
                                  </div>
                                  {(p.lines || [])
                                    .filter((ln) => ln.kind === 'earning')
                                    .map((ln) => (
                                      <div key={ln.id || ln.code} className="flex justify-between gap-3">
                                        <span>{ln.name}</span>
                                        <span className="tabular-nums">{formatCurrency(ln.amount)}</span>
                                      </div>
                                    ))}
                                  <div className="mt-1 flex justify-between gap-3 font-medium">
                                    <span>Gross pay</span>
                                    <span>{formatCurrency(p.gross_pay)}</span>
                                  </div>
                                </div>
                                <div>
                                  <div className="text-xs font-medium uppercase text-muted-foreground mb-1">
                                    Deductions
                                  </div>
                                  {(p.lines || []).filter((ln) => ln.kind === 'deduction').length === 0 ? (
                                    <div className="text-muted-foreground">None</div>
                                  ) : (
                                    (p.lines || [])
                                      .filter((ln) => ln.kind === 'deduction')
                                      .map((ln) => (
                                        <div key={ln.id || ln.code} className="flex justify-between gap-3">
                                          <span>{ln.name}</span>
                                          <span className="tabular-nums">{formatCurrency(ln.amount)}</span>
                                        </div>
                                      ))
                                  )}
                                  <div className="mt-1 flex justify-between gap-3 font-medium">
                                    <span>Net pay</span>
                                    <span>{formatCurrency(p.net_pay)}</span>
                                  </div>
                                </div>
                              </div>
                            </td>
                          </tr>
                        ) : null}
                        </React.Fragment>
                        );
                      })}
                      {payslips.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-6 text-center text-muted-foreground">
                            {selectedRun.status === 'calculated' &&
                            Number(selectedRun.employee_count || 0) < 1 ? (
                              <>
                                No active employees produced payslips for this period.
                                Open the Staff pay or Packages tab, then Calculate again.
                              </>
                            ) : (
                              'Calculate this run to generate payslips.'
                            )}
                          </td>
                        </tr>
                      ) : null}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>
        </div>
      ) : null}

      {!loading && canAdmin && tab === 'packages' ? (
        <RolePackagesPanel
          components={components}
          onEditEmployee={(employeeId) => {
            setStaffFocusId(String(employeeId));
            setTab('staff');
          }}
        />
      ) : null}

      {!loading && canAdmin && tab === 'staff' ? (
        <StaffPayPanel
          components={components}
          initialEmployeeId={staffFocusId}
        />
      ) : null}

      {!loading && canAdmin && tab === 'components' ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground max-w-xl">
              Add your own allowances (e.g. Food) or deductions here. Keep Active on,
              assign amounts under Role packages or Staff pay, then recalculate the run
              so they show on the payslip.
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={seedComponents}
              disabled={busyId === 'seed'}
            >
              {busyId === 'seed' ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Plus className="h-4 w-4" />
              )}
              Load starter library
            </Button>
          </div>

          <form
            onSubmit={createComponent}
            className="rounded-lg border border-border/60 p-4 space-y-3"
          >
            <div className="text-sm font-medium">Add custom component</div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <div className="sm:col-span-2 lg:col-span-1">
                <Label htmlFor="comp_name">Name</Label>
                <Input
                  id="comp_name"
                  value={newComp.name}
                  placeholder="Food allowance"
                  onChange={(e) => {
                    const name = e.target.value;
                    setNewComp((prev) => ({
                      ...prev,
                      name,
                      code:
                        !prev.code || prev.code === suggestCode(prev.name)
                          ? suggestCode(name)
                          : prev.code,
                    }));
                  }}
                />
              </div>
              <div>
                <Label htmlFor="comp_code">Code</Label>
                <Input
                  id="comp_code"
                  value={newComp.code}
                  placeholder="FOOD_ALLOWANCE"
                  className="font-mono text-xs uppercase"
                  onChange={(e) =>
                    setNewComp((prev) => ({
                      ...prev,
                      code: e.target.value.toUpperCase().replace(/\s+/g, '_'),
                    }))
                  }
                />
              </div>
              <div>
                <Label htmlFor="comp_kind">Kind</Label>
                <select
                  id="comp_kind"
                  className="flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                  value={newComp.kind}
                  onChange={(e) =>
                    setNewComp((prev) => ({ ...prev, kind: e.target.value }))
                  }
                >
                  <option value="earning">Earning / allowance</option>
                  <option value="deduction">Deduction</option>
                  <option value="employer">Employer contribution</option>
                </select>
              </div>
              <div>
                <Label htmlFor="comp_calc">Calculation</Label>
                <select
                  id="comp_calc"
                  className="flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                  value={newComp.calculation_type}
                  onChange={(e) =>
                    setNewComp((prev) => ({
                      ...prev,
                      calculation_type: e.target.value,
                    }))
                  }
                >
                  <option value="fixed">Fixed amount</option>
                  <option value="percent_basic">% of basic</option>
                  <option value="percent_gross">% of gross</option>
                </select>
              </div>
              {newComp.calculation_type === 'fixed' ? (
                <div>
                  <Label htmlFor="comp_amount">Default amount</Label>
                  <Input
                    id="comp_amount"
                    type="number"
                    min="0"
                    step="0.01"
                    value={newComp.default_amount}
                    placeholder="0"
                    onChange={(e) =>
                      setNewComp((prev) => ({
                        ...prev,
                        default_amount: e.target.value,
                      }))
                    }
                  />
                </div>
              ) : (
                <div>
                  <Label htmlFor="comp_rate">Rate (15 or 0.15 = 15%)</Label>
                  <Input
                    id="comp_rate"
                    type="number"
                    min="0"
                    step="0.0001"
                    value={newComp.default_rate}
                    placeholder="0.05"
                    onChange={(e) =>
                      setNewComp((prev) => ({
                        ...prev,
                        default_rate: e.target.value,
                      }))
                    }
                  />
                </div>
              )}
              <div className="flex items-end">
                <label className="inline-flex items-center gap-2 text-sm cursor-pointer select-none pb-2">
                  <input
                    type="checkbox"
                    className="h-4 w-4 rounded border-input"
                    checked={Boolean(newComp.is_taxable)}
                    onChange={(e) =>
                      setNewComp((prev) => ({
                        ...prev,
                        is_taxable: e.target.checked,
                      }))
                    }
                  />
                  Taxable
                </label>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" size="sm" disabled={busyId === 'create-comp'}>
                {busyId === 'create-comp' ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Plus className="h-4 w-4" />
                )}
                Add to library
              </Button>
              <span className="text-xs text-muted-foreground">
                Then set who gets it under Role packages or Staff pay.
              </span>
            </div>
          </form>

          {components.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border/80 p-10 text-center text-sm text-muted-foreground">
              No components yet. Add Food allowance above, or load the starter library.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-border/60">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/30 text-left">
                    <th className="p-3">Code</th>
                    <th className="p-3">Name</th>
                    <th className="p-3">Kind</th>
                    <th className="p-3">Calc</th>
                    <th className="p-3">Statutory</th>
                    <th className="p-3">Active</th>
                  </tr>
                </thead>
                <tbody>
                  {components.map((c) => {
                    const toggling = busyId === `comp-${c.id}`;
                    return (
                      <tr
                        key={c.id}
                        className={cn(
                          'border-b border-border/40',
                          !c.is_active && 'opacity-60'
                        )}
                      >
                        <td className="p-3 font-mono text-xs">{c.code}</td>
                        <td className="p-3">{c.name}</td>
                        <td className="p-3">{c.kind}</td>
                        <td className="p-3">{c.calculation_type}</td>
                        <td className="p-3">{c.is_statutory ? 'Yes' : '—'}</td>
                        <td className="p-3">
                          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              className="h-4 w-4 rounded border-input"
                              checked={Boolean(c.is_active)}
                              disabled={toggling}
                              onChange={() => toggleComponentActive(c)}
                              aria-label={`${c.is_active ? 'Disable' : 'Enable'} ${c.code}`}
                            />
                            {toggling ? (
                              <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                            ) : c.is_active ? (
                              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                            ) : (
                              <XCircle className="h-4 w-4 text-muted-foreground" />
                            )}
                            <span className="text-xs text-muted-foreground">
                              {c.is_active ? 'On' : 'Off'}
                            </span>
                          </label>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {!loading && canAdmin && canEditSettings && tab === 'settings' && settings ? (
        <div className="max-w-lg space-y-4 rounded-lg border border-border/60 p-4">
          <div>
            <Label htmlFor="currency">Currency</Label>
            <Input
              id="currency"
              value={settings.currency || ''}
              onChange={(e) => setSettings({ ...settings, currency: e.target.value })}
            />
          </div>
          <div>
            <Label htmlFor="pay_day">Pay day (1–28)</Label>
            <Input
              id="pay_day"
              type="number"
              min={1}
              max={28}
              value={settings.pay_day ?? 28}
              onChange={(e) => setSettings({ ...settings, pay_day: e.target.value })}
            />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={Boolean(settings.prorate_mid_join ?? true)}
              onChange={(e) =>
                setSettings({ ...settings, prorate_mid_join: e.target.checked })
              }
              data-testid="prorate-mid-join"
            />
            Prorate salary when an employee joins mid-month
          </label>
          <p className="text-xs text-muted-foreground -mt-2">
            Join halfway → about half of basic. A pay month counts as at least 4
            weeks (28 days). Requires the Mid-join salary proration module feature.
          </p>
          <div>
            <Label htmlFor="min_month_days">Minimum month days (28–31)</Label>
            <Input
              id="min_month_days"
              type="number"
              min={28}
              max={31}
              value={settings.min_month_days ?? 28}
              onChange={(e) =>
                setSettings({ ...settings, min_month_days: e.target.value })
              }
              disabled={settings.prorate_mid_join === false}
            />
          </div>
          <div>
            <Label htmlFor="letterhead">Payslip letterhead line</Label>
            <Input
              id="letterhead"
              value={settings.letterhead_line || ''}
              onChange={(e) => setSettings({ ...settings, letterhead_line: e.target.value })}
              placeholder="Optional line under store brand on payslips"
            />
            <p className="mt-1 text-xs text-muted-foreground">
              Payslip PDFs are generated on preview/download (not filed away). They use this
              letterhead plus the store logo/name/header from System Settings. Employees
              only see locked payslips after a run is approved.
            </p>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={Boolean(settings.include_appraisal_bonus)}
              onChange={(e) =>
                setSettings({ ...settings, include_appraisal_bonus: e.target.checked })
              }
            />
            Include target-delivery bonus when calculating
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={Boolean(settings.include_sales_commission)}
              onChange={(e) =>
                setSettings({ ...settings, include_sales_commission: e.target.checked })
              }
            />
            Include sales-agent commission when calculating (daily band template by default)
          </label>
          {settings.sales_commission_template?.scheme === 'daily_bands' ||
          !settings.sales_commission_template?.scheme ? (
            <div
              className="space-y-3 rounded-lg border border-border/60 bg-muted/15 p-3"
              data-testid="sales-commission-template"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="text-sm font-medium">Sales agent award template</p>
                  <p className="text-xs text-muted-foreground">
                    Default from the Omuwenga daily sales bands. Agents see this on their
                    dashboard; change bands here and Save.
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={resetCommissionTemplate}
                >
                  Reset to PDF default
                </Button>
              </div>
              <div className="overflow-x-auto rounded-md border bg-background">
                <table className="w-full text-left text-xs">
                  <thead className="bg-muted/40 text-muted-foreground">
                    <tr>
                      <th className="px-2 py-2 font-medium">Min sales (KES)</th>
                      <th className="px-2 py-2 font-medium">Max sales</th>
                      <th className="px-2 py-2 font-medium">Commission</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(settings.sales_commission_template?.bands || []).map((band, idx) => (
                      <tr key={`band-${idx}`}>
                        <td className="px-2 py-1.5">
                          <Input
                            className="h-8 text-xs"
                            value={band.min ?? ''}
                            onChange={(e) =>
                              updateCommissionBand(idx, 'min', e.target.value)
                            }
                          />
                        </td>
                        <td className="px-2 py-1.5">
                          <Input
                            className="h-8 text-xs"
                            placeholder="and above"
                            value={band.max == null ? '' : band.max}
                            onChange={(e) =>
                              updateCommissionBand(idx, 'max', e.target.value)
                            }
                          />
                        </td>
                        <td className="px-2 py-1.5">
                          <Input
                            className="h-8 text-xs"
                            value={band.commission ?? ''}
                            onChange={(e) =>
                              updateCommissionBand(idx, 'commission', e.target.value)
                            }
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label htmlFor="transport-min">Transport min sales</Label>
                  <Input
                    id="transport-min"
                    className="mt-1"
                    value={settings.sales_commission_template?.transport?.min_sales ?? ''}
                    onChange={(e) =>
                      updateCommissionTransport('min_sales', e.target.value)
                    }
                  />
                </div>
                <div>
                  <Label htmlFor="transport-amt">Transport amount</Label>
                  <Input
                    id="transport-amt"
                    className="mt-1"
                    value={settings.sales_commission_template?.transport?.amount ?? ''}
                    onChange={(e) =>
                      updateCommissionTransport('amount', e.target.value)
                    }
                  />
                </div>
              </div>
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={Boolean(
                    settings.sales_commission_template?.field_only !== false
                  )}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      sales_commission_template: {
                        ...(settings.sales_commission_template || {}),
                        field_only: e.target.checked,
                      },
                    })
                  }
                />
                <span>
                  Field sales only (recommended)
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    Shop POS never counts toward the award. Field agents only see field
                    sales in their history and daily tracker.
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={Boolean(
                    settings.sales_commission_template
                      ?.require_full_payment_same_day !== false
                  )}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      sales_commission_template: {
                        ...(settings.sales_commission_template || {}),
                        require_full_payment_same_day: e.target.checked,
                      },
                    })
                  }
                />
                <span>
                  Require full payment same day
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    Partially paid / debt field sales do not qualify until paid in full
                    the same day.
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={Boolean(
                    settings.sales_commission_template?.exclude_products_from_commission !==
                      false
                  )}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      sales_commission_template: {
                        ...(settings.sales_commission_template || {}),
                        exclude_products_from_commission: e.target.checked,
                      },
                    })
                  }
                />
                <span>
                  Do not count matching product lines toward commission
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    Products stay on POS and agent sales views — they only skip the award
                    base. Leave off to count every paid field line.
                  </span>
                </span>
              </label>
              <div>
                <Label htmlFor="commission-exclude-keywords">
                  Non-qualifying product keywords
                </Label>
                <Input
                  id="commission-exclude-keywords"
                  className="mt-1"
                  disabled={
                    settings.sales_commission_template?.exclude_products_from_commission ===
                    false
                  }
                  value={(
                    settings.sales_commission_template?.exclude_product_keywords || []
                  ).join(', ')}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      sales_commission_template: {
                        ...(settings.sales_commission_template || {}),
                        exclude_product_keywords: e.target.value
                          .split(',')
                          .map((part) => part.trim())
                          .filter(Boolean),
                      },
                    })
                  }
                  placeholder="zip, sofa cup holder"
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  Comma-separated name fragments. Default starter: zip, sofa cup holder.
                </p>
              </div>
              <p className="text-xs text-muted-foreground">
                Qualifying day: field sales paid in full the same day. Award bands use
                qualifying sales only.
              </p>
            </div>
          ) : null}
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={Boolean(settings.statutory_enabled)}
              onChange={(e) =>
                setSettings({ ...settings, statutory_enabled: e.target.checked })
              }
            />
            Enable statutory deductions (PAYE / NSSF / SHIF) — off by default
          </label>
          <Button type="button" onClick={saveSettings} disabled={busyId === 'settings'}>
            {busyId === 'settings' ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Save settings
          </Button>
        </div>
      ) : null}

      {!loading && canOwn && tab === 'mine' ? (
        <div className="space-y-4">
          {myPay?.linked ? (
            <div className="rounded-lg border border-border/60 bg-muted/20 px-4 py-3 text-sm">
              <p className="font-medium">
                {myPay.employee?.first_name || myPay.employee?.employee_id
                  ? `${myPay.employee?.first_name || ''} ${myPay.employee?.last_name || ''}`.trim() ||
                    myPay.employee?.employee_id
                  : 'Your pay package'}
              </p>
              <p className="mt-1 text-muted-foreground">
                Estimated gross {formatCurrency(myPay.estimated_gross)} · basic{' '}
                {formatCurrency(myPay.effective_basic)}
                {myPay.package_name ? ` · ${myPay.package_name}` : ''}
              </p>
            </div>
          ) : null}

          {myPayslips.length === 0 ? (
            <EmptyState
              icon={Wallet}
              title={
                mineError
                  ? 'Payslips unavailable'
                  : 'Payroll has not been run yet'
              }
              description={
                mineError ||
                (myPay && myPay.linked === false
                  ? 'Your login is not linked to an employee record, so payslips cannot appear here. Ask an admin to link your user under Employees.'
                  : 'No payslip yet. After payroll is calculated for the month, your slip shows here (draft runs stay hidden until Calculate).')
              }
            />
          ) : (
            <>
              <p className="text-sm text-muted-foreground max-w-2xl">
                Your payslips appear after payroll is calculated. Status updates when the run
                is submitted or locked. Preview builds a fresh PDF with the company logo and
                letterhead.
              </p>
              <div className="overflow-x-auto rounded-lg border border-border/60">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b bg-muted/30 text-left">
                      <th className="p-3">Period</th>
                      <th className="p-3">Status</th>
                      <th className="p-3">Gross</th>
                      <th className="p-3">Net</th>
                      <th className="p-3">Preview</th>
                    </tr>
                  </thead>
                  <tbody>
                    {myPayslips.map((p) => (
                      <tr key={p.id} className="border-b border-border/40">
                        <td className="p-3">{p.period}</td>
                        <td className="p-3">
                          <Badge variant={STATUS_TONE[p.run_status] || 'secondary'}>
                            {(p.run_status || '—').replace(/_/g, ' ')}
                          </Badge>
                        </td>
                        <td className="p-3">{formatCurrency(p.gross_pay)}</td>
                        <td className="p-3">{formatCurrency(p.net_pay)}</td>
                        <td className="p-3">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busyId === `pdf-${p.id}`}
                            onClick={() => previewPdf(p, true)}
                          >
                            {busyId === `pdf-${p.id}` ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <Eye className="h-4 w-4" />
                            )}
                            Preview
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      ) : null}

      <Dialog
        open={Boolean(pdfPreview)}
        onOpenChange={(open) => {
          if (!open) closePdfPreview();
        }}
      >
        <DialogContent className="flex max-h-[92vh] w-[min(960px,96vw)] max-w-none flex-col gap-3 overflow-hidden sm:max-w-none">
          <DialogHeader>
            <DialogTitle>{pdfPreview?.title || 'Payslip preview'}</DialogTitle>
            <DialogDescription>
              {pdfPreview?.subtitle
                ? `${pdfPreview.subtitle}. Generated on request — not stored on the server.`
                : 'Generated on request — not stored on the server.'}
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-[60vh] flex-1 overflow-hidden rounded-md border border-border/60 bg-muted/20">
            {pdfPreview?.url ? (
              <iframe
                title={pdfPreview.filename || 'Payslip PDF'}
                src={pdfPreview.url}
                className="h-[min(70vh,720px)] w-full border-0"
              />
            ) : null}
          </div>
          <DialogFooter className="gap-2 sm:justify-between">
            <p className="text-xs text-muted-foreground self-center truncate max-w-[50%]">
              {pdfPreview?.filename}
            </p>
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={closePdfPreview}>
                Close
              </Button>
              <Button type="button" onClick={downloadPreviewPdf}>
                <Download className="h-4 w-4" />
                Download
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}
