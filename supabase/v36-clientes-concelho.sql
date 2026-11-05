-- v36 · Clientes com concelho e distrito (para filtrar envios comerciais por região)
-- Fonte: Código da Divisão Administrativa do INE (revisão 2025), publicado em site/geo-pt.json e carregado para geo_units.
-- O concelho e o distrito de cada cliente são deduzidos do nome (CM X, JF X, UF X, "(Concelho)") e do domínio do email.
-- Quem corrigir à mão (geo_manual) fica com a sua escolha.
create table if not exists public.geo_units (
  code text primary key,          -- 2 dígitos distrito/ilha, 4 município, 6 freguesia
  level text not null,            -- 'd' | 'm' | 'f'
  name text not null,
  abbr text,
  n_name text, n_abbr text, n_tight text, n_key text, n_key2 text
);
alter table public.geo_units enable row level security;
drop policy if exists geo_units_read on public.geo_units;
create policy geo_units_read on public.geo_units for select using (true);

alter table public.clients add column if not exists distrito text;
alter table public.clients add column if not exists concelho text;
alter table public.clients add column if not exists geo_manual boolean not null default false;
create index if not exists clients_distrito on public.clients(distrito);

create or replace function public.geo_norm(t text) returns text language sql immutable as $$
  select trim(regexp_replace(regexp_replace(
    translate(lower(coalesce(t, '')), 'áàâãäéèêëíìîïóòôõöúùûüçñ', 'aaaaaeeeeiiiiooooouuuucn'),
    '[^a-z0-9]+', ' ', 'g'), '\s+', ' ', 'g'))
$$;

-- chave sem artigos nem espaços ("Aldeia Paio Pires" = "Aldeia de Paio Pires", "Sto André" = "Santo André")
create or replace function public.geo_key(t text) returns text language sql immutable as $$
  select replace(regexp_replace(regexp_replace(regexp_replace(' ' || geo_norm(t) || ' ', ' (d[aeo]s?|e) ', ' ', 'g'), ' (d[aeo]s?|e) ', ' ', 'g'),
    ' sto ', ' santo ', 'g'), ' ', '')
$$;

create or replace function public.geo_guess(p_name text, p_email text) returns text language plpgsql stable set search_path = public as $$
-- devolve o código do concelho (4 dígitos) ou do distrito (2 dígitos), ou null
declare n text := geo_norm(p_name); r text; hint text; dom text; c text[]; c0 text[]; k int; cc text;
begin
  if n = '' then return null; end if;
  hint := geo_norm(substring(p_name from '\(([^)]+)\)'));
  dom := lower(coalesce(substring(p_email from '@([^>\s]+)'), ''));
  -- câmara / município
  r := substring(n from '^(?:cm|camara municipal|municipio)(?: d[aeo]s?)? (.+)$');
  if r is not null then
    r := regexp_replace(r, ' ?\(.*$', '');
    select code into cc from geo_units where level = 'm' and n_name = geo_norm(r) limit 1;
    if cc is not null then return cc; end if;
  end if;
  -- junta / união de freguesias
  r := substring(geo_norm(regexp_replace(p_name, '\([^)]*\)', ' ', 'g')) from '^(?:jf|uf|junta de freguesia|junta|uniao das freguesias|uniao de freguesias|uniao freguesias|uniao freguesia|freguesia)(?: d[aeo]s?)? (.+)$');
  if r is not null then
    -- "JF São Sebastião (Setúbal)": o que está entre parênteses é o concelho
    if hint <> '' then
      select code into cc from geo_units where level = 'm' and (n_name = hint or n_tight = replace(hint, ' ', '')) limit 1;
      if cc is not null then return cc; end if;
    end if;
    select array_agg(code) into c from geo_units where level = 'f' and (n_name = r or n_abbr = r or n_name = 'uniao das freguesias de ' || r or n_name = 'uniao das freguesias da ' || r or n_name = 'uniao das freguesias do ' || r
      or geo_norm(substring(name from '\(([^)]*)\)')) = r
      or n_key = geo_key(r) or n_key2 = geo_key(r) or n_key = geo_key('uniao das freguesias ' || r));
    if coalesce(array_length(c, 1), 0) = 0 then
      -- nome parcial de uma união ("Baixa da Banheira" → "Baixa da Banheira e Vale da Amoreira")
      select array_agg(code) into c from geo_units where level = 'f' and (n_abbr like r || ' e %' or n_abbr like '% e ' || r or n_abbr like r || ' %' and length(r) > 6 and n_abbr like '%' || ' e ' || '%'
        -- "Vale da Amoreira e Baixa da Banheira" (outra ordem)
        or r like '% e %' and not exists (select 1 from unnest(string_to_array(r, ' e ')) p where position(p in n_abbr) = 0));
    end if;
    k := coalesce(array_length(c, 1), 0);
    if k > 1 and dom <> '' then
      c0 := c;
      select array_agg(f) into c from unnest(c0) f join geo_units m on m.code = left(f, 4) where length(m.n_tight) >= 4 and m.n_tight <> replace(r, ' ', '') and position(m.n_tight in replace(replace(dom, '-', ''), '.', '')) > 0;
      if coalesce(array_length(c, 1), 0) = 0 then c := c0; end if;
      k := coalesce(array_length(c, 1), 0);
    end if;
    if k = 1 then return left(c[1], 4); end if;
    if k > 1 and (select count(distinct left(f, 2)) from unnest(c) f) = 1 then return left(c[1], 2); end if;
    -- "UF Setúbal", "JF Sintra": o nome é o do concelho
    if k = 0 then
      select code into cc from geo_units where level = 'm' and n_name = r limit 1;
      if cc is not null then return cc; end if;
    end if;
  end if;
  -- domínio do email: cm-setubal.pt, m-alcacerdosal.pt, mun-montijo.pt, cm-lisboa.pt
  r := substring(dom from '^(?:cm|m|mun|municipio)-([a-z]+)\.');
  if r is not null then
    select code into cc from geo_units where level = 'm' and n_tight = r limit 1;
    if cc is not null then return cc; end if;
  end if;
  return null;
end $$;

create or replace function public.geo_apply(cl clients) returns clients language plpgsql stable set search_path = public as $$
declare g text; c2 text;
begin
  select g2 into g from (select geo_guess(cl.name, coalesce(cl.email, (select email from client_contacts where client_id = cl.id and email like '%@%' limit 1))) g2) z;
  if g is null then cl.distrito := null; cl.concelho := null; return cl; end if;
  select name into cl.distrito from geo_units where code = left(g, 2);
  if length(g) >= 4 then select name into c2 from geo_units where code = left(g, 4); cl.concelho := c2; else cl.concelho := null; end if;
  return cl;
end $$;

create or replace function public.clients_geo_trg() returns trigger language plpgsql security definer set search_path = public as $$
declare x clients;
begin
  if new.geo_manual then return new; end if;
  if tg_op = 'UPDATE' and new.name is not distinct from old.name and new.email is not distinct from old.email and old.distrito is not null then return new; end if;
  x := geo_apply(new); new.distrito := x.distrito; new.concelho := x.concelho;
  return new;
end $$;
drop trigger if exists clients_geo on public.clients;
create trigger clients_geo before insert or update of name, email, geo_manual on public.clients for each row execute function public.clients_geo_trg();

-- carregar a tabela a partir do site (uma vez): ver geo_load()
create or replace function public.geo_load(p jsonb) returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  insert into geo_units(code, level, name, abbr, n_name, n_abbr, n_tight, n_key, n_key2)
  select x->>0, case length(x->>0) when 2 then 'd' when 4 then 'm' else 'f' end, x->>1, nullif(x->>2, ''),
         geo_norm(x->>1), geo_norm(coalesce(nullif(x->>2, ''), x->>1)), replace(geo_norm(x->>1), ' ', ''),
         geo_key(x->>1), geo_key(coalesce(nullif(x->>2, ''), x->>1))
    from jsonb_array_elements(p) x
  on conflict (code) do update set name = excluded.name, abbr = excluded.abbr, n_name = excluded.n_name, n_abbr = excluded.n_abbr, n_tight = excluded.n_tight, n_key = excluded.n_key, n_key2 = excluded.n_key2;
  get diagnostics n = row_count; return n;
end $$;
revoke all on function public.geo_load(jsonb) from public, anon, authenticated;

-- carregamento inicial (feito uma vez): select geo_load((select content::jsonb from net._http_response where id = <pedido a https://projetosab.areandbe.pt/geo-pt.json>));
-- depois: update clients … set distrito/concelho = geo_apply(...) para todos os que não têm geo_manual.
-- Correções feitas à mão (geo_manual): JF Alvalade, Arroios, Carnide, Santa Clara, Santa Maria Maior, Santo António e São Vicente → Lisboa;
-- JF Aldeia Paio Pires → Seixal; JF Moita → Moita; dois registos de Alcochete → Alcochete.
