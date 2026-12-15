import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  AlertTriangle,
  BatteryCharging,
  Activity,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import {
  auth,
  authFetch,
  logOut,
  signInWithGoogle,
} from './lib/firebase.ts';
import {
  classifyLmpSignal,
  RETENTION_OPTIONS,
  TIMEFRAME_OPTIONS,
  type ChartPointDto,
  type HubSummaryDto,
  type LmpIntervalDto,
  type SyncMetaDto,
  type UserPreferencesDto,
  type WatchlistNodeDto,
} from './shared/pjm.ts';
import { LmpTelemetryChart } from './components/LmpTelemetryChart.tsx';
import { HubMatrixView } from './components/HubMatrixView.tsx';

type ActiveView = 'monitor' | 'matrix' | 'alerts';
type LedgerTab = 'feed' | 'breaches';
type AlertFilter = 'all' | 'charge' | 'spike';

export default function App() {
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [activeView, setActiveView] = useState<ActiveView>('monitor');
  const [ledgerTab, setLedgerTab] = useState<LedgerTab>('feed');
  const [alertFilter, setAlertFilter] = useState<AlertFilter>('all');

  const [watchlist, setWatchlist] = useState<WatchlistNodeDto[]>([]);
  const [preferences, setPreferences] = useState<UserPreferencesDto>({
    chargeBelowPrice: 20,
    spikeAbovePrice: 85,
    retentionDays: 14,
    autoRefreshEnabled: true,
  });

  const [selectedPnodeId, setSelectedPnodeId] = useState<number>(51288);
  const [selectedHours, setSelectedHours] = useState<number>(6);

  const [chartSeries, setChartSeries] = useState<ChartPointDto[]>([]);
  const [recentIntervals, setRecentIntervals] = useState<LmpIntervalDto[]>([]);
  const [syncMeta, setSyncMeta] = useState<SyncMetaDto | null>(null);
  const [lmpLoading, setLmpLoading] = useState(false);
  const [lmpError, setLmpError] = useState<string | null>(null);

  const [matrixSummaries, setMatrixSummaries] = useState<HubSummaryDto[]>([]);
  const [matrixLoading, setMatrixLoading] = useState(false);

  const [customPnodeInput, setCustomPnodeInput] = useState('');
  const [customLabelInput, setCustomLabelInput] = useState('');
  const [pnodeSubmitting, setPnodeSubmitting] = useState(false);
  const [pnodeError, setPnodeError] = useState<string | null>(null);

  const [draftCharge, setDraftCharge] = useState<number>(20);
  const [draftSpike, setDraftSpike] = useState<number>(85);
  const [prefSaving, setPrefSaving] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setAuthUser(user);
      setAuthReady(true);
    });
    return () => unsub();
  }, []);

  const loadBootstrap = useCallback(async () => {
    try {
      const res = await authFetch('/api/bootstrap');
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || 'Failed to load workspace');
      }
      const data = await res.json();
      setPreferences(data.preferences);
      setDraftCharge(data.preferences.chargeBelowPrice);
      setDraftSpike(data.preferences.spikeAbovePrice);
      setWatchlist(data.watchlist);
      if (data.watchlist.length > 0) {
        setSelectedPnodeId((prev) =>
          data.watchlist.some((n: WatchlistNodeDto) => n.pnodeId === prev)
            ? prev
            : data.watchlist[0].pnodeId,
        );
      }
    } catch (err) {
      setLmpError(
        err instanceof Error ? err.message : 'Unable to load workspace.',
      );
    }
  }, []);

  const fetchNodeTelemetry = useCallback(
    async (pnodeId: number, hours: number, force = false) => {
      setLmpLoading(true);
      setLmpError(null);
      try {
        const res = await authFetch(
          `/api/pjm/lmp?pnodeId=${pnodeId}&hours=${hours}&force=${force}`,
        );
        const body = await res.json();
        if (!res.ok) {
          throw new Error(body.error || 'Failed to fetch PJM pricing');
        }
        setChartSeries(body.chartSeries ?? []);
        setRecentIntervals(body.recentIntervals ?? []);
        setSyncMeta(body.syncMeta ?? null);
      } catch (err) {
        setLmpError(
          err instanceof Error ? err.message : 'Failed to load pricing data.',
        );
      } finally {
        setLmpLoading(false);
      }
    },
    [],
  );

  const fetchMatrix = useCallback(async () => {
    setMatrixLoading(true);
    try {
      const res = await authFetch('/api/pjm/matrix');
      const body = await res.json();
      if (!res.ok) {
        throw new Error(body.error || 'Failed to load hub matrix');
      }
      setMatrixSummaries(body.summaries ?? []);
    } catch (err) {
      setLmpError(
        err instanceof Error ? err.message : 'Failed to load hub matrix.',
      );
    } finally {
      setMatrixLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!authUser) return;
    void loadBootstrap();
  }, [authUser, loadBootstrap]);

  useEffect(() => {
    if (!authUser) return;
    void fetchNodeTelemetry(selectedPnodeId, selectedHours, false);
  }, [authUser, selectedPnodeId, selectedHours, fetchNodeTelemetry]);

  useEffect(() => {
    if (!authUser || activeView !== 'matrix') return;
    void fetchMatrix();
  }, [authUser, activeView, fetchMatrix]);

  // 60-second auto-refresh when enabled
  useEffect(() => {
    if (!authUser || !preferences.autoRefreshEnabled) return;
    const timer = window.setInterval(() => {
      if (activeView === 'matrix') {
        void fetchMatrix();
      } else {
        void fetchNodeTelemetry(selectedPnodeId, selectedHours, false);
      }
    }, 60 * 1000);
    return () => window.clearInterval(timer);
  }, [
    authUser,
    preferences.autoRefreshEnabled,
    activeView,
    selectedPnodeId,
    selectedHours,
    fetchMatrix,
    fetchNodeTelemetry,
  ]);

  const savePreferencesPatch = async (patch: Partial<UserPreferencesDto>) => {
    setPrefSaving(true);
    try {
      const res = await authFetch('/api/preferences', {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      const body = await res.json();
      if (!res.ok) {
        throw new Error(body.error || 'Failed to save settings');
      }
      setPreferences(body.preferences);
      setDraftCharge(body.preferences.chargeBelowPrice);
      setDraftSpike(body.preferences.spikeAbovePrice);
    } catch (err) {
      setLmpError(
        err instanceof Error ? err.message : 'Could not update settings.',
      );
    } finally {
      setPrefSaving(false);
    }
  };

  const handleApplyThresholds = (e: React.FormEvent) => {
    e.preventDefault();
    if (draftCharge >= draftSpike) {
      setLmpError('Charge threshold must be lower than spike alert threshold.');
      return;
    }
    void savePreferencesPatch({
      chargeBelowPrice: draftCharge,
      spikeAbovePrice: draftSpike,
    });
  };

  const handleAddCustomNode = async (e: React.FormEvent) => {
    e.preventDefault();
    setPnodeError(null);
    const trimmed = customPnodeInput.trim();
    if (!/^\d{1,9}$/.test(trimmed)) {
      setPnodeError('Enter a numeric PJM Pnode ID (1–9 digits).');
      return;
    }

    setPnodeSubmitting(true);
    try {
      const res = await authFetch('/api/watchlist', {
        method: 'POST',
        body: JSON.stringify({
          pnodeId: Number(trimmed),
          label: customLabelInput.trim(),
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        throw new Error(body.error || 'Failed to add Pnode ID');
      }
      setWatchlist(body.watchlist);
      setSelectedPnodeId(Number(trimmed));
      setCustomPnodeInput('');
      setCustomLabelInput('');
      setActiveView('monitor');
    } catch (err) {
      setPnodeError(
        err instanceof Error ? err.message : 'Unable to lookup Pnode ID.',
      );
    } finally {
      setPnodeSubmitting(false);
    }
  };

  const handleRemoveNode = async (
    e: React.MouseEvent,
    pnodeId: number,
  ) => {
    e.stopPropagation();
    try {
      const res = await authFetch(`/api/watchlist/${pnodeId}`, {
        method: 'DELETE',
      });
      const body = await res.json();
      if (!res.ok) {
        throw new Error(body.error || 'Failed to remove node');
      }
      setWatchlist(body.watchlist);
      if (selectedPnodeId === pnodeId && body.watchlist.length > 0) {
        setSelectedPnodeId(body.watchlist[0].pnodeId);
      }
    } catch (err) {
      setLmpError(
        err instanceof Error ? err.message : 'Could not remove node.',
      );
    }
  };

  const handleExportCsv = async () => {
    if (!authUser) return;
    setExportingCsv(true);
    try {
      const res = await authFetch(
        `/api/pjm/export?pnodeId=${selectedPnodeId}&hours=${selectedHours}`,
      );
      const body = await res.json();
      if (!res.ok) {
        throw new Error(body.error || 'Failed to export intervals');
      }
      const rows: LmpIntervalDto[] = body.intervals ?? [];
      const header = [
        'datetime_beginning_ept',
        'datetime_beginning_utc',
        'pnode_id',
        'pnode_name',
        'zone',
        'total_lmp_rt',
        'system_energy_price_rt',
        'congestion_price_rt',
        'marginal_loss_price_rt',
        'dispatch_signal',
        'data_source',
      ].join(',');

      const lines = rows.map((r) =>
        [
          `"${r.datetimeBeginningEpt}"`,
          `"${r.datetimeBeginningUtc}"`,
          r.pnodeId,
          `"${r.pnodeName.replace(/"/g, '""')}"`,
          `"${r.zone.replace(/"/g, '""')}"`,
          r.totalLmpRt.toFixed(2),
          r.systemEnergyPriceRt.toFixed(2),
          r.congestionPriceRt.toFixed(2),
          r.marginalLossPriceRt.toFixed(2),
          `"${classifyLmpSignal(
            r.totalLmpRt,
            draftCharge,
            draftSpike,
          )}"`,
          r.dataSource,
        ].join(','),
      );

      const blob = new Blob([[header, ...lines].join('\n')], {
        type: 'text/csv;charset=utf-8;',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `pjm_lmp_${selectedPnodeId}_${selectedHours}h.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (err) {
      setLmpError(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setExportingCsv(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Google sign-in failed.',
      );
    }
  };

  const latestInterval =
    recentIntervals[recentIntervals.length - 1] ?? null;
  const previousInterval =
    recentIntervals.length >= 2
      ? recentIntervals[recentIntervals.length - 2]
      : null;

  const fiveMinDelta =
    latestInterval && previousInterval
      ? Math.round(
          (latestInterval.totalLmpRt - previousInterval.totalLmpRt) * 100,
        ) / 100
      : null;

  const activeSignal = latestInterval
    ? classifyLmpSignal(latestInterval.totalLmpRt, draftCharge, draftSpike)
    : 'NORMAL HOLD';

  const windowStats = useMemo(() => {
    if (chartSeries.length === 0) {
      return { high: null, low: null, avg: null };
    }
    let high = -Infinity;
    let low = Infinity;
    let sum = 0;
    for (const pt of chartSeries) {
      if (pt.maxLmpRt > high) high = pt.maxLmpRt;
      if (pt.minLmpRt < low) low = pt.minLmpRt;
      sum += pt.totalLmpRt;
    }
    return {
      high,
      low,
      avg: Math.round((sum / chartSeries.length) * 100) / 100,
    };
  }, [chartSeries]);

  const breachRows = useMemo(() => {
    return [...recentIntervals]
      .reverse()
      .filter((row) => {
        const sig = classifyLmpSignal(row.totalLmpRt, draftCharge, draftSpike);
        if (alertFilter === 'charge') return sig === 'CHARGE WINDOW';
        if (alertFilter === 'spike') return sig === 'PRICE SPIKE';
        return sig !== 'NORMAL HOLD';
      });
  }, [recentIntervals, draftCharge, draftSpike, alertFilter]);

  const chargeBreachCount = useMemo(
    () =>
      recentIntervals.filter(
        (r) =>
          classifyLmpSignal(r.totalLmpRt, draftCharge, draftSpike) ===
          'CHARGE WINDOW',
      ).length,
    [recentIntervals, draftCharge, draftSpike],
  );

  const spikeBreachCount = useMemo(
    () =>
      recentIntervals.filter(
        (r) =>
          classifyLmpSignal(r.totalLmpRt, draftCharge, draftSpike) ===
          'PRICE SPIKE',
      ).length,
    [recentIntervals, draftCharge, draftSpike],
  );

  const activeNodeInfo = watchlist.find((w) => w.pnodeId === selectedPnodeId);
  const availableTimeframes = TIMEFRAME_OPTIONS.filter(
    (tf) => tf.hours <= preferences.retentionDays * 24,
  );

  return (
    <div className="min-h-screen bg-[#07090E] text-slate-100 flex flex-col">
      {/* Strict 3-Zone Top Bar */}
      <header className="h-14 border-b border-slate-800/90 bg-[#07090E]/95 backdrop-blur sticky top-0 z-30 px-6 flex items-center justify-between gap-8">
        {/* Zone 1: Single-line Wordmark */}
        <a
          href="#top"
          onClick={(e) => {
            e.preventDefault();
            setActiveView('monitor');
          }}
          className="text-base font-semibold tracking-tight text-slate-100 whitespace-nowrap shrink-0 font-display"
        >
          PJM GridPulse
        </a>

        {/* Zone 2: Concise single-line navigation */}
        {authUser ? (
          <nav className="hidden md:flex items-center gap-7 text-sm font-medium">
            <button
              type="button"
              onClick={() => setActiveView('monitor')}
              className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeView === 'monitor'
                  ? 'border-cyan-400 text-slate-100'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              Live Monitor
            </button>
            <button
              type="button"
              onClick={() => setActiveView('matrix')}
              className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeView === 'matrix'
                  ? 'border-cyan-400 text-slate-100'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              Hub Matrix
            </button>
            <button
              type="button"
              onClick={() => setActiveView('alerts')}
              className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeView === 'alerts'
                  ? 'border-cyan-400 text-slate-100'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              Alert Log
            </button>
          </nav>
        ) : (
          <div />
        )}

        {/* Zone 3: Single Primary Action */}
        <div className="shrink-0">
          {authUser ? (
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={exportingCsv}
              className="px-4 py-1.5 text-xs font-medium rounded-md bg-cyan-500 text-slate-950 hover:bg-cyan-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              {exportingCsv ? 'Exporting...' : 'Export CSV'}
            </button>
          ) : (
            <button
              type="button"
              onClick={handleGoogleSignIn}
              className="px-4 py-1.5 text-xs font-medium rounded-md bg-cyan-500 text-slate-950 hover:bg-cyan-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Sign In
            </button>
          )}
        </div>
      </header>

      {/* Main Content */}
      {!authReady ? (
        <main className="flex-1 flex items-center justify-center p-8">
          <div className="text-sm text-slate-400">Loading workspace...</div>
        </main>
      ) : !authUser ? (
        <main className="flex-1 flex items-center justify-center p-6">
          <div className="w-full max-w-lg bg-[#0E131D] border border-slate-800 rounded-lg p-8">
            <h1 className="text-2xl font-semibold text-slate-100 tracking-tight">
              PJM Real-Time Pricing &amp; Battery Dispatch Console
            </h1>
            <p className="mt-3 text-sm text-slate-400 leading-relaxed">
              Sign in with Google to track 5-minute PJM Locational Marginal
              Prices across major trading hubs, retain multi-day pricing history
              in PostgreSQL, and calibrate low-price battery charging and price
              spike thresholds.
            </p>
            <div className="mt-5 pt-5 border-t border-slate-800/80 grid grid-cols-3 gap-4 text-xs text-slate-400">
              <div>
                <div className="font-mono text-slate-200 font-medium">
                  5-Min LMP
                </div>
                <div className="mt-0.5">Energy, congestion &amp; loss</div>
              </div>
              <div>
                <div className="font-mono text-slate-200 font-medium">
                  7–90d History
                </div>
                <div className="mt-0.5">Rate-limit-safe retention</div>
              </div>
              <div>
                <div className="font-mono text-slate-200 font-medium">
                  Alert Bands
                </div>
                <div className="mt-0.5">Charge &amp; spike boundaries</div>
              </div>
            </div>

            {authError && (
              <div className="mt-4 p-3 rounded border border-rose-500/40 bg-rose-500/10 text-xs text-rose-300">
                {authError}
              </div>
            )}

            <button
              type="button"
              onClick={handleGoogleSignIn}
              className="mt-6 w-full py-2.5 px-4 rounded-md bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-medium text-sm transition-colors cursor-pointer"
            >
              Sign in with Google
            </button>
          </div>
        </main>
      ) : (
        <div className="flex-1 flex flex-col lg:flex-row">
          {/* Left Control Rail */}
          <aside className="w-full lg:w-[320px] shrink-0 border-b lg:border-b-0 lg:border-r border-slate-800/90 bg-[#0A0E17] flex flex-col justify-between">
            <div className="p-5 space-y-6">
              {/* Mobile View Switcher */}
              <div className="flex md:hidden items-center gap-1 p-1 bg-[#07090E] border border-slate-800 rounded-md">
                {(['monitor', 'matrix', 'alerts'] as const).map((view) => (
                  <button
                    key={view}
                    type="button"
                    onClick={() => setActiveView(view)}
                    className={`flex-1 py-1.5 text-xs font-medium rounded transition-colors cursor-pointer ${
                      activeView === view
                        ? 'bg-slate-800 text-slate-100'
                        : 'text-slate-400'
                    }`}
                  >
                    {view === 'monitor'
                      ? 'Monitor'
                      : view === 'matrix'
                        ? 'Matrix'
                        : 'Alerts'}
                  </button>
                ))}
              </div>

              {/* Section 1: Monitored Hubs & Pnodes */}
              <div>
                <div className="flex items-center justify-between mb-2.5">
                  <h2 className="text-sm font-semibold text-slate-200">
                    Monitored Nodes
                  </h2>
                  <span className="text-xs font-mono tabular-nums text-slate-400">
                    {watchlist.length} pinned
                  </span>
                </div>

                <div className="divide-y divide-slate-800/70 border border-slate-800 rounded-md bg-[#0E131D] overflow-hidden">
                  {watchlist.map((node) => {
                    const isSelected = node.pnodeId === selectedPnodeId;
                    return (
                      <div
                        key={node.pnodeId}
                        onClick={() => {
                          setSelectedPnodeId(node.pnodeId);
                          if (activeView === 'matrix') {
                            setActiveView('monitor');
                          }
                        }}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedPnodeId(node.pnodeId);
                            if (activeView === 'matrix') {
                              setActiveView('monitor');
                            }
                          }
                        }}
                        className={`flex items-center justify-between gap-2 px-3 py-2.5 cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-cyan-500/10 text-cyan-200'
                            : 'hover:bg-[#141B29] text-slate-300'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-medium truncate">
                            {node.pnodeName}
                          </div>
                          <div className="text-[11px] font-mono tabular-nums text-slate-400 truncate">
                            {node.pnodeId} · {node.regionLabel}
                          </div>
                        </div>
                        {!node.isDefaultHub && watchlist.length > 1 && (
                          <button
                            type="button"
                            onClick={(e) => handleRemoveNode(e, node.pnodeId)}
                            aria-label={`Remove ${node.pnodeName}`}
                            className="p-1 text-slate-500 hover:text-rose-400 transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Custom Pnode Lookup Form */}
                <form
                  onSubmit={handleAddCustomNode}
                  className="mt-3 space-y-2"
                >
                  <div className="flex gap-1.5">
                    <div className="relative flex-1">
                      <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        inputMode="numeric"
                        value={customPnodeInput}
                        onChange={(e) => setCustomPnodeInput(e.target.value)}
                        placeholder="Custom Pnode ID"
                        className="w-full pl-8 pr-2.5 py-1.5 text-xs font-mono bg-[#07090E] border border-slate-800 rounded text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={pnodeSubmitting}
                      className="px-3 py-1.5 text-xs font-medium rounded bg-[#151C2B] hover:bg-slate-800 border border-slate-700 text-slate-200 inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add
                    </button>
                  </div>
                  <input
                    type="text"
                    value={customLabelInput}
                    onChange={(e) => setCustomLabelInput(e.target.value)}
                    placeholder="Optional label (e.g. Substation A)"
                    className="w-full px-2.5 py-1.5 text-xs bg-[#07090E] border border-slate-800 rounded text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
                  />
                  {pnodeError && (
                    <div className="text-xs text-rose-400">{pnodeError}</div>
                  )}
                </form>
              </div>

              {/* Section 2: Threshold Calibration */}
              <form
                onSubmit={handleApplyThresholds}
                className="pt-5 border-t border-slate-800/80 space-y-4"
              >
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-slate-200">
                    Dispatch Thresholds
                  </h2>
                  <button
                    type="submit"
                    disabled={prefSaving}
                    className="text-xs font-medium text-cyan-400 hover:text-cyan-300 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {prefSaving ? 'Saving...' : 'Save Bands'}
                  </button>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <label
                      htmlFor="charge-input"
                      className="text-emerald-400 font-medium"
                    >
                      Charge Below ($/MWh)
                    </label>
                    <input
                      id="charge-input"
                      type="number"
                      step="1"
                      value={draftCharge}
                      onChange={(e) => setDraftCharge(Number(e.target.value))}
                      className="w-20 px-2 py-1 text-right text-xs font-mono tabular-nums bg-[#07090E] border border-slate-800 rounded text-slate-100 focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                  <input
                    type="range"
                    min={-50}
                    max={80}
                    step={1}
                    value={draftCharge}
                    onChange={(e) => setDraftCharge(Number(e.target.value))}
                    className="w-full accent-emerald-500 cursor-pointer"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <label
                      htmlFor="spike-input"
                      className="text-rose-400 font-medium"
                    >
                      Spike Alert Above ($/MWh)
                    </label>
                    <input
                      id="spike-input"
                      type="number"
                      step="1"
                      value={draftSpike}
                      onChange={(e) => setDraftSpike(Number(e.target.value))}
                      className="w-20 px-2 py-1 text-right text-xs font-mono tabular-nums bg-[#07090E] border border-slate-800 rounded text-slate-100 focus:outline-none focus:border-rose-500"
                    />
                  </div>
                  <input
                    type="range"
                    min={30}
                    max={300}
                    step={5}
                    value={draftSpike}
                    onChange={(e) => setDraftSpike(Number(e.target.value))}
                    className="w-full accent-rose-500 cursor-pointer"
                  />
                </div>
              </form>

              {/* Section 3: Historical Retention & Sync Cadence */}
              <div className="pt-5 border-t border-slate-800/80 space-y-3.5">
                <h2 className="text-sm font-semibold text-slate-200">
                  History &amp; Polling
                </h2>

                <div>
                  <div className="text-xs text-slate-400 mb-1.5">
                    Keep Last X Days
                  </div>
                  <div className="grid grid-cols-4 gap-1 p-1 bg-[#07090E] border border-slate-800 rounded-md">
                    {RETENTION_OPTIONS.map((days) => (
                      <button
                        key={days}
                        type="button"
                        onClick={() => {
                          if (selectedHours > days * 24) {
                            setSelectedHours(days * 24);
                          }
                          void savePreferencesPatch({ retentionDays: days });
                        }}
                        className={`py-1 text-xs font-mono tabular-nums rounded transition-colors cursor-pointer ${
                          preferences.retentionDays === days
                            ? 'bg-slate-800 text-cyan-300 font-medium'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {days}d
                      </button>
                    ))}
                  </div>
                </div>

                <label className="flex items-center justify-between gap-3 text-xs text-slate-300 cursor-pointer">
                  <span>Auto-refresh (60s)</span>
                  <input
                    type="checkbox"
                    checked={preferences.autoRefreshEnabled}
                    onChange={(e) =>
                      void savePreferencesPatch({
                        autoRefreshEnabled: e.target.checked,
                      })
                    }
                    className="h-4 w-4 accent-cyan-500 rounded cursor-pointer"
                  />
                </label>
              </div>
            </div>

            {/* Rail Footer: Operator Account */}
            <div className="px-5 py-3.5 border-t border-slate-800/80 flex items-center justify-between gap-2 text-xs">
              <span className="text-slate-400 truncate">
                {authUser.email}
              </span>
              <button
                type="button"
                onClick={() => void logOut()}
                className="text-slate-400 hover:text-slate-100 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Sign out
              </button>
            </div>
          </aside>

          {/* Main Workspace Viewport */}
          <main className="flex-1 min-w-0 p-6 lg:p-8 max-w-[1440px]">
            {lmpError && (
              <div className="mb-5 px-4 py-3 rounded-md border border-rose-500/40 bg-rose-500/10 flex items-center justify-between gap-4 text-xs text-rose-200">
                <span>{lmpError}</span>
                <button
                  type="button"
                  onClick={() => {
                    setLmpError(null);
                    void fetchNodeTelemetry(selectedPnodeId, selectedHours, false);
                  }}
                  className="font-medium text-rose-100 underline whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Retry
                </button>
              </div>
            )}

            {activeView === 'matrix' ? (
              <HubMatrixView
                summaries={matrixSummaries}
                loading={matrixLoading}
                chargeBelowPrice={draftCharge}
                spikeAbovePrice={draftSpike}
                onSelectHub={(pnodeId) => {
                  setSelectedPnodeId(pnodeId);
                  setActiveView('monitor');
                }}
                onRefresh={() => void fetchMatrix()}
              />
            ) : (
              <div className="space-y-6">
                {/* Node Header & Controls */}
                <div className="flex flex-wrap items-end justify-between gap-4">
                  <div className="min-w-0">
                    <h1 className="text-2xl font-semibold text-slate-100 tracking-tight truncate">
                      {syncMeta?.pnodeName ??
                        activeNodeInfo?.pnodeName ??
                        `PNODE ${selectedPnodeId}`}
                    </h1>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400 font-mono tabular-nums">
                      <span>Node {selectedPnodeId}</span>
                      <span aria-hidden="true">·</span>
                      <span>{syncMeta?.zone ?? 'PJM-RTO'}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {syncMeta?.dataSource === 'live'
                          ? 'Live PJM API'
                          : 'Simulated PJM Feed'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{preferences.retentionDays}-day retention</span>
                      {syncMeta?.latestIntervalUtc && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>
                            Latest {recentIntervals[recentIntervals.length - 1]?.datetimeBeginningEpt} EPT
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    {/* Timeframe Segmented Selector */}
                    <div className="flex items-center gap-0.5 p-1 bg-[#0E131D] border border-slate-800 rounded-md">
                      {availableTimeframes.map((tf) => (
                        <button
                          key={tf.hours}
                          type="button"
                          onClick={() => setSelectedHours(tf.hours)}
                          className={`px-2.5 py-1 text-xs font-mono tabular-nums rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            selectedHours === tf.hours
                              ? 'bg-slate-800 text-cyan-300 font-medium'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {tf.label}
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      onClick={() =>
                        void fetchNodeTelemetry(
                          selectedPnodeId,
                          selectedHours,
                          true,
                        )
                      }
                      disabled={lmpLoading}
                      className="px-3.5 py-1.5 text-xs font-medium rounded-md border border-slate-700 bg-[#0E131D] hover:bg-[#151C2B] text-slate-200 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${lmpLoading ? 'animate-spin' : ''}`}
                      />
                      Sync Now
                    </button>
                  </div>
                </div>

                {/* 4-Column KPI & Signal Strip (Single-level hairline grid) */}
                <section
                  aria-label="Current pricing summary"
                  className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 bg-[#0E131D] border border-slate-800 rounded-lg divide-y sm:divide-y-0 sm:divide-x divide-slate-800/80"
                >
                  {/* KPI 1: Current Total LMP */}
                  <div className="p-5">
                    <div className="text-xs text-slate-400 font-medium">
                      Current Total LMP
                    </div>
                    <div className="mt-2 flex items-baseline gap-2">
                      <span className="text-3xl font-mono font-semibold tabular-nums text-slate-100">
                        {latestInterval
                          ? `$${latestInterval.totalLmpRt.toFixed(2)}`
                          : '—'}
                      </span>
                      <span className="text-xs font-mono text-slate-400">
                        $/MWh
                      </span>
                    </div>
                    <div className="mt-2 text-xs font-mono tabular-nums text-slate-400">
                      {fiveMinDelta !== null
                        ? `${fiveMinDelta >= 0 ? '+' : ''}$${fiveMinDelta.toFixed(2)} vs prior 5m`
                        : 'Awaiting prior interval'}
                    </div>
                  </div>

                  {/* KPI 2: Dispatch Signal */}
                  <div className="p-5">
                    <div className="text-xs text-slate-400 font-medium">
                      Battery Dispatch Signal
                    </div>
                    <div
                      className={`mt-2.5 flex items-center gap-2 text-lg font-semibold ${
                        activeSignal === 'CHARGE WINDOW'
                          ? 'text-emerald-400'
                          : activeSignal === 'PRICE SPIKE'
                            ? 'text-rose-400'
                            : 'text-cyan-300'
                      }`}
                    >
                      {activeSignal === 'CHARGE WINDOW' ? (
                        <BatteryCharging className="w-5 h-5 shrink-0" />
                      ) : activeSignal === 'PRICE SPIKE' ? (
                        <AlertTriangle className="w-5 h-5 shrink-0" />
                      ) : (
                        <Activity className="w-5 h-5 shrink-0" />
                      )}
                      <span>{activeSignal}</span>
                    </div>
                    <div className="mt-2 text-xs font-mono tabular-nums text-slate-400">
                      Charge ≤ ${draftCharge} · Spike ≥ ${draftSpike}
                    </div>
                  </div>

                  {/* KPI 3: Window Range */}
                  <div className="p-5">
                    <div className="text-xs text-slate-400 font-medium">
                      Window Range ({selectedHours >= 24 ? `${selectedHours / 24}D` : `${selectedHours}H`})
                    </div>
                    <div className="mt-2 flex items-baseline gap-2">
                      <span className="text-2xl font-mono font-semibold tabular-nums text-slate-100">
                        {windowStats.avg !== null
                          ? `$${windowStats.avg.toFixed(2)}`
                          : '—'}
                      </span>
                      <span className="text-xs font-mono text-slate-400">
                        avg
                      </span>
                    </div>
                    <div className="mt-2 text-xs font-mono tabular-nums text-slate-400">
                      Low{' '}
                      {windowStats.low !== null
                        ? `$${windowStats.low.toFixed(2)}`
                        : '—'}{' '}
                      · High{' '}
                      {windowStats.high !== null
                        ? `$${windowStats.high.toFixed(2)}`
                        : '—'}
                    </div>
                  </div>

                  {/* KPI 4: LMP Component Split */}
                  <div className="p-5">
                    <div className="text-xs text-slate-400 font-medium">
                      Latest LMP Component Split
                    </div>
                    <div className="mt-2.5 space-y-1 text-xs font-mono tabular-nums">
                      <div className="flex justify-between text-slate-300">
                        <span className="text-slate-400">System Energy</span>
                        <span>
                          {latestInterval
                            ? `$${latestInterval.systemEnergyPriceRt.toFixed(2)}`
                            : '—'}
                        </span>
                      </div>
                      <div className="flex justify-between text-slate-300">
                        <span className="text-slate-400">Congestion</span>
                        <span
                          className={
                            latestInterval &&
                            Math.abs(latestInterval.congestionPriceRt) >= 10
                              ? 'text-amber-300'
                              : ''
                          }
                        >
                          {latestInterval
                            ? `$${latestInterval.congestionPriceRt.toFixed(2)}`
                            : '—'}
                        </span>
                      </div>
                      <div className="flex justify-between text-slate-300">
                        <span className="text-slate-400">Marginal Loss</span>
                        <span>
                          {latestInterval
                            ? `$${latestInterval.marginalLossPriceRt.toFixed(2)}`
                            : '—'}
                        </span>
                      </div>
                    </div>
                  </div>
                </section>

                {/* Primary Chart (shown in Live Monitor view) */}
                {activeView === 'monitor' && (
                  <LmpTelemetryChart
                    points={chartSeries}
                    chargeBelowPrice={draftCharge}
                    spikeAbovePrice={draftSpike}
                    isDownsampled={Boolean(syncMeta?.isDownsampled)}
                    loading={lmpLoading}
                  />
                )}

                {/* Bottom Interval Feed & Threshold Breach Ledger */}
                <section className="bg-[#0E131D] border border-slate-800 rounded-lg overflow-hidden">
                  <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5 border-b border-slate-800/80">
                    <div className="flex items-center gap-2">
                      {activeView === 'monitor' ? (
                        <div className="flex items-center gap-1 p-1 bg-[#07090E] border border-slate-800 rounded-md">
                          <button
                            type="button"
                            onClick={() => setLedgerTab('feed')}
                            className={`px-3 py-1 text-xs font-medium rounded transition-colors cursor-pointer ${
                              ledgerTab === 'feed'
                                ? 'bg-slate-800 text-slate-100'
                                : 'text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            5-Minute Interval Feed
                          </button>
                          <button
                            type="button"
                            onClick={() => setLedgerTab('breaches')}
                            className={`px-3 py-1 text-xs font-medium rounded transition-colors cursor-pointer ${
                              ledgerTab === 'breaches'
                                ? 'bg-slate-800 text-slate-100'
                                : 'text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            Threshold Breaches ({chargeBreachCount + spikeBreachCount})
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-4 text-sm font-medium text-slate-200">
                          <span>Threshold Breach Log</span>
                          <span className="text-xs font-mono tabular-nums text-emerald-400">
                            {chargeBreachCount} Charge
                          </span>
                          <span className="text-xs font-mono tabular-nums text-rose-400">
                            {spikeBreachCount} Spike
                          </span>
                        </div>
                      )}
                    </div>

                    {(activeView === 'alerts' || ledgerTab === 'breaches') && (
                      <div className="flex items-center gap-1 p-1 bg-[#07090E] border border-slate-800 rounded-md">
                        {(
                          [
                            { id: 'all', label: 'All Signals' },
                            { id: 'charge', label: 'Charge Only' },
                            { id: 'spike', label: 'Spikes Only' },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setAlertFilter(opt.id)}
                            className={`px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer ${
                              alertFilter === opt.id
                                ? 'bg-slate-800 text-slate-100'
                                : 'text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="overflow-x-auto max-h-[380px]">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="bg-[#0A0E17] text-slate-400 sticky top-0 border-b border-slate-800">
                        <tr>
                          <th className="py-2.5 px-5 font-medium">
                            Interval Beginning (EPT)
                          </th>
                          <th className="py-2.5 px-4 font-medium text-right">
                            Total LMP
                          </th>
                          <th className="py-2.5 px-4 font-medium text-right">
                            System Energy
                          </th>
                          <th className="py-2.5 px-4 font-medium text-right">
                            Congestion
                          </th>
                          <th className="py-2.5 px-4 font-medium text-right">
                            Marginal Loss
                          </th>
                          <th className="py-2.5 px-5 font-medium text-right">
                            Dispatch Signal
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60 font-mono tabular-nums">
                        {(activeView === 'alerts' || ledgerTab === 'breaches'
                          ? breachRows
                          : [...recentIntervals].reverse().slice(0, 72)
                        ).map((row) => {
                          const sig = classifyLmpSignal(
                            row.totalLmpRt,
                            draftCharge,
                            draftSpike,
                          );
                          return (
                            <tr
                              key={row.datetimeBeginningUtc}
                              className="hover:bg-[#141B29] transition-colors"
                            >
                              <td className="py-2.5 px-5 text-slate-300">
                                {row.datetimeBeginningEpt}
                              </td>
                              <td className="py-2.5 px-4 text-right font-semibold text-slate-100">
                                ${row.totalLmpRt.toFixed(2)}
                              </td>
                              <td className="py-2.5 px-4 text-right text-slate-400">
                                ${row.systemEnergyPriceRt.toFixed(2)}
                              </td>
                              <td className="py-2.5 px-4 text-right text-slate-400">
                                ${row.congestionPriceRt.toFixed(2)}
                              </td>
                              <td className="py-2.5 px-4 text-right text-slate-400">
                                ${row.marginalLossPriceRt.toFixed(2)}
                              </td>
                              <td className="py-2.5 px-5 text-right font-sans font-medium">
                                <span
                                  className={
                                    sig === 'CHARGE WINDOW'
                                      ? 'text-emerald-400'
                                      : sig === 'PRICE SPIKE'
                                        ? 'text-rose-400'
                                        : 'text-slate-400'
                                  }
                                >
                                  {sig}
                                </span>
                              </td>
                            </tr>
                          );
                        })}

                        {(activeView === 'alerts' || ledgerTab === 'breaches') &&
                          breachRows.length === 0 && (
                            <tr>
                              <td
                                colSpan={6}
                                className="py-8 px-5 text-center font-sans text-slate-400"
                              >
                                No intervals crossed the configured Charge (${draftCharge}) or Spike (${draftSpike}) thresholds in the loaded window.
                              </td>
                            </tr>
                          )}
                      </tbody>
                    </table>
                  </div>
                </section>
              </div>
            )}
          </main>
        </div>
      )}
    </div>
  );
}
