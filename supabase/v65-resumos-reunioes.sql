-- v65 · Resumos de reuniões com clientes
--   Cada reunião tem uma ficha com o resumo e as decisões. No fim, a equipa cria
--   tarefas e oportunidades a partir dela (ficam ligadas por meeting_id).
--   Não se apaga: "eliminar" marca deleted_at.

create table if not exists public.client_meetings (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  meeting_date date not null default current_date,
  client_id uuid references public.clients(id) on delete set null,
  client_name text,
  contact_id uuid references public.client_contacts(id) on delete set null,
  attendees text,
  project_id uuid references public.projects(id) on delete set null,
  deal_id uuid references public.deals(id) on delete set null,
  booking_id uuid references public.booking_requests(id) on delete set null,
  summary text,
  decisions text,
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists client_meetings_date_idx on public.client_meetings (meeting_date desc);
create index if not exists client_meetings_client_idx on public.client_meetings (client_id);
create unique index if not exists client_meetings_booking_uq on public.client_meetings (booking_id) where booking_id is not null and deleted_at is null;

alter table public.client_meetings enable row level security;
drop policy if exists client_meetings_member on public.client_meetings;
create policy client_meetings_member on public.client_meetings for all to authenticated
  using (public.is_member()) with check (public.is_member());

drop trigger if exists client_meetings_touch on public.client_meetings;
create trigger client_meetings_touch before update on public.client_meetings
  for each row execute function public.touch_updated_at();

-- tarefas e oportunidades criadas a partir de uma reunião
alter table public.tasks add column if not exists meeting_id uuid references public.client_meetings(id) on delete set null;
alter table public.deals add column if not exists meeting_id uuid references public.client_meetings(id) on delete set null;
create index if not exists tasks_meeting_idx on public.tasks (meeting_id) where meeting_id is not null;
create index if not exists deals_meeting_idx on public.deals (meeting_id) where meeting_id is not null;
