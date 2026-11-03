-- v27 · Reuniões: local de cada reunião presencial (escolhido ao aceitar; sem ele usa a morada geral da página)
alter table public.booking_requests add column if not exists location text;
