-- v54 · Espaços parceiros: pedidos de data pela landing, estados "Em análise" e "Por aprovar", aprovação pelo cliente,
-- avaliação adaptada ao aluguer de sala (no link do cliente) e arquivo automático depois do espetáculo. Aditivo.

-- 1) estados novos dos projetos
do $$ declare c text; begin
  for c in select conname from pg_constraint where conrelid = 'public.projects'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%status%preparacao%' loop
    execute format('alter table public.projects drop constraint %I', c);
  end loop;
end $$;
alter table public.projects add constraint projects_status_check
  check (status = any (array['em_analise', 'por_aprovar', 'preparacao', 'execucao', 'concluido', 'fechado', 'cancelado']));

-- 2) aprovação pelo cliente e dados do pedido
alter table public.projects add column if not exists approval_token uuid not null default gen_random_uuid();
alter table public.projects add column if not exists approval_requested_at timestamptz;
alter table public.projects add column if not exists approval_decided_at timestamptz;
alter table public.projects add column if not exists approval_decision text check (approval_decision is null or approval_decision in ('aprovado', 'recusado'));
alter table public.projects add column if not exists approval_name text;
alter table public.projects add column if not exists approval_note text;
alter table public.projects add column if not exists venue_request jsonb;
create unique index if not exists projects_approval_token on public.projects(approval_token);
comment on column public.projects.venue_request is 'Pedido de data feito na página pública do espaço (artista, contacto, data alternativa, descrição, links…).';

alter table public.venue_series add column if not exists request_slug text unique;
alter table public.venue_series add column if not exists request_enabled boolean not null default true;
update public.venue_series set request_slug = 'auditorio-bombeiros' where name = 'Auditório Bombeiros' and request_slug is null;

-- 3) avaliação adaptada (aluguer de sala)
alter table public.feedback add column if not exists kind text;
alter table public.feedback add column if not exists answers jsonb;

-- 4) os pedidos ainda por aprovar não vão para o calendário (só entram quando o cliente aprova)
create or replace function public.zoho_project_trg()
 returns trigger language plpgsql security definer set search_path to 'public', 'extensions'
as $function$
declare c record; v_body jsonb; pid uuid; v_st text;
begin
  select * into c from zoho_config where id = 1;
  if c.refresh_token is null or c.calendar_uid is null or not coalesce(c.sync_projects, true) then return null; end if;
  if tg_table_name = 'projects' then
    if tg_op = 'DELETE' then
      if old.zoho_uid is null then return null; end if;
      v_body := jsonb_build_object('action', 'remove', 'uids', jsonb_build_array(jsonb_build_object('uid', old.zoho_uid, 'etag', old.zoho_etag)));
    else
      if new.status in ('em_analise', 'por_aprovar') and new.zoho_uid is null then return null; end if;
      if tg_op = 'UPDATE' and new.name is not distinct from old.name and new.client_name is not distinct from old.client_name
         and new.event_date is not distinct from old.event_date and new.location is not distinct from old.location and new.status is not distinct from old.status then
        return null;
      end if;
      v_body := jsonb_build_object('action', 'sync_project', 'project_id', new.id);
    end if;
  else
    pid := case when tg_op = 'DELETE' then old.project_id else new.project_id end;
    select status into v_st from projects where id = pid;
    if v_st in ('em_analise', 'por_aprovar') then return null; end if;
    if tg_op = 'UPDATE' and new.day_date is not distinct from old.day_date then return null; end if;
    v_body := jsonb_build_object('action', 'sync_project', 'project_id', pid);
  end if;
  perform net.http_post(url := 'https://frnpnrfmcifsicvggkoz.supabase.co/functions/v1/zoho-calendar', body := v_body,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-zoho-secret', c.hook_secret), timeout_milliseconds := 15000);
  return null;
exception when others then return null;
end $function$;

-- 5) os pedidos da landing não geram o aviso "Novo projeto" a toda a equipa (avisam os administradores, abaixo)
create or replace function public.notify_project_trg()
 returns trigger language plpgsql security definer set search_path to 'public'
as $function$
begin
  if tg_op = 'INSERT' then
    if new.status in ('em_analise', 'por_aprovar') then return null; end if;
    perform notify_users(active_member_ids(false), 'project', 'Novo projeto: ' || new.name,
      concat_ws(' · ', nullif(new.client_name, ''), case when new.event_date is not null then to_char(new.event_date, 'DD/MM/YYYY') end), '#/projeto/' || new.id);
  elsif (new.owner_id is distinct from old.owner_id and new.owner_id is not null) or (new.owner_all and not old.owner_all) then
    perform notify_users(case when new.owner_all then active_member_ids(false) else array[new.owner_id] end, 'project', 'Projeto atribuído a ti',
      concat_ws(' · ', new.name, nullif(new.client_name, '')), '#/projeto/' || new.id);
  end if;
  return null;
end $function$;

-- 6) página pública de pedidos: salas, formatos e datas ocupadas
create or replace function public.venue_request_info(p_slug text)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('name', v.name, 'rooms', v.rooms,
    'busy', coalesce((select jsonb_agg(distinct p.event_date order by p.event_date) from projects p
      where p.venue_series_id = v.id and p.deleted_at is null and p.event_date >= (now() at time zone 'Europe/Lisbon')::date
        and p.status in ('por_aprovar', 'preparacao', 'execucao')), '[]'::jsonb),
    'today', (now() at time zone 'Europe/Lisbon')::date)
  from venue_series v where v.request_slug = p_slug and v.request_enabled and v.deleted_at is null;
$$;
grant execute on function public.venue_request_info(text) to anon, authenticated;

-- pedido de data: cria o projeto "Em análise" e avisa os administradores
create or replace function public.venue_request(p_slug text, p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v venue_series; v_id uuid; d date; d2 date; rk text; fk text; cap int; nm text; pr numeric;
begin
  select * into v from venue_series where request_slug = p_slug and request_enabled and deleted_at is null;
  if v.id is null then raise exception 'Este formulário não está disponível.'; end if;
  if coalesce(p->>'website', '') <> '' then return jsonb_build_object('ok', true); end if; -- campo escondido (robôs)
  if (select count(*) from projects where venue_series_id = v.id and venue_request is not null and created_at > now() - interval '1 day') >= 30 then
    raise exception 'Recebemos muitos pedidos hoje. Tenta amanhã ou contacta-nos.'; end if;
  nm := left(trim(coalesce(p->>'artist', '')), 120);
  if nm = '' then raise exception 'Indica o nome do artista ou da banda.'; end if;
  if coalesce(p->>'email', '') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Indica um email válido.'; end if;
  begin d := nullif(p->>'date', '')::date; d2 := nullif(p->>'date_alt', '')::date; exception when others then raise exception 'Data inválida.'; end;
  if d is null or d < (now() at time zone 'Europe/Lisbon')::date then raise exception 'Escolhe uma data futura.'; end if;
  begin pr := nullif(regexp_replace(replace(coalesce(p->>'price', ''), ',', '.'), '[^0-9.]', '', 'g'), '')::numeric; exception when others then pr := null; end;
  rk := split_part(coalesce(p->>'room', ''), '|', 1); fk := split_part(coalesce(p->>'room', ''), '|', 2);
  select (f->>'capacity')::int into cap from jsonb_array_elements(v.rooms) r, jsonb_array_elements(r->'formats') f where r->>'key' = rk and f->>'key' = fk limit 1;
  insert into projects (name, project_type, status, event_date, client_id, client_name, owner_all, venue_series_id, venue_room, venue_format,
      ticket_capacity, ticket_types, ticket_vat_rate, ticket_share_pct, ticket_share_party, ticket_fees_by, ticket_share_base, location, notes, venue_request)
  values (nm || coalesce(' · ' || nullif(left(trim(p->>'title'), 120), ''), ''), 'bilheteira', 'em_analise', d, v.client_id, v.client_name, true, v.id,
      nullif(rk, ''), nullif(fk, ''), cap,
      case when coalesce(pr, 0) > 0 then jsonb_build_array(jsonb_build_object('name', 'Normal', 'price', pr)) else '[]'::jsonb end,
      6, case when v.default_share_pct >= 100 then null else v.default_share_pct end, v.client_name, 'cliente', 'bruto',
      (select r->>'location' from jsonb_array_elements(v.rooms) r where r->>'key' = rk limit 1),
      'Pedido feito na página do espaço a ' || to_char(now() at time zone 'Europe/Lisbon', 'DD/MM/YYYY HH24:MI') || '.',
      jsonb_build_object('artist', nm, 'title', left(p->>'title', 120), 'contact', left(p->>'contact', 120), 'email', left(p->>'email', 160), 'phone', left(p->>'phone', 40),
        'date_alt', d2, 'genre', left(p->>'genre', 120), 'audience', left(p->>'audience', 40), 'price', left(p->>'price', 20),
        'links', left(p->>'links', 600), 'description', left(p->>'description', 3000), 'tech', left(p->>'tech', 1500), 'received_at', now()))
  returning id into v_id;
  insert into notifications(user_id, kind, title, body, url)
    select x.id, 'project', 'Pedido de data · ' || v.name, nm || ' · ' || to_char(d, 'DD/MM/YYYY') || ' · em análise', '#/projeto/' || v_id
    from profiles x where x.status = 'ativo' and x.role = 'admin';
  return jsonb_build_object('ok', true);
end $$;
grant execute on function public.venue_request(text, jsonb) to anon, authenticated;

-- 7) aprovação do espetáculo e da data pelo cliente (link aprovar.html?t=approval_token)
create or replace function public.venue_approval_view(p_token uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare pj projects; v venue_series; r jsonb; f jsonb;
begin
  select * into pj from projects where approval_token = p_token and deleted_at is null;
  if pj.id is null or pj.venue_series_id is null or pj.approval_requested_at is null then return null; end if;
  select * into v from venue_series where id = pj.venue_series_id;
  select x into r from jsonb_array_elements(v.rooms) x where x->>'key' = pj.venue_room limit 1;
  select y into f from jsonb_array_elements(coalesce(r->'formats', '[]'::jsonb)) y where y->>'key' = pj.venue_format limit 1;
  return jsonb_build_object('venue', v.name, 'client', v.client_name, 'name', pj.name, 'date', pj.event_date, 'room', r->>'name', 'format', f->>'name',
    'capacity', pj.ticket_capacity, 'types', pj.ticket_types, 'arebe_pct', pj.ticket_share_pct, 'base', pj.ticket_share_base,
    'request', case when pj.venue_request is null then null else pj.venue_request - 'email' - 'phone' - 'contact' end,
    'pending', pj.status = 'por_aprovar', 'decision', pj.approval_decision, 'decided_at', pj.approval_decided_at, 'decided_by', pj.approval_name, 'status', pj.status);
end $$;
grant execute on function public.venue_approval_view(uuid) to anon, authenticated;

create or replace function public.venue_approval_decide(p_token uuid, p_decision text, p_name text, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare pj projects;
begin
  if p_decision not in ('aprovado', 'recusado') then raise exception 'Decisão inválida.'; end if;
  if length(trim(coalesce(p_name, ''))) < 2 then raise exception 'Indica o teu nome.'; end if;
  select * into pj from projects where approval_token = p_token and deleted_at is null;
  if pj.id is null or pj.venue_series_id is null then raise exception 'Link inválido.'; end if;
  if pj.status <> 'por_aprovar' then raise exception 'Este pedido já não está à espera de aprovação.'; end if;
  update projects set approval_decision = p_decision, approval_decided_at = now(), approval_name = left(trim(p_name), 120), approval_note = left(p_note, 2000),
    status = case when p_decision = 'aprovado' then 'execucao' else 'cancelado' end
  where id = pj.id;
  insert into notifications(user_id, kind, title, body, url)
    select pr.id, 'project', case when p_decision = 'aprovado' then 'Espetáculo aprovado · ' else 'Espetáculo recusado · ' end || pj.name,
      coalesce(to_char(pj.event_date, 'DD/MM/YYYY') || ' · ', '') || 'por ' || left(trim(p_name), 120) || coalesce(' · “' || left(nullif(trim(p_note), ''), 140) || '”', ''), '#/projeto/' || pj.id
    from profiles pr where pr.status = 'ativo' and pr.role = 'admin';
  return jsonb_build_object('ok', true, 'decision', p_decision);
end $$;
grant execute on function public.venue_approval_decide(uuid, text, text, text) to anon, authenticated;

-- 8) avaliação do cliente no link de cada data (só datas de espaços parceiros, depois do espetáculo)
create or replace function public.venue_feedback_status(p_token uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare pj projects; v venue_series;
begin
  select * into pj from projects where upload_token = p_token and upload_enabled and deleted_at is null and status <> 'cancelado';
  if pj.id is null or pj.venue_series_id is null then return null; end if;
  select * into v from venue_series where id = pj.venue_series_id;
  return jsonb_build_object('venue', v.name, 'client', v.client_name, 'date', pj.event_date,
    'open', pj.event_date is not null and pj.event_date <= (now() at time zone 'Europe/Lisbon')::date,
    'answers', (select count(*) from feedback where project_id = pj.id and kind = 'sala'));
end $$;
grant execute on function public.venue_feedback_status(uuid) to anon, authenticated;

create or replace function public.submit_venue_feedback(p_token uuid, p_overall int, p_communication int, p_quality int, p_nps int,
  p_answers jsonb, p_liked_most text, p_liked_least text, p_improve text, p_name text, p_role text, p_testimonial boolean)
returns boolean language plpgsql security definer set search_path = public as $$
declare pj projects;
begin
  select * into pj from projects where upload_token = p_token and upload_enabled and deleted_at is null and status <> 'cancelado';
  if pj.id is null or pj.venue_series_id is null then raise exception 'Link inválido.'; end if;
  if p_overall is null or p_overall not between 1 and 5 then raise exception 'Falta a avaliação geral.'; end if;
  if (select count(*) from feedback where project_id = pj.id) >= 20 then raise exception 'Este formulário já recebeu o número máximo de respostas.'; end if;
  insert into feedback (project_id, kind, answers, rating_overall, rating_communication, rating_quality, nps, liked_most, liked_least, improve, respondent_name, respondent_role, testimonial_ok)
  values (pj.id, 'sala', p_answers, p_overall, p_communication, p_quality, p_nps, left(p_liked_most, 4000), left(p_liked_least, 4000), left(p_improve, 4000),
    left(p_name, 200), left(p_role, 200), coalesce(p_testimonial, false));
  insert into notifications(user_id, kind, title, body, url)
    select pr.id, 'feedback', 'Avaliação do espaço · ' || pj.name, p_overall || '/5' || coalesce(' · ' || left(nullif(trim(p_name), ''), 80), ''), '#/projeto/' || pj.id
    from profiles pr where pr.status = 'ativo' and pr.role = 'admin';
  return true;
end $$;
grant execute on function public.submit_venue_feedback(uuid, int, int, int, int, jsonb, text, text, text, text, text, boolean) to anon, authenticated;

-- 9) resumo do cliente: sem os pedidos em análise; os por aprovar aparecem com o link de aprovação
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
  return jsonb_build_object('name', v.name, 'client', v.client_name, 'reserve_pct', v.reserve_pct, 'rooms', v.rooms, 'today', (now() at time zone 'Europe/Lisbon')::date, 'dates', out_dates);
end $$;

-- 10) depois do espetáculo, as datas dos espaços parceiros passam sozinhas a "Arquivado" (no dia seguinte)
create or replace function public.venue_archive_past()
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update projects set status = 'fechado'
  where venue_series_id is not null and deleted_at is null and status in ('preparacao', 'execucao', 'concluido')
    and event_date < (now() at time zone 'Europe/Lisbon')::date;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.venue_archive_past() from public, anon, authenticated;
select cron.unschedule('venue-archive-daily') where exists (select 1 from cron.job where jobname = 'venue-archive-daily');
select cron.schedule('venue-archive-daily', '13 4 * * *', 'select public.venue_archive_past()');
