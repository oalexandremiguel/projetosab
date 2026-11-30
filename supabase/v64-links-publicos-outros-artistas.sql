-- v64 · Links públicos do Board Outros Artistas, iguais aos outros catálogos (catalogo.html?t=…).
--   Um catálogo com partner_cat preenchido mostra os artistas de partner_artists desse tipo de evento,
--   só com o preço de venda (cachet × (1 + markup_pct/100)); o custo interno e a agência de origem nunca saem.

alter table public.catalog_collections add column if not exists partner_cat text
  check (partner_cat is null or partner_cat in ('AL', 'PA', 'AU', 'PE'));

create or replace function public.partner_artist_public(a partner_artists, p_cat text, p_prices boolean, p_cond boolean)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'name', a.name, 'kind', 'artista', 'category', a.tag, 'tagline', a.description,
    'formats', jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'price', case when p_prices and (a.prices->p_cat->>'cachet') is not null
                    then round((a.prices->p_cat->>'cachet')::numeric * (1 + coalesce(a.markup_pct, 10) / 100)) end,
      'note', case when (a.prices->p_cat->>'cachet') is null then 'Sob consulta' end,
      'crew', case when p_cond then nullif(a.prices->p_cat->>'crew', '')::int end))),
    'videos', case when a.youtube_id is not null then jsonb_build_array(jsonb_build_object('url', 'https://www.youtube.com/watch?v=' || a.youtube_id, 'title', 'Ouvir')) else '[]'::jsonb end,
    'photos', '[]'::jsonb);
$$;
revoke all on function public.partner_artist_public(partner_artists, text, boolean, boolean) from public, anon, authenticated;

create or replace function public.get_catalog(p_token uuid)
 returns jsonb language sql stable security definer set search_path to 'public' as $function$
  select jsonb_build_object(
    'name', c.name, 'title', c.title, 'intro', c.intro, 'show_prices', c.show_prices,
    'conditions', case when c.show_conditions then c.conditions else null end,
    'updated_at', case when c.partner_cat is not null
      then greatest(c.updated_at, (select max(a.updated_at) from partner_artists a where a.status = 'ativo' and a.prices ? c.partner_cat))
      else greatest(c.updated_at, (select max(i.updated_at) from catalog_items i where i.status = 'ativo' and (i.kind = any(c.kinds) or i.id = any(c.item_ids)))) end,
    'items', case when c.partner_cat is not null
      then coalesce((select jsonb_agg(public.partner_artist_public(a, c.partner_cat, c.show_prices, c.show_conditions) order by a.position, a.name)
             from partner_artists a where a.status = 'ativo' and a.prices ? c.partner_cat), '[]'::jsonb)
      else coalesce((select jsonb_agg(public.catalog_item_public(i, c.show_prices, c.show_conditions)
          || jsonb_build_object('kit', case when i.share_enabled then i.share_token end,
               'photos', coalesce((select jsonb_agg(m.file_path) from (select m.file_path from catalog_media m where m.item_id = i.id and m.status = 'aprovada' and not m.hidden and m.kind = 'foto' order by m.featured desc, m.position, m.created_at desc limit 6) m), '[]'::jsonb))
        order by case when cardinality(c.item_ids) > 0 then array_position(c.item_ids, i.id) end, i.position, i.name)
      from catalog_items i where i.status = 'ativo' and (case when cardinality(c.item_ids) > 0 then i.id = any(c.item_ids) else i.kind = any(c.kinds) end)), '[]'::jsonb) end,
    'company', (select jsonb_build_object('name', s.name, 'email', s.email, 'phone', s.phone, 'website', s.website) from company_settings s where s.id = 1))
  from catalog_collections c where c.share_token = p_token and c.share_enabled
$function$;

-- um link por tipo de evento (o que está entre parênteses no nome é só interno e não aparece no link)
insert into public.catalog_collections (name, title, intro, kinds, item_ids, show_prices, show_conditions, conditions, share_enabled, partner_cat)
select v.name, 'O nosso ritmo é Are&Be.', v.intro, array['artista'], '{}', true, true,
  'Valores + IVA. Alojamento, refeições, voos (se aplicável) e licenças SPA/IGAC de toda a comitiva ficam a cargo do promotor. Rider técnico e condições de cada artista enviados com a proposta.', true, v.cat
from (values
  ('Catálogo de Artistas 2027 · Ar Livre (outros artistas)', 'Artistas para festas, festivais e palcos ao ar livre.', 'AL'),
  ('Catálogo de Artistas 2027 · Passagem de Ano (outros artistas)', 'Artistas para a noite de Passagem de Ano.', 'PA'),
  ('Catálogo de Artistas 2027 · Auditórios (outros artistas)', 'Artistas para auditórios, cineteatros e salas.', 'AU'),
  ('Catálogo de Artistas 2027 · Projetos Especiais (outros artistas)', 'Espetáculos especiais, infantis e experiências para a comunidade.', 'PE')
) as v(name, intro, cat)
where not exists (select 1 from public.catalog_collections where partner_cat = v.cat);
