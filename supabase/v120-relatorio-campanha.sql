-- v120 · Relatório de estatísticas por campanha (aplicado a 30/12/2026)
-- Link público relatorio.html?t=<report_token>: resumo, conteúdo a conteúdo, capturas e ZIP com todos os prints.
-- Só entram estatísticas aprovadas (catalog_media.kind = 'estatistica', status = 'aprovada') ligadas à peça (campaign_item_id).
alter table public.projects add column if not exists report_token uuid unique;

create or replace function public.get_campaign_report(p_token uuid)
returns json language sql stable security definer set search_path to 'public' as $$
  with p as (select id, name, client_name, event_date from projects where report_token = p_token and deleted_at is null and status <> 'cancelado'),
  it as (
    select ci.id, ci.title, ci.item_date, ci.platform, ci.format, ci.publish_url, coalesce(cat.name, ci.creator_name) as creator,
      st.views, st.reach, st.impressions, st.likes, st.comments, st.shares, st.saves, st.clicks, st.post_url,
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
        'shares', shares, 'saves', saves, 'clicks', clicks, 'shots', shots) order by item_date nulls last, title) from it), '[]'::json)
  ) end;
$$;
revoke all on function public.get_campaign_report(uuid) from public;
grant execute on function public.get_campaign_report(uuid) to anon, authenticated;
