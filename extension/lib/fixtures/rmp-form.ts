import { TAGS } from '../rmp';

/**
 * HAND-MADE stand-in for RMP's add-rating form, NOT a capture of the real page.
 * It has only the names, ids and react-select behaviour that lib/rmp.ts relies on, so passing
 * tests say nothing about whether RMP's live markup still matches.
 */
export function mountRmpForm({ courses = ['COMP 110', 'COMP 182'], grades = ['A', 'B+'] } = {}) {
  const yesNo = (name: string) =>
    ['Yes', 'No'].map((v) => `<input type="radio" name="${name}" id="${name}-${v}" value="${v}">`).join('');
  document.body.innerHTML = `
    <form>
      <input id="class" role="combobox">
      <input type="checkbox" name="online">
      <input type="hidden" name="rating">
      <input type="hidden" name="difficulty">
      ${['wouldTakeAgain', 'forCredit', 'usesTextbooks', 'attendanceMandatory'].map(yesNo).join('')}
      <input id="grade" role="combobox">
      ${Object.values(TAGS).map((name) => `<input type="checkbox" name="${name}">`).join('')}
      <textarea name="comment"></textarea>
      <button type="submit">Submit Rating</button>
    </form>`;

  const picked: Record<string, string> = {};
  fakeSelect('class', 2, courses, picked);
  fakeSelect('grade', 3, grades, picked);

  const submits = { count: 0 };
  const form = document.querySelector('form')!;
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submits.count++;
  });
  form.querySelector('button')!.addEventListener('click', () => submits.count++);
  return { form, picked, submits };
}

/** Opens a menu on ArrowDown, closes it on Escape or a pick, like react-select. */
function fakeSelect(id: string, instance: number, options: string[], picked: Record<string, string>) {
  const input = document.getElementById(id)!;
  const listId = `react-select-${instance}-listbox`;
  const close = () => {
    document.getElementById(listId)?.remove();
    input.removeAttribute('aria-controls');
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
    if (e.key !== 'ArrowDown') return;
    const list = document.createElement('div');
    list.id = listId;
    options.forEach((text, i) => {
      const option = document.createElement('div');
      option.id = `react-select-${instance}-option-${i}`;
      option.textContent = text;
      option.addEventListener('click', () => {
        picked[id] = text;
        close();
      });
      list.append(option);
    });
    input.after(list);
    input.setAttribute('aria-controls', listId);
  });
}
