/**
 * Frontend WebSocket client that speaks to the backend Gemini Live proxy.
 * Exposes the same session interface as the @google/genai live SDK so that
 * OralExpressionLive.tsx requires minimal changes.
 *
 * The Gemini API key lives only on the server — it is never present in the
 * client JS bundle.
 */

/** Resolved lazily so Node-side imports of this module (via services/gemini.ts) don't crash on import.meta.env. */
function getBackendUrl(): string {
  if (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_BACKEND_URL) {
    return (import.meta as any).env.VITE_BACKEND_URL as string;
  }
  return 'http://localhost:3001';
}

/** Convert http(s):// → ws(s):// */
function toWsUrl(base: string): string {
  return base.replace(/^http/, 'ws');
}

/** Identifies the exam a live connection belongs to, for AI cost tracking. */
export interface LiveSessionInfo {
  sessionId?: string;
  mode?: string;
  part?: 'A' | 'B';
}

export interface ProxySession {
  sendRealtimeInput(input: { audio?: { data?: string; mimeType?: string }; text?: string }): void;
  close(): void;
}

type LiveCallbacks = {
  onopen?: () => void | Promise<void>;
  onmessage?: (message: any) => void | Promise<void>;
  onerror?: (e: any) => void;
  onclose?: (event?: any) => void;
};

/**
 * Connect to the backend Gemini Live proxy.
 *
 * Returns a session object with the same interface as the SDK session so
 * callers can call `session.sendRealtimeInput()` and `session.close()`.
 *
 * The `getToken` function is the Clerk `getToken` from `useAuth()`.
 */
export async function connectLiveProxy(
  callbacks: LiveCallbacks,
  systemInstruction: string,
  getToken: () => Promise<string | null>,
  sessionInfo: LiveSessionInfo = {},
): Promise<ProxySession> {
  const token = await getToken();
  if (!token) throw new Error('Not authenticated — cannot start live session');

  const wsUrl = `${toWsUrl(getBackendUrl())}/api/gemini-live?token=${encodeURIComponent(token)}`;
  const ws = new WebSocket(wsUrl);

  // Wait for WebSocket to open before sending init
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('WebSocket connection timeout')), 10_000);
    ws.onopen = () => { clearTimeout(timeout); resolve(); };
    ws.onerror = (e) => { clearTimeout(timeout); reject(e); };
  });

  // Register callbacks BEFORE sending init so we don't miss early messages
  ws.onmessage = async (event: MessageEvent) => {
    try {
      const msg = JSON.parse(event.data as string);

      switch (msg.type) {
        case 'open':
          await callbacks.onopen?.();
          break;

        case 'audio':
          // Reconstruct the Gemini SDK message shape that OralExpressionLive expects
          await callbacks.onmessage?.({
            serverContent: {
              modelTurn: {
                parts: [{ inlineData: { data: msg.data, mimeType: 'audio/pcm;rate=24000' } }],
              },
            },
          });
          break;

        case 'inputTranscription':
          await callbacks.onmessage?.({
            serverContent: { inputTranscription: { text: msg.text } },
          });
          break;

        case 'outputTranscription':
          await callbacks.onmessage?.({
            serverContent: {
              outputTranscription: { text: msg.text, finished: msg.finished },
            },
          });
          break;

        case 'interrupted':
          await callbacks.onmessage?.({
            serverContent: { interrupted: true },
          });
          break;

        case 'usageMetadata': {
          const { type: _t, ...meta } = msg;
          await callbacks.onmessage?.({ usageMetadata: meta });
          break;
        }

        case 'error':
          callbacks.onerror?.({ message: msg.message });
          break;

        case 'close':
          callbacks.onclose?.({ code: msg.code, reason: msg.reason, wasClean: msg.code === 1000 });
          break;
      }
    } catch (err) {
      console.error('[GeminiProxy] message parse error:', err);
    }
  };

  ws.onerror = (e) => callbacks.onerror?.(e);
  ws.onclose = (e) => callbacks.onclose?.(e);

  // Send init frame
  ws.send(JSON.stringify({ type: 'init', systemInstruction, ...sessionInfo }));

  const session: ProxySession = {
    sendRealtimeInput(input) {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (input.audio) {
        ws.send(JSON.stringify({ type: 'audio', data: input.audio.data }));
      } else if (input.text !== undefined) {
        ws.send(JSON.stringify({ type: 'text', text: input.text }));
      }
    },
    close() {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'close' }));
        ws.close(1000, 'Session ended');
      }
    },
  };

  return session;
}
