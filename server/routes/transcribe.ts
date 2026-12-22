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
import { transcribeRecording } from '../services/transcriptionService';
import { cleanMode, cleanSessionId } from '../services/aiUsageEventService';

const router = Router();

// Up to 50 MB per upload; oral exam recordings are typically <5 MB.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
});

router.post('/', requireAuth, upload.single('audio'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No audio file provided' });
    }

    return res.json(
      await transcribeRecording(req.file.buffer, req.file.mimetype, {
        userId: req.userId,
        sessionId: cleanSessionId(req.body?.sessionId),
        mode: cleanMode(req.body?.mode),
      })
    );
  } catch (err: any) {
    console.error('[transcribe] error:', err);
    return res.status(500).json({ error: err?.message || 'Transcription failed' });
  }
});

export default router;
