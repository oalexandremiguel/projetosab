-- v13 · Sincronização automática das caixas Zoho Mail (aplicado diretamente no Supabase em 30 out. 2026)
alter table public.mail_index add column if not exists is_read boolean;
create index if not exists mail_index_box_received_idx on public.mail_index (mailbox, received_at desc);
create index if not exists mail_index_from_idx on public.mail_index (lower(from_addr));
create table if not exists public.mail_sync_state (mailbox text primary key, last_run timestamptz, last_n integer, folders_done integer, last_error text);
alter table public.mail_sync_state enable row level security;
-- política: só administradores leem (ver migração mail_index_read_status_and_sync_state)
-- funções auxiliares (só service_role): mail_folder_labels(mailbox), mail_folder_last(mailbox)
-- pg_cron: 'mail-sync-hourly' aos 23 min de cada hora → zoho-mail-reader { action: 'sync-recent' } (a chave está no comando do cron, não aqui)
