// Action handling for signed email links (done / skip / unsub),
// without Deno or Supabase APIs so the extension's tests can run it.

export type Action = 'done' | 'skip' | 'unsub';
export type TrackedStatus = 'waiting' | 'done' | 'skipped';

export interface DbError {
  code?: string;
  message?: string;
}

export interface ActionDeps {
  unsubscribe(userId: string): Promise<{ error: DbError | null }>;
  updateWaitingStatus(id: string, status: 'done' | 'skipped'): Promise<{ updated: boolean; error: DbError | null }>;
  getRowStatus(id: string): Promise<{ status: TrackedStatus | null; error: DbError | null }>;
}

export interface ActionResult {
  status: number;
  ok: boolean;
  message: string;
}

export const MESSAGES: Record<Action, string> = {
  done: 'Marked as reviewed. Thanks for helping future students!',
  skip: "Skipped. We won't remind you about this professor again.",
  unsub: "You're unsubscribed. No more ProfNudge emails.",
};

export const NOOP_MESSAGES = {
  done: 'Nothing to change — this professor is already marked as reviewed.',
  skipped: 'Nothing to change — this professor is already marked as skipped.',
  missing: "Nothing to change — you're no longer tracking this professor.",
} as const;

export const ERROR_MESSAGE = 'Something went wrong. Please try again later.';

/** Postgres foreign_key_violation: user_settings.user_id references auth.users. */
const FK_VIOLATION = '23503';

export async function applyAction(deps: ActionDeps, action: Action, target: string): Promise<ActionResult> {
  if (action === 'unsub') {
    const { error } = await deps.unsubscribe(target);
    // If the user already deleted their account, the FK fails — they won't get any emails either way.
    if (!error || error.code === FK_VIOLATION) return { status: 200, ok: true, message: MESSAGES.unsub };
    return { status: 500, ok: false, message: ERROR_MESSAGE };
  }

  const nextStatus = action === 'done' ? 'done' : 'skipped';
  const { updated, error } = await deps.updateWaitingStatus(target, nextStatus);
  if (error) return { status: 500, ok: false, message: ERROR_MESSAGE };
  if (updated) return { status: 200, ok: true, message: MESSAGES[action] };

  const { status, error: lookupError } = await deps.getRowStatus(target);
  if (lookupError) return { status: 500, ok: false, message: ERROR_MESSAGE };
  if (status === 'done') return { status: 200, ok: true, message: NOOP_MESSAGES.done };
  if (status === 'skipped') return { status: 200, ok: true, message: NOOP_MESSAGES.skipped };
  if (status === null) return { status: 200, ok: true, message: NOOP_MESSAGES.missing };
  return { status: 500, ok: false, message: ERROR_MESSAGE };
}
