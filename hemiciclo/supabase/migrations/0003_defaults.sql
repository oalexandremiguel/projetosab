-- Tipos de intervenção e modelos de sessão por omissão (copiados para cada assembleia; tudo editável).
create or replace function cronometro.seed_defaults(a uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not cronometro.can_access(a) and auth.uid() is not null then raise exception 'sem acesso'; end if;

  insert into cronometro.intervention_types (assembly_id, codigo, nome, tempo_fixo_s, conta_para, regras, ordem) values
    (a,'intervencao','Intervenção',null,'grupo','{}',10),
    (a,'esclarecimento_pedido','Pedido de esclarecimento',120,'nenhum','{"liga_a_anterior":true,"sugere":"esclarecimento_resposta"}',20),
    (a,'esclarecimento_resposta','Resposta a esclarecimentos',180,'nenhum','{"liga_a_anterior":true}',21),
    (a,'defesa_honra','Defesa da honra',180,'nenhum','{"liga_a_anterior":true,"sugere":"explicacoes"}',30),
    (a,'explicacoes','Explicações',120,'nenhum','{"liga_a_anterior":true}',31),
    (a,'protesto','Protesto',120,'nenhum',
      '{"max_por_grupo_por_materia":1,"nao_admitido_apos":["requerimento","recurso","esclarecimento_pedido","esclarecimento_resposta","declaracao_voto"]}',40),
    (a,'recurso','Recurso',180,'grupo','{"um_por_grupo":true}',50),
    (a,'interpelacao_mesa','Interpelação à Mesa',120,'nenhum','{}',60),
    (a,'requerimento','Requerimento',60,'nenhum','{}',70),
    (a,'declaracao_voto','Declaração de voto',120,'grupo','{}',80),
    (a,'executivo','Intervenção do Executivo',null,'executivo','{}',90),
    (a,'publico','Intervenção do público',180,'nenhum','{}',100),
    (a,'mesa_respostas','Respostas da Mesa',null,'nenhum','{}',110),
    (a,'requerentes','Representante dos requerentes',300,'nenhum','{}',120)
  on conflict (assembly_id, codigo) do nothing;

  if not exists (select 1 from cronometro.time_rule_templates where assembly_id = a) then
    insert into cronometro.time_rule_templates (assembly_id, nome, tipo_sessao, ordem, config) values
    (a, 'Sessão ordinária', 'ordinaria', 1, $j${
      "aviso_s": 30,
      "agenda": [
        {"key":"abertura","periodo":"abertura","tipo":"periodo","titulo":"Abertura dos trabalhos","fixo":true},
        {"key":"publico","periodo":"publico","tipo":"periodo","titulo":"Período de Intervenção do Público","fixo":true,"tempo_previsto_s":2700},
        {"key":"publico_resp","parent":"publico","periodo":"publico","tipo":"fase","titulo":"Respostas da Mesa","fixo":true},
        {"key":"paod","periodo":"paod","tipo":"periodo","titulo":"Período Antes da Ordem do Dia","fixo":true,"tempo_previsto_s":2700},
        {"key":"od","periodo":"ordem_do_dia","tipo":"periodo","titulo":"Período da Ordem do Dia","fixo":true},
        {"key":"p1","periodo":"ordem_do_dia","tipo":"ponto","numero":"1","titulo":"Aprovação da(s) ata(s)","fixo":true},
        {"key":"p2","periodo":"ordem_do_dia","tipo":"ponto","numero":"2","titulo":"Apreciação da Informação Escrita do Presidente da Junta","fixo":true},
        {"key":"p2a","parent":"p2","periodo":"ordem_do_dia","tipo":"fase","titulo":"Intervenção inicial do Presidente da Junta","fixo":true},
        {"key":"p2b","parent":"p2","periodo":"ordem_do_dia","tipo":"fase","titulo":"Intervenções dos membros da Assembleia","fixo":true},
        {"key":"p2c","parent":"p2","periodo":"ordem_do_dia","tipo":"fase","titulo":"Resposta do Presidente da Junta / Vogais","fixo":true},
        {"key":"p2d","parent":"p2","periodo":"ordem_do_dia","tipo":"fase","titulo":"Esclarecimentos do Presidente da Junta","fixo":true},
        {"key":"enc","periodo":"encerramento","tipo":"periodo","titulo":"Encerramento","fixo":true}
      ],
      "budgets": [
        {"ambito":"periodo","ambito_ref":"publico","segundos":2700,"segundos_alargamento":0},
        {"ambito":"periodo","ambito_ref":"paod","segundos":2700,"segundos_alargamento":900},
        {"ambito":"sessao","executivo":true,"segundos":null}
      ]
    }$j$::jsonb),
    (a, 'Sessão extraordinária', 'extraordinaria', 2, $j${
      "aviso_s": 30,
      "agenda": [
        {"key":"abertura","periodo":"abertura","tipo":"periodo","titulo":"Abertura dos trabalhos","fixo":true},
        {"key":"publico","periodo":"publico","tipo":"periodo","titulo":"Período de Intervenção do Público","fixo":true,"tempo_previsto_s":2700},
        {"key":"publico_resp","parent":"publico","periodo":"publico","tipo":"fase","titulo":"Respostas da Mesa","fixo":true},
        {"key":"od","periodo":"ordem_do_dia","tipo":"periodo","titulo":"Período da Ordem do Dia","fixo":true},
        {"key":"req","parent":"od","periodo":"ordem_do_dia","tipo":"fase","titulo":"Intervenção dos representantes dos requerentes","fixo":true,"so_cidadaos":true},
        {"key":"enc","periodo":"encerramento","tipo":"periodo","titulo":"Encerramento","fixo":true}
      ],
      "budgets": [
        {"ambito":"periodo","ambito_ref":"publico","segundos":2700,"segundos_alargamento":0},
        {"ambito":"sessao","executivo":true,"segundos":null}
      ]
    }$j$::jsonb);
  end if;
end $$;
grant execute on function cronometro.seed_defaults(uuid) to authenticated;
