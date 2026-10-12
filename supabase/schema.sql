-- =====================================================================
--  Are&Be · Plataforma interna — base de dados (Supabase / PostgreSQL)
--  Versão 2: clientes e contactos, orçamento por projeto, "Todos" nas
--  tarefas e projetos, registo de contas com aprovação.
--
--  Como usar: Supabase → SQL Editor → New query → colar tudo → Run.
--  Pode ser corrido várias vezes. Se já correste a versão 1, corre este
--  ficheiro por cima: os dados existentes são mantidos e migrados.
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- 1. Utilizadores da plataforma (perfis)
--    status: pendente (à espera de aprovação) · ativo · inativo · recusado
-- ---------------------------------------------------------------------
create table if not exists public.profiles (
  id          uuid primary key references auth.users on delete cascade,
  full_name   text not null default '',
  email       text,
  role        text not null default 'membro' check (role in ('admin','membro')),
  created_at  timestamptz not null default now()
);
alter table public.profiles add column if not exists phone text;
alter table public.profiles add column if not exists status text not null default 'pendente'
  check (status in ('pendente','ativo','inativo','recusado'));

drop trigger if exists profiles_protect on public.profiles;

-- Migração da versão 1 (coluna "active" passa a "status")
do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'profiles' and column_name = 'active') then
    execute 'update public.profiles set status = case when active then ''ativo'' else ''inativo'' end';
    execute 'alter table public.profiles drop column active';
  end if;
end $$;

create or replace function public.is_member()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and status = 'ativo');
$$;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and status = 'ativo' and role = 'admin');
$$;

-- Novas contas: a primeira conta criada fica logo Administrador e ativa.
-- Contas convidadas pelo painel do Supabase também ficam ativas.
-- Todas as outras ficam "pendente" até um administrador aprovar.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_first boolean;
begin
  select not exists (select 1 from public.profiles where role = 'admin' and status = 'ativo') into v_first;
  insert into public.profiles (id, email, full_name, role, status)
  values (new.id, new.email,
          coalesce(nullif(trim(new.raw_user_meta_data->>'full_name'),''), split_part(new.email,'@',1)),
          case when v_first then 'admin' else 'membro' end,
          case when v_first or new.invited_at is not null then 'ativo' else 'pendente' end)
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Perfis para contas que já existiam antes deste script
insert into public.profiles (id, email, full_name)
select u.id, u.email, split_part(u.email,'@',1) from auth.users u
on conflict (id) do nothing;

-- Garantir que existe sempre um administrador ativo
update public.profiles set role = 'admin', status = 'ativo'
where id = (select id from public.profiles order by created_at limit 1)
  and not exists (select 1 from public.profiles where role = 'admin' and status = 'ativo');

-- Só administradores aprovam contas e mudam funções; nunca fica sem administrador
create or replace function public.protect_profile_fields()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (new.role is distinct from old.role or new.status is distinct from old.status
      or new.email is distinct from old.email)
     and auth.uid() is not null
     and not public.is_admin() then
    raise exception 'Só um administrador pode aprovar contas ou alterar funções.';
  end if;
  if old.role = 'admin' and old.status = 'ativo'
     and (new.role <> 'admin' or new.status <> 'ativo')
     and not exists (select 1 from public.profiles
                     where role = 'admin' and status = 'ativo' and id <> old.id) then
    raise exception 'Tem de existir pelo menos um administrador ativo.';
  end if;
  return new;
end $$;

create trigger profiles_protect before update on public.profiles
  for each row execute function public.protect_profile_fields();

-- ---------------------------------------------------------------------
-- 2. Clientes e pessoas de contacto
-- ---------------------------------------------------------------------
create table if not exists public.clients (
  id           uuid primary key default gen_random_uuid(),
  name         text not null,
  client_type  text check (client_type in ('Setor público','Privado','Agência de eventos','Agência de marketing de influência','Outro')),
  nif          text,
  email        text,
  phone        text,
  address      text,
  bigin_url    text,
  notes        text,
  created_by   uuid references public.profiles on delete set null default auth.uid(),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create table if not exists public.client_contacts (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references public.clients on delete cascade,
  name        text not null,
  role        text,
  email       text,
  phone       text,
  notes       text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 3. Projetos
-- ---------------------------------------------------------------------
create table if not exists public.projects (
  id              uuid primary key default gen_random_uuid(),
  name            text not null,
  client_name     text not null default '',
  client_contact  text,
  client_email    text,
  business_line   text check (business_line in ('Audiovisual','Comunicação Digital','Agenciamento de Artistas','Outro')),
  status          text not null default 'preparacao'
                  check (status in ('preparacao','execucao','concluido','fechado','cancelado')),
  owner_id        uuid references public.profiles on delete set null,
  event_date      date,
  location        text,
  bigin_url       text,
  notes           text,
  feedback_token  uuid not null unique default gen_random_uuid(),
  created_by      uuid references public.profiles on delete set null default auth.uid(),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
alter table public.projects add column if not exists client_id uuid references public.clients on delete set null;
alter table public.projects add column if not exists contact_id uuid references public.client_contacts on delete set null;
alter table public.projects add column if not exists owner_all boolean not null default false;
alter table public.projects add column if not exists feedback_sent_at timestamptz;
alter table public.projects add column if not exists client_phone text;

-- Migração: copiar o telefone do contacto para projetos que ainda não o têm
update public.projects p set client_phone = c.phone
from public.client_contacts c
where p.contact_id = c.id and p.client_phone is null and c.phone is not null;

-- Migração: criar clientes a partir dos nomes já escritos nos projetos
insert into public.clients (name)
select distinct on (lower(trim(client_name))) trim(client_name)
from public.projects
where client_id is null and trim(client_name) <> ''
  and not exists (select 1 from public.clients c where lower(c.name) = lower(trim(projects.client_name)))
order by lower(trim(client_name)), (client_name <> lower(client_name)) desc;
update public.projects p set client_id = c.id
from public.clients c
where p.client_id is null and lower(trim(p.client_name)) = lower(c.name);

create unique index if not exists clients_name_unique on public.clients (lower(name));

-- ---------------------------------------------------------------------
-- 4. Tarefas  (assign_all = atribuída a "Todos")
-- ---------------------------------------------------------------------
create table if not exists public.tasks (
  id            uuid primary key default gen_random_uuid(),
  project_id    uuid references public.projects on delete cascade,
  title         text not null,
  description   text,
  assignee_id   uuid references public.profiles on delete set null,
  due_date      date,
  priority      text not null default 'normal' check (priority in ('baixa','normal','alta')),
  status        text not null default 'por_fazer' check (status in ('por_fazer','em_curso','feito')),
  completed_at  timestamptz,
  created_by    uuid references public.profiles on delete set null default auth.uid(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
alter table public.tasks add column if not exists assign_all boolean not null default false;

create or replace function public.tasks_completed_at()
returns trigger language plpgsql as $$
begin
  if new.status = 'feito' and (tg_op = 'INSERT' or old.status <> 'feito') then
    new.completed_at := now();
  elsif new.status <> 'feito' then
    new.completed_at := null;
  end if;
  return new;
end $$;

drop trigger if exists tasks_done on public.tasks;
create trigger tasks_done before insert or update on public.tasks
  for each row execute function public.tasks_completed_at();

-- ---------------------------------------------------------------------
-- 5. Fornecedores
-- ---------------------------------------------------------------------
create table if not exists public.suppliers (
  id                   uuid primary key default gen_random_uuid(),
  name                 text not null,
  category             text,
  nif                  text,
  email                text,
  phone                text,
  iban                 text,
  default_vat_rate     numeric(5,2) not null default 23,
  default_withholding  numeric(5,2) not null default 0,
  notes                text,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 6. Orçamento do projeto (linhas: custo do fornecedor e preço ao cliente)
-- ---------------------------------------------------------------------
create table if not exists public.budget_items (
  id           uuid primary key default gen_random_uuid(),
  project_id   uuid not null references public.projects on delete cascade,
  category     text,
  description  text not null,
  supplier_id  uuid references public.suppliers on delete set null,
  quantity     numeric(10,2) not null default 1 check (quantity >= 0),
  unit_cost    numeric(12,2) not null default 0 check (unit_cost >= 0),
  unit_price   numeric(12,2) not null default 0 check (unit_price >= 0),
  cost_total   numeric(12,2) generated always as (round(quantity * unit_cost, 2)) stored,
  price_total  numeric(12,2) generated always as (round(quantity * unit_price, 2)) stored,
  notes        text,
  position     int not null default 0,
  created_by   uuid references public.profiles on delete set null default auth.uid(),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 7. Pagamentos a fornecedores
--    Pedir fatura → A aguardar fatura → A pagamento → Pago
--    Regra: só passa para "A pagamento" com o nº da fatura registado.
-- ---------------------------------------------------------------------
create table if not exists public.supplier_payments (
  id                    uuid primary key default gen_random_uuid(),
  supplier_id           uuid not null references public.suppliers on delete restrict,
  project_id            uuid references public.projects on delete restrict,
  description           text,
  amount_net            numeric(12,2) not null check (amount_net >= 0),
  vat_rate              numeric(5,2) not null default 23,
  withholding_rate      numeric(5,2) not null default 0,
  vat_amount            numeric(12,2) generated always as (round(amount_net * vat_rate / 100, 2)) stored,
  withholding_amount    numeric(12,2) generated always as (round(amount_net * withholding_rate / 100, 2)) stored,
  total                 numeric(12,2) generated always as
                          (amount_net + round(amount_net * vat_rate / 100, 2) - round(amount_net * withholding_rate / 100, 2)) stored,
  status                text not null default 'pedir_fatura'
                        check (status in ('pedir_fatura','aguardar_fatura','a_pagamento','pago')),
  invoice_requested_at  date,
  invoice_number        text,
  invoice_date          date,
  invoice_url           text,
  due_date              date,
  paid_at               date,
  notes                 text,
  created_by            uuid references public.profiles on delete set null default auth.uid(),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint supplier_invoice_required check (
    status in ('pedir_fatura','aguardar_fatura') or coalesce(trim(invoice_number),'') <> ''
  )
);
alter table public.supplier_payments add column if not exists budget_item_id uuid references public.budget_items on delete set null;

-- ---------------------------------------------------------------------
-- 8. Recebimentos de clientes
--    Por faturar → Faturado (a receber) → Recebido
-- ---------------------------------------------------------------------
create table if not exists public.client_payments (
  id              uuid primary key default gen_random_uuid(),
  project_id      uuid not null references public.projects on delete restrict,
  description     text,
  amount_net      numeric(12,2) not null check (amount_net >= 0),
  vat_rate        numeric(5,2) not null default 23,
  vat_amount      numeric(12,2) generated always as (round(amount_net * vat_rate / 100, 2)) stored,
  total           numeric(12,2) generated always as (amount_net + round(amount_net * vat_rate / 100, 2)) stored,
  status          text not null default 'por_faturar' check (status in ('por_faturar','faturado','recebido')),
  invoice_number  text,
  invoice_date    date,
  due_date        date,
  received_at     date,
  notes           text,
  created_by      uuid references public.profiles on delete set null default auth.uid(),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint client_invoice_required check (
    status = 'por_faturar' or coalesce(trim(invoice_number),'') <> ''
  )
);

-- ---------------------------------------------------------------------
-- 9. Satisfação de clientes (respostas ao formulário público)
-- ---------------------------------------------------------------------
create table if not exists public.feedback (
  id                    uuid primary key default gen_random_uuid(),
  project_id            uuid not null references public.projects on delete cascade,
  respondent_name       text,
  respondent_role       text,
  rating_overall        int not null check (rating_overall between 1 and 5),
  rating_communication  int check (rating_communication between 1 and 5),
  rating_quality        int check (rating_quality between 1 and 5),
  nps                   int check (nps between 0 and 10),
  liked_most            text,
  liked_least           text,
  improve               text,
  testimonial_ok        boolean not null default false,
  created_at            timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 10. updated_at automático
-- ---------------------------------------------------------------------
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;

do $$
declare t text;
begin
  foreach t in array array['clients','client_contacts','projects','tasks','suppliers','budget_items','supplier_payments','client_payments'] loop
    execute format('drop trigger if exists %I_touch on public.%I', t, t);
    execute format('create trigger %I_touch before update on public.%I for each row execute function public.touch_updated_at()', t, t);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 11. Permissões (Row Level Security)
--     Membros: projetos, tarefas, clientes, equipa e satisfação.
--     Administradores: tudo, incluindo orçamentos, fornecedores e dinheiro.
--     Contas pendentes, inativas ou recusadas: não veem nada.
-- ---------------------------------------------------------------------
alter table public.profiles          enable row level security;
alter table public.clients           enable row level security;
alter table public.client_contacts   enable row level security;
alter table public.projects          enable row level security;
alter table public.tasks             enable row level security;
alter table public.suppliers         enable row level security;
alter table public.budget_items      enable row level security;
alter table public.supplier_payments enable row level security;
alter table public.client_payments   enable row level security;
alter table public.feedback          enable row level security;

drop policy if exists profiles_read   on public.profiles;
drop policy if exists profiles_update on public.profiles;
create policy profiles_read   on public.profiles for select to authenticated using (public.is_member() or id = auth.uid());
create policy profiles_update on public.profiles for update to authenticated
  using (id = auth.uid() or public.is_admin()) with check (id = auth.uid() or public.is_admin());

do $$
declare t text;
begin
  foreach t in array array['clients','client_contacts'] loop
    execute format('drop policy if exists %I_read on public.%I', t, t);
    execute format('drop policy if exists %I_insert on public.%I', t, t);
    execute format('drop policy if exists %I_update on public.%I', t, t);
    execute format('drop policy if exists %I_delete on public.%I', t, t);
    execute format('create policy %I_read on public.%I for select to authenticated using (public.is_member())', t, t);
    execute format('create policy %I_insert on public.%I for insert to authenticated with check (public.is_member())', t, t);
    execute format('create policy %I_update on public.%I for update to authenticated using (public.is_member()) with check (public.is_member())', t, t);
    execute format('create policy %I_delete on public.%I for delete to authenticated using (public.is_admin())', t, t);
  end loop;
end $$;

drop policy if exists projects_all on public.projects;
create policy projects_all on public.projects for all to authenticated
  using (public.is_member()) with check (public.is_member());

drop policy if exists tasks_all on public.tasks;
create policy tasks_all on public.tasks for all to authenticated
  using (public.is_member()) with check (public.is_member());

drop policy if exists suppliers_admin on public.suppliers;
create policy suppliers_admin on public.suppliers for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists budget_admin on public.budget_items;
create policy budget_admin on public.budget_items for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists spay_admin on public.supplier_payments;
create policy spay_admin on public.supplier_payments for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists cpay_admin on public.client_payments;
create policy cpay_admin on public.client_payments for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists feedback_read   on public.feedback;
drop policy if exists feedback_delete on public.feedback;
create policy feedback_read   on public.feedback for select to authenticated using (public.is_member());
create policy feedback_delete on public.feedback for delete to authenticated using (public.is_admin());

-- ---------------------------------------------------------------------
-- 12. Formulário público de satisfação (sem login)
--     O cliente só lê o nome do projeto e envia a resposta,
--     e apenas com o link único do projeto.
-- ---------------------------------------------------------------------
drop function if exists public.get_feedback_project(uuid);
create function public.get_feedback_project(p_token uuid)
returns table (project_name text, client_name text, contact_name text, event_date date)
language sql stable security definer set search_path = public as $$
  select p.name, p.client_name, p.client_contact, p.event_date
  from public.projects p
  where p.feedback_token = p_token and p.status <> 'cancelado';
$$;

create or replace function public.submit_feedback(
  p_token uuid,
  p_rating_overall int,
  p_rating_communication int default null,
  p_rating_quality int default null,
  p_nps int default null,
  p_liked_most text default null,
  p_liked_least text default null,
  p_improve text default null,
  p_respondent_name text default null,
  p_respondent_role text default null,
  p_testimonial_ok boolean default false
) returns boolean
language plpgsql security definer set search_path = public as $$
declare v_project uuid;
begin
  select id into v_project from public.projects
   where feedback_token = p_token and status <> 'cancelado';
  if v_project is null then
    raise exception 'Link inválido.';
  end if;
  if (select count(*) from public.feedback where project_id = v_project) >= 20 then
    raise exception 'Este formulário já recebeu o número máximo de respostas.';
  end if;
  insert into public.feedback (project_id, rating_overall, rating_communication, rating_quality, nps,
                               liked_most, liked_least, improve, respondent_name, respondent_role, testimonial_ok)
  values (v_project, p_rating_overall, p_rating_communication, p_rating_quality, p_nps,
          left(p_liked_most, 4000), left(p_liked_least, 4000), left(p_improve, 4000),
          left(p_respondent_name, 200), left(p_respondent_role, 200), coalesce(p_testimonial_ok, false));
  return true;
end $$;

revoke all on function public.get_feedback_project(uuid) from public;
revoke all on function public.submit_feedback(uuid,int,int,int,int,text,text,text,text,text,boolean) from public;
grant execute on function public.get_feedback_project(uuid) to anon, authenticated;
grant execute on function public.submit_feedback(uuid,int,int,int,int,text,text,text,text,text,boolean) to anon, authenticated;

-- ---------------------------------------------------------------------
-- 13. Newsletters: envios, contactos e categorias
--     Estados de cada contacto: por_enviar · enviado · lido · nao_lido · reuniao
--     Cria as tabelas ou, se já existirem, acrescenta as colunas em falta.
-- ---------------------------------------------------------------------
drop view if exists public.newsletter_stats;

-- Se já existir uma tabela com o mesmo nome mas incompatível (ex.: criada à mão
-- no Supabase com ID numérico), é guardada intacta no esquema "arquivo".
create schema if not exists arquivo;
do $$
declare t text;
begin
  foreach t in array array['newsletter_contacts','newsletters','nl_categories'] loop
    if exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = t and table_type = 'BASE TABLE')
       and not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = t and column_name = 'id' and data_type = 'uuid') then
      if exists (select 1 from information_schema.tables where table_schema = 'arquivo' and table_name = t) then
        execute format('alter table arquivo.%I rename to %I', t, t || '_' || to_char(clock_timestamp(),'YYYYMMDDHH24MISS'));
      end if;
      execute format('alter table public.%I set schema arquivo', t);
      raise notice 'Tabela antiga public.% guardada em arquivo.%', t, t;
    end if;
  end loop;
end $$;
create table if not exists public.nl_categories (id uuid primary key default gen_random_uuid());
alter table public.nl_categories add column if not exists name       text;
alter table public.nl_categories add column if not exists created_at timestamptz not null default now();
update public.nl_categories set name = 'Sem nome' where name is null;
alter table public.nl_categories alter column name set not null;
create unique index if not exists nl_categories_name_unique on public.nl_categories (lower(name));

create table if not exists public.newsletters (id uuid primary key default gen_random_uuid());
alter table public.newsletters add column if not exists name       text;
alter table public.newsletters add column if not exists send_date  date;
alter table public.newsletters add column if not exists segment    text;
alter table public.newsletters add column if not exists link       text;
alter table public.newsletters add column if not exists notes      text;
alter table public.newsletters add column if not exists created_by uuid references public.profiles on delete set null default auth.uid();
alter table public.newsletters add column if not exists created_at timestamptz not null default now();
alter table public.newsletters add column if not exists updated_at timestamptz not null default now();
update public.newsletters set name = 'Newsletter sem nome' where name is null;
alter table public.newsletters alter column name set not null;

create table if not exists public.newsletter_contacts (id uuid primary key default gen_random_uuid());
alter table public.newsletter_contacts add column if not exists newsletter_id uuid references public.newsletters on delete cascade;
alter table public.newsletter_contacts add column if not exists name        text;
alter table public.newsletter_contacts add column if not exists email       text;
alter table public.newsletter_contacts add column if not exists company     text;
alter table public.newsletter_contacts add column if not exists phone       text;
alter table public.newsletter_contacts add column if not exists category_id uuid references public.nl_categories on delete set null;
alter table public.newsletter_contacts add column if not exists status      text not null default 'por_enviar';
alter table public.newsletter_contacts add column if not exists sent_at     date;
alter table public.newsletter_contacts add column if not exists opened_at   date;
alter table public.newsletter_contacts add column if not exists meeting_at  date;
alter table public.newsletter_contacts add column if not exists notes       text;
alter table public.newsletter_contacts add column if not exists created_at  timestamptz not null default now();
alter table public.newsletter_contacts add column if not exists updated_at  timestamptz not null default now();
delete from public.newsletter_contacts where newsletter_id is null;
alter table public.newsletter_contacts alter column newsletter_id set not null;
alter table public.newsletter_contacts drop constraint if exists newsletter_contacts_status_check;
update public.newsletter_contacts set status = case
    when lower(trim(status)) in ('enviado','enviada','sent')                                    then 'enviado'
    when lower(trim(status)) in ('lido','lida','aberto','opened','read')                        then 'lido'
    when lower(trim(status)) in ('não lido','nao lido','nao_lido','não lida','unread','not opened') then 'nao_lido'
    when lower(trim(status)) in ('reunião','reuniao','reunião marcada','reuniao marcada','meeting') then 'reuniao'
    else 'por_enviar' end
  where status is null or status not in ('por_enviar','enviado','lido','nao_lido','reuniao');
alter table public.newsletter_contacts drop constraint if exists newsletter_contacts_status_check;
alter table public.newsletter_contacts add constraint newsletter_contacts_status_check
  check (status in ('por_enviar','enviado','lido','nao_lido','reuniao'));
create unique index if not exists newsletter_contacts_email_unique
  on public.newsletter_contacts (newsletter_id, lower(email)) where email is not null;
create index if not exists newsletter_contacts_newsletter on public.newsletter_contacts (newsletter_id);

do $$
declare t text;
begin
  foreach t in array array['newsletters','newsletter_contacts'] loop
    execute format('drop trigger if exists %I_touch on public.%I', t, t);
    execute format('create trigger %I_touch before update on public.%I for each row execute function public.touch_updated_at()', t, t);
  end loop;
end $$;

-- Números por newsletter (lidos inclui quem marcou reunião)
create view public.newsletter_stats with (security_invoker = true) as
select newsletter_id,
       count(*)                                             as total,
       count(*) filter (where status = 'por_enviar')        as pending,
       count(*) filter (where status <> 'por_enviar')       as sent,
       count(*) filter (where status = 'enviado')           as awaiting,
       count(*) filter (where status in ('lido','reuniao')) as opened,
       count(*) filter (where status = 'nao_lido')          as unread,
       count(*) filter (where status = 'reuniao')           as meetings
from public.newsletter_contacts
group by newsletter_id;
grant select on public.newsletter_stats to authenticated;

alter table public.nl_categories       enable row level security;
alter table public.newsletters         enable row level security;
alter table public.newsletter_contacts enable row level security;

do $$
declare t text; pol record;
begin
  foreach t in array array['nl_categories','newsletters','newsletter_contacts'] loop
    -- remove políticas antigas destas tabelas (por exemplo criadas à mão no Supabase)
    for pol in select policyname from pg_policies where schemaname = 'public' and tablename = t loop
      execute format('drop policy if exists %I on public.%I', pol.policyname, t);
    end loop;
    execute format('create policy %I_all on public.%I for all to authenticated using (public.is_member()) with check (public.is_member())', t, t);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 14. CRM: oportunidades de negócio
--     Fases: por_contactar · contactado · follow_up · em_conversa ·
--            reuniao_agendada · proposta · negociacao · adjudicado · recusado
--     Ao passar a "adjudicado", é criado automaticamente um projeto.
-- ---------------------------------------------------------------------
create table if not exists public.deals (
  id               uuid primary key default gen_random_uuid(),
  name             text not null,
  client_id        uuid references public.clients on delete set null,
  client_name      text not null default '',
  contact_id       uuid references public.client_contacts on delete set null,
  client_contact   text,
  client_email     text,
  client_phone     text,
  business_line    text check (business_line in ('Audiovisual','Comunicação Digital','Agenciamento de Artistas','Outro')),
  stage            text not null default 'por_contactar'
                   check (stage in ('por_contactar','contactado','follow_up','em_conversa','reuniao_agendada','proposta','negociacao','adjudicado','recusado')),
  owner_id         uuid references public.profiles on delete set null,
  owner_all        boolean not null default false,
  event_date       date,
  location         text,
  value_estimate   numeric(12,2) check (value_estimate is null or value_estimate >= 0),
  source           text,
  next_step        text,
  next_step_date   date,
  lost_reason      text,
  bigin_url        text,
  notes            text,
  project_id       uuid references public.projects on delete set null,
  stage_changed_at timestamptz not null default now(),
  won_at           timestamptz,
  created_by       uuid references public.profiles on delete set null default auth.uid(),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists deals_stage on public.deals (stage);

create or replace function public.deals_stage_flow()
returns trigger language plpgsql as $$
declare v_project uuid;
begin
  if tg_op = 'INSERT' or new.stage is distinct from old.stage then
    new.stage_changed_at := now();
  end if;
  if new.stage = 'adjudicado' and new.project_id is null then
    insert into public.projects (name, client_id, client_name, contact_id, client_contact, client_email, client_phone,
                                 business_line, status, owner_id, owner_all, event_date, location, bigin_url, notes)
    values (new.name, new.client_id, coalesce(new.client_name,''), new.contact_id, new.client_contact, new.client_email, new.client_phone,
            new.business_line, 'preparacao', new.owner_id, new.owner_all, new.event_date, new.location, new.bigin_url,
            nullif(concat_ws(E'\n', new.notes,
              case when new.value_estimate is not null then 'Valor estimado no CRM: ' || translate(to_char(new.value_estimate, 'FM999,999,990.00'), ',.', '.,') || ' € s/ IVA' end), ''))
    returning id into v_project;
    new.project_id := v_project;
    new.won_at := coalesce(new.won_at, now());
  end if;
  return new;
end $$;

create or replace trigger deals_flow before insert or update on public.deals
  for each row execute function public.deals_stage_flow();
create or replace trigger deals_touch before update on public.deals
  for each row execute function public.touch_updated_at();

alter table public.deals enable row level security;

-- ---------------------------------------------------------------------
-- 15. Documentos dos projetos (Supabase Storage, privado)
--     + link externo para outras pessoas enviarem documentos
-- ---------------------------------------------------------------------
alter table public.projects add column if not exists upload_token   uuid unique;
alter table public.projects add column if not exists upload_enabled boolean not null default false;

create table if not exists public.project_files (
  id             uuid primary key default gen_random_uuid(),
  project_id     uuid not null references public.projects on delete cascade,
  name           text not null,
  path           text not null unique,
  size           bigint,
  mime           text,
  source         text not null default 'interno' check (source in ('interno','externo')),
  uploaded_by    uuid references public.profiles on delete set null default auth.uid(),
  uploader_name  text,
  note           text,
  created_at     timestamptz not null default now()
);
create index if not exists project_files_project on public.project_files (project_id);

alter table public.project_files enable row level security;

-- Permissões (criadas só se ainda não existirem)
do $$
begin
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='deals' and policyname='deals_all') then
    create policy deals_all on public.deals for all to authenticated using (public.is_member()) with check (public.is_member());
  end if;
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='project_files' and policyname='project_files_all') then
    create policy project_files_all on public.project_files for all to authenticated using (public.is_member()) with check (public.is_member());
  end if;
  if not exists (select 1 from pg_policies where schemaname='storage' and tablename='objects' and policyname='project_files_read') then
    create policy "project_files_read" on storage.objects for select to authenticated using (bucket_id = 'project-files' and public.is_member());
  end if;
  if not exists (select 1 from pg_policies where schemaname='storage' and tablename='objects' and policyname='project_files_insert') then
    create policy "project_files_insert" on storage.objects for insert to authenticated with check (bucket_id = 'project-files' and public.is_member());
  end if;
  if not exists (select 1 from pg_policies where schemaname='storage' and tablename='objects' and policyname='project_files_delete') then
    create policy "project_files_delete" on storage.objects for delete to authenticated using (bucket_id = 'project-files' and public.is_member());
  end if;
end $$;

insert into storage.buckets (id, name, public, file_size_limit)
values ('project-files', 'project-files', false, 52428800)
on conflict (id) do nothing;

-- ---------------------------------------------------------------------
-- 16. Newsletters: envio pelo Brevo
-- ---------------------------------------------------------------------
alter table public.newsletters add column if not exists subject           text;
alter table public.newsletters add column if not exists preview_text      text;
alter table public.newsletters add column if not exists sender_id         int;
alter table public.newsletters add column if not exists reply_to          text;
alter table public.newsletters add column if not exists html_url          text;
alter table public.newsletters add column if not exists html_content      text;
alter table public.newsletters add column if not exists brevo_campaign_id bigint;
alter table public.newsletters add column if not exists brevo_list_id     bigint;
alter table public.newsletters add column if not exists brevo_status      text;
alter table public.newsletters add column if not exists scheduled_at      timestamptz;
alter table public.newsletters add column if not exists sent_on           timestamptz;
alter table public.newsletters add column if not exists last_sync_at      timestamptz;
alter table public.newsletters add column if not exists brevo_stats       jsonb;
alter table public.newsletter_contacts add column if not exists delivery_note text;

-- =====================================================================
--  Pronto. A primeira conta criada na plataforma fica Administrador.
--  As seguintes aparecem em Equipa → "Pedidos de acesso" para aprovar.
-- =====================================================================
