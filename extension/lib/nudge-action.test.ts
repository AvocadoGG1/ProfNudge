import { describe, expect, it } from 'vitest';
import {
  type ActionDeps,
  applyAction,
  ERROR_MESSAGE,
  MESSAGES,
  NOOP_MESSAGES,
  type TrackedStatus,
} from '../../supabase/functions/_shared/nudge-action.ts';

function actionDeps(initial: Record<string, TrackedStatus> = {}, over: Partial<ActionDeps> = {}) {
  const rows = new Map<string, TrackedStatus>(Object.entries(initial));
  const unsubbed = new Set<string>();
  const deps: ActionDeps = {
    async unsubscribe(userId) {
      unsubbed.add(userId);
      return { error: null };
    },
    async updateWaitingStatus(id, status) {
      if (rows.get(id) !== 'waiting') return { updated: false, error: null };
      rows.set(id, status);
      return { updated: true, error: null };
    },
    async getRowStatus(id) {
      return { status: rows.get(id) ?? null, error: null };
    },
    ...over,
  };
  return { rows, unsubbed, deps };
}

describe('applyAction', () => {
  it('updates a waiting professor for done and skip', async () => {
    const a = actionDeps({ p1: 'waiting', p2: 'waiting' });
    expect(await applyAction(a.deps, 'done', 'p1')).toEqual({ status: 200, ok: true, message: MESSAGES.done });
    expect(await applyAction(a.deps, 'skip', 'p2')).toEqual({ status: 200, ok: true, message: MESSAGES.skip });
    expect(a.rows.get('p1')).toBe('done');
    expect(a.rows.get('p2')).toBe('skipped');
  });

  it('reports an accurate no-op message when the professor is already done or skipped', async () => {
    const a = actionDeps({ p1: 'done', p2: 'skipped' });
    expect(await applyAction(a.deps, 'done', 'p1')).toEqual({ status: 200, ok: true, message: NOOP_MESSAGES.done });
    expect(await applyAction(a.deps, 'skip', 'p1')).toEqual({ status: 200, ok: true, message: NOOP_MESSAGES.done });
    expect(await applyAction(a.deps, 'skip', 'p2')).toEqual({ status: 200, ok: true, message: NOOP_MESSAGES.skipped });
    expect(await applyAction(a.deps, 'done', 'p2')).toEqual({ status: 200, ok: true, message: NOOP_MESSAGES.skipped });
  });

  it('reports an accurate no-op message when the professor is no longer tracked or account was deleted', async () => {
    const a = actionDeps({});
    expect(await applyAction(a.deps, 'done', 'gone')).toEqual({ status: 200, ok: true, message: NOOP_MESSAGES.missing });
    expect(await applyAction(a.deps, 'skip', 'gone')).toEqual({ status: 200, ok: true, message: NOOP_MESSAGES.missing });
  });

  it('treats unsubscribe after account deletion (FK 23503) as a 200 success', async () => {
    const a = actionDeps({}, {
      unsubscribe: async () => ({ error: { code: '23503', message: 'violates foreign key constraint' } }),
    });
    expect(await applyAction(a.deps, 'unsub', 'deleted-user')).toEqual({
      status: 200,
      ok: true,
      message: MESSAGES.unsub,
    });
  });

  it('returns 500 for unexpected database errors', async () => {
    const unsubErr = actionDeps({}, { unsubscribe: async () => ({ error: { code: '08006', message: 'conn lost' } }) });
    expect(await applyAction(unsubErr.deps, 'unsub', 'u1')).toEqual({
      status: 500,
      ok: false,
      message: ERROR_MESSAGE,
    });

    const updateErr = actionDeps({}, {
      updateWaitingStatus: async () => ({ updated: false, error: { code: '57014', message: 'timeout' } }),
    });
    expect(await applyAction(updateErr.deps, 'done', 'p1')).toEqual({
      status: 500,
      ok: false,
      message: ERROR_MESSAGE,
    });

    const lookupErr = actionDeps({}, {
      getRowStatus: async () => ({ status: null, error: { code: '57014', message: 'timeout' } }),
    });
    expect(await applyAction(lookupErr.deps, 'skip', 'p1')).toEqual({
      status: 500,
      ok: false,
      message: ERROR_MESSAGE,
    });
  });
});
