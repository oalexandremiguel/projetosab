-- v106 · APLICAR SÓ COM O DEPLOY DO SITE (v105): o modelo de email passa a pedir que o link seja partilhado com a equipa.
update public.email_templates
   set body = E'Olá {nome},\n\nMuito obrigado pela confiança no projeto {oportunidade}.\n\nGostávamos de saber como correu do vosso lado. São 2 minutos:\n{link_satisfacao}\n\nO link é o mesmo para toda a equipa. Pedimos que o partilhem com quem acompanhou o projeto, para cada pessoa poder responder.\n\nUm abraço,\n{assinatura}',
       updated_at = now()
 where kind = 'satisfacao';
