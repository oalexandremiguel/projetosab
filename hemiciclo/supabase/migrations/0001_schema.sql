-- Cronómetro de Assembleias — schema próprio, isolado da Plataforma Interna.
create schema if not exists cronometro;

-- ---------------------------------------------------------------- assembleias e acessos
create table cronometro.assemblies (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  nome text not null,
  tipo text not null default 'freguesia' check (tipo in ('freguesia','municipal')),
  concelho text,
  theme jsonb not null default '{}'::jsonb,
  powered_by boolean not null default true,
  created_at timestamptz not null default now()
);

create table cronometro.app_admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);

create table cronometro.assembly_users (
  user_id uuid not null references auth.users(id) on delete cascade,
  assembly_id uuid not null references cronometro.assemblies(id) on delete cascade,
  role text not null default 'mesa',
  primary key (user_id, assembly_id)
);

create table cronometro.display_tokens (
  assembly_id uuid not null references cronometro.assemblies(id) on delete cascade,
  kind text not null check (kind in ('sala','overlay','operador')),
  token text not null unique default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  created_at timestamptz not null default now(),
  primary key (assembly_id, kind)
);

-- Super-admin Are&Be: tabela própria OU administrador ativo da Plataforma Interna.
create or replace function cronometro.is_super_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from cronometro.app_admins where user_id = auth.uid())
      or exists (select 1 from public.profiles where id = auth.uid() and status = 'ativo' and role = 'admin');
$$;

create or replace function cronometro.can_access(a uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select cronometro.is_super_admin()
      or exists (select 1 from cronometro.assembly_users where user_id = auth.uid() and assembly_id = a);
$$;

-- ---------------------------------------------------------------- composição
create table cronometro.mandates (
  id uuid primary key default gen_random_uuid(),
  assembly_id uuid not null references cronometro.assemblies(id) on delete cascade,
  nome text not null,
  inicio date, fim date,
  ativo boolean not null default true
);

create table cronometro.groups (
  id uuid primary key default gen_random_uuid(),
  assembly_id uuid not null references cronometro.assemblies(id) on delete cascade,
  mandate_id uuid not null references cronometro.mandates(id) on delete cascade,
  nome text not null,
  sigla text not null,
  cor text not null default '#888888',
  ordem int not null default 0,
  n_eleitos int not null default 0
);

create table cronometro.members (
  id uuid primary key default gen_random_uuid(),
  assembly_id uuid not null references cronometro.assemblies(id) on delete cascade,
  mandate_id uuid not null references cronometro.mandates(id) on delete cascade,
  group_id uuid references cronometro.groups(id) on delete set null,
  nome text not null,
  nome_ecra text,
  papel text not null default 'deputado' check (papel in
    ('deputado','mesa_presidente','mesa_secretario','presidente_junta','vogal_executivo')),
  ativo boolean not null default true,
  ordem int not null default 0,
  foto_url text
);

create table cronometro.intervention_types (
  id uuid primary key default gen_random_uuid(),
  assembly_id uuid not null references cronometro.assemblies(id) on delete cascade,
  codigo text not null,
  nome text not null,
  tempo_fixo_s int,
  conta_para text not null default 'grupo' check (conta_para in ('grupo','executivo','nenhum')),
  regras jsonb not null default '{}'::jsonb,
  ordem int not null default 0,
  ativo boolean not null default true,
  unique (assembly_id, codigo)
);

create table cronometro.time_rule_templates (
  id uuid primary key default gen_random_uuid(),
  assembly_id uuid not null references cronometro.assemblies(id) on delete cascade,
  nome text not null,
  tipo_sessao text not null default 'ordinaria' check (tipo_sessao in ('ordinaria','extraordinaria')),
  config jsonb not null default '{}'::jsonb,
  ordem int not null default 0
);

-- ---------------------------------------------------------------- sessões
create table cronometro.sessions (
  id uuid primary key default gen_random_uuid(),
  assembly_id uuid not null references cronometro.assemblies(id) on delete cascade,
  mandate_id uuid references cronometro.mandates(id),
  tipo text not null default 'ordinaria' check (tipo in ('ordinaria','extraordinaria')),
  convocada_por_cidadaos boolean not null default false,
  titulo text not null,
  data date not null default current_date,
  local text,
  estado text not null default 'preparacao' check (estado in ('preparacao','em_curso','suspensa','encerrada')),
  template_id uuid references cronometro.time_rule_templates(id) on delete set null,
  config jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table cronometro.sittings (
  id uuid primary key default gen_random_uuid(),
  assembly_id uuid not null references cronometro.assemblies(id) on delete cascade,
  session_id uuid not null references cronometro.sessions(id) on delete cascade,
  numero int not null default 1,
  data date not null default current_date,
  inicio_emissao timestamptz,
  estado text not null default 'preparacao'
);

create table cronometro.attendance (
  sitting_id uuid not null references cronometro.sittings(id) on delete cascade,
  member_id uuid not null references cronometro.members(id) on delete cascade,
  assembly_id uuid not null references cronometro.assemblies(id) on delete cascade,
  presente boolean not null default true,
  substitui_member_id uuid references cronometro.members(id),
  primary key (sitting_id, member_id)
);

create table cronometro.guests (
  id uuid primary key default gen_random_uuid(),
  assembly_id uuid not null references cronometro.assemblies(id) on delete cascade,
  session_id uuid not null references cronometro.sessions(id) on delete cascade,
  nome text not null,
  qualidade text,
  mostrar_nome boolean not null default true
);

create table cronometro.agenda_items (
  id uuid primary key default gen_random_uuid(),
  assembly_id uuid not null references cronometro.assemblies(id) on delete cascade,
  session_id uuid not null references cronometro.sessions(id) on delete cascade,
  parent_id uuid references cronometro.agenda_items(id) on delete cascade,
  periodo text not null check (periodo in ('abertura','publico','paod','ordem_do_dia','encerramento')),
  tipo text not null default 'ponto' check (tipo in ('periodo','ponto','assunto','fase')),
  numero text,
  titulo text not null,
  ordem int not null default 0,
  tempo_previsto_s int,
  fixo boolean not null default false,
  estado text not null default 'pendente' check (estado in ('pendente','em_curso','concluido'))
);

create table cronometro.time_budgets (
  id uuid primary key default gen_random_uuid(),
  assembly_id uuid not null references cronometro.assemblies(id) on delete cascade,
  session_id uuid not null references cronometro.sessions(id) on delete cascade,
  ambito text not null check (ambito in ('sessao','periodo','ponto')),
  ambito_ref text,            -- periodo: 'publico'|'paod'|'ordem_do_dia'; ponto: agenda_item_id
  group_id uuid references cronometro.groups(id) on delete cascade,
  executivo boolean not null default false,
  segundos int,               -- null = sem limite (só conta)
  segundos_alargamento int not null default 0,
  alargado boolean not null default false
);

create table cronometro.public_speakers (
  id uuid primary key default gen_random_uuid(),
  assembly_id uuid not null references cronometro.assemblies(id) on delete cascade,
  session_id uuid not null references cronometro.sessions(id) on delete cascade,
  nome text not null,
  assunto text,
  autoriza_nome boolean not null default false,
  ordem int not null default 0,
  estado text not null default 'inscrito'
);

create table cronometro.speaker_queue (
  id uuid primary key default gen_random_uuid(),
  assembly_id uuid not null references cronometro.assemblies(id) on delete cascade,
  session_id uuid not null references cronometro.sessions(id) on delete cascade,
  agenda_item_id uuid not null references cronometro.agenda_items(id) on delete cascade,
  member_id uuid references cronometro.members(id) on delete cascade,
  guest_id uuid references cronometro.guests(id) on delete cascade,
  public_speaker_id uuid references cronometro.public_speakers(id) on delete cascade,
  group_id uuid references cronometro.groups(id) on delete set null,
  intervention_type_id uuid references cronometro.intervention_types(id),
  em_resposta_a uuid,
  ordem double precision not null default 0,
  estado text not null default 'inscrito' check (estado in ('inscrito','retirado','feito')),
  created_at timestamptz not null default now()
);

create table cronometro.interventions (
  id uuid primary key,        -- gerado no cliente (idempotente offline)
  assembly_id uuid not null references cronometro.assemblies(id) on delete cascade,
  session_id uuid not null references cronometro.sessions(id) on delete cascade,
  sitting_id uuid references cronometro.sittings(id) on delete cascade,
  agenda_item_id uuid references cronometro.agenda_items(id) on delete set null,
  queue_id uuid,
  member_id uuid references cronometro.members(id) on delete set null,
  guest_id uuid references cronometro.guests(id) on delete set null,
  public_speaker_id uuid references cronometro.public_speakers(id) on delete set null,
  group_id uuid references cronometro.groups(id) on delete set null,
  intervention_type_id uuid references cronometro.intervention_types(id),
  conta_para text,
  orador_nome text,
  em_resposta_a uuid,
  inicio timestamptz,
  fim timestamptz,
  duracao_s numeric,
  pausas_s numeric default 0,
  atribuido_s numeric,
  excesso_s numeric default 0,
  anulada boolean not null default false,
  updated_at timestamptz not null default now()
);

create table cronometro.markers (
  id uuid primary key,
  assembly_id uuid not null references cronometro.assemblies(id) on delete cascade,
  session_id uuid not null references cronometro.sessions(id) on delete cascade,
  sitting_id uuid references cronometro.sittings(id) on delete cascade,
  tipo text not null,         -- emissao|abertura|periodo|ponto|votacao|intervalo|retoma|encerramento|orador
  titulo text not null,
  ref uuid,
  ts timestamptz not null
);

create table cronometro.timer_events (
  id uuid primary key,
  assembly_id uuid not null references cronometro.assemblies(id) on delete cascade,
  session_id uuid references cronometro.sessions(id) on delete cascade,
  tipo text not null,
  payload jsonb not null default '{}'::jsonb,
  client_ts timestamptz not null,
  received_at timestamptz not null default now()
);

-- Estado ao vivo: uma linha por assembleia. state = escrito pela Mesa; overlay = Mesa ou operador.
create table cronometro.live_state (
  assembly_id uuid primary key references cronometro.assemblies(id) on delete cascade,
  session_id uuid references cronometro.sessions(id) on delete set null,
  version bigint not null default 0,
  state jsonb not null default '{}'::jsonb,
  overlay jsonb not null default '{"visivel":false,"modo":"orador","posicao":"inferior-esquerdo","escala":1}'::jsonb,
  overlay_version bigint not null default 0,
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- índices
create index on cronometro.groups (mandate_id);
create index on cronometro.members (mandate_id);
create index on cronometro.agenda_items (session_id);
create index on cronometro.speaker_queue (agenda_item_id);
create index on cronometro.interventions (session_id);
create index on cronometro.markers (session_id);
create index on cronometro.time_budgets (session_id);
create index on cronometro.timer_events (session_id);

-- ---------------------------------------------------------------- RLS
do $$
declare t text;
begin
  foreach t in array array['assemblies','assembly_users','display_tokens','mandates','groups','members',
    'intervention_types','time_rule_templates','sessions','sittings','attendance','guests','agenda_items',
    'time_budgets','public_speakers','speaker_queue','interventions','markers','timer_events','live_state','app_admins']
  loop
    execute format('alter table cronometro.%I enable row level security', t);
  end loop;
  foreach t in array array['mandates','groups','members','intervention_types','time_rule_templates','sessions',
    'sittings','attendance','guests','agenda_items','time_budgets','public_speakers','speaker_queue',
    'interventions','markers','timer_events','live_state','display_tokens']
  loop
    execute format('create policy acesso on cronometro.%I for all to authenticated
      using (cronometro.can_access(assembly_id)) with check (cronometro.can_access(assembly_id))', t);
  end loop;
end $$;

create policy ler on cronometro.assemblies for select to authenticated using (cronometro.can_access(id));
create policy admin_escreve on cronometro.assemblies for all to authenticated
  using (cronometro.is_super_admin()) with check (cronometro.is_super_admin());
create policy ler_proprio on cronometro.assembly_users for select to authenticated
  using (user_id = auth.uid() or cronometro.is_super_admin());
create policy admin_escreve on cronometro.assembly_users for all to authenticated
  using (cronometro.is_super_admin()) with check (cronometro.is_super_admin());
create policy admin on cronometro.app_admins for all to authenticated
  using (cronometro.is_super_admin()) with check (cronometro.is_super_admin());

-- Só os tokens podem ser regenerados por quem gere a assembleia; o resto do estado ao vivo também.
grant usage on schema cronometro to anon, authenticated, service_role;
grant select, insert, update, delete on all tables in schema cronometro to authenticated, service_role;
revoke all on all tables in schema cronometro from anon;   -- os ecrãs públicos só usam funções
alter default privileges in schema cronometro grant select, insert, update, delete on tables to authenticated, service_role;
