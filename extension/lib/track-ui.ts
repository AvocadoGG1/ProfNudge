import { send } from './messaging';
import { readProfessorPage, trackButtonAnchor } from './rmp';
import { isValidTermEndDate, TERM_END_MAX, TERM_END_MIN, TERM_END_RANGE_ERROR, termChoices } from './terms';
import { STATE_KEY, type AppState, type Status, type SyncNotice, type Term } from './types';
import { h, mountShadow } from './ui';

const HOST_ID = 'profnudge-track';
const DIALOG_TITLE_ID = 'profnudge-track-dialog-title';
const AUTH_SESSION_KEY = /^sb-.*-auth-token$/;
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface ActiveTrackButton {
  rmpId: number;
  host: HTMLElement;
  update: (st: AppState, notice?: SyncNotice) => void;
  cleanup: () => void;
}

let activeTrack: ActiveTrackButton | null = null;

function storageOnChanged() {
  return typeof browser !== 'undefined' ? browser.storage?.onChanged : undefined;
}

function parseAuthEmail(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const parsed = JSON.parse(raw) as { user?: { email?: unknown } };
    return typeof parsed?.user?.email === 'string' ? parsed.user.email : null;
  } catch {
    return null;
  }
}

function mergeStoredState(prev: AppState | null, raw: unknown, authEmail?: string | null): AppState | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Partial<AppState>;
  if (!Array.isArray(s.professors)) return null;
  const email = authEmail !== undefined ? authEmail : ('email' in s ? (s.email ?? null) : (prev?.email ?? null));
  return {
    email,
    pendingEmail: 'pendingEmail' in s ? (s.pendingEmail ?? null) : (prev?.pendingEmail ?? null),
    professors: s.professors,
    terms: Array.isArray(s.terms) ? s.terms : (prev?.terms ?? []),
    school: 'school' in s ? (s.school ?? null) : (prev?.school ?? null),
    courses: s.courses && typeof s.courses === 'object' ? s.courses : (prev?.courses ?? {}),
    ...(s.syncNotice ? { syncNotice: s.syncNotice } : {}),
  };
}

/** Remove the mounted Track button (if any) and clean up its storage listener. */
export function unmountTrackButton(doc: Document = document) {
  if (activeTrack && activeTrack.host.ownerDocument === doc) {
    activeTrack.cleanup();
  }
  doc.getElementById(HOST_ID)?.remove();
}

/** Update the currently mounted Track button for `rmpId` with fresh state, without disturbing an open dialog. */
export function updateTrackButton(rmpId: number, st: AppState, notice?: SyncNotice) {
  if (!activeTrack) return;
  if (!activeTrack.host.isConnected) {
    activeTrack.cleanup();
    return;
  }
  if (activeTrack.rmpId !== rmpId) return;
  activeTrack.update(st, notice);
}

function focusableElements(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => !el.hidden && !el.closest('[hidden]'));
}

function shadowActiveElement(root: ShadowRoot): HTMLElement | null {
  try {
    return root.activeElement instanceof HTMLElement ? root.activeElement : null;
  } catch {
    return null;
  }
}

function activeElementIn(root: ShadowRoot): HTMLElement | null {
  const inShadow = shadowActiveElement(root);
  if (inShadow) return inShadow;
  if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body && document.activeElement.isConnected) {
    return document.activeElement;
  }
  return null;
}

const CSS = `
.wrap { margin: 12px 0; display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.notice { margin: -4px 0 8px; }
.btn-ghost:disabled { opacity: .5; cursor: default; }
.btn-inactive { background: #eee; color: #555; }
.backdrop { position: fixed; inset: 0; background: rgba(0,0,0,.4); display: flex; align-items: center; justify-content: center; z-index: 2147483647; padding: 16px; }
.card { width: 100%; max-width: 380px; }
h2 { margin: 0 0 4px; font-size: 18px; }
.actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 16px; }
`;

const STATUS_TEXT: Record<Status, string> = {
  waiting: '✓ Tracked for',
  done: '✓ Reviewed for',
  skipped: 'Skipped for',
};

/** Inject the Track button on a professor page. Safe to call repeatedly. */
export async function mountTrackButton(rmpId: number) {
  const anchor = trackButtonAnchor(document);
  const info = readProfessorPage(document);
  if (!anchor || !info) return;

  const existing = document.getElementById(HOST_ID);
  if (existing?.dataset.rmpId === String(rmpId)) return;
  activeTrack?.cleanup();
  existing?.remove();

  const host = h('div', { id: HOST_ID });
  host.dataset.rmpId = String(rmpId);
  anchor.after(host);
  const root = mountShadow(host, CSS);
  const wrap = h('div', { class: 'wrap' });
  const noticeEl = h('div', { class: 'notice', role: 'status' });
  root.append(wrap, noticeEl);

  let currentState: AppState | null = null;
  let stateVersion = 0;

  const render = (st: AppState, notice?: SyncNotice, { preserveNotice = false } = {}) => {
    currentState = st;
    stateVersion += 1;
    // Past terms don't count: the student may be taking this professor again.
    const untracked: Term[] = [];
    const statuses: HTMLElement[] = [];
    for (const term of termChoices()) {
      const tracked = st.professors.find((p) => p.rmpId === rmpId && p.termKey === term.key);
      if (!tracked) {
        untracked.push(term);
        continue;
      }
      const style = tracked.status === 'skipped' ? 'btn-inactive' : 'btn-tracked';
      statuses.push(h('span', { class: `btn ${style}`, title: 'Manage in the ProfNudge popup' }, `${STATUS_TEXT[tracked.status]} ${term.label}`));
    }
    const open = (e: Event) => {
      if (root.querySelector('.backdrop')) return;
      const latest = currentState ?? st;
      const latestUntracked = termChoices().filter(
        (term) => !latest.professors.some((p) => p.rmpId === rmpId && p.termKey === term.key),
      );
      if (!latestUntracked.length) {
        render(latest, undefined, { preserveNotice: true });
        return;
      }
      openDialog(root, latest, latestUntracked, { rmpId, ...info }, render, e.currentTarget as HTMLElement | null);
    };
    wrap.replaceChildren(...statuses);
    if (untracked.length) {
      wrap.append(
        statuses.length
          ? h('button', { class: 'btn btn-ghost', onclick: open }, 'Track another term')
          : h('button', { class: 'btn btn-primary', onclick: open }, '🔔 Track — remind me to review'),
      );
    }
    if (notice) {
      noticeEl.replaceChildren(h('div', { class: notice.kind === 'rejected' ? 'err' : 'muted' }, notice.message));
    } else if (!preserveNotice) {
      noticeEl.replaceChildren();
    }
  };

  const storageEvents = storageOnChanged();
  let cleanedUp = false;
  const onStorageChanged = (changes: Record<string, { newValue?: unknown }>, areaName?: string) => {
    if (!host.isConnected) {
      cleanup();
      return;
    }
    if (areaName && areaName !== 'local') return;
    const authKey = Object.keys(changes).find((k) => AUTH_SESSION_KEY.test(k));
    const authEmail = authKey ? parseAuthEmail(changes[authKey]?.newValue) : undefined;
    const stateChange = changes[STATE_KEY];
    if (stateChange) {
      const next = mergeStoredState(currentState, stateChange.newValue, authEmail);
      if (next) render(next, undefined, { preserveNotice: true });
      return;
    }
    if (authEmail !== undefined && currentState) {
      currentState = { ...currentState, email: authEmail };
    }
  };
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    storageEvents?.removeListener?.(onStorageChanged);
    host.remove();
    if (activeTrack?.host === host) activeTrack = null;
  };
  storageEvents?.addListener?.(onStorageChanged);
  activeTrack = {
    rmpId,
    host,
    update: (st, notice) => render(st, notice, { preserveNotice: notice === undefined }),
    cleanup,
  };

  // On failure the host stays and offers a retry. Removing it would trigger the content script's
  // MutationObserver and remount in a loop.
  const load = async () => {
    const loadVersion = stateVersion;
    let st: AppState | undefined;
    try {
      st = (await send({ type: 'getState' })).state;
    } catch (e) {
      console.warn('[ProfNudge]', e);
    }
    if (cleanedUp || !host.isConnected || stateVersion !== loadVersion) return;
    if (st) render(st);
    else wrap.replaceChildren(h('button', { class: 'btn btn-ghost', onclick: retry }, "ProfNudge couldn't load. Try again"));
  };
  const retry = (e: Event) => {
    (e.currentTarget as HTMLButtonElement).disabled = true;
    void load();
  };
  await load();
}

/** Second step of the Track dialog for a signed-out student: type the emailed code. */
function showCodeStep(
  close: () => void,
  form: HTMLFormElement,
  email: string,
  profName: string,
  done: (st: AppState, notice?: SyncNotice) => void,
) {
  const code = h('input', {
    id: 'pn-track-code',
    type: 'text',
    inputmode: 'numeric',
    autocomplete: 'one-time-code',
    maxlength: '10',
    placeholder: '123456',
  });
  const msg = h('div', { 'aria-live': 'polite' });
  const verify = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Sign in');
  const resend = h('button', { class: 'btn btn-ghost', type: 'button' }, 'Send a new code');
  resend.addEventListener('click', async () => {
    if (resend.disabled) return;
    msg.replaceChildren();
    resend.disabled = true;
    try {
      const r = await send({ type: 'signIn', email });
      if (!step.isConnected) return;
      msg.replaceChildren(
        r.ok
          ? h('div', { class: 'ok', role: 'status' }, `New code sent to ${email}.`)
          : h('div', { class: 'err', role: 'alert' }, r.error),
      );
    } catch (err) {
      console.warn('[ProfNudge]', err);
      if (step.isConnected) {
        msg.replaceChildren(h('div', { class: 'err', role: 'alert' }, 'Couldn’t send a new code right now. Try again.'));
      }
    } finally {
      resend.disabled = false;
    }
  });

  const step = h(
    'form',
    {},
    h('h2', { id: DIALOG_TITLE_ID }, 'Check your email'),
    h('div', {}, `We sent a sign-in code to ${email}. Type it here to turn on reminders. ${profName} is saved either way.`),
    h('label', { for: 'pn-track-code' }, 'Sign-in code'),
    code,
    msg,
    h('div', { class: 'actions' }, resend, h('button', { class: 'btn btn-ghost', type: 'button', onclick: close }, 'Later'), verify),
  );
  step.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!code.value.trim() || verify.disabled) return;
    msg.replaceChildren();
    verify.disabled = true;
    try {
      const r = await send({ type: 'verifyCode', code: code.value });
      if (!step.isConnected) return;
      if (r.ok) {
        done(r.state, r.notice);
        close();
      } else {
        if (r.state) done(r.state);
        msg.replaceChildren(h('div', { class: 'err', role: 'alert' }, r.error));
      }
    } catch (err) {
      console.warn('[ProfNudge]', err);
      if (step.isConnected) {
        msg.replaceChildren(h('div', { class: 'err', role: 'alert' }, 'Couldn’t verify right now. Try again.'));
      }
    } finally {
      verify.disabled = false;
    }
  });
  form.replaceWith(step);
  code.focus();
}

function openDialog(
  root: ShadowRoot,
  st: AppState,
  choices: Term[], // terms this professor isn't tracked for yet; never empty
  prof: { rmpId: number; name: string; school: string },
  done: (st: AppState, notice?: SyncNotice) => void,
  trigger: HTMLElement | null = null,
) {
  const returnFocusTo = activeElementIn(root) ?? trigger;

  // Prefer an end date the student already set for that term.
  for (const c of choices) {
    const known = st.terms.find((t) => t.key === c.key);
    if (known) c.endDate = known.endDate;
  }

  const termSel = h('select', { id: 'pn-track-term' }, ...choices.map((t) => h('option', { value: t.key }, t.label)));
  const endInput = h('input', {
    id: 'pn-track-end',
    type: 'date',
    value: choices[0]!.endDate,
    min: TERM_END_MIN,
    max: TERM_END_MAX,
  });
  termSel.addEventListener('change', () => {
    endInput.value = choices.find((t) => t.key === termSel.value)!.endDate;
    msg.replaceChildren();
  });
  endInput.addEventListener('input', () => msg.replaceChildren());

  const needsEmail = !st.email;
  const emailInput = h('input', { id: 'pn-track-email', type: 'email', placeholder: 'you@school.edu', value: st.pendingEmail ?? '' });
  const msg = h('div', { 'aria-live': 'polite' });
  const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Track');

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKeyDown);
    backdrop.removeEventListener('keydown', onKeyDown);
    backdrop.remove();
    if (returnFocusTo?.isConnected) returnFocusTo.focus();
    else root.querySelector<HTMLElement>('.wrap button')?.focus();
  };

  const form = h(
    'form',
    {},
    h('h2', { id: DIALOG_TITLE_ID }, `Remind me to review ${prof.name}`),
    h('div', { class: 'muted' }, 'We email you when the term ends — 3 reminders max. Your review itself never leaves your browser.'),
    h('label', { for: 'pn-track-term' }, 'Which term are you taking this class?'),
    termSel,
    h('label', { for: 'pn-track-end' }, 'When does that term end (after finals)?'),
    endInput,
    needsEmail && h('label', { for: 'pn-track-email' }, 'Email for the reminder'),
    needsEmail && emailInput,
    needsEmail && h('div', { class: 'muted' }, "We'll email you a sign-in code to type in next."),
    msg,
    h('div', { class: 'actions' }, h('button', { class: 'btn btn-ghost', type: 'button', onclick: close }, 'Cancel'), submit),
  );

  const dialog = h('div', { class: 'card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': DIALOG_TITLE_ID }, form);
  const backdrop = h('div', { class: 'backdrop' }, dialog);
  backdrop.addEventListener('click', (e) => e.target === backdrop && close());

  const handled = new WeakSet<Event>();
  const onKeyDown = (e: KeyboardEvent) => {
    if (handled.has(e)) return;
    handled.add(e);
    if (!backdrop.isConnected) {
      close();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key !== 'Tab') return;
    const focusables = focusableElements(dialog);
    if (!focusables.length) {
      e.preventDefault();
      return;
    }
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    const active = shadowActiveElement(root);
    if (e.shiftKey) {
      if (!active || active === first || !dialog.contains(active)) {
        e.preventDefault();
        last.focus();
      }
    } else if (!active || active === last || !dialog.contains(active)) {
      e.preventDefault();
      first.focus();
    }
  };
  document.addEventListener('keydown', onKeyDown);
  backdrop.addEventListener('keydown', onKeyDown);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const base = choices.find((t) => t.key === termSel.value)!;
    const endDate = endInput.value || base.endDate;
    if (!isValidTermEndDate(endDate)) {
      msg.replaceChildren(h('div', { class: 'err', role: 'alert' }, TERM_END_RANGE_ERROR));
      endInput.focus();
      return;
    }
    const term: Term = { ...base, endDate };
    const email = needsEmail ? emailInput.value.trim() : undefined;
    if (needsEmail && !email) {
      msg.replaceChildren(h('div', { class: 'err', role: 'alert' }, 'Enter an email so we can remind you.'));
      return;
    }
    msg.replaceChildren();
    submit.disabled = true;
    let r;
    try {
      r = await send({ type: 'track', prof, term, email });
    } catch (err) {
      console.warn('[ProfNudge]', err);
      submit.disabled = false;
      msg.replaceChildren(h('div', { class: 'err', role: 'alert' }, 'Couldn’t save right now. Try again.'));
      return;
    }
    if (!r.ok) {
      submit.disabled = false;
      if (r.state) done(r.state);
      msg.replaceChildren(h('div', { class: 'err', role: 'alert' }, r.error));
      return;
    }
    const isTracked = r.state.professors.some((p) => p.rmpId === prof.rmpId && p.termKey === term.key);
    if (!isTracked && r.notice?.kind === 'rejected') {
      submit.disabled = false;
      done(r.state);
      msg.replaceChildren(h('div', { class: 'err', role: 'alert' }, r.notice.message));
      return;
    }
    done(r.state, r.notice);
    if (r.state.email) close();
    else showCodeStep(close, form, email!, prof.name, done);
  });

  root.append(backdrop);
  (needsEmail ? emailInput : termSel).focus();
}
