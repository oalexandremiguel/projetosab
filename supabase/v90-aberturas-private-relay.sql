-- v90 · Registo detalhado: aberturas com iCloud Private Relay (Safari no iPhone/Mac) ou VPN ficam identificadas como tal,
-- em vez de mostrarem a rede do intermediário (ex.: "Cloudflare, Inc."). Pedido do Alexandre, 10/12/2026.
create or replace function public.log_catalog_view(p_token uuid, p_ua text default null, p_utm jsonb default null, p_vid text default null)
 returns void language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_item catalog_items; v_coll catalog_collections; v_rec catalog_share_recipients;
  v_ua text := left(coalesce(p_ua, ''), 400); v_vid text := left(nullif(trim(coalesce(p_vid, '')), ''), 64);
  v_dev text; v_br text; v_bot boolean; v_name text; v_url text; v_prev timestamptz;
  v_h json; v_ip text; v_geo jsonb; v_city text; v_region text; v_country text; v_net text; v_where text; v_postal text; v_lat numeric; v_lon numeric;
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
  -- filtros automáticos dos emails (antivírus, pré-visualização de links) não contam como abertura
  v_bot := v_ua = '' or v_ua ~* '(bot\M|bot/|crawl|spider|preview|scan|safelinks|safe-links|barracuda|mimecast|proofpoint|fortinet|forcepoint|symantec|trendmicro|sophos|cisco|curl|wget|python|go-http|java/|okhttp|headless|phantom|slurp|facebookexternalhit|linkexpander|validator|lighthouse)';
  v_dev := case when v_ua ~* 'iphone' then 'iPhone' when v_ua ~* 'ipad' then 'iPad' when v_ua ~* 'android' then 'Android'
                when v_ua ~* 'macintosh' then 'Mac' when v_ua ~* 'windows' then 'Windows' when v_ua ~* 'linux' then 'Linux' else 'outro' end;
  v_br := case when v_ua ~* 'edg/' then 'Edge' when v_ua ~* 'samsungbrowser' then 'Samsung Internet' when v_ua ~* 'opr/|opera' then 'Opera'
               when v_ua ~* 'firefox|fxios' then 'Firefox' when v_ua ~* 'instagram' then 'Instagram' when v_ua ~* 'fban|fbav' then 'Facebook'
               when v_ua ~* 'chrome|crios' then 'Chrome' when v_ua ~* 'safari' then 'Safari' else null end;
  -- a mesma pessoa a recarregar a página (mesmo browser, menos de 30 min) conta uma vez
  if exists (select 1 from catalog_views where coalesce(item_id::text, collection_id::text) = coalesce(v_item.id::text, v_coll.id::text)
             and user_agent = v_ua and coalesce(recipient_id::text, '') = coalesce(v_rec.id::text, '')
             and viewed_at > now() - interval '30 minutes') then return; end if;
  -- localização aproximada pelo IP (só nas fichas com registo detalhado; o IP não é guardado)
  if coalesce(v_item.view_detail, false) and not v_bot then
    begin
      v_h := nullif(current_setting('request.headers', true), '')::json;
      v_ip := coalesce(v_h->>'cf-connecting-ip', v_h->>'x-real-ip', split_part(coalesce(v_h->>'x-forwarded-for', ''), ',', 1));
      v_ip := trim(v_ip);
      if v_ip ~ '^[0-9a-fA-F:.]{3,45}$' then
        perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '2500');
        select case when status = 200 then content::jsonb end into v_geo from extensions.http_get('https://ipapi.co/' || v_ip || '/json/');
        if v_geo is not null and not coalesce((v_geo->>'error')::boolean, false) then
          v_city := left(v_geo->>'city', 80); v_region := left(v_geo->>'region', 80); v_country := left(v_geo->>'country_name', 80); v_net := left(coalesce(nullif(v_geo->>'org', ''), v_geo->>'asn'), 120);
          v_postal := left(v_geo->>'postal', 12); v_lat := round((v_geo->>'latitude')::numeric, 3); v_lon := round((v_geo->>'longitude')::numeric, 3);
          -- iCloud Private Relay (Safari) e VPN: o endereço é de um intermediário; só a região é indicativa
          if v_net ~* 'cloudflare|akamai|fastly|apple' then
            v_net := 'iCloud Private Relay / VPN · localização escondida pelo aparelho'; v_postal := null; v_lat := null; v_lon := null;
            v_city := case when v_city is not null then v_city || ' (aprox.)' end;
          end if;
        end if;
      end if;
    exception when others then null;
    end;
  end if;
  insert into catalog_views(item_id, collection_id, device, user_agent, utm, suspect, recipient_id, visitor_id, browser, city, region, country, network, postal, lat, lon)
    values (v_item.id, v_coll.id, v_dev, v_ua, p_utm, v_bot, v_rec.id, v_vid, v_br, v_city, v_region, v_country, v_net, v_postal, v_lat, v_lon);
  if v_bot then return; end if;
  if v_rec.id is not null then
    update catalog_share_recipients set view_count = view_count + 1, last_viewed_at = now() where id = v_rec.id;
  end if;
  v_where := nullif(concat_ws(', ', nullif(concat_ws(' ', v_city, '(' || v_postal || ')'), ''), v_country), '');
  if v_item.id is not null then
    v_prev := v_item.last_viewed_at;
    update catalog_items set view_count = view_count + 1, first_viewed_at = coalesce(first_viewed_at, now()), last_viewed_at = now(), last_view_device = v_dev where id = v_item.id;
    v_name := v_item.name; v_url := '#/catalogo/' || v_item.id;
  else
    v_prev := v_coll.last_viewed_at;
    update catalog_collections set view_count = view_count + 1, first_viewed_at = coalesce(first_viewed_at, now()), last_viewed_at = now(), last_view_device = v_dev where id = v_coll.id;
    v_name := v_coll.name; v_url := '#/catalogo';
  end if;
  -- aviso à equipa: na primeira abertura e depois no máximo uma vez a cada 6 horas por ficha (com registo detalhado: sempre)
  if v_prev is null or v_prev < now() - interval '6 hours' or coalesce(v_item.view_detail, false) then
    insert into notifications(user_id, kind, title, body, url)
      select p.id, 'catalogo', '«' || v_name || '» foi aberto' || coalesce(' por ' || v_rec.name, ''),
             'Aberto agora (' || concat_ws(' · ', v_dev, v_br, v_where) || ')' || case when v_prev is null then ', pela primeira vez.' else '.' end, v_url
      from profiles p where p.status = 'ativo' and p.role = 'admin';
  end if;
end $function$;
revoke all on function public.log_catalog_view(uuid, text, jsonb, text) from public;
grant execute on function public.log_catalog_view(uuid, text, jsonb, text) to anon, authenticated;

