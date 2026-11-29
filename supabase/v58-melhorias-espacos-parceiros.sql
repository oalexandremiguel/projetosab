-- v58 · Melhorias dos espaços parceiros (Auditório Bombeiros):
--  a) arquivo automático 7 dias depois do espetáculo (tempo para o acerto)
--  b) fundo de reserva com movimentos (o que foi gasto e em quê), visível no separador e no resumo do cliente
--  c) email automático ao artista quando o espaço aprova ou recusa
--  d) lembrete automático de avaliação ao cliente no dia seguinte ao espetáculo
--  e) um só aviso por pedido de reunião da landing (fica o da tarefa)
-- Aditivo.

-- a)
create or replace function public.venue_archive_past()
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update projects set status = 'fechado'
  where venue_series_id is not null and deleted_at is null and status in ('preparacao', 'execucao', 'concluido')
    and event_date <= (now() at time zone 'Europe/Lisbon')::date - 7;
  get diagnostics n = row_count;
  return n;
end $$;

-- b)
create table if not exists public.venue_reserve_moves (
  id uuid primary key default gen_random_uuid(),
  venue_series_id uuid not null references public.venue_series(id),
  move_date date not null default (now() at time zone 'Europe/Lisbon')::date,
  description text not null,
  amount numeric not null check (amount > 0),   -- valor gasto do fundo de reserva
  notes text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);
alter table public.venue_reserve_moves enable row level security;
drop policy if exists venue_reserve_moves_admin on public.venue_reserve_moves;
create policy venue_reserve_moves_admin on public.venue_reserve_moves for all using (is_admin()) with check (is_admin());

create or replace function public.venue_public(p_token uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v venue_series; r record; out_dates jsonb := '[]'::jsonb;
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
      'approval', case when r.status = 'por_aprovar' and r.approval_requested_at is not null then r.approval_token end);
  end loop;
  return jsonb_build_object('name', v.name, 'client', v.client_name, 'reserve_pct', v.reserve_pct, 'rooms', v.rooms, 'today', (now() at time zone 'Europe/Lisbon')::date, 'dates', out_dates,
    'reserve_moves', coalesce((select jsonb_agg(jsonb_build_object('date', m.move_date, 'description', m.description, 'amount', m.amount) order by m.move_date desc, m.created_at desc)
      from venue_reserve_moves m where m.venue_series_id = v.id and m.deleted_at is null), '[]'::jsonb));
end $$;

-- c) decisão do espaço → email ao artista (quando o pedido veio da landing e tem email)
create or replace function public.venue_decision_mail_trg()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_room text;
begin
  if new.approval_decision is null or old.approval_decision is not distinct from new.approval_decision then return null; end if;
  if new.venue_request is null or coalesce(new.venue_request->>'email', '') = '' then return null; end if;
  select r->>'name' into v_room from venue_series v, jsonb_array_elements(v.rooms) r where v.id = new.venue_series_id and r->>'key' = new.venue_room limit 1;
  perform venue_lead_confirm(jsonb_build_object('kind', 'decisao', 'decision', new.approval_decision, 'to', new.venue_request->>'email',
    'name', coalesce(nullif(new.venue_request->>'contact', ''), new.venue_request->>'artist'), 'artist', new.venue_request->>'artist',
    'title', new.venue_request->>'title', 'room', v_room, 'date', new.event_date));
  return null;
end $$;
drop trigger if exists projects_venue_decision_mail on public.projects;
create trigger projects_venue_decision_mail after update of approval_decision on public.projects
  for each row execute function public.venue_decision_mail_trg();

-- d) lembrete de avaliação no dia seguinte ao espetáculo
alter table public.projects add column if not exists feedback_reminder_sent_at timestamptz;
create or replace function public.venue_feedback_reminders()
returns int language plpgsql security definer set search_path = public as $$
declare p record; v venue_series; v_to text; v_name text; n int := 0;
begin
  for p in select * from projects where venue_series_id is not null and deleted_at is null and status <> 'cancelado'
      and event_date = (now() at time zone 'Europe/Lisbon')::date - 1 and feedback_reminder_sent_at is null loop
    select * into v from venue_series where id = p.venue_series_id;
    v_to := null; v_name := null;
    select cc.email, cc.name into v_to, v_name from client_contacts cc where cc.client_id = v.client_id and nullif(trim(cc.email), '') is not null order by cc.created_at limit 1;
    if v_to is null then select email into v_to from clients where id = v.client_id and nullif(trim(email), '') is not null; end if;
    if v_to is null or not p.upload_enabled then
      insert into notifications(user_id, kind, title, body, url)
        select x.id, 'feedback', 'Lembrete de avaliação por enviar · ' || p.name,
          case when v_to is null then 'Falta um contacto com email de ' || coalesce(v.client_name, 'cliente') || ' na ficha do cliente.' else 'O link do cliente desta data está desligado.' end, '#/projeto/' || p.id
        from profiles x where x.status = 'ativo' and x.role = 'admin';
    else
      perform venue_lead_confirm(jsonb_build_object('kind', 'avaliacao', 'to', v_to, 'name', coalesce(v_name, v.client_name), 'title', p.name, 'date', p.event_date,
        'link', 'https://projetosab.areandbe.pt/upload.html?t=' || p.upload_token || '#avaliacao'));
      n := n + 1;
    end if;
    update projects set feedback_reminder_sent_at = now() where id = p.id;
  end loop;
  return n;
end $$;
revoke all on function public.venue_feedback_reminders() from public, anon, authenticated;
select cron.unschedule('venue-feedback-reminders') where exists (select 1 from cron.job where jobname = 'venue-feedback-reminders');
select cron.schedule('venue-feedback-reminders', '7 10 * * *', 'select public.venue_feedback_reminders()');

-- e) um só aviso por pedido de reunião
create or replace function public.submit_venue_lead(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_name text := left(trim(coalesce(p->>'name', '')), 150);
  v_company text := left(trim(coalesce(p->>'company', '')), 200);
  v_email text := lower(left(trim(coalesce(p->>'email', '')), 200));
  v_phone text := left(trim(coalesce(p->>'phone', '')), 40);
  v_role text := nullif(left(trim(coalesce(p->>'role', '')), 120), '');
  v_avail boolean := coalesce((p->>'check_date')::boolean, false);
  v_src constant text := 'Landing Auditório Bombeiros';
  v_msg text; r contact_requests%rowtype;
begin
  if coalesce(p->>'website', '') <> '' then return jsonb_build_object('ok', true); end if; -- campo escondido (robôs)
  if not coalesce((p->>'consent')::boolean, false) then raise exception 'Falta autorizar o tratamento dos dados.'; end if;
  if length(v_name) < 2 then raise exception 'Indique o seu nome.'; end if;
  if length(v_company) < 2 then raise exception 'Indique a empresa ou entidade.'; end if;
  if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$' then raise exception 'O email não parece válido.'; end if;
  if length(regexp_replace(v_phone, '[^0-9]', '', 'g')) < 9 then raise exception 'Indique um telefone válido.'; end if;

  v_msg := concat_ws(E'\n',
    'Pedido de reunião pela landing do Auditório Bombeiros Pinhal Novo.',
    case when v_role is not null then 'Cargo: ' || v_role end,
    case when nullif(trim(p->>'event_type'), '') is not null then 'Tipo de evento: ' || left(p->>'event_type', 80) end,
    case when nullif(trim(p->>'room'), '') is not null then 'Sala de interesse: ' || left(p->>'room', 40) end,
    case when nullif(trim(p->>'people'), '') is not null then 'Participantes (aprox.): ' || left(p->>'people', 20) end,
    case when nullif(trim(p->>'when'), '') is not null then 'Data ou mês previsto: ' || left(p->>'when', 60) || case when v_avail then ' (quer saber se está livre)' else '' end end,
    case when nullif(trim(p->>'meeting'), '') is not null then 'Preferência de reunião: ' || left(p->>'meeting', 60) end,
    case when nullif(trim(p->>'message'), '') is not null then E'\nMensagem:\n' || left(trim(p->>'message'), 2500) end,
    'Prometido na página: contacto em até 2 dias úteis para marcar a reunião.');

  perform submit_contact_request(p_name := v_name, p_email := v_email, p_phone := v_phone, p_company := v_company,
    p_entity_type := null, p_service := null, p_location := 'Auditório Bombeiros Pinhal Novo', p_message := v_msg,
    p_source := 'landing_auditorio', p_campaign := v_src, p_utm := nullif(p->'utm', 'null'::jsonb), p_consent := true);

  select * into r from contact_requests where lower(email) = v_email order by created_at desc limit 1;
  update contact_requests set source = v_src where id = r.id;
  update deals set name = 'Auditório Bombeiros · ' || coalesce(nullif(v_company, ''), v_name), source = v_src,
    next_step = case when v_avail then 'Ver disponibilidade da data e marcar reunião (até 2 dias úteis)' else 'Marcar reunião (até 2 dias úteis)' end,
    next_step_date = (now() at time zone 'Europe/Lisbon')::date
  where id = r.deal_id;
  update tasks set title = 'Marcar reunião · ' || v_name || ' (' || v_company || ') · Auditório Bombeiros' where id = r.task_id;
  if v_role is not null then
    update client_contacts set role = v_role where lower(trim(email)) = v_email and coalesce(role, '') = '';
  end if;
  update client_contacts set lead_source = 'landing_auditorio' where lower(trim(email)) = v_email and lead_source is null;

  -- (o aviso à equipa é o da tarefa criada por submit_contact_request)
  perform venue_lead_confirm(jsonb_build_object('kind', 'reuniao', 'to', v_email, 'name', v_name, 'company', v_company,
    'event_type', nullif(trim(p->>'event_type'), ''), 'room', nullif(trim(p->>'room'), ''), 'when', nullif(trim(p->>'when'), ''),
    'agenda', 'https://projetosab.areandbe.pt/reuniao?nome=' || replace(v_name, ' ', '%20') || '&email=' || v_email || '&origem=auditorio'));
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.submit_venue_lead(jsonb) from public;
grant execute on function public.submit_venue_lead(jsonb) to anon, authenticated;
