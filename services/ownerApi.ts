import { authenticatedFetchJSON } from './authenticatedFetch';

const API_BASE = `${import.meta.env.VITE_BACKEND_URL || 'http://localhost:3001'}/api/owner`;

/** IANA zone for owner chart bucketing (Mongo $dateToString). */
export function getBrowserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function localYmdStartIso(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d, 0, 0, 0, 0).toISOString();
}

function localYmdEndIso(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d, 23, 59, 59, 999).toISOString();
}

function inclusiveLocalDayCount(startYmd: string, endYmd: string): number {
  const [s, e] = startYmd <= endYmd ? [startYmd, endYmd] : [endYmd, startYmd];
  const [ys, ms, ds] = s.split('-').map(Number);
  const [ye, me, de] = e.split('-').map(Number);
  const t1 = new Date(ys, ms - 1, ds).getTime();
  const t2 = new Date(ye, me - 1, de).getTime();
  return Math.floor((t2 - t1) / 86400000) + 1;
}

/** Query string: local calendar bounds + IANA zone for chart series. */
export function buildOwnerDateRangeQuery(startDate: string, endDate: string): string {
  const [s, e] = startDate <= endDate ? [startDate, endDate] : [endDate, startDate];
  const params = new URLSearchParams();
  params.set('since', localYmdStartIso(s));
  params.set('until', localYmdEndIso(e));
  params.set('startDate', s);
  params.set('endDate', e);
  params.set('totalDays', String(inclusiveLocalDayCount(s, e)));
  params.set('timeZone', getBrowserTimeZone());
  return params.toString();
}

// --- Response types ---

export interface OwnerStats {
  users: {
    total: number;
    d2c: number;
    org: number;
  };
  subscriptions: {
    free: number;
    basic: number;
    premium: number;
    canceled: number;
  };
  activity: {
    speakingSessions: number;
    evaluations: number;
    writingFeedback: number;
    mockExams: number;
  };
  cost: {
    /** Live conversations */
    speaking: number;
    transcription: number;
    oralEval: number;
    writtenEval: number;
    /** Gemini daily ritual deck generation */
    dailyRitual: number;
    /** Guided writing on-demand feedback */
    guidedWriting: number;
    /** Assignment titles and anything else */
    otherAi: number;
    total: number;
  };
}

export interface ActivityChart {
  labels: string[];
  speaking: number[];
  evaluations: number[];
  newSignups: number[];
}

export interface CostBreakdown {
  labels: string[];
  speaking: number[];
  transcription: number[];
  oralEval: number[];
  writtenEval: number[];
  dailyRitual: number[];
  guidedWriting: number[];
  /** Assignment titles and other misc `aiUsageEvents` */
  otherAi: number[];
}

export interface SessionHealth {
  completed: number;
  abandoned: number;
  failed: number;
  avgDurationSeconds: number;
  avgTokensPerSession: number;
  totalCostThisMonth: number;
}

export type SessionMode = 'partA' | 'partB' | 'full';

export interface SessionCost {
  sessionId: string;
  userId: string | null;
  userEmail: string;
  module: 'oralExpression' | 'writtenExpression';
  mode: SessionMode;
  startedAt: string;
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
  /** False for sessions from before per-session tracking: only the live cost is known */
  fullyTracked: boolean;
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

export interface SessionCosts {
  /** Sessions in the range; `sessions` holds only the most recent */
  total: number;
  averages: SessionAverage[];
  sessions: SessionCost[];
}

export interface UserCost {
  userId: string;
  userEmail: string;
  /** From `subscriptions` collection */
  subscriptionTier: 'free' | 'basic' | 'premium';
  subscriptionStatus: string;
  /** Paid tier with Stripe status active or trialing */
  isPayingSubscriber: boolean;
  speakingSessions: number;
  speakingCost: number;
  transcriptions: number;
  transcriptionCost: number;
  oralEvals: number;
  oralEvalCost: number;
  writtenEvals: number;
  writtenEvalCost: number;
  dailyRitualEvents: number;
  dailyRitualCost: number;
  guidedWritingEvents: number;
  guidedWritingCost: number;
  otherEvents: number;
  otherAiCost: number;
  totalCost: number;
}

// --- Fetch helpers ---

export async function fetchOwnerStats(
  getToken: () => Promise<string | null>,
  startDate: string,
  endDate: string
): Promise<OwnerStats> {
  const q = buildOwnerDateRangeQuery(startDate, endDate);
  return authenticatedFetchJSON<OwnerStats>(`${API_BASE}/stats?${q}`, { getToken });
}

export async function fetchActivityChart(
  getToken: () => Promise<string | null>,
  startDate: string,
  endDate: string
): Promise<ActivityChart> {
  const q = buildOwnerDateRangeQuery(startDate, endDate);
  return authenticatedFetchJSON<ActivityChart>(`${API_BASE}/activity-chart?${q}`, { getToken });
}

export async function fetchCostBreakdown(
  getToken: () => Promise<string | null>,
  startDate: string,
  endDate: string
): Promise<CostBreakdown> {
  const q = buildOwnerDateRangeQuery(startDate, endDate);
  return authenticatedFetchJSON<CostBreakdown>(`${API_BASE}/cost-breakdown?${q}`, { getToken });
}

export async function fetchSessionHealth(
  getToken: () => Promise<string | null>
): Promise<SessionHealth> {
  return authenticatedFetchJSON<SessionHealth>(`${API_BASE}/session-health`, {
    getToken,
  });
}

export async function fetchUserCosts(
  getToken: () => Promise<string | null>,
  startDate: string,
  endDate: string
): Promise<UserCost[]> {
  const q = buildOwnerDateRangeQuery(startDate, endDate);
  return authenticatedFetchJSON<UserCost[]>(`${API_BASE}/user-costs?${q}`, { getToken });
}

export async function fetchSessionCosts(
  getToken: () => Promise<string | null>,
  startDate: string,
  endDate: string,
  options: { limit?: number; userId?: string } = {}
): Promise<SessionCosts> {
  const params = new URLSearchParams(buildOwnerDateRangeQuery(startDate, endDate));
  params.set('limit', String(options.limit ?? 50));
  if (options.userId) params.set('userId', options.userId);
  return authenticatedFetchJSON<SessionCosts>(`${API_BASE}/session-costs?${params}`, { getToken });
}

export interface GeminiUsage {
  asOf: string;
  estimated: {
    todayUsd: number;
    mtdUsd: number;
    todayBySource: Record<string, { costUsd: number; calls: number }>;
    mtdBySource: Record<string, { costUsd: number; calls: number }>;
    mtdByModel: Array<{
      model: string;
      calls: number;
      costUsd: number;
      promptTokens: number;
      completionTokens: number;
    }>;
  };
  suspicious: {
    count: number;
    events: Array<{
      id: string;
      createdAt: string;
      model: string;
      source: string;
      userId: string | null;
      costUsd: number;
      promptTokens: number;
      completionTokens: number;
    }>;
  };
  gcpBilling: null | { todayUsd: number; mtdUsd: number; projectedMonthUsd: number };
}

export async function fetchGeminiUsage(
  getToken: () => Promise<string | null>
): Promise<GeminiUsage> {
  return authenticatedFetchJSON<GeminiUsage>(`${API_BASE}/gemini-usage`, { getToken });
}
