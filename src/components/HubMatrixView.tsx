import React from 'react';
import { AlertTriangle, ArrowUpRight, BatteryCharging, Activity } from 'lucide-react';
import {
  classifyLmpSignal,
  type HubSummaryDto,
} from '../shared/pjm.ts';

interface HubMatrixViewProps {
  summaries: HubSummaryDto[];
  loading: boolean;
  chargeBelowPrice: number;
  spikeAbovePrice: number;
  onSelectHub: (pnodeId: number) => void;
  onRefresh: () => void;
}

const Sparkline: React.FC<{
  values: number[];
  signalColor: string;
}> = ({ values, signalColor }) => {
  if (values.length < 2) {
    return <div className="h-10 w-full bg-[#0A0E17] rounded" />;
  }

  const w = 220;
  const h = 44;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = Math.max(1, max - min);

  const d = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * w;
      const y = h - 4 - ((v - min) / span) * (h - 8);
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-11 overflow-visible">
      <path
        d={d}
        fill="none"
        stroke={signalColor}
        strokeWidth="1.75"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
};

export const HubMatrixView: React.FC<HubMatrixViewProps> = ({
  summaries,
  loading,
  chargeBelowPrice,
  spikeAbovePrice,
  onSelectHub,
  onRefresh,
}) => {
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-100 tracking-tight">
            PJM Hub Comparison Matrix
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Rolling 2-hour locational spread across all pinned PJM hubs and custom pricing nodes.
          </p>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="px-4 py-2 text-xs font-medium rounded-md border border-slate-700 bg-[#0E131D] text-slate-200 hover:bg-[#151C2B] transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
        >
          {loading ? 'Updating Matrix...' : 'Refresh Matrix'}
        </button>
      </div>

      {loading && summaries.length === 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {[1, 2, 3, 4, 5, 6].map((idx) => (
            <div
              key={idx}
              className="h-52 rounded-lg border border-slate-800 bg-[#0E131D] animate-pulse"
            />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {summaries.map((hub) => {
            const latestPrice = hub.latest?.totalLmpRt ?? null;
            const signal =
              latestPrice !== null
                ? classifyLmpSignal(
                    latestPrice,
                    chargeBelowPrice,
                    spikeAbovePrice,
                  )
                : 'NORMAL HOLD';

            const strokeColor =
              signal === 'CHARGE WINDOW'
                ? '#10B981'
                : signal === 'PRICE SPIKE'
                  ? '#F43F5E'
                  : '#06B6D4';

            return (
              <button
                key={hub.pnodeId}
                type="button"
                onClick={() => onSelectHub(hub.pnodeId)}
                className="text-left bg-[#0E131D] hover:bg-[#131A28] border border-slate-800 hover:border-slate-700 rounded-lg p-5 transition-colors cursor-pointer group"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-base font-semibold text-slate-100 truncate group-hover:text-cyan-300 transition-colors">
                      {hub.pnodeName}
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5 font-mono tabular-nums truncate">
                      Node {hub.pnodeId} · {hub.regionLabel}
                    </div>
                  </div>
                  <ArrowUpRight className="w-4 h-4 text-slate-500 group-hover:text-cyan-300 shrink-0 mt-0.5" />
                </div>

                <div className="mt-4 flex items-baseline justify-between gap-3">
                  <div>
                    <span className="text-2xl font-mono font-semibold tabular-nums text-slate-100">
                      {latestPrice !== null ? `$${latestPrice.toFixed(2)}` : '—'}
                    </span>
                    <span className="text-xs font-mono text-slate-400 ml-1.5">
                      $/MWh
                    </span>
                  </div>

                  <span
                    className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                      signal === 'CHARGE WINDOW'
                        ? 'text-emerald-400'
                        : signal === 'PRICE SPIKE'
                          ? 'text-rose-400'
                          : 'text-cyan-300'
                    }`}
                  >
                    {signal === 'CHARGE WINDOW' ? (
                      <BatteryCharging className="w-3.5 h-3.5" />
                    ) : signal === 'PRICE SPIKE' ? (
                      <AlertTriangle className="w-3.5 h-3.5" />
                    ) : (
                      <Activity className="w-3.5 h-3.5" />
                    )}
                    {signal}
                  </span>
                </div>

                <div className="mt-3">
                  <Sparkline
                    values={hub.sparkline}
                    signalColor={strokeColor}
                  />
                </div>

                <div className="mt-3 pt-3 border-t border-slate-800/80 flex items-center justify-between text-xs font-mono tabular-nums text-slate-400">
                  <span>
                    5m{' '}
                    {hub.deltaFiveMin !== null
                      ? `${hub.deltaFiveMin >= 0 ? '+' : ''}${hub.deltaFiveMin.toFixed(2)}`
                      : '—'}
                  </span>
                  <span>
                    Cong{' '}
                    {hub.latest
                      ? `$${hub.latest.congestionPriceRt.toFixed(2)}`
                      : '—'}
                  </span>
                  <span>
                    2h{' '}
                    {hub.windowLow !== null && hub.windowHigh !== null
                      ? `$${hub.windowLow.toFixed(0)}–$${hub.windowHigh.toFixed(0)}`
                      : '—'}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
