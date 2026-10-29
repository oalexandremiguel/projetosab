-- v11 · Board de criadores: página de campanha com todos os criadores ativos e pedido de proposta
-- Aditivo. Uma campanha passa a ser "board" quando tem em sections um bloco {"type":"board","kinds":["criador"]}.

create or replace function public.board_items_public(p_kinds text[])
 returns jsonb language sql stable security definer set search_path to 'public'
as $function$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', o.id, 'kind', o.kind, 'name', o.name, 'category', o.category, 'tagline', o.tagline, 'city', o.city, 'hero_pos', o.hero_pos,
      'photo', coalesce(o.cover_path, o.avatar_path, (select m.file_path from catalog_media m where m.item_id = o.id and m.status = 'aprovada' and m.kind = 'foto' order by m.featured desc, m.position, m.created_at limit 1)),
      'avatar', o.avatar_path,
      'socials', (select coalesce(jsonb_agg(jsonb_build_object('network', s->>'network', 'handle', s->>'handle', 'url', s->>'url', 'followers', s->'followers')), '[]'::jsonb) from jsonb_array_elements(coalesce(o.socials, '[]'::jsonb)) s where coalesce(s->>'handle', '') <> ''),
      'followers', (select sum((s->>'followers')::numeric) from jsonb_array_elements(coalesce(o.socials, '[]'::jsonb)) s where (s->>'followers') ~ '^[0-9.]+$'),
      'tags', o.tags, 'audience', o.audience, 'insights', o.insights,
      'brands', (select coalesce(jsonb_agg(w->>'brand'), '[]'::jsonb) from jsonb_array_elements(coalesce(o.works, '[]'::jsonb)) w where coalesce(w->>'brand', '') <> ''),
      'photos', (select count(*) from catalog_media m where m.item_id = o.id and m.status = 'aprovada' and m.kind = 'foto'),
      'kit', case when o.share_enabled then o.share_token end)
    order by o.position, o.name), '[]'::jsonb)
  from catalog_items o where o.kind = any(p_kinds) and o.status = 'ativo'
$function$;
revoke execute on function public.board_items_public(text[]) from anon, authenticated;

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
    'board', case when i.kind = 'campanha' and exists (select 1 from jsonb_array_elements(coalesce(i.sections, '[]'::jsonb)) s where s->>'type' = 'board')
      then public.board_items_public(coalesce((select array_agg(k) from jsonb_array_elements(coalesce(i.sections, '[]'::jsonb)) s, jsonb_array_elements_text(coalesce(s->'kinds', '["criador"]'::jsonb)) k where s->>'type' = 'board'), array['criador']))
      else null end,
    'company', (select jsonb_build_object('name', c.name, 'email', c.email, 'phone', c.phone, 'website', c.website) from company_settings c where c.id = 1))
  from catalog_items i where i.share_token = p_token and i.share_enabled
$function$;

create or replace function public.submit_board_request(p_token uuid, p_item_ids uuid[], p_name text, p_email text default null, p_phone text default null,
  p_company text default null, p_event_date date default null, p_location text default null, p_message text default null,
  p_consent boolean default false, p_utm jsonb default null)
 returns boolean language plpgsql security definer set search_path to 'public'
as $function$
declare v_item catalog_items; v_list text; v_n int;
begin
  select * into v_item from catalog_items where share_token = p_token and share_enabled and kind = 'campanha';
  if v_item.id is null then raise exception 'Link inválido.'; end if;
  if coalesce(array_length(p_item_ids, 1), 0) = 0 then raise exception 'Escolham pelo menos um criador.'; end if;
  if array_length(p_item_ids, 1) > 30 then raise exception 'Escolham no máximo 30 criadores.'; end if;
  select count(*), string_agg('• ' || o.name || coalesce(' — ' || nullif(o.category, ''), ''), E'\n' order by o.name)
    into v_n, v_list from catalog_items o where o.id = any(p_item_ids) and o.status = 'ativo' and o.kind in ('criador', 'artista');
  if v_n = 0 then raise exception 'Os criadores escolhidos já não estão disponíveis.'; end if;
  return public.submit_contact_request(p_name, p_email, p_phone, p_company, null, 'Comunicação Digital', p_event_date, p_location,
    concat_ws(E'\n\n', 'Criadores escolhidos em ' || v_item.name || ' (' || v_n || '):' || E'\n' || v_list, nullif(trim(coalesce(p_message, '')), '')),
    'site', v_item.name, p_utm, false, p_consent);
end $function$;
grant execute on function public.submit_board_request(uuid, uuid[], text, text, text, text, date, text, text, boolean, jsonb) to anon, authenticated;
