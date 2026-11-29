-- v52 · Separador "Auditório Bombeiros": espaços parceiros com muitas datas de bilheteira
-- Cada espaço (venue_series) junta vários projetos "Espetáculo com bilheteira" (um por data),
-- com sala e formato (Auditório / Salão Nobre), resumo interno e um link de resumo para o cliente.

create table if not exists public.venue_series (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  client_id uuid references public.clients(id),
  client_name text,
  default_share_pct numeric not null default 20 check (default_share_pct between 0 and 100),
  reserve_pct numeric not null default 10 check (reserve_pct between 0 and 100),
  rooms jsonb not null default '[]'::jsonb, -- [{key, name, location, formats:[{key, name, capacity}]}]
  share_token uuid not null default gen_random_uuid() unique,
  share_enabled boolean not null default false,
  notes text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
comment on table public.venue_series is 'Espaços parceiros com muitas datas de bilheteira (ex.: Auditório dos Bombeiros). Cada data é um projeto do tipo bilheteira.';
comment on column public.venue_series.reserve_pct is 'Percentagem do valor que fica para o cliente que ele guarda como fundo de reserva (alterações, aquisição de material).';

alter table public.venue_series enable row level security;
drop policy if exists venue_series_select on public.venue_series;
create policy venue_series_select on public.venue_series for select using (is_member());
drop policy if exists venue_series_admin on public.venue_series;
create policy venue_series_admin on public.venue_series for all using (is_admin()) with check (is_admin());

alter table public.projects
  add column if not exists venue_series_id uuid references public.venue_series(id),
  add column if not exists venue_room text,
  add column if not exists venue_format text,
  add column if not exists ticket_share_base text check (ticket_share_base is null or ticket_share_base in ('liquido', 'bruto'));
create index if not exists projects_venue_series on public.projects(venue_series_id) where venue_series_id is not null;
comment on column public.projects.venue_series_id is 'Espaço parceiro a que a data pertence (separador próprio, ex.: Auditório Bombeiros).';
comment on column public.projects.venue_room is 'Sala do espaço parceiro (chave de venue_series.rooms, ex.: auditorio, salao).';
comment on column public.projects.venue_format is 'Formato da sala (chave de rooms[].formats, ex.: plateia, jantar).';
comment on column public.projects.ticket_share_base is 'Base da percentagem da Are&Be: liquido (receita sem IVA, por defeito) ou bruto (total das vendas com IVA; o IVA sai da parte do cliente).';

-- Resumo para o cliente (link secreto): datas, bilhetes, participantes e o valor dele em cada data.
-- Mesmas contas do cartão "Vendas de bilhetes" (tkSum / tkClientPart em site/index.html). Não mostra custos da Are&Be.
create or replace function public.venue_public(p_token uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v venue_series; r record; out_dates jsonb := '[]'::jsonb;
  g numeric; f numeric; n numeric; q numeric; vat numeric; sh numeric; fb text; base text; a numeric; cp numeric; cc numeric; tc numeric;
begin
  select * into v from venue_series where share_token = p_token and share_enabled and deleted_at is null;
  if not found then return null; end if;
  for r in select * from projects where venue_series_id = v.id and deleted_at is null and coalesce(status, '') <> 'cancelado' order by event_date nulls last, name loop
    select coalesce(sum(amount), 0), coalesce(sum(fees), 0), coalesce(sum(qty), 0) into g, f, q from project_ticket_sales where project_id = r.id;
    vat := coalesce(r.ticket_vat_rate, 6);
    n := round(g / (1 + vat / 100), 2);
    sh := least(100, greatest(0, coalesce(r.ticket_share_pct, 100)));
    fb := case when r.ticket_fees_by in ('arebe', 'cliente') then r.ticket_fees_by else 'partilhado' end;
    base := coalesce(r.ticket_share_base, 'liquido');
    if sh >= 100 then cp := 0;
    elsif base = 'bruto' then a := round(g * sh / 100, 2); cp := n - a - case when fb = 'arebe' then 0 else f end;
    elsif fb = 'arebe' then cp := n * (100 - sh) / 100;
    elsif fb = 'cliente' then cp := n * (100 - sh) / 100 - f;
    else cp := (n - f) * (100 - sh) / 100;
    end if;
    cp := round(cp, 2);
    select coalesce(sum(cost_total), 0) into cc from budget_items where project_id = r.id and charged_to = 'cliente' and coalesce(excluded, false) = false;
    tc := round(cp - cc, 2);
    out_dates := out_dates || jsonb_build_object(
      'name', r.name, 'date', r.event_date, 'room', r.venue_room, 'format', r.venue_format, 'status', r.status,
      'capacity', r.ticket_capacity, 'qty', q, 'gross', round(g, 2), 'net', n, 'vat', vat,
      'arebe_pct', sh, 'base', base, 'client_part', cp, 'client_costs', round(cc, 2), 'to_client', tc,
      'reserve', case when tc > 0 then round(tc * v.reserve_pct / 100, 2) else 0 end,
      'link', case when r.upload_enabled then r.upload_token end);
  end loop;
  return jsonb_build_object('name', v.name, 'client', v.client_name, 'reserve_pct', v.reserve_pct, 'rooms', v.rooms, 'today', (now() at time zone 'Europe/Lisbon')::date, 'dates', out_dates);
end $$;
revoke all on function public.venue_public(uuid) from public;
grant execute on function public.venue_public(uuid) to anon, authenticated;

-- Dados: cria o Auditório Bombeiros e muda para lá o João Caçoilas e o Cante Novo
do $$
declare v_id uuid; v_cl uuid := '5e213eb8-e8df-48e1-8fd9-9b7d1643aa5b'; v_cn text;
begin
  select name into v_cn from clients where id = v_cl;
  select id into v_id from venue_series where name = 'Auditório Bombeiros' and deleted_at is null limit 1;
  if v_id is null then
    insert into venue_series (name, client_id, client_name, default_share_pct, reserve_pct, rooms)
    values ('Auditório Bombeiros', v_cl, v_cn, 20, 10, jsonb_build_array(
      jsonb_build_object('key', 'auditorio', 'name', 'Auditório', 'location', 'Auditório dos Bombeiros de Pinhal Novo', 'formats', jsonb_build_array(
        jsonb_build_object('key', 'plateia', 'name', 'Plateia sentada', 'capacity', 124))),
      jsonb_build_object('key', 'salao', 'name', 'Salão Nobre', 'location', 'Salão Nobre dos Bombeiros de Pinhal Novo', 'formats', jsonb_build_array(
        jsonb_build_object('key', 'jantar', 'name', 'Jantar / gala (15 mesas de 10)', 'capacity', 150),
        jsonb_build_object('key', 'plateia', 'name', 'Plateia sentada', 'capacity', 400),
        jsonb_build_object('key', 'plateia_pe', 'name', 'Plateia sentada + em pé (por confirmar)', 'capacity', 600),
        jsonb_build_object('key', 'pe', 'name', 'Plateia em pé (por confirmar)', 'capacity', 700)))))
    returning id into v_id;
  end if;
  -- Are&Be fica com 20% do total das vendas (com IVA); IVA, comissões BOL e custos a cargo dos Bombeiros saem da parte deles
  update projects set venue_series_id = v_id, venue_room = 'auditorio', venue_format = 'plateia',
    ticket_share_base = 'bruto', ticket_fees_by = 'cliente', ticket_share_party = v_cn, updated_at = now()
  where id = 'f81967a9-90c1-4fba-9b26-bb599c98aa17';
  update projects set venue_series_id = v_id, venue_room = 'salao', venue_format = 'plateia',
    ticket_share_base = 'bruto', ticket_fees_by = 'cliente', ticket_share_party = v_cn,
    client_id = v_cl, client_name = v_cn, location = coalesce(location, 'Salão Nobre dos Bombeiros de Pinhal Novo'), updated_at = now()
  where id = '9b1e805a-c59d-4d61-a357-b6fa05426c95';
end $$;
