-- v100 · Propostas: o cliente pode escolher mais do que um pacote (ex.: pacote + opcional, ou os dois pacotes)
-- proposals.chosen_options int[]; RPC accept_proposal_options(p_token, p_name, p_note, p_billing, p_options int[]) soma os pacotes
-- (cada um com o seu desconto); get_proposal_public passa a devolver chosen_options. (Aplicado na migração propostas_varios_pacotes.)
alter table proposals add column if not exists chosen_options integer[];
