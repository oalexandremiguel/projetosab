-- Eventos Vigor · inquérito de opinião (NPS) enviado aos inscritos depois do evento, e aviso da oferta no fim do Quiz
-- Segmentos: ausente (não fez check-in), presente (check-in sem chegar ao fim do Quiz), quiz (chegou ao fim do Quiz = tem oferta).
-- O envio é agendado por evento (signup_events.nps_at); o cron signup-nps corre de 5 em 5 minutos e envia uma vez.

alter table public.signup_events add column if not exists nps_at timestamptz;
alter table public.signup_events add column if not exists nps_done_at timestamptz;
alter table public.signup_tickets add column if not exists nps_segment text;
alter table public.signup_tickets add column if not exists nps_sent_at timestamptz;
alter table public.signup_tickets add column if not exists nps_error text;

create table if not exists public.signup_feedback (
  ticket_id uuid primary key references public.signup_tickets(id) on delete cascade,
  event_id uuid not null references public.signup_events(id) on delete cascade,
  segment text not null,
  score int check (score between 0 and 10),
  answers jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists signup_feedback_event on public.signup_feedback(event_id);
alter table public.signup_feedback enable row level security;
drop policy if exists signup_feedback_m on public.signup_feedback;
create policy signup_feedback_m on public.signup_feedback for select using (is_member());

-- Quem chegou ao fim do Quiz (respondeu à última pergunta lançada na ronda atual), igual a signup_quiz_players
create or replace function public.signup_quiz_finishers(p_event uuid) returns setof uuid
language sql stable security definer set search_path = public as $$
  with e as (select * from signup_events where id = p_event),
  a as (select a.* from signup_quiz_answers a join signup_tickets t on t.id = a.ticket_id join e on e.id = t.event_id and a.round = e.quiz_round),
  lq as (select question_id from a group by question_id order by min(answered_at) desc limit 1)
  select distinct ticket_id from a where question_id = (select question_id from lq)
$$;

create or replace function public.signup_nps_segment(p_ticket uuid) returns text
language sql stable security definer set search_path = public as $$
  select case when t.checked_in_at is null then 'ausente'
    when t.id in (select signup_quiz_finishers(t.event_id)) then 'quiz' else 'presente' end
  from signup_tickets t where t.id = p_ticket
$$;

-- Jogador: no fim do Quiz, saber se tem oferta (e se já a levantou)
create or replace function public.signup_quiz_gift(p_token text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('finished', t.id in (select signup_quiz_finishers(t.event_id)), 'gift_at', t.gift_at, 'code', t.code)
  from signup_tickets t where t.token = p_token and t.status = 'confirmado' and t.checked_in_at is not null
$$;

-- Página do inquérito
create or replace function public.signup_nps(p_token text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('name', t.name, 'marketing', t.marketing,
    'segment', coalesce(t.nps_segment, signup_nps_segment(t.id)),
    'event', jsonb_build_object('title', e.title, 'subtitle', e.subtitle, 'starts_at', e.starts_at, 'slug', e.slug),
    'done', f.ticket_id is not null, 'score', f.score, 'answers', f.answers)
  from signup_tickets t join signup_events e on e.id = t.event_id
  left join signup_feedback f on f.ticket_id = t.id
  where t.token = p_token and t.status = 'confirmado'
$$;

create or replace function public.signup_nps_submit(p_token text, p_score int, p_answers jsonb, p_marketing boolean default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t signup_tickets; seg text;
begin
  select * into t from signup_tickets where token = p_token and status = 'confirmado';
  if not found then raise exception 'Link inválido.'; end if;
  if p_score is null or p_score < 0 or p_score > 10 then raise exception 'Escolhe uma nota de 0 a 10.'; end if;
  if length(coalesce(p_answers, '{}'::jsonb)::text) > 6000 then raise exception 'Respostas demasiado longas.'; end if;
  seg := coalesce(t.nps_segment, signup_nps_segment(t.id));
  insert into signup_feedback (ticket_id, event_id, segment, score, answers) values (t.id, t.event_id, seg, p_score, coalesce(p_answers, '{}'::jsonb))
  on conflict (ticket_id) do update set score = excluded.score, answers = excluded.answers, updated_at = now();
  if p_marketing is true and not coalesce(t.marketing, false) then update signup_tickets set marketing = true where id = t.id; end if;
  return jsonb_build_object('ok', true);
end $$;

-- Envio: marca o segmento de cada inscrito e chama a Edge Function event-ticket (kind 'nps')
create or replace function public.signup_nps_send_event(p_event uuid) returns int
language plpgsql security definer set search_path = public as $$
declare t record; n int := 0;
begin
  update signup_tickets set nps_segment = signup_nps_segment(id) where event_id = p_event and status = 'confirmado' and nps_sent_at is null;
  for t in select id from signup_tickets where event_id = p_event and status = 'confirmado' and nps_sent_at is null and email is not null loop
    begin
      perform zm_call('event-ticket', jsonb_build_object('ticket_id', t.id, 'kind', 'nps'));
      n := n + 1;
    exception when others then update signup_tickets set nps_error = left(sqlerrm, 300) where id = t.id; end;
  end loop;
  update signup_events set nps_done_at = now() where id = p_event;
  return n;
end $$;

create or replace function public.signup_nps_tick() returns int
language plpgsql security definer set search_path = public as $$
declare e record; n int := 0;
begin
  for e in select id from signup_events where nps_at is not null and nps_at <= now() and nps_done_at is null and deleted_at is null loop
    n := n + signup_nps_send_event(e.id);
  end loop;
  return n;
end $$;

-- Plataforma: agendar ou mudar a hora do envio (null desliga)
create or replace function public.signup_nps_schedule(p_event uuid, p_at timestamptz) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_member() then raise exception 'sem acesso'; end if;
  update signup_events set nps_at = p_at where id = p_event and nps_done_at is null;
end $$;

-- Resultados para a plataforma (com nomes)
create or replace function public.signup_nps_results(p_event uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare e signup_events;
begin
  if not is_member() then raise exception 'sem acesso'; end if;
  select * into e from signup_events where id = p_event;
  return jsonb_build_object('nps_at', e.nps_at, 'done_at', e.nps_done_at,
    'sent', (select count(*) from signup_tickets where event_id = p_event and nps_sent_at is not null),
    'errors', (select count(*) from signup_tickets where event_id = p_event and nps_error is not null and nps_sent_at is null),
    'recipients', (select count(*) from signup_tickets where event_id = p_event and status = 'confirmado'),
    'segments', (select jsonb_object_agg(s, n) from (select coalesce(nps_segment, signup_nps_segment(id)) s, count(*) n from signup_tickets where event_id = p_event and status = 'confirmado' group by 1) x),
    'summary', signup_nps_summary(p_event),
    'rows', coalesce((select jsonb_agg(jsonb_build_object('name', t.name, 'email', t.email, 'segment', f.segment, 'score', f.score, 'answers', f.answers, 'at', f.updated_at) order by f.updated_at desc)
      from signup_feedback f join signup_tickets t on t.id = f.ticket_id where f.event_id = p_event), '[]'::jsonb));
end $$;

-- Resumo sem nomes (plataforma e cliente): NPS geral e por segmento
create or replace function public.signup_nps_summary(p_event uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  with f as (select * from signup_feedback where event_id = p_event and score is not null),
  calc as (select segment, count(*) n, round(100.0 * (count(*) filter (where score >= 9) - count(*) filter (where score <= 6)) / nullif(count(*), 0)) nps,
      round(avg(score), 1) avg from f group by rollup(segment))
  select jsonb_build_object('answers', (select count(*) from f),
    'nps', (select nps from calc where segment is null), 'avg', (select avg from calc where segment is null),
    'promoters', (select count(*) from f where score >= 9), 'passives', (select count(*) from f where score between 7 and 8), 'detractors', (select count(*) from f where score <= 6),
    'by_segment', coalesce((select jsonb_object_agg(segment, jsonb_build_object('n', n, 'nps', nps, 'avg', avg)) from calc where segment is not null), '{}'::jsonb),
    'comments', coalesce((select jsonb_agg(jsonb_build_object('segment', segment, 'score', score, 'liked', answers->'liked', 'improve', answers->>'improve', 'next', answers->>'next') order by updated_at desc)
      from f where coalesce(answers->>'improve', '') <> '' or coalesce(answers->>'next', '') <> ''), '[]'::jsonb))
$$;

create or replace function public.signup_client_nps(p_share text) returns jsonb
language sql stable security definer set search_path = public as $$
  select signup_nps_summary(id) || jsonb_build_object('nps_at', nps_at, 'done_at', nps_done_at,
    'sent', (select count(*) from signup_tickets t where t.event_id = e.id and t.nps_sent_at is not null))
  from signup_events e where share_token = p_share and deleted_at is null
$$;

revoke all on function public.signup_quiz_finishers(uuid), public.signup_nps_segment(uuid), public.signup_nps_send_event(uuid), public.signup_nps_tick(), public.signup_nps_summary(uuid) from public, anon, authenticated;
revoke all on function public.signup_nps_schedule(uuid, timestamptz), public.signup_nps_results(uuid) from public, anon;
grant execute on function public.signup_nps_schedule(uuid, timestamptz), public.signup_nps_results(uuid) to authenticated;
grant execute on function public.signup_quiz_gift(text), public.signup_nps(text), public.signup_nps_submit(text, int, jsonb, boolean), public.signup_client_nps(text) to anon, authenticated;

select cron.schedule('signup-nps', '*/5 * * * *', $$select public.signup_nps_tick()$$);

-- Vigor Ep.1: envio hoje às 20h30 (Lisboa)
update public.signup_events set nps_at = '2026-12-21 20:30:00 Europe/Lisbon' where id = '6b0958a9-f614-4a4b-9842-f0c3a0a2826d';
