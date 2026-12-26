export const OFFLINE_SYNC_NOTICE = 'Saved locally — will sync when you’re back online.';
export const NETWORK_ERROR_MESSAGE = 'Couldn’t reach ProfNudge. Check your connection and try again.';

export interface ApiErrorOptions {
  code?: string;
  details?: string;
  hint?: string;
  status?: number;
  cause?: unknown;
}

/** Error thrown by Supabase/PostgREST calls with HTTP status and Postgres/PostgREST metadata preserved. */
export class ApiError extends Error {
  code?: string;
  details?: string;
  hint?: string;
  status?: number;

  constructor(message: string, opts: ApiErrorOptions = {}) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = 'ApiError';
    this.code = opts.code;
    this.details = opts.details;
    this.hint = opts.hint;
    this.status = opts.status;
  }
}

interface ErrorLike {
  name?: unknown;
  message?: unknown;
  code?: unknown;
  details?: unknown;
  hint?: unknown;
  status?: unknown;
}

function readError(err: unknown) {
  const e = (typeof err === 'object' && err !== null ? err : {}) as ErrorLike;
  const name = typeof e.name === 'string' ? e.name : '';
  const message = typeof e.message === 'string' ? e.message : typeof err === 'string' ? err : '';
  const code = typeof e.code === 'string' ? e.code : '';
  const details = typeof e.details === 'string' ? e.details : '';
  const hint = typeof e.hint === 'string' ? e.hint : '';
  const status = typeof e.status === 'number' ? e.status : undefined;
  return { name, message, code, details, hint, status };
}

/** Auth/session expiry errors that should re-authenticate or retry rather than dropping changes. */
export function isAuthError(err: unknown): boolean {
  const { message, code, status } = readError(err);
  if (status === 401) return true;
  if (/^PGRST3\d{2}$/i.test(code)) return true;
  return /\bjwt\b|token.*expired|invalid.*token|session.*expired|not authenticated/i.test(message);
}

/** Connectivity, offline, DNS, or timeout failures. */
export function isNetworkError(err: unknown): boolean {
  const { name, message, status } = readError(err);
  if (status === 0) return true;
  if (name === 'AbortError' || name === 'TimeoutError' || name === 'AuthRetryableFetchError') return true;
  return /failed to fetch|networkerror|network request failed|load failed|fetch failed|net::err_|err_internet_disconnected|timed?\s*out|aborted|offline/i.test(
    message,
  );
}

/** Transient errors (offline, timeout, auth expiry, rate limit, 5xx, server/connection SQLSTATEs). */
export function isTransientError(err: unknown): boolean {
  if (isAuthError(err) || isNetworkError(err)) return true;
  const { code, status } = readError(err);
  if (status === 408 || status === 429 || (status !== undefined && status >= 500)) return true;
  return /^(PGRST0\d{2}|08[0-9A-Z]{3}|40[0-9A-Z]{3}|53[0-9A-Z]{3}|57[0-9A-Z]{3}|58[0-9A-Z]{3})$/i.test(code);
}

const isClientError = (status?: number) => status !== undefined && status >= 400 && status < 500;

/**
 * True when the server permanently rejected a change (invalid data, constraint violation, RLS/permission
 * denial, or 4xx PostgREST client error — excluding auth expiry, timeouts, rate limits, and network errors).
 * A 4xx status alone isn't enough: a web filter or proxy can answer with its own page. Real rejections
 * always carry a Postgres SQLSTATE or PostgREST code.
 */
export function isPermanentRejection(err: unknown): boolean {
  if (isTransientError(err)) return false;
  const { code, status } = readError(err);
  if (/^(22[0-9A-Z]{3}|23[0-9A-Z]{3}|42501|PGRST[12]\d{2})$/i.test(code)) return true;
  return isClientError(status) && /^([0-9][0-9A-Z]{4}|P0[0-9A-Z]{3})$/.test(code);
}

export type ChangeKind = 'term' | 'track' | 'untrack' | 'done';

/** Translate a permanent Postgres/PostgREST rejection into a clear, user-friendly message. */
export function friendlyRejectionMessage(err: unknown, kind?: ChangeKind): string {
  const { message, code, details, hint, status } = readError(err);
  const text = [message, details, hint].filter(Boolean).join(' ');

  if (/end_date_range/i.test(text)) {
    return 'Term end date must be between 2000 and 2100.';
  }
  if (code === '22007' || code === '22008' || /invalid input syntax for type date|date\/time field value out of range/i.test(text)) {
    return 'That term end date isn’t a valid date.';
  }
  if (/tracked_professors_name_check|length\(name\)/i.test(text) || (code === '22001' && /\bname\b/i.test(text))) {
    return 'Professor name is too long to save (200 characters max).';
  }
  if (/tracked_professors_school_check|length\(school\)/i.test(text) || (code === '22001' && /\bschool\b/i.test(text))) {
    return 'School name is too long to save (200 characters max).';
  }
  if (code === '22001') {
    return 'That professor or school name is too long to save (200 characters max).';
  }
  if (/terms_term_key_check|term_key/i.test(text)) {
    return 'That term isn’t valid and couldn’t be saved.';
  }
  if (/nudges_sent_range/i.test(text)) {
    return 'That reminder update was rejected by the server.';
  }
  if (code === '23503') {
    return 'Couldn’t save that professor because its term wasn’t accepted by the server.';
  }
  if (code === '42501' || status === 403 || /row-level security|permission denied/i.test(text)) {
    return 'Your account doesn’t have permission to save that change. Try signing out and back in.';
  }

  switch (kind) {
    case 'term':
      return 'Couldn’t save that term end date — the server rejected it.';
    case 'track':
      return 'Couldn’t save that professor — the server rejected it.';
    case 'untrack':
      return 'Couldn’t remove that professor — the server rejected it.';
    case 'done':
      return 'Couldn’t mark that professor as reviewed — the server rejected it.';
    default:
      return 'A change was rejected by the server and couldn’t be saved.';
  }
}

/** Translate any thrown error into a user-safe message (never leaking raw fetch or DB errors). */
export function friendlyErrorMessage(err: unknown, fallback = 'Something went wrong. Please try again.'): string {
  if (isNetworkError(err)) return NETWORK_ERROR_MESSAGE;
  const { message, status } = readError(err);
  // Any other 4xx may hold a web filter's HTML page, so don't show its text.
  if (isPermanentRejection(err) || (isClientError(status) && !isTransientError(err))) return friendlyRejectionMessage(err);
  return message || fallback;
}
