-- Eventos Vigor · painel do cliente: aprovação dos conteúdos, cronologia das publicações e horário do dia

-- 1) Aprovação dos conteúdos de promoção pelo cliente
alter table public.signup_media
  add column if not exists approval text not null default 'pendente' check (approval in ('pendente','aprovado','rejeitado')),
  add column if not exists approval_note text,
  add column if not exists approval_by text,
  add column if not exists approval_at timestamptz;

-- 2) Cronologia das publicações (onde e quando cada conteúdo sai)
create table if not exists public.signup_posts (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.signup_events(id) on delete cascade,
  media_id uuid references public.signup_media(id) on delete set null,
  title text not null,
  channel text not null default 'Instagram Latteria Vigor',
  scheduled_at timestamptz not null,
  status text not null default 'agendado' check (status in ('agendado','publicado','cancelado')),
  url text,
  notes text,
  client_visible boolean not null default true,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists signup_posts_event on public.signup_posts(event_id, scheduled_at);
alter table public.signup_posts enable row level security;
drop policy if exists signup_posts_m on public.signup_posts;
create policy signup_posts_m on public.signup_posts for all using (is_member()) with check (is_member());

-- 3) Horário do dia do evento
create table if not exists public.signup_schedule (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.signup_events(id) on delete cascade,
  starts_at time not null,
  ends_at time,
  title text not null,
  who text,
  notes text,
  client_visible boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists signup_schedule_event on public.signup_schedule(event_id, starts_at);
alter table public.signup_schedule enable row level security;
drop policy if exists signup_schedule_m on public.signup_schedule;
create policy signup_schedule_m on public.signup_schedule for all using (is_member()) with check (is_member());

-- 4) O cliente aprova ou rejeita um conteúdo pelo link do resumo; a equipa recebe uma notificação
create or replace function public.signup_media_review(p_share text, p_media uuid, p_status text, p_note text default null, p_name text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e signup_events; m signup_media;
begin
  if p_status not in ('aprovado','rejeitado','pendente') then raise exception 'estado inválido'; end if;
  select * into e from signup_events where share_token = p_share and deleted_at is null;
  if e.id is null then raise exception 'link inválido'; end if;
  select * into m from signup_media where id = p_media and event_id = e.id and client_visible;
  if m.id is null then raise exception 'conteúdo não encontrado'; end if;
  if p_status = 'rejeitado' and coalesce(btrim(p_note), '') = '' then raise exception 'Diz-nos o que querem mudar.'; end if;
  update signup_media set approval = p_status, approval_note = nullif(left(btrim(coalesce(p_note, '')), 1000), ''),
    approval_by = nullif(left(btrim(coalesce(p_name, '')), 120), ''), approval_at = case when p_status = 'pendente' then null else now() end
  where id = m.id;
  if p_status <> 'pendente' then
    insert into notifications(user_id, kind, title, body, url)
    select x.id, 'vigor',
      case when p_status = 'aprovado' then 'Conteúdo aprovado: ' else 'Conteúdo rejeitado: ' end || m.title,
      e.title || coalesce(' · ' || nullif(btrim(p_name), ''), '') || coalesce(': ' || nullif(btrim(p_note), ''), ''),
      '#/inscricoes/' || e.id
    from profiles x where x.status = 'ativo' and x.role = 'admin';
  end if;
  return jsonb_build_object('ok', true, 'approval', p_status);
end $$;
revoke all on function public.signup_media_review(text, uuid, text, text, text) from public;
grant execute on function public.signup_media_review(text, uuid, text, text, text) to anon, authenticated;

-- 5) Resumo para o cliente: + estado de aprovação, cronologia e horário
create or replace function public.signup_client_panel(p_share text) returns jsonb language sql stable security definer set search_path = public as $$
  with e as (select * from signup_events where share_token = p_share and deleted_at is null),
  t as (select x.* from signup_tickets x join e on e.id = x.event_id where x.status <> 'cancelado')
  select jsonb_build_object('title', e.title, 'starts_at', e.starts_at, 'place', e.place, 'capacity', e.capacity,
    'confirmed', (select count(*) from t where status = 'confirmado'), 'waiting', (select count(*) from t where status = 'espera'),
    'checked_in', (select count(*) from t where checked_in_at is not null), 'door', (select count(*) from t where source = 'porta'),
    'marketing', (select count(*) from t where marketing), 'no_film', (select count(*) from t where no_film and status = 'confirmado'),
    'ages', (select jsonb_object_agg(b, n) from (select case when age < 18 then 'Menos de 18' when age < 25 then '18–24' when age < 35 then '25–34' when age < 45 then '35–44' else '45 ou mais' end b, count(*) n from t where status = 'confirmado' group by 1) z),
    'cities', coalesce((select jsonb_agg(jsonb_build_object('city', city, 'n', n) order by n desc) from (select initcap(trim(city)) city, count(*) n from t where status = 'confirmado' group by 1 order by 2 desc limit 8) z), '[]'::jsonb),
    'by_day', coalesce((select jsonb_agg(jsonb_build_object('d', d, 'n', n) order by d) from (select (created_at at time zone 'Europe/Lisbon')::date d, count(*) n from t group by 1) z), '[]'::jsonb),
    'optins', coalesce((select jsonb_agg(jsonb_build_object('name', name, 'email', email, 'phone', phone, 'city', city) order by created_at) from t where marketing), '[]'::jsonb),
    'media', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'kind', m.kind, 'title', m.title, 'format', m.format, 'url', m.url, 'thumb', m.thumb_url, 'file', m.file_name, 'size', m.size_bytes,
        'approval', m.approval, 'note', m.approval_note, 'by', m.approval_by, 'at', m.approval_at) order by m.position, m.created_at) from signup_media m where m.event_id = e.id and m.client_visible), '[]'::jsonb),
    'posts', coalesce((select jsonb_agg(jsonb_build_object('title', p.title, 'channel', p.channel, 'at', p.scheduled_at, 'status', p.status, 'url', p.url, 'notes', p.notes,
        'thumb', m.thumb_url, 'media', m.title) order by p.scheduled_at) from signup_posts p left join signup_media m on m.id = p.media_id where p.event_id = e.id and p.client_visible and p.status <> 'cancelado'), '[]'::jsonb),
    'schedule', coalesce((select jsonb_agg(jsonb_build_object('start', to_char(s.starts_at, 'HH24:MI'), 'end', to_char(s.ends_at, 'HH24:MI'), 'title', s.title, 'who', s.who, 'notes', s.notes) order by s.starts_at) from signup_schedule s where s.event_id = e.id and s.client_visible), '[]'::jsonb))
  from e
$$;
