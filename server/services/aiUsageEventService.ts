/**
 * Persists Gemini usage events for owner analytics AND alerts on anomalies.
 *
 * Every Gemini call made by the server flows through here. If a call reports
 * a model that isn't in `ALLOWED_MODELS`, we tag the event as suspicious and
 * email the owner (rate-limited by model name). This is the first line of
 * defence against future key compromise: if any model outside our known set
 * ever shows up, it means either a) our code regressed, or b) something very
 * bad is happening.
 */

import { connectDB } from '../db/connection';
import { sendOwnerAlert } from './ownerAlertService';
import { billableOutputTokens, computeTextCostUsd } from './geminiPricing';

export type AiUsageSource =
  | 'assignmentTitle'
  | 'dailyRitualDeck'
  | 'guidedWritingFeedback'
  | 'oralLive'      // Gemini Live WebSocket session (oral exam)
  | 'transcribe'    // Post-exam / recheck audio transcription
  | 'evaluation';   // BullMQ evaluation worker

/** What a call was for, so its cost can be attributed to a user and an exam session. */
export interface AiUsageContext {
  userId?: string | null;
  /** Shared by every AI call of one exam: live conversation, transcription and grading. */
  sessionId?: string;
  module?: 'oralExpression' | 'writtenExpression';
  mode?: string;
  /** Section being spoken, for live calls. */
  part?: 'A' | 'B';
}

/** Session ids arrive from the browser; anything malformed is dropped. */
export function cleanSessionId(value: unknown): string | undefined {
  return typeof value === 'string' && /^[\w-]{1,64}$/.test(value) ? value : undefined;
}

export function cleanMode(value: unknown): 'partA' | 'partB' | 'full' | undefined {
  return value === 'partA' || value === 'partB' || value === 'full' ? value : undefined;
}

/** Only the fields that are set, so older-style events stay distinguishable. */
function contextFields({ sessionId, module, mode, part }: AiUsageContext) {
  return { ...(sessionId && { sessionId }), ...(module && { module }), ...(mode && { mode }), ...(part && { part }) };
}

/**
 * Models the server is ever supposed to use. Anything else triggers an alert.
 * Keep this in sync with every `new GoogleGenAI({...})` call site.
 */
export const ALLOWED_MODELS: ReadonlySet<string> = new Set([
  // Text / evaluation (3.8-flash is current; 2.5 kept for legacy event records)
  'gemini-2.5-flash',
  'gemini-2.5-flash-preview-09-2025',
  'gemini-3.8-flash',
  // Live audio
  'gemini-3.1-flash-live-preview',
  'gemini-3.8-live',
  // CLI-only, image generation for listening section composites
  'gemini-2.5-flash-image',
]);

export function extractGeminiTextUsage(response: unknown): { promptTokens: number; completionTokens: number } {
  const r = response as { usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number } };
  const u = r?.usageMetadata;
  return {
    promptTokens: u?.promptTokenCount ?? 0,
    completionTokens: billableOutputTokens(u),
  };
}

/**
 * Fire an alert if the model isn't on the whitelist. Non-blocking.
 */
function maybeAlertOnModel(model: string, source: AiUsageSource, userId: string | null | undefined): void {
  if (ALLOWED_MODELS.has(model)) return;
  const body = [
    `A Gemini call used an unexpected model: ${model}`,
    '',
    `Source: ${source}`,
    `User:   ${userId ?? '(none)'}`,
    `Time:   ${new Date().toISOString()}`,
    '',
    'Allowed models:',
    ...Array.from(ALLOWED_MODELS).map((m) => `  - ${m}`),
    '',
    'This usually means one of:',
    '  1. Our server code was changed to call a new model (expected — add it to ALLOWED_MODELS).',
    '  2. The GEMINI_API_KEY has leaked and someone else is using it.',
    '',
    'Check Google Cloud Billing immediately if (2) is possible.',
  ].join('\n');
  void sendOwnerAlert({
    key: `unexpected-model:${model}`,
    subject: `Unexpected Gemini model used: ${model}`,
    body,
  });
}

/**
 * Write a usage event from a Gemini SDK response. Non-blocking; swallows errors.
 * Also runs the model whitelist check.
 */
export async function recordAiUsageFromGeminiResponse(params: {
  source: AiUsageSource;
  model: string;
  response: unknown;
} & AiUsageContext): Promise<void> {
  const { source, model, response, userId } = params;
  const { promptTokens, completionTokens } = extractGeminiTextUsage(response);
  const costUsd = computeTextCostUsd(model, promptTokens, completionTokens);
  const suspicious = !ALLOWED_MODELS.has(model);

  maybeAlertOnModel(model, source, userId);

  try {
    const db = await connectDB();
    await db.collection('aiUsageEvents').insertOne({
      source,
      model,
      userId: userId ?? null,
      ...contextFields(params),
      promptTokens,
      completionTokens,
      costUsd,
      suspicious,
      createdAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error('[aiUsageEvents] insert failed:', source, err);
  }
}

/**
 * Variant for call paths where token counts are already known (e.g. the Live
 * WebSocket proxy, which reads `usageMetadata` from streaming server events).
 */
export async function recordAiUsageDirect(params: {
  source: AiUsageSource;
  model: string;
  promptTokens: number;
  completionTokens: number;
  costUsd?: number;
} & AiUsageContext): Promise<void> {
  const { source, model, promptTokens, completionTokens, userId } = params;
  const costUsd = params.costUsd ?? computeTextCostUsd(model, promptTokens, completionTokens);
  const suspicious = !ALLOWED_MODELS.has(model);

  maybeAlertOnModel(model, source, userId);

  try {
    const db = await connectDB();
    await db.collection('aiUsageEvents').insertOne({
      source,
      model,
      userId: userId ?? null,
      ...contextFields(params),
      promptTokens,
      completionTokens,
      costUsd,
      suspicious,
      createdAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error('[aiUsageEvents] insert failed:', source, err);
  }
}
