/**
 * Server-side Gemini evaluation.
 *
 * Previously `evaluateResponse` lived in the shared frontend `services/gemini.ts`.
 * That coupled the backend's Gemini client to the browser bundle; the API key
 * had to be injected into the frontend to let the shared module compile.
 *
 * Now this file lives server-only. The API key is read from `process.env`
 * (safe in Node) and never ships to the browser.
 */

import { GoogleGenAI, Type } from '@google/genai';
import { TEFSection, EvaluationResult } from '../../types';
import { buildRubricSystemPrompt, buildEvaluationUserMessage } from '../../services/prompts/evaluation';
import { normalizeEvaluationResult } from '../../services/gemini';
import { recordAiUsageFromGeminiResponse, type AiUsageContext } from './aiUsageEventService';
import { billableOutputTokens, EVALUATION_MODEL as MODEL } from './geminiPricing';

let aiClient: GoogleGenAI | null = null;
function getAI(): GoogleGenAI {
  if (aiClient) return aiClient;
  const key = (process.env.GEMINI_API_KEY || process.env.API_KEY || '').trim();
  if (!key) throw new Error('GEMINI_API_KEY not configured on server');
  aiClient = new GoogleGenAI({ apiKey: key });
  return aiClient;
}

export async function evaluateResponse(
  section: TEFSection,
  prompt: string,
  userContent: string,
  scenarioId?: number,
  timeLimitSec?: number,
  estimatedQuestionsCount?: number,
  mode?: string,
  taskPartA?: any,
  taskPartB?: any,
  eo2RemainingSeconds?: number,
  fluencyAnalysis?: any,
  usageContext: AiUsageContext = {},
): Promise<EvaluationResult & { _usageMetadata?: { promptTokenCount: number; candidatesTokenCount: number } }> {
  const isFullExam = mode === 'full' && taskPartA && taskPartB;
  const systemPrompt = buildRubricSystemPrompt(section, isFullExam, mode);
  const userMessage = buildEvaluationUserMessage(
    section,
    scenarioId || 0,
    timeLimitSec || 0,
    prompt,
    userContent,
    estimatedQuestionsCount,
    isFullExam,
    taskPartA,
    taskPartB,
    eo2RemainingSeconds,
    fluencyAnalysis,
    mode,
  );

  const maxRetries = 3;
  let lastError: any = null;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      const criteriaProperties: any = {
        taskFulfillment: {
          type: Type.OBJECT,
          properties: { score: { type: Type.NUMBER }, comment: { type: Type.STRING } },
          required: ['score', 'comment'],
        },
        coherence: {
          type: Type.OBJECT,
          properties: { score: { type: Type.NUMBER }, comment: { type: Type.STRING } },
          required: ['score', 'comment'],
        },
        lexicalRange: {
          type: Type.OBJECT,
          properties: { score: { type: Type.NUMBER }, comment: { type: Type.STRING } },
          required: ['score', 'comment'],
        },
        grammarControl: {
          type: Type.OBJECT,
          properties: { score: { type: Type.NUMBER }, comment: { type: Type.STRING } },
          required: ['score', 'comment'],
        },
      };

      const criteriaRequired = ['taskFulfillment', 'coherence', 'lexicalRange', 'grammarControl'];
      if (section === 'OralExpression') {
        criteriaProperties.fluency = {
          type: Type.OBJECT,
          properties: { score: { type: Type.NUMBER }, comment: { type: Type.STRING } },
          required: ['score', 'comment'],
        };
        criteriaProperties.interaction = {
          type: Type.OBJECT,
          properties: { score: { type: Type.NUMBER }, comment: { type: Type.STRING } },
          required: ['score', 'comment'],
        };
        criteriaRequired.push('fluency', 'interaction');
      } else if (section === 'WrittenExpression') {
        criteriaProperties.clarityDevelopment = {
          type: Type.OBJECT,
          properties: { score: { type: Type.NUMBER }, comment: { type: Type.STRING } },
          required: ['score', 'comment'],
        };
        criteriaProperties.argumentationQuality = {
          type: Type.OBJECT,
          properties: { score: { type: Type.NUMBER }, comment: { type: Type.STRING } },
          required: ['score', 'comment'],
        };
        criteriaRequired.push('clarityDevelopment', 'argumentationQuality');
      }

      const config: any = {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            score: { type: Type.NUMBER },
            clbLevel: { type: Type.STRING },
            cecrLevel: { type: Type.STRING },
            feedback: { type: Type.STRING },
            strengths: { type: Type.ARRAY, items: { type: Type.STRING } },
            weaknesses: { type: Type.ARRAY, items: { type: Type.STRING } },
            grammarNotes: { type: Type.STRING },
            vocabularyNotes: { type: Type.STRING },
            overall_comment: { type: Type.STRING },
            criteria: { type: Type.OBJECT, properties: criteriaProperties, required: criteriaRequired },
            top_improvements: { type: Type.ARRAY, items: { type: Type.STRING } },
            upgraded_sentences: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  weak: { type: Type.STRING },
                  better: { type: Type.STRING },
                  why: { type: Type.STRING },
                },
                required: ['weak', 'better', 'why'],
              },
            },
            model_answer: { type: Type.STRING },
            argument_breakdown: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  examiner_said: { type: Type.STRING },
                  candidate_said: { type: Type.STRING },
                  ideal_response: { type: Type.STRING },
                  quality: { type: Type.STRING },
                  feedback: { type: Type.STRING },
                },
                required: ['examiner_said', 'quality', 'feedback'],
              },
            },
            actual_questions_count: { type: Type.NUMBER },
            actual_word_count_sectionA: { type: Type.NUMBER },
            actual_word_count_sectionB: { type: Type.NUMBER },
            model_answer_sectionA: { type: Type.STRING },
            model_answer_sectionB: { type: Type.STRING },
            corrections_sectionA: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  weak: { type: Type.STRING },
                  better: { type: Type.STRING },
                  why: { type: Type.STRING },
                },
                required: ['weak', 'better', 'why'],
              },
            },
            corrections_sectionB: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  weak: { type: Type.STRING },
                  better: { type: Type.STRING },
                  why: { type: Type.STRING },
                },
                required: ['weak', 'better', 'why'],
              },
            },
          },
          required: [
            'score', 'clbLevel', 'cecrLevel', 'feedback', 'strengths', 'weaknesses',
            'grammarNotes', 'vocabularyNotes', 'overall_comment', 'criteria',
            'top_improvements', 'upgraded_sentences', 'model_answer',
          ],
        },
      };

      if (section === 'WrittenExpression') {
        config.temperature = 0.1;
      }

      const response = await getAI().models.generateContent({
        model: MODEL,
        contents: [
          { parts: [{ text: systemPrompt }] },
          { parts: [{ text: userMessage }] },
        ],
        config,
      });

      void recordAiUsageFromGeminiResponse({
        source: 'evaluation',
        model: MODEL,
        response,
        module: section === 'WrittenExpression' ? 'writtenExpression' : 'oralExpression',
        mode,
        ...usageContext,
      });

      const rawResult = JSON.parse(response.text ?? '{}');
      const normalized = normalizeEvaluationResult(rawResult, section, mode, taskPartA, taskPartB);
      const usage = (response as any).usageMetadata;
      if (usage) {
        (normalized as any)._usageMetadata = {
          promptTokenCount: usage.promptTokenCount ?? 0,
          candidatesTokenCount: billableOutputTokens(usage), // includes thinking tokens
        };
      }
      return normalized;
    } catch (error: any) {
      lastError = error;
      if (error?.error?.code === 429 || error?.status === 'RESOURCE_EXHAUSTED') {
        const retryDelay = error?.error?.details?.find(
          (d: any) => d['@type'] === 'type.googleapis.com/google.rpc.RetryInfo',
        )?.retryDelay;
        const delayMs = retryDelay ? parseInt(retryDelay.replace('s', '')) * 1000 : (attempt + 1) * 2000;
        if (attempt < maxRetries - 1) {
          console.log(`Rate limit hit, retrying in ${delayMs}ms... (attempt ${attempt + 1}/${maxRetries})`);
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          continue;
        }
      }
      throw error;
    }
  }

  throw lastError;
}
