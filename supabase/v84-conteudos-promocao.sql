-- Cookie Sessions · conteúdos de promoção (cartazes, stories, reels…) por evento, para a equipa e para o painel do cliente
create table if not exists public.signup_media (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.signup_events(id) on delete cascade,
  kind text not null default 'cartaz' check (kind in ('cartaz','story','reel','video','foto','outro')),
  title text not null,
  format text,
  url text not null,
  thumb_url text,
  file_name text,
  size_bytes bigint,
  storage_path text,
  position int not null default 0,
  client_visible boolean not null default true,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists signup_media_event on public.signup_media(event_id, position);
alter table public.signup_media enable row level security;
drop policy if exists signup_media_m on public.signup_media;
create policy signup_media_m on public.signup_media for all using (is_member()) with check (is_member());

-- ficheiros carregados pela equipa: bucket público (os links vão para o cliente)
insert into storage.buckets (id, name, public, file_size_limit) values ('promo', 'promo', true, 524288000) on conflict (id) do nothing;
drop policy if exists promo_files_insert on storage.objects;
drop policy if exists promo_files_delete on storage.objects;
create policy promo_files_insert on storage.objects for insert to authenticated with check (bucket_id = 'promo' and is_member());
create policy promo_files_delete on storage.objects for delete to authenticated using (bucket_id = 'promo' and is_member());

-- Resumo para o cliente: + conteúdos de promoção visíveis
create or replace function public.signup_client_panel(p_share text) returns jsonb language sql stable security definer set search_path = public as $$
  with e as (select * from signup_events where share_token = p_share and deleted_at is null),
  t as (select x.* from signup_tickets x join e on e.id = x.event_id where x.status <> 'cancelado')
  select jsonb_build_object('title', e.title, 'starts_at', e.starts_at, 'place', e.place, 'capacity', e.capacity,
    'confirmed', (select count(*) from t where status = 'confirmado'), 'waiting', (select count(*) from t where status = 'espera'),
    'checked_in', (select count(*) from t where checked_in_at is not null), 'door', (select count(*) from t where source = 'porta'),
    'marketing', (select count(*) from t where marketing), 'no_film', (select count(*) from t where no_film and status = 'confirmado'),
    'ages', (select jsonb_object_agg(b, n) from (select case when age < 18 then 'Menos de 18' when age < 25 then '18–24' when age < 35 then '25–34' when age < 45 then '35–44' else '45 ou mais' end b, count(*) n from t where status = 'confirmado' group by 1) z),
    'cities', coalesce((select jsonb_agg(jsonb_build_object('city', city, 'n', n) order by n desc) from (select initcap(trim(city)) city, count(*) n from t where status = 'confirmado' group by 1 order by 2 desc limit 8) z), '[]'::jsonb),
    'by_day', coalesce((select jsonb_agg(jsonb_build_object('d', d, 'n', n) order by d) from (select (created_at at time zone 'Europe/Lisbon')::date d, count(*) n from t group by 1) z), '[]'::jsonb),
    'optins', coalesce((select jsonb_agg(jsonb_build_object('name', name, 'email', email, 'phone', phone, 'city', city) order by created_at) from t where marketing), '[]'::jsonb),
    'media', coalesce((select jsonb_agg(jsonb_build_object('kind', m.kind, 'title', m.title, 'format', m.format, 'url', m.url, 'thumb', m.thumb_url, 'file', m.file_name, 'size', m.size_bytes) order by m.position, m.created_at) from signup_media m where m.event_id = e.id and m.client_visible), '[]'::jsonb))
  from e
$$;

-- Cartazes da Cookies & Milk Xmas Party (ficheiros publicados no site, pasta /material)
insert into public.signup_media (event_id, kind, title, format, url, thumb_url, file_name, size_bytes, position)
select '6b0958a9-f614-4a4b-9842-f0c3a0a2826d'::uuid, 'cartaz', v.title, v.format, '/material/cookie-sessions/' || v.f, '/material/cookie-sessions/thumbs/' || v.th, v.fn, v.sz, v.p
from (values
  ('Cartaz para post', 'Instagram 4:5 · PNG', 'cartaz-post-4x5.png', 'post.jpg', 'Cookies e Milk Xmas Party - Post 4x5.png', 623464::bigint, 1),
  ('Cartaz para story', 'Instagram 9:16 · PNG', 'cartaz-story-9x16.png', 'story.jpg', 'Cookies e Milk Xmas Party - Story 9x16.png', 807292::bigint, 2),
  ('Cartaz A3', 'Impressão · PDF', 'cartaz-a3.pdf', 'a3.jpg', 'Cookies e Milk Xmas Party - Cartaz A3.pdf', 983834::bigint, 3),
  ('Cartaz A4', 'Impressão · PDF', 'cartaz-a4.pdf', 'a4.jpg', 'Cookies e Milk Xmas Party - Cartaz A4.pdf', 983251::bigint, 4)
) v(title, format, f, th, fn, sz, p)
where not exists (select 1 from public.signup_media m where m.event_id = '6b0958a9-f614-4a4b-9842-f0c3a0a2826d'::uuid and m.url = '/material/cookie-sessions/' || v.f);
