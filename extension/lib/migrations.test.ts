import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { beforeAll, expect, it } from 'vitest';

// Runs the real migrations in an in-process Postgres, with the few Supabase pieces they rely on.
const DIR = resolve(import.meta.dirname, '../../supabase/migrations');
const A = '00000000-0000-0000-0000-00000000000a';
const B = '00000000-0000-0000-0000-00000000000b';
const OLD = '00000000-0000-0000-0000-00000000000c';
const HUGE = '00000000-0000-0000-0000-00000000000d';
let db: PGlite;

/** Run one statement as this signed-in student, or as a signed-out visitor. */
async function as(userId: string | null, sql: string) {
  await db.exec(`set role ${userId ? 'authenticated' : 'anon'}; select set_config('request.jwt.claim.sub', '${userId ?? ''}', false)`);
  try {
    return await db.query<Record<string, unknown>>(sql);
  } finally {
    await db.exec('reset role');
  }
}

const addProfs = (userId: string, from: number, to: number) => as(userId,
  `insert into tracked_professors (user_id, rmp_id, name, term_key) select '${userId}', g, 'P', 'fall-2026' from generate_series(${from}, ${to}) g`);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; grant usage on schema auth, public to anon, authenticated;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on functions to anon, authenticated;
  `);
  // pg_cron and pg_net aren't available here.
  const files = readdirSync(DIR).sort().filter((f) => !f.endsWith('_cron.sql'));
  const run = async (file: string) => void (await db.exec(readFileSync(resolve(DIR, file), 'utf8')));
  const before = files.filter((f) => f < '20261231');
  const added = files.filter((f) => f >= '20261231');
  for (const file of before) await run(file);

  // What a live database may already hold: a normal student, and one over both new limits.
  await db.exec(`
    insert into auth.users values ('${A}'), ('${B}'), ('${OLD}'), ('${HUGE}');
    insert into terms values ('${OLD}', 'fall-2026', 'Fall 2026', '2026-12-15'), ('${OLD}', 'spring-2027', 'Spring 2027', '2027-05-15'),
      ('${HUGE}', 'fall-2026', repeat('é', 5000), '2026-12-15');
    insert into tracked_professors (user_id, rmp_id, name, school, term_key, status, nudges_sent, last_nudged_at) values
      ('${OLD}', 1, 'Ada', 'CSUN', 'fall-2026', 'waiting', 1, '2026-12-16'), ('${OLD}', 2, 'Bob', '', 'fall-2026', 'done', 2, '2026-12-24'),
      ('${OLD}', 1, 'Ada', 'CSUN', 'spring-2027', 'skipped', 0, null);
    insert into tracked_professors (user_id, rmp_id, name, term_key) select '${HUGE}', g, 'P', 'fall-2026' from generate_series(1, 400) g;
    insert into user_settings values ('${OLD}', true);
  `);
  const snapshot = async () => JSON.stringify(await Promise.all([
    db.query(`select * from tracked_professors order by id`), db.query(`select * from user_settings`),
    db.query(`select user_id, term_key, left(label, 40), end_date from terms order by 1, 2`),
  ].map(async (q) => (await q).rows)));
  const data = await snapshot();
  // Twice: someone may have pasted the SQL into the dashboard before running the deploy script.
  for (const file of [...added, ...added]) await run(file);
  expect(await snapshot()).toBe(data);

  for (const id of [A, B]) await as(id, `insert into terms values ('${id}', 'fall-2026', 'Fall 2026', '2026-12-15')`);
  await addProfs(A, 1, 1);
}, 60_000);

it('keeps each student to their own rows', async () => {
  expect((await as(B, `select * from tracked_professors where user_id = '${A}'`)).rows).toEqual([]);
  expect((await as(B, `delete from tracked_professors where user_id = '${A}'`)).affectedRows).toBe(0);
  await expect(as(B, `insert into user_settings values ('${A}', true)`)).rejects.toThrow(/row-level security/);
  await expect(as(A, `update tracked_professors set user_id = '${B}'`)).rejects.toThrow(/row-level security/);
});

// Versions up to 0.2.4 carry on as a visitor when a session runs out mid-sync. An empty answer makes them drop
// saves; an error makes them keep and retry.
it('answers a signed-out visitor with an error, not an empty list', async () => {
  for (const table of ['terms', 'tracked_professors', 'user_settings']) {
    await expect(as(null, `select * from ${table}`)).rejects.toMatchObject({ code: '42501' });
    await expect(as(null, `delete from ${table}`)).rejects.toMatchObject({ code: '42501' });
  }
});

// The daily job loads every due row, with its term label, before it emails anyone.
it('refuses a term label big enough to break the daily job', async () => {
  await expect(as(A, `update terms set label = repeat('x', 5000000)`)).rejects.toMatchObject({ code: '23514' });
});

it('limits how many professors one account can track', async () => {
  await expect(addProfs(A, 100, 5000)).rejects.toMatchObject({ code: '23514' });
  await addProfs(A, 2, 300);
  await expect(addProfs(A, 301, 301)).rejects.toMatchObject({ code: '23514' });
  await addProfs(B, 1, 1); // someone else's rows don't count
  // Saving one that is already there is how the extension retries, so a full list must not reject it.
  await as(A, `insert into tracked_professors (user_id, rmp_id, name, term_key) values ('${A}', 1, 'P', 'fall-2026')
    on conflict (user_id, rmp_id, term_key) do nothing`);
});

it('lets an account that was already over the limit keep using its list', async () => {
  await expect(addProfs(HUGE, 401, 401)).rejects.toMatchObject({ code: '23514' });
  expect((await as(HUGE, `update tracked_professors set status = 'done' where rmp_id <= 200`)).affectedRows).toBe(200);
  await as(HUGE, `update terms set end_date = '2026-12-20'`);
  await as(HUGE, `delete from tracked_professors where rmp_id <= 101`);
  await addProfs(HUGE, 1, 1);
});

it('deletes everything with the account', async () => {
  await as(A, 'select delete_my_account()');
  for (const table of ['terms', 'tracked_professors', 'user_settings']) {
    expect((await db.query(`select * from ${table} where user_id = '${A}'`)).rows).toEqual([]);
  }
  expect((await db.query('select id from auth.users')).rows).not.toContainEqual({ id: A });
});
