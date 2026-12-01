-- Site público (www): lista leve de artistas e criadores ativos (sem dados de audiência)
create or replace function public.site_talents_public()
 returns jsonb language sql stable security definer set search_path to 'public'
as $f$
  select coalesce(jsonb_agg(jsonb_build_object(
      'kind', o.kind, 'name', o.name, 'category', o.category, 'hero_pos', o.hero_pos,
      'photo', coalesce(o.cover_path, o.avatar_path, (select m.file_path from catalog_media m where m.item_id = o.id and m.status = 'aprovada' and m.kind = 'foto' order by m.featured desc, m.position, m.created_at limit 1)),
      'kit', case when o.share_enabled then o.share_token end)
    order by o.kind, o.position, o.name), '[]'::jsonb)
  from catalog_items o where o.kind in ('criador', 'artista') and o.status = 'ativo'
$f$;
revoke execute on function public.site_talents_public() from public;
grant execute on function public.site_talents_public() to anon, authenticated;

-- v56: site_talents_public passa a incluir tagline, cidade, seguidores, redes e marcas (dados do board)
-- (ver migração v56_site_talents_board_info)
