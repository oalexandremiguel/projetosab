-- v97 · Enviar faturas ao cliente a partir da plataforma (zoho-mail action invoice_mail)
alter table moloni_documents add column if not exists mailed_by uuid references profiles(id), add column if not exists mail_to text, add column if not exists mail_cc text, add column if not exists mail_from text;
