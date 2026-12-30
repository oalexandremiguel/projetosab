-- v114 · Auditório: avaliação do espaço para toda a equipa, com recomendação obrigatória e o bloco "A equipa da Are&Be".
-- Só acrescenta: submit_venue_feedback fica para as páginas antigas ainda abertas.
create or replace function public.submit_venue_team_feedback(p_token uuid, p jsonb)
returns boolean language plpgsql security definer set search_path to 'public' as $$
declare pj projects; v_nps int; v_all int; v_name text; v_id uuid; v_imp text; k text; a jsonb := '{}'::jsonb; n int;
begin
  select * into pj from projects where upload_token = p_token and upload_enabled and deleted_at is null and status <> 'cancelado';
  if pj.id is null or pj.venue_series_id is null then raise exception 'Link inválido.'; end if;
  if pj.event_date is null or pj.event_date > (now() at time zone 'Europe/Lisbon')::date then raise exception 'A avaliação abre no dia do evento.'; end if;
  v_nps := nullif(p->>'nps', '')::int; v_all := nullif(p->>'overall', '')::int;
  if v_nps is null or v_nps not between 0 and 10 then raise exception 'Falta a recomendação (0 a 10).'; end if;
  if v_all is null or v_all not between 1 and 5 then raise exception 'Falta a avaliação geral.'; end if;
  if (select count(*) from feedback where project_id = pj.id and kind = 'sala') >= 60 then raise exception 'Este formulário já recebeu o número máximo de respostas.'; end if;
  v_name := left(nullif(trim(p->>'name'), ''), 200);
  if coalesce((p->>'testimonial')::boolean, false) and v_name is null then raise exception 'Para autorizar o testemunho, falta o nome.'; end if;
  foreach k in array array['schedule', 'room', 'front', 'promo'] loop
    n := nullif(p->>k, '')::int; if n between 1 and 5 then a := a || jsonb_build_object(k, n); end if;
  end loop;
  if p->>'again' in ('Sim', 'Talvez', 'Não') then a := a || jsonb_build_object('again', p->>'again'); end if;
  insert into feedback (project_id, kind, answers, nps, rating_overall, rating_communication, rating_quality, team_care, team_professional, team_response, team_praise,
                        liked_most, liked_least, improve, respondent_name, respondent_role, testimonial_ok)
  values (pj.id, 'sala', a, v_nps, v_all, nullif(p->>'communication', '')::int, nullif(p->>'quality', '')::int,
          nullif(p->>'team_care', '')::int, nullif(p->>'team_professional', '')::int, nullif(p->>'team_response', '')::int, left(nullif(trim(p->>'team_praise'), ''), 1000),
          left(nullif(trim(p->>'liked'), ''), 4000), left(nullif(trim(p->>'problem'), ''), 4000), left(nullif(trim(p->>'improve'), ''), 4000),
          v_name, left(nullif(trim(p->>'role'), ''), 200), coalesce((p->>'testimonial')::boolean, false)) returning id into v_id;
  v_imp := left(nullif(trim(p->>'team_improve'), ''), 4000);
  if v_imp is not null then insert into feedback_private(feedback_id, team_improve) values (v_id, v_imp); end if;
  return true;   -- o aviso à equipa sai do trigger feedback_notify
end $$;
revoke all on function public.submit_venue_team_feedback(uuid, jsonb) from public;
grant execute on function public.submit_venue_team_feedback(uuid, jsonb) to anon, authenticated, service_role;
