-- Every request to these tables comes from a signed-in student or the service role. Row-level security already
-- hides the rows from visitors, but as an empty list: extension versions up to 0.2.4 carry on as a visitor when a
-- session runs out mid-sync, take that for the truth, and drop unsaved changes. An error makes them retry instead.
revoke all on public.terms, public.tracked_professors, public.user_settings from anon;
