-- v71 · Moloni: série e artigo por área de negócio; área "Outro" passa a "Eventos"
-- Séries do Moloni ON (empresa 3416): 26A (4012) Artistas · 26AB (4011) Comunicação e criadores · 26AV (4014) Audiovisuais · 26E (4013) Eventos.
-- Todos os tipos de documento (fatura, recibo, nota de crédito, fatura-recibo) de um projeto usam a série da área do projeto.
-- Nada é apagado: os valores antigos ficam em data_change_log.

-- Histórico de alterações em massa a dados reais (para poder repor)
create table if not exists public.data_change_log (
  id bigserial primary key,
  migration text not null,
  table_name text not null,
  row_id text not null,
  column_name text not null,
  old_value text,
  new_value text,
  changed_at timestamptz not null default now()
);
alter table public.data_change_log enable row level security;
drop policy if exists data_change_log_admin on public.data_change_log;
create policy data_change_log_admin on public.data_change_log for select to authenticated using (public.is_admin());

-- 1. Área de negócio "Outro" → "Eventos" (projetos e oportunidades)
alter table public.projects drop constraint if exists projects_business_line_check;
alter table public.deals drop constraint if exists deals_business_line_check;
insert into public.data_change_log (migration, table_name, row_id, column_name, old_value, new_value)
  select 'v71', 'projects', id::text, 'business_line', business_line, 'Eventos' from public.projects where business_line = 'Outro';
insert into public.data_change_log (migration, table_name, row_id, column_name, old_value, new_value)
  select 'v71', 'deals', id::text, 'business_line', business_line, 'Eventos' from public.deals where business_line = 'Outro';
update public.projects set business_line = 'Eventos' where business_line = 'Outro';
update public.deals set business_line = 'Eventos' where business_line = 'Outro';
alter table public.projects add constraint projects_business_line_check
  check (business_line = any (array['Audiovisual','Comunicação Digital','Agenciamento de Artistas','Eventos']));
alter table public.deals add constraint deals_business_line_check
  check (business_line = any (array['Audiovisual','Comunicação Digital','Agenciamento de Artistas','Eventos']));

-- 2. Série e artigo do Moloni por área de negócio
create table if not exists public.moloni_lines (
  business_line text primary key,                 -- igual a projects.business_line / deals.business_line
  label text not null,                            -- nome do serviço
  document_set_id integer not null,               -- série do Moloni para todos os documentos desta área
  document_set_name text,
  moloni_product_id integer,                      -- artigo usado nas linhas da fatura (vazio = escolher no rascunho)
  vat_rate numeric not null default 23,
  exemption_reason text,
  updated_at timestamptz not null default now()
);
insert into public.moloni_lines (business_line, label, document_set_id, document_set_name, moloni_product_id) values
  ('Audiovisual',              'Audiovisual',            4014, '26AV', 218070),   -- artigo AV001 "Serviço de Audiovisuais"
  ('Comunicação Digital',      'Comunicação (Digital)',  4011, '26AB', null),
  ('Agenciamento de Artistas', 'Artistas',               4012, '26A',  null),
  ('Eventos',                  'Produção de Eventos',    4013, '26E',  null)
on conflict (business_line) do update set label = excluded.label, document_set_id = excluded.document_set_id,
  document_set_name = excluded.document_set_name, moloni_product_id = coalesce(public.moloni_lines.moloni_product_id, excluded.moloni_product_id);
alter table public.moloni_lines enable row level security;
drop policy if exists moloni_lines_admin on public.moloni_lines;
create policy moloni_lines_admin on public.moloni_lines for all to authenticated using (public.is_admin()) with check (public.is_admin());
drop trigger if exists moloni_lines_touch on public.moloni_lines;
create trigger moloni_lines_touch before update on public.moloni_lines for each row execute function public.touch_updated_at();

-- 3. moloni_products deixa de ser por categoria de custo (as categorias de orçamento são de fornecedores):
--    ficam inativas e só se mantém o artigo especial "Comissão espaço" (fatura da comissão de bilheteira, série de Eventos)
alter table public.moloni_products add column if not exists business_line text references public.moloni_lines(business_line) on update cascade;
update public.moloni_products set active = false where category <> 'Comissão espaço';
update public.moloni_products set business_line = 'Eventos' where category = 'Comissão espaço';

-- 4. Documentos: série usada e área de negócio (para os recibos e notas de crédito seguirem a mesma série da fatura)
alter table public.moloni_documents add column if not exists business_line text;
alter table public.moloni_documents add column if not exists document_set_id integer;

-- A comissão dos espaços parceiros passa a sair já com a área "Eventos"
create or replace function public.moloni_commission_drafts(p_month text default to_char(now() - interval '1 month', 'YYYY-MM'))
returns integer language plpgsql security definer set search_path = public as $$
declare v record; n integer := 0;
begin
  if not coalesce((select commission_auto from public.moloni_config where id = 1), false) then return 0; end if;
  for v in
    select vs.id, vs.client_id, vs.default_share_pct, sum(s.amount) as gross,
           round(sum(s.amount * coalesce(p.ticket_share_pct, vs.default_share_pct, 0) / 100), 2) as commission,
           jsonb_agg(distinct jsonb_build_object('project_id', p.id, 'name', p.name, 'date', p.event_date)) as shows
    from public.venue_series vs
    join public.projects p on p.venue_series_id = vs.id and p.deleted_at is null and coalesce(p.status, '') not in ('Cancelado','cancelado')
    join public.project_ticket_sales s on s.project_id = p.id
    where vs.deleted_at is null and vs.client_id is not null and to_char(p.event_date, 'YYYY-MM') = p_month
    group by vs.id, vs.client_id, vs.default_share_pct having sum(s.amount) > 0
  loop
    insert into public.moloni_documents (kind, status, source, client_id, venue_series_id, period_month, total, lines, payload,
                                         business_line, document_set_id, created_by)
    values ('fatura', 'por_criar', 'comissao_espaco', v.client_id, v.id, p_month, v.commission,
            jsonb_build_array(jsonb_build_object('category', 'Comissão espaço', 'description', 'Comissão sobre bilheteira (' || p_month || ')', 'qty', 1, 'total_with_vat', v.commission)),
            jsonb_build_object('gross_sales', v.gross, 'share_pct', v.default_share_pct, 'shows', v.shows, 'note', 'Valor = % sobre o total das vendas com IVA. Confirmar na validação se o valor da fatura é com ou sem IVA.'),
            'Eventos', (select document_set_id from public.moloni_lines where business_line = 'Eventos'), null)
    on conflict do nothing;
    if found then n := n + 1; end if;
  end loop;
  if n > 0 then perform public.moloni_call(jsonb_build_object('action', 'process_queue')); end if;
  return n;
end $$;
revoke all on function public.moloni_commission_drafts(text) from public, anon, authenticated;
