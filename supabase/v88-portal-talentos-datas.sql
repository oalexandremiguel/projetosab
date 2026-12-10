-- Are&Be · Portal do Talento: de onde vêm as datas de um projeto — 10/12/2026
-- Projeto normal: a data do projeto (event_date). Os pormenores (hora, local, refeições…) vêm do dia da planificação
-- com essa data, se existir; os outros dias da planificação (montagem, desmontagem…) não aparecem ao talento.
-- Pack com várias datas (multi_date): todas as datas do pack.
-- Sem data no projeto: os dias da planificação, como antes.
create or replace function public.talent_dates(p_project uuid)
 returns table (day_id uuid, d date, start_time time, end_time time, label text, venue text, address text, meals text, lodging text, parking text, status text)
 language sql stable security definer set search_path = public as $$
  with p as (select id, event_date, location, coalesce(multi_date, false) multi from projects where id = p_project)
  -- pack: todas as datas
  select pd.id, pd.day_date, pd.start_time, pd.end_time, pd.label, pd.venue, pd.address, pd.meals, pd.lodging, pd.parking, coalesce(pd.status, 'agendada')
    from project_days pd join p on p.id = pd.project_id where p.multi and pd.day_date is not null
  union all
  -- projeto normal com data: essa data, com os pormenores do dia da planificação correspondente
  select x.id, p.event_date, x.start_time, x.end_time, x.label, coalesce(x.venue, p.location), x.address, x.meals, x.lodging, x.parking, coalesce(x.status, 'agendada')
    from p left join lateral (select * from project_days pd where pd.project_id = p.id and pd.day_date = p.event_date order by pd.start_time nulls last limit 1) x on true
    where not p.multi and p.event_date is not null
  union all
  -- sem data no projeto: os dias da planificação
  select pd.id, pd.day_date, pd.start_time, pd.end_time, pd.label, pd.venue, pd.address, pd.meals, pd.lodging, pd.parking, coalesce(pd.status, 'agendada')
    from project_days pd join p on p.id = pd.project_id where not p.multi and p.event_date is null and pd.day_date is not null
$$;
