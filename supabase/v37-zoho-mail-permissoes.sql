-- v37 · Zoho Mail: versão das permissões concedidas (2 = mover, pastas e etiquetas, para a arrumação automática do email)
alter table public.zoho_mail_tokens add column if not exists scopes_v int not null default 1;
