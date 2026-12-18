-- Votações registadas pela Mesa: sentido de voto de cada membro presente (a favor, contra, abstenção).
create table if not exists cronometro.votes (
  id uuid primary key,
  assembly_id uuid not null references cronometro.assemblies(id) on delete cascade,
  session_id uuid not null references cronometro.sessions(id) on delete cascade,
  sitting_id uuid references cronometro.sittings(id) on delete set null,
  agenda_item_id uuid references cronometro.agenda_items(id) on delete set null,
  titulo text not null default 'Votação',
  estado text not null default 'aberta' check (estado in ('aberta', 'fechada', 'anulada')),
  -- { "<member_id>": "favor" | "contra" | "abstencao" }
  votos jsonb not null default '{}'::jsonb,
  -- membros presentes no momento da votação (para contar quem não votou)
  presentes uuid[] not null default '{}',
  favor int not null default 0,
  contra int not null default 0,
  abstencao int not null default 0,
  resultado text,
  inicio timestamptz not null default now(),
  fim timestamptz,
  updated_at timestamptz not null default now()
);
create index if not exists votes_session_idx on cronometro.votes (session_id);

alter table cronometro.votes enable row level security;
create policy acesso on cronometro.votes for all to authenticated
  using (cronometro.can_access(assembly_id)) with check (cronometro.can_access(assembly_id));
grant select, insert, update, delete on cronometro.votes to authenticated, service_role;
