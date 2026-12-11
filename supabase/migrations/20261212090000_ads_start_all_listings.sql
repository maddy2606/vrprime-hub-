-- Ads Desk "Start ads": every active listing, not only the ones in stock everywhere, so the page can also show what is
-- not ready yet and why.
--
--   ads_start_candidates()  {"day", "warehouses", "rows": [[sku, title, url, least units in a warehouse with stock, units
--                           in all, rating, ratings, rating read on, warehouses with stock, [names of warehouses with
--                           none]], …]}. The first eight columns are as before; the page decides what is ready
--                           (stock in every warehouse and rated above 4.5) and grades the rest.
--
-- Run this after the site code that reads the two new columns is live: the older page takes every row as in stock
-- everywhere.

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
       held as (
         select s.sku, min(s.inventory) as least, sum(s.inventory) as units, count(distinct s.warehouse_id) as n_in,
                array_agg(distinct s.warehouse_id) as ids
         from public.stock_levels s, latest
         where s.platform = 'flipkart' and s.snapshot_date = latest.day and s.inventory > 0
         group by s.sku
       ),
       -- Listings the latest stock sync saw: a listing with no row there at all (Flipkart-fulfilled ones are skipped)
       -- has unknown stock and is left out, not shown as empty.
       seen as (
         select distinct s.sku from public.stock_levels s, latest
         where s.platform = 'flipkart' and s.snapshot_date = latest.day
       )
  select case when (select yes from ok) then jsonb_build_object(
    'day', (select day from latest),
    'warehouses', (select n from wh),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_array(
               l.sku, l.title, l.product_url, coalesce(h.least, 0), coalesce(h.units, 0), r.rating, r.ratings, r.checked_on,
               coalesce(h.n_in, 0),
               coalesce((select jsonb_agg(w.name order by w.sort_order, w.name) from public.warehouses w where h.ids is null or not (w.id = any (h.ids))), '[]'::jsonb))
             order by coalesce(h.n_in, 0) desc, r.rating desc nulls last, coalesce(h.units, 0) desc, l.sku)
      from seen
      join public.stock_listings l on l.platform = 'flipkart' and l.sku = seen.sku and l.status = 'ACTIVE'
      left join held h on h.sku = l.sku
      left join public.ad_listing_ratings r on r.sku = l.sku), '[]'::jsonb)
  ) end
$$;
revoke all on function public.ads_start_candidates() from public, anon;
grant execute on function public.ads_start_candidates() to authenticated, service_role;
