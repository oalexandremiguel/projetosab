-- v59 (aplicada): propostas com pacotes à escolha do cliente.
-- proposals.options: [{name, price (sem IVA, antes do desconto), items:[{desc,detail}], recommended}]
--   Com 2 ou mais pacotes, a proposta online mostra os pacotes; o cliente escolhe um e aceita.
-- proposals.chosen_option / chosen_name: pacote aceite. Ao aceitar, gross/net/vat/total passam a ser os do pacote,
--   o valor da oportunidade (deals.value_estimate) é atualizado e o aviso "Proposta aceite" indica o pacote.
-- get_proposal_public devolve também options, chosen_option, chosen_name.
-- accept_proposal_option(p_token, p_name, p_note, p_billing, p_option): usada pela página proposta.html.
alter table public.proposals add column if not exists options jsonb, add column if not exists chosen_option int, add column if not exists chosen_name text;
-- (corpo das funções: ver migração v59_proposal_packages no Supabase)
