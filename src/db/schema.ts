import {
  boolean,
  doublePrecision,
  index,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const userPreferences = pgTable('user_preferences', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  chargeBelowPrice: doublePrecision('charge_below_price').notNull().default(20),
  spikeAbovePrice: doublePrecision('spike_above_price').notNull().default(85),
  retentionDays: integer('retention_days').notNull().default(14),
  autoRefreshEnabled: boolean('auto_refresh_enabled').notNull().default(true),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const watchlistNodes = pgTable(
  'watchlist_nodes',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    pnodeId: integer('pnode_id').notNull(),
    pnodeName: text('pnode_name').notNull(),
    regionLabel: text('region_label').notNull(),
    isDefaultHub: boolean('is_default_hub').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('watchlist_nodes_user_pnode_idx').on(table.userId, table.pnodeId),
  ],
);

export const lmpIntervals = pgTable(
  'lmp_intervals',
  {
    id: serial('id').primaryKey(),
    pnodeId: integer('pnode_id').notNull(),
    pnodeName: text('pnode_name').notNull(),
    zone: text('zone').notNull(),
    datetimeBeginningUtc: timestamp('datetime_beginning_utc', {
      withTimezone: true,
    }).notNull(),
    datetimeBeginningEpt: text('datetime_beginning_ept').notNull(),
    systemEnergyPriceRt: doublePrecision('system_energy_price_rt').notNull(),
    congestionPriceRt: doublePrecision('congestion_price_rt').notNull(),
    marginalLossPriceRt: doublePrecision('marginal_loss_price_rt').notNull(),
    totalLmpRt: doublePrecision('total_lmp_rt').notNull(),
    dataSource: text('data_source').notNull(),
    ingestedAt: timestamp('ingested_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('lmp_intervals_pnode_utc_uidx').on(
      table.pnodeId,
      table.datetimeBeginningUtc,
    ),
    index('lmp_intervals_utc_idx').on(table.datetimeBeginningUtc),
  ],
);

export const pjmSyncState = pgTable('pjm_sync_state', {
  pnodeId: integer('pnode_id').primaryKey(),
  pnodeName: text('pnode_name').notNull(),
  zone: text('zone').notNull(),
  lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }).notNull(),
  latestIntervalUtc: timestamp('latest_interval_utc', { withTimezone: true }),
  lastStatus: text('last_status').notNull(),
  dataSource: text('data_source').notNull(),
});
