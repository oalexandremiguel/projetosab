-- v95 · Moloni: a fatura da comissão dos espaços parceiros só é preparada quando a equipa manda (sem cron).
-- A comissão (ex.: 20% nos Bombeiros) é o TOTAL da fatura com IVA; a base é calculada na Edge Function (total / 1,23).
-- moloni_commission_prepare(mês, espaço) cria a linha 'por_criar' (não repete o mesmo espaço e mês) e devolve os ids;
-- a Edge Function `moloni` (action commission_draft) cria o rascunho no Moloni para validar.
select cron.unschedule(jobname) from cron.job where jobname = 'moloni-commission-monthly';
update public.moloni_config set commission_auto = false where id = 1;

create or replace function public.moloni_commission_prepare(p_month text, p_series uuid default null)
returns setof uuid language plpgsql security definer set search_path = public as $$
declare v record; new_id uuid;
begin
  if p_month !~ '^\d{4}-\d{2}$' then raise exception 'mês inválido (AAAA-MM)'; end if;
  for v in
    select vs.id, vs.client_id, vs.default_share_pct, sum(s.amount) as gross,
           round(sum(s.amount * coalesce(p.ticket_share_pct, vs.default_share_pct, 0) / 100), 2) as commission,
           jsonb_agg(distinct jsonb_build_object('project_id', p.id, 'name', p.name, 'date', p.event_date)) as shows
    from public.venue_series vs
    join public.projects p on p.venue_series_id = vs.id and p.deleted_at is null and coalesce(p.status, '') not in ('Cancelado','cancelado')
    join public.project_ticket_sales s on s.project_id = p.id
    where vs.deleted_at is null and vs.client_id is not null and to_char(p.event_date, 'YYYY-MM') = p_month
      and (p_series is null or vs.id = p_series)
    group by vs.id, vs.client_id, vs.default_share_pct having sum(s.amount) > 0
  loop
    new_id := null;
    insert into public.moloni_documents (kind, status, source, client_id, venue_series_id, period_month, total, lines, payload, business_line, document_set_id, created_by)
    values ('fatura', 'por_criar', 'comissao_espaco', v.client_id, v.id, p_month, v.commission,
            jsonb_build_array(jsonb_build_object('description', 'Comissão sobre bilheteira (' || p_month || ')', 'total', v.commission, 'vat_rate', 23)),
            jsonb_build_object('gross_sales', v.gross, 'share_pct', v.default_share_pct, 'shows', v.shows, 'vat_included', true),
            'Eventos', (select document_set_id from public.moloni_lines where business_line = 'Eventos'), auth.uid())
    on conflict do nothing
    returning id into new_id;
    if new_id is not null then return next new_id; end if;
  end loop;
  return;
end $$;
revoke all on function public.moloni_commission_prepare(text, uuid) from public, anon, authenticated;
