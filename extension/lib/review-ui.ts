import { composeReview, MAX_COMMENT, PROMPTS } from './compose';
import { send } from './messaging';
import {
  fillForm,
  findSubmitButton,
  GRADES,
  MAX_TAGS,
  readCourseOptions,
  type ReviewDraft,
  TAGS,
  waitForSubmitSuccess,
  type YesNo,
} from './rmp';
import { courseKey, STATE_KEY, type AppState, type TrackedProfessor } from './types';
import { chips, h, mountShadow } from './ui';

const HOST_ID = 'profnudge-review';

const CSS = `
.panel { position: fixed; top: 80px; right: 16px; width: 380px; max-width: calc(100vw - 32px); max-height: calc(100vh - 100px);
  overflow: auto; z-index: 2147483646; }
.head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
h2 { margin: 0; font-size: 17px; }
.x { background: none; border: 0; font-size: 20px; color: #666; }
.field-label { display: block; font-size: 13px; font-weight: 600; margin: 12px 0 4px; color: #333; }
.prompt { display: flex; align-items: center; gap: 6px; margin-top: 6px; }
.prompt label { margin: 0; font-weight: 400; font-size: 13px; color: #333; white-space: nowrap; }
.counter { text-align: right; }
.footer { position: sticky; bottom: -20px; background: #fff; padding: 12px 0 0; margin-top: 12px; }
.fab { position: fixed; right: 16px; bottom: 16px; z-index: 2147483646; }
`;

const YN: readonly YesNo[] = ['Yes', 'No'];
const SCALE = ['1', '2', '3', '4', '5'] as const;

/** Show the review panel on RMP's add-rating page for a tracked professor. */
export async function mountReviewPanel(prof: TrackedProfessor) {
  if (document.getElementById(HOST_ID)?.dataset.rmpId === String(prof.rmpId)) return;
  document.getElementById(HOST_ID)?.remove();

  const host = h('div', { id: HOST_ID });
  host.dataset.rmpId = String(prof.rmpId);
  document.body.append(host);
  const root = mountShadow(host, CSS);

  // The content script already selected a waiting term. Read its local course without syncing again.
  const [courses, stored] = await Promise.all([
    readCourseOptions(document),
    browser.storage.local.get(STATE_KEY).catch(console.warn),
  ]);
  const local = stored?.[STATE_KEY] as Pick<AppState, 'courses'> | undefined;

  // Draft state
  const quality = new Set<string>();
  const difficulty = new Set<string>();
  const again = new Set<YesNo>();
  const credit = new Set<YesNo>();
  const books = new Set<YesNo>();
  const attend = new Set<YesNo>();
  const tags = new Set<string>();
  const answers: Record<string, string> = {};
  let commentEdited = false;

  const courseInput = h('input', { id: 'pn-course', type: 'text', list: 'pn-courses', placeholder: courses[0] ?? 'e.g. COMP 110' });
  courseInput.value = local?.courses?.[courseKey(prof.rmpId, prof.termKey)] ?? '';
  const courseList = h('datalist', { id: 'pn-courses' }, ...courses.map((c) => h('option', { value: c })));
  const online = h('input', { type: 'checkbox' });
  const grade = h('select', { id: 'pn-grade' }, h('option', { value: '' }, '—'), ...GRADES.map((g) => h('option', { value: g }, g)));

  const comment = h('textarea', { id: 'pn-comment', rows: '5', maxlength: String(MAX_COMMENT) });
  const counter = h('div', { class: 'muted counter' });
  const updateCounter = () => (counter.textContent = `${comment.value.length}/${MAX_COMMENT}`);
  comment.addEventListener('input', () => {
    commentEdited = true;
    updateCounter();
  });
  const recompose = () => {
    if (commentEdited) return;
    comment.value = composeReview(answers).slice(0, MAX_COMMENT);
    updateCounter();
  };
  updateCounter();

  const promptRows = PROMPTS.map((p) => {
    const id = `pn-prompt-${p.id}`;
    const inp = h('input', { id, type: 'text', placeholder: p.placeholder });
    inp.addEventListener('input', () => {
      answers[p.id] = inp.value;
      recompose();
    });
    return h('div', { class: 'prompt' }, h('label', { for: id }, p.starter), inp);
  });

  const status = h('div', { role: 'status' });
  const fillBtn = h('button', { class: 'btn btn-primary', type: 'button' }, 'Fill the RMP form ↓');
  const noop = () => {};
  const chipGroup = (id: string, title: string, group: HTMLElement) =>
    h('div', { role: 'group', 'aria-labelledby': id }, h('div', { id, class: 'field-label' }, title), group);

  const panel = h(
    'div',
    { class: 'card panel' },
    h(
      'div',
      { class: 'head' },
      h('h2', {}, `Review ${prof.name}`),
      h('button', { type: 'button', class: 'x', title: 'Minimize', 'aria-label': 'Minimize', onclick: () => minimize() }, '–'),
    ),
    h('div', { class: 'muted' }, 'About a minute. Nothing here is sent to ProfNudge — it only fills the form on this page.'),
    h('label', { for: 'pn-course' }, 'Course'),
    courseInput,
    courseList,
    h('label', { style: 'font-weight:400' }, online, ' Online course'),
    chipGroup('pn-quality-label', 'Quality (1 awful – 5 awesome)', chips(SCALE, quality, 1, noop)),
    chipGroup('pn-difficulty-label', 'Difficulty (1 easy – 5 very hard)', chips(SCALE, difficulty, 1, noop)),
    chipGroup('pn-again-label', 'Would you take them again?', chips(YN, again, 1, noop)),
    h('label', { for: 'pn-grade' }, 'Grade'),
    grade,
    chipGroup('pn-credit-label', 'Taken for credit?', chips(YN, credit, 1, noop)),
    chipGroup('pn-books-label', 'Textbook used?', chips(YN, books, 1, noop)),
    chipGroup('pn-attend-label', 'Attendance mandatory?', chips(YN, attend, 1, noop)),
    chipGroup('pn-tags-label', `Tags (up to ${MAX_TAGS})`, chips(Object.keys(TAGS), tags, MAX_TAGS, noop)),
    h('div', { class: 'field-label' }, 'Finish these sentences (skip any)'),
    ...promptRows,
    h('label', { for: 'pn-comment' }, 'Your review (edit freely)'),
    comment,
    counter,
    h('div', { class: 'footer' }, fillBtn, status),
  );

  const fabLabel = `✏️ Review ${prof.name}`;
  const fab = h('button', { type: 'button', class: 'btn btn-primary fab', onclick: () => restore() }, fabLabel);
  const minimize = () => panel.replaceWith(fab);
  const restore = () => fab.replaceWith(panel);

  const one = <T>(s: Set<T>) => [...s][0];

  fillBtn.addEventListener('click', async () => {
    const draft: ReviewDraft = {
      course: courseInput.value.trim() || undefined,
      online: online.checked,
      quality: quality.size ? Number(one(quality)) : undefined,
      difficulty: difficulty.size ? Number(one(difficulty)) : undefined,
      wouldTakeAgain: one(again),
      forCredit: one(credit),
      textbooks: one(books),
      attendance: one(attend),
      grade: grade.value || undefined,
      tags: [...tags],
      comment: comment.value,
    };
    fillBtn.disabled = true;
    status.replaceChildren();
    fab.textContent = fabLabel;
    let problem = '';
    try {
      const missed = await fillForm(document, draft);
      if (missed.length) {
        problem = `Some fields couldn't be filled. Please set these by hand: ${missed.join(', ')}. Then click Submit Rating on the page.`;
      }
    } catch (e) {
      console.warn('[ProfNudge]', e);
      problem = 'Something went wrong while filling the form. Try again, or fill in the rest by hand.';
    } finally {
      fillBtn.disabled = false;
    }
    if (problem) {
      status.replaceChildren(h('div', { class: 'err' }, problem));
      restore(); // in case the student minimized the panel while it was filling
      status.scrollIntoView({ block: 'nearest' });
      return;
    }
    status.replaceChildren(h('div', { class: 'ok' }, 'Form filled. Check it, then click Submit Rating on the page.'));
    // The panel's own status is hidden once minimized, so the button carries the confirmation.
    fab.textContent = '✓ Form filled. Check it, then click Submit Rating';
    minimize();
  });

  // Mark done when the student's own Submit succeeds.
  watchSubmit();

  root.append(panel);
}

/**
 * One document-level listener for the tab's lifetime. RMP is a single-page app, so the student
 * can move on to another professor's form without a reload: read the professor from the panel
 * mounted at click time instead of capturing the first one.
 */
let watching = false;
function watchSubmit() {
  if (watching) return;
  watching = true;
  document.addEventListener(
    'click',
    async (e) => {
      const btn = findSubmitButton(document);
      if (!btn || !(e.target instanceof Node) || !btn.contains(e.target)) return;
      const rmpId = Number(document.getElementById(HOST_ID)?.dataset.rmpId);
      if (!rmpId) return;
      if (await waitForSubmitSuccess(document)) {
        await send({ type: 'markDone', rmpId });
      }
    },
    true,
  );
}
