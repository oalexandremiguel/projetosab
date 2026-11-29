-- v53 · Aberturas dos links do cliente: o resumo do espaço parceiro (parceiro.html) e o link de cada data de bilheteira (upload.html).
-- Regista cada entrada do cliente (não a equipa com sessão iniciada, nem filtros automáticos dos emails) e avisa os administradores. Aditivo.
alter table public.venue_series add column if not exists view_count integer not null default 0;
alter table public.venue_series add column if not exists last_viewed_at timestamptz;
alter table public.venue_series add column if not exists last_view_device text;
alter table public.projects add column if not exists link_view_count integer not null default 0;
alter table public.projects add column if not exists link_last_viewed_at timestamptz;
alter table public.projects add column if not exists link_last_view_device text;

create table if not exists public.client_link_views (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('resumo', 'data')),
  venue_series_id uuid references public.venue_series(id) on delete cascade,
  project_id uuid references public.projects(id) on delete cascade,
  viewed_at timestamptz not null default now(),
  device text,
  user_agent text,
  suspect boolean not null default false
);
create index if not exists client_link_views_venue on public.client_link_views (venue_series_id, viewed_at);
create index if not exists client_link_views_project on public.client_link_views (project_id, viewed_at);
alter table public.client_link_views enable row level security;
drop policy if exists client_link_views_admin on public.client_link_views;
create policy client_link_views_admin on public.client_link_views for select using (is_admin());

-- p_kind: 'resumo' (token = venue_series.share_token) ou 'data' (token = projects.upload_token, só projetos de bilheteira)
create or replace function public.log_client_link_view(p_kind text, p_token uuid, p_ua text default null)
 returns void language plpgsql security definer set search_path to 'public'
as $function$
declare v venue_series; pj projects; v_ua text := left(coalesce(p_ua, ''), 400); v_dev text; v_bot boolean; v_n int; v_title text; v_url text;
begin
  if p_kind = 'resumo' then
    select * into v from venue_series where share_token = p_token and share_enabled and deleted_at is null;
    if v.id is null then return; end if;
  elsif p_kind = 'data' then
    select * into pj from projects where upload_token = p_token and upload_enabled and project_type = 'bilheteira' and deleted_at is null;
    if pj.id is null then return; end if;
  else return; end if;
  v_bot := v_ua = '' or v_ua ~* '(bot\M|bot/|crawl|spider|preview|scan|safelinks|safe-links|barracuda|mimecast|proofpoint|fortinet|forcepoint|symantec|trendmicro|sophos|cisco|curl|wget|python|go-http|java/|okhttp|headless|phantom|slurp|facebookexternalhit|whatsapp|linkexpander|validator|lighthouse)';
  v_dev := case when v_ua ~* 'iphone' then 'iPhone' when v_ua ~* 'ipad' then 'iPad' when v_ua ~* 'android' then 'Android'
                when v_ua ~* 'macintosh' then 'Mac' when v_ua ~* 'windows' then 'Windows' when v_ua ~* 'linux' then 'Linux' else 'outro' end;
  -- a mesma pessoa a recarregar a página (mesmo browser, menos de 30 min) conta uma vez
  if exists (select 1 from client_link_views where kind = p_kind and user_agent = v_ua and viewed_at > now() - interval '30 minutes'
             and (venue_series_id = v.id or project_id = pj.id)) then return; end if;
  insert into client_link_views(kind, venue_series_id, project_id, device, user_agent, suspect)
    values (p_kind, v.id, pj.id, v_dev, v_ua, v_bot);
  if v_bot then return; end if;
  if p_kind = 'resumo' then
    update venue_series set view_count = view_count + 1, last_viewed_at = now(), last_view_device = v_dev where id = v.id returning view_count into v_n;
    v_title := coalesce(v.client_name, 'Cliente') || ' abriu o resumo · ' || v.name; v_url := '#/sala/' || v.id;
  else
    update projects set link_view_count = link_view_count + 1, link_last_viewed_at = now(), link_last_view_device = v_dev where id = pj.id returning link_view_count into v_n;
    v_title := coalesce(nullif(trim(pj.ticket_share_party), ''), pj.client_name, 'Cliente') || ' abriu as vendas · ' || pj.name; v_url := '#/projeto/' || pj.id;
  end if;
  insert into notifications(user_id, kind, title, body, url)
    select p.id, 'project', v_title, 'Agora (' || v_dev || ')' || case when v_n = 1 then ', pela primeira vez.' else ', ' || v_n || '.ª vez.' end, v_url
    from profiles p where p.status = 'ativo' and p.role = 'admin';
end $function$;
revoke all on function public.log_client_link_view(text, uuid, text) from public;
grant execute on function public.log_client_link_view(text, uuid, text) to anon, authenticated;
