-- v13 · Envios comerciais: aberturas, cliques e respostas automáticas
-- (POR APLICAR em produção como migração v13_envios_aberturas_cliques; o código funciona sem ela, só não mede)
alter table public.outreach_recipients
  add column if not exists track_token uuid not null default gen_random_uuid(),
  add column if not exists tracked boolean not null default false,
  add column if not exists opened_at timestamptz,
  add column if not exists open_count integer not null default 0,
  add column if not exists clicked_at timestamptz,
  add column if not exists click_count integer not null default 0,
  add column if not exists auto_reply_at timestamptz,
  add column if not exists auto_reply_subject text;
create unique index if not exists outreach_recipients_track_token on public.outreach_recipients (track_token);
create table if not exists public.outreach_events (id bigserial primary key, recipient_id uuid not null references public.outreach_recipients(id) on delete cascade, campaign_id uuid not null references public.outreach_campaigns(id) on delete cascade, kind text not null check (kind in ('open','click')), url text, user_agent text, suspect boolean not null default false, at timestamptz not null default now());
create index if not exists outreach_events_campaign on public.outreach_events (campaign_id, kind);
alter table public.outreach_events enable row level security;
drop policy if exists outreach_events_member on public.outreach_events;
create policy outreach_events_member on public.outreach_events for select using (public.is_member());
