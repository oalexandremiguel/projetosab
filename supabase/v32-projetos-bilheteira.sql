-- v32 · Projetos do tipo "Espetáculo com bilheteira" (produção própria com venda de bilhetes)
-- Em vez da faturação ao cliente, registam-se as vendas de bilhetes (por canal e tipo de bilhete).
alter table public.projects add column if not exists ticket_capacity int;
alter table public.projects add column if not exists ticket_types jsonb not null default '[]'::jsonb; -- [{name, price}] preço com IVA
alter table public.projects add column if not exists ticket_vat_rate numeric not null default 6;

create table if not exists public.project_ticket_sales (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  sale_date date not null default current_date,
  channel text,
  ticket_type text,
  qty int not null default 0,
  unit_price numeric not null default 0,   -- com IVA
  amount numeric not null default 0,       -- total com IVA (qtd × preço)
  fees numeric not null default 0,         -- comissão da bilheteira, sem IVA
  notes text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists project_ticket_sales_project on public.project_ticket_sales(project_id, sale_date);
alter table public.project_ticket_sales enable row level security;
drop policy if exists project_ticket_sales_member on public.project_ticket_sales;
create policy project_ticket_sales_member on public.project_ticket_sales for all using (is_member()) with check (is_member());
