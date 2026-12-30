-- v116 · Moloni: chamar a função moloni-link a partir do SQL (ticket #30). Mesmo padrão da moloni_call(body): a chave interna
-- nunca sai da base de dados e só o postgres e o service_role a podem usar. Só acrescenta.
create or replace function public.moloni_call(fn text, body jsonb)
returns bigint language plpgsql security definer set search_path to 'public', 'net' as $$
declare k text;
begin
  if fn not in ('moloni', 'moloni-link') then raise exception 'função não permitida: %', fn; end if;
  select value into k from public.app_secrets where name = 'moloni_internal_key';
  if k is null then raise exception 'moloni_internal_key em falta'; end if;
  return net.http_post(url := 'https://frnpnrfmcifsicvggkoz.supabase.co/functions/v1/' || fn,
    body := body || jsonb_build_object('key', k), headers := '{"Content-Type":"application/json"}'::jsonb, timeout_milliseconds := 120000);
end $$;
revoke all on function public.moloni_call(text, jsonb) from public, anon, authenticated;
grant execute on function public.moloni_call(text, jsonb) to service_role;
