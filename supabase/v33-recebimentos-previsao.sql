-- v33 · Recebimentos: previsão de pagamento do cliente
alter table public.client_payments add column if not exists expected_pay_date date;
comment on column public.client_payments.expected_pay_date is 'Previsão de pagamento do cliente (data em que contamos receber)';
