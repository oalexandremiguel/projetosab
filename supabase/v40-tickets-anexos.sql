-- v40 · Anexos nos tickets (prints, PDFs e outros documentos)
-- Guardados no bucket privado "tickets" (pasta = id do ticket); a lista fica em tickets.attachments [{ path, name, size, mime, by, at }].
alter table public.tickets add column if not exists attachments jsonb not null default '[]'::jsonb;

insert into storage.buckets (id, name, public, file_size_limit)
values ('tickets', 'tickets', false, 26214400)
on conflict (id) do nothing;

drop policy if exists tickets_files_read on storage.objects;
drop policy if exists tickets_files_insert on storage.objects;
drop policy if exists tickets_files_delete on storage.objects;
create policy tickets_files_read on storage.objects for select to authenticated using (bucket_id = 'tickets' and is_member());
create policy tickets_files_insert on storage.objects for insert to authenticated with check (bucket_id = 'tickets' and is_member());
create policy tickets_files_delete on storage.objects for delete to authenticated using (bucket_id = 'tickets' and (is_admin() or owner = auth.uid()));
