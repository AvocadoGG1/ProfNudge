// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { send } from '../../lib/messaging';
import { isValidTermEndDate } from '../../lib/terms';
import type { AppState, Term, TrackedProfessor } from '../../lib/types';
import { mountPopup, UNDO_DELAY_MS } from './main';

vi.mock('../../lib/messaging', () => ({ send: vi.fn() }));
const sendMock = vi.mocked(send);

const FALL: Term = { key: 'fall-2026', label: 'Fall 2026', endDate: '2026-12-15' };
const SPRING: Term = { key: 'spring-2027', label: 'Spring 2027', endDate: '2027-05-15' };

const ADA: TrackedProfessor = {
  rmpId: 1,
  name: 'Ada Lovelace',
  school: 'Test State',
  termKey: 'fall-2026',
  status: 'waiting',
  nudgesSent: 0,
  synced: true,
};

const GRACE: TrackedProfessor = {
  rmpId: 2,
  name: 'Grace Hopper',
  school: 'Test State',
  termKey: 'fall-2026',
  status: 'waiting',
  nudgesSent: 0,
  synced: true,
};

const ALAN: TrackedProfessor = {
  rmpId: 3,
  name: 'Alan Turing',
  school: 'Test State',
  termKey: 'spring-2027',
  status: 'done',
  nudgesSent: 1,
  synced: true,
};

function makeState(overrides: Partial<AppState> = {}): AppState {
  return {
    email: 'student@example.edu',
    pendingEmail: null,
    terms: [FALL],
    professors: [ADA, GRACE],
    school: null,
    courses: {},
    ...overrides,
  };
}

let container: HTMLElement;
let disposePopup: (() => void) | undefined;

async function startPopup(initial: AppState) {
  sendMock
    .mockResolvedValueOnce({ ok: true, state: initial }) // getState
    .mockResolvedValueOnce({ ok: true, state: initial }); // sync
  const popup = mountPopup(container);
  disposePopup = popup.dispose;
  await popup.start();
  sendMock.mockClear();
  return popup;
}

beforeEach(() => {
  vi.stubGlobal('__BUILD_TIME__', '2026-10-01T12:00:00.000Z');
  vi.stubGlobal('browser', {
    runtime: {
      getManifest: () => ({ version: '0.2.2' }),
      onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
    },
  });
  document.body.innerHTML = '<div id="root"></div>';
  container = document.getElementById('root')!;
});

afterEach(() => {
  disposePopup?.();
  disposePopup = undefined;
  sendMock.mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('isValidTermEndDate', () => {
  it('accepts real dates between 2000-01-01 and 2100-12-31', () => {
    expect(isValidTermEndDate('2000-01-01')).toBe(true);
    expect(isValidTermEndDate('2026-12-15')).toBe(true);
    expect(isValidTermEndDate('2024-02-29')).toBe(true);
    expect(isValidTermEndDate('2100-12-31')).toBe(true);
  });

  it('rejects partial, out-of-range, and impossible dates', () => {
    for (const bad of ['', '0002-12-15', '0020-12-15', '0202-12-15', '1999-12-31', '2101-01-01', '2026-02-29', '2026-13-01', 'not-a-date']) {
      expect(isValidTermEndDate(bad)).toBe(false);
    }
  });
});

describe('popup term end date', () => {
  it('sets min/max, ignores partial typing changes, and commits on Enter without losing focus', async () => {
    await startPopup(makeState());
    const input = container.querySelector<HTMLInputElement>('input[type="date"]')!;
    expect(input.min).toBe('2000-01-01');
    expect(input.max).toBe('2100-12-31');

    input.focus();
    expect(document.activeElement).toBe(input);

    // Simulate Chrome firing input/change for each partial year digit while typing "2027".
    for (const partial of ['0002-12-15', '0020-12-15', '0202-12-15', '2027-12-15']) {
      input.value = partial;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    expect(sendMock).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);

    const updated = makeState({ terms: [{ ...FALL, endDate: '2027-12-15' }] });
    sendMock.mockResolvedValueOnce({ ok: true, state: updated });

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1));
    expect(sendMock).toHaveBeenCalledWith({ type: 'setTermEnd', termKey: 'fall-2026', endDate: '2027-12-15' });

    // Input element was updated in place rather than replaced, so it keeps focus.
    expect(container.querySelector<HTMLInputElement>('input[type="date"]')).toBe(input);
    expect(document.activeElement).toBe(input);

    // Blurring after committing on Enter does not send a duplicate request.
    input.blur();
    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it('commits valid changes on blur and skips unchanged dates', async () => {
    await startPopup(makeState());
    const input = container.querySelector<HTMLInputElement>('input[type="date"]')!;

    input.focus();
    input.blur();
    expect(sendMock).not.toHaveBeenCalled();

    const updated = makeState({ terms: [{ ...FALL, endDate: '2026-12-20' }] });
    sendMock.mockResolvedValueOnce({ ok: true, state: updated });

    input.focus();
    input.value = '2026-12-20';
    input.blur();

    await vi.waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1));
    expect(sendMock).toHaveBeenCalledWith({ type: 'setTermEnd', termKey: 'fall-2026', endDate: '2026-12-20' });
  });

  it('rejects out-of-range dates on Enter and blur, reverts value, and shows a hint', async () => {
    await startPopup(makeState());
    const input = container.querySelector<HTMLInputElement>('input[type="date"]')!;

    input.focus();
    input.value = '0002-12-15';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));

    expect(sendMock).not.toHaveBeenCalled();
    expect(input.value).toBe('2026-12-15');
    const hint = container.querySelector<HTMLElement>('.term-err')!;
    expect(hint.hidden).toBe(false);
    expect(hint.textContent).toContain('2000');

    // Typing clears the hint, and blur with an out-of-range date also reverts without saving.
    input.value = '2101-01-01';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(hint.hidden).toBe(true);

    input.blur();
    expect(sendMock).not.toHaveBeenCalled();
    expect(input.value).toBe('2026-12-15');
    expect(hint.hidden).toBe(false);
  });

  it('reverts an invalid edit to the latest synced date on blur', async () => {
    const popup = await startPopup(makeState());
    const end = container.querySelector<HTMLInputElement>('input[type="date"]')!;
    end.focus();
    end.value = '0002-12-15';
    popup.render(makeState({ terms: [{ ...FALL, endDate: '2026-12-21' }] }), true);
    expect(end.value).toBe('0002-12-15');
    end.blur();
    expect(end.value).toBe('2026-12-21');
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('keeps a focused term date input intact across non-background renders and reorders on blur', async () => {
    const popup = await startPopup(makeState({ terms: [SPRING, FALL], professors: [ALAN, ADA] }));
    const fallInput = container.querySelector<HTMLInputElement>('input[data-term-key="fall-2026"]')!;
    fallInput.focus();
    fallInput.value = '0002-12-15';

    // Non-background render while user is mid-edit must not replace the focused input or clobber its value.
    popup.render(makeState({ terms: [SPRING, FALL], professors: [ALAN, ADA, GRACE] }));
    expect(container.querySelector<HTMLInputElement>('input[data-term-key="fall-2026"]')).toBe(fallInput);
    expect(document.activeElement).toBe(fallInput);
    expect(fallInput.value).toBe('0002-12-15');

    // Committing a later date on Enter keeps focus while focused, then reorders sections on blur.
    const moved = makeState({
      terms: [SPRING, { ...FALL, endDate: '2028-01-10' }],
      professors: [ALAN, ADA, GRACE],
    });
    sendMock.mockResolvedValueOnce({ ok: true, state: moved });

    fallInput.value = '2028-01-10';
    fallInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1));
    expect(document.activeElement).toBe(fallInput);

    fallInput.blur();
    const headings = [...container.querySelectorAll('.term-head strong')].map((el) => el.textContent);
    expect(headings).toEqual(['Fall 2026', 'Spring 2027']);
  });
});

describe('popup untrack undo flow', () => {
  const profNames = () => [...container.querySelectorAll('.prof .name a')].map((el) => el.textContent);
  const untrackBtn = (name: string) =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="Stop tracking ${name}"]`);
  const undoBanner = () => container.querySelector<HTMLElement>('.undo-banner');

  it('sets accessible aria-label on each untrack button, defers untrack, and restores on Undo', async () => {
    vi.useFakeTimers();
    await startPopup(makeState());

    const adaBtn = untrackBtn('Ada Lovelace')!;
    expect(adaBtn).not.toBeNull();
    expect(adaBtn.title).toBe('Untrack');
    expect(untrackBtn('Grace Hopper')).not.toBeNull();

    adaBtn.click();
    expect(sendMock).not.toHaveBeenCalled();
    expect(profNames()).toEqual(['Grace Hopper']);
    expect(undoBanner()!.textContent).toContain('Untracked Ada Lovelace');
    expect(undoBanner()!.textContent).toContain('Undo');

    undoBanner()!.querySelector<HTMLButtonElement>('button')!.click();
    expect(undoBanner()).toBeNull();
    expect(profNames()).toEqual(['Ada Lovelace', 'Grace Hopper']);

    await vi.advanceTimersByTimeAsync(UNDO_DELAY_MS * 2);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('flushes untrack after the undo timeout expires', async () => {
    vi.useFakeTimers();
    await startPopup(makeState());
    sendMock.mockResolvedValueOnce({ ok: true, state: makeState({ professors: [GRACE] }) });

    untrackBtn('Ada Lovelace')!.click();
    expect(sendMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(UNDO_DELAY_MS - 1);
    expect(sendMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock).toHaveBeenCalledWith({ type: 'untrack', rmpId: 1, termKey: 'fall-2026' });
    expect(undoBanner()).toBeNull();
    expect(profNames()).toEqual(['Grace Hopper']);
  });

  it('immediately flushes the first untrack when clicking untrack on a second professor', async () => {
    vi.useFakeTimers();
    await startPopup(makeState());
    sendMock.mockResolvedValueOnce({ ok: true, state: makeState({ professors: [GRACE] }) });

    untrackBtn('Ada Lovelace')!.click();
    expect(sendMock).not.toHaveBeenCalled();

    untrackBtn('Grace Hopper')!.click();
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock).toHaveBeenCalledWith({ type: 'untrack', rmpId: 1, termKey: 'fall-2026' });
    expect(profNames()).toEqual([]);
    expect(undoBanner()!.textContent).toContain('Untracked Grace Hopper');

    // Undoing restores Grace while Ada remains untracked.
    await Promise.resolve();
    undoBanner()!.querySelector<HTMLButtonElement>('button')!.click();
    expect(profNames()).toEqual(['Grace Hopper']);
    expect(undoBanner()).toBeNull();

    await vi.advanceTimersByTimeAsync(UNDO_DELAY_MS * 2);
    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it('flushes a pending untrack once on visibilitychange when hidden', async () => {
    vi.useFakeTimers();
    await startPopup(makeState());
    sendMock.mockResolvedValueOnce({ ok: true, state: makeState({ professors: [GRACE] }) });

    untrackBtn('Ada Lovelace')!.click();
    expect(sendMock).not.toHaveBeenCalled();

    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('pagehide'));

    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock).toHaveBeenCalledWith({ type: 'untrack', rmpId: 1, termKey: 'fall-2026' });
  });

  it('flushes a pending untrack on pagehide', async () => {
    vi.useFakeTimers();
    await startPopup(makeState());
    sendMock.mockResolvedValueOnce({ ok: true, state: makeState({ professors: [GRACE] }) });

    untrackBtn('Ada Lovelace')!.click();
    expect(sendMock).not.toHaveBeenCalled();

    window.dispatchEvent(new Event('pagehide'));

    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock).toHaveBeenCalledWith({ type: 'untrack', rmpId: 1, termKey: 'fall-2026' });
  });
});

describe('popup dark mode support footer', () => {
  it('uses theme-aware CSS variables for support text and links', () => {
    const css = readFileSync(resolve(import.meta.dirname, 'style.css'), 'utf8');
    expect(css).toMatch(/--link:\s*#3b5bdb/);
    expect(css).toMatch(/@media\s*\(prefers-color-scheme:\s*dark\)[\s\S]*--link:\s*#748ffc/);
    expect(css).toMatch(/\.support\s*\{[^}]*color:\s*var\(--muted\)/);
    expect(css).toMatch(/\.support a\s*\{[^}]*color:\s*var\(--link\)/);
  });
});

describe('popup sync notices', () => {
  const REJECTED = { kind: 'rejected', message: 'Term end date must be between 2000 and 2100.' } as const;

  it('shows a soft notice, not an error, when a change is saved offline', async () => {
    const popup = await startPopup(makeState());
    const end = container.querySelector<HTMLInputElement>('input[type="date"]')!;
    const saved = makeState({ terms: [{ ...FALL, endDate: '2026-12-20' }] });
    sendMock.mockResolvedValueOnce({ ok: true, state: saved, notice: { kind: 'offline', message: 'Saved locally' } });
    end.value = '2026-12-20';
    end.dispatchEvent(new Event('blur'));
    await vi.waitFor(() => expect(container.querySelector('.notice')?.textContent).toBe('Saved locally'));
    expect(container.querySelector('[role="alert"]:not([hidden])')).toBeNull();
    expect(end.value).toBe('2026-12-20');
    popup.dispose();
  });

  it('restores a rejected date without resubmitting on hide or blur, and dismisses the notice', async () => {
    await startPopup(makeState());
    const end = container.querySelector<HTMLInputElement>('input[type="date"]')!;
    end.focus();
    end.value = '2026-12-20';
    sendMock.mockResolvedValueOnce({ ok: true, state: makeState({ syncNotice: REJECTED }), notice: REJECTED });
    end.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    await vi.waitFor(() => expect(container.querySelector('.banner')?.textContent).toContain(REJECTED.message));

    sendMock.mockResolvedValue({ ok: true, state: makeState() });
    expect(document.activeElement).toBe(end);
    window.dispatchEvent(new Event('pagehide'));
    end.blur();
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(end.value).toBe(FALL.endDate);

    container.querySelector<HTMLButtonElement>('.banner button')!.click();
    await vi.waitFor(() => expect(container.querySelector('.banner')).toBeNull());
    expect(sendMock).toHaveBeenLastCalledWith({ type: 'clearNotice' });
  });

  it('keeps a newer date draft when the previous save fails', async () => {
    await startPopup(makeState());
    const end = container.querySelector<HTMLInputElement>('input[type="date"]')!;
    end.focus();
    end.value = '2026-12-20';
    sendMock.mockResolvedValueOnce({ ok: false, error: 'Save failed' });
    end.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    end.value = '2026-12-21';
    await vi.waitFor(() => expect(container.querySelector('.err')?.textContent).toBe('Save failed'));
    expect(end.value).toBe('2026-12-21');
    sendMock.mockResolvedValueOnce({ ok: true, state: makeState({ terms: [{ ...FALL, endDate: end.value }] }) });
    end.blur();
    expect(sendMock).toHaveBeenLastCalledWith({ type: 'setTermEnd', termKey: FALL.key, endDate: '2026-12-21' });
  });
});

describe('unsubscribed notice banner (issue #18)', () => {
  it('renders banner only when signed in and unsubscribed, disables button while in flight, and clears on re-subscribe', async () => {
    await startPopup(makeState({ unsubscribed: true }));
    const banner = container.querySelector<HTMLElement>('.unsubscribed-banner');
    expect(banner).not.toBeNull();
    expect(banner!.textContent).toContain('Reminder emails are paused (unsubscribed).');

    const btn = banner!.querySelector<HTMLButtonElement>('button')!;
    expect(btn.textContent).toBe('Turn reminders back on');

    let resolveResub!: (v: { ok: true; state: AppState }) => void;
    sendMock.mockImplementationOnce(() => new Promise((r) => (resolveResub = r)));

    btn.click();
    expect(btn.disabled).toBe(true);
    // Double-click while in flight does not send a second request.
    btn.click();
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock).toHaveBeenCalledWith({ type: 'setUnsubscribed', unsubscribed: false });

    resolveResub({ ok: true, state: makeState({ unsubscribed: false }) });
    await vi.waitFor(() => expect(container.querySelector('.unsubscribed-banner')).toBeNull());
  });

  it('re-enables the re-subscribe button if the request fails and hides banner when signed out', async () => {
    await startPopup(makeState({ unsubscribed: true }));
    sendMock.mockResolvedValueOnce({ ok: false, error: 'Server error' });
    container.querySelector<HTMLButtonElement>('.unsubscribed-banner button')!.click();
    await vi.waitFor(() => expect(container.querySelector('.err')?.textContent).toBe('Server error'));
    const liveBtn = container.querySelector<HTMLButtonElement>('.unsubscribed-banner button')!;
    expect(liveBtn.disabled).toBe(false);

    disposePopup?.();
    document.body.innerHTML = '<div id="root"></div>';
    container = document.getElementById('root')!;
    await startPopup(makeState({ email: null, unsubscribed: true }));
    expect(container.querySelector('.unsubscribed-banner')).toBeNull();
  });
});

describe('popup background sync, button guards, notices, contrast, and undo focus (issue #19)', () => {
  const profNames = () => [...container.querySelectorAll('.prof .name a')].map((el) => el.textContent);

  it('updates professor rows during background sync while a date input is focused without clobbering it, and syncs/reorders on blur', async () => {
    const popup = await startPopup(makeState({ terms: [SPRING, FALL], professors: [ALAN, ADA] }));
    const fallInput = container.querySelector<HTMLInputElement>('input[data-term-key="fall-2026"]')!;
    fallInput.focus();

    // Background sync adds Grace, marks Ada done, and moves Fall after Spring on the server.
    const synced = makeState({
      terms: [SPRING, { ...FALL, endDate: '2028-01-10' }],
      professors: [ALAN, { ...ADA, status: 'done' }, GRACE],
    });
    popup.render(synced, true);

    // Professor rows updated immediately, while the focused date input kept focus and wasn't clobbered.
    expect(profNames()).toEqual(['Alan Turing', 'Ada Lovelace', 'Grace Hopper']);
    expect(document.activeElement).toBe(fallInput);
    expect(fallInput.value).toBe('2026-12-15');

    // Blurring without editing applies the server's new date and flushes deferred section reorder.
    fallInput.blur();
    expect(fallInput.value).toBe('2028-01-10');
    const headings = [...container.querySelectorAll('.term-head strong')].map((el) => el.textContent);
    expect(headings).toEqual(['Fall 2026', 'Spring 2027']);
  });

  it('defers background bottom re-renders while a non-date element in bottom is focused, then flushes on focusout', async () => {
    const popup = await startPopup(makeState({ professors: [ADA] }));
    const reviewLink = container.querySelector<HTMLAnchorElement>('.prof a.btn')!;
    const untrackBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Stop tracking Ada Lovelace"]')!;
    reviewLink.focus();
    expect(document.activeElement).toBe(reviewLink);

    // Background sync adds Grace while Review now link has focus.
    popup.render(makeState({ professors: [ADA, GRACE] }), true);
    expect(document.activeElement).toBe(reviewLink);
    expect(profNames()).toEqual(['Ada Lovelace']);

    // Moving focus to another element inside bottom does NOT flush yet.
    reviewLink.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: untrackBtn }));
    untrackBtn.focus();
    expect(profNames()).toEqual(['Ada Lovelace']);

    // Leaving bottom flushes the deferred update.
    untrackBtn.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
    expect(profNames()).toEqual(['Ada Lovelace', 'Grace Hopper']);
  });

  it('disables Email me a code while signIn is in flight', async () => {
    await startPopup(makeState({ email: null, pendingEmail: null }));
    const emailInput = container.querySelector<HTMLInputElement>('input[type="email"]')!;
    const sendBtn = container.querySelector<HTMLButtonElement>('form button[type="submit"]')!;
    emailInput.value = 'student@example.edu';

    let resolveSignIn!: (v: { ok: true; state: AppState }) => void;
    sendMock.mockImplementationOnce(() => new Promise((r) => (resolveSignIn = r)));

    container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(sendBtn.disabled).toBe(true);
    container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock).toHaveBeenCalledWith({ type: 'signIn', email: 'student@example.edu' });

    resolveSignIn({ ok: true, state: makeState({ email: null, pendingEmail: 'student@example.edu' }) });
    await vi.waitFor(() => expect(container.querySelector('input[aria-label="Verification code"]')).not.toBeNull());
  });

  it('guards Sign in / Send a new code while in flight, rejects whitespace-only codes, and shows resend confirmation', async () => {
    await startPopup(makeState({ email: null, pendingEmail: 'student@example.edu' }));
    const codeInput = () => container.querySelector<HTMLInputElement>('input[aria-label="Verification code"]')!;
    const signInBtn = () => container.querySelector<HTMLButtonElement>('form button[type="submit"]')!;
    const resendBtn = () =>
      [...container.querySelectorAll<HTMLButtonElement>('button.link')].find((b) => b.textContent === 'Send a new code')!;

    // Whitespace-only code is rejected without calling send.
    codeInput().value = '   ';
    container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(sendMock).not.toHaveBeenCalled();

    // Failing verifyCode sets an error and disables both buttons while in flight.
    let resolveVerify!: (v: { ok: false; error: string }) => void;
    sendMock.mockImplementationOnce(() => new Promise((r) => (resolveVerify = r)));
    codeInput().value = ' 000000 ';
    container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(signInBtn().disabled).toBe(true);
    expect(resendBtn().disabled).toBe(true);
    expect(sendMock).toHaveBeenCalledWith({ type: 'verifyCode', code: '000000' });

    resolveVerify({ ok: false, error: 'Wrong code' });
    await vi.waitFor(() => expect(container.querySelector('.err')?.textContent).toBe('Wrong code'));
    expect(signInBtn().disabled).toBe(false);
    expect(resendBtn().disabled).toBe(false);

    // Send a new code disables both buttons while in flight, clears prior error, and shows confirmation.
    let resolveResend!: (v: { ok: true; state: AppState }) => void;
    sendMock.mockImplementationOnce(() => new Promise((r) => (resolveResend = r)));
    resendBtn().click();
    expect(signInBtn().disabled).toBe(true);
    expect(resendBtn().disabled).toBe(true);
    resendBtn().click();
    expect(sendMock).toHaveBeenCalledTimes(2);

    resolveResend({ ok: true, state: makeState({ email: null, pendingEmail: 'student@example.edu' }) });
    await vi.waitFor(() => expect(container.querySelector('.resend-status')?.textContent).toBe('New code sent to student@example.edu.'));
    expect(container.querySelector('.err:not([hidden])')).toBeNull();
    expect(signInBtn().disabled).toBe(false);
    expect(resendBtn().disabled).toBe(false);
  });

  it('disables Sign out and Delete my account while their actions are in flight', async () => {
    await startPopup(makeState());
    const signOutBtn = () =>
      [...container.querySelectorAll<HTMLButtonElement>('footer button')].find((b) => b.textContent === 'Sign out')!;
    const deleteBtn = () =>
      [...container.querySelectorAll<HTMLButtonElement>('footer button')].find((b) => b.textContent === 'Delete my account')!;

    let resolveSignOut!: (v: { ok: true; state: AppState }) => void;
    sendMock.mockImplementationOnce(() => new Promise((r) => (resolveSignOut = r)));

    signOutBtn().click();
    await vi.waitFor(() => expect(signOutBtn().disabled).toBe(true));
    expect(deleteBtn().disabled).toBe(true);
    signOutBtn().click();
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock).toHaveBeenCalledWith({ type: 'signOut' });

    resolveSignOut({ ok: true, state: makeState({ email: null }) });
    await vi.waitFor(() => expect(container.querySelector('footer')).toBeNull());

    // Re-mount signed-in to test Delete my account guard.
    disposePopup?.();
    document.body.innerHTML = '<div id="root"></div>';
    container = document.getElementById('root')!;
    await startPopup(makeState());

    const confirmSpy = vi.fn(() => true);
    vi.stubGlobal('confirm', confirmSpy);
    let resolveDelete!: (v: { ok: false; error: string }) => void;
    sendMock.mockImplementationOnce(() => new Promise((r) => (resolveDelete = r)));

    deleteBtn().click();
    expect(deleteBtn().disabled).toBe(true);
    expect(signOutBtn().disabled).toBe(true);
    deleteBtn().click();
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock).toHaveBeenCalledWith({ type: 'deleteAccount' });

    resolveDelete({ ok: false, error: 'Failed to delete' });
    await vi.waitFor(() => expect(container.querySelector('.err')?.textContent).toBe('Failed to delete'));
    expect(deleteBtn().disabled).toBe(false);
    expect(signOutBtn().disabled).toBe(false);
  });

  it('clears stale error when an act(msg, false) paste action succeeds with an offline notice', async () => {
    await startPopup(makeState({ school: null }));
    // Trigger a top-level error first (e.g., setTermEnd fails).
    const end = container.querySelector<HTMLInputElement>('input[type="date"]')!;
    sendMock.mockResolvedValueOnce({ ok: false, error: 'Old error' });
    end.value = '2026-12-20';
    end.dispatchEvent(new Event('blur'));
    await vi.waitFor(() => expect(container.querySelector('.err:not([hidden])')?.textContent).toBe('Old error'));

    // Now run a paste-panel action (which calls act(msg, false)) that succeeds with an offline notice.
    const school = { id: 'U2Nob29sLTE=', legacyId: 1, name: 'Test State', city: 'Raleigh', state: 'NC' };
    container.querySelector<HTMLButtonElement>('button[aria-controls="paste-panel"]')!.click();
    const schoolSearch = container.querySelector<HTMLInputElement>('#paste-school')!;
    sendMock.mockResolvedValueOnce({ ok: true, state: makeState(), data: [school] });
    vi.useFakeTimers();
    schoolSearch.value = 'Test';
    schoolSearch.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);
    vi.useRealTimers();

    await vi.waitFor(() => expect(container.querySelector('.paste-results button')).not.toBeNull());
    sendMock.mockResolvedValueOnce({
      ok: true,
      state: makeState({ school }),
      notice: { kind: 'offline', message: 'Saved locally' },
    });
    container.querySelector<HTMLButtonElement>('.paste-results button')!.click();

    await vi.waitFor(() => expect(container.querySelector('.notice')?.textContent).toBe('Saved locally'));
    expect(container.querySelector('.err:not([hidden])')).toBeNull();
  });

  it('updates notice after start() sync and never overwrites a newer user action’s notice', async () => {
    const staleNotice = { kind: 'rejected', message: 'Stale notice' } as const;
    // Case 1: start() sync clears a stale notice when sync returns no notice.
    sendMock
      .mockResolvedValueOnce({ ok: true, state: makeState({ syncNotice: staleNotice }) }) // getState
      .mockResolvedValueOnce({ ok: true, state: makeState({ syncNotice: undefined }) }); // sync
    const popup1 = mountPopup(container);
    disposePopup = popup1.dispose;
    await popup1.start();
    expect(container.querySelector('.banner')).toBeNull();
    popup1.dispose();

    // Case 2: user action runs while start()'s sync is still in flight; sync must not overwrite the newer notice.
    document.body.innerHTML = '<div id="root"></div>';
    container = document.getElementById('root')!;
    sendMock.mockReset();

    let resolveInitialSync!: (v: { ok: true; state: AppState }) => void;
    sendMock
      .mockResolvedValueOnce({ ok: true, state: makeState() }) // getState
      .mockImplementationOnce(() => new Promise((r) => (resolveInitialSync = r))); // sync

    const popup2 = mountPopup(container);
    disposePopup = popup2.dispose;
    const starting = popup2.start();
    await vi.waitFor(() => expect(sendMock).toHaveBeenCalledTimes(2));

    // User edits term date offline while initial sync is still pending.
    const end = container.querySelector<HTMLInputElement>('input[type="date"]')!;
    sendMock.mockResolvedValueOnce({
      ok: true,
      state: makeState({ terms: [{ ...FALL, endDate: '2026-12-20' }] }),
      notice: { kind: 'offline', message: 'Saved locally' },
    });
    end.value = '2026-12-20';
    end.dispatchEvent(new Event('blur'));
    await vi.waitFor(() => expect(container.querySelector('.notice')?.textContent).toBe('Saved locally'));

    // Now the older initial sync finishes with no notice — it must NOT clobber the user's offline notice.
    resolveInitialSync({ ok: true, state: makeState() });
    await starting;
    expect(container.querySelector('.notice')?.textContent).toBe('Saved locally');
    expect(end.value).toBe('2026-12-20');
  });

  it('uses WCAG-compliant theme-aware --err variable in style.css', () => {
    const css = readFileSync(resolve(import.meta.dirname, 'style.css'), 'utf8');
    expect(css).toMatch(/--err:\s*#c92a2a/);
    expect(css).toMatch(/@media\s*\(prefers-color-scheme:\s*dark\)[\s\S]*--err:\s*#ff6b6b/);
    expect(css).toMatch(/\.err\s*\{[^}]*color:\s*var\(--err\)/);
  });

  it('moves keyboard focus to the Undo button when untracking from a row or body, without stealing focus from unrelated inputs', async () => {
    vi.useFakeTimers();
    await startPopup(makeState());

    const adaBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Stop tracking Ada Lovelace"]')!;
    adaBtn.focus();
    expect(document.activeElement).toBe(adaBtn);

    adaBtn.click();
    const undoBtn = container.querySelector<HTMLButtonElement>('.undo-banner button')!;
    expect(undoBtn).not.toBeNull();
    expect(document.activeElement).toBe(undoBtn);

    // Undo and verify focusing an unrelated date input does NOT lose focus if untrack is triggered programmatically.
    undoBtn.click();
    const dateInput = container.querySelector<HTMLInputElement>('input[type="date"]')!;
    dateInput.focus();
    expect(document.activeElement).toBe(dateInput);

    container.querySelector<HTMLButtonElement>('button[aria-label="Stop tracking Grace Hopper"]')!.click();
    expect(document.activeElement).toBe(dateInput);
  });
});
