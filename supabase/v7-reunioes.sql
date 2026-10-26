-- Are&Be · Página de marcação de reuniões (reuniao.html) — aplicado a 26/10/2026 (migrações booking_meetings, booking_attach_deal, booking_calendars)
-- Só acrescenta tabelas e colunas; não altera dados existentes.
create table if not exists public.booking_config (
  id int primary key default 1 check (id = 1),
  enabled boolean not null default true,
  title text default 'Vamos conversar?',
  intro text default 'Escolha o dia e a hora que lhe dão mais jeito. Confirmamos a reunião por email assim que possível.',
  durations int[] not null default '{30,60}',
  weekly jsonb not null default '{"1":[["10:00","13:00"],["14:30","18:00"]],"2":[["10:00","13:00"],["14:30","18:00"]],"3":[["10:00","13:00"],["14:30","18:00"]],"4":[["10:00","13:00"],["14:30","18:00"]],"5":[["10:00","13:00"],["14:30","18:00"]]}',
  step_min int not null default 30,
  buffer_min int not null default 15,
  min_notice_hours int not null default 24,
  horizon_days int not null default 30,
  block_allday boolean not null default true,
  formats text[] not null default '{"Videochamada","Chamada telefónica","Presencial"}',
  video_link text, address text,
  sender_email text default 'mariana.morado@areandbe.pt', sender_name text default 'Are&Be',
  notify_email text, meeting_calendar_uid text, busy_calendars text[],
  updated_at timestamptz default now()
);
insert into public.booking_config (id) values (1) on conflict do nothing;

create table if not exists public.booking_blocks (
  id uuid primary key default gen_random_uuid(),
  kind text not null default 'bloqueio' check (kind in ('bloqueio','extra')),
  starts_at timestamptz not null, ends_at timestamptz not null, note text,
  created_by uuid default auth.uid(), created_at timestamptz default now(),
  check (ends_at > starts_at)
);

create table if not exists public.booking_requests (
  id uuid primary key default gen_random_uuid(),
  token uuid not null default gen_random_uuid() unique,
  name text not null, email text not null, phone text, company text, topic text, format text, message text,
  starts_at timestamptz not null, ends_at timestamptz not null,
  status text not null default 'pendente' check (status in ('pendente','aceite','recusado','proposto','cancelado')),
  proposed_starts_at timestamptz, proposed_ends_at timestamptz, response_note text,
  handled_by uuid, handled_at timestamptz,
  zoho_uid text, zoho_etag text, zoho_error text, zoho_calendar_uid text, email_error text,
  deal_id uuid references public.deals(id) on delete set null,
  source text, campaign text, utm jsonb, log jsonb not null default '[]',
  created_at timestamptz default now(), updated_at timestamptz default now()
);
create index if not exists booking_requests_start on public.booking_requests (starts_at);
create index if not exists booking_requests_status on public.booking_requests (status);

alter table public.booking_config enable row level security;
alter table public.booking_blocks enable row level security;
alter table public.booking_requests enable row level security;
create policy booking_config_read on public.booking_config for select using (is_member());
create policy booking_config_admin on public.booking_config for update using (is_admin()) with check (is_admin());
create policy booking_blocks_member on public.booking_blocks for all using (is_member()) with check (is_member());
create policy booking_requests_read on public.booking_requests for select using (is_member());
create policy booking_requests_update on public.booking_requests for update using (is_member()) with check (is_member());

-- Ao aceitar: liga o pedido à oportunidade do mesmo email (passa a "Reunião agendada") ou cria cliente, contacto e oportunidade.
-- Definição completa aplicada na migração booking_attach_deal (função security definer, só para o servidor).
