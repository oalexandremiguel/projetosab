-- v37 · Calendário de Marketing: marcar uma publicação como "publicado" regista uma tarefa feita (aplicado diretamente no Supabase em 25/11/2026)
alter table public.tasks add column if not exists mkt_post_id uuid references public.mkt_posts(id) on delete cascade;
create index if not exists tasks_mkt_post_id_idx on public.tasks(mkt_post_id) where mkt_post_id is not null;

create or replace function public.mkt_post_task_sync() returns trigger
language plpgsql security definer set search_path to 'public' as $$
declare v_ch text;
begin
  if new.status = 'publicado' and (tg_op = 'INSERT' or old.status is distinct from 'publicado') then
    if not exists (select 1 from tasks where mkt_post_id = new.id) then
      v_ch := concat_ws(' + ', case when new.ch_ig then 'Instagram' end, case when new.ch_fb then 'Facebook' end, case when new.ch_li then 'LinkedIn' end);
      insert into tasks (title, description, assignee_id, due_date, priority, status, mkt_post_id, created_by)
      values ('Publicado nas redes: ' || new.title,
              concat_ws(E'\n', nullif(v_ch, ''), nullif(new.format, ''), 'Registado automaticamente a partir do calendário de Marketing.'),
              coalesce(new.owner_id, auth.uid(), new.created_by),
              coalesce(new.publish_date, (now() at time zone 'Europe/Lisbon')::date),
              'normal', 'feito', new.id, auth.uid());
    end if;
  elsif tg_op = 'UPDATE' and old.status = 'publicado' and new.status is distinct from 'publicado' then
    delete from tasks where mkt_post_id = new.id;
  end if;
  return null;
end $$;

drop trigger if exists mkt_post_task_sync on public.mkt_posts;
create trigger mkt_post_task_sync after insert or update of status on public.mkt_posts
for each row execute function public.mkt_post_task_sync();
