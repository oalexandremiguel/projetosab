-- v36 · Os envios comerciais (cold email) contam como prospeção ativa.
-- Cada primeiro envio de uma campanha comercial soma 1 à semana em que saiu e à tarefa "Cadência · Prospeção" dessa semana;
-- os follow-ups contam à parte. Semanas sem envio passam a ter tarefa própria (a revisão fica só para a 5.ª semana).

alter table public.cadence_weeks add column if not exists first_sends integer not null default 0;
alter table public.cadence_weeks add column if not exists followups integer not null default 0;

create or replace function public.outreach_count_prospecting()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare v_ws date; v_kind text;
begin
  select kind into v_kind from outreach_campaigns where id = new.campaign_id;
  if coalesce(v_kind, 'comercial') <> 'comercial' then return new; end if;
  if new.status = 'enviado' and old.status is distinct from 'enviado' and new.sent_at is not null then
    v_ws := date_trunc('week', new.sent_at at time zone 'Europe/Lisbon')::date;
    insert into cadence_weeks (week_start, first_sends) values (v_ws, 1)
      on conflict (week_start) do update set first_sends = cadence_weeks.first_sends + 1;
    update tasks set progress = progress + 1,
      status = case when target is not null and progress + 1 >= target then 'feito' else status end,
      completed_at = case when target is not null and progress + 1 >= target and status <> 'feito' then now() else completed_at end
      where title like 'Cadência · Prospeção%' and due_date between v_ws and v_ws + 6;
  end if;
  if new.followup_sent_at is not null and old.followup_sent_at is null then
    v_ws := date_trunc('week', new.followup_sent_at at time zone 'Europe/Lisbon')::date;
    insert into cadence_weeks (week_start, followups) values (v_ws, 1)
      on conflict (week_start) do update set followups = cadence_weeks.followups + 1;
  end if;
  return new;
end $function$;

drop trigger if exists outreach_count_prospecting on public.outreach_recipients;
create trigger outreach_count_prospecting after update of status, sent_at, followup_sent_at on public.outreach_recipients
  for each row execute function public.outreach_count_prospecting();

-- números já enviados
with s as (
  select date_trunc('week', r.sent_at at time zone 'Europe/Lisbon')::date ws, count(*) n
  from outreach_recipients r join outreach_campaigns c on c.id = r.campaign_id
  where r.status = 'enviado' and r.sent_at is not null and coalesce(c.kind, 'comercial') = 'comercial' group by 1),
f as (
  select date_trunc('week', r.followup_sent_at at time zone 'Europe/Lisbon')::date ws, count(*) n
  from outreach_recipients r join outreach_campaigns c on c.id = r.campaign_id
  where r.followup_sent_at is not null and coalesce(c.kind, 'comercial') = 'comercial' group by 1),
w as (select coalesce(s.ws, f.ws) ws, coalesce(s.n, 0) fs, coalesce(f.n, 0) fu from s full join f on f.ws = s.ws)
insert into cadence_weeks (week_start, first_sends, followups) select ws, fs, fu from w
  on conflict (week_start) do update set first_sends = excluded.first_sends, followups = excluded.followups;

update tasks t set progress = greatest(t.progress, w.first_sends),
  status = case when t.target is not null and greatest(t.progress, w.first_sends) >= t.target then 'feito' else t.status end,
  completed_at = case when t.target is not null and greatest(t.progress, w.first_sends) >= t.target and t.status <> 'feito' then now() else t.completed_at end
  from cadence_weeks w
  where t.title like 'Cadência · Prospeção%' and t.due_date between w.week_start and w.week_start + 6 and w.first_sends > 0;

-- função semanal: começa a tarefa de prospeção com o que já saiu nessa semana; semana sem envio ≠ revisão do mês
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

-- semana de 16/11: sem envio (a newsletter ICP 1 fica para 07/12)
update public.cadence_weeks set icp = null, icp_extra = null, channel = 'newsletter',
  theme = 'Sem envio: reativação, chamadas e propostas', focus = 'Seguir respostas dos envios ICP 1 a 4; reativação', updated_at = now()
  where week_start = '2026-11-16';
