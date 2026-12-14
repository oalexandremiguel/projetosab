# Hemiciclo — cronómetro de assembleias

## Dentro da Plataforma Are&Be

O Hemiciclo vive no repositório da Plataforma e é publicado em **https://projetosab.areandbe.pt/hemiciclo/** (separador "Hemiciclo" no grupo Produção, só para administradores).

- O código fonte está nesta pasta (`hemiciclo/`). A versão compilada fica em `site/hemiciclo/` e **vai no commit**: o Netlify só publica a pasta `site`, não compila o Hemiciclo.
- Depois de alterar o código: `cd hemiciclo && npm install && npm run build`, e fazer commit de `hemiciclo/` e `site/hemiciclo/` juntos.
- O login é o da Plataforma (mesma sessão). Sala, overlay e operador são públicos por link com token.
- No Supabase, em Authentication → URL Configuration → Redirect URLs, tem de estar `https://projetosab.areandbe.pt/hemiciclo/**` (para o "Esqueci-me da palavra-passe").
- O `.env` só tem o endereço e a chave pública do Supabase (a mesma que está no `site/config.js`).


Controlo dos tempos de intervenção em assembleias de freguesia e municipais (Are&Be).
React + Vite + TypeScript + Tailwind, Supabase (schema `cronometro` no projeto "Projetos Are&Be"), alojamento Netlify.

## Ecrãs

| Rota | Quem usa | Login |
|---|---|---|
| `/a/:slug/s/:id/mesa` | Presidente / secretário da Mesa | sim |
| `/sala/:token` | TV ou projetor da sala (16:9) | não |
| `/overlay/:token` | OBS, fonte de browser 1920×1080, fundo transparente | não |
| `/operador/:token` | Técnico de transmissão: mostra/esconde o overlay | não |
| `/a/:slug/s/:id/relatorio` | Relatório, CSV e capítulos do YouTube | sim |

Os links da sala, overlay e operador estão em **Assembleia → Ecrãs e links**.

## Correr localmente

```bash
cd cronometro-assembleias
npm install
npm run dev        # http://localhost:5173
```

`.env.local` precisa de `VITE_SUPABASE_URL` e `VITE_SUPABASE_KEY` (chave publicável).

**Supabase:** o schema `cronometro` está exposto por SQL (`0005_expose_schema.sql`). Essa definição sobrepõe-se ao campo “Exposed schemas” do painel.

## Testar

1. Entrar com uma conta de admin da Plataforma (é super-admin aqui).
2. Avenidas Novas → sessão “Sessão Extraordinária — 17 de dezembro de 2026 (teste)” → **Abrir Mesa**.
3. Na Mesa, abrir em separadores: “abrir sala”, “abrir overlay”, “abrir operador”.
4. **Sincronização:** escolher o ponto, tocar num grupo → deputado, ▶. Os três ecrãs devem mostrar o mesmo segundo.
   Pausar, ±30 s, Próximo, Intervalo — tudo aparece nos ecrãs em menos de 1 s.
5. **Sem rede:** DevTools → Network → Offline (só no separador da Mesa). O cronómetro continua; o indicador fica vermelho com
   “N por enviar”. Voltar a Online: a fila é enviada e os ecrãs apanham o estado atual.
6. **Recarregar a Mesa sem rede:** usa a cópia local (IndexedDB) e continua.
7. Relatório → Exportar CSV; carregar em “● Início da emissão” na Mesa para gerar os capítulos.

Atalhos da Mesa: Espaço iniciar/pausar · N próximo · T terminar · +/− 30 s · Ctrl/⌘+Z anular · O overlay · I intervalo · Shift+↑/↓ ponto.

## Regras de tempo

- Bolsas por grupo para a sessão, um período ou um ponto (vale a mais específica). Distribuição proporcional na preparação.
- Tipos com tempo fixo (pedido de esclarecimento, defesa da honra, protesto…) **não descontam** na bolsa do grupo.
- Tempo do executivo contado à parte.
- Avisos do Regimento (ex.: um protesto por grupo e por matéria) avisam mas nunca bloqueiam.
- O cronómetro nunca corta a palavra: passa a vermelho e conta o excesso, que sai da bolsa.

## Privacidade

O nome de um munícipe só aparece na sala/transmissão com autorização; caso contrário aparece “Munícipe”.
Isto é garantido no servidor (`cronometro.public_snapshot`), não só na interface.

## Contas

A autenticação é partilhada com a Plataforma Interna. **Não usar “Invite user” no painel do Supabase** para contas das assembleias —
ficariam membros ativos da Plataforma. A criação de contas fica para a fase 2 (função no servidor).

## Base de dados

`supabase/migrations/0001…0004` (já aplicadas). Os dados de Avenidas Novas são **fictícios** (“Grupo A (exemplo)”, “Deputado 1 (exemplo)”):
substituir pela composição real em Assembleia → Grupos e membros.
