-- v113 · Auditório: o pedido entra sem formato (a equipa define-o antes de seguir para os Bombeiros) e o dinheiro passa sempre pela Are&Be
--   aluguer: o cliente paga à Are&Be, que paga a sala (venue_rental_price) ao espaço · arebe: o espaço fica com 20% das vendas com IVA · pagamentos com n.º de recibo
alter table public.venue_payments add column if not exists receipt_ref text;

-- substitui a venue_rental_request da v112 (nunca chegou a ser usada pelo site)
drop function if exists public.venue_rental_request(text, jsonb);
create or replace function public.venue_event_request(p_slug text, p jsonb)
returns jsonb language plpgsql security definer set search_path to 'public' as $function$
declare v venue_series; v_id uuid; d date; d2 date; rk text; fk text; cap int; v_loc text; nm text; ct text; em text; ph text; ev text; v_cl uuid; v_cn text;
begin
  select * into v from venue_series where request_slug = p_slug and request_enabled and deleted_at is null;
  if v.id is null then raise exception 'Este formulário não está disponível.'; end if;
  if coalesce(p->>'website', '') <> '' then return jsonb_build_object('ok', true); end if;
  if not coalesce((p->>'consent')::boolean, false) then raise exception 'Falta autorizar o tratamento dos dados.'; end if;
  if (select count(*) from projects where venue_series_id = v.id and venue_request is not null and created_at > now() - interval '1 day') >= 30 then
    raise exception 'Recebemos muitos pedidos hoje. Tente amanhã ou contacte-nos.'; end if;
  ct := left(trim(coalesce(p->>'contact', '')), 120);
  em := lower(left(trim(coalesce(p->>'email', '')), 160));
  ph := left(trim(coalesce(p->>'phone', '')), 40);
  ev := nullif(left(trim(coalesce(p->>'event_type', '')), 80), '');
  nm := coalesce(nullif(left(trim(coalesce(p->>'company', '')), 120), ''), ct);
  if length(ct) < 2 then raise exception 'Indique o seu nome.'; end if;
  if em !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$' then raise exception 'Indique um email válido.'; end if;
  if length(regexp_replace(ph, '[^0-9]', '', 'g')) < 9 then raise exception 'Indique um telefone válido.'; end if;
  begin d := nullif(p->>'date', '')::date; d2 := nullif(p->>'date_alt', '')::date; exception when others then raise exception 'Data inválida.'; end;
  if d is null or d < (now() at time zone 'Europe/Lisbon')::date then raise exception 'Escolha uma data futura.'; end if;
  rk := split_part(coalesce(p->>'room', ''), '|', 1); fk := split_part(coalesce(p->>'room', ''), '|', 2);
  select (f->>'capacity')::int, r->>'location' into cap, v_loc from jsonb_array_elements(v.rooms) r, jsonb_array_elements(r->'formats') f where r->>'key' = rk and f->>'key' = fk limit 1;
  if not found then rk := null; fk := null; end if;
  -- nunca duplicar contactos: usa o cliente que já tem este email
  select cc.client_id, c.name into v_cl, v_cn from client_contacts cc join clients c on c.id = cc.client_id where lower(trim(cc.email)) = em limit 1;
  insert into projects (name, project_type, business_line, status, event_date, client_id, client_name, client_contact, client_email, client_phone, owner_all,
      venue_series_id, venue_room, venue_format, ticket_capacity, location, notes, venue_request)
  values (nm || coalesce(' · ' || ev, ''), 'evento', 'Eventos', 'em_analise', d, v_cl, coalesce(v_cn, nm), ct, em, ph, true,
      v.id, rk, fk, cap, v_loc,
      'Pedido feito na página do espaço a ' || to_char(now() at time zone 'Europe/Lisbon', 'DD/MM/YYYY HH24:MI') || '.',
      jsonb_build_object('kind', 'evento', 'renter', nm, 'event_type', ev, 'contact', ct, 'email', em, 'phone', ph, 'date_alt', d2,
        'schedule', left(p->>'schedule', 120), 'audience', left(p->>'audience', 40), 'tech', left(p->>'tech', 1500), 'description', left(p->>'description', 3000), 'received_at', now()))
  returning id into v_id;
  insert into notifications(user_id, kind, title, body, url)
    select x.id, 'project', 'Pedido de data · ' || v.name, nm || ' · ' || to_char(d, 'DD/MM/YYYY') || ' · formato por definir', '#/projeto/' || v_id
    from profiles x where x.status = 'ativo' and x.role = 'admin';
  return jsonb_build_object('ok', true);
end $function$;
revoke all on function public.venue_event_request(text, jsonb) from public;
grant execute on function public.venue_event_request(text, jsonb) to anon, authenticated, service_role;

do $do$
declare s text; n text; f text;
begin
  -- emails: pedidos de eventos e alugueres usam os textos sem artista nem bilheteira
  foreach f in array array['venue_request_confirm_trg()', 'venue_decision_mail_trg()'] loop
    s := pg_get_functiondef(('public.' || f)::regprocedure);
    n := replace(s, '''deal'', new.venue_deal,', '''deal'', case when new.venue_deal = ''aluguer'' or new.venue_request->>''kind'' = ''evento'' then ''aluguer'' end,');
    if n = s then raise exception '%', f; end if;
    execute n;
  end loop;
  -- marcado por nós: 20% das vendas com IVA para o espaço
  s := pg_get_functiondef('public.venue_public_base(uuid)'::regprocedure);
  n := replace(s, 'if sh >= 100 then cp := 0;', 'if sh >= 100 then cp := 0;
    elsif r.venue_deal = ''arebe'' then cp := g * (100 - sh) / 100;');
  if n = s then raise exception 'venue_public_base'; end if;
  execute n;
end $do$;

notify pgrst, 'reload schema';
