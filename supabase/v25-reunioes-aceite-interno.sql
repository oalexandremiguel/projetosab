-- v25 · Reuniões: aceitar primeiro só para a equipa
-- 'interno' = aceite pela equipa e já no Zoho Calendar (para criar o link da videochamada),
-- mas o cliente ainda não recebeu a confirmação. Para o cliente continua "a aguardar confirmação".
alter table public.booking_requests drop constraint if exists booking_requests_status_check;
alter table public.booking_requests add constraint booking_requests_status_check
  check (status in ('pendente', 'interno', 'aceite', 'recusado', 'proposto', 'cancelado'));
