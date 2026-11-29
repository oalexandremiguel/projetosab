-- v57 · Páginas de links tipo Linktree (bilhetes.html?p=<slug>, atalhos /bilhetes e /auditorio/bilhetes)
-- Mostram sozinhas as próximas datas à venda (projetos de bilheteira e datas da Tour com link de compra) e links fixos.
-- Regista os cliques de cada link. Aditivo.
alter table public.projects add column if not exists ticket_url text;
alter table public.projects add column if not exists poster_url text;
alter table public.projects add column if not exists public_listed boolean not null default true;
alter table public.tour_shows add column if not exists ticket_url text;
alter table public.tour_shows add column if not exists poster_url text;
comment on column public.projects.ticket_url is 'Link de compra dos bilhetes (BOL…), mostrado nas páginas de links.';
comment on column public.projects.public_listed is 'Mostrar a data nas páginas de links (bilhetes.html) quando tem link de compra.';

create table if not exists public.link_pages (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  title text not null,
  subtitle text,
  theme text not null default 'areandbe' check (theme in ('areandbe', 'auditorio')),
  venue_series_id uuid references public.venue_series(id),   -- só as datas deste espaço (null = todas)
  include_tours boolean not null default true,
  links jsonb not null default '[]'::jsonb,                   -- [{label, url}]
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.link_pages enable row level security;
drop policy if exists link_pages_select on public.link_pages;
create policy link_pages_select on public.link_pages for select using (is_member());
drop policy if exists link_pages_admin on public.link_pages;
create policy link_pages_admin on public.link_pages for all using (is_admin()) with check (is_admin());

create table if not exists public.link_page_clicks (
  id bigint generated always as identity primary key,
  page_id uuid references public.link_pages(id) on delete cascade,
  target text not null,          -- 'p:<project id>', 't:<tour show id>' ou 'l:<n.º do link>'
  clicked_at timestamptz not null default now()
);
create index if not exists link_page_clicks_page on public.link_page_clicks(page_id, clicked_at);
alter table public.link_page_clicks enable row level security;
drop policy if exists link_page_clicks_admin on public.link_page_clicks;
create policy link_page_clicks_admin on public.link_page_clicks for select using (is_admin());

-- conteúdo público de uma página: configuração + próximas datas com link de compra
create or replace function public.link_page(p_slug text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare lp link_pages; d date := (now() at time zone 'Europe/Lisbon')::date; ev jsonb;
begin
  select * into lp from link_pages where slug = p_slug and enabled;
  if lp.id is null then return null; end if;
  select coalesce(jsonb_agg(e order by e->>'date', e->>'name'), '[]'::jsonb) into ev from (
    select jsonb_build_object('id', 'p:' || p.id, 'name', p.name, 'date', p.event_date, 'url', p.ticket_url, 'poster', p.poster_url,
      'place', coalesce((select r->>'name' from venue_series v, jsonb_array_elements(v.rooms) r where v.id = p.venue_series_id and r->>'key' = p.venue_room limit 1), p.location),
      'venue', (select v.name from venue_series v where v.id = p.venue_series_id),
      'price', (select min((t->>'price')::numeric) from jsonb_array_elements(coalesce(p.ticket_types, '[]'::jsonb)) t where (t->>'price')::numeric > 0),
      'soldout', p.ticket_capacity is not null and (select coalesce(sum(qty), 0) from project_ticket_sales s where s.project_id = p.id) >= p.ticket_capacity) e
    from projects p
    where p.deleted_at is null and p.public_listed and nullif(trim(p.ticket_url), '') is not null and p.event_date >= d
      and p.status in ('preparacao', 'execucao') and (lp.venue_series_id is null or p.venue_series_id = lp.venue_series_id)
    union all
    select jsonb_build_object('id', 't:' || s.id, 'name', coalesce(nullif(trim(s.name), ''), t.name), 'date', s.show_date, 'url', s.ticket_url, 'poster', s.poster_url,
      'place', concat_ws(' · ', s.venue, s.city), 'venue', t.artist_name, 'price', s.ticket_price, 'soldout', false)
    from tour_shows s join tours t on t.id = s.tour_id
    where lp.include_tours and lp.venue_series_id is null and nullif(trim(s.ticket_url), '') is not null and s.show_date >= d
  ) x(e);
  return jsonb_build_object('id', lp.id, 'title', lp.title, 'subtitle', lp.subtitle, 'theme', lp.theme, 'links', lp.links, 'events', ev);
end $$;
grant execute on function public.link_page(text) to anon, authenticated;

create or replace function public.link_page_click(p_page uuid, p_target text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_target !~ '^(p|t|l):[0-9a-f-]{1,36}$' then return; end if;
  if not exists (select 1 from link_pages where id = p_page and enabled) then return; end if;
  if (select count(*) from link_page_clicks where page_id = p_page and clicked_at > now() - interval '1 minute') > 120 then return; end if;
  insert into link_page_clicks(page_id, target) values (p_page, p_target);
end $$;
grant execute on function public.link_page_click(uuid, text) to anon, authenticated;

-- as duas páginas iniciais
insert into link_pages (slug, title, subtitle, theme, venue_series_id, include_tours, links)
select 'auditorio-bombeiros', 'Auditório Bombeiros Pinhal Novo', 'Próximos espetáculos e bilhetes', 'auditorio', v.id, false,
  jsonb_build_array(
    jsonb_build_object('label', 'Organizar um evento ou pedir uma data', 'url', 'https://projetosab.areandbe.pt/auditorio'),
    jsonb_build_object('label', 'Instagram', 'url', 'https://www.instagram.com/auditoriobombeirospinhalnovo/'))
from venue_series v where v.name = 'Auditório Bombeiros' and not exists (select 1 from link_pages where slug = 'auditorio-bombeiros') limit 1;
insert into link_pages (slug, title, subtitle, theme, include_tours, links)
select 'areandbe', 'Are&Be', 'Espetáculos com bilhetes à venda', 'areandbe', true,
  jsonb_build_array(
    jsonb_build_object('label', 'Site da Are&Be', 'url', 'https://areandbe.pt'),
    jsonb_build_object('label', 'Marcar reunião', 'url', 'https://projetosab.areandbe.pt/reuniao'),
    jsonb_build_object('label', 'Auditório Bombeiros Pinhal Novo', 'url', 'https://projetosab.areandbe.pt/auditorio'))
where not exists (select 1 from link_pages where slug = 'areandbe');
