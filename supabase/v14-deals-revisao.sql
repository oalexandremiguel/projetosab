-- v14 · CRM: marca das oportunidades já revistas ("Rever histórico" / "Rever pipeline")
-- (aplicada em produção como migração v14_deals_revisao, 28/10/2026)
alter table public.deals add column if not exists reviewed_at timestamptz;
