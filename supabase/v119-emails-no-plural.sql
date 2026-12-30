-- v119 · Modelos de email: sempre no plural (nós → vocês)
update public.email_templates set updated_at = now(), body =
  replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(body,
    'como está?', 'como estão?'),
    'envio em anexo', 'enviamos em anexo'),
    'Fico a aguardar', 'Ficamos a aguardar'),
    'Volto ao contacto que vos enviei há uns dias', 'Voltamos ao email que vos enviámos há uns dias'),
    'Queria saber', 'Queríamos saber'),
    'Sou da Are&Be, uma empresa', 'Somos a Are&Be, uma empresa'),
    'Vi o trabalho', 'Vimos o trabalho'),
    'e acredito que podemos', 'e acreditamos que podemos'),
    'Já algum tempo que não trabalhamos juntos e lembrei-me de vocês', 'Já há algum tempo que não trabalhamos juntos e lembrámo-nos de vocês'),
    'imagino que', 'imaginamos que'),
    'que vos escrevo', 'que vos escrevemos'),
    'Deixo-vos', 'Deixamos-vos'),
    'Não quero ser insistente', 'Não queremos ser insistentes'),
    'é o meu último email', 'é o nosso último email'),
    'fico a aguardar', 'ficamos a aguardar'),
    'escrevemos-vos', 'escrevemo-vos')
where true;
