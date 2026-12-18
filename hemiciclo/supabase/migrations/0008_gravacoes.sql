-- Gravações (vídeo e áudio) de cada sessão, para os clientes descarregarem.
-- Os FICHEIROS não ficam no Supabase: ficam num armazenamento compatível com S3 (QNAP QuObjects / MinIO
-- no NAS da Are&Be, ou Cloudflare R2 como alternativa). Aqui só fica o registo de cada ficheiro.
-- O envio e a descarga passam pela função `cronometro-gravacoes`, que assina ligações temporárias.
create table if not exists cronometro.media (
  id uuid primary key default gen_random_uuid(),
  assembly_id uuid not null references cronometro.assemblies(id) on delete cascade,
  session_id uuid not null references cronometro.sessions(id) on delete cascade,
  tipo text not null check (tipo in ('video', 'audio', 'outro')),
  titulo text,                          -- ex.: "Vídeo integral", "Áudio da 2.ª reunião"
  nome text not null,                   -- nome original do ficheiro
  chave text not null unique,           -- caminho no armazenamento
  tamanho bigint,
  mime text,
  estado text not null default 'a_enviar' check (estado in ('a_enviar', 'disponivel', 'erro')),
  upload_id text,                       -- envio por partes em curso (S3 multipart)
  descarregamentos int not null default 0,
  criado_por uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  concluido_em timestamptz
);
create index if not exists media_session_idx on cronometro.media (session_id);

alter table cronometro.media enable row level security;
-- Clientes (contas da assembleia) veem as gravações disponíveis da sua assembleia; a Are&Be vê tudo.
create policy ler on cronometro.media for select to authenticated
  using (cronometro.is_super_admin() or (estado = 'disponivel' and cronometro.can_access(assembly_id)));
-- Só a Are&Be (super-admin) muda o registo diretamente; o envio é feito pela função com a chave de serviço.
create policy admin_escreve on cronometro.media for all to authenticated
  using (cronometro.is_super_admin()) with check (cronometro.is_super_admin());
grant select, insert, update, delete on cronometro.media to authenticated, service_role;
