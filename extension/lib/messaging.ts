import type { AppState, Msg, SyncNotice } from './types';

/** `data` carries query results (searchSchools, loadRoster, searchProfessors). */
export type Reply =
  | { ok: true; state: AppState; data?: unknown; notice?: SyncNotice }
  | { ok: false; error: string; state?: AppState };

export function send(msg: Msg): Promise<Reply> {
  return browser.runtime.sendMessage(msg);
}
