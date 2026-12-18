// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRmpForm } from './fixtures/rmp-form';
import { mountReviewPanel } from './review-ui';
import type { TrackedProfessor } from './types';

vi.mock('./messaging', () => ({ send: vi.fn() }));

const prof: TrackedProfessor = {
  rmpId: 7, name: 'Ada Lovelace', school: 'Test State', termKey: 'fall-2026', status: 'waiting', nudgesSent: 0, synced: true,
};

const root = () => document.getElementById('profnudge-review')!.shadowRoot!;
const panel = () => root().querySelector('.panel');
const fab = () => root().querySelector<HTMLButtonElement>('.fab');
const button = (text: string) => [...root().querySelectorAll('button')].find((b) => b.textContent!.includes(text))!;
const scrollIntoView = vi.fn();

beforeEach(() => {
  vi.stubGlobal('browser', { storage: { local: { get: vi.fn().mockResolvedValue({}) } } });
  Element.prototype.scrollIntoView = scrollIntoView;
});

afterEach(() => {
  scrollIntoView.mockClear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('review panel', () => {
  it('minimizes to a confirmation when everything was filled, without submitting', async () => {
    const { submits } = mountRmpForm();
    await mountReviewPanel(prof);
    button('Fill the RMP form').click();

    await vi.waitFor(() => expect(panel()).toBeNull());
    expect(fab()!.textContent).toContain('Check it, then click Submit Rating');
    expect(submits.count).toBe(0);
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
});
