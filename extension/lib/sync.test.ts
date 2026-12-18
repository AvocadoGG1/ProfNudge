import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore, type Deps, type Local, type StateMsg } from './sync';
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
  const db: Record<string, { terms: Map<string, Term>; profs: Map<string, TrackedProfessor> }> = {};
  const account = (id: string) => (db[id] ??= { terms: new Map(), profs: new Map() });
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
    fetchRemote: vi.fn(async () => {
      if (env.offline) throw new Error('Failed to fetch');
      const { terms, profs } = account(env.user!);
      return structuredClone({ terms: [...terms.values()], professors: [...profs.values()] });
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
