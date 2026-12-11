-- Ads Desk: the "Start ads" list, and a way to wipe the desk and start again.
--
--   ad_listing_ratings      the star rating printed on each Flipkart listing (the average, and how many ratings), read in
--                           the owner's Chrome by the scheduled ads sync and saved through /api/ads/ratings
--   ads_save_ratings(...)   saves ratings, one row per SKU, newest wins
--   ads_start_candidates()  every active listing with stock in every warehouse at the latest stock sync, with its rating
--                           when one was read. The page keeps those rated above 4.5.
--   ads_erase_all()         deletes everything the Ads Desk and Ads tracker hold. Owner only. Ratings are kept: they
--                           describe the listings, not the ads.

create table if not exists public.ad_listing_ratings (
  sku text primary key check (char_length(sku) between 1 and 60),
  rating numeric(2, 1) not null check (rating between 0 and 5),
  ratings integer not null default 0 check (ratings >= 0),
  checked_on date not null,
  updated_at timestamptz not null default now()
);

alter table public.ad_listing_ratings enable row level security;
revoke all on public.ad_listing_ratings from anon, authenticated;
grant select, insert, update, delete on public.ad_listing_ratings to authenticated;
grant all on public.ad_listing_ratings to service_role;
drop policy if exists ad_listing_ratings_staff on public.ad_listing_ratings;
create policy ad_listing_ratings_staff on public.ad_listing_ratings for all to authenticated
  using ((select private.user_role()) in ('owner', 'admin')) with check ((select private.user_role()) in ('owner', 'admin'));

-- p_rows: [{"sku": "RAT100-3", "rating": 4.6, "ratings": 1279}]. Only SKUs that are listings here are saved.
create or replace function public.ads_save_ratings(p_day date, p_rows jsonb)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare n integer;
begin
  if not (select private.ads_can_save()) then
    raise exception 'Only the owner or an admin can save ratings.' using errcode = '42501';
  end if;
  insert into public.ad_listing_ratings (sku, rating, ratings, checked_on, updated_at)
  select l.sku, round(r.rating, 1), coalesce(r.ratings, 0), p_day, now()
  from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb)) as r(sku text, rating numeric, ratings integer)
  join public.stock_listings l on l.platform = 'flipkart' and l.sku = r.sku
  where r.rating between 0 and 5
  on conflict (sku) do update set rating = excluded.rating, ratings = excluded.ratings, checked_on = excluded.checked_on, updated_at = now();
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke all on function public.ads_save_ratings(date, jsonb) from public, anon;
grant execute on function public.ads_save_ratings(date, jsonb) to authenticated, service_role;

-- {"day": the stock sync's date, "warehouses": 5, "rows": [[sku, title, url, least units in a warehouse, units in all,
-- rating, ratings, rating read on], …]}. Runs with the definer's rights so it does not depend on who may read stock, and
-- answers owner and admin only.
create or replace function public.ads_start_candidates()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with ok as (select coalesce((select private.user_role()), '') in ('owner', 'admin') as yes),
       latest as (select max(snapshot_date) as day from public.stock_levels where platform = 'flipkart'),
       wh as (select count(*) as n from public.warehouses),
       full_stock as (
         select s.sku, min(s.inventory) as least, sum(s.inventory) as units
         from public.stock_levels s, latest
         where s.platform = 'flipkart' and s.snapshot_date = latest.day and s.inventory > 0
         group by s.sku
         having count(distinct s.warehouse_id) = (select n from wh) and (select n from wh) > 0
       )
  select case when (select yes from ok) then jsonb_build_object(
    'day', (select day from latest),
    'warehouses', (select n from wh),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_array(l.sku, l.title, l.product_url, f.least, f.units, r.rating, r.ratings, r.checked_on) order by r.rating desc nulls last, f.units desc, l.sku)
      from full_stock f
      join public.stock_listings l on l.platform = 'flipkart' and l.sku = f.sku and l.status = 'ACTIVE'
      left join public.ad_listing_ratings r on r.sku = l.sku), '[]'::jsonb)
  ) end
$$;
revoke all on function public.ads_start_candidates() from public, anon;
grant execute on function public.ads_start_candidates() to authenticated, service_role;

-- Wipes the ads data: daily spend, SKU scans, search terms, keywords, placements, the negative-keyword decisions, the
-- campaign log and the tracked SKUs. Returns how many rows went from each table. Owner only; it cannot be undone.
create or replace function public.ads_erase_all()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  t text;
  n bigint;
  gone jsonb := '{}'::jsonb;
begin
  if coalesce((select private.user_role()), '') <> 'owner' then
    raise exception 'Only the owner can erase the ads data.' using errcode = '42501';
  end if;
  -- Children first; the rows of a scan go with it either way.
  foreach t in array array['ad_scan_rows', 'ad_scans', 'ad_term_rows', 'ad_term_scans', 'ad_daily', 'ad_negatives', 'ad_campaigns', 'ad_tracked_skus'] loop
    execute format('delete from public.%I where true', t);
    get diagnostics n = row_count;
    gone := gone || jsonb_build_object(t, n);
  end loop;
  return gone;
end;
$$;
revoke all on function public.ads_erase_all() from public, anon;
grant execute on function public.ads_erase_all() to authenticated;
