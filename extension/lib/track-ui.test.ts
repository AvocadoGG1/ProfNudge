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
});
