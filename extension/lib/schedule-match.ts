import { matchSchedule, nameQueries } from './match';
import { send } from './messaging';
import type { RosterProf } from './types';

function lastNameWord(name: string): string {
  const words = name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/’/g, "'").replace(/[‐‑]/g, '-').match(/\p{L}+(?:[-']\p{L}+)*/gu) ?? [];
  const last = words.at(-1) ?? '';
  return words.length > 1 && /^(?:jr|sr|ii|iii|iv|v)$/.test(last) ? words.at(-2)! : last;
}

/** Match a pasted schedule to the roster, searching RMP by name for instructors the roster missed. */
export async function findScheduleMatches(text: string, roster: RosterProf[], onNameSearch: () => void) {
  const matches = matchSchedule(text, roster);
  const matchedNames = new Set(matches.flatMap(({ confidence, candidates }) =>
    confidence === 'ambiguous' ? [] : candidates.map((prof) => lastNameWord(prof.lastName))));
  const queries = nameQueries(text).filter((query) => !matchedNames.has(lastNameWord(query))).slice(0, 20);
  const merged = new Map(roster.map((prof) => [prof.rmpId, prof]));
  if (!queries.length) return { matches, searched: merged.size, error: '' };

  onNameSearch();
  let error = '';
  for (const query of queries) {
    const results = await send({ type: 'searchProfessors', text: query });
    if (!results.ok) {
      error = results.error;
      continue;
    }
    for (const prof of results.data as RosterProf[]) merged.set(prof.rmpId, prof);
  }
  return { matches: matchSchedule(text, [...merged.values()]), searched: merged.size, error };
}
