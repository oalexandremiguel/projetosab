-- v89 · Retira a marca de água dos links do catálogo (pedido do Alexandre, 10/12/2026).
-- O media kit volta a não devolver código nenhum; a marca fica desligada em todas as fichas.
-- Não apaga dados: a tabela catalog_share_recipients e a coluna watermark ficam (os links pessoais já criados continuam a abrir).
create or replace function public.get_media_kit(p_token uuid)
 returns jsonb language sql stable security definer set search_path to 'public'
as $function$
  select public.get_media_kit_base(i.share_token)
    from catalog_items i
    left join catalog_share_recipients r on r.token = p_token and r.enabled and r.item_id = i.id
   where i.share_enabled and (i.share_token = p_token or r.id is not null)
   limit 1
$function$;
grant execute on function public.get_media_kit(uuid) to anon, authenticated;
update public.catalog_items set watermark = false where watermark;
