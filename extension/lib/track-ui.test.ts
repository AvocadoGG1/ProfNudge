// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { send } from './messaging';
import { mountTrackButton } from './track-ui';
import type { AppState, Status } from './types';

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
  sendMock.mockReset();
  vi.useRealTimers();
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
});
