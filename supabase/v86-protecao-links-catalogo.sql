-- v86 · Proteção dos links do catálogo (teste pedido pelo Alexandre a 10/12/2026). Aditivo, não apaga dados.
-- 1) Marca de água (catalog_items.watermark): links por destinatário (catalog_share_recipients) e o nome de quem recebeu
--    escrito por cima da página. Ligado para o Royal Bermuda.
-- 2) Registo detalhado das aberturas (catalog_items.view_detail): dispositivo, browser, identificador do aparelho
--    e localização aproximada pelo IP (cidade, região, país, rede). O IP em si não fica guardado. Ligado para o Amaro.

alter table public.catalog_items add column if not exists watermark boolean not null default false;
alter table public.catalog_items add column if not exists view_detail boolean not null default false;

create table if not exists public.catalog_share_recipients (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.catalog_items(id) on delete cascade,
  token uuid not null unique default gen_random_uuid(),
  name text not null,
  email text,
  enabled boolean not null default true,
  view_count integer not null default 0,
  last_viewed_at timestamptz,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists catalog_share_recipients_item on public.catalog_share_recipients (item_id);
alter table public.catalog_share_recipients enable row level security;
drop policy if exists catalog_share_recipients_sel on public.catalog_share_recipients;
create policy catalog_share_recipients_sel on public.catalog_share_recipients for select using (is_member());
drop policy if exists catalog_share_recipients_ins on public.catalog_share_recipients;
create policy catalog_share_recipients_ins on public.catalog_share_recipients for insert with check (is_member());
drop policy if exists catalog_share_recipients_upd on public.catalog_share_recipients;
create policy catalog_share_recipients_upd on public.catalog_share_recipients for update using (is_member()) with check (is_member());

alter table public.catalog_views add column if not exists recipient_id uuid references public.catalog_share_recipients(id) on delete set null;
alter table public.catalog_views add column if not exists visitor_id text;
alter table public.catalog_views add column if not exists browser text;
alter table public.catalog_views add column if not exists city text;
alter table public.catalog_views add column if not exists region text;
alter table public.catalog_views add column if not exists country text;
alter table public.catalog_views add column if not exists network text;

-- a função antiga passa a get_media_kit_base (só com o share_token); a nova por cima resolve o destinatário
do $$ begin
  if to_regprocedure('public.get_media_kit_base(uuid)') is null then
    alter function public.get_media_kit(uuid) rename to get_media_kit_base;
  end if;
end $$;
revoke all on function public.get_media_kit_base(uuid) from public, anon, authenticated;

-- media kit: aceita o link geral (share_token) ou o link de um destinatário; devolve a marca de água quando está ligada
create or replace function public.get_media_kit(p_token uuid)
 returns jsonb language sql stable security definer set search_path to 'public'
as $function$
  with t as (
    select i.id, r.name as r_name, r.email as r_email
      from catalog_items i
      left join catalog_share_recipients r on r.token = p_token and r.enabled and r.item_id = i.id
     where i.share_enabled and (i.share_token = p_token or r.id is not null)
     limit 1)
  select public.get_media_kit_base(i.share_token)
         || case when i.watermark then jsonb_build_object('watermark', jsonb_build_object('name', t.r_name, 'email', t.r_email)) else '{}'::jsonb end
    from t join catalog_items i on i.id = t.id
$function$;
grant execute on function public.get_media_kit(uuid) to anon, authenticated;

-- registo de aberturas: + destinatário, identificador do aparelho (p_vid, guardado no browser) e, com view_detail, localização pelo IP
drop function if exists public.log_catalog_view(uuid, text, jsonb);
create or replace function public.log_catalog_view(p_token uuid, p_ua text default null, p_utm jsonb default null, p_vid text default null)
 returns void language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_item catalog_items; v_coll catalog_collections; v_rec catalog_share_recipients;
  v_ua text := left(coalesce(p_ua, ''), 400); v_vid text := left(nullif(trim(coalesce(p_vid, '')), ''), 64);
  v_dev text; v_br text; v_bot boolean; v_name text; v_url text; v_prev timestamptz;
  v_h json; v_ip text; v_geo jsonb; v_city text; v_region text; v_country text; v_net text; v_where text;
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
          v_city := left(v_geo->>'city', 80); v_region := left(v_geo->>'region', 80); v_country := left(v_geo->>'country_name', 80); v_net := left(v_geo->>'org', 120);
        end if;
      end if;
    exception when others then null;
    end;
  end if;
  insert into catalog_views(item_id, collection_id, device, user_agent, utm, suspect, recipient_id, visitor_id, browser, city, region, country, network)
    values (v_item.id, v_coll.id, v_dev, v_ua, p_utm, v_bot, v_rec.id, v_vid, v_br, v_city, v_region, v_country, v_net);
  if v_bot then return; end if;
  if v_rec.id is not null then
    update catalog_share_recipients set view_count = view_count + 1, last_viewed_at = now() where id = v_rec.id;
  end if;
  v_where := nullif(concat_ws(', ', v_city, v_country), '');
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

-- ligar os testes
update public.catalog_items set watermark = true where id = 'f0fee725-fae5-42c0-a4c7-56fdbb4841b5';   -- Royal Bermuda
update public.catalog_items set view_detail = true where id = 'af9876e2-2df1-4eb9-b54b-845abbe5b5fb';  -- Amaro
