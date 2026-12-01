-- Site público: portfólio ligado à plataforma (separador Catálogo › Site e ficha de cada projeto)
create table if not exists public.site_works (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references public.projects(id) on delete set null,
  title text not null,
  client text,
  event_date date,
  place text,
  line text not null default 'audiovisual' check (line in ('audiovisual','comunicacao','artistas','outros')),
  tags text[] not null default '{}',
  summary text,
  done text[] not null default '{}',
  cover_path text,
  cover_url text,
  gallery text[] not null default '{}',
  video_url text,
  link_url text,
  quote text,
  quote_author text,
  published boolean not null default false,
  featured boolean not null default false,
  position int not null default 100,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists site_works_project_idx on public.site_works(project_id);
alter table public.site_works enable row level security;
drop policy if exists site_works_member on public.site_works;
create policy site_works_member on public.site_works for all using (is_member()) with check (is_member());
create or replace function public.site_works_touch() returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end $$;
drop trigger if exists site_works_touch on public.site_works;
create trigger site_works_touch before update on public.site_works for each row execute function public.site_works_touch();

create or replace function public.site_works_public()
 returns jsonb language sql stable security definer set search_path to 'public'
as $f$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', w.id, 'title', w.title, 'client', w.client, 'date', w.event_date, 'place', w.place, 'line', w.line, 'tags', w.tags,
      'summary', w.summary, 'done', w.done, 'cover', w.cover_path, 'cover_url', w.cover_url, 'gallery', w.gallery,
      'video', w.video_url, 'link', w.link_url, 'quote', w.quote, 'quote_author', w.quote_author, 'featured', w.featured)
    order by w.featured desc, w.event_date desc nulls last, w.position, w.title), '[]'::jsonb)
  from site_works w where w.published
$f$;
revoke execute on function public.site_works_public() from public;
grant execute on function public.site_works_public() to anon, authenticated;

-- v54: aprovação obrigatória, resultados (métricas) e largura da foto principal
alter table public.site_works add column if not exists status text not null default 'pendente' check (status in ('pendente','aprovado','recusado'));
alter table public.site_works add column if not exists reviewed_by uuid;
alter table public.site_works add column if not exists reviewed_at timestamptz;
alter table public.site_works add column if not exists metrics jsonb not null default '[]'::jsonb;
alter table public.site_works add column if not exists cover_w int;
-- site_works_public: só status = 'aprovado' e com foto principal (ver migração v54_site_works_aprovacao)

-- v55: quando um projeto passa a concluído/arquivado, cria sozinho um rascunho "Por aprovar" no portfólio do site
-- (função site_works_from_project + trigger em projects; ver migração v55_site_works_auto_from_projects)

-- v57 (aplicada): site_reviews_public() — avaliações do inquérito de satisfação para o site.
-- Devolve só textos com testimonial_ok = true e as médias (geral, comunicação, qualidade, % que recomenda).
