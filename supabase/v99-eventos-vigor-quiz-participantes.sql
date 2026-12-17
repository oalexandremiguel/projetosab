-- Eventos Vigor · quem jogou o Quiz até ao fim (para a oferta) e registo da oferta entregue

alter table public.signup_tickets add column if not exists gift_at timestamptz;

-- Participantes do quiz na ronda atual. "Chegou ao fim" = respondeu à última pergunta lançada nesta ronda.
create or replace function public.signup_quiz_players(p_event uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare e signup_events; asked int; last_q uuid;
begin
  if not is_member() then raise exception 'sem acesso'; end if;
  select * into e from signup_events where id = p_event;
  if e.id is null then return '{}'::jsonb; end if;
  select count(distinct question_id) into asked from signup_quiz_answers a join signup_tickets t on t.id = a.ticket_id
    where t.event_id = e.id and a.round = e.quiz_round;
  select a.question_id into last_q from signup_quiz_answers a join signup_tickets t on t.id = a.ticket_id
    where t.event_id = e.id and a.round = e.quiz_round group by a.question_id order by min(a.answered_at) desc limit 1;
  return jsonb_build_object('round', e.quiz_round, 'phase', e.quiz_phase, 'asked', asked,
    'total', (select count(*) from signup_quiz_questions where event_id = e.id and active),
    'players', coalesce((select jsonb_agg(x order by x.pts desc, x.last) from (
      select t.id, t.name, t.email, t.phone, t.code, t.gift_at, coalesce(sum(a.points), 0) pts, count(*) filter (where a.correct) hits,
        count(*) answered, max(a.answered_at) last, bool_or(a.question_id = last_q) finished
      from signup_tickets t join signup_quiz_answers a on a.ticket_id = t.id and a.round = e.quiz_round
      where t.event_id = e.id group by t.id) x), '[]'::jsonb));
end $$;
revoke all on function public.signup_quiz_players(uuid) from public, anon;
grant execute on function public.signup_quiz_players(uuid) to authenticated;

-- resumo do cliente: + quantos jogaram e quantos chegaram ao fim
create or replace function public.signup_quiz_counts(p_event uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  with e as (select * from signup_events where id = p_event),
  a as (select a.* from signup_quiz_answers a join signup_tickets t on t.id = a.ticket_id join e on e.id = t.event_id and a.round = e.quiz_round),
  lq as (select question_id from a group by question_id order by min(answered_at) desc limit 1)
  select jsonb_build_object('played', (select count(distinct ticket_id) from a),
    'finished', (select count(distinct ticket_id) from a where question_id = (select question_id from lq)))
$$;
revoke all on function public.signup_quiz_counts(uuid) from public, anon, authenticated;
create or replace function public.signup_client_quiz(p_share text) returns jsonb
language sql stable security definer set search_path = public as $$
  select signup_quiz_counts(id) from signup_events where share_token = p_share and deleted_at is null
$$;
grant execute on function public.signup_client_quiz(text) to anon, authenticated;
