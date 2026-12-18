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

  it('flushes a pending untrack once on pagehide / visibilitychange', async () => {
    vi.useFakeTimers();
    await startPopup(makeState());
    sendMock.mockResolvedValueOnce({ ok: true, state: makeState({ professors: [GRACE] }) });

    untrackBtn('Ada Lovelace')!.click();
    expect(sendMock).not.toHaveBeenCalled();

    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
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

  it('puts back the server date when a focused edit is rejected, and dismisses the notice', async () => {
    await startPopup(makeState());
    const end = container.querySelector<HTMLInputElement>('input[type="date"]')!;
    end.focus();
    end.value = '2026-12-20';
    sendMock.mockResolvedValueOnce({ ok: true, state: makeState({ syncNotice: REJECTED }), notice: REJECTED });
    end.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    await vi.waitFor(() => expect(container.querySelector('.banner')?.textContent).toContain(REJECTED.message));

    // Leaving the field must not silently keep the rejected date on screen.
    sendMock.mockResolvedValue({ ok: true, state: makeState() });
    end.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(end.value).toBe(FALL.endDate);

    container.querySelector<HTMLButtonElement>('.banner button')!.click();
    await vi.waitFor(() => expect(container.querySelector('.banner')).toBeNull());
    expect(sendMock).toHaveBeenLastCalledWith({ type: 'clearNotice' });
  });
});
