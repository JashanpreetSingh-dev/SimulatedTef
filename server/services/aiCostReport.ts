/**
 * AI cost reporting for the owner dashboard.
 *
 * `aiUsageEvents` is the source of truth: the server writes one event per Gemini
 * call. Older periods predate parts of that, so they fall back to the costs that
 * were stored on conversation logs (speaking) and results (grading). Each period
 * uses exactly one source per category, so nothing is counted twice.
 */

import type { Db } from 'mongodb';

export type CostCategory =
  | 'speaking'
  | 'transcription'
  | 'oralEval'
  | 'writtenEval'
  | 'dailyRitual'
  | 'guidedWriting'
  | 'otherAi';

export const COST_CATEGORIES: readonly CostCategory[] = [
  'speaking',
  'transcription',
  'oralEval',
  'writtenEval',
  'dailyRitual',
  'guidedWriting',
  'otherAi',
];

export interface CostRow {
  userId: string | null;
  day: string;
  category: CostCategory;
  cost: number;
  calls: number;
}

export function categoryFor(source: string, module?: string | null): CostCategory {
  switch (source) {
    case 'oralLive':
      return 'speaking';
    case 'transcribe':
      return 'transcription';
    case 'evaluation':
      return module === 'writtenExpression' ? 'writtenEval' : 'oralEval';
    case 'dailyRitualDeck':
      return 'dailyRitual';
    case 'guidedWritingFeedback':
      return 'guidedWriting';
    default:
      return 'otherAi';
  }
}

export function sumByCategory(rows: CostRow[]): Record<CostCategory, number> {
  const totals = Object.fromEntries(COST_CATEGORIES.map((c) => [c, 0])) as Record<CostCategory, number>;
  for (const row of rows) totals[row.category] += row.cost;
  return totals;
}

/** Grading events written before they carried a module; results.aiCost covers that period. */
const LEGACY_GRADING = { source: 'evaluation', module: { $exists: false } };

const firstEventCache = new Map<string, string>();

/** When events start covering a category. Undefined while there are none yet. */
async function firstEventAt(db: Db, key: string, filter: object): Promise<string | undefined> {
  const cached = firstEventCache.get(key);
  if (cached) return cached;
  const [event] = await db
    .collection('aiUsageEvents')
    .find(filter)
    .sort({ createdAt: 1 })
    .limit(1)
    .project({ createdAt: 1 })
    .toArray();
  if (event?.createdAt) firstEventCache.set(key, event.createdAt);
  return event?.createdAt;
}

function rangeBefore(since: string, until: string, cutoff: string | undefined) {
  return cutoff && cutoff <= until ? { $gte: since, $lt: cutoff } : { $gte: since, $lte: until };
}

/** Cost per user, day and category. `dayExpr` turns a date field into its day key. */
export async function loadCostRows(
  db: Db,
  since: string,
  until: string,
  dayExpr: (field: string) => object,
): Promise<CostRow[]> {
  const [liveFrom, gradingFrom] = await Promise.all([
    firstEventAt(db, 'oralLive', { source: 'oralLive' }),
    firstEventAt(db, 'evaluation', { source: 'evaluation', module: { $exists: true } }),
  ]);

  const [events, legacySpeaking, legacyGrading] = await Promise.all([
    db
      .collection('aiUsageEvents')
      .aggregate([
        { $match: { createdAt: { $gte: since, $lte: until }, $nor: [LEGACY_GRADING] } },
        {
          $group: {
            _id: { userId: '$userId', day: dayExpr('createdAt'), source: '$source', module: '$module' },
            cost: { $sum: '$costUsd' },
            calls: { $sum: 1 },
          },
        },
      ])
      .toArray(),
    db
      .collection('conversationLogs')
      .aggregate([
        { $match: { startedAt: rangeBefore(since, until, liveFrom) } },
        {
          $group: {
            _id: { userId: '$userId', day: dayExpr('startedAt') },
            cost: { $sum: '$metrics.totalCost' },
            calls: { $sum: 1 },
          },
        },
      ])
      .toArray(),
    db
      .collection('results')
      .aggregate([
        {
          $match: {
            createdAt: rangeBefore(since, until, gradingFrom),
            module: { $in: ['oralExpression', 'writtenExpression'] },
            aiCost: { $gt: 0 },
          },
        },
        {
          $group: {
            _id: { userId: '$userId', day: dayExpr('createdAt'), module: '$module' },
            cost: { $sum: '$aiCost' },
            calls: { $sum: 1 },
          },
        },
      ])
      .toArray(),
  ]);

  const toRow = (r: any, category: CostCategory): CostRow => ({
    userId: r._id.userId || null,
    day: r._id.day,
    category,
    cost: r.cost ?? 0,
    calls: r.calls ?? 0,
  });

  return [
    ...events.map((r) => toRow(r, categoryFor(r._id.source, r._id.module))),
    ...legacySpeaking.map((r) => toRow(r, 'speaking')),
    ...legacyGrading.map((r) => toRow(r, categoryFor('evaluation', r._id.module))),
  ];
}

export type SessionMode = 'partA' | 'partB' | 'full';

export interface SessionCost {
  sessionId: string;
  userId: string | null;
  module: 'oralExpression' | 'writtenExpression';
  mode: SessionMode;
  startedAt: string;
  /** Seconds. */
  duration: number;
  status: string;
  liveCostA: number;
  liveCostB: number;
  transcriptionCost: number;
  gradingCost: number;
  totalCost: number;
  turns: number;
  liveInputTokens: number;
  liveOutputTokens: number;
  hasLive: boolean;
  graded: boolean;
  /** False for sessions from before per-session tracking, where only the live cost is known. */
  fullyTracked: boolean;
}

/** One document per session, as grouped from aiUsageEvents. */
export interface SessionEventGroup {
  _id: string;
  userId: string | null;
  module: string | null;
  mode: string | null;
  startedAt: string;
  liveStart: string | null;
  liveEnd: string | null;
  liveCostA: number;
  liveCostB: number;
  transcriptionCost: number;
  gradingCost: number;
  gradingCalls: number;
  turns: number;
  liveInputTokens: number;
  liveOutputTokens: number;
}

export interface SessionLog {
  sessionId: string;
  userId: string;
  examType: string;
  startedAt: string;
  duration?: number;
  status: string;
  metrics?: {
    totalCost?: number;
    totalBilledPromptTokens?: number;
    totalCompletionTokens?: number;
    aiMessageCount?: number;
  };
}

function toMode(value: string | null | undefined): SessionMode {
  return value === 'partA' || value === 'partB' ? value : 'full';
}

/** Merge event groups with conversation logs, newest first. */
export function buildSessionCosts(groups: SessionEventGroup[], logs: SessionLog[]): SessionCost[] {
  const logById = new Map(logs.map((l) => [l.sessionId, l]));
  const tracked = new Set(groups.map((g) => g._id));

  const sessions: SessionCost[] = groups.map((g) => {
    const log = logById.get(g._id);
    const graded = g.gradingCalls > 0;
    const liveSpan = g.liveStart && g.liveEnd ? (Date.parse(g.liveEnd) - Date.parse(g.liveStart)) / 1000 : 0;
    return {
      sessionId: g._id,
      userId: g.userId,
      module: g.module === 'writtenExpression' ? 'writtenExpression' : 'oralExpression',
      mode: toMode(g.mode),
      startedAt: log?.startedAt ?? g.startedAt,
      duration: Math.round(log?.duration ?? liveSpan),
      status: graded ? 'completed' : log && log.status !== 'completed' ? log.status : 'not graded',
      liveCostA: g.liveCostA,
      liveCostB: g.liveCostB,
      transcriptionCost: g.transcriptionCost,
      gradingCost: g.gradingCost,
      totalCost: g.liveCostA + g.liveCostB + g.transcriptionCost + g.gradingCost,
      turns: g.turns,
      liveInputTokens: g.liveInputTokens,
      liveOutputTokens: g.liveOutputTokens,
      hasLive: g.turns > 0,
      graded,
      fullyTracked: true,
    };
  });

  for (const log of logs) {
    if (tracked.has(log.sessionId)) continue;
    const mode = toMode(log.examType);
    const cost = log.metrics?.totalCost ?? 0;
    sessions.push({
      sessionId: log.sessionId,
      userId: log.userId,
      module: 'oralExpression',
      mode,
      startedAt: log.startedAt,
      duration: Math.round(log.duration ?? 0),
      status: log.status,
      liveCostA: mode === 'partB' ? 0 : cost,
      liveCostB: mode === 'partB' ? cost : 0,
      transcriptionCost: 0,
      gradingCost: 0,
      totalCost: cost,
      turns: log.metrics?.aiMessageCount ?? 0,
      liveInputTokens: log.metrics?.totalBilledPromptTokens ?? 0,
      liveOutputTokens: log.metrics?.totalCompletionTokens ?? 0,
      hasLive: true,
      graded: false,
      fullyTracked: false,
    });
  }

  return sessions.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export interface SessionAverage {
  module: SessionCost['module'];
  mode: SessionMode;
  sessions: number;
  live: number;
  transcription: number;
  grading: number;
  total: number;
}

/** Average cost of a finished session by type. Skips regrades, unfinished and partly tracked sessions. */
export function averageSessionCosts(sessions: SessionCost[]): SessionAverage[] {
  const byType = new Map<string, SessionAverage>();
  for (const s of sessions) {
    if (!s.fullyTracked || !s.graded) continue;
    if (s.module === 'oralExpression' && !s.hasLive) continue;
    const key = `${s.module}:${s.mode}`;
    const sum = byType.get(key) ?? {
      module: s.module, mode: s.mode, sessions: 0, live: 0, transcription: 0, grading: 0, total: 0,
    };
    sum.sessions += 1;
    sum.live += s.liveCostA + s.liveCostB;
    sum.transcription += s.transcriptionCost;
    sum.grading += s.gradingCost;
    sum.total += s.totalCost;
    byType.set(key, sum);
  }
  return [...byType.values()]
    .map((a) => ({
      ...a,
      live: a.live / a.sessions,
      transcription: a.transcription / a.sessions,
      grading: a.grading / a.sessions,
      total: a.total / a.sessions,
    }))
    .sort((a, b) => `${a.module}:${a.mode}`.localeCompare(`${b.module}:${b.mode}`));
}

/** Grading can finish after the range ends, so look slightly past both edges. */
const EDGE_MS = 6 * 60 * 60 * 1000;

const sumIf = (condition: object, value: string | number) => ({ $sum: { $cond: [condition, value, 0] } });
const isLive = { $eq: ['$source', 'oralLive'] };

export async function loadSessionCosts(
  db: Db,
  since: string,
  until: string,
  userId?: string,
): Promise<SessionCost[]> {
  const from = new Date(Date.parse(since) - EDGE_MS).toISOString();
  const to = new Date(Date.parse(until) + EDGE_MS).toISOString();
  const userMatch = userId ? { userId } : {};

  const [groups, logs] = await Promise.all([
    db
      .collection('aiUsageEvents')
      .aggregate<SessionEventGroup>([
        { $match: { createdAt: { $gte: from, $lte: to }, sessionId: { $type: 'string' }, ...userMatch } },
        {
          $group: {
            _id: '$sessionId',
            userId: { $first: '$userId' },
            module: { $max: '$module' },
            mode: { $max: '$mode' },
            startedAt: { $min: '$createdAt' },
            liveStart: { $min: { $cond: [isLive, '$createdAt', null] } },
            liveEnd: { $max: { $cond: [isLive, '$createdAt', null] } },
            liveCostA: sumIf({ $and: [isLive, { $ne: ['$part', 'B'] }] }, '$costUsd'),
            liveCostB: sumIf({ $and: [isLive, { $eq: ['$part', 'B'] }] }, '$costUsd'),
            transcriptionCost: sumIf({ $eq: ['$source', 'transcribe'] }, '$costUsd'),
            gradingCost: sumIf({ $eq: ['$source', 'evaluation'] }, '$costUsd'),
            gradingCalls: sumIf({ $eq: ['$source', 'evaluation'] }, 1),
            turns: sumIf(isLive, 1),
            liveInputTokens: sumIf(isLive, '$promptTokens'),
            liveOutputTokens: sumIf(isLive, '$completionTokens'),
          },
        },
      ])
      .toArray(),
    db
      .collection('conversationLogs')
      .find({ startedAt: { $gte: from, $lte: to }, ...userMatch })
      .project<SessionLog>({
        sessionId: 1, userId: 1, examType: 1, startedAt: 1, duration: 1, status: 1,
        'metrics.totalCost': 1,
        'metrics.totalBilledPromptTokens': 1,
        'metrics.totalCompletionTokens': 1,
        'metrics.aiMessageCount': 1,
      })
      .toArray(),
  ]);

  return buildSessionCosts(groups, logs).filter((s) => s.startedAt >= since && s.startedAt <= until);
}
