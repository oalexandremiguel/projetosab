-- v99 · Link de faturas por fornecedor (página fornecedor-faturas.html + função supplier-invoices)
alter table suppliers add column if not exists upload_token uuid default gen_random_uuid(), add column if not exists upload_enabled boolean not null default false;
update suppliers set upload_token = gen_random_uuid() where upload_token is null;
create unique index if not exists suppliers_upload_token_key on suppliers(upload_token);
alter table supplier_payments add column if not exists invoice_path text, add column if not exists source text;
