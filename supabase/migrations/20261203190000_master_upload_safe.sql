-- Master SKUs, "Upload CSV": the upload can no longer delete a product that has a cost, and it now works in two
-- steps, a preview and a confirm (FK-1, FK-2, FK-19).
--
-- Before: replace_master_skus found products by name only and then deleted every product left with no Flipkart SKU.
-- master_costs follows a product by "on delete cascade", so a re-upload of the app's own download deleted the cost of
-- every product that had no SKU, and a changed name became a new product while the old one was deleted with its code
-- and cost.
--
-- Now:
--   private.master_upload_plan(rows)                 reads only. Checks the file, works out exactly what would change
--                                                     and returns it with a fingerprint of the file and of the list.
--   replace_master_skus_preview(rows)                owner. Read-only (STABLE): returns the plan. Writes nothing.
--   replace_master_skus_confirm(rows, fingerprint)   owner. Works the plan out again inside the transaction and saves
--                                                     it only if its fingerprint is the one the preview gave.
--   replace_master_skus(rows)                        the old one-step upload. Switched off: it only raises an error.
--
-- Rules of the plan:
--   * A product is found by its code first, then by its exact name. A line whose code is one product and whose name
--     is another is refused.
--   * A product that has a cost, a code, is a kit or is a part of a kit is never removed. Neither is a product the
--     file names. Only a product with none of these and no SKU left is removed, and the preview names it.
--   * No cost row is ever deleted. The confirm compares the cost table before and after and undoes everything if it
--     differs.
--   * An existing code is never changed. A product without a code takes the code the file gives it.
--   * A product the inventory system lists (its code is in inventory_stock) keeps its name: the stock sync sets that
--     name on every run. Any other product found by its code is renamed in place and keeps its id, code and cost.
--   * SKUs in the file are linked or moved; SKUs not in the file are unlinked. A line with an empty SKU only names a
--     product. One SKU under two products, or with two different units per order, is refused.
--   * Any problem refuses the whole file. Nothing is saved in part: the confirm is one transaction.
--
-- No table, column, index, access rule or row is changed by this file. It can be run more than once.
-- Contains DELETE statements inside a function: paste this file in the Supabase SQL editor (the MCP apply stalls on
-- deletes).

-- ---------------------------------------------------------------------------------------------------------------
-- The plan: what an upload of these rows would do to the list as it is now. Reads only.
-- Rows: [{"master": name, "code": code, "sku": SKU, "units": 1..1000}]; name or code is needed, the rest is optional.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function private.master_upload_plan(p_rows jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_msg text;
  v_norm jsonb;     -- the rows, tidied: [{ord, name, code, sku, units}]
  v_pairs jsonb;    -- each different (code, name) in the file and the products they match: [{code, name, bc, bn}]
  v_new jsonb;      -- products to add: [{name, code}]
  v_res jsonb;      -- each (code, name) and its product: an existing one (pid) or a new one (pname)
  v_setcode jsonb;  -- [{id, code}]
  v_rename jsonb;   -- [{id, from, to, code}]
  v_kept jsonb;     -- names the inventory system owns: [{code, file, kept}]
  v_kept_n integer;
  v_links jsonb;    -- the SKU links the file asks for: [{sku, units, pid, pname}]
  v_remove jsonb;   -- products to remove: [{id, name}]
  v_left jsonb;
  v_left_n integer;
  v_unlinked jsonb;
  v_unlinked_n integer;
  v_moved jsonb;
  v_added integer;
  v_moved_n integer;
  v_units integer;
  v_same integer;
  v_excluded integer;
  v_products integer;
  v_costs integer;
  v_without integer;
  v_state text;
begin
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) = 0 then
    raise exception 'the list is empty' using errcode = '22023';
  end if;
  if jsonb_array_length(p_rows) > 5000 then
    raise exception 'the list has more than 5000 lines' using errcode = '22023';
  end if;

  -- 1. Every row is an object; names, codes and SKUs are text; units is a number.
  select format('row %s of the list is not in the expected form', t.ord) into v_msg
  from jsonb_array_elements(p_rows) with ordinality as t(e, ord)
  where jsonb_typeof(t.e) <> 'object'
     or coalesce(jsonb_typeof(t.e -> 'master'), 'null') not in ('string', 'null')
     or coalesce(jsonb_typeof(t.e -> 'code'), 'null') not in ('string', 'null')
     or coalesce(jsonb_typeof(t.e -> 'sku'), 'null') not in ('string', 'null')
     or coalesce(jsonb_typeof(t.e -> 'units'), 'null') not in ('number', 'null')
  order by t.ord limit 1;
  if v_msg is not null then raise exception '%', v_msg using errcode = '22023'; end if;

  select jsonb_agg(jsonb_build_object(
           'ord', t.ord,
           'name', nullif(btrim(coalesce(t.e ->> 'master', '')), ''),
           'code', nullif(btrim(coalesce(t.e ->> 'code', '')), ''),
           'sku', case when btrim(coalesce(t.e ->> 'sku', '')) = '' then null else t.e ->> 'sku' end,
           'units', case when jsonb_typeof(t.e -> 'units') = 'number' then t.e -> 'units' end) order by t.ord)
  into v_norm
  from jsonb_array_elements(p_rows) with ordinality as t(e, ord);

  select format('row %s needs a product name or code', x.ord) into v_msg
  from jsonb_to_recordset(v_norm) as x(ord integer, name text, code text)
  where x.name is null and x.code is null order by x.ord limit 1;
  if v_msg is not null then raise exception '%', v_msg using errcode = '22023'; end if;

  select format('row %s: a name or a SKU is 200 characters at most and a code 60', x.ord) into v_msg
  from jsonb_to_recordset(v_norm) as x(ord integer, name text, code text, sku text)
  where length(x.name) > 200 or length(x.sku) > 200 or length(x.code) > 60 order by x.ord limit 1;
  if v_msg is not null then raise exception '%', v_msg using errcode = '22023'; end if;

  select format('row %s: units per order must be a whole number from 1 to 1000', x.ord) into v_msg
  from jsonb_to_recordset(v_norm) as x(ord integer, units numeric)
  where x.units is not null and (x.units <> trunc(x.units) or x.units not between 1 and 1000) order by x.ord limit 1;
  if v_msg is not null then raise exception '%', v_msg using errcode = '22023'; end if;

  -- 2. Which product each line means: by code first, then by exact name.
  select coalesce(jsonb_agg(jsonb_build_object('code', d.code, 'name', d.name, 'bc', bc.id, 'bn', bn.id)), '[]'::jsonb) into v_pairs
  from (select distinct x.code, x.name from jsonb_to_recordset(v_norm) as x(code text, name text)) d
  left join public.master_products bc on bc.code = d.code
  left join public.master_products bn on bn.name = d.name;

  select format('code %s belongs to "%s" but the name "%s" belongs to another product', p.code, m.name, p.name) into v_msg
  from jsonb_to_recordset(v_pairs) as p(code text, name text, bc uuid, bn uuid)
  join public.master_products m on m.id = p.bc
  where p.bn is not null and p.bn <> p.bc order by p.code, p.name limit 1;
  if v_msg is not null then raise exception '%', v_msg using errcode = '22023'; end if;

  select format('"%s" already has the code %s; an upload never changes a code (the file says %s)', m.name, m.code, p.code) into v_msg
  from jsonb_to_recordset(v_pairs) as p(code text, name text, bc uuid, bn uuid)
  join public.master_products m on m.id = p.bn
  where p.bc is null and p.code is not null and m.code is not null order by m.name limit 1;
  if v_msg is not null then raise exception '%', v_msg using errcode = '22023'; end if;

  -- 3. New products: a name that matches nothing. A name that differs from an existing one only in capital letters or
  --    spaces is far more likely a typing slip than a new product, so it is refused.
  select format('the name "%s" differs from the product "%s" only in capital letters or spaces; use the exact name or the code', p.name, m.name) into v_msg
  from jsonb_to_recordset(v_pairs) as p(code text, name text, bc uuid, bn uuid)
  join public.master_products m on lower(regexp_replace(btrim(m.name), '\s+', ' ', 'g')) = lower(regexp_replace(p.name, '\s+', ' ', 'g'))
  where p.bc is null and p.bn is null and p.name is not null order by p.name limit 1;
  if v_msg is not null then raise exception '%', v_msg using errcode = '22023'; end if;

  select format('the names "%s" and "%s" differ only in capital letters or spaces', min(p.name), max(p.name)) into v_msg
  from jsonb_to_recordset(v_pairs) as p(code text, name text, bc uuid, bn uuid)
  where p.bc is null and p.bn is null and p.name is not null
  group by lower(regexp_replace(p.name, '\s+', ' ', 'g')) having count(distinct p.name) > 1 limit 1;
  if v_msg is not null then raise exception '%', v_msg using errcode = '22023'; end if;

  select format('"%s" is listed with two different codes', p.name) into v_msg
  from jsonb_to_recordset(v_pairs) as p(code text, name text, bc uuid, bn uuid)
  where p.bc is null and p.bn is null and p.name is not null
  group by p.name having count(distinct p.code) > 1 limit 1;
  if v_msg is not null then raise exception '%', v_msg using errcode = '22023'; end if;

  select format('code %s is listed under two different products', p.code) into v_msg
  from jsonb_to_recordset(v_pairs) as p(code text, name text, bc uuid, bn uuid)
  where p.bc is null and p.bn is null and p.name is not null and p.code is not null
  group by p.code having count(distinct p.name) > 1 limit 1;
  if v_msg is not null then raise exception '%', v_msg using errcode = '22023'; end if;

  select coalesce(jsonb_agg(jsonb_build_object('name', g.name, 'code', g.code) order by g.name), '[]'::jsonb) into v_new
  from (select p.name, max(p.code) as code
        from jsonb_to_recordset(v_pairs) as p(code text, name text, bc uuid, bn uuid)
        where p.bc is null and p.bn is null and p.name is not null
        group by p.name) g;

  select format('code %s is not a product yet, so it needs a name', p.code) into v_msg
  from jsonb_to_recordset(v_pairs) as p(code text, name text, bc uuid, bn uuid)
  where p.bc is null and p.bn is null and p.name is null
    and not exists (select 1 from jsonb_to_recordset(v_new) as n(name text, code text) where n.code = p.code)
  order by p.code limit 1;
  if v_msg is not null then raise exception '%', v_msg using errcode = '22023'; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'code', p.code, 'name', p.name, 'pid', coalesce(p.bc, p.bn),
           'pname', case when coalesce(p.bc, p.bn) is null then coalesce(p.name, n.name) end)), '[]'::jsonb) into v_res
  from jsonb_to_recordset(v_pairs) as p(code text, name text, bc uuid, bn uuid)
  left join jsonb_to_recordset(v_new) as n(name text, code text) on p.bc is null and p.bn is null and p.name is null and n.code = p.code;

  -- 4. A product found by its name that has no code yet takes the code from the file.
  select format('"%s" is listed with two different codes', m.name) into v_msg
  from jsonb_to_recordset(v_pairs) as p(code text, name text, bc uuid, bn uuid)
  join public.master_products m on m.id = p.bn
  where p.bc is null and p.code is not null
  group by m.id, m.name having count(distinct p.code) > 1 limit 1;
  if v_msg is not null then raise exception '%', v_msg using errcode = '22023'; end if;

  select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'code', g.code) order by g.code), '[]'::jsonb) into v_setcode
  from (select distinct p.bn as id, p.code
        from jsonb_to_recordset(v_pairs) as p(code text, name text, bc uuid, bn uuid)
        where p.bc is null and p.bn is not null and p.code is not null) g;

  -- 5. A product found by its code under another name: the inventory system's name is kept; any other is renamed.
  select coalesce(jsonb_agg(jsonb_build_object('code', m.code, 'file', p.name, 'kept', m.name) order by m.code, p.name), '[]'::jsonb), count(distinct m.id)
  into v_kept, v_kept_n
  from jsonb_to_recordset(v_pairs) as p(code text, name text, bc uuid, bn uuid)
  join public.master_products m on m.id = p.bc
  where p.name is not null and p.name <> m.name
    and exists (select 1 from public.inventory_stock i where i.code = m.code);

  select format('the product with code %s is listed under two different names', m.code) into v_msg
  from jsonb_to_recordset(v_pairs) as p(code text, name text, bc uuid, bn uuid)
  join public.master_products m on m.id = p.bc
  where p.name is not null and p.name <> m.name
    and not exists (select 1 from public.inventory_stock i where i.code = m.code)
  group by m.id, m.code having count(distinct p.name) > 1 limit 1;
  if v_msg is not null then raise exception '%', v_msg using errcode = '22023'; end if;

  select format('the name "%s" differs from the product "%s" only in capital letters or spaces; use the exact name or the code', p.name, o.name) into v_msg
  from jsonb_to_recordset(v_pairs) as p(code text, name text, bc uuid, bn uuid)
  join public.master_products m on m.id = p.bc
  join public.master_products o on o.id <> m.id and lower(regexp_replace(btrim(o.name), '\s+', ' ', 'g')) = lower(regexp_replace(p.name, '\s+', ' ', 'g'))
  where p.name is not null and p.name <> m.name
    and not exists (select 1 from public.inventory_stock i where i.code = m.code)
  order by p.name limit 1;
  if v_msg is not null then raise exception '%', v_msg using errcode = '22023'; end if;

  select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'from', m.name, 'to', p.name, 'code', m.code) order by m.code), '[]'::jsonb) into v_rename
  from jsonb_to_recordset(v_pairs) as p(code text, name text, bc uuid, bn uuid)
  join public.master_products m on m.id = p.bc
  where p.name is not null and p.name <> m.name
    and not exists (select 1 from public.inventory_stock i where i.code = m.code);

  -- 6. After all of that no two products may share a name or a code.
  with final as (
    select coalesce(rn."to", m.name) as name, coalesce(sc.code, m.code) as code
    from public.master_products m
    left join jsonb_to_recordset(v_rename) as rn(id uuid, "to" text) on rn.id = m.id
    left join jsonb_to_recordset(v_setcode) as sc(id uuid, code text) on sc.id = m.id
    union all
    select n.name, n.code from jsonb_to_recordset(v_new) as n(name text, code text)
  )
  select coalesce(
    (select format('two products would have the code %s', f.code) from final f where f.code is not null group by f.code having count(*) > 1 limit 1),
    (select format('two products would have the name "%s"', f.name) from final f group by f.name having count(*) > 1 limit 1))
  into v_msg;
  if v_msg is not null then raise exception '%', v_msg using errcode = '22023'; end if;

  -- 7. The SKU links the file asks for.
  select format('SKU "%s" is listed under two products', l.sku) into v_msg
  from (select x.sku, r.pid, r.pname
        from jsonb_to_recordset(v_norm) as x(name text, code text, sku text)
        join jsonb_to_recordset(v_res) as r(code text, name text, pid uuid, pname text)
          on r.code is not distinct from x.code and r.name is not distinct from x.name
        where x.sku is not null) l
  group by l.sku having count(distinct coalesce(l.pid::text, 'new:' || l.pname)) > 1 order by l.sku limit 1;
  if v_msg is not null then raise exception '%', v_msg using errcode = '22023'; end if;

  select format('SKU "%s" is listed twice with different units per order', x.sku) into v_msg
  from jsonb_to_recordset(v_norm) as x(sku text, units numeric)
  where x.sku is not null
  group by x.sku having count(distinct coalesce(x.units, 1)) > 1 order by x.sku limit 1;
  if v_msg is not null then raise exception '%', v_msg using errcode = '22023'; end if;

  select coalesce(jsonb_agg(jsonb_build_object('sku', l.sku, 'units', l.units, 'pid', l.pid, 'pname', l.pname) order by l.sku), '[]'::jsonb) into v_links
  from (select distinct x.sku, coalesce(x.units, 1)::integer as units, r.pid, r.pname
        from jsonb_to_recordset(v_norm) as x(name text, code text, sku text, units numeric)
        join jsonb_to_recordset(v_res) as r(code text, name text, pid uuid, pname text)
          on r.code is not distinct from x.code and r.name is not distinct from x.name
        where x.sku is not null) l;

  if jsonb_array_length(v_links) = 0 and exists (select 1 from public.sku_master) then
    raise exception 'the file has no SKU lines; it would unlink every SKU' using errcode = '22023';
  end if;

  select count(*) filter (where s.channel_sku is null),
         count(*) filter (where s.channel_sku is not null and (l.pid is null or l.pid <> s.master_id)),
         count(*) filter (where s.channel_sku is not null and l.pid = s.master_id and l.units <> s.units_per_order),
         count(*) filter (where s.channel_sku is not null and l.pid = s.master_id and l.units = s.units_per_order)
  into v_added, v_moved_n, v_units, v_same
  from jsonb_to_recordset(v_links) as l(sku text, units integer, pid uuid, pname text)
  left join public.sku_master s on s.channel_sku = l.sku;

  select coalesce(jsonb_agg(jsonb_build_object('sku', z.sku, 'from', z.was, 'to', z.now) order by z.sku), '[]'::jsonb) into v_moved
  from (select l.sku, m.name as was, coalesce(rn."to", t.name, l.pname) as now
        from jsonb_to_recordset(v_links) as l(sku text, units integer, pid uuid, pname text)
        join public.sku_master s on s.channel_sku = l.sku
        join public.master_products m on m.id = s.master_id
        left join public.master_products t on t.id = l.pid
        left join jsonb_to_recordset(v_rename) as rn(id uuid, "to" text) on rn.id = l.pid
        where l.pid is null or l.pid <> s.master_id
        order by l.sku limit 50) z;

  select count(*) into v_unlinked_n
  from public.sku_master s
  where not exists (select 1 from jsonb_to_recordset(v_links) as l(sku text) where l.sku = s.channel_sku);

  select coalesce(jsonb_agg(z.sku order by z.sku), '[]'::jsonb) into v_unlinked
  from (select s.channel_sku as sku from public.sku_master s
        where not exists (select 1 from jsonb_to_recordset(v_links) as l(sku text) where l.sku = s.channel_sku)
        order by s.channel_sku limit 50) z;

  select count(*) into v_excluded
  from public.sku_excluded e
  where exists (select 1 from jsonb_to_recordset(v_links) as l(sku text) where l.sku = e.channel_sku);

  -- 8. Products with no SKU afterwards. One is removed only if the file does not name it and it has no code, no cost,
  --    is not a kit and is not a part of a kit. (Stock is counted by code, so a product with stock has a code.)
  select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name) order by m.name), '[]'::jsonb) into v_remove
  from public.master_products m
  where m.code is null
    and not exists (select 1 from jsonb_to_recordset(v_res) as r(pid uuid) where r.pid = m.id)
    and not exists (select 1 from jsonb_to_recordset(v_links) as l(pid uuid) where l.pid = m.id)
    and not exists (select 1 from public.master_costs c where c.master_id = m.id)
    and jsonb_array_length(m.kit_parts) = 0
    and not exists (select 1 from public.master_products k, jsonb_array_elements(k.kit_parts) e where (e ->> 'part') = m.id::text);

  select count(*) into v_left_n
  from public.master_products m
  where exists (select 1 from public.sku_master s where s.master_id = m.id)
    and not exists (select 1 from jsonb_to_recordset(v_links) as l(pid uuid) where l.pid = m.id)
    and not exists (select 1 from jsonb_to_recordset(v_remove) as r(id uuid) where r.id = m.id);

  select coalesce(jsonb_agg(z.name order by z.name), '[]'::jsonb) into v_left
  from (select m.name from public.master_products m
        where exists (select 1 from public.sku_master s where s.master_id = m.id)
          and not exists (select 1 from jsonb_to_recordset(v_links) as l(pid uuid) where l.pid = m.id)
          and not exists (select 1 from jsonb_to_recordset(v_remove) as r(id uuid) where r.id = m.id)
        order by m.name limit 50) z;

  select count(*) into v_products from public.master_products;
  select count(*) into v_costs from public.master_costs;

  select (select count(*) from public.master_products m
          where not exists (select 1 from jsonb_to_recordset(v_links) as l(pid uuid) where l.pid = m.id)
            and not exists (select 1 from jsonb_to_recordset(v_remove) as r(id uuid) where r.id = m.id))
       + (select count(*) from jsonb_to_recordset(v_new) as n(name text)
          where not exists (select 1 from jsonb_to_recordset(v_links) as l(pid uuid, pname text) where l.pid is null and l.pname = n.name))
  into v_without;

  -- 9. The fingerprint: the file exactly as sent, and every row of the four tables (plus which codes the inventory
  --    system lists, because that decides whose name is kept). The confirm must arrive at the same value.
  v_state :=
       coalesce((select md5(string_agg(md5(m::text), '' order by m.id)) from public.master_products m), '') || '|'
    || coalesce((select md5(string_agg(md5(s::text), '' order by s.channel_sku)) from public.sku_master s), '') || '|'
    || coalesce((select md5(string_agg(md5(c::text), '' order by c.master_id)) from public.master_costs c), '') || '|'
    || coalesce((select md5(string_agg(md5(e::text), '' order by e.channel_sku)) from public.sku_excluded e), '') || '|'
    || coalesce((select md5(string_agg(d.code, ',' order by d.code)) from (select distinct i.code from public.inventory_stock i) d), '');

  return jsonb_build_object(
    'rows', jsonb_array_length(p_rows),
    'changes', v_added + v_moved_n + v_units + v_unlinked_n + v_excluded
               + jsonb_array_length(v_new) + jsonb_array_length(v_rename) + jsonb_array_length(v_setcode) + jsonb_array_length(v_remove),
    'skus', jsonb_build_object('total', jsonb_array_length(v_links), 'added', v_added, 'moved', v_moved_n, 'units_changed', v_units,
                               'unchanged', v_same, 'unlinked', v_unlinked_n),
    'products', jsonb_build_object('before', v_products, 'after', v_products + jsonb_array_length(v_new) - jsonb_array_length(v_remove),
                                   'added', jsonb_array_length(v_new), 'renamed', jsonb_array_length(v_rename),
                                   'codes_set', jsonb_array_length(v_setcode), 'names_kept', v_kept_n,
                                   'left_without_sku', v_left_n, 'without_sku_after', v_without, 'removed', jsonb_array_length(v_remove)),
    'costs', jsonb_build_object('before', v_costs, 'removed', 0),
    'excluded_restored', v_excluded,
    'lists', jsonb_build_object(
      'added_products', (select coalesce(jsonb_agg(z.name order by z.name), '[]'::jsonb)
                         from (select n.name from jsonb_to_recordset(v_new) as n(name text) order by n.name limit 50) z),
      'renamed', (select coalesce(jsonb_agg(jsonb_build_object('from', z."from", 'to', z."to", 'code', z.code) order by z.code), '[]'::jsonb)
                  from (select rn."from", rn."to", rn.code from jsonb_to_recordset(v_rename) as rn("from" text, "to" text, code text) order by rn.code limit 50) z),
      'names_kept', (select coalesce(jsonb_agg(z.j order by z.n), '[]'::jsonb)
                     from (select k.j, k.n from jsonb_array_elements(v_kept) with ordinality as k(j, n) order by k.n limit 50) z),
      'left_without_sku', v_left,
      'removed_products', (select coalesce(jsonb_agg(z.name order by z.name), '[]'::jsonb)
                           from (select r.name from jsonb_to_recordset(v_remove) as r(name text) order by r.name limit 50) z),
      'unlinked_skus', v_unlinked,
      'moved_skus', v_moved),
    'fingerprint', md5(md5(p_rows::text) || '|' || v_state),
    'ops', jsonb_build_object('new', v_new, 'setcode', v_setcode, 'rename', v_rename, 'links', v_links, 'remove', v_remove));
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Step 1, the preview. STABLE: PostgreSQL itself refuses any write inside it.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public.replace_master_skus_preview(p_rows jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if (select auth.uid()) is null or coalesce(private.user_role(), '') <> 'owner' then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return private.master_upload_plan(p_rows) - 'ops';
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Step 2, the confirm. The four tables are locked against other changes, the plan is worked out again, and it is
-- saved only if its fingerprint is the one the preview gave. Any error undoes everything.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public.replace_master_skus_confirm(p_rows jsonb, p_fingerprint text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_plan jsonb;
  v_ops jsonb;
  v_costs text;
  v_n integer;
begin
  if (select auth.uid()) is null or coalesce(private.user_role(), '') <> 'owner' then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_fingerprint is null or p_fingerprint !~ '^[0-9a-f]{32}$' then
    raise exception 'preview the file first' using errcode = '22023';
  end if;

  lock table public.master_products, public.sku_master, public.master_costs, public.sku_excluded in share row exclusive mode;

  v_plan := private.master_upload_plan(p_rows);
  if (v_plan ->> 'fingerprint') is distinct from p_fingerprint then
    raise exception 'the list or the file changed after the preview; preview the file again' using errcode = '22023';
  end if;
  v_ops := v_plan -> 'ops';
  select md5(coalesce(string_agg(md5(c::text), '' order by c.master_id), '')) into v_costs from public.master_costs c;

  insert into public.master_products (name, code)
  select n.name, n.code from jsonb_to_recordset(v_ops -> 'new') as n(name text, code text);

  update public.master_products m set code = sc.code
  from jsonb_to_recordset(v_ops -> 'setcode') as sc(id uuid, code text)
  where m.id = sc.id and m.code is null;

  update public.master_products m set name = rn."to"
  from jsonb_to_recordset(v_ops -> 'rename') as rn(id uuid, "to" text)
  where m.id = rn.id;

  delete from public.sku_master s
  where not exists (select 1 from jsonb_to_recordset(v_ops -> 'links') as l(sku text) where l.sku = s.channel_sku);

  insert into public.sku_master (channel_sku, master_id, units_per_order)
  select l.sku, coalesce(l.pid, m.id), l.units
  from jsonb_to_recordset(v_ops -> 'links') as l(sku text, units integer, pid uuid, pname text)
  left join public.master_products m on l.pid is null and m.name = l.pname
  on conflict (channel_sku) do update set master_id = excluded.master_id, units_per_order = excluded.units_per_order, updated_at = now()
  where public.sku_master.master_id is distinct from excluded.master_id
     or public.sku_master.units_per_order is distinct from excluded.units_per_order;

  delete from public.sku_excluded e
  where exists (select 1 from jsonb_to_recordset(v_ops -> 'links') as l(sku text) where l.sku = e.channel_sku);

  -- The conditions are repeated here on purpose: a product is removed only if it still has no code, cost, SKU or kit.
  delete from public.master_products m
  using jsonb_to_recordset(v_ops -> 'remove') as r(id uuid)
  where m.id = r.id
    and m.code is null
    and not exists (select 1 from public.master_costs c where c.master_id = m.id)
    and not exists (select 1 from public.sku_master s where s.master_id = m.id)
    and jsonb_array_length(m.kit_parts) = 0
    and not exists (select 1 from public.master_products k, jsonb_array_elements(k.kit_parts) e where (e ->> 'part') = m.id::text);
  get diagnostics v_n = row_count;

  -- Last checks before anything is kept. A raised error undoes every statement above.
  if v_costs is distinct from (select md5(coalesce(string_agg(md5(c::text), '' order by c.master_id), '')) from public.master_costs c) then
    raise exception 'cost prices would change; nothing was saved' using errcode = 'P0001';
  end if;
  if v_n <> jsonb_array_length(v_ops -> 'remove')
     or (select count(*) from public.sku_master) <> jsonb_array_length(v_ops -> 'links')
     or (select count(*) from public.master_products) <> (v_plan #>> '{products,after}')::integer then
    raise exception 'the result does not match the preview; nothing was saved' using errcode = 'P0001';
  end if;

  return (v_plan - 'ops') || jsonb_build_object('applied', true);
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- The old one-step upload: switched off. A page that is still open from before this change gets a clear error and
-- nothing is written.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public.replace_master_skus(p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.uid()) is null or coalesce(private.user_role(), '') <> 'owner' then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  raise exception 'this upload now shows a preview first; reload the page and upload the file again' using errcode = '0A000';
end $$;

revoke all on function private.master_upload_plan(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.replace_master_skus_preview(jsonb) from public, anon;
revoke all on function public.replace_master_skus_confirm(jsonb, text) from public, anon;
revoke all on function public.replace_master_skus(jsonb) from public, anon;
grant execute on function public.replace_master_skus_preview(jsonb) to authenticated;
grant execute on function public.replace_master_skus_confirm(jsonb, text) to authenticated;
grant execute on function public.replace_master_skus(jsonb) to authenticated;
