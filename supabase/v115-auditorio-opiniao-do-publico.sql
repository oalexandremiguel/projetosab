-- v115 · Auditório: opinião do público. Um endereço fixo (/publico) com os espetáculos dos últimos 14 dias; respostas anónimas.
alter table public.projects add column if not exists audience_open boolean;  -- null = automático (bilheteira sim, aluguer de sala não)

create table if not exists public.audience_feedback (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete restrict,
  visitor_id text not null,          -- código aleatório do browser, só para não repetir a resposta
  nps integer not null check (nps between 0 and 10),
  rating_show integer not null check (rating_show between 1 and 5),
  rating_sound integer check (rating_sound between 1 and 5),
  rating_comfort integer check (rating_comfort between 1 and 5),
  rating_welcome integer check (rating_welcome between 1 and 5),
  rating_ticket integer check (rating_ticket between 1 and 5),
  source text check (source in ('redes','amigos','cartaz','artista','site','outro')),
  improve text, wish text,
  created_at timestamptz not null default now(),
  unique (project_id, visitor_id)
);
alter table public.audience_feedback enable row level security;
revoke all on public.audience_feedback from anon, authenticated;
grant select on public.audience_feedback to authenticated;
create policy audience_feedback_read on public.audience_feedback for select to authenticated using (is_admin());

-- datas que o público pode avaliar: do dia do espetáculo até 14 dias depois
create or replace function public._audience_projects(p_brand text)
returns setof public.projects language sql stable security definer set search_path to 'public' as $$
  select p.* from projects p join venue_series v on v.id = p.venue_series_id
  where v.brand = p_brand and v.deleted_at is null and p.deleted_at is null
    and p.status not in ('em_analise', 'por_aprovar', 'cancelado')
    and coalesce(p.audience_open, p.project_type = 'bilheteira' and coalesce(p.venue_deal, '') <> 'aluguer')
    and p.event_date between (now() at time zone 'Europe/Lisbon')::date - 14 and (now() at time zone 'Europe/Lisbon')::date
$$;

create or replace function public.audience_shows(p_brand text default 'auditorio')
returns jsonb language sql stable security definer set search_path to 'public' as $$
  select jsonb_build_object('venue', coalesce(v.public_name, v.name), 'google', v.google_review_url,
    'shows', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'date', p.event_date) order by p.event_date desc, p.name) from _audience_projects(p_brand) p), '[]'::jsonb))
  from venue_series v where v.brand = p_brand and v.deleted_at is null order by v.created_at limit 1
$$;

create or replace function public.submit_audience_feedback(p_show uuid, p_visitor text, p jsonb, p_brand text default 'auditorio')
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare v_nps int; v_show int; v_vid text := left(trim(coalesce(p_visitor, '')), 64); n int;
begin
  if not exists (select 1 from _audience_projects(p_brand) x where x.id = p_show) then raise exception 'As opiniões deste espetáculo já fecharam.'; end if;
  if length(v_vid) < 8 then raise exception 'Não foi possível enviar. Atualize a página e tente de novo.'; end if;
  v_nps := nullif(p->>'nps', '')::int; v_show := nullif(p->>'show', '')::int;
  if v_nps is null or v_nps not between 0 and 10 then raise exception 'Falta a recomendação (0 a 10).'; end if;
  if v_show is null or v_show not between 1 and 5 then raise exception 'Falta a avaliação do espetáculo.'; end if;
  if (select count(*) from audience_feedback where project_id = p_show) >= 3000 then raise exception 'Já recebemos o número máximo de respostas. Obrigado!'; end if;
  insert into audience_feedback(project_id, visitor_id, nps, rating_show, rating_sound, rating_comfort, rating_welcome, rating_ticket, source, improve, wish)
  values (p_show, v_vid, v_nps, v_show, nullif(p->>'sound', '')::int, nullif(p->>'comfort', '')::int, nullif(p->>'welcome', '')::int, nullif(p->>'ticket', '')::int,
          nullif(p->>'source', ''), left(nullif(trim(p->>'improve'), ''), 2000), left(nullif(trim(p->>'wish'), ''), 500))
  on conflict (project_id, visitor_id) do nothing;
  get diagnostics n = row_count;
  return jsonb_build_object('ok', true, 'already', n = 0);
end $$;
revoke all on function public._audience_projects(text), public.audience_shows(text), public.submit_audience_feedback(uuid, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.audience_shows(text), public.submit_audience_feedback(uuid, text, jsonb, text) to anon, authenticated, service_role;
