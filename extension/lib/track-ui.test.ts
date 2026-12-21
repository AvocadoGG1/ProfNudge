// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { send } from './messaging';
import { mountTrackButton, unmountTrackButton, updateTrackButton } from './track-ui';
import { STATE_KEY, type AppState, type Status } from './types';

vi.mock('./messaging', () => ({ send: vi.fn() }));
const sendMock = vi.mocked(send);

function stateWith(tracked: Record<string, Status>): AppState {
  return {
    email: 'student@example.edu', pendingEmail: null, terms: [], school: null, courses: {},
    professors: Object.entries(tracked).map(([termKey, status]) => (
      { rmpId: 7, name: 'Ada Lovelace', school: 'Test State', termKey, status, nudgesSent: 0, synced: true })),
  };
}

const root = () => document.getElementById('profnudge-track')!.shadowRoot!;
const statuses = () => [...root().querySelectorAll('.wrap span')].map((el) => el.textContent);
const wrapButton = () => root().querySelector<HTMLButtonElement>('.wrap button');
const termOptions = () => [...root().querySelectorAll('option')].map((el) => el.value);

async function mount(tracked: Record<string, Status>) {
  sendMock.mockResolvedValueOnce({ ok: true, state: stateWith(tracked) });
  await mountTrackButton(7);
}

beforeEach(() => {
  // Choices are Fall 2026, Spring 2027 and Summer 2027.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 9, 1) });
  document.body.innerHTML = `
    <div class="NameTitle__Wrapper-x"><div class="NameTitle__Name-x">Ada Lovelace</div></div>
    <a href="/school/157">Test State</a>`;
});

afterEach(() => {
  unmountTrackButton();
  sendMock.mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('track button', () => {
  it('can track a professor again after a past term', async () => {
    await mount({ 'spring-2026': 'done' });
    expect(statuses()).toEqual([]);
    expect(wrapButton()!.textContent).toContain('remind me to review');

    wrapButton()!.click();
    expect(termOptions()).toEqual(['fall-2026', 'spring-2027', 'summer-2027']);
  });

  it('offers only untracked terms and tracks the chosen one', async () => {
    await mount({ 'fall-2026': 'waiting' });
    expect(statuses()).toEqual(['✓ Tracked for Fall 2026']);
    expect(wrapButton()!.textContent).toBe('Track another term');

    wrapButton()!.click();
    expect(termOptions()).toEqual(['spring-2027', 'summer-2027']);

    sendMock.mockResolvedValueOnce({ ok: true, state: stateWith({ 'fall-2026': 'waiting', 'spring-2027': 'waiting' }) });
    root().querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(statuses()).toEqual(['✓ Tracked for Fall 2026', '✓ Tracked for Spring 2027']));
    expect(sendMock).toHaveBeenLastCalledWith(expect.objectContaining({
      type: 'track', term: { key: 'spring-2027', label: 'Spring 2027', endDate: '2027-05-15' },
    }));
    expect(root().querySelector('.backdrop')).toBeNull();
  });

  it('shows each status truthfully and no button once every term is tracked', async () => {
    await mount({ 'fall-2026': 'done', 'spring-2027': 'skipped', 'summer-2027': 'waiting' });
    expect(statuses()).toEqual(['✓ Reviewed for Fall 2026', 'Skipped for Spring 2027', '✓ Tracked for Summer 2027']);
    expect(wrapButton()).toBeNull();
  });

  it.each([
    ['rejects', () => sendMock.mockRejectedValueOnce(new Error('no receiver'))],
    ['returns an error', () => sendMock.mockResolvedValueOnce({ ok: false, error: 'nope' })],
  ])('offers a retry when getState %s, without asking again on later mounts', async (_, fail) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    fail();
    await mountTrackButton(7);
    expect(wrapButton()!.textContent).toContain('Try again');

    await mountTrackButton(7); // the content script calls this on every DOM change
    expect(sendMock).toHaveBeenCalledOnce();

    sendMock.mockResolvedValueOnce({ ok: true, state: stateWith({}) });
    wrapButton()!.click();
    await vi.waitFor(() => expect(wrapButton()!.textContent).toContain('remind me to review'));
  });

  it('closes the dialog, updates to Tracked, and shows a soft notice when saved offline', async () => {
    await mount({});
    wrapButton()!.click();
    expect(root().querySelector('.backdrop')).not.toBeNull();

    sendMock.mockResolvedValueOnce({
      ok: true,
      state: stateWith({ 'fall-2026': 'waiting' }),
      notice: { kind: 'offline', message: 'Saved locally — will sync when you’re back online.' },
    });
    root().querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));

    await vi.waitFor(() => expect(statuses()).toEqual(['✓ Tracked for Fall 2026']));
    expect(root().querySelector('.backdrop')).toBeNull();
    const notice = root().querySelector('.notice .muted');
    expect(notice?.textContent).toBe('Saved locally — will sync when you’re back online.');
    expect(root().querySelector('.notice .err')).toBeNull();
  });

  it('keeps the dialog open with a friendly error when the server permanently rejects the track', async () => {
    await mount({});
    wrapButton()!.click();

    sendMock.mockResolvedValueOnce({
      ok: true,
      state: stateWith({}),
      notice: { kind: 'rejected', message: 'Term end date must be between 2000 and 2100.' },
    });
    root().querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));

    await vi.waitFor(() =>
      expect(root().querySelector('.backdrop .err')?.textContent).toBe('Term end date must be between 2000 and 2100.'),
    );
    expect(root().querySelector('.backdrop')).not.toBeNull();
    expect(statuses()).toEqual([]);
  });

  it('exposes dialog semantics, closes on Escape, cleans up listeners, and restores focus', async () => {
    const addSpy = vi.spyOn(document, 'addEventListener');
    const removeSpy = vi.spyOn(document, 'removeEventListener');
    await mount({});
    const trigger = wrapButton()!;
    trigger.focus();
    trigger.click();

    const dialog = root().querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.getAttribute('aria-modal')).toBe('true');
    const titleId = dialog!.getAttribute('aria-labelledby');
    expect(titleId).toBeTruthy();
    expect(root().getElementById(titleId!)?.textContent).toContain('Ada Lovelace');
    expect(dialog!.contains(root().activeElement)).toBe(true);

    const keydownCall = addSpy.mock.calls.find(([type]) => type === 'keydown');
    expect(keydownCall).toBeDefined();

    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(esc);
    expect(root().querySelector('.backdrop')).toBeNull();
    expect(root().activeElement).toBe(trigger);
    expect(removeSpy).toHaveBeenCalledWith('keydown', keydownCall![1]);
  });

  it('traps Tab and Shift+Tab focus within the open dialog', async () => {
    await mount({});
    wrapButton()!.click();

    const dialog = root().querySelector<HTMLElement>('[role="dialog"]')!;
    const select = dialog.querySelector<HTMLSelectElement>('select')!;
    const dateInput = dialog.querySelector<HTMLInputElement>('input[type="date"]')!;
    const submitBtn = dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!;

    expect(root().activeElement).toBe(select);

    const shiftTab = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
    select.dispatchEvent(shiftTab);
    expect(shiftTab.defaultPrevented).toBe(true);
    expect(root().activeElement).toBe(submitBtn);

    const tabAtEnd = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    submitBtn.dispatchEvent(tabAtEnd);
    expect(tabAtEnd.defaultPrevented).toBe(true);
    expect(root().activeElement).toBe(select);

    dateInput.focus();
    const tabInMiddle = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    dateInput.dispatchEvent(tabInMiddle);
    expect(tabInMiddle.defaultPrevented).toBe(false);
  });

  it('keeps dialog label valid on the code step and restores focus on close', async () => {
    sendMock.mockResolvedValueOnce({
      ok: true,
      state: { email: null, pendingEmail: null, terms: [], school: null, courses: {}, professors: [] },
    });
    await mountTrackButton(7);
    const trigger = wrapButton()!;
    trigger.focus();
    trigger.click();

    const dialog = root().querySelector<HTMLElement>('[role="dialog"]')!;
    const emailInput = dialog.querySelector<HTMLInputElement>('input[type="email"]')!;
    expect(root().activeElement).toBe(emailInput);
    emailInput.value = 'student@example.edu';

    sendMock.mockResolvedValueOnce({
      ok: true,
      state: {
        email: null,
        pendingEmail: 'student@example.edu',
        terms: [],
        school: null,
        courses: {},
        professors: [{ rmpId: 7, name: 'Ada Lovelace', school: 'Test State', termKey: 'fall-2026', status: 'waiting', nudgesSent: 0, synced: false }],
      },
    });
    dialog.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));

    await vi.waitFor(() => expect(root().getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent).toBe('Check your email'));
    const codeInput = dialog.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!;
    expect(root().activeElement).toBe(codeInput);

    codeInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(root().querySelector('.backdrop')).toBeNull();
    expect(root().activeElement).toBe(wrapButton());
  });

  it('sets min/max bounds and rejects out-of-range term end dates before submitting', async () => {
    await mount({});
    wrapButton()!.click();

    const endInput = root().querySelector<HTMLInputElement>('input[type="date"]')!;
    expect(endInput.min).toBe('2000-01-01');
    expect(endInput.max).toBe('2100-12-31');

    for (const bad of ['0002-12-15', '1999-12-31', '2101-01-01']) {
      endInput.value = bad;
      root().querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      expect(sendMock).toHaveBeenCalledTimes(1); // only initial getState
      expect(root().querySelector('.err')!.textContent).toContain('2000');
    }

    endInput.value = '2026-12-20';
    endInput.dispatchEvent(new Event('input'));
    expect(root().querySelector('.err')).toBeNull();

    sendMock.mockResolvedValueOnce({ ok: true, state: stateWith({ 'fall-2026': 'waiting' }) });
    root().querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(statuses()).toEqual(['✓ Tracked for Fall 2026']));
    expect(sendMock).toHaveBeenLastCalledWith(expect.objectContaining({
      type: 'track',
      term: { key: 'fall-2026', label: 'Fall 2026', endDate: '2026-12-20' },
    }));
  });

  it('refreshes pills via updateTrackButton without disturbing an open dialog, and uses latest state on open', async () => {
    await mount({ 'fall-2026': 'waiting' });
    expect(statuses()).toEqual(['✓ Tracked for Fall 2026']);

    // Open dialog, then apply a background state update (Tracked -> Reviewed).
    wrapButton()!.click();
    const backdrop = root().querySelector('.backdrop');
    expect(backdrop).not.toBeNull();

    const updatedState: AppState = {
      ...stateWith({ 'fall-2026': 'done' }),
      terms: [{ key: 'spring-2027', label: 'Spring 2027', endDate: '2027-05-22' }],
    };
    // Mismatched rmpId is ignored.
    updateTrackButton(999, stateWith({}));
    expect(statuses()).toEqual(['✓ Tracked for Fall 2026']);

    updateTrackButton(7, updatedState);
    expect(statuses()).toEqual(['✓ Reviewed for Fall 2026']);
    // Open dialog was neither closed nor replaced.
    expect(root().querySelector('.backdrop')).toBe(backdrop);

    // Close and reopen dialog: it reads the latest state (including updated term endDate).
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(root().querySelector('.backdrop')).toBeNull();

    // Untracking via background update restores the primary Track button.
    updateTrackButton(7, { ...stateWith({}), terms: [{ key: 'fall-2026', label: 'Fall 2026', endDate: '2026-12-20' }] });
    expect(statuses()).toEqual([]);
    expect(wrapButton()!.textContent).toContain('remind me to review');

    wrapButton()!.click();
    expect(root().querySelector<HTMLInputElement>('#pn-track-end')!.value).toBe('2026-12-20');
  });

  it('updates pills on browser.storage.onChanged for STATE_KEY and cleans up listeners when replaced', async () => {
    type StorageListener = (changes: Record<string, { newValue?: unknown }>, areaName?: string) => void;
    const listeners = new Set<StorageListener>();
    const addListener = vi.fn((fn: StorageListener) => listeners.add(fn));
    const removeListener = vi.fn((fn: StorageListener) => listeners.delete(fn));
    vi.stubGlobal('browser', { storage: { onChanged: { addListener, removeListener } } });

    await mount({ 'fall-2026': 'waiting' });
    expect(addListener).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(1);
    expect(statuses()).toEqual(['✓ Tracked for Fall 2026']);

    const fire = (changes: Record<string, { newValue?: unknown }>, areaName = 'local') => {
      for (const fn of [...listeners]) fn(changes, areaName);
    };

    // Unrelated storage area or key is ignored.
    fire({ [STATE_KEY]: { newValue: stateWith({}) } }, 'sync');
    fire({ otherKey: { newValue: stateWith({}) } }, 'local');
    expect(statuses()).toEqual(['✓ Tracked for Fall 2026']);

    // Open dialog stays open while storage change updates pills (even when Local omits `email`).
    wrapButton()!.click();
    const backdrop = root().querySelector('.backdrop');
    const { email: _omitted, ...localState } = stateWith({ 'fall-2026': 'done' });
    fire({ [STATE_KEY]: { newValue: localState } }, 'local');
    expect(statuses()).toEqual(['✓ Reviewed for Fall 2026']);
    expect(root().querySelector('.backdrop')).toBe(backdrop);

    // Replacing the host for another professor cleans up the previous listener.
    sendMock.mockResolvedValueOnce({
      ok: true,
      state: {
        email: 'student@example.edu',
        pendingEmail: null,
        terms: [],
        school: null,
        courses: {},
        professors: [],
      },
    });
    await mountTrackButton(8);
    expect(removeListener).toHaveBeenCalledTimes(1);
    expect(addListener).toHaveBeenCalledTimes(2);
    expect(listeners.size).toBe(1);

    // Unmounting removes the remaining listener.
    unmountTrackButton();
    expect(removeListener).toHaveBeenCalledTimes(2);
    expect(listeners.size).toBe(0);
  });

  it('hardens code step resend and verifyCode against rejections and sets ARIA live regions on messages', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    sendMock.mockResolvedValueOnce({
      ok: true,
      state: { email: null, pendingEmail: null, terms: [], school: null, courses: {}, professors: [] },
    });
    await mountTrackButton(7);
    wrapButton()!.click();

    // Step 1 validation error exposes live region + role="alert".
    const step1Form = root().querySelector('form')!;
    const step1Msg = step1Form.querySelector('[aria-live="polite"]');
    expect(step1Msg).not.toBeNull();
    step1Form.dispatchEvent(new Event('submit', { cancelable: true }));
    const emailErr = step1Form.querySelector('.err');
    expect(emailErr?.getAttribute('role')).toBe('alert');
    expect(emailErr?.textContent).toContain('Enter an email');

    // Submit email to reach code step.
    step1Form.querySelector<HTMLInputElement>('input[type="email"]')!.value = 'student@example.edu';
    sendMock.mockResolvedValueOnce({
      ok: true,
      state: {
        email: null,
        pendingEmail: 'student@example.edu',
        terms: [],
        school: null,
        courses: {},
        professors: [{ rmpId: 7, name: 'Ada Lovelace', school: 'Test State', termKey: 'fall-2026', status: 'waiting', nudgesSent: 0, synced: false }],
      },
    });
    step1Form.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(root().querySelector('input[autocomplete="one-time-code"]')).not.toBeNull());

    const step2Form = root().querySelector('form')!;
    expect(step2Form.querySelector('[aria-live="polite"]')).not.toBeNull();
    const codeInput = step2Form.querySelector<HTMLInputElement>('#pn-track-code')!;
    const resendBtn = [...step2Form.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Send a new code')!;
    const verifyBtn = step2Form.querySelector<HTMLButtonElement>('button[type="submit"]')!;

    // Resend disables while pending and recovers when rejected.
    let rejectResend!: (err: Error) => void;
    sendMock.mockImplementationOnce(() => new Promise((_, reject) => { rejectResend = reject; }));
    resendBtn.click();
    expect(resendBtn.disabled).toBe(true);
    rejectResend(new Error('network down'));
    await vi.waitFor(() =>
      expect(step2Form.querySelector('.err')?.textContent).toBe('Couldn’t send a new code right now. Try again.'),
    );
    expect(step2Form.querySelector('.err')?.getAttribute('role')).toBe('alert');
    expect(resendBtn.disabled).toBe(false);

    // Resend succeeds and announces status with role="status".
    sendMock.mockResolvedValueOnce({ ok: true, state: stateWith({ 'fall-2026': 'waiting' }) });
    resendBtn.click();
    await vi.waitFor(() =>
      expect(step2Form.querySelector('.ok')?.textContent).toBe('New code sent to student@example.edu.'),
    );
    expect(step2Form.querySelector('.ok')?.getAttribute('role')).toBe('status');
    expect(resendBtn.disabled).toBe(false);

    // verifyCode recovers cleanly when rejected and re-enables Sign in button.
    codeInput.value = '123456';
    let rejectVerify!: (err: Error) => void;
    sendMock.mockImplementationOnce(() => new Promise((_, reject) => { rejectVerify = reject; }));
    step2Form.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(verifyBtn.disabled).toBe(true);
    rejectVerify(new Error('worker restarted'));
    await vi.waitFor(() =>
      expect(step2Form.querySelector('.err')?.textContent).toBe('Couldn’t verify right now. Try again.'),
    );
    expect(step2Form.querySelector('.err')?.getAttribute('role')).toBe('alert');
    expect(verifyBtn.disabled).toBe(false);

    // Retrying verifyCode succeeds and closes the dialog.
    sendMock.mockResolvedValueOnce({ ok: true, state: stateWith({ 'fall-2026': 'waiting' }) });
    step2Form.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(root().querySelector('.backdrop')).toBeNull());
  });
});
