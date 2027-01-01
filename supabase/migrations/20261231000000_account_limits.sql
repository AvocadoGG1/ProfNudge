-- The daily job loads every due row, with its term label, before it emails anyone. Without these limits
-- one account could store enough to make the job fail for everybody.

update public.terms set label = left(label, 40) where length(label) > 40;
alter table public.terms add constraint terms_label_check check (length(label) <= 40);

create function public.limit_tracked_professors()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (select count(*) from public.tracked_professors where user_id = new.user_id) >= 300 then
    -- check_violation: the extension treats it as a permanent rejection instead of retrying forever.
    raise exception 'You can track at most 300 professors' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger limit_tracked_professors before insert on public.tracked_professors
  for each row execute function public.limit_tracked_professors();
