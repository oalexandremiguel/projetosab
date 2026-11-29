-- v61 · Identidade visual do espaço nos links públicos (parceiro.html, aprovar.html, upload.html)
-- venue_series.brand = chave do tema no site (site/css/tema-<brand>.css, site/js/tema-espaco.js). 'auditorio' = Auditório Bombeiros Pinhal Novo.
-- As três funções públicas passam a devolver 'brand' e 'public_name'. Para não repetir corpos longos, as versões anteriores
-- ficam com o sufixo _base e as novas juntam os dois campos. Ao alterar estas funções no futuro, altera a _base.
alter table public.venue_series add column if not exists brand text;
update public.venue_series set brand = 'auditorio' where request_slug = 'auditorio-bombeiros' and brand is null;

alter function public.venue_public(uuid) rename to venue_public_base;
revoke all on function public.venue_public_base(uuid) from public, anon, authenticated;
create function public.venue_public(p_token uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select venue_public_base(p_token) || jsonb_build_object('brand', v.brand)
  from venue_series v where v.share_token = p_token and v.share_enabled and v.deleted_at is null;
$$;
grant execute on function public.venue_public(uuid) to anon, authenticated;

alter function public.venue_approval_view(uuid) rename to venue_approval_view_base;
revoke all on function public.venue_approval_view_base(uuid) from public, anon, authenticated;
create function public.venue_approval_view(p_token uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select venue_approval_view_base(p_token) || jsonb_build_object('brand', v.brand, 'public_name', coalesce(v.public_name, v.name))
  from projects p join venue_series v on v.id = p.venue_series_id
  where p.approval_token = p_token and p.deleted_at is null and venue_approval_view_base(p_token) is not null;
$$;
grant execute on function public.venue_approval_view(uuid) to anon, authenticated;

alter function public.venue_feedback_status(uuid) rename to venue_feedback_status_base;
revoke all on function public.venue_feedback_status_base(uuid) from public, anon, authenticated;
create function public.venue_feedback_status(p_token uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select venue_feedback_status_base(p_token) || jsonb_build_object('brand', v.brand, 'public_name', coalesce(v.public_name, v.name))
  from projects p join venue_series v on v.id = p.venue_series_id
  where p.upload_token = p_token and p.deleted_at is null and venue_feedback_status_base(p_token) is not null;
$$;
grant execute on function public.venue_feedback_status(uuid) to anon, authenticated;
