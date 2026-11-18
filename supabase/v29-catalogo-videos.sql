-- v29 · Catálogo: vídeos do YouTube na galeria (por link) e vídeo principal no topo da página
-- (aplicada diretamente no Supabase a 18/11/2026)
-- catalog_media.kind passa a aceitar 'video' (link em post_url); catalog_items.hero_video = link do vídeo que corre
-- sozinho no lugar da foto principal. catalog_item_public devolve hero_video e get_media_kit devolve 'url' de cada media.
alter table public.catalog_items add column if not exists hero_video text;
-- (restrição de kind e funções: ver a migração v29_catalogo_videos_galeria no Supabase)
