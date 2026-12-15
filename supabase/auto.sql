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
-- cars_l100 / cars_seen / cars_geo: rebuilt without user_id at the bottom (2026-12-11, half the size)
create index if not exists cars_src on cars (user_id, src);
create index if not exists cars_drop on cars (user_id, price_at desc);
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
    execute format('create policy own on %I for all using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))', t);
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
-- Numbers for the shared feed (other accounts can't read the owner's crawl status): cars per site + last update.
-- Counting 190k cars on every page load was slow on the small free database, so the per-site counts are kept in
-- car_feed_cache (refreshed hourly by car_market_refresh) and the total/time come from the server's own status.
create table if not exists car_feed_cache (id int primary key default 1, src json, at timestamptz);
alter table car_feed_cache enable row level security;
create or replace function car_feed_stats() returns json language sql stable security definer set search_path = public as $$
  select json_build_object('total', coalesce((s.value->>'total')::int, 0), 'at', s.value->>'at', 'src', coalesce((select src from car_feed_cache where id = 1), '{}'::json))
  from (select (select value from settings where key = 'autoCrawl' and user_id = (select owner from car_feed limit 1)) value) s;
$$;
revoke all on function car_feed_stats() from public, anon;
grant execute on function car_feed_stats() to authenticated;
-- Where the home server's archive is (server/archive.mjs; tunnel address + read key, set by the server): for everyone who reads the feed
create or replace function car_archive() returns jsonb language sql stable security definer set search_path = public as $$
  select value from settings where key = 'autoArchive' and user_id = (select owner from car_feed limit 1) $$;
revoke all on function car_archive() from public, anon;
grant execute on function car_archive() to authenticated;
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

-- =====================================================================================================================
-- Market memory (added 2026-12-09). Every price change and every car that leaves the sites is kept, so "fair price",
-- deal score, time-to-sell and the offer helper get more accurate the longer the server runs.
--   car_prices : each price a listing had (first price + every change)            <- trigger on cars
--   car_sold   : a snapshot of every car that left (removed = confirmed gone, expired = not seen for 10 days)  <- trigger on delete
--   car_market : median asking price per model + fuel + year (±1), with a mileage slope  <- car_market_refresh(), hourly (market.yml)
--   cars.seg   : "make model" read from the title (car_seg); cars.lat/lon from the town (car_places, supabase/places.csv)
-- =====================================================================================================================
set statement_timeout = 0;
alter table cars add column if not exists seg text;          -- "skoda octavia"
alter table cars add column if not exists lat real;          -- where the car is (town, else middle of the region / country)
alter table cars add column if not exists lon real;
alter table cars add column if not exists geo_q smallint;    -- 1 = town, 2 = region middle, 3 = country middle
alter table cars add column if not exists fair int;          -- what similar cars ask (mileage-adjusted median)
alter table cars add column if not exists deal smallint;     -- % vs fair: -12 = 12% cheaper (abroad: counting import costs)
alter table cars add column if not exists deal_n int;        -- how many cars the fair price comes from
alter table cars add column if not exists fresh boolean;     -- first found on a site's "newest" page, so first_seen ≈ listing date
alter table cars add column if not exists checked_at timestamptz;  -- last "is it still listed?" check by the server
alter table cars add column if not exists relist jsonb;      -- the same car was listed before: {at, first, price, km, src, via}
create index if not exists cars_deal on cars (user_id, deal);
create index if not exists cars_seg on cars (user_id, seg, year);

create or replace function car_norm(t text) returns text language sql immutable as $$
  select trim(regexp_replace(translate(lower(coalesce(t, '')), 'ąćęłńóśźżäöüéèëšžčřýáíúů', 'acelnoszzaoueeeszcryaiuu'), '[^a-z0-9]+', ' ', 'g'))
$$;
create or replace function car_vin(sp jsonb) returns text language sql immutable as $$
  select upper(regexp_replace(value, '[\s-]', '', 'g')) from jsonb_each_text(coalesce(sp, '{}'::jsonb))
  where lower(key) ~ '(^|[^a-z])vin([^a-z]|$)' and length(regexp_replace(value, '[\s-]', '', 'g')) = 17 limit 1
$$;

-- makes and the words people write for them
create table if not exists car_makes (alias text primary key, make text not null);
insert into car_makes (alias, make) select a, coalesce(m, a) from (values
  ('abarth',null),('acura',null),('aixam',null),('alfa romeo',null),('alfa','alfa romeo'),('alpine',null),('aston martin',null),('audi',null),('bentley',null),('bmw',null),('byd',null),
  ('cadillac',null),('chevrolet',null),('chevy','chevrolet'),('chrysler',null),('citroen',null),('cupra',null),('dacia',null),('daewoo',null),('daihatsu',null),('dodge',null),('ds',null),
  ('ferrari',null),('fiat',null),('ford',null),('genesis',null),('honda',null),('hummer',null),('hyundai',null),('infiniti',null),('isuzu',null),('iveco',null),('jaecoo',null),('jaguar',null),
  ('jeep',null),('kia',null),('lada',null),('lamborghini',null),('lancia',null),('land rover',null),('landrover','land rover'),('range rover','land rover'),('lexus',null),('lincoln',null),
  ('lotus',null),('maserati',null),('maxus',null),('mazda',null),('mclaren',null),('mercedes benz','mercedes-benz'),('mercedes','mercedes-benz'),('mercedes-benz','mercedes-benz'),
  ('mg',null),('microcar',null),('mini',null),('mitsubishi',null),('nissan',null),('omoda',null),('opel',null),('peugeot',null),('polestar',null),('polonez',null),('porsche',null),('ram',null),
  ('renault',null),('rover',null),('saab',null),('seat',null),('skoda',null),('smart',null),('ssangyong',null),('ssang yong','ssangyong'),('kgm','ssangyong'),('subaru',null),('suzuki',null),
  ('tesla',null),('toyota',null),('volkswagen',null),('vw','volkswagen'),('volvo',null),('leapmotor',null),('xpeng',null),('baic',null),('dfsk',null),('syrena',null)
) v(a, m) on conflict (alias) do update set make = excluded.make;

-- "make model" from the title (the make column helps when the title doesn't say it). Model names are made comparable:
-- BMW 320d / Seria 3 -> "bmw 3", Mercedes C 200 / Klasa C -> "mercedes-benz c", VW Golf -> "volkswagen golf".
create or replace function car_seg(title text, mk text, md text) returns text language plpgsql stable as $$
declare w text[]; n int; i int; j int := 0; m text; m0 text; mo text;
begin
  if mk is not null then select make into m0 from car_makes where alias = car_norm(mk); end if;
  w := regexp_split_to_array(car_norm(title), ' '); n := coalesce(array_length(w, 1), 0);
  for i in 1..least(n, 8) loop
    if i < n then select make into m from car_makes where alias = w[i] || ' ' || w[i + 1] and (m0 is null or make = m0); end if;
    if m is not null then j := i + 2; exit; end if;
    select make into m from car_makes where alias = w[i] and (m0 is null or make = m0);
    if m is not null then j := i + 1; exit; end if;
  end loop;
  if m is null then m := m0; end if;
  if m is null then return null; end if;
  if j > 0 and j <= n then
    mo := w[j];
    if mo in ('seria', 'series', 'klasa', 'class', 'model', 'typ', 'type', 'rover') and j < n then mo := w[j + 1]; end if;
  elsif md is not null then
    mo := split_part(regexp_replace(car_norm(md), '^(seria|series|klasa|class) ', ''), ' ', 1);
  end if;
  if mo is null or mo = '' or mo ~ '^(19|20)\d\d$' or mo in ('benz', 'romeo') then return null; end if;
  if m = 'bmw' and mo ~ '^[1-8]\d\d[a-z]{0,3}$' then mo := left(mo, 1); end if;                       -- 320d -> 3
  if m = 'mercedes-benz' and mo ~ '^[a-z]{1,3}\d{2,3}[a-z]{0,3}$' then mo := substring(mo from '^[a-z]+'); end if;   -- c200 -> c
  return m || ' ' || mo;
end $$;

-- towns: supabase/places.csv (GeoNames), loaded by the Database update workflow
create table if not exists car_places (norm text not null, name text not null, region text not null, lat real not null, lon real not null, primary key (norm, region));
create index if not exists car_places_region on car_places (region);
alter table car_places enable row level security;
drop policy if exists read on car_places;
create policy read on car_places for select to authenticated using (true);
grant select on car_places to authenticated;
create or replace function car_geo(city text, region text, src text, out lat real, out lon real, out q smallint) language plpgsql stable as $$
declare cc text := substring(src from ' (DE|AT|NL|BE)$'); cn text;
begin
  if cc is not null then
    select x.la, x.lo into lat, lon from (values ('DE', 51.17, 10.45), ('AT', 47.6, 14.1), ('NL', 52.2, 5.6), ('BE', 50.6, 4.6)) x(c, la, lo) where x.c = cc;
    q := 3; return;
  end if;
  if city is not null then
    cn := car_norm(split_part(split_part(city, ',', 1), '(', 1));
    select p.lat, p.lon into lat, lon from car_places p where p.norm = cn order by (p.region = car_geo.region) desc nulls last limit 1;
    if lat is not null then q := 1; return; end if;
  end if;
  if region is not null then
    select avg(p.lat), avg(p.lon) into lat, lon from car_places p where p.region = car_geo.region;
    if lat is not null then q := 2; end if;
  end if;
end $$;

-- every price a listing had
create table if not exists car_prices (
  user_id uuid not null references auth.users on delete cascade, key text not null, price int not null, at timestamptz not null default now(),
  primary key (user_id, key, at)
);
-- cars that left the sites (the last asking price is the best guess of what it sold for)
create table if not exists car_sold (
  user_id uuid not null references auth.users on delete cascade, key text not null,
  src text, title text, seg text, make text, model text, year int, mileage int, fuel text, gearbox text, body text, power_hp int, engine_cc int,
  cond text, region text, city text, lat real, lon real, vin text, url text, image text,
  first_price int, last_price int, price_changes int, fair int, deal smallint, fresh boolean,
  first_seen timestamptz, last_seen timestamptz, gone_at timestamptz not null default now(), why text,   -- removed | expired
  primary key (user_id, key)
);
create index if not exists car_sold_seg on car_sold (user_id, seg, year);
create index if not exists car_sold_gone on car_sold (user_id, gone_at desc);
create index if not exists car_sold_vin on car_sold (user_id, vin) where vin is not null;
-- power band: 1 <75 HP, 2 75-104, 3 105-139, 4 140-189, 5 190-259, 6 260+ (0 = any power)
create or replace function car_pw(hp int) returns smallint language sql immutable as $$
  select case when hp is null or hp < 20 then 0 when hp < 75 then 1 when hp < 105 then 2 when hp < 140 then 3 when hp < 190 then 4 when hp < 260 then 5 else 6 end::smallint
$$;
do $$ begin   -- 2026-12-09: power bands added to the key (the table is rebuilt every hour anyway)
  if exists (select 1 from information_schema.tables where table_name = 'car_market') and not exists (select 1 from information_schema.columns where table_name = 'car_market' and column_name = 'pw') then drop table car_market; end if;
end $$;
create table if not exists car_market (
  user_id uuid not null references auth.users on delete cascade, seg text not null, fuel text not null, pw smallint not null default 0, year int not null,   -- fuel '*' = any fuel, pw 0 = any power
  n int, n_sold int, med_price int, p25 int, p75 int, med_km int, slope real, updated timestamptz default now(),
  primary key (user_id, seg, fuel, pw, year)
);
do $$ declare t text; begin
  foreach t in array array['car_prices','car_sold','car_market'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists own on %I', t);
    execute format('create policy own on %I for all using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))', t);
    execute format('grant select, insert, update, delete on %I to authenticated', t);
  end loop;
end $$;
-- other accounts read the feed owner's market memory (read only)
drop view if exists car_sold_shared; create view car_sold_shared as select * from car_sold where user_id = (select owner from car_feed limit 1);
drop view if exists car_prices_shared; create view car_prices_shared as select * from car_prices where user_id = (select owner from car_feed limit 1);
revoke all on car_sold_shared, car_prices_shared from anon, authenticated;
grant select on car_sold_shared, car_prices_shared to authenticated;

-- ---- slim copy: the home server's archive (server/archive.mjs) keeps the full description/details/photos (90 days after a car is gone);
-- Supabase keeps a short version so it stays under the free 500 MB (the app reads the full one from the server) ----
create or replace function car_slim_specs(sp jsonb) returns jsonb language sql immutable as $$
  select case when sp is null or jsonb_typeof(sp) <> 'object' then sp else coalesce((select jsonb_object_agg(key, left(value, 60)) from (
    select key, value, row_number() over (order by (lower(key) ~ '(^|[^a-z])vin([^a-z]|$)') desc, length(value)) r from jsonb_each_text(sp)) x
    where r <= 16 or lower(key) ~ '(^|[^a-z])vin([^a-z]|$)'), '{}'::jsonb) end $$;
create or replace function car_slim_descr(d text) returns text language sql immutable as $$
  select case when length(d) > 420 then left(d, 400) || '…' else d end $$;
create or replace function car_slim_batch(lim int default 5000) returns int language plpgsql as $$
declare cnt int;
begin
  with l as (select key, user_id from cars where length(descr) > 420 or (specs is not null and jsonb_typeof(specs) = 'object' and (select count(*) from jsonb_object_keys(specs)) > 16)
    or jsonb_array_length(case when jsonb_typeof(photos) = 'array' then photos else '[]' end) > 8 limit lim for update skip locked),
  u as (update cars c set descr = c.descr from l where c.user_id = l.user_id and c.key = l.key returning 1)   -- the before trigger slims it
  select count(*) into cnt from u; return cnt;
end $$;
revoke all on function car_slim_batch(int) from public, anon, authenticated;

-- ---- privacy: no seller personal data is kept (GDPR; same rules as web/auto/privacy.js). Phone numbers and e-mails are cut
-- out of descriptions, spec rows about the seller (name, phone, address, contact) are dropped ----
create or replace function car_priv_text(d text) returns text language sql immutable as $$
  select case when d is null then null else
    regexp_replace(regexp_replace(regexp_replace(regexp_replace(d,
      '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}', '[e-mail usunięty]', 'g'),
      '(\+|\y00)[0-9]{2,3}[ ./-]?(\(?[0-9]{1,4}\)?[ ./-]?){2,5}[0-9]{2,4}(?![0-9])', '[tel. usunięty]', 'g'),
      '(\y48[ .-]?)?\y[0-9]{3}[ .-]?[0-9]{3}[ .-]?[0-9]{3}(?![0-9.,a-z]| ?(km|zł|zl|pln|eur|€|cm|kg|kw))', '[tel. usunięty]', 'gi'),
      '\(?\y[0-9]{2}\)?[ .-][0-9]{3}[ .-][0-9]{2}[ .-][0-9]{2}(?![0-9.,a-z])', '[tel. usunięty]', 'g') end $$;
create or replace function car_priv_key(k text) returns boolean language sql immutable as $$
  select k ~* 'sprzedaj|sprzedawc|seller|verk[aä]ufer|verkoper|vendeur|venditore|h[aä]ndler|dealer|kontakt|contact|telefon|phone|\ytel\y|e-?mail|whats ?app|adres|address|anschrift|stra(ss|ß)e|ulica|imi[eę]|nazwisk|\yname\y|osoba|ansprechpartner|firma|company|\ynip\y|regon' $$;
create or replace function car_priv_specs(sp jsonb) returns jsonb language sql immutable as $$
  select case when sp is null or jsonb_typeof(sp) <> 'object' then sp else coalesce((select jsonb_object_agg(key, case when jsonb_typeof(value) = 'string' then to_jsonb(car_priv_text(value #>> '{}')) else value end)
    from jsonb_each(sp) where not car_priv_key(key)), '{}'::jsonb) end $$;
-- one-time clean-up of rows saved before this (the Database update workflow calls it until it returns 0)
create or replace function car_privacy_batch(lim int default 5000) returns int language plpgsql as $$
declare cnt int;
begin
  with l as (select key, user_id from cars where (descr is not null and descr is distinct from car_priv_text(descr))
    or (specs is not null and specs is distinct from car_priv_specs(specs)) limit lim for update skip locked),
  u as (update cars c set descr = c.descr from l where c.user_id = l.user_id and c.key = l.key returning 1)   -- the before trigger cleans it
  select count(*) into cnt from u; return cnt;
end $$;
revoke all on function car_privacy_batch(int) from public, anon, authenticated;

-- ---- triggers on cars ----
create or replace function cars_before() returns trigger language plpgsql as $$
declare g record;
begin
  if tg_op = 'INSERT' or new.title is distinct from old.title or new.make is distinct from old.make then new.seg := car_seg(new.title, new.make, new.model); end if;
  if tg_op = 'INSERT' or new.city is distinct from old.city or new.region is distinct from old.region then
    select * into g from car_geo(new.city, new.region, new.src); new.lat := g.lat; new.lon := g.lon; new.geo_q := g.q;
  end if;
  if tg_op = 'UPDATE' then new.fresh := coalesce(old.fresh, new.fresh); end if;   -- "found on a newest page" is decided once
  new.descr := car_slim_descr(car_priv_text(new.descr)); new.specs := car_slim_specs(car_priv_specs(new.specs));
  if new.flags = '[]'::jsonb then new.flags := null; end if;   -- no red flag = null (the page's "hide red-flagged" filter is flags is null)
  if jsonb_typeof(new.photos) = 'array' and jsonb_array_length(new.photos) > 8 then new.photos := (select jsonb_agg(v) from (select v from jsonb_array_elements(new.photos) with ordinality e(v, i) order by i limit 8) x); end if;
  return new;
end $$;
drop trigger if exists cars_before on cars;
create trigger cars_before before insert or update on cars for each row execute function cars_before();

-- the same car listed before (by VIN, else model + year + fuel + mileage within 1% + same town): remember the old listing
create or replace function car_relist_check(c cars) returns void language plpgsql security definer set search_path = public as $$
declare o record; v text := car_vin(c.specs);
begin
  if c.relist is not null then return; end if;
  select s.*, case when v is not null and s.vin = v then 'vin' else 'match' end via into o from car_sold s
  where s.user_id = c.user_id and s.key <> c.key and s.gone_at > now() - interval '180 days' and (
    (v is not null and s.vin = v) or
    (c.seg is not null and s.seg = c.seg and s.year = c.year and s.mileage > 1000 and c.mileage > 1000
      and abs(s.mileage - c.mileage) <= greatest(1500, s.mileage * 0.01) and coalesce(s.fuel, '') = coalesce(c.fuel, '')
      and (s.city is null or c.city is null or car_norm(s.city) = car_norm(c.city))))
  order by (v is not null and s.vin = v) desc, s.gone_at desc limit 1;
  if not found then return; end if;
  update cars set relist = jsonb_build_object('at', o.gone_at, 'first', o.first_seen, 'price', o.last_price, 'first_price', o.first_price,
    'km', o.mileage, 'src', o.src, 'via', o.via, 'url', o.url) where user_id = c.user_id and key = c.key;
end $$;
create or replace function cars_after_ins() returns trigger language plpgsql security definer set search_path = public as $$
declare s record;
begin
  if new.price is not null then insert into car_prices (user_id, key, price, at) values (new.user_id, new.key, new.price, now()) on conflict do nothing; end if;
  select * into s from car_sold where user_id = new.user_id and key = new.key;
  if found then   -- the same listing is back (it was only hidden for a while): keep its history
    update cars set first_seen = least(s.first_seen, new.first_seen), fresh = coalesce(s.fresh, new.fresh) where user_id = new.user_id and key = new.key;
    delete from car_sold where user_id = new.user_id and key = new.key;
    return null;
  end if;
  perform car_relist_check(new);
  return null;
end $$;
drop trigger if exists cars_after_ins on cars;
create trigger cars_after_ins after insert on cars for each row execute function cars_after_ins();
create or replace function cars_after_upd() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.price is distinct from old.price and new.price is not null then
    insert into car_prices (user_id, key, price, at) values (new.user_id, new.key, new.price, now()) on conflict do nothing;
  end if;
  if car_vin(new.specs) is not null and car_vin(old.specs) is null then perform car_relist_check(new); end if;
  return null;
end $$;
drop trigger if exists cars_after_upd on cars;
create trigger cars_after_upd after update of price, specs on cars for each row
  when (new.price is distinct from old.price or new.specs is distinct from old.specs) execute function cars_after_upd();
-- a car leaves the list: keep a snapshot. Confirmed gone (the server checked it in the last hour) = "removed" at about the
-- middle of last seen..now; otherwise "expired" (not seen for days) at its last sighting.
create or replace function cars_archive() returns trigger language plpgsql security definer set search_path = public as $$
declare fp int; nc int; conf boolean := old.checked_at > now() - interval '1 hour' or old.last_seen > now() - interval '1 day';
begin
  if old.price is null then return old; end if;
  select (array_agg(price order by at))[1], count(*) into fp, nc from car_prices where user_id = old.user_id and key = old.key;
  insert into car_sold (user_id, key, src, title, seg, make, model, year, mileage, fuel, gearbox, body, power_hp, engine_cc, cond, region, city, lat, lon, vin, url, image,
    first_price, last_price, price_changes, fair, deal, fresh, first_seen, last_seen, gone_at, why)
  values (old.user_id, old.key, old.src, old.title, old.seg, old.make, old.model, old.year, old.mileage, old.fuel, old.gearbox, old.body, old.power_hp, old.engine_cc,
    old.cond, old.region, old.city, old.lat, old.lon, car_vin(old.specs), old.url, old.image,
    coalesce(fp, old.price_was, old.price), old.price, greatest(coalesce(nc, 1) - 1, case when old.price_was is not null then 1 else 0 end), old.fair, old.deal, old.fresh,
    old.first_seen, old.last_seen, case when conf then old.last_seen + (now() - old.last_seen) / 2 else old.last_seen end, case when conf then 'removed' else 'expired' end)
  on conflict (user_id, key) do update set last_price = excluded.last_price, gone_at = excluded.gone_at, why = excluded.why, last_seen = excluded.last_seen;
  return old;
end $$;
drop trigger if exists cars_archive on cars;
create trigger cars_archive before delete on cars for each row execute function cars_archive();

-- the server found a listing gone (404, redirect to search, "ogłoszenie nieaktywne"): archive it as removed
create or replace function car_gone(keys text[]) returns int language sql security invoker as $$
  update cars set checked_at = now() where user_id = auth.uid() and key = any(keys);
  with d as (delete from cars where user_id = auth.uid() and key = any(keys) returning 1) select count(*)::int from d;
$$;
grant execute on function car_gone(text[]) to authenticated;
-- listings gone for 10+ days are archived as expired (was 30 days and dropped)
create or replace function cars_cleanup() returns void language sql security invoker as $$
  delete from car_jobs where user_id = auth.uid() and created_at < now() - interval '1 day';
$$;

-- ---- the market: medians per model + fuel + year±1 from cars for sale now and cars that left in the last 180 days ----
create or replace function car_market_refresh() returns json language plpgsql security definer set search_path = public as $$
declare o uuid := (select owner from car_feed limit 1); n_exp int; n_seg int;
begin
  if o is null then return null; end if;
  with l as (select key from cars where user_id = o and last_seen < now() - interval '10 days' for update skip locked),
       d as (delete from cars c using l where c.user_id = o and c.key = l.key returning 1) select count(*) into n_exp from d;
  delete from car_prices p where p.user_id = o and p.at < now() - interval '400 days';
  delete from car_sold s where s.user_id = o and s.gone_at < now() - interval '400 days';
  -- 90 days after a car left: keep its numbers for market stats, drop what points to the listing (VIN, link, photo)
  update car_sold s set vin = null, url = null, image = null where s.user_id = o and s.gone_at < now() - interval '90 days' and (s.vin is not null or s.url is not null or s.image is not null);
  drop table if exists obs;
  create temp table obs on commit drop as
    select seg, coalesce(fuel, '') fuel, car_pw(power_hp) pw, year, mileage, price::float8 price, false sold from cars
      where user_id = o and seg is not null and year is not null and price between 2000 and 3000000 and coalesce(cond, 'used') = 'used'
        and src !~ ' (DE|AT|NL|BE)$' and last_seen > now() - interval '5 days'
    union all
    select seg, coalesce(fuel, ''), car_pw(power_hp), year, mileage, last_price, true from car_sold
      where user_id = o and seg is not null and year is not null and last_price between 2000 and 3000000 and coalesce(cond, 'used') = 'used'
        and src !~ ' (DE|AT|NL|BE)$' and gone_at > now() - interval '180 days';
  delete from car_market where user_id = o;
  insert into car_market (user_id, seg, fuel, pw, year, n, n_sold, med_price, p25, p75, med_km, slope)
  select o, k.seg, k.fuel, k.pw, k.year, count(*), count(*) filter (where b.sold),
    percentile_cont(0.5) within group (order by b.price), percentile_cont(0.25) within group (order by b.price), percentile_cont(0.75) within group (order by b.price),
    percentile_cont(0.5) within group (order by b.mileage),
    case when count(b.mileage) >= 15 then greatest(-0.000006, least(0, regr_slope(ln(b.price), b.mileage))) else -0.000003 end
  from (select distinct seg, fuel, pw, year from obs where pw > 0 union select distinct seg, fuel, 0::smallint, year from obs union select distinct seg, '*', 0::smallint, year from obs) k
  join obs b on b.seg = k.seg and b.year between k.year - 1 and k.year + 1 and (k.fuel = '*' or b.fuel = k.fuel) and (k.pw = 0 or b.pw = k.pw)
  group by k.seg, k.fuel, k.pw, k.year having count(*) >= 5;
  get diagnostics n_seg = row_count;
  insert into car_feed_cache (id, src, at)
    select 1, coalesce(json_object_agg(src, n), '{}'::json), now() from (select src, count(*) n from cars where user_id = o and last_seen > now() - interval '5 days' group by src) x
    on conflict (id) do update set src = excluded.src, at = excluded.at;
  return json_build_object('expired', n_exp, 'market_rows', n_seg);
end $$;
revoke all on function car_market_refresh() from public, anon, authenticated;

-- fair price + deal score per car, in batches (the workflow calls it until it returns 0). Rows the crawler is writing
-- right now are skipped (skip locked) and done next time, so this never deadlocks with the home server.
create or replace function car_deals_batch(lim int default 10000) returns int language plpgsql security definer set search_path = public as $$
declare o uuid := (select owner from car_feed limit 1); cnt int;
begin
  if o is null then return 0; end if;
  with f as (   -- the best market row (own fuel with 8+ cars, else any fuel with 6+), adjusted for the car's mileage
    select c.key, m.n, case when m.seg is not null then round(exp(ln(m.med_price) + greatest(-0.35, least(0.35, coalesce(m.slope, -0.000003) * (coalesce(c.mileage, m.med_km) - m.med_km)))))::int end fair,
      case when c.src ~ ' (DE|AT|NL|BE)$' then   -- abroad: compare what it costs registered here (excise + transport + fees)
        c.price * (1 + case when c.fuel = 'electric' then 0 when c.fuel = 'hybrid' then (case when c.engine_cc > 2000 then 0.093 else 0.0155 end)
                            else (case when c.engine_cc > 2000 then 0.186 else 0.031 end) end)
          + case substring(c.src from '[A-Z]{2}$') when 'DE' then 2000 when 'AT' then 2800 when 'NL' then 3000 else 3200 end + 950
      else c.price end cost, c.fair old_fair, c.deal old_deal, c.deal_n old_n
    from cars c left join lateral (
      select * from car_market m where m.user_id = o and m.seg = c.seg and m.year = c.year and (
        m.fuel = coalesce(c.fuel, '') and m.pw > 0 and m.pw = car_pw(c.power_hp) and m.n >= 8 or m.fuel = coalesce(c.fuel, '') and m.pw = 0 and m.n >= 8 or m.fuel = '*' and m.pw = 0 and m.n >= 6)
      order by (m.pw = 0), (m.fuel = '*') limit 1) m on c.seg is not null and c.price > 0 and coalesce(c.cond, 'used') = 'used'
    where c.user_id = o
  ), f2 as (   -- a price under 30% or over 4x the market is a typo, a parts car or a lease: no score
    select key, n, fair, case when fair > 0 and cost between fair * 0.3 and fair * 4 then greatest(-99, least(999, round((cost - fair) * 100.0 / fair)))::smallint end deal, old_fair, old_deal, old_n from f
  ), d as (
    select key, fair, deal, case when fair is null then null else n end n from f2
    where old_fair is distinct from fair or old_deal is distinct from deal or old_n is distinct from (case when fair is null then null else n end)
  ), l as (
    select c.key from cars c join d on d.key = c.key where c.user_id = o order by c.key limit lim for update of c skip locked
  ), u as (
    update cars c set fair = d.fair, deal = d.deal, deal_n = d.n from d join l on l.key = d.key where c.user_id = o and c.key = d.key returning 1
  ) select count(*) into cnt from u;
  return cnt;
end $$;
revoke all on function car_deals_batch(int) from public, anon, authenticated;
-- the same, one slice of cars at a time in key order (returns the slice's last key, null when all done): each call only looks at
-- its own slice, so a full pass is ~25 quick calls. car_deals_batch looked at every car on every call (6+ min each, 30-min update ran out).
create or replace function car_deals_range(lim int, after text) returns text language plpgsql security definer set search_path = public as $$
declare o uuid := (select owner from car_feed limit 1); last text; cnt int;
begin
  if o is null then return null; end if;
  select max(key) into last from (select key from cars where user_id = o and key > coalesce(after, '') order by key limit lim) s;
  if last is null then return null; end if;
  with f as (   -- the best market row (own fuel with 8+ cars, else any fuel with 6+), adjusted for the car's mileage
    select c.key, m.n, case when m.seg is not null then round(exp(ln(m.med_price) + greatest(-0.35, least(0.35, coalesce(m.slope, -0.000003) * (coalesce(c.mileage, m.med_km) - m.med_km)))))::int end fair,
      case when c.src ~ ' (DE|AT|NL|BE)$' then   -- abroad: compare what it costs registered here (excise + transport + fees)
        c.price * (1 + case when c.fuel = 'electric' then 0 when c.fuel = 'hybrid' then (case when c.engine_cc > 2000 then 0.093 else 0.0155 end)
                            else (case when c.engine_cc > 2000 then 0.186 else 0.031 end) end)
          + case substring(c.src from '[A-Z]{2}$') when 'DE' then 2000 when 'AT' then 2800 when 'NL' then 3000 else 3200 end + 950
      else c.price end cost, c.fair old_fair, c.deal old_deal, c.deal_n old_n
    from cars c left join lateral (
      select * from car_market m where m.user_id = o and m.seg = c.seg and m.year = c.year and (
        m.fuel = coalesce(c.fuel, '') and m.pw > 0 and m.pw = car_pw(c.power_hp) and m.n >= 8 or m.fuel = coalesce(c.fuel, '') and m.pw = 0 and m.n >= 8 or m.fuel = '*' and m.pw = 0 and m.n >= 6)
      order by (m.pw = 0), (m.fuel = '*') limit 1) m on c.seg is not null and c.price > 0 and coalesce(c.cond, 'used') = 'used'
    where c.user_id = o and c.key > coalesce(after, '') and c.key <= last
  ), f2 as (   -- a price under 30% or over 4x the market is a typo, a parts car or a lease: no score
    select key, n, fair, case when fair > 0 and cost between fair * 0.3 and fair * 4 then greatest(-99, least(999, round((cost - fair) * 100.0 / fair)))::smallint end deal, old_fair, old_deal, old_n from f
  ), d as (
    select key, fair, deal, case when fair is null then null else n end n from f2
    where old_fair is distinct from fair or old_deal is distinct from deal or old_n is distinct from (case when fair is null then null else n end)
  ), l as (
    select c.key from cars c join d on d.key = c.key where c.user_id = o for update of c skip locked
  ), u as (
    update cars c set fair = d.fair, deal = d.deal, deal_n = d.n from d join l on l.key = d.key where c.user_id = o and c.key = d.key returning 1
  ) select count(*) into cnt from u;
  return last;
end $$;
revoke all on function car_deals_range(int, text) from public, anon, authenticated;

-- everything the car page shows about the market and this car's history (owner and shared accounts)
create or replace function car_market_info(k text) returns json language plpgsql stable security definer set search_path = public as $$
declare o uuid := (select owner from car_feed limit 1); c record; m record; s json; p json;
begin
  if auth.uid() is null then return null; end if;
  select key, seg, year, fuel, power_hp, mileage, price, first_seen, fair, deal, relist, src into c from cars where user_id = o and key = k;
  if not found then
    select key, seg, year, fuel, power_hp, mileage, last_price price, first_seen, fair, deal, null::jsonb relist, src into c from car_sold where user_id = o and key = k;
    if not found then return null; end if;
  end if;
  select * into m from car_market where user_id = o and seg = c.seg and year = c.year and (
    fuel = coalesce(c.fuel, '') and pw > 0 and pw = car_pw(c.power_hp) and n >= 8 or fuel = coalesce(c.fuel, '') and pw = 0 and n >= 8 or fuel = '*' and pw = 0 and n >= 6)
    order by (pw = 0), (fuel = '*') limit 1;
  select json_agg(json_build_array(at, price) order by at) into p from car_prices where user_id = o and key = k;
  -- similar cars that left: how long they were listed, how much the price came down, split by how they were priced
  select json_build_object(
      'n', count(*), 'n_timed', count(*) filter (where fresh),
      'days', percentile_cont(0.5) within group (order by extract(epoch from gone_at - first_seen) / 86400) filter (where fresh),
      'days_p25', percentile_cont(0.25) within group (order by extract(epoch from gone_at - first_seen) / 86400) filter (where fresh),
      'days_p75', percentile_cont(0.75) within group (order by extract(epoch from gone_at - first_seen) / 86400) filter (where fresh),
      'drop_pct', percentile_cont(0.5) within group (order by (first_price - last_price) * 100.0 / nullif(first_price, 0)),
      'dropped_share', avg(case when last_price < first_price then 1.0 else 0 end),
      'drop_pct_if', percentile_cont(0.5) within group (order by (first_price - last_price) * 100.0 / nullif(first_price, 0)) filter (where last_price < first_price),
      'price', percentile_cont(0.5) within group (order by last_price),
      'bands', (select json_object_agg(b, json_build_object('n', n, 'days', d)) from (
          select case when deal <= -5 then 'below' when deal >= 5 then 'above' else 'around' end b, count(*) n,
            percentile_cont(0.5) within group (order by extract(epoch from gone_at - first_seen) / 86400) d
          from car_sold x where x.user_id = o and x.seg = c.seg and x.year between c.year - 1 and c.year + 1 and x.fresh and x.deal is not null
            and x.gone_at > now() - interval '180 days' and coalesce(x.cond, 'used') = 'used' group by 1) bb))
    into s from car_sold where user_id = o and seg = c.seg and year between c.year - 1 and c.year + 1 and gone_at > now() - interval '180 days' and coalesce(cond, 'used') = 'used';
  return json_build_object('seg', c.seg, 'year', c.year, 'fair', c.fair, 'deal', c.deal, 'relist', c.relist,
    'market', case when m.seg is null then null else json_build_object('fuel', m.fuel, 'pw', m.pw, 'n', m.n, 'n_sold', m.n_sold, 'med', m.med_price, 'p25', m.p25, 'p75', m.p75, 'km', m.med_km, 'at', m.updated) end,
    'sold', s, 'prices', p, 'first_seen', c.first_seen);
end $$;
revoke all on function car_market_info(text) from public, anon;
grant execute on function car_market_info(text) to authenticated;
-- how much market memory there is (Settings > Car database)
create or replace function car_memory_stats() returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'sold', (select count(*) from car_sold where user_id = (select owner from car_feed limit 1)),
    'removed', (select count(*) from car_sold where user_id = (select owner from car_feed limit 1) and why = 'removed'),
    'prices', (select count(*) from car_prices where user_id = (select owner from car_feed limit 1)),
    'models', (select count(distinct seg) from car_market where user_id = (select owner from car_feed limit 1)),
    'since', (select min(at) from car_prices where user_id = (select owner from car_feed limit 1)),
    'at', (select max(updated) from car_market where user_id = (select owner from car_feed limit 1)));
$$;
revoke all on function car_memory_stats() from public, anon;
grant execute on function car_memory_stats() to authenticated;
-- a town's coordinates (Settings: "Where you are")
drop function if exists car_place(text);
create or replace function car_place(town text) returns json language sql stable security definer set search_path = public as $$
  select json_build_object('name', p.name, 'region', p.region, 'lat', p.lat, 'lon', p.lon) from car_places p where p.norm = car_norm(town)
  order by (select count(*) from car_places x where x.region = p.region) desc limit 1;
$$;
grant execute on function car_place(text) to authenticated;

-- first run only (an empty price history): model names for every car, and the price history we already know (previous price + current).
-- These read every car, so they ran on every update and took the whole 30 min (and deadlocked with the crawler); new cars get both from the triggers.
do $$ begin
  if exists (select 1 from car_prices limit 1) then return; end if;
  update cars set seg = car_seg(title, make, model) where seg is null;
  insert into car_prices (user_id, key, price, at)
    select user_id, key, price_was, first_seen from cars where price_was is not null and not exists (select 1 from car_prices p where p.user_id = cars.user_id and p.key = cars.key)
    on conflict do nothing;
  insert into car_prices (user_id, key, price, at)
    select user_id, key, price, coalesce(price_at, first_seen) from cars where price is not null and not exists (select 1 from car_prices p where p.user_id = cars.user_id and p.key = cars.key and p.price = cars.price)
    on conflict do nothing;
end $$;
-- cars with no place yet, a slice at a time (the workflow calls it until 0). The old version ran car_geo() for every car on each update
-- and timed out; a car whose town can't be found gets geo_q 0 so it isn't tried again (a new town/region on the listing re-places it).
drop function if exists car_geo_backfill();
create or replace function car_geo_backfill(lim int default 20000) returns int language sql as $$
  with l as (select user_id, key, city, region, src from cars where lat is null and geo_q is null and (city is not null or region is not null or src ~ ' (DE|AT|NL|BE)$')
      limit lim for update skip locked),
    g as (select l.user_id, l.key, x.lat, x.lon, x.q from l cross join lateral car_geo(l.city, l.region, l.src) x),
    u as (update cars c set lat = g.lat, lon = g.lon, geo_q = coalesce(g.q, 0) from g where c.user_id = g.user_id and c.key = g.key returning 1)
  select count(*)::int from u;
$$;
revoke all on function car_geo_backfill(int) from public, anon, authenticated;
-- the shared view again, so it carries the new columns
drop view if exists cars_shared;
create view cars_shared as select * from cars where user_id = (select owner from car_feed limit 1);
revoke all on cars_shared from anon, authenticated;
grant select on cars_shared to authenticated;
-- no red flag = null (the trigger keeps it so; old rows in skip-locked batches from the Database update workflow)
create or replace function car_flags_batch(lim int default 10000) returns int language plpgsql as $$
declare cnt int;
begin
  with l as (select key, user_id from cars where flags = '[]'::jsonb limit lim for update skip locked),
  u as (update cars c set flags = null from l where c.user_id = l.user_id and c.key = l.key returning 1)
  select count(*) into cnt from u; return cnt;
end $$;
revoke all on function car_flags_batch(int) from public, anon, authenticated;

-- 2026-12-11: the old "AutoScout24" (in Poland) source is gone: AutoScout24 has no Poland search and it saved filler cars from abroad
-- as if they were Polish. Remove them (and their archive copies); the same cars come back under "AutoScout24 <country>".
delete from cars where src = 'AutoScout24';
delete from car_sold where src = 'AutoScout24';

-- 2026-12-11: a trigram index on titles (faster word search) was tried and dropped: 43 MB, and the database is near the free 500 MB
drop index if exists cars_title_trgm;
-- the crawler updates every row it sees again (last_seen): clean up old row versions sooner, so reads stay fast
alter table cars set (autovacuum_vacuum_scale_factor = 0.02, autovacuum_analyze_scale_factor = 0.02);

-- 2026-12-11: the database is near the free 500 MB. Every car belongs to one account (the home server's), so user_id in these
-- indexes only doubled their size (cars_geo 27 MB, cars_l100 25 MB, cars_seen 16 MB). Built concurrently (the crawler keeps writing),
-- then the old ones dropped; an interrupted build is dropped and done again next time.
do $$ declare i text; begin
  foreach i in array array['cars_l100b', 'cars_seen2', 'cars_geo2'] loop
    if exists (select 1 from pg_index x join pg_class c on c.oid = x.indexrelid where c.relname = i and not x.indisvalid) then execute format('drop index %I', i); end if;
  end loop;
end $$;
create index concurrently if not exists cars_l100b on cars (l100);
drop index if exists cars_l100;
create index concurrently if not exists cars_seen2 on cars (last_seen);
drop index if exists cars_seen;
create index concurrently if not exists cars_geo2 on cars (lat, lon) where lat is not null;
drop index if exists cars_geo;

-- ---- car hunter orders: the public offer page (web/hunter/) sends them through hunter_order(); only the feed owner reads them ----
-- Holds the client's own contact data (given with consent for this order); deleted 180 days after the order.
create table if not exists hunter_orders (
  id bigint generated always as identity primary key, created timestamptz not null default now(),
  name text not null, contact text not null, budget int, body text, makes text, year_from int, km_max int, fuel text, gearbox text,
  place text, dist_km int, import boolean not null default false, must text, by_when text, notes text,
  status text not null default 'new', notified boolean not null default false);
alter table hunter_orders enable row level security;
drop policy if exists feed_owner on hunter_orders;
create policy feed_owner on hunter_orders for all to authenticated using (auth.uid() = (select owner from car_feed limit 1)) with check (auth.uid() = (select owner from car_feed limit 1));
revoke all on hunter_orders from anon;
grant select, update, delete on hunter_orders to authenticated;
create or replace function hunter_order(o jsonb) returns json language plpgsql security definer set search_path = public as $$
begin
  if coalesce((o->>'consent')::boolean, false) is not true then raise exception 'consent needed'; end if;
  if length(trim(coalesce(o->>'name', ''))) < 2 or length(trim(coalesce(o->>'contact', ''))) < 5 then raise exception 'name and contact needed'; end if;
  if (select count(*) from hunter_orders where created > now() - interval '1 hour') >= 30 then raise exception 'too many orders right now, try again later'; end if;
  delete from hunter_orders where created < now() - interval '180 days';
  insert into hunter_orders (name, contact, budget, body, makes, year_from, km_max, fuel, gearbox, place, dist_km, import, must, by_when, notes)
  values (left(trim(o->>'name'), 80), left(trim(o->>'contact'), 120),
    case when o->>'budget' ~ '^\d{3,8}$' then (o->>'budget')::int end, left(o->>'body', 80), left(o->>'makes', 200),
    case when o->>'year_from' ~ '^\d{4}$' then (o->>'year_from')::int end, case when o->>'km_max' ~ '^\d{3,7}$' then (o->>'km_max')::int end,
    left(o->>'fuel', 60), left(o->>'gearbox', 30), left(o->>'place', 80), case when o->>'dist_km' ~ '^\d{1,4}$' then (o->>'dist_km')::int end,
    coalesce((o->>'import')::boolean, false), left(o->>'must', 500), left(o->>'by_when', 80), left(o->>'notes', 1000));
  return json_build_object('ok', true);
end $$;
revoke all on function hunter_order(jsonb) from public;
grant execute on function hunter_order(jsonb) to anon, authenticated;
