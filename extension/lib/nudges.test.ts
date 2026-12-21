import { describe, expect, it } from 'vitest';
import {
  constantTimeEqual,
  formatNudgeEmail,
  isAuthorizedCron,
  type NudgeDeps,
  type NudgeRow,
  runNudges,
} from '../../supabase/functions/_shared/nudges.ts';
import { isDue, MAX_NUDGES } from '../../supabase/functions/_shared/schedule.ts';

const TODAY = '2026-12-15';
const ENDED = '2026-12-14';

const row = (n: number, over: Partial<NudgeRow> = {}): NudgeRow => ({
  id: `p${String(n).padStart(5, '0')}`,
  user_id: `u${n}`,
  rmp_id: n,
  name: `Prof ${n}`,
  school: 'CSUN',
  nudges_sent: 0,
  last_nudged_at: null,
  terms: { label: 'Fall 2026', end_date: ENDED },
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

  it('waits until the day after end_date to send the first nudge', async () => {
    const t = setup([row(1, { terms: { label: 'Fall 2026', end_date: TODAY } })]);
    expect(await t.run()).toEqual({ due: 0, emailsSent: 0, deferred: 0, failures: [] });
  });
});

describe('formatNudgeEmail', () => {
  const link = (r: NudgeRow) => ({ row: r, done: `https://x.test/done/${r.id}`, skip: `https://x.test/skip/${r.id}` });

  it('uses singular grammar for a single term (even with multiple professors)', () => {
    const one = formatNudgeEmail([link(row(1))], 'https://x.test/unsub');
    expect(one.subject).toBe('How was Prof 1? Leave a 1-minute review');
    expect(one.html).toContain('Your term is over 🎓');
    expect(one.text).toContain('Fall 2026 is over 🎓');

    const twoSameTerm = formatNudgeEmail([link(row(1)), link(row(2))], 'https://x.test/unsub');
    expect(twoSameTerm.subject).toBe('2 professors are waiting for your review');
    expect(twoSameTerm.html).toContain('Your term is over 🎓');
    expect(twoSameTerm.text).toContain('Fall 2026 is over 🎓');
  });

  it('uses plural grammar when professors span multiple ended terms', () => {
    const twoTerms = formatNudgeEmail(
      [link(row(1)), link(row(2, { terms: { label: 'Summer 2026', end_date: '2026-08-20' } }))],
      'https://x.test/unsub',
    );
    expect(twoTerms.html).toContain('Your terms are over 🎓');
    expect(twoTerms.text).toContain('Fall 2026 and Summer 2026 are over 🎓');
    expect(twoTerms.text).not.toContain('is over');

    const threeTerms = formatNudgeEmail(
      [
        link(row(1)),
        link(row(2, { terms: { label: 'Summer 2026', end_date: '2026-08-20' } })),
        link(row(3, { terms: { label: 'Spring 2026', end_date: '2026-05-15' } })),
      ],
      'https://x.test/unsub',
    );
    expect(threeTerms.html).toContain('Your terms are over 🎓');
    expect(threeTerms.text).toContain('Fall 2026, Summer 2026 and Spring 2026 are over 🎓');
  });

  it('derives the reminder limit copy from MAX_NUDGES in both HTML and plain text', () => {
    const def = formatNudgeEmail([link(row(1))], 'https://x.test/unsub');
    expect(def.html).toContain(`You get at most ${MAX_NUDGES} reminders per class.`);
    expect(def.text).toContain(`At most ${MAX_NUDGES} reminders per class.`);

    const custom = formatNudgeEmail([link(row(1))], 'https://x.test/unsub', 5);
    expect(custom.html).toContain('You get at most 5 reminders per class.');
    expect(custom.text).toContain('At most 5 reminders per class.');

    const single = formatNudgeEmail([link(row(1))], 'https://x.test/unsub', 1);
    expect(single.html).toContain('You get at most 1 reminder per class.');
    expect(single.text).toContain('At most 1 reminder per class.');
  });

  it('includes both school and term label in plain text and HTML when both are present', () => {
    const email = formatNudgeEmail(
      [
        link(row(1, { name: 'Dr. Ada', school: 'CSUN', terms: { label: 'Fall 2026', end_date: ENDED } })),
        link(row(2, { name: 'Dr. Ada', school: 'CSUN', terms: { label: 'Summer 2026', end_date: '2026-08-20' } })),
      ],
      'https://x.test/unsub',
    );
    expect(email.text).toContain('👩‍🏫 Dr. Ada\n   CSUN · Fall 2026\n');
    expect(email.text).toContain('👩‍🏫 Dr. Ada\n   CSUN · Summer 2026\n');
    expect(email.html).toContain('>CSUN · Fall 2026</span>');
    expect(email.html).toContain('>CSUN · Summer 2026</span>');
  });

  it('omits the separator cleanly when school or term label is empty', () => {
    const noSchool = formatNudgeEmail([link(row(1, { school: '' }))], 'https://x.test/unsub');
    expect(noSchool.text).toContain('👩‍🏫 Prof 1\n   Fall 2026\n');
    expect(noSchool.text).not.toContain('· Fall 2026');
    expect(noSchool.html).toContain('>Fall 2026</span>');
    expect(noSchool.html).not.toContain(' · Fall 2026');

    const noTerm = formatNudgeEmail(
      [link(row(1, { school: 'CSUN', terms: { label: '', end_date: ENDED } }))],
      'https://x.test/unsub',
    );
    expect(noTerm.text).toContain('👩‍🏫 Prof 1\n   CSUN\n');
    expect(noTerm.text).not.toContain('CSUN ·');
    expect(noTerm.html).toContain('>CSUN</span>');
    expect(noTerm.html).not.toContain('CSUN ·');

    const neither = formatNudgeEmail(
      [link(row(1, { school: '', terms: { label: '', end_date: ENDED } }))],
      'https://x.test/unsub',
    );
    expect(neither.text).toContain('👩‍🏫 Prof 1\n\n   ✏️ Leave a review:');
    expect(neither.html).toContain('<strong>Prof 1</strong><br>\n');
    expect(neither.html).not.toContain(' · ');
  });
});

describe('constantTimeEqual & isAuthorizedCron', () => {
  it('compares strings accurately across equal, different, and differing-length inputs', () => {
    expect(constantTimeEqual('secret', 'secret')).toBe(true);
    expect(constantTimeEqual('', '')).toBe(true);
    expect(constantTimeEqual('secret', 'secreT')).toBe(false);
    expect(constantTimeEqual('secret', 'secret1')).toBe(false);
    expect(constantTimeEqual('secret', 'secret\0')).toBe(false);
    expect(constantTimeEqual('short', 'much-longer')).toBe(false);
  });

  it('returns unconfigured when CRON_SECRET is unset or empty, even if Authorization is Bearer undefined', () => {
    expect(isAuthorizedCron('Bearer undefined', undefined)).toBe('unconfigured');
    expect(isAuthorizedCron('Bearer ', '')).toBe('unconfigured');
    expect(isAuthorizedCron(null, undefined)).toBe('unconfigured');
  });

  it('returns ok only for an exact Bearer token match and forbidden otherwise', () => {
    expect(isAuthorizedCron('Bearer top-secret', 'top-secret')).toBe('ok');
    expect(isAuthorizedCron('Bearer wrong-secret', 'top-secret')).toBe('forbidden');
    expect(isAuthorizedCron('Bearer top-secret ', 'top-secret')).toBe('forbidden');
    expect(isAuthorizedCron('bearer top-secret', 'top-secret')).toBe('forbidden');
    expect(isAuthorizedCron('top-secret', 'top-secret')).toBe('forbidden');
    expect(isAuthorizedCron(null, 'top-secret')).toBe('forbidden');
  });
});
