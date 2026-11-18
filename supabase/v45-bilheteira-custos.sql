-- Ticket #22 · de onde saem as comissões das bilheteiras quando a bilheteira é dividida
alter table public.projects add column if not exists ticket_fees_by text check (ticket_fees_by is null or ticket_fees_by in ('partilhado', 'arebe', 'cliente'));
comment on column public.projects.ticket_fees_by is 'Quem suporta as comissões das bilheteiras: partilhado (saem antes da divisão, por defeito), arebe (saem da parte da Are&Be) ou cliente (saem da parte do cliente).';
