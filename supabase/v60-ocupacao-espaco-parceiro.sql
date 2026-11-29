-- v60 · Link do espaço parceiro (parceiro.html) passa a ser o painel do cliente:
--   calendário com tudo o que acontece na sala, pedidos para aprovar ali mesmo
--   e os eventos do próprio espaço (únicos ou regulares, ex.: karaté todas as semanas).

-- 1) Eventos do próprio espaço
create table if not exists public.venue_bookings (
  id uuid primary key default gen_random_uuid(),
  venue_series_id uuid not null references public.venue_series(id),
  title text not null,
  room text,                         -- chave da sala (venue_series.rooms[].key); null = todo o espaço
  kind text not null default 'unica' check (kind in ('unica', 'semanal')),
  start_date date not null,
  end_date date,                     -- única: último dia (vários dias seguidos); semanal: até quando (null = sem fim)
  weekdays int[],                    -- semanal: dias ISO 1=segunda … 7=domingo
  start_time time,
  end_time time,
  skip_dates date[] not null default '{}',  -- dias em que um evento regular não acontece
  contact text,
  notes text,
  created_by_client boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists venue_bookings_series_idx on public.venue_bookings(venue_series_id) where deleted_at is null;
alter table public.venue_bookings enable row level security;
drop policy if exists venue_bookings_read on public.venue_bookings;
create policy venue_bookings_read on public.venue_bookings for select using (is_member());
drop policy if exists venue_bookings_admin on public.venue_bookings;
create policy venue_bookings_admin on public.venue_bookings for all using (is_admin()) with check (is_admin());

-- 2) Dias em que cada evento acontece, num intervalo
create or replace function public.venue_booking_days(p_series uuid, p_from date, p_to date)
returns table (booking_id uuid, day date, title text, room text, kind text, start_time time, end_time time)
language sql stable security definer set search_path = public as $$
  select b.id, d::date, b.title, b.room, b.kind, b.start_time, b.end_time
  from venue_bookings b
  cross join lateral generate_series(greatest(b.start_date, p_from), least(coalesce(b.end_date, case when b.kind = 'unica' then b.start_date else p_to end), p_to), interval '1 day') d
  where b.venue_series_id = p_series and b.deleted_at is null
    and (b.kind = 'unica' or extract(isodow from d)::int = any(coalesce(b.weekdays, '{}')))
    and not (d::date = any(b.skip_dates));
$$;
revoke all on function public.venue_booking_days(uuid, date, date) from public, anon;
grant execute on function public.venue_booking_days(uuid, date, date) to authenticated;

-- 3) Criar / alterar / apagar a partir do link do cliente
create or replace function public.venue_booking_save(p_token uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v venue_series; b venue_bookings; v_id uuid := nullif(p->>'id', '')::uuid; k text := coalesce(p->>'kind', 'unica');
  wd int[]; sd date := nullif(p->>'start_date', '')::date; ed date := nullif(p->>'end_date', '')::date; t text := left(trim(coalesce(p->>'title', '')), 120); act text;
begin
  select * into v from venue_series where share_token = p_token and share_enabled and deleted_at is null;
  if not found then raise exception 'Link inválido.'; end if;
  if v_id is not null then
    select * into b from venue_bookings where id = v_id and venue_series_id = v.id and deleted_at is null;
    if not found then raise exception 'Este evento já não existe.'; end if;
  end if;

  if coalesce((p->>'remove')::boolean, false) then
    if v_id is null then raise exception 'Evento em falta.'; end if;
    update venue_bookings set deleted_at = now(), updated_at = now() where id = v_id; act := 'apagou';
  elsif nullif(p->>'skip', '') is not null then
    if v_id is null then raise exception 'Evento em falta.'; end if;
    update venue_bookings set skip_dates = array(select distinct unnest(skip_dates || (p->>'skip')::date)), updated_at = now() where id = v_id; act := 'cancelou um dia de';
  else
    if length(t) < 2 then raise exception 'Indiquem o nome do evento.'; end if;
    if k not in ('unica', 'semanal') then raise exception 'Tipo de evento inválido.'; end if;
    if sd is null then raise exception 'Falta a data.'; end if;
    if ed is not null and ed < sd then raise exception 'A data de fim é anterior à de início.'; end if;
    if k = 'unica' and ed is not null and ed - sd > 31 then raise exception 'Um evento único pode durar no máximo 31 dias. Para algo que se repete, escolham "Regular".'; end if;
    if k = 'semanal' then
      select array_agg(distinct x::int order by x::int) into wd from jsonb_array_elements_text(coalesce(p->'weekdays', '[]'::jsonb)) x where x ~ '^[1-7]$';
      if wd is null then raise exception 'Escolham pelo menos um dia da semana.'; end if;
    end if;
    if nullif(p->>'room', '') is not null and not exists (select 1 from jsonb_array_elements(v.rooms) r where r->>'key' = p->>'room') then raise exception 'Sala inválida.'; end if;
    if v_id is null then
      if (select count(*) from venue_bookings where venue_series_id = v.id and created_at > now() - interval '1 day') >= 60 then raise exception 'Demasiados eventos criados hoje. Falem connosco.'; end if;
      insert into venue_bookings (venue_series_id, title, room, kind, start_date, end_date, weekdays, start_time, end_time, contact, notes, created_by_client)
      values (v.id, t, nullif(p->>'room', ''), k, sd, ed, case when k = 'semanal' then wd end, nullif(p->>'start_time', '')::time, nullif(p->>'end_time', '')::time,
              nullif(left(trim(coalesce(p->>'contact', '')), 160), ''), nullif(left(trim(coalesce(p->>'notes', '')), 2000), ''), true)
      returning id into v_id; act := 'marcou';
    else
      update venue_bookings set title = t, room = nullif(p->>'room', ''), kind = k, start_date = sd, end_date = ed, weekdays = case when k = 'semanal' then wd end,
        start_time = nullif(p->>'start_time', '')::time, end_time = nullif(p->>'end_time', '')::time,
        contact = nullif(left(trim(coalesce(p->>'contact', '')), 160), ''), notes = nullif(left(trim(coalesce(p->>'notes', '')), 2000), ''), updated_at = now()
      where id = v_id; act := 'alterou';
    end if;
  end if;

  select * into b from venue_bookings where id = v_id;
  insert into notifications(user_id, kind, title, body, url)
    select pr.id, 'project', coalesce(v.client_name, v.name) || ' ' || act || ' · ' || b.title,
      case when b.kind = 'semanal' then 'Regular, desde ' || to_char(b.start_date, 'DD/MM/YYYY') else to_char(b.start_date, 'DD/MM/YYYY') end
        || coalesce(' · ' || to_char(b.start_time, 'HH24:MI'), '') || coalesce('–' || to_char(b.end_time, 'HH24:MI'), ''), '#/sala/' || v.id
    from profiles pr where pr.status = 'ativo' and pr.role = 'admin';
  return jsonb_build_object('ok', true, 'id', v_id);
end $$;
revoke all on function public.venue_booking_save(uuid, jsonb) from public;
grant execute on function public.venue_booking_save(uuid, jsonb) to anon, authenticated;

-- 4) Aprovar ou recusar a partir do link do espaço (sem precisar do link de cada pedido)
create or replace function public.venue_decide_from_share(p_token uuid, p_approval uuid, p_decision text, p_name text, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v venue_series; pj projects;
begin
  select * into v from venue_series where share_token = p_token and share_enabled and deleted_at is null;
  if not found then raise exception 'Link inválido.'; end if;
  select * into pj from projects where approval_token = p_approval and venue_series_id = v.id and deleted_at is null;
  if pj.id is null then raise exception 'Pedido não encontrado.'; end if;
  if pj.approval_requested_at is null then update projects set approval_requested_at = now() where id = pj.id; end if;
  return venue_approval_decide(p_approval, p_decision, p_name, p_note);
end $$;
revoke all on function public.venue_decide_from_share(uuid, uuid, text, text, text) from public;
grant execute on function public.venue_decide_from_share(uuid, uuid, text, text, text) to anon, authenticated;

-- 5) Resumo do espaço: junta pedidos (em análise, por aprovar e decididos), os eventos do espaço e os dias ocupados
create or replace function public.venue_public(p_token uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v venue_series; r record; out_dates jsonb := '[]'::jsonb; t date := (now() at time zone 'Europe/Lisbon')::date;
  g numeric; f numeric; n numeric; q numeric; vat numeric; sh numeric; fb text; base text; a numeric; cp numeric; cc numeric; tc numeric;
begin
  select * into v from venue_series where share_token = p_token and share_enabled and deleted_at is null;
  if not found then return null; end if;
  for r in select * from projects where venue_series_id = v.id and deleted_at is null and coalesce(status, '') not in ('cancelado', 'em_analise') order by event_date nulls last, name loop
    select coalesce(sum(amount), 0), coalesce(sum(fees), 0), coalesce(sum(qty), 0) into g, f, q from project_ticket_sales where project_id = r.id;
    vat := coalesce(r.ticket_vat_rate, 6);
    n := round(g / (1 + vat / 100), 2);
    sh := least(100, greatest(0, coalesce(r.ticket_share_pct, 100)));
    fb := case when r.ticket_fees_by in ('arebe', 'cliente') then r.ticket_fees_by else 'partilhado' end;
    base := coalesce(r.ticket_share_base, 'liquido');
    if sh >= 100 then cp := 0;
    elsif base = 'bruto' then a := round(g * sh / 100, 2); cp := n - a - case when fb = 'arebe' then 0 else f end;
    elsif fb = 'arebe' then cp := n * (100 - sh) / 100;
    elsif fb = 'cliente' then cp := n * (100 - sh) / 100 - f;
    else cp := (n - f) * (100 - sh) / 100;
    end if;
    cp := round(cp, 2);
    select coalesce(sum(cost_total), 0) into cc from budget_items where project_id = r.id and charged_to = 'cliente' and coalesce(excluded, false) = false;
    tc := round(cp - cc, 2);
    out_dates := out_dates || jsonb_build_object(
      'name', r.name, 'date', r.event_date, 'room', r.venue_room, 'format', r.venue_format, 'status', r.status,
      'capacity', r.ticket_capacity, 'qty', q, 'gross', round(g, 2), 'net', n, 'vat', vat,
      'arebe_pct', sh, 'base', base, 'client_part', cp, 'client_costs', round(cc, 2), 'to_client', tc,
      'reserve', case when tc > 0 then round(tc * v.reserve_pct / 100, 2) else 0 end,
      'link', case when r.upload_enabled then r.upload_token end,
      'approval', case when r.status = 'por_aprovar' then r.approval_token end,
      'types', case when r.status = 'por_aprovar' then r.ticket_types end,
      'request', case when r.status = 'por_aprovar' and r.venue_request is not null then r.venue_request - 'email' - 'phone' - 'contact' end,
      'decision', r.approval_decision, 'decided_by', r.approval_name, 'decided_at', r.approval_decided_at);
  end loop;
  return jsonb_build_object('name', v.name, 'public_name', coalesce(v.public_name, v.name), 'client', v.client_name, 'reserve_pct', v.reserve_pct, 'rooms', v.rooms, 'today', t, 'dates', out_dates,
    'reserve_moves', coalesce((select jsonb_agg(jsonb_build_object('date', m.move_date, 'description', m.description, 'amount', m.amount) order by m.move_date desc, m.created_at desc)
      from venue_reserve_moves m where m.venue_series_id = v.id and m.deleted_at is null), '[]'::jsonb),
    'analysis', coalesce((select jsonb_agg(jsonb_build_object('name', p.name, 'date', p.event_date, 'room', p.venue_room) order by p.event_date)
      from projects p where p.venue_series_id = v.id and p.deleted_at is null and p.status = 'em_analise'), '[]'::jsonb),
    'declined', coalesce((select jsonb_agg(jsonb_build_object('name', p.name, 'date', p.event_date, 'room', p.venue_room, 'decided_by', p.approval_name, 'decided_at', p.approval_decided_at, 'note', p.approval_note) order by p.approval_decided_at desc)
      from projects p where p.venue_series_id = v.id and p.deleted_at is null and p.approval_decision = 'recusado' and p.approval_decided_at > now() - interval '120 days'), '[]'::jsonb),
    'bookings', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'title', b.title, 'room', b.room, 'kind', b.kind, 'start_date', b.start_date, 'end_date', b.end_date,
        'weekdays', b.weekdays, 'start_time', to_char(b.start_time, 'HH24:MI'), 'end_time', to_char(b.end_time, 'HH24:MI'), 'skip_dates', b.skip_dates, 'contact', b.contact, 'notes', b.notes) order by b.kind desc, b.start_date)
      from venue_bookings b where b.venue_series_id = v.id and b.deleted_at is null and ((b.kind = 'semanal' and (b.end_date is null or b.end_date >= t - 400)) or (b.kind = 'unica' and coalesce(b.end_date, b.start_date) >= t - 400))), '[]'::jsonb));
end $$;

-- 6) Landing: datas ocupadas também pelos eventos únicos do espaço; os regulares aparecem à parte, com o horário
create or replace function public.venue_request_info(p_slug text)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('name', v.name, 'rooms', v.rooms,
    'busy', coalesce((select jsonb_agg(distinct x.d order by x.d) from (
        select p.event_date d from projects p
        where p.venue_series_id = v.id and p.deleted_at is null and p.event_date >= (now() at time zone 'Europe/Lisbon')::date
          and p.status in ('por_aprovar', 'preparacao', 'execucao')
        union select bd.day from venue_booking_days(v.id, (now() at time zone 'Europe/Lisbon')::date, (now() at time zone 'Europe/Lisbon')::date + 400) bd where bd.kind = 'unica') x), '[]'::jsonb),
    'regular', coalesce((select jsonb_agg(jsonb_build_object('d', bd.day, 'from', to_char(bd.start_time, 'HH24:MI'), 'to', to_char(bd.end_time, 'HH24:MI'), 'room', bd.room) order by bd.day)
        from venue_booking_days(v.id, (now() at time zone 'Europe/Lisbon')::date, (now() at time zone 'Europe/Lisbon')::date + 400) bd where bd.kind = 'semanal'), '[]'::jsonb),
    'today', (now() at time zone 'Europe/Lisbon')::date)
  from venue_series v where v.request_slug = p_slug and v.request_enabled and v.deleted_at is null;
$$;
grant execute on function public.venue_request_info(text) to anon, authenticated;
