// Supabase Auth "Send Email" hook: Supabase hands us each sign-in email and we send it
// through Resend with our own template, which shows the one-time code.
//
// Why: students sign in by typing a code, because school mail filters open links to scan
// them and would use up a magic link. Supabase only lets you edit its own templates once
// custom SMTP is set up; this hook avoids that and reuses RESEND_API_KEY / MAIL_FROM.
//
// Configured in Authentication > Auth Hooks (Send Email, HTTPS) with SEND_EMAIL_HOOK_SECRET.

import { Webhook } from 'npm:standardwebhooks@1.0.0';

interface HookPayload {
  user?: { email?: unknown };
  email_data?: { token?: unknown; email_action_type?: unknown };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function render(code: string) {
  const subject = `Your ProfNudge code: ${code}`;
  const html = `
<div style="font-family:system-ui,sans-serif;max-width:480px;margin:auto;color:#111">
  <h2 style="margin:0 0 8px">Your ProfNudge sign-in code</h2>
  <p>Type this code into ProfNudge to finish signing in:</p>
  <p style="font-size:32px;font-weight:700;letter-spacing:6px;margin:16px 0">${esc(code)}</p>
  <p style="color:#666;font-size:13px">It expires soon and works once. If you didn't ask for it, you can ignore this email.</p>
  <p style="color:#999;font-size:12px">ProfNudge is not affiliated with Rate My Professors.</p>
</div>`;
  const text = `Your ProfNudge sign-in code: ${code}\n\nType it into ProfNudge to finish signing in. If you didn't ask for it, ignore this email.`;
  return { subject, html, text };
}

const fail = (status: number, message: string) =>
  Response.json({ error: { http_code: status, message } }, { status });

Deno.serve(async (req) => {
  if (req.method !== 'POST') return fail(405, 'Method not allowed');

  const secret = Deno.env.get('SEND_EMAIL_HOOK_SECRET');
  if (!secret) return fail(500, 'SEND_EMAIL_HOOK_SECRET is not set');

  const body = await req.text();
  let payload: HookPayload;
  try {
    payload = new Webhook(secret.replace(/^v1,whsec_/, '')).verify(
      body,
      Object.fromEntries(req.headers),
    ) as HookPayload;
  } catch {
    return fail(401, 'Invalid hook signature');
  }

  const resendApiKey = Deno.env.get('RESEND_API_KEY');
  if (!resendApiKey) return fail(500, 'RESEND_API_KEY is not set');
  const mailFrom = Deno.env.get('MAIL_FROM');
  if (!mailFrom) return fail(500, 'MAIL_FROM is not set');

  // ProfNudge has no "change my email". That token can be the proof of owning the new address, and
  // user.email is still the old one, so sending it there would let anyone claim someone else's address.
  if (payload?.email_data?.email_action_type === 'email_change') return fail(400, 'Changing your email is not supported');

  const email = payload?.user?.email;
  const token = payload?.email_data?.token;
  if (typeof email !== 'string' || !email || typeof token !== 'string' || !token) {
    return fail(400, 'Missing user email or token');
  }

  const { subject, html, text } = render(token);
  let res: Response;
  try {
    res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${resendApiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: mailFrom, to: email, subject, html, text }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (e) {
    const detail = `Resend request failed: ${(e as Error)?.message ?? String(e)}`;
    console.error(detail);
    return fail(502, detail);
  }
  if (!res.ok) {
    const detail = `Resend returned ${res.status}: ${await res.text().catch(() => '')}`;
    console.error(detail);
    return fail(502, detail);
  }

  return Response.json({});
});
