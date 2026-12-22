/**
 * Gemini transcription of oral exam recordings.
 *
 * Shared by POST /api/transcribe (history recheck, upload-failure fallback) and
 * the evaluation worker, so both produce the same transcript for the grader.
 */

import { GoogleGenAI, Type } from '@google/genai';
import { recordAiUsageFromGeminiResponse, type AiUsageContext } from './aiUsageEventService';

const MODEL = 'gemini-3.8-flash';
const TIMEOUT_MS = 120_000;

export interface TranscriptionResult {
  transcript: string;
  fluency_analysis?: Record<string, unknown>;
}

let aiClient: GoogleGenAI | null = null;
function getAI(): GoogleGenAI {
  if (aiClient) return aiClient;
  const key = (process.env.GEMINI_API_KEY || process.env.API_KEY || '').trim();
  if (!key) throw new Error('GEMINI_API_KEY not configured on server');
  aiClient = new GoogleGenAI({ apiKey: key });
  return aiClient;
}

const PROMPT = [
  "You will receive an audio recording of a two-speaker conversation for a TEF Canada oral exam simulation.",
  "",
  "Speaker assumptions:",
  "- The FIRST voice that speaks is the HUMAN CANDIDATE (label: \"User:\").",
  "- The SECOND voice is the AI EXAMINER (label: \"Examiner:\").",
  "",
  "Your tasks (ALL required):",
  "1) Use your built-in diarization to separate speakers.",
  "2) Produce a clean, continuous transcript in FRENCH, with natural spacing and punctuation.",
  "3) Prefix each utterance or paragraph with either \"User:\" or \"Examiner:\" to indicate the speaker.",
  "4) Retain BOTH speakers' contributions in the transcript.",
  "",
  "STRICT TRANSCRIPTION RULES (VERY IMPORTANT):",
  "- Only transcribe words that are actually present in the AUDIO.",
  "- If the recording is short, the transcript MUST also be short.",
  "- Do NOT invent, extend, or continue the conversation beyond what is heard.",
  "- Do NOT repeat the same question or sentence many times unless the AUDIO itself clearly repeats it.",
  "- The \"Examiner:\" lines must reflect ONLY what the examiner voice says in the audio, nothing more.",
  "- CRITICAL — NO TRAILING REPETITION: The last 1–4 lines of the transcript must NOT be a repeat of any earlier lines. End the transcript exactly where the audio ends. Do not loop back or echo the final exchange.",
  "",
  "5) Do NOT add any explanations or commentary in the transcript—only the labeled dialogue text.",
  "",
  "6) Analyse ONLY the User's speech (the candidate) for fluency and disfluencies.",
  "   Consider: hesitations (\"euh\", long pauses, restarts), filler words, average pause duration, and self-corrections.",
  "",
  "IMPORTANT OUTPUT FORMAT:",
  "- You must return ONLY valid JSON matching this schema:",
  "{",
  "  \"transcript\": string,",
  "  \"fluency_analysis\": {",
  "    \"hesitation_rate\": string,",
  "    \"filler_words_per_min\": number,",
  "    \"average_pause_seconds\": number,",
  "    \"self_corrections\": number,",
  "    \"fluency_comment\": string",
  "  }",
  "}",
].join("\n");

const RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    transcript: { type: Type.STRING },
    fluency_analysis: {
      type: Type.OBJECT,
      properties: {
        hesitation_rate: { type: Type.STRING },
        filler_words_per_min: { type: Type.NUMBER },
        average_pause_seconds: { type: Type.NUMBER },
        self_corrections: { type: Type.NUMBER },
        fluency_comment: { type: Type.STRING },
      },
    },
  },
};

/**
 * Gemini diarization sometimes echoes the final exchange at the end of the transcript.
 * This strips any trailing block of lines that is an exact duplicate of the block before it.
 */
function deduplicateTrailingLines(transcript: string): string {
  const lines = transcript.split('\n').map(l => l.trim()).filter(Boolean);
  for (let blockSize = 1; blockSize <= Math.floor(lines.length / 2); blockSize++) {
    const tail = lines.slice(-blockSize);
    const preceding = lines.slice(-blockSize * 2, -blockSize);
    if (preceding.length !== blockSize) break;
    const normalize = (s: string) => s.replace(/^(User|Examiner):\s*/i, '').toLowerCase().replace(/\s+/g, ' ').trim();
    if (tail.every((line, i) => normalize(line) === normalize(preceding[i]))) {
      return lines.slice(0, -blockSize).join('\n');
    }
  }
  return lines.join('\n');
}

/** Strip codec parameters; anything that isn't audio/* is treated as WAV. */
export function normalizeAudioMimeType(mimeType: string | undefined): string {
  return mimeType && /^audio\//i.test(mimeType) ? mimeType.split(';')[0].trim() : 'audio/wav';
}

export async function transcribeRecording(
  audio: Buffer,
  mimeType: string | undefined,
  usage: AiUsageContext = {},
): Promise<TranscriptionResult> {
  const response = await getAI().models.generateContent({
    model: MODEL,
    contents: [{
      parts: [
        { inlineData: { mimeType: normalizeAudioMimeType(mimeType), data: audio.toString('base64') } },
        { text: PROMPT },
      ],
    }],
    config: {
      responseMimeType: 'application/json',
      responseSchema: RESPONSE_SCHEMA,
      httpOptions: { timeout: TIMEOUT_MS },
    },
  });

  void recordAiUsageFromGeminiResponse({
    source: 'transcribe',
    model: MODEL,
    response,
    module: 'oralExpression',
    ...usage,
  });

  let parsed: any = {};
  try {
    parsed = response.text ? JSON.parse(response.text) : {};
  } catch {
    return { transcript: (response.text || '').trim() };
  }

  const rawTranscript = (parsed?.transcript ?? '').toString().trim();
  return {
    transcript: deduplicateTrailingLines(rawTranscript),
    fluency_analysis: parsed?.fluency_analysis && typeof parsed.fluency_analysis === 'object'
      ? parsed.fluency_analysis
      : undefined,
  };
}
