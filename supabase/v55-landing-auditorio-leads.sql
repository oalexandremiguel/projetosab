-- v55 · Landing do Auditório Bombeiros Pinhal Novo (auditorio-bombeiros.html): pedidos de reunião de empresas → CRM.
-- Usa a mesma estrutura dos leads (submit_contact_request: cliente/contacto sem repetidos, oportunidade "Por contactar",
-- tarefa de prioridade alta), com a origem "Landing Auditório Bombeiros", e avisa a equipa. Aditivo.
create or replace function public.submit_venue_lead(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_name text := left(trim(coalesce(p->>'name', '')), 150);
  v_company text := left(trim(coalesce(p->>'company', '')), 200);
  v_email text := lower(left(trim(coalesce(p->>'email', '')), 200));
  v_phone text := left(trim(coalesce(p->>'phone', '')), 40);
  v_role text := nullif(left(trim(coalesce(p->>'role', '')), 120), '');
  v_avail boolean := coalesce((p->>'check_date')::boolean, false);
  v_src constant text := 'Landing Auditório Bombeiros';
  v_msg text; r contact_requests%rowtype;
begin
  if coalesce(p->>'website', '') <> '' then return jsonb_build_object('ok', true); end if; -- campo escondido (robôs)
  if not coalesce((p->>'consent')::boolean, false) then raise exception 'Falta autorizar o tratamento dos dados.'; end if;
  if length(v_name) < 2 then raise exception 'Indique o seu nome.'; end if;
  if length(v_company) < 2 then raise exception 'Indique a empresa ou entidade.'; end if;
  if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$' then raise exception 'O email não parece válido.'; end if;
  if length(regexp_replace(v_phone, '[^0-9]', '', 'g')) < 9 then raise exception 'Indique um telefone válido.'; end if;

  v_msg := concat_ws(E'\n',
    'Pedido de reunião pela landing do Auditório Bombeiros Pinhal Novo.',
    case when v_role is not null then 'Cargo: ' || v_role end,
    case when nullif(trim(p->>'event_type'), '') is not null then 'Tipo de evento: ' || left(p->>'event_type', 80) end,
    case when nullif(trim(p->>'room'), '') is not null then 'Sala de interesse: ' || left(p->>'room', 40) end,
    case when nullif(trim(p->>'people'), '') is not null then 'Participantes (aprox.): ' || left(p->>'people', 20) end,
    case when nullif(trim(p->>'when'), '') is not null then 'Data ou mês previsto: ' || left(p->>'when', 60) || case when v_avail then ' (quer saber se está livre)' else '' end end,
    case when nullif(trim(p->>'meeting'), '') is not null then 'Preferência de reunião: ' || left(p->>'meeting', 60) end,
    case when nullif(trim(p->>'message'), '') is not null then E'\nMensagem:\n' || left(trim(p->>'message'), 2500) end,
    'Prometido na página: contacto em até 2 dias úteis para marcar a reunião.');

  perform submit_contact_request(p_name := v_name, p_email := v_email, p_phone := v_phone, p_company := v_company,
    p_entity_type := null, p_service := null, p_location := 'Auditório Bombeiros Pinhal Novo', p_message := v_msg,
    p_source := 'landing_auditorio', p_campaign := v_src, p_utm := nullif(p->'utm', 'null'::jsonb), p_consent := true);

  select * into r from contact_requests where lower(email) = v_email order by created_at desc limit 1;
  update contact_requests set source = v_src where id = r.id;
  update deals set name = 'Auditório Bombeiros · ' || coalesce(nullif(v_company, ''), v_name), source = v_src,
    next_step = case when v_avail then 'Ver disponibilidade da data e marcar reunião (até 2 dias úteis)' else 'Marcar reunião (até 2 dias úteis)' end,
    next_step_date = (now() at time zone 'Europe/Lisbon')::date
  where id = r.deal_id;
  update tasks set title = 'Marcar reunião · ' || v_name || ' (' || v_company || ') · Auditório Bombeiros' where id = r.task_id;
  if v_role is not null then
    update client_contacts set role = v_role where lower(trim(email)) = v_email and coalesce(role, '') = '';
  end if;
  update client_contacts set lead_source = 'landing_auditorio' where lower(trim(email)) = v_email and lead_source is null;

  perform notify_users(active_member_ids(false), 'crm', 'Pedido de reunião · Auditório Bombeiros',
    concat_ws(' · ', v_name, v_company, nullif(trim(p->>'event_type'), ''), nullif(trim(p->>'room'), '')), '#/oportunidade/' || r.deal_id);
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.submit_venue_lead(jsonb) from public;
grant execute on function public.submit_venue_lead(jsonb) to anon, authenticated;
