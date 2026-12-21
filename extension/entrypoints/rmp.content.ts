import { unmountReviewPanel } from '@/lib/review-ui';
import { createRmpRouter } from '@/lib/rmp-route';
import { unmountTrackButton } from '@/lib/track-ui';

export default defineContentScript({
  matches: ['https://www.ratemyprofessors.com/*'],
  runAt: 'document_idle',
  main(ctx) {
    // RMP renders client-side: retry as the DOM fills in, and on SPA navigation.
    // Debounced, since React re-renders (e.g. every keystroke in the form) fire many mutations.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void route(), 250);
    };
    const route = createRmpRouter({ schedule });

    const obs = new MutationObserver(schedule);
    obs.observe(document.body, { childList: true, subtree: true });
    ctx.onInvalidated(() => {
      clearTimeout(timer);
      obs.disconnect();
      unmountReviewPanel();
      unmountTrackButton();
    });
    ctx.addEventListener(window, 'wxt:locationchange', () => void route());
    void route();
  },
});
