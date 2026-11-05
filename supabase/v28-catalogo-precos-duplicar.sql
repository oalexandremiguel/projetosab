-- v28 · Catálogo: marca interna "com preços", duplicar e apagar (com recuperação)
-- priced: só para a equipa (nunca aparece no link público). Separa as versões com preços das outras.
alter table public.catalog_items add column if not exists priced boolean not null default false;
-- apagar = sai do Catálogo e o link deixa de funcionar, mas fica recuperável (nada é apagado da base de dados)
alter table public.catalog_items add column if not exists deleted_at timestamptz;
alter table public.catalog_items drop constraint if exists catalog_items_status_check;
alter table public.catalog_items add constraint catalog_items_status_check check (status in ('ativo', 'inativo', 'apagado'));

-- versões que já mostram preços
update public.catalog_items set priced = true where show_prices = true and kind in ('campanha', 'projeto');

-- duplicar uma ficha com fotos, vídeos, secções, formatos e filmes (links novos, contagens a zero)
create or replace function public.catalog_duplicate(p_id uuid, p_name text default null)
returns uuid language plpgsql security invoker set search_path = public as $$
declare
  n uuid := gen_random_uuid();
  cols text;
begin
  if not exists (select 1 from catalog_items where id = p_id) then raise exception 'Ficha não encontrada'; end if;
  select string_agg(quote_ident(column_name), ',') into cols from information_schema.columns
   where table_schema = 'public' and table_name = 'catalog_items'
     and column_name not in ('id', 'name', 'status', 'upload_token', 'share_token', 'upload_enabled', 'created_by', 'created_at', 'updated_at',
                             'view_count', 'first_viewed_at', 'last_viewed_at', 'last_view_device', 'deleted_at');
  execute format('insert into catalog_items (id, name, status, upload_enabled, %1$s) select $1, coalesce(nullif(trim($2), ''''), name || '' (cópia)''), ''ativo'', false, %1$s from catalog_items where id = $3', cols)
    using n, p_name, p_id;

  select string_agg(quote_ident(column_name), ',') into cols from information_schema.columns
   where table_schema = 'public' and table_name = 'catalog_media' and column_name not in ('id', 'item_id');
  execute format('insert into catalog_media (item_id, %1$s) select $1, %1$s from catalog_media where item_id = $2 and status <> ''recusada''', cols) using n, p_id;

  select string_agg(quote_ident(column_name), ',') into cols from information_schema.columns
   where table_schema = 'public' and table_name = 'catalog_films' and column_name not in ('id', 'item_id', 'created_at', 'updated_at');
  execute format('insert into catalog_films (item_id, %1$s) select $1, %1$s from catalog_films where item_id = $2', cols) using n, p_id;
  return n;
end $$;
grant execute on function public.catalog_duplicate(uuid, text) to authenticated;
