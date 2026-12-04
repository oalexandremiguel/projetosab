-- v74 · Taxa de derrama municipal usada na estimativa de IRC (o IRC passa a ser calculado pelas taxas de PME do ano: 15 % até 50.000 € e taxa geral no resto).
alter table public.company_settings add column if not exists derrama_rate numeric not null default 1.5;
