-- v105 · Satisfação: formulário do cliente para toda a equipa (sem nomes) e inquérito novo aos fornecedores, por projeto.
-- Só acrescenta: o site publicado continua a usar submit_feedback até ao próximo deploy.

-- 1) Clientes: duas respostas novas
alter table public.feedback
  add column if not exists rating_punctuality integer check (rating_punctuality between 1 and 5),
  add column if not exists again text check (again in ('sim','talvez','nao'));

create or replace function public.submit_team_feedback(p_token uuid, p jsonb)
returns boolean language plpgsql security definer set search_path to 'public' as $$
declare v_project uuid; v_nps int; v_all int; v_name text;
begin
  select id into v_project from projects where feedback_token = p_token and status <> 'cancelado' and deleted_at is null;
  if v_project is null then raise exception 'Link inválido.'; end if;
  v_nps := nullif(p->>'nps', '')::int; v_all := nullif(p->>'overall', '')::int;
  if v_nps is null or v_nps not between 0 and 10 then raise exception 'Falta a recomendação (0 a 10).'; end if;
  if v_all is null or v_all not between 1 and 5 then raise exception 'Falta a avaliação geral.'; end if;
  -- as avaliações de cada data de um pack não contam para este limite
  if (select count(*) from feedback where project_id = v_project and project_day_id is null) >= 60 then
    raise exception 'Este formulário já recebeu o número máximo de respostas.';
  end if;
  v_name := left(nullif(trim(p->>'name'), ''), 200);
  if coalesce((p->>'testimonial')::boolean, false) and v_name is null then raise exception 'Para autorizar o testemunho, falta o nome.'; end if;
  insert into feedback (project_id, nps, rating_overall, rating_communication, rating_quality, rating_punctuality,
                        liked_most, improve, again, respondent_name, respondent_role, testimonial_ok)
  values (v_project, v_nps, v_all, nullif(p->>'communication', '')::int, nullif(p->>'quality', '')::int, nullif(p->>'punctuality', '')::int,
          left(nullif(trim(p->>'liked'), ''), 4000), left(nullif(trim(p->>'improve'), ''), 4000), nullif(p->>'again', ''),
          v_name, left(nullif(trim(p->>'role'), ''), 200), coalesce((p->>'testimonial')::boolean, false));
  return true;
end $$;

-- 2) Fornecedores: um link por fornecedor e projeto
create table if not exists public.supplier_surveys (
  id uuid primary key default gen_random_uuid(),
  supplier_id uuid not null references public.suppliers(id) on delete restrict,
  project_id uuid not null references public.projects(id) on delete restrict,
  token uuid not null unique default gen_random_uuid(),
  sent_at timestamptz,
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (supplier_id, project_id)
);
create index if not exists supplier_surveys_project_idx on public.supplier_surveys(project_id);

create table if not exists public.supplier_feedback (
  id uuid primary key default gen_random_uuid(),
  survey_id uuid not null references public.supplier_surveys(id) on delete restrict,
  supplier_id uuid not null references public.suppliers(id) on delete restrict,
  project_id uuid not null references public.projects(id) on delete restrict,
  nps integer not null check (nps between 0 and 10),
  rating_info integer check (rating_info between 1 and 5),
  rating_organization integer check (rating_organization between 1 and 5),
  rating_team integer check (rating_team between 1 and 5),
  rating_conditions integer check (rating_conditions between 1 and 5),
  rating_payment integer check (rating_payment between 1 and 5),
  liked text, improve text,
  again text check (again in ('sim','talvez','nao')),
  respondent_name text,
  created_at timestamptz not null default now()
);
create index if not exists supplier_feedback_survey_idx on public.supplier_feedback(survey_id);
create index if not exists supplier_feedback_supplier_idx on public.supplier_feedback(supplier_id);
create index if not exists supplier_feedback_project_idx on public.supplier_feedback(project_id);

-- só administradores (as respostas entram apenas pela função pública)
alter table public.supplier_surveys enable row level security;
alter table public.supplier_feedback enable row level security;
revoke all on public.supplier_surveys, public.supplier_feedback from anon, authenticated;
grant select, insert, update on public.supplier_surveys to authenticated;
grant select on public.supplier_feedback to authenticated;
create policy supplier_surveys_read on public.supplier_surveys for select to authenticated using (is_admin());
create policy supplier_surveys_insert on public.supplier_surveys for insert to authenticated with check (is_admin());
create policy supplier_surveys_update on public.supplier_surveys for update to authenticated using (is_admin()) with check (is_admin());
create policy supplier_feedback_read on public.supplier_feedback for select to authenticated using (is_admin());

create or replace function public.get_supplier_survey(p_token uuid)
returns jsonb language sql stable security definer set search_path to 'public' as $$
  select jsonb_build_object('project', p.name, 'supplier', s.name, 'date', p.event_date)
  from supplier_surveys v join suppliers s on s.id = v.supplier_id join projects p on p.id = v.project_id
  where v.token = p_token and p.deleted_at is null and p.status <> 'cancelado'
$$;

create or replace function public.submit_supplier_feedback(p_token uuid, p jsonb)
returns boolean language plpgsql security definer set search_path to 'public' as $$
declare v supplier_surveys; v_nps int; v_sup text; v_proj text; v_owner uuid; v_first boolean;
begin
  select x.* into v from supplier_surveys x join projects pj on pj.id = x.project_id
   where x.token = p_token and pj.deleted_at is null and pj.status <> 'cancelado';
  if v.id is null then raise exception 'Link inválido.'; end if;
  v_nps := nullif(p->>'nps', '')::int;
  if v_nps is null or v_nps not between 0 and 10 then raise exception 'Falta a recomendação (0 a 10).'; end if;
  if (select count(*) from supplier_feedback where survey_id = v.id) >= 20 then
    raise exception 'Este formulário já recebeu o número máximo de respostas.';
  end if;
  v_first := not exists (select 1 from supplier_feedback where survey_id = v.id and nps <= 6);
  insert into supplier_feedback (survey_id, supplier_id, project_id, nps, rating_info, rating_organization, rating_team, rating_conditions, rating_payment, liked, improve, again, respondent_name)
  values (v.id, v.supplier_id, v.project_id, v_nps, nullif(p->>'info', '')::int, nullif(p->>'organization', '')::int, nullif(p->>'team', '')::int,
          nullif(p->>'conditions', '')::int, nullif(p->>'payment', '')::int,
          left(nullif(trim(p->>'liked'), ''), 4000), left(nullif(trim(p->>'improve'), ''), 4000), nullif(p->>'again', ''), left(nullif(trim(p->>'name'), ''), 200));
  select name into v_sup from suppliers where id = v.supplier_id;
  select name into v_proj from projects where id = v.project_id;
  insert into notifications(user_id, kind, title, body, url)
  select id, 'feedback', 'Avaliação de fornecedor · ' || v_sup, v_proj || ' · recomendação ' || v_nps || '/10', '#/fornecedores'
    from profiles where status = 'ativo' and role = 'admin';
  -- nota até 6: tarefa de contacto (uma por inquérito). Os membros veem as tarefas, por isso o texto não diz a nota.
  if v_nps <= 6 and v_first then
    select id into v_owner from profiles where status = 'ativo' and role = 'admin'
     order by (id = v.created_by) desc nulls last, created_at limit 1;
    insert into tasks (project_id, title, description, assignee_id, due_date, priority)
    values (v.project_id, 'Falar com ' || v_sup || ' sobre o projeto', 'Contacto de acompanhamento. Os detalhes estão em Fornecedores (só administradores).',
            v_owner, (now() at time zone 'Europe/Lisbon')::date + 2, 'alta');
  end if;
  return true;
end $$;

revoke all on function public.submit_team_feedback(uuid, jsonb), public.get_supplier_survey(uuid), public.submit_supplier_feedback(uuid, jsonb) from public;
grant execute on function public.submit_team_feedback(uuid, jsonb), public.get_supplier_survey(uuid), public.submit_supplier_feedback(uuid, jsonb) to anon, authenticated, service_role;
