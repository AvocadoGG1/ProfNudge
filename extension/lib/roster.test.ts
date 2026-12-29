import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchRoster } from './rmp';
import { getRoster } from './roster';
import type { RosterProf, School } from './types';

vi.mock('./rmp', () => ({ fetchRoster: vi.fn() }));
const fetchRosterMock = vi.mocked(fetchRoster);

const schoolA: School = { id: 'U2Nob29sLTE1Nw==', legacyId: 157, name: 'Test State', city: 'Testville', state: 'CA' };
const schoolB: School = { id: 'U2Nob29sLTE1OA==', legacyId: 158, name: 'Other State', city: 'Otherville', state: 'NY' };

const profOld: RosterProf = { rmpId: 1, firstName: 'Ada', lastName: 'Lovelace', department: 'CS', numRatings: 10 };
const profNew: RosterProf = { rmpId: 2, firstName: 'Grace', lastName: 'Hopper', department: 'CS', numRatings: 25 };

function createStorageMock(initial: Record<string, unknown> = {}) {
  const data: Record<string, unknown> = { ...initial };
  const get = vi.fn(async (keys?: null | string | string[] | Record<string, unknown>) => {
    if (keys === null || keys === undefined) return { ...data };
    if (typeof keys === 'string') return keys in data ? { [keys]: data[keys] } : {};
    if (Array.isArray(keys)) {
      const out: Record<string, unknown> = {};
      for (const k of keys) if (k in data) out[k] = data[k];
      return out;
    }
    return { ...data };
  });
  const set = vi.fn(async (items: Record<string, unknown>) => {
    Object.assign(data, items);
  });
  const remove = vi.fn(async (keys: string | string[]) => {
    for (const k of Array.isArray(keys) ? keys : [keys]) delete data[k];
  });
  return { data, storage: { get, set, remove } };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-01T00:00:00Z') });
});

afterEach(() => {
  fetchRosterMock.mockReset();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('getRoster', () => {
  it('returns a fresh cached roster without fetching', async () => {
    const key = `profnudge:roster:${schoolA.id}`;
    const mock = createStorageMock({
      [key]: { fetchedAt: Date.now() - 1000, profs: [profOld] },
    });
    (globalThis as unknown as { browser: unknown }).browser = { storage: { local: mock.storage } };

    const profs = await getRoster(schoolA);
    expect(profs).toEqual([profOld]);
    expect(fetchRosterMock).not.toHaveBeenCalled();
  });

  it('fetches fresh data and updates the cache when force is true', async () => {
    const key = `profnudge:roster:${schoolA.id}`;
    const mock = createStorageMock({
      [key]: { fetchedAt: Date.now() - 1000, profs: [profOld] },
    });
    (globalThis as unknown as { browser: unknown }).browser = { storage: { local: mock.storage } };
    fetchRosterMock.mockResolvedValueOnce({ profs: [profNew], resultCount: 1 });

    const profs = await getRoster(schoolA, { force: true });
    expect(profs).toEqual([profNew]);
    expect(fetchRosterMock).toHaveBeenCalledWith(schoolA.id, undefined);
    expect(mock.data[key]).toEqual({ fetchedAt: Date.now(), profs: [profNew] });
  });

  it('preserves the existing cache when a forced refresh fails', async () => {
    const key = `profnudge:roster:${schoolA.id}`;
    const cached = { fetchedAt: Date.now() - 1000, profs: [profOld] };
    const mock = createStorageMock({ [key]: cached });
    (globalThis as unknown as { browser: unknown }).browser = { storage: { local: mock.storage } };
    fetchRosterMock.mockRejectedValueOnce(new Error('Network error'));

    await expect(getRoster(schoolA, { force: true })).rejects.toThrow('Network error');
    expect(mock.data[key]).toEqual(cached);
    expect(mock.storage.remove).not.toHaveBeenCalled();
  });

  it('preserves the existing cache when a forced refresh returns an empty list', async () => {
    const key = `profnudge:roster:${schoolA.id}`;
    const cached = { fetchedAt: Date.now() - 1000, profs: [profOld] };
    const mock = createStorageMock({ [key]: cached });
    (globalThis as unknown as { browser: unknown }).browser = { storage: { local: mock.storage } };
    fetchRosterMock.mockResolvedValueOnce({ profs: [], resultCount: 0 });

    const profs = await getRoster(schoolA, { force: true });
    expect(profs).toEqual([]);
    expect(mock.data[key]).toEqual(cached);
    expect(mock.storage.set).not.toHaveBeenCalled();
    expect(mock.storage.remove).not.toHaveBeenCalled();
  });

  it('prunes stale roster caches for other schools when saving a fresh roster', async () => {
    const keepKey = `profnudge:roster:${schoolB.id}`;
    const staleKey1 = `profnudge:roster:${schoolA.id}`;
    const staleKey2 = 'profnudge:roster:U2Nob29sLTk5OQ==';
    const mock = createStorageMock({
      'profnudge:state': { email: 'student@example.edu' },
      [staleKey1]: { fetchedAt: Date.now() - 5000, profs: [profOld] },
      [staleKey2]: { fetchedAt: Date.now() - 9000, profs: [profOld] },
    });
    (globalThis as unknown as { browser: unknown }).browser = { storage: { local: mock.storage } };
    fetchRosterMock.mockResolvedValueOnce({ profs: [profNew], resultCount: 1 });

    const profs = await getRoster(schoolB);
    expect(profs).toEqual([profNew]);
    expect(mock.data[keepKey]).toEqual({ fetchedAt: Date.now(), profs: [profNew] });
    expect(mock.data['profnudge:state']).toEqual({ email: 'student@example.edu' });
    expect(mock.data[staleKey1]).toBeUndefined();
    expect(mock.data[staleKey2]).toBeUndefined();
  });

  it('still saves the fresh roster if pruning older caches fails', async () => {
    const key = `profnudge:roster:${schoolB.id}`;
    const mock = createStorageMock({
      [`profnudge:roster:${schoolA.id}`]: { fetchedAt: Date.now() - 5000, profs: [profOld] },
    });
    mock.storage.remove.mockRejectedValueOnce(new Error('storage busy'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    (globalThis as unknown as { browser: unknown }).browser = { storage: { local: mock.storage } };
    fetchRosterMock.mockResolvedValueOnce({ profs: [profNew], resultCount: 1 });

    const profs = await getRoster(schoolB);
    expect(profs).toEqual([profNew]);
    expect(mock.storage.remove).toHaveBeenCalledWith([`profnudge:roster:${schoolA.id}`]);
    expect(mock.data[key]).toEqual({ fetchedAt: Date.now(), profs: [profNew] });
  });
});
