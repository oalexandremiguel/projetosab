-- =====================================================================
--  Are&Be · Plataforma interna — só a parte das NEWSLETTERS
--  Usa este ficheiro se já correste o schema.sql antes das newsletters.
--  Supabase → SQL Editor → New query → colar tudo → Run.
--  Cria as tabelas ou atualiza as que já existam, sem apagar dados.
-- =====================================================================

do $$
begin
  if to_regclass('public.profiles') is null or to_regprocedure('public.is_member()') is null then
    raise exception 'Falta a base da plataforma: corre primeiro o ficheiro schema.sql completo (que já inclui as newsletters).';
  end if;
end $$;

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
