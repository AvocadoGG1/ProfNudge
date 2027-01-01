import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { beforeAll, expect, it } from 'vitest';

// Runs the real migrations in an in-process Postgres, with the few Supabase pieces they rely on.
const DIR = resolve(import.meta.dirname, '../../supabase/migrations');
const A = '00000000-0000-0000-0000-00000000000a';
const B = '00000000-0000-0000-0000-00000000000b';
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
  for (const file of readdirSync(DIR).sort().filter((f) => !f.endsWith('_cron.sql'))) {
    await db.exec(readFileSync(resolve(DIR, file), 'utf8'));
  }
  await db.exec(`insert into auth.users values ('${A}'), ('${B}')`);
  for (const id of [A, B]) await as(id, `insert into terms values ('${id}', 'fall-2026', 'Fall 2026', '2026-12-15')`);
  await addProfs(A, 1, 1);
}, 60_000);

it('keeps each student to their own rows', async () => {
  for (const who of [B, null]) {
    expect((await as(who, `select * from tracked_professors where user_id = '${A}'`)).rows).toEqual([]);
    expect((await as(who, `delete from tracked_professors where user_id = '${A}'`)).affectedRows).toBe(0);
  }
  await expect(as(B, `insert into user_settings values ('${A}', true)`)).rejects.toThrow(/row-level security/);
  await expect(as(A, `update tracked_professors set user_id = '${B}'`)).rejects.toThrow(/row-level security/);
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
});

it('deletes everything with the account', async () => {
  await as(A, 'select delete_my_account()');
  for (const table of ['terms', 'tracked_professors', 'user_settings']) {
    expect((await db.query(`select * from ${table} where user_id = '${A}'`)).rows).toEqual([]);
  }
  expect((await db.query('select id from auth.users')).rows).toEqual([{ id: B }]);
});
