import { and, asc, desc, eq, gte, inArray, lt, max } from 'drizzle-orm';
import { db } from './index.ts';
import {
  lmpIntervals,
  pjmSyncState,
  userPreferences,
  users,
  watchlistNodes,
} from './schema.ts';
import {
  DEFAULT_PJM_HUBS,
  type LmpIntervalDto,
  type UserPreferencesDto,
  type WatchlistNodeDto,
} from '../shared/pjm.ts';

export interface UserContext {
  userId: number;
  uid: string;
  email: string;
  preferences: UserPreferencesDto;
  watchlist: WatchlistNodeDto[];
}

export async function getOrCreateUserContext(
  uid: string,
  email: string,
): Promise<UserContext> {
  try {
    const [user] = await db
      .insert(users)
      .values({ uid, email })
      .onConflictDoUpdate({
        target: users.uid,
        set: { email },
      })
      .returning();

    const existingPrefs = await db
      .select()
      .from(userPreferences)
      .where(eq(userPreferences.userId, user.id))
      .limit(1);

    let prefsRow = existingPrefs[0];
    if (!prefsRow) {
      const [insertedPrefs] = await db
        .insert(userPreferences)
        .values({
          userId: user.id,
          chargeBelowPrice: 20,
          spikeAbovePrice: 85,
          retentionDays: 14,
          autoRefreshEnabled: true,
        })
        .onConflictDoNothing()
        .returning();

      if (insertedPrefs) {
        prefsRow = insertedPrefs;
      } else {
        const refetched = await db
          .select()
          .from(userPreferences)
          .where(eq(userPreferences.userId, user.id))
          .limit(1);
        prefsRow = refetched[0];
      }
    }

    let nodes = await db
      .select()
      .from(watchlistNodes)
      .where(eq(watchlistNodes.userId, user.id))
      .orderBy(asc(watchlistNodes.id));

    if (nodes.length === 0) {
      await db
        .insert(watchlistNodes)
        .values(
          DEFAULT_PJM_HUBS.map((hub) => ({
            userId: user.id,
            pnodeId: hub.pnodeId,
            pnodeName: hub.pnodeName,
            regionLabel: hub.regionLabel,
            isDefaultHub: true,
          })),
        )
        .onConflictDoNothing();

      nodes = await db
        .select()
        .from(watchlistNodes)
        .where(eq(watchlistNodes.userId, user.id))
        .orderBy(asc(watchlistNodes.id));
    }

    return {
      userId: user.id,
      uid: user.uid,
      email: user.email,
      preferences: {
        chargeBelowPrice: prefsRow.chargeBelowPrice,
        spikeAbovePrice: prefsRow.spikeAbovePrice,
        retentionDays: prefsRow.retentionDays,
        autoRefreshEnabled: prefsRow.autoRefreshEnabled,
      },
      watchlist: nodes.map((n) => ({
        id: n.id,
        pnodeId: n.pnodeId,
        pnodeName: n.pnodeName,
        regionLabel: n.regionLabel,
        isDefaultHub: n.isDefaultHub,
      })),
    };
  } catch (error) {
    console.error('Database user context lookup failed:', error);
    throw new Error('Failed to load workspace settings. Please try again.', {
      cause: error,
    });
  }
}

export async function updateUserPreferences(
  userId: number,
  patch: Partial<UserPreferencesDto>,
): Promise<UserPreferencesDto> {
  try {
    const [updated] = await db
      .update(userPreferences)
      .set({
        ...(patch.chargeBelowPrice !== undefined
          ? { chargeBelowPrice: patch.chargeBelowPrice }
          : {}),
        ...(patch.spikeAbovePrice !== undefined
          ? { spikeAbovePrice: patch.spikeAbovePrice }
          : {}),
        ...(patch.retentionDays !== undefined
          ? { retentionDays: patch.retentionDays }
          : {}),
        ...(patch.autoRefreshEnabled !== undefined
          ? { autoRefreshEnabled: patch.autoRefreshEnabled }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(userPreferences.userId, userId))
      .returning();

    if (!updated) {
      throw new Error('Preferences record missing.');
    }

    return {
      chargeBelowPrice: updated.chargeBelowPrice,
      spikeAbovePrice: updated.spikeAbovePrice,
      retentionDays: updated.retentionDays,
      autoRefreshEnabled: updated.autoRefreshEnabled,
    };
  } catch (error) {
    console.error('Failed to update user preferences:', error);
    throw new Error('Failed to save threshold settings. Please try again.', {
      cause: error,
    });
  }
}

export async function pinWatchlistNode(
  userId: number,
  node: {
    pnodeId: number;
    pnodeName: string;
    regionLabel: string;
    isDefaultHub?: boolean;
  },
): Promise<WatchlistNodeDto[]> {
  try {
    await db
      .insert(watchlistNodes)
      .values({
        userId,
        pnodeId: node.pnodeId,
        pnodeName: node.pnodeName,
        regionLabel: node.regionLabel,
        isDefaultHub: node.isDefaultHub ?? false,
      })
      .onConflictDoUpdate({
        target: [watchlistNodes.userId, watchlistNodes.pnodeId],
        set: {
          pnodeName: node.pnodeName,
          regionLabel: node.regionLabel,
        },
      });

    const nodes = await db
      .select()
      .from(watchlistNodes)
      .where(eq(watchlistNodes.userId, userId))
      .orderBy(asc(watchlistNodes.id));

    return nodes.map((n) => ({
      id: n.id,
      pnodeId: n.pnodeId,
      pnodeName: n.pnodeName,
      regionLabel: n.regionLabel,
      isDefaultHub: n.isDefaultHub,
    }));
  } catch (error) {
    console.error('Failed to pin watchlist node:', error);
    throw new Error('Failed to save node to watchlist.', { cause: error });
  }
}

export async function removeWatchlistNode(
  userId: number,
  pnodeId: number,
): Promise<WatchlistNodeDto[]> {
  try {
    await db
      .delete(watchlistNodes)
      .where(
        and(
          eq(watchlistNodes.userId, userId),
          eq(watchlistNodes.pnodeId, pnodeId),
        ),
      );

    const nodes = await db
      .select()
      .from(watchlistNodes)
      .where(eq(watchlistNodes.userId, userId))
      .orderBy(asc(watchlistNodes.id));

    return nodes.map((n) => ({
      id: n.id,
      pnodeId: n.pnodeId,
      pnodeName: n.pnodeName,
      regionLabel: n.regionLabel,
      isDefaultHub: n.isDefaultHub,
    }));
  } catch (error) {
    console.error('Failed to remove watchlist node:', error);
    throw new Error('Failed to update watchlist.', { cause: error });
  }
}

export async function upsertLmpIntervals(
  rows: LmpIntervalDto[],
): Promise<void> {
  if (rows.length === 0) return;

  try {
    const chunkSize = 400;
    for (let i = 0; i < rows.length; i += chunkSize) {
      const batch = rows.slice(i, i + chunkSize).map((r) => ({
        pnodeId: r.pnodeId,
        pnodeName: r.pnodeName,
        zone: r.zone,
        datetimeBeginningUtc: new Date(r.datetimeBeginningUtc),
        datetimeBeginningEpt: r.datetimeBeginningEpt,
        systemEnergyPriceRt: r.systemEnergyPriceRt,
        congestionPriceRt: r.congestionPriceRt,
        marginalLossPriceRt: r.marginalLossPriceRt,
        totalLmpRt: r.totalLmpRt,
        dataSource: r.dataSource,
      }));

      await db
        .insert(lmpIntervals)
        .values(batch)
        .onConflictDoUpdate({
          target: [lmpIntervals.pnodeId, lmpIntervals.datetimeBeginningUtc],
          set: {
            pnodeName: lmpIntervals.pnodeName,
            zone: lmpIntervals.zone,
            datetimeBeginningEpt: lmpIntervals.datetimeBeginningEpt,
            systemEnergyPriceRt: lmpIntervals.systemEnergyPriceRt,
            congestionPriceRt: lmpIntervals.congestionPriceRt,
            marginalLossPriceRt: lmpIntervals.marginalLossPriceRt,
            totalLmpRt: lmpIntervals.totalLmpRt,
            dataSource: lmpIntervals.dataSource,
            ingestedAt: new Date(),
          },
        });
    }
  } catch (error) {
    console.error('Failed to upsert LMP intervals:', error);
    throw new Error('Failed to store pricing intervals.', { cause: error });
  }
}

export async function getIntervalsSince(
  pnodeId: number,
  sinceUtc: Date,
): Promise<LmpIntervalDto[]> {
  try {
    const rows = await db
      .select()
      .from(lmpIntervals)
      .where(
        and(
          eq(lmpIntervals.pnodeId, pnodeId),
          gte(lmpIntervals.datetimeBeginningUtc, sinceUtc),
        ),
      )
      .orderBy(asc(lmpIntervals.datetimeBeginningUtc));

    return rows.map((r) => ({
      pnodeId: r.pnodeId,
      pnodeName: r.pnodeName,
      zone: r.zone,
      datetimeBeginningUtc: r.datetimeBeginningUtc.toISOString(),
      datetimeBeginningEpt: r.datetimeBeginningEpt,
      systemEnergyPriceRt: r.systemEnergyPriceRt,
      congestionPriceRt: r.congestionPriceRt,
      marginalLossPriceRt: r.marginalLossPriceRt,
      totalLmpRt: r.totalLmpRt,
      dataSource: r.dataSource === 'live' ? 'live' : 'simulated',
    }));
  } catch (error) {
    console.error('Failed to query LMP intervals:', error);
    throw new Error('Failed to load historical pricing data.', {
      cause: error,
    });
  }
}

export async function getRecentIntervalsForNodes(
  pnodeIds: number[],
  sinceUtc: Date,
): Promise<LmpIntervalDto[]> {
  if (pnodeIds.length === 0) return [];
  try {
    const rows = await db
      .select()
      .from(lmpIntervals)
      .where(
        and(
          inArray(lmpIntervals.pnodeId, pnodeIds),
          gte(lmpIntervals.datetimeBeginningUtc, sinceUtc),
        ),
      )
      .orderBy(asc(lmpIntervals.datetimeBeginningUtc));

    return rows.map((r) => ({
      pnodeId: r.pnodeId,
      pnodeName: r.pnodeName,
      zone: r.zone,
      datetimeBeginningUtc: r.datetimeBeginningUtc.toISOString(),
      datetimeBeginningEpt: r.datetimeBeginningEpt,
      systemEnergyPriceRt: r.systemEnergyPriceRt,
      congestionPriceRt: r.congestionPriceRt,
      marginalLossPriceRt: r.marginalLossPriceRt,
      totalLmpRt: r.totalLmpRt,
      dataSource: r.dataSource === 'live' ? 'live' : 'simulated',
    }));
  } catch (error) {
    console.error('Failed to load multi-node LMP intervals:', error);
    throw new Error('Failed to load hub comparison data.', { cause: error });
  }
}

export async function getNodeSyncState(pnodeId: number) {
  try {
    const rows = await db
      .select()
      .from(pjmSyncState)
      .where(eq(pjmSyncState.pnodeId, pnodeId))
      .limit(1);
    return rows[0] ?? null;
  } catch (error) {
    console.error('Failed to read sync state:', error);
    throw new Error('Failed to check sync status.', { cause: error });
  }
}

export async function getSyncStatesForNodes(pnodeIds: number[]) {
  if (pnodeIds.length === 0) return [];
  try {
    return await db
      .select()
      .from(pjmSyncState)
      .where(inArray(pjmSyncState.pnodeId, pnodeIds));
  } catch (error) {
    console.error('Failed to read multi-node sync states:', error);
    throw new Error('Failed to check hub sync status.', { cause: error });
  }
}

export async function upsertNodeSyncState(state: {
  pnodeId: number;
  pnodeName: string;
  zone: string;
  lastSyncedAt: Date;
  latestIntervalUtc: Date | null;
  lastStatus: string;
  dataSource: 'live' | 'simulated';
}) {
  try {
    await db
      .insert(pjmSyncState)
      .values(state)
      .onConflictDoUpdate({
        target: pjmSyncState.pnodeId,
        set: {
          pnodeName: state.pnodeName,
          zone: state.zone,
          lastSyncedAt: state.lastSyncedAt,
          latestIntervalUtc: state.latestIntervalUtc,
          lastStatus: state.lastStatus,
          dataSource: state.dataSource,
        },
      });
  } catch (error) {
    console.error('Failed to update sync state:', error);
    throw new Error('Failed to record sync metadata.', { cause: error });
  }
}

export async function clearSimulatedIntervalsForNode(pnodeId: number) {
  try {
    await db
      .delete(lmpIntervals)
      .where(
        and(
          eq(lmpIntervals.pnodeId, pnodeId),
          eq(lmpIntervals.dataSource, 'simulated'),
        ),
      );
  } catch (error) {
    console.error('Failed to replace simulated intervals:', error);
  }
}

export async function clearSimulatedIntervalsForNodes(pnodeIds: number[]) {
  if (pnodeIds.length === 0) return;
  try {
    await db
      .delete(lmpIntervals)
      .where(
        and(
          inArray(lmpIntervals.pnodeId, pnodeIds),
          eq(lmpIntervals.dataSource, 'simulated'),
        ),
      );
  } catch (error) {
    console.error('Failed to replace simulated intervals:', error);
  }
}

export async function pruneExpiredIntervals(): Promise<void> {
  try {
    const [row] = await db
      .select({ maxDays: max(userPreferences.retentionDays) })
      .from(userPreferences);

    const maxRetentionDays = Math.max(7, Number(row?.maxDays ?? 14));
    const cutoff = new Date(
      Date.now() - maxRetentionDays * 24 * 60 * 60 * 1000,
    );

    await db
      .delete(lmpIntervals)
      .where(lt(lmpIntervals.datetimeBeginningUtc, cutoff));
  } catch (error) {
    console.error('Failed to prune expired LMP intervals:', error);
  }
}

export async function getOldestStoredIntervalUtc(
  pnodeId: number,
): Promise<Date | null> {
  try {
    const rows = await db
      .select({ ts: lmpIntervals.datetimeBeginningUtc })
      .from(lmpIntervals)
      .where(eq(lmpIntervals.pnodeId, pnodeId))
      .orderBy(asc(lmpIntervals.datetimeBeginningUtc))
      .limit(1);
    return rows[0]?.ts ?? null;
  } catch (error) {
    console.error('Failed to inspect stored interval coverage:', error);
    return null;
  }
}

export async function getLatestStoredInterval(
  pnodeId: number,
): Promise<LmpIntervalDto | null> {
  try {
    const rows = await db
      .select()
      .from(lmpIntervals)
      .where(eq(lmpIntervals.pnodeId, pnodeId))
      .orderBy(desc(lmpIntervals.datetimeBeginningUtc))
      .limit(1);
    const r = rows[0];
    if (!r) return null;
    return {
      pnodeId: r.pnodeId,
      pnodeName: r.pnodeName,
      zone: r.zone,
      datetimeBeginningUtc: r.datetimeBeginningUtc.toISOString(),
      datetimeBeginningEpt: r.datetimeBeginningEpt,
      systemEnergyPriceRt: r.systemEnergyPriceRt,
      congestionPriceRt: r.congestionPriceRt,
      marginalLossPriceRt: r.marginalLossPriceRt,
      totalLmpRt: r.totalLmpRt,
      dataSource: r.dataSource === 'live' ? 'live' : 'simulated',
    };
  } catch (error) {
    console.error('Failed to read latest stored interval:', error);
    return null;
  }
}
