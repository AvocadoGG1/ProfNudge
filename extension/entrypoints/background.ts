import * as api from '@/lib/api';
import type { Reply } from '@/lib/messaging';
import { schoolById, searchSchools, searchTeachers } from '@/lib/rmp';
import { getRoster } from '@/lib/roster';
import { createStore, type Local } from '@/lib/sync';
import { friendlyErrorMessage } from '@/lib/sync-errors';
import { STATE_KEY, type Msg, type RosterProgress } from '@/lib/types';

const store = createStore({
  api,
  storage: {
    load: async () => (await browser.storage.local.get(STATE_KEY))[STATE_KEY] as Partial<Local> | undefined,
    save: (s) => browser.storage.local.set({ [STATE_KEY]: s }),
  },
});

type Query = Extract<Msg, { type: 'searchSchools' | 'schoolById' | 'loadRoster' | 'searchProfessors' }>;

function reportRosterProgress(loaded: number, total: number) {
  const progress: RosterProgress = { type: 'rosterProgress', loaded, total };
  void browser.runtime.sendMessage(progress).catch(() => {});
}

async function handleQuery(msg: Query): Promise<Reply> {
  let result: Promise<unknown>;
  if (msg.type === 'searchSchools') {
    result = searchSchools(msg.text).then((schools) => {
      console.info('[ProfNudge] school search returned', schools.length);
      return schools;
    });
  } else if (msg.type === 'schoolById') {
    result = schoolById(msg.legacyId);
  } else {
    const { school } = await store.state();
    if (!school) throw new Error('Pick your school first.');
    result = msg.type === 'loadRoster'
      ? getRoster(school, {
        force: msg.force,
        onProgress: reportRosterProgress,
        onFetched: (profs, resultCount) => console.info('[ProfNudge] roster', school.name, profs.length, 'of', resultCount),
      })
      : searchTeachers(msg.text, school.id);
  }
  const data = await result.catch((error) => {
    console.warn('[ProfNudge] RMP request failed:', error);
    throw new Error("Couldn't reach Rate My Professors. You can still open a professor's page and click Track.");
  });
  return { ok: true, state: await store.state(), data };
}

export default defineBackground(() => {
  browser.runtime.onMessage.addListener((msg: Msg | RosterProgress, _sender, sendResponse) => {
    if (msg.type === 'rosterProgress') return;
    let reply: Promise<Reply>;
    if (msg.type === 'searchSchools' || msg.type === 'schoolById' || msg.type === 'loadRoster' || msg.type === 'searchProfessors') {
      reply = handleQuery(msg);
    } else {
      reply = store.handle(msg);
    }
    reply
      .catch(async (e): Promise<Reply> => ({ ok: false, error: friendlyErrorMessage(e), state: await store.state().catch(() => undefined) }))
      .then(sendResponse);
    return true; // async response
  });
});
