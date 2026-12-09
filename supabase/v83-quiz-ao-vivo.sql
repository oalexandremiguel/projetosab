-- v83 · Quiz de Natal ao vivo (Cookie Sessions), pedido do Alexandre, 09/12/2026.
-- O apresentador (Tiago) conduz o Quiz em apresentador.html?t=<host_token>; a TV mostra quiz.html?ecra=<door_token>;
-- cada pessoa joga no telemóvel em quiz.html?t=<token do bilhete> (só depois do check-in).
-- Fases: espera → pergunta (conta o tempo) → resposta (revela a certa) → resultados (quantos acertaram)
--        → classificacao (soma dos pontos) → próxima pergunta … → fim.
-- Pontos: resposta certa = 500 a 1000, conforme a rapidez (1000 no primeiro instante, 500 no último segundo); errada = 0.
-- "Recomeçar" não apaga respostas: abre uma ronda nova (quiz_round) e as contas passam a usar só essa ronda.

alter table public.signup_events add column if not exists quiz_phase text not null default 'espera';
alter table public.signup_events drop constraint if exists signup_events_quiz_phase_chk;
alter table public.signup_events add constraint signup_events_quiz_phase_chk check (quiz_phase in ('espera', 'pergunta', 'resposta', 'resultados', 'classificacao', 'fim'));
alter table public.signup_events add column if not exists quiz_q uuid references public.signup_quiz_questions(id) on delete set null;
alter table public.signup_events add column if not exists quiz_started_at timestamptz;
alter table public.signup_events add column if not exists quiz_seconds int not null default 20 check (quiz_seconds between 5 and 120);
alter table public.signup_events add column if not exists quiz_round int not null default 1;
alter table public.signup_events add column if not exists host_token text unique default replace(gen_random_uuid()::text, '-', '');
update public.signup_events set host_token = replace(gen_random_uuid()::text, '-', '') where host_token is null;

alter table public.signup_quiz_questions add column if not exists notes text;
alter table public.signup_quiz_questions add column if not exists seconds int check (seconds between 5 and 120);

alter table public.signup_quiz_answers add column if not exists round int not null default 1;
alter table public.signup_quiz_answers add column if not exists ms int;
alter table public.signup_quiz_answers add column if not exists points int not null default 0;
update public.signup_quiz_answers set points = case when correct then 1000 else 0 end where points = 0 and correct;
alter table public.signup_quiz_answers drop constraint if exists signup_quiz_answers_pkey;
alter table public.signup_quiz_answers add primary key (ticket_id, question_id, round);

-- Ordem das perguntas ativas
create or replace function public.signup_quiz_list(p_event uuid) returns table (id uuid, idx int, total int) language sql stable security definer set search_path = public as $$
  select q.id, (row_number() over (order by q.position, q.created_at))::int, (count(*) over ())::int
  from signup_quiz_questions q where q.event_id = p_event and q.active
$$;

-- Pontos por pessoa na ronda atual
create or replace function public.signup_quiz_scores(p_event uuid) returns table (ticket_id uuid, name text, pts bigint, hits bigint, answered bigint, last timestamptz) language sql stable security definer set search_path = public as $$
  select t.id, split_part(t.name, ' ', 1) || coalesce(' ' || nullif(left(regexp_replace(t.name, '^\S+\s*(.*\s)?', ''), 1), '') || '.', ''),
    coalesce(sum(a.points), 0), count(*) filter (where a.correct), count(a.question_id), max(a.answered_at)
  from signup_tickets t join signup_events e on e.id = t.event_id
  join signup_quiz_answers a on a.ticket_id = t.id and a.round = e.quiz_round
  where t.event_id = p_event group by t.id, t.name
$$;

create or replace function public.signup_quiz_top(p_event uuid, p_n int default 10) returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('name', name, 'pts', pts, 'hits', hits) order by pts desc, last), '[]'::jsonb)
  from (select * from signup_quiz_scores(p_event) order by pts desc, last limit p_n) x
$$;

-- Estado comum (TV e apresentador)
create or replace function public.signup_quiz_state(e signup_events, p_host boolean) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare q signup_quiz_questions; l record; r jsonb; lim int; dist jsonb; ans int; hits int; players int;
begin
  select count(*) into players from signup_tickets where event_id = e.id and status = 'confirmado' and checked_in_at is not null;
  r := jsonb_build_object('title', e.title, 'phase', e.quiz_phase, 'now', now(), 'started_at', e.quiz_started_at, 'players', players, 'round', e.quiz_round);
  if e.quiz_q is not null then
    select * into q from signup_quiz_questions where id = e.quiz_q;
    select * into l from signup_quiz_list(e.id) where id = e.quiz_q;
    lim := coalesce(q.seconds, e.quiz_seconds);
    select count(*), count(*) filter (where correct) into ans, hits from signup_quiz_answers where question_id = q.id and round = e.quiz_round;
    select coalesce(jsonb_agg(n order by i), '[]'::jsonb) into dist from (
      select i, (select count(*) from signup_quiz_answers a where a.question_id = q.id and a.round = e.quiz_round and a.choice = i - 1) n
      from generate_series(1, array_length(q.options, 1)) i) z;
    r := r || jsonb_build_object('question', jsonb_build_object('id', q.id, 'idx', l.idx, 'total', l.total, 'text', q.question, 'options', q.options, 'seconds', lim),
      'answered', ans,
      'correct', case when p_host or e.quiz_phase in ('resposta', 'resultados', 'classificacao', 'fim') then q.correct end,
      'hits', case when p_host or e.quiz_phase in ('resultados', 'classificacao', 'fim') then hits end,
      'dist', case when p_host or e.quiz_phase in ('resultados', 'classificacao', 'fim') then dist end);
  end if;
  r := r || jsonb_build_object('board', case when p_host or e.quiz_phase in ('classificacao', 'fim') then signup_quiz_top(e.id, 10) end);
  return r;
end $$;

-- TV (link da equipa à porta)
create or replace function public.signup_screen(p_door text) returns jsonb language sql stable security definer set search_path = public as $$
  select signup_quiz_state(e, false) from signup_events e where e.door_token = p_door and e.deleted_at is null
$$;

-- Apresentador: estado completo, perguntas com a resposta certa e o guia
create or replace function public.signup_host(p_host text) returns jsonb language sql stable security definer set search_path = public as $$
  select signup_quiz_state(e, true) || jsonb_build_object('quiz_seconds', e.quiz_seconds, 'screen', e.door_token,
    'questions', coalesce((select jsonb_agg(jsonb_build_object('id', q.id, 'idx', l.idx, 'text', q.question, 'options', q.options, 'correct', q.correct, 'notes', q.notes,
        'seconds', coalesce(q.seconds, e.quiz_seconds), 'done', exists (select 1 from signup_quiz_answers a where a.question_id = q.id and a.round = e.quiz_round)) order by l.idx)
      from signup_quiz_list(e.id) l join signup_quiz_questions q on q.id = l.id), '[]'::jsonb))
  from signup_events e where e.host_token = p_host and e.deleted_at is null
$$;

create or replace function public.signup_host_action(p_host text, p_action text, p_question uuid default null) returns jsonb language plpgsql security definer set search_path = public as $$
declare e signup_events; nxt uuid; cur int;
begin
  select * into e from signup_events where host_token = p_host and deleted_at is null for update;
  if not found then raise exception 'Link do apresentador inválido.'; end if;
  if p_action = 'abrir' then
    if p_question is null then raise exception 'Escolhe a pergunta.'; end if;
    if not exists (select 1 from signup_quiz_questions where id = p_question and event_id = e.id and active) then raise exception 'Pergunta não encontrada.'; end if;
    update signup_events set quiz_q = p_question, quiz_phase = 'pergunta', quiz_started_at = now() where id = e.id;
  elsif p_action = 'proxima' then
    select idx into cur from signup_quiz_list(e.id) where id = e.quiz_q;
    select id into nxt from signup_quiz_list(e.id) where idx = coalesce(cur, 0) + 1;
    if nxt is null then update signup_events set quiz_phase = 'fim' where id = e.id;
    else update signup_events set quiz_q = nxt, quiz_phase = 'pergunta', quiz_started_at = now() where id = e.id; end if;
  elsif p_action in ('resposta', 'resultados', 'classificacao', 'fim') then
    if e.quiz_q is null and p_action <> 'fim' then raise exception 'Ainda não há pergunta aberta.'; end if;
    update signup_events set quiz_phase = p_action where id = e.id;
  elsif p_action = 'espera' then
    update signup_events set quiz_phase = 'espera', quiz_q = null, quiz_started_at = null where id = e.id;
  elsif p_action = 'recomecar' then
    update signup_events set quiz_phase = 'espera', quiz_q = null, quiz_started_at = null, quiz_round = quiz_round + 1 where id = e.id;
  else raise exception 'Ação desconhecida.'; end if;
  return signup_host(p_host);
end $$;

-- Telemóvel do jogador
create or replace function public.signup_quiz(p_token text) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare t signup_tickets; e signup_events; q signup_quiz_questions; l record; a signup_quiz_answers; r jsonb; me record; rk int; n int;
begin
  select * into t from signup_tickets where token = p_token;
  if not found then return null; end if;
  select * into e from signup_events where id = t.event_id;
  r := jsonb_build_object('name', t.name, 'status', t.status, 'unlocked', t.status = 'confirmado' and t.checked_in_at is not null,
    'event', jsonb_build_object('title', e.title, 'starts_at', e.starts_at, 'brand', e.brand), 'phase', e.quiz_phase, 'now', now(), 'started_at', e.quiz_started_at);
  if not (t.status = 'confirmado' and t.checked_in_at is not null) then return r; end if;
  select * into me from signup_quiz_scores(e.id) where ticket_id = t.id;
  select count(*) + 1 into rk from signup_quiz_scores(e.id) s where me.pts is not null and (s.pts > me.pts or (s.pts = me.pts and s.last < me.last));
  select count(*) into n from signup_quiz_scores(e.id);
  if e.quiz_q is not null then
    select * into a from signup_quiz_answers where ticket_id = t.id and question_id = e.quiz_q and round = e.quiz_round;
  end if;
  -- durante a pergunta, os pontos e a posição não contam com a resposta que acabou de dar (para não revelar se acertou)
  r := r || jsonb_build_object('pts', coalesce(me.pts, 0) - case when e.quiz_phase = 'pergunta' then coalesce(a.points, 0) else 0 end,
    'rank', case when me.pts is not null and e.quiz_phase in ('classificacao', 'fim') then rk end, 'ranked', n);
  if e.quiz_q is not null then
    select * into q from signup_quiz_questions where id = e.quiz_q;
    select * into l from signup_quiz_list(e.id) where id = e.quiz_q;
    r := r || jsonb_build_object('question', jsonb_build_object('id', q.id, 'idx', l.idx, 'total', l.total, 'text', q.question, 'options', q.options, 'seconds', coalesce(q.seconds, e.quiz_seconds)),
      'mine', case when a.ticket_id is not null then jsonb_build_object('choice', a.choice,
        'right', case when e.quiz_phase <> 'pergunta' then a.correct end, 'points', case when e.quiz_phase <> 'pergunta' then a.points end) end,
      'correct', case when e.quiz_phase in ('resposta', 'resultados', 'classificacao', 'fim') then q.correct end);
  end if;
  return r;
end $$;

create or replace function public.signup_quiz_answer(p_token text, p_question uuid, p_choice int) returns jsonb language plpgsql security definer set search_path = public as $$
declare t signup_tickets; e signup_events; q signup_quiz_questions; lim int; ms int; pts int;
begin
  select * into t from signup_tickets where token = p_token;
  if not found or t.status <> 'confirmado' or t.checked_in_at is null then raise exception 'O Quiz abre depois do check-in à porta.'; end if;
  select * into e from signup_events where id = t.event_id;
  if e.quiz_phase <> 'pergunta' or e.quiz_q is distinct from p_question then raise exception 'Esta pergunta já fechou.'; end if;
  select * into q from signup_quiz_questions where id = p_question;
  lim := coalesce(q.seconds, e.quiz_seconds);
  ms := greatest(0, (extract(epoch from (clock_timestamp() - e.quiz_started_at)) * 1000)::int);
  if ms > lim * 1000 + 1500 then raise exception 'O tempo acabou.'; end if;
  if p_choice is null or p_choice < 0 or p_choice >= array_length(q.options, 1) then raise exception 'Resposta inválida.'; end if;
  pts := case when p_choice = q.correct then greatest(500, round(1000 - 500.0 * least(ms, lim * 1000) / (lim * 1000)))::int else 0 end;
  insert into signup_quiz_answers (ticket_id, question_id, round, choice, correct, ms, points) values (t.id, q.id, e.quiz_round, p_choice, p_choice = q.correct, ms, pts)
  on conflict (ticket_id, question_id, round) do nothing;
  return jsonb_build_object('ok', true, 'ms', ms);
end $$;

-- Classificação para o resumo do cliente e compatibilidade (agora em pontos)
create or replace function public.signup_quiz_board(p_token text) returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('title', e.title, 'total', (select count(*) from signup_quiz_list(e.id)), 'players', (select count(*) from signup_quiz_scores(e.id)),
    'board', signup_quiz_top(e.id, 20))
  from signup_events e where (e.door_token = p_token or e.share_token = p_token) and e.deleted_at is null
$$;

revoke all on function public.signup_quiz_list(uuid), public.signup_quiz_scores(uuid), public.signup_quiz_top(uuid, int), public.signup_quiz_state(signup_events, boolean) from public, anon, authenticated;
grant execute on function public.signup_screen(text), public.signup_host(text), public.signup_host_action(text, text, uuid),
  public.signup_quiz(text), public.signup_quiz_answer(text, uuid, int), public.signup_quiz_board(text) to anon, authenticated;

-- Aplicada no Supabase em duas partes (v83_quiz_ao_vivo, v83_quiz_ao_vivo_pontos_escondidos) e o link da TV no apresentador (v83_quiz_apresentador_tv).
