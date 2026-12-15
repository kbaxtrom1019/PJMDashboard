import React, { useMemo, useRef, useState } from 'react';
import {
  classifyLmpSignal,
  type ChartPointDto,
} from '../shared/pjm.ts';

interface LmpTelemetryChartProps {
  points: ChartPointDto[];
  chargeBelowPrice: number;
  spikeAbovePrice: number;
  isDownsampled: boolean;
  loading: boolean;
}

function formatAxisTime(ept: string, spanHours: number): string {
  // ept format: YYYY-MM-DD HH:mm
  const [datePart, timePart] = ept.split(' ');
  if (!datePart || !timePart) return ept;
  if (spanHours > 24) {
    const [, month, day] = datePart.split('-');
    return `${month}/${day} ${timePart}`;
  }
  return timePart;
}

export const LmpTelemetryChart: React.FC<LmpTelemetryChartProps> = ({
  points,
  chargeBelowPrice,
  spikeAbovePrice,
  isDownsampled,
  loading,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [showEnergy, setShowEnergy] = useState(false);
  const [showCongestion, setShowCongestion] = useState(false);
  const [showLoss, setShowLoss] = useState(false);

  const width = 960;
  const height = 360;
  const padLeft = 64;
  const padRight = 72;
  const padTop = 24;
  const padBottom = 38;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const spanHours = useMemo(() => {
    if (points.length < 2) return 6;
    const first = new Date(points[0].datetimeBeginningUtc).getTime();
    const last = new Date(
      points[points.length - 1].datetimeBeginningUtc,
    ).getTime();
    return Math.max(1, (last - first) / (1000 * 60 * 60));
  }, [points]);

  const { yMin, yMax, ticks } = useMemo(() => {
    let minVal = Math.min(chargeBelowPrice - 8, 0);
    let maxVal = Math.max(spikeAbovePrice + 12, 40);

    for (const pt of points) {
      minVal = Math.min(minVal, pt.minLmpRt);
      maxVal = Math.max(maxVal, pt.maxLmpRt);
      if (showEnergy) {
        minVal = Math.min(minVal, pt.systemEnergyPriceRt);
        maxVal = Math.max(maxVal, pt.systemEnergyPriceRt);
      }
      if (showCongestion) {
        minVal = Math.min(minVal, pt.congestionPriceRt);
        maxVal = Math.max(maxVal, pt.congestionPriceRt);
      }
      if (showLoss) {
        minVal = Math.min(minVal, pt.marginalLossPriceRt);
        maxVal = Math.max(maxVal, pt.marginalLossPriceRt);
      }
    }

    const rawSpan = Math.max(20, maxVal - minVal);
    const paddedMin = Math.floor((minVal - rawSpan * 0.06) / 5) * 5;
    const paddedMax = Math.ceil((maxVal + rawSpan * 0.08) / 5) * 5;

    const tickCount = 5;
    const step = (paddedMax - paddedMin) / (tickCount - 1);
    const tickList: number[] = [];
    for (let i = 0; i < tickCount; i++) {
      tickList.push(Math.round(paddedMin + step * i));
    }

    return {
      yMin: paddedMin,
      yMax: paddedMax,
      ticks: tickList,
    };
  }, [
    points,
    chargeBelowPrice,
    spikeAbovePrice,
    showEnergy,
    showCongestion,
    showLoss,
  ]);

  const mapX = (index: number) => {
    if (points.length <= 1) return padLeft + plotW / 2;
    return padLeft + (index / (points.length - 1)) * plotW;
  };

  const mapY = (val: number) => {
    const ratio = (val - yMin) / Math.max(1, yMax - yMin);
    return padTop + plotH - ratio * plotH;
  };

  const clampY = (y: number) => Math.max(padTop, Math.min(padTop + plotH, y));

  const mainPath = useMemo(() => {
    if (points.length === 0) return '';
    return points
      .map((pt, idx) => `${idx === 0 ? 'M' : 'L'}${mapX(idx).toFixed(1)},${mapY(pt.totalLmpRt).toFixed(1)}`)
      .join(' ');
  }, [points, yMin, yMax]);

  const envelopePath = useMemo(() => {
    if (!isDownsampled || points.length < 2) return '';
    const topEdge = points
      .map((pt, idx) => `${idx === 0 ? 'M' : 'L'}${mapX(idx).toFixed(1)},${mapY(pt.maxLmpRt).toFixed(1)}`)
      .join(' ');
    const bottomEdge = [...points]
      .reverse()
      .map((pt, revIdx) => {
        const idx = points.length - 1 - revIdx;
        return `L${mapX(idx).toFixed(1)},${mapY(pt.minLmpRt).toFixed(1)}`;
      })
      .join(' ');
    return `${topEdge} ${bottomEdge} Z`;
  }, [points, isDownsampled, yMin, yMax]);

  const buildComponentPath = (selector: (pt: ChartPointDto) => number) => {
    if (points.length === 0) return '';
    return points
      .map((pt, idx) => `${idx === 0 ? 'M' : 'L'}${mapX(idx).toFixed(1)},${mapY(selector(pt)).toFixed(1)}`)
      .join(' ');
  };

  const energyPath = useMemo(
    () => (showEnergy ? buildComponentPath((p) => p.systemEnergyPriceRt) : ''),
    [points, showEnergy, yMin, yMax],
  );
  const congestionPath = useMemo(
    () => (showCongestion ? buildComponentPath((p) => p.congestionPriceRt) : ''),
    [points, showCongestion, yMin, yMax],
  );
  const lossPath = useMemo(
    () => (showLoss ? buildComponentPath((p) => p.marginalLossPriceRt) : ''),
    [points, showLoss, yMin, yMax],
  );

  const chargeY = clampY(mapY(chargeBelowPrice));
  const spikeY = clampY(mapY(spikeAbovePrice));
  const zeroY = yMin < 0 && yMax > 0 ? mapY(0) : null;

  const activePoint =
    hoverIndex !== null && points[hoverIndex]
      ? points[hoverIndex]
      : points[points.length - 1] ?? null;

  const activeIdx =
    hoverIndex !== null && points[hoverIndex]
      ? hoverIndex
      : points.length - 1;

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!svgRef.current || points.length === 0) return;
    const rect = svgRef.current.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * width;
    const clamped = Math.max(padLeft, Math.min(padLeft + plotW, relX));
    const norm = (clamped - padLeft) / plotW;
    const idx = Math.round(norm * (points.length - 1));
    setHoverIndex(Math.max(0, Math.min(points.length - 1, idx)));
  };

  const xTicks = useMemo(() => {
    if (points.length < 2) return [];
    const count = 6;
    const out: { idx: number; label: string }[] = [];
    for (let i = 0; i < count; i++) {
      const idx = Math.round((i / (count - 1)) * (points.length - 1));
      out.push({
        idx,
        label: formatAxisTime(points[idx].datetimeBeginningEpt, spanHours),
      });
    }
    return out;
  }, [points, spanHours]);

  const activeSignal = activePoint
    ? classifyLmpSignal(
        activePoint.totalLmpRt,
        chargeBelowPrice,
        spikeAbovePrice,
      )
    : null;

  return (
    <section
      aria-label="Real-time LMP telemetry chart"
      className="bg-[#0E131D] border border-slate-800 rounded-lg overflow-hidden"
    >
      {/* Chart Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5 border-b border-slate-800/80">
        <div className="flex flex-wrap items-center gap-4 text-xs">
          <span className="font-medium text-slate-200">
            5-Minute Locational Marginal Price ($/MWh)
          </span>
          {isDownsampled && (
            <span className="text-slate-400">
              Min–max peak envelope preserved
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowEnergy((v) => !v)}
            className={`px-2.5 py-1 text-xs font-medium rounded border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              showEnergy
                ? 'bg-sky-500/15 border-sky-500/50 text-sky-300'
                : 'bg-[#07090E] border-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            System Energy
          </button>
          <button
            type="button"
            onClick={() => setShowCongestion((v) => !v)}
            className={`px-2.5 py-1 text-xs font-medium rounded border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              showCongestion
                ? 'bg-amber-500/15 border-amber-500/50 text-amber-300'
                : 'bg-[#07090E] border-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            Congestion
          </button>
          <button
            type="button"
            onClick={() => setShowLoss((v) => !v)}
            className={`px-2.5 py-1 text-xs font-medium rounded border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              showLoss
                ? 'bg-violet-500/15 border-violet-500/50 text-violet-300'
                : 'bg-[#07090E] border-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            Marginal Loss
          </button>
        </div>
      </div>

      {/* Interactive Crosshair Readout Strip */}
      <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-2.5 bg-[#0A0E17] border-b border-slate-800/70 text-xs font-mono tabular-nums">
        {activePoint ? (
          <>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-300">
              <span className="text-slate-400">
                {activePoint.datetimeBeginningEpt} EPT
              </span>
              <span>
                Total{' '}
                <strong className="text-cyan-300 font-semibold">
                  ${activePoint.totalLmpRt.toFixed(2)}
                </strong>
              </span>
              {isDownsampled && (
                <span className="text-slate-400">
                  Range ${activePoint.minLmpRt.toFixed(2)}–$
                  {activePoint.maxLmpRt.toFixed(2)}
                </span>
              )}
              <span className="text-slate-400">
                Energy ${activePoint.systemEnergyPriceRt.toFixed(2)}
              </span>
              <span className="text-slate-400">
                Congestion ${activePoint.congestionPriceRt.toFixed(2)}
              </span>
              <span className="text-slate-400">
                Loss ${activePoint.marginalLossPriceRt.toFixed(2)}
              </span>
            </div>
            {activeSignal && (
              <span
                className={`font-medium ${
                  activeSignal === 'CHARGE WINDOW'
                    ? 'text-emerald-400'
                    : activeSignal === 'PRICE SPIKE'
                      ? 'text-rose-400'
                      : 'text-slate-400'
                }`}
              >
                {activeSignal}
              </span>
            )}
          </>
        ) : (
          <span className="text-slate-500">
            Waiting for 5-minute interval telemetry
          </span>
        )}
      </div>

      {/* SVG Telemetry Plot */}
      <div className="relative p-4">
        {loading && points.length === 0 ? (
          <div className="h-[340px] w-full animate-pulse bg-[#0B101A] rounded border border-slate-800/60" />
        ) : points.length === 0 ? (
          <div className="h-[340px] flex items-center justify-center text-sm text-slate-400">
            No intervals found for the selected lookback window.
          </div>
        ) : (
          <svg
            ref={svgRef}
            viewBox={`0 0 ${width} ${height}`}
            className="w-full h-auto select-none cursor-crosshair overflow-visible"
            onPointerMove={handlePointerMove}
            onPointerLeave={() => setHoverIndex(null)}
          >
            {/* Shaded Spike Zone (above spikeAbovePrice) */}
            {spikeY > padTop && (
              <rect
                x={padLeft}
                y={padTop}
                width={plotW}
                height={Math.max(0, spikeY - padTop)}
                fill="rgba(244, 63, 94, 0.08)"
              />
            )}

            {/* Shaded Charge Zone (below chargeBelowPrice) */}
            {chargeY < padTop + plotH && (
              <rect
                x={padLeft}
                y={chargeY}
                width={plotW}
                height={Math.max(0, padTop + plotH - chargeY)}
                fill="rgba(16, 185, 129, 0.09)"
              />
            )}

            {/* Horizontal Y-Gridlines */}
            {ticks.map((tickVal) => {
              const y = mapY(tickVal);
              return (
                <g key={tickVal}>
                  <line
                    x1={padLeft}
                    y1={y}
                    x2={padLeft + plotW}
                    y2={y}
                    stroke="#1E293B"
                    strokeWidth="1"
                  />
                  <text
                    x={padLeft - 10}
                    y={y + 4}
                    textAnchor="end"
                    className="fill-slate-400 text-[11px] font-mono"
                  >
                    ${tickVal}
                  </text>
                </g>
              );
            })}

            {/* Zero $/MWh Baseline when negative prices exist */}
            {zeroY !== null && (
              <line
                x1={padLeft}
                y1={zeroY}
                x2={padLeft + plotW}
                y2={zeroY}
                stroke="#475569"
                strokeWidth="1"
                strokeDasharray="2 3"
              />
            )}

            {/* Spike Threshold Reference Line */}
            <line
              x1={padLeft}
              y1={spikeY}
              x2={padLeft + plotW}
              y2={spikeY}
              stroke="#F43F5E"
              strokeWidth="1.25"
              strokeDasharray="5 4"
            />
            <text
              x={padLeft + plotW + 8}
              y={spikeY + 4}
              className="fill-rose-400 text-[11px] font-mono"
            >
              Spike ${spikeAbovePrice}
            </text>

            {/* Charge Threshold Reference Line */}
            <line
              x1={padLeft}
              y1={chargeY}
              x2={padLeft + plotW}
              y2={chargeY}
              stroke="#10B981"
              strokeWidth="1.25"
              strokeDasharray="5 4"
            />
            <text
              x={padLeft + plotW + 8}
              y={chargeY + 4}
              className="fill-emerald-400 text-[11px] font-mono"
            >
              Charge ${chargeBelowPrice}
            </text>

            {/* Multi-day Min/Max Peak Envelope */}
            {envelopePath && (
              <path
                d={envelopePath}
                fill="rgba(6, 182, 212, 0.14)"
                stroke="none"
              />
            )}

            {/* Optional Component Decomposition Overlays */}
            {energyPath && (
              <path
                d={energyPath}
                fill="none"
                stroke="#38BDF8"
                strokeWidth="1.25"
                strokeOpacity="0.7"
              />
            )}
            {congestionPath && (
              <path
                d={congestionPath}
                fill="none"
                stroke="#F59E0B"
                strokeWidth="1.35"
                strokeOpacity="0.85"
              />
            )}
            {lossPath && (
              <path
                d={lossPath}
                fill="none"
                stroke="#A78BFA"
                strokeWidth="1.25"
                strokeOpacity="0.8"
              />
            )}

            {/* Primary Total LMP Line */}
            <path
              d={mainPath}
              fill="none"
              stroke="#06B6D4"
              strokeWidth="2"
              strokeLinejoin="round"
              strokeLinecap="round"
            />

            {/* X-Axis Timestamps */}
            {xTicks.map((t, i) => {
              const x = mapX(t.idx);
              return (
                <text
                  key={`${t.idx}-${i}`}
                  x={x}
                  y={height - 10}
                  textAnchor="middle"
                  className="fill-slate-400 text-[11px] font-mono"
                >
                  {t.label}
                </text>
              );
            })}

            {/* Active Crosshair & Snapped Marker */}
            {activePoint && activeIdx >= 0 && (
              <g>
                <line
                  x1={mapX(activeIdx)}
                  y1={padTop}
                  x2={mapX(activeIdx)}
                  y2={padTop + plotH}
                  stroke="#475569"
                  strokeWidth="1"
                  strokeDasharray="3 3"
                />
                <circle
                  cx={mapX(activeIdx)}
                  cy={mapY(activePoint.totalLmpRt)}
                  r="4.5"
                  fill={
                    activeSignal === 'CHARGE WINDOW'
                      ? '#10B981'
                      : activeSignal === 'PRICE SPIKE'
                        ? '#F43F5E'
                        : '#06B6D4'
                  }
                  stroke="#07090E"
                  strokeWidth="2"
                />
              </g>
            )}
          </svg>
        )}
      </div>
    </section>
  );
};
