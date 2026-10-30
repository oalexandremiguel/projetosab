-- v20 · Catálogo: fotografias por secção e ordem (aplicado diretamente no Supabase em 30 out. 2026)
alter table public.catalog_media
  add column if not exists section text,
  add column if not exists hidden boolean not null default false;
comment on column public.catalog_media.section is 'Secção do documento onde a foto aparece (null = galeria geral). Definido só pela equipa.';
comment on column public.catalog_media.hidden is 'Esconde a foto do media kit/catálogo partilhado sem a apagar.';
create index if not exists catalog_media_item_section_pos_idx on public.catalog_media (item_id, section, position);
-- get_media_kit, get_catalog e board_items_public: fotos escondidas não aparecem (m.status = 'aprovada' and not m.hidden);
-- get_media_kit devolve também 'section' de cada fotografia.
