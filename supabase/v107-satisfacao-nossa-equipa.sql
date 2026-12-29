-- v107 · Satisfação do cliente: bloco "A nossa equipa". As críticas à equipa ficam à parte, só para administradores.
alter table public.feedback add column if not exists team_care integer check (team_care between 1 and 5), add column if not exists team_professional integer check (team_professional between 1 and 5), add column if not exists team_response integer check (team_response between 1 and 5), add column if not exists team_praise text;
create table if not exists public.feedback_private (feedback_id uuid primary key references public.feedback(id) on delete cascade, team_improve text not null, created_at timestamptz not null default now());
alter table public.feedback_private enable row level security;
revoke all on public.feedback_private from anon, authenticated;
grant select on public.feedback_private to authenticated;
create policy feedback_private_read on public.feedback_private for select to authenticated using (is_admin());
create or replace function public.submit_team_feedback(p_token uuid, p jsonb)
returns boolean language plpgsql security definer set search_path to 'public' as $$
declare v_project uuid; v_nps int; v_all int; v_name text; v_id uuid; v_imp text;
begin
  select id into v_project from projects where feedback_token = p_token and status <> 'cancelado' and deleted_at is null;
  if v_project is null then raise exception 'Link inválido.'; end if;
  v_nps := nullif(p->>'nps', '')::int; v_all := nullif(p->>'overall', '')::int;
  if v_nps is null or v_nps not between 0 and 10 then raise exception 'Falta a recomendação (0 a 10).'; end if;
  if v_all is null or v_all not between 1 and 5 then raise exception 'Falta a avaliação geral.'; end if;
  if (select count(*) from feedback where project_id = v_project and project_day_id is null) >= 60 then raise exception 'Este formulário já recebeu o número máximo de respostas.'; end if;
  v_name := left(nullif(trim(p->>'name'), ''), 200);
  if coalesce((p->>'testimonial')::boolean, false) and v_name is null then raise exception 'Para autorizar o testemunho, falta o nome.'; end if;
  insert into feedback (project_id, nps, rating_overall, rating_communication, rating_quality, rating_punctuality, team_care, team_professional, team_response, team_praise, liked_most, improve, again, respondent_name, respondent_role, testimonial_ok)
  values (v_project, v_nps, v_all, nullif(p->>'communication', '')::int, nullif(p->>'quality', '')::int, nullif(p->>'punctuality', '')::int,
          nullif(p->>'team_care', '')::int, nullif(p->>'team_professional', '')::int, nullif(p->>'team_response', '')::int, left(nullif(trim(p->>'team_praise'), ''), 1000),
          left(nullif(trim(p->>'liked'), ''), 4000), left(nullif(trim(p->>'improve'), ''), 4000), nullif(p->>'again', ''),
          v_name, left(nullif(trim(p->>'role'), ''), 200), coalesce((p->>'testimonial')::boolean, false)) returning id into v_id;
  v_imp := left(nullif(trim(p->>'team_improve'), ''), 4000);
  if v_imp is not null then insert into feedback_private(feedback_id, team_improve) values (v_id, v_imp); end if;
  return true;
end $$;
