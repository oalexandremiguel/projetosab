-- v96 · Funil por canal (Painel comercial) e cadência com envios comerciais por defeito
-- Aplicado em 14/12/2026 (migrações funil_por_canal, funil_por_canal_atribuicao_envios, cadencia_envios_por_defeito)

-- A newsletter deixa de ser o envio por defeito da cadência semanal: passam a ser os envios comerciais por ICP
alter table cadence_weeks alter column channel set default 'envios';
update cadence_weeks set channel = 'envios', updated_at = now() where week_start >= '2026-12-14' and channel = 'newsletter';

create or replace function public.funil_canal_label(p_source text) returns text language sql immutable as $$
  select case
    when p_source in ('Prospeção ativa (email)','Envio comercial') then 'Envios comerciais (cold email)'
    when p_source = 'Prospeção ativa (LinkedIn)' then 'LinkedIn'
    when p_source = 'Meta Ads' then 'Anúncios (Meta Ads)'
    when p_source = 'Formulário de contacto' then 'Site / formulário'
    when p_source in ('Redes sociais','WhatsApp') then 'Redes sociais / WhatsApp'
    when p_source = 'Newsletter' then 'Newsletter'
    when p_source = 'Reativação' then 'Reativação'
    when p_source = 'Fidelização' then 'Fidelização (clientes atuais)'
    when p_source in ('Referência','Rede de parceiros','Parceria / fornecedor') then 'Referências e parceiros'
    when p_source = 'Histórico' then null
    else 'Pedido direto / outro' end $$;

-- contactos → respostas com interesse → oportunidades → reuniões → propostas → adjudicadas (+ valor)
-- Uma oportunidade conta para os envios quando a entidade recebeu um envio comercial antes de ser criada
create or replace function public.funil_por_canal(p_from date, p_to date default current_date)
returns table(canal text, contactos int, respostas int, oportunidades int, reunioes int, propostas int, adjudicadas int, valor numeric)
language sql stable security invoker set search_path = public as $$
  with d as (
    select dl.*,
      case when coalesce(dl.source, '') <> 'Fidelização' and (
             dl.source in ('Prospeção ativa (email)','Envio comercial')
             or exists (select 1 from outreach_recipients r join outreach_campaigns c on c.id = r.campaign_id
                        where coalesce(c.kind, 'comercial') = 'comercial' and r.sent_at is not null and r.sent_at <= dl.created_at
                          and (r.deal_id = dl.id or (dl.client_id is not null and r.client_id = dl.client_id))))
           then 'Envios comerciais (cold email)' else funil_canal_label(dl.source) end canal,
      (dl.meeting_id is not null or dl.stage = 'reuniao_agendada' or exists (select 1 from deal_stage_log l where l.deal_id = dl.id and l.to_stage = 'reuniao_agendada')) reun,
      (dl.stage in ('proposta','negociacao','adjudicado') or exists (select 1 from proposals p where p.deal_id = dl.id and not coalesce(p.draft, false))) prop,
      coalesce((select sum(p.net) from proposals p where p.deal_id = dl.id and p.accepted_at is not null), dl.budget_client_price, dl.value_estimate, 0) val
    from deals dl
    where dl.created_at::date between p_from and p_to and coalesce(dl.source, '') <> 'Histórico'
  ),
  agg as (
    select canal, count(*)::int n, count(*) filter (where reun)::int r, count(*) filter (where prop)::int p,
      count(*) filter (where stage = 'adjudicado')::int a, coalesce(sum(val) filter (where stage = 'adjudicado'), 0) v
    from d where canal is not null group by canal
  ),
  env as (
    select count(*) filter (where r.sent_at::date between p_from and p_to)::int c,
      count(*) filter (where r.replied_at::date between p_from and p_to and r.outcome in ('respondeu','reuniao') and coalesce(r.reply_kind, '') not in ('recusa','cortesia'))::int resp,
      count(*) filter (where r.called_at::date between p_from and p_to)::int calls
    from outreach_recipients r join outreach_campaigns c on c.id = r.campaign_id
    where coalesce(c.kind, 'comercial') = 'comercial'
  ),
  canais(canal, ord) as (values ('Envios comerciais (cold email)',1),('Chamadas (dos envios)',2),('Anúncios (Meta Ads)',3),('LinkedIn',4),('Redes sociais / WhatsApp',5),
    ('Site / formulário',6),('Newsletter',7),('Reativação',8),('Fidelização (clientes atuais)',9),('Referências e parceiros',10),('Pedido direto / outro',11))
  select k.canal,
    case k.canal when 'Envios comerciais (cold email)' then e.c when 'Chamadas (dos envios)' then e.calls end,
    case k.canal when 'Envios comerciais (cold email)' then e.resp end,
    coalesce(a.n, 0), coalesce(a.r, 0), coalesce(a.p, 0), coalesce(a.a, 0), coalesce(a.v, 0)
  from canais k cross join env e left join agg a on a.canal = k.canal
  order by k.ord $$;
grant execute on function public.funil_por_canal(date, date) to authenticated;
