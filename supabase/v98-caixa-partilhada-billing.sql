-- v98 · Caixa partilhada billing@ ligada por OAuth (zoho-mail: shared_status / shared_authurl); as faturas saem daqui
create table if not exists zoho_shared_tokens (
  address text primary key,
  refresh_token text, access_token text, access_expires timestamptz,
  accounts_server text, api_domain text, account_id text, email text, display_name text,
  connected_at timestamptz, connected_by uuid references profiles(id),
  state_nonce text, state_expires timestamptz, last_error text, updated_at timestamptz default now()
);
alter table zoho_shared_tokens enable row level security;
-- assinatura dos emails do billing@ (editável aqui, sem novo deploy)
alter table zoho_shared_tokens add column if not exists signature text;
