import type * as Api from './api';
import type { Reply } from './messaging';
import { courseKey, type AppState, type Msg, type Term, type TrackedProfessor } from './types';

/**
 * A local change the server hasn't confirmed yet. `userId` is the account it belongs to; null means it
 * was made while signed out, and goes to whichever account signs in next.
 */
export type Change = { userId: string | null } & (
  | { type: 'term'; term: Term }
  | { type: 'track'; prof: TrackedProfessor; term: Term }
  | { type: 'untrack' | 'done'; rmpId: number; termKey: string }
);

export type Local = Omit<AppState, 'email'> & {
  /** Unsynced changes, oldest first. Each one is dropped only once the server has it. */
  outbox: Change[];
  /** Account the synced professors and terms came from. Kept after sign-out. */
  accountId?: string;
  /** When the last sync was attempted (ms), to throttle background syncs. */
  syncTriedAt?: number;
};

/** What versions up to 0.2.1 stored: no outbox, only `removed` and TrackedProfessor.synced. */
type Stored = Partial<Local> & { removed?: { rmpId: number; termKey: string }[] };

export interface Deps {
  api: Pick<
    typeof Api,
    | 'storedUser' | 'currentUser' | 'sendCode' | 'verifyCode' | 'signOut' | 'deleteAccount' | 'fetchRemote'
    | 'upsertTerm' | 'insertTerm' | 'insertProfessor' | 'deleteProfessor' | 'markDoneRemote'
  >;
  storage: { load(): Promise<Stored | undefined>; save(s: Local): Promise<void> };
}

/** Messages that read or change the tracked list. The rest only query RMP. */
export type StateMsg = Exclude<Msg, { type: 'searchSchools' | 'schoolById' | 'loadRoster' | 'searchProfessors' }>;

const empty = (): Local => ({ pendingEmail: null, professors: [], terms: [], school: null, courses: {}, outbox: [] });

/** Work out what an older version had left to upload. */
function legacyOutbox({ professors = [], terms = [], removed = [] }: Stored): Change[] {
  const userId = null;
  const unsynced = professors.filter((p) => !p.synced);
  // A term with a synced professor is already on the server, maybe with a newer end date.
  const newTerms = terms.filter((t) =>
    unsynced.some((p) => p.termKey === t.key) && !professors.some((p) => p.synced && p.termKey === t.key));
  return [
    ...removed.map(({ rmpId, termKey }): Change => ({ type: 'untrack', userId, rmpId, termKey })),
    ...newTerms.map((term): Change => ({ type: 'term', userId, term })),
    ...unsynced.flatMap((prof): Change[] => {
      const term = terms.find((t) => t.key === prof.termKey);
      return term ? [{ type: 'track', userId, prof, term }] : [];
    }),
    ...professors.filter((p) => p.status === 'done')
      .map(({ rmpId, termKey }): Change => ({ type: 'done', userId, rmpId, termKey })),
  ];
}

export function createStore({ api, storage }: Deps) {
  async function load(): Promise<Local> {
    const { removed, ...stored } = (await storage.load()) ?? {};
    return { ...empty(), ...stored, outbox: stored.outbox ?? legacyOutbox({ ...stored, removed }) };
  }

  /** Local state. Never waits for the network or for a running sync. */
  async function state(): Promise<AppState> {
    const { pendingEmail, professors, terms, school, courses } = await load();
    const user = await api.storedUser();
    return { email: user?.email ?? null, pendingEmail, professors, terms, school, courses };
  }

  /** Hand signed-out changes to this account, and stop showing another account's professors. */
  function adopt(s: Local, userId: string) {
    if (s.accountId && s.accountId !== userId) {
      const mine = s.outbox.flatMap((c) => (c.type === 'track' && c.userId === null ? [c.prof] : []));
      s.professors = s.professors.filter((p) => mine.some((m) => m.rmpId === p.rmpId && m.termKey === p.termKey));
      s.terms = s.terms.filter((t) => s.professors.some((p) => p.termKey === t.key));
    }
    s.accountId = userId;
    for (const c of s.outbox) c.userId ??= userId;
  }

  function push(userId: string, c: Change): Promise<void> {
    switch (c.type) {
      case 'term':
        return api.upsertTerm(userId, c.term);
      case 'track':
        // The professor row needs its term row. Neither insert touches a row that is already there.
        return api.insertTerm(userId, c.term).then(() => api.insertProfessor(userId, c.prof));
      case 'untrack':
        return api.deleteProfessor(userId, c.rmpId, c.termKey);
      case 'done':
        return api.markDoneRemote(userId, c.rmpId, c.termKey);
    }
  }

  /** Push this account's unsynced changes, then take the server's view (it knows email Done/Skip clicks). */
  async function sync(s: Local): Promise<void> {
    s.syncTriedAt = Date.now();
    await storage.save(s);
    const user = await api.currentUser();
    if (!user) {
      // Still signed in, but the session can't be refreshed. Reading now would look like an empty account.
      if (await api.storedUser()) throw new Error("Couldn't reach ProfNudge. Your changes are saved and will sync later.");
      return;
    }
    adopt(s, user.id);
    await storage.save(s);
    for (const c of s.outbox.filter((c) => c.userId === user.id)) {
      await push(user.id, c);
      s.outbox = s.outbox.filter((x) => x !== c);
      await storage.save(s);
    }
    const remote = await api.fetchRemote();
    Object.assign(s, { pendingEmail: null, terms: remote.terms, professors: remote.professors });
    await storage.save(s);
  }

  async function handle(msg: StateMsg): Promise<Reply> {
    const s = await load();
    const user = await api.storedUser();
    if (user) adopt(s, user.id);

    /** Account a change belongs to. Signed out, that's the account that has the professor or term, if any. */
    const ownerOf = (termKey: string, rmpId?: number): string | null => {
      if (user) return user.id;
      const tracked = s.outbox.findLast((c) =>
        c.type === 'track' && c.prof.termKey === termKey && (rmpId === undefined || c.prof.rmpId === rmpId));
      return tracked ? tracked.userId : s.accountId ?? null;
    };
    const track = (prof: { rmpId: number; name: string; school: string }, term: Term) => {
      if (s.professors.some((p) => p.rmpId === prof.rmpId && p.termKey === term.key)) return;
      const { rmpId, name, school } = prof;
      const p: TrackedProfessor = { rmpId, name, school, termKey: term.key, status: 'waiting', nudgesSent: 0, synced: false };
      s.professors.push(p);
      s.outbox.push({ type: 'track', userId: user?.id ?? null, prof: { ...p }, term });
    };

    switch (msg.type) {
      case 'getState':
        break;

      case 'sync':
        if (user && Date.now() - (s.syncTriedAt ?? 0) >= (msg.maxAgeMs ?? 0)) {
          await sync(s).catch(console.warn); // offline is fine; show local state
        }
        break;

      case 'track': {
        const known = s.terms.find((t) => t.key === msg.term.key);
        if (known?.endDate !== msg.term.endDate) {
          if (known) known.endDate = msg.term.endDate;
          else s.terms.push(msg.term);
          s.outbox.push({ type: 'term', userId: user?.id ?? null, term: msg.term });
        }
        track(msg.prof, msg.term);
        await storage.save(s);
        if (user) await sync(s);
        else if (msg.email) {
          await api.sendCode(msg.email);
          await storage.save({ ...s, pendingEmail: msg.email });
        }
        break;
      }

      case 'trackMany': {
        // No end date was picked here, so keep the one we have, or the server's if it has one.
        let term = s.terms.find((t) => t.key === msg.term.key);
        if (!term) s.terms.push((term = msg.term));
        for (const { course, ...prof } of msg.profs) {
          const key = courseKey(prof.rmpId, term.key);
          if (course && !s.courses[key]) s.courses[key] = course;
          track(prof, term);
        }
        await storage.save(s);
        if (user) await sync(s);
        break;
      }

      case 'setSchool':
        s.school = msg.school;
        await storage.save(s);
        break;

      case 'untrack': {
        // Queue the removal so a sync deletes the server row too. Otherwise an untrack made
        // while signed out (or offline) is undone when sync pulls the server's copy.
        const { rmpId, termKey } = msg;
        const userId = ownerOf(termKey, rmpId);
        s.professors = s.professors.filter((p) => !(p.rmpId === rmpId && p.termKey === termKey));
        delete s.courses[courseKey(rmpId, termKey)];
        // Its earlier changes no longer matter.
        s.outbox = s.outbox.filter((c) => {
          if (c.type === 'term' || c.userId !== userId) return true;
          const prof = c.type === 'track' ? c.prof : c;
          return prof.rmpId !== rmpId || prof.termKey !== termKey;
        });
        s.outbox.push({ type: 'untrack', userId, rmpId, termKey });
        await storage.save(s);
        if (user) await sync(s);
        break;
      }

      case 'setTermEnd': {
        const t = s.terms.find((x) => x.key === msg.termKey);
        if (!t) throw new Error('Unknown term');
        if (t.endDate !== msg.endDate) {
          t.endDate = msg.endDate;
          s.outbox.push({ type: 'term', userId: ownerOf(t.key), term: { ...t } });
          await storage.save(s);
        }
        if (user) await sync(s);
        break;
      }

      case 'markDone': {
        const p = s.professors.find((x) => x.rmpId === msg.rmpId && x.termKey === msg.termKey && x.status === 'waiting');
        if (p) {
          p.status = 'done';
          s.outbox.push({ type: 'done', userId: ownerOf(p.termKey, p.rmpId), rmpId: p.rmpId, termKey: p.termKey });
        }
        await storage.save(s);
        if (user) await sync(s);
        break;
      }

      case 'signIn':
        await api.sendCode(msg.email);
        await storage.save({ ...s, pendingEmail: msg.email });
        break;

      case 'verifyCode':
        if (!s.pendingEmail) throw new Error('Enter your email first.');
        await api.verifyCode(s.pendingEmail, msg.code);
        await sync(s);
        break;

      case 'cancelSignIn':
        await storage.save({ ...s, pendingEmail: null });
        break;

      case 'signOut':
        await storage.save(s); // remember whose changes these are
        await api.signOut();
        break;

      case 'deleteAccount':
        await api.deleteAccount();
        // Another account's unsynced changes aren't ours to delete.
        await storage.save({ ...empty(), outbox: s.outbox.filter((c) => c.userId !== user?.id) });
        break;
    }
    return { ok: true, state: await state() };
  }

  // State changes and sync both write a full snapshot. Keep them from overwriting one another.
  let pending = Promise.resolve();

  return {
    state,
    async handle(msg: StateMsg): Promise<Reply> {
      if (msg.type === 'getState') return { ok: true, state: await state() };
      const reply = pending.then(() => handle(msg));
      pending = reply.then(() => {}, () => {});
      return reply;
    },
  };
}
