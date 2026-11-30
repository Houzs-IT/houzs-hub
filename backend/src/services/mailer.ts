import type { Env } from "../types";

const MAIL_TIMEOUT_MS = 10_000;
const DEFAULT_FROM = "Houzs IT Hub <no-reply@houzscentury.com>";

export type Mail = { to: string; subject: string; html: string; text: string };
export type MailResult = { sent: true; id: string } | { sent: false; reason: string };

export const mailConfigured = (env: Env): boolean => !!env.RESEND_API_KEY;

export async function sendMail(env: Env, mail: Mail, fetchImpl: typeof fetch = fetch): Promise<MailResult> {
  if (!env.RESEND_API_KEY) return { sent: false, reason: "Email is not set up on the hub (no RESEND_API_KEY)." };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail.to)) return { sent: false, reason: "No valid email address." };
  const response = await fetchImpl("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ from: env.BRIEF_MAIL_FROM || env.HEALTH_ALERT_FROM || DEFAULT_FROM, to: [mail.to], subject: mail.subject, html: mail.html, text: mail.text }),
    signal: AbortSignal.timeout(MAIL_TIMEOUT_MS),
  });
  if (!response.ok) return { sent: false, reason: `Resend answered ${response.status}` };
  const body = (await response.json().catch(() => ({}))) as { id?: unknown };
  return { sent: true, id: typeof body.id === "string" ? body.id : "" };
}
