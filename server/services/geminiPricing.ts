/**
 * Gemini rates (USD per token) used for our own cost tracking.
 * Checked 2026-12-22 against https://ai.google.dev/gemini-api/docs/pricing
 */

/** Model used to grade oral and written expression. */
export const EVALUATION_MODEL = 'gemini-3.8-flash';

const PER_MILLION = 1_000_000;

interface Rate {
  input: number;
  output: number;
}

const FLASH_2_5: Rate = { input: 0.3, output: 2.5 };
const FLASH_3_8_INTRO: Rate = { input: 0.75, output: 3.75 };
const FLASH_3_8: Rate = { input: 1.5, output: 7.5 };

/** gemini-3.8-flash introductory pricing ends Dec 31, 2026 (midnight Pacific). */
const FLASH_3_8_INTRO_ENDS = Date.parse('2027-01-01T00:00:00-08:00');

export function computeTextCostUsd(
  model: string,
  promptTokens: number,
  completionTokens: number,
  at: Date = new Date(),
): number {
  let rate = FLASH_2_5;
  if (model === 'gemini-3.8-flash') {
    rate = at.getTime() < FLASH_3_8_INTRO_ENDS ? FLASH_3_8_INTRO : FLASH_3_8;
  }
  return (promptTokens * rate.input + completionTokens * rate.output) / PER_MILLION;
}

/**
 * Billable output tokens. The Live API reports output as `responseTokenCount`,
 * generateContent as `candidatesTokenCount`. Thinking tokens are reported
 * separately but billed as output.
 */
export function billableOutputTokens(usage: {
  responseTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
} | null | undefined): number {
  return (usage?.responseTokenCount ?? usage?.candidatesTokenCount ?? 0) + (usage?.thoughtsTokenCount ?? 0);
}

const LIVE_3_8 = { textInput: 0.75, audioInput: 3, textOutput: 4.5, audioOutput: 12 };

interface ModalityCount {
  modality?: string;
  tokenCount?: number;
}

export interface LiveUsage {
  promptTokenCount?: number;
  responseTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  promptTokensDetails?: ModalityCount[];
  responseTokensDetails?: ModalityCount[];
}

function textTokens(details: ModalityCount[] | undefined, total: number): number {
  const text = (details ?? [])
    .filter((d) => d.modality === 'TEXT')
    .reduce((sum, d) => sum + (d.tokenCount ?? 0), 0);
  return Math.min(text, total);
}

/**
 * Cost of one gemini-3.8-live usage report. Text (system instructions, thinking)
 * is cheaper than audio; tokens without a modality breakdown count as audio.
 */
export function computeLiveCostUsd(usage: LiveUsage): number {
  const input = usage.promptTokenCount ?? 0;
  const output = usage.responseTokenCount ?? usage.candidatesTokenCount ?? 0;
  const textIn = textTokens(usage.promptTokensDetails, input);
  const textOut = textTokens(usage.responseTokensDetails, output);
  return (
    (textIn * LIVE_3_8.textInput +
      (input - textIn) * LIVE_3_8.audioInput +
      (textOut + (usage.thoughtsTokenCount ?? 0)) * LIVE_3_8.textOutput +
      (output - textOut) * LIVE_3_8.audioOutput) /
    PER_MILLION
  );
}
