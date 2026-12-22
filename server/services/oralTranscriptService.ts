/**
 * Produces the transcript an oral evaluation is graded on when the client did
 * not send one: transcribe the recording, else use the live-session transcript.
 */

import { UnrecoverableError } from 'bullmq';
import { EvaluationJobData } from '../jobs/jobTypes';
import { countQuestionMarkers } from '../../services/oralEvaluationContract';
import { transcribeRecording } from './transcriptionService';

export interface ResolvedOralTranscript {
  transcript: string;
  fluencyAnalysis?: any;
  questionCount?: number;
  /** False when this is the live-session fallback. */
  fromRecording: boolean;
}

type OralAudioJob = Pick<
  EvaluationJobData,
  'audioBlob' | 'recordingUrl' | 'userId' | 'liveTranscript' | 'fluencyAnalysis' | 'sessionId'
> & { mode?: string };

async function loadAudio(job: OralAudioJob): Promise<{ audio: Buffer; mimeType: string }> {
  if (job.audioBlob) {
    const [header, data] = job.audioBlob.split(',');
    return {
      audio: Buffer.from(data ?? header, 'base64'),
      mimeType: (data && header.match(/^data:([^;,]+)/)?.[1]) || 'audio/wav',
    };
  }
  if (!job.recordingUrl) throw new Error('No recording to transcribe');
  const response = await fetch(job.recordingUrl, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`Recording download failed (${response.status})`);
  return {
    audio: Buffer.from(await response.arrayBuffer()),
    mimeType: response.headers.get('content-type') || 'audio/wav',
  };
}

export async function resolveOralTranscript(job: OralAudioJob): Promise<ResolvedOralTranscript> {
  let transcript = '';
  let fluencyAnalysis: any;
  let failure: unknown;

  // Not caught: grading on the rougher live transcript would hide a storage problem
  const { audio, mimeType } = await loadAudio(job);

  try {
    const result = await transcribeRecording(audio, mimeType, {
      userId: job.userId,
      sessionId: job.sessionId,
      mode: job.mode,
    });
    transcript = result.transcript.trim();
    fluencyAnalysis = result.fluency_analysis ?? job.fluencyAnalysis;
  } catch (err) {
    failure = err;
    console.error('Recording transcription failed:', err);
  }

  const fromRecording = Boolean(transcript);
  if (!fromRecording) {
    transcript = job.liveTranscript?.trim() || '';
    // Fluency metrics only make sense alongside the transcript they came from.
    fluencyAnalysis = undefined;
  }
  if (!transcript) {
    // A failed call may succeed on retry; a silent recording never will.
    throw failure ?? new UnrecoverableError("Aucune parole détectée dans l'enregistrement.");
  }

  return { transcript, fluencyAnalysis, questionCount: countQuestionMarkers(transcript), fromRecording };
}
