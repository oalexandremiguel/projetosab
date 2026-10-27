-- v11 · ICP por pessoa de contacto e exclusão dos envios comerciais
-- (aplicada em produção como migração v11_icp_por_contacto)
-- icp: o ICP da pessoa; se vazio, conta o ICP da entidade.
-- no_outreach: fornecedores, parceiros e particulares que nunca entram numa lista de envio comercial.
alter table public.client_contacts
  add column if not exists icp text check (icp in ('icp1','icp2','icp3','icp4')),
  add column if not exists no_outreach boolean not null default false;
create index if not exists client_contacts_email_lower on public.client_contacts (lower(email));
