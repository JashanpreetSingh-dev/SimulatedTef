/**
 * Guided writing feedback types.
 *
 * The implementation that called Gemini directly from the browser has been
 * removed — the real feedback path goes through the backend via
 * `services/guidedWritingFeedbackApi.ts`.
 */

export interface GrammarCorrection {
  text: string;
  correction: string;
  explanation: string;
}

export interface GuidedFeedback {
  grammarCorrections: GrammarCorrection[];
  suggestions: string[];
  ideas: string[];
  structureFeedback: string;
  encouragement: string;
  progress: string;
}
