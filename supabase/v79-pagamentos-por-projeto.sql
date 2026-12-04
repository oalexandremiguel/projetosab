-- v79 · Pagamentos ao espaço parceiro por projeto (data). O fundo de reserva fica do lado do parceiro, por isso conta no que se lhe paga.
alter table public.venue_payments add column if not exists project_id uuid references public.projects(id);
create index if not exists venue_payments_project_idx on public.venue_payments(project_id) where deleted_at is null;

create or replace function public.venue_public(p_token uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select venue_public_base(p_token) || jsonb_build_object('brand', v.brand,
    'partner_cash', coalesce((select jsonb_agg(jsonb_build_object('name', c.name, 'date', c.event_date, 'qty', c.qty, 'amount', c.amount)) from venue_partner_cash(v.id) c), '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(jsonb_build_object('date', x.pay_date, 'amount', x.amount, 'description', x.description, 'project', p.name, 'project_date', p.event_date) order by x.pay_date desc, x.created_at desc)
      from venue_payments x left join projects p on p.id = x.project_id where x.venue_series_id = v.id and x.deleted_at is null), '[]'::jsonb))
  from venue_series v where v.share_token = p_token and v.share_enabled and v.deleted_at is null;
$$;
grant execute on function public.venue_public(uuid) to anon, authenticated;
