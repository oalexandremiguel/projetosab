-- v36 · Leads dos formulários de anúncios da Meta → CRM (aplicado diretamente no Supabase em 23/11/2026)
-- A sincronização agendada lê as leads novas da Meta e chama import_meta_lead(...) para cada uma.
-- Cria cliente/contacto (sem repetidos), oportunidade em "Por contactar" (fonte Meta Ads, marcada como urgente no CRM)
-- e tarefa de prioridade alta para hoje. Não duplica: o id da lead fica em contact_requests.utm->>'meta_lead_id'.
create or replace function public.import_meta_lead(
  p_lead_id text, p_created_at timestamptz, p_name text, p_email text, p_phone text, p_company text,
  p_event_type text default null, p_when text default null, p_campaign text default null, p_ad_name text default null, p_form text default null)
returns uuid language plpgsql security definer set search_path to 'public' as $$
declare v_req contact_requests%rowtype; v_msg text; v_name text;
begin
  if coalesce(trim(p_lead_id), '') = '' then raise exception 'lead_id em falta'; end if;
  select * into v_req from contact_requests where utm->>'meta_lead_id' = p_lead_id limit 1;
  if found then return v_req.deal_id; end if;
  v_msg := concat_ws(E'\n',
    'Lead do formulário de anúncio da Meta' || coalesce(' (' || p_form || ')', '') || ' · ' || to_char(coalesce(p_created_at, now()) at time zone 'Europe/Lisbon', 'DD/MM/YYYY HH24:MI') || '.',
    case when p_event_type is not null then 'Tipo de evento: ' || p_event_type end,
    case when p_when is not null then 'Quando: ' || p_when end,
    case when p_ad_name is not null then 'Anúncio: ' || p_ad_name end,
    'Prometido no anúncio: proposta em 24h úteis.');
  perform submit_contact_request(
    p_name := coalesce(nullif(trim(p_name), ''), 'Lead Meta'), p_email := p_email, p_phone := p_phone, p_company := p_company,
    p_service := 'Audiovisual', p_message := v_msg, p_source := 'meta', p_campaign := p_campaign,
    p_utm := jsonb_build_object('meta_lead_id', p_lead_id, 'form', p_form, 'ad', p_ad_name), p_consent := true);
  select * into v_req from contact_requests where utm->>'meta_lead_id' = p_lead_id limit 1;
  v_name := coalesce(nullif(trim(p_company), ''), nullif(trim(p_name), ''), 'Lead Meta');
  update deals set name = 'Streaming · ' || v_name, next_step = 'URGENTE: ligar e enviar proposta (24h úteis)'
   where id = v_req.deal_id;
  update tasks set title = 'URGENTE · Lead Meta streaming · ' || v_name, due_date = (now() at time zone 'Europe/Lisbon')::date
   where id = v_req.task_id;
  return v_req.deal_id;
end $$;
revoke all on function public.import_meta_lead(text, timestamptz, text, text, text, text, text, text, text, text, text) from public, anon, authenticated;
