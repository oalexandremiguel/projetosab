-- v16 · Concursos: o mesmo concurso no TED e no Diário da República fica um só (o do TED aponta para o do DR)
-- (aplicada em produção como migração v16_concursos_duplicados, 28/10/2026)
alter table public.tenders add column if not exists dup_of uuid references public.tenders(id) on delete set null;
create index if not exists tenders_dup_of on public.tenders (dup_of);
