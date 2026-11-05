-- v29 · Projetos: duplicar e apagar (com recuperação)
-- apagar = deleted_at preenchido; o projeto sai das listas mas nada é apagado da base de dados
alter table public.projects add column if not exists deleted_at timestamptz;

-- duplicar: dados do projeto, orçamento, tarefas (por fazer), dias/roadbook e conteúdos da campanha.
-- Não copia pagamentos, recebimentos, propostas, ficheiros, satisfação, oportunidade nem o evento do Zoho.
-- Datas das tarefas, dias e conteúdos andam com a nova data do projeto.
create or replace function public.project_duplicate(p_id uuid, p_name text, p_date date default null)
returns uuid language plpgsql security invoker set search_path = public as $$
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
    insert into project_days (project_id, day_date, label, venue, address, meals, lodging, parking, notes, venue_link, meals_link, lodging_link)
    values (n, d.day_date + delta, d.label, d.venue, d.address, d.meals, d.lodging, d.parking, d.notes, d.venue_link, d.meals_link, d.lodging_link)
    returning id into nd;
    insert into project_day_items (day_id, project_id, start_time, end_time, title, place, who, notes)
    select nd, n, start_time, end_time, title, place, who, notes from project_day_items where day_id = d.id;
    insert into project_day_crew (day_id, project_id, name, role, phone, call_time, end_time, notes)
    select nd, n, name, role, phone, call_time, end_time, notes from project_day_crew where day_id = d.id;
  end loop;

  insert into campaign_items (project_id, kind, item_date, item_time, title, creator_id, creator_name, platform, format, status, brief, notes)
  select n, kind, item_date + delta, item_time, title, creator_id, creator_name, platform, format, 'por_produzir', brief, notes from campaign_items where project_id = p_id;
  return n;
end $$;
grant execute on function public.project_duplicate(uuid, text, date) to authenticated;
