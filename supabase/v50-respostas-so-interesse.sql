-- v50 · Respostas a envios comerciais: só abre oportunidade quando há interesse.
-- Feito na base de dados (vale para o motor "outreach" sem o republicar):
--  1) classify_reply(texto) → 'recusa' | 'cortesia' | 'neutra' | 'interesse'
--  2) ao criar a oportunidade automática de uma resposta, se não for 'interesse', não a cria
--  3) a resposta fica marcada (reply_kind) e o aviso à equipa diz que não foi aberta oportunidade
create or replace function public.classify_reply(p text) returns text language plpgsql immutable as $f$
declare t text; parts text[]; nxt text; i int;
begin
  t := regexp_replace(coalesce(p, ''), '^\[Respondeu de [^\]]*\]\s*', '');
  -- só o texto novo (antes da mensagem citada); num reencaminhamento sem texto, a mensagem reencaminhada
  parts := regexp_split_to_array(t, '\s(De|From|Enviado|Sent|Data|Date)\s*:|-{3,}\s*(Original|Mensagem)|\sEm .{5,80} escreveu|\sOn .{5,80} wrote', 'i');
  t := coalesce(parts[1], '');
  if length(regexp_replace(t, '\s', '', 'g')) < 25 then
    for i in 2 .. coalesce(array_length(parts, 1), 1) loop
      nxt := regexp_replace(parts[i], '^.{0,500}?(Assunto|Subject)\s*:\s*((re|res|fw|fwd|enc|reenc)\s*:\s*)*', '', 'i');
      if length(regexp_replace(nxt, '\s', '', 'g')) >= 25 then t := t || ' ' || nxt; exit; end if;
    end loop;
  end if;
  t := lower(t);
  -- interesse forte vence uma recusa
  if t ~ '(gostar[ií]amos|podemos (marcar|agendar|falar|reunir)|marcar (uma )?reuni|enviem?(-nos| nos)? (uma |a )?(proposta|or[cç]amento)|or[cç]amento para|quanto (custa|fica)|(solicitar|pedimos|pe[cç]o) (o envio de )?(uma |a )?(cota[cç][aã]o|proposta|or[cç]amento))' then return 'interesse'; end if;
  if t ~ '(n[aã]o (temos|teremos|tenho|terei|estamos|estaremos|estou|ficamos) (com )?(qualquer |nenhum |grande |muito )?interes+e|sem interes+e|n[aã]o (estamos|estou|ficamos) interessad|not interested|n[aã]o (nos |me )?(faz|far[aá]|fazia) (muito )?sentido|n[aã]o se (enquadra|adequa|aplica)|n[aã]o (s[aã]o|[eé]|ser[aã]o|ser[aá]|seria|seriam) (de momento |neste momento )?necess[aá]ri|n[aã]o (necessitamos|precisamos|pretendemos|vamos avan[cç]ar|iremos avan[cç]ar|vamos contratar)|meios pr[oó]prios|equipa (pr[oó]pria|interna)|(equipamento|pessoal t[eé]cnico)[^.]{0,40}(pr[oó]pri|capaz)|contrato em vigor|contratualizad|(temos|existe|h[aá]) (j[aá] )?(um |uma )?(procedimento|contrato|acordo) (com|em vigor)|(encontra-se|est[aá]|se encontra)[^.]{0,40}assegurad|n[aã]o (as |o |os |a )?(podemos|poderemos|conseguimos) (considerar|incluir|aceitar|avan[cç]ar|atender)|n[aã]o [eé] poss[ií]vel (assumir|avan[cç]ar|considerar|aceitar)|(programa[cç][aã]o|plano de a[c]?tividades)[^.]{0,60}(definid|fechad|conclu[ií]d|complet)|n[aã]o temos nada previsto|infelizmente,? n[aã]o|n[aã]o (temos|h[aá]) (or[cç]amento|verba|cabimento)|j[aá] (temos|tem|est[aá]|est[aã]o)[^.]{0,40}(organizad|fechad|definid|tratad))' then return 'recusa'; end if;
  if t ~ '(mais (informa[cç][aã]o|informa[cç][oõ]es|detalhes)|enviem?(-nos| nos| me|-me)? (mais |a |as )?(informa|detalhe|condi[cç])|liguem?(-me| me|-nos| nos)|contact(e|em)(-me| me|-nos| nos)|(podem|pode) (ligar|contactar|telefonar)|interessad|interesse em|temos interesse|como funciona|valores|pre[cç]os?|custo|reuni[aã]o|agendar|proposta|or[cç]amento|cota[cç][aã]o|disponibilidade para)' then return 'interesse'; end if;
  if t ~ '(acus(ar|amos|o|a-se) (a |boa )?rece[cç][aã]o|recebemos o (vosso|seu) (email|e-mail|contacto)|encaminh|remet(ido|emos|eremos|ida) (ao|aos|para)|para (os )?(devidos )?efeitos|tom(amos|[aá]mos) (boa )?nota|ficamos com o (vosso|seu|v/) contacto|(sugiro|sugerimos) que (entre|contacte)|(pass[aá]mos|transmitimos) a informa|assunto [eé] (tratado|com)|passa a utilizar o endere[cç]o)' then return 'cortesia'; end if;
  return 'neutra';
end $f$;

-- 2) oportunidade automática de uma resposta: só se houver interesse
create or replace function public.deals_only_interest() returns trigger language plpgsql as $f$
begin
  if new.source = 'Prospeção ativa (email)' and coalesce(new.notes, '') ~ '^Respondeu ao envio comercial "' and coalesce(new.notes, '') !~ 'marcado à mão'
     and public.classify_reply(split_part(new.notes, E'\n\n', 2)) <> 'interesse' then
    return null;  -- não cria: a resposta fica registada no envio, sem oportunidade
  end if;
  return new;
end $f$;
drop trigger if exists deals_only_interest on public.deals;
create trigger deals_only_interest before insert on public.deals for each row execute function public.deals_only_interest();

-- 3a) a resposta sem oportunidade fica com o tipo (recusa, cortesia, neutra)
create or replace function public.recipient_reply_kind() returns trigger language plpgsql as $f$
declare k text;
begin
  if new.outcome = 'respondeu' and old.outcome is distinct from 'respondeu' and new.deal_id is null and new.reply_kind is null and new.reply_snippet is not null then
    k := public.classify_reply(new.reply_snippet);
    if k <> 'interesse' then new.reply_kind := k; end if;
  end if;
  return new;
end $f$;
drop trigger if exists recipient_reply_kind on public.outreach_recipients;
create trigger recipient_reply_kind before update on public.outreach_recipients for each row execute function public.recipient_reply_kind();

-- 3b) o aviso "Já está no CRM" de uma resposta sem oportunidade passa a dizer a verdade
create or replace function public.notif_reply_fix() returns trigger language plpgsql as $f$
begin
  if new.kind = 'envio' and new.url like '#/envio/%' and new.body like '%Já está no CRM em "Em conversa"%' then
    new.body := replace(new.body, 'Já está no CRM em "Em conversa": responde hoje.', 'Não encontrei sinais de interesse, por isso não abri oportunidade no CRM. Lê a resposta e, se houver interesse, abre a oportunidade no envio.');
  end if;
  return new;
end $f$;
drop trigger if exists notif_reply_fix on public.notifications;
create trigger notif_reply_fix before insert on public.notifications for each row execute function public.notif_reply_fix();
