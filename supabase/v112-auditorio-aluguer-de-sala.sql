-- v112 · Espaços parceiros: três formatos por data (projects.venue_deal)
--   parceiro = espetáculo marcado pelo espaço (a Are&Be fica com 20%); arebe = marcado pela Are&Be (a Are&Be fica com 80%);
--   aluguer  = pedido de sala: valor tabelado do espaço (venue_rental_price, recebido pelo espaço) + orçamento próprio da Are&Be para audiovisuais e técnicos.
-- Datas antigas ficam com venue_deal a null (o site deduz pela percentagem).
alter table public.projects add column if not exists venue_deal text;
alter table public.projects drop constraint if exists projects_venue_deal_check;
alter table public.projects add constraint projects_venue_deal_check check (venue_deal is null or venue_deal in ('parceiro', 'arebe', 'aluguer'));
alter table public.projects add column if not exists venue_rental_price numeric;
alter table public.projects drop constraint if exists projects_venue_rental_price_check;
alter table public.projects add constraint projects_venue_rental_price_check check (venue_rental_price is null or venue_rental_price >= 0);
-- Tabela de aluguer: [{ room, label, price }]. Fica fora de rooms porque rooms vai para a landing, onde não se mostram preços.
alter table public.venue_series add column if not exists rental_rates jsonb not null default '[]'::jsonb;

-- Pedido de aluguer feito na landing (formulário "Alugar uma sala")
create or replace function public.venue_rental_request(p_slug text, p jsonb)
returns jsonb language plpgsql security definer set search_path to 'public' as $function$
declare v venue_series; v_id uuid; d date; d2 date; rk text; fk text; cap int; v_loc text; nm text; ct text; em text; ph text; ev text; v_price numeric; v_cl uuid; v_cn text;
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
  -- se a sala só tem um preço na tabela, fica já preenchido
  select case when count(*) = 1 then max((x->>'price')::numeric) end into v_price from jsonb_array_elements(v.rental_rates) x where x->>'room' = rk;
  -- nunca duplicar contactos: usa o cliente que já tem este email
  select cc.client_id, c.name into v_cl, v_cn from client_contacts cc join clients c on c.id = cc.client_id where lower(trim(cc.email)) = em limit 1;
  insert into projects (name, project_type, business_line, status, event_date, client_id, client_name, client_contact, client_email, client_phone, owner_all,
      venue_series_id, venue_room, venue_format, venue_deal, venue_rental_price, ticket_capacity, location, notes, venue_request)
  values (nm || coalesce(' · ' || ev, ' · Aluguer de sala'), 'evento', 'Audiovisual', 'em_analise', d, v_cl, coalesce(v_cn, nm), ct, em, ph, true,
      v.id, rk, fk, 'aluguer', v_price, cap, v_loc,
      'Pedido de aluguer feito na página do espaço a ' || to_char(now() at time zone 'Europe/Lisbon', 'DD/MM/YYYY HH24:MI') || '.',
      jsonb_build_object('kind', 'aluguer', 'renter', nm, 'event_type', ev, 'contact', ct, 'email', em, 'phone', ph, 'date_alt', d2,
        'schedule', left(p->>'schedule', 120), 'audience', left(p->>'audience', 40), 'tech', left(p->>'tech', 1500), 'description', left(p->>'description', 3000), 'received_at', now()))
  returning id into v_id;
  insert into notifications(user_id, kind, title, body, url)
    select x.id, 'project', 'Pedido de aluguer de sala · ' || v.name, nm || ' · ' || to_char(d, 'DD/MM/YYYY') || ' · em análise', '#/projeto/' || v_id
    from profiles x where x.status = 'ativo' and x.role = 'admin';
  return jsonb_build_object('ok', true);
end $function$;
revoke all on function public.venue_rental_request(text, jsonb) from public;
grant execute on function public.venue_rental_request(text, jsonb) to anon, authenticated, service_role;

-- Emails automáticos: dizem ao lead-confirm que é um aluguer
create or replace function public.venue_request_confirm_trg() returns trigger language plpgsql security definer set search_path to 'public' as $function$
declare v_room text;
begin
  if new.venue_request is null or coalesce(new.venue_request->>'email', '') = '' then return null; end if;
  select r->>'name' into v_room from venue_series v, jsonb_array_elements(v.rooms) r where v.id = new.venue_series_id and r->>'key' = new.venue_room limit 1;
  perform venue_lead_confirm(jsonb_build_object('kind', 'data', 'deal', new.venue_deal, 'to', new.venue_request->>'email',
    'name', coalesce(nullif(new.venue_request->>'contact', ''), new.venue_request->>'artist'), 'artist', new.venue_request->>'artist',
    'title', new.venue_request->>'title', 'company', new.venue_request->>'renter', 'event_type', new.venue_request->>'event_type', 'room', v_room, 'date', new.event_date));
  return null;
end $function$;
create or replace function public.venue_decision_mail_trg() returns trigger language plpgsql security definer set search_path to 'public' as $function$
declare v_room text;
begin
  if new.approval_decision is null or old.approval_decision is not distinct from new.approval_decision then return null; end if;
  if new.venue_request is null or coalesce(new.venue_request->>'email', '') = '' then return null; end if;
  select r->>'name' into v_room from venue_series v, jsonb_array_elements(v.rooms) r where v.id = new.venue_series_id and r->>'key' = new.venue_room limit 1;
  perform venue_lead_confirm(jsonb_build_object('kind', 'decisao', 'deal', new.venue_deal, 'decision', new.approval_decision, 'to', new.venue_request->>'email',
    'name', coalesce(nullif(new.venue_request->>'contact', ''), new.venue_request->>'artist'), 'artist', new.venue_request->>'artist',
    'title', new.venue_request->>'title', 'event_type', new.venue_request->>'event_type', 'room', v_room, 'date', new.event_date));
  return null;
end $function$;

-- Alterações pontuais em funções existentes (falha se o texto esperado não estiver lá)
do $do$
declare s text; n text;
begin
  -- painel do espaço: formato, valor da sala e parte deles nos alugueres (o orçamento da Are&Be nunca vai)
  s := pg_get_functiondef('public.venue_public_base(uuid)'::regprocedure);
  n := replace(s, 'tc := round(cp - cc, 2);', 'tc := round(cp - cc, 2);
    if r.venue_deal = ''aluguer'' then cp := round(coalesce(r.venue_rental_price, 0), 2); cc := 0; tc := cp; end if;');
  if n = s then raise exception 'venue_public_base: tc'; end if; s := n;
  n := replace(s, '''link'', case when r.upload_enabled then r.upload_token end,', '''link'', case when r.upload_enabled and r.venue_deal is distinct from ''aluguer'' then r.upload_token end,
      ''deal'', r.venue_deal, ''rental'', case when r.venue_deal = ''aluguer'' then r.venue_rental_price end,');
  if n = s then raise exception 'venue_public_base: link'; end if;
  execute n;
  -- página de aprovação
  s := pg_get_functiondef('public.venue_approval_view_base(uuid)'::regprocedure);
  n := replace(s, '''capacity'', pj.ticket_capacity,', '''capacity'', pj.ticket_capacity, ''deal'', pj.venue_deal, ''fees_by'', pj.ticket_fees_by, ''rental'', case when pj.venue_deal = ''aluguer'' then pj.venue_rental_price end,');
  if n = s then raise exception 'venue_approval_view_base'; end if;
  execute n;
  -- fatura da comissão: só os espetáculos marcados pelo espaço (nos nossos, não há comissão a faturar-lhes)
  s := pg_get_functiondef('public.moloni_commission_prepare(text,uuid)'::regprocedure);
  n := replace(s, 'p.deleted_at is null and', 'p.deleted_at is null and coalesce(p.venue_deal, ''parceiro'') = ''parceiro'' and');
  if n = s then raise exception 'moloni_commission_prepare'; end if;
  execute n;
  s := pg_get_functiondef('public.moloni_commission_drafts(text)'::regprocedure);
  n := replace(s, 'p.deleted_at is null and', 'p.deleted_at is null and coalesce(p.venue_deal, ''parceiro'') = ''parceiro'' and');
  if n = s then raise exception 'moloni_commission_drafts'; end if;
  execute n;
end $do$;
notify pgrst, 'reload schema';
