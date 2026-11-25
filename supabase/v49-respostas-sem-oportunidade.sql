-- v49 · Respostas a envios que não eram oportunidades (recusas, "acusamos a receção"): não contam nos números. Aditivo.
alter table public.deals add column if not exists not_opportunity boolean not null default false;

-- números da equipa: as oportunidades marcadas como "não era oportunidade" não contam (nem como criadas, nem como recusadas)
-- (igual à v35, só muda a linha do "att")
do $$ begin
  execute replace(pg_get_functiondef('public.team_metrics(date,date)'::regprocedure),
    'with att as (select d.*, deal_contact_owner(d) who from deals d)',
    'with att as (select d.*, deal_contact_owner(d) who from deals d where not d.not_opportunity)');
end $$;

-- limpeza (25/11/2026): oportunidades abertas automaticamente a partir de respostas que eram recusas ou só "acusamos a receção"
update public.deals set not_opportunity = true
 where id in ('ee3cfb35-9165-405d-ad15-f4003bb43567', '980ebf7e-4567-4fa7-b609-3b51d11931c5', '50607624-df22-42ba-9e09-c4dfe370e62d', '678b4714-a57d-4460-9496-482566500cec');
update public.outreach_recipients set reply_kind = case when deal_id = 'ee3cfb35-9165-405d-ad15-f4003bb43567' then 'cortesia' else 'recusa' end
 where deal_id in ('ee3cfb35-9165-405d-ad15-f4003bb43567', '980ebf7e-4567-4fa7-b609-3b51d11931c5', '50607624-df22-42ba-9e09-c4dfe370e62d', '678b4714-a57d-4460-9496-482566500cec');
