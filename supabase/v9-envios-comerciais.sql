-- Are&Be · Plataforma interna — v9: Envios comerciais (emails individuais pelo Zoho Mail)
-- Cada envio é uma lista fixa de destinatários (copiada no momento em que é criado).
-- Um agendamento (pg_cron) chama a função "outreach" a cada minuto; a função envia
-- no máximo 1 email por remetente em cada intervalo (por defeito 2 minutos), só dentro
-- do horário definido, a partir da caixa Zoho Mail de quem criou o envio.
-- Não altera nem apaga dados existentes.

create table if not exists public.outreach_campaigns (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  owner_id uuid not null references public.profiles(id) default auth.uid(),
  subject text,
  body text,
  include_optout boolean not null default true,
  status text not null default 'rascunho' check (status in ('rascunho','a_enviar','pausado','concluido','cancelado')),
  interval_min integer not null default 2 check (interval_min between 1 and 60),
  start_hour integer not null default 9 check (start_hour between 0 and 23),
  end_hour integer not null default 18 check (end_hour between 1 and 24),
  weekdays_only boolean not null default true,
  daily_cap integer not null default 250 check (daily_cap between 1 and 2000),
  filters jsonb not null default '{}'::jsonb,
  started_at timestamptz,
  finished_at timestamptz,
  last_sent_at timestamptz,
  last_error text,
  created_by uuid references public.profiles(id) default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.outreach_recipients (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.outreach_campaigns(id) on delete cascade,
  client_id uuid references public.clients(id) on delete set null,
  contact_id uuid references public.client_contacts(id) on delete set null,
  name text,
  first_name text,
  email text not null,
  company text,
  icp text,
  position integer not null default 0,
  status text not null default 'pendente' check (status in ('pendente','a_enviar','enviado','erro','excluido')),
  claimed_at timestamptz,
  sent_at timestamptz,
  error text,
  zoho_message_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists outreach_recipients_unique_email on public.outreach_recipients (campaign_id, lower(email));
create index if not exists outreach_recipients_next on public.outreach_recipients (campaign_id, status, position);
create index if not exists outreach_recipients_email on public.outreach_recipients (lower(email), sent_at);

-- Quem pediu para não voltar a receber: nunca mais entra em nenhum envio
create table if not exists public.mail_optouts (
  email text primary key check (email = lower(trim(email))),
  reason text,
  created_by uuid references public.profiles(id) default auth.uid(),
  created_at timestamptz not null default now()
);

-- Segredo partilhado entre o agendamento e a função (sem acesso pela plataforma)
create table if not exists public.outreach_config (
  id integer primary key default 1 check (id = 1),
  hook_secret text not null default encode(extensions.gen_random_bytes(24), 'hex')
);
insert into public.outreach_config (id) values (1) on conflict (id) do nothing;

drop trigger if exists outreach_campaigns_touch on public.outreach_campaigns;
create trigger outreach_campaigns_touch before update on public.outreach_campaigns for each row execute function public.touch_updated_at();
drop trigger if exists outreach_recipients_touch on public.outreach_recipients;
create trigger outreach_recipients_touch before update on public.outreach_recipients for each row execute function public.touch_updated_at();

alter table public.outreach_campaigns enable row level security;
alter table public.outreach_recipients enable row level security;
alter table public.mail_optouts enable row level security;
alter table public.outreach_config enable row level security;

drop policy if exists outreach_campaigns_member on public.outreach_campaigns;
create policy outreach_campaigns_member on public.outreach_campaigns for all using (public.is_member()) with check (public.is_member());
drop policy if exists outreach_recipients_member on public.outreach_recipients;
create policy outreach_recipients_member on public.outreach_recipients for all using (public.is_member()) with check (public.is_member());
drop policy if exists mail_optouts_member on public.mail_optouts;
create policy mail_optouts_member on public.mail_optouts for all using (public.is_member()) with check (public.is_member());
-- outreach_config: sem políticas (só o servidor lhe acede)

-- Reserva o próximo destinatário de um envio (um de cada vez, sem duplicar)
create or replace function public.outreach_claim(p_campaign uuid)
returns setof public.outreach_recipients
language sql
security definer
set search_path to 'public'
as $$
  update public.outreach_recipients r
     set status = 'a_enviar', claimed_at = now()
   where r.id = (
     select id from public.outreach_recipients
      where campaign_id = p_campaign and status = 'pendente'
      order by position, created_at
      for update skip locked
      limit 1)
  returning r.*;
$$;
revoke all on function public.outreach_claim(uuid) from public, anon, authenticated;
grant execute on function public.outreach_claim(uuid) to service_role;

-- Agendamento: a cada minuto, só quando há envios a decorrer
select cron.schedule('outreach-tick', '* * * * *', $$
  select net.http_post(url := 'https://frnpnrfmcifsicvggkoz.supabase.co/functions/v1/outreach',
    body := '{"action":"tick"}'::jsonb,
    headers := jsonb_build_object('Content-Type','application/json','x-outreach-secret',(select hook_secret from public.outreach_config where id = 1)),
    timeout_milliseconds := 55000)
  where exists (select 1 from public.outreach_campaigns where status = 'a_enviar');
$$);

-- v9b: assinatura dos envios comerciais (HTML), por pessoa
alter table public.profiles add column if not exists mail_signature text;

-- v10: respostas, reuniões e follow-up automático (aplicado no Supabase como v10_envios_respostas_followup)
