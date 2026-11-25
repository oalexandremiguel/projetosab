-- v48 · Aberturas das propostas: regista cada abertura do cliente (não a da equipa nem de filtros de email). Aditivo.
alter table public.proposals add column if not exists view_count integer not null default 0;
alter table public.proposals add column if not exists last_viewed_at timestamptz;
alter table public.proposals add column if not exists last_view_device text;

create table if not exists public.proposal_views (
  id bigint generated always as identity primary key,
  proposal_id uuid not null references public.proposals(id) on delete cascade,
  viewed_at timestamptz not null default now(),
  device text,
  user_agent text,
  suspect boolean not null default false
);
create index if not exists proposal_views_prop on public.proposal_views (proposal_id, viewed_at);
alter table public.proposal_views enable row level security;
drop policy if exists proposal_views_member on public.proposal_views;
create policy proposal_views_member on public.proposal_views for select using (is_member());

-- A abertura deixa de ser marcada ao carregar os dados (assim a equipa, ao confirmar o link, não conta como cliente).
create or replace function public.get_proposal_public(p_token uuid)
 returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare x proposals; d deals; pj projects; co company_settings; newer boolean; closed boolean;
begin
  select * into x from proposals where accept_token = p_token;
  if x.id is null or x.approval_status <> 'aprovado' then return null; end if;
  if x.deal_id is not null then select * into d from deals where id = x.deal_id; end if;
  if x.project_id is not null then select * into pj from projects where id = x.project_id; end if;
  select * into co from company_settings where id = 1;
  newer := exists (select 1 from proposals y where y.id <> x.id and y.created_at > x.created_at and y.approval_status = 'aprovado'
                   and ((x.deal_id is not null and y.deal_id = x.deal_id) or (x.project_id is not null and y.project_id = x.project_id)));
  closed := coalesce(d.stage, '') = 'recusado';
  return jsonb_build_object('number', x.number, 'issue_date', x.issue_date, 'valid_until', x.valid_until, 'title', x.title,
    'client_block', x.client_block, 'intro', x.intro, 'items', x.items, 'show_line_prices', x.show_line_prices,
    'vat_rate', x.vat_rate, 'net', x.net, 'vat', x.vat, 'total', x.total, 'payment_terms', x.payment_terms, 'notes', x.notes,
    'gross', x.gross, 'discount_type', x.discount_type, 'discount_value', x.discount_value, 'discount_label', x.discount_label, 'discount_amount', x.discount_amount,
    'event_date', coalesce(pj.event_date, d.event_date), 'location', coalesce(pj.location, d.location),
    'accepted_at', x.accepted_at, 'accepted_name', x.accepted_name, 'superseded', newer, 'closed', closed,
    'today', (now() at time zone 'Europe/Lisbon')::date,
    'company', jsonb_build_object('name', co.name, 'nif', co.nif, 'address', co.address, 'email', co.email, 'phone', co.phone, 'website', co.website, 'iban', co.iban, 'footer_note', co.footer_note));
end $function$;

-- Regista uma abertura (chamada pela página proposta.html, só quando quem abre não tem sessão na plataforma).
create or replace function public.log_proposal_view(p_token uuid, p_ua text default null)
 returns void language plpgsql security definer set search_path to 'public'
as $function$
declare x proposals; v_ua text := left(coalesce(p_ua, ''), 400); v_dev text; v_bot boolean; v_prev timestamptz; v_url text; v_owner uuid;
begin
  select * into x from proposals where accept_token = p_token;
  if x.id is null or x.approval_status <> 'aprovado' then return; end if;
  -- filtros automáticos dos emails (antivírus, pré-visualização de links) não contam como abertura
  v_bot := v_ua = '' or v_ua ~* '(bot\M|bot/|crawl|spider|preview|scan|safelinks|safe-links|barracuda|mimecast|proofpoint|fortinet|forcepoint|symantec|trendmicro|sophos|cisco|curl|wget|python|go-http|java/|okhttp|headless|phantom|slurp|facebookexternalhit|linkexpander|validator|lighthouse)';
  v_dev := case when v_ua ~* 'iphone' then 'iPhone' when v_ua ~* 'ipad' then 'iPad' when v_ua ~* 'android' then 'Android'
                when v_ua ~* 'macintosh' then 'Mac' when v_ua ~* 'windows' then 'Windows' when v_ua ~* 'linux' then 'Linux' else 'outro' end;
  -- a mesma pessoa a recarregar a página (mesmo browser, menos de 30 min) conta uma vez
  if exists (select 1 from proposal_views where proposal_id = x.id and user_agent = v_ua and viewed_at > now() - interval '30 minutes') then return; end if;
  insert into proposal_views(proposal_id, device, user_agent, suspect) values (x.id, v_dev, v_ua, v_bot);
  if v_bot then return; end if;
  v_prev := x.last_viewed_at;
  update proposals set view_count = view_count + 1, viewed_at = coalesce(viewed_at, now()), last_viewed_at = now(), last_view_device = v_dev where id = x.id;
  -- aviso: na primeira abertura e depois no máximo uma vez a cada 6 horas por proposta
  if v_prev is null or v_prev < now() - interval '6 hours' then
    if x.deal_id is not null then select owner_id into v_owner from deals where id = x.deal_id; end if;
    v_url := case when x.deal_id is not null then '#/oportunidade/' || x.deal_id when x.project_id is not null then '#/projeto/' || x.project_id else '#/crm' end;
    insert into notifications(user_id, kind, title, body, url)
      select p.id, 'crm', 'Proposta ' || coalesce(x.number, '') || ' aberta pelo cliente',
             coalesce(x.title, '') || ' · aberta agora (' || v_dev || ')' || case when v_prev is null then ', pela primeira vez.' else ', ' || (x.view_count + 1) || '.ª vez.' end, v_url
      from profiles p where p.status = 'ativo' and (p.role = 'admin' or p.id in (v_owner, x.created_by, x.submitted_by));
  end if;
end $function$;
grant execute on function public.log_proposal_view(uuid, text) to anon, authenticated;
