// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { mountRmpForm } from './fixtures/rmp-form';
import { fillForm, type ReviewDraft } from './rmp';

const draft: ReviewDraft = {
  course: 'comp 182',
  online: true,
  quality: 4,
  difficulty: 2,
  wouldTakeAgain: 'Yes',
  forCredit: 'Yes',
  textbooks: 'No',
  attendance: 'No',
  grade: 'B+',
  tags: ['Caring', 'Test Heavy'],
  comment: 'Clear lectures.',
};

const field = (name: string) => document.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
const checked = (id: string) => (document.getElementById(id) as HTMLInputElement).checked;

describe('fillForm (hand-made form fixture)', () => {
  it('fills every field and never submits', async () => {
    const { picked, submits } = mountRmpForm();
    const onInput = vi.fn();
    field('comment').addEventListener('input', onInput);

    expect(await fillForm(document, draft)).toEqual([]);

    expect(picked).toEqual({ class: 'COMP 182', grade: 'B+' });
    expect(field('online').checked).toBe(true);
    expect(field('rating').value).toBe('4');
    expect(field('difficulty').value).toBe('2');
    expect(['wouldTakeAgain-Yes', 'forCredit-Yes', 'usesTextbooks-No', 'attendanceMandatory-No'].map(checked))
      .toEqual([true, true, true, true]);
    expect(['Caring', 'Testheavy', 'Hilarious'].map((name) => field(name).checked)).toEqual([true, true, false]);
    expect(field('comment').value).toBe('Clear lectures.');
    expect(onInput).toHaveBeenCalledOnce();
    expect(submits.count).toBe(0);
  });

  it('reports the fields it could not fill, fills the rest, and never submits', async () => {
    const { picked, submits } = mountRmpForm({ courses: ['MATH 150A'] });
    for (const name of ['online', 'rating', 'Caring']) field(name).remove();
    document.getElementById('forCredit-Yes')!.remove();
    document.getElementById('grade')!.remove();

    expect(await fillForm(document, draft))
      .toEqual(['course "comp 182"', 'online course', 'rating', 'forCredit', 'grade', 'tag "Caring"']);

    expect(picked).toEqual({});
    expect(document.querySelector('[id*="-option-"]')).toBeNull(); // the course menu is closed again
    expect(field('difficulty').value).toBe('2');
    expect(field('Testheavy').checked).toBe(true);
    expect(field('comment').value).toBe('Clear lectures.');
    expect(submits.count).toBe(0);
  });

  it('leaves skipped questions alone', async () => {
    const { picked } = mountRmpForm();
    expect(await fillForm(document, { tags: [], comment: '' })).toEqual([]);
    expect(picked).toEqual({});
    expect(field('rating').value).toBe('');
    expect(document.querySelectorAll('input:checked')).toHaveLength(0);
  });
});
