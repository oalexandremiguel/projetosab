-- v34 · Pagamentos a fornecedores: data prevista de pagamento ligada ao recebimento do cliente
-- Regra: os fornecedores de um projeto ficam para pagar 2 dias úteis depois da previsão de pagamento do cliente
-- (o recebimento ainda em aberto mais próximo; se o cliente já pagou tudo, 2 dias úteis depois do último recebimento).
-- Quem mudar a data à mão num pagamento fica com essa data (planned_manual) até a voltar a pôr automática.
alter table public.supplier_payments add column if not exists planned_pay_date date;
alter table public.supplier_payments add column if not exists planned_manual boolean not null default false;

create or replace function public.add_workdays(d date, n int) returns date language plpgsql immutable as $$
declare r date := d; k int := 0;
begin
  if d is null then return null; end if;
  while k < n loop r := r + 1; if extract(isodow from r) < 6 then k := k + 1; end if; end loop;
  return r;
end $$;

create or replace function public.project_pay_dates(p uuid) returns void language plpgsql security definer set search_path = public as $$
declare base date;
begin
  if p is null then return; end if;
  select coalesce(
    (select min(expected_pay_date) from client_payments where project_id = p and status <> 'recebido' and expected_pay_date is not null),
    (select max(received_at) from client_payments where project_id = p and status = 'recebido' and not exists (select 1 from client_payments c2 where c2.project_id = p and c2.status <> 'recebido'))
  ) into base;
  update supplier_payments set planned_pay_date = add_workdays(base, 2)
   where project_id = p and status <> 'pago' and not planned_manual and planned_pay_date is distinct from add_workdays(base, 2);
end $$;

create or replace function public.client_payments_pay_dates_trg() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then perform project_pay_dates(old.project_id); end if;
  if tg_op in ('INSERT', 'UPDATE') and (tg_op = 'INSERT' or new.project_id is distinct from old.project_id) then perform project_pay_dates(new.project_id); end if;
  return null;
end $$;
drop trigger if exists client_payments_pay_dates on public.client_payments;
create trigger client_payments_pay_dates after insert or delete or update of expected_pay_date, status, received_at, project_id on public.client_payments
  for each row execute function public.client_payments_pay_dates_trg();

create or replace function public.supplier_payments_pay_dates_trg() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.project_id is not null and not new.planned_manual then perform project_pay_dates(new.project_id); end if;
  return null;
end $$;
drop trigger if exists supplier_payments_pay_dates on public.supplier_payments;
create trigger supplier_payments_pay_dates after insert or update of project_id, planned_manual on public.supplier_payments
  for each row execute function public.supplier_payments_pay_dates_trg();

-- preencher já os pagamentos em aberto
select public.project_pay_dates(id) from public.projects where exists (select 1 from public.supplier_payments s where s.project_id = projects.id and s.status <> 'pago');
