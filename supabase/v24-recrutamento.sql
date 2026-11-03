-- v24 · Recrutamento
-- Vagas (página pública), base de candidatos com consentimento RGPD (2 anos), pedidos de proposta
-- enviados pelo motor dos envios (outreach_*, kind = 'recrutamento') com página de resposta
-- (Aceito / Recuso / Proponho outro valor). A página pública e a resposta passam pela função 'recruit'.

-- vagas
create table if not exists public.recruit_jobs (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  kind text not null default 'freelancer' check (kind in ('freelancer', 'equipa', 'estagio')),
  functions text[] not null default '{}',
  location text,
  description text,
  requirements text,
  status text not null default 'aberta' check (status in ('aberta', 'fechada')),
  sort int not null default 0,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- candidatos (um por email)
create table if not exists public.recruit_candidates (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text not null,
  phone text,
  distrito text,
  city text,
  functions text[] not null default '{}',
  experience text,
  portfolio_url text,
  social text,
  daily_rate numeric,
  availability text,
  cv_path text,
  cv_name text,
  job_id uuid references public.recruit_jobs(id) on delete set null,
  source text not null default 'candidatura' check (source in ('candidatura', 'manual')),
  status text not null default 'novo' check (status in ('novo', 'interessante', 'nao_interessante', 'aprovado', 'excluido')),
  rating int check (rating between 1 and 5),
  notes text,
  supplier_id uuid references public.suppliers(id) on delete set null,
  consent_at timestamptz,
  consent_until timestamptz,
  consent_text text,
  renew_token uuid not null default gen_random_uuid(),
  renew_asked_at timestamptz,
  erase_requested_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists recruit_candidates_email_uq on public.recruit_candidates (lower(email));
create unique index if not exists recruit_candidates_renew_uq on public.recruit_candidates (renew_token);

-- histórico de candidaturas (a mesma pessoa pode candidatar-se a várias vagas)
create table if not exists public.recruit_applications (
  id uuid primary key default gen_random_uuid(),
  candidate_id uuid not null references public.recruit_candidates(id) on delete cascade,
  job_id uuid references public.recruit_jobs(id) on delete set null,
  message text,
  created_at timestamptz not null default now()
);

-- pedidos de proposta
create table if not exists public.recruit_requests (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  description text,
  event_date date,
  end_date date,
  schedule text,
  location text,
  functions text[] not null default '{}',
  offered_value numeric,
  value_unit text not null default 'dia' check (value_unit in ('dia', 'evento', 'hora')),
  deadline date,
  status text not null default 'aberto' check (status in ('aberto', 'fechado')),
  campaign_id uuid references public.outreach_campaigns(id) on delete set null,
  project_id uuid references public.projects(id) on delete set null,
  owner_id uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- respostas (uma por pessoa e pedido; o token vai no link do email)
create table if not exists public.recruit_responses (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.recruit_requests(id) on delete cascade,
  candidate_id uuid not null references public.recruit_candidates(id) on delete cascade,
  token uuid not null default gen_random_uuid(),
  answer text check (answer in ('aceito', 'recuso', 'contraproposta')),
  proposed_value numeric,
  message text,
  answered_at timestamptz,
  viewed_at timestamptz,
  selected boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (request_id, candidate_id)
);
create unique index if not exists recruit_responses_token_uq on public.recruit_responses (token);

-- envios: link pessoal de cada destinatário ({link} no texto)
alter table public.outreach_recipients add column if not exists link_url text;
alter table public.outreach_recipients add column if not exists recruit_candidate_id uuid references public.recruit_candidates(id) on delete set null;

-- acesso da equipa (a página pública usa a função 'recruit', com a chave de serviço)
do $$
declare t text;
begin
  foreach t in array array['recruit_jobs', 'recruit_candidates', 'recruit_applications', 'recruit_requests', 'recruit_responses'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_member', t);
    execute format('create policy %I on public.%I for all to authenticated using (is_member()) with check (is_member())', t || '_member', t);
    execute format('drop trigger if exists %I on public.%I', t || '_touch', t);
    if t not in ('recruit_applications') then
      execute format('create trigger %I before update on public.%I for each row execute function touch_updated_at()', t || '_touch', t);
    end if;
  end loop;
end $$;

-- CVs: privados (a equipa abre com link temporário)
insert into storage.buckets (id, name, public) values ('recruit', 'recruit', false) on conflict (id) do nothing;
drop policy if exists recruit_files_member on storage.objects;
create policy recruit_files_member on storage.objects for all to authenticated
  using (bucket_id = 'recruit' and is_member()) with check (bucket_id = 'recruit' and is_member());

-- aviso à segunda: consentimentos que expiram nos próximos 30 dias (e pedidos de apagar dados por tratar)
create or replace function public.recruit_rgpd_weekly() returns void language plpgsql security definer set search_path = public as $$
declare n_exp int; n_del int;
begin
  select count(*) into n_exp from recruit_candidates
   where status <> 'excluido' and erase_requested_at is null and consent_until is not null and consent_until < now() + interval '30 days'
     and (renew_asked_at is null or renew_asked_at < now() - interval '60 days');
  select count(*) into n_del from recruit_candidates where erase_requested_at is not null and status <> 'excluido';
  if n_exp + n_del = 0 then return; end if;
  insert into notifications (user_id, kind, title, body, url)
  select p.id, 'recrutamento', 'Recrutamento · RGPD',
    concat_ws(' · ', case when n_exp > 0 then n_exp || ' consentimento' || case when n_exp > 1 then 's' else '' end || ' a expirar: pede a renovação' end,
                     case when n_del > 0 then n_del || ' pedido' || case when n_del > 1 then 's' else '' end || ' para apagar dados' end),
    '#/recrutamento'
  from profiles p where p.role = 'admin' and p.status = 'ativo';
end $$;
revoke all on function public.recruit_rgpd_weekly() from public, anon, authenticated;

select cron.unschedule('recruit-rgpd-weekly') where exists (select 1 from cron.job where jobname = 'recruit-rgpd-weekly');
select cron.schedule('recruit-rgpd-weekly', '7 9 * * 1', 'select public.recruit_rgpd_weekly()');
