import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  ChevronDown,
  Loader2,
  ShieldCheck,
  Sparkles,
  AlertTriangle,
  Layers,
  Search,
  X,
} from 'lucide-react';
import { modulesAPI, moduleFeaturesAPI } from '../../services/api';
import { toast } from '../../utils/toast';
import { isAdminOrSuperAdminFromStorage } from '../../utils/navAccess';
import { PageShell, PageHeader, PageLoading } from '../page';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Switch } from '../ui/switch';
import { Separator } from '../ui/separator';
import { Input } from '../ui/input';
import { cn } from '../../lib/cn';
import { MODULE_ICONS, getFeatureTip } from './moduleSettingsConfig';
import { MODULE_PRESETS } from '../../utils/modulePresets';
import CommitConfirm from '../Shared/CommitConfirm';
import { moduleToggleRows, presetApplyRows, featureToggleRows } from '../../utils/formCommitSummary';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { filterModuleCatalog, normalizeNavQuery } from '../../utils/navSearch';

const MODULE_SEARCH_DEBOUNCE_MS = 150;

function syncModulesCache(data) {
  if (!data) return;
  const copy = { ...data };
  delete copy.catalog;
  localStorage.setItem('enabled_modules', JSON.stringify(copy));
  window.dispatchEvent(new CustomEvent('moduleSettingsUpdated', { detail: copy }));
}

const ModuleSettings = () => {
  const [catalog, setCatalog] = useState([]);
  const [presets, setPresets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState({});
  const [expanded, setExpanded] = useState({});
  const [applyingPreset, setApplyingPreset] = useState(null);
  const [pendingCommit, setPendingCommit] = useState(null);
  const [moduleQuery, setModuleQuery] = useState('');
  const debouncedModuleQuery = useDebouncedValue(moduleQuery, MODULE_SEARCH_DEBOUNCE_MS);

  const canConfigure = isAdminOrSuperAdminFromStorage();

  // In-memory filter only — catalog already loaded; empty query keeps same ref.
  const displayCatalog = useMemo(
    () => filterModuleCatalog(catalog, debouncedModuleQuery),
    [catalog, debouncedModuleQuery]
  );
  const moduleSearchActive = Boolean(normalizeNavQuery(debouncedModuleQuery));

  const loadModules = useCallback(async () => {
    setLoading(true);
    try {
      const response = await modulesAPI.list();
      const data = response.data || {};
      setCatalog(Array.isArray(data.catalog) ? data.catalog : []);
      setPresets(data._meta?.presets?.length ? data._meta.presets : MODULE_PRESETS);
      const initialExpanded = {};
      (data.catalog || []).forEach((domain) => {
        (domain.modules || []).forEach((mod) => {
          initialExpanded[mod.id] = mod.is_enabled;
        });
      });
      setExpanded(initialExpanded);
      syncModulesCache(data);
    } catch (error) {
      toast.error('Failed to load module settings');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadModules();
  }, [loadModules]);

  const handleApplyPreset = (presetId) => {
    if (!canConfigure) {
      toast.error('Only Admin or Super Admin can apply presets');
      return;
    }
    const preset = presets.find((item) => item.id === presetId) || { id: presetId };
    setPendingCommit({ type: 'preset', preset });
  };

  const applyPreset = async (presetId) => {
    setApplyingPreset(presetId);
    try {
      const response = await modulesAPI.applyPreset(presetId);
      setCatalog(response.data?.catalog || []);
      syncModulesCache(response.data);
      toast.success('Preset applied — navigation will reflect changes');
      await loadModules();
    } catch (error) {
      toast.error(error.response?.data?.error || 'Failed to apply preset');
    } finally {
      setApplyingPreset(null);
    }
  };

  const handleToggleModule = (module) => {
    if (!canConfigure) {
      toast.error('Only Admin or Super Admin can change modules');
      return;
    }
    setPendingCommit({ type: 'module', module });
  };

  const toggleModule = async (module) => {
    setSaving((p) => ({ ...p, [module.id]: true }));
    try {
      const next = !module.is_enabled;
      await modulesAPI.update(module.id, { ...module, is_enabled: next });

      if (!next) {
        const features = Object.values(module.features || {});
        await Promise.all(
          features.filter((f) => f?.id).map((f) => moduleFeaturesAPI.patch(f.id, { is_enabled: false }))
        );
      } else {
        setExpanded((p) => ({ ...p, [module.id]: true }));
      }

      const refreshed = await modulesAPI.list();
      setCatalog(refreshed.data?.catalog || []);
      syncModulesCache(refreshed.data);
      toast.success(`${module.module_name_display} ${next ? 'enabled' : 'disabled'}`);
    } catch (error) {
      toast.error(error.response?.data?.error || 'Update failed');
    } finally {
      setSaving((p) => ({ ...p, [module.id]: false }));
    }
  };

  const handleToggleFeature = async (module, featureKey) => {
    if (!canConfigure) {
      toast.error('Only Admin or Super Admin can change features');
      return;
    }
    if (!module.is_enabled) {
      toast.warning('Enable the module first');
      return;
    }
    const feature = module.features?.[featureKey];
    if (!feature?.id) {
      await loadModules();
      return;
    }
    setPendingCommit({ type: 'feature', module, featureKey, feature });
  };

  const toggleFeature = async (module, featureKey) => {
    const feature = module.features?.[featureKey];
    if (!feature?.id) return;
    setSaving((p) => ({ ...p, [`f-${feature.id}`]: true }));
    try {
      const next = !feature.is_enabled;
      await moduleFeaturesAPI.patch(feature.id, { is_enabled: next });
      const refreshed = await modulesAPI.list();
      setCatalog(refreshed.data?.catalog || []);
      syncModulesCache(refreshed.data);
      toast.success(`${feature.feature_name} ${next ? 'on' : 'off'}`);
    } catch (error) {
      toast.error(error.response?.data?.error || 'Update failed');
    } finally {
      setSaving((p) => ({ ...p, [`f-${feature.id}`]: false }));
    }
  };

  const confirmPending = async () => {
    const pending = pendingCommit;
    if (!pending) return;
    if (pending.type === 'preset') {
      await applyPreset(pending.preset.id);
    } else if (pending.type === 'module') {
      await toggleModule(pending.module);
    } else if (pending.type === 'feature') {
      await toggleFeature(pending.module, pending.featureKey);
    }
    setPendingCommit(null);
  };

  const pendingSubmitting = Boolean(applyingPreset) || Object.values(saving).some(Boolean);
  const pendingTitle =
    pendingCommit?.type === 'preset'
      ? 'Apply this module preset?'
      : pendingCommit?.type === 'feature'
        ? pendingCommit.feature?.is_enabled
          ? 'Turn this feature off?'
          : 'Turn this feature on?'
        : pendingCommit?.module?.is_enabled
          ? 'Disable this module?'
          : 'Enable this module?';
  const pendingRows =
    pendingCommit?.type === 'preset'
      ? presetApplyRows(pendingCommit.preset)
      : pendingCommit?.type === 'feature'
        ? featureToggleRows(pendingCommit.feature, !pendingCommit.feature?.is_enabled)
        : pendingCommit?.module
          ? moduleToggleRows(pendingCommit.module, !pendingCommit.module.is_enabled)
          : [];
  const pendingDanger =
    (pendingCommit?.type === 'module' && pendingCommit.module?.is_enabled) ||
    (pendingCommit?.type === 'feature' && pendingCommit.feature?.is_enabled) ||
    pendingCommit?.type === 'preset';

  const renderModuleCard = (module, { nested = false } = {}) => {
    const Icon = MODULE_ICONS[module.module_name] || Layers;
    const features = Object.entries(module.features || {}).sort(
      ([, a], [, b]) => (a.display_order || 0) - (b.display_order || 0)
    );
    // While searching, keep cards open so feature-name hits are visible.
    const isOpen = Boolean(expanded[module.id]) || moduleSearchActive;
    const enabledFeatures = features.filter(([, f]) => f.is_enabled).length;
    const critical = module.module_name === 'settings';

    return (
      <Card
        key={module.id}
        className={cn(
          'overflow-hidden',
          nested && 'border-dashed bg-muted/10',
          module.is_enabled ? 'border-primary/20 shadow-sm' : 'opacity-90'
        )}
      >
        <CardHeader className="flex flex-row items-start gap-3 space-y-0 pb-3">
          <div
            className={cn(
              'flex h-10 w-10 shrink-0 items-center justify-center rounded-lg',
              module.is_enabled ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'
            )}
          >
            <Icon className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="text-base">{module.module_name_display}</CardTitle>
              {critical && <Badge variant="warning">Critical</Badge>}
              {module.rollup_under && <Badge variant="outline">Legacy</Badge>}
              {!module.is_enabled && <Badge variant="secondary">Off</Badge>}
            </div>
            <CardDescription className="mt-1 line-clamp-2">
              {module.description}
            </CardDescription>
            {features.length > 0 && (
              <p className="mt-1 text-xs text-muted-foreground">
                {enabledFeatures}/{features.length} features on
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {saving[module.id] ? (
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            ) : (
              <Switch
                checked={module.is_enabled}
                disabled={!canConfigure}
                onCheckedChange={() => handleToggleModule(module)}
              />
            )}
            {features.length > 0 && (
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8"
                onClick={() =>
                  setExpanded((p) => ({ ...p, [module.id]: !p[module.id] }))
                }
              >
                <ChevronDown
                  className={cn('h-4 w-4 transition-transform', isOpen && 'rotate-180')}
                />
              </Button>
            )}
          </div>
        </CardHeader>

        {isOpen && features.length > 0 && (
          <>
            <Separator />
            <CardContent className="space-y-3 pt-4">
              {!module.is_enabled && (
                <p className="text-xs text-amber-700 dark:text-amber-200">
                  Enable this module to configure features.
                </p>
              )}
              {features.map(([featureKey, feature]) => (
                <div
                  key={feature.id || featureKey}
                  className="flex items-start justify-between gap-3 rounded-md border bg-muted/20 px-3 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{feature.feature_name}</p>
                    {feature.description && (
                      <p className="text-xs text-muted-foreground">{feature.description}</p>
                    )}
                    <p className="mt-1 text-xs text-muted-foreground/80">
                      {getFeatureTip(module.module_name, featureKey)}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Badge variant={feature.is_enabled ? 'success' : 'outline'} className="text-xs">
                      {feature.is_enabled ? 'On' : 'Off'}
                    </Badge>
                    {saving[`f-${feature.id}`] ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Switch
                        checked={feature.is_enabled}
                        disabled={!canConfigure || !module.is_enabled}
                        onCheckedChange={() => handleToggleFeature(module, featureKey)}
                      />
                    )}
                  </div>
                </div>
              ))}
            </CardContent>
          </>
        )}

        {module.rollup_children?.length > 0 && module.is_enabled && (
          <CardContent className="space-y-2 border-t bg-muted/5 pt-4">
            <p className="text-xs font-medium text-muted-foreground">
              Legacy module rows (prefer features above)
            </p>
            {module.rollup_children.map((child) => renderModuleCard(child, { nested: true }))}
          </CardContent>
        )}
      </Card>
    );
  };

  if (loading) {
    return (
      <PageLoading rows={10} />
    );
  }

  return (
    <PageShell>
        <PageHeader
          title="App modules"
          description="Organize capabilities by business area. Toggles update the menu, APIs, and roles together."
        >
          {canConfigure && (
            <Badge variant="success" className="gap-1">
              <ShieldCheck className="h-3.5 w-3.5" />
              Admin
            </Badge>
          )}
        </PageHeader>

        {!canConfigure && (
          <Card className="border-warning/40 bg-warning/10">
            <CardContent className="flex gap-3 p-4 text-sm">
              <AlertTriangle className="h-5 w-5 shrink-0 text-warning" />
              <p>View-only. Ask an Admin or Super Admin to change modules or apply a preset.</p>
            </CardContent>
          </Card>
        )}

        {canConfigure && presets.length > 0 && !moduleSearchActive ? (
          <Card className="border-primary/25">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <Sparkles className="h-5 w-5 text-primary" />
                Quick setup presets
              </CardTitle>
              <CardDescription>
                Same presets used during installation — one click to match your store type.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 sm:grid-cols-3">
              {presets.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  disabled={!!applyingPreset}
                  onClick={() => handleApplyPreset(preset.id)}
                  className={cn(
                    'rounded-lg border bg-card p-4 text-left transition hover:border-primary/40 hover:bg-primary/5',
                    applyingPreset === preset.id && 'ring-2 ring-primary'
                  )}
                >
                  <p className="font-semibold">{preset.label}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{preset.description}</p>
                  {applyingPreset === preset.id && (
                    <Loader2 className="mt-2 h-4 w-4 animate-spin text-primary" />
                  )}
                </button>
              ))}
            </CardContent>
          </Card>
        ) : null}

        <div className="relative max-w-xl">
          <label className="sr-only" htmlFor="module-settings-search">
            Search modules and features
          </label>
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            id="module-settings-search"
            type="search"
            value={moduleQuery}
            onChange={(e) => setModuleQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && moduleQuery) {
                e.preventDefault();
                setModuleQuery('');
              }
            }}
            placeholder="Search modules or features…"
            className="h-10 pl-8 pr-10"
            autoComplete="off"
            spellCheck={false}
          />
          {moduleQuery ? (
            <button
              type="button"
              className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
              onClick={() => setModuleQuery('')}
              aria-label="Clear module search"
            >
              <X className="h-4 w-4" />
            </button>
          ) : null}
        </div>

        <div className="space-y-10">
          {displayCatalog.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No modules match “{normalizeNavQuery(debouncedModuleQuery)}”.
            </p>
          ) : (
            displayCatalog.map((domain) => (
              <section key={domain.id} className="space-y-3">
                <div>
                  <h2 className="text-lg font-semibold tracking-tight">{domain.label}</h2>
                  <p className="text-sm text-muted-foreground">{domain.description}</p>
                </div>
                <div className="grid gap-3 lg:grid-cols-2">
                  {(domain.modules || []).map((mod) => renderModuleCard(mod))}
                </div>
              </section>
            ))
          )}
        </div>
      <CommitConfirm
        open={!!pendingCommit}
        onOpenChange={(open) => {
          if (!open && !pendingSubmitting) setPendingCommit(null);
        }}
        title={pendingTitle}
        description={
          pendingCommit?.type === 'preset'
            ? 'This will enable and disable modules to match the preset.'
            : pendingCommit?.type === 'module' && pendingCommit.module?.module_name === 'settings' && pendingCommit.module?.is_enabled
              ? 'Disabling Settings locks out configuration until a super admin turns it back on.'
              : 'Review the change, then confirm to apply it.'
        }
        rows={pendingRows}
        submitting={pendingSubmitting}
        confirmText="Confirm & apply"
        variant={pendingDanger ? 'warning' : 'info'}
        onConfirm={confirmPending}
      />
      </PageShell>
  );
};

export default ModuleSettings;
