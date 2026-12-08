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
-- added 2026-12-08: fuel use per 100 km. l100_listed = what the listing says; l100 = that, or an estimate from engine, power, body and year
-- (real-world figures, not the catalogue ones; LPG cars in petrol litres; electric = 0 fuel)
alter table cars add column if not exists l100_listed real;
alter table cars add column if not exists l100 real generated always as (
  case
    when l100_listed is not null then l100_listed
    when fuel = 'electric' then 0
    when engine_cc is null and power_hp is null then null
    else round(greatest(3, least(25,
      (case when fuel = 'diesel'
         then 3.2 + 1.3 * coalesce(engine_cc / 1000.0, power_hp / 70.0) + 0.006 * (coalesce(power_hp, engine_cc * 0.06) - 60 * coalesce(engine_cc / 1000.0, power_hp / 70.0))
         else 3.9 + 2.1 * coalesce(engine_cc / 1000.0, power_hp / 85.0) + 0.01 * (coalesce(power_hp, engine_cc * 0.07) - 70 * coalesce(engine_cc / 1000.0, power_hp / 85.0)) end)
      * (case when fuel = 'hybrid' then 0.62 else 1 end)
      * (case when body in ('suv', 'minivan', 'pickup') then 1.1 else 1 end)
      * (case when year < 2005 then 1.08 else 1 end)))::numeric, 1)::real
  end) stored;
create index if not exists cars_l100 on cars (user_id, l100);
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

-- Sharing: other accounts see the car feed of the account whose home server crawls (read only, through a view;
-- the owner keeps reading "cars" directly, so its indexes stay fast). The feed owner is the account with the most cars.
create table if not exists car_feed (owner uuid primary key references auth.users on delete cascade);
alter table car_feed enable row level security;
insert into car_feed select user_id from cars where not exists (select 1 from car_feed) group by user_id order by count(*) desc limit 1;
drop view if exists cars_shared;
create view cars_shared as select * from cars where user_id = (select owner from car_feed limit 1);
revoke all on cars_shared from anon, authenticated;
grant select on cars_shared to authenticated;
-- Numbers for the shared feed (other accounts can't read the owner's crawl status): cars per site + last update
create or replace function car_feed_stats() returns json language sql stable security definer set search_path = public as $$
  select json_build_object('total', coalesce(sum(n), 0), 'at', max(at), 'src', coalesce(json_object_agg(src, n), '{}'::json))
  from (select src, count(*) n, max(last_seen) at from cars
        where user_id = (select owner from car_feed limit 1) and last_seen > now() - interval '5 days' group by src) s;
$$;
revoke all on function car_feed_stats() from public, anon;
grant execute on function car_feed_stats() to authenticated;
-- Cars someone was shown before their full listing was read: the home server reads these first
create table if not exists car_wanted (key text primary key, at timestamptz not null default now());
alter table car_wanted enable row level security;
drop policy if exists feed_owner on car_wanted;
create policy feed_owner on car_wanted for all to authenticated using (auth.uid() = (select owner from car_feed limit 1)) with check (auth.uid() = (select owner from car_feed limit 1));
grant select, delete on car_wanted to authenticated;
create or replace function car_want_details(keys text[]) returns void language sql security definer set search_path = public as $$
  delete from car_wanted where at < now() - interval '2 days';
  insert into car_wanted (key)
    select distinct k from unnest(keys[1:40]) k
    where exists (select 1 from cars c where c.user_id = (select owner from car_feed limit 1) and c.key = k and c.descr is null)
  on conflict (key) do update set at = now();
$$;
revoke all on function car_want_details(text[]) from public, anon;
grant execute on function car_want_details(text[]) to authenticated;
