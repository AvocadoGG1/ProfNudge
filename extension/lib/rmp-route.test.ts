// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { send } from './messaging';
import { REVIEW_HOST_ID, unmountReviewPanel } from './review-ui';
import { createRmpRouter, pickWaitingProfessor } from './rmp-route';
import { unmountTrackButton } from './track-ui';
import type { AppState, Term, TrackedProfessor } from './types';

vi.mock('./messaging', () => ({ send: vi.fn() }));
const sendMock = vi.mocked(send);

const spring26: Term = { key: 'spring-2026', label: 'Spring 2026', endDate: '2026-05-15' };
const fall26: Term = { key: 'fall-2026', label: 'Fall 2026', endDate: '2026-12-15' };
const spring27: Term = { key: 'spring-2027', label: 'Spring 2027', endDate: '2027-05-15' };

const tracked = (rmpId: number, termKey: string, status: TrackedProfessor['status'] = 'waiting'): TrackedProfessor => ({
  rmpId,
  name: `Prof ${rmpId}`,
  school: 'Test State',
  termKey,
  status,
  nudgesSent: 0,
  synced: true,
});

const makeState = (professors: TrackedProfessor[], terms: Term[]): AppState => ({
  email: 'student@example.edu',
  pendingEmail: null,
  professors,
  terms,
  school: null,
  courses: {},
});

afterEach(() => {
  unmountReviewPanel();
  unmountTrackButton();
  sendMock.mockReset();
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('pickWaitingProfessor', () => {
  it('prefers an ended waiting term over a future waiting term regardless of order', () => {
    const picked = pickWaitingProfessor(
      [tracked(7, spring27.key), tracked(7, fall26.key)],
      [fall26, spring27],
      7,
      '2026-12-18',
    );
    expect(picked).toEqual({ prof: tracked(7, fall26.key), term: fall26 });
  });

  it('picks the earliest ended waiting term when multiple terms have ended', () => {
    const picked = pickWaitingProfessor(
      [tracked(7, fall26.key), tracked(7, spring26.key), tracked(7, spring27.key)],
      [spring26, fall26, spring27],
      7,
      '2026-12-18',
    );
    expect(picked).toEqual({ prof: tracked(7, spring26.key), term: spring26 });
  });

  it('picks the earliest waiting term by endDate when none have ended yet', () => {
    const picked = pickWaitingProfessor(
      [tracked(7, spring27.key), tracked(7, fall26.key)],
      [spring27, fall26],
      7,
      '2026-10-01',
    );
    expect(picked).toEqual({ prof: tracked(7, fall26.key), term: fall26 });
  });

  it('falls back deterministically when a term endDate is missing', () => {
    const pickedWithKnown = pickWaitingProfessor(
      [tracked(7, 'mystery-term'), tracked(7, spring27.key)],
      [spring27],
      7,
      '2026-10-01',
    );
    expect(pickedWithKnown?.prof.termKey).toBe(spring27.key);

    const pickedUnknowns = pickWaitingProfessor(
      [tracked(7, 'z-term'), tracked(7, 'a-term')],
      [],
      7,
      '2026-10-01',
    );
    expect(pickedUnknowns?.prof.termKey).toBe('a-term');
  });

  it('skips done and skipped rows', () => {
    const picked = pickWaitingProfessor(
      [tracked(7, fall26.key, 'done'), tracked(7, spring27.key, 'waiting')],
      [fall26, spring27],
      7,
      '2026-12-18',
    );
    expect(picked?.prof.termKey).toBe(spring27.key);

    const none = pickWaitingProfessor(
      [tracked(7, fall26.key, 'done'), tracked(7, spring27.key, 'skipped')],
      [fall26, spring27],
      7,
      '2026-12-18',
    );
    expect(none).toBeNull();
  });
});

describe('createRmpRouter', () => {
  function mountFakeReview(prof: TrackedProfessor) {
    const el = document.createElement('div');
    el.id = REVIEW_HOST_ID;
    el.dataset.rmpId = String(prof.rmpId);
    el.dataset.termKey = prof.termKey;
    document.body.append(el);
  }

  it('picks the ended term on the add-rating page and removes #profnudge-review when navigating to /professor/<id>', async () => {
    let path = '/add/professor-rating/7';
    const mountTrack = vi.fn(async () => {});
    const mountReview = vi.fn(async (prof: TrackedProfessor) => mountFakeReview(prof));
    const unmountReview = vi.fn(() => document.getElementById(REVIEW_HOST_ID)?.remove());
    const sync = vi.fn(async () => ({ ok: true as const, state: makeState([], []) }));
    const getFreshState = vi.fn(async () => ({
      ok: true as const,
      state: makeState([tracked(7, spring27.key), tracked(7, fall26.key)], [fall26, spring27]),
    }));

    const route = createRmpRouter({
      getPath: () => path,
      sync,
      getFreshState,
      mountTrack,
      mountReview,
      unmountReview,
      checkAddRatingForm: () => true,
      now: () => new Date(2026, 11, 18), // 2026-12-18: Fall 2026 ended, Spring 2027 future
    });

    await route();
    expect(mountReview).toHaveBeenCalledWith(tracked(7, fall26.key), 'Fall 2026');
    expect(document.getElementById(REVIEW_HOST_ID)).not.toBeNull();

    // Navigating to the professor page removes #profnudge-review and mounts the track button.
    path = '/professor/7';
    await route();
    expect(unmountReview).toHaveBeenCalled();
    expect(document.getElementById(REVIEW_HOST_ID)).toBeNull();
    expect(mountTrack).toHaveBeenCalledWith(7);
  });

  it('removes #profnudge-review when navigating to a non-professor route or another untracked add-rating route', async () => {
    let path = '/add/professor-rating/7';
    mountFakeReview(tracked(7, fall26.key));

    const unmountReview = vi.fn(() => document.getElementById(REVIEW_HOST_ID)?.remove());
    const route = createRmpRouter({
      getPath: () => path,
      sync: vi.fn(async () => ({ ok: true as const, state: makeState([], []) })),
      getFreshState: vi.fn(async () => ({ ok: true as const, state: makeState([], []) })),
      mountTrack: vi.fn(async () => {}),
      mountReview: vi.fn(async () => {}),
      unmountReview,
      checkAddRatingForm: () => true,
    });

    // Moving to another professor's add-rating page removes the previous professor's review panel.
    path = '/add/professor-rating/8';
    await route();
    expect(unmountReview).toHaveBeenCalledTimes(1);
    expect(document.getElementById(REVIEW_HOST_ID)).toBeNull();

    // Moving to a non-professor route also removes #profnudge-review.
    mountFakeReview(tracked(8, fall26.key));
    path = '/school/157';
    await route();
    expect(document.getElementById(REVIEW_HOST_ID)).toBeNull();
  });

  it('does not mount the review panel if the user leaves while freshState is in flight', async () => {
    let path = '/add/professor-rating/7';
    let release!: () => void;
    const schedule = vi.fn();
    const mountReview = vi.fn(async () => {});
    const route = createRmpRouter({
      getPath: () => path,
      sync: vi.fn(async () => ({ ok: true as const, state: makeState([], []) })),
      getFreshState: () =>
        new Promise((resolve) => {
          release = () => resolve({ ok: true as const, state: makeState([tracked(7, fall26.key)], [fall26]) });
        }),
      mountTrack: vi.fn(async () => {}),
      mountReview,
      unmountReview: vi.fn(),
      checkAddRatingForm: () => true,
      schedule,
    });

    const pending = route();
    path = '/professor/7';
    release();
    await pending;

    expect(mountReview).not.toHaveBeenCalled();
    expect(schedule).toHaveBeenCalledOnce();
  });

  it('updates the mounted Track button when background sync resolves on /professor/<id> without disturbing an open dialog', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 9, 1) });
    document.body.innerHTML = `
      <div class="NameTitle__Wrapper-x"><div class="NameTitle__Name-x">Ada Lovelace</div></div>
      <a href="/school/157">Test State</a>`;

    const initial = makeState([tracked(7, fall26.key, 'waiting')], [fall26]);
    const synced = makeState([tracked(7, fall26.key, 'done')], [fall26]);
    sendMock.mockResolvedValueOnce({ ok: true, state: initial });

    let releaseSync!: (state: AppState) => void;
    const sync = vi.fn(
      () =>
        new Promise<{ ok: true; state: AppState }>((resolve) => {
          releaseSync = (state) => resolve({ ok: true, state });
        }),
    );

    const route = createRmpRouter({
      getPath: () => '/professor/7',
      sync,
      unmountReview: vi.fn(),
    });

    await route();
    const shadow = document.getElementById('profnudge-track')!.shadowRoot!;
    expect([...shadow.querySelectorAll('.wrap span')].map((el) => el.textContent)).toEqual(['✓ Tracked for Fall 2026']);

    // Open the Track dialog before background sync completes.
    shadow.querySelector<HTMLButtonElement>('.wrap button')!.click();
    const backdrop = shadow.querySelector('.backdrop');
    expect(backdrop).not.toBeNull();

    releaseSync(synced);
    await vi.waitFor(() =>
      expect([...shadow.querySelectorAll('.wrap span')].map((el) => el.textContent)).toEqual(['✓ Reviewed for Fall 2026']),
    );
    expect(shadow.querySelector('.backdrop')).toBe(backdrop);
  });

  it('ignores stale background sync results after navigating away from /professor/<id>', async () => {
    let path = '/professor/7';
    let releaseFirstSync!: () => void;
    const updateTrack = vi.fn();
    const sync = vi.fn(
      () =>
        new Promise<{ ok: true; state: AppState }>((resolve) => {
          releaseFirstSync = () => resolve({ ok: true, state: makeState([tracked(7, fall26.key, 'done')], [fall26]) });
        }),
    );

    const route = createRmpRouter({
      getPath: () => path,
      sync,
      mountTrack: vi.fn(async () => {}),
      updateTrack,
      unmountReview: vi.fn(),
    });

    await route();
    path = '/professor/8';
    releaseFirstSync();
    await Promise.resolve();
    await Promise.resolve();

    expect(updateTrack).not.toHaveBeenCalled();
  });
});
