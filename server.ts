import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { requireAuth, type AuthRequest } from './src/middleware/auth.ts';
import {
  getOrCreateUserContext,
  getRecentIntervalsForNodes,
  pinWatchlistNode,
  pruneExpiredIntervals,
  removeWatchlistNode,
  updateUserPreferences,
} from './src/db/repository.ts';
import {
  syncMultipleNodes,
  syncNodeAndLoadWindow,
} from './src/services/pjmSync.ts';
import {
  DEFAULT_PJM_HUBS,
  RETENTION_OPTIONS,
  type HubSummaryDto,
} from './src/shared/pjm.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function parsePnodeId(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0 && raw < 1000000000) {
    return raw;
  }
  if (typeof raw === 'string' && /^\d{1,9}$/.test(raw.trim())) {
    const num = Number(raw.trim());
    return num > 0 ? num : null;
  }
  return null;
}

function parseHours(raw: unknown, maxHours: number): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 6;
  return Math.min(Math.max(Math.round(num), 1), maxHours);
}

async function startServer() {
  const app = express();
  app.use(express.json());

  app.get('/api/bootstrap', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const email = req.user!.email ?? '';
      const context = await getOrCreateUserContext(uid, email);
      const apiConfigured = Boolean(process.env['PJM_API_KEY']?.trim());
      res.json({
        user: { uid: context.uid, email: context.email },
        preferences: context.preferences,
        watchlist: context.watchlist,
        apiConfigured,
      });
    } catch (error) {
      console.error('Bootstrap error:', error);
      const message =
        error instanceof Error ? error.message : 'Failed to load workspace.';
      res.status(500).json({ error: message });
    }
  });

  app.patch('/api/preferences', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const email = req.user!.email ?? '';
      const context = await getOrCreateUserContext(uid, email);
      const body = req.body ?? {};

      const patch: {
        chargeBelowPrice?: number;
        spikeAbovePrice?: number;
        retentionDays?: number;
        autoRefreshEnabled?: boolean;
      } = {};

      if (body.chargeBelowPrice !== undefined) {
        const val = Number(body.chargeBelowPrice);
        if (!Number.isFinite(val) || val < -500 || val > 2000) {
          res.status(400).json({ error: 'Invalid charge threshold value.' });
          return;
        }
        patch.chargeBelowPrice = Math.round(val * 100) / 100;
      }

      if (body.spikeAbovePrice !== undefined) {
        const val = Number(body.spikeAbovePrice);
        if (!Number.isFinite(val) || val < -500 || val > 5000) {
          res.status(400).json({ error: 'Invalid spike threshold value.' });
          return;
        }
        patch.spikeAbovePrice = Math.round(val * 100) / 100;
      }

      const nextCharge =
        patch.chargeBelowPrice ?? context.preferences.chargeBelowPrice;
      const nextSpike =
        patch.spikeAbovePrice ?? context.preferences.spikeAbovePrice;
      if (nextCharge >= nextSpike) {
        res.status(400).json({
          error: 'Charge threshold must remain below spike alert threshold.',
        });
        return;
      }

      if (body.retentionDays !== undefined) {
        const days = Number(body.retentionDays);
        if (
          !RETENTION_OPTIONS.includes(
            days as (typeof RETENTION_OPTIONS)[number],
          )
        ) {
          res.status(400).json({ error: 'Unsupported retention window.' });
          return;
        }
        patch.retentionDays = days;
      }

      if (body.autoRefreshEnabled !== undefined) {
        patch.autoRefreshEnabled = Boolean(body.autoRefreshEnabled);
      }

      const updated = await updateUserPreferences(context.userId, patch);
      if (patch.retentionDays !== undefined) {
        void pruneExpiredIntervals();
      }
      res.json({ preferences: updated });
    } catch (error) {
      console.error('Preferences update error:', error);
      const message =
        error instanceof Error ? error.message : 'Failed to save preferences.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/watchlist', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const email = req.user!.email ?? '';
      const context = await getOrCreateUserContext(uid, email);

      const pnodeId = parsePnodeId(req.body?.pnodeId);
      if (!pnodeId) {
        res
          .status(400)
          .json({ error: 'Enter a valid numeric PJM Pricing Node ID.' });
        return;
      }

      const customLabel =
        typeof req.body?.label === 'string'
          ? req.body.label.trim().slice(0, 48)
          : '';

      const result = await syncNodeAndLoadWindow({
        pnodeId,
        hours: 6,
        force: false,
      });

      if (result.notFound) {
        res.status(404).json({
          error: `No 5-minute LMP rows returned by PJM for node ${pnodeId}.`,
        });
        return;
      }

      const knownHub = DEFAULT_PJM_HUBS.find((h) => h.pnodeId === pnodeId);
      const pnodeName =
        customLabel || knownHub?.pnodeName || result.syncMeta.pnodeName;
      const regionLabel =
        knownHub?.regionLabel || `Zone ${result.syncMeta.zone}`;

      const watchlist = await pinWatchlistNode(context.userId, {
        pnodeId,
        pnodeName,
        regionLabel,
        isDefaultHub: Boolean(knownHub),
      });

      res.json({ watchlist, syncMeta: result.syncMeta });
    } catch (error) {
      console.error('Watchlist add error:', error);
      const message =
        error instanceof Error ? error.message : 'Failed to add node.';
      res.status(500).json({ error: message });
    }
  });

  app.delete(
    '/api/watchlist/:pnodeId',
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        const uid = req.user!.uid;
        const email = req.user!.email ?? '';
        const context = await getOrCreateUserContext(uid, email);

        const pnodeId = parsePnodeId(req.params.pnodeId);
        if (!pnodeId) {
          res.status(400).json({ error: 'Invalid Pnode ID.' });
          return;
        }
        if (context.watchlist.length <= 1) {
          res.status(400).json({
            error: 'Keep at least one node in your watchlist.',
          });
          return;
        }

        const watchlist = await removeWatchlistNode(context.userId, pnodeId);
        res.json({ watchlist });
      } catch (error) {
        console.error('Watchlist delete error:', error);
        const message =
          error instanceof Error ? error.message : 'Failed to remove node.';
        res.status(500).json({ error: message });
      }
    },
  );

  app.get('/api/pjm/lmp', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const email = req.user!.email ?? '';
      const context = await getOrCreateUserContext(uid, email);

      const pnodeId = parsePnodeId(req.query.pnodeId) ?? 51288;
      const maxHours = context.preferences.retentionDays * 24;
      const hours = parseHours(req.query.hours, maxHours);
      const force = req.query.force === 'true';

      const result = await syncNodeAndLoadWindow({
        pnodeId,
        hours,
        force,
      });

      if (result.notFound) {
        res.status(404).json({
          error: `No 5-minute LMP data found for Pnode ID ${pnodeId}.`,
        });
        return;
      }

      // Return full chartSeries plus up to the newest 288 exact 5-min rows for the ledger
      const recentIntervals = result.intervals.slice(-288);
      res.json({
        chartSeries: result.chartSeries,
        recentIntervals,
        syncMeta: result.syncMeta,
      });
    } catch (error) {
      console.error('LMP fetch error:', error);
      const message =
        error instanceof Error
          ? error.message
          : 'Failed to load real-time pricing.';
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/pjm/matrix', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const email = req.user!.email ?? '';
      const context = await getOrCreateUserContext(uid, email);

      const nodes = context.watchlist;
      await syncMultipleNodes({
        pnodeIds: nodes.map((n) => n.pnodeId),
        hours: 2,
      });

      const since = new Date(Date.now() - 2 * 60 * 60 * 1000);
      const allRows = await getRecentIntervalsForNodes(
        nodes.map((n) => n.pnodeId),
        since,
      );

      const grouped = new Map<number, typeof allRows>();
      for (const row of allRows) {
        const list = grouped.get(row.pnodeId) ?? [];
        list.push(row);
        grouped.set(row.pnodeId, list);
      }

      const summaries: HubSummaryDto[] = nodes.map((node) => {
        const rows = grouped.get(node.pnodeId) ?? [];
        const latest = rows[rows.length - 1] ?? null;
        const prev = rows.length >= 2 ? rows[rows.length - 2] : null;
        const prices = rows.map((r) => r.totalLmpRt);

        return {
          pnodeId: node.pnodeId,
          pnodeName: node.pnodeName,
          regionLabel: node.regionLabel,
          zone: latest?.zone ?? node.pnodeName,
          isDefaultHub: node.isDefaultHub,
          latest,
          deltaFiveMin:
            latest && prev
              ? Math.round((latest.totalLmpRt - prev.totalLmpRt) * 100) / 100
              : null,
          windowHigh: prices.length ? Math.max(...prices) : null,
          windowLow: prices.length ? Math.min(...prices) : null,
          sparkline: prices.slice(-24),
          dataSource: latest?.dataSource ?? 'simulated',
        };
      });

      res.json({ summaries });
    } catch (error) {
      console.error('Matrix fetch error:', error);
      const message =
        error instanceof Error ? error.message : 'Failed to load hub matrix.';
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/pjm/export', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const email = req.user!.email ?? '';
      const context = await getOrCreateUserContext(uid, email);

      const pnodeId = parsePnodeId(req.query.pnodeId) ?? 51288;
      const maxHours = context.preferences.retentionDays * 24;
      const hours = parseHours(req.query.hours, maxHours);

      const result = await syncNodeAndLoadWindow({
        pnodeId,
        hours,
        force: false,
      });

      res.json({
        pnodeId,
        pnodeName: result.syncMeta.pnodeName,
        intervals: result.intervals,
      });
    } catch (error) {
      console.error('CSV export error:', error);
      const message =
        error instanceof Error ? error.message : 'Failed to export CSV.';
      res.status(500).json({ error: message });
    }
  });

  if (process.env['NODE_ENV'] !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env['PORT'] ?? 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`PJM GridPulse listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
