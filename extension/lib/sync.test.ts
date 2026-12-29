import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore, type Deps, type Local, type StateMsg } from './sync';
import {
  ApiError,
  friendlyErrorMessage,
  friendlyRejectionMessage,
  isPermanentRejection,
  NETWORK_ERROR_MESSAGE,
  OFFLINE_SYNC_NOTICE,
} from './sync-errors';
import type { Status, Term, TrackedProfessor } from './types';

const fall: Term = { key: 'fall-2026', label: 'Fall 2026', endDate: '2026-12-15' };
const spring: Term = { key: 'spring-2027', label: 'Spring 2027', endDate: '2027-05-15' };
const ada = { rmpId: 1, name: 'Ada', school: 'Test State' };
const bob = { rmpId: 2, name: 'Bob', school: 'Test State' };
const prof = (p: typeof ada, status: Status = 'waiting', synced = true): TrackedProfessor =>
  ({ ...p, termKey: fall.key, status, nudgesSent: 0, synced });
const track = (p: typeof ada, endDate = fall.endDate, term: Term = fall): StateMsg =>
  ({ type: 'track', prof: p, term: { ...term, endDate } });
const done = (p: typeof ada, termKey = fall.key): StateMsg => ({ type: 'markDone', rmpId: p.rmpId, termKey });
const untrack = (p: typeof ada): StateMsg => ({ type: 'untrack', rmpId: p.rmpId, termKey: fall.key });
const setEnd = (endDate: string): StateMsg => ({ type: 'setTermEnd', termKey: fall.key, endDate });

/** In-memory server (with the real constraints) and browser storage. */
function setup() {
  const db: Record<string, { terms: Map<string, Term>; profs: Map<string, TrackedProfessor>; unsubscribed: boolean }> = {};
  const account = (id: string) => (db[id] ??= { terms: new Map(), profs: new Map(), unsubscribed: false });
  let stored: unknown;
  const env = { user: null as string | null, offline: false, expired: false, db: account };
  const session = () => (env.user ? { id: env.user, email: `${env.user}@x.edu` } : null);
  const call = <A extends unknown[]>(run: (...args: A) => void) =>
    vi.fn(async (...args: A) => {
      if (env.offline) throw new Error('Failed to fetch');
      run(...args);
    });

  const api = {
    storedUser: async () => session(),
    currentUser: vi.fn(async () => (env.expired ? null : session())),
    sendCode: call((_email: string) => {}),
    verifyCode: call((email: string, _code: string) => void (env.user = email.split('@')[0]!)),
    signOut: async () => void (env.user = null),
    deleteAccount: call(() => {
      delete db[env.user!];
      env.user = null;
    }),
    upsertTerm: call((id: string, t: Term) => void account(id).terms.set(t.key, { ...t })),
    insertTerm: call((id: string, t: Term) => {
      if (!account(id).terms.has(t.key)) account(id).terms.set(t.key, { ...t });
    }),
    insertProfessor: call((id: string, p: TrackedProfessor) => {
      if (!account(id).terms.has(p.termKey)) throw new Error('violates foreign key constraint');
      const key = `${p.rmpId}|${p.termKey}`;
      if (!account(id).profs.has(key)) account(id).profs.set(key, { ...p, synced: true });
    }),
    deleteProfessor: call((id: string, rmpId: number, termKey: string) => void account(id).profs.delete(`${rmpId}|${termKey}`)),
    markDoneRemote: call((id: string, rmpId: number, termKey: string) => {
      const p = account(id).profs.get(`${rmpId}|${termKey}`);
      if (p?.status === 'waiting') p.status = 'done';
    }),
    setUnsubscribed: call((id: string, unsubscribed: boolean) => void (account(id).unsubscribed = unsubscribed)),
    fetchRemote: vi.fn(async (): Promise<{ terms: Term[]; professors: TrackedProfessor[]; unsubscribed?: boolean }> => {
      if (env.offline) throw new Error('Failed to fetch');
      const { terms, profs, unsubscribed } = account(env.user!);
      return structuredClone({ terms: [...terms.values()], professors: [...profs.values()], unsubscribed });
    }),
  } satisfies Deps['api'];

  const store = createStore({
    api,
    storage: {
      load: async () => structuredClone(stored) as Partial<Local> | undefined,
      save: async (s) => void (stored = structuredClone(s)),
    },
  });
  return {
    env,
    api,
    store,
    local: () => stored as Local,
    setStored: (s: unknown) => void (stored = s),
    seed(id: string, p: TrackedProfessor, term = fall) {
      account(id).terms.set(term.key, { ...term });
      account(id).profs.set(`${p.rmpId}|${p.termKey}`, { ...p });
    },
    send: (msg: StateMsg) => store.handle(msg),
    /** Change something the server can't be told about right now. */
    async offline(...msgs: StateMsg[]) {
      env.offline = true;
      for (const m of msgs) await store.handle(m).catch(() => {});
      env.offline = false;
    },
    async signIn(id: string) {
      await store.handle({ type: 'signIn', email: `${id}@x.edu` });
      return store.handle({ type: 'verifyCode', code: '123456' });
    },
    end: (id: string) => account(id).terms.get(fall.key)?.endDate,
    status: (id: string, p: typeof ada, termKey = fall.key) => account(id).profs.get(`${p.rmpId}|${termKey}`)?.status,
    unsubscribed: (id: string) => account(id).unsubscribed,
  };
}

let t: ReturnType<typeof setup>;
beforeEach(() => {
  t = setup();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('done', () => {
  it('survives being offline and is pushed on the next sync', async () => {
    t.env.user = 'a';
    await t.send(track(ada));
    await t.offline(done(ada), { type: 'sync' });
    expect((await t.store.state()).professors[0]!.status).toBe('done');
    const r = await t.send({ type: 'sync' });
    expect(t.status('a', ada)).toBe('done');
    expect(r.state!.professors[0]!.status).toBe('done');
    expect(t.local().outbox).toEqual([]);
  });

  it('marks only the specified term done when the same professor is tracked in multiple terms', async () => {
    t.env.user = 'a';
    await t.send(track(ada, fall.endDate, fall));
    await t.send(track(ada, spring.endDate, spring));

    await t.offline(done(ada, fall.key));
    expect(t.local().outbox).toEqual([
      { type: 'done', userId: 'a', rmpId: ada.rmpId, termKey: fall.key },
    ]);
    expect((await t.store.state()).professors.map((p) => [p.termKey, p.status])).toEqual([
      [fall.key, 'done'],
      [spring.key, 'waiting'],
    ]);

    t.api.markDoneRemote.mockClear();
    const r = await t.send({ type: 'sync' });
    expect(t.api.markDoneRemote).toHaveBeenCalledTimes(1);
    expect(t.api.markDoneRemote).toHaveBeenCalledWith('a', ada.rmpId, fall.key);
    expect(t.status('a', ada, fall.key)).toBe('done');
    expect(t.status('a', ada, spring.key)).toBe('waiting');
    expect(r.state!.professors.map((p) => [p.termKey, p.status])).toEqual([
      [fall.key, 'done'],
      [spring.key, 'waiting'],
    ]);
  });

  it('survives being signed out', async () => {
    await t.signIn('a');
    await t.send(track(ada));
    await t.send({ type: 'signOut' });
    await t.send(done(ada));
    await t.signIn('a');
    expect(t.status('a', ada)).toBe('done');
  });

  it.each(['done', 'skipped'] as const)('tracking while signed out does not reset a %s row', async (status) => {
    t.seed('a', prof(ada, status));
    await t.send(track(ada));
    const r = await t.signIn('a');
    expect(t.status('a', ada)).toBe(status);
    expect(r.state!.professors[0]!.status).toBe(status);
  });

  it('tracked and reviewed while signed out beats a waiting row', async () => {
    t.seed('a', prof(ada));
    await t.send(track(ada));
    await t.send(done(ada));
    await t.signIn('a');
    expect(t.status('a', ada)).toBe('done');
  });
});

describe('term dates', () => {
  beforeEach(async () => {
    t.env.user = 'a';
    await t.send(track(ada));
  });

  it("takes the server's newer date when nothing changed locally", async () => {
    t.env.db('a').terms.get(fall.key)!.endDate = '2026-12-20';
    const r = await t.send({ type: 'sync' });
    expect(t.end('a')).toBe('2026-12-20');
    expect(r.state!.terms[0]!.endDate).toBe('2026-12-20');
  });

  it('keeps a date set offline until it is synced', async () => {
    await t.offline(setEnd('2026-12-18'), { type: 'sync' });
    expect((await t.store.state()).terms[0]!.endDate).toBe('2026-12-18');
    await t.send({ type: 'sync' });
    expect(t.end('a')).toBe('2026-12-18');
  });

  it('tracking pushes the date only if it differs from the local one', async () => {
    t.env.db('a').terms.get(fall.key)!.endDate = '2026-12-20';
    await t.send(track(bob));
    expect(t.end('a')).toBe('2026-12-20');
    await t.send(track(bob, '2026-12-22'));
    expect(t.end('a')).toBe('2026-12-22');
  });

  it('recreates a term that is clean locally but missing on the server', async () => {
    t.env.db('a').terms.clear();
    t.env.db('a').profs.clear();
    expect((await t.send(track(bob))).ok).toBe(true);
    expect(t.end('a')).toBe(fall.endDate);
    expect(t.status('a', bob)).toBe('waiting');
  });
});

it("pasting a schedule keeps the server's date for a term this device has not seen", async () => {
  t.seed('a', prof(ada), { ...fall, endDate: '2026-12-20' });
  t.env.user = 'a';
  const r = await t.send({ type: 'trackMany', profs: [{ ...bob, course: 'COMP 110' }], term: fall });
  expect(t.end('a')).toBe('2026-12-20');
  expect(r.state!.courses).toEqual({ '2|fall-2026': 'COMP 110' });
  expect(r.state!.professors).toHaveLength(2);
});

it('forgets the old course after a removal on another device, but keeps other courses', async () => {
  t.env.user = 'a';
  await t.send({ type: 'trackMany', profs: [{ ...ada, course: 'CS101' }, { ...bob, course: 'CS102' }], term: fall });
  t.env.db('a').profs.delete('1|fall-2026');
  const synced = await t.send({ type: 'sync' });
  expect(synced.state!.courses).toEqual({ '2|fall-2026': 'CS102' });
  const pasted = await t.send({ type: 'trackMany', profs: [{ ...ada, course: 'CS201' }], term: fall });
  expect(pasted.state!.courses).toEqual({ '1|fall-2026': 'CS201', '2|fall-2026': 'CS102' });
});

it('untracking while signed out deletes the server row on sign-in, and re-tracking starts over', async () => {
  t.seed('a', prof(ada, 'done'));
  await t.signIn('a');
  await t.send({ type: 'signOut' });
  await t.send(untrack(ada));
  await t.send(track(ada));
  await t.signIn('a');
  expect(t.status('a', ada)).toBe('waiting');
  await t.send(untrack(ada));
  expect(t.status('a', ada)).toBeUndefined();
});

describe('state from older versions', () => {
  const legacy = (professors: TrackedProfessor[], endDate = fall.endDate) =>
    ({ pendingEmail: null, professors, terms: [{ ...fall, endDate }], school: null, courses: {} });

  it('loads without new fields, or with nothing stored', async () => {
    expect((await t.send({ type: 'getState' })).state!.professors).toEqual([]);
    t.setStored({ professors: [prof(ada)], terms: [fall] });
    expect((await t.send({ type: 'getState' })).state).toMatchObject({ email: null, courses: {}, professors: [prof(ada)] });
  });

  it('uploads terms and professors that were never synced', async () => {
    t.setStored(legacy([prof(ada, 'waiting', false), prof(bob, 'done', false)], '2026-12-18'));
    await t.signIn('a');
    expect(t.end('a')).toBe('2026-12-18');
    expect([t.status('a', ada), t.status('a', bob)]).toEqual(['waiting', 'done']);
  });

  it('pushes a done the server missed, but not an old term date', async () => {
    t.seed('a', prof(ada), { ...fall, endDate: '2026-12-20' });
    t.setStored(legacy([prof(ada, 'done'), prof(bob, 'waiting', false)]));
    t.env.user = 'a';
    await t.send({ type: 'sync' });
    expect(t.status('a', ada)).toBe('done');
    expect(t.status('a', bob)).toBe('waiting');
    expect(t.end('a')).toBe('2026-12-20');
  });

  it('still deletes queued removals', async () => {
    t.seed('a', prof(ada));
    t.setStored({ ...legacy([]), removed: [{ rmpId: 1, termKey: fall.key }] });
    t.env.user = 'a';
    await t.send({ type: 'sync' });
    expect(t.status('a', ada)).toBeUndefined();
    expect(t.local()).not.toHaveProperty('removed');
  });
});

describe('getState and sync', () => {
  it('getState answers from local state, even while a sync hangs', async () => {
    t.env.user = 'a';
    await t.send(track(ada));
    t.api.fetchRemote.mockClear();
    let release = () => {};
    t.api.currentUser.mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve({ id: 'a', email: 'a@x.edu' }))));
    const syncing = t.send({ type: 'sync' });
    const r = await t.send({ type: 'getState' });
    expect(r.state).toMatchObject({ email: 'a@x.edu', professors: [{ rmpId: 1 }] });
    expect(t.api.fetchRemote).not.toHaveBeenCalled();
    release();
    await syncing;
  });

  it('a failed sync is quiet and returns local state', async () => {
    t.env.user = 'a';
    await t.send(track(ada));
    t.env.offline = true;
    expect(await t.send({ type: 'sync' })).toMatchObject({ ok: true, state: { professors: [{ rmpId: 1 }] } });
  });

  it('throttles background syncs only', async () => {
    t.env.user = 'a';
    await t.send({ type: 'sync', maxAgeMs: 60_000 });
    await t.send({ type: 'sync', maxAgeMs: 60_000 });
    expect(t.api.fetchRemote).toHaveBeenCalledTimes(1);
    await t.send({ type: 'sync' });
    expect(t.api.fetchRemote).toHaveBeenCalledTimes(2);
  });

  it('does not read the server as nobody when the session cannot be refreshed', async () => {
    t.env.user = 'a';
    await t.send(track(ada));
    t.env.expired = true;
    await t.send(done(ada)).catch(() => {});
    await t.send({ type: 'sync' });
    expect((await t.store.state()).professors).toHaveLength(1);
    t.env.expired = false;
    await t.send({ type: 'sync' });
    expect(t.status('a', ada)).toBe('done');
  });

  it('a change made during a sync is not overwritten by it', async () => {
    t.env.user = 'a';
    await t.send(track(ada));
    const syncing = t.send({ type: 'sync' });
    const marked = t.send(done(ada));
    const tracked = t.send(track(bob));
    await Promise.all([syncing, marked, tracked]);
    expect((await t.store.state()).professors.map((p) => p.status)).toEqual(['done', 'waiting']);
    expect([t.status('a', ada), t.status('a', bob)]).toEqual(['done', 'waiting']);
  });
});

it('a failure midway keeps exactly the changes that have not succeeded', async () => {
  t.env.user = 'a';
  await t.send(track(ada));
  await t.offline(setEnd('2026-12-18'), track(bob, '2026-12-18'), done(ada));
  t.api.insertProfessor.mockRejectedValueOnce(new Error('boom'));
  t.api.upsertTerm.mockClear();
  await t.send({ type: 'sync' });
  expect(t.end('a')).toBe('2026-12-18');
  expect(t.local().outbox.map((c) => c.type)).toEqual(['track', 'done']);
  expect((await t.store.state()).professors.map((p) => p.status)).toEqual(['done', 'waiting']);

  // Everything is pushed, but reading back fails: nothing local is lost.
  t.api.fetchRemote.mockRejectedValueOnce(new Error('boom'));
  await t.send({ type: 'sync' });
  expect(t.api.upsertTerm).toHaveBeenCalledTimes(1);
  expect(t.local().outbox).toEqual([]);
  expect((await t.store.state()).professors).toHaveLength(2);
  expect([t.status('a', ada), t.status('a', bob)]).toEqual(['done', 'waiting']);
});

describe('switching accounts', () => {
  beforeEach(async () => {
    await t.signIn('a');
    await t.send(track(ada));
  });

  it('filters local reads while the new session and the stored list belong to different accounts', async () => {
    await t.send({ type: 'signOut' });
    await t.send({ type: 'signIn', email: 'b@x.edu' });
    t.env.user = 'b';
    const read = await t.send({ type: 'getState' });
    expect(read.state).toMatchObject({ email: 'b@x.edu', pendingEmail: null, professors: [], terms: [] });
    expect(t.local().accountId).toBe('a'); // A read must not race the writer.
  });

  it('isolates the new session before the first session check, even if that check fails', async () => {
    await t.send({ type: 'signOut' });
    await t.send({ type: 'trackMany', profs: [{ ...bob, course: 'CS102' }], term: fall });
    let duringSync: Awaited<ReturnType<typeof t.store.state>> | undefined;
    t.api.currentUser.mockImplementationOnce(async () => {
      duringSync = await t.store.state();
      throw new Error('Failed to fetch');
    });
    const result = await t.signIn('b');
    for (const state of [duringSync, result.state]) {
      expect(state).toMatchObject({ email: 'b@x.edu', pendingEmail: null, professors: [{ rmpId: 2 }] });
    }
    expect(t.local().accountId).toBe('b');
    expect(t.local().outbox).toMatchObject([{ type: 'track', userId: 'b' }]);
    await t.send({ type: 'signOut' });
    await t.signIn('a');
    expect(t.status('a', bob)).toBeUndefined();
  });

  it('keeps signed-out removals with the last account when another has a matching offline track', async () => {
    await t.offline(track(bob));
    await t.send({ type: 'signOut' });
    t.seed('b', prof(bob));
    await t.signIn('b');
    await t.send({ type: 'signOut' });
    await t.send(untrack(bob));

    await t.signIn('b');
    expect(t.status('b', bob)).toBeUndefined();
    await t.send({ type: 'signOut' });
    await t.signIn('a');
    expect(t.status('a', bob)).toBe('waiting');
  });

  it('ignores other accounts’ queued tracks when assigning signed-out date and review edits', async () => {
    await t.offline(track(bob));
    await t.send({ type: 'signOut' });
    t.seed('b', prof(bob));
    await t.signIn('b');
    await t.send({ type: 'signOut' });
    await t.send(setEnd('2026-12-19'));
    await t.send(done(bob));

    await t.signIn('b');
    expect([t.end('b'), t.status('b', bob)]).toEqual(['2026-12-19', 'done']);
    await t.send({ type: 'signOut' });
    await t.signIn('a');
    expect([t.end('a'), t.status('a', bob)]).toEqual([fall.endDate, 'waiting']);
  });

  it("holds one account's offline changes until it signs back in", async () => {
    t.seed('b', prof(ada), { ...fall, endDate: '2026-12-10' });
    await t.offline(setEnd('2026-12-18'), track(bob, '2026-12-18'), done(ada));
    await t.send({ type: 'signOut' });
    const b = await t.signIn('b');
    expect([t.status('b', ada), t.status('b', bob), t.end('b')]).toEqual(['waiting', undefined, '2026-12-10']);
    expect(b.state!.professors).toHaveLength(1);

    await t.send({ type: 'signOut' });
    await t.signIn('a');
    expect([t.status('a', ada), t.status('a', bob), t.end('a')]).toEqual(['done', 'waiting', '2026-12-18']);
    expect(t.local().outbox).toEqual([]);
  });

  it('gives what was tracked while signed out to the account that signs in', async () => {
    await t.send({ type: 'signOut' });
    await t.send(track(bob));
    expect((await t.store.state()).professors).toHaveLength(2);
    const b = await t.signIn('b');
    expect(b.state!.professors.map((p) => p.rmpId)).toEqual([2]);
    expect(t.status('a', bob)).toBeUndefined();
  });

  it("signed-out edits to one account's professors don't touch another's", async () => {
    t.seed('b', prof(ada), { ...fall, endDate: '2026-12-10' });
    await t.send({ type: 'signOut' });
    await t.send(setEnd('2026-12-18'));
    await t.send(untrack(ada));
    await t.signIn('b');
    expect([t.status('b', ada), t.end('b')]).toEqual(['waiting', '2026-12-10']);
    await t.send({ type: 'signOut' });
    await t.signIn('a');
    expect([t.status('a', ada), t.end('a')]).toEqual([undefined, '2026-12-18']);
  });

  it("stops showing the old account's professors even if the first sync fails", async () => {
    await t.send({ type: 'signOut' });
    await t.send(track(bob));
    t.api.fetchRemote.mockRejectedValueOnce(new Error('boom'));
    await t.signIn('b').catch(() => {});
    expect((await t.store.state()).professors.map((p) => p.rmpId)).toEqual([2]);
  });

  it("deleting an account keeps the other one's unsynced changes", async () => {
    await t.offline(done(ada));
    await t.send({ type: 'signOut' });
    await t.signIn('b');
    await t.send({ type: 'deleteAccount' });
    expect((await t.store.state()).professors).toEqual([]);
    await t.signIn('a');
    expect(t.status('a', ada)).toBe('done');
  });
});

describe('permanent rejections (issue #2)', () => {
  it('drops a permanently rejected outbox change (23514 end_date_range), syncs remaining items, and runs fetchRemote', async () => {
    t.env.user = 'a';
    await t.send(track(ada));
    // Queue a bad term end date, a valid new professor, and a valid markDone while offline.
    await t.offline(setEnd('1999-01-01'), track(bob, '1999-01-01'), { type: 'markDone', rmpId: 1, termKey: fall.key });

    const endDateErr = new ApiError('new row for relation "terms" violates check constraint "end_date_range"', {
      code: '23514',
      status: 400,
    });
    t.api.upsertTerm.mockRejectedValueOnce(endDateErr);
    t.api.insertTerm.mockImplementationOnce(async () => {
      // Server already has fall-2026; let track(bob) succeed to verify later items continue syncing.
    });

    const r = await t.send({ type: 'sync' });
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error('expected ok');
    expect(r.notice).toEqual({
      kind: 'rejected',
      message: 'Term end date must be between 2000 and 2100.',
    });
    expect(r.notice!.message).not.toMatch(/violates|constraint|end_date_range|relation/i);
    // Bad change dropped; subsequent track(bob) and markDone(ada) both synced; fetchRemote restored server's valid date.
    expect(t.local().outbox).toEqual([]);
    expect(t.status('a', bob)).toBe('waiting');
    expect(t.status('a', ada)).toBe('done');
    expect(t.end('a')).toBe('2026-12-15');
    expect(r.state.terms[0]!.endDate).toBe('2026-12-15');
    expect(r.state.professors).toHaveLength(2);
    expect(r.state.syncNotice).toEqual(r.notice);

    // Passive sync keeps the rejection notice until dismissed or next clean user action.
    const r2 = await t.send({ type: 'sync' });
    expect(r2.state!.syncNotice).toEqual(r.notice);

    // Dismissing clears it.
    const r3 = await t.send({ type: 'clearNotice' });
    expect(r3.state!.syncNotice).toBeUndefined();
  });

  it('deduplicates repeated constraint errors from a single track with an invalid date', async () => {
    t.env.user = 'a';
    const endDateErr = new ApiError('new row for relation "terms" violates check constraint "end_date_range"', {
      code: '23514',
      status: 400,
    });
    t.api.upsertTerm.mockRejectedValueOnce(endDateErr);
    t.api.insertTerm.mockRejectedValueOnce(endDateErr);

    const r = await t.send(track(ada, '1800-01-01'));
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error('expected ok');
    expect(r.notice).toEqual({
      kind: 'rejected',
      message: 'Term end date must be between 2000 and 2100.',
    });
    expect(t.local().outbox).toEqual([]);
    expect(r.state.professors).toEqual([]);
  });

  it.each([
    [
      '22001 name length',
      new ApiError('value too long for type character varying(200)', { code: '22001', details: 'name', status: 400 }),
      'Professor name is too long to save (200 characters max).',
    ],
    [
      '23514 school check',
      new ApiError('new row for relation "tracked_professors" violates check constraint "tracked_professors_school_check"', {
        code: '23514',
        status: 400,
      }),
      'School name is too long to save (200 characters max).',
    ],
    [
      '42501 RLS policy',
      new ApiError('new row violates row-level security policy for table "tracked_professors"', { code: '42501', status: 403 }),
      'Your account doesn’t have permission to save that change. Try signing out and back in.',
    ],
    [
      'PostgREST 400 client error',
      new ApiError('Bad Request', { code: 'PGRST102', status: 400 }),
      'Couldn’t save that professor — the server rejected it.',
    ],
  ])('drops permanently rejected professor (%s) and still syncs later changes', async (_, rejection, expectedMessage) => {
    t.env.user = 'a';
    await t.offline(track(ada), track(bob));
    t.api.insertProfessor.mockRejectedValueOnce(rejection);

    const r = await t.send({ type: 'sync' });
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error('expected ok');
    expect(r.notice).toEqual({ kind: 'rejected', message: expectedMessage });
    expect(t.local().outbox).toEqual([]);
    expect(t.status('a', ada)).toBeUndefined();
    expect(t.status('a', bob)).toBe('waiting');
  });

  it.each([
    ['401 Unauthorized', new ApiError('JWT expired', { code: 'PGRST301', status: 401 })],
    ['429 rate limit', new ApiError('Too Many Requests', { status: 429 })],
    ['403 without a server error code', new ApiError('<html>Blocked</html>', { status: 403 })],
    ['503 server error', new ApiError('Service Unavailable', { status: 503 })],
    ['TypeError Failed to fetch', new TypeError('Failed to fetch')],
    ['AbortError timeout', Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })],
  ])('keeps change in outbox on transient/auth failure (%s) and retries later', async (_, err) => {
    t.env.user = 'a';
    t.api.insertProfessor.mockRejectedValueOnce(err);

    const r = await t.send(track(ada));
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error('expected ok');
    expect(r.notice).toEqual({ kind: 'offline', message: OFFLINE_SYNC_NOTICE });
    expect(t.local().outbox.map((c) => c.type)).toEqual(['track']);

    // Next sync succeeds.
    const r2 = await t.send({ type: 'sync' });
    expect(r2.ok).toBe(true);
    if (!r2.ok) throw new Error('expected ok');
    expect(r2.notice).toBeUndefined();
    expect(t.local().outbox).toEqual([]);
    expect(t.status('a', ada)).toBe('waiting');
  });
});

describe('offline local mutations (issue #5)', () => {
  it('returns ok: true with updated state and friendly offline notice for track, trackMany, untrack, setTermEnd, and markDone', async () => {
    t.env.user = 'a';
    await t.send(track(ada));
    t.env.offline = true;

    const rTrack = await t.send(track(bob));
    expect(rTrack.ok).toBe(true);
    if (!rTrack.ok) throw new Error('expected ok');
    expect(rTrack.notice).toEqual({ kind: 'offline', message: OFFLINE_SYNC_NOTICE });
    expect(rTrack.state.professors.map((p) => p.rmpId)).toEqual([1, 2]);

    const charlie = { rmpId: 3, name: 'Charlie', school: 'Test State', course: 'CS 101' };
    const rMany = await t.send({ type: 'trackMany', profs: [charlie], term: fall });
    expect(rMany.ok).toBe(true);
    if (!rMany.ok) throw new Error('expected ok');
    expect(rMany.notice).toEqual({ kind: 'offline', message: OFFLINE_SYNC_NOTICE });
    expect(rMany.state.professors.map((p) => p.rmpId)).toEqual([1, 2, 3]);

    const rEnd = await t.send(setEnd('2026-12-20'));
    expect(rEnd.ok).toBe(true);
    if (!rEnd.ok) throw new Error('expected ok');
    expect(rEnd.notice).toEqual({ kind: 'offline', message: OFFLINE_SYNC_NOTICE });
    expect(rEnd.state.terms[0]!.endDate).toBe('2026-12-20');

    const rDone = await t.send({ type: 'markDone', rmpId: 1, termKey: fall.key });
    expect(rDone.ok).toBe(true);
    if (!rDone.ok) throw new Error('expected ok');
    expect(rDone.notice).toEqual({ kind: 'offline', message: OFFLINE_SYNC_NOTICE });
    expect(rDone.state.professors.find((p) => p.rmpId === 1)!.status).toBe('done');

    const rUntrack = await t.send(untrack(bob));
    expect(rUntrack.ok).toBe(true);
    if (!rUntrack.ok) throw new Error('expected ok');
    expect(rUntrack.notice).toEqual({ kind: 'offline', message: OFFLINE_SYNC_NOTICE });
    expect(rUntrack.state.professors.map((p) => p.rmpId)).toEqual([1, 3]);

    // Going back online syncs every queued mutation cleanly.
    t.env.offline = false;
    const synced = await t.send({ type: 'sync' });
    expect(synced.ok).toBe(true);
    expect(t.local().outbox).toEqual([]);
    expect(t.end('a')).toBe('2026-12-20');
    expect(t.status('a', ada)).toBe('done');
    expect(t.status('a', bob)).toBeUndefined();
    expect(t.status('a', charlie)).toBe('waiting');
  });

  it('never leaks raw Failed to fetch on offline auth/account requests', async () => {
    t.env.offline = true;
    await expect(t.send({ type: 'signIn', email: 'a@x.edu' })).rejects.toThrow(NETWORK_ERROR_MESSAGE);
    await expect(t.send({ type: 'track', prof: ada, term: fall, email: 'a@x.edu' })).rejects.toThrow(
      'Saved locally, but couldn’t send your sign-in code. Check your connection and try again.',
    );
    // Professor was still saved locally even though sending the sign-in code failed.
    expect((await t.store.state()).professors.map((p) => p.rmpId)).toEqual([1]);
  });

  it('still throws on real local errors like an unknown term', async () => {
    t.env.user = 'a';
    await expect(t.send({ type: 'setTermEnd', termKey: 'fall-2099', endDate: '2099-12-15' })).rejects.toThrow('Unknown term');
  });
});

describe('error classification helpers', () => {
  it('distinguishes permanent rejections from transient/auth errors', () => {
    expect(isPermanentRejection({ code: '23514', status: 400 })).toBe(true);
    expect(isPermanentRejection({ code: '22001' })).toBe(true);
    expect(isPermanentRejection({ code: '42501', status: 403 })).toBe(true);
    expect(isPermanentRejection({ code: 'PGRST204', status: 400 })).toBe(true);
    expect(isPermanentRejection({ code: '42703', status: 400 })).toBe(true);

    // Not recognizably from our server, e.g. a web filter's own page.
    expect(isPermanentRejection({ status: 400 })).toBe(false);
    expect(isPermanentRejection({ code: 'POLICY_DENIED', status: 403 })).toBe(false);

    expect(isPermanentRejection({ code: 'PGRST301', status: 401 })).toBe(false);
    expect(isPermanentRejection({ status: 401 })).toBe(false);
    expect(isPermanentRejection({ status: 408 })).toBe(false);
    expect(isPermanentRejection({ status: 429 })).toBe(false);
    expect(isPermanentRejection({ status: 500 })).toBe(false);
    expect(isPermanentRejection({ status: 0, message: 'TypeError: Failed to fetch' })).toBe(false);
    expect(isPermanentRejection(new TypeError('Failed to fetch'))).toBe(false);
    expect(isPermanentRejection(new Error('boom'))).toBe(false);
  });

  it('formats network and database errors into user-friendly messages', () => {
    expect(friendlyErrorMessage(new TypeError('Failed to fetch'))).toBe(NETWORK_ERROR_MESSAGE);
    expect(friendlyRejectionMessage({ code: '22007', message: 'invalid input syntax for type date' })).toBe(
      'That term end date isn’t a valid date.',
    );
    expect(friendlyRejectionMessage({ code: '23514', message: 'violates check constraint "tracked_professors_name_check"' })).toBe(
      'Professor name is too long to save (200 characters max).',
    );
  });
});

describe('unsubscribed status and account-switch course cleanup (issue #18)', () => {
  it('syncs unsubscribed status from the server and lets the user re-subscribe', async () => {
    t.env.db('a').unsubscribed = true;
    const signedIn = await t.signIn('a');
    expect(signedIn.state!.unsubscribed).toBe(true);

    const resub = await t.send({ type: 'setUnsubscribed', unsubscribed: false });
    expect(resub.ok).toBe(true);
    expect(t.api.setUnsubscribed).toHaveBeenCalledWith('a', false);
    expect(t.unsubscribed('a')).toBe(false);
    expect(resub.state!.unsubscribed).toBeFalsy();
  });

  it('queues setUnsubscribed in the outbox while offline, coalesces duplicates, and survives untrack', async () => {
    t.env.db('a').unsubscribed = true;
    await t.signIn('a');
    await t.send(track(ada));
    t.env.offline = true;

    const r1 = await t.send({ type: 'setUnsubscribed', unsubscribed: false });
    expect(r1.ok).toBe(true);
    if (!r1.ok) throw new Error('expected ok');
    expect(r1.notice).toEqual({ kind: 'offline', message: OFFLINE_SYNC_NOTICE });
    expect(r1.state.unsubscribed).toBeFalsy();

    // Toggling again coalesces the earlier unsubscribed outbox entry for the same user.
    await t.send({ type: 'setUnsubscribed', unsubscribed: true });
    await t.send({ type: 'setUnsubscribed', unsubscribed: false });
    await t.send(untrack(ada));
    expect(t.local().outbox.filter((c) => c.type === 'unsubscribed')).toEqual([
      { type: 'unsubscribed', userId: 'a', unsubscribed: false },
    ]);

    t.env.offline = false;
    t.api.setUnsubscribed.mockClear();
    const synced = await t.send({ type: 'sync' });
    expect(synced.ok).toBe(true);
    expect(t.api.setUnsubscribed).toHaveBeenCalledTimes(1);
    expect(t.api.setUnsubscribed).toHaveBeenCalledWith('a', false);
    expect(t.unsubscribed('a')).toBe(false);
    expect(synced.state!.unsubscribed).toBeFalsy();
    expect(t.local().outbox).toEqual([]);
  });

  it('rejects setUnsubscribed when signed out and hides unsubscribed on signOut', async () => {
    t.env.db('a').unsubscribed = true;
    await t.signIn('a');
    expect((await t.store.state()).unsubscribed).toBe(true);

    const signedOut = await t.send({ type: 'signOut' });
    expect(signedOut.state!.unsubscribed).toBeUndefined();
    await expect(t.send({ type: 'setUnsubscribed', unsubscribed: false })).rejects.toThrow('Sign in first.');

    // Signing back in restores the server's unsubscribed status.
    const backIn = await t.signIn('a');
    expect(backIn.state!.unsubscribed).toBe(true);
  });

  it('resets unsubscribed and prunes the previous account’s course codes when switching accounts', async () => {
    t.env.db('a').unsubscribed = true;
    await t.signIn('a');
    await t.send({ type: 'trackMany', profs: [{ ...ada, course: 'COMP 110' }], term: fall });
    expect((await t.store.state()).courses).toEqual({ '1|fall-2026': 'COMP 110' });

    // Even if account B also tracks Ada in fall-2026, account A's course code must not leak.
    t.seed('b', prof(ada), fall);
    await t.send({ type: 'signOut' });
    // Track Bob with a course while signed out: this belongs to whichever account signs in next.
    await t.send({ type: 'trackMany', profs: [{ ...bob, course: 'MATH 231' }], term: fall });
    expect((await t.store.state()).courses).toEqual({
      '1|fall-2026': 'COMP 110',
      '2|fall-2026': 'MATH 231',
    });

    // Even if fetchRemote fails on the first sync after switching accounts, adopt() already cleaned up.
    t.api.fetchRemote.mockRejectedValueOnce(new Error('boom'));
    const b = await t.signIn('b');
    expect(b.state!.unsubscribed).toBeFalsy();
    expect(b.state!.courses).toEqual({ '2|fall-2026': 'MATH 231' });

    // Subsequent successful sync fetches B's Ada without A's course code.
    const bSynced = await t.send({ type: 'sync' });
    expect(bSynced.state!.professors.map((p) => p.rmpId).sort()).toEqual([1, 2]);
    expect(bSynced.state!.courses).toEqual({ '2|fall-2026': 'MATH 231' });
    expect(bSynced.state!.unsubscribed).toBeFalsy();
  });

  it('resets unsubscribed when switching sessions directly without signing out first', async () => {
    t.env.db('a').unsubscribed = true;
    await t.signIn('a');
    expect((await t.store.state()).unsubscribed).toBe(true);

    t.env.user = 'b';
    expect((await t.store.state()).unsubscribed).toBeFalsy();
  });
});
