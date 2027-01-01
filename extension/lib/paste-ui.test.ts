// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nameQueries } from './match';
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

const alex: RosterProf = { rmpId: 10, firstName: 'Alex', lastName: 'Smith', department: 'Mathematics', numRatings: 14 };
const jordan: RosterProf = { rmpId: 11, firstName: 'Jordan', lastName: 'Smith', department: 'Physics', numRatings: 8 };

function openAndFind(
  act: (msg: Msg) => Promise<Reply>,
  schedule: string,
  loadedRoster: RosterProf[],
  state = makeState(),
) {
  const paste = createPastePanel(act);
  document.body.replaceChildren(paste.element);
  paste.update(state);

  paste.element.querySelector<HTMLButtonElement>('button[aria-controls="paste-panel"]')!.click();
  const panel = paste.element.querySelector<HTMLElement>('#paste-panel')!;
  const textarea = paste.element.querySelector<HTMLTextAreaElement>('#paste-schedule')!;
  textarea.value = schedule;
  textarea.dispatchEvent(new Event('input'));

  sendMock.mockResolvedValueOnce({ ok: true, state, data: loadedRoster });
  const button = (text: string) => [...paste.element.querySelectorAll('button')].find((b) => b.textContent === text);
  button('Find professors')!.click();
  return { paste, panel, textarea, button };
}

describe('paste panel', () => {
  it('says that names in the pasted text, and words next to them, are sent to Rate My Professors', async () => {
    const act = vi.fn(async (): Promise<Reply> => ({ ok: true, state: makeState() }));
    sendMock.mockResolvedValue({ ok: true, state: makeState(), data: [] });
    const { panel, textarea } = openAndFind(act, 'Jamie Rivera\nCOMP 110 Grace Hopper', roster);
    await vi.waitFor(() => expect(sendMock).toHaveBeenCalledTimes(3));
    // Anything that looks like a name is searched, which can include the student's own.
    expect(sendMock.mock.calls.slice(1).map(([msg]) => msg)).toEqual([
      { type: 'searchProfessors', text: 'Jamie Rivera' },
      { type: 'searchProfessors', text: 'Grace Hopper' },
    ]);
    const hint = panel.querySelector(`#${textarea.getAttribute('aria-describedby')}`);
    expect(hint?.textContent).toMatch(/names.*words next to them.*Rate My Professors/i);
    // Everything after an instructor label is searched, not only the name. If this gets trimmed, update PRIVACY.md.
    expect(nameQueries('Instructor: Grace Hopper (hopper@x.edu) Room 101')).toEqual(['Grace Hopper (hopper@x.edu) Room 101']);
  });

  it('closes and resets cleanly after local save even when syncing fails offline', async () => {
    const act = vi.fn(async (_msg: Msg): Promise<Reply> => ({
      ok: true,
      state: makeState([
        { rmpId: 7, name: 'Ada Lovelace', school: school.name, termKey: 'fall-2026', status: 'waiting', nudgesSent: 0, synced: false },
      ]),
      notice: { kind: 'offline', message: 'Saved locally — will sync when you’re back online.' },
    }));

    const { paste, panel, textarea, button } = openAndFind(act, 'CS 101 - Ada Lovelace', roster);
    expect(panel.hidden).toBe(false);

    await vi.waitFor(() => expect(button('Track 1 professor')).toBeDefined());
    button('Track 1 professor')!.click();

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

    const { paste, panel, button } = openAndFind(act, 'CS 101 - Ada Lovelace', roster);

    await vi.waitFor(() => expect(button('Track 1 professor')).toBeDefined());
    button('Track 1 professor')!.click();

    await vi.waitFor(() =>
      expect(paste.element.querySelector<HTMLElement>('.paste-error')!.textContent).toBe('Storage quota exceeded'),
    );
    expect(panel.hidden).toBe(false);
  });

  it('allows selecting a candidate and then skipping an ambiguous match via "None of these"', async () => {
    const act = vi.fn(async (): Promise<Reply> => ({ ok: true, state: makeState() }));
    const { paste } = openAndFind(act, 'MATH 101 - Smith', [alex, jordan]);

    await vi.waitFor(() =>
      expect(paste.element.querySelectorAll('fieldset input[type="radio"]')).toHaveLength(3),
    );

    const labels = [...paste.element.querySelectorAll<HTMLLabelElement>('fieldset label.paste-candidate')];
    const alexRadio = labels[0]!.querySelector<HTMLInputElement>('input[type="radio"]')!;
    const noneRadio = labels[2]!.querySelector<HTMLInputElement>('input[type="radio"]')!;
    const trackBtn = [...paste.element.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Track '))!;

    expect(labels[2]!.textContent).toContain('None of these');
    expect(noneRadio.checked).toBe(true);
    expect(alexRadio.checked).toBe(false);
    expect(trackBtn.textContent).toBe('Track 0 professors');
    expect(trackBtn.disabled).toBe(true);

    alexRadio.click();
    expect(alexRadio.checked).toBe(true);
    expect(noneRadio.checked).toBe(false);
    expect(trackBtn.textContent).toBe('Track 1 professor');
    expect(trackBtn.disabled).toBe(false);

    noneRadio.click();
    expect(noneRadio.checked).toBe(true);
    expect(alexRadio.checked).toBe(false);
    expect(trackBtn.textContent).toBe('Track 0 professors');
    expect(trackBtn.disabled).toBe(true);
  });

  it('disables "None of these" while busy and preserves alreadyTracked behavior for ambiguous rows', async () => {
    let resolveTrack!: (reply: Reply) => void;
    const act = vi.fn(() => new Promise<Reply>((resolve) => { resolveTrack = resolve; }));

    const state = makeState([
      { rmpId: 10, name: 'Alex Smith', school: school.name, termKey: 'fall-2026', status: 'waiting', nudgesSent: 0, synced: true },
    ]);
    const { paste, panel, button } = openAndFind(act, 'MATH 101 - Smith', [alex, jordan], state);

    await vi.waitFor(() =>
      expect(paste.element.querySelectorAll('fieldset input[type="radio"]')).toHaveLength(3),
    );

    const radios = [...paste.element.querySelectorAll<HTMLInputElement>('fieldset input[type="radio"]')];
    expect(radios[0]!.disabled).toBe(true);
    expect(radios[0]!.checked).toBe(false);
    expect(radios[1]!.disabled).toBe(false);
    expect(radios[2]!.checked).toBe(true);
    expect(radios[2]!.disabled).toBe(false);

    radios[1]!.click();
    button('Track 1 professor')!.click();

    const busyRadios = [...paste.element.querySelectorAll<HTMLInputElement>('fieldset input[type="radio"]')];
    expect(busyRadios[2]!.disabled).toBe(true);

    resolveTrack({ ok: true, state });
    await vi.waitFor(() => expect(panel.hidden).toBe(true));
    expect(act).toHaveBeenCalledWith(expect.objectContaining({
      type: 'trackMany',
      profs: [expect.objectContaining({ rmpId: 11, name: 'Jordan Smith' })],
    }));
  });

  it('converts the remaining candidate of a 2-candidate ambiguous match to an uncheckable checkbox when the other is added via "Add someone else"', async () => {
    const act = vi.fn(async (): Promise<Reply> => ({ ok: true, state: makeState() }));
    const { paste } = openAndFind(act, 'MATH 101 - Smith', [alex, jordan]);

    await vi.waitFor(() =>
      expect(paste.element.querySelectorAll('fieldset input[type="radio"]')).toHaveLength(3),
    );

    const alexRadio = paste.element.querySelectorAll<HTMLInputElement>('fieldset input[type="radio"]')[0]!;
    alexRadio.click();

    const trackBtn = [...paste.element.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Track '))!;
    expect(trackBtn.textContent).toBe('Track 1 professor');

    sendMock.mockResolvedValueOnce({ ok: true, state: makeState(), data: [jordan] });
    const searchInput = paste.element.querySelector<HTMLInputElement>('#paste-professor')!;
    searchInput.value = 'Jordan';
    searchInput.dispatchEvent(new Event('input'));

    await vi.waitFor(() =>
      expect(paste.element.querySelectorAll('.paste-results button').length).toBeGreaterThan(0),
    );
    paste.element.querySelector<HTMLButtonElement>('.paste-results button')!.click();

    expect(paste.element.querySelectorAll('fieldset')).toHaveLength(0);
    expect(paste.element.querySelectorAll('input[type="radio"]')).toHaveLength(0);
    const checkboxes = [...paste.element.querySelectorAll<HTMLInputElement>('.paste-matches input[type="checkbox"]')];
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes.every((box) => box.checked)).toBe(true);
    expect(trackBtn.textContent).toBe('Track 2 professors');

    checkboxes[0]!.click();
    expect(checkboxes[0]!.checked).toBe(false);
    expect(trackBtn.textContent).toBe('Track 1 professor');

    checkboxes[1]!.click();
    expect(checkboxes[1]!.checked).toBe(false);
    expect(trackBtn.textContent).toBe('Track 0 professors');
    expect(trackBtn.disabled).toBe(true);
  });

  it.each(['ratemyprofessors.com/school/157', '157'])('looks up a school pasted as %s and picks it', async (text) => {
    const act = vi.fn(async (_msg: Msg): Promise<Reply> => ({ ok: true, state: makeState() }));
    const paste = createPastePanel(act);
    document.body.replaceChildren(paste.element);
    paste.update({ ...makeState(), school: null });
    paste.element.querySelector<HTMLButtonElement>('button[aria-controls="paste-panel"]')!.click();

    sendMock.mockResolvedValueOnce({ ok: true, state: makeState(), data: school });
    const input = paste.element.querySelector<HTMLInputElement>('#paste-school')!;
    input.value = text;
    input.dispatchEvent(new Event('input'));

    const result = () => paste.element.querySelector<HTMLButtonElement>('.paste-results button');
    await vi.waitFor(() => expect(result()?.textContent).toContain('Test State'));
    expect(sendMock.mock.calls).toEqual([[{ type: 'schoolById', legacyId: 157 }]]);

    result()!.click();
    expect(act).toHaveBeenCalledWith({ type: 'setSchool', school });
  });
});
