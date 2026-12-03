-- v67 · Contabilidade mensal (Financeiro): envio do SAF-T e documentos à contabilista + conferência com o e-Fatura
-- Só administradores. Não toca em dados existentes.

create table if not exists public.accounting_months (
  month text primary key check (month ~ '^\d{4}-\d{2}$'),            -- 'AAAA-MM' (mês a que respeitam os documentos)
  status text not null default 'por_preparar' check (status in ('por_preparar','rascunho','enviado','conferido')),
  fields jsonb not null default '{}'::jsonb,                          -- valores do email (contagens, links, notas) editados à mão
  mail_to text, mail_cc text, subject text, body text,
  sent_at timestamptz, sent_message_id text,                          -- email enviado à contabilista (detetado na caixa ou marcado à mão)
  reply_message_id text, reply_at timestamptz, reply_subject text,    -- resposta "Contabilidade_<Mês>" da contabilista
  check_result jsonb, checked_at timestamptz,                         -- confronto com o e-Fatura
  last_scan timestamptz,
  updated_at timestamptz not null default now(), updated_by uuid references auth.users(id)
);

create table if not exists public.accounting_docs (
  id uuid primary key default gen_random_uuid(),
  month text not null references public.accounting_months(month) on delete cascade,
  kind text not null check (kind in ('saft','listagem','fatura_emitida','extrato','contabilista','efatura','outro')),
  name text not null,
  path text not null,                                                  -- caminho no bucket privado 'contabilidade'
  size integer,
  source text not null default 'upload' check (source in ('upload','email')),
  message_id text, mail_subject text, mail_from text, mail_at timestamptz,
  attach boolean not null default true,                                -- vai em anexo no email à contabilista
  meta jsonb,                                                          -- resumo do SAF-T (período, n.º de faturas, NC, totais)
  created_at timestamptz not null default now(), created_by uuid references auth.users(id)
);
create unique index if not exists accounting_docs_mail_uq on public.accounting_docs (month, message_id, name) where message_id is not null;
create index if not exists accounting_docs_month_idx on public.accounting_docs (month);

alter table public.accounting_months enable row level security;
alter table public.accounting_docs enable row level security;
drop policy if exists accounting_months_admin on public.accounting_months;
create policy accounting_months_admin on public.accounting_months for all to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists accounting_docs_admin on public.accounting_docs;
create policy accounting_docs_admin on public.accounting_docs for all to authenticated using (public.is_admin()) with check (public.is_admin());

insert into storage.buckets (id, name, public) values ('contabilidade', 'contabilidade', false) on conflict (id) do nothing;
drop policy if exists contabilidade_files_admin on storage.objects;
create policy contabilidade_files_admin on storage.objects for all to authenticated
  using (bucket_id = 'contabilidade' and public.is_admin()) with check (bucket_id = 'contabilidade' and public.is_admin());
