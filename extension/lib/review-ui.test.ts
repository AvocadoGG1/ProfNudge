// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRmpForm } from './fixtures/rmp-form';
import { send } from './messaging';
import { mountReviewPanel, SUBMIT_DISMISS_MS, unmountReviewPanel } from './review-ui';
import { SUBMITTED_MSG } from './rmp';
import type { AppState, TrackedProfessor } from './types';

vi.mock('./messaging', () => ({ send: vi.fn() }));
const sendMock = vi.mocked(send);

const prof: TrackedProfessor = {
  rmpId: 7, name: 'Ada Lovelace', school: 'Test State', termKey: 'fall-2026', status: 'waiting', nudgesSent: 0, synced: true,
};
const doneState: AppState = {
  email: 'student@example.com', pendingEmail: null, school: null, terms: [], courses: {},
  professors: [{ ...prof, status: 'done' }],
};

const host = () => document.getElementById('profnudge-review');
const root = () => host()!.shadowRoot!;
const panel = () => root().querySelector('.panel');
const fab = () => root().querySelector<HTMLButtonElement>('.fab');
const button = (text: string) => [...root().querySelectorAll('button')].find((b) => b.textContent!.includes(text))!;
const rmpSubmitButton = () => document.querySelector<HTMLButtonElement>('form button[type="submit"]')!;
const fireSubmitSuccess = () =>
  window.dispatchEvent(new MessageEvent('message', { data: { type: SUBMITTED_MSG }, source: window }));
const scrollIntoView = vi.fn();

beforeEach(() => {
  sendMock.mockResolvedValue({ ok: true, state: doneState });
  vi.stubGlobal('browser', { storage: { local: { get: vi.fn().mockResolvedValue({}) } } });
  Element.prototype.scrollIntoView = scrollIntoView;
});

afterEach(() => {
  unmountReviewPanel();
  vi.useRealTimers();
  sendMock.mockReset();
  scrollIntoView.mockClear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('review panel', () => {
  it('shows the term label in the panel header when provided', async () => {
    mountRmpForm();
    await mountReviewPanel(prof, 'Fall 2026');
    expect(panel()?.querySelector('.head')?.textContent).toContain('Review Ada Lovelace');
    expect(panel()?.querySelector('.head')?.textContent).toContain('Fall 2026');
  });

  it('minimizes to a confirmation when everything was filled, without submitting', async () => {
    const { submits } = mountRmpForm();
    await mountReviewPanel(prof);
    button('Fill the RMP form').click();

    await vi.waitFor(() => expect(panel()).toBeNull());
    expect(fab()!.textContent).toContain('Check it, then click Submit Rating');
    expect(submits.count).toBe(0);
  });

  it('preserves comments and online status entered on RMP when filling only a rating', async () => {
    const { form } = mountRmpForm();
    const comment = form.querySelector('textarea')!;
    const online = form.querySelector<HTMLInputElement>('[name="online"]')!;
    comment.value = 'My review on RMP';
    online.click();
    await mountReviewPanel(prof);
    button('4').click();
    button('Fill the RMP form').click();

    await vi.waitFor(() => expect(panel()).toBeNull());
    expect(form.querySelector<HTMLInputElement>('[name="rating"]')!.value).toBe('4');
    expect(comment.value).toBe('My review on RMP');
    expect(online.checked).toBe(true);
  });

  it('fills a composed comment and online status and allows explicit clearing on re-fill', async () => {
    const { form } = mountRmpForm();
    const comment = form.querySelector('textarea')!;
    const online = form.querySelector<HTMLInputElement>('[name="online"]')!;
    await mountReviewPanel(prof);
    const prompt = root().querySelector<HTMLInputElement>('.prompt input')!;
    const checkbox = root().querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    prompt.value = 'well organized';
    prompt.dispatchEvent(new Event('input'));
    checkbox.click();
    button('Fill the RMP form').click();
    await vi.waitFor(() => expect(panel()).toBeNull());
    expect(comment.value).toBe('Overall, well organized.');
    expect(online.checked).toBe(true);

    fab()!.click();
    const draft = root().querySelector<HTMLTextAreaElement>('#pn-comment')!;
    draft.value = '';
    draft.dispatchEvent(new Event('input'));
    checkbox.click();
    button('Fill the RMP form').click();
    await vi.waitFor(() => expect(panel()).toBeNull());
    expect(comment.value).toBe('');
    expect(online.checked).toBe(false);

    // RMP edits made after a fill also survive the next rating-only fill.
    comment.value = 'Edited on RMP';
    online.click();
    fab()!.click();
    button('5').click();
    button('Fill the RMP form').click();
    await vi.waitFor(() => expect(panel()).toBeNull());
    expect(comment.value).toBe('Edited on RMP');
    expect(online.checked).toBe(true);
  });

  it('stays open and shows which fields to set by hand', async () => {
    const { submits } = mountRmpForm();
    document.querySelector('[name="rating"]')!.remove();
    await mountReviewPanel(prof);
    button('4').click();
    button('Fill the RMP form').click();

    await vi.waitFor(() => expect(panel()?.querySelector('.err')?.textContent).toContain('by hand: rating.'));
    expect(fab()).toBeNull();
    expect(scrollIntoView.mock.contexts).toEqual([root().querySelector('.footer [role=status]')]);
    expect(submits.count).toBe(0);
  });

  it('reopens if the student minimized it while it was filling', async () => {
    mountRmpForm();
    await mountReviewPanel(prof);
    root().querySelector('input')!.value = 'NOPE 999';
    button('Fill the RMP form').click();
    button('–').click();
    expect(panel()).toBeNull();

    await vi.waitFor(() => expect(panel()?.querySelector('.err')?.textContent).toContain('NOPE 999'));
  });

  it('shows an error and re-enables the button if filling throws, then can succeed', async () => {
    mountRmpForm();
    await mountReviewPanel(prof);
    button('4').click();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const query = vi.spyOn(document, 'querySelector').mockImplementation(() => {
      throw new Error('boom');
    });
    const fill = button('Fill the RMP form');
    fill.click();
    expect(fill.disabled).toBe(true);

    await vi.waitFor(() => expect(panel()?.querySelector('.err')?.textContent).toContain('went wrong'));
    expect(fill.disabled).toBe(false);

    query.mockRestore();
    fill.click();
    await vi.waitFor(() => expect(fab()?.textContent).toContain('Form filled'));
  });

  it('exposes the selected chip to assistive tech', async () => {
    mountRmpForm();
    await mountReviewPanel(prof);
    const [three, four] = [button('3'), button('4')];
    three.click();
    four.click();
    expect([three, four].map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
    expect([three, four].map((b) => b.classList.contains('on'))).toEqual([false, true]);
  });

  it('marks the specific term done, shows confirmation in the expanded panel, and removes itself after submit', async () => {
    mountRmpForm();
    await mountReviewPanel(prof, 'Fall 2026');
    vi.useFakeTimers();

    rmpSubmitButton().click();
    fireSubmitSuccess();
    await vi.advanceTimersByTimeAsync(0);

    expect(sendMock).toHaveBeenCalledOnce();
    expect(sendMock).toHaveBeenCalledWith({ type: 'markDone', rmpId: 7, termKey: 'fall-2026' });
    expect(panel()?.textContent).toContain('Thanks, marked as reviewed');
    const closeBtn = panel()?.querySelector<HTMLButtonElement>('.head button.x');
    expect(closeBtn).not.toBeNull();
    expect(closeBtn!.getAttribute('type')).toBe('button');
    expect(closeBtn!.getAttribute('aria-label')).toBe('Close');
    expect(host()).not.toBeNull();

    await vi.advanceTimersByTimeAsync(SUBMIT_DISMISS_MS);
    expect(host()).toBeNull();
  });

  it('updates the minimized "Form filled" button to a confirmation and removes itself after submit', async () => {
    mountRmpForm();
    await mountReviewPanel(prof, 'Fall 2026');
    button('Fill the RMP form').click();
    await vi.waitFor(() => expect(fab()?.textContent).toContain('Form filled'));

    vi.useFakeTimers();
    rmpSubmitButton().click();
    fireSubmitSuccess();
    await vi.advanceTimersByTimeAsync(0);

    expect(sendMock).toHaveBeenCalledOnce();
    expect(sendMock).toHaveBeenCalledWith({ type: 'markDone', rmpId: 7, termKey: 'fall-2026' });
    expect(panel()).toBeNull();
    expect(fab()?.textContent).toContain('Thanks, marked as reviewed');
    expect(host()).not.toBeNull();

    await vi.advanceTimersByTimeAsync(SUBMIT_DISMISS_MS);
    expect(host()).toBeNull();
  });

  it.each(['error', 'throw', 'rejected'])('keeps the RMP success separate from a markDone %s', async (failure) => {
    mountRmpForm();
    await mountReviewPanel(prof);
    if (failure === 'throw') {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      sendMock.mockRejectedValueOnce(new Error('Worker unavailable'));
    } else if (failure === 'error') {
      sendMock.mockResolvedValueOnce({ ok: false, error: 'Save failed' });
    } else {
      root().querySelector<HTMLButtonElement>('[aria-label="Minimize"]')!.click();
      sendMock.mockResolvedValueOnce({
        ok: true, notice: { kind: 'rejected', message: 'Change rejected' },
        state: { ...doneState, professors: [prof, { ...prof, termKey: 'spring-2026', status: 'done' }] },
      });
    }
    vi.useFakeTimers();
    rmpSubmitButton().click();
    fireSubmitSuccess();
    await vi.advanceTimersByTimeAsync(SUBMIT_DISMISS_MS);
    const alert = panel()?.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('RMP received your review');
    expect(alert?.textContent).toContain('Already reviewed');
    expect(sendMock).toHaveBeenCalledOnce();
    root().querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click();
    expect(host()).toBeNull();
  });

  it('confirms an offline markDone saved on this device', async () => {
    mountRmpForm();
    await mountReviewPanel(prof);
    sendMock.mockResolvedValueOnce({ ok: true, state: doneState, notice: { kind: 'offline', message: 'Offline' } });
    vi.useFakeTimers();
    rmpSubmitButton().click();
    fireSubmitSuccess();
    await vi.advanceTimersByTimeAsync(0);
    expect(panel()?.querySelector('[role="status"]')?.textContent).toContain('on this device');
  });

  it('cleans up submit listeners and timers when unmounted early', async () => {
    mountRmpForm();
    await mountReviewPanel(prof, 'Fall 2026');
    vi.useFakeTimers();

    rmpSubmitButton().click();
    unmountReviewPanel();
    expect(host()).toBeNull();

    fireSubmitSuccess();
    await vi.advanceTimersByTimeAsync(SUBMIT_DISMISS_MS);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('associates chip groups, sentence-starter inputs, and minimize button with accessible names', async () => {
    mountRmpForm();
    await mountReviewPanel(prof);

    const groups = [...root().querySelectorAll<HTMLElement>('[role="group"]')];
    expect(groups).toHaveLength(7);
    const labelIds = groups.map((g) => g.getAttribute('aria-labelledby'));
    expect(new Set(labelIds).size).toBe(7);
    for (const group of groups) {
      const id = group.getAttribute('aria-labelledby')!;
      const label = root().getElementById(id);
      expect(label).not.toBeNull();
      expect(label!.textContent!.trim().length).toBeGreaterThan(0);
      expect(group.querySelectorAll('button[aria-pressed]').length).toBeGreaterThan(0);
    }

    const promptInputs = [...root().querySelectorAll<HTMLInputElement>('.prompt input[type="text"]')];
    expect(promptInputs.length).toBeGreaterThan(0);
    for (const input of promptInputs) {
      const ariaLabel = input.getAttribute('aria-label')?.trim() ?? '';
      const associatedLabel = input.id ? root().querySelector(`label[for="${input.id}"]`)?.textContent?.trim() ?? '' : '';
      expect(ariaLabel || associatedLabel).not.toBe('');
    }

    const minimizeBtn = root().querySelector<HTMLButtonElement>('.head button.x');
    expect(minimizeBtn).not.toBeNull();
    expect(minimizeBtn!.getAttribute('aria-label')).toBe('Minimize');
  });

  it('re-enables prompt recomposition after clearing an edited comment textarea', async () => {
    mountRmpForm();
    await mountReviewPanel(prof);

    const promptInput = root().querySelector<HTMLInputElement>('.prompt input[type="text"]')!;
    const comment = root().querySelector<HTMLTextAreaElement>('#pn-comment')!;

    promptInput.value = 'explaining hard topics clearly';
    promptInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(comment.value).toContain('explaining hard topics clearly');

    comment.value = 'My custom draft';
    comment.dispatchEvent(new Event('input', { bubbles: true }));
    promptInput.value = 'giving helpful feedback';
    promptInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(comment.value).toBe('My custom draft');

    comment.value = '';
    comment.dispatchEvent(new Event('input', { bubbles: true }));
    promptInput.value = 'clear lectures';
    promptInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(comment.value).toContain('clear lectures');
  });

  it('syncs swapped or cleared tags on re-fill while leaving untouched RMP tags alone', async () => {
    mountRmpForm();
    const rmpTag = (name: string) => document.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
    rmpTag('Hilarious').click();

    await mountReviewPanel(prof);
    // Filling without selecting any tags in ProfNudge leaves manually checked RMP tags alone.
    button('Fill the RMP form').click();
    await vi.waitFor(() => expect(panel()).toBeNull());
    expect(rmpTag('Hilarious').checked).toBe(true);

    // Reopen, pick Caring, fill -> replaces Hilarious with Caring.
    fab()!.click();
    button('Caring').click();
    button('Fill the RMP form').click();
    await vi.waitFor(() => expect(panel()).toBeNull());
    expect(rmpTag('Hilarious').checked).toBe(false);
    expect(rmpTag('Caring').checked).toBe(true);

    // Reopen, deselect Caring so no tags remain selected, fill -> unchecks Caring.
    fab()!.click();
    button('Caring').click();
    button('Fill the RMP form').click();
    await vi.waitFor(() => expect(panel()).toBeNull());
    expect(rmpTag('Caring').checked).toBe(false);
  });
});
