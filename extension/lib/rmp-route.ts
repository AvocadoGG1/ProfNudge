import { send, type Reply } from './messaging';
import { mountReviewPanel, REVIEW_HOST_ID, unmountReviewPanel } from './review-ui';
import { isAddRatingForm, professorIdFromPath } from './rmp';
import { mountTrackButton, unmountTrackButton, updateTrackButton } from './track-ui';
import type { AppState, Term, TrackedProfessor } from './types';

/** Professor pages refresh local state in the background, at most this often. */
export const SYNC_EVERY_MS = 10 * 60_000;
/** How long the add-rating page waits for the server before trusting local state. */
export const SYNC_WAIT_MS = 4000;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function localIsoDate(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Pick one waiting term for the review panel:
 * prefer the earliest waiting term whose end date has passed (endDate <= today);
 * otherwise pick the earliest waiting term by end date (deterministic fallback by termKey).
 */
export function pickWaitingProfessor(
  professors: readonly TrackedProfessor[],
  terms: readonly Term[],
  rmpId: number,
  today = localIsoDate(),
): { prof: TrackedProfessor; term?: Term } | null {
  const byKey = new Map(terms.map((t) => [t.key, t]));
  const waiting = professors
    .filter((p) => p.rmpId === rmpId && p.status === 'waiting')
    .map((prof) => {
      const term = byKey.get(prof.termKey);
      const endDate = term?.endDate && ISO_DATE.test(term.endDate) ? term.endDate : null;
      return { prof, term, endDate };
    });
  if (!waiting.length) return null;

  const compare = (
    a: { prof: TrackedProfessor; endDate: string | null },
    b: { prof: TrackedProfessor; endDate: string | null },
  ) => {
    if (a.endDate && b.endDate && a.endDate !== b.endDate) return a.endDate < b.endDate ? -1 : 1;
    if (a.endDate && !b.endDate) return -1;
    if (!a.endDate && b.endDate) return 1;
    return a.prof.termKey < b.prof.termKey ? -1 : a.prof.termKey > b.prof.termKey ? 1 : 0;
  };

  const ended = waiting.filter((w) => w.endDate !== null && w.endDate <= today).sort(compare);
  const picked = ended[0] ?? waiting.sort(compare)[0]!;
  return { prof: picked.prof, term: picked.term };
}

/** State after a sync (it knows email Done/Skip clicks), or local state if the server is slow or unreachable. */
export function freshState(): Promise<Reply> {
  const local = new Promise<void>((resolve) => setTimeout(resolve, SYNC_WAIT_MS)).then(() => send({ type: 'getState' }));
  return Promise.race([send({ type: 'sync' }), local]);
}

export interface RmpRouterDeps {
  doc?: Document;
  getPath?: () => string;
  sync?: (maxAgeMs?: number) => Promise<Reply>;
  getFreshState?: () => Promise<Reply>;
  mountTrack?: (rmpId: number) => Promise<void>;
  updateTrack?: (rmpId: number, state: AppState) => void;
  unmountTrack?: () => void;
  mountReview?: (prof: TrackedProfessor, termLabel?: string) => Promise<void>;
  unmountReview?: () => void;
  checkAddRatingForm?: (doc: Document) => boolean;
  schedule?: () => void;
  now?: () => Date;
}

export function createRmpRouter(deps: RmpRouterDeps = {}) {
  const doc = deps.doc ?? document;
  const getPath = deps.getPath ?? (() => location.pathname);
  const sync = deps.sync ?? ((maxAgeMs?: number) => send({ type: 'sync', maxAgeMs }));
  const getFreshState = deps.getFreshState ?? freshState;
  const mountTrack = deps.mountTrack ?? mountTrackButton;
  const updateTrack = deps.updateTrack ?? updateTrackButton;
  const unmountTrack = deps.unmountTrack ?? (() => unmountTrackButton(doc));
  const mountReview = deps.mountReview ?? mountReviewPanel;
  const unmountReview = deps.unmountReview ?? unmountReviewPanel;
  const checkAddRatingForm = deps.checkAddRatingForm ?? isAddRatingForm;
  const schedule = deps.schedule ?? (() => {});
  const now = deps.now ?? (() => new Date());

  let busy = false;
  // Path already synced (professor page) or looked up (add-rating page), so each page asks once.
  let checkedPath: string | null = null;
  let syncSeq = 0;

  return async function route() {
    if (busy) return;
    busy = true;
    const path = getPath();
    try {
      const id = professorIdFromPath(path);
      const isAddRating = id !== null && path.startsWith('/add/professor-rating/');
      if (!isAddRating) unmountReview();

      if (id === null) {
        unmountTrack();
        checkedPath = null;
        syncSeq += 1;
        return;
      }
      if (path.startsWith('/professor/')) {
        await mountTrack(id);
        if (getPath() !== path) return;
        if (checkedPath !== path) {
          checkedPath = path;
          const seq = ++syncSeq;
          void sync(SYNC_EVERY_MS)
            .then((r) => {
              if (seq !== syncSeq || getPath() !== path || !r.state) return;
              updateTrack(id, r.state);
            })
            .catch(() => {});
        }
        return;
      }
      unmountTrack();
      syncSeq += 1;
      const existingReview = doc.getElementById(REVIEW_HOST_ID);
      if (existingReview && existingReview.dataset.rmpId !== String(id)) {
        unmountReview();
      }
      if (checkedPath !== path && checkAddRatingForm(doc)) {
        checkedPath = path;
        const r = await getFreshState();
        if (getPath() !== path) return;
        const picked = r.state ? pickWaitingProfessor(r.state.professors, r.state.terms, id, localIsoDate(now())) : null;
        if (picked) await mountReview(picked.prof, picked.term?.label);
      }
    } finally {
      busy = false;
      if (getPath() !== path) schedule(); // navigated while we were busy
    }
  };
}
