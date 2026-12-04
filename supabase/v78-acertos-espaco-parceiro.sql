-- v78 · Acertos com o espaço parceiro (ex.: Bombeiros)
-- Saldo por receber = (para vocês − reserva) de cada data − bilhetes físicos vendidos pelo parceiro (o dinheiro já ficou com eles) − pagamentos da Are&Be.
-- Bilhetes físicos = vendas com canal que contém "parceiro" (ex.: "BOL · Bilhetes físicos (parceiro)").
create table if not exists public.venue_payments (
  id uuid primary key default gen_random_uuid(),
  venue_series_id uuid not null references public.venue_series(id),
  pay_date date not null default current_date,
  amount numeric(12,2) not null check (amount > 0),
  description text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists venue_payments_series_idx on public.venue_payments(venue_series_id) where deleted_at is null;
alter table public.venue_payments enable row level security;
drop policy if exists venue_payments_admin on public.venue_payments;
create policy venue_payments_admin on public.venue_payments for all using (is_admin()) with check (is_admin());

-- valor dos bilhetes físicos vendidos pelo parceiro, por data
create or replace function public.venue_partner_cash(p_series uuid)
returns table (project_id uuid, name text, event_date date, qty numeric, amount numeric)
language sql stable security definer set search_path = public as $$
  select p.id, p.name, p.event_date, coalesce(sum(s.qty), 0), round(coalesce(sum(s.amount), 0), 2)
  from projects p join project_ticket_sales s on s.project_id = p.id
  where p.venue_series_id = p_series and p.deleted_at is null and coalesce(p.status, '') not in ('cancelado', 'em_analise')
    and s.channel ilike '%parceiro%'
  group by p.id, p.name, p.event_date having coalesce(sum(s.amount), 0) <> 0
  order by p.event_date;
$$;
revoke all on function public.venue_partner_cash(uuid) from public, anon;
grant execute on function public.venue_partner_cash(uuid) to authenticated;

create or replace function public.venue_public(p_token uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select venue_public_base(p_token) || jsonb_build_object('brand', v.brand,
    'partner_cash', coalesce((select jsonb_agg(jsonb_build_object('name', c.name, 'date', c.event_date, 'qty', c.qty, 'amount', c.amount)) from venue_partner_cash(v.id) c), '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(jsonb_build_object('date', x.pay_date, 'amount', x.amount, 'description', x.description) order by x.pay_date desc, x.created_at desc)
      from venue_payments x where x.venue_series_id = v.id and x.deleted_at is null), '[]'::jsonb))
  from venue_series v where v.share_token = p_token and v.share_enabled and v.deleted_at is null;
$$;
grant execute on function public.venue_public(uuid) to anon, authenticated;
