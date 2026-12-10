-- v87 · Marca de água invisível (pedido do Alexandre, 10/12/2026): a página deixa de receber o nome e o email de quem recebeu.
-- Recebe só um código curto do link pessoal (AB-XXXXXX, tirado do id do destinatário, não do token), que a página esconde
-- na imagem (quase transparente) e no texto (caracteres invisíveis). O link geral não leva marca.
create or replace function public.get_media_kit(p_token uuid)
 returns jsonb language sql stable security definer set search_path to 'public'
as $function$
  with t as (
    select i.id, r.id as r_id
      from catalog_items i
      left join catalog_share_recipients r on r.token = p_token and r.enabled and r.item_id = i.id
     where i.share_enabled and (i.share_token = p_token or r.id is not null)
     limit 1)
  select public.get_media_kit_base(i.share_token)
         || case when i.watermark and t.r_id is not null
                 then jsonb_build_object('wm', 'AB-' || upper(left(replace(t.r_id::text, '-', ''), 6))) else '{}'::jsonb end
    from t join catalog_items i on i.id = t.id
$function$;
grant execute on function public.get_media_kit(uuid) to anon, authenticated;
