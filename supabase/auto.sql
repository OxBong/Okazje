-- CheckerAuto: paste into Supabase > SQL Editor > New query > Run (once). Same login as Okazje.
-- cars = every car listing the home server has read (Otomoto, OLX, ...); car_verdicts = Claude's verdict per tab;
-- car_jobs = "load photos" / "ask Claude" requests from the page. Tabs live in settings ("autoTabs").
create table if not exists cars (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  key text not null,                    -- site:listing id
  src text not null, title text not null, make text, model text,
  price int, year int, mileage int, fuel text, gearbox text, body text, engine text, power text,
  city text, region text, url text not null, image text, photos jsonb, descr text, specs jsonb,
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  primary key (user_id, key)
);
alter table cars add column if not exists specs jsonb;   -- added 2026-12-08 (full details of a car)
alter table cars add column if not exists power_hp int;  -- added 2026-12-08 (filters)
alter table cars add column if not exists engine_cc int;
alter table cars add column if not exists cond text;      -- added 2026-12-08: new / used / repaired / damaged
alter table cars add column if not exists flags jsonb;    -- red flags (text list)
alter table cars add column if not exists price_was int;  -- added 2026-12-08: previous price when it changed
alter table cars add column if not exists price_at timestamptz;
create index if not exists cars_src on cars (user_id, src);
create index if not exists cars_drop on cars (user_id, price_at desc);
create index if not exists cars_seen on cars (user_id, last_seen);
create index if not exists cars_first on cars (user_id, first_seen desc);
create index if not exists cars_price on cars (user_id, price);
create table if not exists car_verdicts (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  tab text not null, key text not null, verdict text, analysis text,
  created_at timestamptz not null default now(),
  primary key (user_id, tab, key)
);
create table if not exists car_jobs (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  id bigint generated always as identity primary key,
  key text not null, tab text, kind text not null,   -- kind: photos | verdict
  created_at timestamptz not null default now()
);
do $$ declare t text; begin
  foreach t in array array['cars','car_verdicts','car_jobs'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists own on %I', t);
    execute format('create policy own on %I for all using (user_id = auth.uid()) with check (user_id = auth.uid())', t);
    execute format('grant select, insert, update, delete on %I to authenticated', t);
  end loop;
  foreach t in array array['car_verdicts'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = t) then
      execute format('alter publication supabase_realtime add table %I', t);
    end if;
  end loop;
end $$;
-- Listings gone for 30+ days are deleted (the server calls this now and then)
create or replace function cars_cleanup() returns void language sql security invoker as $$
  delete from cars where user_id = auth.uid() and last_seen < now() - interval '30 days';
  delete from car_jobs where user_id = auth.uid() and created_at < now() - interval '1 day';
$$;
grant execute on function cars_cleanup() to authenticated;
