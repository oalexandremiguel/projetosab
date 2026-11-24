-- v47 · Painel de chamada (ticket #26). Aditivo: nada é apagado.
-- Cada chamada feita no painel fica registada em call_logs, ligada ao destinatário do envio/newsletter,
-- ao cliente e ao contacto (novo ou existente). Cada envio e cada newsletter pode ter um script de chamada.
alter table public.outreach_campaigns add column if not exists call_script_id uuid references public.documents(id) on delete set null;
alter table public.newsletters add column if not exists call_script_id uuid references public.documents(id) on delete set null;
alter table public.outreach_recipients add column if not exists call_retry_time text;
alter table public.newsletter_contacts add column if not exists call_retry_time text;

create table if not exists public.call_logs (
  id uuid primary key default gen_random_uuid(),
  src text not null default 'out' check (src in ('out', 'nl')),
  recipient_id uuid,            -- outreach_recipients.id (src 'out') ou newsletter_contacts.id (src 'nl')
  campaign_id uuid,             -- outreach_campaigns.id
  newsletter_id uuid,
  client_id uuid references public.clients(id) on delete set null,
  contact_id uuid references public.client_contacts(id) on delete set null,
  phone text,
  answered boolean not null default true,
  spoke_with text,
  spoke_role text,
  objections text[] not null default '{}',
  notes text,
  outcome text,                 -- interessado, reuniao, ligar_depois, sem_interesse, nao_atendeu, outro
  callback_at timestamptz,
  script_id uuid references public.documents(id) on delete set null,
  deal_id uuid,
  created_by uuid default auth.uid() references public.profiles(id),
  created_at timestamptz not null default now()
);
create index if not exists call_logs_recipient on public.call_logs (recipient_id);
create index if not exists call_logs_client on public.call_logs (client_id);
create index if not exists call_logs_contact on public.call_logs (contact_id);
alter table public.call_logs enable row level security;
drop policy if exists call_logs_member on public.call_logs;
create policy call_logs_member on public.call_logs for all using (is_member()) with check (is_member());
