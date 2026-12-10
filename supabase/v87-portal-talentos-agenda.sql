-- Are&Be · Portal do Talento: a agenda mostra as datas de todos os projetos (atuação e conteúdos) — 10/12/2026
-- Antes, só as participações de atuação traziam datas, e só os artistas podiam ligar o calendário.
do $$
declare d text;
begin
  select pg_get_functiondef('public.talent_portal(uuid)'::regprocedure) into d;
  d := replace(d, $x$'dates', case when pt.role = 'atuacao' then coalesce((select jsonb_agg(to_jsonb(d) order by d.d, d.start_time) from talent_dates(p.id) d), '[]'::jsonb) else '[]'::jsonb end,$x$,
                  $x$'dates', coalesce((select jsonb_agg(to_jsonb(d) order by d.d, d.start_time) from talent_dates(p.id) d), '[]'::jsonb),$x$);
  d := replace(d, $x$'busy', case when t.kind = 'artista' then t.ical_busy else '[]'::jsonb end,$x$, $x$'busy', t.ical_busy,$x$);
  if d !~ $x$'dates', coalesce$x$ or d ~ $x$t.kind = 'artista' then t.ical_busy$x$ then raise exception 'talent_portal: texto não encontrado'; end if;
  execute d;

  select pg_get_functiondef('public.talent_set_ical(uuid, text)'::regprocedure) into d;
  d := replace(d, $x$  if t.kind <> 'artista' then raise exception 'Só para artistas.'; end if;
$x$, '');
  if d ~ 'Só para artistas' then raise exception 'talent_set_ical: texto não encontrado'; end if;
  execute d;
end $$;
