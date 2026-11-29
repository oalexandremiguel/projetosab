-- v59 · Opinião de quem organiza espetáculos nos espaços parceiros + avaliação no Google
-- 1) Link de avaliação no Google por espaço (venue_series.google_review_url)
-- 2) get_feedback_project passa a devolver o espaço, o link do Google e o organizador
-- 3) No dia seguinte ao espetáculo, quem pediu a data (artista/promotor) recebe só o nosso formulário (feedback.html);
--    o botão do Google aparece depois de enviar o formulário.

alter table public.venue_series add column if not exists google_review_url text;
update public.venue_series set google_review_url = 'https://g.page/r/CUQbtBppn7L1ECE/review'
 where request_slug = 'auditorio-bombeiros' and google_review_url is null;

drop function if exists public.get_feedback_project(uuid);
create function public.get_feedback_project(p_token uuid)
returns table (project_name text, client_name text, contact_name text, event_date date, venue_name text, google_review_url text, organizer text)
language sql stable security definer set search_path = public as $$
  select p.name, p.client_name, p.client_contact, p.event_date,
         case when v.id is null then null else coalesce(r.room_name, v.name) end,
         v.google_review_url,
         coalesce(nullif(p.venue_request->>'contact', ''), nullif(p.venue_request->>'artist', ''))
  from public.projects p
  left join public.venue_series v on v.id = p.venue_series_id
  left join lateral (select x->>'name' room_name from jsonb_array_elements(coalesce(v.rooms, '[]'::jsonb)) x where x->>'key' = p.venue_room limit 1) r on true
  where p.feedback_token = p_token and p.status <> 'cancelado';
$$;
revoke all on function public.get_feedback_project(uuid) from public;
grant execute on function public.get_feedback_project(uuid) to anon, authenticated;

alter table public.projects add column if not exists organizer_feedback_sent_at timestamptz;

create or replace function public.venue_feedback_reminders()
returns int language plpgsql security definer set search_path = public as $$
declare p record; v venue_series; v_to text; v_name text; n int := 0;
begin
  for p in select * from projects where venue_series_id is not null and deleted_at is null and status <> 'cancelado'
      and event_date = (now() at time zone 'Europe/Lisbon')::date - 1 and feedback_reminder_sent_at is null loop
    select * into v from venue_series where id = p.venue_series_id;
    v_to := null; v_name := null;
    select cc.email, cc.name into v_to, v_name from client_contacts cc where cc.client_id = v.client_id and nullif(trim(cc.email), '') is not null order by cc.created_at limit 1;
    if v_to is null then select email into v_to from clients where id = v.client_id and nullif(trim(email), '') is not null; end if;
    if v_to is null or not p.upload_enabled then
      insert into notifications(user_id, kind, title, body, url)
        select x.id, 'feedback', 'Lembrete de avaliação por enviar · ' || p.name,
          case when v_to is null then 'Falta um contacto com email de ' || coalesce(v.client_name, 'cliente') || ' na ficha do cliente.' else 'O link do cliente desta data está desligado.' end, '#/projeto/' || p.id
        from profiles x where x.status = 'ativo' and x.role = 'admin';
    else
      perform venue_lead_confirm(jsonb_build_object('kind', 'avaliacao', 'to', v_to, 'name', coalesce(v_name, v.client_name), 'title', p.name, 'date', p.event_date,
        'link', 'https://projetosab.areandbe.pt/upload.html?t=' || p.upload_token || '#avaliacao'));
      n := n + 1;
    end if;
    update projects set feedback_reminder_sent_at = now() where id = p.id;
  end loop;

  -- quem organizou (pedido feito na landing): só o nosso formulário; o Google aparece no fim
  for p in select * from projects where venue_series_id is not null and deleted_at is null and status <> 'cancelado'
      and status not in ('em_analise', 'por_aprovar')
      and event_date = (now() at time zone 'Europe/Lisbon')::date - 1 and organizer_feedback_sent_at is null
      and coalesce(venue_request->>'email', '') ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' loop
    select * into v from venue_series where id = p.venue_series_id;
    perform venue_lead_confirm(jsonb_build_object('kind', 'opiniao', 'to', p.venue_request->>'email',
      'name', coalesce(nullif(p.venue_request->>'contact', ''), p.venue_request->>'artist'), 'title', p.name, 'date', p.event_date,
      'link', 'https://projetosab.areandbe.pt/feedback.html?t=' || p.feedback_token));
    update projects set organizer_feedback_sent_at = now() where id = p.id;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.venue_feedback_reminders() from public, anon, authenticated;

-- nome público do espaço (para o formulário de opinião) e a sala em separado
alter table public.venue_series add column if not exists public_name text;
update public.venue_series set public_name = 'Auditório Bombeiros Pinhal Novo' where request_slug = 'auditorio-bombeiros' and public_name is null;
drop function if exists public.get_feedback_project(uuid);
create function public.get_feedback_project(p_token uuid)
returns table (project_name text, client_name text, contact_name text, event_date date, venue_name text, venue_room text, google_review_url text, organizer text)
language sql stable security definer set search_path = public as $$
  select p.name, p.client_name, p.client_contact, p.event_date,
         coalesce(v.public_name, v.name), r.room_name, v.google_review_url,
         coalesce(nullif(p.venue_request->>'contact', ''), nullif(p.venue_request->>'artist', ''))
  from public.projects p
  left join public.venue_series v on v.id = p.venue_series_id
  left join lateral (select x->>'name' room_name from jsonb_array_elements(coalesce(v.rooms, '[]'::jsonb)) x where x->>'key' = p.venue_room limit 1) r on true
  where p.feedback_token = p_token and p.status <> 'cancelado';
$$;
revoke all on function public.get_feedback_project(uuid) from public;
grant execute on function public.get_feedback_project(uuid) to anon, authenticated;
