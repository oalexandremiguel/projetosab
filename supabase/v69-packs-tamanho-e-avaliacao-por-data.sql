-- v69 · Packs: n.º de datas contratadas e avaliação por data (além da avaliação geral do pack, que é a do projeto)

-- quantas datas o cliente contratou (ex.: pack de 4); as datas criadas podem ser menos (ainda por marcar)
alter table public.projects add column if not exists pack_size integer;
do $$ begin
  alter table public.projects add constraint projects_pack_size_chk check (pack_size is null or pack_size between 1 and 200);
exception when duplicate_object then null; end $$;

-- link de avaliação de cada data: feedback.html?t=<project_days.feedback_token>
alter table public.project_days
  add column if not exists feedback_token uuid not null default gen_random_uuid(),
  add column if not exists feedback_sent_at timestamptz;
create unique index if not exists project_days_feedback_token_key on public.project_days(feedback_token);

alter table public.feedback add column if not exists project_day_id uuid references public.project_days(id) on delete set null;
create index if not exists feedback_project_day_idx on public.feedback(project_day_id);

-- página pública: dados da data (n.º da data e total pela ordem das datas; o total conta o tamanho do pack)
create or replace function public.get_feedback_day(p_token uuid)
returns table(project_name text, client_name text, contact_name text, day_date date, day_label text, day_num integer, day_total integer)
language sql stable security definer set search_path = public as $$
  with d as (select * from project_days where feedback_token = p_token and status <> 'cancelada'),
  live as (select x.id, row_number() over (order by x.day_date, x.created_at) n from project_days x join d on x.project_id = d.project_id where x.status <> 'cancelada')
  select p.name, p.client_name, p.client_contact, d.day_date, d.label,
         (select n::int from live where live.id = d.id),
         greatest((select count(*)::int from live), coalesce(p.pack_size, 0))
  from d join projects p on p.id = d.project_id
  where p.status <> 'cancelado' and p.deleted_at is null;
$$;

create or replace function public.submit_day_feedback(p_token uuid, p_rating_overall integer, p_rating_quality integer default null,
  p_improve text default null, p_respondent_name text default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare d record;
begin
  select x.id, x.project_id into d from project_days x join projects p on p.id = x.project_id
   where x.feedback_token = p_token and x.status <> 'cancelada' and p.status <> 'cancelado' and p.deleted_at is null;
  if d.id is null then raise exception 'Link inválido.'; end if;
  if p_rating_overall is null or p_rating_overall not between 1 and 5 then raise exception 'Falta a avaliação.'; end if;
  if (select count(*) from feedback where project_day_id = d.id) >= 10 then
    raise exception 'Este formulário já recebeu o número máximo de respostas.';
  end if;
  insert into feedback (project_id, project_day_id, kind, rating_overall, rating_quality, improve, respondent_name)
  values (d.project_id, d.id, 'data', p_rating_overall, case when p_rating_quality between 1 and 5 then p_rating_quality end,
          left(p_improve, 4000), left(p_respondent_name, 200));
  return true;
end $$;

revoke all on function public.get_feedback_day(uuid) from public;
revoke all on function public.submit_day_feedback(uuid, integer, integer, text, text) from public;
grant execute on function public.get_feedback_day(uuid) to anon, authenticated;
grant execute on function public.submit_day_feedback(uuid, integer, integer, text, text) to anon, authenticated;

-- funções internas dos packs (v68): só a base de dados as usa
revoke all on function public.project_pack_date(uuid) from public, anon, authenticated;
revoke all on function public.project_pack_date_refresh(uuid) from public, anon, authenticated;
revoke all on function public.project_pack_dates_daily() from public, anon, authenticated;
