-- v26 · Chamadas: "Não atendeu" volta a aparecer noutro dia
-- call_retry_at: dia a partir do qual a chamada volta ao "Ligar hoje"; call_attempts: quantas vezes não atendeu
alter table public.outreach_recipients add column if not exists call_attempts int not null default 0;
alter table public.outreach_recipients add column if not exists call_retry_at date;
alter table public.outreach_recipients add column if not exists call_last_attempt_at timestamptz;
alter table public.newsletter_contacts add column if not exists call_attempts int not null default 0;
alter table public.newsletter_contacts add column if not exists call_retry_at date;
alter table public.newsletter_contacts add column if not exists call_last_attempt_at timestamptz;
