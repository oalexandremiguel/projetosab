-- Are&Be · Catálogo: novo tipo "Projetos" (kind = 'projeto') — aplicado a 02/11/2026
-- As Campanhas ficam só para o que vai para os envios comerciais; as propostas de projeto passam para "Projetos".
-- Só alarga a regra dos tipos; não altera dados existentes.
alter table public.catalog_items drop constraint catalog_items_kind_check;
alter table public.catalog_items add constraint catalog_items_kind_check check (kind = any (array['criador','artista','espetaculo','servico','campanha','projeto']));
