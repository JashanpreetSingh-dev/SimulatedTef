import { describe, it, expect, vi, beforeEach } from 'vitest';

const { state, evaluateResponse, transcribeRecording } = vi.hoisted(() => ({
  state: { process: undefined as undefined | ((job: any) => Promise<any>) },
  evaluateResponse: vi.fn(),
  transcribeRecording: vi.fn(),
}));

vi.mock('bullmq', async (importOriginal) => ({
  ...(await importOriginal<typeof import('bullmq')>()),
  Worker: class {
    constructor(_name: string, process: any) {
      state.process = process;
    }
    on() {}
  },
}));
vi.mock('../config/redis', () => ({
  connection: {},
  redis: { status: 'ready', publish: vi.fn(async () => 1) },
}));
vi.mock('../db/connection', () => ({ connectDB: vi.fn() }));
vi.mock('../services/geminiEvaluation', () => ({ evaluateResponse }));
vi.mock('../services/transcriptionService', () => ({ transcribeRecording }));
vi.mock('../services/resultsService', () => ({
  resultsService: { create: async () => ({ _id: 'result1' }) },
}));

vi.stubGlobal('fetch', async () => new Response('a', { headers: { 'content-type': 'audio/webm' } }));

import { startWorker } from './evaluationWorker';
import { countQuestionMarkers } from '../../services/oralEvaluationContract';

const transcript = 'User: Quel est le prix ?\nExaminer: 20 dollars.';
const fluency = { hesitation_rate: 'low' };
const baseData = {
  section: 'OralExpression', prompt: 'P', scenarioId: 7, timeLimitSec: 240, userId: 'u1',
  recordingId: 'rec1', mode: 'partB', title: 'T', eo2RemainingSeconds: 12,
};
const recordingUrl = 'https://s3.test/rec1';
const makeJob = (data: any) => {
  const job: any = { id: '1', data, updateProgress: vi.fn(async () => {}) };
  job.updateData = vi.fn(async (next: any) => { job.data = next; });
  return job;
};

startWorker();

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  transcribeRecording.mockResolvedValue({ transcript, fluency_analysis: fluency });
  evaluateResponse.mockImplementation(async () => ({ score: 400 }));
});

describe('evaluation worker, oral jobs', () => {
  it('grades a worker-transcribed job on the same inputs as a client-transcribed one', async () => {
    // What the browser used to submit after transcribing
    await state.process!(makeJob({
      ...baseData, transcript, fluencyAnalysis: fluency, questionCount: countQuestionMarkers(transcript),
    }));
    expect(transcribeRecording).not.toHaveBeenCalled();

    await state.process!(makeJob({ ...baseData, recordingUrl, liveTranscript: 'User: brouillon' }));
    expect(transcribeRecording).toHaveBeenCalledTimes(1);

    expect(evaluateResponse.mock.calls[1]).toEqual(evaluateResponse.mock.calls[0]);
  });

  it('does not transcribe again when grading fails and the job is retried', async () => {
    const job = makeJob({ ...baseData, recordingUrl });
    evaluateResponse.mockRejectedValueOnce(new Error('503'));
    await expect(state.process!(job)).rejects.toThrow('503');

    await state.process!(job);
    expect(transcribeRecording).toHaveBeenCalledTimes(1);
    expect(evaluateResponse.mock.calls[1]).toEqual(evaluateResponse.mock.calls[0]);
  });

  it('transcribes again on retry when the first attempt used the live transcript', async () => {
    const job = makeJob({ ...baseData, recordingUrl, liveTranscript: 'User: brouillon' });
    transcribeRecording.mockRejectedValueOnce(new Error('503'));
    evaluateResponse.mockRejectedValueOnce(new Error('503'));
    await expect(state.process!(job)).rejects.toThrow('503');

    await state.process!(job);
    expect(evaluateResponse.mock.calls.map((args) => args[2])).toEqual(['User: brouillon', transcript]);
  });
});
