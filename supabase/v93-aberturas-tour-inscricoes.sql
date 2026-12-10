-- v93 · Registo detalhado também na conta corrente das tours (conta.html, ex.: Tour Vistoria) e no resumo das inscrições
-- para o cliente (inscricoes-painel.html, ex.: Cookie Sessions). Pedido do Alexandre, 10/12/2026. Aditivo.
alter table public.client_link_views add column if not exists tour_id uuid references public.tours(id) on delete cascade;
alter table public.client_link_views add column if not exists signup_event_id uuid references public.signup_events(id) on delete cascade;
create index if not exists client_link_views_tour on public.client_link_views (tour_id, viewed_at);
create index if not exists client_link_views_signup on public.client_link_views (signup_event_id, viewed_at);
alter table public.client_link_views drop constraint if exists client_link_views_kind_check;
alter table public.client_link_views add constraint client_link_views_kind_check check (kind in ('resumo', 'data', 'tour', 'inscricoes'));
alter table public.tours add column if not exists view_count integer not null default 0, add column if not exists last_viewed_at timestamptz;
alter table public.signup_events add column if not exists view_count integer not null default 0, add column if not exists last_viewed_at timestamptz;

-- p_token passa a texto (o resumo das inscrições usa um token de texto); os outros continuam a funcionar igual
drop function if exists public.log_client_link_view(text, uuid, text, text);
create or replace function public.log_client_link_view(p_kind text, p_token text, p_ua text default null, p_vid text default null)
 returns void language plpgsql security definer set search_path to 'public'
as $function$
declare v venue_series; pj projects; tr tours; se signup_events;
  v_ua text := left(coalesce(p_ua, ''), 400); v_vid text := left(nullif(trim(coalesce(p_vid, '')), ''), 64);
  v_dev text; v_br text; v_bot boolean; v_n int; v_title text; v_url text; g jsonb := '{}'::jsonb;
begin
  if coalesce(p_token, '') = '' then return; end if;
  if p_kind = 'resumo' then
    select * into v from venue_series where share_token::text = p_token and share_enabled and deleted_at is null;
    if v.id is null then return; end if;
  elsif p_kind = 'data' then
    select * into pj from projects where upload_token::text = p_token and upload_enabled and project_type = 'bilheteira' and deleted_at is null;
    if pj.id is null then return; end if;
  elsif p_kind = 'tour' then
    select * into tr from tours where share_token::text = p_token and share_enabled;
    if tr.id is null then return; end if;
  elsif p_kind = 'inscricoes' then
    select * into se from signup_events where share_token::text = p_token and deleted_at is null;
    if se.id is null then return; end if;
  else return; end if;
  v_bot := ua_is_bot(v_ua); v_dev := ua_device(v_ua); v_br := ua_browser(v_ua);
  if exists (select 1 from client_link_views where kind = p_kind and user_agent = v_ua and viewed_at > now() - interval '5 minutes'
             and (venue_series_id = v.id or project_id = pj.id or tour_id = tr.id or signup_event_id = se.id)) then return; end if;
  if not v_bot then g := request_geo(); end if;
  insert into client_link_views(kind, venue_series_id, project_id, tour_id, signup_event_id, device, user_agent, suspect, visitor_id, browser, city, region, country, network, postal, lat, lon)
    values (p_kind, v.id, pj.id, tr.id, se.id, v_dev, v_ua, v_bot, v_vid, v_br, g->>'city', g->>'region', g->>'country', g->>'network', g->>'postal', (g->>'lat')::numeric, (g->>'lon')::numeric);
  if v_bot then return; end if;
  if p_kind = 'resumo' then
    update venue_series set view_count = view_count + 1, last_viewed_at = now(), last_view_device = v_dev where id = v.id returning view_count into v_n;
    v_title := coalesce(v.client_name, 'Cliente') || ' abriu o resumo · ' || v.name; v_url := '#/sala/' || v.id;
  elsif p_kind = 'data' then
    update projects set link_view_count = link_view_count + 1, link_last_viewed_at = now(), link_last_view_device = v_dev where id = pj.id returning link_view_count into v_n;
    v_title := coalesce(nullif(trim(pj.ticket_share_party), ''), pj.client_name, 'Cliente') || ' abriu as vendas · ' || pj.name; v_url := '#/projeto/' || pj.id;
  elsif p_kind = 'tour' then
    update tours set view_count = view_count + 1, last_viewed_at = now() where id = tr.id returning view_count into v_n;
    v_title := coalesce(nullif(trim(tr.artist_name), ''), 'Artista') || ' abriu a conta corrente · ' || tr.name; v_url := '#/tour/' || tr.id;
  else
    update signup_events set view_count = view_count + 1, last_viewed_at = now() where id = se.id returning view_count into v_n;
    v_title := 'Cliente abriu o resumo das inscrições · ' || se.title; v_url := '#/inscricoes/' || se.id;
  end if;
  insert into notifications(user_id, kind, title, body, url)
    select p.id, 'project', v_title, 'Agora (' || concat_ws(' · ', v_dev, v_br, geo_txt(g)) || ')' || case when v_n = 1 then ', pela primeira vez.' else ', ' || v_n || '.ª vez.' end, v_url
    from profiles p where p.status = 'ativo' and p.role = 'admin';
end $function$;
revoke all on function public.log_client_link_view(text, text, text, text) from public;
grant execute on function public.log_client_link_view(text, text, text, text) to anon, authenticated;
