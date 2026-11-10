-- v38 · Etiquetas automáticas nos emails novos da Caixa de entrada (Zoho Mail)
-- De 5 em 5 minutos: lê os últimos emails da Caixa de entrada de quem tiver a opção ligada e aplica as etiquetas
-- (serviço, criador, artista, Agências/Marcas, Autarquia). Não move nem apaga nada: a pessoa arruma à mão.
-- Usa a função mail-organize (op=list e op=label) através de zm_call.

create table if not exists public.mail_autolabel_users (
  user_email text primary key,
  inbox_folder_id text not null,
  active boolean not null default true
);
create table if not exists public.mail_autolabel_labels (
  user_email text not null,
  name text not null,
  zid text not null,
  primary key (user_email, name)
);
create table if not exists public.mail_autolabel_seen (
  user_email text not null,
  id text not null,
  labels text,
  seen_at timestamptz not null default now(),
  primary key (user_email, id)
);
create table if not exists public.mail_autolabel_req (
  rid bigint primary key,
  user_email text not null,
  kind text not null,          -- 'list' | 'label'
  created_at timestamptz not null default now(),
  done boolean not null default false
);
alter table public.mail_autolabel_users enable row level security;
alter table public.mail_autolabel_labels enable row level security;
alter table public.mail_autolabel_seen enable row level security;
alter table public.mail_autolabel_req enable row level security;
revoke all on public.mail_autolabel_users, public.mail_autolabel_labels, public.mail_autolabel_seen, public.mail_autolabel_req from anon, authenticated;

-- Regras (as mesmas da arrumação de novembro de 2026), devolve os nomes das etiquetas
create or replace function public.mail_autolabel_classify(p_from text, p_subject text) returns text[]
language sql immutable as $$
  with x as (select lower(coalesce(substring(p_from from '@([^>\s]+)'), '')) d, coalesce(p_subject, '') s)
  select coalesce(array_remove(array[
    -- avisos automáticos e calendário: sem etiquetas
    case when s ~* '^\s*(lida:|lido:|read:|read-receipt|not read|resposta autom|automatic reply|auto.?reply|out of office|ausência|ausente|accepted:|aceite:|declined:|tentative:|undeliverable|delivery status|recall:)'
           or d ~ '(zohocalendar|zohochat|zohomeeting|^mail\.zoho|mailer-daemon|postmaster|google\.com|linkedin\.com)' then '__skip' end,
    -- criadores
    case when s ~* 'tiago david' then 'Tiago David' end,
    case when s ~* 'yara' then 'Yara Lacerda' end,
    case when s ~* '(in[eê]s gens|gens mendes)' then 'Inês Gens Mendes' end,
    case when s ~* 'joana ?gentil' then 'Joana Gentil' end,
    case when s ~* 'andreia guerreiro' then 'Andreia Guerreiro' end,
    case when s ~* 'toni vicente' then 'Toni Vicente' end,
    -- artistas
    case when s ~* '(r[uú]ben branco|r[uú]bem|vistoria)' then 'Rúben Branco' end,
    case when s ~* '\mberg\M' then 'Berg' end,
    case when s ~* 'peculiar' then 'Peculiar' end,
    case when s ~* 'lu[ií]s sequeira' then 'Luís Sequeira' end,
    case when s ~* 'mulheres em concerto' then 'Mulheres em Concerto' end,
    -- serviços
    case when s ~* '(streaming|transmiss|em direto|\mlive\M|assembleia)' then 'Streaming' end,
    case when s ~* '(som (e|&) luz|sonoriza|ilumina|t[eé]cnico de som|backline|equipamento de som|som e imagem)' then 'Som e Luz' end,
    case when s ~* '(redes sociais|social media|gest[aã]o de redes|plano de (conte[uú]dos|marketing)|publica[cç][oõ]es|\mcopy\M|comunica[cç][aã]o digital|website)' then 'Comunicação' end,
    case when s ~* '(v[ií]deo|foto|filmag|reportagem|drone|aftermovie|rubrica)' and s !~* '(videochamada|v[ií]deo ?chamada|video ?call|videoconfer)' then 'Vídeo e Fotografia' end,
    case when s ~* '(arte urbana|mural|graffiti|fachada)' then 'Arte Urbana' end,
    -- quem escreve
    case when d ~ '(samy\.com|samyroad|humantohuman|sa365|youplanet|notable\.pt|platy|primetag|ydigitalmedia|socialpubli|ellephant|youzz|quiosquepr|wowmeagency|adagietto|canelapr|dmc\.buzz|inphluent|brasacreatives|mbdigital|ditaagencia|growtag|lumpartners|creator-hero|madremedia|comunicacaoaparte|toosocial|doublevision|dentsu|havas|lpmcom|showpress|birdsong|mohit|pressclub|lift\.com|phormula|braver|companhiasolucoes)' then 'Agências' end,
    case when d ~ '(kikocosmetics|loreal|sephora|foreo|thehutgroup|clarins|repsol|lactogal|effem|warnermusic|umusic|bioderma|maybelline|lidl|vinted|intermarche|continente|sonae|hbo|letyshops|surfshark|meo\.pt|vigor)' then 'Marcas' end,
    case when d ~ '(^|\.)(cm|jf|uf|mun|m)-[a-z]' or d ~ '(freguesia|camara|municipio|^jfss\.pt|ufbbva|jfpinhalnovo)' then 'Autarquia' end
  ], null), '{}') from x
$$;

-- Um passo: trata as listagens que já chegaram e pede uma nova
create or replace function public.mail_autolabel_tick() returns int language plpgsql security definer set search_path = public, net as $$
declare u record; q record; m jsonb; labs text[]; n int := 0; lb text; a_id text[]; a_l text[];
begin
  for u in select * from mail_autolabel_users where active loop
    -- 1) listagens anteriores já respondidas
    for q in select r.rid, h.content from mail_autolabel_req r join net._http_response h on h.id = r.rid
             where r.user_email = u.user_email and r.kind = 'list' and not r.done loop
      update mail_autolabel_req set done = true where rid = q.rid;
      if q.content is null or left(q.content, 1) <> '{' or (q.content::jsonb)->'data' is null then continue; end if;
      a_id := '{}'; a_l := '{}';
      for m in select * from jsonb_array_elements((q.content::jsonb)->'data') loop
        if exists (select 1 from mail_autolabel_seen s where s.user_email = u.user_email and s.id = m->>'id') then continue; end if;
        labs := mail_autolabel_classify(m->>'from', m->>'subject');
        insert into mail_autolabel_seen(user_email, id, labels) values (u.user_email, m->>'id', array_to_string(labs, ',')) on conflict do nothing;
        if not ('__skip' = any(labs)) then
          for lb in select unnest(labs) loop a_id := a_id || (m->>'id'); a_l := a_l || lb; end loop;
        end if;
      end loop;
      for lb in select distinct x from unnest(a_l) x loop
        insert into mail_autolabel_req(rid, user_email, kind)
        select zm_call('mail-organize', jsonb_build_object('user_email', u.user_email, 'op', 'label',
                 'ids', (select jsonb_agg(i) from unnest(a_id, a_l) t(i, k) where k = lb), 'label_id', b.zid)), u.user_email, 'label'
          from mail_autolabel_labels b where b.user_email = u.user_email and b.name = lb;
        n := n + 1;
      end loop;
    end loop;
    -- 2) nova listagem (os 50 mais recentes da Caixa de entrada)
    insert into mail_autolabel_req(rid, user_email, kind)
    values (zm_call('mail-organize', jsonb_build_object('user_email', u.user_email, 'op', 'list', 'folder_id', u.inbox_folder_id, 'limit', 50)), u.user_email, 'list');
  end loop;
  delete from mail_autolabel_req where created_at < now() - interval '2 days';
  return n;
end $$;
revoke all on function public.mail_autolabel_tick() from public, anon, authenticated;

select cron.schedule('mail-autolabel', '*/5 * * * *', 'select public.mail_autolabel_tick()');

-- Ligado para a Mariana (Caixa de entrada 1107151000000002014); etiquetas carregadas com os ids do Zoho dela.
-- Os emails que já estavam na caixa a 10/11/2026 foram marcados como vistos (não são reetiquetados).
