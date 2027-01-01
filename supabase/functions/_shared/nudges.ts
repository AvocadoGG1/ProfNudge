// The daily job's decisions, without Deno or Supabase APIs so the extension's tests can run them.

import { isDue, MAX_NUDGES } from './schedule.ts';

/** Constant-time string comparison. */
export function constantTimeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    diff |= (a.charCodeAt(i) | 0) ^ (b.charCodeAt(i) | 0);
  }
  return diff === 0;
}

export type CronAuthResult = 'ok' | 'unconfigured' | 'forbidden';

/** Verify the `Authorization: Bearer <CRON_SECRET>` header in constant time. */
export function isAuthorizedCron(authHeader: string | null, secret: string | undefined): CronAuthResult {
  if (!secret) return 'unconfigured';
  if (!authHeader) return 'forbidden';
  return constantTimeEqual(authHeader, `Bearer ${secret}`) ? 'ok' : 'forbidden';
}

export interface NudgeRow {
  id: string;
  user_id: string;
  rmp_id: number;
  name: string;
  school: string;
  nudges_sent: number;
  last_nudged_at: string | null;
  terms: { label: string; end_date: string };
}

/** Every function throws if its request fails. */
export interface NudgeDeps {
  /** The next page of waiting rows whose term has ended, ordered by id; empty after the last one. */
  loadWaiting(afterId: string | null): Promise<NudgeRow[]>;
  /** Which of these users have unsubscribed. */
  unsubscribed(userIds: string[]): Promise<string[]>;
  emailOf(userId: string): Promise<string | undefined>;
  /** Count this nudge as sent, unless the row changed since it was loaded (then false). */
  claim(row: NudgeRow, at: string): Promise<boolean>;
  /** Undo claim(). */
  release(row: NudgeRow, at: string): Promise<void>;
  /** Request body for the email provider. */
  compose(userId: string, to: string, rows: NudgeRow[]): Promise<string>;
  /** Send it and return the HTTP status. Throws if there was no response. */
  post(body: string, idempotencyKey: string): Promise<number>;
  sleep?(ms: number): Promise<void>;
  now?(): number;
}

/** User ids per unsubscribe lookup: they go in the URL, and a reply holds at most 1000 rows. */
const LOOKUP_SIZE = 100;
/** Start no new emails after this long, before the platform stops the function. The rest go out tomorrow. */
const BUDGET_MS = 100_000;
const TRIES = 3;
/** Each row costs a database update, so one account with a huge list must not use up everyone's time. The rest go out tomorrow. */
const MAX_ROWS_PER_EMAIL = 30;

type Outcome = 'sent' | 'rejected' | 'unknown';

/** Retries reuse the key, so the provider won't send twice if only its reply got lost. */
async function deliver({ post, sleep }: Required<Pick<NudgeDeps, 'post' | 'sleep'>>, body: string) {
  const key = crypto.randomUUID();
  let maybeSent = false;
  let detail = '';
  for (let i = 0; i < TRIES; i++) {
    if (i) await sleep(1000);
    try {
      const status = await post(body, key);
      if (status >= 200 && status < 300) return { outcome: 'sent' as Outcome, detail: '' };
      detail = `HTTP ${status}`;
      // 409: an earlier try with this key is still being processed.
      if (status === 409) maybeSent = true;
      else if (status !== 429 && status < 500) break;
    } catch (e) {
      maybeSent = true;
      detail = message(e);
    }
  }
  return { outcome: (maybeSent ? 'unknown' : 'rejected') as Outcome, detail };
}

const message = (e: unknown) => (e as Error)?.message ?? String(e);

/**
 * Email each student once, listing every professor whose next nudge is due (up to MAX_ROWS_PER_EMAIL).
 * Throws before anyone is emailed if the rows or the unsubscribes can't be loaded. After that, a problem
 * with one student is recorded in `failures` and the rest still get their email.
 */
export async function runNudges(deps: NudgeDeps, today: string) {
  const { sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)), now = Date.now } = deps;
  const started = now();

  const byUser = new Map<string, NudgeRow[]>();
  let due = 0;
  for (let after: string | null = null; ; ) {
    const page: NudgeRow[] = await deps.loadWaiting(after);
    if (!page.length) break;
    after = page.at(-1)!.id;
    for (const r of page) {
      if (!isDue(r.terms.end_date, r.nudges_sent, r.last_nudged_at, today)) continue;
      due++;
      const rows = byUser.get(r.user_id);
      if (!rows) byUser.set(r.user_id, [r]);
      else if (rows.length < MAX_ROWS_PER_EMAIL) rows.push(r);
    }
  }

  const userIds = [...byUser.keys()];
  for (let i = 0; i < userIds.length; i += LOOKUP_SIZE) {
    for (const id of await deps.unsubscribed(userIds.slice(i, i + LOOKUP_SIZE))) byUser.delete(id);
  }

  let emailsSent = 0;
  let deferred = 0;
  const failures: string[] = [];

  for (const [userId, rows] of byUser) {
    if (now() - started > BUDGET_MS) {
      deferred++;
      continue;
    }
    // Claim before sending: if the job dies in between, a student misses one nudge instead of getting it again.
    const at = new Date(now()).toISOString();
    const claimed: NudgeRow[] = [];
    let outcome: Outcome = 'rejected';
    try {
      const to = await deps.emailOf(userId);
      if (!to) continue;
      for (const r of rows) {
        try {
          if (await deps.claim(r, at)) claimed.push(r);
        } catch (e) {
          failures.push(`claim ${r.id}: ${message(e)}`);
        }
      }
      if (!claimed.length) continue;

      const sent = await deliver({ post: deps.post, sleep }, await deps.compose(userId, to, claimed));
      outcome = sent.outcome;
      if (outcome === 'sent') emailsSent++;
      else failures.push(`${userId}: ${outcome}, ${sent.detail}`);
    } catch (e) {
      failures.push(`${userId}: ${message(e)}`);
    }
    // Definitely not sent: try again tomorrow. If we can't tell, keep the claim rather than risk a repeat.
    if (outcome !== 'rejected') continue;
    for (const r of claimed) {
      await deps.release(r, at).catch((e) => failures.push(`release ${r.id}: ${message(e)}`));
    }
  }

  return { due, emailsSent, deferred, failures };
}

const RMP = 'https://www.ratemyprofessors.com';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const formatList = (items: string[]) =>
  items.length <= 2 ? items.join(' and ') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

export interface NudgeEmailItem {
  row: NudgeRow;
  done: string;
  skip: string;
}

/** Pure formatting for the nudge email (subject, HTML, plain text) so it can be unit-tested without Deno. */
export function formatNudgeEmail(links: NudgeEmailItem[], unsub: string) {
  const items = links.map(({ row: r, done, skip }) => {
    const meta = [r.school, r.terms.label].map((s) => s?.trim()).filter(Boolean).map(esc).join(' · ');
    return `
<tr><td style="padding:12px 0;border-bottom:1px solid #eee">
  <strong>${esc(r.name)}</strong>${meta ? `<br><span style="color:#666;font-size:13px">${meta}</span>` : ''}<br>
  <a href="${RMP}/add/professor-rating/${r.rmp_id}" style="display:inline-block;margin-top:8px;background:#3b5bdb;color:#fff;padding:8px 16px;border-radius:999px;text-decoration:none;font-weight:600">Review now</a>
  &nbsp;<a href="${done}" style="color:#666;font-size:13px">Already reviewed</a>
  &nbsp;·&nbsp;<a href="${skip}" style="color:#666;font-size:13px">Skip</a>
</td></tr>`;
  });
  const n = links.length;
  const termLabels = [...new Set(links.map(({ row }) => row.terms.label))];
  const pluralTerms = termLabels.length !== 1;
  const termsHeading = `${formatList(termLabels)} ${pluralTerms ? 'are' : 'is'} over 🎓`;
  const htmlHeading = pluralTerms ? 'Your terms are over 🎓' : 'Your term is over 🎓';
  const reminderLimit = `${MAX_NUDGES} reminders`;
  const subject =
    n === 1 ? `How was ${links[0]!.row.name}? Leave a 1-minute review` : `${n} professors are waiting for your review`;
  const html = `
<div style="font-family:system-ui,sans-serif;max-width:520px;margin:auto;color:#111">
  <h2 style="margin:0 0 8px">${htmlHeading}</h2>
  <p>Future students pick classes based on reviews like yours. ProfNudge fills in the form for you — it takes about a minute.</p>
  <table style="width:100%;border-collapse:collapse">${items.join('')}</table>
  <p style="color:#999;font-size:12px;margin-top:24px">
    You get at most ${reminderLimit} per class. ProfNudge never sees your review.
    <a href="${unsub}" style="color:#999">Unsubscribe</a><br>
    ProfNudge is not affiliated with Rate My Professors.
  </p>
</div>`;
  // Plain text (see SEND_HTML): no hyperlinked words, so keep each link on its own line
  // under a short label, and keep the links short.
  const rule = '─'.repeat(28);
  const text = [
    termsHeading,
    '',
    n === 1
      ? 'How was your professor? Your review helps the next students pick their classes, and ProfNudge fills in the form for you. It takes about a minute.'
      : `How were your ${n} professors? Your reviews help the next students pick their classes, and ProfNudge fills in the form for you. About a minute each.`,
    '',
    ...links.flatMap(({ row: r, done, skip }) => {
      const meta = [r.school, r.terms.label].map((s) => s?.trim()).filter(Boolean).join(' · ');
      return [
        rule,
        `👩‍🏫 ${r.name}`,
        ...(meta ? [`   ${meta}`] : []),
        '',
        '   ✏️ Leave a review:',
        `   ${RMP}/add/professor-rating/${r.rmp_id}`,
        '',
        '   ✅ Already reviewed:',
        `   ${done}`,
        '',
        '   ⏭️ Skip this professor:',
        `   ${skip}`,
        '',
      ];
    }),
    rule,
    '',
    `At most ${reminderLimit} per class. ProfNudge never sees your review.`,
    `Stop all reminders: ${unsub}`,
    '',
    'ProfNudge · not affiliated with Rate My Professors',
  ].join('\n');
  return { subject, html, text };
}
