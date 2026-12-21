import { fetchRoster } from './rmp';
import type { RosterProf, School } from './types';

const ROSTER_PREFIX = 'profnudge:roster:';
const TTL = 30 * 24 * 60 * 60 * 1000;

type CachedRoster = { fetchedAt: number; profs: RosterProf[] };

export function isFresh(fetchedAt: number, now: number): boolean {
  return now - fetchedAt <= TTL;
}

async function pruneOtherRosters(keepKey: string): Promise<void> {
  if (typeof browser.storage.local.remove !== 'function') return;
  try {
    const stored = await browser.storage.local.get(null);
    if (!stored || typeof stored !== 'object') return;
    const staleKeys = Object.keys(stored).filter((k) => k.startsWith(ROSTER_PREFIX) && k !== keepKey);
    if (staleKeys.length) await browser.storage.local.remove(staleKeys);
  } catch (e) {
    console.warn('[ProfNudge] failed to prune old roster caches:', e);
  }
}

export async function getRoster(
  school: School,
  { force, onProgress, onFetched }: {
    force?: boolean;
    onProgress?: (loaded: number, total: number) => void;
    onFetched?: (profs: RosterProf[], resultCount: number) => void;
  } = {},
): Promise<RosterProf[]> {
  const key = `${ROSTER_PREFIX}${school.id}`;
  if (!force) {
    const stored = await browser.storage.local.get(key);
    const cached = stored[key] as CachedRoster | undefined;
    if (cached?.profs.length && isFresh(cached.fetchedAt, Date.now())) return cached.profs;
  }
  const { profs, resultCount } = await fetchRoster(school.id, onProgress);
  onFetched?.(profs, resultCount);
  if (profs.length) {
    await pruneOtherRosters(key);
    await browser.storage.local.set({ [key]: { fetchedAt: Date.now(), profs } });
  }
  return profs;
}
