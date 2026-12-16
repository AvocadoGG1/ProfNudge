import { describe, expect, it } from 'vitest';
import { type NudgeDeps, type NudgeRow, runNudges } from '../../supabase/functions/_shared/nudges.ts';
import { isDue } from '../../supabase/functions/_shared/schedule.ts';

const TODAY = '2026-12-15';

const row = (n: number, over: Partial<NudgeRow> = {}): NudgeRow => ({
  id: `p${String(n).padStart(5, '0')}`,
  user_id: `u${n}`,
  rmp_id: n,
  name: `Prof ${n}`,
  school: 'CSUN',
  nudges_sent: 0,
  last_nudged_at: null,
  terms: { label: 'Fall 2026', end_date: TODAY },
  ...over,
});

/** Fake backend whose replies are capped at 1000 rows, like PostgREST's. */
function setup(rows: NudgeRow[], over: Partial<NudgeDeps> = {}) {
  const db = new Map(rows.map((r) => [r.id, { ...r }]));
  const sent: { to: string; ids: string[]; key: string }[] = [];
  const deps: NudgeDeps = {
    loadWaiting: async (after) => [...db.values()].filter((r) => !after || r.id > after).slice(0, 1000).map((r) => ({ ...r })),
    unsubscribed: async () => [],
    emailOf: async (id) => `${id}@x.edu`,
    claim: async (r, at) => {
      const cur = db.get(r.id)!;
      if (cur.nudges_sent !== r.nudges_sent) return false;
      Object.assign(cur, { nudges_sent: r.nudges_sent + 1, last_nudged_at: at });
      return true;
    },
    release: async (r) => {
      Object.assign(db.get(r.id)!, { nudges_sent: r.nudges_sent, last_nudged_at: r.last_nudged_at });
    },
    compose: async (_user, to, list) => JSON.stringify({ to, ids: list.map((r) => r.id) }),
    post: async (body, key) => {
      sent.push({ ...JSON.parse(body), key });
      return 200;
    },
    sleep: async () => {},
    ...over,
  };
  return { db, sent, deps, run: () => runNudges(deps, TODAY) };
}

describe('isDue with values no real row should have', () => {
  it('is never due and never throws', () => {
    expect(isDue('2026-12-01', -1, null, TODAY)).toBe(false);
    expect(isDue('-infinity', 0, null, TODAY)).toBe(false);
    expect(isDue('2026-12-01', 1, '-infinity', TODAY)).toBe(false);
  });
});

describe('runNudges', () => {
  it('sends one email per student, and nothing on a second run', async () => {
    const t = setup([row(1), row(2, { user_id: 'u1' }), row(3)]);
    expect(await t.run()).toEqual({ due: 3, emailsSent: 2, deferred: 0, failures: [] });
    expect(t.sent.map((s) => s.ids)).toEqual([['p00001', 'p00002'], ['p00003']]);
    expect((await t.run()).emailsSent).toBe(0);
  });

  it('is not stopped by a bad row', async () => {
    const t = setup([row(1, { nudges_sent: -1 }), row(2, { terms: { label: '', end_date: '-infinity' } }), row(3)]);
    expect((await t.run()).emailsSent).toBe(1);
  });

  it('reads past 1000 rows and checks every due student for an unsubscribe', async () => {
    const t = setup(Array.from({ length: 2500 }, (_, i) => row(i)), {
      unsubscribed: async (ids) => {
        expect(ids.length).toBeLessThanOrEqual(100);
        return ids.filter((id) => id !== 'u2499');
      },
    });
    expect(await t.run()).toMatchObject({ due: 2500, emailsSent: 1 });
    expect(t.sent[0]!.to).toBe('u2499@x.edu');
  });

  it('emails nobody if the unsubscribe lookup fails', async () => {
    const t = setup([row(1)], { unsubscribed: async () => { throw new Error('down'); } });
    await expect(t.run()).rejects.toThrow('down');
    expect(t.sent).toEqual([]);
  });

  it('carries on after one student fails', async () => {
    const t = setup([row(1), row(2)], {
      emailOf: async (id) => {
        if (id === 'u1') throw new Error('lookup failed');
        return 'ok@x.edu';
      },
    });
    expect(await t.run()).toMatchObject({ emailsSent: 1, failures: ['u1: lookup failed'] });
    expect(t.db.get('p00001')!.nudges_sent).toBe(0);
  });

  it('leaves out a row another run already claimed', async () => {
    const t = setup([row(1), row(2, { user_id: 'u1' })]);
    const claim = t.deps.claim;
    t.deps.claim = async (r, at) => r.id !== 'p00001' && claim(r, at);
    await t.run();
    expect(t.sent.map((s) => s.ids)).toEqual([['p00002']]);
  });

  it('releases the claim when the provider rejects the email', async () => {
    const t = setup([row(1)], { post: async () => 422 });
    expect(await t.run()).toMatchObject({ emailsSent: 0, failures: ['u1: rejected, HTTP 422'] });
    expect(t.db.get('p00001')).toMatchObject({ nudges_sent: 0, last_nudged_at: null });
  });

  it('releases the claim when the email cannot be composed', async () => {
    const t = setup([row(1)], { compose: async () => { throw new Error('no secret'); } });
    await t.run();
    expect(t.db.get('p00001')!.nudges_sent).toBe(0);
  });

  it('retries a lost reply with the same key', async () => {
    const keys: string[] = [];
    const t = setup([row(1)], {
      post: async (_body, key) => {
        keys.push(key);
        if (keys.length === 1) throw new Error('timed out');
        return 200;
      },
    });
    expect((await t.run()).emailsSent).toBe(1);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(1);
  });

  it('keeps the claim when it cannot tell whether the email went out', async () => {
    const t = setup([row(1)], { post: async () => { throw new Error('timed out'); } });
    expect((await t.run()).failures).toEqual(['u1: unknown, timed out']);
    expect(t.db.get('p00001')!.nudges_sent).toBe(1);
  });

  it('retries when rate limited', async () => {
    const replies = [429, 200];
    const t = setup([row(1)], { post: async () => replies.shift()! });
    expect((await t.run()).emailsSent).toBe(1);
  });

  it('leaves the rest for tomorrow when time runs out', async () => {
    let time = Date.parse(`${TODAY}T16:00:00Z`);
    const t = setup([row(1), row(2)], { now: () => time, post: async () => { time += 200_000; return 200; } });
    expect(await t.run()).toMatchObject({ emailsSent: 1, deferred: 1 });
    expect(t.db.get('p00002')!.nudges_sent).toBe(0);
  });
});
