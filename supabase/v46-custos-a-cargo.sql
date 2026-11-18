-- Ticket #23 · nos espetáculos com bilheteira, cada custo pode ser da Are&Be ou do cliente
alter table public.budget_items add column if not exists charged_to text check (charged_to is null or charged_to in ('arebe', 'cliente'));
comment on column public.budget_items.charged_to is 'A cargo de quem é o custo (espetáculos com bilheteira): arebe (por defeito) ou cliente (descontado da parte do cliente).';
