-- v122 · Faturas de 15 em 15 dias e pontos de organização (aplicado a 31/12/2026)
-- A função faturas-quinzena corre nos dias 1 e 16 (07:17): arquiva as faturas novas que chegam por email (ficam por confirmar),
-- cria a tarefa "Faturas em falta" para cada pessoa e dá pontos à equipa interna pelo que foi organizado na quinzena anterior.
create table if not exists public.team_points (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id),
  points integer not null,
  kind text not null,          -- fatura_*, falta_resolvida, quinzena_limpa, tarefa_prazo, fatura_cliente, questionario, satisfacao, medalha_*
  ref_id text not null,        -- documento/tarefa/quinzena que deu os pontos (não se repetem)
  label text,
  period text not null,        -- quinzena: AAAA-MM-1 (1 a 15) ou AAAA-MM-2 (16 ao fim)
  created_at timestamptz not null default now(),
  unique (user_id, kind, ref_id)
);
alter table public.team_points enable row level security;
drop policy if exists team_points_read on public.team_points;
create policy team_points_read on public.team_points for select to authenticated using (is_member());

select cron.unschedule('faturas-quinzena') where exists (select 1 from cron.job where jobname = 'faturas-quinzena');
select cron.schedule('faturas-quinzena', '17 7 1,16 * *', $$
  select net.http_post(url := 'https://frnpnrfmcifsicvggkoz.supabase.co/functions/v1/faturas-quinzena',
    headers := '{"Content-Type":"application/json"}'::jsonb, timeout_milliseconds := 120000,
    body := jsonb_build_object('key', (select value from app_secrets where name = 'mail_draft_key')))
$$);
