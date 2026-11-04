-- v28 · Envios comerciais: respostas de recusa ("não temos interesse", "o Natal já está organizado")
-- (aplicada diretamente no Supabase a 04/11/2026)
-- A função `outreach` passa a registar estas respostas como "respondeu" com reply_kind = 'recusa'
-- e não abre oportunidade no CRM (as recusas deixam de inflacionar as oportunidades recusadas).
-- No envio, a linha mostra "sem interesse" e um botão "Abrir oportunidade" se a leitura estiver errada.
alter table public.outreach_recipients add column if not exists reply_kind text;
