-- v70 · Moloni ON: faturação, recibos, notas de crédito, SAF-T, comissão dos espaços parceiros, faturas vencidas
--       e faturas de fornecedores com leitura por OCR (com ou sem projeto).
-- Tudo só para administradores (os membros não veem dinheiro). Não apaga nem altera dados existentes:
-- só junta tabelas, colunas, funções, crons e alarga três checks (accounting_docs.kind/source, fin_entries.source).
-- A ligação ao Moloni é feita pela Edge Function `moloni` (chave em MOLONI_API_KEY, nos secrets das Edge Functions).

-- ───────────────────────── 1. Configuração ─────────────────────────
create table if not exists public.moloni_config (
  id integer primary key default 1 check (id = 1),
  company_id integer,                              -- empresa no Moloni ON (query `me`/`companies`)
  set_invoice integer,                             -- séries (documentSetId) por tipo de documento
  set_receipt integer,
  set_credit_note integer,
  set_invoice_receipt integer,
  default_product_id integer,                      -- artigo genérico "Serviços" quando a categoria não tem artigo
  default_vat_rate numeric not null default 23,
  default_due_days integer not null default 8,     -- vencimento por omissão (dias após a data da fatura)
  mail_draft_after_issue boolean not null default true,   -- depois de emitir, prepara o rascunho do email ao cliente (Zoho)
  saft_auto boolean not null default true,                -- exporta o SAF-T no dia 1
  commission_auto boolean not null default true,          -- prepara a fatura da comissão dos espaços parceiros no dia 1
  overdue_reminder_days integer not null default 7,       -- de quantos em quantos dias volta a avisar uma fatura vencida
  connected_at timestamptz, last_check timestamptz, last_error text,
  updated_at timestamptz not null default now(), updated_by uuid references auth.users(id)
);
insert into public.moloni_config (id) values (1) on conflict (id) do nothing;

-- Artigos do Moloni por categoria das linhas de orçamento (budget_items.category): IVA certo nos rascunhos
create table if not exists public.moloni_products (
  id uuid primary key default gen_random_uuid(),
  category text not null unique,                   -- igual a budget_items.category ('Som', 'Streaming', …) ou 'Comissão espaço'
  label text,                                      -- descrição que vai na linha da fatura (vazio = descrição da linha)
  moloni_product_id integer,
  vat_rate numeric,                                -- vazio = IVA configurado no artigo do Moloni
  exemption_reason text,                           -- motivo de isenção (código AT, ex.: 'M07'), quando o IVA é 0
  active boolean not null default true,
  updated_at timestamptz not null default now()
);
insert into public.moloni_products (category)
  select distinct category from public.budget_items where coalesce(trim(category), '') <> ''
  on conflict (category) do nothing;
insert into public.moloni_products (category, label) values ('Comissão espaço', 'Comissão sobre bilheteira') on conflict (category) do nothing;

-- Formas de pagamento do Moloni (sincronizadas pela Edge Function; a equipa escolhe ao registar um recebimento)
create table if not exists public.moloni_payment_methods (
  moloni_payment_method_id integer primary key,
  name text not null,
  active boolean not null default true,
  synced_at timestamptz not null default now()
);

-- Clientes ligados ao Moloni (procura sempre por NIF antes de criar)
alter table public.clients add column if not exists moloni_customer_id integer;
alter table public.clients add column if not exists moloni_synced_at timestamptz;
create unique index if not exists clients_moloni_customer_uq on public.clients (moloni_customer_id) where moloni_customer_id is not null;

-- ───────────────────────── 2. Documentos ─────────────────────────
create table if not exists public.moloni_documents (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('fatura','fatura_recibo','recibo','nota_credito')),
  status text not null default 'por_criar'
    check (status in ('por_criar','rascunho','validado','emitido','anulado','descartado','erro')),
  -- por_criar → (Edge Function) rascunho no Moloni → validado (admin deu o ok) → emitido (número + AT)
  source text not null default 'recebimento' check (source in ('recebimento','comissao_espaco','correcao','manual')),
  moloni_document_id bigint unique,
  number text,                                     -- ex.: 'FT A/123'
  doc_date date, due_date date,
  client_id uuid references public.clients(id) on delete set null,
  project_id uuid references public.projects(id) on delete set null,
  venue_series_id uuid references public.venue_series(id) on delete set null,
  period_month text check (period_month is null or period_month ~ '^\d{4}-\d{2}$'),   -- comissão: mês a que respeita
  related_document_id uuid references public.moloni_documents(id) on delete set null, -- NC → fatura corrigida
  net numeric, vat numeric, total numeric,
  paid_amount numeric not null default 0,          -- faturas: soma dos recibos emitidos
  payment_method_id integer, payment_date date,    -- recibos / faturas-recibo
  lines jsonb,                                     -- linhas propostas (para validar antes de emitir)
  payload jsonb,                                   -- dados extra (comissão: vendas e espetáculos; NC: motivo)
  ac_url text,                                     -- link do rascunho/documento no Moloni ON
  pdf_path text,                                   -- PDF guardado no bucket 'contabilidade'
  mail_draft_id text, mailed_at timestamptz,       -- rascunho do email ao cliente (Zoho)
  overdue_notified_at timestamptz,
  error text,
  validated_by uuid references auth.users(id), validated_at timestamptz,
  issued_at timestamptz,
  created_by uuid references auth.users(id) default auth.uid(),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists moloni_documents_status_idx on public.moloni_documents (status);
create index if not exists moloni_documents_project_idx on public.moloni_documents (project_id);
create unique index if not exists moloni_documents_commission_uq on public.moloni_documents (venue_series_id, period_month)
  where source = 'comissao_espaco' and status not in ('descartado','anulado','erro');

-- Ligações documento ↔ recebimentos (uma fatura pode juntar vários recebimentos; um recibo pode liquidar várias faturas)
create table if not exists public.moloni_document_links (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.moloni_documents(id) on delete cascade,
  client_payment_id uuid references public.client_payments(id) on delete set null,
  related_document_id uuid references public.moloni_documents(id) on delete set null,  -- recibo → fatura liquidada
  amount numeric not null default 0,               -- valor com IVA desta ligação
  created_at timestamptz not null default now()
);
create index if not exists moloni_document_links_doc_idx on public.moloni_document_links (document_id);
create index if not exists moloni_document_links_cp_idx on public.moloni_document_links (client_payment_id);

-- Recebimentos: forma de pagamento, valor recebido (pagamentos parciais) e fatura do Moloni
alter table public.client_payments add column if not exists moloni_invoice_id uuid references public.moloni_documents(id) on delete set null;
alter table public.client_payments add column if not exists received_amount numeric not null default 0;
alter table public.client_payments add column if not exists payment_method text;

-- Vendas lançadas a partir do Moloni (comissão dos espaços, sem projeto) e despesas lidas por OCR (sem projeto)
alter table public.fin_entries drop constraint if exists fin_entries_source_check;
alter table public.fin_entries add constraint fin_entries_source_check check (source = any (array['manual','importacao','moloni','ocr']));
alter table public.fin_entries add column if not exists moloni_document_id uuid references public.moloni_documents(id) on delete set null;

-- ───────────────────────── 3. Faturas de fornecedores (upload + OCR) ─────────────────────────
create table if not exists public.supplier_invoices (
  id uuid primary key default gen_random_uuid(),
  status text not null default 'por_ler'
    check (status in ('por_ler','por_rever','associado','ignorado','erro')),
  -- por_ler → (Edge Function OCR) por_rever → admin confirma → associado (pagamento a fornecedor ou despesa)
  source text not null default 'upload' check (source in ('upload','upload_externo','email')),
  file_name text not null,
  path text not null,                              -- bucket privado 'contabilidade', pasta 'fornecedores/AAAA-MM/'
  mime text, size integer,
  ocr jsonb,                                       -- resposta crua da leitura
  confidence numeric,
  supplier_name text, supplier_nif text,
  invoice_number text, atcud text,
  invoice_date date, due_date date,
  amount_net numeric, vat_amount numeric, withholding_amount numeric, total numeric,
  vat_lines jsonb,
  supplier_id uuid references public.suppliers(id) on delete set null,
  project_id uuid references public.projects(id) on delete set null,          -- opcional: pode não ter projeto
  supplier_payment_id uuid references public.supplier_payments(id) on delete set null,
  fin_entry_id uuid references public.fin_entries(id) on delete set null,     -- despesa sem projeto
  expense_category text,                                                       -- categoria da despesa (sem projeto)
  month text generated always as (extract(year from invoice_date)::int::text || '-' || lpad(extract(month from invoice_date)::int::text, 2, '0')) stored,
  notes text, error text,
  reviewed_by uuid references auth.users(id), reviewed_at timestamptz,
  created_by uuid references auth.users(id) default auth.uid(),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists supplier_invoices_status_idx on public.supplier_invoices (status);
create index if not exists supplier_invoices_month_idx on public.supplier_invoices (month);
create unique index if not exists supplier_invoices_dup_uq on public.supplier_invoices (supplier_nif, invoice_number)
  where supplier_nif is not null and invoice_number is not null and status <> 'ignorado';

-- Contabilidade mensal: aceita as faturas de fornecedores e os documentos que vêm do Moloni / OCR
alter table public.accounting_docs drop constraint if exists accounting_docs_kind_check;
alter table public.accounting_docs add constraint accounting_docs_kind_check
  check (kind = any (array['saft','listagem','fatura_emitida','fatura_fornecedor','recibo','extrato','contabilista','efatura','outro']));
alter table public.accounting_docs drop constraint if exists accounting_docs_source_check;
alter table public.accounting_docs add constraint accounting_docs_source_check check (source = any (array['upload','email','moloni','ocr']));
alter table public.accounting_docs add column if not exists supplier_invoice_id uuid references public.supplier_invoices(id) on delete cascade;
alter table public.accounting_docs add column if not exists moloni_document_id uuid references public.moloni_documents(id) on delete set null;
create unique index if not exists accounting_docs_supplier_invoice_uq on public.accounting_docs (supplier_invoice_id) where supplier_invoice_id is not null;
create unique index if not exists accounting_docs_moloni_uq on public.accounting_docs (moloni_document_id, kind) where moloni_document_id is not null;

-- ───────────────────────── 4. RLS (só administradores) ─────────────────────────
do $$ declare t text; begin
  foreach t in array array['moloni_config','moloni_products','moloni_payment_methods','moloni_documents','moloni_document_links','supplier_invoices'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_admin', t);
    execute format('create policy %I on public.%I for all to authenticated using (public.is_admin()) with check (public.is_admin())', t || '_admin', t);
  end loop;
end $$;

drop trigger if exists moloni_config_touch on public.moloni_config;
create trigger moloni_config_touch before update on public.moloni_config for each row execute function public.touch_updated_at();
drop trigger if exists moloni_products_touch on public.moloni_products;
create trigger moloni_products_touch before update on public.moloni_products for each row execute function public.touch_updated_at();
drop trigger if exists moloni_documents_touch on public.moloni_documents;
create trigger moloni_documents_touch before update on public.moloni_documents for each row execute function public.touch_updated_at();
drop trigger if exists supplier_invoices_touch on public.supplier_invoices;
create trigger supplier_invoices_touch before update on public.supplier_invoices for each row execute function public.touch_updated_at();

-- ───────────────────────── 5. Chamar a Edge Function a partir do SQL ─────────────────────────
-- Chave interna (não é a chave do Moloni): a Edge Function só aceita pedidos do cron com ela, ou de um administrador com sessão.
insert into public.app_secrets (name, value)
  select 'moloni_internal_key', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
  where not exists (select 1 from public.app_secrets where name = 'moloni_internal_key');

create or replace function public.moloni_call(body jsonb)
returns bigint language plpgsql security definer set search_path = public, net as $$
declare k text;
begin
  select value into k from public.app_secrets where name = 'moloni_internal_key';
  if k is null then raise exception 'moloni_internal_key em falta'; end if;
  return net.http_post(url := 'https://frnpnrfmcifsicvggkoz.supabase.co/functions/v1/moloni',
    body := body || jsonb_build_object('key', k),
    headers := '{"Content-Type":"application/json"}'::jsonb, timeout_milliseconds := 120000);
end $$;
revoke all on function public.moloni_call(jsonb) from public, anon, authenticated;

-- ───────────────────────── 6. Depois de emitir: atualizar recebimentos, faturas, Financeiro ─────────────────────────
-- Chamada pela Edge Function (service role) quando o Moloni confirma a emissão de um documento.
create or replace function public.moloni_apply_issued(p_doc uuid)
returns void language plpgsql security definer set search_path = public as $$
declare d public.moloni_documents; l record; inv public.moloni_documents;
begin
  select * into d from public.moloni_documents where id = p_doc;
  if d.id is null or d.status <> 'emitido' then raise exception 'documento % não está emitido', p_doc; end if;

  if d.kind in ('fatura','fatura_recibo') then
    for l in select * from public.moloni_document_links where document_id = d.id and client_payment_id is not null loop
      update public.client_payments cp set
        moloni_invoice_id = d.id,
        invoice_number = d.number,
        invoice_date = d.doc_date,
        due_date = coalesce(d.due_date, cp.due_date),
        status = case when d.kind = 'fatura_recibo' then 'recebido' when cp.status = 'recebido' then 'recebido' else 'faturado' end,
        received_amount = case when d.kind = 'fatura_recibo' then coalesce(cp.total, l.amount) else cp.received_amount end,
        received_at = case when d.kind = 'fatura_recibo' then coalesce(d.payment_date, d.doc_date) else cp.received_at end,
        payment_method = case when d.kind = 'fatura_recibo'
          then (select name from public.moloni_payment_methods where moloni_payment_method_id = d.payment_method_id) else cp.payment_method end
      where cp.id = l.client_payment_id;
    end loop;
    if d.kind = 'fatura_recibo' then update public.moloni_documents set paid_amount = coalesce(total, 0) where id = d.id; end if;
    -- comissão de espaço parceiro (sem projeto): entra nas vendas do Financeiro
    if d.source = 'comissao_espaco' and not exists (select 1 from public.fin_entries where moloni_document_id = d.id) then
      insert into public.fin_entries (kind, entry_date, description, party, category, amount_net, vat_rate, vat_amount, total,
                                      invoice_number, source, paid, due_date, moloni_document_id, created_by)
      values ('venda', d.doc_date, 'Comissão de bilheteira ' || coalesce(d.period_month, ''),
              (select name from public.clients where id = d.client_id), 'Comissão espaço',
              coalesce(d.net, 0), case when coalesce(d.net, 0) > 0 then round(coalesce(d.vat, 0) / d.net * 100, 2) else 0 end,
              coalesce(d.vat, 0), coalesce(d.total, 0), d.number, 'moloni', d.kind = 'fatura_recibo', d.due_date, d.id, d.created_by);
    end if;

  elsif d.kind = 'recibo' then
    for l in select * from public.moloni_document_links where document_id = d.id loop
      if l.related_document_id is not null then
        update public.moloni_documents set paid_amount = paid_amount + l.amount where id = l.related_document_id;
        update public.fin_entries set paid = true
          where moloni_document_id = l.related_document_id
            and (select paid_amount >= coalesce(total, 0) - 0.01 from public.moloni_documents where id = l.related_document_id);
      end if;
      if l.client_payment_id is not null then
        update public.client_payments cp set
          received_amount = cp.received_amount + l.amount,
          received_at = coalesce(d.payment_date, d.doc_date),
          payment_method = (select name from public.moloni_payment_methods where moloni_payment_method_id = d.payment_method_id),
          status = case when cp.received_amount + l.amount >= coalesce(cp.total, 0) - 0.01 then 'recebido' else cp.status end
        where cp.id = l.client_payment_id;
      end if;
    end loop;

  elsif d.kind = 'nota_credito' then
    -- a fatura corrigida fica anulada na plataforma e os recebimentos voltam a "por faturar" (para a fatura nova)
    if d.related_document_id is not null then
      select * into inv from public.moloni_documents where id = d.related_document_id;
      if coalesce(d.total, 0) >= coalesce(inv.total, 0) - 0.01 then
        update public.moloni_documents set status = 'anulado' where id = inv.id;
        update public.client_payments set status = 'por_faturar', invoice_number = null, invoice_date = null, moloni_invoice_id = null
          where moloni_invoice_id = inv.id and status <> 'recebido';
        update public.fin_entries set notes = coalesce(notes || ' · ', '') || 'Anulada pela ' || d.number
          where moloni_document_id = inv.id;
      end if;
    end if;
  end if;
end $$;
revoke all on function public.moloni_apply_issued(uuid) from public, anon, authenticated;

-- Resumo de faturação por projeto (para o cartão do projeto e para o Financeiro)
create or replace view public.project_billing with (security_invoker = true) as
select p.id as project_id,
       count(cp.id) as payments,
       coalesce(sum(cp.total), 0) as total,
       coalesce(sum(cp.total) filter (where cp.status in ('faturado','recebido')), 0) as invoiced,
       coalesce(sum(case when cp.status = 'recebido' then cp.total else cp.received_amount end), 0) as received,
       coalesce(sum(cp.total) filter (where cp.status = 'por_faturar'), 0) as to_invoice,
       count(*) filter (where cp.status = 'faturado' and cp.due_date < current_date) as overdue,
       case when count(cp.id) = 0 then 'sem_recebimentos'
            when bool_and(cp.status = 'recebido') then 'recebido'
            when bool_and(cp.status in ('faturado','recebido')) then 'faturado'
            when bool_or(cp.status in ('faturado','recebido')) then 'parcial'
            else 'por_faturar' end as billing_status
from public.projects p
left join public.client_payments cp on cp.project_id = p.id
where p.deleted_at is null
group by p.id;

-- ───────────────────────── 7. SAF-T no dia 1 ─────────────────────────
create or replace function public.moloni_request_saft(p_month text default to_char(now() - interval '1 month', 'YYYY-MM'))
returns bigint language plpgsql security definer set search_path = public as $$
begin
  if not coalesce((select saft_auto from public.moloni_config where id = 1), false) then return null; end if;
  insert into public.accounting_months (month) values (p_month) on conflict (month) do nothing;
  return public.moloni_call(jsonb_build_object('action', 'saft_export', 'month', p_month));
end $$;
revoke all on function public.moloni_request_saft(text) from public, anon, authenticated;

-- ───────────────────────── 8. Comissão dos espaços parceiros (dia 1, rascunho para validar) ─────────────────────────
create or replace function public.moloni_commission_drafts(p_month text default to_char(now() - interval '1 month', 'YYYY-MM'))
returns integer language plpgsql security definer set search_path = public as $$
declare v record; n integer := 0;
begin
  if not coalesce((select commission_auto from public.moloni_config where id = 1), false) then return 0; end if;
  for v in
    select vs.id, vs.client_id, vs.default_share_pct,
           sum(s.amount) as gross,
           round(sum(s.amount * coalesce(p.ticket_share_pct, vs.default_share_pct, 0) / 100), 2) as commission,
           jsonb_agg(distinct jsonb_build_object('project_id', p.id, 'name', p.name, 'date', p.event_date)) as shows
    from public.venue_series vs
    join public.projects p on p.venue_series_id = vs.id and p.deleted_at is null and coalesce(p.status, '') not in ('Cancelado','cancelado')
    join public.project_ticket_sales s on s.project_id = p.id
    where vs.deleted_at is null and vs.client_id is not null
      and to_char(p.event_date, 'YYYY-MM') = p_month
    group by vs.id, vs.client_id, vs.default_share_pct
    having sum(s.amount) > 0
  loop
    insert into public.moloni_documents (kind, status, source, client_id, venue_series_id, period_month, total, lines, payload, created_by)
    values ('fatura', 'por_criar', 'comissao_espaco', v.client_id, v.id, p_month, v.commission,
            jsonb_build_array(jsonb_build_object('category', 'Comissão espaço',
              'description', 'Comissão sobre bilheteira (' || p_month || ')', 'qty', 1, 'total_with_vat', v.commission)),
            jsonb_build_object('gross_sales', v.gross, 'share_pct', v.default_share_pct, 'shows', v.shows,
              'note', 'Valor = % sobre o total das vendas com IVA. Confirmar na validação se o valor da fatura é com ou sem IVA.'),
            null)
    on conflict do nothing;
    if found then n := n + 1; end if;
  end loop;
  if n > 0 then perform public.moloni_call(jsonb_build_object('action', 'process_queue')); end if;
  return n;
end $$;
revoke all on function public.moloni_commission_drafts(text) from public, anon, authenticated;

-- ───────────────────────── 9. Faturas vencidas (diário) ─────────────────────────
create or replace function public.moloni_overdue_tick()
returns integer language plpgsql security definer set search_path = public as $$
declare d record; n integer := 0; owner uuid; every integer;
begin
  select coalesce(overdue_reminder_days, 7) into every from public.moloni_config where id = 1;
  for d in
    select md.*, c.name as client_name, p.name as project_name
    from public.moloni_documents md
    left join public.clients c on c.id = md.client_id
    left join public.projects p on p.id = md.project_id
    where md.kind = 'fatura' and md.status = 'emitido'
      and md.due_date < current_date
      and md.paid_amount < coalesce(md.total, 0) - 0.01
      and (md.overdue_notified_at is null or md.overdue_notified_at < now() - make_interval(days => every))
  loop
    select owner_id into owner from public.projects where id = d.project_id;
    insert into public.tasks (project_id, title, description, assignee_id, due_date, priority, status, assign_all)
    values (d.project_id,
            'Fatura vencida: ' || coalesce(d.number, '') || ' · ' || coalesce(d.client_name, ''),
            'Venceu a ' || to_char(d.due_date, 'DD/MM/YYYY') || '. Em falta: ' || to_char(coalesce(d.total, 0) - d.paid_amount, 'FM999G990D00') || ' €'
              || coalesce(' · Projeto: ' || d.project_name, '') || '. Contactar o cliente e registar o pagamento quando entrar.',
            owner, current_date, 'alta', 'por_fazer', owner is null);
    insert into public.notifications (user_id, kind, title, body, url)
    select pr.id, 'fatura_vencida', 'Fatura vencida: ' || coalesce(d.number, ''),
           coalesce(d.client_name, '') || ' · ' || to_char(coalesce(d.total, 0) - d.paid_amount, 'FM999G990D00') || ' € em falta',
           case when d.project_id is not null then '#/projeto/' || d.project_id else '#/financeiro' end
    from public.profiles pr where pr.status = 'ativo' and pr.role = 'admin';
    update public.moloni_documents set overdue_notified_at = now() where id = d.id;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.moloni_overdue_tick() from public, anon, authenticated;

-- ───────────────────────── 10. Faturas de fornecedores: associar e enviar para a contabilidade ─────────────────────────
-- Depois de revista, a fatura vai para: (a) um pagamento a fornecedor existente, (b) um pagamento novo no projeto,
-- ou (c) uma despesa sem projeto no Financeiro. Corre com as permissões de quem chama (administrador).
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
    -- IVA, retenção e total de supplier_payments são colunas calculadas: só se passam a base e as taxas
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
      insert into public.fin_entries (kind, entry_date, description, party, category, amount_net, vat_rate, vat_amount,
                                      withholding_amount, total, invoice_number, notes, source, paid, due_date, supplier_id, vat_lines)
      values ('despesa', si.invoice_date, coalesce(si.supplier_name, 'Fatura de fornecedor') || ' ' || si.invoice_number,
              si.supplier_name, coalesce(si.expense_category, 'Outros'), coalesce(si.amount_net, 0),
              case when coalesce(si.amount_net, 0) > 0 then round(coalesce(si.vat_amount, 0) / si.amount_net * 100, 2) else 0 end,
              coalesce(si.vat_amount, 0), coalesce(si.withholding_amount, 0), coalesce(si.total, 0),
              si.invoice_number, si.notes, 'ocr', false, si.due_date, si.supplier_id, si.vat_lines)
      returning id into fe_id;
      update public.supplier_invoices set fin_entry_id = fe_id where id = si.id;
    end if;
  end if;

  update public.supplier_invoices set status = 'associado', reviewed_by = auth.uid(), reviewed_at = now(), error = null where id = si.id;
end $$;
revoke all on function public.supplier_invoice_apply(uuid) from public, anon;
grant execute on function public.supplier_invoice_apply(uuid) to authenticated;

-- Cada fatura de fornecedor associada entra sozinha nos documentos do mês para a contabilista
create or replace function public.supplier_invoices_accounting_trg()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'associado' and new.month is not null then
    insert into public.accounting_months (month) values (new.month) on conflict (month) do nothing;
    insert into public.accounting_docs (month, kind, name, path, size, source, supplier_invoice_id, meta, created_by)
    values (new.month, 'fatura_fornecedor',
            coalesce(new.supplier_name, 'Fornecedor') || ' ' || coalesce(new.invoice_number, '') || ' - ' || new.file_name,
            new.path, new.size, 'ocr', new.id,
            jsonb_build_object('nif', new.supplier_nif, 'total', new.total, 'date', new.invoice_date, 'project_id', new.project_id),
            new.reviewed_by)
    on conflict (supplier_invoice_id) where supplier_invoice_id is not null
    do update set month = excluded.month, name = excluded.name, meta = excluded.meta;
  elsif new.status = 'ignorado' then
    update public.accounting_docs set attach = false where supplier_invoice_id = new.id;  -- deixa de ir em anexo; nada é apagado
  end if;
  return new;
end $$;
drop trigger if exists supplier_invoices_accounting on public.supplier_invoices;
create trigger supplier_invoices_accounting after insert or update of status, invoice_date, invoice_number, supplier_name
  on public.supplier_invoices for each row execute function public.supplier_invoices_accounting_trg();

-- ───────────────────────── 11. Crons ─────────────────────────
do $$ begin
  perform cron.unschedule(jobname) from cron.job where jobname in ('moloni-saft-monthly','moloni-commission-monthly','moloni-overdue-daily','moloni-sync-daily');
end $$;
select cron.schedule('moloni-saft-monthly',       '37 6 1 * *', $c$select public.moloni_request_saft()$c$);
select cron.schedule('moloni-commission-monthly', '47 6 1 * *', $c$select public.moloni_commission_drafts()$c$);
select cron.schedule('moloni-overdue-daily',      '27 8 * * *', $c$select public.moloni_overdue_tick()$c$);
-- estado dos documentos no Moloni (pagamentos feitos fora da plataforma, anulações), formas de pagamento e OCR em fila
select cron.schedule('moloni-sync-daily',         '53 5 * * *', $c$select public.moloni_call('{"action":"sync"}'::jsonb)$c$);
