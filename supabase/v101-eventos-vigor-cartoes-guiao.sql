-- Eventos Vigor · cartões A5 do apresentador: guião (perguntas e desafios) + perguntas do Quiz, frente e verso

create table if not exists public.signup_script (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.signup_events(id) on delete cascade,
  position int not null default 0,
  kind text not null default 'guiao' check (kind in ('guiao','pergunta','desafio')),
  title text not null,
  body text,
  created_at timestamptz not null default now()
);
create index if not exists signup_script_event on public.signup_script(event_id, position);
alter table public.signup_script enable row level security;
drop policy if exists signup_script_m on public.signup_script;
create policy signup_script_m on public.signup_script for all using (is_member()) with check (is_member());

-- página de impressão (cartoes.html?t=<host_token>): o mesmo link do apresentador
create or replace function public.signup_cards(p_host text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('title', e.title, 'subtitle', e.subtitle, 'starts_at', e.starts_at, 'place', e.place,
    'script', coalesce((select jsonb_agg(jsonb_build_object('kind', s.kind, 'title', s.title, 'body', s.body) order by s.position, s.created_at) from signup_script s where s.event_id = e.id), '[]'::jsonb),
    'quiz', coalesce((select jsonb_agg(jsonb_build_object('question', q.question, 'options', q.options, 'correct', q.correct, 'notes', q.notes) order by q.position, q.created_at) from signup_quiz_questions q where q.event_id = e.id and q.active), '[]'::jsonb))
  from signup_events e where e.host_token = p_host and e.deleted_at is null
$$;
grant execute on function public.signup_cards(text) to anon, authenticated;
