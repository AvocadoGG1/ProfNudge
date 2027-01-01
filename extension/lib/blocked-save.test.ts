import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore, type Local } from './sync';
import { STATE_KEY } from './types';

// Runs the real api.ts and Supabase client over a fake network, so errors have the shape they have in production.
const ORIGIN = 'https://test-project.supabase.co';
const SESSION_KEY = 'sb-test-project-auth-token';
const fall = { key: 'fall-2026', label: 'Fall 2026', endDate: '2026-12-15' };
const ada = { rmpId: 1, name: 'Ada', school: 'Test State' };
const bob = { rmpId: 2, name: 'Bob', school: 'Test State' };
const BLOCK_PAGE = '<!DOCTYPE html><html><body><h1>Access Denied</h1>Blocked by your school’s web filter.</body></html>';

const page = (status: number, body = BLOCK_PAGE) => () => new Response(body, { status, headers: { 'content-type': 'text/html' } });
const json = (status: number, body: unknown) => () => Response.json(body, { status });

let disk: Record<string, unknown>;
let saved: { rmp_id: number }[];
/** Answers a request in place of the server, or returns undefined to let it through. */
let intercept: (req: { method: string; path: string; body: any; auth: string | null }) => Response | undefined;
let store: ReturnType<typeof createStore>;

const local = () => disk[STATE_KEY] as Local;
const session = (expiresIn: number) => {
  const now = Math.floor(Date.now() / 1000);
  return JSON.stringify({
    access_token: 'test-access', refresh_token: 'test-refresh', token_type: 'bearer',
    expires_in: 3600, expires_at: now + expiresIn, user: { id: 'a', email: 'a@x.edu' },
  });
};

beforeEach(async () => {
  disk = { [SESSION_KEY]: session(3600) };
  saved = [];
  intercept = () => undefined;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubEnv('VITE_SUPABASE_URL', ORIGIN);
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'test-key');
  vi.stubGlobal('browser', {
    storage: {
      local: {
        get: async (key: string) => (key in disk ? { [key]: structuredClone(disk[key]) } : {}),
        set: async (items: object) => void Object.assign(disk, structuredClone(items)),
        remove: async (key: string) => void delete disk[key],
      },
    },
  });
  vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => {
    const { origin, pathname: path } = new URL(input);
    if (origin !== ORIGIN) throw new Error(`Unexpected request to ${origin}`);
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    const auth = new Headers(init.headers).get('authorization');
    const answer = intercept({ method, path, body, auth });
    if (answer) return answer;
    if (method === 'GET') {
      if (path.endsWith('/terms')) return Response.json([{ term_key: fall.key, label: fall.label, end_date: fall.endDate }]);
      return Response.json(path.endsWith('/tracked_professors') ? saved : []);
    }
    if (path.endsWith('/tracked_professors')) saved.push({ nudges_sent: 0, ...body });
    return new Response(null, { status: 201 });
  });
  vi.resetModules();
  const api = await import('./api');
  store = createStore({
    api,
    storage: {
      load: async () => structuredClone(disk[STATE_KEY]) as Partial<Local> | undefined,
      save: async (s) => void (disk[STATE_KEY] = structuredClone(s)),
    },
  });
});

const track = (prof: typeof ada) => store.handle({ type: 'track', prof, term: fall });
const names = async () => (await store.state()).professors.map((p) => p.name);

describe('saves answered by a web filter or proxy instead of the server', () => {
  it.each([
    ['403 HTML page', page(403)],
    ['400 HTML page', page(400)],
    ['404 HTML page', page(404)],
    ['404 with no body', () => new Response(null, { status: 404 })],
    ['403 with no body', page(403, '')],
    ['200 HTML page', page(200)],
    ['403 JSON that is not Supabase’s', json(403, { error: 'blocked', code: 'POLICY_DENIED', message: 'Blocked by policy' })],
  ])('keeps the change and saves it once the block is gone (%s)', async (_, answer) => {
    const writes: string[] = [];
    intercept = ({ method, path }) => (method === 'GET' ? undefined : (writes.push(path), answer()));
    const blocked = await track(ada);
    expect(await names()).toEqual(['Ada']);
    expect(local().outbox.map((c) => c.type)).toEqual(['term', 'track']);
    expect(blocked).toMatchObject({ ok: true, notice: { kind: 'offline' } });
    // One attempt per sync: the queue stops at the first blocked change instead of hammering the filter.
    expect(writes).toHaveLength(1);

    intercept = () => undefined;
    await store.handle({ type: 'sync' });
    expect(saved.map((p) => p.rmp_id)).toEqual([1]);
    expect(await names()).toEqual(['Ada']);
    expect(local().outbox).toEqual([]);
  });

  it.each([
    ['row-level security', 403, '42501'],
    ['check constraint', 400, '23514'],
    ['other Postgres error', 400, '42703'],
    ['raised exception', 400, 'P0001'],
    ['PostgREST error', 400, 'PGRST204'],
  ])('still drops a change the server itself refuses, and saves the rest (%s)', async (_, status, code) => {
    intercept = ({ method, body }) =>
      method !== 'GET' && body?.rmp_id === ada.rmpId ? json(status, { code, details: null, hint: null, message: 'refused' })() : undefined;
    expect(await track(ada)).toMatchObject({ ok: true, notice: { kind: 'rejected' } });
    expect(local().outbox).toEqual([]);
    await track(bob);
    expect(await names()).toEqual(['Bob']);
  });

  it('keeps the change when the filter also blocks refreshing an expired session', async () => {
    disk[SESSION_KEY] = session(-60);
    intercept = page(403);
    await track(ada);
    expect(await names()).toEqual(['Ada']);
    expect(local().outbox).toMatchObject([{ type: 'term', userId: 'a' }, { type: 'track', userId: 'a' }]);

    // The student may have to sign in again, but the change is still theirs and still gets saved.
    intercept = () => undefined;
    disk[SESSION_KEY] = session(3600);
    await store.handle({ type: 'sync' });
    expect(saved.map((p) => p.rmp_id)).toEqual([1]);
    expect(local().outbox).toEqual([]);
  });

  it('keeps the change across signing out while blocked', async () => {
    intercept = page(403);
    await track(ada);
    await store.handle({ type: 'signOut' });
    expect(await names()).toEqual(['Ada']);

    intercept = () => undefined;
    disk[SESSION_KEY] = session(3600);
    await store.handle({ type: 'sync' });
    expect(saved.map((p) => p.rmp_id)).toEqual([1]);
  });

  it('never shows the filter’s page when deleting the account is blocked', async () => {
    intercept = page(403);
    await expect(store.handle({ type: 'deleteAccount' })).rejects.toThrow(/^[^<]+$/);
  });

  it('does not treat an empty 404 as a successful account deletion', async () => {
    intercept = () => new Response(null, { status: 404 });
    await expect(store.handle({ type: 'deleteAccount' })).rejects.toThrow();
    expect(disk[SESSION_KEY]).toBeDefined();
  });
});

describe('a session that runs out in the middle of a sync', () => {
  it('keeps the remaining changes and the list instead of continuing as an anonymous visitor', async () => {
    await track(ada);
    await track(bob);
    intercept = page(403);
    await store.handle({ type: 'setTermEnd', termKey: fall.key, endDate: '2026-12-20' });
    await store.handle({ type: 'untrack', rmpId: ada.rmpId, termKey: fall.key });
    expect(local().outbox.map((c) => c.type)).toEqual(['term', 'untrack']);

    const anonymous: string[] = [];
    intercept = ({ method, path, auth }) => {
      if (path.startsWith('/auth/')) return page(403)(); // the refresh is blocked
      if (auth !== 'Bearer test-access') {
        // Row-level security hides every row from a visitor: reads are empty, and deletes "succeed" on nothing.
        anonymous.push(`${method} ${path}`);
        return method === 'GET' ? Response.json([]) : new Response(null, { status: 204 });
      }
      disk[SESSION_KEY] = session(-60); // runs out right after the first save
      return undefined;
    };
    await store.handle({ type: 'sync' });

    expect(local().outbox.map((c) => c.type)).toEqual(['untrack']);
    expect(await names()).toEqual(['Bob']);
    expect(anonymous).toEqual([]);
  });
});
