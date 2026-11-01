/**
 * Audio transcription route — server-side proxy for Gemini audio transcription.
 *
 * Previously the frontend called Gemini directly with an embedded API key,
 * which leaked the key into the client bundle. Now the frontend uploads the
 * recording here and the server does the Gemini call with its own key.
 */

import { Router } from 'express';
import multer from 'multer';
import { requireAuth } from '../middleware/auth';
import { GoogleGenAI, Type } from '@google/genai';

const router = Router();

// Up to 50 MB per upload; oral exam recordings are typically <5 MB.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
});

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

router.post('/', requireAuth, upload.single('audio'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No audio file provided' });
    }

    const mimeType = /^audio\//i.test(req.file.mimetype || '')
      ? req.file.mimetype.split(';')[0].trim()
      : 'audio/wav';
    const base64 = req.file.buffer.toString('base64');

    const response = await getAI().models.generateContent({
      model: 'gemini-2.5-flash',
      contents: [{
        parts: [
          { inlineData: { mimeType, data: base64 } },
          { text: PROMPT },
        ],
      }],
      config: {
        responseMimeType: 'application/json',
        responseSchema: RESPONSE_SCHEMA,
      },
    });

    let parsed: any = {};
    try {
      parsed = response.text ? JSON.parse(response.text) : {};
    } catch {
      return res.json({ transcript: (response.text || '').trim() });
    }

    return res.json({
      transcript: (parsed?.transcript ?? '').toString().trim(),
      fluency_analysis: parsed?.fluency_analysis && typeof parsed.fluency_analysis === 'object'
        ? parsed.fluency_analysis
        : undefined,
    });
  } catch (err: any) {
    console.error('[transcribe] error:', err);
    return res.status(500).json({ error: err?.message || 'Transcription failed' });
  }
});

export default router;
