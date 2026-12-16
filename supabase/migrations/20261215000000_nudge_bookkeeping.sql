-- Keep clients away from the nudge bookkeeping on INSERT too (init.sql only covered UPDATE), and
-- reject values the daily job can't do date math on, such as end_date = '-infinity'.

revoke insert on public.tracked_professors from anon, authenticated;
grant insert (user_id, rmp_id, name, school, term_key, status) on public.tracked_professors to authenticated;

-- Repair anything out of range, so the checks below can be added.
update public.tracked_professors set nudges_sent = least(greatest(nudges_sent, 0), 3)
  where nudges_sent not between 0 and 3;
update public.tracked_professors set last_nudged_at = now()
  where last_nudged_at > now() or last_nudged_at = '-infinity';
update public.terms set end_date = least(greatest(end_date, date '2000-01-01'), date '2100-12-31')
  where end_date not between date '2000-01-01' and date '2100-12-31';

alter table public.tracked_professors
  add constraint nudges_sent_range check (nudges_sent between 0 and 3);
alter table public.terms
  add constraint end_date_range check (end_date between date '2000-01-01' and date '2100-12-31');
