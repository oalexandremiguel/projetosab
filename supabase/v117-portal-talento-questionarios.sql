-- v117 · Portal do talento: separador "Questionários" (ticket #32). Usa os inquéritos aos fornecedores (v105): um por projeto feito
-- com o talento. O inquérito é criado sozinho quando o talento abre o portal; as respostas continuam em supplier_feedback,
-- só para administradores. O talento só vê o projeto, o link do questionário dele e se já respondeu.
create or replace function public.talent_surveys(p_token uuid)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare t catalog_items; v_today date := (now() at time zone 'Europe/Lisbon')::date; v_ids uuid[];
begin
  select * into t from catalog_items where upload_token = p_token and upload_enabled and deleted_at is null and kind in ('artista','criador') and status <> 'apagado';
  if t.id is null or t.supplier_id is null then return '[]'::jsonb; end if;
  -- ações feitas: projeto concluído ou arquivado, todas as datas passadas (atuações) ou todos os conteúdos publicados
  select array_agg(distinct p.id) into v_ids
    from project_talents pt join projects p on p.id = pt.project_id
   where pt.talent_id = t.id and pt.deleted_at is null and pt.status = 'confirmada' and p.deleted_at is null and p.status <> 'cancelado'
     and (p.status in ('concluido','fechado')
       or (pt.role = 'atuacao' and exists (select 1 from talent_dates(p.id) d) and not exists (select 1 from talent_dates(p.id) d where d.d >= v_today))
       or (pt.role = 'conteudo' and exists (select 1 from campaign_items c where c.project_id = p.id and c.creator_id = t.id and c.kind = 'conteudo' and c.status = 'publicado')
           and not exists (select 1 from campaign_items c where c.project_id = p.id and c.creator_id = t.id and c.kind = 'conteudo' and c.status not in ('publicado','cancelado'))));
  if v_ids is null then return '[]'::jsonb; end if;
  insert into supplier_surveys (supplier_id, project_id) select t.supplier_id, x from unnest(v_ids) x on conflict (supplier_id, project_id) do nothing;
  return coalesce((select jsonb_agg(jsonb_build_object('project', p.name, 'client', p.client_name, 'date', p.event_date, 'token', v.token,
      'answered', exists (select 1 from supplier_feedback f where f.survey_id = v.id)) order by p.event_date desc nulls last, p.created_at desc)
    from supplier_surveys v join projects p on p.id = v.project_id where v.supplier_id = t.supplier_id and v.project_id = any(v_ids)), '[]'::jsonb);
end $$;
revoke all on function public.talent_surveys(uuid) from public;
grant execute on function public.talent_surveys(uuid) to anon, authenticated, service_role;
