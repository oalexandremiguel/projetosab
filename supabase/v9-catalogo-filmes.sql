-- v9 · Catálogo de filmes (Cinema ao Ar Livre)
-- Aditivo: tabela nova catalog_films, ligada a um item do Catálogo (campanha).
-- A distribuidora fica só para uso interno: nunca sai na página pública.

create table if not exists public.catalog_films (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.catalog_items(id) on delete cascade,
  distributor text,                 -- interno (Risi Film, Films4You…)
  title text not null,
  original_title text,
  year int,
  country text,
  genres text[] not null default '{}',
  duration_min int,
  director text,
  age_rating text,                  -- M/6, M/12…
  synopsis text,
  image_url text,
  trailer_url text,
  awards text,
  rating numeric(3,2),              -- avaliação do público (escala 0–5)
  rating_count int,
  rating_source text default 'Letterboxd',
  imdb_id text,
  source_url text,                  -- página da distribuidora (interno)
  featured boolean not null default false,   -- "Os mais pedidos"
  active boolean not null default true,
  position int not null default 0,
  ext_key text,                     -- chave de importação (distribuidora:slug)
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists catalog_films_item_key on public.catalog_films(item_id, ext_key) where ext_key is not null;
create index if not exists catalog_films_item on public.catalog_films(item_id);
alter table public.catalog_films enable row level security;
drop policy if exists catalog_films_member on public.catalog_films;
create policy catalog_films_member on public.catalog_films for all using (is_member()) with check (is_member());

-- Página pública: acrescenta a lista de filmes (sem distribuidora nem link interno)
create or replace function public.get_media_kit(p_token uuid)
 returns jsonb language sql stable security definer set search_path to 'public'
as $function$
  select public.catalog_item_public(i, i.show_prices, i.show_conditions) || jsonb_build_object(
    'updated_at', greatest(i.updated_at, (select max(coalesce(m.reviewed_at, m.created_at)) from catalog_media m where m.item_id = i.id and m.status = 'aprovada')),
    'media', coalesce((select jsonb_agg(jsonb_build_object('kind', m.kind, 'network', m.network, 'format', m.format, 'path', m.file_path, 'extra', m.extra_paths, 'post_date', m.post_date,
        'brand', m.brand, 'caption', m.caption, 'reach', m.reach, 'views', m.views, 'impressions', m.impressions, 'likes', m.likes, 'comments', m.comments,
        'shares', m.shares, 'saves', m.saves, 'clicks', m.clicks, 'featured', m.featured) order by m.featured desc, m.position, m.post_date desc nulls last, m.created_at desc)
      from catalog_media m where m.item_id = i.id and m.status = 'aprovada'), '[]'::jsonb),
    'others', case when i.kind in ('criador', 'artista') then coalesce((select jsonb_agg(jsonb_build_object(
        'name', o.name, 'category', o.category, 'hero_pos', o.hero_pos,
        'photo', coalesce(o.cover_path, o.avatar_path, (select m.file_path from catalog_media m where m.item_id = o.id and m.status = 'aprovada' and m.kind = 'foto' order by m.featured desc, m.position, m.created_at limit 1)),
        'followers', (select sum((s->>'followers')::numeric) from jsonb_array_elements(o.socials) s where (s->>'followers') ~ '^[0-9.]+$'),
        'url', (select s->>'url' from jsonb_array_elements(o.socials) s where coalesce(s->>'url', '') <> '' order by (s->>'followers')::numeric desc nulls last limit 1),
        'kit', case when o.share_enabled then o.share_token end) order by o.position, o.name)
      from catalog_items o where o.kind = i.kind and o.status = 'ativo' and o.id <> i.id), '[]'::jsonb) else '[]'::jsonb end,
    'films', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'title', f.title, 'original_title', f.original_title, 'year', f.year, 'country', f.country,
        'genres', f.genres, 'duration_min', f.duration_min, 'director', f.director, 'age_rating', f.age_rating, 'synopsis', f.synopsis, 'image', f.image_url,
        'trailer', f.trailer_url, 'awards', f.awards, 'rating', f.rating, 'rating_count', f.rating_count, 'rating_source', f.rating_source, 'imdb_id', f.imdb_id,
        'featured', f.featured) order by f.featured desc, f.position, f.year desc nulls last, f.title)
      from catalog_films f where f.item_id = i.id and f.active), '[]'::jsonb),
    'company', (select jsonb_build_object('name', c.name, 'email', c.email, 'phone', c.phone, 'website', c.website) from company_settings c where c.id = 1))
  from catalog_items i where i.share_token = p_token and i.share_enabled
$function$;

-- Pedido de proposta com os filmes escolhidos: cria a oportunidade e a tarefa (via submit_contact_request)
-- e junta, só na nota interna, a distribuidora de cada filme.
create or replace function public.submit_film_request(p_token uuid, p_film_ids uuid[], p_name text, p_email text default null, p_phone text default null,
  p_company text default null, p_event_date date default null, p_location text default null, p_message text default null,
  p_newsletter_ok boolean default false, p_consent boolean default false, p_utm jsonb default null)
 returns boolean language plpgsql security definer set search_path to 'public'
as $function$
declare v_item catalog_items; v_list text; v_n int;
begin
  select * into v_item from catalog_items where share_token = p_token and share_enabled;
  if v_item.id is null then raise exception 'Link inválido.'; end if;
  if coalesce(array_length(p_film_ids, 1), 0) = 0 then raise exception 'Escolham pelo menos um filme.'; end if;
  if array_length(p_film_ids, 1) > 40 then raise exception 'Escolham no máximo 40 filmes.'; end if;
  select count(*), string_agg('• ' || f.title || coalesce(' (' || f.year || ')', '') || coalesce(' — ' || f.distributor, ''), E'\n' order by f.title)
    into v_n, v_list from catalog_films f where f.item_id = v_item.id and f.active and f.id = any(p_film_ids);
  if v_n = 0 then raise exception 'Os filmes escolhidos já não estão disponíveis.'; end if;
  return public.submit_contact_request(p_name, p_email, p_phone, p_company, null, 'Outro', p_event_date, p_location,
    concat_ws(E'\n\n', 'Filmes escolhidos no catálogo ' || v_item.name || ' (' || v_n || '):' || E'\n' || v_list, nullif(trim(coalesce(p_message, '')), '')),
    'site', v_item.name, p_utm, p_newsletter_ok, p_consent);
end $function$;
grant execute on function public.submit_film_request(uuid, uuid[], text, text, text, text, date, text, text, boolean, boolean, jsonb) to anon, authenticated;
