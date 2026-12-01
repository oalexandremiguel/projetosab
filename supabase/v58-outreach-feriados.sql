-- v58 (aplicada): envios comerciais não saem em feriados nacionais.
-- is_holiday_pt(date): feriados nacionais (1/1, Sexta-feira Santa, Páscoa, 25/4, 1/5, Corpo de Deus, 10/6, 15/8, 5/10, 1/11, 1/12, 8/12, 25/12).
-- outreach_holiday_guard(): corre de 5 em 5 minutos (pg_cron "outreach-feriados").
--   Em feriado: guarda o estado de cada envio em outreach_holiday_hold, põe em pausa os que estão a enviar
--   e desliga os follow-ups (a leitura de respostas continua). No dia seguinte que não seja feriado repõe tudo como estava.
-- Nota: a contagem dos dias úteis do follow-up (função outreach) ainda não desconta os feriados.

create or replace function public.easter_date(y int) returns date language plpgsql immutable as $$
declare a int; b int; c int; d int; e int; f int; g int; h int; i int; k int; l int; m int; mo int; da int;
begin
  a := y % 19; b := y / 100; c := y % 100; d := b / 4; e := b % 4; f := (b + 8) / 25; g := (b - f + 1) / 3;
  h := (19*a + b - d - g + 15) % 30; i := c / 4; k := c % 4; l := (32 + 2*e + 2*i - h - k) % 7; m := (a + 11*h + 22*l) / 451;
  mo := (h + l - 7*m + 114) / 31; da := ((h + l - 7*m + 114) % 31) + 1;
  return make_date(y, mo, da);
end $$;

create or replace function public.is_holiday_pt(d date) returns boolean language sql immutable as $$
  select to_char(d,'MM-DD') in ('01-01','04-25','05-01','06-10','08-15','10-05','11-01','12-01','12-08','12-25')
      or d in (easter_date(extract(year from d)::int) - 2, easter_date(extract(year from d)::int), easter_date(extract(year from d)::int) + 60);
$$;

create table if not exists public.outreach_holiday_hold (
  campaign_id uuid primary key references public.outreach_campaigns(id),
  prev_status text not null, prev_followup boolean not null, held_on date not null, held_at timestamptz not null default now());
alter table public.outreach_holiday_hold enable row level security;
create policy outreach_holiday_hold_members on public.outreach_holiday_hold for select using (is_member());

create or replace function public.outreach_holiday_guard() returns void language plpgsql security definer set search_path=public as $$
declare today date := (now() at time zone 'Europe/Lisbon')::date;
begin
  if is_holiday_pt(today) then
    insert into outreach_holiday_hold(campaign_id, prev_status, prev_followup, held_on)
      select id, status, coalesce(followup_enabled,false), today from outreach_campaigns
      where status = 'a_enviar' or followup_enabled
    on conflict (campaign_id) do nothing;
    update outreach_campaigns c set
      status = case when c.status = 'a_enviar' then 'pausado' else c.status end,
      followup_enabled = false,
      last_error = case when c.status = 'a_enviar' then 'Feriado nacional: o envio retoma sozinho no dia seguinte.' else c.last_error end
    where c.id in (select campaign_id from outreach_holiday_hold) and (c.status = 'a_enviar' or c.followup_enabled);
  else
    update outreach_campaigns c set
      status = case when h.prev_status = 'a_enviar' and c.status = 'pausado' then 'a_enviar' else c.status end,
      followup_enabled = case when h.prev_followup then true else c.followup_enabled end,
      last_error = case when c.last_error like 'Feriado nacional%' then null else c.last_error end
    from outreach_holiday_hold h where h.campaign_id = c.id;
    delete from outreach_holiday_hold;
  end if;
end $$;
revoke all on function public.outreach_holiday_guard() from public, anon, authenticated;

select cron.schedule('outreach-feriados', '*/5 * * * *', 'select public.outreach_holiday_guard();');
