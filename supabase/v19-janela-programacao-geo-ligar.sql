-- v19 · Janela de programação das salas, localização (salas próximas da tour) e "Ligar hoje"
-- (aplicada em produção como migrações v19 e v19b, a 28/10/2026)
alter table public.clients add column if not exists prog_month int check (prog_month between 1 and 12);
alter table public.clients add column if not exists prog_note text;
alter table public.clients add column if not exists prog_last_year int;
alter table public.clients add column if not exists lat double precision;
alter table public.clients add column if not exists lon double precision;
alter table public.clients add column if not exists geo_label text;
alter table public.clients add column if not exists geo_at timestamptz;
alter table public.tour_shows add column if not exists lat double precision;
alter table public.tour_shows add column if not exists lon double precision;
alter table public.outreach_recipients add column if not exists called_at timestamptz;
alter table public.outreach_recipients add column if not exists call_note text;

-- todos os dias: entidades cujo mês de programação chegou → oportunidade "Por contactar" (ou próximo passo hoje) + aviso à equipa
create or replace function public.prog_window_tick()
 returns integer language plpgsql security definer set search_path to 'public'
as $function$
declare r record; y int := extract(year from (now() at time zone 'Europe/Lisbon'))::int; m int := extract(month from (now() at time zone 'Europe/Lisbon'))::int; n int := 0; d uuid; ct record;
  meses text[] := array['janeiro','fevereiro','março','abril','maio','junho','julho','agosto','setembro','outubro','novembro','dezembro'];
begin
  for r in select * from clients where prog_month = m and coalesce(prog_last_year, 0) < y loop
    d := null;
    select id into d from deals where client_id = r.id and stage in ('por_contactar','contactado','follow_up','em_conversa','reuniao_agendada','proposta','negociacao') order by updated_at desc limit 1;
    if d is null then
      select * into ct from client_contacts where client_id = r.id order by (email is null), created_at limit 1;
      insert into deals (name, client_id, client_name, contact_id, client_contact, client_email, client_phone, stage, source, icp, owner_all, next_step, next_step_date, notes)
      values ('Programação ' || (y + 1) || ' — ' || r.name, r.id, r.name, ct.id, ct.name, coalesce(ct.email, r.email), coalesce(ct.phone, r.phone), 'por_contactar', 'Fidelização', r.icp, true,
              'Enviar propostas para a programação de ' || (y + 1) || ' (a janela de programação abre agora)', (now() at time zone 'Europe/Lisbon')::date,
              'Criada automaticamente: esta entidade começa a escolher a programação em ' || meses[m] || coalesce('. ' || r.prog_note, '.'));
    else
      update deals set next_step = 'Enviar propostas para a programação de ' || (y + 1) || ' (a janela de programação abre agora)', next_step_date = (now() at time zone 'Europe/Lisbon')::date where id = d;
    end if;
    update clients set prog_last_year = y where id = r.id;
    n := n + 1;
  end loop;
  if n > 0 then
    insert into notifications (user_id, kind, title, body, url)
    select p.id, 'crm', n || ' entidade' || case when n = 1 then '' else 's' end || ' a abrir a programação', 'Está na altura de enviar propostas: já estão no CRM em "Por contactar" (ou com o próximo passo de hoje).', '#/crm'
    from profiles p where p.status = 'ativo';
  end if;
  return n;
end $function$;

select cron.schedule('prog-window-daily', '7 7 * * *', 'select public.prog_window_tick()');

-- localização das salas novas (função geo, Photon/OpenStreetMap): todas as semanas, segunda às 05:41 UTC
select cron.schedule('geo-weekly', '41 5 * * 1', $$ select net.http_post(url := 'https://frnpnrfmcifsicvggkoz.supabase.co/functions/v1/geo', body := '{"limit":60}'::jsonb,
  headers := jsonb_build_object('Content-Type','application/json','x-tenders-secret',(select hook_secret::text from public.tender_sync where id=1)), timeout_milliseconds := 150000) $$);
