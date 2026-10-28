-- v12 · link da videochamada por reunião (aplicada como migração v12_reuniao_link_video)
-- Ao aceitar uma reunião por videochamada, a equipa indica o link; pode editá-lo depois.
-- Vai no email de confirmação, no convite (.ics), no evento do Zoho Calendar e na página do cliente.
-- Sem link próprio, usa-se o link geral de booking_config.video_link.
alter table public.booking_requests add column if not exists video_link text;
