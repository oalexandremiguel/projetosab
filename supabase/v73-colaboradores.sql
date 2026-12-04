-- v73 · Colaboradores: recibos de vencimento (ordenado, Segurança Social, subsídio de refeição) que contam no Financeiro.
-- Substitui os "Gastos fixos" (a tabela fixed_costs fica guardada, mas deixa de contar). Só administradores.
create table if not exists public.payroll_slips (
  id uuid primary key default gen_random_uuid(),
  month date not null,                         -- 1.º dia do mês a que o recibo diz respeito
  person text not null,
  gross numeric not null default 0,            -- vencimento base e outros abonos sujeitos a SS
  extra numeric not null default 0,            -- subsídios de Natal e de férias
  meal numeric not null default 0,             -- subsídio de refeição
  ss_employee numeric not null default 0,      -- SS do trabalhador (11 %), descontada no recibo
  irs numeric not null default 0,              -- IRS retido
  net numeric not null default 0,              -- líquido recebido
  ss_employer numeric not null default 0,      -- SS a cargo da empresa (23,75 %)
  file_path text, file_name text,
  notes text,
  created_by uuid references auth.users(id) default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists payroll_slips_month on public.payroll_slips (month);
alter table public.payroll_slips enable row level security;
drop policy if exists payroll_slips_admin on public.payroll_slips;
create policy payroll_slips_admin on public.payroll_slips for all to authenticated using (public.is_admin()) with check (public.is_admin());
alter table public.payroll_slips add column if not exists verified boolean not null default false; -- lido automaticamente do PDF até alguém confirmar
alter table public.payroll_slips add column if not exists childcare numeric not null default 0; -- vales de infância (em espécie): informativo, o custo conta pela fatura da Ticket
