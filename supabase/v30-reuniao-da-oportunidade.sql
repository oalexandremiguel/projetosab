-- v30 · Marcar reunião a partir de uma oportunidade (ticket #10)
-- A equipa cria o pedido (fica 'pendente', sem email ao cliente) e a plataforma aceita-o logo a seguir
-- pela função booking (ação accept: só para a equipa ou já com confirmação ao cliente).
create or replace function public.booking_create_from_deal(
  p_deal uuid, p_name text, p_email text, p_starts timestamptz, p_minutes int,
  p_format text default null, p_location text default null, p_video_link text default null, p_topic text default null
) returns uuid language plpgsql security definer set search_path = public as $$
declare d deals%rowtype; n uuid; who text;
begin
  if not is_member() then raise exception 'Sem acesso.'; end if;
  select * into d from deals where id = p_deal;
  if not found then raise exception 'Oportunidade não encontrada.'; end if;
  if coalesce(trim(p_name), '') = '' then raise exception 'Falta o nome do contacto.'; end if;
  if coalesce(p_email, '') !~ '^[^@\s]+@[^@\s]+[.][^@\s]+$' then raise exception 'Falta um email válido do contacto.'; end if;
  select full_name into who from profiles where id = auth.uid();
  insert into booking_requests (name, email, phone, company, topic, format, location, video_link, starts_at, ends_at, status, source, deal_id, log)
  values (trim(p_name), lower(trim(p_email)), d.client_phone, d.client_name, coalesce(nullif(trim(p_topic), ''), d.name), nullif(p_format, ''),
          nullif(trim(p_location), ''), nullif(trim(p_video_link), ''), p_starts, p_starts + make_interval(mins => greatest(10, least(240, coalesce(p_minutes, 30)))),
          'pendente', 'oportunidade', d.id,
          jsonb_build_array(jsonb_build_object('at', now(), 'what', 'marcada pela equipa a partir da oportunidade', 'by', coalesce(who, 'equipa'))))
  returning id into n;
  return n;
end $$;
revoke all on function public.booking_create_from_deal(uuid, text, text, timestamptz, int, text, text, text, text) from public, anon;
grant execute on function public.booking_create_from_deal(uuid, text, text, timestamptz, int, text, text, text, text) to authenticated;
