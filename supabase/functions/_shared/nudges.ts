// The daily job's decisions, without Deno or Supabase APIs so the extension's tests can run them.

import { isDue } from './schedule.ts';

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
 * Email each student once, listing every professor whose next nudge is due.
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
      if (rows) rows.push(r);
      else byUser.set(r.user_id, [r]);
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
