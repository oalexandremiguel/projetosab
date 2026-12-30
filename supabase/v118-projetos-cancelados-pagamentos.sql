-- v118 · Projetos cancelados (ticket #28): o que ainda não tem fatura passa a "cancelado" (não se apaga nada); o que já tem fatura
-- fica como está e a plataforma avisa. Se o projeto voltar a ficar ativo, os valores voltam ao estado anterior (cancelled_from).
alter table public.client_payments add column if not exists cancelled_from text;
alter table public.supplier_payments add column if not exists cancelled_from text;
alter table public.client_payments drop constraint client_payments_status_check, drop constraint client_invoice_required,
  add constraint client_payments_status_check check (status in ('por_faturar','faturado','recebido','cancelado')),
  add constraint client_invoice_required check (status in ('por_faturar','cancelado') or coalesce(trim(invoice_number), '') <> '');
alter table public.supplier_payments drop constraint supplier_payments_status_check, drop constraint supplier_invoice_required,
  add constraint supplier_payments_status_check check (status in ('pedir_fatura','aguardar_fatura','a_pagamento','pago','cancelado')),
  add constraint supplier_invoice_required check (status in ('pedir_fatura','aguardar_fatura','cancelado') or coalesce(trim(invoice_number), '') <> '');

create or replace function public.project_cancel_payments_trg()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if new.status = 'cancelado' and old.status is distinct from 'cancelado' then
    -- um recebimento com rascunho aberto no Moloni fica como está: tem de se descartar primeiro o rascunho
    update client_payments c set cancelled_from = c.status, status = 'cancelado'
     where c.project_id = new.id and c.status = 'por_faturar'
       and not exists (select 1 from moloni_document_links l join moloni_documents d on d.id = l.document_id
                        where l.client_payment_id = c.id and d.kind = 'fatura' and d.status in ('por_criar','rascunho','validado'));
    update supplier_payments s set cancelled_from = s.status, status = 'cancelado'
     where s.project_id = new.id and s.status in ('pedir_fatura','aguardar_fatura') and s.invoice_file_id is null
       and coalesce(trim(s.invoice_number), '') = '' and coalesce(trim(s.invoice_path), '') = '' and coalesce(trim(s.invoice_url), '') = '';
  elsif old.status = 'cancelado' and new.status is distinct from 'cancelado' then
    update client_payments set status = coalesce(cancelled_from, 'por_faturar'), cancelled_from = null where project_id = new.id and status = 'cancelado';
    update supplier_payments set status = coalesce(cancelled_from, 'pedir_fatura'), cancelled_from = null where project_id = new.id and status = 'cancelado';
  end if;
  return null;
end $$;
revoke all on function public.project_cancel_payments_trg() from public, anon, authenticated;
drop trigger if exists projects_cancel_payments on public.projects;
create trigger projects_cancel_payments after update of status on public.projects for each row execute function public.project_cancel_payments_trg();

-- os cancelados não contam para as datas previstas nem para o resumo da faturação
create or replace function public.project_pay_dates(p uuid)
returns void language plpgsql security definer set search_path to 'public' as $$
declare base date;
begin
  if p is null then return; end if;
  select coalesce(
    (select min(expected_pay_date) from client_payments where project_id = p and status not in ('recebido','cancelado') and expected_pay_date is not null),
    (select max(received_at) from client_payments where project_id = p and status = 'recebido' and not exists (select 1 from client_payments c2 where c2.project_id = p and c2.status not in ('recebido','cancelado')))
  ) into base;
  update supplier_payments set planned_pay_date = add_workdays(base, 2)
   where project_id = p and status not in ('pago','cancelado') and not planned_manual and planned_pay_date is distinct from add_workdays(base, 2);
end $$;
create or replace view public.project_billing with (security_invoker = true) as
 select p.id as project_id, count(cp.id) as payments, coalesce(sum(cp.total), 0::numeric) as total,
    coalesce(sum(cp.total) filter (where cp.status in ('faturado','recebido')), 0::numeric) as invoiced,
    coalesce(sum(case when cp.status = 'recebido' then cp.total else cp.received_amount end), 0::numeric) as received,
    coalesce(sum(cp.total) filter (where cp.status = 'por_faturar'), 0::numeric) as to_invoice,
    count(*) filter (where cp.status = 'faturado' and cp.due_date < current_date) as overdue,
    case when count(cp.id) = 0 then 'sem_recebimentos'::text when bool_and(cp.status = 'recebido') then 'recebido'::text
      when bool_and(cp.status in ('faturado','recebido')) then 'faturado'::text when bool_or(cp.status in ('faturado','recebido')) then 'parcial'::text
      else 'por_faturar'::text end as billing_status
   from projects p left join client_payments cp on cp.project_id = p.id and cp.status <> 'cancelado'
  where p.deleted_at is null group by p.id;
