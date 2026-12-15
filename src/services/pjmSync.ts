import {
  DEFAULT_PJM_HUBS,
  type ChartPointDto,
  type LmpIntervalDto,
  type SyncMetaDto,
} from '../shared/pjm.ts';
import {
  clearSimulatedIntervalsForNode,
  clearSimulatedIntervalsForNodes,
  getIntervalsSince,
  getNodeSyncState,
  getOldestStoredIntervalUtc,
  getSyncStatesForNodes,
  pruneExpiredIntervals,
  upsertLmpIntervals,
  upsertNodeSyncState,
} from '../db/repository.ts';

const PJM_DAILY_ENDPOINT = 'https://api.pjm.com/api/v1/rt_fivemin_hrl_lmps';
const PJM_UNVERIFIED_ENDPOINT =
  'https://api.pjm.com/api/v1/rt_unverified_fivemin_lmps';
const FRESHNESS_MS = 4.5 * 60 * 1000; // 4.5 minutes
const MANUAL_SYNC_COOLDOWN_MS = 60 * 1000; // 60 seconds to respect PJM 6/min cap

const eptRangeFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const eptIsoDisplayFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function formatPjmRangeDate(date: Date): string {
  const parts = eptRangeFormatter.formatToParts(date);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const hour = map.hour === '24' ? '00' : map.hour;
  return `${map.month}/${map.day}/${map.year} ${hour}:${map.minute}`;
}

export function formatEptLabel(date: Date): string {
  const parts = eptIsoDisplayFormatter.formatToParts(date);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const hour = map.hour === '24' ? '00' : map.hour;
  return `${map.year}-${map.month}-${map.day} ${hour}:${map.minute}`;
}

function getHubMeta(pnodeId: number) {
  return DEFAULT_PJM_HUBS.find((h) => h.pnodeId === pnodeId);
}

function deterministicNoise(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Generates deterministic, realistic 5-minute PJM LMP intervals aligned
 * to exact 5-minute UTC boundaries so repeated polls stay consistent.
 */
export function generateSimulatedPjmIntervals(
  pnodeId: number,
  fromUtc: Date,
  toUtc: Date,
): LmpIntervalDto[] {
  const hub = getHubMeta(pnodeId);
  const pnodeName = hub?.pnodeName ?? `PNODE ${pnodeId}`;
  const zone = hub?.zone ?? 'PJM-RTO';

  const nodeBias = ((pnodeId % 97) - 48) * 0.14;
  const isWindHeavy = pnodeId === 33092311 || pnodeId === 34497127;
  const isCongestedEast =
    pnodeId === 51217 || pnodeId === 4669664 || pnodeId === 35010337;

  const stepMs = 5 * 60 * 1000;
  const startBucket = Math.ceil(fromUtc.getTime() / stepMs) * stepMs;
  const endBucket = Math.floor(toUtc.getTime() / stepMs) * stepMs;

  const results: LmpIntervalDto[] = [];

  for (let ts = startBucket; ts <= endBucket; ts += stepMs) {
    const dt = new Date(ts);
    const eptParts = eptIsoDisplayFormatter.formatToParts(dt);
    const partMap = Object.fromEntries(eptParts.map((p) => [p.type, p.value]));
    const eptHour = Number(partMap.hour === '24' ? '0' : partMap.hour);
    const eptMin = Number(partMap.minute);
    const hourDecimal = eptHour + eptMin / 60;

    const bucketIndex = Math.floor(ts / stepMs);
    const dayIndex = Math.floor(ts / (24 * 60 * 60 * 1000));
    const n1 = deterministicNoise(bucketIndex + pnodeId * 0.13);
    const n2 = deterministicNoise(bucketIndex * 0.5 + pnodeId * 0.37);
    const dayWeatherFactor = 0.85 + deterministicNoise(dayIndex + 19) * 0.45;

    const morningRamp = 14 * Math.exp(-Math.pow((hourDecimal - 8.2) / 1.9, 2));
    const middaySolarDip =
      -13.5 * Math.exp(-Math.pow((hourDecimal - 13.0) / 2.3, 2));
    const eveningPeak = 31 * Math.exp(-Math.pow((hourDecimal - 18.6) / 2.1, 2));
    const overnightTrough =
      -8 * Math.exp(-Math.pow((hourDecimal - 3.2) / 2.4, 2));

    let systemEnergy =
      (29 +
        morningRamp +
        middaySolarDip +
        eveningPeak +
        overnightTrough +
        (n1 - 0.5) * 6.5) *
      dayWeatherFactor;

    if (
      isWindHeavy &&
      (hourDecimal < 6 || (hourDecimal > 11 && hourDecimal < 15.5))
    ) {
      systemEnergy -= 11 * deterministicNoise(dayIndex * 3 + bucketIndex * 0.1);
    }

    const spikeRoll = deterministicNoise(bucketIndex * 1.7 + pnodeId * 0.07);
    let spikeBoost = 0;
    if (
      (hourDecimal >= 16.5 && hourDecimal <= 20.5 && spikeRoll > 0.915) ||
      spikeRoll > 0.985
    ) {
      spikeBoost = 42 + deterministicNoise(bucketIndex + 99) * 85;
    }

    let congestion =
      (isCongestedEast ? 4.8 : 1.1) +
      nodeBias +
      (n2 - 0.45) * (isCongestedEast ? 14 : 6.5) +
      spikeBoost * (isCongestedEast ? 0.58 : 0.32);

    if (isWindHeavy && n2 < 0.28) {
      congestion -= 9.5;
    }

    const marginalLoss = round2(systemEnergy * 0.028 + (n1 - 0.5) * 0.85);
    const sysRounded = round2(systemEnergy + spikeBoost * 0.48);
    const congRounded = round2(congestion);
    const totalLmp = round2(sysRounded + congRounded + marginalLoss);

    results.push({
      pnodeId,
      pnodeName,
      zone,
      datetimeBeginningUtc: dt.toISOString(),
      datetimeBeginningEpt: formatEptLabel(dt),
      systemEnergyPriceRt: sysRounded,
      congestionPriceRt: congRounded,
      marginalLossPriceRt: marginalLoss,
      totalLmpRt: totalLmp,
      dataSource: 'simulated',
    });
  }

  return results;
}

interface PjmApiRawRow {
  datetime_beginning_utc?: string;
  datetime_beginning_ept?: string;
  pnode_id?: number | string;
  pnode_name?: string;
  type?: string;
  zone?: string;
  system_energy_price_rt?: number | string;
  congestion_price_rt?: number | string;
  marginal_loss_price_rt?: number | string;
  total_lmp_rt?: number | string;
}

async function fetchPjmFeed(options: {
  endpoint: 'daily' | 'unverified';
  pnodeIds: number[];
  fromUtc: Date;
  toUtc: Date;
  apiKey: string;
  maxPages: number;
}): Promise<LmpIntervalDto[]> {
  const { endpoint, pnodeIds, fromUtc, toUtc, apiKey, maxPages } = options;
  if (pnodeIds.length === 0) return [];

  const url =
    endpoint === 'unverified' ? PJM_UNVERIFIED_ENDPOINT : PJM_DAILY_ENDPOINT;
  const fields =
    endpoint === 'unverified'
      ? 'datetime_beginning_utc,datetime_beginning_ept,pnode_id,pnode_name,type,total_lmp_rt,congestion_price_rt,marginal_loss_price_rt'
      : 'datetime_beginning_utc,datetime_beginning_ept,pnode_id,pnode_name,zone,system_energy_price_rt,congestion_price_rt,marginal_loss_price_rt,total_lmp_rt';

  const rangeStr = `${formatPjmRangeDate(fromUtc)} to ${formatPjmRangeDate(toUtc)}`;
  const allRows: LmpIntervalDto[] = [];
  let startRow = 1;
  const pageSize = 5000;

  for (let page = 0; page < maxPages; page++) {
    const params = new URLSearchParams({
      rowCount: String(pageSize),
      startRow: String(startRow),
      datetime_beginning_ept: rangeStr,
      pnode_id: pnodeIds.join(';'),
      fields,
    });

    const response = await fetch(`${url}?${params.toString()}`, {
      method: 'GET',
      headers: {
        'Ocp-Apim-Subscription-Key': apiKey,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(15000),
    });

    if (!response.ok) {
      throw new Error(`PJM ${endpoint} API returned HTTP ${response.status}`);
    }

    const payload = (await response.json()) as
      | PjmApiRawRow[]
      | { items?: PjmApiRawRow[] };
    const items = Array.isArray(payload) ? payload : payload.items ?? [];

    for (const raw of items) {
      const utcString = raw.datetime_beginning_utc;
      if (!utcString) continue;
      const utcDate = new Date(
        utcString.endsWith('Z') ? utcString : `${utcString}Z`,
      );
      if (Number.isNaN(utcDate.getTime())) continue;

      const parsedNodeId = Number(raw.pnode_id ?? pnodeIds[0]);
      const hubMeta = getHubMeta(parsedNodeId);
      const cong = Number(raw.congestion_price_rt ?? 0);
      const loss = Number(raw.marginal_loss_price_rt ?? 0);
      const hasExplicitTotal =
        raw.total_lmp_rt !== undefined && raw.total_lmp_rt !== null;
      const hasExplicitEnergy =
        raw.system_energy_price_rt !== undefined &&
        raw.system_energy_price_rt !== null;

      const total = hasExplicitTotal
        ? Number(raw.total_lmp_rt)
        : Number(raw.system_energy_price_rt ?? 0) + cong + loss;
      const sys = hasExplicitEnergy
        ? Number(raw.system_energy_price_rt)
        : total - cong - loss;

      allRows.push({
        pnodeId: parsedNodeId,
        pnodeName: (
          raw.pnode_name ??
          hubMeta?.pnodeName ??
          `PNODE ${parsedNodeId}`
        ).trim(),
        zone: (
          raw.zone ??
          hubMeta?.zone ??
          raw.type ??
          'PJM-RTO'
        ).trim(),
        datetimeBeginningUtc: utcDate.toISOString(),
        datetimeBeginningEpt: raw.datetime_beginning_ept
          ? raw.datetime_beginning_ept.replace('T', ' ').slice(0, 16)
          : formatEptLabel(utcDate),
        systemEnergyPriceRt: round2(sys),
        congestionPriceRt: round2(cong),
        marginalLossPriceRt: round2(loss),
        totalLmpRt: round2(total),
        dataSource: 'live',
      });
    }

    if (items.length < pageSize) {
      break;
    }
    startRow += pageSize;
  }

  return allRows;
}

async function fetchLiveCombinedForNodes(options: {
  pnodeIds: number[];
  fromUtc: Date;
  toUtc: Date;
  apiKey: string;
  includeHistoricalDaily: boolean;
  maxPages: number;
}): Promise<LmpIntervalDto[]> {
  const {
    pnodeIds,
    fromUtc,
    toUtc,
    apiKey,
    includeHistoricalDaily,
    maxPages,
  } = options;

  // 1. Always fetch live intraday 5-min data from rt_unverified_fivemin_lmps
  //    (bounded to at most the last 36 hours since unverified covers current operating day)
  const intradayFloor = new Date(toUtc.getTime() - 36 * 60 * 60 * 1000);
  const unverifiedFrom =
    fromUtc.getTime() > intradayFloor.getTime() ? fromUtc : intradayFloor;

  const unverifiedRows = await fetchPjmFeed({
    endpoint: 'unverified',
    pnodeIds,
    fromUtc: unverifiedFrom,
    toUtc,
    apiKey,
    maxPages: 3,
  }).catch((err) => {
    console.warn('PJM rt_unverified_fivemin_lmps warning:', err);
    return [] as LmpIntervalDto[];
  });

  // 2. Fetch settled daily 5-min data when backfilling historical windows (>12h) or cold sync
  let dailyRows: LmpIntervalDto[] = [];
  if (includeHistoricalDaily) {
    dailyRows = await fetchPjmFeed({
      endpoint: 'daily',
      pnodeIds,
      fromUtc,
      toUtc,
      apiKey,
      maxPages,
    }).catch((err) => {
      console.warn('PJM rt_fivemin_hrl_lmps warning:', err);
      return [] as LmpIntervalDto[];
    });
  }

  // Merge by (pnodeId, datetimeBeginningUtc): settled daily rows take precedence over unverified
  const merged = new Map<string, LmpIntervalDto>();
  for (const row of unverifiedRows) {
    merged.set(`${row.pnodeId}:${row.datetimeBeginningUtc}`, row);
  }
  for (const row of dailyRows) {
    merged.set(`${row.pnodeId}:${row.datetimeBeginningUtc}`, row);
  }

  return Array.from(merged.values()).sort((a, b) =>
    a.datetimeBeginningUtc.localeCompare(b.datetimeBeginningUtc),
  );
}

export async function syncNodeAndLoadWindow(options: {
  pnodeId: number;
  hours: number;
  force?: boolean;
}): Promise<{
  intervals: LmpIntervalDto[];
  chartSeries: ChartPointDto[];
  syncMeta: SyncMetaDto;
  notFound?: boolean;
}> {
  const { pnodeId, hours, force = false } = options;
  const apiKey = process.env['PJM_API_KEY']?.trim() ?? '';
  const apiConfigured = apiKey.length > 0;
  const now = new Date();
  const requestedSince = new Date(now.getTime() - hours * 60 * 60 * 1000);

  const [syncState, oldestUtc] = await Promise.all([
    getNodeSyncState(pnodeId),
    getOldestStoredIntervalUtc(pnodeId),
  ]);

  const msSinceSync = syncState
    ? now.getTime() - syncState.lastSyncedAt.getTime()
    : Infinity;

  const latestIntervalAgeMs = syncState?.latestIntervalUtc
    ? now.getTime() - syncState.latestIntervalUtc.getTime()
    : Infinity;

  const missingHistoricalCoverage =
    !oldestUtc ||
    oldestUtc.getTime() > requestedSince.getTime() + 60 * 60 * 1000;

  // Trigger catch-up if latest stored interval lags >2 hours (e.g. migrating from daily-only to intraday feed)
  const needsIntradayCatchup =
    latestIntervalAgeMs > 2 * 60 * 60 * 1000 && msSinceSync > 20 * 1000;

  const isStale =
    msSinceSync >= FRESHNESS_MS ||
    missingHistoricalCoverage ||
    needsIntradayCatchup;
  const inManualCooldown = force && msSinceSync < MANUAL_SYNC_COOLDOWN_MS;
  const shouldSync = (isStale || force) && !inManualCooldown;

  let resolvedSource: 'live' | 'simulated' =
    syncState?.dataSource === 'live' ? 'live' : 'simulated';
  let resolvedName =
    syncState?.pnodeName ?? getHubMeta(pnodeId)?.pnodeName ?? `PNODE ${pnodeId}`;
  let resolvedZone =
    syncState?.zone ?? getHubMeta(pnodeId)?.zone ?? 'PJM-RTO';
  let notFound = false;

  if (shouldSync) {
    const backfillHours = Math.max(hours, 24);
    const fetchFrom =
      syncState && !missingHistoricalCoverage
        ? new Date(
            Math.max(
              requestedSince.getTime(),
              (syncState.latestIntervalUtc?.getTime() ??
                now.getTime() - 2 * 60 * 60 * 1000) -
                30 * 60 * 1000,
            ),
          )
        : new Date(now.getTime() - backfillHours * 60 * 60 * 1000);

    const includeHistoricalDaily =
      missingHistoricalCoverage ||
      hours > 24 ||
      msSinceSync > 6 * 60 * 60 * 1000;
    const maxPages = Math.min(12, Math.max(2, Math.ceil(backfillHours / 72)));

    if (apiConfigured) {
      try {
        const liveRows = await fetchLiveCombinedForNodes({
          pnodeIds: [pnodeId],
          fromUtc: fetchFrom,
          toUtc: now,
          apiKey,
          includeHistoricalDaily,
          maxPages,
        });

        if (liveRows.length > 0) {
          await clearSimulatedIntervalsForNode(pnodeId);
          await upsertLmpIntervals(liveRows);
          const newest = liveRows[liveRows.length - 1];
          resolvedName = newest.pnodeName;
          resolvedZone = newest.zone;
          resolvedSource = 'live';
          await upsertNodeSyncState({
            pnodeId,
            pnodeName: resolvedName,
            zone: resolvedZone,
            lastSyncedAt: now,
            latestIntervalUtc: new Date(newest.datetimeBeginningUtc),
            lastStatus: 'ok',
            dataSource: 'live',
          });
        } else if (!syncState) {
          notFound = true;
        } else {
          // Record that we attempted sync so we don't spin on upstream empty windows
          await upsertNodeSyncState({
            pnodeId,
            pnodeName: resolvedName,
            zone: resolvedZone,
            lastSyncedAt: now,
            latestIntervalUtc: syncState.latestIntervalUtc,
            lastStatus: 'no_new_rows',
            dataSource: resolvedSource,
          });
        }
      } catch (err) {
        console.error(`Live PJM sync failed for pnode ${pnodeId}:`, err);
        if (!oldestUtc) {
          const simRows = generateSimulatedPjmIntervals(pnodeId, fetchFrom, now);
          await upsertLmpIntervals(simRows);
          const newest = simRows[simRows.length - 1];
          resolvedSource = 'simulated';
          await upsertNodeSyncState({
            pnodeId,
            pnodeName: resolvedName,
            zone: resolvedZone,
            lastSyncedAt: now,
            latestIntervalUtc: newest
              ? new Date(newest.datetimeBeginningUtc)
              : now,
            lastStatus: 'fallback_simulated',
            dataSource: 'simulated',
          });
        }
      }
    } else {
      const simRows = generateSimulatedPjmIntervals(pnodeId, fetchFrom, now);
      await upsertLmpIntervals(simRows);
      const newest = simRows[simRows.length - 1];
      resolvedSource = 'simulated';
      await upsertNodeSyncState({
        pnodeId,
        pnodeName: resolvedName,
        zone: resolvedZone,
        lastSyncedAt: now,
        latestIntervalUtc: newest
          ? new Date(newest.datetimeBeginningUtc)
          : now,
        lastStatus: 'simulated',
        dataSource: 'simulated',
      });
    }

    void pruneExpiredIntervals();
  }

  const intervals = await getIntervalsSince(pnodeId, requestedSince);
  const latest = intervals[intervals.length - 1] ?? null;

  if (latest) {
    resolvedName = latest.pnodeName;
    resolvedZone = latest.zone;
    resolvedSource = latest.dataSource;
  }

  const { points: chartSeries, isDownsampled } = downsampleForChart(
    intervals,
    hours,
  );

  const refreshedSyncState = shouldSync
    ? await getNodeSyncState(pnodeId)
    : syncState;
  const elapsedMs = refreshedSyncState
    ? Date.now() - refreshedSyncState.lastSyncedAt.getTime()
    : 0;
  const cooldownRemainingSec = Math.max(
    0,
    Math.ceil((MANUAL_SYNC_COOLDOWN_MS - elapsedMs) / 1000),
  );

  return {
    intervals,
    chartSeries,
    notFound,
    syncMeta: {
      pnodeId,
      pnodeName: resolvedName,
      zone: resolvedZone,
      lastSyncedAt: (refreshedSyncState?.lastSyncedAt ?? now).toISOString(),
      latestIntervalUtc: latest?.datetimeBeginningUtc ?? null,
      dataSource: resolvedSource,
      apiConfigured,
      cooldownRemainingSec,
      storedIntervalsCount: intervals.length,
      isDownsampled,
    },
  };
}

/**
 * Batched multi-node sync for Hub Matrix: queries PJM with semicolon-separated
 * pnode_ids so refreshing all hubs consumes 1–2 API connections instead of N.
 */
export async function syncMultipleNodes(options: {
  pnodeIds: number[];
  hours?: number;
}): Promise<void> {
  const uniqueIds = Array.from(new Set(options.pnodeIds)).slice(0, 12);
  if (uniqueIds.length === 0) return;

  const apiKey = process.env['PJM_API_KEY']?.trim() ?? '';
  const apiConfigured = apiKey.length > 0;
  const now = new Date();
  const hours = options.hours ?? 2;

  const syncStates = await getSyncStatesForNodes(uniqueIds);
  const stateById = new Map(syncStates.map((s) => [s.pnodeId, s]));

  const staleIds = uniqueIds.filter((id) => {
    const st = stateById.get(id);
    if (!st) return true;
    const msSinceSync = now.getTime() - st.lastSyncedAt.getTime();
    const latestAge = st.latestIntervalUtc
      ? now.getTime() - st.latestIntervalUtc.getTime()
      : Infinity;
    return (
      msSinceSync >= FRESHNESS_MS ||
      (latestAge > 2 * 60 * 60 * 1000 && msSinceSync > 20 * 1000)
    );
  });

  if (staleIds.length === 0) return;

  const coldNodesExist = staleIds.some((id) => !stateById.has(id));
  const fetchFrom = new Date(
    now.getTime() - (coldNodesExist ? Math.max(hours, 24) : 2) * 60 * 60 * 1000,
  );

  if (apiConfigured) {
    try {
      const liveRows = await fetchLiveCombinedForNodes({
        pnodeIds: staleIds,
        fromUtc: fetchFrom,
        toUtc: now,
        apiKey,
        includeHistoricalDaily: coldNodesExist,
        maxPages: 3,
      });

      if (liveRows.length > 0) {
        await clearSimulatedIntervalsForNodes(staleIds);
        await upsertLmpIntervals(liveRows);

        const byNode = new Map<number, LmpIntervalDto[]>();
        for (const r of liveRows) {
          const list = byNode.get(r.pnodeId) ?? [];
          list.push(r);
          byNode.set(r.pnodeId, list);
        }

        for (const id of staleIds) {
          const rows = byNode.get(id) ?? [];
          const newest = rows[rows.length - 1];
          const existing = stateById.get(id);
          const hubMeta = getHubMeta(id);
          await upsertNodeSyncState({
            pnodeId: id,
            pnodeName:
              newest?.pnodeName ??
              existing?.pnodeName ??
              hubMeta?.pnodeName ??
              `PNODE ${id}`,
            zone: newest?.zone ?? existing?.zone ?? hubMeta?.zone ?? 'PJM-RTO',
            lastSyncedAt: now,
            latestIntervalUtc: newest
              ? new Date(newest.datetimeBeginningUtc)
              : existing?.latestIntervalUtc ?? null,
            lastStatus: rows.length > 0 ? 'ok' : 'no_new_rows',
            dataSource: 'live',
          });
        }
        return;
      }
    } catch (err) {
      console.error('Batched PJM matrix sync failed:', err);
    }
  } else {
    const simBatch: LmpIntervalDto[] = [];
    for (const id of staleIds) {
      const rows = generateSimulatedPjmIntervals(id, fetchFrom, now);
      simBatch.push(...rows);
      const newest = rows[rows.length - 1];
      const hubMeta = getHubMeta(id);
      await upsertNodeSyncState({
        pnodeId: id,
        pnodeName: hubMeta?.pnodeName ?? `PNODE ${id}`,
        zone: hubMeta?.zone ?? 'PJM-RTO',
        lastSyncedAt: now,
        latestIntervalUtc: newest
          ? new Date(newest.datetimeBeginningUtc)
          : now,
        lastStatus: 'simulated',
        dataSource: 'simulated',
      });
    }
    await upsertLmpIntervals(simBatch);
  }
}

export function downsampleForChart(
  intervals: LmpIntervalDto[],
  hours: number,
): { points: ChartPointDto[]; isDownsampled: boolean } {
  if (intervals.length <= 320 || hours <= 24) {
    return {
      isDownsampled: false,
      points: intervals.map((i) => ({
        datetimeBeginningUtc: i.datetimeBeginningUtc,
        datetimeBeginningEpt: i.datetimeBeginningEpt,
        totalLmpRt: i.totalLmpRt,
        minLmpRt: i.totalLmpRt,
        maxLmpRt: i.totalLmpRt,
        systemEnergyPriceRt: i.systemEnergyPriceRt,
        congestionPriceRt: i.congestionPriceRt,
        marginalLossPriceRt: i.marginalLossPriceRt,
        intervalCount: 1,
      })),
    };
  }

  const targetBuckets = 240;
  const bucketSize = Math.ceil(intervals.length / targetBuckets);
  const points: ChartPointDto[] = [];

  for (let i = 0; i < intervals.length; i += bucketSize) {
    const slice = intervals.slice(i, i + bucketSize);
    const len = slice.length;
    if (len === 0) continue;

    let sumTotal = 0;
    let sumSys = 0;
    let sumCong = 0;
    let sumLoss = 0;
    let minVal = Infinity;
    let maxVal = -Infinity;

    for (const item of slice) {
      sumTotal += item.totalLmpRt;
      sumSys += item.systemEnergyPriceRt;
      sumCong += item.congestionPriceRt;
      sumLoss += item.marginalLossPriceRt;
      if (item.totalLmpRt < minVal) minVal = item.totalLmpRt;
      if (item.totalLmpRt > maxVal) maxVal = item.totalLmpRt;
    }

    const mid = slice[Math.floor(len / 2)];
    points.push({
      datetimeBeginningUtc: mid.datetimeBeginningUtc,
      datetimeBeginningEpt: mid.datetimeBeginningEpt,
      totalLmpRt: round2(sumTotal / len),
      minLmpRt: round2(minVal),
      maxLmpRt: round2(maxVal),
      systemEnergyPriceRt: round2(sumSys / len),
      congestionPriceRt: round2(sumCong / len),
      marginalLossPriceRt: round2(sumLoss / len),
      intervalCount: len,
    });
  }

  return { points, isDownsampled: true };
}
