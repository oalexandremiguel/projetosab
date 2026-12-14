-- Expõe o schema cronometro na Data API (aplicado à mão via SQL em 14/12/2026).
-- ATENÇÃO: esta definição na role tem prioridade sobre o campo "Exposed schemas" do painel do Supabase.
-- Para acrescentar ou retirar schemas no futuro, alterar aqui (ou fazer `alter role authenticator reset pgrst.db_schemas`
-- e voltar a usar o painel).
alter role authenticator set pgrst.db_schemas = 'public, graphql_public, cronometro';
notify pgrst, 'reload config';
notify pgrst, 'reload schema';
