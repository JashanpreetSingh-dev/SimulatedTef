import { describe, it, expect } from 'vitest';
import {
  averageSessionCosts,
  buildSessionCosts,
  categoryFor,
  sumByCategory,
  type SessionEventGroup,
  type SessionLog,
} from './aiCostReport';

const group = (overrides: Partial<SessionEventGroup> = {}): SessionEventGroup => ({
  _id: 's1', userId: 'u1', module: 'oralExpression', mode: 'partA',
  startedAt: '2026-12-22T10:00:00.000Z',
  liveStart: '2026-12-22T10:00:00.000Z', liveEnd: '2026-12-22T10:04:00.000Z',
  liveCostA: 0.12, liveCostB: 0, transcriptionCost: 0.01, gradingCost: 0.013, gradingCalls: 1,
  turns: 12, liveInputTokens: 40000, liveOutputTokens: 3000,
  ...overrides,
});

const log = (overrides: Partial<SessionLog> = {}): SessionLog => ({
  sessionId: 's1', userId: 'u1', examType: 'partA', startedAt: '2026-12-22T09:59:50.000Z',
  duration: 250, status: 'completed', metrics: { totalCost: 0.12 },
  ...overrides,
});

describe('categoryFor', () => {
  it('splits grading by module', () => {
    expect(categoryFor('evaluation', 'oralExpression')).toBe('oralEval');
    expect(categoryFor('evaluation', 'writtenExpression')).toBe('writtenEval');
  });

  it('keeps speaking and transcription out of the catch-all', () => {
    expect(categoryFor('oralLive')).toBe('speaking');
    expect(categoryFor('transcribe')).toBe('transcription');
    expect(categoryFor('assignmentTitle')).toBe('otherAi');
  });
});

describe('sumByCategory', () => {
  it('adds rows up per category', () => {
    const row = { userId: 'u1', day: '2026-12-22', calls: 1 };
    const totals = sumByCategory([
      { ...row, category: 'speaking', cost: 0.1 },
      { ...row, category: 'speaking', cost: 0.2 },
      { ...row, category: 'oralEval', cost: 0.05 },
    ]);
    expect(totals.speaking).toBeCloseTo(0.3);
    expect(totals.oralEval).toBe(0.05);
    expect(totals.otherAi).toBe(0);
  });
});

describe('buildSessionCosts', () => {
  it('totals every step and does not count the conversation log again', () => {
    const [session, ...rest] = buildSessionCosts([group()], [log()]);
    expect(rest).toEqual([]);
    expect(session.totalCost).toBeCloseTo(0.143);
    expect(session.duration).toBe(250);
    expect(session.status).toBe('completed');
  });

  it('keeps the two sections of a full exam apart', () => {
    const [session] = buildSessionCosts([group({ mode: 'full', liveCostB: 0.2 })], []);
    expect(session).toMatchObject({ mode: 'full', liveCostA: 0.12, liveCostB: 0.2, duration: 240 });
    expect(session.totalCost).toBeCloseTo(0.343);
  });

  it('marks older sessions as only partly tracked', () => {
    const [session] = buildSessionCosts([], [log({ examType: 'partB' })]);
    expect(session).toMatchObject({ fullyTracked: false, liveCostA: 0, liveCostB: 0.12, totalCost: 0.12 });
  });
});

describe('averageSessionCosts', () => {
  it('averages graded sessions and skips regrades, unfinished and older ones', () => {
    const sessions = buildSessionCosts(
      [
        group({ _id: 'a' }),
        group({ _id: 'b', liveCostA: 0.22 }),
        group({ _id: 'regrade', turns: 0, liveCostA: 0 }),
        group({ _id: 'unfinished', gradingCalls: 0, gradingCost: 0 }),
      ],
      [log({ sessionId: 'old' })],
    );
    const averages = averageSessionCosts(sessions);
    expect(averages).toHaveLength(1);
    expect(averages[0].sessions).toBe(2);
    expect(averages[0].live).toBeCloseTo(0.17);
    expect(averages[0].total).toBeCloseTo(0.193);
  });
});
