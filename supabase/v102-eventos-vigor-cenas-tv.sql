-- Eventos Vigor · imagem da TV escolhida pelo apresentador: cartaz do evento ou momento musical (por cima do Quiz)
alter table public.signup_events add column if not exists tv_scene text;
alter table public.signup_events drop constraint if exists signup_events_tv_scene_chk;
alter table public.signup_events add constraint signup_events_tv_scene_chk check (tv_scene is null or tv_scene in ('cartaz','musica'));

create or replace function public.signup_host_tv(p_host text, p_scene text default null, p_set boolean default false) returns jsonb
language plpgsql security definer set search_path = public as $$
declare e signup_events;
begin
  select * into e from signup_events where host_token = p_host and deleted_at is null;
  if e.id is null then raise exception 'Link inválido.'; end if;
  if p_set then
    if p_scene is not null and p_scene not in ('cartaz','musica') then raise exception 'Ecrã desconhecido.'; end if;
    update signup_events set tv_scene = p_scene where id = e.id returning * into e;
  end if;
  return jsonb_build_object('scene', e.tv_scene);
end $$;
grant execute on function public.signup_host_tv(text, text, boolean) to anon, authenticated;

create or replace function public.signup_tv_scene(p_door text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('scene', tv_scene) from signup_events where door_token = p_door and deleted_at is null
$$;
grant execute on function public.signup_tv_scene(text) to anon, authenticated;
