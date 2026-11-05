-- v35 · Tarefas com contador (ex.: 2/5 reativações) e semanas da cadência com tipo de envio e dois ICP
-- Seguro para dados existentes: só acrescenta colunas e substitui a função que cria as tarefas da semana.

alter table public.tasks add column if not exists target integer;
alter table public.tasks add column if not exists progress integer not null default 0;
alter table public.tasks drop constraint if exists tasks_target_chk;
alter table public.tasks add constraint tasks_target_chk check (target is null or target > 0);
alter table public.tasks drop constraint if exists tasks_progress_chk;
alter table public.tasks add constraint tasks_progress_chk check (progress >= 0);

alter table public.cadence_weeks add column if not exists icp_extra text;
alter table public.cadence_weeks add column if not exists channel text not null default 'newsletter';
alter table public.cadence_weeks drop constraint if exists cadence_weeks_channel_chk;
alter table public.cadence_weeks add constraint cadence_weeks_channel_chk check (channel in ('newsletter', 'envios'));

create or replace function public.weekly_cadence_tasks(p_force boolean default false)
 returns text
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_now timestamp := (now() at time zone 'Europe/Lisbon');
  v_ws date := date_trunc('week', v_now)::date;
  v_w record; v_icp text; v_theme text; v_focus text; v_wom int; v_lbl text; v_m int;
begin
  if not p_force and (extract(isodow from v_now) <> 1 or extract(hour from v_now) < 7) then return 'fora de horas'; end if;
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
  insert into tasks (title, description, due_date, priority, status, assign_all, created_by, target)
  select t.title, t.descr, v_ws + t.d, t.prio, 'por_fazer', true, null, t.tg from (values
    ('Cadência · Reunião comercial semanal (30 min)', 'Números da semana anterior, propostas paradas e contactos desta semana. Painel comercial → Reunião semanal.', 0, 'alta', null::int),
    ('Cadência · Prospeção: 40 contactos novos em sequência', 'Foco desta semana: ' || v_focus || '. Iniciar a sequência de 5 toques em cada oportunidade nova (CRM).', 4, 'normal', 40),
    ('Cadência · Reativação: 5 clientes antigos inativos', 'Painel comercial → Reativação. Marquem +1 a cada cliente reativado.', 4, 'normal', 5),
    ('Cadência · Seguimento das propostas abertas', 'Propostas enviadas há 2, 5 e 10 dias.', 2, 'normal', null),
    ('Cadência · Publicações: 2 Instagram/Facebook + 1 LinkedIn', 'Tema da semana: ' || coalesce(v_lbl, 'caso de sucesso do mês') || ' · ' || v_theme || '. Marquem +1 a cada publicação.', 4, 'normal', 3),
    ('Cadência · Sexta: confirmar os números da semana', 'Painel comercial → Cadência: contactos, reuniões, propostas e adjudicações contra as metas.', 4, 'normal', null)
  ) as t(title, descr, d, prio, tg);
  if v_icp is not null and v_w.channel = 'envios' then
    insert into tasks (title, description, due_date, priority, status, assign_all, created_by) values
      ('Cadência · Envios comerciais ' || v_lbl, 'Semana sem newsletter: envios comerciais com proposta por ICP (separador Envios comerciais). Tema: ' || v_theme || '.', v_ws + 1, 'alta', 'por_fazer', true, null),
      ('Cadência · Responder e ligar a quem respondeu ou clicou nos envios', 'Separador Envios comerciais: respostas, aberturas e cliques. ' || v_lbl || '.', v_ws + 3, 'alta', 'por_fazer', true, null);
  elsif v_icp is not null then
    insert into tasks (title, description, due_date, priority, status, assign_all, created_by) values
      ('Cadência · Newsletter ' || v_lbl, 'Tema: ' || v_theme || '. Enviar até terça.', v_ws + 1, 'alta', 'por_fazer', true, null),
      ('Cadência · Ligar a quem abriu a newsletter (48 h)', 'Painel comercial → Cadência → Ligar agora. ' || v_lbl || '.', v_ws + 3, 'alta', 'por_fazer', true, null);
  else
    insert into tasks (title, description, due_date, priority, status, assign_all, created_by) values
      ('Cadência · Revisão do mês e caso de sucesso', 'Semana sem newsletter: revisão dos números do mês, limpeza do CRM, um caso de sucesso para o mês seguinte e o plano do mês seguinte.', v_ws + 2, 'alta', 'por_fazer', true, null);
  end if;
  update cadence_weeks set tasks_created_at = now(), icp = coalesce(icp, v_icp), theme = coalesce(theme, v_theme), updated_at = now() where week_start = v_ws;
  return 'criadas';
end $function$;
