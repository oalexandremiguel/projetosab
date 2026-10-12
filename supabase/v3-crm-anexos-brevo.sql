-- =====================================================================
--  Are&Be · Plataforma interna — versão 3
--  CRM (oportunidades) · Documentos nos projetos · Envio pelo Brevo
--  Só acrescenta tabelas e colunas. Não apaga nem altera registos existentes.
-- =====================================================================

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
