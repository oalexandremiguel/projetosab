-- v75 · Faturas de fornecedores confirmadas (com ou sem projeto) entram nos documentos do mês e seguem em anexo no 2.º email
-- à contabilista. A despesa sem projeto não se duplica com a que veio do e-Fatura (mesmo n.º de fatura e NIF).

-- 1. Despesa sem projeto: reaproveita a do e-Fatura se já existir
create or replace function public.supplier_invoice_apply(p_id uuid)
returns void language plpgsql security invoker set search_path = public as $$
declare si public.supplier_invoices; sp_id uuid; fe_id uuid; url text;
begin
  if not public.is_admin() then raise exception 'só administradores'; end if;
  select * into si from public.supplier_invoices where id = p_id for update;
  if si.id is null then raise exception 'fatura não encontrada'; end if;
  if coalesce(trim(si.invoice_number), '') = '' or si.invoice_date is null then raise exception 'falta o número ou a data da fatura'; end if;
  url := 'contabilidade:' || si.path;

  if si.supplier_payment_id is not null then
    update public.supplier_payments set invoice_number = si.invoice_number, invoice_date = si.invoice_date,
      due_date = coalesce(si.due_date, due_date), invoice_url = coalesce(invoice_url, url),
      status = case when status in ('pedir_fatura','aguardar_fatura') then 'a_pagamento' else status end
    where id = si.supplier_payment_id;
  elsif si.project_id is not null then
    if si.supplier_id is null then raise exception 'escolhe o fornecedor para criar o pagamento no projeto'; end if;
    insert into public.supplier_payments (supplier_id, project_id, description, amount_net, vat_rate, withholding_rate,
                                          status, invoice_number, invoice_date, invoice_url, due_date, created_by)
    values (si.supplier_id, si.project_id, coalesce(si.supplier_name, 'Fatura') || ' ' || si.invoice_number,
            coalesce(si.amount_net, 0),
            case when coalesce(si.amount_net, 0) > 0 then round(coalesce(si.vat_amount, 0) / si.amount_net * 100, 2) else 0 end,
            case when coalesce(si.amount_net, 0) > 0 then round(coalesce(si.withholding_amount, 0) / si.amount_net * 100, 2) else 0 end,
            'a_pagamento', si.invoice_number, si.invoice_date, url, si.due_date, auth.uid())
    returning id into sp_id;
    update public.supplier_invoices set supplier_payment_id = sp_id where id = si.id;
  else
    if si.fin_entry_id is null then
      select id into fe_id from public.fin_entries
       where kind = 'despesa'
         and upper(replace(coalesce(invoice_number, ''), ' ', '')) = upper(replace(si.invoice_number, ' ', ''))
         and (si.supplier_nif is null or coalesce(notes, '') like '%NIF ' || si.supplier_nif || '%')
       order by created_at limit 1;
      if fe_id is not null then
        update public.fin_entries set category = coalesce(category, si.expense_category), supplier_id = coalesce(supplier_id, si.supplier_id) where id = fe_id;
      else
        insert into public.fin_entries (kind, entry_date, description, party, category, amount_net, vat_rate, vat_amount,
                                        withholding_amount, total, invoice_number, notes, source, paid, due_date, supplier_id, vat_lines)
        values ('despesa', si.invoice_date, coalesce(si.supplier_name, 'Fatura de fornecedor') || ' ' || si.invoice_number,
                si.supplier_name, coalesce(si.expense_category, 'Outros'), coalesce(si.amount_net, 0),
                case when coalesce(si.amount_net, 0) > 0 then round(coalesce(si.vat_amount, 0) / si.amount_net * 100, 2) else 0 end,
                coalesce(si.vat_amount, 0), coalesce(si.withholding_amount, 0), coalesce(si.total, 0),
                si.invoice_number, concat_ws(' · ', nullif(si.notes, ''), case when si.supplier_nif is not null then 'NIF ' || si.supplier_nif end),
                'ocr', false, si.due_date, si.supplier_id, si.vat_lines)
        returning id into fe_id;
      end if;
      update public.supplier_invoices set fin_entry_id = fe_id where id = si.id;
    end if;
  end if;

  update public.supplier_invoices set status = 'associado', reviewed_by = auth.uid(), reviewed_at = now(), error = null where id = si.id;
end $$;
revoke all on function public.supplier_invoice_apply(uuid) from public, anon;
grant execute on function public.supplier_invoice_apply(uuid) to authenticated;

-- 2. Fatura confirmada → documento do mês (vai em anexo no 2.º email)
create or replace function public.supplier_invoice_to_docs()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'associado' and new.month is not null then
    insert into public.accounting_months (month) values (new.month) on conflict (month) do nothing;
    insert into public.accounting_docs (month, kind, name, path, size, source, attach, supplier_invoice_id)
    values (new.month, 'fatura_fornecedor', regexp_replace(new.path, '^.*/', ''), new.path, new.size, 'ocr', true, new.id)
    on conflict (supplier_invoice_id) where supplier_invoice_id is not null
      do update set month = excluded.month, name = excluded.name, path = excluded.path, size = excluded.size;
  elsif new.status = 'ignorado' then
    delete from public.accounting_docs where supplier_invoice_id = new.id;
  end if;
  return new;
end $$;
drop trigger if exists supplier_invoice_to_docs on public.supplier_invoices;
create trigger supplier_invoice_to_docs after insert or update of status, path, invoice_date on public.supplier_invoices
  for each row execute function public.supplier_invoice_to_docs();

-- 3. As que já estavam confirmadas
update public.supplier_invoices set path = path where status = 'associado';
