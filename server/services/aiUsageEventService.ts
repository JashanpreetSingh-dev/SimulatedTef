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

export type AiUsageSource =
  | 'assignmentTitle'
  | 'dailyRitualDeck'
  | 'guidedWritingFeedback'
  | 'oralLive'      // Gemini Live WebSocket session (oral exam)
  | 'transcribe'    // Post-exam / recheck audio transcription
  | 'evaluation';   // BullMQ evaluation worker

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

/** Gemini 2.5 Flash text pricing */
const FLASH_TEXT_PROMPT_PER_TOKEN = 0.0000003;      // $0.30 / 1M
const FLASH_TEXT_COMPLETION_PER_TOKEN = 0.0000025;  // $2.50 / 1M

export function computeFlashTextCostUsd(promptTokens: number, completionTokens: number): number {
  return promptTokens * FLASH_TEXT_PROMPT_PER_TOKEN + completionTokens * FLASH_TEXT_COMPLETION_PER_TOKEN;
}

export function extractGeminiTextUsage(response: unknown): { promptTokens: number; completionTokens: number } {
  const r = response as { usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number } };
  const u = r?.usageMetadata;
  return {
    promptTokens: u?.promptTokenCount ?? 0,
    completionTokens: u?.candidatesTokenCount ?? 0,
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
  userId?: string | null;
}): Promise<void> {
  const { source, model, response, userId } = params;
  const { promptTokens, completionTokens } = extractGeminiTextUsage(response);
  const costUsd = computeFlashTextCostUsd(promptTokens, completionTokens);
  const suspicious = !ALLOWED_MODELS.has(model);

  maybeAlertOnModel(model, source, userId);

  try {
    const db = await connectDB();
    await db.collection('aiUsageEvents').insertOne({
      source,
      model,
      userId: userId ?? null,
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
  userId?: string | null;
}): Promise<void> {
  const { source, model, promptTokens, completionTokens, userId } = params;
  const costUsd = params.costUsd ?? computeFlashTextCostUsd(promptTokens, completionTokens);
  const suspicious = !ALLOWED_MODELS.has(model);

  maybeAlertOnModel(model, source, userId);

  try {
    const db = await connectDB();
    await db.collection('aiUsageEvents').insertOne({
      source,
      model,
      userId: userId ?? null,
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
