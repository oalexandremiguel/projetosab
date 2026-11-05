-- v31 · Documentação › Fichas técnicas dos produtos/serviços
-- Tudo o que é preciso para vender um serviço: o que inclui, para quem, requisitos, argumentos,
-- custos (linhas de custo pré-definidas), linhas para o cliente, preço de tabela, margem e desconto máximo.
-- A equipa lê; só administradores criam e editam.
create table if not exists public.service_sheets (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  business_line text,
  category text,
  status text not null default 'ativo' check (status in ('ativo', 'inativo')),
  summary text,               -- o que é, numa frase
  includes text,              -- o que inclui
  excludes text,              -- o que não inclui
  target text,                -- para quem / quando faz sentido
  requirements text,          -- requisitos técnicos, espaço, tempos de montagem
  selling_points text,        -- argumentos de venda e respostas a objeções
  conditions text,            -- condições de venda (pagamento, deslocações, validade)
  internal_notes text,
  cost_lines jsonb not null default '[]'::jsonb,   -- [{description, category, supplier_id, quantity, unit_cost, notes}]
  client_lines jsonb not null default '[]'::jsonb, -- [{desc, detail}]
  list_price numeric,         -- preço de tabela sem IVA
  margin_pct numeric,         -- margem de negócio recomendada (%)
  max_discount_pct numeric,   -- desconto máximo que podemos dar (%)
  min_price numeric,          -- preço mínimo sem IVA (abaixo disto não vendemos)
  vat_rate numeric default 23,
  catalog_item_id uuid references public.catalog_items(id) on delete set null,
  position int not null default 0,
  created_by uuid default auth.uid(),
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.service_sheets enable row level security;
drop policy if exists service_sheets_read on public.service_sheets;
create policy service_sheets_read on public.service_sheets for select using (is_member());
drop policy if exists service_sheets_admin on public.service_sheets;
create policy service_sheets_admin on public.service_sheets for all using (is_admin()) with check (is_admin());

-- de que ficha veio cada linha do orçamento (para lembrar o desconto máximo e o preço mínimo)
alter table public.budget_items add column if not exists sheet_id uuid references public.service_sheets(id) on delete set null;
