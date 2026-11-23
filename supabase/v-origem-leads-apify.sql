-- Origem dos contactos (aplicado diretamente no Supabase a 23/11/2026, sem tocar nos registos existentes)
-- lead_source = 'apify' para empresas/contactos recolhidos automaticamente; lead_batch = data do lote.
alter table public.clients add column if not exists lead_source text, add column if not exists lead_batch date;
alter table public.client_contacts add column if not exists lead_source text, add column if not exists lead_batch date;
create index if not exists clients_lead_source_idx on public.clients(lead_source);
