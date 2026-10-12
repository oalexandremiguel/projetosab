# Plataforma interna Are&Be

- `site/` — páginas publicadas no Netlify (https://projetosab.areandbe.pt). Cada alteração em `main` é publicada automaticamente.
- `supabase/` — migrações SQL e Edge Functions (referência; não são publicadas).

Os dados (projetos, pagamentos, clientes…) vivem no Supabase e não são afetados pelos deploys.
Nunca colocar a chave `service_role`/`secret` neste repositório.
