/**
 * Backend WebSocket proxy for Gemini Live API.
 *
 * The API key never leaves the server. The frontend connects here (authenticated
 * via Clerk token), and this handler opens a Gemini Live session on its behalf,
 * proxying audio/transcription/control messages bidirectionally.
 *
 * Protocol (all frames are UTF-8 JSON):
 *
 * Client → Server:
 *   { type: 'init', systemInstruction: string }   — first frame, sets up config
 *   { type: 'audio', data: string }               — base64 PCM 16-bit 16 kHz
 *   { type: 'text',  text: string }               — real-time text injection
 *   { type: 'close' }                             — client-initiated close
 *
 * Server → Client:
 *   { type: 'open' }
 *   { type: 'audio', data: string }               — base64 PCM 16-bit 24 kHz
 *   { type: 'inputTranscription',  text: string, finished: boolean }
 *   { type: 'outputTranscription', text: string, finished: boolean }
 *   { type: 'interrupted' }
 *   { type: 'usageMetadata', promptTokenCount?: number, candidatesTokenCount?: number, totalTokenCount?: number }
 *   { type: 'error', message: string }
 *   { type: 'close', code?: number, reason?: string }
 */

import { WebSocket, WebSocketServer } from 'ws';
import type { IncomingMessage, Server } from 'http';
import { verifyToken } from '@clerk/backend';
import { GoogleGenAI, Modality } from '@google/genai';
import { cleanMode, cleanSessionId, recordAiUsageDirect } from '../services/aiUsageEventService';
import { billableOutputTokens, computeLiveCostUsd } from '../services/geminiPricing';

const GEMINI_LIVE_MODEL = 'gemini-3.8-live';

function send(ws: WebSocket, msg: object) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

async function handleConnection(clientWs: WebSocket, req: IncomingMessage) {
  const url = new URL(req.url!, `http://${req.headers.host}`);
  const token = url.searchParams.get('token');

  if (!token) {
    clientWs.close(4001, 'Missing auth token');
    return;
  }

  let userId: string | null = null;
  try {
    const claims = await verifyToken(token, { secretKey: process.env.CLERK_SECRET_KEY! });
    if (!claims?.sub) throw new Error('No user ID');
    userId = claims.sub as string;
  } catch {
    clientWs.close(4001, 'Invalid auth token');
    return;
  }

  const apiKey = (process.env.GEMINI_API_KEY || process.env.API_KEY || '').trim();
  if (!apiKey) {
    clientWs.close(4000, 'Server misconfigured: no Gemini API key');
    return;
  }

  const ai = new GoogleGenAI({ apiKey });
  let geminiSession: any = null;

  clientWs.on('message', async (raw: Buffer | string) => {
    try {
      const msg = JSON.parse(raw.toString());

      if (msg.type === 'init') {
        if (geminiSession) return; // already initialised

        const usageContext = {
          module: 'oralExpression' as const,
          sessionId: cleanSessionId(msg.sessionId),
          mode: cleanMode(msg.mode),
          part: msg.part === 'B' ? ('B' as const) : ('A' as const),
        };

        const config: any = {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Puck' } },
          },
          systemInstruction: msg.systemInstruction,
          outputAudioTranscription: {},
        };

        geminiSession = await ai.live.connect({
          model: GEMINI_LIVE_MODEL,
          config,
          callbacks: {
            onopen: () => {
              send(clientWs, { type: 'open' });
            },

            onmessage: (message: any) => {
              if (clientWs.readyState !== WebSocket.OPEN) return;

              // Audio from Gemini (examiner speech)
              const audioPart = message.serverContent?.modelTurn?.parts?.[0]?.inlineData?.data;
              if (audioPart) {
                send(clientWs, { type: 'audio', data: audioPart });
              }

              // User speech transcription
              const inputTx = message.serverContent?.inputTranscription?.text
                || message.serverContent?.inputAudioTranscription?.text;
              if (inputTx) {
                send(clientWs, { type: 'inputTranscription', text: inputTx, finished: true });
              }

              // Examiner transcription (streaming)
              if (message.serverContent?.outputTranscription) {
                const tx = message.serverContent.outputTranscription;
                send(clientWs, {
                  type: 'outputTranscription',
                  text: tx.text,
                  finished: tx.finished === true,
                });
              }

              // Interruption
              if (message.serverContent?.interrupted) {
                send(clientWs, { type: 'interrupted' });
              }

              // Usage metadata
              const usage = message.usageMetadata
                || message.response?.usageMetadata
                || message.serverContent?.usageMetadata;
              if (usage) {
                const promptTokens = usage.promptTokenCount ?? 0;
                const completionTokens = billableOutputTokens(usage);
                // The client logs cost from candidatesTokenCount, which the Live API doesn't send.
                send(clientWs, { type: 'usageMetadata', ...usage, candidatesTokenCount: completionTokens });
                void recordAiUsageDirect({
                  source: 'oralLive',
                  model: GEMINI_LIVE_MODEL,
                  promptTokens,
                  completionTokens,
                  costUsd: computeLiveCostUsd(usage),
                  userId,
                  ...usageContext,
                });
              }
            },

            onerror: (err: any) => {
              send(clientWs, { type: 'error', message: err?.message || String(err) });
            },

            onclose: (event?: any) => {
              send(clientWs, { type: 'close', code: event?.code, reason: event?.reason });
              if (clientWs.readyState === WebSocket.OPEN) clientWs.close();
            },
          },
        });

      } else if (msg.type === 'audio') {
        if (geminiSession && msg.data) {
          geminiSession.sendRealtimeInput({
            audio: { data: msg.data, mimeType: 'audio/pcm;rate=16000' },
          });
        }

      } else if (msg.type === 'text') {
        if (geminiSession) {
          geminiSession.sendRealtimeInput({ text: msg.text });
        }

      } else if (msg.type === 'close') {
        if (geminiSession) { try { geminiSession.close(); } catch {} geminiSession = null; }
        clientWs.close(1000, 'Client close');
      }
    } catch (err) {
      console.error('[GeminiProxy] message error:', err);
    }
  });

  clientWs.on('close', () => {
    if (geminiSession) { try { geminiSession.close(); } catch {} geminiSession = null; }
  });

  clientWs.on('error', (err) => {
    console.error('[GeminiProxy] client error:', err);
    if (geminiSession) { try { geminiSession.close(); } catch {} geminiSession = null; }
  });
}

export function attachGeminiLiveProxy(httpServer: Server): void {
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (req, socket, head) => {
    const pathname = new URL(req.url!, `http://${req.headers.host}`).pathname;
    if (pathname !== '/api/gemini-live') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', handleConnection);
  console.log('[GeminiProxy] WebSocket proxy attached at /api/gemini-live');
}
