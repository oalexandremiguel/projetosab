-- v25 · Envios comerciais: motivo para não enviar o follow-up a um destinatário
-- (aplicada diretamente no Supabase a 03/11/2026)
-- Antes de cada follow-up, a função `outreach` verifica se a entidade já está em contacto connosco:
-- outro contacto da mesma entidade respondeu ou marcou reunião, há uma oportunidade em curso
-- ou há uma conversa por email desde o primeiro email. Se sim, não envia e guarda aqui o motivo.
alter table public.outreach_recipients add column if not exists followup_skip text;
alter table public.outreach_recipients add column if not exists followup_skip_at timestamptz;
