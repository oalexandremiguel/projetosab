-- Are&Be · tipo de projeto (evento / campanha de criadores), alinhamento de campanhas e fornecedor nas despesas — 26/10/2026
-- Só acrescenta colunas e tabelas; os projetos existentes ficam como "evento".
alter table public.projects add column if not exists project_type text not null default 'evento';
alter table public.fin_entries add column if not exists supplier_id uuid references public.suppliers(id) on delete set null;
create table if not exists public.campaign_items (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  kind text not null default 'conteudo' check (kind in ('conteudo','marco')),
  item_date date, item_time time, title text not null,
  creator_id uuid references public.catalog_items(id) on delete set null, creator_name text,
  platform text, format text, status text not null default 'por_produzir',
  brief text, publish_url text, notes text,
  created_by uuid default auth.uid(), created_at timestamptz default now(), updated_at timestamptz default now()
);
create index if not exists campaign_items_project on public.campaign_items (project_id, item_date);
alter table public.campaign_items enable row level security;
create policy campaign_items_member on public.campaign_items for all using (is_member()) with check (is_member());

-- Faturas com várias taxas de IVA (restauração): detalhe por taxa
alter table public.fin_entries add column if not exists vat_lines jsonb;

-- Tickets de sugestões e melhorias (Equipa → Tickets), com notificação aos administradores
-- (aplicado na migração "tickets": tabela tickets, políticas e trigger tickets_notify)
