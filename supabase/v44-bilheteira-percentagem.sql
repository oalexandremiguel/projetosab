-- Ticket #21 · espetáculos com bilheteira em que a Are&Be fica só com uma percentagem das vendas
alter table public.projects
  add column if not exists ticket_share_pct numeric check (ticket_share_pct is null or (ticket_share_pct >= 0 and ticket_share_pct <= 100)),
  add column if not exists ticket_share_party text;
comment on column public.projects.ticket_share_pct is 'Percentagem da bilheteira (sem IVA, depois das comissões) que fica para a Are&Be. Vazio = 100%.';
comment on column public.projects.ticket_share_party is 'Quem fica com o resto da bilheteira (ex.: o cliente, a sala, o artista).';
