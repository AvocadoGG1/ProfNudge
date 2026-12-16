import { send } from './messaging';
import { parseSchoolLink } from './rmp';
import { h } from './ui';

/** Labelled search box that lists matching schools or professors as the student types. */
export function nameSearch<T>(
  id: string,
  label: string,
  minimum: number,
  type: 'searchSchools' | 'searchProfessors',
  describe: (item: T) => [string, string],
  pick: (item: T) => void,
  setError: (message?: string, fallback?: boolean) => void,
) {
  const isSchoolSearch = type === 'searchSchools';
  const hint = isSchoolSearch && h('p', { id: `${id}-hint`, class: 'muted' },
    "Can't find your school? Paste its Rate My Professors link (e.g. ratemyprofessors.com/school/163).");
  const input = h('input', { id, type: 'search', autocomplete: 'off', ...(hint && { 'aria-describedby': hint.id }) });
  const results = h('div', { class: 'paste-results', 'aria-label': `${label} results` });
  const status = h('div', { class: 'muted', role: 'status' });
  let timer: ReturnType<typeof setTimeout>;
  let request = 0;

  function scheduleSearch() {
    const current = ++request;
    clearTimeout(timer);
    results.replaceChildren();
    status.textContent = '';
    setError();
    const text = input.value.trim();
    const legacyId = isSchoolSearch ? parseSchoolLink(text) : null;
    if (legacyId === null && text.length < minimum) return;

    async function search() {
      status.textContent = 'Searching…';
      try {
        const reply = await send(legacyId === null ? { type, text } : { type: 'schoolById', legacyId });
        if (request !== current) return;
        if (!reply.ok) {
          setError(reply.error);
          return;
        }
        const items = legacyId === null ? (reply.data as T[]).slice(0, 10) : [reply.data as T];
        const emptyMessage = isSchoolSearch
          ? `No schools match “${text}”. Try fewer words, or paste your school's Rate My Professors link.`
          : 'No results found.';
        status.textContent = items.length ? '' : emptyMessage;
        results.replaceChildren(...items.map((item) => {
          const [name, details] = describe(item);
          return h('button', { type: 'button', onclick: () => pick(item) }, name, details && h('span', { class: 'muted' }, details));
        }));
      } catch (e) {
        console.warn('[ProfNudge]', e);
        if (request === current) setError('Couldn’t search Rate My Professors. Try again.', true);
      } finally {
        if (request === current && status.textContent === 'Searching…') status.textContent = '';
      }
    }

    if (legacyId === null) timer = setTimeout(search, 300);
    else void search();
  }

  input.addEventListener('input', scheduleSearch);
  return {
    element: h('div', {}, h('label', { for: id }, label), input, hint, status, results),
    input,
    setText(text: string) {
      input.value = text;
      scheduleSearch();
    },
  };
}
