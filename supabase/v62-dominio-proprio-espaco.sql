-- v62 · Domínio próprio do espaço parceiro nos links públicos (Auditório: https://auditoriobombeiros.online)
-- Caminhos no domínio próprio (site/_redirects): /painel (parceiro.html), /aprovar, /data (upload.html), /opiniao (feedback.html).
alter table public.venue_series add column if not exists public_domain text;
update public.venue_series set public_domain = 'https://auditoriobombeiros.online' where request_slug = 'auditorio-bombeiros' and public_domain is null;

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
        'link', coalesce(v.public_domain || '/data', 'https://projetosab.areandbe.pt/upload.html') || '?t=' || p.upload_token || '#avaliacao'));
      n := n + 1;
    end if;
    update projects set feedback_reminder_sent_at = now() where id = p.id;
  end loop;

  for p in select * from projects where venue_series_id is not null and deleted_at is null and status <> 'cancelado'
      and status not in ('em_analise', 'por_aprovar')
      and event_date = (now() at time zone 'Europe/Lisbon')::date - 1 and organizer_feedback_sent_at is null
      and coalesce(venue_request->>'email', '') ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' loop
    select * into v from venue_series where id = p.venue_series_id;
    perform venue_lead_confirm(jsonb_build_object('kind', 'opiniao', 'to', p.venue_request->>'email',
      'name', coalesce(nullif(p.venue_request->>'contact', ''), p.venue_request->>'artist'), 'title', p.name, 'date', p.event_date,
      'link', coalesce(v.public_domain || '/opiniao', 'https://projetosab.areandbe.pt/feedback.html') || '?t=' || p.feedback_token));
    update projects set organizer_feedback_sent_at = now() where id = p.id;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.venue_feedback_reminders() from public, anon, authenticated;
