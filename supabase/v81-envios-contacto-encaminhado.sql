-- v81 · Envios comerciais: contactos encaminhados (pedido do Alexandre, 09/12/2026).
-- Quando alguém responde "isto é com outra pessoa, escreva para x@y" e o email a x@y é enviado à mão,
-- o contacto entra no mesmo envio como "enviado", marcado como envio manual.
--   manual_subject: assunto do email enviado à mão (registo; a deteção automática de respostas usa o assunto do envio)
--   forwarded_from: destinatário que indicou este contacto
-- Os envios manuais não recebem o follow-up automático (followup_skip), porque o email original não saiu pela plataforma.
alter table public.outreach_recipients add column if not exists manual_subject text;
alter table public.outreach_recipients add column if not exists forwarded_from uuid references public.outreach_recipients(id) on delete set null;
