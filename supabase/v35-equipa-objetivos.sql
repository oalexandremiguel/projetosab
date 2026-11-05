-- v35 · Equipa › Objetivos e impacto (só administradores)
-- Metas por pessoa e métrica, notas da reunião semanal e uma função que mede tudo num período.
-- Atribuição: uma oportunidade conta para quem fez o contacto (dono do envio comercial que a originou;
-- senão quem a criou na plataforma; nas importadas do Bigin, o responsável).
create table if not exists public.team_goals (
  id uuid primary key default gen_random_uuid(),
  person_id uuid not null references public.profiles(id) on delete cascade,
  metric text not null,
  unit text not null default 'semana' check (unit in ('semana', 'mes', 'periodo')),
  target numeric not null,
  note text,
  position int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (person_id, metric)
);
alter table public.team_goals enable row level security;
drop policy if exists team_goals_admin on public.team_goals;
create policy team_goals_admin on public.team_goals for all using (is_admin()) with check (is_admin());

create table if not exists public.team_week_notes (
  week_start date primary key,
  body text,
  updated_by uuid,
  updated_at timestamptz not null default now()
);
alter table public.team_week_notes enable row level security;
drop policy if exists team_week_notes_admin on public.team_week_notes;
create policy team_week_notes_admin on public.team_week_notes for all using (is_admin()) with check (is_admin());

create or replace function public.deal_contact_owner(d deals) returns uuid language sql stable security definer set search_path = public as $$
  select coalesce(
    (select c.owner_id from outreach_recipients r join outreach_campaigns c on c.id = r.campaign_id where r.deal_id = d.id order by r.sent_at nulls last limit 1),
    case when coalesce(d.imported, false) then d.owner_id else d.created_by end,
    d.owner_id)
$$;

create or replace function public.team_metrics(p_from date, p_to date) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare out jsonb := '{}'::jsonb; p record; m jsonb; t0 timestamptz := p_from::timestamptz; t1 timestamptz := (p_to + 1)::timestamptz;
begin
  if not is_admin() then raise exception 'Só administradores.'; end if;
  for p in select id, email, lower(split_part(email, '.', 1)) mb from profiles where status = 'ativo' and role = 'admin' loop
    with att as (select d.*, deal_contact_owner(d) who from deals d)
    select jsonb_build_object(
      'emails_comerciais', (select count(*) from outreach_recipients r join outreach_campaigns c on c.id = r.campaign_id where c.owner_id = p.id and coalesce(c.kind, 'comercial') = 'comercial' and r.sent_at >= t0 and r.sent_at < t1),
      'respostas', (select count(*) from outreach_recipients r join outreach_campaigns c on c.id = r.campaign_id where c.owner_id = p.id and coalesce(c.kind, 'comercial') = 'comercial' and r.replied_at >= t0 and r.replied_at < t1),
      'respostas_base', (select count(*) from outreach_recipients r join outreach_campaigns c on c.id = r.campaign_id where c.owner_id = p.id and coalesce(c.kind, 'comercial') = 'comercial' and r.sent_at >= t0 and r.sent_at < t1 and r.replied_at is not null),
      'emails_enviados', (select count(*) from mail_index where folder = 'Sent' and lower(mailbox) = p.mb and received_at >= t0 and received_at < t1),
      'chamadas', (select count(*) from (select called_at from outreach_recipients where call_owner_id = p.id and called_at >= t0 and called_at < t1
                                          union all select called_at from newsletter_contacts where call_owner_id = p.id and called_at >= t0 and called_at < t1) x),
      'followups', (select count(*) from deal_touches where done_by = p.id and done_at >= t0 and done_at < t1),
      'oportunidades', (select count(*) from att where who = p.id and not coalesce(imported, false) and created_at >= t0 and created_at < t1),
      'reunioes', (select count(*) from booking_requests b left join deals d on d.id = b.deal_id
                    where b.status in ('aceite', 'interno') and b.starts_at >= t0 and b.starts_at < t1 and coalesce(case when d.id is not null then deal_contact_owner(d) end, b.handled_by) = p.id),
      'propostas', (select count(*) from proposals where created_by = p.id and not coalesce(draft, false) and created_at >= t0 and created_at < t1),
      'propostas_valor', (select coalesce(sum(net), 0) from proposals where created_by = p.id and not coalesce(draft, false) and created_at >= t0 and created_at < t1),
      'adjudicadas', (select count(*) from att where who = p.id and stage = 'adjudicado' and not coalesce(imported, false) and won_at >= t0 and won_at < t1),
      'adjudicado_valor', (select coalesce(sum(coalesce(budget_client_price, value_estimate)), 0) from att where who = p.id and stage = 'adjudicado' and not coalesce(imported, false) and won_at >= t0 and won_at < t1),
      'recusadas', (select count(*) from att where who = p.id and stage = 'recusado' and not coalesce(imported, false) and stage_changed_at >= t0 and stage_changed_at < t1),
      'pipeline_valor', (select coalesce(sum(coalesce(budget_client_price, value_estimate)), 0) from att where who = p.id and stage not in ('adjudicado', 'recusado')),
      'pipeline_n', (select count(*) from att where who = p.id and stage not in ('adjudicado', 'recusado')),
      'parados', (select count(*) from att where who = p.id and stage not in ('adjudicado', 'recusado', 'por_contactar') and coalesce(next_step_date, (updated_at)::date) < current_date - 10),
      'tarefas_feitas', (select count(*) from tasks where assignee_id = p.id and status = 'feito' and completed_at >= t0 and completed_at < t1),
      'tarefas_atrasadas', (select count(*) from tasks where assignee_id = p.id and status <> 'feito' and due_date < current_date),
      'projetos', (select count(*) from projects where owner_id = p.id and deleted_at is null and status in ('preparacao', 'execucao')),
      'posts', (select count(*) from mkt_posts where owner_id = p.id and publish_date >= p_from and publish_date <= p_to and status in ('publicado', 'agendado')),
      'imprensa', (select count(*) from outreach_recipients r join outreach_campaigns c on c.id = r.campaign_id where c.owner_id = p.id and c.kind = 'imprensa' and r.sent_at >= t0 and r.sent_at < t1),
      'icp', (select coalesce(jsonb_agg(jsonb_build_object('icp', icp, 'sent', sent, 'rep', rep)), '[]'::jsonb) from (
                select coalesce(r.icp, '—') icp, count(*) sent, count(r.replied_at) rep from outreach_recipients r join outreach_campaigns c on c.id = r.campaign_id
                 where c.owner_id = p.id and coalesce(c.kind, 'comercial') = 'comercial' and r.sent_at >= t0 and r.sent_at < t1 group by 1) z)
    ) into m;
    out := out || jsonb_build_object(p.id::text, m);
  end loop;
  return out;
end $$;
revoke all on function public.team_metrics(date, date) from public, anon;
grant execute on function public.team_metrics(date, date) to authenticated;
