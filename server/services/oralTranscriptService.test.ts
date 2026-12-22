import { describe, it, expect, vi, beforeEach } from 'vitest';
import { UnrecoverableError } from 'bullmq';

const { findById, downloadFile, generateContent } = vi.hoisted(() => {
  process.env.GEMINI_API_KEY = 'test-key';
  return { findById: vi.fn(), downloadFile: vi.fn(), generateContent: vi.fn() };
});

vi.mock('./recordingsService', () => ({ recordingsService: { findById } }));
vi.mock('./s3Service', () => ({ s3Service: { downloadFile } }));
vi.mock('./aiUsageEventService', () => ({ recordAiUsageFromGeminiResponse: vi.fn() }));
vi.mock('@google/genai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@google/genai')>()),
  GoogleGenAI: class {
    models = { generateContent };
  },
}));

import { resolveOralTranscript } from './oralTranscriptService';

const fluency = { hesitation_rate: 'low' };
const job = { recordingId: 'rec1', userId: 'u1', liveTranscript: 'User: Combien ?' };
const reply = (transcript: string) => ({
  text: JSON.stringify({ transcript, fluency_analysis: fluency }),
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  findById.mockResolvedValue({ s3Key: 'k', contentType: 'audio/webm;codecs=opus' });
  downloadFile.mockResolvedValue(Buffer.from('audio'));
});

describe('resolveOralTranscript', () => {
  it('transcribes the stored recording with its real mime type', async () => {
    generateContent.mockResolvedValue(reply('User: Quel est le prix ?\nExaminer: Pourquoi ?'));

    expect(await resolveOralTranscript(job)).toEqual({
      transcript: 'User: Quel est le prix ?\nExaminer: Pourquoi ?',
      fluencyAnalysis: fluency,
      questionCount: 2, // "Quel" + "?", candidate lines only
    });
    expect(findById).toHaveBeenCalledWith('rec1', 'u1');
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
    });
  });

  it('fails instead of grading on the live transcript when the recording cannot be loaded', async () => {
    downloadFile.mockRejectedValue(new Error('S3 down'));
    await expect(resolveOralTranscript(job)).rejects.toThrow('S3 down');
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
