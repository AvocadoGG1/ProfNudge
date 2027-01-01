-- The daily job loads every due row, with its term label, before it emails anyone. Without these limits
-- one account could store enough to make the job fail for everybody.
-- Safe to run more than once. Accounts already over the limit keep their rows but can't add more.

update public.terms set label = left(label, 40) where length(label) > 40;
alter table public.terms drop constraint if exists terms_label_check;
alter table public.terms add constraint terms_label_check check (length(label) <= 40);

create or replace function public.limit_tracked_professors()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- One request at a time per student. Otherwise parallel requests each see room for 300 more.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new.user_id::text, 0));
  if (select count(*) from public.tracked_professors where user_id = new.user_id) > 300 then
    -- check_violation: the extension treats it as a permanent rejection instead of retrying forever.
    raise exception 'You can track at most 300 professors' using errcode = 'check_violation';
  end if;
  return null;
end;
$$;

-- After, not before: a before trigger also fires for rows that "on conflict do nothing" then skips, so a
-- student with a full list would get an error for a professor who is already saved.
drop trigger if exists limit_tracked_professors on public.tracked_professors;
create trigger limit_tracked_professors after insert on public.tracked_professors
  for each row execute function public.limit_tracked_professors();
