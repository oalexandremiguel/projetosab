-- v92 · Registo detalhado em todos os links para clientes (pedido do Alexandre, 10/12/2026), ligado já e sem botão:
-- propostas (proposta.html), fichas e catálogos (kit.html, catalogo.html), resumo do espaço parceiro (parceiro.html)
-- e links das datas de bilheteira (upload.html).
-- Cada abertura guarda: aparelho, browser, identificador anónimo do aparelho, cidade, código postal, região, país,
-- rede (operador/empresa) e zona no mapa. O IP não é guardado. iCloud Private Relay/VPN ficam assinalados.
-- O mesmo browser volta a contar ao fim de 5 minutos. As aberturas antigas ficam e ganham o browser (lido do user_agent);
-- a localização das antigas não existe (não se guardava o IP), por isso fica vazia.
-- Não apaga dados.

-- 1) colunas novas nas três tabelas de aberturas
alter table public.proposal_views add column if not exists visitor_id text, add column if not exists browser text,
  add column if not exists city text, add column if not exists region text, add column if not exists country text,
  add column if not exists network text, add column if not exists postal text, add column if not exists lat numeric, add column if not exists lon numeric;
alter table public.client_link_views add column if not exists visitor_id text, add column if not exists browser text,
  add column if not exists city text, add column if not exists region text, add column if not exists country text,
  add column if not exists network text, add column if not exists postal text, add column if not exists lat numeric, add column if not exists lon numeric;
alter table public.catalog_items alter column view_detail set default true;
update public.catalog_items set view_detail = true where not view_detail;

-- 2) ajudantes comuns
create or replace function public.ua_device(p_ua text) returns text language sql immutable as $$
  select case when p_ua ~* 'iphone' then 'iPhone' when p_ua ~* 'ipad' then 'iPad' when p_ua ~* 'android' then 'Android'
              when p_ua ~* 'macintosh' then 'Mac' when p_ua ~* 'windows' then 'Windows' when p_ua ~* 'linux' then 'Linux' else 'outro' end $$;
create or replace function public.ua_browser(p_ua text) returns text language sql immutable as $$
  select case when p_ua ~* 'edg/' then 'Edge' when p_ua ~* 'samsungbrowser' then 'Samsung Internet' when p_ua ~* 'opr/|opera' then 'Opera'
              when p_ua ~* 'firefox|fxios' then 'Firefox' when p_ua ~* 'instagram' then 'Instagram' when p_ua ~* 'fban|fbav' then 'Facebook'
              when p_ua ~* 'linkedinapp' then 'LinkedIn' when p_ua ~* 'outlook' then 'Outlook'
              when p_ua ~* 'chrome|crios' then 'Chrome' when p_ua ~* 'safari' then 'Safari' else null end $$;
create or replace function public.ua_is_bot(p_ua text) returns boolean language sql immutable as $$
  select coalesce(p_ua, '') = '' or p_ua ~* '(bot\M|bot/|crawl|spider|preview|scan|safelinks|safe-links|barracuda|mimecast|proofpoint|fortinet|forcepoint|symantec|trendmicro|sophos|cisco|curl|wget|python|go-http|java/|okhttp|headless|phantom|slurp|facebookexternalhit|whatsapp|linkexpander|validator|lighthouse)' $$;

-- localização aproximada de quem fez o pedido (cabeçalhos do Supabase → ipapi.co). Nunca falha: devolve {} se não conseguir.
create or replace function public.request_geo() returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare v_h json; v_ip text; g jsonb; v_net text; v_city text; r jsonb := '{}'::jsonb;
begin
  begin
    v_h := nullif(current_setting('request.headers', true), '')::json;
    v_ip := trim(coalesce(v_h->>'cf-connecting-ip', v_h->>'x-real-ip', split_part(coalesce(v_h->>'x-forwarded-for', ''), ',', 1)));
    if v_ip !~ '^[0-9a-fA-F:.]{3,45}$' then return r; end if;
    perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '2500');
    select case when status = 200 then content::jsonb end into g from extensions.http_get('https://ipapi.co/' || v_ip || '/json/');
    if g is null or coalesce((g->>'error')::boolean, false) then return r; end if;
    v_net := left(coalesce(nullif(g->>'org', ''), g->>'asn'), 120); v_city := left(g->>'city', 80);
    if v_net ~* 'cloudflare|akamai|fastly|apple' then
      return jsonb_build_object('city', v_city || ' (aprox.)', 'region', left(g->>'region', 80), 'country', left(g->>'country_name', 80),
        'network', 'iCloud Private Relay / VPN · localização escondida pelo aparelho');
    end if;
    return jsonb_build_object('city', v_city, 'region', left(g->>'region', 80), 'country', left(g->>'country_name', 80), 'network', v_net,
      'postal', left(g->>'postal', 12), 'lat', round((g->>'latitude')::numeric, 3), 'lon', round((g->>'longitude')::numeric, 3));
  exception when others then return r;
  end;
end $function$;
revoke all on function public.request_geo() from public, anon, authenticated;

create or replace function public.geo_txt(g jsonb) returns text language sql immutable as $$
  select nullif(concat_ws(', ', nullif(concat_ws(' ', g->>'city', '(' || (g->>'postal') || ')'), ''), g->>'country'), '') $$;

-- 3) propostas
drop function if exists public.log_proposal_view(uuid, text);
create or replace function public.log_proposal_view(p_token uuid, p_ua text default null, p_vid text default null)
 returns void language plpgsql security definer set search_path to 'public'
as $function$
declare x proposals; v_ua text := left(coalesce(p_ua, ''), 400); v_vid text := left(nullif(trim(coalesce(p_vid, '')), ''), 64);
  v_dev text; v_br text; v_bot boolean; v_prev timestamptz; v_url text; v_owner uuid; g jsonb := '{}'::jsonb;
begin
  select * into x from proposals where accept_token = p_token;
  if x.id is null or x.approval_status <> 'aprovado' then return; end if;
  v_bot := ua_is_bot(v_ua); v_dev := ua_device(v_ua); v_br := ua_browser(v_ua);
  if exists (select 1 from proposal_views where proposal_id = x.id and user_agent = v_ua and viewed_at > now() - interval '5 minutes') then return; end if;
  if not v_bot then g := request_geo(); end if;
  insert into proposal_views(proposal_id, device, user_agent, suspect, visitor_id, browser, city, region, country, network, postal, lat, lon)
    values (x.id, v_dev, v_ua, v_bot, v_vid, v_br, g->>'city', g->>'region', g->>'country', g->>'network', g->>'postal', (g->>'lat')::numeric, (g->>'lon')::numeric);
  if v_bot then return; end if;
  v_prev := x.last_viewed_at;
  update proposals set view_count = view_count + 1, viewed_at = coalesce(viewed_at, now()), last_viewed_at = now(), last_view_device = v_dev where id = x.id;
  -- aviso: na primeira abertura e depois no máximo uma vez a cada 6 horas (como antes)
  if v_prev is null or v_prev < now() - interval '6 hours' then
    if x.deal_id is not null then select owner_id into v_owner from deals where id = x.deal_id; end if;
    v_url := case when x.deal_id is not null then '#/oportunidade/' || x.deal_id when x.project_id is not null then '#/projeto/' || x.project_id else '#/crm' end;
    insert into notifications(user_id, kind, title, body, url)
      select p.id, 'crm', 'Proposta ' || coalesce(x.number, '') || ' aberta pelo cliente',
             coalesce(x.title, '') || ' · aberta agora (' || concat_ws(' · ', v_dev, v_br, geo_txt(g)) || ')' || case when v_prev is null then ', pela primeira vez.' else ', ' || (x.view_count + 1) || '.ª vez.' end, v_url
      from profiles p where p.status = 'ativo' and (p.role = 'admin' or p.id in (v_owner, x.created_by, x.submitted_by));
  end if;
end $function$;
revoke all on function public.log_proposal_view(uuid, text, text) from public;
grant execute on function public.log_proposal_view(uuid, text, text) to anon, authenticated;

-- 4) resumo do espaço parceiro e links das datas de bilheteira
drop function if exists public.log_client_link_view(text, uuid, text);
create or replace function public.log_client_link_view(p_kind text, p_token uuid, p_ua text default null, p_vid text default null)
 returns void language plpgsql security definer set search_path to 'public'
as $function$
declare v venue_series; pj projects; v_ua text := left(coalesce(p_ua, ''), 400); v_vid text := left(nullif(trim(coalesce(p_vid, '')), ''), 64);
  v_dev text; v_br text; v_bot boolean; v_n int; v_title text; v_url text; g jsonb := '{}'::jsonb;
begin
  if p_kind = 'resumo' then
    select * into v from venue_series where share_token = p_token and share_enabled and deleted_at is null;
    if v.id is null then return; end if;
  elsif p_kind = 'data' then
    select * into pj from projects where upload_token = p_token and upload_enabled and project_type = 'bilheteira' and deleted_at is null;
    if pj.id is null then return; end if;
  else return; end if;
  v_bot := ua_is_bot(v_ua); v_dev := ua_device(v_ua); v_br := ua_browser(v_ua);
  if exists (select 1 from client_link_views where kind = p_kind and user_agent = v_ua and viewed_at > now() - interval '5 minutes'
             and (venue_series_id = v.id or project_id = pj.id)) then return; end if;
  if not v_bot then g := request_geo(); end if;
  insert into client_link_views(kind, venue_series_id, project_id, device, user_agent, suspect, visitor_id, browser, city, region, country, network, postal, lat, lon)
    values (p_kind, v.id, pj.id, v_dev, v_ua, v_bot, v_vid, v_br, g->>'city', g->>'region', g->>'country', g->>'network', g->>'postal', (g->>'lat')::numeric, (g->>'lon')::numeric);
  if v_bot then return; end if;
  if p_kind = 'resumo' then
    update venue_series set view_count = view_count + 1, last_viewed_at = now(), last_view_device = v_dev where id = v.id returning view_count into v_n;
    v_title := coalesce(v.client_name, 'Cliente') || ' abriu o resumo · ' || v.name; v_url := '#/sala/' || v.id;
  else
    update projects set link_view_count = link_view_count + 1, link_last_viewed_at = now(), link_last_view_device = v_dev where id = pj.id returning link_view_count into v_n;
    v_title := coalesce(nullif(trim(pj.ticket_share_party), ''), pj.client_name, 'Cliente') || ' abriu as vendas · ' || pj.name; v_url := '#/projeto/' || pj.id;
  end if;
  insert into notifications(user_id, kind, title, body, url)
    select p.id, 'project', v_title, 'Agora (' || concat_ws(' · ', v_dev, v_br, geo_txt(g)) || ')' || case when v_n = 1 then ', pela primeira vez.' else ', ' || v_n || '.ª vez.' end, v_url
    from profiles p where p.status = 'ativo' and p.role = 'admin';
end $function$;
revoke all on function public.log_client_link_view(text, uuid, text, text) from public;
grant execute on function public.log_client_link_view(text, uuid, text, text) to anon, authenticated;

-- 5) fichas e catálogos: sempre com detalhe (também os catálogos partilháveis)
create or replace function public.log_catalog_view(p_token uuid, p_ua text default null, p_utm jsonb default null, p_vid text default null)
 returns void language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_item catalog_items; v_coll catalog_collections; v_rec catalog_share_recipients;
  v_ua text := left(coalesce(p_ua, ''), 400); v_vid text := left(nullif(trim(coalesce(p_vid, '')), ''), 64);
  v_dev text; v_br text; v_bot boolean; v_name text; v_url text; v_prev timestamptz; g jsonb := '{}'::jsonb;
begin
  select * into v_rec from catalog_share_recipients where token = p_token and enabled limit 1;
  if v_rec.id is not null then
    select * into v_item from catalog_items where id = v_rec.item_id and share_enabled;
  else
    select * into v_item from catalog_items where share_token = p_token and share_enabled limit 1;
  end if;
  if v_item.id is null then
    select * into v_coll from catalog_collections where share_token = p_token limit 1;
    if v_coll.id is null then return; end if;
  end if;
  -- mantém o critério antigo do catálogo (aqui o WhatsApp conta como abertura)
  v_bot := v_ua = '' or v_ua ~* '(bot\M|bot/|crawl|spider|preview|scan|safelinks|safe-links|barracuda|mimecast|proofpoint|fortinet|forcepoint|symantec|trendmicro|sophos|cisco|curl|wget|python|go-http|java/|okhttp|headless|phantom|slurp|facebookexternalhit|linkexpander|validator|lighthouse)';
  v_dev := ua_device(v_ua); v_br := ua_browser(v_ua);
  if exists (select 1 from catalog_views where coalesce(item_id::text, collection_id::text) = coalesce(v_item.id::text, v_coll.id::text)
             and user_agent = v_ua and coalesce(recipient_id::text, '') = coalesce(v_rec.id::text, '')
             and viewed_at > now() - interval '5 minutes') then return; end if;
  if not v_bot then g := request_geo(); end if;
  insert into catalog_views(item_id, collection_id, device, user_agent, utm, suspect, recipient_id, visitor_id, browser, city, region, country, network, postal, lat, lon)
    values (v_item.id, v_coll.id, v_dev, v_ua, p_utm, v_bot, v_rec.id, v_vid, v_br, g->>'city', g->>'region', g->>'country', g->>'network', g->>'postal', (g->>'lat')::numeric, (g->>'lon')::numeric);
  if v_bot then return; end if;
  if v_rec.id is not null then
    update catalog_share_recipients set view_count = view_count + 1, last_viewed_at = now() where id = v_rec.id;
  end if;
  if v_item.id is not null then
    v_prev := v_item.last_viewed_at;
    update catalog_items set view_count = view_count + 1, first_viewed_at = coalesce(first_viewed_at, now()), last_viewed_at = now(), last_view_device = v_dev where id = v_item.id;
    v_name := v_item.name; v_url := '#/catalogo/' || v_item.id;
  else
    v_prev := v_coll.last_viewed_at;
    update catalog_collections set view_count = view_count + 1, first_viewed_at = coalesce(first_viewed_at, now()), last_viewed_at = now(), last_view_device = v_dev where id = v_coll.id;
    v_name := v_coll.name; v_url := '#/catalogo';
  end if;
  -- aviso: na primeira abertura e depois no máximo uma vez a cada 6 horas por ficha/catálogo (como antes)
  if v_prev is null or v_prev < now() - interval '6 hours' then
  insert into notifications(user_id, kind, title, body, url)
    select p.id, 'catalogo', '«' || v_name || '» foi aberto' || coalesce(' por ' || v_rec.name, ''),
           'Aberto agora (' || concat_ws(' · ', v_dev, v_br, geo_txt(g)) || ')' || case when v_prev is null then ', pela primeira vez.' else '.' end, v_url
    from profiles p where p.status = 'ativo' and p.role = 'admin';
  end if;
end $function$;
revoke all on function public.log_catalog_view(uuid, text, jsonb, text) from public;
grant execute on function public.log_catalog_view(uuid, text, jsonb, text) to anon, authenticated;

-- 6) aberturas antigas: juntam-se à informação nova (browser lido do user_agent já guardado)
update public.proposal_views set browser = ua_browser(user_agent) where browser is null and coalesce(user_agent, '') <> '';
update public.client_link_views set browser = ua_browser(user_agent) where browser is null and coalesce(user_agent, '') <> '';
update public.catalog_views set browser = ua_browser(user_agent) where browser is null and coalesce(user_agent, '') <> '';
