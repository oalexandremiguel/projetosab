-- v80 · Recomeça a contagem de aberturas dos links do Auditório Bombeiros (pedido do Alexandre, 04/12/2026).
-- Não apaga nada: as entradas antigas ficam marcadas como ignored e os contadores voltam a zero.
-- Links da equipa sem contar: parceiro.html / upload.html com &equipa=1 (o browser fica marcado e deixa de contar).
alter table public.client_link_views add column if not exists ignored boolean not null default false;
with v as (select id from venue_series where request_slug = 'auditorio-bombeiros')
update client_link_views c set ignored = true from v
 where c.ignored = false and (c.venue_series_id = v.id or c.project_id in (select p.id from projects p where p.venue_series_id = v.id));
update venue_series set view_count = 0, last_viewed_at = null, last_view_device = null where request_slug = 'auditorio-bombeiros';
update projects set link_view_count = 0, link_last_viewed_at = null, link_last_view_device = null
 where venue_series_id = (select id from venue_series where request_slug = 'auditorio-bombeiros');
