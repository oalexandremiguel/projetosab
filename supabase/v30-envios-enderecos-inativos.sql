-- v30 · Envios comerciais: endereços inativos e primeiro nome
-- 1) mail_inactive: endereços que sabemos que já não funcionam (devolvidos com erro permanente, ou com
--    resposta automática "já não trabalho aqui / este email deixou de estar ativo"). Não se envia
--    para eles, nem o 1.º email nem o follow-up, em nenhum envio.
-- 2) outreach_recipients.first_name: nomes no formato "Apelido, Nome" (ex. "Torres,  Carolina")
--    passam a dar "Carolina" e não "Torres,".

create table if not exists public.mail_inactive (
  email text primary key,
  reason text not null,          -- 'devolvido' | 'inativo'
  detail text,
  source text,                   -- de onde veio (envio, caixa, à mão)
  created_at timestamptz not null default now()
);
alter table public.mail_inactive enable row level security;
drop policy if exists mail_inactive_member on public.mail_inactive;
create policy mail_inactive_member on public.mail_inactive for all using (is_member()) with check (is_member());

create or replace function public.outreach_first_name(p_name text) returns text language plpgsql immutable as $$
declare s text; w text[]; f text;
begin
  s := btrim(coalesce(p_name, ''));
  if s = '' then return null; end if;
  -- corta o que vem depois de " | ", " - ", "_", "(" (ex. "Teresa Mesquita | Pondera", "Margarida Paiva_SHOWPRESS")
  s := btrim(split_part(regexp_replace(s, '(\s[|·–-]\s|_|\(|\s-\s?)', chr(1), 'g'), chr(1), 1));
  -- "Apelido, Nome" -> "Nome Apelido"
  if position(',' in s) > 0 then s := btrim(btrim(split_part(s, ',', 2)) || ' ' || btrim(split_part(s, ',', 1))); end if;
  w := regexp_split_to_array(s, '\s+');
  while array_length(w, 1) > 1 and w[1] ~* '^(dr|dra|drª|eng|enga|engª|arq|arqª|sr|sra|srª|prof|profª|exmo|exma)\.?$' loop w := w[2:]; end loop;
  f := w[1];
  if f is null or f = '' then return null; end if;
  -- MAIÚSCULAS -> Maiúscula inicial
  if length(f) > 1 and f = upper(f) then f := upper(left(f, 1)) || lower(substr(f, 2)); end if;
  return f;
end $$;

create or replace function public.outreach_recipients_fix_first() returns trigger language plpgsql as $$
begin
  if new.first_name is not null and (new.first_name ~ '[,|;_]' or (new.name ~ '^[^ ,]+,\s' and new.first_name = btrim(split_part(new.name, ',', 1)))) then
    new.first_name := public.outreach_first_name(new.name);
  elsif new.first_name is null and new.name ~ ',' then
    new.first_name := public.outreach_first_name(new.name);
  end if;
  return new;
end $$;
drop trigger if exists outreach_recipients_fix_first on public.outreach_recipients;
create trigger outreach_recipients_fix_first before insert or update of name, first_name on public.outreach_recipients
  for each row execute function public.outreach_recipients_fix_first();
