// Daily job: email each student once, listing every tracked professor whose next nudge is due.
// Invoked by pg_cron (see supabase/migrations/*_cron.sql) with `Authorization: Bearer <CRON_SECRET>`.

import { adminClient } from '../_shared/db.ts';
import { formatNudgeEmail, isAuthorizedCron, type NudgeRow, runNudges } from '../_shared/nudges.ts';
import { MAX_NUDGES } from '../_shared/schedule.ts';
import { actionUrl, confirmUrl } from '../_shared/tokens.ts';

async function renderEmail(userId: string, rows: NudgeRow[]) {
  const links = await Promise.all(
    rows.map(async (row) => {
      const [done, skip] = await Promise.all([confirmUrl('done', row.id), confirmUrl('skip', row.id)]);
      return { row, done, skip };
    }),
  );
  const unsub = await confirmUrl('unsub', userId);
  // RFC 8058 one-click POST from the mail client goes straight to the function.
  const oneClickUnsub = await actionUrl('unsub', userId);
  return { ...formatNudgeEmail(links, unsub, MAX_NUDGES), oneClickUnsub };
}

/**
 * Resend rewrites links in HTML email through its click-tracking host (resend-clicks.com),
 * which some network filters block (e.g. ISP "security shield" routers). Plain-text email
 * links are left alone. Send HTML only once you use your own domain with click tracking
 * turned off in Resend, and set the EMAIL_HTML=true function secret.
 */
const SEND_HTML = Deno.env.get('EMAIL_HTML') === 'true';

Deno.serve(async (req) => {
  const auth = isAuthorizedCron(req.headers.get('Authorization'), Deno.env.get('CRON_SECRET'));
  if (auth === 'unconfigured') return new Response('CRON_SECRET is not set', { status: 500 });
  if (auth === 'forbidden') return new Response('forbidden', { status: 403 });

  const db = adminClient();
  const today = new Date().toISOString().slice(0, 10);

  try {
    const result = await runNudges(
      {
        async loadWaiting(afterId) {
          let q = db
            .from('tracked_professors')
            .select('id,user_id,rmp_id,name,school,nudges_sent,last_nudged_at,terms!inner(label,end_date)')
            .eq('status', 'waiting')
            .lt('nudges_sent', MAX_NUDGES)
            .lte('terms.end_date', today)
            .order('id')
            .limit(1000);
          if (afterId) q = q.gt('id', afterId);
          const { data, error } = await q;
          if (error) throw error;
          return data as unknown as NudgeRow[];
        },

        async unsubscribed(userIds) {
          const { data, error } = await db
            .from('user_settings')
            .select('user_id')
            .eq('unsubscribed', true)
            .in('user_id', userIds);
          if (error) throw error;
          return data.map((u) => u.user_id);
        },

        async emailOf(userId) {
          const { data, error } = await db.auth.admin.getUserById(userId);
          if (error) throw error;
          return data.user?.email;
        },

        async claim(row, at) {
          const { data, error } = await db
            .from('tracked_professors')
            .update({ nudges_sent: row.nudges_sent + 1, last_nudged_at: at })
            .match({ id: row.id, nudges_sent: row.nudges_sent, status: 'waiting' })
            .select('id');
          if (error) throw error;
          return data.length > 0;
        },

        async release(row, at) {
          const { error } = await db
            .from('tracked_professors')
            .update({ nudges_sent: row.nudges_sent, last_nudged_at: row.last_nudged_at })
            .match({ id: row.id, nudges_sent: row.nudges_sent + 1, last_nudged_at: at });
          if (error) throw error;
        },

        async compose(userId, to, rows) {
          const { subject, html, text, oneClickUnsub } = await renderEmail(userId, rows);
          return JSON.stringify({
            from: Deno.env.get('MAIL_FROM'),
            to,
            subject,
            text,
            ...(SEND_HTML ? { html } : {}),
            headers: { 'List-Unsubscribe': `<${oneClickUnsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
          });
        },

        async post(body, idempotencyKey) {
          const res = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${Deno.env.get('RESEND_API_KEY')}`,
              'Content-Type': 'application/json',
              'Idempotency-Key': idempotencyKey,
            },
            body,
            signal: AbortSignal.timeout(10_000),
          });
          await res.body?.cancel();
          return res.status;
        },
      },
      today,
    );
    if (result.failures.length || result.deferred) console.error('send-nudges:', JSON.stringify(result));
    return Response.json({ today, ...result });
  } catch (e) {
    // Loading the list or the unsubscribes failed: nobody has been emailed.
    console.error('send-nudges:', e);
    return new Response((e as Error)?.message ?? String(e), { status: 500 });
  }
});
