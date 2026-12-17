-- v99 · Link de faturas por fornecedor (página fornecedor-faturas.html + função supplier-invoices)
alter table suppliers add column if not exists upload_token uuid default gen_random_uuid(), add column if not exists upload_enabled boolean not null default false;
update suppliers set upload_token = gen_random_uuid() where upload_token is null;
create unique index if not exists suppliers_upload_token_key on suppliers(upload_token);
alter table supplier_payments add column if not exists invoice_path text, add column if not exists source text;
-- (substitui o link por fornecedor) link único + caixa de entrada com aprovação
alter table company_settings add column if not exists supplier_inbox_token uuid default gen_random_uuid(), add column if not exists supplier_inbox_enabled boolean not null default true;
create table if not exists supplier_invoice_inbox (
  id uuid primary key default gen_random_uuid(), created_at timestamptz not null default now(),
  supplier_name text not null, nif text, email text, iban text,
  project text not null, invoice_number text not null, invoice_date date not null, service_date date,
  amount_net numeric not null check (amount_net >= 0), vat_rate numeric not null default 23, withholding_rate numeric not null default 0,
  paid boolean not null default false, notes text, file_path text not null, file_name text, ip_hash text,
  supplier_id uuid references suppliers(id), status text not null default 'pendente' check (status in ('pendente','aprovada','recusada')),
  reject_reason text, supplier_payment_id uuid references supplier_payments(id), reviewed_by uuid references profiles(id), reviewed_at timestamptz
);
alter table supplier_invoice_inbox enable row level security;
-- políticas: só administradores ativos leem e atualizam
