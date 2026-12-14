-- Demonstração: Assembleia de Freguesia de Avenidas Novas.
-- GRUPOS E NOMES FICTÍCIOS ("Grupo A", "Deputado 1"…) até haver a composição real.
do $$
declare
  a uuid; m uuid; g uuid; gs uuid[] := '{}'; i int; n int;
  nomes text[] := array['Grupo A (exemplo)','Grupo B (exemplo)','Grupo C (exemplo)','Grupo D (exemplo)','Grupo E (exemplo)'];
  siglas text[] := array['GA','GB','GC','GD','GE'];
  cores text[] := array['#6A5ACD','#00897B','#C0A000','#8D6E63','#D81B60'];
  eleitos int[] := array[7,5,3,2,2];
  dep int := 0;
begin
  insert into cronometro.assemblies (slug, nome, tipo, concelho, theme)
  values ('avenidas-novas', 'Assembleia de Freguesia de Avenidas Novas', 'freguesia', 'Lisboa', $t${
    "cores": {"primaria":"#2873B9","secundaria":"#727271","destaque":"#F39314","texto":"#1D1D1B",
              "fundo":"#FFFFFF","fundo_escuro":"#0E2A47","aviso":"#F39314","excesso":"#D7263D"},
    "fontes": {"titulos":"Josefin Sans","texto":"Josefin Sans",
               "google":"https://fonts.googleapis.com/css2?family=Josefin+Sans:wght@300;400;600;700&display=swap"},
    "logo_claro":"/themes/avenidas-novas/an-horizontal.svg",
    "logo_escuro":"/themes/avenidas-novas/an-horizontal-branco.svg",
    "logo_vertical":"/themes/avenidas-novas/an-vertical.svg",
    "logo_vertical_escuro":"/themes/avenidas-novas/an-vertical-branco.svg",
    "brasao":"/themes/avenidas-novas/brasao.webp",
    "css":"/themes/avenidas-novas/theme.css",
    "sala_fundo":null
  }$t$::jsonb)
  returning id into a;

  perform cronometro.seed_defaults(a);

  insert into cronometro.mandates (assembly_id, nome, inicio, fim) values (a, '2025–2029', '2025-10-01', '2029-10-01')
  returning id into m;

  for i in 1..5 loop
    insert into cronometro.groups (assembly_id, mandate_id, nome, sigla, cor, ordem, n_eleitos)
    values (a, m, nomes[i], siglas[i], cores[i], i, eleitos[i]) returning id into g;
    gs := gs || g;
    for n in 1..eleitos[i] loop
      dep := dep + 1;
      insert into cronometro.members (assembly_id, mandate_id, group_id, nome, papel, ordem)
      values (a, m, g, 'Deputado ' || dep || ' (exemplo)',
              case when dep = 1 then 'mesa_presidente' when dep in (8, 13) then 'mesa_secretario' else 'deputado' end,
              dep);
    end loop;
  end loop;

  insert into cronometro.members (assembly_id, mandate_id, group_id, nome, papel, ordem) values
    (a, m, null, 'Presidente da Junta (exemplo)', 'presidente_junta', 100),
    (a, m, null, 'Vogal 1 (exemplo)', 'vogal_executivo', 101),
    (a, m, null, 'Vogal 2 (exemplo)', 'vogal_executivo', 102),
    (a, m, null, 'Vogal 3 (exemplo)', 'vogal_executivo', 103);
end $$;
