
import { Blob } from "@google/genai";
import { TEFSection, EvaluationResult, TEFTask } from "../types";
import { makeExamInstructions } from "./prompts/examiner";
import { connectLiveProxy } from "./geminiLiveProxy";

/** Resolved lazily so Node imports of this module don't crash on import.meta.env. */
function getBackendUrl(): string {
  if (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_BACKEND_URL) {
    return (import.meta as any).env.VITE_BACKEND_URL as string;
  }
  return 'http://localhost:3001';
}

/**
 * Normalize and validate evaluation result to ensure all fields are present
 * This prevents missing fields from causing UI issues
 * 
 * @param result - Raw evaluation result from AI
 * @param section - TEF section being evaluated
 * @param mode - Exam mode: 'partA', 'partB', or 'full'
 * @param taskPartA - Task A with modelAnswer from knowledge base (if available)
 * @param taskPartB - Task B with modelAnswer from knowledge base (if available)
 */
export function normalizeEvaluationResult(
  result: any, 
  section: TEFSection,
  mode?: string,
  taskPartA?: any,
  taskPartB?: any
): EvaluationResult {
  // Ensure base required fields have valid values
  const normalized: EvaluationResult = {
    score: typeof result.score === 'number' ? result.score : 0,
    clbLevel: result.clbLevel || 'CLB 0',
    cecrLevel: result.cecrLevel || 'A1',
    feedback: result.feedback || '',
    strengths: Array.isArray(result.strengths) ? result.strengths : [],
    weaknesses: Array.isArray(result.weaknesses) ? result.weaknesses : [],
    grammarNotes: result.grammarNotes || '',
    vocabularyNotes: result.vocabularyNotes || '',
    
    // Enhanced fields - use what's provided, empty defaults if missing
    overall_comment: result.overall_comment || result.feedback || '',
    top_improvements: Array.isArray(result.top_improvements) ? result.top_improvements : [],
    upgraded_sentences: Array.isArray(result.upgraded_sentences) ? result.upgraded_sentences : [],
    model_answer: result.model_answer || '',
    
    // Criteria - only include if actually provided by AI, don't fake scores
    criteria: normalizeCriteria(result.criteria, section),
  };

  // Written Expression specific fields
  if (section === 'WrittenExpression') {
    // Use exact model answers from knowledge base when available
    // Override AI-generated model answers with exact ones from knowledge base
    // All written tasks come from the knowledge base, so always prefer knowledge base answers
    
    // Section A: Use knowledge base model answer if available (for partA or full mode)
    if (mode === 'partA' || mode === 'full') {
      // Prefer exact model answer from knowledge base over AI-generated
      const kbModelAnswerA = taskPartA?.modelAnswer && typeof taskPartA.modelAnswer === 'string' && taskPartA.modelAnswer.trim();
      normalized.model_answer_sectionA = kbModelAnswerA || (result.model_answer_sectionA || '');
    } else {
      // For partB mode or undefined mode, Section A is not evaluated
      normalized.model_answer_sectionA = result.model_answer_sectionA || '';
    }
    
    // Section B: Use knowledge base model answer if available (for partB or full mode)
    if (mode === 'partB' || mode === 'full') {
      // Prefer exact model answer from knowledge base over AI-generated
      const kbModelAnswerB = taskPartB?.modelAnswer && typeof taskPartB.modelAnswer === 'string' && taskPartB.modelAnswer.trim();
      normalized.model_answer_sectionB = kbModelAnswerB || (result.model_answer_sectionB || '');
    } else {
      // For partA mode or undefined mode, Section B is not evaluated
      normalized.model_answer_sectionB = result.model_answer_sectionB || '';
    }
    
    normalized.corrections_sectionA = Array.isArray(result.corrections_sectionA) ? result.corrections_sectionA : [];
    normalized.corrections_sectionB = Array.isArray(result.corrections_sectionB) ? result.corrections_sectionB : [];
  }

  // OralExpression EO2 specific - argument breakdown
  if (section === 'OralExpression' && Array.isArray(result.argument_breakdown) && result.argument_breakdown.length > 0) {
    normalized.argument_breakdown = result.argument_breakdown.map((item: any) => {
      const quality = ['strong', 'adequate', 'weak', 'missing'].includes(item.quality) ? item.quality : 'missing';
      return {
        examiner_said:  item.examiner_said?.trim() || '',
        candidate_said: item.candidate_said?.trim() || null,
        ideal_response: quality !== 'strong' && item.ideal_response?.trim() ? item.ideal_response.trim() : null,
        quality,
        feedback: item.feedback || '',
      };
    });
  }

  // OralExpression EO1 specific - AI-counted questions
  if (section === 'OralExpression' && typeof result.actual_questions_count === 'number') {
    normalized.actual_questions_count = result.actual_questions_count;
  }

  // WrittenExpression specific - AI-counted words
  if (section === 'WrittenExpression') {
    if (typeof result.actual_word_count_sectionA === 'number') {
      normalized.actual_word_count_sectionA = result.actual_word_count_sectionA;
    }
    if (typeof result.actual_word_count_sectionB === 'number') {
      normalized.actual_word_count_sectionB = result.actual_word_count_sectionB;
    }
  }

  return normalized;
}

/**
 * Normalize criteria - only include criteria that were actually evaluated
 * If criteria is missing entirely, return undefined (UI should handle "not available")
 */
function normalizeCriteria(criteria: any, section?: TEFSection): Record<string, any> | undefined {
  // If no criteria provided at all, return undefined (not fake data)
  if (!criteria || typeof criteria !== 'object') {
    return undefined;
  }

  // Only include criteria that have actual scores
  const validCriteria: Record<string, any> = {};
  // Section-specific criteria lists
  const baseCriteria = ['taskFulfillment', 'coherence', 'lexicalRange', 'grammarControl'];
  const oralCriteria = ['fluency', 'interaction'];
  const writtenCriteria = ['clarityDevelopment', 'argumentationQuality'];
  
  const possibleCriteria = section === 'OralExpression' 
    ? [...baseCriteria, ...oralCriteria]
    : section === 'WrittenExpression'
    ? [...baseCriteria, ...writtenCriteria]
    : [...baseCriteria, ...oralCriteria, ...writtenCriteria]; // Fallback: include all
  
  for (const key of possibleCriteria) {
    if (criteria[key] && typeof criteria[key] === 'object' && typeof criteria[key].score === 'number') {
      validCriteria[key] = {
        score: criteria[key].score,
        comment: criteria[key].comment || '',
      };
    }
  }
  
  // If no valid criteria found, return undefined
  if (Object.keys(validCriteria).length === 0) {
    return undefined;
  }
  
  return validCriteria;
}

// NOTE: The Gemini API key lives only on the server.
// All AI calls that previously used a frontend SDK instance now proxy through
// the backend (`/api/gemini-live` for live sessions, `/api/transcribe` for
// audio transcription). The @google/genai SDK is no longer instantiated here.

// Live API response timeout configuration
// Adjust these values to control response wait times
export const LIVE_API_CONFIG = {
  // Connection timeout (how long to wait for WebSocket to establish)
  connectionTimeout: 10000, // 10 seconds
  
  // Response wait time (how long to wait for AI response after user stops speaking)
  // The Gemini API has built-in turn detection, but this controls client-side timeout handling
  responseWaitTime: 30000, // 30 seconds - adjust if responses are taking too long
  
  // Turn detection timeout - set to undefined to use Gemini's native defaults
  // Gemini's native audio model has built-in voice activity detection (VAD)
  // Only set a value here if you need to override the default behavior
  turnDetectionTimeout: undefined as number | undefined, // Use Gemini's native turn detection
} as const;

/** Live realtime mic input: 16-bit PCM at 16 kHz per Gemini Live API docs. */
const GEMINI_LIVE_INPUT_SAMPLE_RATE = 16000;

export const encodeAudio = (bytes: Uint8Array) => {
  let binary = '';
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
};

export const decodeAudio = (base64: string) => {
  const binaryString = atob(base64);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
};

/**
 * Resamples audio data from one sample rate to another using linear interpolation
 */
function resampleAudioData(audioData: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) {
    return audioData;
  }
  
  const ratio = fromRate / toRate;
  const newLength = Math.round(audioData.length / ratio);
  const resampled = new Float32Array(newLength);
  
  for (let i = 0; i < newLength; i++) {
    const srcIndex = i * ratio;
    const srcIndexFloor = Math.floor(srcIndex);
    const srcIndexCeil = Math.min(srcIndexFloor + 1, audioData.length - 1);
    const fraction = srcIndex - srcIndexFloor;
    
    resampled[i] = audioData[srcIndexFloor] * (1 - fraction) + audioData[srcIndexCeil] * fraction;
  }
  
  return resampled;
}

export async function decodeAudioData(
  data: Uint8Array,
  ctx: AudioContext,
  targetSampleRate: number,
  numChannels: number,
): Promise<AudioBuffer> {
  // Gemini sends audio at 24kHz, so we decode it first at that rate
  const sourceSampleRate = 24000;
  
  // Convert Uint8Array to Int16Array (little-endian, 16-bit PCM)
  // Each sample is 2 bytes
  const frameCount = Math.floor(data.length / (2 * numChannels));
  
  // First decode at source rate (24kHz)
  const sourceBuffer = ctx.createBuffer(numChannels, frameCount, sourceSampleRate);

  for (let channel = 0; channel < numChannels; channel++) {
    const channelData = sourceBuffer.getChannelData(channel);
    for (let i = 0; i < frameCount; i++) {
      // Extract 16-bit sample (little-endian)
      const byteIndex = (i * numChannels + channel) * 2;
      if (byteIndex + 1 < data.length) {
        const sample = data[byteIndex] | (data[byteIndex + 1] << 8);
        // Convert to signed 16-bit
        const int16Sample = sample > 32767 ? sample - 65536 : sample;
        // Normalize to [-1, 1]
        channelData[i] = int16Sample / 32768.0;
      } else {
        channelData[i] = 0;
      }
    }
  }
  
  // If target sample rate is different, resample
  if (targetSampleRate !== sourceSampleRate) {
    const resampledFrameCount = Math.round(frameCount * (targetSampleRate / sourceSampleRate));
    const targetBuffer = ctx.createBuffer(numChannels, resampledFrameCount, targetSampleRate);
    
    for (let channel = 0; channel < numChannels; channel++) {
      const sourceChannel = sourceBuffer.getChannelData(channel);
      const targetChannel = targetBuffer.getChannelData(channel);
      const resampled = resampleAudioData(sourceChannel, sourceSampleRate, targetSampleRate);
      targetChannel.set(resampled);
    }
    
    return targetBuffer;
  }
  
  return sourceBuffer;
}

export function createPcmBlob(data: Float32Array, sampleRate: number): Blob {
  const pcm =
    Math.round(sampleRate) === GEMINI_LIVE_INPUT_SAMPLE_RATE
      ? data
      : resampleAudioData(data, sampleRate, GEMINI_LIVE_INPUT_SAMPLE_RATE);
  const l = pcm.length;
  const int16 = new Int16Array(l);
  for (let i = 0; i < l; i++) {
    const s = Math.max(-1, Math.min(1, pcm[i]));
    int16[i] = s * 32767;
  }
  return {
    data: encodeAudio(new Uint8Array(int16.buffer)),
    mimeType: `audio/pcm;rate=${GEMINI_LIVE_INPUT_SAMPLE_RATE}`,
  };
}

// Helper function to convert blob to base64 (using DOM Blob, not Gemini Blob)
function blobToBase64(blob: globalThis.Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const base64 = (reader.result as string).split(',')[1];
      resolve(base64);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

export const geminiService = {

  async transcribeAudio(
    audioBlob: globalThis.Blob,
    getToken: () => Promise<string | null>,
    session: { sessionId?: string; mode?: string } = {},
  ): Promise<{
    transcript: string;
    fluency_analysis?: {
      hesitation_rate?: string;
      filler_words_per_min?: number;
      average_pause_seconds?: number;
      self_corrections?: number;
      fluency_comment?: string;
    };
  }> {
    const token = await getToken();
    if (!token) throw new Error('Not authenticated — cannot transcribe audio');

    const form = new FormData();
    if (session.sessionId) form.append('sessionId', session.sessionId);
    if (session.mode) form.append('mode', session.mode);
    form.append('audio', audioBlob, 'recording.webm');

    const response = await fetch(`${getBackendUrl()}/api/transcribe`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`Transcription failed (${response.status}): ${text}`);
    }

    return response.json();
  },

  async connectLive(
    callbacks: any,
    task: TEFTask,
    part: 'A' | 'B',
    ocrFacts?: string[],
    options?: {
      responseTimeout?: number;
      turnDetectionTimeout?: number;
    },
    getToken?: () => Promise<string | null>,
    session: { sessionId?: string; mode?: string } = {},
  ) {
    void options;

    const systemInstruction = makeExamInstructions(task, part, ocrFacts);

    if (!getToken) throw new Error('getToken is required for connectLive (proxy mode)');

    return connectLiveProxy(callbacks, systemInstruction, getToken, { ...session, part });
  },
};
