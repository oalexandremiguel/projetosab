-- v121 · Estatísticas de stories no relatório de campanha (aplicado a 31/12/2026)
-- O Instagram dá, por story, visualizações, interações (sem detalhe), atividade no perfil e % de seguidores / não seguidores.
-- interactions: total quando a plataforma não detalha gostos/comentários/partilhas.
-- detail: { non_followers_pct, frames: [{ n, views, interactions, profile_activity, followers_pct, non_followers_pct }] }
alter table public.catalog_media add column if not exists interactions integer;
alter table public.catalog_media add column if not exists profile_activity integer;
alter table public.catalog_media add column if not exists detail jsonb;

create or replace function public.get_campaign_report(p_token uuid)
returns json language sql stable security definer set search_path to 'public' as $$
  with p as (select id, name, client_name, event_date from projects where report_token = p_token and deleted_at is null and status <> 'cancelado'),
  it as (
    select ci.id, ci.title, ci.item_date, ci.platform, ci.format, ci.publish_url, coalesce(cat.name, ci.creator_name) as creator,
      st.views, st.reach, st.impressions, st.likes, st.comments, st.shares, st.saves, st.clicks, st.post_url,
      st.interactions, st.profile_activity, st.detail,
      case when st.file_path is null then '[]'::jsonb else to_jsonb(array_prepend(st.file_path, coalesce(st.extra_paths, '{}'::text[]))) end as shots
    from campaign_items ci join p on p.id = ci.project_id
    left join catalog_items cat on cat.id = ci.creator_id
    left join lateral (select * from catalog_media m where m.campaign_item_id = ci.id and m.kind = 'estatistica' and m.status = 'aprovada' order by m.reviewed_at desc nulls last, m.created_at desc limit 1) st on true
    where ci.kind = 'conteudo' and ci.status <> 'cancelado'
  )
  select case when not exists (select 1 from p) then null else json_build_object(
    'project', (select name from p), 'client', (select client_name from p),
    'from', (select min(item_date) from it), 'to', (select max(item_date) from it),
    'items', coalesce((select json_agg(json_build_object('title', title, 'date', item_date, 'platform', platform, 'format', format, 'creator', creator,
        'url', coalesce(publish_url, post_url), 'views', views, 'reach', reach, 'impressions', impressions, 'likes', likes, 'comments', comments,
        'shares', shares, 'saves', saves, 'clicks', clicks, 'interactions', interactions, 'profile_activity', profile_activity, 'detail', detail,
        'shots', shots) order by item_date nulls last, title) from it), '[]'::json)
  ) end;
$$;
revoke all on function public.get_campaign_report(uuid) from public;
grant execute on function public.get_campaign_report(uuid) to anon, authenticated;
