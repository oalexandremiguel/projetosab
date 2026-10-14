-- v6 · Sistema comercial: propostas por oportunidade, cadências, modelos de email,
-- reunião semanal, pós-venda. JÁ APLICADO em 14/10/2026 (em 3 migrações). Mantido como registo.

alter table public.proposals alter column project_id drop not null;
alter table public.proposals add column if not exists deal_id uuid references public.deals(id) on delete set null;
create index if not exists proposals_deal_idx on public.proposals(deal_id);

alter table public.deals add column if not exists cadence text;
alter table public.deals add column if not exists cadence_step int;
alter table public.clients add column if not exists no_reactivation boolean not null default false;
alter table public.company_settings add column if not exists booking_url text default 'https://eu.bigin.online/areandbe/bookings/meeting';
update public.company_settings set booking_url = 'https://eu.bigin.online/areandbe/bookings/meeting' where booking_url is null;

alter table public.projects add column if not exists postsale jsonb not null default '{}'::jsonb;

create table if not exists public.email_templates (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  kind text not null default 'outro',
  subject text,
  body text not null default '',
  position int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.email_templates enable row level security;
drop policy if exists email_templates_member on public.email_templates;
create policy email_templates_member on public.email_templates for all to authenticated using (public.is_member()) with check (public.is_member());

insert into public.email_templates (name, kind, subject, body, position)
select * from (values
 ('Reativação de cliente', 'reativacao', 'Are&Be · novidades para {empresa}',
  E'Olá {nome},\n\nEspero que esteja tudo bem por aí.\n\nJá algum tempo que não trabalhamos juntos e lembrei-me de vocês ao preparar a programação dos próximos meses. Desde o nosso último projeto reforçámos a área de audiovisual (som, luz, vídeo e streaming) e temos ajudado várias entidades a dar mais visibilidade aos seus eventos.\n\nTêm algum evento ou iniciativa pensada para os próximos meses em que possamos ajudar? Podemos marcar 20 minutos para conversar:\n{link_reuniao}\n\nUm abraço,\n{assinatura}', 1),
 ('Prospeção a frio', 'frio', 'Som, luz, vídeo e streaming para os eventos de {empresa}',
  E'Olá {nome},\n\nSou da Are&Be, uma empresa de produção audiovisual (som, luz, vídeo, fotografia e streaming) que trabalha com câmaras municipais, marcas e agências.\n\nVi o trabalho que {empresa} tem feito e acredito que podemos ajudar a tornar os vossos próximos eventos mais simples de organizar e com mais alcance.\n\nFaz sentido marcarmos uma conversa curta? Pode escolher o horário aqui:\n{link_reuniao}\n\nCom os melhores cumprimentos,\n{assinatura}', 2),
 ('Follow-up', 'followup', 'Re: {oportunidade}',
  E'Olá {nome},\n\nVolto ao contacto que enviei há uns dias, para saber se teve oportunidade de ver.\n\nSe for mais fácil, posso ligar-lhe esta semana. Qual o melhor dia e hora?\n\nObrigado,\n{assinatura}', 3),
 ('Follow-up da proposta', 'followup_proposta', 'Proposta {oportunidade}',
  E'Olá {nome},\n\nQueria saber se tiveram oportunidade de analisar a nossa proposta para {oportunidade}.\n\nSe houver alguma dúvida, ajuste de âmbito ou de valores, estamos disponíveis para rever em conjunto. Podemos marcar uma chamada rápida:\n{link_reuniao}\n\nCom os melhores cumprimentos,\n{assinatura}', 4),
 ('Último contacto', 'ultimo', 'Fecho do contacto · {oportunidade}',
  E'Olá {nome},\n\nNão quero ser insistente, por isso este é o meu último email sobre este assunto.\n\nSe neste momento não fizer sentido, sem problema: fico a aguardar quando surgir uma nova oportunidade. Se fizer, basta responder a este email.\n\nObrigado pela atenção,\n{assinatura}', 5),
 ('Inquérito de satisfação', 'satisfacao', 'Como correu {oportunidade}?',
  E'Olá {nome},\n\nMuito obrigado pela confiança no projeto {oportunidade}.\n\nPara continuarmos a melhorar, gostávamos muito da vossa opinião. São só 2 minutos:\n{link_satisfacao}\n\nUm abraço,\n{assinatura}', 6),
 ('Pedido de referência', 'referencia', 'Um pequeno pedido',
  E'Olá {nome},\n\nFoi um prazer trabalhar convosco em {oportunidade}.\n\nGrande parte dos nossos novos clientes chega por recomendação. Conhece alguém (outra entidade, empresa ou agência) a quem o nosso trabalho possa ser útil? Se nos puser em contacto, prometemos tratar a pessoa tão bem como vos tratámos.\n\nObrigado,\n{assinatura}', 7)
) v(name, kind, subject, body, position)
where not exists (select 1 from public.email_templates);

create table if not exists public.sales_meetings (
  id uuid primary key default gen_random_uuid(),
  meeting_date date not null default current_date,
  notes text,
  commitments jsonb not null default '[]'::jsonb,
  snapshot jsonb,
  closed_at timestamptz,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.sales_meetings enable row level security;
drop policy if exists sales_meetings_admin on public.sales_meetings;
create policy sales_meetings_admin on public.sales_meetings for all to authenticated using (public.is_admin()) with check (public.is_admin());

create or replace function public.deal_stage_log_trg()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' or new.stage is distinct from old.stage then
    insert into deal_stage_log (deal_id, from_stage, to_stage, changed_by)
    values (new.id, case when tg_op = 'UPDATE' then old.stage end, new.stage, auth.uid());
  end if;
  return null;
end $$;

create or replace function public.deals_stage_flow()
returns trigger language plpgsql set search_path = public as $$
declare v_project uuid; v_net numeric; v_vat numeric;
begin
  if tg_op = 'INSERT' or new.stage is distinct from old.stage then
    new.stage_changed_at := now();
  end if;
  if new.stage = 'adjudicado' and new.project_id is null
     and ((tg_op = 'INSERT' and new.won_at is null) or (tg_op = 'UPDATE' and old.stage is distinct from 'adjudicado')) then
    if tg_op = 'UPDATE' then
      select net, vat_rate into v_net, v_vat from public.proposals where deal_id = new.id order by created_at desc limit 1;
    end if;
    insert into public.projects (name, client_id, client_name, contact_id, client_contact, client_email, client_phone,
                                 business_line, status, owner_id, owner_all, event_date, location, bigin_url, notes,
                                 budget_client_price, budget_vat_rate)
    values (new.name, new.client_id, coalesce(new.client_name,''), new.contact_id, new.client_contact, new.client_email, new.client_phone,
            new.business_line, 'preparacao', new.owner_id, new.owner_all, new.event_date, new.location, new.bigin_url,
            nullif(concat_ws(E'\n', new.notes,
              case when new.value_estimate is not null then 'Valor estimado no CRM: ' || translate(to_char(new.value_estimate, 'FM999,999,990.00'), ',.', '.,') || ' € s/ IVA' end), ''),
            v_net, coalesce(v_vat, 23))
    returning id into v_project;
    new.project_id := v_project;
    new.won_at := coalesce(new.won_at, now());
    if tg_op = 'UPDATE' then
      update public.proposals set project_id = v_project where deal_id = new.id and project_id is null;
    end if;
  end if;
  return new;
end $$;

create or replace function public.feedback_testimonial_idea()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_p record;
begin
  if new.testimonial_ok and coalesce(trim(new.liked_most), '') <> '' then
    select name, client_name, business_line into v_p from projects where id = new.project_id;
    insert into mkt_posts (title, status, ch_ig, ch_fb, ch_li, format, pillar, business_line, caption, notes)
    values ('Testemunho · ' || coalesce(nullif(v_p.client_name, ''), v_p.name), 'ideia', true, true, true, 'Post (imagem)', 'Projetos & bastidores',
            nullif(v_p.business_line, ''),
            '"' || trim(new.liked_most) || '"' || coalesce(E'\n— ' || nullif(concat_ws(', ', new.respondent_name, new.respondent_role), ''), ''),
            'Criado automaticamente a partir do inquérito de satisfação do projeto ' || coalesce(v_p.name, '') || ' (testemunho autorizado).');
  end if;
  return null;
end $$;
drop trigger if exists feedback_testimonial on public.feedback;
create trigger feedback_testimonial after insert on public.feedback for each row execute function public.feedback_testimonial_idea();

-- 14/10/2026 · Zoho Calendar: tabela privada zoho_config, colunas zoho_* nas oportunidades,
-- trigger deals_zoho_sync (pg_net -> edge function zoho-calendar). Aplicado por migração.
