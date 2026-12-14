-- Tempo real: relógio do servidor, estado ao vivo, retrato público e difusão por token.

create or replace function cronometro.server_now() returns bigint
language sql volatile set search_path = '' as $$
  select (extract(epoch from clock_timestamp()) * 1000)::bigint;
$$;

-- Eventos fora de ordem (fila offline) nunca recuam o estado.
create or replace function cronometro.live_state_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.version < old.version then
    new.state := old.state; new.version := old.version; new.session_id := old.session_id;
  end if;
  if new.overlay_version < old.overlay_version then
    new.overlay := old.overlay; new.overlay_version := old.overlay_version;
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger live_state_guard before update on cronometro.live_state
  for each row execute function cronometro.live_state_guard();

-- Retrato público: só o que aparece no ecrã. O nome do público só passa com autorização.
create or replace function cronometro.public_snapshot(a uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  ls cronometro.live_state;
  pub jsonb;
  ps uuid;
  ok boolean;
begin
  select * into ls from cronometro.live_state where assembly_id = a;
  if not found then
    return jsonb_build_object('state', '{}'::jsonb, 'overlay', '{}'::jsonb, 'version', 0);
  end if;
  pub := coalesce(ls.state -> 'public', '{}'::jsonb);
  if pub #>> '{speaker,kind}' = 'publico' then
    ps := nullif(pub #>> '{speaker,public_speaker_id}', '')::uuid;
    select autoriza_nome into ok from cronometro.public_speakers where id = ps;
    if not coalesce(ok, false) then
      pub := jsonb_set(pub, '{speaker,nome}', '"Munícipe"');
    end if;
  end if;
  pub := pub #- '{speaker,public_speaker_id}';
  return jsonb_build_object('state', pub, 'overlay', ls.overlay, 'version', ls.version,
                            'overlay_version', ls.overlay_version);
end $$;

create or replace function cronometro.live_state_broadcast() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  snap jsonb := cronometro.public_snapshot(new.assembly_id);
  t record;
begin
  for t in select token from cronometro.display_tokens where assembly_id = new.assembly_id loop
    perform realtime.send(snap, 'snapshot', 'display:' || t.token, true);
  end loop;
  perform realtime.send(jsonb_build_object('overlay', new.overlay, 'overlay_version', new.overlay_version,
                                           'version', new.version),
                        'live', 'mesa:' || new.assembly_id::text, true);
  return null;
end $$;
create trigger live_state_broadcast after insert or update on cronometro.live_state
  for each row execute function cronometro.live_state_broadcast();

-- Arranque dos ecrãs públicos (sem login).
create or replace function cronometro.display_init(p_token text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  dt cronometro.display_tokens;
  a cronometro.assemblies;
begin
  select * into dt from cronometro.display_tokens where token = p_token;
  if not found then return null; end if;
  select * into a from cronometro.assemblies where id = dt.assembly_id;
  return jsonb_build_object(
    'kind', dt.kind,
    'assembly', jsonb_build_object('nome', a.nome, 'theme', a.theme, 'powered_by', a.powered_by, 'slug', a.slug),
    'snapshot', cronometro.public_snapshot(a.id),
    'server_now', cronometro.server_now());
end $$;

-- Vista do operador: só mexe no overlay.
create or replace function cronometro.operator_set_overlay(p_token text, p_patch jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  dt cronometro.display_tokens;
  allowed jsonb;
begin
  select * into dt from cronometro.display_tokens where token = p_token and kind = 'operador';
  if not found then raise exception 'token inválido'; end if;
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) into allowed
    from jsonb_each(p_patch) where key in ('visivel','modo','posicao','escala','banner');
  insert into cronometro.live_state (assembly_id, overlay, overlay_version)
    values (dt.assembly_id, '{"visivel":false,"modo":"orador","posicao":"inferior-esquerdo","escala":1}'::jsonb || allowed,
            cronometro.server_now())
  on conflict (assembly_id) do update
    set overlay = cronometro.live_state.overlay || allowed,
        overlay_version = cronometro.server_now();
  return cronometro.public_snapshot(dt.assembly_id);
end $$;

create or replace function cronometro.regenerate_token(p_assembly uuid, p_kind text) returns text
language plpgsql security definer set search_path = '' as $$
declare t text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  if not cronometro.can_access(p_assembly) then raise exception 'sem acesso'; end if;
  insert into cronometro.display_tokens (assembly_id, kind, token) values (p_assembly, p_kind, t)
  on conflict (assembly_id, kind) do update set token = excluded.token, created_at = now();
  return t;
end $$;

-- Ao criar uma assembleia: tokens e linha de estado ao vivo.
create or replace function cronometro.assembly_bootstrap() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into cronometro.display_tokens (assembly_id, kind) values (new.id,'sala'),(new.id,'overlay'),(new.id,'operador')
    on conflict do nothing;
  insert into cronometro.live_state (assembly_id) values (new.id) on conflict do nothing;
  return new;
end $$;
create trigger assembly_bootstrap after insert on cronometro.assemblies
  for each row execute function cronometro.assembly_bootstrap();

-- Canais privados de Realtime: ecrãs lêem 'display:<token>' (sem escrever); a Mesa lê 'mesa:<assembleia>'.
create or replace function cronometro.topic_is_display(p_topic text) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_topic like 'display:%'
     and exists (select 1 from cronometro.display_tokens d where 'display:' || d.token = p_topic);
$$;
create policy cronometro_display_ler on realtime.messages for select to anon, authenticated
  using (cronometro.topic_is_display(realtime.topic()));
create or replace function cronometro.topic_is_mesa(p_topic text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_topic not like 'mesa:%' then return false; end if;
  return cronometro.can_access(substring(p_topic from 6)::uuid);
exception when others then return false;
end $$;
create policy cronometro_mesa_ler on realtime.messages for select to authenticated
  using (cronometro.topic_is_mesa(realtime.topic()));

-- Permissões das funções
revoke execute on all functions in schema cronometro from public, anon, authenticated;
grant execute on function cronometro.server_now() to anon, authenticated;
grant execute on function cronometro.display_init(text) to anon, authenticated;
grant execute on function cronometro.operator_set_overlay(text, jsonb) to anon, authenticated;
grant execute on function cronometro.regenerate_token(uuid, text) to authenticated;
grant execute on function cronometro.is_super_admin() to authenticated;
grant execute on function cronometro.can_access(uuid) to authenticated;
grant execute on function cronometro.topic_is_display(text) to anon, authenticated;
grant execute on function cronometro.topic_is_mesa(text) to authenticated;
