-- v76 · Lembretes nas tarefas: hora do lembrete (remind_at); um agendamento de minuto a minuto envia a notificação push
-- a quem tem a tarefa (ou a quem a criou). Os lembretes saem também ao fim de semana: foi a pessoa que escolheu a hora.
alter table public.tasks add column if not exists remind_at timestamptz;
alter table public.tasks add column if not exists reminded_at timestamptz;
create index if not exists tasks_remind_idx on public.tasks (remind_at) where remind_at is not null and reminded_at is null;

create or replace function public.task_reminders_tick()
returns void language plpgsql security definer set search_path = public, extensions as $$
declare n int;
begin
  with due as (
    update public.tasks set reminded_at = now()
     where remind_at is not null and reminded_at is null and remind_at <= now() and status <> 'feito'
     returning id, title, project_id, coalesce(assignee_id, created_by) as uid, assign_all
  ), ins as (
    insert into public.notifications (user_id, kind, title, body, url)
    select p.id, 'task', '⏰ Lembrete: ' || d.title, coalesce((select name from public.projects where id = d.project_id), 'Tarefa'), '#/tarefas'
      from due d join public.profiles p on (d.assign_all and p.status = 'ativo') or (not d.assign_all and p.id = d.uid)
    returning 1
  ) select count(*) into n from ins;
  -- ao fim de semana o envio normal fica para segunda; os lembretes com hora marcada seguem logo
  if n > 0 and extract(isodow from (now() at time zone 'Europe/Lisbon')) > 5 then
    perform net.http_post(url := 'https://frnpnrfmcifsicvggkoz.supabase.co/functions/v1/push',
      body := jsonb_build_object('action', 'flush', 'force', true),
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', (select hook_secret from public.push_config where id = 1)),
      timeout_milliseconds := 10000);
  end if;
end $$;
revoke all on function public.task_reminders_tick() from public, anon, authenticated;
select cron.unschedule('task-reminders') where exists (select 1 from cron.job where jobname = 'task-reminders');
select cron.schedule('task-reminders', '* * * * *', 'select public.task_reminders_tick()');
