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
    field('Caring').click();
    expect(await fillForm(document, { tags: [], comment: '' })).toEqual([]);
    expect(picked).toEqual({});
    expect(field('rating').value).toBe('');
    expect(field('Caring').checked).toBe(true);
    expect(document.querySelectorAll('input:checked')).toHaveLength(1);
  });

  it('matches course codes across spaces and hyphens without loosening grade matching', async () => {
    let mounted = mountRmpForm({ courses: ['COMP 110', 'COMP-182'], grades: ['A', 'B', 'B+'] });
    expect(await fillForm(document, { course: 'COMP110', grade: 'B-', tags: [], comment: '' })).toEqual(['grade']);
    expect(mounted.picked).toEqual({ class: 'COMP 110' });

    mounted = mountRmpForm({ courses: ['COMP-110', 'COMP182'], grades: ['B', 'B-'] });
    expect(await fillForm(document, { course: 'COMP110', grade: 'B-', tags: [], comment: '' })).toEqual([]);
    expect(mounted.picked).toEqual({ class: 'COMP-110', grade: 'B-' });

    mounted = mountRmpForm({ courses: ['COMP-182', 'COMP 182'] });
    expect(await fillForm(document, { course: 'comp 182', tags: [], comment: '' })).toEqual([]);
    expect(mounted.picked).toEqual({ class: 'COMP 182' });

    mounted = mountRmpForm({ courses: ['COMP182'] });
    expect(await fillForm(document, { course: 'comp 182', tags: [], comment: '' })).toEqual([]);
    expect(mounted.picked).toEqual({ class: 'COMP182' });
  });

  it('unchecks deselected tags before checking new ones on re-fill, and clears all when syncTags is true', async () => {
    mountRmpForm();
    const tagInputs = [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:not([name="online"])')];
    for (const input of tagInputs) {
      input.addEventListener('click', (e) => {
        // Enforce RMP's 3-tag cap: if 3 are already checked, trying to check a 4th is rejected.
        const checkedCount = tagInputs.filter((el) => el.checked).length;
        if (input.checked && checkedCount > 3) {
          e.preventDefault();
          input.checked = false;
        }
      });
    }

    expect(await fillForm(document, { tags: ['Caring', 'Test Heavy', 'Hilarious'], comment: '' })).toEqual([]);
    expect(['Caring', 'Testheavy', 'Hilarious', 'Respected'].map((n) => field(n).checked))
      .toEqual([true, true, true, false]);

    // Swap Hilarious -> Respected; Hilarious must be unchecked before Respected is checked.
    expect(await fillForm(document, { tags: ['Caring', 'Test Heavy', 'Respected'], comment: '' })).toEqual([]);
    expect(['Caring', 'Testheavy', 'Hilarious', 'Respected'].map((n) => field(n).checked))
      .toEqual([true, true, false, true]);

    // Clearing all tags with syncTags: true unchecks the previously selected ones.
    expect(await fillForm(document, { tags: [], syncTags: true, comment: '' })).toEqual([]);
    expect(tagInputs.some((el) => el.checked)).toBe(false);
  });
});
