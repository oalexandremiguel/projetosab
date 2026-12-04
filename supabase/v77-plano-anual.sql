-- v77 · Plano anual (Financeiro → Plano): objetivos de faturação, linhas, sazonalidade, metas semanais e outros objetivos. Só administradores.
create table if not exists public.plans (
  year int primary key,
  config jsonb not null default '{}'::jsonb,
  updated_by uuid references auth.users(id) default auth.uid(),
  updated_at timestamptz not null default now()
);
alter table public.plans enable row level security;
drop policy if exists plans_admin on public.plans;
create policy plans_admin on public.plans for all to authenticated using (public.is_admin()) with check (public.is_admin());
insert into public.plans (year, config) values (2027, '{
  "base": 100000, "stretch": 115000, "profit": 15000,
  "lines": {"Audiovisual": 52, "Comunicação Digital": 31, "Agenciamento de Artistas": 17},
  "season": [4425, 3700, 5010, 6925, 11034, 8300, 7760, 6750, 7410, 7526, 6850, 7000],
  "week": {"envios": 150, "reunioes": 2, "propostas": 4, "adjudicacoes": 1.5},
  "avg_deal": 1420, "recurring": 3500, "shows": 4, "show_margin": 1000,
  "cash_reserve": 10500, "dso": 30, "close_day": 15
}'::jsonb) on conflict (year) do nothing;
