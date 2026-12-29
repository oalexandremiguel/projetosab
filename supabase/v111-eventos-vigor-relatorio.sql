-- Eventos Vigor · relatório do evento no resumo do cliente: estatísticas de cada conteúdo nas redes (com os prints, para a marca descarregar) e saídas na imprensa

create table if not exists public.signup_stats (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.signup_events(id) on delete cascade,
  profile text not null,
  piece text not null,
  published_on date,
  views int,
  reach int,
  interactions int,
  link_clicks int,
  clicks_note text,
  notes text,
  shots jsonb not null default '[]'::jsonb,
  position int not null default 0,
  client_visible boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists signup_stats_event on public.signup_stats(event_id);
alter table public.signup_stats enable row level security;
drop policy if exists signup_stats_m on public.signup_stats;
create policy signup_stats_m on public.signup_stats for all using (is_member()) with check (is_member());

create table if not exists public.signup_press (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.signup_events(id) on delete cascade,
  outlet text not null,
  format text,
  published_on date,
  title text,
  url text not null,
  position int not null default 0,
  client_visible boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists signup_press_event on public.signup_press(event_id);
alter table public.signup_press enable row level security;
drop policy if exists signup_press_m on public.signup_press;
create policy signup_press_m on public.signup_press for all using (is_member()) with check (is_member());

-- avaliação da Are&Be (texto e pontos a melhorar), escrita pela equipa no evento
alter table public.signup_events add column if not exists team_review text;
alter table public.signup_events add column if not exists team_improve text[];

-- o que o cliente vê no relatório (só as linhas visíveis)
create or replace function public.signup_client_report(p_share text) returns jsonb language sql stable security definer set search_path = public as $$
  with e as (select * from signup_events where share_token = p_share and deleted_at is null)
  select jsonb_build_object(
    'stats', coalesce((select jsonb_agg(jsonb_build_object('profile', s.profile, 'piece', s.piece, 'on', s.published_on, 'views', s.views, 'reach', s.reach,
        'interactions', s.interactions, 'clicks', s.link_clicks, 'clicks_note', s.clicks_note, 'notes', s.notes,
        'shots', coalesce((select jsonb_agg(jsonb_build_object('url', x->>'url', 'name', x->>'name')) from jsonb_array_elements(s.shots) x), '[]'::jsonb))
        order by s.profile, s.position, s.published_on, s.created_at) from signup_stats s where s.event_id = e.id and s.client_visible), '[]'::jsonb),
    'press', coalesce((select jsonb_agg(jsonb_build_object('outlet', p.outlet, 'format', p.format, 'on', p.published_on, 'title', p.title, 'url', p.url)
        order by p.position, p.published_on, p.created_at) from signup_press p where p.event_id = e.id and p.client_visible), '[]'::jsonb),
    'team_review', e.team_review,
    'team_improve', coalesce(to_jsonb(e.team_improve), '[]'::jsonb),
    'client_review', (select jsonb_build_object('name', f.respondent_name, 'role', f.respondent_role, 'at', f.created_at,
        'overall', f.rating_overall, 'communication', f.rating_communication, 'quality', f.rating_quality, 'punctuality', f.rating_punctuality,
        'nps', f.nps, 'again', f.again, 'liked', f.liked_most, 'improve', f.improve)
        from feedback f where e.project_id is not null and f.project_id = e.project_id and coalesce(f.kind, 'cliente') = 'cliente' order by f.created_at desc limit 1))
  from e
$$;
revoke all on function public.signup_client_report(text) from public;
grant execute on function public.signup_client_report(text) to anon, authenticated;
