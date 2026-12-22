/**
 * Owner-only analytics routes
 * All routes gated by requireAuth + requireOwner
 */

import { Router, Request, Response } from 'express';
import { requireAuth, requireOwner } from '../middleware/auth';
import { asyncHandler } from '../middleware/errorHandler';
import { connectDB } from '../db/connection';
import { createClerkClient } from '@clerk/backend';
import {
  averageSessionCosts,
  COST_CATEGORIES,
  loadCostRows,
  loadSessionCosts,
  sumByCategory,
  type CostCategory,
} from '../services/aiCostReport';

const clerkClient = process.env.CLERK_SECRET_KEY
  ? createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY })
  : null;

const router = Router();

const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;

/** Row for AI calls recorded without a user, so user totals still match the overall total. */
const UNATTRIBUTED = 'unattributed';

/** Clerk accepts at most 100 ids per lookup. */
const CLERK_BATCH = 100;

async function fetchUserEmails(userIds: string[]): Promise<Map<string, string>> {
  const emails = new Map<string, string>();
  if (!clerkClient) return emails;
  for (let i = 0; i < userIds.length; i += CLERK_BATCH) {
    const batch = userIds.slice(i, i + CLERK_BATCH);
    try {
      const { data: users } = await clerkClient.users.getUserList({ userId: batch, limit: batch.length });
      for (const u of users) emails.set(u.id, u.emailAddresses[0]?.emailAddress || u.username || u.id);
    } catch (err) {
      console.error('Failed to fetch Clerk user emails:', err);
    }
  }
  return emails;
}

/** Build a Date N days ago (start of day UTC) */
function daysAgo(days: number): Date {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

/** Format Date as YYYY-MM-DD (UTC calendar day) */
function fmtDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

interface ParsedDateRange {
  since: string;
  until: string;
  totalDays: number;
  chartTimeZone?: string;
  chartStartYmd?: string;
  chartEndYmd?: string;
}

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidYmd(s: string): boolean {
  if (!YMD_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

function sanitizeTimeZone(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.length < 2 || raw.length > 80) return undefined;
  if (!/^[A-Za-z0-9_/+-]+$/.test(raw)) return undefined;
  return raw;
}

/** Inclusive calendar days from YYYY-MM-DD to YYYY-MM-DD (Gregorian). */
function enumerateCalendarDaysYmd(startYmd: string, endYmd: string): string[] {
  const [a, b] = startYmd <= endYmd ? [startYmd, endYmd] : [endYmd, startYmd];
  const out: string[] = [];
  let y: number;
  let m: number;
  let d: number;
  [y, m, d] = a.split('-').map(Number);
  const [ye, me, de] = b.split('-').map(Number);
  for (;;) {
    out.push(`${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
    if (y === ye && m === me && d === de) break;
    const nd = new Date(y, m - 1, d);
    nd.setDate(nd.getDate() + 1);
    y = nd.getFullYear();
    m = nd.getMonth() + 1;
    d = nd.getDate();
  }
  return out;
}

/** Day key for $group: UTC ISO prefix, or local calendar day in IANA zone. */
function dayBucketExpr(field: string, timeZone: string | undefined) {
  if (!timeZone) {
    return { $substr: [`$${field}`, 0, 10] };
  }
  return {
    $dateToString: {
      format: '%Y-%m-%d',
      date: { $toDate: `$${field}` },
      timezone: timeZone,
    },
  };
}

function chartUseLocalBuckets(
  parsed: ParsedDateRange
): parsed is ParsedDateRange & { chartTimeZone: string; chartStartYmd: string; chartEndYmd: string } {
  return Boolean(parsed.chartTimeZone && parsed.chartStartYmd && parsed.chartEndYmd);
}

function buildChartLabels(parsed: ParsedDateRange): string[] {
  if (chartUseLocalBuckets(parsed)) {
    return enumerateCalendarDaysYmd(parsed.chartStartYmd, parsed.chartEndYmd);
  }
  const labels: string[] = [];
  const sinceDate = new Date(parsed.since);
  for (let i = 0; i < parsed.totalDays; i++) {
    const d = new Date(sinceDate);
    d.setUTCDate(d.getUTCDate() + i);
    labels.push(fmtDate(d));
  }
  return labels;
}

/**
 * Parse date range from query.
 * - New: `since` + `until` (ISO) with `startDate`/`endDate` (YYYY-MM-DD) + `timeZone` (IANA) for local-day charts.
 * - Legacy: `startDate`/`endDate` only → UTC midnight bounds (unchanged).
 * - Fallback: `days` (default 30).
 */
function parseDateRange(req: Request): ParsedDateRange {
  const todayStrUtc = new Date().toISOString().slice(0, 10);
  const sinceQ = req.query.since as string | undefined;
  const untilQ = req.query.until as string | undefined;
  const startDate = req.query.startDate as string | undefined;
  const endDate = req.query.endDate as string | undefined;
  const tz = sanitizeTimeZone(req.query.timeZone);
  const totalDaysParsed = parseInt(req.query.totalDays as string, 10);

  if (sinceQ && untilQ) {
    const sinceD = new Date(sinceQ);
    const untilD = new Date(untilQ);
    if (!Number.isNaN(sinceD.getTime()) && !Number.isNaN(untilD.getTime())) {
      let sT = sinceD.getTime();
      let uT = untilD.getTime();
      if (sT > uT) {
        const x = sT;
        sT = uT;
        uT = x;
      }
      const since = new Date(sT).toISOString();
      const until = new Date(uT).toISOString();

      if (startDate && endDate && isValidYmd(startDate) && isValidYmd(endDate)) {
        const lo = startDate <= endDate ? startDate : endDate;
        const hi = startDate <= endDate ? endDate : startDate;
        const labels = enumerateCalendarDaysYmd(lo, hi);
        const totalDays = Math.min(400, Math.max(1, labels.length));
        const out: ParsedDateRange = { since, until, totalDays };
        if (tz) {
          out.chartTimeZone = tz;
          out.chartStartYmd = lo;
          out.chartEndYmd = hi;
        }
        return out;
      }

      const totalDays =
        Number.isFinite(totalDaysParsed) && totalDaysParsed > 0
          ? Math.min(400, totalDaysParsed)
          : Math.max(1, Math.ceil((uT - sT) / 86400000) + 1);
      return { since, until, totalDays };
    }
  }

  if (startDate && endDate && isValidYmd(startDate) && isValidYmd(endDate)) {
    const since = `${startDate}T00:00:00.000Z`;
    const until = `${endDate}T23:59:59.999Z`;
    const ms = new Date(until).getTime() - new Date(since).getTime();
    const totalDays = Math.max(1, Math.ceil(ms / 86400000));
    return { since, until, totalDays };
  }

  const days = Math.min(parseInt(req.query.days as string) || 30, 365);
  return {
    since: daysAgo(days).toISOString(),
    until: `${todayStrUtc}T23:59:59.999Z`,
    totalDays: days,
  };
}

/**
 * GET /api/owner/stats
 * Top-level KPI cards
 */
router.get(
  '/stats',
  requireAuth,
  requireOwner,
  asyncHandler(async (req: Request, res: Response) => {
    const { since, until } = parseDateRange(req);
    const db = await connectDB();

    // Users: count subscriptions by tier/status
    const subsPipeline = [
      {
        $group: {
          _id: { tier: '$tier', status: '$status' },
          count: { $sum: 1 },
        },
      },
    ];
    const subsAgg = await db.collection('subscriptions').aggregate(subsPipeline).toArray();

    let totalUsers = 0;
    let d2cUsers = 0;
    let orgUsers = 0;
    const subs = { free: 0, basic: 0, premium: 0, canceled: 0 };

    for (const row of subsAgg) {
      const tier = (row._id.tier || '').toLowerCase();
      const status = (row._id.status || '').toLowerCase();
      const count = row.count as number;
      totalUsers += count;

      if (status === 'canceled' || status === 'cancelled') {
        subs.canceled += count;
      } else if (tier === 'free') {
        subs.free += count;
        d2cUsers += count;
      } else if (tier === 'basic') {
        subs.basic += count;
        d2cUsers += count;
      } else if (tier === 'premium') {
        subs.premium += count;
        d2cUsers += count;
      } else {
        orgUsers += count;
      }
    }

    // Activity counts (within date range)
    const speakingSessions = await db.collection('conversationLogs').countDocuments({
      startedAt: { $gte: since, $lte: until },
    });

    // Usage events by type
    const usageAgg = await db
      .collection('usageEvents')
      .aggregate([
        { $match: { createdAt: { $gte: since, $lte: until } } },
        { $group: { _id: '$type', count: { $sum: 1 } } },
      ])
      .toArray();

    const usageByType: Record<string, number> = {};
    for (const row of usageAgg) {
      usageByType[row._id as string] = row.count as number;
    }

    const evaluations = await db.collection('results').countDocuments({
      createdAt: { $gte: since, $lte: until },
    });

    const mockExams = (usageByType['mockExam'] ?? 0);
    const writingFeedback =
      (usageByType['writtenExpressionSectionA'] ?? 0) +
      (usageByType['writtenExpressionSectionB'] ?? 0);

    const cost = sumByCategory(await loadCostRows(db, since, until, (f) => dayBucketExpr(f, undefined)));
    const costTotal = Object.values(cost).reduce((a, b) => a + b, 0);

    res.json({
      users: { total: totalUsers, d2c: d2cUsers, org: orgUsers },
      subscriptions: subs,
      activity: {
        speakingSessions,
        evaluations,
        writingFeedback,
        mockExams,
      },
      cost: {
        ...(Object.fromEntries(COST_CATEGORIES.map((c) => [c, round(cost[c], 4)])) as Record<CostCategory, number>),
        total: round(costTotal, 4),
      },
    });
  })
);

/**
 * GET /api/owner/activity-chart
 * Daily activity for charting
 */
router.get(
  '/activity-chart',
  requireAuth,
  requireOwner,
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = parseDateRange(req);
    const { since, until } = parsed;
    const tz = chartUseLocalBuckets(parsed) ? parsed.chartTimeZone : undefined;
    const dayStarted = dayBucketExpr('startedAt', tz);
    const dayCreated = dayBucketExpr('createdAt', tz);
    const db = await connectDB();

    const speakingAgg = await db
      .collection('conversationLogs')
      .aggregate([
        { $match: { startedAt: { $gte: since, $lte: until } } },
        {
          $group: {
            _id: dayStarted,
            count: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ])
      .toArray();

    const evalAgg = await db
      .collection('results')
      .aggregate([
        { $match: { createdAt: { $gte: since, $lte: until } } },
        {
          $group: {
            _id: dayCreated,
            count: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ])
      .toArray();

    const signupAgg = await db
      .collection('subscriptions')
      .aggregate([
        { $match: { createdAt: { $gte: since, $lte: until } } },
        {
          $group: {
            _id: dayCreated,
            count: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ])
      .toArray();

    const speakingMap = new Map(speakingAgg.map((r) => [r._id, r.count]));
    const evalMap = new Map(evalAgg.map((r) => [r._id, r.count]));
    const signupMap = new Map(signupAgg.map((r) => [r._id, r.count]));

    const labels = buildChartLabels(parsed);
    const speaking: number[] = [];
    const evaluations: number[] = [];
    const newSignups: number[] = [];

    for (const label of labels) {
      speaking.push((speakingMap.get(label) as number) ?? 0);
      evaluations.push((evalMap.get(label) as number) ?? 0);
      newSignups.push((signupMap.get(label) as number) ?? 0);
    }

    res.json({ labels, speaking, evaluations, newSignups });
  })
);

/**
 * GET /api/owner/cost-breakdown
 * Daily AI cost per category
 */
router.get(
  '/cost-breakdown',
  requireAuth,
  requireOwner,
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = parseDateRange(req);
    const { since, until } = parsed;
    const tz = chartUseLocalBuckets(parsed) ? parsed.chartTimeZone : undefined;
    const db = await connectDB();

    const rows = await loadCostRows(db, since, until, (f) => dayBucketExpr(f, tz));
    const labels = buildChartLabels(parsed);
    const dayIndex = new Map(labels.map((day, i) => [day, i]));
    const series = Object.fromEntries(
      COST_CATEGORIES.map((c) => [c, labels.map(() => 0)])
    ) as Record<CostCategory, number[]>;
    for (const row of rows) {
      const i = dayIndex.get(row.day);
      if (i !== undefined) series[row.category][i] += row.cost;
    }
    for (const c of COST_CATEGORIES) series[c] = series[c].map((v) => round(v, 4));

    res.json({ labels, ...series });
  })
);

/**
 * GET /api/owner/session-health
 * Speaking session quality metrics (always current month)
 */
router.get(
  '/session-health',
  requireAuth,
  requireOwner,
  asyncHandler(async (req: Request, res: Response) => {
    const db = await connectDB();

    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

    const healthAgg = await db
      .collection('conversationLogs')
      .aggregate([
        { $match: { startedAt: { $gte: monthStart.toISOString() } } },
        {
          $group: {
            _id: '$status',
            count: { $sum: 1 },
            avgDuration: { $avg: '$duration' },
            avgTokens: {
              $avg: {
                $add: [
                  { $ifNull: ['$metrics.totalBilledPromptTokens', 0] },
                  { $ifNull: ['$metrics.totalCompletionTokens', 0] },
                ],
              },
            },
          },
        },
      ])
      .toArray();

    let completed = 0;
    let abandoned = 0;
    let failed = 0;
    let totalDuration = 0;
    let totalTokens = 0;

    for (const row of healthAgg) {
      const status = (row._id || '').toLowerCase();
      const count = row.count as number;

      if (status === 'completed') {
        completed = count;
        totalDuration += (row.avgDuration as number) * count;
        totalTokens += (row.avgTokens as number) * count;
      } else if (status === 'abandoned') {
        abandoned = count;
      } else {
        failed += count;
      }
    }

    const monthRows = await loadCostRows(db, monthStart.toISOString(), now.toISOString(), (f) =>
      dayBucketExpr(f, undefined)
    );
    const month = sumByCategory(monthRows);

    res.json({
      completed,
      abandoned,
      failed,
      avgDurationSeconds: completed > 0 ? Math.round(totalDuration / completed) : 0,
      avgTokensPerSession: completed > 0 ? Math.round(totalTokens / completed) : 0,
      // Everything a speaking session costs: conversation, transcription and grading
      totalCostThisMonth: round(month.speaking + month.transcription + month.oralEval, 4),
    });
  })
);

/**
 * GET /api/owner/session-costs
 * Full AI cost of each exam session, plus averages by exam type.
 * Optional `userId` narrows it to one user.
 */
router.get(
  '/session-costs',
  requireAuth,
  requireOwner,
  asyncHandler(async (req: Request, res: Response) => {
    const limit = Math.min(parseInt(req.query.limit as string) || 50, 200);
    const userId = typeof req.query.userId === 'string' ? req.query.userId : undefined;
    const { since, until } = parseDateRange(req);
    const db = await connectDB();

    const all = await loadSessionCosts(db, since, until, userId);
    const page = all.slice(0, limit);
    const ids = [...new Set(page.map((s) => s.userId).filter((id): id is string => Boolean(id)))];
    const emails = await fetchUserEmails(ids);

    res.json({
      total: all.length,
      averages: averageSessionCosts(all),
      sessions: page.map((s) => ({
        ...s,
        userEmail: (s.userId && emails.get(s.userId)) || s.userId || 'Unknown user',
      })),
    });
  })
);

/**
 * GET /api/owner/user-costs
 * Per-user AI cost breakdown, filterable by date range
 */
router.get(
  '/user-costs',
  requireAuth,
  requireOwner,
  asyncHandler(async (req: Request, res: Response) => {
    const { since, until } = parseDateRange(req);
    const db = await connectDB();

    const [costRows, sessions, evalCounts] = await Promise.all([
      loadCostRows(db, since, until, (f) => dayBucketExpr(f, undefined)),
      loadSessionCosts(db, since, until),
      db
        .collection('results')
        .aggregate([
          {
            $match: {
              createdAt: { $gte: since, $lte: until },
              module: { $in: ['oralExpression', 'writtenExpression'] },
            },
          },
          { $group: { _id: { userId: '$userId', module: '$module' }, count: { $sum: 1 } } },
        ])
        .toArray(),
    ]);

    const emptyUser = () => ({
      cost: sumByCategory([]),
      calls: sumByCategory([]),
      speakingSessions: 0,
      oralEvals: 0,
      writtenEvals: 0,
    });
    const userMap = new Map<string, ReturnType<typeof emptyUser>>();
    function getOrCreate(userId: string | null) {
      const id = userId || UNATTRIBUTED;
      let entry = userMap.get(id);
      if (!entry) userMap.set(id, (entry = emptyUser()));
      return entry;
    }

    for (const row of costRows) {
      const u = getOrCreate(row.userId);
      u.cost[row.category] += row.cost;
      u.calls[row.category] += row.calls;
    }
    for (const s of sessions) {
      if (s.hasLive) getOrCreate(s.userId).speakingSessions += 1;
    }
    for (const r of evalCounts) {
      const u = getOrCreate(r._id.userId);
      if (r._id.module === 'oralExpression') u.oralEvals = r.count;
      else u.writtenEvals = r.count;
    }

    const uniqueIds = [...userMap.keys()].filter((id) => id !== UNATTRIBUTED);
    const emailMap = await fetchUserEmails(uniqueIds);

    const subByUser = new Map<string, { tier: string; status: string }>();
    if (uniqueIds.length > 0) {
      const subDocs = await db
        .collection('subscriptions')
        .find({ userId: { $in: uniqueIds } })
        .project({ userId: 1, tier: 1, status: 1 })
        .toArray();
      for (const doc of subDocs) {
        const uid = doc.userId as string | undefined;
        if (uid) {
          subByUser.set(uid, {
            tier: typeof doc.tier === 'string' ? doc.tier : 'free',
            status: typeof doc.status === 'string' ? doc.status : '',
          });
        }
      }
    }

    function normalizeTier(raw: string): 'free' | 'basic' | 'premium' {
      if (raw === 'basic' || raw === 'premium' || raw === 'free') return raw;
      return 'free';
    }

    const result = [...userMap.entries()]
      .map(([userId, data]) => {
        const sub = subByUser.get(userId);
        const subscriptionTier = normalizeTier(sub?.tier ?? 'free');
        const subscriptionStatus = sub?.status ?? '';
        const isPayingSubscriber =
          (subscriptionTier === 'basic' || subscriptionTier === 'premium') &&
          (subscriptionStatus === 'active' || subscriptionStatus === 'trialing');

        return {
          userId,
          userEmail: userId === UNATTRIBUTED ? 'Not linked to a user' : emailMap.get(userId) ?? userId,
          subscriptionTier,
          subscriptionStatus,
          isPayingSubscriber,
          speakingSessions: data.speakingSessions,
          speakingCost: round(data.cost.speaking, 4),
          transcriptions: data.calls.transcription,
          transcriptionCost: round(data.cost.transcription, 4),
          oralEvals: data.oralEvals,
          oralEvalCost: round(data.cost.oralEval, 4),
          writtenEvals: data.writtenEvals,
          writtenEvalCost: round(data.cost.writtenEval, 4),
          dailyRitualEvents: data.calls.dailyRitual,
          dailyRitualCost: round(data.cost.dailyRitual, 4),
          guidedWritingEvents: data.calls.guidedWriting,
          guidedWritingCost: round(data.cost.guidedWriting, 4),
          otherEvents: data.calls.otherAi,
          otherAiCost: round(data.cost.otherAi, 4),
          totalCost: round(Object.values(data.cost).reduce((a, b) => a + b, 0), 4),
        };
      })
      .sort((a, b) => b.totalCost - a.totalCost);

    res.json(result);
  })
);

/**
 * Gemini usage overview — our-side estimate of spend by model and the list of
 * recent suspicious events (model not on whitelist). Powers the "Gemini usage"
 * tab in the owner dashboard. Used to detect key compromise early.
 */
router.get(
  '/gemini-usage',
  requireAuth,
  requireOwner,
  asyncHandler(async (_req: Request, res: Response) => {
    const db = await connectDB();

    const now = new Date();
    const todayStart = new Date(now);
    todayStart.setUTCHours(0, 0, 0, 0);
    const mtdStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

    const todayIso = todayStart.toISOString();
    const mtdIso = mtdStart.toISOString();

    const [todayAgg, mtdAgg, byModelMtd, recentSuspicious] = await Promise.all([
      db
        .collection('aiUsageEvents')
        .aggregate([
          { $match: { createdAt: { $gte: todayIso } } },
          { $group: { _id: '$source', costUsd: { $sum: '$costUsd' }, calls: { $sum: 1 } } },
        ])
        .toArray(),
      db
        .collection('aiUsageEvents')
        .aggregate([
          { $match: { createdAt: { $gte: mtdIso } } },
          { $group: { _id: '$source', costUsd: { $sum: '$costUsd' }, calls: { $sum: 1 } } },
        ])
        .toArray(),
      db
        .collection('aiUsageEvents')
        .aggregate([
          { $match: { createdAt: { $gte: mtdIso } } },
          {
            $group: {
              _id: '$model',
              costUsd: { $sum: '$costUsd' },
              calls: { $sum: 1 },
              promptTokens: { $sum: '$promptTokens' },
              completionTokens: { $sum: '$completionTokens' },
            },
          },
          { $sort: { costUsd: -1 } },
        ])
        .toArray(),
      db
        .collection('aiUsageEvents')
        .find({ suspicious: true })
        .sort({ createdAt: -1 })
        .limit(50)
        .toArray(),
    ]);

    const toBySource = (rows: any[]) => {
      const out: Record<string, { costUsd: number; calls: number }> = {};
      for (const r of rows) out[r._id] = { costUsd: r.costUsd ?? 0, calls: r.calls ?? 0 };
      return out;
    };

    const sumCost = (rows: any[]) => rows.reduce((a, r) => a + (r.costUsd ?? 0), 0);

    res.json({
      asOf: now.toISOString(),
      estimated: {
        todayUsd: Math.round(sumCost(todayAgg) * 10000) / 10000,
        mtdUsd: Math.round(sumCost(mtdAgg) * 10000) / 10000,
        todayBySource: toBySource(todayAgg),
        mtdBySource: toBySource(mtdAgg),
        mtdByModel: byModelMtd.map((r) => ({
          model: r._id,
          calls: r.calls,
          costUsd: Math.round((r.costUsd ?? 0) * 10000) / 10000,
          promptTokens: r.promptTokens ?? 0,
          completionTokens: r.completionTokens ?? 0,
        })),
      },
      suspicious: {
        count: recentSuspicious.length,
        events: recentSuspicious.map((e: any) => ({
          id: e._id?.toString(),
          createdAt: e.createdAt,
          model: e.model,
          source: e.source,
          userId: e.userId,
          costUsd: e.costUsd,
          promptTokens: e.promptTokens,
          completionTokens: e.completionTokens,
        })),
      },
      // Placeholder — real numbers come from GCP Cloud Billing API once a
      // service account is configured. Owner-side will show "—" until wired.
      gcpBilling: null as null | { todayUsd: number; mtdUsd: number; projectedMonthUsd: number },
    });
  })
);

export default router;

