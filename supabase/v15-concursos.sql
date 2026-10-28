-- v15 · Concursos públicos (TED + Diário da República via dados abertos do portal BASE) e contactos das entidades compradoras
-- (aplicada em produção como migração v15_concursos)
create table if not exists public.tenders (
  id uuid primary key default gen_random_uuid(),
  source text not null check (source in ('ted','dr')),
  ext_id text not null,
  kind text not null default 'aberto' check (kind in ('aberto','alteracao','adjudicacao','outro')),
  title text not null default '',
  buyer_name text,
  buyer_nif text,
  buyer_email text,
  buyer_city text,
  description text,
  cpvs text[] not null default '{}',
  base_price numeric,
  published_on date,
  deadline date,
  duration text,
  procedure text,
  award_criteria text,
  docs_url text,
  submit_url text,
  notice_url text,
  match text,
  status text not null default 'novo' check (status in ('novo','analisar','concorrer','submetido','ganho','perdido','nao_interessa')),
  summary text,
  notes text,
  owner_id uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source, ext_id)
);
create index if not exists tenders_deadline on public.tenders (deadline);
create index if not exists tenders_buyer on public.tenders (buyer_nif, buyer_name);

create table if not exists public.tender_contacts (
  id uuid primary key default gen_random_uuid(),
  key text not null unique,           -- NIF da entidade, ou nome normalizado quando não há NIF
  name text not null,
  nif text,
  email text,
  phone text,
  website text,
  contact_name text,
  notes text,
  icp text check (icp in ('icp1','icp2','icp3','icp4')),
  status text not null default 'novo' check (status in ('novo','adicionado','ignorado')),
  client_id uuid references public.clients(id) on delete set null,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.tender_sync (
  id int primary key default 1 check (id = 1),
  hook_secret uuid not null default gen_random_uuid(),
  last_run_at timestamptz,
  ted_since date,
  dr_modified text,
  last_log text,
  last_error text
);
insert into public.tender_sync (id) values (1) on conflict do nothing;

alter table public.tenders enable row level security;
alter table public.tender_contacts enable row level security;
alter table public.tender_sync enable row level security;
drop policy if exists tenders_member on public.tenders;
create policy tenders_member on public.tenders for all using (public.is_member()) with check (public.is_member());
drop policy if exists tender_contacts_member on public.tender_contacts;
create policy tender_contacts_member on public.tender_contacts for all using (public.is_member()) with check (public.is_member());
-- tender_sync: sem políticas (só a função, com a chave de serviço)

-- recolha diária (pg_cron, criada a 28/10/2026): todos os dias às 06:17 UTC
-- select cron.schedule('tenders-daily', '17 6 * * *', $$ select net.http_post(url := 'https://frnpnrfmcifsicvggkoz.supabase.co/functions/v1/tenders', body := '{}'::jsonb,
--   headers := jsonb_build_object('Content-Type','application/json','x-tenders-secret',(select hook_secret::text from public.tender_sync where id=1)), timeout_milliseconds := 150000) $$);
