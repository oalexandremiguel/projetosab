-- v26 · Envios: a frase «Remover» deixa de ir por defeito (aplicada no Supabase a 04/11/2026)
-- Dava a sensação de envio em massa. Continua disponível como opção em cada envio,
-- e um «Remover» na resposta continua a pôr a pessoa na lista de exclusão.
alter table public.outreach_campaigns alter column include_optout set default false;
