-- v82 · Inscrições em eventos gratuitos com bilhete QR (pedido do Alexandre, 09/12/2026).
-- Primeiro caso: Cookie Sessions · Cookies & Milk Xmas Party (Latteria Vigor × Funky Chunky, host Tiago David).
--   signup_events          um evento com inscrição (lotação, lista de espera, tokens dos links)
--   signup_tickets         uma pessoa inscrita = um bilhete (código CS-XXXXXX no QR, token do link pessoal)
--   signup_quiz_questions  perguntas do Quiz do evento
--   signup_quiz_answers    respostas de cada bilhete (uma tentativa por pergunta)
-- Páginas públicas: inscricao.html?e=<slug> (com &porta=<door_token> no iPad à porta), bilhete.html?t=<token>,
-- quiz.html?t=<token> (só abre depois do check-in), checkin.html?t=<door_token> (equipa à porta, também
-- o ecrã da classificação do Quiz) e inscricoes-painel.html?t=<share_token> (resumo para o cliente).
-- O email do bilhete sai pela Edge Function event-ticket (Brevo), chamada por zm_call.
-- Aplicada no Supabase em quatro partes (tabelas, funções, evento Cookie Sessions, reenviar).

create table if not exists public.signup_events (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  title text not null,
  subtitle text,
  starts_at timestamptz not null,
  ends_at timestamptz,
  place text,
  address text,
  program text[] not null default '{}',
  capacity int not null default 50 check (capacity > 0),
  waitlist boolean not null default true,
  open boolean not null default true,
  brand text not null default 'vigor',
  client_id uuid references public.clients(id) on delete set null,
  deal_id uuid references public.deals(id) on delete set null,
  project_id uuid references public.projects(id) on delete set null,
  share_token text not null unique default replace(gen_random_uuid()::text, '-', ''),
  door_token text not null unique default replace(gen_random_uuid()::text, '-', ''),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);

create table if not exists public.signup_tickets (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.signup_events(id) on delete cascade,
  code text not null unique,
  token text not null unique default replace(gen_random_uuid()::text, '-', ''),
  name text not null,
  age int check (age between 1 and 110),
  city text,
  email text not null,
  phone text,
  marketing boolean not null default false,
  no_film boolean not null default false,
  privacy_at timestamptz not null default now(),
  status text not null default 'confirmado' check (status in ('confirmado', 'espera', 'cancelado')),
  source text not null default 'link' check (source in ('link', 'porta', 'equipa')),
  checked_in_at timestamptz,
  promoted_at timestamptz,
  cancelled_at timestamptz,
  email_sent_at timestamptz,
  email_error text,
  created_at timestamptz not null default now()
);
create unique index if not exists signup_tickets_email_uq on public.signup_tickets (event_id, lower(email)) where status <> 'cancelado';
create index if not exists signup_tickets_event_idx on public.signup_tickets (event_id, status, created_at);

create table if not exists public.signup_quiz_questions (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.signup_events(id) on delete cascade,
  position int not null default 0,
  question text not null,
  options text[] not null check (array_length(options, 1) between 2 and 6),
  correct int not null check (correct >= 0),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.signup_quiz_answers (
  ticket_id uuid not null references public.signup_tickets(id) on delete cascade,
  question_id uuid not null references public.signup_quiz_questions(id) on delete cascade,
  choice int not null,
  correct boolean not null,
  answered_at timestamptz not null default now(),
  primary key (ticket_id, question_id)
);

alter table public.signup_events enable row level security;
alter table public.signup_tickets enable row level security;
alter table public.signup_quiz_questions enable row level security;
alter table public.signup_quiz_answers enable row level security;
drop policy if exists signup_events_m on public.signup_events;
create policy signup_events_m on public.signup_events for all using (is_member()) with check (is_member());
drop policy if exists signup_tickets_m on public.signup_tickets;
create policy signup_tickets_m on public.signup_tickets for all using (is_member()) with check (is_member());
drop policy if exists signup_quiz_questions_m on public.signup_quiz_questions;
create policy signup_quiz_questions_m on public.signup_quiz_questions for all using (is_member()) with check (is_member());
drop policy if exists signup_quiz_answers_m on public.signup_quiz_answers;
create policy signup_quiz_answers_m on public.signup_quiz_answers for select using (is_member());

-- zm_call passa a aceitar a função do email do bilhete
create or replace function public.zm_call(fn text, body jsonb)
 returns bigint language plpgsql security definer set search_path to 'public', 'net' as $function$
declare k text;
begin
  if fn = 'zoho-mail-reader' then select substring(command from '"key"\s*:\s*"([^"]+)"') into k from cron.job where jobname = 'mail-sync-hourly';
  elsif fn in ('mail-draft', 'mail-organize', 'lead-confirm', 'event-ticket') then select value into k from app_secrets where name = 'mail_draft_key';
  else raise exception 'fn'; end if;
  return net.http_post(url := 'https://frnpnrfmcifsicvggkoz.supabase.co/functions/v1/' || fn, body := body || jsonb_build_object('key', k), headers := '{"Content-Type":"application/json"}'::jsonb, timeout_milliseconds := 60000);
end $function$;

create or replace function public.signup_new_code() returns text language plpgsql as $$
declare al text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; c text;
begin
  loop
    c := 'CS-';
    for i in 1..6 loop c := c || substr(al, 1 + floor(random() * length(al))::int, 1); end loop;
    exit when not exists (select 1 from signup_tickets where code = c);
  end loop;
  return c;
end $$;

create or replace function public.signup_send(p_ticket uuid, p_kind text default 'bilhete') returns void
 language plpgsql security definer set search_path = public as $$
begin
  perform zm_call('event-ticket', jsonb_build_object('ticket_id', p_ticket, 'kind', p_kind));
exception when others then
  update signup_tickets set email_error = left(sqlerrm, 300) where id = p_ticket;
end $$;

-- Lugares ocupados = bilhetes confirmados
create or replace function public.signup_taken(p_event uuid) returns int language sql stable security definer set search_path = public as $$
  select count(*)::int from signup_tickets where event_id = p_event and status = 'confirmado'
$$;

-- Passa pessoas da lista de espera para confirmadas enquanto houver lugar (e envia-lhes o bilhete)
create or replace function public.signup_promote(p_event uuid) returns int language plpgsql security definer set search_path = public as $$
declare e signup_events; t record; n int := 0;
begin
  select * into e from signup_events where id = p_event;
  if not found then return 0; end if;
  for t in select id from signup_tickets where event_id = p_event and status = 'espera' order by created_at loop
    exit when signup_taken(p_event) >= e.capacity;
    update signup_tickets set status = 'confirmado', promoted_at = now() where id = t.id;
    perform signup_send(t.id, 'promovido');
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function public.signup_events_promote_trg() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.capacity > old.capacity then perform signup_promote(new.id); end if;
  return new;
end $$;
drop trigger if exists signup_events_promote on public.signup_events;
create trigger signup_events_promote after update of capacity on public.signup_events for each row execute function signup_events_promote_trg();

-- Página pública do evento (sem números da lotação)
create or replace function public.signup_event_public(p_slug text) returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('title', e.title, 'subtitle', e.subtitle, 'starts_at', e.starts_at, 'ends_at', e.ends_at, 'place', e.place, 'address', e.address,
    'program', e.program, 'open', e.open and e.starts_at > now() - interval '3 hours', 'full', signup_taken(e.id) >= e.capacity, 'waitlist', e.waitlist, 'brand', e.brand)
  from signup_events e where e.slug = p_slug and e.deleted_at is null
$$;

-- Inscrição (link partilhado ou iPad à porta, com p_door = door_token)
create or replace function public.signup_register(p_slug text, p_name text, p_age int, p_city text, p_email text, p_phone text,
  p_marketing boolean default false, p_no_film boolean default false, p_privacy boolean default false, p_door text default null)
 returns jsonb language plpgsql security definer set search_path = public as $$
declare e signup_events; em text := lower(trim(coalesce(p_email, ''))); ph text := regexp_replace(coalesce(p_phone, ''), '[\s\-]', '', 'g');
  st text; door boolean; t signup_tickets; recent int;
begin
  select * into e from signup_events where slug = p_slug and deleted_at is null;
  if not found then raise exception 'Evento não encontrado.'; end if;
  door := p_door is not null and p_door = e.door_token;
  if not e.open and not door then raise exception 'As inscrições estão fechadas.'; end if;
  if not coalesce(p_privacy, false) then raise exception 'É preciso aceitar a Política de Privacidade.'; end if;
  if length(trim(coalesce(p_name, ''))) < 3 or array_length(regexp_split_to_array(trim(p_name), '\s+'), 1) < 2 then raise exception 'Indica o nome e o apelido.'; end if;
  if p_age is null or p_age < 1 or p_age > 110 then raise exception 'Idade inválida.'; end if;
  if length(trim(coalesce(p_city, ''))) < 2 then raise exception 'Indica a localidade.'; end if;
  if em !~ '^[^@\s]+@[^@\s]+\.[^@\s]{2,}$' then raise exception 'Email inválido.'; end if;
  if ph !~ '^(\+351)?9\d{8}$' then raise exception 'Telemóvel inválido (9 dígitos).'; end if;
  select count(*) into recent from signup_tickets where event_id = e.id and created_at > now() - interval '10 minutes';
  if recent > 120 then raise exception 'Muitos pedidos em pouco tempo. Tenta daqui a uns minutos.'; end if;
  if exists (select 1 from signup_tickets where event_id = e.id and lower(email) = em and status <> 'cancelado') then
    raise exception 'Este email já tem inscrição. Procura o bilhete no teu email.';
  end if;
  if signup_taken(e.id) < e.capacity then st := 'confirmado';
  elsif e.waitlist then st := 'espera';
  else raise exception 'A lotação está esgotada.'; end if;
  insert into signup_tickets (event_id, code, name, age, city, email, phone, marketing, no_film, status, source, checked_in_at)
  values (e.id, signup_new_code(), left(trim(p_name), 120), p_age, left(trim(p_city), 80), em, ph,
          coalesce(p_marketing, false) and p_age >= 18, coalesce(p_no_film, false), st, case when door then 'porta' else 'link' end,
          case when door and st = 'confirmado' then now() end)
  returning * into t;
  perform signup_send(t.id, case when st = 'espera' then 'espera' else 'bilhete' end);
  return jsonb_build_object('token', t.token, 'code', t.code, 'status', t.status, 'checked_in', t.checked_in_at is not null, 'name', t.name);
end $$;

-- Bilhete pessoal (página do link do email)
create or replace function public.signup_ticket(p_token text) returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('name', t.name, 'code', case when t.status = 'confirmado' then t.code end, 'status', t.status, 'checked_in_at', t.checked_in_at,
    'no_film', t.no_film, 'position', case when t.status = 'espera' then (select count(*) from signup_tickets x where x.event_id = t.event_id and x.status = 'espera' and x.created_at <= t.created_at) end,
    'event', jsonb_build_object('slug', e.slug, 'title', e.title, 'subtitle', e.subtitle, 'starts_at', e.starts_at, 'ends_at', e.ends_at, 'place', e.place, 'address', e.address, 'brand', e.brand))
  from signup_tickets t join signup_events e on e.id = t.event_id where t.token = p_token
$$;

create or replace function public.signup_cancel(p_token text) returns jsonb language plpgsql security definer set search_path = public as $$
declare t signup_tickets;
begin
  select * into t from signup_tickets where token = p_token;
  if not found then raise exception 'Bilhete não encontrado.'; end if;
  if t.checked_in_at is not null then raise exception 'Este bilhete já entrou no evento.'; end if;
  if t.status <> 'cancelado' then
    update signup_tickets set status = 'cancelado', cancelled_at = now() where id = t.id;
    perform signup_promote(t.event_id);
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- Equipa à porta: contagem e leitura do QR
create or replace function public.signup_door(p_door text) returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('title', e.title, 'starts_at', e.starts_at, 'slug', e.slug, 'capacity', e.capacity,
    'confirmed', (select count(*) from signup_tickets t where t.event_id = e.id and t.status = 'confirmado'),
    'waiting', (select count(*) from signup_tickets t where t.event_id = e.id and t.status = 'espera'),
    'checked_in', (select count(*) from signup_tickets t where t.event_id = e.id and t.status = 'confirmado' and t.checked_in_at is not null),
    'recent', coalesce((select jsonb_agg(r) from (select t.name, t.checked_in_at as at, t.no_film from signup_tickets t
       where t.event_id = e.id and t.checked_in_at is not null order by t.checked_in_at desc limit 12) r), '[]'::jsonb))
  from signup_events e where e.door_token = p_door and e.deleted_at is null
$$;

create or replace function public.signup_checkin(p_door text, p_code text, p_undo boolean default false) returns jsonb language plpgsql security definer set search_path = public as $$
declare e signup_events; t signup_tickets; c text := upper(trim(coalesce(p_code, '')));
begin
  select * into e from signup_events where door_token = p_door and deleted_at is null;
  if not found then raise exception 'Link de check-in inválido.'; end if;
  if c ~ 'T=' then c := upper(substring(c from 'T=([A-F0-9]+)')); end if;
  select * into t from signup_tickets where event_id = e.id and (code = c or upper(token) = c);
  if not found then return jsonb_build_object('result', 'invalido', 'code', c); end if;
  if p_undo then
    update signup_tickets set checked_in_at = null where id = t.id;
    return jsonb_build_object('result', 'anulado', 'name', t.name);
  end if;
  if t.status = 'cancelado' then return jsonb_build_object('result', 'cancelado', 'name', t.name); end if;
  if t.status = 'espera' then return jsonb_build_object('result', 'espera', 'name', t.name); end if;
  if t.checked_in_at is not null then return jsonb_build_object('result', 'repetido', 'name', t.name, 'at', t.checked_in_at); end if;
  update signup_tickets set checked_in_at = now() where id = t.id;
  return jsonb_build_object('result', 'ok', 'name', t.name, 'age', t.age, 'no_film', t.no_film, 'code', t.code);
end $$;

-- Quiz: só abre depois do check-in
create or replace function public.signup_quiz(p_token text) returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('name', t.name, 'status', t.status, 'unlocked', t.status = 'confirmado' and t.checked_in_at is not null,
    'event', jsonb_build_object('title', e.title, 'starts_at', e.starts_at, 'brand', e.brand),
    'questions', case when t.status = 'confirmado' and t.checked_in_at is not null then coalesce((select jsonb_agg(jsonb_build_object('id', q.id, 'question', q.question, 'options', q.options,
        'answered', a.choice, 'correct', case when a.choice is not null then q.correct end) order by q.position, q.created_at)
      from signup_quiz_questions q left join signup_quiz_answers a on a.question_id = q.id and a.ticket_id = t.id where q.event_id = e.id and q.active), '[]'::jsonb) end)
  from signup_tickets t join signup_events e on e.id = t.event_id where t.token = p_token
$$;

create or replace function public.signup_quiz_answer(p_token text, p_question uuid, p_choice int) returns jsonb language plpgsql security definer set search_path = public as $$
declare t signup_tickets; q signup_quiz_questions; a signup_quiz_answers;
begin
  select * into t from signup_tickets where token = p_token;
  if not found or t.status <> 'confirmado' or t.checked_in_at is null then raise exception 'O Quiz abre depois do check-in à porta.'; end if;
  select * into q from signup_quiz_questions where id = p_question and event_id = t.event_id and active;
  if not found then raise exception 'Pergunta não encontrada.'; end if;
  insert into signup_quiz_answers (ticket_id, question_id, choice, correct) values (t.id, q.id, p_choice, p_choice = q.correct)
  on conflict (ticket_id, question_id) do nothing;
  select * into a from signup_quiz_answers where ticket_id = t.id and question_id = q.id;
  return jsonb_build_object('choice', a.choice, 'correct', q.correct, 'right', a.correct);
end $$;

-- Classificação (ecrã do Quiz, com o door_token, e painel do cliente, com o share_token)
create or replace function public.signup_quiz_board(p_token text) returns jsonb language sql stable security definer set search_path = public as $$
  with e as (select * from signup_events where (door_token = p_token or share_token = p_token) and deleted_at is null),
  s as (select t.id, split_part(t.name, ' ', 1) || ' ' || left(regexp_replace(t.name, '^.*\s', ''), 1) || '.' as name,
          count(*) filter (where a.correct) as pts, count(a.*) as answered, max(a.answered_at) as last
        from e join signup_tickets t on t.event_id = e.id join signup_quiz_answers a on a.ticket_id = t.id group by t.id, t.name)
  select jsonb_build_object('title', (select title from e), 'total', (select count(*) from signup_quiz_questions q, e where q.event_id = e.id and q.active),
    'players', (select count(*) from s), 'board', coalesce((select jsonb_agg(jsonb_build_object('name', name, 'pts', pts, 'answered', answered) order by pts desc, answered desc, last) from (select * from s order by pts desc, answered desc, last limit 20) x), '[]'::jsonb))
  where exists (select 1 from e)
$$;

-- Resumo para o cliente (sem contactos de quem não aceitou marketing)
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
    'optins', coalesce((select jsonb_agg(jsonb_build_object('name', name, 'email', email, 'phone', phone, 'city', city) order by created_at) from t where marketing), '[]'::jsonb))
  from e
$$;

revoke all on function public.signup_new_code(), public.signup_send(uuid, text), public.signup_taken(uuid), public.signup_promote(uuid), public.signup_events_promote_trg() from public, anon, authenticated;
grant execute on function public.signup_promote(uuid) to authenticated;
grant execute on function public.signup_event_public(text), public.signup_register(text, text, int, text, text, text, boolean, boolean, boolean, text),
  public.signup_ticket(text), public.signup_cancel(text), public.signup_door(text), public.signup_checkin(text, text, boolean),
  public.signup_quiz(text), public.signup_quiz_answer(text, uuid, int), public.signup_quiz_board(text), public.signup_client_panel(text) to anon, authenticated;

-- Perguntas do Quiz: exemplo para substituir pelas finais (editáveis na plataforma, separador Inscrições).
-- Primeiro evento: Cookies & Milk Xmas Party (ligado à oportunidade "Cookie Sessions by Vigor x Tiago David")
insert into public.signup_events (slug, title, subtitle, starts_at, ends_at, place, address, program, capacity, client_id, deal_id)
select 'cookies-milk-xmas', 'Cookies & Milk Xmas Party', 'Cookie Sessions', '2026-12-21 17:30:00 Europe/Lisbon', '2026-12-21 20:00:00 Europe/Lisbon',
  'Latteria Vigor × Funky Chunky', 'R. de Santa Catarina Nº521, 4000-124 Porto',
  array['Quiz de Natal', 'Talk: o Natal dos convidados', 'Momento musical com Diogo Videira'], 50,
  (select id from clients where name = 'Vigor' limit 1), (select id from deals where name = 'Cookie Sessions by Vigor x Tiago David' limit 1)
where not exists (select 1 from public.signup_events where slug = 'cookies-milk-xmas');

insert into public.signup_quiz_questions (event_id, position, question, options, correct)
select e.id, q.pos, q.question, q.options, q.correct from public.signup_events e,
(values
  (1, 'Como se chama a rena do nariz vermelho?', array['Rudolfo','Cometa','Relâmpago','Dançarino'], 0),
  (2, 'Qual é o doce de Natal português com uma fava escondida lá dentro?', array['Rabanadas','Bolo-rei','Filhós','Sonhos'], 1),
  (3, 'Quantas renas puxam o trenó do Pai Natal, contando com o Rudolfo?', array['6','8','9','12'], 2),
  (4, 'Em que dia se come tradicionalmente o bacalhau com couves em Portugal?', array['24 de dezembro','25 de dezembro','31 de dezembro','6 de janeiro'], 0),
  (5, 'O que dá as pepitas a uma cookie clássica?', array['Chocolate','Passas','Amendoim','Coco'], 0),
  (6, 'O leite que se deixa ao Pai Natal na noite de 24 vem acompanhado de…', array['Bolachas','Torradas','Cenouras','Chá'], 0),
  (7, 'Que cidade portuguesa é conhecida pela "Árvore de Natal" gigante na Avenida dos Aliados?', array['Lisboa','Porto','Braga','Coimbra'], 1),
  (8, 'Como se chama o Dia de Reis em que se tiram as decorações em muitas casas?', array['Epifania','Pentecostes','Ascensão','Quaresma'], 0),
  (9, 'Qual é a canção de Natal mais tocada de sempre nas rádios, cantada por Mariah Carey?', array['Last Christmas','All I Want for Christmas Is You','Jingle Bell Rock','Feliz Navidad'], 1),
  (10, 'Na Latteria Vigor, o ingrediente principal de um latte é…', array['Leite','Natas','Iogurte','Água'], 0)
) as q(pos, question, options, correct)
where e.slug = 'cookies-milk-xmas' and not exists (select 1 from public.signup_quiz_questions x where x.event_id = e.id);

-- Reenviar o email do bilhete (botão na plataforma, só membros)
create or replace function public.signup_resend(p_ticket uuid) returns jsonb language plpgsql security definer set search_path = public as $$
declare t signup_tickets;
begin
  if not is_member() then raise exception 'Sem permissão.'; end if;
  select * into t from signup_tickets where id = p_ticket;
  if not found or t.status = 'cancelado' then raise exception 'Bilhete não encontrado ou cancelado.'; end if;
  update signup_tickets set email_error = null where id = t.id;
  perform signup_send(t.id, case when t.status = 'espera' then 'espera' else 'bilhete' end);
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.signup_resend(uuid) from public, anon;
grant execute on function public.signup_resend(uuid) to authenticated;
