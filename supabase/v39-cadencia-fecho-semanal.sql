-- v39 · Fecho semanal da cadência
-- As tarefas recorrentes ("Cadência · …") valem uma semana. À segunda-feira, antes de criar as da nova semana,
-- a semana anterior é fechada: fica registado o que foi feito e o que ficou por fazer (na semana da cadência e na
-- reunião comercial dessa semana) e essas tarefas saem das listas (não se acumulam de semana para semana).
-- A reunião comercial da semana, se tiver ficado aberta, é fechada com os números reais da semana. Continua editável.

alter table public.tasks add column if not exists week_closed_at timestamptz;
create index if not exists tasks_week_closed on public.tasks(week_closed_at);
alter table public.cadence_weeks add column if not exists result jsonb;

create or replace function public.close_cadence_week(p_ws date) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_we date := p_ws + 6; v_res jsonb; v_m record; v_real jsonb; v_close timestamptz;
begin
  -- registo das tarefas da cadência dessa semana
  select jsonb_build_object(
      'closed_at', now(),
      'total', count(*),
      'done', count(*) filter (where status = 'feito'),
      'tasks', coalesce(jsonb_agg(jsonb_build_object(
          'id', id, 'title', regexp_replace(title, '^Cadência\s*·\s*', ''), 'due', due_date,
          'done', status = 'feito', 'progress', progress, 'target', target) order by due_date, title), '[]'::jsonb))
    into v_res
    from tasks where title ~ '^Cadência\s*·' and due_date between p_ws and v_we;
  update tasks set week_closed_at = now() where title ~ '^Cadência\s*·' and due_date between p_ws and v_we and week_closed_at is null;
  insert into cadence_weeks(week_start) values (p_ws) on conflict (week_start) do nothing;
  update cadence_weeks set result = v_res, updated_at = now() where week_start = p_ws;

  -- números reais da semana (sem IVA): faturado, recebido, adjudicado e pago a fornecedores
  v_real := jsonb_build_object(
    'since', p_ws,
    'fat', coalesce((select sum(amount_net) from client_payments where status in ('faturado','recebido') and invoice_date between p_ws and v_we), 0)
         + coalesce((select sum(amount_net) from fin_entries where kind = 'venda' and coalesce(source,'') <> 'importacao' and entry_date between p_ws and v_we), 0),
    'rec', coalesce((select sum(amount_net) from client_payments where status = 'recebido' and received_at::date between p_ws and v_we), 0),
    'won', coalesce((select sum(d.value_estimate) from deals d where d.id in (select l.deal_id from deal_stage_log l where l.from_stage is not null and l.to_stage = 'adjudicado' and (l.changed_at at time zone 'Europe/Lisbon')::date between p_ws and v_we)), 0),
    'pago', coalesce((select sum(amount_net) from supplier_payments where status = 'pago' and paid_at::date between p_ws and v_we), 0));

  -- reunião comercial dessa semana: junta o registo da cadência e fecha-a se ainda estiver aberta
  -- (fecha no domingo à noite, para a reunião seguinte contar a partir de segunda)
  v_close := ((v_we::timestamp + time '23:59') at time zone 'Europe/Lisbon');
  select * into v_m from sales_meetings where meeting_date between p_ws and v_we order by meeting_date desc, created_at desc limit 1;
  if found then
    update sales_meetings set
      snapshot = coalesce(snapshot, '{}'::jsonb) || jsonb_build_object('cadence', v_res) || case when snapshot ? 'real' then '{}'::jsonb else jsonb_build_object('real', v_real) end,
      closed_at = coalesce(closed_at, v_close),
      updated_at = now()
    where id = v_m.id;
  end if;
  return v_res;
end $$;
revoke all on function public.close_cadence_week(date) from public, anon, authenticated;

-- weekly_cadence_tasks: antes de criar as tarefas da nova semana, fecha a anterior (se ainda não estiver fechada)
-- (aplicado com create or replace sobre a função existente: ver o bloco no fim da função)
create or replace function public.weekly_cadence_tasks(p_force boolean DEFAULT false)
 returns text language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_now timestamp := (now() at time zone 'Europe/Lisbon');
  v_ws date := date_trunc('week', v_now)::date;
  v_w record; v_icp text; v_theme text; v_focus text; v_wom int; v_lbl text; v_m int;
begin
  if not p_force and (extract(isodow from v_now) <> 1 or extract(hour from v_now) < 7) then return 'fora de horas'; end if;
  -- fecha a semana anterior (registo do que foi feito e do que ficou por fazer; tira-as das listas)
  if (select result from cadence_weeks where week_start = v_ws - 7) is null then perform close_cadence_week(v_ws - 7); end if;
  insert into cadence_weeks (week_start) values (v_ws) on conflict (week_start) do nothing;
  select * into v_w from cadence_weeks where week_start = v_ws for update;
  if v_w.tasks_created_at is not null then return 'já criadas'; end if;
  v_wom := ((extract(day from v_ws)::int - 1) / 7) + 1;
  v_m := extract(month from v_ws)::int;
  v_icp := coalesce(v_w.icp, case when v_w.theme is not null then null else case v_wom when 1 then 'icp1' when 2 then 'icp3' when 3 then 'icp4' when 4 then 'icp2' end end);
  v_theme := coalesce(v_w.theme, case when v_m between 10 and 12 then 'Galas de Natal, Vistoria Corporate, passagem de ano'
    when v_m between 1 and 3 then 'Verão: festas, artistas, palcos' when v_m between 4 and 6 then 'Eventos de verão das empresas, Santos Populares'
    else 'Regresso de setembro e preparar o Natal' end);
  v_focus := coalesce(v_w.focus, 'Pesos do trimestre (ver Painel comercial · Cadência)');
  v_lbl := cadence_icp_label(v_icp);
  if v_w.icp_extra is not null and v_icp is not null then
    v_lbl := v_lbl || ' + ' || cadence_icp_label(v_w.icp_extra);
  end if;
  insert into tasks (title, description, due_date, priority, status, assign_all, created_by, target, progress)
  select t.title, t.descr, v_ws + t.d, t.prio, 'por_fazer', true, null, t.tg, t.pg from (values
    ('Cadência · Reunião comercial semanal (30 min)', 'Números da semana anterior, propostas paradas e contactos desta semana. Painel comercial → Reunião semanal.', 0, 'alta', null::int, 0),
    ('Cadência · Prospeção: 40 contactos novos em sequência', 'Foco desta semana: ' || v_focus || '. Conta sozinha cada primeiro envio comercial (cold email); +1 à mão para contactos por outras vias.', 4, 'normal', 40, coalesce(v_w.first_sends, 0)),
    ('Cadência · Reativação: 5 clientes antigos inativos', 'Painel comercial → Reativação. Marquem +1 a cada cliente reativado.', 4, 'normal', 5, 0),
    ('Cadência · Seguimento das propostas abertas', 'Propostas enviadas há 2, 5 e 10 dias.', 2, 'normal', null, 0),
    ('Cadência · Publicações: 2 Instagram/Facebook + 1 LinkedIn', 'Tema da semana: ' || coalesce(v_lbl, 'caso de sucesso do mês') || ' · ' || v_theme || '. Marquem +1 a cada publicação.', 4, 'normal', 3, 0),
    ('Cadência · Sexta: confirmar os números da semana', 'Painel comercial → Cadência: contactos, reuniões, propostas e adjudicações contra as metas.', 4, 'normal', null, 0)
  ) as t(title, descr, d, prio, tg, pg);
  if v_icp is not null and v_w.channel = 'envios' then
    insert into tasks (title, description, due_date, priority, status, assign_all, created_by) values
      ('Cadência · Envios comerciais ' || v_lbl, 'Prospeção ativa por email (cold email + follow-up), sem newsletter. Separador Envios comerciais. Tema: ' || v_theme || '.', v_ws + 1, 'alta', 'por_fazer', true, null),
      ('Cadência · Responder e ligar a quem respondeu ou clicou nos envios', 'Separador Envios comerciais: respostas, aberturas e cliques. ' || v_lbl || '.', v_ws + 3, 'alta', 'por_fazer', true, null);
  elsif v_icp is not null then
    insert into tasks (title, description, due_date, priority, status, assign_all, created_by) values
      ('Cadência · Newsletter ' || v_lbl, 'Tema: ' || v_theme || '. Enviar até terça.', v_ws + 1, 'alta', 'por_fazer', true, null),
      ('Cadência · Ligar a quem abriu a newsletter (48 h)', 'Painel comercial → Cadência → Ligar agora. ' || v_lbl || '.', v_ws + 3, 'alta', 'por_fazer', true, null);
  elsif v_wom = 5 then
    insert into tasks (title, description, due_date, priority, status, assign_all, created_by) values
      ('Cadência · Revisão do mês e caso de sucesso', 'Semana sem newsletter: revisão dos números do mês, limpeza do CRM, um caso de sucesso para o mês seguinte e o plano do mês seguinte.', v_ws + 2, 'alta', 'por_fazer', true, null);
  else
    insert into tasks (title, description, due_date, priority, status, assign_all, created_by) values
      ('Cadência · Semana sem envio: reativação, chamadas e propostas', 'Sem newsletter nem envios para não sobrecarregar os contactos. ' || v_theme || '.', v_ws + 2, 'alta', 'por_fazer', true, null);
  end if;
  update cadence_weeks set tasks_created_at = now(), icp = coalesce(icp, v_icp), theme = coalesce(theme, v_theme), updated_at = now() where week_start = v_ws;
  return 'criadas';
end $function$;
