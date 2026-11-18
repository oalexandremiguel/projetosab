-- Ticket #16 · aviso (push) quando um cliente preenche o formulário de satisfação de um projeto
create or replace function public.feedback_notify() returns trigger language plpgsql security definer set search_path = public as $$
declare p projects; v_body text;
begin
  select * into p from projects where id = new.project_id;
  if p.id is null then return new; end if;
  v_body := coalesce(nullif(trim(new.respondent_name), '') || coalesce(' (' || nullif(trim(new.respondent_role), '') || ')', '') || ' · ', '')
    || 'avaliou com ' || coalesce(new.rating_overall::text, '?') || '/5'
    || coalesce(' · recomendação ' || new.nps || '/10', '')
    || case when new.testimonial_ok then ' · autoriza testemunho' else '' end;
  insert into notifications(user_id, kind, title, body, url)
  select id, 'feedback', 'Nova avaliação · ' || p.name, v_body, '#/projeto/' || p.id
    from profiles where status = 'ativo';
  return new;
end $$;
revoke all on function public.feedback_notify() from public, anon, authenticated;
drop trigger if exists feedback_notify on public.feedback;
create trigger feedback_notify after insert on public.feedback for each row execute function public.feedback_notify();
