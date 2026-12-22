-- Eventos Vigor · lembrete do inquérito (NPS), oferta opcional a quem responde e fecho do inquérito
alter table public.signup_events add column if not exists nps_remind_at timestamptz;
alter table public.signup_events add column if not exists nps_remind_done_at timestamptz;
alter table public.signup_events add column if not exists nps_offer text;
alter table public.signup_events add column if not exists nps_close_at timestamptz;
alter table public.signup_tickets add column if not exists nps_remind_sent_at timestamptz;

create or replace function public.signup_nps(p_token text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('name', t.name, 'marketing', t.marketing,
    'segment', coalesce(t.nps_segment, signup_nps_segment(t.id)),
    'event', jsonb_build_object('title', e.title, 'subtitle', e.subtitle, 'starts_at', e.starts_at, 'slug', e.slug),
    'offer', e.nps_offer, 'close_at', e.nps_close_at, 'closed', e.nps_close_at is not null and e.nps_close_at < now(),
    'done', f.ticket_id is not null, 'score', f.score, 'answers', f.answers)
  from signup_tickets t join signup_events e on e.id = t.event_id
  left join signup_feedback f on f.ticket_id = t.id
  where t.token = p_token and t.status = 'confirmado'
$$;

create or replace function public.signup_nps_submit(p_token text, p_score int, p_answers jsonb, p_marketing boolean default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t signup_tickets; seg text; cl timestamptz;
begin
  select * into t from signup_tickets where token = p_token and status = 'confirmado';
  if not found then raise exception 'Link inválido.'; end if;
  select nps_close_at into cl from signup_events where id = t.event_id;
  if cl is not null and cl < now() then raise exception 'O inquérito já fechou. Obrigado na mesma!'; end if;
  if p_score is null or p_score < 0 or p_score > 10 then raise exception 'Escolhe uma nota de 0 a 10.'; end if;
  if length(coalesce(p_answers, '{}'::jsonb)::text) > 6000 then raise exception 'Respostas demasiado longas.'; end if;
  seg := coalesce(t.nps_segment, signup_nps_segment(t.id));
  insert into signup_feedback (ticket_id, event_id, segment, score, answers) values (t.id, t.event_id, seg, p_score, coalesce(p_answers, '{}'::jsonb))
  on conflict (ticket_id) do update set score = excluded.score, answers = excluded.answers, updated_at = now();
  if p_marketing is true and not coalesce(t.marketing, false) then update signup_tickets set marketing = true where id = t.id; end if;
  return jsonb_build_object('ok', true);
end $$;

-- Lembrete: só a quem recebeu o inquérito e ainda não respondeu
create or replace function public.signup_nps_remind_event(p_event uuid) returns int
language plpgsql security definer set search_path = public as $$
declare t record; n int := 0;
begin
  for t in select s.id from signup_tickets s where s.event_id = p_event and s.status = 'confirmado' and s.nps_sent_at is not null and s.nps_remind_sent_at is null
      and s.email is not null and not exists (select 1 from signup_feedback f where f.ticket_id = s.id) loop
    begin
      perform zm_call('event-ticket', jsonb_build_object('ticket_id', t.id, 'kind', 'nps_lembrete'));
      n := n + 1;
    exception when others then update signup_tickets set nps_error = left(sqlerrm, 300) where id = t.id; end;
  end loop;
  update signup_events set nps_remind_done_at = now() where id = p_event;
  return n;
end $$;

create or replace function public.signup_nps_tick() returns int
language plpgsql security definer set search_path = public as $$
declare e record; n int := 0;
begin
  for e in select id from signup_events where nps_at is not null and nps_at <= now() and nps_done_at is null and deleted_at is null loop
    n := n + signup_nps_send_event(e.id);
  end loop;
  for e in select id from signup_events where nps_remind_at is not null and nps_remind_at <= now() and nps_remind_done_at is null and nps_done_at is not null
      and (nps_close_at is null or nps_close_at > now()) and deleted_at is null loop
    n := n + signup_nps_remind_event(e.id);
  end loop;
  return n;
end $$;

create or replace function public.signup_nps_settings(p_event uuid, p_at timestamptz, p_remind_at timestamptz, p_close_at timestamptz, p_offer text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_member() then raise exception 'sem acesso'; end if;
  update signup_events set
    nps_at = case when nps_done_at is null then p_at else nps_at end,
    nps_remind_at = case when nps_remind_done_at is null then p_remind_at else nps_remind_at end,
    nps_close_at = p_close_at, nps_offer = nullif(trim(coalesce(p_offer, '')), '')
  where id = p_event;
end $$;

create or replace function public.signup_nps_results(p_event uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare e signup_events;
begin
  if not is_member() then raise exception 'sem acesso'; end if;
  select * into e from signup_events where id = p_event;
  return jsonb_build_object('nps_at', e.nps_at, 'done_at', e.nps_done_at, 'remind_at', e.nps_remind_at, 'remind_done_at', e.nps_remind_done_at,
    'close_at', e.nps_close_at, 'offer', e.nps_offer,
    'sent', (select count(*) from signup_tickets where event_id = p_event and nps_sent_at is not null),
    'reminded', (select count(*) from signup_tickets where event_id = p_event and nps_remind_sent_at is not null),
    'errors', (select count(*) from signup_tickets where event_id = p_event and nps_error is not null and nps_sent_at is null),
    'recipients', (select count(*) from signup_tickets where event_id = p_event and status = 'confirmado'),
    'segments', (select jsonb_object_agg(s, n) from (select coalesce(nps_segment, signup_nps_segment(id)) s, count(*) n from signup_tickets where event_id = p_event and status = 'confirmado' group by 1) x),
    'summary', signup_nps_summary(p_event),
    'rows', coalesce((select jsonb_agg(jsonb_build_object('name', t.name, 'email', t.email, 'segment', f.segment, 'score', f.score, 'answers', f.answers, 'at', f.updated_at) order by f.updated_at desc)
      from signup_feedback f join signup_tickets t on t.id = f.ticket_id where f.event_id = p_event), '[]'::jsonb),
    'pending', coalesce((select jsonb_agg(jsonb_build_object('name', t.name, 'phone', t.phone, 'token', t.token, 'segment', t.nps_segment) order by t.name)
      from signup_tickets t where t.event_id = p_event and t.status = 'confirmado' and t.nps_sent_at is not null and t.nps_segment in ('presente', 'quiz')
      and not exists (select 1 from signup_feedback f where f.ticket_id = t.id)), '[]'::jsonb));
end $$;

create or replace function public.signup_client_nps(p_share text) returns jsonb
language sql stable security definer set search_path = public as $$
  select signup_nps_summary(id) || jsonb_build_object('nps_at', nps_at, 'done_at', nps_done_at, 'remind_done_at', nps_remind_done_at, 'close_at', nps_close_at,
    'sent', (select count(*) from signup_tickets t where t.event_id = e.id and t.nps_sent_at is not null))
  from signup_events e where share_token = p_share and deleted_at is null
$$;

revoke all on function public.signup_nps_remind_event(uuid) from public, anon, authenticated;
revoke all on function public.signup_nps_settings(uuid, timestamptz, timestamptz, timestamptz, text) from public, anon;
grant execute on function public.signup_nps_settings(uuid, timestamptz, timestamptz, timestamptz, text) to authenticated;

-- Vigor Ep.1: lembrete quarta, 23 de dezembro, às 11h00; fecho a 27 de dezembro às 23h59 (Lisboa)
update public.signup_events set nps_remind_at = '2026-12-23 11:00:00 Europe/Lisbon', nps_close_at = '2026-12-27 23:59:00 Europe/Lisbon'
  where id = '6b0958a9-f614-4a4b-9842-f0c3a0a2826d';
