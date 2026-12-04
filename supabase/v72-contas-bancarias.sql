-- v72 · Contas bancárias da Are&Be e saldos (tesouraria no Resumo do Financeiro). Só administradores.
create table if not exists public.bank_accounts (
  id text primary key,                         -- 'principal' | 'secundaria' (igual a accounting_docs.meta.account)
  name text not null, bank text, iban text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
insert into public.bank_accounts (id, name, bank) values ('principal', 'Conta principal', 'Crédito Agrícola'), ('secundaria', 'Conta secundária', 'Crédito Agrícola')
on conflict (id) do nothing;
update public.bank_accounts set iban = (select iban from public.company_settings where id = 1) where id = 'principal' and iban is null;
create table if not exists public.bank_balances (
  id uuid primary key default gen_random_uuid(),
  account_id text not null references public.bank_accounts(id),
  balance_date date not null,
  balance numeric not null,
  source text not null default 'manual' check (source in ('manual','extrato')),
  note text,
  created_by uuid references auth.users(id) default auth.uid(),
  created_at timestamptz not null default now(),
  unique (account_id, balance_date, source)
);
alter table public.bank_accounts enable row level security;
alter table public.bank_balances enable row level security;
drop policy if exists bank_accounts_admin on public.bank_accounts;
create policy bank_accounts_admin on public.bank_accounts for all to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists bank_balances_admin on public.bank_balances;
create policy bank_balances_admin on public.bank_balances for all to authenticated using (public.is_admin()) with check (public.is_admin());
