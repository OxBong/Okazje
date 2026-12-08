-- CheckerAuto: cars found for you. Paste into Supabase > SQL Editor > New query > Run (once).
-- Uses the same login as Okazje. Search settings live in the existing "settings" table (autoProfile, autoStatus).
create table if not exists car_hits (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  id bigint generated always as identity primary key,
  key text not null,                    -- site + listing id, so a car is only stored once
  data jsonb not null,
  created_at timestamptz not null default now(),
  unique (user_id, key)
);
alter table car_hits enable row level security;
drop policy if exists own on car_hits;
create policy own on car_hits for all using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on car_hits to authenticated;

do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'car_hits') then
    alter publication supabase_realtime add table car_hits;
  end if;
end $$;
