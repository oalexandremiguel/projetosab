-- v109 · Propostas: o pagamento é o que a Are&Be define (normal: 50% + 50%). O cliente não escolhe e só administradores alteram.
do $m$ declare s text := pg_get_functiondef('public.accept_proposal_choices(uuid,text,text,jsonb,integer[],jsonb,text)'::regprocedure);
  a text := $k$select e into pl from jsonb_array_elements(x.pay_plans) e where e->>'key' = p_plan limit 1;$k$;
  b text := $k$if pl is null then raise exception 'Escolham como preferem pagar.'; end if;$k$;
  c text := $k$if parts is null then raise exception 'Este plano de pagamento não está disponível para esta data. Escolham outro.'; end if;$k$;
begin
  if position(a in s) = 0 or position(b in s) = 0 or position(c in s) = 0 then raise exception 'accept_proposal_choices mudou'; end if;
  s := replace(s, a, $k$pl := x.pay_plans -> 0; p_plan := pl->>'key'; -- o que o cliente enviar é ignorado$k$);
  s := replace(s, b, '');
  s := replace(s, c, $k$if parts is null then p_plan := '5050'; pl := '{"key":"5050"}'; parts := proposal_plan_parts(pl, v_net, v_event, null); end if; -- sem prazo para o plano: condições normais$k$);
  execute s;
end $m$;

create or replace function public.proposals_payment_guard()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if auth.uid() is null or is_admin() then return new; end if;
  if tg_op = 'UPDATE' then new.pay_plans := old.pay_plans; new.payment_terms := old.payment_terms;
  elsif coalesce(new.pay_plans->0->>'key', '') not in ('5050', 'datas') then new.pay_plans := '[{"key":"5050"}]'; end if;
  return new;
end $$;
revoke all on function public.proposals_payment_guard() from public, anon, authenticated;
drop trigger if exists proposals_payment_guard on public.proposals;
create trigger proposals_payment_guard before insert or update of pay_plans, payment_terms on public.proposals for each row execute function public.proposals_payment_guard();
