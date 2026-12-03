-- v68 · Projetos com várias datas (packs recorrentes: ex. 4 transmissões) e faturação PIF ou data a data
-- Cada data do pack é um dia da planificação (project_days), com estado, horário e evento próprio no Zoho Calendar.
-- A faturação usa os recebimentos (client_payments): PIF = um recebimento do total; data a data = um recebimento por data
-- (ou por conteúdo, nas campanhas de criadores).

alter table public.projects
  add column if not exists multi_date boolean not null default false,
  add column if not exists billing_mode text not null default 'pif';
do $$ begin
  alter table public.projects add constraint projects_billing_mode_chk check (billing_mode in ('pif', 'por_data'));
exception when duplicate_object then null; end $$;

alter table public.project_days
  add column if not exists status text not null default 'agendada',
  add column if not exists start_time time,
  add column if not exists end_time time,
  add column if not exists zoho_uid text,
  add column if not exists zoho_etag text;
do $$ begin
  alter table public.project_days add constraint project_days_status_chk check (status in ('agendada', 'realizada', 'adiada', 'cancelada'));
exception when duplicate_object then null; end $$;

alter table public.client_payments
  add column if not exists project_day_id uuid references public.project_days(id) on delete set null,
  add column if not exists campaign_item_id uuid references public.campaign_items(id) on delete set null;
create index if not exists client_payments_project_day_idx on public.client_payments(project_day_id);
create index if not exists client_payments_campaign_item_idx on public.client_payments(campaign_item_id);

-- Data do projeto num pack: a próxima data por realizar (hoje ou depois); se não houver, a próxima por realizar
-- (mesmo já passada); se estiverem todas feitas, a última.
create or replace function public.project_pack_date(pid uuid) returns date
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select min(day_date) from project_days where project_id = pid and status in ('agendada', 'adiada') and day_date >= current_date),
    (select min(day_date) from project_days where project_id = pid and status in ('agendada', 'adiada')),
    (select max(day_date) from project_days where project_id = pid and status <> 'cancelada'),
    (select max(day_date) from project_days where project_id = pid));
$$;

create or replace function public.project_pack_date_refresh(pid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare d date;
begin
  if not exists (select 1 from projects where id = pid and multi_date) then return; end if;
  d := project_pack_date(pid);
  if d is not null then update projects set event_date = d where id = pid and event_date is distinct from d; end if;
end $$;

create or replace function public.project_days_pack_trg() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform project_pack_date_refresh(case when tg_op = 'DELETE' then old.project_id else new.project_id end);
  if tg_op = 'UPDATE' and new.project_id is distinct from old.project_id then perform project_pack_date_refresh(old.project_id); end if;
  return null;
end $$;
drop trigger if exists project_days_pack on public.project_days;
create trigger project_days_pack after insert or delete or update of day_date, status, project_id on public.project_days
  for each row execute function public.project_days_pack_trg();

-- ao ligar "várias datas" num projeto que já tem dias, a data passa logo a ser a próxima
create or replace function public.projects_pack_date_trg() returns trigger
language plpgsql security definer set search_path = public as $$
declare d date;
begin
  if new.multi_date and (tg_op = 'INSERT' or not old.multi_date) then
    d := project_pack_date(new.id);
    if d is not null then new.event_date := d; end if;
  end if;
  return new;
end $$;
drop trigger if exists projects_pack_date on public.projects;
create trigger projects_pack_date before insert or update of multi_date on public.projects
  for each row execute function public.projects_pack_date_trg();

-- todos os dias: a data dos packs avança quando uma data passa
create or replace function public.project_pack_dates_daily() returns void
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in select id from projects where multi_date and deleted_at is null and status not in ('cancelado', 'arquivado') loop
    perform project_pack_date_refresh(r.id);
  end loop;
end $$;
select cron.unschedule(jobid) from cron.job where jobname = 'pack-dates-daily';
select cron.schedule('pack-dates-daily', '19 4 * * *', 'select public.project_pack_dates_daily()');

-- Zoho Calendar: nos packs cada data é um evento próprio (a função zoho-calendar trata disso).
-- Aqui: avisar também quando muda o estado, o nome ou o horário de uma data; ao apagar uma data,
-- remover o evento dela; e voltar a sincronizar quando se liga/desliga "várias datas".
create or replace function public.zoho_project_trg()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public', 'extensions'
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
         and new.event_date is not distinct from old.event_date and new.location is not distinct from old.location and new.status is not distinct from old.status
         and new.multi_date is not distinct from old.multi_date and new.deleted_at is not distinct from old.deleted_at then
        return null;
      end if;
      -- num pack a data do projeto é só a próxima data (cada data já tem o seu evento): não volta a sincronizar tudo
      if tg_op = 'UPDATE' and new.multi_date and old.multi_date and new.name is not distinct from old.name and new.client_name is not distinct from old.client_name
         and new.location is not distinct from old.location and new.status is not distinct from old.status and new.deleted_at is not distinct from old.deleted_at then
        return null;
      end if;
      v_body := jsonb_build_object('action', 'sync_project', 'project_id', new.id);
    end if;
  else
    pid := case when tg_op = 'DELETE' then old.project_id else new.project_id end;
    if tg_op = 'DELETE' and old.zoho_uid is not null then
      v_body := jsonb_build_object('action', 'remove', 'uids', jsonb_build_array(jsonb_build_object('uid', old.zoho_uid, 'etag', old.zoho_etag)));
      perform net.http_post(url := 'https://frnpnrfmcifsicvggkoz.supabase.co/functions/v1/zoho-calendar', body := v_body,
        headers := jsonb_build_object('Content-Type', 'application/json', 'x-zoho-secret', c.hook_secret), timeout_milliseconds := 15000);
    end if;
    select status into v_st from projects where id = pid;
    if v_st in ('em_analise', 'por_aprovar') then return null; end if;
    if tg_op = 'UPDATE' and new.day_date is not distinct from old.day_date and new.status is not distinct from old.status
       and new.label is not distinct from old.label and new.start_time is not distinct from old.start_time
       and new.end_time is not distinct from old.end_time and new.venue is not distinct from old.venue then return null; end if;
    -- cada data sincroniza só o seu evento (várias datas criadas de uma vez não se atropelam)
    v_body := jsonb_build_object('action', 'sync_project', 'project_id', pid, 'day_id', case when tg_op = 'DELETE' then null else new.id end);
  end if;
  perform net.http_post(url := 'https://frnpnrfmcifsicvggkoz.supabase.co/functions/v1/zoho-calendar', body := v_body,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-zoho-secret', c.hook_secret), timeout_milliseconds := 15000);
  return null;
exception when others then return null;
end $function$;

-- Duplicar projeto: as datas copiam também o horário (o estado volta a "agendada"; o evento do Zoho é criado de novo)
CREATE OR REPLACE FUNCTION public.project_duplicate(p_id uuid, p_name text, p_date date DEFAULT NULL::date)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  n uuid := gen_random_uuid();
  src projects%rowtype;
  cols text;
  delta int := 0;
  d record;
  nd uuid;
begin
  select * into src from projects where id = p_id;
  if not found then raise exception 'Projeto não encontrado'; end if;
  if p_date is not null and src.event_date is not null then delta := p_date - src.event_date; end if;
  select string_agg(quote_ident(column_name), ',') into cols from information_schema.columns
   where table_schema = 'public' and table_name = 'projects' and is_generated = 'NEVER'
     and column_name not in ('id', 'name', 'status', 'event_date', 'feedback_token', 'feedback_sent_at', 'created_by', 'created_at', 'updated_at',
       'upload_token', 'upload_enabled', 'postsale', 'roadbook_status', 'roadbook_submitted_by', 'roadbook_submitted_at', 'roadbook_approved_by',
       'roadbook_approved_at', 'roadbook_note', 'roadbook_sig', 'zoho_uid', 'zoho_etag', 'imported', 'bigin_url', 'deleted_at');
  execute format('insert into projects (id, name, status, event_date, %1$s) select $1, $2, ''preparacao'', $3, %1$s from projects where id = $4', cols)
    using n, coalesce(nullif(trim(p_name), ''), src.name || ' (cópia)'), coalesce(p_date, src.event_date), p_id;
  select string_agg(quote_ident(column_name), ',') into cols from information_schema.columns
   where table_schema = 'public' and table_name = 'budget_items' and is_generated = 'NEVER' and column_name not in ('id', 'project_id', 'deal_id', 'created_by', 'created_at', 'updated_at');
  execute format('insert into budget_items (project_id, %1$s) select $1, %1$s from budget_items where project_id = $2', cols) using n, p_id;
  insert into tasks (project_id, title, description, assignee_id, due_date, priority, status, assign_all)
  select n, title, description, assignee_id, due_date + delta, priority, 'por_fazer', assign_all from tasks where project_id = p_id;
  for d in select * from project_days where project_id = p_id loop
    insert into project_days (project_id, day_date, label, venue, address, meals, lodging, parking, notes, venue_link, meals_link, lodging_link, start_time, end_time)
    values (n, d.day_date + delta, d.label, d.venue, d.address, d.meals, d.lodging, d.parking, d.notes, d.venue_link, d.meals_link, d.lodging_link, d.start_time, d.end_time)
    returning id into nd;
    insert into project_day_items (day_id, project_id, start_time, end_time, title, place, who, notes)
    select nd, n, start_time, end_time, title, place, who, notes from project_day_items where day_id = d.id;
    insert into project_day_crew (day_id, project_id, name, role, phone, call_time, end_time, notes)
    select nd, n, name, role, phone, call_time, end_time, notes from project_day_crew where day_id = d.id;
  end loop;
  insert into campaign_items (project_id, kind, item_date, item_time, title, creator_id, creator_name, platform, format, status, brief, notes)
  select n, kind, item_date + delta, item_time, title, creator_id, creator_name, platform, format, 'por_produzir', brief, notes from campaign_items where project_id = p_id;
  return n;
end $function$;
