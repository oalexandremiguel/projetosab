-- v18 · Marcação de reuniões: eventos com estas palavras no título só ocupam a manhã (até às 13h) — ex.: SAFT
-- (aplicada em produção como migração v18_marcacao_eventos_so_manha, 28/10/2026)
alter table public.booking_config add column if not exists busy_morning text[] not null default '{}';
update public.booking_config set busy_morning = array['saft'] where id = 1;
