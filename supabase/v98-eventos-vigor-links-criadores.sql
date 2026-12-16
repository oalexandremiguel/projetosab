-- Eventos Vigor · um link de inscrição por criador (Tiago David, Diogo Videira, …) e contagem de aberturas e inscrições por link

create table if not exists public.signup_refs (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.signup_events(id) on delete cascade,
  code text not null check (code ~ '^[a-z0-9-]{2,30}$'),
  name text not null,
  clicks int not null default 0,
  client_visible boolean not null default true,
  created_at timestamptz not null default now(),
  unique (event_id, code)
);
alter table public.signup_refs enable row level security;
drop policy if exists signup_refs_m on public.signup_refs;
create policy signup_refs_m on public.signup_refs for all using (is_member()) with check (is_member());

alter table public.signup_tickets add column if not exists ref_id uuid references public.signup_refs(id) on delete set null;
create index if not exists signup_tickets_ref on public.signup_tickets(ref_id);

-- conta uma abertura do link (a página só chama uma vez por navegador)
create or replace function public.signup_ref_hit(p_slug text, p_ref text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r signup_refs;
begin
  update signup_refs x set clicks = clicks + 1
  from signup_events e where e.id = x.event_id and e.slug = p_slug and e.deleted_at is null and x.code = lower(btrim(coalesce(p_ref, '')))
  returning x.* into r;
  return jsonb_build_object('ok', r.id is not null);
end $$;
revoke all on function public.signup_ref_hit(text, text) from public;
grant execute on function public.signup_ref_hit(text, text) to anon, authenticated;

-- inscrição: aceita o código do criador (p_ref); sem código conta como direto, como até aqui
drop function if exists public.signup_register(text, text, integer, text, text, text, boolean, boolean, boolean, text);
create or replace function public.signup_register(p_slug text, p_name text, p_age integer, p_city text, p_email text, p_phone text, p_marketing boolean default false, p_no_film boolean default false, p_privacy boolean default false, p_door text default null, p_ref text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $function$
declare e signup_events; em text := lower(trim(coalesce(p_email, ''))); ph text := regexp_replace(coalesce(p_phone, ''), '[\s\-]', '', 'g');
  st text; door boolean; t signup_tickets; recent int; rid uuid;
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
  if not door and p_ref is not null then select id into rid from signup_refs where event_id = e.id and code = lower(btrim(p_ref)); end if;
  if signup_taken(e.id) < e.capacity then st := 'confirmado';
  elsif e.waitlist then st := 'espera';
  else raise exception 'A lotação está esgotada.'; end if;
  insert into signup_tickets (event_id, code, name, age, city, email, phone, marketing, no_film, status, source, checked_in_at, ref_id)
  values (e.id, signup_new_code(), left(trim(p_name), 120), p_age, left(trim(p_city), 80), em, ph,
          coalesce(p_marketing, false) and p_age >= 18, coalesce(p_no_film, false), st, case when door then 'porta' else 'link' end,
          case when door and st = 'confirmado' then now() end, rid)
  returning * into t;
  perform signup_send(t.id, case when st = 'espera' then 'espera' else 'bilhete' end);
  return jsonb_build_object('token', t.token, 'code', t.code, 'status', t.status, 'checked_in', t.checked_in_at is not null, 'name', t.name);
end $function$;
revoke all on function public.signup_register(text, text, integer, text, text, text, boolean, boolean, boolean, text, text) from public;
grant execute on function public.signup_register(text, text, integer, text, text, text, boolean, boolean, boolean, text, text) to anon, authenticated;

-- resumo do cliente: + inscrições por criador (só os links visíveis para o cliente; o resto entra em "Outros")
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
    'schedule', coalesce((select jsonb_agg(jsonb_build_object('start', to_char(s.starts_at, 'HH24:MI'), 'end', to_char(s.ends_at, 'HH24:MI'), 'title', s.title, 'who', s.who, 'notes', s.notes) order by s.starts_at) from signup_schedule s where s.event_id = e.id and s.client_visible), '[]'::jsonb),
    'refs', coalesce((select jsonb_agg(jsonb_build_object('name', r.name, 'clicks', r.clicks, 'n', (select count(*) from t where t.ref_id = r.id and t.source = 'link')) order by r.created_at) from signup_refs r where r.event_id = e.id and r.client_visible), '[]'::jsonb),
    'ref_direct', (select count(*) from t left join signup_refs r on r.id = t.ref_id where t.source = 'link' and (r.id is null or not r.client_visible)))
  from e
$$;
