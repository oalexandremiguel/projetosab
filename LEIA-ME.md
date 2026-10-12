# Are&Be · Plataforma interna: como pôr online

## Atualização para a versão 3 (CRM, documentos, impostos, Brevo)

A base de dados e as funções seguras **já foram atualizadas diretamente no Supabase**, sem tocar nos registos existentes. Falta só:

1. **Chave do Brevo:**
   - No Brevo, abre o menu do perfil → **SMTP e API** → **Chaves de API** → **Gerar uma nova chave de API**.
   - No Supabase (projeto "Projetos Are&Be"), vai a **Edge Functions → Secrets** → **Add new secret**.
   - Nome: `BREVO_API_KEY`. Valor: a chave do Brevo. Guarda.
2. **Publicar a pasta `site` no Netlify**, por cima da anterior (área **Deploys** → arrastar a pasta). O `config.js` já vem preenchido com o endereço e a chave pública do Supabase. Se tinhas preenchido o NIF e a morada no teu `config.js`, volta a colá-los.

O que já está no Supabase: tabela `deals` (CRM, que cria o projeto ao adjudicar), tabela `project_files` e a pasta privada de ficheiros `project-files`, colunas novas nas newsletters, e as funções `brevo` e `external-upload`. O ficheiro `instalacao/v3-crm-anexos-brevo.sql` tem a migração aplicada, para referência.

---

## Instalação de raiz

São 4 passos, feitos uma única vez (cerca de 20 minutos).

## Conteúdo da pasta

```
site/                     → é ESTA pasta que vai para o Netlify (inteira)
  index.html              → a plataforma (homepage com login e registo)
  feedback.html           → formulário público de satisfação para clientes
  upload.html             → página pública para pessoas de fora enviarem documentos para um projeto
  config.js               → onde colas as chaves do Supabase
  og-image.png            → miniatura com o logótipo nos links partilhados
  favicon.png, apple-touch-icon.png, icon-512.png → ícones com o logótipo
  _headers, _redirects    → segurança (escondem a plataforma do Google e esta pasta "instalacao")
  instalacao/
    schema.sql            → base de dados (corre-se no Supabase)
    LEIA-ME.md            → estas instruções
```

A pasta `instalacao` vai junto para o Netlify sem problema: fica bloqueada e não é visível online.

**Já tinhas corrido a versão anterior do `schema.sql`?** Corre o novo por cima. Os dados ficam, e os nomes de clientes escritos nos projetos passam automaticamente para a nova base de dados de Clientes.

**Miniatura dos links.** Ao partilhar o link da plataforma ou do formulário (WhatsApp, email, LinkedIn), aparece o logótipo da Are&Be. Está preparado para o endereço `https://projetosab.areandbe.pt`. Se usarem outro endereço, abre `index.html` e `feedback.html` e troca `projetosab.areandbe.pt` pelo endereço certo nas linhas `og:image` e `twitter:image`.

---

## 1. Criar a base de dados no Supabase

1. Entra em https://supabase.com e cria uma conta (o plano gratuito chega).
2. **New project**
   - Nome: `areandbe-interno`
   - Região: **West EU (Ireland)** ou **Central EU (Frankfurt)**
   - Guarda a palavra-passe da base de dados num sítio seguro.
3. Abre **SQL Editor → New query**, cola o conteúdo de `site/instalacao/schema.sql` e carrega em **Run**. Deve aparecer "Success".

## 2. Configurar o login

Em **Authentication**:

1. **Sign In / Providers → Email**
   - **Allow new users to sign up**: **ligado**. É o que permite o botão "Criar conta" da homepage. Ninguém entra sem aprovação de um administrador.
   - **Confirm email**: recomendamos **desligado**. A aprovação já protege o acesso, e o email gratuito do Supabase só envia poucas mensagens por hora. Se o deixares ligado, cada pessoa tem de confirmar o email antes de entrar.
2. **URL Configuration**
   - **Site URL**: o endereço final da plataforma, ex.: `https://projetosab.areandbe.pt`
   - **Redirect URLs**: adiciona o mesmo endereço e também o endereço `….netlify.app` que o Netlify te der.

## 3. Ligar a plataforma ao Supabase

1. No Supabase abre **Project Settings → API Keys** (ou **Data API**).
2. Copia o **Project URL** e a chave **anon / publishable**.
3. Abre `site/config.js` num editor de texto e cola os dois valores. Preenche também o NIF e a morada da Are&Be: aparecem nos emails de pedido de fatura.

⚠️ Nunca uses a chave **service_role / secret** no `config.js`.

## 4. Publicar no Netlify e criar as contas

1. Netlify → **Add new site → Deploy manually** e arrasta a pasta **`site`** inteira.
2. **Domain management → Add domain**: `projetosab.areandbe.pt`. O Alexandre cria na Amen o registo DNS que o Netlify indicar (um CNAME).
3. **A Mariana cria a conta primeiro**: abre o endereço, escolhe **Criar conta**, com nome, email e palavra-passe. A primeira conta criada fica logo **Administrador**.
4. O Alexandre faz o mesmo. O pedido dele aparece à Mariana em **Equipa → Pedidos de acesso** (e um aviso em O meu dia). A Mariana carrega em **Aprovar como administrador**.
5. Futuras pessoas seguem o mesmo caminho e são aprovadas como **Membro** ou **Administrador**.

Para atualizar a plataforma no futuro, arrasta de novo a pasta `site` para a área **Deploys** do mesmo site.

---

## Como funciona no dia a dia

**Bigin = até o negócio fechar.** Quando um negócio passa a "Ganho", cria-se o projeto aqui e cola-se o link do negócio do Bigin.

| Página | Para quê |
|---|---|
| **O meu dia** | Resumo dos projetos por estado, as tuas tarefas (incluindo as de "Todos"), próximos passos do CRM, próximos eventos e, para administradores, faturas por pedir, pagamentos, recebimentos em atraso, pedidos de acesso e o mapa de **IVA e retenções**. |
| **CRM** | Funil de oportunidades: Por contactar → Contactado → Follow up → Em conversa → Reunião agendada → Proposta de preço → Negociação/Revisão → Adjudicado / Recusado. Ao passar a **Adjudicado**, o projeto é criado automaticamente com os mesmos dados. |
| **Projetos** | Filtro "Os meus" (por defeito) ou "Todos". Dentro de cada projeto: tarefas, **documentos** (com link de envio para pessoas de fora), **orçamento**, fornecedores a pagar, faturação ao cliente, resumo financeiro e satisfação. |
| **Tarefas** | Vista **Quadro** (Por fazer → Em curso → Feito) ou **Por projeto**, para o panorama geral. As tarefas criadas num projeto aparecem nos dois sítios. |
| **Newsletters** | Um registo por newsletter, com os contactos (à mão, por CSV, dos Clientes ou copiados de outra newsletter), categorias, estado de cada contacto (por enviar, enviado, lido, não lido, reunião marcada) e datas. No topo: envios, lidos, não lidos, reuniões e taxa de abertura. |
| **Clientes** | Entidades, pessoas de contacto, projetos e satisfação de cada cliente. Exportável em CSV. |
| **Pagamentos** | Pedir fatura → A aguardar fatura → A pagamento → Pago. Os dados da fatura só aparecem a partir de "A pagamento". |
| **Recebimentos** | Por faturar → Faturado → Recebido. |
| **Fornecedores** | NIF, IBAN, email, IVA e retenção habituais. Exportável em CSV. |
| **Equipa** | Pedidos de acesso, pessoas e permissões. |

**Orçamento.** Cada linha tem descrição, fornecedor (opcional), quantidade, custo e preço de venda, sem IVA. Com fornecedor e custo, a linha cria o pagamento ao fornecedor num clique, já em "Pedir fatura". O botão **Faturar ao cliente** sugere o valor ainda por faturar. O resumo financeiro compara o orçamento com o que já está registado.

**Clientes, contactos e fornecedores.** Nos formulários, ao escrever o nome aparecem os que já existem. Se for novo, é criado ao guardar. Assim a base de dados vai-se construindo com o uso.

**"Todos".** Nas tarefas e no responsável do projeto, "Todos" mostra-os a toda a equipa. Uma tarefa de "Todos" fica feita quando alguém a marca como feita.

**Permissões.** Os **Administradores** veem tudo. Os **Membros** veem projetos, tarefas, clientes e satisfação, mas não veem orçamentos, fornecedores nem valores. Esta regra é aplicada na própria base de dados, não só no ecrã.

**Satisfação de clientes.** Cada projeto tem um link único (`…/feedback.html?t=…`), criado automaticamente. **Enviar por email** abre o programa de email do computador com a mensagem pronta para o contacto do projeto. Se usam o Zoho Mail no browser e o botão não abrir nada, usa **Copiar mensagem** e cola no Zoho. O cliente responde sem login e as respostas aparecem no projeto e na ficha do cliente.

**Retenção na fonte.** A plataforma calcula-a a partir da taxa que indicares. Confirma as taxas a aplicar a cada fornecedor com o vosso contabilista.

## Mudar cores

As cores estão no início de `index.html` e de `feedback.html`, na secção `:root` (por exemplo `--accent:#FCCB00`, o amarelo Are&Be).

## Cópias de segurança

Usa os botões **Exportar** (Projetos, Clientes, Fornecedores) uma vez por mês, ou no Supabase **Table Editor → Export → CSV** em cada tabela. O plano gratuito do Supabase não faz cópias diárias; o plano Pro faz.

Nota: no plano gratuito, um projeto Supabase sem qualquer utilização durante 7 dias é pausado. Com uso diário isso não acontece, e um projeto pausado reativa-se no painel com um clique.

## Newsletters: notas

- **Lidos** inclui quem marcou reunião (quem marca reunião leu). **Taxa de abertura** = lidos ÷ envios.
- Ao mudar o estado, as datas preenchem-se sozinhas com o dia de hoje se estiverem vazias. Podes sempre corrigi-las na tabela.
- **Importar CSV**: aceita ficheiros do Bigin (First Name, Last Name, Email, Account Name, Mobile) ou do Excel (Nome; Email; Empresa; Telemóvel; Categoria). Emails repetidos ou sem email válido são ignorados, e categorias novas no ficheiro são criadas automaticamente.
- **Envio pelo Brevo:** em cada newsletter, "Preparar envio" (assunto, remetente e conteúdo: o link da página da newsletter ou o HTML colado) → "Enviar teste" → "Enviar agora" ou "Agendar". Os contactos "por enviar" passam a "enviado".
- **Sincronizar com o Brevo** (também automático ao abrir a newsletter): quem abriu passa a "Lido"; quem não abriu 2 dias depois do envio passa a "Não lido"; emails devolvidos e cancelamentos ficam anotados. "Reunião marcada" nunca é alterado.
- O plano gratuito do Brevo envia até **300 emails por dia** e acrescenta o logótipo do Brevo ao email. As aberturas são uma estimativa (alguns programas de email, como o Mail da Apple, abrem as imagens automaticamente).
- Se não houver link para cancelar a subscrição no conteúdo, a plataforma acrescenta um rodapé com esse link (obrigatório para envios de marketing).
- Sem Brevo, os estados "lido" e "não lido" continuam a poder ser marcados à mão.

## Impostos (IVA e retenções)

Em O meu dia (só administradores), por mês e por trimestre:
- **IVA faturado:** faturas a clientes em "Faturado" ou "Recebido", pela data da fatura.
- **IVA de fornecedores:** faturas de fornecedores registadas ("A pagamento" ou "Pago").
- **IVA a pagar** = faturado − fornecedores (se negativo, é IVA a recuperar).
- **Retenções:** retenção na fonte das faturas de fornecedores já pagas, no mês do pagamento.

É uma estimativa a partir do que está registado na plataforma: confirma sempre com o contabilista.

## Documentos dos projetos

- **Anexar:** no projeto, botão "Anexar" (até 50 MB por ficheiro). Os ficheiros ficam numa pasta privada do Supabase, só acessível a quem tem conta aprovada.
- **Link de envio:** "Criar link de envio" gera um endereço (`…/upload.html?t=…`) para artistas, fornecedores ou clientes enviarem ficheiros, sem verem os outros documentos. Podes desativá-lo ou gerar um novo a qualquer momento.
