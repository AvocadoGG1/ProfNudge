import { send } from '@/lib/messaging';
import { isAddRatingForm, professorIdFromPath } from '@/lib/rmp';
import { mountReviewPanel } from '@/lib/review-ui';
import { mountTrackButton } from '@/lib/track-ui';

/** Professor pages refresh local state in the background, at most this often. */
const SYNC_EVERY_MS = 10 * 60_000;
/** How long the add-rating page waits for the server before trusting local state. */
const SYNC_WAIT_MS = 4000;

/** State after a sync (it knows email Done/Skip clicks), or local state if the server is slow or unreachable. */
function freshState() {
  const local = new Promise<void>((resolve) => setTimeout(resolve, SYNC_WAIT_MS)).then(() => send({ type: 'getState' }));
  return Promise.race([send({ type: 'sync' }), local]);
}

export default defineContentScript({
  matches: ['https://www.ratemyprofessors.com/*'],
  runAt: 'document_idle',
  main(ctx) {
    let busy = false;
    // Path already synced (professor page) or looked up (add-rating page), so each page asks once.
    let checkedPath: string | null = null;

    const route = async () => {
      if (busy) return;
      busy = true;
      const path = location.pathname;
      try {
        const id = professorIdFromPath(path);
        if (id === null) {
          document.getElementById('profnudge-track')?.remove();
          document.getElementById('profnudge-review')?.remove();
          checkedPath = null;
          return;
        }
        if (path.startsWith('/professor/')) {
          await mountTrackButton(id);
          if (checkedPath !== path) {
            checkedPath = path;
            void send({ type: 'sync', maxAgeMs: SYNC_EVERY_MS }).catch(() => {});
          }
        } else if (checkedPath !== path && isAddRatingForm(document)) {
          checkedPath = path;
          const r = await freshState();
          if (location.pathname !== path) return;
          const prof = r.state?.professors.find((p) => p.rmpId === id && p.status === 'waiting');
          if (prof) await mountReviewPanel(prof);
        }
      } finally {
        busy = false;
        if (location.pathname !== path) schedule(); // navigated while we were busy
      }
    };

    // RMP renders client-side: retry as the DOM fills in, and on SPA navigation.
    // Debounced, since React re-renders (e.g. every keystroke in the form) fire many mutations.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void route(), 250);
    };
    ctx.onInvalidated(() => clearTimeout(timer));
    const obs = new MutationObserver(schedule);
    obs.observe(document.body, { childList: true, subtree: true });
    ctx.onInvalidated(() => obs.disconnect());
    ctx.addEventListener(window, 'wxt:locationchange', () => void route());
    void route();
  },
});
