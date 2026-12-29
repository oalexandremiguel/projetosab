-- v108 · Propostas: opcionais à escolha, pacote único ou vários, e planos de pagamento escolhidos pelo cliente.
-- Só acrescenta: as propostas já enviadas e o site publicado continuam a usar as funções antigas.
alter table public.proposals
  add column if not exists addons jsonb,            -- [{name, detail, price, cost, unit, max}]
  add column if not exists options_multi boolean,   -- null = proposta antiga (vários); false = só um pacote
  add column if not exists pay_plans jsonb,         -- [{key:'5050'|'total'|'tres'|'datas', mid, n}]
  add column if not exists chosen_addons jsonb,     -- [{i, name, qty, unit, price, total}]
  add column if not exists chosen_plan jsonb;       -- {key, label, n, parts:[{label, net, due}]}
alter table public.service_sheets add column if not exists addons jsonb not null default '[]'::jsonb;

-- Partes de cada plano. Nenhuma passa do dia do evento. Devolve null se o plano não se aplica.
create or replace function public.proposal_plan_parts(p_plan jsonb, p_net numeric, p_event date, p_n integer)
returns jsonb language plpgsql stable set search_path to 'public' as $$
declare t date := (now() at time zone 'Europe/Lisbon')::date; e date := case when p_event is null then null else greatest(p_event, t) end;
  m date; a numeric; b numeric; r jsonb := '[]'::jsonb; i int; n int;
begin
  case p_plan->>'key'
  when '5050' then
    a := round(p_net / 2, 2);
    return jsonb_build_array(jsonb_build_object('label', '50% na adjudicação', 'net', a, 'due', t), jsonb_build_object('label', '50% até ao dia do evento', 'net', p_net - a, 'due', e));
  when 'total' then
    return jsonb_build_array(jsonb_build_object('label', 'Total na adjudicação', 'net', p_net, 'due', t));
  when 'tres' then
    if e is null or e - t < 14 then return null; end if;
    m := nullif(p_plan->>'mid', '')::date;
    if m is null or m <= t or m >= e then m := t + (e - t) / 2; end if;
    a := round(p_net / 3, 2);
    return jsonb_build_array(jsonb_build_object('label', '1.ª parte, na adjudicação', 'net', a, 'due', t), jsonb_build_object('label', '2.ª parte', 'net', a, 'due', m), jsonb_build_object('label', '3.ª parte, até ao dia do evento', 'net', p_net - 2 * a, 'due', e));
  when 'datas' then
    n := coalesce(p_n, 0); if n < 1 or n > 366 then return null; end if;
    b := round(p_net / n, 2);
    for i in 1..n loop r := r || jsonb_build_object('label', 'Sessão ' || i || ' de ' || n, 'net', case when i = n then p_net - b * (n - 1) else b end, 'due', null); end loop;
    return r;
  else return null; end case;
end $$;

-- Plano "por sessão": cada data marcada no projeto recebe o seu recebimento, até ao n.º de sessões contratadas
create or replace function public.plan_day_payment(p_day uuid)
returns void language plpgsql security definer set search_path to 'public' as $$
declare d project_days; x proposals; k int; pt jsonb;
begin
  select * into d from project_days where id = p_day;
  if d.id is null or d.status = 'cancelada' then return; end if;
  select * into x from proposals where project_id = d.project_id and accepted_at is not null and chosen_plan->>'key' = 'datas' order by accepted_at desc limit 1;
  if x.id is null then return; end if;
  perform 1 from projects where id = d.project_id for update;
  if exists (select 1 from client_payments where project_day_id = d.id) then return; end if;
  select count(*) into k from client_payments where project_id = d.project_id;
  if k >= (x.chosen_plan->>'n')::int then return; end if;
  pt := x.chosen_plan->'parts'->k;
  insert into client_payments(project_id, description, amount_net, vat_rate, status, expected_pay_date, project_day_id)
  values (d.project_id, (pt->>'label') || ' · ' || to_char(d.day_date, 'DD/MM/YYYY'), (pt->>'net')::numeric, coalesce(x.vat_rate, 23), 'por_faturar', d.day_date, d.id);
end $$;
create or replace function public.plan_day_payment_trg()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if tg_op = 'INSERT' then perform plan_day_payment(new.id);
  elsif new.day_date is distinct from old.day_date then
    update client_payments c set expected_pay_date = new.day_date where c.project_day_id = new.id and c.status = 'por_faturar' and c.expected_pay_date = old.day_date
      and exists (select 1 from proposals x where x.project_id = new.project_id and x.accepted_at is not null and x.chosen_plan->>'key' = 'datas');
  end if;
  return null;
end $$;
drop trigger if exists plan_day_payment on public.project_days;
create trigger plan_day_payment after insert or update of day_date on public.project_days for each row execute function public.plan_day_payment_trg();

create or replace function public.accept_proposal_choices(p_token uuid, p_name text, p_note text, p_billing jsonb, p_options integer[], p_addons jsonb, p_plan text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare x proposals; o jsonb; a jsonb; el jsonb; i int; q int; n int; g numeric; disc numeric; dt text; dv numeric;
  base numeric := 0; sum_d numeric := 0; add_t numeric := 0; names text[] := '{}'; idx int[] := '{}'; ses int := 0; seen int[] := '{}';
  ch jsonb := '[]'::jsonb; pl jsonb; parts jsonb; v_net numeric; v_event date; res jsonb; pj projects; lbl text; extra text := ''; made boolean := false; dy record;
begin
  select * into x from proposals where accept_token = p_token for update;
  if x.id is null or x.approval_status <> 'aprovado' then raise exception 'Proposta não encontrada.'; end if;
  if x.accepted_at is not null then return jsonb_build_object('ok', true, 'already', true, 'accepted_at', x.accepted_at, 'accepted_name', x.accepted_name, 'chosen_name', x.chosen_name, 'chosen_options', x.chosen_options, 'chosen_addons', x.chosen_addons, 'chosen_plan', x.chosen_plan, 'gross', x.gross, 'net', x.net, 'total', x.total); end if;

  -- pacotes
  if jsonb_typeof(x.options) = 'array' and jsonb_array_length(x.options) >= 2 then
    n := jsonb_array_length(x.options);
    for i in select distinct u from unnest(coalesce(p_options, '{}')) u order by 1 loop
      if i is null or i < 0 or i >= n then raise exception 'Pacote inválido.'; end if;
      o := x.options -> i; g := round(coalesce(nullif(o->>'price', '')::numeric, 0), 2);
      if g <= 0 then raise exception 'O pacote «%» não tem valor. Contactem-nos, por favor.', coalesce(o->>'name', ''); end if;
      if o ? 'discount_type' then dt := nullif(o->>'discount_type', ''); dv := coalesce(nullif(o->>'discount_value', '')::numeric, 0);
      else dt := x.discount_type; dv := coalesce(x.discount_value, 0); end if;
      disc := case when dt = 'pct' and dv > 0 then round(g * least(dv, 100) / 100, 2) when dt = 'eur' and dv > 0 then least(g, dv) else 0 end;
      base := base + g; sum_d := sum_d + disc; names := names || left(coalesce(o->>'name', ''), 120); idx := idx || i;
      ses := ses + coalesce(nullif(o->>'sessions', '')::int, 0);
    end loop;
    if cardinality(idx) = 0 then raise exception 'Escolham um pacote.'; end if;
    if x.options_multi is false and cardinality(idx) > 1 then raise exception 'Escolham só um pacote.'; end if;
  else
    base := round(coalesce(x.gross, x.net), 2); sum_d := round(base - x.net, 2);
  end if;

  -- opcionais (o preço vem sempre da proposta, nunca do que o cliente envia)
  if p_addons is not null and jsonb_typeof(p_addons) = 'array' then
    for el in select * from jsonb_array_elements(p_addons) loop
      i := (el->>'i')::int; q := coalesce((el->>'qty')::int, 1);
      if i is null or i < 0 or i >= coalesce(jsonb_array_length(x.addons), 0) or i = any(seen) then raise exception 'Opcional inválido.'; end if;
      a := x.addons -> i; g := round(coalesce(nullif(a->>'price', '')::numeric, 0), 2);
      if q < 1 or q > greatest(1, coalesce(nullif(a->>'max', '')::int, 1)) then raise exception 'Quantidade inválida em «%».', coalesce(a->>'name', ''); end if;
      seen := seen || i; add_t := add_t + g * q;
      ch := ch || jsonb_build_object('i', i, 'name', a->>'name', 'qty', q, 'unit', a->>'unit', 'price', g, 'total', g * q);
    end loop;
  end if;
  v_net := round(base - sum_d + add_t, 2);

  -- plano de pagamento
  if jsonb_typeof(x.pay_plans) = 'array' and jsonb_array_length(x.pay_plans) > 0 then
    select e into pl from jsonb_array_elements(x.pay_plans) e where e->>'key' = p_plan limit 1;
    if pl is null then raise exception 'Escolham como preferem pagar.'; end if;
    select coalesce((select event_date from projects where id = x.project_id), (select event_date from deals where id = x.deal_id)) into v_event;
    n := case when ses > 0 then ses else nullif(pl->>'n', '')::int end;
    parts := proposal_plan_parts(pl, v_net, v_event, n);
    if parts is null then raise exception 'Este plano de pagamento não está disponível para esta data. Escolham outro.'; end if;
    lbl := case p_plan when '5050' then '50% + 50%' when 'total' then 'Total na adjudicação' when 'tres' then 'Três partes' else 'Por sessão' end;
    pl := jsonb_build_object('key', p_plan, 'label', lbl, 'n', jsonb_array_length(parts), 'parts', parts);
  end if;

  update proposals set chosen_option = idx[1], chosen_options = case when cardinality(idx) > 0 then idx end,
    chosen_name = case when cardinality(idx) > 0 then left(array_to_string(names, ' + '), 300) end,
    chosen_addons = case when jsonb_array_length(ch) > 0 then ch end, chosen_plan = pl,
    gross = base + add_t,
    discount_type = case when sum_d <= 0 then null when cardinality(idx) = 0 and add_t = 0 then discount_type else 'eur' end,
    discount_value = case when sum_d <= 0 then null when cardinality(idx) = 0 and add_t = 0 then discount_value else sum_d end,
    discount_label = case when sum_d > 0 then coalesce(discount_label, 'Desconto') end,
    discount_amount = case when sum_d > 0 then sum_d end,
    net = v_net, vat = round(v_net * coalesce(vat_rate, 0) / 100, 2), total = v_net + round(v_net * coalesce(vat_rate, 0) / 100, 2)
  where id = x.id;
  res := accept_proposal_billing(p_token, p_name, p_note, p_billing);
  select * into x from proposals where id = x.id;
  if x.deal_id is not null then update deals set value_estimate = x.net where id = x.deal_id; end if;
  select * into pj from projects where id = coalesce(x.project_id, (select project_id from deals where id = x.deal_id));

  if pj.id is not null then
    if cardinality(idx) > 0 or add_t > 0 then
      update projects set budget_client_price = x.gross, budget_discount_type = x.discount_type, budget_discount_value = x.discount_value, budget_discount_label = x.discount_label,
        client_lines = coalesce(client_lines, '[]'::jsonb) || coalesce((select jsonb_agg(jsonb_build_object('desc', (c->>'name') || case when (c->>'qty')::int > 1 then ' (' || (c->>'qty') || ')' else '' end, 'detail', '')) from jsonb_array_elements(ch) c), '[]'::jsonb)
      where id = pj.id;
      -- só os custos dos opcionais escolhidos entram no orçamento
      insert into budget_items(project_id, deal_id, category, description, quantity, unit_cost, notes, position)
      select pj.id, x.deal_id, 'Outro', x.addons->((c->>'i')::int)->>'name', (c->>'qty')::int, (x.addons->((c->>'i')::int)->>'cost')::numeric, 'Opcional escolhido na proposta ' || x.number, 900 + (c->>'i')::int
      from jsonb_array_elements(ch) c where coalesce(nullif(x.addons->((c->>'i')::int)->>'cost', '')::numeric, 0) > 0;
    end if;
    -- recebimentos: só se o projeto ainda não tiver nenhum
    if pl is not null and coalesce(pj.project_type, '') <> 'bilheteira' and not exists (select 1 from client_payments where project_id = pj.id) then
      made := true;
      if p_plan = 'datas' then
        update projects set billing_mode = 'por_data', multi_date = multi_date or (pl->>'n')::int > 1, pack_size = greatest(coalesce(pack_size, 0), (pl->>'n')::int) where id = pj.id;
        for dy in select id from project_days where project_id = pj.id and status <> 'cancelada' order by day_date, created_at loop perform plan_day_payment(dy.id); end loop;
      else
        insert into client_payments(project_id, description, amount_net, vat_rate, status, expected_pay_date)
        select pj.id, (e->>'label') || ' · ' || x.number, (e->>'net')::numeric, coalesce(x.vat_rate, 23), 'por_faturar', nullif(e->>'due', '')::date from jsonb_array_elements(parts) e;
      end if;
    end if;
  end if;

  if x.chosen_name is not null then extra := extra || case when cardinality(idx) > 1 then ' Pacotes escolhidos: ' else ' Pacote escolhido: ' end || x.chosen_name || '.'; end if;
  if jsonb_array_length(ch) > 0 then extra := extra || ' Opcionais: ' || (select string_agg((c->>'name') || case when (c->>'qty')::int > 1 then ' x' || (c->>'qty') else '' end, ', ') from jsonb_array_elements(ch) c) || '.'; end if;
  if pl is not null then extra := extra || ' Pagamento: ' || lbl || case when not made then ' (recebimentos por criar à mão)' else '' end || '.'; end if;
  update notifications set body = body || extra where kind = 'crm' and title = 'Proposta aceite ✓' and created_at >= now() - interval '1 minute' and body like '%' || x.number || '%';
  return res || jsonb_build_object('chosen_name', x.chosen_name, 'chosen_options', x.chosen_options, 'chosen_addons', x.chosen_addons, 'chosen_plan', x.chosen_plan, 'gross', x.gross, 'net', x.net, 'total', x.total);
end $$;

-- a proposta pública passa a trazer opcionais (sem custo interno) e planos
do $m$ declare s text := pg_get_functiondef('public.get_proposal_public(uuid)'::regprocedure); k text := $k$'options', x.options,$k$;
begin
  if position(k in s) = 0 then raise exception 'get_proposal_public mudou'; end if;
  execute replace(s, k, $k$'options', x.options, 'options_multi', x.options_multi, 'pay_plans', x.pay_plans, 'chosen_addons', x.chosen_addons, 'chosen_plan', x.chosen_plan,
    'addons', (select jsonb_agg(a - 'cost' order by ord) from jsonb_array_elements(case when jsonb_typeof(x.addons) = 'array' then x.addons else '[]'::jsonb end) with ordinality q(a, ord)),$k$);
end $m$;

revoke all on function public.accept_proposal_choices(uuid, text, text, jsonb, integer[], jsonb, text), public.plan_day_payment(uuid), public.proposal_plan_parts(jsonb, numeric, date, integer), public.plan_day_payment_trg() from public, anon, authenticated;
grant execute on function public.accept_proposal_choices(uuid, text, text, jsonb, integer[], jsonb, text) to anon, authenticated, service_role;
