/**
 * Produces the transcript an oral evaluation is graded on when the client did
 * not send one: transcribe the recording, else use the live-session transcript.
 */

import { UnrecoverableError } from 'bullmq';
import { EvaluationJobData } from '../jobs/jobTypes';
import { countQuestionMarkers } from '../../services/oralEvaluationContract';
import { recordingsService } from './recordingsService';
import { s3Service } from './s3Service';
import { transcribeRecording } from './transcriptionService';

export interface ResolvedOralTranscript {
  transcript: string;
  fluencyAnalysis?: any;
  questionCount?: number;
}

type OralAudioJob = Pick<
  EvaluationJobData,
  'audioBlob' | 'recordingId' | 'userId' | 'liveTranscript' | 'fluencyAnalysis'
>;

async function loadAudio(job: OralAudioJob): Promise<{ audio: Buffer; mimeType: string }> {
  if (job.audioBlob) {
    const [header, data] = job.audioBlob.split(',');
    return {
      audio: Buffer.from(data ?? header, 'base64'),
      mimeType: (data && header.match(/^data:([^;,]+)/)?.[1]) || 'audio/wav',
    };
  }
  const recording = await recordingsService.findById(job.recordingId || '', job.userId);
  if (!recording) throw new Error(`Recording not found: ${job.recordingId}`);
  return { audio: await s3Service.downloadFile(recording.s3Key), mimeType: recording.contentType };
}

export async function resolveOralTranscript(job: OralAudioJob): Promise<ResolvedOralTranscript> {
  let transcript = '';
  let fluencyAnalysis: any;
  let failure: unknown;

  // Not caught: grading on the rougher live transcript would hide a storage problem
  const { audio, mimeType } = await loadAudio(job);

  try {
    const result = await transcribeRecording(audio, mimeType, job.userId);
    transcript = result.transcript.trim();
    fluencyAnalysis = result.fluency_analysis ?? job.fluencyAnalysis;
  } catch (err) {
    failure = err;
    console.error('Recording transcription failed:', err);
  }

  if (!transcript) {
    transcript = job.liveTranscript?.trim() || '';
    // Fluency metrics only make sense alongside the transcript they came from.
    fluencyAnalysis = undefined;
  }
  if (!transcript) {
    // A failed call may succeed on retry; a silent recording never will.
    throw failure ?? new UnrecoverableError("Aucune parole détectée dans l'enregistrement.");
  }

  return { transcript, fluencyAnalysis, questionCount: countQuestionMarkers(transcript) };
}
