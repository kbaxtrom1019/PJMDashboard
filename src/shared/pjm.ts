export interface DefaultHubMeta {
  pnodeId: number;
  pnodeName: string;
  regionLabel: string;
  zone: string;
}

export const DEFAULT_PJM_HUBS: DefaultHubMeta[] = [
  {
    pnodeId: 51288,
    pnodeName: 'WESTERN HUB',
    regionLabel: 'PJM Benchmark · PA',
    zone: 'WESTERN HUB',
  },
  {
    pnodeId: 51217,
    pnodeName: 'EASTERN HUB',
    regionLabel: 'Mid-Atlantic · DE/NJ',
    zone: 'EASTERN HUB',
  },
  {
    pnodeId: 34497127,
    pnodeName: 'AEP-DAYTON HUB',
    regionLabel: 'Western RTO · OH',
    zone: 'AEP-DAYTON HUB',
  },
  {
    pnodeId: 4669664,
    pnodeName: 'NEW JERSEY HUB',
    regionLabel: 'Coastal Corridor · NJ',
    zone: 'NEW JERSEY HUB',
  },
  {
    pnodeId: 35010337,
    pnodeName: 'DOMINION HUB',
    regionLabel: 'Southern PJM · VA',
    zone: 'DOMINION HUB',
  },
  {
    pnodeId: 33092311,
    pnodeName: 'CHICAGO GEN HUB',
    regionLabel: 'ComEd Wind Belt · IL',
    zone: 'CHICAGO GEN HUB',
  },
];

export const TIMEFRAME_OPTIONS = [
  { label: '2H', hours: 2 },
  { label: '6H', hours: 6 },
  { label: '12H', hours: 12 },
  { label: '24H', hours: 24 },
  { label: '3D', hours: 72 },
  { label: '7D', hours: 168 },
  { label: '30D', hours: 720 },
] as const;

export const RETENTION_OPTIONS = [7, 14, 30, 90] as const;

export type DispatchSignal = 'CHARGE WINDOW' | 'NORMAL HOLD' | 'PRICE SPIKE';

export interface LmpIntervalDto {
  pnodeId: number;
  pnodeName: string;
  zone: string;
  datetimeBeginningUtc: string;
  datetimeBeginningEpt: string;
  systemEnergyPriceRt: number;
  congestionPriceRt: number;
  marginalLossPriceRt: number;
  totalLmpRt: number;
  dataSource: 'live' | 'simulated';
}

export interface ChartPointDto {
  datetimeBeginningUtc: string;
  datetimeBeginningEpt: string;
  totalLmpRt: number;
  minLmpRt: number;
  maxLmpRt: number;
  systemEnergyPriceRt: number;
  congestionPriceRt: number;
  marginalLossPriceRt: number;
  intervalCount: number;
}

export interface WatchlistNodeDto {
  id: number;
  pnodeId: number;
  pnodeName: string;
  regionLabel: string;
  isDefaultHub: boolean;
}

export interface UserPreferencesDto {
  chargeBelowPrice: number;
  spikeAbovePrice: number;
  retentionDays: number;
  autoRefreshEnabled: boolean;
}

export interface SyncMetaDto {
  pnodeId: number;
  pnodeName: string;
  zone: string;
  lastSyncedAt: string;
  latestIntervalUtc: string | null;
  dataSource: 'live' | 'simulated';
  apiConfigured: boolean;
  cooldownRemainingSec: number;
  storedIntervalsCount: number;
  isDownsampled: boolean;
}

export interface HubSummaryDto {
  pnodeId: number;
  pnodeName: string;
  regionLabel: string;
  zone: string;
  isDefaultHub: boolean;
  latest: LmpIntervalDto | null;
  deltaFiveMin: number | null;
  windowHigh: number | null;
  windowLow: number | null;
  sparkline: number[];
  dataSource: 'live' | 'simulated';
}

export function classifyLmpSignal(
  totalLmpRt: number,
  chargeBelowPrice: number,
  spikeAbovePrice: number,
): DispatchSignal {
  if (totalLmpRt <= chargeBelowPrice) {
    return 'CHARGE WINDOW';
  }
  if (totalLmpRt >= spikeAbovePrice) {
    return 'PRICE SPIKE';
  }
  return 'NORMAL HOLD';
}
