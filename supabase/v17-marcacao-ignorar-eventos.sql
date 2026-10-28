-- v17 · Marcação de reuniões: eventos com estas palavras no título não ocupam a agenda (ex.: datas da tour Vistoria)
-- (aplicada em produção como migração v17_marcacao_ignorar_eventos, 28/10/2026)
alter table public.booking_config add column if not exists busy_ignore text[] not null default '{}';
update public.booking_config set busy_ignore = array['vistoria','tirar anel','colocar anel'] where id = 1;
