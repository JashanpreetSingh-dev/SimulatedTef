/**
 * Owner alerting via Resend email.
 *
 * Used to notify the owner (jashan100802@gmail.com by default; set
 * OWNER_ALERT_EMAIL to override) when something security-sensitive happens —
 * e.g. a Gemini call to a model that isn't on the whitelist.
 *
 * Alerts of the same kind are rate-limited to one email per hour to avoid
 * flooding the owner's inbox if an attacker makes thousands of calls.
 */

import { Resend } from 'resend';

const COOLDOWN_MS = 60 * 60 * 1000; // 1 hour per alert key
const lastSentAt = new Map<string, number>();

let resendClient: Resend | null = null;
function getResend(): Resend | null {
  if (resendClient) return resendClient;
  const key = process.env.RESEND_API_KEY;
  if (!key) return null;
  resendClient = new Resend(key);
  return resendClient;
}

function getOwnerEmail(): string {
  return process.env.OWNER_ALERT_EMAIL || 'jashan100802@gmail.com';
}

function getFromEmail(): string {
  return process.env.RESEND_FROM_EMAIL || 'alerts@akseli.ca';
}

export interface OwnerAlert {
  /** A stable identifier used to rate-limit duplicate alerts (e.g. "unexpected-model:gemini-3.1-flash-image"). */
  key: string;
  subject: string;
  body: string;
}

/**
 * Send an alert email to the owner. Returns `true` if sent, `false` if skipped
 * (cooldown active or Resend not configured).
 */
export async function sendOwnerAlert(alert: OwnerAlert): Promise<boolean> {
  const now = Date.now();
  const previous = lastSentAt.get(alert.key);
  if (previous && now - previous < COOLDOWN_MS) {
    return false; // cooldown active — count the suppression but don't resend
  }

  const resend = getResend();
  if (!resend) {
    console.warn('[ownerAlert] RESEND_API_KEY not set — alert skipped:', alert.subject);
    return false;
  }

  try {
    const response = await resend.emails.send({
      from: getFromEmail(),
      to: getOwnerEmail(),
      subject: `[Akseli alert] ${alert.subject}`,
      text: alert.body,
    });
    if (response.error) {
      console.error('[ownerAlert] send failed:', response.error);
      return false;
    }
    lastSentAt.set(alert.key, now);
    console.log('[ownerAlert] sent:', alert.subject);
    return true;
  } catch (err: any) {
    console.error('[ownerAlert] exception:', err?.message || err);
    return false;
  }
}
