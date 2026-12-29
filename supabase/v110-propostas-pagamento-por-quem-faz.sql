-- v110 · Propostas: quem faz a proposta escolhe a forma de pagamento ou escreve outra ({key:'outra', text}). O cliente continua sem escolher.
drop trigger if exists proposals_payment_guard on public.proposals;
drop function if exists public.proposals_payment_guard();
do $m$ declare s text := pg_get_functiondef('public.accept_proposal_choices(uuid,text,text,jsonb,integer[],jsonb,text)'::regprocedure);
  r text[][] := array[
    [$k$if parts is null then p_plan := '5050';$k$, $k$if p_plan = 'outra' then parts := '[]'; elsif parts is null then p_plan := '5050';$k$],
    [$k$lbl := case p_plan when '5050' then$k$, $k$lbl := case p_plan when 'outra' then left(x.pay_plans->0->>'text', 2000) when '5050' then$k$],
    [$k$if pl is not null and coalesce(pj.project_type$k$, $k$if pl is not null and p_plan <> 'outra' and coalesce(pj.project_type$k$],
    [$k$' Pagamento: ' || lbl ||$k$, $k$' Pagamento: ' || left(lbl, 120) ||$k$]];
  i int;
begin
  for i in 1..4 loop
    if position(r[i][1] in s) = 0 then raise exception 'accept_proposal_choices mudou (%)', i; end if;
    s := replace(s, r[i][1], r[i][2]);
  end loop;
  execute s;
end $m$;
