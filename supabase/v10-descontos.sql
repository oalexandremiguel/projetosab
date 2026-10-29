-- v10 · Descontos ao cliente nos orçamentos (oportunidades e projetos) e nas propostas
-- Aditivo: colunas novas, todas opcionais. Sem desconto, tudo funciona como antes.

alter table public.deals    add column if not exists budget_discount_type text check (budget_discount_type in ('pct', 'eur')),
                            add column if not exists budget_discount_value numeric,
                            add column if not exists budget_discount_label text;
alter table public.projects add column if not exists budget_discount_type text check (budget_discount_type in ('pct', 'eur')),
                            add column if not exists budget_discount_value numeric,
                            add column if not exists budget_discount_label text;
-- gross = valor antes do desconto; net continua a ser o valor final sem IVA
alter table public.proposals add column if not exists gross numeric,
                             add column if not exists discount_type text check (discount_type in ('pct', 'eur')),
                             add column if not exists discount_value numeric,
                             add column if not exists discount_label text,
                             add column if not exists discount_amount numeric;

-- Adjudicação: o projeto herda o valor antes do desconto e o desconto da última proposta (ou da oportunidade)
create or replace function public.deals_stage_flow() returns trigger language plpgsql set search_path to public as $function$
declare v_project uuid; v_net numeric; v_vat numeric; v_gross numeric; v_dt text; v_dv numeric; v_dl text; v_has boolean := false;
begin
  if tg_op = 'INSERT' or new.stage is distinct from old.stage then
    new.stage_changed_at := now();
  end if;
  if new.stage = 'adjudicado' and new.project_id is null
     and ((tg_op = 'INSERT' and new.won_at is null) or (tg_op = 'UPDATE' and old.stage is distinct from 'adjudicado')) then
    if tg_op = 'UPDATE' then
      select net, vat_rate, gross, discount_type, discount_value, discount_label, true into v_net, v_vat, v_gross, v_dt, v_dv, v_dl, v_has
        from public.proposals where deal_id = new.id order by created_at desc limit 1;
    end if;
    if not coalesce(v_has, false) then v_dt := new.budget_discount_type; v_dv := new.budget_discount_value; v_dl := new.budget_discount_label; end if;
    insert into public.projects (name, client_id, client_name, contact_id, client_contact, client_email, client_phone,
                                 business_line, status, owner_id, owner_all, event_date, location, bigin_url, notes,
                                 budget_client_price, budget_vat_rate, budget_margin_pct, budget_safety_pct, budget_margin_mode, client_lines,
                                 budget_discount_type, budget_discount_value, budget_discount_label)
    values (new.name, new.client_id, coalesce(new.client_name,''), new.contact_id, new.client_contact, new.client_email, new.client_phone,
            new.business_line, 'preparacao', new.owner_id, new.owner_all, new.event_date, new.location, new.bigin_url,
            nullif(concat_ws(E'\n', new.notes,
              case when new.value_estimate is not null then 'Valor estimado no CRM: ' || translate(to_char(new.value_estimate, 'FM999,999,990.00'), ',.', '.,') || ' € s/ IVA' end), ''),
            case when v_dt is not null then coalesce(v_gross, new.budget_client_price) else coalesce(v_net, new.budget_client_price) end,
            coalesce(v_vat, new.budget_vat_rate, 23), new.budget_margin_pct, coalesce(new.budget_safety_pct, 0), coalesce(new.budget_margin_mode, 'venda'),
            coalesce(new.client_lines, '[]'::jsonb), v_dt, v_dv, v_dl)
    returning id into v_project;
    new.project_id := v_project;
    new.won_at := coalesce(new.won_at, now());
    if tg_op = 'UPDATE' then
      update public.proposals set project_id = v_project where deal_id = new.id and project_id is null;
      update public.budget_items set project_id = v_project where deal_id = new.id and project_id is null;
    end if;
  end if;
  return new;
end $function$;

-- Página pública da proposta: passa também o desconto
create or replace function public.get_proposal_public(p_token uuid)
 returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare x proposals; d deals; pj projects; co company_settings; newer boolean; closed boolean;
begin
  select * into x from proposals where accept_token = p_token;
  if x.id is null or x.approval_status <> 'aprovado' then return null; end if;
  if x.viewed_at is null then update proposals set viewed_at = now() where id = x.id; end if;
  if x.deal_id is not null then select * into d from deals where id = x.deal_id; end if;
  if x.project_id is not null then select * into pj from projects where id = x.project_id; end if;
  select * into co from company_settings where id = 1;
  newer := exists (select 1 from proposals y where y.id <> x.id and y.created_at > x.created_at and y.approval_status = 'aprovado'
                   and ((x.deal_id is not null and y.deal_id = x.deal_id) or (x.project_id is not null and y.project_id = x.project_id)));
  closed := coalesce(d.stage, '') = 'recusado';
  return jsonb_build_object('number', x.number, 'issue_date', x.issue_date, 'valid_until', x.valid_until, 'title', x.title,
    'client_block', x.client_block, 'intro', x.intro, 'items', x.items, 'show_line_prices', x.show_line_prices,
    'vat_rate', x.vat_rate, 'net', x.net, 'vat', x.vat, 'total', x.total, 'payment_terms', x.payment_terms, 'notes', x.notes,
    'gross', x.gross, 'discount_type', x.discount_type, 'discount_value', x.discount_value, 'discount_label', x.discount_label, 'discount_amount', x.discount_amount,
    'event_date', coalesce(pj.event_date, d.event_date), 'location', coalesce(pj.location, d.location),
    'accepted_at', x.accepted_at, 'accepted_name', x.accepted_name, 'superseded', newer, 'closed', closed,
    'today', (now() at time zone 'Europe/Lisbon')::date,
    'company', jsonb_build_object('name', co.name, 'nif', co.nif, 'address', co.address, 'email', co.email, 'phone', co.phone, 'website', co.website, 'iban', co.iban, 'footer_note', co.footer_note));
end $function$;
