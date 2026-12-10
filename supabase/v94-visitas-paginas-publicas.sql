-- v94 · Registo detalhado das visitas em todas as outras páginas públicas (inscrição, bilhetes, check-in, quiz, landing do
-- Auditório, contacto, reunião, recrutamento, etc.), sem notificações. Pedido do Alexandre, 10/12/2026. Aditivo.
-- Como estas páginas podem ter muito público, a localização passa a ter:
--  · memória por endereço (30 dias; guarda só um resumo cifrado do endereço, nunca o endereço);
--  · limite diário de consultas ao serviço gratuito (ipapi.co, ~1000/dia): as páginas públicas usam até 600/dia,
--    os links de clientes (propostas, fichas, etc.) têm sempre prioridade até 950/dia.

create table if not exists public.geo_cache (ip_hash text primary key, data jsonb not null, at timestamptz not null default now());
alter table public.geo_cache enable row level security;  -- sem políticas: só as funções lhe mexem
create table if not exists public.geo_usage (day date primary key, n integer not null default 0);
alter table public.geo_usage enable row level security;
drop policy if exists geo_usage_admin on public.geo_usage;
create policy geo_usage_admin on public.geo_usage for select using (is_admin());

drop function if exists public.request_geo();
create or replace function public.request_geo(p_low boolean default false) returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare v_h json; v_ip text; v_hash text; g jsonb; v_net text; v_city text; r jsonb; v_n int; v_max int := 950;
begin
  begin
    v_h := nullif(current_setting('request.headers', true), '')::json;
    v_ip := trim(coalesce(v_h->>'cf-connecting-ip', v_h->>'x-real-ip', split_part(coalesce(v_h->>'x-forwarded-for', ''), ',', 1)));
    if v_ip !~ '^[0-9a-fA-F:.]{3,45}$' then return '{}'::jsonb; end if;
    v_hash := encode(extensions.digest('arebe-geo:' || v_ip, 'sha256'), 'hex');
    select data into r from geo_cache where ip_hash = v_hash and at > now() - interval '30 days';
    if r is not null then return r; end if;
    select n into v_n from geo_usage where day = current_date;
    if p_low then v_max := 600; end if;
    if coalesce(v_n, 0) >= v_max then return '{}'::jsonb; end if;
    insert into geo_usage(day, n) values (current_date, 1) on conflict (day) do update set n = geo_usage.n + 1;
    perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '2500');
    select case when status = 200 then content::jsonb end into g from extensions.http_get('https://ipapi.co/' || v_ip || '/json/');
    if g is null or coalesce((g->>'error')::boolean, false) then return '{}'::jsonb; end if;
    v_net := left(coalesce(nullif(g->>'org', ''), g->>'asn'), 120); v_city := left(g->>'city', 80);
    if v_net ~* 'cloudflare|akamai|fastly|apple' then
      r := jsonb_build_object('city', v_city || ' (aprox.)', 'region', left(g->>'region', 80), 'country', left(g->>'country_name', 80),
        'network', 'iCloud Private Relay / VPN · localização escondida pelo aparelho');
    else
      r := jsonb_build_object('city', v_city, 'region', left(g->>'region', 80), 'country', left(g->>'country_name', 80), 'network', v_net,
        'postal', left(g->>'postal', 12), 'lat', round((g->>'latitude')::numeric, 3), 'lon', round((g->>'longitude')::numeric, 3));
    end if;
    insert into geo_cache(ip_hash, data, at) values (v_hash, r, now()) on conflict (ip_hash) do update set data = excluded.data, at = now();
    return r;
  exception when others then return '{}'::jsonb;
  end;
end $function$;
revoke all on function public.request_geo(boolean) from public, anon, authenticated;

create table if not exists public.page_views (
  id bigint generated always as identity primary key,
  page text not null,
  params jsonb,
  referrer text,
  viewed_at timestamptz not null default now(),
  device text, browser text, visitor_id text, user_agent text, suspect boolean not null default false,
  city text, region text, country text, network text, postal text, lat numeric, lon numeric
);
create index if not exists page_views_page on public.page_views (page, viewed_at desc);
alter table public.page_views enable row level security;
drop policy if exists page_views_admin on public.page_views;
create policy page_views_admin on public.page_views for select using (is_admin());

-- registo de uma visita (sem notificações). p_params: os parâmetros do link que identificam o evento/pessoa (t, e, p, …)
create or replace function public.log_page_view(p_page text, p_params jsonb default null, p_ua text default null, p_vid text default null, p_ref text default null)
 returns void language plpgsql security definer set search_path to 'public'
as $function$
declare v_ua text := left(coalesce(p_ua, ''), 400); v_vid text := left(nullif(trim(coalesce(p_vid, '')), ''), 64);
  v_page text := lower(left(coalesce(p_page, ''), 40)); v_par jsonb; v_bot boolean; g jsonb := '{}'::jsonb;
begin
  if v_page !~ '^[a-z0-9-]{2,40}$' then return; end if;
  v_par := case when p_params is not null and jsonb_typeof(p_params) = 'object' and length(p_params::text) <= 600 then p_params end;
  v_bot := ua_is_bot(v_ua);
  if exists (select 1 from page_views where page = v_page and coalesce(params, '{}'::jsonb) = coalesce(v_par, '{}'::jsonb)
             and user_agent = v_ua and coalesce(visitor_id, '') = coalesce(v_vid, '') and viewed_at > now() - interval '5 minutes') then return; end if;
  if not v_bot then g := request_geo(true); end if;
  insert into page_views(page, params, referrer, device, browser, visitor_id, user_agent, suspect, city, region, country, network, postal, lat, lon)
    values (v_page, v_par, left(nullif(p_ref, ''), 300), ua_device(v_ua), ua_browser(v_ua), v_vid, v_ua, v_bot,
            g->>'city', g->>'region', g->>'country', g->>'network', g->>'postal', (g->>'lat')::numeric, (g->>'lon')::numeric);
end $function$;
revoke all on function public.log_page_view(text, jsonb, text, text, text) from public;
grant execute on function public.log_page_view(text, jsonb, text, text, text) to anon, authenticated;
