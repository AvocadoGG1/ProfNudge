// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { send, type Reply } from './messaging';
import { createPastePanel } from './paste-ui';
import type { AppState, Msg, RosterProf, School } from './types';

vi.mock('./messaging', () => ({ send: vi.fn() }));
const sendMock = vi.mocked(send);

const school: School = { id: 'U2Nob29sLTE1Nw==', legacyId: 157, name: 'Test State', city: 'Testville', state: 'CA' };
const roster: RosterProf[] = [
  { rmpId: 7, firstName: 'Ada', lastName: 'Lovelace', department: 'Computer Science', numRatings: 12 },
];

function makeState(professors: AppState['professors'] = []): AppState {
  return { email: 'student@example.edu', pendingEmail: null, professors, terms: [], school, courses: {} };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 9, 1) });
  (globalThis as unknown as { browser: unknown }).browser = {
    runtime: {
      onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
    },
  };
});

afterEach(() => {
  sendMock.mockReset();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('paste panel', () => {
  it('closes and resets cleanly after local save even when syncing fails offline', async () => {
    const act = vi.fn(async (_msg: Msg): Promise<Reply> => ({
      ok: true,
      state: makeState([
        { rmpId: 7, name: 'Ada Lovelace', school: school.name, termKey: 'fall-2026', status: 'waiting', nudgesSent: 0, synced: false },
      ]),
      notice: { kind: 'offline', message: 'Saved locally — will sync when you’re back online.' },
    }));

    const paste = createPastePanel(act);
    document.body.replaceChildren(paste.element);
    paste.update(makeState());

    const toggle = paste.element.querySelector<HTMLButtonElement>('button[aria-controls="paste-panel"]')!;
    toggle.click();
    const panel = paste.element.querySelector<HTMLElement>('#paste-panel')!;
    expect(panel.hidden).toBe(false);

    const textarea = paste.element.querySelector<HTMLTextAreaElement>('#paste-schedule')!;
    textarea.value = 'CS 101 - Ada Lovelace';
    textarea.dispatchEvent(new Event('input'));

    sendMock.mockResolvedValueOnce({ ok: true, state: makeState(), data: roster });
    const findBtn = [...paste.element.querySelectorAll('button')].find((b) => b.textContent === 'Find professors')!;
    findBtn.click();

    await vi.waitFor(() =>
      expect([...paste.element.querySelectorAll('button')].find((b) => b.textContent === 'Track 1 professor')).toBeDefined(),
    );
    const trackBtn = [...paste.element.querySelectorAll('button')].find((b) => b.textContent === 'Track 1 professor')!;
    trackBtn.click();

    await vi.waitFor(() => expect(panel.hidden).toBe(true));
    expect(act).toHaveBeenCalledWith(expect.objectContaining({ type: 'trackMany' }));
    expect(textarea.value).toBe('');
    expect(paste.element.querySelector<HTMLElement>('.paste-error')!.hidden).toBe(true);
  });

  it('stays open and shows an error when local save fails', async () => {
    const act = vi.fn(async (_msg: Msg): Promise<Reply> => ({
      ok: false,
      error: 'Storage quota exceeded',
    }));

    const paste = createPastePanel(act);
    document.body.replaceChildren(paste.element);
    paste.update(makeState());

    paste.element.querySelector<HTMLButtonElement>('button[aria-controls="paste-panel"]')!.click();
    const textarea = paste.element.querySelector<HTMLTextAreaElement>('#paste-schedule')!;
    textarea.value = 'CS 101 - Ada Lovelace';
    textarea.dispatchEvent(new Event('input'));

    sendMock.mockResolvedValueOnce({ ok: true, state: makeState(), data: roster });
    [...paste.element.querySelectorAll('button')].find((b) => b.textContent === 'Find professors')!.click();

    await vi.waitFor(() =>
      expect([...paste.element.querySelectorAll('button')].find((b) => b.textContent === 'Track 1 professor')).toBeDefined(),
    );
    [...paste.element.querySelectorAll('button')].find((b) => b.textContent === 'Track 1 professor')!.click();

    await vi.waitFor(() =>
      expect(paste.element.querySelector<HTMLElement>('.paste-error')!.textContent).toBe('Storage quota exceeded'),
    );
    expect(paste.element.querySelector<HTMLElement>('#paste-panel')!.hidden).toBe(false);
  });
});
