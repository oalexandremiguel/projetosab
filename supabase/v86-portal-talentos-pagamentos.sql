-- Are&Be · Portal do Talento: ligar sozinho os pagamentos já existentes ao talento — 10/12/2026
-- Ao associar um talento a um projeto, os pagamentos a fornecedor desse projeto feitos ao fornecedor do talento
-- passam a aparecer no portal dele (com o estado da fatura e do pagamento). E o contrário: um pagamento novo
-- a esse fornecedor, num projeto onde o talento já está, liga-se à participação.
-- Se a ficha do talento ainda não tiver fornecedor, liga-se a um fornecedor com exatamente o mesmo nome.

create or replace function public.talent_supplier_of(p_talent uuid)
 returns uuid language plpgsql security definer set search_path = public as $$
declare c catalog_items; s uuid;
begin
  select * into c from catalog_items where id = p_talent;
  if c.id is null then return null; end if;
  if c.supplier_id is not null then return c.supplier_id; end if;
  select id into s from suppliers where lower(trim(name)) = lower(trim(c.name)) limit 2;
  if s is not null and (select count(*) from suppliers where lower(trim(name)) = lower(trim(c.name))) = 1 then
    update catalog_items set supplier_id = s where id = c.id;
    return s;
  end if;
  return null;
end $$;

create or replace function public.pt_link_payments() returns trigger language plpgsql security definer set search_path = public as $$
declare s uuid;
begin
  if new.deleted_at is not null then return new; end if;
  s := talent_supplier_of(new.talent_id);
  if s is null then return new; end if;
  -- só liga se o talento tiver um único papel neste projeto (com dois papéis, escolhe-se à mão no pagamento)
  if (select count(*) from project_talents where project_id = new.project_id and talent_id = new.talent_id and deleted_at is null) = 1 then
    update supplier_payments set project_talent_id = new.id, updated_at = now()
      where project_id = new.project_id and supplier_id = s and project_talent_id is null;
  end if;
  return new;
end $$;
drop trigger if exists pt_link_payments_trg on public.project_talents;
create trigger pt_link_payments_trg after insert on public.project_talents for each row execute function public.pt_link_payments();

create or replace function public.spay_link_talent() returns trigger language plpgsql security definer set search_path = public as $$
declare v uuid; n int;
begin
  if new.project_talent_id is not null or new.project_id is null then return new; end if;
  select count(*), min(pt.id::text)::uuid into n, v from project_talents pt join catalog_items c on c.id = pt.talent_id
    where pt.project_id = new.project_id and pt.deleted_at is null and c.supplier_id = new.supplier_id;
  if n = 1 then new.project_talent_id := v; end if;
  return new;
end $$;
drop trigger if exists spay_link_talent_trg on public.supplier_payments;
create trigger spay_link_talent_trg before insert or update of supplier_id, project_id on public.supplier_payments for each row execute function public.spay_link_talent();

-- Lembrete de fatura: não pedir quando a fatura já foi registada à mão (n.º de fatura)
create or replace function public.talent_reminders()
 returns integer language plpgsql security definer set search_path = public as $$
declare r record; n int := 0; today date := (now() at time zone 'Europe/Lisbon')::date; base text := 'https://projetosab.areandbe.pt/talento.html?t=';
begin
  for r in select pt.id, pt.option_until, p.name pname, c.id cid, c.name, c.contact_name, c.contact_email, c.upload_token
      from project_talents pt join projects p on p.id = pt.project_id join catalog_items c on c.id = pt.talent_id
      where pt.deleted_at is null and p.deleted_at is null and pt.status = 'opcao' and pt.option_until = today + 2 and c.upload_enabled
        and coalesce(c.contact_email, '') ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' loop
    insert into talent_mail_log (talent_id, kind, ref) values (r.cid, 'opcao', r.id::text) on conflict do nothing;
    if found then
      perform zm_call('talent-portal', jsonb_build_object('action', 'mail', 'kind', 'opcao', 'to', r.contact_email, 'name', coalesce(nullif(r.contact_name, ''), r.name),
        'title', r.pname, 'date', r.option_until, 'link', base || r.upload_token));
      n := n + 1;
    end if;
  end loop;
  for r in select pt.id, pt.project_id, p.name pname, c.id cid, c.name from project_talents pt join projects p on p.id = pt.project_id join catalog_items c on c.id = pt.talent_id
      where pt.deleted_at is null and p.deleted_at is null and pt.status = 'opcao' and pt.option_until < today loop
    insert into talent_mail_log (talent_id, kind, ref) values (r.cid, 'opcao_expirou', r.id::text) on conflict do nothing;
    if found then perform talent_notify('Opção expirou · ' || r.name, r.pname || ': a opção passou o prazo sem resposta.', '#/projeto/' || r.project_id); end if;
  end loop;
  for r in select sp.id, sp.total, p.name pname, c.id cid, c.name, c.contact_name, c.contact_email, c.upload_token
      from supplier_payments sp join project_talents pt on pt.id = sp.project_talent_id join projects p on p.id = pt.project_id join catalog_items c on c.id = pt.talent_id
      where sp.status in ('pedir_fatura','aguardar_fatura') and sp.invoice_file_id is null and nullif(trim(coalesce(sp.invoice_number, '')), '') is null and nullif(trim(coalesce(sp.invoice_url, '')), '') is null
        and pt.deleted_at is null and pt.status = 'confirmada' and c.upload_enabled and p.status not in ('cancelado')
        and coalesce(c.contact_email, '') ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
        and coalesce((select max(d.d) from talent_dates(p.id) d), (select max(item_date) from campaign_items where project_id = p.id and creator_id = c.id), p.event_date) <= today - 3 loop
    insert into talent_mail_log (talent_id, kind, ref) values (r.cid, 'fatura', r.id::text || ':' || to_char(today, 'IYYY-IW')) on conflict do nothing;
    if found then
      perform zm_call('talent-portal', jsonb_build_object('action', 'mail', 'kind', 'fatura', 'to', r.contact_email, 'name', coalesce(nullif(r.contact_name, ''), r.name),
        'title', r.pname, 'amount', r.total, 'link', base || r.upload_token || '#faturas'));
      n := n + 1;
    end if;
  end loop;
  for r in select ci.id, ci.title, ci.item_date, p.name pname, c.id cid, c.name, c.contact_name, c.contact_email, c.upload_token
      from campaign_items ci join projects p on p.id = ci.project_id join catalog_items c on c.id = ci.creator_id
      where ci.kind = 'conteudo' and ci.status = 'publicado' and ci.item_date <= today - 7 and ci.item_date >= today - 30 and p.deleted_at is null and c.upload_enabled
        and coalesce(c.contact_email, '') ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
        and not exists (select 1 from catalog_media m where m.campaign_item_id = ci.id) loop
    insert into talent_mail_log (talent_id, kind, ref) values (r.cid, 'estatisticas', r.id::text) on conflict do nothing;
    if found then
      perform zm_call('talent-portal', jsonb_build_object('action', 'mail', 'kind', 'estatisticas', 'to', r.contact_email, 'name', coalesce(nullif(r.contact_name, ''), r.name),
        'title', r.title, 'project', r.pname, 'date', r.item_date, 'link', base || r.upload_token || '#conteudos'));
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;
revoke execute on function public.talent_reminders(), public.talent_supplier_of(uuid) from anon, public;

-- Talentos já associados: ligar os pagamentos que já existem
do $$
declare pt record; s uuid;
begin
  for pt in select * from project_talents x where x.deleted_at is null
      and (select count(*) from project_talents y where y.project_id = x.project_id and y.talent_id = x.talent_id and y.deleted_at is null) = 1 loop
    s := talent_supplier_of(pt.talent_id);
    if s is not null then
      update supplier_payments set project_talent_id = pt.id, updated_at = now() where project_id = pt.project_id and supplier_id = s and project_talent_id is null;
    end if;
  end loop;
end $$;
