import { createClient, type SupportedStorage } from '@supabase/supabase-js';
import { ApiError, friendlyErrorMessage } from './sync-errors';
import type { Term, TrackedProfessor } from './types';

function checkResponse(res: {
  error: { message: string; code?: string; details?: string; hint?: string } | null;
  status?: number;
}) {
  if (!res.error) return;
  throw new ApiError(res.error.message, {
    code: res.error.code,
    details: res.error.details,
    hint: res.error.hint,
    status: res.status,
    cause: res.error,
  });
}

/** Supabase session lives in extension storage (service workers have no localStorage). */
const extensionStorage: SupportedStorage = {
  async getItem(key) {
    const r = await browser.storage.local.get(key);
    return (r[key] as string | undefined) ?? null;
  },
  async setItem(key, value) {
    await browser.storage.local.set({ [key]: value });
  },
  async removeItem(key) {
    await browser.storage.local.remove(key);
  },
};

/** Supabase's default key, spelled out so storedUser() can read the session. Changing it signs everyone out. */
const SESSION_KEY = `sb-${new URL(import.meta.env.VITE_SUPABASE_URL).hostname.split('.')[0]}-auth-token`;

async function supabaseFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  // With no usable session, supabase-js sends the public key as the token. To that visitor every table looks
  // empty and a delete "succeeds" on nothing, so a sync would drop saves. Every table and RPC here needs a user.
  if (new Headers(init?.headers).get('Authorization') === `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}`
    && new URL(input instanceof Request ? input.url : input).pathname.startsWith('/rest/v1/')) {
    return Response.json({ message: 'Couldn’t confirm you’re signed in. Try again, or sign out and back in.' }, { status: 401 });
  }
  // State changes run one at a time, so a stalled request must not hold up the rest.
  const res = await fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(15_000) });
  // @supabase/postgrest-js turns an empty 404 into 204 No Content (success), which would drop a blocked save.
  if (res.status === 404 && init?.method !== 'HEAD' && !(await res.clone().text())) {
    return new Response('Not Found', { status: 404, statusText: res.statusText || 'Not Found' });
  }
  return res;
}

export const supabase = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY, {
  global: { fetch: supabaseFetch },
  auth: {
    storageKey: SESSION_KEY,
    storage: extensionStorage,
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
    flowType: 'implicit',
  },
});

type SessionUser = { id: string; email?: string };

/** The signed-in user, read straight from storage: instant, and works offline with an expired token. */
export async function storedUser(): Promise<SessionUser | null> {
  const raw = await extensionStorage.getItem(SESSION_KEY);
  return raw ? ((JSON.parse(raw) as { user?: SessionUser }).user ?? null) : null;
}

/** The signed-in user with a usable token. May go to the network to refresh it; null if that fails. */
export async function currentUser(): Promise<SessionUser | null> {
  const { data } = await supabase.auth.getSession();
  return data.session?.user ?? null;
}

/**
 * Sign-in is a one-time code typed into the extension, not a magic link: school mail
 * filters (e.g. Microsoft Safe Links) open links to scan them, which uses up a magic link
 * before the student clicks it. A scanner can't type a code.
 * The Supabase "Magic Link" and "Confirm signup" email templates must show {{ .Token }}.
 */
export async function sendCode(email: string) {
  const { error } = await supabase.auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
  if (error) throw new Error(friendlyErrorMessage(error));
}

export async function verifyCode(email: string, code: string) {
  const { error } = await supabase.auth.verifyOtp({ email, token: code.replace(/\s/g, ''), type: 'email' });
  if (error) {
    throw new Error(
      /expired|invalid/i.test(error.message)
        ? 'That code is wrong or expired. Check it, or send a new one.'
        : friendlyErrorMessage(error),
    );
  }
}

export async function signOut() {
  await supabase.auth.signOut({ scope: 'local' });
}

/** Save a term, replacing the server's end date. */
export async function upsertTerm(userId: string, t: Term) {
  const res = await supabase
    .from('terms')
    .upsert({ user_id: userId, term_key: t.key, label: t.label, end_date: t.endDate });
  checkResponse(res);
}

/** Make sure a term exists, keeping the server's copy if there is one. */
export async function insertTerm(userId: string, t: Term) {
  const res = await supabase
    .from('terms')
    .upsert({ user_id: userId, term_key: t.key, label: t.label, end_date: t.endDate }, { ignoreDuplicates: true });
  checkResponse(res);
}

/** Add a professor, keeping the server's row (and its done/skipped status) if there is one. */
export async function insertProfessor(userId: string, p: TrackedProfessor) {
  const res = await supabase.from('tracked_professors').upsert(
    {
      user_id: userId,
      rmp_id: p.rmpId,
      name: p.name,
      school: p.school,
      term_key: p.termKey,
      status: p.status,
    },
    { onConflict: 'user_id,rmp_id,term_key', ignoreDuplicates: true },
  );
  checkResponse(res);
}

export async function deleteProfessor(userId: string, rmpId: number, termKey: string) {
  const res = await supabase
    .from('tracked_professors')
    .delete()
    .match({ user_id: userId, rmp_id: rmpId, term_key: termKey });
  checkResponse(res);
}

export async function markDoneRemote(userId: string, rmpId: number, termKey: string) {
  const res = await supabase
    .from('tracked_professors')
    .update({ status: 'done' })
    .match({ user_id: userId, rmp_id: rmpId, term_key: termKey, status: 'waiting' });
  checkResponse(res);
}

export async function setUnsubscribed(userId: string, unsubscribed: boolean) {
  const res = await supabase.from('user_settings').upsert({ user_id: userId, unsubscribed });
  checkResponse(res);
}

export async function fetchRemote(): Promise<{ terms: Term[]; professors: TrackedProfessor[]; unsubscribed: boolean }> {
  const [t, p, settings] = await Promise.all([
    supabase.from('terms').select('term_key,label,end_date'),
    supabase.from('tracked_professors').select('rmp_id,name,school,term_key,status,nudges_sent'),
    supabase.from('user_settings').select('unsubscribed').maybeSingle(),
  ]);
  checkResponse(t);
  checkResponse(p);
  checkResponse(settings);
  return {
    terms: t.data!.map((r) => ({ key: r.term_key, label: r.label, endDate: r.end_date })),
    professors: p.data!.map((r) => ({
      rmpId: r.rmp_id,
      name: r.name,
      school: r.school,
      termKey: r.term_key,
      status: r.status,
      nudgesSent: r.nudges_sent,
      synced: true,
    })),
    unsubscribed: Boolean(settings.data?.unsubscribed),
  };
}

export async function deleteAccount() {
  const res = await supabase.rpc('delete_my_account');
  checkResponse(res);
  await signOut();
}
