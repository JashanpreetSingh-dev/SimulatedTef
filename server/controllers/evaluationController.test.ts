import { describe, it, expect, vi, beforeEach } from 'vitest';

const { add, findById } = vi.hoisted(() => ({ add: vi.fn(), findById: vi.fn() }));

vi.mock('../jobs/evaluationQueue', () => ({ evaluationQueue: { add } }));
vi.mock('../services/resultsService', () => ({ resultsService: {} }));
vi.mock('../services/userUsageService', () => ({ userUsageService: {} }));
vi.mock('../services/recordingsService', () => ({ recordingsService: { findById } }));
vi.mock('../services/s3Service', () => ({
  s3Service: { getPresignedUrl: async (key: string) => `https://s3.test/${key}` },
}));

import { evaluationController } from './evaluationController';

const body = {
  section: 'OralExpression', prompt: 'P', scenarioId: 1, timeLimitSec: 60,
  recordingId: 'rec1', liveTranscript: 'User: Bonjour',
};

const submit = (requestBody: any) =>
  new Promise<{ status: number; json: any }>((resolve, reject) => {
    let status = 200;
    const res: any = {
      status(code: number) { status = code; return res; },
      json(json: any) { resolve({ status, json }); return res; },
    };
    (evaluationController.submitJob as any)({ body: requestBody, userId: 'u1' }, res, reject);
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  add.mockResolvedValue({ id: '1' });
  findById.mockResolvedValue({ s3Key: 'k' });
});

describe('submitJob, speaking', () => {
  it('queues a recording with a download link and the live fallback', async () => {
    expect((await submit(body)).status).toBe(202);
    expect(findById).toHaveBeenCalledWith('rec1', 'u1');
    expect(add.mock.calls[0][1]).toMatchObject({
      recordingUrl: 'https://s3.test/k', liveTranscript: 'User: Bonjour', recordingId: 'rec1',
    });
  });

  it("rejects a recording that isn't the user's", async () => {
    findById.mockResolvedValue(null);
    expect((await submit(body)).status).toBe(404);
    expect(add).not.toHaveBeenCalled();
  });

  it('leaves submissions that include a transcript as they were', async () => {
    expect((await submit({ ...body, transcript: 'User: Salut' })).status).toBe(202);
    expect(findById).not.toHaveBeenCalled();
    expect(add.mock.calls[0][1].recordingUrl).toBeUndefined();
  });
});
