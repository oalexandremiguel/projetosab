-- v51 · Propostas com responsável e métrica "Propostas enviadas" mais real
-- 1) proposals.owner_id: a pessoa responsável pela proposta (pode ser diferente de quem a criou)
alter table public.proposals add column if not exists owner_id uuid references public.profiles(id);
update public.proposals p set owner_id = coalesce((select d.owner_id from public.deals d where d.id = p.deal_id), p.created_by)
 where p.owner_id is null;

-- 2) team_metrics: um orçamento por oportunidade (versões novas não voltam a contar), contado na data
--    da 1.ª aprovação, para o responsável da versão mais recente; o valor é o da versão mais recente.
--    (aplicado na base de dados com replace sobre a definição em vigor: ver prop_sent dentro de team_metrics)
