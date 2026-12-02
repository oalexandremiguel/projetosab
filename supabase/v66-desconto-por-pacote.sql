-- v66: desconto comercial por pacote nas propostas.
-- proposals.options[i] passa a poder ter discount_type ('pct'/'eur'), discount_value e discount_label.
-- Com pacotes, só conta o desconto de cada pacote (o da proposta fica vazio).
-- Propostas antigas (pacotes sem o campo discount_type) continuam a usar o desconto da proposta.
-- Ao aceitar, a proposta fica com o desconto do pacote escolhido (discount_type/value/label/amount).
create or replace function public.accept_proposal_option(p_token uuid, p_name text, p_note text, p_billing jsonb, p_option integer)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare x proposals; o jsonb; g numeric; disc numeric := 0; v_net numeric; res jsonb;
  dt text; dv numeric; dl text;
begin
  select * into x from proposals where accept_token = p_token for update;
  if x.id is null or x.approval_status <> 'aprovado' then raise exception 'Proposta não encontrada.'; end if;
  if x.accepted_at is not null then return jsonb_build_object('ok', true, 'already', true, 'accepted_at', x.accepted_at, 'accepted_name', x.accepted_name, 'chosen_name', x.chosen_name); end if;
  if jsonb_typeof(x.options) = 'array' and jsonb_array_length(x.options) >= 2 then
    if p_option is null or p_option < 0 or p_option >= jsonb_array_length(x.options) then raise exception 'Escolham um dos pacotes.'; end if;
    o := x.options -> p_option;
    g := round(coalesce(nullif(o->>'price', '')::numeric, 0), 2);
    if g <= 0 then raise exception 'Este pacote não tem valor. Contactem-nos, por favor.'; end if;
    if o ? 'discount_type' then
      dt := nullif(o->>'discount_type', ''); dv := coalesce(nullif(o->>'discount_value', '')::numeric, 0); dl := nullif(o->>'discount_label', '');
    else
      dt := x.discount_type; dv := coalesce(x.discount_value, 0); dl := x.discount_label;
    end if;
    if dt = 'pct' and dv > 0 then disc := round(g * least(dv, 100) / 100, 2);
    elsif dt = 'eur' and dv > 0 then disc := least(g, dv); end if;
    v_net := round(g - disc, 2);
    update proposals set chosen_option = p_option, chosen_name = left(coalesce(o->>'name', ''), 200), gross = g,
      discount_type = case when disc > 0 then dt end, discount_value = case when disc > 0 then dv end,
      discount_label = case when disc > 0 then dl end,
      discount_amount = case when disc > 0 then disc else null end, net = v_net,
      vat = round(v_net * coalesce(vat_rate, 0) / 100, 2), total = round(v_net * (1 + coalesce(vat_rate, 0) / 100), 2)
    where id = x.id;
  end if;
  res := accept_proposal_billing(p_token, p_name, p_note, p_billing);
  select * into x from proposals where id = x.id;
  if x.chosen_name is not null then
    if x.deal_id is not null then update deals set value_estimate = x.net where id = x.deal_id; end if;
    update notifications set body = body || ' Pacote escolhido: ' || x.chosen_name || '.'
    where kind = 'crm' and title = 'Proposta aceite ✓' and created_at >= now() - interval '1 minute' and body like '%' || x.number || '%' and body not like '%Pacote escolhido%';
  end if;
  return res || jsonb_build_object('chosen_name', x.chosen_name, 'net', x.net, 'total', x.total);
end $function$;
