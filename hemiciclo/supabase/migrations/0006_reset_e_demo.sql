-- 1) Limpar os dados de uma sessão (ensaios, testes, demonstrações).
--    Mantém a preparação (ordem de trabalhos, bolsas, inscrições do público, convidados, presenças).
--    Apaga intervenções, inscrições na fila, marcadores e eventos; repõe estados e o ecrã em "espera".
create or replace function cronometro.reset_session_data(p_session uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare a uuid; sit uuid; n bigint;
begin
  select assembly_id into a from cronometro.sessions where id = p_session;
  if a is null then raise exception 'Sessão não encontrada'; end if;
  if not cronometro.is_super_admin() then raise exception 'Só a Are&Be pode limpar dados de sessões'; end if;

  delete from cronometro.interventions where session_id = p_session;
  delete from cronometro.speaker_queue where session_id = p_session;
  delete from cronometro.markers where session_id = p_session;
  delete from cronometro.timer_events where session_id = p_session;
  delete from cronometro.sittings where session_id = p_session and numero > 1;
  update cronometro.sittings set inicio_emissao = null, estado = 'preparacao' where session_id = p_session;
  update cronometro.agenda_items set estado = 'pendente' where session_id = p_session;
  update cronometro.time_budgets set alargado = false where session_id = p_session;
  update cronometro.sessions set estado = 'preparacao' where id = p_session;

  -- ecrãs: se a assembleia está a mostrar esta sessão, volta a "A sessão vai começar".
  select id into sit from cronometro.sittings where session_id = p_session order by numero limit 1;
  n := cronometro.server_now();
  update cronometro.live_state set
    version = greatest(version + 1, n),
    overlay_version = greatest(overlay_version + 1, n),
    overlay = overlay || '{"visivel": false}'::jsonb,
    state = jsonb_build_object(
      'session_id', p_session, 'sitting_id', sit, 'item_id', null, 'intervention_id', null,
      'timer', jsonb_build_object('status','idle','started_at',null,'acc_ms',0,'alloc_ms',null,'paused_at',null,'pausas_ms',0),
      'screen', 'espera',
      'public', jsonb_build_object('screen','espera','timer',null,'aviso_ms',30000,'speaker',null,'item',null,'period',null,'balances',null))
  where assembly_id = a and (state->>'session_id' is null or state->>'session_id' = p_session::text);
end $$;
revoke all on function cronometro.reset_session_data(uuid) from public, anon, authenticated;
grant execute on function cronometro.reset_session_data(uuid) to authenticated;

-- 2) Aplicar um modelo a uma sessão no servidor (usado no seed da demo; a app faz o mesmo no cliente).
create or replace function cronometro.apply_template_sql(p_session uuid, p_template uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare s cronometro.sessions; cfg jsonb; e jsonb; ids jsonb := '{}'::jsonb; new_id uuid; o int := 0;
begin
  select * into s from cronometro.sessions where id = p_session;
  select config into cfg from cronometro.time_rule_templates where id = p_template;
  for e in select x from jsonb_array_elements(cfg->'agenda') x loop
    if coalesce((e->>'so_cidadaos')::boolean, false) and not s.convocada_por_cidadaos then continue; end if;
    o := o + 10;
    insert into cronometro.agenda_items (assembly_id, session_id, parent_id, periodo, tipo, numero, titulo, ordem, tempo_previsto_s, fixo)
    values (s.assembly_id, s.id, (ids->>(e->>'parent'))::uuid, e->>'periodo', e->>'tipo', e->>'numero', e->>'titulo', o,
            (e->>'tempo_previsto_s')::int, coalesce((e->>'fixo')::boolean, false))
    returning id into new_id;
    ids := ids || jsonb_build_object(e->>'key', new_id);
  end loop;
  for e in select x from jsonb_array_elements(coalesce(cfg->'budgets','[]'::jsonb)) x loop
    insert into cronometro.time_budgets (assembly_id, session_id, ambito, ambito_ref, executivo, segundos, segundos_alargamento)
    values (s.assembly_id, s.id, e->>'ambito',
            case when e->>'ambito' = 'ponto' then ids->>(e->>'ambito_ref') else e->>'ambito_ref' end,
            coalesce((e->>'executivo')::boolean, false), (e->>'segundos')::int, coalesce((e->>'segundos_alargamento')::int, 0));
  end loop;
  update cronometro.sessions set template_id = p_template where id = p_session;
end $$;
revoke all on function cronometro.apply_template_sql(uuid, uuid) from public, anon, authenticated;

-- 3) Bolsas proporcionais (mínimo igual + resto pelo nº de eleitos, arredondado a 15 s), como na app.
create or replace function cronometro.proportional_budgets(p_session uuid, p_ambito text, p_ref text, p_total int, p_min int)
returns void language plpgsql security definer set search_path = '' as $$
declare s cronometro.sessions; tot_seats int; n int;
begin
  select * into s from cronometro.sessions where id = p_session;
  select count(*), sum(n_eleitos) into n, tot_seats from cronometro.groups where mandate_id = s.mandate_id;
  insert into cronometro.time_budgets (assembly_id, session_id, ambito, ambito_ref, group_id, segundos)
  select s.assembly_id, s.id, p_ambito, p_ref, g.id,
         p_min + (round(((p_total - p_min * n)::numeric * g.n_eleitos / tot_seats) / 15) * 15)::int
  from cronometro.groups g where g.mandate_id = s.mandate_id;
end $$;
revoke all on function cronometro.proportional_budgets(uuid, text, text, int, int) from public, anon, authenticated;

-- 4) Assembleia de demonstração (para apresentar a potenciais clientes). Tudo fictício.
do $$
declare
  a uuid; m uuid; g uuid; i int; n int; dep int := 0; s uuid; tpl uuid; pts int;
  nomes text[] := array['Lista Azul (demo)','Lista Verde (demo)','Lista Laranja (demo)','Movimento Independente (demo)'];
  siglas text[] := array['LA','LV','LL','MI'];
  cores text[] := array['#2563EB','#16A34A','#EA580C','#7C3AED'];
  eleitos int[] := array[6,4,2,1];
begin
  insert into cronometro.assemblies (slug, nome, tipo, concelho, powered_by, theme)
  values ('assembleia-demo', 'Assembleia de Freguesia Demo', 'freguesia', null, true, $t${
    "cores": {"primaria":"#0F766E","secundaria":"#64748B","destaque":"#F59E0B","texto":"#0F172A",
              "fundo":"#FFFFFF","fundo_escuro":"#0B2530","aviso":"#F59E0B","excesso":"#DC2626"},
    "fontes": {"titulos":"Montserrat","texto":"Montserrat",
               "google":"https://fonts.googleapis.com/css2?family=Montserrat:wght@400;500;600;700&display=swap"},
    "logo_claro":"/themes/assembleia-demo/logo.svg",
    "logo_escuro":"/themes/assembleia-demo/logo-branco.svg",
    "logo_vertical":"/themes/assembleia-demo/logo-vertical.svg",
    "logo_vertical_escuro":"/themes/assembleia-demo/logo-vertical-branco.svg",
    "sala_fundo":null
  }$t$::jsonb)
  returning id into a;

  perform cronometro.seed_defaults(a);

  insert into cronometro.mandates (assembly_id, nome, inicio, fim) values (a, '2025–2029', '2025-10-01', '2029-10-01')
  returning id into m;

  for i in 1..4 loop
    insert into cronometro.groups (assembly_id, mandate_id, nome, sigla, cor, ordem, n_eleitos)
    values (a, m, nomes[i], siglas[i], cores[i], i, eleitos[i]) returning id into g;
    for n in 1..eleitos[i] loop
      dep := dep + 1;
      insert into cronometro.members (assembly_id, mandate_id, group_id, nome, papel, ordem)
      values (a, m, g, 'Deputado/a ' || dep || ' (demo)',
              case when dep = 1 then 'mesa_presidente' when dep in (2, 7) then 'mesa_secretario' else 'deputado' end, dep);
    end loop;
  end loop;
  insert into cronometro.members (assembly_id, mandate_id, group_id, nome, papel, ordem) values
    (a, m, null, 'Presidente da Junta (demo)', 'presidente_junta', 100),
    (a, m, null, 'Vogal 1 (demo)', 'vogal_executivo', 101),
    (a, m, null, 'Vogal 2 (demo)', 'vogal_executivo', 102);

  -- Sessão ordinária de demonstração, com o modelo ordinário e pontos de exemplo.
  select id into tpl from cronometro.time_rule_templates where assembly_id = a and tipo_sessao = 'ordinaria' limit 1;
  insert into cronometro.sessions (assembly_id, mandate_id, tipo, titulo, data, local, config)
  values (a, m, 'ordinaria', 'Sessão Ordinária de demonstração', current_date, 'Auditório da Junta (demo)',
          '{"aviso_s":30,"mostrar_saldos":true}')
  returning id into s;
  insert into cronometro.sittings (assembly_id, session_id, numero, data) values (a, s, 1, current_date);
  perform cronometro.apply_template_sql(s, tpl);

  select count(*) into pts from cronometro.agenda_items where session_id = s and periodo = 'ordem_do_dia' and tipo = 'ponto';
  insert into cronometro.agenda_items (assembly_id, session_id, periodo, tipo, numero, titulo, ordem)
  select a, s, 'ordem_do_dia', 'ponto', (pts + k)::text, t,
         (select max(ordem) from cronometro.agenda_items where session_id = s and periodo = 'ordem_do_dia' and parent_id is null) + k
  from (values (1, 'Plano de Atividades e Orçamento (exemplo)'), (2, 'Regulamento de apoio ao associativismo (exemplo)')) v(k, t);

  -- bolsas por grupo: PAOD 30 min e Ordem do Dia 40 min
  perform cronometro.proportional_budgets(s, 'periodo', 'paod', 1800, 180);
  perform cronometro.proportional_budgets(s, 'periodo', 'ordem_do_dia', 2400, 240);

  insert into cronometro.public_speakers (assembly_id, session_id, nome, assunto, autoriza_nome, ordem) values
    (a, s, 'Munícipe A (demo)', 'Limpeza urbana', true, 1),
    (a, s, 'Munícipe B (demo)', 'Espaços verdes', false, 2);
end $$;
