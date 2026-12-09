-- Are&Be · Portal do Talento (artistas e criadores) — 09/12/2026
-- Um link privado por talento (talento.html?t=<catalog_items.upload_token>): projetos, datas, disponibilidade,
-- conteúdos, rascunhos, estatísticas, faturas, documentos e histórico. O talento vê, responde e anexa; não edita nada.
-- Só acrescenta colunas, tabelas e funções. Nada é apagado.

-- 1) Ficha do talento: fornecedor (para os pagamentos), calendário externo e feed das datas Are&Be
alter table public.catalog_items
  add column if not exists supplier_id uuid references public.suppliers(id) on delete set null,
  add column if not exists ical_url text,
  add column if not exists ical_busy jsonb not null default '[]'::jsonb,
  add column if not exists ical_synced_at timestamptz,
  add column if not exists ical_error text,
  add column if not exists feed_token uuid not null default gen_random_uuid(),
  add column if not exists portal_seen_at timestamptz;

-- 2) Participações: o talento num projeto, com um papel (atuação ou conteúdo)
create table if not exists public.project_talents (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  talent_id uuid not null references public.catalog_items(id) on delete cascade,
  role text not null default 'atuacao' check (role in ('atuacao','conteudo')),
  status text not null default 'proposta' check (status in ('proposta','opcao','confirmada','recusada','cancelada')),
  option_until date,
  note_for_talent text,
  internal_notes text,
  responded_at timestamptz,
  response_note text,
  notified_at timestamptz,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create unique index if not exists project_talents_uni on public.project_talents (project_id, talent_id, role) where deleted_at is null;
create index if not exists project_talents_talent on public.project_talents (talent_id) where deleted_at is null;
alter table public.project_talents enable row level security;
drop policy if exists project_talents_member on public.project_talents;
create policy project_talents_member on public.project_talents for all using (is_member()) with check (is_member());

-- 3) Pagamentos ao talento = pagamentos a fornecedores (só administradores), ligados à participação
alter table public.supplier_payments
  add column if not exists project_talent_id uuid references public.project_talents(id) on delete set null,
  add column if not exists project_day_id uuid references public.project_days(id) on delete set null,
  add column if not exists campaign_item_id uuid references public.campaign_items(id) on delete set null,
  add column if not exists invoice_file_id uuid references public.project_files(id) on delete set null,
  add column if not exists invoice_uploaded_at timestamptz;
create index if not exists spay_talent on public.supplier_payments (project_talent_id) where project_talent_id is not null;

-- 4) Indisponibilidades marcadas pelo talento
create table if not exists public.talent_unavailability (
  id uuid primary key default gen_random_uuid(),
  talent_id uuid not null references public.catalog_items(id) on delete cascade,
  day_from date not null,
  day_to date not null,
  part text not null default 'dia' check (part in ('dia','manha','tarde','noite')),
  note text,
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  check (day_to >= day_from)
);
create index if not exists talent_unav_talent on public.talent_unavailability (talent_id, day_from) where deleted_at is null;
alter table public.talent_unavailability enable row level security;
drop policy if exists talent_unav_member on public.talent_unavailability;
create policy talent_unav_member on public.talent_unavailability for all using (is_member()) with check (is_member());

-- 5) Documentos para o talento (acordo, autorização de imagem…), aceites online
create table if not exists public.talent_documents (
  id uuid primary key default gen_random_uuid(),
  talent_id uuid not null references public.catalog_items(id) on delete cascade,
  project_id uuid references public.projects(id) on delete set null,
  kind text not null default 'acordo' check (kind in ('acordo','imagem','outro')),
  title text not null,
  body text,
  file_path text,
  file_name text,
  accepted_at timestamptz,
  accepted_name text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists talent_docs_talent on public.talent_documents (talent_id) where deleted_at is null;
alter table public.talent_documents enable row level security;
drop policy if exists talent_docs_member on public.talent_documents;
create policy talent_docs_member on public.talent_documents for all using (is_member()) with check (is_member());

-- 6) Rascunhos de conteúdos enviados pelo criador, para aprovação
create table if not exists public.campaign_item_drafts (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.campaign_items(id) on delete cascade,
  talent_id uuid references public.catalog_items(id) on delete set null,
  file_ids uuid[] not null default '{}',
  link text,
  note text,
  status text not null default 'pendente' check (status in ('pendente','aprovado','alteracoes')),
  feedback text,
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists ci_drafts_item on public.campaign_item_drafts (item_id, created_at);
alter table public.campaign_item_drafts enable row level security;
drop policy if exists ci_drafts_member on public.campaign_item_drafts;
create policy ci_drafts_member on public.campaign_item_drafts for all using (is_member()) with check (is_member());

-- 7) Estatísticas por peça: ficam em catalog_media (como as do media kit), ligadas à peça da campanha
alter table public.catalog_media add column if not exists campaign_item_id uuid references public.campaign_items(id) on delete set null;
create index if not exists catalog_media_ci on public.catalog_media (campaign_item_id) where campaign_item_id is not null;

-- 8) Registo dos lembretes enviados (para não repetir)
create table if not exists public.talent_mail_log (
  id uuid primary key default gen_random_uuid(),
  talent_id uuid references public.catalog_items(id) on delete cascade,
  kind text not null,
  ref text not null,
  sent_at timestamptz not null default now(),
  unique (kind, ref)
);
alter table public.talent_mail_log enable row level security;
drop policy if exists talent_mail_log_member on public.talent_mail_log;
create policy talent_mail_log_member on public.talent_mail_log for select using (is_member());

-- 9) zm_call passa a aceitar a função do portal (mesma chave interna)
create or replace function public.zm_call(fn text, body jsonb)
 returns bigint language plpgsql security definer set search_path to 'public', 'net' as $function$
declare k text;
begin
  if fn = 'zoho-mail-reader' then select substring(command from '"key"\s*:\s*"([^"]+)"') into k from cron.job where jobname = 'mail-sync-hourly';
  elsif fn in ('mail-draft', 'mail-organize', 'lead-confirm', 'event-ticket', 'talent-portal') then select value into k from app_secrets where name = 'mail_draft_key';
  else raise exception 'fn'; end if;
  return net.http_post(url := 'https://frnpnrfmcifsicvggkoz.supabase.co/functions/v1/' || fn, body := body || jsonb_build_object('key', k), headers := '{"Content-Type":"application/json"}'::jsonb, timeout_milliseconds := 60000);
end $function$;

-- 10) Aviso aos administradores
create or replace function public.talent_notify(p_title text, p_body text, p_url text)
 returns void language sql security definer set search_path = public as $$
  insert into notifications(user_id, kind, title, body, url)
  select x.id, 'talento', p_title, p_body, p_url from profiles x where x.status = 'ativo' and x.role = 'admin';
$$;

-- 11) Ao pôr um criador numa peça da campanha, a participação de conteúdo é criada sozinha
create or replace function public.ci_talent_link() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.kind = 'conteudo' and new.creator_id is not null
     and exists (select 1 from catalog_items where id = new.creator_id and kind in ('criador','artista'))
     and not exists (select 1 from project_talents where project_id = new.project_id and talent_id = new.creator_id and role = 'conteudo' and deleted_at is null) then
    insert into project_talents (project_id, talent_id, role, status, created_by) values (new.project_id, new.creator_id, 'conteudo', 'confirmada', new.created_by);
  end if;
  return new;
end $$;
drop trigger if exists ci_talent_link_trg on public.campaign_items;
create trigger ci_talent_link_trg after insert or update of creator_id on public.campaign_items for each row execute function public.ci_talent_link();

-- 12) Datas de uma participação (dias da planificação; sem dias, a data do projeto)
create or replace function public.talent_dates(p_project uuid)
 returns table (day_id uuid, d date, start_time time, end_time time, label text, venue text, address text, meals text, lodging text, parking text, status text)
 language sql stable security definer set search_path = public as $$
  select pd.id, pd.day_date, pd.start_time, pd.end_time, pd.label, pd.venue, pd.address, pd.meals, pd.lodging, pd.parking, coalesce(pd.status, 'agendada')
    from project_days pd where pd.project_id = p_project and pd.day_date is not null
  union all
  select null, p.event_date, null, null, null, p.location, null, null, null, null, 'agendada'
    from projects p where p.id = p_project and p.event_date is not null and not exists (select 1 from project_days x where x.project_id = p_project and x.day_date is not null)
$$;

-- 13) Painel do talento (link privado)
create or replace function public.talent_portal(p_token uuid)
 returns jsonb language plpgsql security definer set search_path = public as $$
declare t catalog_items; y int := extract(year from (now() at time zone 'Europe/Lisbon'))::int; v jsonb;
begin
  select * into t from catalog_items where upload_token = p_token and upload_enabled and deleted_at is null and kind in ('artista','criador') and status <> 'apagado';
  if t.id is null then return null; end if;
  update catalog_items set portal_seen_at = now() where id = t.id;
  select jsonb_build_object(
    'talent', jsonb_build_object('name', t.name, 'kind', t.kind, 'first', split_part(trim(coalesce(nullif(t.contact_name, ''), t.name)), ' ', 1),
      'avatar', coalesce(t.avatar_path, t.cover_path), 'share', case when t.share_enabled then t.share_token end, 'feed', t.feed_token,
      'ical', t.ical_url is not null, 'ical_synced_at', t.ical_synced_at, 'ical_error', t.ical_error, 'has_supplier', t.supplier_id is not null),
    'company', (select jsonb_build_object('name', name, 'nif', nif, 'address', address, 'email', email) from company_settings where id = 1),
    'projects', coalesce((select jsonb_agg(jsonb_build_object(
        'id', pt.id, 'role', pt.role, 'status', pt.status, 'option_until', pt.option_until, 'note', pt.note_for_talent,
        'responded_at', pt.responded_at, 'response_note', pt.response_note,
        'project', p.name, 'client', p.client_name, 'location', p.location, 'project_status', p.status, 'event_date', p.event_date,
        'dates', case when pt.role = 'atuacao' then coalesce((select jsonb_agg(to_jsonb(d) order by d.d, d.start_time) from talent_dates(p.id) d), '[]'::jsonb) else '[]'::jsonb end,
        'items', case when pt.role = 'conteudo' then coalesce((select jsonb_agg(jsonb_build_object(
            'id', ci.id, 'title', ci.title, 'date', ci.item_date, 'time', ci.item_time, 'platform', ci.platform, 'format', ci.format,
            'brief', ci.brief, 'status', ci.status, 'publish_url', ci.publish_url,
            'drafts', coalesce((select jsonb_agg(jsonb_build_object('id', dr.id, 'status', dr.status, 'feedback', dr.feedback, 'note', dr.note, 'link', dr.link,
                'files', (select coalesce(jsonb_agg(f.name), '[]'::jsonb) from project_files f where f.id = any(dr.file_ids)), 'created_at', dr.created_at, 'decided_at', dr.decided_at) order by dr.created_at desc)
              from campaign_item_drafts dr where dr.item_id = ci.id), '[]'::jsonb),
            'stats', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'status', m.status, 'views', m.views, 'reach', m.reach, 'likes', m.likes, 'comments', m.comments,
                'shares', m.shares, 'saves', m.saves, 'clicks', m.clicks, 'created_at', m.created_at, 'reject_reason', m.reject_reason) order by m.created_at desc)
              from catalog_media m where m.campaign_item_id = ci.id and m.item_id = t.id), '[]'::jsonb)
          ) order by ci.item_date nulls last, ci.item_time)
          from campaign_items ci where ci.project_id = p.id and ci.creator_id = t.id and ci.kind = 'conteudo' and ci.status <> 'cancelado'), '[]'::jsonb) else '[]'::jsonb end,
        'payments', coalesce((select jsonb_agg(jsonb_build_object('id', sp.id, 'description', sp.description, 'net', sp.amount_net, 'vat_rate', sp.vat_rate,
            'withholding_rate', sp.withholding_rate, 'vat', sp.vat_amount, 'withholding', sp.withholding_amount, 'total', sp.total,
            'status', sp.status, 'invoice', sp.invoice_file_id is not null or nullif(sp.invoice_number, '') is not null, 'invoice_uploaded_at', sp.invoice_uploaded_at,
            'paid_at', sp.paid_at, 'planned', sp.planned_pay_date) order by sp.created_at)
          from supplier_payments sp where sp.project_talent_id = pt.id), '[]'::jsonb)
      ) order by coalesce(p.event_date, (select min(item_date) from campaign_items where project_id = p.id), p.created_at::date) desc)
      from project_talents pt join projects p on p.id = pt.project_id
      where pt.talent_id = t.id and pt.deleted_at is null and p.deleted_at is null), '[]'::jsonb),
    'unavailable', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'from', u.day_from, 'to', u.day_to, 'part', u.part, 'note', u.note) order by u.day_from)
      from talent_unavailability u where u.talent_id = t.id and u.deleted_at is null and u.day_to >= current_date - 1), '[]'::jsonb),
    'busy', case when t.kind = 'artista' then t.ical_busy else '[]'::jsonb end,
    'documents', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'kind', d.kind, 'title', d.title, 'body', d.body, 'file', d.file_name,
        'accepted_at', d.accepted_at, 'accepted_name', d.accepted_name, 'project', (select name from projects where id = d.project_id)) order by d.created_at desc)
      from talent_documents d where d.talent_id = t.id and d.deleted_at is null), '[]'::jsonb),
    'year', y,
    'year_paid', coalesce((select sum(sp.total) from supplier_payments sp join project_talents pt on pt.id = sp.project_talent_id
      where pt.talent_id = t.id and sp.status = 'pago' and extract(year from sp.paid_at) = y), 0)
  ) into v;
  return v;
end $$;

-- 14) Respostas do talento
create or replace function public.talent_of_token(p_token uuid) returns catalog_items language sql stable security definer set search_path = public as $$
  select * from catalog_items where upload_token = p_token and upload_enabled and deleted_at is null and kind in ('artista','criador') and status <> 'apagado';
$$;

create or replace function public.talent_respond(p_token uuid, p_id uuid, p_decision text, p_note text default null)
 returns jsonb language plpgsql security definer set search_path = public as $$
declare t catalog_items := talent_of_token(p_token); pt project_talents; pn text;
begin
  if t.id is null then raise exception 'Link inválido.'; end if;
  select * into pt from project_talents where id = p_id and talent_id = t.id and deleted_at is null;
  if pt.id is null then raise exception 'Não encontrado.'; end if;
  if pt.status not in ('proposta','opcao') then raise exception 'Esta data já tem resposta.'; end if;
  if p_decision not in ('confirmar','recusar') then raise exception 'Resposta inválida.'; end if;
  update project_talents set status = case when p_decision = 'confirmar' then 'confirmada' else 'recusada' end,
    responded_at = now(), response_note = nullif(trim(left(coalesce(p_note, ''), 600)), ''), updated_at = now() where id = pt.id;
  select name into pn from projects where id = pt.project_id;
  perform talent_notify(t.name || case when p_decision = 'confirmar' then ' confirmou · ' else ' recusou · ' end || pn,
    coalesce(nullif(trim(p_note), ''), case when p_decision = 'confirmar' then 'Confirmou no portal do talento.' else 'Recusou no portal do talento.' end), '#/projeto/' || pt.project_id);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.talent_unavail_save(p_token uuid, p_from date, p_to date, p_part text default 'dia', p_note text default null)
 returns jsonb language plpgsql security definer set search_path = public as $$
declare t catalog_items := talent_of_token(p_token); n int; r uuid;
begin
  if t.id is null then raise exception 'Link inválido.'; end if;
  if p_from is null then raise exception 'Escolhe o dia.'; end if;
  if p_to is null then p_to := p_from; end if;
  if p_to < p_from then raise exception 'O último dia tem de ser depois do primeiro.'; end if;
  if p_to - p_from > 120 then raise exception 'Marca no máximo 4 meses de cada vez.'; end if;
  if p_from < current_date - 1 then raise exception 'Escolhe um dia a partir de hoje.'; end if;
  select count(*) into n from talent_unavailability where talent_id = t.id and deleted_at is null and day_to >= current_date;
  if n >= 300 then raise exception 'Demasiados dias marcados.'; end if;
  insert into talent_unavailability (talent_id, day_from, day_to, part, note)
    values (t.id, p_from, p_to, case when p_part in ('dia','manha','tarde','noite') then p_part else 'dia' end, nullif(trim(left(coalesce(p_note, ''), 200)), ''))
    returning id into r;
  -- aviso se coincidir com uma data proposta ou confirmada
  if exists (select 1 from project_talents pt cross join lateral talent_dates(pt.project_id) d
      where pt.talent_id = t.id and pt.deleted_at is null and pt.role = 'atuacao' and pt.status in ('proposta','opcao','confirmada') and d.d between p_from and p_to) then
    perform talent_notify(t.name || ' marcou indisponibilidade numa data vossa', to_char(p_from, 'DD/MM') || case when p_to > p_from then ' a ' || to_char(p_to, 'DD/MM') else '' end || coalesce(' · ' || nullif(trim(p_note), ''), ''), '#/catalogo/' || t.id);
  end if;
  return jsonb_build_object('ok', true, 'id', r);
end $$;

create or replace function public.talent_unavail_remove(p_token uuid, p_id uuid)
 returns jsonb language plpgsql security definer set search_path = public as $$
declare t catalog_items := talent_of_token(p_token);
begin
  if t.id is null then raise exception 'Link inválido.'; end if;
  update talent_unavailability set deleted_at = now() where id = p_id and talent_id = t.id and deleted_at is null;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.talent_set_ical(p_token uuid, p_url text)
 returns jsonb language plpgsql security definer set search_path = public as $$
declare t catalog_items := talent_of_token(p_token); u text := trim(coalesce(p_url, ''));
begin
  if t.id is null then raise exception 'Link inválido.'; end if;
  if t.kind <> 'artista' then raise exception 'Só para artistas.'; end if;
  if u = '' then
    update catalog_items set ical_url = null, ical_busy = '[]'::jsonb, ical_error = null, ical_synced_at = null where id = t.id;
    return jsonb_build_object('ok', true);
  end if;
  u := regexp_replace(u, '^webcals?://', 'https://');
  if u !~* '^https://[^\s]+$' or length(u) > 1000 then raise exception 'Cola o endereço completo do calendário (começa por https:// ou webcal://).'; end if;
  update catalog_items set ical_url = u, ical_error = null where id = t.id;
  perform zm_call('talent-portal', jsonb_build_object('action', 'sync', 'talent_id', t.id));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.talent_doc_accept(p_token uuid, p_id uuid, p_name text)
 returns jsonb language plpgsql security definer set search_path = public as $$
declare t catalog_items := talent_of_token(p_token); d talent_documents;
begin
  if t.id is null then raise exception 'Link inválido.'; end if;
  if length(trim(coalesce(p_name, ''))) < 3 then raise exception 'Escreve o teu nome completo.'; end if;
  select * into d from talent_documents where id = p_id and talent_id = t.id and deleted_at is null;
  if d.id is null then raise exception 'Documento não encontrado.'; end if;
  if d.accepted_at is not null then return jsonb_build_object('ok', true); end if;
  update talent_documents set accepted_at = now(), accepted_name = left(trim(p_name), 120) where id = d.id;
  perform talent_notify(t.name || ' aceitou · ' || d.title, 'Aceite no portal do talento por ' || left(trim(p_name), 120) || '.', '#/catalogo/' || t.id);
  return jsonb_build_object('ok', true);
end $$;

-- 15) Conflitos de agenda (para a equipa): indisponibilidades, calendário ligado e outras datas Are&Be
create or replace function public.talent_conflicts(p_talent uuid, p_from date, p_to date, p_except_project uuid default null)
 returns table (d date, kind text, info text)
 language plpgsql stable security definer set search_path = public as $$
begin
  if not is_member() then return; end if;
  return query
    select g::date, 'indisponivel'::text, coalesce(u.note, case u.part when 'manha' then 'de manhã' when 'tarde' then 'à tarde' when 'noite' then 'à noite' else 'dia inteiro' end)
      from talent_unavailability u cross join generate_series(greatest(u.day_from, p_from), least(u.day_to, p_to), interval '1 day') g
      where u.talent_id = p_talent and u.deleted_at is null and u.day_to >= p_from and u.day_from <= p_to
    union all
    select (b->>'d')::date, 'calendario'::text, coalesce(nullif(b->>'t', ''), 'ocupado no calendário')
      from catalog_items c cross join jsonb_array_elements(c.ical_busy) b
      where c.id = p_talent and (b->>'d')::date between p_from and p_to
    union all
    select x.d, 'are_be'::text, p.name
      from project_talents pt join projects p on p.id = pt.project_id cross join lateral talent_dates(p.id) x
      where pt.talent_id = p_talent and pt.deleted_at is null and pt.role = 'atuacao' and pt.status in ('proposta','opcao','confirmada')
        and p.deleted_at is null and (p_except_project is null or p.id <> p_except_project) and x.d between p_from and p_to;
end $$;

grant execute on function public.talent_portal(uuid), public.talent_respond(uuid, uuid, text, text), public.talent_unavail_save(uuid, date, date, text, text),
  public.talent_unavail_remove(uuid, uuid), public.talent_set_ical(uuid, text), public.talent_doc_accept(uuid, uuid, text) to anon, authenticated;
revoke execute on function public.talent_of_token(uuid), public.talent_notify(text, text, text) from anon, public;
grant execute on function public.talent_conflicts(uuid, date, date, uuid) to authenticated;

-- 16) Lembretes diários (opções a expirar, faturas em falta, estatísticas em falta)
create or replace function public.talent_reminders()
 returns integer language plpgsql security definer set search_path = public as $$
declare r record; n int := 0; today date := (now() at time zone 'Europe/Lisbon')::date; base text := 'https://projetosab.areandbe.pt/talento.html?t=';
begin
  -- a) opções que expiram daqui a 2 dias: email ao talento
  for r in select pt.id, pt.option_until, p.name pname, c.id cid, c.name, c.contact_name, c.contact_email, c.upload_token
      from project_talents pt join projects p on p.id = pt.project_id join catalog_items c on c.id = pt.talent_id
      where pt.deleted_at is null and p.deleted_at is null and pt.status = 'opcao' and pt.option_until = today + 2 and c.upload_enabled
        and coalesce(c.contact_email, '') ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' loop
    insert into talent_mail_log (talent_id, kind, ref) values (r.cid, 'opcao', r.id::text) on conflict do nothing;
    if found then
      perform zm_call('talent-portal', jsonb_build_object('action', 'mail', 'kind', 'opcao', 'to', r.contact_email, 'name', coalesce(nullif(r.contact_name, ''), r.name),
        'title', r.pname, 'date', r.option_until, 'link', base || r.upload_token));
      n := n + 1;
    end if;
  end loop;
  -- b) opções expiradas sem resposta: aviso à equipa (uma vez)
  for r in select pt.id, pt.project_id, p.name pname, c.id cid, c.name from project_talents pt join projects p on p.id = pt.project_id join catalog_items c on c.id = pt.talent_id
      where pt.deleted_at is null and p.deleted_at is null and pt.status = 'opcao' and pt.option_until < today loop
    insert into talent_mail_log (talent_id, kind, ref) values (r.cid, 'opcao_expirou', r.id::text) on conflict do nothing;
    if found then perform talent_notify('Opção expirou · ' || r.name, r.pname || ': a opção passou o prazo sem resposta.', '#/projeto/' || r.project_id); end if;
  end loop;
  -- c) faturas em falta: 3 dias depois da última data (ou da última peça), lembrete semanal ao talento
  for r in select sp.id, sp.total, p.name pname, c.id cid, c.name, c.contact_name, c.contact_email, c.upload_token
      from supplier_payments sp join project_talents pt on pt.id = sp.project_talent_id join projects p on p.id = pt.project_id join catalog_items c on c.id = pt.talent_id
      where sp.status in ('pedir_fatura','aguardar_fatura') and sp.invoice_file_id is null and pt.deleted_at is null and pt.status = 'confirmada' and c.upload_enabled
        and coalesce(c.contact_email, '') ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
        and coalesce((select max(d.d) from talent_dates(p.id) d), (select max(item_date) from campaign_items where project_id = p.id and creator_id = c.id), p.event_date) <= today - 3 loop
    insert into talent_mail_log (talent_id, kind, ref) values (r.cid, 'fatura', r.id::text || ':' || to_char(today, 'IYYY-IW')) on conflict do nothing;
    if found then
      perform zm_call('talent-portal', jsonb_build_object('action', 'mail', 'kind', 'fatura', 'to', r.contact_email, 'name', coalesce(nullif(r.contact_name, ''), r.name),
        'title', r.pname, 'amount', r.total, 'link', base || r.upload_token || '#faturas'));
      n := n + 1;
    end if;
  end loop;
  -- d) estatísticas em falta 7 dias depois de publicar
  for r in select ci.id, ci.title, ci.item_date, p.name pname, c.id cid, c.name, c.contact_name, c.contact_email, c.upload_token
      from campaign_items ci join projects p on p.id = ci.project_id join catalog_items c on c.id = ci.creator_id
      where ci.kind = 'conteudo' and ci.status = 'publicado' and ci.item_date <= today - 7 and ci.item_date >= today - 30 and p.deleted_at is null and c.upload_enabled
        and coalesce(c.contact_email, '') ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
        and not exists (select 1 from catalog_media m where m.campaign_item_id = ci.id) loop
    insert into talent_mail_log (talent_id, kind, ref) values (r.cid, 'estatisticas', r.id::text) on conflict do nothing;
    if found then
      perform zm_call('talent-portal', jsonb_build_object('action', 'mail', 'kind', 'estatisticas', 'to', r.contact_email, 'name', coalesce(nullif(r.contact_name, ''), r.name),
        'title', r.title, 'project', r.pname, 'date', r.item_date, 'link', base || r.upload_token || '#conteudos'));
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;
revoke execute on function public.talent_reminders() from anon, public;

select cron.unschedule(jobid) from cron.job where jobname in ('talent-reminders-daily', 'talent-ical-hourly');
select cron.schedule('talent-reminders-daily', '17 9 * * *', 'select public.talent_reminders()');
select cron.schedule('talent-ical-hourly', '37 * * * *', $$select public.zm_call('talent-portal', '{"action":"sync"}'::jsonb)$$);
