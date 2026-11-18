-- Ticket #15 · assinatura padrão dos emails: campos do perfil (o HTML gerado fica em profiles.mail_signature)
alter table public.profiles add column if not exists job_title text, add column if not exists phone2 text, add column if not exists mail_signoff text;
