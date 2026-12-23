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

export const REVIEW_HOST_ID = 'profnudge-review';
export const SUBMIT_DISMISS_MS = 2500;
const SUBMITTED_TEXT = '✓ Thanks, marked as reviewed.';
const REMINDER_WARNING = 'RMP received your review. ProfNudge couldn’t confirm the reminder update. If another reminder arrives, click “Already reviewed” in the email.';

const CSS = `
.panel { position: fixed; top: 80px; right: 16px; width: 380px; max-width: calc(100vw - 32px); max-height: calc(100vh - 100px);
  overflow: auto; z-index: 2147483646; }
.head { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; }
h2 { margin: 0; font-size: 17px; }
.x { background: none; border: 0; font-size: 20px; color: #666; line-height: 1; }
.field-label { display: block; font-size: 13px; font-weight: 600; margin: 12px 0 4px; color: #333; }
.prompt { display: flex; align-items: center; gap: 6px; margin-top: 6px; }
.prompt label { margin: 0; font-weight: 400; font-size: 13px; color: #333; white-space: nowrap; }
.counter { text-align: right; }
.footer { position: sticky; bottom: -20px; background: #fff; padding: 12px 0 0; margin-top: 12px; }
.fab { position: fixed; right: 16px; bottom: 16px; z-index: 2147483646; }
`;

const YN: readonly YesNo[] = ['Yes', 'No'];
const SCALE = ['1', '2', '3', '4', '5'] as const;

let activeCleanup: (() => void) | null = null;

/** Remove the review panel (if mounted) and clean up its listeners and timers. */
export function unmountReviewPanel() {
  activeCleanup?.();
  activeCleanup = null;
  document.getElementById(REVIEW_HOST_ID)?.remove();
}

/** Show the review panel on RMP's add-rating page for a tracked professor. */
export async function mountReviewPanel(prof: TrackedProfessor, termLabel?: string) {
  const existing = document.getElementById(REVIEW_HOST_ID);
  if (existing?.dataset.rmpId === String(prof.rmpId) && existing.dataset.termKey === prof.termKey) return;
  unmountReviewPanel();

  const host = h('div', { id: REVIEW_HOST_ID });
  host.dataset.rmpId = String(prof.rmpId);
  host.dataset.termKey = prof.termKey;
  document.body.append(host);
  const root = mountShadow(host, CSS);

  const ac = new AbortController();
  let submitWaitAc: AbortController | null = null;
  let removeTimer: ReturnType<typeof setTimeout> | undefined;
  let submitted = false;
  const cleanup = () => {
    clearTimeout(removeTimer);
    removeTimer = undefined;
    submitWaitAc?.abort();
    submitWaitAc = null;
    ac.abort();
    host.remove();
    if (activeCleanup === cleanup) activeCleanup = null;
  };
  activeCleanup = cleanup;

  // The content script already selected a waiting term. Read its local course without syncing again.
  const [courses, stored] = await Promise.all([
    readCourseOptions(document),
    browser.storage.local.get(STATE_KEY).catch(console.warn),
  ]);
  if (ac.signal.aborted || !host.isConnected) return;

  const local = stored?.[STATE_KEY] as Pick<AppState, 'courses' | 'terms'> | undefined;
  const displayTerm = termLabel ?? local?.terms?.find((t) => t.key === prof.termKey)?.label;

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
  let commentTouched = false;
  let onlineTouched = false;
  let tagsTouched = false;

  const courseInput = h('input', { id: 'pn-course', type: 'text', list: 'pn-courses', placeholder: courses[0] ?? 'e.g. COMP 110' });
  courseInput.value = local?.courses?.[courseKey(prof.rmpId, prof.termKey)] ?? '';
  const courseList = h('datalist', { id: 'pn-courses' }, ...courses.map((c) => h('option', { value: c })));
  const online = h('input', { type: 'checkbox' });
  online.addEventListener('change', () => { onlineTouched = true; });
  const grade = h('select', { id: 'pn-grade' }, h('option', { value: '' }, '—'), ...GRADES.map((g) => h('option', { value: g }, g)));

  const comment = h('textarea', { id: 'pn-comment', rows: '5', maxlength: String(MAX_COMMENT) });
  const counter = h('div', { class: 'muted counter' });
  const updateCounter = () => (counter.textContent = `${comment.value.length}/${MAX_COMMENT}`);
  comment.addEventListener('input', () => {
    commentTouched = true;
    commentEdited = comment.value !== '';
    updateCounter();
  });
  const recompose = () => {
    if (commentEdited) return;
    commentTouched = true;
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

  const titleBlock = () =>
    h(
      'div',
      {},
      h('h2', {}, `Review ${prof.name}`),
      displayTerm ? h('div', { class: 'muted' }, displayTerm) : null,
    );

  const panel = h(
    'div',
    { class: 'card panel' },
    h(
      'div',
      { class: 'head' },
      titleBlock(),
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
    chipGroup(
      'pn-tags-label',
      `Tags (up to ${MAX_TAGS})`,
      chips(Object.keys(TAGS), tags, MAX_TAGS, () => {
        tagsTouched = true;
      }),
    ),
    h('div', { class: 'field-label' }, 'Finish these sentences (skip any)'),
    ...promptRows,
    h('label', { for: 'pn-comment' }, 'Your review (edit freely)'),
    comment,
    counter,
    h('div', { class: 'footer' }, fillBtn, status),
  );

  const fabLabel = `✏️ Review ${prof.name}`;
  const fab = h('button', { type: 'button', class: 'btn btn-primary fab', onclick: () => (submitted ? cleanup() : restore()) }, fabLabel);
  const minimize = () => panel.replaceWith(fab);
  const restore = () => fab.replaceWith(panel);

  const showSubmitted = (confirmation?: string) => {
    if (confirmation && fab.isConnected) {
      fab.textContent = confirmation;
      fab.className = 'btn btn-tracked fab';
      fab.setAttribute('role', 'status');
    } else {
      if (fab.isConnected) restore();
      panel.replaceChildren(
        h(
          'div',
          { class: 'head' },
          titleBlock(),
          h('button', { type: 'button', class: 'x', title: 'Close', 'aria-label': 'Close', onclick: () => cleanup() }, '×'),
        ),
        confirmation
          ? h('div', { class: 'ok', role: 'status' }, confirmation)
          : h('div', { class: 'err', role: 'alert' }, REMINDER_WARNING),
      );
    }
    if (confirmation) removeTimer = setTimeout(() => cleanup(), SUBMIT_DISMISS_MS);
  };

  const one = <T>(s: Set<T>) => [...s][0];

  fillBtn.addEventListener('click', async () => {
    const draft: ReviewDraft = {
      course: courseInput.value.trim() || undefined,
      online: onlineTouched ? online.checked : undefined,
      quality: quality.size ? Number(one(quality)) : undefined,
      difficulty: difficulty.size ? Number(one(difficulty)) : undefined,
      wouldTakeAgain: one(again),
      forCredit: one(credit),
      textbooks: one(books),
      attendance: one(attend),
      grade: grade.value || undefined,
      tags: [...tags],
      syncTags: tagsTouched || tags.size > 0,
      comment: commentTouched ? comment.value : undefined,
    };
    fillBtn.disabled = true;
    status.replaceChildren();
    fab.textContent = fabLabel;
    let problem = '';
    try {
      const missed = await fillForm(document, draft);
      // A later fill should preserve edits made directly on RMP since this one.
      if (draft.comment === comment.value && !missed.includes('comment')) commentTouched = false;
      if (draft.online === online.checked && !missed.includes('online course')) onlineTouched = false;
      if (missed.length) {
        problem = `Some fields couldn't be filled. Please set these by hand: ${missed.join(', ')}. Then click Submit Rating on the page.`;
      }
    } catch (e) {
      console.warn('[ProfNudge]', e);
      problem = 'Something went wrong while filling the form. Try again, or fill in the rest by hand.';
    } finally {
      fillBtn.disabled = false;
    }
    if (ac.signal.aborted || submitted) return;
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
  document.addEventListener(
    'click',
    async (e) => {
      if (submitted) return;
      if (!host.isConnected) {
        cleanup();
        return;
      }
      const btn = findSubmitButton(document);
      if (!btn || !(e.target instanceof Node) || !btn.contains(e.target)) return;
      submitWaitAc?.abort();
      const waitAc = new AbortController();
      submitWaitAc = waitAc;
      if (!(await waitForSubmitSuccess(document, undefined, waitAc.signal))) return;
      if (ac.signal.aborted || waitAc.signal.aborted || submitted) return;
      submitted = true;
      let confirmation: string | undefined;
      try {
        const reply = await send({ type: 'markDone', rmpId: prof.rmpId, termKey: prof.termKey });
        if (reply.ok && reply.state.professors.some((p) =>
          p.rmpId === prof.rmpId && p.termKey === prof.termKey && p.status === 'done'
        )) {
          confirmation = reply.notice?.kind === 'offline' ? '✓ Marked as reviewed on this device.' : SUBMITTED_TEXT;
        }
      } catch (err) {
        console.warn('[ProfNudge]', err);
      }
      if (ac.signal.aborted || !host.isConnected) return;
      showSubmitted(confirmation);
    },
    { capture: true, signal: ac.signal },
  );

  root.append(panel);
}
