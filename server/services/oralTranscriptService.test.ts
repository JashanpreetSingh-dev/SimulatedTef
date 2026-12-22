import { describe, it, expect, vi, beforeEach } from 'vitest';
import { UnrecoverableError } from 'bullmq';

const { fetchMock, generateContent } = vi.hoisted(() => {
  process.env.GEMINI_API_KEY = 'test-key';
  return { fetchMock: vi.fn(), generateContent: vi.fn() };
});

vi.stubGlobal('fetch', fetchMock);
vi.mock('./aiUsageEventService', () => ({ recordAiUsageFromGeminiResponse: vi.fn() }));
vi.mock('@google/genai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@google/genai')>()),
  GoogleGenAI: class {
    models = { generateContent };
  },
}));

import { resolveOralTranscript } from './oralTranscriptService';

const fluency = { hesitation_rate: 'low' };
const job = { recordingUrl: 'https://s3.test/rec1', userId: 'u1', liveTranscript: 'User: Combien ?' };
const reply = (transcript: string) => ({
  text: JSON.stringify({ transcript, fluency_analysis: fluency }),
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  fetchMock.mockImplementation(
    async () => new Response('audio', { headers: { 'content-type': 'audio/webm;codecs=opus' } })
  );
});

describe('resolveOralTranscript', () => {
  it('transcribes the stored recording with its real mime type', async () => {
    generateContent.mockResolvedValue(reply('User: Quel est le prix ?\nExaminer: Pourquoi ?'));

    expect(await resolveOralTranscript(job)).toEqual({
      transcript: 'User: Quel est le prix ?\nExaminer: Pourquoi ?',
      fluencyAnalysis: fluency,
      questionCount: 2, // "Quel" + "?", candidate lines only
      fromRecording: true,
    });
    expect(fetchMock.mock.calls[0][0]).toBe('https://s3.test/rec1');
    expect(generateContent.mock.calls[0][0].contents[0].parts[0].inlineData).toEqual({
      mimeType: 'audio/webm',
      data: Buffer.from('audio').toString('base64'),
    });
  });

  it.each([
    ['transcription fails', () => generateContent.mockRejectedValue(new Error('503'))],
    ['transcription is empty', () => generateContent.mockResolvedValue(reply(''))],
  ])('falls back to the live transcript without fluency when %s', async (_name, arrange) => {
    arrange();
    expect(await resolveOralTranscript(job)).toEqual({
      transcript: 'User: Combien ?',
      fluencyAnalysis: undefined,
      questionCount: 2,
      fromRecording: false,
    });
  });

  it('fails instead of grading on the live transcript when the recording cannot be loaded', async () => {
    fetchMock.mockResolvedValue(new Response('denied', { status: 403 }));
    await expect(resolveOralTranscript(job)).rejects.toThrow('403');
  });

  it('limits how long a transcription call can hang', async () => {
    generateContent.mockResolvedValue(reply('User: Bonjour'));
    await resolveOralTranscript(job);
    expect(generateContent.mock.calls[0][0].config.httpOptions).toEqual({ timeout: 120_000 });
  });

  it('retries a failed call but not a silent recording when there is no live transcript', async () => {
    const silentJob = { ...job, liveTranscript: undefined };
    generateContent.mockRejectedValueOnce(new Error('503'));
    await expect(resolveOralTranscript(silentJob)).rejects.toThrow('503');

    generateContent.mockResolvedValueOnce(reply(''));
    await expect(resolveOralTranscript(silentJob)).rejects.toBeInstanceOf(UnrecoverableError);
  });
});
