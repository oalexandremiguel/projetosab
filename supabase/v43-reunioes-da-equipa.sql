-- Ticket #20 · reuniões marcadas pela própria equipa (podem não ter email de cliente, ex.: reuniões internas)
alter table public.booking_requests alter column email drop not null;
